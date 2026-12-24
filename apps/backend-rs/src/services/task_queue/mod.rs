pub mod protocol;

use std::sync::Arc;

use crate::stores::task_queue_store::{Claimed, FailedTask, FinishedTask, TaskQueueStore};
use crate::stores::task_kind::{StageFailure, StageReport, Task};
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
async fn wait_until<T>(
    signal: &tokio::sync::Notify,
    wait_seconds: u64,
    mut ready: impl FnMut(bool) -> Result<Option<T>, rusqlite::Error>,
) -> Result<T, rusqlite::Error> {
    let deadline = tokio::time::Instant::now()
        + std::time::Duration::from_secs(wait_seconds.min(protocol::MAX_WAIT_SECONDS));
    loop {
        let notified = signal.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let last = tokio::time::Instant::now() >= deadline;
        if let Some(answer) = ready(last)? {
            return Ok(answer);
        }
        let recheck = (tokio::time::Instant::now() + CLAIM_RECHECK).min(deadline);
        tokio::select! {
            _ = &mut notified => {}
            _ = tokio::time::sleep_until(recheck) => {}
        }
    }
}

impl TaskQueue {
    pub fn new(store: Arc<TaskQueueStore>, outcomes: Arc<dyn TaskOutcomes>) -> Self {
        Self {
            store,
            outcomes,
            work_available: tokio::sync::Notify::new(),
        }
    }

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

    pub async fn enqueue(&self, task: &Task) -> Result<(), rusqlite::Error> {
        self.store.enqueue(task)?;
        self.signal_work();
        Ok(())
    }

    #[cfg(test)]
    /// See [`TaskQueueStore::enqueue_with_outcome`].
    pub fn enqueue_with_outcome(
        &self,
        task: &Task,
    ) -> Result<crate::stores::task_queue_store::EnqueueOutcome, rusqlite::Error> {
        let outcome = self.store.enqueue_with_outcome(task)?;
        self.signal_work();
        Ok(outcome)
    }

    /// See [`TaskQueueStore::is_active`].
    pub fn is_active(&self, task_id: &str) -> Result<bool, rusqlite::Error> {
        self.store.is_active(task_id)
    }

    /// See [`TaskQueueStore::peek`].
    #[cfg(test)]
    pub fn peek(&self, task_id: &str) -> Result<Option<(String, String, String)>, rusqlite::Error> {
        self.store.peek(task_id)
    }

    #[cfg(test)]
    pub async fn list_pending_tasks(&self) -> Result<Vec<Task>, rusqlite::Error> {
        self.store.list_active()
    }

    /// Acknowledge a task with what the worker says of it; its kind's
    /// outcomes record that ([`TaskOutcomes::completed`]). `true` means the
    /// task was re-queued once because a newer enqueue arrived while it ran.
    fn finish(&self, task_id: &str, ack: Ack) -> Result<bool, rusqlite::Error> {
        let Some(finished) = self.store.complete(task_id)? else {
            return Ok(false);
        };
        self.outcomes.completed(&finished, ack);
        if finished.requeued {
            self.signal_work();
        }
        Ok(finished.requeued)
    }

    /// [`Self::finish`] for a test that looks at the re-queue.
    #[cfg(test)]
    pub fn finish_for_tests(&self, task_id: &str, ack: Ack) -> Result<bool, rusqlite::Error> {
        self.finish(task_id, ack)
    }

    /// The first task of `queue` for `worker`, now.
    #[cfg(test)]
    pub fn claim_one_for_tests(&self, queue: &str, worker: &str) -> Option<Task> {
        let claimed = self.store.claim(&[queue.to_string()], worker, 60).unwrap();
        self.handed_out(claimed).into_iter().next()
    }

    pub fn queue_status(&self) -> Result<crate::stores::task_queue_store::QueueStatus, rusqlite::Error> {
        self.store.queue_status()
    }

    pub fn failed_tasks(&self, queue: &str, limit: usize) -> Result<Vec<crate::stores::task_queue_store::FailedTaskView>, rusqlite::Error> {
        self.store.failed_tasks(queue, limit)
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
        wait_until(&self.work_available, request.wait_seconds, |last| {
            let claimed = self.store.claim_from(&request.queues, &request.worker_id, lease, limit)?;
            let tasks = self.handed_out(claimed);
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
        wait_until(&self.work_available, request.wait_seconds, |last| {
            let ready = self.store.has_work(&request.queues)?;
            Ok((ready || last).then_some(ready))
        })
        .await
        .map_err(queue_error)
    }

    async fn depth(&self, queue: &str) -> QueueResult<protocol::Depth> {
        self.store
            .depth(queue)
            .map(|(pending, oldest_age_seconds)| protocol::Depth { pending, oldest_age_seconds })
            .map_err(queue_error)
    }

    async fn complete(&self, id: &str, ack: Ack) -> QueueResult<()> {
        self.finish(id, ack).map(|_| ()).map_err(queue_error)
    }

    async fn fail(&self, id: &str, failure: &StageFailure, requeue: bool) -> QueueResult<()> {
        let failed = self.store.fail(id, failure, requeue).map_err(queue_error)?;
        self.report_failed(failed.as_slice());
        // A retry is scheduled with a delay; waking now costs one claim that
        // finds nothing, which is cheaper than a consumer sleeping past it.
        self.signal_work();
        Ok(())
    }

    async fn release(&self, ids: &[String], delay_seconds: u64) -> QueueResult<()> {
        for id in ids {
            self.store.release(id, delay_seconds).map_err(queue_error)?;
        }
        self.signal_work();
        Ok(())
    }

    async fn heartbeat(&self, ids: &[String], worker_id: &str, lease_seconds: u64) -> QueueResult<()> {
        self.store.heartbeat(ids, worker_id, lease(lease_seconds)).map_err(queue_error)
    }

    /// Give a restarted worker's tasks back; the ones it kept
    /// dying on are parked and reported (see `TaskQueueStore::reset_worker`).
    async fn reset_worker(&self, worker_id: &str) -> QueueResult<()> {
        let parked = self.store.reset_worker(worker_id).map_err(queue_error)?;
        self.report_failed(&parked);
        self.signal_work();
        Ok(())
    }

    async fn spawn_children(&self, parent_id: &str, children: &[Task]) -> QueueResult<()> {
        let spawned = self.store.spawn_children(parent_id, children);
        self.signal_work();
        spawned.map_err(queue_error)
    }

    async fn complete_child(&self, id: &str, result: &serde_json::Value) -> QueueResult<()> {
        let completed = self.store.complete_child(id, &StageReport::Done(result.clone()));
        self.signal_work();
        completed.map_err(queue_error)
    }

    async fn child_results(&self, parent_id: &str) -> QueueResult<Vec<ChildResult>> {
        self.store.child_results(parent_id).map_err(queue_error)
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
