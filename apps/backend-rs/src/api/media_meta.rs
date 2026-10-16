use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use serde::Serialize;
use serde_json::{Map, Value};
use std::sync::Arc;

use super::util::{check_visible, extract_uid, VisibleInode};
use crate::stores::media_metadata::{
    ensure_media_metadata, ImageCaptionRecord, MediaMetadata,
};

/// Ask for this file's lexical photo document to be rebuilt.
///
/// The caption and the OCR text are both materials of `photo_search_fts`, and
/// both are written here by the index worker long after the asset row existed
/// — nothing downstream would otherwise notice that the document changed. The
/// job is best-effort by design: `enqueue` drops it when the queue is full and
/// the worker's reconcile pass collects the gap at the next start, which is
/// cheaper than blocking a metadata write on the index.
pub(crate) fn enqueue_photo_search_text(state: &Arc<super::ApiState>, uuid: &str) {
    if let Some(asset) = state.photo_store.get_asset_by_file_uuid(uuid).ok().flatten() {
        crate::workers::photo_search_index_worker::enqueue(
            state,
            crate::workers::photo_search_index_worker::PhotoSearchIndexJob::Text { ino: asset.id },
        );
    }
}

#[derive(Debug, Serialize)]
pub struct SearchMediaMetadataResponse {
    pub assets: Vec<MediaMetadata>,
}

fn parse_json_string(raw: Option<&String>) -> Option<Value> {
    raw.and_then(|value| serde_json::from_str::<Value>(value).ok())
}

/// The key of the row stored for a file whose extraction found nothing: one
/// object whose only key holds the file's size and modification time. The
/// endpoint used to store nothing then, and so ran ffprobe, exiftool or a
/// ZIP scan again on every GET (security-review-2026-10-10.md SD-8). A row
/// is "extracted, and empty" only while the file is as it was; a file that
/// changed is extracted again.
const EMPTY_EXTRACTION_KEY: &str = "extraction_empty";

fn empty_extraction_marker(inode: &crate::common::inode::Inode) -> Value {
    let mtime_ms = inode
        .mtime
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_millis() as u64)
        .unwrap_or(0);
    serde_json::json!({ EMPTY_EXTRACTION_KEY: { "size": inode.size, "mtime_ms": mtime_ms } })
}

/// Whether `stored` is the empty-extraction row (and nothing else).
fn is_empty_extraction_marker(stored: &Value) -> bool {
    stored.as_object().is_some_and(|map| map.len() == 1 && map.contains_key(EMPTY_EXTRACTION_KEY))
}

fn strip_rich_metadata_ocr(raw: Option<Value>) -> Option<Value> {
    raw.map(|value| match value {
        Value::Object(mut map) => {
            map.remove("ocr");
            Value::Object(map)
        }
        other => other,
    })
}

pub(crate) fn extract_transcription_payload(raw: Option<&Value>) -> Option<Value> {
    let value = raw.cloned()?;
    let root = value.as_object()?;
    if let Some(transcription) = root.get("transcription").and_then(Value::as_object) {
        return Some(Value::Object(transcription.clone()));
    }
    if let Some(ocr) = root.get("ocr").and_then(Value::as_object) {
        return Some(Value::Object(ocr.clone()));
    }
    if root.contains_key("chunks")
        || root.contains_key("transcription_chunks")
        || root.contains_key("text")
        || root.contains_key("provider")
        || root.contains_key("transcription_provider")
    {
        return Some(value);
    }
    None
}

fn extract_ocr_payload(raw: Option<&Value>) -> Option<Value> {
    let value = raw.cloned()?;
    let root = value.as_object()?;
    if let Some(ocr) = root.get("ocr").and_then(Value::as_object) {
        return Some(Value::Object(ocr.clone()));
    }
    if root.contains_key("layout")
        || root.contains_key("coordinate_space")
        || root.contains_key("image_size")
    {
        return Some(value);
    }
    None
}

pub(crate) fn load_transcription_payload(
    state: &Arc<super::ApiState>,
    uuid: &str,
) -> Option<Value> {
    if let Ok(Some(stored)) = state.media_metadata_store.get_transcription_by_uuid(uuid) {
        if let Some(payload) = extract_transcription_payload(Some(&stored)) {
            return Some(payload);
        }
    }

    let inode = state.metadata.get_inode_by_uuid(uuid).ok().flatten()?;

    if let Ok(Some(stored)) = state
        .media_metadata_store
        .get_transcription_by_ino(inode.id)
    {
        if let Some(payload) = extract_transcription_payload(Some(&stored)) {
            return Some(payload);
        }
    }

    let stored = state.metadata.get_rich_metadata(inode.id).ok().flatten();
    parse_json_string(stored.as_ref()).and_then(|raw| extract_transcription_payload(Some(&raw)))
}

fn load_ocr_payload(state: &Arc<super::ApiState>, uuid: &str) -> Option<Value> {
    if let Ok(Some(stored)) = state.media_metadata_store.get_transcription_by_uuid(uuid) {
        if let Some(payload) = extract_ocr_payload(Some(&stored)) {
            return Some(payload);
        }
    }

    let inode = state.metadata.get_inode_by_uuid(uuid).ok().flatten()?;

    if let Ok(Some(stored)) = state
        .media_metadata_store
        .get_transcription_by_ino(inode.id)
    {
        if let Some(payload) = extract_ocr_payload(Some(&stored)) {
            return Some(payload);
        }
    }

    let stored = state.metadata.get_rich_metadata(inode.id).ok().flatten();
    parse_json_string(stored.as_ref()).and_then(|raw| extract_ocr_payload(Some(&raw)))
}

fn merge_rich_metadata(raw: Option<Value>, extra: Option<Value>) -> Option<Value> {
    match (raw, extra) {
        (None, None) => None,
        (Some(raw), None) => Some(raw),
        (None, Some(extra)) => Some(extra),
        (Some(Value::Object(mut raw_map)), Some(Value::Object(extra_map))) => {
            for (key, value) in extra_map {
                raw_map.insert(key, value);
            }
            Some(Value::Object(raw_map))
        }
        (Some(Value::Object(mut raw_map)), Some(extra)) => {
            raw_map.insert("ocr".to_string(), extra);
            Some(Value::Object(raw_map))
        }
        (Some(raw), Some(Value::Object(extra_map))) => {
            let mut merged = Map::new();
            merged.insert("media".to_string(), raw);
            for (key, value) in extra_map {
                merged.insert(key, value);
            }
            Some(Value::Object(merged))
        }
        (Some(raw), Some(extra)) => {
            let mut merged = Map::new();
            merged.insert("media".to_string(), raw);
            merged.insert("ocr".to_string(), extra);
            Some(Value::Object(merged))
        }
    }
}

pub async fn post_transcription(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let Some(normalized_payload) = extract_transcription_payload(Some(&payload)) else {
        return (
            StatusCode::BAD_REQUEST,
            "Transcription payload must be a JSON object",
        )
            .into_response();
    };

    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => (*i).clone(),
        _ => return (StatusCode::NOT_FOUND, "File not found").into_response(),
    };

    if !super::util::check_writable(&state, &inode, uid) {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    }

    // Stamp the content the text was produced from, so a later reader can
    // tell whether it still applies. Taken from the inode
    // now rather than from the worker: the worker transcribed a downloaded
    // copy and has no view of the live inode. A write that lands *during*
    // transcription is therefore recorded as if it had been transcribed —
    // `media_metadata_event_worker` clears that on the next modify event.
    let source = crate::stores::media_metadata::ContentFingerprint::of(&inode);
    match state
        .media_metadata_store
        .upsert_transcription(&uuid, inode.id, &normalized_payload, source)
    {
        Ok(()) => {
            // The OCR text of a photo is part of its lexical document, so the
            // same write that makes it readable has to make it searchable.
            enqueue_photo_search_text(&state, &uuid);
            (StatusCode::NO_CONTENT, "").into_response()
        }
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

/// GET .../metadata/transcription/fresh — the stored transcription, but only
/// when it still matches the file's current content.
///
/// Separate from [`get_transcription`], which is what the UI reads: showing a
/// transcript that is slightly behind the file is harmless, whereas *reusing*
/// it instead of re-running whisper would silently index text for content that
/// is gone. 204 means "recompute".
pub async fn get_fresh_transcription(
    visible: VisibleInode,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let source = crate::stores::media_metadata::ContentFingerprint::of(&visible.inode);
    match state
        .media_metadata_store
        .get_fresh_transcription_by_uuid(&uuid, source)
    {
        Ok(Some(stored)) => match extract_transcription_payload(Some(&stored)) {
            Some(payload) => (StatusCode::OK, Json(payload)).into_response(),
            None => (StatusCode::NO_CONTENT, "").into_response(),
        },
        Ok(None) => (StatusCode::NO_CONTENT, "").into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

/// GET .../metadata/frame-captions/fresh — the stored video-frame captions,
/// only while they still match the file's current content.
///
/// Same contract as [`get_fresh_transcription`]: 204 means "recompute".
pub async fn get_fresh_frame_captions(
    visible: VisibleInode,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let source = crate::stores::media_metadata::ContentFingerprint::of(&visible.inode);
    match state
        .media_metadata_store
        .get_fresh_frame_captions_by_uuid(&uuid, source)
    {
        Ok(Some(units)) => (StatusCode::OK, Json(units)).into_response(),
        Ok(None) => (StatusCode::NO_CONTENT, "").into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

/// POST .../metadata/frame-captions — store the captions the vision model
/// produced, stamped with the content they describe.
pub async fn post_frame_captions(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    if !payload.is_array() {
        return (
            StatusCode::BAD_REQUEST,
            "Frame captions payload must be a JSON array of units",
        )
            .into_response();
    }
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => (*i).clone(),
        _ => return (StatusCode::NOT_FOUND, "File not found").into_response(),
    };
    if !super::util::check_writable(&state, &inode, uid) {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    }
    let source = crate::stores::media_metadata::ContentFingerprint::of(&inode);
    match state
        .media_metadata_store
        .upsert_frame_captions(&uuid, &payload, source)
    {
        Ok(()) => {
            // The lexical index reads these; without the rebuild a video
            // stayed findable by its spoken words but not by anything the
            // vision model saw in it.
            enqueue_photo_search_text(&state, &uuid);
            (StatusCode::NO_CONTENT, "").into_response()
        }
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

/// GET .../metadata/image-caption/fresh — the stored caption of a still
/// image, only while it still matches the file's current content.
///
/// Same contract as [`get_fresh_frame_captions`]: 204 means "recompute".
pub async fn get_fresh_image_caption(
    visible: VisibleInode,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let source = crate::stores::media_metadata::ContentFingerprint::of(&visible.inode);
    match state
        .media_metadata_store
        .get_fresh_image_caption_by_uuid(&uuid, source)
    {
        Ok(Some(caption)) => (StatusCode::OK, Json(caption)).into_response(),
        Ok(None) => (StatusCode::NO_CONTENT, "").into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

/// GET .../subtitles — the file's text subtitle track as a transcript, read
/// from the stored blob (PA-92). 204 when it has none, or when the blob is
/// not on this node's disk (the index worker then transcribes, or goes
/// without while whisper is off).
///
/// Answered here rather than in the index worker so that a video is not
/// downloaded just to find out that it carries no subtitles.
pub async fn get_subtitles(
    visible: VisibleInode,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    // As its backend opened it (SR-91).
    let Some(readable) = crate::storage::local_read::local_read(
        &state.storage,
        state.metadata.as_ref(),
        Some(&uuid),
        visible.inode.id,
    ) else {
        return (StatusCode::NO_CONTENT, "").into_response();
    };
    let local_path = readable.path().to_path_buf();
    // Index work, behind conversions and previews; the slot is taken inside.
    match crate::common::subtitles::transcription_from_subtitles(
        &local_path,
        &visible.inode.name,
        crate::workers::media_jobs::MediaJobClass::Index,
    )
    .await
    {
        Some(transcription) => (StatusCode::OK, Json(transcription)).into_response(),
        None => (StatusCode::NO_CONTENT, "").into_response(),
    }
}

/// POST .../metadata/image-caption — store the caption the vision model
/// produced for a still image, stamped with the content it describes.
pub async fn post_image_caption(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<ImageCaptionRecord>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    // An empty caption is indistinguishable from "the model never ran", so
    // storing one would pin the file to no text forever — the reuse path
    // would keep finding a fresh row and keep skipping the vision model.
    if payload.caption_text.trim().is_empty() {
        return (StatusCode::BAD_REQUEST, "Image caption must not be empty").into_response();
    }
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => (*i).clone(),
        _ => return (StatusCode::NOT_FOUND, "File not found").into_response(),
    };
    if !super::util::check_writable(&state, &inode, uid) {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    }
    // Stamped here, not by the worker: the worker captioned a downloaded copy
    // and has no view of the live inode (see [`post_transcription`]).
    let source = crate::stores::media_metadata::ContentFingerprint::of(&inode);
    match state
        .media_metadata_store
        .upsert_image_caption(&uuid, &payload, source)
    {
        Ok(()) => {
            // The caption is the richest material of the lexical document;
            // without this the photo stays unfindable by its own contents
            // until the next reconcile pass.
            enqueue_photo_search_text(&state, &uuid);
            (StatusCode::NO_CONTENT, "").into_response()
        }
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

pub async fn get_rich_metadata(
    visible: VisibleInode,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    // Resolution and the visibility check (admin sets, ghost traversal)
    // happen in the extractor.
    let inode = (*visible.inode).clone();

    let stored = state.metadata.get_rich_metadata(inode.id).ok().flatten();

    if crate::common::media_types::media_kind_for_name(&inode.name).is_some() {
        let stored_rich_metadata = strip_rich_metadata_ocr(parse_json_string(stored.as_ref()));
        return match ensure_media_metadata(
            state.media_metadata_store.as_ref(),
            state.metadata.as_ref(),
            &state.storage,
            &Arc::new(inode),
        )
        .await
        {
            Ok(Some(metadata)) => metadata
                .raw_metadata
                .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
                .and_then(|raw_json| merge_rich_metadata(Some(raw_json), stored_rich_metadata.clone()))
                .map(|json| (StatusCode::OK, Json(json)).into_response())
                .or_else(|| {
                    stored_rich_metadata
                        .clone()
                        .map(|json| (StatusCode::OK, Json(json)).into_response())
                })
                .unwrap_or_else(|| (StatusCode::NO_CONTENT, "").into_response()),
            Ok(None) => stored_rich_metadata
                .clone()
                .map(|json| (StatusCode::OK, Json(json)).into_response())
                .unwrap_or_else(|| (StatusCode::NO_CONTENT, "").into_response()),
            Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
        };
    }

    // 2. Check if rich_metadata is stored in DB and if it's complete. Every
    // path that does not return here goes on to extract again.
    //
    // The empty-extraction row may be written over nothing, over a row that
    // does not parse and over an out-of-date empty row - never over metadata
    // that is there.
    let mut may_mark_empty = stored.is_none();
    if let Some(meta_str) = &stored {
        if let Ok(json) = serde_json::from_str::<Value>(meta_str) {
            if is_empty_extraction_marker(&json) {
                // Extracted before and found nothing; still true while the
                // file is as it was.
                if json == empty_extraction_marker(&inode) {
                    return (StatusCode::NO_CONTENT, "").into_response();
                }
                may_mark_empty = true;
            // Special check for Gerber: if it has archive_type="gerber" but NO gerber_files, it's incomplete
            } else if json.get("archive_type").and_then(|v| v.as_str()) != Some("gerber")
                || json.get("gerber_files").is_some()
            {
                return (StatusCode::OK, Json(json)).into_response();
            }
        } else {
            may_mark_empty = true;
        }
    }

    // Nothing to probe in this kind of file: the answer is "none", with no
    // slot taken and nothing stored.
    if !crate::common::metadata_extractor::extraction_does_work(&inode.name) {
        return (StatusCode::NO_CONTENT, "").into_response();
    }

    // As its backend opened it (SR-91).
    let Some(readable) =
        crate::storage::local_read::local_read(&state.storage, state.metadata.as_ref(), Some(&uuid), inode.id)
    else {
        return (StatusCode::NOT_FOUND, "File not found").into_response();
    };
    let path = readable.path().to_path_buf();

    // 3. Run unified metadata extractor. It runs ffprobe or exiftool, or scans
    // a ZIP's central directory, for whoever asks - a share link reaches this
    // without an account - so it is one of a few heavy reads at a time, the
    // slot held by the thread that scans (SD-8).
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return crate::common::heavy_read::busy();
    };
    match crate::common::metadata_extractor::extract_inode_rich_metadata_holding(&path, &inode.name, slot).await {
        Some(new_meta) => {
            // Update the DB with the newly extracted metadata
            if let Err(e) = state
                .metadata
                .set_rich_metadata(inode.id, Some(new_meta.clone()))
            {
                tracing::error!(ino = inode.id, error = %e, "failed to save updated rich metadata");
            }

            if let Ok(json) = serde_json::from_str::<Value>(&new_meta) {
                return (StatusCode::OK, Json(json)).into_response();
            }
        }
        None if may_mark_empty => {
            // A probe that failed, a ZIP that is not a fab package: recorded,
            // so the next GET does not run it again.
            if let Err(e) = state
                .metadata
                .set_rich_metadata(inode.id, Some(empty_extraction_marker(&inode).to_string()))
            {
                tracing::error!(ino = inode.id, error = %e, "failed to record an empty rich metadata extraction");
            }
        }
        None => {}
    }

    (StatusCode::NO_CONTENT, "").into_response()
}

pub async fn get_ocr_metadata(
    _visible: VisibleInode,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {

    load_ocr_payload(&state, &uuid)
        .map(|payload| (StatusCode::OK, Json(payload)).into_response())
        .unwrap_or_else(|| (StatusCode::NO_CONTENT, "").into_response())
}

pub async fn get_transcription(
    _visible: VisibleInode,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {

    load_transcription_payload(&state, &uuid)
        .map(|payload| (StatusCode::OK, Json(payload)).into_response())
        .unwrap_or_else(|| (StatusCode::NO_CONTENT, "").into_response())
}

pub async fn get_media_metadata(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(inode)) if check_visible(&state, &inode, uid) => inode,
        Ok(_) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
        Err(error) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
        }
    };

    // This normalized API intentionally omits raw_metadata. Callers that need
    // the original ExifTool/ffprobe JSON use /metadata/rich, while filters and
    // RAG context use this stable schema.
    match ensure_media_metadata(
        state.media_metadata_store.as_ref(),
        state.metadata.as_ref(),
        &state.storage,
        &inode,
    )
    .await
    {
        Ok(Some(metadata)) => (StatusCode::OK, Json(metadata)).into_response(),
        Ok(None) => (StatusCode::NOT_FOUND, "Media metadata not available").into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PA-92: the index asks the backend for a video's subtitle track, read
    /// from the stored blob; a file without one answers 204.
    #[tokio::test]
    async fn a_stored_video_with_a_subtitle_track_answers_with_its_words() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let scratch = pool.join("scratch");
        std::fs::create_dir_all(&scratch).unwrap();
        let srt = scratch.join("cues.srt");
        std::fs::write(&srt, "1\n00:00:00,000 --> 00:00:01,500\nhello from the subtitle track\n\n").unwrap();
        let make = |uuid: &str, with_subtitles: bool| {
            let target = state.storage.allocate_write_paths(uuid).remove(0);
            std::fs::create_dir_all(target.parent().unwrap()).unwrap();
            let mut command = std::process::Command::new("ffmpeg");
            command.args(["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "anullsrc=d=2"]);
            if with_subtitles {
                command.arg("-i").arg(&srt).args(["-c:s", "srt"]);
            }
            command.args(["-c:a", "pcm_s16le", "-f", "matroska"]).arg(&target);
            assert!(command.status().unwrap().success());
        };
        make("with-subs", true);
        make("no-subs", false);

        let ask = |uuid: &'static str| {
            let state = state.clone();
            async move {
                let mut inode = crate::api::test_support::make_inode(10, 1, "clip.mkv", crate::common::inode::FileKind::File, 1000);
                inode.file_uuid = Some(uuid.to_string());
                let visible = VisibleInode { uid: 0, inode: Arc::new(inode) };
                get_subtitles(visible, Path(uuid.to_string()), State(state)).await.into_response()
            }
        };
        let response = ask("with-subs").await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let transcription: crate::common::transcription::TranscriptionResult =
            serde_json::from_slice(&body).unwrap();
        assert_eq!(transcription.provider, "subtitles");
        assert!(transcription.text.contains("hello from the subtitle track"), "{}", transcription.text);
        assert_eq!(ask("no-subs").await.status(), StatusCode::NO_CONTENT);
        // Not on this node's disk: nothing to read, and no error either.
        assert_eq!(ask("elsewhere").await.status(), StatusCode::NO_CONTENT);
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[test]
    fn extracts_nested_transcription_payload() {
        let payload = serde_json::json!({
            "transcription": {
                "text": "hello",
                "chunks": []
            }
        });

        let extracted = extract_transcription_payload(Some(&payload)).unwrap();
        assert_eq!(extracted["text"], "hello");
        assert!(extracted.get("transcription").is_none());
    }

    #[test]
    fn extracts_direct_transcription_payload() {
        let payload = serde_json::json!({
            "text": "hello",
            "chunks": []
        });

        let extracted = extract_transcription_payload(Some(&payload)).unwrap();
        assert_eq!(extracted["text"], "hello");
    }

    #[test]
    fn extracts_nested_ocr_payload() {
        let payload = serde_json::json!({
            "ocr": {
                "text": "hello",
                "layout": {}
            }
        });

        let extracted = extract_transcription_payload(Some(&payload)).unwrap();
        assert_eq!(extracted["text"], "hello");
        assert!(extracted.get("ocr").is_none());
    }

    #[test]
    fn strips_ocr_from_rich_metadata_payloads() {
        let original = serde_json::json!({
            "ocr": {
                "text": "hello",
                "layout": {}
            },
            "preserved": true
        });

        let stripped = strip_rich_metadata_ocr(Some(original)).unwrap();
        assert_eq!(stripped["preserved"], true);
        assert!(stripped.get("ocr").is_none());
    }

    #[test]
    fn extracts_direct_ocr_payload() {
        let payload = serde_json::json!({
            "text": "hello",
            "layout": {},
            "coordinate_space": "normalized",
            "image_size": {
                "width": 100,
                "height": 200
            }
        });

        let extracted = extract_ocr_payload(Some(&payload)).unwrap();
        assert_eq!(extracted["text"], "hello");
        assert!(extracted.get("layout").is_some());
    }

    #[test]
    fn extracts_nested_ocr_payload_for_ocr_endpoint() {
        let payload = serde_json::json!({
            "ocr": {
                "text": "hello",
                "layout": {}
            },
            "transcription": {
                "text": "world"
            }
        });

        let extracted = extract_ocr_payload(Some(&payload)).unwrap();
        assert_eq!(extracted["text"], "hello");
        assert!(extracted.get("ocr").is_none());
    }
}

/// SD-8: a file whose extraction finds nothing is recorded as extracted and
/// empty, and the next GET does not run the extraction again.
#[cfg(test)]
mod rich_metadata_extraction_tests {
    use super::*;
    use crate::common::inode::Acl;
    use crate::common::metadata::ROOT_INODE;
    use std::io::Write;

    fn zip_with(names: &[&str]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for name in names {
            writer.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
            writer.write_all(b"x").unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    /// `bytes` imported as `name` for uid 1000; the state, the pool, the
    /// inode and its blob.
    fn imported(
        name: &str,
        bytes: &[u8],
    ) -> (Arc<crate::api::ApiState>, std::path::PathBuf, Arc<crate::common::inode::Inode>, std::path::PathBuf) {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, bytes).unwrap();
        let inode = state
            .metadata
            .import_file(ROOT_INODE, name, &source, 1000, 1000, 0o644, Acl::default(), None)
            .unwrap();
        let blob = pool.join(inode.file_uuid.as_deref().unwrap());
        (state, pool, inode, blob)
    }

    async fn get(state: &Arc<crate::api::ApiState>, inode: &crate::common::inode::Inode) -> StatusCode {
        let uuid = inode.file_uuid.clone().unwrap();
        let visible = VisibleInode::for_uid(state, 1000, &uuid).unwrap();
        get_rich_metadata(visible, Path(uuid), State(state.clone())).await.into_response().status()
    }

    #[tokio::test]
    async fn a_zip_that_is_not_a_fab_package_is_extracted_once() {
        let (state, pool, inode, blob) = imported("notes.zip", &zip_with(&["a.txt", "b.txt"]));
        assert_eq!(get(&state, &inode).await, StatusCode::NO_CONTENT);
        let stored = state.metadata.get_rich_metadata(inode.id).unwrap().expect("the empty result is recorded");
        let stored: Value = serde_json::from_str(&stored).unwrap();
        assert!(is_empty_extraction_marker(&stored));
        assert_eq!(stored, empty_extraction_marker(&state.metadata.get_inode(inode.id).unwrap().unwrap()));

        // The next GET answers from the record: the file is not even opened
        // (it is gone, and the answer is still "no content", not 404).
        std::fs::remove_file(&blob).unwrap();
        assert_eq!(get(&state, &inode).await, StatusCode::NO_CONTENT);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The record belongs to the file as it was: one that has changed since
    /// is extracted again.
    #[tokio::test]
    async fn an_out_of_date_record_is_extracted_again() {
        let board = zip_with(&["board-F_Cu.gbr", "board-B_Cu.gbr", "board-Edge_Cuts.gbr"]);
        let (state, pool, inode, _blob) = imported("board.zip", &board);
        let stale = serde_json::json!({ EMPTY_EXTRACTION_KEY: { "size": 1, "mtime_ms": 1 } });
        state.metadata.set_rich_metadata(inode.id, Some(stale.to_string())).unwrap();
        assert_eq!(get(&state, &inode).await, StatusCode::OK);
        let stored: Value =
            serde_json::from_str(&state.metadata.get_rich_metadata(inode.id).unwrap().unwrap()).unwrap();
        assert_eq!(stored["archive_type"], "gerber");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// A kind of file there is nothing to probe in costs nothing and stores
    /// nothing.
    #[tokio::test]
    async fn a_file_with_nothing_to_probe_stores_nothing() {
        let (state, pool, inode, _blob) = imported("readme.txt", b"hello");
        assert_eq!(get(&state, &inode).await, StatusCode::NO_CONTENT);
        assert!(state.metadata.get_rich_metadata(inode.id).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&pool);
    }

}
