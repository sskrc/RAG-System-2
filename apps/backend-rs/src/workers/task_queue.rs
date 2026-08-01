use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use std::sync::OnceLock;

use crate::stores::task_queue_store::TaskQueueStore;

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

/// Default queue → concurrency-group assignment. Queues in the same group
/// share the group's slot limit; unlisted queues run unrestricted.
pub const DEFAULT_QUEUE_GROUPS: &str = "ollama=gpu,yomitoku=gpu,whisper=gpu,face=gpu,clip=gpu";
pub const GPU_GROUP: &str = "gpu";

/// Parse "queue=group,queue=group" (queue names given without the "tasks:"
/// prefix). Empty group means unrestricted.
pub fn parse_queue_groups(spec: &str) -> HashMap<String, String> {
    let mut groups = HashMap::new();
    for entry in spec.split(',') {
        let entry = entry.trim();
        if entry.is_empty() {
            continue;
        }
        let Some((queue, group)) = entry.split_once('=') else {
            continue;
        };
        let queue = queue.trim().trim_start_matches("tasks:").to_string();
        let group = group.trim().to_string();
        if !queue.is_empty() && !group.is_empty() {
            groups.insert(queue, group);
        }
    }
    groups
}

/// Number of GPUs visible to this host (for the automatic gpu-group limit).
/// Detected once via nvidia-smi so no CUDA context is created; hosts without
/// NVIDIA GPUs (or with the AI stack on another machine) count as 1 so the
/// gpu group still serializes.
pub fn detect_gpu_count() -> u64 {
    static GPU_COUNT: OnceLock<u64> = OnceLock::new();
    *GPU_COUNT.get_or_init(|| {
        std::process::Command::new("nvidia-smi")
            .arg("--list-gpus")
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| {
                String::from_utf8_lossy(&output.stdout)
                    .lines()
                    .filter(|line| !line.trim().is_empty())
                    .count() as u64
            })
            .filter(|count| *count > 0)
            .unwrap_or(1)
    })
}

/// Effective slot limit for a group. `configured` = 0 means "auto":
/// the number of GPUs for the gpu group, otherwise 1.
pub fn group_slot_limit(group: &str, configured: u64) -> u64 {
    if configured > 0 {
        return configured;
    }
    if group == GPU_GROUP {
        detect_gpu_count().max(1)
    } else {
        1
    }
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

    pub fn enqueue_sync(&self, task: &Task) -> Result<(), rusqlite::Error> {
        self.store
            .enqueue(&queue_name_for_type(&task.task_type), task)
    }

    pub fn claim(
        &self,
        queues: &[String],
        worker: &str,
        lease_seconds: u64,
    ) -> Result<Option<Task>, rusqlite::Error> {
        self.store.claim(queues, worker, lease_seconds)
    }

    pub fn complete(&self, task_id: &str) -> Result<(), rusqlite::Error> {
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

    pub fn child_results(
        &self,
        parent_id: &str,
    ) -> Result<Vec<(String, String)>, rusqlite::Error> {
        self.store.child_results(parent_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_queue_groups_handles_prefixes_and_blanks() {
        let groups = parse_queue_groups("rag_index=gpu, tasks:photo_index=gpu ,bad,x=,=y");
        assert_eq!(groups.get("rag_index").map(String::as_str), Some("gpu"));
        assert_eq!(groups.get("photo_index").map(String::as_str), Some("gpu"));
        assert_eq!(groups.len(), 2);
    }

    #[test]
    fn group_slot_limit_prefers_configured_value() {
        assert_eq!(group_slot_limit("gpu", 3), 3);
        assert_eq!(group_slot_limit("other", 2), 2);
        assert_eq!(group_slot_limit("other", 0), 1);
        assert!(group_slot_limit("gpu", 0) >= 1);
    }
}
