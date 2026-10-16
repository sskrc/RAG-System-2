use crate::common::backend_runtime;
use crate::common::config::DEFAULT_AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS;
use crate::common::embedding_native;
use crate::common::media_types;
use crate::common::native_binaries;
use crate::workers::task_queue::Task;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use chrono::Utc;
use futures::StreamExt;
use image::ImageFormat;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::fs;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use uuid::Uuid;


mod config;
mod child;
mod backend;
mod qdrant;
mod whisper;
mod ollama;
mod ocr;
mod units;
mod video;
mod documents;
mod ingestion;
mod scheduler;

// Private glob imports rather than re-exports: every submodule's
// `use super::*` picks these back up, so the modules call each other
// exactly as they did when this was one file, without widening anything
// beyond `rag_index_worker`.
use config::*;
use child::*;
use backend::*;
use qdrant::*;
use whisper::*;
use ollama::*;
use ocr::*;
use units::*;
use video::*;
use documents::*;
use ingestion::*;
use scheduler::*;

// Called first thing by the worker's binary (security-review-2026-10-06.md
// SR-38).
pub use child::forbid_inspection;

// Consumed by `workers/whisper_service.rs`, which runs the same whisper
// runtime as a standalone service.
pub(crate) use whisper::{transcription_looks_degenerate, WhisperRuntime, WhisperServerSession};

/// Stable identity of this worker (also the queue-slot holder). Stable
/// across restarts so a new incarnation can reclaim its predecessor's tasks
/// and slots immediately; override with RAG_WORKER_ID when running several
/// index workers against one backend.
fn worker_identity() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| env_string("RAG_WORKER_ID", "rag-index-worker"))
        .as_str()
}

/// Rebuild the finalize-stage inputs from the per-model child results.
fn precomputed_from_results(results: Vec<(String, Value)>) -> PrecomputedMedia {
    let mut pre = PrecomputedMedia {
        from_children: true,
        ..PrecomputedMedia::default()
    };
    let string_list = |value: Option<&Value>| -> Vec<String> {
        value
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default()
    };
    let ensure_image = |pre: &mut PrecomputedMedia| {
        if pre.image.is_none() {
            pre.image = Some(PrecomputedImage {
                caption_selection: CaptionModelSelection {
                    model: None,
                    warnings: Vec::new(),
                },
                caption_text: String::new(),
                caption_warnings: Vec::new(),
                caption_reused: false,
                ocr: OcrOutcome::default(),
            });
        }
    };
    for (kind, result) in results {
        if let Some(fingerprint) = result.get("analyzed_fingerprint") {
            let size = fingerprint.get("size").and_then(Value::as_u64);
            let mtime_ns = fingerprint.get("mtime_ns").and_then(Value::as_i64);
            if let (Some(size), Some(mtime_ns)) = (size, mtime_ns) {
                pre.analyzed_fingerprint = Some((size, mtime_ns));
            }
        }
        // A child that gave up (out of attempts) reports `error`; a caption
        // whose model call failed says so itself (PA-95).
        if let Some(error) = result.get("error").and_then(Value::as_str) {
            pre.failures.push(format!("{kind}: {error}"));
        } else if result.get("caption_failed").and_then(Value::as_bool) == Some(true) {
            pre.failures.push(format!("{kind}: caption failed"));
        }
        match kind.as_str() {
            "ollama" => {
                if let Some(units) = result.get("frame_units") {
                    let frame_units: Vec<IndexUnit> =
                        serde_json::from_value(units.clone()).unwrap_or_default();
                    pre.video = Some(PrecomputedVideo {
                        temp_path: None,
                        frame_units,
                        reused: result.get("caption_reused").and_then(Value::as_bool)
                            == Some(true),
                    });
                } else {
                    ensure_image(&mut pre);
                    let image = pre.image.as_mut().unwrap();
                    image.caption_selection = CaptionModelSelection {
                        model: result
                            .get("caption_model")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        warnings: string_list(result.get("selection_warnings")),
                    };
                    image.caption_text = result
                        .get("caption_text")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    image.caption_warnings = string_list(result.get("caption_warnings"));
                    image.caption_reused =
                        result.get("caption_reused").and_then(Value::as_bool) == Some(true);
                    if let Some(error) = result.get("error").and_then(Value::as_str) {
                        image.caption_warnings.push(error.to_string());
                    }
                }
            }
            "yomitoku" => {
                ensure_image(&mut pre);
                let image = pre.image.as_mut().unwrap();
                image.ocr = OcrOutcome {
                    text: result
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    provider: result
                        .get("provider")
                        .and_then(Value::as_str)
                        .unwrap_or("disabled")
                        .to_string(),
                    device: result
                        .get("device")
                        .and_then(Value::as_str)
                        .unwrap_or("disabled")
                        .to_string(),
                    warnings: string_list(result.get("warnings")),
                    duration_ms: result
                        .get("duration_ms")
                        .and_then(Value::as_u64)
                        .unwrap_or(0),
                    // The child only reports once OCR worked; a failure is
                    // retried there and arrives as `error` when it gives up.
                    failure: result.get("error").and_then(Value::as_str).map(str::to_string),
                };
                if let Some(error) = result.get("error").and_then(Value::as_str) {
                    image.ocr.warnings.push(error.to_string());
                }
            }
            "whisper" => {
                pre.transcription = result
                    .get("transcription")
                    .and_then(|value| serde_json::from_value(value.clone()).ok());
            }
            _ => {}
        }
    }
    pre
}

enum CoordinationOutcome {
    /// Done: whether it worked, the (size, mtime_ns) the file had when read
    /// (for the ack to stamp into `rag_index_state`), and what the ack says
    /// about it.
    Finalized {
        success: bool,
        indexed: Option<(u64, i64)>,
        status: IndexAckStatus,
    },
    SpawnedChildren,
}

/// What `rag_index_state` should say about a finished index task.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum IndexAckStatus {
    Ok,
    /// Indexed, but a stage failed along the way (PA-95).
    Partial,
    /// Nothing was indexed (AI processing is off): nothing is recorded, so
    /// the file is found again once it is on (PA-36).
    Skipped,
}

fn child_task(parent: &Task, model: &str, extra: Value) -> (String, Task) {
    let mut payload = parent.payload.clone();
    if let (Some(target), Some(extra)) = (payload.as_object_mut(), extra.as_object()) {
        for (key, value) in extra {
            target.insert(key.clone(), value.clone());
        }
    }
    (
        format!("tasks:{model}"),
        Task {
            id: format!("{}-{}", parent.id, model),
            task_type: model.to_string(),
            payload,
        },
    )
}

/// Phase 1: classify the file and fan out per-model child tasks (ollama /
/// yomitoku / whisper). Phase 2 (when child results exist): finalize with
/// the collected results — chunking, embedding and the Qdrant upsert, which
/// only need the always-resident embedding server.
#[allow(clippy::too_many_arguments)]
async fn coordinate_or_finalize(
    config: &RuntimeConfig,
    backend: &BackendClient,
    ocr_client: &BackendClient,
    qdrant: &QdrantClient,
    embedding_client: &reqwest::Client,
    task: &Task,
    remote_flags: &RemoteFlags,
) -> CoordinationOutcome {
    // AI processing is off: index nothing, and record nothing. Completing
    // this as indexed stamped `ok` with the current fingerprint, so the file
    // stayed out of the index after it was turned back on (PA-36).
    if !remote_flags.ai_processing_enabled {
        let file_uuid = task.payload.get("uuid").and_then(Value::as_str);
        let filename = task.payload.get("filename").and_then(Value::as_str);
        log_index_event(
            backend,
            "SKIP",
            file_uuid,
            filename,
            None,
            Some(&task.id),
            None,
            0,
            Some("ai_processing_enabled=false; not recorded as indexed"),
        )
        .await;
        return CoordinationOutcome::Finalized {
            success: true,
            indexed: None,
            status: IndexAckStatus::Skipped,
        };
    }

    let results = backend.child_results(&task.id).await.unwrap_or_default();
    let mut pre = (!results.is_empty()).then(|| precomputed_from_results(results));
    // The children read bytes the file no longer has (it was written while
    // they ran): nothing of theirs is persisted or acked as current; phase 1
    // below spawns them again for the new content (PA-35).
    if let (Some(analyzed), Some(file_uuid)) = (
        pre.as_ref().and_then(|pre| pre.analyzed_fingerprint),
        task.payload.get("uuid").and_then(Value::as_str),
    ) {
        if let Ok(Some(live)) = backend.resolve_virtual_metadata(file_uuid).await {
            if analyzed.1 != 0 && (live.size, live.mtime_ns) != analyzed {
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
        let mut indexed_fingerprint = None;
        let success = process_ingestion(
            config,
            backend,
            ocr_client,
            qdrant,
            embedding_client,
            task,
            remote_flags,
            Some(pre),
            &mut indexed_fingerprint,
        )
        .await;
        return CoordinationOutcome::Finalized {
            success,
            indexed: indexed_fingerprint,
            status: if partial { IndexAckStatus::Partial } else { IndexAckStatus::Ok },
        };
    }

    // Phase 1: decide which models this file needs.
    let mut children: Vec<(String, Task)> = Vec::new();
    let force = task.payload.get("force").and_then(Value::as_bool).unwrap_or(false);
    if remote_flags.ai_processing_enabled {
        if let Some(file_uuid) = task.payload.get("uuid").and_then(Value::as_str) {
            if let Ok(Some(resolved)) = backend.resolve_virtual_metadata(file_uuid).await {
                // The bytes are the ones the last successful run indexed:
                // spawn nothing, and let process_ingestion's own freshness
                // check SKIP it (PA-93). Spawning here ran the vision model
                // and OCR only for phase 2 to throw the result away.
                if resolved.is_indexed_and_current() && !force {
                    return finalize_inline(
                        config,
                        backend,
                        ocr_client,
                        qdrant,
                        embedding_client,
                        task,
                        remote_flags,
                    )
                    .await;
                }
                // Classification must mirror process_ingestion: images by
                // extension, audio/video via media metadata + the wider
                // conversion extension lists (plain extension mapping does
                // not know audio formats).
                let is_image =
                    media_types::media_kind_for_name(&resolved.filename) == Some("image");
                let media_kind = if is_image {
                    None
                } else {
                    let media_metadata =
                        backend.get_media_metadata(file_uuid).await.unwrap_or(None);
                    media_kind_for_filename(&resolved.filename, media_metadata.as_ref())
                };
                let kind: Option<&str> = if is_image {
                    Some("image")
                } else {
                    media_kind.as_deref()
                };
                // The bytes the children will read are the ones this
                // fingerprint describes; phase 2 checks it (PA-35).
                let extra = json!({
                    "filename": resolved.filename,
                    "path": resolved.path,
                    "analyzed_fingerprint": {"size": resolved.size, "mtime_ns": resolved.mtime_ns},
                });
                match kind {
                    Some("image") => {
                        if remote_flags.image_ai_processing_enabled {
                            let mut extra = extra.clone();
                            extra["media"] = json!("image");
                            children.push(child_task(task, "ollama", extra));
                        }
                        if remote_flags.yomitoku_ocr_enabled {
                            children.push(child_task(task, "yomitoku", extra.clone()));
                        }
                    }
                    Some("video") => {
                        if remote_flags.image_ai_processing_enabled {
                            let mut frame_extra = extra.clone();
                            frame_extra["media"] = json!("video");
                            children.push(child_task(task, "ollama", frame_extra));
                        }
                        // Even with whisper off: the child still reads a
                        // subtitle track, which needs no model (PA-92).
                        let mut whisper_extra = extra.clone();
                        whisper_extra["media"] = json!("video");
                        children.push(child_task(task, "whisper", whisper_extra));
                    }
                    Some("audio") if remote_flags.whisper_transcription_enabled => {
                        let mut whisper_extra = extra.clone();
                        whisper_extra["media"] = json!("audio");
                        children.push(child_task(task, "whisper", whisper_extra));
                    }
                    _ => {}
                }
            }
        }
    }

    if children.is_empty() {
        return finalize_inline(
            config,
            backend,
            ocr_client,
            qdrant,
            embedding_client,
            task,
            remote_flags,
        )
        .await;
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
            CoordinationOutcome::Finalized {
                success: false,
                indexed: None,
                status: IndexAckStatus::Ok,
            }
        }
    }
}

/// Index the file in this task, with no child results to draw on.
async fn finalize_inline(
    config: &RuntimeConfig,
    backend: &BackendClient,
    ocr_client: &BackendClient,
    qdrant: &QdrantClient,
    embedding_client: &reqwest::Client,
    task: &Task,
    remote_flags: &RemoteFlags,
) -> CoordinationOutcome {
    let mut indexed_fingerprint = None;
    let success = process_ingestion(
        config,
        backend,
        ocr_client,
        qdrant,
        embedding_client,
        task,
        remote_flags,
        None,
        &mut indexed_fingerprint,
    )
    .await;
    CoordinationOutcome::Finalized {
        success,
        indexed: indexed_fingerprint,
        status: IndexAckStatus::Ok,
    }
}

/// Report a child's result with the file fingerprint its task was spawned
/// for, so phase 2 can tell a result of since-overwritten bytes (PA-35).
async fn complete_child_for(backend: &BackendClient, task: &Task, result: &Value) -> Result<(), String> {
    let mut result = result.clone();
    if let (Some(object), Some(fingerprint)) = (result.as_object_mut(), task.payload.get("analyzed_fingerprint")) {
        object.insert("analyzed_fingerprint".to_string(), fingerprint.clone());
    }
    backend.complete_child(&task.id, &result).await
}

fn child_payload_fields(task: &Task) -> (String, String, Option<String>) {
    let file_uuid = task
        .payload
        .get("uuid")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let filename = task
        .payload
        .get("filename")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();
    let path = task
        .payload
        .get("path")
        .and_then(Value::as_str)
        .map(str::to_string);
    (file_uuid, filename, path)
}

/// 到達不能になったサービス待ちでタスクを返すときの再クレーム遅延。
const UNREACHABLE_RELEASE_DELAY_SECONDS: u64 = 60;

/// The index worker's scratch directory (`$RAG_DATA_DIR/tmp/index`):
/// downloaded media and document workspaces, on the data disk rather than
/// the RAM-backed /tmp (PA-103).
pub(super) const WORK_KIND: &str = "index";

/// サービスプロセスが応答するかだけを確認する。HTTP ステータスは問わない
/// (4xx/5xx でも応答があれば「生きている」)。接続拒否・タイムアウト・名前
/// 解決失敗などトランスポートエラーのみ false。
async fn service_reachable(
    http: &reqwest::Client,
    token: &Option<String>,
    service: &str,
    base_url: &str,
) -> bool {
    if service == "openai" {
        // Dedicated client: the shared one carries the internal token, which
        // must not reach a third party. Any HTTP answer (401 included) means
        // the server is up.
        return crate::common::openai_compat::client()
            .get(format!("{}/models", base_url.trim_end_matches('/')))
            .timeout(Duration::from_secs(5))
            .send()
            .await
            .is_ok();
    }
    let url = if service == "ollama" {
        format!("{}/api/version", base_url.trim_end_matches('/'))
    } else {
        format!("{}/api/ai/status", base_url.trim_end_matches('/'))
    };
    let mut request = http.get(url).timeout(Duration::from_secs(5));
    if let Some(token) = token {
        request = request.header("X-Internal-Token", token);
    }
    request.send().await.is_ok()
}

/// タスクを attempt 消費なしでキューへ返す。サービスが到達不能な間は
/// 空結果で完了させず、仕事をそのまま保存して復帰を待つ。
async fn release_batch(backend: &BackendClient, tasks: &[Task], reason: &str) {
    for task in tasks {
        if let Err(error) = backend
            .release_task(&task.id, UNREACHABLE_RELEASE_DELAY_SECONDS)
            .await
        {
            tracing::error!(task_id = task.id, %error, "RAG index worker failed to release a task");
        }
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
    qdrant: &QdrantClient,
    task: &Task,
) -> bool {
    let task_id = task.id.as_str();
    let payload = task.payload.as_object().cloned().unwrap_or_default();
    let Some(file_uuid) = payload.get("uuid").and_then(Value::as_str) else {
        log_index_event(
            backend,
            "ERROR",
            None,
            None,
            None,
            Some(task_id),
            Some("repath"),
            1,
            Some("missing uuid in repath task payload"),
        )
        .await;
        return false;
    };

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
        .set_payload_by_uuid(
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
    let refreshed = match refresh_metadata_unit_vectors(config, qdrant, file_uuid, &filename, &path).await {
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
    qdrant: &QdrantClient,
    file_uuid: &str,
    filename: &str,
    path: &str,
) -> Result<usize, String> {
    let points = qdrant.points_for_uuid(file_uuid).await?;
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
            .embed_texts(&[text])
            .await?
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
        qdrant.upsert_points(&updated).await?;
    }
    Ok(count)
}

async fn process_deletion(backend: &BackendClient, qdrant: &QdrantClient, task: &Task) -> bool {
    let task_id = task.id.as_str();
    let payload = task.payload.as_object().cloned().unwrap_or_default();
    let file_uuid = payload.get("uuid").and_then(Value::as_str);
    let filename = payload
        .get("filename")
        .and_then(Value::as_str)
        .or(file_uuid)
        .unwrap_or("unknown");
    let path = payload
        .get("path")
        .and_then(Value::as_str)
        .and_then(normalize_virtual_path);

    let Some(file_uuid) = file_uuid else {
        log_index_event(
            backend,
            "ERROR",
            None,
            Some(filename),
            path.as_deref(),
            Some(task_id),
            Some("delete"),
            1,
            Some("missing uuid in deletion task payload"),
        )
        .await;
        return false;
    };

    log_index_event(
        backend,
        "START",
        Some(file_uuid),
        Some(filename),
        path.as_deref(),
        Some(task_id),
        Some("delete"),
        0,
        None,
    )
    .await;
    if let Err(error) = qdrant.delete_by_uuid(file_uuid).await {
        log_index_event(
            backend,
            "ERROR",
            Some(file_uuid),
            Some(filename),
            path.as_deref(),
            Some(task_id),
            Some("delete"),
            1,
            Some(&error),
        )
        .await;
        return false;
    }
    log_index_event(
        backend,
        "DELETE",
        Some(file_uuid),
        Some(filename),
        path.as_deref(),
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

/// Take tasks with `take_one` until it reports nothing taken or `limit` were
/// taken. Returns whether it stopped at the limit, that is, whether the queue
/// may still hold work for the next round.
async fn take_turn<F, Fut>(limit: usize, mut take_one: F) -> bool
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = bool>,
{
    for _ in 0..limit {
        if !take_one().await {
            return false;
        }
    }
    true
}

pub async fn run() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    // Downloads a previous run was killed in the middle of.
    crate::common::scratch::clear_work_dir(WORK_KIND);
    let config = RuntimeConfig::from_env();
    // The full token goes to our own backend only: its API client, and its
    // media-job gate.
    let backend_token = config.internal_api_token.clone();
    // ffmpeg and ImageMagick wait in the backend's queue, behind the jobs a
    // user is waiting for; a gate of this process's own knew nothing of
    // them (PA-203).
    // Both send nothing to a loopback listener that is not root's: the port
    // is free while the backend restarts, and the token is a key to every
    // user (SE-80).
    crate::workers::media_jobs::use_backend_gate(
        config.internal_api_url.clone(),
        backend_token.clone(),
        Some(crate::common::loopback_owner::BACKEND_UID),
    );
    let backend = BackendClient::new(config.internal_api_url.clone(), backend_token)?
        .requiring_listener_owner(crate::common::loopback_owner::BACKEND_UID);
    let qdrant = QdrantClient::new(
        config.qdrant_url.clone(),
        config.qdrant_api_key.clone(),
        config.collection_name.clone(),
        config.vector_size,
    )?;
    qdrant.ensure_collection().await?;

    // Doubles as the Ollama client for caption batches; the default
    // X-Internal-Token header lets it pass a remote node's AI gateway.
    let embedding_client =
        crate::common::http::ai_client_builder(config.ai_internal_api_token.as_deref()).build()?;
    let ocr_client = BackendClient::new(
        config.ocr_api_url.clone(),
        config.ai_internal_api_token.clone(),
    )?;

    let mut remote_flags = RemoteFlags::default();
    let mut last_remote_refresh = Instant::now()
        .checked_sub(Duration::from_secs(config.remote_config_refresh_seconds))
        .unwrap_or_else(Instant::now);

    tracing::info!(
        queues = %format!("{DELETE_QUEUE_NAME}, {REPATH_QUEUE_NAME}, {INDEX_QUEUE_NAME}"),
        "RAG index worker started"
    );

    let worker_id = worker_identity().to_string();
    // Recover anything our previous incarnation left claimed or held.
    // Retried because the backend often (re)starts at the same moment.
    for attempt in 0..30u32 {
        match backend
            .post_json(
                "tasks/worker-reset",
                &json!({"worker_id": worker_id}),
                Duration::from_secs(30),
            )
            .await
        {
            Ok(_) => break,
            Err(error) => {
                if attempt == 29 {
                    tracing::error!(%error, "RAG index worker startup reset failed");
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    }
    // Long enough to cover a whole stage-major batch (video transcription
    // included); a background heartbeat renews it, and it expires on crash
    // so tasks are redelivered.
    const TASK_LEASE_SECONDS: u64 = 3600;
    const DELETE_LEASE_SECONDS: u64 = 600;
    const IDLE_POLL_SECONDS: u64 = 2;
    // How long the server may hold an idle claim open. Bounded by
    // `api::tasks::MAX_CLAIM_WAIT_SECONDS`.
    const IDLE_WAIT_SECONDS: u64 = 20;
    /// Queue-major stages, in the order they get first refusal on a group.
    const MODEL_QUEUES: [&str; 3] = ["ollama", "yomitoku", "whisper"];

    // Batches in flight and the groups they hold, as (queue, group). Both
    // outlive one pass of the loop: while a batch runs, the loop keeps
    // going round to drain the cheap queues and to start more batches on
    // groups that are still free.
    let mut running: tokio::task::JoinSet<(&'static str, String)> = tokio::task::JoinSet::new();
    let mut in_flight: Vec<(&'static str, String)> = Vec::new();

    loop {
        if last_remote_refresh.elapsed()
            >= Duration::from_secs(config.remote_config_refresh_seconds)
        {
            remote_flags = refresh_remote_flags(&backend, &remote_flags).await;
            last_remote_refresh = Instant::now();
        }

        // Deletions first: cheap, no GPU involved, highest priority.
        loop {
            match backend
                .claim_task(&[DELETE_QUEUE_NAME], &worker_id, DELETE_LEASE_SECONDS)
                .await
            {
                Ok(Some(task)) => {
                    let success = process_deletion(&backend, &qdrant, &task).await;
                    let ack = if success {
                        backend.complete_task(&task.id, None, IndexAckStatus::Ok).await
                    } else {
                        backend.fail_task(&task.id, "rag_delete failed", true).await
                    };
                    if let Err(error) = ack {
                        tracing::error!(%error, "RAG index worker failed to ack a delete task");
                    }
                }
                Ok(None) => break,
                Err(error) => {
                    tracing::error!(queue = DELETE_QUEUE_NAME, %error, "RAG index worker claim error");
                    tokio::time::sleep(Duration::from_secs(IDLE_POLL_SECONDS)).await;
                    break;
                }
            }
        }

        // Renames / moves next: a payload update plus at most one embedding,
        // so they must not queue behind the GPU stages. Nor may the index
        // queue wait behind them: a turn takes at most REPATH_PER_TURN, and
        // the rest waits for the next round (security-review-2026-10-06.md
        // SR-36).
        let repaths_left = {
            let (config, backend, qdrant, worker_id) = (&config, &backend, &qdrant, worker_id.as_str());
            take_turn(REPATH_PER_TURN, || async move {
                match backend
                    .claim_task(&[REPATH_QUEUE_NAME], worker_id, DELETE_LEASE_SECONDS)
                    .await
                {
                    Ok(Some(task)) => {
                        let success = process_repath(config, backend, qdrant, &task).await;
                        let ack = if success {
                            backend.complete_task(&task.id, None, IndexAckStatus::Ok).await
                        } else {
                            backend.fail_task(&task.id, "rag_repath failed", true).await
                        };
                        if let Err(error) = ack {
                            tracing::error!(%error, "RAG index worker failed to ack a repath task");
                        }
                        true
                    }
                    Ok(None) => false,
                    Err(error) => {
                        tracing::error!(queue = REPATH_QUEUE_NAME, %error, "RAG index worker repath claim error");
                        false
                    }
                }
            })
            .await
        };

        let batch_limit = remote_flags.ai_index_batch_size.max(1) as usize;
        // Repaths left over are work: the round goes again instead of
        // waiting idle.
        let mut progressed = repaths_left;

        // Coordinator / finalize pass: fan files out into per-model queues,
        // or finalize files whose model results are all in. Neither phase
        // loads a heavy model (embedding runs on the resident llama-server),
        // so no GPU slot is required here.
        let mut handled = 0usize;
        while handled < batch_limit {
            match backend
                .claim_task(&[INDEX_QUEUE_NAME], &worker_id, TASK_LEASE_SECONDS)
                .await
            {
                Ok(Some(task)) => {
                    handled += 1;
                    progressed = true;
                    let filename = task
                        .payload
                        .get("filename")
                        .and_then(Value::as_str)
                        .unwrap_or("unknown");
                    tracing::info!(
                        task_id = task.id,
                        task_type = task.task_type,
                        filename,
                        "RAG index worker coordinating a task"
                    );
                    match coordinate_or_finalize(
                        &config,
                        &backend,
                        &ocr_client,
                        &qdrant,
                        &embedding_client,
                        &task,
                        &remote_flags,
                    )
                    .await
                    {
                        CoordinationOutcome::Finalized {
                            success,
                            indexed,
                            status,
                        } => {
                            let ack = if success {
                                backend.complete_task(&task.id, indexed, status).await
                            } else {
                                backend.fail_task(&task.id, "rag_index failed", true).await
                            };
                            if let Err(error) = ack {
                                tracing::error!(
                                    task_id = task.id,
                                    %error,
                                    "RAG index worker failed to ack a task"
                                );
                            }
                        }
                        CoordinationOutcome::SpawnedChildren => {
                            // The parent is now 'waiting' server-side and
                            // reactivates when the last child reports in.
                        }
                    }
                }
                Ok(None) => break,
                Err(error) => {
                    tracing::error!(queue = INDEX_QUEUE_NAME, %error, "RAG index worker claim error");
                    break;
                }
            }
        }

        // Model queues (stage-major batching): claim a batch, take a
        // resource group's slot, process with the model resident, unload.
        // A group is one physical resource, so it runs one batch at a time
        // — but every other group runs its own batch alongside, whether
        // that is a different stage or another batch of the same one
        // (index-group-aware-scheduling-2026-09-21.md).
        let all_endpoints =
            crate::common::config::resolve_ai_endpoints(Some(&remote_flags.ai_endpoints));
        let stage = StageContext {
            backend: &backend,
            embedding_client: &embedding_client,
            ocr_client: &ocr_client,
            ai_internal_api_token: &config.ai_internal_api_token,
            flags: &remote_flags,
            all_endpoints: &all_endpoints,
            worker_id: &worker_id,
            batch_limit,
            lease_seconds: TASK_LEASE_SECONDS,
            poll_seconds: IDLE_POLL_SECONDS,
        };
        let mut stages = LiveStages {
            ctx: &stage,
            running: &mut running,
        };
        if dispatch_stages(&MODEL_QUEUES, &mut in_flight, &mut stages).await {
            progressed = true;
        }

        if !in_flight.is_empty() {
            // Wait for a batch to end, but not for long, then go round
            // again. A freed group is filled on the spot. Meanwhile work keeps
            // arriving (a delete, a file to fan out, OCR for a group nothing
            // is running on), and a caption batch can run for the better
            // part of an hour. Waiting for it blocked all of that
            // (index-group-aware-scheduling-remaining-2026-09-28.md). One pass
            // per IDLE_WAIT_SECONDS is what the idle wait below costs anyway.
            // `join_next` is cancel safe, so a timeout
            // loses nothing.
            match tokio::time::timeout(Duration::from_secs(IDLE_WAIT_SECONDS), running.join_next())
                .await
            {
                Err(_) => {}
                Ok(Some(Ok((queue, group)))) => {
                    in_flight.retain(|held| held != &(queue, group.clone()));
                }
                Ok(Some(Err(error))) => {
                    tracing::error!(%error, "RAG index worker batch task ended abnormally");
                    if running.is_empty() {
                        in_flight.clear();
                    }
                }
                Ok(None) => in_flight.clear(),
            }
            continue;
        }

        if !progressed {
            // Idle: let the server hold one request open instead of polling
            // every IDLE_POLL_SECONDS. At 2 s that was about 43,200 requests a
            // day per worker, times the three claims in this loop.
            //
            // The wait covers every queue, so responsiveness is unchanged. A
            // task that arrives is released straight back rather than handled
            // here: the loop above dispatches per queue, and duplicating that
            // is how the two would drift apart. `delay_seconds = 0` makes it
            // immediately claimable again.
            match backend
                .claim_task_waiting(
                    &[DELETE_QUEUE_NAME, REPATH_QUEUE_NAME, INDEX_QUEUE_NAME],
                    &worker_id,
                    DELETE_LEASE_SECONDS,
                    IDLE_WAIT_SECONDS,
                )
                .await
            {
                Ok(Some(task)) => {
                    if let Err(error) = backend.release_task(&task.id, 0).await {
                        tracing::error!(
                            task = task.id,
                            %error,
                            "RAG index worker failed to release a task it woke on"
                        );
                        // Do not spin if the release keeps failing.
                        tokio::time::sleep(Duration::from_secs(IDLE_POLL_SECONDS)).await;
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    tracing::error!(%error, "RAG index worker idle wait failed");
                    tokio::time::sleep(Duration::from_secs(IDLE_POLL_SECONDS)).await;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    /// SR-36: a turn takes at most its limit and says whether it stopped
    /// there, so a long repath queue gives the index queue its turn each
    /// round; a queue that empties first ends the turn early.
    #[tokio::test]
    async fn a_repath_turn_stops_at_its_limit() {
        let queued = std::cell::Cell::new(100usize);
        let take = || async {
            if queued.get() == 0 {
                return false;
            }
            queued.set(queued.get() - 1);
            true
        };
        assert!(super::take_turn(super::REPATH_PER_TURN, take).await);
        assert_eq!(queued.get(), 100 - super::REPATH_PER_TURN);
        queued.set(3);
        assert!(!super::take_turn(super::REPATH_PER_TURN, take).await);
        assert_eq!(queued.get(), 0);
    }

    /// PA-95: a stage that failed is remembered, so the ack says `partial`;
    /// stages that worked are not.
    #[test]
    fn failed_stages_are_collected_for_a_partial_ack() {
        use serde_json::json;
        let pre = super::precomputed_from_results(vec![
            ("ollama".to_string(), json!({"caption_text": "", "caption_failed": true})),
            ("yomitoku".to_string(), json!({"text": "", "error": "OCR worker returned 500"})),
        ]);
        assert_eq!(pre.failures.len(), 2, "{:?}", pre.failures);
        // PA-94: phase 2 knows the children ran, so whisper is not run
        // again inline when theirs gave up.
        assert!(pre.from_children);
        assert!(!super::PrecomputedMedia::default().from_children);
        // PA-35: the fingerprint the children were spawned for comes back
        // with their results, for phase 2 to compare with the live file.
        let pre = super::precomputed_from_results(vec![(
            "whisper".to_string(),
            json!({"disabled": true, "analyzed_fingerprint": {"size": 42, "mtime_ns": 7}}),
        )]);
        assert_eq!(pre.analyzed_fingerprint, Some((42, 7)));
        let pre = super::precomputed_from_results(vec![
            ("ollama".to_string(), json!({"caption_text": "a cat", "caption_failed": false})),
            ("yomitoku".to_string(), json!({"text": "hello", "provider": "yomitoku"})),
        ]);
        assert!(pre.failures.is_empty());
        assert!(!pre.image.as_ref().unwrap().caption_reused);
    }

    /// PA-257: every summary event the worker pushes has to parse as the
    /// backend's `SummaryEvent`, or the push is a 422.
    #[test]
    fn the_empty_file_event_is_a_valid_summary_event() {
        let event = super::ingestion::empty_file_completed_event("chunk");
        let parsed: crate::common::event::SummaryEvent = serde_json::from_value(event).unwrap();
        assert!(matches!(parsed, crate::common::event::SummaryEvent::Completed { .. }));
    }

    /// PA-93: a child that replayed the stored captions says so, and phase 2
    /// keeps that so it does not write them back.
    #[test]
    fn replayed_captions_are_marked_as_reused() {
        use serde_json::json;
        let pre = super::precomputed_from_results(vec![(
            "ollama".to_string(),
            json!({"caption_model": "m", "caption_text": "a cat", "caption_reused": true}),
        )]);
        let image = pre.image.unwrap();
        assert!(image.caption_reused);
        assert_eq!(image.caption_text, "a cat");
        let pre = super::precomputed_from_results(vec![(
            "ollama".to_string(),
            json!({"frame_units": [], "caption_reused": true}),
        )]);
        assert!(pre.video.unwrap().reused);
        let pre = super::precomputed_from_results(vec![(
            "ollama".to_string(),
            json!({"frame_units": []}),
        )]);
        assert!(!pre.video.unwrap().reused);
    }

    /// This worker holds two credentials that are *not* interchangeable: the
    /// full `FS_INTERNAL_API_TOKEN`, which our own backend requires and which
    /// lets its bearer pick any uid, and `FS_AI_INTERNAL_API_TOKEN`, which is
    /// all a (possibly remote, possibly compromised) AI node ever gets.
    /// `BackendClient` carries both, so every AI call site
    /// has the wrong one within easy reach — and reaching for it would hand
    /// the admin-equivalent token to the box the split exists to contain.
    ///
    /// The rule: `internal_token` is read only where the client is built and
    /// where it signs a request to our backend, i.e. inside `backend.rs`.
    /// Everywhere else in this worker uses `ai_token`.
    #[test]
    fn only_backend_rs_touches_the_full_internal_token() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("src/workers/rag_index_worker");
        let mut hits = Vec::new();
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            if path.extension().is_none_or(|ext| ext != "rs") || name == "backend.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            // Field access, not any identifier, so this test's own name does
            // not match. Built at runtime for the same reason.
            let field = format!(".internal_{}", "token");
            for (n, line) in text.lines().enumerate() {
                if line.contains(&field) && !line.trim_start().starts_with("//") {
                    hits.push(format!("{name}:{}", n + 1));
                }
            }
            // The config field is the token's only legitimate appearance
            // outside backend.rs: `run` reads it once for what points at our
            // own backend (its API client and its media-job gate).
            let config_field = format!("config.internal_api_{}", "token");
            let uses = text.matches(config_field.as_str()).count();
            let allowed = if name == "mod.rs" { 1 } else { 0 };
            assert_eq!(
                uses, allowed,
                "{name}: the full token may only be read where `run` builds the \
                 client for our own backend; AI clients take the ai_ one"
            );
        }
        assert!(
            hits.is_empty(),
            "AI calls must use backend.ai_token, not the full internal token: {hits:?}"
        );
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

    use super::{build_media_transcript_units_from_text, chunk_text, video_frame_timestamps};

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

    #[test]
    fn short_video_starts_at_the_beginning() {
        assert_eq!(video_frame_timestamps(Some(4.999), 60), vec![0.0]);
    }

    #[test]
    fn five_second_video_starts_at_five_seconds() {
        assert_eq!(video_frame_timestamps(Some(5.0), 60), vec![5.0]);
    }

    #[test]
    fn video_frames_follow_the_configured_interval_after_five_seconds() {
        assert_eq!(
            video_frame_timestamps(Some(100.0), 30),
            vec![5.0, 35.0, 65.0, 95.0]
        );
    }

    #[test]
    fn unknown_duration_falls_back_to_the_first_frame() {
        assert_eq!(video_frame_timestamps(None, 60), vec![0.0]);
    }
}
