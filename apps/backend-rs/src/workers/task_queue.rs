use serde::{Deserialize, Serialize};
use std::sync::Arc;

use crate::stores::task_queue_store::{EnqueueOutcome, TaskQueueStore};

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

/// Same for `photo_index` (face / CLIP): the boot scan and the event worker
/// both queue it, and every start used to add a fresh copy for every photo.
pub fn photo_index_task_id(file_uuid: &str) -> String {
    format!("photo_index:{file_uuid}")
}

/// Durable task queue facade shared by API handlers and in-process workers.
/// All state lives in SQLite (see `TaskQueueStore`), so tasks survive
/// crashes and forced reboots.
pub struct TaskQueue {
    store: Arc<TaskQueueStore>,
}

impl TaskQueue {
    pub fn new(store: Arc<TaskQueueStore>) -> Self {
        Self { store }
    }

    pub async fn enqueue(&self, task: &Task) -> Result<(), rusqlite::Error> {
        self.store
            .enqueue(&queue_name_for_type(&task.task_type), task)
    }

    /// See [`TaskQueueStore::enqueue_with_outcome`].
    pub fn enqueue_with_outcome(&self, task: &Task) -> Result<EnqueueOutcome, rusqlite::Error> {
        self.store
            .enqueue_with_outcome(&queue_name_for_type(&task.task_type), task)
    }

    /// See [`TaskQueueStore::is_active`].
    pub fn is_active(&self, task_id: &str) -> Result<bool, rusqlite::Error> {
        self.store.is_active(task_id)
    }

    pub fn enqueue_sync(&self, task: &Task) -> Result<(), rusqlite::Error> {
        self.store
            .enqueue(&queue_name_for_type(&task.task_type), task)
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
        self.store.claim(queues, worker, lease_seconds)
    }

    /// See [`TaskQueueStore::complete`]; `true` means the task was re-queued
    /// once because a newer enqueue arrived while it ran.
    pub fn complete(&self, task_id: &str) -> Result<bool, rusqlite::Error> {
        self.store.complete(task_id)
    }

    pub fn fail(
        &self,
        task_id: &str,
        error_message: &str,
        requeue: bool,
    ) -> Result<(), rusqlite::Error> {
        self.store.fail(task_id, error_message, requeue)
    }

    pub fn release(&self, task_id: &str, delay_seconds: u64) -> Result<(), rusqlite::Error> {
        self.store.release(task_id, delay_seconds)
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
        self.store.spawn_children(parent_id, children)
    }

    pub fn complete_child(&self, child_id: &str, result: &str) -> Result<(), rusqlite::Error> {
        self.store.complete_child(child_id, result)
    }

    pub fn reset_worker(&self, worker: &str) -> Result<(), rusqlite::Error> {
        self.store.reset_worker(worker)
    }

    pub fn child_results(&self, parent_id: &str) -> Result<Vec<(String, String)>, rusqlite::Error> {
        self.store.child_results(parent_id)
    }
}
