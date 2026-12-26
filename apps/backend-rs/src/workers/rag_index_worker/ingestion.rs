//! The ingestion pipeline proper: the modality dispatch and the shared finalize step.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

pub(super) async fn process_ingestion(
    config: &RuntimeConfig,
    backend: &BackendClient,
    qdrant: &Qdrant,
    task: &Task,
    remote_flags: &RemoteFlags,
    precomputed: Option<PrecomputedMedia>,
    indexed: &mut Indexed,
) -> bool {
    let mut precomputed = precomputed.unwrap_or_default();
    let task_id = task.id.as_str();
    let file = match task.payload::<RagFilePayload>() {
        Ok(file) => file,
        Err(error) => {
            log_index_event(backend, "ERROR", None, None, None, Some(task_id), None, 1, Some(&error)).await;
            return false;
        }
    };
    let file_uuid = file.uuid;
    let task_filename = file.filename;
    let task_path = normalize_virtual_path(&file.path);

    let resolved = match backend.resolve_virtual_metadata(&file_uuid).await {
        Ok(Some(value)) => value,
        Ok(None) => {
            // The file was deleted while the task sat in the queue: nothing
            // to index. Clean up any stale vectors and complete the task
            // instead of retrying.
            if let Err(error) = qdrant.delete_file_points(&file_uuid).await {
            // The vectors stay until the reconcile's sweep (or the file's next
            // index): say so rather than finish as if they were gone
            // (github-issues-2-13-2026-11-24.md A12).
            tracing::warn!(file_uuid = %file_uuid, error = %error, "RAG index: stale vectors could not be removed");
        }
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

    indexed.version = Some(resolved.content_version);
    // The children read bytes the file no longer has (it was written while
    // they ran): nothing of theirs is persisted or acked as current, and the
    // caller spawns them again for the new content (PA-35). Asked of the same
    // answer the rest of the run goes by: asked apart from it, a write between
    // the two was recorded as what the children had read
    // (project-review-fixes-2026-12-26.md).
    if precomputed.analyzed_version.is_some_and(|analyzed| analyzed != resolved.content_version) {
        indexed.outdated = true;
        return false;
    }
    let force = file.force;
    let already_current = resolved.is_indexed_and_current(&remote_flags.stages);
    let recorded_unserved = resolved.recorded_unserved();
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
        // What the last run left out is still left out: no row serves it.
        indexed.unserved = recorded_unserved;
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
    // The same classing phase 1 spawned the children by (AR-44).
    let plan = IndexPlan::for_file(backend, &file_uuid, &filename, &remote_flags.stages).await;
    indexed.unserved = plan.unserved.clone();
    let ctx = IngestionContext {
        config,
        backend,
        remote_flags,
        task_id,
        file_uuid: &file_uuid,
        filename: &filename,
        path: &path,
        ext: &ext,
        owner_uid,
        acl_principals: &acl_principals,
        version: resolved.content_version,
        waits_for_room: std::sync::atomic::AtomicBool::new(false),
    };

    let outcome = match plan.class {
        FileClass::Image => build_image_modality(&ctx, &mut precomputed).await,
        FileClass::Text => build_text_modality(&ctx).await,
        FileClass::Document => build_document_modality(&ctx).await,
        FileClass::Song => build_song_modality(&ctx).await,
        FileClass::Video | FileClass::Audio | FileClass::Other => {
            build_media_modality(&ctx, plan, &mut precomputed).await
        }
    };
    // `None` means the branch already logged its own ERROR.
    let Some(ModalityOutcome { units, stage }) = outcome else {
        return false;
    };

    let done = finalize_units(&ctx, qdrant, units, stage).await;
    indexed.waits_for_room = ctx.waits_for_room.load(std::sync::atomic::Ordering::Relaxed);
    done
}

/// One point's payload: the unit's own `metadata` keys first, then the keys
/// that say whose point it is and what the search may show.
///
/// The order is the defence. A unit's `metadata` is not always ours: reused
/// frame captions are read back from `media_frame_captions`, which any writer
/// of the carrier file can fill with whatever JSON they like
/// (security-review-fixes-2026-10-12.md SE-16). `metadata` written last let such a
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
    qdrant: &Qdrant,
    units: Vec<IndexUnit>,
    stage: &str,
) -> bool {
    if units.is_empty() {
        skip_empty_file(ctx, qdrant, stage).await;
        return true;
    }

    let mut units = units;
    add_name_unit(ctx, &mut units);
    let unit_types = unit_types_of(&units);
    announce_embedding(ctx, &units, &unit_types).await;
    let Some(embeddings) = embed_units(ctx, &units).await else {
        return false;
    };
    let points = unit_points(ctx, &units, &embeddings);
    if drop_if_file_was_deleted(ctx, qdrant).await {
        return true;
    }
    if !upsert_unit_points(ctx, qdrant, &points).await {
        return false;
    }
    if !write_unit_words(ctx, &units).await {
        return false;
    }
    let final_summary = final_summary_of(&units);
    report_completed(ctx, &units, &unit_types, &final_summary).await;
    true
}

/// A file with no units: drop its old vectors and finish it as skipped. The
/// caller returns `true` after this.
async fn skip_empty_file(ctx: &IngestionContext<'_>, qdrant: &Qdrant, stage: &str) {
    let IngestionContext {
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ..
    } = *ctx;
    // Empty files (e.g. a freshly created blank .txt) legitimately
    // produce no units: retrying cannot change that, and the next
    // FileModified re-enqueues once content exists. Drop any stale
    // vectors so a file that was emptied stops matching its old text.
    if let Err(error) = qdrant.delete_file_points(file_uuid).await {
        // The vectors stay until the reconcile's sweep (or the file's next
        // index): say so rather than finish as if they were gone
        // (github-issues-2-13-2026-11-24.md A12).
        tracing::warn!(file_uuid = %file_uuid, error = %error, "RAG index: stale vectors could not be removed");
    }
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
}

/// Adds the unit that carries the file's name when the branch made none.
fn add_name_unit(ctx: &IngestionContext<'_>, units: &mut Vec<IndexUnit>) {
    let IngestionContext { filename, path, .. } = *ctx;
    // Exactly one unit carries the file's name, so a rename only has to
    // re-embed that one. The modality branches that start
    // from `build_path_only_unit` already have it; text and document files
    // do not, so add it here — the single place all four branches converge.
    if !units.iter().any(|unit| unit.unit_type == "metadata") {
        let modality = units
            .first()
            .map(|unit| unit.modality.clone())
            .unwrap_or_else(|| "file".to_string());
        units.insert(0, build_path_only_unit(filename, Some(path), &modality));
    }
}

/// How many units of each type, for the `EMBED` and `COMPLETE` log lines.
fn unit_types_of(units: &[IndexUnit]) -> std::collections::BTreeMap<String, usize> {
    let mut unit_types = std::collections::BTreeMap::<String, usize>::new();
    for unit in units {
        *unit_types.entry(unit.unit_type.clone()).or_default() += 1;
    }
    unit_types
}

/// Tells the sidebar the file is being embedded and logs `EMBED`.
async fn announce_embedding(
    ctx: &IngestionContext<'_>,
    units: &[IndexUnit],
    unit_types: &std::collections::BTreeMap<String, usize>,
) {
    let IngestionContext {
        config,
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ..
    } = *ctx;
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
}

/// One embedding per unit. `None` when the file stops here (it waits for the
/// router's room, or failed and was reported); the caller returns `false`.
async fn embed_units(ctx: &IngestionContext<'_>, units: &[IndexUnit]) -> Option<Vec<Vec<f64>>> {
    let IngestionContext {
        config,
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ..
    } = *ctx;
    let embedding_inputs = units
        .iter()
        .map(|unit| unit_embedding_text(unit, filename, Some(path)))
        .collect::<Vec<_>>();
    let embeddings = match config.embedding.embed_texts(&embedding_inputs).await {
        Ok(embeddings) => embeddings,
        // The router has no room for the embedding model now (another model
        // holds it) or the worker is stopping: the file is no failure. It goes
        // back to the queue with its attempt unspent
        // (index-waits-for-the-window-2026-11-15.md).
        Err(error) if error.waits() => {
            ctx.waits_for_room.store(true, std::sync::atomic::Ordering::Relaxed);
            log_index_event(backend, "WAIT", Some(file_uuid), Some(filename), Some(path), Some(task_id), Some("embed"), 0, Some(&error.to_string())).await;
            return None;
        }
        Err(error) => {
            let error = error.to_string();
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
            return None;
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
        return None;
    }
    Some(embeddings)
}

/// The Qdrant points: each unit's vector under its payload.
fn unit_points(ctx: &IngestionContext<'_>, units: &[IndexUnit], embeddings: &[Vec<f64>]) -> Vec<Value> {
    let IngestionContext {
        file_uuid,
        filename,
        owner_uid,
        acl_principals,
        ..
    } = *ctx;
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
    points
}

/// `true` when the file is gone: its vectors are dropped and the caller
/// returns `true` without writing the points.
async fn drop_if_file_was_deleted(ctx: &IngestionContext<'_>, qdrant: &Qdrant) -> bool {
    let IngestionContext {
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ..
    } = *ctx;
    // The file may have been deleted while the models were working on it;
    // re-check just before the vectors land so we never leave orphaned
    // points for a file that no longer exists.
    if let Ok(None) = backend.resolve_virtual_metadata(file_uuid).await {
        if let Err(error) = qdrant.delete_file_points(file_uuid).await {
            // The vectors stay until the reconcile's sweep (or the file's next
            // index): say so rather than finish as if they were gone
            // (github-issues-2-13-2026-11-24.md A12).
            tracing::warn!(file_uuid = %file_uuid, error = %error, "RAG index: stale vectors could not be removed");
        }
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
    false
}

/// Writes the points over the file's old ones. `false` when Qdrant refused
/// (reported); the caller returns `false`.
async fn upsert_unit_points(ctx: &IngestionContext<'_>, qdrant: &Qdrant, points: &[Value]) -> bool {
    let IngestionContext {
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ..
    } = *ctx;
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
            qdrant.rag_collection(),
            points.len()
        )),
    )
    .await;
    // Upsert first and drop only what the new units no longer cover: deleting
    // everything first lost the file's vectors whenever the upsert failed
    // (PA-37).
    if let Err(error) = qdrant.replace_file_points(file_uuid, points).await {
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
            qdrant.rag_collection(),
            points.len()
        )),
    )
    .await;
    true
}

/// Writes the units' words. `false` when that failed (reported); the caller
/// returns `false`.
async fn write_unit_words(ctx: &IngestionContext<'_>, units: &[IndexUnit]) -> bool {
    let IngestionContext {
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ..
    } = *ctx;
    // The words of the units, for the search that does not need the router.
    if let Err(error) = write_lexical(backend, file_uuid, units).await {
        log_index_event(backend, "ERROR", Some(file_uuid), Some(filename), Some(path), Some(task_id), Some("lexical"), 1, Some(&error)).await;
        backend.push_summary_event(file_uuid, json!({ "status": "error", "stage": "lexical", "message": error })).await;
        return false;
    }
    true
}

/// The file's summary: the units' summaries joined, else the start of the
/// first unit's text, else `Indexed.`.
fn final_summary_of(units: &[IndexUnit]) -> String {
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
    final_summary
}

/// Tells the sidebar the file is indexed and logs `COMPLETE`.
async fn report_completed(
    ctx: &IngestionContext<'_>,
    units: &[IndexUnit],
    unit_types: &std::collections::BTreeMap<String, usize>,
    final_summary: &str,
) {
    let IngestionContext {
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ..
    } = *ctx;
    // Trimmed for the event: it is every unit's summary joined, which for a
    // file at the chunk limit is about a megabyte, cloned to every receiver
    // of the event bus. The only reader, the sidebar, uses the status and
    // fetches the summary itself (PA-317).
    backend
        .push_summary_event(
            file_uuid,
            json!({
                "status": "completed",
                "summary": trim_for_payload(final_summary, 1000),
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
}

/// The values every modality branch of [`process_ingestion`] reads.
///
/// Bundled rather than passed one by one: the branches need ten of them, and
/// several are `&str` of the same shape (`file_uuid` / `filename` / `path` /
/// `ext`), which positional arguments would let a future edit silently swap.
pub(super) struct IngestionContext<'a> {
    pub(super) config: &'a RuntimeConfig,
    pub(super) backend: &'a BackendClient,
    pub(super) remote_flags: &'a RemoteFlags,
    pub(super) task_id: &'a str,
    pub(super) file_uuid: &'a str,
    pub(super) filename: &'a str,
    pub(super) path: &'a str,
    pub(super) ext: &'a str,
    pub(super) owner_uid: u64,
    pub(super) acl_principals: &'a [String],
    /// The content version this run describes: the one the children read.
    pub(super) version: u64,
    /// Set when the file could not be embedded because AI-Router has no room
    /// for the embedding model now: the file is given back to the queue and not
    /// failed (`Indexed::waits_for_room`).
    pub(super) waits_for_room: std::sync::atomic::AtomicBool,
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
        remote_flags,
        task_id,
        file_uuid,
        filename,
        path,
        version,
        ..
    } = *ctx;
    // No caption or OCR stage reported (none was planned, or the ones that
    // were gave up, which `failures` already says): the image is indexed by
    // its path. Nothing here runs the models in their place — that would
    // have no GPU slot and no attempt limit (AR-44).
    let Some(image) = precomputed.image.take() else {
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
        return Some(ModalityOutcome { units: vec![build_path_only_unit(filename, Some(path), "image")], stage: "fetch" });
    };
    let stage = "analyze";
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
            "caption_chars={}; caption_reused={}; ocr_chars={}",
            image.caption.text.chars().count(),
            image.caption.reused,
            image.ocr.text.chars().count()
        )),
    )
    .await;
    let units = build_image_units(backend, file_uuid, filename, Some(path), remote_flags, image, version).await;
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
                    TextPlace::Lines,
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

/// A song (`media_types::Kind::Song`): its name, and where the server reads
/// them its title, composer and memo, so that the full-text search finds a
/// song by what its author wrote in it. No model runs: the words are read
/// from the file's first bytes by `song_tags`, which takes at most
/// `PMD_HEAD_BYTES` of them (a longer file is not one the engine plays, and
/// has no words here). fm-music-viewer-f12-2026-11-15.md.
pub(super) async fn build_song_modality(ctx: &IngestionContext<'_>) -> ModalityResult {
    let IngestionContext { backend, task_id, file_uuid, filename, path, ext, .. } = *ctx;
    let stage = "song_tags";
    let mut units = vec![build_path_only_unit(filename, Some(path), "song")];
    if rag_core::song_text::reads_text(ext) {
        let fetched = backend
            .get_bytes_prefix(&format!("files/{file_uuid}"), Duration::from_secs(60), rag_core::song_text::PMD_HEAD_BYTES)
            .await;
        let note = match fetched {
            Ok(Some((bytes, _, _))) => match crate::common::song_tags::read(ext, &bytes) {
                Some(tags) if !tags.is_empty() => {
                    units.push(build_song_tags_unit(filename, &tags));
                    format!("format={}; text_chars={}", tags.format, tags.search_text().chars().count())
                }
                Some(_) => "the song has no words".to_string(),
                None => "not a song this server reads".to_string(),
            },
            Ok(None) => {
                log_index_event(backend, "ERROR", Some(file_uuid), Some(filename), Some(path), Some(task_id), Some(stage), 1, Some("failed to fetch the song's first bytes"))
                    .await;
                return None;
            }
            Err(error) => {
                log_index_event(backend, "ERROR", Some(file_uuid), Some(filename), Some(path), Some(task_id), Some(stage), 1, Some(&error)).await;
                return None;
            }
        };
        log_index_event(backend, "SONG_TAGS", Some(file_uuid), Some(filename), Some(path), Some(task_id), Some(stage), 0, Some(&note)).await;
    }
    Some(ModalityOutcome { units, stage })
}

pub(super) async fn build_media_modality(
    ctx: &IngestionContext<'_>,
    plan: IndexPlan,
    precomputed: &mut PrecomputedMedia,
) -> ModalityResult {
    let IngestionContext {
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ext,
        version,
        ..
    } = *ctx;
    let Some(media_kind) = plan.class.media_kind() else {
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
        return Some(ModalityOutcome { units: vec![build_path_only_unit(filename, Some(path), "file")], stage: "fetch" });
    };
    let stage = "transcribe";
    backend
        .push_summary_event(
            file_uuid,
            json!({
                "status": "generating",
                "stage": "transcribing",
            }),
        )
        .await;
    // The words and the frame captions are the children's: from the RDB, a
    // subtitle track or whisper, and from the caption model. Nothing here
    // downloads the media or runs whisper or the vision model in their place
    // — the coordinator has neither a GPU slot nor an attempt limit (AR-44,
    // PA-94).
    let words = precomputed.transcription.take().unwrap_or_default();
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
            "media_kind={media_kind}; extension={}; text_chars={}; reused={}",
            if ext.is_empty() { "none" } else { ext },
            words.transcription.as_ref().map_or(0, |found| found.text.chars().count()),
            words.reused
        )),
    )
    .await;
    // Nothing to write back when the text came from the store.
    if let (Some(transcription), false) = (words.transcription.as_ref(), words.reused) {
        if let Err(error) = persist_media_transcription(backend, file_uuid, transcription, version).await {
            tracing::error!(filename, %error, "failed to persist media transcription metadata");
        }
    }
    let media_metadata = match plan.media_metadata {
        Some(metadata) => Some(metadata),
        None => backend.get_media_metadata(file_uuid).await.unwrap_or(None),
    };
    let mut units = build_media_units(filename, Some(path), media_kind, words.transcription, media_metadata.as_ref());
    if let Some(frames) = precomputed.video.take() {
        // Captioned by the caption child while the model was resident — or
        // replayed from the RDB by it, and so already stored (PA-93).
        if let (false, Some(frame_source)) = (frames.reused, frames.frame_source) {
            if let Err(error) = persist_frame_captions(backend, file_uuid, frame_source, &frames.frame_units, version).await {
                tracing::error!(filename, %error, "failed to persist video frame captions");
            }
        }
        units.extend(frames.frame_units);
    }
    Some(ModalityOutcome { units, stage })
}

/// The `completed` event for a file with nothing to index. `summary` is
/// required by the event's schema: without it the push was rejected (422)
/// and the sidebar never left "indexing" (PA-257).
pub(super) fn empty_file_completed_event(stage: &str) -> Value {
    json!({
        "status": "completed",
        "stage": stage,
        "message": "No indexable content (empty file)",
        "summary": "",
    })
}

/// Units sent to the backend in a request.
const LEXICAL_UNITS_PER_REQUEST: usize = 500;

/// The words of `units` (`search_text`, else the source's), kept by the
/// backend as the file's lexical index, the file's earlier ones replaced. A
/// file the backend no longer has needs none.
pub(super) async fn write_lexical(backend: &BackendClient, file_uuid: &str, units: &[IndexUnit]) -> Result<(), String> {
    let words: Vec<Value> = units
        .iter()
        .enumerate()
        .map(|(index, unit)| {
            let text = if unit.search_text.trim().is_empty() { &unit.source_text } else { &unit.search_text };
            json!({ "unit_index": index, "unit_type": unit.unit_type, "modality": unit.modality, "text": text })
        })
        .collect();
    let mut chunks: Vec<&[Value]> = words.chunks(LEXICAL_UNITS_PER_REQUEST).collect();
    if chunks.is_empty() {
        chunks.push(&[]);
    }
    for (number, chunk) in chunks.into_iter().enumerate() {
        let body = json!({ "units": chunk, "replace_all": number == 0 });
        match backend.post_json(&format!("files/{file_uuid}/lexical"), &body, Duration::from_secs(60)).await {
            Ok(_) => {}
            Err(error) if error.contains("HTTP 404") => return Ok(()),
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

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

/// index-waits-for-the-window-2026-11-15.md: a file the embedding has no
/// window for is waited for, not failed.
#[cfg(test)]
mod window_wait_tests {
    use super::*;
    use crate::services::fake_router::{FakeRouter, TOKEN};
    use std::sync::Arc;

    /// A stand-in that answers every request with `answer` for the route and `{}` for the
    /// rest, and keeps what it was asked as `METHOD path`.
    async fn recorder(answer: Value) -> (String, Arc<parking_lot::Mutex<Vec<String>>>) {
        use axum::extract::State;
        type Log = Arc<parking_lot::Mutex<Vec<String>>>;
        let log: Log = Default::default();
        let app = axum::Router::new()
            .fallback(
                |State((log, answer)): State<(Log, Value)>, method: axum::http::Method, uri: axum::http::Uri| async move {
                    log.lock().push(format!("{method} {}", uri.path()));
                    if method == axum::http::Method::GET && uri.path().contains("metadata/uuid") {
                        return axum::Json(answer);
                    }
                    if uri.path().ends_with("embedding/record") {
                        return axum::Json(json!({ "record": null }));
                    }
                    axum::Json(json!({ "result": {} }))
                },
            )
            .with_state((log.clone(), answer));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (url, log)
    }

    fn paced(patience_ms: u64, give_up_ms: u64) -> WindowPace {
        WindowPace {
            ask_wait: Duration::ZERO,
            pause: Duration::from_millis(5),
            patience: Duration::from_millis(patience_ms),
            backoff: Duration::from_millis(60),
            give_up: Duration::from_millis(give_up_ms),
        }
    }

    struct Rig {
        fake: FakeRouter,
        config: RuntimeConfig,
        backend: BackendClient,
        backend_log: Arc<parking_lot::Mutex<Vec<String>>>,
        qdrant: Qdrant,
        qdrant_log: Arc<parking_lot::Mutex<Vec<String>>>,
    }

    async fn rig(pace: WindowPace) -> Rig {
        let fake = FakeRouter::start().await;
        let clients = crate::common::http::Clients::new(None).unwrap();
        let (backend_url, backend_log) = recorder(json!({ "inode": { "name": "a.txt" }, "virtual_path": "/a.txt" })).await;
        let (qdrant_url, qdrant_log) = recorder(json!({})).await;
        let backend = BackendClient::new(backend_url.clone(), reqwest::Client::new());
        let embedding = EmbeddingRuntime::new(clients.clone()).paced(pace);
        embedding.attach(backend.clone());
        embedding.refresh(&RemoteFlags {
            settings: crate::common::settings::Settings { ai_router_url: fake.url.clone(), ai_router_worker_token: TOKEN.to_string(), ..Default::default() },
            capabilities: serde_json::from_value(fake.script.lock().capabilities.clone()).ok(),
            ..Default::default()
        });
        let config = RuntimeConfig {
            internal_api_url: backend_url,
            clients,
            vector_size: 8,
            embedding,
            remote_config_refresh_seconds: 60,
            document_text: crate::common::document_text::DocumentTextConfig::from_env(WORK_KIND),
        };
        let qdrant = Qdrant::new(reqwest::Client::new(), crate::common::qdrant::QdrantConfig { url: qdrant_url, ..crate::common::qdrant::QdrantConfig::from_env() });
        Rig { fake, config, backend, backend_log, qdrant, qdrant_log }
    }

    /// One text file's units, finalized as the worker does after the stages.
    async fn index_a_file(rig: &Rig) -> (bool, bool) {
        let units = build_text_units_from_text("a.txt", Some("/a.txt"), "revenue grew by twelve percent", "text", "text", "plain", &[], TextPlace::Lines);
        let flags = RemoteFlags::default();
        let ctx = IngestionContext {
            config: &rig.config,
            backend: &rig.backend,
            remote_flags: &flags,
            task_id: "task-1",
            file_uuid: "uuid-1",
            filename: "a.txt",
            path: "/a.txt",
            ext: "txt",
            owner_uid: 1000,
            acl_principals: &[],
            version: 0,
            waits_for_room: std::sync::atomic::AtomicBool::new(false),
        };
        let done = finalize_units(&ctx, &rig.qdrant, units, "text").await;
        (done, ctx.waits_for_room.load(std::sync::atomic::Ordering::Relaxed))
    }

    /// What the children read is of a version the file no longer has: the run
    /// asks for it to be read again, and leaves nothing of it behind.
    #[tokio::test]
    async fn results_of_an_earlier_version_are_not_indexed() {
        let rig = rig(paced(2_000, 3_600_000)).await;
        let file = RagFilePayload { uuid: "uuid-1".to_string(), filename: "a.mp3".to_string(), path: "/a.mp3".to_string(), force: false };
        let task = Task::new(TaskKind::RagIndex, "task-1", &file);
        // The stand-in's inode names no version, which reads as 0.
        let of_version = |analyzed: u64| PrecomputedMedia { analyzed_version: Some(analyzed), ..Default::default() };

        let mut indexed = Indexed::default();
        let done = process_ingestion(&rig.config, &rig.backend, &rig.qdrant, &task, &RemoteFlags::default(), Some(of_version(1)), &mut indexed).await;
        assert!(!done && indexed.outdated);
        assert_eq!(upserts(&rig), 0);
        assert!(!rig.backend_log.lock().iter().any(|line| line.contains("/uuid-1/metadata/") || line.contains("lexical")), "{:?}", rig.backend_log.lock());

        let mut indexed = Indexed::default();
        let done = process_ingestion(&rig.config, &rig.backend, &rig.qdrant, &task, &RemoteFlags::default(), Some(of_version(0)), &mut indexed).await;
        assert!(done && !indexed.outdated);
        assert_eq!(upserts(&rig), 1);
    }

    fn upserts(rig: &Rig) -> usize {
        rig.qdrant_log.lock().iter().filter(|line| line.starts_with("PUT ") && line.ends_with("/points")).count()
    }

    /// The router answers `204` twice (another model holds the room), then gives
    /// the window: the file is indexed at the first try, not failed.
    #[tokio::test]
    async fn a_file_waits_for_the_window_and_is_indexed() {
        let rig = rig(paced(2_000, 3_600_000)).await;
        rig.fake.script.lock().deny_windows = 2;

        let (done, waits) = index_a_file(&rig).await;
        assert!((done, waits) == (true, false), "indexed, not given back: done={done} waits={waits}");
        assert_eq!(rig.fake.asked("windows").len(), 3, "two 204s and the window");
        assert_eq!(upserts(&rig), 1, "the vectors landed");
        assert!(rig.backend_log.lock().iter().any(|line| line.contains("lexical")), "{:?}", rig.backend_log.lock());
        assert!(rig.config.embedding.answers().await);
    }

    /// No window within the patience: the file is given back (attempt unspent),
    /// nothing is upserted, the gate shuts for a while, and the files after it do
    /// not each wait again. When the room frees, the file is indexed.
    #[tokio::test]
    async fn a_file_with_no_window_in_time_goes_back_to_the_queue() {
        let rig = rig(paced(80, 3_600_000)).await;
        rig.fake.script.lock().grant_windows = false;

        let (done, waits) = index_a_file(&rig).await;
        assert!((done, waits) == (false, true), "given back: done={done} waits={waits}");
        assert_eq!(upserts(&rig), 0);
        assert!(!rig.config.embedding.answers().await, "the gate is shut: no further file is claimed");
        let asked = rig.fake.asked("windows").len();
        assert!(asked >= 2, "it asked again while it waited: {asked}");

        let (_, waits) = index_a_file(&rig).await;
        assert!(waits);
        assert_eq!(rig.fake.asked("windows").len(), asked, "the next file in hand does not ask again, nor wait");

        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(rig.config.embedding.answers().await, "the gate opens again");
        rig.fake.script.lock().grant_windows = true;
        let (done, waits) = index_a_file(&rig).await;
        assert!((done, waits) == (true, false));
        assert_eq!(upserts(&rig), 1);
    }

    /// A router that gives no window for longer than the limit fails the file,
    /// one at a time: the next has the time again.
    #[tokio::test]
    async fn a_file_fails_when_the_router_gave_no_window_past_the_limit() {
        let rig = rig(paced(30, 150)).await;
        rig.fake.script.lock().grant_windows = false;

        let (done, waits) = index_a_file(&rig).await;
        assert!((done, waits) == (false, true), "within the limit it waits");
        tokio::time::sleep(Duration::from_millis(200)).await;
        let (done, waits) = index_a_file(&rig).await;
        assert!((done, waits) == (false, false), "past the limit it fails (attempt spent)");
        tokio::time::sleep(Duration::from_millis(100)).await;
        let (done, waits) = index_a_file(&rig).await;
        assert!((done, waits) == (false, true), "the next file waits again");
        assert_eq!(upserts(&rig), 0);
    }

    /// A router that is away or a token it refuses fail the file, as before.
    #[tokio::test]
    async fn a_refused_token_or_an_absent_router_still_fails_the_file() {
        let rig = rig(paced(2_000, 3_600_000)).await;
        rig.config.embedding.refresh(&RemoteFlags {
            settings: crate::common::settings::Settings { ai_router_url: rig.fake.url.clone(), ai_router_worker_token: "air_wrong".to_string(), ..Default::default() },
            capabilities: serde_json::from_value(rig.fake.script.lock().capabilities.clone()).ok(),
            ..Default::default()
        });
        let (done, waits) = index_a_file(&rig).await;
        assert!((done, waits) == (false, false), "the router refuses the token");

        rig.config.embedding.refresh(&RemoteFlags {
            settings: crate::common::settings::Settings { ai_router_url: "http://127.0.0.1:9".to_string(), ai_router_worker_token: TOKEN.to_string(), ..Default::default() },
            capabilities: serde_json::from_value(rig.fake.script.lock().capabilities.clone()).ok(),
            ..Default::default()
        });
        let (done, waits) = index_a_file(&rig).await;
        assert!((done, waits) == (false, false), "the router is away");
        assert_eq!(upserts(&rig), 0);
    }

    /// A stop request ends the wait at once, and the file goes back.
    #[tokio::test]
    async fn a_stop_request_ends_the_wait() {
        let slow = WindowPace { ask_wait: Duration::ZERO, pause: Duration::from_secs(30), patience: Duration::from_secs(600), backoff: Duration::from_secs(30), give_up: Duration::from_secs(3600) };
        let rig = rig(slow).await;
        rig.fake.script.lock().grant_windows = false;
        let embedding = rig.config.embedding.clone();
        let wait = tokio::spawn(async move { embedding.embed_texts(&["x".to_string()]).await });
        tokio::time::sleep(Duration::from_millis(150)).await;
        assert!(!wait.is_finished(), "it is waiting");
        rig.config.embedding.stop();
        let ended = tokio::time::timeout(Duration::from_secs(3), wait).await.expect("the wait ends").unwrap();
        assert_eq!(ended.unwrap_err(), EmbedError::Stopping);
    }
}
