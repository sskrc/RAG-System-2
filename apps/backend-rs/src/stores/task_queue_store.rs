//! Durable SQLite-backed task queue.
//!
//! Tasks survive process crashes and forced reboots. Consumers claim a task with a lease; if the consumer dies, the
//! lease expires and the task becomes claimable again. The store also manages
//! "concurrency slots" so queues assigned to the same resource group (e.g.
//! every GPU-heavy queue) cannot run at the same time beyond the group limit,
//! even across separate consumer processes.

use rusqlite::{params, Connection, OptionalExtension};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::stores::db::Database;
use crate::stores::task_kind::{ChildResult, Stage, StageFailure, StageReport, Task};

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

fn now_epoch() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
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
        let now = now_epoch();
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

    /// Claim the oldest available task from the given queues (priority = the
    /// order of `queues`). Expired leases are reclaimed when nothing is
    /// pending, so a crashed consumer's tasks flow back automatically.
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
        let now = now_epoch();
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
            tx.execute(
                "UPDATE task_queue SET status = 'failed', updated_at = ?1,
                        last_error = COALESCE(last_error, 'lease expired repeatedly')
                 WHERE status = 'running' AND lease_expires_at < ?1 AND attempts >= ?2
                   AND parent_id IS NULL",
                params![now, DEFAULT_MAX_ATTEMPTS],
            )?;
            for id in &expired_parents {
                failed.extend(Self::failed_task_in_tx(&tx, id)?);
            }
            // A parent still waiting with no child left to report (the
            // children the old path parked) runs again with what it has.
            tx.execute(
                "UPDATE task_queue SET status = 'pending', pending_children = 0, available_at = 0,
                        claimed_by = NULL, lease_expires_at = NULL, updated_at = ?1
                 WHERE status = 'waiting'
                   AND NOT EXISTS (
                       SELECT 1 FROM task_queue child
                       WHERE child.parent_id = task_queue.id
                         AND child.status IN ('pending', 'running', 'waiting')
                   )",
                params![now],
            )?;
            let reclaimed = tx.execute(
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
            "SELECT task_type, payload FROM task_queue WHERE id = ?1 AND status = 'failed'",
            params![id],
            |row| {
                Ok(FailedTask {
                    id: id.to_string(),
                    kind: crate::stores::task_kind::TaskKind::parse(&row.get::<_, String>(0)?),
                    payload: row.get(1)?,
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
        self.claim_has_work(queues, now_epoch())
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
        let mut cleanup = conn.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM task_queue
                            WHERE status = 'running' AND lease_expires_at < ?1)
                 OR EXISTS(SELECT 1 FROM task_queue AS parent
                            WHERE parent.status = 'waiting'
                              AND NOT EXISTS (
                                  SELECT 1 FROM task_queue child
                                  WHERE child.parent_id = parent.id
                                    AND child.status IN ('pending', 'running', 'waiting')
                              ))",
        )?;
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
                    tx.execute(
                        "UPDATE task_queue SET status = 'running', claimed_by = ?2,
                                attempts = attempts + 1, lease_expires_at = ?3, updated_at = ?4,
                                claimed_at = ?4
                         WHERE id = ?1",
                        params![id, worker, now + lease_seconds as i64, now],
                    )?;
                    match serde_json::from_str::<Task>(&payload) {
                        Ok(task) => claimed.push(task),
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
    /// results (PA-97). Used where a task is found out of attempts without
    /// its worker having said why: a claim, and a worker's restart.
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
        tx.execute(
            "UPDATE task_queue SET status = 'failed', claimed_by = NULL, lease_expires_at = NULL,
                    last_error = ?2, updated_at = ?3
             WHERE id = ?1",
            params![id, EXHAUSTED_ERROR, now],
        )?;
        tx.execute("DELETE FROM task_results WHERE parent_id = ?1", params![id])?;
        Ok(())
    }

    /// Type, serialized task and status of one queued task, without claiming
    /// it. The ack handlers use this to keep `rag_index_state` in step with
    /// the queue, which they can only do while the row still exists.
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

    /// Acknowledge a task. Normally the row is deleted; when a second enqueue
    /// arrived while it was running (`rerun = 1`, see `enqueue_with_outcome`)
    /// the row goes back to `pending` once so the latest content gets indexed.
    /// Returns `true` when the task was re-queued that way.
    pub fn complete(&self, task_id: &str) -> Result<Option<FinishedTask>, rusqlite::Error> {
        let now = now_epoch();
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let row: Option<(i64, String, String)> = tx
            .query_row(
                "SELECT rerun, task_type, payload FROM task_queue WHERE id = ?1",
                params![task_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((rerun, task_type, payload)) = row else {
            tx.commit()?;
            return Ok(None);
        };
        let requeued = if rerun == 1 {
            tx.execute(
                "UPDATE task_queue SET status = 'pending', attempts = 0, claimed_by = NULL,
                        lease_expires_at = NULL, available_at = 0, last_error = NULL,
                        rerun = 0, pending_children = 0, updated_at = ?2
                 WHERE id = ?1",
                params![task_id, now],
            )?;
            true
        } else {
            tx.execute("DELETE FROM task_queue WHERE id = ?1", params![task_id])?;
            false
        };
        tx.execute(
            "DELETE FROM task_results WHERE parent_id = ?1",
            params![task_id],
        )?;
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
    /// are discarded).
    pub fn spawn_children(&self, parent_id: &str, children: &[Task]) -> Result<(), rusqlite::Error> {
        let now = now_epoch();
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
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
        Ok(())
    }

    /// Store a child task's report and re-activate the parent when it was
    /// the last outstanding child.
    pub fn complete_child(&self, child_id: &str, report: &StageReport) -> Result<(), rusqlite::Error> {
        let now = now_epoch();
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        Self::complete_child_in_tx(&tx, child_id, &report_json(report), now)?;
        tx.commit()?;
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
    /// out of attempts, or one failed without a retry).
    pub fn fail(
        &self,
        task_id: &str,
        failure: &StageFailure,
        requeue: bool,
    ) -> Result<Option<FailedTask>, rusqlite::Error> {
        let error_message = failure.error.as_str();
        let now = now_epoch();
        let mut conn = self.writer();
        // A child task that is out of retries must not be parked as 'failed'
        // (that would leave the parent waiting forever): record the error as
        // its result so the parent finalizes with a warning instead.
        let child: Option<(Option<String>, i64)> = conn
            .query_row(
                "SELECT parent_id, attempts FROM task_queue WHERE id = ?1",
                params![task_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        if let Some((Some(_), attempts)) = child {
            if !requeue || attempts >= DEFAULT_MAX_ATTEMPTS {
                let tx = crate::stores::db::begin_write(&mut conn)?;
                let result = report_json(&StageReport::Failed(failure.clone()));
                Self::complete_child_in_tx(&tx, task_id, &result, now)?;
                tx.commit()?;
                return Ok(None);
            }
        }
        let tx = crate::stores::db::begin_write(&mut conn)?;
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
    pub fn release(&self, task_id: &str, delay_seconds: u64) -> Result<(), rusqlite::Error> {
        let now = now_epoch();
        let conn = self.writer();
        conn.execute(
            "UPDATE task_queue SET status = 'pending', claimed_by = NULL,
                    lease_expires_at = NULL,
                    attempts = CASE WHEN attempts > 0 THEN attempts - 1 ELSE 0 END,
                    available_at = ?2 + ?3, updated_at = ?2
             WHERE id = ?1 AND status = 'running'",
            params![task_id, now, delay_seconds as i64],
        )?;
        Ok(())
    }

    /// Extend the lease on running tasks (call periodically for long jobs).
    pub fn heartbeat(
        &self,
        task_ids: &[String],
        worker: &str,
        lease_seconds: u64,
    ) -> Result<(), rusqlite::Error> {
        let now = now_epoch();
        let conn = self.writer();
        for task_id in task_ids {
            conn.execute(
                "UPDATE task_queue SET lease_expires_at = ?3, updated_at = ?4
                 WHERE id = ?1 AND claimed_by = ?2 AND status = 'running'",
                params![task_id, worker, now + lease_seconds as i64, now],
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

    /// Acquire (or renew) a concurrency slot in `group`. Returns the slot
    /// ordinal (0..limit) when granted, or None when the group is full.
    /// Consumers use the ordinal to pick an endpoint when several Ollama /
    /// AI-worker instances are configured.
    ///
    /// While a priority claim (see `set_group_priority`) is live for the
    /// group, NEW acquisitions are refused so interactive work (AI chat)
    /// gets the resource as soon as the current holder finishes; renewals by
    /// existing holders still succeed so in-flight work can complete.
    pub fn acquire_slot(
        &self,
        group: &str,
        holder: &str,
        limit: u64,
        lease_seconds: u64,
    ) -> Result<Option<u64>, rusqlite::Error> {
        let now = now_epoch();
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        tx.execute(
            "DELETE FROM queue_slots WHERE expires_at < ?1",
            params![now],
        )?;
        let existing: Option<i64> = tx
            .query_row(
                "SELECT slot_index FROM queue_slots WHERE group_name = ?1 AND holder = ?2",
                params![group, holder],
                |row| row.get(0),
            )
            .optional()?;
        let slot_index = if let Some(index) = existing {
            index
        } else {
            let priority_holds: i64 = tx.query_row(
                "SELECT COUNT(*) FROM queue_slots WHERE group_name = ?1",
                params![format!("priority:{group}")],
                |row| row.get(0),
            )?;
            if priority_holds > 0 {
                tx.commit()?;
                return Ok(None);
            }
            let mut used_indexes: Vec<i64> = Vec::new();
            {
                let mut statement = tx.prepare(
                    "SELECT slot_index FROM queue_slots WHERE group_name = ?1 ORDER BY slot_index",
                )?;
                let rows = statement.query_map(params![group], |row| row.get::<_, i64>(0))?;
                for row in rows {
                    used_indexes.push(row?);
                }
            }
            if used_indexes.len() as u64 >= limit {
                tx.commit()?;
                return Ok(None);
            }
            // Smallest free ordinal below the limit.
            let mut candidate: i64 = 0;
            for used in &used_indexes {
                if *used == candidate {
                    candidate += 1;
                }
            }
            candidate
        };
        tx.execute(
            "INSERT INTO queue_slots (group_name, holder, expires_at, slot_index)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(group_name, holder) DO UPDATE SET expires_at = excluded.expires_at",
            params![group, holder, now + lease_seconds as i64, slot_index],
        )?;
        tx.commit()?;
        Ok(Some(slot_index.max(0) as u64))
    }

    /// Number of live slot holders in `group` (used to report queue-wait
    /// status to the chat UI).
    pub fn group_slot_count(&self, group: &str) -> Result<i64, rusqlite::Error> {
        let now = now_epoch();
        let conn = self.writer();
        conn.execute(
            "DELETE FROM queue_slots WHERE expires_at < ?1",
            params![now],
        )?;
        conn.query_row(
            "SELECT COUNT(*) FROM queue_slots WHERE group_name = ?1",
            params![group],
            |row| row.get(0),
        )
    }

    /// Whether a new holder would get `group`'s slot now: no live holder,
    /// and no live interactive priority on it.
    pub fn slot_free(&self, group: &str) -> Result<bool, rusqlite::Error> {
        self.reader().query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM queue_slots
                                WHERE group_name IN (?1, 'priority:' || ?1) AND expires_at >= ?2)",
            params![group, now_epoch()],
            |row| row.get(0),
        )
    }

    pub fn release_slot(&self, group: &str, holder: &str) -> Result<(), rusqlite::Error> {
        let conn = self.writer();
        conn.execute(
            "DELETE FROM queue_slots WHERE group_name = ?1 AND holder = ?2",
            params![group, holder],
        )?;
        Ok(())
    }

    /// Raise (or refresh) a priority claim on `group`: as long as any claim
    /// is live, new slot acquisitions for the group are refused. Used by AI
    /// chat so interactive turns preempt batch indexing at the next item
    /// boundary.
    pub fn set_group_priority(
        &self,
        group: &str,
        holder: &str,
        lease_seconds: u64,
    ) -> Result<(), rusqlite::Error> {
        let now = now_epoch();
        let conn = self.writer();
        conn.execute(
            "INSERT INTO queue_slots (group_name, holder, expires_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(group_name, holder) DO UPDATE SET expires_at = excluded.expires_at",
            params![
                format!("priority:{group}"),
                holder,
                now + lease_seconds as i64
            ],
        )?;
        Ok(())
    }

    /// End a priority claim, optionally keeping it alive for `linger_seconds`
    /// so back-to-back interactive turns are not interleaved with batch work.
    pub fn clear_group_priority(
        &self,
        group: &str,
        holder: &str,
        linger_seconds: u64,
    ) -> Result<(), rusqlite::Error> {
        let now = now_epoch();
        let conn = self.writer();
        if linger_seconds == 0 {
            conn.execute(
                "DELETE FROM queue_slots WHERE group_name = ?1 AND holder = ?2",
                params![format!("priority:{group}"), holder],
            )?;
        } else {
            conn.execute(
                "UPDATE queue_slots SET expires_at = MIN(expires_at, ?3)
                 WHERE group_name = ?1 AND holder = ?2",
                params![
                    format!("priority:{group}"),
                    holder,
                    now + linger_seconds as i64
                ],
            )?;
        }
        Ok(())
    }

    /// Whether any live priority claim exists for `group`.
    pub fn group_priority_active(&self, group: &str) -> Result<bool, rusqlite::Error> {
        let now = now_epoch();
        let conn = self.writer();
        conn.execute(
            "DELETE FROM queue_slots WHERE expires_at < ?1",
            params![now],
        )?;
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM queue_slots WHERE group_name = ?1",
            params![format!("priority:{group}")],
            |row| row.get(0),
        )?;
        Ok(count > 0)
    }

    /// Aggregated queue snapshot for the dashboard queue monitor.
    /// Read-only, on the reader pool: the dashboard asks every 2 seconds,
    /// and on the writer this full-table scan held up every other write —
    /// FUSE's included — while it ran (PA-84).
    pub fn queue_status(&self) -> Result<serde_json::Value, rusqlite::Error> {
        use serde_json::json;
        let now = now_epoch();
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
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, i64>(6)?,
                ))
            })?;
            for row in rows {
                let (queue, pending, deferred, running, failed, oldest, waiting) = row?;
                queues.push(json!({
                    "queue": queue,
                    "pending": pending,
                    "deferred": deferred,
                    "running": running,
                    "failed": failed,
                    "waiting": waiting,
                    "oldest_pending_seconds": oldest.map(|created| (now - created).max(0)),
                }));
            }
        }

        let parse_payload = |payload: String| {
            serde_json::from_str::<serde_json::Value>(&payload)
                .ok()
                .and_then(|task| task.get("payload").cloned())
                .unwrap_or(serde_json::Value::Null)
        };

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
                running.push(json!({
                    "id": id,
                    "queue": queue,
                    "task_type": task_type,
                    "payload": parse_payload(payload),
                    "claimed_by": claimed_by,
                    "attempts": attempts,
                    "running_seconds": claimed_at.map(|at| (now - at).max(0)),
                    "lease_remaining_seconds": lease.map(|at| at - now),
                }));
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
                next_pending.push(json!({
                    "id": id,
                    "queue": queue,
                    "task_type": task_type,
                    "payload": parse_payload(payload),
                }));
            }
        }

        let mut failed = Vec::new();
        {
            let mut statement = conn.prepare(
                "SELECT id, queue, task_type, payload, attempts, last_error, updated_at
                 FROM task_queue WHERE status = 'failed'
                 ORDER BY updated_at DESC LIMIT 10",
            )?;
            let rows = statement.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, i64>(6)?,
                ))
            })?;
            for row in rows {
                let (id, queue, task_type, payload, attempts, last_error, updated_at) = row?;
                failed.push(json!({
                    "id": id,
                    "queue": queue,
                    "task_type": task_type,
                    "payload": parse_payload(payload),
                    "attempts": attempts,
                    "last_error": last_error,
                    "age_seconds": (now - updated_at).max(0),
                }));
            }
        }

        // Expired slots are left for the writers that already clear them
        // (acquire / heartbeat); here they are only skipped.
        let mut slots = Vec::new();
        let mut yielded_holders: Vec<String> = Vec::new();
        let mut chat_priority_active = false;
        {
            let mut statement = conn.prepare(
                "SELECT group_name, holder, slot_index, expires_at FROM queue_slots
                 WHERE expires_at >= ?1
                 ORDER BY group_name, slot_index",
            )?;
            let rows = statement.query_map(params![now], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })?;
            let mut raw = Vec::new();
            for row in rows {
                let (group, holder, slot_index, expires_at) = row?;
                if let Some(rest) = group.strip_prefix("priority:") {
                    if rest == "gpu" {
                        chat_priority_active = true;
                    }
                } else if group.strip_prefix("yield:").is_some() {
                    yielded_holders.push(holder);
                } else {
                    raw.push((group, holder, slot_index, expires_at));
                }
            }
            for (group, holder, slot_index, expires_at) in raw {
                let yielded = yielded_holders.iter().any(|value| value == &holder);
                slots.push(json!({
                    "group": group,
                    "holder": holder,
                    "slot": slot_index,
                    "yielded": yielded,
                    "expires_in_seconds": expires_at - now,
                }));
            }
        }

        Ok(json!({
            "queues": queues,
            "running": running,
            "next_pending": next_pending,
            "failed": failed,
            "slots": slots,
            "chat_priority_active": chat_priority_active,
        }))
    }

    /// Startup recovery for a restarted worker: return its still-"running"
    /// tasks to the queue and drop any slots/markers it held, instead of
    /// waiting for the leases to expire.
    ///
    /// A task that has already been claimed `DEFAULT_MAX_ATTEMPTS` times is
    /// parked instead: the worker died with it in hand that many times, and
    /// handing it back is how one crashing input stopped the queue for
    /// good (security-review-2026-10-06.md SR-35). Returns the top-level
    /// tasks parked as `failed`, so their failure is recorded the way a
    /// failed ack's is.
    pub fn reset_worker(&self, worker: &str) -> Result<Vec<FailedTask>, rusqlite::Error> {
        let now = now_epoch();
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
        tx.execute("DELETE FROM queue_slots WHERE holder = ?1", params![worker])?;
        tx.commit()?;
        Ok(parked)
    }

    fn prune_failed(&self) -> Result<(), rusqlite::Error> {
        let cutoff = now_epoch() - FAILED_TASK_TTL_SECONDS;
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
    use crate::stores::task_kind::{FailureCause, Stage, TaskKind};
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
        }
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
                .fail("fine", &StageFailure::processing("boom"), false)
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
            let _ = tx.send(reading.queue_status().map(|status| status["queues"].clone()));
        });
        let queues = rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("queue_status waited for the writer")
            .unwrap();
        drop(writer);
        assert_eq!(queues[0]["pending"], 1);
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
        assert!(store.complete(&running.id).unwrap().unwrap().requeued);
        assert!(store.is_active("rag_index:f2").unwrap());
        let again = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        assert_eq!(again.id, "rag_index:f2");
        // Second ack deletes for good.
        assert!(!store.complete(&again.id).unwrap().unwrap().requeued);
        assert!(!store.is_active("rag_index:f2").unwrap());
        assert!(store.peek("rag_index:f2").unwrap().is_none());
    }

    #[test]
    fn enqueue_same_id_after_failure_revives_the_row() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        let task = make_task("rag_index:f3", TaskKind::RagIndex);
        let queues = ["tasks:rag_index".to_string()];
        store.enqueue(&task).unwrap();
        let running = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        store.fail(&running.id, &StageFailure::processing("boom"), false).unwrap();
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

        store.complete("a").unwrap();
        store.complete("b").unwrap();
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
                &parent.id,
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
        store.fail(&task.id, &StageFailure::processing("boom"), false).unwrap();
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
        store.release(&task.id, 0).unwrap();
        let again = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        assert_eq!(again.id, "p");
    }

    #[test]
    fn slots_enforce_group_limit_across_holders() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        assert_eq!(
            store.acquire_slot("gpu", "worker-a", 1, 60).unwrap(),
            Some(0)
        );
        // Renewal by the same holder always succeeds and keeps its ordinal.
        assert_eq!(
            store.acquire_slot("gpu", "worker-a", 1, 60).unwrap(),
            Some(0)
        );
        // A second holder is refused while the limit is 1...
        assert_eq!(store.acquire_slot("gpu", "worker-b", 1, 60).unwrap(), None);
        // ...but gets the next free ordinal when the limit allows it.
        assert_eq!(
            store.acquire_slot("gpu", "worker-b", 2, 60).unwrap(),
            Some(1)
        );
        store.release_slot("gpu", "worker-a").unwrap();
        // Freed ordinal 0 is reused by the next holder.
        assert_eq!(
            store.acquire_slot("gpu", "worker-c", 2, 60).unwrap(),
            Some(0)
        );
        store.release_slot("gpu", "worker-b").unwrap();
        store.release_slot("gpu", "worker-c").unwrap();
        assert_eq!(
            store.acquire_slot("gpu", "worker-d", 1, 60).unwrap(),
            Some(0)
        );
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
        store.spawn_children(&parent.id, &children).unwrap();

        // Parent is waiting: not claimable, but still listed as active.
        assert!(store.claim(&queues, "w1", 60).unwrap().into_task().is_none());
        assert_eq!(store.list_active().unwrap().len(), 3);

        let ollama_queues = vec!["tasks:caption".to_string()];
        let child = store.claim(&ollama_queues, "w1", 60).unwrap().into_task().unwrap();
        store
            .complete_child(&child.id, &done(json!({"caption_text": "a cat"})))
            .unwrap();
        // One child left: parent still waiting.
        assert!(store.claim(&queues, "w1", 60).unwrap().into_task().is_none());

        let yomitoku_queues = vec!["tasks:ocr".to_string()];
        let child = store.claim(&yomitoku_queues, "w1", 60).unwrap().into_task().unwrap();
        store
            .complete_child(&child.id, &done(json!({"text": "ocr"})))
            .unwrap();

        // All children done: parent is claimable again with its results.
        let reactivated = store.claim(&queues, "w2", 60).unwrap().into_task().unwrap();
        assert_eq!(reactivated.id, "parent");
        let results = store.child_results(&reactivated.id).unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].stage, Stage::Caption);

        // Completing the parent cleans up its results.
        store.complete(&reactivated.id).unwrap();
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
            .spawn_children(&parent.id, &[make_task("rag:a-ollama", TaskKind::Stage(Stage::Caption))])
            .unwrap();
        store.complete_child("rag:a-ollama", &done(json!({"caption_text": "old"}))).unwrap();
        let again = store.claim(&parents, "w", 60).unwrap().into_task().unwrap();
        assert_eq!(store.child_results(&again.id).unwrap().len(), 1);

        store.fail(&again.id, &StageFailure::processing("embedding server down"), false).unwrap();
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
            .spawn_children(&parent.id, &[make_task("photo:a-clip", TaskKind::Stage(Stage::Clip))])
            .unwrap();
        store.complete_child("photo:a-clip", &done(json!({"image_embedding": [1.0]}))).unwrap();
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
                    &claimed.id,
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
                &parent.id,
                &[make_task("p2-transcription", TaskKind::Stage(Stage::Transcription))],
            )
            .unwrap();

        let whisper_queues = vec!["tasks:transcription".to_string()];
        let child = store.claim(&whisper_queues, "w1", 60).unwrap().into_task().unwrap();
        // Non-retryable failure: the parent must still reactivate, with the
        // error recorded as the child's result.
        store.fail(&child.id, &StageFailure::processing("model exploded"), false).unwrap();

        let reactivated = store.claim(&queues, "w1", 60).unwrap().into_task().unwrap();
        assert_eq!(reactivated.id, "p2");
        let results = store.child_results("p2").unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!((results[0].stage, failure(&results[0])), (Stage::Transcription, &StageFailure::processing("model exploded")));
    }

    #[test]
    fn priority_claim_blocks_new_slots_but_not_renewals() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        // Batch worker already holds the gpu slot.
        assert!(store
            .acquire_slot("gpu", "batch-worker", 1, 60)
            .unwrap()
            .is_some());

        // Chat raises priority: the batch worker may renew (in-flight work
        // finishes) but nobody new may take a slot.
        store.set_group_priority("gpu", "chat-1", 30).unwrap();
        assert!(store
            .acquire_slot("gpu", "batch-worker", 1, 60)
            .unwrap()
            .is_some());
        store.release_slot("gpu", "batch-worker").unwrap();
        assert!(store
            .acquire_slot("gpu", "batch-worker", 1, 60)
            .unwrap()
            .is_none());
        assert!(store.group_priority_active("gpu").unwrap());

        // Clearing with no linger frees the group immediately.
        store.clear_group_priority("gpu", "chat-1", 0).unwrap();
        assert!(!store.group_priority_active("gpu").unwrap());
        assert!(store
            .acquire_slot("gpu", "batch-worker", 1, 60)
            .unwrap()
            .is_some());
    }

    #[test]
    fn priority_linger_expires() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store.set_group_priority("gpu", "chat-1", 60).unwrap();
        store.clear_group_priority("gpu", "chat-1", 0).unwrap();
        assert!(!store.group_priority_active("gpu").unwrap());

        // A linger keeps the claim alive briefly for back-to-back turns.
        store.set_group_priority("gpu", "chat-2", 60).unwrap();
        store.clear_group_priority("gpu", "chat-2", 1).unwrap();
        assert!(store.group_priority_active("gpu").unwrap());
        std::thread::sleep(std::time::Duration::from_millis(2100));
        assert!(!store.group_priority_active("gpu").unwrap());
    }

    #[test]
    fn expired_slots_are_collected() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        assert!(store
            .acquire_slot("gpu", "worker-a", 1, 0)
            .unwrap()
            .is_some());
        std::thread::sleep(std::time::Duration::from_millis(1100));
        assert!(store
            .acquire_slot("gpu", "worker-b", 1, 60)
            .unwrap()
            .is_some());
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
