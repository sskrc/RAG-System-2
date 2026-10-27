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

#[derive(Debug, Clone)]
pub(super) struct CaptionModelSelection {
    pub(super) model: Option<String>,
    pub(super) warnings: Vec<String>,
}

/// The model that captions images this batch: the row the batch was
/// scheduled on (`active_caption`), else the first checked row
/// (llm-model-rows-2026-09-20.md).
pub(super) async fn select_caption_model(
    client: &AiServices,
    flags: &RemoteFlags,
) -> CaptionModelSelection {
    let Some(row) = flags
        .active_caption
        .clone()
        .or_else(|| flags.caption_candidates.first().cloned())
    else {
        return CaptionModelSelection {
            model: None,
            warnings: if flags.caption_candidates.is_empty() {
                vec!["no model row is checked for RAG index captions".to_string()]
            } else {
                Vec::new()
            },
        };
    };
    match caption_row_supports_images(client, &row).await {
        Ok(true) => CaptionModelSelection {
            model: Some(row.model.clone()),
            warnings: Vec::new(),
        },
        Ok(false) => CaptionModelSelection {
            model: None,
            warnings: vec![format!("{} does not support image input", row.label)],
        },
        Err(error) => CaptionModelSelection {
            model: None,
            warnings: vec![error],
        },
    }
}

/// Whether a caption row's model takes images
/// (`LlmClient::image_capability`: its server, pulling a missing Ollama model
/// first; a server that says nothing leaves it to the row, and a row checked
/// for captions takes them unless it says not). `Err` = the server could not
/// be asked.
pub(super) async fn caption_row_supports_images(
    client: &AiServices,
    row: &crate::common::config::LlmModel,
) -> Result<bool, String> {
    client.llm(row).image_capability(&client.models).await
}

/// Keep the candidates whose model takes images, in order; rows that do not
/// are logged and skipped so the batch never runs a text-only model.
pub(super) async fn vision_capable_caption_rows(
    client: &AiServices,
    rows: &[crate::common::config::LlmModel],
) -> Vec<crate::common::config::LlmModel> {
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        match caption_row_supports_images(client, row).await {
            Ok(true) => out.push(row.clone()),
            Ok(false) => tracing::warn!(
                model = row.model,
                url = row.url,
                "caption row skipped: the model does not accept images"
            ),
            Err(error) => tracing::warn!(model = row.model, url = row.url, %error, "caption row skipped"),
        }
    }
    out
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

/// Caption one image with the row this batch runs on.
pub(super) async fn analyze_image(
    client: &AiServices,
    flags: &RemoteFlags,
    model: &str,
    bytes: &[u8],
    context: &str,
    language: crate::common::language::Language,
) -> Result<String, String> {
    let Some(row) = flags
        .active_caption
        .as_ref()
        .or_else(|| flags.caption_candidates.iter().find(|row| row.model == model))
        .or_else(|| flags.caption_candidates.first())
    else {
        return Err("no model row is checked for RAG index captions".to_string());
    };
    // The bytes were re-encoded by prepare_indexable_image_bytes, so the
    // format is read off the payload rather than the file name.
    client
        .llm(row)
        .describe_image(
            &client.models,
            &build_image_caption_prompt(language, context),
            bytes,
            None,
            Duration::from_secs(DEFAULT_IMAGE_CAPTION_TIMEOUT_SECONDS),
        )
        .await
}

pub(super) async fn caption_image_payload(
    backend: &BackendClient,
    ollama_client: &AiServices,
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
        ollama_client,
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
                    remote_flags
                        .active_caption
                        .as_ref()
                        .map(|row| row.provider.as_str())
                        .unwrap_or("none"),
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

/// Evict whatever is resident on every endpoint of `group` (Ollama models
/// via keep_alive 0, service processes via their unload API).
/// Pause at an item boundary while a chat claims the group this batch
/// holds (`GroupTurn::yield_to_chat`): a chat turn only ever waits for the
/// item in flight. A batch with no group (captions with no row checked) has
/// nothing to hand over.
pub(super) async fn pause_for_interactive_gpu(flags: &RemoteFlags) {
    if let Some(turn) = &flags.turn {
        turn.yield_to_chat().await;
    }
}

/// Drop the AI worker's loaded models (Yomitoku etc.) immediately instead of
/// waiting for its idle unloader.
pub(super) async fn unload_ai_worker_models(ocr_client: &crate::common::ai_service_client::AiService) {
    let _ = ocr_client.unload(Duration::from_secs(60)).await;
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

/// Caption every claimed task while the vision model is resident, then let
/// its server go of its models (verified).
pub(super) async fn process_caption_batch(
    backend: &BackendClient,
    ollama_client: &AiServices,
    tasks: &[Task],
    remote_flags: &RemoteFlags,
) {
    let caption_selection = if remote_flags.settings.image_ai_processing_enabled {
        select_caption_model(ollama_client, remote_flags).await
    } else {
        CaptionModelSelection {
            model: None,
            warnings: Vec::new(),
        }
    };
    let captioner = remote_flags.active_caption.as_ref().map(|row| ollama_client.llm(row));
    // Clear anything resident (e.g. the chat model) before captioning.
    if let (Some(_), Some(captioner)) = (caption_selection.model.as_ref(), captioner.as_ref()) {
        captioner.server().release().await;
    }
    if let (Some(model), Some(row)) = (caption_selection.model.as_deref(), remote_flags.active_caption.as_ref()) {
        if row.reach() == crate::common::config::RowReach::HostedApi {
            // Every image and video frame in this batch leaves the machine
            // and is billed (openai-compatible-chat-provider-2026-09-19.md §10-3).
            tracing::warn!(
                items = tasks.len(),
                model,
                endpoint = %row.url,
                "caption batch is sending images to an external API"
            );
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
        // stored transcription (PA-93). Checked before the reachability probe
        // so a stored caption still completes while the model is down.
        if remote_flags.settings.image_ai_processing_enabled {
            if let Some(result) =
                reused_caption_result(backend, &file_uuid, &filename, path.as_deref(), &task.id, is_video)
                    .await
            {
                report_stage(backend, task, result).await;
                continue;
            }
        }
        // キャプション先がバッチ途中で落ちたら、残りは空結果で完了させず返す。
        if let (Some(_), Some(captioner)) = (caption_selection.model.as_ref(), captioner.as_ref()) {
            if !captioner.server().reachable(Duration::from_secs(5)).await {
                release_batch(backend, &tasks[index..], &format!("{} became unreachable", captioner.row().label)).await;
                return;
            }
        }
        let result = if let Some(model) = caption_selection.model.as_ref() {
            pause_for_interactive_gpu(remote_flags).await;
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
                        let (frame_units, frame_source) = build_video_frame_caption_units(
                            backend,
                            ollama_client,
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
                            ollama_client,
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
                            model: Some(model.clone()),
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
        let answers = async {
            match captioner.as_ref() {
                Some(captioner) => captioner.server().reachable(Duration::from_secs(5)).await,
                None => true,
            }
        };
        report_stage_unless_down(backend, task, result, answers).await;
    }

    if let (Some(_), Some(captioner)) = (caption_selection.model.as_ref(), captioner.as_ref()) {
        captioner.server().release().await;
    }
}

#[cfg(test)]
mod se62_tests {
    use super::*;
    use crate::common::http::{endless_server, AI_RESPONSE_MAX_BYTES, ERROR_BODY_MAX_BYTES};

    fn client() -> AiServices {
        AiServices::new(&crate::common::http::Clients::new(None, None).unwrap())
    }

    fn flags_on(url: &str) -> RemoteFlags {
        let rows = crate::common::config::parse_ai_endpoints(
            &json!([{"service": "ollama", "url": url, "group": "gpu1", "model": "se62", "caption": true}]).to_string(),
        );
        let row = crate::common::config::llm_models(&rows, &Default::default()).remove(0);
        RemoteFlags {
            settings: Default::default(),
            stages: Vec::new(),
            caption_candidates: vec![row.clone()],
            active_caption: Some(row),
            turn: None,
        }
    }

    async fn caption(client: &AiServices, url: &str) -> Result<String, String> {
        analyze_image(client, &flags_on(url), "se62", b"png", "ctx", crate::common::language::Language::Ja).await
    }

    /// SE-62: `/api/show` (twenty seconds) and the caption (three minutes)
    /// read what Ollama answers up to a limit, and what it answers to a
    /// failed request for its message only.
    #[tokio::test]
    async fn an_endless_ollama_reply_is_cut_at_the_limit() {
        let client = client();

        let server = endless_server::serve().await;
        let error = endless_server::within(caption(&client, &server.url)).await.unwrap_err();
        assert!(error.contains("larger than"), "{error}");
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);

        // The model is there (a short answer to `/api/show`); the caption's
        // reply is the one that does not end.
        let server = endless_server::serve_answering("POST /api/show", "{\"capabilities\":[\"vision\"]}").await;
        let error = endless_server::within(caption(&client, &server.url)).await.unwrap_err();
        assert!(error.contains("larger than"), "{error}");
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);

        for status in ["500 Internal Server Error", "502 Bad Gateway"] {
            let server = endless_server::serve_with_status(status).await;
            let error = endless_server::within(caption(&client, &server.url)).await.unwrap_err();
            assert!(error.starts_with("ollama show failed for se62: HTTP 5"), "{error}");
            server.assert_read_at_most(ERROR_BODY_MAX_BYTES);
        }
        // A caption that fails with a body that does not end.
        let server = endless_server::serve_answering_with_status(
            "500 Internal Server Error",
            "POST /api/show",
            "{\"capabilities\":[\"vision\"]}",
        )
        .await;
        let error = endless_server::within(caption(&client, &server.url)).await.unwrap_err();
        assert!(error.starts_with("ollama vision request failed: HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);
    }

    /// SE-62: a reply within the limit is read as before; a missing model
    /// with no backend to pull it is said so.
    #[tokio::test]
    async fn an_ollama_reply_within_the_limit_is_read_as_before() {
        let app = axum::Router::new().fallback(|uri: axum::http::Uri| async move {
            match uri.path() {
                "/api/show" => (axum::http::StatusCode::OK, "{\"capabilities\":[\"vision\"]}"),
                _ => (axum::http::StatusCode::OK, "{\"message\":{\"content\":\" a cat \"}}"),
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = client();
        assert_eq!(caption(&client, &format!("http://{addr}")).await.unwrap(), "a cat");

        let missing = axum::Router::new().fallback(|| async { (axum::http::StatusCode::NOT_FOUND, "{\"error\":\"model not found\"}") });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, missing).await.unwrap() });
        let row = flags_on(&format!("http://{addr}")).active_caption.unwrap();
        let error = caption_row_supports_images(&client, &row).await.unwrap_err();
        assert!(error.contains("no backend to pull it"), "{error}");
    }
}
