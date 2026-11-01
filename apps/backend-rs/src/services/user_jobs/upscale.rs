//! An upscale: the source as a PNG in AI-Router's store, the router's
//! `upscale` job, and the PNG it made taken to the job's output
//! (file-jobs-on-ai-router-2026-11-01.md, step C4).
//!
//! The model (realesrgan-ncnn-vulkan), its tiles and its alpha handling are
//! AI-Router's (`router/src/upscale.rs`). What stays here is what is the
//! app's: the source is decoded (the parser helper, ImageMagick for what it
//! cannot read, the EXIF orientation applied) and written as a PNG, so
//! the router is given the same kinds of picture whatever the source's
//! format (HEIC and AVIF, which it does not read, among them).
//!
//! Below the job is the start-up benchmark's own run of the model
//! (`benchmark_image_upscale`), which times the machine's program and goes
//! with the benchmarks when they leave this app (ai-router-2026-11-01.md C5).

use super::router_job::{Expect, Remote};
use super::JobRun;
use crate::common::ai_service_client::OutputShape;
use crate::common::converter::{Converter, Workspace};
use crate::common::image_upscale::{image_upscale_model_spec, image_upscale_native_model_name};
use crate::common::process::GroupedChild;
use ai_router_client::jobs::{JobKind, JobRequest};
use ai_router_client::RouterClient;
use image::imageops::FilterType;
use image::{DynamicImage, GrayImage, ImageFormat};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub struct Upscale {
    /// Held until the work is over: for a file its backend opened, the path
    /// names the open descriptor (SR-93).
    pub source: Arc<crate::storage::local_read::LocalRead>,
    /// The file's own name: what its bytes are said to be.
    pub source_name: String,
    pub model_id: String,
    router: RouterClient,
    /// A chat turn waits for this job inside its turn: the router is asked in
    /// the chat's class (`router_job::class_of`).
    beside_turn: bool,
}

impl Upscale {
    pub fn new(source: Arc<crate::storage::local_read::LocalRead>, source_name: String, model_id: String, router: RouterClient) -> Self {
        Self { source, source_name, model_id, router, beside_turn: false }
    }

    /// Ask the router in the chat's class: a turn waits for this job.
    pub fn beside_turn(mut self) -> Self {
        self.beside_turn = true;
        self
    }
}

#[derive(Debug, Clone)]
struct RuntimeConfig {
    binary: String,
    model_dir: PathBuf,
    tile_sizes: Vec<u32>,
    device_policy: String,
    allow_cpu_fallback: bool,
}

impl RuntimeConfig {
    fn from_env() -> Self {
        let binary = crate::common::image_upscale::binary_path();
        let model_dir = crate::common::env::env_path("AI_IMAGE_UPSCALE_MODEL_DIR").unwrap_or_else(|| {
            Path::new(&binary).parent().map(|parent| parent.join("models")).unwrap_or_else(|| PathBuf::from("models"))
        });
        let model_dir = resolve_model_dir(&binary, model_dir);
        Self {
            tile_sizes: parse_tile_sizes(&crate::common::env::env_string("AI_IMAGE_UPSCALE_TILE_SIZES", "128,96,64")),
            device_policy: crate::common::env::env_string("AI_IMAGE_UPSCALE_DEVICE_POLICY", "auto"),
            allow_cpu_fallback: crate::common::env::env_opt_in("AI_IMAGE_UPSCALE_ALLOW_CPU_FALLBACK"),
            binary,
            model_dir,
        }
    }

    /// The devices tried, in order.
    fn devices(&self) -> Vec<DeviceMode> {
        let device = binary_device_mode(&self.device_policy);
        if self.allow_cpu_fallback && device != DeviceMode::Cpu {
            vec![DeviceMode::Auto, DeviceMode::Cpu]
        } else {
            vec![device]
        }
    }
}

fn parse_tile_sizes(raw: &str) -> Vec<u32> {
    let mut sizes = Vec::new();
    for size in raw.split(',').filter_map(|part| part.trim().parse::<u32>().ok()) {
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

fn resolve_model_dir(binary: &str, model_dir: PathBuf) -> PathBuf {
    if model_dir.join("models").is_dir() {
        return model_dir.join("models");
    }
    Path::new(binary)
        .parent()
        .map(|parent| parent.join("models"))
        .filter(|candidate| candidate.is_dir())
        .unwrap_or(model_dir)
}

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DeviceMode {
    Auto,
    Cpu,
}

fn binary_device_mode(policy: &str) -> DeviceMode {
    if policy.trim().eq_ignore_ascii_case("cpu") {
        DeviceMode::Cpu
    } else {
        DeviceMode::Auto
    }
}

/// The loader's manifest of the software Vulkan driver (lavapipe), which the
/// CPU mode pins the loader to. The Mesa package names it `lvp_icd.json`
/// (older ones `lvp_icd.<arch>.json`).
fn software_vulkan_icd() -> Option<PathBuf> {
    software_vulkan_icd_in(&["/usr/share/vulkan/icd.d", "/etc/vulkan/icd.d"])
}

fn software_vulkan_icd_in(directories: &[&str]) -> Option<PathBuf> {
    directories.iter().find_map(|directory| {
        let mut found: Vec<PathBuf> = std::fs::read_dir(directory)
            .ok()?
            .filter_map(|entry| entry.ok().map(|entry| entry.path()))
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(|name| name.starts_with("lvp_icd") && name.ends_with(".json"))
            })
            .collect();
        found.sort();
        found.into_iter().next()
    })
}

fn device_mode_label(mode: DeviceMode) -> &'static str {
    match mode {
        DeviceMode::Auto => "auto",
        DeviceMode::Cpu => "cpu",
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

fn extract_alpha_channel(rgba: &image::RgbaImage) -> GrayImage {
    let alpha: Vec<u8> = rgba.pixels().map(|pixel| pixel[3]).collect();
    GrayImage::from_raw(rgba.width(), rgba.height(), alpha).unwrap_or_else(|| GrayImage::new(rgba.width(), rgba.height()))
}

fn decode_with_image_crate(source_path: &Path) -> Option<DynamicImage> {
    // Decoded in the parser helper (the `image` crate reads a stranger's
    // bytes there); a picture past its pixel limit comes reduced.
    let image = crate::common::parse_helper::image(source_path, 0).ok()?.image;
    let orientation = crate::common::exif_orientation::read_orientation_numeric(source_path);
    Some(crate::common::exif_orientation::apply_orientation(image, orientation))
}

/// The fallback decoder, at the media-job gate and with a time limit
/// (PA-263). Called from a blocking thread. The input names its coder from
/// the file's name, so the file is read as what it says it is or not at all
/// (PA-154).
fn decode_with_imagemagick(source_path: &Path, extension: &str) -> Option<DynamicImage> {
    let source = crate::common::imagemagick::Source::File { path: source_path, extension, first_frame: false };
    let output = crate::common::imagemagick::run(
        &source,
        &["-auto-orient".to_string()],
        &crate::common::imagemagick::Sink::Stdout("png"),
        Duration::from_secs(120),
        Some(crate::common::arbiter::media::MediaJobClass::ConvertImage),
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
        .ok_or_else(|| "The source image could not be decoded".to_string())
}

/// Decode the source, set its alpha aside and write the RGB PNG the model
/// reads. Blocking — a large image is seconds of CPU and the decoder may
/// fall back to `magick` — so the work runs it with spawn_blocking (PA-102).
fn prepare_upscale_input(source_path: &Path, source_name: &str, input_path: &Path) -> Result<Option<GrayImage>, String> {
    let source_image = load_input_image(source_path, source_name)?;
    let has_alpha = source_image.color().has_alpha();
    let source_rgba = source_image.to_rgba8();
    let alpha_channel = has_alpha.then(|| extract_alpha_channel(&source_rgba));
    DynamicImage::ImageRgb8(DynamicImage::ImageRgba8(source_rgba).to_rgb8())
        .save_with_format(input_path, ImageFormat::Png)
        .map_err(|error| format!("Failed to write normalized input image: {error}"))?;
    Ok(alpha_channel)
}

/// Put the source's alpha back on the model's output (resized to it) and
/// save it over itself. Blocking, like [`prepare_upscale_input`].
fn finish_upscale_output(output_path: &Path, alpha_channel: Option<GrayImage>) -> Result<(), String> {
    let mut output_image = image::open(output_path).map_err(|error| format!("Failed to read upscale output: {error}"))?;
    if let Some(alpha) = alpha_channel {
        let alpha = image::imageops::resize(&alpha, output_image.width(), output_image.height(), FilterType::Lanczos3);
        let mut rgba = output_image.to_rgba8();
        for (pixel, alpha_pixel) in rgba.pixels_mut().zip(alpha.pixels()) {
            pixel[3] = alpha_pixel[0];
        }
        output_image = DynamicImage::ImageRgba8(rgba);
    }
    output_image
        .save_with_format(output_path, ImageFormat::Png)
        .map_err(|error| format!("Failed to save upscale output: {error}"))
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tokio::task::spawn_blocking(work).await.map_err(|error| error.to_string())
}

fn should_retry_with_smaller_tile(error: &str) -> bool {
    let lowered = error.to_ascii_lowercase();
    ["out of memory", "cannot allocate", "memory", "vk", "tile"].iter().any(|word| lowered.contains(word))
}

/// What an attempt answers when the disk under the output is at its floor:
/// the next attempt (a smaller tile, the CPU) would produce the same output
/// for the same disk, so the work ends on it (SE-59).
const DISK_FULL_OUTPUT: &str = "Not enough free disk space to write the upscaled image";

/// What an attempt answers when the job was cancelled: its model is killed
/// and waited for.
const CANCELLED: &str = "cancelled";

/// The floor for the `produced` bytes about to be copied to `output_path` on
/// the data disk, reserved until the guard is dropped (SE-59).
fn admit_output(output_path: &Path, produced: u64) -> Result<Option<crate::common::disk_floor::ServerWrite>, String> {
    let Some(dir) = output_path.parent() else {
        return Ok(None);
    };
    crate::common::disk_floor::admit_server_write(dir.to_path_buf(), produced.min(MODEL_OUTPUT_MAX_BYTES))
        .map(Some)
        .map_err(|_| DISK_FULL_OUTPUT.to_string())
}

fn parse_progress_percent(line: &str) -> Option<f32> {
    line.trim().strip_suffix('%')?.trim().parse::<f32>().ok()
}

/// How the benchmark runs the model: each attempt with a time limit or not.
struct Attempts<'a> {
    run: &'a JobRun,
    workspace: &'a Arc<Workspace>,
    output: &'a Path,
    native_model_name: &'static str,
    scale: u32,
    config: &'a RuntimeConfig,
    attempt_limit: Option<Duration>,
}

impl Attempts<'_> {
    /// The model's output at `output`: the devices in order, each with the
    /// tile sizes from the largest while an attempt fails for its memory.
    /// The device and the tile size that made it.
    async fn upscale(&self) -> Result<(DeviceMode, u32), String> {
        let mut last_error = None;
        for device in self.config.devices() {
            let mut device_failed = false;
            for (index, tile_size) in self.config.tile_sizes.iter().copied().enumerate() {
                let started = Instant::now();
                let attempt = run_realesrgan_attempt(self.run, self.workspace, self.output, self.native_model_name, self.scale, tile_size, device, self.config);
                let result = match self.attempt_limit {
                    Some(limit) => tokio::time::timeout(limit, attempt).await.unwrap_or_else(|_| {
                        Err(format!("the attempt ran longer than {}s (tile_size={tile_size}, device={})", limit.as_secs(), device_mode_label(device)))
                    }),
                    None => attempt.await,
                };
                let elapsed_ms = started.elapsed().as_millis();
                match result {
                    Ok(()) => {
                        tracing::info!(job = self.run.id(), elapsed_ms, tile_size, device = device_mode_label(device), "a realesrgan attempt made the output");
                        return Ok((device, tile_size));
                    }
                    Err(error) if error == CANCELLED || error == DISK_FULL_OUTPUT => return Err(error),
                    Err(error) => {
                        tracing::warn!(job = self.run.id(), elapsed_ms, tile_size, device = device_mode_label(device), %error, "a realesrgan attempt failed");
                        let retry_smaller = should_retry_with_smaller_tile(&error) && index + 1 < self.config.tile_sizes.len();
                        last_error = Some(error);
                        if retry_smaller {
                            self.run.stage("retrying with smaller tiles");
                            continue;
                        }
                        device_failed = true;
                        break;
                    }
                }
            }
            if !device_failed {
                break;
            }
        }
        Err(last_error.unwrap_or_else(|| "Image upscale failed".to_string()))
    }
}

super::router_job::runs_on_router!(Upscale);

impl Upscale {
    async fn on_router(&self, run: &JobRun, remote: &Remote<'_>) -> Result<(), String> {
        image_upscale_model_spec(&self.model_id).ok_or("Unsupported image upscale model")?;
        run.running("loading input");
        run.progress(2.0);
        let input = run.dir().join("input.png");
        {
            let (source, name, to) = (self.source.path().to_path_buf(), self.source_name.clone(), input.clone());
            blocking(move || write_png_for_router(&source, &name, &to)).await??;
        }
        if run.cancel().is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        run.stage("sending");
        let stored = remote.upload(&input, "input.png").await?;
        let _ = std::fs::remove_file(&input);
        run.progress(8.0);
        let mut request = JobRequest::new(JobKind::Upscale);
        request.input_file_id = Some(stored.id);
        request.params = serde_json::json!({"upscale_model": self.model_id});
        let job = remote.job(request, 8.0, 86.0).await?;
        let made = job.outputs.first().ok_or("AI-Router made no output")?;
        run.stage("receiving");
        remote.fetch(made, Expect::new(OutputShape::Png, MODEL_OUTPUT_MAX_BYTES), run.output()).await?;
        run.progress(96.0);
        Ok(())
    }
}

/// The source decoded and written to `to` as a PNG: with its alpha when it
/// has one, otherwise as RGB. Blocking, like [`prepare_upscale_input`].
fn write_png_for_router(source_path: &Path, source_name: &str, to: &Path) -> Result<(), String> {
    let image = load_input_image(source_path, source_name)?;
    let image = if image.color().has_alpha() { DynamicImage::ImageRgba8(image.to_rgba8()) } else { DynamicImage::ImageRgb8(image.to_rgb8()) };
    image.save_with_format(to, ImageFormat::Png).map_err(|error| format!("Failed to write the input image: {error}"))
}

/// One run of the model on the input in `workspace`; its output is copied
/// to `output_path` (read out of the workspace without following links). On
/// the job's cancel the model is killed and waited for.
#[allow(clippy::too_many_arguments)]
async fn run_realesrgan_attempt(
    run: &JobRun,
    workspace: &Arc<Workspace>,
    output_path: &Path,
    native_model_name: &'static str,
    scale: u32,
    tile_size: u32,
    device_mode: DeviceMode,
    config: &RuntimeConfig,
) -> Result<(), String> {
    run.stage(format!("upscaling (tile {tile_size}, {})", device_mode_label(device_mode)));
    let mut command = upscaler(&config.binary, workspace, device_mode);
    command
        .args(["-v", "-i", MODEL_INPUT, "-o", MODEL_OUTPUT, "-s", &scale.to_string()])
        .arg("-m")
        .arg(&config.model_dir)
        .args(["-n", native_model_name])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if tile_size > 0 {
        command.args(["-t", &tile_size.to_string()]);
    }
    if device_mode == DeviceMode::Cpu {
        // realesrgan-ncnn-vulkan has no CPU mode: `-g -1` is answered with
        // "invalid gpu device". The CPU is the software Vulkan device
        // (lavapipe) the loader is pinned to, which is device 0 when it is
        // the only one (46e).
        command.args(["-g", "0"]);
    }
    let start_error = |error: std::io::Error| format!("Failed to start realesrgan-ncnn-vulkan: {error}");
    let (mut command, _workspace) = command.into_command().map_err(start_error)?;
    if device_mode == DeviceMode::Cpu {
        let icd = software_vulkan_icd().ok_or("The CPU upscaling needs the software Vulkan driver (mesa-vulkan-drivers' lvp_icd.json), which is not installed")?;
        command.env("VK_ICD_FILENAMES", icd);
    }
    // Its own process group, killed when the attempt ends or is cancelled.
    let mut child = GroupedChild::spawn(tokio::process::Command::from(command)).map_err(start_error)?;
    let stdout = child.take_stdout().ok_or("Failed to capture realesrgan stdout")?;
    let stderr = child.take_stderr();
    // stderr's end only, and stdout a bounded line at a time: both were held
    // whole (security-review-2026-10-07.md SC-14).
    let stderr_reader = tokio::spawn(async move {
        match stderr {
            Some(stderr) => String::from_utf8_lossy(&crate::common::process::read_tail(stderr).await).into_owned(),
            None => String::new(),
        }
    });
    let progress = crate::common::process::for_each_line(stdout, 4096, |line| {
        if let Some(percent) = parse_progress_percent(line) {
            run.progress((20.0 + percent.min(100.0) * 0.72).min(95.0));
        }
    });
    let status = tokio::select! {
        (_, status) = async { tokio::join!(progress, child.wait()) } => {
            status.map_err(|error| format!("Failed to wait for realesrgan: {error}"))?
        }
        _ = run.cancel().cancelled() => {
            child.kill().await;
            return Err(CANCELLED.to_string());
        }
    };
    let stderr_text = stderr_reader.await.unwrap_or_default();
    if !status.success() {
        let stderr_line = stderr_text.lines().rev().find(|line| !line.trim().is_empty()).unwrap_or("").trim();
        return Err(if stderr_line.is_empty() {
            format!("realesrgan-ncnn-vulkan exited with {status}")
        } else {
            format!("realesrgan-ncnn-vulkan exited with {status}: {stderr_line}")
        });
    }
    // The model's output is outside the data directory; what is copied out
    // is the write on the data disk, and its size is known now.
    let produced = workspace.open(MODEL_OUTPUT).and_then(|file| file.metadata()).map(|meta| meta.len()).unwrap_or(0);
    let _reserved = admit_output(output_path, produced).inspect_err(|_| {
        let _ = std::fs::remove_file(output_path);
    })?;
    let copied = crate::common::converter::create_output(output_path)
        .and_then(|mut file| workspace.copy_out(MODEL_OUTPUT, &mut file, MODEL_OUTPUT_MAX_BYTES));
    if let Err(error) = copied {
        let _ = std::fs::remove_file(output_path);
        return Err(format!("realesrgan output file was not created: {error}"));
    }
    run.progress(95.0);
    Ok(())
}

#[derive(Debug, Clone)]
pub struct ImageUpscaleBenchmarkResult {
    pub duration_ms: u64,
    pub detail: Option<String>,
    pub backend: Option<String>,
    pub binary: Option<String>,
}

/// The start-up benchmark: an upscale of `source_path` outside any job, each
/// attempt at most two minutes, on whatever device is free.
pub async fn benchmark_image_upscale(source_path: &Path, model_id: &str) -> Result<ImageUpscaleBenchmarkResult, String> {
    if !source_path.exists() {
        return Err(format!("Image upscale sample not found: {}", source_path.display()));
    }
    let model_spec = image_upscale_model_spec(model_id).ok_or("Unsupported image upscale model")?;
    let native_model_name = image_upscale_native_model_name(model_id).ok_or("Unsupported image upscale model")?;
    let config = RuntimeConfig::from_env();
    let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-startup-image-upscale")
        .map_err(|error| format!("failed to create temp directory: {error}"))?;
    let source_label = source_path
        .strip_prefix(workspace_root())
        .map(|path| path.display().to_string())
        .unwrap_or_else(|_| source_path.display().to_string());
    let input_path = dir.path().join("input.png");
    let run = JobRun::detached(dir.path().join("output.png"));
    let alpha_channel = {
        let (source, input, name) = (source_path.to_path_buf(), input_path.clone(), source_label.clone());
        blocking(move || prepare_upscale_input(&source, &name, &input)).await??
    };
    let workspace = model_workspace(&input_path)?;
    let started = Instant::now();
    let (device, tile_size) = Attempts {
        run: &run,
        workspace: &workspace,
        output: run.output(),
        native_model_name,
        scale: model_spec.scale,
        config: &config,
        attempt_limit: Some(Duration::from_secs(120)),
    }
    .upscale()
    .await?;
    let output = run.output().to_path_buf();
    blocking(move || finish_upscale_output(&output, alpha_channel)).await??;
    Ok(ImageUpscaleBenchmarkResult {
        duration_ms: started.elapsed().as_millis() as u64,
        detail: Some(format!("{source_label} · model {model_id} · tile_size={tile_size}")),
        backend: Some(device_mode_label(device).to_string()),
        binary: Some(config.binary.clone()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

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
    /// (security-review-fixes-2026-10-06.md SR-43).
    #[test]
    fn the_binary_is_outside_the_data_directory() {
        let setup = crate::common::setup_script::setup_sources();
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
        use crate::common::image_upscale::DEFAULT_BINARY;
        assert_eq!(binary, DEFAULT_BINARY);
        assert_eq!(Path::new(&models), Path::new(DEFAULT_BINARY).parent().unwrap().join("models"));
        for path in [&binary, &models] {
            assert!(!path.contains("DATA_DIR") && !path.contains("/tools/"), "{path}");
        }
        if crate::common::env::env_optional_string("AI_IMAGE_UPSCALE_BINARY").is_none() {
            assert_eq!(RuntimeConfig::from_env().binary, DEFAULT_BINARY);
        }
    }

    fn a_small_picture(name: &str) -> (crate::common::scratch::ScratchPath, PathBuf) {
        use std::os::unix::fs::PermissionsExt;
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), name).unwrap();
        let source = dir.path().join("source.png");
        image::RgbImage::from_fn(8, 6, |x, y| image::Rgb([(x * 30) as u8, (y * 40) as u8, 90])).save(&source).unwrap();
        let input = dir.path().join("input.png");
        assert!(prepare_upscale_input(&source, "source.png", &input).is_ok());
        for path in [&source, &input] {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        (dir, input)
    }

    use super::super::fake_router::{Behavior, FakeRouter};
    use super::super::{JobState, Output, UserJobManager, Work, USER_JOBS_WORK_KIND};

    async fn until(what: &str, mut done: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(30);
        while !done() {
            assert!(Instant::now() < deadline, "{what}");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    const MODEL: &str = "caidas/swin2SR-lightweight-x2-64";

    /// A picture of `name` with a transparent half, in a directory of its own.
    fn a_picture_with_alpha(name: &str) -> (crate::common::scratch::ScratchPath, PathBuf) {
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-upscale-router").unwrap();
        let source = dir.path().join(name);
        image::RgbaImage::from_fn(8, 6, |x, _| image::Rgba([200, 10, 10, if x < 4 { 0 } else { 255 }])).save(&source).unwrap();
        (dir, source)
    }

    fn start(manager: &Arc<UserJobManager>, source: &Path, name: &str, router: &FakeRouter, beside_turn: bool) -> super::super::UserJob {
        let mut work = Upscale::new(Arc::new(crate::storage::local_read::LocalRead::at(source.to_path_buf())), name.to_string(), MODEL.to_string(), router.client());
        if beside_turn {
            work = work.beside_turn();
        }
        manager.start(7, Some(name.to_string()), Work::Upscale(work), Output::one("up.png".to_string(), crate::common::metadata::ROOT_INODE, false)).unwrap()
    }

    /// The picture goes to the router as a PNG that keeps its alpha, the router
    /// is asked for an `upscale` job of the model, and the PNG it made is the
    /// job's output; the router's job and its files are taken out.
    #[tokio::test]
    async fn an_upscale_is_a_png_sent_a_job_asked_and_a_png_taken_back() {
        let router = FakeRouter::start().await;
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let (_dir, source) = a_picture_with_alpha("sprite.png");
        let job = start(&manager, &source, "sprite.png", &router, false);
        until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let done = manager.get(&job.id, 7, false).unwrap();
        assert_eq!(done.state, JobState::Completed, "{:?}", done.error);
        let sent = image::load_from_memory(&router.uploads()[0]).unwrap();
        assert_eq!((sent.width(), sent.height(), sent.color().has_alpha()), (8, 6, true), "the alpha is the router's to carry through");
        let asked = router.last("jobs").unwrap();
        assert_eq!((asked.body["kind"].as_str(), asked.class.as_deref()), (Some("upscale"), Some("user_job")));
        assert_eq!(asked.body["params"], serde_json::json!({"upscale_model": MODEL}));
        let (made, name) = manager.download(&job.id, 0).unwrap();
        assert_eq!(name, "up.png");
        assert!(std::fs::read(made).unwrap().starts_with(b"\x89PNG"));
        until("the router's job and files were never taken out", || router.jobs() == 0 && router.files() == 0).await;
        let _ = std::fs::remove_dir_all(crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id));
    }

    /// A job a chat turn waits for is asked in the chat's class; the app holds
    /// no group for it, so a claim of the turn's own on the machine's group
    /// keeps it from nothing (chat-jobs-beside-turn-2026-11-01.md).
    #[tokio::test]
    async fn an_upscale_a_turn_waits_for_runs_while_the_turn_claims_the_group() {
        use crate::common::arbiter::gpu::InteractiveLease;
        let _env = crate::common::arbiter::gpu::POLICY_ENV_TEST.lock().await;
        let router = FakeRouter::start().await;
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let (_dir, source) = a_picture_with_alpha("sprite.png");
        let turn = InteractiveLease::for_turn(&crate::common::arbiter::arbiter().local_group(), "ai-chat");
        assert!(turn.claimed(), "the turn claims the machine's group");
        for (beside_turn, class) in [(true, "interactive"), (false, "user_job")] {
            let job = start(&manager, &source, "sprite.png", &router, beside_turn);
            until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
            assert_eq!(manager.get(&job.id, 7, false).unwrap().state, JobState::Completed);
            assert_eq!(router.last("jobs").unwrap().class.as_deref(), Some(class));
            let _ = std::fs::remove_dir_all(crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id));
        }
        drop(turn);
    }

    /// A cancel deletes the router's job, takes the picture out of its store and
    /// leaves no file; a refusal and a failure are told in words.
    #[tokio::test]
    async fn a_cancel_deletes_the_routers_job_and_a_refusal_is_told() {
        let router = FakeRouter::start().await;
        router.set(Behavior { polls_to_finish: 1_000, ..Behavior::default() });
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let (_dir, source) = a_picture_with_alpha("sprite.png");
        let job = start(&manager, &source, "sprite.png", &router, false);
        until("the router never got the job", || !router.calls("jobs").is_empty()).await;
        manager.cancel(&job.id);
        until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        assert_eq!(manager.get(&job.id, 7, false).unwrap().state, JobState::Cancelled);
        until("the router's job and files were never taken out", || router.jobs() == 0 && router.files() == 0).await;
        assert_eq!(router.deleted_jobs().len(), 1);
        assert!(!crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id).exists());

        router.set(Behavior { refuse_jobs: Some((400, "image_too_large")), ..Behavior::default() });
        let job = start(&manager, &source, "sprite.png", &router, false);
        until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let refused = manager.get(&job.id, 7, false).unwrap();
        assert_eq!((refused.state, refused.error.as_deref()), (JobState::Failed, Some("The image is too large")));
        until("the picture was never taken out of the router", || router.files() == 0).await;
    }

    /// The router's PNG is what it said and nothing else: a body that is not
    /// one fails the job and leaves no output.
    #[tokio::test]
    async fn an_output_that_is_not_a_png_fails_the_job() {
        let router = FakeRouter::start().await;
        router.set(Behavior { outputs: Some(vec![("x.png".to_string(), "image/png".to_string(), b"not a png at all, only text".to_vec())]), ..Behavior::default() });
        let state = crate::api::test_support::test_state();
        let manager = Arc::new(UserJobManager::new(state.files.clone(), state.settings.clone()));
        let (_dir, source) = a_picture_with_alpha("sprite.png");
        let job = start(&manager, &source, "sprite.png", &router, false);
        until("the job never ended", || manager.get(&job.id, 7, false).unwrap().state.is_over()).await;
        let failed = manager.get(&job.id, 7, false).unwrap();
        assert_eq!(failed.state, JobState::Failed);
        assert!(failed.error.unwrap_or_default().contains("not what it says"));
        assert!(!crate::common::scratch::work_dir(USER_JOBS_WORK_KIND).join(&job.id).exists());
    }

    /// The model runs through the converter launcher, as the converter user,
    /// and reaches its device: a 2x upscale of a small picture kept where
    /// only root may enter, written back to where the job wants it
    /// (security-review-2026-10-06.md SR-44). Needs the binary.
    #[tokio::test]
    async fn the_model_runs_through_the_launcher() {
        let config = RuntimeConfig::from_env();
        if !Path::new(&config.binary).is_file() {
            crate::common::converter::skipped(&format!("{} is not installed", config.binary));
            return;
        }
        let (dir, input) = a_small_picture("rag-upscale-launcher");
        let workspace = model_workspace(&input).unwrap();
        let output = dir.path().join("output.png");
        let run = JobRun::detached(output.clone());
        run_realesrgan_attempt(&run, &workspace, &output, "realesr-animevideov3", 2, 0, binary_device_mode(&config.device_policy), &config)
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
    /// and the groups it had before.
    #[test]
    fn the_model_runs_in_the_mounts_it_is_given() {
        use crate::common::converter_sandbox::{scratch_places, with_test_view, Hidden};
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 {
            crate::common::converter::skipped("not root, so there is no mount namespace");
            return;
        }
        let config = RuntimeConfig::from_env();
        if !Path::new(&config.binary).is_file() {
            crate::common::converter::skipped(&format!("{} is not installed", config.binary));
            return;
        }
        let (dir, input) = a_small_picture("rag-upscale-dev");
        let output = dir.path().join("output.png");
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        with_test_view(Hidden::default(), scratch_places(), || {
            let workspace = model_workspace(&input).unwrap();
            let run = JobRun::detached(output.clone());
            runtime
                .block_on(run_realesrgan_attempt(&run, &workspace, &output, "realesr-animevideov3", 2, 0, DeviceMode::Auto, &config))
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
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-upscale-alpha").unwrap();
        let source = dir.path().join("source.png");
        let mut image = image::RgbaImage::new(4, 4);
        for (x, _, pixel) in image.enumerate_pixels_mut() {
            *pixel = image::Rgba([200, 10, 10, if x < 2 { 0 } else { 255 }]);
        }
        image.save(&source).unwrap();
        let input = dir.path().join("input.png");
        let alpha = prepare_upscale_input(&source, "source.png", &input).unwrap();
        assert!(alpha.is_some());
        assert!(!image::open(&input).unwrap().color().has_alpha(), "the model reads RGB");
        // Stand in for the model: a 2x RGB output.
        let output = dir.path().join("output.png");
        image::imageops::resize(&image::open(&input).unwrap().to_rgb8(), 8, 8, FilterType::Nearest).save(&output).unwrap();
        finish_upscale_output(&output, alpha).unwrap();
        let finished = image::open(&output).unwrap().to_rgba8();
        assert_eq!(finished.dimensions(), (8, 8));
        assert!(finished.get_pixel(0, 0)[3] < 64, "transparent side stays transparent");
        assert!(finished.get_pixel(7, 0)[3] > 192);
    }

    /// 46e: the CPU mode is not `-g -1` (which the binary refuses), and it
    /// pins the loader to the software driver. Where Mesa's lavapipe is
    /// installed, the model really runs on it, asking for no GPU.
    #[test]
    fn the_cpu_mode_runs_the_model_on_the_software_device() {
        let source = include_str!("upscale.rs");
        let attempt = &source[source.find("async fn run_realesrgan_attempt(").unwrap()..];
        let attempt = &attempt[..attempt.find("let stdout = child.take_stdout()").unwrap()];
        assert!(!attempt.contains("\"-1\""), "the binary answers -g -1 with `invalid gpu device`");
        assert!(attempt.contains("VK_ICD_FILENAMES"));
        let dir = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-lvp-icd").unwrap();
        assert_eq!(software_vulkan_icd_in(&[dir.path().to_str().unwrap()]), None);
        std::fs::write(dir.path().join("intel_icd.json"), "{}").unwrap();
        std::fs::write(dir.path().join("lvp_icd.json"), "{}").unwrap();
        assert_eq!(software_vulkan_icd_in(&[dir.path().to_str().unwrap()]), Some(dir.path().join("lvp_icd.json")));
        let config = RuntimeConfig::from_env();
        if !Path::new(&config.binary).is_file() || software_vulkan_icd().is_none() {
            crate::common::converter::skipped("the upscaler or the software Vulkan driver is not installed");
            return;
        }
        let (dir, input) = a_small_picture("rag-upscale-cpu");
        let workspace = model_workspace(&input).unwrap();
        let output = dir.path().join("output.png");
        let run = JobRun::detached(output.clone());
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime
            .block_on(run_realesrgan_attempt(&run, &workspace, &output, "realesr-animevideov3", 2, 0, DeviceMode::Cpu, &config))
            .unwrap();
        let upscaled = image::open(&output).unwrap();
        assert_eq!((upscaled.width(), upscaled.height()), (16, 12));
    }

    #[test]
    fn tile_sizes_are_read_largest_first() {
        assert_eq!(parse_tile_sizes("64, 128,0,x,128"), [128, 64]);
        assert_eq!(parse_tile_sizes(""), [128, 96, 64]);
    }
}
