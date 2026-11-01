//! What the end of a `rag_index` / `rag_delete` task says about its file, in
//! `rag_index_state` (the table the reconcile pass reads).
//!
//! An ack carries what the worker saw (the fingerprint it read, whether a
//! stage failed); a failure may come from the queue itself. The queue hands
//! both here ([`TaskOutcomes`]), so the rules live in one place whichever
//! way the task ended (AR-47).

use std::sync::Arc;

use crate::common::ai_services::{Offered, ServiceKind};
use crate::common::settings::Settings;
use crate::services::task_queue::protocol::{Ack, AckStatus};
use crate::services::task_queue::TaskOutcomes;
use crate::stores::system_store::SystemStore;
use crate::stores::task_kind::{Stage, TaskKind};
use crate::stores::task_queue_store::{FailedTask, FinishedTask};

/// A model stage of the RAG index the admin's switches ask for, and whether
/// the AI-Router token may use a row to run it on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RagStage {
    pub stage: Stage,
    pub served: bool,
}

/// The RAG index's model stages the switches of `settings` ask for, from
/// the settings as saved (not `in_effect`): the index worker plans a file's
/// stages from it, and the reconcile pass asks it what to run again
/// (ai-feature-availability-2026-10-27.md). A stage asked for that the AI-Router
/// token may not use (`offered`) is not queued (its work would only wait for a
/// server nobody gave the app); it is recorded against the file
/// (`rag_index_state.unserved`) and run once the token may use it
/// (ai-router-2026-11-01.md C1). Captions run on the models assigned to them
/// (and need the router's `llm`), OCR on `ocr`, transcription on `whisper`.
pub fn rag_stages(settings: &Settings, offered: &Offered) -> Vec<RagStage> {
    // Which models caption is the router's to say (`services::assignments`); the
    // captions turned off is the one thing the settings say alone.
    let caption_rows = !captions_off(settings);
    [
        (Stage::Caption, settings.image_ai_processing_enabled, caption_rows && offered.has(ServiceKind::Llm)),
        (Stage::Ocr, settings.yomitoku_ocr_enabled, offered.has(ServiceKind::Ocr)),
        (Stage::Transcription, settings.whisper_transcription_enabled, offered.has(ServiceKind::Whisper)),
    ]
    .into_iter()
    .filter(|(_, asked, _)| *asked)
    .map(|(stage, _, served)| RagStage { stage, served })
    .collect()
}

/// Whether the settings turn the captions off: they assign them no model
/// (`ai_assignments.caption` is an empty list).
pub fn captions_off(settings: &Settings) -> bool {
    settings.ai_assignments.caption.as_ref().is_some_and(|ids| ids.is_empty())
}

/// The stages of [`rag_stages`] the token may use.
pub fn served_rag_stages(settings: &Settings, offered: &Offered) -> Vec<Stage> {
    rag_stages(settings, offered).into_iter().filter(|rag| rag.served).map(|rag| rag.stage).collect()
}

/// What an index ack records: `skipped` (AI processing was off and nothing
/// was indexed) records nothing, so the file is found again once it is on
/// (PA-36); `partial` (a stage failed) is recorded as such and retried later
/// (PA-95); `ok` as indexed.
pub fn record_index_ack(system: &SystemStore, uuid: &str, ack: Ack) {
    match ack.status {
        AckStatus::Skipped => {}
        AckStatus::Partial => record(system, uuid, "partial", ack.indexed_version, ack.frames, &ack.unserved),
        AckStatus::Ok => record(system, uuid, "ok", ack.indexed_version, ack.frames, &ack.unserved),
    }
}

/// Stamp the file's content version against `status`, so the reconcile
/// worker can tell "indexed, and still current" from "indexed, then written
/// again". `indexed` is the version the worker read; without one, the
/// file's current one is used. `frames` is where the moments of a video's
/// frame captions came from, as the run that read `indexed` made them;
/// `unserved` the stages it was asked for but had no row to run on.
pub fn record(
    system: &SystemStore,
    uuid: &str,
    status: &str,
    indexed: Option<u64>,
    frames: Option<crate::common::video_frames::FrameSource>,
    unserved: &[Stage],
) {
    let recorded = match indexed {
        Some(version) => system.record_rag_index_state(uuid, status, version, frames, unserved),
        None => system.record_rag_index_state_current(uuid, status),
    };
    if let Err(error) = recorded {
        tracing::error!(uuid, %error, "failed to record the RAG index state");
    }
}

/// The file a queued task (serialized [`crate::stores::task_kind::Task`])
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
    system: Arc<SystemStore>,
    ops: crate::fsops::ops_log::OpsLog,
}

impl RagIndexOutcomes {
    pub fn new(system: Arc<SystemStore>, ops: crate::fsops::ops_log::OpsLog) -> Self {
        Self { system, ops }
    }
}

impl TaskOutcomes for RagIndexOutcomes {
    /// An index ack is recorded against the content the worker read; a
    /// delete's ack clears the file's state.
    fn completed(&self, task: &FinishedTask, ack: Ack) {
        let Some(uuid) = task_file_uuid(&task.payload) else {
            return;
        };
        match task.kind {
            Some(TaskKind::RagIndex) => record_index_ack(self.system.as_ref(), &uuid, ack),
            Some(TaskKind::RagDelete) => {
                if let Err(error) = self.system.clear_rag_index_state(&uuid) {
                    tracing::error!(uuid, %error, "failed to clear the RAG index state");
                }
            }
            _ => {}
        }
    }

    /// A parked `rag_index` task is recorded against its content as failed,
    /// so the reconcile pass does not queue the same doomed file every cycle
    /// (SR-35); it becomes eligible again only when the file is written.
    /// A parked index task of either kind is a row of the app's log, of the
    /// file's owner's: the queue gave up on the file.
    fn failed(&self, task: &FailedTask) {
        let job = match task.kind {
            Some(TaskKind::RagIndex) => "index",
            Some(TaskKind::PhotoIndex) => "photo",
            _ => return,
        };
        let Some(uuid) = task_file_uuid(&task.payload) else {
            return;
        };
        if task.kind == Some(TaskKind::RagIndex) {
            record(self.system.as_ref(), &uuid, "failed", None, None, &[]);
        }
        let error = task.last_error.as_deref().unwrap_or("the task failed");
        self.ops.content_failure(job, Some(&uuid), "queue", &uuid, error);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// AR-47: a parked `rag_index` task, however it was parked, is recorded
    /// as failed against its file; other kinds record nothing. AR-52: a
    /// parked index task of either kind is a row of the owner's.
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
        inode.file_uuid = "blob-f".to_string();
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        let outcomes = RagIndexOutcomes::new(state.system.clone(), state.files.ops_log());
        let parked = |task_type: &str| FailedTask {
            id: format!("{task_type}:blob-f"),
            kind: crate::stores::task_kind::TaskKind::parse(task_type),
            payload: serde_json::json!({
                "id": format!("{task_type}:blob-f"),
                "task_type": task_type,
                "payload": {"uuid": "blob-f"},
            })
            .to_string(),
            last_error: Some("out of attempts".to_string()),
        };
        outcomes.failed(&parked("photo_index"));
        assert!(state.system.get_rag_index_state("blob-f").unwrap().is_none());
        outcomes.failed(&parked("rag_index"));
        let recorded = state.system.get_rag_index_state("blob-f").unwrap();
        assert_eq!(recorded.map(|row| row.status).as_deref(), Some("failed"));
        outcomes.failed(&parked("rag_delete"));
        // Both index kinds are rows of the file's owner's in the app's log.
        state.system.flush_audit();
        let rows = state.system.get_audit_logs(10, None, Some(1000)).unwrap();
        let mut sources: Vec<_> = rows.iter().map(|row| (row.source.as_str(), row.ino, row.detail.as_deref())).collect();
        sources.sort();
        assert_eq!(sources, [("index", Some(10), Some("queue: out of attempts")), ("photo", Some(10), Some("queue: out of attempts"))]);
    }
}
