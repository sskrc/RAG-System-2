//! JPEG XL, read by ffmpeg's libjxl: the distribution's ImageMagick has no
//! JPEG XL coder (browser-unreadable-images-2026-12-01.md). Its own module:
//! `thumbnail` runs JxrDecApp, whose input flag is also `-i`, and so builds
//! no ffmpeg command (`no_media_command_bypasses_the_input_guard`).

use std::path::Path;

/// How long ffmpeg may take on one picture.
const DECODER_LIMIT: std::time::Duration = std::time::Duration::from_secs(120);

/// The arguments that read the picture at `path` (its first frame), within
/// `max_edge` a side when given. The file goes in as a descriptor, through the
/// demuxer list.
fn reading(path: &Path, max_edge: Option<u32>) -> crate::common::converter::Converter {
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
    command.args(["-c:v", "png"]);
    command
}

fn could_not_read(stderr: &[u8]) -> String {
    format!("ffmpeg could not read the JPEG XL: {}", String::from_utf8_lossy(stderr).trim())
}

/// A JPEG XL picture as PNG, within `max_edge` a side when given.
pub fn decode_png(path: &Path, max_edge: Option<u32>) -> Result<Vec<u8>, String> {
    let mut command = reading(path, max_edge);
    command.args(["-f", "image2pipe", "-"]);
    let output = command.run_blocking(DECODER_LIMIT).map_err(|error| format!("ffmpeg {error}"))?;
    if output.status.success() && !output.stdout.is_empty() {
        Ok(output.stdout)
    } else {
        Err(could_not_read(&output.stderr))
    }
}

/// The whole picture as a PNG written to `output_path`, no larger than
/// `max_bytes`: written by ffmpeg itself, since a full-resolution PNG is past
/// what a converter may print (`DEFAULT_STDOUT_MAX`) long before it is too
/// large for a file (browser-unreadable-images-remaining-2026-12-01.md).
pub fn write_png(path: &Path, output_path: &Path, max_bytes: u64) -> Result<(), String> {
    let file = crate::common::converter::create_output(output_path).map_err(|error| error.to_string())?;
    let mut command = reading(path, None);
    command.ffmpeg_output(&file, &["-f", "image2pipe"]);
    let output = command.run_blocking(DECODER_LIMIT).map_err(|error| format!("ffmpeg {error}"))?;
    let written = file.metadata().map_err(|error| error.to_string())?.len();
    if !output.status.success() || written == 0 {
        return Err(could_not_read(&output.stderr));
    }
    if written > max_bytes {
        return Err(format!("the PNG of the JPEG XL is too large ({written} bytes)"));
    }
    Ok(())
}
