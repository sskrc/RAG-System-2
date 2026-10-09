use axum::{
    extract::{Path, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::sync::Arc;

use super::util::{check_visible, extract_uid, VisibleInode};
use crate::stores::media_metadata::{
    ensure_media_metadata, ImageCaptionRecord, MediaMetadata, MediaMetadataQuery,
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

#[derive(Debug, Deserialize)]
pub struct SearchMediaMetadataRequest {
    pub query: Option<String>,
    #[serde(default)]
    pub file_uuids: Vec<String>,
    pub media_type: Option<String>,
    pub camera: Option<String>,
    #[serde(default)]
    pub cameras: Vec<String>,
    pub camera_match: Option<String>,
    pub place: Option<String>,
    #[serde(default)]
    pub places: Vec<String>,
    pub place_match: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    #[serde(default)]
    pub dir_prefixes: Vec<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct SearchMediaMetadataResponse {
    pub assets: Vec<MediaMetadata>,
}

fn parse_json_string(raw: Option<&String>) -> Option<Value> {
    raw.and_then(|value| serde_json::from_str::<Value>(value).ok())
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

fn merge_rich_metadata_payload(existing: Option<Value>, incoming: Value) -> Value {
    match (existing, incoming) {
        (Some(Value::Object(mut existing_map)), Value::Object(incoming_map)) => {
            for (key, value) in incoming_map {
                existing_map.insert(key, value);
            }
            Value::Object(existing_map)
        }
        (_, incoming) => incoming,
    }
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

pub async fn post_rich_metadata(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(i)) => i,
        _ => return (StatusCode::NOT_FOUND, "File not found").into_response(),
    };

    if !super::util::check_writable(&state, &inode, uid) {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    }

    let stored = state.metadata.get_rich_metadata(inode.id).ok().flatten();
    let existing_rich_metadata = strip_rich_metadata_ocr(parse_json_string(stored.as_ref()));
    let payload = strip_rich_metadata_ocr(Some(payload)).unwrap_or(Value::Null);
    let merged = merge_rich_metadata_payload(existing_rich_metadata, payload).to_string();
    match state.metadata.set_rich_metadata(inode.id, Some(merged)) {
        Ok(()) => (StatusCode::NO_CONTENT, "").into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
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
    // tell whether it still applies (remaining.md 5). Taken from the inode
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
/// is gone (remaining.md 5). 204 means "recompute".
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

    // 2. Check if rich_metadata is stored in DB and if it's complete
    let mut needs_reextract = false;
    if let Some(meta_str) = &stored {
        if let Ok(json) = serde_json::from_str::<Value>(meta_str) {
            // Special check for Gerber: if it has archive_type="gerber" but NO gerber_files, it's incomplete
            if json.get("archive_type").and_then(|v| v.as_str()) == Some("gerber")
                && json.get("gerber_files").is_none()
            {
                needs_reextract = true;
            }

            if !needs_reextract {
                return (StatusCode::OK, Json(json)).into_response();
            }
        } else {
            needs_reextract = true;
        }
    } else {
        needs_reextract = true;
    }

    if !needs_reextract {
        return (StatusCode::INTERNAL_SERVER_ERROR, "Unexpected state").into_response();
    }

    // As its backend opened it (SR-91).
    let Some(readable) =
        crate::storage::local_read::local_read(&state.storage, state.metadata.as_ref(), Some(&uuid), inode.id)
    else {
        return (StatusCode::NOT_FOUND, "File not found").into_response();
    };
    let path = readable.path().to_path_buf();

    // 3. Run unified metadata extractor
    if let Some(new_meta) =
        crate::common::metadata_extractor::extract_inode_rich_metadata(&path, &inode.name).await
    {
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

/// Whether `uid` sees the folder `ino`, for a search scoped to it (SC-9).
pub(crate) fn folder_visible(state: &super::ApiState, ino: u64, uid: u32) -> bool {
    state
        .metadata
        .get_inode(ino)
        .ok()
        .flatten()
        .is_some_and(|inode| check_visible(state, &inode, uid))
}

pub async fn search_media_metadata(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<SearchMediaMetadataRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let requested_limit = payload.limit.unwrap_or(20).clamp(1, 320);
    let query = MediaMetadataQuery {
        q: payload.query,
        file_uuids: payload.file_uuids,
        media_type: payload.media_type,
        camera: payload.camera,
        cameras: payload.cameras,
        camera_match_all: crate::api::photos::is_match_all(payload.camera_match.as_deref()),
        place: payload.place,
        places: payload.places,
        place_match_all: crate::api::photos::is_match_all(payload.place_match.as_deref()),
        date_from: payload.date_from,
        date_to: payload.date_to,
        dir_prefixes: payload.dir_prefixes,
        // Counted over the files the caller sees, in SQL (SC-9).
        limit: requested_limit,
        offset: payload.offset.unwrap_or(0),
    };
    // A pass over the table with a path lookup per row it reads: off the
    // async threads (PA-87).
    let searching = state.clone();
    let found = tokio::task::spawn_blocking(move || {
        let records = searching
            .media_metadata_store
            .search(
                searching.metadata.as_ref(),
                query,
                crate::api::photos::asset_visibility_filter(&searching, uid),
                &|ino| folder_visible(&searching, ino, uid),
            )
            .map_err(|error| error.to_string())?;
        Ok::<Vec<_>, String>(
            records
                .into_iter()
                .filter(|record| {
                    searching
                        .metadata
                        .get_inode(record.ino)
                        .ok()
                        .flatten()
                        .is_some_and(|inode| check_visible(&searching, &inode, uid))
                })
                .take(requested_limit as usize)
                .collect(),
        )
    })
    .await
    .unwrap_or_else(|error| Err(error.to_string()));
    match found {
        Ok(assets) => (StatusCode::OK, Json(SearchMediaMetadataResponse { assets })).into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// SC-9: the offset and the limit count the files the caller sees. Two
    /// of the four photos taken in Kyoto are another user's; an offset past
    /// the caller's own two used to land on theirs and return the caller's
    /// last one, telling how many of theirs came first.
    #[tokio::test]
    async fn a_search_pages_over_the_callers_files_only() {
        let state = crate::api::test_support::test_state();
        for ino in 10..=13 {
            crate::api::test_support::seed_photo_asset(&state, ino, &format!("p{ino}.jpg"), "image", Some("Kyoto"));
        }
        for ino in [11, 12] {
            let mut theirs = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
            theirs.owner_uid = 2000;
            theirs.mode = 0o600;
            state.metadata.save_inode(Arc::new(theirs)).unwrap();
        }
        let page = |uid: u32, offset: i64, limit: i64| {
            let state = state.clone();
            async move {
                let mut headers = axum::http::HeaderMap::new();
                headers.insert("X-User-ID", uid.to_string().parse().unwrap());
                let request: SearchMediaMetadataRequest = serde_json::from_value(serde_json::json!({
                    "place": "Kyoto", "offset": offset, "limit": limit,
                }))
                .unwrap();
                let response = search_media_metadata(headers, State(state), Json(request)).await.into_response();
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
                body["assets"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|asset| asset["file_uuid"].as_str().unwrap().to_string())
                    .collect::<Vec<_>>()
            }
        };
        assert_eq!(page(1000, 0, 2).await, ["uuid-13", "uuid-10"]);
        assert_eq!(page(1000, 1, 1).await, ["uuid-10"]);
        assert!(page(1000, 2, 1).await.is_empty(), "past the caller's own");
        assert_eq!(page(2000, 0, 5).await, ["uuid-12", "uuid-11"]);
    }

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
    fn post_merges_rich_metadata_without_clobbering_existing_keys() {
        let existing = serde_json::json!({
            "ocr": {
                "text": "hello"
            },
            "preserved": true
        });
        let merged = merge_rich_metadata_payload(
            Some(existing),
            serde_json::json!({
                "transcription": {
                    "text": "world"
                }
            }),
        );

        assert_eq!(merged["ocr"]["text"], "hello");
        assert_eq!(merged["preserved"], true);
        assert_eq!(merged["transcription"]["text"], "world");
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
