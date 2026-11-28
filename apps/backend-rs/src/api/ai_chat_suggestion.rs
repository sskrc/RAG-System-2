//! `POST /api/fs/ai/chat/sessions/:session_id/suggestion`: the next message the
//! chat's box offers the caller to type, after an answer
//! (chat-input-suggestion-2026-11-28.md). The page asks once when a turn it
//! read ends. `{"suggestion": null}` whenever there is none to give (the last
//! answer did not end well, no model is assigned or answers, the model failed
//! or was slow): the box then shows its usual placeholder. 404 for a
//! conversation that is not the caller's.

use crate::api::error::AppError;
use crate::api::util::AuthUid;
use crate::api::ApiState;
use crate::services::prompt_suggestion as suggestion;
use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use crate::stores::ai_chat_store::MessageStatus;
use serde::Serialize;
use std::sync::Arc;
use std::time::Duration;

/// How long an answer still being written is waited for: 10 × 200 ms.
const STREAMING_WAITS: u32 = 10;
const STREAMING_WAIT: Duration = Duration::from_millis(200);

#[derive(Debug, Serialize)]
pub struct SuggestionAnswer {
    pub suggestion: Option<String>,
}

pub async fn suggest_next(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>, Path(session_id): Path<String>) -> Response {
    let store = &state.ai_chat_store;
    match store.get_session(&session_id, uid) {
        Ok(Some(_)) => {}
        Ok(None) => return AppError::not_found("Chat session not found").into_response(),
        Err(error) => return AppError::internal(error.to_string()).into_response(),
    }
    let none = || Json(SuggestionAnswer { suggestion: None }).into_response();
    // The page asks when the turn's stream ends; the answer's row is closed
    // just before that, so it is waited for a moment if it still reads as written.
    let mut waits = 0;
    let tail = loop {
        let tail = match store.shown_tail(&session_id, suggestion::TAIL_MESSAGES) {
            Ok(tail) => tail,
            Err(error) => return AppError::internal(error.to_string()).into_response(),
        };
        let writing = tail.last().is_some_and(|message| message.status == MessageStatus::Streaming);
        if !writing || waits >= STREAMING_WAITS {
            break tail;
        }
        waits += 1;
        tokio::time::sleep(STREAMING_WAIT).await;
    };
    let Some(messages) = suggestion::ask_of(&tail) else { return none() };
    let Some(router) = crate::services::user_jobs::router_job::router_of(&state.app) else { return none() };
    let answered_by = tail.last().and_then(|message| message.row_id.as_deref());
    let Some(model) = suggestion::suggestion_model(&state.app, answered_by) else { return none() };
    Json(SuggestionAnswer { suggestion: suggestion::suggest(&router, &model, &messages).await }).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::ai_backends::AiAssignments;
    use crate::services::user_jobs::fake_router::{Behavior, FakeRouter};
    use crate::stores::ai_chat_store::{MessageRole, MessageStatus};
    use axum::body::to_bytes;
    use axum::http::StatusCode;
    use serde_json::{json, Value};

    async fn ask(state: &Arc<ApiState>, uid: u32, session: &str) -> (StatusCode, Value) {
        let response = suggest_next(AuthUid(uid), State(state.clone()), Path(session.to_string())).await;
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    /// A router with two rows on this machine, `local` and `big`, and one on a hosted API, `api`.
    async fn with_router(state: &Arc<ApiState>, reply: &str) -> FakeRouter {
        let router = FakeRouter::start().await;
        router.set(Behavior { replies: vec![reply.to_string()], ..Default::default() });
        router.attach(&state.settings);
        let mut capabilities = crate::services::fake_router::llm_capabilities();
        capabilities["rows"] = json!([
            {"id": "api", "service": "openai", "kind": "llm", "state": "up", "external": true, "model": "api"},
            {"id": "local", "service": "openai", "kind": "llm", "state": "up", "external": false, "model": "local"},
            {"id": "big", "service": "openai", "kind": "llm", "state": "up", "external": false, "model": "big"},
        ]);
        state.liveness.set_router(crate::services::ai_router::RouterState::answered("http://router.test", serde_json::from_value(capabilities).unwrap()));
        router
    }

    /// A conversation whose last answer (ended `answer`) the row `row` wrote.
    fn conversation(state: &Arc<ApiState>, uid: u32, answer: MessageStatus, row: &str) -> String {
        let store = &state.ai_chat_store;
        let session = store.create_session(uid, None, Some(row)).unwrap();
        store.append_message(&session.id, uid, MessageRole::User, "札幌の天気は?", None, MessageStatus::Complete, false).unwrap();
        store.append_message(&session.id, uid, MessageRole::User, "(カードの続き)", None, MessageStatus::Complete, true).unwrap();
        let (id, _) = store.append_message(&session.id, uid, MessageRole::Assistant, "晴れです。", None, answer, false).unwrap();
        store.set_message_row(&id, row).unwrap();
        session.id
    }

    fn assign(state: &Arc<ApiState>, ids: Option<Vec<&str>>) {
        let mut layer = state.settings.stored();
        layer.ai_assignments = Some(AiAssignments { prompt_suggestion: ids.map(|ids| ids.into_iter().map(str::to_string).collect()), ..Default::default() });
        state.settings.save(&layer).unwrap();
    }

    fn model_asked(router: &FakeRouter) -> Option<String> {
        router.last("chat").map(|call| call.body["model"].as_str().unwrap_or_default().to_string())
    }

    #[tokio::test]
    async fn the_next_message_is_guessed_on_a_row_of_this_machine() {
        let state = crate::api::test_support::test_state();
        let router = with_router(&state, "「東京は?」\n(理由)").await;
        let session = conversation(&state, 1000, MessageStatus::Complete, "api");
        let (status, json) = ask(&state, 1000, &session).await;
        assert_eq!((status, json["suggestion"].as_str()), (StatusCode::OK, Some("東京は?")));
        let call = router.last("chat").unwrap();
        assert_eq!(call.body["model"], "local", "the answer's row is a hosted API: the guess stays here");
        assert_eq!(call.body["reasoning_effort"], "none");
        assert_eq!(call.class.as_deref(), Some("user_job"), "it takes no place of the chat's turns");
        let asked = call.body["messages"][1]["content"].as_str().unwrap();
        assert!(asked.contains("User: 札幌の天気は?") && asked.contains("Assistant: 晴れです。"));
        assert!(!asked.contains("カードの続き"), "a hidden message is not read");

        let (status, _) = ask(&state, 1001, &session).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "another user's conversation");
    }

    /// The row that answered is loaded: asking another could push it out of its GPU.
    #[tokio::test]
    async fn the_row_that_answered_guesses_unless_one_is_assigned() {
        let state = crate::api::test_support::test_state();
        let router = with_router(&state, "続けて").await;
        let session = conversation(&state, 1000, MessageStatus::Complete, "big");
        ask(&state, 1000, &session).await;
        assert_eq!(model_asked(&router).as_deref(), Some("big"));
        assign(&state, Some(vec!["local"]));
        ask(&state, 1000, &session).await;
        assert_eq!(model_asked(&router).as_deref(), Some("local"), "the admin's choice");
        assign(&state, None);
        let gone = conversation(&state, 1000, MessageStatus::Complete, "a-row-since-removed");
        ask(&state, 1000, &gone).await;
        assert_eq!(model_asked(&router).as_deref(), Some("local"), "a row the router no longer lists: the default");
    }

    #[tokio::test]
    async fn nothing_is_asked_after_a_stopped_answer_or_with_the_use_off() {
        let state = crate::api::test_support::test_state();
        let router = with_router(&state, "続けて").await;
        let stopped = conversation(&state, 1000, MessageStatus::Stopped, "local");
        let (status, json) = ask(&state, 1000, &stopped).await;
        assert_eq!((status, json["suggestion"].clone()), (StatusCode::OK, Value::Null));
        assert!(router.calls("chat").is_empty());

        assign(&state, Some(Vec::new()));
        let done = conversation(&state, 1000, MessageStatus::Complete, "local");
        let (_, json) = ask(&state, 1000, &done).await;
        assert_eq!(json["suggestion"], Value::Null, "the admin turned the suggestions off");
        assert!(router.calls("chat").is_empty());
    }
}
