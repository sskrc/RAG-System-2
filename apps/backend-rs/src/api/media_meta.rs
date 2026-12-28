use crate::api::error::AppError;
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

use super::file_access::FileAccess;
use crate::services::access::check_visible;
use crate::services::media_metadata::ensure_media_metadata;
use crate::stores::media_metadata::{ContentFingerprint, ImageCaptionRecord, MediaMetadataStore};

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
        if let Some(payload) = crate::stores::media_metadata::transcription_payload(Some(&stored)) {
            return Some(payload);
        }
    }

    let inode = state.metadata.get_inode_by_uuid(uuid).ok().flatten()?;

    let stored = state.media_metadata_store.get_transcription_by_ino(inode.id).ok().flatten()?;
    crate::stores::media_metadata::transcription_payload(Some(&stored))
}

fn load_ocr_payload(state: &Arc<super::ApiState>, uuid: &str) -> Option<Value> {
    if let Ok(Some(stored)) = state.media_metadata_store.get_transcription_by_uuid(uuid) {
        if let Some(payload) = extract_ocr_payload(Some(&stored)) {
            return Some(payload);
        }
    }

    let inode = state.metadata.get_inode_by_uuid(uuid).ok().flatten()?;

    let stored = state.media_metadata_store.get_transcription_by_ino(inode.id).ok().flatten()?;
    extract_ocr_payload(Some(&stored))
}

/// The content version (`inodes.content_version`) what is posted was read
/// from.
#[derive(Debug, Deserialize)]
pub struct AnalyzedVersion {
    analyzed_version: u64,
}

type StoreResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// Keeps what the index worker read out of the file's version
/// `analyzed.analyzed_version`, while that is the file's version: 409, and
/// nothing kept, when the file was written since.
///
/// The row is stamped with the version the worker names, never with the one
/// the file has now, so what is kept says itself what it is of: it used to
/// take the file's version of that moment, and the text of overwritten
/// content was reused as the new content's
/// (project-review-fixes-2026-12-26.md). A write of the file that lands
/// beside this one is seen by the second look, or its own event clears the
/// row (`media_metadata_event_worker`).
async fn keep_analysis(
    state: Arc<super::ApiState>,
    uid: u32,
    uuid: String,
    analyzed: AnalyzedVersion,
    keep: impl FnOnce(&MediaMetadataStore, &crate::common::inode::Inode, ContentFingerprint) -> StoreResult<()> + Send + 'static,
    drop_stale: fn(&MediaMetadataStore, &str, ContentFingerprint) -> StoreResult<bool>,
) -> axum::response::Response {
    let work = move || -> Result<(), AppError> {
        let changed = || AppError::conflict("The file changed after it was analysed");
        let inode = match state.metadata.get_inode_by_uuid(&uuid) {
            Ok(Some(inode)) => inode,
            _ => return Err(AppError::not_found("File not found")),
        };
        if !crate::services::access::check_writable(&state, &inode, uid) {
            return Err(AppError::not_found("Not found"));
        }
        let source = ContentFingerprint { version: analyzed.analyzed_version };
        if ContentFingerprint::of(&inode) != source {
            return Err(changed());
        }
        let store = state.media_metadata_store.as_ref();
        keep(store, &inode, source).map_err(|error| AppError::internal(error.to_string()))?;
        match state.metadata.get_inode_by_uuid(&uuid) {
            Ok(Some(now)) if ContentFingerprint::of(&now) != source => {
                drop_stale(store, &uuid, ContentFingerprint::of(&now)).map_err(|error| AppError::internal(error.to_string()))?;
                Err(changed())
            }
            Ok(_) => Ok(()),
            Err(error) => Err(AppError::internal(error.to_string())),
        }
    };
    match tokio::task::spawn_blocking(work).await {
        Ok(Ok(())) => StatusCode::NO_CONTENT.into_response(),
        Ok(Err(error)) => error.into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

pub async fn post_transcription(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(uuid): Path<String>,
    Query(analyzed): Query<AnalyzedVersion>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<Value>,
) -> impl IntoResponse {
    let Some(normalized_payload) = crate::stores::media_metadata::transcription_payload(Some(&payload)) else {
        return AppError::bad_request("Transcription payload must be a JSON object")
            .into_response();
    };
    keep_analysis(
        state,
        uid,
        uuid,
        analyzed,
        move |store, inode, source| store.upsert_transcription(&inode.file_uuid, inode.id, &normalized_payload, source),
        MediaMetadataStore::delete_stale_transcription,
    )
    .await
}

/// GET .../metadata/transcription/fresh — the stored transcription, but only
/// when it still matches the file's current content.
///
/// Separate from [`load_transcription_payload`], which is what the screens are
/// shown: a transcript slightly behind the file is harmless there, whereas *reusing*
/// it instead of re-running whisper would silently index text for content that
/// is gone. 204 means "recompute".
pub async fn get_fresh_transcription(
    visible: FileAccess,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let source = crate::stores::media_metadata::ContentFingerprint::of(visible.inode());
    match state
        .media_metadata_store
        .get_fresh_transcription_by_uuid(&uuid, source)
    {
        Ok(Some(stored)) => match crate::stores::media_metadata::transcription_payload(Some(&stored)) {
            // Told apart: a person's words are not read over by the models,
            // and none at all is an answer too when a person left none.
            Some(mut payload) => match state.media_metadata_store.words_are_corrected(&uuid, source) {
                Ok(corrected) => {
                    if let (true, Some(root)) = (corrected, payload.as_object_mut()) {
                        root.insert("corrected".to_string(), Value::Bool(true));
                    }
                    (StatusCode::OK, Json(payload)).into_response()
                }
                Err(error) => AppError::internal(error.to_string()).into_response(),
            },
            None => (StatusCode::NO_CONTENT, "").into_response(),
        },
        Ok(None) => (StatusCode::NO_CONTENT, "").into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

/// GET .../metadata/frame-captions/fresh — the stored video-frame captions,
/// only while they still match the file's current content.
///
/// Same contract as [`get_fresh_transcription`]: 204 means "recompute".
pub async fn get_fresh_frame_captions(
    visible: FileAccess,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let source = crate::stores::media_metadata::ContentFingerprint::of(visible.inode());
    match state
        .media_metadata_store
        .get_fresh_frame_captions_by_uuid(&uuid, source)
    {
        Ok(Some(units)) => (StatusCode::OK, Json(units)).into_response(),
        Ok(None) => (StatusCode::NO_CONTENT, "").into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
    }
}

use crate::common::qdrant::{FRAME_CAPTION_UNITS_MAX, FRAME_CAPTION_UNIT_TYPE};
/// The longest text of one unit's fields.
const FRAME_CAPTION_TEXT_MAX_CHARS: usize = 20_000;
/// What the index worker's frame-caption unit is (`IndexUnit`, `video.rs`):
/// its fields, and the keys of its metadata. A unit with another field or
/// key is not one the worker made.
const FRAME_CAPTION_UNIT_FIELDS: [&str; 8] =
    ["unit_type", "modality", "source_text", "display_text", "summary", "search_text", "search_role", "metadata"];
const FRAME_CAPTION_METADATA_KEYS: [&str; 10] = [
    "caption_text",
    "caption_provider",
    "caption_model",
    "caption_device",
    "caption_warnings",
    "frame_index",
    "frame_ms",
    "frame_seconds",
    "frame_source",
    "video_duration_seconds",
];

/// Whether `units` is a list of frame-caption units of the shape the index
/// worker writes (AR-26): the type and modality it gives, the fields it has,
/// the keys of its metadata, and a size to each. What is stored is read by
/// the worker and the search, which take the fields as they are.
fn check_frame_caption_units(units: &Value) -> Result<(), String> {
    let Some(units) = units.as_array() else {
        return Err("Frame captions must be a JSON array of units".to_string());
    };
    if units.len() > FRAME_CAPTION_UNITS_MAX {
        return Err(format!("Frame captions hold at most {FRAME_CAPTION_UNITS_MAX} units"));
    }
    for unit in units {
        let Some(unit) = unit.as_object() else {
            return Err("A frame caption unit must be an object".to_string());
        };
        if let Some(extra) = unit.keys().find(|key| !FRAME_CAPTION_UNIT_FIELDS.contains(&key.as_str())) {
            return Err(format!("A frame caption unit has no field {extra}"));
        }
        for (field, wanted) in [("unit_type", FRAME_CAPTION_UNIT_TYPE), ("modality", "video")] {
            if unit.get(field).and_then(Value::as_str) != Some(wanted) {
                return Err(format!("A frame caption unit's {field} is {wanted}"));
            }
        }
        for field in ["source_text", "display_text", "summary", "search_text", "search_role"] {
            match unit.get(field).and_then(Value::as_str) {
                Some(text) if text.chars().take(FRAME_CAPTION_TEXT_MAX_CHARS + 1).count() <= FRAME_CAPTION_TEXT_MAX_CHARS => {}
                _ => return Err(format!("A frame caption unit's {field} is text of at most {FRAME_CAPTION_TEXT_MAX_CHARS} characters")),
            }
        }
        let Some(metadata) = unit.get("metadata").and_then(Value::as_object) else {
            return Err("A frame caption unit has its metadata as an object".to_string());
        };
        if let Some(extra) = metadata.keys().find(|key| !FRAME_CAPTION_METADATA_KEYS.contains(&key.as_str())) {
            return Err(format!("A frame caption unit's metadata has no key {extra}"));
        }
    }
    Ok(())
}

/// POST .../metadata/frame-captions — store the captions the vision model
/// produced, stamped with the content they describe, and where their
/// moments came from (`{frame_source, units}`).
pub async fn post_frame_captions(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(uuid): Path<String>,
    Query(analyzed): Query<AnalyzedVersion>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<crate::stores::media_metadata::FrameCaptionsRecord>,
) -> impl IntoResponse {
    if let Err(why) = check_frame_caption_units(&payload.units) {
        return AppError::bad_request(why).into_response();
    }
    keep_analysis(
        state,
        uid,
        uuid,
        analyzed,
        move |store, inode, source| store.upsert_frame_captions(&inode.file_uuid, &payload, source),
        MediaMetadataStore::delete_stale_frame_captions,
    )
    .await
}

/// GET .../metadata/image-caption/fresh — the stored caption of a still
/// image, only while it still matches the file's current content.
///
/// Same contract as [`get_fresh_frame_captions`]: 204 means "recompute".
pub async fn get_fresh_image_caption(
    visible: FileAccess,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let source = crate::stores::media_metadata::ContentFingerprint::of(visible.inode());
    match state
        .media_metadata_store
        .get_fresh_image_caption_by_uuid(&uuid, source)
    {
        Ok(Some(caption)) => (StatusCode::OK, Json(caption)).into_response(),
        Ok(None) => (StatusCode::NO_CONTENT, "").into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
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
    visible: FileAccess,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    // As its backend opened it (SR-91).
    let Some(readable) = state.files.read(visible.inode()).ok() else {
        return (StatusCode::NO_CONTENT, "").into_response();
    };
    let local_path = readable.path().to_path_buf();
    // Index work, behind conversions and previews; the slot is taken inside.
    match crate::common::subtitles::transcription_from_subtitles(
        &local_path,
        &visible.inode().name,
        crate::common::arbiter::media::MediaJobClass::Index,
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
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(uuid): Path<String>,
    Query(analyzed): Query<AnalyzedVersion>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<ImageCaptionRecord>,
) -> impl IntoResponse {
    // An empty caption is indistinguishable from "the model never ran", so
    // storing one would pin the file to no text forever — the reuse path
    // would keep finding a fresh row and keep skipping the vision model.
    if payload.caption_text.trim().is_empty() {
        return AppError::bad_request("Image caption must not be empty").into_response();
    }
    keep_analysis(
        state,
        uid,
        uuid,
        analyzed,
        move |store, inode, source| store.upsert_image_caption(&inode.file_uuid, &payload, source),
        MediaMetadataStore::delete_stale_image_caption,
    )
    .await
}

/// `GET /files/:uuid/metadata/rich`: what the pipeline extracted from the
/// file's bytes (architecture-review-rich-metadata-2026-10-17.md), read and
/// nothing more. A GET that found nothing stored used to run ffprobe,
/// exiftool or a ZIP scan for whoever asked, a share's visitor included, and
/// write what it found.
pub async fn get_rich_metadata(visible: FileAccess, State(state): State<Arc<super::ApiState>>) -> impl IntoResponse {
    match rich_metadata_answer(&state, visible.inode()) {
        Ok(answer) => (StatusCode::OK, Json(answer)).into_response(),
        Err(error) => AppError::internal(error).into_response(),
    }
}

/// `{"state": "ready", "metadata": {...}}`, `{"state": "pending"}` (not
/// extracted from the bytes the file has now: the media metadata worker is
/// on it), or `{"state": "none"}` (nothing to extract in such a file, or the
/// extraction found nothing). A photo's or a video's comes from the media
/// metadata row (the raw ExifTool or ffprobe output), anything else's from
/// the file's own row.
fn rich_metadata_answer(state: &crate::services::context::AppContext, inode: &crate::common::inode::Inode) -> Result<Value, String> {
    let answer = |json: Option<&str>| match json.and_then(|json| serde_json::from_str::<Value>(json).ok()) {
        Some(metadata) => serde_json::json!({ "state": "ready", "metadata": metadata }),
        None => serde_json::json!({ "state": "none" }),
    };
    let pending = serde_json::json!({ "state": "pending" });
    if crate::common::media_types::media_kind_for_name(&inode.name).is_some() {
        let row = state.media_metadata_store.get_by_uuid(&inode.file_uuid).map_err(|error| error.to_string())?;
        match row {
            Some(row) if crate::stores::media_metadata::metadata_is_fresh(&row, inode) => return Ok(answer(row.raw_metadata.as_deref())),
            // A name whose bytes say (a `.webm` of sound alone): its own row, as an audio file's.
            _ if crate::common::media_types::media_kind_by_head(&inode.name) => {}
            _ => return Ok(pending),
        }
    }
    if !crate::common::metadata_extractor::extraction_does_work(&inode.name) {
        return Ok(serde_json::json!({ "state": "none" }));
    }
    Ok(match state.metadata.get_rich_metadata(inode.id).map_err(|error| error.to_string())? {
        Some(row) if row.describes(inode) => answer(row.json.as_deref()),
        _ => pending,
    })
}

pub async fn get_ocr_metadata(
    _visible: FileAccess,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {

    load_ocr_payload(&state, &uuid)
        .map(|payload| (StatusCode::OK, Json(payload)).into_response())
        .unwrap_or_else(|| (StatusCode::NO_CONTENT, "").into_response())
}

pub async fn get_media_metadata(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(inode)) if check_visible(&state, &inode, uid) => inode,
        Ok(_) => return AppError::not_found("File not found").into_response(),
        Err(error) => {
            return AppError::internal(error.to_string()).into_response()
        }
    };

    // This normalized API intentionally omits raw_metadata. Callers that need
    // the original ExifTool/ffprobe JSON use /metadata/rich, while filters and
    // RAG context use this stable schema.
    match ensure_media_metadata(
        state.media_metadata_store.as_ref(),
        state.metadata.as_ref(),
        &state.files,
        &inode,
    )
    .await
    {
        Ok(Some(metadata)) => (StatusCode::OK, Json(metadata)).into_response(),
        Ok(None) => AppError::not_found("Media metadata not available").into_response(),
        Err(error) => AppError::internal(error.to_string()).into_response(),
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
                inode.file_uuid = uuid.to_string();
                let visible = FileAccess::for_test(Arc::new(inode), 1000);
                get_subtitles(visible, State(state)).await.into_response()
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

        let extracted = crate::stores::media_metadata::transcription_payload(Some(&payload)).unwrap();
        assert_eq!(extracted["text"], "hello");
        assert!(extracted.get("transcription").is_none());
    }

    #[test]
    fn extracts_direct_transcription_payload() {
        let payload = serde_json::json!({
            "text": "hello",
            "chunks": []
        });

        let extracted = crate::stores::media_metadata::transcription_payload(Some(&payload)).unwrap();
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

        let extracted = crate::stores::media_metadata::transcription_payload(Some(&payload)).unwrap();
        assert_eq!(extracted["text"], "hello");
        assert!(extracted.get("ocr").is_none());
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

#[cfg(test)]
mod frame_caption_unit_tests {
    use super::check_frame_caption_units;
    use serde_json::{json, Value};

    fn unit() -> Value {
        json!({
            "unit_type": "video_frame_caption", "modality": "video",
            "source_text": "a cat", "display_text": "## Video Frame Caption (0:01)\na cat",
            "summary": "a cat", "search_text": "frame: 0:01\na cat", "search_role": "caption",
            "metadata": { "caption_text": "a cat", "frame_index": 0, "frame_ms": 1000, "frame_source": "interval", "caption_warnings": [] },
        })
    }

    /// Only what the index worker writes is stored (AR-26): its type, fields
    /// and metadata keys, each of a size.
    #[test]
    fn a_frame_caption_unit_is_what_the_index_worker_writes() {
        assert!(check_frame_caption_units(&json!([unit(), unit()])).is_ok());
        assert!(check_frame_caption_units(&json!([])).is_ok());
        assert!(check_frame_caption_units(&json!({})).is_err(), "not an array");
        let with = |change: &dyn Fn(&mut Value)| {
            let mut unit = unit();
            change(&mut unit);
            check_frame_caption_units(&json!([unit]))
        };
        assert!(with(&|u| u["unit_type"] = json!("document_chunk")).is_err());
        assert!(with(&|u| u["modality"] = json!("text")).is_err());
        assert!(with(&|u| u["owner"] = json!(1)).is_err(), "a field the worker has not");
        assert!(with(&|u| u["metadata"]["acl"] = json!("everyone")).is_err(), "a metadata key the worker has not");
        assert!(with(&|u| u["metadata"] = json!("text")).is_err());
        assert!(with(&|u| u["source_text"] = json!(1)).is_err());
        assert!(with(&|u| u["display_text"] = json!("x".repeat(20_001))).is_err());
        assert!(with(&|u| u["display_text"] = json!("x".repeat(20_000))).is_ok());
        assert!(check_frame_caption_units(&json!(["text"])).is_err());
        assert!(check_frame_caption_units(&Value::Array(vec![unit(); 4_001])).is_err());
    }
}

/// AR-32: the endpoint reads what the pipeline stored and nothing more.
#[cfg(test)]
mod rich_metadata_tests {
    use super::*;
    use crate::common::inode::Acl;
    use crate::common::metadata::ROOT_INODE;

    /// `bytes` imported as `name` for uid 1000; the state, the pool and the
    /// inode.
    fn imported(name: &str, bytes: &[u8]) -> (Arc<crate::api::ApiState>, std::path::PathBuf, Arc<crate::common::inode::Inode>) {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("upload");
        std::fs::write(&source, bytes).unwrap();
        let inode = state.files.sources().native().import_file(ROOT_INODE, name, &source, 1000, 1000, 0o644, Acl::default()).unwrap();
        (state, pool, inode)
    }

    async fn get(state: &Arc<crate::api::ApiState>, inode: &crate::common::inode::Inode) -> Value {
        let visible = FileAccess::for_owner(state, 1000, &inode.file_uuid).unwrap();
        let response = get_rich_metadata(visible, State(state.clone())).await.into_response();
        assert_eq!(response.status(), StatusCode::OK);
        serde_json::from_slice(&axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap()
    }

    #[tokio::test]
    async fn the_endpoint_answers_from_the_stored_row_of_the_current_bytes() {
        let (state, pool, inode) = imported("song.mp3", b"not really audio");
        // Not extracted yet: pending, and the GET extracts nothing.
        assert_eq!(get(&state, &inode).await, serde_json::json!({ "state": "pending" }));
        assert!(state.metadata.get_rich_metadata(inode.id).unwrap().is_none());

        state.metadata.set_rich_metadata(inode.id, inode.content_version, Some(r#"{"format":{"duration":"1.0"}}"#)).unwrap();
        assert_eq!(
            get(&state, &inode).await,
            serde_json::json!({ "state": "ready", "metadata": { "format": { "duration": "1.0" } } })
        );
        // Extracted, and nothing found.
        state.metadata.set_rich_metadata(inode.id, inode.content_version, None).unwrap();
        assert_eq!(get(&state, &inode).await, serde_json::json!({ "state": "none" }));

        // The bytes changed: the row is of the old ones.
        state.metadata.set_rich_metadata(inode.id, inode.content_version + 1, Some("{}")).unwrap();
        assert_eq!(get(&state, &inode).await, serde_json::json!({ "state": "pending" }));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// What was read out of an earlier version is refused and not kept, a
    /// version the file has yet to reach included; what is of the file's
    /// version is kept, and reused.
    #[tokio::test]
    async fn an_analysis_is_kept_only_for_the_version_it_is_of() {
        let (state, pool, inode) = imported("photo.png", b"not really a picture");
        let uuid = inode.file_uuid.clone();
        let post = |analyzed_version: u64| {
            let (state, uuid) = (state.clone(), uuid.clone());
            async move {
                let caption = ImageCaptionRecord {
                    caption_text: "a cat".to_string(),
                    caption_model: String::new(),
                    caption_provider: String::new(),
                    keywords: Vec::new(),
                };
                let who = crate::api::util::AuthUid(1000);
                post_image_caption(who, Path(uuid), Query(AnalyzedVersion { analyzed_version }), State(state), Json(caption))
                    .await
                    .into_response()
                    .status()
            }
        };
        let current = ContentFingerprint::of(&inode);
        let kept = || state.media_metadata_store.get_fresh_image_caption_by_uuid(&uuid, current).unwrap();

        assert_eq!(post(inode.content_version + 1).await, StatusCode::CONFLICT);
        assert!(kept().is_none());
        assert_eq!(post(inode.content_version).await, StatusCode::NO_CONTENT);
        assert!(kept().is_some());
        // The refused one leaves the one that is there.
        assert_eq!(post(inode.content_version + 1).await, StatusCode::CONFLICT);
        assert!(kept().is_some());
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// A kind of file there is nothing to probe in is "none" at once.
    #[tokio::test]
    async fn a_file_with_nothing_to_probe_is_none() {
        let (state, pool, inode) = imported("readme.txt", b"hello");
        assert_eq!(get(&state, &inode).await, serde_json::json!({ "state": "none" }));
        let _ = std::fs::remove_dir_all(&pool);
    }
}
