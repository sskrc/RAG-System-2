//! Emptying a GPU group before something else uses it.
//!
//! Endpoints that share a group share a device, and the rule since the stage
//! batching work is that two of them are never resident at once: the batch
//! scheduler evicts the whole group before and after each stage. The AI
//! chat's media tools follow the same rule when they borrow whisper in the
//! middle of a turn (chat-media-input-2026-09-25.md 1-D).

use std::collections::HashSet;
use std::time::Duration;

use crate::common::config::AiEndpoint;
use crate::common::llm::{LlmHttp, LlmServer};

/// Ask one service endpoint (whisper, yomitoku, ...) to drop its model.
/// `client` is the AI client (`Clients::ai`), which carries the AI token.
pub async fn unload_service(client: &reqwest::Client, url: &str) {
    let _ = crate::common::ai_service_client::AiService::new(client.clone(), url).unload(Duration::from_secs(120)).await;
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
            None => unload_service(&http.ai, &endpoint.url).await,
        }
    }
}
