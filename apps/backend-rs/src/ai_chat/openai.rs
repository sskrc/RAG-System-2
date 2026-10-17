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
        "gemma-4", "gemma4",
        "bonsai",
    ]
    .iter()
    .any(|hint| lowered.contains(hint))
}

/// What llama-server's `/props` said of the last minute: whether a model
/// takes images, and the window of each server. In the chat's state.
#[derive(Default)]
pub(super) struct ServerProps {
    vision: std::sync::Mutex<HashMap<(String, String), (Instant, bool)>>,
    context: std::sync::Mutex<HashMap<String, (Instant, Option<u64>)>>,
}

/// Vision support for `model` on this endpoint: llama-server says so in
/// `/props`; anything else goes by the model name. Cached like the Ollama
/// `/api/show` lookup, because the chat loop asks on every agent step
/// (efficiency-fixes-2026-09-19.md 段 6).
pub(super) async fn openai_model_supports_images(state: &ChatContext, cfg: &OpenAiConfig, model: &str) -> bool {
    const TTL: Duration = Duration::from_secs(60);
    let cache = &state.chat.server_props.vision;
    let key = (cfg.endpoint.base_url.clone(), model.trim().to_string());
    if let Ok(cache) = cache.lock() {
        if let Some((at, supports)) = cache.get(&key) {
            if at.elapsed() < TTL {
                return *supports;
            }
        }
    }
    let props = oai::llama_server_props(&state.clients.external, &cfg.endpoint, Duration::from_secs(5)).await;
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

fn unconfigured_endpoint_error() -> String {
    "no openai endpoint is configured: add a row with service=openai to the AI service endpoints (url = the SDK base_url, e.g. http://127.0.0.1:8080/v1)".to_string()
}

pub(super) async fn openai_analyze_image(
    state: &ChatContext,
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
        &state.clients.external,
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

/// The window `cfg`'s server runs in: llama-server publishes `n_ctx` in
/// `/props`, and nothing else does. A hosted API falls back to the window
/// the admin wrote on its row, and without one gets `None` rather than a
/// guess from the model name -- a wrong denominator draws a wrong gauge,
/// which is worse than drawing none (chat-context-gauge-2026-09-22.md).
/// Cached like the vision probe, because the loop asks on every step.
pub(super) async fn openai_context_length(state: &ChatContext, cfg: &OpenAiConfig) -> Option<u64> {
    server_context_length(state, cfg).await.or(cfg.context_length)
}

/// What llama-server says its window is (`/props`). A hosted API has no such
/// route and answers `None`; the row's own `context_length` covers those.
async fn server_context_length(state: &ChatContext, cfg: &OpenAiConfig) -> Option<u64> {
    const TTL: Duration = Duration::from_secs(60);
    let cache = &state.chat.server_props.context;
    let key = cfg.endpoint.base_url.clone();
    if let Ok(cache) = cache.lock() {
        if let Some((at, length)) = cache.get(&key) {
            if at.elapsed() < TTL {
                return *length;
            }
        }
    }
    let length = oai::llama_server_props(&state.clients.external, &cfg.endpoint, Duration::from_secs(5))
        .await
        .as_ref()
        .and_then(oai::props_context_length);
    if let Ok(mut cache) = cache.lock() {
        if cache.len() > 64 {
            cache.retain(|_, (at, _)| at.elapsed() < TTL);
        }
        cache.insert(key, (Instant::now(), length));
    }
    length
}

fn usage_from(reply: &oai::ChatReply, context_length: Option<u64>) -> Option<ContextUsage> {
    let usage = reply.usage.as_ref()?;
    let prompt_tokens = usage.get("prompt_tokens").and_then(Value::as_u64)?;
    Some(ContextUsage {
        prompt_tokens,
        completion_tokens: reply.completion_tokens().unwrap_or(0),
        context_length,
    })
}

fn assistant_reply_from(reply: oai::ChatReply, context_length: Option<u64>) -> AssistantReply {
    let usage = usage_from(&reply, context_length);
    AssistantReply {
        content: reply.content,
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
        raw_chunk_count: reply.raw_chunk_count,
        usage,
    }
}

/// One `POST /chat/completions`, streaming the deltas out as the same
/// `draft_token` / `thinking` events the Ollama path emits.
pub(super) async fn openai_chat_once(
    state: &ChatContext,
    cfg: &OpenAiConfig,
    messages: Vec<Value>,
    tools: Option<Vec<Value>>,
    model: &str,
    stream: bool,
    content_tx: Option<&mpsc::Sender<Value>>,
    thinking_tx: Option<&mpsc::Sender<Value>>,
    step: Option<usize>,
) -> Result<AssistantReply, String> {
    if !cfg.endpoint.is_configured() {
        return Err(unconfigured_endpoint_error());
    }
    let model = model.trim();
    if model.is_empty() {
        return Err("the openai row has no model (AI_ENDPOINTS)".to_string());
    }
    let body = oai::build_chat_body(&oai::ChatBody {
        model,
        messages: &messages,
        tools: tools.as_deref(),
        temperature: cfg.temperature,
        max_tokens: None,
        stream,
    });
    let context_length = openai_context_length(state, cfg).await;
    if !stream {
        let reply = oai::chat_completion(
            &state.clients.external,
            &cfg.endpoint,
            &body,
            crate::common::http::INFERENCE_REQUEST_TIMEOUT,
        )
        .await?;
        return Ok(assistant_reply_from(reply, context_length));
    }

    let response = oai::request(
        &state.clients.external,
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
        let text = crate::common::http::read_error_body(response).await;
        return Err(oai::error_text(status, &text, model));
    }

    let mut accumulator = oai::StreamAccumulator::new();
    let mut bytes = response.bytes_stream();
    let mut sent_content_len = 0usize;
    // A stop from the user ends the reply where it is (PA-194).
    while let Some(item) = tokio::select! {
        item = bytes.next() => item,
        _ = until_turn_stopped() => None,
    } {
        let chunk = item.map_err(|error| error.to_string())?;
        for event in accumulator.push(&chunk) {
            match event {
                oai::StreamEvent::Content(text) => {
                    sent_content_len += text.len();
                    if let Some(tx) = content_tx {
                        let _ = tx.send(step_chunk_event("draft_token", &text, step)).await;
                    }
                }
                oai::StreamEvent::Reasoning(text) => {
                    if let Some(tx) = thinking_tx {
                        let _ = tx.send(step_chunk_event("thinking", &text, step)).await;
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
    // `finish` applies a last line the server cut off before its newline
    // without handing the delta back; the streamed answer is the only copy
    // on screen, so it must not lose that tail.
    if let (Some(tx), Some(tail)) = (content_tx, reply.content.get(sent_content_len..)) {
        if !tail.is_empty() {
            let _ = tx.send(step_chunk_event("draft_token", tail, step)).await;
        }
    }
    Ok(assistant_reply_from(reply, context_length))
}

/// A stand-in OpenAI-compatible server for the tests of the turn loop.
#[cfg(test)]
pub(super) mod test_server {
    use super::*;

    /// A chat completions endpoint that streams `t0` … `t49`, one every
    /// 100 ms.
    pub(in crate::ai_chat) async fn slow_stream_server() -> String {
        use axum::routing::post;
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(|| async {
                let chunks = futures::stream::unfold(0usize, |n| async move {
                    if n > 50 {
                        return None;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    let line = if n == 50 {
                        "data: [DONE]\n\n".to_string()
                    } else {
                        format!(
                            "data: {}\n\n",
                            json!({"choices": [{"delta": {"content": format!("t{n}")}}]})
                        )
                    };
                    Some((Ok::<_, std::convert::Infallible>(bytes::Bytes::from(line)), n + 1))
                });
                axum::response::Response::builder()
                    .header("Content-Type", "text/event-stream")
                    .body(axum::body::Body::from_stream(chunks))
                    .unwrap()
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/v1")
    }

    /// A chat completions endpoint that answers `status` with a body that
    /// never ends: `piece` repeated for as long as the client reads.
    pub(in crate::ai_chat) async fn endless_body_server(
        status: u16,
        content_type: &'static str,
        piece: &'static str,
    ) -> String {
        use axum::routing::post;
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move || async move {
                let chunks = futures::stream::repeat_with(move || {
                    Ok::<_, std::convert::Infallible>(bytes::Bytes::from(piece.repeat(1024)))
                });
                axum::response::Response::builder()
                    .status(status)
                    .header("Content-Type", content_type)
                    .body(axum::body::Body::from_stream(chunks))
                    .unwrap()
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/v1")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PA-194: a stop while the model streams ends the reply there, with
    /// what streamed so far (what the screen shows), instead of reading the
    /// rest of the answer.
    #[tokio::test]
    async fn a_stop_ends_the_reply_where_the_stream_is() {
        let cfg = OpenAiConfig {
            endpoint: oai::Endpoint { base_url: test_server::slow_stream_server().await, api_key: None },
            chat_model: "m".to_string(),
            temperature: None,
            context_length: Some(4096),
        };
        let stop = tokio_util::sync::CancellationToken::new();
        let (tx, mut rx) = mpsc::channel::<Value>(128);
        let watcher = {
            let stop = stop.clone();
            tokio::spawn(async move {
                let mut seen = 0;
                while let Some(event) = rx.recv().await {
                    if event.get("type").and_then(Value::as_str) == Some("draft_token") {
                        seen += 1;
                        if seen == 3 {
                            stop.cancel();
                        }
                    }
                }
                seen
            })
        };
        let started = std::time::Instant::now();
        let reply = run_turn_stoppable(stop, async {
            openai_chat_once(&crate::api::test_support::test_chat(), &cfg, vec![], None, "m", true, Some(&tx), None, Some(1)).await
        })
        .await
        .expect("a stopped reply is still a reply");
        drop(tx);
        let streamed = watcher.await.unwrap();
        assert!(reply.content.starts_with("t0t1t2"), "{}", reply.content);
        assert!(streamed <= 4, "at most the chunk already in flight: {streamed}");
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "{:?}", started.elapsed());
    }

    fn config_at(base_url: String) -> OpenAiConfig {
        OpenAiConfig {
            endpoint: oai::Endpoint { base_url, api_key: None },
            chat_model: "m".to_string(),
            temperature: None,
            context_length: Some(4096),
        }
    }

    /// SD-23: a server that streams one line that never ends, or a body that
    /// never ends, is cut off with an error at the limit; before, both grew
    /// in the backend's memory until the 600-second timeout.
    #[tokio::test]
    async fn an_endless_reply_is_cut_off_with_an_error() {
        // A streamed line with no newline.
        let base = test_server::endless_body_server(200, "text/event-stream", "x").await;
        let started = std::time::Instant::now();
        let error = openai_chat_once(&crate::api::test_support::test_chat(), &config_at(base), vec![], None, "m", true, None, None, None)
            .await
            .unwrap_err();
        assert!(error.contains("longer than"), "{error}");

        // A stream of events that never reaches [DONE].
        let base = test_server::endless_body_server(
            200,
            "text/event-stream",
            "data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n",
        )
        .await;
        let error = openai_chat_once(&crate::api::test_support::test_chat(), &config_at(base), vec![], None, "m", true, None, None, None)
            .await
            .unwrap_err();
        assert!(error.contains("longer than"), "{error}");

        // A non-stream body.
        let base = test_server::endless_body_server(200, "application/json", " ").await;
        let error = openai_chat_once(&crate::api::test_support::test_chat(), &config_at(base), vec![], None, "m", false, None, None, None)
            .await
            .unwrap_err();
        assert!(error.contains("larger than"), "{error}");

        // The body of a failed answer is read only for its message.
        let base = test_server::endless_body_server(500, "text/plain", "e").await;
        let error = openai_chat_once(&crate::api::test_support::test_chat(), &config_at(base), vec![], None, "m", true, None, None, None)
            .await
            .unwrap_err();
        assert!(error.contains("HTTP 500"), "{error}");
        assert!(error.len() < 2_000, "{}", error.len());
        assert!(started.elapsed() < std::time::Duration::from_secs(60), "{:?}", started.elapsed());
    }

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

    #[test]
    fn usage_needs_prompt_tokens_and_keeps_an_absent_denominator() {
        let mut reply = oai::ChatReply {
            usage: Some(json!({"prompt_tokens": 900, "completion_tokens": 30})),
            ..Default::default()
        };
        let usage = usage_from(&reply, Some(4096)).expect("usage");
        assert_eq!(usage.prompt_tokens, 900);
        assert_eq!(usage.completion_tokens, 30);
        assert_eq!(usage.context_length, Some(4096));

        // A hosted API answers no `/props`, so the gauge gets no ring.
        assert_eq!(usage_from(&reply, None).expect("usage").context_length, None);

        // A server that reports no usage at all must not invent a reading.
        reply.usage = None;
        assert!(usage_from(&reply, Some(4096)).is_none());
    }
}
