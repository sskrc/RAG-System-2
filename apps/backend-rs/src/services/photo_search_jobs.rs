//! The photo search index's jobs (the image vectors in Qdrant and the
//! lexical documents) and the queue they go into. The worker that runs them
//! is `workers::photo_search_index_worker`; anything that changes what a
//! photo's document holds queues one here.

use tokio::sync::mpsc;

pub const PHOTO_SEARCH_INDEX_QUEUE_CAPACITY: usize = 8192;

#[derive(Debug, Clone)]
pub enum PhotoSearchIndexJob {
    /// Publish this asset's image vector. Chains into `Text` so the asset
    /// reaches the lexical document.
    Clip { ino: i64 },
    /// Rebuild this asset's lexical document.
    Text { ino: i64 },
    /// Rebuild the lexical document of every asset in `scope`. One job
    /// however many assets: the worker walks them a page at a time instead
    /// of the event side queueing one `Text` each into a bounded queue.
    TextIn { scope: TextScope },
    /// Rewrite who may see this asset's points: its owner or ACL changed.
    /// The vector stays; only the payload the search pre-filters on moves.
    Visibility { ino: i64 },
    /// Drop the vectors of an asset that no longer exists. Its rows,
    /// the lexical one too, went with it.
    Delete { file_uuid: String },
    /// Events were dropped, and nothing says which (PA-329): redo what any
    /// of them could have asked for, over the whole library.
    CatchUp,
}

/// Assets whose lexical documents a change reaches.
#[derive(Debug, Clone, PartialEq)]
pub enum TextScope {
    /// Everything at or below a folder that was renamed or moved: the tail
    /// of the path is part of the document.
    UnderPath(String),
    /// Everything with a face of these people or clusters: a person named,
    /// renamed or merged, a cluster assigned (PA-125).
    People {
        person_ids: Vec<i64>,
        cluster_ids: Vec<i64>,
    },
    /// Every asset: the catch-up pass (PA-329).
    Everything,
}

/// Queue a job, dropping it if the queue is full.
///
/// Dropping is safe by construction: every job type is recomputable from
/// committed rows, and the startup reconcile finds whatever was lost.
pub fn enqueue(queue: &mpsc::Sender<PhotoSearchIndexJob>, job: PhotoSearchIndexJob) {
    if queue.try_send(job.clone()).is_err() {
        tracing::debug!(?job, "photo search index queue is full; leaving it to the reconcile");
    }
}

/// Ask for this file's lexical photo document to be rebuilt.
///
/// The caption and the OCR text are both materials of `photo_search_fts`, and
/// both are written here by the index worker long after the asset row existed
/// — nothing downstream would otherwise notice that the document changed. The
/// job is best-effort by design: `enqueue` drops it when the queue is full and
/// the worker's reconcile pass collects the gap at the next start, which is
/// cheaper than blocking a metadata write on the index.
pub fn enqueue_text_of_file(state: &crate::services::context::AppContext, uuid: &str) {
    if let Some(asset) = state.photo_store.get_asset_by_file_uuid(uuid).ok().flatten() {
        enqueue(
            &state.photo_search_index_tx,
            PhotoSearchIndexJob::Text { ino: asset.id },
        );
    }
}
