use crate::api::ApiState;
use axum::{
    extract::{Query, State},
    response::sse::{Event, Sse},
    Json,
};
use serde::Deserialize;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;
use tokio_stream::StreamExt;

#[derive(Deserialize)]
pub struct LogQuery {
    #[serde(default = "default_limit")]
    pub limit: usize,
    pub since_id: Option<i64>,
}

fn default_limit() -> usize {
    50
}

pub async fn get_logs(
    State(state): State<Arc<ApiState>>,
    Query(query): Query<LogQuery>,
) -> Json<Vec<crate::common::audit::AuditEntry>> {
    let logs = state
        .metadata
        .get_audit_logs(query.limit, query.since_id)
        .unwrap_or_default();
    Json(logs)
}

pub async fn stream_logs(
    State(state): State<Arc<ApiState>>,
    Query(query): Query<LogQuery>,
) -> Sse<impl tokio_stream::Stream<Item = Result<Event, Infallible>>> {
    let last_id = Arc::new(Mutex::new(query.since_id));
    let stream =
        tokio_stream::wrappers::IntervalStream::new(tokio::time::interval(Duration::from_secs(1)))
            .then(move |_| {
                let state = Arc::clone(&state);
                let last_id = Arc::clone(&last_id);
                async move {
                    let since_id = *last_id.lock().await;
                    match state.metadata.get_audit_logs(200, since_id) {
                        Ok(logs) => {
                            if let Some(max_id) = logs.iter().filter_map(|l| l.id).max() {
                                let mut last_id_guard = last_id.lock().await;
                                if last_id_guard.map(|v| max_id > v).unwrap_or(true) {
                                    *last_id_guard = Some(max_id);
                                }
                            }
                            let data =
                                serde_json::to_string(&logs).unwrap_or_else(|_| "[]".to_string());
                            Ok::<Event, Infallible>(Event::default().data(data))
                        }
                        Err(e) => Ok::<Event, Infallible>(
                            Event::default().data(format!("{{\"error\":\"{}\"}}", e)),
                        ),
                    }
                }
            });

    Sse::new(stream).keep_alive(axum::response::sse::KeepAlive::default())
}

#[derive(Deserialize)]
pub struct InternalLogRequest {
    pub uid: u32,
    pub action: String,
    pub path: String,
    pub status: i32,
    pub detail: Option<String>,
}

pub async fn post_log(
    State(state): State<Arc<ApiState>>,
    Json(req): Json<InternalLogRequest>,
) -> impl axum::response::IntoResponse {
    let entry = crate::common::audit::AuditEntry {
        id: None,
        timestamp: std::time::SystemTime::now(),
        uid: req.uid,
        gid: 1000, // Default group
        action: req.action,
        path: req.path,
        status: req.status,
        detail: req.detail,
    };

    let _ = state.metadata.log_audit(entry);
    axum::http::StatusCode::OK
}
