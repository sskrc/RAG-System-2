//! A version of a design the user made on the canvas:
//! `POST /api/fs/ai/chat/sessions/:id/designs` (design-workspace-2026-11-23.md D6).
//! The uid comes from [`AuthUid`] only.

use crate::ai_chat::design::{save_canvas_version, CanvasMade, CanvasRefusal};
use crate::api::error::{AppError, ErrorCode};
use crate::api::util::AuthUid;
use crate::api::ApiState;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use serde::Deserialize;
use std::sync::Arc;

#[derive(Debug, Deserialize)]
pub struct CanvasVersionRequest {
    /// The version it was made from (`chat:<id>` or the id).
    pub source: String,
    pub html: String,
    pub title: Option<String>,
    pub made: CanvasMade,
}

/// `POST /ai/chat/sessions/:session_id/designs`: a version of a design the user
/// made on the canvas, filed in the conversation without the model
/// (design-workspace-2026-11-23.md D6). Answers the line's page (`simulation`).
pub async fn save_design_version(
    AuthUid(uid): AuthUid,
    Path(session_id): Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(request): Json<CanvasVersionRequest>,
) -> impl IntoResponse {
    match save_canvas_version(&state.chat_context(), uid, session_id.trim(), &request.source, &request.html, request.title.as_deref(), request.made).await {
        Ok(simulation) => (StatusCode::CREATED, Json(serde_json::json!({ "simulation": simulation }))).into_response(),
        Err(CanvasRefusal::NotFound(what)) => AppError::not_found(what).into_response(),
        Err(CanvasRefusal::BadRequest(why)) => AppError::bad_request(why).into_response(),
        Err(CanvasRefusal::TooLarge) => AppError::coded(StatusCode::PAYLOAD_TOO_LARGE, ErrorCode::PayloadTooLarge, "the design is larger than a page may be").into_response(),
        Err(CanvasRefusal::TurnRunning) => AppError::conflict("an answer is being written; try again when it is done").into_response(),
        Err(CanvasRefusal::Failed) => AppError::internal("the version could not be kept").into_response(),
    }
}
