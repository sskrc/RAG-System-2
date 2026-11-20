//! Reading a text aloud (`services::speech`): the text goes in, the sound
//! comes back as a WAV that is handed on as AI-Router makes it and kept nowhere
//! (ai-chat-move-back-c10 `audio-streaming-ui-2026-11-20.md`), and the voices and
//! credits of the engine are told to the screens. The engine's place is never in
//! an answer (SR-51).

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

/// `POST /ai/speech` `{text, voice, speed}` → `audio/wav`, as a body that goes on while
/// AI-Router makes the sound (a WAV whose length fields may say `0xFFFFFFFF`: it has no
/// length when it begins). Refused, it is a status before any sound; a reading that breaks
/// off after that ends the body in an error.
pub async fn speak(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
    Json(request): Json<SpeakRequest>,
) -> Response {
    use futures::StreamExt;
    let input = SpeechInput { text: request.text, voice: request.voice, speed: request.speed };
    match state.speech.speak_stream(&state, uid, &input).await {
        // Played once; nothing of it is kept, here or in the browser's cache. A proxy in front
        // is told not to hold the sound back (`X-Accel-Buffering`).
        Ok(stream) => {
            let body = tokio_stream::wrappers::ReceiverStream::new(stream.pieces).map(|piece| piece.map_err(|_| std::io::Error::other("the reading broke off")));
            Response::builder()
                .header("Content-Type", stream.content_type)
                .header("Cache-Control", "no-store")
                .header("X-Accel-Buffering", "no")
                .body(axum::body::Body::from_stream(body))
                .unwrap_or_else(|_| AppError::new(StatusCode::INTERNAL_SERVER_ERROR, "the response could not be built").into_response())
        }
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
    Json(state.speech.engine(&state)).into_response()
}
