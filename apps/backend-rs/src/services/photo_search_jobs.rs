//! The photo search index's jobs (the image vectors in Qdrant) and the queue
//! they go into. The worker that runs them is
//! `workers::photo_search_index_worker`. The lexical documents need no job:
//! the tables they are made of mark the photos they touch
//! (`photo_search_dirty`), and the worker rebuilds them from there.

use tokio::sync::mpsc;

pub const PHOTO_SEARCH_INDEX_QUEUE_CAPACITY: usize = 8192;

#[derive(Debug, Clone)]
pub enum PhotoSearchIndexJob {
    /// Publish this asset's image vector.
    Clip { ino: i64 },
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

/// Queue a job, dropping it if the queue is full.
///
/// Dropping is safe by construction: every job type is recomputable from
/// committed rows, and the startup reconcile finds whatever was lost.
pub fn enqueue(queue: &mpsc::Sender<PhotoSearchIndexJob>, job: PhotoSearchIndexJob) {
    if queue.try_send(job.clone()).is_err() {
        tracing::debug!(?job, "photo search index queue is full; leaving it to the reconcile");
    }
}
