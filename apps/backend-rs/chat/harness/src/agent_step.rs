//! One step of the agent loop, the same for the conversation and a task's
//! child (architecture-review-agent-step-2026-10-18.md AR-61).
//!
//! The conversation's loop (`runtime`) and a sub-agent's (`subagent`) each
//! wrote the step out: the model's call, the reply, and for each tool call
//! the loop guard, the tools offered, the read card, the web search card,
//! `has_read`, the dispatch, the run of an approved card, the failure record
//! and the ledger of file operations. The two had drifted: only the
//! conversation recorded its failures' file operations as settled, retried
//! after a retryable error and sent back an answer with work left undone, so
//! a `general` child that could edit files got none of it, and a guard added
//! to the chain had to go in twice (SD-67). [`AgentLoop::step`] is the one
//! step; what differs is the [`AgentRole`]: whether the answer streams,
//! whose row hears what a card returns, and whether the turn's own tools
//! (`task`, `todo_write`, the media tools' progress) are here.
//!
//! The calls of one reply run one by one, except the plain reads that come
//! in a row: they start together, and their results are taken in the order
//! they were called (`Batch`, ai-router-2026-11-01.md A4).

use super::*;
use crate::step_retry::{pause_before, STEP_RETRIES};

/// Who runs the loop.
pub enum AgentRole<'a> {
    /// The conversation's own loop: its answer streams to the screen, and
    /// its events are the turn's.
    Conversation,
    /// A task's child: its events carry its id, nothing of it streams, and
    /// a card it makes is the parent turn's, handed to the parent's row
    /// (`receiver`; SD-69, SD-73).
    Task { agent_id: &'a str, description: &'a str, receiver: &'a CardRow },
}

/// How a step ended.
pub enum StepEnd {
    /// The tools ran; the model is asked again.
    Next,
    /// The model answered without a tool call (already on screen in the
    /// conversation).
    Answer(String),
    /// A call made a card the policy does not run now: the loop stops for the
    /// user.
    Pending { result: Box<ToolResult>, pending: Value },
    /// The turn was stopped. What the model had written, when it was
    /// writing.
    Stopped(Option<String>),
    /// The model could not be asked.
    Failed(String),
}

/// The loop's state across steps.
pub struct AgentLoop<'a> {
    pub state: &'a ChatContext,
    pub uid: u32,
    pub models: &'a TurnModels,
    pub approval: &'a ApprovalPolicy,
    pub turn: Option<&'a TurnRecord>,
    pub selected_parent_path: &'a str,
    /// What the model can call, growing as it loads tools (`ToolSet`).
    pub tools: ToolSet,
    /// The app's tools, offered after the built-in ones (`HostToolSet`);
    /// empty in a task's child.
    pub hosts: HostToolSet,
    pub tx: &'a mpsc::Sender<Value>,
    pub role: AgentRole<'a>,
    pub max_steps: usize,
    pub messages: Vec<Value>,
    pub ctx: ChatSessionState,
    /// What the model thought, across the steps.
    pub thinking: String,
    /// Tool calls run, across the steps.
    pub tool_calls: usize,
    pub had_retryable_error: bool,
    pub had_result: bool,
    pub retryable_reprompts: usize,
    pub generic_reprompts: usize,
    pub unfinished_reprompted: bool,
    /// A reply with no words and no call was sent back (once a turn).
    pub empty_reprompted: bool,
    /// A reply cut at the model's output limit was sent back to go on (once a turn).
    pub cut_reprompted: bool,
    /// The step's calls come right after a retryable failure.
    pub after_failure: bool,
    /// A question asked right after one was refused (once a turn).
    pub refused_early_question: bool,
    /// The last step the server counted, against what it was sent: the
    /// gauge's guess before the next step starts from it.
    pub measured: Option<MeasuredStep>,
    /// Steps of the turn whose thinking went round in a circle and were
    /// asked again without thinking (`WOUND_THOUGHTS_PER_TURN`).
    pub wound_thoughts: usize,
    /// Calls that came back the same, one after another (`UnchangedCalls`).
    pub unchanged: UnchangedCalls,
    /// The guide lines of tools loaded by a call of their name, by the call's id:
    /// they go with that call's result to the model (`ToolSet::check`).
    pub loaded_guides: HashMap<String, Vec<String>>,
    /// Stands in for the tools of a batch of reads (the tests').
    #[cfg(any(test, feature = "test-support"))]
    pub read_hook: Option<ReadHook>,
}

/// A tool call's run, as the tests stand it in for the real tools.
#[cfg(any(test, feature = "test-support"))]
pub type ReadHook = Arc<dyn Fn(ToolCall) -> futures::future::BoxFuture<'static, Result<ToolResult, ToolError>> + Send + Sync>;

/// What a step was sent, as the gauge's guess counts it: the text's bytes,
/// and the pictures (a base64 picture's bytes say nothing of its tokens).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct PromptSize {
    pub bytes: u64,
    pub images: u64,
}

/// A step the server counted, and what it was sent.
#[derive(Debug, Clone, Copy)]
pub struct MeasuredStep {
    pub usage: ContextUsage,
    pub sent: PromptSize,
}

/// Tokens a picture is guessed at before the server says: a vision model
/// takes some hundreds to a couple of thousand for one.
pub const IMAGE_TOKENS_GUESS: u64 = 1_000;

/// Whether a string is a picture's bytes: a `data:` URL, or a long run of
/// base64 (Ollama's `images`, Anthropic's `source.data`).
pub fn is_inline_picture(text: &str) -> bool {
    text.starts_with("data:image/")
        || (text.len() > 4096 && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'=')))
}

/// The share of the model's window a step's prompt may fill: the rest is the
/// answer's, which a server counts against the same window.
pub const PROMPT_WINDOW_SHARE: f64 = 0.85;
/// What is left of an older result's text when the turn has to fit its window.
const SHORTENED_RESULT_CHARS: usize = 1_500;

/// The turn's messages made to fit the model's window before a step is sent
/// (chat-turn-fits-window-2026-11-30.md): the
/// earlier turns were fitted as the turn began (`fit_messages`), but what this
/// turn's tools brought (a document's pages as pictures, long results) only
/// grows. Over [`PROMPT_WINDOW_SHARE`] of `window`, the pictures of the older
/// results go first, then the older results' text is cut short, and last the
/// newest pictures; each says so, so the model can open them again. Whether
/// anything was taken out.
pub fn fit_turn_to_window(messages: &mut [Value], tools: &[Value], window: u64, measured: Option<MeasuredStep>) -> bool {
    let limit = (window as f64 * PROMPT_WINDOW_SHARE) as u64;
    let over = |messages: &[Value]| estimate_prompt(prompt_size(messages, tools), measured) > limit;
    if !over(messages) {
        return false;
    }
    let pictured: Vec<usize> = messages
        .iter()
        .enumerate()
        .filter(|(_, message)| message.get("images").and_then(Value::as_array).is_some_and(|images| !images.is_empty()))
        .map(|(at, _)| at)
        .collect();
    let drop_pictures = |message: &mut Value| {
        if let Some(map) = message.as_object_mut() {
            map.remove("images");
            let content = map.get("content").and_then(Value::as_str).unwrap_or_default().to_string();
            map.insert("content".to_string(), Value::String(format!("{content}\n(この結果の画像は、モデルの文脈の窓に収めるため外しました。もう一度見るには、元のファイルを開き直してください)")));
        }
    };
    // The older results' pictures, oldest first.
    for &at in pictured.iter().take(pictured.len().saturating_sub(1)) {
        drop_pictures(&mut messages[at]);
        if !over(messages) {
            return true;
        }
    }
    // The older results' text, oldest first; the two newest stand.
    let results: Vec<usize> = messages
        .iter()
        .enumerate()
        .filter(|(_, message)| message.get("role").and_then(Value::as_str) == Some("tool"))
        .map(|(at, _)| at)
        .collect();
    for &at in results.iter().take(results.len().saturating_sub(2)) {
        let content = messages[at].get("content").and_then(Value::as_str).unwrap_or_default().to_string();
        if content.chars().count() > SHORTENED_RESULT_CHARS {
            let kept: String = content.chars().take(SHORTENED_RESULT_CHARS).collect();
            messages[at]["content"] = Value::String(format!("{kept}\n…(モデルの文脈の窓に収めるため、ここで切りました)"));
            if !over(messages) {
                return true;
            }
        }
    }
    if let Some(&at) = pictured.last() {
        drop_pictures(&mut messages[at]);
    }
    true
}

/// What the messages and the tool definitions a step sends come to.
pub fn prompt_size(messages: &[Value], tools: &[Value]) -> PromptSize {
    fn walk(value: &Value, size: &mut PromptSize) {
        match value {
            Value::String(text) if is_inline_picture(text) => size.images += 1,
            Value::String(text) => size.bytes += text.len() as u64,
            Value::Array(items) => items.iter().for_each(|item| walk(item, size)),
            Value::Object(map) => map.iter().for_each(|(key, item)| {
                size.bytes += key.len() as u64;
                walk(item, size);
            }),
            _ => size.bytes += 4,
        }
    }
    let mut size = PromptSize::default();
    messages.iter().chain(tools).for_each(|value| walk(value, &mut size));
    size
}

/// The tokens a step about to run is guessed to read: the last counted step
/// and what was added since, at that step's tokens per byte; with none
/// counted yet, `estimate_tokens`'s three bytes a token.
pub fn estimate_prompt(sent: PromptSize, measured: Option<MeasuredStep>) -> u64 {
    let pictures = |count: u64| count * IMAGE_TOKENS_GUESS;
    match measured {
        Some(MeasuredStep { usage, sent: before }) if before.bytes > 0 && sent.bytes >= before.bytes => {
            let text_tokens = usage.prompt_tokens.saturating_sub(pictures(before.images));
            let per_byte = text_tokens as f64 / before.bytes as f64;
            let added = ((sent.bytes - before.bytes) as f64 * per_byte).round() as u64;
            usage.prompt_tokens + added + pictures(sent.images.saturating_sub(before.images))
        }
        _ => sent.bytes.div_ceil(3) + pictures(sent.images),
    }
}

/// What a read of a batch runs with: the loop's shared parts, copied out so
/// that the calls run without borrowing the loop, which takes their results
/// as they finish.
pub struct ReadRun<'x> {
    pub state: &'x ChatContext,
    pub hosts: HostToolSet,
    pub uid: u32,
    pub models: &'x TurnModels,
    pub turn: Option<&'x TurnRecord>,
    pub selected_parent_path: &'x str,
    pub language: language::Language,
    pub step: usize,
    #[cfg(any(test, feature = "test-support"))]
    pub hook: Option<ReadHook>,
}

impl ReadRun<'_> {
    /// One read, and how long it ran. A stop of the turn drops it
    /// (`AgentLoop::route` does the same for a single call).
    pub async fn call(&self, call: &ToolCall) -> (Result<ToolResult, ToolError>, Duration) {
        let started = Instant::now();
        let outcome = tokio::select! {
            outcome = self.dispatch(call) => outcome,
            _ = until_turn_stopped() => Err(stopped_error()),
        };
        (outcome, started.elapsed())
    }

    pub async fn dispatch(&self, call: &ToolCall) -> Result<ToolResult, ToolError> {
        #[cfg(any(test, feature = "test-support"))]
        if let Some(hook) = &self.hook {
            return hook(call.clone()).await;
        }
        // An app's tool: the app runs it (the files' reads, which run together), and
        // the files it hands are made the conversation's as on the road of one call.
        if let Some(entry) = self.hosts.find(&call.name) {
            let mut result = entry.execute(self.hosts.timeout(), call, self.step).await?;
            hand_over_files(self.state, self.uid, &mut result);
            return Ok(result);
        }
        dispatch_tool(self.state, self.uid, call, self.step, self.selected_parent_path, self.models, self.turn, self.language).await
    }
}

impl<'a> AgentLoop<'a> {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        state: &'a ChatContext,
        uid: u32,
        models: &'a TurnModels,
        approval: &'a ApprovalPolicy,
        turn: Option<&'a TurnRecord>,
        selected_parent_path: &'a str,
        tools: ToolSet,
        tx: &'a mpsc::Sender<Value>,
        role: AgentRole<'a>,
        max_steps: usize,
        messages: Vec<Value>,
        ctx: ChatSessionState,
    ) -> Self {
        Self {
            state,
            uid,
            models,
            approval,
            turn,
            selected_parent_path,
            tools,
            hosts: HostToolSet::default(),
            tx,
            role,
            max_steps,
            messages,
            ctx,
            thinking: String::new(),
            tool_calls: 0,
            had_retryable_error: false,
            had_result: false,
            retryable_reprompts: 0,
            generic_reprompts: 0,
            unfinished_reprompted: false,
            empty_reprompted: false,
            cut_reprompted: false,
            after_failure: false,
            refused_early_question: false,
            measured: None,
            wound_thoughts: 0,
            unchanged: UnchangedCalls::default(),
            loaded_guides: HashMap::new(),
            #[cfg(any(test, feature = "test-support"))]
            read_hook: None,
        }
    }

    /// The loop gives the model the app's tools too (`ToolSet::for_turn_with`
    /// has put their definitions in `tools`) and runs their calls.
    pub fn with_hosts(mut self, hosts: HostToolSet) -> Self {
        self.ctx.tools = hosts.index();
        self.hosts = hosts;
        self
    }

    pub fn streams(&self) -> bool {
        matches!(self.role, AgentRole::Conversation)
    }

    /// An event for the screen: a child's carries its id.
    pub async fn send(&self, event: Value) {
        let event = match &self.role {
            AgentRole::Conversation => event,
            AgentRole::Task { agent_id, description, .. } => tag_agent(event, agent_id, description),
        };
        let _ = self.tx.send(event).await;
    }

    /// Step `step`'s streamed text was not the answer after all
    /// (`take_back_draft`); nothing streamed in a child.
    pub async fn take_back(&mut self, step: usize, content: &str, discarded: Option<&str>) {
        if self.streams() {
            take_back_draft(self.tx, &mut self.ctx, step, content, discarded).await;
        }
    }

    /// Step `step` failed (any failure: `step_retry.rs`): what
    /// it streamed leaves the answer (the screen takes the step's text back by
    /// its number), the screen is told the step is asked again (`step_retry`,
    /// the `retry`-th of `STEP_RETRIES`), and the loop waits (`pause_before`).
    /// False: the turn was stopped while it waited.
    async fn retry_step(&mut self, step: usize, retry: usize, at_least: Duration) -> bool {
        let wait = pause_before(retry, at_least);
        tracing::warn!(step, retry, wait_ms = wait.as_millis() as u64, "AI chat: the step failed; it is asked again");
        if self.streams() {
            self.take_back(step, "", None).await;
            let status = LoopEvent::Status { stage: "step_retry".to_string(), ahead: None, completed: Some(retry as u64), total: Some(STEP_RETRIES as u64), detail: None, step: Some(step) };
            self.send(status.into_value()).await;
        }
        tokio::select! {
            _ = tokio::time::sleep(wait) => !turn_stopped(),
            _ = until_turn_stopped() => false,
        }
    }

    pub async fn step(&mut self, step: usize) -> StepEnd {
        // The turn was stopped, or the session it runs for ended: no more
        // asking the row, no more tools (PA-194, SE-31).
        if turn_stopped() {
            return StepEnd::Stopped(None);
        }
        let tools_offered = !self.tools.schema().is_empty();
        log_chat_trace(&self.state.chat.trace, "llm_input", || {
            json!({
                "step": step,
                "mode": self.ctx.mode,
                "message_count": self.messages.len(),
                "messages": self.messages.clone(),
                "tools_count": self.tools.schema().len(),
                "tool_names": self.tools.names(),
            })
        })
        .await;
        // What is sent, measured once: the gauge's guess before the step, and
        // what the step's own count is taken against for the next guess. A
        // server that says what it read only with the reply leaves the gauge
        // on the last step until the answer is done, so the guess goes first
        // (chat-ui-feedback-2026-10-29.md U2).
        // What this turn's tools brought is made to fit the window first: a step
        // over it is refused by the model's server, and the turn ends on it.
        if let Some(window) = self.models.window(self.state).await {
            if fit_turn_to_window(&mut self.messages, self.tools.schema(), window, self.measured) {
                tracing::info!(step, window, "AI chat: the turn's results were cut to fit the model's window");
            }
        }
        let sent_bytes = if self.streams() { prompt_size(&self.messages, self.tools.schema()) } else { PromptSize::default() };
        if self.streams() && !self.models.says_prompt_first() {
            if let Some(window) = self.models.window(self.state).await {
                let guess = ContextUsage { prompt_tokens: estimate_prompt(sent_bytes, self.measured), completion_tokens: 0, context_length: Some(window) };
                self.send(LoopEvent::context(Some(step), guess, true).into_value()).await;
            }
        }
        let events = self.streams().then_some(self.tx);
        // A step whose thinking goes round in a circle is cut there and asked
        // once more, not to think, with a word of why; its thought is not kept
        // or sent back (chat-thinking-loop-2026-11-30.md).
        let mut unwound = false;
        // A step that failed in a way that may pass is asked again, up to
        // `STEP_RETRIES` times (chat-upstream-errors-2026-12-09.md).
        let mut retries = 0;
        let (reply, speed) = loop {
            let call = if unwound { self.models.call().clone().without_thinking() } else { self.models.call().clone() };
            let mut messages = self.messages.clone();
            if unwound {
                messages.push(wound_thought_reprompt(self.ctx.language));
            }
            let timed = match chat_timed(
                self.state,
                &call,
                messages,
                tools_offered.then(|| self.tools.schema().to_vec()),
                &self.tools.drafted(),
                true,
                events,
                Some(step),
            )
            .await
            {
                Ok(timed) => timed,
                Err(failure) if retries < STEP_RETRIES && !turn_stopped() => {
                    retries += 1;
                    if !self.retry_step(step, retries, failure.at_least).await {
                        return StepEnd::Stopped(None);
                    }
                    continue;
                }
                Err(failure) => return StepEnd::Failed(failure.said),
            };
            if !timed.wound {
                break (timed.reply, timed.speed);
            }
            if turn_stopped() {
                return StepEnd::Stopped(None);
            }
            let said = wound_thought_said(self.ctx.language);
            self.thinking.push_str(said);
            if self.streams() {
                self.send(LoopEvent::Thinking { content: said.to_string(), step: Some(step) }.into_value()).await;
            }
            if unwound || self.wound_thoughts >= WOUND_THOUGHTS_PER_TURN {
                return StepEnd::Failed(WOUND_THOUGHT_ERROR.to_string());
            }
            self.wound_thoughts += 1;
            unwound = true;
        };
        // How fast the turn writes: its own steps, all of them together
        // (chat-generation-speed-2026-11-26.md). A sub-agent's steps are on
        // a row of their own, beside the turn's, and are not in it.
        if self.streams() {
            self.ctx.generation = GenerationSpeed::joined(self.ctx.generation, speed);
        }

        // The gauge in the composer: the latest step's prompt is the whole
        // window as it stands, so this replaces the last value instead of
        // adding to it (chat-context-gauge-2026-09-22.md).
        if let (Some(usage), true) = (reply.usage, self.streams()) {
            self.ctx.context_usage = Some(usage);
            self.measured = Some(MeasuredStep { usage, sent: sent_bytes });
            self.send(LoopEvent::context(Some(step), usage, false).into_value()).await;
        }
        let calls = || {
            reply
                .tool_calls
                .iter()
                .map(|call| json!({"id": call.id, "name": call.name, "arguments": call.arguments}))
                .collect::<Vec<_>>()
        };
        log_chat_trace(&self.state.chat.trace, "llm_output", || {
            json!({
                "step": step,
                "mode": self.ctx.mode,
                "content": reply.content.clone(),
                "thinking": reply.thinking.clone(),
                "tool_calls": calls(),
            })
        })
        .await;
        if !reply.thinking.trim().is_empty() {
            self.thinking.push_str(&reply.thinking);
        }
        // The model's server cut the reply at its output limit: a call in it
        // may be cut in the middle of its arguments, so none is run, and the
        // conversation goes on without them (a call needs its result after it).
        let cut = reply.finish_reason() == llm_wire::llm_call::FinishReason::Length;
        if cut && !reply.tool_calls.is_empty() {
            let words = AssistantReply { content: reply.content.clone(), ..Default::default() };
            self.messages.push(assistant_message_from_reply(&words));
        } else {
            self.messages.push(assistant_message_from_reply(&reply));
        }
        let content = reply.content.clone();

        // Stopped while the model was writing: the reply stops where the
        // stream did, and what the screen shows is the answer (PA-194).
        if turn_stopped() {
            return StepEnd::Stopped(Some(content));
        }
        if cut {
            return self.cut_at_limit(step, content, !reply.tool_calls.is_empty()).await;
        }
        if reply.tool_calls.is_empty() {
            return self.answer_or_reprompt(step, content).await;
        }
        if !content.is_empty() {
            self.take_back(step, &content, None).await;
        }

        self.after_failure = self.had_retryable_error;
        self.had_retryable_error = false;
        self.had_result = false;
        let width = self.state.settings.current().ai_chat_max_parallel_reads as usize;
        let mut calls = std::collections::VecDeque::from(reply.tool_calls);
        while let Some(call) = calls.pop_front() {
            if turn_stopped() {
                return StepEnd::Stopped(None);
            }
            let mut batch = self.take_batch(call, &mut calls, width, step);
            let end = match batch.len() {
                1 => self.run_call(batch.remove(0), step).await,
                _ => self.run_reads(batch, step).await,
            };
            if let Some(end) = end {
                return end;
            }
        }
        // The model went on asking for a call it was told comes back the same:
        // the turn stops here, and says why (chat-thinking-loop-2026-11-30.md).
        if self.unchanged.gave_up() {
            let said = unchanged_calls_said(self.ctx.language).to_string();
            if self.streams() {
                self.send(LoopEvent::Token { content: said.clone() }.into_value()).await;
            }
            return StepEnd::Answer(said);
        }
        StepEnd::Next
    }

    /// `first`, and the calls after it that run together with it: while they
    /// are plain reads (the tools of the class `Read` that the conversation
    /// does not run itself), up to `width`. Any other call ends the run and
    /// starts the next one's turn alone, so a tool that changes something
    /// never overlaps a read; so does a call that is the same as one in the
    /// run, which the loop guard looks at only after the first one failed.
    pub fn take_batch(&self, first: ToolCall, rest: &mut std::collections::VecDeque<ToolCall>, width: usize, step: usize) -> Vec<ToolCall> {
        let mut batch = vec![first];
        if width < 2 || !self.runs_alongside(&batch[0], step) {
            return batch;
        }
        let mut signatures = vec![call_signature(&self.ctx.tools, &batch[0].name, &batch[0].arguments)];
        while batch.len() < width {
            let Some(next) = rest.front() else { break };
            let signature = call_signature(&self.ctx.tools, &next.name, &next.arguments);
            if signatures.contains(&signature) || !self.runs_alongside(next, step) {
                break;
            }
            signatures.push(signature);
            batch.extend(rest.pop_front());
        }
        batch
    }

    /// Whether a call may run at the same time as other reads: a read tool of
    /// the table that this loop has loaded, that the loop guard does not
    /// refuse, and that is not a card (a row that confirms reads asks the user
    /// first, and a card stops the loop). An MCP tool counts when its server
    /// says it only reads and the admin lets it run unasked. Nothing here
    /// changes the loop.
    pub fn runs_alongside(&self, call: &ToolCall, step: usize) -> bool {
        let Some(spec) = self.ctx.tools.spec(&call.name) else {
            // An MCP tool its server says only reads, which the admin lets run
            // unasked (`McpHost::runs_alongside`).
            return self.state.chat.mcp.runs_alongside(&call.name)
                && self.tools.loaded().iter().any(|def| def.name == call.name)
                && self.ctx.repeat_guard.refusal(&self.ctx.tools, &call.name, &call_signature(&self.ctx.tools, &call.name, &call.arguments)).is_none();
        };
        spec.class == ToolClass::Read
            && !spec.heavy
            && !Tool::named(&call.name).is_some_and(Tool::runs_in_the_conversation)
            && self.tools.loaded().iter().any(|def| def.name == call.name)
            && self.ctx.repeat_guard.refusal(&self.ctx.tools, &call.name, &call_signature(&self.ctx.tools, &call.name, &call.arguments)).is_none()
            && !self.unchanged.refuses(&call_signature(&self.ctx.tools, &call.name, &call.arguments))
            && self.read_card(call, step).is_none()
    }

    /// The row that hears what a card returns, and the ids of the rows that
    /// see a call's result (a child's and its parent's): the rows the turns
    /// run on as a card names them (`TurnModels::served`).
    pub fn viewers(&self) -> (CardRow, Vec<String>) {
        let own = self.models.card_row();
        match &self.role {
            AgentRole::Conversation => {
                let seen_by = vec![own.id.clone()];
                (own, seen_by)
            }
            AgentRole::Task { receiver, .. } => ((*receiver).clone(), vec![receiver.id.clone(), own.id]),
        }
    }

    /// The card a read becomes on a row that confirms reads (SR-25), settled by
    /// the turn's policy.
    pub fn read_card(&self, call: &ToolCall, step: usize) -> Option<ToolResult> {
        let (receiver, seen_by) = self.viewers();
        let seen_by: Vec<&str> = seen_by.iter().map(String::as_str).collect();
        let card = read_confirmation_card_seen_by(
            &self.ctx.tools,
            &receiver,
            &seen_by,
            self.ctx.confirm_reads,
            call,
            step,
            self.selected_parent_path,
            self.approval,
            self.ctx.language,
        )?;
        Some(card)
    }

    /// A reply with no tool call: the answer, or, once in a while, sent back.
    /// After a retryable failure (twice at most); while work is visibly
    /// unfinished (once a turn, and not on the last step, where the answer
    /// would be lost to the step limit; ai-chat-write-file-args-2026-09-27.md);
    /// for a generic offer of help right after a result (twice at most); and
    /// for a reply with nothing in it (once a turn, not on the last step).
    pub async fn answer_or_reprompt(&mut self, step: usize, content: String) -> StepEnd {
        if self.had_retryable_error && self.retryable_reprompts < 2 {
            self.retryable_reprompts += 1;
            if !content.is_empty() {
                self.take_back(step, &content, Some("retryable_error")).await;
            }
            self.messages.push(retryable_tool_error_reprompt(&self.ctx));
            self.had_retryable_error = false;
            self.had_result = false;
            return StepEnd::Next;
        }
        if !self.unfinished_reprompted && (self.max_steps == 0 || step < self.max_steps) {
            if let Some(reprompt) = unfinished_work_reprompt(&self.ctx.file_operations, &self.ctx.todos, self.ctx.language) {
                self.unfinished_reprompted = true;
                if !content.is_empty() {
                    self.take_back(step, &content, Some("unfinished_work")).await;
                }
                self.messages.push(reprompt);
                self.had_result = false;
                return StepEnd::Next;
            }
        }
        if self.had_result && self.generic_reprompts < 2 && is_generic_help_reply(&content) {
            self.generic_reprompts += 1;
            self.take_back(step, &content, Some("generic_reply")).await;
            self.messages.push(generic_tool_result_reprompt(self.ctx.language));
            self.had_result = false;
            return StepEnd::Next;
        }
        // No words and no call: nothing to take for an answer. A small model's
        // server answers so when the model called a tool whose definition it
        // was not given (the call is dropped before it gets here, so
        // `ToolSet::check` never sees it), and the turn ended "done" with an
        // empty answer (chat-product-split-fx1-2026-11-14.md). The model is told
        // what it may call and what it has to load first, once.
        if content.trim().is_empty() && !self.empty_reprompted && (self.max_steps == 0 || step < self.max_steps) {
            self.empty_reprompted = true;
            self.messages.push(empty_reply_reprompt(&self.tools, self.ctx.language));
            self.had_result = false;
            return StepEnd::Next;
        }
        StepEnd::Answer(content)
    }

    /// A reply the model's server cut at its output limit
    /// (chat-reply-cut-at-output-limit-2026-11-25.md): a model that wrote a
    /// whole site's code in its thinking ended "done" with an empty answer, and
    /// nobody was told. What it wrote stays on the screen, and it is asked once
    /// a turn to go on, shorter, with what it calls `dropped` said; cut again
    /// (or on the last step), the answer ends there and says why.
    pub async fn cut_at_limit(&mut self, step: usize, content: String, dropped: bool) -> StepEnd {
        tracing::warn!(step, dropped, "AI chat: the model's reply was cut at its output limit");
        if !self.cut_reprompted && (self.max_steps == 0 || step < self.max_steps) {
            self.cut_reprompted = true;
            if !content.is_empty() {
                self.take_back(step, &content, None).await;
            }
            self.messages.push(cut_reply_reprompt(dropped, self.ctx.language));
            self.had_result = false;
            return StepEnd::Next;
        }
        let said = cut_reply_said(self.ctx.language);
        if self.streams() {
            self.send(LoopEvent::Token { content: said.to_string() }.into_value()).await;
        }
        StepEnd::Answer(format!("{content}{said}"))
    }

    /// One tool call: its card or its result to the model, or the card that
    /// stops the loop.
    pub async fn run_call(&mut self, call: ToolCall, step: usize) -> Option<StepEnd> {
        let signature = call_signature(&self.ctx.tools, &call.name, &call.arguments);
        self.start_call(&call, step).await;
        let started = Instant::now();
        let outcome = self.route(&call, step, &signature).await;
        self.finish_call(&call, signature, outcome, started.elapsed(), step).await
    }

    /// The call begins: counted, and shown on the screen as running.
    pub async fn start_call(&mut self, call: &ToolCall, step: usize) {
        self.tool_calls += 1;
        let start_event = LoopEvent::ToolStart {
            tool: call.name.clone(),
            label: self.hosts.label(&call.name).to_string(),
            detail: tool_call_detail(&self.ctx.tools, &call.name, &call.arguments),
            call_id: call.id.clone(),
            step,
            agent_id: None,
            agent_label: None,
        }
        .into_value();
        self.send(start_event.clone()).await;
        self.ctx.tool_trace.push(start_event);
    }

    /// A run of reads (`take_batch`): all of them begin, then they run at the
    /// same time, and each is taken as the ones before it are done, so the
    /// screen, the trace and the messages to the model are in the order the
    /// calls were made. A stop of the turn drops what is still running, and
    /// each of those reports it, as a single call does.
    pub async fn run_reads(&mut self, calls: Vec<ToolCall>, step: usize) -> Option<StepEnd> {
        let mut signatures = Vec::with_capacity(calls.len());
        for call in &calls {
            signatures.push(call_signature(&self.ctx.tools, &call.name, &call.arguments));
            self.start_call(call, step).await;
        }
        // Every call here is a read (`runs_alongside`): the conversation has
        // read from now on, as `route` marks it.
        self.ctx.has_read = true;
        let run = ReadRun {
            state: self.state,
            hosts: self.hosts.clone(),
            uid: self.uid,
            models: self.models,
            turn: self.turn,
            selected_parent_path: self.selected_parent_path,
            language: self.ctx.language,
            step,
            #[cfg(any(test, feature = "test-support"))]
            hook: self.read_hook.clone(),
        };
        let mut done = futures::stream::FuturesOrdered::new();
        for call in &calls {
            done.push_back(run.call(call));
        }
        let mut stops = None;
        for (call, signature) in calls.iter().zip(signatures) {
            let Some((outcome, took)) = futures::StreamExt::next(&mut done).await else { break };
            if let Some(end) = self.finish_call(call, signature, outcome, took, step).await {
                stops.get_or_insert(end);
            }
        }
        stops
    }

    /// A call's outcome, taken: a card the policy runs now is run, a card it
    /// does not stops the loop; the failure and the ledger; the event for the
    /// screen; the result to the model. `took` is how long the tool ran.
    pub async fn finish_call(
        &mut self,
        call: &ToolCall,
        signature: String,
        outcome: Result<ToolResult, ToolError>,
        took: Duration,
        step: usize,
    ) -> Option<StepEnd> {
        let mut result = match outcome {
            Ok(result) => {
                // Full access / "always allow" run the card now instead of
                // stopping the loop (chat-agent-upgrade-2026-09-20.md).
                let settled = Instant::now();
                let (mut result, still_pending) = {
                    let approval = match &result.pending_operation {
                        Some(pending) if hands_on_a_read(pending) => std::borrow::Cow::Borrowed(self.approval),
                        _ => std::borrow::Cow::Borrowed(self.approval),
                    };
                    settle_pending_result(self.state, self.uid, &approval, self.turn, result).await
                };
                if let Some(pending) = still_pending {
                    return Some(StepEnd::Pending { result: Box::new(result), pending });
                }
                result.duration_ms = Some((took + settled.elapsed()).as_millis());
                // What an app's reading tool brought in is in the conversation, and so
                // are the names of the files any tool handed it (the built-in reads are
                // marked on the way to their tool).
                if (self.hosts.reads(&call.name) || result.brings_files) && result.error.is_none() {
                    self.ctx.has_read = true;
                }
                result
            }
            Err(error) => {
                let mut result = ToolResult::err(&call.name, &call.id, step, error);
                result.duration_ms = Some(took.as_millis());
                result
            }
        };
        // Pictures a tool brings for the model go to a row that reads them; a row
        // that does not is told so in words (its server refuses the step that
        // carries one and the turn would end).
        if !result.llm_images.is_empty() && !turn_shows_pictures(self.state, self.models).await {
            let count = std::mem::take(&mut result.llm_images).len();
            result.content = format!("{}\n{}", result.content, withheld_pictures_note(count, self.ctx.language == language::Language::En));
        }
        result.mode = Some(self.ctx.mode.clone());
        let failed = result.error.is_some();
        // A call that came back as the one before it did is said to be one (the
        // loop across steps, chat-thinking-loop-2026-11-30.md); a card waiting is no result.
        if !failed && result.pending_operation.is_none() {
            if let Some(note) = self.unchanged.record(&self.ctx.tools, &call.name, &signature, &result.content, self.ctx.language) {
                result.content = format!("{}\n{note}", result.content);
            }
        } else if failed && !result.content.contains(REFUSAL_MARKER) && !self.unchanged.refuses(&signature) {
            self.unchanged.broken();
        }
        if failed {
            self.ctx.note_failed_call(call, signature, &result);
            self.had_retryable_error = result.retryable.unwrap_or(true) || self.had_retryable_error;
        } else {
            self.ctx.file_operations.record(&self.ctx.tools, &call.name, &call.arguments, None);
            if result.auto_approved.is_some() {
                // A card ran: storage is not what the earlier failures saw.
                self.ctx.repeat_guard.forget();
            }
            if should_merge_sources(&self.ctx.tools, &call.name) && !result.sources.is_empty() {
                merge_unique_items(&mut self.ctx.sources, &result.sources);
            }
            if !result.presented_files().is_empty() {
                merge_unique_items(&mut self.ctx.presented_files, result.presented_files());
            }
        }
        let event = if failed { result.clone() } else { event_result_for_user(&self.ctx.tools, &call.name, result.clone()) }.into_event();
        self.ctx.tool_trace.push(event.clone());
        self.send(event).await;
        // A tool loaded by this call: how it is used goes with its result.
        let guide = self.loaded_guides.remove(&call.id).unwrap_or_default();
        let tool_message = tool_result_message_with_guide(&result, &self.ctx, &guide);
        self.had_result = true;
        log_chat_trace(&self.state.chat.trace, "tool_result_to_ai", || {
            json!({"step": step, "tool": call.name, "call_id": call.id, "tool_message": tool_message.clone()})
        })
        .await;
        self.messages.push(tool_message);
        None
    }

    /// A call's way to its tool: the loop guard's refusal, the tools
    /// offered, the read card on a row that confirms reads (SR-25), the web
    /// search card after a read (SC-51), `has_read`, and the tool. A stop of
    /// the turn drops a running tool: its child processes are killed on drop
    /// and its scratch files removed (PA-194, SE-31).
    pub async fn route(&mut self, call: &ToolCall, step: usize, signature: &str) -> Result<ToolResult, ToolError> {
        if let Some(refusal) = self.ctx.repeat_guard.refusal(&self.ctx.tools, &call.name, signature) {
            return Err(refusal);
        }
        if let Some(refusal) = self.unchanged.refusal(&call.name, signature, self.ctx.language) {
            return Err(refusal);
        }
        // Only a tool this loop offers runs; one it has not loaded yet is
        // loaded and runs, its guide going with the result (`ToolSet::check`).
        // The search for tools is the loop's own: it changes what the loop offers.
        if let Some(guide) = self.tools.check(&call.name)?.filter(|guide| !guide.is_empty()) {
            self.loaded_guides.insert(call.id.clone(), guide);
        }
        if call.name == TOOL_SEARCH_TOOL {
            return Ok(self.tools.search(call, step));
        }
        // A read on a row that confirms reads is a card first, an app's reading
        // tool (the files') too: the card is the loop's, by its own key.
        if let Some(card) = self.read_card(call, step) {
            return Ok(card);
        }
        let (_, seen_by) = self.viewers();
        let seen_by: Vec<&str> = seen_by.iter().map(String::as_str).collect();
        if let Some(card) = web_search_confirmation_card(call, step, self.ctx.has_read, &seen_by, self.approval) {
            return Ok(card);
        }
        let allow_hosts = self.state.settings.current().ai_chat_http_allow_hosts.clone();
        if let Some(card) = http_request_confirmation_card(call, step, self.ctx.has_read, &seen_by, self.approval, &allow_hosts) {
            return Ok(card);
        }
        let had_read = self.ctx.has_read;
        if tool_reads(&self.ctx.tools, &call.name, &call.arguments) {
            self.ctx.has_read = true;
        }
        let dispatched = async {
            match (&self.role, Tool::named(&call.name)) {
                (AgentRole::Conversation, Some(tool)) if tool.runs_in_the_conversation() => {
                    self.run_conversation_tool(tool, call, step, had_read).await
                }
                // An app's tool: the app runs it, and decides nothing the loop's
                // cards do (`run_host_call`).
                _ => match self.hosts.find(&call.name).cloned() {
                    Some(entry) => self.run_host_call(&entry, call, step, had_read).await,
                    None => {
                        dispatch_tool(
                            self.state,
                            self.uid,
                            call,
                            step,
                            self.selected_parent_path,
                            self.models,
                            self.turn,
                            self.ctx.language,
                        )
                        .await
                    }
                },
            }
        };
        tokio::select! {
            outcome = dispatched => outcome,
            _ = until_turn_stopped() => Err(stopped_error()),
        }
    }

    /// The tools the conversation runs in its own loop: the delegation (its
    /// children stream into the turn), the checklist, and the media tools
    /// with a progress line on their card (chat-media-input-2026-09-25.md 1-D).
    pub async fn run_conversation_tool(&mut self, tool: Tool, call: &ToolCall, step: usize, had_read: bool) -> Result<ToolResult, ToolError> {
        match tool {
            Tool::Task => Ok(run_task_tool(
                self.state,
                self.uid,
                call,
                step,
                self.selected_parent_path,
                self.models,
                self.approval,
                self.tx,
                self.ctx.language,
                self.turn,
                had_read,
            )
            .await?),
            Tool::TodoWrite => Ok(todo_write_impl(&mut self.ctx, call, step, self.tx).await?),
            // Asking back right after a retryable failure is what the prompt
            // forbids of an answer; the question is sent back once, too.
            Tool::AskUser if self.after_failure && !self.refused_early_question => {
                self.refused_early_question = true;
                Err(asked_after_failure(self.ctx.language))
            }
            Tool::AskUser => ask_user_impl(call, step, &self.ctx),
            other => Err(ToolError::final_error(format!("{} is not the conversation's own tool", other.name()))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{files_hosts, test_chat};
    use llm_wire::llm::ContextUsage;

    /// A chat completions server that streams its replies in order, one a
    /// request.
    async fn scripted_model(replies: Vec<Value>) -> String {
        use axum::routing::post;
        let replies = Arc::new(std::sync::Mutex::new(std::collections::VecDeque::from(replies)));
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move || {
                let replies = replies.clone();
                async move {
                    let delta = replies.lock().unwrap().pop_front().unwrap_or_else(|| json!({"content": "(no more)"}));
                    let body = format!("data: {}\n\ndata: [DONE]\n\n", json!({"choices": [{"delta": delta}]}));
                    axum::response::Response::builder().header("Content-Type", "text/event-stream").body(axum::body::Body::from(body)).unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/v1")
    }

    /// chat-ui-feedback-2026-10-29.md U2: a picture counts as a picture, not
    /// as its base64; the guess follows the last counted step at its tokens
    /// per byte, and starts from three bytes a token.
    #[test]
    fn the_gauge_guesses_from_what_is_sent() {
        let picture = "A".repeat(8000);
        let size = prompt_size(
            &[json!({"role": "user", "content": "abc", "images": [picture]}), json!({"role": "user", "content": [{"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}]})],
            &[json!({"name": "t"})],
        );
        assert_eq!(size.images, 2);
        assert!(size.bytes < 100, "{size:?}");

        let first = PromptSize { bytes: 3000, images: 1 };
        assert_eq!(estimate_prompt(first, None), 1000 + IMAGE_TOKENS_GUESS);
        let counted = MeasuredStep { usage: ContextUsage { prompt_tokens: 1600, completion_tokens: 20, context_length: Some(8000) }, sent: first };
        // 600 text tokens over 3000 bytes: 0.2 a byte, so 1000 bytes more is 200.
        assert_eq!(estimate_prompt(PromptSize { bytes: 4000, images: 1 }, Some(counted)), 1800);
        assert_eq!(estimate_prompt(PromptSize { bytes: 4000, images: 2 }, Some(counted)), 1800 + IMAGE_TOKENS_GUESS);
        assert_eq!(estimate_prompt(PromptSize { bytes: 2000, images: 0 }, Some(counted)), 667, "a shorter prompt starts over");
    }

    /// chat-ui-feedback-2026-10-29.md U2: a server that says what was read
    /// only with the reply gets the gauge's guess before the step's first
    /// piece, in the window the reply will name.
    #[tokio::test]
    async fn the_conversation_gets_the_guess_before_the_answer() {
        let base = scripted_model(vec![json!({"content": "こんにちは"})]).await;
        let chat = test_chat();
        chat.settings.edit(|layer| {
            layer.llm_rows = Some(crate::testing::rows_of(json!([{"service": "openai", "url": base, "group": "gpu1", "model": "m", "id": "row", "context_length": 32000}])));
        });
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let (tx, mut rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "system", "content": "s".repeat(300)}), json!({"role": "user", "content": "やあ"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", ToolSet::default(), &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default());
        assert!(matches!(agent.step(1).await, StepEnd::Answer(_)));
        drop(agent);
        drop(tx);
        let mut events = Vec::new();
        while let Some(event) = rx.recv().await {
            events.push(event);
        }
        let first_piece = events.iter().position(|event| event["type"] == "draft_token").expect("the answer streamed");
        let guess = events.iter().position(|event| event["type"] == "context").expect("a guess");
        assert!(guess < first_piece, "{events:?}");
        assert_eq!(events[guess]["estimated"], true);
        assert_eq!(events[guess]["context_length"], 32000);
        assert!(events[guess]["prompt_tokens"].as_u64().unwrap() >= 100, "{}", events[guess]);
    }

    /// AR-61: a task's child gets the same step as the conversation. A write
    /// that failed is remembered as a retryable failure and as work left
    /// undone, so an answer that skips it is sent back twice, once for each,
    /// before it is taken; the child used to report it as done at once.
    #[tokio::test]
    async fn a_child_is_sent_back_for_work_left_undone() {
        let base = scripted_model(vec![
            json!({"tool_calls": [{"index": 0, "id": "c1", "function": {"name": "write_file", "arguments": "{\"target\": \"/\", \"content\": \"x\"}"}}]}),
            json!({"content": "完了しました"}),
            json!({"content": "完了しました"}),
            json!({"content": "書けませんでした"}),
        ])
        .await;
        let chat = test_chat();
        chat.settings.edit(|layer| {
            layer.llm_rows = Some(crate::testing::rows_of(json!([{"service": "openai", "url": base, "group": "gpu1", "model": "m", "id": "row"}])));
        });
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let tools = ToolSet::for_turn_with(&state, None, &files_hosts()).await;
        let (tx, _rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let receiver = models.card_row();
        let role = AgentRole::Task { agent_id: "task-1", description: "d", receiver: &receiver };
        let messages = vec![json!({"role": "user", "content": "書いて"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, role, 10, messages, ChatSessionState::default()).with_hosts(files_hosts());
        assert!(matches!(agent.step(1).await, StepEnd::Next));
        assert_eq!(agent.tool_calls, 1);
        assert!(matches!(agent.step(2).await, StepEnd::Next), "sent back after a retryable failure");
        assert!(matches!(agent.step(3).await, StepEnd::Next), "sent back for the write it did not do");
        match agent.step(4).await {
            StepEnd::Answer(answer) => assert_eq!(answer, "書けませんでした"),
            _ => panic!("the third answer is taken"),
        }
    }

    /// chat-product-split-fx1-2026-11-14.md: a reply with no words and no call
    /// is no answer. The model is told once what it may call as it is and what
    /// it has to load first (`run_code` is only named until `tool_search` loads
    /// it), and the turn goes on; what it says next is taken, though it be
    /// empty again, and so is an empty reply on the last step.
    #[tokio::test]
    async fn an_empty_reply_is_sent_back_once_with_what_can_be_called() {
        let (base, seen) = crate::testing::recording_model(vec![json!({"content": " \n"}), json!({"content": ""}), json!({"content": ""})]).await;
        let chat = test_chat();
        chat.settings.edit(|layer| {
            layer.code_sandbox_enabled = Some(true);
            layer.llm_rows = Some(crate::testing::rows_of(json!([{"service": "openai", "url": base, "group": "gpu1", "model": "m", "id": "row"}])));
        });
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let tools = ToolSet::for_turn_with(&state, Some(&models), &HostToolSet::default()).await;
        assert!(tools.deferred.iter().any(|def| def.name == "run_code") && tools.names().contains(&TOOL_SEARCH_TOOL.to_string()));
        let (tx, _rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "user", "content": "run_code で計算して"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 3, messages, ChatSessionState::default());
        assert!(matches!(agent.step(1).await, StepEnd::Next), "an empty reply is not the answer");
        let told = agent.messages.last().unwrap().clone();
        let text = told["content"].as_str().unwrap();
        assert_eq!(told["role"], "user");
        assert!(text.contains("空でした") && text.contains(TOOL_SEARCH_TOOL) && text.contains("そのままでは呼べません: ") && text.contains("run_code"), "{text}");
        assert!(text.find(TOOL_SEARCH_TOOL).unwrap() < text.find("そのままでは呼べません").unwrap() && text.find("そのままでは呼べません").unwrap() < text.find(TODO_TOOL_NAME).unwrap(), "what is loaded, then what is not: {text}");
        match agent.step(2).await {
            StepEnd::Answer(answer) => assert!(answer.trim().is_empty(), "once: the second is taken as it is"),
            _ => panic!("sent back once only"),
        }
        assert_eq!(seen.lock().unwrap().len(), 2);
        assert!(seen.lock().unwrap()[1]["messages"].to_string().contains("空でした"), "the model read why it was asked again");

        // On the last step there is no step left to answer in.
        let (tx, _rx) = mpsc::channel(256);
        let mut last = AgentLoop::new(&state, 1000, &models, &policy, None, "/", ToolSet::default(), &tx, AgentRole::Conversation, 3, vec![json!({"role": "user", "content": "x"})], ChatSessionState::default());
        assert!(matches!(last.step(3).await, StepEnd::Answer(_)));
    }

    /// chat-reply-cut-at-output-limit-2026-11-25.md: a reply the server cut at
    /// its output limit is not the answer, and a call in it is not run; the
    /// model is asked once to go on, and cut again, the answer says why.
    #[tokio::test]
    async fn a_reply_cut_at_the_output_limit_is_asked_to_go_on_once_and_then_said_cut() {
        let cut_call = json!({"content": "書き始めます", "tool_calls": [{"index": 0, "id": "c1", "type": "function", "function": {"name": "list_files", "arguments": "{\"pa"}}], "finish_reason": "length"});
        let (base, seen) = crate::testing::recording_model(vec![cut_call, json!({"content": "続き", "finish_reason": "length"})]).await;
        let chat = test_chat();
        chat.settings.edit(|layer| {
            layer.llm_rows = Some(crate::testing::rows_of(json!([{"service": "openai", "url": base, "group": "gpu1", "model": "m", "id": "row"}])));
        });
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let (tx, _rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "user", "content": "サイトを作って"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", ToolSet::default(), &tx, AgentRole::Conversation, 5, messages, ChatSessionState::default());
        assert!(matches!(agent.step(1).await, StepEnd::Next), "a cut reply is not the answer");
        let sent_back = &agent.messages[agent.messages.len() - 2];
        assert_eq!(sent_back["role"], "assistant");
        assert!(sent_back.get("tool_calls").is_none(), "the cut call is not run, nor left without its result: {sent_back}");
        let told = agent.messages.last().unwrap()["content"].as_str().unwrap().to_string();
        assert!(told.contains("上限") && told.contains("実行していない"), "{told}");
        assert!(agent.ctx.tool_trace.iter().any(|event| event.to_string().contains("書き始めます")), "what it wrote stays on the screen");
        match agent.step(2).await {
            StepEnd::Answer(answer) => assert!(answer.starts_with("続き") && answer.contains("上限に達した"), "{answer}"),
            _ => panic!("sent back once only"),
        }
        assert_eq!(seen.lock().unwrap().len(), 2);
    }

    // ----- ai-router-2026-11-01.md A4: the reads of one reply run together.

    /// Calls of `list_files`, `c1`, `c2`, … (the arguments differ, so the loop
    /// guard counts them apart).
    fn list_calls(count: usize) -> Vec<Value> {
        (1..=count)
            .map(|index| {
                json!({"index": index - 1, "id": format!("c{index}"), "function": {"name": "list_files", "arguments": json!({"target": format!("/d{index}")}).to_string()}})
            })
            .collect()
    }

    /// A scripted model, a row for it, and the settings of the run: `width`
    /// is `ai_chat_max_parallel_reads`.
    async fn reads_context(replies: Vec<Value>, width: u64) -> (ChatContext, TurnModels) {
        let base = scripted_model(replies).await;
        let chat = test_chat();
        chat.settings.edit(|layer| {
            layer.llm_rows = Some(crate::testing::rows_of(json!([{"service": "openai", "url": base, "group": "gpu1", "model": "m", "id": "row"}])));
            layer.ai_chat_max_parallel_reads = Some(width);
        });
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        (state, models)
    }

    fn hook<F, Fut>(run: F) -> ReadHook
    where
        F: Fn(ToolCall) -> Fut + Send + Sync + 'static,
        Fut: std::future::Future<Output = Result<ToolResult, ToolError>> + Send + 'static,
    {
        Arc::new(move |call| futures::FutureExt::boxed(run(call)))
    }

    fn listed(call: &ToolCall) -> Result<ToolResult, ToolError> {
        Ok(ToolResult::ok(&call.name, &call.id, 1, format!("listed {}", call.id)))
    }

    /// What the screen was told of the calls, in order: `tool_start c1`, ….
    fn calls_told(rx: &mut mpsc::Receiver<Value>) -> Vec<String> {
        let mut told = Vec::new();
        while let Ok(event) = rx.try_recv() {
            let kind = event["type"].as_str().unwrap_or("");
            if matches!(kind, "tool_start" | "tool_result" | "tool_error") {
                told.push(format!("{kind} {}", event["call_id"].as_str().unwrap_or("")));
            }
        }
        told
    }

    /// The ids of the tool messages the model will read, in order.
    fn answered_ids(agent: &AgentLoop) -> Vec<String> {
        agent
            .messages
            .iter()
            .filter(|message| message["role"] == "tool")
            .map(|message| message["tool_call_id"].as_str().unwrap_or("").to_string())
            .collect()
    }

    async fn run_step(agent: &mut AgentLoop<'_>, step: usize) -> StepEnd {
        tokio::time::timeout(Duration::from_secs(10), agent.step(step)).await.expect("the step finished: its reads ran together")
    }

    /// Three reads in a row start before any of them ends: each waits for the
    /// others at a barrier, which a loop that runs them one by one never
    /// passes.
    #[tokio::test]
    async fn reads_in_a_row_run_together() {
        let (state, models) = reads_context(vec![json!({"tool_calls": list_calls(3)})], 4).await;
        let tools = ToolSet::for_turn_with(&state, None, &files_hosts()).await;
        let (tx, mut rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "user", "content": "見て"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default()).with_hosts(files_hosts());
        let barrier = Arc::new(tokio::sync::Barrier::new(3));
        let begun = Arc::new(std::sync::Mutex::new(Vec::new()));
        agent.read_hook = Some(hook({
            let (barrier, begun) = (barrier.clone(), begun.clone());
            move |call| {
                let (barrier, begun) = (barrier.clone(), begun.clone());
                async move {
                    begun.lock().unwrap().push(format!("begin {}", call.id));
                    barrier.wait().await;
                    begun.lock().unwrap().push(format!("end {}", call.id));
                    listed(&call)
                }
            }
        }));
        assert!(matches!(run_step(&mut agent, 1).await, StepEnd::Next));
        let log = begun.lock().unwrap().clone();
        assert!(log[..3].iter().all(|line| line.starts_with("begin")), "{log:?}");
        assert_eq!(agent.tool_calls, 3);
        assert_eq!(answered_ids(&agent), ["c1", "c2", "c3"]);
        assert_eq!(
            calls_told(&mut rx),
            ["tool_start c1", "tool_start c2", "tool_start c3", "tool_result c1", "tool_result c2", "tool_result c3"]
        );
        assert!(agent.ctx.has_read, "the conversation has read");
    }

    /// The results are taken in the order of the calls, to the model, to the
    /// screen and in the trace, whichever read ends first: the first one here
    /// waits for the last.
    #[tokio::test]
    async fn results_keep_the_order_of_the_calls() {
        let (state, models) = reads_context(vec![json!({"tool_calls": list_calls(3)})], 4).await;
        let tools = ToolSet::for_turn_with(&state, None, &files_hosts()).await;
        let (tx, mut rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "user", "content": "見て"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default()).with_hosts(files_hosts());
        let last_is_done = Arc::new(tokio::sync::Notify::new());
        agent.read_hook = Some(hook({
            let last_is_done = last_is_done.clone();
            move |call| {
                let last_is_done = last_is_done.clone();
                async move {
                    match call.id.as_str() {
                        "c1" => last_is_done.notified().await,
                        "c3" => last_is_done.notify_one(),
                        _ => {}
                    }
                    listed(&call)
                }
            }
        }));
        assert!(matches!(run_step(&mut agent, 1).await, StepEnd::Next));
        assert_eq!(answered_ids(&agent), ["c1", "c2", "c3"]);
        let told = calls_told(&mut rx);
        assert_eq!(told[3..], ["tool_result c1", "tool_result c2", "tool_result c3"], "{told:?}");
        let traced = agent.ctx.tool_trace.iter().map(|event| event["call_id"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>();
        assert_eq!(traced, ["c1", "c2", "c3", "c1", "c2", "c3"]);
    }

    /// A call that is not a read ends the run: the reads before it are done
    /// before it starts, and the reads after it begin a run of their own.
    #[tokio::test]
    async fn a_call_that_is_not_a_read_ends_the_run() {
        let mut calls = list_calls(5);
        calls[2] = json!({"index": 2, "id": "c3", "function": {"name": "todo_write", "arguments": json!({"todos": [{"content": "x", "status": "completed"}]}).to_string()}});
        let (state, models) = reads_context(vec![json!({"tool_calls": calls})], 4).await;
        let mut tools = ToolSet::for_turn_with(&state, None, &files_hosts()).await;
        // The checklist loaded, as after a search for it.
        assert!(tools.load(TODO_TOOL_NAME).is_some());
        let (tx, mut rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "user", "content": "見て"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default()).with_hosts(files_hosts());
        // Each run is two reads: they pass the barrier only together.
        let barrier = Arc::new(tokio::sync::Barrier::new(2));
        agent.read_hook = Some(hook({
            let barrier = barrier.clone();
            move |call| {
                let barrier = barrier.clone();
                async move {
                    barrier.wait().await;
                    listed(&call)
                }
            }
        }));
        assert!(matches!(run_step(&mut agent, 1).await, StepEnd::Next));
        let told = calls_told(&mut rx).into_iter().filter(|line| !line.contains("todo")).collect::<Vec<_>>();
        assert_eq!(
            told,
            [
                "tool_start c1", "tool_start c2", "tool_result c1", "tool_result c2",
                "tool_start c3", "tool_result c3",
                "tool_start c4", "tool_start c5", "tool_result c4", "tool_result c5",
            ],
        );
        assert_eq!(answered_ids(&agent), ["c1", "c2", "c3", "c4", "c5"]);
        assert_eq!(agent.ctx.todos.len(), 1, "the checklist ran in between");
    }

    /// The setting is the most that run together: 1 is one by one, 2 makes
    /// runs of two.
    #[tokio::test]
    async fn the_setting_is_how_many_reads_run_together() {
        for (width, expected) in [
            (1, vec!["start c1", "end c1", "start c2", "end c2", "start c3", "end c3"]),
            (2, vec!["start c1", "start c2", "end c1", "end c2", "start c3", "end c3"]),
        ] {
            let (state, models) = reads_context(vec![json!({"tool_calls": list_calls(3)})], width).await;
            let tools = ToolSet::for_turn_with(&state, None, &files_hosts()).await;
            let (tx, mut rx) = mpsc::channel(256);
            let policy = ApprovalPolicy::default();
            let messages = vec![json!({"role": "user", "content": "見て"})];
            let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default()).with_hosts(files_hosts());
            agent.read_hook = Some(hook(|call| async move { listed(&call) }));
            assert!(matches!(run_step(&mut agent, 1).await, StepEnd::Next));
            let told = calls_told(&mut rx).into_iter().map(|line| line.replace("tool_result", "end").replace("tool_error", "end").replace("tool_", "")).collect::<Vec<_>>();
            // (One by one, a read is the real tool, which has no files here and
            // fails; the order is what is checked.)
            assert_eq!(told, expected, "width {width}");
        }
    }

    /// The same call twice is not run together: the loop guard counts the
    /// first one's failure before it looks at the second.
    #[tokio::test]
    async fn the_same_call_twice_is_not_run_together() {
        let same = |id: &str| json!({"index": 0, "id": id, "function": {"name": "list_files", "arguments": "{\"target\": \"/d\"}"}});
        let (state, models) = reads_context(vec![json!({"tool_calls": [same("c1")]}), json!({"content": "x"})], 4).await;
        let tools = ToolSet::for_turn_with(&state, None, &files_hosts()).await;
        let (tx, _rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, vec![], ChatSessionState::default()).with_hosts(files_hosts());
        let mut rest = std::collections::VecDeque::from(vec![
            ToolCall { id: "c2".into(), name: "list_files".into(), arguments: json!({"target": "/e"}) },
            ToolCall { id: "c3".into(), name: "list_files".into(), arguments: json!({"target": "/d"}) },
        ]);
        let first = ToolCall { id: "c1".into(), name: "list_files".into(), arguments: json!({"target": "/d"}) };
        let batch = agent.take_batch(first, &mut rest, 4, 1);
        assert_eq!(batch.iter().map(|call| call.id.as_str()).collect::<Vec<_>>(), ["c1", "c2"]);
        assert_eq!(rest.len(), 1, "the repeat waits for the next run");
    }

    /// What may run together: the plain reads the loop has, not the media
    /// tools (they report progress and take the GPU), not code, not a tool of
    /// an MCP server that the host does not know to be a read, or one the loop
    /// does not have.
    #[tokio::test]
    async fn only_plain_reads_run_alongside() {
        let (state, models) = reads_context(vec![], 4).await;
        let tools = ToolSet::for_turn_with(&state, None, &files_hosts()).await;
        let (tx, _rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, vec![], ChatSessionState::default()).with_hosts(files_hosts());
        let call = |name: &str| ToolCall { id: "c".into(), name: name.into(), arguments: json!({"target": "/a"}) };
        for name in ["list_files", "search_files", "read_file", "grep_files", "search_rag"] {
            assert!(agent.runs_alongside(&call(name), 1), "{name}");
        }
        for name in ["write_file", "edit_file_replace", "todo_write", "task", "media_transcript", "video_frames", "run_code", "web_search", "mcp__srv__tool", "nothing"] {
            assert!(!agent.runs_alongside(&call(name), 1), "{name}");
        }
    }

    /// An MCP tool whose server says it only reads, and that the admin lets
    /// run unasked, runs beside other reads once the loop has loaded it; one
    /// that writes, or that asks for a card, does not, and ends the run.
    #[tokio::test]
    async fn an_mcp_tool_that_only_reads_runs_alongside() {
        let (state, models) = reads_context(vec![], 4).await;
        let mapping = |tool: &str, ask: bool, read_only: bool| McpToolMapping { exposed_name: format!("mcp__srv__{tool}"), server: "srv".into(), tool: tool.into(), kind: "tool".into(), require_approval: ask, read_only };
        let seeded = [("look", false, true), ("look_at", false, true), ("write", false, false), ("ask", true, true)];
        let mut offered = Vec::new();
        for (tool, ask, read_only) in seeded {
            let name = format!("mcp__srv__{tool}");
            state.chat.mcp.seed_for_test(&name, mapping(tool, ask, read_only)).await;
            offered.push(ToolDef { name, description: String::new(), parameters: json!({"type": "object", "properties": {}}), up_front: false, loads_with: Vec::new() });
        }
        let mut tools = ToolSet::from_offered(offered, files_hosts().index());
        for (tool, _, _) in seeded {
            assert!(tools.load(&format!("mcp__srv__{tool}")).is_some());
        }
        let (tx, _rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, vec![], ChatSessionState::default()).with_hosts(files_hosts());
        let call = |id: &str, tool: &str, arguments: Value| ToolCall { id: id.into(), name: format!("mcp__srv__{tool}"), arguments };
        assert!(agent.runs_alongside(&call("c", "look", json!({})), 1));
        for tool in ["write", "ask", "missing"] {
            assert!(!agent.runs_alongside(&call("c", tool, json!({})), 1), "{tool}");
        }
        let mut rest = std::collections::VecDeque::from(vec![
            call("c2", "look_at", json!({})),
            call("c3", "write", json!({})),
            call("c4", "look", json!({"n": 2})),
        ]);
        let batch = agent.take_batch(call("c1", "look", json!({})), &mut rest, 4, 1);
        assert_eq!(batch.iter().map(|call| call.id.as_str()).collect::<Vec<_>>(), ["c1", "c2"], "the write ends the run");
        assert_eq!(rest.len(), 2);
    }

    /// A row that confirms reads makes each read a card, and a card stops the
    /// loop: nothing runs together, and no call after the card begins.
    #[tokio::test]
    async fn a_read_that_is_a_card_is_not_run_together() {
        let (state, models) = reads_context(vec![json!({"tool_calls": list_calls(3)})], 4).await;
        let tools = ToolSet::for_turn_with(&state, None, &files_hosts()).await;
        let (tx, mut rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let ctx = ChatSessionState { confirm_reads: true, ..ChatSessionState::default() };
        let messages = vec![json!({"role": "user", "content": "見て"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ctx).with_hosts(files_hosts());
        agent.read_hook = Some(hook(|_| async { panic!("a card does not run its tool") }));
        assert!(matches!(run_step(&mut agent, 1).await, StepEnd::Pending { .. }));
        assert_eq!(calls_told(&mut rx), ["tool_start c1"]);
        assert_eq!(agent.tool_calls, 1);
    }

    /// A stop of the turn drops every read that is running, and each reports
    /// it as a single call does; the next step is the stop.
    #[tokio::test]
    async fn a_stop_ends_every_running_read() {
        let (state, models) = reads_context(vec![json!({"tool_calls": list_calls(3)})], 4).await;
        let tools = ToolSet::for_turn_with(&state, None, &files_hosts()).await;
        let (tx, mut rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "user", "content": "見て"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default()).with_hosts(files_hosts());
        let begun = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let dropped = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        agent.read_hook = Some(hook({
            let (begun, dropped) = (begun.clone(), dropped.clone());
            move |_| {
                let (begun, dropped) = (begun.clone(), dropped.clone());
                async move {
                    struct Dropped(Arc<std::sync::atomic::AtomicUsize>);
                    impl Drop for Dropped {
                        fn drop(&mut self) {
                            self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        }
                    }
                    let _on_drop = Dropped(dropped);
                    begun.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    std::future::pending::<Result<ToolResult, ToolError>>().await
                }
            }
        }));
        let stop = tokio_util::sync::CancellationToken::new();
        let stopper = {
            let (stop, begun) = (stop.clone(), begun.clone());
            async move {
                while begun.load(std::sync::atomic::Ordering::SeqCst) < 3 {
                    tokio::task::yield_now().await;
                }
                stop.cancel();
            }
        };
        let (end, _) = tokio::time::timeout(
            Duration::from_secs(10),
            async { tokio::join!(crate::turn_stop::run_turn_stoppable(stop.clone(), async { agent.step(1).await }), stopper) },
        )
        .await
        .expect("the stop ended the reads");
        assert!(matches!(end, StepEnd::Next));
        assert_eq!(dropped.load(std::sync::atomic::Ordering::SeqCst), 3, "every running read was dropped");
        let told = calls_told(&mut rx);
        assert_eq!(told[3..], ["tool_error c1", "tool_error c2", "tool_error c3"], "{told:?}");
        assert_eq!(answered_ids(&agent), ["c1", "c2", "c3"]);
        let stopped = crate::turn_stop::run_turn_stoppable(stop, async { agent.step(2).await }).await;
        assert!(matches!(stopped, StepEnd::Stopped(None)));
    }

    /// An app whose tool hands the conversation the file `file_a` (G11), and
    /// says it reads or not.
    struct Handing(bool);

    #[async_trait::async_trait]
    impl HostTools for Handing {
        fn id(&self) -> &str {
            "app"
        }

        fn tools(&self) -> Vec<HostToolSpec> {
            vec![HostToolSpec { reads: self.0, up_front: true, ..HostToolSpec::new("find_doc", "d", json!({"type": "object"})) }]
        }

        async fn call(&self, call: HostToolCall) -> HostToolOutcome {
            let files = if call.arguments["none"] == true { Vec::new() } else { vec![call.arguments["file"].as_str().unwrap_or("file_a").to_string()] };
            HostToolOutcome::Done { content: "found".into(), summary: None, sources: Vec::new(), images: Vec::new(), data: None, files }
        }
    }

    /// A chat with the file `file_a` of the user 1000, and its rows.
    fn handing_chat() -> (crate::testing::TestChat, TurnModels) {
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(crate::testing::rows_of(json!([{"service": "openai", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "m", "id": "row"}]))));
        chat.files.attach(1000, "s1", "file_a", "a.csv", "text/csv", b"1,2");
        let models = TurnModels::resolve(&chat.context, Some("row")).unwrap();
        (chat, models)
    }

    /// G11: a read that runs beside others (`ReadRun`) hands its files over as a
    /// single call does: the model is told them and the screen given them.
    #[tokio::test]
    async fn a_read_run_together_hands_its_files_over() {
        let (chat, models) = handing_chat();
        let hosts = HostToolSet::new(vec![Arc::new(Handing(true))]).unwrap();
        let run = ReadRun { state: &chat.context, hosts, uid: 1000, models: &models, turn: None, selected_parent_path: "/", language: Default::default(), step: 1, hook: None };
        let result = run.dispatch(&ToolCall { id: "c1".into(), name: "find_doc".into(), arguments: json!({}) }).await.unwrap();
        assert!(result.content.contains("chat:file_a") && result.brings_files && result.given_files.is_empty(), "{}", result.content);
        assert_eq!(result.into_event()["generated"][0]["id"], "file_a");
    }

    /// G11: a result that hands the conversation files is read, whatever the tool
    /// says of itself: the files' names are in what the model reads (SC-51). One
    /// that hands none, or only files that are not the conversation's, is not.
    #[tokio::test]
    async fn a_result_that_hands_files_is_read() {
        let (chat, models) = handing_chat();
        let hosts = HostToolSet::new(vec![Arc::new(Handing(false))]).unwrap();
        for (arguments, read) in [(json!({"none": true}), false), (json!({"file": "file_nobodys"}), false), (json!({}), true)] {
            let tools = ToolSet::for_turn_with(&chat.context, None, &hosts).await;
            let (tx, _rx) = mpsc::channel(256);
            let policy = ApprovalPolicy::default();
            let mut agent = AgentLoop::new(&chat.context, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, vec![], ChatSessionState::default()).with_hosts(hosts.clone());
            agent.run_call(ToolCall { id: "c1".into(), name: "find_doc".into(), arguments: arguments.clone() }, 1).await;
            assert_eq!(agent.ctx.has_read, read, "{arguments}");
        }
    }

    /// A model whose thinking goes round the same paragraphs for as long as it
    /// is read, on the first `looping` calls; then it answers `答え`. Every
    /// call's body is kept.
    async fn looping_model(looping: usize) -> (String, Arc<std::sync::Mutex<Vec<Value>>>) {
        use axum::routing::post;
        let bodies = Arc::new(std::sync::Mutex::new(Vec::new()));
        let seen = bodies.clone();
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move |axum::Json(body): axum::Json<Value>| {
                let seen = seen.clone();
                async move {
                    let call = {
                        let mut seen = seen.lock().unwrap();
                        seen.push(body);
                        seen.len()
                    };
                    let chunk = |delta: Value| format!("data: {}\n\n", json!({"choices": [{"delta": delta}]}));
                    let body: futures::stream::BoxStream<'static, Result<String, std::convert::Infallible>> = if call <= looping {
                        let round = [
                            "The question is whether to walk or to drive to the car wash fifty metres away.\n\n",
                            "Wait — maybe the user means how to get there. Walking takes about a minute.\n\n",
                            "Actually the car has to be there to be washed, so driving is the answer.\n\n",
                            "Hmm, but maybe the user is asking about the mode of transportation instead.\n\n",
                        ]
                        .concat();
                        Box::pin(futures::StreamExt::then(futures::stream::repeat(round), move |text| async move {
                            tokio::time::sleep(Duration::from_millis(2)).await;
                            Ok(chunk(json!({"reasoning_content": text})))
                        }))
                    } else {
                        Box::pin(futures::stream::iter([Ok(chunk(json!({"content": "答え"}))), Ok("data: [DONE]\n\n".to_string())]))
                    };
                    axum::response::Response::builder().header("Content-Type", "text/event-stream").body(axum::body::Body::from_stream(body)).unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (format!("http://{address}/v1"), bodies)
    }

    async fn loop_agent_step(looping: usize) -> (StepEnd, AgentLoopOutcome, Vec<Value>, Vec<Value>) {
        let (base, bodies) = looping_model(looping).await;
        let chat = test_chat();
        chat.settings.edit(|layer| {
            layer.llm_rows = Some(crate::testing::rows_of(json!([{"service": "openai", "url": base, "group": "gpu1", "model": "m", "id": "row"}])));
        });
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let (tx, mut rx) = mpsc::channel(100_000);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "user", "content": "洗車場に行くのは車? 徒歩?"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", ToolSet::default(), &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default());
        let end = tokio::time::timeout(Duration::from_secs(20), agent.step(1)).await.expect("the step ends");
        let outcome = AgentLoopOutcome { thinking: agent.thinking.clone(), messages: agent.messages.clone(), wound: agent.wound_thoughts };
        drop(agent);
        drop(tx);
        let mut events = Vec::new();
        while let Some(event) = rx.recv().await {
            events.push(event);
        }
        let bodies = bodies.lock().unwrap().clone();
        (end, outcome, events, bodies)
    }

    struct AgentLoopOutcome {
        thinking: String,
        messages: Vec<Value>,
        wound: usize,
    }

    /// chat-thinking-loop-2026-11-30.md: a step whose thinking goes round the
    /// same paragraphs is cut, and asked once more with a word of why; the
    /// circle is not kept or sent back, and the screen is told.
    #[tokio::test]
    async fn a_thought_that_goes_round_is_cut_and_the_step_asked_again() {
        let (end, outcome, events, bodies) = loop_agent_step(1).await;
        assert!(matches!(end, StepEnd::Answer(ref answer) if answer == "答え"), "the second asking answers");
        assert_eq!(bodies.len(), 2);
        let note = bodies[1]["messages"].as_array().unwrap().last().unwrap()["content"].as_str().unwrap().to_string();
        assert!(note.contains("繰り返し"), "{note}");
        assert!(!outcome.messages.iter().any(|message| message.to_string().contains("car wash")), "the circle is not sent back");
        assert!(!outcome.messages.iter().any(|message| message.to_string().contains("システムより")), "nor the word of why, after the step");
        assert_eq!(outcome.thinking.trim(), wound_thought_said(language::Language::Ja).trim());
        assert_eq!(outcome.wound, 1);
        let thought: String = events.iter().filter(|event| event["type"] == "thinking").filter_map(|event| event["content"].as_str()).collect();
        assert!(thought.contains("car wash") && thought.contains("打ち切りました"), "the screen saw the thought and the cut");
        assert!(thought.len() < 20_000, "cut within a few rounds: {}", thought.len());
    }

    /// A step asked again that goes round once more ends the turn with the
    /// error, instead of being asked a third time.
    #[tokio::test]
    async fn a_thought_that_goes_round_again_ends_the_step() {
        let (end, outcome, _events, bodies) = loop_agent_step(usize::MAX).await;
        assert!(matches!(end, StepEnd::Failed(ref error) if error == WOUND_THOUGHT_ERROR));
        assert_eq!(bodies.len(), 2);
        assert_eq!(outcome.wound, 1);
    }

    /// chat-thinking-loop-2026-11-30.md (the loop across steps): a model that asks for
    /// the same call step after step is told the result did not change, refused, and
    /// after two refusals the turn stops and says why.
    #[tokio::test]
    async fn a_call_asked_again_and_again_unchanged_stops_the_turn() {
        // A search that finds nothing to load: the same answer each time.
        let call = json!({"tool_calls": [{"index": 0, "id": "c", "function": {"name": "tool_search", "arguments": "{\"query\": \"天気\"}"}}]});
        let base = scripted_model(vec![call.clone(); 8]).await;
        let chat = test_chat();
        chat.settings.edit(|layer| {
            layer.llm_rows = Some(crate::testing::rows_of(json!([{"service": "openai", "url": base, "group": "gpu1", "model": "m", "id": "row"}])));
        });
        let state = chat.context.clone();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let tools = ToolSet::for_turn_with(&state, None, &files_hosts()).await;
        let (tx, _rx) = mpsc::channel(4096);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "user", "content": "書いて"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default())
            .with_hosts(files_hosts());
        let mut ends = Vec::new();
        for step in 1..=6 {
            match agent.step(step).await {
                StepEnd::Next => ends.push("next".to_string()),
                StepEnd::Answer(answer) => {
                    ends.push(answer);
                    break;
                }
                _ => panic!("step {step} ended otherwise"),
            }
        }
        assert_eq!(ends.len(), 4, "the first, the one said, two refused and the stop: {ends:?}");
        assert_eq!(ends.last().unwrap(), unchanged_calls_said(language::Language::Ja));
        let told: Vec<String> = agent.messages.iter().filter(|m| m["role"] == "tool").map(|m| m["content"].as_str().unwrap_or_default().to_string()).collect();
        assert!(!told[0].contains("直前と同じ"), "the first is new");
        assert!(told[1].contains("直前と同じ引数の呼び出しで、結果も同じでした"), "{}", told[1]);
        assert!(told[2].contains("実行しません") && told[3].contains("実行しません"), "{told:?}");
    }

    /// A turn whose results outgrow the window is cut to fit before the step is
    /// sent: the older pictures go first, then the older text, and the newest
    /// picture last; a turn that fits is left as it is.
    #[test]
    fn a_turn_over_the_window_is_cut_to_fit() {
        let picture = format!("data:image/jpeg;base64,{}", "A".repeat(5000));
        let tool = |text: &str, pictures: usize| {
            let mut message = json!({"role": "tool", "tool_call_id": "c", "content": text});
            if pictures > 0 {
                message["images"] = json!(vec![picture.clone(); pictures]);
            }
            message
        };
        let long = "x".repeat(6_000);
        let mut messages = vec![json!({"role": "user", "content": "deck を直して"}), tool(&long, 3), tool(&long, 3), tool("short", 2)];
        let fits = |messages: &[Value], window: u64| estimate_prompt(prompt_size(messages, &[]), None) <= (window as f64 * PROMPT_WINDOW_SHARE) as u64;
        // A window it fits is left alone.
        let mut wide = messages.clone();
        assert!(!fit_turn_to_window(&mut wide, &[], 100_000, None));
        assert_eq!(wide, messages);
        // One that drops the older pictures is enough.
        assert!(fit_turn_to_window(&mut messages, &[], 10_000, None));
        assert!(fits(&messages, 10_000), "{}", estimate_prompt(prompt_size(&messages, &[]), None));
        assert!(messages[1].get("images").is_none(), "the oldest pictures went first");
        assert_eq!(messages[3]["images"].as_array().unwrap().len(), 2, "the newest pictures stay");
        assert!(messages[1]["content"].as_str().unwrap().contains("窓に収めるため外しました"));
        // A narrower one cuts the older text too, and last the newest pictures.
        let mut narrow = vec![json!({"role": "user", "content": "q"}), tool(&long, 1), tool(&long, 0), tool(&long, 0), tool("short", 2)];
        assert!(fit_turn_to_window(&mut narrow, &[], 4_000, None));
        assert!(narrow[1]["content"].as_str().unwrap().contains("ここで切りました"));
        assert!(narrow[4].get("images").is_none(), "the newest pictures went last");
    }
}
