//! Preview, high-quality and face-thumbnail generation, plus their on-disk cache.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).
//!
//! **Generation is part of the upload pipeline, never of a request.** The
//! handlers here only serve what the workers already produced, and answer 404
//! while a derivative is still missing. Transcoding inside a handler is what
//! let a single uploaded video accumulate one full ffmpeg run per browser
//! retry (media-job-queue-2026-09-16.md); the client learns the
//! derivative is ready from the `preview_ready` photo event instead.

use super::*;
use crate::workers::media_jobs::{self, MediaJobClass};

/// Photo-event reason that asks the preview worker to rebuild an asset's
/// derivatives. It deliberately avoids the `preview_` prefix, which the worker
/// ignores to keep its own status updates from looping back in.
pub(crate) const DERIVATIVE_REGENERATE_REASON: &str = "derivative_regenerate";

pub async fn regenerate_asset_preview(
    headers: axum::http::HeaderMap,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let derivative_enabled = state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.photo_derivative_generation_enabled)
        .unwrap_or(true);
    if !derivative_enabled {
        return (
            StatusCode::NOT_FOUND,
            "Photo derivative generation is disabled",
        )
            .into_response();
    }

    let uid = extract_uid(&headers);
    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if let Err(response) = require_asset_writable(&state, &asset, uid) {
        return response;
    }

    remove_cached_photo_previews(&state.storage, &asset.file_uuid).await;
    remove_cached_photo_heic_high_quality(&state.storage, &asset.file_uuid).await;
    if let Err(error) = state.photo_store.mark_asset_derivative_status(
        asset.id,
        crate::stores::photo_store::derivative_status::PENDING,
        None,
    ) {
        tracing::warn!(asset_id = asset.id, %error, "failed to mark the derivative pending");
    }

    // Hand the work to the preview worker and answer immediately: the
    // regenerate button must not hold a request open for the length of a
    // transcode. The client already renders `generating` and swaps in the new
    // derivative when the `preview_ready` event arrives.
    let updated = state.photo_store.get_asset(asset.id).ok().flatten();
    match updated {
        Some(asset) => {
            emit_photo_asset_changed(&state, &asset, DERIVATIVE_REGENERATE_REASON);
            (StatusCode::ACCEPTED, Json(asset_response(asset))).into_response()
        }
        None => StatusCode::ACCEPTED.into_response(),
    }
}

pub async fn preview_asset(
    headers: axum::http::HeaderMap,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let derivative_enabled = state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.photo_derivative_generation_enabled)
        .unwrap_or(true);
    if !derivative_enabled {
        return (
            StatusCode::NOT_FOUND,
            "Photo derivative generation is disabled",
        )
            .into_response();
    }

    let uid = extract_uid(&headers);
    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if !asset_visible_in_photo_index(&state, &asset, uid) {
        return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
    }
    let content_type = match photo_preview_content_type(&asset.media_type) {
        Some(content_type) => content_type,
        None => {
            return (StatusCode::UNSUPPORTED_MEDIA_TYPE, "Unsupported media type").into_response()
        }
    };

    let Some(path) = cached_photo_preview_path(&state.storage, &asset) else {
        return derivative_not_ready();
    };
    match serve_preview_file(&headers, path.as_path(), content_type, "private, no-cache").await {
        Ok(response) => response.into_response(),
        Err((status, message)) => (status, message).into_response(),
    }
}

/// The answer while a derivative has not been produced yet. `no-store` keeps
/// the miss out of the browser cache, so the next load after the
/// `preview_ready` event really does re-fetch.
fn derivative_not_ready() -> axum::response::Response {
    axum::response::Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::empty())
        .unwrap()
        .into_response()
}

/// The cached preview for an asset, or `None` when the pipeline has not
/// written one yet. Never generates.
pub(crate) fn cached_photo_preview_path(
    storage: &crate::storage::Storage,
    asset: &PhotoAsset,
) -> Option<std::path::PathBuf> {
    let extension = photo_preview_extension(&asset.media_type)?;
    let is_heic = is_heic_asset(asset);
    current_photo_preview_paths(storage, &asset.file_uuid, extension)
        .into_iter()
        .find(|path| {
            path.exists()
                && (!is_heic
                    || crate::common::thumbnail::heic_primary_cache_marker_path(path).exists())
        })
}

pub async fn high_quality_asset(
    headers: axum::http::HeaderMap,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    if !photo_heic_high_quality_enabled(&state.config_store) {
        return (
            StatusCode::NOT_FOUND,
            "HEIC high-quality PNG generation is disabled",
        )
            .into_response();
    }

    let uid = extract_uid(&headers);
    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        Err(error) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
        }
    };
    if !asset_visible_in_photo_index(&state, &asset, uid) {
        return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
    }
    if !is_heic_asset(&asset) {
        return (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "High-quality PNG is only available for HEIC images",
        )
            .into_response();
    }

    let Some(path) = current_photo_heic_high_quality_paths(&state.storage, &asset.file_uuid)
        .into_iter()
        .find(|path| path.exists())
    else {
        return derivative_not_ready();
    };
    match serve_preview_file(&headers, &path, "image/png", "private, no-cache").await {
        Ok(response) => response.into_response(),
        Err((status, message)) => (status, message).into_response(),
    }
}

pub async fn get_face_thumbnail(
    headers: axum::http::HeaderMap,
    Path(face_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let face = match state.photo_store.get_face(face_id) {
        Ok(Some(face)) => face,
        Ok(None) => return (StatusCode::NOT_FOUND, "Face not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let asset = match state.photo_store.get_asset(face.asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if !asset_visible_in_photo_index(&state, &asset, uid) {
        return (StatusCode::NOT_FOUND, "Face not found").into_response();
    }
    let is_heic = asset.media_type == "image"
        && matches!(
            asset
                .extension
                .trim_start_matches('.')
                .to_ascii_lowercase()
                .as_str(),
            "heic" | "heif"
        );

    let crop_paths = state
        .storage
        .get_photo_face_thumbnail_paths(&asset.file_uuid, face.id);
    for path in &crop_paths {
        if path.exists() {
            if is_heic && !crate::common::thumbnail::heic_primary_cache_marker_path(path).exists() {
                continue;
            }
            if let Ok(file) = open_derivative(path).map(File::from_std) {
                let stream = ReaderStream::new(file);
                return axum::response::Response::builder()
                    .header(header::CONTENT_TYPE, "image/webp")
                    .header(header::CACHE_CONTROL, "private, max-age=86400")
                    .body(Body::from_stream(stream))
                    .unwrap()
                    .into_response();
            }
        }
    }

    // Crops are written by the index pipeline when the faces are stored
    // (`workers::photo_index_worker`); a request never cuts one itself.
    derivative_not_ready()
}

pub(crate) fn photo_preview_extension(media_type: &str) -> Option<&'static str> {
    match media_type {
        "image" => Some("webp"),
        "video" => Some("webm"),
        _ => None,
    }
}

pub(crate) fn photo_preview_content_type(media_type: &str) -> Option<&'static str> {
    match media_type {
        "image" => Some("image/webp"),
        "video" => Some("video/webm"),
        _ => None,
    }
}

pub(crate) fn is_heic_extension(extension: &str) -> bool {
    matches!(
        extension
            .trim_start_matches('.')
            .to_ascii_lowercase()
            .as_str(),
        "heic" | "heif"
    )
}

pub(crate) fn is_heic_asset(asset: &PhotoAsset) -> bool {
    asset.media_type == "image" && is_heic_extension(&asset.extension)
}

pub(crate) fn photo_heic_high_quality_enabled(config_store: &ConfigStore) -> bool {
    let stored_cfg = config_store.load().ok().flatten();
    let env_cfg = Config::load_from_env().ok();
    stored_cfg
        .as_ref()
        .and_then(|cfg| cfg.photo_heic_high_quality_enabled)
        .or_else(|| {
            env_cfg
                .as_ref()
                .and_then(|cfg| cfg.photo_heic_high_quality_enabled)
        })
        .unwrap_or(DEFAULT_PHOTO_HEIC_HIGH_QUALITY_ENABLED)
}

/// Whether photo derivatives (previews) are generated at all: the stored
/// setting, default on. The preview worker and the invalidation path share
/// this so they cannot disagree about it.
pub(crate) fn photo_derivative_generation_enabled(config_store: &ConfigStore) -> bool {
    config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.photo_derivative_generation_enabled)
        .unwrap_or(true)
}

pub(crate) fn safe_preview_cache_name(uuid: &str, extension: &str) -> String {
    let mut safe = String::with_capacity(uuid.len() + extension.len() + 1);
    for ch in uuid.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' {
            safe.push(ch);
        } else {
            safe.push('_');
        }
    }
    safe.push('.');
    safe.push_str(extension.trim_start_matches('.'));
    safe
}

/// Where previews go for a file whose blob is not in a pool (a file of the
/// fs or Google Drive backend): `PHOTO_PREVIEW_CACHE_DIR`, else below the
/// data directory. It was a fixed name in /tmp, which a local user could
/// make first, and the backend wrote, truncated and served through it as
/// root (security-review-2026-10-07.md SC-21). Used only once
/// [`prepare_fallback_dir`] has found it the backend's own.
pub(crate) fn fallback_photo_preview_base_dir() -> std::path::PathBuf {
    crate::common::env::env_path("PHOTO_PREVIEW_CACHE_DIR").unwrap_or_else(|| fallback_cache_root().join("photo-previews"))
}

fn fallback_cache_root() -> std::path::PathBuf {
    cache_root_in(crate::common::env::env_path("RAG_DATA_DIR"))
}

/// `<data directory>/cache`, or a directory in the temp dir without one
/// (tests, a run by hand).
fn cache_root_in(data: Option<std::path::PathBuf>) -> std::path::PathBuf {
    data.map(|data| data.join("cache"))
        .unwrap_or_else(|| std::env::temp_dir().join("rag-photo-cache"))
}

/// Before a derivative is written into `parent`: when that is one of the
/// fallback directories, it has to be the backend's own (SC-21); a pool's
/// directory is made as before.
pub(crate) fn prepare_derivative_dir(parent: &std::path::Path) -> std::io::Result<()> {
    if parent == fallback_photo_preview_base_dir() || parent == fallback_photo_heic_high_quality_base_dir() {
        crate::common::scratch::prepare_private_dir(parent)
    } else {
        std::fs::create_dir_all(parent)
    }
}

/// A derivative file written whole: created anew (an old one removed, a
/// link not followed), mode 0600 (SC-21).
pub(crate) fn write_derivative(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    crate::common::converter::create_output(path)
        .and_then(|mut file| file.write_all(bytes))
        .map_err(|error| error.to_string())
}

/// `path` opened to be served: a regular file of this process's own, not
/// reached through a link (SC-21).
pub(crate) fn open_derivative(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    // SAFETY: geteuid takes nothing and cannot fail.
    if !meta.is_file() || meta.uid() != unsafe { libc::geteuid() } {
        return Err(std::io::Error::new(std::io::ErrorKind::PermissionDenied, "not a derivative of this process's own"));
    }
    Ok(file)
}

pub(crate) fn fallback_photo_preview_path(uuid: &str, extension: &str) -> std::path::PathBuf {
    fallback_photo_preview_base_dir().join(safe_preview_cache_name(uuid, extension))
}

pub(crate) fn fallback_photo_preview_paths(uuid: &str) -> Vec<std::path::PathBuf> {
    ["webp", "webm", "mp4"]
        .into_iter()
        .map(|extension| fallback_photo_preview_path(uuid, extension))
        .collect()
}

/// [`fallback_photo_preview_base_dir`] for the HEIC high-quality PNGs.
pub(crate) fn fallback_photo_heic_high_quality_base_dir() -> std::path::PathBuf {
    crate::common::env::env_path("PHOTO_HEIC_HIGH_QUALITY_CACHE_DIR")
        .unwrap_or_else(|| fallback_cache_root().join("photo-heic-high-quality"))
}

pub(crate) fn fallback_photo_heic_high_quality_path(uuid: &str) -> std::path::PathBuf {
    fallback_photo_heic_high_quality_base_dir().join(safe_preview_cache_name(uuid, "png"))
}

pub(crate) fn current_photo_heic_high_quality_paths(
    storage: &crate::storage::Storage,
    uuid: &str,
) -> Vec<std::path::PathBuf> {
    let paths = storage.get_photo_heic_high_quality_paths(uuid);
    if paths.is_empty() {
        vec![fallback_photo_heic_high_quality_path(uuid)]
    } else {
        paths
    }
}

pub(crate) fn current_photo_preview_paths(
    storage: &crate::storage::Storage,
    uuid: &str,
    extension: &str,
) -> Vec<std::path::PathBuf> {
    let paths = storage.get_photo_preview_paths(uuid, extension);
    if paths.is_empty() {
        vec![fallback_photo_preview_path(uuid, extension)]
    } else {
        paths
    }
}

pub(crate) fn cached_preview_is_current(
    path: &std::path::Path,
    original_modified: Option<std::time::SystemTime>,
) -> bool {
    if !path.exists() {
        return false;
    }
    let Some(original_modified) = original_modified else {
        return true;
    };
    std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .map(|preview_modified| preview_modified >= original_modified)
        .unwrap_or(false)
}

#[derive(Clone, Copy)]
pub(crate) struct PhotoPreviewSettings {
    max_edge: u32,
    webp_quality: u8,
    video_crf: u8,
}

pub(crate) fn load_photo_preview_settings(config_store: &ConfigStore) -> PhotoPreviewSettings {
    let env_cfg = Config::load_from_env().ok();
    let stored_cfg = config_store.load().ok().flatten();
    let max_edge = stored_cfg
        .as_ref()
        .and_then(|cfg| cfg.photo_preview_max_edge)
        .or_else(|| env_cfg.as_ref().and_then(|cfg| cfg.photo_preview_max_edge))
        .unwrap_or(DEFAULT_PHOTO_PREVIEW_MAX_EDGE);
    let webp_quality = stored_cfg
        .as_ref()
        .and_then(|cfg| cfg.photo_preview_webp_quality)
        .or_else(|| {
            env_cfg
                .as_ref()
                .and_then(|cfg| cfg.photo_preview_webp_quality)
        })
        .unwrap_or(DEFAULT_PHOTO_PREVIEW_WEBP_QUALITY);
    let video_crf = stored_cfg
        .as_ref()
        .and_then(|cfg| cfg.photo_preview_video_crf)
        .or_else(|| env_cfg.as_ref().and_then(|cfg| cfg.photo_preview_video_crf))
        .map(crate::common::config::clamp_photo_preview_video_crf)
        .unwrap_or(DEFAULT_PHOTO_PREVIEW_VIDEO_CRF);

    PhotoPreviewSettings {
        max_edge,
        webp_quality,
        video_crf,
    }
}

/// The shared parser (PA-120); the names stay for the callers here.
pub(crate) use crate::common::http::{parse_byte_range as resolve_preview_range, ByteRange as PreviewRange};

pub(crate) async fn serve_preview_file(
    headers: &axum::http::HeaderMap,
    path: &FsPath,
    content_type: &'static str,
    cache_control: &'static str,
) -> Result<axum::response::Response, (StatusCode, String)> {
    // Opened once, as the backend's own file, and served from that handle.
    let opened = open_derivative(path).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let file_meta = opened
        .metadata()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let file_size = file_meta.len();
    // Preview files are regenerated in place (e.g. after an EXIF rotation), so tag
    // responses with an mtime/size ETag and answer conditional requests with 304.
    let etag = {
        let mtime = file_meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        format!("\"{:x}-{:x}\"", mtime, file_size)
    };
    let range_header = headers
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok());
    if range_header.is_none() {
        if let Some(if_none_match) = headers
            .get(header::IF_NONE_MATCH)
            .and_then(|value| value.to_str().ok())
        {
            if if_none_match == etag {
                return axum::response::Response::builder()
                    .status(StatusCode::NOT_MODIFIED)
                    .header(header::ETAG, etag)
                    .header(header::CACHE_CONTROL, cache_control)
                    .body(Body::empty())
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()));
            }
        }
    }

    match resolve_preview_range(range_header, file_size) {
        PreviewRange::NotSatisfiable => axum::response::Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{}", file_size))
            .header(header::ACCEPT_RANGES, "bytes")
            .body(Body::empty())
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
        PreviewRange::Partial { start, end } => {
            let content_length = end - start + 1;
            let mut file = File::from_std(opened);
            use tokio::io::{AsyncReadExt, AsyncSeekExt};
            file.seek(std::io::SeekFrom::Start(start))
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            let limited = file.take(content_length);
            let stream = ReaderStream::new(limited);
            axum::response::Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {}-{}/{}", start, end, file_size),
                )
                .header(header::CONTENT_LENGTH, content_length.to_string())
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_TYPE, content_type)
                .header(header::CACHE_CONTROL, cache_control)
                .body(Body::from_stream(stream))
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
        }
        PreviewRange::Full => {
            let file = File::from_std(opened);
            let stream = ReaderStream::new(file);
            axum::response::Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_LENGTH, file_size.to_string())
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_TYPE, content_type)
                .header(header::CACHE_CONTROL, cache_control)
                .header(header::ETAG, etag)
                .body(Body::from_stream(stream))
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
        }
    }
}

pub(crate) const VIDEO_PREVIEW_TARGET_FPS: f64 = 30.0;

fn parse_ffprobe_frame_rate(value: &str) -> Option<f64> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }

    let (numerator, denominator) = value.split_once('/')?;
    let numerator = numerator.trim().parse::<f64>().ok()?;
    let denominator = denominator.trim().parse::<f64>().ok()?;
    if denominator <= 0.0 {
        return None;
    }

    let fps = numerator / denominator;
    if fps.is_finite() && fps > 0.0 {
        Some(fps)
    } else {
        None
    }
}

/// One header read for the preview.
const VIDEO_PROBE_LIMIT: std::time::Duration = std::time::Duration::from_secs(60);
/// One frame out of a video, or one picture re-encoded.
const SINGLE_FRAME_LIMIT: std::time::Duration = std::time::Duration::from_secs(120);
/// A video's preview, the NVENC attempt and the VP9 fallback together. They
/// run inside a media-job slot shared with every user's thumbnails and
/// conversions, so a video slower than this to encode gets no preview rather
/// than holding the slot (security-review-2026-10-06.md SR-71).
const VIDEO_PREVIEW_LIMIT: std::time::Duration = std::time::Duration::from_secs(60 * 60);

pub(crate) fn probe_video_frame_rate(source: &std::path::Path) -> Option<f64> {
    let mut command = crate::common::ffmpeg::ffprobe(source);
    command.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=avg_frame_rate,r_frame_rate",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
    ]);
    let output = command.run_blocking(VIDEO_PROBE_LIMIT).ok()?;
    if !output.status.success() {
        return None;
    }

    let stdout = String::from_utf8(output.stdout).ok()?;
    stdout.lines().find_map(parse_ffprobe_frame_rate)
}

pub(crate) fn video_preview_fps_filter(source_fps: Option<f64>) -> Option<String> {
    match source_fps {
        Some(fps) if fps > VIDEO_PREVIEW_TARGET_FPS => {
            Some(format!("fps={VIDEO_PREVIEW_TARGET_FPS}"))
        }
        _ => None,
    }
}

pub(crate) fn video_preview_scale_filter(width: Option<i64>, height: Option<i64>) -> String {
    const MAX_WIDTH: i64 = 1280;
    const MAX_HEIGHT: i64 = 720;

    match (width, height) {
        (Some(width), Some(height)) if width > 0 && height > 0 && width <= MAX_WIDTH && height <= MAX_HEIGHT => {
            "scale=trunc(iw/2)*2:trunc(ih/2)*2".to_string()
        }
        (Some(_), Some(_)) => format!(
            "scale={MAX_WIDTH}:{MAX_HEIGHT}:force_original_aspect_ratio=decrease:force_divisible_by=2"
        ),
        _ => format!(
            "scale=w='min({MAX_WIDTH},iw)':h='min({MAX_HEIGHT},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
        ),
    }
}

#[derive(Clone, Copy)]
pub(crate) enum VideoPreviewEncoder {
    Av1Nvenc,
    LibvpxVp9,
}

impl VideoPreviewEncoder {
    /// Whether this encoder opens the GPU's nodes (NVENC does; libvpx is
    /// software), which a converter has only when it asks for them.
    pub(crate) fn uses_gpu(self) -> bool {
        matches!(self, VideoPreviewEncoder::Av1Nvenc)
    }
}

/// The ffmpeg that makes a video preview with `encoder`: with the GPU's
/// nodes only for the one that needs them, since a converter's `/dev` is
/// otherwise a private one and av1_nvenc would fail in it and leave every
/// preview to the software encoder (security-review-2026-10-12.md SE-40).
fn video_preview_ffmpeg(encoder: VideoPreviewEncoder) -> crate::common::converter::Converter {
    let mut command = crate::common::ffmpeg::ffmpeg();
    if encoder.uses_gpu() {
        command.with_gpu();
    }
    command
}

/// The setting is a CRF on libvpx-vp9's 0..=63 scale. av1_nvenc's constant
/// QP runs 0..=255 over the same range of quality, so it gets four times the
/// number: the one knob then means the same on either encoder, where it used
/// to be the smallest VP9 preview and a mid-quality AV1 one at once.
pub(crate) fn video_preview_encoder_quality(encoder: VideoPreviewEncoder, crf: u8) -> u8 {
    let crf = crate::common::config::clamp_photo_preview_video_crf(crf);
    match encoder {
        VideoPreviewEncoder::Av1Nvenc => crf * 4,
        VideoPreviewEncoder::LibvpxVp9 => crf,
    }
}

/// Formats whose files hold more than one image (layers, frames, a RAW's
/// thumbnails): ImageMagick is asked for the first.
fn reads_first_frame(extension: &str) -> bool {
    matches!(
        extension,
        "apng"
            | "avif"
            | "psd"
            | "psb"
            | "dng"
            | "arw"
            | "cr2"
            | "cr3"
            | "nef"
            | "j2c"
            | "j2k"
            | "jp2"
            | "jpc"
            | "jxl"
            | "raf"
            | "rw2"
            | "orf"
    )
}

/// The longest edge an SVG is drawn at when the preview size is unlimited:
/// a vector has no size of its own to keep.
const SVG_UNLIMITED_PREVIEW_EDGE: u32 = 2048;

/// ImageMagick's arguments for a WebP preview of a `source_extension` file,
/// between the input and the output (`imagemagick::run` adds both), or
/// `None` when no coder reads that extension. The input names its coder, so
/// the file is read as what its name says or not at all (PA-154).
pub(crate) fn build_legacy_image_preview_args(
    source_extension: &str,
    quality: u8,
    max_edge: u32,
) -> Option<Vec<String>> {
    let ext = source_extension
        .trim_start_matches('.')
        .to_ascii_lowercase();
    crate::common::imagemagick::coder_for_extension(&ext)?;

    let mut args = vec![
        "-auto-orient".to_string(),
        "-colorspace".to_string(),
        "sRGB".to_string(),
    ];
    if max_edge > 0 {
        args.push("-resize".to_string());
        args.push(format!("{max_edge}x{max_edge}>"));
    }
    args.extend([
        "-define".to_string(),
        "webp:method=6".to_string(),
        "-quality".to_string(),
        quality.to_string(),
    ]);
    Some(args)
}

/// ffmpeg's arguments for a video preview, between the input and the
/// output (the caller adds both; the output is WebM).
pub(crate) fn build_video_preview_args(
    encoder: VideoPreviewEncoder,
    video_filter_chain: &str,
    quality: u8,
) -> Vec<String> {
    let mut args = Vec::new();
    args.extend([
        "-map".to_string(),
        "0:v:0".to_string(),
        "-map".to_string(),
        // Map only the primary audio stream. Recent iPhone MOV files can also
        // contain an APAC spatial-audio stream that ffmpeg recognizes as audio
        // but cannot decode; mapping every audio stream makes preview encoding
        // fail before it starts.
        "0:a:0?".to_string(),
        "-vf".to_string(),
        video_filter_chain.to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-map_metadata".to_string(),
        "0".to_string(),
    ]);

    match encoder {
        VideoPreviewEncoder::Av1Nvenc => {
            args.extend([
                "-c:v".to_string(),
                "av1_nvenc".to_string(),
                "-preset".to_string(),
                "p1".to_string(),
                "-rc".to_string(),
                "constqp".to_string(),
                "-qp".to_string(),
                video_preview_encoder_quality(encoder, quality).to_string(),
            ]);
        }
        VideoPreviewEncoder::LibvpxVp9 => {
            let effective_quality = video_preview_encoder_quality(encoder, quality);
            args.extend([
                "-c:v".to_string(),
                "libvpx-vp9".to_string(),
                "-deadline".to_string(),
                "realtime".to_string(),
                "-cpu-used".to_string(),
                "8".to_string(),
                "-row-mt".to_string(),
                "1".to_string(),
                "-tile-columns".to_string(),
                "2".to_string(),
                "-tile-rows".to_string(),
                "1".to_string(),
                "-crf".to_string(),
                effective_quality.to_string(),
                "-b:v".to_string(),
                "0".to_string(),
            ]);
        }
    }

    args.extend([
        "-c:a".to_string(),
        "libopus".to_string(),
        "-b:a".to_string(),
        "64k".to_string(),
    ]);

    args
}

pub(crate) async fn remove_legacy_video_preview_paths(storage: &crate::storage::Storage, uuid: &str) {
    for path in storage.get_photo_preview_paths(uuid, "mp4") {
        let _ = tokio::fs::remove_file(path).await;
    }
    let _ = tokio::fs::remove_file(fallback_photo_preview_path(uuid, "mp4")).await;
}

pub(crate) async fn remove_cached_photo_previews(storage: &crate::storage::Storage, uuid: &str) {
    let mut paths = storage.get_all_photo_preview_paths(uuid);
    paths.extend(fallback_photo_preview_paths(uuid));
    for path in paths {
        let marker = crate::common::thumbnail::heic_primary_cache_marker_path(&path);
        let _ = tokio::fs::remove_file(path).await;
        let _ = tokio::fs::remove_file(marker).await;
    }
    remove_cached_photo_heic_high_quality(storage, uuid).await;
}

pub(crate) async fn remove_cached_photo_heic_high_quality(
    storage: &crate::storage::Storage,
    uuid: &str,
) {
    let mut paths = storage.get_all_photo_heic_high_quality_paths(uuid);
    paths.push(fallback_photo_heic_high_quality_path(uuid));
    for path in paths {
        let _ = tokio::fs::remove_file(path).await;
    }
}

/// Delete `.tmp` files left behind by generations that never finished. A
/// backend restart takes its ffmpeg children down with it, and each one leaves
/// a partial temp file that nothing would ever rename or clean up.
pub async fn sweep_stale_derivative_temp_files(storage: &crate::storage::Storage) {
    let mut dirs = storage.derivative_dirs("photo-previews");
    dirs.extend(storage.derivative_dirs("photo-heic-high-quality"));
    // The thumbnail worker writes beside the old thumbnail and renames over
    // it (PA-144); a restart between the two leaves the temp file.
    dirs.extend(storage.derivative_dirs("thumbnails"));
    dirs.push(fallback_photo_preview_base_dir());
    dirs.push(fallback_photo_heic_high_quality_base_dir());

    let mut removed = 0usize;
    for dir in dirs {
        let Ok(mut entries) = tokio::fs::read_dir(&dir).await else {
            continue;
        };
        while let Ok(Some(entry)) = entries.next_entry().await {
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            if !name.starts_with('.') || !name.contains(".tmp") {
                continue;
            }
            if tokio::fs::remove_file(entry.path()).await.is_ok() {
                removed += 1;
            }
        }
    }
    if removed > 0 {
        tracing::info!(
            removed,
            "swept derivative temp files left by interrupted generations"
        );
    }
}

/// Bumped every time the preview cache is dropped as a whole. A generation
/// that runs across a drop loses its output directory under ffmpeg; the
/// worker compares this before and after to tell that apart from a real
/// failure (see `photo_preview_worker::generate_for_asset`).
static DERIVATIVE_CACHE_GENERATION: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

pub(crate) fn derivative_cache_generation() -> u64 {
    DERIVATIVE_CACHE_GENERATION.load(std::sync::atomic::Ordering::Acquire)
}

pub(crate) async fn clear_photo_preview_cache(storage: &crate::storage::Storage) {
    DERIVATIVE_CACHE_GENERATION.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    for pool in storage.get_pools() {
        let _ =
            tokio::fs::remove_dir_all(std::path::PathBuf::from(pool.path).join("photo-previews"))
                .await;
    }
    let _ = tokio::fs::remove_dir_all(fallback_photo_preview_base_dir()).await;
}

pub(crate) async fn clear_photo_heic_high_quality_cache(storage: &crate::storage::Storage) {
    for pool in storage.get_pools() {
        let _ = tokio::fs::remove_dir_all(
            std::path::PathBuf::from(pool.path).join("photo-heic-high-quality"),
        )
        .await;
    }
    let _ = tokio::fs::remove_dir_all(fallback_photo_heic_high_quality_base_dir()).await;
}

/// Drop the derivative cache *and* make the rest of the system agree with
/// that. `clear_*_cache` alone left every asset `ready` while three files
/// remained on disk, and nothing rebuilt them
/// (photo-preview-cache-loss-2026-09-20.md). So, in one step: delete the
/// files, put every asset back to `pending` (the API stops advertising a
/// `preview_url` that 404s and the grid shows the spinner), and tell the
/// preview worker to run its reconcile pass now instead of at the next
/// interval. Generation itself still happens only in the worker.
pub(crate) async fn invalidate_photo_derivatives(
    state: &crate::api::ApiState,
    previews: bool,
    heic_high_quality: bool,
    reason: &str,
) {
    if !previews && !heic_high_quality {
        return;
    }
    if previews {
        clear_photo_preview_cache(&state.storage).await;
    }
    if heic_high_quality {
        clear_photo_heic_high_quality_cache(&state.storage).await;
    }
    // `derivative_status` tracks the preview only; the HEIC PNG has no row
    // state, so a HEIC-only invalidation leaves the statuses alone. With
    // generation disabled nothing would ever move the rows out of
    // `pending`, so they are left alone too — the reconcile pass picks the
    // missing files up once generation is enabled again.
    let mut count = 0usize;
    if previews && photo_derivative_generation_enabled(&state.config_store) {
        match state.photo_store.reset_all_derivative_status(
            crate::stores::photo_store::derivative_status::PENDING,
            None,
        ) {
            Ok(changed) => count = changed,
            Err(error) => tracing::error!(
                %error,
                "failed to reset derivative statuses after dropping the preview cache"
            ),
        }
    }
    tracing::info!(
        previews,
        heic_high_quality,
        count,
        reason,
        "photo derivative cache dropped; reconcile pass requested"
    );
    emit_photo_event(
        state,
        PhotoEvent::DerivativesInvalidated {
            count,
            reason: reason.to_string(),
        },
    );
}

/// Per-output-path locks, so two triggers for the same derivative collapse
/// into one run instead of two ffmpeg processes racing to rename over the same
/// file. The loser waits, then finds the winner's output in the cache.
fn derivative_locks() -> &'static Mutex<HashMap<std::path::PathBuf, Arc<tokio::sync::Mutex<()>>>> {
    static LOCKS: OnceLock<Mutex<HashMap<std::path::PathBuf, Arc<tokio::sync::Mutex<()>>>>> =
        OnceLock::new();
    LOCKS.get_or_init(|| Mutex::new(HashMap::new()))
}

async fn lock_derivative(path: &std::path::Path) -> tokio::sync::OwnedMutexGuard<()> {
    let lock = {
        let Ok(mut locks) = derivative_locks().lock() else {
            // A poisoned map would mean giving up the dedup entirely; a fresh
            // lock is still correct, just not shared.
            return Arc::new(tokio::sync::Mutex::new(())).lock_owned().await;
        };
        if locks.len() > 256 {
            locks.retain(|_, lock| Arc::strong_count(lock) > 1);
        }
        locks
            .entry(path.to_path_buf())
            .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
            .clone()
    };
    lock.lock_owned().await
}

/// The cached HEIC high-quality PNG that is still current for `asset`, if
/// one exists — stat only, like [`fresh_cached_photo_preview`].
pub(crate) fn fresh_cached_photo_heic_high_quality(
    storage: &crate::storage::Storage,
    metadata: &dyn crate::common::metadata::MetadataStore,
    asset: &PhotoAsset,
) -> Option<std::path::PathBuf> {
    if !is_heic_asset(asset) {
        return None;
    }
    let read_path = storage
        .get_read_path(&asset.file_uuid)
        .or_else(|| metadata.get_local_path(asset.ino))?;
    let original_modified = std::fs::metadata(&read_path)
        .and_then(|meta| meta.modified())
        .ok();
    current_photo_heic_high_quality_paths(storage, &asset.file_uuid)
        .into_iter()
        .find(|path| cached_preview_is_current(path, original_modified))
}

/// `class` is the media-job class the conversion queues under: `Preview`
/// from the upload pipeline, `Index` from the reconcile pass.
pub(crate) async fn ensure_cached_photo_heic_high_quality(
    storage: &crate::storage::Storage,
    metadata: &dyn crate::common::metadata::MetadataStore,
    asset: &PhotoAsset,
    class: MediaJobClass,
) -> Result<Option<std::path::PathBuf>, String> {
    if !is_heic_asset(asset) {
        return Err("High-quality PNG is only available for HEIC images".to_string());
    }

    let read_path = storage
        .get_read_path(&asset.file_uuid)
        .or_else(|| metadata.get_local_path(asset.ino));
    let Some(read_path) = read_path else {
        return Ok(None);
    };
    let original_modified = std::fs::metadata(&read_path)
        .and_then(|meta| meta.modified())
        .ok();
    let output_paths = current_photo_heic_high_quality_paths(storage, &asset.file_uuid);

    if let Some(current) = output_paths
        .iter()
        .find(|path| cached_preview_is_current(path, original_modified))
    {
        return Ok(Some(current.clone()));
    }

    let primary = output_paths
        .first()
        .cloned()
        .ok_or_else(|| "No HEIC high-quality cache path available".to_string())?;
    let _guard = lock_derivative(&primary).await;
    // Another run may have finished while we waited for the lock.
    if let Some(current) = output_paths
        .iter()
        .find(|path| cached_preview_is_current(path, original_modified))
    {
        return Ok(Some(current.clone()));
    }
    let _permit = media_jobs::acquire(class).await;
    let task_read_path = read_path;
    let task_output_path = primary.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let parent = task_output_path
            .parent()
            .ok_or_else(|| "HEIC high-quality output path has no parent".to_string())?;
        prepare_derivative_dir(parent).map_err(|error| error.to_string())?;
        let filename = task_output_path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("high-quality.png");
        let temp_path = parent.join(format!(".{}.{}.tmp.png", filename, uuid::Uuid::new_v4()));

        let result =
            crate::common::thumbnail::write_heic_primary_png(&task_read_path, &temp_path, None)
                .and_then(|()| {
                    std::fs::rename(&temp_path, &task_output_path).map_err(|error| {
                        format!("HEIC high-quality PNG could not be saved: {error}")
                    })
                });
        if result.is_err() {
            let _ = std::fs::remove_file(temp_path);
        }
        result
    })
    .await
    .map_err(|error| error.to_string())??;

    for mirror in output_paths.iter().skip(1) {
        if let Some(parent) = mirror.parent() {
            if tokio::fs::create_dir_all(parent).await.is_err() {
                continue;
            }
        }
        if let Err(error) = tokio::fs::copy(&primary, mirror).await {
            tracing::warn!(
                from = %primary.display(),
                to = %mirror.display(),
                %error,
                "HEIC high-quality: failed to mirror the preview"
            );
        }
    }

    Ok(Some(primary))
}

/// The cached preview that is still current for `asset`, if one exists —
/// a few `stat` calls, no config read, no writes. The preview worker asks
/// this before it marks an asset `pending`, so the 2-3 triggers every
/// photo receives per upload do not each cost two writer transactions and
/// two broadcasts (efficiency-fixes-2026-09-19.md 段 2).
pub(crate) fn fresh_cached_photo_preview(
    storage: &crate::storage::Storage,
    metadata: &dyn crate::common::metadata::MetadataStore,
    asset: &PhotoAsset,
) -> Option<std::path::PathBuf> {
    let preview_extension = photo_preview_extension(&asset.media_type)?;
    let preview_paths = current_photo_preview_paths(storage, &asset.file_uuid, preview_extension);
    let read_path = storage
        .get_read_path(&asset.file_uuid)
        .or_else(|| metadata.get_local_path(asset.ino))?;
    let original_modified = std::fs::metadata(&read_path)
        .and_then(|meta| meta.modified())
        .ok();
    let is_heic = is_heic_asset(asset);
    preview_paths
        .iter()
        .find(|path| {
            cached_preview_is_current(path, original_modified)
                && (!is_heic
                    || crate::common::thumbnail::heic_primary_cache_marker_path(path).exists())
        })
        .cloned()
}

/// `class` is the media-job class the conversion queues under: `Preview`
/// from the upload pipeline, `Index` from the reconcile pass.
pub(crate) async fn ensure_cached_photo_preview(
    storage: &crate::storage::Storage,
    metadata: &dyn crate::common::metadata::MetadataStore,
    config_store: &ConfigStore,
    asset: &PhotoAsset,
    class: MediaJobClass,
) -> Result<Option<std::path::PathBuf>, String> {
    let preview_extension = photo_preview_extension(&asset.media_type)
        .ok_or_else(|| format!("Unsupported photo media type: {}", asset.media_type))?;
    let preview_paths = current_photo_preview_paths(storage, &asset.file_uuid, preview_extension);

    let read_path = storage
        .get_read_path(&asset.file_uuid)
        .or_else(|| metadata.get_local_path(asset.ino));
    let Some(read_path) = read_path else {
        return Ok(None);
    };
    let original_modified = std::fs::metadata(&read_path)
        .and_then(|meta| meta.modified())
        .ok();
    let preview_settings = load_photo_preview_settings(config_store);
    let is_heic = is_heic_asset(asset);

    let fresh_cached = |paths: &[std::path::PathBuf]| {
        paths
            .iter()
            .find(|path| {
                cached_preview_is_current(path, original_modified)
                    && (!is_heic
                        || crate::common::thumbnail::heic_primary_cache_marker_path(path).exists())
            })
            .cloned()
    };

    if let Some(current) = fresh_cached(&preview_paths) {
        if asset.media_type == "video" {
            remove_legacy_video_preview_paths(storage, &asset.file_uuid).await;
        }
        return Ok(Some(current));
    }

    let primary = preview_paths
        .first()
        .cloned()
        .ok_or_else(|| "No preview cache path available".to_string())?;
    // One generation per output path. Without this, every trigger for the same
    // asset (a photo event per index stage, a regenerate, a client that asked
    // before the first run finished) started its own full transcode, and all
    // but the last renamed its result away.
    let _guard = lock_derivative(&primary).await;
    if let Some(current) = fresh_cached(&preview_paths) {
        if asset.media_type == "video" {
            remove_legacy_video_preview_paths(storage, &asset.file_uuid).await;
        }
        return Ok(Some(current));
    }
    generate_photo_preview_file(
        read_path,
        primary.clone(),
        asset.extension.clone(),
        asset.media_type.clone(),
        asset.width,
        asset.height,
        preview_settings,
        class,
    )
    .await?;
    if is_heic {
        let marker = crate::common::thumbnail::heic_primary_cache_marker_path(&primary);
        if let Err(e) = write_derivative(&marker, b"") {
            tracing::warn!(
                marker = %marker.display(),
                error = %e,
                "photo preview: failed to write the cache marker"
            );
        }
    }

    for mirror in preview_paths.iter().skip(1) {
        if mirror == &primary {
            continue;
        }
        if let Some(parent) = mirror.parent() {
            if let Err(e) = tokio::fs::create_dir_all(parent).await {
                tracing::warn!(
                    dir = %parent.display(),
                    error = %e,
                    "photo preview: failed to create the mirror dir"
                );
                continue;
            }
        }
        if let Err(e) = tokio::fs::copy(&primary, mirror).await {
            tracing::warn!(
                from = %primary.display(),
                to = %mirror.display(),
                error = %e,
                "photo preview: failed to mirror the preview"
            );
        } else if is_heic {
            let marker = crate::common::thumbnail::heic_primary_cache_marker_path(mirror);
            let _ = write_derivative(&marker, b"");
        }
    }

    if asset.media_type == "video" {
        remove_legacy_video_preview_paths(storage, &asset.file_uuid).await;
    }

    Ok(Some(primary))
}

// One argument over the limit since the media-job class rides along; the
// alternative (folding it into `PhotoPreviewSettings`) would mix a queue
// concern into an encoder-settings struct.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn generate_photo_preview_file(
    read_path: std::path::PathBuf,
    output_path: std::path::PathBuf,
    source_extension: String,
    media_type: String,
    source_width: Option<i64>,
    source_height: Option<i64>,
    settings: PhotoPreviewSettings,
    class: MediaJobClass,
) -> Result<(), String> {
    let _permit = media_jobs::acquire(class).await;
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let ext = source_extension
            .trim_start_matches('.')
            .to_ascii_lowercase();
        let output_parent = output_path
            .parent()
            .ok_or_else(|| "Preview output path has no parent directory".to_string())?;
        prepare_derivative_dir(output_parent).map_err(|e| e.to_string())?;

        let output_filename = output_path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("preview");
        let temp_path =
            output_parent.join(format!(".{}.{}.tmp", output_filename, uuid::Uuid::new_v4()));
        // Made here and handed to the converter open: it runs as the
        // converter user, who cannot write in the derivative cache
        // (security-review-2026-10-06.md SR-44).
        let temp = crate::common::converter::create_output(&temp_path).map_err(|e| e.to_string())?;

        let result = if media_type == "video" {
            let source_fps = probe_video_frame_rate(&read_path);
            let scale_filter = video_preview_scale_filter(source_width, source_height);
            let video_filter_chain = match video_preview_fps_filter(source_fps) {
                Some(fps_filter) => format!("{fps_filter},{scale_filter}"),
                None => scale_filter,
            };
            let quality = settings.video_crf;
            let attempts = [
                VideoPreviewEncoder::Av1Nvenc,
                VideoPreviewEncoder::LibvpxVp9,
            ];
            let deadline = std::time::Instant::now() + VIDEO_PREVIEW_LIMIT;
            let mut last_error = None;
            for encoder in attempts {
                let left = deadline.saturating_duration_since(std::time::Instant::now());
                if left.is_zero() {
                    break;
                }
                if let Err(e) = crate::common::converter::rewind_output(&temp) {
                    last_error = Some(e.to_string());
                    break;
                }
                let mut command = video_preview_ffmpeg(encoder);
                command
                    .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
                    .ffmpeg_input(&read_path)
                    .args(build_video_preview_args(encoder, &video_filter_chain, quality))
                    .ffmpeg_output(&temp, &["-f", "webm"]);
                match run_ffmpeg(command, left) {
                    Ok(()) => {
                        last_error = None;
                        break;
                    }
                    Err(e) => last_error = Some(e),
                }
            }
            match last_error {
                Some(err) => Err(err),
                None => Ok(()),
            }
        } else if media_type == "image" {
            let quality = settings.webp_quality;
            let max_edge = (settings.max_edge > 0).then_some(settings.max_edge);
            if matches!(ext.as_str(), "heic" | "heif") {
                crate::common::thumbnail::decode_heic_primary_png(&read_path, max_edge)
                    .and_then(|png| {
                        crate::common::thumbnail::decode_image(&png)
                            .map_err(|error| format!("Decoded HEIC PNG is invalid: {error}"))
                    })
                    .and_then(|image| {
                        crate::common::thumbnail::encode_webp_lossy(&image, quality)
                            .ok_or_else(|| "Failed to encode HEIC preview as WebP".to_string())
                    })
                    .and_then(|webp| write_derivative(&temp_path, &webp))
            } else if ext == "jxr" {
                crate::common::thumbnail::decode_jxr_primary_png(&read_path, max_edge)
                    .and_then(|png| {
                        crate::common::thumbnail::decode_image(&png)
                            .map_err(|error| format!("Decoded JXR PNG is invalid: {error}"))
                    })
                    .and_then(|image| {
                        crate::common::thumbnail::encode_webp_lossy(&image, quality)
                            .ok_or_else(|| "Failed to encode JXR preview as WebP".to_string())
                    })
                    .and_then(|webp| write_derivative(&temp_path, &webp))
            } else if ext == "svg" {
                // Not ImageMagick, which draws SVG through MVG (PA-154).
                let edge = max_edge.unwrap_or(SVG_UNLIMITED_PREVIEW_EDGE);
                crate::common::thumbnail::render_svg_png(&read_path, edge)
                    .and_then(|png| {
                        crate::common::thumbnail::decode_image(&png)
                            .map_err(|error| format!("Drawn SVG PNG is invalid: {error}"))
                    })
                    .and_then(|image| {
                        crate::common::thumbnail::encode_webp_lossy(&image, quality)
                            .ok_or_else(|| "Failed to encode SVG preview as WebP".to_string())
                    })
                    .and_then(|webp| write_derivative(&temp_path, &webp))
            } else {
                let imagemagick_result = build_legacy_image_preview_args(
                    ext.as_str(),
                    quality,
                    settings.max_edge,
                )
                .ok_or_else(|| format!("No ImageMagick coder reads .{ext} files"))
                .and_then(|args| {
                    let source = crate::common::imagemagick::Source::File {
                        path: &read_path,
                        extension: &ext,
                        first_frame: reads_first_frame(&ext),
                    };
                    crate::common::imagemagick::run(
                        &source,
                        &args,
                        &crate::common::imagemagick::Sink::File(&temp, "webp"),
                        IMAGEMAGICK_PREVIEW_LIMIT,
                        None,
                    )
                    .map(drop)
                });
                if matches!(ext.as_str(), "apng" | "avif") {
                    imagemagick_result.or_else(|imagemagick_error| {
                        crate::common::converter::rewind_output(&temp).map_err(|e| e.to_string())?;
                        let mut command = crate::common::ffmpeg::ffmpeg();
                        command
                            .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
                            .ffmpeg_input(&read_path)
                            .args(["-map", "0:v:0", "-frames:v", "1", "-vf", "format=rgba", "-c:v", "libwebp"])
                            .args(["-quality".to_string(), quality.to_string()])
                            .args(["-compression_level", "6"])
                            .ffmpeg_output(&temp, &["-f", "webp"]);
                        run_ffmpeg(command, SINGLE_FRAME_LIMIT).map_err(|ffmpeg_error| {
                            format!(
                                "ImageMagick conversion failed: {}; ffmpeg fallback failed: {}",
                                imagemagick_error, ffmpeg_error
                            )
                        })
                    })
                } else {
                    imagemagick_result
                }
            }
        } else {
            Err(format!("Unsupported photo media type: {}", media_type))
        };

        if let Err(e) = result {
            let _ = std::fs::remove_file(&temp_path);
            return Err(e);
        }

        std::fs::rename(&temp_path, &output_path).map_err(|e| {
            let _ = std::fs::remove_file(&temp_path);
            e.to_string()
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// How long one ImageMagick run for a preview may take: a large RAW or PSD
/// at full size is slow, a wedged one must still end.
const IMAGEMAGICK_PREVIEW_LIMIT: std::time::Duration = std::time::Duration::from_secs(300);

/// ffmpeg as built by the caller (its input from `Converter::ffmpeg_input`),
/// killed after `limit`. Called from a blocking thread.
pub(crate) fn run_ffmpeg(command: crate::common::converter::Converter, limit: std::time::Duration) -> Result<(), String> {
    let output = command
        .run_blocking(limit)
        .map_err(|error| format!("ffmpeg {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(format!("ffmpeg failed: {}", stderr.trim()))
    }
}

pub(crate) async fn generate_face_thumbnail_data(
    read_path: std::path::PathBuf,
    extension: String,
    media_type: String,
    face: PhotoAssetFace,
) -> Option<Vec<u8>> {
    let _permit = media_jobs::acquire(MediaJobClass::Preview).await;
    tokio::task::spawn_blocking(move || -> Option<Vec<u8>> {
        use image::{imageops::FilterType, GenericImageView};

        let ext = extension.trim_start_matches('.').to_ascii_lowercase();
        let is_video = media_type == "video";
        let needs_imagemagick =
            crate::common::media_types::is_imagemagick_thumbnail_extension(&ext);

        let image = if is_video {
            let seek = face
                .frame_ms
                .map(|ms| format!("{:.3}", ms.max(0) as f64 / 1000.0))
                .unwrap_or_else(|| "1".to_string());
            let mut command = crate::common::ffmpeg::ffmpeg();
            command
                .args(["-ss", seek.as_str()])
                .ffmpeg_input(&read_path)
                .args(["-vframes", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);
            let output = command.run_blocking(SINGLE_FRAME_LIMIT).ok()?;
            if !output.status.success() || output.stdout.is_empty() {
                return None;
            }
            crate::common::thumbnail::decode_image(&output.stdout).ok()?
        } else if matches!(ext.as_str(), "heic" | "heif") {
            let png_data =
                crate::common::thumbnail::decode_heic_primary_png(&read_path, None).ok()?;
            crate::common::thumbnail::decode_image(&png_data).ok()?
        } else if ext == "jxr" {
            let png_data =
                crate::common::thumbnail::decode_jxr_primary_png(&read_path, None).ok()?;
            crate::common::thumbnail::decode_image(&png_data).ok()?
        } else if ext == "svg" {
            // Not ImageMagick, which draws SVG through MVG (PA-154).
            let png_data =
                crate::common::thumbnail::render_svg_png(&read_path, SVG_UNLIMITED_PREVIEW_EDGE)
                    .ok()?;
            crate::common::thumbnail::decode_image(&png_data).ok()?
        } else if needs_imagemagick {
            // The input names its coder (PA-154).
            crate::common::imagemagick::coder_for_extension(&ext)?;
            let source = crate::common::imagemagick::Source::File {
                path: &read_path,
                extension: &ext,
                first_frame: reads_first_frame(&ext),
            };
            let png = crate::common::imagemagick::run(
                &source,
                &["-auto-orient".to_string()],
                &crate::common::imagemagick::Sink::Stdout("png"),
                IMAGEMAGICK_PREVIEW_LIMIT,
                None,
            );
            let png_data = if let Ok(output) = png {
                output.stdout
            } else if matches!(ext.as_str(), "apng" | "avif") {
                let mut command = crate::common::ffmpeg::ffmpeg();
                command
                    .args(["-hide_banner", "-loglevel", "error"])
                    .ffmpeg_input(&read_path)
                    .args(["-map", "0:v:0", "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);
                let output = command.run_blocking(SINGLE_FRAME_LIMIT).ok()?;
                if !output.status.success() || output.stdout.is_empty() {
                    return None;
                }
                output.stdout
            } else {
                return None;
            };
            crate::common::thumbnail::decode_image(&png_data).ok()?
        } else {
            let image_data = crate::common::thumbnail::read_for_decode(&read_path)?;
            let decoded = crate::common::thumbnail::decode_image(&image_data).ok()?;
            let orientation = crate::common::exif_orientation::read_orientation_numeric(&read_path);
            crate::common::exif_orientation::apply_orientation(decoded, orientation)
        };

        let (image_w, image_h) = image.dimensions();
        if image_w == 0 || image_h == 0 {
            return None;
        }

        // The box is a fraction of the image the detector saw, never its
        // pixels: that image is a downscaled copy (the backend caps the JPEG
        // it ships, and a video frame is scaled on extraction) while the crop
        // here is cut from the full-size original, so the two scales differ by
        // whatever the original happened to measure (face-crop-scale-2026-09-21.md).
        // A row above 1 predates that rule and is in the old pixel space; its
        // scale was never recorded, so there is nothing to convert it from —
        // leave it to the next index run.
        let max_coord = face
            .bbox_x
            .max(face.bbox_y)
            .max(face.bbox_w)
            .max(face.bbox_h);
        if !(0.0..=1.5).contains(&max_coord) {
            return None;
        }
        let bbox_x = face.bbox_x * image_w as f64;
        let bbox_y = face.bbox_y * image_h as f64;
        let bbox_w = face.bbox_w * image_w as f64;
        let bbox_h = face.bbox_h * image_h as f64;
        if bbox_w <= 1.0 || bbox_h <= 1.0 {
            return None;
        }

        let center_x = bbox_x + bbox_w / 2.0;
        let center_y = bbox_y + bbox_h / 2.0;
        let desired_side = bbox_w.max(bbox_h) * 1.75;
        let max_side = (image_w as f64).min(image_h as f64);
        let side = desired_side.clamp(16.0, max_side);
        let max_x = (image_w as f64 - side).max(0.0);
        let max_y = (image_h as f64 - side).max(0.0);
        let crop_x = (center_x - side / 2.0).clamp(0.0, max_x).round() as u32;
        let crop_y = (center_y - side / 2.0).clamp(0.0, max_y).round() as u32;
        let crop_side = side
            .round()
            .max(1.0)
            .min((image_w - crop_x).min(image_h - crop_y) as f64) as u32;
        if crop_side == 0 {
            return None;
        }

        let crop = image.crop_imm(crop_x, crop_y, crop_side, crop_side);
        let avatar = crop.resize_exact(192, 192, FilterType::Lanczos3);
        crate::common::thumbnail::encode_thumbnail_webp_lossy(&avatar)
    })
    .await
    .unwrap_or(None)
}

#[cfg(test)]
mod video_preview_gpu_tests {
    use super::*;

    /// SE-40: the NVENC attempt gets the GPU's nodes and the libvpx one does
    /// not.
    #[test]
    fn only_the_nvenc_attempt_has_the_gpu() {
        assert!(video_preview_ffmpeg(VideoPreviewEncoder::Av1Nvenc).uses_gpu());
        assert!(!video_preview_ffmpeg(VideoPreviewEncoder::LibvpxVp9).uses_gpu());
    }
}

#[cfg(test)]
mod derivative_file_tests {
    use super::*;
    use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};

    /// SC-21: a derivative is written anew without following a link, served
    /// only as this process's own regular file, and kept in a fallback
    /// directory only when that directory is this process's own.
    #[test]
    fn a_derivative_is_neither_written_nor_served_through_a_link() {
        let base = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-sc21").unwrap();
        let target = base.path().join("secret.env");
        std::fs::write(&target, b"FS_INTERNAL_API_TOKEN=x").unwrap();
        let preview = base.path().join("a.webp");
        symlink(&target, &preview).unwrap();

        // Writing replaces the link and leaves what it named alone.
        write_derivative(&preview, b"webp bytes").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"FS_INTERNAL_API_TOKEN=x");
        assert!(std::fs::symlink_metadata(&preview).unwrap().is_file());
        assert_eq!(std::fs::metadata(&preview).unwrap().mode() & 0o777, 0o600);

        // Serving refuses a link, and serves the file it wrote.
        let served = base.path().join("b.webp");
        symlink(&target, &served).unwrap();
        assert!(open_derivative(&served).is_err());
        assert!(open_derivative(&preview).is_ok());

        // A fallback directory someone else made first is not used.
        let theirs = base.path().join("theirs");
        std::fs::create_dir(&theirs).unwrap();
        std::fs::set_permissions(&theirs, std::fs::Permissions::from_mode(0o777)).unwrap();
        // SAFETY: plain chown of a directory this test made.
        if unsafe { libc::geteuid() } == 0 {
            std::os::unix::fs::chown(&theirs, Some(65534), Some(65534)).unwrap();
            assert!(crate::common::scratch::prepare_private_dir(&theirs).is_err());
        }
        let own = base.path().join("own");
        crate::common::scratch::prepare_private_dir(&own).unwrap();
        assert_eq!(std::fs::metadata(&own).unwrap().mode() & 0o777, 0o700);
    }

    /// The fallback directories are below the data directory, not fixed
    /// names in /tmp. (The variables are not set here: they are the whole
    /// process's, and other tests write scratch files below the data
    /// directory.)
    #[test]
    fn the_fallback_directories_are_below_the_data_directory() {
        let data = std::path::PathBuf::from("/srv/rag-data");
        assert_eq!(cache_root_in(Some(data)), std::path::PathBuf::from("/srv/rag-data/cache"));
        assert!(!cache_root_in(None).starts_with("/tmp/rag_photo_previews"));
    }
}
