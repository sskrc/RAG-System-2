//! One-time runtime probe for ffmpeg hardware acceleration.
//!
//! A GPU in the setup's inventory (common::gpu_inventory) does not guarantee
//! a working driver stack inside the container, so availability is
//! established by actually running ffmpeg once per process on the inventory's
//! GPUs and caching the result. CUDA (NVDEC/NVENC) is preferred over VAAPI,
//! which is tried on each AMD and Intel GPU's render node.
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
    /// On this render node.
    Vaapi(&'static str),
}

impl FfmpegHwAccel {
    pub fn name(&self) -> &'static str {
        match self {
            FfmpegHwAccel::Cuda => "cuda",
            FfmpegHwAccel::Vaapi(_) => "vaapi",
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
    device_probe(init_args).is_ok()
}

/// One device probe: what it said when it did not work (ffmpeg's last words,
/// or why it did not run).
fn device_probe(init_args: &[&str]) -> Result<(), String> {
    let mut command = crate::common::ffmpeg::ffmpeg();
    // The one thing here that has to reach the GPU (security-review-2026-10-12.md SE-40).
    command.with_gpu();
    command
        .args(["-hide_banner", "-v", "error"])
        .args(init_args)
        .args(crate::common::ffmpeg::generated_input_args("color=black:s=64x64:d=0.05"))
        .args(["-frames:v", "1", "-f", "null", "-"]);
    let output = command.run_blocking(DEVICE_PROBE_LIMIT).map_err(|error| error.to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!("{}: {}", output.status, String::from_utf8_lossy(&output.stderr).trim()))
    }
}

/// The working ffmpeg hardware accelerator for this process, if any.
///
/// Override with `RAG_FFMPEG_HWACCEL=cuda|vaapi|none` (unset/`auto` probes;
/// `vaapi` takes the inventory's first AMD or Intel render node, or the first
/// render node there is).
pub fn ffmpeg_hwaccel() -> Option<FfmpegHwAccel> {
    *PROBE.get_or_init(|| {
        let requested = crate::common::env::env_string("RAG_FFMPEG_HWACCEL", "");
        let gpus = crate::common::gpu_inventory::get();
        let detected = match requested.trim().to_ascii_lowercase().as_str() {
            "none" | "off" | "false" => None,
            "cuda" => Some(FfmpegHwAccel::Cuda),
            "vaapi" => Some(FfmpegHwAccel::Vaapi(gpus.vaapi_render_nodes().next().unwrap_or("/dev/dri/renderD128"))),
            _ => {
                if gpus.has_nvidia() && device_works(&["-init_hw_device", "cuda=probe"]) {
                    Some(FfmpegHwAccel::Cuda)
                } else {
                    gpus.vaapi_render_nodes()
                        .find(|node| device_works(&["-init_hw_device", &format!("vaapi=probe:{node}")]))
                        .map(FfmpegHwAccel::Vaapi)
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

#[cfg(test)]
mod tests {
    use super::*;

    /// SE-40: the probe is a converter that asks for the GPU: in a mount
    /// namespace of its own, where a converter without it has a `/dev` with no
    /// GPU in it, it finds what ffmpeg finds as root (and a converter that
    /// does not ask is shown not to).
    #[test]
    fn the_probe_reaches_the_gpu_a_converter_without_one_does_not() {
        use crate::common::converter_sandbox::{scratch_places, with_test_view, Hidden};
        // SAFETY: no arguments.
        if unsafe { libc::geteuid() } != 0 || !crate::common::converter::installed("ffmpeg") {
            crate::common::converter::skipped("not root, or no ffmpeg");
            return;
        }
        let args = ["-init_hw_device", "cuda=probe"];
        let direct = std::process::Command::new("ffmpeg")
            .args(["-hide_banner", "-v", "error"])
            .args(args)
            .args(crate::common::ffmpeg::generated_input_args("color=black:s=64x64:d=0.05"))
            .args(["-frames:v", "1", "-f", "null", "-"])
            .output()
            .is_ok_and(|output| output.status.success());
        if !direct {
            crate::common::converter::skipped("ffmpeg has no CUDA here, even as root");
            return;
        }
        let (probe, without) = with_test_view(Hidden::default(), scratch_places(), || {
            let mut plain = crate::common::ffmpeg::ffmpeg();
            plain
                .args(["-hide_banner", "-v", "error"])
                .args(args)
                .args(crate::common::ffmpeg::generated_input_args("color=black:s=64x64:d=0.05"))
                .args(["-frames:v", "1", "-f", "null", "-"]);
            (device_probe(&args), plain.run_blocking(DEVICE_PROBE_LIMIT).is_ok_and(|output| output.status.success()))
        });
        assert!(probe.is_ok(), "the probe does not reach the GPU: {}", probe.unwrap_err());
        assert!(!without, "a converter that does not ask for the GPU reached it");
    }
}
