//! `GET`/`POST /api/fs/ai/chat/schedules`, `PUT`/`DELETE …/:id`, `POST
//! …/:id/run`: the caller's schedules (chat-design-memory-schedule-2026-11-23.md
//! S1). The uid comes from [`AuthUid`] only, so a user reads and changes
//! their own and no other.

use crate::ai_chat::schedules::{create_schedule, run_now, shown, update_schedule, ScheduleFailure};
use crate::api::error::AppError;
use crate::api::util::AuthUid;
use crate::api::ApiState;
use crate::stores::ai_chat_store::MAX_SCHEDULES_PER_USER;
use ai_host_contract::chat_api::{ChatScheduleInput, ChatSchedules};
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use std::sync::Arc;

fn listing(state: &ApiState, uid: u32) -> axum::response::Response {
    match state.ai_chat_store.schedules(uid) {
        Ok(rows) => (
            StatusCode::OK,
            Json(ChatSchedules { schedules: rows.iter().map(shown).collect(), allowed: state.settings.current().ai_chat_schedules_enabled, max: MAX_SCHEDULES_PER_USER, unattended: state.settings.current().ai_chat_full_access_enabled }),
        )
            .into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

fn failed(failure: ScheduleFailure) -> axum::response::Response {
    match &failure {
        ScheduleFailure::Off => AppError::forbidden(failure.words()).into_response(),
        ScheduleFailure::Refused(_) => AppError::bad_request(failure.words()).into_response(),
        ScheduleFailure::TooMany => AppError::conflict(failure.words()).into_response(),
        ScheduleFailure::NotFound => AppError::not_found(failure.words()).into_response(),
        ScheduleFailure::Store(_) => AppError::internal(failure.words()).into_response(),
    }
}

pub async fn list_schedules(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    listing(&state, uid)
}

/// Answers the whole list.
pub async fn create(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>, Json(input): Json<ChatScheduleInput>) -> impl IntoResponse {
    match create_schedule(&state.chat_context(), uid, &input) {
        Ok(_) => listing(&state, uid),
        Err(failure) => failed(failure),
    }
}

pub async fn update(AuthUid(uid): AuthUid, Path(id): Path<String>, State(state): State<Arc<ApiState>>, Json(input): Json<ChatScheduleInput>) -> impl IntoResponse {
    match update_schedule(&state.chat_context(), uid, &id, &input) {
        Ok(_) => listing(&state, uid),
        Err(failure) => failed(failure),
    }
}

/// The conversation stays (it holds what the runs answered).
pub async fn delete(AuthUid(uid): AuthUid, Path(id): Path<String>, State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    match state.ai_chat_store.delete_schedule(uid, &id) {
        Ok(true) => listing(&state, uid),
        Ok(false) => failed(ScheduleFailure::NotFound),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

/// Run it now, outside its times: 202, the run goes on its own.
pub async fn run(AuthUid(uid): AuthUid, Path(id): Path<String>, State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    match run_now(&state.chat_context(), uid, &id) {
        Ok(()) => StatusCode::ACCEPTED.into_response(),
        Err(failure) => failed(failure),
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

    fn daily(time: &str) -> Json<ChatScheduleInput> {
        Json(ChatScheduleInput { title: "朝".into(), prompt: "まとめて".into(), repeat: "daily".into(), time: Some(time.into()), time_zone: "Asia/Tokyo".into(), ..Default::default() })
    }

    #[tokio::test]
    async fn a_user_makes_changes_and_removes_their_own() {
        let state = crate::api::test_support::test_state();
        let (status, json) = body(create(AuthUid(1000), State(state.clone()), daily("07:00")).await.into_response()).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(json["schedules"][0]["time"], "07:00");
        assert_eq!(json["allowed"], true);
        let id = json["schedules"][0]["id"].as_str().unwrap().to_string();
        let (status, _) = body(create(AuthUid(1000), State(state.clone()), daily("7時")).await.into_response()).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        let (_, theirs) = body(list_schedules(AuthUid(1001), State(state.clone())).await.into_response()).await;
        assert!(theirs["schedules"].as_array().unwrap().is_empty());
        let (status, _) = body(update(AuthUid(1001), Path(id.clone()), State(state.clone()), daily("08:00")).await.into_response()).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "another user's is not changed");
        let (status, _) = body(delete(AuthUid(1001), Path(id.clone()), State(state.clone())).await.into_response()).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "nor removed");
        let (_, json) = body(update(AuthUid(1000), Path(id.clone()), State(state.clone()), daily("08:00")).await.into_response()).await;
        assert_eq!(json["schedules"][0]["time"], "08:00");
        let (_, json) = body(delete(AuthUid(1000), Path(id), State(state)).await.into_response()).await;
        assert!(json["schedules"].as_array().unwrap().is_empty());
    }
}
