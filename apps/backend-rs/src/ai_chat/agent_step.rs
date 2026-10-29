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

use super::runtime::{
    event_result_for_user, generic_tool_result_reprompt, is_generic_help_reply, retryable_tool_error_reprompt,
    should_merge_sources, take_back_draft, tool_call_detail, STOPPED_TOOL_ERROR,
};
use super::*;
use crate::common::config::LlmModel;

/// Who runs the loop.
pub(super) enum AgentRole<'a> {
    /// The conversation's own loop: its answer streams to the screen, and
    /// its events are the turn's.
    Conversation,
    /// A task's child: its events carry its id, nothing of it streams, and
    /// a card it makes is the parent turn's, handed to the parent's row
    /// (`receiver`; SD-69, SD-73).
    Task { agent_id: &'a str, description: &'a str, receiver: &'a LlmModel },
}

/// How a step ended.
pub(super) enum StepEnd {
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
pub(super) struct AgentLoop<'a> {
    pub(super) state: &'a ChatContext,
    pub(super) uid: u32,
    pub(super) models: &'a TurnModels,
    pub(super) approval: &'a ApprovalPolicy,
    pub(super) turn: Option<&'a TurnRecord>,
    pub(super) selected_parent_path: &'a str,
    /// What the model can call, growing as it loads tools (`ToolSet`).
    pub(super) tools: ToolSet,
    pub(super) tx: &'a mpsc::Sender<Value>,
    pub(super) role: AgentRole<'a>,
    pub(super) max_steps: usize,
    pub(super) messages: Vec<Value>,
    pub(super) ctx: ChatSessionState,
    /// What the model thought, across the steps.
    pub(super) thinking: String,
    /// Tool calls run, across the steps.
    pub(super) tool_calls: usize,
    had_retryable_error: bool,
    had_result: bool,
    retryable_reprompts: usize,
    generic_reprompts: usize,
    unfinished_reprompted: bool,
    /// The step's calls come right after a retryable failure.
    after_failure: bool,
    /// A question asked right after one was refused (once a turn).
    refused_early_question: bool,
    /// The last step the server counted, against what it was sent: the
    /// gauge's guess before the next step starts from it.
    measured: Option<MeasuredStep>,
}

/// What a step was sent, as the gauge's guess counts it: the text's bytes,
/// and the pictures (a base64 picture's bytes say nothing of its tokens).
#[derive(Debug, Clone, Copy, Default, PartialEq)]
struct PromptSize {
    bytes: u64,
    images: u64,
}

/// A step the server counted, and what it was sent.
#[derive(Debug, Clone, Copy)]
struct MeasuredStep {
    usage: ContextUsage,
    sent: PromptSize,
}

/// Tokens a picture is guessed at before the server says: a vision model
/// takes some hundreds to a couple of thousand for one.
const IMAGE_TOKENS_GUESS: u64 = 1_000;

/// Whether a string is a picture's bytes: a `data:` URL, or a long run of
/// base64 (Ollama's `images`, Anthropic's `source.data`).
fn is_inline_picture(text: &str) -> bool {
    text.starts_with("data:image/")
        || (text.len() > 4096 && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'=')))
}

/// What the messages and the tool definitions a step sends come to.
fn prompt_size(messages: &[Value], tools: &[Value]) -> PromptSize {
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
fn estimate_prompt(sent: PromptSize, measured: Option<MeasuredStep>) -> u64 {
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

impl<'a> AgentLoop<'a> {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn new(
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
            after_failure: false,
            refused_early_question: false,
            measured: None,
        }
    }

    fn streams(&self) -> bool {
        matches!(self.role, AgentRole::Conversation)
    }

    /// An event for the screen: a child's carries its id.
    async fn send(&self, event: Value) {
        let event = match &self.role {
            AgentRole::Conversation => event,
            AgentRole::Task { agent_id, description, .. } => tag_agent(event, agent_id, description),
        };
        let _ = self.tx.send(event).await;
    }

    /// Step `step`'s streamed text was not the answer after all
    /// (`take_back_draft`); nothing streamed in a child.
    async fn take_back(&mut self, step: usize, content: &str, discarded: Option<&str>) {
        if self.streams() {
            take_back_draft(self.tx, &mut self.ctx, step, content, discarded).await;
        }
    }

    pub(super) async fn step(&mut self, step: usize) -> StepEnd {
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
        let sent_bytes = if self.streams() { prompt_size(&self.messages, self.tools.schema()) } else { PromptSize::default() };
        if self.streams() && !self.models.client().says_prompt_first() {
            if let Some(window) = self.models.client().window(&self.state.llm_models).await {
                let guess = ContextUsage { prompt_tokens: estimate_prompt(sent_bytes, self.measured), completion_tokens: 0, context_length: Some(window) };
                self.send(context_event(Some(step), guess, true)).await;
            }
        }
        let events = self.streams().then_some(self.tx);
        let reply = match chat_once(
            self.state,
            self.models.client(),
            self.messages.clone(),
            tools_offered.then(|| self.tools.schema().to_vec()),
            true,
            events,
            Some(step),
        )
        .await
        {
            Ok(reply) => reply,
            Err(error) => return StepEnd::Failed(error),
        };

        // The gauge in the composer: the latest step's prompt is the whole
        // window as it stands, so this replaces the last value instead of
        // adding to it (chat-context-gauge-2026-09-22.md).
        if let (Some(usage), true) = (reply.usage, self.streams()) {
            self.ctx.context_usage = Some(usage);
            self.measured = Some(MeasuredStep { usage, sent: sent_bytes });
            self.send(context_event(Some(step), usage, false)).await;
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
        self.messages.push(assistant_message_from_reply(&reply));
        let content = reply.content.clone();

        // Stopped while the model was writing: the reply stops where the
        // stream did, and what the screen shows is the answer (PA-194).
        if turn_stopped() {
            return StepEnd::Stopped(Some(content));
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
        for call in reply.tool_calls {
            if turn_stopped() {
                return StepEnd::Stopped(None);
            }
            if let Some(pending) = self.run_call(call, step).await {
                return pending;
            }
        }
        StepEnd::Next
    }

    /// A reply with no tool call: the answer, or, once in a while, sent back.
    /// After a retryable failure (twice at most); while work is visibly
    /// unfinished (once a turn, and not on the last step, where the answer
    /// would be lost to the step limit; ai-chat-write-file-args-2026-09-27.md);
    /// and for a generic offer of help right after a result (twice at most).
    async fn answer_or_reprompt(&mut self, step: usize, content: String) -> StepEnd {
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
        StepEnd::Answer(content)
    }

    /// One tool call: its card or its result to the model, or the card that
    /// stops the loop.
    async fn run_call(&mut self, call: ToolCall, step: usize) -> Option<StepEnd> {
        self.tool_calls += 1;
        let signature = call_signature(&call.name, &call.arguments);
        let start_event = json_event(
            "tool_start",
            [
                ("tool", Value::String(call.name.clone())),
                ("label", Value::String(call.name.clone())),
                ("detail", Value::String(tool_call_detail(&call.name, &call.arguments))),
                ("call_id", Value::String(call.id.clone())),
                ("step", Value::Number(step.into())),
            ],
        );
        self.send(start_event.clone()).await;
        self.ctx.tool_trace.push(start_event);
        let started = Instant::now();
        let mut result = match self.route(&call, step, &signature).await {
            Ok(result) => {
                // Full access / "always allow" run the card now instead of
                // stopping the loop (chat-agent-upgrade-2026-09-20.md).
                let (result, still_pending) = settle_pending_result(self.state, self.uid, self.approval, result).await;
                if let Some(pending) = still_pending {
                    return Some(StepEnd::Pending { result: Box::new(result), pending });
                }
                result
            }
            Err(error) => ToolResult::err(&call.name, &call.id, step, error),
        };
        result.duration_ms = Some(started.elapsed().as_millis());
        result.mode = Some(self.ctx.mode.clone());
        let failed = result.error.is_some();
        if failed {
            self.ctx.note_failed_call(&call, signature, &result);
            self.had_retryable_error = result.retryable.unwrap_or(true) || self.had_retryable_error;
        } else {
            self.ctx.file_operations.record(&call.name, &call.arguments, None);
            if result.auto_approved.is_some() {
                // A card ran: storage is not what the earlier failures saw.
                self.ctx.repeat_guard.forget();
            }
            if should_merge_sources(&call.name) && !result.sources.is_empty() {
                merge_unique_items(&mut self.ctx.sources, &result.sources);
            }
            if !result.presented_files().is_empty() {
                merge_unique_items(&mut self.ctx.presented_files, result.presented_files());
            }
        }
        let event = if failed { result.clone() } else { event_result_for_user(&call.name, result.clone()) }.into_event();
        self.ctx.tool_trace.push(event.clone());
        self.send(event).await;
        let tool_message = tool_result_message(&result, &self.ctx);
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
    pub(super) async fn route(&mut self, call: &ToolCall, step: usize, signature: &str) -> Result<ToolResult, ToolError> {
        if let Some(refusal) = self.ctx.repeat_guard.refusal(&call.name, signature) {
            return Err(refusal);
        }
        // Only a tool this loop offers runs; one it has not loaded yet is
        // loaded and asked for again (`ToolSet::check`). The search for
        // tools is the loop's own: it changes what the loop offers.
        self.tools.check(&call.name)?;
        if call.name == TOOL_SEARCH_TOOL {
            return Ok(self.tools.search(call, step));
        }
        let row = self.models.row();
        let (receiver, child) = match &self.role {
            AgentRole::Conversation => (row, None),
            AgentRole::Task { receiver, .. } => (*receiver, Some(row)),
        };
        let seen_by = std::iter::once(receiver.id.as_str()).chain(child.map(|row| row.id.as_str())).collect::<Vec<_>>();
        if let Some(card) = read_confirmation_card_seen_by(
            receiver,
            &seen_by,
            self.ctx.confirm_reads,
            call,
            step,
            self.selected_parent_path,
            self.approval,
            self.ctx.language,
        ) {
            return Ok(card);
        }
        if let Some(card) = web_search_confirmation_card(call, step, self.ctx.has_read, &seen_by, self.approval) {
            return Ok(card);
        }
        let allow_hosts = self.state.settings.current().ai_chat_http_allow_hosts.clone();
        if let Some(card) = http_request_confirmation_card(call, step, self.ctx.has_read, &seen_by, self.approval, &allow_hosts) {
            return Ok(card);
        }
        let had_read = self.ctx.has_read;
        if tool_reads(&call.name, &call.arguments) {
            self.ctx.has_read = true;
        }
        let dispatched = async {
            match (&self.role, Tool::named(&call.name)) {
                (AgentRole::Conversation, Some(tool)) if tool.runs_in_the_conversation() => {
                    self.run_conversation_tool(tool, call, step, had_read).await
                }
                _ => {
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
            }
        };
        tokio::select! {
            outcome = dispatched => outcome,
            _ = until_turn_stopped() => Err(ToolError::final_error(STOPPED_TOOL_ERROR)),
        }
    }

    /// The tools the conversation runs in its own loop: the delegation (its
    /// children stream into the turn), the checklist, and the media tools
    /// with a progress line on their card (chat-media-input-2026-09-25.md 1-D).
    async fn run_conversation_tool(&mut self, tool: Tool, call: &ToolCall, step: usize, had_read: bool) -> Result<ToolResult, ToolError> {
        let progress = || Progress::Tool { tx: self.tx.clone(), call_id: call.id.clone() };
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
            Tool::MediaTranscript => Ok(media_transcript_impl(self.state, self.uid, call, step, progress()).await?),
            Tool::VideoFrames => Ok(video_frames_impl(self.state, self.uid, call, step, self.models, self.turn, self.ctx.language, progress()).await?),
            other => Err(ToolError::final_error(format!("{} is not the conversation's own tool", other.name()))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let state = crate::api::test_support::test_chat();
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "gpu1", "model": "m", "id": "row", "chat_default": true, "context_length": 32000}]).to_string(),
        ));
        state.settings.save(&config).unwrap();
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
        let state = crate::api::test_support::test_chat();
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "gpu1", "model": "m", "id": "row", "chat_default": true}]).to_string(),
        ));
        state.settings.save(&config).unwrap();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let tools = ToolSet::for_turn(&state, None).await;
        let (tx, _rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let role = AgentRole::Task { agent_id: "task-1", description: "d", receiver: models.row() };
        let messages = vec![json!({"role": "user", "content": "書いて"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, role, 10, messages, ChatSessionState::default());
        assert!(matches!(agent.step(1).await, StepEnd::Next));
        assert_eq!(agent.tool_calls, 1);
        assert!(matches!(agent.step(2).await, StepEnd::Next), "sent back after a retryable failure");
        assert!(matches!(agent.step(3).await, StepEnd::Next), "sent back for the write it did not do");
        match agent.step(4).await {
            StepEnd::Answer(answer) => assert_eq!(answer, "書けませんでした"),
            _ => panic!("the third answer is taken"),
        }
    }
}
