//! What is inside an audio / video file.
//!
//! The AI chat's media tools need the length before deciding whether whisper
//! may run on it and the chapters as ready-made signposts
//! (chat-media-input-2026-09-25.md); the frames of a video are
//! `common::video_extract`'s, which reads the length here.

use serde_json::Value;
use std::path::Path;
use std::time::Duration;

/// A probe is a header read; anything slower is a broken file.
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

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
    let mut command = crate::common::ffmpeg::ffprobe(path);
    command.args([
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        "-show_chapters",
    ]);
    // Killed at the limit: a timeout around `.output()` gave up waiting and
    // left the ffprobe running (PA-249).
    let output = command.run(PROBE_TIMEOUT).await.ok()?;
    if !output.status.success() {
        return None;
    }
    let json: Value = serde_json::from_slice(&output.stdout).ok()?;
    let probe = parse_probe(&json);
    (probe.duration.is_some() || probe.video.is_some() || probe.audio_codec.is_some())
        .then_some(probe)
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
}
