use crate::services::task_queue::protocol::{
    path as task_path, Ack, AckStatus, ChildResult, ClaimAnswer, ClaimRequest, CompleteChildRequest, CompleteRequest,
    Depth, DepthRequest, FailRequest, HeartbeatRequest, QueueClient, QueueResult, ReleaseRequest, ResetWorkerRequest, SpawnChildrenRequest,
    WaitAnswer, WaitRequest,
};
use crate::common::media_types;
use crate::common::video_frames::FrameSource;
use crate::stores::task_kind::{
    RagDeletePayload, RagFilePayload, RagStagePayload, Stage, StageFailure, StageMedia, TaskKind,
};
use crate::stores::task_kind::Task;
use futures::StreamExt;
use image::ImageFormat;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::io::Cursor;
use crate::common::transcription::TranscriptionResult;
use std::path::Path;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::fs;
use tokio::io::AsyncWriteExt;
use uuid::Uuid;


mod config;
mod child;
mod backend;
mod embedding;
mod whisper;
mod captions;
mod ocr;
mod units;
mod video;
mod ingestion;
mod stages;
mod plan;
mod stage_output;

// Private glob imports rather than re-exports: every submodule's
// `use super::*` picks these back up, so the modules call each other
// exactly as they did when this was one file, without widening anything
// beyond `rag_index_worker`.
use config::*;
use backend::*;
use embedding::*;
use crate::common::qdrant::Qdrant;
use whisper::*;
use captions::*;
use ocr::*;
use units::*;
use video::*;
use ingestion::*;
use stages::*;
use crate::workers::stage_batch::{claim_now, LeaseKeeper, StageRunner, BLOCKED_RETRY, UNREACHABLE_RELEASE_DELAY_SECONDS};
use plan::*;
use stage_output::*;

// Called first thing by the worker's binary (security-review-2026-10-06.md
// SR-38).
pub use child::forbid_inspection;


/// Stable identity of this worker (also the queue-slot holder). Stable
/// across restarts so a new incarnation can reclaim its predecessor's tasks
/// and slots immediately; override with RAG_WORKER_ID when running several
/// index workers against one backend.
fn worker_identity() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| env_string("RAG_WORKER_ID", "rag-index-worker"))
        .as_str()
}

enum CoordinationOutcome {
    /// Done: whether it worked, and the ack that says what it did (the
    /// content version the file had when read, for `rag_index_state`).
    Finalized { success: bool, ack: Ack },
    SpawnedChildren,
    /// The embedding could not be made because AI-Router has no room for its
    /// model now: the task goes back to the queue, its attempt unspent.
    WaitsForRoom,
}

impl CoordinationOutcome {
    fn failed() -> Self {
        Self::Finalized { success: false, ack: Ack::OK }
    }

    fn finished(success: bool, status: AckStatus, indexed: Indexed, frames: Option<FrameSource>) -> Self {
        Self::Finalized { success, ack: Ack { status, indexed_version: indexed.version, frames, unserved: indexed.unserved } }
    }
}

/// What a run of `process_ingestion` read and left out, for its ack.
#[derive(Default)]
pub(super) struct Indexed {
    /// The file's content version as it was read.
    pub(super) version: Option<u64>,
    /// The stages the file was asked for that no row served.
    pub(super) unserved: Vec<Stage>,
    /// The embedding got no window (AI-Router has no room for its model) or the
    /// worker is stopping: the task is given back, not failed.
    pub(super) waits_for_room: bool,
}

fn child_task(parent: &Task, stage: Stage, payload: &RagStagePayload) -> Task {
    Task::new(TaskKind::Stage(stage), format!("{}-{}", parent.id, stage), payload)
}

/// Phase 1: classify the file and fan out per-model child tasks (ollama /
/// yomitoku / whisper). Phase 2 (when child results exist): finalize with
/// the collected results — chunking, embedding and the Qdrant upsert, which
/// need the embedding model, loaded like any other: while another model holds
/// the room, AI-Router gives no window, and the file waits in the queue
/// (index-waits-for-the-window-2026-11-15.md).
async fn coordinate_or_finalize(
    config: &RuntimeConfig,
    backend: &BackendClient,
    qdrant: &Qdrant,
    task: &Task,
    remote_flags: &RemoteFlags,
) -> CoordinationOutcome {
    // AI processing is off: index nothing, and record nothing. Completing
    // this as indexed stamped `ok` with the current fingerprint, so the file
    // stayed out of the index after it was turned back on (PA-36).
    let file = match task.payload::<RagFilePayload>() {
        Ok(file) => file,
        Err(error) => {
            tracing::error!(task_id = task.id, %error, "RAG index worker cannot read a task");
            return CoordinationOutcome::failed();
        }
    };
    if !remote_flags.settings.ai_processing_enabled {
        log_index_event(
            backend,
            "SKIP",
            Some(&file.uuid),
            Some(&file.filename),
            None,
            Some(&task.id),
            None,
            0,
            Some("ai_processing_enabled=false; not recorded as indexed"),
        )
        .await;
        return CoordinationOutcome::finished(true, AckStatus::Skipped, Indexed::default(), None);
    }

    let results = backend.child_results(&task.id).await.unwrap_or_default();
    let mut pre = (!results.is_empty()).then(|| stage_results(results));
    // The children read bytes the file no longer has (it was written while
    // they ran): nothing of theirs is persisted or acked as current; phase 1
    // below spawns them again for the new content (PA-35).
    if let Some(analyzed) = pre.as_ref().and_then(|pre| pre.analyzed_version) {
        if let Ok(Some(live)) = backend.resolve_virtual_metadata(&file.uuid).await {
            if live.content_version != analyzed {
                tracing::info!(
                    task_id = task.id,
                    "RAG index worker: the file changed while its children ran; analysing it again"
                );
                pre = None;
            }
        }
    }
    if let Some(pre) = pre {
        let partial = !pre.failures.is_empty();
        if partial {
            tracing::warn!(
                task_id = task.id,
                failures = %pre.failures.join("; "),
                "RAG index worker finalizing with failed stages; recorded as partial"
            );
        }
        // What the index now holds of a video's frames, for
        // `rag_index_state.frames`: the captions this run made or replayed.
        let frames = pre.video.as_ref().and_then(|video| video.frame_source);
        let mut indexed = Indexed::default();
        let success = process_ingestion(
            config,
            backend,
            qdrant,
            task,
            remote_flags,
            Some(pre),
            &mut indexed,
        )
        .await;
        if indexed.waits_for_room {
            return CoordinationOutcome::WaitsForRoom;
        }
        let status = if partial { AckStatus::Partial } else { AckStatus::Ok };
        return CoordinationOutcome::finished(success, status, indexed, frames);
    }

    // Phase 1: decide which models this file needs.
    let mut children: Vec<Task> = Vec::new();
    if remote_flags.settings.ai_processing_enabled {
        let file_uuid = file.uuid.as_str();
        {
            if let Ok(Some(resolved)) = backend.resolve_virtual_metadata(file_uuid).await {
                // The bytes are the ones the last successful run indexed:
                // spawn nothing, and let process_ingestion's own freshness
                // check SKIP it (PA-93). Spawning here ran the vision model
                // and OCR only for phase 2 to throw the result away.
                if resolved.is_indexed_and_current(&remote_flags.stages) && !file.force {
                    return finalize_without_children(config, backend, qdrant, task, remote_flags).await;
                }
                let plan = IndexPlan::for_file(backend, file_uuid, &resolved.filename, &remote_flags.stages).await;
                if let Some(media) = plan.class.stage_media() {
                    // The bytes the children will read are the ones this
                    // fingerprint describes; phase 2 checks it (PA-35).
                    let staged = RagStagePayload {
                        file: RagFilePayload {
                            uuid: file.uuid.clone(),
                            filename: resolved.filename.clone(),
                            path: resolved.path.clone(),
                            force: file.force,
                        },
                        media,
                        analyzed_version: resolved.content_version,
                    };
                    children = plan.stages.iter().map(|&stage| child_task(task, stage, &staged)).collect();
                }
            }
        }
    }

    if children.is_empty() {
        return finalize_without_children(config, backend, qdrant, task, remote_flags).await;
    }

    match backend.spawn_children(&task.id, &children).await {
        Ok(()) => CoordinationOutcome::SpawnedChildren,
        // The models run only in the child tasks, which hold the GPU slot
        // and count their attempts. Running them here instead, as this
        // used to, had neither: the parent fails and is retried, and is
        // parked like any other once out of attempts (AR-44).
        Err(error) => {
            tracing::warn!(
                task_id = task.id,
                %error,
                "RAG index worker failed to spawn children; the task is retried"
            );
            CoordinationOutcome::failed()
        }
    }
}

/// Index the file with no stage to wait for: its plan has none, or its
/// bytes are the ones last indexed (and phase 2 skips it).
async fn finalize_without_children(
    config: &RuntimeConfig,
    backend: &BackendClient,
    qdrant: &Qdrant,
    task: &Task,
    remote_flags: &RemoteFlags,
) -> CoordinationOutcome {
    let mut indexed = Indexed::default();
    let success = process_ingestion(
        config,
        backend,
        qdrant,
        task,
        remote_flags,
        None,
        &mut indexed,
    )
    .await;
    if indexed.waits_for_room {
        return CoordinationOutcome::WaitsForRoom;
    }
    CoordinationOutcome::finished(success, AckStatus::Ok, indexed, None)
}

/// The payload of a stage child, or `None` once the task has been failed for
/// one this build cannot read: it would fail the same way every time.
async fn stage_payload(backend: &BackendClient, task: &Task) -> Option<RagStagePayload> {
    match task.payload::<RagStagePayload>() {
        Ok(payload) => Some(payload),
        Err(error) => {
            tracing::error!(task_id = task.id, %error, "RAG index worker cannot read a stage task");
            let _ = backend.fail(&task.id, &StageFailure::processing(error), false).await;
            None
        }
    }
}


/// The index worker's scratch directory (`$RAG_DATA_DIR/tmp/index`):
/// downloaded media and document workspaces, on the data disk rather than
/// the RAM-backed /tmp (PA-103).
pub(super) const WORK_KIND: &str = "index";

/// タスクを attempt 消費なしでキューへ返す。サービスが到達不能な間は
/// 空結果で完了させず、仕事をそのまま保存して復帰を待つ。
async fn release_batch(backend: &BackendClient, tasks: &[Task], reason: &str) {
    let ids: Vec<String> = tasks.iter().map(|task| task.id.clone()).collect();
    if let Err(error) = backend.release(&ids, UNREACHABLE_RELEASE_DELAY_SECONDS).await {
        tracing::error!(%error, "RAG index worker failed to release its tasks");
    }
    tracing::warn!(
        released = tasks.len(),
        reason,
        "RAG index worker released tasks back to the queue"
    );
}

/// A rename or a move: update the stored name and path, and re-embed the one
/// unit that carries the name. No model runs here — that is the whole point:
/// re-indexing a two-hour video because someone renamed
/// it used to re-run whisper and every frame caption.
async fn process_repath(
    config: &RuntimeConfig,
    backend: &BackendClient,
    qdrant: &Qdrant,
    task: &Task,
) -> bool {
    let task_id = task.id.as_str();
    let file = match task.payload::<RagFilePayload>() {
        Ok(file) => file,
        Err(error) => {
            log_index_event(backend, "ERROR", None, None, None, Some(task_id), Some("repath"), 1, Some(&error)).await;
            return false;
        }
    };
    let file_uuid = file.uuid.as_str();

    // The name in the payload can already be stale (two renames in a row),
    // so the backend is the authority for where the file is *now*.
    let resolved = match backend.resolve_virtual_metadata(file_uuid).await {
        Ok(Some(resolved)) => resolved,
        Ok(None) => {
            log_index_event(
                backend,
                "SKIPPED",
                Some(file_uuid),
                None,
                None,
                Some(task_id),
                Some("repath"),
                0,
                Some("file no longer exists; rag_delete will clean up"),
            )
            .await;
            return true;
        }
        Err(error) => {
            log_index_event(
                backend,
                "ERROR",
                Some(file_uuid),
                None,
                None,
                Some(task_id),
                Some("repath"),
                1,
                Some(&error),
            )
            .await;
            return false;
        }
    };
    let filename = resolved.filename.clone();
    let path = resolved.path.clone();

    // Same payload-update path serves renames and ACL changes: both leave the
    // vectors alone.
    if let Err(error) = qdrant
        .set_file_payload(
            file_uuid,
            &json!({
                "filename": filename.clone(),
                "path": path.clone(),
                "owner_uid": resolved.owner_uid,
                "acl_principals": resolved.acl_principals.clone(),
            }),
        )
        .await
    {
        log_index_event(
            backend,
            "ERROR",
            Some(file_uuid),
            Some(&filename),
            Some(&path),
            Some(task_id),
            Some("repath"),
            1,
            Some(&error),
        )
        .await;
        return false;
    }

    // Refreshing the name-bearing unit's vector is a best-effort extra: the
    // payload is already correct, and search projects the current name and
    // path over the payload anyway. A missing embedding server must not make
    // renames pile up retries.
    let refreshed = match refresh_metadata_unit_vectors(config, backend, qdrant, file_uuid, &filename, &path).await {
        Ok(count) => count,
        Err(error) => {
            tracing::warn!(uuid = file_uuid, %error, "RAG repath: vector refresh skipped");
            0
        }
    };

    log_index_event(
        backend,
        "REPATH",
        Some(file_uuid),
        Some(&filename),
        Some(&path),
        Some(task_id),
        Some("repath"),
        0,
        Some(&format!("payload updated; metadata units re-embedded={refreshed}")),
    )
    .await;
    true
}

/// Re-embed the `metadata` units of `file_uuid` against the new name.
async fn refresh_metadata_unit_vectors(
    config: &RuntimeConfig,
    backend: &BackendClient,
    qdrant: &Qdrant,
    file_uuid: &str,
    filename: &str,
    path: &str,
) -> Result<usize, String> {
    let points = qdrant.file_points(file_uuid).await?;
    let mut updated = Vec::new();
    for point in points {
        let Some(payload) = point.get("payload").and_then(Value::as_object) else {
            continue;
        };
        if payload.get("unit_type").and_then(Value::as_str) != Some("metadata") {
            continue;
        }
        let Some(id) = point.get("id").cloned().filter(|id| !id.is_null()) else {
            continue;
        };
        let modality = payload
            .get("modality")
            .and_then(Value::as_str)
            .unwrap_or("file");
        let unit = build_path_only_unit(filename, Some(path), modality);
        let text = unit_embedding_text(&unit, filename, Some(path));
        let vector = config
            .embedding
            .embed_texts_if_room(&[text])
            .await
            .map_err(|error| error.to_string())?
            .into_iter()
            .next()
            .ok_or_else(|| "embedding server returned no vector".to_string())?;
        let mut payload = payload.clone();
        payload.insert("filename".to_string(), Value::String(filename.to_string()));
        payload.insert("path".to_string(), Value::String(path.to_string()));
        payload.insert(
            "source_text".to_string(),
            Value::String(trim_for_payload(&unit.source_text, TEXT_PAYLOAD_TRIM_LIMIT)),
        );
        payload.insert(
            "display_text".to_string(),
            Value::String(trim_for_payload(&unit.display_text, TEXT_PAYLOAD_TRIM_LIMIT)),
        );
        payload.insert(
            "summary".to_string(),
            Value::String(trim_for_payload(&unit.summary, 1000)),
        );
        payload.insert(
            "search_text".to_string(),
            Value::String(trim_for_payload(&unit.search_text, TEXT_PAYLOAD_TRIM_LIMIT)),
        );
        updated.push(json!({ "id": id, "vector": vector, "payload": payload }));
    }
    let count = updated.len();
    if !updated.is_empty() {
        qdrant.upsert_points(qdrant.rag_collection(), &updated).await?;
        // The unit that carries the name has its words in the lexical index too.
        let words: Vec<Value> = updated
            .iter()
            .filter_map(|point| {
                let payload = point.get("payload")?;
                Some(json!({
                    "unit_index": payload.get("unit_index")?.as_i64()?,
                    "unit_type": "metadata",
                    "modality": payload.get("modality").and_then(Value::as_str).unwrap_or("file"),
                    "text": payload.get("search_text").and_then(Value::as_str).unwrap_or_default(),
                }))
            })
            .collect();
        if !words.is_empty() {
            match backend.post_json(&format!("files/{file_uuid}/lexical"), &json!({ "units": words, "replace_all": false }), Duration::from_secs(30)).await {
                Ok(_) => {}
                Err(error) if error.contains("HTTP 404") => {}
                Err(error) => return Err(error),
            }
        }
    }
    Ok(count)
}

async fn process_deletion(backend: &BackendClient, qdrant: &Qdrant, task: &Task) -> bool {
    let task_id = task.id.as_str();
    let deleted = match task.payload::<RagDeletePayload>() {
        Ok(deleted) => deleted,
        Err(error) => {
            log_index_event(backend, "ERROR", None, None, None, Some(task_id), Some("delete"), 1, Some(&error)).await;
            return false;
        }
    };
    let file_uuid = deleted.uuid.as_str();

    log_index_event(
        backend,
        "START",
        Some(file_uuid),
        None,
        None,
        Some(task_id),
        Some("delete"),
        0,
        None,
    )
    .await;
    if let Err(error) = qdrant.delete_file_points(file_uuid).await {
        log_index_event(
            backend,
            "ERROR",
            Some(file_uuid),
            None,
            None,
            Some(task_id),
            Some("delete"),
            1,
            Some(&error),
        )
        .await;
        return false;
    }
    // Their words go with the vectors.
    let words = match backend.request(reqwest::Method::DELETE, &format!("files/{file_uuid}/lexical")) {
        Ok(request) => request.timeout(Duration::from_secs(30)).send().await.map_err(|error| error.to_string()).and_then(|response| {
            if response.status().is_success() { Ok(()) } else { Err(format!("DELETE files/{file_uuid}/lexical failed: HTTP {}", response.status())) }
        }),
        Err(error) => Err(error),
    };
    if let Err(error) = words {
        log_index_event(backend, "ERROR", Some(file_uuid), None, None, Some(task_id), Some("delete"), 1, Some(&error)).await;
        return false;
    }
    log_index_event(
        backend,
        "DELETE",
        Some(file_uuid),
        None,
        None,
        Some(task_id),
        Some("delete"),
        0,
        Some("deleted existing qdrant units"),
    )
    .await;
    true
}

/// Repath tasks one round of the loop takes before the index queue gets its
/// turn (security-review-2026-10-06.md SR-36).
const REPATH_PER_TURN: usize = 32;

/// Delete tasks one claim takes; the loop claims again until the queue is
/// empty.
const DELETE_BATCH: usize = 64;

// Long enough to cover a whole stage-major batch (video transcription
// included); a background heartbeat renews it, and it expires on crash
// so tasks are redelivered.
const TASK_LEASE_SECONDS: u64 = 3600;
const DELETE_LEASE_SECONDS: u64 = 600;
const IDLE_POLL_SECONDS: u64 = 2;
// How long the server may hold an idle wait open (at most
// `protocol::MAX_WAIT_SECONDS`).
const IDLE_WAIT_SECONDS: u64 = crate::services::task_queue::protocol::MAX_WAIT_SECONDS;

pub async fn run() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    // Downloads a previous run was killed in the middle of.
    crate::common::scratch::clear_work_dir(WORK_KIND);
    let config = RuntimeConfig::from_env()?;
    // The full token goes to our own backend only: its API client, and its
    // media-job gate (`Clients::backend`).
    // ffmpeg and ImageMagick wait in the backend's queue, behind the jobs a
    // user is waiting for; a gate of this process's own knew nothing of
    // them (PA-203).
    // Both send nothing to a loopback listener that is not root's: the port
    // is free while the backend restarts, and the token is a key to every
    // user (SE-80).
    crate::common::arbiter::media::use_backend_gate(
        config.internal_api_url.clone(),
        config.clients.backend.clone(),
        Some(crate::common::loopback_owner::BACKEND_UID),
    );
    let backend = BackendClient::new(config.internal_api_url.clone(), config.clients.backend.clone())
        .requiring_listener_owner(crate::common::loopback_owner::BACKEND_UID);
    config.embedding.attach(backend.clone());
    let qdrant = Qdrant::from_env(config.clients.support.clone());
    qdrant
        .ensure_collection(qdrant.rag_collection(), config.vector_size, crate::common::qdrant::RAG_PAYLOAD_INDEXES)
        .await?;

    let mut remote_flags = RemoteFlags::default();
    let mut last_remote_refresh = Instant::now()
        .checked_sub(Duration::from_secs(config.remote_config_refresh_seconds))
        .unwrap_or_else(Instant::now);

    tracing::info!(
        queues = %format!("{DELETE_QUEUE_NAME}, {REPATH_QUEUE_NAME}, {INDEX_QUEUE_NAME}"),
        "RAG index worker started"
    );

    let worker_id = worker_identity().to_string();
    reset_worker_at_start(&backend, &worker_id).await;
    give_back_on_stop(&config, &backend, &worker_id);

    // The backend's queue, for the batches that outlive a pass.
    let queue: std::sync::Arc<dyn QueueClient> = std::sync::Arc::new(backend.clone());
    // The batches in flight and the groups they hold outlive one pass of
    // the loop: while a batch runs, the loop keeps going round to drain the
    // cheap queues and to start more batches on groups that are still free
    // (`workers::stage_batch`).
    let mut stages = StageRunner::new(queue.clone(), &worker_id, TASK_LEASE_SECONDS);
    let mut gate = IngestionGate::default();

    loop {
        if last_remote_refresh.elapsed()
            >= Duration::from_secs(config.remote_config_refresh_seconds)
        {
            remote_flags = fetch_remote_flags(&backend, &config.clients, &remote_flags).await;
            config.embedding.refresh(&remote_flags);
            last_remote_refresh = Instant::now();
        }

        // The parents' queues are taken from only while the embedding and
        // Qdrant answer.
        let ingesting = gate.open(&config.embedding, &qdrant).await;

        // Deletions first: cheap, no GPU involved, highest priority.
        if ingesting {
            drain_deletions(&backend, &qdrant, &worker_id).await;
        }

        // Renames / moves next: a payload update plus at most one embedding,
        // so they must not queue behind the GPU stages. Nor may the index
        // queue wait behind them: a turn takes at most REPATH_PER_TURN, and
        // the rest waits for the next round (security-review-2026-10-06.md
        // SR-36).
        let repaths_left = if !ingesting {
            false
        } else {
            take_repaths(&config, &backend, &qdrant, &worker_id).await
        };

        let batch_limit = remote_flags.settings.ai_index_batch_size.max(1) as usize;
        // Repaths left over are work: the round goes again instead of
        // waiting idle.
        let mut progressed = repaths_left;

        // Coordinator / finalize pass: fan files out into per-model queues,
        // or finalize files whose model results are all in. Neither phase
        // loads a heavy model (the embedding runs under a window of its own),
        // so no GPU slot is required here. One claim for the batch; their
        // leases are kept while it is worked through.
        let coordinated = if !ingesting {
            Vec::new()
        } else {
            claim_index_batch(&backend, &worker_id, batch_limit).await
        };
        if !coordinated.is_empty() {
            progressed = true;
            let _leases = LeaseKeeper::start(queue.clone(), &coordinated, &worker_id, TASK_LEASE_SECONDS);
            coordinate_batch(&config, &backend, &qdrant, &coordinated, &remote_flags, &mut gate).await;
        }

        // The embedding's window goes back when nothing has been embedded for
        // a while.
        config.embedding.close_idle().await;

        // Model queues (stage-major batching): take a resource group, claim
        // a batch, process it with the model resident, unload. A group is
        // one physical resource, so it runs one batch at a time — but every
        // other group runs its own batch alongside, whether that is a
        // different stage or another batch of the same one
        // (index-group-aware-scheduling-2026-09-21.md).
        let processor = std::sync::Arc::new(RagStages { backend: backend.clone(), flags: remote_flags.clone() });
        let dispatched = stages.dispatch(processor, &Stage::RAG, batch_limit).await;
        progressed |= dispatched.progressed;
        let blocked = dispatched.blocked;

        if stages.busy() {
            // Wait for a batch to end, but not for long, then go round
            // again. A freed group is filled on the spot. Meanwhile work keeps
            // arriving (a delete, a file to fan out, OCR for a group nothing
            // is running on), and a caption batch can run for the better
            // part of an hour. Waiting for it blocked all of that
            // (index-group-aware-scheduling-remaining-2026-09-28.md). One pass
            // per IDLE_WAIT_SECONDS is what the idle wait below costs anyway.
            stages.wait_for_a_batch(Duration::from_secs(IDLE_WAIT_SECONDS)).await;
            continue;
        }

        if !progressed {
            wait_while_idle(&backend, ingesting, blocked).await;
        }
    }
}

/// Recovers what this worker's previous incarnation left claimed.
async fn reset_worker_at_start(backend: &BackendClient, worker_id: &str) {
    // Recover anything our previous incarnation left claimed: its tasks. (Its
    // windows lapse at the router.)
    // Retried because the backend often (re)starts at the same moment.
    for attempt in 0..30u32 {
        match backend.reset_worker(worker_id).await {
            Ok(()) => break,
            Err(error) => {
                if attempt == 29 {
                    tracing::error!(%error, "RAG index worker startup reset failed");
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    }
}

/// Starts the task that, on a stop request, gives back what this worker
/// holds and ends the process.
fn give_back_on_stop(config: &RuntimeConfig, backend: &BackendClient, worker_id: &str) {
    // On a stop request: give back what this worker holds, then end. The
    // unit's body is PID 1 of its namespace, so ending it ends the converters
    // under it too (open-research-priority-fixes-2026-10-26.md).
    let backend = backend.clone();
    let worker_id = worker_id.to_string();
    let embedding = config.embedding.clone();
    tokio::spawn(async move {
        crate::common::process::stop_requested().await;
        // A wait for the embedding's window ends here.
        embedding.stop();
        tracing::info!("RAG index worker: stop requested; returning its tasks");
        let returned = tokio::time::timeout(Duration::from_secs(10), backend.reset_worker(&worker_id)).await;
        match returned {
            Ok(Ok(())) => {}
            Ok(Err(error)) => tracing::warn!(%error, "RAG index worker could not return its tasks; its lease will expire"),
            Err(_) => tracing::warn!("RAG index worker timed out returning its tasks; its lease will expire"),
        }
        crate::common::scratch::clear_work_dir(WORK_KIND);
        std::process::exit(0);
    });
}

/// Takes the delete queue until it is empty (or a claim fails).
async fn drain_deletions(backend: &BackendClient, qdrant: &Qdrant, worker_id: &str) {
    loop {
        let tasks = match claim_now(backend, DELETE_QUEUE_NAME, worker_id, DELETE_LEASE_SECONDS, DELETE_BATCH).await {
            Ok(tasks) => tasks,
            Err(error) => {
                tracing::error!(queue = DELETE_QUEUE_NAME, %error, "RAG index worker claim error");
                tokio::time::sleep(Duration::from_secs(IDLE_POLL_SECONDS)).await;
                break;
            }
        };
        let drained = tasks.len() < DELETE_BATCH;
        for task in tasks {
            let success = process_deletion(backend, qdrant, &task).await;
            settle(backend, &task, success.then_some(Ack::OK), "rag_delete failed").await;
        }
        if drained {
            break;
        }
    }
}

/// One turn of the repath queue (at most [`REPATH_PER_TURN`]). `true` when
/// the turn was full, so more may be waiting.
async fn take_repaths(config: &RuntimeConfig, backend: &BackendClient, qdrant: &Qdrant, worker_id: &str) -> bool {
    match claim_now(backend, REPATH_QUEUE_NAME, worker_id, DELETE_LEASE_SECONDS, REPATH_PER_TURN).await {
        Ok(tasks) => {
            let full = tasks.len() == REPATH_PER_TURN;
            for task in tasks {
                let success = process_repath(config, backend, qdrant, &task).await;
                settle(backend, &task, success.then_some(Ack::OK), "rag_repath failed").await;
            }
            full
        }
        Err(error) => {
            tracing::error!(queue = REPATH_QUEUE_NAME, %error, "RAG index worker repath claim error");
            false
        }
    }
}

/// One claim of the index queue, for the coordinator / finalize pass.
async fn claim_index_batch(backend: &BackendClient, worker_id: &str, batch_limit: usize) -> Vec<Task> {
    match claim_now(backend, INDEX_QUEUE_NAME, worker_id, TASK_LEASE_SECONDS, batch_limit).await {
        Ok(tasks) => tasks,
        Err(error) => {
            tracing::error!(queue = INDEX_QUEUE_NAME, %error, "RAG index worker claim error");
            Vec::new()
        }
    }
}

/// Fans out or finalizes each claimed task in turn. When the embedding has
/// no room, the rest of the batch goes back and the gate looks again.
async fn coordinate_batch(
    config: &RuntimeConfig,
    backend: &BackendClient,
    qdrant: &Qdrant,
    coordinated: &[Task],
    remote_flags: &RemoteFlags,
    gate: &mut IngestionGate,
) {
    for (index, task) in coordinated.iter().enumerate() {
        tracing::info!(task_id = task.id, kind = %task.kind, "RAG index worker coordinating a task");
        match coordinate_or_finalize(config, backend, qdrant, task, remote_flags).await
        {
            CoordinationOutcome::Finalized { success, ack } => {
                settle(backend, task, success.then_some(ack), "rag_index failed").await;
            }
            CoordinationOutcome::SpawnedChildren => {
                // The parent is now 'waiting' server-side and
                // reactivates when the last child reports in.
            }
            CoordinationOutcome::WaitsForRoom => {
                // No window for the embedding: this file and the rest
                // of the batch go back at once, attempts unspent
                // (the embedding's gate stays shut for a while).
                release_batch(backend, &coordinated[index..], "AI-Router has no room for the embedding").await;
                // The gate looks again, and finds the embedding shut.
                gate.checked = None;
                break;
            }
        }
    }
}

/// Idle: waits until a queue this loop takes from has work (or, while a
/// stage waits for its window, a short while).
async fn wait_while_idle(backend: &BackendClient, ingesting: bool, blocked: bool) {
    // Idle: the backend holds a request open until a queue this
    // loop takes from has work. The stages' own queues are not in it:
    // a stage whose window the router has not given has work it
    // cannot start (`blocked`).
    let request = WaitRequest {
        queues: [DELETE_QUEUE_NAME, REPATH_QUEUE_NAME, INDEX_QUEUE_NAME].map(str::to_string).to_vec(),
        wait_seconds: IDLE_WAIT_SECONDS,
    };
    // While the parents wait for the embedding or Qdrant, their
    // queues' work does not end the wait: it runs its length, and the
    // next round asks the gate again.
    let queued = async {
        if ingesting {
            backend.wait(&request).await.map(|_| ())
        } else {
            tokio::time::sleep(Duration::from_secs(IDLE_WAIT_SECONDS)).await;
            Ok(())
        }
    };
    let waited = if !blocked {
        queued.await
    } else {
        // A stage has work and no window yet: ask again soon (the
        // router keeps the demand for a minute, which is how the
        // stage keeps its place).
        tokio::select! {
            queued = queued => queued,
            _ = tokio::time::sleep(BLOCKED_RETRY) => Ok(()),
        }
    };
    if let Err(error) = waited {
        tracing::error!(%error, "RAG index worker idle wait failed");
        tokio::time::sleep(Duration::from_secs(IDLE_POLL_SECONDS)).await;
    }
}

/// How long what [`IngestionGate`] found is reused.
const INGESTION_CHECK_TTL: Duration = Duration::from_secs(30);

/// Whether what every parent task (index, delete, repath) needs answers: the
/// embedding and Qdrant. While either does not, the parents wait in the
/// queue, their attempts unspent, instead of failing five times to `failed`,
/// which no later run undid until the file was written again
/// (ai-feature-availability-2026-10-27.md). The stages' children need
/// neither, and run.
#[derive(Default)]
struct IngestionGate {
    checked: Option<(Instant, bool)>,
}

impl IngestionGate {
    async fn open(&mut self, embedding: &EmbeddingRuntime, qdrant: &Qdrant) -> bool {
        self.open_when(embedding.answers(), qdrant).await
    }

    /// [`Self::open`], with what the embedding answered as `embedding`.
    async fn open_when(&mut self, embedding: impl std::future::Future<Output = bool>, qdrant: &Qdrant) -> bool {
        if let Some((at, open)) = self.checked {
            if at.elapsed() < INGESTION_CHECK_TTL {
                return open;
            }
        }
        let store = async {
            qdrant.health_request(Duration::from_secs(5)).send().await.is_ok_and(|response| response.status().is_success())
        };
        let (embedding, store) = tokio::join!(embedding, store);
        let open = embedding && store;
        match self.checked {
            Some((_, true)) | None if !open => {
                tracing::warn!(embedding, qdrant = store, "RAG index worker: the embedding or Qdrant does not answer; the files wait in the queue");
            }
            Some((_, false)) if open => tracing::info!("RAG index worker: the embedding and Qdrant answer again"),
            _ => {}
        }
        self.checked = Some((Instant::now(), open));
        open
    }
}

/// End a task: complete it with `ack`, or, with none, fail it to be retried
/// with `failure`.
async fn settle(queue: &impl QueueClient, task: &Task, ack: Option<Ack>, failure: &str) {
    let settled = match ack {
        Some(ack) => queue.complete(&task.id, ack).await,
        None => queue.fail(&task.id, &StageFailure::processing(failure), true).await,
    };
    if let Err(error) = settled {
        tracing::error!(task_id = task.id, %error, "RAG index worker failed to ack a task");
    }
}


#[cfg(test)]
mod tests {
    /// ai-feature-availability-2026-10-27.md: the parents are taken while
    /// the embedding and Qdrant both answer; what the gate found is kept a
    /// while, then asked again.
    #[tokio::test]
    async fn the_parents_wait_while_the_embedding_or_qdrant_does_not_answer() {
        use super::*;
        let app = axum::Router::new().route("/healthz", axum::routing::get(|| async { "ok" }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let qdrant = |url: &str| {
            Qdrant::new(reqwest::Client::new(), crate::common::qdrant::QdrantConfig { url: url.to_string(), ..crate::common::qdrant::QdrantConfig::from_env() })
        };
        let (up, down) = (qdrant(&url), qdrant("http://127.0.0.1:9"));

        let mut gate = IngestionGate::default();
        assert!(gate.open_when(async { true }, &up).await);
        assert!(gate.open_when(async { false }, &down).await, "kept for a while");
        gate.checked = None;
        assert!(!gate.open_when(async { false }, &up).await, "the embedding does not answer");
        gate.checked = None;
        assert!(!gate.open_when(async { true }, &down).await, "Qdrant does not answer");
        gate.checked = None;
        assert!(gate.open_when(async { true }, &up).await);
    }

    /// PA-257: every summary event the worker pushes has to parse as the
    /// backend's `SummaryEvent`, or the push is a 422.
    #[test]
    fn the_empty_file_event_is_a_valid_summary_event() {
        let event = super::ingestion::empty_file_completed_event("chunk");
        let parsed: crate::common::event::SummaryEvent = serde_json::from_value(event).unwrap();
        assert!(matches!(parsed, crate::common::event::SummaryEvent::Completed { .. }));
    }


    /// This worker holds the full `FS_INTERNAL_API_TOKEN`, which our own
    /// backend requires and which lets its bearer pick any uid. It is the
    /// backend client's (`common::http::Clients`); an AI node, possibly
    /// remote and possibly compromised, gets only its row's key
    /// (ai-backend-api-keys-2026-10-28.md), and no request adds a token by
    /// hand.
    ///
    /// The rule: the backend client is taken only by `run`, for what points
    /// at our own backend (its API client and its media-job gate). Every
    /// other request of this worker goes through the AI, support or external
    /// client.
    #[test]
    fn only_run_takes_the_client_with_the_full_token() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/workers/rag_index_worker");
        // Built at runtime, so this test's own text does not count.
        let backend_client = format!("clients.{}", "backend");
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            if path.extension().is_none_or(|ext| ext != "rs") {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            let uses = crate::common::source_scan::production_lines(&text)
                .into_iter()
                .filter(|(_, line)| !line.trim_start().starts_with("//"))
                .map(|(_, line)| line.matches(backend_client.as_str()).count())
                .sum::<usize>();
            let allowed = if name == "mod.rs" { 2 } else { 0 };
            assert_eq!(
                uses, allowed,
                "{name}: the client with the full token is taken only where `run` builds what points at \
                 our own backend; AI calls take the AI client"
            );
        }
    }

    /// SE-80: what carries the full token to our own backend asks whose the
    /// listener is first: the API client and the media-job gate, both with
    /// the backend's uid. Dropping either sends the key to whichever uid took
    /// the port while the backend restarted.
    #[test]
    fn the_full_token_is_sent_only_after_the_listener_is_checked() {
        let source = include_str!("mod.rs");
        let run = &source[source.find("pub async fn run()").unwrap()..];
        let run = &run[..run.find("\n}\n").unwrap()];
        let start = run.find("use_backend_gate(").unwrap();
        let gate = &run[start..run[start..].find(");").unwrap() + start];
        assert!(gate.contains("Some(crate::common::loopback_owner::BACKEND_UID)"), "{gate}");
        let client = &run[run.find("BackendClient::new(config.internal_api_url").unwrap()..];
        let client = &client[..client.find(";").unwrap()];
        assert!(client.contains(".requiring_listener_owner(crate::common::loopback_owner::BACKEND_UID)"), "{client}");
    }

    /// A unit with `PrivatePIDs=yes` runs its body as PID 1 of a namespace,
    /// where a SIGTERM without a handler is dropped
    /// (open-research-priority-fixes-2026-10-26.md). The Rust bodies of those units
    /// wait for `stop_requested`.
    #[test]
    fn the_rust_bodies_of_private_pid_units_catch_sigterm() {
        let worker = include_str!("mod.rs");
        assert!(worker.contains("process::stop_requested()"), "rag_index_worker");
    }

    use super::{build_media_transcript_units_from_text, build_text_units_from_text, chunk_text, chunk_text_spans, interval_frame_timestamps, transcript_lines, TextPlace};
    use crate::common::transcription::TranscriptionResult;

    /// Each piece says the lines it was cut from, as the file's editor numbers
    /// them (0-based here, 1-based in a unit), and is those lines' text
    /// (chat-answer-sources-2026-11-24.md).
    #[test]
    fn a_piece_knows_the_lines_it_was_cut_from() {
        let lines: Vec<String> = (0..120).map(|n| format!("行 {n} {}", "あ".repeat(40))).collect();
        let text = lines.join("\n");
        let chunks = chunk_text_spans(&text, None, 1800, 3);
        assert!(chunks.len() >= 3, "{}", chunks.len());
        assert_eq!(chunks[0].first_line, 0);
        assert_eq!(chunks.last().unwrap().last_line, 119);
        for chunk in &chunks {
            assert_eq!(chunk.text, lines[chunk.first_line..=chunk.last_line].join("\n"), "{}..{}", chunk.first_line, chunk.last_line);
        }
        assert!(chunks.windows(2).all(|pair| pair[1].first_line <= pair[0].last_line + 1 && pair[1].first_line > pair[0].first_line), "in order, overlapping by a few lines at most");
        assert_eq!(chunk_text(&text, None, 1800, 3), chunks.iter().map(|chunk| chunk.text.clone()).collect::<Vec<_>>());

        // A line too long for one piece is cut, each cut on that line; a function
        // boundary of code starts a piece on its own line.
        let long = format!("head\n{}\ntail", "x".repeat(4000));
        let cut = chunk_text_spans(&long, None, 1800, 3);
        assert_eq!(cut.iter().map(|chunk| (chunk.first_line, chunk.last_line)).collect::<Vec<_>>(), [(0, 0), (1, 1), (1, 1), (1, 1), (2, 2)]);
        let code: String = (0..40).map(|n| format!("fn f{n}() {{\n    let value = {n}; // {}\n}}\n", "c".repeat(30))).collect();
        for chunk in chunk_text_spans(&code, Some("a.rs"), 600, 3) {
            assert_eq!(chunk.text, code.lines().collect::<Vec<_>>()[chunk.first_line..=chunk.last_line].join("\n").trim());
        }
    }

    /// A text file's units say their lines; a PDF's, their pages; a document
    /// whose extraction said no pages, nothing.
    #[test]
    fn a_unit_says_where_in_its_file_it_is() {
        let lines: Vec<String> = (0..120).map(|n| format!("行 {n} {}", "あ".repeat(40))).collect();
        let text = lines.join("\n");
        let place = |place: TextPlace<'_>| -> Vec<[Option<u64>; 4]> {
            build_text_units_from_text("a.txt", None, &text, "text", "text", "plain", &[], place)
                .iter()
                .map(|unit| ["line_start", "line_end", "page_start", "page_end"].map(|key| unit.metadata.get(key).and_then(|value| value.as_u64())))
                .collect()
        };
        let by_lines = place(TextPlace::Lines);
        assert_eq!(by_lines[0][0], Some(1));
        assert_eq!(by_lines.last().unwrap()[1], Some(120));
        assert!(by_lines.iter().all(|unit| unit[2].is_none()));
        // Pages of 50 lines: line 0, 50, 100 start pages 1, 2, 3.
        let by_pages = place(TextPlace::Pages(&[0, 50, 100]));
        assert_eq!(by_pages[0][2], Some(1));
        assert_eq!(by_pages.last().unwrap()[3], Some(3));
        assert!(by_pages.iter().all(|unit| unit[0].is_none() && unit[2] <= unit[3]));
        assert!(place(TextPlace::Pages(&[])).iter().all(|unit| unit.iter().all(Option::is_none)), "a document that said no pages");
    }

    /// A transcript in timed sections is cut a section a line, and each unit
    /// says the stretch of the recording it is; one without sections has no times.
    #[test]
    fn a_transcript_unit_says_the_stretch_of_the_recording() {
        let chunks: Vec<serde_json::Value> = (0..200)
            .map(|n| serde_json::json!({"text": format!(" 第{n}区間の話。{} ", "話".repeat(30)), "start": n as f64 * 5.0, "end": n as f64 * 5.0 + 4.5}))
            .chain([serde_json::json!({"text": "  ", "start": 1000.0, "end": 1001.0})])
            .collect();
        let transcription: TranscriptionResult = serde_json::from_value(serde_json::json!({"text": "全文", "chunks": chunks})).unwrap();
        let (text, times) = transcript_lines(&transcription);
        let times = times.expect("timed");
        assert_eq!((text.lines().count(), times.len()), (200, 200), "an empty section is no line");
        assert!(text.starts_with("第0区間の話。"));
        let units = build_media_transcript_units_from_text("a.mp4", None, &text, "video", None, Some(&times));
        assert!(units.len() > 1);
        let stretch = |unit: &super::units::IndexUnit| ["start_seconds", "end_seconds"].map(|key| unit.metadata.get(key).and_then(|value| value.as_f64()).unwrap());
        assert_eq!(stretch(&units[0])[0], 0.0);
        assert_eq!(stretch(units.last().unwrap())[1], 199.0 * 5.0 + 4.5);
        assert!(units.iter().all(|unit| { let [start, end] = stretch(unit); start < end }));

        let untimed: TranscriptionResult = serde_json::from_value(serde_json::json!({"text": "全文だけ"})).unwrap();
        assert_eq!(transcript_lines(&untimed), ("全文だけ".to_string(), None));
        let units = build_media_transcript_units_from_text("a.mp4", None, "全文だけ", "video", None, None);
        assert!(units[0].metadata.get("start_seconds").is_none());
    }

    #[test]
    fn chunk_text_splits_oversized_single_line() {
        let text = "あ".repeat(5000);
        let chunks = chunk_text(&text, None, 1800, 3);
        assert!(chunks.len() >= 3);
        assert!(chunks.iter().all(|chunk| chunk.chars().count() <= 1800));
        assert_eq!(chunks.join(""), text);
    }

    fn emitted_ratio(chunks: &[String], input: &str) -> f64 {
        let emitted: usize = chunks.iter().map(|chunk| chunk.chars().count()).sum();
        emitted as f64 / input.chars().count() as f64
    }

    #[test]
    fn chunk_text_overlap_is_bounded_for_paragraph_per_line_text() {
        // 500 字の段落が 1 行ずつ: 旧実装では 18 チャンク / 3.55 倍に退化していた。
        let text = std::iter::repeat_n("あ".repeat(500), 20)
            .collect::<Vec<_>>()
            .join("\n");
        let chunks = chunk_text(&text, None, 1800, 3);
        assert!(chunks.len() <= 8, "chunks={}", chunks.len());
        assert!(emitted_ratio(&chunks, &text) <= 1.5);
        assert!(chunks.iter().all(|chunk| chunk.chars().count() <= 2400));
        // 隣接チャンクは 1 段落分だけ重なる
        assert!(chunks[1].starts_with(&"あ".repeat(500)));
    }

    #[test]
    fn chunk_text_long_lines_do_not_degenerate_into_one_chunk_per_line() {
        // 900 字/行 × 30 行: 旧実装では 30 チャンク / 3.87 倍。
        let text = std::iter::repeat_n("い".repeat(900), 30)
            .collect::<Vec<_>>()
            .join("\n");
        let chunks = chunk_text(&text, None, 1800, 3);
        assert!(chunks.len() <= 16, "chunks={}", chunks.len());
        assert!(emitted_ratio(&chunks, &text) <= 1.1);
        assert_eq!(chunks.concat().replace('\n', ""), text.replace('\n', ""));
    }

    #[test]
    fn chunk_text_short_lines_keep_line_overlap() {
        let text = (0..60)
            .map(|index| format!("line {index:02} {}", "x".repeat(40)))
            .collect::<Vec<_>>()
            .join("\n");
        let chunks = chunk_text(&text, None, 1800, 3);
        assert!(chunks.len() >= 2);
        let first_tail = chunks[0].lines().last().unwrap();
        assert!(
            chunks[1].contains(first_tail),
            "3 短行のオーバーラップは維持される"
        );
    }

    #[test]
    fn chunk_text_keeps_short_text_as_one_chunk() {
        let chunks = chunk_text("こんにちは\n世界", None, 1800, 3);
        assert_eq!(chunks, vec!["こんにちは\n世界".to_string()]);
    }

    #[test]
    fn long_transcript_becomes_multiple_units() {
        let line = "こんにちは、これは文字起こしのテスト行です。";
        let text = std::iter::repeat_n(line, 400)
            .collect::<Vec<_>>()
            .join("\n");
        let units = build_media_transcript_units_from_text(
            "video.webm",
            Some("/video.webm"),
            &text,
            "video",
            None,
            None,
        );
        assert!(units.len() > 1);
        assert!(units
            .iter()
            .all(|unit| unit.unit_type == "media_transcript"));
        // 各ユニットが埋め込みバッチ上限に収まるサイズであること
        assert!(units
            .iter()
            .all(|unit| unit.search_text.chars().count() < 2200));
        assert_eq!(
            units[0].metadata.get("chunk_count").and_then(|v| v.as_u64()),
            Some(units.len() as u64)
        );
    }

    /// Without scenes, the moments are spaced no closer than the interval,
    /// in the middles of their parts, and no more than a video is captioned.
    #[test]
    fn without_scenes_the_moments_follow_the_interval() {
        assert_eq!(interval_frame_timestamps(Some(100.0), 30), vec![16.666, 50.0, 83.333]);
        assert_eq!(interval_frame_timestamps(Some(4.0), 60), vec![2.0], "shorter than the interval: the middle");
        assert_eq!(interval_frame_timestamps(None, 60), vec![0.0], "no length: the start");
        let long = interval_frame_timestamps(Some(3.0 * 60.0 * 60.0), 60);
        assert_eq!(long.len(), crate::common::video_frames::max_caption_frames());
    }
}
