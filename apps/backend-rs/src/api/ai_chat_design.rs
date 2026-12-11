//! A version of a design the user made on the canvas:
//! `POST /api/fs/ai/chat/sessions/:id/designs` (design-workspace-2026-11-23.md D6).
//! The uid comes from [`AuthUid`] only.

use crate::ai_chat::design::export::{export_design, ExportFormat};
use crate::ai_chat::design::{import_canvas_design, save_canvas_version, CanvasMade, CanvasRefusal};
use crate::api::error::{AppError, ErrorCode};
use crate::api::util::AuthUid;
use crate::api::ApiState;
use axum::extract::{Path, State};
use axum::http::{header, StatusCode};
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
    canvas_answer(save_canvas_version(&state.chat_context(), uid, session_id.trim(), &request.source, &request.html, request.title.as_deref(), request.made).await)
}

/// What the canvas's lines answer: the line's page (`simulation`), or why it was not filed.
fn canvas_answer(made: Result<serde_json::Value, CanvasRefusal>) -> axum::response::Response {
    match made {
        Ok(simulation) => (StatusCode::CREATED, Json(serde_json::json!({ "simulation": simulation }))).into_response(),
        Err(CanvasRefusal::NotFound(what)) => AppError::not_found(what).into_response(),
        Err(CanvasRefusal::BadRequest(why)) | Err(CanvasRefusal::Unreadable(why)) => AppError::bad_request(why).into_response(),
        Err(CanvasRefusal::TooLarge) => AppError::coded(StatusCode::PAYLOAD_TOO_LARGE, ErrorCode::PayloadTooLarge, "the design is larger than a page may be").into_response(),
        Err(CanvasRefusal::TurnRunning) => AppError::conflict("an answer is being written; try again when it is done").into_response(),
        Err(CanvasRefusal::Failed) => AppError::internal("the version could not be kept").into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct ImportRequest {
    /// The slide deck of the conversation (`chat:<id>` or the id).
    pub source: String,
}

/// `POST /ai/chat/sessions/:session_id/designs/import`: a slide deck of the user's
/// conversation made a new design, without the model (pptx-into-design-2026-12-11.md).
/// Answers the line's page (`simulation`, its `pictures` the slides').
pub async fn import_design(
    AuthUid(uid): AuthUid,
    Path(session_id): Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(request): Json<ImportRequest>,
) -> impl IntoResponse {
    canvas_answer(import_canvas_design(&state.chat_context(), uid, session_id.trim(), &request.source).await)
}

#[derive(Debug, Deserialize)]
pub struct ExportRequest {
    /// The design as the canvas draws it: without its scripts, its pictures in it.
    pub html: String,
    pub format: ExportFormat,
    /// What the file is called (without its extension).
    pub title: Option<String>,
}

/// `POST /ai/chat/sessions/:session_id/designs/export`: a design of the user's
/// conversation written out as PDF, PNG (a zip of them for more than one
/// sheet), PPTX or DOCX, the file in the answer
/// (chat-attachments-documents-office-2026-11-29.md C1).
pub async fn export_design_file(
    AuthUid(uid): AuthUid,
    Path(session_id): Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(request): Json<ExportRequest>,
) -> impl IntoResponse {
    if state.ai_chat_store.get_session(session_id.trim(), uid).ok().flatten().is_none() {
        return AppError::not_found("conversation not found").into_response();
    }
    match export_design(&state.app, uid, &request.html, request.format).await {
        Ok(exported) => {
            let title = request.title.as_deref().map(str::trim).filter(|title| !title.is_empty()).unwrap_or("design");
            let name = format!("{}.{}", title.chars().take(64).collect::<String>(), exported.extension);
            (
                StatusCode::OK,
                [(header::CONTENT_TYPE, exported.mime.to_string()), (header::CONTENT_DISPOSITION, crate::api::util::attachment_disposition(&name))],
                exported.bytes,
            )
                .into_response()
        }
        Err(why) => AppError::bad_request(why).into_response(),
    }
}
