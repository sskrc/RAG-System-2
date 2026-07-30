use super::media_meta::load_transcription_payload;
use super::util::extract_uid;
use crate::api::upload::resolve_user_default_gid;
use crate::api::ApiState;
use crate::common::config::Config;
use crate::common::image_upscale::{
    default_image_upscale_model_id, image_upscale_model_spec, is_image_upscale_supported_extension,
};
use crate::image_upscale_worker::{
    build_capabilities, ImageUpscaleJob, ImageUpscaleJobStatus, ImageUpscaleStartJobParams,
};
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{
        sse::{Event, Sse},
        IntoResponse,
    },
    Json,
};
use futures::stream;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::convert::{Infallible, TryFrom};
use std::path::Path as FsPath;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio_util::io::ReaderStream;
use tracing::warn;
use uuid::Uuid;

fn image_upscale_enabled(state: &ApiState) -> bool {
    state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.image_upscale_enabled)
        .or_else(|| {
            Config::load_from_env()
                .ok()
                .and_then(|cfg| cfg.image_upscale_enabled)
        })
        .unwrap_or(true)
}

#[derive(Debug, Deserialize)]
pub struct SummaryQuery {
    pub mode: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ImageUpscaleStartRequest {
    pub source: String,
    pub model_id: String,
    pub save_to_storage: Option<bool>,
}
fn sanitize_filename_piece(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, ' ' | '-' | '_' | '.' | '(' | ')') {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    let trimmed = out.trim_matches(|ch: char| ch == '.' || ch == ' ' || ch == '_');
    if trimmed.is_empty() {
        "upscaled".to_string()
    } else {
        trimmed.to_string()
    }
}

fn model_slug(model_id: &str) -> String {
    let raw = model_id.rsplit('/').next().unwrap_or(model_id);
    sanitize_filename_piece(&raw.to_ascii_lowercase())
}

fn upscale_output_filename(source_name: &str, model_id: &str) -> String {
    let source_stem = FsPath::new(source_name)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .map(sanitize_filename_piece)
        .filter(|stem| !stem.is_empty())
        .unwrap_or_else(|| "upscaled".to_string());
    let request_nonce = Uuid::new_v4().simple().to_string();
    format!(
        "{}__upscaled-{}-{}.png",
        source_stem,
        model_slug(model_id),
        &request_nonce[..8]
    )
}

fn image_upscale_snapshot_event(job: &ImageUpscaleJob) -> Event {
    let payload = serde_json::to_string(job).unwrap_or_else(|_| "{}".to_string());
    Event::default().data(payload)
}

fn image_upscale_end_event() -> Event {
    Event::default().event("end").data("")
}

fn image_upscale_event_stream(
    rx: tokio::sync::watch::Receiver<ImageUpscaleJob>,
) -> impl futures::Stream<Item = Result<Event, Infallible>> {
    let initial = Some(rx.borrow().clone());
    stream::unfold(
        (initial, rx, false, false),
        |(pending, mut rx, emit_end, finished)| async move {
            if finished {
                return None;
            }

            if emit_end {
                return Some((Ok(image_upscale_end_event()), (None, rx, false, true)));
            }

            if let Some(job) = pending {
                let should_end = matches!(
                    job.status,
                    ImageUpscaleJobStatus::Completed
                        | ImageUpscaleJobStatus::Failed(_)
                        | ImageUpscaleJobStatus::Cancelled
                );
                return Some((
                    Ok(image_upscale_snapshot_event(&job)),
                    (None, rx, should_end, false),
                ));
            }

            match rx.changed().await {
                Ok(()) => {
                    let job = rx.borrow().clone();
                    let should_end = matches!(
                        job.status,
                        ImageUpscaleJobStatus::Completed
                            | ImageUpscaleJobStatus::Failed(_)
                            | ImageUpscaleJobStatus::Cancelled
                    );
                    Some((
                        Ok(image_upscale_snapshot_event(&job)),
                        (None, rx, should_end, false),
                    ))
                }
                Err(_) => Some((Ok(image_upscale_end_event()), (None, rx, false, true))),
            }
        },
    )
}

pub async fn proxy_image_upscale_capabilities(
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    if !image_upscale_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Image upscaling is disabled").into_response();
    }

    Json(build_capabilities()).into_response()
}

pub async fn proxy_image_upscale_activity(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    if !image_upscale_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Image upscaling is disabled").into_response();
    }

    Json(state.image_upscale_manager.get_activity()).into_response()
}

pub async fn proxy_image_upscale_start(
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
    Json(payload): Json<ImageUpscaleStartRequest>,
) -> impl IntoResponse {
    if !image_upscale_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Image upscaling is disabled").into_response();
    }

    let uid = extract_uid(&headers);
    let save_to_storage = payload.save_to_storage.unwrap_or(true);
    let model_id = if payload.model_id.trim().is_empty() {
        default_image_upscale_model_id().to_string()
    } else {
        payload.model_id.trim().to_string()
    };
    if image_upscale_model_spec(&model_id).is_none() {
        return (StatusCode::BAD_REQUEST, "Unsupported image upscale model").into_response();
    }

    let source = payload.source.trim().to_string();
    if !source.starts_with("uuid:") {
        return (
            StatusCode::BAD_REQUEST,
            "Image upscale source must use the uuid: prefix",
        )
            .into_response();
    }

    let source_uuid = source[5..].trim().to_string();
    if source_uuid.is_empty() {
        return (StatusCode::BAD_REQUEST, "Source UUID is required").into_response();
    }

    let inode = match state.metadata.get_inode_by_uuid(&source_uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return (StatusCode::NOT_FOUND, "Source file not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if !super::util::check_visible(&state, &inode, uid) {
        return (StatusCode::FORBIDDEN, "Read access denied").into_response();
    }

    let source_name = inode.name.clone();
    let source_ext = crate::common::media_types::extension_lower(&source_name);
    if source_ext
        .as_deref()
        .map(is_image_upscale_supported_extension)
        != Some(true)
    {
        return (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Unsupported image file for high resolution",
        )
            .into_response();
    }

    let parent_ino = inode.parent_id;
    if save_to_storage {
        let parent = match state.metadata.get_inode(parent_ino) {
            Ok(Some(parent)) => parent,
            Ok(None) => {
                return (StatusCode::NOT_FOUND, "Output directory not found").into_response();
            }
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        };
        if parent.kind != crate::common::inode::FileKind::Directory {
            return (
                StatusCode::BAD_REQUEST,
                "Output destination is not a directory",
            )
                .into_response();
        }
        if !super::util::check_writable(&state, &parent, uid) {
            return (StatusCode::FORBIDDEN, "Write access denied").into_response();
        }
    }

    let source_path = match state
        .storage
        .get_read_path(&source_uuid)
        .or_else(|| state.metadata.get_local_path(inode.id))
    {
        Some(path) => path,
        None => return (StatusCode::NOT_FOUND, "Physical file not found").into_response(),
    };

    let output_filename = upscale_output_filename(&source_name, &model_id);
    let user_default_gid = resolve_user_default_gid(uid);
    let params = ImageUpscaleStartJobParams {
        source: source.clone(),
        source_uuid: source_uuid.clone(),
        source_label: source_name.clone(),
        source_name: source_name.clone(),
        source_ino: inode.id,
        source_path,
        target_path: PathBuf::new(),
        parent_ino,
        uid,
        uid_is_admin: state.is_admin_uid(uid),
        user_default_gid,
        model_id: model_id.clone(),
        save_to_storage,
        output_filename: output_filename.clone(),
    };

    match state.image_upscale_manager.start_job(params) {
        Ok(response) => Json(response).into_response(),
        Err(error) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to start image upscale job: {}", error),
        )
            .into_response(),
    }
}

fn image_upscale_job_accessible(state: &ApiState, job: &ImageUpscaleJob, uid: u32) -> bool {
    state.is_admin_uid(uid) || job.user_id == Some(uid)
}

pub async fn proxy_image_upscale_job(
    headers: HeaderMap,
    Path(job_id): Path<String>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    if !image_upscale_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Image upscaling is disabled").into_response();
    }

    let uid = extract_uid(&headers);
    match state.image_upscale_manager.get_job(&job_id) {
        Some(job) if image_upscale_job_accessible(&state, &job, uid) => {
            Json(job).into_response()
        }
        _ => (StatusCode::NOT_FOUND, "Job not found").into_response(),
    }
}

pub async fn proxy_image_upscale_job_events(
    headers: HeaderMap,
    Path(job_id): Path<String>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    if !image_upscale_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Image upscaling is disabled").into_response();
    }

    let uid = extract_uid(&headers);
    let accessible = state
        .image_upscale_manager
        .get_job(&job_id)
        .map(|job| image_upscale_job_accessible(&state, &job, uid))
        .unwrap_or(false);
    if !accessible {
        return (StatusCode::NOT_FOUND, "Job not found").into_response();
    }

    let Some(rx) = state.image_upscale_manager.subscribe_job(&job_id) else {
        return (StatusCode::NOT_FOUND, "Job not found").into_response();
    };

    let stream = image_upscale_event_stream(rx);
    let mut response = Sse::new(stream).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
        .headers_mut()
        .insert(header::CONNECTION, HeaderValue::from_static("keep-alive"));
    response.headers_mut().insert(
        HeaderName::from_static("x-accel-buffering"),
        HeaderValue::from_static("no"),
    );
    response
}

pub async fn proxy_image_upscale_cancel(
    headers: HeaderMap,
    Path(job_id): Path<String>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    if !image_upscale_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Image upscaling is disabled").into_response();
    }

    let uid = extract_uid(&headers);
    let accessible = state
        .image_upscale_manager
        .get_job(&job_id)
        .map(|job| image_upscale_job_accessible(&state, &job, uid))
        .unwrap_or(false);
    if !accessible {
        return (StatusCode::NOT_FOUND, "Job not found").into_response();
    }

    state.image_upscale_manager.cancel_job(&job_id);
    Json(serde_json::json!({ "status": "cancelled" })).into_response()
}

pub async fn proxy_image_upscale_download(
    headers: HeaderMap,
    Path(job_id): Path<String>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    if !image_upscale_enabled(&state) {
        return (StatusCode::FORBIDDEN, "Image upscaling is disabled").into_response();
    }

    let uid = extract_uid(&headers);
    let Some(job) = state.image_upscale_manager.get_job(&job_id) else {
        return (StatusCode::NOT_FOUND, "Job not found").into_response();
    };
    if !image_upscale_job_accessible(&state, &job, uid) {
        return (StatusCode::NOT_FOUND, "Job not found").into_response();
    }
    if !matches!(job.status, ImageUpscaleJobStatus::Completed) {
        return (StatusCode::BAD_REQUEST, "Job not completed").into_response();
    }

    let target = PathBuf::from(&job.target);
    if !target.exists() {
        return (StatusCode::NOT_FOUND, "Result file expired or deleted").into_response();
    }

    let filename = job
        .output_filename
        .clone()
        .unwrap_or_else(|| "download.png".to_string());
    let file = match tokio::fs::File::open(&target).await {
        Ok(file) => file,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to open result file: {}", err),
            )
                .into_response();
        }
    };
    let stream = ReaderStream::new(file);
    let body = Body::from_stream(stream);
    let mut out_headers = HeaderMap::new();
    out_headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/png"));
    if let Ok(value) = HeaderValue::from_str(&format!("attachment; filename=\"{}\"", filename)) {
        out_headers.insert(header::CONTENT_DISPOSITION, value);
    }
    (StatusCode::OK, out_headers, body).into_response()
}

const SUMMARY_EMPTY_MESSAGE: &str = "このファイルの要約はまだありません。";
const SUMMARY_PREVIEW_UNIT_TYPES: [&str; 6] = [
    "video_frame_caption",
    "image_caption",
    "image_ocr",
    "media_transcript",
    "text_chunk",
    "metadata",
];
const QDRANT_CORE_PAYLOAD_FIELDS: [&str; 15] = [
    "schema_version",
    "uuid",
    "filename",
    "path",
    "indexed_path",
    "unit_index",
    "unit_type",
    "modality",
    "source_text",
    "display_text",
    "summary",
    "search_text",
    "search_role",
    "timestamp",
    "caption_device",
];

#[derive(Debug, Deserialize)]
struct QdrantScrollResponse {
    #[serde(default)]
    result: Option<QdrantScrollResult>,
}

#[derive(Debug, Default, Deserialize)]
struct QdrantScrollResult {
    #[serde(default)]
    points: Vec<QdrantPoint>,
    #[serde(default)]
    next_page_offset: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct QdrantPoint {
    id: Value,
    #[serde(default)]
    payload: Option<Map<String, Value>>,
}

fn qdrant_base_url() -> String {
    std::env::var("QDRANT_URL")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "http://127.0.0.1:6333".to_string())
}

fn qdrant_collection_name() -> String {
    std::env::var("RAG_COLLECTION_NAME")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "rag_units_v3".to_string())
}

fn qdrant_api_key() -> Option<String> {
    std::env::var("QDRANT_API_KEY")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn normalize_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn trim_for_payload(text: &str, limit: usize) -> String {
    let value = text.to_string();
    if value.chars().count() <= limit {
        value
    } else {
        value.chars().take(limit).collect::<String>() + "\n...[truncated]"
    }
}

fn value_to_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}

fn field_string(payload: &Map<String, Value>, key: &str) -> String {
    value_to_text(payload.get(key))
}

fn extract_transcription_metadata(raw: Option<&Value>) -> Option<Map<String, Value>> {
    raw?.as_object().cloned()
}

fn resolve_transcription_metadata(
    state: &Arc<ApiState>,
    file_uuid: &str,
) -> Option<Map<String, Value>> {
    let payload = load_transcription_payload(state, file_uuid)?;
    extract_transcription_metadata(Some(&payload))
}

fn transcription_field_value(transcription: &Map<String, Value>, keys: &[&str]) -> Option<Value> {
    for key in keys {
        if let Some(value) = transcription.get(*key) {
            return Some(value.clone());
        }
    }
    None
}

fn inject_transcription_custom_fields(
    custom_fields: &mut Map<String, Value>,
    transcription: Option<&Map<String, Value>>,
) {
    let Some(transcription) = transcription else {
        return;
    };

    if let Some(value) =
        transcription_field_value(transcription, &["provider", "transcription_provider"])
    {
        custom_fields.insert("transcription_provider".to_string(), value);
    }
    if let Some(value) = transcription_field_value(transcription, &["model", "transcription_model"])
    {
        custom_fields.insert("transcription_model".to_string(), value);
    }
    if let Some(value) =
        transcription_field_value(transcription, &["device", "transcription_device"])
    {
        custom_fields.insert("transcription_device".to_string(), value);
    }
    if let Some(value) =
        transcription_field_value(transcription, &["language", "transcription_language"])
    {
        custom_fields.insert("transcription_language".to_string(), value);
    }
    if let Some(value) =
        transcription_field_value(transcription, &["warnings", "transcription_warnings"])
    {
        custom_fields.insert("transcription_warnings".to_string(), value);
    }
    if let Some(value) =
        transcription_field_value(transcription, &["sample_rate", "transcription_sample_rate"])
    {
        custom_fields.insert("transcription_sample_rate".to_string(), value);
    }
    if let Some(value) = transcription_field_value(transcription, &["mode", "transcription_mode"]) {
        custom_fields.insert("transcription_mode".to_string(), value);
    }

    if let Some(chunks) =
        transcription_field_value(transcription, &["chunks", "transcription_chunks"])
    {
        if let Some(count) = chunks.as_array().map(|items| items.len() as u64) {
            custom_fields.insert("transcription_chunk_count".to_string(), Value::from(count));
        }
        custom_fields.insert("transcription_chunks".to_string(), chunks);
    } else if let Some(count) =
        transcription_field_value(transcription, &["chunk_count", "transcription_chunk_count"])
    {
        custom_fields.insert("transcription_chunk_count".to_string(), count);
    }
}

fn safe_int(value: Option<&Value>, default: i64) -> i64 {
    value
        .and_then(|value| match value {
            Value::Number(number) => number
                .as_i64()
                .or_else(|| number.as_u64().and_then(|value| i64::try_from(value).ok())),
            Value::String(text) => text.trim().parse::<i64>().ok(),
            _ => None,
        })
        .unwrap_or(default)
}

fn increment_counter(counter: &mut BTreeMap<String, usize>, key: &str) {
    let key = key.trim();
    if key.is_empty() {
        return;
    }
    *counter.entry(key.to_string()).or_insert(0) += 1;
}

fn localized_unit_type_label(unit_type: &str) -> String {
    match unit_type.to_lowercase().as_str() {
        "metadata" => "メタデータ",
        "image_caption" => "画像キャプション",
        "video_frame_caption" => "動画フレームキャプション",
        "image_ocr" => "画像OCR",
        "text_chunk" => "本文チャンク",
        "media_transcript" => "文字起こし",
        other if other.is_empty() => "ユニット",
        other => other,
    }
    .to_string()
}

fn localized_search_role_label(payload: &Map<String, Value>) -> String {
    let role = field_string(payload, "search_role").to_lowercase();
    let role = if !role.is_empty() {
        role
    } else {
        let unit_type = field_string(payload, "unit_type").to_lowercase();
        if !unit_type.is_empty() {
            unit_type
        } else {
            let modality = field_string(payload, "modality").to_lowercase();
            if !modality.is_empty() {
                modality
            } else {
                "body".to_string()
            }
        }
    };

    match role.as_str() {
        "body" => "本文",
        "caption" => "キャプション",
        "image_caption" => "画像キャプション",
        "video_frame_caption" => "動画フレームキャプション",
        "image_ocr" => "画像OCR",
        "metadata" => "メタデータ",
        "ocr" => "OCR",
        "summary" => "要約",
        "text" => "本文",
        "text_chunk" => "本文チャンク",
        "transcript" => "文字起こし",
        other if other.is_empty() => "本文",
        other => other,
    }
    .to_string()
}

fn build_embedding_preview(payload: &Map<String, Value>) -> String {
    let filename = field_string(payload, "filename");
    let indexed_path = {
        let path = field_string(payload, "indexed_path");
        if path.is_empty() {
            field_string(payload, "path")
        } else {
            path
        }
    };
    let unit_type = field_string(payload, "unit_type");
    let search_role = {
        let role = field_string(payload, "search_role");
        if !role.is_empty() {
            role
        } else {
            let unit_type = field_string(payload, "unit_type");
            if !unit_type.is_empty() {
                unit_type
            } else {
                let modality = field_string(payload, "modality");
                if !modality.is_empty() {
                    modality
                } else {
                    "body".to_string()
                }
            }
        }
    };
    let search_text = {
        let text = field_string(payload, "search_text");
        if text.is_empty() {
            field_string(payload, "source_text")
        } else {
            text
        }
    };
    let summary = field_string(payload, "summary");
    let mut preview = vec![format!("filename: {filename}")];
    if !indexed_path.is_empty() {
        preview.push(format!("indexed_path: {indexed_path}"));
    }
    preview.extend([
        format!("unit_type: {unit_type}"),
        format!("search_role: {search_role}"),
        search_text,
        summary,
    ]);
    let preview = preview
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    trim_for_payload(&preview, 2400)
}

fn resolve_current_projection(
    state: &Arc<ApiState>,
    file_uuid: &str,
) -> (Option<String>, Option<String>) {
    let Some(inode) = state.metadata.get_inode_by_uuid(file_uuid).ok().flatten() else {
        return (None, None);
    };

    let filename = if inode.name.is_empty() {
        None
    } else {
        Some(inode.name.clone())
    };
    let path = crate::util::get_full_path(state.metadata.as_ref(), inode.id)
        .ok()
        .and_then(|value| if value.is_empty() { None } else { Some(value) });
    (filename, path)
}

fn build_scroll_filter(file_uuid: &str, unit_type: Option<&str>) -> Value {
    let mut must = vec![json!({
        "key": "uuid",
        "match": {
            "value": file_uuid,
        }
    })];
    if let Some(unit_type) = unit_type.filter(|value| !value.trim().is_empty()) {
        must.push(json!({
            "key": "unit_type",
            "match": {
                "value": unit_type,
            }
        }));
    }
    json!({ "must": must })
}

async fn qdrant_scroll_page(
    state: &Arc<ApiState>,
    file_uuid: &str,
    limit: usize,
    offset: Option<Value>,
    order_by: Option<&str>,
    unit_type: Option<&str>,
) -> Option<QdrantScrollResult> {
    let mut body = json!({
        "filter": build_scroll_filter(file_uuid, unit_type),
        "limit": limit.max(1),
        "with_payload": true,
        "with_vectors": false,
    });
    if let Some(order_by) = order_by.filter(|value| !value.trim().is_empty()) {
        if let Some(obj) = body.as_object_mut() {
            obj.insert("order_by".to_string(), Value::String(order_by.to_string()));
        }
    }
    if let Some(offset) = offset {
        if let Some(obj) = body.as_object_mut() {
            obj.insert("offset".to_string(), offset);
        }
    }

    let mut request = state
        .ai_client
        .post(format!(
            "{}/collections/{}/points/scroll",
            qdrant_base_url(),
            qdrant_collection_name()
        ))
        .json(&body)
        .timeout(Duration::from_secs(10));
    if let Some(api_key) = qdrant_api_key() {
        request = request.header("api-key", api_key);
    }

    let response = match request.send().await {
        Ok(response) => response,
        Err(err) => {
            warn!("AI summary qdrant request failed for {file_uuid}: {err}");
            return None;
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        warn!(
            "AI summary qdrant scroll failed for {file_uuid}: HTTP {status}: {}",
            trim_for_payload(&body, 800)
        );
        return None;
    }

    match response.json::<QdrantScrollResponse>().await {
        Ok(parsed) => Some(parsed.result.unwrap_or_default()),
        Err(err) => {
            warn!("AI summary qdrant response parse failed for {file_uuid}: {err}");
            None
        }
    }
}

async fn scroll_index_points(
    state: &Arc<ApiState>,
    file_uuid: &str,
    limit: Option<usize>,
    order_by: Option<&str>,
    unit_type: Option<&str>,
) -> Vec<QdrantPoint> {
    if let Some(limit) = limit {
        if limit == 0 {
            return Vec::new();
        }
        return qdrant_scroll_page(state, file_uuid, limit, None, order_by, unit_type)
            .await
            .map(|page| page.points)
            .unwrap_or_default();
    }

    let mut points = Vec::new();
    let mut offset = None;
    loop {
        let Some(page) =
            qdrant_scroll_page(state, file_uuid, 200, offset.take(), order_by, unit_type).await
        else {
            break;
        };
        if page.points.is_empty() {
            break;
        }
        points.extend(page.points);
        offset = page.next_page_offset;
        if offset.is_none() {
            break;
        }
    }
    points
}

fn build_empty_summary_report(
    file_uuid: &str,
    filename: Option<String>,
    path: Option<String>,
) -> Value {
    json!({
        "summary": SUMMARY_EMPTY_MESSAGE,
        "file_uuid": file_uuid,
        "filename": filename,
        "path": path,
        "collection": qdrant_collection_name(),
        "schema_version": 5,
        "point_count": 0,
        "counts": {
            "unit_types": {},
            "search_roles": {},
            "modalities": {},
        },
        "index_shape": {
            "storage": "dense_vector + payload",
        },
        "units": [],
    })
}

fn build_summary_unit(
    point: &QdrantPoint,
    payload: &Map<String, Value>,
    filename: Option<&str>,
    path: Option<&str>,
    unit_type: &str,
    search_role: &str,
    modality: &str,
    transcription: Option<&Map<String, Value>>,
) -> Value {
    let point_id = value_to_text(Some(&point.id));
    let mut payload_keys = payload.keys().cloned().collect::<Vec<_>>();
    payload_keys.sort();

    let mut custom_fields = Map::new();
    for key in &payload_keys {
        if !QDRANT_CORE_PAYLOAD_FIELDS.contains(&key.as_str()) {
            custom_fields.insert(
                key.clone(),
                payload.get(key).cloned().unwrap_or(Value::Null),
            );
        }
    }
    inject_transcription_custom_fields(&mut custom_fields, transcription);

    let filename_value = filename
        .map(|value| Value::String(value.to_string()))
        .or_else(|| payload.get("filename").cloned())
        .unwrap_or(Value::Null);
    let path_value = path
        .map(|value| Value::String(value.to_string()))
        .or_else(|| payload.get("path").cloned())
        .unwrap_or(Value::Null);

    json!({
        "point_id": point_id,
        "unit_index": payload.get("unit_index").cloned().unwrap_or(Value::Null),
        "unit_type": unit_type,
        "unit_type_label": localized_unit_type_label(unit_type),
        "modality": modality,
        "search_role": search_role,
        "search_role_label": localized_search_role_label(payload),
        "filename": filename_value,
        "path": path_value,
        "indexed_path": payload.get("indexed_path").cloned().or_else(|| payload.get("path").cloned()).unwrap_or(Value::Null),
        "summary": field_string(payload, "summary"),
        "source_text": field_string(payload, "source_text"),
        "display_text": field_string(payload, "display_text"),
        "search_text": field_string(payload, "search_text"),
        "embedding_text": build_embedding_preview(payload),
        "payload_keys": payload_keys,
        "payload": payload.clone(),
        "custom_fields": custom_fields,
        "caption_text": payload.get("caption_text").cloned().unwrap_or(Value::Null),
        "caption_provider": payload.get("caption_provider").cloned().unwrap_or(Value::Null),
        "caption_model": payload.get("caption_model").cloned().unwrap_or(Value::Null),
        "caption_device": payload.get("caption_device").cloned().unwrap_or(Value::Null),
        "caption_warnings": payload.get("caption_warnings").cloned().unwrap_or(Value::Null),
        "ocr_text": payload.get("ocr_text").cloned().unwrap_or(Value::Null),
        "ocr_provider": payload.get("ocr_provider").cloned().unwrap_or(Value::Null),
        "ocr_device": payload.get("ocr_device").cloned().unwrap_or(Value::Null),
        "ocr_chunk": payload.get("ocr_chunk").cloned().unwrap_or(Value::Null),
        "ocr_warnings": payload.get("ocr_warnings").cloned().unwrap_or(Value::Null),
        "transcription_provider": payload.get("transcription_provider").cloned().unwrap_or(Value::Null),
        "transcription_model": payload.get("transcription_model").cloned().unwrap_or(Value::Null),
        "transcription_device": payload.get("transcription_device").cloned().unwrap_or(Value::Null),
        "transcription_language": payload.get("transcription_language").cloned().unwrap_or(Value::Null),
        "transcription_warnings": payload.get("transcription_warnings").cloned().unwrap_or(Value::Null),
    })
}

fn build_transcript_unit(
    point: &QdrantPoint,
    payload: &Map<String, Value>,
    filename: Option<&str>,
    path: Option<&str>,
    unit_type: &str,
    search_role: &str,
    modality: &str,
    transcription: Option<&Map<String, Value>>,
) -> Value {
    let point_id = value_to_text(Some(&point.id));
    let mut payload_keys = payload.keys().cloned().collect::<Vec<_>>();
    payload_keys.sort();

    let mut custom_fields = Map::new();
    for key in &payload_keys {
        if !QDRANT_CORE_PAYLOAD_FIELDS.contains(&key.as_str()) {
            custom_fields.insert(
                key.clone(),
                payload.get(key).cloned().unwrap_or(Value::Null),
            );
        }
    }
    inject_transcription_custom_fields(&mut custom_fields, transcription);

    let filename_value = filename
        .map(|value| Value::String(value.to_string()))
        .or_else(|| payload.get("filename").cloned())
        .unwrap_or(Value::Null);
    let path_value = path
        .map(|value| Value::String(value.to_string()))
        .or_else(|| payload.get("path").cloned())
        .unwrap_or(Value::Null);

    json!({
        "point_id": point_id,
        "unit_index": payload.get("unit_index").cloned().unwrap_or(Value::Null),
        "unit_type": unit_type,
        "unit_type_label": localized_unit_type_label(unit_type),
        "modality": modality,
        "search_role": search_role,
        "search_role_label": localized_search_role_label(payload),
        "filename": filename_value,
        "path": path_value,
        "source_text": field_string(payload, "source_text"),
        "custom_fields": custom_fields,
    })
}

async fn build_index_report(
    state: &Arc<ApiState>,
    file_uuid: &str,
    units_limit: Option<usize>,
) -> Value {
    let (mut filename, mut path) = resolve_current_projection(state, file_uuid);
    let transcription_metadata = resolve_transcription_metadata(state, file_uuid);
    let mut points = if units_limit.is_none() {
        scroll_index_points(state, file_uuid, None, None, None).await
    } else {
        let mut selected = Vec::new();
        for preferred_type in SUMMARY_PREVIEW_UNIT_TYPES {
            selected = scroll_index_points(
                state,
                file_uuid,
                units_limit,
                Some("unit_index"),
                Some(preferred_type),
            )
            .await;
            if !selected.is_empty() {
                break;
            }
        }
        if selected.is_empty() {
            scroll_index_points(state, file_uuid, units_limit, Some("unit_index"), None).await
        } else {
            selected
        }
    };

    if points.is_empty() {
        return build_empty_summary_report(file_uuid, filename, path);
    }

    points.sort_by_key(|point| {
        let payload = point.payload.as_ref();
        safe_int(payload.and_then(|payload| payload.get("unit_index")), 0)
    });

    let mut unit_type_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut search_role_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut modality_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut units = Vec::new();
    let mut summary_parts = Vec::new();

    for point in &points {
        let payload = point.payload.clone().unwrap_or_default();
        if filename.is_none() {
            let point_filename = field_string(&payload, "filename");
            if !point_filename.is_empty() {
                filename = Some(point_filename);
            }
        }
        if path.is_none() {
            let point_path = {
                let indexed_path = field_string(&payload, "indexed_path");
                if indexed_path.is_empty() {
                    field_string(&payload, "path")
                } else {
                    indexed_path
                }
            };
            if !point_path.is_empty() {
                path = Some(point_path);
            }
        }

        let unit_type = {
            let value = field_string(&payload, "unit_type");
            if value.is_empty() {
                "unknown".to_string()
            } else {
                value
            }
        };
        let search_role = {
            let value = field_string(&payload, "search_role");
            if !value.is_empty() {
                value
            } else {
                let fallback_unit_type = field_string(&payload, "unit_type");
                if !fallback_unit_type.is_empty() {
                    fallback_unit_type
                } else {
                    let fallback_modality = field_string(&payload, "modality");
                    if !fallback_modality.is_empty() {
                        fallback_modality
                    } else {
                        "body".to_string()
                    }
                }
            }
        };
        let modality = {
            let value = field_string(&payload, "modality");
            if value.is_empty() {
                "unknown".to_string()
            } else {
                value
            }
        };

        increment_counter(&mut unit_type_counts, &unit_type);
        increment_counter(&mut search_role_counts, &search_role);
        increment_counter(&mut modality_counts, &modality);

        let summary_text = field_string(&payload, "summary");
        if !summary_text.trim().is_empty() {
            summary_parts.push(summary_text.trim().to_string());
        }

        units.push(build_summary_unit(
            point,
            &payload,
            filename.as_deref(),
            path.as_deref(),
            &unit_type,
            &search_role,
            &modality,
            transcription_metadata.as_ref(),
        ));
    }

    let displayed_units = if let Some(limit) = units_limit {
        units.into_iter().take(limit).collect::<Vec<_>>()
    } else {
        units
    };

    let mut combined_summary = summary_parts.join(" ").trim().to_string();
    if combined_summary.is_empty() {
        if let Some(first_point) = points.first() {
            let first_payload = first_point.payload.as_ref().cloned().unwrap_or_default();
            combined_summary = normalize_whitespace(&field_string(&first_payload, "source_text"))
                .chars()
                .take(500)
                .collect();
        }
    }
    combined_summary = trim_for_payload(
        &if combined_summary.is_empty() {
            SUMMARY_EMPTY_MESSAGE.to_string()
        } else {
            combined_summary
        },
        4000,
    );

    json!({
        "summary": combined_summary,
        "file_uuid": file_uuid,
        "filename": filename,
        "path": path,
        "collection": qdrant_collection_name(),
        "schema_version": 5,
        "point_count": points.len(),
        "counts": {
            "unit_types": unit_type_counts,
            "search_roles": search_role_counts,
            "modalities": modality_counts,
        },
        "index_shape": {
            "storage": "dense_vector + payload",
        },
        "units": displayed_units,
    })
}

async fn build_transcript_report(state: &Arc<ApiState>, file_uuid: &str) -> Value {
    let (mut filename, mut path) = resolve_current_projection(state, file_uuid);
    let transcription_metadata = resolve_transcription_metadata(state, file_uuid);
    let mut points = scroll_index_points(
        state,
        file_uuid,
        None,
        Some("unit_index"),
        Some("media_transcript"),
    )
    .await;

    if points.is_empty() {
        return json!({
            "file_uuid": file_uuid,
            "filename": filename,
            "path": path,
            "collection": qdrant_collection_name(),
            "schema_version": 5,
            "point_count": 0,
            "counts": {
                "unit_types": {},
                "search_roles": {},
                "modalities": {},
            },
            "index_shape": {
                "storage": "dense_vector + payload",
            },
            "units": [],
        });
    }

    points.sort_by_key(|point| {
        let payload = point.payload.as_ref();
        safe_int(payload.and_then(|payload| payload.get("unit_index")), 0)
    });

    let mut unit_type_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut search_role_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut modality_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut units = Vec::new();

    for point in &points {
        let payload = point.payload.clone().unwrap_or_default();
        if filename.is_none() {
            let point_filename = field_string(&payload, "filename");
            if !point_filename.is_empty() {
                filename = Some(point_filename);
            }
        }
        if path.is_none() {
            let point_path = {
                let indexed_path = field_string(&payload, "indexed_path");
                if indexed_path.is_empty() {
                    field_string(&payload, "path")
                } else {
                    indexed_path
                }
            };
            if !point_path.is_empty() {
                path = Some(point_path);
            }
        }

        let unit_type = {
            let value = field_string(&payload, "unit_type");
            if value.is_empty() {
                "media_transcript".to_string()
            } else {
                value
            }
        };
        let search_role = {
            let value = field_string(&payload, "search_role");
            if !value.is_empty() {
                value
            } else {
                "transcript".to_string()
            }
        };
        let modality = {
            let value = field_string(&payload, "modality");
            if value.is_empty() {
                "unknown".to_string()
            } else {
                value
            }
        };

        increment_counter(&mut unit_type_counts, &unit_type);
        increment_counter(&mut search_role_counts, &search_role);
        increment_counter(&mut modality_counts, &modality);

        units.push(build_transcript_unit(
            point,
            &payload,
            filename.as_deref(),
            path.as_deref(),
            &unit_type,
            &search_role,
            &modality,
            transcription_metadata.as_ref(),
        ));
    }

    json!({
        "file_uuid": file_uuid,
        "filename": filename,
        "path": path,
        "collection": qdrant_collection_name(),
        "schema_version": 5,
        "point_count": points.len(),
        "counts": {
            "unit_types": unit_type_counts,
            "search_roles": search_role_counts,
            "modalities": modality_counts,
        },
        "index_shape": {
            "storage": "dense_vector + payload",
        },
        "units": units,
    })
}

pub async fn proxy_summary(
    Path(file_uuid): Path<String>,
    Query(query): Query<SummaryQuery>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    let mode = query.mode.unwrap_or_else(|| "full".to_string());
    let normalized_mode = mode.trim().to_lowercase();
    let units_limit = match normalized_mode.as_str() {
        "preview" | "sidebar" | "compact" => Some(1),
        "full" | "all" | "" => None,
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                format!("Invalid summary mode: {mode}"),
            )
                .into_response();
        }
    };

    let report = build_index_report(&state, &file_uuid, units_limit).await;
    Json(report).into_response()
}

pub async fn proxy_transcript(
    Path(file_uuid): Path<String>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    Json(build_transcript_report(&state, &file_uuid).await).into_response()
}
