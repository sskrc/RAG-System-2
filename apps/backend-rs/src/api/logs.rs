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

/// The most rows one request reads. The log view asks for 50 and then 100 at
/// a time; without a ceiling `limit=18446744073709551615` read every audit row
/// into memory (security-review-2026-10-06.md SR-13).
const MAX_LOG_LIMIT: usize = 1000;

fn clamp_limit(limit: usize) -> usize {
    limit.clamp(1, MAX_LOG_LIMIT)
}

/// The owner of audit rows no user is behind (a worker's run on a file that
/// is gone, a worker's own failure). uid 0 is an admin, and no one logs in as
/// it (SR-8), so these rows reach admins only.
pub(crate) const SYSTEM_AUDIT_UID: u32 = 0;

/// Who may see which audit entries: admins see everything, everyone else only
/// their own actions (rows of their uid; never the system's). `None` means
/// "no filter".
fn audit_uid_filter(state: &ApiState, headers: &HeaderMap) -> Option<u32> {
    let uid = extract_uid(headers);
    if state.is_admin_uid(uid) {
        None
    } else {
        Some(uid)
    }
}

/// Off the async workers: the read holds one of the store's few reader
/// connections, which FUSE reads from too.
async fn load_audit_logs(
    state: &Arc<ApiState>,
    limit: usize,
    since_id: Option<i64>,
    uid_filter: Option<u32>,
) -> Result<Vec<crate::common::audit::AuditEntry>, String> {
    let state = Arc::clone(state);
    tokio::task::spawn_blocking(move || {
        state
            .metadata
            .get_audit_logs(clamp_limit(limit), since_id, uid_filter)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub async fn get_logs(
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
    Query(query): Query<LogQuery>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let uid_filter = audit_uid_filter(&state, &headers);
    match load_audit_logs(&state, query.limit, query.since_id, uid_filter).await {
        Ok(logs) => Json(logs).into_response(),
        Err(error) => {
            (axum::http::StatusCode::INTERNAL_SERVER_ERROR, error).into_response()
        }
    }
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
                    // Filtered in the query, so the rows a client may not see
                    // are never read and the cursor moves over its own.
                    match load_audit_logs(&state, 200, since_id, uid_filter).await {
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
                            Event::default().data(serde_json::json!({ "error": e }).to_string()),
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
    /// The file the row is about. When given, the row belongs to the file's
    /// owner, whatever `uid` says.
    #[serde(default)]
    pub file_uuid: Option<String>,
}

/// Whose row a worker's log entry becomes: the owner of the file it names,
/// or the system's when that file is gone. The index worker used to write
/// every row as uid 1000, and a user with that uid saw every user's file
/// names and paths in their log (security-review-2026-10-06.md SR-34).
fn audit_row_uid(state: &ApiState, req: &InternalLogRequest) -> u32 {
    match req.file_uuid.as_deref().filter(|uuid| !uuid.is_empty()) {
        Some(uuid) => match state.metadata.get_inode_by_uuid(uuid) {
            Ok(Some(inode)) => inode.owner_uid,
            _ => SYSTEM_AUDIT_UID,
        },
        None => req.uid,
    }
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
        uid: audit_row_uid(&state, &req),
        gid: 1000, // Default group
        action: req.action,
        path: req.path,
        status: req.status,
        detail: req.detail,
    };

    let _ = state.metadata.log_audit(entry);
    axum::http::StatusCode::OK.into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_support::test_state;

    fn entry(uid: u32, path: &str) -> crate::common::audit::AuditEntry {
        crate::common::audit::AuditEntry {
            id: None,
            timestamp: std::time::SystemTime::now(),
            uid,
            gid: uid,
            action: "WRITE".to_string(),
            path: path.to_string(),
            status: 0,
            detail: None,
        }
    }

    /// SR-13: an ordinary user's request reads its own rows only, however
    /// large a limit it asks for, and the limit is cut to 1..=1000.
    #[tokio::test]
    async fn an_ordinary_users_log_request_is_limited_and_filtered() {
        assert_eq!(clamp_limit(usize::MAX), MAX_LOG_LIMIT);
        assert_eq!(clamp_limit(0), 1);
        assert_eq!(clamp_limit(50), 50);

        let state = test_state();
        for i in 0..6 {
            let uid = if i % 3 == 0 { 2000 } else { 3000 };
            state.metadata.log_audit(entry(uid, &format!("f{i}"))).unwrap();
        }
        // The rows are written by the store's audit thread.
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while state.metadata.get_audit_logs(10, None, None).unwrap().len() < 6 {
            assert!(std::time::Instant::now() < deadline, "audit rows were not written");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }

        let mut headers = HeaderMap::new();
        headers.insert("X-User-ID", "2000".parse().unwrap());
        let response = get_logs(
            headers,
            State(state.clone()),
            Query(LogQuery {
                limit: usize::MAX,
                since_id: None,
            }),
        )
        .await;
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let rows: Vec<serde_json::Value> = serde_json::from_slice(&body).unwrap();
        let paths: Vec<&str> = rows.iter().map(|row| row["path"].as_str().unwrap()).collect();
        assert_eq!(paths, ["f3", "f0"]);
    }

    /// SR-34: a worker's row about a file belongs to the file's owner, and
    /// one about a file that is gone to the system. An ordinary user sees the
    /// rows of their own files only; the admin sees all of them.
    #[tokio::test]
    async fn a_workers_row_belongs_to_the_files_owner() {
        let state = test_state();
        for (ino, owner) in [(10, 1000), (11, 2000)] {
            let mut inode = crate::api::test_support::make_inode(
                ino,
                crate::common::metadata::ROOT_INODE,
                &format!("f{ino}"),
                crate::common::inode::FileKind::File,
                owner,
            );
            inode.file_uuid = Some(format!("blob-{ino}"));
            state.metadata.save_inode(Arc::new(inode)).unwrap();
        }
        let request = |file_uuid: Option<&str>| InternalLogRequest {
            // What the index worker sends: the system, and the file.
            uid: SYSTEM_AUDIT_UID,
            action: "INDEXED".to_string(),
            path: file_uuid.unwrap_or("worker").to_string(),
            status: 0,
            detail: None,
            file_uuid: file_uuid.map(str::to_string),
        };
        assert_eq!(audit_row_uid(&state, &request(Some("blob-10"))), 1000);
        assert_eq!(audit_row_uid(&state, &request(Some("blob-11"))), 2000);
        assert_eq!(audit_row_uid(&state, &request(Some("deleted"))), SYSTEM_AUDIT_UID);
        assert_eq!(audit_row_uid(&state, &request(None)), SYSTEM_AUDIT_UID);
        // A caller that names a user and no file keeps its uid.
        let named = InternalLogRequest { uid: 3000, ..request(None) };
        assert_eq!(audit_row_uid(&state, &named), 3000);

        for file_uuid in [Some("blob-10"), Some("blob-11"), Some("deleted"), None] {
            let req = request(file_uuid);
            let mut row = entry(audit_row_uid(&state, &req), &req.path);
            row.action = req.action;
            state.metadata.log_audit(row).unwrap();
        }
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while state.metadata.get_audit_logs(10, None, None).unwrap().len() < 4 {
            assert!(std::time::Instant::now() < deadline, "audit rows were not written");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let seen_by = |uid: u32| {
            let state = state.clone();
            async move {
                let mut headers = HeaderMap::new();
                headers.insert("X-User-ID", uid.to_string().parse().unwrap());
                let response = get_logs(
                    headers,
                    State(state),
                    Query(LogQuery { limit: 50, since_id: None }),
                )
                .await;
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                let rows: Vec<serde_json::Value> = serde_json::from_slice(&body).unwrap();
                let mut paths: Vec<String> =
                    rows.iter().map(|row| row["path"].as_str().unwrap().to_string()).collect();
                paths.sort();
                paths
            }
        };
        assert_eq!(seen_by(1000).await, ["blob-10"]);
        assert_eq!(seen_by(2000).await, ["blob-11"]);
        assert_eq!(seen_by(SYSTEM_AUDIT_UID).await, ["blob-10", "blob-11", "deleted", "worker"]);
    }
}
