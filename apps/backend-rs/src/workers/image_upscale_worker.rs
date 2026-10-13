use crate::api::upload::{inherited_acl, resolve_owner};
use crate::common::converter::{Converter, Workspace};
use crate::common::env::env_optional_string;
use crate::common::image_upscale::{
    default_image_upscale_model_id, image_upscale_model_spec, image_upscale_native_model_name,
    IMAGE_UPSCALE_INPUT_EXTENSIONS, IMAGE_UPSCALE_MODELS, IMAGE_UPSCALE_OUTPUT_FORMAT,
};
use crate::common::inode::{FileKind, Inode};
use crate::common::metadata::MetadataStore;
use image::imageops::FilterType;
use image::{DynamicImage, GrayImage, ImageFormat};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use parking_lot::Mutex;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::fs;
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
    /// Where the source's bytes are read, held until the job is over: for a
    /// file its backend opened, the path names the open descriptor
    /// (security-review-2026-10-06.md SR-93).
    pub source_read: Arc<crate::storage::local_read::LocalRead>,
    pub target_path: PathBuf,
    pub parent_ino: u64,
    pub uid: u32,
    pub uid_is_admin: bool,
    pub user_default_gid: u32,
    pub model_id: String,
    pub save_to_storage: bool,
    pub output_filename: String,
}

/// Why an upscale was not started.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StartError {
    /// The disk the output is written to has no room above the free-space
    /// floor (security-review-2026-10-12.md SE-59).
    DiskFull,
    Failed(String),
}

impl std::fmt::Display for StartError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StartError::DiskFull => write!(f, "Not enough free disk space"),
            StartError::Failed(message) => write!(f, "{message}"),
        }
    }
}

impl From<String> for StartError {
    fn from(message: String) -> Self {
        StartError::Failed(message)
    }
}

pub struct ImageUpscaleManager {
    jobs: Arc<Mutex<HashMap<String, JobEntry>>>,
    active_tasks: Arc<Mutex<HashMap<String, tokio::task::JoinHandle<()>>>>,
    semaphore: Arc<Semaphore>,
    metadata: Arc<dyn MetadataStore>,
    event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    config: ImageUpscaleRuntimeConfig,
}

use crate::common::env::{env_opt_in as env_bool, env_positive_usize as env_usize, env_u64};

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

/// Where the setup puts realesrgan-ncnn-vulkan, its models in `models/`
/// beside it: outside the data directory, where only root may write
/// (security-review-2026-10-06.md SR-43). The setup writes it to
/// `AI_IMAGE_UPSCALE_BINARY`; this is the same default for a run without it.
const DEFAULT_BINARY: &str = "/usr/local/lib/realesrgan-ncnn-vulkan/realesrgan-ncnn-vulkan";

fn build_runtime_config() -> ImageUpscaleRuntimeConfig {
    let binary = env_optional_string("AI_IMAGE_UPSCALE_BINARY").unwrap_or_else(|| DEFAULT_BINARY.to_string());

    let model_dir =
        crate::common::env::env_path("AI_IMAGE_UPSCALE_MODEL_DIR").unwrap_or_else(|| {
            Path::new(&binary)
                .parent()
                .map(|parent| parent.join("models"))
                .unwrap_or_else(|| PathBuf::from("models"))
        });
    let model_dir = resolve_image_upscale_model_dir(&binary, model_dir);

    let tile_sizes = parse_tile_sizes(&crate::common::env::env_string(
        "AI_IMAGE_UPSCALE_TILE_SIZES",
        "128,96,64",
    ));

    ImageUpscaleRuntimeConfig {
        binary,
        model_dir,
        tile_sizes,
        device_policy: crate::common::env::env_string("AI_IMAGE_UPSCALE_DEVICE_POLICY", "auto"),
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
    let jobs = jobs.lock();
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
        let mut jobs_guard = jobs.lock();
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

fn decode_with_image_crate(source_path: &Path) -> Option<DynamicImage> {
    let reader = image::ImageReader::open(source_path).ok()?;
    let reader = reader.with_guessed_format().ok()?;
    let image = reader.decode().ok()?;
    let orientation = crate::common::exif_orientation::read_orientation_numeric(source_path);
    Some(crate::common::exif_orientation::apply_orientation(
        image,
        orientation,
    ))
}

/// Upscale jobs' working files (`$RAG_DATA_DIR/tmp/upscale`): the source
/// as PNG, the model's tiles and its output, which for a 4x upscale is
/// sixteen times the pixels — on the data disk, not the RAM-backed /tmp
/// (PA-103).
const UPSCALE_WORK_KIND: &str = "upscale";

/// The fallback decoder, at the media-job gate and with a time limit
/// (PA-263): the upscale holds no slot of its own, so this ran outside the
/// gate. Called from a blocking thread. The input names its coder from the
/// file's name, so the file is read as what it says it is or not at all
/// (PA-154).
fn decode_with_imagemagick(source_path: &Path, extension: &str) -> Option<DynamicImage> {
    let source = crate::common::imagemagick::Source::File { path: source_path, extension, first_frame: false };
    let output = crate::common::imagemagick::run(
        &source,
        &["-auto-orient".to_string()],
        &crate::common::imagemagick::Sink::Stdout("png"),
        Duration::from_secs(120),
        Some(crate::workers::media_jobs::MediaJobClass::ConvertImage),
    )
    .ok()?;
    image::load_from_memory(&output.stdout).ok()
}

/// The names the model reads and writes in its workspace.
const MODEL_INPUT: &str = "input.png";
const MODEL_OUTPUT: &str = "output.png";

/// The largest output the model's workspace hands back: a 4x upscale of a
/// large picture, as PNG.
const MODEL_OUTPUT_MAX_BYTES: u64 = 4 * 1024 * 1024 * 1024;

/// A workspace for the model with `input` (the normalized PNG) copied in:
/// realesrgan-ncnn-vulkan takes only paths, and runs as the converter user
/// (security-review-2026-10-06.md SR-44).
fn model_workspace(input: &Path) -> Result<Arc<Workspace>, String> {
    let workspace = Workspace::new().map_err(|error| format!("Failed to start realesrgan-ncnn-vulkan: {error}"))?;
    workspace
        .copy_in(input, MODEL_INPUT)
        .map_err(|error| format!("Failed to hand the input to realesrgan-ncnn-vulkan: {error}"))?;
    Ok(workspace)
}

/// `source_name` is the file's own name: `source_path` is where its bytes
/// are, which need not say what they are.
fn load_input_image(source_path: &Path, source_name: &str) -> Result<DynamicImage, String> {
    let extension = crate::common::media_types::extension_lower(source_name).unwrap_or_default();
    decode_with_image_crate(source_path)
        .or_else(|| decode_with_imagemagick(source_path, &extension))
        .ok_or_else(|| format!("Failed to decode source image: {}", source_path.display()))
}

/// Why [`prepare_upscale_input`] failed: an unreadable source is the user's
/// file (logged as such); a failed write is ours.
enum PrepareError {
    Decode(String),
    Write(String),
}

/// Decode the source, set its alpha aside and write the RGB PNG the model
/// reads. Blocking — a large image is seconds of CPU and the decoder may
/// fall back to `magick` — so the job runs it with spawn_blocking; on the
/// async threads it held a tokio worker for all of that (PA-102).
fn prepare_upscale_input(
    source_path: &Path,
    source_name: &str,
    input_path: &Path,
) -> Result<Option<GrayImage>, PrepareError> {
    let source_image = load_input_image(source_path, source_name).map_err(PrepareError::Decode)?;
    let has_alpha = source_image.color().has_alpha();
    let source_rgba = source_image.to_rgba8();
    let alpha_channel = has_alpha.then(|| extract_alpha_channel(&source_rgba));
    let source_rgb = DynamicImage::ImageRgba8(source_rgba).to_rgb8();
    DynamicImage::ImageRgb8(source_rgb)
        .save_with_format(input_path, ImageFormat::Png)
        .map_err(|error| PrepareError::Write(format!("Failed to write normalized input image: {}", error)))?;
    Ok(alpha_channel)
}

/// Put the source's alpha back on the model's output (resized to it) and
/// save it over itself. Blocking, like [`prepare_upscale_input`].
fn finish_upscale_output(output_path: &Path, alpha_channel: Option<GrayImage>) -> Result<(), String> {
    let mut output_image = image::open(output_path)
        .map_err(|error| format!("Failed to read upscale output: {}", error))?;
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
    output_image
        .save_with_format(output_path, ImageFormat::Png)
        .map_err(|error| format!("Failed to save upscale output: {}", error))
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(work).await.map_err(|error| error.to_string())
}

fn should_retry_with_smaller_tile(error: &str) -> bool {
    let lowered = error.to_ascii_lowercase();
    lowered.contains("out of memory")
        || lowered.contains("cannot allocate")
        || lowered.contains("memory")
        || lowered.contains("vk")
        || lowered.contains("tile")
}

/// What an attempt answers when the disk under the output is at its floor:
/// the next attempt (a smaller tile, the CPU) would produce the same output
/// for the same disk, so the job ends on it (SE-59).
const DISK_FULL_OUTPUT: &str = "Not enough free disk space to write the upscaled image";

/// The floor for the `produced` bytes about to be copied to `output_path` on
/// the data disk, reserved until the guard is dropped (SE-59).
fn admit_output(
    output_path: &Path,
    produced: u64,
) -> Result<Option<crate::common::disk_floor::ServerWrite>, String> {
    let Some(dir) = output_path.parent() else {
        return Ok(None);
    };
    crate::common::disk_floor::admit_server_write(dir.to_path_buf(), produced.min(MODEL_OUTPUT_MAX_BYTES))
        .map(Some)
        .map_err(|_| DISK_FULL_OUTPUT.to_string())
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

/// The upscaler as a converter in `workspace`. It is one of the few that use
/// the GPU (the container's `/dev`, the video and render groups), unless it
/// is asked to run on the CPU (security-review-2026-10-12.md SE-40).
fn upscaler(binary: &str, workspace: &Arc<Workspace>, device_mode: DeviceMode) -> Converter {
    let mut command = Converter::in_workspace(binary, workspace);
    if device_mode == DeviceMode::Auto {
        command.with_gpu();
    }
    command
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

fn propagate_visibility(
    metadata: &Arc<dyn MetadataStore>,
    event_tx: &tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    parent_id: u64,
    inode: &Arc<Inode>,
) {
    let direct_users = crate::vfs::def::VirtualFS::get_direct_visible_users(inode);
    if direct_users.is_empty() {
        return;
    }

    let affected = crate::vfs::def::VirtualFS::propagate_visibility(metadata.as_ref(), parent_id);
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
        event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    ) -> Self {
        let config = build_runtime_config();
        Self {
            jobs: Arc::new(Mutex::new(HashMap::new())),
            active_tasks: Arc::new(Mutex::new(HashMap::new())),
            semaphore: Arc::new(Semaphore::new(config.max_concurrent_jobs)),
            metadata,
            event_tx,
            config,
        }
    }

    pub fn capabilities(&self) -> ImageUpscaleCapabilities {
        image_upscale_capabilities()
    }

    pub fn spawn_background_tasks(&self) {
        // Job directories of the previous run, whose jobs are gone.
        crate::common::scratch::clear_work_dir(UPSCALE_WORK_KIND);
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
        let jobs = self.jobs.lock();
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
        let jobs = self.jobs.lock();
        jobs.get(job_id).map(|entry| entry.job.clone())
    }

    pub fn subscribe_job(&self, job_id: &str) -> Option<watch::Receiver<ImageUpscaleJob>> {
        let jobs = self.jobs.lock();
        jobs.get(job_id).map(|entry| entry.notifier.subscribe())
    }

    pub fn cancel_job(&self, job_id: &str) {
        let handle = {
            let mut tasks = self.active_tasks.lock();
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
    ) -> Result<ImageUpscaleStartResponse, StartError> {
        let model_spec = image_upscale_model_spec(&params.model_id)
            .ok_or_else(|| "Unsupported image upscale model".to_string())?;
        // The output is written under the work directory, which is on the
        // data disk: the floor is held before the job is made, as an
        // upload's is (SE-59). The source's size is what is known of it, and
        // nothing stays reserved: the model works outside the data
        // directory, and the output is admitted again with its real size
        // when it is copied out (`admit_output`).
        let expected = std::fs::metadata(params.source_read.path()).map(|meta| meta.len()).unwrap_or(0);
        let _admitted = crate::common::disk_floor::admit_server_write(
            crate::common::scratch::work_dir(UPSCALE_WORK_KIND),
            expected,
        )
        .map_err(|_| StartError::DiskFull)?;
        let job_id = Uuid::new_v4().simple().to_string();
        let job_dir = crate::common::scratch::work_dir(UPSCALE_WORK_KIND).join(&job_id);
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
            let mut jobs = self.jobs.lock();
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
                event_tx,
                config,
            )
            .await;

            let mut tasks = active_tasks.lock();
            tasks.remove(&job_id_for_task);
        });
        {
            let mut tasks = self.active_tasks.lock();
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

        let job_dir = params
            .target_path
            .parent()
            .map(|path| path.to_path_buf())
            .unwrap_or_else(|| crate::common::scratch::work_dir(UPSCALE_WORK_KIND));
        let input_path = job_dir.join("input.png");
        let prepared = {
            let (source, name, input) =
                (params.source_read.path().to_path_buf(), params.source_name.clone(), input_path.clone());
            blocking(move || prepare_upscale_input(&source, &name, &input))
                .await
                .unwrap_or_else(|error| Err(PrepareError::Write(error)))
        };
        let alpha_channel = match prepared {
            Ok(alpha_channel) => alpha_channel,
            Err(PrepareError::Decode(error)) => {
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
            Err(PrepareError::Write(error)) => {
                let _ = update_job_snapshot(&jobs, &job_id, |job| {
                    job.status = ImageUpscaleJobStatus::Failed(error.clone());
                    job.progress = 100.0;
                    job.stage = Some("failed".to_string());
                    job.stage_detail = Some(error.clone());
                });
                return;
            }
        };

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

        let workspace = match model_workspace(&input_path) {
            Ok(workspace) => workspace,
            Err(error) => {
                let _ = update_job_snapshot(&jobs, &job_id, |job| {
                    job.status = ImageUpscaleJobStatus::Failed(error.clone());
                    job.progress = 100.0;
                    job.stage = Some("failed".to_string());
                    job.stage_detail = Some(error.clone());
                });
                return;
            }
        };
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
                    &workspace,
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
                        if error == DISK_FULL_OUTPUT {
                            // Another attempt writes the same output to the same disk.
                            device_failed = false;
                            break;
                        }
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

        let _ = update_job_snapshot(&jobs, &job_id, |job| {
            job.progress = 96.0;
            job.stage = Some("saving output".to_string());
            job.stage_detail = Some(Path::new(&params.output_filename).display().to_string());
        });

        let finished = {
            let target = params.target_path.clone();
            blocking(move || finish_upscale_output(&target, alpha_channel))
                .await
                .unwrap_or_else(Err)
        };
        if let Err(message) = finished {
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
            let rich_metadata = crate::common::metadata_extractor::extract_inode_rich_metadata(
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

    /// One run of the model on the input in `workspace`; its output is
    /// copied to `output_path` (read out of the workspace without following
    /// links).
    async fn run_realesrgan_attempt(
        jobs: &Arc<Mutex<HashMap<String, JobEntry>>>,
        job_id: &str,
        workspace: &Arc<Workspace>,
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

        let mut command = upscaler(&config.binary, workspace, device_mode);
        command
            .arg("-v")
            .arg("-i")
            .arg(MODEL_INPUT)
            .arg("-o")
            .arg(MODEL_OUTPUT)
            .arg("-s")
            .arg(scale.to_string())
            .arg("-m")
            .arg(&config.model_dir)
            .arg("-n")
            .arg(native_model_name)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if tile_size > 0 {
            command.arg("-t").arg(tile_size.to_string());
        }
        if let Some(gpu_id) = binary_device_arg(device_mode) {
            command.arg("-g").arg(gpu_id);
        }

        let (command, _workspace) = command
            .into_command()
            .map_err(|error| format!("Failed to start realesrgan-ncnn-vulkan: {}", error))?;
        let mut command = Command::from(command);
        command.kill_on_drop(true);
        let mut child = command
            .spawn()
            .map_err(|error| format!("Failed to start realesrgan-ncnn-vulkan: {}", error))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Failed to capture realesrgan stdout".to_string())?;
        let stderr = child.stderr.take();
        // stderr's end only, and stdout a bounded line at a time: both were
        // held whole (security-review-2026-10-07.md SC-14).
        let stderr_reader = tokio::spawn(async move {
            match stderr {
                Some(stderr) => String::from_utf8_lossy(&crate::common::process::read_tail(stderr).await).into_owned(),
                None => String::new(),
            }
        });
        crate::common::process::for_each_line(stdout, 4096, |line| {
            if let Some(percent) = parse_progress_percent(line) {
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
        })
        .await;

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

        // The model's output is outside the data directory; what is copied
        // out is the write on the data disk, and its size is known now.
        let produced = workspace.open(MODEL_OUTPUT).and_then(|file| file.metadata()).map(|meta| meta.len()).unwrap_or(0);
        let _reserved = match admit_output(&output_path, produced) {
            Ok(reserved) => reserved,
            Err(message) => {
                let _ = std::fs::remove_file(&output_path);
                return Err(message);
            }
        };
        let copied = crate::common::converter::create_output(&output_path)
            .and_then(|mut file| workspace.copy_out(MODEL_OUTPUT, &mut file, MODEL_OUTPUT_MAX_BYTES));
        if let Err(error) = copied {
            let _ = std::fs::remove_file(&output_path);
            return Err(format!("realesrgan output file was not created: {error}"));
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
        let temp_root = crate::common::scratch::work_dir(UPSCALE_WORK_KIND);
        if !temp_root.exists() {
            return;
        }

        let now = now_unix_seconds();
        let mut stale_ids = Vec::new();
        {
            let jobs_guard = jobs.lock();
            let active_guard = active_tasks.lock();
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
                let mut jobs_guard = jobs.lock();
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

    let alpha_channel = {
        let (source, input) = (source_path.to_path_buf(), input_path.clone());
        let name = source_label.clone();
        blocking(move || prepare_upscale_input(&source, &name, &input))
            .await?
            .map_err(|error| match error {
                PrepareError::Decode(message) | PrepareError::Write(message) => message,
            })?
    };
    let model = match model_workspace(&input_path) {
        Ok(model) => model,
        Err(error) => {
            let _ = fs::remove_dir_all(&workspace).await;
            return Err(error);
        }
    };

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
                &model,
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

    let finished = {
        let output = output_path.clone();
        blocking(move || finish_upscale_output(&output, alpha_channel))
            .await
            .unwrap_or_else(Err)
    };
    if let Err(error) = finished {
        let _ = fs::remove_dir_all(&workspace).await;
        return Err(error);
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

#[cfg(test)]
mod tests {
    use super::*;

    /// SE-59: an upscale writes to the data disk, so it is not started when
    /// that disk is at its free-space floor, and a refused one leaves no job.
    #[tokio::test]
    async fn an_upscale_is_not_started_on_a_disk_at_its_floor() {
        let state = crate::api::test_support::test_state();
        let manager = ImageUpscaleManager::new(state.metadata.clone(), state.event_tx.clone());
        let params = || ImageUpscaleStartJobParams {
            source: "uuid:x".to_string(),
            source_uuid: "x".to_string(),
            source_label: "a.png".to_string(),
            source_name: "a.png".to_string(),
            source_ino: 1,
            source_read: Arc::new(crate::storage::local_read::LocalRead::at(PathBuf::from("/nonexistent/a.png"))),
            target_path: PathBuf::new(),
            parent_ino: 1,
            uid: 7,
            uid_is_admin: false,
            user_default_gid: 7,
            model_id: crate::common::image_upscale::default_image_upscale_model_id().to_string(),
            save_to_storage: false,
            output_filename: "a_x2.png".to_string(),
        };
        {
            let _floor = crate::common::disk_floor::FloorForTest::set(1 << 60);
            assert_eq!(manager.start_job(params()).unwrap_err(), StartError::DiskFull);
        }
        assert_eq!(manager.get_activity().total, 0, "no job was made");
    }

    /// SE-59: the output of the model is admitted with its real size when it
    /// is copied out to the data disk, and a disk at its floor refuses it
    /// with the answer that ends the job (a retry would write the same).
    #[test]
    fn an_upscaled_output_is_admitted_when_it_is_copied_out() {
        let dir = std::env::temp_dir().join(format!("rag-se59-up-{}", uuid::Uuid::new_v4()));
        let output = dir.join("out.png");
        {
            let _floor = crate::common::disk_floor::FloorUnderForTest::set(&dir, u64::MAX);
            assert_eq!(admit_output(&output, 4096).err().as_deref(), Some(DISK_FULL_OUTPUT));
        }
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&dir, 1);
        assert!(admit_output(&output, 4096).unwrap().is_some());
        assert!(!should_retry_with_smaller_tile(DISK_FULL_OUTPUT), "not retried with a smaller tile");
    }

    /// The binary and its models are where the setup installs them, outside
    /// the data directory, and the setup's defaults say the same
    /// (security-review-2026-10-06.md SR-43): `tools/` in the data directory
    /// was where anyone who could write RAG_DATA_DIR's parent could swap the
    /// binary the backend runs.
    #[test]
    fn the_binary_is_outside_the_data_directory() {
        let setup = std::fs::read_to_string(workspace_root().join("async-setup.sh")).unwrap();
        let default = |name: &str| -> String {
            setup
                .lines()
                .find_map(|line| line.strip_prefix(&format!("{name}|")))
                .and_then(|rest| rest.split('|').nth(1))
                .unwrap_or_else(|| panic!("{name} is not in the settings table"))
                .to_string()
        };
        let binary = default("AI_IMAGE_UPSCALE_BINARY");
        let models = default("AI_IMAGE_UPSCALE_MODEL_DIR");
        assert_eq!(binary, DEFAULT_BINARY);
        assert_eq!(Path::new(&models), Path::new(DEFAULT_BINARY).parent().unwrap().join("models"));
        for path in [&binary, &models] {
            assert!(!path.contains("DATA_DIR") && !path.contains("/tools/"), "{path}");
        }
        if crate::common::env::env_optional_string("AI_IMAGE_UPSCALE_BINARY").is_none() {
            assert_eq!(build_runtime_config().binary, DEFAULT_BINARY);
        }
    }

    /// The model runs through the converter launcher, as the converter user,
    /// and reaches its device: a 2x upscale of a small picture kept where
    /// only root may enter, written back to where the job wants it
    /// (security-review-2026-10-06.md SR-44). Needs the binary
    /// (`AI_IMAGE_UPSCALE_BINARY`, or where the setup puts it).
    #[tokio::test]
    async fn the_model_runs_through_the_launcher() {
        use std::os::unix::fs::PermissionsExt;
        let config = build_runtime_config();
        if !Path::new(&config.binary).is_file() {
            crate::common::converter::skipped(&format!("{} is not installed", config.binary));
            return;
        }
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-upscale-launcher").unwrap();
        let source = dir.path().join("source.png");
        image::RgbImage::from_fn(8, 6, |x, y| image::Rgb([(x * 30) as u8, (y * 40) as u8, 90])).save(&source).unwrap();
        let input = dir.path().join("input.png");
        assert!(prepare_upscale_input(&source, "source.png", &input).is_ok());
        for path in [&source, &input] {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let workspace = model_workspace(&input).unwrap();
        let output = dir.path().join("output.png");
        let jobs = Arc::new(Mutex::new(HashMap::new()));
        ImageUpscaleManager::run_realesrgan_attempt(
            &jobs,
            "test",
            &workspace,
            output.clone(),
            "realesr-animevideov3",
            2,
            0,
            binary_device_mode(&config.device_policy),
            &config,
        )
        .await
        .unwrap();
        let upscaled = image::open(&output).unwrap();
        assert_eq!((upscaled.width(), upscaled.height()), (16, 12));
    }

    /// SE-40: the upscaler is a converter that asks for the GPU (the
    /// container's `/dev`, the video and render groups), unless it is told to
    /// run on the CPU.
    #[test]
    fn the_upscaler_asks_for_the_gpu_unless_it_runs_on_the_cpu() {
        let workspace = Workspace::new().unwrap();
        assert!(upscaler("realesrgan", &workspace, DeviceMode::Auto).uses_gpu());
        assert!(!upscaler("realesrgan", &workspace, DeviceMode::Cpu).uses_gpu());
    }

    /// SE-40: in a mount namespace of its own (a test's own view), where a
    /// converter that does not ask for the GPU has a `/dev` without it, the
    /// model still runs: it asks for the GPU, and gets the container's `/dev`
    /// and the groups it had before. (Not the CPU mode: this binary answers
    /// `-g -1` with "invalid gpu device" whatever the `/dev` is.)
    #[test]
    fn the_model_runs_in_the_mounts_it_is_given() {
        use crate::common::converter_sandbox::{scratch_places, with_test_view, Hidden};
        use std::os::unix::fs::PermissionsExt;
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 {
            crate::common::converter::skipped("not root, so there is no mount namespace");
            return;
        }
        let config = build_runtime_config();
        if !Path::new(&config.binary).is_file() {
            crate::common::converter::skipped(&format!("{} is not installed", config.binary));
            return;
        }
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-upscale-dev").unwrap();
        let source = dir.path().join("source.png");
        image::RgbImage::from_fn(8, 6, |x, y| image::Rgb([(x * 30) as u8, (y * 40) as u8, 90])).save(&source).unwrap();
        let input = dir.path().join("input.png");
        assert!(prepare_upscale_input(&source, "source.png", &input).is_ok());
        for path in [&source, &input] {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let output = dir.path().join("output.png");
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        with_test_view(Hidden::default(), scratch_places(), || {
            let workspace = model_workspace(&input).unwrap();
            let jobs = Arc::new(Mutex::new(HashMap::new()));
            runtime
                .block_on(ImageUpscaleManager::run_realesrgan_attempt(
                    &jobs,
                    "test",
                    &workspace,
                    output.clone(),
                    "realesr-animevideov3",
                    2,
                    0,
                    DeviceMode::Auto,
                    &config,
                ))
                .unwrap();
        });
        let upscaled = image::open(&output).unwrap();
        assert_eq!((upscaled.width(), upscaled.height()), (16, 12));
    }

    /// PA-102: the blocking halves around the model keep what they did in
    /// the job — the model gets RGB, and the output gets the source's alpha
    /// back at its own size.
    #[test]
    fn transparency_survives_the_round_trip_through_the_model() {
        let dir = std::env::temp_dir().join(format!("rag-upscale-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("source.png");
        let mut image = image::RgbaImage::new(4, 4);
        for (x, _, pixel) in image.enumerate_pixels_mut() {
            *pixel = image::Rgba([200, 10, 10, if x < 2 { 0 } else { 255 }]);
        }
        image.save(&source).unwrap();

        let input = dir.join("input.png");
        let alpha = match prepare_upscale_input(&source, "source.png", &input) {
            Ok(alpha) => alpha,
            Err(PrepareError::Decode(e) | PrepareError::Write(e)) => panic!("{e}"),
        };
        assert!(alpha.is_some());
        assert!(!image::open(&input).unwrap().color().has_alpha(), "the model reads RGB");

        // Stand in for the model: a 2x RGB output.
        let output = dir.join("output.png");
        image::imageops::resize(&image::open(&input).unwrap().to_rgb8(), 8, 8, FilterType::Nearest)
            .save(&output)
            .unwrap();
        finish_upscale_output(&output, alpha).unwrap();
        let finished = image::open(&output).unwrap().to_rgba8();
        assert_eq!(finished.dimensions(), (8, 8));
        assert!(finished.get_pixel(0, 0)[3] < 64, "transparent side stays transparent");
        assert!(finished.get_pixel(7, 0)[3] > 192);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
