-- What the RAG index knows about each blob, so a dropped event can be noticed.
--
-- The FsEvent bus is a lossy broadcast: under a bulk import a subscriber can
-- fall behind and miss events, and the files behind them then stay unindexed
-- until someone touches them again. Photos have `photo_index` scanning to fall
-- back on; RAG had nothing (docs/problem/remaining.md 3).
--
-- This table is that fallback's other half: `rag_reconcile_worker` joins it
-- against `inodes` and queues the files whose content has no vectors, or whose
-- vectors predate the bytes on disk. `status` distinguishes a successful index
-- from one that failed for good, so a file that can never be indexed is not
-- re-queued every cycle — its content has to change first.
CREATE TABLE rag_index_state (
    blob_id          TEXT    PRIMARY KEY,
    -- 'ok' = vectors are current for the recorded content.
    -- 'failed' = the task exhausted its retries for this content.
    status           TEXT    NOT NULL CHECK (status IN ('ok', 'failed')),
    indexed_at       INTEGER NOT NULL,
    -- The inode's size / mtime when the task finished. A later write changes
    -- one of them, which is what makes the file stale again.
    indexed_size     INTEGER NOT NULL,
    indexed_mtime_ns INTEGER NOT NULL
);
