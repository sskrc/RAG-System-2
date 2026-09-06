use crate::api::ApiState;
use axum::{
    extract::{Query, State},
    http::HeaderMap,
    response::sse::{Event, Sse},
    Json,
};
use serde::Deserialize;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Mutex;
use tokio_stream::StreamExt;

use super::util::{ensure_internal_request, extract_uid};

#[derive(Deserialize)]
pub struct LogQuery {
    #[serde(default = "default_limit")]
    pub limit: usize,
    pub since_id: Option<i64>,
}

fn default_limit() -> usize {
    50
}

/// Who may see which audit entries: admins see everything, everyone else only
/// their own actions. `None` means "no filter".
fn audit_uid_filter(state: &ApiState, headers: &HeaderMap) -> Option<u32> {
    let uid = extract_uid(headers);
    if state.is_admin_uid(uid) {
        None
    } else {
        Some(uid)
    }
}

fn load_audit_logs(
    state: &ApiState,
    limit: usize,
    since_id: Option<i64>,
    uid_filter: Option<u32>,
) -> Result<Vec<crate::common::audit::AuditEntry>, Box<dyn std::error::Error + Send + Sync>> {
    let mut logs = state.metadata.get_audit_logs(limit, since_id)?;
    if let Some(uid) = uid_filter {
        logs.retain(|entry| entry.uid == uid);
    }
    Ok(logs)
}

pub async fn get_logs(
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
    Query(query): Query<LogQuery>,
) -> Json<Vec<crate::common::audit::AuditEntry>> {
    let uid_filter = audit_uid_filter(&state, &headers);
    let logs = load_audit_logs(&state, query.limit, query.since_id, uid_filter).unwrap_or_default();
    Json(logs)
}

pub async fn stream_logs(
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
    Query(query): Query<LogQuery>,
) -> Sse<impl tokio_stream::Stream<Item = Result<Event, Infallible>>> {
    let uid_filter = audit_uid_filter(&state, &headers);
    let last_id = Arc::new(Mutex::new(query.since_id));
    let stream =
        tokio_stream::wrappers::IntervalStream::new(tokio::time::interval(Duration::from_secs(1)))
            .then(move |_| {
                let state = Arc::clone(&state);
                let last_id = Arc::clone(&last_id);
                async move {
                    let since_id = *last_id.lock().await;
                    // Advance the cursor over *all* rows (not just the visible ones)
                    // so a filtered client does not re-poll the same hidden rows.
                    match state.metadata.get_audit_logs(200, since_id) {
                        Ok(mut logs) => {
                            if let Some(max_id) = logs.iter().filter_map(|l| l.id).max() {
                                let mut last_id_guard = last_id.lock().await;
                                if last_id_guard.map(|v| max_id > v).unwrap_or(true) {
                                    *last_id_guard = Some(max_id);
                                }
                            }
                            if let Some(uid) = uid_filter {
                                logs.retain(|entry| entry.uid == uid);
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

/// Workers append audit rows on behalf of a user. Because the request names an
/// arbitrary `uid`, only trusted callers (internal token) may use it.
pub async fn post_log(
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
    Json(req): Json<InternalLogRequest>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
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
    axum::http::StatusCode::OK.into_response()
}
