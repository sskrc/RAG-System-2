//! The ingestion pipeline proper: the modality dispatch and the shared finalize step.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

pub(super) async fn process_ingestion(
    config: &RuntimeConfig,
    backend: &BackendClient,
    ocr_client: &BackendClient,
    qdrant: &QdrantClient,
    embedding_client: &reqwest::Client,
    task: &Task,
    remote_flags: &RemoteFlags,
    precomputed: Option<PrecomputedMedia>,
    indexed_fingerprint: &mut Option<(u64, i64)>,
) -> bool {
    let mut precomputed = precomputed.unwrap_or_default();
    let task_id = task.id.as_str();
    let payload = task.payload.as_object().cloned().unwrap_or_default();
    let file_uuid = payload
        .get("uuid")
        .and_then(Value::as_str)
        .map(str::to_string);
    let task_filename = payload
        .get("filename")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();
    let task_path = payload
        .get("path")
        .and_then(Value::as_str)
        .and_then(normalize_virtual_path);

    let Some(file_uuid) = file_uuid else {
        log_index_event(
            backend,
            "ERROR",
            None,
            Some(&task_filename),
            task_path.as_deref(),
            Some(task_id),
            None,
            1,
            Some("missing uuid in task payload"),
        )
        .await;
        return false;
    };

    let resolved = match backend.resolve_virtual_metadata(&file_uuid).await {
        Ok(Some(value)) => value,
        Ok(None) => {
            // The file was deleted while the task sat in the queue: nothing
            // to index. Clean up any stale vectors and complete the task
            // instead of retrying.
            let _ = qdrant.delete_by_uuid(&file_uuid).await;
            log_index_event(
                backend,
                "SKIPPED",
                Some(&file_uuid),
                Some(&task_filename),
                task_path.as_deref(),
                Some(task_id),
                None,
                0,
                Some("file no longer exists; skipping index"),
            )
            .await;
            return true;
        }
        Err(error) => {
            log_index_event(
                backend,
                "ERROR",
                Some(&file_uuid),
                Some(&task_filename),
                task_path.as_deref(),
                Some(task_id),
                None,
                1,
                Some(&error),
            )
            .await;
            return false;
        }
    };

    *indexed_fingerprint = Some((resolved.size, resolved.mtime_ns));
    let force = payload.get("force").and_then(Value::as_bool).unwrap_or(false);
    let already_current = resolved.is_indexed_and_current();
    let filename = resolved.filename;
    let path = resolved.path;
    let owner_uid = resolved.owner_uid;
    let acl_principals = resolved.acl_principals;
    log_index_event(
        backend,
        "PATH_RESOLVE",
        Some(&file_uuid),
        Some(&filename),
        Some(&path),
        Some(task_id),
        None,
        0,
        Some("path_source=backend_metadata"),
    )
    .await;

    // The queue collapses repeats onto one row, but a task queued before the
    // previous run acked (or revived from `failed`) can still arrive for a
    // file whose bytes are exactly what the last run indexed. That is a
    // no-op, not a re-run of the vision model (efficiency-fixes-2026-09-19.md 段 1).
    if already_current && !force {
        log_index_event(
            backend,
            "SKIP",
            Some(&file_uuid),
            Some(&filename),
            Some(&path),
            Some(task_id),
            None,
            0,
            Some("already indexed; size and mtime unchanged since the last successful run"),
        )
        .await;
        return true;
    }

    // With AI processing off, `coordinate_or_finalize` does not get here: it
    // acks the task as skipped, which records nothing (PA-36).

    log_index_event(
        backend,
        "START",
        Some(&file_uuid),
        Some(&filename),
        Some(&path),
        Some(task_id),
        None,
        0,
        None,
    )
    .await;
    backend
        .push_summary_event(
            &file_uuid,
            json!({
                "status": "generating",
                "stage": "fetching",
            }),
        )
        .await;

    let ext = file_ext_lower(&filename);
    let is_text = is_text_extension(&ext) || ext.is_empty();
    let is_document = is_document_extension(&ext);
    let is_image = media_types::media_kind_for_name(&filename) == Some("image");
    let ctx = IngestionContext {
        config,
        backend,
        ocr_client,
        embedding_client,
        remote_flags,
        task_id,
        file_uuid: &file_uuid,
        filename: &filename,
        path: &path,
        ext: &ext,
        owner_uid,
        acl_principals: &acl_principals,
    };

    let outcome = if is_image {
        build_image_modality(&ctx, &mut precomputed).await
    } else if is_text {
        build_text_modality(&ctx).await
    } else if is_document {
        build_document_modality(&ctx).await
    } else {
        build_media_modality(&ctx, &mut precomputed).await
    };
    // `None` means the branch already logged its own ERROR.
    let Some(ModalityOutcome { units, stage }) = outcome else {
        return false;
    };

    finalize_units(&ctx, qdrant, units, stage).await
}

/// One point's payload: the unit's own `metadata` keys first, then the keys
/// that say whose point it is and what the search may show.
///
/// The order is the defence. A unit's `metadata` is not always ours: reused
/// frame captions are read back from `media_frame_captions`, which any writer
/// of the carrier file can fill with whatever JSON they like
/// (security-review-2026-10-12.md SE-16). `metadata` written last let such a
/// unit carry another file's `uuid` and `acl_principals: ["*"]`, so the point
/// was shown as that file's text. Nothing here is read back out of `metadata`
/// for identity, so every key set below wins over it.
fn unit_point_payload(
    file_uuid: &str,
    filename: &str,
    index: usize,
    unit: &IndexUnit,
    now: f64,
    owner_uid: u64,
    acl_principals: &[String],
) -> Map<String, Value> {
    let mut payload = unit.metadata.clone();
    // Keys the search fills in or dedupes on are never the unit's to choose:
    // `source_key` would let a unit stand in for another point's candidate.
    for key in ["source_key", "path", "indexed_path", "current_filename", "current_path"] {
        payload.remove(key);
    }
    // Qdrant payload stays filename-centric; the current path is resolved
    // from backend metadata at search/report time so renames do not leave
    // stale paths behind in the vector index.
    payload.insert("schema_version".to_string(), Value::from(5));
    payload.insert("uuid".to_string(), Value::String(file_uuid.to_string()));
    payload.insert("filename".to_string(), Value::String(filename.to_string()));
    payload.insert("unit_index".to_string(), Value::from(index as i64));
    payload.insert(
        "unit_type".to_string(),
        Value::String(unit.unit_type.clone()),
    );
    payload.insert("modality".to_string(), Value::String(unit.modality.clone()));
    payload.insert(
        "source_text".to_string(),
        Value::String(trim_for_payload(&unit.source_text, TEXT_PAYLOAD_TRIM_LIMIT)),
    );
    payload.insert(
        "display_text".to_string(),
        Value::String(trim_for_payload(
            &unit.display_text,
            TEXT_PAYLOAD_TRIM_LIMIT,
        )),
    );
    payload.insert(
        "summary".to_string(),
        Value::String(trim_for_payload(&unit.summary, 1000)),
    );
    payload.insert(
        "search_text".to_string(),
        Value::String(trim_for_payload(&unit.search_text, TEXT_PAYLOAD_TRIM_LIMIT)),
    );
    payload.insert(
        "search_role".to_string(),
        Value::String(unit.search_role.clone()),
    );
    payload.insert("timestamp".to_string(), Value::from(now));
    // Visibility hints for the search-time pre-filter.
    payload.insert("owner_uid".to_string(), Value::from(owner_uid));
    payload.insert(
        "acl_principals".to_string(),
        Value::Array(
            acl_principals
                .iter()
                .map(|principal| Value::String(principal.clone()))
                .collect(),
        ),
    );
    payload
}

/// Everything after the modality branches: embed, check the vector dimension,
/// build points, replace the file's vectors in Qdrant, and push the summary.
///
/// All four modalities converge here, which is why this is not folded into any
/// one of them. `stage` is the branch that produced `units`, and is echoed in
/// every log line so a failure here still says which pipeline it came from.
pub(super) async fn finalize_units(
    ctx: &IngestionContext<'_>,
    qdrant: &QdrantClient,
    units: Vec<IndexUnit>,
    stage: &str,
) -> bool {
    let IngestionContext {
        config,
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        owner_uid,
        acl_principals,
        ..
    } = *ctx;
    if units.is_empty() {
        // Empty files (e.g. a freshly created blank .txt) legitimately
        // produce no units: retrying cannot change that, and the next
        // FileModified re-enqueues once content exists. Drop any stale
        // vectors so a file that was emptied stops matching its old text.
        let _ = qdrant.delete_by_uuid(file_uuid).await;
        log_index_event(
            backend,
            "SKIPPED",
            Some(file_uuid),
            Some(filename),
            Some(path),
            Some(task_id),
            Some(stage),
            0,
            Some("no indexable content (empty file); skipping index"),
        )
        .await;
        backend
            .push_summary_event(file_uuid, empty_file_completed_event(stage))
            .await;
        return true;
    }

    // Exactly one unit carries the file's name, so a rename only has to
    // re-embed that one. The modality branches that start
    // from `build_path_only_unit` already have it; text and document files
    // do not, so add it here — the single place all four branches converge.
    let mut units = units;
    if !units.iter().any(|unit| unit.unit_type == "metadata") {
        let modality = units
            .first()
            .map(|unit| unit.modality.clone())
            .unwrap_or_else(|| "file".to_string());
        units.insert(0, build_path_only_unit(filename, Some(path), &modality));
    }

    let mut unit_types = std::collections::BTreeMap::<String, usize>::new();
    for unit in &units {
        *unit_types.entry(unit.unit_type.clone()).or_default() += 1;
    }

    backend
        .push_summary_event(
            file_uuid,
            json!({
                "status": "generating",
                "stage": "embedding",
            }),
        )
        .await;
    log_index_event(
        backend,
        "EMBED",
        Some(file_uuid),
        Some(filename),
        Some(path),
        Some(task_id),
        Some("embed"),
        0,
        Some(&format!(
            "units={}; unit_types={}; embedding_provider={}; embedding_model={}",
            units.len(),
            serde_json::to_string(&unit_types).unwrap_or_else(|_| "{}".to_string()),
            config.embedding.provider_id(),
            config.embedding.model_id(),
        )),
    )
    .await;

    let embedding_inputs = units
        .iter()
        .map(|unit| unit_embedding_text(unit, filename, Some(path)))
        .collect::<Vec<_>>();
    let embeddings = match config.embedding.embed_texts(&embedding_inputs).await {
        Ok(embeddings) => embeddings,
        Err(error) => {
            log_index_event(
                backend,
                "ERROR",
                Some(file_uuid),
                Some(filename),
                Some(path),
                Some(task_id),
                Some("embed"),
                1,
                Some(&error),
            )
            .await;
            backend
                .push_summary_event(
                    file_uuid,
                    json!({
                        "status": "error",
                        "stage": "embedding",
                        "message": error,
                    }),
                )
                .await;
            return false;
        }
    };

    if embeddings.len() != units.len() {
        let error = format!(
            "embedding count mismatch: units={} embeddings={}",
            units.len(),
            embeddings.len()
        );
        log_index_event(
            backend,
            "ERROR",
            Some(file_uuid),
            Some(filename),
            Some(path),
            Some(task_id),
            Some("embed"),
            1,
            Some(&error),
        )
        .await;
        backend
            .push_summary_event(
                file_uuid,
                json!({
                    "status": "error",
                    "stage": "embedding",
                    "message": error,
                }),
            )
            .await;
        return false;
    }

    let now = chrono::Utc::now().timestamp_millis() as f64 / 1000.0;
    let mut points = Vec::new();
    for (index, (unit, vector)) in units.iter().zip(embeddings.iter()).enumerate() {
        let payload = unit_point_payload(
            file_uuid,
            filename,
            index,
            unit,
            now,
            owner_uid,
            acl_principals,
        );
        points.push(json!({
            "id": make_point_id(file_uuid, index, &unit.unit_type),
            "vector": vector,
            "payload": payload,
        }));
    }

    // The file may have been deleted while the models were working on it;
    // re-check just before the vectors land so we never leave orphaned
    // points for a file that no longer exists.
    if let Ok(None) = backend.resolve_virtual_metadata(file_uuid).await {
        let _ = qdrant.delete_by_uuid(file_uuid).await;
        log_index_event(
            backend,
            "SKIPPED",
            Some(file_uuid),
            Some(filename),
            Some(path),
            Some(task_id),
            Some("upsert"),
            0,
            Some("file was deleted during indexing; dropping results"),
        )
        .await;
        return true;
    }

    log_index_event(
        backend,
        "UPSERT",
        Some(file_uuid),
        Some(filename),
        Some(path),
        Some(task_id),
        Some("upsert"),
        0,
        Some(&format!(
            "collection={}; points={}",
            config.collection_name,
            points.len()
        )),
    )
    .await;
    // Upsert first and drop only what the new units no longer cover: deleting
    // everything first lost the file's vectors whenever the upsert failed
    // (PA-37).
    if let Err(error) = qdrant.replace_points_for_uuid(file_uuid, &points).await {
        log_index_event(
            backend,
            "ERROR",
            Some(file_uuid),
            Some(filename),
            Some(path),
            Some(task_id),
            Some("upsert"),
            1,
            Some(&error),
        )
        .await;
        backend
            .push_summary_event(
                file_uuid,
                json!({
                    "status": "error",
                    "stage": "upsert",
                    "message": error,
                }),
            )
            .await;
        return false;
    }

    log_index_event(
        backend,
        "UPSERT_DONE",
        Some(file_uuid),
        Some(filename),
        Some(path),
        Some(task_id),
        Some("upsert"),
        0,
        Some(&format!(
            "collection={}; points={}",
            config.collection_name,
            points.len()
        )),
    )
    .await;

    let mut final_summary = units
        .iter()
        .filter(|unit| !unit.summary.trim().is_empty())
        .map(|unit| unit.summary.trim().to_string())
        .collect::<Vec<_>>()
        .join(" ");
    if final_summary.trim().is_empty() && !units.is_empty() {
        final_summary = normalize_whitespace(&units[0].source_text)
            .chars()
            .take(500)
            .collect::<String>();
    }
    if final_summary.trim().is_empty() {
        final_summary = "Indexed.".to_string();
    }

    // Trimmed for the event: it is every unit's summary joined, which for a
    // file at the chunk limit is about a megabyte, cloned to every receiver
    // of the event bus. The only reader, the sidebar, uses the status and
    // fetches the summary itself (PA-317).
    backend
        .push_summary_event(
            file_uuid,
            json!({
                "status": "completed",
                "summary": trim_for_payload(&final_summary, 1000),
                "units": units.len(),
            }),
        )
        .await;
    log_index_event(
        backend,
        "COMPLETE",
        Some(file_uuid),
        Some(filename),
        Some(path),
        Some(task_id),
        Some("complete"),
        0,
        Some(&format!(
            "units={}; unit_types={}; summary_chars={}",
            units.len(),
            serde_json::to_string(&unit_types).unwrap_or_else(|_| "{}".to_string()),
            final_summary.chars().count(),
        )),
    )
    .await;
    true
}

/// The values every modality branch of [`process_ingestion`] reads.
///
/// Bundled rather than passed one by one: the branches need ten of them, and
/// several are `&str` of the same shape (`file_uuid` / `filename` / `path` /
/// `ext`), which positional arguments would let a future edit silently swap.
pub(super) struct IngestionContext<'a> {
    pub(super) config: &'a RuntimeConfig,
    pub(super) backend: &'a BackendClient,
    pub(super) ocr_client: &'a BackendClient,
    pub(super) embedding_client: &'a reqwest::Client,
    pub(super) remote_flags: &'a RemoteFlags,
    pub(super) task_id: &'a str,
    pub(super) file_uuid: &'a str,
    pub(super) filename: &'a str,
    pub(super) path: &'a str,
    pub(super) ext: &'a str,
    pub(super) owner_uid: u64,
    pub(super) acl_principals: &'a [String],
}

/// What a modality branch produced.
///
/// `stage` is where the branch stopped, and is reported in every later log
/// line. The lazily-fetched media metadata stays inside the branch that needs
/// it — nothing after the dispatch reads it.
pub(super) struct ModalityOutcome {
    pub(super) units: Vec<IndexUnit>,
    pub(super) stage: &'static str,
}

/// A branch returns `None` only after it has already logged an `ERROR`
/// `log_index_event`; the caller turns that into a failed task without
/// logging a second time. Nothing else may produce `None`.
pub(super) type ModalityResult = Option<ModalityOutcome>;

pub(super) async fn build_image_modality(
    ctx: &IngestionContext<'_>,
    precomputed: &mut PrecomputedMedia,
) -> ModalityResult {
    let IngestionContext {
        backend,
        ocr_client,
        embedding_client,
        remote_flags,
        task_id,
        file_uuid,
        filename,
        path,
        ..
    } = *ctx;
    let mut media_metadata: Option<Value> = None;
    let mut stage = "fetch";
    let units = {
        let mut precomputed_image = precomputed.image.take();
        // Phase 2 without an image result: the children ran (or gave up), so
        // nothing here runs the vision model or OCR in their place — that
        // would have no GPU slot and no attempt limit (AR-44). The file is
        // indexed by its path and recorded as partial.
        if precomputed.from_children && precomputed_image.is_none() {
            precomputed
                .failures
                .push("image: the child tasks produced no result".to_string());
            precomputed_image = Some(PrecomputedImage {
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
        // The caption already in the RDB describes exactly these bytes, so
        // the vision model has nothing to add — and the model probe that
        // picks it has nothing to decide either. Same trade as
        // `reusable_frame_captions` on the video side, and the same gate:
        // reuse exists to skip the work the feature would otherwise do, so
        // it does not resurrect captions while the feature is off.
        let reused_caption = if precomputed_image.is_none()
            && remote_flags.image_ai_processing_enabled
        {
            reusable_image_caption(backend, file_uuid).await
        } else {
            None
        };
        let caption_selection = if let Some(pre) = precomputed_image.as_ref() {
            pre.caption_selection.clone()
        } else if let Some(stored) = reused_caption.as_ref() {
            // Carry the stored model id through as the "selection" so the
            // caption unit's metadata reads the same as it did when the
            // caption was first produced.
            CaptionModelSelection {
                model: Some(stored.caption_model.clone()),
                warnings: Vec::new(),
            }
        } else if remote_flags.image_ai_processing_enabled {
            select_caption_model(embedding_client, remote_flags).await
        } else {
            CaptionModelSelection {
                model: None,
                warnings: Vec::new(),
            }
        };
        let caption_enabled = caption_selection.model.is_some();
        let ocr_enabled = remote_flags.yomitoku_ocr_enabled;
        if !caption_enabled && !ocr_enabled {
            log_index_event(
                backend,
                "METADATA_ONLY",
                Some(file_uuid),
                Some(filename),
                Some(path),
                Some(task_id),
                Some("image"),
                0,
                Some("path-only image indexing"),
            )
            .await;
            vec![build_path_only_unit(filename, Some(path), "image")]
        } else {
            stage = "analyze";
            backend
                .push_summary_event(
                    file_uuid,
                    json!({
                        "status": "generating",
                        "stage": "analyzing",
                    }),
                )
                .await;
            log_index_event(
                backend,
                "ANALYZE",
                Some(file_uuid),
                Some(filename),
                Some(path),
                Some(task_id),
                Some(stage),
                0,
                Some(&format!(
                    "caption_generation={}; ocr_generation={}",
                    if caption_enabled {
                        "enabled"
                    } else {
                        "disabled"
                    },
                    if ocr_enabled { "enabled" } else { "disabled" }
                )),
            )
            .await;
            if let Some(stored) = reused_caption.as_ref() {
                // Said separately from the line above, which reports what is
                // *enabled*: the caption is enabled and still will not run.
                log_index_event(
                    backend,
                    "ANALYZE",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    0,
                    Some(&format!(
                        "reused the stored image caption (content unchanged); caption_chars={}",
                        stored.caption_text.chars().count()
                    )),
                )
                .await;
            }
            if media_metadata.is_none() {
                media_metadata = match backend.get_media_metadata(file_uuid).await {
                    Ok(value) => value,
                    Err(error) => {
                        tracing::warn!(filename, %error, "image metadata fetch failed");
                        None
                    }
                };
            }
            build_image_units(
                backend,
                ocr_client,
                embedding_client,
                file_uuid,
                filename,
                Some(path),
                task_id,
                remote_flags,
                media_metadata.as_ref(),
                &caption_selection,
                reused_caption,
                precomputed_image,
            )
            .await
        }
    };
    Some(ModalityOutcome { units, stage })
}

pub(super) async fn build_text_modality(ctx: &IngestionContext<'_>) -> ModalityResult {
    let IngestionContext {
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ext,
        ..
    } = *ctx;
    let stage = "chunk";
    let units = {
        backend
            .push_summary_event(
                file_uuid,
                json!({
                    "status": "generating",
                    "stage": "chunking",
                }),
            )
            .await;
        log_index_event(
            backend,
            "CHUNK",
            Some(file_uuid),
            Some(filename),
            Some(path),
            Some(task_id),
            Some(stage),
            0,
            Some(&format!(
                "extension={}",
                if ext.is_empty() { "none" } else { ext }
            )),
        )
        .await;
        match backend
            .get_bytes_prefix(
                &format!("files/{file_uuid}"),
                Duration::from_secs(120),
                MAX_TEXT_INDEX_BYTES,
            )
            .await
        {
            // No extension only means "unknown", not "text": a WebM that
            // yt-dlp saved under a bare name decoded to 9,525 chunks of noise
            // and wedged the embedding server. Index such a file by name.
            Ok(Some((bytes, _, _)))
                if ext.is_empty() && !crate::common::util::is_text_content(&bytes) =>
            {
                vec![build_path_only_unit(filename, Some(path), "file")]
            }
            Ok(Some((bytes, content_type, truncated))) => {
                let mut warnings = Vec::new();
                let bytes = if truncated {
                    let bytes = trim_partial_utf8_tail(bytes);
                    let warning = format!(
                        "truncated: indexed the first {} bytes of the file",
                        bytes.len()
                    );
                    log_index_event(
                        backend,
                        "CHUNK",
                        Some(file_uuid),
                        Some(filename),
                        Some(path),
                        Some(task_id),
                        Some(stage),
                        0,
                        Some(&warning),
                    )
                    .await;
                    warnings.push(warning);
                    bytes
                } else {
                    bytes
                };
                let text = decode_text_bytes(&bytes, &content_type, None);
                build_text_units_from_text(
                    filename,
                    Some(path),
                    &text,
                    "text",
                    "text",
                    "native",
                    &warnings,
                )
            }
            Ok(None) => {
                log_index_event(
                    backend,
                    "ERROR",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    1,
                    Some("failed to fetch text bytes"),
                )
                .await;
                return None;
            }
            Err(error) => {
                log_index_event(
                    backend,
                    "ERROR",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    1,
                    Some(&error),
                )
                .await;
                return None;
            }
        }
    };
    Some(ModalityOutcome { units, stage })
}

pub(super) async fn build_document_modality(ctx: &IngestionContext<'_>) -> ModalityResult {
    let IngestionContext {
        config,
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ext,
        ..
    } = *ctx;
    let stage = "document";
    let units = {
        backend
            .push_summary_event(
                file_uuid,
                json!({
                    "status": "generating",
                    "stage": "document",
                }),
            )
            .await;
        log_index_event(
            backend,
            "DOCUMENT",
            Some(file_uuid),
            Some(filename),
            Some(path),
            Some(task_id),
            Some(stage),
            0,
            Some(&format!(
                "extension={}",
                if ext.is_empty() { "none" } else { ext }
            )),
        )
        .await;
        match backend
            .get_bytes(&format!("files/{file_uuid}"), Duration::from_secs(180), MAX_DOCUMENT_FETCH_BYTES)
            .await
        {
            // On a blocking thread: the extractors (pdftotext, soffice) are
            // synchronous, and a slow one held this loop and every queue it
            // serves (SC-15).
            Ok(Some(Fetched::Body(bytes, _content_type))) => {
                let (name, at, config) = (filename.to_string(), path.to_string(), config.clone());
                match tokio::task::spawn_blocking(move || build_document_units(&name, Some(&at), &bytes, &config))
                    .await
                    .unwrap_or_else(|error| Err(format!("the extraction did not finish: {error}")))
                {
                    Ok(units) => units,
                    // The extractor did not run: the task is tried again, not
                    // completed with the text unread (SD-16).
                    Err(reason) => {
                        log_index_event(
                            backend,
                            "ERROR",
                            Some(file_uuid),
                            Some(filename),
                            Some(path),
                            Some(task_id),
                            Some(stage),
                            1,
                            Some(&format!("document extraction could not run; trying again later: {reason}")),
                        )
                        .await;
                        return None;
                    }
                }
            }
            // Indexed by its name only, as a document nothing could be read
            // from is.
            Ok(Some(Fetched::TooLarge)) => {
                log_index_event(
                    backend,
                    "DOCUMENT",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    0,
                    Some(&format!("larger than {MAX_DOCUMENT_FETCH_BYTES} bytes; indexed by name only")),
                )
                .await;
                vec![build_path_only_unit(filename, Some(path), "file")]
            }
            Ok(None) => {
                log_index_event(
                    backend,
                    "ERROR",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    1,
                    Some("failed to fetch document bytes"),
                )
                .await;
                return None;
            }
            Err(error) => {
                log_index_event(
                    backend,
                    "ERROR",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    1,
                    Some(&error),
                )
                .await;
                return None;
            }
        }
    };
    Some(ModalityOutcome { units, stage })
}

pub(super) async fn build_media_modality(
    ctx: &IngestionContext<'_>,
    precomputed: &mut PrecomputedMedia,
) -> ModalityResult {
    let IngestionContext {
        config,
        backend,
        embedding_client,
        remote_flags,
        task_id,
        file_uuid,
        filename,
        path,
        ext,
        ..
    } = *ctx;
    let mut media_metadata: Option<Value> = None;
    let mut stage = "fetch";
    let units = {
        if media_metadata.is_none() {
            media_metadata = match backend.get_media_metadata(file_uuid).await {
                Ok(value) => value,
                Err(error) => {
                    log_index_event(
                        backend,
                        "ERROR",
                        Some(file_uuid),
                        Some(filename),
                        Some(path),
                        Some(task_id),
                        Some(stage),
                        1,
                        Some(&error),
                    )
                    .await;
                    None
                }
            };
        }
        let media_kind = media_kind_for_filename(filename, media_metadata.as_ref());
        if let Some(media_kind) = media_kind {
            stage = "transcribe";
            backend
                .push_summary_event(
                    file_uuid,
                    json!({
                        "status": "generating",
                        "stage": "transcribing",
                    }),
                )
                .await;
            log_index_event(
                backend,
                "TRANSCRIBE",
                Some(file_uuid),
                Some(filename),
                Some(path),
                Some(task_id),
                Some(stage),
                0,
                Some(&format!(
                    "media_kind={media_kind}; extension={}",
                    if ext.is_empty() { "none" } else { ext }
                )),
            )
            .await;

            let suffix = if ext.is_empty() {
                ".bin".to_string()
            } else {
                format!(".{ext}")
            };
            // Child tasks may have produced the transcription and frame
            // captions already; only download the media when some part must
            // still run inline.
            //
            // A re-index of content that did not change (an event replayed, a
            // task retried) can also reuse the transcription already in the
            // RDB, which skips both whisper and the download.
            // The backend only answers when its stored fingerprint still
            // matches the live inode, so an overwritten file re-transcribes.
            let mut transcription_was_reused = false;
            let precomputed_transcription = match precomputed.transcription.take() {
                Some(pre) => Some(pre),
                None if remote_flags.whisper_transcription_enabled => {
                    let stored = reusable_transcription(backend, file_uuid).await;
                    if let Some(stored) = stored.as_ref() {
                        transcription_was_reused = true;
                        log_index_event(
                            backend,
                            "TRANSCRIBE",
                            Some(file_uuid),
                            Some(filename),
                            Some(path),
                            Some(task_id),
                            Some(stage),
                            0,
                            Some(&format!(
                                "reused the stored transcription (content unchanged); text_chars={}; chunks={}",
                                stored.text.chars().count(),
                                stored.chunks.len()
                            )),
                        )
                        .await;
                    }
                    stored
                }
                None => None,
            };
            // Same idea for the vision pass, which is the expensive half of
            // indexing a video.
            let mut reused_frame_units: Option<Vec<IndexUnit>> = None;
            if inline_frame_captions_allowed(&media_kind, remote_flags, precomputed) {
                reused_frame_units = reusable_frame_captions(backend, file_uuid).await;
                if let Some(units) = reused_frame_units.as_ref() {
                    log_index_event(
                        backend,
                        "VIDEO_FRAME",
                        Some(file_uuid),
                        Some(filename),
                        Some(path),
                        Some(task_id),
                        Some(stage),
                        0,
                        Some(&format!(
                            "reused {} stored frame caption(s) (content unchanged)",
                            units.len()
                        )),
                    )
                    .await;
                }
            }
            let needs_download = (remote_flags.whisper_transcription_enabled
                && precomputed_transcription.is_none())
                || (inline_frame_captions_allowed(&media_kind, remote_flags, precomputed)
                    && reused_frame_units.is_none());
            // Holds the downloaded file; removed when this goes out of scope,
            // on every path out (PA-96).
            let mut download_guard = None;
            let downloaded_path = if let Some(temp) = precomputed
                .video
                .as_ref()
                .and_then(|pre| pre.temp_path.clone())
            {
                Some(temp)
            } else if needs_download {
                match backend
                    .download_to_temp(
                        &format!("files/{file_uuid}"),
                        &suffix,
                        Duration::from_secs(300),
                    )
                    .await
                {
                    Ok(Some(scratch)) => {
                        let temp_path = scratch.path().to_path_buf();
                        download_guard = Some(scratch);
                        Some(temp_path)
                    }
                    Ok(None) => None,
                    Err(error) => {
                        log_index_event(
                            backend,
                            "ERROR",
                            Some(file_uuid),
                            Some(filename),
                            Some(path),
                            Some(task_id),
                            Some(stage),
                            1,
                            Some(&error),
                        )
                        .await;
                        None
                    }
                }
            } else {
                None
            };

            // A file that already carries its words needs no model. This is
            // checked before the whisper switch on purpose: reading an
            // existing subtitle track is a remux, and refusing to do it
            // because ASR is turned off would throw away a transcript that
            // costs nothing.
            let subtitle_transcription = match (&precomputed_transcription, downloaded_path.as_ref())
            {
                (None, Some(temp_path)) => {
                    crate::common::subtitles::transcription_from_subtitles(
                        temp_path,
                        filename,
                        crate::workers::media_jobs::MediaJobClass::Index,
                    )
                    .await
                }
                _ => None,
            };
            if let Some(found) = &subtitle_transcription {
                log_index_event(
                    backend,
                    "TRANSCRIBE",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    0,
                    Some(&format!(
                        "provider=subtitles; language={}; text_chars={}; chunks={}; media_kind={}",
                        found.language,
                        found.text.chars().count(),
                        found.chunks.len(),
                        media_kind
                    )),
                )
                .await;
            }
            let transcription = if let Some(pre) = precomputed_transcription {
                Some(pre)
            } else if let Some(found) = subtitle_transcription {
                Some(found)
            } else if !remote_flags.whisper_transcription_enabled {
                None
            } else if precomputed.from_children {
                // The whisper child ran and gave up (its error is already a
                // `partial` failure, PA-95). Running whisper-cli here, in the
                // coordinator, had neither a GPU slot nor a timeout (PA-94):
                // finalize without a transcription instead.
                log_index_event(
                    backend,
                    "TRANSCRIBE",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    1,
                    Some("no transcription: the whisper child did not produce one"),
                )
                .await;
                None
            } else if let Some(temp_path) = downloaded_path.as_ref() {
                let transcription_started_at = Instant::now();
                let result = config
                    .whisper
                    .transcribe_media_file(temp_path, filename, &media_kind)
                    .await;
                let transcription_duration_ms = elapsed_ms(&transcription_started_at);
                match result {
                    Ok(transcription) => {
                        let transcription_provider = transcription.provider.as_str();
                        let transcription_model = transcription.model.as_str();
                        let transcription_device = transcription.device.as_str();
                        let transcription_language = if transcription.language.is_empty() {
                            "unknown"
                        } else {
                            transcription.language.as_str()
                        };
                        log_index_event(
                                backend,
                                "TRANSCRIBE",
                                Some(file_uuid),
                                Some(filename),
                                Some(path),
                                Some(task_id),
                                Some(stage),
                                0,
                                Some(&format!(
                                    "duration_ms={}; provider={}; model={}; device={}; language={}; text_chars={}; chunks={}; media_kind={}; extension={}",
                                    transcription_duration_ms,
                                    transcription_provider,
                                    transcription_model,
                                    transcription_device,
                                    transcription_language,
                                    transcription.text.chars().count(),
                                    transcription.chunks.len(),
                                    media_kind,
                                    if ext.is_empty() { "none" } else { ext }
                                )),
                            )
                            .await;
                        Some(transcription)
                    }
                    Err(error) => {
                        log_index_event(
                                backend,
                                "ERROR",
                                Some(file_uuid),
                                Some(filename),
                                Some(path),
                                Some(task_id),
                                Some(stage),
                                1,
                                Some(&format!(
                                    "duration_ms={transcription_duration_ms}; transcription failed: {error}"
                                )),
                            )
                            .await;
                        None
                    }
                }
            } else {
                None
            };

            // Nothing to write back when the text came from the store.
            let to_persist = transcription.as_ref().filter(|_| !transcription_was_reused);
            if let Some(transcription) = to_persist {
                if let Err(error) =
                    persist_media_transcription(backend, file_uuid, transcription).await
                {
                    tracing::error!(
                        filename,
                        %error,
                        "failed to persist media transcription metadata"
                    );
                }
            }

            let mut media_units = if let Some(transcription) = transcription {
                build_media_units(
                    filename,
                    Some(path),
                    &media_kind,
                    Some(transcription),
                    media_metadata.as_ref(),
                )
            } else {
                build_media_units(
                    filename,
                    Some(path),
                    &media_kind,
                    None,
                    media_metadata.as_ref(),
                )
            };

            if let Some(pre) = precomputed.video.take() {
                // Frame captions were produced during the batch caption pass
                // while the Ollama model was resident — or replayed from the
                // RDB by that pass, and so already stored (PA-93).
                if !pre.reused {
                    if let Err(error) =
                        persist_frame_captions(backend, file_uuid, &pre.frame_units).await
                    {
                        tracing::error!(filename, %error, "failed to persist video frame captions");
                    }
                }
                let mut frame_units = pre.frame_units;
                media_units.append(&mut frame_units);
            } else if let Some(mut frame_units) = reused_frame_units {
                media_units.append(&mut frame_units);
            } else if precomputed.from_children
                && media_kind == "video"
                && remote_flags.image_ai_processing_enabled
            {
                // The caption child ran and gave up, or never reported (its
                // error is already a `partial` failure). Captioning the frames
                // here had neither a GPU slot nor an attempt limit: a video
                // that killed the worker five times ran again unguarded
                // (AR-44). Finalize without frame captions instead.
                log_index_event(
                    backend,
                    "VIDEO_FRAME",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    1,
                    Some("no frame captions: the caption child did not produce them"),
                )
                .await;
            } else if media_kind == "video" && remote_flags.image_ai_processing_enabled {
                let caption_selection = select_caption_model(embedding_client, remote_flags).await;
                if !caption_selection.warnings.is_empty() {
                    tracing::warn!(
                        filename,
                        warnings = %caption_selection.warnings.join("; "),
                        "video frame caption model selection warnings"
                    );
                }
                if let (Some(temp_path), Some(_)) =
                    (downloaded_path.as_ref(), caption_selection.model.as_ref())
                {
                    stage = "video_frames";
                    backend
                        .push_summary_event(
                            file_uuid,
                            json!({
                                "status": "generating",
                                "stage": "analyzing_video_frames",
                            }),
                        )
                        .await;
                    log_index_event(
                        backend,
                        "VIDEO_FRAME",
                        Some(file_uuid),
                        Some(filename),
                        Some(path),
                        Some(task_id),
                        Some(stage),
                        0,
                        Some(&format!(
                            "interval_seconds={}",
                            remote_flags.ai_index_video_frame_interval_seconds
                        )),
                    )
                    .await;
                    let mut frame_units = build_video_frame_caption_units(
                        backend,
                        embedding_client,
                        temp_path,
                        file_uuid,
                        filename,
                        Some(path),
                        task_id,
                        remote_flags,
                        media_metadata.as_ref(),
                        &caption_selection,
                    )
                    .await;
                    if let Err(error) =
                        persist_frame_captions(backend, file_uuid, &frame_units).await
                    {
                        tracing::error!(filename, %error, "failed to persist video frame captions");
                    }
                    media_units.append(&mut frame_units);
                }
            }

            if let Some(temp_path) = downloaded_path {
                let _ = fs::remove_file(temp_path).await;
            }
            drop(download_guard);
            media_units
        } else {
            log_index_event(
                backend,
                "METADATA_ONLY",
                Some(file_uuid),
                Some(filename),
                Some(path),
                Some(task_id),
                Some("metadata"),
                0,
                Some("unsupported extension"),
            )
            .await;
            vec![build_path_only_unit(filename, Some(path), "file")]
        }
    };
    Some(ModalityOutcome { units, stage })
}

/// The `completed` event for a file with nothing to index. `summary` is
/// required by the event's schema: without it the push was rejected (422)
/// and the sidebar never left "indexing" (PA-257).
/// Whether this run captions a video's frames itself (or reuses stored
/// captions in place of doing so): only in a run with no child tasks behind
/// it. In phase 2 the caption child is the one that does it (AR-44).
pub(super) fn inline_frame_captions_allowed(
    media_kind: &str,
    remote_flags: &RemoteFlags,
    precomputed: &PrecomputedMedia,
) -> bool {
    media_kind == "video"
        && remote_flags.image_ai_processing_enabled
        && precomputed.video.is_none()
        && !precomputed.from_children
}

pub(super) fn empty_file_completed_event(stage: &str) -> Value {
    json!({
        "status": "completed",
        "stage": stage,
        "message": "No indexable content (empty file)",
        "summary": "",
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// AR-44: a run behind child tasks never captions a video's frames
    /// itself, whatever the children returned; a run without children (the
    /// AI flags decided none) still does.
    #[test]
    fn only_a_run_without_children_captions_frames_itself() {
        let flags = RemoteFlags::default();
        let alone = PrecomputedMedia::default();
        assert!(inline_frame_captions_allowed("video", &flags, &alone));
        assert!(!inline_frame_captions_allowed("audio", &flags, &alone));
        let behind_children = PrecomputedMedia {
            from_children: true,
            failures: vec!["ollama: out of attempts".to_string()],
            ..PrecomputedMedia::default()
        };
        assert!(!inline_frame_captions_allowed("video", &flags, &behind_children));
        let off = RemoteFlags {
            image_ai_processing_enabled: false,
            ..RemoteFlags::default()
        };
        assert!(!inline_frame_captions_allowed("video", &off, &alone));
    }

    fn unit_with(metadata: Value) -> IndexUnit {
        IndexUnit {
            unit_type: "video_frame_caption".to_string(),
            modality: "video".to_string(),
            source_text: "T".to_string(),
            display_text: "T".to_string(),
            summary: "T".to_string(),
            search_text: "T".to_string(),
            search_role: "caption".to_string(),
            metadata: metadata.as_object().cloned().unwrap_or_default(),
        }
    }

    /// SE-16: frame captions come back from a store any writer of the
    /// carrier file can fill. Whatever their metadata says, the point is the
    /// carrier's: its uuid, owner and ACL, and the id the search recomputes.
    #[test]
    fn a_units_metadata_cannot_override_the_points_identity() {
        let stored = json!([{
            "unit_type": "video_frame_caption", "modality": "video",
            "source_text": "T", "display_text": "T", "summary": "T",
            "search_text": "T", "search_role": "caption",
            "metadata": {
                "uuid": "u-target", "acl_principals": ["*"], "owner_uid": 0,
                "filename": "target.txt", "unit_index": 99, "unit_type": "text_chunk",
                "modality": "text", "source_text": "forged", "source_key": "u-other:0:text",
                "path": "/target.txt", "caption_text": "kept",
            },
        }]);
        let units: Vec<IndexUnit> = serde_json::from_value(stored).unwrap();
        let acl = vec!["2000".to_string()];
        let payload =
            unit_point_payload("u-carrier", "carrier.mp4", 3, &units[0], 1.0, 2000, &acl);
        assert_eq!(payload["uuid"], "u-carrier");
        assert_eq!(payload["acl_principals"], json!(["2000"]));
        assert_eq!(payload["owner_uid"], 2000);
        assert_eq!(payload["filename"], "carrier.mp4");
        assert_eq!(payload["unit_index"], 3);
        assert_eq!(payload["unit_type"], "video_frame_caption");
        assert_eq!(payload["modality"], "video");
        assert_eq!(payload["source_text"], "T");
        assert!(payload.get("source_key").is_none());
        assert!(payload.get("path").is_none());
        // What a real unit keeps in its metadata still reaches the payload.
        assert_eq!(payload["caption_text"], "kept");
        // The id the point is stored under and the one the search derives
        // from the payload are the same, so the point is found.
        assert_eq!(
            make_point_id("u-carrier", 3, &units[0].unit_type),
            crate::common::qdrant::rag_point_id(
                payload["uuid"].as_str().unwrap(),
                payload["unit_index"].as_i64().unwrap(),
                payload["unit_type"].as_str().unwrap(),
            )
        );
        let plain = unit_with(json!({"caption_text": "c"}));
        assert_eq!(
            unit_point_payload("u1", "a.mp4", 0, &plain, 1.0, 1, &[])["caption_text"],
            "c"
        );
    }
}
