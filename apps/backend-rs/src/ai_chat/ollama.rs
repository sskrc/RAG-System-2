use super::*;

const DEFAULT_OLLAMA_PULL_TIMEOUT_SECONDS: u64 = 1800;

fn model_name_suggests_vision(model_id: &str) -> bool {
    let lowered = model_id.trim().to_ascii_lowercase();
    if lowered.is_empty() {
        return false;
    }
    let compact = lowered.replace(['_', '-', '.'], "");
    [
        "llava",
        "bakllava",
        "moondream",
        "minicpm-v",
        "minicpmv",
        "qwen-vl",
        "qwenvl",
        "qwen2-vl",
        "qwen25vl",
        "qwen2.5-vl",
        "gemma3",
        "vision",
        "vlm",
    ]
    .iter()
    .any(|hint| lowered.contains(hint) || compact.contains(&hint.replace(['-', '.'], "")))
}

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

fn ollama_error_text(body: &str) -> String {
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
        let payload = response
            .json::<Value>()
            .await
            .map_err(|error| error.to_string())?;
        return Ok(Some(payload));
    }

    let body = response.text().await.unwrap_or_default();
    if ollama_response_indicates_missing_model(status, &body) {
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
    let base_url = base_url.trim().trim_end_matches('/');
    let model = model.trim();
    if base_url.is_empty() {
        return Err("Ollama base URL is empty".to_string());
    }
    if model.is_empty() {
        return Err("Ollama model name is empty".to_string());
    }

    tracing::info!(model, "Ollama model is missing; pulling it");
    let response = client
        .post(ollama_url(base_url, "/api/pull"))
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
        let body = response.text().await.unwrap_or_default();
        return Err(format!(
            "ollama pull failed for {model}: HTTP {status}: {body}"
        ));
    }

    let body = response.text().await.unwrap_or_default();
    if let Ok(payload) = serde_json::from_str::<Value>(&body) {
        if let Some(error) = payload.get("error").and_then(Value::as_str) {
            return Err(format!("ollama pull failed for {model}: {}", error.trim()));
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
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> Result<Value, String> {
    const TTL: std::time::Duration = std::time::Duration::from_secs(60);
    type ShowCache = std::collections::HashMap<(String, String), (std::time::Instant, Value)>;
    static CACHE: std::sync::OnceLock<std::sync::Mutex<ShowCache>> = std::sync::OnceLock::new();
    let cache = CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()));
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
                .ok_or_else(|| {
                    format!(
                        "Ollama model was pulled but is still unavailable: {}",
                        model.trim()
                    )
                })
        }
    }
}

/// チャットループのモデル自体が画像入力に対応しているか。
/// 対応していれば tool 結果に画像を直接添付できる。
pub(super) async fn ollama_chat_model_supports_images(state: &ApiState) -> bool {
    let cfg = resolve_state_config(state);
    let chat_model = cfg.chat_model.trim();
    if chat_model.is_empty() {
        return false;
    }
    match ensure_ollama_model_available(&state.ai_client, &cfg.base_url, chat_model).await {
        Ok(show) => ollama_show_response_supports_images(&show),
        Err(error) => {
            tracing::warn!(model = chat_model, %error, "Ollama chat model vision check failed");
            false
        }
    }
}

pub(super) async fn resolve_ollama_image_model(state: &ApiState) -> Result<String, String> {
    let cfg = resolve_state_config(state);
    let chat_model = cfg.chat_model.trim();
    let vision_model = cfg.vision_model.trim();

    if !chat_model.is_empty() {
        let chat_show =
            ensure_ollama_model_available(&state.ai_client, &cfg.base_url, chat_model).await?;
        if ollama_show_response_supports_images(&chat_show) {
            tracing::info!(model = chat_model, "Ollama image analysis now uses the chat model");
            return Ok(chat_model.to_string());
        }
    }

    if !vision_model.is_empty() {
        let vision_show =
            ensure_ollama_model_available(&state.ai_client, &cfg.base_url, vision_model).await?;
        if ollama_show_response_supports_images(&vision_show) {
            tracing::info!(model = vision_model, "Ollama image analysis fallback model selected");
            return Ok(vision_model.to_string());
        }
        if model_name_suggests_vision(vision_model) {
            tracing::warn!(model = vision_model, "Ollama vision support could not be confirmed");
        }
    }

    if vision_model.is_empty() && chat_model.is_empty() {
        Err("Ollama chat model and vision model are both empty".to_string())
    } else if !vision_model.is_empty() {
        Err(format!(
            "ollama model does not support image input: {vision_model}"
        ))
    } else {
        Err(format!(
            "ollama model does not support image input: {chat_model}"
        ))
    }
}

pub(super) async fn ollama_chat_once(
    state: &ApiState,
    messages: Vec<Value>,
    tools: Option<Vec<Value>>,
    model: String,
    stream: bool,
    content_tx: Option<&mpsc::Sender<Value>>,
    thinking_tx: Option<&mpsc::Sender<Value>>,
    thinking_step: Option<usize>,
) -> Result<AssistantReply, String> {
    let cfg = resolve_state_config(state);
    let model = model.trim().to_string();
    let show = ensure_ollama_model_available(&state.ai_client, &cfg.base_url, &model).await?;
    let num_ctx = resolve_num_ctx(&cfg, &show);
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
            .ai_client
            .post(ollama_url(&cfg.base_url, "/api/chat"))
            .json(&body)
            .timeout(crate::common::http::INFERENCE_REQUEST_TIMEOUT)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        let status = response.status();
        if !status.is_success() {
            let body_text = response.text().await.unwrap_or_default();
            if !retried_missing_model && ollama_response_indicates_missing_model(status, &body_text)
            {
                retried_missing_model = true;
                ensure_ollama_model_available(&state.ai_client, &cfg.base_url, &model).await?;
                continue;
            }
            return Err(format!("ollama chat failed: HTTP {status}: {body_text}"));
        }

        if !stream {
            let payload: Value = response.json().await.map_err(|e| e.to_string())?;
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
            return Ok(AssistantReply {
                content: content.clone(),
                content_chunks: if content.is_empty() {
                    Vec::new()
                } else {
                    vec![content]
                },
                thinking,
                tool_calls,
                raw_chunks: vec![payload],
            });
        }

        let mut stream = response.bytes_stream();
        let mut buffer = String::new();
        let mut content = String::new();
        let mut content_chunks = Vec::new();
        let mut thinking = String::new();
        let mut tool_calls = Vec::new();
        let mut raw_chunks = Vec::new();
        while let Some(item) = stream.next().await {
            let bytes = item.map_err(|e| e.to_string())?;
            buffer.push_str(&String::from_utf8_lossy(&bytes));
            loop {
                let Some(pos) = buffer.find('\n') else { break };
                let line = buffer[..pos].trim().to_string();
                buffer = buffer[pos + 1..].to_string();
                if line.is_empty() {
                    continue;
                }
                let parsed: Value = match serde_json::from_str(&line) {
                    Ok(value) => value,
                    Err(_) => continue,
                };
                raw_chunks.push(parsed.clone());
                if let Some(message) = parsed.get("message").and_then(Value::as_object) {
                    if let Some(chunk) = message.get("thinking").and_then(Value::as_str) {
                        if !chunk.is_empty() {
                            thinking.push_str(chunk);
                            if let Some(tx) = thinking_tx {
                                let mut fields =
                                    vec![("content".to_string(), Value::String(chunk.to_string()))];
                                if let Some(step) = thinking_step {
                                    fields.push(("step".to_string(), Value::Number(step.into())));
                                }
                                let _ = tx.send(json_event("thinking", fields)).await;
                            }
                        }
                    }
                    if let Some(chunk) = message.get("content").and_then(Value::as_str) {
                        if !chunk.is_empty() {
                            content.push_str(chunk);
                            content_chunks.push(chunk.to_string());
                            if let Some(tx) = content_tx {
                                let _ = tx
                                    .send(json_event(
                                        "token",
                                        [("content", Value::String(chunk.to_string()))],
                                    ))
                                    .await;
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
                    return Ok(AssistantReply {
                        content,
                        content_chunks,
                        thinking,
                        tool_calls,
                        raw_chunks,
                    });
                }
            }
        }
        return Ok(AssistantReply {
            content,
            content_chunks,
            thinking,
            tool_calls,
            raw_chunks,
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
            group: "gpu1".to_string(),
            chat_model: "m".to_string(),
            vision_model: "v".to_string(),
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
}
