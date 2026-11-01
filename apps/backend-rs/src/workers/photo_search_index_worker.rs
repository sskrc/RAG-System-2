//! Keeps the two photo search indexes in step with the database.
//!
//! One asset has three searchable representations. The SQL columns are the
//! database itself and need no worker. The other two do:
//!
//! * the **image vector**, computed by the `clip` AI worker and stored as a
//!   blob on `photo_assets`, has to be published to the photo vector
//!   collection before a text query can reach it;
//! * the **lexical document** in `photo_search_fts` has to be rebuilt
//!   whenever anything it draws on changes — the caption, the OCR text, the
//!   place name, a person getting a name. The tables it is made of mark the
//!   photos they touch (`photo_search_dirty`, by trigger), and this rebuilds
//!   a photo once its marks have settled: once per import, not once per
//!   write (architecture-review-photo-search-dirty-2026-10-18.md).
//!
//! Both are derived from rows that are already committed: the vectors run
//! off a bounded queue, where a dropped job costs a reconcile pass at the next
//! startup, never a lost write; the documents off the marks, which are rows.

use crate::services::context::AppContext;
use crate::services::photo_search_jobs::PhotoSearchIndexJob;
use crate::common::qdrant;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::mpsc;

/// How many assets one reconcile pass picks up. Large enough that a fresh
/// install drains in a few passes, small enough that it cannot monopolise
/// the queue ahead of live edits.
const RECONCILE_BATCH: i64 = 2_000;

/// Quiet time on the bus after [`follow_photo_events`] dropped events before
/// the pass that redoes what they asked for ([`PhotoSearchIndexJob::CatchUp`],
/// PA-329) is queued, so an import that keeps lagging the bus is caught up
/// once, after it.
const SEARCH_INDEX_CATCH_UP_SETTLE: Duration = Duration::from_secs(30);

/// Quiet time on the queue before the full-text index is merged down: the
/// writes merge it a step at a time as they go, and this finishes the job
/// once an import is over, so queries read few segments.
const SEARCH_MERGE_IDLE: Duration = Duration::from_secs(30);

/// Bounded merge steps one idle pass runs at most, each in its own
/// transaction (a few hundred pages: more than an import leaves behind).
const SEARCH_MERGE_IDLE_STEPS: usize = 64;

/// Assets the catch-up pass reads per page.
const CATCH_UP_PAGE: i64 = 500;

/// How often the marked documents are looked at.
const DIRTY_POLL: Duration = Duration::from_secs(1);

/// How long a photo's marks have to be left alone before its document is
/// rebuilt: the writes of one import (the row, the metadata, the caption, the
/// OCR, the faces) come within it, and are answered by one rebuild.
const DIRTY_SETTLE_SECS: i64 = 2;

/// Documents one take rebuilds before the next take.
const DIRTY_BATCH: usize = 200;

/// Payload index list for the photo collection. `is_empty` never appears in
/// its ACL filter, because every point here is written by this worker and
/// always carries the two visibility keys. (A long video's thousands of
/// points go up in batches: `Qdrant::upsert_points`.)
const PAYLOAD_INDEXES: &[(&str, &str)] = &[
    ("ino", "integer"),
    ("uuid", "keyword"),
    ("owner_uid", "integer"),
    ("acl_principals", "keyword"),
    ("media_type", "keyword"),
];

/// Where published photo vectors live. Qdrant in production; the seam is so
/// the publish / republish / forget logic can be tested without one.
#[async_trait::async_trait]
trait PhotoVectorIndex: Send + Sync {
    /// Vector width of the existing collection, `None` when there is none.
    async fn vector_size(&self) -> Result<Option<usize>, String>;
    /// Create the collection if missing, and its payload indexes. Idempotent.
    async fn ensure(&self, dimension: usize) -> Result<(), String>;
    /// Drop every point of one asset (all of a video's frames).
    async fn delete_asset(&self, file_uuid: &str) -> Result<(), String>;
    async fn upsert(&self, points: &[Value]) -> Result<(), String>;
    /// Replace the visibility keys of every point of one asset.
    async fn set_visibility(
        &self,
        ino: i64,
        owner_uid: u64,
        acl_principals: &[String],
    ) -> Result<(), String>;
    /// For log lines.
    fn name(&self) -> &str;
}

struct QdrantPhotoIndex {
    qdrant: crate::common::qdrant::Qdrant,
}

#[async_trait::async_trait]
impl PhotoVectorIndex for QdrantPhotoIndex {
    async fn vector_size(&self) -> Result<Option<usize>, String> {
        self.qdrant.collection_vector_size(self.qdrant.photo_collection()).await
    }

    async fn ensure(&self, dimension: usize) -> Result<(), String> {
        self.qdrant.ensure_collection(self.qdrant.photo_collection(), dimension, PAYLOAD_INDEXES).await
    }

    async fn delete_asset(&self, file_uuid: &str) -> Result<(), String> {
        self.qdrant.delete_by_filter(self.qdrant.photo_collection(), qdrant::file_filter(file_uuid)).await
    }

    async fn upsert(&self, points: &[Value]) -> Result<(), String> {
        self.qdrant.upsert_points(self.qdrant.photo_collection(), points).await
    }

    async fn set_visibility(
        &self,
        ino: i64,
        owner_uid: u64,
        acl_principals: &[String],
    ) -> Result<(), String> {
        self.qdrant
            .set_payload_by_filter(
                self.qdrant.photo_collection(),
                &json!({ "owner_uid": owner_uid, "acl_principals": acl_principals }),
                qdrant::match_filter("ino", json!(ino)),
            )
            .await
    }

    fn name(&self) -> &str {
        self.qdrant.photo_collection()
    }
}

/// Per-process state the loop carries between jobs.
struct WorkerState<I: PhotoVectorIndex> {
    index: I,
    model: String,
    /// Set once the collection is known to exist with the right dimension.
    collection_ready: bool,
}

pub async fn start_photo_search_index_worker(
    state: Arc<AppContext>,
    queue_rx: crate::services::context::SharedReceiver<PhotoSearchIndexJob>,
) {
    let queue_tx = state.photo_search_index_tx.clone();
    let mut queue_rx = queue_rx.lock().await;
    let mut worker = WorkerState {
        index: QdrantPhotoIndex { qdrant: state.qdrant.clone() },
        model: String::new(),
        collection_ready: false,
    };
    tracing::info!(
        collection = %worker.index.name(),
        "photo search index worker started"
    );
    forget_marks_of_a_lost_collection(&state, &worker.index).await;
    configure_search_index(&state).await;
    reconcile(&state, &queue_tx).await;
    follow_photo_events(state.clone(), queue_tx.clone());
    tokio::spawn(queue_catch_up_passes(state.clone(), queue_tx.clone()));
    let mut merged = true;
    let mut last_work = std::time::Instant::now();
    let mut poll = tokio::time::interval(DIRTY_POLL);
    poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            job = queue_rx.recv() => {
                let Some(job) = job else { break };
                merged = false;
                last_work = std::time::Instant::now();
                if let Err(error) = handle(&state, &queue_tx, &mut worker, job.clone()).await {
                    tracing::warn!(?job, %error, "photo search index job failed");
                }
            }
            _ = poll.tick() => {
                if rebuild_dirty(&state, DIRTY_SETTLE_SECS).await > 0 {
                    merged = false;
                    last_work = std::time::Instant::now();
                } else if !merged && last_work.elapsed() >= SEARCH_MERGE_IDLE {
                    merge_search_index_down(&state).await;
                    merged = true;
                }
            }
        }
    }
}

/// Turn FTS5's automatic merging off for the full-text index (see
/// `PhotoStore::configure_search_index`). Stored in the index, so this only
/// matters for an index made before the setting existed, and repeating it
/// is harmless.
async fn configure_search_index(state: &AppContext) {
    let store = state.photo_store.clone();
    match tokio::task::spawn_blocking(move || store.configure_search_index()).await {
        Ok(Ok(())) => {}
        Ok(Err(error)) => tracing::warn!(%error, "could not turn off FTS5 automatic merging"),
        Err(error) => tracing::warn!(%error, "could not turn off FTS5 automatic merging"),
    }
}

/// Merge the full-text index down after the queue has gone quiet, a bounded
/// step at a time, until a step finds nothing to merge.
async fn merge_search_index_down(state: &AppContext) {
    let store = state.photo_store.clone();
    let steps = tokio::task::spawn_blocking(move || {
        let mut steps = 0;
        while steps < SEARCH_MERGE_IDLE_STEPS {
            match store.merge_search_index_step() {
                Ok(true) => steps += 1,
                Ok(false) => break,
                Err(error) => {
                    tracing::warn!(%error, "photo full-text index merge step failed");
                    break;
                }
            }
        }
        steps
    })
    .await
    .unwrap_or(0);
    if steps > 0 {
        tracing::debug!(steps, "photo full-text index merged down");
    }
}

/// With no collection, no asset is published, whatever the marks say.
///
/// A published asset is not sent again (PA-127), so after the collection was
/// deleted (by hand, or with the Qdrant volume) the marks would keep every
/// vector out of it. Asked once at startup, before the reconcile reads the
/// marks; an unreachable Qdrant says nothing and changes nothing.
async fn forget_marks_of_a_lost_collection<I: PhotoVectorIndex>(state: &AppContext, index: &I) {
    if !matches!(index.vector_size().await, Ok(None)) {
        return;
    }
    let store = state.photo_store.clone();
    match tokio::task::spawn_blocking(move || store.clear_clip_published()).await {
        Ok(Ok(0)) => {}
        Ok(Ok(cleared)) => tracing::warn!(
            collection = %index.name(),
            cleared,
            "photo vector collection is missing; its assets will be published again"
        ),
        Ok(Err(error)) => tracing::error!(%error, "could not reset the published marks"),
        Err(error) => tracing::error!(%error, "could not reset the published marks"),
    }
}

/// Queue the work the last run did not finish.
///
/// This is not a migration path — there is no old data to carry forward. It
/// recovers two things: jobs dropped because the queue was full, and points
/// lost because the collection was deleted out from under us.
async fn reconcile(state: &AppContext, queue_tx: &mpsc::Sender<PhotoSearchIndexJob>) {
    let store = state.photo_store.clone();
    let (clip_inos, lexical) = tokio::task::spawn_blocking(move || {
        (
            store.unpublished_clip_inos(RECONCILE_BATCH).unwrap_or_default(),
            // A document a crash or an older run left unbuilt.
            store.mark_search_dirty_missing(false).unwrap_or_default(),
        )
    })
    .await
    .unwrap_or_default();
    if clip_inos.is_empty() && lexical == 0 {
        return;
    }
    tracing::info!(vectors = clip_inos.len(), lexical, "photo search index reconcile queued");
    for ino in clip_inos {
        let _ = queue_tx.try_send(PhotoSearchIndexJob::Clip { ino });
    }
}

async fn handle<I: PhotoVectorIndex>(
    state: &AppContext,
    queue_tx: &mpsc::Sender<PhotoSearchIndexJob>,
    worker: &mut WorkerState<I>,
    job: PhotoSearchIndexJob,
) -> Result<(), String> {
    // The vectors the router's picture embedding makes are of the model it last
    // said; until it has, nothing is published (the first answer asks for the
    // photos again, `liveness`).
    if let Some(model) = state.settings.clip_model() {
        worker.model = model;
    }
    match job {
        PhotoSearchIndexJob::Clip { ino } => publish_vector(state, worker, ino).await,
        PhotoSearchIndexJob::Visibility { ino } => refresh_visibility(state, worker, ino).await,
        PhotoSearchIndexJob::Delete { file_uuid } => worker.index.delete_asset(&file_uuid).await,
        PhotoSearchIndexJob::CatchUp => catch_up(state, queue_tx, worker).await,
    }
}

/// Queue a [`PhotoSearchIndexJob::CatchUp`] each time the bus has dropped
/// events and gone quiet again. Through the queue, so the pass runs between
/// jobs like any other, never beside one.
async fn queue_catch_up_passes(state: Arc<AppContext>, queue_tx: mpsc::Sender<PhotoSearchIndexJob>) {
    loop {
        state.catch_ups.photo_search_index.requested(SEARCH_INDEX_CATCH_UP_SETTLE).await;
        if queue_tx.send(PhotoSearchIndexJob::CatchUp).await.is_err() {
            return;
        }
    }
}

/// What the dropped events would have done, for every asset, since nothing
/// says which assets they named: every lexical document is marked out of date
/// (the marks come by trigger, not by event, but a marked document is cheap
/// to rebuild once more), the visibility of every published asset rewritten
/// (owner and ACL changes), and the vectors still unpublished queued as at
/// startup. A gone asset's rows went with it; its points are dropped by the
/// photo event worker's tombstone (`photo_assets_removed`), and until then
/// they resolve to no asset, so they answer nothing.
async fn catch_up<I: PhotoVectorIndex>(
    state: &AppContext,
    queue_tx: &mpsc::Sender<PhotoSearchIndexJob>,
    worker: &WorkerState<I>,
) -> Result<(), String> {
    let store = state.photo_store.clone();
    let marked = tokio::task::spawn_blocking(move || store.mark_search_dirty_missing(true))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    let mut refreshed = 0;
    let mut after_ino = 0;
    loop {
        let store = state.photo_store.clone();
        let page = tokio::task::spawn_blocking(move || {
            store.published_clip_inos_after(after_ino, CATCH_UP_PAGE)
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
        let Some(&last) = page.last() else {
            break;
        };
        after_ino = last;
        for ino in page {
            let (owner_uid, acl_principals) = visibility_payload(state, ino);
            worker
                .index
                .set_visibility(ino, owner_uid, &acl_principals)
                .await?;
            refreshed += 1;
        }
    }
    reconcile(state, queue_tx).await;
    tracing::info!(marked, refreshed, "photo search index caught up with the dropped events");
    Ok(())
}

async fn publish_vector<I: PhotoVectorIndex>(
    state: &AppContext,
    worker: &mut WorkerState<I>,
    ino: i64,
) -> Result<(), String> {
    let store = state.photo_store.clone();
    let rows = tokio::task::spawn_blocking(move || store.clip_publish_rows(&[ino]))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    let Some(row) = rows.into_iter().next() else {
        return Ok(());
    };
    if row.model != worker.model {
        // A vector from another model has another dimension, and Qdrant would
        // reject it. The photo index recomputes it; nothing to publish yet.
        tracing::debug!(
            ino,
            stored = %row.model,
            configured = %worker.model,
            "skipping a photo vector produced by a different model"
        );
        return Ok(());
    }
    // `AssetChanged` comes for a rename, a rotation, a finished preview —
    // and each one deleted and re-sent every point of the asset, a long
    // video's hundreds of frames included. The mark is cleared whenever a new
    // vector is stored, so a mark for this model means these points are
    // already there (PA-127). Who may see them is `Visibility`'s job.
    if row.published_model.as_deref() == Some(row.model.as_str()) {
        return Ok(());
    }

    if !worker.collection_ready {
        ensure_collection(worker, row.embedding.len()).await?;
    }

    let (owner_uid, acl_principals) = visibility_payload(state, ino);

    // A still is one point. A video is one point per kept keyframe, so a
    // query can land on the moment it matches instead of on whatever the
    // poster frame happened to show — and the search's group-by folds them
    // back to one row per asset, carrying that moment with it.
    let store = state.photo_store.clone();
    let frames = tokio::task::spawn_blocking(move || store.clip_publish_frames(ino))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;

    let base_payload = |frame_ms: Option<i64>| {
        json!({
            "ino": row.ino,
            "uuid": row.file_uuid,
            "owner_uid": owner_uid,
            "acl_principals": acl_principals,
            "image_embedding_model": row.model,
            "media_type": row.media_type,
            "captured_at": row.captured_at,
            "frame_ms": frame_ms,
        })
    };
    let points: Vec<Value> = if frames.is_empty() {
        vec![json!({
            "id": point_id(&row.file_uuid, None),
            "vector": row.embedding.clone(),
            "payload": base_payload(None),
        })]
    } else {
        frames
            .iter()
            .map(|(frame_ms, embedding)| {
                json!({
                    "id": point_id(&row.file_uuid, Some(*frame_ms)),
                    "vector": embedding,
                    "payload": base_payload(Some(*frame_ms)),
                })
            })
            .collect()
    };
    // Unmarked first: between the delete and the upsert the asset has no
    // points, and if the upsert fails there it has to stay on the
    // reconcile's list rather than look published (PA-127).
    let store = state.photo_store.clone();
    tokio::task::spawn_blocking(move || store.mark_clip_unpublished(ino))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    // Points from a previous, denser run of the same asset would otherwise
    // linger: the ids are derived from the timestamps, which move.
    worker.index.delete_asset(&row.file_uuid).await?;
    worker.index.upsert(&points).await?;

    let store = state.photo_store.clone();
    let model = row.model.clone();
    let embedding = row.embedding.clone();
    tokio::task::spawn_blocking(move || store.mark_clip_published(ino, &model, &embedding))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;

    Ok(())
}

/// Bring an asset's points in line with its owner and ACL now.
///
/// Only the payload the search pre-filters on: computed when the points
/// were written, it kept a file shared later out of the sharee's image
/// search, and a file made private in someone else's (PA-65). An asset with
/// no points has nothing to rewrite; its publish computes the payload then.
async fn refresh_visibility<I: PhotoVectorIndex>(
    state: &AppContext,
    worker: &WorkerState<I>,
    ino: i64,
) -> Result<(), String> {
    let store = state.photo_store.clone();
    let published = tokio::task::spawn_blocking(move || store.is_clip_published(ino))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    if !published {
        return Ok(());
    }
    let (owner_uid, acl_principals) = visibility_payload(state, ino);
    worker
        .index
        .set_visibility(ino, owner_uid, &acl_principals)
        .await
}

async fn ensure_collection<I: PhotoVectorIndex>(
    worker: &mut WorkerState<I>,
    dimension: usize,
) -> Result<(), String> {
    match worker.index.vector_size().await? {
        Some(existing) if existing != dimension => {
            // Deliberately fatal for this job rather than dropping the
            // collection: the operator changed the model, and the recovery is
            // "delete the collection and reindex", not a silent rebuild that
            // leaves half the library unsearchable for hours.
            return Err(format!(
                "photo vector collection {} holds {}-dimensional vectors but the model {} produces {}; delete the collection and run a full photo index",
                worker.index.name(), existing, worker.model, dimension
            ));
        }
        Some(_) => {}
        None => {
            worker.index.ensure(dimension).await?;
            tracing::info!(
                collection = %worker.index.name(),
                dimension,
                "created the photo vector collection"
            );
        }
    }
    // Idempotent, and cheap: it is how an index added in a later version
    // reaches a collection created by an earlier one.
    worker.index.ensure(dimension).await?;
    worker.collection_ready = true;
    Ok(())
}

/// Rebuild the documents whose marks have been left alone for `settle_secs`
/// (`photo_search_dirty`), a take at a time until none is left. A rebuild that
/// fails is marked again. How many were rebuilt.
async fn rebuild_dirty(state: &AppContext, settle_secs: i64) -> usize {
    let store = state.photo_store.clone();
    tokio::task::spawn_blocking(move || {
        let mut rebuilt = 0;
        loop {
            let inos = match store.take_settled_search_dirty(settle_secs, DIRTY_BATCH) {
                Ok(inos) => inos,
                Err(error) => {
                    tracing::warn!(%error, "could not read the photos whose lexical documents are out of date");
                    return rebuilt;
                }
            };
            if inos.is_empty() {
                return rebuilt;
            }
            for ino in inos {
                match rebuild_text_now(&store, ino) {
                    Ok(()) => rebuilt += 1,
                    Err(error) => {
                        tracing::warn!(ino, %error, "photo lexical document rebuild failed");
                        let _ = store.mark_search_dirty(&[ino]);
                        return rebuilt;
                    }
                }
            }
        }
    })
    .await
    .unwrap_or(0)
}

fn rebuild_text_now(
    store: &crate::stores::photo_store::PhotoStore,
    ino: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    match store.search_text_for_asset(ino)? {
        Some(text) => store.update_search_text(ino, &text),
        // The asset is gone, and its row went with it (a trigger).
        None => Ok(()),
    }
}

/// A stable point id: the same asset — and, for a video, the same moment of
/// it — always lands on the same point, so a republish overwrites instead of
/// duplicating.
fn point_id(file_uuid: &str, frame_ms: Option<i64>) -> String {
    let name = match frame_ms {
        Some(frame_ms) => format!("photo-clip:{file_uuid}:{frame_ms}"),
        None => format!("photo-clip:{file_uuid}"),
    };
    uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_URL, name.as_bytes()).to_string()
}

/// The owner and the read principals, in the same shape the RAG collection
/// stores them, so one filter builder serves both.
fn visibility_payload(state: &AppContext, ino: i64) -> (u64, Vec<String>) {
    let Ok(Some(inode)) = state.metadata.get_inode(ino as u64) else {
        return (0, Vec::new());
    };
    (inode.owner_uid as u64, crate::common::acl::reader_list(&inode))
}

/// Turn the photo events the rest of the backend already emits into vector
/// jobs. The lexical documents need none: the tables mark them.
fn follow_photo_events(state: Arc<AppContext>, queue_tx: mpsc::Sender<PhotoSearchIndexJob>) {
    use crate::common::event::{FsEvent, PhotoEvent};
    // A lag asks for a catch-up pass; a full queue holds the relay, the bus
    // buffers and, past its depth, lags into the same pass. The jobs used to
    // be dropped on a full queue with no pass to find them.
    crate::workers::fs_subscriber::relay(
        &state.event_tx,
        state.catch_ups.clone(),
        |catch_ups| &catch_ups.photo_search_index,
        queue_tx,
        |event| -> Option<PhotoSearchIndexJob> {
            match event {
                FsEvent::PhotoUpdate { event } => match event {
                    // A change the vector may follow: what it is says (AR-72).
                    PhotoEvent::AssetChanged { asset_id, reason, .. } if reason.route().vector => {
                        Some(PhotoSearchIndexJob::Clip { ino: asset_id })
                    }
                    PhotoEvent::AssetDeleted { file_uuid, .. } => {
                        Some(PhotoSearchIndexJob::Delete { file_uuid })
                    }
                    _ => None,
                },
                // Every change of owner, mode or ACL comes as `AclUpdated` — chmod
                // and chown included (`vfs::attr`); `AttributesChanged` is the
                // rest (times, plain xattrs, a new thumbnail) and never moves
                // who may read the file.
                FsEvent::AclUpdated { ino, .. } => {
                    Some(PhotoSearchIndexJob::Visibility { ino: ino as i64 })
                }
                _ => None,
            }
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::photo_embedding;
    use crate::api::test_support::{seed_photo_asset, test_state};
    use crate::stores::photo_store::{FrameEmbedding, PhotoIndexResult};
    use parking_lot::Mutex;
    use std::collections::HashMap;

    /// The index as a map from point id to point, with a width once created.
    #[derive(Default)]
    struct MemoryIndex {
        size: Mutex<Option<usize>>,
        points: Mutex<HashMap<String, Value>>,
        /// Upsert requests made, to tell a republish from a skip.
        upserts: Mutex<usize>,
        /// Make the next upsert fail.
        fail_upsert: Mutex<bool>,
    }

    #[async_trait::async_trait]
    impl PhotoVectorIndex for MemoryIndex {
        async fn vector_size(&self) -> Result<Option<usize>, String> {
            Ok(*self.size.lock())
        }

        async fn ensure(&self, dimension: usize) -> Result<(), String> {
            self.size.lock().get_or_insert(dimension);
            Ok(())
        }

        async fn delete_asset(&self, file_uuid: &str) -> Result<(), String> {
            self.points
                .lock()
                .retain(|_, point| point["payload"]["uuid"] != file_uuid);
            Ok(())
        }

        async fn upsert(&self, points: &[Value]) -> Result<(), String> {
            if std::mem::take(&mut *self.fail_upsert.lock()) {
                return Err("upsert failed".to_string());
            }
            *self.upserts.lock() += 1;
            let mut stored = self.points.lock();
            for point in points {
                stored.insert(point["id"].as_str().unwrap().to_string(), point.clone());
            }
            Ok(())
        }

        async fn set_visibility(
            &self,
            ino: i64,
            owner_uid: u64,
            acl_principals: &[String],
        ) -> Result<(), String> {
            for point in self.points.lock().values_mut() {
                if point["payload"]["ino"] == ino {
                    point["payload"]["owner_uid"] = json!(owner_uid);
                    point["payload"]["acl_principals"] = json!(acl_principals);
                }
            }
            Ok(())
        }

        fn name(&self) -> &str {
            "memory"
        }
    }

    impl MemoryIndex {
        fn frames_of(&self, file_uuid: &str) -> Vec<Option<i64>> {
            let mut frames: Vec<Option<i64>> = self
                .points
                .lock()
                .values()
                .filter(|point| point["payload"]["uuid"] == file_uuid)
                .map(|point| point["payload"]["frame_ms"].as_i64())
                .collect();
            frames.sort();
            frames
        }
    }

    fn worker(index: MemoryIndex) -> WorkerState<MemoryIndex> {
        WorkerState {
            index,
            model: photo_embedding::TEST_MODEL.to_string(),
            collection_ready: false,
        }
    }

    /// Store a vector (and, for a video, its frames) through the same path
    /// the photo index uses.
    fn index(state: &Arc<crate::api::ApiState>, ino: i64, embedding: Vec<f32>, frames: &[i64]) {
        state
            .photo_store
            .apply_index_result(
                ino,
                PhotoIndexResult {
                    file_uuid: None,
                    ino: None,
                    size: None,
                    modified_at: None,
                    status: Some("ready".to_string()),
                    error: None,
                    image_embedding_model: Some(photo_embedding::TEST_MODEL.to_string()),
                    image_embedding: Some(embedding.clone()),
                    frame_embeddings: frames
                        .iter()
                        .map(|frame_ms| FrameEmbedding {
                            frame_ms: *frame_ms,
                            embedding: embedding.clone(),
                        })
                        .collect(),
                    perceptual_hash: None,
                    faces: None,
                    clip_analyzed: Some(true),
                },
            )
            .unwrap();
    }

    #[tokio::test]
    async fn a_still_becomes_one_point_that_carries_its_visibility() {
        let state = test_state();
        seed_photo_asset(&state, 60, "still.jpg", "image", None);
        index(&state, 60, vec![0.1, 0.2, 0.3], &[]);
        let mut worker = worker(MemoryIndex::default());

        publish_vector(&state.app, &mut worker, 60).await.unwrap();

        assert_eq!(*worker.index.size.lock(), Some(3));
        assert_eq!(worker.index.frames_of("uuid-60"), vec![None]);
        let points = worker.index.points.lock();
        let payload = &points.values().next().unwrap()["payload"];
        assert_eq!(payload["ino"], 60);
        assert_eq!(payload["owner_uid"], 1000);
        assert_eq!(payload["media_type"], "image");
        drop(points);
        assert_eq!(state.photo_store.count_unpublished_clip().unwrap(), 0);
    }

    #[tokio::test]
    async fn a_republished_video_keeps_only_the_frames_it_has_now() {
        // Point ids come from the timestamps, and a re-index keeps different
        // frames; without the per-asset delete the old ones would linger and
        // answer searches with moments the video no longer has.
        let state = test_state();
        seed_photo_asset(&state, 61, "clip.mp4", "video", None);
        index(&state, 61, vec![0.5, 0.5], &[0, 5_000, 9_000]);
        let mut worker = worker(MemoryIndex::default());
        publish_vector(&state.app, &mut worker, 61).await.unwrap();
        assert_eq!(worker.index.frames_of("uuid-61"), vec![Some(0), Some(5_000), Some(9_000)]);

        index(&state, 61, vec![0.5, 0.5], &[0, 7_000]);
        publish_vector(&state.app, &mut worker, 61).await.unwrap();
        assert_eq!(worker.index.frames_of("uuid-61"), vec![Some(0), Some(7_000)]);
    }

    /// The file goes: its lexical row with it, its points with the job.
    #[tokio::test]
    async fn a_deleted_photo_leaves_no_points_and_no_lexical_row() {
        let state = test_state();
        seed_photo_asset(&state, 62, "gone.jpg", "image", Some("松島"));
        index(&state, 62, vec![1.0, 0.0], &[]);
        let mut worker = worker(MemoryIndex::default());
        publish_vector(&state.app, &mut worker, 62).await.unwrap();
        assert_eq!(state.photo_store.search_fts("松島", 10, None).unwrap(), vec![62]);

        state.metadata.remove_inode(62).unwrap();
        assert!(state.photo_store.search_fts("松島", 10, None).unwrap().is_empty());
        let (queue_tx, _queue_rx) = mpsc::channel(16);
        let job = PhotoSearchIndexJob::Delete { file_uuid: "uuid-62".to_string() };
        handle(&state.app, &queue_tx, &mut worker, job).await.unwrap();
        assert!(worker.index.frames_of("uuid-62").is_empty());
    }

    /// PA-127: an `AssetChanged` for an asset whose vector is already there
    /// sends nothing; a new vector is sent; a send that fails half-way
    /// leaves the asset for the reconcile.
    #[tokio::test]
    async fn a_published_vector_is_not_sent_again_until_it_changes() {
        let state = test_state();
        seed_photo_asset(&state, 64, "same.mp4", "video", None);
        index(&state, 64, vec![0.5, 0.5], &[0, 5_000]);
        let mut worker = worker(MemoryIndex::default());
        publish_vector(&state.app, &mut worker, 64).await.unwrap();
        assert_eq!(*worker.index.upserts.lock(), 1);

        publish_vector(&state.app, &mut worker, 64).await.unwrap();
        assert_eq!(*worker.index.upserts.lock(), 1, "nothing changed, nothing sent");

        index(&state, 64, vec![0.6, 0.4], &[0, 7_000]);
        *worker.index.fail_upsert.lock() = true;
        assert!(publish_vector(&state.app, &mut worker, 64).await.is_err());
        assert_eq!(state.photo_store.unpublished_clip_inos(10).unwrap(), vec![64]);

        publish_vector(&state.app, &mut worker, 64).await.unwrap();
        assert_eq!(*worker.index.upserts.lock(), 2);
        assert_eq!(worker.index.frames_of("uuid-64"), vec![Some(0), Some(7_000)]);
        assert_eq!(state.photo_store.count_unpublished_clip().unwrap(), 0);
    }

    /// PA-127: a deleted collection takes the published marks with it, so
    /// the reconcile sends every vector again.
    #[tokio::test]
    async fn a_lost_collection_unmarks_every_asset() {
        let state = test_state();
        seed_photo_asset(&state, 65, "a.jpg", "image", None);
        index(&state, 65, vec![0.1, 0.9], &[]);
        let mut worker = worker(MemoryIndex::default());
        publish_vector(&state.app, &mut worker, 65).await.unwrap();
        assert_eq!(state.photo_store.count_unpublished_clip().unwrap(), 0);

        forget_marks_of_a_lost_collection(&state.app, &worker.index).await;
        assert_eq!(state.photo_store.count_unpublished_clip().unwrap(), 0, "it is still there");

        *worker.index.size.lock() = None;
        forget_marks_of_a_lost_collection(&state.app, &worker.index).await;
        assert_eq!(state.photo_store.unpublished_clip_inos(10).unwrap(), vec![65]);
    }

    /// PA-65: sharing a photo after its vector was published reaches the
    /// points, so the sharee's image search no longer filters it out.
    #[tokio::test]
    async fn an_acl_change_rewrites_the_visibility_of_the_points() {
        let state = test_state();
        seed_photo_asset(&state, 66, "shared.jpg", "image", None);
        index(&state, 66, vec![0.3, 0.7], &[]);
        let mut worker = worker(MemoryIndex::default());
        publish_vector(&state.app, &mut worker, 66).await.unwrap();
        let principals = |worker: &WorkerState<MemoryIndex>| {
            worker.index.points.lock().values().next().unwrap()["payload"]["acl_principals"].clone()
        };
        assert_eq!(principals(&worker), json!(["1000"]));

        let mut acl = crate::common::inode::Acl::default();
        acl.entries.insert(
            "2000".to_string(),
            [crate::common::inode::Permission::Read].into_iter().collect(),
        );
        let update = crate::common::metadata::InodeUpdate {
            acl: Some(acl),
            ..Default::default()
        };
        assert!(state.metadata.update_inode(66, &update).unwrap());
        refresh_visibility(&state.app, &worker, 66).await.unwrap();
        assert_eq!(principals(&worker), json!(["1000", "2000"]));
        assert_eq!(*worker.index.upserts.lock(), 1, "the vector itself is not sent again");

        // An asset with no points has nothing to rewrite.
        seed_photo_asset(&state, 67, "unpublished.jpg", "image", None);
        refresh_visibility(&state.app, &worker, 67).await.unwrap();
    }

    /// PA-329: after a lag, one pass redoes what the dropped events asked
    /// for — a document never built, a share never pushed to the points, the
    /// row of an asset that went.
    #[tokio::test]
    async fn a_catch_up_pass_redoes_what_the_dropped_events_asked_for() {
        let state = test_state();
        seed_photo_asset(&state, 70, "shared.jpg", "image", None);
        index(&state, 70, vec![0.3, 0.7], &[]);
        let mut worker = worker(MemoryIndex::default());
        publish_vector(&state.app, &mut worker, 70).await.unwrap();
        seed_photo_asset(&state, 71, "new.jpg", "image", Some("松島"));

        // The events that would have said so were dropped.
        let mut acl = crate::common::inode::Acl::default();
        acl.entries.insert(
            "2000".to_string(),
            [crate::common::inode::Permission::Read].into_iter().collect(),
        );
        let update = crate::common::metadata::InodeUpdate {
            acl: Some(acl),
            ..Default::default()
        };
        assert!(state.metadata.update_inode(70, &update).unwrap());
        state.photo_store.update_search_text(71, "").unwrap();
        assert!(state.photo_store.search_fts("松島", 10, None).unwrap().is_empty());

        rebuild_dirty(&state.app, -1).await;
        state.photo_store.update_search_text(71, "").unwrap();
        let (queue_tx, _queue_rx) = mpsc::channel(16);
        handle(&state.app, &queue_tx, &mut worker, PhotoSearchIndexJob::CatchUp)
            .await
            .unwrap();
        // The pass marks every document; the next take rebuilds them.
        rebuild_dirty(&state.app, -1).await;

        let principals =
            worker.index.points.lock().values().next().unwrap()["payload"]["acl_principals"].clone();
        assert_eq!(principals, json!(["1000", "2000"]));
        assert_eq!(state.photo_store.search_fts("松島", 10, None).unwrap(), vec![71]);
        assert_eq!(*worker.index.upserts.lock(), 1, "no vector is sent again");
    }

    /// architecture-review-photo-search-dirty-2026-10-18.md: a folder
    /// renamed marks the documents of every photo below it (their paths
    /// changed), and only those; one rebuild after the marks settle puts the
    /// new name in them. The old walk found the folder's photos by a prefix
    /// of the path, which `[` and `*` in a name broke (PA-124, PA-126).
    #[tokio::test]
    async fn a_renamed_folder_marks_and_rebuilds_every_document_below_it() {
        use crate::api::test_support::make_inode;
        use crate::common::inode::FileKind;
        let state = test_state();
        for (ino, name) in [(100, "旅行[2024]"), (200, "旅行[2024]x")] {
            state
                .metadata
                .save_inode(Arc::new(make_inode(ino, 1, name, FileKind::Directory, 1000)))
                .unwrap();
            state.metadata.link_child(1, name, ino).unwrap();
        }
        for (ino, dir) in [(101, 100), (102, 100), (103, 100), (201, 200)] {
            let name = format!("img{ino}.jpg");
            seed_photo_asset(&state, ino, &name, "image", None);
            state.metadata.unlink_child(1, &name).unwrap();
            state.metadata.link_child(dir, &name, ino).unwrap();
        }
        let store = &state.photo_store;
        // Settled: nothing is out of date until a material moves.
        assert!(store.take_settled_search_dirty(-1, 100).unwrap().len() >= 4);
        assert!(store.take_settled_search_dirty(-1, 100).unwrap().is_empty());

        state.metadata.rename_entry(1, "旅行[2024]", 1, "京都2025").unwrap();
        // Not yet settled: the marks wait.
        assert!(store.take_settled_search_dirty(DIRTY_SETTLE_SECS, 100).unwrap().is_empty());
        assert_eq!(rebuild_dirty(&state.app, -1).await, 3, "the three photos below the folder, not its sibling's");
        let mut found = store.search_fts("京都", 10, None).unwrap();
        found.sort();
        assert_eq!(found, vec![101, 102, 103]);
    }

    /// architecture-review-photo-search-dirty-2026-10-18.md: OCR text
    /// written by whoever writes it (the index worker's API, the chat's media
    /// tools) reaches the photo's document with no job queued by the writer.
    #[tokio::test]
    async fn text_read_off_a_photo_reaches_its_document_by_itself() {
        let state = test_state();
        seed_photo_asset(&state, 120, "sign.jpg", "image", None);
        rebuild_dirty(&state.app, -1).await;
        let inode = state.metadata.get_inode(120).unwrap().unwrap();
        state
            .media_metadata_store
            .upsert_transcription(
                "uuid-120",
                120,
                &json!({"text": "営業時間のお知らせ"}),
                crate::stores::media_metadata::ContentFingerprint::of(&inode),
            )
            .unwrap();
        assert_eq!(rebuild_dirty(&state.app, -1).await, 1);
        assert_eq!(state.photo_store.search_fts("営業", 10, None).unwrap(), vec![120]);
    }

    /// PA-125: naming a person rebuilds the documents of their photos, and
    /// renaming them again; the photos of other people are not marked.
    #[tokio::test]
    async fn naming_a_person_puts_the_name_in_their_photos_documents() {
        let state = test_state();
        seed_photo_asset(&state, 110, "a.jpg", "image", None);
        seed_photo_asset(&state, 111, "b.jpg", "image", None);
        seed_photo_asset(&state, 112, "c.jpg", "image", None);
        let yamada = state.photo_store.seed_face_for_tests(110, "face_yamada");
        state.photo_store.seed_face_for_tests(111, "face_yamada");
        state.photo_store.seed_face_for_tests(112, "face_other");
        rebuild_dirty(&state.app, -1).await;
        let person = state
            .photo_store
            .create_person("山田".to_string(), Vec::new(), vec![yamada])
            .unwrap();
        assert_eq!(rebuild_dirty(&state.app, -1).await, 2);
        let mut found = state.photo_store.search_fts("山田", 10, None).unwrap();
        found.sort();
        assert_eq!(found, vec![110, 111]);

        state.photo_store.update_person(person.id, Some("佐藤".to_string()), None, None, None).unwrap();
        assert_eq!(rebuild_dirty(&state.app, -1).await, 2);
        assert!(state.photo_store.search_fts("山田", 10, None).unwrap().is_empty());
        assert_eq!(state.photo_store.search_fts("佐藤", 10, None).unwrap().len(), 2);
    }

    #[tokio::test]
    async fn a_collection_of_another_width_refuses_the_vector() {
        // The operator changed the model: fail the job and leave the asset
        // unpublished, so the reconcile retries it once the collection is
        // rebuilt, rather than mixing two spaces in one collection.
        let state = test_state();
        seed_photo_asset(&state, 63, "wide.jpg", "image", None);
        index(&state, 63, vec![0.1, 0.2, 0.3], &[]);
        let index = MemoryIndex::default();
        *index.size.lock() = Some(512);
        let mut worker = worker(index);

        let error = publish_vector(&state.app, &mut worker, 63).await.unwrap_err();

        assert!(error.contains("512"), "{error}");
        assert!(worker.index.points.lock().is_empty());
        assert_eq!(state.photo_store.count_unpublished_clip().unwrap(), 1);
    }
}
