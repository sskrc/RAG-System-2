//! Which model serves a turn's step, and the step itself
//! (chat-product-split-2026-11-07.md section 2, C2).
//!
//! A turn runs on a row of one connection (`rows`): a row of AI-Router's (a
//! bundle of its rows is one row to a caller: `ai-chat-move-back-c8-2026-11-20.md`),
//! called in Anthropic's form with the extension headers (`router_call`), or a
//! model of an external API, called through `llm-wire`'s client. Which row of a
//! bundle answers, the row's slots and its GPU are AI-Router's, and it keeps a
//! conversation on its row: a step here holds nothing of them and does not ask.

use super::*;
use ai_contract::thinking::{ThinkingAsk, ThinkingLevel, ThinkingMode};
use llm_wire::llm::{LlmClient, ReplySink};
use llm_wire::openai_compat as oai;
use crate::step_retry::StepFailure;
use ai_router_client::extensions::Wait;

/// The clients an LLM row is called through (`llm_wire::llm::LlmHttp`): the AI
/// client for a server of the operator's network, the external one for a
/// provider's API.
pub fn llm_http(clients: &rag_core::http::ChatClients) -> llm_wire::llm::LlmHttp {
    llm_wire::llm::LlmHttp { ai: clients.ai.clone(), external: clients.external.clone() }
}

/// `row`'s client: what of the row a call reads. A step goes through a
/// [`RowClient`], which keeps the row with it.
fn client_for(state: &ChatContext, row: &ModelRow) -> LlmClient {
    LlmClient::new(&row.wire, &llm_http(&state.clients))
}

/// A row and its client, made together.
#[derive(Debug, Clone)]
pub struct RowClient {
    row: ModelRow,
    client: LlmClient,
}

impl RowClient {
    pub fn new(state: &ChatContext, row: &ModelRow) -> Self {
        Self { row: row.clone(), client: client_for(state, row) }
    }

    pub fn row(&self) -> &ModelRow {
        &self.row
    }

    pub fn client(&self) -> &LlmClient {
        &self.client
    }

    /// The same row, asking `ask` of the model's thinking.
    fn with_thinking(self, ask: ThinkingAsk) -> Self {
        Self { client: self.client.with_thinking(ask), ..self }
    }

    /// The same row, asked not to think: a step asked again after its
    /// thinking went round in a circle (`thought_loop`).
    pub fn without_thinking(self) -> Self {
        self.with_thinking(ThinkingAsk::Off)
    }

    /// The same row, at the depth the user chose.
    fn with_thinking_level(self, level: Option<ThinkingLevel>) -> Self {
        Self { client: self.client.with_thinking_level(level), ..self }
    }

    /// What a step on AI-Router asks of the model's thinking: what the user asked,
    /// which AI-Router reads for the row that answers (`thinking` and
    /// `output_config.effort`), whatever the row's server says. A depth goes when
    /// the row or the bundle offers it.
    fn router_thinking(&self) -> ThinkingMode {
        let wire = &self.row.wire;
        let level = ai_contract::thinking::pick_level(self.client.thinking_level_chosen(), &wire.thinking_levels, wire.thinking_level);
        match self.client.thinking_ask() {
            ThinkingAsk::On => ThinkingMode::On(level),
            ThinkingAsk::Off | ThinkingAsk::Least => ThinkingMode::Off,
        }
    }
}

pub fn no_chat_model_error() -> String {
    "no chat model is configured: the turn's connection has no model".to_string()
}

/// The rows a turn runs with, resolved once at its start
/// (architecture-review-turn-context-2026-10-18.md AR-65): the rows of the
/// turn's connection as they were then, the row the turn runs on, and its
/// client. What in the turn asks "which row" (the tools it offers, the row an
/// image goes to, a task's rows, `confirm_reads`, a read card) asks this.
#[derive(Debug, Clone)]
pub struct TurnModels {
    rows: Arc<Vec<ModelRow>>,
    /// The row the turn runs on, with its client.
    call: RowClient,
    /// The user's thinking switch for the turn; a task's child follows it.
    thinking: Option<bool>,
    /// The depth the user chose; a task's child follows it where its row
    /// offers it.
    thinking_level: Option<ThinkingLevel>,
}

impl TurnModels {
    /// The row named by `model_id` when the settings have it, else the first.
    /// `Err` when the settings have no row.
    pub fn resolve(state: &ChatContext, model_id: Option<&str>) -> Result<Self, String> {
        let rows = state.settings.current().llm_rows.clone();
        let row = model_id.and_then(|id| find_named(&rows, id)).or_else(|| rows.first()).cloned().ok_or_else(no_chat_model_error)?;
        Ok(Self { call: RowClient::new(state, &row), rows: Arc::new(rows), thinking: None, thinking_level: None })
    }

    /// The turn as the user's thinking switch says (`ChatRequest::thinking`).
    pub fn with_thinking(mut self, thinking: Option<bool>) -> Self {
        self.call = self.call.with_thinking(ThinkingAsk::from_switch(thinking));
        self.thinking = thinking;
        self
    }

    /// The turn at the depth the user chose (`ChatRequest::thinking_level`);
    /// the row decides whether it is offered (`thinking::pick_level`).
    pub fn with_thinking_level(mut self, level: Option<ThinkingLevel>) -> Self {
        self.call = self.call.with_thinking_level(level);
        self.thinking_level = level;
        self
    }

    /// The depth the user chose, for a card that runs the turn's tasks.
    pub fn thinking_level_chosen(&self) -> Option<ThinkingLevel> {
        self.thinking_level
    }

    /// The user's thinking switch, for a card that runs the turn's tasks
    /// after the click.
    pub fn thinking_switch(&self) -> Option<bool> {
        self.thinking
    }

    /// Another row of the same connection: a task's child, which thinks as the
    /// turn does, at its own row's depth.
    pub fn on(&self, state: &ChatContext, row: &ModelRow) -> Self {
        Self {
            rows: self.rows.clone(),
            call: RowClient::new(state, row).with_thinking(self.call.client.thinking_ask()).with_thinking_level(self.thinking_level),
            thinking: self.thinking,
            thinking_level: self.thinking_level,
        }
    }

    /// The row (or the bundle) the turn names.
    pub fn row(&self) -> &ModelRow {
        self.call.row()
    }

    pub fn client(&self) -> &LlmClient {
        self.call.client()
    }

    /// The row the turn runs on with its client, as a step takes it
    /// ([`chat_once`]).
    pub fn call(&self) -> &RowClient {
        &self.call
    }

    /// The rows of the turn's connection as the turn found them.
    pub fn rows(&self) -> &[ModelRow] {
        &self.rows
    }

    /// The row whose the turn's steps are, as a card names it (SE-33): what is
    /// handed on after the click goes to it alone. Always its key
    /// (`<connection>/<name>`), so a row of another connection with the same name
    /// is another row. A row of AI-Router's is one model to the turn, a bundle
    /// too: which of its rows answers is AI-Router's, and it keeps the
    /// conversation on its row (`ai-chat-move-back-c8-2026-11-20.md`).
    pub fn served(&self) -> String {
        self.call.row().id.clone()
    }

    /// The row the turn's steps go to, as a row of its connection. What a task's
    /// child may be sent is decided by it (`delegable_rows`).
    pub fn steps_row(&self) -> ModelRow {
        self.call.row().clone()
    }

    /// The row a turn's events report (`turn_started.row`, `turn_end.row`), by
    /// its connection's name of it.
    pub fn shown_row(&self) -> String {
        self.row().name.clone()
    }

    /// The row a card of this turn names, as the card shows it.
    pub fn card_row(&self) -> CardRow {
        let row = self.call.row();
        CardRow { id: self.served(), label: row.label.clone(), confirm_reads: row.confirm_reads }
    }

    /// The turn that tells the model of an answered card goes to the row the
    /// card named (`named`, a row's key; `None`: the first row): only that row is
    /// handed the result (SE-33). Already on it, or able to name it (a row of the
    /// connection, with the same connection and name), the turn runs on it. A row
    /// it cannot name (a row of another connection; a card that names no row) it
    /// cannot be held to: false, and the result is withheld.
    pub fn follow_on(&mut self, state: &ChatContext, named: Option<&str>) -> bool {
        let named = match named.map(str::trim).filter(|id| !id.is_empty()) {
            Some(id) => id.to_string(),
            None => match self.rows.first() {
                Some(row) => row.id.clone(),
                None => return false,
            },
        };
        if !is_key(&named) {
            return false;
        }
        if self.served() == named {
            return true;
        }
        let Some(row) = find_row(&self.rows, &named).cloned() else {
            return false;
        };
        self.call = RowClient::new(state, &row).with_thinking(self.call.client.thinking_ask()).with_thinking_level(self.thinking_level);
        true
    }

    /// Whether the row's server says what a step read before it answers. A step
    /// on AI-Router does not: AI-Router says it at the reply's end
    /// (`message_delta`), and its `message_start` holds 0 for most rows.
    pub fn says_prompt_first(&self) -> bool {
        !self.row().on_router() && self.client().says_prompt_first()
    }

    /// The window the turn's row runs in: what AI-Router said of the row or the
    /// bundle, else what the model's server or the connection's file says.
    pub async fn window(&self, state: &ChatContext) -> Option<u64> {
        if self.row().on_router() {
            return self.row().wire.context_length;
        }
        state.llm_models.window(self.client()).await
    }

    /// A turn on a stand-in row that nothing answers, for the tests of the
    /// tools.
    #[cfg(any(test, feature = "test-support"))]
    pub fn for_test(state: &ChatContext) -> Self {
        let rows = crate::testing::rows_of(json!([{"service": "openai", "url": "http://127.0.0.1:9/v1", "model": "m", "id": "test-row"}]));
        Self { call: RowClient::new(state, &rows[0]), rows: Arc::new(rows), thinking: None, thinking_level: None }
    }
}

/// Whether `id` may be a row's key (`ModelRow::key`): a card from before the
/// keys, or one that names no row, is not.
pub fn is_key(id: &str) -> bool {
    id.split_once('/').is_some_and(|(connection, name)| !connection.is_empty() && !name.is_empty())
}

/// A step's pieces as the chat's events: answer text as `draft_token`,
/// reasoning as `thinking`, both tagged with `step`; and the waits for a slot.
pub struct StepEvents<'a> {
    pub tx: Option<&'a mpsc::Sender<Value>>,
    pub step: Option<usize>,
    /// Which drafts of a file being written go out (`tool_draft`).
    pub drafts: llm_wire::tool_draft::DraftThrottle,
    /// How long the step wrote (`GenerationSpeed`).
    pub clock: WritingClock,
    /// The watch over the step's thinking: once it goes round in a circle,
    /// `cut` ends the step where it is (chat-thinking-loop-2026-11-30.md).
    pub thought: ThoughtLoop,
    pub cut: tokio_util::sync::CancellationToken,
}

impl<'a> StepEvents<'a> {
    pub fn new(tx: Option<&'a mpsc::Sender<Value>>, step: Option<usize>) -> Self {
        Self { tx, step, drafts: Default::default(), clock: WritingClock::default(), thought: ThoughtLoop::default(), cut: Default::default() }
    }
}

/// A step's reply, how fast it wrote, and whether it was cut because its
/// thinking went round in a circle (`ThoughtLoop`): its reply is then what
/// had come, which is no answer.
#[derive(Debug)]
pub struct TimedStep {
    pub reply: AssistantReply,
    pub speed: Option<GenerationSpeed>,
    pub wound: bool,
}

/// What a step whose thinking went round in a circle fails with, where the
/// step is not asked again (`chat_once`).
pub const WOUND_THOUGHT_ERROR: &str = "the model's thinking went round in a circle, and the step was cut";

/// The clock of a step's writing (`GenerationSpeed`): it starts with the
/// first piece that comes, of any kind, and stands still while AI-Router says
/// the step waits; the next piece starts it again. The end of the call stops
/// it, not the last piece: the arguments of a call no draft shows are written
/// after it.
#[derive(Debug, Default)]
pub struct WritingClock {
    since: Option<std::time::Instant>,
    ran: std::time::Duration,
    runs: u64,
}

impl WritingClock {
    pub fn piece(&mut self, now: std::time::Instant) {
        if self.since.is_none() {
            self.since = Some(now);
            self.runs += 1;
        }
    }

    pub fn wait(&mut self, now: std::time::Instant) {
        if let Some(since) = self.since.take() {
            self.ran += now.saturating_duration_since(since);
        }
    }

    /// The step's speed once its call is over, from the server's count of
    /// what it wrote.
    pub fn speed(mut self, reply: &AssistantReply, now: std::time::Instant) -> Option<GenerationSpeed> {
        self.wait(now);
        GenerationSpeed::of_step(reply.usage?.completion_tokens, self.runs, self.ran)
    }
}

impl StepEvents<'_> {
    async fn send(&self, event: LoopEvent) {
        if let Some(tx) = self.tx {
            let _ = tx.send(event.into_value()).await;
        }
    }

    /// The step waits for a slot, with `ahead` calls before it when that is known.
    async fn slot_wait(&self, ahead: Option<usize>) {
        self.send(LoopEvent::Status { stage: "slot_wait".to_string(), ahead, completed: None, total: None, detail: None, step: None }).await;
    }


    /// The step waits for the GPU's turn, with `ahead` calls before it.
    async fn queue_wait(&self, ahead: usize) {
        self.send(LoopEvent::Status { stage: "queue_wait".to_string(), ahead: Some(ahead), completed: None, total: None, detail: None, step: None }).await;
    }
}

impl ReplySink for StepEvents<'_> {
    /// What the step read, as the server said it before answering: the
    /// gauge moves now rather than when the answer is done.
    async fn prompt_read(&mut self, usage: ContextUsage) {
        self.send(LoopEvent::context(self.step, usage, false)).await;
    }

    async fn content(&mut self, text: &str) {
        self.clock.piece(std::time::Instant::now());
        self.send(LoopEvent::DraftToken { content: text.to_string(), step: self.step }).await;
    }

    async fn thinking(&mut self, text: &str) {
        self.clock.piece(std::time::Instant::now());
        if self.thought.wound() {
            return;
        }
        self.send(LoopEvent::Thinking { content: text.to_string(), step: self.step }).await;
        if self.thought.feed(text) {
            self.cut.cancel();
        }
    }

    /// A file being written: which file, how many lines so far, never the
    /// text. Its own event: `tool_progress` is a tool's progress line.
    async fn tool_draft(&mut self, draft: &llm_wire::tool_draft::ToolDraft) {
        self.clock.piece(std::time::Instant::now());
        if self.tx.is_none() || !self.drafts.allows(draft, std::time::Instant::now()) {
            return;
        }
        self.send(LoopEvent::ToolDraft { index: draft.index, tool: draft.tool.clone(), lines: draft.lines, bytes: draft.bytes, target: draft.target.clone(), step: self.step }).await;
    }
}

impl RouterSink for StepEvents<'_> {
    /// What AI-Router says the step waits for, as the screen has the words for
    /// it: `slot` is `slot_wait` and `queue` is `queue_wait` (both with how many
    /// are ahead), `loading` is `model_loading`; when the wait is over, back to
    /// the answer's status (`inference`), also when words have streamed already
    /// (a later step of the same stream).
    async fn waiting(&mut self, wait: Wait) {
        use ai_router_client::extensions::WaitStage;
        let ahead = usize::try_from(wait.ahead).unwrap_or(usize::MAX);
        if !wait.done {
            self.clock.wait(std::time::Instant::now());
        }
        match (wait.done, wait.stage) {
            (true, _) => self.send(LoopEvent::stage("inference")).await,
            (false, WaitStage::Slot) => self.slot_wait(Some(ahead)).await,
            (false, WaitStage::Queue) => self.queue_wait(ahead).await,
            (false, WaitStage::Loading) => self.send(LoopEvent::stage("model_loading")).await,
        }
    }
}

/// One model step of the agent loop on `call`'s row. While streaming, the
/// pieces go to `events` (`StepEvents`), the calls of the tools `drafted`
/// names among them as they are written (the turn's apps say which:
/// `HostToolSet::drafted`; the wire drafts no tool of its own choosing), and a
/// stop of the turn ends the reply where it is (PA-194). A failure that names
/// an address (a reqwest error of an external API's call names the URL)
/// reaches the app without it: the loop shows every step's failure through
/// `shown_error`.
pub async fn chat_once(
    state: &ChatContext,
    call: &RowClient,
    messages: Vec<Value>,
    tools: Option<Vec<Value>>,
    drafted: &Drafted,
    stream: bool,
    events: Option<&mpsc::Sender<Value>>,
    step: Option<usize>,
) -> Result<AssistantReply, String> {
    let timed = chat_timed(state, call, messages, tools, drafted, stream, events, step).await.map_err(|failure| failure.said)?;
    if timed.wound {
        return Err(WOUND_THOUGHT_ERROR.to_string());
    }
    Ok(timed.reply)
}

/// [`chat_once`], how fast the step wrote when it was timed
/// (`GenerationSpeed`), and whether its thinking went round in a circle and
/// the step was cut there (`TimedStep::wound`).
pub async fn chat_timed(
    state: &ChatContext,
    call: &RowClient,
    messages: Vec<Value>,
    tools: Option<Vec<Value>>,
    drafted: &Drafted,
    stream: bool,
    events: Option<&mpsc::Sender<Value>>,
    step: Option<usize>,
) -> Result<TimedStep, StepFailure> {
    let mut sink = StepEvents::new(events, step);
    let cut = sink.cut.clone();
    // The turn's stop, or the step's own cut: either ends the reply where it is.
    let stop = async move {
        tokio::select! {
            _ = until_turn_stopped() => {}
            _ = cut.cancelled() => {}
        }
    };
    let reply = match call.row.router_link() {
        Some(link) => router_step(state, call, link, messages, tools, drafted, stream, &mut sink, stop).await,
        None => {
            let client = call.client().clone().with_drafted(drafted.clone());
            state.llm_models.chat(&client, messages, tools, stream, &mut sink, stop).await.map_err(StepFailure::of_chat)
        }
    }?;
    let wound = sink.thought.wound();
    let speed = sink.clock.speed(&reply, std::time::Instant::now());
    Ok(TimedStep { reply, speed, wound })
}

/// A step on AI-Router (`router_call`): a place among the bound token's calls,
/// then the step.
async fn router_step(
    state: &ChatContext,
    call: &RowClient,
    link: &RouterLink,
    messages: Vec<Value>,
    tools: Option<Vec<Value>>,
    drafted: &Drafted,
    stream: bool,
    sink: &mut StepEvents<'_>,
    stop: impl std::future::Future<Output = ()>,
) -> Result<AssistantReply, StepFailure> {
    // AI-Router counts the token's calls at once and refuses one past them: a
    // step waits for a place here instead (the token's `concurrency`).
    let _place = match link.calls.clone().try_acquire_owned() {
        Ok(place) => place,
        Err(_) => {
            sink.slot_wait(None).await;
            let place = tokio::select! {
                place = link.calls.clone().acquire_owned() => place.map_err(|_| StepFailure::new("the calls to AI-Router were closed"))?,
                _ = until_turn_stopped() => return Ok(AssistantReply::default()),
            };
            sink.send(LoopEvent::stage("inference")).await;
            place
        }
    };
    let endpoint = oai::Endpoint { base_url: call.row.wire.url.clone(), api_key: call.row.wire.api_key.clone() };
    let ask = RouterAsk { model: &call.row.wire.model, end_user: link.end_user.as_deref(), class: link.class, window: call.row.wire.context_length, idle: link.idle, drafted };
    router_call::call(&state.clients.ai, &endpoint, &ask, &messages, tools.as_deref(), call.router_thinking(), stream, sink, stop).await
}

/// The user the tests' calls are made for.
#[cfg(any(test, feature = "test-support"))]
pub const TEST_UID: u32 = 1000;

/// Whether `row`'s model takes images: what AI-Router said of the row (a bundle:
/// of all its rows), or for a model of an external API, its server, else the
/// connection's file (`LlmClient::image_capability`). Not known is no.
pub async fn model_supports_images(state: &ChatContext, row: &ModelRow) -> bool {
    if row.on_router() {
        return row.wire.images == Some(true);
    }
    match state.llm_models.image_capability(&client_for(state, row)).await {
        Ok(images) => images,
        Err(error) => {
            tracing::warn!(model = row.wire.model, %error, "the vision check failed");
            false
        }
    }
}

/// Whether the turn's own row takes images (so tool results can attach
/// them directly instead of captioning first).
pub async fn turn_takes_images(state: &ChatContext, models: &TurnModels) -> bool {
    model_supports_images(state, models.row()).await
}

/// Whether a tool's pictures are shown to the turn's model: the deployment lets
/// them be shown (`[harness] direct_image_input`) and the row takes images. A
/// row that does not is refused the step that carries one (`HTTP 400
/// images_not_supported`), which ended the turn on `video_frames`
/// (chat-product-split-fx2-2026-11-14.md).
pub async fn turn_shows_pictures(state: &ChatContext, models: &TurnModels) -> bool {
    state.chat.deployment.direct_image_input() && turn_takes_images(state, models).await
}

/// What the model is told in place of pictures it is not shown (`count` of
/// them): the tool's words stand, and the turn goes on.
pub fn withheld_pictures_note(count: usize, english: bool) -> String {
    if english {
        format!("{count} picture(s) the tool made are not shown to you: this model cannot read images. Go on without looking at them; the files, if any, are in the conversation.")
    } else {
        format!("このツールが見せようとした画像 {count} 件は、このモデルが画像を読めないので渡していません。画像は見ずに続けてください (ファイルがあれば会話に置かれています)。")
    }
}

#[cfg(test)]
pub mod test_server {
    use super::*;

    /// A chat completions endpoint that streams `t0` … `t49`, one every
    /// 100 ms.
    pub(crate) async fn slow_stream_server() -> String {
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
    pub(crate) async fn endless_body_server(status: u16, content_type: &'static str, piece: &'static str) -> String {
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
    use crate::testing::test_chat;

    fn openai_row(base_url: String) -> ModelRow {
        crate::testing::rows_of(json!([{"service": "openai", "url": base_url, "model": "m", "id": "m", "context_length": 4096}])).remove(0)
    }

    /// PA-194: a stop while the model streams ends the reply there, with
    /// what streamed so far (what the screen shows), instead of reading the
    /// rest of the answer.
    #[tokio::test]
    async fn a_stop_ends_the_reply_where_the_stream_is() {
        let state = test_chat().context;
        let call = RowClient::new(&state, &openai_row(test_server::slow_stream_server().await));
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
        let reply = run_turn_stoppable(stop, async { chat_once(&state, &call, vec![], None, &Drafted::default(), true, Some(&tx), Some(1)).await })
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
        let state = test_chat().context;
        let chat = |base: String, stream: bool| {
            let call = RowClient::new(&state, &openai_row(base));
            let state = state.clone();
            async move { chat_once(&state, &call, vec![], None, &Drafted::default(), stream, None, None).await }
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
        let chat = test_chat();
        chat.settings.edit(|layer| {
            layer.llm_rows = Some(crate::testing::rows_of(json!([
                {"service": "openai", "url": url, "model": "a", "id": "a", "thinking": "toggle", "thinking_level": "high", "thinking_levels": ["low", "high"]},
                {"service": "openai", "url": url, "model": "b", "id": "b", "thinking": "toggle", "thinking_level": "low", "thinking_levels": ["medium", "high"]},
            ])));
        });
        let state = chat.context.clone();
        let efforts = || bodies.lock().unwrap().drain(..).map(|body| body["reasoning_effort"].clone()).collect::<Vec<_>>();

        let on = TurnModels::resolve(&state, None).unwrap();
        chat_once(&state, on.call(), vec![], None, &Drafted::default(), false, None, None).await.unwrap();
        let child = on.on(&state, &on.rows()[1]);
        chat_once(&state, child.call(), vec![], None, &Drafted::default(), false, None, None).await.unwrap();
        assert_eq!(efforts(), [json!("high"), json!("low")]);

        let off = TurnModels::resolve(&state, None).unwrap().with_thinking(Some(false));
        assert_eq!(off.thinking_switch(), Some(false));
        chat_once(&state, off.call(), vec![], None, &Drafted::default(), false, None, None).await.unwrap();
        let child = off.on(&state, &off.rows()[1]);
        chat_once(&state, child.call(), vec![], None, &Drafted::default(), false, None, None).await.unwrap();
        assert_eq!(efforts(), [json!("none"), json!("none")]);

        // The depth the user chose: a row uses it where it offers it, and a
        // task's child follows it by the same rule.
        let medium = TurnModels::resolve(&state, None).unwrap().with_thinking_level(Some(ThinkingLevel::Medium));
        assert_eq!(medium.thinking_level_chosen(), Some(ThinkingLevel::Medium));
        chat_once(&state, medium.call(), vec![], None, &Drafted::default(), false, None, None).await.unwrap();
        let child = medium.on(&state, &medium.rows()[1]);
        chat_once(&state, child.call(), vec![], None, &Drafted::default(), false, None, None).await.unwrap();
        assert_eq!(efforts(), [json!("high"), json!("medium")], "the first row does not offer medium; the second does");
    }

    /// AR-65: a turn keeps the rows it started with. A row taken out of the
    /// settings in the middle of the turn is still the one its steps, cards and
    /// pictures use; a turn that starts after it falls back to the first.
    #[test]
    fn a_turn_keeps_the_rows_it_started_with() {
        let local = json!({"service": "openai", "url": "http://127.0.0.1:9/v1", "model": "llama3", "id": "local"});
        let other = json!({"service": "openai", "url": "http://127.0.0.1:9/v1", "model": "qwen", "id": "other", "confirm_reads": true});
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(crate::testing::rows_of(json!([local.clone(), other]))));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("other")).unwrap();
        chat.settings.edit(|layer| layer.llm_rows = Some(crate::testing::rows_of(json!([local]))));
        assert_eq!((models.row().id.as_str(), models.row().name.as_str()), ("test/other", "other"));
        assert!(models.row().confirm_reads);
        assert_eq!(models.rows().len(), 2);
        assert_eq!(TurnModels::resolve(&state, Some("other")).unwrap().row().name, "local");
    }

    /// chat-features-2026-10-22.md B: a file being written goes out as its own
    /// `tool_draft` event (not `tool_progress`, which is a tool's progress
    /// line), without the text, and not on every token.
    #[tokio::test]
    async fn a_draft_is_its_own_event_and_is_thinned_out() {
        use llm_wire::tool_draft::ToolDraft;
        let (tx, mut rx) = mpsc::channel(64);
        let mut sink = StepEvents::new(Some(&tx), Some(2));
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

    /// A step that fails reaches the app without the address it was sent to:
    /// reqwest's error names the URL, and the turn's error is the app's
    /// (`shown_error`).
    #[tokio::test]
    async fn a_failure_reaches_the_app_without_the_address() {
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(crate::testing::rows_of(json!([{"service": "openai", "url": "http://127.0.0.1:9/v1", "model": "m", "id": "row"}]))));
        let state = chat.context.clone();
        let direct = chat_once(&state, TurnModels::resolve(&state, Some("row")).unwrap().call(), vec![], None, &Drafted::default(), true, None, None).await.unwrap_err();
        assert!(direct.contains("127.0.0.1:9"), "the wire names it (what the log is told): {direct}");
        let (events, outcome) = crate::testing::drive(&state, TEST_UID, "row", crate::testing::Turn { text: "x".into(), ..Default::default() }).await;
        assert_eq!(outcome.end, TurnEnd::Failed);
        let told = serde_json::to_string(&events).unwrap() + &outcome.final_reply;
        assert!(!told.contains("127.0.0.1") && !told.contains("http://"), "{told}");
        assert!(outcome.final_reply.contains("<url>"), "{}", outcome.final_reply);
    }
}

#[cfg(test)]
mod router_tests {
    use super::*;
    use crate::testing::{test_chat, FakeRouter};
    use ai_contract::lease::LeaseClass;

    /// One step on `models`' row, its events.
    async fn step(state: &ChatContext, models: &TurnModels) -> (Result<AssistantReply, String>, Vec<Value>) {
        step_with(state, models, None, &Drafted::default()).await
    }

    /// One step on `models`' row offering `tools`, the calls of those `drafted`
    /// names drafted; its events.
    async fn step_with(state: &ChatContext, models: &TurnModels, tools: Option<Vec<Value>>, drafted: &Drafted) -> (Result<AssistantReply, String>, Vec<Value>) {
        let (tx, mut rx) = mpsc::channel(64);
        let reply = chat_once(state, models.call(), vec![json!({"role": "user", "content": "x"})], tools, drafted, true, Some(&tx), Some(1)).await;
        drop(tx);
        let mut events = Vec::new();
        while let Some(event) = rx.recv().await {
            events.push(event);
        }
        (reply, events)
    }

    /// A step on AI-Router is its compatible API in Anthropic's form: the bound
    /// token as the key, the row or bundle by its name, the user in
    /// `metadata.user_id` (any script: the header takes ASCII only), the class,
    /// the waits asked for, no limit of its own. No row is asked for: a bundle is
    /// one model, and AI-Router keeps the conversation on its row.
    #[tokio::test]
    async fn a_step_on_ai_router_carries_the_extensions() {
        let router = FakeRouter::start().await;
        let chat = test_chat();
        let rows = router.rows(&[("gemma", false)], Some("さくら"), LeaseClass::UserJob, 4);
        chat.settings.edit(|layer| layer.llm_rows = Some(rows));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("gemma")).unwrap();
        let (reply, events) = step(&state, &models).await;
        let reply = reply.unwrap();
        assert_eq!(reply.content, "はい");
        assert_eq!(reply.usage.map(|usage| usage.prompt_tokens), Some(42), "what the step read is message_delta's");
        assert!(events.iter().all(|event| event["type"] != "context" || event["prompt_tokens"] != 0), "message_start's 0 is not a reading: {events:?}");
        assert_eq!(models.shown_row(), "gemma");
        let (second, _) = step(&state, &models).await;
        second.unwrap();
        let seen = router.seen();
        assert_eq!(seen.len(), 2);
        let (first, next) = (&seen[0], &seen[1]);
        assert_eq!(first.path, "/v1/messages");
        assert_eq!(first.header("x-api-key").as_deref(), Some(crate::testing::ROUTER_TOKEN));
        assert_eq!((first.header("x-ai-priority").as_deref(), first.header("x-ai-wait-events").as_deref()), (Some("user_job"), Some("1")));
        assert_eq!(first.header("x-ai-end-user"), None, "the name goes in the body, which takes any script");
        assert_eq!((first.body["model"].as_str(), first.body["metadata"]["user_id"].as_str()), (Some("gemma"), Some("さくら")));
        assert!(first.body.get("max_tokens").is_none(), "{}", first.body);
        assert_eq!((first.header("x-ai-prefer-row"), next.header("x-ai-prefer-row")), (None, None), "no row is asked for");
        assert_eq!(next.body["model"], "gemma", "every step names the model the turn names");
    }

    /// AI-Router's waits are the turn's status, as the slots' own were: how many
    /// are ahead, then back to the answer when the slot is had.
    #[tokio::test]
    async fn the_waits_ai_router_tells_are_the_turns_status() {
        let router = FakeRouter::start().await;
        router.wait_first(&[2, 0]);
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(router.rows(&[("row", false)], None, LeaseClass::Interactive, 4)));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let (reply, events) = step(&state, &models).await;
        assert_eq!(reply.unwrap().content, "はい");
        let statuses: Vec<(String, Option<u64>)> = events.iter().filter(|event| event["type"] == "status").map(|event| (event["stage"].as_str().unwrap().to_string(), event["ahead"].as_u64())).collect();
        assert_eq!(statuses, [("slot_wait".to_string(), Some(2)), ("slot_wait".to_string(), Some(0)), ("inference".to_string(), None)]);
        let first_draft = events.iter().position(|event| event["type"] == "draft_token").unwrap();
        assert!(events.iter().rposition(|event| event["type"] == "status").unwrap() < first_draft, "the waits come before the answer");
    }

    /// A call AI-Router still holds is drafted as it tells (`ai_router_tool_draft`):
    /// the tool is marked `eager_input_streaming`, the drafts are the turn's
    /// `tool_draft` with their lines growing, all of one call, and the call
    /// landing whole adds no second draft (chat-tool-drafts-router-2026-12-21.md).
    #[tokio::test]
    async fn a_call_ai_router_holds_is_drafted_as_it_tells() {
        let router = FakeRouter::start().await;
        let html = (1..=40).map(|line| format!("<p>{line}</p>")).collect::<Vec<_>>().join("\n");
        router.call_drafted("design_create", json!({"title": "見本", "html": html}), &[0, 12, 40]);
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(router.rows(&[("row", false)], None, LeaseClass::Interactive, 4)));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let tools = vec![json!({"type": "function", "function": {"name": "design_create", "description": "d", "parameters": {"type": "object"}}})];
        let (reply, events) = step_with(&state, &models, Some(tools), &Drafted::of(["design_create"])).await;
        let reply = reply.unwrap();
        assert_eq!(reply.tool_calls.iter().map(|call| call.name.as_str()).collect::<Vec<_>>(), ["design_create"]);
        assert_eq!(router.seen()[0].body["tools"][0]["eager_input_streaming"], true);
        let drafts: Vec<(u64, u64)> = events.iter().filter(|event| event["type"] == "tool_draft").map(|event| (event["index"].as_u64().unwrap(), event["lines"].as_u64().unwrap())).collect();
        assert_eq!(drafts, [(0, 0), (0, 12), (0, 40)], "{events:?}");
    }

    /// What AI-Router says a step waits for is the turn's status in the screen's
    /// words: the GPU's turn is `queue_wait` (with how many are ahead), the
    /// model's loading is `model_loading`, and each ends in `inference`
    /// (ai-chat-move-back-c8-2026-11-20.md, wait-status-display-2026-11-20.md).
    #[tokio::test]
    async fn the_stages_of_the_waits_are_the_screens_statuses() {
        let router = FakeRouter::start().await;
        router.wait_stages(&[("slot", 1), ("queue", 3), ("queue", 0), ("loading", 0)]);
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(router.rows(&[("row", false)], None, LeaseClass::Interactive, 4)));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let (reply, events) = step(&state, &models).await;
        assert_eq!(reply.unwrap().content, "はい");
        let statuses: Vec<(String, Option<u64>)> = events.iter().filter(|event| event["type"] == "status").map(|event| (event["stage"].as_str().unwrap().to_string(), event["ahead"].as_u64())).collect();
        assert_eq!(
            statuses,
            [("slot_wait", Some(1)), ("queue_wait", Some(3)), ("queue_wait", Some(0)), ("model_loading", None), ("inference", None)].map(|(stage, ahead)| (stage.to_string(), ahead))
        );
    }

    /// SE-33: a row of AI-Router's is one model to a turn, a bundle that may
    /// reach a hosted API too (`ai-chat-move-back-c8-2026-11-20.md`): a card
    /// names it by its key, whichever row of the bundle answers, and a child may
    /// be sent where the delegation's rules say for that model. Nothing is
    /// learned from the answer of a step.
    #[tokio::test]
    async fn a_bundle_is_one_model_to_a_card_and_to_a_task() {
        let names = |rows: Vec<ModelRow>| rows.into_iter().map(|row| row.name).collect::<Vec<_>>();
        let router = FakeRouter::start().await;
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(router.rows(&[("mixed", true), ("cloud-a", true), ("local", false)], None, LeaseClass::Interactive, 4)));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("mixed")).unwrap();
        assert_eq!((models.served(), models.card_row().id), ("router/mixed".to_string(), "router/mixed".to_string()));
        let before = names(delegable_rows(models.rows(), Some(&models.steps_row())));
        step(&state, &models).await.0.unwrap();
        step(&state, &models).await.0.unwrap();
        assert_eq!(models.served(), "router/mixed", "what the steps said changes nothing");
        assert_eq!(names(delegable_rows(models.rows(), Some(&models.steps_row()))), before);
        let seen = router.seen();
        assert!(seen.iter().all(|call| call.body["model"] == "mixed" && call.header("x-ai-prefer-row").is_none()), "every step names the bundle and asks for no row");
        let mut follow = TurnModels::resolve(&state, Some("mixed")).unwrap();
        assert!(follow.follow_on(&state, Some("router/mixed")), "a card of the bundle is followed on the bundle");
        assert!(!follow.follow_on(&state, Some("router/not-a-row")));
    }

    /// SE-33: a turn that tells the model of a card runs on the row the card
    /// named, and not on a row it cannot name.
    #[tokio::test]
    async fn the_turn_after_a_card_runs_on_the_row_the_card_named() {
        let router = FakeRouter::start().await;
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(router.rows(&[("local", false), ("row-a", false), ("row-b", false)], None, LeaseClass::Interactive, 4)));
        let state = chat.context.clone();
        let mut bundle = TurnModels::resolve(&state, Some("local")).unwrap();
        step(&state, &bundle).await.0.unwrap();
        assert_eq!(bundle.served(), "router/local");
        assert!(bundle.follow_on(&state, Some("router/local")));
        assert_eq!(bundle.row().name, "local");

        let mut switched = TurnModels::resolve(&state, Some("row-b")).unwrap();
        assert!(switched.follow_on(&state, Some("router/row-a")), "the row the card named");
        assert_eq!((switched.row().name.as_str(), switched.served()), ("row-a", "router/row-a".to_string()));
        step(&state, &switched).await.0.unwrap();
        let seen = router.seen();
        let last = seen.last().unwrap();
        assert_eq!(last.body["model"].as_str(), Some("row-a"));
        assert!(!switched.follow_on(&state, Some("router/row-gone")), "a row the connection does not have");
        assert!(!switched.follow_on(&state, Some("row-a")), "a row named as before the keys");
        let mut default = TurnModels::resolve(&state, Some("row-b")).unwrap();
        assert!(default.follow_on(&state, None) && default.served() == "router/local", "a card that named none was made on the first row");
    }

    /// The thoughts go back with the name the turn calls: bound to it, sent while
    /// the steps ask for it, and left out of a step made under another name.
    #[tokio::test]
    async fn thoughts_go_back_under_the_name_that_made_them() {
        let router = FakeRouter::start().await;
        router.think("考え中", "sig-1");
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(router.rows(&[("claude", true), ("claude-a", true)], None, LeaseClass::Interactive, 4)));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("claude")).unwrap();
        let reply = chat_once(&state, models.call(), vec![json!({"role": "user", "content": "x"})], None, &Drafted::default(), true, None, Some(1)).await.unwrap();
        assert_eq!(reply.thinking, "考え中");
        let assistant = assistant_message_from_reply(&reply);
        let again = vec![json!({"role": "user", "content": "x"}), assistant.clone(), json!({"role": "user", "content": "y"})];
        chat_once(&state, models.call(), again.clone(), None, &Drafted::default(), true, None, Some(2)).await.unwrap();
        let sent = router.seen().last().unwrap().body.clone();
        assert!(sent["messages"].to_string().contains("sig-1"), "the signed thought goes back under its name: {sent}");

        // A step made under another name: the thought was not made under that name.
        let other = TurnModels::resolve(&state, Some("claude-a")).unwrap();
        chat_once(&state, other.call(), again, None, &Drafted::default(), true, None, Some(1)).await.unwrap();
        let sent = router.seen().last().unwrap().body.clone();
        assert!(!sent["messages"].to_string().contains("sig-1"), "{sent}");
    }

    /// The user's switch and depth reach AI-Router as Anthropic's fields, which
    /// AI-Router reads for the row that answers.
    #[tokio::test]
    async fn the_thinking_switch_reaches_ai_router() {
        let router = FakeRouter::start().await;
        let chat = test_chat();
        let mut rows = router.rows(&[("row", false)], None, LeaseClass::Interactive, 4);
        rows[0].wire.thinking_levels = vec![ThinkingLevel::Low, ThinkingLevel::High];
        chat.settings.edit(|layer| layer.llm_rows = Some(rows));
        let state = chat.context.clone();
        let on = TurnModels::resolve(&state, Some("row")).unwrap().with_thinking_level(Some(ThinkingLevel::High));
        step(&state, &on).await.0.unwrap();
        let off = TurnModels::resolve(&state, Some("row")).unwrap().with_thinking(Some(false));
        step(&state, &off).await.0.unwrap();
        let seen = router.seen();
        assert_eq!((seen[0].body["thinking"]["type"].as_str(), seen[0].body["output_config"]["effort"].as_str()), (Some("adaptive"), Some("high")));
        assert_eq!(seen[1].body["thinking"]["type"], "disabled");
    }

    /// A step waits for a place among the bound token's calls (AI-Router's
    /// `concurrency`), saying so, rather than being refused by AI-Router; one
    /// stopped while it waits asks nothing.
    #[tokio::test]
    async fn a_step_waits_for_a_place_among_the_tokens_calls() {
        let router = FakeRouter::start().await;
        let chat = test_chat();
        let rows = router.rows(&[("row", false)], None, LeaseClass::Interactive, 1);
        let calls = rows[0].router_link().unwrap().calls.clone();
        chat.settings.edit(|layer| layer.llm_rows = Some(rows));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let held = calls.clone().try_acquire_owned().unwrap();
        let (tx, mut rx) = mpsc::channel(16);
        let running = tokio::spawn({
            let (state, models) = (state.clone(), models.clone());
            async move { chat_once(&state, models.call(), vec![], None, &Drafted::default(), true, Some(&tx), Some(1)).await }
        });
        let first = tokio::time::timeout(Duration::from_secs(5), rx.recv()).await.unwrap().unwrap();
        assert_eq!((first["stage"].as_str(), first.get("ahead")), (Some("slot_wait"), None));
        assert!(router.seen().is_empty(), "AI-Router is not asked while the token has no place");
        drop(held);
        assert_eq!(running.await.unwrap().unwrap().content, "はい");
        assert_eq!(router.seen().len(), 1);
    }

    /// What AI-Router refuses, and an AI-Router that does not answer, fail the
    /// step with the code and without AI-Router's address.
    #[tokio::test]
    async fn a_refusal_says_the_code_and_not_the_address() {
        let router = FakeRouter::start().await;
        router.refuse(429, "too_many_running");
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(router.rows(&[("row", false)], None, LeaseClass::Interactive, 4)));
        let state = chat.context.clone();
        let error = step(&state, &TurnModels::resolve(&state, Some("row")).unwrap()).await.0.unwrap_err();
        assert!(error.contains("429") && error.contains("too_many_running"), "{error}");
        assert!(!error.contains(&router.url) && !error.contains("127.0.0.1"), "{error}");

        let away = FakeRouter::away();
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(away.rows(&[("row", false)], None, LeaseClass::Interactive, 4)));
        let state = chat.context.clone();
        let error = step(&state, &TurnModels::resolve(&state, Some("row")).unwrap()).await.0.unwrap_err();
        assert_eq!(error, "AI-Router could not be reached");
    }

    /// SE-33: a card names its row with its connection. A card made on
    /// AI-Router's `gemma` does not go to a model of an external API that is also
    /// called `gemma`: the turn after it cannot be put on that row, and the result
    /// is withheld.
    #[tokio::test]
    async fn a_card_does_not_go_to_a_row_of_another_connection_with_the_same_name() {
        let router = FakeRouter::start().await;
        let chat = test_chat();
        let mut rows = router.rows(&[("gemma", false)], None, LeaseClass::Interactive, 4);
        chat.settings.edit(|layer| layer.llm_rows = Some(rows.clone()));
        let state = chat.context.clone();
        let made = TurnModels::resolve(&state, Some("gemma")).unwrap();
        let mut card = json!({"kind": ai_host_contract::contract::HOST_TOOL_KIND, "operation_id": "op", "arguments": {"reads": true}});
        stamp_card_row(&mut card, &made.served());
        assert_eq!(card[CARD_ROW_FIELD], "router/gemma");

        rows = crate::testing::rows_of(json!([
            {"service": "openai", "url": "https://api.example.com/v1", "model": "gpt-x", "id": "gpt", "connection": "cloud"},
            {"service": "openai", "url": "https://api.example.com/v1", "model": "gemma-x", "id": "gemma", "connection": "cloud"},
        ]));
        chat.settings.edit(|layer| layer.llm_rows = Some(rows));
        let mut follow = TurnModels::resolve(&state, Some("gpt")).unwrap();
        assert!(!follow.follow_on(&state, followup_row(&card).unwrap().as_deref()), "cloud/gemma is not router/gemma");
        assert!(!runs_on_named_row(&card, &follow));
        let mut on_gemma = TurnModels::resolve(&state, Some("gemma")).unwrap();
        assert!(!on_gemma.follow_on(&state, Some("router/gemma")) && !runs_on_named_row(&card, &on_gemma), "not even when the turn names it");
    }

    /// A step on AI-Router is not cut while AI-Router tells of its waits, however
    /// long they last in all; one that hears nothing for the time is given up.
    #[tokio::test]
    async fn a_step_waits_while_ai_router_says_something_and_not_longer() {
        let router = FakeRouter::start().await;
        router.wait_first(&[3, 2, 1]);
        router.wait_every(Duration::from_millis(250));
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(router.rows_waiting(&[("row", false)], None, LeaseClass::Interactive, 4, Duration::from_millis(600))));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let started = std::time::Instant::now();
        assert_eq!(step(&state, &models).await.0.unwrap().content, "はい", "four waits of 250 ms, a second in all, past the 600 ms");
        assert!(started.elapsed() >= Duration::from_millis(900), "{:?}", started.elapsed());

        let quiet = FakeRouter::start().await;
        quiet.silent_for(Duration::from_secs(5));
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(quiet.rows_waiting(&[("row", false)], None, LeaseClass::Interactive, 4, Duration::from_millis(400))));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let started = std::time::Instant::now();
        let error = step(&state, &models).await.0.unwrap_err();
        assert!(error.contains("said nothing"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(3), "{:?}", started.elapsed());
    }

    /// The place among the token's calls goes back when a step ends, fails or is
    /// stopped; a step stopped while it waits for one asks AI-Router nothing.
    #[tokio::test]
    async fn the_place_of_a_call_goes_back_however_the_step_ends() {
        let router = FakeRouter::start().await;
        let chat = test_chat();
        let rows = router.rows(&[("row", false)], None, LeaseClass::Interactive, 1);
        let calls = rows[0].router_link().unwrap().calls.clone();
        chat.settings.edit(|layer| layer.llm_rows = Some(rows));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        step(&state, &models).await.0.unwrap();
        assert_eq!(calls.available_permits(), 1, "after an answer");
        router.fail_with("rows_busy");
        let error = step(&state, &models).await.0.unwrap_err();
        assert_eq!(error, "AI-Router failed the step: rows_busy", "the code, not the message");
        assert_eq!(calls.available_permits(), 1, "after a failure");

        // Stopped while it waits for the place: nothing is asked, and the place it never had stays the holder's.
        let held = calls.clone().try_acquire_owned().unwrap();
        let asked = router.seen().len();
        let stop = tokio_util::sync::CancellationToken::new();
        let waiting = tokio::spawn({
            let (state, models, stop) = (state.clone(), models.clone(), stop.clone());
            async move { run_turn_stoppable(stop, async move { chat_once(&state, models.call(), vec![], None, &Drafted::default(), true, None, Some(1)).await }).await }
        });
        tokio::time::sleep(Duration::from_millis(200)).await;
        stop.cancel();
        let reply = tokio::time::timeout(Duration::from_secs(5), waiting).await.expect("the stop ends the wait").unwrap().unwrap();
        assert!(reply.content.is_empty());
        assert_eq!(router.seen().len(), asked, "AI-Router was not asked");
        drop(held);
        assert_eq!(calls.available_permits(), 1);

        // Stopped while AI-Router says nothing: the place goes back.
        router.silent_for(Duration::from_secs(30));
        let stop = tokio_util::sync::CancellationToken::new();
        let running = tokio::spawn({
            let (state, models, stop) = (state.clone(), models.clone(), stop.clone());
            async move { run_turn_stoppable(stop, async move { chat_once(&state, models.call(), vec![], None, &Drafted::default(), true, None, Some(1)).await }).await }
        });
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(calls.available_permits(), 0, "held while the step runs");
        stop.cancel();
        tokio::time::timeout(Duration::from_secs(5), running).await.expect("the stop ends the step").unwrap().unwrap();
        assert_eq!(calls.available_permits(), 1, "after a stop");
    }

    /// A step on AI-Router is guessed before it runs (AI-Router says what it read
    /// at the end), and what it read is `message_delta`'s, on the gauge and in the
    /// reply.
    #[tokio::test]
    async fn what_a_step_on_ai_router_read_is_said_at_its_end() {
        let router = FakeRouter::start().await;
        router.read(1234);
        let chat = test_chat();
        let mut rows = router.rows(&[("gemma", false)], None, LeaseClass::Interactive, 4);
        rows[0].wire.context_length = Some(8192);
        chat.settings.edit(|layer| layer.llm_rows = Some(rows));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("gemma")).unwrap();
        assert!(!models.says_prompt_first(), "AI-Router says it at the end");
        let (reply, _) = step(&state, &models).await;
        let usage = reply.unwrap().usage.expect("the step's usage");
        assert_eq!((usage.prompt_tokens, usage.completion_tokens, usage.context_length), (1234, 2, Some(8192)));
    }
    /// An Anthropic stream at `/v1/messages`, the one a test set (`said`), its
    /// answer said to be the row `row`'s; nothing else is answered. The bodies
    /// it was sent are kept (`sent`).
    async fn one_stream(said: Arc<parking_lot::Mutex<String>>, sent: Arc<parking_lot::Mutex<Vec<Value>>>, row: &'static str) -> String {
        use axum::routing::post;
        let app = axum::Router::new().route(
            "/v1/messages",
            post(move |axum::Json(body): axum::Json<Value>| {
                sent.lock().push(body);
                let said = said.lock().clone();
                async move { axum::response::Response::builder().header("content-type", "text/event-stream").header("x-ai-row", row).body(axum::body::Body::from(said)).unwrap() }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        url
    }

    /// An Anthropic stream that thinks, writes, and calls a tool; what it read is
    /// in `message_start` (`start`) and in `message_delta` (`delta`).
    fn thinking_stream(start: u64, delta: Option<u64>) -> String {
        let event = |data: Value| format!("event: {}\ndata: {data}\n\n", data["type"].as_str().unwrap());
        let mut usage = json!({"output_tokens": 5});
        if let Some(read) = delta {
            usage["input_tokens"] = json!(read);
        }
        [
            json!({"type": "message_start", "message": {"usage": {"input_tokens": start, "output_tokens": 1}}}),
            json!({"type": "content_block_start", "index": 0, "content_block": {"type": "thinking", "thinking": ""}}),
            json!({"type": "content_block_delta", "index": 0, "delta": {"type": "thinking_delta", "thinking": "考える"}}),
            json!({"type": "content_block_delta", "index": 0, "delta": {"type": "signature_delta", "signature": "sig"}}),
            json!({"type": "content_block_stop", "index": 0}),
            json!({"type": "ping"}),
            json!({"type": "content_block_start", "index": 1, "content_block": {"type": "text", "text": ""}}),
            json!({"type": "content_block_delta", "index": 1, "delta": {"type": "text_delta", "text": "書きます"}}),
            json!({"type": "content_block_stop", "index": 1}),
            json!({"type": "content_block_start", "index": 2, "content_block": {"type": "tool_use", "id": "t1", "name": "write_file", "input": {}}}),
            json!({"type": "content_block_delta", "index": 2, "delta": {"type": "input_json_delta", "partial_json": "{\"path\": \"a.md\", \"content\": \"x\\ny\"}"}}),
            json!({"type": "content_block_stop", "index": 2}),
            json!({"type": "message_delta", "delta": {"stop_reason": "tool_use"}, "usage": usage}),
            json!({"type": "message_stop"}),
        ]
        .into_iter()
        .map(event)
        .collect()
    }

    /// The clock of a step runs from its first piece to the end of the call,
    /// and stands still while the step waits: what came before the first piece
    /// (the queue, the model's loading, reading the prompt) and a wait between
    /// the pieces are not in it, and the first token of each run is not counted.
    #[test]
    fn the_writing_clock_runs_from_the_first_piece_and_stands_in_a_wait() {
        let at = std::time::Instant::now();
        let ms = |n: u64| at + Duration::from_millis(n);
        let written = |tokens: u64| AssistantReply { usage: Some(ContextUsage { prompt_tokens: 10, completion_tokens: tokens, context_length: None }), ..Default::default() };
        let mut clock = WritingClock::default();
        clock.wait(ms(0));
        clock.piece(ms(500));
        clock.piece(ms(600));
        clock.wait(ms(700));
        clock.piece(ms(2_700));
        clock.piece(ms(2_800));
        assert_eq!(clock.speed(&written(12), ms(3_000)), Some(GenerationSpeed { tokens: 10, ms: 500 }), "200 ms before the wait and 300 after it; a token for each run");
        let mut silent = WritingClock::default();
        silent.wait(ms(0));
        assert_eq!(silent.speed(&written(12), ms(900)), None, "a step with no piece is not timed");
        let mut uncounted = WritingClock::default();
        uncounted.piece(ms(0));
        assert_eq!(uncounted.speed(&AssistantReply::default(), ms(900)), None, "a step the server did not count is not timed");
    }

    /// A step's speed leaves out what came before its first piece: an
    /// Anthropic stream that says nothing for a while (a prompt being read),
    /// then writes a piece every 20 ms, is timed from its first piece.
    #[tokio::test]
    async fn a_steps_speed_leaves_out_the_time_before_its_first_piece() {
        use axum::routing::post;
        let event = |data: Value| format!("event: {}\ndata: {data}\n\n", data["type"].as_str().unwrap());
        let app = axum::Router::new().route(
            "/v1/messages",
            post(move || async move {
                let head = [
                    event(json!({"type": "message_start", "message": {"usage": {"input_tokens": 9, "output_tokens": 1}}})),
                    event(json!({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}})),
                ];
                let pieces = (0..5).map(|n| event(json!({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": format!("t{n}")}})));
                let tail = [
                    event(json!({"type": "content_block_stop", "index": 0})),
                    event(json!({"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 6}})),
                    event(json!({"type": "message_stop"})),
                ];
                let timed: Vec<(u64, String)> = std::iter::once((0, head.concat()))
                    .chain(pieces.enumerate().map(|(n, piece)| (if n == 0 { 400 } else { 20 }, piece)))
                    .chain(std::iter::once((0, tail.concat())))
                    .collect();
                let body = futures::StreamExt::then(futures::stream::iter(timed), |(wait, text)| async move {
                    tokio::time::sleep(Duration::from_millis(wait)).await;
                    Ok::<_, std::convert::Infallible>(text)
                });
                axum::response::Response::builder().header("content-type", "text/event-stream").body(axum::body::Body::from_stream(body)).unwrap()
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let chat = test_chat();
        let rows = crate::testing::rows_of(json!([{"service": "anthropic", "url": url, "model": "m", "id": "anthropic", "context_length": 8192}]));
        chat.settings.edit(|layer| layer.llm_rows = Some(rows));
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("anthropic")).unwrap();
        let started = std::time::Instant::now();
        let TimedStep { reply, speed, .. } = chat_timed(&state, models.call(), vec![json!({"role": "user", "content": "x"})], None, &Drafted::default(), true, None, Some(1)).await.unwrap();
        let whole = started.elapsed();
        assert_eq!(reply.content, "t0t1t2t3t4");
        let speed = speed.expect("the step was timed");
        assert_eq!(speed.tokens, 5, "the first of the 6 came as the clock started");
        assert!(whole >= Duration::from_millis(480), "{whole:?}");
        assert!((80..350).contains(&speed.ms), "four gaps of 20 ms, not the 400 ms before the first piece: {speed:?}");
    }

    /// One reader of the stream (`llm-wire`'s `send_message`) serves a step on
    /// AI-Router and a step on an external Anthropic API
    /// (chat-product-split-l2b-2026-11-08.md: before it, the AI-Router side
    /// read with a copy of it, and this test held the two to the same reply).
    /// The same stream gives the turn what it expects on either connection, the
    /// same reply and the same events, in Anthropic's own form (what was read
    /// comes first) and in AI-Router's (0 first, what was read at the end): the
    /// count, the thought and its signature, the text, the call, no gauge at 0,
    /// and a draft of the call only when the turn names its tool, whose
    /// definition alone is asked to stream its arguments. The wire drafts no
    /// tool of its own choosing.
    #[tokio::test]
    async fn one_reader_gives_the_turn_what_it_expects_on_either_connection() {
        let said = Arc::new(parking_lot::Mutex::new(String::new()));
        let sent = Arc::new(parking_lot::Mutex::new(Vec::<Value>::new()));
        let url = one_stream(said.clone(), sent.clone(), "test/anthropic").await;
        let chat = test_chat();
        let mut direct = crate::testing::rows_of(json!([{"service": "anthropic", "url": url, "model": "m", "id": "anthropic", "context_length": 8192}])).remove(0);
        direct.label = "direct".to_string();
        let mut routed = FakeRouter::away().rows(&[("m", false)], None, LeaseClass::Interactive, 4).remove(0);
        routed.wire.url = url.clone();
        routed.wire.context_length = Some(8192);
        chat.settings.edit(|layer| layer.llm_rows = Some(vec![direct.clone(), routed.clone()]));
        let state = chat.context.clone();
        let tool = |name: &str| json!({"type": "function", "function": {"name": name, "description": "d", "parameters": {"type": "object", "properties": {}}}});
        let tools = vec![tool("write_file"), tool("save_note")];
        let run = |row: ModelRow, drafted: Drafted| {
            let (state, tools, sent) = (state.clone(), tools.clone(), sent.clone());
            async move {
                let models = TurnModels::resolve(&state, Some(&row.id)).unwrap();
                let (reply, events) = step_with(&state, &models, Some(tools), &drafted).await;
                let body = sent.lock().pop().expect("the step was sent");
                (reply.unwrap(), events, body["tools"].clone())
            }
        };
        let drafts = |events: &[Value]| events.iter().filter(|event| event["type"] == "tool_draft").map(|event| (event["tool"].clone(), event["target"].clone())).collect::<Vec<_>>();
        let eager = |tools: &Value| tools.as_array().unwrap().iter().filter(|tool| tool["eager_input_streaming"] == true).map(|tool| tool["name"].clone()).collect::<Vec<_>>();

        for (start, end) in [(77, None), (0, Some(77))] {
            *said.lock() = thinking_stream(start, end);
            let named = Drafted::of(["write_file"]);
            let (by_wire, wire_events, wire_tools) = run(direct.clone(), named.clone()).await;
            let (by_router, router_events, router_tools) = run(routed.clone(), named).await;
            // The thoughts are marked with the row that made them, which is each connection's own.
            let unmarked = |reply: &AssistantReply| {
                let mut reply = reply.clone();
                if let Some(Value::Object(blocks)) = reply.wire_blocks.as_mut() {
                    blocks.remove("mark");
                }
                format!("{reply:?}")
            };
            assert_eq!(unmarked(&by_router), unmarked(&by_wire), "the same reply ({start}, {end:?})");
            assert_eq!(router_events, wire_events, "the same events ({start}, {end:?})");
            assert_eq!(router_tools, wire_tools, "the same tools asked ({start}, {end:?})");

            let usage = by_router.usage.expect("what the step read");
            assert_eq!((usage.prompt_tokens, usage.completion_tokens, usage.context_length), (77, 5, Some(8192)), "({start}, {end:?})");
            assert_eq!((by_router.content.as_str(), by_router.thinking.as_str(), by_router.finish_reason()), ("書きます", "考える", llm_wire::llm_call::FinishReason::ToolCalls));
            assert_eq!(by_router.tool_calls.iter().map(|call| (call.name.as_str(), call.arguments.clone())).collect::<Vec<_>>(), [("write_file", json!({"path": "a.md", "content": "x\ny"}))]);
            assert!(by_router.wire_blocks.as_ref().is_some_and(|blocks| blocks.to_string().contains("\"sig\"")), "the thought keeps its signature: {:?}", by_router.wire_blocks);
            let gauge: Vec<Value> = router_events.iter().filter(|event| event["type"] == "context").map(|event| event["prompt_tokens"].clone()).collect();
            assert_eq!(gauge, if start > 0 { vec![json!(77)] } else { vec![] }, "said first only when the server says it first; never 0");
            assert_eq!(drafts(&router_events), [(json!("write_file"), json!("a.md"))], "({start}, {end:?})");
            assert_eq!(eager(&router_tools), [json!("write_file")]);

            // A turn that names no tool's drafts gets none, on either connection.
            let (_, wire_events, wire_tools) = run(direct.clone(), Drafted::default()).await;
            let (_, router_events, router_tools) = run(routed.clone(), Drafted::default()).await;
            assert!(drafts(&wire_events).is_empty() && drafts(&router_events).is_empty(), "{router_events:?}");
            assert!(eager(&wire_tools).is_empty() && eager(&router_tools).is_empty(), "{router_tools}");
        }
    }

    /// Every tool a turn offers is drafted, loaded or not: the screen shows a
    /// call while it is written, whatever the tool (Issue #32,
    /// chat-tool-drafts-all-2026-12-11.md).
    #[test]
    fn every_tool_offered_is_drafted() {
        let set = ToolSet::from_offered(
            ["tool_search", "write_file", "read_file", "design_create"]
                .into_iter()
                .map(|name| ToolDef { name: name.into(), description: "d".into(), parameters: json!({"type": "object"}), up_front: name == "write_file", loads_with: Vec::new() })
                .collect(),
            ToolIndex::default(),
        );
        assert!(set.deferred.iter().any(|def| def.name == "design_create"), "one is not loaded yet");
        let drafted = set.drafted();
        for tool in ["tool_search", "write_file", "read_file", "design_create"] {
            assert!(drafted.contains(tool), "{tool}");
        }
        assert!(!drafted.contains("not_offered"));
    }
}
