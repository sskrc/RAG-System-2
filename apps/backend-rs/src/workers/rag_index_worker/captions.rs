//! The image captions of the RAG index, on the LLM row each batch runs on
//! (`common::llm`).
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

pub(super) fn build_image_analysis_context(filename: &str, media_metadata: Option<&Value>) -> String {
    let mut lines = vec![format!("name={filename}")];
    let Some(metadata) = media_metadata.and_then(Value::as_object) else {
        return lines.join("; ");
    };

    for (key, label) in [
        ("captured_at", "captured_at"),
        ("place_label", "place"),
        ("full_address", "address"),
        ("postal_code", "postal_code"),
        ("camera_make", "camera_make"),
        ("camera_model", "camera_model"),
        ("lens_model", "lens"),
        ("iso", "iso"),
        ("f_number", "f_number"),
        ("exposure_time", "exposure_time"),
        ("focal_length", "focal_length"),
        ("orientation", "orientation"),
    ] {
        let value = metadata
            .get(key)
            .and_then(Value::as_str)
            .map(normalize_whitespace)
            .unwrap_or_default();
        if !value.is_empty() {
            lines.push(format!("{label}={value}"));
        }
    }

    let width = metadata.get("width").and_then(Value::as_u64);
    let height = metadata.get("height").and_then(Value::as_u64);
    if let (Some(width), Some(height)) = (width, height) {
        lines.push(format!("dimensions={width}x{height}"));
    }

    lines.join("; ")
}

/// The row a batch captions with, as the router has it (the row of the
/// window the batch works under).
#[derive(Debug, Clone)]
pub(super) struct ActiveCaption {
    /// The router's row: what a call under the window names.
    pub(super) row: String,
    /// The row's model, for the record of what captioned.
    pub(super) model: String,
    /// A hosted API: what is sent to it leaves the network and is billed.
    pub(super) external: bool,
}

#[derive(Debug, Clone)]
pub(super) struct CaptionModelSelection {
    pub(super) model: Option<String>,
    pub(super) warnings: Vec<String>,
}

/// The model that captions images this batch: the row of the window it was
/// given (`active_caption`). With none, and the captions on, the batch reports
/// nothing and the work waits; with the captions turned off, the index goes on
/// without them (llm-model-rows-2026-09-20.md).
pub(super) fn select_caption_model(flags: &RemoteFlags) -> CaptionModelSelection {
    match &flags.active_caption {
        Some(active) => CaptionModelSelection { model: Some(active.row.clone()), warnings: Vec::new() },
        None => CaptionModelSelection {
            model: None,
            warnings: if crate::workers::rag_index_state::captions_off(&flags.settings) { vec!["no model is assigned to the RAG index captions".to_string()] } else { Vec::new() },
        },
    }
}

pub(super) fn build_image_caption_prompt(language: crate::common::language::Language, context: &str) -> String {
    use crate::common::language::Language;
    let context = trim_text_for_prompt(context, 400);
    match language {
        Language::Ja => format!(
            "あなたは非公開RAGのために画像を索引化しています。見えている事実だけを述べ、足りない情報は推測しないでください。出力は必ず日本語で、以下を簡潔にまとめてください。\n1) 全体説明\n2) 重要な可視テキスト\n3) 検索に役立つ物体やUI要素\n4) この画像を探す人が使いそうな検索キーワード(5〜10個。同義語・言い換え・上位概念を含める)\n\nファイル情報: {context}"
        ),
        Language::En => format!(
            "You are indexing an image for a private RAG system. State only what is visible and do not guess missing information. Respond in English and cover the following concisely:\n1) Overall description\n2) Important visible text\n3) Objects or UI elements useful for search\n4) 5-10 search keywords someone might use to find this image (include synonyms, paraphrases, and broader terms)\n\nFile info: {context}"
        ),
    }
}

/// `call`, given up after `limit`: a router that does not answer in time is one that is away.
pub(super) async fn within<T>(limit: Duration, what: &str, call: impl std::future::Future<Output = Result<T, ai_router_client::Error>>) -> Result<T, ai_router_client::Error> {
    tokio::time::timeout(limit, call).await.unwrap_or_else(|_| Err(ai_router_client::Error::Unreachable(format!("no answer to {what} in time"))))
}

/// Caption one image with the row the batch's window holds.
pub(super) async fn analyze_image(
    flags: &RemoteFlags,
    model: &str,
    bytes: &[u8],
    context: &str,
    language: crate::common::language::Language,
) -> Result<String, String> {
    use base64::Engine;
    let (Some(router), Some(turn)) = (&flags.router, &flags.turn) else {
        return Err("no window to caption under".to_string());
    };
    // The bytes were re-encoded by prepare_indexable_image_bytes, so the
    // format is read off the payload rather than the file name.
    let image = base64::engine::general_purpose::STANDARD.encode(bytes);
    let messages = vec![json!({
        "role": "user",
        "content": [
            { "type": "text", "text": build_image_caption_prompt(language, context) },
            ai_contract::image_message::image_part(ai_contract::image_message::guess_image_mime(&image), &image),
        ],
    })];
    // The model's own way of thinking (a thinking model that leaves its answer empty is a failed caption).
    let options = turn.options();
    let ask = || within(Duration::from_secs(DEFAULT_IMAGE_CAPTION_TIMEOUT_SECONDS), "the caption", router.chat(model, &messages, true, None, &options));
    match crate::services::index_router::with_a_place(|| turn.must_stop(), ask).await {
        Ok(text) if !text.trim().is_empty() => Ok(text),
        Ok(_) => Err("AI-Router's vision response contained no caption text".to_string()),
        Err(error) => Err(error.to_string()),
    }
}

pub(super) async fn caption_image_payload(
    backend: &BackendClient,
    file_uuid: &str,
    filename: &str,
    path: Option<&str>,
    task_id: &str,
    remote_flags: &RemoteFlags,
    media_metadata: Option<&Value>,
    model: &str,
    payload: &[u8],
) -> (String, Vec<String>, bool) {
    let analysis_context = build_image_analysis_context(filename, media_metadata);
    let mut caption_text = String::new();
    let mut caption_warnings = Vec::new();
    let caption_started_at = Instant::now();
    let mut failed = false;
    match analyze_image(
        remote_flags,
        model,
        payload,
        &analysis_context,
        remote_flags.settings.default_language,
    )
    .await
    {
        Ok(text) => {
            caption_text = normalize_whitespace(&text);
            log_index_event(
                backend,
                "CAPTION",
                Some(file_uuid),
                Some(filename),
                path,
                Some(task_id),
                Some("caption"),
                0,
                Some(&format!(
                    "duration_ms={}; provider={}; model={}; caption_chars={}",
                    elapsed_ms(&caption_started_at),
                    if remote_flags.active_caption.is_some() { "ai-router" } else { "none" },
                    model,
                    caption_text.chars().count()
                )),
            )
            .await;
        }
        Err(error) => {
            failed = true;
            let duration_ms = elapsed_ms(&caption_started_at);
            caption_warnings.push(error.clone());
            log_index_event(
                backend,
                "CAPTION",
                Some(file_uuid),
                Some(filename),
                path,
                Some(task_id),
                Some("caption"),
                1,
                Some(&format!("duration_ms={duration_ms}; error={error}")),
            )
            .await;
        }
    }
    // The third value: the model call failed, which is not "no caption".
    (caption_text, caption_warnings, failed)
}

/// Whether the batch stops at this item boundary: the router asked its window
/// back (a chat, or a job a person waits for, needs the room), so what is not
/// begun goes back to the queue. A chat only ever waits for the item in
/// flight. A batch with no window (captions with no row checked) has nothing
/// to hand over.
pub(super) fn must_stop(flags: &RemoteFlags) -> bool {
    flags.turn.as_ref().is_some_and(|turn| turn.must_stop())
}

/// Give `tasks`, which were not begun, back to the queue at once: the window
/// was asked back, and they go first when the next one is given.
pub(super) async fn release_for_the_window(backend: &BackendClient, tasks: &[Task]) {
    crate::workers::stage_batch::release_unfinished(backend, tasks, "AI-Router asked the window back").await;
}

/// The result this caption child would report, rebuilt from the captions
/// the RDB already holds for the file's current bytes (PA-93). `None` means
/// there is nothing fresh to replay and the model has to run.
///
/// `caption_reused` tells phase 2 not to write the captions back: they are
/// already stored under this same fingerprint.
async fn reused_caption_result(
    backend: &BackendClient,
    file_uuid: &str,
    filename: &str,
    path: Option<&str>,
    task_id: &str,
    is_video: bool,
) -> Option<StageOutput> {
    let (result, stage, detail) = if is_video {
        let (frame_source, units) = reusable_frame_captions(backend, file_uuid).await?;
        let detail = format!("reused {} stored frame caption(s) (content unchanged)", units.len());
        (
            StageOutput::FrameCaptions(FrameCaptions {
                frame_units: units,
                frame_source: Some(frame_source),
                reused: true,
                ..Default::default()
            }),
            "VIDEO_FRAME",
            detail,
        )
    } else {
        let stored = reusable_image_caption(backend, file_uuid).await?;
        let detail = format!(
            "reused the stored image caption (content unchanged); caption_chars={}",
            stored.caption_text.chars().count()
        );
        (
            StageOutput::ImageCaption(ImageCaption {
                model: Some(stored.caption_model),
                text: stored.caption_text,
                reused: true,
                ..Default::default()
            }),
            "ANALYZE",
            detail,
        )
    };
    log_index_event(
        backend,
        stage,
        Some(file_uuid),
        Some(filename),
        path,
        Some(task_id),
        Some("analyze"),
        0,
        Some(&detail),
    )
    .await;
    Some(result)
}

/// Caption every claimed task under the window (the router holds the vision
/// model loaded for it, for as long as nobody more urgent needs the room).
pub(super) async fn process_caption_batch(backend: &BackendClient, tasks: &[Task], remote_flags: &RemoteFlags) {
    let caption_selection = if remote_flags.settings.image_ai_processing_enabled {
        select_caption_model(remote_flags)
    } else {
        CaptionModelSelection { model: None, warnings: Vec::new() }
    };
    if let (Some(model), Some(active)) = (caption_selection.model.as_deref(), remote_flags.active_caption.as_ref()) {
        if active.external {
            // Every image and video frame in this batch leaves the machine
            // and is billed (openai-compatible-chat-provider-2026-09-19.md §10-3).
            tracing::warn!(items = tasks.len(), model, "caption batch is sending images to an external API");
        }
    }

    for (index, task) in tasks.iter().enumerate() {
        let Some(staged) = stage_payload(backend, task).await else {
            continue;
        };
        let is_video = staged.media == StageMedia::Video;
        let (file_uuid, filename, path) = (staged.file.uuid, staged.file.filename, Some(staged.file.path));
        // The captions already in the RDB describe these bytes: replay them
        // instead of running the model, the way the whisper child replays a
        // stored transcription (PA-93). Checked before the window is asked, so
        // a stored caption still completes while the model is away.
        if remote_flags.settings.image_ai_processing_enabled {
            if let Some(result) =
                reused_caption_result(backend, &file_uuid, &filename, path.as_deref(), &task.id, is_video)
                    .await
            {
                report_stage(backend, task, result).await;
                continue;
            }
        }
        // The window was asked back: the rest is not begun, and goes back.
        if caption_selection.model.is_some() && must_stop(remote_flags) {
            release_for_the_window(backend, &tasks[index..]).await;
            return;
        }
        let result = if let Some(model) = caption_selection.model.as_ref() {
            let media_metadata = backend.get_media_metadata(&file_uuid).await.unwrap_or(None);
            if is_video {
                let ext = file_ext_lower(&filename);
                let suffix = if ext.is_empty() {
                    ".bin".to_string()
                } else {
                    format!(".{ext}")
                };
                match backend
                    .download_to_temp(
                        &format!("files/{file_uuid}"),
                        &suffix,
                        Duration::from_secs(300),
                    )
                    .await
                {
                    Ok(Some(temp_path)) => {
                        let (frame_units, frame_source, interrupted) = build_video_frame_caption_units(
                            backend,
                            temp_path.path(),
                            &file_uuid,
                            &filename,
                            path.as_deref(),
                            &task.id,
                            remote_flags,
                            media_metadata.as_ref(),
                            &caption_selection,
                        )
                        .await;
                        drop(temp_path);
                        // A video the window was asked back in the middle of is
                        // left whole, and captioned again: half a video's
                        // frames are not what its index is made of.
                        if interrupted {
                            release_for_the_window(backend, &tasks[index..]).await;
                            return;
                        }
                        StageOutput::FrameCaptions(FrameCaptions {
                            frame_source: (!frame_units.is_empty()).then_some(frame_source),
                            frame_units,
                            selection_warnings: caption_selection.warnings.clone(),
                            ..Default::default()
                        })
                    }
                    _ => StageOutput::FrameCaptions(FrameCaptions {
                        selection_warnings: caption_selection.warnings.clone(),
                        failure: Some("failed to download video for frame captioning".to_string()),
                        ..Default::default()
                    }),
                }
            } else {
                match fetch_image_payload(
                    backend,
                    &file_uuid,
                    remote_flags.settings.ai_index_max_image_pixels,
                )
                .await
                {
                    Ok(payload) => {
                        let (caption_text, mut caption_warnings, caption_failed) = caption_image_payload(
                            backend,
                            &file_uuid,
                            &filename,
                            path.as_deref(),
                            &task.id,
                            remote_flags,
                            media_metadata.as_ref(),
                            model,
                            &payload.bytes,
                        )
                        .await;
                        // What the model call said when it failed is its
                        // last warning.
                        let failure = caption_failed.then(|| {
                            caption_warnings.last().cloned().unwrap_or_else(|| "the caption model call failed".to_string())
                        });
                        if let Some(warning) = payload.warning {
                            caption_warnings.push(warning);
                        }
                        StageOutput::ImageCaption(ImageCaption {
                            model: Some(remote_flags.active_caption.as_ref().map_or_else(|| model.clone(), |active| active.model.clone())),
                            text: caption_text,
                            warnings: caption_warnings,
                            selection_warnings: caption_selection.warnings.clone(),
                            reused: false,
                            failure,
                        })
                    }
                    Err(()) => StageOutput::ImageCaption(ImageCaption {
                        model: Some(model.clone()),
                        selection_warnings: caption_selection.warnings.clone(),
                        failure: Some("failed to fetch image payload".to_string()),
                        ..Default::default()
                    }),
                }
            }
        } else if is_video {
            StageOutput::FrameCaptions(FrameCaptions { selection_warnings: caption_selection.warnings.clone(), ..Default::default() })
        } else {
            StageOutput::ImageCaption(ImageCaption { selection_warnings: caption_selection.warnings.clone(), ..Default::default() })
        };
        // A call that failed while the router or its model is away is tried
        // again without being counted (`report_stage_unless_down`).
        report_stage_unless_down(backend, task, result, router_answers(remote_flags, ai_contract::ai_services::ServiceKind::Llm)).await;
    }
}
