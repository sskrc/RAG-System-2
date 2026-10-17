use super::*;

fn ollama_values_include_vision(values: Option<&Value>) -> bool {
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

/// The model's own context length from an `/api/show` payload.
///
/// Ollama reports it in `model_info` under an architecture-prefixed key
/// (`qwen2.context_length`, `llama.context_length`, ...), so match on the
/// suffix rather than enumerating architectures.
pub(super) fn ollama_show_response_context_length(show_data: &Value) -> Option<usize> {
    let info = show_data
        .get("model_info")
        .or_else(|| show_data.get("details").and_then(|d| d.get("model_info")))
        .and_then(Value::as_object)?;
    info.iter()
        .filter(|(key, _)| key.ends_with(".context_length") || *key == "context_length")
        .filter_map(|(_, value)| value.as_u64())
        .max()
        .map(|value| value as usize)
}

/// Token accounting from a `/api/chat` reply: the `done` chunk carries
/// `prompt_eval_count` (everything the model read) and `eval_count` (what it
/// wrote). `num_ctx` is the window we asked for on this very request, so it
/// is the honest denominator even when the model could hold more
/// (chat-context-gauge-2026-09-22.md).
pub(super) fn ollama_usage(chunk: &Value, num_ctx: usize) -> Option<ContextUsage> {
    let prompt_tokens = chunk.get("prompt_eval_count").and_then(Value::as_u64)?;
    Some(ContextUsage {
        prompt_tokens,
        completion_tokens: chunk
            .get("eval_count")
            .and_then(Value::as_u64)
            .unwrap_or(0),
        context_length: Some(num_ctx as u64),
    })
}

/// What to pass as `num_ctx` for `model`, given its `/api/show` payload.
pub(super) fn resolve_num_ctx(cfg: &OllamaConfig, show: &Value) -> usize {
    if !cfg.num_ctx_auto {
        return cfg.num_ctx;
    }
    let (min, max) = super::config::ollama_chat_num_ctx_bounds();
    match ollama_show_response_context_length(show) {
        Some(length) => length.clamp(min, max),
        None => cfg.num_ctx,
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

pub(super) fn ollama_error_text(body: &str) -> String {
    if let Ok(payload) = serde_json::from_str::<Value>(body) {
        if let Some(error) = payload.get("error").and_then(Value::as_str) {
            return error.trim().to_string();
        }
    }
    body.trim().to_string()
}

fn ollama_error_indicates_missing_model(body: &str) -> bool {
    let text = ollama_error_text(body).to_ascii_lowercase();
    text.contains("model")
        && (text.contains("not found")
            || text.contains("does not exist")
            || text.contains("pull it")
            || text.contains("try pulling"))
}

fn ollama_response_indicates_missing_model(status: reqwest::StatusCode, body: &str) -> bool {
    status == reqwest::StatusCode::NOT_FOUND || ollama_error_indicates_missing_model(body)
}

pub(super) async fn ollama_show_model(
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> Result<Option<Value>, String> {
    let base_url = base_url.trim().trim_end_matches('/');
    let model = model.trim();
    if base_url.is_empty() {
        return Err("Ollama base URL is empty".to_string());
    }
    if model.is_empty() {
        return Err("Ollama model name is empty".to_string());
    }

    let response = client
        .post(ollama_url(base_url, "/api/show"))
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
        let payload = crate::common::http::read_json_capped(
            response,
            crate::common::http::AI_RESPONSE_MAX_BYTES,
        )
        .await?;
        return Ok(Some(payload));
    }

    let body = crate::common::http::read_error_body(response).await;
    if ollama_response_indicates_missing_model(status, &body) {
        return Ok(None);
    }
    Err(format!(
        "ollama show failed for {model}: HTTP {status}: {body}"
    ))
}

pub(super) async fn ollama_pull_model(
    models: &OllamaModels,
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> Result<(), String> {
    let base_url = base_url.trim().trim_end_matches('/');
    let model = model.trim();
    if base_url.is_empty() {
        return Err("Ollama base URL is empty".to_string());
    }
    if model.is_empty() {
        return Err("Ollama model name is empty".to_string());
    }

    tracing::info!(model, "Ollama model is missing; pulling it");
    // Streams progress into the registry the chat status poller reads
    // (model_pull.rs), so the user sees "downloading N%" rather than
    // "loading" for the whole pull.
    pull_model_streaming(&models.pulls, client, base_url, model).await?;
    tracing::info!(model, "Ollama model is ready");
    Ok(())
}

/// What the chat knows of the Ollama models: the answers of `/api/show` of
/// the last minute, and the pulls running now (model_pull.rs). In the chat's
/// state.
#[derive(Default)]
pub(super) struct OllamaModels {
    shows: std::sync::Mutex<std::collections::HashMap<(String, String), (std::time::Instant, Value)>>,
    pub(super) pulls: PullRegistry,
}

/// `ollama_show_model` with a short cache. The chat loop asked `/api/show`
/// for the same model on every agent step (up to 40 per turn) and the index
/// worker once per captioned image or video frame; the answer does not
/// change within a batch (efficiency-fixes-2026-09-19.md 段 6).
pub(super) async fn ensure_ollama_model_available(
    models: &OllamaModels,
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> Result<Value, String> {
    const TTL: std::time::Duration = std::time::Duration::from_secs(60);
    let cache = &models.shows;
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
    let payload = ensure_ollama_model_available_uncached(models, client, base_url, model).await?;
    if let Ok(mut cache) = cache.lock() {
        if cache.len() > 64 {
            cache.retain(|_, (at, _)| at.elapsed() < TTL);
        }
        cache.insert(key, (std::time::Instant::now(), payload.clone()));
    }
    Ok(payload)
}

async fn ensure_ollama_model_available_uncached(
    models: &OllamaModels,
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> Result<Value, String> {
    match ollama_show_model(client, base_url, model).await? {
        Some(payload) => Ok(payload),
        None => {
            ollama_pull_model(models, client, base_url, model).await?;
            ollama_show_model(client, base_url, model)
                .await?
                .ok_or_else(|| {
                    format!(
                        "Ollama model was pulled but is still unavailable: {}",
                        model.trim()
                    )
                })
        }
    }
}

/// Whether `model` on this Ollama takes images (`/api/show`, cached a
/// minute by `ensure_ollama_model_available`). Pulls the model if missing.
pub(super) async fn ollama_model_supports_images(
    models: &OllamaModels,
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> bool {
    let model = model.trim();
    if model.is_empty() {
        return false;
    }
    match ensure_ollama_model_available(models, client, base_url, model).await {
        Ok(show) => ollama_show_response_supports_images(&show),
        Err(error) => {
            tracing::warn!(model, %error, "Ollama vision check failed");
            false
        }
    }
}

pub(super) async fn ollama_chat_once(
    state: &ChatContext,
    cfg: &OllamaConfig,
    messages: Vec<Value>,
    tools: Option<Vec<Value>>,
    stream: bool,
    content_tx: Option<&mpsc::Sender<Value>>,
    thinking_tx: Option<&mpsc::Sender<Value>>,
    step: Option<usize>,
) -> Result<AssistantReply, String> {
    let model = cfg.chat_model.trim().to_string();
    if model.is_empty() {
        return Err("Ollama model name is empty".to_string());
    }
    let show = ensure_ollama_model_available(&state.chat.ollama, &state.clients.ai, &cfg.base_url, &model).await?;
    let num_ctx = resolve_num_ctx(cfg, &show);
    let mut body = json!({
        "model": model.clone(),
        "messages": messages,
        "stream": stream,
        "options": {
            "temperature": 0.2,
            "num_ctx": num_ctx
        }
    });
    if let Some(tools) = tools {
        if let Some(obj) = body.as_object_mut() {
            obj.insert("tools".to_string(), Value::Array(tools));
        }
    }
    let mut retried_missing_model = false;
    loop {
        let response = state
            .clients.ai
            .post(ollama_url(&cfg.base_url, "/api/chat"))
            .json(&body)
            .timeout(crate::common::http::INFERENCE_REQUEST_TIMEOUT)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = response.status();
        if !status.is_success() {
            let body_text = crate::common::http::read_error_body(response).await;
            if !retried_missing_model && ollama_response_indicates_missing_model(status, &body_text)
            {
                retried_missing_model = true;
                ensure_ollama_model_available(&state.chat.ollama, &state.clients.ai, &cfg.base_url, &model).await?;
                continue;
            }
            return Err(format!("ollama chat failed: HTTP {status}: {body_text}"));
        }

        if !stream {
            let payload = crate::common::http::read_json_capped(
                response,
                crate::common::http::AI_RESPONSE_MAX_BYTES,
            )
            .await
            .map_err(|error| format!("ollama chat failed: {error}"))?;
            let message = payload.get("message").and_then(Value::as_object);
            let content = message
                .and_then(|m| m.get("content"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let thinking = message
                .and_then(|m| m.get("thinking"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let mut tool_calls = Vec::new();
            if let Some(calls) = message
                .and_then(|m| m.get("tool_calls"))
                .and_then(Value::as_array)
            {
                for call in calls {
                    if let Some(parsed) = parse_tool_call(call) {
                        tool_calls.push(parsed);
                    }
                }
            }
            let usage = ollama_usage(&payload, num_ctx);
            return Ok(AssistantReply {
                content,
                thinking,
                tool_calls,
                raw_chunk_count: 1,
                usage,
            });
        }

        let mut stream = response.bytes_stream();
        let mut buffer = crate::common::byte_lines::ByteLineBuffer::with_max_line(
            crate::common::http::AI_STREAM_LINE_MAX_BYTES,
        );
        let mut received = 0usize;
        let mut content = String::new();
        let mut thinking = String::new();
        let mut tool_calls = Vec::new();
        // Only the count and the last chunk are used; keeping every chunk
        // made a flood of small ones the biggest thing in memory (SD-23).
        let mut raw_chunk_count = 0usize;
        let mut last_chunk: Option<Value> = None;
        // A stop from the user ends the reply where it is; closing the stream
        // makes Ollama stop generating (PA-194).
        while let Some(item) = tokio::select! {
            item = stream.next() => item,
            _ = until_turn_stopped() => None,
        } {
            let bytes = item.map_err(|e| e.to_string())?;
            received = received.saturating_add(bytes.len());
            if received > crate::common::http::AI_STREAM_MAX_BYTES {
                return Err(format!(
                    "ollama chat failed: the stream is longer than {} bytes",
                    crate::common::http::AI_STREAM_MAX_BYTES
                ));
            }
            let lines = buffer
                .push(&bytes)
                .map_err(|error| format!("ollama chat failed: {error}"))?;
            for line in lines {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let parsed: Value = match serde_json::from_str(line) {
                    Ok(value) => value,
                    Err(_) => continue,
                };
                raw_chunk_count += 1;
                if let Some(message) = parsed.get("message").and_then(Value::as_object) {
                    if let Some(chunk) = message.get("thinking").and_then(Value::as_str) {
                        if !chunk.is_empty() {
                            thinking.push_str(chunk);
                            if let Some(tx) = thinking_tx {
                                let _ = tx.send(step_chunk_event("thinking", chunk, step)).await;
                            }
                        }
                    }
                    if let Some(chunk) = message.get("content").and_then(Value::as_str) {
                        if !chunk.is_empty() {
                            content.push_str(chunk);
                            if let Some(tx) = content_tx {
                                let _ = tx.send(step_chunk_event("draft_token", chunk, step)).await;
                            }
                        }
                    }
                    if let Some(calls) = message.get("tool_calls").and_then(Value::as_array) {
                        for call in calls {
                            if let Some(parsed_call) = parse_tool_call(call) {
                                tool_calls.push(parsed_call);
                            }
                        }
                    }
                }
                if parsed.get("done").and_then(Value::as_bool).unwrap_or(false) {
                    let usage = ollama_usage(&parsed, num_ctx);
                    return Ok(AssistantReply {
                        content,
                        thinking,
                        tool_calls,
                        raw_chunk_count,
                        usage,
                    });
                }
                last_chunk = Some(parsed);
            }
        }
        let usage = last_chunk.as_ref().and_then(|last| ollama_usage(last, num_ctx));
        return Ok(AssistantReply {
            content,
            thinking,
            tool_calls,
            raw_chunk_count,
            usage,
        });
    }
}

pub(super) fn parse_tool_call(value: &Value) -> Option<ParsedToolCall> {
    let obj = value.as_object()?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::to_string)
        .unwrap_or_else(|| Uuid::new_v4().simple().to_string());
    let function = obj.get("function").and_then(Value::as_object)?;
    let name = function.get("name").and_then(Value::as_str)?.to_string();
    let arguments = match function.get("arguments") {
        Some(Value::Object(map)) => Value::Object(map.clone()),
        Some(Value::String(text)) => {
            serde_json::from_str::<Value>(text).unwrap_or_else(|_| json!({}))
        }
        Some(other) => other.clone(),
        None => json!({}),
    };
    Some(ParsedToolCall {
        id,
        name,
        arguments,
    })
}

#[cfg(test)]
mod num_ctx_tests {
    use super::*;

    fn cfg(num_ctx: usize, auto: bool) -> OllamaConfig {
        OllamaConfig {
            base_url: "http://127.0.0.1:11434".to_string(),
            chat_model: "m".to_string(),
            num_ctx,
            num_ctx_auto: auto,
        }
    }

    #[test]
    fn context_length_is_read_from_the_architecture_prefixed_key() {
        let show = json!({ "model_info": {
            "general.architecture": "qwen2",
            "qwen2.context_length": 32768,
            "qwen2.embedding_length": 3584,
        }});
        assert_eq!(ollama_show_response_context_length(&show), Some(32768));
        assert_eq!(
            ollama_show_response_context_length(&json!({"model_info": {}})),
            None
        );
        assert_eq!(ollama_show_response_context_length(&json!({})), None);
    }

    #[test]
    fn auto_follows_the_model_and_stays_inside_the_configured_bounds() {
        // Defaults are min 8192 / max 32768.
        let small = json!({ "model_info": { "llama.context_length": 4096 }});
        let large = json!({ "model_info": { "llama.context_length": 131072 }});
        let mid = json!({ "model_info": { "llama.context_length": 16384 }});

        assert_eq!(resolve_num_ctx(&cfg(32768, true), &mid), 16384);
        // Below the floor and above the ceiling are both clamped.
        assert_eq!(resolve_num_ctx(&cfg(32768, true), &small), 8192);
        assert_eq!(resolve_num_ctx(&cfg(32768, true), &large), 32768);
        // No model_info: fall back to the configured value.
        assert_eq!(resolve_num_ctx(&cfg(32768, true), &json!({})), 32768);
        // An explicit setting ignores the model entirely.
        assert_eq!(resolve_num_ctx(&cfg(12000, false), &mid), 12000);
    }

    #[test]
    fn usage_comes_from_the_done_chunk_counters() {
        let done = json!({
            "done": true,
            "prompt_eval_count": 4321,
            "eval_count": 128,
        });
        let usage = ollama_usage(&done, 32768).expect("usage");
        assert_eq!(usage.prompt_tokens, 4321);
        assert_eq!(usage.completion_tokens, 128);
        // The window we asked for on this request, not the model's maximum.
        assert_eq!(usage.context_length, Some(32768));

        // A chunk mid-stream carries no counters, and an Ollama build that
        // omits `eval_count` still gives a usable denominator.
        assert!(ollama_usage(&json!({"message": {"content": "hi"}}), 8192).is_none());
        assert_eq!(
            ollama_usage(&json!({"prompt_eval_count": 10}), 8192)
                .expect("usage")
                .completion_tokens,
            0
        );
    }
}

#[cfg(test)]
mod body_limit_tests {
    use super::*;

    /// A stand-in Ollama: `/api/show` answers, `/api/chat` answers `status`
    /// with `piece` repeated for as long as the client reads.
    async fn endless_chat_server(status: u16, piece: &'static str) -> String {
        use axum::routing::post;
        let app = axum::Router::new()
            .route("/api/show", post(|| async { axum::Json(json!({"model_info": {}})) }))
            .route(
                "/api/chat",
                post(move || async move {
                    let chunks = futures::stream::repeat_with(move || {
                        Ok::<_, std::convert::Infallible>(bytes::Bytes::from(piece.repeat(1024)))
                    });
                    axum::response::Response::builder()
                        .status(status)
                        .body(axum::body::Body::from_stream(chunks))
                        .unwrap()
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}")
    }

    async fn chat(base_url: String, stream: bool) -> Result<AssistantReply, String> {
        let state = crate::api::test_support::test_chat();
        let cfg = OllamaConfig {
            base_url,
            chat_model: "m".to_string(),
            num_ctx: 8192,
            num_ctx_auto: false,
        };
        ollama_chat_once(&state, &cfg, vec![], None, stream, None, None, None).await
    }

    /// SD-23: an Ollama that never ends a line, never ends the stream, or
    /// never ends a body is cut off with an error at the limit.
    #[tokio::test]
    async fn an_endless_reply_is_cut_off_with_an_error() {
        let error = chat(endless_chat_server(200, "x").await, true).await.unwrap_err();
        assert!(error.contains("longer than"), "{error}");

        let lines = "{\"message\":{\"content\":\"a\"},\"done\":false}\n";
        let error = chat(endless_chat_server(200, lines).await, true).await.unwrap_err();
        assert!(error.contains("longer than"), "{error}");

        let error = chat(endless_chat_server(200, " ").await, false).await.unwrap_err();
        assert!(error.contains("larger than"), "{error}");

        let error = chat(endless_chat_server(500, "e").await, true).await.unwrap_err();
        assert!(error.contains("HTTP 500"), "{error}");
        assert!(error.len() < 200_000, "{}", error.len());
    }
}
