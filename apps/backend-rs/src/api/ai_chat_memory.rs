//! `GET /api/fs/ai/chat/memories`, `POST` (a note the user writes),
//! `DELETE …/:id`, `PUT …/enabled`: what the chat remembers of the caller
//! (chat-design-memory-schedule-2026-11-23.md M1). The uid comes from
//! [`AuthUid`] only, so a user reads and changes their own notes and no other.

use crate::api::error::{AppError, ErrorCode};
use crate::api::util::AuthUid;
use crate::api::ApiState;
use crate::stores::ai_chat_store::{MemoryRefused, MAX_MEMORY_CHARS};
use ai_host_contract::chat_api::{ChatMemories, ChatMemoryInput, ChatMemorySwitch};
use ai_host_contract::text::USER_MEMORY_MAX_CHARS;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use std::sync::Arc;

fn listing(state: &ApiState, uid: u32) -> axum::response::Response {
    let store = &state.ai_chat_store;
    match (store.memories(uid), store.memory_enabled(uid)) {
        (Ok(memories), Ok(enabled)) => (
            StatusCode::OK,
            Json(ChatMemories {
                memories,
                enabled,
                allowed: state.settings.current().ai_chat_memory_enabled,
                max_chars: MAX_MEMORY_CHARS,
                max_total_chars: USER_MEMORY_MAX_CHARS,
            }),
        )
            .into_response(),
        (Err(error), _) | (_, Err(error)) => AppError::internal(error.to_string()).into_response(),
    }
}

fn turned_off(state: &ApiState) -> Option<axum::response::Response> {
    (!state.settings.current().ai_chat_memory_enabled).then(|| AppError::forbidden("the chat's memory is turned off").into_response())
}

pub async fn list_memories(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    listing(&state, uid)
}

/// A note the user writes themselves: answers the whole list.
pub async fn add_memory(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>, Json(input): Json<ChatMemoryInput>) -> impl IntoResponse {
    if let Some(refused) = turned_off(&state) {
        return refused;
    }
    match state.ai_chat_store.add_memory(uid, &input.text) {
        Ok(Ok(_)) => listing(&state, uid),
        Ok(Err(MemoryRefused::Empty)) => AppError::bad_request("a note needs words").into_response(),
        Ok(Err(MemoryRefused::TooLong { chars })) => {
            AppError::coded(StatusCode::PAYLOAD_TOO_LARGE, ErrorCode::PayloadTooLarge, format!("the note is {chars} characters; at most {MAX_MEMORY_CHARS}")).into_response()
        }
        Ok(Err(MemoryRefused::Full)) => AppError::conflict("the notes are full; remove one first").into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

/// Removing is open even with the feature off: what was kept is the user's to clear.
pub async fn forget_memory(AuthUid(uid): AuthUid, Path(id): Path<String>, State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    match state.ai_chat_store.forget_memory(uid, &id) {
        Ok(true) => listing(&state, uid),
        Ok(false) => AppError::not_found("Note not found").into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

pub async fn set_memory_enabled(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>, Json(switch): Json<ChatMemorySwitch>) -> impl IntoResponse {
    match state.ai_chat_store.set_memory_enabled(uid, switch.enabled) {
        Ok(()) => listing(&state, uid),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;

    async fn body(response: axum::response::Response) -> (StatusCode, serde_json::Value) {
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    #[tokio::test]
    async fn a_user_keeps_sees_and_removes_their_own_notes() {
        let state = crate::api::test_support::test_state();
        let note = |text: &str| Json(ChatMemoryInput { text: text.into() });
        let (status, json) = body(add_memory(AuthUid(1000), State(state.clone()), note("札幌に住んでいる")).await.into_response()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["memories"][0]["text"], "札幌に住んでいる");
        assert_eq!((json["enabled"].as_bool(), json["allowed"].as_bool()), (Some(true), Some(true)));
        let id = json["memories"][0]["id"].as_str().unwrap().to_string();
        let (_, theirs) = body(list_memories(AuthUid(1001), State(state.clone())).await.into_response()).await;
        assert!(theirs["memories"].as_array().unwrap().is_empty(), "another user's are not listed");
        let (status, _) = body(forget_memory(AuthUid(1001), Path(id.clone()), State(state.clone())).await.into_response()).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "nor removed by them");
        let (status, json) = body(set_memory_enabled(AuthUid(1000), State(state.clone()), Json(ChatMemorySwitch { enabled: false })).await.into_response()).await;
        assert_eq!((status, json["enabled"].as_bool()), (StatusCode::OK, Some(false)));
        let (status, json) = body(forget_memory(AuthUid(1000), Path(id), State(state.clone())).await.into_response()).await;
        assert_eq!(status, StatusCode::OK, "removing is open with the memory off");
        assert!(json["memories"].as_array().unwrap().is_empty());
        let (status, _) = body(add_memory(AuthUid(1000), State(state), note(&"あ".repeat(MAX_MEMORY_CHARS + 1))).await.into_response()).await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    }
}
