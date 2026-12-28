pub mod protocol;

use std::collections::HashSet;
use std::future::Future;
use std::sync::Arc;

use crate::stores::task_queue_store::{Claimed, FailedTask, FinishedTask, TaskQueueStore};
use crate::stores::task_kind::{Claim, StageFailure, StageReport, Task, TaskKind};
use protocol::{Ack, ChildResult, ClaimRequest, QueueClient, QueueResult, WaitRequest};

/// What a task's end means beyond the queue, by kind. The queue is generic;
/// what a `rag_index` task's end says about its file is not, and lives with
/// the kind ([`crate::workers::rag_index_state::RagIndexOutcomes`]).
///
/// Every way a top-level task ends reaches one of these, from the queue
/// itself: an ack ([`Self::completed`], with what the worker said), and a
/// task parked as `failed` ([`Self::failed`]), the ones the queue decides
/// on its own included — a claim finding it out of attempts, a lease that
/// kept expiring, a worker's restart. The completions used to be recorded
/// by the HTTP ack handler, matching the kind by its name, and a task the
/// in-process photo index finished recorded nothing (AR-47).
pub trait TaskOutcomes: Send + Sync {
    fn completed(&self, task: &FinishedTask, ack: Ack);
    fn failed(&self, task: &FailedTask);
}

/// Durable task queue facade shared by API handlers and in-process workers.
/// All state lives in SQLite (see `TaskQueueStore`), so tasks survive
/// crashes and forced reboots. A worker's operations are its
/// [`QueueClient`] implementation's.
pub struct TaskQueue {
    parts: Arc<Parts>,
}

/// What an operation works on. One runs off the async runtime's threads
/// ([`TaskQueue::run`]) and to its end whether or not its caller still waits,
/// so the outcomes it records and the wake-up it gives are part of it.
struct Parts {
    store: Arc<TaskQueueStore>,
    outcomes: Arc<dyn TaskOutcomes>,
    /// Woken whenever a row may have become claimable (enqueue, release,
    /// retry, child completion, rerun). Consumers wait on it instead of
    /// polling `claim()` — the API long-poll used to run a writer
    /// transaction every 250 ms while idle (efficiency-fixes-2026-09-19.md 段 4).
    work_available: tokio::sync::Notify,
}

/// Run `ready` until it answers, or until `wait_seconds` (at most
/// [`protocol::MAX_WAIT_SECONDS`]) have passed, looking again whenever
/// `signal` is woken and every [`CLAIM_RECHECK`] regardless. The waiter is
/// registered before each look, so a signal between the two is not missed.
async fn wait_until<T, F>(
    signal: &tokio::sync::Notify,
    wait_seconds: u64,
    mut ready: impl FnMut(bool) -> F,
) -> Result<T, rusqlite::Error>
where
    F: Future<Output = Result<Option<T>, rusqlite::Error>>,
{
    let deadline = tokio::time::Instant::now()
        + std::time::Duration::from_secs(wait_seconds.min(protocol::MAX_WAIT_SECONDS));
    loop {
        let notified = signal.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let last = tokio::time::Instant::now() >= deadline;
        if let Some(answer) = ready(last).await? {
            return Ok(answer);
        }
        let recheck = (tokio::time::Instant::now() + CLAIM_RECHECK).min(deadline);
        tokio::select! {
            _ = &mut notified => {}
            _ = tokio::time::sleep_until(recheck) => {}
        }
    }
}

/// Tasks a claim took, on their way to who asked. The claim runs on its own
/// thread, so a request given up meanwhile has nobody to hand them to: they go
/// back to the queue here, without an attempt spent, instead of waiting for
/// their lease to run out.
struct HandOver {
    parts: Arc<Parts>,
    tasks: Vec<Task>,
}

impl HandOver {
    fn take(mut self) -> Vec<Task> {
        std::mem::take(&mut self.tasks)
    }
}

impl Drop for HandOver {
    fn drop(&mut self) {
        if self.tasks.is_empty() {
            return;
        }
        for task in &self.tasks {
            if let Err(error) = self.parts.store.release(&task.claim(), 0) {
                tracing::warn!(task_id = task.id, %error, "a claimed task nobody waits for could not be given back");
            }
        }
        self.parts.signal_work();
    }
}

impl Parts {
    fn signal_work(&self) {
        self.work_available.notify_waiters();
    }

    fn report_failed(&self, failed: &[FailedTask]) {
        for task in failed {
            tracing::warn!(task_id = task.id, kind = ?task.kind, "a task was parked as failed");
            self.outcomes.failed(task);
        }
    }

    fn handed_out(&self, claimed: Claimed) -> Vec<Task> {
        self.report_failed(&claimed.failed);
        claimed.tasks
    }

    /// Acknowledge a task with what the worker says of it; its kind's
    /// outcomes record that ([`TaskOutcomes::completed`]). `true` means the
    /// task was re-queued once because a newer enqueue arrived while it ran.
    /// A report of a run that no longer holds the task says nothing of it.
    fn finish(&self, claim: &Claim, ack: Ack) -> Result<bool, rusqlite::Error> {
        let Some(finished) = self.store.complete(claim)? else {
            return Ok(false);
        };
        self.outcomes.completed(&finished, ack);
        if finished.requeued {
            self.signal_work();
        }
        Ok(finished.requeued)
    }
}

impl TaskQueue {
    pub fn new(store: Arc<TaskQueueStore>, outcomes: Arc<dyn TaskOutcomes>) -> Self {
        Self {
            parts: Arc::new(Parts {
                store,
                outcomes,
                work_available: tokio::sync::Notify::new(),
            }),
        }
    }

    /// `work` on a thread that may block: every operation is SQLite, and most
    /// wait for the shared writer.
    async fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce(&Arc<Parts>) -> Result<T, rusqlite::Error> + Send + 'static,
    ) -> Result<T, rusqlite::Error> {
        let parts = Arc::clone(&self.parts);
        match tokio::task::spawn_blocking(move || work(&parts)).await {
            Ok(done) => done,
            Err(error) if error.is_panic() => std::panic::resume_unwind(error.into_panic()),
            // The runtime is shutting down.
            Err(error) => Err(rusqlite::Error::ToSqlConversionFailure(Box::new(error))),
        }
    }

    pub async fn enqueue(&self, task: &Task) -> Result<(), rusqlite::Error> {
        let task = task.clone();
        self.run(move |parts| {
            parts.store.enqueue(&task)?;
            parts.signal_work();
            Ok(())
        })
        .await
    }

    #[cfg(test)]
    /// See [`TaskQueueStore::enqueue_with_outcome`].
    pub fn enqueue_with_outcome(
        &self,
        task: &Task,
    ) -> Result<crate::stores::task_queue_store::EnqueueOutcome, rusqlite::Error> {
        let outcome = self.parts.store.enqueue_with_outcome(task)?;
        self.parts.signal_work();
        Ok(outcome)
    }

    /// See [`TaskQueueStore::is_active`].
    #[cfg(test)]
    pub fn is_active(&self, task_id: &str) -> Result<bool, rusqlite::Error> {
        self.parts.store.is_active(task_id)
    }

    /// See [`TaskQueueStore::active_ids`]. Blocks on the database.
    pub fn active_ids(&self, kind: TaskKind) -> Result<HashSet<String>, rusqlite::Error> {
        self.parts.store.active_ids(kind)
    }

    /// See [`TaskQueueStore::peek`].
    #[cfg(test)]
    pub fn peek(&self, task_id: &str) -> Result<Option<(String, String, String)>, rusqlite::Error> {
        self.parts.store.peek(task_id)
    }

    #[cfg(test)]
    pub async fn list_pending_tasks(&self) -> Result<Vec<Task>, rusqlite::Error> {
        self.parts.store.list_active()
    }

    /// [`Parts::finish`] for a test that looks at the re-queue.
    #[cfg(test)]
    pub fn finish_for_tests(&self, claim: &Claim, ack: Ack) -> Result<bool, rusqlite::Error> {
        self.parts.finish(claim, ack)
    }

    /// The run a task was last handed to.
    #[cfg(test)]
    pub fn claim_for_tests(&self, task_id: &str) -> Claim {
        self.parts.store.claim_for_tests(task_id)
    }

    /// The first task of `queue` for `worker`, now.
    #[cfg(test)]
    pub fn claim_one_for_tests(&self, queue: &str, worker: &str) -> Option<Task> {
        let claimed = self.parts.store.claim(&[queue.to_string()], worker, 60).unwrap();
        self.parts.handed_out(claimed).into_iter().next()
    }

    /// Blocks on the database, as [`Self::failed_tasks`] does.
    pub fn queue_status(&self) -> Result<crate::stores::task_queue_store::QueueStatus, rusqlite::Error> {
        self.parts.store.queue_status()
    }

    /// Blocks on the database, as [`Self::failed_tasks`] does.
    pub fn newest_active_ids(&self, kind: TaskKind, limit: usize) -> Result<Vec<String>, rusqlite::Error> {
        self.parts.store.newest_active_ids(kind, limit)
    }

    /// Parked tasks queued again; how many ([`TaskQueueStore::retry_failed`]).
    pub async fn retry_failed(&self, which: crate::stores::task_queue_store::FailedTasksToRetry) -> Result<usize, rusqlite::Error> {
        self.run(move |parts| {
            let retried = parts.store.retry_failed(&which)?;
            if retried > 0 {
                parts.signal_work();
            }
            Ok(retried)
        })
        .await
    }

    pub fn failed_tasks(&self, queue: &str, limit: usize) -> Result<Vec<crate::stores::task_queue_store::FailedTaskView>, rusqlite::Error> {
        self.parts.store.failed_tasks(queue, limit)
    }
}

/// How often a waiting request looks again without a signal: a retry's
/// delay or a lease running out is not one.
const CLAIM_RECHECK: std::time::Duration = std::time::Duration::from_secs(5);

fn queue_error(error: rusqlite::Error) -> String {
    error.to_string()
}

fn lease(seconds: u64) -> u64 {
    seconds.clamp(1, protocol::MAX_LEASE_SECONDS)
}

/// The backend's own queue: the worker operations live here and nowhere
/// else, for a worker in this process and, through `api::tasks`, for the
/// index worker over HTTP.
#[async_trait::async_trait]
impl QueueClient for TaskQueue {
    /// Up to `request.limit` tasks; while there are none, wait up to
    /// `request.wait_seconds` for a signal that something was enqueued, and
    /// try again.
    async fn claim(&self, request: &ClaimRequest) -> QueueResult<Vec<Task>> {
        let (lease, limit) = (lease(request.lease_seconds), request.limit.clamp(1, protocol::MAX_CLAIM));
        wait_until(&self.parts.work_available, request.wait_seconds, |last| async move {
            let (queues, worker) = (request.queues.clone(), request.worker_id.clone());
            let handed = self
                .run(move |parts| {
                    let claimed = parts.store.claim_from(&queues, &worker, lease, limit)?;
                    Ok(HandOver { parts: Arc::clone(parts), tasks: parts.handed_out(claimed) })
                })
                .await?;
            let tasks = handed.take();
            Ok((!tasks.is_empty() || last).then_some(tasks))
        })
        .await
        .map_err(queue_error)
    }

    /// Whether there is work on `request.queues`, waiting up to
    /// `request.wait_seconds` for some, claiming nothing. A worker that
    /// dispatches by queue waits here instead of claiming a task only to
    /// hand it back.
    async fn wait(&self, request: &WaitRequest) -> QueueResult<bool> {
        wait_until(&self.parts.work_available, request.wait_seconds, |last| async move {
            let queues = request.queues.clone();
            let ready = self.run(move |parts| parts.store.has_work(&queues)).await?;
            Ok((ready || last).then_some(ready))
        })
        .await
        .map_err(queue_error)
    }

    async fn depth(&self, queue: &str) -> QueueResult<protocol::Depth> {
        let queue = queue.to_string();
        self.run(move |parts| parts.store.depth(&queue))
            .await
            .map(|(pending, oldest_age_seconds)| protocol::Depth { pending, oldest_age_seconds })
            .map_err(queue_error)
    }

    async fn complete(&self, claim: &Claim, ack: Ack) -> QueueResult<()> {
        let claim = claim.clone();
        self.run(move |parts| parts.finish(&claim, ack)).await.map(|_| ()).map_err(queue_error)
    }

    async fn fail(&self, claim: &Claim, failure: &StageFailure, requeue: bool) -> QueueResult<()> {
        let (claim, failure) = (claim.clone(), failure.clone());
        self.run(move |parts| {
            let failed = parts.store.fail(&claim, &failure, requeue)?;
            parts.report_failed(failed.as_slice());
            // A retry is scheduled with a delay; waking now costs one claim that
            // finds nothing, which is cheaper than a consumer sleeping past it.
            parts.signal_work();
            Ok(())
        })
        .await
        .map_err(queue_error)
    }

    async fn release(&self, claims: &[Claim], delay_seconds: u64) -> QueueResult<()> {
        let claims = claims.to_vec();
        self.run(move |parts| {
            for claim in &claims {
                parts.store.release(claim, delay_seconds)?;
            }
            parts.signal_work();
            Ok(())
        })
        .await
        .map_err(queue_error)
    }

    async fn heartbeat(&self, claims: &[Claim], lease_seconds: u64) -> QueueResult<()> {
        let claims = claims.to_vec();
        self.run(move |parts| parts.store.heartbeat(&claims, lease(lease_seconds))).await.map_err(queue_error)
    }

    /// Give a restarted worker's tasks back; the ones it kept
    /// dying on are parked and reported (see `TaskQueueStore::reset_worker`).
    async fn reset_worker(&self, worker_id: &str) -> QueueResult<()> {
        let worker = worker_id.to_string();
        self.run(move |parts| {
            let parked = parts.store.reset_worker(&worker)?;
            parts.report_failed(&parked);
            parts.signal_work();
            Ok(())
        })
        .await
        .map_err(queue_error)
    }

    async fn spawn_children(&self, parent: &Claim, children: &[Task]) -> QueueResult<()> {
        let (parent, children) = (parent.clone(), children.to_vec());
        let spawned = self
            .run(move |parts| {
                let spawned = parts.store.spawn_children(&parent, &children);
                parts.signal_work();
                spawned
            })
            .await
            .map_err(queue_error)?;
        spawned.then_some(()).ok_or_else(|| "the task was handed to another run".to_string())
    }

    async fn complete_child(&self, child: &Claim, result: &serde_json::Value) -> QueueResult<()> {
        let (child, report) = (child.clone(), StageReport::Done(result.clone()));
        self.run(move |parts| {
            let completed = parts.store.complete_child(&child, &report);
            parts.signal_work();
            completed
        })
        .await
        .map_err(queue_error)
    }

    async fn child_results(&self, parent_id: &str) -> QueueResult<Vec<ChildResult>> {
        let parent_id = parent_id.to_string();
        self.run(move |parts| parts.store.child_results(&parent_id)).await.map_err(queue_error)
    }
}

/// Outcomes that record nothing, for tests of the queue itself.
#[cfg(test)]
pub struct NoOutcomes;

#[cfg(test)]
impl TaskOutcomes for NoOutcomes {
    fn completed(&self, _task: &FinishedTask, _ack: Ack) {}
    fn failed(&self, _task: &FailedTask) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A claim whose caller went away hands its tasks back at once, with no
    /// attempt spent (project-review-fixes-2026-12-26.md).
    #[test]
    fn a_claim_nobody_waits_for_gives_its_tasks_back() {
        let store = Arc::new(TaskQueueStore::new_in_memory().unwrap());
        let queue = TaskQueue::new(store.clone(), Arc::new(NoOutcomes));
        let task = Task { id: "a".to_string(), kind: TaskKind::RagIndex, payload: serde_json::json!({"uuid": "a"}), claim_token: String::new() };
        store.enqueue(&task).unwrap();
        let handed = |queue: &TaskQueue| {
            let claimed = store.claim(&[TaskKind::RagIndex.queue().to_string()], "w", 60).unwrap();
            HandOver { parts: Arc::clone(&queue.parts), tasks: queue.parts.handed_out(claimed) }
        };
        drop(handed(&queue));
        assert_eq!(store.status_and_attempts_for_tests("a"), Some(("pending".to_string(), 0)));
        assert_eq!(handed(&queue).take().len(), 1);
        assert_eq!(store.status_and_attempts_for_tests("a"), Some(("running".to_string(), 1)));
    }
}
