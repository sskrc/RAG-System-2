use crate::api::error::AppError;
use crate::api::util::answer;
use crate::services::task_queue::protocol::{
    ChildResultsQuery, ClaimAnswer, ClaimRequest, CompleteChildRequest, CompleteRequest, DepthRequest, FailRequest,
    HeartbeatRequest, ReleaseRequest, ResetWorkerRequest, SpawnChildrenRequest, WaitAnswer, WaitRequest,
};
use crate::services::task_queue::protocol::QueueClient;
use crate::stores::task_kind::TaskKind;
use crate::stores::task_queue_store::{FailedTasksToRetry, QueueCounts, QueueStatus};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{
        sse::{Event, Sse},
        IntoResponse, Response,
    },
    Json,
};
use std::{convert::Infallible, sync::Arc, time::Duration};
use tokio_stream::StreamExt;

// The worker protocol's routes (`services::task_queue::protocol`): the
// workers' router (`/api/v1/worker`) carries them, and only the internal
// token reaches it. Each is the queue's own operation, the same one the
// in-process photo index calls (`QueueClient`); what a task's end records
// for its kind is the queue's outcomes', not a handler's (AR-47). The
// read-only dashboard endpoints at the bottom (`get_queue_status` /
// `task_events`) are for admins in the browser and use the admin check
// instead.

fn done(result: Result<(), String>) -> Response {
    match result {
        Ok(()) => StatusCode::OK.into_response(),
        Err(error) => AppError::internal(error).into_response(),
    }
}

pub async fn claim_task(State(state): State<Arc<super::ApiState>>, Json(request): Json<ClaimRequest>) -> Response {
    answer(QueueClient::claim(state.task_queue.as_ref(), &request).await.map(|tasks| ClaimAnswer { tasks }))
}

pub async fn wait_for_tasks(State(state): State<Arc<super::ApiState>>, Json(request): Json<WaitRequest>) -> Response {
    answer(QueueClient::wait(state.task_queue.as_ref(), &request).await.map(|ready| WaitAnswer { ready }))
}

pub async fn task_depth(State(state): State<Arc<super::ApiState>>, Json(request): Json<DepthRequest>) -> Response {
    answer(QueueClient::depth(state.task_queue.as_ref(), &request.queue).await)
}

pub async fn complete_task(State(state): State<Arc<super::ApiState>>, Json(request): Json<CompleteRequest>) -> Response {
    done(QueueClient::complete(state.task_queue.as_ref(), &request.claim, request.ack).await)
}

/// A task that used up its retries is parked; what that says about its
/// file is recorded by the queue's outcomes (rag_index_state.rs).
pub async fn fail_task(State(state): State<Arc<super::ApiState>>, Json(request): Json<FailRequest>) -> Response {
    done(QueueClient::fail(state.task_queue.as_ref(), &request.claim, &request.failure, request.requeue).await)
}

/// Give claimed tasks back without counting an attempt: the assigned AI
/// service is unreachable, or every group the stage can use is busy. The
/// work is kept as it is until it can run.
pub async fn release_task(State(state): State<Arc<super::ApiState>>, Json(request): Json<ReleaseRequest>) -> Response {
    done(QueueClient::release(state.task_queue.as_ref(), &request.claims, request.delay_seconds).await)
}

pub async fn heartbeat_tasks(State(state): State<Arc<super::ApiState>>, Json(request): Json<HeartbeatRequest>) -> Response {
    done(QueueClient::heartbeat(state.task_queue.as_ref(), &request.claims, request.lease_seconds).await)
}

/// Called by a worker on startup so tasks and slots left over from its
/// previous incarnation are recovered at once instead of at their leases'
/// end. The ones it kept dying on are parked by the queue, and recorded
/// against their files like a failed ack, so the reconcile pass does not
/// revive them every cycle for the worker to die on again
/// (security-review-2026-10-06.md SR-35).
pub async fn reset_worker(State(state): State<Arc<super::ApiState>>, Json(request): Json<ResetWorkerRequest>) -> Response {
    done(QueueClient::reset_worker(state.task_queue.as_ref(), &request.worker_id).await)
}

pub async fn spawn_children(State(state): State<Arc<super::ApiState>>, Json(request): Json<SpawnChildrenRequest>) -> Response {
    done(QueueClient::spawn_children(state.task_queue.as_ref(), &request.parent, &request.children).await)
}

pub async fn complete_child_task(State(state): State<Arc<super::ApiState>>, Json(request): Json<CompleteChildRequest>) -> Response {
    done(QueueClient::complete_child(state.task_queue.as_ref(), &request.claim, &request.result).await)
}

pub async fn get_child_results(Query(query): Query<ChildResultsQuery>, State(state): State<Arc<super::ApiState>>) -> Response {
    answer(QueueClient::child_results(state.task_queue.as_ref(), &query.id).await)
}

/// Ensure the dashboard always sees the full queue roster (models first),
/// including queues that currently have no tasks, and who holds the
/// arbiter's resources.
fn enrich_queue_status(mut status: QueueStatus) -> QueueStatus {
    // Every kind's queue, the model stages first.
    let known: Vec<TaskKind> = TaskKind::ALL
        .into_iter()
        .filter(|kind| matches!(kind, TaskKind::Stage(_)))
        .chain(TaskKind::ALL.into_iter().filter(|kind| !matches!(kind, TaskKind::Stage(_))))
        .collect();
    let mut existing = std::mem::take(&mut status.queues);
    let mut ordered = Vec::with_capacity(existing.len().max(known.len()));
    for kind in &known {
        let entry = match existing.iter().position(|entry| entry.queue == kind.queue()) {
            Some(index) => existing.remove(index),
            None => QueueCounts {
                queue: kind.queue().to_string(),
                pending: 0,
                deferred: 0,
                running: 0,
                failed: 0,
                waiting: 0,
                oldest_pending_seconds: None,
                internal: QueueCounts::is_internal(kind.queue()),
            },
        };
        ordered.push(entry);
    }
    ordered.extend(existing);
    status.queues = ordered;
    // The media pool's load: the arbiter's (`common::arbiter::media`).
    status.resources = Some(crate::stores::task_queue_store::QueueResources { media: crate::common::arbiter::arbiter().media.snapshot() });
    status
}

/// The queue snapshot the dashboard shows, computed at most once per
/// [`QUEUE_STATUS_MAX_AGE`] however many viewers are polling, and off the
/// async threads (PA-84).
async fn queue_status_snapshot(state: &Arc<super::ApiState>) -> Result<QueueStatus, String> {
    let mut cached = state.queue_status.lock().await;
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
    let status = enrich_queue_status(status);
    *cached = Some((std::time::Instant::now(), status.clone()));
    Ok(status)
}

/// Shorter than the SSE's 2-second tick, so each tick of one viewer still
/// sees a fresh snapshot.
const QUEUE_STATUS_MAX_AGE: Duration = Duration::from_millis(1500);

/// Aggregated queue snapshot (per-queue counts, running/failed tasks, and
/// the arbiter's resources) for the dashboard queue monitor.
pub async fn get_queue_status(
    super::util::AuthUid(uid): super::util::AuthUid,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if !state.is_admin_uid(uid) {
        return AppError::forbidden("Admin only").into_response();
    }
    match queue_status_snapshot(&state).await {
        Ok(status) => Json(status).into_response(),
        Err(e) => AppError::internal(e).into_response(),
    }
}

#[derive(serde::Deserialize)]
pub struct FailedTasksQuery {
    pub queue: String,
}

/// The most parked tasks one answer lists.
const MAX_FAILED_TASKS: usize = 500;

/// `GET /tasks/failed?queue=`: the parked tasks of one queue, which the
/// snapshot above carries only the newest few of.
pub async fn get_failed_tasks(
    super::util::AuthUid(uid): super::util::AuthUid,
    State(state): State<Arc<super::ApiState>>,
    axum::extract::Query(query): axum::extract::Query<FailedTasksQuery>,
) -> impl IntoResponse {
    if !state.is_admin_uid(uid) {
        return AppError::forbidden("Admin only").into_response();
    }
    let store = Arc::clone(&state.task_queue);
    match tokio::task::spawn_blocking(move || store.failed_tasks(&query.queue, MAX_FAILED_TASKS)).await {
        Ok(Ok(tasks)) => Json(tasks).into_response(),
        Ok(Err(e)) => AppError::internal(e.to_string()).into_response(),
        Err(e) => AppError::internal(e.to_string()).into_response(),
    }
}

/// `POST /tasks/failed/retry`, `{"queue": …}` or `{"id": …}`: the parked tasks of
/// a queue, or one, are queued again; the answer says how many
/// (feature-gaps-2026-12-28.md 56). A parked `rag_index` otherwise waited for
/// the file's next edit, though what stopped it was a service that is back.
/// What is recorded of the file (`failed` for this content) does not stop the
/// run: the worker skips only a file recorded as `ok`.
pub async fn retry_failed_tasks(
    super::util::AuthUid(uid): super::util::AuthUid,
    State(state): State<Arc<super::ApiState>>,
    Json(which): Json<FailedTasksToRetry>,
) -> impl IntoResponse {
    if !state.is_admin_uid(uid) {
        return AppError::forbidden("Admin only").into_response();
    }
    match state.task_queue.retry_failed(which).await {
        Ok(retried) => {
            // The next look at the queue is of after this.
            *state.queue_status.lock().await = None;
            Json(serde_json::json!({ "retried": retried })).into_response()
        }
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

pub async fn task_events(
    super::util::AuthUid(uid): super::util::AuthUid,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let is_admin = state.is_admin_uid(uid);

    if !is_admin {
        return AppError::forbidden("Admin only").into_response();
    }
    let state_for_check = Arc::clone(&state);

    // Asked again at every tick: a stream that outlives the caller's rights
    // as an admin ends instead of going on sending every user's tasks
    // (security-review-fixes-2026-10-12.md SE-30).
    let stream =
        tokio_stream::wrappers::IntervalStream::new(tokio::time::interval(Duration::from_secs(2)))
            .take_while(move |_| state_for_check.is_admin_uid(uid))
            .map(move |_| {
                let state = Arc::clone(&state);
                async move {
                    match queue_status_snapshot(&state).await {
                        Ok(status) => {
                            Ok::<Event, Infallible>(Event::default().data(serde_json::to_string(&status).unwrap_or_default()))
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
    use crate::services::task_queue::protocol::{Ack, AckStatus};
    use crate::workers::rag_index_state::record_index_ack;

    async fn recover_worker(state: &super::super::ApiState, worker_id: &str) {
        QueueClient::reset_worker(state.task_queue.as_ref(), worker_id).await.unwrap();
    }

    async fn claim_one(state: &super::super::ApiState, queues: &[String]) -> Option<String> {
        let request = ClaimRequest {
            queues: queues.to_vec(),
            worker_id: "rag-index-worker".to_string(),
            lease_seconds: 3600,
            limit: 1,
            wait_seconds: 0,
        };
        let claimed = QueueClient::claim(state.task_queue.as_ref(), &request).await.unwrap();
        claimed.into_iter().next().map(|task| task.id)
    }

    /// SE-30: the queue's stream asks again at every tick whether the caller
    /// is an admin, and ends when it is not: it carries every user's tasks.
    #[tokio::test]
    async fn the_queue_stream_ends_when_its_caller_stops_being_an_admin() {
        let state = crate::api::test_support::test_state();
        let admin = 20_103;
        state.admins.grants().grant(admin, u64::MAX);
        let response = task_events(crate::api::util::AuthUid(admin), State(state.clone())).await.into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let mut frames = response.into_body().into_data_stream();
        let first = tokio::time::timeout(Duration::from_secs(5), frames.next()).await.unwrap();
        assert!(first.is_some(), "an admin's stream sends the queue");
        state.admins.grants().revoke(admin);
        let ended = tokio::time::timeout(Duration::from_secs(10), async {
            while let Some(frame) = frames.next().await {
                frame.unwrap();
            }
        })
        .await;
        assert!(ended.is_ok(), "the stream ended with the admin's rights");
    }

    /// PA-36 / PA-95: a skipped ack leaves no record behind; a partial one
    /// is recorded as partial, anything else as ok. An ack for a file deleted
    /// meanwhile records nothing: the state went with the file.
    #[test]
    fn an_index_ack_records_what_the_worker_said() {
        let state = crate::api::test_support::test_state();
        for (ino, uuid) in [(10, "blob-a"), (11, "blob-b"), (12, "blob-c")] {
            let mut inode = crate::api::test_support::make_inode(
                ino,
                crate::common::metadata::ROOT_INODE,
                uuid,
                crate::common::inode::FileKind::File,
                1000,
            );
            inode.file_uuid = uuid.to_string();
            state.metadata.save_inode(Arc::new(inode)).unwrap();
        }
        let recorded = |uuid: &str| {
            state.system.get_rag_index_state(uuid).unwrap().map(|row| row.status)
        };
        let ack = |status| Ack { status, indexed_version: Some(0), frames: None, unserved: Vec::new() };
        record_index_ack(state.system.as_ref(), "blob-gone", ack(AckStatus::Ok));
        assert_eq!(recorded("blob-gone"), None);
        record_index_ack(state.system.as_ref(), "blob-a", ack(AckStatus::Skipped));
        assert_eq!(recorded("blob-a"), None);
        record_index_ack(state.system.as_ref(), "blob-b", ack(AckStatus::Partial));
        assert_eq!(recorded("blob-b").as_deref(), Some("partial"));
        record_index_ack(state.system.as_ref(), "blob-c", ack(AckStatus::Ok));
        assert_eq!(recorded("blob-c").as_deref(), Some("ok"));
        state.metadata.remove_inode(12).unwrap();
        assert_eq!(recorded("blob-c"), None, "the state goes with the file");
        // An end that does not say what was read is not a success on the content the file has now
        // (sync-index-fixes-2026-12-26.md S1).
        for status in [AckStatus::Ok, AckStatus::Partial] {
            record_index_ack(state.system.as_ref(), "blob-a", Ack { indexed_version: None, ..ack(status) });
        }
        assert_eq!(recorded("blob-a"), None);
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
            inode.file_uuid = uuid.to_string();
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state
                .metadata
                .link_child(crate::common::metadata::ROOT_INODE, uuid, ino)
                .unwrap();
        }
        let task = |uuid: &str| crate::stores::task_kind::Task {
            id: TaskKind::RagIndex.file_task_id(uuid),
            kind: TaskKind::RagIndex,
            payload: serde_json::json!({"uuid": uuid, "filename": "f", "path": "/f"}),
            claim_token: String::new(),
        };
        state.task_queue.enqueue(&task("bomb")).await.unwrap();
        state.task_queue.enqueue(&task("next")).await.unwrap();
        let queues = vec![TaskKind::RagIndex.queue().to_string()];
        for _ in 0..DEFAULT_MAX_ATTEMPTS {
            assert_eq!(claim_one(&state, &queues).await.as_deref(), Some("rag_index:bomb"));
            // The worker dies; systemd starts it again.
            recover_worker(&state, "rag-index-worker").await;
        }
        let (_, _, status) = state.task_queue.peek("rag_index:bomb").unwrap().unwrap();
        assert_eq!(status, "failed");
        let recorded = state.system.get_rag_index_state("bomb").unwrap();
        assert_eq!(recorded.map(|row| row.status).as_deref(), Some("failed"));
        assert_eq!(claim_one(&state, &queues).await.as_deref(), Some("rag_index:next"));
        // A restart with an attempt left gives the task back, unrecorded.
        recover_worker(&state, "rag-index-worker").await;
        let (_, _, status) = state.task_queue.peek("rag_index:next").unwrap().unwrap();
        assert_eq!(status, "pending");
        assert!(state.system.get_rag_index_state("next").unwrap().is_none());
    }

    /// feature-gaps 56: only an admin runs parked tasks again; the snapshot
    /// shows it at once, and the file recorded as failed is indexed.
    #[tokio::test]
    async fn an_admin_runs_a_parked_task_again() {
        let state = crate::api::test_support::test_state();
        let (admin, user) = (20_104, 20_105);
        state.admins.grants().grant(admin, u64::MAX);
        let mut inode = crate::api::test_support::make_inode(
            10,
            crate::common::metadata::ROOT_INODE,
            "a",
            crate::common::inode::FileKind::File,
            1000,
        );
        inode.file_uuid = "blob-a".to_string();
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        let id = TaskKind::RagIndex.file_task_id("blob-a");
        let task = crate::stores::task_kind::Task {
            id: id.clone(),
            kind: TaskKind::RagIndex,
            payload: serde_json::json!({"uuid": "blob-a", "filename": "f", "path": "/f"}),
            claim_token: String::new(),
        };
        state.task_queue.enqueue(&task).await.unwrap();
        let queues = vec![TaskKind::RagIndex.queue().to_string()];
        claim_one(&state, &queues).await.unwrap();
        let failure = crate::stores::task_kind::StageFailure::abandoned("the service is down");
        QueueClient::fail(state.task_queue.as_ref(), &state.task_queue.claim_for_tests(&id), &failure, false).await.unwrap();
        let recorded = |status: &str| state.system.get_rag_index_state("blob-a").unwrap().is_some_and(|row| row.status == status);
        assert!(recorded("failed"));
        let failed = |status: QueueStatus| status.queues.iter().map(|queue| queue.failed).sum::<i64>();
        assert_eq!(failed(queue_status_snapshot(&state).await.unwrap()), 1);

        let retry = |uid, which: serde_json::Value| {
            retry_failed_tasks(crate::api::util::AuthUid(uid), State(state.clone()), Json(serde_json::from_value(which).unwrap()))
        };
        assert_eq!(retry(user, serde_json::json!({"id": id})).await.into_response().status(), StatusCode::FORBIDDEN);
        assert_eq!(claim_one(&state, &queues).await, None);
        let answer = retry(admin, serde_json::json!({"id": id})).await.into_response();
        let body = axum::body::to_bytes(answer.into_body(), 1024).await.unwrap();
        assert_eq!(serde_json::from_slice::<serde_json::Value>(&body).unwrap(), serde_json::json!({"retried": 1}));
        assert_eq!(failed(queue_status_snapshot(&state).await.unwrap()), 0);

        assert_eq!(claim_one(&state, &queues).await.as_deref(), Some(id.as_str()));
        QueueClient::complete(state.task_queue.as_ref(), &state.task_queue.claim_for_tests(&id), Ack { status: AckStatus::Ok, indexed_version: Some(0), frames: None, unserved: Vec::new() }).await.unwrap();
        assert!(recorded("ok"));
        // Neither, or both, is no request.
        for wrong in [serde_json::json!({}), serde_json::json!({"id": "a", "queue": "b"})] {
            assert!(serde_json::from_value::<FailedTasksToRetry>(wrong).is_err());
        }
    }

    /// AR-45・AR-47: a claim hands out a batch, waits while there is none,
    /// and an ack goes to the kind's outcomes from the queue itself.
    #[tokio::test]
    async fn a_claim_takes_a_batch_and_an_ack_records_from_the_queue() {
        let state = crate::api::test_support::test_state();
        let mut inode = crate::api::test_support::make_inode(
            10,
            crate::common::metadata::ROOT_INODE,
            "a",
            crate::common::inode::FileKind::File,
            1000,
        );
        inode.file_uuid = "blob-a".to_string();
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        for uuid in ["blob-a", "blob-b", "blob-c"] {
            let task = crate::stores::task_kind::Task {
                id: TaskKind::RagIndex.file_task_id(uuid),
                kind: TaskKind::RagIndex,
                payload: serde_json::json!({"uuid": uuid, "filename": "f", "path": "/f"}),
                claim_token: String::new(),
            };
            state.task_queue.enqueue(&task).await.unwrap();
        }
        let queues = vec![TaskKind::RagIndex.queue().to_string()];
        let request = ClaimRequest { queues: queues.clone(), worker_id: "w".into(), lease_seconds: 60, limit: 2, wait_seconds: 0 };
        let first = QueueClient::claim(state.task_queue.as_ref(), &request).await.unwrap();
        assert_eq!(first.len(), 2);
        let second = QueueClient::claim(state.task_queue.as_ref(), &request).await.unwrap();
        assert_eq!(second.len(), 1);
        let started = std::time::Instant::now();
        let empty = QueueClient::claim(state.task_queue.as_ref(), &ClaimRequest { wait_seconds: 1, ..request.clone() }).await.unwrap();
        assert!(empty.is_empty() && started.elapsed() >= Duration::from_secs(1), "it waited for work");
        assert!(!QueueClient::wait(state.task_queue.as_ref(), &WaitRequest { queues, wait_seconds: 0 }).await.unwrap());
        // The ack of blob-a's task is recorded against its file by the queue.
        let id = TaskKind::RagIndex.file_task_id("blob-a");
        QueueClient::complete(state.task_queue.as_ref(), &state.task_queue.claim_for_tests(&id), Ack { status: AckStatus::Ok, indexed_version: Some(0), frames: None, unserved: Vec::new() }).await.unwrap();
        let recorded = state.system.get_rag_index_state("blob-a").unwrap();
        assert_eq!(recorded.map(|row| row.status).as_deref(), Some("ok"));
    }

    /// metadata-architecture-fixes-2026-12-28.md M5: the end of an index task
    /// that ran while the index was made again does not say the file is
    /// indexed; the task runs once more, and that end does.
    #[tokio::test]
    async fn a_task_that_ran_through_a_rebuild_runs_once_more() {
        let state = crate::api::test_support::test_state();
        let mut inode = crate::api::test_support::make_inode(20, crate::common::metadata::ROOT_INODE, "f", crate::common::inode::FileKind::File, 1000);
        inode.file_uuid = "blob-a".into();
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        let task = crate::stores::task_kind::Task::new(
            TaskKind::RagIndex,
            TaskKind::RagIndex.file_task_id("blob-a"),
            &serde_json::json!({"uuid": "blob-a", "filename": "f", "path": "/f"}),
        );
        state.task_queue.enqueue(&task).await.unwrap();
        let queue = TaskKind::RagIndex.queue();
        let done = || Ack { status: AckStatus::Ok, indexed_version: Some(0), frames: None, unserved: Vec::new() };

        let before = state.task_queue.claim_one_for_tests(queue, "w").unwrap();
        state.system.clear_all_rag_index_state().unwrap();
        QueueClient::complete(state.task_queue.as_ref(), &before.claim(), done()).await.unwrap();
        assert!(state.system.get_rag_index_state("blob-a").unwrap().is_none());

        let after = state.task_queue.claim_one_for_tests(queue, "w").unwrap();
        QueueClient::complete(state.task_queue.as_ref(), &after.claim(), done()).await.unwrap();
        assert!(state.system.get_rag_index_state("blob-a").unwrap().is_some());
        assert!(state.task_queue.claim_one_for_tests(queue, "w").is_none());
    }
}
