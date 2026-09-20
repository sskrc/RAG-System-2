//! The image/text embedding model, seen from the backend.
//!
//! The vectors themselves are produced by the `clip` AI worker. This module
//! is the one place that knows which model is configured, how to reach the
//! worker to encode a *text* query into the same space, and how long an
//! encoded query is worth keeping.

use crate::common::env::{env_optional_f64, env_string};
use serde::Deserialize;
use std::sync::Arc;
use std::time::Duration;

/// A text encode is one short HTTP round trip to a local service. Anything
/// slower than this means the worker is loading a model or wedged, and a
/// search must not sit on it.
const ENCODE_TIMEOUT: Duration = Duration::from_secs(20);

/// The model id every photo vector in the collection was produced with.
///
/// Read from the environment rather than the config store because the AI
/// worker reads the same variable from its own environment and the two must
/// agree; an AI-only node never sees the backend's config store at all.
pub fn model_id() -> String {
    env_string(
        "PHOTO_IMAGE_EMBEDDING_MODEL",
        "openai/clip-vit-base-patch32",
    )
}

/// Minimum softmax probability for a zero-shot label to be stored.
pub fn label_min_prob() -> f32 {
    env_optional_f64("PHOTO_LABEL_MIN_PROB")
        .filter(|value| *value > 0.0 && *value < 1.0)
        .unwrap_or(0.15) as f32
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
        let body = response.text().await.unwrap_or_default();
        return Err(format!(
            "text encode failed: HTTP {status}: {}",
            body.chars().take(300).collect::<String>()
        ));
    }
    let payload: EncodeTextResponse = response
        .json()
        .await
        .map_err(|error| format!("text encode returned an unreadable body: {error}"))?;
    if payload.vectors.len() != texts.len() {
        return Err(format!(
            "text encode returned {} vectors for {} texts",
            payload.vectors.len(),
            texts.len()
        ));
    }
    Ok((payload.model.unwrap_or_else(model_id), payload.vectors))
}

/// Encode one query, or fail. A thin wrapper so callers do not unwrap a
/// one-element vector by hand.
pub async fn encode_query(
    state: &Arc<crate::api::ApiState>,
    text: &str,
) -> Result<(String, Vec<f32>), String> {
    let (model, mut vectors) = encode_texts(state, &[text.to_string()]).await?;
    match vectors.pop().flatten() {
        Some(vector) if !vector.is_empty() => Ok((model, vector)),
        _ => Err("text encode produced no vector (is the embedding model loaded?)".to_string()),
    }
}
