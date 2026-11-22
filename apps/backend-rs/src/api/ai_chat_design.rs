//! The design page's design systems (design-workspace-2026-11-23.md D3):
//! `GET`/`POST /api/fs/ai/chat/design-systems`, `PUT`/`DELETE …/:id`, and
//! `PUT /api/fs/ai/chat/sessions/:id/design-system`, which one a design
//! conversation is made with. The uid comes from [`AuthUid`] only: a user reads
//! and writes their own, and picks among the app's and their own.

use crate::ai_chat::design::{builtin_body, builtin_systems, save_canvas_version, CanvasMade, CanvasRefusal, BUILTIN_PREFIX};
use crate::api::error::{AppError, ErrorCode};
use crate::api::util::AuthUid;
use crate::api::ApiState;
use crate::stores::ai_chat_store::{DesignSystemRefused, DesignSystemRow};
use ai_host_contract::conversations::DesignSystemInput;
use ai_host_contract::text::DESIGN_SYSTEM_MAX_CHARS;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Debug, Serialize)]
pub struct DesignSystemList {
    /// The app's first, then the user's, the newest first.
    pub systems: Vec<DesignSystemRow>,
    pub max_chars: usize,
}

#[derive(Debug, Deserialize)]
pub struct SessionDesignSystem {
    /// `builtin:<slug>`, the id of one of the user's, or null for none.
    pub design_system: Option<String>,
}

fn refused(refusal: DesignSystemRefused) -> axum::response::Response {
    match refusal {
        DesignSystemRefused::NoName => AppError::bad_request("a design system needs a name").into_response(),
        DesignSystemRefused::NoBody => AppError::bad_request("a design system needs a body").into_response(),
        DesignSystemRefused::TooLong { chars } => AppError::coded(
            StatusCode::PAYLOAD_TOO_LARGE,
            ErrorCode::PayloadTooLarge,
            format!("the design system is {chars} characters; at most {DESIGN_SYSTEM_MAX_CHARS}"),
        )
        .into_response(),
        DesignSystemRefused::TooMany => AppError::conflict("too many design systems; remove one first").into_response(),
    }
}

fn not_found() -> axum::response::Response {
    AppError::not_found("Design system not found").into_response()
}

pub async fn list_design_systems(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    match state.ai_chat_store.design_systems(uid) {
        Ok(own) => {
            let mut systems = builtin_systems();
            systems.extend(own);
            (StatusCode::OK, Json(DesignSystemList { systems, max_chars: DESIGN_SYSTEM_MAX_CHARS })).into_response()
        }
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

pub async fn create_design_system(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    Json(input): Json<DesignSystemInput>,
) -> impl IntoResponse {
    match state.ai_chat_store.create_design_system(uid, &input.name, &input.body) {
        Ok(Ok(row)) => (StatusCode::CREATED, Json(row)).into_response(),
        Ok(Err(refusal)) => refused(refusal),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

/// The app's own cannot be changed (they are not the user's): not found.
pub async fn update_design_system(
    AuthUid(uid): AuthUid,
    Path(id): Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(input): Json<DesignSystemInput>,
) -> impl IntoResponse {
    match state.ai_chat_store.update_design_system(uid, &id, &input.name, &input.body) {
        Ok(Some(Ok(row))) => (StatusCode::OK, Json(row)).into_response(),
        Ok(Some(Err(refusal))) => refused(refusal),
        Ok(None) => not_found(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

pub async fn delete_design_system(AuthUid(uid): AuthUid, Path(id): Path<String>, State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    match state.ai_chat_store.delete_design_system(uid, &id) {
        Ok(true) => StatusCode::NO_CONTENT.into_response(),
        Ok(false) => not_found(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

/// Picks the design system of the user's conversation. One the user cannot
/// use (another user's, a built-in one that is not there) is not found, as
/// is a conversation that is not theirs.
pub async fn set_session_design_system(
    AuthUid(uid): AuthUid,
    Path(session_id): Path<String>,
    State(state): State<Arc<ApiState>>,
    Json(choice): Json<SessionDesignSystem>,
) -> impl IntoResponse {
    let wanted = choice.design_system.as_deref().map(str::trim).filter(|id| !id.is_empty());
    if let Some(id) = wanted {
        let usable = if id.starts_with(BUILTIN_PREFIX) {
            builtin_body(id).is_some()
        } else {
            matches!(state.ai_chat_store.design_system(uid, id), Ok(Some(_)))
        };
        if !usable {
            return not_found();
        }
    }
    match state.ai_chat_store.set_session_design_system(&session_id, uid, wanted) {
        Ok(true) => match state.ai_chat_store.get_session(&session_id, uid) {
            Ok(Some(session)) => (StatusCode::OK, Json(session)).into_response(),
            Ok(None) => AppError::not_found("Chat session not found").into_response(),
            Err(error) => AppError::internal(error.to_string()).into_response(),
        },
        Ok(false) => AppError::not_found("Chat session not found").into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stores::ai_chat_store::SessionKind;
    use axum::body::to_bytes;

    async fn body(response: axum::response::Response) -> (StatusCode, serde_json::Value) {
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    fn input(name: &str, body: &str) -> Json<DesignSystemInput> {
        Json(DesignSystemInput { name: name.into(), body: body.into() })
    }

    #[tokio::test]
    async fn the_list_holds_the_apps_and_the_users_own() {
        let state = crate::api::test_support::test_state();
        let (status, made) = body(create_design_system(AuthUid(1000), State(state.clone()), input("社内", "# 社内\n青")).await.into_response()).await;
        assert_eq!(status, StatusCode::CREATED);
        let (_, mine) = body(list_design_systems(AuthUid(1000), State(state.clone())).await.into_response()).await;
        let ids: Vec<&str> = mine["systems"].as_array().unwrap().iter().map(|row| row["id"].as_str().unwrap()).collect();
        assert_eq!(&ids[..4], ["builtin:neutral", "builtin:editorial", "builtin:night", "builtin:warm"]);
        assert_eq!(ids[4], made["id"].as_str().unwrap());
        let (_, theirs) = body(list_design_systems(AuthUid(1001), State(state.clone())).await.into_response()).await;
        assert_eq!(theirs["systems"].as_array().unwrap().len(), 4, "another user sees only the app's");
        let (status, _) = body(update_design_system(AuthUid(1000), Path("builtin:neutral".into()), State(state.clone()), input("x", "y")).await.into_response()).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "the app's own are not the user's to change");
        let long = "あ".repeat(DESIGN_SYSTEM_MAX_CHARS + 1);
        let (status, _) = body(create_design_system(AuthUid(1000), State(state), input("長い", &long)).await.into_response()).await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    }

    #[tokio::test]
    async fn a_conversation_takes_only_a_system_its_owner_may_use() {
        let state = crate::api::test_support::test_state();
        let session = state.ai_chat_store.create_session_of(1000, None, None, SessionKind::Design).unwrap();
        let theirs = state.ai_chat_store.create_design_system(1001, "他人", "本文").unwrap().unwrap();
        let pick = |id: Option<&str>| Json(SessionDesignSystem { design_system: id.map(str::to_string) });
        for id in ["builtin:missing", theirs.id.as_str()] {
            let (status, _) = body(set_session_design_system(AuthUid(1000), Path(session.id.clone()), State(state.clone()), pick(Some(id))).await.into_response()).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{id}");
        }
        let (status, json) = body(set_session_design_system(AuthUid(1000), Path(session.id.clone()), State(state.clone()), pick(Some("builtin:night"))).await.into_response()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["design_system"], "builtin:night");
        let (status, _) = body(set_session_design_system(AuthUid(1001), Path(session.id.clone()), State(state.clone()), pick(Some("builtin:night"))).await.into_response()).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "another user's conversation");
        let (_, json) = body(set_session_design_system(AuthUid(1000), Path(session.id), State(state), pick(None)).await.into_response()).await;
        assert_eq!(json["design_system"], serde_json::Value::Null);
    }
}
