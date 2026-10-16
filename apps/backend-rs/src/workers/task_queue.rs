use serde::{Deserialize, Serialize};
use std::sync::Arc;

use crate::stores::task_queue_store::{Claimed, EnqueueOutcome, FailedTask, TaskQueueStore};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Task {
    pub id: String,
    pub task_type: String,
    pub payload: serde_json::Value,
}

/// Queue key for a task type (kept for compatibility with the former Redis
/// key naming, so env overrides like AI_PHOTO_INDEX_QUEUE keep working).
pub fn queue_name_for_type(task_type: &str) -> String {
    format!("tasks:{task_type}")
}

/// The one task id a file's `rag_index` work is allowed to have. Every
/// enqueue path (event worker, reconcile pass) must use it so the store can
/// collapse repeats onto the row that already exists
/// (efficiency-fixes-2026-09-19.md 段 1).
pub fn rag_index_task_id(file_uuid: &str) -> String {
    format!("rag_index:{file_uuid}")
}

/// Same for `rag_repath`. A repath reads where the file is *now* from the
/// backend, so one queued row per file is all a burst of renames or ACL
/// changes needs. With a fresh id per change, toggling the ACL of a folder
/// stacked up to 20,000 tasks per toggle, and the index queue waited behind
/// all of them (security-review-2026-10-06.md SR-36).
pub fn rag_repath_task_id(file_uuid: &str) -> String {
    format!("rag_repath:{file_uuid}")
}

/// Same for `photo_index` (face / CLIP): the boot scan and the event worker
/// both queue it, and every start used to add a fresh copy for every photo.
pub fn photo_index_task_id(file_uuid: &str) -> String {
    format!("photo_index:{file_uuid}")
}

/// What a task's end means beyond the queue, by kind. The queue is generic;
/// what a parked `rag_index` task says about its file is not, and lives
/// with the kind ([`crate::workers::rag_index_state::RagIndexOutcomes`]).
/// Every way a top-level task ends up `failed` reaches [`Self::failed`],
/// including the ones the queue decides itself — a claim finding it out of
/// attempts, a lease that kept expiring, a worker's restart. Before, only
/// the HTTP ack handlers recorded anything, and a task the queue parked on
/// its own was revived by the reconcile pass every half hour (AR-47).
pub trait TaskOutcomes: Send + Sync {
    fn failed(&self, task: &FailedTask);
}

/// Durable task queue facade shared by API handlers and in-process workers.
/// All state lives in SQLite (see `TaskQueueStore`), so tasks survive
/// crashes and forced reboots.
pub struct TaskQueue {
    store: Arc<TaskQueueStore>,
    outcomes: Arc<dyn TaskOutcomes>,
    /// Woken whenever a row may have become claimable (enqueue, release,
    /// retry, child completion, rerun). Consumers wait on it instead of
    /// polling `claim()` — the API long-poll used to run a writer
    /// transaction every 250 ms while idle (efficiency-fixes-2026-09-19.md 段 4).
    work_available: tokio::sync::Notify,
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
            tracing::warn!(task_id = task.id, task_type = task.task_type, "a task was parked as failed");
            self.outcomes.failed(task);
        }
    }

    fn handed_out(&self, claimed: Claimed) -> Vec<Task> {
        self.report_failed(&claimed.failed);
        claimed.tasks
    }

    /// Claim once; when the queues are empty, wait up to `timeout` for a
    /// signal that something was enqueued and try once more. The waiter is
    /// registered *before* the first claim, so an enqueue that lands between
    /// the two cannot be missed.
    pub async fn claim_or_wait(
        &self,
        queues: &[String],
        worker: &str,
        lease_seconds: u64,
        timeout: std::time::Duration,
    ) -> Result<Option<Task>, rusqlite::Error> {
        let notified = self.work_available.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let claimed = self.store.claim(queues, worker, lease_seconds)?;
        if let Some(task) = self.handed_out(claimed).into_iter().next() {
            return Ok(Some(task));
        }
        tokio::select! {
            _ = &mut notified => {}
            _ = tokio::time::sleep(timeout) => {}
        }
        let claimed = self.store.claim(queues, worker, lease_seconds)?;
        Ok(self.handed_out(claimed).into_iter().next())
    }

    /// Sleep up to `timeout`, returning early when work is signalled.
    pub async fn wait_for_work(&self, timeout: std::time::Duration) {
        let notified = self.work_available.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        tokio::select! {
            _ = &mut notified => {}
            _ = tokio::time::sleep(timeout) => {}
        }
    }

    /// See [`TaskQueueStore::claim_many`].
    pub fn claim_many(
        &self,
        queue: &str,
        worker: &str,
        lease_seconds: u64,
        limit: usize,
    ) -> Result<Vec<Task>, rusqlite::Error> {
        let claimed = self.store.claim_many(queue, worker, lease_seconds, limit)?;
        Ok(self.handed_out(claimed))
    }

    pub async fn enqueue(&self, task: &Task) -> Result<(), rusqlite::Error> {
        self.store
            .enqueue(&queue_name_for_type(&task.task_type), task)?;
        self.signal_work();
        Ok(())
    }

    /// See [`TaskQueueStore::enqueue_with_outcome`].
    pub fn enqueue_with_outcome(&self, task: &Task) -> Result<EnqueueOutcome, rusqlite::Error> {
        let outcome = self
            .store
            .enqueue_with_outcome(&queue_name_for_type(&task.task_type), task)?;
        self.signal_work();
        Ok(outcome)
    }

    /// See [`TaskQueueStore::is_active`].
    pub fn is_active(&self, task_id: &str) -> Result<bool, rusqlite::Error> {
        self.store.is_active(task_id)
    }

    pub fn enqueue_sync(&self, task: &Task) -> Result<(), rusqlite::Error> {
        self.store
            .enqueue(&queue_name_for_type(&task.task_type), task)?;
        self.signal_work();
        Ok(())
    }

    /// See [`TaskQueueStore::peek`].
    pub fn peek(
        &self,
        task_id: &str,
    ) -> Result<Option<(String, String, String)>, rusqlite::Error> {
        self.store.peek(task_id)
    }

    pub fn claim(
        &self,
        queues: &[String],
        worker: &str,
        lease_seconds: u64,
    ) -> Result<Option<Task>, rusqlite::Error> {
        let claimed = self.store.claim(queues, worker, lease_seconds)?;
        Ok(self.handed_out(claimed).into_iter().next())
    }

    /// See [`TaskQueueStore::complete`]; `true` means the task was re-queued
    /// once because a newer enqueue arrived while it ran.
    pub fn complete(&self, task_id: &str) -> Result<bool, rusqlite::Error> {
        let requeued = self.store.complete(task_id)?;
        if requeued {
            self.signal_work();
        }
        Ok(requeued)
    }

    pub fn fail(
        &self,
        task_id: &str,
        error_message: &str,
        requeue: bool,
    ) -> Result<(), rusqlite::Error> {
        let failed = self.store.fail(task_id, error_message, requeue)?;
        self.report_failed(failed.as_slice());
        // A retry is scheduled with a delay; waking now costs one claim that
        // finds nothing, which is cheaper than a consumer sleeping past it.
        self.signal_work();
        Ok(())
    }

    pub fn release(&self, task_id: &str, delay_seconds: u64) -> Result<(), rusqlite::Error> {
        self.store.release(task_id, delay_seconds)?;
        self.signal_work();
        Ok(())
    }

    pub fn heartbeat(
        &self,
        task_ids: &[String],
        worker: &str,
        lease_seconds: u64,
    ) -> Result<(), rusqlite::Error> {
        self.store.heartbeat(task_ids, worker, lease_seconds)
    }

    pub async fn list_pending_tasks(&self) -> Result<Vec<Task>, rusqlite::Error> {
        self.store.list_active()
    }

    pub fn acquire_slot(
        &self,
        group: &str,
        holder: &str,
        limit: u64,
        lease_seconds: u64,
    ) -> Result<Option<u64>, rusqlite::Error> {
        self.store.acquire_slot(group, holder, limit, lease_seconds)
    }

    pub fn group_slot_count(&self, group: &str) -> Result<i64, rusqlite::Error> {
        self.store.group_slot_count(group)
    }

    pub fn release_slot(&self, group: &str, holder: &str) -> Result<(), rusqlite::Error> {
        self.store.release_slot(group, holder)
    }

    pub fn set_group_priority(
        &self,
        group: &str,
        holder: &str,
        lease_seconds: u64,
    ) -> Result<(), rusqlite::Error> {
        self.store.set_group_priority(group, holder, lease_seconds)
    }

    pub fn clear_group_priority(
        &self,
        group: &str,
        holder: &str,
        linger_seconds: u64,
    ) -> Result<(), rusqlite::Error> {
        self.store
            .clear_group_priority(group, holder, linger_seconds)
    }

    pub fn group_priority_active(&self, group: &str) -> Result<bool, rusqlite::Error> {
        self.store.group_priority_active(group)
    }

    pub fn queue_status(&self) -> Result<serde_json::Value, rusqlite::Error> {
        self.store.queue_status()
    }

    pub fn spawn_children(
        &self,
        parent_id: &str,
        children: &[(String, Task)],
    ) -> Result<(), rusqlite::Error> {
        let result = self.store.spawn_children(parent_id, children);
        self.signal_work();
        result
    }

    pub fn complete_child(&self, child_id: &str, result: &str) -> Result<(), rusqlite::Error> {
        let outcome = self.store.complete_child(child_id, result);
        self.signal_work();
        outcome
    }

    /// Give a restarted worker's tasks back; the ones it kept dying on are
    /// parked and reported (see `TaskQueueStore::reset_worker`).
    pub fn reset_worker(&self, worker: &str) -> Result<(), rusqlite::Error> {
        let parked = self.store.reset_worker(worker)?;
        self.report_failed(&parked);
        self.signal_work();
        Ok(())
    }

    pub fn child_results(&self, parent_id: &str) -> Result<Vec<(String, String)>, rusqlite::Error> {
        self.store.child_results(parent_id)
    }
}

/// Outcomes that record nothing, for tests of the queue itself.
#[cfg(test)]
pub struct NoOutcomes;

#[cfg(test)]
impl TaskOutcomes for NoOutcomes {
    fn failed(&self, _task: &FailedTask) {}
}
