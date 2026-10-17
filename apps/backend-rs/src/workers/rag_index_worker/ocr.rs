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

#[derive(Clone)]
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
    /// (PA-170).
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

pub(super) async fn ocr_image_payload(
    backend: &BackendClient,
    ocr_client: &BackendClient,
    file_uuid: &str,
    filename: &str,
    payload: &[u8],
    mime: &str,
    device: &str,
) -> OcrOutcome {
    let mut outcome = OcrOutcome::default();
    let started = Instant::now();
    // multipart first: the worker streams the part straight into its temp
    // file, so neither side holds the base64 text. The
    // JSON body is only built if a worker turns out not to accept multipart.
    let make_form = || {
        let part = reqwest::multipart::Part::bytes(payload.to_vec())
            .file_name(filename.to_string())
            .mime_str(mime)
            .unwrap_or_else(|_| {
                reqwest::multipart::Part::bytes(payload.to_vec()).file_name(filename.to_string())
            });
        reqwest::multipart::Form::new().part("image", part)
    };
    let json_fallback = || {
        json!({
            "image_b64": BASE64_STANDARD.encode(payload),
            "filename": filename,
            "mime": mime,
        })
    };
    match ocr_client
        .post_multipart_value(
            &format!("api/ai/ocr?{}", crate::common::config::ocr_device_query(device)),
            make_form,
            json_fallback,
            Duration::from_secs(DEFAULT_IMAGE_OCR_TIMEOUT_SECONDS),
        )
        .await
    {
        Ok(Some(value)) => match serde_json::from_value::<ImageOcrResponse>(value.clone()) {
            Ok(response) => {
                if response.provider != "disabled" {
                    if let Err(error) = backend
                        .post_json(
                            &format!("files/{file_uuid}/metadata/transcription"),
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
        Ok(None) => {}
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

/// OCR every claimed yomitoku task while the model is resident, then unload
/// the AI worker's models.
pub(super) async fn process_yomitoku_batch(
    backend: &BackendClient,
    ocr_client: &BackendClient,
    ollama_client: &AiServices,
    service_url: &str,
    tasks: &[Task],
    remote_flags: &RemoteFlags,
) {
    let mut ocr_ran = false;
    for (index, task) in tasks.iter().enumerate() {
        // OCR サービスがバッチ途中で落ちたら、残りは空結果で完了させず返す。
        if remote_flags.settings.yomitoku_ocr_enabled
            && !service_reachable(
                ollama_client,
                "yomitoku",
                service_url,
            )
            .await
        {
            release_batch(backend, &tasks[index..], "yomitoku service became unreachable").await;
            if ocr_ran {
                unload_ai_worker_models(ocr_client).await;
            }
            return;
        }
        let Some(staged) = stage_payload(backend, task).await else {
            continue;
        };
        let (file_uuid, filename) = (staged.file.uuid, staged.file.filename);
        pause_for_interactive_gpu(backend, ollama_client, remote_flags).await;
        let result = if remote_flags.settings.yomitoku_ocr_enabled {
            match fetch_image_payload(backend, &file_uuid, remote_flags.settings.ai_index_max_image_pixels)
                .await
            {
                Ok(payload) => {
                    let mut ocr = ocr_image_payload(
                        backend,
                        ocr_client,
                        &file_uuid,
                        &filename,
                        &payload.bytes,
                        &payload.mime,
                        &remote_flags.settings.ai_ocr_device,
                    )
                    .await;
                    ocr_ran = true;
                    // A failed OCR is retried (the queue's backoff; once out
                    // of attempts it reaches the parent as an error), instead
                    // of completing as an image without text (PA-170).
                    if let Some(failure) = ocr.failure.take() {
                        if let Err(error) = backend.fail_task(&task.id, &failure, true).await {
                            tracing::error!(task_id = task.id, %error, "RAG index worker failed to requeue a yomitoku task");
                        }
                        continue;
                    }
                    if let Some(warning) = payload.warning {
                        ocr.warnings.push(warning);
                    }
                    json!({
                        "text": ocr.text,
                        "provider": ocr.provider,
                        "device": ocr.device,
                        "warnings": ocr.warnings,
                        "duration_ms": ocr.duration_ms,
                    })
                }
                Err(()) => json!({
                    "text": "", "provider": "disabled", "device": "disabled",
                    "warnings": ["failed to fetch image payload"],
                }),
            }
        } else {
            json!({"text": "", "provider": "disabled", "device": "disabled", "warnings": []})
        };
        if let Err(error) = complete_child_for(backend, task, &result).await {
            tracing::error!(task_id = task.id, %error, "RAG index worker failed to report a yomitoku result");
        }
    }
    if ocr_ran {
        unload_ai_worker_models(ocr_client).await;
    }
}
