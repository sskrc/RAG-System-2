//! What a transcript is, and how to get one from the whisper service.
//!
//! Shared by the RAG index worker (which transcribes every audio / video file
//! it indexes) and the AI chat's media tools (which read those transcripts
//! back, and make one when the index has not). Both write the same stored
//! shape, so a transcript made from the chat is reused by the index and the
//! other way round (chat-media-input-2026-09-25.md).

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::time::Duration;
use tokio::process::Command;

use crate::workers::media_jobs::{self, MediaJobClass};

/// whisper.cpp wants 16 kHz mono; every audio path normalizes to it.
pub const TRANSCRIPTION_SAMPLE_RATE: u32 = 16_000;

/// One timed segment. `start` / `end` are seconds.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TranscriptionChunk {
    pub text: String,
    pub start: f64,
    pub end: f64,
}

/// A whole transcript as the whisper service returns it and the RDB stores
/// it. The fields other than `text` and `chunks` default so that an older
/// stored payload still reads back.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranscriptionResult {
    pub text: String,
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub chunks: Vec<TranscriptionChunk>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

impl TranscriptionResult {
    /// Move every timestamp by `offset` seconds: a transcript of a cut-out
    /// section says when things were said in the section, and the caller
    /// wants when they were said in the file.
    pub fn shifted(mut self, offset: f64) -> Self {
        if offset != 0.0 {
            for chunk in &mut self.chunks {
                chunk.start += offset;
                chunk.end += offset;
            }
        }
        self
    }
}

/// The JSON written to `media_transcriptions.transcription_json`.
///
/// `mode: full_file` is a promise the index relies on when it reuses the row
/// instead of running whisper: this is the whole file, not a section of it.
pub fn media_transcription_payload(transcription: &TranscriptionResult) -> Value {
    json!({
        "text": transcription.text.clone(),
        "language": transcription.language.clone(),
        "provider": transcription.provider.clone(),
        "model": transcription.model.clone(),
        "device": transcription.device.clone(),
        "warnings": transcription.warnings.clone(),
        "sample_rate": TRANSCRIPTION_SAMPLE_RATE,
        "mode": "full_file",
        "chunk_count": transcription.chunks.len(),
        "chunks": transcription
            .chunks
            .iter()
            .map(|chunk| {
                json!({
                    "text": chunk.text,
                    "start": chunk.start,
                    "end": chunk.end,
                })
            })
            .collect::<Vec<_>>(),
    })
}

/// A stored payload back as a transcript, when it is one worth using: an
/// empty transcript cannot be told apart from "never ran", and a section is
/// not the whole file.
pub fn transcription_from_stored(payload: &Value) -> Option<TranscriptionResult> {
    if payload
        .get("mode")
        .and_then(Value::as_str)
        .is_some_and(|mode| mode != "full_file")
    {
        return None;
    }
    let result: TranscriptionResult = serde_json::from_value(payload.clone()).ok()?;
    if result.text.trim().is_empty() {
        return None;
    }
    Some(result)
}

/// Send one media file to the standalone whisper service.
///
/// `token` is only for a client that does not already carry the AI-node
/// token as a default header.
pub async fn transcribe_via_whisper_service(
    http: &reqwest::Client,
    token: &Option<String>,
    service_url: &str,
    media_path: &Path,
    filename: &str,
) -> Result<TranscriptionResult, String> {
    let file = tokio::fs::File::open(media_path)
        .await
        .map_err(|error| format!("failed to open media file: {error}"))?;
    let stream = tokio_util::io::ReaderStream::new(file);
    let part = reqwest::multipart::Part::stream(reqwest::Body::wrap_stream(stream))
        .file_name(filename.to_string());
    let form = reqwest::multipart::Form::new().part("file", part);
    let mut request = http
        .post(format!(
            "{}/api/ai/transcribe",
            service_url.trim_end_matches('/')
        ))
        .multipart(form)
        .timeout(Duration::from_secs(3600));
    if let Some(token) = token {
        request = request.header("X-Internal-Token", token);
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("whisper service request failed: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(format!("whisper service failed: HTTP {status}: {body}"));
    }
    response
        .json::<TranscriptionResult>()
        .await
        .map_err(|error| format!("whisper service returned invalid JSON: {error}"))
}

/// Cut the audio out of `source` into a 16 kHz mono FLAC at `target`,
/// optionally only `[start, start + duration)`.
///
/// The whisper service would accept the video itself, but it may sit on
/// another machine: 30 minutes of speech is tens of megabytes as FLAC and
/// can be gigabytes as the video it came in.
pub async fn extract_audio_for_transcription(
    source: &Path,
    target: &Path,
    section: Option<(f64, f64)>,
    class: MediaJobClass,
) -> Result<(), String> {
    let mut command = Command::new("ffmpeg");
    command.args(["-hide_banner", "-loglevel", "error", "-nostdin", "-y"]);
    if let Some((start, _)) = section {
        command.args(["-ss", &format!("{:.3}", start.max(0.0))]);
    }
    command.arg("-i").arg(source);
    if let Some((_, duration)) = section {
        command.args(["-t", &format!("{:.3}", duration.max(0.0))]);
    }
    command
        .args(["-vn", "-ac", "1", "-ar"])
        .arg(TRANSCRIPTION_SAMPLE_RATE.to_string())
        .args(["-c:a", "flac"])
        .arg(target);
    let _permit = media_jobs::acquire(class).await;
    let output = command
        .output()
        .await
        .map_err(|error| format!("ffmpeg execution failed: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "ffmpeg could not extract the audio".to_string()
        } else {
            format!("ffmpeg could not extract the audio: {stderr}")
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> TranscriptionResult {
        TranscriptionResult {
            text: "こんにちは 世界".to_string(),
            language: "ja".to_string(),
            provider: "whisper.cpp".to_string(),
            model: "large-v3-turbo".to_string(),
            device: "cuda".to_string(),
            chunks: vec![
                TranscriptionChunk { text: "こんにちは".to_string(), start: 0.0, end: 1.5 },
                TranscriptionChunk { text: "世界".to_string(), start: 1.5, end: 3.0 },
            ],
            warnings: Vec::new(),
        }
    }

    #[test]
    fn a_stored_payload_reads_back_as_the_same_transcript() {
        let payload = media_transcription_payload(&sample());
        let back = transcription_from_stored(&payload).unwrap();
        assert_eq!(back.text, "こんにちは 世界");
        assert_eq!(back.chunks, sample().chunks);
        assert_eq!(back.provider, "whisper.cpp");
    }

    #[test]
    fn empty_text_and_sections_are_not_reusable() {
        let mut empty = sample();
        empty.text = "  ".to_string();
        assert!(transcription_from_stored(&media_transcription_payload(&empty)).is_none());
        let mut section = media_transcription_payload(&sample());
        section["mode"] = json!("section");
        assert!(transcription_from_stored(&section).is_none());
        // An older row with only text and chunks is still a transcript.
        let minimal = json!({"text": "a", "chunks": [{"text": "a", "start": 0.0, "end": 1.0}]});
        assert_eq!(transcription_from_stored(&minimal).unwrap().chunks.len(), 1);
    }

    #[test]
    fn a_section_is_moved_to_where_it_sits_in_the_file() {
        let shifted = sample().shifted(60.0);
        assert_eq!(shifted.chunks[0].start, 60.0);
        assert_eq!(shifted.chunks[1].end, 63.0);
    }
}
