//! `GET /config/ai-backends`: what the settings screen needs to draw the AI
//! backends besides the saved settings (chat-features-2026-10-22.md W1).
//!
//! Each row's state as the background rounds and the benchmark left it,
//! where each purpose goes now, and which settings the environment pins.
//! What each service's row takes is static and generated into the web app
//! (`AI_SERVICE_TRAITS`), not sent here. Nothing is probed here
//! (ai-liveness-polling-2026-10-16.md).

use crate::api::ApiState;
use crate::benchmarks::{row_item_key, StartupBenchmarkItem};
use crate::common::ai_backends::{self, AiAssignments, Purpose};
use crate::common::config::{row_reach, AiEndpoint, RowReach};
use crate::common::llm::ModelFacts;
use crate::common::thinking::{ThinkingSupport, ThinkingWire};
use crate::common::settings::{Setting, SettingsLayer};
use crate::services::ai_router::AiRouterStatus;
use crate::services::assignments::{self, AssignableModel};
use crate::services::liveness::{Reach, Snapshot};
use axum::{extract::State, Json};
use serde::Serialize;
use std::sync::Arc;

/// The answer of `GET /config/ai-backends`.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AiBackendsReport {
    /// Each row of the endpoint table, in its order.
    pub rows: Vec<AiBackendRow>,
    /// Where each purpose goes now, the defaults applied: ids of `models`.
    pub purposes: Vec<PurposeRows>,
    /// What a purpose can be assigned: AI-Router's LLM rows and bundles, as the
    /// token may use them and as the router last said (ai-router-2026-11-01.md
    /// C5a). Empty until the router has answered, or when it cannot be reached
    /// (`router`): the screen shows what is saved.
    pub models: Vec<AssignableModel>,
    /// The settings the environment sets: what the screen saves for them is
    /// replaced by the environment's value at the next start.
    pub pinned: Vec<PinnedSetting>,
    /// AI-Router, and what its token can use: the AI the app offers is what
    /// this says (ai-router-2026-11-01.md C1).
    pub router: AiRouterStatus,
}

/// One row of the endpoint table as it is now.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
// Every `Option` here is left out when it is none.
#[cfg_attr(test, ts(optional_fields))]
pub struct AiBackendRow {
    pub id: String,
    pub service: String,
    /// Where its server is, as its URL tells: a hosted API bills each call
    /// and is sent less (SR-25).
    pub reach: RowReach,
    /// What the last background round found of its server.
    pub liveness: Reach,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub busy: Option<bool>,
    /// Whether its model is in memory, where the server says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub loaded: Option<bool>,
    /// Whether the dashboard measures it when the admin has not said (the
    /// row's `benchmark`).
    pub benchmark_default: bool,
    /// What the row's server said of its model, as the liveness round last
    /// asked it (an LLM row; none before it was asked): the screen shows it
    /// beside the fields left to the server.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto: Option<AutoAnswers>,
    /// What the dashboard's benchmark last found of the row: a figure, why
    /// there is none (`reason`, `error`), or whether a run is billed. None
    /// before the first round, and for a service the benchmark has no item for.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub benchmark: Option<StartupBenchmarkItem>,
}

/// What a server said of a row's model (`services::model_answers`).
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct AutoAnswers {
    /// Whether the model takes images; none when the server does not say.
    pub images: Option<bool>,
    pub context_length: Option<u64>,
    /// How the model thinks; `unsupported` when the server says nothing of it.
    pub thinking: ThinkingSupport,
    /// The way the server is told, when it shows which.
    pub thinking_wire: Option<ThinkingWire>,
}

impl From<ModelFacts> for AutoAnswers {
    fn from(facts: ModelFacts) -> Self {
        Self {
            images: facts.images,
            context_length: facts.context_length,
            thinking: facts.thinking.support.unwrap_or(ThinkingSupport::Unsupported),
            thinking_wire: facts.thinking.wire,
        }
    }
}

/// The models a use goes to now (ids of the router's `models`, a row's or a
/// bundle's), and whether that is the admin's choice.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PurposeRows {
    pub purpose: Purpose,
    pub models: Vec<String>,
    /// The admin assigned it; otherwise the models are its default.
    pub assigned: bool,
}

/// A setting the environment sets, and the variable it comes from.
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PinnedSetting {
    pub key: String,
    pub env: String,
}

/// GET /api/fs/config/ai-backends (admin only, by the route's layer).
pub async fn get_ai_backends(State(state): State<Arc<ApiState>>) -> Json<AiBackendsReport> {
    let settings = state.settings.current();
    let liveness = state.liveness.snapshot();
    let models = settings.llm_models();
    let answers = |row: &AiEndpoint| {
        let model = models.iter().find(|model| row.id.as_deref() == Some(model.id.as_str()))?;
        state.liveness.models.of(model)
    };
    let benchmarks = state.chat.startup_benchmarks.snapshot().unwrap_or_default().items;
    let router_state = state.liveness.router();
    let mut router = router_state.status();
    router.embedding = router.configured.then(|| crate::services::index_router::status_line(&state));
    let assignable = router_state.capabilities().map(assignments::models).unwrap_or_default();
    Json(report(&settings.ai_endpoints, &settings.ai_assignments, assignable, &liveness, &answers, &benchmarks, &state.settings.environment().explicit, router))
}

#[allow(clippy::too_many_arguments)]
fn report(
    rows: &[AiEndpoint],
    saved: &AiAssignments,
    models: Vec<AssignableModel>,
    liveness: &Snapshot,
    answers: &dyn Fn(&AiEndpoint) -> Option<ModelFacts>,
    benchmarks: &[StartupBenchmarkItem],
    explicit: &SettingsLayer,
    router: AiRouterStatus,
) -> AiBackendsReport {
    AiBackendsReport {
        router,
        rows: rows
            .iter()
            .enumerate()
            .map(|(index, row)| {
                let item = row_item_key(row, index).and_then(|key| benchmarks.iter().find(|item| item.key == key));
                row_state(row, liveness, answers(row), item.cloned())
            })
            .collect(),
        purposes: Purpose::ALL
            .iter()
            .map(|purpose| PurposeRows {
                purpose: *purpose,
                models: assignments::effective(*purpose, saved, &models),
                assigned: assigned(saved, *purpose),
            })
            .collect(),
        models,
        pinned: explicit
            .keys()
            .into_iter()
            .filter_map(Setting::named)
            .map(|setting| PinnedSetting { key: setting.key.to_string(), env: setting.env.to_string() })
            .collect(),
    }
}

fn assigned(saved: &AiAssignments, purpose: Purpose) -> bool {
    saved.assigned(purpose).is_some()
}

/// The row's server as the last round found it: an LLM server once for all
/// its rows, a model of it loaded when the server lists it in memory.
fn row_state(row: &AiEndpoint, liveness: &Snapshot, answers: Option<ModelFacts>, benchmark: Option<StartupBenchmarkItem>) -> AiBackendRow {
    let url = row.url.trim_end_matches('/');
    let health = liveness
        .services
        .iter()
        .find(|health| health.service == row.service && health.url.trim_end_matches('/') == url);
    let loaded = health.and_then(|health| match (&health.resident, row.model.as_deref()) {
        (Some(resident), Some(model)) => {
            let normalize = |name: &str| name.trim().trim_end_matches(":latest").to_string();
            Some(resident.iter().any(|name| normalize(name) == normalize(model)))
        }
        _ => health.loaded,
    });
    AiBackendRow {
        id: row.id.clone().unwrap_or_default(),
        service: row.service.clone(),
        reach: row_reach(&row.url),
        liveness: health.map_or(Reach::Unknown, |health| health.state),
        latency_ms: health.and_then(|health| health.latency_ms),
        error: health.and_then(|health| health.error.clone()),
        busy: health.and_then(|health| health.busy),
        loaded,
        benchmark_default: ai_backends::benchmark_by_default(row),
        auto: answers.map(AutoAnswers::from),
        benchmark,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::config::parse_ai_endpoints;
    use crate::services::liveness::ServiceHealth;

    fn health(service: &str, url: &str, state: Reach) -> ServiceHealth {
        ServiceHealth {
            id: service.into(),
            service: service.into(),
            kind: "ai",
            group: None,
            url: url.into(),
            state,
            latency_ms: Some(3),
            error: None,
            version: None,
            busy: None,
            models: Vec::new(),
            resident: None,
            loaded: None,
            checked_at: Some(1),
            changed_at: None,
            detail: None,
            music: None,
        }
    }

    /// Every service the benchmark measures finds its item: the AI worker's
    /// services and Whisper by what they do, a heavy service's row by its id.
    #[test]
    fn each_measured_service_finds_its_benchmark_item() {
        let rows = parse_ai_endpoints(
            &serde_json::json!([
                {"service": "yomitoku", "url": "http://127.0.0.1:8601", "group": "gpu1", "id": "y"},
                {"service": "face", "url": "http://127.0.0.1:8602", "group": "gpu2", "id": "f"},
                {"service": "clip", "url": "http://127.0.0.1:8603", "group": "gpu2", "id": "p"},
                {"service": "kokoro", "url": "http://127.0.0.1:8605", "group": "gpu1", "id": "k"},
                {"service": "image-gen", "url": "http://192.168.5.4:9001/image-gen", "group": "remote1", "id": "i"},
            ])
            .to_string(),
        );
        let item = |key: &str| StartupBenchmarkItem {
            key: key.into(),
            label: None,
            enabled: true,
            status: "operational".into(),
            binary: None,
            backend: None,
            duration_ms: None,
            metric_label: None,
            metric_value: Some(1.0),
            detail: None,
            error: None,
            reason: None,
            billed: None,
        };
        let benchmarks = ["yomitoku", "face_detection", "photo_embedding", "kokoro:k", "image-gen:i"].map(item);
        let liveness = Snapshot { checked_at: None, services: vec![] };
        let report = report(&rows, &AiAssignments::default(), Vec::new(), &liveness, &|_| None, &benchmarks, &SettingsLayer::default(), crate::services::ai_router::RouterState::unconfigured("").status());
        let found: Vec<Option<String>> = report.rows.iter().map(|row| row.benchmark.as_ref().map(|item| item.key.clone())).collect();
        assert_eq!(found, benchmarks.iter().map(|item| Some(item.key.clone())).collect::<Vec<_>>());
    }

    /// Each row says where it is, whether its server answered, whether its
    /// model is in memory and whether it is measured; each use says where it
    /// goes; the environment's settings are named with their variables.
    #[test]
    fn the_report_says_each_rows_state_and_where_each_use_goes() {
        let rows = parse_ai_endpoints(
            &serde_json::json!([
                {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "gpu1", "model": "gemma4:e4b", "id": "a"},
                {"service": "ollama", "url": "http://127.0.0.1:11434/", "group": "gpu1", "model": "qwen3", "id": "b"},
                {"service": "anthropic", "url": "https://api.anthropic.com", "group": "cloud", "model": "c", "id": "c"},
                {"service": "whisper", "url": "http://127.0.0.1:8604", "group": "gpu1"},
            ])
            .to_string(),
        );
        let mut ollama = health("ollama", "http://127.0.0.1:11434", Reach::Up);
        ollama.resident = Some(vec!["gemma4:e4b".into()]);
        let mut whisper = health("whisper", "http://127.0.0.1:8604", Reach::Down);
        whisper.error = Some("connection refused".into());
        whisper.loaded = Some(false);
        let liveness = Snapshot { checked_at: Some(1), services: vec![ollama, whisper] };
        let explicit = SettingsLayer { ai_endpoints: Some(rows.clone()), ..Default::default() };
        let gemma = rows[0].id.clone();
        let answers = |row: &AiEndpoint| {
            (row.id == gemma).then(|| ModelFacts { images: Some(true), context_length: Some(32768), ..Default::default() })
        };
        let item = |key: &str, status: &str, value: Option<f64>| StartupBenchmarkItem {
            key: key.into(),
            label: None,
            enabled: true,
            status: status.into(),
            binary: None,
            backend: None,
            duration_ms: None,
            metric_label: None,
            metric_value: value,
            detail: None,
            error: None,
            reason: None,
            billed: None,
        };
        let benchmarks = [item("llm:a", "completed", Some(41.8)), item("whisper", "completed", Some(18.5))];
        // The uses are assigned the router's models, not the table's rows.
        let capabilities = {
            let mut value = crate::ai_chat::fake_turns::capabilities();
            value["rows"] = serde_json::json!([
                {"id": "gemma", "service": "ollama", "kind": "llm", "state": "up", "external": false, "model": "gemma4:e4b", "images": true},
                {"id": "qwen", "service": "ollama", "kind": "llm", "state": "up", "external": false, "model": "qwen3"},
            ]);
            value["bundles"] = serde_json::json!([{"name": "qwens", "label": "Qwens", "state": "up", "rows": 2, "up": 2}]);
            serde_json::from_value::<ai_router_client::Capabilities>(value).unwrap()
        };
        let assignments = AiAssignments { chat: Some("qwens".into()), ..Default::default() };
        let report = report(&rows, &assignments, assignments::models(&capabilities), &liveness, &answers, &benchmarks, &explicit, crate::services::ai_router::RouterState::unconfigured("").status());

        let states: Vec<(Reach, Option<bool>, bool)> = report.rows.iter().map(|row| (row.liveness, row.loaded, row.benchmark_default)).collect();
        assert_eq!(
            states,
            [(Reach::Up, Some(true), true), (Reach::Up, Some(false), true), (Reach::Unknown, None, false), (Reach::Down, Some(false), true)]
        );
        assert_eq!(report.rows[2].reach, RowReach::HostedApi);
        // A row has the benchmark item of its own key: an LLM row by id, whisper by service.
        let measured: Vec<Option<f64>> = report.rows.iter().map(|row| row.benchmark.as_ref().and_then(|item| item.metric_value)).collect();
        assert_eq!(measured, [Some(41.8), None, None, Some(18.5)]);
        let auto = report.rows[0].auto.as_ref().expect("the round's answer");
        assert_eq!((auto.images, auto.context_length, auto.thinking), (Some(true), Some(32768), ThinkingSupport::Unsupported));
        assert!(report.rows[1].auto.is_none(), "not asked yet");
        assert_eq!(report.rows[3].error.as_deref(), Some("connection refused"));
        let chat = report.purposes.iter().find(|row| row.purpose == Purpose::Chat).unwrap();
        assert_eq!((chat.models.clone(), chat.assigned), (vec!["qwens".to_string()], true), "a bundle of the router's");
        let caption = report.purposes.iter().find(|row| row.purpose == Purpose::Caption).unwrap();
        assert_eq!((caption.models.clone(), caption.assigned), (vec!["gemma".to_string()], false), "the default: the first row off the hosted APIs that can caption");
        assert_eq!(report.models.iter().map(|model| model.id.as_str()).collect::<Vec<_>>(), ["gemma", "qwen", "qwens"]);
        assert_eq!(report.pinned.len(), 1);
        assert_eq!((report.pinned[0].key.as_str(), report.pinned[0].env.as_str()), ("ai_endpoints", "AI_ENDPOINTS"));
    }
}
