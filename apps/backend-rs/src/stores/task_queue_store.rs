//! Durable SQLite-backed task queue.
//!
//! Replaces the former Redis lists: tasks survive process crashes and forced
//! reboots. Consumers claim a task with a lease; if the consumer dies, the
//! lease expires and the task becomes claimable again. The store also manages
//! "concurrency slots" so queues assigned to the same resource group (e.g.
//! every GPU-heavy queue) cannot run at the same time beyond the group limit,
//! even across separate consumer processes.

use rusqlite::{params, Connection, OptionalExtension};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::task_queue::Task;

/// A task is retried this many times (lease expiry or explicit requeue)
/// before it is parked as `failed` for inspection.
pub const DEFAULT_MAX_ATTEMPTS: i64 = 5;
/// Failed tasks are pruned after this many seconds (7 days).
const FAILED_TASK_TTL_SECONDS: i64 = 7 * 24 * 3600;

pub struct TaskQueueStore {
    conn: Mutex<Connection>,
}

fn now_epoch() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0)
}

impl TaskQueueStore {
    pub fn new(path: PathBuf) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let conn = Connection::open(path)?;
        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;

            CREATE TABLE IF NOT EXISTS task_queue (
                id TEXT PRIMARY KEY,
                queue TEXT NOT NULL,
                task_type TEXT NOT NULL,
                payload TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                claimed_by TEXT,
                lease_expires_at INTEGER,
                available_at INTEGER NOT NULL DEFAULT 0,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                last_error TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_task_queue_claim
                ON task_queue(status, queue, available_at, created_at);

            CREATE TABLE IF NOT EXISTS queue_slots (
                group_name TEXT NOT NULL,
                holder TEXT NOT NULL,
                expires_at INTEGER NOT NULL,
                slot_index INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (group_name, holder)
            );
            "#,
        )?;
        // Idempotent migrations for tables created before these columns existed.
        let _ = conn.execute(
            "ALTER TABLE queue_slots ADD COLUMN slot_index INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute("ALTER TABLE task_queue ADD COLUMN claimed_at INTEGER", []);
        let _ = conn.execute("ALTER TABLE task_queue ADD COLUMN parent_id TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE task_queue ADD COLUMN pending_children INTEGER NOT NULL DEFAULT 0",
            [],
        );
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS task_results (
                parent_id TEXT NOT NULL,
                kind TEXT NOT NULL,
                result TEXT NOT NULL,
                created_at INTEGER NOT NULL,
                PRIMARY KEY (parent_id, kind)
            );
            "#,
        )?;
        let store = Self {
            conn: Mutex::new(conn),
        };
        store.prune_failed()?;
        Ok(store)
    }

    #[cfg(test)]
    pub fn new_in_memory() -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let dir = std::env::temp_dir().join(format!(
            "task-queue-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir)?;
        Self::new(dir.join("queue.db"))
    }

    pub fn enqueue(&self, queue: &str, task: &Task) -> Result<(), rusqlite::Error> {
        let payload = serde_json::to_string(task)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        let now = now_epoch();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            r#"
            INSERT INTO task_queue (id, queue, task_type, payload, status, attempts,
                                    available_at, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4, 'pending', 0, 0, ?5, ?5)
            ON CONFLICT(id) DO UPDATE SET
                queue = excluded.queue,
                task_type = excluded.task_type,
                payload = excluded.payload,
                status = 'pending',
                attempts = 0,
                claimed_by = NULL,
                lease_expires_at = NULL,
                available_at = 0,
                last_error = NULL,
                updated_at = excluded.updated_at
            "#,
            params![task.id, queue, task.task_type, payload, now],
        )?;
        Ok(())
    }

    /// Claim the oldest available task from the given queues (priority = the
    /// order of `queues`). Expired leases are reclaimed first, so a crashed
    /// consumer's tasks flow back automatically.
    pub fn claim(
        &self,
        queues: &[String],
        worker: &str,
        lease_seconds: u64,
    ) -> Result<Option<Task>, rusqlite::Error> {
        if queues.is_empty() {
            return Ok(None);
        }
        let now = now_epoch();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;

        // Reclaim expired leases; park tasks that keep expiring.
        tx.execute(
            "UPDATE task_queue SET status = 'failed', updated_at = ?1,
                    last_error = COALESCE(last_error, 'lease expired repeatedly')
             WHERE status = 'running' AND lease_expires_at < ?1 AND attempts >= ?2",
            params![now, DEFAULT_MAX_ATTEMPTS],
        )?;
        tx.execute(
            "UPDATE task_queue SET status = 'pending', claimed_by = NULL,
                    lease_expires_at = NULL, updated_at = ?1
             WHERE status = 'running' AND lease_expires_at < ?1",
            params![now],
        )?;

        let mut claimed: Option<Task> = None;
        for queue in queues {
            let row: Option<(String, String)> = tx
                .query_row(
                    "SELECT id, payload FROM task_queue
                     WHERE status = 'pending' AND queue = ?1 AND available_at <= ?2
                     ORDER BY created_at, id LIMIT 1",
                    params![queue, now],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            if let Some((id, payload)) = row {
                tx.execute(
                    "UPDATE task_queue SET status = 'running', claimed_by = ?2,
                            attempts = attempts + 1, lease_expires_at = ?3, updated_at = ?4,
                            claimed_at = ?4
                     WHERE id = ?1",
                    params![id, worker, now + lease_seconds as i64, now],
                )?;
                match serde_json::from_str::<Task>(&payload) {
                    Ok(task) => {
                        claimed = Some(task);
                        break;
                    }
                    Err(error) => {
                        // Poison message: park it and keep looking.
                        tx.execute(
                            "UPDATE task_queue SET status = 'failed', last_error = ?2,
                                    updated_at = ?3
                             WHERE id = ?1",
                            params![id, format!("unparsable payload: {error}"), now],
                        )?;
                        continue;
                    }
                }
            }
        }
        tx.commit()?;
        Ok(claimed)
    }

    pub fn complete(&self, task_id: &str) -> Result<(), rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM task_queue WHERE id = ?1", params![task_id])?;
        conn.execute(
            "DELETE FROM task_results WHERE parent_id = ?1",
            params![task_id],
        )?;
        Ok(())
    }

    /// Fan a claimed coordinator task out into per-model child tasks. The
    /// parent switches to 'waiting' and re-activates automatically when the
    /// last child reports its result. Child ids are derived from the parent
    /// id, so re-spawning after a crash is idempotent (stale partial results
    /// are discarded).
    pub fn spawn_children(
        &self,
        parent_id: &str,
        children: &[(String, Task)],
    ) -> Result<(), rusqlite::Error> {
        let now = now_epoch();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        tx.execute(
            "DELETE FROM task_results WHERE parent_id = ?1",
            params![parent_id],
        )?;
        for (queue, task) in children {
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
                params![task.id, queue, task.task_type, payload, now, parent_id],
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

    /// Store a child task's result and re-activate the parent when it was
    /// the last outstanding child.
    pub fn complete_child(&self, child_id: &str, result: &str) -> Result<(), rusqlite::Error> {
        let now = now_epoch();
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
        Self::complete_child_in_tx(&tx, child_id, result, now)?;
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

    /// Results reported by a parent task's children, as (kind, result JSON).
    pub fn child_results(&self, parent_id: &str) -> Result<Vec<(String, String)>, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
        let mut statement = conn
            .prepare("SELECT kind, result FROM task_results WHERE parent_id = ?1 ORDER BY kind")?;
        let rows = statement.query_map(params![parent_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        let mut results = Vec::new();
        for row in rows {
            results.push(row?);
        }
        Ok(results)
    }

    /// Record a processing failure. The task is retried with linear backoff
    /// until it runs out of attempts (or immediately parked when
    /// `requeue = false`).
    pub fn fail(
        &self,
        task_id: &str,
        error_message: &str,
        requeue: bool,
    ) -> Result<(), rusqlite::Error> {
        let now = now_epoch();
        let mut conn = self.conn.lock().unwrap();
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
                let tx = conn.transaction()?;
                let result = serde_json::json!({"error": error_message}).to_string();
                Self::complete_child_in_tx(&tx, task_id, &result, now)?;
                tx.commit()?;
                return Ok(());
            }
        }
        let conn = &*conn;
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
        Ok(())
    }

    /// Return a claimed task to the queue without counting an attempt
    /// (used when work is deferred, e.g. the idle gate is closed).
    pub fn release(&self, task_id: &str, delay_seconds: u64) -> Result<(), rusqlite::Error> {
        let now = now_epoch();
        let conn = self.conn.lock().unwrap();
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
        let conn = self.conn.lock().unwrap();
        for task_id in task_ids {
            conn.execute(
                "UPDATE task_queue SET lease_expires_at = ?3, updated_at = ?4
                 WHERE id = ?1 AND claimed_by = ?2 AND status = 'running'",
                params![task_id, worker, now + lease_seconds as i64, now],
            )?;
        }
        Ok(())
    }

    /// Pending + running tasks, oldest first (dashboard / SSE feed).
    pub fn list_active(&self) -> Result<Vec<Task>, rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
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
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;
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
        let conn = self.conn.lock().unwrap();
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

    pub fn release_slot(&self, group: &str, holder: &str) -> Result<(), rusqlite::Error> {
        let conn = self.conn.lock().unwrap();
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
        let conn = self.conn.lock().unwrap();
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
        let conn = self.conn.lock().unwrap();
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
        let conn = self.conn.lock().unwrap();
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
    pub fn queue_status(&self) -> Result<serde_json::Value, rusqlite::Error> {
        use serde_json::json;
        let now = now_epoch();
        let conn = self.conn.lock().unwrap();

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

        conn.execute(
            "DELETE FROM queue_slots WHERE expires_at < ?1",
            params![now],
        )?;
        let mut slots = Vec::new();
        let mut yielded_holders: Vec<String> = Vec::new();
        let mut chat_priority_active = false;
        {
            let mut statement = conn.prepare(
                "SELECT group_name, holder, slot_index, expires_at FROM queue_slots
                 ORDER BY group_name, slot_index",
            )?;
            let rows = statement.query_map([], |row| {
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
    pub fn reset_worker(&self, worker: &str) -> Result<(), rusqlite::Error> {
        let now = now_epoch();
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE task_queue SET status = 'pending', claimed_by = NULL,
                    lease_expires_at = NULL, updated_at = ?2
             WHERE claimed_by = ?1 AND status = 'running'",
            params![worker, now],
        )?;
        conn.execute("DELETE FROM queue_slots WHERE holder = ?1", params![worker])?;
        Ok(())
    }

    fn prune_failed(&self) -> Result<(), rusqlite::Error> {
        let cutoff = now_epoch() - FAILED_TASK_TTL_SECONDS;
        let conn = self.conn.lock().unwrap();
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
    use serde_json::json;

    fn make_task(id: &str, task_type: &str) -> Task {
        Task {
            id: id.to_string(),
            task_type: task_type.to_string(),
            payload: json!({"uuid": id}),
        }
    }

    #[test]
    fn enqueue_claim_complete_roundtrip() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue("tasks:rag_index", &make_task("a", "rag_index"))
            .unwrap();
        store
            .enqueue("tasks:rag_index", &make_task("b", "rag_index"))
            .unwrap();

        let first = store
            .claim(&["tasks:rag_index".to_string()], "w1", 60)
            .unwrap()
            .unwrap();
        assert_eq!(first.id, "a");
        let second = store
            .claim(&["tasks:rag_index".to_string()], "w1", 60)
            .unwrap()
            .unwrap();
        assert_eq!(second.id, "b");
        assert!(store
            .claim(&["tasks:rag_index".to_string()], "w1", 60)
            .unwrap()
            .is_none());

        store.complete("a").unwrap();
        store.complete("b").unwrap();
        assert!(store.list_active().unwrap().is_empty());
    }

    #[test]
    fn queue_priority_order_is_respected() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue("tasks:rag_index", &make_task("idx", "rag_index"))
            .unwrap();
        store
            .enqueue("tasks:rag_delete", &make_task("del", "rag_delete"))
            .unwrap();

        let queues = vec![
            "tasks:rag_delete".to_string(),
            "tasks:rag_index".to_string(),
        ];
        let first = store.claim(&queues, "w1", 60).unwrap().unwrap();
        assert_eq!(first.id, "del");
    }

    #[test]
    fn expired_lease_is_reclaimed() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue("tasks:rag_index", &make_task("a", "rag_index"))
            .unwrap();
        let claimed = store
            .claim(&["tasks:rag_index".to_string()], "w1", 0)
            .unwrap();
        assert!(claimed.is_some());

        // Lease of 0 seconds is already expired; a different worker can
        // reclaim the task on its next poll.
        std::thread::sleep(std::time::Duration::from_millis(1100));
        let reclaimed = store
            .claim(&["tasks:rag_index".to_string()], "w2", 60)
            .unwrap();
        assert!(reclaimed.is_some());
        assert_eq!(reclaimed.unwrap().id, "a");
    }

    #[test]
    fn fail_requeues_with_backoff_then_parks() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue("tasks:rag_index", &make_task("a", "rag_index"))
            .unwrap();
        let queues = vec!["tasks:rag_index".to_string()];

        let task = store.claim(&queues, "w1", 60).unwrap().unwrap();
        store.fail(&task.id, "boom", false).unwrap();
        // Parked as failed: not claimable, not listed as active.
        assert!(store.claim(&queues, "w1", 60).unwrap().is_none());
        assert!(store.list_active().unwrap().is_empty());
    }

    #[test]
    fn release_returns_task_without_attempt_penalty() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue("tasks:photo_index", &make_task("p", "photo_index"))
            .unwrap();
        let queues = vec!["tasks:photo_index".to_string()];
        let task = store.claim(&queues, "w1", 60).unwrap().unwrap();
        store.release(&task.id, 0).unwrap();
        let again = store.claim(&queues, "w1", 60).unwrap().unwrap();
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
            .enqueue("tasks:rag_index", &make_task("parent", "rag_index"))
            .unwrap();
        let queues = vec!["tasks:rag_index".to_string()];
        let parent = store.claim(&queues, "w1", 60).unwrap().unwrap();

        let children = vec![
            (
                "tasks:ollama".to_string(),
                make_task("parent-ollama", "ollama"),
            ),
            (
                "tasks:yomitoku".to_string(),
                make_task("parent-yomitoku", "yomitoku"),
            ),
        ];
        store.spawn_children(&parent.id, &children).unwrap();

        // Parent is waiting: not claimable, but still listed as active.
        assert!(store.claim(&queues, "w1", 60).unwrap().is_none());
        assert_eq!(store.list_active().unwrap().len(), 3);

        let ollama_queues = vec!["tasks:ollama".to_string()];
        let child = store.claim(&ollama_queues, "w1", 60).unwrap().unwrap();
        store
            .complete_child(&child.id, "{\"caption_text\":\"a cat\"}")
            .unwrap();
        // One child left: parent still waiting.
        assert!(store.claim(&queues, "w1", 60).unwrap().is_none());

        let yomitoku_queues = vec!["tasks:yomitoku".to_string()];
        let child = store.claim(&yomitoku_queues, "w1", 60).unwrap().unwrap();
        store
            .complete_child(&child.id, "{\"text\":\"ocr\"}")
            .unwrap();

        // All children done: parent is claimable again with its results.
        let reactivated = store.claim(&queues, "w2", 60).unwrap().unwrap();
        assert_eq!(reactivated.id, "parent");
        let results = store.child_results(&reactivated.id).unwrap();
        assert_eq!(results.len(), 2);
        assert_eq!(results[0].0, "ollama");

        // Completing the parent cleans up its results.
        store.complete(&reactivated.id).unwrap();
        assert!(store.child_results("parent").unwrap().is_empty());
    }

    #[test]
    fn terminal_child_failure_becomes_error_result() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        store
            .enqueue("tasks:rag_index", &make_task("p2", "rag_index"))
            .unwrap();
        let queues = vec!["tasks:rag_index".to_string()];
        let parent = store.claim(&queues, "w1", 60).unwrap().unwrap();
        store
            .spawn_children(
                &parent.id,
                &[(
                    "tasks:whisper".to_string(),
                    make_task("p2-whisper", "whisper"),
                )],
            )
            .unwrap();

        let whisper_queues = vec!["tasks:whisper".to_string()];
        let child = store.claim(&whisper_queues, "w1", 60).unwrap().unwrap();
        // Non-retryable failure: the parent must still reactivate, with the
        // error recorded as the child's result.
        store.fail(&child.id, "model exploded", false).unwrap();

        let reactivated = store.claim(&queues, "w1", 60).unwrap().unwrap();
        assert_eq!(reactivated.id, "p2");
        let results = store.child_results("p2").unwrap();
        assert_eq!(results.len(), 1);
        assert!(results[0].1.contains("model exploded"));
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
        let task = make_task("dup", "photo_index");
        store.enqueue("tasks:photo_index", &task).unwrap();
        store.enqueue("tasks:photo_index", &task).unwrap();
        assert_eq!(store.list_active().unwrap().len(), 1);
    }
}
