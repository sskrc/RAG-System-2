//! Registry-driven backend service health.
//!
//! One endpoint that probes every backend service the app depends on. The
//! monitored set is derived from the canonical AI endpoint registry
//! (`common::config::resolve_ai_endpoints`) plus the fixed infrastructure
//! services, so a service added to the registry (or to the admin-configured
//! `ai_endpoints` spec) is monitored without touching this file or the
//! dashboard.

use crate::api::ApiState;
use axum::{extract::State, response::IntoResponse, Json};
use serde::Serialize;
use std::sync::Arc;
use std::time::{Duration, Instant};

const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const DEFAULT_QDRANT_URL: &str = "http://127.0.0.1:6333";

#[derive(Serialize, Clone)]
pub struct ServiceHealth {
    /// Stable identifier, unique within one response.
    pub id: String,
    /// Registry service name (`ollama`, `yomitoku`, ...) or infra name.
    pub service: String,
    /// "core" | "infra" | "ai"
    pub kind: &'static str,
    /// Resource group for AI endpoints (admin-defined label).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// "operational" | "down" | "http_<code>" | "disabled"
    pub status: String,
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// True while an ai-worker style service is occupied by an inference.
    /// It is healthy, just busy — the distinction the dashboard needs so a
    /// long transcription does not read as an outage.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub busy: Option<bool>,
    /// LLM endpoints: the models the table lists on this url (one row per
    /// model in the table, one probe per url here).
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    pub models: Vec<String>,
}

enum Probe {
    /// GET `{url}/api/version`, report the `version` field (Ollama).
    OllamaVersion,
    /// GET `{url}/api/ai/status` with the internal token (every ai-worker
    /// style service: yomitoku/face/clip/whisper and future additions).
    AiWorkerStatus,
    /// GET `{url}{path}`; any 2xx means operational.
    HttpOk(&'static str),
    /// GET `{url}/models` with the row's bearer key (OpenAI-compatible
    /// servers: llama-server or a hosted API). Sent through the dedicated
    /// client so the internal token never leaves the machine.
    OpenAiModels,
}

struct ProbeTarget {
    id: String,
    service: String,
    kind: &'static str,
    group: Option<String>,
    url: String,
    probe: Probe,
    /// Only ever set for `openai` rows.
    api_key: Option<String>,
    models: Vec<String>,
}

fn unavailable(target: &ProbeTarget, status: &str, error: String) -> ServiceHealth {
    ServiceHealth {
        id: target.id.clone(),
        service: target.service.clone(),
        kind: target.kind,
        group: target.group.clone(),
        url: Some(target.url.clone()),
        status: status.to_string(),
        available: false,
        latency_ms: None,
        error: Some(error),
        version: None,
        busy: None,
        models: target.models.clone(),
    }
}

async fn run_probe(state: &ApiState, target: ProbeTarget) -> ServiceHealth {
    match target.probe {
        Probe::AiWorkerStatus => return probe_ai_service(state, target).await,
        Probe::OllamaVersion => return probe_ollama(state, target).await,
        _ => {}
    }
    let path = match target.probe {
        Probe::HttpOk(path) => path,
        Probe::OpenAiModels | Probe::AiWorkerStatus | Probe::OllamaVersion => "/models",
    };
    let probe_url = format!("{}{}", target.url.trim_end_matches('/'), path);
    let request = match target.probe {
        Probe::OpenAiModels => {
            // No token: an OpenAI-compatible server may be a third party.
            let mut builder = state.clients.external
                .get(probe_url)
                .timeout(PROBE_TIMEOUT);
            if let Some(key) = target.api_key.as_deref().map(str::trim) {
                if !key.is_empty() {
                    builder = builder.bearer_auth(key);
                }
            }
            builder
        }
        // The plain HTTP checks (Collabora, Qdrant, the embedding server) are
        // not given the AI token (SD-45).
        Probe::HttpOk(_) => state.clients.support.get(probe_url).timeout(PROBE_TIMEOUT),
        _ => state.clients.ai.get(probe_url).timeout(PROBE_TIMEOUT),
    };

    let started = Instant::now();
    let response = request.send().await;
    let latency_ms = started.elapsed().as_millis() as u64;
    match response {
        Ok(resp) if resp.status().is_success() => {
            // Only the JSON status probes have a body worth reading; the
            // plain HTTP checks answer with HTML/XML.
            let payload = match target.probe {
                Probe::HttpOk(_) => None,
                _ => crate::common::http::read_status_json(resp).await,
            };
            let version = match target.probe {
                Probe::OllamaVersion => payload
                    .as_ref()
                    .and_then(|payload| payload.get("version"))
                    .and_then(serde_json::Value::as_str)
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty()),
                _ => None,
            };
            let busy = None;
            ServiceHealth {
                id: target.id,
                service: target.service,
                kind: target.kind,
                group: target.group,
                url: Some(target.url),
                status: "operational".to_string(),
                available: true,
                latency_ms: Some(latency_ms),
                error: None,
                version,
                busy,
                models: target.models,
            }
        }
        Ok(resp) => ServiceHealth {
            latency_ms: Some(latency_ms),
            ..unavailable(
                &target,
                &format!("http_{}", resp.status().as_u16()),
                format!("HTTP {}", resp.status()),
            )
        },
        Err(err) => ServiceHealth {
            latency_ms: Some(latency_ms),
            ..unavailable(&target, "down", err.to_string())
        },
    }
}

/// An AI service's status (yomitoku/face/clip/whisper), through the AI
/// services' client, which carries the token.
async fn probe_ai_service(state: &ApiState, target: ProbeTarget) -> ServiceHealth {
    use crate::common::ai_service_client::{AiService, ProbeOutcome};
    // Without the token the service refuses.
    if state.ai_internal_token.as_deref().is_none_or(|value| value.trim().is_empty()) {
        return unavailable(&target, "disabled", "FS_AI_INTERNAL_API_TOKEN is not configured".to_string());
    }
    let probe = AiService::new(state.clients.ai.clone(), &target.url).probe(PROBE_TIMEOUT).await;
    let latency_ms = Some(probe.latency_ms);
    match probe.outcome {
        ProbeOutcome::Answered(_) | ProbeOutcome::Unreadable(_) => {
            let busy = match &probe.outcome {
                ProbeOutcome::Answered(payload) => payload.get("busy").and_then(serde_json::Value::as_bool),
                _ => None,
            };
            ServiceHealth {
                id: target.id,
                service: target.service,
                kind: target.kind,
                group: target.group,
                url: Some(target.url),
                status: "operational".to_string(),
                available: true,
                latency_ms,
                error: None,
                version: None,
                busy,
                models: target.models,
            }
        }
        ProbeOutcome::Refused(status, _) => {
            ServiceHealth { latency_ms, ..unavailable(&target, &format!("http_{}", status.as_u16()), format!("HTTP {status}")) }
        }
        ProbeOutcome::Down(error) => ServiceHealth { latency_ms, ..unavailable(&target, "down", error) },
    }
}

/// An Ollama's `/api/version`, through `common::ollama`.
async fn probe_ollama(state: &ApiState, target: ProbeTarget) -> ServiceHealth {
    use crate::common::http::ProbeOutcome;
    let probe = crate::common::ollama::Ollama::new(state.clients.ai.clone(), &target.url).probe(PROBE_TIMEOUT).await;
    let latency_ms = Some(probe.latency_ms);
    match probe.outcome {
        ProbeOutcome::Answered(_) | ProbeOutcome::Unreadable(_) => {
            let version = match &probe.outcome {
                ProbeOutcome::Answered(payload) => payload
                    .get("version")
                    .and_then(serde_json::Value::as_str)
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty()),
                _ => None,
            };
            ServiceHealth {
                id: target.id,
                service: target.service,
                kind: target.kind,
                group: target.group,
                url: Some(target.url),
                status: "operational".to_string(),
                available: true,
                latency_ms,
                error: None,
                version,
                busy: None,
                models: target.models,
            }
        }
        ProbeOutcome::Refused(status, _) => {
            ServiceHealth { latency_ms, ..unavailable(&target, &format!("http_{}", status.as_u16()), format!("HTTP {status}")) }
        }
        ProbeOutcome::Down(error) => ServiceHealth { latency_ms, ..unavailable(&target, "down", error) },
    }
}

use crate::common::env::env_url;

fn probe_targets(state: &ApiState) -> Vec<ProbeTarget> {
    let mut targets = vec![
        ProbeTarget {
            id: "office".to_string(),
            service: "office".to_string(),
            kind: "infra",
            group: None,
            url: crate::common::deployment::collabora_internal_url(),
            probe: Probe::HttpOk("/hosting/discovery"),
            api_key: None,
            models: Vec::new(),
        },
        ProbeTarget {
            id: "qdrant".to_string(),
            service: "qdrant".to_string(),
            kind: "infra",
            group: None,
            url: env_url("QDRANT_URL", DEFAULT_QDRANT_URL),
            probe: Probe::HttpOk("/healthz"),
            api_key: None,
            models: Vec::new(),
        },
    ];
    // llama.cpp embedding server, present only when deployed as a service.
    if let Some(url) = crate::common::native_binaries::llama_embedding_server_url() {
        let url = url.trim().trim_end_matches('/').to_string();
        if !url.is_empty() {
            targets.push(ProbeTarget {
                id: "embedding".to_string(),
                service: "embedding".to_string(),
                kind: "infra",
                group: None,
                url,
                probe: Probe::HttpOk("/health"),
                api_key: None,
                models: Vec::new(),
            });
        }
    }

    // One probe per (service, url): the table lists LLM endpoints once per
    // model, and probing the same server three times tells nothing new.
    let app = state.settings.current();
    let endpoints = app.ai_endpoints.clone();
    let mut merged: Vec<crate::common::config::AiEndpoint> = Vec::new();
    let mut models_by_index: Vec<Vec<String>> = Vec::new();
    for endpoint in &endpoints {
        let key = (
            endpoint.service.clone(),
            endpoint.url.trim_end_matches('/').to_string(),
        );
        let position = merged.iter().position(|seen| {
            (seen.service.clone(), seen.url.trim_end_matches('/').to_string()) == key
        });
        let index = match position {
            Some(index) => index,
            None => {
                merged.push(endpoint.clone());
                models_by_index.push(Vec::new());
                merged.len() - 1
            }
        };
        if let Some(model) = endpoint.model.as_deref().filter(|m| !m.trim().is_empty()) {
            models_by_index[index].push(model.to_string());
        }
        if merged[index].api_key.is_none() {
            merged[index].api_key = endpoint.api_key.clone();
        }
    }
    for (index, endpoint) in merged.iter().enumerate() {
        let duplicated = merged
            .iter()
            .filter(|other| other.service == endpoint.service)
            .count()
            > 1;
        let id = if duplicated {
            format!("{}-{}", endpoint.service, index)
        } else {
            endpoint.service.clone()
        };
        let probe = match endpoint.service.as_str() {
            "ollama" => Probe::OllamaVersion,
            "openai" => Probe::OpenAiModels,
            _ => Probe::AiWorkerStatus,
        };
        targets.push(ProbeTarget {
            id,
            service: endpoint.service.clone(),
            kind: "ai",
            group: Some(endpoint.group.clone()),
            url: endpoint.url.clone(),
            probe,
            api_key: endpoint.bearer_token(),
            models: models_by_index[index].clone(),
        });
    }
    targets
}

/// Cached probe results, plus the lock that makes a refresh single-flight.
/// The results do not depend on the caller, so one global entry serves every
/// dashboard tab: without this, N tabs polling every 15 s sent N x
/// (service count) real HTTP probes per interval.
///
/// A background prober would let the endpoint return without ever waiting, but
/// it would also probe while nobody is looking; this keeps probing demand-driven.
///
/// One is in the API's state.
#[derive(Default)]
pub struct HealthCache {
    ready: parking_lot::Mutex<Option<(Instant, Vec<ServiceHealth>)>>,
    probing: tokio::sync::Mutex<()>,
}

impl HealthCache {
    fn fresh(&self) -> Option<Vec<ServiceHealth>> {
        self.ready
            .lock()
            .as_ref()
            .filter(|(probed_at, _)| probed_at.elapsed() < HEALTH_CACHE_TTL)
            .map(|(_, services)| services.clone())
    }
}

/// Below the dashboard's 15 s refresh, so a single tab still sees fresh data
/// while extra tabs (and extra windows) collapse onto one probe round.
const HEALTH_CACHE_TTL: Duration = Duration::from_secs(10);

/// GET /api/fs/system/services — health of every backend service.
pub async fn get_service_health(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    let cache = &state.service_health;
    if let Some(services) = cache.fresh() {
        return Json(serde_json::json!({ "services": services }));
    }

    let _probing = cache.probing.lock().await;
    // Another request may have refreshed while we waited for the lock.
    if let Some(services) = cache.fresh() {
        return Json(serde_json::json!({ "services": services }));
    }

    let services = probe_all(&state).await;
    *cache.ready.lock() = Some((Instant::now(), services.clone()));
    Json(serde_json::json!({ "services": services }))
}

async fn probe_all(state: &ApiState) -> Vec<ServiceHealth> {
    let targets = probe_targets(state);
    let probes = targets.into_iter().map(|target| run_probe(state, target));
    let mut services = vec![ServiceHealth {
        id: "core-api".to_string(),
        service: "core-api".to_string(),
        kind: "core",
        group: None,
        url: None,
        // Reaching this code at all *is* the core API's liveness signal.
        status: "operational".to_string(),
        available: true,
        latency_ms: None,
        error: None,
        version: Some(env!("CARGO_PKG_VERSION").to_string()),
        busy: None,
        models: Vec::new(),
    }];
    services.extend(futures::future::join_all(probes).await);
    services
}

#[cfg(test)]
mod se60_tests {
    use super::*;
    use crate::common::http::{endless_server, AI_STATUS_MAX_BYTES};

    /// SE-60: a probe reads the answer up to the status limit.
    #[tokio::test]
    async fn an_endless_probe_reply_is_cut_at_the_limit() {
        let state = crate::api::test_support::test_state();
        let server = endless_server::serve().await;
        let target = ProbeTarget {
            id: "ollama".to_string(),
            service: "ollama".to_string(),
            kind: "llm",
            group: None,
            url: server.url.clone(),
            probe: Probe::OllamaVersion,
            api_key: None,
            models: Vec::new(),
        };
        let health = endless_server::within(run_probe(&state, target)).await;
        assert!(health.available);
        assert_eq!(health.version, None);
        server.assert_read_at_most(AI_STATUS_MAX_BYTES);
    }
}
