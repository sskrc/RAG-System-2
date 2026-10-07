//! One-time runtime probe for ffmpeg hardware acceleration.
//!
//! The presence of a device node (`/dev/dri/renderD128`) or a GPU does not
//! guarantee a working driver stack inside the container, so availability is
//! established by actually running ffmpeg once per process and caching the
//! result. CUDA (NVDEC/NVENC) is preferred over VAAPI.
//!
//! Only use hardware acceleration for long-running full decodes/transcodes
//! (media conversion). For single-frame extraction (thumbnails, indexing
//! frame sampling) the per-process GPU context setup dominates and software
//! decode is measurably faster (0.25s vs 0.87s for a 1080p frame, 1.3s vs
//! 3.5s for 4K HEVC).

use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FfmpegHwAccel {
    Cuda,
    Vaapi,
}

impl FfmpegHwAccel {
    pub fn name(&self) -> &'static str {
        match self {
            FfmpegHwAccel::Cuda => "cuda",
            FfmpegHwAccel::Vaapi => "vaapi",
        }
    }
}

static PROBE: OnceLock<Option<FfmpegHwAccel>> = OnceLock::new();

/// One device probe: a few frames of black. A driver that hangs here is
/// killed and counts as not working.
const DEVICE_PROBE_LIMIT: std::time::Duration = std::time::Duration::from_secs(30);

/// Through the converter launcher, like the conversions it decides for: the
/// probe answers whether the converter user reaches the device, which is
/// what the conversion needs (security-review-2026-10-06.md SR-44).
fn device_works(init_args: &[&str]) -> bool {
    let mut command = crate::common::ffmpeg::ffmpeg();
    command
        .args(["-hide_banner", "-v", "error"])
        .args(init_args)
        .args(crate::common::ffmpeg::generated_input_args("color=black:s=64x64:d=0.05"))
        .args(["-frames:v", "1", "-f", "null", "-"]);
    command.run_blocking(DEVICE_PROBE_LIMIT).is_ok_and(|output| output.status.success())
}

/// The working ffmpeg hardware accelerator for this process, if any.
///
/// Override with `RAG_FFMPEG_HWACCEL=cuda|vaapi|none` (unset/`auto` probes).
pub fn ffmpeg_hwaccel() -> Option<FfmpegHwAccel> {
    *PROBE.get_or_init(|| {
        let requested = crate::common::env::env_string("RAG_FFMPEG_HWACCEL", "");
        let detected = match requested.trim().to_ascii_lowercase().as_str() {
            "none" | "off" | "false" => None,
            "cuda" => Some(FfmpegHwAccel::Cuda),
            "vaapi" => Some(FfmpegHwAccel::Vaapi),
            _ => {
                if device_works(&["-init_hw_device", "cuda=probe"]) {
                    Some(FfmpegHwAccel::Cuda)
                } else if std::path::Path::new("/dev/dri/renderD128").exists()
                    && device_works(&["-init_hw_device", "vaapi=probe:/dev/dri/renderD128"])
                {
                    Some(FfmpegHwAccel::Vaapi)
                } else {
                    None
                }
            }
        };
        match detected {
            Some(accel) => tracing::info!("ffmpeg hardware acceleration: {}", accel.name()),
            None => tracing::info!("ffmpeg hardware acceleration: unavailable, using software"),
        }
        detected
    })
}
