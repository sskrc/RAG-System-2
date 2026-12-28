//! What a task is, as a type. Its kind decides its queue, and the payloads
//! of the kinds the producers make are structs rather than a `json!` written
//! at each producer, and so are the results of the stage children
//! (`StageReport`, architecture-review-stage-results-2026-10-17.md AR-48).
//!
//! The queue keeps the kind as text (`task_queue.task_type`); this is the one
//! place that spells it.

use serde::{Deserialize, Serialize};

/// A model stage: one AI service call per file, run in batches on a
/// resource group.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Stage {
    /// An image's or a video frame's caption, by an LLM row checked for the
    /// RAG index.
    Caption,
    /// Text in an image or a scanned page.
    Ocr,
    /// Speech in audio or video.
    Transcription,
    /// Faces in a photo.
    Face,
    /// A photo's image vector.
    Clip,
}

impl Stage {
    /// The RAG index's stages, in the order the index worker offers them a
    /// group.
    pub const RAG: [Stage; 3] = [Stage::Caption, Stage::Ocr, Stage::Transcription];
    /// The photo index's stages.
    pub const PHOTO: [Stage; 2] = [Stage::Face, Stage::Clip];

    pub const fn as_str(self) -> &'static str {
        match self {
            Stage::Caption => "caption",
            Stage::Ocr => "ocr",
            Stage::Transcription => "transcription",
            Stage::Face => "face",
            Stage::Clip => "clip",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        Self::RAG.into_iter().chain(Self::PHOTO).find(|stage| stage.as_str() == text)
    }

    /// The service of the endpoint table whose rows run this stage.
    /// Captions have none: they run on the LLM rows checked for the RAG
    /// index, of whichever service.
    pub const fn service(self) -> Option<&'static str> {
        match self {
            Stage::Caption => None,
            Stage::Ocr => Some("yomitoku"),
            Stage::Transcription => Some("whisper"),
            Stage::Face => Some("face"),
            Stage::Clip => Some("clip"),
        }
    }
}

impl std::fmt::Display for Stage {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TaskKind {
    /// Index a file's content for RAG; fans out to [`Stage::RAG`] children.
    RagIndex,
    /// Point a file's vectors at its name and path now (a rename, a move, an
    /// ACL change).
    RagRepath,
    /// Drop a file's vectors.
    RagDelete,
    /// Index a photo; fans out to [`Stage::PHOTO`] children.
    PhotoIndex,
    /// A child of an index task: one model stage of one file.
    Stage(Stage),
}

impl TaskKind {
    pub const ALL: [TaskKind; 9] = [
        TaskKind::RagIndex,
        TaskKind::RagRepath,
        TaskKind::RagDelete,
        TaskKind::PhotoIndex,
        TaskKind::Stage(Stage::Caption),
        TaskKind::Stage(Stage::Ocr),
        TaskKind::Stage(Stage::Transcription),
        TaskKind::Stage(Stage::Face),
        TaskKind::Stage(Stage::Clip),
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            TaskKind::RagIndex => "rag_index",
            TaskKind::RagRepath => "rag_repath",
            TaskKind::RagDelete => "rag_delete",
            TaskKind::PhotoIndex => "photo_index",
            TaskKind::Stage(stage) => stage.as_str(),
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|kind| kind.as_str() == text)
    }

    /// The queue its tasks go to. Producers and consumers both take it from
    /// here.
    pub const fn queue(self) -> &'static str {
        match self {
            TaskKind::RagIndex => "tasks:rag_index",
            TaskKind::RagRepath => "tasks:rag_repath",
            TaskKind::RagDelete => "tasks:rag_delete",
            TaskKind::PhotoIndex => "tasks:photo_index",
            TaskKind::Stage(Stage::Caption) => "tasks:caption",
            TaskKind::Stage(Stage::Ocr) => "tasks:ocr",
            TaskKind::Stage(Stage::Transcription) => "tasks:transcription",
            TaskKind::Stage(Stage::Face) => "tasks:face",
            TaskKind::Stage(Stage::Clip) => "tasks:clip",
        }
    }

    /// The one task id `kind`'s work on a file may have, so a repeat lands on
    /// the row already queued (or re-runs a running one once) instead of
    /// stacking up (efficiency-fixes-2026-09-19.md 段 1, SR-36).
    pub fn file_task_id(self, file_uuid: &str) -> String {
        format!("{}:{file_uuid}", self.as_str())
    }
}

/// As its text, the form the queue's rows and the HTTP queue protocol carry.
impl Serialize for TaskKind {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}

/// A kind this build does not know is refused: the queue parks a row it
/// cannot read instead of handing it to a worker.
impl<'de> Deserialize<'de> for TaskKind {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        TaskKind::parse(&text).ok_or_else(|| serde::de::Error::custom(format!("unknown task kind {text:?}")))
    }
}

impl std::fmt::Display for TaskKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A `rag_index` or `rag_repath` task: the file, by its uuid, and the name
/// and path it had when queued. A stage child of a `rag_index` carries the
/// same keys, with its stage's own beside them.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct RagFilePayload {
    pub uuid: String,
    pub filename: String,
    pub path: String,
    /// Index even when the bytes are the ones last indexed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub force: bool,
}

/// A stage child of a `rag_index`: the file as phase 1 resolved it, what it
/// is, and the content the child is to read.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct RagStagePayload {
    #[serde(flatten)]
    pub file: RagFilePayload,
    pub media: StageMedia,
    /// The content version phase 1 saw. The child's result carries it back,
    /// and phase 2 drops a result of bytes the file no longer has (PA-35).
    pub analyzed_version: u64,
}

/// What a staged file is.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum StageMedia {
    Image,
    Video,
    Audio,
}

/// A `rag_delete` task.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct RagDeletePayload {
    pub uuid: String,
}

/// A `photo_index` task (and its stage children): the asset as it was when
/// queued. Phase 2 applies results only if they describe the content this
/// still names (PA-62).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct PhotoIndexPayload {
    pub asset_id: i64,
    pub uuid: String,
    pub ino: u64,
    pub filename: String,
    pub media_type: String,
    pub extension: String,
    /// The content version its metadata was read from.
    pub source_version: i64,
}

/// What a child task reported to its parent (a row of `task_results`): what
/// its stage produced, or why it produced nothing. The queue writes the
/// failures it decides on its own (out of attempts, a lease that kept
/// running out) in the same form, so a parent always knows which stage
/// failed and why (AR-48). The result of a stage that worked was untyped
/// JSON the parent read by its keys, and a failure an `{"error"}` that read
/// as an image caption.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum StageReport {
    /// The stage's own result, typed by the worker that runs it and reads
    /// it (`rag_index_worker::StageOutput`, `photo_index_worker::PhotoStageOutput`).
    Done(serde_json::Value),
    Failed(StageFailure),
}

/// Why a stage produced nothing.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct StageFailure {
    pub cause: FailureCause,
    pub error: String,
}

impl StageFailure {
    pub fn processing(error: impl Into<String>) -> Self {
        Self { cause: FailureCause::Processing, error: error.into() }
    }

    pub fn input(error: impl Into<String>) -> Self {
        Self { cause: FailureCause::Input, error: error.into() }
    }

    pub fn abandoned(error: impl Into<String>) -> Self {
        Self { cause: FailureCause::Abandoned, error: error.into() }
    }
}

impl std::fmt::Display for StageFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.error)
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FailureCause {
    /// The input could not be read (a file that does not decode, a video
    /// with no frame to take): there is nothing in it for the stage, now or
    /// later.
    Input,
    /// The stage's processing failed: the model, the service.
    Processing,
    /// The task kept dying with its worker, or its lease kept running out.
    Abandoned,
}

/// One child's report, with the stage it ran.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ChildResult {
    pub stage: Stage,
    pub report: StageReport,
}

impl ChildResult {
    /// The stage's result as the type its worker wrote it with, or the
    /// failure. A result that does not read as `T` is a failure of the
    /// stage: the writer and the reader are one module.
    pub fn read<T: serde::de::DeserializeOwned>(&self) -> Result<T, StageFailure> {
        match &self.report {
            StageReport::Done(value) => serde_json::from_value(value.clone())
                .map_err(|error| StageFailure::processing(format!("an unreadable {} result: {error}", self.stage))),
            StageReport::Failed(failure) => Err(failure.clone()),
        }
    }
}

/// One task of the queue: its id, its kind and its payload.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Task {
    pub id: String,
    /// Its queue follows from it ([`TaskKind::queue`]).
    #[serde(rename = "task_type")]
    pub kind: TaskKind,
    pub payload: serde_json::Value,
    /// Of the claim that handed it out; empty for one not claimed.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub claim_token: String,
}

/// One run of a task: what every report of its end names. The queue takes a
/// report only from the run it last handed the task to
/// (metadata-architecture-fixes-2026-12-28.md M3).
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct Claim {
    pub id: String,
    pub token: String,
}

impl Task {
    /// The run this task was handed out for.
    pub fn claim(&self) -> Claim {
        Claim { id: self.id.clone(), token: self.claim_token.clone() }
    }

    pub fn claims(tasks: &[Self]) -> Vec<Claim> {
        tasks.iter().map(Self::claim).collect()
    }

    pub fn new(kind: TaskKind, id: impl Into<String>, payload: &impl Serialize) -> Self {
        Self {
            id: id.into(),
            kind,
            // The payloads are plain structs of strings and numbers.
            payload: serde_json::to_value(payload).expect("a task payload serializes"),
            claim_token: String::new(),
        }
    }

    /// The payload as the struct its kind is queued with.
    pub fn payload<T: serde::de::DeserializeOwned>(&self) -> Result<T, String> {
        serde_json::from_value(self.payload.clone())
            .map_err(|error| format!("invalid {} payload: {error}", self.kind))
    }
}

#[cfg(test)]
mod tests {
    use super::{Stage, TaskKind};

    #[test]
    fn every_kind_reads_back_and_has_its_own_queue() {
        let mut queues = std::collections::HashSet::new();
        for kind in TaskKind::ALL {
            assert_eq!(TaskKind::parse(kind.as_str()), Some(kind));
            assert_eq!(kind.queue(), format!("tasks:{}", kind.as_str()));
            assert!(queues.insert(kind.queue()), "{kind} shares a queue");
        }
        for stage in Stage::RAG.into_iter().chain(Stage::PHOTO) {
            assert_eq!(Stage::parse(stage.as_str()), Some(stage));
            // A child's report names its stage the way the queue's rows do.
            assert_eq!(serde_json::to_value(stage).unwrap(), serde_json::json!(stage.as_str()));
        }
        assert_eq!(TaskKind::parse("ollama"), None);
    }
}
