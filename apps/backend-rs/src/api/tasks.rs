use axum::{
    extract::State,
    http::StatusCode,
    response::{
        sse::{Event, Sse},
        IntoResponse,
    },
    Json,
};
use std::{convert::Infallible, sync::Arc, time::Duration};
use tokio_stream::StreamExt;

pub async fn enqueue_task(
    State(state): State<Arc<super::ApiState>>,
    Json(task): Json<crate::task_queue::Task>,
) -> Result<StatusCode, (StatusCode, String)> {
    match state.task_queue.enqueue(&task).await {
        Ok(_) => Ok(StatusCode::ACCEPTED),
        Err(e) => Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
    }
}

pub async fn get_pending_tasks(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    // Basic admin check
    let uid_str = headers
        .get("X-User-ID")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("1000");
    let uid: u32 = uid_str.parse().unwrap_or(1000);
    let is_admin = state.is_admin_uid(uid);

    if !is_admin {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"error": "Admin only"})),
        )
            .into_response();
    }

    match state.task_queue.list_pending_tasks().await {
        Ok(tasks) => Json(tasks).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": e.to_string()})),
        )
            .into_response(),
    }
}

pub async fn task_events(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    // Basic admin check
    let uid_str = headers
        .get("X-User-ID")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("1000");
    let uid: u32 = uid_str.parse().unwrap_or(1000);
    let is_admin = state.is_admin_uid(uid);

    if !is_admin {
        return (StatusCode::FORBIDDEN, "Admin only").into_response();
    }

    let stream =
        tokio_stream::wrappers::IntervalStream::new(tokio::time::interval(Duration::from_secs(2)))
            .map(move |_| {
                let state = Arc::clone(&state);
                async move {
                    match state.task_queue.list_pending_tasks().await {
                        Ok(tasks) => {
                            let data =
                                serde_json::to_string(&tasks).unwrap_or_else(|_| "[]".to_string());
                            Ok::<Event, Infallible>(Event::default().data(data))
                        }
                        Err(e) => Ok::<Event, Infallible>(
                            Event::default().data(format!("{{\"error\": \"{}\"}}", e)),
                        ),
                    }
                }
            })
            .then(|f| f);

    Sse::new(stream)
        .keep_alive(axum::response::sse::KeepAlive::default())
        .into_response()
}
