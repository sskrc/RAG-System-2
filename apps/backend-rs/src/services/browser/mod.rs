//! The chat's browser: a Chromium for each user, run on this server, confined,
//! and a page in it for each conversation (browser-server-chromium-2026-11-29.md).
//!
//! The browser of a user is started when one of the user's conversations first
//! needs it (a `browser_*` tool, or the user opening the live view), and stopped
//! when it has been idle a while or more browsers would run than the setting lets
//! ([`Limits`]). Its profile stays (`<BROWSER_HOME>/<uid>/profile`): the user's
//! logins are there when it starts again. The session cookies, which Chromium
//! drops when it ends, are kept here ([`cookies`]) and given back.

pub mod cdp;
pub mod cookies;
pub mod downloads;
mod held;
pub mod launch;
pub mod outline;
pub mod scripts;
pub mod tab;
pub mod uploads;
pub mod web;

use ai_chat_base::confine::{Caps, Lease};
use ai_chat_base::egress_proxy::{EgressLimits, EgressPolicy, EgressProxy};
use cdp::{Cdp, Event};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
pub use tab::{LiveInput, Tab, TabError};

/// How long a starting browser has to answer.
const START_WAIT: Duration = Duration::from_secs(30);
/// How often a running browser's session cookies are kept.
const COOKIE_EVERY: Duration = Duration::from_secs(120);
/// The pages one user's browser keeps at once: one more closes the one used least lately.
const MAX_TABS: usize = 8;

/// What the settings say of the browsers.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// A browser no one used or watched for this long is stopped.
    pub idle: Duration,
    /// How many users' browsers run at once.
    pub max_running: usize,
    /// What one browser's cgroup holds of memory.
    pub memory_mb: u64,
}

impl Limits {
    pub fn from_settings(settings: &crate::common::settings::Settings) -> Limits {
        Limits {
            idle: Duration::from_secs(settings.browser_idle_minutes.max(1) * 60),
            max_running: usize::try_from(settings.browser_max_running).unwrap_or(usize::MAX).max(1),
            memory_mb: settings.browser_memory_mb,
        }
    }
}

/// How often the idle browsers are looked for.
const SWEEP_EVERY: Duration = Duration::from_secs(30);

/// The worker of the browsers: at the start, what a browser of the last run left
/// is killed; then, every half minute, the idle browsers are stopped.
pub async fn run_sweeper(app: Arc<crate::services::context::AppContext>) {
    let orphans = ai_chat_base::confine::sweep_orphans(&ai_chat_base::confine::BROWSER);
    if orphans > 0 {
        tracing::info!(orphans, "what the browsers of the last run left was killed");
    }
    loop {
        tokio::time::sleep(SWEEP_EVERY).await;
        app.browsers.sweep(Limits::from_settings(&app.settings.current())).await;
    }
}

/// Why a page cannot be had.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BrowserError {
    /// The machine cannot run the browser (its words, for the user).
    Unavailable(String),
    /// As many browsers run as may, and each is being watched.
    Busy,
    Tab(TabError),
}

impl std::fmt::Display for BrowserError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BrowserError::Unavailable(words) => write!(f, "{words}"),
            BrowserError::Busy => write!(f, "as many browsers run as may"),
            BrowserError::Tab(error) => write!(f, "{error}"),
        }
    }
}

impl From<TabError> for BrowserError {
    fn from(error: TabError) -> Self {
        BrowserError::Tab(error)
    }
}

/// How the browsers are started: confined, as root (the machine's), or as this
/// process with a program and a place of the test's (the tests', which are not root).
#[derive(Clone)]
enum Launcher {
    Confined,
    #[cfg(test)]
    Unconfined { program: PathBuf, homes: PathBuf, allow_loopback: bool },
}

/// One user's running browser.
struct UserBrowser {
    uid: u32,
    /// The uid, home and cgroup it runs as; dropped, everything of it is killed.
    lease: Option<Lease>,
    home: PathBuf,
    _child: tokio::process::Child,
    cdp: Arc<Cdp>,
    agents: tab::Agents,
    tabs: tokio::sync::Mutex<HashMap<String, Arc<Tab>>>,
    /// Where the browser saves what it downloads, held open (`downloads`).
    downloads: Arc<downloads::Downloads>,
    /// Where the copies of the conversation's files given to a page's file input lie, each call's in
    /// a folder of its own (`Browsers::upload`): this process's, held open.
    uploads: Arc<uploads::Uploads>,
    /// Pages a page opened (`window.open`, `target=_blank`): the page that opened each.
    popups: Mutex<HashMap<String, String>>,
    used: Mutex<Instant>,
}

impl UserBrowser {
    fn touch(&self) {
        *self.used.lock() = Instant::now();
    }

    /// When it was last used or watched.
    async fn last_used(&self) -> (Instant, usize) {
        let tabs = self.tabs.lock().await;
        let viewers = tabs.values().map(|tab| tab.viewers()).sum();
        let last = tabs.values().map(|tab| tab.last_used()).chain([*self.used.lock()]).max().unwrap_or_else(Instant::now);
        (last, viewers)
    }

    async fn tab_by_target(&self, target: &str) -> Option<Arc<Tab>> {
        self.tabs.lock().await.values().find(|tab| tab.target == target).cloned()
    }

    async fn tab_by_frame(&self, frame: &str) -> Option<Arc<Tab>> {
        self.tabs.lock().await.values().find(|tab| tab.has_frame(frame)).cloned()
    }
}

impl Drop for UserBrowser {
    /// Everything of it is killed first (the lease), so nothing writes on; then what it downloaded and
    /// nobody took goes (the files it was given go with their pages).
    fn drop(&mut self) {
        drop(self.lease.take());
        rag_core::blocking::in_place(|| self.downloads.clear());
    }
}

/// A user's turn at one of the server's own pages (`Browsers::page_turn`), by the user and the page.
type PageTurns = HashMap<(u32, &'static str), Arc<tokio::sync::Mutex<()>>>;

/// A user's place for a browser: held while one is started or stopped, so there is one at a time.
type Slot = Arc<tokio::sync::Mutex<Option<Arc<UserBrowser>>>>;

/// The users' browsers.
pub struct Browsers {
    users: Mutex<HashMap<u32, Slot>>,
    /// Each user's turn at a page of the server's own (a design drawn for its export,
    /// `ai_chat::design::export`; a file drawn for `view_file`): one at a time, as they share it.
    exports: Mutex<PageTurns>,
    egress: tokio::sync::OnceCell<Arc<EgressProxy>>,
    launcher: Launcher,
    /// Each conversation's next number for an element (`Tab::next_ref`): kept past its page, so a
    /// page made again (after a crash, or a browser started again) goes on from it.
    refs: Mutex<HashMap<(u32, String), Arc<std::sync::atomic::AtomicU64>>>,
}

impl Default for Browsers {
    fn default() -> Self {
        Browsers {
            users: Mutex::new(HashMap::new()),
            exports: Mutex::new(HashMap::new()),
            egress: tokio::sync::OnceCell::new(),
            launcher: Launcher::Confined,
            refs: Mutex::new(HashMap::new()),
        }
    }
}

/// The proxy's limits for a browser: a page opens many connections (a tunnel for
/// each site it draws from), and keeps them a while.
fn egress_limits() -> EgressLimits {
    EgressLimits { connections: 1024, per_client: 256, idle: Duration::from_secs(300), lifetime: Duration::from_secs(3600), ..EgressLimits::default() }
}

impl Browsers {
    #[cfg(test)]
    pub(crate) fn for_tests(program: PathBuf, homes: PathBuf, allow_loopback: bool) -> Browsers {
        Browsers { launcher: Launcher::Unconfined { program, homes, allow_loopback }, ..Browsers::default() }
    }

    /// `uid`'s turn at its page `page` (one of the server's own: not a conversation's), to
    /// hold while something is drawn in it and taken.
    pub fn page_turn(&self, uid: u32, page: &'static str) -> Arc<tokio::sync::Mutex<()>> {
        self.exports.lock().entry((uid, page)).or_default().clone()
    }

    fn slot(&self, uid: u32) -> Slot {
        self.users.lock().entry(uid).or_default().clone()
    }

    /// The page of `conversation` in `uid`'s browser, the browser started (or
    /// started again, when it died) and the page made (or made again, when its
    /// renderer crashed) as needed.
    pub async fn tab(&self, uid: u32, conversation: &str, limits: Limits) -> Result<Arc<Tab>, BrowserError> {
        let browser = self.browser(uid, limits).await?;
        browser.touch();
        let mut tabs = browser.tabs.lock().await;
        if let Some(tab) = tabs.get(conversation).cloned() {
            if !tab.is_crashed() {
                return Ok(tab);
            }
            tabs.remove(conversation);
            tab.close().await;
        }
        if tabs.len() >= MAX_TABS {
            if let Some(oldest) = tabs.iter().filter(|(_, tab)| tab.viewers() == 0).min_by_key(|(_, tab)| tab.last_used()).map(|(key, _)| key.clone()) {
                if let Some(tab) = tabs.remove(&oldest) {
                    tab.close().await;
                }
            }
        }
        let viewport = tabs.values().max_by_key(|tab| tab.last_used()).map(|tab| tab.viewport()).unwrap_or(tab::DEFAULT_VIEWPORT);
        let next_ref = self.refs.lock().entry((uid, conversation.to_string())).or_insert_with(|| Arc::new(std::sync::atomic::AtomicU64::new(1))).clone();
        let tab = Tab::open(browser.cdp.clone(), browser.agents.clone(), viewport, next_ref).await?;
        tabs.insert(conversation.to_string(), tab.clone());
        Ok(tab)
    }

    /// Gives the files `files` (each its name and where its bytes lie) to the file input whose chooser
    /// the conversation's page opened: each is copied into the browser's home, the browser's own to
    /// read (`uploads`), and the copies go with the page's document (browser-tools-vs-playwright-mcp-2026-12-11.md S9).
    pub async fn upload(&self, uid: u32, conversation: &str, limits: Limits, files: &[(String, PathBuf)]) -> Result<Value, BrowserError> {
        let browser = self.browser(uid, limits).await?;
        let tab = self.tab(uid, conversation, limits).await?;
        if tab.chooser().is_none() {
            return Err(BrowserError::Tab(TabError::Refused(tab::NO_CHOOSER.to_string())));
        }
        let (place, files) = (browser.uploads.clone(), files.to_vec());
        let copied = tokio::task::spawn_blocking(move || place.put(&files)).await.map_err(|error| BrowserError::Unavailable(error.to_string()))?;
        let (upload, paths) = copied.map_err(|error| BrowserError::Unavailable(format!("ファイルをブラウザへ写せませんでした: {error}")))?;
        Ok(tab.upload(&paths, upload).await?)
    }

    /// `uid`'s browser, running.
    async fn browser(&self, uid: u32, limits: Limits) -> Result<Arc<UserBrowser>, BrowserError> {
        let slot = self.slot(uid);
        let mut held = slot.lock().await;
        if let Some(browser) = held.as_ref() {
            if !browser.cdp.is_closed() {
                return Ok(browser.clone());
            }
            let died = held.take();
            if let Some(died) = died {
                let out_of_memory = died.lease.as_ref().is_some_and(Lease::was_out_of_memory);
                tracing::warn!(uid, out_of_memory, "a user's browser ended by itself; it starts again");
            }
        }
        self.make_room(uid, limits).await?;
        let browser = self.start(uid, limits).await?;
        *held = Some(browser.clone());
        Ok(browser)
    }

    /// Fewer browsers than `limits` allow, besides `uid`'s: the one used least
    /// lately that no one watches is stopped.
    async fn make_room(&self, uid: u32, limits: Limits) -> Result<(), BrowserError> {
        loop {
            let running = self.running().await;
            let others: Vec<_> = running.into_iter().filter(|(owner, _)| *owner != uid).collect();
            if others.len() < limits.max_running.max(1) {
                return Ok(());
            }
            let mut idle = Vec::new();
            for (owner, browser) in &others {
                let (last, viewers) = browser.last_used().await;
                if viewers == 0 {
                    idle.push((last, *owner));
                }
            }
            let Some((_, oldest)) = idle.into_iter().min() else { return Err(BrowserError::Busy) };
            self.stop(oldest).await;
        }
    }

    async fn running(&self) -> Vec<(u32, Arc<UserBrowser>)> {
        let slots: Vec<_> = self.users.lock().iter().map(|(uid, slot)| (*uid, slot.clone())).collect();
        let mut running = Vec::new();
        for (uid, slot) in slots {
            if let Ok(held) = slot.try_lock() {
                if let Some(browser) = held.as_ref().filter(|browser| !browser.cdp.is_closed()) {
                    running.push((uid, browser.clone()));
                }
            }
        }
        running
    }

    async fn egress(&self) -> Result<Arc<EgressProxy>, BrowserError> {
        let policy = match &self.launcher {
            Launcher::Confined => EgressPolicy::public_web(),
            #[cfg(test)]
            Launcher::Unconfined { allow_loopback: true, .. } => EgressPolicy::custom((1..=65535).collect(), |_| true),
            #[cfg(test)]
            Launcher::Unconfined { .. } => EgressPolicy::public_web(),
        }
        .with_limits(egress_limits());
        let launcher = self.launcher.clone();
        self.egress
            .get_or_try_init(|| async move {
                let started = match launcher {
                    Launcher::Confined => EgressProxy::start_on(policy, ai_chat_base::setup_constants::BROWSER_EGRESS_PORT).await,
                    #[cfg(test)]
                    Launcher::Unconfined { .. } => EgressProxy::start(policy).await,
                };
                started.map(Arc::new).map_err(|error| BrowserError::Unavailable(format!("ブラウザの出口 (127.0.0.1:{}) を開けません: {error}", ai_chat_base::setup_constants::BROWSER_EGRESS_PORT)))
            })
            .await
            .cloned()
    }

    async fn start(&self, uid: u32, limits: Limits) -> Result<Arc<UserBrowser>, BrowserError> {
        if matches!(self.launcher, Launcher::Confined) && !launch::chromium().exists() {
            return Err(BrowserError::Unavailable("Chromium が入っていません (インストーラを流し直してください)".to_string()));
        }
        let egress = self.egress().await?;
        let port = egress.url().rsplit(':').next().and_then(|port| port.trim_end_matches('/').parse::<u16>().ok()).unwrap_or(ai_chat_base::setup_constants::BROWSER_EGRESS_PORT);
        let (lease, home, program, args) = match &self.launcher {
            Launcher::Confined => {
                let lease = Lease::take_with(&ai_chat_base::confine::BROWSER, &uid.to_string(), &Caps::browser(limits.memory_mb))
                    .map_err(|error| BrowserError::Unavailable(format!("ブラウザの利用者を用意できません: {error}")))?
                    .ok_or_else(|| BrowserError::Unavailable("ブラウザは root で動くサーバーでだけ使えます".to_string()))?;
                let seccomp = ai_chat_base::confine::seccomp_file().map_err(BrowserError::Unavailable)?;
                let (program, args) = launch::confined_command(&lease, &seccomp, &rag_core::converter_sandbox::hidden_dirs(), port).map_err(BrowserError::Unavailable)?;
                let home = lease.home().to_path_buf();
                (Some(lease), home, program, args)
            }
            #[cfg(test)]
            Launcher::Unconfined { program, homes, .. } => {
                let home = homes.join(uid.to_string());
                std::fs::create_dir_all(&home).map_err(|error| BrowserError::Unavailable(error.to_string()))?;
                (None, home.clone(), program.display().to_string(), launch::flags(&home.join("profile"), port))
            }
        };
        // Before the browser runs, in its home held open: its profile's locks, the place of its downloads
        // (`downloads`) and the place of the files given to its pages (`uploads`).
        let (place, owner) = (home.clone(), lease.as_ref().map(|lease| (lease.uid(), lease.gid())));
        let prepared = tokio::task::spawn_blocking(move || {
            unlock_profile(&place);
            Ok::<_, std::io::Error>((downloads::Downloads::make(&place, owner)?, uploads::Uploads::make(&place)?))
        })
        .await
        .map_err(|error| BrowserError::Unavailable(error.to_string()))?;
        let (downloads, uploads) = prepared.map_err(|error| BrowserError::Unavailable(format!("ブラウザのファイルの置き場を作れません: {error}")))?;
        let started = launch::spawn(&program, &args).map_err(|error| BrowserError::Unavailable(format!("ブラウザを起動できません: {error}")))?;
        let (cdp, events) = Cdp::start(started.to, started.from);
        let version = cdp.call_within(None, "Browser.getVersion", json!({}), START_WAIT).await.map_err(|error| BrowserError::Unavailable(format!("ブラウザが起動しませんでした: {error}")))?;
        let agents = tab::Agents::from_product(version.get("product").and_then(Value::as_str).unwrap_or_default());
        // Every new page is held before it loads anything (`follow_browser` lets it go, or closes
        // one a preview opened), so a page with its network shut cannot reach out through a window.
        for (method, params) in [
            ("Target.setDiscoverTargets", json!({"discover": true})),
            ("Target.setAutoAttach", json!({"autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true})),
            ("Browser.setDownloadBehavior", json!({"behavior": "allowAndName", "downloadPath": downloads.path(), "eventsEnabled": true})),
        ] {
            cdp.call(None, method, params).await.map_err(|error| BrowserError::Unavailable(format!("ブラウザの準備に失敗しました: {error}")))?;
        }
        // The page it starts with is no conversation's.
        if let Ok(targets) = cdp.call(None, "Target.getTargets", json!({})).await {
            for info in targets.get("targetInfos").and_then(Value::as_array).into_iter().flatten().filter(|info| info["type"] == "page") {
                if let Some(id) = info.get("targetId").and_then(Value::as_str) {
                    let _ = cdp.call(None, "Target.closeTarget", json!({"targetId": id})).await;
                }
            }
        }
        if let Some(kept) = cookies::kept(uid, &self.state_dir()) {
            if let Err(error) = cdp.call(None, "Storage.setCookies", json!({"cookies": kept})).await {
                tracing::warn!(uid, %error, "the kept session cookies could not be given back");
            }
        }
        let browser = Arc::new(UserBrowser {
            uid,
            lease,
            home,
            _child: started.child,
            cdp: cdp.clone(),
            agents,
            tabs: tokio::sync::Mutex::new(HashMap::new()),
            downloads,
            uploads,
            popups: Mutex::new(HashMap::new()),
            used: Mutex::new(Instant::now()),
        });
        tokio::spawn(follow_browser(Arc::downgrade(&browser), events));
        let keeper = Arc::downgrade(&browser);
        let state = self.state_dir();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(COOKIE_EVERY).await;
                let Some(browser) = keeper.upgrade() else { return };
                if browser.cdp.is_closed() {
                    return;
                }
                keep_cookies(&browser, state.clone()).await;
            }
        });
        tracing::info!(uid, home = %browser.home.display(), "a user's browser started");
        Ok(browser)
    }

    /// Where the session cookies are kept: root's alone (the tests' own place).
    fn state_dir(&self) -> PathBuf {
        match &self.launcher {
            Launcher::Confined => PathBuf::from(ai_chat_base::setup_constants::BROWSER_STATE),
            #[cfg(test)]
            Launcher::Unconfined { homes, .. } => homes.join("state"),
        }
    }

    /// Whether `conversation` has a page in `uid`'s browser, the browser running (nothing is
    /// started for it, and nothing of the page is read).
    pub async fn has_page(&self, uid: u32, conversation: &str) -> bool {
        let slot = self.slot(uid);
        let held = slot.lock().await;
        let Some(browser) = held.as_ref().filter(|browser| !browser.cdp.is_closed()) else { return false };
        let has = browser.tabs.lock().await.contains_key(conversation);
        has
    }

    /// The address of `conversation`'s page in `uid`'s browser, when the browser runs and the
    /// page is there (nothing is started for it).
    pub async fn page_url(&self, uid: u32, conversation: &str) -> Option<String> {
        let slot = self.slot(uid);
        let held = slot.lock().await;
        let browser = held.as_ref().filter(|browser| !browser.cdp.is_closed())?;
        let tab = browser.tabs.lock().await.get(conversation).cloned()?;
        tab.page_state().get("url").and_then(Value::as_str).map(str::to_string)
    }

    /// What a card says of the elements `targets` name on `conversation`'s page (`Tab::describe`),
    /// when the browser runs and the page is there (nothing is started for it).
    pub async fn describe(&self, uid: u32, conversation: &str, targets: &[Value]) -> Vec<Option<tab::Seen>> {
        let tab = {
            let slot = self.slot(uid);
            let held = slot.lock().await;
            let Some(browser) = held.as_ref().filter(|browser| !browser.cdp.is_closed()) else { return vec![None; targets.len()] };
            let tab = browser.tabs.lock().await.get(conversation).cloned();
            tab
        };
        match tab {
            Some(tab) => tab.describe(targets).await,
            None => vec![None; targets.len()],
        }
    }

    /// Stops `uid`'s browser: its session cookies kept, asked to close (it writes
    /// its profile), then everything of it killed.
    pub async fn stop(&self, uid: u32) {
        let slot = self.slot(uid);
        let mut held = slot.lock().await;
        let Some(browser) = held.take() else { return };
        if !browser.cdp.is_closed() {
            keep_cookies(&browser, self.state_dir()).await;
            let closed = browser.cdp.closed();
            let _ = browser.cdp.call_within(None, "Browser.close", json!({}), Duration::from_secs(5)).await;
            let _ = tokio::time::timeout(Duration::from_secs(5), closed.cancelled()).await;
        }
        tracing::info!(uid, "a user's browser stopped");
        // The last reference (the tasks hold weak ones): the lease goes, and with it every process of the uid.
        drop(browser);
    }

    /// Stops the browsers that no one used or watched for `limits.idle`.
    pub async fn sweep(&self, limits: Limits) {
        for (uid, browser) in self.running().await {
            let (last, viewers) = browser.last_used().await;
            if viewers == 0 && last.elapsed() >= limits.idle {
                self.stop(uid).await;
            }
        }
        // The slots of browsers that are gone, so the map does not grow with every user that ever had one.
        self.users.lock().retain(|_, slot| slot.try_lock().map_or(true, |held| held.is_some()));
    }

    /// Stops every browser (the server is stopping).
    #[cfg(test)]
    pub async fn stop_all(&self) {
        let uids: Vec<u32> = self.users.lock().keys().copied().collect();
        for uid in uids {
            self.stop(uid).await;
        }
    }
}

/// The profile's locks of a browser that did not end itself, removed in its home `home`: the lease is
/// held here, so no other browser of the profile runs, and Chromium would refuse a profile whose lock
/// names a process it cannot see. By name in the profile held open: a profile the browser made a link of
/// is not followed.
fn unlock_profile(home: &std::path::Path) {
    let Ok(profile) = held::hold(home).and_then(|home| held::hold_in(&home, "profile")) else { return };
    for name in ["SingletonLock", "SingletonSocket", "SingletonCookie"] {
        let _ = held::unlink_at(&profile, name, 0);
    }
}

async fn keep_cookies(browser: &UserBrowser, state: PathBuf) {
    match browser.cdp.call(None, "Storage.getCookies", json!({})).await {
        Ok(answer) => {
            let all = answer.get("cookies").and_then(Value::as_array).cloned().unwrap_or_default();
            if let Err(error) = cookies::keep(browser.uid, &state, &all) {
                tracing::warn!(uid = browser.uid, %error, "a browser's session cookies could not be kept");
            }
        }
        Err(error) => tracing::debug!(uid = browser.uid, %error, "a browser's cookies could not be read"),
    }
}

/// The browser's own events: what each page's address and title became, and the
/// pages a page opened, which are closed and opened in the page itself instead (K8).
async fn follow_browser(browser: std::sync::Weak<UserBrowser>, mut events: tokio::sync::mpsc::UnboundedReceiver<Event>) {
    while let Some(event) = events.recv().await {
        let Some(browser) = browser.upgrade() else { return };
        let info = event.params.get("targetInfo");
        let field = |key: &str| info.and_then(|info| info.get(key)).and_then(Value::as_str).unwrap_or_default().to_string();
        let (target, kind, url) = (field("targetId"), field("type"), field("url"));
        match event.method.as_str() {
            // Only the ones held by the auto-attach: a page's own attach (`Tab::open`) is not waiting.
            "Target.attachedToTarget" if event.params.get("waitingForDebugger").and_then(Value::as_bool) == Some(true) => {
                // A new target, held before it starts. One a preview opened is closed as it is;
                // the rest go on (the conversations' own pages are attached to apart from this).
                let session = event.params.get("sessionId").and_then(Value::as_str).unwrap_or_default().to_string();
                let opener = field("openerId");
                let previewing = !opener.is_empty() && browser.tab_by_target(&opener).await.is_some_and(|tab| tab.is_offline());
                if session.is_empty() {
                    continue;
                }
                let cdp = browser.cdp.clone();
                if previewing && kind == "page" {
                    browser.popups.lock().remove(&target);
                    // Its every request held and never let go (no one listens to this session), then
                    // it is let start and closed: nothing of it reaches out.
                    tokio::spawn(async move {
                        let _ = cdp.call(Some(&session), "Fetch.enable", json!({"patterns": [{"urlPattern": "*"}]})).await;
                        let _ = cdp.call(Some(&session), "Runtime.runIfWaitingForDebugger", json!({})).await;
                        let _ = cdp.call(None, "Target.closeTarget", json!({"targetId": target})).await;
                    });
                } else {
                    tokio::spawn(async move {
                        let _ = cdp.call(Some(&session), "Runtime.runIfWaitingForDebugger", json!({})).await;
                        let _ = cdp.call(None, "Target.detachFromTarget", json!({"sessionId": session})).await;
                    });
                }
            }
            "Target.targetCreated" if kind == "page" => {
                let opener = field("openerId");
                if !opener.is_empty() && browser.tab_by_target(&opener).await.is_some() {
                    browser.popups.lock().insert(target.clone(), opener);
                    redirect_popup(&browser, &target, &url).await;
                }
            }
            "Target.targetInfoChanged" if kind == "page" => {
                if browser.popups.lock().contains_key(&target) {
                    redirect_popup(&browser, &target, &url).await;
                } else if let Some(tab) = browser.tab_by_target(&target).await {
                    tab.take_info(&url, &field("title"));
                }
            }
            "Browser.downloadWillBegin" => {
                let params = &event.params;
                let text = |key: &str| params.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
                let guid = text("guid");
                // A preview's network is shut: nothing of it is saved.
                let tab = browser.tab_by_frame(&text("frameId")).await.filter(|tab| !tab.is_offline());
                let refused = match &tab {
                    Some(_) => on_disk(&browser, &guid, |downloads, guid| downloads.begin(guid)).await.err(),
                    None => Some(String::new()),
                };
                if refused.is_some() {
                    let _ = browser.cdp.call(None, "Browser.cancelDownload", json!({"guid": guid})).await;
                }
                if let Some(tab) = tab {
                    tab.download_began(tab::Download {
                        guid,
                        name: tab::download_name(&text("suggestedFilename")),
                        url: text("url"),
                        bytes: 0,
                        state: refused.map_or(tab::DownloadState::Going, tab::DownloadState::Failed),
                    });
                }
            }
            "Browser.downloadProgress" => {
                let params = &event.params;
                let guid = params.get("guid").and_then(Value::as_str).unwrap_or_default().to_string();
                let number = |key: &str| params.get(key).and_then(Value::as_f64).unwrap_or(0.0).max(0.0) as u64;
                let (received, total) = (number("receivedBytes"), number("totalBytes"));
                let state = params.get("state").and_then(Value::as_str).unwrap_or_default();
                let stopped = on_disk(&browser, &guid, move |downloads, guid| downloads.grew(guid, received.max(total))).await.err();
                let end = match (stopped, state) {
                    (Some(why), _) => {
                        let _ = browser.cdp.call(None, "Browser.cancelDownload", json!({"guid": guid})).await;
                        Some(tab::DownloadState::Failed(why))
                    }
                    (None, "completed") => match browser.downloads.saved(&guid) {
                        Some(saved) => Some(tab::DownloadState::Done(Arc::new(saved))),
                        // One that was refused, and was done before the refusal reached it.
                        None => {
                            browser.downloads.gave_up(&guid);
                            None
                        }
                    },
                    (None, "canceled") => Some(tab::DownloadState::Failed("止まりました".to_string())),
                    _ => None,
                };
                if matches!(end, Some(tab::DownloadState::Failed(_))) {
                    browser.downloads.gave_up(&guid);
                }
                let tabs: Vec<Arc<Tab>> = browser.tabs.lock().await.values().cloned().collect();
                // One whose page is gone is no one's: a saved file goes as `end` is dropped here.
                if let Some(tab) = tabs.iter().find(|tab| tab.has_download(&guid)) {
                    tab.download_went(&guid, received, end);
                }
            }
            "Target.targetDestroyed" => {
                let gone = event.params.get("targetId").and_then(Value::as_str).unwrap_or_default();
                browser.popups.lock().remove(gone);
            }
            _ => {}
        }
    }
}

/// What `look` says of the download `guid`, asked off the runtime's threads (it looks at the disk).
async fn on_disk(browser: &UserBrowser, guid: &str, look: impl FnOnce(&downloads::Downloads, &str) -> Result<(), String> + Send + 'static) -> Result<(), String> {
    let (downloads, guid) = (browser.downloads.clone(), guid.to_string());
    tokio::task::spawn_blocking(move || look(&downloads, &guid)).await.unwrap_or_else(|error| Err(error.to_string()))
}

/// A page a page opened, once it has an address: closed, and the address opened in
/// the page that opened it (a web address only). One a preview opened is left to the
/// hold of `follow_browser`, which closes it before it reaches out: the preview's network is
/// shut, and its address may carry what the conversation read.
async fn redirect_popup(browser: &UserBrowser, target: &str, url: &str) {
    let opener = browser.popups.lock().get(target).cloned();
    let opener_tab = match &opener {
        Some(opener) => browser.tab_by_target(opener).await,
        None => None,
    };
    // One a preview opened is closed where it was held (`Target.attachedToTarget`).
    if opener_tab.as_ref().is_some_and(|tab| tab.is_offline()) || url.is_empty() || url == "about:blank" {
        return;
    }
    browser.popups.lock().remove(target);
    let _ = browser.cdp.call(None, "Target.closeTarget", json!({"targetId": target})).await;
    if let (Some(tab), Some(url)) = (opener_tab, tab::web_address(url)) {
        // The model is told the page moved (browser-tools-vs-playwright-mcp-2026-12-11.md S6).
        tab.notice(tab::Notice::Popup { url: url.clone() });
        let _ = tab.input(LiveInput::Nav { action: "go".to_string(), url: Some(url) }).await;
    }
}

#[cfg(test)]
mod tests;
