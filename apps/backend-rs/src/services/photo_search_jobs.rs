//! The photo search index's jobs (the image vectors in Qdrant) and the queue
//! they go into. The worker that runs them is
//! `workers::photo_search_index_worker`. The lexical documents need no job:
//! the tables they are made of mark the photos they touch
//! (`photo_search_dirty`), and the worker rebuilds them from there.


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
