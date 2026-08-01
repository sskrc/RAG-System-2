use axum::{
    extract::State,
    http::StatusCode,
    response::{
        sse::{Event, Sse},
        IntoResponse,
    },
    Json,
};
use serde::Deserialize;
use std::{convert::Infallible, sync::Arc, time::Duration};
use tokio_stream::StreamExt;

use crate::common::config::parse_endpoint_list;
use crate::task_queue::{group_slot_limit, parse_queue_groups};

const DEFAULT_CLAIM_LEASE_SECONDS: u64 = 600;
const MAX_LEASE_SECONDS: u64 = 4 * 3600;

pub async fn enqueue_task(
    State(state): State<Arc<super::ApiState>>,
    Json(task): Json<crate::task_queue::Task>,
) -> Result<StatusCode, (StatusCode, String)> {
    match state.task_queue.enqueue(&task).await {
        Ok(_) => Ok(StatusCode::ACCEPTED),
        Err(e) => Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
    }
}

#[derive(Deserialize)]
pub struct ClaimRequest {
    pub queues: Vec<String>,
    pub worker_id: String,
    #[serde(default)]
    pub lease_seconds: Option<u64>,
}

pub async fn claim_task(
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<ClaimRequest>,
) -> impl IntoResponse {
    let lease = request
        .lease_seconds
        .unwrap_or(DEFAULT_CLAIM_LEASE_SECONDS)
        .clamp(1, MAX_LEASE_SECONDS);
    match state
        .task_queue
        .claim(&request.queues, &request.worker_id, lease)
    {
        Ok(Some(task)) => Json(serde_json::to_value(task).unwrap_or_default()).into_response(),
        Ok(None) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct CompleteRequest {
    pub id: String,
}

pub async fn complete_task(
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<CompleteRequest>,
) -> impl IntoResponse {
    match state.task_queue.complete(&request.id) {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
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
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<FailRequest>,
) -> impl IntoResponse {
    match state
        .task_queue
        .fail(&request.id, &request.error, request.requeue)
    {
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
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<HeartbeatRequest>,
) -> impl IntoResponse {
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
    /// Queue name without the "tasks:" prefix (e.g. "rag_index"). The
    /// backend maps it to its concurrency group and applies the group limit,
    /// so consumers do not need to know the group configuration.
    pub queue: String,
    pub holder: String,
    #[serde(default)]
    pub lease_seconds: Option<u64>,
}

fn resolve_queue_group(state: &super::ApiState, queue: &str) -> Option<String> {
    let app = super::config::resolve_app_config(state);
    let groups = parse_queue_groups(&app.ai_queue_groups);
    groups
        .get(queue.trim().trim_start_matches("tasks:"))
        .cloned()
}

pub async fn acquire_queue_slot(
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<SlotRequest>,
) -> impl IntoResponse {
    let lease = request
        .lease_seconds
        .unwrap_or(DEFAULT_CLAIM_LEASE_SECONDS)
        .clamp(1, MAX_LEASE_SECONDS);
    let Some(group) = resolve_queue_group(&state, &request.queue) else {
        // Ungrouped queues run unrestricted.
        return Json(serde_json::json!({"granted": true, "group": null, "slot": 0})).into_response();
    };
    let app = super::config::resolve_app_config(&state);
    let limit = group_slot_limit(&group, app.ai_gpu_concurrency);
    match state
        .task_queue
        .acquire_slot(&group, &request.holder, limit, lease)
    {
        Ok(Some(slot)) => Json(
            serde_json::json!({"granted": true, "group": group, "slot": slot}),
        )
        .into_response(),
        Ok(None) => {
            Json(serde_json::json!({"granted": false, "group": group})).into_response()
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
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<WorkerResetRequest>,
) -> impl IntoResponse {
    match state.task_queue.reset_worker(&request.worker_id) {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

#[derive(Deserialize)]
pub struct SpawnChildrenRequest {
    pub parent_id: String,
    pub children: Vec<SpawnChild>,
}

#[derive(Deserialize)]
pub struct SpawnChild {
    pub queue: String,
    pub task: crate::task_queue::Task,
}

pub async fn spawn_children(
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<SpawnChildrenRequest>,
) -> impl IntoResponse {
    let children: Vec<(String, crate::task_queue::Task)> = request
        .children
        .into_iter()
        .map(|child| (child.queue, child.task))
        .collect();
    match state.task_queue.spawn_children(&request.parent_id, &children) {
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
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<CompleteChildRequest>,
) -> impl IntoResponse {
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
    axum::extract::Query(query): axum::extract::Query<ResultsQuery>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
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
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<GpuYieldRequest>,
) -> impl IntoResponse {
    let group = format!("yield:{}", crate::task_queue::GPU_GROUP);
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
    axum::extract::Query(query): axum::extract::Query<PriorityQuery>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let group = query
        .group
        .unwrap_or_else(|| crate::task_queue::GPU_GROUP.to_string());
    match state.task_queue.group_priority_active(&group) {
        Ok(active) => Json(serde_json::json!({"active": active, "group": group})).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn release_queue_slot(
    State(state): State<Arc<super::ApiState>>,
    Json(request): Json<SlotRequest>,
) -> impl IntoResponse {
    let Some(group) = resolve_queue_group(&state, &request.queue) else {
        return StatusCode::OK.into_response();
    };
    match state.task_queue.release_slot(&group, &request.holder) {
        Ok(()) => StatusCode::OK.into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

/// Annotate the raw store snapshot with configuration-derived context:
/// which concurrency group each queue belongs to, and which Ollama /
/// AI-worker endpoint each occupied slot resolves to (multi-backend
/// visibility on the dashboard).
fn enrich_queue_status(state: &super::ApiState, mut status: serde_json::Value) -> serde_json::Value {
    let app = super::config::resolve_app_config(state);
    let ollama_endpoints = parse_endpoint_list(&app.ollama_base_url);
    let worker_endpoints = parse_endpoint_list(&app.ai_worker_urls);
    let groups = parse_queue_groups(&app.ai_queue_groups);

    if let Some(slots) = status.get_mut("slots").and_then(serde_json::Value::as_array_mut) {
        for slot in slots {
            let index = slot.get("slot").and_then(serde_json::Value::as_u64).unwrap_or(0) as usize;
            if !ollama_endpoints.is_empty() {
                // Batch slots fill the Ollama list from the END (chat owns
                // the first endpoint) — mirror the worker-side selection.
                let count = ollama_endpoints.len();
                slot["ollama_endpoint"] =
                    serde_json::json!(ollama_endpoints[count - 1 - (index % count)]);
            }
            if !worker_endpoints.is_empty() {
                slot["ai_worker_endpoint"] =
                    serde_json::json!(worker_endpoints[index % worker_endpoints.len()]);
            }
        }
    }
    // Always show the full queue roster (models first), including queues
    // that currently have no tasks.
    const KNOWN_QUEUES: &[&str] = &[
        "ollama",
        "yomitoku",
        "whisper",
        "face",
        "clip",
        "rag_index",
        "photo_index",
        "rag_delete",
    ];
    let existing: Vec<serde_json::Value> = status
        .get("queues")
        .and_then(serde_json::Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut ordered: Vec<serde_json::Value> = Vec::new();
    let queue_key = |entry: &serde_json::Value| {
        entry
            .get("queue")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim_start_matches("tasks:")
            .to_string()
    };
    for known in KNOWN_QUEUES {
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
        if !KNOWN_QUEUES.contains(&queue_key(&entry).as_str()) {
            ordered.push(entry);
        }
    }
    for queue in &mut ordered {
        let name = queue_key(queue);
        queue["group"] = serde_json::json!(groups.get(&name));
    }
    status["queues"] = serde_json::json!(ordered);
    status["endpoints"] = serde_json::json!({
        "ollama": ollama_endpoints,
        "ai_worker": worker_endpoints,
    });
    status
}

/// Aggregated queue snapshot (per-queue counts, running/failed tasks, GPU
/// slots, chat priority) for the dashboard queue monitor.
pub async fn get_queue_status(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let uid_str = headers
        .get("X-User-ID")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("1000");
    let uid: u32 = uid_str.parse().unwrap_or(1000);
    if !state.is_admin_uid(uid) {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"error": "Admin only"})),
        )
            .into_response();
    }
    match state.task_queue.queue_status() {
        Ok(status) => Json(enrich_queue_status(&state, status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": e.to_string()})),
        )
            .into_response(),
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
                    match state.task_queue.queue_status() {
                        Ok(status) => {
                            let data = enrich_queue_status(&state, status).to_string();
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
