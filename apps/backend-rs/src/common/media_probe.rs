//! What is inside an audio / video file, and a still of it at a moment.
//!
//! The AI chat's media tools are the caller (chat-media-input-2026-09-25.md):
//! they need the length before deciding whether whisper may run on it, the
//! chapters as ready-made signposts, and a frame at the timestamp the model
//! picked. The index has its own ffmpeg calls with their own shapes (a PNG
//! for the vision model, keyframes for the embedder) and keeps them.

use serde_json::Value;
use std::path::Path;
use std::time::Duration;
use tokio::process::Command;

use crate::workers::media_jobs::MediaJobClass;

/// A probe is a header read; anything slower is a broken file.
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
/// One input-seeked frame is a fraction of a second even for 4K HEVC.
const FRAME_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Default, PartialEq)]
pub struct MediaChapter {
    pub start: f64,
    pub end: f64,
    pub title: String,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct MediaProbe {
    pub duration: Option<f64>,
    /// `(width, height, codec)` of the first video stream that is not cover art.
    pub video: Option<(u32, u32, String)>,
    pub audio_codec: Option<String>,
    pub subtitle_tracks: usize,
    pub chapters: Vec<MediaChapter>,
}

impl MediaProbe {
    pub fn has_video(&self) -> bool {
        self.video.is_some()
    }
}

fn number(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => text.trim().parse().ok(),
        _ => None,
    }
    .filter(|value: &f64| value.is_finite() && *value >= 0.0)
}

/// ffprobe's JSON (`-show_format -show_streams -show_chapters`) as a probe.
pub fn parse_probe(json: &Value) -> MediaProbe {
    let mut probe = MediaProbe {
        duration: number(json.pointer("/format/duration")),
        ..Default::default()
    };
    for stream in json
        .get("streams")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let codec = stream
            .get("codec_name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        match stream.get("codec_type").and_then(Value::as_str) {
            Some("video") => {
                // An mp3's embedded cover is a one-frame "video" stream; it is
                // not a picture the file shows over time.
                let attached_pic = stream
                    .pointer("/disposition/attached_pic")
                    .and_then(Value::as_i64)
                    == Some(1);
                if attached_pic || probe.video.is_some() {
                    continue;
                }
                let width = stream.get("width").and_then(Value::as_u64).unwrap_or(0) as u32;
                let height = stream.get("height").and_then(Value::as_u64).unwrap_or(0) as u32;
                probe.video = Some((width, height, codec));
                if probe.duration.is_none() {
                    probe.duration = number(stream.get("duration"));
                }
            }
            Some("audio") => {
                if probe.audio_codec.is_none() {
                    probe.audio_codec = Some(codec);
                }
                if probe.duration.is_none() {
                    probe.duration = number(stream.get("duration"));
                }
            }
            Some("subtitle") => probe.subtitle_tracks += 1,
            _ => {}
        }
    }
    for chapter in json
        .get("chapters")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let (Some(start), Some(end)) = (
            number(chapter.get("start_time")),
            number(chapter.get("end_time")),
        ) else {
            continue;
        };
        let title = chapter
            .pointer("/tags/title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        probe.chapters.push(MediaChapter { start, end, title });
    }
    probe
}

/// Run ffprobe on `path`. `None` when it is not media ffprobe can read.
pub async fn probe_media(path: &Path) -> Option<MediaProbe> {
    let mut command = Command::new("ffprobe");
    command
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            "-show_chapters",
        ])
        .arg(path);
    // Killed at the limit: a timeout around `.output()` gave up waiting and
    // left the ffprobe running (PA-249).
    let output = crate::common::process::run(command, PROBE_TIMEOUT).await.ok()?;
    if !output.status.success() {
        return None;
    }
    let json: Value = serde_json::from_slice(&output.stdout).ok()?;
    let probe = parse_probe(&json);
    (probe.duration.is_some() || probe.video.is_some() || probe.audio_codec.is_some())
        .then_some(probe)
}

/// Where to seek for "the frame at `seconds`". A container's reported end is
/// exclusive, and a seek to it decodes nothing, so the last moment is taken
/// a little before it.
pub fn clamp_seek(seconds: f64, duration: Option<f64>) -> f64 {
    let seconds = seconds.max(0.0);
    match duration {
        Some(duration) if duration > 0.0 && seconds >= duration => (duration - 0.25).max(0.0),
        _ => seconds,
    }
}

/// The ffmpeg `scale` filter that bounds the long edge to `max_edge` without
/// ever enlarging, keeping the aspect ratio (and even dimensions).
pub fn bounded_scale_filter(max_edge: u32) -> String {
    format!(
        "scale='if(gt(iw,ih),min(iw,{max_edge}),-2)':'if(gt(iw,ih),-2,min(ih,{max_edge}))'"
    )
}

/// One JPEG frame of `path` at `seconds`, long edge at most `max_edge`.
///
/// Software decode with an input-side seek: for a single frame the CUDA
/// context costs more than it saves (ffmpeg-vaapi-container-gap: 1080p SW
/// 0.25 s against CUDA 0.87 s).
pub async fn extract_frame_jpeg(
    path: &Path,
    seconds: f64,
    duration: Option<f64>,
    max_edge: u32,
    class: MediaJobClass,
) -> Result<Vec<u8>, String> {
    let seek = clamp_seek(seconds, duration);
    let mut command = Command::new("ffmpeg");
    command
        .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
        .args(["-ss", &format!("{seek:.3}")])
        .arg("-i")
        .arg(path)
        .args(["-frames:v", "1", "-an", "-vf"])
        .arg(bounded_scale_filter(max_edge.max(64)))
        .args(["-f", "image2pipe", "-vcodec", "mjpeg", "-q:v", "3", "-"]);
    // The slot is held until ffmpeg is gone; the timeout used to free it
    // first and leave ffmpeg running (PA-249).
    let output = crate::common::process::run_media_command(command, FRAME_TIMEOUT, class)
        .await
        .map_err(|error| format!("ffmpeg {error}"))?;
    if !output.status.success() || output.stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("no frame could be decoded at {seek:.3}s")
        } else {
            format!("ffmpeg failed to extract a frame at {seek:.3}s: {stderr}")
        });
    }
    Ok(output.stdout)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_probe_names_the_streams_and_skips_cover_art() {
        let probe = parse_probe(&json!({
            "format": {"duration": "754.320000"},
            "streams": [
                {"codec_type": "video", "codec_name": "mjpeg", "width": 600, "height": 600,
                 "disposition": {"attached_pic": 1}},
                {"codec_type": "audio", "codec_name": "aac"},
                {"codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080},
                {"codec_type": "subtitle", "codec_name": "subrip"},
            ],
            "chapters": [
                {"start_time": "0.000000", "end_time": "60.000000", "tags": {"title": "導入"}},
                {"start_time": "60.000000", "end_time": "754.320000", "tags": {}},
            ],
        }));
        assert_eq!(probe.duration, Some(754.32));
        assert_eq!(probe.video, Some((1920, 1080, "h264".to_string())));
        assert_eq!(probe.audio_codec.as_deref(), Some("aac"));
        assert_eq!(probe.subtitle_tracks, 1);
        assert_eq!(probe.chapters.len(), 2);
        assert_eq!(probe.chapters[0].title, "導入");
        assert_eq!(probe.chapters[1].title, "");
    }

    #[test]
    fn an_mp3_with_cover_art_is_audio_only() {
        let probe = parse_probe(&json!({
            "format": {"duration": "180.0"},
            "streams": [
                {"codec_type": "audio", "codec_name": "mp3"},
                {"codec_type": "video", "codec_name": "png", "disposition": {"attached_pic": 1}},
            ],
        }));
        assert!(!probe.has_video());
        assert_eq!(probe.duration, Some(180.0));
    }

    #[test]
    fn seeking_past_the_end_lands_just_before_it() {
        assert_eq!(clamp_seek(-3.0, Some(10.0)), 0.0);
        assert_eq!(clamp_seek(4.0, Some(10.0)), 4.0);
        assert_eq!(clamp_seek(10.0, Some(10.0)), 9.75);
        assert_eq!(clamp_seek(99.0, None), 99.0);
    }

    #[test]
    fn the_scale_filter_bounds_the_long_edge_only() {
        let filter = bounded_scale_filter(1024);
        assert!(filter.contains("min(iw,1024)"));
        assert!(filter.contains("min(ih,1024)"));
    }
}
