//! What the end of a `rag_index` / `rag_delete` task says about its file, in
//! `rag_index_state` (the table the reconcile pass reads).
//!
//! An ack carries what the worker saw (the fingerprint it read, whether a
//! stage failed); a failure may come from the queue itself. Both are recorded
//! here, so the rules live in one place whichever way the task ended (AR-47).

use std::sync::Arc;

use crate::common::metadata::MetadataStore;
use crate::stores::task_queue_store::FailedTask;
use crate::workers::task_queue::TaskOutcomes;

/// What an index ack records: `skipped` (AI processing was off and nothing
/// was indexed) records nothing, so the file is found again once it is on
/// (PA-36); `partial` (a stage failed) is recorded as such and retried later
/// (PA-95); anything else is `ok`.
pub fn record_index_ack(
    metadata: &dyn MetadataStore,
    uuid: &str,
    status: Option<&str>,
    indexed: Option<(u64, i64)>,
) {
    match status {
        Some("skipped") => {}
        Some("partial") => record(metadata, uuid, "partial", indexed),
        _ => record(metadata, uuid, "ok", indexed),
    }
}

/// Stamp the file's size and mtime against `status`, so the reconcile
/// worker can tell "indexed, and still current" from "indexed, then written
/// again". `indexed` is the fingerprint the worker read; without one, the
/// file's current one is used.
pub fn record(metadata: &dyn MetadataStore, uuid: &str, status: &str, indexed: Option<(u64, i64)>) {
    let (size, mtime_ns) = match indexed {
        Some(fingerprint) => fingerprint,
        None => {
            let Ok(Some(inode)) = metadata.get_inode_by_uuid(uuid) else {
                return;
            };
            let mtime_ns = inode
                .mtime
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos() as i64;
            (inode.size, mtime_ns)
        }
    };
    if let Err(error) = metadata.record_rag_index_state(uuid, status, size, mtime_ns) {
        tracing::error!(uuid, %error, "failed to record the RAG index state");
    }
}

/// The file a queued task (serialized [`crate::workers::task_queue::Task`])
/// is about, from its payload's `uuid`.
pub fn task_file_uuid(task_json: &str) -> Option<String> {
    let task: serde_json::Value = serde_json::from_str(task_json).ok()?;
    task.get("payload")?
        .get("uuid")?
        .as_str()
        .filter(|uuid| !uuid.is_empty())
        .map(str::to_string)
}

/// The queue's outcomes for the kinds that keep a per-file state.
pub struct RagIndexOutcomes {
    metadata: Arc<dyn MetadataStore>,
}

impl RagIndexOutcomes {
    pub fn new(metadata: Arc<dyn MetadataStore>) -> Self {
        Self { metadata }
    }
}

impl TaskOutcomes for RagIndexOutcomes {
    /// A parked `rag_index` task is recorded against its content as failed,
    /// so the reconcile pass does not queue the same doomed file every cycle
    /// (SR-35); it becomes eligible again only when the file is written.
    fn failed(&self, task: &FailedTask) {
        if task.kind != Some(crate::workers::task_kind::TaskKind::RagIndex) {
            return;
        }
        if let Some(uuid) = task_file_uuid(&task.payload) {
            record(self.metadata.as_ref(), &uuid, "failed", None);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// AR-47: a parked `rag_index` task, however it was parked, is recorded
    /// as failed against its file; other kinds record nothing.
    #[test]
    fn a_parked_index_task_is_recorded_as_failed() {
        let state = crate::api::test_support::test_state();
        let mut inode = crate::api::test_support::make_inode(
            10,
            crate::common::metadata::ROOT_INODE,
            "f",
            crate::common::inode::FileKind::File,
            1000,
        );
        inode.file_uuid = Some("blob-f".to_string());
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        let outcomes = RagIndexOutcomes::new(state.metadata.clone());
        let parked = |task_type: &str| FailedTask {
            id: format!("{task_type}:blob-f"),
            kind: crate::workers::task_kind::TaskKind::parse(task_type),
            payload: serde_json::json!({
                "id": format!("{task_type}:blob-f"),
                "task_type": task_type,
                "payload": {"uuid": "blob-f"},
            })
            .to_string(),
        };
        outcomes.failed(&parked("photo_index"));
        assert!(state.metadata.get_rag_index_state("blob-f").unwrap().is_none());
        outcomes.failed(&parked("rag_index"));
        let recorded = state.metadata.get_rag_index_state("blob-f").unwrap();
        assert_eq!(recorded.map(|row| row.status).as_deref(), Some("failed"));
    }
}
