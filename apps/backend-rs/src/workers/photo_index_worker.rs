use crate::api::files::generate_thumbnail_data;
use crate::common::config::Config;
use crate::common::event::{FsEvent, PhotoEvent};
use crate::common::media_types::media_kind_for_name;
use crate::config_store::ConfigStore;
use crate::photo_store::{PhotoIndexFaceInput, PhotoIndexResult, PhotoStore};
use crate::storage::Storage;
use crate::task_queue::{
    group_slot_limit, parse_queue_groups, Task, TaskQueue, DEFAULT_QUEUE_GROUPS,
};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Arc;
use tokio::process::Command;
use tokio::sync::broadcast;
use tokio::time::{sleep, Duration};

const PHOTO_INDEX_QUEUE_NAME_ENV: &str = "AI_PHOTO_INDEX_QUEUE";
const DEFAULT_PHOTO_INDEX_QUEUE_NAME: &str = "tasks:photo_index";
const INTERNAL_AI_WORKER_URL_ENV: &str = "INTERNAL_AI_WORKER_URL";
const DEFAULT_INTERNAL_AI_WORKER_URL: &str = "http://127.0.0.1:8000";
const INTERNAL_API_TOKEN_ENV: &str = "FS_INTERNAL_API_TOKEN";
const PHOTO_VIDEO_MAX_FRAMES_ENV: &str = "PHOTO_VIDEO_MAX_FRAMES";
const DEFAULT_PHOTO_VIDEO_MAX_FRAMES: usize = 3;
const PHOTO_ANALYSIS_TIMEOUT_SECS: u64 = 300;

const PHOTO_THUMBNAIL_REQUIRED_EXTENSIONS: &[&str] = &[
    "apng", "arw", "avif", "cr2", "cr3", "cur", "dds", "dng", "eps", "exr", "hdr", "heic", "heif",
    "icns", "j2c", "j2k", "jp2", "jpc", "jxl", "ktx", "ktx2", "nef", "orf", "pam", "pbm", "pgm",
    "pnm", "ppm", "psd", "psb", "raf", "rw2", "tga", "xcf", "xbm", "xpm",
];

#[derive(Debug, Clone, Default, Deserialize)]
struct PhotoIndexTaskPayload {
    asset_id: Option<i64>,
    uuid: Option<String>,
    ino: Option<u64>,
    filename: Option<String>,
    media_type: Option<String>,
    extension: Option<String>,
    size: Option<u64>,
    modified_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
struct PhotoAnalyzeRequest {
    image_b64: String,
    frame_ms: Option<i64>,
    include_embedding: bool,
    include_faces: bool,
    include_perceptual_hash: bool,
}

#[derive(Debug, Clone, Deserialize)]
struct PhotoAnalyzeResponse {
    image_embedding_model: Option<String>,
    image_embedding: Option<Vec<f32>>,
    perceptual_hash: Option<String>,
    #[serde(default)]
    faces: Vec<PhotoIndexFaceInput>,
}

#[derive(Debug, Clone)]
struct PhotoIndexTaskContext {
    task_id: String,
    asset_id: i64,
    file_uuid: String,
    filename: String,
    media_type: String,
    extension: String,
    ino: Option<u64>,
    size: Option<u64>,
    modified_at: Option<i64>,
}

#[derive(Debug, Clone)]
struct VideoFrame {
    frame_ms: Option<i64>,
    bytes: Vec<u8>,
}

#[derive(Clone)]
struct PhotoIndexAiClient {
    client: Client,
    base_url: String,
    internal_token: Option<String>,
}

impl PhotoIndexAiClient {
    fn new(base_url: String, internal_token: Option<String>) -> Result<Self, String> {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .pool_idle_timeout(Duration::from_secs(60))
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self {
            client,
            base_url,
            internal_token,
        })
    }

    async fn analyze_image(
        &self,
        image_bytes: &[u8],
        frame_ms: Option<i64>,
        include_embedding: bool,
        include_faces: bool,
        include_perceptual_hash: bool,
    ) -> Result<PhotoAnalyzeResponse, String> {
        let url = format!(
            "{}/api/ai/photo/analyze",
            self.base_url.trim_end_matches('/')
        );
        let payload = PhotoAnalyzeRequest {
            image_b64: BASE64_STANDARD.encode(image_bytes),
            frame_ms,
            include_embedding,
            include_faces,
            include_perceptual_hash,
        };

        let mut request = self
            .client
            .post(url)
            .json(&payload)
            .timeout(Duration::from_secs(PHOTO_ANALYSIS_TIMEOUT_SECS));
        if let Some(token) = &self.internal_token {
            request = request.header("X-Internal-Token", token);
        }

        let response = request.send().await.map_err(|error| error.to_string())?;
        if !response.status().is_success() {
            let status = response.status();
            let detail = response.text().await.unwrap_or_default();
            return Err(format!(
                "photo analysis failed: HTTP {}{}{}",
                status.as_u16(),
                if detail.trim().is_empty() { "" } else { ": " },
                detail.trim()
            ));
        }

        response
            .json::<PhotoAnalyzeResponse>()
            .await
            .map_err(|error| error.to_string())
    }
}

fn env_string(name: &str, default: &str) -> String {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| default.to_string())
}

fn env_usize(name: &str, default: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|value| value.trim().parse::<usize>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(default)
}

fn photo_index_queue_name() -> String {
    env_string(PHOTO_INDEX_QUEUE_NAME_ENV, DEFAULT_PHOTO_INDEX_QUEUE_NAME)
}

fn photo_video_max_frames() -> usize {
    env_usize(PHOTO_VIDEO_MAX_FRAMES_ENV, DEFAULT_PHOTO_VIDEO_MAX_FRAMES)
}

fn internal_api_token() -> Option<String> {
    std::env::var(INTERNAL_API_TOKEN_ENV)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn index_block_reason(
    config: &Config,
    conversion_manager: &crate::ffmpeg_worker::ConversionManager,
    last_busy_end: &mut Option<std::time::Instant>,
) -> Option<String> {
    if !config.ai_index_require_idle.unwrap_or(true) {
        return None;
    }

    let activity = conversion_manager.get_activity();
    if activity.active > 0 {
        *last_busy_end = Some(std::time::Instant::now());
        return Some(format!("backend_active={}", activity.active));
    }

    if let Some(last_busy_end) = last_busy_end.as_ref() {
        let grace = Duration::from_secs(config.ai_index_idle_grace_seconds.unwrap_or(30));
        let elapsed = last_busy_end.elapsed();
        if elapsed < grace {
            return Some(format!("backend_grace={}s", (grace - elapsed).as_secs()));
        }
    }

    None
}

fn thumbnail_required_extension(extension: &str) -> bool {
    let extension = extension.trim_start_matches('.').to_ascii_lowercase();
    PHOTO_THUMBNAIL_REQUIRED_EXTENSIONS.contains(&extension.as_str())
}

fn normalize_extension(filename: &str, extension: Option<&str>) -> String {
    if let Some(extension) = extension {
        let value = extension
            .trim()
            .trim_start_matches('.')
            .to_ascii_lowercase();
        if !value.is_empty() {
            return value;
        }
    }
    Path::new(filename)
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.trim_start_matches('.').to_ascii_lowercase())
        .unwrap_or_default()
}

fn normalize_media_type(media_type: Option<&str>, filename: &str) -> String {
    let media_type = media_type
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| !value.is_empty());
    if let Some(media_type) = media_type {
        return media_type;
    }
    media_kind_for_name(filename)
        .map(|value| value.to_string())
        .unwrap_or_default()
}

fn resolve_task_context(task: &Task) -> Result<PhotoIndexTaskContext, String> {
    let payload = serde_json::from_value::<PhotoIndexTaskPayload>(task.payload.clone())
        .map_err(|error| format!("invalid photo index payload: {}", error))?;
    let asset_id = payload
        .asset_id
        .ok_or_else(|| "missing asset_id".to_string())?;
    let file_uuid = payload.uuid.ok_or_else(|| "missing uuid".to_string())?;
    let filename = payload
        .filename
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| file_uuid.clone());
    let extension = normalize_extension(&filename, payload.extension.as_deref());
    let media_type = normalize_media_type(payload.media_type.as_deref(), &filename);

    Ok(PhotoIndexTaskContext {
        task_id: task.id.clone(),
        asset_id,
        file_uuid,
        filename,
        media_type,
        extension,
        ino: payload.ino,
        size: payload.size,
        modified_at: payload.modified_at,
    })
}

fn build_base_result(context: &PhotoIndexTaskContext) -> PhotoIndexResult {
    PhotoIndexResult {
        task_id: Some(context.task_id.clone()),
        file_uuid: Some(context.file_uuid.clone()),
        ino: context.ino,
        size: context.size,
        modified_at: context.modified_at,
        status: None,
        error: None,
        image_embedding_model: None,
        image_embedding: None,
        perceptual_hash: None,
        faces: Vec::new(),
    }
}

fn build_skipped_result(context: &PhotoIndexTaskContext, error: String) -> PhotoIndexResult {
    let mut result = build_base_result(context);
    result.status = Some("skipped".to_string());
    result.error = Some(error);
    result
}

fn build_error_result(context: &PhotoIndexTaskContext, error: String) -> PhotoIndexResult {
    let mut result = build_base_result(context);
    result.status = Some("error".to_string());
    result.error = Some(error);
    result
}

async fn emit_photo_event(event_tx: &broadcast::Sender<FsEvent>, event: PhotoEvent) {
    let _ = event_tx.send(FsEvent::PhotoUpdate { event });
}

async fn emit_photo_asset_changed(
    event_tx: &broadcast::Sender<FsEvent>,
    asset: &crate::photo_store::PhotoAsset,
    reason: &str,
) {
    emit_photo_event(
        event_tx,
        PhotoEvent::AssetChanged {
            asset_id: asset.id,
            ino: asset.ino,
            file_uuid: asset.file_uuid.clone(),
            virtual_path: asset.virtual_path.clone(),
            media_type: asset.media_type.clone(),
            status: asset.photo_index_status.clone(),
            reason: reason.to_string(),
        },
    )
    .await;
}

fn photo_face_scope_ids(photo_store: &PhotoStore, asset_id: i64) -> (Vec<i64>, Vec<i64>) {
    let faces = photo_store.list_asset_faces(asset_id).unwrap_or_default();
    let mut person_ids = faces
        .iter()
        .filter_map(|face| face.person_id)
        .collect::<Vec<_>>();
    person_ids.sort_unstable();
    person_ids.dedup();

    let mut cluster_ids = faces
        .iter()
        .filter(|face| face.manual_status != "not_a_face" && face.manual_status != "ignored")
        .filter_map(|face| face.effective_cluster_id.or(face.cluster_id))
        .collect::<Vec<_>>();
    cluster_ids.sort_unstable();
    cluster_ids.dedup();
    (person_ids, cluster_ids)
}

async fn emit_photo_people_changed_for_asset(
    photo_store: &PhotoStore,
    event_tx: &broadcast::Sender<FsEvent>,
    asset_id: Option<i64>,
    reason: &str,
) {
    let (person_ids, cluster_ids) = asset_id
        .map(|id| photo_face_scope_ids(photo_store, id))
        .unwrap_or_default();
    emit_photo_event(
        event_tx,
        PhotoEvent::PeopleChanged {
            asset_id,
            person_ids,
            cluster_ids,
            reason: reason.to_string(),
        },
    )
    .await;
}

async fn emit_similarity_changed(
    event_tx: &broadcast::Sender<FsEvent>,
    asset_id: Option<i64>,
    group_id: Option<i64>,
    reason: &str,
) {
    emit_photo_event(
        event_tx,
        PhotoEvent::SimilarityChanged {
            asset_id,
            group_id,
            status: Some("pending".to_string()),
            reason: reason.to_string(),
        },
    )
    .await;
}

async fn refresh_similarity_for_asset(
    photo_store: Arc<PhotoStore>,
    event_tx: &broadcast::Sender<FsEvent>,
    asset_id: i64,
) -> Result<(), String> {
    let photo_store_for_refresh = photo_store.clone();
    let result = tokio::task::spawn_blocking(move || {
        photo_store_for_refresh.refresh_similarity_for_asset_by_id(asset_id)
    })
    .await
    .map_err(|error| error.to_string())?;

    match result {
        Ok(Some(group_id)) => {
            emit_similarity_changed(
                event_tx,
                Some(asset_id),
                Some(group_id),
                "similarity_refreshed",
            )
            .await;
            Ok(())
        }
        Ok(None) => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

async fn apply_index_result(
    photo_store: Arc<PhotoStore>,
    event_tx: &broadcast::Sender<FsEvent>,
    asset_id: i64,
    result: PhotoIndexResult,
) -> Result<(), String> {
    let apply_store = photo_store.clone();
    let summary =
        tokio::task::spawn_blocking(move || apply_store.apply_index_result(asset_id, result))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())?;

    emit_photo_asset_changed(event_tx, &summary.asset, "index_result").await;
    emit_photo_people_changed_for_asset(
        &photo_store,
        event_tx,
        Some(summary.asset.id),
        "index_result",
    )
    .await;
    if let Err(error) = refresh_similarity_for_asset(photo_store, event_tx, summary.asset.id).await
    {
        eprintln!(
            "Photo index worker similarity refresh failed for asset {}: {}",
            summary.asset.id, error
        );
    }
    Ok(())
}

fn is_supported_photo_media(media_type: &str, filename: &str) -> bool {
    media_type.eq_ignore_ascii_case("image")
        || media_type.eq_ignore_ascii_case("video")
        || media_kind_for_name(filename).is_some()
}

fn is_image_media(media_type: &str, filename: &str) -> bool {
    media_type.eq_ignore_ascii_case("image")
        || media_kind_for_name(filename).is_some_and(|kind| kind == "image")
}

fn is_video_media(media_type: &str, filename: &str) -> bool {
    media_type.eq_ignore_ascii_case("video")
        || media_kind_for_name(filename).is_some_and(|kind| kind == "video")
}

async fn load_image_bytes_for_analysis(
    storage: &Storage,
    file_uuid: &str,
    extension: &str,
) -> Result<Vec<u8>, String> {
    let read_path = storage
        .get_read_path(file_uuid)
        .ok_or_else(|| format!("photo file not found: {}", file_uuid))?;
    if thumbnail_required_extension(extension) {
        generate_thumbnail_data(&read_path, extension)
            .await
            .ok_or_else(|| format!("failed to generate thumbnail for {}", file_uuid))
    } else {
        tokio::fs::read(&read_path)
            .await
            .map_err(|error| format!("failed to read photo file {}: {}", file_uuid, error))
    }
}

async fn video_duration_seconds(path: &Path) -> Result<Option<f64>, String> {
    let output = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
        ])
        .arg(path)
        .output()
        .await
        .map_err(|error| format!("ffprobe execution failed: {}", error))?;

    if !output.status.success() {
        return Ok(None);
    }

    let duration = String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<f64>()
        .ok();
    Ok(duration)
}

fn video_frame_timestamps(duration_seconds: Option<f64>, max_frames: usize) -> Vec<Option<f64>> {
    let Some(duration) = duration_seconds.filter(|value| *value > 0.0) else {
        return vec![None];
    };
    let count = max_frames.max(1);
    if count == 1 {
        return vec![Some(duration / 2.0)];
    }

    // Keep every requested timestamp strictly before the container duration.
    // Seeking to `duration - 0.001` can still land after the final decodable
    // frame (especially for variable-frame-rate MOV files), in which case
    // ffmpeg exits successfully but writes no image.
    let interval = duration / count as f64;
    (0..count)
        .map(|index| Some(index as f64 * interval))
        .collect()
}

async fn extract_video_frame(
    path: &Path,
    timestamp_seconds: Option<f64>,
) -> Result<Vec<u8>, String> {
    let mut command = Command::new("ffmpeg");
    command.args(["-hide_banner", "-loglevel", "error"]);
    if let Some(timestamp_seconds) = timestamp_seconds {
        let timestamp = format!("{timestamp_seconds:.3}");
        command.args(["-ss", timestamp.as_str()]);
    }
    command
        .arg("-i")
        .arg(path)
        .args(["-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"]);
    let output = command
        .output()
        .await
        .map_err(|error| format!("ffmpeg execution failed: {}", error))?;

    if !output.status.success() || output.stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if stderr.is_empty() {
            return Err("ffmpeg failed to extract video frame".to_string());
        }
        return Err(format!("ffmpeg failed to extract video frame: {stderr}"));
    }

    Ok(output.stdout)
}

async fn extract_video_frames(path: &Path, max_frames: usize) -> Result<Vec<VideoFrame>, String> {
    let duration = video_duration_seconds(path).await?;
    let timestamps = video_frame_timestamps(duration, max_frames);
    let mut frames = Vec::with_capacity(timestamps.len());
    for timestamp in timestamps {
        let bytes = extract_video_frame(path, timestamp).await?;
        let frame_ms = timestamp.map(|value| (value * 1000.0).round() as i64);
        frames.push(VideoFrame { frame_ms, bytes });
    }
    Ok(frames)
}

async fn analyze_image_task(
    ai_client: &PhotoIndexAiClient,
    storage: &Storage,
    context: &PhotoIndexTaskContext,
    face_enabled: bool,
    similarity_enabled: bool,
) -> Result<PhotoIndexResult, String> {
    let image_bytes =
        load_image_bytes_for_analysis(storage, &context.file_uuid, &context.extension).await?;
    let analysis = ai_client
        .analyze_image(
            &image_bytes,
            None,
            similarity_enabled,
            face_enabled,
            similarity_enabled,
        )
        .await?;

    let mut result = build_base_result(context);
    result.status = Some("ready".to_string());
    result.image_embedding_model = analysis.image_embedding_model;
    result.image_embedding = analysis.image_embedding;
    result.perceptual_hash = analysis.perceptual_hash;
    result.faces = analysis.faces;
    Ok(result)
}

async fn analyze_video_task(
    ai_client: &PhotoIndexAiClient,
    storage: &Storage,
    context: &PhotoIndexTaskContext,
    face_enabled: bool,
    similarity_enabled: bool,
) -> Result<PhotoIndexResult, String> {
    let read_path = storage
        .get_read_path(&context.file_uuid)
        .ok_or_else(|| format!("photo file not found: {}", context.file_uuid))?;
    let frames = extract_video_frames(&read_path, photo_video_max_frames()).await?;
    let Some(first_frame) = frames.first() else {
        return Err("no decodable frames".to_string());
    };

    let first_analysis = ai_client
        .analyze_image(
            &first_frame.bytes,
            first_frame.frame_ms,
            similarity_enabled,
            face_enabled,
            similarity_enabled,
        )
        .await?;

    let mut faces = first_analysis.faces;
    for frame in frames.iter().skip(1) {
        let analysis = ai_client
            .analyze_image(&frame.bytes, frame.frame_ms, false, face_enabled, false)
            .await?;
        faces.extend(analysis.faces);
    }

    let mut result = build_base_result(context);
    result.status = Some("ready".to_string());
    result.image_embedding_model = first_analysis.image_embedding_model;
    result.image_embedding = first_analysis.image_embedding;
    result.perceptual_hash = first_analysis.perceptual_hash;
    result.faces = faces;
    Ok(result)
}

async fn process_photo_index_task(
    ai_client: &PhotoIndexAiClient,
    config_store: &ConfigStore,
    photo_store: Arc<PhotoStore>,
    storage: &Storage,
    event_tx: &broadcast::Sender<FsEvent>,
    task: &Task,
) -> Result<(), String> {
    let context = resolve_task_context(task)?;
    let config: Config = config_store
        .load()
        .map_err(|error| error.to_string())?
        .unwrap_or_default();

    if !config.ai_processing_enabled.unwrap_or(true) {
        let result = build_skipped_result(&context, "AI processing is disabled".to_string());
        apply_index_result(photo_store.clone(), event_tx, context.asset_id, result).await?;
        return Ok(());
    }
    if !config.photo_explorer_enabled.unwrap_or(true) {
        let result = build_skipped_result(&context, "Photo Explorer is disabled".to_string());
        apply_index_result(photo_store.clone(), event_tx, context.asset_id, result).await?;
        return Ok(());
    }

    let face_enabled = config.photo_face_detection_enabled.unwrap_or(true);
    let similarity_enabled = config.photo_similarity_detection_enabled.unwrap_or(true);
    let video_enabled = config.photo_video_analysis_enabled.unwrap_or(true);

    let is_image = is_image_media(&context.media_type, &context.filename);
    let is_video = is_video_media(&context.media_type, &context.filename);
    let video_face_enabled = is_video && face_enabled && video_enabled;
    let should_analyze_image = is_image && (face_enabled || similarity_enabled);
    let should_analyze_video = is_video && video_face_enabled;

    if is_video && !video_face_enabled {
        let result = build_skipped_result(
            &context,
            "photo video face analysis is disabled".to_string(),
        );
        apply_index_result(photo_store.clone(), event_tx, context.asset_id, result).await?;
        return Ok(());
    }
    if !is_supported_photo_media(&context.media_type, &context.filename) {
        let result = build_skipped_result(
            &context,
            format!(
                "unsupported photo media type: {}",
                if context.media_type.is_empty() {
                    context.extension.clone()
                } else {
                    context.media_type.clone()
                }
            ),
        );
        apply_index_result(photo_store.clone(), event_tx, context.asset_id, result).await?;
        return Ok(());
    }
    if !should_analyze_image && !should_analyze_video {
        let result = build_skipped_result(
            &context,
            "no Photo Explorer analysis features are enabled".to_string(),
        );
        apply_index_result(photo_store.clone(), event_tx, context.asset_id, result).await?;
        return Ok(());
    }

    let result = match if is_video {
        analyze_video_task(
            ai_client,
            storage,
            &context,
            face_enabled,
            similarity_enabled,
        )
        .await
    } else {
        analyze_image_task(
            ai_client,
            storage,
            &context,
            face_enabled,
            similarity_enabled,
        )
        .await
    } {
        Ok(result) => result,
        Err(error) => {
            let result = build_error_result(&context, error.clone());
            apply_index_result(photo_store.clone(), event_tx, context.asset_id, result).await?;
            return Err(error);
        }
    };

    apply_index_result(photo_store.clone(), event_tx, context.asset_id, result).await
}

/// Pick the AI-worker endpoint for this slot ordinal. Falls back to the
/// default client when a single endpoint is configured or the URL is bad.
fn select_ai_client(
    default_client: &PhotoIndexAiClient,
    config: &Config,
    slot_index: u64,
) -> PhotoIndexAiClient {
    let spec = config
        .ai_worker_urls
        .clone()
        .unwrap_or_else(|| env_string(INTERNAL_AI_WORKER_URL_ENV, DEFAULT_INTERNAL_AI_WORKER_URL));
    let endpoints = crate::common::config::parse_endpoint_list(&spec);
    if endpoints.len() <= 1 {
        return default_client.clone();
    }
    let endpoint = endpoints[slot_index as usize % endpoints.len()].clone();
    PhotoIndexAiClient::new(endpoint, internal_api_token())
        .unwrap_or_else(|_| default_client.clone())
}

pub async fn start_photo_index_worker(
    task_queue: Arc<TaskQueue>,
    config_store: Arc<ConfigStore>,
    photo_store: Arc<PhotoStore>,
    storage: Storage,
    conversion_manager: Arc<crate::ffmpeg_worker::ConversionManager>,
    event_tx: broadcast::Sender<FsEvent>,
) {
    let ai_client = match PhotoIndexAiClient::new(
        env_string(INTERNAL_AI_WORKER_URL_ENV, DEFAULT_INTERNAL_AI_WORKER_URL),
        internal_api_token(),
    ) {
        Ok(client) => client,
        Err(error) => {
            eprintln!(
                "Photo index worker failed to initialize AI client: {}",
                error
            );
            return;
        }
    };
    let queue_name = photo_index_queue_name();
    let mut last_busy_end: Option<std::time::Instant> = None;
    let worker_id = format!("photo-index-{}", std::process::id());
    // Long enough for multi-frame video analysis; expires automatically if
    // this process dies so the task is redelivered.
    const TASK_LEASE_SECONDS: u64 = 1800;

    println!("Photo index worker started, listening to {}...", queue_name);

    loop {
        let claimed = match task_queue.claim(
            std::slice::from_ref(&queue_name),
            &worker_id,
            TASK_LEASE_SECONDS,
        ) {
            Ok(claimed) => claimed,
            Err(error) => {
                eprintln!("Photo index worker queue error: {}", error);
                sleep(Duration::from_secs(2)).await;
                continue;
            }
        };
        let Some(task) = claimed else {
            sleep(Duration::from_secs(2)).await;
            continue;
        };

        let filename = task
            .payload
            .as_object()
            .and_then(|payload| payload.get("filename"))
            .and_then(|value| value.as_str())
            .or_else(|| {
                task.payload
                    .as_object()
                    .and_then(|payload| payload.get("uuid"))
                    .and_then(|value| value.as_str())
            })
            .unwrap_or("unknown")
            .to_string();

        if task.task_type != "photo_index" {
            eprintln!(
                "Photo index worker received unsupported task type: {}",
                task.task_type
            );
            let _ = task_queue.fail(&task.id, "unsupported task type", false);
            continue;
        }

        let config = config_store.load().ok().flatten().unwrap_or_default();
        if let Some(reason) = index_block_reason(&config, &conversion_manager, &mut last_busy_end) {
            if let Err(error) = task_queue.release(&task.id, 2) {
                eprintln!(
                    "Photo index worker failed to defer task {} due to {}: {}",
                    task.id, reason, error
                );
            }
            sleep(Duration::from_secs(2)).await;
            continue;
        }

        // Queues in the same concurrency group (default: everything GPU-heavy)
        // must not run at the same time beyond the group limit — on a single
        // GPU this keeps photo analysis and RAG indexing strictly serialized.
        let group_spec = config
            .ai_queue_groups
            .clone()
            .unwrap_or_else(|| DEFAULT_QUEUE_GROUPS.to_string());
        let slot_group = parse_queue_groups(&group_spec).get("photo_index").cloned();
        let mut slot_index: u64 = 0;
        if let Some(group) = slot_group.as_deref() {
            let limit = group_slot_limit(group, config.ai_gpu_concurrency.unwrap_or(0));
            let mut waited = 0u64;
            slot_index = loop {
                match task_queue.acquire_slot(group, &worker_id, limit, TASK_LEASE_SECONDS) {
                    Ok(Some(slot)) => break slot,
                    Ok(None) => {}
                    Err(error) => {
                        eprintln!("Photo index worker slot error: {}", error);
                    }
                }
                sleep(Duration::from_secs(2)).await;
                waited += 2;
                if waited % 60 == 0 {
                    let _ = task_queue.heartbeat(
                        std::slice::from_ref(&task.id),
                        &worker_id,
                        TASK_LEASE_SECONDS,
                    );
                }
            };
        }

        // Several AI-worker instances may be configured; pick one by slot
        // ordinal so concurrent slots use different workers (= GPUs/hosts).
        let task_ai_client = select_ai_client(&ai_client, &config, slot_index);

        println!(
            "Worker: Processing task {} - {} ({}) from {}",
            task.id, task.task_type, filename, queue_name
        );

        let result = process_photo_index_task(
            &task_ai_client,
            &config_store,
            photo_store.clone(),
            &storage,
            &event_tx,
            &task,
        )
        .await;

        if let Some(group) = slot_group.as_deref() {
            let _ = task_queue.release_slot(group, &worker_id);
        }

        match result {
            Ok(()) => {
                if let Err(error) = task_queue.complete(&task.id) {
                    eprintln!(
                        "Photo index worker failed to ack task {}: {}",
                        task.id, error
                    );
                }
            }
            Err(error) => {
                eprintln!(
                    "Photo index worker failed for task {} ({}): {}",
                    task.id, filename, error
                );
                // The error is already recorded on the asset; do not retry
                // endlessly on data-dependent failures.
                let _ = task_queue.fail(&task.id, &error, false);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{thumbnail_required_extension, video_frame_timestamps};

    #[test]
    fn thumbnail_required_extension_matches_expected_formats() {
        assert!(thumbnail_required_extension("heic"));
        assert!(thumbnail_required_extension(".tga"));
        assert!(!thumbnail_required_extension("jpg"));
    }

    #[test]
    fn video_frame_timestamps_return_single_frame_without_duration() {
        let timestamps = video_frame_timestamps(None, 3);
        assert_eq!(timestamps, vec![None]);
    }

    #[test]
    fn video_frame_timestamps_spread_evenly_for_known_duration() {
        let timestamps = video_frame_timestamps(Some(10.0), 3);
        assert_eq!(timestamps.len(), 3);
        assert!((timestamps[0].unwrap() - 0.0).abs() < 1e-9);
        assert!((timestamps[1].unwrap() - (10.0 / 3.0)).abs() < 1e-6);
        assert!((timestamps[2].unwrap() - (20.0 / 3.0)).abs() < 1e-6);
        assert!(timestamps
            .iter()
            .flatten()
            .all(|timestamp| *timestamp < 10.0));
    }

    #[test]
    fn video_frame_timestamps_use_midpoint_for_single_frame() {
        assert_eq!(video_frame_timestamps(Some(10.0), 1), vec![Some(5.0)]);
    }
}
