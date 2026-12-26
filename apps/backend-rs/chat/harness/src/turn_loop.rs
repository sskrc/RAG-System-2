//! The turn's loop: what the model is asked, what the tools do and what goes
//! to the screen, from the turns before this one to the end of the answer.
//!
//! The loop keeps no conversation. It is given the earlier turns (`previous`)
//! and what the server read for it (the user's instructions, whether the
//! conversation had read something, the apps' tools), reaches the cards and
//! the conversation's files through `ports`, and gives back what happened
//! (`TurnOutcome`): how it ended, the answer, the trace the screen draws with
//! it, and the messages the turn adds to what the model reads next time
//! (`transcript_append`, ai-router-2026-11-01.md §7). Writing the turn into
//! its conversation is the driver's (`turn_driver.rs`); a guard
//! (`loop_boundary`) keeps the loop's sources from naming the server's
//! handles, so that it can move to a crate of its own (B5).
//!
//! The events go out as they happen, on `tx`. The closing ones (`metadata`,
//! `done`) do not: what is between the answer and them (a title the model
//! gives the conversation) is the driver's, and they follow it.


use super::*;

// The conversation a turn runs in, as the loop needs to know it, is the contract's
// (the backend files into it too); the path stays.
pub use ai_host_contract::chat_files::TurnRecord;

/// A message of the turns before this one, as the server kept it.
#[derive(Debug, Clone)]
pub struct Prior {
    /// `user`, `assistant` or `system`.
    pub role: &'static str,
    pub content: String,
}

/// What the server tells a log of the request, which the loop cannot know.
#[derive(Debug, Clone, Default)]
pub struct RequestNote {
    pub session_id: Option<String>,
    /// What the user typed, with the white space made even.
    pub text: String,
}

/// What the loop is given.
pub struct TurnInput<'a> {
    pub uid: u32,
    pub language: language::Language,
    /// The rows of the turn (resolved once).
    pub models: &'a TurnModels,
    pub approval: &'a ApprovalPolicy,
    /// The apps' tools, the files' among them.
    pub hosts: HostToolSet,
    /// The conversation the files go to; none when the turn is written
    /// nowhere.
    pub conversation: Option<&'a TurnRecord>,
    /// The folder the screen has open: what a tool that names no folder
    /// takes.
    pub selected_parent_path: &'a str,
    /// The line that tells the model of the file selected.
    pub selected_note: Option<String>,
    /// The user's message as the model reads it: the attachments are in it.
    pub user_message: String,
    /// Pictures the model is shown with the user's message (base64 of the copies
    /// the app made, `ImageCopies`): this turn's only, never in what the turn
    /// hands back to be kept (`transcript_append` keeps the words).
    pub user_images: Vec<String>,
    /// The card this turn answers, and what the model is told of it.
    pub followup: Option<OperationFollowup>,
    /// The turns before this one, oldest first: all the server read, which
    /// the loop fits to the window.
    pub previous: Vec<Prior>,
    /// The window the last step of the conversation had, when it is known.
    pub window: Option<u64>,
    /// The summary of the conversation before `earlier`, which the model reads
    /// in its place (chat-context-compaction-2026-12-13.md).
    pub summary: Option<String>,
    /// How many of the first `earlier` messages are past the caller's limit of
    /// the history: summarized, never sent.
    pub held_back: usize,
    /// The user's own instructions to the model.
    pub instructions: Option<String>,
    /// What the app remembers of the user, one note a line (`<user_memory>`,
    /// chat-design-memory-schedule-2026-11-23.md M1).
    pub memory: Option<String>,
    /// The note of the files the conversation held before this turn, by id:
    /// its own message ahead of this turn's.
    pub files_note: Option<String>,
    /// The conversation holds what a tool read before this turn: an
    /// attachment, a card's result, or a flag it had (SC-51).
    pub has_read: bool,
    pub note: RequestNote,
    /// What the user sends while the turn answers: the loop takes it between
    /// steps (`steer.rs`). None: nothing can be sent in.
    pub steer: Option<SteerInbox>,
}

/// How the turn ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnEnd {
    /// The model answered, or the steps ran out (the answer says so).
    Answered,
    /// The user stopped it (or the session it ran for ended).
    Stopped,
    /// A call made a card the policy does not run now: the turn stops for the
    /// user's click, and the answer goes on after it.
    WaitingApproval,
    /// The model could not be asked. The answer is the error, as the row
    /// holds it.
    Failed,
}

/// What came of the turn.
pub struct TurnOutcome {
    pub end: TurnEnd,
    /// The answer as the conversation keeps it: the text of the steps that
    /// were the answer, or the error of a failed turn.
    pub final_reply: String,
    pub thinking: String,
    /// What the screen draws with the answer: the trace, the sources, the
    /// files shown, the checklist, the window's count, and what the turn
    /// read.
    pub ctx: ChatSessionState,
    /// The messages this turn adds to what the model reads next time, in the
    /// order it read them: the answered card's call and result and the
    /// sentence after them, the user's message, then what the steps added
    /// (the model's calls and thoughts, the tools' results, the answer).
    pub transcript_append: Vec<Value>,
    /// The summary this turn made of the conversation's older part, for the
    /// caller to keep (`Compaction`).
    pub compaction: Option<Compaction>,
}

/// The messages a turn adds: the answered card's, the user's, and what the
/// steps pushed after the user's.
pub fn append_of(followup: Option<&OperationFollowup>, user_message: &str, added: &[Value]) -> Vec<Value> {
    let mut append = Vec::new();
    if let Some(followup) = followup {
        let [call, result] = followup.exchange.clone();
        append.extend([call, result, json!({"role": "system", "content": followup.system})]);
    }
    append.push(json!({"role": "user", "content": user_message}));
    append.extend_from_slice(added);
    append
}

/// One turn.
pub async fn run_turn(state: &ChatContext, input: TurnInput<'_>, tx: &mpsc::Sender<Value>) -> TurnOutcome {
    run_turn_over(state, input, None, tx).await
}

/// One turn over `earlier`: the messages of the turns before it kept whole (the
/// model's calls and thoughts with their signatures, the tools' results), as a
/// caller that keeps the conversation gives them back from the
/// `transcript_append` of each turn (ai-router-2026-11-01.md section 7). They
/// take the place of `input.previous`, which is text only; the window is kept
/// the same way (`fit_messages`).
pub async fn run_turn_over(state: &ChatContext, input: TurnInput<'_>, earlier: Option<Vec<Value>>, tx: &mpsc::Sender<Value>) -> TurnOutcome {
    let TurnInput {
        uid,
        language,
        models,
        approval,
        hosts,
        conversation,
        selected_parent_path,
        selected_note,
        user_message,
        user_images,
        followup,
        previous,
        window,
        summary,
        held_back,
        instructions,
        memory,
        files_note,
        has_read,
        note,
        steer,
    } = input;
    // However the loop ends, nothing more is let in after it.
    let _closing = steer.clone().map(ClosesInbox);
    let tools = turn_tools(state, models, approval, &hosts, &followup).await;
    let tool_schema = tools.schema().to_vec();
    let tools_enabled = !tool_schema.is_empty();
    let mut messages = Vec::new();
    let system_content = if tools_enabled {
        system_prompt_with_memory(&tools, language, approval, instructions.as_deref(), memory.as_deref())
    } else {
        direct_system_prompt(&state.own.prompt(), language, instructions.as_deref(), memory.as_deref())
    };
    // The turns before that do not fit are summarized (`compaction`).
    let fixed_tokens = fixed_tokens(&system_content, &tool_schema, &user_message, &followup);
    let (earlier, summary, compaction) = match earlier {
        Some(earlier) => {
            let (earlier, summary, compaction) = compact_earlier(state, models, language, tx, earlier, summary, held_back, window, fixed_tokens).await;
            (Some(earlier), summary, compaction)
        }
        None => (None, summary, None),
    };
    let summary = summary.map(|summary| summary_message(&summary, language));
    let normalized_history_count = push_system_and_history(&mut messages, system_content, fixed_tokens, summary, &followup, earlier, previous, window, conversation);
    push_user_messages(&mut messages, &files_note, &selected_note, &user_message, user_images);
    // What the steps add starts after the user's message.
    let added_from = messages.len();
    let ctx = turn_session_state(tools_enabled, language, models, &hosts, has_read, &followup);
    let max_agent_steps = state.chat.deployment.agent_max_steps();
    log_chat_trace(
        &state.chat.trace,
        "chat_request",
        || json!({
            "mode": ctx.mode,
            "session_id": note.session_id.clone(),
            "normalized_history_count": normalized_history_count,
            "message_count": messages.len(),
            "tools_enabled": tools_enabled,
            "tools_count": tool_schema.len(),
            "tool_names": tools.names(),
            "permission_mode": approval.mode_label(),
            "auto_approve_kinds": approval.auto_kinds.iter().cloned().collect::<Vec<_>>(),
            "text": note.text.clone(),
            "effective_prompt": user_message.clone(),
            "initial_messages": messages.clone(),
        }),
    )
    .await;

    let mut outcome = async {
        // The steps (`AgentLoop`, the same as a task's child's).
        let mut agent = AgentLoop::new(
            state,
            uid,
            models,
            approval,
            conversation,
            selected_parent_path,
            tools,
            tx,
            AgentRole::Conversation,
            max_agent_steps,
            messages,
            ctx,
        )
        .with_hosts(hosts);
        let mut final_reply = String::new();
        let mut stopped = false;
        let mut step = 1usize;
        while max_agent_steps == 0 || step <= max_agent_steps {
            // What the user sent meanwhile goes in after the last step's results;
            // not into a turn that was stopped (the screen gives it back).
            if let Some(inbox) = steer.as_ref().filter(|_| !turn_stopped()) {
                for message in inbox.take() {
                    push_steer(&mut agent, message, step).await;
                }
            }
            match agent.step(step).await {
                StepEnd::Next => step += 1,
                // Already on screen: its `draft_token`s are the answer.
                StepEnd::Answer(answer) => {
                    // A message that waits keeps the turn going, but not past the
                    // steps it has: one the loop does not take is the screen's to
                    // send as the next turn.
                    let waiting = match &steer {
                        Some(inbox) if max_agent_steps == 0 || step < max_agent_steps => inbox.take_or_close(),
                        _ => Vec::new(),
                    };
                    if waiting.is_empty() {
                        final_reply = answer;
                        break;
                    }
                    // The reply was not the answer: it joins the trace, and the
                    // model reads the message after it.
                    agent.take_back(step, &answer, None).await;
                    for message in waiting {
                        push_steer(&mut agent, message, step + 1).await;
                    }
                    step += 1;
                }
                StepEnd::Stopped(written) => {
                    if let Some(written) = written {
                        final_reply = written;
                    }
                    stopped = true;
                    break;
                }
                StepEnd::Failed(error) => {
                    return failed_outcome(tx, agent, step, error, &followup, &user_message, added_from).await;
                }
                StepEnd::Pending { result, pending } => {
                    return waiting_outcome(state, uid, models, conversation, tx, agent, result, pending, final_reply, &followup, &user_message, added_from).await;
                }
            }
        }
        finished_outcome(tx, agent, stopped, max_agent_steps, step, final_reply, &followup, &user_message, added_from).await
    }
    .await;
    outcome.compaction = compaction;
    outcome
}

/// The turn's tools: the core with the rest named, the question to the user
/// only where the policy offers it, and the answered card's tool loaded.
async fn turn_tools(
    state: &ChatContext,
    models: &TurnModels,
    approval: &ApprovalPolicy,
    hosts: &HostToolSet,
    followup: &Option<OperationFollowup>,
) -> ToolSet {
    // The core, with the rest named; the answered card's tool is loaded,
    // since the request carries its call (`ToolSet`).
    let mut tools = ToolSet::for_turn_with(state, Some(models), hosts).await;
    if !approval.offers_questions() {
        tools = tools.retain(|def| def.name != ASK_USER_TOOL);
    }
    if let Some(followup) = followup.as_ref() {
        tools.load_called(&followup.exchange[0]);
    }
    tools
}

/// What this turn sends no matter what: the history gets what the window has
/// left after it.
fn fixed_tokens(system_content: &str, tool_schema: &[Value], user_message: &str, followup: &Option<OperationFollowup>) -> usize {
    estimate_tokens(system_content)
        + estimate_tokens(&serde_json::to_string(&tool_schema).unwrap_or_default())
        + estimate_tokens(user_message)
        + followup.as_ref().map_or(0, |followup| estimate_tokens(&followup.text))
}

/// The turns before this one, the summary they are read with, and the summary
/// made now if any (chat-context-compaction-2026-12-13.md): when they do not
/// fit what the window leaves them, or some are held back past the caller's
/// limit, the older part is summarized with the summary before, and the rest
/// goes as it is. A summary that cannot be made leaves the turn as it was:
/// the held back messages are not sent, and the rest is cut to the window.
#[allow(clippy::too_many_arguments)]
async fn compact_earlier(
    state: &ChatContext,
    models: &TurnModels,
    language: Language,
    tx: &mpsc::Sender<Value>,
    earlier: Vec<Value>,
    summary: Option<String>,
    held_back: usize,
    window: Option<u64>,
    fixed_tokens: usize,
) -> (Vec<Value>, Option<String>, Option<Compaction>) {
    let summary_cost = summary.as_deref().map_or(0, |summary| message_cost(&summary_message(summary, language)));
    let budget = history_budget(window, fixed_tokens + summary_cost);
    let Some(summarized) = messages_to_summarize(&earlier, held_back, budget) else {
        return (earlier, summary, None);
    };
    let _ = tx.send(LoopEvent::Status { stage: "compacting".to_string(), ahead: None, completed: None, total: None, detail: None, step: None }.into_value()).await;
    match compaction::summarize(state, models, language, summary.as_deref(), &earlier[..summarized], window).await {
        Ok(made) => {
            tracing::info!(summarized, kept = earlier.len() - summarized, chars = made.chars().count(), "AI chat: the conversation's older part was summarized");
            let kept = earlier[summarized..].to_vec();
            (kept, Some(made.clone()), Some(Compaction { summary: made, summarized }))
        }
        Err(error) => {
            tracing::warn!(%error, summarized, "AI chat: the conversation's older part could not be summarized; it is cut to the window instead");
            let kept = earlier[held_back.min(earlier.len())..].to_vec();
            (kept, summary, None)
        }
    }
}

/// The system message, the earlier turns the window has room for, and the
/// answered card's exchange. How many messages of the earlier turns went in.
#[allow(clippy::too_many_arguments)]
fn push_system_and_history(
    messages: &mut Vec<Value>,
    system_content: String,
    fixed_tokens: usize,
    summary: Option<Value>,
    followup: &Option<OperationFollowup>,
    earlier: Option<Vec<Value>>,
    previous: Vec<Prior>,
    window: Option<u64>,
    conversation: Option<&TurnRecord>,
) -> usize {
    // The summary goes whatever the window: the history gets what is left.
    let fixed_tokens = fixed_tokens + summary.as_ref().map_or(0, message_cost);
    let session = conversation.map(|conversation| conversation.session_id.as_str());
    let history = match earlier {
        Some(earlier) => fit_messages(earlier, window, fixed_tokens, session),
        None => fit_previous(previous, window, fixed_tokens, session),
    };
    let normalized_history_count = history.len();
    messages.push(json!({
        "role": "system",
        "content": system_content,
    }));
    messages.extend(summary);
    messages.extend(history);
    if let Some(followup) = followup.as_ref() {
        followup.splice_into(messages);
    }
    normalized_history_count
}

/// The notes of the conversation's files and of the file selected, then the
/// user's message (with its pictures).
fn push_user_messages(
    messages: &mut Vec<Value>,
    files_note: &Option<String>,
    selected_note: &Option<String>,
    user_message: &str,
    user_images: Vec<String>,
) {
    // The files the conversation held before this turn, by id: its own
    // message ahead of this turn's, and not kept in the history, so the
    // earlier messages are not rewritten (a thinking signature binds to
    // them). It is the same all through the turn.
    if let Some(note) = &files_note {
        messages.push(json!({"role": "user", "content": note}));
    }
    if let Some(note) = &selected_note {
        messages.push(json!({"role": "user", "content": note}));
    }
    if user_images.is_empty() {
        messages.push(json!({"role": "user", "content": user_message}));
    } else {
        messages.push(json!({"role": "user", "content": user_message, "images": user_images}));
    }
}

/// What the screen draws with the answer, as the turn starts.
fn turn_session_state(
    tools_enabled: bool,
    language: language::Language,
    models: &TurnModels,
    hosts: &HostToolSet,
    has_read: bool,
    followup: &Option<OperationFollowup>,
) -> ChatSessionState {
    ChatSessionState {
        mode: if tools_enabled {
            "native_tools".to_string()
        } else {
            "direct_no_tool".to_string()
        },
        language,
        // An attachment, or an earlier turn that read something, is in the
        // window already (SC-51).
        confirm_reads: models.row().confirm_reads,
        tools: hosts.index(),
        has_read,
        answered_questions: followup.as_ref().map(|followup| followup.answered_questions.clone()).unwrap_or_default(),
        // What the approved card read is the answer's, as the same call's result
        // would have been on a row that asks for no click.
        sources: followup.as_ref().map(|followup| followup.sources.clone()).unwrap_or_default(),
        ..Default::default()
    }
}

/// The model could not be asked: the turn ends on the error alone.
async fn failed_outcome(
    tx: &mpsc::Sender<Value>,
    mut agent: AgentLoop<'_>,
    step: usize,
    error: String,
    followup: &Option<OperationFollowup>,
    user_message: &str,
    added_from: usize,
) -> TurnOutcome {
    // What streamed before the failure is not kept: the row
    // holds the error alone.
    take_back_draft(tx, &mut agent.ctx, step, "", None).await;
    let message = format!("(エラー: {})", shown_error(&error));
    let _ = tx.send(LoopEvent::Token { content: message.clone() }.into_value()).await;
    let transcript_append = append_of(followup.as_ref(), user_message, &agent.messages[added_from..]);
    TurnOutcome { end: TurnEnd::Failed, final_reply: message, thinking: agent.thinking, ctx: agent.ctx, transcript_append, compaction: None }
}

/// A call made a card the policy does not run now: the card is registered
/// and shown, and the turn waits for the user's click.
async fn waiting_outcome(
    state: &ChatContext,
    uid: u32,
    models: &TurnModels,
    conversation: Option<&TurnRecord>,
    tx: &mpsc::Sender<Value>,
    mut agent: AgentLoop<'_>,
    mut result: Box<ToolResult>,
    mut pending: Value,
    final_reply: String,
    followup: &Option<OperationFollowup>,
    user_message: &str,
    added_from: usize,
) -> TurnOutcome {
    let ctx = &mut agent.ctx;
    // The row this turn runs on, as a card names it: a card of
    // outside data goes back to it only (SE-33).
    stamp_card_row(&mut pending, &models.served());
    // 承認時はサーバー側に登録した内容だけを実行する
    register_pending_operation(state, &pending, uid, conversation.map(|conversation| conversation.session_id.as_str()));
    // What the screen and the trace hold of a request's card has
    // its secret headers hidden; the server runs the whole one.
    let pending = pending_for_screen(&pending);
    ctx.pending_operations.push(pending.clone());
    result.pending_operation = Some(pending);
    let event = result.clone().into_event();
    ctx.tool_trace.push(event.clone());
    let _ = tx.send(event).await;
    ctx.final_answer = final_reply.clone();
    // The turn is over even though the answer is not: the
    // conversation holds the card the user has to click, and
    // the continuation appends to this row.
    let transcript_append = append_of(followup.as_ref(), user_message, &agent.messages[added_from..]);
    TurnOutcome { end: TurnEnd::WaitingApproval, final_reply, thinking: agent.thinking, ctx: agent.ctx, transcript_append, compaction: None }
}

/// The steps ended with an answer, a stop, or no steps left: what the turn
/// gives back.
async fn finished_outcome(
    tx: &mpsc::Sender<Value>,
    mut agent: AgentLoop<'_>,
    stopped: bool,
    max_agent_steps: usize,
    step: usize,
    mut final_reply: String,
    followup: &Option<OperationFollowup>,
    user_message: &str,
    added_from: usize,
) -> TurnOutcome {
    let transcript_append = append_of(followup.as_ref(), user_message, &agent.messages[added_from..]);
    let thinking = std::mem::take(&mut agent.thinking);
    let mut ctx = std::mem::take(&mut agent.ctx);
    drop(agent);

    if !stopped && max_agent_steps > 0 && step > max_agent_steps && final_reply.trim().is_empty() {
        final_reply = "最大ステップ数に到達しました。現在の Tool 実行結果から判断できる範囲で処理を停止しました。".to_string();
        let _ = tx.send(LoopEvent::Token { content: final_reply.clone() }.into_value()).await;
    }
    ctx.final_answer = final_reply.clone();
    TurnOutcome { end: if stopped { TurnEnd::Stopped } else { TurnEnd::Answered }, final_reply, thinking, ctx, transcript_append, compaction: None }
}

/// A message the user sent while the turn answered, to the model before step
/// `step`, and to the screen and the trace as it went in.
async fn push_steer(agent: &mut AgentLoop<'_>, message: Steer, step: usize) {
    agent.messages.push(steer_message(&message));
    let event = LoopEvent::Steer { id: message.id, content: message.text, step }.into_value();
    agent.ctx.tool_trace.push(event.clone());
    let _ = agent.tx.send(event).await;
}

/// The turn's closing events: what the answer cites and shows, and how full
/// the context is, then the end of the stream. A failed turn has no metadata.
#[cfg(any(test, feature = "test-support"))]
pub async fn send_closing_events(tx: &mpsc::Sender<Value>, outcome: &TurnOutcome) {
    if outcome.end == TurnEnd::Failed {
        let _ = tx.send(LoopEvent::Done.into_value()).await;
    } else {
        send_metadata_and_done(tx, &outcome.ctx).await;
    }
}

/// A token count that errs high: UTF-8 bytes over three. A Japanese
/// character is three bytes and rarely less than one token; English runs
/// about four characters to a token, so this over-counts it by a third. Over
/// is the safe side — an under-count overflows the window.
pub fn estimate_tokens(text: &str) -> usize {
    text.len().div_ceil(3)
}

/// The share of the window the prompt may fill before the turn starts. The
/// rest is for what the turn itself adds: tool results, then the answer.
pub const HISTORY_WINDOW_SHARE: f64 = 0.5;

/// Tokens the history may take, or `None` when the window is unknown (the
/// first turn of a conversation, or a hosted API that does not say).
///
/// The fixed part — system prompt, tool definitions, this message — was
/// measured at 7,541 tokens of a 32,768 window on 2026-09-28, and it grows
/// with every tool added; a fixed count of past messages cannot know that.
pub fn history_budget(window: Option<u64>, fixed_tokens: usize) -> Option<usize> {
    let window = window.filter(|window| *window > 0)? as f64;
    Some(((window * HISTORY_WINDOW_SHARE) as usize).saturating_sub(fixed_tokens))
}

/// The newest entries that fit `budget`, oldest first, starting on a user
/// message so the model does not read an answer to a question it never saw.
pub fn fit_history(entries: Vec<Prior>, budget: Option<usize>) -> Vec<Prior> {
    let Some(budget) = budget else {
        return entries;
    };
    let mut kept = Vec::new();
    let mut used = 0usize;
    for entry in entries.into_iter().rev() {
        let cost = estimate_tokens(&entry.content);
        if used + cost > budget {
            break;
        }
        used += cost;
        kept.push(entry);
    }
    kept.reverse();
    while kept.first().is_some_and(|entry| entry.role == "assistant") {
        kept.remove(0);
    }
    kept
}

/// The turns before this one, as prompt messages: of what the server read,
/// the newest that fit what the window has left once `fixed_tokens` are in
/// (see [`history_budget`]).
pub fn fit_previous(previous: Vec<Prior>, window: Option<u64>, fixed_tokens: usize, session_id: Option<&str>) -> Vec<Value> {
    let read = previous.len();
    let budget = history_budget(window, fixed_tokens);
    let kept = fit_history(previous, budget);
    if kept.len() < read {
        tracing::debug!(session_id, read, kept = kept.len(), ?window, fixed_tokens, ?budget, "AI chat: history trimmed to the window");
    }
    kept.into_iter().map(|entry| json!({"role": entry.role, "content": entry.content})).collect()
}

/// What a whole message costs the window: its text, and the calls it makes.
pub(crate) fn message_cost(message: &Value) -> usize {
    let text = message.get("content").map(|content| content.as_str().map(str::to_string).unwrap_or_else(|| content.to_string())).unwrap_or_default();
    let calls = message.get("tool_calls").map(|calls| calls.to_string()).unwrap_or_default();
    estimate_tokens(&text) + estimate_tokens(&calls)
}

/// [`fit_previous`] for messages kept whole: the newest that fit what the
/// window has left, starting on a user message, so that no result is left
/// without the call it answers and no answer without its question.
pub fn fit_messages(earlier: Vec<Value>, window: Option<u64>, fixed_tokens: usize, session_id: Option<&str>) -> Vec<Value> {
    let read = earlier.len();
    let Some(budget) = history_budget(window, fixed_tokens) else {
        return earlier;
    };
    let mut kept = Vec::new();
    let mut used = 0usize;
    for message in earlier.into_iter().rev() {
        let cost = message_cost(&message);
        if used + cost > budget {
            break;
        }
        used += cost;
        kept.push(message);
    }
    kept.reverse();
    while kept.first().is_some_and(|message| message.get("role").and_then(Value::as_str) != Some("user")) {
        kept.remove(0);
    }
    if kept.len() < read {
        tracing::debug!(session_id, read, kept = kept.len(), ?window, fixed_tokens, budget, "AI chat: earlier messages trimmed to the window");
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::*;
    use std::collections::VecDeque;

    /// A chat completions server that streams its replies in order, one a
    /// request, and keeps the bodies it was sent.
    async fn recording_model(replies: Vec<Value>) -> (String, Arc<std::sync::Mutex<Vec<Value>>>) {
        use axum::routing::post;
        let replies = Arc::new(std::sync::Mutex::new(VecDeque::from(replies)));
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let kept = seen.clone();
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move |axum::Json(body): axum::Json<Value>| {
                let replies = replies.clone();
                let kept = kept.clone();
                async move {
                    kept.lock().unwrap().push(body);
                    let delta = replies.lock().unwrap().pop_front().unwrap_or_else(|| json!({"content": "(no more)"}));
                    let body = format!("data: {}\n\ndata: [DONE]\n\n", json!({"choices": [{"delta": delta}]}));
                    axum::response::Response::builder().header("Content-Type", "text/event-stream").body(axum::body::Body::from(body)).unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (format!("http://{address}/v1"), seen)
    }

    /// The loop's handles over nothing, with one chat row: `base`.
    fn state_on(base: &str) -> TestChat {
        let chat = test_chat();
        chat.settings.edit(|layer| {
            layer.llm_rows = Some(crate::testing::rows_of(json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "row"}])));
        });
        chat
    }

    fn input<'a>(models: &'a TurnModels, approval: &'a ApprovalPolicy, previous: Vec<Prior>, message: &str) -> TurnInput<'a> {
        TurnInput {
            uid: 1000,
            language: Default::default(),
            models,
            approval,
            hosts: HostToolSet::default(),
            conversation: None,
            selected_parent_path: "/",
            selected_note: None,
            user_message: message.to_string(),
            user_images: Vec::new(),
            followup: None,
            previous,
            window: None,
            summary: None,
            held_back: 0,
            instructions: None,
            memory: None,
            files_note: None,
            has_read: false,
            note: RequestNote::default(),
            steer: None,
        }
    }

    async fn events_of(rx: &mut mpsc::Receiver<Value>) -> Vec<Value> {
        let mut events = Vec::new();
        while let Ok(event) = rx.try_recv() {
            events.push(event);
        }
        events
    }

    fn roles(messages: &[Value]) -> Vec<&str> {
        messages.iter().filter_map(|message| message["role"].as_str()).collect()
    }

    /// An app with one tool that reads.
    struct Notes;

    #[async_trait::async_trait]
    impl HostTools for Notes {
        fn id(&self) -> &str {
            "notes"
        }

        fn tools(&self) -> Vec<HostToolSpec> {
            vec![HostToolSpec { reads: true, up_front: true, ..HostToolSpec::new("find_note", "メモを探します。", json!({"type": "object"})) }]
        }

        async fn call(&self, _: HostToolCall) -> HostToolOutcome {
            HostToolOutcome::Done { content: "メモ: 買い物リスト".into(), summary: None, sources: Vec::new(), images: Vec::new(), data: None, files: Vec::new() }
        }
    }

    fn call_of(id: &str, name: &str, arguments: Value) -> Value {
        json!({"tool_calls": [{"index": 0, "id": id, "function": {"name": name, "arguments": arguments.to_string()}}]})
    }

    /// The loop answers from the turns it is given, and keeps nothing of the
    /// conversation: no conversation exists in the store when it is done, and
    /// the closing events are left to the caller.
    #[tokio::test]
    async fn the_loop_answers_from_the_turns_it_is_given_and_writes_nothing() {
        let (base, seen) = recording_model(vec![json!({"content": "はい"})]).await;
        let chat = state_on(&base);
        let state = &chat.context;
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let previous = vec![Prior { role: "user", content: "前の質問".into() }, Prior { role: "assistant", content: "前の答え".into() }];
        let (tx, mut rx) = mpsc::channel(256);

        let outcome = run_turn(state, input(&models, &approval, previous, "次の質問"), &tx).await;

        assert_eq!((outcome.end, outcome.final_reply.as_str()), (TurnEnd::Answered, "はい"));
        let sent = seen.lock().unwrap()[0]["messages"].clone();
        let texts: Vec<&str> = sent.as_array().unwrap().iter().filter_map(|message| message["content"].as_str()).collect();
        assert!(texts.contains(&"前の質問") && texts.contains(&"前の答え"), "{texts:?}");
        assert_eq!(texts.last(), Some(&"次の質問"));
        assert_eq!(
            outcome.transcript_append,
            vec![json!({"role": "user", "content": "次の質問"}), json!({"role": "assistant", "content": "はい"})],
            "what the turn adds: the user's message and the answer"
        );
        let events = events_of(&mut rx).await;
        assert!(events.iter().any(|event| event["type"] == "draft_token" || event["type"] == "token"), "the answer streams");
        assert!(events.iter().all(|event| event["type"] != "done" && event["type"] != "metadata"), "the caller closes the stream");
    }

    /// What a tool turn adds holds the model's call, the tool's result and the
    /// answer, in the order the model read them (§7 of the plan: the caller
    /// keeps them for the next turn).
    #[tokio::test]
    async fn a_tool_turn_adds_the_call_the_result_and_the_answer() {
        let (base, _) = recording_model(vec![call_of("c1", "find_note", json!({})), json!({"content": "買い物リストでした"})]).await;
        let chat = state_on(&base);
        let state = &chat.context;
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, _rx) = mpsc::channel(256);
        let mut given = input(&models, &approval, Vec::new(), "メモを探して");
        given.hosts = HostToolSet::new(vec![Arc::new(Notes)]).unwrap();

        let outcome = run_turn(state, given, &tx).await;

        assert_eq!(outcome.end, TurnEnd::Answered);
        assert_eq!(roles(&outcome.transcript_append), ["user", "assistant", "tool", "assistant"]);
        assert_eq!(outcome.transcript_append[1]["tool_calls"][0]["function"]["name"], "find_note");
        assert!(outcome.transcript_append[2]["content"].as_str().unwrap().contains("メモ: 買い物リスト"));
        assert_eq!(outcome.transcript_append[3]["content"], "買い物リストでした");
        assert!(outcome.ctx.has_read, "a read tool's result is a read");
    }

    /// A card that stops the turn is put through the card store the loop is
    /// given, tied to the conversation the loop is told, and the turn ends
    /// waiting for the click.
    #[tokio::test]
    async fn a_card_goes_through_the_pending_store_the_loop_is_given() {
        let question = json!({"questions": [{"question": "どの形式にしますか？", "header": "形式", "options": ["mp4", "webm"]}]});
        // The question is loaded first, as every tool is (chat-tools-on-demand-2026-11-30.md).
        let (base, seen) = recording_model(vec![call_of("s", TOOL_SEARCH_TOOL, json!({"query": ASK_USER_TOOL})), call_of("c1", ASK_USER_TOOL, question)]).await;
        let chat = state_on(&base);
        let state = &chat.context;
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, mut rx) = mpsc::channel(256);
        let conversation = TurnRecord { session_id: "s1".into(), assistant_message_id: "m1".into() };
        let mut given = input(&models, &approval, Vec::new(), "動画を変換して");
        given.conversation = Some(&conversation);

        let outcome = run_turn(state, given, &tx).await;

        assert_eq!(outcome.end, TurnEnd::WaitingApproval);
        assert_eq!(seen.lock().unwrap().len(), 2, "the turn stopped at the card");
        let events = events_of(&mut rx).await;
        let card = events.iter().find_map(|event| event.get("pending_operation").filter(|card| !card.is_null())).expect("the card on the stream");
        let id = field_str(card, "operation_id").unwrap();
        assert_eq!(outcome.ctx.pending_operations.len(), 1);
        match chat.pending.take(id, 1000, 3600).unwrap() {
            PendingTake::Found { session_id, .. } => assert_eq!(session_id.as_deref(), Some("s1"), "the card is tied to the conversation the loop was told"),
            other => panic!("the card went through the store the loop is given: {other:?}"),
        }
        assert!(matches!(chat.pending.take(id, 1000, 3600).unwrap(), PendingTake::Missing), "taking a card takes it out");
    }

    /// The note of the conversation's files, which the driver made of the files
    /// store, is a message of its own ahead of the user's: the loop reads no
    /// files store for it.
    #[tokio::test]
    async fn the_note_of_the_files_the_loop_is_given_reaches_the_model() {
        let (base, seen) = recording_model(vec![json!({"content": "はい"})]).await;
        let chat = state_on(&base);
        let state = &chat.context;
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, _rx) = mpsc::channel(256);
        let conversation = TurnRecord { session_id: "s1".into(), assistant_message_id: "m1".into() };
        let mut given = input(&models, &approval, Vec::new(), "続きです");
        given.conversation = Some(&conversation);
        given.files_note = Some("この会話のファイル: chat:f1 memo.txt".to_string());

        run_turn(state, given, &tx).await;

        assert_eq!(chat.files.lists(), 0, "the loop lists no files itself");
        let sent = seen.lock().unwrap()[0]["messages"].to_string();
        assert!(sent.contains("chat:f1") && sent.contains("memo.txt"), "{sent}");
    }

    /// chat-context-compaction-2026-12-13.md: what the caller holds back past
    /// its limit is summarized by the turn's model with the summary before, in a
    /// request without tools; the turn then reads the new summary at the head of
    /// the history and the rest as it was, and hands the summary back to be kept.
    #[tokio::test]
    async fn the_older_part_is_summarized_and_read_at_the_head() {
        let (base, seen) = recording_model(vec![json!({"content": "- 表を作った (chat:file_9)"}), json!({"content": "はい"})]).await;
        let chat = state_on(&base);
        let state = &chat.context;
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, mut rx) = mpsc::channel(256);
        let mut given = input(&models, &approval, Vec::new(), "続き");
        given.summary = Some("前の要約".to_string());
        given.held_back = 2;
        let earlier = vec![
            json!({"role": "user", "content": "古い頼み"}),
            json!({"role": "assistant", "content": "古い答え"}),
            json!({"role": "user", "content": "新しい頼み"}),
            json!({"role": "assistant", "content": "新しい答え"}),
        ];

        let outcome = run_turn_over(state, given, Some(earlier), &tx).await;

        assert_eq!(outcome.compaction, Some(Compaction { summary: "- 表を作った (chat:file_9)".to_string(), summarized: 2 }));
        assert!(events_of(&mut rx).await.iter().any(|event| event["type"] == "status" && event["stage"] == "compacting"));
        let seen = seen.lock().unwrap();
        assert_eq!(seen.len(), 2, "the summary, then the step");
        let asked = seen[0]["messages"].to_string();
        assert!(asked.contains("前の要約") && asked.contains("古い頼み") && !asked.contains("新しい頼み"), "{asked}");
        assert!(seen[0].get("tools").is_none_or(Value::is_null), "the summary is asked without tools: {}", seen[0]);
        let step = seen[1]["messages"].as_array().unwrap();
        assert_eq!(roles(step), ["system", "user", "user", "assistant", "user"]);
        assert!(step[1]["content"].as_str().unwrap().contains("chat:file_9"), "{}", step[1]);
        assert!(!seen[1]["messages"].to_string().contains("古い頼み"), "what was summarized is not sent");
    }

    /// In full access the model is not offered `ask_user` and is told to decide
    /// and say what it assumed; asking, it is offered (chat-full-access-no-questions-2026-11-21.md).
    #[tokio::test]
    async fn full_access_offers_no_question_tool_and_says_to_decide() {
        let (base, seen) = recording_model(vec![json!({"content": "はい"}), json!({"content": "はい"})]).await;
        let chat = state_on(&base);
        let state = &chat.context;
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        for full in [true, false] {
            let approval = ApprovalPolicy { full_access: full, auto_kinds: Default::default(), unattended: None, places: None };
            let (tx, _rx) = mpsc::channel(256);
            run_turn(state, input(&models, &approval, Vec::new(), "こんにちは"), &tx).await;
        }
        let seen = seen.lock().unwrap();
        let system = |body: &Value| body["messages"][0]["content"].as_str().unwrap_or_default().to_string();
        // Offered, it is named in one line, to be loaded.
        let has_ask = |body: &Value| system(body).contains(&format!("  - {ASK_USER_TOOL}: "));
        assert!(!has_ask(&seen[0]) && has_ask(&seen[1]), "full: no ask_user, ask: ask_user");
        assert!(system(&seen[0]).contains("ユーザーには質問せず") && !system(&seen[0]).contains("ask_user"), "{}", system(&seen[0]));
        assert!(system(&seen[1]).contains("ask_user"));
    }

    /// A step that failed in a way that may pass is asked again: what it
    /// streamed is taken back, the screen is told which retry it is, and the
    /// turn ends on the answer of the try that passed. Every failure is asked
    /// again, a refusal of the request too, and a failure that goes on is
    /// asked ten times more and then ends the turn
    /// (chat-upstream-errors-2026-12-09.md, chat-retry-not-triggered-2026-12-09.md).
    #[tokio::test]
    async fn a_step_that_may_pass_is_asked_again_up_to_ten_times() {
        use crate::testing::FakeRouter;
        async fn turn_on(router: &FakeRouter) -> (TurnOutcome, Vec<Value>) {
            let chat = test_chat();
            chat.settings.edit(|layer| layer.llm_rows = Some(router.rows(&[("row", false)], None, ai_contract::lease::LeaseClass::Interactive, 1)));
            let state = &chat.context;
            let models = TurnModels::resolve(state, Some("row")).unwrap();
            let approval = ApprovalPolicy::default();
            let (tx, mut rx) = mpsc::channel(4096);
            let outcome = run_turn(state, input(&models, &approval, Vec::new(), "こんにちは"), &tx).await;
            (outcome, events_of(&mut rx).await)
        }
        let retries = |events: &[Value]| events.iter().filter(|event| event["type"] == "status" && event["stage"] == "step_retry").map(|event| event["completed"].as_u64().unwrap()).collect::<Vec<_>>();

        // Two breaks, then an answer.
        let router = FakeRouter::start().await;
        router.fail_times("upstream_error", 2);
        router.think("考え", "sig");
        let (outcome, events) = turn_on(&router).await;
        assert_eq!((outcome.end, outcome.final_reply.as_str()), (TurnEnd::Answered, "はい"));
        assert_eq!(outcome.thinking, "考え", "the thinking of the broken tries is not kept");
        assert_eq!(router.seen().len(), 3, "the first try and two more");
        assert!(router.seen().iter().all(|seen| seen.body["model"] == "row" && seen.body["messages"] == router.seen()[0].body["messages"]), "every try asks the same model the same");
        assert_eq!(retries(&events), [1, 2]);
        assert!(events.iter().any(|event| event["type"] == "status" && event["stage"] == "step_retry" && event["total"] == 10 && event["step"] == 1), "the screen drops the step's streamed thinking by its number");
        let took_back = events.iter().filter(|event| event["type"] == "assistant_text" && event["step"] == 1 && event["content"] == "").count();
        assert_eq!(took_back, 2, "the text of each broken try leaves the answer");

        // The request refused (a model's server that answers its own crash as
        // HTTP 400 too): asked again all the same (chat-retry-not-triggered-2026-12-09.md).
        let router = FakeRouter::start().await;
        router.fail_times("upstream_refused", 1);
        let (outcome, events) = turn_on(&router).await;
        assert_eq!((outcome.end, outcome.final_reply.as_str()), (TurnEnd::Answered, "はい"));
        assert_eq!(router.seen().len(), 2);
        assert_eq!(retries(&events), [1]);

        // A break that goes on: ten more, then the turn ends on it.
        let router = FakeRouter::start().await;
        router.fail_with("upstream_error");
        let (outcome, events) = turn_on(&router).await;
        assert_eq!(outcome.end, TurnEnd::Failed);
        assert!(outcome.final_reply.contains("upstream_error"), "{}", outcome.final_reply);
        assert_eq!(router.seen().len(), 11);
        assert_eq!(retries(&events), (1..=10).collect::<Vec<u64>>());

        // AI-Router busy past its wait: asked again too.
        let router = FakeRouter::start().await;
        router.fail_times("model_busy", 1);
        let (outcome, _) = turn_on(&router).await;
        assert_eq!((outcome.end, router.seen().len()), (TurnEnd::Answered, 2));

        // Stopped while it waits to ask again: no more tries.
        let router = FakeRouter::start().await;
        router.fail_with("upstream_error");
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(router.rows(&[("row", false)], None, ai_contract::lease::LeaseClass::Interactive, 1)));
        let state = &chat.context;
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, mut rx) = mpsc::channel::<Value>(4096);
        let stop = tokio_util::sync::CancellationToken::new();
        let stopper = stop.clone();
        let watcher = tokio::spawn(async move {
            while let Some(event) = rx.recv().await {
                if event["type"] == "status" && event["stage"] == "step_retry" {
                    stopper.cancel();
                }
            }
        });
        let outcome = run_turn_stoppable(stop, run_turn(state, input(&models, &approval, Vec::new(), "こんにちは"), &tx)).await;
        drop(tx);
        watcher.await.unwrap();
        assert_eq!(outcome.end, TurnEnd::Stopped);
        assert_eq!(router.seen().len(), 1, "the wait is cut, and nothing is asked after it");
    }

    /// A model that cannot be asked fails the turn: the error is the answer,
    /// and nothing of it is closed (the caller says `done`).
    #[tokio::test]
    async fn a_model_that_cannot_be_asked_fails_the_turn() {
        let chat = state_on("http://127.0.0.1:9/v1");
        let state = &chat.context;
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, mut rx) = mpsc::channel(256);

        let outcome = run_turn(state, input(&models, &approval, Vec::new(), "こんにちは"), &tx).await;

        assert_eq!(outcome.end, TurnEnd::Failed);
        assert!(outcome.final_reply.starts_with("(エラー:"), "{}", outcome.final_reply);
        let events = events_of(&mut rx).await;
        assert!(events.iter().any(|event| event["type"] == "token" && event["content"] == outcome.final_reply.as_str()));
        assert!(events.iter().all(|event| event["type"] != "done"));
    }

    /// A message the user sent while the model answered keeps the turn going:
    /// the reply it had written joins the trace, the model reads the message
    /// and answers again, and the inbox is closed once the turn is over
    /// (chat-steer-and-stop-restore-2026-11-23.md).
    #[tokio::test]
    async fn a_message_sent_while_answering_is_read_before_the_turn_ends() {
        use axum::routing::post;
        let inbox = SteerInbox::new();
        let seen = Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
        let (sender, kept) = (inbox.clone(), seen.clone());
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move |axum::Json(body): axum::Json<Value>| {
                let (sender, kept) = (sender.clone(), kept.clone());
                async move {
                    let first = {
                        let mut kept = kept.lock().unwrap();
                        kept.push(body);
                        kept.len() == 1
                    };
                    // The user writes while the first reply streams.
                    if first {
                        sender.put("s1", "英語で").unwrap();
                    }
                    let content = if first { "途中の答え" } else { "In English" };
                    let body = format!("data: {}\n\ndata: [DONE]\n\n", json!({"choices": [{"delta": {"content": content}}]}));
                    axum::response::Response::builder().header("Content-Type", "text/event-stream").body(axum::body::Body::from(body)).unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let chat = state_on(&format!("http://{address}/v1"));
        let state = &chat.context;
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, mut rx) = mpsc::channel(256);
        let mut given = input(&models, &approval, Vec::new(), "答えて");
        given.steer = Some(inbox.clone());

        let outcome = run_turn(state, given, &tx).await;

        assert_eq!((outcome.end, outcome.final_reply.as_str()), (TurnEnd::Answered, "In English"));
        assert_eq!(roles(&outcome.transcript_append), ["user", "assistant", "user", "assistant"]);
        assert!(outcome.transcript_append[2]["content"].as_str().unwrap().ends_with("英語で"));
        let second = seen.lock().unwrap()[1]["messages"].to_string();
        assert!(second.contains("途中の答え") && second.contains("英語で"), "{second}");
        let events = events_of(&mut rx).await;
        let steer = events.iter().find(|event| event["type"] == "steer").expect("the screen is told");
        assert_eq!((steer["id"].as_str(), steer["content"].as_str(), steer["step"].as_u64()), (Some("s1"), Some("英語で"), Some(2)));
        assert!(events.iter().any(|event| event["type"] == "assistant_text" && event["content"] == "途中の答え"), "the first reply leaves the answer");
        let trace: Vec<&str> = outcome.ctx.tool_trace.iter().filter_map(|item| item["type"].as_str()).collect();
        assert_eq!(trace, ["assistant_text", "steer"], "the row keeps what the screen drew");
        assert_eq!(inbox.put("late", "遅い"), Err(SteerRefusal::Closed), "the turn is over: the next message is the next turn");
    }

    /// A message that waits when a step begins goes in after the results it
    /// follows, as a message of the user's.
    #[tokio::test]
    async fn a_message_waiting_goes_in_after_the_tools_results() {
        let (base, seen) = recording_model(vec![call_of("c1", "find_note", json!({})), json!({"content": "はい"})]).await;
        let chat = state_on(&base);
        let state = &chat.context;
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, _rx) = mpsc::channel(256);
        let inbox = SteerInbox::new();
        let mut given = input(&models, &approval, Vec::new(), "メモを探して");
        given.hosts = HostToolSet::new(vec![Arc::new(Notes)]).unwrap();
        given.steer = Some(inbox.clone());
        // Taken at the first step's start: it follows the user's message.
        inbox.put("s1", "急いで").unwrap();

        let outcome = run_turn(state, given, &tx).await;

        assert_eq!(roles(&outcome.transcript_append), ["user", "user", "assistant", "tool", "assistant"]);
        let first = seen.lock().unwrap()[0]["messages"].clone();
        assert!(first.as_array().unwrap().last().unwrap()["content"].as_str().unwrap().ends_with("急いで"));
    }

    fn entry(role: &'static str, text: &str) -> Prior {
        Prior { role, content: text.to_string() }
    }

    #[test]
    fn the_history_keeps_the_newest_turns_that_fit_and_starts_on_a_question() {
        let entries = vec![
            entry("user", &"あ".repeat(100)),      // 100 tokens
            entry("assistant", &"い".repeat(100)), // 100
            entry("user", &"う".repeat(100)),      // 100
            entry("assistant", &"え".repeat(100)), // 100
        ];
        // Room for three: the oldest question goes, and the answer to it
        // would open the history, so it goes too.
        let kept = fit_history(entries.clone(), Some(320));
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].role, "user");
        assert!(kept[0].content.starts_with('う'));
        // Unknown window: everything that was read.
        assert_eq!(fit_history(entries.clone(), None).len(), 4);
        // No room at all.
        assert!(fit_history(entries, Some(10)).is_empty());
    }

    #[test]
    fn messages_kept_whole_are_cut_at_a_question_and_never_inside_a_call() {
        let call = json!({"role": "assistant", "content": "", "tool_calls": [{"id": "c", "function": {"name": "f", "arguments": "{}"}}]});
        let result = json!({"role": "tool", "tool_call_id": "c", "content": "ok"});
        let earlier = vec![
            json!({"role": "user", "content": "あ".repeat(60)}),
            call.clone(),
            result.clone(),
            json!({"role": "assistant", "content": "い".repeat(60)}),
            json!({"role": "user", "content": "う".repeat(30)}),
            json!({"role": "assistant", "content": "え".repeat(30)}),
        ];
        // Room for the last two turns' messages and the tail of the first: the
        // result is left out, so the call before it is too.
        let kept = fit_messages(earlier.clone(), Some(300), 40, None);
        assert_eq!(kept.iter().filter_map(|message| message["role"].as_str()).collect::<Vec<_>>(), ["user", "assistant"]);
        assert_eq!(fit_messages(earlier.clone(), None, 0, None).len(), 6);
        assert!(fit_messages(earlier, Some(100), 40, None).is_empty());
    }

    #[test]
    fn the_budget_is_half_the_window_less_the_fixed_part() {
        assert_eq!(history_budget(Some(32_768), 7_541), Some(16_384 - 7_541));
        assert_eq!(history_budget(Some(8_192), 7_541), Some(0));
        assert_eq!(history_budget(None, 100), None);
        assert_eq!(history_budget(Some(0), 100), None);
        // Japanese is three bytes a character: about a token each.
        assert_eq!(estimate_tokens("こんにちは"), 5);
        assert_eq!(estimate_tokens("hello world!"), 4);
    }
}
