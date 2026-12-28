//! Durable SQLite-backed task queue.
//!
//! Tasks survive process crashes and forced reboots. Consumers claim a task with a lease; if the consumer dies, the
//! lease expires and the task becomes claimable again. Who may use a GPU
//! group is not the queue's: the arbiter's (`common::arbiter`).

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::HashSet;
use std::sync::Arc;

use crate::stores::db::Database;
use crate::stores::task_kind::{ChildResult, Claim, Stage, StageFailure, StageReport, Task, TaskKind};

/// A task is retried this many times (lease expiry or explicit requeue)
/// before it is parked as `failed` for inspection.
pub const DEFAULT_MAX_ATTEMPTS: i64 = 5;
/// Failed tasks are pruned after this many seconds (7 days).
const FAILED_TASK_TTL_SECONDS: i64 = 7 * 24 * 3600;
/// What a task that used up its attempts without its worker ever reporting
/// back is parked with. A worker that dies on an input (a decompression bomb,
/// a parser crash) never calls `fail()`, and its restart used to hand the same
/// task back for the next incarnation to die on, forever, with every other
/// file's indexing stuck behind it (security-review-2026-10-06.md SR-35).
const EXHAUSTED_ERROR: &str = "the worker stopped while running it repeatedly";

/// A child's report as `task_results.result` keeps it.
fn report_json(report: &StageReport) -> String {
    serde_json::to_string(report).expect("a stage report serializes")
}

/// The claim's read of one queue: the oldest due pending rows, in the order
/// `idx_task_queue_claim_order` keeps them.
const CLAIM_QUERY: &str = "SELECT id, payload, attempts, parent_id IS NOT NULL FROM task_queue
     WHERE status = 'pending' AND queue = ?1 AND available_at <= ?2
     ORDER BY created_at, id LIMIT ?3";

/// The parents a child still has to report to. A parent is stranded when it
/// waits and is not one of these: the set is made once and every parent is
/// looked up in it. Asking for each parent whether it has a child read the
/// pending rows once per parent, seconds with thousands of parents waiting
/// (project-review-fixes-2026-12-26.md). `idx_task_queue_parent` holds all it
/// reads.
macro_rules! parents_with_children {
    () => {
        "SELECT child.parent_id FROM task_queue child
          WHERE child.parent_id IS NOT NULL
            AND child.status IN ('pending', 'running', 'waiting')"
    };
}

/// Whether the empty path of a claim has anything to clean up: an expired
/// lease, or a stranded parent.
const CLEANUP_DUE_QUERY: &str = concat!(
    "SELECT EXISTS(SELECT 1 FROM task_queue
                    WHERE status = 'running' AND lease_expires_at < ?1)
         OR EXISTS(SELECT 1 FROM task_queue AS parent
                    WHERE parent.status = 'waiting'
                      AND parent.id NOT IN (",
    parents_with_children!(),
    "))"
);

/// Puts the stranded parents back to pending: they run again with what they
/// have.
const WAKE_STRANDED_PARENTS: &str = concat!(
    "UPDATE task_queue SET status = 'pending', pending_children = 0, available_at = 0,
            claimed_by = NULL, lease_expires_at = NULL, updated_at = ?1
     WHERE status = 'waiting'
       AND id NOT IN (",
    parents_with_children!(),
    ")"
);

/// What `enqueue_with_outcome` did with the id it was given.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnqueueOutcome {
    /// No row with this id existed; a new pending task.
    Inserted,
    /// A pending row already existed; only its payload was refreshed.
    AlreadyPending,
    /// The task is running (or waiting on children); it will run once more
    /// after it completes.
    RerunRequested,
    /// A failed (parked) row was reset to pending.
    Revived,
}

/// The dashboard's queue monitor (`/api/fs/tasks/status` and its event
/// stream): the counts per queue, and the tasks running, next and failed.
/// The API adds the load of the media pool (`resources`).
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct QueueStatus {
    pub queues: Vec<QueueCounts>,
    pub running: Vec<RunningTaskView>,
    pub next_pending: Vec<PendingTaskView>,
    pub failed: Vec<FailedTaskView>,
    pub resources: Option<QueueResources>,
}

/// What the backend holds for the work of the queue: the media pool's load
/// (`common::arbiter::media`). The GPU's order is AI-Router's, which shows it
/// in its own screen (ai-removed-from-rag-system-2026-11-01.md).
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct QueueResources {
    pub media: crate::common::arbiter::media::MediaJobSnapshot,
}

/// One queue's tasks by state.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct QueueCounts {
    pub queue: String,
    /// Ready to be claimed.
    pub pending: i64,
    /// Pending, but not before its retry time.
    pub deferred: i64,
    pub running: i64,
    pub failed: i64,
    /// Waiting for its children.
    pub waiting: i64,
    pub oldest_pending_seconds: Option<i64>,
    /// An internal pipeline's queue (the index, its re-pathing and deletion,
    /// the photo index): its tasks are not a model's work, whatever the
    /// monitor shows of the GPU. Every queue of a kind but a model stage
    /// (`TaskKind`); one this build does not know is a model's.
    pub internal: bool,
}

impl QueueCounts {
    /// Whether `queue` is an internal pipeline's, by the kinds that go to it.
    pub fn is_internal(queue: &str) -> bool {
        crate::stores::task_kind::TaskKind::ALL
            .into_iter()
            .any(|kind| kind.queue() == queue && !matches!(kind, crate::stores::task_kind::TaskKind::Stage(_)))
    }
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct RunningTaskView {
    pub id: String,
    pub queue: String,
    pub task_type: String,
    #[cfg_attr(test, ts(type = "unknown"))]
    pub payload: serde_json::Value,
    pub claimed_by: Option<String>,
    pub attempts: i64,
    pub running_seconds: Option<i64>,
    pub lease_remaining_seconds: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PendingTaskView {
    pub id: String,
    pub queue: String,
    pub task_type: String,
    #[cfg_attr(test, ts(type = "unknown"))]
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FailedTaskView {
    pub id: String,
    pub queue: String,
    pub task_type: String,
    #[cfg_attr(test, ts(type = "unknown"))]
    pub payload: serde_json::Value,
    pub attempts: i64,
    pub last_error: Option<String>,
    pub age_seconds: i64,
}

/// A top-level task the queue parked as `failed`: by its worker's ack, or
/// on its own (out of attempts at a claim or a worker's restart, a lease
/// that kept expiring, a payload it cannot read). Every one of them is
/// reported to the caller, which hands it to [`crate::services::task_queue::TaskOutcomes`],
/// so what a failure means for the task's kind is recorded whichever way it
/// failed (AR-47).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FailedTask {
    pub id: String,
    /// `None`: a kind this build does not know.
    pub kind: Option<crate::stores::task_kind::TaskKind>,
    /// The task as queued (serialized [`Task`]), possibly unreadable.
    pub payload: String,
    /// Why its last attempt failed, when one said.
    pub last_error: Option<String>,
}

/// Which parked tasks to run again (`TaskQueueStore::retry_failed`), and the
/// body that asks for it: `{"queue": …}` or `{"id": …}`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FailedTasksToRetry {
    /// Every one of the queue.
    Queue(String),
    Id(String),
}

/// A task its worker acknowledged, as the outcomes read it: the row is
/// gone (or queued once more, `requeued`) when they do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FinishedTask {
    pub id: String,
    /// `None`: a kind this build does not know.
    pub kind: Option<crate::stores::task_kind::TaskKind>,
    /// The task as queued (serialized [`Task`]).
    pub payload: String,
    /// A newer enqueue arrived while it ran: it runs once more.
    pub requeued: bool,
}

/// What a claim did: the tasks it handed out, and the ones it parked on the
/// way.
#[derive(Debug, Default)]
pub struct Claimed {
    pub tasks: Vec<Task>,
    pub failed: Vec<FailedTask>,
}

impl Claimed {
    #[cfg(test)]
    /// The one task a single claim took, if any.
    pub fn into_task(self) -> Option<Task> {
        self.tasks.into_iter().next()
    }
}

pub struct TaskQueueStore {
    /// Writes go through the process-wide writer connection owned by
    /// [`Database`] (shared with every other store on the same file).
    db: Arc<Database>,
}

/// What a stored task carries for its worker; null for a row that is no task.
fn parse_payload(payload: String) -> serde_json::Value {
    serde_json::from_str::<serde_json::Value>(&payload)
        .ok()
        .and_then(|task| task.get("payload").cloned())
        .unwrap_or(serde_json::Value::Null)
}

impl TaskQueueStore {
    /// Lock the shared write connection. Never call another store while
    /// holding it (they share the mutex).
    #[track_caller]
    fn writer(&self) -> crate::stores::db::WriterGuard<'_> {
        self.db.writer()
    }

    /// A read-only connection from the shared pool ([`Database::reader`]).
    /// Never waits on the writer.
    fn reader(&self) -> parking_lot::MutexGuard<'_, Connection> {
        self.db.reader()
    }

    /// Schema and PRAGMAs are owned by [`Database`].
    pub fn new(db: Arc<Database>) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let store = Self {
            db,
        };
        store.prune_failed()?;
        Ok(store)
    }

    #[cfg(test)]
    pub fn new_in_memory() -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        Self::new(Arc::new(Database::open_temp()?))
    }

    /// Tests only: make every pending row claimable now (a test cannot wait
    /// out the release and backoff delays).
    #[cfg(test)]
    pub fn make_pending_claimable_for_tests(&self) {
        self.writer()
            .execute("UPDATE task_queue SET available_at = 0 WHERE status = 'pending'", [])
            .unwrap();
    }

    /// Tests only: set one row's attempts, and with `lease_expired` make it a
    /// running row whose lease has run out.
    #[cfg(test)]
    pub fn force_attempts_for_tests(&self, task_id: &str, attempts: i64, lease_expired: bool) {
        let conn = self.writer();
        conn.execute(
            "UPDATE task_queue SET attempts = ?2 WHERE id = ?1",
            params![task_id, attempts],
        )
        .unwrap();
        if lease_expired {
            conn.execute(
                "UPDATE task_queue SET status = 'running', claimed_by = 'gone', lease_expires_at = 1
                 WHERE id = ?1",
                params![task_id],
            )
            .unwrap();
        }
    }

    /// Tests only: the run the task was last handed to.
    #[cfg(test)]
    pub fn claim_for_tests(&self, task_id: &str) -> Claim {
        let token: Option<String> = self
            .reader()
            .query_row("SELECT claim_token FROM task_queue WHERE id = ?1", params![task_id], |row| row.get(0))
            .optional()
            .unwrap()
            .flatten();
        Claim { id: task_id.to_string(), token: token.unwrap_or_default() }
    }

    /// Tests only: (status, attempts) of one row.
    #[cfg(test)]
    pub fn status_and_attempts_for_tests(&self, task_id: &str) -> Option<(String, i64)> {
        self.reader()
            .query_row(
                "SELECT status, attempts FROM task_queue WHERE id = ?1",
                params![task_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .unwrap()
    }

    pub fn enqueue(&self, task: &Task) -> Result<(), rusqlite::Error> {
        self.enqueue_with_outcome(task).map(|_| ())
    }

    /// Insert `task`, or reconcile it with the row that already carries its id.
    ///
    /// Ids are deterministic for work that is keyed by a file (`rag_index:<uuid>`),
    /// so a second enqueue for the same file must not become a second run:
    /// - a `pending` row is left alone (it will read the latest content anyway);
    /// - a `running` / `waiting` row gets `rerun = 1`, and `complete()` puts it
    ///   back to `pending` once instead of deleting it — the run in flight may
    ///   have read bytes that are already stale;
    /// - a `failed` row is revived.
    ///
    /// Before this, every enqueue was a fresh random id and the reconcile pass
    /// stacked up to 4 full re-indexes per file (efficiency-fixes-2026-09-19.md 段 1).
    pub fn enqueue_with_outcome(&self, task: &Task) -> Result<EnqueueOutcome, rusqlite::Error> {
        let queue = task.kind.queue();
        let payload = serde_json::to_string(task)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        let now = crate::common::util::unix_now_secs_i64();
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let existing: Option<String> = tx
            .query_row(
                "SELECT status FROM task_queue WHERE id = ?1",
                params![task.id],
                |row| row.get(0),
            )
            .optional()?;
        let outcome = match existing.as_deref() {
            None => {
                tx.execute(
                    "INSERT INTO task_queue (id, queue, task_type, payload, status, attempts,
                                             available_at, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, 'pending', 0, 0, ?5, ?5)",
                    params![task.id, queue, task.kind.as_str(), payload, now],
                )?;
                EnqueueOutcome::Inserted
            }
            Some("pending") => {
                // Keep the queue position; refresh the payload so a rename
                // between the two enqueues is reflected.
                tx.execute(
                    "UPDATE task_queue SET payload = ?2, updated_at = ?3 WHERE id = ?1",
                    params![task.id, payload, now],
                )?;
                // A parent back to pending with its children's results waits
                // for its phase 2; those results describe the file before
                // this enqueue. Dropping them runs phase 1 again, instead of
                // applying the old analysis under the new payload (PA-62).
                tx.execute(
                    "DELETE FROM task_results WHERE parent_id = ?1",
                    params![task.id],
                )?;
                EnqueueOutcome::AlreadyPending
            }
            Some("running") | Some("waiting") => {
                tx.execute(
                    "UPDATE task_queue SET rerun = 1, payload = ?2, updated_at = ?3 WHERE id = ?1",
                    params![task.id, payload, now],
                )?;
                EnqueueOutcome::RerunRequested
            }
            Some(_) => {
                // Revived: it starts from phase 1 (PA-97).
                tx.execute(
                    "DELETE FROM task_results WHERE parent_id = ?1",
                    params![task.id],
                )?;
                tx.execute(
                    "UPDATE task_queue SET queue = ?2, task_type = ?3, payload = ?4,
                            status = 'pending', attempts = 0, claimed_by = NULL,
                            lease_expires_at = NULL, available_at = 0, last_error = NULL,
                            rerun = 0, updated_at = ?5
                     WHERE id = ?1",
                    params![task.id, queue, task.kind.as_str(), payload, now],
                )?;
                EnqueueOutcome::Revived
            }
        };
        tx.commit()?;
        Ok(outcome)
    }

    /// Whether a task with this id is queued or in flight (`pending`, `running`
    /// or `waiting`). The reconcile pass asks this before enqueueing, so a file
    /// whose index task is merely slow is not queued a second time.
    #[cfg(test)]
    pub fn is_active(&self, task_id: &str) -> Result<bool, rusqlite::Error> {
        let conn = self.reader();
        let status: Option<String> = conn
            .query_row(
                "SELECT status FROM task_queue WHERE id = ?1",
                params![task_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(matches!(
            status.as_deref(),
            Some("pending") | Some("running") | Some("waiting")
        ))
    }

    /// The ids of `kind`'s tasks that are queued or in flight ([`Self::is_active`]
    /// of each), in one read: a pass over many files asks once.
    pub fn active_ids(&self, kind: TaskKind) -> Result<HashSet<String>, rusqlite::Error> {
        let conn = self.reader();
        let mut statement = conn.prepare_cached(
            "SELECT id FROM task_queue
              WHERE status IN ('pending', 'running', 'waiting') AND queue = ?1",
        )?;
        let ids = statement.query_map(params![kind.queue()], |row| row.get(0))?;
        ids.collect()
    }

    /// The ids of `kind`'s tasks that are queued or in flight, the newest first,
    /// at most `limit`.
    pub fn newest_active_ids(&self, kind: TaskKind, limit: usize) -> Result<Vec<String>, rusqlite::Error> {
        let conn = self.reader();
        let mut statement = conn.prepare_cached(
            "SELECT id FROM task_queue
              WHERE status IN ('pending', 'running', 'waiting') AND queue = ?1
              ORDER BY created_at DESC LIMIT ?2",
        )?;
        let ids = statement.query_map(params![kind.queue(), limit as i64], |row| row.get(0))?;
        ids.collect()
    }

    /// Claim the oldest available task from the given queues (priority = the
    /// order of `queues`). Expired leases are reclaimed when nothing is
    /// pending, so a crashed consumer's tasks flow back automatically.
    #[cfg(test)]
    pub fn claim(
        &self,
        queues: &[String],
        worker: &str,
        lease_seconds: u64,
    ) -> Result<Claimed, rusqlite::Error> {
        self.claim_up_to(queues, worker, lease_seconds, 1)
    }

    /// Claim up to `limit` tasks from `queues` (the earlier first) in one
    /// transaction.
    pub fn claim_from(
        &self,
        queues: &[String],
        worker: &str,
        lease_seconds: u64,
        limit: usize,
    ) -> Result<Claimed, rusqlite::Error> {
        self.claim_up_to(queues, worker, lease_seconds, limit.max(1))
    }

    /// Claim up to `limit` tasks from one queue in a single transaction.
    /// A batch consumer used to pay one writer transaction (and one sort) per
    /// task; 128 claims per batch became 128 transactions
    /// (efficiency-fixes-2026-09-19.md 段 4).
    #[cfg(test)]
    pub fn claim_many(
        &self,
        queue: &str,
        worker: &str,
        lease_seconds: u64,
        limit: usize,
    ) -> Result<Claimed, rusqlite::Error> {
        self.claim_up_to(
            std::slice::from_ref(&queue.to_string()),
            worker,
            lease_seconds,
            limit.max(1),
        )
    }

    fn claim_up_to(
        &self,
        queues: &[String],
        worker: &str,
        lease_seconds: u64,
        limit: usize,
    ) -> Result<Claimed, rusqlite::Error> {
        let mut failed = Vec::new();
        if queues.is_empty() {
            return Ok(Claimed::default());
        }
        let now = crate::common::util::unix_now_secs_i64();
        if !self.claim_has_work(queues, now)? {
            return Ok(Claimed::default());
        }
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;

        let mut claimed =
            Self::claim_in_tx(&tx, queues, worker, lease_seconds, now, limit, &mut failed)?;
        if claimed.is_empty() {
            // Nothing pending: this is the moment to give expired leases back
            // (and park tasks that keep expiring), then look once more. Doing
            // this on every claim cost two UPDATE statements per call even when
            // the queue was busy.
            // A child out of attempts reports the expiry as its result, like
            // `fail()` does: parked as 'failed' it left its parent waiting
            // forever, and the file was never indexed again (PA-85).
            let expired_children = {
                let mut stmt = tx.prepare(
                    "SELECT id FROM task_queue
                     WHERE status = 'running' AND lease_expires_at < ?1 AND attempts >= ?2
                       AND parent_id IS NOT NULL",
                )?;
                let ids = stmt
                    .query_map(params![now, DEFAULT_MAX_ATTEMPTS], |row| row.get::<_, String>(0))?
                    .collect::<Result<Vec<_>, _>>()?;
                ids
            };
            let expired_result = report_json(&StageReport::Failed(StageFailure::abandoned("lease expired repeatedly")));
            for child_id in &expired_children {
                Self::complete_child_in_tx(&tx, child_id, &expired_result, now)?;
            }
            let expired_parents = {
                let mut stmt = tx.prepare(
                    "SELECT id FROM task_queue
                     WHERE status = 'running' AND lease_expires_at < ?1 AND attempts >= ?2
                       AND parent_id IS NULL",
                )?;
                let ids = stmt
                    .query_map(params![now, DEFAULT_MAX_ATTEMPTS], |row| row.get::<_, String>(0))?
                    .collect::<Result<Vec<_>, _>>()?;
                ids
            };
            let mut reclaimed = 0;
            for id in &expired_parents {
                if Self::rerun_in_tx(&tx, id, now)? {
                    reclaimed += 1;
                    continue;
                }
                tx.execute(
                    "UPDATE task_queue SET status = 'failed', updated_at = ?2,
                            last_error = COALESCE(last_error, 'lease expired repeatedly')
                     WHERE id = ?1",
                    params![id, now],
                )?;
                failed.extend(Self::failed_task_in_tx(&tx, id)?);
            }
            // A parent still waiting with no child left to report (the
            // children the old path parked) runs again with what it has.
            tx.execute(WAKE_STRANDED_PARENTS, params![now])?;
            reclaimed += tx.execute(
                "UPDATE task_queue SET status = 'pending', claimed_by = NULL,
                        lease_expires_at = NULL, updated_at = ?1
                 WHERE status = 'running' AND lease_expires_at < ?1",
                params![now],
            )?;
            if reclaimed > 0 {
                claimed = Self::claim_in_tx(
                    &tx,
                    queues,
                    worker,
                    lease_seconds,
                    now,
                    limit,
                    &mut failed,
                )?;
            }
        }
        tx.commit()?;
        Ok(Claimed {
            tasks: claimed,
            failed,
        })
    }

    /// The row of a task just parked, as reported to the outcomes.
    fn failed_task_in_tx(
        tx: &rusqlite::Transaction<'_>,
        id: &str,
    ) -> Result<Option<FailedTask>, rusqlite::Error> {
        tx.query_row(
            "SELECT task_type, payload, last_error FROM task_queue WHERE id = ?1 AND status = 'failed'",
            params![id],
            |row| {
                Ok(FailedTask {
                    id: id.to_string(),
                    kind: crate::stores::task_kind::TaskKind::parse(&row.get::<_, String>(0)?),
                    payload: row.get(1)?,
                    last_error: row.get(2)?,
                })
            },
        )
        .optional()
    }

    /// Whether a claim on `queues` has anything to do: a pending row that is
    /// due, or one of the clean-ups the empty path runs (an expired lease, a
    /// parent left waiting with no child). Read on a reader, so an idle
    /// consumer no longer pays a writer transaction per poll; on an idle dev
    /// that was nearly all of the 170 writer acquisitions a minute.
    /// A task enqueued just after this check is not
    /// missed: the enqueue wakes `claim_or_wait`, which claims again.
    /// Whether a claim on `queues` would have anything to do now.
    pub fn has_work(&self, queues: &[String]) -> Result<bool, rusqlite::Error> {
        self.claim_has_work(queues, crate::common::util::unix_now_secs_i64())
    }

    /// How many tasks of `queue` a claim could take now, and how long the
    /// oldest has been waiting (since it was made).
    pub fn depth(&self, queue: &str) -> Result<(u64, u64), rusqlite::Error> {
        let now = crate::common::util::unix_now_secs_i64();
        let conn = self.reader();
        let mut statement = conn.prepare_cached(
            "SELECT COUNT(*), COALESCE(MIN(created_at), ?2) FROM task_queue
              WHERE status = 'pending' AND queue = ?1 AND available_at <= ?2",
        )?;
        statement.query_row(params![queue, now], |row| {
            let (count, oldest): (i64, i64) = (row.get(0)?, row.get(1)?);
            Ok((count.max(0) as u64, (now - oldest).max(0) as u64))
        })
    }

    fn claim_has_work(&self, queues: &[String], now: i64) -> Result<bool, rusqlite::Error> {
        let conn = self.reader();
        let mut due = conn.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM task_queue
                            WHERE status = 'pending' AND queue = ?1 AND available_at <= ?2)",
        )?;
        for queue in queues {
            if due.query_row(params![queue, now], |row| row.get::<_, bool>(0))? {
                return Ok(true);
            }
        }
        drop(due);
        let mut cleanup = conn.prepare_cached(CLEANUP_DUE_QUERY)?;
        cleanup.query_row(params![now], |row| row.get::<_, bool>(0))
    }

    /// The claim itself: oldest pending rows of the first queue that has any,
    /// marked running for `worker`. Poison rows (unparsable payload) and rows
    /// out of attempts are parked and skipped; the top-level ones go into
    /// `failed`.
    fn claim_in_tx(
        tx: &rusqlite::Transaction<'_>,
        queues: &[String],
        worker: &str,
        lease_seconds: u64,
        now: i64,
        limit: usize,
        failed: &mut Vec<FailedTask>,
    ) -> Result<Vec<Task>, rusqlite::Error> {
        let mut claimed = Vec::new();
        for queue in queues {
            // A row that is out of attempts is parked instead of claimed, and
            // the read goes again for the places it left in the batch.
            loop {
                let wanted = limit.saturating_sub(claimed.len());
                if wanted == 0 {
                    break;
                }
                let rows: Vec<(String, String, i64, bool)> = {
                    let mut statement = tx.prepare_cached(CLAIM_QUERY)?;
                    let mapped = statement.query_map(params![queue, now, wanted as i64], |row| {
                        Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                    })?;
                    mapped.collect::<Result<Vec<_>, _>>()?
                };
                if rows.is_empty() {
                    break;
                }
                let mut parked_any = false;
                for (id, payload, attempts, is_child) in rows {
                    if attempts >= DEFAULT_MAX_ATTEMPTS {
                        Self::park_exhausted_in_tx(tx, &id, is_child, now)?;
                        if !is_child {
                            failed.extend(Self::failed_task_in_tx(tx, &id)?);
                        }
                        parked_any = true;
                        continue;
                    }
                    let token = uuid::Uuid::new_v4().to_string();
                    tx.execute(
                        "UPDATE task_queue SET status = 'running', claimed_by = ?2,
                                attempts = attempts + 1, lease_expires_at = ?3, updated_at = ?4,
                                claimed_at = ?4, claim_token = ?5
                         WHERE id = ?1",
                        params![id, worker, now + lease_seconds as i64, now, token],
                    )?;
                    match serde_json::from_str::<Task>(&payload) {
                        Ok(task) => claimed.push(Task { claim_token: token, ..task }),
                        Err(error) => {
                            tx.execute(
                                "UPDATE task_queue SET status = 'failed', last_error = ?2,
                                        updated_at = ?3
                                 WHERE id = ?1",
                                params![id, format!("unparsable payload: {error}"), now],
                            )?;
                            if !is_child {
                                failed.extend(Self::failed_task_in_tx(tx, &id)?);
                            }
                        }
                    }
                }
                if !parked_any {
                    break;
                }
            }
            if !claimed.is_empty() {
                break;
            }
        }
        Ok(claimed)
    }

    /// Park a task that has used up its attempts. A child reports the error
    /// as its result, so its parent finalizes instead of waiting forever
    /// (PA-85); any other task becomes `failed` and drops its children's
    /// results (PA-97), or runs again when it was enqueued again meanwhile
    /// ([`Self::rerun_in_tx`]). Used where a task is found out of attempts
    /// without its worker having said why: a claim, and a worker's restart.
    fn park_exhausted_in_tx(
        tx: &rusqlite::Transaction<'_>,
        id: &str,
        is_child: bool,
        now: i64,
    ) -> Result<(), rusqlite::Error> {
        if is_child {
            let result = report_json(&StageReport::Failed(StageFailure::abandoned(EXHAUSTED_ERROR)));
            return Self::complete_child_in_tx(tx, id, &result, now);
        }
        if Self::rerun_in_tx(tx, id, now)? {
            return Ok(());
        }
        tx.execute(
            "UPDATE task_queue SET status = 'failed', claimed_by = NULL, lease_expires_at = NULL,
                    last_error = ?2, updated_at = ?3
             WHERE id = ?1",
            params![id, EXHAUSTED_ERROR, now],
        )?;
        tx.execute("DELETE FROM task_results WHERE parent_id = ?1", params![id])?;
        Ok(())
    }

    /// Put a task whose run is over, however it ended, back to `pending` with
    /// all its attempts when it was enqueued again while it ran (`rerun = 1`,
    /// see [`Self::enqueue_with_outcome`]): what it ran on is not the content
    /// the file has now, so neither its result nor its failure is that
    /// content's. The flag goes with it, so one enqueue is one more run.
    /// Whether it did. Its children's results go: they are of the old content.
    fn rerun_in_tx(tx: &rusqlite::Transaction<'_>, id: &str, now: i64) -> Result<bool, rusqlite::Error> {
        let rerun = tx.execute(
            "UPDATE task_queue SET status = 'pending', attempts = 0, claimed_by = NULL,
                    lease_expires_at = NULL, available_at = 0, last_error = NULL,
                    rerun = 0, pending_children = 0, updated_at = ?2
             WHERE id = ?1 AND rerun = 1",
            params![id, now],
        )? > 0;
        if rerun {
            tx.execute("DELETE FROM task_results WHERE parent_id = ?1", params![id])?;
        }
        Ok(rerun)
    }

    /// Type, serialized task and status of one queued task, without claiming
    /// it. The ack handlers use this to keep `rag_index_state` in step with
    /// the queue, which they can only do while the row still exists.
    #[cfg(test)]
    pub fn peek(
        &self,
        task_id: &str,
    ) -> Result<Option<(String, String, String)>, rusqlite::Error> {
        let conn = self.reader();
        let row = conn
            .query_row(
                "SELECT task_type, payload, status FROM task_queue WHERE id = ?1",
                params![task_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                    ))
                },
            )
            .optional()?;
        Ok(row)
    }

    /// Whether `claim` is the run its task was last handed to, and still runs.
    /// One whose lease ran out and that nobody else took yet still holds it.
    fn holds_in_tx(tx: &rusqlite::Transaction<'_>, claim: &Claim) -> Result<bool, rusqlite::Error> {
        let holds: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM task_queue WHERE id = ?1 AND status = 'running' AND claim_token = ?2)",
            params![claim.id, claim.token],
            |row| row.get(0),
        )?;
        if !holds {
            tracing::warn!(task_id = claim.id, "a report of a run that no longer holds its task is not taken");
        }
        Ok(holds)
    }

    /// Acknowledge a task. Normally the row is deleted; when a second enqueue
    /// arrived while it was running (`rerun = 1`, see `enqueue_with_outcome`)
    /// the row goes back to `pending` once so the latest content gets indexed.
    /// `None`: `claim` is not the run the task was last handed to, and nothing
    /// was done.
    pub fn complete(&self, claim: &Claim) -> Result<Option<FinishedTask>, rusqlite::Error> {
        let now = crate::common::util::unix_now_secs_i64();
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if !Self::holds_in_tx(&tx, claim)? {
            return Ok(None);
        }
        let task_id = claim.id.as_str();
        let row: Option<(String, String)> = tx
            .query_row(
                "SELECT task_type, payload FROM task_queue WHERE id = ?1",
                params![task_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((task_type, payload)) = row else {
            tx.commit()?;
            return Ok(None);
        };
        let requeued = Self::rerun_in_tx(&tx, task_id, now)?;
        if !requeued {
            tx.execute("DELETE FROM task_queue WHERE id = ?1", params![task_id])?;
            tx.execute(
                "DELETE FROM task_results WHERE parent_id = ?1",
                params![task_id],
            )?;
        }
        tx.commit()?;
        Ok(Some(FinishedTask {
            id: task_id.to_string(),
            kind: crate::stores::task_kind::TaskKind::parse(&task_type),
            payload,
            requeued,
        }))
    }

    /// Fan a claimed coordinator task out into per-model child tasks. The
    /// parent switches to 'waiting' and re-activates automatically when the
    /// last child reports its result. Child ids are derived from the parent
    /// id, so re-spawning after a crash is idempotent (stale partial results
    /// are discarded). `false`: `parent` no longer holds its task.
    pub fn spawn_children(&self, parent: &Claim, children: &[Task]) -> Result<bool, rusqlite::Error> {
        let now = crate::common::util::unix_now_secs_i64();
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if !Self::holds_in_tx(&tx, parent)? {
            return Ok(false);
        }
        let parent_id = parent.id.as_str();
        tx.execute(
            "DELETE FROM task_results WHERE parent_id = ?1",
            params![parent_id],
        )?;
        for task in children {
            let payload = serde_json::to_string(task)
                .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
            tx.execute(
                r#"
                INSERT INTO task_queue (id, queue, task_type, payload, status, attempts,
                                        available_at, created_at, updated_at, parent_id)
                VALUES (?1, ?2, ?3, ?4, 'pending', 0, 0, ?5, ?5, ?6)
                ON CONFLICT(id) DO UPDATE SET
                    queue = excluded.queue,
                    task_type = excluded.task_type,
                    payload = excluded.payload,
                    status = 'pending',
                    attempts = 0,
                    claimed_by = NULL,
                    lease_expires_at = NULL,
                    available_at = 0,
                    updated_at = excluded.updated_at,
                    parent_id = excluded.parent_id
                "#,
                params![task.id, task.kind.queue(), task.kind.as_str(), payload, now, parent_id],
            )?;
        }
        tx.execute(
            "UPDATE task_queue SET status = 'waiting', pending_children = ?2,
                    claimed_by = NULL, lease_expires_at = NULL, updated_at = ?3
             WHERE id = ?1",
            params![parent_id, children.len() as i64, now],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Store a child task's report and re-activate the parent when it was
    /// the last outstanding child.
    pub fn complete_child(&self, child: &Claim, report: &StageReport) -> Result<(), rusqlite::Error> {
        let now = crate::common::util::unix_now_secs_i64();
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::holds_in_tx(&tx, child)? {
            Self::complete_child_in_tx(&tx, &child.id, &report_json(report), now)?;
            tx.commit()?;
        }
        Ok(())
    }

    fn complete_child_in_tx(
        tx: &rusqlite::Transaction<'_>,
        child_id: &str,
        result: &str,
        now: i64,
    ) -> Result<(), rusqlite::Error> {
        let row: Option<(Option<String>, String)> = tx
            .query_row(
                "SELECT parent_id, task_type FROM task_queue WHERE id = ?1",
                params![child_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((parent_id, kind)) = row else {
            return Ok(());
        };
        tx.execute("DELETE FROM task_queue WHERE id = ?1", params![child_id])?;
        let Some(parent_id) = parent_id else {
            return Ok(());
        };
        tx.execute(
            "INSERT OR REPLACE INTO task_results (parent_id, kind, result, created_at)
             VALUES (?1, ?2, ?3, ?4)",
            params![parent_id, kind, result, now],
        )?;
        tx.execute(
            "UPDATE task_queue SET pending_children = pending_children - 1, updated_at = ?2
             WHERE id = ?1",
            params![parent_id, now],
        )?;
        tx.execute(
            "UPDATE task_queue SET status = 'pending', available_at = 0, claimed_by = NULL,
                    lease_expires_at = NULL, updated_at = ?2
             WHERE id = ?1 AND status = 'waiting' AND pending_children <= 0",
            params![parent_id, now],
        )?;
        Ok(())
    }

    /// What a parent task's children reported. A row this build cannot
    /// read (a stage it does not know) is left out, with a warning.
    pub fn child_results(&self, parent_id: &str) -> Result<Vec<ChildResult>, rusqlite::Error> {
        let conn = self.reader();
        let mut statement = conn
            .prepare("SELECT kind, result FROM task_results WHERE parent_id = ?1 ORDER BY kind")?;
        let rows = statement.query_map(params![parent_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut results = Vec::new();
        for row in rows {
            let (kind, result) = row?;
            match (Stage::parse(&kind), serde_json::from_str::<StageReport>(&result)) {
                (Some(stage), Ok(report)) => results.push(ChildResult { stage, report }),
                (_, read) => tracing::warn!(parent_id, kind, error = ?read.err(), "a child result that does not read"),
            }
        }
        Ok(results)
    }

    /// Record a processing failure. The task is retried with linear backoff
    /// until it runs out of attempts (or immediately parked when
    /// `requeue = false`).
    /// Returns the task when it is now parked as `failed` (a top-level task
    /// out of attempts, or one failed without a retry). One enqueued again
    /// while it ran is not parked: it runs on what the file holds now
    /// ([`Self::rerun_in_tx`]). Parked, it was recorded as the failure of the
    /// new content too, which then waited for the next edit
    /// (project-review-fixes-2026-12-26.md).
    pub fn fail(
        &self,
        claim: &Claim,
        failure: &StageFailure,
        requeue: bool,
    ) -> Result<Option<FailedTask>, rusqlite::Error> {
        let error_message = failure.error.as_str();
        let now = crate::common::util::unix_now_secs_i64();
        let mut conn = self.writer();
        // A child task that is out of retries must not be parked as 'failed'
        // (that would leave the parent waiting forever): record the error as
        // its result so the parent finalizes with a warning instead.
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if !Self::holds_in_tx(&tx, claim)? {
            return Ok(None);
        }
        let task_id = claim.id.as_str();
        let child: Option<(Option<String>, i64)> = tx
            .query_row(
                "SELECT parent_id, attempts FROM task_queue WHERE id = ?1",
                params![task_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((parent_id, attempts)) = &child {
            if !requeue || *attempts >= DEFAULT_MAX_ATTEMPTS {
                let settled = if parent_id.is_some() {
                    let result = report_json(&StageReport::Failed(failure.clone()));
                    Self::complete_child_in_tx(&tx, task_id, &result, now)?;
                    true
                } else {
                    Self::rerun_in_tx(&tx, task_id, now)?
                };
                if settled {
                    tx.commit()?;
                    return Ok(None);
                }
            }
        }
        let conn = &*tx;
        if requeue {
            conn.execute(
                "UPDATE task_queue SET
                        status = CASE WHEN attempts >= ?3 THEN 'failed' ELSE 'pending' END,
                        claimed_by = NULL, lease_expires_at = NULL,
                        available_at = ?2 + 30 * attempts,
                        last_error = ?4, updated_at = ?2
                 WHERE id = ?1",
                params![task_id, now, DEFAULT_MAX_ATTEMPTS, error_message],
            )?;
        } else {
            conn.execute(
                "UPDATE task_queue SET status = 'failed', claimed_by = NULL,
                        lease_expires_at = NULL, last_error = ?3, updated_at = ?2
                 WHERE id = ?1",
                params![task_id, now, error_message],
            )?;
        }
        // A parent parked as failed drops its children's results: revived or
        // enqueued again, it would otherwise finalize with them, results of
        // content that may since have changed (PA-97). A retry keeps them
        // (the same run goes on).
        conn.execute(
            "DELETE FROM task_results WHERE parent_id = ?1
               AND EXISTS (SELECT 1 FROM task_queue WHERE id = ?1 AND status = 'failed')",
            params![task_id],
        )?;
        let failed = match child {
            Some((None, _)) => Self::failed_task_in_tx(&tx, task_id)?,
            _ => None,
        };
        tx.commit()?;
        Ok(failed)
    }

    /// Return a claimed task to the queue without counting an attempt
    /// (used when work is deferred, e.g. the idle gate is closed).
    pub fn release(&self, claim: &Claim, delay_seconds: u64) -> Result<(), rusqlite::Error> {
        let now = crate::common::util::unix_now_secs_i64();
        let conn = self.writer();
        conn.execute(
            "UPDATE task_queue SET status = 'pending', claimed_by = NULL,
                    lease_expires_at = NULL,
                    attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END,
                    available_at = ?2 + ?3, updated_at = ?2
             WHERE id = ?1 AND status = 'running' AND claim_token = ?4",
            params![claim.id, now, delay_seconds as i64, claim.token],
        )?;
        Ok(())
    }

    /// Extend the lease on running tasks (call periodically for long jobs).
    pub fn heartbeat(
        &self,
        claims: &[Claim],
        lease_seconds: u64,
    ) -> Result<(), rusqlite::Error> {
        let now = crate::common::util::unix_now_secs_i64();
        let conn = self.writer();
        for claim in claims {
            conn.execute(
                "UPDATE task_queue SET lease_expires_at = ?3, updated_at = ?4
                 WHERE id = ?1 AND claim_token = ?2 AND status = 'running'",
                params![claim.id, claim.token, now + lease_seconds as i64, now],
            )?;
        }
        Ok(())
    }

    #[cfg(test)]
    /// Pending + running tasks, oldest first (dashboard / SSE feed).
    pub fn list_active(&self) -> Result<Vec<Task>, rusqlite::Error> {
        let conn = self.reader();
        let mut statement = conn.prepare(
            "SELECT payload FROM task_queue WHERE status IN ('pending', 'running', 'waiting')
             ORDER BY created_at, id",
        )?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        let mut tasks = Vec::new();
        for payload in rows {
            if let Ok(task) = serde_json::from_str::<Task>(&payload?) {
                tasks.push(task);
            }
        }
        Ok(tasks)
    }

    /// Aggregated queue snapshot for the dashboard queue monitor.
    /// Read-only, on the reader pool: the dashboard asks every 2 seconds,
    /// and on the writer this full-table scan held up every other write —
    /// FUSE's included — while it ran (PA-84).
    pub fn queue_status(&self) -> Result<QueueStatus, rusqlite::Error> {
        let now = crate::common::util::unix_now_secs_i64();
        let conn = self.reader();

        let mut queues = Vec::new();
        {
            let mut statement = conn.prepare(
                "SELECT queue,
                        SUM(CASE WHEN status = 'pending' AND available_at <= ?1 THEN 1 ELSE 0 END),
                        SUM(CASE WHEN status = 'pending' AND available_at > ?1 THEN 1 ELSE 0 END),
                        SUM(CASE WHEN status = 'running' THEN 1 ELSE 0 END),
                        SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END),
                        MIN(CASE WHEN status = 'pending' THEN created_at END),
                        SUM(CASE WHEN status = 'waiting' THEN 1 ELSE 0 END)
                 FROM task_queue GROUP BY queue ORDER BY queue",
            )?;
            let rows = statement.query_map(params![now], |row| {
                let oldest: Option<i64> = row.get(5)?;
                let queue: String = row.get(0)?;
                Ok(QueueCounts {
                    internal: QueueCounts::is_internal(&queue),
                    queue,
                    pending: row.get(1)?,
                    deferred: row.get(2)?,
                    running: row.get(3)?,
                    failed: row.get(4)?,
                    waiting: row.get(6)?,
                    oldest_pending_seconds: oldest.map(|created| (now - created).max(0)),
                })
            })?;
            for row in rows {
                queues.push(row?);
            }
        }


        let mut running = Vec::new();
        {
            let mut statement = conn.prepare(
                "SELECT id, queue, task_type, payload, claimed_by, attempts,
                        lease_expires_at, claimed_at
                 FROM task_queue WHERE status = 'running'
                 ORDER BY claimed_at LIMIT 20",
            )?;
            let rows = statement.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, Option<i64>>(6)?,
                    row.get::<_, Option<i64>>(7)?,
                ))
            })?;
            for row in rows {
                let (id, queue, task_type, payload, claimed_by, attempts, lease, claimed_at) = row?;
                running.push(RunningTaskView {
                    id,
                    queue,
                    task_type,
                    payload: parse_payload(payload),
                    claimed_by,
                    attempts,
                    running_seconds: claimed_at.map(|at| (now - at).max(0)),
                    lease_remaining_seconds: lease.map(|at| at - now),
                });
            }
        }

        let mut next_pending = Vec::new();
        {
            let mut statement = conn.prepare(
                "SELECT id, queue, task_type, payload FROM (
                     SELECT id, queue, task_type, payload, created_at,
                            ROW_NUMBER() OVER (PARTITION BY queue ORDER BY created_at, id) AS rank
                     FROM task_queue WHERE status = 'pending'
                 ) WHERE rank <= 5 ORDER BY queue, created_at, id",
            )?;
            let rows = statement.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })?;
            for row in rows {
                let (id, queue, task_type, payload) = row?;
                next_pending.push(PendingTaskView { id, queue, task_type, payload: parse_payload(payload) });
            }
        }

        let failed = Self::failed_tasks_on(&conn, None, 10)?;

        Ok(QueueStatus { queues, running, next_pending, failed, resources: None })
    }

    /// The parked tasks of one queue, newest first: the snapshot carries the
    /// newest few of all queues (feature-review-2026-12-24.md 56).
    pub fn failed_tasks(&self, queue: &str, limit: usize) -> Result<Vec<FailedTaskView>, rusqlite::Error> {
        Self::failed_tasks_on(&self.reader(), Some(queue), limit)
    }

    /// Puts parked tasks back to pending with all their attempts, as they were
    /// queued, and says how many (feature-gaps-2026-12-28.md 56). A task that is
    /// not parked is left alone: one read as failed a moment ago may be queued or
    /// running again, and must not be started over. They wait from now, behind
    /// what is queued: at their old place a queue of files that fail again
    /// would hold up every new one.
    pub fn retry_failed(&self, which: &FailedTasksToRetry) -> Result<usize, rusqlite::Error> {
        let (queue, id) = match which {
            FailedTasksToRetry::Queue(queue) => (Some(queue), None),
            FailedTasksToRetry::Id(id) => (None, Some(id)),
        };
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        // Each starts from phase 1, as a revived one does (PA-97).
        tx.execute(
            "DELETE FROM task_results WHERE parent_id IN (
                 SELECT id FROM task_queue
                  WHERE status = 'failed' AND parent_id IS NULL AND (queue = ?1 OR id = ?2))",
            params![queue, id],
        )?;
        // A child is not run without its parent, which has gone on without it.
        let retried = tx.execute(
            "UPDATE task_queue
                SET status = 'pending', attempts = 0, claimed_by = NULL, lease_expires_at = NULL,
                    available_at = 0, last_error = NULL, rerun = 0, pending_children = 0,
                    created_at = ?3, updated_at = ?3
              WHERE status = 'failed' AND parent_id IS NULL AND (queue = ?1 OR id = ?2)",
            params![queue, id, crate::common::util::unix_now_secs_i64()],
        )?;
        tx.commit()?;
        Ok(retried)
    }

    fn failed_tasks_on(
        conn: &rusqlite::Connection,
        queue: Option<&str>,
        limit: usize,
    ) -> Result<Vec<FailedTaskView>, rusqlite::Error> {
        let now = crate::common::util::unix_now_secs_i64();
        let mut statement = conn.prepare(
            "SELECT id, queue, task_type, payload, attempts, last_error, updated_at
             FROM task_queue WHERE status = 'failed' AND (?1 IS NULL OR queue = ?1)
             ORDER BY updated_at DESC, id LIMIT ?2",
        )?;
        let rows = statement.query_map(params![queue, limit as i64], |row| {
            Ok(FailedTaskView {
                id: row.get(0)?,
                queue: row.get(1)?,
                task_type: row.get(2)?,
                payload: parse_payload(row.get(3)?),
                attempts: row.get(4)?,
                last_error: row.get(5)?,
                age_seconds: (now - row.get::<_, i64>(6)?).max(0),
            })
        })?;
        rows.collect()
    }

    /// Startup recovery for a restarted worker: return its still-"running"
    /// tasks to the queue instead of waiting for the leases to expire.
    ///
    /// A task that has already been claimed `DEFAULT_MAX_ATTEMPTS` times is
    /// parked instead: the worker died with it in hand that many times, and
    /// handing it back is how one crashing input stopped the queue for
    /// good (security-review-2026-10-06.md SR-35). Returns the top-level
    /// tasks parked as `failed`, so their failure is recorded the way a
    /// failed ack's is.
    pub fn reset_worker(&self, worker: &str) -> Result<Vec<FailedTask>, rusqlite::Error> {
        let now = crate::common::util::unix_now_secs_i64();
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let exhausted: Vec<(String, bool)> = {
            let mut statement = tx.prepare(
                "SELECT id, parent_id IS NOT NULL FROM task_queue
                 WHERE claimed_by = ?1 AND status = 'running' AND attempts >= ?2",
            )?;
            let rows = statement.query_map(params![worker, DEFAULT_MAX_ATTEMPTS], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let mut parked = Vec::new();
        for (id, is_child) in exhausted {
            Self::park_exhausted_in_tx(&tx, &id, is_child, now)?;
            if !is_child {
                parked.extend(Self::failed_task_in_tx(&tx, &id)?);
            }
        }
        tx.execute(
            "UPDATE task_queue SET status = 'pending', claimed_by = NULL,
                    lease_expires_at = NULL, updated_at = ?2
             WHERE claimed_by = ?1 AND status = 'running'",
            params![worker, now],
        )?;
        tx.commit()?;
        Ok(parked)
    }

    fn prune_failed(&self) -> Result<(), rusqlite::Error> {
        let cutoff = crate::common::util::unix_now_secs_i64() - FAILED_TASK_TTL_SECONDS;
        let conn = self.writer();
        // Their children's results go too: nothing will finalize them.
        conn.execute(
            "DELETE FROM task_results WHERE parent_id IN (
                 SELECT id FROM task_queue WHERE status = 'failed' AND updated_at < ?1
             )",
            params![cutoff],
        )?;
        conn.execute(
            "DELETE FROM task_queue WHERE status = 'failed' AND updated_at < ?1",
            params![cutoff],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stores::task_kind::FailureCause;
    use serde_json::json;

    fn done(result: serde_json::Value) -> StageReport {
        StageReport::Done(result)
    }

    fn failure(result: &ChildResult) -> &StageFailure {
        match &result.report {
            StageReport::Failed(failure) => failure,
            StageReport::Done(done) => panic!("not a failure: {done}"),
        }
    }

    fn make_task(id: &str, kind: TaskKind) -> Task {
        Task {
            id: id.to_string(),
            kind,
            payload: json!({"uuid": id}),
            claim_token: String::new(),
        }
    }

    /// metadata-architecture-fixes-2026-12-28.md M3: a run whose lease ran out
    /// and whose task went to another run ends nothing of that one.
    #[test]
    fn a_run_that_lost_its_task_changes_nothing_of_the_next_run() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store.enqueue(&make_task("a", TaskKind::RagIndex)).unwrap();
        let queues = [TaskKind::RagIndex.queue().to_string()];
        let lost = store.claim(&queues, "w", 60).unwrap().into_task().unwrap().claim();
        // The same worker takes it again: only the token tells the runs apart.
        store.force_attempts_for_tests("a", 1, true);
        let held = store.claim(&queues, "w", 60).unwrap().into_task().unwrap().claim();
        assert_ne!(lost.token, held.token);
        let before = store.status_and_attempts_for_tests("a");

        assert!(store.complete(&lost).unwrap().is_none());
        assert!(store.fail(&lost, &StageFailure::processing("late"), false).unwrap().is_none());
        store.release(&lost, 0).unwrap();
        assert!(!store.spawn_children(&lost, &[make_task("a:ocr", TaskKind::Stage(Stage::Ocr))]).unwrap());
        assert_eq!(store.status_and_attempts_for_tests("a"), before);
        assert!(store.status_and_attempts_for_tests("a:ocr").is_none());

        // A child's late report does not answer for the child that runs now.
        assert!(store.spawn_children(&held, &[make_task("a:ocr", TaskKind::Stage(Stage::Ocr))]).unwrap());
        let child_queue = [TaskKind::Stage(Stage::Ocr).queue().to_string()];
        let lost_child = store.claim(&child_queue, "w", 60).unwrap().into_task().unwrap().claim();
        store.force_attempts_for_tests("a:ocr", 1, true);
        let held_child = store.claim(&child_queue, "w", 60).unwrap().into_task().unwrap().claim();
        store.complete_child(&lost_child, &StageReport::Done(json!("old"))).unwrap();
        assert!(store.child_results("a").unwrap().is_empty());
        store.complete_child(&held_child, &StageReport::Done(json!("new"))).unwrap();
        assert_eq!(store.child_results("a").unwrap().len(), 1);
    }

    /// The snapshot carries the newest ten parked tasks of all queues; one
    /// queue's list carries its own, up to what is asked for.
    #[test]
    fn one_queues_failed_tasks_are_listed_past_the_snapshots() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        for i in 0..14 {
            store.enqueue(&make_task(&format!("rag-{i}"), TaskKind::RagIndex)).unwrap();
        }
        store.enqueue(&make_task("photo", TaskKind::PhotoIndex)).unwrap();
        store
            .writer()
            .execute("UPDATE task_queue SET status = 'failed', last_error = 'why'", [])
            .unwrap();
        assert_eq!(store.queue_status().unwrap().failed.len(), 10);
        let listed = store.failed_tasks("tasks:rag_index", 100).unwrap();
        assert_eq!(listed.len(), 14);
        assert!(listed.iter().all(|task| task.queue == "tasks:rag_index" && task.last_error.as_deref() == Some("why")));
        assert_eq!(store.failed_tasks("tasks:rag_index", 5).unwrap().len(), 5);
    }

    /// feature-gaps 56: a queue's parked tasks, or one, run again from the
    /// start with what they were queued with. Nothing else is touched.
    #[test]
    fn parked_tasks_are_queued_again_and_only_they() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        for id in ["a", "b", "running"] {
            store.enqueue(&make_task(id, TaskKind::RagIndex)).unwrap();
        }
        store.enqueue(&make_task("photo", TaskKind::PhotoIndex)).unwrap();
        store
            .writer()
            .execute("UPDATE task_queue SET status = 'failed', attempts = 5, last_error = 'why', created_at = 1 WHERE id != 'running'", [])
            .unwrap();
        assert_eq!(store.claim(&["tasks:rag_index".to_string()], "w", 60).unwrap().into_task().unwrap().id, "running");

        // One read as failed that runs meanwhile keeps running, once.
        assert_eq!(store.retry_failed(&FailedTasksToRetry::Id("running".into())).unwrap(), 0);
        assert_eq!(store.status_and_attempts_for_tests("running"), Some(("running".into(), 1)));
        assert_eq!(store.complete(&store.claim_for_tests("running")).unwrap().map(|done| done.requeued), Some(false));

        assert_eq!(store.retry_failed(&FailedTasksToRetry::Id("a".into())).unwrap(), 1);
        assert_eq!(store.status_and_attempts_for_tests("a"), Some(("pending".into(), 0)));
        assert_eq!(store.status_and_attempts_for_tests("b"), Some(("failed".into(), 5)));
        assert_eq!(store.retry_failed(&FailedTasksToRetry::Queue("tasks:rag_index".into())).unwrap(), 1);
        assert_eq!(store.status_and_attempts_for_tests("photo"), Some(("failed".into(), 5)));

        let again = store.claim_many("tasks:rag_index", "w", 60, 10).unwrap().tasks;
        assert_eq!(again.iter().map(|task| (task.id.as_str(), &task.payload)).collect::<Vec<_>>(), [("a", &json!({"uuid": "a"})), ("b", &json!({"uuid": "b"}))]);
    }

    /// AR-47: a claim reports every top-level task it parks — out of
    /// attempts when it is due, its lease run out once too often, a payload
    /// it cannot read — so their end is recorded like a failed ack's. A child
    /// is not named: its failure is its parent's to report.
    #[test]
    fn a_claim_reports_every_task_it_parks() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        let queue = "tasks:rag_index";
        for id in ["exhausted", "expired", "poison", "fine"] {
            store.enqueue(&make_task(id, TaskKind::RagIndex)).unwrap();
        }
        store.force_attempts_for_tests("exhausted", DEFAULT_MAX_ATTEMPTS, false);
        store.force_attempts_for_tests("expired", DEFAULT_MAX_ATTEMPTS, true);
        store
            .writer()
            .execute("UPDATE task_queue SET payload = 'not json' WHERE id = 'poison'", [])
            .unwrap();
        let mut failed = Vec::new();
        // The first claim parks what is due before "fine"; the empty one at
        // the end finds the expired lease.
        loop {
            let claimed = store.claim(&[queue.to_string()], "w", 60).unwrap();
            failed.extend(claimed.failed.into_iter().map(|task| task.id));
            if claimed.tasks.is_empty() {
                break;
            }
        }
        failed.sort();
        assert_eq!(failed, ["exhausted", "expired", "poison"]);
        assert_eq!(
            store
                .fail(&store.claim_for_tests("fine"), &StageFailure::processing("boom"), false)
                .unwrap()
                .map(|task| (task.id, task.kind)),
            Some(("fine".to_string(), Some(TaskKind::RagIndex)))
        );
    }

    /// PA-84: the dashboard's snapshot reads without the writer, so a long
    /// write elsewhere does not stall it — and it does not stall writes.
    #[test]
    fn queue_status_answers_while_the_writer_is_held() {
        let store = Arc::new(TaskQueueStore::new_in_memory().unwrap());
        store.enqueue(&make_task("a", TaskKind::RagIndex)).unwrap();
        let writer = store.writer();
        let (tx, rx) = std::sync::mpsc::channel();
        let reading = store.clone();
        std::thread::spawn(move || {
            let _ = tx.send(reading.queue_status().map(|status| status.queues));
        });
        let queues = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("queue_status waited for the writer")
            .unwrap();
        drop(writer);
        assert_eq!(queues[0].pending, 1);
    }

    #[test]
    fn claim_query_reads_the_index_in_order_without_a_temp_sort() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        let conn = store.reader();
        let mut statement = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {CLAIM_QUERY}"))
            .unwrap();
        let plan: Vec<String> = statement
            .query_map(params!["tasks:x", 0i64, 1i64], |row| row.get::<_, String>(3))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        let joined = plan.join(" | ");
        assert!(
            joined.contains("idx_task_queue_claim_order"),
            "plan should use the ordered index: {joined}"
        );
        assert!(
            !joined.contains("TEMP B-TREE"),
            "plan should not sort: {joined}"
        );
    }

    #[test]
    fn claim_many_takes_a_batch_in_one_transaction_oldest_first() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        for id in ["p1", "p2", "p3"] {
            store
                .enqueue(&make_task(id, TaskKind::PhotoIndex))
                .unwrap();
        }
        let batch = store
            .claim_many("tasks:photo_index", "w1", 60, 2).unwrap().tasks;
        assert_eq!(
            batch.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
            vec!["p1", "p2"]
        );
        let rest = store
            .claim_many("tasks:photo_index", "w1", 60, 10).unwrap().tasks;
        assert_eq!(rest.len(), 1);
        assert_eq!(rest[0].id, "p3");
        assert!(store
            .claim_many("tasks:photo_index", "w1", 60, 10).unwrap().tasks
            .is_empty());
    }

    #[test]
    fn enqueue_same_id_while_pending_is_a_no_op() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        let task = make_task("rag_index:f1", TaskKind::RagIndex);
        assert_eq!(
            store.enqueue_with_outcome(&task).unwrap(),
            EnqueueOutcome::Inserted
        );
        assert_eq!(
            store.enqueue_with_outcome(&task).unwrap(),
            EnqueueOutcome::AlreadyPending
        );
        assert!(store.is_active("rag_index:f1").unwrap());
        let queues = ["tasks:rag_index".to_string()];
        assert!(store.claim(&queues, "w1", 60).unwrap().into_task().is_some());
        assert!(store.claim(&queues, "w1", 60).unwrap().into_task().is_none());
    }

    #[test]
    fn enqueue_same_id_while_running_reruns_exactly_once() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        let task = make_task("rag_index:f2", TaskKind::RagIndex);
        let queues = ["tasks:rag_index".to_string()];
        store.enqueue(&task).unwrap();
        let running = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        assert_eq!(
            store.enqueue_with_outcome(&task).unwrap(),
            EnqueueOutcome::RerunRequested
        );
        // Still only one row, still running: no second claim while in flight.
        assert!(store.claim(&queues, "w2", 60).unwrap().into_task().is_none());
        // Ack → back to pending once.
        assert!(store.complete(&running.claim()).unwrap().unwrap().requeued);
        assert!(store.is_active("rag_index:f2").unwrap());
        let again = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        assert_eq!(again.id, "rag_index:f2");
        // Second ack deletes for good.
        assert!(!store.complete(&again.claim()).unwrap().unwrap().requeued);
        assert!(!store.is_active("rag_index:f2").unwrap());
        assert!(store.peek("rag_index:f2").unwrap().is_none());
    }

    /// A file written again during the last attempt of its task is indexed as
    /// it is now, whichever way that attempt ends: the failure is the old
    /// content's, so nothing is parked and nothing is reported
    /// (project-review-fixes-2026-12-26.md). It is one more run, not a loop.
    #[test]
    fn a_task_enqueued_again_during_its_last_attempt_runs_again() {
        let queues = ["tasks:rag_index".to_string()];
        let task = make_task("rag_index:f4", TaskKind::RagIndex);
        type End = fn(&TaskQueueStore) -> Vec<FailedTask>;
        let ends: [(&str, End); 4] = [
            ("a failure without a retry", |store| {
                store.fail(&store.claim_for_tests("rag_index:f4"), &StageFailure::processing("boom"), false).unwrap().into_iter().collect()
            }),
            ("a failure out of attempts", |store| {
                store.force_attempts_for_tests("rag_index:f4", DEFAULT_MAX_ATTEMPTS, false);
                store.fail(&store.claim_for_tests("rag_index:f4"), &StageFailure::processing("boom"), true).unwrap().into_iter().collect()
            }),
            ("a lease that ran out", |store| {
                store.force_attempts_for_tests("rag_index:f4", DEFAULT_MAX_ATTEMPTS, true);
                // Another queue's claim: it only cleans up.
                store.claim(&["tasks:caption".to_string()], "w2", 60).unwrap().failed
            }),
            ("a worker that died", |store| {
                store.force_attempts_for_tests("rag_index:f4", DEFAULT_MAX_ATTEMPTS, false);
                store.reset_worker("w1").unwrap()
            }),
        ];
        for (how, end) in ends {
            let store = TaskQueueStore::new_in_memory().unwrap();
            store.enqueue(&task).unwrap();
            store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
            assert_eq!(store.enqueue_with_outcome(&task).unwrap(), EnqueueOutcome::RerunRequested);
            assert!(end(&store).is_empty(), "{how}: nothing is parked");
            assert_eq!(store.status_and_attempts_for_tests("rag_index:f4"), Some(("pending".to_string(), 0)), "{how}");
            store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
            let parked = store.fail(&store.claim_for_tests("rag_index:f4"), &StageFailure::processing("boom"), false).unwrap();
            assert!(parked.is_some(), "{how}: the run on the new content fails for good");
        }
    }

    /// The clean-up reads the waiting parents and their children once each,
    /// and never the children for each parent: with thousands of parents
    /// waiting that was seconds per look (project-review-fixes-2026-12-26.md).
    #[test]
    fn the_clean_up_does_not_look_for_each_parents_children() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        let conn = store.writer();
        for sql in [CLEANUP_DUE_QUERY, WAKE_STRANDED_PARENTS] {
            let mut statement = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
            let plan = statement
                .query_map(params![0i64], |row| row.get::<_, String>(3))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
                .join(" | ");
            assert!(plan.contains("LIST SUBQUERY") && !plan.contains("CORRELATED"), "{plan}");
            assert!(plan.contains("COVERING INDEX idx_task_queue_parent"), "{plan}");
        }
    }

    /// One read of the ids answers what [`TaskQueueStore::is_active`] does.
    #[test]
    fn active_ids_are_the_queued_and_running_ones_of_the_kind() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        for id in ["failed", "running", "queued"] {
            store.enqueue(&make_task(id, TaskKind::PhotoIndex)).unwrap();
        }
        store.enqueue(&make_task("other", TaskKind::RagIndex)).unwrap();
        store.claim(&["tasks:photo_index".to_string()], "w", 60).unwrap();
        store.writer().execute("UPDATE task_queue SET status = 'running' WHERE id = 'running'", []).unwrap();
        store.fail(&store.claim_for_tests("failed"), &StageFailure::processing("boom"), false).unwrap();
        let active = store.active_ids(TaskKind::PhotoIndex).unwrap();
        assert_eq!(active, HashSet::from(["running".to_string(), "queued".to_string()]));
    }

    #[test]
    fn enqueue_same_id_after_failure_revives_the_row() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        let task = make_task("rag_index:f3", TaskKind::RagIndex);
        let queues = ["tasks:rag_index".to_string()];
        store.enqueue(&task).unwrap();
        let running = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        store.fail(&running.claim(), &StageFailure::processing("boom"), false).unwrap();
        assert!(!store.is_active("rag_index:f3").unwrap());
        assert_eq!(
            store.enqueue_with_outcome(&task).unwrap(),
            EnqueueOutcome::Revived
        );
        let revived = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        assert_eq!(revived.id, "rag_index:f3");
    }

    #[test]
    fn enqueue_claim_complete_roundtrip() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue(&make_task("a", TaskKind::RagIndex))
            .unwrap();
        store
            .enqueue(&make_task("b", TaskKind::RagIndex))
            .unwrap();

        let first = store
            .claim(&["tasks:rag_index".to_string()], "w1", 60).unwrap().into_task()
            .unwrap();
        assert_eq!(first.id, "a");
        let second = store
            .claim(&["tasks:rag_index".to_string()], "w1", 60).unwrap().into_task()
            .unwrap();
        assert_eq!(second.id, "b");
        assert!(store
            .claim(&["tasks:rag_index".to_string()], "w1", 60).unwrap().into_task()
            .is_none());

        store.complete(&store.claim_for_tests("a")).unwrap();
        store.complete(&store.claim_for_tests("b")).unwrap();
        assert!(store.list_active().unwrap().is_empty());
    }

    #[test]
    fn queue_priority_order_is_respected() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue(&make_task("idx", TaskKind::RagIndex))
            .unwrap();
        store
            .enqueue(&make_task("del", TaskKind::RagDelete))
            .unwrap();

        let queues = vec![
            "tasks:rag_delete".to_string(),
            "tasks:rag_index".to_string(),
        ];
        let first = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        assert_eq!(first.id, "del");
    }

    #[test]
    fn expired_lease_is_reclaimed() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue(&make_task("a", TaskKind::RagIndex))
            .unwrap();
        let claimed = store
            .claim(&["tasks:rag_index".to_string()], "w1", 0).unwrap().into_task();
        assert!(claimed.is_some());

        // Lease of 0 seconds is already expired; a different worker can
        // reclaim the task on its next poll.
        std::thread::sleep(std::time::Duration::from_millis(1100));
        let reclaimed = store
            .claim(&["tasks:rag_index".to_string()], "w2", 60).unwrap().into_task();
        assert!(reclaimed.is_some());
        assert_eq!(reclaimed.unwrap().id, "a");
    }

    /// An idle poll must not queue behind the writer:
    /// with the writer held elsewhere, a claim on an empty queue still
    /// returns at once.
    #[test]
    fn an_empty_claim_does_not_take_the_writer() {
        let store = Arc::new(TaskQueueStore::new_in_memory().unwrap());
        let held = store.writer();
        let (sender, receiver) = std::sync::mpsc::channel();
        let claimer = Arc::clone(&store);
        std::thread::spawn(move || {
            let claimed = claimer.claim(&["tasks:rag_index".to_string()], "w1", 60);
            let _ = sender.send(claimed.map(|claimed| claimed.tasks.is_empty()));
        });
        let outcome = receiver.recv_timeout(std::time::Duration::from_secs(5));
        drop(held);
        assert_eq!(outcome.expect("the empty claim waited for the writer"), Ok(true));
    }

    /// The clean-ups the empty path runs are not tied to the queue being
    /// polled: an expired lease in one queue is still given back when only
    /// another queue is being claimed.
    #[test]
    fn a_claim_on_another_queue_still_returns_an_expired_lease() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue(&make_task("a", TaskKind::RagIndex))
            .unwrap();
        assert!(store
            .claim(&["tasks:rag_index".to_string()], "w1", 0).unwrap().into_task()
            .is_some());
        std::thread::sleep(std::time::Duration::from_millis(1100));

        assert!(store
            .claim(&["tasks:caption".to_string()], "w2", 60).unwrap().into_task()
            .is_none());
        let (_, _, status) = store.peek("a").unwrap().unwrap();
        assert_eq!(status, "pending");
    }

    /// SR-35: a child its worker keeps dying on reports the error to its
    /// parent on the restart after its last attempt, so the parent goes on
    /// to its phase 2 instead of waiting, and the child is not handed out
    /// again.
    #[test]
    fn a_child_its_worker_keeps_dying_on_reports_to_its_parent() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue(&make_task("parent", TaskKind::RagIndex))
            .unwrap();
        let index = vec!["tasks:rag_index".to_string()];
        let parent = store.claim(&index, "w", 60).unwrap().into_task().unwrap();
        store
            .spawn_children(
                &parent.claim(),
                &[make_task("parent:caption", TaskKind::Stage(Stage::Caption))],
            )
            .unwrap();
        let ollama = vec!["tasks:caption".to_string()];
        for attempt in 1..=DEFAULT_MAX_ATTEMPTS {
            let child = store.claim(&ollama, "w", 60).unwrap().into_task();
            assert_eq!(child.unwrap().id, "parent:caption", "attempt {attempt}");
            let parked = store.reset_worker("w").unwrap();
            // Only top-level tasks are named: a child's failure is its
            // parent's to report.
            assert!(parked.is_empty());
        }
        assert!(store.claim(&ollama, "w", 60).unwrap().into_task().is_none());
        let results = store.child_results("parent").unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(*failure(&results[0]), StageFailure::abandoned(EXHAUSTED_ERROR));
        let (_, _, status) = store.peek("parent").unwrap().unwrap();
        assert_eq!(status, "pending");
    }

    /// SR-35: a row already out of attempts when it is found pending (an
    /// older worker-reset put it back) is parked by the claim, and the claim
    /// hands out the next one in its place.
    #[test]
    fn a_claim_parks_a_row_out_of_attempts_and_takes_the_next() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        for id in ["a-spent", "b-fresh", "c-fresh"] {
            store
                .enqueue(&make_task(id, TaskKind::RagIndex))
                .unwrap();
        }
        store
            .writer()
            .execute(
                "UPDATE task_queue SET attempts = ?1 WHERE id = 'a-spent'",
                params![DEFAULT_MAX_ATTEMPTS],
            )
            .unwrap();
        let batch = store.claim_many("tasks:rag_index", "w", 60, 2).unwrap().tasks;
        assert_eq!(
            batch.iter().map(|task| task.id.as_str()).collect::<Vec<_>>(),
            vec!["b-fresh", "c-fresh"]
        );
        let (_, _, status) = store.peek("a-spent").unwrap().unwrap();
        assert_eq!(status, "failed");
        // A restart with attempts left gives everything back, and parks
        // nothing.
        assert!(store.reset_worker("w").unwrap().is_empty());
        let (_, _, status) = store.peek("b-fresh").unwrap().unwrap();
        assert_eq!(status, "pending");
    }

    #[test]
    fn fail_requeues_with_backoff_then_parks() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue(&make_task("a", TaskKind::RagIndex))
            .unwrap();
        let queues = vec!["tasks:rag_index".to_string()];

        let task = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        store.fail(&task.claim(), &StageFailure::processing("boom"), false).unwrap();
        // Parked as failed: not claimable, not listed as active.
        assert!(store.claim(&queues, "w1", 60).unwrap().into_task().is_none());
        assert!(store.list_active().unwrap().is_empty());
    }

    #[test]
    fn release_returns_task_without_attempt_penalty() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue(&make_task("p", TaskKind::PhotoIndex))
            .unwrap();
        let queues = vec!["tasks:photo_index".to_string()];
        let task = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        store.release(&task.claim(), 0).unwrap();
        let again = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        assert_eq!(again.id, "p");
    }

    #[test]
    fn parent_waits_for_children_and_reactivates() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue(&make_task("parent", TaskKind::RagIndex))
            .unwrap();
        let queues = vec!["tasks:rag_index".to_string()];
        let parent = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();

        let children = vec![
            make_task("parent-caption", TaskKind::Stage(Stage::Caption)),
            make_task("parent-ocr", TaskKind::Stage(Stage::Ocr)),
        ];
        store.spawn_children(&parent.claim(), &children).unwrap();

        // Parent is waiting: not claimable, but still listed as active.
        assert!(store.claim(&queues, "w1", 60).unwrap().into_task().is_none());
        assert_eq!(store.list_active().unwrap().len(), 3);

        let ollama_queues = vec!["tasks:caption".to_string()];
        let child = store.claim(&ollama_queues, "w1", 60).unwrap().into_task().unwrap();
        store
            .complete_child(&child.claim(), &done(json!({"caption_text": "a cat"})))
            .unwrap();
        // One child left: parent still waiting.
        assert!(store.claim(&queues, "w1", 60).unwrap().into_task().is_none());

        let yomitoku_queues = vec!["tasks:ocr".to_string()];
        let child = store.claim(&yomitoku_queues, "w1", 60).unwrap().into_task().unwrap();
        store
            .complete_child(&child.claim(), &done(json!({"text": "ocr"})))
            .unwrap();

        // All children done: parent is claimable again with its results.
        let reactivated = store.claim(&queues, "w2", 60).unwrap().into_task().unwrap();
        assert_eq!(reactivated.id, "parent");
        let results = store.child_results(&reactivated.id).unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].stage, Stage::Caption);

        // Completing the parent cleans up its results.
        store.complete(&reactivated.claim()).unwrap();
        assert!(store.child_results("parent").unwrap().is_empty());
    }

    /// PA-97: a parent that ends as failed keeps none of its children's
    /// results, so reviving it starts over from phase 1.
    #[test]
    fn a_failed_parent_keeps_no_child_results() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        let parents = ["tasks:rag_index".to_string()];
        store.enqueue(&make_task("rag:a", TaskKind::RagIndex)).unwrap();
        let parent = store.claim(&parents, "w", 60).unwrap().into_task().unwrap();
        store
            .spawn_children(&parent.claim(), &[make_task("rag:a-ollama", TaskKind::Stage(Stage::Caption))])
            .unwrap();
        let child = store.claim(&[TaskKind::Stage(Stage::Caption).queue().to_string()], "w", 60).unwrap().into_task().unwrap();
        store.complete_child(&child.claim(), &done(json!({"caption_text": "old"}))).unwrap();
        let again = store.claim(&parents, "w", 60).unwrap().into_task().unwrap();
        assert_eq!(store.child_results(&again.id).unwrap().len(), 1);

        store.fail(&again.claim(), &StageFailure::processing("embedding server down"), false).unwrap();
        assert!(store.child_results("rag:a").unwrap().is_empty());
        assert_eq!(
            store.enqueue_with_outcome(&make_task("rag:a", TaskKind::RagIndex)).unwrap(),
            EnqueueOutcome::Revived
        );
        assert!(store.child_results("rag:a").unwrap().is_empty());
    }

    /// PA-62: a parent waiting for its phase 2 that is enqueued again drops
    /// its children's results, so it analyses the new content.
    #[test]
    fn a_new_enqueue_drops_the_results_phase_two_was_waiting_on() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        let parents = ["tasks:photo_index".to_string()];
        store.enqueue(&make_task("photo:a", TaskKind::PhotoIndex)).unwrap();
        let parent = store.claim(&parents, "w", 60).unwrap().into_task().unwrap();
        store
            .spawn_children(&parent.claim(), &[make_task("photo:a-clip", TaskKind::Stage(Stage::Clip))])
            .unwrap();
        let child = store.claim(&[TaskKind::Stage(Stage::Clip).queue().to_string()], "w", 60).unwrap().into_task().unwrap();
        store.complete_child(&child.claim(), &done(json!({"image_embedding": [1.0]}))).unwrap();
        assert_eq!(store.child_results("photo:a").unwrap().len(), 1, "waiting for phase 2");

        assert_eq!(
            store.enqueue_with_outcome(&make_task("photo:a", TaskKind::PhotoIndex)).unwrap(),
            EnqueueOutcome::AlreadyPending
        );
        assert!(store.child_results("photo:a").unwrap().is_empty());
    }

    /// PA-85: a child whose lease keeps expiring ends as an error result, so
    /// its parent runs again; a parent already stranded by a parked child
    /// (what the old reclaim did) is picked up by the same pass.
    #[test]
    fn an_expired_child_does_not_strand_its_parent() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        let parents = ["tasks:rag_index".to_string()];
        let children = ["tasks:caption".to_string()];
        for id in ["parent-a", "parent-b"] {
            store.enqueue(&make_task(id, TaskKind::RagIndex)).unwrap();
            let claimed = store.claim(&parents, "w", 60).unwrap().into_task().unwrap();
            store
                .spawn_children(
                    &claimed.claim(),
                    &[make_task(&format!("{id}:caption"), TaskKind::Stage(Stage::Caption))],
                )
                .unwrap();
        }
        // parent-a's child: claimed and its lease run out on the last attempt.
        let child = store.claim(&children, "w", 60).unwrap().into_task().unwrap();
        assert_eq!(child.id, "parent-a:caption");
        // parent-b's child: parked the way the old reclaim parked it.
        {
            let conn = store.writer();
            conn.execute(
                "UPDATE task_queue SET attempts = ?1, lease_expires_at = 1 WHERE id = 'parent-a:caption'",
                params![DEFAULT_MAX_ATTEMPTS],
            )
            .unwrap();
            conn.execute("UPDATE task_queue SET status = 'failed' WHERE id = 'parent-b:caption'", [])
                .unwrap();
        }

        // Nothing pending on the child queue: this claim runs the reclaim.
        assert!(store.claim(&children, "w", 60).unwrap().into_task().is_none());
        let results = store.child_results("parent-a").unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(failure(&results[0]).cause, FailureCause::Abandoned);
        assert!(failure(&results[0]).error.contains("lease expired"), "{results:?}");
        let mut again = Vec::new();
        while let Some(task) = store.claim(&parents, "w", 60).unwrap().into_task() {
            again.push(task.id);
        }
        again.sort();
        assert_eq!(again, vec!["parent-a", "parent-b"]);
    }

    #[test]
    fn terminal_child_failure_becomes_error_result() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue(&make_task("p2", TaskKind::RagIndex))
            .unwrap();
        let queues = vec!["tasks:rag_index".to_string()];
        let parent = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        store
            .spawn_children(
                &parent.claim(),
                &[make_task("p2-transcription", TaskKind::Stage(Stage::Transcription))],
            )
            .unwrap();

        let whisper_queues = vec!["tasks:transcription".to_string()];
        let child = store.claim(&whisper_queues, "w1", 60).unwrap().into_task().unwrap();
        // Non-retryable failure: the parent must still reactivate, with the
        // error recorded as the child's result.
        store.fail(&child.claim(), &StageFailure::processing("model exploded"), false).unwrap();

        let reactivated = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        assert_eq!(reactivated.id, "p2");
        let results = store.child_results("p2").unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!((results[0].stage, failure(&results[0])), (Stage::Transcription, &StageFailure::processing("model exploded")));
    }

    #[test]
    fn duplicate_enqueue_replaces_and_resets() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        let task = make_task("dup", TaskKind::PhotoIndex);
        store.enqueue(&task).unwrap();
        store.enqueue(&task).unwrap();
        assert_eq!(store.list_active().unwrap().len(), 1);
    }
}
