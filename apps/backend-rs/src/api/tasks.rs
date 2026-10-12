use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{
        sse::{Event, Sse},
        IntoResponse,
    },
    Json,
};
use serde::Deserialize;
use std::{convert::Infallible, sync::Arc, time::Duration};
use tokio_stream::StreamExt;

use super::util::ensure_internal_request;

// Every mutating endpoint in this module is part of the worker protocol
// (claim / lease / ack) and must only be driven by trusted workers carrying
// `X-Internal-Token`. The auth middleware alone would let any logged-in user
// claim, complete or fail other users' tasks, so each handler re-checks the
// token via `ensure_internal_request`. The read-only dashboard endpoints at the
// bottom (`get_queue_status` / `get_pending_tasks` / `task_events`) are for
// admins in the browser and use the admin check instead.

const DEFAULT_CLAIM_LEASE_SECONDS: u64 = 600;
const MAX_LEASE_SECONDS: u64 = 4 * 3600;

pub async fn enqueue_task(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(task): Json<crate::workers::task_queue::Task>,
) -> axum::response::Response {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    match state.task_queue.enqueue(&task).await {
        Ok(_) => StatusCode::ACCEPTED.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct ClaimRequest {
    pub queues: Vec<String>,
    pub worker_id: String,
    #[serde(default)]
    pub lease_seconds: Option<u64>,
    /// Hold the request open for up to this many seconds while the queue is
    /// empty, instead of answering `204` straight away. Workers used to poll
    /// every 2 s, which is about 43,200 requests a day per worker while idle
    /// (remaining.md W-21).
    #[serde(default)]
    pub wait_seconds: Option<u64>,
}

/// Upper bound on how long a claim may block. Has to stay comfortably below
/// the worker's request timeout.
const MAX_CLAIM_WAIT_SECONDS: u64 = 20;
const _: () = assert!(MAX_CLAIM_WAIT_SECONDS < 30, "must stay under the worker's 30 s timeout");

/// Fallback re-check interval while a claim waits. Enqueues wake the waiter
/// through `TaskQueue::claim_or_wait`, so this only bounds how long a missed
/// signal (there should be none) or a delayed retry could sit unnoticed.
/// It used to be 250 ms of writer transactions, wake or no wake
/// (efficiency-fixes-2026-09-19.md 段 4).
const CLAIM_WAIT_POLL: std::time::Duration = std::time::Duration::from_secs(5);

pub async fn claim_task(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<ClaimRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    let lease = request
        .lease_seconds
        .unwrap_or(DEFAULT_CLAIM_LEASE_SECONDS)
        .clamp(1, MAX_LEASE_SECONDS);
    let wait = std::time::Duration::from_secs(
        request.wait_seconds.unwrap_or(0).min(MAX_CLAIM_WAIT_SECONDS),
    );
    let deadline = std::time::Instant::now() + wait;
    loop {
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        match state
            .task_queue
            .claim_or_wait(
                &request.queues,
                &request.worker_id,
                lease,
                CLAIM_WAIT_POLL.min(remaining),
            )
            .await
        {
            Ok(Some(task)) => {
                return Json(serde_json::to_value(task).unwrap_or_default()).into_response()
            }
            Ok(None) => {}
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        }
        if std::time::Instant::now() >= deadline {
            return StatusCode::NO_CONTENT.into_response();
        }
    }
}

#[derive(Deserialize)]
pub struct CompleteRequest {
    pub id: String,
    /// Size and mtime of the file *as the worker read it*. Stamping the
    /// inode's current values instead would mark a file rewritten during the
    /// run as "indexed and current" (see `record_rag_index_state`).
    #[serde(default)]
    pub indexed_size: Option<u64>,
    #[serde(default)]
    pub indexed_mtime_ns: Option<i64>,
    /// `partial`: indexed with a stage that failed (a caption, OCR or
    /// transcription that errored). Recorded as such, so the reconcile pass
    /// runs it again later rather than calling the gap current (PA-95).
    /// Anything else, or nothing, is `ok`.
    #[serde(default)]
    pub status: Option<String>,
}

pub async fn complete_task(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<CompleteRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    // Read the task before it is deleted: this is the only moment the ack
    // knows which file it was about.
    let rag_task = rag_task_target(&state, &request.id);
    match state.task_queue.complete(&request.id) {
        Ok(_requeued) => {
            match rag_task {
                Some((RagTaskKind::Index, uuid)) => record_index_ack(
                    &state,
                    &uuid,
                    request.status.as_deref(),
                    request.indexed_size.zip(request.indexed_mtime_ns),
                ),
                Some((RagTaskKind::Delete, uuid)) => {
                    let _ = state.metadata.clear_rag_index_state(&uuid);
                }
                None => {}
            }
            StatusCode::OK.into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

enum RagTaskKind {
    Index,
    Delete,
}

/// The file a `rag_index` / `rag_delete` task is about, if this task is one.
fn rag_task_target(state: &super::ApiState, task_id: &str) -> Option<(RagTaskKind, String)> {
    let (task_type, payload, _status) = state.task_queue.peek(task_id).ok().flatten()?;
    let kind = match task_type.as_str() {
        "rag_index" => RagTaskKind::Index,
        "rag_delete" => RagTaskKind::Delete,
        _ => return None,
    };
    let task: serde_json::Value = serde_json::from_str(&payload).ok()?;
    let uuid = task
        .get("payload")?
        .get("uuid")?
        .as_str()
        .filter(|uuid| !uuid.is_empty())?
        .to_string();
    Some((kind, uuid))
}

/// What an index ack records: `skipped` (AI processing was off and nothing
/// was indexed) records nothing, so the file is found again once it is on
/// (PA-36); `partial` (a stage failed) is recorded as such and retried later
/// (PA-95); anything else is `ok`.
fn record_index_ack(state: &super::ApiState, uuid: &str, status: Option<&str>, indexed: Option<(u64, i64)>) {
    match status {
        Some("skipped") => {}
        Some("partial") => record_rag_index_state(state, uuid, "partial", indexed),
        _ => record_rag_index_state(state, uuid, "ok", indexed),
    }
}

/// Stamp the file's current size and mtime against `status`, so the reconcile
/// worker can tell "indexed, and still current" from "indexed, then written
/// again" (remaining.md 3).
fn record_rag_index_state(
    state: &super::ApiState,
    uuid: &str,
    status: &str,
    indexed: Option<(u64, i64)>,
) {
    let (size, mtime_ns) = match indexed {
        Some(fingerprint) => fingerprint,
        None => {
            let Ok(Some(inode)) = state.metadata.get_inode_by_uuid(uuid) else {
                return;
            };
            let mtime_ns = inode
                .mtime
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos() as i64;
            (inode.size, mtime_ns)
        }
    };
    if let Err(error) = state
        .metadata
        .record_rag_index_state(uuid, status, size, mtime_ns)
    {
        tracing::error!(uuid, %error, "failed to record the RAG index state");
    }
}

#[derive(Deserialize)]
pub struct FailRequest {
    pub id: String,
    #[serde(default)]
    pub error: String,
    #[serde(default = "default_true")]
    pub requeue: bool,
}

fn default_true() -> bool {
    true
}

pub async fn fail_task(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<FailRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    let rag_task = rag_task_target(&state, &request.id);
    match state
        .task_queue
        .fail(&request.id, &request.error, request.requeue)
    {
        Ok(()) => {
            // A task that has used up its retries stays in the queue as
            // 'failed'. Record that against the content so the reconcile
            // worker does not queue the same doomed file every cycle — it
            // becomes eligible again only when the file is written.
            if let Some((RagTaskKind::Index, uuid)) = rag_task {
                let exhausted = state
                    .task_queue
                    .peek(&request.id)
                    .ok()
                    .flatten()
                    .map(|(_, _, status)| status == "failed")
                    .unwrap_or(false);
                if exhausted {
                    record_rag_index_state(&state, &uuid, "failed", None);
                }
            }
            StatusCode::OK.into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct ReleaseRequest {
    pub id: String,
    /// Seconds before the task becomes claimable again.
    #[serde(default)]
    pub delay_seconds: u64,
}

/// Return a claimed task to the queue without counting an attempt. Used when
/// the assigned AI service is unreachable: the work is preserved as-is until
/// the service comes back instead of burning retries or completing empty.
pub async fn release_task(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<ReleaseRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    match state.task_queue.release(&request.id, request.delay_seconds) {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct HeartbeatRequest {
    pub ids: Vec<String>,
    pub worker_id: String,
    #[serde(default)]
    pub lease_seconds: Option<u64>,
}

pub async fn heartbeat_tasks(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<HeartbeatRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    let lease = request
        .lease_seconds
        .unwrap_or(DEFAULT_CLAIM_LEASE_SECONDS)
        .clamp(1, MAX_LEASE_SECONDS);
    match state
        .task_queue
        .heartbeat(&request.ids, &request.worker_id, lease)
    {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct SlotRequest {
    /// Resource group of the chosen endpoint (admin-defined: gpu1, remote1,
    /// ...). A group is one physical resource, so its concurrency is 1.
    pub group: String,
    pub holder: String,
    #[serde(default)]
    pub lease_seconds: Option<u64>,
}

pub async fn acquire_queue_slot(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<SlotRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    let lease = request
        .lease_seconds
        .unwrap_or(DEFAULT_CLAIM_LEASE_SECONDS)
        .clamp(1, MAX_LEASE_SECONDS);
    match state
        .task_queue
        .acquire_slot(&request.group, &request.holder, 1, lease)
    {
        Ok(Some(_)) => {
            Json(serde_json::json!({"granted": true, "group": request.group})).into_response()
        }
        Ok(None) => {
            Json(serde_json::json!({"granted": false, "group": request.group})).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct WorkerResetRequest {
    pub worker_id: String,
}

/// Called by a worker on startup so tasks and slots left over from its
/// previous incarnation are recovered immediately instead of waiting for
/// lease expiry.
pub async fn reset_worker(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<WorkerResetRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    match recover_worker(&state, &request.worker_id) {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// Give a restarted worker's tasks back, and record the ones it kept dying on
/// (parked by the store for being out of attempts) against their files like a
/// failed ack, so the reconcile pass does not revive them every cycle for the
/// worker to die on again (security-review-2026-10-06.md SR-35).
fn recover_worker(state: &super::ApiState, worker_id: &str) -> Result<(), rusqlite::Error> {
    for task_id in state.task_queue.reset_worker(worker_id)? {
        if let Some((RagTaskKind::Index, uuid)) = rag_task_target(state, &task_id) {
            record_rag_index_state(state, &uuid, "failed", None);
        }
        tracing::warn!(
            task_id,
            worker = worker_id,
            "a task was parked: its worker stopped while running it on every attempt"
        );
    }
    Ok(())
}

#[derive(Deserialize)]
pub struct SpawnChildrenRequest {
    pub parent_id: String,
    pub children: Vec<SpawnChild>,
}

#[derive(Deserialize)]
pub struct SpawnChild {
    pub queue: String,
    pub task: crate::workers::task_queue::Task,
}

pub async fn spawn_children(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<SpawnChildrenRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    let children: Vec<(String, crate::workers::task_queue::Task)> = request
        .children
        .into_iter()
        .map(|child| (child.queue, child.task))
        .collect();
    match state
        .task_queue
        .spawn_children(&request.parent_id, &children)
    {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct CompleteChildRequest {
    pub id: String,
    pub result: serde_json::Value,
}

pub async fn complete_child_task(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<CompleteChildRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    match state
        .task_queue
        .complete_child(&request.id, &request.result.to_string())
    {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct ResultsQuery {
    pub id: String,
}

pub async fn get_child_results(
    headers: HeaderMap,
    axum::extract::Query(query): axum::extract::Query<ResultsQuery>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    match state.task_queue.child_results(&query.id) {
        Ok(results) => {
            let payload: Vec<serde_json::Value> = results
                .into_iter()
                .map(|(kind, result)| {
                    serde_json::json!({
                        "kind": kind,
                        "result": serde_json::from_str::<serde_json::Value>(&result)
                            .unwrap_or(serde_json::Value::Null),
                    })
                })
                .collect();
            Json(payload).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct GpuYieldRequest {
    pub group: String,
    pub holder: String,
    pub yielded: bool,
    #[serde(default)]
    pub lease_seconds: Option<u64>,
}

/// Batch workers publish a "yielded" marker while they are paused for an
/// interactive chat turn: the group slot stays held (the batch resumes
/// later), but the GPU itself is free. The chat UI subtracts yielded
/// holders from the held-slot count when deciding to leave "queue_wait".
pub async fn set_gpu_yield(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<GpuYieldRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    let group = format!("yield:{}", request.group);
    let result = if request.yielded {
        let lease = request
            .lease_seconds
            .unwrap_or(120)
            .clamp(1, MAX_LEASE_SECONDS);
        state
            .task_queue
            .acquire_slot(&group, &request.holder, u64::MAX, lease)
            .map(|_| ())
    } else {
        state.task_queue.release_slot(&group, &request.holder)
    };
    match result {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct PriorityQuery {
    #[serde(default)]
    pub group: Option<String>,
}

/// Whether an interactive priority claim (AI chat) is live for the group.
/// Batch workers poll this at item boundaries and pause while it is set.
pub async fn get_queue_priority(
    headers: HeaderMap,
    axum::extract::Query(query): axum::extract::Query<PriorityQuery>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    let group = query.group.unwrap_or_else(|| {
        let app = super::config::resolve_app_config(&state);
        crate::common::config::default_chat_group(Some(&app.ai_endpoints))
    });
    match state.task_queue.group_priority_active(&group) {
        Ok(active) => Json(serde_json::json!({"active": active, "group": group})).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn release_queue_slot(
    headers: HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<SlotRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }
    match state
        .task_queue
        .release_slot(&request.group, &request.holder)
    {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// Ensure the dashboard always sees the full queue roster (models first),
/// including queues that currently have no tasks.
fn enrich_queue_status(
    _state: &super::ApiState,
    mut status: serde_json::Value,
) -> serde_json::Value {
    // Model queues come from the canonical service registry so a new AI
    // service automatically appears in the roster; the internal pipeline
    // queues are appended after them.
    // `openai` is a service without a queue of its own: the caption queue
    // keeps its historical `tasks:ollama` name whichever provider serves it
    // (openai-compatible-chat-provider-2026-09-20.md).
    let known_queues: Vec<&str> = crate::common::config::AI_ENDPOINT_SERVICES
        .iter()
        .copied()
        .filter(|service| *service != "openai")
        .chain(["rag_index", "photo_index", "rag_delete", "rag_repath"])
        .collect();
    let existing: Vec<serde_json::Value> = status
        .get("queues")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();
    let queue_key = |entry: &serde_json::Value| {
        entry
            .get("queue")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim_start_matches("tasks:")
            .to_string()
    };
    let mut ordered: Vec<serde_json::Value> = Vec::new();
    for known in &known_queues {
        let entry = existing
            .iter()
            .find(|entry| queue_key(entry) == *known)
            .cloned()
            .unwrap_or_else(|| {
                serde_json::json!({
                    "queue": format!("tasks:{known}"),
                    "pending": 0,
                    "deferred": 0,
                    "running": 0,
                    "failed": 0,
                    "waiting": 0,
                    "oldest_pending_seconds": null,
                })
            });
        ordered.push(entry);
    }
    for entry in existing {
        if !known_queues.contains(&queue_key(&entry).as_str()) {
            ordered.push(entry);
        }
    }
    status["queues"] = serde_json::json!(ordered);
    status
}

/// The queue snapshot the dashboard shows, computed at most once per
/// [`QUEUE_STATUS_MAX_AGE`] however many viewers are polling, and off the
/// async threads (PA-84).
async fn queue_status_snapshot(state: &Arc<super::ApiState>) -> Result<serde_json::Value, String> {
    static CACHE: std::sync::OnceLock<tokio::sync::Mutex<Option<(std::time::Instant, serde_json::Value)>>> =
        std::sync::OnceLock::new();
    let mut cached = CACHE.get_or_init(Default::default).lock().await;
    if let Some((at, status)) = cached.as_ref() {
        if at.elapsed() < QUEUE_STATUS_MAX_AGE {
            return Ok(status.clone());
        }
    }
    let queue = state.task_queue.clone();
    let status = tokio::task::spawn_blocking(move || queue.queue_status())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let status = enrich_queue_status(state, status);
    *cached = Some((std::time::Instant::now(), status.clone()));
    Ok(status)
}

/// Shorter than the SSE's 2-second tick, so each tick of one viewer still
/// sees a fresh snapshot.
const QUEUE_STATUS_MAX_AGE: Duration = Duration::from_millis(1500);

/// Aggregated queue snapshot (per-queue counts, running/failed tasks, GPU
/// slots, chat priority) for the dashboard queue monitor.
pub async fn get_queue_status(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let Some(uid) = super::util::try_extract_uid(&headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if !state.is_admin_uid(uid) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"error": "Admin only"})),
        )
            .into_response();
    }
    match queue_status_snapshot(&state).await {
        Ok(status) => Json(status).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": e})),
        )
            .into_response(),
    }
}

pub async fn get_pending_tasks(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    // Basic admin check
    let Some(uid) = super::util::try_extract_uid(&headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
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
    let Some(uid) = super::util::try_extract_uid(&headers) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let is_admin = state.is_admin_uid(uid);

    if !is_admin {
        return (StatusCode::FORBIDDEN, "Admin only").into_response();
    }
    let state_for_check = Arc::clone(&state);

    // Asked again at every tick: a stream that outlives the caller's rights
    // as an admin ends instead of going on sending every user's tasks
    // (security-review-2026-10-12.md SE-30).
    let stream =
        tokio_stream::wrappers::IntervalStream::new(tokio::time::interval(Duration::from_secs(2)))
            .take_while(move |_| state_for_check.is_admin_uid(uid))
            .map(move |_| {
                let state = Arc::clone(&state);
                async move {
                    match queue_status_snapshot(&state).await {
                        Ok(status) => {
                            Ok::<Event, Infallible>(Event::default().data(status.to_string()))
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

#[cfg(test)]
mod tests {
    use super::*;

    /// SE-30: the queue's stream asks again at every tick whether the caller
    /// is an admin, and ends when it is not: it carries every user's tasks.
    #[tokio::test]
    async fn the_queue_stream_ends_when_its_caller_stops_being_an_admin() {
        let state = crate::api::test_support::test_state();
        let admin = 20_103;
        state.oidc_admin_uids.grant(admin, u64::MAX);
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", admin.to_string().parse().unwrap());
        let response = task_events(headers, State(state.clone())).await.into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let mut frames = response.into_body().into_data_stream();
        let first = tokio::time::timeout(Duration::from_secs(5), frames.next()).await.unwrap();
        assert!(first.is_some(), "an admin's stream sends the queue");
        state.oidc_admin_uids.revoke(admin);
        let ended = tokio::time::timeout(Duration::from_secs(10), async {
            while let Some(frame) = frames.next().await {
                frame.unwrap();
            }
        })
        .await;
        assert!(ended.is_ok(), "the stream ended with the admin's rights");
    }

    /// PA-36 / PA-95: a skipped ack leaves no record behind; a partial one
    /// is recorded as partial, anything else as ok.
    #[test]
    fn an_index_ack_records_what_the_worker_said() {
        let state = crate::api::test_support::test_state();
        let recorded = |uuid: &str| {
            state.metadata.get_rag_index_state(uuid).unwrap().map(|row| row.status)
        };
        record_index_ack(&state, "blob-a", Some("skipped"), Some((1, 1)));
        assert_eq!(recorded("blob-a"), None);
        record_index_ack(&state, "blob-b", Some("partial"), Some((1, 1)));
        assert_eq!(recorded("blob-b").as_deref(), Some("partial"));
        record_index_ack(&state, "blob-c", None, Some((1, 1)));
        assert_eq!(recorded("blob-c").as_deref(), Some("ok"));
    }

    /// SR-35: a file the index worker dies on is claimed at most
    /// `DEFAULT_MAX_ATTEMPTS` times. The restart after the last one parks it,
    /// records it as failed (so the reconcile pass leaves it until it is
    /// written again) and the next file is claimed.
    #[tokio::test]
    async fn a_file_the_worker_keeps_dying_on_is_parked_and_recorded() {
        use crate::stores::task_queue_store::DEFAULT_MAX_ATTEMPTS;
        let state = crate::api::test_support::test_state();
        for (ino, uuid) in [(10, "bomb"), (11, "next")] {
            let mut inode = crate::api::test_support::make_inode(
                ino,
                crate::common::metadata::ROOT_INODE,
                uuid,
                crate::common::inode::FileKind::File,
                1000,
            );
            inode.file_uuid = Some(uuid.to_string());
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state
                .metadata
                .link_child(crate::common::metadata::ROOT_INODE, uuid, ino)
                .unwrap();
        }
        let task = |uuid: &str| crate::workers::task_queue::Task {
            id: crate::workers::task_queue::rag_index_task_id(uuid),
            task_type: "rag_index".to_string(),
            payload: serde_json::json!({"uuid": uuid, "filename": "f", "path": "/f"}),
        };
        state.task_queue.enqueue(&task("bomb")).await.unwrap();
        state.task_queue.enqueue(&task("next")).await.unwrap();
        let queues = vec!["tasks:rag_index".to_string()];
        for _ in 0..DEFAULT_MAX_ATTEMPTS {
            let claimed = state.task_queue.claim(&queues, "rag-index-worker", 3600).unwrap();
            assert_eq!(claimed.unwrap().id, "rag_index:bomb");
            // The worker dies; systemd starts it again.
            recover_worker(&state, "rag-index-worker").unwrap();
        }
        let (_, _, status) = state.task_queue.peek("rag_index:bomb").unwrap().unwrap();
        assert_eq!(status, "failed");
        let recorded = state.metadata.get_rag_index_state("bomb").unwrap();
        assert_eq!(recorded.map(|row| row.status).as_deref(), Some("failed"));
        let claimed = state.task_queue.claim(&queues, "rag-index-worker", 3600).unwrap();
        assert_eq!(claimed.unwrap().id, "rag_index:next");
        // A restart with an attempt left gives the task back, unrecorded.
        recover_worker(&state, "rag-index-worker").unwrap();
        let (_, _, status) = state.task_queue.peek("rag_index:next").unwrap().unwrap();
        assert_eq!(status, "pending");
        assert!(state.metadata.get_rag_index_state("next").unwrap().is_none());
    }

    /// The wait is what turns 2 s polling into one held request
    /// (remaining.md W-21), and it has to stay under the worker's request
    /// timeout however large a value a caller sends.
    #[test]
    fn claim_wait_is_clamped_and_defaults_to_not_waiting() {
        let parse = |json: &str| -> std::time::Duration {
            let request: ClaimRequest = serde_json::from_str(json).unwrap();
            std::time::Duration::from_secs(
                request.wait_seconds.unwrap_or(0).min(MAX_CLAIM_WAIT_SECONDS),
            )
        };
        let base = r#""queues":["q"],"worker_id":"w""#;
        // Absent: answer immediately, as before.
        assert_eq!(parse(&format!("{{{base}}}")), std::time::Duration::ZERO);
        assert_eq!(
            parse(&format!("{{{base},\"wait_seconds\":0}}")),
            std::time::Duration::ZERO
        );
        assert_eq!(
            parse(&format!("{{{base},\"wait_seconds\":5}}")),
            std::time::Duration::from_secs(5)
        );
        // Clamped, so a caller cannot hold a request past its own timeout.
        assert_eq!(
            parse(&format!("{{{base},\"wait_seconds\":9999}}")),
            std::time::Duration::from_secs(MAX_CLAIM_WAIT_SECONDS)
        );
    }
}
