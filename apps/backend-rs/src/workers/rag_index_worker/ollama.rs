//! Ollama model management and the image captioning that uses it.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

pub(super) fn ollama_values_include_vision(values: Option<&Value>) -> bool {
    match values {
        Some(Value::Array(items)) => items.iter().any(|value| {
            value
                .as_str()
                .map(|text| text.trim().eq_ignore_ascii_case("vision"))
                .unwrap_or(false)
        }),
        Some(Value::String(text)) => text.trim().eq_ignore_ascii_case("vision"),
        _ => false,
    }
}

pub(super) fn ollama_show_response_supports_images(show_data: &Value) -> bool {
    let Some(obj) = show_data.as_object() else {
        return false;
    };

    if obj
        .get("projector_info")
        .and_then(Value::as_object)
        .map(|projector| !projector.is_empty())
        .unwrap_or(false)
    {
        return true;
    }
    if ollama_values_include_vision(obj.get("capabilities")) {
        return true;
    }
    if let Some(details) = obj.get("details").and_then(Value::as_object) {
        if details
            .get("projector_info")
            .and_then(Value::as_object)
            .map(|projector| !projector.is_empty())
            .unwrap_or(false)
        {
            return true;
        }
        if ollama_values_include_vision(details.get("capabilities")) {
            return true;
        }
    }
    if let Some(model_info) = obj.get("model_info").and_then(Value::as_object) {
        for (key, value) in model_info {
            let key_text = key.to_ascii_lowercase();
            if key_text.contains("projector") || key_text.contains("vision") {
                return true;
            }
            if value
                .as_str()
                .map(|text| text.to_ascii_lowercase().contains("vision"))
                .unwrap_or(false)
            {
                return true;
            }
        }
    }
    false
}

pub(super) async fn ollama_show_model(
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> Result<Option<Value>, String> {
    let response = client
        .post(format!("{}/api/show", base_url.trim_end_matches('/')))
        .json(&json!({
            "model": model,
            "verbose": false,
        }))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let status = response.status();
    if status.is_success() {
        // Every read of what Ollama answers is up to a limit (SE-62): the
        // wait is twenty seconds here, half an hour for the pull.
        let payload = crate::common::http::read_json_capped(response, crate::common::http::AI_RESPONSE_MAX_BYTES)
            .await
            .map_err(|error| format!("ollama show failed for {model}: {error}"))?;
        return Ok(Some(payload));
    }

    let body = crate::common::http::read_error_body(response).await;
    if status == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    Err(format!(
        "ollama show failed for {model}: HTTP {status}: {body}"
    ))
}

pub(super) async fn ollama_pull_model(
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> Result<(), String> {
    tracing::info!(model, "Ollama model is missing; pulling it");
    let response = client
        .post(format!("{}/api/pull", base_url.trim_end_matches('/')))
        .json(&json!({
            "model": model,
            "stream": false,
        }))
        .timeout(Duration::from_secs(DEFAULT_OLLAMA_PULL_TIMEOUT_SECONDS))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let status = response.status();
    if !status.is_success() {
        let body = crate::common::http::read_error_body(response).await;
        return Err(format!(
            "ollama pull failed for {model}: HTTP {status}: {body}"
        ));
    }

    // `stream: false` answers with one status object (`{"status":"success"}`,
    // or an error): a few bytes, so the limit is the status one.
    let body = crate::common::http::read_text_capped(response, crate::common::http::AI_STATUS_MAX_BYTES)
        .await
        .map_err(|error| format!("ollama pull failed for {model}: {error}"))?;
    if let Ok(payload) = serde_json::from_str::<Value>(&body) {
        if let Some(error) = payload.get("error").and_then(Value::as_str) {
            return Err(format!("ollama pull failed for {model}: {error}"));
        }
    }

    tracing::info!(model, "Ollama model is ready");
    Ok(())
}

/// `ollama_show_model` with a short cache. The chat loop asked `/api/show`
/// for the same model on every agent step (up to 40 per turn) and the index
/// worker once per captioned image or video frame; the answer does not
/// change within a batch (efficiency-fixes-2026-09-19.md 段 6).
pub(super) async fn ensure_ollama_model_available(
    client: &AiServices,
    base_url: &str,
    model: &str,
) -> Result<Value, String> {
    const TTL: std::time::Duration = std::time::Duration::from_secs(60);
    let cache = &client.shows;
    let key = (
        base_url.trim().trim_end_matches('/').to_string(),
        model.trim().to_string(),
    );
    if let Ok(cache) = cache.lock() {
        if let Some((at, payload)) = cache.get(&key) {
            if at.elapsed() < TTL {
                return Ok(payload.clone());
            }
        }
    }
    let payload = ensure_ollama_model_available_uncached(client, base_url, model).await?;
    if let Ok(mut cache) = cache.lock() {
        if cache.len() > 64 {
            cache.retain(|_, (at, _)| at.elapsed() < TTL);
        }
        cache.insert(key, (std::time::Instant::now(), payload.clone()));
    }
    Ok(payload)
}

async fn ensure_ollama_model_available_uncached(
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> Result<Value, String> {
    match ollama_show_model(client, base_url, model).await? {
        Some(payload) => Ok(payload),
        None => {
            ollama_pull_model(client, base_url, model).await?;
            ollama_show_model(client, base_url, model)
                .await?
                .ok_or_else(|| format!("Ollama model was pulled but is still unavailable: {model}"))
        }
    }
}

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
            warnings: vec![format!(
                "{} model does not support image input: {}",
                row.provider.as_str(),
                row.model
            )],
        },
        Err(error) => CaptionModelSelection {
            model: None,
            warnings: vec![error],
        },
    }
}

/// Whether a caption row's model takes images. Ollama answers from
/// `/api/show` (pulling the model if missing); llama-server from `/props`;
/// a hosted API has no probe, so the row is trusted and a failure surfaces
/// as a caption warning. `Err` = the server could not be asked.
pub(super) async fn caption_row_supports_images(
    client: &AiServices,
    row: &crate::common::config::LlmModel,
) -> Result<bool, String> {
    match row.provider {
        crate::common::config::LlmProvider::Ollama => {
            let show = ensure_ollama_model_available(client, &row.url, &row.model).await?;
            Ok(ollama_show_response_supports_images(&show))
        }
        crate::common::config::LlmProvider::OpenAi => {
            use crate::common::openai_compat as oai;
            let endpoint = openai_endpoint_for(row);
            let props = oai::llama_server_props(&client.external, &endpoint, Duration::from_secs(5)).await;
            Ok(props
                .as_ref()
                .and_then(oai::props_supports_vision)
                .unwrap_or(true))
        }
    }
}

fn openai_endpoint_for(row: &crate::common::config::LlmModel) -> crate::common::openai_compat::Endpoint {
    crate::common::openai_compat::Endpoint {
        base_url: row.url.trim_end_matches('/').to_string(),
        api_key: row.api_key.clone(),
    }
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
    match row.provider {
        crate::common::config::LlmProvider::Ollama => {
            analyze_image_with_ollama(client, &row.url, model, bytes, context, language).await
        }
        crate::common::config::LlmProvider::OpenAi => {
            use crate::common::openai_compat as oai;
            let prompt = build_image_caption_prompt(language, context);
            let image_b64 = BASE64_STANDARD.encode(bytes);
            // The bytes were re-encoded by prepare_indexable_image_bytes, so
            // the format is read off the payload rather than the file name.
            let mime = oai::guess_image_mime(&image_b64);
            oai::caption_image(
                &client.external,
                &openai_endpoint_for(row),
                model,
                row.temperature,
                &prompt,
                mime,
                &image_b64,
                Duration::from_secs(DEFAULT_IMAGE_CAPTION_TIMEOUT_SECONDS),
            )
            .await
        }
    }
}

pub(super) async fn analyze_image_with_ollama(
    client: &AiServices,
    base_url: &str,
    model: &str,
    bytes: &[u8],
    context: &str,
    language: crate::common::language::Language,
) -> Result<String, String> {
    ensure_ollama_model_available(client, base_url, model).await?;
    let prompt = build_image_caption_prompt(language, context);
    let image_b64 = BASE64_STANDARD.encode(bytes);
    let body = json!({
        "model": model,
        "messages": [{
            "role": "user",
            "content": prompt,
            "images": [image_b64],
        }],
        "stream": false,
        // Let Ollama decide the default thinking behavior for the model.
        // This avoids forcing thinking on vision models like llava that do not support it.
        "options": {
            "temperature": 0.2
        }
    });
    let response = client
        .post(format!("{}/api/chat", base_url.trim_end_matches('/')))
        .json(&body)
        .timeout(Duration::from_secs(DEFAULT_IMAGE_CAPTION_TIMEOUT_SECONDS))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let status = response.status();
    if !status.is_success() {
        let body = crate::common::http::read_error_body(response).await;
        return Err(format!(
            "ollama vision request failed: HTTP {status}: {body}"
        ));
    }
    let payload = crate::common::http::read_json_capped(response, crate::common::http::AI_RESPONSE_MAX_BYTES)
        .await
        .map_err(|error| format!("ollama vision request failed: {error}"))?;
    let text = payload
        .get("message")
        .and_then(Value::as_object)
        .and_then(|message| message.get("content"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let thinking = payload
        .get("message")
        .and_then(Value::as_object)
        .and_then(|message| message.get("thinking"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    if !text.is_empty() {
        return Ok(text);
    }
    if !thinking.is_empty() {
        return Ok(thinking);
    }
    Err("ollama vision response contained no caption text".to_string())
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
pub(super) async fn unload_group_endpoints(http: &reqwest::Client, flags: &RemoteFlags, group: &str) {
    let endpoints = flags.settings.ai_endpoints.clone();
    crate::common::gpu_group::unload_group_endpoints(http, &endpoints, group, &[]).await;
}

/// Pause at an item boundary while AI chat holds the priority claim for the
/// group this batch is running on.
///
/// Called between batch items so an interactive chat turn only ever waits
/// for the single in-flight item. When pausing (and again when resuming,
/// because the chat model is then resident), every endpoint in the group is
/// evicted so models never overlap on the resource.
pub(super) async fn pause_for_interactive_gpu(
    backend: &BackendClient,
    http: &reqwest::Client,
    flags: &RemoteFlags,
) {
    if !flags.active_group_is_local_resource {
        // A hosted API: there is no GPU to hand over to the chat turn.
        return;
    }
    let group = flags.active_group.as_str();
    let ask = |wait_seconds| PriorityQuery { group: group.to_string(), wait_seconds };
    if !backend.gpu_priority(&ask(0)).await.unwrap_or(false) {
        return;
    }
    tracing::info!(group, "index batch pausing: AI chat holds priority");
    unload_group_endpoints(http, flags, group).await;
    // Mark this holder as yielded so the chat UI knows the resource is free
    // even though the batch slot is still held for the resume. The mark is
    // renewed each time the wait for the priority to end runs out.
    let yielded = |yielded| GpuYieldRequest {
        group: group.to_string(),
        holder: worker_identity().to_string(),
        yielded,
        lease_seconds: YIELD_MARK_SECONDS,
    };
    loop {
        let _ = backend.set_gpu_yield(&yielded(true)).await;
        match backend.gpu_priority(&ask(crate::services::task_queue::protocol::MAX_WAIT_SECONDS)).await {
            Ok(true) => continue,
            Ok(false) => break,
            Err(error) => {
                tracing::warn!(group, %error, "index batch could not ask about the chat's priority");
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    }
    let _ = backend.set_gpu_yield(&yielded(false)).await;
    unload_group_endpoints(http, flags, group).await;
    tracing::info!(group, "index batch resuming: priority released");
}

/// How long a yield mark lasts unless renewed: longer than one wait for the
/// priority to end.
const YIELD_MARK_SECONDS: u64 = 120;

pub(super) use crate::common::gpu_group::unload_all_ollama_models;

/// Drop the AI worker's loaded models (Yomitoku etc.) immediately instead of
/// waiting for its idle unloader.
pub(super) async fn unload_ai_worker_models(ocr_client: &BackendClient) {
    let _ = ocr_client
        .post_json_value("api/ai/unload", &json!({}), Duration::from_secs(60))
        .await;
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
        let units = reusable_frame_captions(backend, file_uuid).await?;
        let detail = format!("reused {} stored frame caption(s) (content unchanged)", units.len());
        (
            StageOutput::FrameCaptions(FrameCaptions { frame_units: units, reused: true, ..Default::default() }),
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

/// Caption every claimed ollama task while the vision model is resident,
/// then unload Ollama entirely (verified).
pub(super) async fn process_ollama_batch(
    backend: &BackendClient,
    ollama_client: &AiServices,
    tasks: &[Task],
    remote_flags: &RemoteFlags,
) {
    use crate::common::config::LlmProvider;
    let caption_selection = if remote_flags.settings.image_ai_processing_enabled {
        select_caption_model(ollama_client, remote_flags).await
    } else {
        CaptionModelSelection {
            model: None,
            warnings: Vec::new(),
        }
    };
    let active_row = remote_flags.active_caption.clone();
    let captions_on_ollama = active_row
        .as_ref()
        .is_some_and(|row| row.provider == LlmProvider::Ollama);
    let caption_service = active_row
        .as_ref()
        .map(|row| row.provider.service())
        .unwrap_or("ollama");
    let caption_base_url = active_row
        .as_ref()
        .map(|row| row.url.clone())
        .unwrap_or_default();
    // Clear anything resident (e.g. the chat model) before captioning.
    if caption_selection.model.is_some() && captions_on_ollama {
        unload_all_ollama_models(ollama_client, &caption_base_url).await;
    }
    if let (Some(model), Some(row)) = (caption_selection.model.as_deref(), active_row.as_ref()) {
        if !captions_on_ollama && openai_endpoint_for(row).looks_remote() {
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
        if caption_selection.model.is_some()
            && !service_reachable(
                ollama_client,
                caption_service,
                &caption_base_url,
            )
            .await
        {
            release_batch(
                backend,
                &tasks[index..],
                &format!("{caption_service} became unreachable"),
            )
            .await;
            return;
        }
        let result = if let Some(model) = caption_selection.model.as_ref() {
            pause_for_interactive_gpu(backend, ollama_client, remote_flags).await;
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
                        let frame_units = build_video_frame_caption_units(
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
        report_stage(backend, task, result).await;
    }

    if caption_selection.model.is_some() && captions_on_ollama {
        unload_all_ollama_models(ollama_client, &caption_base_url).await;
    }
}

#[cfg(test)]
mod se62_tests {
    use super::*;
    use crate::common::http::{endless_server, AI_RESPONSE_MAX_BYTES, AI_STATUS_MAX_BYTES, ERROR_BODY_MAX_BYTES};

    fn client() -> AiServices {
        AiServices::new(&crate::common::http::Clients::new(None, None).unwrap())
    }

    /// SE-62: `/api/show` (twenty seconds), the pull (half an hour) and the
    /// caption (three minutes) read what Ollama answers up to a limit, and
    /// what it answers to a failed request for its message only.
    #[tokio::test]
    async fn an_endless_ollama_reply_is_cut_at_the_limit() {
        let client = client();

        let server = endless_server::serve().await;
        let error = endless_server::within(ollama_show_model(&client, &server.url, "m")).await.unwrap_err();
        assert!(error.contains("larger than"), "{error}");
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);

        let server = endless_server::serve().await;
        let error = endless_server::within(ollama_pull_model(&client, &server.url, "m")).await.unwrap_err();
        assert!(error.contains("larger than"), "{error}");
        server.assert_read_at_most(AI_STATUS_MAX_BYTES);

        // The model is there (a short answer to `/api/show`); the caption's
        // reply is the one that does not end.
        let server = endless_server::serve_answering("POST /api/show", "{\"capabilities\":[\"vision\"]}").await;
        let error = endless_server::within(analyze_image_with_ollama(&client, &server.url, "se62", b"png", "ctx", crate::common::language::Language::Ja))
            .await
            .unwrap_err();
        assert!(error.contains("larger than"), "{error}");
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);

        for status in ["500 Internal Server Error", "502 Bad Gateway"] {
            let server = endless_server::serve_with_status(status).await;
            let error = endless_server::within(ollama_show_model(&client, &server.url, "m")).await.unwrap_err();
            assert!(error.starts_with("ollama show failed for m: HTTP 5"), "{error}");
            server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

            let server = endless_server::serve_with_status(status).await;
            let error = endless_server::within(ollama_pull_model(&client, &server.url, "m")).await.unwrap_err();
            assert!(error.starts_with("ollama pull failed for m: HTTP 5"), "{error}");
            server.assert_read_at_most(ERROR_BODY_MAX_BYTES);
        }
        // A caption that fails with a body that does not end.
        let server = endless_server::serve_answering_with_status(
            "500 Internal Server Error",
            "POST /api/show",
            "{\"capabilities\":[\"vision\"]}",
        )
        .await;
        let error = endless_server::within(analyze_image_with_ollama(&client, &server.url, "se62", b"png", "ctx", crate::common::language::Language::Ja))
            .await
            .unwrap_err();
        assert!(error.starts_with("ollama vision request failed: HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);
    }

    /// SE-62: a reply within the limit is read as before.
    #[tokio::test]
    async fn an_ollama_reply_within_the_limit_is_read_as_before() {
        let app = axum::Router::new().fallback(|uri: axum::http::Uri| async move {
            match uri.path() {
                "/api/show" => (axum::http::StatusCode::OK, "{\"capabilities\":[\"vision\"]}"),
                "/api/pull" => (axum::http::StatusCode::OK, "{\"error\":\"no such model\"}"),
                _ => (axum::http::StatusCode::OK, "{\"message\":{\"content\":\" a cat \"}}"),
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let url = format!("http://{addr}");
        let client = client();

        let shown = ollama_show_model(&client, &url, "m").await.unwrap().unwrap();
        assert_eq!(shown["capabilities"][0], "vision");
        let error = ollama_pull_model(&client, &url, "m").await.unwrap_err();
        assert_eq!(error, "ollama pull failed for m: no such model");
        let caption = analyze_image_with_ollama(&client, &url, "se62-within", b"png", "ctx", crate::common::language::Language::Ja).await.unwrap();
        assert_eq!(caption, "a cat");
    }
}
