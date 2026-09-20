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
//!   place name, a person getting a name.
//!
//! Both are derived from rows that are already committed, so this runs off a
//! bounded queue rather than the event bus: a dropped job costs a reconcile
//! pass at the next startup, never a lost write. That is the same shape as
//! `photo_similarity_worker`, and the same reason.

use crate::api::ApiState;
use crate::common::{photo_embedding, photo_labels, qdrant};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::sync::mpsc;

pub const PHOTO_SEARCH_INDEX_QUEUE_CAPACITY: usize = 8192;

/// How many assets one reconcile pass picks up. Large enough that a fresh
/// install drains in a few passes, small enough that it cannot monopolise
/// the queue ahead of live edits.
const RECONCILE_BATCH: i64 = 2_000;

/// Labels kept per asset. Three is what the UI shows without the chip row
/// wrapping, and a fourth label is almost always noise.
const LABELS_PER_ASSET: usize = 3;

/// The softmax temperature of the CLIP family. SigLIP exposes its own, but
/// the value only scales the distribution the threshold is applied to, so a
/// constant is honest here and the threshold is the tunable.
const LOGIT_SCALE: f32 = 100.0;

#[derive(Debug, Clone)]
pub enum PhotoSearchIndexJob {
    /// Publish this asset's image vector and rescore its labels. Chains into
    /// `Text` so the labels reach the lexical document.
    Clip { ino: i64 },
    /// Rebuild this asset's lexical document.
    Text { ino: i64 },
    /// Drop everything derived for an asset that no longer exists.
    Delete { ino: i64, file_uuid: String },
}

/// Payload index list for the photo collection. `is_empty` never appears in
/// its ACL filter, because every point here is written by this worker and
/// always carries the two visibility keys.
/// Points per upsert request. A long video can produce thousands; one body
/// carrying all of them is a multi-megabyte JSON the server rejects.
const UPSERT_CHUNK: usize = 256;

const PAYLOAD_INDEXES: &[(&str, &str)] = &[
    ("ino", "integer"),
    ("uuid", "keyword"),
    ("owner_uid", "integer"),
    ("acl_principals", "keyword"),
    ("media_type", "keyword"),
];

/// Per-process state the loop carries between jobs.
struct WorkerState {
    collection: String,
    model: String,
    /// Set once the collection is known to exist with the right dimension.
    collection_ready: bool,
    /// Label prompts encoded in the current model's space, in `LABELS` order.
    label_vectors: Option<Vec<Vec<f32>>>,
    /// Stop retrying the label encode on every single asset when the worker
    /// is unreachable; the next process start tries again.
    label_encode_failed: bool,
    min_prob: f32,
}

pub async fn start_photo_search_index_worker(
    state: Arc<ApiState>,
    mut queue_rx: mpsc::Receiver<PhotoSearchIndexJob>,
    queue_tx: mpsc::Sender<PhotoSearchIndexJob>,
) {
    let mut worker = WorkerState {
        collection: qdrant::photo_collection_name(),
        model: photo_embedding::model_id(),
        collection_ready: false,
        label_vectors: None,
        label_encode_failed: false,
        min_prob: photo_embedding::label_min_prob(),
    };
    tracing::info!(
        collection = %worker.collection,
        model = %worker.model,
        "photo search index worker started"
    );
    reconcile(&state, &queue_tx).await;
    tokio::spawn(follow_photo_events(state.clone(), queue_tx.clone()));
    while let Some(job) = queue_rx.recv().await {
        if let Err(error) = handle(&state, &queue_tx, &mut worker, job.clone()).await {
            tracing::warn!(?job, %error, "photo search index job failed");
        }
    }
}

/// Queue the work the last run did not finish.
///
/// This is not a migration path — there is no old data to carry forward. It
/// recovers two things: jobs dropped because the queue was full, and points
/// lost because the collection was deleted out from under us.
async fn reconcile(state: &Arc<ApiState>, queue_tx: &mpsc::Sender<PhotoSearchIndexJob>) {
    let store = state.photo_store.clone();
    let pending = tokio::task::spawn_blocking(move || {
        (
            store.unpublished_clip_inos(RECONCILE_BATCH).unwrap_or_default(),
            store
                .inos_missing_search_text(RECONCILE_BATCH)
                .unwrap_or_default(),
        )
    })
    .await
    .unwrap_or_default();
    let (clip_inos, text_inos) = pending;
    if clip_inos.is_empty() && text_inos.is_empty() {
        return;
    }
    tracing::info!(
        vectors = clip_inos.len(),
        lexical = text_inos.len(),
        "photo search index reconcile queued"
    );
    for ino in clip_inos {
        let _ = queue_tx.try_send(PhotoSearchIndexJob::Clip { ino });
    }
    for ino in text_inos {
        let _ = queue_tx.try_send(PhotoSearchIndexJob::Text { ino });
    }
}

async fn handle(
    state: &Arc<ApiState>,
    queue_tx: &mpsc::Sender<PhotoSearchIndexJob>,
    worker: &mut WorkerState,
    job: PhotoSearchIndexJob,
) -> Result<(), String> {
    match job {
        PhotoSearchIndexJob::Clip { ino } => {
            publish_vector(state, worker, ino).await?;
            // The labels this just wrote belong in the lexical document.
            let _ = queue_tx.try_send(PhotoSearchIndexJob::Text { ino });
            Ok(())
        }
        PhotoSearchIndexJob::Text { ino } => rebuild_text(state, ino).await,
        PhotoSearchIndexJob::Delete { ino, file_uuid } => {
            forget(state, worker, ino, &file_uuid).await
        }
    }
}

async fn publish_vector(
    state: &Arc<ApiState>,
    worker: &mut WorkerState,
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

    if !worker.collection_ready {
        ensure_collection(state, worker, row.embedding.len()).await?;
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
    // Points from a previous, denser run of the same asset would otherwise
    // linger: the ids are derived from the timestamps, which move.
    qdrant::delete_by_filter(
        &state.ai_client,
        &worker.collection,
        qdrant::match_filter("uuid", Value::String(row.file_uuid.clone())),
    )
    .await?;
    for chunk in points.chunks(UPSERT_CHUNK) {
        qdrant::upsert_points(&state.ai_client, &worker.collection, chunk).await?;
    }

    let store = state.photo_store.clone();
    let model = row.model.clone();
    tokio::task::spawn_blocking(move || store.mark_clip_published(ino, &model))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;

    score_labels(state, worker, ino, &row.embedding).await;
    Ok(())
}

async fn ensure_collection(
    state: &Arc<ApiState>,
    worker: &mut WorkerState,
    dimension: usize,
) -> Result<(), String> {
    match qdrant::collection_vector_size(&state.ai_client, &worker.collection).await? {
        Some(existing) if existing != dimension => {
            // Deliberately fatal for this job rather than dropping the
            // collection: the operator changed the model, and the recovery is
            // "delete the collection and reindex", not a silent rebuild that
            // leaves half the library unsearchable for hours.
            return Err(format!(
                "photo vector collection {} holds {}-dimensional vectors but the model {} produces {}; delete the collection and run a full photo index",
                worker.collection, existing, worker.model, dimension
            ));
        }
        Some(_) => {}
        None => {
            qdrant::ensure_collection(
                &state.ai_client,
                &worker.collection,
                dimension,
                PAYLOAD_INDEXES,
            )
            .await?;
            tracing::info!(
                collection = %worker.collection,
                dimension,
                "created the photo vector collection"
            );
        }
    }
    // Idempotent, and cheap: it is how an index added in a later version
    // reaches a collection created by an earlier one.
    qdrant::ensure_collection(
        &state.ai_client,
        &worker.collection,
        dimension,
        PAYLOAD_INDEXES,
    )
    .await?;
    worker.collection_ready = true;
    Ok(())
}

async fn score_labels(
    state: &Arc<ApiState>,
    worker: &mut WorkerState,
    ino: i64,
    embedding: &[f32],
) {
    if worker.label_vectors.is_none() && !worker.label_encode_failed {
        let multilingual = photo_labels::model_is_multilingual(&worker.model);
        match photo_embedding::encode_texts(state, &photo_labels::prompts(multilingual)).await {
            Ok((_, vectors)) if vectors.iter().all(Option::is_some) => {
                worker.label_vectors =
                    Some(vectors.into_iter().map(Option::unwrap_or_default).collect());
                tracing::info!(
                    count = photo_labels::LABELS.len(),
                    multilingual,
                    "encoded the photo label vocabulary"
                );
            }
            Ok(_) => {
                worker.label_encode_failed = true;
                tracing::warn!("photo label vocabulary encode returned empty vectors");
            }
            Err(error) => {
                worker.label_encode_failed = true;
                tracing::warn!(%error, "photo label vocabulary could not be encoded");
            }
        }
    }
    let Some(label_vectors) = worker.label_vectors.as_ref() else {
        return;
    };
    let scored = photo_labels::score_labels(
        embedding,
        label_vectors,
        LOGIT_SCALE,
        worker.min_prob,
        LABELS_PER_ASSET,
    );
    let owned: Vec<(String, f32)> = scored
        .iter()
        .map(|(key, score)| ((*key).to_string(), *score))
        .collect();
    let store = state.photo_store.clone();
    let write = tokio::task::spawn_blocking(move || {
        let borrowed: Vec<(&str, f32)> = owned
            .iter()
            .map(|(key, score)| (key.as_str(), *score))
            .collect();
        store.replace_asset_labels(ino, &borrowed)
    })
    .await;
    if let Ok(Err(error)) = write {
        tracing::warn!(ino, %error, "photo labels could not be stored");
    }
}

async fn rebuild_text(state: &Arc<ApiState>, ino: i64) -> Result<(), String> {
    let store = state.photo_store.clone();
    tokio::task::spawn_blocking(move || match store.search_text_for_asset(ino) {
        Ok(Some(text)) => store.update_search_text(ino, &text),
        // The asset is gone; the row goes with it.
        Ok(None) => store.delete_search_text(ino),
        Err(error) => Err(error),
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

async fn forget(
    state: &Arc<ApiState>,
    worker: &WorkerState,
    ino: i64,
    file_uuid: &str,
) -> Result<(), String> {
    let store = state.photo_store.clone();
    let sqlite = tokio::task::spawn_blocking(move || {
        let text = store.delete_search_text(ino);
        let labels = store.replace_asset_labels(ino, &[]);
        text.and(labels)
    })
    .await
    .map_err(|error| error.to_string())?;
    // Qdrant is best-effort relative to SQLite: an orphan point is invisible
    // (its asset no longer resolves) where a missing SQLite delete is not.
    let vector = qdrant::delete_by_filter(
        &state.ai_client,
        &worker.collection,
        qdrant::match_filter("uuid", Value::String(file_uuid.to_string())),
    )
    .await;
    sqlite.map_err(|error| error.to_string())?;
    vector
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
fn visibility_payload(state: &Arc<ApiState>, ino: i64) -> (u64, Vec<String>) {
    let Ok(Some(inode)) = state.metadata.get_inode(ino as u64) else {
        return (0, Vec::new());
    };
    let mut principals = Vec::new();
    if inode.mode & 0o400 != 0 {
        principals.push(inode.owner_uid.to_string());
    }
    for (principal, permissions) in &inode.acl.entries {
        if permissions.contains(&crate::common::inode::Permission::Read) {
            principals.push(principal.clone());
        }
    }
    principals.sort();
    principals.dedup();
    (inode.owner_uid as u64, principals)
}

/// Turn the photo events the rest of the backend already emits into index
/// jobs, so the enqueue sites are the events rather than a list of callers
/// that has to be kept complete by hand.
///
/// Derived text that does not emit a photo event — a caption, an OCR layout,
/// a resolved place name — enqueues a `Text` job directly at its write site.
async fn follow_photo_events(state: Arc<ApiState>, queue_tx: mpsc::Sender<PhotoSearchIndexJob>) {
    use crate::common::event::{FsEvent, PhotoEvent};
    let mut events = state.event_tx.subscribe();
    loop {
        match events.recv().await {
            Ok(FsEvent::PhotoUpdate { event }) => match event {
                PhotoEvent::AssetChanged { asset_id, .. } => {
                    // Clip chains into Text, so this covers both halves.
                    let _ = queue_tx.try_send(PhotoSearchIndexJob::Clip { ino: asset_id });
                }
                PhotoEvent::AssetDeleted {
                    asset_id,
                    file_uuid,
                    ..
                } => {
                    let _ = queue_tx.try_send(PhotoSearchIndexJob::Delete {
                        ino: asset_id,
                        file_uuid,
                    });
                }
                PhotoEvent::PeopleChanged {
                    asset_id: Some(asset_id),
                    ..
                } => {
                    let _ = queue_tx.try_send(PhotoSearchIndexJob::Text { ino: asset_id });
                }
                PhotoEvent::AssetsMoved { new_path, .. } => {
                    // The tail of the path is part of the lexical document.
                    let store = state.photo_store.clone();
                    let prefix = new_path.clone();
                    if let Ok(Ok(inos)) = tokio::task::spawn_blocking(move || {
                        store.inos_under_path_prefix(&prefix, RECONCILE_BATCH)
                    })
                    .await
                    {
                        for ino in inos {
                            let _ = queue_tx.try_send(PhotoSearchIndexJob::Text { ino });
                        }
                    }
                }
                _ => {}
            },
            Ok(_) => {}
            // A slow consumer must not end the subscription: the missed
            // events become work the next reconcile finds.
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
        }
    }
}

/// Queue a job, dropping it if the queue is full.
///
/// Dropping is safe by construction: every job type is recomputable from
/// committed rows, and the startup reconcile finds whatever was lost.
pub fn enqueue(state: &ApiState, job: PhotoSearchIndexJob) {
    if state.photo_search_index_tx.try_send(job.clone()).is_err() {
        tracing::debug!(?job, "photo search index queue is full; leaving it to the reconcile");
    }
}
