//! The turn engine (ai-chat-move-back-2026-11-20.md C2): the loop of a chat
//! turn, the built-in tools, the cards and the files they keep, run in this
//! process for the app's own chat (`chat_turn`). It was a server of its own
//! (ai-chat); the part that ran turns came back as it was, and what only
//! served a network's edge (the tokens, the short tokens, the admin's API, the
//! HTTP routes) did not: the caller is the user (`caller`), asked in the
//! process (`engine`).
//!
//! - `run::start` runs a turn and gives its events (`live::LiveTurn`).
//! - A turn's events are kept for a while after it ends, for a reader that
//!   comes back (`Turns::get`).
//! - The caller's tools (the app's file tools) are asked over the events
//!   (`host_tool_call`) and answered with `LiveTurn::answer`.
//! - A card that stopped a turn is answered with a decision, which goes on with
//!   the turn (`run::start` with a `Decision`).
//!
//! What a turn adds to what the model reads (`transcript_append`, in its
//! `turn_end`) is the app's to keep and send back as `messages`. What the
//! engine keeps of a turn is the card that waits for a click, and the files its
//! tools made (`ai_chat_engine_*` in `metadata.db`).

pub mod caller;
pub mod capabilities;
pub mod card;
pub mod config;
pub mod cutout;
pub mod connections;
pub mod db;
pub mod engine;
pub mod error;
pub mod events;
pub mod files;
pub mod live;
pub mod liveness;
pub mod make3d;
pub mod media;
pub mod own;
pub mod ports;
pub mod refusal;
pub mod remote;
pub mod request;
pub mod run;
pub mod services;
pub mod settings;
pub mod speak;
pub mod transcript;
pub mod upstream;
pub mod users;
pub mod util;
#[cfg(test)]
pub(crate) mod testing;
pub mod video;
pub mod wire;
pub mod ytdlp;

use crate::ai_chat::turns::config::{Config, TurnsConfig};
use crate::ai_chat::turns::connections::Connections;
use ai_contract::lease::LeaseClass;
use ai_harness::{ChatCatalog, ChatState};
use rag_core::http::ChatClients;
use live::LiveTurn;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;

/// How long the events of a turn that ended are kept for a reader that comes
/// back.
pub const RETAIN: Duration = Duration::from_secs(10 * 60);

/// How many ended turns are kept at most, whatever their age: each holds its
/// events, which a token that runs turns fast could pile up in ten minutes.
pub const KEEP_ENDED: usize = 1_000;

/// How often the sandbox broker is asked whether a run of `run_code` can start
/// ([`Turns::watch_sandbox`]).
pub const SANDBOX_ROUND: Duration = Duration::from_secs(30);

/// What the turns share: the harness's state that outlives a turn (the MCP
/// servers' connections), the HTTP clients, the numbers the harness knows the
/// holders by, and the turns themselves.
pub struct Turns {
    pub config: TurnsConfig,
    /// Where a turn's model is called: AI-Router, with the token of the settings.
    pub connections: Connections,
    pub clients: ChatClients,
    /// The MCP servers' connections are shared; the rest of a turn's state
    /// (the runs of its cards, the caller's tools) is made for the turn.
    pub chat: Arc<ChatState>,
    /// What the machine says to the harness (`[harness]`).
    pub deployment: Arc<ai_harness::FixedDeployment>,
    /// What the external APIs' servers said of their models: no model is ever
    /// fetched (`ChatCatalog`).
    pub models: Arc<ChatCatalog>,
    /// What the round last heard of the external APIs (`round_externals`).
    pub external: parking_lot::RwLock<std::collections::HashMap<String, connections::External>>,
    pub users: Arc<users::Users>,
    /// What the backend's round last heard of AI-Router (`liveness`): what a
    /// turn and the capabilities read of it.
    pub liveness: crate::ai_chat::turns::liveness::Liveness,
    /// What makes the copy of a picture a model is shown (SC-25): the picture child
    /// the installer builds beside the server (`engine::FsPictures`), where the
    /// converters run confined. Elsewhere `own::NoPictures`, and a picture a caller
    /// gives a turn is not shown to the model.
    pub pictures: Arc<dyn ai_harness::ImageCopies>,
    /// Whether there is such a child (`view_image` is offered only then).
    pub sees_pictures: bool,
    /// What draws a design for the model that made it (the app's browser:
    /// design-capture-for-model-2026-12-01.md), for each turn's user
    /// ([`Self::designs_for`]). None in a test: a design is made without a picture.
    designs: Option<Arc<engine::FsDesigns>>,
    /// Whether the media programs (ffmpeg, yt-dlp) run confined: as a converter's
    /// user of its own, with no network of the server's, out of reach of the
    /// server's data. Only a server that runs as root, on a machine with the
    /// converter user, can make them so (`common::converter`); one that is
    /// not root would run them as itself, and one without the user starts none:
    /// their tools are not offered ([`confines_children`]).
    pub confines_children: bool,
    /// Whether the sandbox broker said, when it was last asked, that a run of
    /// `run_code` can start here ([`Self::watch_sandbox`]): `run_code` is offered
    /// only then ([`Self::runs_code`]).
    sandbox_ready: AtomicBool,
    /// The places of the calls of each AI-Router token, by its fingerprint and the
    /// class AI-Router serves them in: as many as AI-Router lets the token have at
    /// once (`router_places`).
    router_places: Mutex<Places>,
    /// The runs of the media programs (ffmpeg, yt-dlp) at once: the machine's
    /// (`[turns] media_runs`) and each token's (`media_runs_per_token`).
    media_runs: Arc<Semaphore>,
    media_runs_of: Mutex<HashMap<String, Arc<Semaphore>>>,
    live: Mutex<HashMap<String, Arc<LiveTurn>>>,
}

/// A run of a media program's place: the token's and the machine's, held until it
/// is dropped.
pub struct MediaRun {
    _token: tokio::sync::OwnedSemaphorePermit,
    _machine: tokio::sync::OwnedSemaphorePermit,
}

/// The places of the AI-Router tokens' calls: by the token's fingerprint and the
/// class, how many and the places.
type Places = HashMap<(String, LeaseClass), (usize, Arc<Semaphore>)>;

/// Whether the media programs run confined (`Turns::confines_children`): the
/// server is root, and converters can start (`can_start`: the converter user,
/// which the installer makes, is there). Before the installer has made the user,
/// a root server offered ffmpeg and yt-dlp, and every call of them failed.
fn confines_children(root: bool, can_start: impl FnOnce() -> bool) -> bool {
    root && can_start()
}

/// The backend's user a turn's end user names (`Caller::of_user` names the user by its
/// number), whose browser draws the turn's designs.
fn design_user(end_user: Option<&str>) -> Option<u32> {
    end_user.and_then(|user| user.parse::<u32>().ok())
}

/// Why a turn was not taken among the running ones.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Full {
    /// The machine runs `[turns] max_running` turns already.
    Machine,
    /// The token runs as many as its policy's `concurrency`.
    Token,
    /// The end user runs as many of the token's as the policy lets one
    /// (`concurrency_per_user`).
    User,
}

impl Turns {
    /// `hidden`: the places the stdio MCP servers do not see (what the backend
    /// hides from the converters), asked at every start of a server: the storage's
    /// places change while the backend runs. `pictures`: what makes the copy of a picture a
    /// model is shown, when the machine has it. `designs`: what draws a design for
    /// the model, when the app has a browser.
    pub fn new(
        clients: ChatClients,
        config: &Config,
        liveness: self::liveness::Liveness,
        hidden: fn() -> Vec<PathBuf>,
        pictures: Option<Arc<dyn ai_harness::ImageCopies>>,
        designs: Option<Arc<engine::FsDesigns>>,
    ) -> Arc<Self> {
        // SAFETY: no arguments.
        let root = unsafe { libc::geteuid() } == 0;
        let confined = confines_children(root, crate::common::converter::can_start);
        Self::made(clients, config, liveness, hidden, pictures, designs, confined)
    }

    /// What draws the designs of a turn whose end user is `end_user`: the backend's
    /// user, whose number the engine's own caller names it by (`Caller::of_user`).
    /// The loop's `uid` is not that user (`users::Users`), so it is not asked.
    pub fn designs_for(&self, end_user: Option<&str>) -> Arc<dyn ai_harness::DesignViews> {
        match (&self.designs, design_user(end_user)) {
            (Some(designs), Some(uid)) => Arc::new(designs.for_user(uid)),
            _ => Arc::new(ai_harness::NoDesignViews),
        }
    }

    /// [`Self::new`] for the tests, which do not run as root: whether the media
    /// programs are taken to be confined is the test's to say.
    #[cfg(test)]
    pub fn for_tests(clients: ChatClients, config: &Config, liveness: self::liveness::Liveness, pictures: Option<Arc<dyn ai_harness::ImageCopies>>, confines_children: bool) -> Arc<Self> {
        Self::made(clients, config, liveness, Vec::new, pictures, None, confines_children)
    }

    fn made(
        clients: ChatClients,
        config: &Config,
        liveness: self::liveness::Liveness,
        hidden: fn() -> Vec<PathBuf>,
        pictures: Option<Arc<dyn ai_harness::ImageCopies>>,
        designs: Option<Arc<engine::FsDesigns>>,
        confines_children: bool,
    ) -> Arc<Self> {
        // What the machine says, from the settings; the harness reads no variable.
        let deployment: Arc<ai_harness::FixedDeployment> = Arc::new(config.harness.deployment(config.turns.card_ttl(), hidden));
        let chat = ChatState::new(deployment.clone());
        Arc::new(Self {
            config: config.turns.clone(),
            connections: Connections::from_config(&config.connections),
            clients,
            chat: Arc::new(chat),
            deployment,
            models: Arc::default(),
            external: Default::default(),
            users: Arc::default(),
            liveness,
            sees_pictures: pictures.is_some(),
            confines_children,
            sandbox_ready: AtomicBool::new(false),
            pictures: pictures.unwrap_or_else(|| Arc::new(own::NoPictures)),
            designs,
            router_places: Mutex::default(),
            media_runs: Arc::new(Semaphore::new(config.turns.media_runs.max(1))),
            media_runs_of: Mutex::default(),
            live: Mutex::default(),
        })
    }

    /// Whether `run_code` is offered: the operator switched it on (`[turns]
    /// code_sandbox`), and the sandbox broker said at its last asking that a run
    /// can start here. A machine without the broker, or whose broker has no
    /// docker, no gVisor or no image, does not offer it; there is no other way to
    /// run the code (chat-product-split-k2-2026-11-08.md).
    pub fn runs_code(&self) -> bool {
        self.config.code_sandbox && self.sandbox_ready.load(Ordering::Relaxed)
    }

    /// Ask the sandbox broker once whether a run can start, and hold its answer
    /// for [`Self::runs_code`]. `Err`: why not (the broker is not there, or what
    /// it lacks), for the log.
    pub async fn hear_sandbox(&self) -> Result<(), String> {
        let heard = match ai_harness::code_sandbox::broker_status(&self.deployment.sandbox.limits).await {
            Ok(status) if status.ready => Ok(()),
            Ok(status) => Err(status.problem.unwrap_or_else(|| "the sandbox broker cannot start runs".to_string())),
            Err(error) => Err(error),
        };
        self.sandbox_ready.store(heard.is_ok(), Ordering::Relaxed);
        heard
    }

    /// Ask the sandbox broker every [`SANDBOX_ROUND`] whether a run can start, and
    /// say in the log when that changes. Run only where `[turns] code_sandbox` is on.
    pub async fn watch_sandbox(self: Arc<Self>) {
        let mut said: Option<Result<(), String>> = None;
        loop {
            let heard = self.hear_sandbox().await;
            if said.as_ref() != Some(&heard) {
                match &heard {
                    Ok(()) => tracing::info!("run_code is offered: the sandbox broker can start runs"),
                    Err(problem) => tracing::warn!(%problem, "run_code is not offered: the sandbox broker cannot start runs"),
                }
                said = Some(heard);
            }
            tokio::time::sleep(SANDBOX_ROUND).await;
        }
    }

    /// A place for a run of a media program of the token `token`'s, waited for: the
    /// token's first, so one token's runs never hold the machine's places while
    /// they wait for their own. A turn stopped meanwhile drops the wait.
    pub async fn media_run(&self, token: &str) -> MediaRun {
        let mine = {
            let mut places = self.media_runs_of.lock();
            // A handful of the operator's tokens; past a thousand, those no run holds go.
            if places.len() >= 1024 {
                places.retain(|_, held| Arc::strong_count(held) > 1);
            }
            places.entry(token.to_string()).or_insert_with(|| Arc::new(Semaphore::new(self.config.media_runs_per_token.max(1)))).clone()
        };
        // Neither semaphore is ever closed.
        let token = mine.acquire_owned().await.expect("a token's media places are never closed");
        let machine = self.media_runs.clone().acquire_owned().await.expect("the machine's media places are never closed");
        MediaRun { _token: token, _machine: machine }
    }

    /// The places of the calls of the AI-Router token `binding` (its fingerprint)
    /// in `class`: `limit` of them, AI-Router's count of the token's calls at once
    /// in that class. Every turn of the token shares them, so AI-Router never has
    /// more of its calls than it takes, and none is refused in the middle of a
    /// turn. A limit that changed (the operator changed the AI-Router token's
    /// policy) makes new places; the calls holding the old ones finish on them.
    pub fn router_places(&self, binding: &str, class: LeaseClass, limit: u32) -> Arc<Semaphore> {
        let limit = (limit as usize).max(1);
        let mut places = self.router_places.lock();
        // A handful of the operator's tokens; past a thousand, those no call holds go.
        if places.len() >= 1024 {
            places.retain(|_, (_, held)| Arc::strong_count(held) > 1);
        }
        let entry = places.entry((binding.to_string(), class)).or_insert_with(|| (limit, Arc::new(Semaphore::new(limit))));
        if entry.0 != limit {
            *entry = (limit, Arc::new(Semaphore::new(limit)));
        }
        entry.1.clone()
    }

    /// Takes `turn` among the running turns, unless `[turns] max_running` are
    /// running already, or `per_token` of the turn's token (`LiveTurn::token`:
    /// the short tokens' turns are their token's, whatever end user holds them).
    /// A turn for an end user (`LiveTurn::end_user`) is also refused past
    /// `per_user` of that user's turns of the token. The counts and the taking are
    /// one step under the lock, so turns that start at once never pass a number
    /// together; a turn holds its place until it ends, so a token's turn is refused
    /// at its start, never in its middle.
    pub fn admit(&self, turn: Arc<LiveTurn>, per_token: u32, per_user: u32) -> Result<(), Full> {
        let mut live = self.live.lock();
        let running = || live.values().filter(|turn| turn.ended_at().is_none());
        if running().count() >= self.config.max_running {
            return Err(Full::Machine);
        }
        if running().filter(|running| running.token == turn.token).count() >= per_token as usize {
            return Err(Full::Token);
        }
        if turn.end_user.is_some() && running().filter(|running| running.token == turn.token && running.end_user == turn.end_user).count() >= per_user as usize {
            return Err(Full::User);
        }
        live.insert(turn.id.clone(), turn);
        // Past the limit, the turns that ended longest ago go (a running turn
        // is never dropped: it is counted by `max_running`).
        let ended = live.values().filter(|turn| turn.ended_at().is_some()).count();
        if ended > KEEP_ENDED {
            let mut by_age: Vec<(std::time::Instant, String)> = live.values().filter_map(|turn| turn.ended_at().map(|at| (at, turn.id.clone()))).collect();
            by_age.sort();
            for (_, id) in by_age.into_iter().take(ended - KEEP_ENDED) {
                live.remove(&id);
            }
        }
        Ok(())
    }

    /// The turn `id`, if it is `holder`'s (the token's, or a short token's end
    /// user's) and is still kept.
    pub fn get(&self, id: &str, holder: &str) -> Option<Arc<LiveTurn>> {
        self.live.lock().get(id).filter(|turn| turn.holder == holder).cloned()
    }

    /// How many turns are running.
    pub fn running(&self) -> usize {
        self.live.lock().values().filter(|turn| turn.ended_at().is_none()).count()
    }

    /// The turns that ended a while ago are forgotten. How many went.
    pub fn sweep(&self) -> usize {
        let mut live = self.live.lock();
        let before = live.len();
        live.retain(|_, turn| turn.ended_at().is_none_or(|at| at.elapsed() < RETAIN));
        before - live.len()
    }
}


/// What holds the turn engine to its place: the road the chat's turns took before
/// does not come back, the chat's providers are the contract's, and the engine asks
/// AI-Router for the chat's own services and nothing else.
#[cfg(test)]
mod design_user_tests {
    use super::*;

    /// A design is drawn in the browser of the backend's user the turn is for: the end user the
    /// engine's own caller names (`Caller::of_user`), never the loop's number for the holder.
    #[test]
    fn a_design_is_drawn_for_the_backends_user() {
        let caller = caller::Caller::of_user(1234, &crate::common::settings::Settings::default());
        assert_eq!(design_user(caller.end_user_for(None).unwrap()), Some(1234));
        assert_eq!(design_user(Some("app:someone")), None, "a holder that is no user of the backend draws nothing");
        assert_eq!(design_user(None), None);
    }
}

#[cfg(test)]
mod guards {
    use crate::common::source_scan::{production_lines, rust_sources, rust_sources_all};

    fn production_hits(pattern: &str, allowed: &[&str]) -> Vec<String> {
        let pattern = regex::Regex::new(pattern).unwrap();
        let mut found = Vec::new();
        for (relative, file) in rust_sources() {
            if allowed.contains(&relative.as_str()) {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                let code = line.split("//").next().unwrap_or_default();
                if pattern.is_match(code) {
                    found.push(format!("{relative}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        found
    }

    /// The road the turns took before is gone, and its names with it: the turns
    /// asked of AI-Router, their files and cards, and the column that held
    /// AI-Router's id of a file. (`builtin:files` and `builtin:photos` were the
    /// chat server's own file tools, which are this app's.)
    #[test]
    fn the_old_road_of_the_turns_does_not_come_back() {
        let gone = regex::Regex::new(r"\b(router_turn|router_files|router_cards|router_screen|router_tests|fake_turns|FakeTurns|ROUTER_CARD_KIND|router_card|router_file|set_router_file|for_router_turn|router_model_rows|default_router_model)\b|ai_router_client::turns|builtin:files|builtin:photos|ai_router_client::session_tokens|\bRouterSessions\b|\bSessionTokenRequest\b|\bsession_token_trouble\b").unwrap();
        let mut found = Vec::new();
        for (relative, file) in rust_sources_all() {
            // This test names them.
            if relative == "src/ai_chat/turns/mod.rs" || relative == "src/ai_chat/turns/settings.rs" || relative == "core/src/tool_policy.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in text.lines().enumerate() {
                if gone.is_match(line) {
                    found.push(format!("{relative}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        let schema = include_str!("../../stores/schema/metadata.sql");
        assert!(!schema.contains("router_file"), "the schema");
        assert!(found.is_empty(), "{}", found.join("\n"));
    }

    /// Outside the turn engine, the chat's own code asks AI-Router for its own
    /// services alone (voice input, the call's dialogue, a picture's words), in a user's name
    /// (`router_line`): never a client of the app's own, which names no one.
    #[test]
    fn the_chat_outside_the_engine_asks_ai_router_in_a_users_name() {
        let found = production_hits(r"ai_router_client|router_line\(|\brouter_client\(|\bRouterClient::of\(|\bclients\.ai\b|\bClients::ai_with\b", &["src/ai_chat/voice.rs", "src/ai_chat/dialogue.rs", "src/ai_chat/router_vision.rs", "src/ai_chat/router_user.rs"]);
        let in_chat: Vec<&String> = found.iter().filter(|hit| hit.starts_with("src/ai_chat/") && !hit.starts_with("src/ai_chat/turns/")).collect();
        assert!(in_chat.is_empty(), "{in_chat:?}");
        let made = production_hits(r"\brouter_client_for\(", &[]);
        let outside: Vec<&String> = made.iter().filter(|hit| hit.starts_with("src/ai_chat/") && !hit.starts_with("src/ai_chat/router_user.rs:")).collect();
        assert!(outside.is_empty(), "{outside:?}");
        assert!(made.iter().any(|hit| hit.starts_with("src/ai_chat/router_user.rs:")), "the one place that makes it is found: {made:?}");
    }

    /// The providers this app's policy may name are the contract's.
    #[test]
    fn the_chats_providers_are_the_contracts() {
        let contract: Vec<&str> = ai_host_contract::tool_policy::ToolProvider::ALL.iter().map(|provider| provider.key()).collect();
        let mut ours = crate::common::tool_policy::CHAT_PROVIDERS.to_vec();
        let mut theirs = contract.clone();
        ours.sort_unstable();
        theirs.sort_unstable();
        assert_eq!(ours, theirs);
        for class in crate::common::tool_policy::AppToolClass::ALL {
            assert!(!ai_host_contract::tool_policy::is_provider_name(class.key()), "an app's class is no provider of the engine's: a turn's `builtin` would be refused for it");
        }
    }

    /// The engine is asked in this process alone: nothing in the chat opens a
    /// network client to a chat server, and the engine's own policy has one caller.
    #[test]
    fn the_engine_is_called_through_the_users_line() {
        let direct = production_hits(r"\bEngine::open\(|\brun::start\(|\bturns::run::start\b", &["src/ai_chat/context.rs", "src/ai_chat/turns/engine.rs", "src/ai_chat/turns/run.rs"]);
        assert!(direct.is_empty(), "a turn is started through the user's line (`ChatLine`):\n{direct:?}");
    }
}
