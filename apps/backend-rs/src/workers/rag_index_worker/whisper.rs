//! Speech transcription, the index worker's stage: each claimed task goes
//! to the Whisper service, which keeps the model resident for the batch.

use super::*;

/// Transcribe every claimed whisper task through the standalone whisper
/// service (it keeps the model resident for the whole batch and evicts it
/// on the trailing unload).
pub(super) async fn process_whisper_batch(
    backend: &BackendClient,
    ollama_client: &AiServices,
    service_url: &str,
    tasks: &[Task],
    remote_flags: &RemoteFlags,
) {
    for (index, task) in tasks.iter().enumerate() {
        // whisper サービスがバッチ途中で落ちたら、残りは空結果で完了させず返す。
        if remote_flags.settings.whisper_transcription_enabled
            && !service_reachable(
                ollama_client,
                "whisper",
                service_url,
            )
            .await
        {
            release_batch(backend, &tasks[index..], "whisper service became unreachable").await;
            return;
        }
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
        pause_for_interactive_gpu(backend, ollama_client, remote_flags).await;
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
                // pool (the Index class), and the service is sent 16 kHz mono
                // FLAC: it may sit on another machine, and a video is many
                // times the size of its speech. The service decodes the FLAC
                // and keeps no pool of its own (AR-42).
                let audio = crate::common::scratch::ScratchPath::new(
                    crate::common::scratch::work_dir(WORK_KIND).join(format!("transcribe-{}.flac", Uuid::new_v4().simple())),
                );
                let outcome = match crate::common::transcription::extract_audio_for_transcription(
                    temp_path.path(),
                    audio.path(),
                    None,
                    crate::common::arbiter::media::MediaJobClass::Index,
                )
                .await
                {
                    Ok(()) => {
                        drop(temp_path);
                        transcribe_via_whisper_service(ollama_client, service_url, audio.path(), &filename).await
                    }
                    Err(error) => Err(error),
                };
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
        report_stage(backend, task, StageOutput::Transcription(result)).await;
    }
}

