//! Reading the words out of a video that already carries them.
//!
//! A file with a subtitle track has a transcript that somebody already made,
//! usually a better one than an ASR pass produces, and extracting it is a
//! remux rather than a model. Whisper on a 30-minute video is minutes of GPU;
//! this is milliseconds of ffmpeg. So it runs first, and whisper only covers
//! what it does not answer.
//!
//! None of the self-hosted photo managers surveyed reads subtitle streams at
//! all, which is why this is worth stating: it is not an optimisation of the
//! transcription, it is the transcription, for every file that has one.

use crate::common::transcription::{TranscriptionChunk, TranscriptionResult};
use serde::Deserialize;
use std::path::Path;
use std::time::Duration;
use tokio::process::Command;

/// A probe and a remux; anything slower means the container is pathological.
const SUBTITLE_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Deserialize)]
struct ProbeStreams {
    #[serde(default)]
    streams: Vec<ProbeStream>,
}

#[derive(Debug, Deserialize)]
struct ProbeStream {
    #[serde(default)]
    codec_name: String,
    #[serde(default)]
    tags: std::collections::HashMap<String, String>,
}

/// Which subtitle track to take, and what language it claims to be.
///
/// The first text track wins. Picking by language would need to know which
/// language the person searching will use, and the index is not per-user;
/// indexing whatever is there is both simpler and right more often.
async fn first_text_subtitle(path: &Path) -> Option<(usize, String)> {
    let mut command = Command::new("ffprobe");
    command
        .args([
            "-v", "error",
            "-select_streams", "s",
            "-show_entries", "stream=codec_name:stream_tags=language",
            "-of", "json",
        ])
        .arg(path);
    let output = crate::common::process::run(command, SUBTITLE_TIMEOUT).await.ok()?;
    if !output.status.success() {
        return None;
    }
    let probed: ProbeStreams = serde_json::from_slice(&output.stdout).ok()?;
    probed
        .streams
        .iter()
        .enumerate()
        .find(|(_, stream)| is_text_subtitle(&stream.codec_name))
        .map(|(index, stream)| {
            (
                index,
                stream
                    .tags
                    .get("language")
                    .cloned()
                    .unwrap_or_else(|| "unknown".to_string()),
            )
        })
}

/// Bitmap subtitles (`dvd_subtitle`, `hdmv_pgs_subtitle`, …) are pictures of
/// text; converting them needs OCR, which is a different pipeline. Only the
/// text codecs are readable here.
fn is_text_subtitle(codec_name: &str) -> bool {
    matches!(
        codec_name,
        "subrip" | "ass" | "ssa" | "webvtt" | "mov_text" | "text" | "srt" | "eia_608" | "subviewer"
    )
}

/// The subtitle track as a transcript, or `None` when the file has no text
/// track and whisper has to do the work.
///
/// Takes one turn at the media-job gate as `class` for the probe and the
/// remux together, and both children are killed at the limit rather than
/// left running (PA-139).
pub async fn transcription_from_subtitles(
    path: &Path,
    filename: &str,
    class: crate::workers::media_jobs::MediaJobClass,
) -> Option<TranscriptionResult> {
    let _slot = crate::common::process::media_gate().enter(class).await;
    let (index, language) = first_text_subtitle(path).await?;
    let mut command = Command::new("ffmpeg");
    command
        .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
        .arg("-i")
        .arg(path)
        .args([
            "-map",
            &format!("0:s:{index}"),
            "-f",
            "webvtt",
            "-",
        ]);
    let output = crate::common::process::run(command, SUBTITLE_TIMEOUT).await.ok()?;
    if !output.status.success() {
        tracing::debug!(
            filename,
            stderr = %String::from_utf8_lossy(&output.stderr).trim(),
            "subtitle extraction failed; falling back to transcription"
        );
        return None;
    }
    let chunks = parse_webvtt(&String::from_utf8_lossy(&output.stdout));
    if chunks.is_empty() {
        return None;
    }
    let text = chunks
        .iter()
        .map(|chunk| chunk.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    Some(TranscriptionResult {
        text,
        language,
        provider: "subtitles".to_string(),
        model: "embedded".to_string(),
        device: "none".to_string(),
        chunks,
        warnings: Vec::new(),
    })
}

/// Cue times and text out of WebVTT.
///
/// Deliberately small: ffmpeg writes the file, so the shapes a general parser
/// would have to survive do not occur. Cue settings after the timestamps and
/// inline tags are dropped, because what is wanted is the words and when they
/// were said.
fn parse_webvtt(body: &str) -> Vec<TranscriptionChunk> {
    let mut chunks = Vec::new();
    let mut pending: Option<(f64, f64)> = None;
    let mut text = String::new();
    for line in body.lines() {
        let line = line.trim();
        if let Some((start, end)) = parse_cue_times(line) {
            flush(&mut pending, &mut text, &mut chunks);
            pending = Some((start, end));
            continue;
        }
        if line.is_empty() {
            flush(&mut pending, &mut text, &mut chunks);
            continue;
        }
        if pending.is_some() {
            if !text.is_empty() {
                text.push(' ');
            }
            text.push_str(&strip_tags(line));
        }
    }
    flush(&mut pending, &mut text, &mut chunks);
    chunks
}

fn flush(
    pending: &mut Option<(f64, f64)>,
    text: &mut String,
    chunks: &mut Vec<TranscriptionChunk>,
) {
    if let Some((start, end)) = pending.take() {
        let body = text.trim();
        if !body.is_empty() {
            chunks.push(TranscriptionChunk {
                text: body.to_string(),
                start,
                end,
            });
        }
    }
    text.clear();
}

fn parse_cue_times(line: &str) -> Option<(f64, f64)> {
    let (start, rest) = line.split_once("-->")?;
    let end = rest.split_whitespace().next()?;
    Some((parse_timestamp(start.trim())?, parse_timestamp(end.trim())?))
}

/// `HH:MM:SS.mmm` or `MM:SS.mmm`.
fn parse_timestamp(value: &str) -> Option<f64> {
    let mut seconds = 0.0;
    let mut parts = 0;
    for piece in value.split(':') {
        let piece: f64 = piece.replace(',', ".").parse().ok()?;
        seconds = seconds * 60.0 + piece;
        parts += 1;
        if parts > 3 {
            return None;
        }
    }
    (parts >= 2).then_some(seconds)
}

fn strip_tags(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut depth = 0usize;
    for ch in line.chars() {
        match ch {
            '<' => depth += 1,
            '>' => depth = depth.saturating_sub(1),
            _ if depth == 0 => out.push(ch),
            _ => {}
        }
    }
    out.trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cues_become_timed_chunks() {
        let body = "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nhello world\n\n\
                    00:00:05.500 --> 00:00:07.250\nsecond line\ncontinued\n";
        let chunks = parse_webvtt(body);
        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[0].text, "hello world");
        assert_eq!(chunks[0].start, 1.0);
        assert_eq!(chunks[0].end, 4.0);
        assert_eq!(chunks[1].text, "second line continued");
        assert_eq!(chunks[1].start, 5.5);
    }

    #[test]
    fn karaoke_timings_and_styling_are_dropped_but_the_words_are_kept() {
        let body = "WEBVTT\n\n00:01.000 --> 00:02.000\n<v Alice><00:00:01.500>hi <i>there</i>\n";
        let chunks = parse_webvtt(body);
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].text, "hi there");
    }

    #[test]
    fn a_cue_with_no_words_is_not_a_chunk() {
        let chunks = parse_webvtt("WEBVTT\n\n00:01.000 --> 00:02.000\n\n00:03.000 --> 00:04.000\nx\n");
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].text, "x");
    }

    #[test]
    fn only_text_codecs_are_read() {
        assert!(is_text_subtitle("subrip"));
        assert!(is_text_subtitle("mov_text"));
        // Pictures of text need OCR, which is a different pipeline.
        assert!(!is_text_subtitle("hdmv_pgs_subtitle"));
        assert!(!is_text_subtitle("dvd_subtitle"));
    }

    #[test]
    fn a_malformed_timestamp_does_not_start_a_cue() {
        assert!(parse_cue_times("not a cue").is_none());
        assert!(parse_timestamp("12").is_none());
        assert_eq!(parse_timestamp("00:01:02.500"), Some(62.5));
        assert_eq!(parse_timestamp("01:02.500"), Some(62.5));
    }
}
