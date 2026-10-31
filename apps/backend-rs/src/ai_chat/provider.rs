//! Which LLM serves this chat turn (llm-model-rows-2026-09-20.md).
//!
//! The endpoint table holds one row per (endpoint, model). The chat turn
//! names a row by `model_id`, or falls back to the `chat_default` row; the
//! row is called through `common::llm::LlmClient`, which alone knows its API
//! family (architecture-review-llm-client-2026-10-18.md), so the agent loop
//! never asks which.

use super::*;
use crate::common::config::{
    caption_models, default_chat_model, find_llm_model,
    LlmModel, DEFAULT_AI_ENDPOINT_GROUP,
};
use crate::common::arbiter::gpu::LeaseClass;
use crate::services::row_choice::RowUse;
use crate::common::llm::{LlmClient, LlmHttp, ReplySink};
use crate::common::thinking::{ThinkingAsk, ThinkingLevel};

/// Every LLM row with a model, in table order (what the chat switcher lists).
pub(super) fn chat_models(state: &ChatContext) -> Vec<LlmModel> {
    let app = state.settings.current();
    app.llm_models()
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

/// The rows a turn runs with, resolved once at its start
/// (architecture-review-turn-context-2026-10-18.md AR-65): the table's LLM
/// rows as they were then, the row the turn runs on, and its client. What in
/// the turn asks "which row" (the tools it offers, the row an image goes to,
/// a task's rows, `confirm_reads`, a read card, the title at the end) asks
/// this, so a settings change in the middle of a turn cannot send one step to
/// one row and check `confirm_reads` on another, and an id the table no
/// longer has falls back to the default row once, not at each place.
#[derive(Debug, Clone)]
pub(super) struct TurnModels {
    rows: Arc<Vec<LlmModel>>,
    client: LlmClient,
    /// The user's thinking switch for the turn; a task's child follows it.
    thinking: Option<bool>,
    /// The depth the user chose; a task's child follows it where its row
    /// offers it.
    thinking_level: Option<ThinkingLevel>,
}

impl TurnModels {
    /// The row named by `model_id` when the table still has it, else the
    /// `chat_default` row (else the first). `Err` when the table has no LLM
    /// row with a model.
    pub(super) fn resolve(state: &ChatContext, model_id: Option<&str>) -> Result<Self, String> {
        Self::resolve_for_turn(state, model_id).map(|(models, _)| models)
    }

    /// [`Self::resolve`], with the use of the row the turn holds while it
    /// runs: the other uses that pick among rows (the captions' and the
    /// subtitles') count it (`services::row_choice`).
    pub(super) fn resolve_for_turn(state: &ChatContext, model_id: Option<&str>) -> Result<(Self, RowUse), String> {
        let rows = chat_models(state);
        let row = model_id
            .and_then(|id| find_llm_model(&rows, id))
            .or_else(|| default_chat_model(&rows))
            .cloned()
            .ok_or_else(no_chat_model_error)?;
        let used = state.row_choice.use_row(&row);
        Ok((Self { client: client_for(state, &row), rows: Arc::new(rows), thinking: None, thinking_level: None }, used))
    }

    /// The turn as the user's thinking switch says (`ChatRequest::thinking`).
    pub(super) fn with_thinking(mut self, thinking: Option<bool>) -> Self {
        self.client = self.client.with_thinking(ThinkingAsk::from_switch(thinking));
        self.thinking = thinking;
        self
    }

    /// The turn at the depth the user chose (`ChatRequest::thinking_level`);
    /// the row decides whether it is offered (`thinking::pick_level`).
    pub(super) fn with_thinking_level(mut self, level: Option<ThinkingLevel>) -> Self {
        self.client = self.client.with_thinking_level(level);
        self.thinking_level = level;
        self
    }

    /// The depth the user chose, for a card that runs the turn's tasks.
    pub(super) fn thinking_level_chosen(&self) -> Option<ThinkingLevel> {
        self.thinking_level
    }

    /// The user's thinking switch, for a card that runs the turn's tasks
    /// after the click.
    pub(super) fn thinking_switch(&self) -> Option<bool> {
        self.thinking
    }

    /// Another row of the same table: a task's child, which thinks as the
    /// turn does, at its own row's depth.
    pub(super) fn on(&self, state: &ChatContext, row: &LlmModel) -> Self {
        Self { rows: self.rows.clone(), client: client_for(state, row).with_thinking(self.client.thinking_ask()).with_thinking_level(self.thinking_level),
            thinking: self.thinking,
            thinking_level: self.thinking_level,
        }
    }

    /// The row the turn runs on.
    pub(super) fn row(&self) -> &LlmModel {
        self.client.row()
    }

    pub(super) fn client(&self) -> &LlmClient {
        &self.client
    }

    /// The table's LLM rows as the turn found them.
    pub(super) fn rows(&self) -> &[LlmModel] {
        &self.rows
    }

    /// A turn on a stand-in row that nothing answers, for the tests of the
    /// tools.
    #[cfg(test)]
    pub(super) fn for_test(state: &ChatContext) -> Self {
        let rows = crate::common::config::llm_models(&crate::common::config::parse_ai_endpoints(
            &json!([{"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "m", "id": "test-row"}]).to_string(),
        ), &Default::default());
        Self { client: client_for(state, &rows[0]), rows: Arc::new(rows), thinking: None, thinking_level: None }
    }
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
    /// Which drafts of a file being written go out (`tool_draft`).
    drafts: crate::common::tool_draft::DraftThrottle,
}

impl ReplySink for StepEvents<'_> {
    /// What the step read, as the server said it before answering: the
    /// gauge moves now rather than when the answer is done.
    async fn prompt_read(&mut self, usage: ContextUsage) {
        if let Some(tx) = self.tx {
            let _ = tx.send(context_event(self.step, usage, false)).await;
        }
    }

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

    /// A file being written: which file, how many lines so far, never the
    /// text. Its own event: `tool_progress` is a tool's progress line.
    async fn tool_draft(&mut self, draft: &crate::common::tool_draft::ToolDraft) {
        let Some(tx) = self.tx else { return };
        if !self.drafts.allows(draft, std::time::Instant::now()) {
            return;
        }
        let mut fields = vec![
            ("index", Value::from(draft.index)),
            ("tool", Value::String(draft.tool.clone())),
            ("lines", Value::from(draft.lines)),
            ("bytes", Value::from(draft.bytes)),
        ];
        if let Some(target) = &draft.target {
            fields.push(("target", Value::String(target.clone())));
        }
        if let Some(step) = self.step {
            fields.push(("step", Value::from(step)));
        }
        let _ = tx.send(json_event("tool_draft", fields)).await;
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
    let mut sink = StepEvents { tx: events, step, drafts: Default::default() };
    // One of the row's slots for the call, and only for it
    // (chat-features-2026-10-22.md L). A turn stopped while waiting gets no reply.
    let _slot = tokio::select! {
        slot = state.llm_slots.acquire(client.row()) => slot,
        _ = until_turn_stopped() => return Ok(AssistantReply::default()),
    };
    // The row's model, used for the call and only for it: another call of
    // the same model goes on beside it, a different one on the group waits,
    // and nobody unloads the model while it answers
    // (ai-router-2026-11-01.md section 3). A hosted API has none to keep.
    let _model = tokio::select! {
        held = crate::common::gpu_group::use_llm(client.row(), LeaseClass::Interactive, crate::common::gpu_group::CHAT_MODEL_WAIT) => held.map_err(|busy| busy.to_string())?,
        _ = until_turn_stopped() => return Ok(AssistantReply::default()),
    };
    client.chat(&state.llm_models, messages, tools, stream, &mut sink, until_turn_stopped()).await
}

/// A model the index worker needs (`api::ai_chat::make_llm_ready`): its
/// server's facts, a missing Ollama model pulled in the chat's table, one
/// pull per model at a time.
pub(crate) async fn make_ready(state: &ChatContext, row: &LlmModel) -> Result<(), String> {
    client_for(state, row).facts(&state.llm_models).await.map(|_| ())
}

/// Whether `row`'s model takes images (`LlmClient::image_capability`: its
/// server, else the row).
pub(super) async fn model_supports_images(state: &ChatContext, row: &LlmModel) -> bool {
    match client_for(state, row).image_capability(&state.llm_models).await {
        Ok(images) => images,
        Err(error) => {
            tracing::warn!(model = row.model, %error, "the vision check failed");
            false
        }
    }
}

/// Whether the turn's own row takes images (so tool results can attach
/// them directly instead of captioning first).
pub(super) async fn turn_takes_images(state: &ChatContext, models: &TurnModels) -> bool {
    model_supports_images(state, models.row()).await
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
pub(super) async fn resolve_image_model(state: &ChatContext, models: &TurnModels) -> Result<LlmModel, String> {
    let selected = models.row();
    let mut candidates: Vec<LlmModel> = vec![selected.clone()];
    let captions = caption_models(models.rows()).into_iter().cloned().collect::<Vec<_>>();
    for row in delegable_rows(&captions, Some(selected), &state.liveness)
        .into_iter()
        .chain(delegable_rows(models.rows(), Some(selected), &state.liveness))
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
    // The row's model, used for the description (the caption's rows are the
    // same as the chat's when the model is shared: it is not loaded again).
    let _model = crate::common::gpu_group::use_llm(row, LeaseClass::Interactive, crate::common::gpu_group::CHAT_MODEL_WAIT)
        .await
        .map_err(|busy| busy.to_string())?;
    client_for(state, row)
        .describe_image(&state.llm_models, prompt, bytes, Some(mime), crate::common::http::INFERENCE_REQUEST_TIMEOUT)
        .await
}

/// One LLM row as the chat's model menu (and the dashboard) reads it from
/// `/ai/status`.
#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ChatModelRow {
    pub id: String,
    pub label: String,
    pub provider: &'static str,
    pub model: String,
    pub group: String,
    /// Checked for the RAG index's captions.
    pub caption: bool,
    pub chat_default: bool,
    /// Whether the row's server answered the last round; null is not asked
    /// yet. A row whose server was found down is not listed at all
    /// (`chat_model_rows`).
    pub reachable: Option<bool>,
    /// How the model thinks (chat-features-2026-10-22.md T): the row's own
    /// setting, else what its server said. The chat offers "off" for a
    /// `toggle` row only; null is not asked yet.
    pub thinking: Option<crate::common::thinking::ThinkingSupport>,
    /// The depths the user may choose from on this row (the admin's list,
    /// where a depth is sent at all); empty = the user does not choose.
    pub thinking_levels: Vec<ThinkingLevel>,
    /// The row's own depth, when it is one of `thinking_levels`: the chat
    /// checks it until the user picks one. Null: the server's default, or
    /// not one of the choices.
    pub thinking_level: Option<ThinkingLevel>,
    /// Whether the model takes images (its server, else the row); null is
    /// not asked yet.
    pub images: Option<bool>,
    /// Where the row's server is: an admin's only (SR-51).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub url: Option<String>,
}

/// The rows the chat's model menu offers: those whose server was not found
/// down by the last liveness round (one not asked yet is offered). A row
/// that does not answer is not shown, as a feature whose engine does not
/// answer is not (ai-feature-availability-2026-10-27.md); it comes back with
/// its server.
pub(super) fn chat_model_rows(
    models: &[LlmModel],
    with_urls: bool,
    liveness: &crate::services::liveness::Liveness,
    catalog: &crate::common::llm::ModelCatalog<crate::common::ollama::Pulls>,
) -> Vec<ChatModelRow> {
    use crate::services::liveness::Reach;
    let default_id = default_chat_model(models).map(|row| row.id.clone());
    models
        .iter()
        .filter(|row| liveness.answers(row.provider.as_str(), &row.url))
        .map(|row| {
            let thinking_levels = liveness.models.choosable_levels(row, catalog.refuses_thinking(&row.id), &catalog.refused_levels(&row.id));
            ChatModelRow {
                id: row.id.clone(),
                label: row.label.clone(),
                provider: row.provider.as_str(),
                model: row.model.clone(),
                group: row.group.clone(),
                caption: row.caption,
                chat_default: default_id.as_deref() == Some(row.id.as_str()),
                reachable: (liveness.reach_of(row.provider.as_str(), &row.url) == Reach::Up).then_some(true),
                thinking: liveness.models.thinking(row, catalog.refuses_thinking(&row.id)),
                thinking_level: row.thinking_level.filter(|level| thinking_levels.contains(level)),
                thinking_levels,
                images: liveness.models.images(row),
                url: with_urls.then(|| row.url.clone()),
            }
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
        crate::common::config::llm_models(&rows, &Default::default()).remove(0)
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

    /// The row's model is in use at the arbiter for the length of the call
    /// and only for it.
    #[tokio::test]
    async fn a_call_uses_its_rows_model_until_it_ends() {
        let state = crate::api::test_support::test_chat();
        let group = format!("use-test-{}", Uuid::new_v4().simple());
        let base_url = test_server::slow_stream_server().await;
        let rows = crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base_url, "group": group, "model": "used-model", "temperature": "", "context_length": 4096}]).to_string(),
        );
        let row = crate::common::config::llm_models(&rows, &Default::default()).remove(0);
        let users = || {
            crate::common::arbiter::arbiter()
                .gpu
                .snapshot()
                .into_iter()
                .find(|snapshot| snapshot.group == group)
                .and_then(|snapshot| snapshot.models.into_iter().find(|model| model.model == "used-model").map(|model| model.users))
        };
        let client = client_for(&state, &row);
        let call = tokio::spawn({
            let state = state.clone();
            async move { chat_once(&state, &client, vec![], None, true, None, None).await }
        });
        let started = std::time::Instant::now();
        while users() != Some(1) {
            assert!(started.elapsed() < std::time::Duration::from_secs(5), "the call never held its model: {:?}", users());
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        call.abort();
        let _ = call.await;
        assert_eq!(users(), Some(0), "the use is given back when the call ends, aborted or not");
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

    /// A row of one slot takes its calls one at a time, three tasks'
    /// children included; a row of two takes two (chat-features-2026-10-22.md L).
    #[tokio::test]
    async fn a_row_takes_its_calls_up_to_its_limit() {
        use axum::routing::post;
        use std::sync::atomic::{AtomicUsize, Ordering};
        let (now, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let (seen_now, seen_most) = (now.clone(), most.clone());
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move || {
                let (now, most) = (seen_now.clone(), seen_most.clone());
                async move {
                    let running = now.fetch_add(1, Ordering::SeqCst) + 1;
                    most.fetch_max(running, Ordering::SeqCst);
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    now.fetch_sub(1, Ordering::SeqCst);
                    axum::Json(json!({"choices": [{"message": {"content": "ok"}}]}))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let state = crate::api::test_support::test_chat();
        let run = |limit: u32| {
            let state = state.clone();
            let url = url.clone();
            async move {
                let rows = crate::common::config::parse_ai_endpoints(
                    &json!([{"service": "openai", "url": url, "group": "gpu1", "model": format!("m{limit}"), "max_parallel": limit}]).to_string(),
                );
                let client = client_for(&state, &crate::common::config::llm_models(&rows, &Default::default())[0]);
                let calls = (0..3).map(|_| chat_once(&state, &client, vec![], None, false, None, None));
                futures::future::join_all(calls).await.into_iter().for_each(|reply| assert_eq!(reply.unwrap().content, "ok"));
            }
        };
        run(1).await;
        assert_eq!(most.swap(0, Ordering::SeqCst), 1);
        run(2).await;
        assert_eq!(most.load(Ordering::SeqCst), 2);
    }

    /// The user's switch reaches the turn's row and a task's child on
    /// another row, each at its own row's depth (chat-features-2026-10-22.md
    /// T, decisions 5 and 11).
    #[tokio::test]
    async fn the_switch_reaches_the_turn_and_its_children() {
        use axum::routing::post;
        let bodies = Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
        let kept = bodies.clone();
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move |axum::Json(body): axum::Json<Value>| {
                let kept = kept.clone();
                async move {
                    kept.lock().unwrap().push(body);
                    axum::Json(json!({"choices": [{"message": {"content": "ok"}}]}))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let state = crate::api::test_support::test_chat();
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([
                {"service": "openai", "url": url, "group": "cloud", "model": "a", "id": "a", "thinking": "toggle", "thinking_level": "high", "thinking_levels": ["low", "high"]},
                {"service": "openai", "url": url, "group": "cloud", "model": "b", "id": "b", "thinking": "toggle", "thinking_level": "low", "thinking_levels": ["medium", "high"]},
            ])
            .to_string(),
        ));
        state.settings.save(&config).unwrap();
        let efforts = || bodies.lock().unwrap().drain(..).map(|body| body["reasoning_effort"].clone()).collect::<Vec<_>>();

        let on = TurnModels::resolve(&state, None).unwrap();
        chat_once(&state, on.client(), vec![], None, false, None, None).await.unwrap();
        let child = on.on(&state, &on.rows()[1]);
        chat_once(&state, child.client(), vec![], None, false, None, None).await.unwrap();
        assert_eq!(efforts(), [json!("high"), json!("low")]);

        let off = TurnModels::resolve(&state, None).unwrap().with_thinking(Some(false));
        assert_eq!(off.thinking_switch(), Some(false));
        chat_once(&state, off.client(), vec![], None, false, None, None).await.unwrap();
        let child = off.on(&state, &off.rows()[1]);
        chat_once(&state, child.client(), vec![], None, false, None, None).await.unwrap();
        assert_eq!(efforts(), [json!("none"), json!("none")]);

        // The depth the user chose: a row uses it where it offers it, and a
        // task's child follows it by the same rule.
        let medium = TurnModels::resolve(&state, None).unwrap().with_thinking_level(Some(ThinkingLevel::Medium));
        assert_eq!(medium.thinking_level_chosen(), Some(ThinkingLevel::Medium));
        chat_once(&state, medium.client(), vec![], None, false, None, None).await.unwrap();
        let child = medium.on(&state, &medium.rows()[1]);
        chat_once(&state, child.client(), vec![], None, false, None, None).await.unwrap();
        assert_eq!(efforts(), [json!("high"), json!("medium")], "the first row does not offer medium; the second does");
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

    /// AR-65: a turn keeps the rows it started with. A row taken out of the
    /// table in the middle of the turn is still the one its steps, cards and
    /// pictures use; a turn that starts after it falls back to the default.
    #[test]
    fn a_turn_keeps_the_rows_it_started_with() {
        let local = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "llama3", "id": "local"});
        let other = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu2", "model": "qwen", "id": "other", "confirm_reads": true});
        let state = state_with_rows(json!([local.clone(), other]));
        let models = TurnModels::resolve(&state, Some("other")).unwrap();
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&json!([local]).to_string()));
        state.settings.save(&config).unwrap();
        assert_eq!(models.row().id, "other");
        assert!(models.row().confirm_reads);
        assert_eq!(models.rows().len(), 2);
        assert_eq!(TurnModels::resolve(&state, Some("other")).unwrap().row().id, "local");
    }

    /// SC-54: when the chat's row takes no images, a picture is described
    /// only by a row a task could go to. A hosted API the user did not choose
    /// is not one; with nothing else, the description fails rather than
    /// going there. A hosted chat row's own API may describe it.
    #[tokio::test]
    async fn an_image_goes_only_where_a_task_could() {
        // The local row answers nothing (no images); the hosted one takes
        // images by its row and is never reached (.invalid).
        let local = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "llama3", "id": "local"});
        let hosted = json!({"service": "openai", "url": "https://api.example.invalid/v1", "group": "cloud", "model": "gpt-4o", "id": "hosted", "images": true});
        let hosted_text = json!({"service": "openai", "url": "https://api.example.invalid/v1", "group": "cloud", "model": "gpt-text", "id": "hosted-text"});
        let state = state_with_rows(json!([local, hosted, hosted_text]));
        let refused = resolve_image_model(&state, &TurnModels::resolve(&state, Some("local")).unwrap()).await.unwrap_err();
        assert!(refused.contains("no configured model accepts image input"), "{refused}");
        assert!(!refused.contains("gpt-4o"), "{refused}");
        let same_api = resolve_image_model(&state, &TurnModels::resolve(&state, Some("hosted-text")).unwrap()).await.unwrap();
        assert_eq!(same_api.id, "hosted");
    }

    /// SD-68: a row that asks for each read to be confirmed is not where a
    /// picture goes when the chat's row cannot take it. The same row without
    /// the setting is.
    #[tokio::test]
    async fn an_image_does_not_go_to_a_row_that_confirms_reads() {
        let local = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "llama3", "id": "local"});
        let vision = |confirm: bool| json!({"service": "openai", "url": "http://127.0.0.1:9/v1", "group": "gpu2", "model": "gpt-4o", "id": "vision", "images": true, "confirm_reads": confirm});
        let state = state_with_rows(json!([local.clone(), vision(true)]));
        let refused = resolve_image_model(&state, &TurnModels::resolve(&state, Some("local")).unwrap()).await.unwrap_err();
        assert!(refused.contains("no configured model accepts image input"), "{refused}");
        assert!(!refused.contains("gpt-4o"), "{refused}");
        let state = state_with_rows(json!([local, vision(false)]));
        assert_eq!(resolve_image_model(&state, &TurnModels::resolve(&state, Some("local")).unwrap()).await.unwrap().id, "vision");
        // The selected row is the user's own pick, whatever it asks.
        let state = state_with_rows(json!([
            {"service": "openai", "url": "http://127.0.0.1:9/v1", "group": "gpu2", "model": "gpt-4o", "id": "vision", "images": true, "confirm_reads": true}
        ]));
        assert_eq!(resolve_image_model(&state, &TurnModels::resolve(&state, Some("vision")).unwrap()).await.unwrap().id, "vision");
    }

    /// chat-features-2026-10-22.md B: a file being written goes out as its own
    /// `tool_draft` event (not `tool_progress`, which is a tool's progress
    /// line), without the text, and not on every token.
    #[tokio::test]
    async fn a_draft_is_its_own_event_and_is_thinned_out() {
        use crate::common::tool_draft::ToolDraft;
        let (tx, mut rx) = mpsc::channel(64);
        let mut sink = StepEvents { tx: Some(&tx), step: Some(2), drafts: Default::default() };
        let draft = |lines: usize| ToolDraft { index: 1, tool: "write_file".into(), target: Some("/a.md".into()), lines, bytes: lines * 9 };
        for lines in 0..10 {
            sink.tool_draft(&draft(lines)).await;
        }
        drop(sink);
        drop(tx);
        let mut events = Vec::new();
        while let Some(event) = rx.recv().await {
            events.push(event);
        }
        assert!(events.len() <= 4, "{} events", events.len());
        assert_eq!(events[0]["type"], "tool_draft");
        assert_eq!(events[0]["target"], "/a.md");
        assert_eq!((events[0]["step"].as_u64(), events[0]["index"].as_u64()), (Some(2), Some(1)));
        assert!(events.iter().all(|event| event.get("content").is_none() && event.get("message").is_none()));
    }
}
