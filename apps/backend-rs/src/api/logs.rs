use crate::api::error::AppError;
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


#[derive(Deserialize)]
pub struct LogQuery {
    #[serde(default = "default_limit")]
    pub limit: usize,
    pub since_id: Option<i64>,
    /// Only rows older than this one (`GET /logs`; the stream is of new rows).
    pub before_id: Option<i64>,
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


/// Who may see which audit entries: admins see everything, everyone else only
/// their own actions (rows of their uid; never the system's). `None` means
/// "no filter".
fn audit_uid_filter(state: &ApiState, uid: u32) -> Option<u32> {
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
    before_id: Option<i64>,
    uid_filter: Option<u32>,
) -> Result<Vec<crate::common::audit::AuditEntry>, String> {
    let state = Arc::clone(state);
    tokio::task::spawn_blocking(move || {
        state.system.audit_logs_between(clamp_limit(limit), since_id, before_id, uid_filter)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

pub async fn get_logs(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
    Query(query): Query<LogQuery>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let uid_filter = audit_uid_filter(&state, uid);
    match load_audit_logs(&state, query.limit, query.since_id, query.before_id, uid_filter).await {
        Ok(logs) => Json(logs).into_response(),
        Err(error) => {
            AppError::internal(error).into_response()
        }
    }
}

/// The shortest time between two reads of one log stream: a burst of audit
/// batches (an ingest) is read at most this often, as the stream used to be.
const LOG_STREAM_MIN_INTERVAL: Duration = Duration::from_secs(1);

/// `GET /logs/events`: the caller's new audit rows as they are written. The
/// stream waits for the audit writer to commit a batch (`audit_written`)
/// instead of reading the table every second for every open connection, which
/// held one of the readers FUSE shares (github-issues-2-13-2026-11-24.md A5).
/// Only a read that found rows is sent; the keep-alive holds the connection.
pub async fn stream_logs(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    State(state): State<Arc<ApiState>>,
    Query(query): Query<LogQuery>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let slot = match crate::api::open_counts::take_user_stream(&state.user_streams, uid, "log-events") {
        Ok(slot) => slot,
        Err(response) => return response,
    };
    let written = state.system.audit_written();
    struct Cursor {
        state: Arc<ApiState>,
        written: tokio::sync::watch::Receiver<u64>,
        since_id: Option<i64>,
        read_at: Option<tokio::time::Instant>,
        _slot: crate::api::open_counts::OpenSlot<(u32, &'static str)>,
    }
    let cursor = Cursor { state, written, since_id: query.since_id, read_at: None, _slot: slot };
    let stream = futures::stream::unfold(cursor, move |mut cursor| async move {
        loop {
            // The first read is at once (what was written since `since_id`);
            // each later one waits for a batch, and for the interval.
            if let Some(read_at) = cursor.read_at {
                if cursor.written.changed().await.is_err() {
                    return None;
                }
                tokio::time::sleep_until(read_at + LOG_STREAM_MIN_INTERVAL).await;
            }
            cursor.written.borrow_and_update();
            cursor.read_at = Some(tokio::time::Instant::now());
            // Asked at every read, not once on connect: an admin's stream that
            // outlives the admin's rights does not go on sending every user's
            // rows (security-review-fixes-2026-10-12.md SE-30). Filtered in the
            // query, so the rows a client may not see are never read and the
            // cursor moves over its own.
            let uid_filter = audit_uid_filter(&cursor.state, uid);
            match load_audit_logs(&cursor.state, 200, cursor.since_id, None, uid_filter).await {
                Ok(logs) => {
                    if let Some(max_id) = logs.iter().filter_map(|l| l.id).max() {
                        if cursor.since_id.is_none_or(|since| max_id > since) {
                            cursor.since_id = Some(max_id);
                        }
                    }
                    if logs.is_empty() {
                        continue;
                    }
                    let data = serde_json::to_string(&logs).unwrap_or_else(|_| "[]".to_string());
                    return Some((Ok::<Event, Infallible>(Event::default().data(data)), cursor));
                }
                Err(e) => {
                    let event = Event::default().data(serde_json::json!({ "error": e }).to_string());
                    return Some((Ok::<Event, Infallible>(event), cursor));
                }
            }
        }
    });

    Sse::new(stream).keep_alive(axum::response::sse::KeepAlive::default()).into_response()
}

/// A step of the RAG index worker that failed on a file: what it writes in
/// the app's log (`fsops::ops_log`). Its other steps are diagnostics, in
/// its own journal; they used to be rows here too.
#[derive(Deserialize)]
pub struct IndexFailureRequest {
    pub step: String,
    /// What the row names: the file's path when the worker knows it.
    pub target: String,
    pub detail: String,
    /// The file: the row is its owner's (SR-34), or the system's when the
    /// file is gone.
    #[serde(default)]
    pub file_uuid: Option<String>,
}

/// Only the internal token reaches it: the row lands in a user's log.
pub async fn post_log(
    State(state): State<Arc<ApiState>>,
    Json(req): Json<IndexFailureRequest>,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    state.ops_log().content_failure("index", req.file_uuid.as_deref(), &req.step, &req.target, &req.detail);
    axum::http::StatusCode::OK.into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::audit::SYSTEM_UID;
    use crate::api::test_support::test_state;
    use tokio_stream::StreamExt;

    fn entry(uid: u32, path: &str) -> crate::common::audit::AuditEntry {
        crate::common::audit::AuditEntry::by(uid, "mount", "write", path).gid(uid)
    }

    /// SE-30: the stream asks again at every read whether the caller is an
    /// admin. One that was when it opened, and is not any more, goes on
    /// with its own rows only: a row of someone else's written after the
    /// change does not reach it.
    #[tokio::test]
    async fn a_log_stream_asks_again_whether_its_caller_is_an_admin() {
        use axum::response::IntoResponse;
        let state = test_state();
        let admin = 20_101;
        state.admins.grants().grant(admin, u64::MAX);
        let response = stream_logs(crate::api::util::AuthUid(admin), State(state.clone()), Query(LogQuery { limit: 50, since_id: None, before_id: None }))
            .await
            .into_response();
        let mut frames = response.into_body().into_data_stream();
        async fn next_frame(frames: &mut axum::body::BodyDataStream) -> String {
            let step = tokio::time::timeout(Duration::from_secs(5), frames.next()).await;
            String::from_utf8_lossy(&step.unwrap().unwrap().unwrap()).to_string()
        }

        state.system.log_audit(entry(20_102, "before-the-change")).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        let mut seen = String::new();
        while !seen.contains("before-the-change") {
            assert!(std::time::Instant::now() < deadline, "an admin's stream sends another user's row");
            seen = next_frame(&mut frames).await;
        }

        state.admins.grants().revoke(admin);
        // A frame in flight may still carry the row written before; the one
        // after the change must not carry this one.
        state.system.log_audit(entry(20_102, "after-the-change")).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while state.system.get_audit_logs(10, None, None).unwrap().len() < 2 {
            assert!(std::time::Instant::now() < deadline, "audit rows were not written");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        // The caller's own row, written after it, comes; the other user's does not.
        state.system.log_audit(entry(admin, "own-after-the-change")).unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            assert!(std::time::Instant::now() < deadline, "the caller's own row did not come");
            let frame = next_frame(&mut frames).await;
            assert!(!frame.contains("\"after-the-change\""), "a stream of a user who is no admin: {frame}");
            if frame.contains("own-after-the-change") {
                break;
            }
        }
    }

    /// A log stream reads when a batch of rows is written, not on a clock: with
    /// nothing written it sends nothing (the keep-alive holds it), and a row
    /// written later comes. One user holds only so many of them
    /// (github-issues-2-13-2026-11-24.md A5).
    #[tokio::test]
    async fn a_log_stream_waits_for_rows_and_one_user_holds_only_so_many() {
        use axum::response::IntoResponse;
        let state = test_state();
        let uid = 20_201;
        let open = || stream_logs(crate::api::util::AuthUid(uid), State(state.clone()), Query(LogQuery { limit: 50, since_id: None, before_id: None }));
        let mut frames = open().await.into_response().into_body().into_data_stream();
        assert!(
            tokio::time::timeout(Duration::from_millis(2500), frames.next()).await.is_err(),
            "a stream with nothing written sent a frame"
        );
        state.system.log_audit(entry(uid, "written-later")).unwrap();
        let frame = tokio::time::timeout(Duration::from_secs(10), frames.next()).await.unwrap().unwrap().unwrap();
        assert!(String::from_utf8_lossy(&frame).contains("written-later"));

        let mut held = Vec::new();
        for _ in 1..crate::api::open_counts::USER_STREAMS_PER_KIND {
            let response = open().await;
            assert_eq!(response.status(), axum::http::StatusCode::OK);
            held.push(response);
        }
        assert_eq!(open().await.status(), axum::http::StatusCode::TOO_MANY_REQUESTS);
        drop(held);
        assert_eq!(open().await.status(), axum::http::StatusCode::OK, "a closed stream gives its place back");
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
            state.system.log_audit(entry(uid, &format!("f{i}"))).unwrap();
        }
        // The rows are written by the store's audit thread.
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while state.system.get_audit_logs(10, None, None).unwrap().len() < 6 {
            assert!(std::time::Instant::now() < deadline, "audit rows were not written");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }

        let response = get_logs(
            crate::api::util::AuthUid(2000),
            State(state.clone()),
            Query(LogQuery {
                limit: usize::MAX,
                since_id: None,
                before_id: None,
            }),
        )
        .await;
        assert_eq!(response.status(), axum::http::StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let rows: Vec<serde_json::Value> = serde_json::from_slice(&body).unwrap();
        let paths: Vec<&str> = rows.iter().map(|row| row["full_path"].as_str().unwrap()).collect();
        assert_eq!(paths, ["f3", "f0"]);

        // Backwards from a row: still the caller's own rows only.
        let newest = rows[0]["id"].as_i64().unwrap();
        let response = get_logs(
            crate::api::util::AuthUid(2000),
            State(state.clone()),
            Query(LogQuery { limit: 50, since_id: None, before_id: Some(newest) }),
        )
        .await;
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let older: Vec<serde_json::Value> = serde_json::from_slice(&body).unwrap();
        let paths: Vec<&str> = older.iter().map(|row| row["full_path"].as_str().unwrap()).collect();
        assert_eq!(paths, ["f0"]);
    }

    /// SR-34: a worker's row about a file belongs to the file's owner, and
    /// one about a file that is gone to the system. An ordinary user sees the
    /// rows of their own files only; the admin sees all of them.
    #[tokio::test]
    async fn a_workers_row_belongs_to_the_files_owner() {
        use axum::response::IntoResponse;
        let state = test_state();
        for (ino, owner) in [(10, 1000), (11, 2000)] {
            let mut inode = crate::api::test_support::make_inode(
                ino,
                crate::common::metadata::ROOT_INODE,
                &format!("f{ino}"),
                crate::common::inode::FileKind::File,
                owner,
            );
            inode.file_uuid = format!("blob-{ino}");
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(crate::common::metadata::ROOT_INODE, &format!("f{ino}"), ino).unwrap();
        }
        for file_uuid in [Some("blob-10"), Some("blob-11"), Some("deleted"), None] {
            // What the index worker sends: the file, and no user.
            let req = IndexFailureRequest {
                step: "embed".to_string(),
                target: file_uuid.unwrap_or("worker").to_string(),
                detail: "the embedding server refused it".to_string(),
                file_uuid: file_uuid.map(str::to_string),
            };
            let response = post_log(State(state.clone()), Json(req)).await.into_response();
            assert_eq!(response.status(), axum::http::StatusCode::OK);
        }
        state.system.flush_audit();
        let seen_by = |uid: u32| {
            let state = state.clone();
            async move {
                let response = get_logs(
                    crate::api::util::AuthUid(uid),
                    State(state),
                    Query(LogQuery { limit: 50, since_id: None, before_id: None }),
                )
                .await;
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                let rows: Vec<serde_json::Value> = serde_json::from_slice(&body).unwrap();
                let mut paths: Vec<String> =
                    rows.iter().map(|row| row["full_path"].as_str().unwrap().to_string()).collect();
                paths.sort();
                paths
            }
        };
        // A file there is named by its path; one gone by what the worker
        // named it.
        assert_eq!(seen_by(1000).await, ["/f10"]);
        assert_eq!(seen_by(2000).await, ["/f11"]);
        assert_eq!(seen_by(SYSTEM_UID).await, ["/f10", "/f11", "deleted", "worker"]);
    }
}
