//! Which LLM serves this chat turn (llm-model-rows-2026-09-20.md).
//!
//! The endpoint table holds one row per (endpoint, model). The chat turn
//! names a row by `model_id`, or falls back to the `chat_default` row; the
//! row is called through `common::llm::LlmClient`, which alone knows its API
//! family (architecture-review-llm-client-2026-10-18.md), so the agent loop
//! never asks which.

use super::*;
use crate::common::config::{
    caption_models, default_chat_model, find_llm_model, llm_models,
    LlmModel, DEFAULT_AI_ENDPOINT_GROUP,
};
use crate::common::llm::{LlmClient, LlmHttp, ReplySink};

/// Every LLM row with a model, in table order (what the chat switcher lists).
pub(super) fn chat_models(state: &ChatContext) -> Vec<LlmModel> {
    let app = state.settings.current();
    llm_models(&app.ai_endpoints)
}

/// The row a turn runs on: the one named by `model_id` when it still exists,
/// else the `chat_default` row (else the first row). `None` only when the
/// table has no LLM row with a model.
pub(super) fn selected_chat_model(state: &ChatContext, model_id: Option<&str>) -> Option<LlmModel> {
    let models = chat_models(state);
    model_id
        .and_then(|id| find_llm_model(&models, id).cloned())
        .or_else(|| default_chat_model(&models).cloned())
}

/// `row`, ready to call.
pub(super) fn client_for(state: &ChatContext, row: &LlmModel) -> LlmClient {
    LlmClient::new(row, &LlmHttp::of(&state.clients))
}

pub(super) fn no_chat_model_error() -> String {
    "no chat model is configured: add an ollama or openai row with a model to the AI service endpoints"
        .to_string()
}

pub(super) fn resolve_chat_client(state: &ChatContext, model_id: Option<&str>) -> Result<LlmClient, String> {
    selected_chat_model(state, model_id)
        .map(|row| client_for(state, &row))
        .ok_or_else(no_chat_model_error)
}

/// GPU group of the selected chat row (the default group when there is no
/// row at all, which is also what the batch workers assume).
pub(super) fn chat_group(state: &ChatContext, model_id: Option<&str>) -> String {
    selected_chat_model(state, model_id)
        .map(|row| row.group)
        .unwrap_or_else(|| DEFAULT_AI_ENDPOINT_GROUP.to_string())
}

/// A step's pieces as the chat's events: answer text as `draft_token`,
/// reasoning as `thinking`, both tagged with `step`.
struct StepEvents<'a> {
    tx: Option<&'a mpsc::Sender<Value>>,
    step: Option<usize>,
}

impl ReplySink for StepEvents<'_> {
    async fn content(&mut self, text: &str) {
        if let Some(tx) = self.tx {
            let _ = tx.send(step_chunk_event("draft_token", text, self.step)).await;
        }
    }

    async fn thinking(&mut self, text: &str) {
        if let Some(tx) = self.tx {
            let _ = tx.send(step_chunk_event("thinking", text, self.step)).await;
        }
    }
}

/// One model step of the agent loop. While streaming, the pieces go to
/// `events` (`StepEvents`), and a stop of the turn ends the reply where it
/// is (PA-194).
pub(super) async fn chat_once(
    state: &ChatContext,
    client: &LlmClient,
    messages: Vec<Value>,
    tools: Option<Vec<Value>>,
    stream: bool,
    events: Option<&mpsc::Sender<Value>>,
    step: Option<usize>,
) -> Result<AssistantReply, String> {
    let mut sink = StepEvents { tx: events, step };
    client.chat(&state.chat.models, messages, tools, stream, &mut sink, until_turn_stopped()).await
}

/// A model the index worker needs (`api::ai_chat::make_llm_ready`): its
/// server's facts, a missing Ollama model pulled in the chat's table, one
/// pull per model at a time.
pub(crate) async fn make_ready(state: &ChatContext, row: &LlmModel) -> Result<(), String> {
    client_for(state, row).facts(&state.chat.models).await.map(|_| ())
}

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

/// Whether `row`'s model takes images: what its server says (Ollama's
/// `/api/show`, llama-server's `/props`, kept a minute), else its name.
pub(super) async fn model_supports_images(state: &ChatContext, row: &LlmModel) -> bool {
    match client_for(state, row).facts(&state.chat.models).await {
        Ok(facts) => facts.images.unwrap_or_else(|| model_name_suggests_vision(&row.model)),
        Err(error) => {
            tracing::warn!(model = row.model, %error, "the vision check failed");
            false
        }
    }
}

/// Whether the chat model itself takes images (so tool results can attach
/// them directly instead of captioning first).
pub(super) async fn chat_model_supports_images(state: &ChatContext, model_id: Option<&str>) -> bool {
    match selected_chat_model(state, model_id) {
        Some(row) => model_supports_images(state, &row).await,
        None => false,
    }
}

/// The row to caption an image with: the selected chat row when it takes
/// images, else the first RAG-index (`caption`) row that does, else any row
/// that does. The caption rows come first because the admin already vetted
/// them as vision models.
///
/// A row other than the selected one only where a task could go
/// (`delegable_rows`): the last resort was every row, a hosted API the user
/// never chose included, and the picture and the words the model put in the
/// query went there with no click (security-review-2026-10-07.md SC-54).
///
/// And not a row that asks for each read to be confirmed
/// (`confirm_reads`), unless it is the selected row itself: another node's
/// row is one the user wants to say yes to first, a task to it is a card
/// (`delegation_card`), and a picture with the words the model wrote went to
/// it with no card at all (security-review-fixes-2026-10-10.md SD-68). When no such
/// row takes images, this fails, and the caller says the image cannot be
/// described.
pub(super) async fn resolve_image_model(
    state: &ChatContext,
    model_id: Option<&str>,
) -> Result<LlmModel, String> {
    let models = chat_models(state);
    if models.is_empty() {
        return Err(no_chat_model_error());
    }
    let selected = model_id
        .and_then(|id| find_llm_model(&models, id).cloned())
        .or_else(|| default_chat_model(&models).cloned());
    let mut candidates: Vec<LlmModel> = Vec::new();
    if let Some(row) = selected.clone() {
        candidates.push(row);
    }
    let captions = caption_models(&models).into_iter().cloned().collect::<Vec<_>>();
    for row in delegable_rows(&captions, selected.as_ref())
        .into_iter()
        .chain(delegable_rows(&models, selected.as_ref()))
    {
        if !row.confirm_reads && !candidates.iter().any(|seen| seen.id == row.id) {
            candidates.push(row);
        }
    }
    for row in &candidates {
        if model_supports_images(state, row).await {
            return Ok(row.clone());
        }
    }
    Err(format!(
        "no configured model accepts image input (tried {})",
        candidates
            .iter()
            .map(|row| row.model.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    ))
}

/// Describe an image with `row`'s vision model; `prompt` is
/// [`super::language::Language::image_description_prompt`].
pub(super) async fn analyze_image(
    state: &ChatContext,
    row: &LlmModel,
    bytes: &[u8],
    mime: &str,
    prompt: &str,
) -> Result<String, String> {
    client_for(state, row)
        .describe_image(&state.chat.models, prompt, bytes, Some(mime), crate::common::http::INFERENCE_REQUEST_TIMEOUT)
        .await
}

/// The chat switcher's view of the table, for `/ai/status`. `with_urls`:
/// only an admin is told where each row's server is (SR-51).
pub(super) fn chat_models_json(models: &[LlmModel], with_urls: bool) -> Vec<Value> {
    let default_id = default_chat_model(models).map(|row| row.id.clone());
    models
        .iter()
        .map(|row| {
            let mut entry = json!({
                "id": row.id,
                "label": row.label,
                "provider": row.provider.as_str(),
                "model": row.model,
                "group": row.group,
                "caption": row.caption,
                "chat_default": default_id.as_deref() == Some(row.id.as_str()),
            });
            if with_urls {
                entry["url"] = Value::String(row.url.clone());
            }
            entry
        })
        .collect()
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
                        format!("data: {}\n\n", json!({"choices": [{"delta": {"content": format!("t{n}")}}]}))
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
    pub(in crate::ai_chat) async fn endless_body_server(status: u16, content_type: &'static str, piece: &'static str) -> String {
        use axum::routing::post;
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move || async move {
                let chunks = futures::stream::repeat_with(move || Ok::<_, std::convert::Infallible>(bytes::Bytes::from(piece.repeat(1024))));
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
mod chat_once_tests {
    use super::*;

    fn openai_row(base_url: String) -> LlmModel {
        let rows = crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base_url, "group": "cloud", "model": "m", "temperature": "", "context_length": 4096}]).to_string(),
        );
        llm_models(&rows).remove(0)
    }

    /// PA-194: a stop while the model streams ends the reply there, with
    /// what streamed so far (what the screen shows), instead of reading the
    /// rest of the answer.
    #[tokio::test]
    async fn a_stop_ends_the_reply_where_the_stream_is() {
        let state = crate::api::test_support::test_chat();
        let client = client_for(&state, &openai_row(test_server::slow_stream_server().await));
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
        let reply = run_turn_stoppable(stop, async { chat_once(&state, &client, vec![], None, true, Some(&tx), Some(1)).await })
            .await
            .expect("a stopped reply is still a reply");
        drop(tx);
        let streamed = watcher.await.unwrap();
        assert!(reply.content.starts_with("t0t1t2"), "{}", reply.content);
        assert!(streamed <= 4, "at most the chunk already in flight: {streamed}");
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "{:?}", started.elapsed());
    }

    /// SD-23: a server that streams one line that never ends, or a body that
    /// never ends, is cut off with an error at the limit; before, both grew
    /// in the backend's memory until the 600-second timeout.
    #[tokio::test]
    async fn an_endless_reply_is_cut_off_with_an_error() {
        let state = crate::api::test_support::test_chat();
        let chat = |base: String, stream: bool| {
            let client = client_for(&state, &openai_row(base));
            let state = state.clone();
            async move { chat_once(&state, &client, vec![], None, stream, None, None).await }
        };
        let started = std::time::Instant::now();
        // A streamed line with no newline.
        let error = chat(test_server::endless_body_server(200, "text/event-stream", "x").await, true).await.unwrap_err();
        assert!(error.contains("longer than"), "{error}");
        // A stream of events that never reaches [DONE].
        let events = "data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n";
        let error = chat(test_server::endless_body_server(200, "text/event-stream", events).await, true).await.unwrap_err();
        assert!(error.contains("longer than"), "{error}");
        // A non-stream body.
        let error = chat(test_server::endless_body_server(200, "application/json", " ").await, false).await.unwrap_err();
        assert!(error.contains("larger than"), "{error}");
        // The body of a failed answer is read only for its message.
        let error = chat(test_server::endless_body_server(500, "text/plain", "e").await, true).await.unwrap_err();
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
}

#[cfg(test)]
mod image_row_tests {
    use super::*;

    fn state_with_rows(rows: Value) -> ChatContext {
        let state = crate::api::test_support::test_chat();
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&rows.to_string()));
        state.settings.save(&config).unwrap();
        state.clone()
    }

    /// SC-54: when the chat's row takes no images, a picture is described
    /// only by a row a task could go to. A hosted API the user did not choose
    /// is not one; with nothing else, the description fails rather than
    /// going there. A hosted chat row's own API may describe it.
    #[tokio::test]
    async fn an_image_goes_only_where_a_task_could() {
        // The local row answers nothing (no images); the hosted one is a
        // vision model by its name and is never reached (.invalid).
        let local = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "llama3", "id": "local", "chat_default": true});
        let hosted = json!({"service": "openai", "url": "https://api.example.invalid/v1", "group": "cloud", "model": "gpt-4o", "id": "hosted"});
        let hosted_text = json!({"service": "openai", "url": "https://api.example.invalid/v1", "group": "cloud", "model": "gpt-text", "id": "hosted-text"});
        let state = state_with_rows(json!([local, hosted, hosted_text]));
        let refused = resolve_image_model(&state, Some("local")).await.unwrap_err();
        assert!(refused.contains("no configured model accepts image input"), "{refused}");
        assert!(!refused.contains("gpt-4o"), "{refused}");
        let same_api = resolve_image_model(&state, Some("hosted-text")).await.unwrap();
        assert_eq!(same_api.id, "hosted");
    }

    /// SD-68: a row that asks for each read to be confirmed is not where a
    /// picture goes when the chat's row cannot take it. The same row without
    /// the setting is.
    #[tokio::test]
    async fn an_image_does_not_go_to_a_row_that_confirms_reads() {
        let local = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "llama3", "id": "local", "chat_default": true});
        let vision = |confirm: bool| json!({"service": "openai", "url": "http://127.0.0.1:9/v1", "group": "gpu2", "model": "gpt-4o", "id": "vision", "confirm_reads": confirm});
        let state = state_with_rows(json!([local.clone(), vision(true)]));
        let refused = resolve_image_model(&state, Some("local")).await.unwrap_err();
        assert!(refused.contains("no configured model accepts image input"), "{refused}");
        assert!(!refused.contains("gpt-4o"), "{refused}");
        let state = state_with_rows(json!([local, vision(false)]));
        assert_eq!(resolve_image_model(&state, Some("local")).await.unwrap().id, "vision");
        // The selected row is the user's own pick, whatever it asks.
        let state = state_with_rows(json!([
            {"service": "openai", "url": "http://127.0.0.1:9/v1", "group": "gpu2", "model": "gpt-4o", "id": "vision", "chat_default": true, "confirm_reads": true}
        ]));
        assert_eq!(resolve_image_model(&state, Some("vision")).await.unwrap().id, "vision");
    }
}
