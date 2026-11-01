//! Whether each service the app depends on answers, checked in the background
//! (ai-liveness-polling-2026-10-16.md).
//!
//! The answer used to be found inside the request that asked for it.
//! `/system/services`, `/ai/status` and `/system/office-status` each probed
//! the services, so a reply waited for the slowest one, and one unreachable
//! model row's server took the chat's model switcher away
//! (chat-model-switcher-missing-2026-10-16.md). The three sent the same
//! questions to the same servers, each in its own way
//! (ai-liveness-polling-2026-10-18.md).
//!
//! Now one round every [`INTERVAL`] probes every target, all at once, and
//! leaves the results here; the requests read them and never wait on a
//! server. Saving the settings starts a round at once ([`Liveness::wake`]).
//! After a round, the model rows' servers that answered are asked what their
//! models take, now and then (`services::model_answers`).
//! It probes while nobody looks: the chat needs the answer with the dashboard
//! closed, and a round is a handful of requests, mostly to this machine.

use crate::common::config::AiEndpoint;
use crate::services::ai_router::RouterState;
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
    /// Stable within one answer: the service, numbered when it has several
    /// servers.
    pub id: String,
    /// The table's service (`ollama`, `yomitoku`, ...) or `office`,
    /// `qdrant`, `embedding`.
    pub service: String,
    /// `infra` or `ai`.
    pub kind: &'static str,
    /// An AI endpoint's group.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    pub url: String,
    pub state: Reach,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// An AI service running an inference: healthy, just occupied, so a long
    /// transcription does not read as an outage.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub busy: Option<bool>,
    /// An LLM server: the models the table lists on it (one row per model,
    /// one probe per server).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub models: Vec<String>,
    /// An LLM server that says which models it holds in memory (Ollama's
    /// `/api/ps`): those.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resident: Option<Vec<String>>,
    /// An AI service: whether its model is in memory (the status's `loaded`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub loaded: Option<bool>,
    /// When it was last asked (ms since the epoch); none before.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked_at: Option<u64>,
    /// When its state last changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub changed_at: Option<u64>,
    /// An AI service's own status (`ocr`, `face`): the dashboard's model lines.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(type = "unknown"))]
    pub detail: Option<Value>,
    /// A music engine: what it makes (`music-gen`'s `GET /api/ai/music`,
    /// YuE2-Turbo's fixed), what the chat's tools are cut to.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub music: Option<crate::common::ai_service_client::music::MusicCapabilities>,
}

impl ServiceHealth {
    /// A target not asked yet.
    pub(crate) fn new(id: impl Into<String>, service: &str, kind: &'static str, url: String) -> Self {
        Self {
            id: id.into(),
            service: service.to_string(),
            kind,
            group: None,
            url,
            state: Reach::Unknown,
            latency_ms: None,
            error: None,
            version: None,
            busy: None,
            models: Vec::new(),
            resident: None,
            loaded: None,
            checked_at: None,
            changed_at: None,
            detail: None,
            music: None,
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
    wake: tokio::sync::Notify,
    /// What the model rows' servers said of their models.
    pub models: crate::services::model_answers::ModelAnswers,
}

/// The choice among rows (`common::row_choice`) reads the register as it is.
impl crate::common::row_choice::RowLiveness for Liveness {
    fn answers(&self, service: &str, url: &str) -> bool {
        Liveness::answers(self, service, url)
    }
}

impl Liveness {
    pub fn snapshot(&self) -> Arc<Snapshot> {
        self.snapshot.read().clone()
    }

    /// Start the next round now (the settings were saved). A round running
    /// now is not doubled: the next one starts when it ends.
    pub fn wake(&self) {
        self.models.refresh_all();
        self.wake.notify_one();
    }

    /// What the last round found of the server `service` at `url`: a model
    /// row's own server. `Unknown` for one not asked yet.
    pub fn reach_of(&self, service: &str, url: &str) -> Reach {
        let url = url.trim_end_matches('/');
        self.snapshot
            .read()
            .services
            .iter()
            .find(|health| health.service == service && health.url.trim_end_matches('/') == url)
            .map_or(Reach::Unknown, |health| health.state)
    }

    /// Whether the server `service` at `url` may be given work: AI-Router
    /// answers for the engine (`RouterState::allows_engine`: the token may use it
    /// and the router found it up), and the last round did not find the row's own
    /// server down. One not asked yet counts as up, as it does when a row is
    /// picked (`common::row_choice`). What offers a tool or a feature asks this,
    /// so with the router away none of them is shown.
    pub fn answers(&self, service: &str, url: &str) -> bool {
        // The upscaler is the router's own program, not a row: AI-Router's answer is all there is of it.
        if service == crate::services::user_jobs::UPSCALE_ENGINE {
            return self.router().serves(crate::common::ai_services::ServiceKind::Upscale);
        }
        // The same for the separation: what the router's engines say they offer is all there is of it.
        if service == crate::services::user_jobs::SEPARATION_ENGINE {
            return self.router().can_separate();
        }
        self.router().allows_engine(service) && matches!(self.reach_of(service, url), Reach::Up | Reach::Unknown)
    }

    /// What AI-Router answered the last round.
    pub fn router(&self) -> Arc<RouterState> {
        self.router.read().clone()
    }

    /// Take what AI-Router answered. Whether it offers a kind of work it did
    /// not before: the work that was not planned for want of it is looked
    /// for again.
    pub(crate) fn set_router(&self, state: RouterState) -> bool {
        let state = Arc::new(state);
        let before = std::mem::replace(&mut *self.router.write(), state.clone());
        state.offers_more_than(&before)
    }

    /// Whether one of `rows` (AI service rows, or LLM model rows) may be
    /// given work: what offers a feature that runs on an engine of the table
    /// (ai-feature-availability-2026-10-27.md).
    /// No row, or every row down, is the same answer: the feature is not
    /// shown, and the chat is not given its tool.
    pub fn serves<T: crate::common::row_choice::Row>(&self, rows: &[T]) -> bool {
        rows.iter().any(|row| self.answers(row.service(), row.url()))
    }

    /// What the music engine `service` at `url` said it makes, when the last
    /// round found it up.
    pub fn music_capabilities(&self, service: &str, url: &str) -> Option<crate::common::ai_service_client::music::MusicCapabilities> {
        let url = url.trim_end_matches('/');
        self.snapshot
            .read()
            .services
            .iter()
            .find(|health| health.service == service && health.url.trim_end_matches('/') == url && health.state == Reach::Up)
            .and_then(|health| health.music.clone())
    }

    /// The tests' round: the server `service` at `url` was found `state`.
    #[cfg(test)]
    pub fn found(&self, service: &str, url: &str, state: Reach) {
        self.found_music(service, url, state, None);
    }

    /// The same, for a music engine that said it makes `music`.
    #[cfg(test)]
    pub fn found_music(&self, service: &str, url: &str, state: Reach, music: Option<crate::common::ai_service_client::music::MusicCapabilities>) {
        let mut target = Target::new(service, service, "ai", url.to_string(), Probe::AiService(None));
        target.health.state = state;
        target.health.music = music;
        target.health.checked_at = Some(now_ms());
        let mut services = self.snapshot().services.clone();
        services.retain(|health| !(health.service == service && health.url == url));
        services.push(target.health);
        self.publish(services, now_ms());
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
    app.liveness.publish(services, now_ms());
    loop {
        let before = app.liveness.router();
        let (mut services, router) = tokio::join!(round(&app), crate::services::ai_router::ask(&app, &before));
        services.push(router.health());
        take_router(&app, router);
        app.liveness.publish(services, now_ms());
        crate::services::model_answers::refresh(&app).await;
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
    /// An LLM server (`LlmServer::probe`: Ollama's `/api/version`, an
    /// OpenAI-compatible server's `GET /models` with the row's key).
    Llm(crate::common::llm::LlmServer),
    /// An AI service's `/api/ai/status`, with its row's key.
    AiService(Option<String>),
    /// A `music-gen` engine: its status, then what it makes
    /// (`/api/ai/music`); one that does not say speaks no protocol it can be
    /// given work in.
    Music(Option<String>),
    /// A YuE2-Turbo server's `/internal/load`, with its row's key.
    Turbo(Option<String>),
    /// Collabora's discovery, through the office client (it may be told to
    /// accept the office server's certificate).
    Office,
    /// The vector store's `/healthz`, with its key.
    Qdrant,
    /// The embedding server's `/health`.
    Embedding,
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

/// Collabora, Qdrant, the embedding server when it runs as a service, and one
/// target per (service, url) of the endpoint table.
fn targets(app: &AppContext) -> Vec<Target> {
    let mut targets = vec![
        Target::new("office", "office", "infra", crate::common::deployment::collabora_internal_url(), Probe::Office),
        Target::new("qdrant", "qdrant", "infra", app.qdrant.url().to_string(), Probe::Qdrant),
    ];
    if let Some(url) = crate::common::native_binaries::llama_embedding_server_url() {
        let url = url.trim().trim_end_matches('/').to_string();
        if !url.is_empty() {
            targets.push(Target::new("embedding", "embedding", "infra", url, Probe::Embedding));
        }
    }

    // One probe per server: the table lists an LLM server once per model.
    let mut servers: Vec<(AiEndpoint, Vec<String>)> = Vec::new();
    for endpoint in &app.settings.current().ai_endpoints {
        let url = endpoint.url.trim_end_matches('/');
        let index = match servers.iter().position(|(seen, _)| seen.service == endpoint.service && seen.url.trim_end_matches('/') == url) {
            Some(index) => index,
            None => {
                servers.push((endpoint.clone(), Vec::new()));
                servers.len() - 1
            }
        };
        let (server, models) = &mut servers[index];
        if let Some(model) = endpoint.model.as_deref().filter(|model| !model.trim().is_empty()) {
            models.push(model.to_string());
        }
        if server.api_key.is_none() {
            server.api_key = endpoint.api_key.clone();
        }
    }
    let http = crate::common::llm::LlmHttp::of(&app.clients);
    for (index, (endpoint, models)) in servers.iter().enumerate() {
        let shared = servers.iter().filter(|(other, _)| other.service == endpoint.service).count() > 1;
        let id = if shared { format!("{}-{index}", endpoint.service) } else { endpoint.service.clone() };
        let probe = match crate::common::llm::LlmServer::for_endpoint(endpoint, &http) {
            Some(server) => Probe::Llm(server),
            None => match crate::common::ai_services::family_of(&endpoint.service) {
                Some(crate::common::ai_services::Family::MusicGen) => Probe::Music(endpoint.api_key_to_send()),
                Some(crate::common::ai_services::Family::Yue2Turbo) => Probe::Turbo(endpoint.api_key_to_send()),
                // An embedding server's `/health` (the one of the setup's own server too).
                Some(crate::common::ai_services::Family::Embedding) => Probe::Embedding,
                _ => Probe::AiService(endpoint.api_key_to_send()),
            },
        };
        let mut target = Target::new(id, &endpoint.service, "ai", endpoint.url.clone(), probe);
        target.health.group = Some(endpoint.group.clone());
        target.health.models = models.clone();
        targets.push(target);
    }
    targets
}

async fn probe(app: &AppContext, target: Target) -> ServiceHealth {
    let Target { mut health, probe } = target;
    health.checked_at = Some(now_ms());
    let started = Instant::now();
    let (state, error) = match probe {
        Probe::Llm(server) => {
            use crate::common::llm::ServerState;
            let probe = server.probe(PROBE_TIMEOUT).await;
            health.latency_ms = Some(probe.latency_ms);
            match probe.state {
                ServerState::Up { version, resident, .. } => {
                    health.version = version;
                    health.resident = resident;
                    (Reach::Up, None)
                }
                ServerState::Refused { status, message } if message.is_empty() => (Reach::Down, Some(format!("HTTP {status}"))),
                ServerState::Refused { status, message } => (Reach::Down, Some(format!("HTTP {status}: {message}"))),
                ServerState::Down(error) => (Reach::Down, Some(error)),
            }
        }
        Probe::Music(api_key) => {
            use crate::common::ai_service_client::AiService;
            let service = AiService::new(app.clients.ai.clone(), &health.url, api_key.as_deref());
            let (state, error) = ai_service_state(&mut health, service.probe(PROBE_TIMEOUT).await);
            if state != Reach::Up {
                (state, error)
            } else {
                match service.music_capabilities(PROBE_TIMEOUT).await {
                    Ok(music) => {
                        health.music = Some(music);
                        (Reach::Up, None)
                    }
                    Err(error) => (Reach::Down, Some(format!("it does not say what it makes: {error}"))),
                }
            }
        }
        Probe::Turbo(api_key) => {
            use crate::common::ai_service_client::{music::MusicCapabilities, yue2_turbo::Yue2Turbo};
            match Yue2Turbo::new(app.clients.ai.clone(), &health.url, api_key.as_deref()).load(PROBE_TIMEOUT).await {
                Ok(load) if load.ready => {
                    health.busy = Some(load.active_requests + load.queue_depth > 0);
                    health.loaded = Some(true);
                    health.music = Some(MusicCapabilities::yue2_turbo());
                    (Reach::Up, None)
                }
                Ok(_) => (Reach::Down, Some("not ready (loading its model)".to_string())),
                Err(error) => (Reach::Down, Some(error)),
            }
        }
        Probe::AiService(api_key) => {
            use crate::common::ai_service_client::AiService;
            let probe = AiService::new(app.clients.ai.clone(), &health.url, api_key.as_deref()).probe(PROBE_TIMEOUT).await;
            ai_service_state(&mut health, probe)
        }
        // The plain HTTP checks are given no key (SD-45), and only
        // their status is read: they answer with HTML/XML.
        Probe::Office => {
            let url = format!("{}/hosting/discovery", health.url.trim_end_matches('/'));
            status_of(app.clients.office.get(url).timeout(PROBE_TIMEOUT)).await
        }
        Probe::Qdrant => status_of(app.qdrant.health_request(PROBE_TIMEOUT)).await,
        Probe::Embedding => {
            let url = format!("{}/health", health.url.trim_end_matches('/'));
            status_of(app.clients.support.get(url).timeout(PROBE_TIMEOUT)).await
        }
    };
    health.latency_ms = health.latency_ms.or(Some(started.elapsed().as_millis() as u64));
    health.state = state;
    health.error = error;
    health
}

/// What an AI service's status probe says of it: up when it answered,
/// whatever it said, its status the detail.
fn ai_service_state(health: &mut ServiceHealth, probe: crate::common::ai_service_client::StatusProbe) -> (Reach, Option<String>) {
    use crate::common::ai_service_client::ProbeOutcome;
    health.latency_ms = Some(probe.latency_ms);
    match probe.outcome {
        ProbeOutcome::Answered(payload) => {
            health.busy = payload.get("busy").and_then(Value::as_bool);
            health.loaded = payload.get("loaded").and_then(Value::as_bool);
            health.detail = Some(payload);
            (Reach::Up, None)
        }
        // It answered: it is up, whatever it said.
        ProbeOutcome::Unreadable(_) => (Reach::Up, None),
        ProbeOutcome::Refused(status, _) => (Reach::Down, Some(format!("HTTP {status}"))),
        ProbeOutcome::Down(error) => (Reach::Down, Some(error)),
    }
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
    use crate::common::http::{endless_server, AI_STATUS_MAX_BYTES};

    fn health(id: &str, state: Reach) -> ServiceHealth {
        let mut target = Target::new(id, id, "ai", format!("http://{id}"), Probe::AiService(None));
        target.health.state = state;
        target.health.checked_at = (state != Reach::Unknown).then_some(1);
        target.health
    }

    /// A target keeps the time its state changed while the state stays, and
    /// a row is found by its server with or without the trailing `/`.
    #[test]
    fn a_state_keeps_the_time_it_changed() {
        let liveness = Liveness::default();
        liveness.publish(vec![health("a", Reach::Unknown)], 10);
        assert_eq!(liveness.snapshot().checked_at, None, "nothing was asked");
        assert_eq!(liveness.reach_of("a", "http://a/"), Reach::Unknown);
        liveness.publish(vec![health("a", Reach::Up)], 20);
        liveness.publish(vec![health("a", Reach::Up)], 30);
        let snapshot = liveness.snapshot();
        assert_eq!(snapshot.checked_at, Some(30));
        assert_eq!(snapshot.services[0].changed_at, Some(20));
        liveness.publish(vec![health("a", Reach::Down)], 40);
        assert_eq!(liveness.snapshot().services[0].changed_at, Some(40));
        assert_eq!(liveness.reach_of("a", "http://a/"), Reach::Down);
        assert_eq!(liveness.reach_of("a", "http://b"), Reach::Unknown);
    }

    /// A feature is served while one of its rows is up or not asked yet;
    /// none, or all down or without the token, serve nothing.
    #[test]
    fn rows_serve_while_one_is_not_down() {
        let liveness = Liveness::default();
        let row = |id: &str| AiEndpoint::new(id, &format!("http://{id}"), "gpu1");
        liveness.publish(vec![health("a", Reach::Down), health("b", Reach::Disabled), health("c", Reach::Up)], 10);
        assert!(!liveness.serves::<AiEndpoint>(&[]));
        assert!(!liveness.serves(&[row("a"), row("b")]));
        assert!(liveness.serves(&[row("a"), row("c")]));
        assert!(liveness.serves(&[row("d")]), "a row not asked yet counts as up");
    }

    /// One round asks every target and fills the register: an AI service
    /// that answers is up with its status as the detail, one that does not
    /// is down, and a server listed by several model rows is asked once. The
    /// woken loop runs the next round without waiting out the interval.
    #[tokio::test]
    async fn a_round_fills_the_register_and_waking_starts_the_next() {
        let up = axum::Router::new().fallback(|| async { axum::Json(serde_json::json!({"status": "ok", "busy": true, "ocr": {"status": "ready"}})) });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, up).await.unwrap() });
        let state = crate::api::test_support::test_state();
        state
            .settings
            .save(&crate::common::settings::SettingsLayer {
                ai_endpoints: Some(crate::common::config::parse_ai_endpoints(
                    &serde_json::json!([
                        {"service": "yomitoku", "url": format!("http://{address}"), "group": "gpu1"},
                        {"service": "face", "url": "http://127.0.0.1:9", "group": "gpu1"},
                        {"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "a"},
                        {"service": "ollama", "url": "http://127.0.0.1:9/", "group": "gpu1", "model": "b"},
                    ])
                    .to_string(),
                )),
                ..Default::default()
            })
            .unwrap();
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
        let ocr = find("yomitoku");
        assert_eq!(ocr.state, Reach::Up);
        assert_eq!(ocr.busy, Some(true));
        assert_eq!(ocr.detail.as_ref().unwrap()["ocr"]["status"], "ready");
        assert_eq!(find("face").state, Reach::Down);
        let ollama: Vec<_> = first.services.iter().filter(|health| health.service == "ollama").collect();
        assert_eq!(ollama.len(), 1);
        assert_eq!(ollama[0].models, vec!["a", "b"]);
        assert_eq!(app.liveness.reach_of("ollama", "http://127.0.0.1:9"), Reach::Down);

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

    /// SE-60: a probe reads the answer up to the status limit.
    #[tokio::test]
    async fn an_endless_probe_reply_is_cut_at_the_limit() {
        let state = crate::api::test_support::test_state();
        let server = endless_server::serve().await;
        let target = Target::new(
            "ollama",
            "ollama",
            "ai",
            server.url.clone(),
            Probe::Llm(
                crate::common::llm::LlmServer::for_endpoint(
                    &AiEndpoint::new("ollama", &server.url, "gpu1"),
                    &crate::common::llm::LlmHttp::of(&state.clients),
                )
                .unwrap(),
            ),
        );
        let health = endless_server::within(probe(&state, target)).await;
        assert_eq!(health.state, Reach::Up);
        assert_eq!(health.version, None);
        server.assert_read_at_most(AI_STATUS_MAX_BYTES);
    }
}
