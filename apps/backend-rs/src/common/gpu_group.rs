//! Emptying a GPU group before something else uses it.
//!
//! Endpoints that share a group share a device, and the rule since the stage
//! batching work is that two of them are never resident at once: the batch
//! scheduler evicts the whole group before and after each stage. The AI
//! chat's media tools follow the same rule when they borrow whisper in the
//! middle of a turn (chat-media-input-2026-09-25.md 1-D).

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use crate::common::arbiter::models::{Evictor, ModelKey};
use crate::common::config::AiEndpoint;
use crate::common::llm::{LlmHttp, LlmServer};

/// Ask one service endpoint (whisper, yomitoku, ...) to drop its model,
/// through the AI client (`Clients::ai`) with the row's key. A service that
/// cannot let its model go (YuE2-Turbo keeps its weights resident and has
/// no such API) is not asked: its group is its own (`Settings::validate`).
pub async fn unload_service(client: &reqwest::Client, row: &AiEndpoint) {
    if !crate::common::ai_backends::traits(&row.service).is_none_or(|traits| traits.can_unload) {
        return;
    }
    let _ = crate::common::ai_service_client::AiService::for_row(client.clone(), row).unload(Duration::from_secs(120)).await;
}

/// Evict whatever is resident on every endpoint of `group` (an LLM server
/// lets go of its models, `LlmServer::release`; a service process drops its
/// own through its unload API), except the services named in `keep` -- the
/// one the caller is about to use.
pub async fn unload_group_endpoints(
    http: &LlmHttp,
    endpoints: &[AiEndpoint],
    group: &str,
    keep: &[&str],
) {
    // One row per model means the same server appears several times;
    // evicting it once is enough.
    let mut seen_urls: HashSet<String> = HashSet::new();
    for endpoint in endpoints {
        if endpoint.group != group || keep.contains(&endpoint.service.as_str()) {
            continue;
        }
        if !seen_urls.insert(format!("{}|{}", endpoint.service, endpoint.url)) {
            continue;
        }
        match LlmServer::for_endpoint(endpoint, http) {
            Some(server) => server.release().await,
            None => unload_service(&http.ai, endpoint).await,
        }
    }
}

/// Unload one model of the arbiter's table from the endpoints of its group
/// (ai-router-2026-11-01.md section 3): an LLM server lets go of that model
/// (Ollama, `keep_alive: 0`, the others of its server stay); a service
/// process drops its own through its unload API.
pub async fn evict_model(http: &LlmHttp, endpoints: &[AiEndpoint], key: &ModelKey) {
    let mut seen: HashSet<String> = HashSet::new();
    for endpoint in endpoints.iter().filter(|endpoint| endpoint.group == key.group && endpoint.service == key.service) {
        match LlmServer::for_endpoint(endpoint, http) {
            Some(server) => {
                if endpoint.model.as_deref() == Some(key.model.as_str()) && seen.insert(endpoint.url.clone()) {
                    server.release_model(&key.model).await;
                }
            }
            None => {
                if seen.insert(endpoint.url.clone()) {
                    unload_service(&http.ai, endpoint).await;
                }
            }
        }
    }
}

/// The arbiter's [`Evictor`], over the endpoint table as it is now (read
/// again for every eviction, so a row edited since is followed).
pub struct EndpointEvictor {
    http: LlmHttp,
    endpoints: Box<dyn Fn() -> Vec<AiEndpoint> + Send + Sync>,
}

impl EndpointEvictor {
    pub fn new(http: LlmHttp, endpoints: impl Fn() -> Vec<AiEndpoint> + Send + Sync + 'static) -> Arc<Self> {
        Arc::new(Self { http, endpoints: Box::new(endpoints) })
    }
}

#[async_trait::async_trait]
impl Evictor for EndpointEvictor {
    async fn evict(&self, key: &ModelKey) {
        evict_model(&self.http, &(self.endpoints)(), key).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::arbiter::models::Evictor;
    use axum::extract::State;
    use axum::routing::{get, post};
    use axum::{Json, Router};
    use parking_lot::Mutex;
    use serde_json::{json, Value};

    /// What the servers were asked, and the models the Ollama one holds.
    #[derive(Default)]
    struct Servers {
        loaded: Mutex<Vec<String>>,
        unloads: Mutex<Vec<String>>,
    }

    async fn serve(servers: Arc<Servers>) -> String {
        async fn ps(State(servers): State<Arc<Servers>>) -> Json<Value> {
            let models: Vec<Value> = servers.loaded.lock().iter().map(|name| json!({ "name": name })).collect();
            Json(json!({ "models": models }))
        }
        async fn chat(State(servers): State<Arc<Servers>>, Json(body): Json<Value>) -> Json<Value> {
            let model = body["model"].as_str().unwrap_or_default().to_string();
            servers.loaded.lock().retain(|name| name.trim_end_matches(":latest") != model.trim_end_matches(":latest"));
            servers.unloads.lock().push(format!("ollama:{model}"));
            Json(json!({}))
        }
        async fn unload(State(servers): State<Arc<Servers>>) -> Json<Value> {
            servers.unloads.lock().push("service".to_string());
            Json(json!({ "status": "ok" }))
        }
        let app = Router::new()
            .route("/api/ps", get(ps))
            .route("/api/chat", post(chat))
            .route("/api/ai/unload", post(unload))
            .with_state(servers);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        url
    }

    fn row(service: &str, url: &str, group: &str, model: Option<&str>) -> AiEndpoint {
        AiEndpoint { model: model.map(str::to_string), ..AiEndpoint::new(service, url, group) }
    }

    fn http() -> LlmHttp {
        let client = reqwest::Client::new();
        LlmHttp { ai: client.clone(), external: client }
    }

    /// An Ollama row gives up the one model of the key and keeps the others
    /// of its server; a service row unloads itself; rows of another group
    /// or another service are left alone.
    #[tokio::test]
    async fn the_evictor_unloads_the_model_of_the_key_and_no_other() {
        let servers = Arc::new(Servers::default());
        *servers.loaded.lock() = vec!["gemma4:latest".to_string(), "qwen:latest".to_string()];
        let url = serve(servers.clone()).await;
        let rows = vec![
            row("ollama", &url, "gpu1", Some("gemma4")),
            row("ollama", &url, "gpu1", Some("qwen")),
            row("ollama", &url, "gpu2", Some("gemma4")),
            row("whisper", &url, "gpu1", None),
        ];
        let evictor = EndpointEvictor::new(http(), move || rows.clone());

        evictor.evict(&ModelKey::new("gpu1", "ollama", "gemma4")).await;
        assert_eq!(*servers.unloads.lock(), ["ollama:gemma4"], "the one model, once");
        assert_eq!(*servers.loaded.lock(), ["qwen:latest"], "the other model of the server stays");

        evictor.evict(&ModelKey::new("gpu1", "whisper", "")).await;
        assert_eq!(*servers.unloads.lock(), ["ollama:gemma4", "service"]);

        evictor.evict(&ModelKey::new("gpu3", "ollama", "gemma4")).await;
        assert_eq!(servers.unloads.lock().len(), 2, "a group with no such row asks nothing");
    }
}
