//! Yomitoku OCR over image payloads.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

#[derive(Debug, Clone, Deserialize)]
pub(super) struct ImageOcrResponse {
    pub(super) text: String,
    pub(super) provider: String,
    pub(super) device: String,
    #[serde(default)]
    pub(super) warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct OcrOutcome {
    pub(super) text: String,
    pub(super) provider: String,
    pub(super) device: String,
    pub(super) warnings: Vec<String>,
    /// Round trip to the OCR worker, including persisting the layout. Zero
    /// when OCR did not run.
    pub(super) duration_ms: u64,
    /// The OCR worker failed (an error answer, or one that did not parse):
    /// not "no text". The caller retries rather than recording empty text
    /// (PA-170), so it never reaches a report.
    #[serde(skip)]
    pub(super) failure: Option<String>,
}

impl Default for OcrOutcome {
    fn default() -> Self {
        Self {
            text: String::new(),
            provider: "disabled".to_string(),
            device: "disabled".to_string(),
            warnings: Vec::new(),
            duration_ms: 0,
            failure: None,
        }
    }
}

fn corrected_outcome(text: String) -> OcrOutcome {
    OcrOutcome { text, provider: "corrected".to_string(), device: "none".to_string(), ..OcrOutcome::default() }
}

pub(super) async fn ocr_image_payload(
    backend: &BackendClient,
    router: &ai_router_client::RouterClient,
    turn: &crate::workers::stage_batch::WindowTurn,
    file_uuid: &str,
    filename: &str,
    payload: &[u8],
    mime: &str,
    device: &str,
    analyzed_version: u64,
) -> OcrOutcome {
    let mut outcome = OcrOutcome::default();
    let started = Instant::now();
    // The picture is sent as it was prepared; the router reads what it is
    // from the bytes, so its type and name are not asked.
    let _ = mime;
    let (picture, options) = (ai_router_client::services::Upload::bytes(filename, payload.to_vec()), turn.options());
    let ask = || within(Duration::from_secs(DEFAULT_IMAGE_OCR_TIMEOUT_SECONDS), "the OCR", router.ocr(picture.clone(), device, None, &options));
    match crate::services::index_router::with_a_place(|| turn.must_stop(), ask)
        .await
        .map_err(|error| error.to_string())
    {
        Ok(value) => match serde_json::from_value::<ImageOcrResponse>(value.clone()) {
            Ok(response) => {
                if response.provider != "disabled" {
                    if let Err(error) = backend
                        .post_json(
                            &analysis_path(file_uuid, "transcription", analyzed_version),
                            &value,
                            Duration::from_secs(10),
                        )
                        .await
                    {
                        outcome
                            .warnings
                            .push(format!("failed to persist OCR layout metadata: {error}"));
                    }
                }
                outcome.text = response.text.trim().to_string();
                outcome.provider = response.provider.trim().to_string();
                outcome.device = response.device.trim().to_string();
                outcome.warnings.extend(
                    response
                        .warnings
                        .into_iter()
                        .map(|warning| warning.trim().to_string()),
                );
            }
            Err(error) => {
                let message = format!("failed to parse OCR response: {error}");
                outcome.warnings.push(message.clone());
                outcome.failure = Some(message);
            }
        },
        Err(error) => {
            outcome.warnings.push(error.clone());
            outcome.failure = Some(error);
        }
    }
    outcome.duration_ms = elapsed_ms(&started).min(u64::MAX as u128) as u64;
    // Per image, like CAPTION: a slow OCR used to be visible only in the
    // worker's own INFO lines (yomitoku-ocr-speedup-2026-09-21.md 段 5).
    let failed = outcome.provider == "disabled" && !outcome.warnings.is_empty();
    log_index_event(
        backend,
        "OCR",
        Some(file_uuid),
        Some(filename),
        None,
        None,
        Some("ocr"),
        i32::from(failed),
        Some(&format!(
            "duration_ms={}; provider={}; device={}; text_chars={}; warnings={}",
            outcome.duration_ms,
            outcome.provider,
            outcome.device,
            outcome.text.chars().count(),
            outcome.warnings.len()
        )),
    )
    .await;
    outcome
}

/// OCR every claimed task under the window (the router holds the OCR model
/// loaded for it).
pub(super) async fn process_yomitoku_batch(backend: &BackendClient, tasks: &[Task], remote_flags: &RemoteFlags) {
    for (index, task) in tasks.iter().enumerate() {
        let Some(staged) = stage_payload(backend, task).await else {
            continue;
        };
        let (file_uuid, filename) = (staged.file.uuid, staged.file.filename);
        let result = if remote_flags.settings.yomitoku_ocr_enabled {
            // The window was asked back: the rest is not begun, and goes back.
            if must_stop(remote_flags) {
                release_for_the_window(backend, &tasks[index..]).await;
                return;
            }
            let (Some(router), Some(turn)) = (&remote_flags.router, &remote_flags.turn) else {
                release_batch(backend, &tasks[index..], "no window for the OCR").await;
                return;
            };
            // A person's reading outranks the model's: it is not run.
            match corrected_text(backend, &file_uuid).await {
                Ok(None) => {}
                Ok(Some(text)) => {
                    report_stage(backend, task, StageOutput::Ocr(corrected_outcome(text))).await;
                    continue;
                }
                Err(error) => {
                    if let Err(error) = backend.fail(&task.claim(), &StageFailure::processing(format!("could not ask for corrected text: {error}")), true).await {
                        tracing::error!(task_id = task.id, %error, "RAG index worker failed to requeue an OCR task");
                    }
                    continue;
                }
            }
            match fetch_image_payload(backend, &file_uuid, remote_flags.settings.ai_index_max_image_pixels)
                .await
            {
                Ok(payload) => {
                    let mut ocr = ocr_image_payload(
                        backend,
                        router,
                        turn,
                        &file_uuid,
                        &filename,
                        &payload.bytes,
                        &payload.mime,
                        &remote_flags.settings.ai_ocr_device,
                        staged.analyzed_version,
                    )
                    .await;
                    // A failed OCR is retried (the queue's backoff; once out
                    // of attempts it reaches the parent as an error), instead
                    // of completing as an image without text (PA-170). While
                    // the router or its OCR is away, the rest waits uncounted.
                    if let Some(failure) = ocr.failure.take() {
                        if !router_answers(remote_flags, ai_contract::ai_services::ServiceKind::Ocr).await {
                            release_batch(backend, &tasks[index..], "AI-Router's OCR became unreachable").await;
                            return;
                        }
                        if let Err(error) = backend.fail(&task.claim(), &StageFailure::processing(failure), true).await {
                            tracing::error!(task_id = task.id, %error, "RAG index worker failed to requeue an OCR task");
                        }
                        continue;
                    }
                    if let Some(warning) = payload.warning {
                        ocr.warnings.push(warning);
                    }
                    // Read the same as before the file was written, and
                    // corrected then: the store took the correction up.
                    if let Ok(Some(text)) = corrected_text(backend, &file_uuid).await {
                        ocr.text = text;
                    }
                    ocr
                }
                Err(()) => OcrOutcome { warnings: vec!["failed to fetch image payload".to_string()], ..OcrOutcome::default() },
            }
        } else {
            OcrOutcome::default()
        };
        report_stage(backend, task, StageOutput::Ocr(result)).await;
    }
}
