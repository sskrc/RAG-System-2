//! Reading a text aloud (`services::speech`): the text goes in, the sound
//! comes back as one WAV that is kept nowhere, and the voices and credits of
//! the engine are told to the screens. The engine's place is never in an
//! answer (SR-51).

use crate::api::error::AppError;
use crate::api::ApiState;
use crate::services::speech::{SpeechError, SpeechInput};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use std::sync::Arc;

/// The request is a few thousand characters of text.
pub const BODY_LIMIT: usize = 64 * 1024;

fn one() -> f32 {
    1.0
}

#[derive(Debug, Deserialize)]
pub struct SpeakRequest {
    pub text: String,
    pub voice: String,
    #[serde(default = "one")]
    pub speed: f32,
}

/// `POST /ai/speech` `{text, voice, speed}` → `audio/wav`.
pub async fn speak(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
    Json(request): Json<SpeakRequest>,
) -> Response {
    let input = SpeechInput { text: request.text, voice: request.voice, speed: request.speed };
    match state.speech.speak(&state, uid, &input).await {
        // Played once; nothing of it is kept, here or in the browser's cache.
        Ok(sound) => ([("Content-Type", "audio/wav"), ("Cache-Control", "no-store")], sound).into_response(),
        Err(error) => refusal(error).into_response(),
    }
}

fn refusal(error: SpeechError) -> AppError {
    match error {
        SpeechError::Unavailable => AppError::new(StatusCode::SERVICE_UNAVAILABLE, "Reading aloud is not available"),
        SpeechError::Busy => AppError::new(StatusCode::TOO_MANY_REQUESTS, "Another reading of yours is still going"),
        SpeechError::Invalid(message) => AppError::bad_request(message),
        SpeechError::UnknownVoice => AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "Unknown voice"),
        SpeechError::GroupBusy => AppError::new(StatusCode::SERVICE_UNAVAILABLE, "The GPU is busy; try again in a moment"),
        SpeechError::Failed => AppError::new(StatusCode::BAD_GATEWAY, "Reading aloud failed"),
    }
}

/// `GET /ai/speech/engine`: whether there is an engine, its voices and the
/// credits to show (a training set's attribution).
pub async fn engine(
    crate::api::util::AuthUid(_uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
) -> Response {
    Json(state.speech.engine(&state).await).into_response()
}
