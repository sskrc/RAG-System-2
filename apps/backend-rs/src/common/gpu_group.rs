//! Emptying a GPU group before something else uses it.
//!
//! Endpoints that share a group share a device, and the rule since the stage
//! batching work is that two of them are never resident at once: the batch
//! scheduler evicts the whole group before and after each stage. The AI
//! chat's media tools follow the same rule when they borrow whisper in the
//! middle of a turn (chat-media-input-2026-09-25.md 1-D).

use serde_json::{json, Value};
use std::collections::HashSet;
use std::time::Duration;

use crate::common::config::AiEndpoint;

/// Models currently resident in Ollama (via /api/ps).
pub async fn loaded_ollama_models(client: &reqwest::Client, base_url: &str) -> Vec<String> {
    match client
        .get(format!("{}/api/ps", base_url.trim_end_matches('/')))
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        Ok(response) => crate::common::http::read_status_json(response)
            .await
            .and_then(|payload| {
                payload
                    .get("models")
                    .and_then(Value::as_array)
                    .map(|models| {
                        models
                            .iter()
                            .filter_map(|model| model.get("name").and_then(Value::as_str))
                            .map(str::to_string)
                            .collect()
                    })
            })
            .unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

/// Ask Ollama to unload the model right away (empty chat with keep_alive 0)
/// so the next stage gets the VRAM instead of waiting for Ollama's timer.
pub async fn unload_ollama_model(client: &reqwest::Client, base_url: &str, model: &str) {
    let body = json!({
        "model": model,
        "messages": [],
        "keep_alive": 0,
        "stream": false,
    });
    let _ = client
        .post(format!("{}/api/chat", base_url.trim_end_matches('/')))
        .json(&body)
        .timeout(Duration::from_secs(60))
        .send()
        .await;
}

/// Unload EVERY model resident in Ollama (the AI-chat model included) and
/// wait until /api/ps reports none, so the next stage never overlaps another
/// model in VRAM. Bounded so a wedged Ollama cannot stall the caller.
pub async fn unload_all_ollama_models(client: &reqwest::Client, base_url: &str) {
    for _ in 0..30 {
        let loaded = loaded_ollama_models(client, base_url).await;
        if loaded.is_empty() {
            return;
        }
        for model in &loaded {
            unload_ollama_model(client, base_url, model).await;
        }
        tokio::time::sleep(Duration::from_millis(1000)).await;
    }
    tracing::warn!("Ollama still reports resident models after the unload requests; continuing");
}

/// Ask one service endpoint (whisper, yomitoku, ...) to drop its model.
pub async fn unload_service(client: &reqwest::Client, token: &Option<String>, url: &str) {
    let mut request = client
        .post(format!("{}/api/ai/unload", url.trim_end_matches('/')))
        .timeout(Duration::from_secs(120));
    if let Some(token) = token {
        request = request.header("X-Internal-Token", token);
    }
    let _ = request.send().await;
}

/// Evict whatever is resident on every endpoint of `group` (Ollama models
/// via keep_alive 0, service processes via their unload API), except the
/// services named in `keep` -- the one the caller is about to use.
pub async fn unload_group_endpoints(
    http: &reqwest::Client,
    token: &Option<String>,
    endpoints: &[AiEndpoint],
    group: &str,
    keep: &[&str],
) {
    // One row per model means the same Ollama url appears several times;
    // evicting it once is enough.
    let mut seen_urls: HashSet<String> = HashSet::new();
    for endpoint in endpoints {
        if endpoint.group != group || keep.contains(&endpoint.service.as_str()) {
            continue;
        }
        if !seen_urls.insert(format!("{}|{}", endpoint.service, endpoint.url)) {
            continue;
        }
        if endpoint.service == "openai" {
            // Nothing to evict: a hosted API holds no local VRAM, and a
            // llama-server keeps its model for its lifetime (unloading via
            // router mode is a later step). Never send it the ai-worker
            // unload call either.
            continue;
        }
        if endpoint.service == "ollama" {
            unload_all_ollama_models(http, &endpoint.url).await;
        } else {
            unload_service(http, token, &endpoint.url).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::http::{endless_server, AI_STATUS_MAX_BYTES};

    /// SE-60: `/api/ps` is read up to the status limit.
    #[tokio::test]
    async fn an_endless_ollama_ps_reply_is_cut_at_the_limit() {
        let server = endless_server::serve().await;
        let client = reqwest::Client::new();
        let models = endless_server::within(loaded_ollama_models(&client, &server.url)).await;
        assert!(models.is_empty());
        server.assert_read_at_most(AI_STATUS_MAX_BYTES);
    }
}
