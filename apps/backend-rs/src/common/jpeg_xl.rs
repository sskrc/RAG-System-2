//! JPEG XL, read by ffmpeg's libjxl: the distribution's ImageMagick has no
//! JPEG XL coder (browser-unreadable-images-2026-12-01.md). Its own module:
//! `thumbnail` runs JxrDecApp, whose input flag is also `-i`, and so builds
//! no ffmpeg command (`no_media_command_bypasses_the_input_guard`).

use std::path::Path;

/// How long ffmpeg may take on one picture.
const DECODER_LIMIT: std::time::Duration = std::time::Duration::from_secs(120);

/// A JPEG XL picture (its first frame) as PNG, within `max_edge` a side when
/// given. The file goes in as a descriptor, through the demuxer list.
pub fn decode_png(path: &Path, max_edge: Option<u32>) -> Result<Vec<u8>, String> {
    let mut command = crate::common::ffmpeg::ffmpeg();
    command
        .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
        .ffmpeg_input(path)
        .args(["-map", "0:v:0", "-frames:v", "1"]);
    if let Some(edge) = max_edge.filter(|edge| *edge > 0) {
        command.args([
            "-vf".to_string(),
            format!("scale=w='min({edge},iw)':h='min({edge},ih)':force_original_aspect_ratio=decrease"),
        ]);
    }
    command.args(["-f", "image2pipe", "-c:v", "png", "-"]);
    let output = command.run_blocking(DECODER_LIMIT).map_err(|error| format!("ffmpeg {error}"))?;
    if output.status.success() && !output.stdout.is_empty() {
        Ok(output.stdout)
    } else {
        Err(format!("ffmpeg could not read the JPEG XL: {}", String::from_utf8_lossy(&output.stderr).trim()))
    }
}
