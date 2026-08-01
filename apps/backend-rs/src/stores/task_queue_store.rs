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
        // Idempotent migration for tables created before slot_index existed.
        let _ = conn.execute(
            "ALTER TABLE queue_slots ADD COLUMN slot_index INTEGER NOT NULL DEFAULT 0",
            [],
        );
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
        let payload = serde_json::to_string(task).map_err(|error| {
            rusqlite::Error::ToSqlConversionFailure(Box::new(error))
        })?;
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
                claimed_by = NULL,
                lease_expires_at = NULL,
                available_at = 0,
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
                            attempts = attempts + 1, lease_expires_at = ?3, updated_at = ?4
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
        Ok(())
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
        let conn = self.conn.lock().unwrap();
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
            "SELECT payload FROM task_queue WHERE status IN ('pending', 'running')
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
            params![format!("priority:{group}"), holder, now + lease_seconds as i64],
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

        let queues = vec!["tasks:rag_delete".to_string(), "tasks:rag_index".to_string()];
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
        assert_eq!(store.acquire_slot("gpu", "worker-a", 1, 60).unwrap(), Some(0));
        // Renewal by the same holder always succeeds and keeps its ordinal.
        assert_eq!(store.acquire_slot("gpu", "worker-a", 1, 60).unwrap(), Some(0));
        // A second holder is refused while the limit is 1...
        assert_eq!(store.acquire_slot("gpu", "worker-b", 1, 60).unwrap(), None);
        // ...but gets the next free ordinal when the limit allows it.
        assert_eq!(store.acquire_slot("gpu", "worker-b", 2, 60).unwrap(), Some(1));
        store.release_slot("gpu", "worker-a").unwrap();
        // Freed ordinal 0 is reused by the next holder.
        assert_eq!(store.acquire_slot("gpu", "worker-c", 2, 60).unwrap(), Some(0));
        store.release_slot("gpu", "worker-b").unwrap();
        store.release_slot("gpu", "worker-c").unwrap();
        assert_eq!(store.acquire_slot("gpu", "worker-d", 1, 60).unwrap(), Some(0));
    }

    #[test]
    fn priority_claim_blocks_new_slots_but_not_renewals() {
        let store = TaskQueueStore::new_in_memory().unwrap();
        // Batch worker already holds the gpu slot.
        assert!(store.acquire_slot("gpu", "batch-worker", 1, 60).unwrap().is_some());

        // Chat raises priority: the batch worker may renew (in-flight work
        // finishes) but nobody new may take a slot.
        store.set_group_priority("gpu", "chat-1", 30).unwrap();
        assert!(store.acquire_slot("gpu", "batch-worker", 1, 60).unwrap().is_some());
        store.release_slot("gpu", "batch-worker").unwrap();
        assert!(store.acquire_slot("gpu", "batch-worker", 1, 60).unwrap().is_none());
        assert!(store.group_priority_active("gpu").unwrap());

        // Clearing with no linger frees the group immediately.
        store.clear_group_priority("gpu", "chat-1", 0).unwrap();
        assert!(!store.group_priority_active("gpu").unwrap());
        assert!(store.acquire_slot("gpu", "batch-worker", 1, 60).unwrap().is_some());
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
        assert!(store.acquire_slot("gpu", "worker-a", 1, 0).unwrap().is_some());
        std::thread::sleep(std::time::Duration::from_millis(1100));
        assert!(store.acquire_slot("gpu", "worker-b", 1, 60).unwrap().is_some());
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
