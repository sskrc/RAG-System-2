//! Speech transcription, the index worker's stage: each claimed task's audio
//! goes to AI-Router's transcription under the window, which holds the
//! Whisper model loaded for the batch.

use super::*;
use crate::common::transcription::TranscriptionChunk;

/// How much speech one request carries. A request is answered within the
/// client's time (ten minutes); an hour of speech is not, so a long file goes
/// in sections of this length, which are put back together by their times.
const SECTION_SECONDS: f64 = 15.0 * 60.0;

/// One section's transcription, through the router, under the batch's window.
pub(super) async fn transcribe_through_router(flags: &RemoteFlags, audio: &Path) -> Result<TranscriptionResult, String> {
    let (Some(router), Some(turn)) = (&flags.router, &flags.turn) else {
        return Err("no window for the transcription".to_string());
    };
    let bytes = tokio::fs::read(audio).await.map_err(|error| format!("could not read the extracted audio: {error}"))?;
    let answer = router
        .transcribe(ai_router_client::services::Upload::bytes("audio.flac", bytes), None, &turn.options())
        .await
        .map_err(|error| format!("transcription failed: {error}"))?;
    Ok(TranscriptionResult {
        text: answer.text,
        language: answer.language.unwrap_or_default(),
        provider: "ai-router".to_string(),
        model: turn.row().to_string(),
        device: "ai-router".to_string(),
        chunks: answer.segments.into_iter().map(|segment| TranscriptionChunk { text: segment.text, start: segment.start, end: segment.end }).collect(),
        warnings: answer.warnings,
    })
}

/// The sections `media` of `duration` seconds is sent in: all of it in one
/// when it is short, else [`SECTION_SECONDS`] each (start, length).
fn sections_of(duration: Option<f64>) -> Vec<Option<(f64, f64)>> {
    match duration {
        Some(duration) if duration > SECTION_SECONDS * 1.2 => {
            let mut sections = Vec::new();
            let mut start = 0.0;
            while start < duration {
                sections.push(Some((start, SECTION_SECONDS.min(duration - start))));
                start += SECTION_SECONDS;
            }
            sections
        }
        _ => vec![None],
    }
}

/// Cut the audio of `media` out in sections (16 kHz mono FLAC, in a slot of
/// the backend's media pool), transcribe each and join them: the words in
/// the order they were said, each at its time in the file.
async fn transcribe_in_sections(flags: &RemoteFlags, media: &Path) -> Result<TranscriptionResult, String> {
    let sections = sections_of(crate::common::video_extract::duration_seconds(media).await);
    let mut whole: Option<TranscriptionResult> = None;
    for section in sections {
        let audio = crate::common::scratch::ScratchPath::new(
            crate::common::scratch::work_dir(WORK_KIND).join(format!("transcribe-{}.flac", Uuid::new_v4().simple())),
        );
        crate::common::transcription::extract_audio_for_transcription(media, audio.path(), section, crate::common::arbiter::media::MediaJobClass::Index).await?;
        let part = transcribe_through_router(flags, audio.path()).await?.shifted(section.map_or(0.0, |(start, _)| start));
        whole = Some(match whole {
            None => part,
            Some(mut whole) => {
                if !part.text.trim().is_empty() {
                    whole.text = format!("{}\n{}", whole.text.trim_end(), part.text.trim_start());
                }
                if whole.language.is_empty() {
                    whole.language = part.language;
                }
                whole.chunks.extend(part.chunks);
                whole.warnings.extend(part.warnings);
                whole
            }
        });
    }
    whole.ok_or_else(|| "nothing was transcribed".to_string())
}

/// Transcribe every claimed whisper task under the window (the router holds
/// the model loaded for it).
pub(super) async fn process_whisper_batch(backend: &BackendClient, tasks: &[Task], remote_flags: &RemoteFlags) {
    for (index, task) in tasks.iter().enumerate() {
        let Some(staged) = stage_payload(backend, task).await else {
            continue;
        };
        let is_video = staged.media == StageMedia::Video;
        let (file_uuid, filename, path) = (staged.file.uuid, staged.file.filename, Some(staged.file.path));
        // The AI chat may already have transcribed this file while it sat in
        // the queue (chat-media-input-2026-09-25.md 1-E), or an earlier run
        // did and the bytes are the same: replay it, and say so, so phase 2
        // does not write it back.
        if let Some(stored) = reusable_transcription(backend, &file_uuid).await {
            log_index_event(
                backend,
                "TRANSCRIBE",
                Some(&file_uuid),
                Some(&filename),
                path.as_deref(),
                Some(&task.id),
                Some("transcribe"),
                0,
                Some(&format!(
                    "reused the stored transcription (content unchanged); text_chars={}; chunks={}",
                    stored.text.chars().count(),
                    stored.chunks.len()
                )),
            )
            .await;
            let words = TranscriptionOutput { transcription: Some(stored), reused: true, failure: None };
            report_stage(backend, task, StageOutput::Transcription(words)).await;
            continue;
        }
        // A video that already carries its words needs no model: its
        // subtitle track is read where the blob is stored, with no download
        // — even with whisper off, since a remux is not ASR (PA-92).
        let whisper_off = !remote_flags.settings.whisper_transcription_enabled;
        if is_video {
            if let Some(found) = stored_subtitles(backend, &file_uuid).await {
                log_index_event(
                    backend,
                    "TRANSCRIBE",
                    Some(&file_uuid),
                    Some(&filename),
                    path.as_deref(),
                    Some(&task.id),
                    Some("transcribe"),
                    0,
                    Some(&format!(
                        "provider=subtitles; language={}; text_chars={}; chunks={}",
                        found.language,
                        found.text.chars().count(),
                        found.chunks.len()
                    )),
                )
                .await;
                let words = TranscriptionOutput { transcription: Some(found), ..Default::default() };
                report_stage(backend, task, StageOutput::Transcription(words)).await;
                continue;
            }
        }
        // Switched off after this child was queued: no download, no whisper
        // (PA-140). Not a failure, so the file is not `partial`.
        if whisper_off {
            report_stage(backend, task, StageOutput::Transcription(TranscriptionOutput::default())).await;
            continue;
        }
        // The window was asked back: the rest is not begun, and goes back.
        if must_stop(remote_flags) {
            release_for_the_window(backend, &tasks[index..]).await;
            return;
        }
        let ext = file_ext_lower(&filename);
        let suffix = if ext.is_empty() {
            ".bin".to_string()
        } else {
            format!(".{ext}")
        };
        let started_at = Instant::now();
        let result = match backend
            .download_to_temp(
                &format!("files/{file_uuid}"),
                &suffix,
                Duration::from_secs(300),
            )
            .await
        {
            Ok(Some(temp_path)) => {
                // The audio is cut out here, in a slot of the backend's media
                // pool (the Index class), and sent as 16 kHz mono FLAC: the
                // router may sit on another machine, and a video is many
                // times the size of its speech (AR-42).
                let outcome = transcribe_in_sections(remote_flags, temp_path.path()).await;
                drop(temp_path);
                match outcome {
                    Ok(transcription) => {
                        log_index_event(
                            backend,
                            "TRANSCRIBE",
                            Some(&file_uuid),
                            Some(&filename),
                            path.as_deref(),
                            Some(&task.id),
                            Some("transcribe"),
                            0,
                            Some(&format!(
                                "duration_ms={}; provider={}; model={}; device={}; text_chars={}",
                                elapsed_ms(&started_at),
                                transcription.provider,
                                transcription.model,
                                transcription.device,
                                transcription.text.chars().count()
                            )),
                        )
                        .await;
                        TranscriptionOutput { transcription: Some(transcription), ..Default::default() }
                    }
                    Err(error) => {
                        log_index_event(
                            backend,
                            "ERROR",
                            Some(&file_uuid),
                            Some(&filename),
                            path.as_deref(),
                            Some(&task.id),
                            Some("transcribe"),
                            1,
                            Some(&format!(
                                "duration_ms={}; transcription failed: {error}",
                                elapsed_ms(&started_at)
                            )),
                        )
                        .await;
                        TranscriptionOutput { failure: Some(error), ..Default::default() }
                    }
                }
            }
            _ => TranscriptionOutput {
                failure: Some("failed to download media for transcription".to_string()),
                ..Default::default()
            },
        };
        report_stage_unless_down(backend, task, StageOutput::Transcription(result), router_answers(remote_flags, crate::common::ai_services::ServiceKind::Whisper)).await;
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    /// A short file goes in one request; a long one in sections of
    /// [`SECTION_SECONDS`], the last of what is left, covering the whole.
    #[test]
    fn a_long_file_is_sent_in_sections() {
        assert_eq!(sections_of(None), [None]);
        assert_eq!(sections_of(Some(600.0)), [None]);
        assert_eq!(sections_of(Some(1000.0)), [None], "a little over a section is not cut");
        let long = sections_of(Some(3000.0));
        assert_eq!(long, [Some((0.0, 900.0)), Some((900.0, 900.0)), Some((1800.0, 900.0)), Some((2700.0, 300.0))]);
    }
}
