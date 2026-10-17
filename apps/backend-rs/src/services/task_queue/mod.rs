pub mod protocol;

use std::sync::Arc;

use crate::stores::task_queue_store::{Claimed, FailedTask, FinishedTask, TaskQueueStore};
use crate::stores::task_kind::Task;
use protocol::{
    Ack, ChildResult, ClaimRequest, GpuYieldRequest, PriorityQuery, QueueClient, QueueResult, SlotRequest, WaitRequest,
};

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
    /// Woken when a slot is given back, a batch marks itself yielded or an
    /// interactive priority ends, for the requests that wait on those (a
    /// slot, a free group, the priority's end). A lease running out is not
    /// signalled: they look again every [`CLAIM_RECHECK`].
    slots_changed: tokio::sync::Notify,
}

/// Run `ready` until it answers, or until `wait_seconds` (at most
/// [`protocol::MAX_WAIT_SECONDS`]) have passed, looking again whenever one
/// of `signals` is woken and every [`CLAIM_RECHECK`] regardless. The
/// waiters are registered before each look, so a signal between the two is
/// not missed.
async fn wait_until<T>(
    signals: &[&tokio::sync::Notify],
    wait_seconds: u64,
    mut ready: impl FnMut(bool) -> Result<Option<T>, rusqlite::Error>,
) -> Result<T, rusqlite::Error> {
    let deadline = tokio::time::Instant::now()
        + std::time::Duration::from_secs(wait_seconds.min(protocol::MAX_WAIT_SECONDS));
    loop {
        let mut notified: Vec<_> = signals.iter().map(|signal| Box::pin(signal.notified())).collect();
        for waiter in &mut notified {
            waiter.as_mut().enable();
        }
        let last = tokio::time::Instant::now() >= deadline;
        if let Some(answer) = ready(last)? {
            return Ok(answer);
        }
        let recheck = (tokio::time::Instant::now() + CLAIM_RECHECK).min(deadline);
        tokio::select! {
            _ = futures::future::select_all(notified) => {}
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
            slots_changed: tokio::sync::Notify::new(),
        }
    }

    fn signal_work(&self) {
        self.work_available.notify_waiters();
    }

    fn signal_slots(&self) {
        self.slots_changed.notify_waiters();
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

    /// Give `holder`'s slot of `group` back now; for a holder that cannot
    /// wait (a drop), the same as [`QueueClient::release_slot`].
    pub fn release_slot(&self, group: &str, holder: &str) -> Result<(), rusqlite::Error> {
        let released = self.store.release_slot(group, holder);
        self.signal_slots();
        released
    }

    /// The first task of `queue` for `worker`, now.
    #[cfg(test)]
    pub fn claim_one_for_tests(&self, queue: &str, worker: &str) -> Option<Task> {
        let claimed = self.store.claim(&[queue.to_string()], worker, 60).unwrap();
        self.handed_out(claimed).into_iter().next()
    }

    /// Number of live slot holders in `group`: the chat reports it waits
    /// while batches hold the GPU.
    pub fn group_slot_count(&self, group: &str) -> Result<i64, rusqlite::Error> {
        self.store.group_slot_count(group)
    }

    /// Raise (or refresh) the chat's priority on `group`: no new slot is
    /// handed out while it is on, and a batch pauses at its next item.
    pub fn set_group_priority(&self, group: &str, holder: &str, lease_seconds: u64) -> Result<(), rusqlite::Error> {
        self.store.set_group_priority(group, holder, lease_seconds)
    }

    pub fn clear_group_priority(&self, group: &str, holder: &str, linger_seconds: u64) -> Result<(), rusqlite::Error> {
        let cleared = self.store.clear_group_priority(group, holder, linger_seconds);
        self.signal_slots();
        cleared
    }

    #[cfg(test)]
    pub fn group_priority_active(&self, group: &str) -> Result<bool, rusqlite::Error> {
        self.store.group_priority_active(group)
    }

    /// A slot of `group` for `holder`, among at most `limit` holders, now.
    #[cfg(test)]
    pub fn take_slot_for_tests(&self, group: &str, holder: &str, limit: u64) -> Result<bool, rusqlite::Error> {
        Ok(self.store.acquire_slot(group, holder, limit, 60)?.is_some())
    }

    pub fn queue_status(&self) -> Result<serde_json::Value, rusqlite::Error> {
        self.store.queue_status()
    }

    /// Sleep up to `timeout`, returning early when a slot is given back, a
    /// batch marks itself yielded or an interactive priority ends.
    pub async fn wait_for_slot_change(&self, timeout: std::time::Duration) {
        let notified = self.slots_changed.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        tokio::select! {
            _ = &mut notified => {}
            _ = tokio::time::sleep(timeout) => {}
        }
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
        wait_until(&[&self.work_available], request.wait_seconds, |last| {
            let claimed = self.store.claim_from(&request.queues, &request.worker_id, lease, limit)?;
            let tasks = self.handed_out(claimed);
            Ok((!tasks.is_empty() || last).then_some(tasks))
        })
        .await
        .map_err(queue_error)
    }

    /// Whether there is work on `request.queues` or a free slot in
    /// `request.free_groups`, waiting up to `request.wait_seconds` for
    /// either, claiming nothing. A worker that dispatches by queue waits
    /// here instead of claiming a task only to hand it back.
    async fn wait(&self, request: &WaitRequest) -> QueueResult<bool> {
        wait_until(&[&self.work_available, &self.slots_changed], request.wait_seconds, |last| {
            let mut ready = self.store.has_work(&request.queues)?;
            for group in &request.free_groups {
                ready = ready || self.store.slot_free(group)?;
            }
            Ok((ready || last).then_some(ready))
        })
        .await
        .map_err(queue_error)
    }

    async fn complete(&self, id: &str, ack: Ack) -> QueueResult<()> {
        self.finish(id, ack).map(|_| ()).map_err(queue_error)
    }

    async fn fail(&self, id: &str, error: &str, requeue: bool) -> QueueResult<()> {
        let failed = self.store.fail(id, error, requeue).map_err(queue_error)?;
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

    /// Give a restarted worker's tasks and slots back; the ones it kept
    /// dying on are parked and reported (see `TaskQueueStore::reset_worker`).
    async fn reset_worker(&self, worker_id: &str) -> QueueResult<()> {
        let parked = self.store.reset_worker(worker_id).map_err(queue_error)?;
        self.report_failed(&parked);
        self.signal_work();
        self.signal_slots();
        Ok(())
    }

    async fn spawn_children(&self, parent_id: &str, children: &[Task]) -> QueueResult<()> {
        let spawned = self.store.spawn_children(parent_id, children);
        self.signal_work();
        spawned.map_err(queue_error)
    }

    async fn complete_child(&self, id: &str, result: &serde_json::Value) -> QueueResult<()> {
        let completed = self.store.complete_child(id, &result.to_string());
        self.signal_work();
        completed.map_err(queue_error)
    }

    async fn child_results(&self, parent_id: &str) -> QueueResult<Vec<ChildResult>> {
        let results = self.store.child_results(parent_id).map_err(queue_error)?;
        Ok(results
            .into_iter()
            .map(|(kind, result)| ChildResult {
                kind,
                result: serde_json::from_str(&result).unwrap_or(serde_json::Value::Null),
            })
            .collect())
    }

    /// The first of `request.groups` whose slot the holder gets (one holder
    /// per group), waiting up to `request.wait_seconds` for one to be given
    /// back.
    async fn acquire_slot(&self, request: &SlotRequest) -> QueueResult<Option<String>> {
        let lease = lease(request.lease_seconds);
        wait_until(&[&self.slots_changed], request.wait_seconds, |last| {
            for group in &request.groups {
                if self.store.acquire_slot(group, &request.holder, 1, lease)?.is_some() {
                    return Ok(Some(Some(group.clone())));
                }
            }
            Ok(last.then_some(None))
        })
        .await
        .map_err(queue_error)
    }

    async fn release_slot(&self, group: &str, holder: &str) -> QueueResult<()> {
        TaskQueue::release_slot(self, group, holder).map_err(queue_error)
    }

    /// The mark is a slot of its own group, `yield:<group>`, with no limit
    /// on its holders. A chat turn waits for the batches to stand aside, so
    /// setting it wakes the waiters too.
    async fn set_gpu_yield(&self, request: &GpuYieldRequest) -> QueueResult<()> {
        let group = format!("yield:{}", request.group);
        let marked = if request.yielded {
            self.store.acquire_slot(&group, &request.holder, u64::MAX, lease(request.lease_seconds)).map(|_| ())
        } else {
            self.store.release_slot(&group, &request.holder)
        };
        self.signal_slots();
        marked.map_err(queue_error)
    }

    /// Whether an interactive priority is on for the group, waiting up to
    /// `query.wait_seconds` for it to end.
    async fn gpu_priority(&self, query: &PriorityQuery) -> QueueResult<bool> {
        wait_until(&[&self.slots_changed], query.wait_seconds, |last| {
            let active = self.store.group_priority_active(&query.group)?;
            Ok((!active || last).then_some(active))
        })
        .await
        .map_err(queue_error)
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
    use std::time::{Duration, Instant};

    fn queue() -> Arc<TaskQueue> {
        let store = Arc::new(TaskQueueStore::new_in_memory().unwrap());
        Arc::new(TaskQueue::new(store, Arc::new(NoOutcomes)))
    }

    fn slot(groups: &[&str], holder: &str, wait_seconds: u64) -> SlotRequest {
        SlotRequest {
            groups: groups.iter().map(|group| group.to_string()).collect(),
            holder: holder.to_string(),
            lease_seconds: 60,
            wait_seconds,
        }
    }

    /// AR-45: a slot is handed to a waiting request when it is given back,
    /// not on the waiter's next poll; the first free group of the list is
    /// the one granted.
    #[tokio::test]
    async fn a_waiting_slot_request_gets_the_slot_when_it_is_given_back() {
        let queue = queue();
        assert_eq!(queue.acquire_slot(&slot(&["gpu1"], "photo", 0)).await.unwrap().as_deref(), Some("gpu1"));
        assert_eq!(queue.acquire_slot(&slot(&["gpu1"], "rag", 0)).await.unwrap(), None);
        assert_eq!(
            queue.acquire_slot(&slot(&["gpu1", "H100"], "rag", 0)).await.unwrap().as_deref(),
            Some("H100"),
            "the first free group of the list"
        );
        queue.release_slot("H100", "rag").unwrap();

        let waiter = {
            let queue = queue.clone();
            tokio::spawn(async move {
                let started = Instant::now();
                let granted = queue.acquire_slot(&slot(&["gpu1"], "rag", 10)).await.unwrap();
                (granted, started.elapsed())
            })
        };
        tokio::time::sleep(Duration::from_millis(200)).await;
        queue.release_slot("gpu1", "photo").unwrap();
        let (granted, waited) = waiter.await.unwrap();
        assert_eq!(granted.as_deref(), Some("gpu1"));
        assert!(waited < Duration::from_secs(3), "woken by the release, not a recheck: {waited:?}");
    }

    /// A worker whose stage is blocked waits for its groups and the queues
    /// it takes from in one request: either wakes it.
    #[tokio::test]
    async fn a_wait_wakes_when_a_group_it_waits_for_is_free() {
        let queue = queue();
        queue.acquire_slot(&slot(&["gpu1"], "photo", 0)).await.unwrap();
        let request = WaitRequest { queues: vec!["tasks:rag_delete".to_string()], free_groups: vec!["gpu1".to_string()], wait_seconds: 0 };
        assert!(!queue.wait(&request).await.unwrap());
        let waiter = {
            let queue = queue.clone();
            let request = WaitRequest { wait_seconds: 10, ..request.clone() };
            tokio::spawn(async move {
                let started = Instant::now();
                (queue.wait(&request).await.unwrap(), started.elapsed())
            })
        };
        tokio::time::sleep(Duration::from_millis(200)).await;
        queue.release_slot("gpu1", "photo").unwrap();
        let (ready, waited) = waiter.await.unwrap();
        assert!(ready);
        assert!(waited < Duration::from_secs(3), "{waited:?}");
        // An interactive priority keeps the group from being free.
        queue.set_group_priority("gpu1", "chat", 60).unwrap();
        assert!(!queue.wait(&request).await.unwrap());
    }

    /// A batch paused for a chat turn learns the turn ended when it ends.
    #[tokio::test]
    async fn a_priority_wait_ends_with_the_priority() {
        let queue = queue();
        let ask = |wait_seconds| PriorityQuery { group: "gpu1".to_string(), wait_seconds };
        assert!(!queue.gpu_priority(&ask(0)).await.unwrap());
        queue.set_group_priority("gpu1", "chat", 60).unwrap();
        assert!(queue.gpu_priority(&ask(0)).await.unwrap());
        let waiter = {
            let queue = queue.clone();
            tokio::spawn(async move {
                let started = Instant::now();
                (queue.gpu_priority(&ask(10)).await.unwrap(), started.elapsed())
            })
        };
        tokio::time::sleep(Duration::from_millis(200)).await;
        queue.clear_group_priority("gpu1", "chat", 0).unwrap();
        let (active, waited) = waiter.await.unwrap();
        assert!(!active);
        assert!(waited < Duration::from_secs(3), "{waited:?}");
    }
}
