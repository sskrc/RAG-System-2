//! A design drawn as the design area draws it, for the model that made it
//! (design-capture-for-model-2026-12-01.md): what `design_create` and
//! `design_update` show the model (`ai_harness::DesignViews`), so it checks
//! its work without opening the page in the conversation's browser.
//!
//! The copy drawn is the screen's own (`staticDesignDocument`: the design
//! without its scripts, cleaned by DOMPurify), not one made again here, so
//! the picture is what the user sees. Two steps, in a page of the user's
//! browser on the server that is not the conversation's ([`PAGE`]):
//!
//! 1. The screen's `/design-view` (`pages/DesignView.tsx`) is opened with
//!    every request answered by the server (`Tab::serve`): the screen's files
//!    from the app's site, the design from [`PAGE_PATH`], anything else
//!    refused. It makes the copy and holds it.
//! 2. The copy is drawn as the export draws it (`Tab::draw_static`: the
//!    network shut, nothing of it runs) and its sheets are taken.
//!
//! Nothing here asks the user: the page is the user's own browser's, the
//! conversation's page is left as it is, nothing reaches the network, and
//! the model's scripts do not run.

use crate::ai_chat::view_page::{is_screen_file, not_found, screen_file};
use crate::services::browser::tab::{Answered, Answerer, Asked, Tab, Viewport};
use crate::services::browser::Limits;
use crate::services::context::AppContext;
use ai_harness::DesignShots;
use bytes::Bytes;
use serde_json::Value;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The page of the user's browser a design is drawn in for the model.
const PAGE: &str = "design-view";
/// Where the page is, for the browser: a name no network has.
const ORIGIN: &str = "https://rag-design-view.invalid";
/// The screen's page that makes the copy, and where it reads the design.
const ROUTE: &str = "/design-view";
const PAGE_PATH: &str = "/design-view/page";
/// The width a design is drawn at: the design area's desktop width.
const WIDTH: u32 = 1280;
const HEIGHT: u32 = 900;
const LOAD_WAIT: Duration = Duration::from_secs(30);
/// How long the screen may take to make the copy.
const COPY_WAIT: Duration = Duration::from_secs(20);
const POLL: Duration = Duration::from_millis(200);
/// The most pictures one call shows the model: a picture is a thousand or two of the
/// window's tokens (a small window, as dev's 16k, holds a few of them with the prompt).
const MAX_PICTURES: usize = 3;
/// A page without sheets is shown from its top in pieces this tall (CSS pixels).
const PIECE: f64 = 1280.0;
/// The longest side of a picture, in pixels: a desktop's width drawn at 0.8.
const EDGE: f64 = 1024.0;
/// The most a design posted may be, its pictures in it (the export's).
const MAX_HTML_BYTES: usize = super::export::EXPORT_HTML_MAX_BYTES;

/// What the screen's page says of the copy.
const READ_COPY: &str = r#"() => ({
  state: document.body ? document.body.getAttribute('data-design-copy') || '' : '',
  error: document.body ? document.body.getAttribute('data-design-copy-error') || '' : '',
})"#;
/// The copy, and the paper the design area lays it out at (`pageSizeOf`), or none.
const TAKE_COPY: &str = "() => ({copy: typeof window.designViewCopy === 'string' ? window.designViewCopy : '', paper: window.designViewPaper || null})";

/// The copy the screen made, and the paper it is laid out at.
struct Copy {
    html: String,
    /// `[width, height]` in CSS pixels: the design's `@page { size }`, which the design
    /// area lays a design without sheets out at (`DesignCanvas`); none for a screen's width.
    paper: Option<[f64; 2]>,
}

/// `html` drawn for `uid` as the design area draws it: the first sheets, or the top of
/// a page without them, and what of it they show.
pub(crate) async fn draw_design(app: &AppContext, uid: u32, html: &str) -> Result<DesignShots, String> {
    if html.len() > MAX_HTML_BYTES {
        return Err("デザインが大きすぎて描けません".to_string());
    }
    let settings = app.settings.current();
    if !settings.ai_chat_browser {
        return Err("このサーバーではチャットのブラウザが無効なので描けません".to_string());
    }
    let limits = Limits::from_settings(&settings);
    // One drawing at a time for a user: they share the one page.
    let turn = app.browsers.page_turn(uid, PAGE);
    let _held = turn.lock().await;
    let tab = app.browsers.tab(uid, PAGE, limits).await.map_err(|error| error.to_string())?;
    let site = crate::common::deployment::app_internal_url();
    let drawn = draw_in(&tab, html, site.trim_end_matches('/'), app.clients.support.clone()).await;
    // The page lets go of the design.
    let _ = tab.preview("").await;
    drawn
}

async fn draw_in(tab: &Arc<Tab>, html: &str, site: &str, client: reqwest::Client) -> Result<DesignShots, String> {
    let Copy { html: copy, paper } = copy_of(tab, html, site, client).await?;
    // The width the design area lays it out at: its paper's, else a desktop's.
    let width = paper.map_or(WIDTH, |[width, _]| width.round().clamp(200.0, 4000.0) as u32);
    tab.draw_static(&copy, width).await.map_err(|error| error.to_string())?;
    let sheets = tab.sheets().await.map_err(|error| error.to_string())?;
    let papers = copy.contains("data-design-page") && !sheets.is_empty();
    let (areas, shown) = if papers {
        let areas: Vec<[f64; 4]> = sheets.iter().take(MAX_PICTURES).map(|sheet| sheet.area).collect();
        let shown = if sheets.len() > areas.len() { format!("紙 {} 枚のうち初めの {} 枚", sheets.len(), areas.len()) } else { format!("紙 {} 枚の全部", sheets.len()) };
        (areas, shown)
    } else {
        let whole = sheets.first().map(|sheet| sheet.area).ok_or("描くものがありません")?;
        // A page made for paper is shown a paper's height at a time.
        pieces_of(whole, paper.map_or(PIECE, |[_, height]| height.max(100.0)))
    };
    let mut pictures = Vec::with_capacity(areas.len());
    for area in areas {
        let scale = (EDGE / area[2].max(area[3]).max(1.0)).min(1.0);
        pictures.push(tab.shot_of_area(area, scale).await.map_err(|error| error.to_string())?);
    }
    Ok(DesignShots { pictures, shown })
}

/// The copy the screen makes of `html` (`staticDesignDocument`).
async fn copy_of(tab: &Arc<Tab>, html: &str, site: &str, client: reqwest::Client) -> Result<Copy, String> {
    let address = format!("{ORIGIN}{ROUTE}?{}", url::form_urlencoded::Serializer::new(String::new()).append_pair("page", &format!("{ORIGIN}{PAGE_PATH}")).finish());
    let viewport = Viewport { width: WIDTH, height: HEIGHT, dpr: 1.0, mobile: false };
    let opened = tab.serve(&address, viewport, answerer(site.to_string(), client, Bytes::from(html.to_owned())), LOAD_WAIT).await.map_err(|error| error.to_string())?;
    if let Some(error) = opened.get("error").and_then(Value::as_str) {
        return Err(format!("デザインを描くページを開けませんでした: {error}"));
    }
    let started = Instant::now();
    loop {
        let said = tab.ask_page(READ_COPY, &Value::Null).await.map_err(|error| error.to_string())?;
        match said.get("state").and_then(Value::as_str).unwrap_or_default() {
            "ready" => break,
            "failed" => return Err(format!("画面が写しを作れませんでした: {}", said.get("error").and_then(Value::as_str).unwrap_or_default())),
            _ if started.elapsed() >= COPY_WAIT => return Err(format!("画面が {} 秒のうちに写しを作りませんでした", COPY_WAIT.as_secs())),
            _ => tokio::time::sleep(POLL).await,
        }
    }
    let taken = tab.ask_page(TAKE_COPY, &Value::Null).await.map_err(|error| error.to_string())?;
    let html = taken.get("copy").and_then(Value::as_str).filter(|copy| !copy.is_empty()).ok_or("画面の写しが空でした")?.to_string();
    let side = |key: &str| taken.get("paper").and_then(|paper| paper.get(key)).and_then(Value::as_f64).filter(|value| value.is_finite() && *value > 0.0);
    let paper = side("width").zip(side("height")).map(|(width, height)| [width, height]);
    Ok(Copy { html, paper })
}

/// The pieces a page without sheets is shown in: from its top, `piece` tall, at most
/// [`MAX_PICTURES`]; and what of the page they show.
fn pieces_of(whole: [f64; 4], piece: f64) -> (Vec<[f64; 4]>, String) {
    let [x, y, width, height] = whole;
    let mut areas = Vec::new();
    let mut top = 0.0;
    while top < height && areas.len() < MAX_PICTURES {
        areas.push([x, y + top, width, piece.min(height - top)]);
        top += piece;
    }
    let shown = if areas.len() == 1 && top >= height {
        format!("ページ全体。幅 {} px・高さ {} px", width.round(), height.round())
    } else if top >= height {
        format!("ページ全体。幅 {} px・高さ {} px を上から {} 枚に分けて", width.round(), height.round(), areas.len())
    } else {
        format!("ページの上から {} px まで。ページの高さは {} px で、その下は見せていません", top.round(), height.round())
    };
    (areas, shown)
}

/// What answers the screen's page: its files from the site, the design, nothing else.
fn answerer(site: String, client: reqwest::Client, design: Bytes) -> Answerer {
    let page = Arc::new((site, client, design));
    Arc::new(move |asked: Asked| {
        let page = page.clone();
        Box::pin(async move {
            let (site, client, design) = &*page;
            answer(site, client, design, asked).await
        })
    })
}

async fn answer(site: &str, client: &reqwest::Client, design: &Bytes, asked: Asked) -> Answered {
    if !matches!(asked.method.as_str(), "GET" | "HEAD") {
        return Answered::Refused;
    }
    let Some(rest) = asked.url.strip_prefix(ORIGIN).filter(|rest| rest.starts_with('/')) else {
        return Answered::Refused;
    };
    let rest = rest.split('#').next().unwrap_or_default();
    let path = rest.split('?').next().unwrap_or_default();
    if path == PAGE_PATH {
        // Words for the screen to read, never a page of the site's.
        let headers = vec![("content-type".to_string(), "text/plain; charset=utf-8".to_string()), ("cache-control".to_string(), "no-store".to_string())];
        let body = if asked.method == "HEAD" { Bytes::new() } else { design.clone() };
        return Answered::Response { status: 200, headers, body };
    }
    if !is_screen_file(path) {
        return not_found();
    }
    screen_file(client, site, &asked.method, rest).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tall_page_is_shown_from_its_top_in_pieces() {
        let (areas, shown) = pieces_of([0.0, 0.0, 1280.0, 900.0], PIECE);
        assert_eq!(areas, [[0.0, 0.0, 1280.0, 900.0]]);
        assert_eq!(shown, "ページ全体。幅 1280 px・高さ 900 px");
        let (areas, shown) = pieces_of([0.0, 0.0, 1280.0, 3000.0], PIECE);
        assert_eq!(areas.len(), 3);
        assert_eq!(areas[2], [0.0, 2560.0, 1280.0, 440.0]);
        assert!(shown.contains("3 枚"), "{shown}");
        let (areas, shown) = pieces_of([0.0, 0.0, 1280.0, 9000.0], PIECE);
        assert_eq!(areas.len(), MAX_PICTURES);
        assert!(shown.contains("3840 px まで") && shown.contains("9000"), "{shown}");
        // A page made for A4 (794 x 1123), a paper at a time.
        let (areas, _) = pieces_of([0.0, 0.0, 794.0, 2246.0], 1123.0);
        assert_eq!(areas, [[0.0, 0.0, 794.0, 1123.0], [0.0, 1123.0, 794.0, 1123.0]]);
    }

    /// The whole drawing with a real Chromium and the screen of a running site
    /// (`RAG_TEST_CHROMIUM`; `RAG_TEST_APP_SITE`, the app's site, as dev's Caddy): the
    /// screen makes the copy, its scripts do not run, its sheets are taken (four of five),
    /// and a page without sheets is taken from its top in pieces. The pictures are
    /// written to `RAG_TEST_VIEW_OUT` when it names a folder.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_design_is_drawn_as_the_design_area_draws_it() {
        let (Some(program), Some(site)) = (std::env::var_os("RAG_TEST_CHROMIUM"), std::env::var("RAG_TEST_APP_SITE").ok()) else {
            rag_core::converter::skipped("RAG_TEST_CHROMIUM and RAG_TEST_APP_SITE name no Chromium and site");
            return;
        };
        const OWNER: u32 = 1000;
        let homes = std::env::temp_dir().join(format!("rag-design-view-browsers-{}", uuid::Uuid::new_v4()));
        let browsers = crate::services::browser::Browsers::for_tests(std::path::PathBuf::from(program), homes.clone(), false);
        let limits = Limits { idle: Duration::from_secs(600), max_running: 1, memory_mb: 2048 };
        let tab = browsers.tab(OWNER, PAGE, limits).await.unwrap();
        let out = std::env::var_os("RAG_TEST_VIEW_OUT").map(std::path::PathBuf::from);
        // Each sheet red; a script that ran would make them blue.
        let sheet = r#"<section data-design-page style="width:600px;height:400px;background:#ff0000;margin:0"><h1>Slide</h1></section>"#;
        let papers = format!("<!doctype html><html><head><style>body{{margin:0;background:#888}}</style></head><body>{}<script>document.querySelectorAll('section').forEach((s) => s.style.background = '#0000ff')</script></body></html>", sheet.repeat(5));
        let client = reqwest::Client::new();
        let drawn = draw_in(&tab, &papers, site.trim_end_matches('/'), client.clone()).await.unwrap();
        assert_eq!(drawn.pictures.len(), MAX_PICTURES);
        assert_eq!(drawn.shown, "紙 5 枚のうち初めの 3 枚");
        for (at, png) in drawn.pictures.iter().enumerate() {
            let picture = image::load_from_memory(png).unwrap().to_rgb8();
            assert_eq!((picture.width(), picture.height()), (600, 400));
            let corner = picture.get_pixel(590, 390);
            assert!(corner[0] > 200 && corner[2] < 60, "the sheet is drawn without the page's script: {corner:?}");
            if let Some(out) = &out {
                std::fs::write(out.join(format!("design-sheet-{at}.png")), png).unwrap();
            }
        }
        let tall = r#"<!doctype html><html><body style="margin:0"><div style="height:3000px;background:linear-gradient(#fff,#000)"><h1>LP</h1></div></body></html>"#;
        let drawn = draw_in(&tab, tall, site.trim_end_matches('/'), client.clone()).await.unwrap();
        assert_eq!(drawn.pictures.len(), 3, "{}", drawn.shown);
        assert!(drawn.shown.starts_with("ページ全体"), "{}", drawn.shown);
        let top = image::load_from_memory(&drawn.pictures[0]).unwrap();
        assert_eq!((top.width(), top.height()), (1024, 1024), "a desktop's width at 0.8");
        if let Some(out) = &out {
            std::fs::write(out.join("design-top.png"), &drawn.pictures[0]).unwrap();
        }
        // A page made for A4 with no sheets is laid out at the paper's width, as the design area lays it out.
        let a4 = r#"<!doctype html><html><head><style>@page { size: A4; margin: 0 } body{margin:0} p{width:100%;height:20px;background:#00ff00}</style></head><body><p></p><div style="height:1500px"></div></body></html>"#;
        let drawn = draw_in(&tab, a4, site.trim_end_matches('/'), client).await.unwrap();
        let first = image::load_from_memory(&drawn.pictures[0]).unwrap();
        // 794 x 1123 at 1024 / 1123.
        assert_eq!(first.height(), 1024, "{}", drawn.shown);
        assert!(first.width().abs_diff(724) <= 1, "laid out at the paper's width: {}", first.width());
        assert_eq!(drawn.pictures.len(), 2, "{}", drawn.shown);
        browsers.stop_all().await;
        let _ = std::fs::remove_dir_all(homes);
    }

    fn ask(method: &str, url: &str) -> Asked {
        Asked { url: url.to_string(), method: method.to_string(), headers: vec![] }
    }

    #[tokio::test]
    async fn the_page_is_given_the_design_and_the_screens_files_alone() {
        let client = reqwest::Client::new();
        // A site that answers nothing: a screen's file is asked of it (and fails), never of another.
        let site = "http://127.0.0.1:9";
        let design = Bytes::from_static(b"<h1>LP</h1>");
        let given = answer(site, &client, &design, ask("GET", &format!("{ORIGIN}{PAGE_PATH}"))).await;
        let Answered::Response { status, body, headers } = given else { panic!("the design is answered") };
        assert_eq!((status, body.as_ref()), (200, b"<h1>LP</h1>".as_ref()));
        assert!(headers.iter().any(|(name, value)| name == "content-type" && value.starts_with("text/plain")));
        for refused in [ask("POST", &format!("{ORIGIN}{PAGE_PATH}")), ask("GET", "https://example.com/a.png"), ask("GET", "data:image/png;base64,AA==")] {
            assert!(matches!(answer(site, &client, &design, refused).await, Answered::Refused));
        }
        for path in ["/api/fs/list", "/dav/x", "/a/../api"] {
            let Answered::Response { status, .. } = answer(site, &client, &design, ask("GET", &format!("{ORIGIN}{path}"))).await else { panic!("{path}") };
            assert_eq!(status, 404, "{path}");
        }
    }
}
