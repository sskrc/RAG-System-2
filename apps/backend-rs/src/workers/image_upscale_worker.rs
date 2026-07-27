use crate::api::upload::{inherited_acl, resolve_owner};
use crate::common::image_upscale::{
    default_image_upscale_model_id, image_upscale_model_spec, image_upscale_native_model_name,
    IMAGE_UPSCALE_INPUT_EXTENSIONS, IMAGE_UPSCALE_MODELS, IMAGE_UPSCALE_OUTPUT_FORMAT,
};
use crate::common::inode::{FileKind, Inode};
use crate::common::metadata::MetadataStore;
use crate::task_queue::TaskQueue;
use image::imageops::FilterType;
use image::{DynamicImage, GrayImage, ImageFormat};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::fs;
use tokio::io::{AsyncBufReadExt, BufReader as AsyncBufReader};
use tokio::process::Command;
use tokio::sync::{watch, Semaphore};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub enum ImageUpscaleJobStatus {
    Pending,
    Running,
    Completed,
    Failed(String),
    Cancelled,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImageUpscaleJob {
    pub id: String,
    pub source: String,
    pub source_uuid: Option<String>,
    pub source_label: Option<String>,
    pub target: String,
    pub status: ImageUpscaleJobStatus,
    pub progress: f32,
    pub created_at: u64,
    pub model_id: String,
    pub scale: u32,
    pub user_id: Option<u32>,
    pub output_uuid: Option<String>,
    pub output_filename: Option<String>,
    pub parent_ino: Option<u64>,
    pub save_to_storage: bool,
    pub status_url: Option<String>,
    pub download_url: Option<String>,
    pub events_url: Option<String>,
    pub stage: Option<String>,
    pub stage_detail: Option<String>,
    pub tile_index: Option<u32>,
    pub tile_total: Option<u32>,
    pub tile_size: Option<u32>,
    pub tile_row: Option<u32>,
    pub tile_col: Option<u32>,
    pub tile_rows: Option<u32>,
    pub tile_cols: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImageUpscaleActivity {
    pub pending: usize,
    pub running: usize,
    pub active: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImageUpscaleModelSpecPublic {
    pub id: &'static str,
    pub scale: u32,
    pub label: &'static str,
    pub description: &'static str,
    pub native_model_name: &'static str,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImageUpscaleCapabilities {
    pub default_model_id: String,
    pub output_format: String,
    pub supported_input_extensions: Vec<String>,
    pub models: Vec<ImageUpscaleModelSpecPublic>,
}

#[derive(Debug, Clone)]
pub struct ImageUpscaleBenchmarkResult {
    pub duration_ms: u64,
    pub detail: Option<String>,
    pub backend: Option<String>,
    pub binary: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ImageUpscaleStartResponse {
    pub job_id: String,
    pub source_uuid: String,
    pub source_label: String,
    pub model_id: String,
    pub scale: u32,
    pub save_to_storage: bool,
    pub output_filename: String,
    pub status_url: String,
    pub download_url: String,
    pub events_url: String,
}

#[derive(Debug, Clone)]
struct ImageUpscaleRuntimeConfig {
    binary: String,
    model_dir: PathBuf,
    tile_sizes: Vec<u32>,
    device_policy: String,
    allow_cpu_fallback: bool,
    job_retention_seconds: u64,
    max_concurrent_jobs: usize,
}

#[derive(Debug)]
struct JobEntry {
    job: ImageUpscaleJob,
    notifier: watch::Sender<ImageUpscaleJob>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DeviceMode {
    Auto,
    Cpu,
}

#[derive(Debug, Clone)]
pub struct ImageUpscaleStartJobParams {
    pub source: String,
    pub source_uuid: String,
    pub source_label: String,
    pub source_name: String,
    pub source_ino: u64,
    pub source_path: PathBuf,
    pub target_path: PathBuf,
    pub parent_ino: u64,
    pub uid: u32,
    pub uid_is_admin: bool,
    pub user_default_gid: u32,
    pub model_id: String,
    pub save_to_storage: bool,
    pub output_filename: String,
}

pub struct ImageUpscaleManager {
    jobs: Arc<Mutex<HashMap<String, JobEntry>>>,
    active_tasks: Arc<Mutex<HashMap<String, tokio::task::JoinHandle<()>>>>,
    semaphore: Arc<Semaphore>,
    metadata: Arc<dyn MetadataStore>,
    task_queue: Arc<TaskQueue>,
    ai_processing_enabled: bool,
    event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    config: ImageUpscaleRuntimeConfig,
}

fn env_bool(name: &str, default: bool) -> bool {
    std::env::var(name)
        .ok()
        .map(|value| {
            matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(default)
}

fn env_u64(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(default)
}

fn env_usize(name: &str, default: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|value| value.trim().parse::<usize>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(default)
}

fn parse_tile_sizes(raw: &str) -> Vec<u32> {
    let mut sizes = Vec::new();
    for part in raw.split(',') {
        let Ok(size) = part.trim().parse::<u32>() else {
            continue;
        };
        if size > 0 && !sizes.contains(&size) {
            sizes.push(size);
        }
    }

    if sizes.is_empty() {
        sizes.extend([128, 96, 64]);
    }

    sizes.sort_by(|a, b| b.cmp(a));
    sizes
}

fn resolve_image_upscale_model_dir(binary: &str, model_dir: PathBuf) -> PathBuf {
    if model_dir.join("models").is_dir() {
        return model_dir.join("models");
    }

    Path::new(binary)
        .parent()
        .map(|parent| parent.join("models"))
        .filter(|candidate| candidate.is_dir())
        .unwrap_or(model_dir)
}

fn build_runtime_config() -> ImageUpscaleRuntimeConfig {
    let binary = std::env::var("AI_IMAGE_UPSCALE_BINARY")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "realesrgan-ncnn-vulkan".to_string());

    let model_dir = std::env::var("AI_IMAGE_UPSCALE_MODEL_DIR")
        .ok()
        .map(PathBuf::from)
        .filter(|value| !value.as_os_str().is_empty())
        .unwrap_or_else(|| {
            Path::new(&binary)
                .parent()
                .map(|parent| parent.join("models"))
                .unwrap_or_else(|| PathBuf::from("models"))
        });
    let model_dir = resolve_image_upscale_model_dir(&binary, model_dir);

    let tile_sizes = parse_tile_sizes(
        &std::env::var("AI_IMAGE_UPSCALE_TILE_SIZES").unwrap_or_else(|_| "128,96,64".to_string()),
    );

    ImageUpscaleRuntimeConfig {
        binary,
        model_dir,
        tile_sizes,
        device_policy: std::env::var("AI_IMAGE_UPSCALE_DEVICE_POLICY")
            .unwrap_or_else(|_| "auto".to_string()),
        allow_cpu_fallback: env_bool("AI_IMAGE_UPSCALE_ALLOW_CPU_FALLBACK", false),
        job_retention_seconds: env_u64("AI_IMAGE_UPSCALE_JOB_RETENTION_SECONDS", 24 * 60 * 60),
        max_concurrent_jobs: env_usize("AI_IMAGE_UPSCALE_MAX_WORKERS", 1),
    }
}

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn now_unix_seconds() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn elapsed_ms(started: &Instant) -> u128 {
    started.elapsed().as_millis()
}

fn terminal_status(status: &ImageUpscaleJobStatus) -> bool {
    matches!(
        status,
        ImageUpscaleJobStatus::Completed
            | ImageUpscaleJobStatus::Failed(_)
            | ImageUpscaleJobStatus::Cancelled
    )
}

fn job_is_cancelled(jobs: &Arc<Mutex<HashMap<String, JobEntry>>>, job_id: &str) -> bool {
    let jobs = jobs.lock().unwrap();
    jobs.get(job_id)
        .map(|entry| matches!(entry.job.status, ImageUpscaleJobStatus::Cancelled))
        .unwrap_or(false)
}

fn update_job_snapshot(
    jobs: &Arc<Mutex<HashMap<String, JobEntry>>>,
    job_id: &str,
    update: impl FnOnce(&mut ImageUpscaleJob),
) -> Option<ImageUpscaleJob> {
    let (snapshot, notifier) = {
        let mut jobs_guard = jobs.lock().unwrap();
        let entry = jobs_guard.get_mut(job_id)?;
        update(&mut entry.job);
        (entry.job.clone(), entry.notifier.clone())
    };
    let _ = notifier.send(snapshot.clone());
    Some(snapshot)
}

fn extract_alpha_channel(rgba: &image::RgbaImage) -> GrayImage {
    let mut alpha = Vec::with_capacity((rgba.width() * rgba.height()) as usize);
    for pixel in rgba.pixels() {
        alpha.push(pixel[3]);
    }
    GrayImage::from_raw(rgba.width(), rgba.height(), alpha)
        .unwrap_or_else(|| GrayImage::new(rgba.width(), rgba.height()))
}

fn apply_exif_orientation(image: DynamicImage, source_path: &Path) -> DynamicImage {
    let Some(orientation) = read_exif_orientation(source_path) else {
        return image;
    };

    match orientation {
        2 => image.fliph(),
        3 => image.rotate180(),
        4 => image.flipv(),
        5 => image.fliph().rotate270(),
        6 => image.rotate90(),
        7 => image.fliph().rotate90(),
        8 => image.rotate270(),
        _ => image,
    }
}

fn read_exif_orientation(_source_path: &Path) -> Option<u16> {
    None
}

fn decode_with_image_crate(source_path: &Path) -> Option<DynamicImage> {
    let reader = image::ImageReader::open(source_path).ok()?;
    let reader = reader.with_guessed_format().ok()?;
    let image = reader.decode().ok()?;
    Some(apply_exif_orientation(image, source_path))
}

fn decode_with_imagemagick(source_path: &Path) -> Option<DynamicImage> {
    let input = source_path.to_str()?;
    for program in ["magick", "convert"] {
        let output = std::process::Command::new(program)
            .args([input, "-auto-orient", "png:-"])
            .output()
            .ok()?;
        if output.status.success() && !output.stdout.is_empty() {
            if let Ok(image) = image::load_from_memory(&output.stdout) {
                return Some(image);
            }
        }
    }
    None
}

fn load_input_image(source_path: &Path) -> Result<DynamicImage, String> {
    decode_with_image_crate(source_path)
        .or_else(|| decode_with_imagemagick(source_path))
        .ok_or_else(|| format!("Failed to decode source image: {}", source_path.display()))
}

fn should_retry_with_smaller_tile(error: &str) -> bool {
    let lowered = error.to_ascii_lowercase();
    lowered.contains("out of memory")
        || lowered.contains("cannot allocate")
        || lowered.contains("memory")
        || lowered.contains("vk")
        || lowered.contains("tile")
}

fn parse_progress_percent(line: &str) -> Option<f32> {
    let trimmed = line.trim();
    let percent = trimmed.strip_suffix('%')?.trim();
    percent.parse::<f32>().ok()
}

fn binary_device_mode(policy: &str) -> DeviceMode {
    if policy.trim().eq_ignore_ascii_case("cpu") {
        DeviceMode::Cpu
    } else {
        DeviceMode::Auto
    }
}

fn binary_device_arg(mode: DeviceMode) -> Option<&'static str> {
    match mode {
        DeviceMode::Auto => None,
        DeviceMode::Cpu => Some("-1"),
    }
}

fn device_mode_label(mode: DeviceMode) -> &'static str {
    match mode {
        DeviceMode::Auto => "auto",
        DeviceMode::Cpu => "cpu",
    }
}

fn image_upscale_capabilities() -> ImageUpscaleCapabilities {
    ImageUpscaleCapabilities {
        default_model_id: default_image_upscale_model_id().to_string(),
        output_format: IMAGE_UPSCALE_OUTPUT_FORMAT.to_string(),
        supported_input_extensions: IMAGE_UPSCALE_INPUT_EXTENSIONS
            .iter()
            .map(|ext| (*ext).to_string())
            .collect(),
        models: IMAGE_UPSCALE_MODELS
            .iter()
            .map(|spec| ImageUpscaleModelSpecPublic {
                id: spec.id,
                scale: spec.scale,
                label: spec.label,
                description: spec.description,
                native_model_name: spec.native_model_name,
            })
            .collect(),
    }
}

async fn queue_rag_index_task(
    metadata: Arc<dyn MetadataStore>,
    task_queue: Arc<TaskQueue>,
    ai_processing_enabled: bool,
    inode: Arc<Inode>,
    filename: String,
) {
    if !ai_processing_enabled {
        return;
    }

    let Some(file_uuid) = inode.file_uuid.as_ref() else {
        return;
    };

    let full_path = crate::util::get_full_path(metadata.as_ref(), inode.id)
        .unwrap_or_else(|_| filename.clone());
    let task = crate::task_queue::Task {
        id: Uuid::new_v4().to_string(),
        task_type: "rag_index".to_string(),
        payload: serde_json::json!({
            "uuid": file_uuid,
            "filename": filename,
            "path": full_path
        }),
    };

    if let Err(e) = task_queue.enqueue(&task).await {
        crate::api::util::log_api_error(
            inode.id,
            Some(file_uuid),
            None,
            &format!("Image upscale: failed to auto-queue RAG index task: {}", e),
        );
        crate::util::log_event(
            metadata.as_ref(),
            "AI_index",
            "ERROR",
            "ERROR",
            inode.id,
            Some(file_uuid),
            None,
            &format!(
                "Failed to auto-queue RAG index task for {}: {}",
                filename, e
            ),
        );
        return;
    }

    crate::util::log_event(
        metadata.as_ref(),
        "AI_index",
        "START",
        "INFO",
        inode.id,
        Some(file_uuid),
        Some(&full_path),
        &format!("Auto-queued RAG index task for upscaled file {}", filename),
    );
}

fn propagate_visibility(
    metadata: &Arc<dyn MetadataStore>,
    event_tx: &tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    parent_id: u64,
    inode: &Arc<Inode>,
) {
    let direct_users = crate::def::VirtualFS::get_direct_visible_users(inode);
    if direct_users.is_empty() {
        return;
    }

    let affected = crate::def::VirtualFS::update_visibility_recursive(
        metadata.as_ref(),
        parent_id,
        direct_users,
        std::collections::HashSet::new(),
    );
    for (a_ino, a_parent_ino) in affected {
        let _ = event_tx.send(crate::common::event::FsEvent::AclUpdated {
            ino: a_ino,
            parent_ino: a_parent_ino,
        });
    }
}

impl ImageUpscaleManager {
    pub fn new(
        metadata: Arc<dyn MetadataStore>,
        task_queue: Arc<TaskQueue>,
        ai_processing_enabled: bool,
        event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    ) -> Self {
        let config = build_runtime_config();
        Self {
            jobs: Arc::new(Mutex::new(HashMap::new())),
            active_tasks: Arc::new(Mutex::new(HashMap::new())),
            semaphore: Arc::new(Semaphore::new(config.max_concurrent_jobs)),
            metadata,
            task_queue,
            ai_processing_enabled,
            event_tx,
            config,
        }
    }

    pub fn capabilities(&self) -> ImageUpscaleCapabilities {
        image_upscale_capabilities()
    }

    pub fn spawn_background_tasks(&self) {
        let jobs = self.jobs.clone();
        let active_tasks = self.active_tasks.clone();
        let config = self.config.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(3600));
            loop {
                interval.tick().await;
                Self::cleanup_old_temp_files(&jobs, &active_tasks, config.job_retention_seconds)
                    .await;
            }
        });
    }

    pub fn get_activity(&self) -> ImageUpscaleActivity {
        let jobs = self.jobs.lock().unwrap();
        let pending = jobs
            .values()
            .filter(|entry| matches!(entry.job.status, ImageUpscaleJobStatus::Pending))
            .count();
        let running = jobs
            .values()
            .filter(|entry| matches!(entry.job.status, ImageUpscaleJobStatus::Running))
            .count();

        ImageUpscaleActivity {
            pending,
            running,
            active: pending + running,
            total: jobs.len(),
        }
    }

    pub fn get_job(&self, job_id: &str) -> Option<ImageUpscaleJob> {
        let jobs = self.jobs.lock().unwrap();
        jobs.get(job_id).map(|entry| entry.job.clone())
    }

    pub fn subscribe_job(&self, job_id: &str) -> Option<watch::Receiver<ImageUpscaleJob>> {
        let jobs = self.jobs.lock().unwrap();
        jobs.get(job_id).map(|entry| entry.notifier.subscribe())
    }

    pub fn cancel_job(&self, job_id: &str) {
        let handle = {
            let mut tasks = self.active_tasks.lock().unwrap();
            tasks.remove(job_id)
        };
        if let Some(handle) = handle {
            handle.abort();
        }
        let _ = update_job_snapshot(&self.jobs, job_id, |job| {
            job.status = ImageUpscaleJobStatus::Cancelled;
            job.progress = 0.0;
            job.stage = Some("cancelled".to_string());
            job.stage_detail = None;
            job.tile_index = None;
            job.tile_total = None;
            job.tile_size = None;
            job.tile_row = None;
            job.tile_col = None;
            job.tile_rows = None;
            job.tile_cols = None;
        });
    }

    pub fn start_job(
        &self,
        params: ImageUpscaleStartJobParams,
    ) -> Result<ImageUpscaleStartResponse, String> {
        let model_spec = image_upscale_model_spec(&params.model_id)
            .ok_or_else(|| "Unsupported image upscale model".to_string())?;
        let job_id = Uuid::new_v4().simple().to_string();
        let job_dir = std::env::temp_dir()
            .join("rag_image_upscales")
            .join(&job_id);
        std::fs::create_dir_all(&job_dir)
            .map_err(|e| format!("Failed to create image upscale temp dir: {}", e))?;
        let target_path = job_dir.join(&params.output_filename);

        let status_url = format!("/api/fs/ai/image-upscale/jobs/{}", job_id);
        let download_url = format!("/api/fs/ai/image-upscale/jobs/{}/download", job_id);
        let events_url = format!("/api/fs/ai/image-upscale/jobs/{}/events", job_id);
        let job = ImageUpscaleJob {
            id: job_id.clone(),
            source: params.source.clone(),
            source_uuid: Some(params.source_uuid.clone()),
            source_label: Some(params.source_label.clone()),
            target: target_path.to_string_lossy().into_owned(),
            status: ImageUpscaleJobStatus::Pending,
            progress: 0.0,
            created_at: now_unix_seconds(),
            model_id: params.model_id.clone(),
            scale: model_spec.scale,
            user_id: Some(params.uid),
            output_uuid: None,
            output_filename: Some(params.output_filename.clone()),
            parent_ino: Some(params.parent_ino),
            save_to_storage: params.save_to_storage,
            status_url: Some(status_url.clone()),
            download_url: Some(download_url.clone()),
            events_url: Some(events_url.clone()),
            stage: Some("queued".to_string()),
            stage_detail: Some("waiting for worker".to_string()),
            tile_index: None,
            tile_total: None,
            tile_size: None,
            tile_row: None,
            tile_col: None,
            tile_rows: None,
            tile_cols: None,
        };
        let (notifier, _) = watch::channel(job.clone());
        {
            let mut jobs = self.jobs.lock().unwrap();
            jobs.insert(
                job_id.clone(),
                JobEntry {
                    job: job.clone(),
                    notifier,
                },
            );
        }

        crate::util::log_event(
            self.metadata.as_ref(),
            "IMAGE_UPSCALE",
            "START",
            "INFO",
            params.source_ino,
            Some(&params.source_uuid),
            Some(&params.source_name),
            &format!(
                "Starting image upscale job {} using model {} (save_to_storage={})",
                job_id, params.model_id, params.save_to_storage
            ),
        );
        let _ = self.metadata.log_audit(crate::common::audit::AuditEntry {
            id: None,
            timestamp: std::time::SystemTime::now(),
            uid: params.uid,
            gid: params.user_default_gid,
            action: "START".to_string(),
            path: params.source_name.clone(),
            status: 0,
            detail: Some(format!(
                "service=IMAGE_UPSCALE; Job ID: {}, Model: {}, Save: {}",
                job_id, params.model_id, params.save_to_storage
            )),
        });

        let jobs = self.jobs.clone();
        let active_tasks = self.active_tasks.clone();
        let semaphore = self.semaphore.clone();
        let metadata = self.metadata.clone();
        let task_queue = self.task_queue.clone();
        let ai_processing_enabled = self.ai_processing_enabled;
        let event_tx = self.event_tx.clone();
        let config = self.config.clone();
        let job_id_for_task = job_id.clone();
        let mut task_params = params.clone();
        task_params.target_path = target_path.clone();

        let handle = tokio::spawn(async move {
            let _permit = match semaphore.acquire().await {
                Ok(permit) => permit,
                Err(_) => return,
            };

            Self::run_job(
                jobs.clone(),
                job_id_for_task.clone(),
                task_params,
                metadata,
                task_queue,
                ai_processing_enabled,
                event_tx,
                config,
            )
            .await;

            let mut tasks = active_tasks.lock().unwrap();
            tasks.remove(&job_id_for_task);
        });
        {
            let mut tasks = self.active_tasks.lock().unwrap();
            tasks.insert(job_id.clone(), handle);
        }

        Ok(ImageUpscaleStartResponse {
            job_id,
            source_uuid: params.source_uuid,
            source_label: params.source_label,
            model_id: params.model_id,
            scale: model_spec.scale,
            save_to_storage: params.save_to_storage,
            output_filename: params.output_filename,
            status_url,
            download_url,
            events_url,
        })
    }

    async fn run_job(
        jobs: Arc<Mutex<HashMap<String, JobEntry>>>,
        job_id: String,
        params: ImageUpscaleStartJobParams,
        metadata: Arc<dyn MetadataStore>,
        task_queue: Arc<TaskQueue>,
        ai_processing_enabled: bool,
        event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
        config: ImageUpscaleRuntimeConfig,
    ) {
        if job_is_cancelled(&jobs, &job_id) {
            return;
        }
        let job_started_at = Instant::now();

        let _ = update_job_snapshot(&jobs, &job_id, |job| {
            job.status = ImageUpscaleJobStatus::Running;
            job.progress = 5.0;
            job.stage = Some("loading input".to_string());
            job.stage_detail = Some(params.source_label.clone());
            job.tile_index = None;
            job.tile_total = None;
            job.tile_size = None;
            job.tile_row = None;
            job.tile_col = None;
            job.tile_rows = None;
            job.tile_cols = None;
        });

        if job_is_cancelled(&jobs, &job_id) {
            return;
        }

        let source_image = match load_input_image(&params.source_path) {
            Ok(image) => image,
            Err(error) => {
                let _ = update_job_snapshot(&jobs, &job_id, |job| {
                    job.status = ImageUpscaleJobStatus::Failed(error.clone());
                    job.progress = 100.0;
                    job.stage = Some("failed".to_string());
                    job.stage_detail = Some(error.clone());
                });
                crate::util::log_event(
                    metadata.as_ref(),
                    "IMAGE_UPSCALE",
                    "ERROR",
                    "ERROR",
                    params.source_ino,
                    Some(&params.source_uuid),
                    Some(&params.source_name),
                    &error,
                );
                return;
            }
        };

        let has_alpha = source_image.color().has_alpha();
        let source_rgba = source_image.to_rgba8();
        let alpha_channel = if has_alpha {
            Some(extract_alpha_channel(&source_rgba))
        } else {
            None
        };
        let source_rgb = DynamicImage::ImageRgba8(source_rgba).to_rgb8();
        let job_dir = params
            .target_path
            .parent()
            .map(|path| path.to_path_buf())
            .unwrap_or_else(|| std::env::temp_dir().join("rag_image_upscales"));
        let input_path = job_dir.join("input.png");
        if let Err(error) =
            DynamicImage::ImageRgb8(source_rgb).save_with_format(&input_path, ImageFormat::Png)
        {
            let error = format!("Failed to write normalized input image: {}", error);
            let _ = update_job_snapshot(&jobs, &job_id, |job| {
                job.status = ImageUpscaleJobStatus::Failed(error.clone());
                job.progress = 100.0;
                job.stage = Some("failed".to_string());
                job.stage_detail = Some(error.clone());
            });
            return;
        }

        let model_spec = match image_upscale_model_spec(&params.model_id) {
            Some(spec) => spec,
            None => {
                let error = "Unsupported image upscale model".to_string();
                let _ = update_job_snapshot(&jobs, &job_id, |job| {
                    job.status = ImageUpscaleJobStatus::Failed(error.clone());
                    job.progress = 100.0;
                    job.stage = Some("failed".to_string());
                    job.stage_detail = Some(error.clone());
                });
                return;
            }
        };
        let native_model_name = match image_upscale_native_model_name(&params.model_id) {
            Some(name) => name,
            None => {
                let error = "Unsupported image upscale model".to_string();
                let _ = update_job_snapshot(&jobs, &job_id, |job| {
                    job.status = ImageUpscaleJobStatus::Failed(error.clone());
                    job.progress = 100.0;
                    job.stage = Some("failed".to_string());
                    job.stage_detail = Some(error.clone());
                });
                return;
            }
        };

        if job_is_cancelled(&jobs, &job_id) {
            return;
        }

        let tile_sizes = if config.tile_sizes.is_empty() {
            vec![128, 96, 64]
        } else {
            config.tile_sizes.clone()
        };
        let device_mode = binary_device_mode(&config.device_policy);
        let mut attempt_errors = Vec::new();
        let mut completed = false;

        let attempt_sequences = if config.allow_cpu_fallback && device_mode != DeviceMode::Cpu {
            vec![DeviceMode::Auto, DeviceMode::Cpu]
        } else {
            vec![device_mode]
        };

        for attempt_device in attempt_sequences {
            let mut device_failed = false;
            for (index, tile_size) in tile_sizes.iter().copied().enumerate() {
                let attempt_started_at = Instant::now();
                let device_label = device_mode_label(attempt_device);
                let attempt_result = Self::run_realesrgan_attempt(
                    &jobs,
                    &job_id,
                    &input_path,
                    params.target_path.clone(),
                    native_model_name,
                    model_spec.scale,
                    tile_size,
                    attempt_device,
                    &config,
                )
                .await;
                let attempt_duration_ms = elapsed_ms(&attempt_started_at);

                match attempt_result {
                    Ok(()) => {
                        let attempt_message = format!(
                            "Image upscale job {} completed a realesrgan attempt in {} ms (model={}, tile_size={}, device={})",
                            job_id,
                            attempt_duration_ms,
                            native_model_name,
                            tile_size,
                            device_label
                        );
                        crate::util::log_event(
                            metadata.as_ref(),
                            "IMAGE_UPSCALE",
                            "UPSCALE",
                            "INFO",
                            params.source_ino,
                            Some(&params.source_uuid),
                            Some(&params.source_name),
                            &attempt_message,
                        );
                        let _ = metadata.log_audit(crate::common::audit::AuditEntry {
                            id: None,
                            timestamp: std::time::SystemTime::now(),
                            uid: params.uid,
                            gid: params.user_default_gid,
                            action: "UPSCALE".to_string(),
                            path: params.source_name.clone(),
                            status: 0,
                            detail: Some(format!(
                                "service=IMAGE_UPSCALE; Job ID: {}; Model: {}; Tile size: {}; Device: {}; Duration ms: {}",
                                job_id,
                                params.model_id,
                                tile_size,
                                device_label,
                                attempt_duration_ms
                            )),
                        });
                        completed = true;
                        device_failed = false;
                        break;
                    }
                    Err(error) => {
                        attempt_errors.push(error.clone());
                        let attempt_message = format!(
                            "Image upscale job {} attempt failed in {} ms (model={}, tile_size={}, device={}): {}",
                            job_id,
                            attempt_duration_ms,
                            native_model_name,
                            tile_size,
                            device_label,
                            error
                        );
                        crate::util::log_event(
                            metadata.as_ref(),
                            "IMAGE_UPSCALE",
                            "ERROR",
                            "ERROR",
                            params.source_ino,
                            Some(&params.source_uuid),
                            Some(&params.source_name),
                            &attempt_message,
                        );
                        let _ = metadata.log_audit(crate::common::audit::AuditEntry {
                            id: None,
                            timestamp: std::time::SystemTime::now(),
                            uid: params.uid,
                            gid: params.user_default_gid,
                            action: "ERROR".to_string(),
                            path: params.source_name.clone(),
                            status: 1,
                            detail: Some(format!(
                                "service=IMAGE_UPSCALE; Job ID: {}; Model: {}; Tile size: {}; Device: {}; Duration ms: {}; Error: {}",
                                job_id,
                                params.model_id,
                                tile_size,
                                device_label,
                                attempt_duration_ms,
                                error
                            )),
                        });
                        let retryable = should_retry_with_smaller_tile(&error);
                        let has_more_tiles = index + 1 < tile_sizes.len();
                        if retryable && has_more_tiles {
                            let _ = update_job_snapshot(&jobs, &job_id, |job| {
                                job.stage = Some("retrying with smaller tiles".to_string());
                                job.stage_detail =
                                    Some(format!("tile_size={} -> smaller", tile_size));
                                job.progress = 18.0;
                            });
                            continue;
                        }
                        device_failed = true;
                        break;
                    }
                }
            }

            if completed {
                break;
            }

            if !device_failed {
                break;
            }
        }

        if !completed {
            let message = attempt_errors
                .last()
                .cloned()
                .unwrap_or_else(|| "Image upscale failed".to_string());
            let total_duration_ms = elapsed_ms(&job_started_at);
            let _ = update_job_snapshot(&jobs, &job_id, |job| {
                job.status = ImageUpscaleJobStatus::Failed(message.clone());
                job.progress = 100.0;
                job.stage = Some("failed".to_string());
                job.stage_detail = Some(message.clone());
            });
            crate::util::log_event(
                metadata.as_ref(),
                "IMAGE_UPSCALE",
                "ERROR",
                "ERROR",
                params.source_ino,
                Some(&params.source_uuid),
                Some(&params.source_name),
                &format!(
                    "Image upscale job {} failed after {} ms: {}",
                    job_id, total_duration_ms, message
                ),
            );
            let _ = metadata.log_audit(crate::common::audit::AuditEntry {
                id: None,
                timestamp: std::time::SystemTime::now(),
                uid: params.uid,
                gid: params.user_default_gid,
                action: "ERROR".to_string(),
                path: params.source_name.clone(),
                status: 1,
                detail: Some(format!(
                    "service=IMAGE_UPSCALE; Job ID: {}; Duration ms: {}; Error: {}",
                    job_id, total_duration_ms, message
                )),
            });
            return;
        }

        if job_is_cancelled(&jobs, &job_id) {
            return;
        }

        let mut output_image = match image::open(&params.target_path) {
            Ok(image) => image,
            Err(error) => {
                let message = format!("Failed to read upscale output: {}", error);
                let _ = update_job_snapshot(&jobs, &job_id, |job| {
                    job.status = ImageUpscaleJobStatus::Failed(message.clone());
                    job.progress = 100.0;
                    job.stage = Some("failed".to_string());
                    job.stage_detail = Some(message.clone());
                });
                return;
            }
        };

        let maybe_alpha = alpha_channel.map(|alpha| {
            image::imageops::resize(
                &alpha,
                output_image.width(),
                output_image.height(),
                FilterType::Lanczos3,
            )
        });

        if let Some(alpha) = maybe_alpha {
            let mut rgba = output_image.to_rgba8();
            for (pixel, alpha_pixel) in rgba.pixels_mut().zip(alpha.pixels()) {
                pixel[3] = alpha_pixel[0];
            }
            output_image = DynamicImage::ImageRgba8(rgba);
        }

        let _ = update_job_snapshot(&jobs, &job_id, |job| {
            job.progress = 96.0;
            job.stage = Some("saving output".to_string());
            job.stage_detail = Some(Path::new(&params.output_filename).display().to_string());
        });

        if let Err(error) = output_image.save_with_format(&params.target_path, ImageFormat::Png) {
            let message = format!("Failed to save upscale output: {}", error);
            let _ = update_job_snapshot(&jobs, &job_id, |job| {
                job.status = ImageUpscaleJobStatus::Failed(message.clone());
                job.progress = 100.0;
                job.stage = Some("failed".to_string());
                job.stage_detail = Some(message.clone());
            });
            return;
        }

        let _ = update_job_snapshot(&jobs, &job_id, |job| {
            job.progress = 98.0;
            job.stage = Some("finalizing".to_string());
            job.stage_detail = Some(params.output_filename.clone());
        });

        let mut output_uuid = None;
        if params.save_to_storage {
            let parent = match metadata.get_inode(params.parent_ino) {
                Ok(Some(parent)) => parent,
                Ok(None) => {
                    let message = "Output directory not found".to_string();
                    let _ = update_job_snapshot(&jobs, &job_id, |job| {
                        job.status = ImageUpscaleJobStatus::Failed(message.clone());
                        job.progress = 100.0;
                        job.stage = Some("failed".to_string());
                        job.stage_detail = Some(message.clone());
                    });
                    return;
                }
                Err(error) => {
                    let message = error.to_string();
                    let _ = update_job_snapshot(&jobs, &job_id, |job| {
                        job.status = ImageUpscaleJobStatus::Failed(message.clone());
                        job.progress = 100.0;
                        job.stage = Some("failed".to_string());
                        job.stage_detail = Some(message.clone());
                    });
                    return;
                }
            };
            if parent.kind != FileKind::Directory {
                let message = "Output destination is not a directory".to_string();
                let _ = update_job_snapshot(&jobs, &job_id, |job| {
                    job.status = ImageUpscaleJobStatus::Failed(message.clone());
                    job.progress = 100.0;
                    job.stage = Some("failed".to_string());
                    job.stage_detail = Some(message.clone());
                });
                return;
            }
            // Re-check write permission at import time: the ACL may have been
            // revoked between job start and completion.
            if !params.uid_is_admin
                && !crate::api::util::is_physical_storage(&parent)
                && !parent.can_write(params.uid, params.user_default_gid)
            {
                let message = "Write access denied".to_string();
                let _ = update_job_snapshot(&jobs, &job_id, |job| {
                    job.status = ImageUpscaleJobStatus::Failed(message.clone());
                    job.progress = 100.0;
                    job.stage = Some("failed".to_string());
                    job.stage_detail = Some(message.clone());
                });
                return;
            }

            let acl = inherited_acl(&parent);
            let (owner_uid, owner_gid) =
                resolve_owner(&parent, params.uid, params.user_default_gid);
            let rich_metadata = crate::metadata_extractor::extract_inode_rich_metadata(
                params.target_path.as_path(),
                &params.output_filename,
            )
            .await;

            let new_inode = match metadata.import_file(
                params.parent_ino,
                &params.output_filename,
                params.target_path.as_path(),
                owner_uid,
                owner_gid,
                0o644,
                acl,
                rich_metadata,
            ) {
                Ok(inode) => inode,
                Err(error) => {
                    let message = format!("Failed to import upscaled output: {}", error);
                    let _ = update_job_snapshot(&jobs, &job_id, |job| {
                        job.status = ImageUpscaleJobStatus::Failed(message.clone());
                        job.progress = 100.0;
                        job.stage = Some("failed".to_string());
                        job.stage_detail = Some(message.clone());
                    });
                    return;
                }
            };
            output_uuid = new_inode.file_uuid.clone();
            propagate_visibility(&metadata, &event_tx, params.parent_ino, &new_inode);

            let _ = event_tx.send(crate::common::event::FsEvent::FileCreated {
                ino: new_inode.id,
                parent_ino: params.parent_ino,
                name: params.output_filename.clone(),
            });

            let _ = metadata.log_audit(crate::common::audit::AuditEntry {
                id: None,
                timestamp: std::time::SystemTime::now(),
                uid: params.uid,
                gid: owner_gid,
                action: "STOP".to_string(),
                path: params.output_filename.clone(),
                status: 0,
                detail: Some(format!(
                    "service=IMAGE_UPSCALE; Job {}; Duration ms: {}; Registered as backend id {:?}",
                    job_id,
                    elapsed_ms(&job_started_at),
                    output_uuid
                )),
            });

            crate::util::log_event(
                metadata.as_ref(),
                "IMAGE_UPSCALE",
                "STOP",
                "INFO",
                new_inode.id,
                new_inode.file_uuid.as_deref(),
                Some(&params.output_filename),
                &format!(
                    "Image upscale job {} completed and registered to VFS in {} ms",
                    job_id,
                    elapsed_ms(&job_started_at)
                ),
            );

            queue_rag_index_task(
                metadata.clone(),
                task_queue.clone(),
                ai_processing_enabled,
                new_inode.clone(),
                params.output_filename.clone(),
            )
            .await;
        } else {
            crate::util::log_event(
                metadata.as_ref(),
                "IMAGE_UPSCALE",
                "STOP",
                "INFO",
                params.source_ino,
                Some(&params.source_uuid),
                Some(&params.source_name),
                &format!(
                    "Image upscale job {} completed (download only) in {} ms",
                    job_id,
                    elapsed_ms(&job_started_at)
                ),
            );
            let _ = metadata.log_audit(crate::common::audit::AuditEntry {
                id: None,
                timestamp: std::time::SystemTime::now(),
                uid: params.uid,
                gid: params.user_default_gid,
                action: "STOP".to_string(),
                path: params.source_name.clone(),
                status: 0,
                detail: Some(format!(
                    "service=IMAGE_UPSCALE; Job {}; Duration ms: {}; Download only",
                    job_id,
                    elapsed_ms(&job_started_at)
                )),
            });
        }

        let _ = update_job_snapshot(&jobs, &job_id, |job| {
            job.status = ImageUpscaleJobStatus::Completed;
            job.progress = 100.0;
            job.output_uuid = output_uuid.clone();
            job.output_filename = Some(params.output_filename.clone());
            job.stage = Some("completed".to_string());
            job.stage_detail = Some(params.output_filename.clone());
            job.tile_index = None;
            job.tile_total = None;
            job.tile_size = None;
            job.tile_row = None;
            job.tile_col = None;
            job.tile_rows = None;
            job.tile_cols = None;
        });
    }

    async fn run_realesrgan_attempt(
        jobs: &Arc<Mutex<HashMap<String, JobEntry>>>,
        job_id: &str,
        input_path: &Path,
        output_path: PathBuf,
        native_model_name: &'static str,
        scale: u32,
        tile_size: u32,
        device_mode: DeviceMode,
        config: &ImageUpscaleRuntimeConfig,
    ) -> Result<(), String> {
        let _ = update_job_snapshot(jobs, job_id, |job| {
            job.stage = Some("upscaling".to_string());
            job.stage_detail = Some(format!(
                "model={} tile_size={} device={}",
                native_model_name,
                tile_size,
                match device_mode {
                    DeviceMode::Auto => "auto",
                    DeviceMode::Cpu => "cpu",
                }
            ));
            job.progress = 20.0;
            job.tile_index = None;
            job.tile_total = None;
            job.tile_size = Some(tile_size);
            job.tile_row = None;
            job.tile_col = None;
            job.tile_rows = None;
            job.tile_cols = None;
        });

        let mut command = Command::new(&config.binary);
        command
            .arg("-v")
            .arg("-i")
            .arg(input_path)
            .arg("-o")
            .arg(&output_path)
            .arg("-s")
            .arg(scale.to_string())
            .arg("-m")
            .arg(&config.model_dir)
            .arg("-n")
            .arg(native_model_name)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        if tile_size > 0 {
            command.arg("-t").arg(tile_size.to_string());
        }
        if let Some(gpu_id) = binary_device_arg(device_mode) {
            command.arg("-g").arg(gpu_id);
        }

        let mut child = command
            .spawn()
            .map_err(|error| format!("Failed to start realesrgan-ncnn-vulkan: {}", error))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to capture realesrgan stdout".to_string())?;
        let stderr = child.stderr.take();
        let stderr_reader = tokio::spawn(async move {
            let mut text = String::new();
            if let Some(stderr) = stderr {
                let mut reader = AsyncBufReader::new(stderr).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    if !text.is_empty() {
                        text.push('\n');
                    }
                    text.push_str(line.trim_end());
                }
            }
            text
        });
        let mut reader = AsyncBufReader::new(stdout).lines();
        while let Ok(Some(line)) = reader.next_line().await {
            if let Some(percent) = parse_progress_percent(&line) {
                let _ = update_job_snapshot(jobs, job_id, |job| {
                    job.progress = (20.0 + (percent.min(100.0) * 0.72)).min(95.0);
                    job.stage = Some("upscaling".to_string());
                    job.stage_detail = Some(format!(
                        "model={} tile_size={} device={}",
                        native_model_name,
                        tile_size,
                        match device_mode {
                            DeviceMode::Auto => "auto",
                            DeviceMode::Cpu => "cpu",
                        }
                    ));
                });
            }
        }

        let stderr_text = stderr_reader.await.unwrap_or_default();
        let status = child
            .wait()
            .await
            .map_err(|error| format!("Failed to wait for realesrgan process: {}", error))?;

        if !status.success() {
            let stderr_line = stderr_text
                .lines()
                .rev()
                .find(|line| !line.trim().is_empty())
                .unwrap_or("")
                .trim();
            let message = if stderr_line.is_empty() {
                format!("realesrgan-ncnn-vulkan exited with {}", status)
            } else {
                format!(
                    "realesrgan-ncnn-vulkan exited with {}: {}",
                    status, stderr_line
                )
            };
            return Err(message);
        }

        if !output_path.exists() {
            return Err("realesrgan output file was not created".to_string());
        }

        let _ = update_job_snapshot(jobs, job_id, |job| {
            job.progress = 95.0;
            job.stage = Some("upscaling completed".to_string());
            job.stage_detail = Some(native_model_name.to_string());
        });
        Ok(())
    }

    async fn cleanup_old_temp_files(
        jobs: &Arc<Mutex<HashMap<String, JobEntry>>>,
        active_tasks: &Arc<Mutex<HashMap<String, tokio::task::JoinHandle<()>>>>,
        retention_seconds: u64,
    ) {
        let temp_root = std::env::temp_dir().join("rag_image_upscales");
        if !temp_root.exists() {
            return;
        }

        let now = now_unix_seconds();
        let mut stale_ids = Vec::new();
        {
            let jobs_guard = jobs.lock().unwrap();
            let active_guard = active_tasks.lock().unwrap();
            for (job_id, entry) in jobs_guard.iter() {
                if active_guard.contains_key(job_id) {
                    continue;
                }
                if terminal_status(&entry.job.status)
                    && now.saturating_sub(entry.job.created_at) > retention_seconds
                {
                    stale_ids.push(job_id.clone());
                }
            }
        }

        for job_id in stale_ids {
            let target = {
                let mut jobs_guard = jobs.lock().unwrap();
                jobs_guard.remove(&job_id).map(|entry| entry.job.target)
            };
            if let Some(target) = target {
                if let Some(parent) = Path::new(&target).parent() {
                    let _ = tokio::fs::remove_dir_all(parent).await;
                }
            }
        }

        if let Ok(mut entries) = tokio::fs::read_dir(&temp_root).await {
            while let Ok(Some(entry)) = entries.next_entry().await {
                if let Ok(meta) = entry.metadata().await {
                    if let Ok(modified) = meta.modified() {
                        if let Ok(elapsed) = modified.elapsed() {
                            if elapsed.as_secs() > retention_seconds {
                                let _ = tokio::fs::remove_dir_all(entry.path()).await;
                            }
                        }
                    }
                }
            }
        }
    }
}

pub fn build_capabilities() -> ImageUpscaleCapabilities {
    image_upscale_capabilities()
}

pub async fn benchmark_image_upscale(
    source_path: &Path,
    model_id: &str,
) -> Result<ImageUpscaleBenchmarkResult, String> {
    if !source_path.exists() {
        return Err(format!(
            "Image upscale sample not found: {}",
            source_path.display()
        ));
    }

    let model_spec = image_upscale_model_spec(model_id)
        .ok_or_else(|| "Unsupported image upscale model".to_string())?;
    let native_model_name = image_upscale_native_model_name(model_id)
        .ok_or_else(|| "Unsupported image upscale model".to_string())?;
    let config = build_runtime_config();
    let workspace =
        std::env::temp_dir().join(format!("rag-startup-image-upscale-{}", Uuid::new_v4()));
    fs::create_dir_all(&workspace)
        .await
        .map_err(|error| format!("failed to create temp directory: {error}"))?;
    let source_label = source_path
        .strip_prefix(workspace_root())
        .ok()
        .map(|path| path.display().to_string())
        .unwrap_or_else(|| source_path.display().to_string());

    let jobs = Arc::new(Mutex::new(HashMap::new()));
    let job_id = Uuid::new_v4().simple().to_string();
    let input_path = workspace.join("input.png");
    let output_path = workspace.join("output.png");

    let source_image = load_input_image(source_path)?;
    let has_alpha = source_image.color().has_alpha();
    let source_rgba = source_image.to_rgba8();
    let alpha_channel = if has_alpha {
        Some(extract_alpha_channel(&source_rgba))
    } else {
        None
    };
    let source_rgb = DynamicImage::ImageRgba8(source_rgba).to_rgb8();
    DynamicImage::ImageRgb8(source_rgb)
        .save_with_format(&input_path, ImageFormat::Png)
        .map_err(|error| format!("Failed to write normalized input image: {}", error))?;

    let tile_sizes = if config.tile_sizes.is_empty() {
        vec![128, 96, 64]
    } else {
        config.tile_sizes.clone()
    };
    let device_mode = binary_device_mode(&config.device_policy);
    let attempt_sequences = if config.allow_cpu_fallback && device_mode != DeviceMode::Cpu {
        vec![DeviceMode::Auto, DeviceMode::Cpu]
    } else {
        vec![device_mode]
    };
    let started = Instant::now();
    let mut attempt_errors = Vec::new();
    let mut completed = false;
    let mut completed_device = device_mode;
    let mut completed_tile_size = tile_sizes.first().copied().unwrap_or(128);

    for attempt_device in attempt_sequences {
        let mut device_failed = false;
        for (index, tile_size) in tile_sizes.iter().copied().enumerate() {
            let attempt = ImageUpscaleManager::run_realesrgan_attempt(
                &jobs,
                &job_id,
                &input_path,
                output_path.clone(),
                native_model_name,
                model_spec.scale,
                tile_size,
                attempt_device,
                &config,
            );
            let attempt_result = match tokio::time::timeout(Duration::from_secs(120), attempt).await
            {
                Ok(result) => result,
                Err(_) => {
                    let _ = fs::remove_dir_all(&workspace).await;
                    return Err(format!(
                        "Image upscale attempt timed out after 120s (model={}, tile_size={}, device={})",
                        native_model_name,
                        tile_size,
                        device_mode_label(attempt_device)
                    ));
                }
            };

            match attempt_result {
                Ok(()) => {
                    completed = true;
                    completed_device = attempt_device;
                    completed_tile_size = tile_size;
                    break;
                }
                Err(error) => {
                    attempt_errors.push(error.clone());
                    let retryable = should_retry_with_smaller_tile(&error);
                    let has_more_tiles = index + 1 < tile_sizes.len();
                    if retryable && has_more_tiles {
                        continue;
                    }
                    device_failed = true;
                    break;
                }
            }
        }

        if completed {
            break;
        }
        if !device_failed {
            break;
        }
    }

    if !completed {
        let message = attempt_errors
            .last()
            .cloned()
            .unwrap_or_else(|| "Image upscale failed".to_string());
        let _ = fs::remove_dir_all(&workspace).await;
        return Err(message);
    }

    let mut output_image = match image::open(&output_path) {
        Ok(image) => image,
        Err(error) => {
            let _ = fs::remove_dir_all(&workspace).await;
            return Err(format!("Failed to read upscale output: {}", error));
        }
    };

    if let Some(alpha) = alpha_channel {
        let alpha = image::imageops::resize(
            &alpha,
            output_image.width(),
            output_image.height(),
            FilterType::Lanczos3,
        );
        let mut rgba = output_image.to_rgba8();
        for (pixel, alpha_pixel) in rgba.pixels_mut().zip(alpha.pixels()) {
            pixel[3] = alpha_pixel[0];
        }
        output_image = DynamicImage::ImageRgba8(rgba);
    }

    if let Err(error) = output_image.save_with_format(&output_path, ImageFormat::Png) {
        let _ = fs::remove_dir_all(&workspace).await;
        return Err(format!("Failed to save upscale output: {}", error));
    }

    let duration_ms = started.elapsed().as_millis() as u64;
    let _ = fs::remove_dir_all(&workspace).await;

    Ok(ImageUpscaleBenchmarkResult {
        duration_ms,
        detail: Some(format!(
            "{} · model {} · tile_size={}",
            source_label, model_id, completed_tile_size
        )),
        backend: Some(device_mode_label(completed_device).to_string()),
        binary: Some(config.binary.clone()),
    })
}
