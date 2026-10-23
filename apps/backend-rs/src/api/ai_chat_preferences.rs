//! `GET`/`PUT /api/fs/ai/chat/preferences`: the caller's own instructions to
//! the chat (chat-features-2026-10-22.md D). The uid comes from [`AuthUid`]
//! only, so a user reads and writes their own row and no other.

use crate::api::error::AppError;
use crate::api::util::AuthUid;
use crate::api::ApiState;
use crate::stores::ai_chat_store::{InstructionsRefused, MAX_CUSTOM_INSTRUCTIONS_CHARS};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// The caller's instructions as the settings page shows them.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ChatPreferences {
    /// Empty: none.
    pub custom_instructions: String,
    /// Off: the admin took the feature out, and no turn uses them.
    pub enabled: bool,
    pub max_chars: usize,
    /// What the model is given for them, after the rules (empty for none).
    pub prompt_section: String,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ChatPreferencesUpdate {
    pub custom_instructions: String,
}

fn preferences(state: &ApiState, text: Option<String>) -> ChatPreferences {
    let text = text.unwrap_or_default();
    ChatPreferences {
        prompt_section: if text.is_empty() { String::new() } else { crate::ai_chat::user_instructions_section(&text) },
        custom_instructions: text,
        enabled: state.settings.current().ai_chat_custom_instructions_enabled,
        max_chars: MAX_CUSTOM_INSTRUCTIONS_CHARS,
    }
}

pub async fn get_preferences(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    match state.ai_chat_store.custom_instructions(uid) {
        Ok(text) => (StatusCode::OK, Json(preferences(&state, text))).into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

pub async fn put_preferences(
    AuthUid(uid): AuthUid,
    State(state): State<Arc<ApiState>>,
    Json(update): Json<ChatPreferencesUpdate>,
) -> impl IntoResponse {
    if !state.settings.current().ai_chat_custom_instructions_enabled {
        return AppError::forbidden("custom instructions are turned off").into_response();
    }
    match state.ai_chat_store.set_custom_instructions(uid, &update.custom_instructions) {
        Ok(Ok(text)) => (StatusCode::OK, Json(preferences(&state, text))).into_response(),
        Ok(Err(InstructionsRefused::TooLong { chars })) => AppError::coded(
            StatusCode::PAYLOAD_TOO_LARGE,
            crate::api::error::ErrorCode::PayloadTooLarge,
            format!("instructions are {chars} characters; at most {MAX_CUSTOM_INSTRUCTIONS_CHARS}"),
        )
        .into_response(),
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
    async fn a_user_keeps_and_reads_their_own() {
        let state = crate::api::test_support::test_state();
        let put = put_preferences(AuthUid(1000), State(state.clone()), Json(ChatPreferencesUpdate { custom_instructions: "表で答えて".into() }))
            .await
            .into_response();
        let (status, json) = body(put).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["custom_instructions"], "表で答えて");
        assert!(json["prompt_section"].as_str().unwrap().contains("<user_instructions>\n表で答えて\n</user_instructions>"));
        let (_, mine) = body(get_preferences(AuthUid(1000), State(state.clone())).await.into_response()).await;
        assert_eq!(mine["custom_instructions"], "表で答えて");
        let (_, theirs) = body(get_preferences(AuthUid(1001), State(state.clone())).await.into_response()).await;
        assert_eq!(theirs["custom_instructions"], "", "another user's row is not read");
        assert_eq!(theirs["prompt_section"], "");
    }

    #[tokio::test]
    async fn too_long_is_refused_and_off_refuses_writes() {
        let state = crate::api::test_support::test_state();
        let long = "あ".repeat(MAX_CUSTOM_INSTRUCTIONS_CHARS + 1);
        let (status, _) =
            body(put_preferences(AuthUid(1000), State(state.clone()), Json(ChatPreferencesUpdate { custom_instructions: long })).await.into_response())
                .await;
        assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
        let mut config = state.settings.stored();
        config.ai_chat_custom_instructions_enabled = Some(false);
        state.settings.save(&config).unwrap();
        let (status, _) =
            body(put_preferences(AuthUid(1000), State(state.clone()), Json(ChatPreferencesUpdate { custom_instructions: "x".into() })).await.into_response())
                .await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        let (_, json) = body(get_preferences(AuthUid(1000), State(state)).await.into_response()).await;
        assert_eq!(json["enabled"], false);
    }
}
