//! The image/text embedding model, seen from the backend.
//!
//! The vectors themselves are produced by the `clip` AI worker. This module
//! is the one place that knows which model is configured, how to reach the
//! worker to encode a *text* query into the same space, and how long an
//! encoded query is worth keeping.

use crate::common::env::env_string;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

/// A text encode is one short HTTP round trip to a local service. Anything
/// slower than this means the worker is loading a model or wedged, and a
/// search must not sit on it.
const ENCODE_TIMEOUT: Duration = Duration::from_secs(20);

/// The longest vector taken from the AI worker (an image, a face, a text).
/// The models in use have 512 to 1024 dimensions; a reply with more than this
/// is not an embedding (SD-28).
pub const MAX_EMBEDDING_DIM: usize = 4096;

/// The model id every photo vector in the collection was produced with.
///
/// Read from the environment rather than the config store because the AI
/// worker reads the same variable from its own environment and the two must
/// agree; an AI-only node never sees the backend's config store at all.
pub fn model_id() -> String {
    env_string("PHOTO_IMAGE_EMBEDDING_MODEL", "google/siglip2-base-patch16-256")
}

/// Where the `clip` worker is, from the endpoint table with the env default.
pub fn clip_service_url(state: &Arc<crate::api::ApiState>) -> Option<String> {
    let spec = state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|config| config.ai_endpoints);
    crate::common::config::resolve_ai_endpoints(spec.as_deref())
        .into_iter()
        .find(|endpoint| endpoint.service == "clip")
        .map(|endpoint| endpoint.url)
}

#[derive(Debug, Deserialize)]
struct EncodeTextResponse {
    #[serde(default)]
    model: Option<String>,
    #[serde(default)]
    vectors: Vec<Option<Vec<f32>>>,
}

/// Encode text into the image embedding space.
///
/// Returns the model the worker actually used alongside the vectors, so a
/// caller can refuse to search a collection that was built with a different
/// one instead of silently comparing incomparable numbers.
pub async fn encode_texts(
    state: &Arc<crate::api::ApiState>,
    texts: &[String],
) -> Result<(String, Vec<Option<Vec<f32>>>), String> {
    if texts.is_empty() {
        return Ok((model_id(), Vec::new()));
    }
    let base_url = clip_service_url(state).ok_or_else(|| "clip service is not configured".to_string())?;
    let url = format!(
        "{}/api/ai/photo/encode-text",
        base_url.trim_end_matches('/')
    );
    let mut request = state
        .ai_client
        .post(url)
        .json(&serde_json::json!({ "texts": texts }))
        .timeout(ENCODE_TIMEOUT);
    if let Some(token) = crate::common::http::ai_internal_api_token_from_env() {
        request = request.header("X-Internal-Token", token);
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("text encode request failed: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        let body = crate::common::http::read_error_body(response).await;
        return Err(format!(
            "text encode failed: HTTP {status}: {}",
            body.chars().take(300).collect::<String>()
        ));
    }
    // Read up to a limit: the worker may be one that was taken over (SD-28).
    let body = crate::common::http::read_text_capped(response, crate::common::http::AI_RESPONSE_MAX_BYTES)
        .await
        .map_err(|error| format!("text encode returned an unreadable body: {error}"))?;
    let payload: EncodeTextResponse = serde_json::from_str(&body)
        .map_err(|error| format!("text encode returned an unreadable body: {error}"))?;
    if payload.vectors.len() != texts.len() {
        return Err(format!(
            "text encode returned {} vectors for {} texts",
            payload.vectors.len(),
            texts.len()
        ));
    }
    if payload.vectors.iter().flatten().any(|vector| vector.len() > MAX_EMBEDDING_DIM) {
        return Err("text encode returned a vector longer than any embedding".to_string());
    }
    Ok((payload.model.unwrap_or_else(model_id), payload.vectors))
}

/// Encode one query, or fail. A thin wrapper so callers do not unwrap a
/// one-element vector by hand.
///
/// Answered from [`QueryVectorCache`] when the same text was encoded for the
/// same model recently: a search is re-run from scratch for every page (that
/// is what keeps paging stateless), so scrolling to page three would
/// otherwise ask the worker for the same vector three times.
pub async fn encode_query(
    state: &Arc<crate::api::ApiState>,
    text: &str,
) -> Result<(String, Vec<f32>), String> {
    let key = (model_id(), text.trim().to_string());
    if let Some(hit) = query_cache().lock().get(&key) {
        return Ok(hit);
    }
    let (model, mut vectors) = encode_texts(state, &[text.to_string()]).await?;
    match vectors.pop().flatten() {
        Some(vector) if !vector.is_empty() => {
            query_cache().lock().insert(key, (model.clone(), vector.clone()));
            Ok((model, vector))
        }
        _ => Err("text encode produced no vector (is the embedding model loaded?)".to_string()),
    }
}

/// Encoded queries kept per process. 768 floats is 3 KiB, so this is under
/// 1 MiB, and a person rarely has more distinct queries than this in flight.
const QUERY_CACHE_CAPACITY: usize = 256;

fn query_cache() -> &'static parking_lot::Mutex<QueryVectorCache> {
    static CACHE: OnceLock<parking_lot::Mutex<QueryVectorCache>> = OnceLock::new();
    CACHE.get_or_init(|| parking_lot::Mutex::new(QueryVectorCache::new(QUERY_CACHE_CAPACITY)))
}

/// The least recently used entry goes first. Keyed by `(model, text)`: a
/// vector from another model lives in another space and must never answer.
///
/// Eviction scans for the oldest entry, which at 256 entries costs less than
/// the bookkeeping of a linked list would save.
struct QueryVectorCache {
    capacity: usize,
    clock: u64,
    /// `(model, text)` → (last use, cached value).
    entries: HashMap<(String, String), (u64, CachedQueryVector)>,
}

/// What [`QueryVectorCache`] hands back for one query.
type CachedQueryVector = (String, Vec<f32>);

impl QueryVectorCache {
    fn new(capacity: usize) -> Self {
        QueryVectorCache {
            capacity: capacity.max(1),
            clock: 0,
            entries: HashMap::new(),
        }
    }

    fn get(&mut self, key: &(String, String)) -> Option<CachedQueryVector> {
        self.clock += 1;
        let clock = self.clock;
        self.entries.get_mut(key).map(|(used, value)| {
            *used = clock;
            value.clone()
        })
    }

    fn insert(&mut self, key: (String, String), value: CachedQueryVector) {
        self.clock += 1;
        if !self.entries.contains_key(&key) && self.entries.len() >= self.capacity {
            if let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, (used, _))| *used)
                .map(|(key, _)| key.clone())
            {
                self.entries.remove(&oldest);
            }
        }
        self.entries.insert(key, (self.clock, value));
    }
}

#[cfg(test)]
mod tests {
    use super::QueryVectorCache;

    fn key(text: &str) -> (String, String) {
        ("siglip2".to_string(), text.to_string())
    }

    fn vector(value: f32) -> (String, Vec<f32>) {
        ("siglip2".to_string(), vec![value])
    }

    #[test]
    fn the_least_recently_used_query_is_the_one_dropped() {
        let mut cache = QueryVectorCache::new(2);
        cache.insert(key("海"), vector(1.0));
        cache.insert(key("山"), vector(2.0));
        // Reading 海 makes 山 the oldest.
        assert_eq!(cache.get(&key("海")), Some(vector(1.0)));
        cache.insert(key("川"), vector(3.0));
        assert_eq!(cache.get(&key("山")), None);
        assert_eq!(cache.get(&key("海")), Some(vector(1.0)));
        assert_eq!(cache.get(&key("川")), Some(vector(3.0)));
    }

    #[test]
    fn another_model_does_not_answer_for_the_same_text() {
        let mut cache = QueryVectorCache::new(4);
        cache.insert(key("海"), vector(1.0));
        assert_eq!(cache.get(&("clip-vit".to_string(), "海".to_string())), None);
    }

    #[test]
    fn replacing_an_entry_does_not_evict_another() {
        let mut cache = QueryVectorCache::new(2);
        cache.insert(key("海"), vector(1.0));
        cache.insert(key("山"), vector(2.0));
        cache.insert(key("海"), vector(9.0));
        assert_eq!(cache.get(&key("山")), Some(vector(2.0)));
        assert_eq!(cache.get(&key("海")), Some(vector(9.0)));
    }
}
