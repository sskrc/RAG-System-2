//! A conversation's page in its user's browser: what the chat's `browser_*` tools
//! do to it, what the live view shows of it (the screencast) and what the user
//! does in it there (browser-server-chromium-2026-11-29.md K6–K9, K16).

use super::cdp::{Cdp, CdpError, Event};
use super::outline;
use super::scripts;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use bytes::Bytes;
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{broadcast, watch};

/// The long side of a picture of the page (CSS pixels at most): what the model is shown of one
/// as it is (`image_copy` keeps 1536), so a click by its pixels lands where it points.
const SHOT_SIDE: f64 = 1536.0;
/// The most of a page a picture of the whole of it holds (CSS pixels down).
const FULL_PAGE_HEIGHT: f64 = 8000.0;

/// How many of the console's messages and of the requests a page keeps.
const RECORDED: usize = 200;

/// The most elements and runs of text a page is read as (`scripts::SNAPSHOT`): a page past it
/// is read to there, and said to be cut.
const MAX_NODES: usize = 6000;

/// The page's size when no one is watching it yet.
/// A sheet of a page drawn for its export (`Tab::sheets`, `Tab::lift_words`).
#[derive(Debug, Clone, serde::Deserialize)]
pub struct Sheet {
    /// `[x, y, width, height]` in the document's CSS pixels.
    pub area: [f64; 4],
    /// Its words lifted out as text boxes (`Tab::lift_words`; none from `Tab::sheets`).
    #[serde(default)]
    pub boxes: Vec<TextBox>,
}

/// The most a page's words are lifted out as: boxes and characters in all, runs in a
/// box, characters in a run.
#[derive(Debug, Clone, Copy)]
pub struct LiftLimits {
    pub boxes: usize,
    pub chars: usize,
    pub runs: usize,
    pub run_chars: usize,
}

/// A block's words on a sheet, lifted out of the page (`scripts::LIFT_WORDS`).
#[derive(Debug, Clone, serde::Deserialize)]
pub struct TextBox {
    /// `[x, y, width, height]` in the document's CSS pixels: whole lines, their leading too.
    pub area: [f64; 4],
    /// `l`, `ctr`, `r` or `just`.
    pub align: String,
    /// Whether the words ran over more than one line (and wrap at the box's width).
    pub wrap: bool,
    /// The pitch of its lines, CSS pixels, where known.
    pub line: Option<f64>,
    pub runs: Vec<TextRun>,
}

/// A run of words in one style, or a line break (`br`).
#[derive(Debug, Clone, Default, serde::Deserialize)]
#[serde(default)]
pub struct TextRun {
    pub text: String,
    pub br: bool,
    /// CSS pixels.
    pub size: f64,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    /// `rrggbb`.
    pub color: String,
    pub alpha: f64,
    /// The CSS `font-family` list.
    pub font: String,
    /// Letter spacing, CSS pixels.
    pub spacing: f64,
    /// Raised (`30`, superscript) or lowered (`-25`), in percent of the size.
    pub shift: i32,
}

pub const DEFAULT_VIEWPORT: Viewport = Viewport { width: 1280, height: 800, dpr: 1.0, mobile: false };

/// How big a viewport may be asked for (CSS pixels), and how dense.
const MIN_SIDE: u32 = 200;
const MAX_SIDE: u32 = 4000;
const MAX_DPR: f64 = 3.0;
/// The most pixels a frame of the screencast has on a side: a phone's 3x screen
/// does not need a frame of its own size to be read.
const MAX_FRAME_SIDE: f64 = 1920.0;

/// What a page that is only drawn is put under (a design's copy without scripts, for its export),
/// first in its document (a policy is not taken back by the page): its own styles and inline
/// pictures, nothing fetched from anywhere and no socket.
const OFFLINE_POLICY: &str = "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data: blob:; img-src data: blob:; font-src data: blob:; media-src data: blob:; worker-src blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'\">";

/// What a page shown with its scripts running is put under (a design as the design area runs it,
/// `browser_preview_html`): the policy of the frame the design area runs a design in
/// (`SIMULATION_FRAME_CONTENT_SECURITY_POLICY` of deploy/content-security-policies.env), so the
/// model sees what the user sees: inline scripts and styles, and the scripts, styles, fonts and
/// pictures of `https:` addresses (a CDN's library, html-external-scripts-2026-12-11.md); no
/// fetch, socket, frame, worker or form. Less what a `<meta>` cannot say (`sandbox`) and what this
/// browser does not know (`webrtc`, which would only warn in the console the model reads: its UDP
/// is off, `launch::flags`).
fn running_policy() -> &'static str {
    static POLICY: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    POLICY.get_or_init(|| {
        const POLICIES: &str = include_str!("../../../../../deploy/content-security-policies.env");
        let frame = POLICIES
            .lines()
            .find_map(|line| line.strip_prefix("SIMULATION_FRAME_CONTENT_SECURITY_POLICY="))
            .map(|value| value.trim_matches('"'))
            .expect("deploy/content-security-policies.env defines SIMULATION_FRAME_CONTENT_SECURITY_POLICY");
        let directives: Vec<&str> = frame.split(';').map(str::trim).filter(|directive| !directive.is_empty() && !directive.starts_with("sandbox") && !directive.starts_with("webrtc")).collect();
        format!("<meta http-equiv=\"Content-Security-Policy\" content=\"{}\">", directives.join("; "))
    })
}

/// `html` with `lead` (a policy, and what must run before the page) as the first thing its
/// parser reads after the doctype. The doctype stays first: anything before it puts the page in
/// quirks mode, laid out unlike the screen's frames, which keep it first too (`withLeadingMeta`).
/// The page's own doctype is left where it is; a second one is ignored.
pub(crate) fn under_policy(html: &str, lead: &str) -> String {
    let start = html.trim_start_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}');
    let has_doctype = start.get(..9).is_some_and(|head| head.eq_ignore_ascii_case("<!doctype"));
    if has_doctype {
        format!("<!DOCTYPE html>{lead}{html}")
    } else {
        format!("{lead}{html}")
    }
}

/// How long a click or a key waits to see whether it started a navigation, and how
/// long it then waits for that page; and how long the page is given to settle after.
const NAVIGATION_START_WAIT: Duration = Duration::from_millis(700);
const ACTION_LOAD_WAIT: Duration = Duration::from_secs(15);
const SETTLE: Duration = Duration::from_millis(300);
/// How long an element is waited for to take an action (shown, still, uncovered, enabled; Playwright's
/// `timeouts.action`), looked at this often; and how long the page must not change after an action,
/// at most this long (browser-tools-vs-playwright-mcp-2026-12-11.md K6, K7).
const ACTION_WAIT: Duration = Duration::from_secs(5);
const ACTION_RETRY: Duration = Duration::from_millis(100);
const QUIET_MS: u64 = 300;
const QUIET_MAX_MS: u64 = 3_000;
/// How long a preview's loads from the web (`Tab::preview_running`) are waited for, and how long
/// the page must have asked nothing more to be taken as loaded.
const WEB_LOADS_WAIT: Duration = Duration::from_secs(15);
const WEB_QUIET: Duration = Duration::from_millis(500);

/// A request of a served page (`Tab::serve`), as the server is asked it in place of the network.
#[derive(Debug, Clone)]
pub struct Asked {
    pub url: String,
    pub method: String,
    pub headers: Vec<(String, String)>,
    /// What the browser asks it for (`Document`, `Script`, `Stylesheet`, `Image`, `Font`, ...).
    pub kind: String,
}

/// What the server answers a served page's request with.
#[derive(Debug, Clone)]
pub enum Answered {
    Response { status: u16, headers: Vec<(String, String)>, body: Bytes },
    /// Failed, as a request the network refused.
    Refused,
}

/// What answers a served page's requests: every one of them, the page's own, its frames' and
/// its workers'. Nothing of the page reaches the network.
pub type Answerer = Arc<dyn Fn(Asked) -> futures::future::BoxFuture<'static, Answered> + Send + Sync>;

/// The most one answer to a served page may carry: it goes to the browser as one message.
pub const MAX_ANSWER_BYTES: usize = 96 * 1024 * 1024;

/// The size and the kind of screen the page is laid out for.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Viewport {
    pub width: u32,
    pub height: u32,
    pub dpr: f64,
    pub mobile: bool,
}

impl Viewport {
    /// One that can be asked for: the sides and the density held to what a screen has.
    pub fn held(self) -> Viewport {
        Viewport {
            width: self.width.clamp(MIN_SIDE, MAX_SIDE),
            height: self.height.clamp(MIN_SIDE, MAX_SIDE),
            dpr: if self.dpr.is_finite() { self.dpr.clamp(1.0, MAX_DPR) } else { 1.0 },
            mobile: self.mobile,
        }
    }

    /// The most pixels of a frame of the screencast: the screen's own, held to [`MAX_FRAME_SIDE`].
    fn frame_size(self) -> (u32, u32) {
        let scale = (MAX_FRAME_SIDE / (f64::from(self.width.max(self.height)) * self.dpr)).min(1.0);
        ((f64::from(self.width) * self.dpr * scale).round() as u32, (f64::from(self.height) * self.dpr * scale).round() as u32)
    }
}

/// How the browser calls itself, without "Headless" (sites refuse a headless
/// browser), for a desktop and for a phone.
#[derive(Debug, Clone)]
pub struct Agents {
    pub major: String,
    pub full: String,
}

impl Agents {
    /// From `Browser.getVersion`'s `product` (`HeadlessChrome/158.0.8127.88`).
    pub fn from_product(product: &str) -> Agents {
        let full = product.rsplit('/').next().filter(|version| !version.is_empty()).unwrap_or("158.0.0.0").to_string();
        let major = full.split('.').next().unwrap_or("158").to_string();
        Agents { major, full }
    }

    fn override_for(&self, mobile: bool) -> Value {
        let major = &self.major;
        let (agent, platform) = if mobile {
            (format!("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{major}.0.0.0 Mobile Safari/537.36"), "Android")
        } else {
            (format!("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{major}.0.0.0 Safari/537.36"), "Linux")
        };
        json!({
            "userAgent": agent,
            "acceptLanguage": "ja,en-US;q=0.8,en;q=0.6",
            "platform": if mobile { "Linux armv8l" } else { "Linux x86_64" },
            "userAgentMetadata": {
                "brands": [{"brand": "Chromium", "version": major}, {"brand": "Not_A Brand", "version": "24"}],
                "fullVersionList": [{"brand": "Chromium", "version": self.full}, {"brand": "Not_A Brand", "version": "24.0.0.0"}],
                "fullVersion": self.full,
                "platform": platform,
                "platformVersion": "",
                "architecture": if mobile { "arm" } else { "x86" },
                "model": "",
                "mobile": mobile,
            },
        })
    }
}

/// Why a tab could not do what it was asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TabError {
    /// The browser is gone (it ended, crashed or ran out of memory).
    Gone,
    /// The page's renderer crashed: the tab is made again at the next call.
    Crashed,
    /// The browser did not answer in time.
    Timeout(String),
    /// What was asked cannot be done to this page (its words, for the model).
    Refused(String),
}

impl std::fmt::Display for TabError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TabError::Gone => write!(f, "the browser is gone"),
            TabError::Crashed => write!(f, "the page crashed"),
            TabError::Timeout(what) => write!(f, "{what} did not answer in time"),
            TabError::Refused(words) => write!(f, "{words}"),
        }
    }
}

impl From<CdpError> for TabError {
    fn from(error: CdpError) -> Self {
        match error {
            CdpError::Closed => TabError::Gone,
            CdpError::Timeout(method) => TabError::Timeout(method),
            CdpError::Answered(words) => TabError::Refused(words),
        }
    }
}

/// A file the page downloads.
#[derive(Debug, Clone)]
pub struct Download {
    pub guid: String,
    /// The name it suggests (only a plain file name: no folder).
    pub name: String,
    pub url: String,
    pub bytes: u64,
    pub state: DownloadState,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DownloadState {
    Going,
    /// Saved, at this place (the browser's, to be taken in and removed).
    Done(PathBuf),
    /// Not saved: why.
    Failed(String),
}

/// A name a download suggests, as a file of the conversation may be called: its last part,
/// with nothing that walks out of a folder or that a shell would read.
pub fn download_name(suggested: &str) -> String {
    let last = suggested.rsplit(['/', '\\']).next().unwrap_or_default();
    let cleaned: String = last.chars().filter(|c| !c.is_control()).collect::<String>().trim().trim_start_matches('.').chars().take(150).collect();
    if cleaned.is_empty() { "download".to_string() } else { cleaned }
}

/// An element as a card says it acts on it: its role and name as the snapshot words them, and
/// whether it is a password's field (browser-tools-vs-playwright-mcp-2026-12-11.md K8).
#[derive(Debug, Clone, PartialEq, Default, Deserialize)]
pub struct Seen {
    pub role: String,
    pub name: String,
    #[serde(default)]
    pub password: bool,
}

/// Why the element found to act on is not the one its card was answered for (`{role, name}` the
/// card pinned, `expect`; and what was found), or nothing when it is.
pub fn not_as_pinned(expect: &Value, found: &Value) -> Option<String> {
    let text = |value: &Value, key: &str| value.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    let (role, name) = (text(expect, "role"), text(expect, "name"));
    let (now_role, now_name) = (text(found, "role"), text(found, "name"));
    (role != now_role || name != now_name).then(|| format!("確認した要素 ({role} \"{name}\") と今の要素 ({now_role} \"{now_name}\") が違うので実行しませんでした。browser_snapshot で読み直して、もう一度頼み直してください"))
}

/// How a click presses (browser-tools-vs-playwright-mcp-2026-12-11.md S8): which button, once or
/// twice, with which keys held (CDP's bits: Alt 1, Control 2, Meta 4, Shift 8).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Clicks {
    pub button: &'static str,
    pub count: u32,
    pub modifiers: u32,
}

impl Default for Clicks {
    fn default() -> Self {
        Clicks { button: "left", count: 1, modifiers: 0 }
    }
}

impl Clicks {
    /// From a call's `{button, clickCount, modifiers}`.
    pub fn of(arg: &Value) -> Clicks {
        let button = match arg.get("button").and_then(Value::as_str) {
            Some("right") => "right",
            Some("middle") => "middle",
            _ => "left",
        };
        let count = arg.get("clickCount").and_then(Value::as_u64).unwrap_or(1).clamp(1, 2) as u32;
        Clicks { button, count, modifiers: arg.get("modifiers").and_then(Value::as_u64).unwrap_or(0) as u32 & 0xf }
    }

    fn held(self) -> u32 {
        match self.button {
            "right" => 2,
            "middle" => 4,
            _ => 1,
        }
    }
}

/// The key that types `ch` (`key`, `code`, its key code), when one does: the ASCII a keyboard has,
/// and Enter for a new line. Others are put in as an IME puts them (`Input.insertText`).
fn key_of(ch: char) -> Option<(String, String, u32, String)> {
    match ch {
        '\n' => Some(("Enter".into(), "Enter".into(), 13, "\r".into())),
        ' ' => Some((" ".into(), "Space".into(), 32, " ".into())),
        ch if ch.is_ascii_alphabetic() => Some((ch.to_string(), format!("Key{}", ch.to_ascii_uppercase()), u32::from(ch.to_ascii_uppercase()), ch.to_string())),
        ch if ch.is_ascii_digit() => Some((ch.to_string(), format!("Digit{ch}"), u32::from(ch), ch.to_string())),
        ch if ch.is_ascii_graphic() => Some((ch.to_string(), String::new(), 0, ch.to_string())),
        _ => None,
    }
}

/// What the live view is sent.
#[derive(Debug, Clone)]
pub enum Live {
    /// A frame: the CSS size of the page it shows (two little-endian u16s), then the JPEG.
    Frame(Bytes),
    /// The page's address, title and state changed.
    State,
}

/// What the user does in the live view.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum LiveInput {
    Viewport { width: u32, height: u32, dpr: f64, mobile: bool },
    Mouse { kind: String, x: f64, y: f64, #[serde(default)] button: String, #[serde(default)] buttons: u32, #[serde(default)] clicks: u32, #[serde(default)] modifiers: u32 },
    Wheel { x: f64, y: f64, dx: f64, dy: f64, #[serde(default)] modifiers: u32 },
    Key { kind: String, key: String, #[serde(default)] code: String, #[serde(default)] key_code: u32, #[serde(default)] modifiers: u32 },
    Text { text: String },
    /// What an IME is composing (not yet committed), shown in the page as it is typed;
    /// `cursor` is where the caret is in it. An empty text ends the composition.
    Compose { text: String, #[serde(default)] cursor: Option<u32> },
    Nav { action: String, #[serde(default)] url: Option<String> },
}

#[derive(Debug, Clone, Default)]
struct State {
    url: String,
    title: String,
    loading: bool,
    crashed: bool,
    offline: bool,
    /// The page shown is a preview whose `https:` loads the server fetches for it
    /// (`Tab::show_offline` with an answerer of [`super::web`]): a navigation of it is aborted.
    web: bool,
    /// What the page did by itself that a call that reads it says next (a dialog it opened, a window,
    /// a file's chooser), the oldest first, [`MAX_NOTICES`] at most.
    notices: Vec<Notice>,
    /// The file input whose chooser the page opened (`Page.fileChooserOpened`), until the document goes.
    chooser: Option<Chooser>,
}

/// What a call to give files is told when no file input asked for them.
pub const NO_CHOOSER: &str = "ファイルの選択が開いていません。先にファイルの欄を browser_click で押してください";

/// The most notices a page keeps until a call takes them.
const MAX_NOTICES: usize = 10;

/// What the page did by itself, told to the model with the next call that reads the page
/// (browser-tools-vs-playwright-mcp-2026-12-11.md S6).
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
#[serde(tag = "notice", rename_all = "snake_case")]
pub enum Notice {
    /// A dialog (`alert`, `confirm`, `prompt`, `beforeunload`): what it said, and whether it was
    /// accepted (an alert is closed; a confirm or a prompt is declined).
    Dialog { kind: String, message: String, accepted: bool },
    /// A new window, opened in the page instead.
    Popup { url: String },
    /// A file's chooser, held (`Page.setInterceptFileChooserDialog`).
    FileChooser { multiple: bool },
}

/// A file input whose chooser the page opened: what files are given to.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Chooser {
    pub backend_node_id: i64,
    pub multiple: bool,
}

/// One conversation's page.
pub struct Tab {
    cdp: Arc<Cdp>,
    pub target: String,
    session: String,
    frame: Mutex<String>,
    agents: Agents,
    viewport: Mutex<Viewport>,
    state: Mutex<State>,
    /// Counts of the main frame's loads and of the navigations it started.
    loads: watch::Sender<u64>,
    starts: watch::Sender<u64>,
    live: broadcast::Sender<Live>,
    viewers: AtomicUsize,
    screencasting: AtomicBool,
    pending_ack: Mutex<Option<i64>>,
    last_frame: Mutex<Option<Bytes>>,
    /// The scale of the last picture the model was shown (its pixels per page pixel) and the
    /// layout it was taken in: what a click by that picture's pixels is taken back with.
    shot_scale: Mutex<Option<(f64, Viewport)>>,
    /// What a native drag carried, while `drag` holds drags (`Input.dragIntercepted`).
    dragged: Mutex<Option<Value>>,
    /// The frames of the page (the main one and the ones in it): whose a download is.
    frames: Mutex<std::collections::HashSet<String>>,
    /// The downloads of the page, from their start until a call takes them.
    downloads: Mutex<Vec<Download>>,
    /// Whether the page's console and requests are recorded (from the first call that asks,
    /// or a preview: the notices are not turned on for every page a site could see them on).
    devtools: AtomicBool,
    console: Mutex<std::collections::VecDeque<Value>>,
    requests: Mutex<std::collections::VecDeque<Value>>,
    /// The number the next element read is given (`scripts::SNAPSHOT`): never given twice, here or
    /// in a page made again for the same conversation (`Browsers::tab`), so a number read before is
    /// its element or none (browser-tools-vs-playwright-mcp-2026-12-11.md K1).
    next_ref: Arc<AtomicU64>,
    /// Counts the documents the main frame has had (a move within one is not a new one).
    documents: AtomicU64,
    /// The page as it was last read, and the document it was read in: what an action's change is
    /// told against, and what a card says of an element.
    last_read: Mutex<Option<(u64, Arc<outline::Page>)>>,
    /// The copies of the conversation's files given to a file input (`Tab::upload`): removed when
    /// the document goes, or the page (browser-tools-vs-playwright-mcp-2026-12-11.md S9).
    uploads: Mutex<Vec<super::uploads::Upload>>,
    /// One call of the model's at a time.
    turns: tokio::sync::Mutex<()>,
    used: Mutex<Instant>,
    /// While the page is served (`Tab::serve`): what answers its requests.
    answerer: Mutex<Option<Answerer>>,
    /// The served page's requests being answered now, and when the last was answered.
    answering: AtomicUsize,
    answered_at: Mutex<Instant>,
}

impl Tab {
    /// A new page in the browser `cdp` talks to, laid out for `viewport`.
    pub async fn open(cdp: Arc<Cdp>, agents: Agents, viewport: Viewport, next_ref: Arc<AtomicU64>) -> Result<Arc<Tab>, TabError> {
        let target = cdp.call(None, "Target.createTarget", json!({"url": "about:blank"})).await?;
        let target = target.get("targetId").and_then(Value::as_str).ok_or_else(|| TabError::Refused("no target".to_string()))?.to_string();
        let attached = cdp.call(None, "Target.attachToTarget", json!({"targetId": target, "flatten": true})).await?;
        let session = attached.get("sessionId").and_then(Value::as_str).ok_or_else(|| TabError::Refused("no session".to_string()))?.to_string();
        let events = cdp.listen(&session);
        let tab = Arc::new(Tab {
            cdp: cdp.clone(),
            target,
            session,
            frame: Mutex::new(String::new()),
            agents,
            viewport: Mutex::new(viewport.held()),
            state: Mutex::new(State { url: "about:blank".to_string(), ..State::default() }),
            loads: watch::channel(0).0,
            starts: watch::channel(0).0,
            live: broadcast::channel(4).0,
            viewers: AtomicUsize::new(0),
            screencasting: AtomicBool::new(false),
            pending_ack: Mutex::new(None),
            last_frame: Mutex::new(None),
            shot_scale: Mutex::new(None),
            dragged: Mutex::new(None),
            frames: Mutex::new(std::collections::HashSet::new()),
            downloads: Mutex::new(Vec::new()),
            devtools: AtomicBool::new(false),
            console: Mutex::new(std::collections::VecDeque::new()),
            requests: Mutex::new(std::collections::VecDeque::new()),
            next_ref,
            documents: AtomicU64::new(0),
            last_read: Mutex::new(None),
            uploads: Mutex::new(Vec::new()),
            turns: tokio::sync::Mutex::new(()),
            used: Mutex::new(Instant::now()),
            answerer: Mutex::new(None),
            answering: AtomicUsize::new(0),
            answered_at: Mutex::new(Instant::now()),
        });
        tokio::spawn(Tab::follow(Arc::downgrade(&tab), events));
        let session = Some(tab.session.as_str());
        for (method, params) in [
            ("Page.enable", json!({})),
            ("Page.setLifecycleEventsEnabled", json!({"enabled": true})),
            ("Inspector.enable", json!({})),
            ("Page.setInterceptFileChooserDialog", json!({"enabled": true})),
            // The page is the focused one, as a window in front is: keys reach it, and a page that
            // waits for the focus (or stops when it loses it) goes on.
            ("Emulation.setFocusEmulationEnabled", json!({"enabled": true})),
        ] {
            cdp.call(session, method, params).await?;
        }
        let tree = cdp.call(session, "Page.getFrameTree", json!({})).await?;
        if let Some(id) = tree.pointer("/frameTree/frame/id").and_then(Value::as_str) {
            *tab.frame.lock() = id.to_string();
        }
        tab.lay_out(tab.viewport()).await?;
        Ok(tab)
    }

    /// The page's events, until the tab or the browser goes.
    async fn follow(tab: std::sync::Weak<Tab>, mut events: tokio::sync::mpsc::UnboundedReceiver<Event>) {
        while let Some(event) = events.recv().await {
            let Some(tab) = tab.upgrade() else { return };
            tab.on_event(event).await;
        }
    }

    /// The title read again, on a task of its own: the page may be held by a dialog
    /// whose event is still behind this one, and the events must go on meanwhile.
    fn refresh_title_later(self: &Arc<Self>) {
        let tab = self.clone();
        tokio::spawn(async move { tab.refresh_title().await });
    }

    async fn on_event(self: &Arc<Self>, event: Event) {
        let params = &event.params;
        let main = |frame: Option<&str>| frame.is_some_and(|frame| frame == self.frame.lock().as_str());
        match event.method.as_str() {
            "Page.screencastFrame" => {
                let Some(data) = params.get("data").and_then(Value::as_str) else { return };
                let Ok(jpeg) = BASE64.decode(data) else { return };
                let css = |key: &str| params.pointer(&format!("/metadata/{key}")).and_then(Value::as_f64).unwrap_or(0.0).round().clamp(0.0, 65535.0) as u16;
                let mut frame = Vec::with_capacity(jpeg.len() + 4);
                frame.extend_from_slice(&css("deviceWidth").to_le_bytes());
                frame.extend_from_slice(&css("deviceHeight").to_le_bytes());
                frame.extend_from_slice(&jpeg);
                let frame = Bytes::from(frame);
                *self.last_frame.lock() = Some(frame.clone());
                *self.pending_ack.lock() = params.get("sessionId").and_then(Value::as_i64);
                if self.live.send(Live::Frame(frame)).is_err() {
                    // No one is watching any more: the frame is acknowledged here, so the browser does not wait.
                    self.ack_frame().await;
                }
            }
            "Page.frameStartedLoading" if main(params.get("frameId").and_then(Value::as_str)) => {
                self.starts.send_modify(|count| *count += 1);
                self.state.lock().loading = true;
                let _ = self.live.send(Live::State);
            }
            "Page.frameAttached" => {
                if let Some(id) = params.get("frameId").and_then(Value::as_str) {
                    self.frames.lock().insert(id.to_string());
                }
            }
            "Page.frameNavigated" => {
                let frame = params.get("frame");
                if let Some(id) = frame.and_then(|frame| frame.get("id")).and_then(Value::as_str) {
                    self.frames.lock().insert(id.to_string());
                }
                if frame.and_then(|frame| frame.get("parentId")).is_none() {
                    self.documents.fetch_add(1, Ordering::SeqCst);
                    // A chooser is its document's, and so are the files given to it.
                    self.state.lock().chooser = None;
                    self.forget_uploads();
                    if let Some(id) = frame.and_then(|frame| frame.get("id")).and_then(Value::as_str) {
                        *self.frame.lock() = id.to_string();
                    }
                    if let Some(url) = frame.and_then(|frame| frame.get("url")).and_then(Value::as_str) {
                        self.state.lock().url = url.to_string();
                    }
                    let _ = self.live.send(Live::State);
                }
            }
            "Page.navigatedWithinDocument" if main(params.get("frameId").and_then(Value::as_str)) => {
                if let Some(url) = params.get("url").and_then(Value::as_str) {
                    self.state.lock().url = url.to_string();
                }
                let _ = self.live.send(Live::State);
            }
            "Page.loadEventFired" => {
                self.loads.send_modify(|count| *count += 1);
                self.state.lock().loading = false;
                self.refresh_title_later();
            }
            "Page.frameStoppedLoading" if main(params.get("frameId").and_then(Value::as_str)) => {
                self.state.lock().loading = false;
                self.refresh_title_later();
            }
            "Page.javascriptDialogOpening" => {
                let kind = params.get("type").and_then(Value::as_str).unwrap_or("alert");
                let message = params.get("message").and_then(Value::as_str).unwrap_or_default();
                // An alert is closed, a confirm or a prompt is declined: nothing a page asks is agreed to unasked.
                let accept = matches!(kind, "alert" | "beforeunload");
                self.notice(Notice::Dialog { kind: kind.to_string(), message: message.chars().take(300).collect(), accepted: accept });
                let _ = self.cdp.call(Some(&self.session), "Page.handleJavaScriptDialog", json!({"accept": accept})).await;
            }
            "Runtime.consoleAPICalled" => {
                let level = params.get("type").and_then(Value::as_str).unwrap_or("log");
                let text: Vec<String> = params
                    .get("args")
                    .and_then(Value::as_array)
                    .map(|args| {
                        args.iter()
                            .map(|arg| match arg.get("value") {
                                Some(Value::String(text)) => text.clone(),
                                Some(value) if !value.is_null() => value.to_string(),
                                _ => arg.get("description").and_then(Value::as_str).unwrap_or_else(|| arg.get("type").and_then(Value::as_str).unwrap_or("?")).to_string(),
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                self.record_console(level, &text.join(" "));
            }
            "Runtime.exceptionThrown" => {
                let details = params.get("exceptionDetails");
                let text = details.and_then(|details| details.pointer("/exception/description").or_else(|| details.get("text"))).and_then(Value::as_str).unwrap_or("exception");
                self.record_console("exception", text);
            }
            "Log.entryAdded" => {
                let entry = params.get("entry");
                let field = |key: &str| entry.and_then(|entry| entry.get(key)).and_then(Value::as_str).unwrap_or_default();
                let place = if field("url").is_empty() { String::new() } else { format!(" ({})", field("url")) };
                self.record_console(field("level"), &format!("{}{place}", field("text")));
            }
            "Network.requestWillBeSent" => {
                let request = params.get("request");
                let field = |key: &str| request.and_then(|request| request.get(key)).and_then(Value::as_str).unwrap_or_default().to_string();
                let mut requests = self.requests.lock();
                requests.push_back(json!({"id": params.get("requestId"), "method": field("method"), "url": field("url").chars().take(500).collect::<String>(), "type": params.get("type")}));
                while requests.len() > RECORDED {
                    requests.pop_front();
                }
            }
            "Network.responseReceived" | "Network.loadingFailed" => {
                let id = params.get("requestId").cloned().unwrap_or(Value::Null);
                let mut requests = self.requests.lock();
                if let Some(request) = requests.iter_mut().rev().find(|request| request["id"] == id) {
                    if event.method == "Network.responseReceived" {
                        request["status"] = params.pointer("/response/status").cloned().unwrap_or(Value::Null);
                        request["mime"] = params.pointer("/response/mimeType").cloned().unwrap_or(Value::Null);
                    } else {
                        request["failed"] = params.get("errorText").cloned().unwrap_or(Value::Null);
                    }
                }
            }
            "Page.fileChooserOpened" => {
                if let Some(backend_node_id) = params.get("backendNodeId").and_then(Value::as_i64) {
                    let multiple = params.get("mode").and_then(Value::as_str) == Some("selectMultiple");
                    self.state.lock().chooser = Some(Chooser { backend_node_id, multiple });
                    self.notice(Notice::FileChooser { multiple });
                }
            }
            "Input.dragIntercepted" => {
                *self.dragged.lock() = params.get("data").cloned();
            }
            "Inspector.targetCrashed" => {
                self.state.lock().crashed = true;
                self.loads.send_modify(|count| *count += 1);
                let _ = self.live.send(Live::State);
            }
            "Fetch.requestPaused" if self.answerer.lock().is_some() => {
                self.answer_paused(self.session.clone(), params.clone());
            }
            // A frame or a worker of a served page, held before it starts: its requests are
            // answered too, then it goes on. A page that is not served sets no auto-attach.
            "Target.attachedToTarget" => {
                let child = params.get("sessionId").and_then(Value::as_str).unwrap_or_default().to_string();
                if !child.is_empty() {
                    self.follow_child(child);
                }
            }
            "Fetch.requestPaused" => {
                // Only while a preview is shown is Fetch on: every request of it fails. A
                // navigation of the page is aborted, not failed: the preview stays, where a
                // failed one would be replaced by the browser's page of the error.
                if let Some(id) = params.get("requestId").and_then(Value::as_str) {
                    let reason = if params.get("resourceType").and_then(Value::as_str) == Some("Document") { "Aborted" } else { "BlockedByClient" };
                    let _ = self.cdp.call(Some(&self.session), "Fetch.failRequest", json!({"requestId": id, "errorReason": reason})).await;
                }
            }
            _ => {}
        }
    }

    async fn refresh_title(&self) {
        if let Ok(found) = self.evaluate(scripts::WHERE, &Value::Null).await {
            let mut state = self.state.lock();
            if let Some(url) = found.get("url").and_then(Value::as_str) {
                state.url = url.to_string();
            }
            state.title = found.get("title").and_then(Value::as_str).unwrap_or_default().to_string();
        }
        let _ = self.live.send(Live::State);
    }

    /// What the browser's own `Target.targetInfoChanged` says of the page.
    pub fn take_info(&self, url: &str, title: &str) {
        let mut state = self.state.lock();
        let changed = state.url != url || state.title != title;
        state.url = url.to_string();
        state.title = title.to_string();
        drop(state);
        if changed {
            let _ = self.live.send(Live::State);
        }
    }

    /// Whether `frame` is this page's (its main frame, or one in it).
    pub fn has_frame(&self, frame: &str) -> bool {
        *self.frame.lock() == frame || self.frames.lock().contains(frame)
    }

    /// A download of this page began.
    pub fn download_began(&self, download: Download) {
        self.downloads.lock().push(download);
    }

    /// What a download of this page did: its bytes so far, and its end. One past `limit`
    /// is to be cancelled (true).
    pub fn download_went(&self, guid: &str, received: u64, total: u64, state: &str, path: PathBuf, limit: u64) -> Option<bool> {
        let mut downloads = self.downloads.lock();
        let download = downloads.iter_mut().find(|download| download.guid == guid)?;
        download.bytes = received;
        if matches!(download.state, DownloadState::Going) {
            if received > limit || total > limit {
                download.state = DownloadState::Failed(format!("{} MiB を超えるので止めました", limit / (1024 * 1024)));
                return Some(true);
            }
            match state {
                "completed" => download.state = DownloadState::Done(path),
                "canceled" => download.state = DownloadState::Failed("止まりました".to_string()),
                _ => {}
            }
        }
        Some(false)
    }

    /// Whether a download of this page is under way.
    pub fn downloading(&self) -> bool {
        self.downloads.lock().iter().any(|download| matches!(download.state, DownloadState::Going))
    }

    /// The downloads of this page that ended (done or not), taken.
    pub fn take_downloads(&self) -> Vec<Download> {
        let mut downloads = self.downloads.lock();
        let (ended, going): (Vec<Download>, Vec<Download>) = downloads.drain(..).partition(|download| !matches!(download.state, DownloadState::Going));
        *downloads = going;
        ended
    }

    fn record_console(&self, level: &str, text: &str) {
        let mut console = self.console.lock();
        console.push_back(json!({"level": level, "text": text.chars().take(2_000).collect::<String>()}));
        while console.len() > RECORDED {
            console.pop_front();
        }
    }

    /// Turns the recording of the console and the requests on; true when it was on already.
    async fn record_devtools(&self) -> Result<bool, TabError> {
        if self.devtools.swap(true, Ordering::Relaxed) {
            return Ok(true);
        }
        for method in ["Runtime.enable", "Log.enable", "Network.enable"] {
            self.call(method, json!({})).await?;
        }
        Ok(false)
    }

    /// The console's latest messages (and the page's errors), the oldest first.
    pub async fn console(&self, clear: bool) -> Result<Value, TabError> {
        self.touch();
        self.check()?;
        let already = self.record_devtools().await?;
        let mut console = self.console.lock();
        let messages: Vec<Value> = console.iter().cloned().collect();
        if clear {
            console.clear();
        }
        Ok(json!({"recording": already, "messages": messages}))
    }

    /// The page's latest requests (address, method, kind, status or failure), the oldest first.
    pub async fn network(&self, failed_only: bool) -> Result<Value, TabError> {
        self.touch();
        self.check()?;
        let already = self.record_devtools().await?;
        let requests: Vec<Value> = self
            .requests
            .lock()
            .iter()
            .filter(|request| !failed_only || request.get("failed").is_some() || request.get("status").and_then(Value::as_u64).is_some_and(|status| status >= 400))
            .cloned()
            .collect();
        Ok(json!({"recording": already, "requests": requests}))
    }

    /// Runs `expression` in the page (its value as JSON, held to a size), the turn's own.
    pub async fn evaluate_expression(&self, expression: &str) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        let answer = self
            .cdp
            .call_within(Some(&self.session), "Runtime.evaluate", json!({"expression": expression, "returnByValue": true, "awaitPromise": true, "timeout": 10_000}), Duration::from_secs(15))
            .await?;
        if let Some(exception) = answer.get("exceptionDetails") {
            let words = exception.pointer("/exception/description").or_else(|| exception.get("text")).and_then(Value::as_str).unwrap_or("the script failed");
            return Ok(json!({"ok": false, "error": words.chars().take(1_000).collect::<String>()}));
        }
        let value = answer.pointer("/result/value").cloned().unwrap_or_else(|| answer.pointer("/result/description").cloned().unwrap_or(Value::Null));
        Ok(json!({"ok": true, "value": value}))
    }

    /// Whether the page shows a preview, with its network shut.
    pub fn is_offline(&self) -> bool {
        self.state.lock().offline
    }

    /// Cancelled when the browser the page is in goes.
    pub fn gone(&self) -> tokio_util::sync::CancellationToken {
        self.cdp.closed()
    }

    pub fn is_crashed(&self) -> bool {
        self.state.lock().crashed
    }

    pub fn last_used(&self) -> Instant {
        *self.used.lock()
    }

    fn touch(&self) {
        *self.used.lock() = Instant::now();
    }

    pub fn viewport(&self) -> Viewport {
        *self.viewport.lock()
    }

    pub fn viewers(&self) -> usize {
        self.viewers.load(Ordering::Relaxed)
    }

    /// The page's address, title and state, for the live view.
    pub fn state_json(&self) -> Value {
        let state = self.state.lock();
        let viewport = self.viewport();
        json!({
            "t": "state",
            "url": state.url,
            "title": state.title,
            "loading": state.loading,
            "crashed": state.crashed,
            "offline": state.offline,
            "viewport": {"width": viewport.width, "height": viewport.height, "mobile": viewport.mobile},
        })
    }

    fn check(&self) -> Result<(), TabError> {
        if self.cdp.is_closed() {
            return Err(TabError::Gone);
        }
        if self.is_crashed() {
            return Err(TabError::Crashed);
        }
        Ok(())
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value, TabError> {
        self.check()?;
        Ok(self.cdp.call(Some(&self.session), method, params).await?)
    }

    /// `function(argument)` in the page, its value.
    async fn evaluate(&self, function: &str, argument: &Value) -> Result<Value, TabError> {
        let answer = self
            .cdp
            .call(Some(&self.session), "Runtime.evaluate", json!({"expression": scripts::call(function, argument), "returnByValue": true, "awaitPromise": true}))
            .await?;
        if let Some(exception) = answer.get("exceptionDetails") {
            let words = exception.pointer("/exception/description").or_else(|| exception.get("text")).and_then(Value::as_str).unwrap_or("the page's script failed");
            return Err(TabError::Refused(words.chars().take(300).collect()));
        }
        Ok(answer.pointer("/result/value").cloned().unwrap_or(Value::Null))
    }

    /// Lays the page out for `viewport`: its size, its density, a phone's touch and name or a desktop's.
    async fn lay_out(&self, viewport: Viewport) -> Result<(), TabError> {
        let viewport = viewport.held();
        *self.viewport.lock() = viewport;
        self.call(
            "Emulation.setDeviceMetricsOverride",
            json!({"width": viewport.width, "height": viewport.height, "deviceScaleFactor": viewport.dpr, "mobile": viewport.mobile}),
        )
        .await?;
        self.call("Emulation.setTouchEmulationEnabled", json!({"enabled": viewport.mobile, "maxTouchPoints": if viewport.mobile { 5 } else { 1 }})).await?;
        self.call("Emulation.setUserAgentOverride", self.agents.override_for(viewport.mobile)).await?;
        if self.screencasting.load(Ordering::Relaxed) {
            self.start_screencast().await?;
        }
        let _ = self.live.send(Live::State);
        Ok(())
    }

    /// A new size from the live view; the same one again changes nothing.
    pub async fn resize(&self, viewport: Viewport) -> Result<(), TabError> {
        if viewport.held() == self.viewport() {
            return Ok(());
        }
        self.lay_out(viewport).await
    }

    /// Starts the screencast at the viewport's size; one that runs is stopped first (the
    /// browser refuses a second start, and the frames of the old size are done with).
    async fn start_screencast(&self) -> Result<(), TabError> {
        if self.screencasting.swap(false, Ordering::Relaxed) {
            self.call("Page.stopScreencast", json!({})).await?;
            self.pending_ack.lock().take();
        }
        let (width, height) = self.viewport().frame_size();
        self.call("Page.startScreencast", json!({"format": "jpeg", "quality": 70, "maxWidth": width, "maxHeight": height, "everyNthFrame": 1})).await?;
        self.screencasting.store(true, Ordering::Relaxed);
        Ok(())
    }

    /// One more viewer: the frames and the changes of state from now on, the
    /// last frame first. The screencast runs while someone watches.
    pub async fn watch(self: &Arc<Self>) -> Result<(broadcast::Receiver<Live>, Option<Bytes>, Viewer), TabError> {
        let receiver = self.live.subscribe();
        let viewer = Viewer { tab: self.clone() };
        if self.viewers.fetch_add(1, Ordering::Relaxed) == 0 || !self.screencasting.load(Ordering::Relaxed) {
            self.start_screencast().await?;
        }
        self.touch();
        Ok((receiver, self.last_frame.lock().clone(), viewer))
    }

    /// The frame last sent was shown: the browser may send the next. One viewer's
    /// word is enough (the fastest sets the pace; a slower one skips frames).
    pub async fn ack_frame(&self) {
        let pending = self.pending_ack.lock().take();
        if let Some(id) = pending {
            let _ = self.cdp.call(Some(&self.session), "Page.screencastFrameAck", json!({"sessionId": id})).await;
        }
    }

    /// The page's state now, its address and title read from the page first (a page that
    /// changed its title in a script tells no event of it).
    pub async fn fresh_page(&self) -> Value {
        self.refresh_title().await;
        self.page_state()
    }

    /// The page's state now (its address, title, loading or not), as the model reads it. Its
    /// notices stay for the call that takes them ([`Tab::take_notices`]).
    pub fn page_state(&self) -> Value {
        let state = self.state.lock();
        json!({"url": state.url, "title": state.title, "state": if state.loading { "loading" } else { "complete" }})
    }

    /// Something the page did by itself, kept for the next call that reads the page.
    pub fn notice(&self, notice: Notice) {
        let mut state = self.state.lock();
        state.notices.push(notice);
        let over = state.notices.len().saturating_sub(MAX_NOTICES);
        state.notices.drain(..over);
    }

    /// What the page did by itself since they were last taken, the oldest first, taken.
    pub fn take_notices(&self) -> Vec<Notice> {
        std::mem::take(&mut self.state.lock().notices)
    }

    /// The file input whose chooser is open in this document, if one is.
    pub fn chooser(&self) -> Option<Chooser> {
        self.state.lock().chooser
    }

    /// Gives the files at `paths` (copies in `place`, for the browser to read) to the file input whose
    /// chooser is open, as a user's choice in it would (S9). `place` goes with the document.
    pub async fn upload(&self, paths: &[PathBuf], place: super::uploads::Upload) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        // Kept from here: removed with the document even when the input does not take them.
        self.uploads.lock().push(place);
        self.check()?;
        let Some(chooser) = self.chooser() else {
            return Err(TabError::Refused(NO_CHOOSER.to_string()));
        };
        if paths.len() > 1 && !chooser.multiple {
            return Err(TabError::Refused(format!("このファイルの欄は 1 つしか選べません ({} 個を渡されました)", paths.len())));
        }
        let files: Vec<String> = paths.iter().map(|path| path.display().to_string()).collect();
        let (starts, loads) = (*self.starts.borrow(), *self.loads.borrow());
        self.call("DOM.setFileInputFiles", json!({"files": files, "backendNodeId": chooser.backend_node_id})).await?;
        // Chosen: the chooser is answered (another needs the input pressed again).
        self.state.lock().chooser = None;
        self.settle_after(starts, loads).await;
        Ok(json!({"ok": true, "files": paths.len(), "page": self.fresh_page().await}))
    }

    /// Removes the copies given to the page's file inputs (each, dropped).
    fn forget_uploads(&self) {
        let gone = std::mem::take(&mut *self.uploads.lock());
        drop(gone);
    }

    /// Fills the fields of a form (`fields`: each a target with its `value`), each as its kind is
    /// filled: a text field typed into, a check box or a radio button pressed when it is not as
    /// asked (`"true"` / `"false"`), a `<select>` chosen in by its label (S10). Stops at the first
    /// field that cannot be filled, saying which and what were filled before it.
    pub async fn fill(&self, fields: &[Value]) -> Result<Value, TabError> {
        let mut filled = Vec::new();
        for (index, field) in fields.iter().enumerate() {
            let value = field.get("value").and_then(Value::as_str).unwrap_or_default();
            let done = self.fill_one(field, value).await;
            match done {
                Ok(how) => filled.push(how),
                Err(TabError::Refused(why)) => {
                    return Err(TabError::Refused(format!("{} 番目の欄で止まりました ({} 個は入力済み): {why}", index + 1, filled.len())));
                }
                Err(error) => return Err(error),
            }
        }
        Ok(json!({"ok": true, "filled": filled, "page": self.fresh_page().await}))
    }

    /// One field of [`Tab::fill`]: what was done to it.
    async fn fill_one(&self, field: &Value, value: &str) -> Result<&'static str, TabError> {
        let found = {
            let _turn = self.turns.lock().await;
            self.touch();
            self.check()?;
            self.locate(field, false).await?
        };
        let tag = found.get("tag").and_then(Value::as_str).unwrap_or_default();
        if let Some(checked) = found.get("checked").and_then(Value::as_bool) {
            let wanted = match value.trim().to_ascii_lowercase().as_str() {
                "true" | "on" | "yes" | "1" => true,
                "false" | "off" | "no" | "0" => false,
                other => return Err(TabError::Refused(format!("チェックボックスとラジオボタンの値は \"true\" か \"false\" です: {other}"))),
            };
            if checked == wanted {
                return Ok("as_it_was");
            }
            if !wanted && found.get("role").and_then(Value::as_str) == Some("radio") {
                return Err(TabError::Refused("ラジオボタンは押して外せません。同じ組のほかのボタンを \"true\" にしてください".to_string()));
            }
            self.click(field).await?;
            return Ok("pressed");
        }
        if tag == "select" {
            self.select(field, &[], &[value]).await?;
            return Ok("chosen");
        }
        self.type_text(field, value, false).await?;
        Ok("typed")
    }

    /// The HTTP status the page's document came with (`PerformanceNavigationTiming.responseStatus`),
    /// when it is known and not a 2xx: a page of an error says so (no network notices are turned on, F6).
    async fn failed_status(&self) -> Option<u64> {
        let status = self.evaluate("function () { const entry = performance.getEntriesByType('navigation')[0]; return entry ? entry.responseStatus : 0; }", &Value::Null).await.ok()?.as_u64()?;
        (status != 0 && !(200..300).contains(&status)).then_some(status)
    }

    /// Waits until a load of the main frame after `seen` (true), or `wait` passes (false).
    async fn loaded_after(&self, seen: u64, wait: Duration) -> bool {
        let mut loads = self.loads.subscribe();
        tokio::time::timeout(wait, loads.wait_for(|count| *count > seen)).await.is_ok_and(|waited| waited.is_ok())
    }

    /// After a click or a key: if it started a navigation, its page loading (up to
    /// a while); then a moment for the page to settle.
    async fn settle_after(&self, starts: u64, loads: u64) {
        let mut started = self.starts.subscribe();
        let began = tokio::time::timeout(NAVIGATION_START_WAIT, started.wait_for(|count| *count > starts)).await.is_ok();
        if began {
            self.loaded_after(loads, ACTION_LOAD_WAIT).await;
        }
        self.quiet().await;
    }

    /// Until the page stops changing (`scripts::QUIET`). A page that went meanwhile is not waited for.
    async fn quiet(&self) {
        let _ = self.evaluate(scripts::QUIET, &json!({"quietMs": QUIET_MS, "maxMs": QUIET_MAX_MS})).await;
    }

    /// Leaves a preview: the page may reach the web again.
    async fn go_online(&self) -> Result<(), TabError> {
        self.stop_serving().await?;
        if std::mem::take(&mut self.state.lock().offline) {
            self.call("Fetch.disable", json!({})).await?;
        }
        Ok(())
    }

    /// Opens `url` (an address already checked to be http or https) and waits up to
    /// `wait` for it to load.
    pub async fn navigate(&self, url: &str, wait: Duration) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.go_online().await?;
        self.open_address(url, wait).await
    }

    async fn open_address(&self, url: &str, wait: Duration) -> Result<Value, TabError> {
        let seen = *self.loads.borrow();
        let answer = self.call("Page.navigate", json!({"url": url})).await?;
        if let Some(error) = answer.get("errorText").and_then(Value::as_str).filter(|error| !error.is_empty()) {
            // An address that is a file to save: the browser aborts the page and downloads it.
            tokio::time::sleep(Duration::from_millis(300)).await;
            if error.contains("ERR_ABORTED") && !self.downloads.lock().is_empty() {
                let mut page = self.page_state();
                page["timedOut"] = Value::Bool(false);
                page["download"] = Value::Bool(true);
                return Ok(page);
            }
            let mut page = self.page_state();
            page["timedOut"] = Value::Bool(false);
            page["error"] = Value::String(error.to_string());
            return Ok(page);
        }
        // A move within the same document has no loader and no load.
        let loaded = answer.get("loaderId").is_none() || self.loaded_after(seen, wait).await;
        self.check()?;
        tokio::time::sleep(SETTLE).await;
        self.refresh_title().await;
        let mut page = self.page_state();
        page["timedOut"] = Value::Bool(!loaded);
        if let Some(status) = self.failed_status().await {
            page["status"] = json!(status);
        }
        Ok(page)
    }

    /// The page read as a tree of what it shows, its elements numbered (`scripts::SNAPSHOT`).
    pub async fn snapshot(&self) -> Result<Arc<outline::Page>, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        self.read().await
    }

    /// The page read again after an action, and as it was last read before when that was in the
    /// same document (none when the action moved to another, or nothing was read there): what
    /// the action changed is told between the two (browser-tools-vs-playwright-mcp-2026-12-11.md K3).
    pub async fn changes(&self) -> Result<(Option<Arc<outline::Page>>, Arc<outline::Page>), TabError> {
        let _turn = self.turns.lock().await;
        self.check()?;
        let document = self.documents.load(Ordering::SeqCst);
        let before = self.last_read.lock().as_ref().filter(|(read_in, _)| *read_in == document).map(|(_, page)| page.clone());
        let after = self.read().await?;
        Ok((before, after))
    }

    /// What a card says of the elements `targets` name (`{ref}` or `{selector}`): a number's, as the
    /// page was last read in this document (none when it was not in it), a selector's as the page is
    /// now (none when it finds none or more than one). Nothing is pressed (K8).
    pub async fn describe(&self, targets: &[Value]) -> Vec<Option<Seen>> {
        let _turn = self.turns.lock().await;
        let document = self.documents.load(Ordering::SeqCst);
        let read = self.last_read.lock().as_ref().filter(|(read_in, _)| *read_in == document).map(|(_, page)| page.clone());
        let mut out = Vec::new();
        for target in targets {
            let seen = if let Some(number) = target.get("ref").and_then(Value::as_u64) {
                read.as_ref().and_then(|page| outline::numbered(&page.tree, number)).map(|node| Seen { role: node.role.clone(), name: node.name.clone(), password: node.password })
            } else if target.get("selector").is_some() && self.check().is_ok() {
                self.evaluate(scripts::DESCRIBE, target).await.ok().and_then(|found| serde_json::from_value(found).ok())
            } else {
                None
            };
            out.push(seen);
        }
        out
    }

    /// [`Tab::snapshot`] within a call that holds the turn: kept as the page last read.
    async fn read(&self) -> Result<Arc<outline::Page>, TabError> {
        let document = self.documents.load(Ordering::SeqCst);
        let first = self.next_ref.load(Ordering::SeqCst);
        let found = self.evaluate(scripts::SNAPSHOT, &json!({"firstRef": first, "maxNodes": MAX_NODES})).await?;
        let page: outline::Page = serde_json::from_value(found).map_err(|error| TabError::Refused(format!("the page could not be read: {error}")))?;
        self.next_ref.fetch_max(page.next_ref.max(first), Ordering::SeqCst);
        let page = Arc::new(page);
        *self.last_read.lock() = Some((document, page.clone()));
        Ok(page)
    }

    /// The element `target` names, found and brought into view, once it can take the action:
    /// shown, still, not covered and enabled (a click on a covered one would land on something
    /// else: agent-browser's rule), waited for up to [`ACTION_WAIT`]. One that is not there is
    /// waited for when a selector names it, not a number (a number's element does not come back:
    /// K1); one that a selector finds more than once is not acted on.
    async fn locate(&self, target: &Value, focus: bool) -> Result<Value, TabError> {
        self.locate_with(target, json!({"focus": focus})).await
    }

    async fn locate_with(&self, target: &Value, options: Value) -> Result<Value, TabError> {
        let mut argument = target.clone();
        if let (Some(argument), Value::Object(options)) = (argument.as_object_mut(), options) {
            argument.extend(options);
        }
        let by_number = target.get("ref").is_some_and(|number| !number.is_null());
        let began = Instant::now();
        loop {
            self.check()?;
            let (why, lasting) = match self.evaluate(scripts::LOCATE, &argument).await {
                // The element the card was answered for, or none (K8): a page that put another in its place is not acted on.
                Ok(found) if found.get("ok").and_then(Value::as_bool) == Some(true) => {
                    return match target.get("expect").and_then(|expect| not_as_pinned(expect, &found)) {
                        Some(why) => Err(TabError::Refused(why)),
                        None => Ok(found),
                    };
                }
                Ok(found) => {
                    let reason = found.get("reason").and_then(Value::as_str).unwrap_or_default();
                    let why = match reason {
                        "covered" => format!("the element is covered by <{}> (a dialog or a banner may be in the way: take a browser_snapshot)", found.get("coveredBy").and_then(Value::as_str).unwrap_or("?")),
                        _ => found.get("error").and_then(Value::as_str).unwrap_or("no such element").to_string(),
                    };
                    (why, matches!(reason, "invalid" | "ambiguous" | "notext") || (reason == "missing" && by_number))
                }
                // A page between documents has no place to look in yet.
                Err(TabError::Refused(words)) => (words, false),
                Err(error) => return Err(error),
            };
            if lasting {
                return Err(TabError::Refused(why));
            }
            if began.elapsed() >= ACTION_WAIT {
                return Err(TabError::Refused(format!("{why} ({} 秒待ちました)", ACTION_WAIT.as_secs())));
            }
            tokio::time::sleep(ACTION_RETRY).await;
        }
    }

    async fn mouse_click(&self, x: f64, y: f64, how: Clicks) -> Result<(), TabError> {
        let modifiers = how.modifiers;
        self.call("Input.dispatchMouseEvent", json!({"type": "mouseMoved", "x": x, "y": y, "modifiers": modifiers})).await?;
        // A double click is two, the second counted as such (what a page's `dblclick` comes of).
        for count in 1..=how.count {
            self.call("Input.dispatchMouseEvent", json!({"type": "mousePressed", "x": x, "y": y, "button": how.button, "buttons": how.held(), "clickCount": count, "modifiers": modifiers})).await?;
            self.call("Input.dispatchMouseEvent", json!({"type": "mouseReleased", "x": x, "y": y, "button": how.button, "buttons": 0, "clickCount": count, "modifiers": modifiers})).await?;
        }
        Ok(())
    }

    pub async fn click(&self, target: &Value) -> Result<Value, TabError> {
        self.click_as(target, Clicks::default()).await
    }

    /// [`Tab::click`] pressed as `how` says (a right click, a double one, with keys held).
    pub async fn click_as(&self, target: &Value, how: Clicks) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        let found = self.locate(target, false).await?;
        let (x, y) = (found.get("x").and_then(Value::as_f64).unwrap_or(0.0), found.get("y").and_then(Value::as_f64).unwrap_or(0.0));
        let (starts, loads) = (*self.starts.borrow(), *self.loads.borrow());
        self.mouse_click(x, y, how).await?;
        self.settle_after(starts, loads).await;
        Ok(json!({"ok": true, "tag": found.get("tag"), "text": found.get("text"), "page": self.fresh_page().await}))
    }

    async fn press_enter(&self) -> Result<(), TabError> {
        let key = json!({"key": "Enter", "code": "Enter", "windowsVirtualKeyCode": 13, "nativeVirtualKeyCode": 13});
        let mut down = key.clone();
        down["type"] = json!("keyDown");
        down["text"] = json!("\r");
        let mut up = key;
        up["type"] = json!("keyUp");
        self.call("Input.dispatchKeyEvent", down).await?;
        self.call("Input.dispatchKeyEvent", up).await?;
        Ok(())
    }

    /// Types `text` into the field `target` names (what it held is replaced), as a
    /// user's keyboard would, and presses Enter when `submit`.
    pub async fn type_text(&self, target: &Value, text: &str, submit: bool) -> Result<Value, TabError> {
        self.type_as(target, text, submit, false).await
    }

    /// [`Tab::type_text`], `slowly` a key at a time (a page that acts on each key: S8), what no key
    /// types put in as an IME would.
    pub async fn type_as(&self, target: &Value, text: &str, submit: bool, slowly: bool) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        let found = self.locate(target, true).await?;
        if text.is_empty() {
            self.call("Input.dispatchKeyEvent", json!({"type": "rawKeyDown", "key": "Delete", "code": "Delete", "windowsVirtualKeyCode": 46})).await?;
            self.call("Input.dispatchKeyEvent", json!({"type": "keyUp", "key": "Delete", "code": "Delete", "windowsVirtualKeyCode": 46})).await?;
        } else if slowly {
            for ch in text.chars() {
                match key_of(ch) {
                    Some((key, code, key_code, typed)) => {
                        self.call("Input.dispatchKeyEvent", json!({"type": "keyDown", "key": key, "code": code, "windowsVirtualKeyCode": key_code, "nativeVirtualKeyCode": key_code, "text": typed})).await?;
                        self.call("Input.dispatchKeyEvent", json!({"type": "keyUp", "key": key, "code": code, "windowsVirtualKeyCode": key_code, "nativeVirtualKeyCode": key_code})).await?;
                    }
                    None => {
                        self.call("Input.insertText", json!({"text": ch.to_string()})).await?;
                    }
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        } else {
            self.call("Input.insertText", json!({"text": text})).await?;
        }
        let value = if found.get("password").and_then(Value::as_bool) == Some(true) { Value::Null } else { self.evaluate(scripts::FOCUSED_VALUE, &Value::Null).await.unwrap_or(Value::Null) };
        let mut submitted = false;
        if submit {
            let (starts, loads) = (*self.starts.borrow(), *self.loads.borrow());
            self.press_enter().await?;
            submitted = true;
            self.settle_after(starts, loads).await;
        } else {
            self.quiet().await;
        }
        Ok(json!({"ok": true, "submitted": submitted, "value": value, "page": self.fresh_page().await}))
    }

    /// Presses `key` (a key's name, or a chord such as `Control+A`), on the element `target`
    /// names when there is one (it is focused first), else wherever the focus is.
    pub async fn press(&self, target: Option<&Value>, key: &str) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        let chord = Chord::parse(key).ok_or_else(|| TabError::Refused(format!("知らないキーです: {key} (Enter・Escape・Tab・ArrowUp・Control+A などの形で)")))?;
        if let Some(target) = target {
            self.locate_with(target, json!({"focusAny": true})).await?;
        }
        let (starts, loads) = (*self.starts.borrow(), *self.loads.borrow());
        let mut down = json!({"type": if chord.text.is_some() { "keyDown" } else { "rawKeyDown" }, "key": chord.key, "code": chord.code, "windowsVirtualKeyCode": chord.key_code, "nativeVirtualKeyCode": chord.key_code, "modifiers": chord.modifiers});
        if let Some(text) = &chord.text {
            down["text"] = json!(text);
        }
        if let Some(command) = chord.command {
            down["commands"] = json!([command]);
        }
        self.call("Input.dispatchKeyEvent", down).await?;
        self.call("Input.dispatchKeyEvent", json!({"type": "keyUp", "key": chord.key, "code": chord.code, "windowsVirtualKeyCode": chord.key_code, "nativeVirtualKeyCode": chord.key_code, "modifiers": chord.modifiers})).await?;
        self.settle_after(starts, loads).await;
        Ok(json!({"ok": true, "key": key, "page": self.fresh_page().await}))
    }

    /// Chooses an option of a `<select>` by its value or its label.
    pub async fn select(&self, target: &Value, values: &[&str], labels: &[&str]) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        self.locate(target, false).await?;
        let mut argument = target.clone();
        argument["values"] = json!(values);
        argument["labels"] = json!(labels);
        let (starts, loads) = (*self.starts.borrow(), *self.loads.borrow());
        let chosen = self.evaluate(scripts::SELECT, &argument).await?;
        if chosen.get("ok").and_then(Value::as_bool) != Some(true) {
            return Err(TabError::Refused(chosen.get("error").and_then(Value::as_str).unwrap_or("could not choose").to_string()));
        }
        self.settle_after(starts, loads).await;
        Ok(json!({"ok": true, "value": chosen.get("value"), "label": chosen.get("label"), "page": self.fresh_page().await}))
    }

    /// Puts the mouse over the element `target` names (a menu that opens on it opens).
    pub async fn hover(&self, target: &Value) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        let found = self.locate(target, false).await?;
        let (x, y) = (found.get("x").and_then(Value::as_f64).unwrap_or(0.0), found.get("y").and_then(Value::as_f64).unwrap_or(0.0));
        self.call("Input.dispatchMouseEvent", json!({"type": "mouseMoved", "x": x, "y": y})).await?;
        tokio::time::sleep(SETTLE).await;
        Ok(json!({"ok": true, "tag": found.get("tag")}))
    }

    /// Drags the element `from` names onto the one `to` names, as a hand would: the mouse
    /// pressed on it, moved in steps, let go on the other. A native drag (HTML's
    /// `draggable`, which mouse events alone do not finish in this browser) is held and
    /// dropped through `Input.dispatchDragEvent`.
    pub async fn drag(&self, from: &Value, to: &Value) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        let source = self.locate(from, false).await?;
        let (x0, y0) = (source.get("x").and_then(Value::as_f64).unwrap_or(0.0), source.get("y").and_then(Value::as_f64).unwrap_or(0.0));
        let target = match self.locate_with(to, json!({"noScroll": true, "lenient": true})).await {
            Ok(found) => found,
            Err(TabError::Refused(why)) => return Err(TabError::Refused(format!("drop target: {why}"))),
            Err(error) => return Err(error),
        };
        let (x1, y1) = (target.get("x").and_then(Value::as_f64).unwrap_or(0.0), target.get("y").and_then(Value::as_f64).unwrap_or(0.0));
        *self.dragged.lock() = None;
        self.call("Input.setInterceptDrags", json!({"enabled": true})).await?;
        let moved = async {
            self.call("Input.dispatchMouseEvent", json!({"type": "mouseMoved", "x": x0, "y": y0})).await?;
            self.call("Input.dispatchMouseEvent", json!({"type": "mousePressed", "x": x0, "y": y0, "button": "left", "buttons": 1, "clickCount": 1})).await?;
            for step in 1..=10 {
                let t = f64::from(step) / 10.0;
                self.call("Input.dispatchMouseEvent", json!({"type": "mouseMoved", "x": x0 + (x1 - x0) * t, "y": y0 + (y1 - y0) * t, "button": "left", "buttons": 1})).await?;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
            let dragged = self.dragged.lock().take();
            if let Some(data) = dragged {
                for kind in ["dragEnter", "dragOver", "drop"] {
                    self.call("Input.dispatchDragEvent", json!({"type": kind, "x": x1, "y": y1, "data": data, "modifiers": 0})).await?;
                }
            }
            self.call("Input.dispatchMouseEvent", json!({"type": "mouseReleased", "x": x1, "y": y1, "button": "left", "buttons": 0, "clickCount": 1})).await?;
            Ok::<_, TabError>(())
        }
        .await;
        let _ = self.call("Input.setInterceptDrags", json!({"enabled": false})).await;
        moved?;
        self.quiet().await;
        Ok(json!({"ok": true, "from": source.get("text"), "to": target.get("text"), "page": self.fresh_page().await}))
    }

    /// Goes back, forward, or loads the page again, and waits for it.
    pub async fn history(&self, action: &str) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.go_online().await?;
        let seen = *self.loads.borrow();
        match action {
            "reload" => {
                self.call("Page.reload", json!({})).await?;
            }
            "back" | "forward" => {
                let history = self.call("Page.getNavigationHistory", json!({})).await?;
                let at = history.get("currentIndex").and_then(Value::as_i64).unwrap_or(0);
                let entries = history.get("entries").and_then(Value::as_array).cloned().unwrap_or_default();
                let index = if action == "back" { at - 1 } else { at + 1 };
                let Some(entry) = usize::try_from(index).ok().and_then(|index| entries.get(index)) else {
                    return Err(TabError::Refused(if action == "back" { "これより前のページはありません".to_string() } else { "これより先のページはありません".to_string() }));
                };
                let id = entry.get("id").and_then(Value::as_i64).unwrap_or(0);
                self.call("Page.navigateToHistoryEntry", json!({"entryId": id})).await?;
            }
            _ => return Err(TabError::Refused(format!("知らない操作です: {action}"))),
        }
        let loaded = self.loaded_after(seen, Duration::from_secs(30)).await;
        self.check()?;
        tokio::time::sleep(SETTLE).await;
        self.refresh_title().await;
        let mut page = self.page_state();
        page["timedOut"] = Value::Bool(!loaded);
        if let Some(status) = self.failed_status().await {
            page["status"] = json!(status);
        }
        Ok(page)
    }

    /// Waits until the page has `text`, or an element `selector` (or, with `gone`, until it
    /// has not), up to `wait`. Says whether it came, and how long it took.
    pub async fn wait_for(&self, text: Option<&str>, selector: Option<&str>, gone: bool, wait: Duration) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        let began = Instant::now();
        let argument = json!({"text": text, "selector": selector});
        loop {
            self.check()?;
            let present = self.evaluate(scripts::PRESENT, &argument).await.ok().and_then(|value| value.as_bool()).unwrap_or(false);
            if present != gone {
                return Ok(json!({"found": true, "waitedMs": began.elapsed().as_millis() as u64}));
            }
            if began.elapsed() >= wait {
                return Ok(json!({"found": false, "waitedMs": began.elapsed().as_millis() as u64}));
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    }

    pub async fn scroll(&self, direction: &str, amount: i64) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        let moved = self.evaluate(scripts::SCROLL, &json!({"direction": direction, "amount": amount})).await?;
        tokio::time::sleep(SETTLE).await;
        Ok(moved)
    }

    /// A picture of what the page shows now (not one to point on): a PNG and its size.
    pub async fn screenshot(&self) -> Result<(Vec<u8>, u32, u32), TabError> {
        self.screenshot_of(false).await
    }

    /// A picture of what the page shows now, at the page's own (CSS) pixels held to
    /// [`SHOT_SIDE`] on the long side: a PNG and its size. `for_model`: the picture the model
    /// is shown, whose scale a click by its pixels is taken back with (L8).
    pub async fn screenshot_of(&self, for_model: bool) -> Result<(Vec<u8>, u32, u32), TabError> {
        self.check()?;
        let viewport = self.viewport();
        let fit = (SHOT_SIDE / f64::from(viewport.width.max(viewport.height))).min(1.0);
        // A clip is the document's place, not the screen's: where the view is scrolled to, as
        // much of the document as it holds (a phone's page without a viewport of its own is
        // zoomed out), scaled to the screen's size.
        let metrics = self.call("Page.getLayoutMetrics", json!({})).await?;
        let at = |key: &str| metrics.pointer(&format!("/cssVisualViewport/{key}")).and_then(Value::as_f64).filter(|value| value.is_finite());
        let (seen_width, seen_height) = (at("clientWidth").filter(|w| *w > 0.0).unwrap_or(f64::from(viewport.width)), at("clientHeight").filter(|h| *h > 0.0).unwrap_or(f64::from(viewport.height)));
        let zoom = f64::from(viewport.width) / seen_width;
        let shot = self
            .call(
                "Page.captureScreenshot",
                json!({"format": "png", "clip": {"x": at("pageX").unwrap_or(0.0), "y": at("pageY").unwrap_or(0.0), "width": seen_width, "height": seen_height, "scale": fit * zoom / viewport.dpr}}),
            )
            .await?;
        let bytes = shot.get("data").and_then(Value::as_str).and_then(|data| BASE64.decode(data).ok()).ok_or_else(|| TabError::Refused("no picture".to_string()))?;
        let (width, height) = ((f64::from(viewport.width) * fit).round() as u32, (f64::from(viewport.height) * fit).round() as u32);
        if for_model {
            *self.shot_scale.lock() = Some((fit, viewport));
        }
        Ok((bytes, width, height))
    }

    /// The whole page, down to [`FULL_PAGE_HEIGHT`] CSS pixels, at most 1280 pixels wide. Not a
    /// picture to click by: the last one to is forgotten.
    pub async fn screenshot_full(&self) -> Result<(Vec<u8>, u32, u32), TabError> {
        self.check()?;
        let metrics = self.call("Page.getLayoutMetrics", json!({})).await?;
        let viewport = self.viewport();
        let content_height = metrics.pointer("/cssContentSize/height").and_then(Value::as_f64).unwrap_or(f64::from(viewport.height));
        let height = content_height.clamp(1.0, FULL_PAGE_HEIGHT);
        let width = f64::from(viewport.width);
        let fit = (1280.0 / width).min(1.0);
        let shot = self
            .call(
                "Page.captureScreenshot",
                json!({"format": "png", "captureBeyondViewport": true, "clip": {"x": 0, "y": 0, "width": width, "height": height, "scale": fit / viewport.dpr}}),
            )
            .await?;
        let bytes = shot.get("data").and_then(Value::as_str).and_then(|data| BASE64.decode(data).ok()).ok_or_else(|| TabError::Refused("no picture".to_string()))?;
        *self.shot_scale.lock() = None;
        Ok((bytes, (width * fit).round() as u32, (height * fit).round() as u32))
    }

    /// The page as a PDF (as printed, its backgrounds too).
    pub async fn pdf(&self) -> Result<Vec<u8>, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        let printed = self.cdp.call_within(Some(&self.session), "Page.printToPDF", json!({"printBackground": true, "preferCSSPageSize": true}), Duration::from_secs(60)).await?;
        printed.get("data").and_then(Value::as_str).and_then(|data| BASE64.decode(data).ok()).ok_or_else(|| TabError::Refused("no PDF".to_string()))
    }

    /// Clicks at a point of the last picture the model was shown (its pixels), taken back to
    /// the page's by that picture's scale; refused when there is none, or the page was laid out
    /// anew since.
    pub async fn click_at(&self, x: f64, y: f64, how: Clicks) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        let Some((fit, shown)) = *self.shot_scale.lock() else {
            return Err(TabError::Refused("座標で押すには、先に browser_screenshot (表示範囲) を撮ってください".to_string()));
        };
        if shown != self.viewport() {
            return Err(TabError::Refused("撮った後に画面の大きさが変わりました。browser_screenshot を撮り直してください".to_string()));
        }
        let (page_x, page_y) = (x / fit, y / fit);
        if !(x.is_finite() && y.is_finite()) || page_x < 0.0 || page_y < 0.0 || page_x >= f64::from(shown.width) || page_y >= f64::from(shown.height) {
            return Err(TabError::Refused(format!("座標が画像の外です (画像は {}x{})", (f64::from(shown.width) * fit).round(), (f64::from(shown.height) * fit).round())));
        }
        let (starts, loads) = (*self.starts.borrow(), *self.loads.borrow());
        self.mouse_click(page_x, page_y, how).await?;
        self.settle_after(starts, loads).await;
        Ok(json!({"ok": true, "tag": "", "text": format!("({x}, {y})"), "page": self.fresh_page().await}))
    }

    /// Opens `url` with the page served by `answerer` (chat-view-file-as-image-2026-12-01.md):
    /// every request of the page, its frames and its workers is paused (`Fetch`) and answered
    /// by the server, or failed; none reaches the network. A window it opens is closed as a
    /// preview's is (it is offline). Laid out for `viewport`, it waits up to `wait` for the load.
    pub async fn serve(&self, url: &str, viewport: Viewport, answerer: Answerer, wait: Duration) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        *self.answerer.lock() = Some(answerer);
        self.state.lock().web = false;
        if !self.state.lock().offline {
            self.call("Fetch.enable", json!({"patterns": [{"urlPattern": "*"}]})).await?;
            self.state.lock().offline = true;
        }
        self.call("Target.setAutoAttach", json!({"autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true})).await?;
        self.lay_out(viewport).await?;
        *self.answered_at.lock() = Instant::now();
        self.open_address(url, wait).await
    }

    /// The page is no longer served: its requests fail (while it is offline) or reach the network.
    async fn stop_serving(&self) -> Result<(), TabError> {
        if self.answerer.lock().take().is_some() {
            self.call("Target.setAutoAttach", json!({"autoAttach": false, "waitForDebuggerOnStart": false, "flatten": true})).await?;
        }
        Ok(())
    }

    /// Answers a paused request of `session` (the page's, or a child's) with the answerer's
    /// answer, on a task of its own: the page's events go on meanwhile.
    fn answer_paused(self: &Arc<Self>, session: String, params: Value) {
        let Some(answerer) = self.answerer.lock().clone() else { return };
        let Some(id) = params.get("requestId").and_then(Value::as_str).map(str::to_string) else { return };
        let request = params.get("request").cloned().unwrap_or(Value::Null);
        let text = |key: &str| request.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let headers = request
            .get("headers")
            .and_then(Value::as_object)
            .map(|headers| headers.iter().filter_map(|(name, value)| value.as_str().map(|value| (name.clone(), value.to_string()))).collect())
            .unwrap_or_default();
        let kind = params.get("resourceType").and_then(Value::as_str).unwrap_or_default().to_string();
        // A preview's own navigation refused is aborted, not failed: the preview stays, where a
        // failed one would be replaced by the browser's page of the error.
        let refused = if kind == "Document" && self.state.lock().web { "Aborted" } else { "BlockedByClient" };
        let asked = Asked { url: text("url"), method: text("method"), headers, kind };
        let tab = self.clone();
        self.answering.fetch_add(1, Ordering::SeqCst);
        tokio::spawn(async move {
            let answered = answerer(asked).await;
            let cdp = &tab.cdp;
            let _ = match answered {
                Answered::Response { status, headers, body } if body.len() <= MAX_ANSWER_BYTES => {
                    let headers: Vec<Value> = headers.into_iter().map(|(name, value)| json!({"name": name, "value": value})).collect();
                    cdp.call_within(
                        Some(&session),
                        "Fetch.fulfillRequest",
                        json!({"requestId": id, "responseCode": status, "responseHeaders": headers, "body": BASE64.encode(&body)}),
                        Duration::from_secs(60),
                    )
                    .await
                }
                _ => cdp.call(Some(&session), "Fetch.failRequest", json!({"requestId": id, "errorReason": refused})).await,
            };
            *tab.answered_at.lock() = Instant::now();
            tab.answering.fetch_sub(1, Ordering::SeqCst);
        });
    }

    /// A frame or a worker the served page started, held before it runs: its requests are
    /// answered as the page's (while the page is served), then it is let run.
    fn follow_child(self: &Arc<Self>, child: String) {
        let tab = Arc::downgrade(self);
        let cdp = self.cdp.clone();
        let mut events = cdp.listen(&child);
        tokio::spawn(async move {
            let served = tab.upgrade().is_some_and(|tab| tab.answerer.lock().is_some());
            if served {
                let _ = cdp.call(Some(&child), "Fetch.enable", json!({"patterns": [{"urlPattern": "*"}]})).await;
            }
            let _ = cdp.call(Some(&child), "Runtime.runIfWaitingForDebugger", json!({})).await;
            if !served {
                let _ = cdp.call(None, "Target.detachFromTarget", json!({"sessionId": child})).await;
                return;
            }
            while let Some(event) = events.recv().await {
                let Some(tab) = tab.upgrade() else { return };
                if event.method == "Fetch.requestPaused" {
                    if tab.answerer.lock().is_some() {
                        tab.answer_paused(child.clone(), event.params);
                    } else if let Some(id) = event.params.get("requestId").and_then(Value::as_str) {
                        let _ = cdp.call(Some(&child), "Fetch.failRequest", json!({"requestId": id, "errorReason": "BlockedByClient"})).await;
                    }
                }
            }
        });
    }

    /// Whether the served page has asked nothing for `quiet`: none of its requests is being
    /// answered, and the last was answered at least that long ago.
    pub fn quiet_for(&self, quiet: Duration) -> bool {
        self.answering.load(Ordering::SeqCst) == 0 && self.answered_at.lock().elapsed() >= quiet
    }

    /// The value of `function(argument)` in the page (a served page's state, as it says it).
    pub async fn ask_page(&self, function: &str, argument: &Value) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.check()?;
        self.evaluate(function, argument).await
    }

    /// A JPEG of the document's area `[x, y, width, height]` (CSS pixels) at `scale` device
    /// pixels to a CSS pixel: small and quick, for telling whether the page still changes.
    pub async fn glance_of_area(&self, area: [f64; 4], scale: f64) -> Result<Vec<u8>, TabError> {
        let _turn = self.turns.lock().await;
        self.check()?;
        let viewport = self.viewport();
        let [x, y, width, height] = area;
        let shot = self
            .cdp
            .call_within(
                Some(&self.session),
                "Page.captureScreenshot",
                json!({"format": "jpeg", "quality": 60, "clip": {"x": x, "y": y, "width": width, "height": height, "scale": scale / viewport.dpr}}),
                Duration::from_secs(30),
            )
            .await?;
        shot.get("data").and_then(Value::as_str).and_then(|data| BASE64.decode(data).ok()).ok_or_else(|| TabError::Refused("no picture".to_string()))
    }

    /// Shows `html` (the conversation's) in the page with its network shut (K9): every
    /// request it makes fails (`Fetch`, which takes the page's navigations and forms too),
    /// the page's own policy refuses what `Fetch` does not see (a WebSocket), and a new
    /// window it opens is closed (`redirect_popup`). The next navigation opens it again.
    pub async fn preview(&self, html: &str) -> Result<Value, TabError> {
        self.show_offline(html, "", None).await
    }

    /// [`Tab::preview`] of a page that may load what the design area's frame lets a page load
    /// (`browser_preview_html`; html-external-scripts-2026-12-11.md): under the frame's policy,
    /// its `https:` scripts, styles, fonts and pictures answered by `web` (the server fetches
    /// them, [`super::web::answerer`]), every other request failed. `timedOut` says the page was
    /// still loading them when it was taken.
    pub async fn preview_running(&self, html: &str, web: Answerer) -> Result<Value, TabError> {
        self.show_offline(html, "", Some(web)).await
    }

    /// [`Tab::preview`], with `first` (a script of the server's) read before anything of the page,
    /// and with `web` answering its loads under the running policy when given.
    async fn show_offline(&self, html: &str, first: &str, web: Option<Answerer>) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        self.stop_serving().await?;
        if !self.state.lock().offline {
            self.call("Fetch.enable", json!({"patterns": [{"urlPattern": "*"}]})).await?;
            self.state.lock().offline = true;
        }
        // A preview is the conversation's own page: its console and requests are kept from the start.
        self.record_devtools().await?;
        self.open_address("about:blank", Duration::from_secs(10)).await?;
        let policy = if web.is_some() { running_policy() } else { OFFLINE_POLICY };
        // The page's requests go to `web` from here (no frame or worker of it is attached: the policy has none).
        self.state.lock().web = web.is_some();
        *self.answerer.lock() = web;
        *self.answered_at.lock() = Instant::now();
        let frame = self.frame.lock().clone();
        self.call("Page.setDocumentContent", json!({"frameId": frame, "html": under_policy(html, &format!("{policy}{first}"))})).await?;
        tokio::time::sleep(Duration::from_millis(800)).await;
        let settled = !self.state.lock().web || self.loads_settle(WEB_LOADS_WAIT).await;
        self.refresh_title().await;
        let mut page = self.page_state();
        page["timedOut"] = Value::Bool(!settled);
        let _ = self.live.send(Live::State);
        Ok(page)
    }

    /// Whether what the page asked of the web is answered within `wait`: nothing is being
    /// answered, and nothing more was asked for [`WEB_QUIET`] (a script that came may ask for more).
    async fn loads_settle(&self, wait: Duration) -> bool {
        let deadline = Instant::now() + wait;
        while !self.quiet_for(WEB_QUIET) {
            if Instant::now() >= deadline {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        true
    }

    /// A page that is only drawn (a design as the canvas draws it, for its export:
    /// chat-attachments-documents-office-2026-11-29.md C1), `width` CSS pixels wide, with its
    /// network shut as a preview's is.
    pub async fn draw_static(&self, html: &str, width: u32) -> Result<(), TabError> {
        self.resize(Viewport { width, height: DEFAULT_VIEWPORT.height, dpr: 1.0, mobile: false }).await?;
        self.preview(html).await?;
        Ok(())
    }

    /// A page drawn with its scripts running (a design as the design area shows it, for the
    /// model that made it: design-scripts-run-2026-12-09.md), `width` CSS pixels wide, under the
    /// design area's frame's policy with its `https:` loads answered by `web`
    /// (html-external-scripts-2026-12-11.md; [`Tab::preview_running`]). `first` runs before the
    /// page's own scripts. Whether its loads were all answered in time.
    pub async fn draw_running(&self, html: &str, width: u32, first: &str, web: Answerer) -> Result<bool, TabError> {
        self.resize(Viewport { width, height: DEFAULT_VIEWPORT.height, dpr: 1.0, mobile: false }).await?;
        self.allow_scripts().await?;
        let page = self.show_offline(html, first, Some(web)).await?;
        Ok(page.get("timedOut").and_then(Value::as_bool) != Some(true))
    }

    /// Whether the page's thread answers within `wait`: a script that never ends holds it.
    pub async fn answers_within(&self, wait: Duration) -> bool {
        if self.check().is_err() {
            return false;
        }
        self.cdp.call_within(Some(&self.session), "Runtime.evaluate", json!({"expression": "1", "returnByValue": true}), wait).await.is_ok()
    }

    /// Ends the script the page is running and lets no other start, until [`Tab::allow_scripts`]
    /// (a page that never stops is then drawn as it stands, or replaced).
    pub async fn stop_scripts(&self) -> Result<(), TabError> {
        self.check()?;
        self.cdp.call_within(Some(&self.session), "Runtime.terminateExecution", json!({}), Duration::from_secs(5)).await?;
        self.cdp.call_within(Some(&self.session), "Emulation.setScriptExecutionDisabled", json!({"value": true}), Duration::from_secs(10)).await?;
        Ok(())
    }

    /// Scripts run again in the page (after [`Tab::stop_scripts`]).
    pub async fn allow_scripts(&self) -> Result<(), TabError> {
        self.call("Emulation.setScriptExecutionDisabled", json!({"value": false})).await?;
        Ok(())
    }

    /// Runs `script` in the page as a console would (a top-level `await`, its last
    /// expression's value), stopped after `wait`. Its value as JSON, held to a size, or why it failed.
    pub async fn run_script(&self, script: &str, wait: Duration) -> Result<Value, TabError> {
        let _turn = self.turns.lock().await;
        self.touch();
        self.check()?;
        let millis = wait.as_millis().min(u128::from(u32::MAX)) as u64;
        let answer = self
            .cdp
            .call_within(
                Some(&self.session),
                "Runtime.evaluate",
                json!({"expression": script, "replMode": true, "returnByValue": true, "awaitPromise": true, "timeout": millis, "userGesture": true}),
                wait + Duration::from_secs(5),
            )
            .await?;
        if let Some(exception) = answer.get("exceptionDetails") {
            let words = exception.pointer("/exception/description").or_else(|| exception.get("text")).and_then(Value::as_str).unwrap_or("the script failed");
            return Ok(json!({"ok": false, "error": words.chars().take(2_000).collect::<String>()}));
        }
        let value = answer.pointer("/result/value").cloned().unwrap_or_else(|| answer.pointer("/result/description").cloned().unwrap_or(Value::Null));
        Ok(json!({"ok": true, "value": value}))
    }

    /// The sheets of the page (`[data-design-page]`), where each is in the document's CSS
    /// pixels; the whole page as one when it has none.
    pub async fn sheets(&self) -> Result<Vec<Sheet>, TabError> {
        let _turn = self.turns.lock().await;
        self.check()?;
        let found = self
            .evaluate(
                "() => { const of = (e) => { const r = e.getBoundingClientRect(); return {area: [r.left + scrollX, r.top + scrollY, r.width, r.height]}; }; \
                 const sheets = [...document.querySelectorAll('[data-design-page]')].map(of).filter((s) => s.area[2] > 0 && s.area[3] > 0); \
                 if (sheets.length) return sheets; const d = document.documentElement; \
                 return [{area: [0, 0, Math.max(d.scrollWidth, innerWidth), Math.max(d.scrollHeight, document.body ? document.body.scrollHeight : 0, 1)]}]; }",
                &Value::Null,
            )
            .await?;
        let sheets: Vec<Sheet> = serde_json::from_value(found).map_err(|_| TabError::Refused("the sheets could not be found".to_string()))?;
        Ok(sheets.into_iter().filter(|sheet| sheet.area.iter().all(|value| value.is_finite()) && sheet.area[2] >= 1.0 && sheet.area[3] >= 1.0).collect())
    }

    /// The sheets of the page as [`Tab::sheets`] finds them, each with its words lifted out
    /// as text boxes (within `limits`: a box past them is left in the page), and those words then
    /// hidden in the page: the pictures taken after are the sheets without them
    /// (design-export-editable-pptx-2026-11-30.md).
    pub async fn lift_words(&self, limits: LiftLimits) -> Result<Vec<Sheet>, TabError> {
        let _turn = self.turns.lock().await;
        self.check()?;
        let found = self
            .evaluate(scripts::LIFT_WORDS, &json!({"maxBoxes": limits.boxes, "maxChars": limits.chars, "maxRuns": limits.runs, "maxRunChars": limits.run_chars}))
            .await?;
        let sheets: Vec<Sheet> = serde_json::from_value(found).map_err(|error| TabError::Refused(format!("the words could not be lifted: {error}")))?;
        Ok(sheets.into_iter().filter(|sheet| sheet.area.iter().all(|value| value.is_finite()) && sheet.area[2] >= 1.0 && sheet.area[3] >= 1.0).collect())
    }

    /// A PNG of the document's area `[x, y, width, height]` (CSS pixels), at `scale` device
    /// pixels to a CSS pixel.
    pub async fn shot_of_area(&self, area: [f64; 4], scale: f64) -> Result<Vec<u8>, TabError> {
        let _turn = self.turns.lock().await;
        self.check()?;
        let viewport = self.viewport();
        let [x, y, width, height] = area;
        let shot = self
            .cdp
            .call_within(
                Some(&self.session),
                "Page.captureScreenshot",
                json!({"format": "png", "captureBeyondViewport": true, "clip": {"x": x, "y": y, "width": width, "height": height, "scale": scale / viewport.dpr}}),
                Duration::from_secs(60),
            )
            .await?;
        shot.get("data").and_then(Value::as_str).and_then(|data| BASE64.decode(data).ok()).ok_or_else(|| TabError::Refused("no picture".to_string()))
    }

    /// What the user did in the live view: no card is asked, it is the user's own hand.
    pub async fn input(&self, input: LiveInput) -> Result<(), TabError> {
        self.touch();
        let viewport = self.viewport();
        let inside = |x: f64, y: f64| (x.clamp(0.0, f64::from(viewport.width)), y.clamp(0.0, f64::from(viewport.height)));
        match input {
            LiveInput::Viewport { width, height, dpr, mobile } => self.resize(Viewport { width, height, dpr, mobile }).await,
            LiveInput::Mouse { kind, x, y, button, buttons, clicks, modifiers } => {
                let kind = match kind.as_str() {
                    "down" => "mousePressed",
                    "up" => "mouseReleased",
                    _ => "mouseMoved",
                };
                let button = match button.as_str() {
                    "left" | "middle" | "right" => button.as_str(),
                    _ => "none",
                };
                let (x, y) = inside(x, y);
                self.call(
                    "Input.dispatchMouseEvent",
                    json!({"type": kind, "x": x, "y": y, "button": button, "buttons": buttons.min(31), "clickCount": clicks.min(3), "modifiers": modifiers & 0xf}),
                )
                .await
                .map(drop)
            }
            LiveInput::Wheel { x, y, dx, dy, modifiers } => {
                let (x, y) = inside(x, y);
                let held = |delta: f64| if delta.is_finite() { delta.clamp(-5000.0, 5000.0) } else { 0.0 };
                self.call("Input.dispatchMouseEvent", json!({"type": "mouseWheel", "x": x, "y": y, "deltaX": held(dx), "deltaY": held(dy), "modifiers": modifiers & 0xf})).await.map(drop)
            }
            LiveInput::Key { kind, key, code, key_code, modifiers } => {
                if key.chars().count() > 32 || code.chars().count() > 32 {
                    return Ok(());
                }
                let mut event = json!({"key": key, "code": code, "windowsVirtualKeyCode": key_code.min(255), "nativeVirtualKeyCode": key_code.min(255), "modifiers": modifiers & 0xf});
                if kind == "down" {
                    event["type"] = json!("rawKeyDown");
                    if key == "Enter" {
                        event["type"] = json!("keyDown");
                        event["text"] = json!("\r");
                    }
                    // The editing shortcuts a headless browser does not map by itself.
                    let control = modifiers & 0b0110 != 0;
                    if control {
                        let command = match key.to_ascii_lowercase().as_str() {
                            "a" => Some("selectAll"),
                            "z" => Some("undo"),
                            "y" => Some("redo"),
                            "x" => Some("cut"),
                            "c" => Some("copy"),
                            _ => None,
                        };
                        if let Some(command) = command {
                            event["commands"] = json!([command]);
                        }
                    }
                } else {
                    event["type"] = json!("keyUp");
                }
                self.call("Input.dispatchKeyEvent", event).await.map(drop)
            }
            LiveInput::Text { text } => {
                if text.is_empty() || text.chars().count() > 10_000 {
                    return Ok(());
                }
                // Commits the composition, when there is one, with what it became.
                self.call("Input.insertText", json!({"text": text})).await.map(drop)
            }
            LiveInput::Compose { text, cursor } => {
                let length = text.encode_utf16().count();
                if length > 1_000 {
                    return Ok(());
                }
                let at = cursor.map_or(length, |cursor| (cursor as usize).min(length));
                self.call("Input.imeSetComposition", json!({"text": text, "selectionStart": at, "selectionEnd": at})).await.map(drop)
            }
            LiveInput::Nav { action, url } => match action.as_str() {
                "go" => {
                    let Some(url) = url.as_deref().and_then(web_address) else {
                        return Err(TabError::Refused("http:// か https:// のアドレスだけを開けます".to_string()));
                    };
                    self.go_online().await?;
                    self.call("Page.navigate", json!({"url": url})).await.map(drop)
                }
                "reload" => self.call("Page.reload", json!({})).await.map(drop),
                "back" | "forward" => {
                    let history = self.call("Page.getNavigationHistory", json!({})).await?;
                    let at = history.get("currentIndex").and_then(Value::as_i64).unwrap_or(0);
                    let entries = history.get("entries").and_then(Value::as_array).cloned().unwrap_or_default();
                    let index = if action == "back" { at - 1 } else { at + 1 };
                    let Some(entry) = usize::try_from(index).ok().and_then(|index| entries.get(index)) else { return Ok(()) };
                    let Some(id) = entry.get("id").and_then(Value::as_i64) else { return Ok(()) };
                    self.go_online().await?;
                    self.call("Page.navigateToHistoryEntry", json!({"entryId": id})).await.map(drop)
                }
                _ => Ok(()),
            },
        }
    }

    /// The role and name the browser's own accessibility tree gives the element `selector` names
    /// (CDP's `Accessibility`, which the snapshot does not use: what it is checked against).
    #[cfg(test)]
    pub async fn accessible_for_test(&self, selector: &str) -> (String, String) {
        let found = self.call("Runtime.evaluate", json!({"expression": format!("document.querySelector({})", serde_json::to_string(selector).unwrap())})).await.unwrap();
        let object = found.pointer("/result/objectId").and_then(Value::as_str).expect("the element").to_string();
        let tree = self.call("Accessibility.getPartialAXTree", json!({"objectId": object, "fetchRelatives": false})).await.unwrap();
        let node = &tree["nodes"][0];
        let text = |key: &str| node.pointer(&format!("/{key}/value")).and_then(Value::as_str).unwrap_or_default().to_string();
        (text("role"), text("name"))
    }

    /// Crashes the page's renderer, as a page that takes it over or runs it out of memory would.
    #[cfg(test)]
    pub async fn crash_for_test(&self) {
        let _ = self.cdp.call_within(Some(&self.session), "Page.crash", json!({}), Duration::from_secs(2)).await;
    }

    /// Where the caret of the field that has the focus is (CSS pixels of the viewport: `{x, y, h}`),
    /// or `None` when no field has it: the live view puts its keys' field there, so an IME's
    /// candidates come up beside what is typed.
    pub async fn caret(&self) -> Option<Value> {
        self.evaluate(scripts::CARET, &Value::Null).await.ok().filter(|caret| caret.is_object())
    }

    /// Closes the page.
    pub async fn close(&self) {
        self.forget_uploads();
        self.cdp.forget(&self.session);
        let _ = self.cdp.call(None, "Target.closeTarget", json!({"targetId": self.target})).await;
    }
}

/// A watcher of a tab: when the last goes, the screencast stops.
pub struct Viewer {
    tab: Arc<Tab>,
}

impl Drop for Viewer {
    fn drop(&mut self) {
        if self.tab.viewers.fetch_sub(1, Ordering::Relaxed) == 1 {
            let tab = self.tab.clone();
            tokio::spawn(async move {
                if tab.viewers() == 0 && tab.screencasting.swap(false, Ordering::Relaxed) {
                    let _ = tab.cdp.call(Some(&tab.session), "Page.stopScreencast", json!({})).await;
                }
            });
        }
    }
}

/// A key as `browser_press` names it (`Enter`, `Escape`, `a`, `Control+A`): what CDP is told.
#[derive(Debug, Clone, PartialEq)]
struct Chord {
    key: String,
    code: String,
    key_code: u32,
    modifiers: u32,
    text: Option<String>,
    command: Option<&'static str>,
}

impl Chord {
    fn parse(raw: &str) -> Option<Chord> {
        let parts: Vec<&str> = raw.split('+').map(str::trim).collect();
        let (name, held) = parts.split_last()?;
        let mut modifiers = 0;
        for part in held {
            modifiers |= match part.to_ascii_lowercase().as_str() {
                "alt" | "option" => 1,
                "control" | "ctrl" => 2,
                "meta" | "cmd" | "command" => 4,
                "shift" => 8,
                _ => return None,
            };
        }
        let named: &[(&str, &str, u32, Option<&str>)] = &[
            ("Enter", "Enter", 13, Some("\r")),
            ("Escape", "Escape", 27, None),
            ("Tab", "Tab", 9, None),
            ("Backspace", "Backspace", 8, None),
            ("Delete", "Delete", 46, None),
            ("ArrowUp", "ArrowUp", 38, None),
            ("ArrowDown", "ArrowDown", 40, None),
            ("ArrowLeft", "ArrowLeft", 37, None),
            ("ArrowRight", "ArrowRight", 39, None),
            ("Home", "Home", 36, None),
            ("End", "End", 35, None),
            ("PageUp", "PageUp", 33, None),
            ("PageDown", "PageDown", 34, None),
            ("Space", "Space", 32, Some(" ")),
        ];
        let lower = name.to_ascii_lowercase();
        let lower = match lower.as_str() {
            "esc" => "escape".to_string(),
            "return" => "enter".to_string(),
            "up" | "down" | "left" | "right" => format!("arrow{lower}"),
            " " => "space".to_string(),
            _ => lower,
        };
        let shortcut = modifiers & 0b0110 != 0;
        if let Some((key, code, key_code, text)) = named.iter().find(|(key, ..)| key.to_ascii_lowercase() == lower) {
            let key = if *key == "Space" { " " } else { key };
            return Some(Chord { key: key.to_string(), code: code.to_string(), key_code: *key_code, modifiers, text: text.filter(|_| !shortcut).map(str::to_string), command: None });
        }
        let mut chars = name.chars();
        let one = chars.next()?;
        if chars.next().is_some() || !one.is_ascii_graphic() {
            return None;
        }
        let upper = one.to_ascii_uppercase();
        let code = if one.is_ascii_digit() { format!("Digit{one}") } else if one.is_ascii_alphabetic() { format!("Key{upper}") } else { String::new() };
        let key_code = if one.is_ascii_alphanumeric() { u32::from(upper) } else { 0 };
        let command = if shortcut {
            match lower.as_str() {
                "a" => Some("selectAll"),
                "c" => Some("copy"),
                "x" => Some("cut"),
                "v" => Some("paste"),
                "z" => Some("undo"),
                "y" => Some("redo"),
                _ => None,
            }
        } else {
            None
        };
        let key = if modifiers & 8 != 0 { one.to_ascii_uppercase().to_string() } else { one.to_string() };
        Some(Chord { text: (!shortcut).then(|| key.clone()), key, code, key_code, modifiers, command })
    }
}

/// `raw` when it is an address the browser may open: http or https, a host, no
/// user name or password in it. What the user types in the live view's address
/// bar may leave the scheme out.
pub fn web_address(raw: &str) -> Option<String> {
    let raw = raw.trim();
    let parsed = url::Url::parse(raw).or_else(|_| url::Url::parse(&format!("https://{raw}"))).ok()?;
    (matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some() && parsed.username().is_empty() && parsed.password().is_none()).then(|| parsed.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The policy goes before the page and after a doctype: one before the doctype is quirks mode
    /// (design-scripts-run-2026-12-09.md S1).
    #[test]
    fn the_policy_comes_after_the_doctype_so_the_page_is_not_in_quirks_mode() {
        let lead = "<meta x>";
        assert_eq!(under_policy("<!doctype html><p>a", lead), "<!DOCTYPE html><meta x><!doctype html><p>a");
        assert_eq!(under_policy("\u{feff}\n <!DOCTYPE HTML PUBLIC \"x\"><p>a", lead), "<!DOCTYPE html><meta x>\u{feff}\n <!DOCTYPE HTML PUBLIC \"x\"><p>a");
        // A page without one was in quirks mode already, as the screen's frame has it.
        assert_eq!(under_policy("<p>a", lead), "<meta x><p>a");
        assert_eq!(under_policy("", lead), "<meta x>");
    }

    /// html-external-scripts-2026-12-11.md: the model's picture of a design is drawn under the design
    /// area's frame's policy (its https loads, no connection), and the copy for the export under none of it.
    #[test]
    fn a_running_page_is_under_the_frames_policy_and_a_drawn_one_loads_nothing() {
        let running = running_policy();
        assert!(running.starts_with("<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https:;"), "{running}");
        for kept in ["style-src 'unsafe-inline' https:", "img-src data: blob: https:", "font-src data: https:", "form-action 'none'"] {
            assert!(running.contains(kept), "{kept}: {running}");
        }
        // What a meta cannot say, what this browser does not know, and what the frame does not open.
        for left_out in ["sandbox", "webrtc", "connect-src", "worker-src", "frame-src", "http:"] {
            assert!(!running.contains(left_out), "{left_out}: {running}");
        }
        assert!(OFFLINE_POLICY.contains("connect-src 'none'") && !OFFLINE_POLICY.contains("https:"));
    }

    #[test]
    fn a_viewport_is_held_to_what_a_screen_has_and_a_frame_to_its_pixels() {
        let held = Viewport { width: 10, height: 99_999, dpr: f64::NAN, mobile: true }.held();
        assert_eq!((held.width, held.height, held.dpr, held.mobile), (MIN_SIDE, MAX_SIDE, 1.0, true));
        assert_eq!(Viewport { width: 390, height: 700, dpr: 3.0, mobile: true }.held().frame_size(), (1070, 1920), "a phone's 3x is held to 1920 on the long side");
        assert_eq!(DEFAULT_VIEWPORT.frame_size(), (1280, 800));
    }

    #[test]
    fn the_browser_does_not_call_itself_headless() {
        let agents = Agents::from_product("HeadlessChrome/158.0.8127.88");
        for mobile in [false, true] {
            let over = agents.override_for(mobile);
            let agent = over["userAgent"].as_str().unwrap();
            assert!(!agent.contains("Headless"), "{agent}");
            assert!(agent.contains("Chrome/158.0.0.0"));
            assert_eq!(agent.contains("Mobile"), mobile);
            assert_eq!(over["userAgentMetadata"]["mobile"], json!(mobile));
            assert!(!over.to_string().contains("Headless"));
        }
    }

    #[test]
    fn a_key_is_read_from_its_name_or_a_chord() {
        let enter = Chord::parse("Enter").unwrap();
        assert_eq!((enter.key.as_str(), enter.key_code, enter.text.as_deref()), ("Enter", 13, Some("\r")));
        assert_eq!(Chord::parse("esc").unwrap().key, "Escape");
        let all = Chord::parse("Control+A").unwrap();
        assert_eq!((all.modifiers, all.command, all.text), (2, Some("selectAll"), None));
        let shifted = Chord::parse("Shift+b").unwrap();
        assert_eq!((shifted.key.as_str(), shifted.code.as_str(), shifted.text.as_deref()), ("B", "KeyB", Some("B")));
        assert_eq!(Chord::parse("Space").unwrap().text.as_deref(), Some(" "));
        for refused in ["", "Hyper+A", "F99", "あ", "Control+"] {
            assert!(Chord::parse(refused).is_none(), "{refused:?}");
        }
    }

    #[test]
    fn only_a_web_address_is_opened_from_the_address_bar() {
        assert_eq!(web_address("example.com").as_deref(), Some("https://example.com/"));
        assert_eq!(web_address(" http://example.com/a?b ").as_deref(), Some("http://example.com/a?b"));
        for refused in ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "data:text/html,x", "https://user:pw@example.com/", "about:blank"] {
            assert_eq!(web_address(refused), None, "{refused}");
        }
    }

    /// K8: what is acted on is the element the card was answered for.
    #[test]
    fn an_element_is_acted_on_only_as_its_card_said() {
        let pinned = json!({"role": "button", "name": "キャンセル"});
        assert_eq!(not_as_pinned(&pinned, &json!({"ok": true, "role": "button", "name": "キャンセル", "x": 1})), None);
        let why = not_as_pinned(&pinned, &json!({"role": "button", "name": "削除"})).expect("another name");
        assert!(why.contains("キャンセル") && why.contains("削除"), "{why}");
        assert!(not_as_pinned(&pinned, &json!({"role": "link", "name": "キャンセル"})).is_some(), "another role");
    }

    #[test]
    fn a_click_and_a_key_are_read_from_their_words() {
        assert_eq!(Clicks::of(&json!({})), Clicks::default());
        assert_eq!(Clicks::of(&json!({"button": "right", "clickCount": 9, "modifiers": 0xff})), Clicks { button: "right", count: 2, modifiers: 0xf });
        assert_eq!(key_of('a').map(|key| (key.1, key.2)), Some(("KeyA".to_string(), 65)));
        assert_eq!(key_of('\n').map(|key| key.0), Some("Enter".to_string()));
        assert!(key_of('あ').is_none(), "typed as an IME would");
    }

    #[test]
    fn the_live_inputs_are_read_from_their_words() {
        let mouse: LiveInput = serde_json::from_value(json!({"t": "mouse", "kind": "down", "x": 1.5, "y": 2, "button": "left", "buttons": 1, "clicks": 1})).unwrap();
        assert!(matches!(mouse, LiveInput::Mouse { ref kind, .. } if kind == "down"));
        let key: LiveInput = serde_json::from_value(json!({"t": "key", "kind": "down", "key": "Enter", "code": "Enter", "key_code": 13})).unwrap();
        assert!(matches!(key, LiveInput::Key { key_code: 13, .. }));
        assert!(serde_json::from_value::<LiveInput>(json!({"t": "eval", "code": "x"})).is_err(), "nothing but what the view sends");
    }
}
