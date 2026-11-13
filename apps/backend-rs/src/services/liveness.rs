//! Whether each service the app depends on answers, checked in the background
//! (ai-liveness-polling-2026-10-16.md).
//!
//! One round every [`INTERVAL`] probes every target, all at once, and leaves
//! the results here; the requests read them and never wait on a server.
//! Saving the settings starts a round at once ([`Liveness::wake`]). The
//! targets are Collabora, the vector store and AI-Router (what it answers is
//! what the app offers of the AI: `services::ai_router`). The AI's own
//! servers are AI-Router's to ask, not this app's
//! (ai-removed-from-rag-system-2026-11-01.md).

use crate::services::ai_router::RouterState;
use crate::services::chat_server::ChatServerState;
use crate::services::context::AppContext;
use parking_lot::RwLock;
use serde::Serialize;
use serde_json::Value;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Between rounds: the dashboard reads every 15 s too.
pub const INTERVAL: Duration = Duration::from_secs(15);
/// What one probe waits, well inside the interval.
pub(crate) const PROBE_TIMEOUT: Duration = Duration::from_secs(2);

/// What the last round found of a target.
#[derive(Serialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(test, derive(ts_rs::TS))]
pub enum Reach {
    /// Not asked yet: the first round after a start, or a row just added.
    Unknown,
    Up,
    Down,
    /// Not set up to be asked (an AI service without the token).
    Disabled,
}

/// One target as the last round found it.
#[derive(Serialize, Clone, Debug)]
#[cfg_attr(test, derive(ts_rs::TS))]
// Every `Option` here is left out when it is none.
#[cfg_attr(test, ts(optional_fields))]
pub struct ServiceHealth {
    /// Stable within one answer.
    pub id: String,
    /// `office`, `qdrant`, `ai-router` or `ai-chat`.
    pub service: String,
    /// `infra` or `ai`.
    pub kind: &'static str,
    pub url: String,
    pub state: Reach,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// When it was last asked (ms since the epoch); none before.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<u64>,
    /// When its state last changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed_at: Option<u64>,
    /// What the target said of itself: AI-Router's status.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(type = "unknown"))]
    pub detail: Option<Value>,
}

impl ServiceHealth {
    /// A target not asked yet.
    pub(crate) fn new(id: impl Into<String>, service: &str, kind: &'static str, url: String) -> Self {
        Self {
            id: id.into(),
            service: service.to_string(),
            kind,
            url,
            state: Reach::Unknown,
            latency_ms: None,
            error: None,
            version: None,
            checked_at: None,
            changed_at: None,
            detail: None,
        }
    }
}

/// The results of the last round.
#[derive(Debug, Default, Clone, Serialize)]
pub struct Snapshot {
    /// When the round finished (ms since the epoch); none before the first.
    pub checked_at: Option<u64>,
    pub services: Vec<ServiceHealth>,
}

/// The register. One is in [`AppContext`]; [`run`] fills it.
#[derive(Default)]
pub struct Liveness {
    snapshot: RwLock<Arc<Snapshot>>,
    /// What AI-Router answered the last round: what the app offers of the AI
    /// is read from it (`services::ai_router`).
    router: RwLock<Arc<RouterState>>,
    /// What the chat server answered the last round: the chat's models, and
    /// whether there is a chat at all (`services::chat_server`).
    chat_server: RwLock<Arc<ChatServerState>>,
    wake: tokio::sync::Notify,
    /// The servers a test says are down, by (engine, url): the loop's tests
    /// that run on rows of their own (`loop_tests`) need one found down.
    #[cfg(test)]
    found_down: RwLock<Vec<(String, String)>>,
}

impl Liveness {
    pub fn snapshot(&self) -> Arc<Snapshot> {
        self.snapshot.read().clone()
    }

    /// Start the next round now (the settings were saved). A round running
    /// now is not doubled: the next one starts when it ends.
    pub fn wake(&self) {
        self.wake.notify_one();
    }

    /// Whether what a feature runs on, the engine `service`, may be given
    /// work: AI-Router answers for it (`RouterState::allows_engine`: the token
    /// may use it and the router found it up). What offers a tool or a feature
    /// asks this, so with the router away none of them is shown.
    pub fn answers(&self, service: &str, url: &str) -> bool {
        #[cfg(test)]
        if self.found_down.read().iter().any(|(down, at)| down == service && at.trim_end_matches('/') == url.trim_end_matches('/')) {
            return false;
        }
        #[cfg(not(test))]
        let _ = url;
        // The upscaler is the router's own program, not a row: AI-Router's answer is all there is of it,
        // and it answers while it lists a model (it lists none where the program is not installed).
        if service == crate::services::user_jobs::UPSCALE_ENGINE {
            return self.router().can_upscale();
        }
        // The same for the separation: what the router's engines say they offer is all there is of it.
        if service == crate::services::user_jobs::SEPARATION_ENGINE {
            return self.router().can_separate();
        }
        self.router().allows_engine(service)
    }

    /// The tests' round: the server `service` at `url` was found `state`.
    #[cfg(test)]
    pub fn found(&self, service: &str, url: &str, state: Reach) {
        let mut down = self.found_down.write();
        down.retain(|(seen, at)| !(seen == service && at == url));
        if state == Reach::Down {
            down.push((service.to_string(), url.to_string()));
        }
    }

    /// What AI-Router answered the last round.
    pub fn router(&self) -> Arc<RouterState> {
        self.router.read().clone()
    }

    /// What the chat server answered the last round.
    pub fn chat_server(&self) -> Arc<ChatServerState> {
        self.chat_server.read().clone()
    }

    /// Take what the chat server answered.
    pub(crate) fn set_chat_server(&self, state: ChatServerState) {
        *self.chat_server.write() = Arc::new(state);
    }

    /// Take what AI-Router answered. Whether it offers a kind of work it did
    /// not before: the work that was not planned for want of it is looked
    /// for again.
    pub(crate) fn set_router(&self, state: RouterState) -> bool {
        let state = Arc::new(state);
        let before = std::mem::replace(&mut *self.router.write(), state.clone());
        state.offers_more_than(&before)
    }

    /// Take a round's results. A target whose state did not change keeps
    /// the time it changed.
    fn publish(&self, mut services: Vec<ServiceHealth>, now: u64) {
        let previous = self.snapshot();
        for health in &mut services {
            let before = previous.services.iter().find(|old| old.id == health.id && old.url == health.url);
            health.changed_at = match before {
                Some(old) if old.state == health.state => old.changed_at,
                _ if health.state == Reach::Unknown => None,
                _ => Some(now),
            };
        }
        let checked_at = services.iter().any(|health| health.checked_at.is_some()).then_some(now);
        *self.snapshot.write() = Arc::new(Snapshot { checked_at: checked_at.or(previous.checked_at), services });
    }
}

/// Probe every target every [`INTERVAL`], or at once when woken. Rounds do
/// not overlap: the next starts after this one ends.
pub async fn run(app: Arc<AppContext>) {
    // What there is to ask, before anything answered.
    let starting = RouterState::starting(&app);
    let mut services: Vec<ServiceHealth> = targets(&app).into_iter().map(|target| target.health).collect();
    services.push(starting.health());
    take_router(&app, starting);
    let chat_starting = ChatServerState::starting(&app);
    services.push(chat_starting.health());
    app.liveness.set_chat_server(chat_starting);
    app.liveness.publish(services, now_ms());
    loop {
        let before = app.liveness.router();
        let chat_before = app.liveness.chat_server();
        let (mut services, router, chat_server) =
            tokio::join!(round(&app), crate::services::ai_router::ask(&app, &before), crate::services::chat_server::ask(&app, &chat_before));
        services.push(router.health());
        take_router(&app, router);
        services.push(chat_server.health());
        app.liveness.set_chat_server(chat_server);
        app.liveness.publish(services, now_ms());
        tokio::select! {
            _ = tokio::time::sleep(INTERVAL) => {}
            _ = app.liveness.wake.notified() => {}
        }
    }
}

/// Take what AI-Router answered: into the register, and the kinds the token may use
/// into the settings' view (`SettingsStore::in_effect`). A kind it may now use
/// a row of that it could not: the files indexed without it
/// (`rag_index_state.unserved`) and the photos are looked at again.
fn take_router(app: &AppContext, state: RouterState) {
    // A text model of the embedding with no profile is read on the default's scale: said when it appears.
    let model_of = |router: &RouterState| router.capabilities().and_then(crate::services::index_router::EmbeddingRow::of).and_then(|row| row.model);
    if let Some(model) = model_of(&state).filter(|model| Some(model) != model_of(&app.liveness.router()).as_ref()) {
        crate::common::embedding_profile::warn_if_text_model_unprofiled(&model);
    }
    // The picture embedding's model: kept while the router is away. Another model
    // than the vectors of the photos were made with asks for them again.
    let clip_model = state.clip_model();
    if let Some(model) = &clip_model {
        crate::common::embedding_profile::warn_if_image_model_unprofiled(model);
    }
    let clip_changed = clip_model.is_some_and(|model| app.settings.set_clip_model(model));
    if clip_changed {
        app.catch_ups.photos.request();
        app.catch_ups.photo_search_index.request();
    }
    let offered = state.offered();
    if app.liveness.set_router(state) {
        app.catch_ups.rag.request();
        app.catch_ups.photos.request();
    }
    app.settings.set_offered(offered);
}

async fn round(app: &AppContext) -> Vec<ServiceHealth> {
    futures::future::join_all(targets(app).into_iter().map(|target| probe(app, target))).await
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |elapsed| elapsed.as_millis() as u64)
}

enum Probe {
    /// Collabora's discovery, through the office client (it may be told to
    /// accept the office server's certificate).
    Office,
    /// The vector store's `/healthz`, with its key.
    Qdrant,
}

struct Target {
    health: ServiceHealth,
    probe: Probe,
}

impl Target {
    fn new(id: impl Into<String>, service: &str, kind: &'static str, url: String, probe: Probe) -> Self {
        Self {
            health: ServiceHealth::new(id, service, kind, url),
            probe,
        }
    }
}

/// Collabora and the vector store.
fn targets(app: &AppContext) -> Vec<Target> {
    vec![
        Target::new("office", "office", "infra", crate::common::deployment::collabora_internal_url(), Probe::Office),
        Target::new("qdrant", "qdrant", "infra", app.qdrant.url().to_string(), Probe::Qdrant),
    ]
}

async fn probe(app: &AppContext, target: Target) -> ServiceHealth {
    let Target { mut health, probe } = target;
    health.checked_at = Some(now_ms());
    let started = Instant::now();
    let (state, error) = match probe {
        // The plain HTTP checks are given no key (SD-45), and only
        // their status is read: they answer with HTML/XML.
        Probe::Office => {
            let url = format!("{}/hosting/discovery", health.url.trim_end_matches('/'));
            status_of(app.clients.office.get(url).timeout(PROBE_TIMEOUT)).await
        }
        Probe::Qdrant => status_of(app.qdrant.health_request(PROBE_TIMEOUT)).await,
    };
    health.latency_ms = health.latency_ms.or(Some(started.elapsed().as_millis() as u64));
    health.state = state;
    health.error = error;
    health
}

/// Up on a 2xx.
async fn status_of(request: reqwest::RequestBuilder) -> (Reach, Option<String>) {
    match request.send().await {
        Ok(response) if response.status().is_success() => (Reach::Up, None),
        Ok(response) => (Reach::Down, Some(format!("HTTP {}", response.status()))),
        Err(error) => (Reach::Down, Some(error.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn health(id: &str, state: Reach) -> ServiceHealth {
        let mut health = ServiceHealth::new(id, id, "infra", format!("http://{id}"));
        health.state = state;
        health.checked_at = (state != Reach::Unknown).then_some(1);
        health
    }

    /// A target keeps the time its state changed while the state stays.
    #[test]
    fn a_state_keeps_the_time_it_changed() {
        let liveness = Liveness::default();
        liveness.publish(vec![health("a", Reach::Unknown)], 10);
        assert_eq!(liveness.snapshot().checked_at, None, "nothing was asked");
        liveness.publish(vec![health("a", Reach::Up)], 20);
        liveness.publish(vec![health("a", Reach::Up)], 30);
        let snapshot = liveness.snapshot();
        assert_eq!(snapshot.checked_at, Some(30));
        assert_eq!(snapshot.services[0].changed_at, Some(20));
        liveness.publish(vec![health("a", Reach::Down)], 40);
        assert_eq!(liveness.snapshot().services[0].changed_at, Some(40));
    }

    /// One round asks every target and fills the register: Collabora and the
    /// vector store that do not answer are down, and AI-Router has its line.
    /// The woken loop runs the next round without waiting out the interval.
    #[tokio::test]
    async fn a_round_fills_the_register_and_waking_starts_the_next() {
        let state = crate::api::test_support::test_state();
        let app: Arc<AppContext> = Arc::new((**state).clone());
        tokio::spawn(run(app.clone()));
        let first = loop {
            let snapshot = app.liveness.snapshot();
            if snapshot.checked_at.is_some() {
                break snapshot;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        };
        let find = |service: &str| first.services.iter().find(|health| health.service == service).unwrap().clone();
        assert_eq!(find("qdrant").kind, "infra");
        assert_eq!(find("ai-router").kind, "ai");
        assert!(first.services.iter().all(|health| health.service != "ollama"), "an AI server is AI-Router's to ask");

        tokio::time::sleep(Duration::from_millis(5)).await;
        app.liveness.wake();
        let woken = tokio::time::timeout(Duration::from_secs(5), async {
            while app.liveness.snapshot().checked_at == first.checked_at {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        assert!(woken.is_ok(), "waking did not start a round before the interval");
    }
}
