//! A design drawn as the design area shows it, for the model that made it
//! (design-capture-for-model-2026-12-01.md, design-scripts-run-2026-12-09.md):
//! what `design_create` and `design_update` show the model
//! (`ai_harness::DesignViews`), so it checks its work without opening the
//! page in the conversation's browser; and where `design_run_script` runs a
//! script of the model's in the design once.
//!
//! The design area runs the page's scripts (in the chat's two frames), so the
//! page is drawn here with them running too. Three steps, in a page of the
//! user's browser on the server that is not the conversation's ([`PAGE`]):
//!
//! 1. The screen's `/design-view` (`pages/DesignView.tsx`) is opened with
//!    every request answered by the server (`Tab::serve`): the screen's files
//!    from the app's site, the design from [`PAGE_PATH`], anything else
//!    refused. It makes the copy without scripts (`staticDesignDocument`) and
//!    says what paper the design area lays the design out at.
//! 2. The design itself is drawn at that width with its scripts running, under the
//!    policy of the design area's frame (`Tab::draw_running`): the scripts, styles,
//!    fonts and pictures of `https:` addresses it names are fetched by the server and
//!    handed to it (`services::browser::web`: no cookie of the browser, public addresses
//!    only; html-external-scripts-2026-12-11.md), every other request fails and no
//!    socket opens; after the storage the frame gives a page ([`FIRST`]). It is given
//!    until its loads are answered, then [`SETTLE`] to draw itself; a page still loading
//!    after 15 seconds is taken as it stands, and the model is told so. A page whose script never ends is
//!    stopped and the copy without scripts drawn in its place, and the model
//!    is told so.
//! 3. Its sheets are taken, and what its console said while it was drawn.
//!
//! Nothing here asks the user: the page is the user's own browser's, the
//! conversation's page is left as it is, it holds no login (no cookie goes with a
//! request of it), and every request it makes is answered by the server or refused.
//! What its scripts reach is what the design area's frame in the user's own browser
//! reaches: the `https:` addresses its policy names (the address of a picture or a
//! script can carry what the page holds: the user asked for this on 2026-12-11,
//! html-external-scripts-2026-12-11.md), and WebRTC's TURN over TCP through the
//! browser's proxy (design-scripts-run-2026-12-09.md, decision 7).

use crate::ai_chat::view_page::{is_screen_file, not_found, screen_file};
use crate::services::browser::tab::{Answered, Answerer, Asked, Tab, Viewport};
use crate::services::browser::web;
use crate::services::browser::Limits;
use crate::services::context::AppContext;
use ai_harness::{DesignRun, DesignShots};
use bytes::Bytes;
use serde_json::Value;
use std::ops::AsyncFnOnce;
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
/// How long a design's scripts are given to draw it, after it is shown (`Tab::preview` waits 0.8 s).
const SETTLE: Duration = Duration::from_millis(700);
/// How long the page's thread may be held by a script before the page is taken as stopped.
const ANSWER_WAIT: Duration = Duration::from_secs(3);
/// How long a script of `design_run_script` may run, and how long the page is given after it.
const SCRIPT_WAIT: Duration = Duration::from_secs(10);
const AFTER_SCRIPT: Duration = Duration::from_millis(400);
/// The most console lines told the model, and the most of each.
const MAX_CONSOLE_LINES: usize = 20;
const MAX_CONSOLE_CHARS: usize = 400;
/// The most of a script's value told the model.
const MAX_VALUE_CHARS: usize = 4_000;
/// The most pictures one call shows the model: a picture is a thousand or two of the
/// window's tokens (a small window, as dev's 16k, holds a few of them with the prompt).
const MAX_PICTURES: usize = 3;
/// A page without sheets is shown from its top in pieces this tall (CSS pixels).
const PIECE: f64 = 1280.0;
/// The longest side of a picture, in pixels: a desktop's width drawn at 0.8.
const EDGE: f64 = 1024.0;
/// The most a design posted may be, its pictures in it (the export's).
const MAX_HTML_BYTES: usize = super::export::EXPORT_HTML_MAX_BYTES;

/// What runs before the design's own scripts: the storage the design area's frame gives a
/// page (`simulation-frame.html`), so a page that keeps a value in `localStorage` draws here
/// as it draws there. The page is an opaque origin, where reading the real ones throws.
const FIRST: &str = r#"<script>(function () {
  function memoryStorage() {
    var items = new Map();
    var api = {
      get length() { return items.size; },
      key: function (i) { var k = Array.from(items.keys())[i]; return k === undefined ? null : k; },
      getItem: function (k) { k = String(k); return items.has(k) ? items.get(k) : null; },
      setItem: function (k, v) { items.set(String(k), String(v)); },
      removeItem: function (k) { items.delete(String(k)); },
      clear: function () { items.clear(); },
    };
    return new Proxy(api, {
      get: function (t, p) { return p in t || typeof p !== 'string' ? t[p] : items.has(p) ? items.get(p) : undefined; },
      set: function (t, p, v) { if (typeof p === 'string' && !(p in t)) items.set(p, String(v)); return true; },
      has: function (t, p) { return p in t || items.has(p); },
      deleteProperty: function (t, p) { items.delete(p); return true; },
      ownKeys: function () { return Array.from(items.keys()); },
      getOwnPropertyDescriptor: function (t, p) {
        return items.has(p) ? { value: items.get(p), writable: true, enumerable: true, configurable: true } : undefined;
      },
    });
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try { void window[name]; } catch (e) {
      Object.defineProperty(window, name, { value: memoryStorage(), configurable: true });
    }
  });
  try { void document.cookie; } catch (e) {
    Object.defineProperty(document, 'cookie', { get: function () { return ''; }, set: function () {}, configurable: true });
  }
})();</script>"#;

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

/// What the console lines kept are: for a drawing its errors and warnings, for a script
/// run everything it said.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Heard {
    Troubles,
    All,
}

/// The tab of `uid`'s browser a design is drawn in, held for the call.
async fn with_page<T>(app: &AppContext, uid: u32, html: &str, work: impl AsyncFnOnce(&Arc<Tab>, &str) -> Result<T, String>) -> Result<T, String> {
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
    let done = work(&tab, site.trim_end_matches('/')).await;
    // The page lets go of the design, and runs scripts again (the screen's page needs them).
    let _ = tab.allow_scripts().await;
    let _ = tab.preview("").await;
    done
}

/// `html` drawn for `uid` as the design area shows it: the first sheets, or the top of
/// a page without them, what of it they show, and what its console said.
pub(crate) async fn draw_design(app: &AppContext, uid: u32, html: &str) -> Result<DesignShots, String> {
    let client = app.clients.support.clone();
    with_page(app, uid, html, async |tab, site| draw_in(tab, html, site, client).await).await
}

/// `html` drawn for `uid` as [`draw_design`] draws it, `script` run in it once, and the page
/// taken after: the script's value, and what the console said from the start.
pub(crate) async fn run_in_design(app: &AppContext, uid: u32, html: &str, script: &str) -> Result<DesignRun, String> {
    let client = app.clients.support.clone();
    with_page(app, uid, html, async |tab, site| run_in(tab, html, script, site, client).await).await
}

async fn draw_in(tab: &Arc<Tab>, html: &str, site: &str, client: reqwest::Client) -> Result<DesignShots, String> {
    let shown = show_running(tab, html, site, client).await?;
    let mut shots = shots_of(tab, &shown).await?;
    shots.console = console_of(tab, Heard::Troubles).await;
    shots.stopped = shown.stopped;
    shots.late = shown.late;
    Ok(shots)
}

async fn run_in(tab: &Arc<Tab>, html: &str, script: &str, site: &str, client: reqwest::Client) -> Result<DesignRun, String> {
    let shown = show_running(tab, html, site, client).await?;
    if let Some(why) = shown.stopped {
        return Err(format!("{why}。スクリプトは動かせませんでした"));
    }
    // A script stopped by its time is answered by the browser with an error of its own ("Internal error").
    let said = tab.run_script(script, SCRIPT_WAIT).await.unwrap_or_else(|error| {
        serde_json::json!({"ok": false, "error": format!("スクリプトが {} 秒のうちに終わらなかったか、ブラウザが答えませんでした ({error})", SCRIPT_WAIT.as_secs())})
    });
    let value = if said.get("ok").and_then(Value::as_bool) == Some(true) {
        let value = said.get("value").cloned().unwrap_or(Value::Null);
        let text = match value {
            Value::String(text) => text,
            other => other.to_string(),
        };
        Ok(clipped(&text, MAX_VALUE_CHARS))
    } else {
        Err(said.get("error").and_then(Value::as_str).unwrap_or("スクリプトが失敗しました").to_string())
    };
    tokio::time::sleep(AFTER_SCRIPT).await;
    // A script that set something going that never ends: the page is drawn as it stands.
    let stopped = (!tab.answers_within(ANSWER_WAIT).await).then(|| "スクリプトの後、ページが止まったので、その時の姿を撮りました".to_string());
    if stopped.is_some() {
        tab.stop_scripts().await.map_err(|error| error.to_string())?;
    }
    let mut shots = shots_of(tab, &shown).await?;
    shots.console = console_of(tab, Heard::All).await;
    shots.stopped = stopped;
    shots.late = shown.late;
    Ok(DesignRun { value, shots })
}

/// A design shown in the page: the copy the screen made (for its paper), and whether its
/// scripts had to be stopped.
struct Shown {
    copy: Copy,
    stopped: Option<String>,
    /// That it was still loading from the web when it was taken.
    late: Option<String>,
}

/// `html` shown with its scripts running at the width the design area lays it out at; a page
/// whose script never ends is stopped and the copy without scripts shown in its place.
async fn show_running(tab: &Arc<Tab>, html: &str, site: &str, client: reqwest::Client) -> Result<Shown, String> {
    // A page stopped before (`Tab::stop_scripts`) left scripts off; the screen's page needs them.
    tab.allow_scripts().await.map_err(|error| error.to_string())?;
    let copy = copy_of(tab, html, site, client).await?;
    // What the console holds from here on is the design's.
    tab.console(true).await.map_err(|error| error.to_string())?;
    // The width the design area lays it out at: its paper's, else a desktop's.
    let width = paper_width(&copy);
    let drawn = tab.draw_running(html, width, FIRST, web::answerer()).await;
    tokio::time::sleep(SETTLE).await;
    if let Ok(loaded) = drawn {
        if tab.answers_within(ANSWER_WAIT).await {
            let late = (!loaded).then(|| "ページが外 (https) から読むファイルが 15 秒で読み終わらず、その時の姿を撮りました".to_string());
            return Ok(Shown { copy, stopped: None, late });
        }
    }
    // A script that never ends holds the page: it is stopped, and the copy without scripts drawn.
    tab.stop_scripts().await.map_err(|error| error.to_string())?;
    tab.draw_static(&copy.html, width).await.map_err(|error| error.to_string())?;
    let why = match drawn {
        Err(error) => format!("ページを描く途中で止まりました ({error})"),
        Ok(_) => format!("ページのスクリプトが {} 秒たっても終わらず、ページが止まっていました", ANSWER_WAIT.as_secs()),
    };
    Ok(Shown { copy, stopped: Some(why), late: None })
}

fn paper_width(copy: &Copy) -> u32 {
    copy.paper.map_or(WIDTH, |[width, _]| width.round().clamp(200.0, 4000.0) as u32)
}

/// The pictures of the page shown: its first sheets, or its top in pieces.
async fn shots_of(tab: &Arc<Tab>, shown: &Shown) -> Result<DesignShots, String> {
    let sheets = tab.sheets().await.map_err(|error| error.to_string())?;
    let found = tab.ask_page("() => !!document.querySelector('[data-design-page]')", &Value::Null).await.ok().and_then(|found| found.as_bool()).unwrap_or(false);
    let papers = found && !sheets.is_empty();
    let (areas, words) = if papers {
        let areas: Vec<[f64; 4]> = sheets.iter().take(MAX_PICTURES).map(|sheet| sheet.area).collect();
        let words = if sheets.len() > areas.len() { format!("紙 {} 枚のうち初めの {} 枚", sheets.len(), areas.len()) } else { format!("紙 {} 枚の全部", sheets.len()) };
        (areas, words)
    } else {
        let whole = sheets.first().map(|sheet| sheet.area).ok_or("描くものがありません")?;
        // A page made for paper is shown a paper's height at a time.
        pieces_of(whole, shown.copy.paper.map_or(PIECE, |[_, height]| height.max(100.0)))
    };
    let mut pictures = Vec::with_capacity(areas.len());
    for area in areas {
        let scale = (EDGE / area[2].max(area[3]).max(1.0)).min(1.0);
        pictures.push(tab.shot_of_area(area, scale).await.map_err(|error| error.to_string())?);
    }
    Ok(DesignShots { pictures, shown: words, ..DesignShots::default() })
}

/// What the page's console said since it was shown: as lines for the model, the last
/// [`MAX_CONSOLE_LINES`] of them.
async fn console_of(tab: &Arc<Tab>, heard: Heard) -> Vec<String> {
    let Ok(said) = tab.console(false).await else {
        return Vec::new();
    };
    let lines: Vec<String> = said
        .get("messages")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|message| {
            let level = message.get("level").and_then(Value::as_str).unwrap_or("log");
            let text = message.get("text").and_then(Value::as_str).unwrap_or_default();
            let trouble = matches!(level, "error" | "exception" | "assert" | "warning" | "warn");
            (heard == Heard::All || trouble).then(|| format!("[{level}] {}", clipped(text, MAX_CONSOLE_CHARS)))
        })
        .collect();
    let skip = lines.len().saturating_sub(MAX_CONSOLE_LINES);
    lines.into_iter().skip(skip).collect()
}

fn clipped(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let mut cut: String = text.chars().take(max).collect();
    cut.push('…');
    cut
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
    /// screen makes the copy, the page's scripts run (design-scripts-run-2026-12-09.md),
    /// its sheets are taken (three of five), a page without sheets is taken from its top in
    /// pieces, its errors are told, a page that never stops is drawn without its scripts, and
    /// a script is run in a design. The pictures are written to `RAG_TEST_VIEW_OUT` when it
    /// names a folder.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_design_is_drawn_as_the_design_area_shows_it() {
        let (Some(program), Some(site)) = (std::env::var_os("RAG_TEST_CHROMIUM"), std::env::var("RAG_TEST_APP_SITE").ok()) else {
            rag_core::converter::skipped("RAG_TEST_CHROMIUM and RAG_TEST_APP_SITE name no Chromium and site");
            return;
        };
        const OWNER: u32 = 1000;
        let homes = crate::common::scratch::test_root().join(format!("rag-design-view-browsers-{}", uuid::Uuid::new_v4()));
        let browsers = crate::services::browser::Browsers::for_tests(std::path::PathBuf::from(program), homes.clone(), false);
        let limits = Limits { idle: Duration::from_secs(600), max_running: 1, memory_mb: 2048 };
        let tab = browsers.tab(OWNER, PAGE, limits).await.unwrap();
        let out = std::env::var_os("RAG_TEST_VIEW_OUT").map(std::path::PathBuf::from);
        let site = site.trim_end_matches('/');
        let client = reqwest::Client::new();
        // Each sheet red; the page's script makes them blue, keeps a value, and says one error.
        let sheet = r#"<section data-design-page style="width:600px;height:400px;background:#ff0000;margin:0"><h1>Slide</h1></section>"#;
        let script = "localStorage.setItem('k', 'v'); document.querySelectorAll('section').forEach((s) => s.style.background = localStorage.getItem('k') === 'v' ? '#0000ff' : '#00ff00'); \
                      console.log('quiet'); console.error('boom ' + document.compatMode); fetch('https://example.com/x').catch(() => {});";
        let papers = format!("<!doctype html><html><head><style>body{{margin:0;background:#888}}</style></head><body>{}<script>{script}</script></body></html>", sheet.repeat(5));
        let drawn = draw_in(&tab, &papers, site, client.clone()).await.unwrap();
        assert_eq!(drawn.pictures.len(), MAX_PICTURES);
        assert_eq!(drawn.shown, "紙 5 枚のうち初めの 3 枚");
        assert_eq!(drawn.stopped, None);
        for (at, png) in drawn.pictures.iter().enumerate() {
            let picture = image::load_from_memory(png).unwrap().to_rgb8();
            assert_eq!((picture.width(), picture.height()), (600, 400));
            let corner = picture.get_pixel(590, 390);
            assert!(corner[2] > 200 && corner[0] < 60 && corner[1] < 60, "the sheet is drawn after the page's script, with storage: {corner:?}");
            if let Some(out) = &out {
                std::fs::write(out.join(format!("design-sheet-{at}.png")), png).unwrap();
            }
        }
        // Its error is told (in standards mode: the policy is put after the doctype), not its log.
        assert!(drawn.console.iter().any(|line| line == "[error] boom CSS1Compat"), "{:?}", drawn.console);
        assert!(!drawn.console.iter().any(|line| line.contains("quiet")), "{:?}", drawn.console);
        let tall = r#"<!doctype html><html><body style="margin:0"><div style="height:3000px;background:linear-gradient(#fff,#000)"><h1>LP</h1></div></body></html>"#;
        let drawn = draw_in(&tab, tall, site, client.clone()).await.unwrap();
        assert_eq!(drawn.pictures.len(), 3, "{}", drawn.shown);
        assert!(drawn.shown.starts_with("ページ全体"), "{}", drawn.shown);
        assert!(drawn.console.is_empty(), "{:?}", drawn.console);
        let top = image::load_from_memory(&drawn.pictures[0]).unwrap();
        assert_eq!((top.width(), top.height()), (1024, 1024), "a desktop's width at 0.8");
        if let Some(out) = &out {
            std::fs::write(out.join("design-top.png"), &drawn.pictures[0]).unwrap();
        }
        // A page made for A4 with no sheets is laid out at the paper's width, as the design area lays it out.
        let a4 = r#"<!doctype html><html><head><style>@page { size: A4; margin: 0 } body{margin:0} p{width:100%;height:20px;background:#00ff00}</style></head><body><p></p><div style="height:1500px"></div></body></html>"#;
        let drawn = draw_in(&tab, a4, site, client.clone()).await.unwrap();
        let first = image::load_from_memory(&drawn.pictures[0]).unwrap();
        // 794 x 1123 at 1024 / 1123.
        assert_eq!(first.height(), 1024, "{}", drawn.shown);
        assert!(first.width().abs_diff(724) <= 1, "laid out at the paper's width: {}", first.width());
        assert_eq!(drawn.pictures.len(), 2, "{}", drawn.shown);
        // A page that never stops is drawn without its scripts, and said to be.
        let stuck = r#"<!doctype html><html><body style="margin:0;background:#ff0000"><div style="height:500px"></div><script>setTimeout(() => { document.body.style.background = '#0000ff'; for (;;) {} }, 50)</script></body></html>"#;
        let started = Instant::now();
        let drawn = draw_in(&tab, stuck, site, client.clone()).await.unwrap();
        assert!(drawn.stopped.is_some(), "{drawn:?}");
        assert!(started.elapsed() < Duration::from_secs(40), "{:?}", started.elapsed());
        let picture = image::load_from_memory(&drawn.pictures[0]).unwrap().to_rgb8();
        assert!(picture.get_pixel(10, 10)[0] > 200, "the copy without scripts: {:?}", picture.get_pixel(10, 10));
        // The page after it draws with its scripts again.
        let drawn = draw_in(&tab, &papers, site, client.clone()).await.unwrap();
        assert_eq!(drawn.stopped, None);
        let picture = image::load_from_memory(&drawn.pictures[0]).unwrap().to_rgb8();
        assert!(picture.get_pixel(590, 390)[2] > 200, "{:?}", picture.get_pixel(590, 390));
        // A script run once: its value (a top-level await), what it logged, and the page after it.
        let run = run_in(&tab, &papers, "document.querySelector('section').style.background = '#00ff00'; console.log('ran'); await Promise.resolve(document.querySelectorAll('section').length)", site, client.clone()).await.unwrap();
        assert_eq!(run.value, Ok("5".to_string()));
        assert!(run.shots.console.iter().any(|line| line == "[log] ran") && run.shots.console.iter().any(|line| line == "[log] quiet"), "{:?}", run.shots.console);
        let picture = image::load_from_memory(&run.shots.pictures[0]).unwrap().to_rgb8();
        assert!(picture.get_pixel(590, 390)[1] > 200 && picture.get_pixel(590, 390)[2] < 60, "{:?}", picture.get_pixel(590, 390));
        // One that fails says why; one that never ends is stopped by its time.
        let run = run_in(&tab, &papers, "null.x", site, client.clone()).await.unwrap();
        assert!(run.value.as_ref().is_err_and(|why| why.contains("TypeError")), "{:?}", run.value);
        let run = run_in(&tab, &papers, "for (;;) {}", site, client.clone()).await.unwrap();
        assert!(run.value.as_ref().is_err_and(|why| why.contains("10 秒")), "{:?}", run.value);
        assert_eq!(run.shots.pictures.len(), MAX_PICTURES, "the page is drawn after it");
        browsers.stop_all().await;
        let _ = std::fs::remove_dir_all(homes);
    }

    fn ask(method: &str, url: &str) -> Asked {
        Asked { url: url.to_string(), method: method.to_string(), headers: vec![], kind: String::new() }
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
