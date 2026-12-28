//! A photo's derivatives: the preview (a smaller image, a browser-playable
//! video), the HEIC photo as a full-resolution PNG, and a face's thumbnail,
//! with their files on disk. The workers make them (photo_preview_worker,
//! photo_index_worker); the API only serves what is there
//! (media-job-queue-2026-09-16.md).

use crate::common::arbiter::media::{self, MediaJobClass};
use crate::stores::settings_store::SettingsStore;
use crate::stores::photo_store::{PhotoAsset, PhotoAssetFace};

/// The cached preview for an asset, or `None` when the pipeline has not
/// written one yet. Never generates.
pub fn cached_photo_preview_path(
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

pub fn photo_preview_extension(media_type: &str) -> Option<&'static str> {
    match media_type {
        "image" => Some("webp"),
        "video" => Some("webm"),
        _ => None,
    }
}

pub fn photo_preview_content_type(media_type: &str) -> Option<&'static str> {
    match media_type {
        "image" => Some("image/webp"),
        "video" => Some("video/webm"),
        _ => None,
    }
}

/// HEIF (`.heic`, `.heif`, `.hif`): its thumbnails and previews are of the
/// primary image, and say so by a marker.
pub fn is_heic_extension(extension: &str) -> bool {
    crate::common::media_types::is_heif_extension(extension)
}

pub fn is_heic_asset(asset: &PhotoAsset) -> bool {
    asset.media_type == "image" && is_heic_extension(&asset.extension)
}

/// A photo the browser cannot draw, of which a full-resolution PNG is made
/// when `photo_heic_high_quality_enabled` is on: HEIF, JPEG XR, JPEG XL,
/// OpenEXR, DDS (the format table's `full_png`;
/// browser-unreadable-images-2026-12-01.md). Not [`is_heic_asset`], which
/// also decides the primary-image marker.
pub fn has_full_png(asset: &PhotoAsset) -> bool {
    asset.media_type == "image" && crate::common::media_types::has_full_png(&asset.extension)
}

/// Before a derivative is written into `parent`: its directory in the pool.
pub fn prepare_derivative_dir(parent: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(parent)
}

/// What a derivative is assumed to take while it is made, held against the
/// free-space floor (`common::disk_floor`): the full-resolution PNG of a HEIC
/// photo, a photo preview, a video preview. Derivatives are made after an
/// upload, and an upload that stopped at the floor used to leave the room to
/// them (security-review-fixes-2026-10-12.md 42a).
const HEIC_PNG_ROOM: u64 = 256 * 1024 * 1024;
const IMAGE_PREVIEW_ROOM: u64 = 64 * 1024 * 1024;
const VIDEO_PREVIEW_ROOM: u64 = 512 * 1024 * 1024;

/// Room for a derivative of `bytes` under `dir`, reserved until the guard is
/// dropped; a refusal is an error of the derivative, which is made again
/// when there is room.
pub fn derivative_room(dir: &std::path::Path, bytes: u64) -> Result<crate::common::disk_floor::ServerWrite, String> {
    crate::common::disk_floor::admit_server_write(dir.to_path_buf(), bytes)
        .map_err(|_| "not enough free space to make a derivative".to_string())
}

/// A derivative file written whole: created anew (an old one removed, a
/// link not followed), mode 0600 (SC-21).
pub fn write_derivative(path: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    crate::common::converter::create_output(path)
        .and_then(|mut file| file.write_all(bytes))
        .map_err(|error| error.to_string())
}

/// `path` opened to be served: a regular file of this process's own, not
/// reached through a link (SC-21).
pub fn open_derivative(path: &std::path::Path) -> std::io::Result<std::fs::File> {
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

pub fn current_photo_heic_high_quality_paths(
    storage: &crate::storage::Storage,
    uuid: &str,
) -> Vec<std::path::PathBuf> {
    storage.get_photo_heic_high_quality_paths(uuid)
}

pub fn current_photo_preview_paths(
    storage: &crate::storage::Storage,
    uuid: &str,
    extension: &str,
) -> Vec<std::path::PathBuf> {
    storage.get_photo_preview_paths(uuid, extension)
}

/// Whether the cached derivative at `path` was made after the content it was
/// made from (`original_modified`: the mtime of the file `FileOps::read`
/// handed out). That file's own mtime, not the inode's: every write of the
/// content makes it new, a rewrite that keeps the file's date included
/// (`Mtime::Keep`), and nobody sets it by hand. The rows made from the
/// content compare the content version instead (`ContentFingerprint`).
pub fn cached_preview_is_current(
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
pub struct PhotoPreviewSettings {
    max_edge: u32,
    webp_quality: u8,
    video_crf: u8,
}

#[cfg(test)]
impl PhotoPreviewSettings {
    pub(crate) fn of(max_edge: u32, webp_quality: u8, video_crf: u8) -> Self {
        Self { max_edge, webp_quality, video_crf }
    }
}

pub fn load_photo_preview_settings(settings_store: &SettingsStore) -> PhotoPreviewSettings {
    let settings = settings_store.current();
    PhotoPreviewSettings {
        max_edge: settings.photo_preview_max_edge,
        webp_quality: settings.photo_preview_webp_quality,
        video_crf: settings.photo_preview_video_crf,
    }
}

pub const VIDEO_PREVIEW_TARGET_FPS: f64 = 30.0;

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
/// than holding the slot (security-review-fixes-2026-10-06.md SR-71).
const VIDEO_PREVIEW_LIMIT: std::time::Duration = std::time::Duration::from_secs(60 * 60);

/// What a preview needs to know of a video before it is made.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct VideoShape {
    pub fps: Option<f64>,
    /// The size as stored, before any rotation.
    pub width: i64,
    pub height: i64,
    /// The picture is stored turned, and the player (or ffmpeg) turns it.
    pub turned: bool,
}

/// `shape`'s fields out of ffprobe's `key=value` lines.
fn parse_video_shape(listing: &str) -> VideoShape {
    let mut shape = VideoShape::default();
    for (key, value) in listing.lines().filter_map(|line| line.trim().split_once('=')) {
        match key {
            "width" => shape.width = value.parse().unwrap_or(0),
            "height" => shape.height = value.parse().unwrap_or(0),
            "avg_frame_rate" | "r_frame_rate" if shape.fps.is_none() => shape.fps = parse_ffprobe_frame_rate(value),
            "rotation" => shape.turned |= value.parse::<f64>().map_or(true, |degrees| degrees.rem_euclid(360.0) != 0.0),
            _ => {}
        }
    }
    shape
}

fn probe_video_shape(source: &std::path::Path) -> VideoShape {
    let mut command = crate::common::ffmpeg::ffprobe(source);
    command.args([
        "-hide_banner",
        "-loglevel",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,avg_frame_rate,r_frame_rate:stream_side_data=rotation",
        "-of",
        "default=noprint_wrappers=1",
    ]);
    match command.run_blocking(VIDEO_PROBE_LIMIT) {
        Ok(output) if output.status.success() => parse_video_shape(&String::from_utf8_lossy(&output.stdout)),
        _ => VideoShape::default(),
    }
}

pub fn video_preview_fps_filter(source_fps: Option<f64>) -> Option<String> {
    match source_fps {
        Some(fps) if fps > VIDEO_PREVIEW_TARGET_FPS => {
            Some(format!("fps={VIDEO_PREVIEW_TARGET_FPS}"))
        }
        _ => None,
    }
}

pub fn video_preview_scale_filter(width: Option<i64>, height: Option<i64>) -> String {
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

/// Whether the GPU reads and shrinks `shape` for its preview: larger than
/// 1080p, where reading it is most of the work (a 4K preview took 60% of the
/// time; a 1080p one gained nothing). One stored turned is left to the
/// software, which turns it: ffmpeg does not turn a picture that stays on the
/// GPU, and the preview came out on its side (video-preview-gpu-2026-12-27.md).
fn gpu_reads(shape: VideoShape) -> bool {
    !shape.turned && shape.width > 0 && shape.height > 0 && shape.width * shape.height > 1920 * 1080
}

/// The shrinking of [`video_preview_scale_filter`] for a picture larger than
/// 1080p, on the GPU, and the small picture back in memory.
const GPU_SCALE_FILTER: &str =
    "scale_cuda=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2:format=nv12,hwdownload,format=nv12";

/// One try at a video's preview.
#[derive(Clone, Copy)]
struct PreviewAttempt {
    encoder: VideoPreviewEncoder,
    /// The GPU reads and shrinks the video.
    gpu_reads: bool,
}

/// The tries, the fastest first: each needs what the machine may not have (or
/// a codec or a free memory the GPU does not), and the last needs nothing.
fn preview_attempts(encodes_av1: bool, gpu_reads: bool) -> Vec<PreviewAttempt> {
    let mut attempts = Vec::new();
    for encoder in [VideoPreviewEncoder::Av1Nvenc, VideoPreviewEncoder::LibvpxVp9] {
        if encoder.uses_gpu() && !encodes_av1 {
            continue;
        }
        if gpu_reads {
            attempts.push(PreviewAttempt { encoder, gpu_reads: true });
        }
        attempts.push(PreviewAttempt { encoder, gpu_reads: false });
    }
    attempts
}

#[derive(Clone, Copy)]
pub enum VideoPreviewEncoder {
    Av1Nvenc,
    LibvpxVp9,
}

impl VideoPreviewEncoder {
    /// Whether this encoder opens the GPU's nodes (NVENC does; libvpx is
    /// software), which a converter has only when it asks for them.
    pub fn uses_gpu(self) -> bool {
        matches!(self, VideoPreviewEncoder::Av1Nvenc)
    }
}

/// The ffmpeg of `attempt`: with the GPU's nodes only for one that needs them, since a converter's `/dev` is
/// otherwise a private one and av1_nvenc would fail in it and leave every
/// preview to the software encoder (security-review-2026-10-12.md SE-40).
fn video_preview_ffmpeg(attempt: PreviewAttempt) -> crate::common::converter::Converter {
    let mut command = crate::common::ffmpeg::ffmpeg();
    if attempt.encoder.uses_gpu() || attempt.gpu_reads {
        command.with_gpu();
    }
    command
}

/// The setting is a CRF on libvpx-vp9's 0..=63 scale. av1_nvenc's constant
/// QP runs 0..=255 over the same range of quality, so it gets four times the
/// number: the one knob then means the same on either encoder, where it used
/// to be the smallest VP9 preview and a mid-quality AV1 one at once.
pub fn video_preview_encoder_quality(encoder: VideoPreviewEncoder, crf: u8) -> u8 {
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
            | "raf"
            | "rw2"
            | "orf"
            | "pef"
            | "srw"
            | "rwl"
            | "3fr"
            | "fff"
            | "iiq"
            | "mrw"
            | "erf"
            | "kdc"
            | "dcr"
            | "mef"
            | "mos"
            | "nrw"
            | "sr2"
            | "srf"
    )
}

/// The longest edge an SVG is drawn at when the preview size is unlimited:
/// a vector has no size of its own to keep.
const SVG_UNLIMITED_PREVIEW_EDGE: u32 = 2048;

/// ImageMagick's arguments for a WebP preview of a `source_extension` file,
/// between the input and the output (`imagemagick::run` adds both), or
/// `None` when no coder reads that extension. The input names its coder, so
/// the file is read as what its name says or not at all (PA-154).
pub fn build_legacy_image_preview_args(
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
pub fn build_video_preview_args(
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

pub async fn remove_cached_photo_previews(storage: &crate::storage::Storage, uuid: &str) {
    for path in storage.paths_everywhere(crate::storage::PoolArea::PhotoPreview, uuid) {
        let marker = crate::common::thumbnail::heic_primary_cache_marker_path(&path);
        let _ = tokio::fs::remove_file(path).await;
        let _ = tokio::fs::remove_file(marker).await;
    }
    remove_cached_photo_heic_high_quality(storage, uuid).await;
}

pub async fn remove_cached_photo_heic_high_quality(
    storage: &crate::storage::Storage,
    uuid: &str,
) {
    for path in storage.paths_everywhere(crate::storage::PoolArea::HeicHq, uuid) {
        let _ = tokio::fs::remove_file(path).await;
    }
}

/// Delete `.tmp` files left behind by generations that never finished. A
/// backend restart takes its ffmpeg children down with it, and each one leaves
/// a partial temp file that nothing would ever rename or clean up.
pub async fn sweep_stale_derivative_temp_files(storage: &crate::storage::Storage) {
    use crate::storage::PoolArea;
    let mut dirs = storage.area_dirs(PoolArea::PhotoPreview);
    dirs.extend(storage.area_dirs(PoolArea::HeicHq));
    // The thumbnail worker writes beside the old thumbnail and renames over
    // it (PA-144); a restart between the two leaves the temp file.
    dirs.extend(storage.area_dirs(PoolArea::Thumbnail));
    // So does the storyboard worker.
    dirs.extend(storage.area_dirs(PoolArea::Storyboard));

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

/// The derivatives being made now, and how many times the preview cache was
/// dropped as a whole. One is in the shared handles.
#[derive(Default)]
pub struct DerivativeRuns {
    /// Per-output-path locks, so two triggers for the same derivative
    /// collapse into one run instead of two ffmpeg processes racing to
    /// rename over the same file. The loser waits, then finds the winner's
    /// output in the cache.
    locks: crate::common::keyed_locks::KeyedLocks<std::path::PathBuf>,
    /// Bumped every time the preview cache is dropped as a whole. A
    /// generation that runs across a drop loses its output directory under
    /// ffmpeg; the worker compares this before and after to tell that apart
    /// from a real failure (see `photo_preview_worker::generate_for_asset`).
    generation: std::sync::atomic::AtomicU64,
    /// When the full PNG of a photo ([`has_full_png`]) last could not be made,
    /// by uuid. Its preview may be fine, so the photo's row says `ready`; the
    /// reconcile pass asks here before it queues the photo again
    /// (browser-unreadable-images-remaining-2026-12-01.md). Not kept over a
    /// restart: one more try then is what a restart is for.
    full_png_failures: std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
}

impl DerivativeRuns {
    /// Records whether the full PNG of `uuid` could be made.
    pub fn full_png_tried(&self, uuid: &str, made: bool) {
        let mut failures = self.full_png_failures.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if made {
            failures.remove(uuid);
        } else {
            failures.insert(uuid.to_string(), std::time::Instant::now());
        }
    }

    /// Whether the full PNG of `uuid` failed less than `cooldown` ago.
    pub fn full_png_failed_within(&self, uuid: &str, cooldown: std::time::Duration) -> bool {
        let mut failures = self.full_png_failures.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        match failures.get(uuid) {
            Some(at) if at.elapsed() < cooldown => true,
            Some(_) => {
                failures.remove(uuid);
                false
            }
            None => false,
        }
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(std::sync::atomic::Ordering::Acquire)
    }

    pub async fn clear_photo_preview_cache(&self, storage: &crate::storage::Storage) {
        self.generation.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
        for dir in storage.area_dirs(crate::storage::PoolArea::PhotoPreview) {
            let _ = tokio::fs::remove_dir_all(dir).await;
        }
    }
}

pub async fn clear_photo_heic_high_quality_cache(storage: &crate::storage::Storage) {
    for dir in storage.area_dirs(crate::storage::PoolArea::HeicHq) {
        let _ = tokio::fs::remove_dir_all(dir).await;
    }
}

/// The cached high-quality PNG ([`has_full_png`]) that is still current for
/// `asset`, if one exists — stat only, like [`fresh_cached_photo_preview`].
pub fn fresh_cached_photo_heic_high_quality(
    storage: &crate::storage::Storage,
    files: &crate::fsops::FileOps,
    asset: &PhotoAsset,
) -> Option<std::path::PathBuf> {
    if !has_full_png(asset) {
        return None;
    }
    let readable = files.read_uuid(&asset.file_uuid).ok()?;
    let original_modified = std::fs::metadata(readable.path())
        .and_then(|meta| meta.modified())
        .ok();
    current_photo_heic_high_quality_paths(storage, &asset.file_uuid)
        .into_iter()
        .find(|path| cached_preview_is_current(path, original_modified))
}

/// The full-resolution PNG of a photo the browser cannot draw
/// ([`has_full_png`]): HEIC's high-quality PNG, made the same way for the
/// others (browser-unreadable-images-2026-12-01.md). `class` is the
/// media-job class the conversion queues under: `Preview` from the upload
/// pipeline, `Index` from the reconcile pass.
pub async fn ensure_cached_photo_heic_high_quality(
    runs: &DerivativeRuns,
    storage: &crate::storage::Storage,
    files: &crate::fsops::FileOps,
    asset: &PhotoAsset,
    class: MediaJobClass,
) -> Result<Option<std::path::PathBuf>, String> {
    if !has_full_png(asset) {
        return Err("High-quality PNG is only available for images the browser cannot draw".to_string());
    }
    let extension = asset.extension.trim_start_matches('.').to_ascii_lowercase();

    let Ok(readable) = files.read_uuid(&asset.file_uuid) else {
        return Ok(None);
    };
    let read_path = readable.path().to_path_buf();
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
        .ok_or_else(|| "No high-quality PNG cache path available".to_string())?;
    let _guard = runs.locks.lock(primary.clone()).await;
    // Another run may have finished while we waited for the lock.
    if let Some(current) = output_paths
        .iter()
        .find(|path| cached_preview_is_current(path, original_modified))
    {
        return Ok(Some(current.clone()));
    }
    let _permit = media::acquire(class).await;
    let task_read_path = read_path;
    let task_output_path = primary.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let parent = task_output_path
            .parent()
            .ok_or_else(|| "High-quality PNG output path has no parent".to_string())?;
        prepare_derivative_dir(parent).map_err(|error| error.to_string())?;
        let _room = derivative_room(parent, HEIC_PNG_ROOM)?;
        let filename = task_output_path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("high-quality.png");
        let temp_path = parent.join(format!(".{}.{}.tmp.png", filename, uuid::Uuid::new_v4()));

        let result = write_full_png(&task_read_path, &extension, &temp_path).and_then(|()| {
            std::fs::rename(&temp_path, &task_output_path)
                .map_err(|error| format!("High-quality PNG could not be saved: {error}"))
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
                "high-quality PNG: failed to mirror it"
            );
        }
    }

    Ok(Some(primary))
}

/// The whole picture of the photo at `read_path`, of `extension`, at full
/// resolution as a PNG written to `output_path`: by its own decoder (HEIF
/// straight from heif-thumbnailer's workspace), else by ImageMagick (OpenEXR,
/// DDS). Blocking.
pub(crate) fn write_full_png(read_path: &std::path::Path, extension: &str, output_path: &std::path::Path) -> Result<(), String> {
    use crate::common::thumbnail::OwnDecoder;
    match OwnDecoder::of(extension) {
        Some(OwnDecoder::Heif) => crate::common::thumbnail::write_heic_primary_png(read_path, output_path, None),
        Some(OwnDecoder::JpegXl) => crate::common::jpeg_xl::write_png(read_path, output_path, crate::common::thumbnail::DECODED_MAX_BYTES),
        Some(decoder) => decoder.decode_png(read_path, None).and_then(|png| write_derivative(output_path, &png)),
        None => {
            let output = crate::common::converter::create_output(output_path).map_err(|error| error.to_string())?;
            let source = crate::common::imagemagick::Source::File { path: read_path, extension, first_frame: true, kept: None };
            crate::common::imagemagick::run(
                &source,
                &["-auto-orient".to_string(), "-colorspace".to_string(), "sRGB".to_string()],
                &crate::common::imagemagick::Sink::File(&output, "png"),
                IMAGEMAGICK_PREVIEW_LIMIT,
                None,
            )
            .map(drop)
        }
    }
}

/// The cached preview that is still current for `asset`, if one exists —
/// a few `stat` calls, no config read, no writes. The preview worker asks
/// this before it marks an asset `pending`, so the 2-3 triggers every
/// photo receives per upload do not each cost two writer transactions and
/// two broadcasts (efficiency-fixes-2026-09-19.md 段 2).
pub fn fresh_cached_photo_preview(
    storage: &crate::storage::Storage,
    files: &crate::fsops::FileOps,
    asset: &PhotoAsset,
) -> Option<std::path::PathBuf> {
    let preview_extension = photo_preview_extension(&asset.media_type)?;
    let preview_paths = current_photo_preview_paths(storage, &asset.file_uuid, preview_extension);
    let readable = files.read_uuid(&asset.file_uuid).ok()?;
    let original_modified = std::fs::metadata(readable.path())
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
pub async fn ensure_cached_photo_preview(
    runs: &DerivativeRuns,
    storage: &crate::storage::Storage,
    files: &crate::fsops::FileOps,
    settings_store: &SettingsStore,
    asset: &PhotoAsset,
    class: MediaJobClass,
) -> Result<Option<std::path::PathBuf>, String> {
    let preview_extension = photo_preview_extension(&asset.media_type)
        .ok_or_else(|| format!("Unsupported photo media type: {}", asset.media_type))?;
    let preview_paths = current_photo_preview_paths(storage, &asset.file_uuid, preview_extension);

    let Ok(readable) = files.read_uuid(&asset.file_uuid) else {
        return Ok(None);
    };
    let read_path = readable.path().to_path_buf();
    let original_modified = std::fs::metadata(&read_path)
        .and_then(|meta| meta.modified())
        .ok();
    let preview_settings = load_photo_preview_settings(settings_store);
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
    let _guard = runs.locks.lock(primary.clone()).await;
    if let Some(current) = fresh_cached(&preview_paths) {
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

    Ok(Some(primary))
}

pub async fn generate_photo_preview_file(
    read_path: std::path::PathBuf,
    output_path: std::path::PathBuf,
    source_extension: String,
    media_type: String,
    source_width: Option<i64>,
    source_height: Option<i64>,
    settings: PhotoPreviewSettings,
    class: MediaJobClass,
) -> Result<(), String> {
    let _permit = media::acquire(class).await;
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let ext = source_extension
            .trim_start_matches('.')
            .to_ascii_lowercase();
        let output_parent = output_path
            .parent()
            .ok_or_else(|| "Preview output path has no parent directory".to_string())?;
        prepare_derivative_dir(output_parent).map_err(|e| e.to_string())?;
        let _room = derivative_room(
            output_parent,
            if media_type == "video" { VIDEO_PREVIEW_ROOM } else { IMAGE_PREVIEW_ROOM },
        )?;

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
            let shape = probe_video_shape(&read_path);
            let scale_filter = video_preview_scale_filter(source_width, source_height);
            let filter_chain = |scale: &str| match video_preview_fps_filter(shape.fps) {
                Some(fps_filter) => format!("{fps_filter},{scale}"),
                None => scale.to_string(),
            };
            let quality = settings.video_crf;
            // Most machines have no GPU that encodes AV1: tried first for
            // every video, it opened the video only to fail.
            let on_gpu = gpu_reads(shape)
                && matches!(crate::common::hwaccel::ffmpeg_hwaccel(), Some(crate::common::hwaccel::FfmpegHwAccel::Cuda));
            let attempts = preview_attempts(crate::common::hwaccel::encodes_av1(), on_gpu);
            let deadline = std::time::Instant::now() + VIDEO_PREVIEW_LIMIT;
            let mut last_error = None;
            for attempt in attempts {
                let left = deadline.saturating_duration_since(std::time::Instant::now());
                if left.is_zero() {
                    break;
                }
                if let Err(e) = crate::common::converter::rewind_output(&temp) {
                    last_error = Some(e.to_string());
                    break;
                }
                let mut command = video_preview_ffmpeg(attempt);
                command.args(["-hide_banner", "-loglevel", "error", "-nostdin"]);
                if attempt.gpu_reads {
                    command.args(["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]);
                }
                let filters = filter_chain(if attempt.gpu_reads { GPU_SCALE_FILTER } else { &scale_filter });
                command
                    .ffmpeg_input(&read_path)
                    .args(build_video_preview_args(attempt.encoder, &filters, quality))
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
            if let Some(decoder) = crate::common::thumbnail::OwnDecoder::of(&ext) {
                let name = decoder.name();
                decoder
                    .decode_png(&read_path, max_edge)
                    .and_then(|png| {
                        crate::common::thumbnail::decode_image(&png)
                            .map_err(|error| format!("Decoded {name} PNG is invalid: {error}"))
                    })
                    .and_then(|image| {
                        crate::common::thumbnail::encode_webp_lossy(&image, quality)
                            .ok_or_else(|| format!("Failed to encode {name} preview as WebP"))
                    })
                    .and_then(|webp| write_derivative(&temp_path, &webp))
            } else if ext == "ani" {
                // ImageMagick has no ANI reader, so the preview is the first
                // frame, as the thumbnail is (ani-preview-derivative-2026-10-24.md).
                crate::common::parse_helper::ani_frame(&read_path)
                    .map_err(|error| format!("Could not read the first frame of the ANI cursor: {error}"))
                    .and_then(|frame| {
                        crate::common::thumbnail::encode_webp_lossy(&frame.image, quality)
                            .ok_or_else(|| "Failed to encode ANI preview as WebP".to_string())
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
                        kept: max_edge,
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
pub fn run_ffmpeg(command: crate::common::converter::Converter, limit: std::time::Duration) -> Result<(), String> {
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

/// The crops of `faces`, which are all of one picture: the photo, or the
/// video's frame at `frame_ms`. The picture is decoded once for all of them
/// (it was decoded again for each face: project-review-fixes-2026-12-26.md).
/// Each crop with its face's id; a face that could not be cut is left out.
pub async fn generate_face_thumbnails_of_picture(
    read_path: std::path::PathBuf,
    extension: String,
    media_type: String,
    frame_ms: Option<i64>,
    faces: Vec<PhotoAssetFace>,
) -> Vec<(i64, Vec<u8>)> {
    let _permit = media::acquire(MediaJobClass::Preview).await;
    tokio::task::spawn_blocking(move || {
        let Some(picture) = decode_picture_of_faces(&read_path, &extension, &media_type, frame_ms) else {
            return Vec::new();
        };
        faces.iter().filter_map(|face| Some((face.id, cut_face(&picture, face)?))).collect()
    })
    .await
    .unwrap_or_default()
}

/// The full-size picture the faces are cut from. Blocks.
fn decode_picture_of_faces(
    read_path: &std::path::Path,
    extension: &str,
    media_type: &str,
    frame_ms: Option<i64>,
) -> Option<image::DynamicImage> {
    let ext = extension.trim_start_matches('.').to_ascii_lowercase();
    let is_video = media_type == "video";
    let needs_imagemagick = crate::common::media_types::ext_info(&ext).is_some_and(|row| row.magick);

    let image = if is_video {
        let seek = frame_ms
            .map(|ms| format!("{:.3}", ms.max(0) as f64 / 1000.0))
            .unwrap_or_else(|| "1".to_string());
        let mut command = crate::common::ffmpeg::ffmpeg();
        command
            .args(["-ss", seek.as_str()])
            .ffmpeg_input(read_path)
            // The pixels as they are: compressing a 4K frame to PNG, only to
            // read it back here, took most of the time.
            .args(["-vframes", "1", "-pix_fmt", "rgb24", "-f", "image2pipe", "-vcodec", "ppm", "-"]);
        let output = command.run_blocking(SINGLE_FRAME_LIMIT).ok()?;
        if !output.status.success() || output.stdout.is_empty() {
            return None;
        }
        crate::common::thumbnail::decode_image(&output.stdout).ok()?
    } else if let Some(decoder) = crate::common::thumbnail::OwnDecoder::of(&ext) {
        let png_data = decoder.decode_png(read_path, None).ok()?;
        crate::common::thumbnail::decode_image(&png_data).ok()?
    } else if ext == "svg" {
        // Not ImageMagick, which draws SVG through MVG (PA-154).
        let png_data =
            crate::common::thumbnail::render_svg_png(read_path, SVG_UNLIMITED_PREVIEW_EDGE)
                .ok()?;
        crate::common::thumbnail::decode_image(&png_data).ok()?
    } else if needs_imagemagick {
        // The input names its coder (PA-154).
        crate::common::imagemagick::coder_for_extension(&ext)?;
        let source = crate::common::imagemagick::Source::File {
            path: read_path,
            extension: &ext,
            first_frame: reads_first_frame(&ext),
            kept: None,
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
                .ffmpeg_input(read_path)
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
        // The user's picture is decoded by the parser helper; the crop is
        // cut from what it sends, which is reduced past its pixel limit.
        let decoded = crate::common::parse_helper::image(read_path, 0).ok()?.image;
        let orientation = crate::common::exif_orientation::read_orientation_numeric(read_path);
        crate::common::exif_orientation::apply_orientation(decoded, orientation)
    };

    Some(image)
}

/// The square around `face`, as its thumbnail.
fn cut_face(image: &image::DynamicImage, face: &PhotoAssetFace) -> Option<Vec<u8>> {
    use image::{imageops::FilterType, GenericImageView};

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
    let side = desired_side.max(16.0).min(max_side);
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
}

#[cfg(test)]
mod face_thumbnail_tests {
    use super::*;
    use crate::stores::photo_store::ManualStatus;

    fn face(id: i64, bbox_x: f64, bbox_w: f64) -> PhotoAssetFace {
        PhotoAssetFace {
            id,
            asset_id: 1,
            frame_ms: None,
            cluster_id: None,
            cluster_key: None,
            effective_cluster_id: None,
            effective_cluster_key: None,
            person_id: None,
            person_name: None,
            person_is_unnamed: false,
            detector_face_id: None,
            bbox_x,
            bbox_y: 0.4,
            bbox_w,
            bbox_h: 0.1,
            confidence: None,
            embedding_model: None,
            manual_cluster_id: None,
            manual_status: ManualStatus::None,
            counted: true,
            created_at: 0,
            updated_at: 0,
        }
    }

    /// Several faces cut from the one decoded picture are each their own part
    /// of it, and one that cannot be cut leaves the others.
    #[test]
    fn each_face_is_cut_from_the_same_picture() {
        let picture = image::DynamicImage::ImageRgb8(image::RgbImage::from_fn(400, 200, |x, _| {
            if x < 200 { image::Rgb([220, 0, 0]) } else { image::Rgb([0, 0, 220]) }
        }));
        let middle = |face: &PhotoAssetFace| {
            let webp = cut_face(&picture, face).expect("a crop");
            let crop = crate::common::thumbnail::decode_image(&webp).unwrap().to_rgb8();
            assert_eq!(crop.dimensions(), (192, 192));
            crop.get_pixel(96, 96).0
        };
        let (left, right) = (middle(&face(1, 0.1, 0.05)), middle(&face(2, 0.8, 0.05)));
        assert!(left[0] > 150 && left[2] < 80, "{left:?}");
        assert!(right[2] > 150 && right[0] < 80, "{right:?}");
        // A box in pixels, from before the rule: not cut.
        assert!(cut_face(&picture, &face(3, 120.0, 40.0)).is_none());
        // A picture smaller than the least crop is cut whole.
        let small = image::DynamicImage::ImageRgb8(image::RgbImage::new(12, 12));
        assert!(cut_face(&small, &face(4, 0.1, 0.5)).is_some());
    }
}

#[cfg(test)]
mod video_preview_gpu_tests {
    use super::*;

    /// SE-40: an attempt that encodes or reads on the GPU gets its nodes, and
    /// the last one, all software, does not.
    #[test]
    fn only_an_attempt_that_uses_the_gpu_has_it() {
        let has_gpu = |attempts: Vec<PreviewAttempt>| attempts.into_iter().map(|attempt| video_preview_ffmpeg(attempt).uses_gpu()).collect::<Vec<_>>();
        assert_eq!(has_gpu(preview_attempts(false, false)), [false]);
        assert_eq!(has_gpu(preview_attempts(false, true)), [true, false]);
        assert_eq!(has_gpu(preview_attempts(true, false)), [true, false]);
        assert_eq!(has_gpu(preview_attempts(true, true)), [true, true, true, false]);
    }

    /// The GPU reads what is larger than 1080p and not stored turned.
    #[test]
    fn the_gpu_reads_large_videos_that_stand_upright() {
        let probed = |listing: &str| parse_video_shape(listing);
        let four_k = probed("width=3840\nheight=2160\nr_frame_rate=60/1\navg_frame_rate=60/1\n");
        assert_eq!(four_k, VideoShape { fps: Some(60.0), width: 3840, height: 2160, turned: false });
        assert!(gpu_reads(four_k));
        assert!(gpu_reads(probed("width=3840\nheight=2160\nrotation=0\n")));
        assert!(!gpu_reads(probed("width=3840\nheight=2160\nrotation=-90\n")), "a phone held upright");
        assert!(!gpu_reads(probed("width=1920\nheight=1080\n")));
        assert!(!gpu_reads(VideoShape::default()), "a video that could not be read");
    }
}

#[cfg(test)]
mod derivative_file_tests {
    use super::*;
    use std::os::unix::fs::{symlink, MetadataExt};

    /// SC-21: a derivative is written anew without following a link, and
    /// served only as this process's own regular file.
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
    }

    /// A derivative is made only with the room the free-space floor leaves:
    /// the reservation is held while it is made and let go after.
    #[test]
    fn a_derivative_is_made_only_within_the_floor() {
        let base = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "rag-42a").unwrap();
        {
            let _floor = crate::common::disk_floor::FloorUnderForTest::set(base.path(), u64::MAX);
            assert!(derivative_room(base.path(), 1).is_err());
        }
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(base.path(), 1);
        assert!(derivative_room(base.path(), 1).is_ok());
    }
}
