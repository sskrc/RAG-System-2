//! The page `view_file` draws a file in with the app's own viewers: a page of
//! the user's browser on the server (not a conversation's), opened on the
//! screen's `/file-view` (`pages/FileView.tsx`), which is the explorer's
//! preview (chat-view-file-as-image-2026-12-01.md C).
//!
//! Nothing of the page reaches the network. Its every request is answered by
//! the server (`Tab::serve`), from a name that is nowhere ([`ORIGIN`]):
//!
//! - the screen's files: taken from the app's own site (`FS_APP_INTERNAL_URL`,
//!   Caddy: the built screen, or Vite's server in dev), so the page is the
//!   screen of the moment, its viewers the explorer's;
//! - the public routes (`/api/v1/public/…`): the server's own router, called
//!   in this process with no one signed in. A file of the explorer is read
//!   through a share's routes under a grant of the folder it is in, read only,
//!   that stands only inside that call (`api::view_grant`);
//! - a file of a conversation: its bytes, at [`BYTES_PATH`];
//! - anything else (the signed-in routes, a write): refused.
//!
//! The server keeps no list of the viewers. It waits until the page says what
//! its body is (`data-preview-body`), nothing is being asked, no spinner turns
//! and two glances of the body are the same; a body that is no drawing (text,
//! hex, a listing) is the model's error to take elsewhere.

use super::*;
use super::view_file::{ViewAsk, VIEW_EDGE};
use crate::common::view_region::Region;
use crate::services::browser::tab::{Answered, Answerer, Asked, Tab, Viewport, MAX_ANSWER_BYTES};
use bytes::Bytes;
use tower::ServiceExt;

/// Where the page is, for the browser: a name no network has.
pub(super) const ORIGIN: &str = "https://rag-file-view.invalid";
/// The user's browser page the files are drawn in.
const PAGE: &str = "file-view";
/// The screen's page that draws a file (`pages/FileView.tsx`).
const ROUTE: &str = "/file-view";
/// Where a file of a conversation's bytes are answered.
const BYTES_PATH: &str = "/file-view/bytes";
/// The page's size: a desktop's, as the explorer's preview is seen.
const WIDTH: u32 = 1280;
const HEIGHT: u32 = 900;
/// How long the page may take to load, and the drawing to settle.
const LOAD_WAIT: Duration = Duration::from_secs(30);
const SETTLE_LIMIT: Duration = Duration::from_secs(40);
/// How long nothing must be asked before the drawing counts as settled.
const QUIET: Duration = Duration::from_millis(800);
const POLL: Duration = Duration::from_millis(350);
/// How long a drawing that is ready (asked nothing, no spinner) may go on changing before it
/// is taken as it is: a viewer that moves by itself (a model turning, an animation) never stops.
const MOVING_LIMIT: Duration = Duration::from_secs(4);
/// The bodies of the preview that are no drawing: the model reads these files with the file tools.
const NOT_DRAWINGS: &[&str] = &["text", "binary", "archive", "audio-unplayable", "read-failed"];
/// The bodies that are still coming.
const COMING: &[&str] = &["", "loading", "needs-head", "archive-loading"];

/// A file as the page reads it.
pub(super) enum Source {
    /// A file of the explorer, by its uuid, under a grant of the tree at `root`.
    Stored { uuid: String, root: u64 },
    /// A file of a conversation: its bytes.
    Chat { path: PathBuf, mime: String, size: u64 },
}

/// A file drawn.
pub(super) struct Drawing {
    pub jpeg: Vec<u8>,
    /// What the preview's body is (`viewer`, `gerber-archive`, …), and the viewer's id.
    pub body: String,
    pub viewer: String,
    /// The drawing stopped changing before the limit.
    pub settled: bool,
    /// What the viewer took of `page`, `seconds`, `view`.
    pub takes: Vec<String>,
}

/// What the page says of its body.
#[derive(Debug, Default, serde::Deserialize)]
#[serde(default)]
struct BodyState {
    body: String,
    viewer: String,
    area: Option<[f64; 4]>,
    busy: bool,
    alert: String,
    /// Which of `page`, `seconds`, `view` the viewer took (`data-preview-takes`).
    takes: String,
}

/// The page's body: what it is, where it is, whether a spinner turns in it,
/// and the words of an error it shows.
const READ_BODY: &str = r#"() => {
  const body = document.querySelector('[data-preview-body]');
  if (!body) return { body: '' };
  const rect = body.getBoundingClientRect();
  const alert = body.querySelector('[role="alert"], .status-pane--error');
  return {
    body: body.getAttribute('data-preview-body') || '',
    viewer: body.getAttribute('data-preview-viewer') || '',
    area: [rect.left + scrollX, rect.top + scrollY, rect.width, rect.height],
    busy: Boolean(body.querySelector('.animate-spin, [aria-busy="true"], [data-view-busy]')),
    alert: alert ? (alert.textContent || '').trim().slice(0, 300) : '',
    takes: body.getAttribute('data-preview-takes') || '',
  };
}"#;

/// What answers a drawing's page with the server's own routes. The API is a layer above the
/// chat: it gives the chat this when it builds its router (`ServerState::page_server`).
pub(crate) trait PageServer: Send + Sync {
    /// The server's router, as the site's requests reach it (its middleware too).
    fn router(&self) -> Option<axum::Router>;
    /// A file's bytes, the part the request's `Range` asks or all of them, as every file's
    /// bytes are answered (`api::serve::serve_ranged`), on `base` (its content type).
    fn file_bytes(
        &self,
        file: tokio::fs::File,
        request: axum::http::HeaderMap,
        head_only: bool,
        base: axum::http::response::Builder,
    ) -> futures::future::BoxFuture<'static, axum::response::Response>;
}

/// `name` (read from `source`) drawn by the app's viewers in `uid`'s browser on the server.
pub(super) async fn draw(state: &ServerChat, uid: u32, name: &str, source: Source, ask: &ViewAsk) -> Result<Drawing, ToolError> {
    let settings = state.app.settings.current();
    if !settings.ai_chat_browser {
        return Err(ToolError::final_error(format!(
            "このサーバーではチャットのブラウザが無効なので、{name} をビューアで描けません (文書と画像は描けます)"
        )));
    }
    let server = state.chat.page_server.get().cloned().ok_or_else(|| ToolError::final_error("ファイルを描くページを用意できません (API がありません)".to_string()))?;
    let (address, answerer) = page_for(state, server, crate::common::deployment::app_internal_url(), uid, name, source, ask)?;
    let viewport = Viewport { width: WIDTH, height: HEIGHT, dpr: density_for(ask.region), mobile: false };
    let limits = crate::services::browser::Limits::from_settings(&settings);
    let turn = state.app.browsers.page_turn(uid, PAGE);
    let _held = turn.lock().await;
    let tab = state.app.browsers.tab(uid, PAGE, limits).await.map_err(|error| ToolError::final_error(error.to_string()))?;
    let drawn = draw_in(&tab, &address, viewport, answerer, name, ask).await;
    // The page lets go of the file and of what its viewer holds (a WebGL scene).
    let _ = tab.preview("").await;
    drawn
}

async fn draw_in(tab: &Arc<Tab>, address: &str, viewport: Viewport, answerer: Answerer, name: &str, ask: &ViewAsk) -> Result<Drawing, ToolError> {
    let opened = tab.serve(address, viewport, answerer, LOAD_WAIT).await.map_err(|error| ToolError::final_error(error.to_string()))?;
    if let Some(error) = opened.get("error").and_then(Value::as_str) {
        return Err(ToolError::final_error(format!("ファイルを描くページを開けませんでした: {error}")));
    }
    let started = Instant::now();
    let mut last_glance: Option<Vec<u8>> = None;
    let mut ready_since: Option<Instant> = None;
    let mut state = BodyState::default();
    let mut settled = false;
    while started.elapsed() < SETTLE_LIMIT {
        tokio::time::sleep(POLL).await;
        state = serde_json::from_value(tab.ask_page(READ_BODY, &Value::Null).await.map_err(|error| ToolError::final_error(error.to_string()))?).unwrap_or_default();
        if !state.alert.is_empty() && !state.busy {
            return Err(ToolError::final_error(format!("{name} をビューアで描けませんでした: {}", state.alert)));
        }
        if NOT_DRAWINGS.contains(&state.body.as_str()) {
            return Err(not_a_drawing(name, &state.body));
        }
        let Some(area) = state.area.filter(|area| area[2] >= 1.0 && area[3] >= 1.0) else { continue };
        if COMING.contains(&state.body.as_str()) || state.busy || !tab.quiet_for(QUIET) {
            last_glance = None;
            ready_since = None;
            continue;
        }
        let ready = *ready_since.get_or_insert_with(Instant::now);
        let glance = tab.glance_of_area(area, 0.25).await.map_err(|error| ToolError::final_error(error.to_string()))?;
        if last_glance.as_ref() == Some(&glance) {
            settled = true;
            break;
        }
        if ready.elapsed() >= MOVING_LIMIT {
            break;
        }
        last_glance = Some(glance);
    }
    if COMING.contains(&state.body.as_str()) {
        return Err(ToolError::final_error(format!("{name} のプレビューが {} 秒のうちに開きませんでした", SETTLE_LIMIT.as_secs())));
    }
    let area = state.area.ok_or_else(|| ToolError::final_error(format!("{name} のプレビューが見つかりません")))?;
    let part = part_of(area, ask.region);
    let scale = (f64::from(VIEW_EDGE) / part[2].max(part[3]).max(1.0)).min(viewport.dpr.max(1.0));
    let png = tab.shot_of_area(part, scale).await.map_err(|error| ToolError::final_error(error.to_string()))?;
    let picture = image::load_from_memory(&png).map_err(|error| ToolError::final_error(format!("撮った画像を読めませんでした: {error}")))?;
    let jpeg = super::image_copy::cut_part(&picture, Region::WHOLE, VIEW_EDGE).map_err(ToolError::final_error)?;
    let takes = state.takes.split(',').map(str::trim).filter(|key| !key.is_empty()).map(str::to_string).collect();
    Ok(Drawing { jpeg, body: state.body, viewer: state.viewer, settled, takes })
}

/// The model's error for a file the preview shows as no drawing.
fn not_a_drawing(name: &str, body: &str) -> ToolError {
    let shown = match body {
        "text" => "文字",
        "binary" => "16 進",
        "archive" => "中身の一覧",
        "audio-unplayable" => "再生できない音声の説明",
        _ => "読めないファイルの知らせ",
    };
    ToolError::final_error(format!(
        "{name} には見た目のビューアがありません (このアプリのプレビューでは{shown}で開きます)。中身は read_file か open_original_file で読んでください"
    ))
}

/// The density the page is drawn at: higher for a part, so that its picture is drawn at the
/// part's own size rather than enlarged (the body is about the page's size).
fn density_for(region: Region) -> f64 {
    let longest = (region.width * f64::from(WIDTH)).max(region.height * f64::from(HEIGHT - 60));
    (f64::from(VIEW_EDGE) / longest.max(1.0)).clamp(1.0, 3.0)
}

/// `region` of the body's `area` (`[x, y, width, height]`, CSS pixels).
fn part_of(area: [f64; 4], region: Region) -> [f64; 4] {
    let [x, y, width, height] = area;
    [x + region.x * width, y + region.y * height, (region.width * width).max(1.0), (region.height * height).max(1.0)]
}

/// The page's address for `source`, and what answers its requests.
fn page_for(state: &ServerChat, server: Arc<dyn PageServer>, site: String, uid: u32, name: &str, source: Source, ask: &ViewAsk) -> Result<(String, Answerer), ToolError> {
    let mut query: Vec<(&str, String)> = vec![("name", name.to_string())];
    if let Some(page) = ask.page {
        query.push(("page", page.to_string()));
    }
    if let Some(seconds) = ask.seconds {
        query.push(("seconds", seconds.to_string()));
    }
    if let Some(view) = &ask.view {
        query.push(("view", view.clone()));
    }
    let (grant, bytes) = match source {
        Source::Stored { uuid, root } => {
            let grant = crate::common::view_grant::ViewGrant::new(uid, root);
            query.push(("token", grant.token().to_string()));
            query.push(("uuid", uuid));
            (Some(grant), None)
        }
        Source::Chat { path, mime, size } => {
            query.push(("bytes", format!("{ORIGIN}{BYTES_PATH}")));
            query.push(("size", size.to_string()));
            query.push(("mime", mime.clone()));
            (None, Some((path, mime)))
        }
    };
    let address = format!("{ORIGIN}{ROUTE}?{}", url::form_urlencoded::Serializer::new(String::new()).extend_pairs(query).finish());
    let page = Arc::new(Page {
        router: server.router().ok_or_else(|| ToolError::final_error("ファイルを描くページを用意できません (API がありません)".to_string()))?,
        server,
        grant,
        bytes,
        site: site.trim_end_matches('/').to_string(),
        client: state.app.clients.support.clone(),
    });
    let answerer: Answerer = Arc::new(move |asked: Asked| {
        let page = page.clone();
        Box::pin(async move { page.answer(asked).await })
    });
    Ok((address, answerer))
}

/// What answers one drawing's page.
struct Page {
    router: axum::Router,
    server: Arc<dyn PageServer>,
    grant: Option<crate::common::view_grant::ViewGrant>,
    bytes: Option<(PathBuf, String)>,
    site: String,
    client: reqwest::Client,
}

impl Page {
    async fn answer(&self, asked: Asked) -> Answered {
        if !matches!(asked.method.as_str(), "GET" | "HEAD") {
            return Answered::Refused;
        }
        let Some(rest) = asked.url.strip_prefix(ORIGIN).filter(|rest| rest.starts_with('/')) else {
            // Another site, a `data:` or `blob:` the browser keeps to itself: never the network.
            return Answered::Refused;
        };
        let rest = rest.split('#').next().unwrap_or_default();
        let path = rest.split('?').next().unwrap_or_default();
        let range = header(&asked, "range");
        if path == BYTES_PATH {
            return match &self.bytes {
                Some((file, mime)) => bytes_of(self.server.as_ref(), file, mime, range.as_deref(), asked.method == "HEAD").await,
                None => not_found(),
            };
        }
        if path.starts_with("/api/v1/public/") {
            return self.by_router(&asked.method, rest, range.as_deref()).await;
        }
        if !is_screen_file(path) {
            return not_found();
        }
        self.by_site(&asked.method, rest).await
    }

    /// A public route of the server's own router, with no one signed in, under the grant.
    async fn by_router(&self, method: &str, path_and_query: &str, range: Option<&str>) -> Answered {
        let mut request = axum::http::Request::builder().method(method).uri(path_and_query);
        if let Some(range) = range {
            request = request.header(axum::http::header::RANGE, range);
        }
        let Ok(request) = request.body(axum::body::Body::empty()) else { return Answered::Refused };
        let call = self.router.clone().oneshot(request);
        let requester = crate::common::heavy_read::Requester::from_address("chat-view-file");
        let response = match &self.grant {
            Some(grant) => crate::common::heavy_read::with_requester(requester, grant.scope(call)).await,
            None => crate::common::heavy_read::with_requester(requester, call).await,
        };
        let Ok(response) = response;
        answered(response).await
    }

    /// A file of the screen, from the app's own site.
    async fn by_site(&self, method: &str, path_and_query: &str) -> Answered {
        screen_file(&self.client, &self.site, method, path_and_query).await
    }
}

/// A file of the screen (`path_and_query`, one [`is_screen_file`] passed), from the app's own
/// site `site`: what a page the server draws the screen in is given of it (this page, and a
/// design's: `design::view`).
pub(super) async fn screen_file(client: &reqwest::Client, site: &str, method: &str, path_and_query: &str) -> Answered {
    let request = match method {
        "HEAD" => client.head(format!("{site}{path_and_query}")),
        _ => client.get(format!("{site}{path_and_query}")),
    };
    let Ok(response) = request.timeout(Duration::from_secs(60)).send().await else { return Answered::Refused };
    let status = response.status().as_u16();
    let headers = kept_headers(response.headers().iter().map(|(name, value)| (name.as_str().to_string(), value.to_str().unwrap_or_default().to_string())));
    if response.content_length().is_some_and(|length| length > MAX_ANSWER_BYTES as u64) {
        return too_large();
    }
    match crate::common::http::read_capped(response, MAX_ANSWER_BYTES).await {
        Ok(body) if !body.truncated => Answered::Response { status, headers, body: Bytes::from(body.bytes) },
        Ok(_) => too_large(),
        Err(_) => Answered::Refused,
    }
}

/// The paths the app's site hands on to the server or to Collabora (Caddy, and Vite in dev):
/// the rows of `deploy/proxy-routes.json`, and `/share` (production's own), `/api` whole.
const PROXIED: &str = include_str!("../../../../deploy/proxy-routes.json");

/// Whether `path` is a file of the screen the site answers itself, never one it hands on:
/// the page's requests to the site carry no one's credentials, and a server that runs
/// without sign-in takes such a request as its operator. A path spelled so that it could
/// be read as another (`%`, `\`, `//`, a `.` or `..` part) is refused whole.
pub(super) fn is_screen_file(path: &str) -> bool {
    let table: Value = serde_json::from_str(PROXIED).unwrap_or(Value::Null);
    let mut prefixes: Vec<String> = table
        .get("routes")
        .and_then(Value::as_array)
        .map(|routes| routes.iter().filter_map(|route| route.get("path").and_then(Value::as_str)).map(str::to_ascii_lowercase).collect())
        .unwrap_or_default();
    prefixes.extend(["/api", "/share", "/dav", "/pages"].map(str::to_string));
    if !path.starts_with('/') || path.contains(['%', '\\']) || path.contains("//") || path.split('/').any(|part| part == "." || part == "..") {
        return false;
    }
    let lower = path.to_ascii_lowercase();
    !prefixes.iter().any(|prefix| lower == *prefix || lower.starts_with(&format!("{}/", prefix.trim_end_matches('/'))) || (prefix.ends_with(".html") && lower.starts_with(prefix.as_str())))
}

/// A request's header, by its name in any case.
fn header(asked: &Asked, name: &str) -> Option<String> {
    asked.headers.iter().find(|(key, _)| key.eq_ignore_ascii_case(name)).map(|(_, value)| value.clone())
}

/// The headers an answer keeps: not the ones of the connection, the body's
/// transfer (it goes whole and decoded) or the client's state.
fn kept_headers(headers: impl Iterator<Item = (String, String)>) -> Vec<(String, String)> {
    const DROPPED: &[&str] = &["connection", "keep-alive", "transfer-encoding", "content-encoding", "content-length", "set-cookie", "strict-transport-security", "alt-svc"];
    headers.filter(|(name, _)| !DROPPED.contains(&name.to_ascii_lowercase().as_str())).collect()
}

pub(super) fn not_found() -> Answered {
    Answered::Response { status: 404, headers: vec![("content-type".to_string(), "text/plain".to_string())], body: Bytes::from_static(b"not found") }
}

fn too_large() -> Answered {
    Answered::Response { status: 413, headers: vec![("content-type".to_string(), "text/plain".to_string())], body: Bytes::from_static(b"too large to draw") }
}

/// A conversation's file's bytes, the part `range` asks or all of them: answered as every
/// file's bytes are (`api::serve::serve_ranged`).
async fn bytes_of(server: &dyn PageServer, path: &FsPath, mime: &str, range: Option<&str>, head_only: bool) -> Answered {
    let Ok(file) = tokio::fs::File::open(path).await else { return not_found() };
    let mut request = axum::http::HeaderMap::new();
    if let Some(range) = range.and_then(|range| axum::http::HeaderValue::from_str(range).ok()) {
        request.insert(axum::http::header::RANGE, range);
    }
    let kind = if mime.is_empty() { "application/octet-stream" } else { mime };
    let base = axum::http::Response::builder().header(axum::http::header::CONTENT_TYPE, kind);
    answered(server.file_bytes(file, request, head_only, base).await).await
}

/// An answer of the server's, as the page is given it.
async fn answered(response: axum::response::Response) -> Answered {
    let status = response.status().as_u16();
    let headers = kept_headers(response.headers().iter().map(|(name, value)| (name.as_str().to_string(), value.to_str().unwrap_or_default().to_string())));
    match axum::body::to_bytes(response.into_body(), MAX_ANSWER_BYTES).await {
        Ok(body) => Answered::Response { status, headers, body },
        Err(_) => too_large(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_screens_own_files_are_asked_of_the_site() {
        for file in ["/file-view", "/assets/index-abc.js", "/src/main.tsx", "/@vite/client", "/libs/x/y.wasm", "/theme-init.js", "/node_modules/.vite/deps/react.js"] {
            assert!(is_screen_file(file), "{file}");
        }
        for path in ["/api/fs/x", "/api", "/dav", "/dav/a", "/pages/x", "/share/t", "/browser/dist/cool.html?x", "/browser/a", "/hosting/x", "/cool/x", "/API/fs", "/a%2fb", "/a//b", "/a/../dav", "/a\\b", "x"] {
            assert!(!is_screen_file(path), "{path}");
        }
    }

    #[test]
    fn a_part_is_taken_from_the_body() {
        let part = part_of([0.0, 60.0, 1000.0, 800.0], Region { x: 0.5, y: 0.25, width: 0.5, height: 0.5 });
        assert_eq!(part, [500.0, 260.0, 500.0, 400.0]);
        assert_eq!(density_for(Region::WHOLE), 1.0);
        assert!(density_for(Region { x: 0.0, y: 0.0, width: 0.25, height: 0.25 }) > 3.0 - 1e-9);
    }

    #[test]
    fn the_answers_drop_the_transfer_and_the_cookies() {
        let kept = kept_headers(
            [("Content-Type", "text/javascript"), ("Content-Length", "10"), ("Set-Cookie", "a=b"), ("Content-Encoding", "gzip"), ("Cache-Control", "no-cache")]
                .into_iter()
                .map(|(name, value)| (name.to_string(), value.to_string())),
        );
        let names: Vec<&str> = kept.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["Content-Type", "Cache-Control"]);
    }

    /// The page's requests: the screen's files from the site, the public routes from the
    /// router, a conversation's bytes; the signed-in routes, a write and another site never.
    #[tokio::test]
    async fn the_page_is_answered_by_the_server_alone() {
        let state = crate::api::test_support::test_state();
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-view-page").unwrap();
        let file = dir.path().join("model.stl");
        std::fs::write(&file, b"solid x\nendsolid x\n").unwrap();
        let page = Page {
            router: crate::api::build_router(state.clone()),
            server: Arc::new(crate::api::ViewPageServer::new(&state)),
            grant: None,
            bytes: Some((file, "model/stl".to_string())),
            // Nothing listens there: the site's answer is a refusal.
            site: "http://127.0.0.1:9".to_string(),
            client: reqwest::Client::new(),
        };
        let ask = |method: &str, url: &str, headers: Vec<(&str, &str)>| Asked {
            method: method.to_string(),
            url: url.to_string(),
            headers: headers.into_iter().map(|(name, value)| (name.to_string(), value.to_string())).collect(),
            kind: String::new(),
        };
        let status = |answered: &Answered| match answered {
            Answered::Response { status, .. } => *status,
            Answered::Refused => 0,
        };
        let all = page.answer(ask("GET", &format!("{ORIGIN}{BYTES_PATH}"), vec![])).await;
        assert!(matches!(&all, Answered::Response { status: 200, body, .. } if body.starts_with(b"solid")));
        let part = page.answer(ask("GET", &format!("{ORIGIN}{BYTES_PATH}"), vec![("Range", "bytes=0-4")])).await;
        assert!(matches!(&part, Answered::Response { status: 206, body, .. } if body.as_ref() == b"solid"));
        assert_eq!(status(&page.answer(ask("GET", &format!("{ORIGIN}/api/fs/user/info"), vec![])).await), 404, "a signed-in route");
        assert_eq!(status(&page.answer(ask("POST", &format!("{ORIGIN}/api/v1/public/config/shell"), vec![])).await), 0, "a write");
        assert_eq!(status(&page.answer(ask("GET", "https://example.com/x.js", vec![])).await), 0, "another site");
        assert_eq!(status(&page.answer(ask("GET", &format!("{ORIGIN}/assets/app.js"), vec![])).await), 0, "the site is down: refused");
        for handed_on in ["/dav/x", "/DAV/x", "/pages/a", "/share/t", "/browser/x", "/cool/x", "/api", "/a/%2e%2e/api/fs/x", "/a//api", "/x/../dav"] {
            assert_eq!(status(&page.answer(ask("GET", &format!("{ORIGIN}{handed_on}"), vec![])).await), 404, "{handed_on}: never asked of the site");
        }
        // A share's route with a grant's token, outside the grant: nothing.
        let token = crate::common::view_grant::ViewGrant::new(1000, 1);
        let stolen = page.answer(ask("GET", &format!("{ORIGIN}/api/v1/public/shares/{}/info", token.token()), vec![])).await;
        assert_eq!(status(&stolen), 404);
    }

    /// The whole drawing with a real Chromium and the screen of a running site
    /// (`RAG_TEST_CHROMIUM`; `RAG_TEST_APP_SITE`, the app's site, as dev's Caddy):
    /// a model of the explorer read through the grant, and a conversation's file
    /// by its bytes, each drawn by the screen's own viewer and taken. The
    /// pictures are written to `RAG_TEST_VIEW_OUT` when it names a folder.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_model_is_drawn_by_the_screens_own_viewer() {
        let (Some(program), Some(site)) = (std::env::var_os("RAG_TEST_CHROMIUM"), std::env::var("RAG_TEST_APP_SITE").ok()) else {
            rag_core::converter::skipped("RAG_TEST_CHROMIUM and RAG_TEST_APP_SITE name no Chromium and site");
            return;
        };
        const OWNER: u32 = 1000;
        let (api, pool) = crate::api::test_support::test_state_with_pool();
        let state = api.chat_context();
        let folder = crate::api::test_support::make_inode(3, crate::common::metadata::ROOT_INODE, "mine", FileKind::Directory, OWNER);
        state.app.metadata.save_inode(Arc::new(folder)).unwrap();
        state.app.metadata.link_child(crate::common::metadata::ROOT_INODE, "mine", 3).unwrap();
        let staging = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-view-page-model").unwrap();
        let source = staging.path().join("cube.stl");
        std::fs::write(&source, cube_stl()).unwrap();
        let ctx = crate::fsops::OpCtx::user(OWNER, crate::fsops::Source::Web);
        let plan = state.app.files.plan_create(&ctx, 3, "cube.stl", false).unwrap();
        state.app.files.commit_create(&ctx, &plan, crate::fsops::Origin::Kept(&source)).await.unwrap();
        let inode = state.app.metadata.get_inode(state.app.metadata.lookup(3, "cube.stl").unwrap().unwrap()).unwrap().unwrap();

        let homes = crate::common::scratch::test_root().join(format!("rag-view-page-browsers-{}", uuid::Uuid::new_v4()));
        let browsers = crate::services::browser::Browsers::for_tests(std::path::PathBuf::from(program), homes.clone(), false);
        let limits = crate::services::browser::Limits { idle: Duration::from_secs(600), max_running: 1, memory_mb: 2048 };
        let tab = browsers.tab(OWNER, PAGE, limits).await.unwrap();
        let out = std::env::var_os("RAG_TEST_VIEW_OUT").map(std::path::PathBuf::from);
        let whole = ViewAsk { page: None, seconds: None, region: Region::WHOLE, view: None };
        for (label, source) in [
            ("stored", Source::Stored { uuid: inode.file_uuid.clone(), root: 3 }),
            ("chat", Source::Chat { path: source.clone(), mime: "model/stl".to_string(), size: std::fs::metadata(&source).unwrap().len() }),
        ] {
            let (address, answerer) = page_for(&state, Arc::new(crate::api::ViewPageServer::new(&api)), site.clone(), OWNER, "cube.stl", source, &whole).unwrap();
            let viewport = Viewport { width: WIDTH, height: HEIGHT, dpr: 1.0, mobile: false };
            let drawing = draw_in(&tab, &address, viewport, answerer, "cube.stl", &whole).await.unwrap_or_else(|error| panic!("{label}: {}", error.message));
            assert_eq!((drawing.body.as_str(), drawing.viewer.as_str()), ("viewer", "3d"), "{label}");
            assert!(drawing.settled, "{label}: the drawing settled");
            let picture = image::load_from_memory(&drawing.jpeg).unwrap();
            assert_eq!(picture.width().max(picture.height()), VIEW_EDGE.min(WIDTH), "{label}");
            if let Some(out) = &out {
                std::fs::write(out.join(format!("view-{label}.jpg")), &drawing.jpeg).unwrap();
            }
            let _ = tab.preview("").await;
        }
        // A part, drawn at a higher density.
        let part = ViewAsk { region: Region { x: 0.25, y: 0.25, width: 0.5, height: 0.5 }, ..whole.clone() };
        let (address, answerer) = page_for(&state, Arc::new(crate::api::ViewPageServer::new(&api)), site.clone(), OWNER, "cube.stl", Source::Stored { uuid: inode.file_uuid.clone(), root: 3 }, &part).unwrap();
        let viewport = Viewport { width: WIDTH, height: HEIGHT, dpr: density_for(part.region), mobile: false };
        let drawing = draw_in(&tab, &address, viewport, answerer, "cube.stl", &part).await.unwrap();
        if let Some(out) = &out {
            std::fs::write(out.join("view-part.jpg"), &drawing.jpeg).unwrap();
        }
        browsers.stop_all().await;
        let _ = std::fs::remove_dir_all(homes);
        let _ = std::fs::remove_dir_all(pool);
    }

    /// The screen's own viewers draw the app's samples through the grant (a DICOM, a STEP, a
    /// KiCad board), and a model whose material and texture are files beside it (the grant
    /// is of the folder). Same environment as the test above; pictures to `RAG_TEST_VIEW_OUT`.
    #[tokio::test(flavor = "multi_thread")]
    async fn the_samples_are_drawn_by_their_viewers() {
        let (Some(program), Some(site)) = (std::env::var_os("RAG_TEST_CHROMIUM"), std::env::var("RAG_TEST_APP_SITE").ok()) else {
            rag_core::converter::skipped("RAG_TEST_CHROMIUM and RAG_TEST_APP_SITE name no Chromium and site");
            return;
        };
        const OWNER: u32 = 1000;
        let samples = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../frontend-web/e2e/samples");
        let (api, pool) = crate::api::test_support::test_state_with_pool();
        let state = api.chat_context();
        let folder = crate::api::test_support::make_inode(3, crate::common::metadata::ROOT_INODE, "mine", FileKind::Directory, OWNER);
        state.app.metadata.save_inode(Arc::new(folder)).unwrap();
        state.app.metadata.link_child(crate::common::metadata::ROOT_INODE, "mine", 3).unwrap();
        let staging = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-view-page-samples").unwrap();
        let red = {
            let picture = image::RgbImage::from_pixel(16, 16, image::Rgb([230, 20, 20]));
            let mut out = std::io::Cursor::new(Vec::new());
            image::DynamicImage::ImageRgb8(picture).write_to(&mut out, image::ImageFormat::Png).unwrap();
            out.into_inner()
        };
        let obj = "mtllib thing.mtl\nv 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nvn 0 0 1\nusemtl red\nf 1/1/1 2/2/1 3/3/1\nf 1/1/1 3/3/1 4/4/1\n";
        let mtl = "newmtl red\nKd 1 1 1\nmap_Kd tex.png\n";
        let files: Vec<(&str, Vec<u8>)> = vec![
            ("test.dcm", std::fs::read(samples.join("test.dcm")).unwrap()),
            ("cube.stp", std::fs::read(samples.join("vwc/cube.stp")).unwrap()),
            ("demo.kicad_pcb", std::fs::read(samples.join("vwc/demo.kicad_pcb")).unwrap()),
            ("thing.obj", obj.as_bytes().to_vec()),
            ("thing.mtl", mtl.as_bytes().to_vec()),
            ("tex.png", red),
        ];
        let ctx = crate::fsops::OpCtx::user(OWNER, crate::fsops::Source::Web);
        for (name, bytes) in &files {
            let source = staging.path().join(name);
            std::fs::write(&source, bytes).unwrap();
            let plan = state.app.files.plan_create(&ctx, 3, name, false).unwrap();
            state.app.files.commit_create(&ctx, &plan, crate::fsops::Origin::Kept(&source)).await.unwrap();
        }
        let homes = crate::common::scratch::test_root().join(format!("rag-view-page-browsers-{}", uuid::Uuid::new_v4()));
        let browsers = crate::services::browser::Browsers::for_tests(std::path::PathBuf::from(program), homes.clone(), false);
        let limits = crate::services::browser::Limits { idle: Duration::from_secs(600), max_running: 1, memory_mb: 2048 };
        let tab = browsers.tab(OWNER, PAGE, limits).await.unwrap();
        let out = std::env::var_os("RAG_TEST_VIEW_OUT").map(std::path::PathBuf::from);
        let whole = ViewAsk { page: None, seconds: None, region: Region::WHOLE, view: None };
        let mut wrong = Vec::new();
        for (name, viewer) in [("test.dcm", "dicom"), ("cube.stp", "step"), ("demo.kicad_pcb", "kicad"), ("thing.obj", "3d")] {
            let ino = state.app.metadata.lookup(3, name).unwrap().unwrap();
            let inode = state.app.metadata.get_inode(ino).unwrap().unwrap();
            let (address, answerer) = page_for(&state, Arc::new(crate::api::ViewPageServer::new(&api)), site.clone(), OWNER, name, Source::Stored { uuid: inode.file_uuid.clone(), root: 3 }, &whole).unwrap();
            let viewport = Viewport { width: WIDTH, height: HEIGHT, dpr: 1.0, mobile: false };
            let started = Instant::now();
            match draw_in(&tab, &address, viewport, answerer, name, &whole).await {
                Ok(drawing) => {
                    if started.elapsed() > SETTLE_LIMIT {
                        wrong.push(format!("{name}: took {:?}", started.elapsed()));
                    }
                    if drawing.viewer != viewer {
                        wrong.push(format!("{name}: drawn by {} {}", drawing.body, drawing.viewer));
                    }
                    if let Some(out) = &out {
                        std::fs::write(out.join(format!("sample-{name}.jpg")), &drawing.jpeg).unwrap();
                    }
                }
                Err(error) => wrong.push(format!("{name}: {}", error.message)),
            }
            let _ = tab.preview("").await;
        }
        browsers.stop_all().await;
        let _ = std::fs::remove_dir_all(homes);
        let _ = std::fs::remove_dir_all(pool);
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    /// A cube, as an ASCII STL.
    fn cube_stl() -> String {
        let corners = |x: f32, y: f32, z: f32| format!("vertex {x} {y} {z}");
        let mut stl = String::from("solid cube\n");
        let faces: [[(f32, f32, f32); 3]; 12] = [
            [(0., 0., 0.), (1., 0., 0.), (1., 1., 0.)], [(0., 0., 0.), (1., 1., 0.), (0., 1., 0.)],
            [(0., 0., 1.), (1., 1., 1.), (1., 0., 1.)], [(0., 0., 1.), (0., 1., 1.), (1., 1., 1.)],
            [(0., 0., 0.), (1., 0., 1.), (1., 0., 0.)], [(0., 0., 0.), (0., 0., 1.), (1., 0., 1.)],
            [(0., 1., 0.), (1., 1., 0.), (1., 1., 1.)], [(0., 1., 0.), (1., 1., 1.), (0., 1., 1.)],
            [(0., 0., 0.), (0., 1., 0.), (0., 1., 1.)], [(0., 0., 0.), (0., 1., 1.), (0., 0., 1.)],
            [(1., 0., 0.), (1., 1., 1.), (1., 1., 0.)], [(1., 0., 0.), (1., 0., 1.), (1., 1., 1.)],
        ];
        for face in faces {
            stl.push_str("facet normal 0 0 0\nouter loop\n");
            for (x, y, z) in face {
                stl.push_str(&corners(x, y, z));
                stl.push('\n');
            }
            stl.push_str("endloop\nendfacet\n");
        }
        stl.push_str("endsolid cube\n");
        stl
    }
}
