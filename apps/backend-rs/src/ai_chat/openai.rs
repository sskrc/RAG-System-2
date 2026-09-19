//! AI chat on an OpenAI-compatible server (llama-server, OpenAI, the Gemini
//! and Anthropic compatibility layers). The wire format lives in
//! `common::openai_compat`; this file is the chat-side glue: model probing,
//! the streaming loop that forwards deltas as SSE events, and image analysis.

use super::*;
use crate::common::openai_compat as oai;

/// Hosted models that take images. Cloud APIs expose no capability probe,
/// so the name decides; anything not listed is treated as text-only, which
/// makes the caller caption via the vision model instead of failing a turn
/// with a 400.
fn model_name_suggests_vision(model: &str) -> bool {
    let lowered = model.trim().to_ascii_lowercase();
    if lowered.is_empty() {
        return false;
    }
    [
        "gpt-4o", "gpt-4.1", "gpt-5", "o3", "o4", "gemini", "claude", "pixtral", "llava",
        "-vl", "vl-", "vision", "gemma-3", "gemma3", "mistral-small", "minicpm-v", "moondream",
        "internvl", "idefics", "smolvlm", "qwen3-vl", "qwen2.5-vl", "llama-4", "llama4",
        "bonsai",
    ]
    .iter()
    .any(|hint| lowered.contains(hint))
}

/// Vision support for `model` on this endpoint: llama-server says so in
/// `/props`; anything else goes by the model name. Cached like the Ollama
/// `/api/show` lookup, because the chat loop asks on every agent step
/// (efficiency-fixes-2026-09-19.md 段 6).
pub(super) async fn openai_model_supports_images(cfg: &OpenAiConfig, model: &str) -> bool {
    const TTL: Duration = Duration::from_secs(60);
    type Cache = HashMap<(String, String), (Instant, bool)>;
    static CACHE: OnceLock<std::sync::Mutex<Cache>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()));
    let key = (cfg.endpoint.base_url.clone(), model.trim().to_string());
    if let Ok(cache) = cache.lock() {
        if let Some((at, supports)) = cache.get(&key) {
            if at.elapsed() < TTL {
                return *supports;
            }
        }
    }
    let props = oai::llama_server_props(oai::client(), &cfg.endpoint, Duration::from_secs(5)).await;
    let supports = match props.as_ref().and_then(oai::props_supports_vision) {
        Some(from_server) => from_server,
        None => model_name_suggests_vision(model),
    };
    if let Ok(mut cache) = cache.lock() {
        if cache.len() > 64 {
            cache.retain(|_, (at, _)| at.elapsed() < TTL);
        }
        cache.insert(key, (Instant::now(), supports));
    }
    supports
}

pub(super) async fn resolve_openai_image_model(cfg: &OpenAiConfig) -> Result<String, String> {
    if !cfg.endpoint.is_configured() {
        return Err(unconfigured_endpoint_error());
    }
    let chat_model = cfg.chat_model.trim();
    let vision_model = cfg.vision_model.trim();
    if !chat_model.is_empty() && openai_model_supports_images(cfg, chat_model).await {
        return Ok(chat_model.to_string());
    }
    if !vision_model.is_empty() && vision_model != chat_model {
        if !model_name_suggests_vision(vision_model) {
            tracing::warn!(
                model = vision_model,
                "openai-compatible vision support could not be confirmed; trying anyway"
            );
        }
        return Ok(vision_model.to_string());
    }
    if chat_model.is_empty() {
        Err("OPENAI_CHAT_MODEL is empty".to_string())
    } else {
        Err(format!(
            "openai-compatible model does not appear to support image input: {chat_model} (set OPENAI_VISION_MODEL)"
        ))
    }
}

fn unconfigured_endpoint_error() -> String {
    "no openai endpoint is configured: add a row with service=openai to the AI service endpoints (url = the SDK base_url, e.g. http://127.0.0.1:8080/v1)".to_string()
}

pub(super) async fn openai_analyze_image(
    cfg: &OpenAiConfig,
    model: &str,
    bytes: &[u8],
    mime: &str,
    prompt: &str,
) -> Result<String, String> {
    if !cfg.endpoint.is_configured() {
        return Err(unconfigured_endpoint_error());
    }
    let model = model.trim();
    if model.is_empty() {
        return Err("openai-compatible image model is empty".to_string());
    }
    oai::caption_image(
        oai::client(),
        &cfg.endpoint,
        model,
        cfg.temperature,
        prompt,
        mime,
        &BASE64_STANDARD.encode(bytes),
        crate::common::http::INFERENCE_REQUEST_TIMEOUT,
    )
    .await
}

fn assistant_reply_from(reply: oai::ChatReply) -> AssistantReply {
    AssistantReply {
        content: reply.content,
        content_chunks: reply.content_chunks,
        thinking: reply.reasoning,
        tool_calls: reply
            .tool_calls
            .into_iter()
            .map(|call| ParsedToolCall {
                id: call.id,
                name: call.name,
                arguments: call.arguments,
            })
            .collect(),
        raw_chunks: reply.raw_chunks,
    }
}

/// One `POST /chat/completions`, streaming the deltas out as the same
/// `token` / `thinking` events the Ollama path emits.
#[allow(clippy::too_many_arguments)]
pub(super) async fn openai_chat_once(
    cfg: &OpenAiConfig,
    messages: Vec<Value>,
    tools: Option<Vec<Value>>,
    model: &str,
    stream: bool,
    content_tx: Option<&mpsc::Sender<Value>>,
    thinking_tx: Option<&mpsc::Sender<Value>>,
    thinking_step: Option<usize>,
) -> Result<AssistantReply, String> {
    if !cfg.endpoint.is_configured() {
        return Err(unconfigured_endpoint_error());
    }
    let model = model.trim();
    if model.is_empty() {
        return Err("OPENAI_CHAT_MODEL is empty".to_string());
    }
    let body = oai::build_chat_body(&oai::ChatBody {
        model,
        messages: &messages,
        tools: tools.as_deref(),
        temperature: cfg.temperature,
        max_tokens: None,
        stream,
    });
    if !stream {
        let reply = oai::chat_completion(
            oai::client(),
            &cfg.endpoint,
            &body,
            crate::common::http::INFERENCE_REQUEST_TIMEOUT,
        )
        .await?;
        return Ok(assistant_reply_from(reply));
    }

    let response = oai::request(
        oai::client(),
        reqwest::Method::POST,
        &cfg.endpoint,
        "chat/completions",
    )
    .json(&body)
    .timeout(crate::common::http::INFERENCE_REQUEST_TIMEOUT)
    .send()
    .await
    .map_err(|error| format!("openai-compatible chat request failed for {model}: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        let text = response.text().await.unwrap_or_default();
        return Err(oai::error_text(status, &text, model));
    }

    let mut accumulator = oai::StreamAccumulator::new();
    let mut bytes = response.bytes_stream();
    while let Some(item) = bytes.next().await {
        let chunk = item.map_err(|error| error.to_string())?;
        for event in accumulator.push(&chunk) {
            match event {
                oai::StreamEvent::Content(text) => {
                    if let Some(tx) = content_tx {
                        let _ = tx
                            .send(json_event("token", [("content", Value::String(text))]))
                            .await;
                    }
                }
                oai::StreamEvent::Reasoning(text) => {
                    if let Some(tx) = thinking_tx {
                        let mut fields = vec![("content".to_string(), Value::String(text))];
                        if let Some(step) = thinking_step {
                            fields.push(("step".to_string(), Value::Number(step.into())));
                        }
                        let _ = tx.send(json_event("thinking", fields)).await;
                    }
                }
                oai::StreamEvent::Done => {}
            }
        }
        if accumulator.is_done() {
            break;
        }
    }
    let reply = accumulator.finish();
    if let Some(error) = reply.error.as_deref() {
        return Err(format!(
            "openai-compatible chat failed for {model}: {error}"
        ));
    }
    Ok(assistant_reply_from(reply))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosted_vision_models_are_recognised_by_name() {
        for name in [
            "gpt-4o-mini",
            "gpt-5-mini",
            "gemini-2.5-flash",
            "claude-sonnet-4-6",
            "Qwen2.5-VL-7B-Instruct",
            "gemma-3-4b-it",
            "ggml-org/Ternary-Bonsai-8B",
        ] {
            assert!(model_name_suggests_vision(name), "{name}");
        }
        for name in ["gpt-3.5-turbo", "deepseek-r1", "llama3.2:3b", ""] {
            assert!(!model_name_suggests_vision(name), "{name}");
        }
    }
}
