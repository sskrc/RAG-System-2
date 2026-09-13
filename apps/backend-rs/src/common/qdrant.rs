//! Where the vector store is, and the one question the backend asks it
//! outside of search.
//!
//! `ai_chat::rag_search` resolved these three environment variables privately,
//! which was fine while it was the only caller. The reconcile worker needs the
//! same answers, and two copies of "which collection are we using" is exactly
//! the drift `scripts/check-settings-registry.sh` exists to catch — so they
//! live here now and `rag_search` uses them too.

use serde_json::json;
use std::time::Duration;

/// Qdrant is on the same host as the backend in every deployment we ship, so
/// a probe that takes longer than this means it is wedged, not busy.
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

pub fn url() -> String {
    std::env::var("QDRANT_URL")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "http://127.0.0.1:6333".to_string())
}

pub fn collection_name() -> String {
    std::env::var("RAG_COLLECTION_NAME")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "rag_units_v3".to_string())
}

pub fn api_key() -> Option<String> {
    std::env::var("QDRANT_API_KEY")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Does the collection hold any vector for this file?
///
/// Used by the reconcile worker to tell "this file was never indexed" from
/// "this file was indexed before we started recording that we had", which is
/// every file in an existing deployment the first time the worker runs. An
/// approximate count is enough — the question is zero or not-zero — so this
/// asks Qdrant to count rather than to return points.
pub async fn has_vectors_for(client: &reqwest::Client, file_uuid: &str) -> Result<bool, String> {
    let body = json!({
        "filter": { "must": [{ "key": "uuid", "match": { "value": file_uuid } }] },
        "exact": false,
    });
    let mut request = client
        .post(format!(
            "{}/collections/{}/points/count",
            url(),
            collection_name()
        ))
        .json(&body)
        .timeout(PROBE_TIMEOUT);
    if let Some(key) = api_key() {
        request = request.header("api-key", key);
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("Qdrant count request failed: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(format!("Qdrant count failed: HTTP {status}: {body}"));
    }
    let payload: serde_json::Value = response.json().await.map_err(|error| error.to_string())?;
    let count = payload
        .get("result")
        .and_then(|result| result.get("count"))
        .and_then(serde_json::Value::as_u64)
        .ok_or_else(|| "Qdrant count returned an unexpected response".to_string())?;
    Ok(count > 0)
}
