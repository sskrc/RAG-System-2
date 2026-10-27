//! Encoding a text query into the image embedding space: the `clip` AI
//! worker does it, and this asks it (and keeps what it answered for a
//! while). Which model and how long a vector may be are
//! `common::photo_embedding`.

use crate::common::photo_embedding::{model_id, MAX_EMBEDDING_DIM};
use crate::services::context::AppContext;
use std::collections::HashMap;
use std::time::Duration;

/// A text encode is one short HTTP round trip to a local service. Anything
/// slower than this means the worker is loading a model or wedged, and a
/// search must not sit on it.
const ENCODE_TIMEOUT: Duration = Duration::from_secs(20);

/// Encode text into the image embedding space.
///
/// Returns the model the worker actually used alongside the vectors, so a
/// caller can refuse to search a collection that was built with a different
/// one instead of silently comparing incomparable numbers.
///
/// The `clip` row is picked as every use picks among rows
/// (`services::row_choice`): one found down goes last, and a second row
/// shares the load (ai-row-parallelism-2026-10-27.md). Its use is held for
/// the request. The rows are to run one model; a vector of another is
/// refused where it is compared.
pub async fn encode_texts(app: &AppContext, texts: &[String]) -> Result<(String, Vec<Option<Vec<f32>>>), String> {
    if texts.is_empty() {
        return Ok((model_id(), Vec::new()));
    }
    let rows = crate::common::config::endpoints_for_service(&app.settings.current().ai_endpoints, "clip");
    let (row, _row_use) = app.row_choice.pick(&app.liveness, &rows).ok_or_else(|| "clip service is not configured".to_string())?;
    let payload = crate::common::ai_service_client::AiService::new(app.clients.ai.clone(), &row.url)
        .encode_text(texts, ENCODE_TIMEOUT)
        .await
        .map_err(|error| format!("text encode failed: {error}"))?;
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

/// Encode one query with the configured model, or fail. A thin wrapper so
/// callers do not unwrap a one-element vector by hand.
///
/// Answered from `app.clip_queries` when the same text was encoded for the same model
/// recently: a search is re-run from scratch for every page (that is what
/// keeps paging stateless), so scrolling to page three would otherwise ask
/// the worker for the same vector three times.
pub async fn encode_query(app: &AppContext, text: &str) -> Result<(String, Vec<f32>), String> {
    let key = (model_id(), text.trim().to_string());
    if let Some(hit) = app.clip_queries.0.lock().get(&key) {
        return Ok(hit);
    }
    let (model, mut vectors) = encode_texts(app, &[text.to_string()]).await?;
    // The search's collection holds vectors of the configured model only
    // (`photo_search_index_worker`): a row running another answers in
    // another space, and is neither used nor kept.
    if model != key.0 {
        return Err(format!("the clip row encodes with {model}, not {}", key.0));
    }
    match vectors.pop().flatten() {
        Some(vector) if !vector.is_empty() => {
            app.clip_queries.0.lock().insert(key, (model.clone(), vector.clone()));
            Ok((model, vector))
        }
        _ => Err("text encode produced no vector (is the embedding model loaded?)".to_string()),
    }
}

/// Encoded queries kept. 768 floats is 3 KiB, so this is under 1 MiB, and a
/// person rarely has more distinct queries than this in flight.
const QUERY_CACHE_CAPACITY: usize = 256;

/// The queries encoded lately. One is in the shared handles.
pub struct QueryVectors(parking_lot::Mutex<QueryVectorCache>);

impl Default for QueryVectors {
    fn default() -> Self {
        Self(parking_lot::Mutex::new(QueryVectorCache::new(QUERY_CACHE_CAPACITY)))
    }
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

    /// A clip service that answers every text with `model`'s vector, and
    /// counts the requests.
    async fn clip(model: String, calls: std::sync::Arc<std::sync::atomic::AtomicUsize>) -> String {
        let app = axum::Router::new().route(
            "/api/ai/encode-text",
            axum::routing::post(move || {
                let (model, calls) = (model.clone(), calls.clone());
                async move {
                    calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    axum::Json(serde_json::json!({"model": model, "vectors": [[0.25, 0.5]]}))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        url
    }

    /// ai-row-parallelism-2026-10-27.md: a query goes to a clip row picked as
    /// every use picks: a row found down is passed over, and so is the row
    /// whose group other work is using. A row running another model is not
    /// used for the search, nor kept.
    #[tokio::test]
    async fn a_query_goes_to_a_clip_row_that_answers_and_is_not_busy() {
        use crate::services::liveness::Reach;
        use std::sync::atomic::{AtomicUsize, Ordering};
        let model = crate::common::photo_embedding::model_id();
        let counters = [(); 3].map(|_| std::sync::Arc::new(AtomicUsize::new(0)));
        let a = clip(model.clone(), counters[0].clone()).await;
        let b = clip(model.clone(), counters[1].clone()).await;
        let other = clip("another/model".to_string(), counters[2].clone()).await;
        let sent = || counters.iter().map(|count| count.load(Ordering::SeqCst)).collect::<Vec<_>>();
        let state = crate::api::test_support::test_state();
        let run = uuid::Uuid::new_v4().simple().to_string();
        let table = |rows: serde_json::Value| {
            let mut layer = state.settings.stored();
            layer.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&rows.to_string()));
            state.settings.save(&layer).unwrap();
        };
        table(serde_json::json!([
            {"service": "clip", "url": a, "group": format!("clip-a-{run}")},
            {"service": "clip", "url": b, "group": format!("clip-b-{run}")},
        ]));
        let texts = ["a dog".to_string()];

        state.liveness.found("clip", &a, Reach::Down);
        super::encode_texts(&state, &texts).await.unwrap();
        assert_eq!(sent(), [0, 1, 0], "the row found down is passed over");
        state.liveness.found("clip", &a, Reach::Up);
        super::encode_texts(&state, &texts).await.unwrap();
        assert_eq!(sent(), [1, 1, 0], "both idle: the table's first");
        let rows = crate::common::config::endpoints_for_service(&state.settings.current().ai_endpoints, "clip");
        let busy = state.row_choice.use_row(&rows[0]);
        super::encode_texts(&state, &texts).await.unwrap();
        assert_eq!(sent(), [1, 2, 0], "the busy group's row is passed over");
        drop(busy);

        table(serde_json::json!([{"service": "clip", "url": other, "group": format!("clip-c-{run}")}]));
        assert!(super::encode_query(&state, "a cat").await.is_err(), "another model's vector is not searched with");
        assert!(super::encode_query(&state, "a cat").await.is_err(), "nor kept");
        assert_eq!(sent(), [1, 2, 2]);
    }
}
