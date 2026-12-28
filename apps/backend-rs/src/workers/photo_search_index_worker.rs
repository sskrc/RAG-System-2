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
//! Both run off marks, which are rows: the tables mark the files whose points
//! are out of date too (`photo_vector_dirty`), and a mark is taken off only
//! once its work is done. A crash, or a Qdrant that is away, costs a later
//! try and never a lost change (db-redesign-2026-12-28.md D2, D3).

use crate::services::context::AppContext;
use crate::stores::photo_store::{ClipPublishRow, SearchMark, VectorMark};
use crate::common::qdrant;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

/// Quiet time before the full-text index is merged down: the
/// writes merge it a step at a time as they go, and this finishes the job
/// once an import is over, so queries read few segments.
const SEARCH_MERGE_IDLE: Duration = Duration::from_secs(30);

/// Bounded merge steps one idle pass runs at most, each in its own
/// transaction (a few hundred pages: more than an import leaves behind).
const SEARCH_MERGE_IDLE_STEPS: usize = 64;

/// How often the marks are looked at.
const DIRTY_POLL: Duration = Duration::from_secs(1);

/// How long a photo's marks have to be left alone before its document is
/// rebuilt: the writes of one import (the row, the metadata, the caption, the
/// OCR, the faces) come within it, and are answered by one rebuild.
const DIRTY_SETTLE_SECS: i64 = 2;

/// Documents one take rebuilds before the next take.
const DIRTY_BATCH: usize = 200;

/// Marks on the vector collection one round answers, before the documents
/// have their turn.
const VECTOR_BATCH: usize = 50;

/// How long a mark whose work failed waits for its next try.
const RETRY_SECS: i64 = 60;

/// Failures in a row after which the collection is taken to be away, and left
/// alone for a while: [`BACK_OFF_FIRST`], doubled up to [`BACK_OFF_MAX`].
const VECTOR_FAILURES_MAX: u32 = 3;
const BACK_OFF_FIRST: Duration = Duration::from_secs(5);
const BACK_OFF_MAX: Duration = Duration::from_secs(600);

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

/// What the loop carries between rounds.
struct WorkerState<I: PhotoVectorIndex> {
    index: I,
    /// The picture model AI-Router last said; empty until it has.
    model: String,
    /// The collection was looked for, since the start or the last failure.
    collection_seen: bool,
    /// Set once the collection is known to exist with the right dimension.
    collection_ready: bool,
    failures: u32,
    back_off: Duration,
    /// The collection is left alone until then.
    resume_at: Option<std::time::Instant>,
}

impl<I: PhotoVectorIndex> WorkerState<I> {
    fn new(index: I) -> Self {
        Self {
            index,
            model: String::new(),
            collection_seen: false,
            collection_ready: false,
            failures: 0,
            back_off: BACK_OFF_FIRST,
            resume_at: None,
        }
    }

    fn succeeded(&mut self) {
        self.failures = 0;
        self.back_off = BACK_OFF_FIRST;
    }

    /// Leave the collection alone for a while, and look for it again then.
    fn step_back(&mut self) {
        self.failures = 0;
        self.collection_seen = false;
        self.collection_ready = false;
        self.resume_at = Some(std::time::Instant::now() + self.back_off);
        self.back_off = (self.back_off * 2).min(BACK_OFF_MAX);
    }
}

/// Run a store call off the async workers.
async fn stored<T: Send + 'static>(
    state: &AppContext,
    call: impl FnOnce(&crate::stores::photo_store::PhotoStore) -> Result<T, Box<dyn std::error::Error + Send + Sync>> + Send + 'static,
) -> Result<T, String> {
    let store = state.photo_store.clone();
    tokio::task::spawn_blocking(move || call(&store))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

pub async fn start_photo_search_index_worker(state: Arc<AppContext>) {
    let mut worker = WorkerState::new(QdrantPhotoIndex { qdrant: state.qdrant.clone() });
    tracing::info!(
        collection = %worker.index.name(),
        "photo search index worker started"
    );
    configure_search_index(&state).await;
    let mut merged = true;
    let mut last_work = std::time::Instant::now();
    let mut poll = tokio::time::interval(DIRTY_POLL);
    poll.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        poll.tick().await;
        // A full round has more behind it: no wait, but the documents of what
        // is imported meanwhile still get their turn.
        loop {
            let answered = push_vectors(&state, &mut worker).await;
            let rebuilt = rebuild_dirty(&state, DIRTY_SETTLE_SECS).await;
            if answered > 0 || rebuilt > 0 {
                merged = false;
                last_work = std::time::Instant::now();
            }
            if answered < VECTOR_BATCH {
                break;
            }
        }
        if !merged && last_work.elapsed() >= SEARCH_MERGE_IDLE {
            merge_search_index_down(&state).await;
            merged = true;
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

/// Merge the full-text index down after an import has gone quiet, a bounded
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

/// With no collection, no asset is published, whatever the rows say.
///
/// A published asset is not sent again (PA-127), so after the collection was
/// deleted (by hand, or with the Qdrant volume) the rows would keep every
/// vector out of it. Asked before the first round, and again after Qdrant
/// was away.
async fn look_for_collection<I: PhotoVectorIndex>(state: &AppContext, worker: &mut WorkerState<I>) -> Result<(), String> {
    if worker.index.vector_size().await?.is_none() {
        let cleared = stored(state, |store| store.clear_clip_published()).await?;
        if cleared > 0 {
            tracing::warn!(
                collection = %worker.index.name(),
                cleared,
                "photo vector collection is missing; its assets will be published again"
            );
        }
    }
    worker.collection_seen = true;
    Ok(())
}

/// The vectors the router's picture embedding makes are of the model it last
/// said, and only those are published. When it first says one, or another,
/// the vectors passed over until now are marked again.
async fn follow_model<I: PhotoVectorIndex>(state: &AppContext, worker: &mut WorkerState<I>) -> Result<(), String> {
    let Some(model) = state.settings.clip_model().filter(|model| *model != worker.model) else {
        return Ok(());
    };
    stored(state, |store| store.mark_unpublished_vectors()).await?;
    worker.model = model;
    worker.collection_ready = false;
    Ok(())
}

/// Answer the marks on the vector collection that are due, at most
/// [`VECTOR_BATCH`]. How many were looked at.
async fn push_vectors<I: PhotoVectorIndex>(state: &AppContext, worker: &mut WorkerState<I>) -> usize {
    if worker.resume_at.is_some_and(|at| std::time::Instant::now() < at) {
        return 0;
    }
    worker.resume_at = None;
    if !worker.collection_seen {
        if let Err(error) = look_for_collection(state, worker).await {
            tracing::debug!(%error, "photo vector collection could not be asked for");
            worker.step_back();
            return 0;
        }
    }
    let marks = match follow_model(state, worker).await {
        Ok(()) => stored(state, |store| store.due_vector_marks(VECTOR_BATCH)).await,
        Err(error) => Err(error),
    };
    let marks = match marks {
        Ok(marks) => marks,
        Err(error) => {
            tracing::warn!(%error, "could not read the photos whose vectors are out of date");
            return 0;
        }
    };
    let looked_at = marks.len();
    for mark in marks {
        let answered = match answer_vector_mark(state, worker, &mark).await {
            Ok(()) => {
                let done = mark.clone();
                stored(state, move |store| store.settle_vector_mark(&done)).await
            }
            Err(error) => Err(error),
        };
        match answered {
            Ok(()) => worker.succeeded(),
            Err(error) => {
                tracing::warn!(ino = mark.ino, %error, "photo vector update failed; it will be tried again");
                if let Err(error) = stored(state, move |store| store.defer_vector_mark(&mark, RETRY_SECS)).await {
                    tracing::warn!(%error, "could not put off a photo vector update");
                }
                worker.failures += 1;
                if worker.failures >= VECTOR_FAILURES_MAX {
                    worker.step_back();
                    return 0;
                }
            }
        }
    }
    looked_at
}

/// Bring one file's points in line with its rows as they are now: none for a
/// photo that is gone or lost its vector, its readers for one whose vector is
/// there, else the vector itself.
async fn answer_vector_mark<I: PhotoVectorIndex>(
    state: &AppContext,
    worker: &mut WorkerState<I>,
    mark: &VectorMark,
) -> Result<(), String> {
    let ino = mark.ino;
    let row = stored(state, move |store| store.clip_publish_rows(&[ino])).await?.into_iter().next();
    let Some(row) = row.filter(|row| row.file_uuid == mark.file_uuid) else {
        // No collection, no points.
        if !worker.collection_ready && worker.index.vector_size().await?.is_none() {
            return Ok(());
        }
        return worker.index.delete_asset(&mark.file_uuid).await;
    };
    // The published model is cleared whenever a new vector is stored, so one
    // that is set means these points are already there (PA-127). Only the
    // readers can have moved: a file shared later stayed out of the sharee's
    // image search (PA-65).
    if row.published_model.is_some() {
        let (owner_uid, acl_principals) = visibility_payload(state, ino);
        return worker.index.set_visibility(ino, owner_uid, &acl_principals).await;
    }
    publish_vector(state, worker, row).await
}

async fn publish_vector<I: PhotoVectorIndex>(
    state: &AppContext,
    worker: &mut WorkerState<I>,
    row: ClipPublishRow,
) -> Result<(), String> {
    let ino = row.ino;
    if row.model != worker.model {
        // A vector from another model has another dimension, and Qdrant would
        // reject it. The photo index recomputes it, and should its model come
        // back, `follow_model` marks it again.
        tracing::debug!(
            ino,
            stored = %row.model,
            configured = %worker.model,
            "skipping a photo vector produced by a different model"
        );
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
    let frames = stored(state, move |store| store.clip_publish_frames(ino)).await?;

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
    // Points from a previous, denser run of the same asset would otherwise
    // linger: the ids are derived from the timestamps, which move. The row
    // says unpublished until all of this is done, so a failure in between is
    // published again (PA-127).
    worker.index.delete_asset(&row.file_uuid).await?;
    worker.index.upsert(&points).await?;
    stored(state, move |store| store.mark_clip_published(ino, &row.model, &row.embedding)).await?;
    Ok(())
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
/// (`photo_search_dirty`), a batch at a time until every one was looked at
/// once. One that fails keeps its mark, put off for [`RETRY_SECS`], and the
/// rest go on. How many were rebuilt.
async fn rebuild_dirty(state: &AppContext, settle_secs: i64) -> usize {
    let store = state.photo_store.clone();
    tokio::task::spawn_blocking(move || {
        rebuild_marked(&store, settle_secs, |mark| {
            // The asset gone, its row and its mark went with it.
            match store.search_text_for_asset(mark.ino)? {
                Some(text) => store.settle_search_text(mark, &text),
                None => Ok(()),
            }
        })
    })
    .await
    .unwrap_or(0)
}

fn rebuild_marked(
    store: &crate::stores::photo_store::PhotoStore,
    settle_secs: i64,
    rebuild: impl Fn(&SearchMark) -> Result<(), Box<dyn std::error::Error + Send + Sync>>,
) -> usize {
    let mut rebuilt = 0;
    let mut last = None;
    loop {
        let marks = match store.settled_search_dirty(settle_secs, last, DIRTY_BATCH) {
            Ok(marks) => marks,
            Err(error) => {
                tracing::warn!(%error, "could not read the photos whose lexical documents are out of date");
                return rebuilt;
            }
        };
        if marks.is_empty() {
            return rebuilt;
        }
        for mark in &marks {
            match rebuild(mark) {
                Ok(()) => rebuilt += 1,
                Err(error) => {
                    tracing::warn!(ino = mark.ino, %error, "photo lexical document rebuild failed; it will be tried again");
                    if let Err(error) = store.defer_search_mark(mark, RETRY_SECS) {
                        tracing::warn!(%error, "could not put off a lexical document");
                    }
                }
            }
        }
        last = marks.last().copied();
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
        /// Every request fails.
        away: Mutex<bool>,
    }

    #[async_trait::async_trait]
    impl PhotoVectorIndex for MemoryIndex {
        async fn vector_size(&self) -> Result<Option<usize>, String> {
            if *self.away.lock() {
                return Err("away".to_string());
            }
            Ok(*self.size.lock())
        }

        async fn ensure(&self, dimension: usize) -> Result<(), String> {
            self.size.lock().get_or_insert(dimension);
            Ok(())
        }

        async fn delete_asset(&self, file_uuid: &str) -> Result<(), String> {
            if *self.away.lock() {
                return Err("away".to_string());
            }
            self.points
                .lock()
                .retain(|_, point| point["payload"]["uuid"] != file_uuid);
            Ok(())
        }

        async fn upsert(&self, points: &[Value]) -> Result<(), String> {
            if *self.away.lock() || std::mem::take(&mut *self.fail_upsert.lock()) {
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
            if *self.away.lock() {
                return Err("away".to_string());
            }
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
        WorkerState::new(index)
    }

    /// Answer every mark that is due.
    async fn push(state: &Arc<crate::api::ApiState>, worker: &mut WorkerState<MemoryIndex>) {
        while push_vectors(&state.app, worker).await > 0 {}
    }

    /// The marks waiting, due or put off: `(ino, due)`.
    fn waiting(state: &Arc<crate::api::ApiState>) -> Vec<(i64, bool)> {
        let conn = state.photo_store.test_db().reader();
        let mut stmt = conn.prepare("SELECT ino, marked_at <= unixepoch() FROM photo_vector_dirty ORDER BY ino").unwrap();
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        rows.collect::<Result<_, _>>().unwrap()
    }

    /// Let what was put off be tried now.
    fn try_again_now(state: &Arc<crate::api::ApiState>, worker: &mut WorkerState<MemoryIndex>) {
        state.photo_store.test_db().writer().execute("UPDATE photo_vector_dirty SET marked_at = 0", []).unwrap();
        worker.resume_at = None;
    }

    fn share_with_2000(state: &Arc<crate::api::ApiState>, ino: u64) {
        let mut acl = crate::common::inode::Acl::default();
        acl.entries.insert("2000".to_string(), [crate::common::inode::Permission::Read].into_iter().collect());
        let update = crate::common::metadata::InodeUpdate { acl: Some(acl), ..Default::default() };
        assert!(state.metadata.update_inode(ino, &update).unwrap());
    }

    fn principals(worker: &WorkerState<MemoryIndex>) -> Value {
        worker.index.points.lock().values().next().unwrap()["payload"]["acl_principals"].clone()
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
                    source_version: None,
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

        push(&state, &mut worker).await;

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
        push(&state, &mut worker).await;
        assert_eq!(worker.index.frames_of("uuid-61"), vec![Some(0), Some(5_000), Some(9_000)]);

        index(&state, 61, vec![0.5, 0.5], &[0, 7_000]);
        push(&state, &mut worker).await;
        assert_eq!(worker.index.frames_of("uuid-61"), vec![Some(0), Some(7_000)]);
    }

    /// The file goes: its lexical row with it, its points by the mark it leaves.
    #[tokio::test]
    async fn a_deleted_photo_leaves_no_points_and_no_lexical_row() {
        let state = test_state();
        seed_photo_asset(&state, 62, "gone.jpg", "image", Some("松島"));
        index(&state, 62, vec![1.0, 0.0], &[]);
        let mut worker = worker(MemoryIndex::default());
        push(&state, &mut worker).await;
        assert_eq!(state.photo_store.search_fts("松島", 10, None).unwrap(), vec![62]);

        state.metadata.remove_inode(62).unwrap();
        assert!(state.photo_store.search_fts("松島", 10, None).unwrap().is_empty());
        push(&state, &mut worker).await;
        assert!(worker.index.frames_of("uuid-62").is_empty());
    }

    /// PA-127: a mark on an asset whose vector is already there sends no
    /// vector; a new vector is sent; a send that fails half-way keeps its
    /// mark and is tried again.
    #[tokio::test]
    async fn a_published_vector_is_not_sent_again_until_it_changes() {
        let state = test_state();
        seed_photo_asset(&state, 64, "same.mp4", "video", None);
        index(&state, 64, vec![0.5, 0.5], &[0, 5_000]);
        let mut worker = worker(MemoryIndex::default());
        push(&state, &mut worker).await;
        assert_eq!(*worker.index.upserts.lock(), 1);

        share_with_2000(&state, 64);
        push(&state, &mut worker).await;
        assert_eq!(*worker.index.upserts.lock(), 1, "nothing changed, nothing sent");

        index(&state, 64, vec![0.6, 0.4], &[0, 7_000]);
        *worker.index.fail_upsert.lock() = true;
        push(&state, &mut worker).await;
        assert_eq!(waiting(&state), vec![(64, false)], "put off, not lost");
        assert_eq!(state.photo_store.count_unpublished_clip().unwrap(), 1);

        try_again_now(&state, &mut worker);
        push(&state, &mut worker).await;
        assert_eq!(*worker.index.upserts.lock(), 2);
        assert_eq!(worker.index.frames_of("uuid-64"), vec![Some(0), Some(7_000)]);
        assert_eq!(state.photo_store.count_unpublished_clip().unwrap(), 0);
    }

    /// PA-127: a deleted collection takes the published marks with it, so
    /// every vector is sent again.
    #[tokio::test]
    async fn a_lost_collection_unmarks_every_asset() {
        let state = test_state();
        seed_photo_asset(&state, 65, "a.jpg", "image", None);
        index(&state, 65, vec![0.1, 0.9], &[]);
        let mut worker = worker(MemoryIndex::default());
        push(&state, &mut worker).await;
        assert_eq!(state.photo_store.count_unpublished_clip().unwrap(), 0);

        look_for_collection(&state.app, &mut worker).await.unwrap();
        assert_eq!(state.photo_store.count_unpublished_clip().unwrap(), 0, "it is still there");

        *worker.index.size.lock() = None;
        look_for_collection(&state.app, &mut worker).await.unwrap();
        assert_eq!(state.photo_store.count_unpublished_clip().unwrap(), 1);
        assert_eq!(waiting(&state), vec![(65, true)]);
    }

    /// PA-65: sharing a photo after its vector was published reaches the
    /// points, so the sharee's image search no longer filters it out.
    #[tokio::test]
    async fn an_acl_change_rewrites_the_visibility_of_the_points() {
        let state = test_state();
        seed_photo_asset(&state, 66, "shared.jpg", "image", None);
        index(&state, 66, vec![0.3, 0.7], &[]);
        let mut worker = worker(MemoryIndex::default());
        push(&state, &mut worker).await;
        assert_eq!(principals(&worker), json!(["1000"]));

        share_with_2000(&state, 66);
        push(&state, &mut worker).await;
        assert_eq!(principals(&worker), json!(["1000", "2000"]));
        assert_eq!(*worker.index.upserts.lock(), 1, "the vector itself is not sent again");

        // chown, and an entry taken away, reach them too; a mode does not.
        let owner = crate::common::metadata::InodeUpdate { owner_uid: Some(3000), ..Default::default() };
        assert!(state.metadata.update_inode(66, &owner).unwrap());
        push(&state, &mut worker).await;
        assert_eq!(principals(&worker), json!(["2000", "3000"]));
        let none = crate::common::metadata::InodeUpdate { acl: Some(Default::default()), ..Default::default() };
        assert!(state.metadata.update_inode(66, &none).unwrap());
        push(&state, &mut worker).await;
        assert_eq!(principals(&worker), json!(["3000"]));
        let mode = crate::common::metadata::InodeUpdate { mode: Some(0o600), ..Default::default() };
        assert!(state.metadata.update_inode(66, &mode).unwrap());
        assert!(waiting(&state).is_empty());

        // An asset with no vector has nothing to rewrite.
        seed_photo_asset(&state, 67, "unpublished.jpg", "image", None);
        share_with_2000(&state, 67);
        assert!(waiting(&state).is_empty());
    }

    /// db-redesign-2026-12-28.md D2: with the collection away, what changed
    /// waits in the database; the worker leaves it alone for a while, and a
    /// worker started later answers all of it.
    #[tokio::test]
    async fn what_changes_while_the_collection_is_away_waits_for_it() {
        let state = test_state();
        let inos = [70, 71, 72, 73];
        for ino in inos {
            seed_photo_asset(&state, ino, &format!("p{ino}.jpg"), "image", None);
            index(&state, ino as i64, vec![0.3, 0.7], &[]);
        }
        let mut away = worker(MemoryIndex::default());
        push(&state, &mut away).await;
        share_with_2000(&state, 70);
        state.metadata.remove_inode(71).unwrap();
        index(&state, 72, vec![0.9, 0.1], &[]);
        share_with_2000(&state, 73);
        *away.index.away.lock() = true;
        push(&state, &mut away).await;
        assert!(away.resume_at.is_some(), "three failures in a row");
        assert_eq!(waiting(&state).len(), 4);
        *away.index.away.lock() = false;
        push(&state, &mut away).await;
        assert_eq!(waiting(&state).len(), 4, "left alone for now");

        let mut restarted = worker(away.index);
        try_again_now(&state, &mut restarted);
        push(&state, &mut restarted).await;
        assert!(waiting(&state).is_empty());
        assert!(restarted.index.frames_of("uuid-71").is_empty(), "the deleted one's points are gone");
        assert_eq!(state.photo_store.count_unpublished_clip().unwrap(), 0);
        let points = restarted.index.points.lock();
        for uuid in ["uuid-70", "uuid-73"] {
            let point = points.values().find(|point| point["payload"]["uuid"] == uuid).unwrap();
            assert_eq!(point["payload"]["acl_principals"], json!(["1000", "2000"]));
        }
    }

    /// A photo changed again while its points were being written keeps the
    /// later change's mark.
    #[tokio::test]
    async fn a_mark_put_on_meanwhile_is_not_taken_off() {
        let state = test_state();
        seed_photo_asset(&state, 74, "a.jpg", "image", None);
        index(&state, 74, vec![0.3, 0.7], &[]);
        let read = state.photo_store.due_vector_marks(10).unwrap();
        assert_eq!(read.len(), 1);
        share_with_2000(&state, 74);
        state.photo_store.settle_vector_mark(&read[0]).unwrap();
        assert_eq!(waiting(&state), vec![(74, true)]);
    }

    /// A vector of a model the router does not run waits for its model.
    #[tokio::test]
    async fn vectors_wait_for_their_model() {
        let state = test_state();
        seed_photo_asset(&state, 75, "a.jpg", "image", None);
        index(&state, 75, vec![0.3, 0.7], &[]);
        state.settings.set_clip_model("other/model".to_string());
        let mut worker = worker(MemoryIndex::default());
        push(&state, &mut worker).await;
        assert!(worker.index.points.lock().is_empty());
        assert!(waiting(&state).is_empty());
        state.settings.set_clip_model(photo_embedding::TEST_MODEL.to_string());
        push(&state, &mut worker).await;
        assert_eq!(worker.index.frames_of("uuid-75"), vec![None]);
    }

    /// db-redesign-2026-12-28.md D3: a document that cannot be built keeps its
    /// mark, put off, and costs the others nothing; one marked again while it
    /// was built keeps the later mark.
    #[tokio::test]
    async fn a_failed_document_keeps_its_mark_and_the_rest_go_on() {
        let state = test_state();
        for ino in [80, 81, 82] {
            seed_photo_asset(&state, ino, &format!("p{ino}.jpg"), "image", None);
        }
        let store = &state.photo_store;
        let tried = Mutex::new(Vec::new());
        let rebuilt = rebuild_marked(store, -1, |mark| {
            tried.lock().push(mark.ino);
            match mark.ino {
                80 => Err("unreadable".into()),
                81 => {
                    store.test_db().writer().execute("UPDATE inode_paths SET path = path WHERE ino = 81", [])?;
                    store.settle_search_text(mark, "text")
                }
                _ => store.settle_search_text(mark, "text"),
            }
        });
        let tried = tried.into_inner();
        // 81 is marked again as it is written, and looked at once more when the second turns meanwhile.
        assert_eq!(rebuilt, tried.len() - 1, "{tried:?}");
        assert_eq!(tried.iter().filter(|ino| **ino == 80).count(), 1, "{tried:?}");
        let left = |settle| store.settled_search_dirty(settle, None, 10).unwrap().iter().map(|mark| mark.ino).collect::<Vec<_>>();
        assert_eq!(left(-1), vec![81]);
        assert_eq!(left(-RETRY_SECS), vec![81, 80], "the failed one waits its turn");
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
        assert!(rebuild_dirty(&state.app, -1).await >= 4);
        assert!(store.settled_search_dirty(-1, None, 100).unwrap().is_empty());

        state.metadata.rename_entry(1, "旅行[2024]", 1, "京都2025").unwrap();
        // Not yet settled: the marks wait.
        assert!(store.settled_search_dirty(DIRTY_SETTLE_SECS, None, 100).unwrap().is_empty());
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
        // The operator changed the model: leave the asset unpublished and its
        // mark on, to be tried again once the collection is rebuilt, rather
        // than mixing two spaces in one collection.
        let state = test_state();
        seed_photo_asset(&state, 63, "wide.jpg", "image", None);
        index(&state, 63, vec![0.1, 0.2, 0.3], &[]);
        let index = MemoryIndex::default();
        *index.size.lock() = Some(512);
        let mut worker = worker(index);

        push(&state, &mut worker).await;

        assert_eq!(waiting(&state), vec![(63, false)]);
        assert!(worker.index.points.lock().is_empty());
        assert_eq!(state.photo_store.count_unpublished_clip().unwrap(), 1);
    }
}
