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
const DEFAULT_COLLABORA_INTERNAL_URL: &str = "http://127.0.0.1:28080";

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
}

enum Probe {
    /// GET `{url}/api/version`, report the `version` field (Ollama).
    OllamaVersion,
    /// GET `{url}/api/ai/status` with the internal token (every ai-worker
    /// style service: yomitoku/face/clip/whisper and future additions).
    AiWorkerStatus,
    /// GET `{url}{path}`; any 2xx means operational.
    HttpOk(&'static str),
}

struct ProbeTarget {
    id: String,
    service: String,
    kind: &'static str,
    group: Option<String>,
    url: String,
    probe: Probe,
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
    }
}

async fn run_probe(state: &ApiState, target: ProbeTarget) -> ServiceHealth {
    let path = match target.probe {
        Probe::OllamaVersion => "/api/version",
        Probe::AiWorkerStatus => "/api/ai/status",
        Probe::HttpOk(path) => path,
    };
    let mut request = state
        .ai_client
        .get(format!("{}{}", target.url.trim_end_matches('/'), path))
        .timeout(PROBE_TIMEOUT);
    if matches!(target.probe, Probe::AiWorkerStatus) {
        match state
            .internal_token
            .as_deref()
            .filter(|value| !value.trim().is_empty())
        {
            Some(token) => request = request.header("X-Internal-Token", token),
            None => {
                return unavailable(
                    &target,
                    "disabled",
                    "FS_INTERNAL_API_TOKEN is not configured".to_string(),
                );
            }
        }
    }

    let started = Instant::now();
    let response = request.send().await;
    let latency_ms = started.elapsed().as_millis() as u64;
    match response {
        Ok(resp) if resp.status().is_success() => {
            // Only the JSON status probes have a body worth reading; the
            // plain HTTP checks answer with HTML/XML.
            let payload = match target.probe {
                Probe::HttpOk(_) => None,
                _ => resp.json::<serde_json::Value>().await.ok(),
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
            let busy = match target.probe {
                Probe::AiWorkerStatus => payload
                    .as_ref()
                    .and_then(|payload| payload.get("busy"))
                    .and_then(serde_json::Value::as_bool),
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
                latency_ms: Some(latency_ms),
                error: None,
                version,
                busy,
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

fn env_url(name: &str, default: &str) -> String {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| default.to_string())
}

fn probe_targets(state: &ApiState) -> Vec<ProbeTarget> {
    let mut targets = vec![
        ProbeTarget {
            id: "office".to_string(),
            service: "office".to_string(),
            kind: "infra",
            group: None,
            url: env_url("FS_COLLABORA_INTERNAL_URL", DEFAULT_COLLABORA_INTERNAL_URL),
            probe: Probe::HttpOk("/hosting/discovery"),
        },
        ProbeTarget {
            id: "qdrant".to_string(),
            service: "qdrant".to_string(),
            kind: "infra",
            group: None,
            url: env_url("QDRANT_URL", DEFAULT_QDRANT_URL),
            probe: Probe::HttpOk("/healthz"),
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
            });
        }
    }

    let config = state.config_store.load().ok().flatten();
    let endpoints = crate::common::config::resolve_ai_endpoints(
        config.as_ref().and_then(|cfg| cfg.ai_endpoints.as_deref()),
    );
    for (index, endpoint) in endpoints.iter().enumerate() {
        let duplicated = endpoints
            .iter()
            .filter(|other| other.service == endpoint.service)
            .count()
            > 1;
        let id = if duplicated {
            format!("{}-{}", endpoint.service, index)
        } else {
            endpoint.service.clone()
        };
        let probe = if endpoint.service == "ollama" {
            Probe::OllamaVersion
        } else {
            Probe::AiWorkerStatus
        };
        targets.push(ProbeTarget {
            id,
            service: endpoint.service.clone(),
            kind: "ai",
            group: Some(endpoint.group.clone()),
            url: endpoint.url.clone(),
            probe,
        });
    }
    targets
}

/// GET /api/v1/internal/system/services — health of every backend service.
pub async fn get_service_health(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    let targets = probe_targets(&state);
    let probes = targets
        .into_iter()
        .map(|target| run_probe(&state, target));
    let mut services = vec![ServiceHealth {
        id: "core-api".to_string(),
        service: "core-api".to_string(),
        kind: "core",
        group: None,
        url: None,
        // This handler answering *is* the liveness signal for the core API.
        status: "operational".to_string(),
        available: true,
        latency_ms: None,
        error: None,
        version: Some(env!("CARGO_PKG_VERSION").to_string()),
        busy: None,
    }];
    services.extend(futures::future::join_all(probes).await);
    Json(serde_json::json!({ "services": services }))
}
