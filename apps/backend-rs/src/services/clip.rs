//! Encoding a text query into the image embedding space: AI-Router's CLIP does
//! it (asked `interactive`, ahead of what the index is sending), and this asks
//! it (and keeps what it answered for a while). Which model is what the router
//! last said of its picture embedding (`SettingsStore::clip_model`); how long a
//! vector may be is `common::photo_embedding`.

use crate::common::photo_embedding::MAX_EMBEDDING_DIM;
use crate::services::context::AppContext;
use std::collections::HashMap;

/// Encode text into the image embedding space.
///
/// Returns the model the worker actually used alongside the vectors, so a
/// caller can refuse to search a collection that was built with a different
/// one instead of silently comparing incomparable numbers.
///
/// A router that is away, a token with no CLIP, or a row found down fails the
/// call, and the search goes on with the words it has.
pub async fn encode_texts(app: &AppContext, texts: &[String]) -> Result<(String, Vec<Option<Vec<f32>>>), String> {
    let expected = app.settings.clip_model().ok_or_else(not_said)?;
    if texts.is_empty() {
        return Ok((expected, Vec::new()));
    }
    let settings = app.settings.current();
    let client = crate::services::ai_router::router_client(&app.clients, &settings.ai_router_url, &settings.ai_router_token).ok_or_else(|| "AI-Router is not set".to_string())?;
    let payload = client
        .clip_text(texts, None, &ai_router_client::CallOptions::class(ai_router_client::LeaseClass::Interactive))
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
    Ok((payload.model.unwrap_or(expected), payload.vectors))
}

/// What the search says while the router has not said which model its picture
/// embedding is: the words it has are all it goes on with.
fn not_said() -> String {
    "AI-Router has not said which model its picture embedding is".to_string()
}

/// Encode one query with the router's model, or fail. A thin wrapper so
/// callers do not unwrap a one-element vector by hand.
///
/// Answered from `app.clip_queries` when the same text was encoded for the same model
/// recently: a search is re-run from scratch for every page (that is what
/// keeps paging stateless), so scrolling to page three would otherwise ask
/// the worker for the same vector three times.
pub async fn encode_query(app: &AppContext, text: &str) -> Result<(String, Vec<f32>), String> {
    let key = (app.settings.clip_model().ok_or_else(not_said)?, text.trim().to_string());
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

    /// A query is encoded by AI-Router's CLIP, asked `interactive` and under
    /// no window. A vector of another model than the search's collection holds
    /// is not searched with, nor kept; with no router set there is no vector
    /// and the search goes on with its words.
    #[tokio::test]
    async fn a_query_is_encoded_by_the_router_interactive() {
        use crate::services::fake_router::{FakeRouter, TOKEN};
        let fake = FakeRouter::start().await;
        let state = crate::api::test_support::test_state();
        let save = |url: &str, token: &str| {
            state
                .settings
                .save(&crate::common::settings::SettingsLayer { ai_router_url: Some(url.to_string()), ai_router_token: Some(token.to_string()), ..Default::default() })
                .unwrap()
        };
        save(&fake.url, TOKEN);
        let texts = ["a dog".to_string()];

        let (model, vectors) = super::encode_texts(&state, &texts).await.unwrap();
        assert_eq!((model.as_str(), vectors), ("fake-clip", vec![Some(vec![0.25, 0.75])]));
        let asked = fake.asked("clip_text");
        assert_eq!((asked[0].class.as_deref(), asked[0].window.as_deref()), (Some("interactive"), None));

        // The fake's model is not the one the photo collection holds.
        assert!(super::encode_query(&state, "a cat").await.is_err(), "another model's vector is not searched with");
        assert!(super::encode_query(&state, "a cat").await.is_err(), "nor kept");
        assert_eq!(fake.asked("clip_text").len(), 3, "asked again each time, not answered from the cache");

        save("", "");
        assert_eq!(super::encode_texts(&state, &texts).await.unwrap_err(), "AI-Router is not set");
    }
}
