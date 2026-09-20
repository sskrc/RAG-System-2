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
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use uuid::Uuid;


mod config;
mod backend;
mod qdrant;
mod whisper;
mod ollama;
mod ocr;
mod units;
mod subtitles;
mod video;
mod documents;
mod ingestion;

// Private glob imports rather than re-exports: every submodule's
// `use super::*` picks these back up, so the modules call each other
// exactly as they did when this was one file, without widening anything
// beyond `rag_index_worker`.
use config::*;
use backend::*;
use qdrant::*;
use whisper::*;
use ollama::*;
use ocr::*;
use units::*;
use video::*;
use documents::*;
use ingestion::*;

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
    let mut pre = PrecomputedMedia::default();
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
                ocr: OcrOutcome::default(),
            });
        }
    };
    for (kind, result) in results {
        match kind.as_str() {
            "ollama" => {
                if let Some(units) = result.get("frame_units") {
                    let frame_units: Vec<IndexUnit> =
                        serde_json::from_value(units.clone()).unwrap_or_default();
                    pre.video = Some(PrecomputedVideo {
                        temp_path: None,
                        frame_units,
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
    /// Done (success flag) plus the (size, mtime_ns) the file had when read,
    /// for the ack to stamp into `rag_index_state`.
    Finalized(bool, Option<(u64, i64)>),
    SpawnedChildren,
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
    let results = backend.child_results(&task.id).await.unwrap_or_default();
    if !results.is_empty() {
        let pre = precomputed_from_results(results);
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
        return CoordinationOutcome::Finalized(success, indexed_fingerprint);
    }

    // Phase 1: decide which models this file needs.
    let mut children: Vec<(String, Task)> = Vec::new();
    if remote_flags.ai_processing_enabled {
        if let Some(file_uuid) = task.payload.get("uuid").and_then(Value::as_str) {
            if let Ok(Some(resolved)) = backend.resolve_virtual_metadata(file_uuid).await {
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
                let extra = json!({
                    "filename": resolved.filename,
                    "path": resolved.path,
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
                        if remote_flags.whisper_transcription_enabled {
                            let mut whisper_extra = extra.clone();
                            whisper_extra["media"] = json!("video");
                            children.push(child_task(task, "whisper", whisper_extra));
                        }
                    }
                    Some("audio") => {
                        if remote_flags.whisper_transcription_enabled {
                            let mut whisper_extra = extra.clone();
                            whisper_extra["media"] = json!("audio");
                            children.push(child_task(task, "whisper", whisper_extra));
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    if children.is_empty() {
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
        return CoordinationOutcome::Finalized(success, indexed_fingerprint);
    }

    match backend.spawn_children(&task.id, &children).await {
        Ok(()) => CoordinationOutcome::SpawnedChildren,
        Err(error) => {
            tracing::warn!(
                task_id = task.id,
                %error,
                "RAG index worker failed to spawn children; processing inline"
            );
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
            CoordinationOutcome::Finalized(success, indexed_fingerprint)
        }
    }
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
/// unit that carries the name. No model runs here — that is the whole point
/// (remaining.md 2 / 5): re-indexing a two-hour video because someone renamed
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
    // vectors alone (remaining.md 5 / 7).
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

pub async fn run() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let config = RuntimeConfig::from_env();
    let backend = BackendClient::new(
        config.internal_api_url.clone(),
        config.internal_api_token.clone(),
    )?;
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
                        backend.complete_task(&task.id, None).await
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
        // so they must not queue behind the GPU stages.
        loop {
            match backend
                .claim_task(&[REPATH_QUEUE_NAME], &worker_id, DELETE_LEASE_SECONDS)
                .await
            {
                Ok(Some(task)) => {
                    let success = process_repath(&config, &backend, &qdrant, &task).await;
                    let ack = if success {
                        backend.complete_task(&task.id, None).await
                    } else {
                        backend.fail_task(&task.id, "rag_repath failed", true).await
                    };
                    if let Err(error) = ack {
                        tracing::error!(%error, "RAG index worker failed to ack a repath task");
                    }
                }
                Ok(None) => break,
                Err(error) => {
                    tracing::error!(queue = REPATH_QUEUE_NAME, %error, "RAG index worker repath claim error");
                    break;
                }
            }
        }

        let batch_limit = remote_flags.ai_index_batch_size.max(1) as usize;
        let mut progressed = false;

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
                        CoordinationOutcome::Finalized(success, indexed) => {
                            let ack = if success {
                                backend.complete_task(&task.id, indexed).await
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

        // Model queues, one model at a time (queue-major batching): claim a
        // batch, take that queue's GPU slot, process with the model resident,
        // unload, move on. Only one heavy model occupies the GPU at a time.
        for model_queue in ["ollama", "yomitoku", "whisper"] {
            let queue_name = format!("tasks:{model_queue}");
            let mut batch: Vec<Task> = Vec::new();
            while batch.len() < batch_limit {
                match backend
                    .claim_task(&[queue_name.as_str()], &worker_id, TASK_LEASE_SECONDS)
                    .await
                {
                    Ok(Some(task)) => batch.push(task),
                    Ok(None) => break,
                    Err(error) => {
                        tracing::error!(queue = %queue_name, %error, "RAG index worker claim error");
                        break;
                    }
                }
            }
            if batch.is_empty() {
                continue;
            }
            progressed = true;
            tracing::info!(claimed = batch.len(), queue = model_queue, "RAG index worker claimed tasks");

            // The caption queue keeps its historical `ollama` name; the rows
            // that answer it are the model rows checked for RAG index
            // (llm-model-rows-2026-09-20.md). No row checked = index without
            // captions, which is a setting, not a failure.
            let is_caption_queue = model_queue == "ollama";
            let service: &str = model_queue;
            if is_caption_queue && remote_flags.caption_candidates.is_empty() {
                let mut flags = remote_flags.clone();
                flags.active_caption = None;
                process_ollama_batch(&backend, &embedding_client, &batch, &flags).await;
                continue;
            }
            // Pick an endpoint for this service whose resource group is
            // free (a group is one physical resource, concurrency 1).
            let service_endpoints = if is_caption_queue {
                remote_flags
                    .caption_candidates
                    .iter()
                    .map(|row| row.to_endpoint())
                    .collect::<Vec<_>>()
            } else {
                let all =
                    crate::common::config::resolve_ai_endpoints(Some(&remote_flags.ai_endpoints));
                let list = crate::common::config::endpoints_for_service(&all, service);
                if list.is_empty() {
                    crate::common::config::endpoints_for_service(
                        &crate::common::config::default_ai_endpoints(),
                        service,
                    )
                } else {
                    list
                }
            };
            if service_endpoints.is_empty() {
                tracing::error!(service, "no endpoint configured; releasing the batch");
                for task in &batch {
                    let _ = backend
                        .fail_task(&task.id, "no endpoint configured", true)
                        .await;
                }
                continue;
            }
            // 到達可能なエンドポイントだけ残す。全滅ならタスクを消費せず
            // キューへ返してサービス復帰を待つ (空結果で完了させると
            // 再インデックスまで直らないため)。機能フラグで無効化されている
            // 場合はサービスに触れず disabled 結果で完了できるので素通しする。
            let needs_service = match model_queue {
                "yomitoku" => remote_flags.yomitoku_ocr_enabled,
                "ollama" => remote_flags.image_ai_processing_enabled,
                "whisper" => remote_flags.whisper_transcription_enabled,
                _ => true,
            };
            let service_endpoints = if !needs_service {
                service_endpoints
            } else {
                let mut reachable = Vec::new();
                for endpoint in &service_endpoints {
                    if service_reachable(
                        &embedding_client,
                        &backend.ai_token,
                        &endpoint.service,
                        &endpoint.url,
                    )
                    .await
                    {
                        reachable.push(endpoint.clone());
                    }
                }
                if is_caption_queue {
                    // A checked row whose model turns out to be text-only is
                    // skipped (and logged) rather than run.
                    let rows: Vec<crate::common::config::LlmModel> = reachable
                        .iter()
                        .filter_map(|endpoint| {
                            remote_flags
                                .caption_candidates
                                .iter()
                                .find(|row| Some(row.id.as_str()) == endpoint.id.as_deref())
                                .cloned()
                        })
                        .collect();
                    vision_capable_caption_rows(&embedding_client, &rows)
                        .await
                        .into_iter()
                        .map(|row| row.to_endpoint())
                        .collect()
                } else {
                    reachable
                }
            };
            if service_endpoints.is_empty() {
                release_batch(
                    &backend,
                    &batch,
                    &format!("no reachable {service} endpoint"),
                )
                .await;
                continue;
            }
            let mut waited = 0u64;
            let chosen = loop {
                let mut chosen = None;
                for endpoint in &service_endpoints {
                    match backend
                        .acquire_group_slot(&endpoint.group, &worker_id, TASK_LEASE_SECONDS)
                        .await
                    {
                        Ok(true) => {
                            chosen = Some(endpoint.clone());
                            break;
                        }
                        Ok(false) => {}
                        Err(error) => tracing::warn!(%error, "RAG index worker slot error"),
                    }
                }
                if let Some(chosen) = chosen {
                    break chosen;
                }
                tokio::time::sleep(Duration::from_secs(IDLE_POLL_SECONDS)).await;
                waited += IDLE_POLL_SECONDS;
                if waited % 60 == 0 {
                    let ids: Vec<String> = batch.iter().map(|task| task.id.clone()).collect();
                    let _ = backend
                        .heartbeat_tasks(&ids, &worker_id, TASK_LEASE_SECONDS)
                        .await;
                }
            };
            tracing::info!(
                queue = model_queue,
                endpoint = chosen.url,
                group = chosen.group,
                "RAG index worker running a batch"
            );

            // The chosen endpoint's group is one physical resource: evict
            // whatever another service left resident there first.
            let batch_flags = {
                let mut flags = remote_flags.clone();
                flags.active_group = chosen.group.clone();
                if is_caption_queue {
                    flags.active_caption = remote_flags
                        .caption_candidates
                        .iter()
                        .find(|row| Some(row.id.as_str()) == chosen.id.as_deref())
                        .cloned();
                }
                flags.active_group_is_local_resource =
                    !(chosen.service == "openai"
                        && crate::common::openai_compat::Endpoint::from_ai_endpoint(&chosen)
                            .looks_remote());
                flags
            };
            unload_group_endpoints(
                &embedding_client,
                &backend.ai_token,
                &batch_flags,
                &chosen.group,
            )
            .await;
            crate::common::mem::trim_heap_throttled();
            let batch_ocr_client = if model_queue == "yomitoku" {
                BackendClient::new(chosen.url.clone(), config.ai_internal_api_token.clone()).ok()
            } else {
                None
            };
            let batch_ocr_client = batch_ocr_client.as_ref().unwrap_or(&ocr_client);
            if model_queue == "yomitoku" {
                // Warm the OCR model while we hold the resource.
                let _ = batch_ocr_client
                    .post_json_value("api/ai/load", &json!({}), Duration::from_secs(600))
                    .await;
            }

            // Keep leases and the group slot alive while the batch runs.
            let heartbeat_ids: Vec<String> = batch.iter().map(|task| task.id.clone()).collect();
            let heartbeat_backend = backend.clone();
            let heartbeat_worker = worker_id.clone();
            let heartbeat_group = chosen.group.clone();
            let heartbeat = tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(120)).await;
                    let _ = heartbeat_backend
                        .heartbeat_tasks(&heartbeat_ids, &heartbeat_worker, TASK_LEASE_SECONDS)
                        .await;
                    let _ = heartbeat_backend
                        .acquire_group_slot(&heartbeat_group, &heartbeat_worker, TASK_LEASE_SECONDS)
                        .await;
                }
            });

            match model_queue {
                "ollama" => {
                    process_ollama_batch(&backend, &embedding_client, &batch, &batch_flags).await
                }
                "yomitoku" => {
                    process_yomitoku_batch(
                        &backend,
                        batch_ocr_client,
                        &embedding_client,
                        &chosen.url,
                        &batch,
                        &batch_flags,
                    )
                    .await
                }
                "whisper" => {
                    process_whisper_batch(
                        &backend,
                        &embedding_client,
                        &chosen.url,
                        &batch,
                        &batch_flags,
                    )
                    .await;
                    // Evict the whisper model before handing the resource on.
                    unload_group_endpoints(
                        &embedding_client,
                        &backend.ai_token,
                        &batch_flags,
                        &chosen.group,
                    )
                    .await;
                    crate::common::mem::trim_heap_throttled();
                }
                _ => {}
            }

            heartbeat.abort();
            if let Err(error) = backend.release_group_slot(&chosen.group, &worker_id).await {
                tracing::error!(group = chosen.group, %error, "RAG index worker failed to release the slot");
            }
        }

        if !progressed {
            // Idle: let the server hold one request open instead of polling
            // every IDLE_POLL_SECONDS. At 2 s that was about 43,200 requests a
            // day per worker, times the three claims in this loop
            // (remaining.md W-21).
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
    /// This worker holds two credentials that are *not* interchangeable: the
    /// full `FS_INTERNAL_API_TOKEN`, which our own backend requires and which
    /// lets its bearer pick any uid, and `FS_AI_INTERNAL_API_TOKEN`, which is
    /// all a (possibly remote, possibly compromised) AI node ever gets
    /// (remaining.md 12). `BackendClient` carries both, so every AI call site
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
            // outside backend.rs: it is what `run` hands to the one client
            // that points at our own backend.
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

    use super::{
        build_media_transcript_units_from_text, chunk_text, run_extraction_command,
        video_frame_timestamps,
    };

    /// The configured `pdf_to_text_timeout_seconds` / `soffice_timeout_seconds`
    /// used to be accepted and ignored, so a wedged converter hung the worker
    /// forever.
    #[test]
    fn extraction_command_is_killed_once_it_outlives_its_timeout() {
        let error = run_extraction_command("sleep", &["30".to_string()], 1)
            .expect_err("a command over its budget must fail");
        assert!(error.contains("timed out"), "unexpected error: {error}");
    }

    #[test]
    fn extraction_command_returns_output_within_its_timeout() {
        let output =
            run_extraction_command("echo", &["hello".to_string()], 10).expect("echo must succeed");
        assert!(output.status.success());
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "hello");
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
        let text = std::iter::repeat("あ".repeat(500))
            .take(20)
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
        let text = std::iter::repeat("い".repeat(900))
            .take(30)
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
        let text = std::iter::repeat(line)
            .take(400)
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
