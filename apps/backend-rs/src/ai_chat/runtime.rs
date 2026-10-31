use super::*;
use crate::common::arbiter::gpu::InteractiveLease;

/// The folder the screen has open, and the line that tells the model of the
/// file selected: `"/"` and no line when none is, or the user cannot see it.
fn selected_folder(state: &ChatContext, uid: u32, request: &ChatRequest) -> (String, Option<String>) {
    let mut folder = "/".to_string();
    let mut note = None;
    let selected_uuid = request.selected_file_uuid.as_deref().map(str::trim).unwrap_or("");
    if selected_uuid.is_empty() {
        return (folder, note);
    }
    if let Ok(Some(inode)) = state.metadata.get_inode_by_uuid(selected_uuid) {
        if check_visible(state, &inode, uid) {
            if let Ok(path) = state.metadata.full_path(inode.id) {
                folder = if inode.kind == FileKind::Directory { normalize_virtual_path(&path) } else { virtual_parent_and_name(&path).0 };
                note = Some(format!("選択中のファイルpath: {path}"));
            }
        }
    }
    (folder, note)
}

/// One turn on `models` (resolved once by `chat_stream_inner`).
pub(super) async fn run_chat_request(
    state: ChatContext,
    uid: u32,
    request: ChatRequest,
    models: TurnModels,
    accept_language: Option<String>,
    tx: mpsc::Sender<Value>,
) {
    let language = language::Language::resolve(
        request.language.as_deref(),
        accept_language.as_deref(),
        state.settings.current().default_language,
    );
    let approval = ApprovalPolicy::from_request(&state, &request);
    let request_text = normalize_whitespace(&request.text);
    let attachment_context = prepare_attachment_context(
        &state,
        uid,
        &request,
        &models,
        &request_text,
        language,
        &Progress::Status { tx: tx.clone() },
    )
    .await;
    let attachment_ids = plan_attachment_ids(&request);
    let mut effective_prompt = request_message_content(&request, &attachment_context, &attachment_ids);
    // An answered card: the server's own sentence as `system`, the card and
    // its result as what a tool returned, ahead of the user message (SC-56,
    // SD-70). The user message holds only what the user sent.
    let followup = operation_followup(&state, uid, &request, &models, language);
    // A question's answers are what the user sent: they start the user
    // message, where the later turns find them (chat-ask-user-2026-10-29.md).
    if let Some(note) = followup.as_ref().and_then(|followup| followup.answer_note.as_deref()) {
        effective_prompt = format!("{note}\n\n{effective_prompt}");
    }
    // The folder the screen has open: what a tool that names no folder takes,
    // and a line the model is told.
    let (selected_parent_path, selected_note) = selected_folder(&state, uid, &request);
    // The user's message and the empty assistant row go in before the first
    // token: a turn whose reader walks away still ends up in the
    // conversation (ai-chat-session-storage-2026-09-23.md).
    let turn = begin_turn(
        &state,
        uid,
        &request,
        &effective_prompt,
        followup.as_ref().map(|followup| followup.system.as_str()),
        &attachment_ids,
        attachment_context.camera.as_deref(),
        &models.row().id,
        &tx,
    )
    .await;
    // The app's tools: the files' (the server's own, which this turn's
    // message and folder shape), and the caller's. They are kept by who runs
    // them from here on: the click on one of their cards is a request of its
    // own.
    let hosts = own_hosts(&state, uid, &models, turn.as_ref(), language, &selected_parent_path, &request.host_tools);
    state.chat.hosts.keep(uid, &hosts);
    // The core, with the rest named; the answered card's tool is loaded,
    // since the request carries its call (`ToolSet`).
    let mut tools = ToolSet::for_turn_with(&state, Some(&models), &hosts).await;
    if let Some(followup) = followup.as_ref() {
        tools.load_called(&followup.exchange[0]);
    }
    let tool_schema = tools.schema().to_vec();
    let tools_enabled = !tool_schema.is_empty();
    let mut messages = Vec::new();
    let custom_instructions = custom_instructions_for(&state, uid);
    let system_content = if tools_enabled {
        system_prompt(&tools, language, &approval, custom_instructions.as_deref())
    } else {
        direct_system_prompt(language, custom_instructions.as_deref())
    };
    let history: Vec<Value> = match turn.as_ref() {
        Some(turn) => {
            // What this turn sends no matter what: the history gets what the
            // window has left after it.
            let fixed_tokens = estimate_tokens(&system_content)
                + estimate_tokens(&serde_json::to_string(&tool_schema).unwrap_or_default())
                + estimate_tokens(&effective_prompt)
                + followup.as_ref().map_or(0, |followup| estimate_tokens(&followup.text));
            // The last step's window; the first turn has none, and no history.
            let window = state
                .ai_chat_store
                .get_session(&turn.session_id, uid)
                .ok()
                .flatten()
                .and_then(|session| session.last_context_length)
                .and_then(|length| u64::try_from(length).ok());
            load_history(&state, &turn.session_id, turn.user_seq, window, fixed_tokens)
        }
        None => Vec::new(),
    };
    let normalized_history_count = history.len();
    messages.push(json!({
        "role": "system",
        "content": system_content,
    }));
    messages.extend(history);
    if let Some(followup) = followup.as_ref() {
        followup.splice_into(&mut messages);
    }
    // The files the conversation held before this turn, by id: its own
    // message ahead of this turn's, and not kept in the history, so the
    // earlier messages are not rewritten (a thinking signature binds to
    // them). It is the same all through the turn.
    if let Some(note) = turn.as_ref().and_then(|turn| super::chat_files::recent_note(&state, uid, &turn.session_id, &attachment_ids)) {
        messages.push(json!({"role": "user", "content": note}));
    }
    if let Some(note) = &selected_note {
        messages.push(json!({"role": "user", "content": note}));
    }
    messages.push(json!({"role": "user", "content": effective_prompt}));
    let ctx = ChatSessionState {
        mode: if tools_enabled {
            "native_tools".to_string()
        } else {
            "direct_no_tool".to_string()
        },
        language,
        // An attachment, or an earlier turn that read something, is in the
        // window already (SC-51).
        confirm_reads: models.row().confirm_reads,
        // A turn that brings an attachment, or answers a card (its result is
        // in the prompt), has read; so has a conversation that did before.
        has_read: !request.attachments.is_empty()
            || followup.as_ref().is_some_and(|followup| followup.reads)
            || turn
                .as_ref()
                .is_some_and(|turn| conversation_has_read(&state, &turn.session_id)),
        answered_questions: followup.as_ref().map(|followup| followup.answered_questions.clone()).unwrap_or_default(),
        ..Default::default()
    };
    // Put on the conversation now, not only when the turn ends: a turn that
    // is cut off still left the attachment in the history (SD-65).
    if ctx.has_read {
        if let Some(turn) = turn.as_ref() {
            mark_conversation_read(&state, &turn.session_id);
        }
    }
    let max_agent_steps = agent_max_steps();
    log_chat_trace(
        &state.chat.trace,
        "chat_request",
        || json!({
            "mode": ctx.mode,
            "session_id": request.session_id.clone(),
            "normalized_history_count": normalized_history_count,
            "message_count": messages.len(),
            "tools_enabled": tools_enabled,
            "tools_count": tool_schema.len(),
            "tool_names": tools.names(),
            "permission_mode": approval.mode_label(),
            "auto_approve_kinds": approval.auto_kinds.iter().cloned().collect::<Vec<_>>(),
            "selected_file_uuid": request.selected_file_uuid.clone(),
            "text": request_text.clone(),
            "effective_prompt": effective_prompt.clone(),
            "initial_messages": messages.clone(),
        }),
    )
    .await;

    // The steps (`AgentLoop`, the same as a task's child's).
    let mut agent = AgentLoop::new(
        &state,
        uid,
        &models,
        &approval,
        turn.as_ref(),
        &selected_parent_path,
        tools,
        &tx,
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
        match agent.step(step).await {
            StepEnd::Next => step += 1,
            // Already on screen: its `draft_token`s are the answer.
            StepEnd::Answer(answer) => {
                final_reply = answer;
                break;
            }
            StepEnd::Stopped(written) => {
                if let Some(written) = written {
                    final_reply = written;
                }
                stopped = true;
                break;
            }
            StepEnd::Failed(error) => {
                // What streamed before the failure is not kept: the row
                // holds the error alone.
                take_back_draft(&tx, &mut agent.ctx, step, "", None).await;
                let message = format!("(エラー: {})", shown_error(&error));
                let _ = tx.send(json_event("token", [("content", Value::String(message.clone()))])).await;
                let _ = tx.send(json!({"type":"done"})).await;
                if let Some(turn) = turn.as_ref() {
                    finish_turn(&state, turn, &agent.ctx, &message, &agent.thinking, MessageStatus::Error);
                }
                return;
            }
            StepEnd::Pending { mut result, mut pending } => {
                let ctx = &mut agent.ctx;
                // The row this turn runs on: a card of outside data goes
                // back to it only (SE-33).
                stamp_card_row(&mut pending, &models.row().id);
                // 承認時はサーバー側に登録した内容だけを実行する
                register_pending_operation(&state, &pending, uid, turn.as_ref().map(|turn| turn.session_id.as_str()));
                // What the screen and the trace hold of a request's card has
                // its secret headers hidden; the server runs the whole one.
                let pending = pending_for_screen(&pending);
                ctx.pending_operations.push(pending.clone());
                result.pending_operation = Some(pending);
                let event = result.clone().into_event();
                ctx.tool_trace.push(event.clone());
                let _ = tx.send(event).await;
                ctx.final_answer = final_reply.clone();
                name_first_turn(&state, uid, turn.as_ref(), models.client(), &request.text, &final_reply, &tx).await;
                send_metadata_and_done(&tx, &agent.ctx).await;
                // The turn is over even though the answer is not: the
                // conversation holds the card the user has to click, and
                // the continuation appends to this row.
                if let Some(turn) = turn.as_ref() {
                    finish_turn(&state, turn, &agent.ctx, &final_reply, &agent.thinking, MessageStatus::Complete);
                }
                return;
            }
        }
    }
    let final_thinking = std::mem::take(&mut agent.thinking);
    let mut ctx = std::mem::take(&mut agent.ctx);
    drop(agent);

    if !stopped && max_agent_steps > 0 && step > max_agent_steps && final_reply.trim().is_empty() {
        final_reply = "最大ステップ数に到達しました。現在の Tool 実行結果から判断できる範囲で処理を停止しました。".to_string();
        let _ = tx
            .send(json_event(
                "token",
                [("content", Value::String(final_reply.clone()))],
            ))
            .await;
    }

    ctx.final_answer = final_reply.clone();
    name_first_turn(
        &state,
        uid,
        turn.as_ref(),
        models.client(),
        &request.text,
        &final_reply,
        &tx,
    )
    .await;
    send_metadata_and_done(&tx, &ctx).await;
    if let Some(turn) = turn.as_ref() {
        // A closed channel means the reader is gone. The loop was let run to
        // the end anyway, so the answer is here when they come back — it is
        // just marked as the interrupted turn it was.
        // Nobody reading any more — neither the first reader nor anyone who
        // came back to follow the turn.
        let reader_left = turn_has_reader(&state.chat.live_turns, &turn.session_id)
            .map(|has_reader| !has_reader)
            .unwrap_or_else(|| tx.is_closed());
        let status = if stopped || reader_left {
            MessageStatus::Stopped
        } else {
            MessageStatus::Complete
        };
        finish_turn(&state, turn, &ctx, &final_reply, &final_thinking, status);
    }
}

/// What a tool that was running when the user stopped the turn reports.
pub(super) const STOPPED_TOOL_ERROR: &str = "stopped by the user";

/// Step `step`'s `draft_token`s were not the answer after all: the client
/// takes them back out of the answer and files the text in the trace, where
/// a reload finds it too (ai-chat-answer-streaming-2026-09-28.md).
/// `discarded` names the reprompt that threw a finished-looking reply away.
/// Blank text only takes the draft back.
pub(super) async fn take_back_draft(
    tx: &mpsc::Sender<Value>,
    ctx: &mut ChatSessionState,
    step: usize,
    content: &str,
    discarded: Option<&str>,
) {
    let mut fields = vec![
        ("content".to_string(), Value::String(content.to_string())),
        ("step".to_string(), Value::Number(step.into())),
    ];
    if let Some(reason) = discarded {
        fields.push(("discarded".to_string(), Value::String(reason.to_string())));
    }
    let event = json_event("assistant_text", fields);
    if !content.trim().is_empty() {
        ctx.tool_trace.push(event.clone());
    }
    let _ = tx.send(event).await;
}

/// The turn's closing event: what the answer cites and shows, and how full
/// the context is. The model's raw outputs and the whole trace went out
/// here for a "details" panel, which is gone
/// (chat-media-output-and-noise-2026-10-28.md).
pub(super) async fn send_metadata_and_done(tx: &mpsc::Sender<Value>, ctx: &ChatSessionState) {
    let metadata = json!({
        "type": "metadata",
        "phase": "final",
        "sources": ctx.sources,
        "presented_files": ctx.presented_files,
        "context_usage": ctx.context_usage.map(ContextUsage::to_json),
    });
    let _ = tx.send(metadata).await;
    let _ = tx.send(json!({"type":"done"})).await;
}

/// Whether a result's sources are sources of the answer (`ToolSpec::sources`).
pub(super) fn should_merge_sources(tool_name: &str) -> bool {
    spec_of(tool_name).is_some_and(|spec| spec.sources != Sources::Dropped)
}

/// Whether a result's sources go out with its event.
fn should_send_sources(tool_name: &str) -> bool {
    spec_of(tool_name).is_some_and(|spec| spec.sources == Sources::Kept)
}

pub(super) fn event_result_for_user(tool_name: &str, mut result: ToolResult) -> ToolResult {
    let status_text = if result.error.is_some() {
        "Tool execution failed."
    } else {
        "Tool execution completed. The result was returned to the AI."
    };
    let default_summary = if is_web_search(tool_name) {
        trim_text(&web_search_result_for_user(&result.content), 700)
    } else {
        trim_text(&result.content, 900)
    };
    if result.summary.is_none() && !default_summary.is_empty() {
        result.summary = Some(default_summary);
    }
    if is_outside_tool_event(tool_name) {
        let summary = if is_web_search(tool_name) {
            trim_text(&web_search_result_for_user(&result.content), 700)
        } else {
            trim_text(&result.content, 700)
        };
        if result.summary.is_none() && !summary.is_empty() {
            result.summary = Some(summary.clone());
        }
        result.content = result
            .summary
            .clone()
            .unwrap_or_else(|| status_text.to_string());
        if result.auto_approved.is_none() {
            result.operation_result = None;
        }
        result.raw = None;
    } else if tool_name != "present_files"
        // run_code's content is what the panel shows -- the stdout and the
        // traceback. Folding it into a 900-character summary would leave the
        // user with "正常終了" and nothing to read.
        && tool_name != "run_code"
        && !tool_name.starts_with("ffmpeg_")
        && !tool_name.starts_with("yt_dlp_download")
    {
        let summary = trim_text(&result.content, 900);
        if result.summary.is_none() && !summary.is_empty() {
            result.summary = Some(summary);
        }
        result.content = result
            .summary
            .clone()
            .unwrap_or_else(|| status_text.to_string());
        result.images.clear();
        if result.auto_approved.is_none() {
            result.operation_result = None;
        }
        result.raw = None;
    }
    if !should_send_sources(tool_name) {
        result.sources.clear();
        result.source_count = None;
    }
    result
}

/// A tool whose result comes from outside (the web search, an MCP
/// server): the user is shown its summary.
fn is_outside_tool_event(tool_name: &str) -> bool {
    is_web_search(tool_name) || tool_name.starts_with("mcp__")
}

/// The line next to a running call: the tool's own (`Detail::Own`), or the
/// arguments its row shows; anything else as compact JSON.
pub(super) fn tool_call_detail(tool_name: &str, arguments: &Value) -> String {
    match spec_of(tool_name).map(|spec| spec.detail) {
        Some(Detail::Own(detail)) => return detail(arguments),
        Some(Detail::Args(keys)) => {
            if let Some(detail) = shown_arguments(keys, arguments) {
                return detail;
            }
        }
        None => {}
    }
    let compact = ai_visible_arguments(arguments);
    trim_text(
        &serde_json::to_string(&compact).unwrap_or_else(|_| "{}".to_string()),
        500,
    )
}

/// The one line worth showing next to `run_code` while it runs.
///
/// The generic path would paste the first 200 characters of a multi-line
/// script into a single-line slot. The panel shows the whole source in its
/// own block once the result lands, so all this needs to say is what the
/// script starts with and which files went in.
pub(super) fn run_code_call_detail(arguments: &Value) -> String {
    let mut parts = Vec::new();
    if let Some(code) = field_str_any(arguments, &["code", "source", "script", "python"]) {
        if let Some(line) = code
            .lines()
            .map(str::trim)
            .find(|line| !line.is_empty() && !line.starts_with('#'))
        {
            parts.push(trim_text(line, 120));
        }
    }
    let inputs = run_code_input_paths(arguments);
    if !inputs.is_empty() {
        parts.push(format!("input: {}", trim_text(&inputs.join(", "), 160)));
    }
    if as_bool(arguments.get("save_outputs")).unwrap_or(false) {
        parts.push("save_outputs".to_string());
    }
    parts.join(" / ")
}

fn shown_arguments(keys: &[&str], arguments: &Value) -> Option<String> {
    let parts = keys
        .iter()
        .filter_map(|key| {
            arguments.get(*key).and_then(|value| {
                if value.is_null() {
                    None
                } else {
                    Some(format!("{key}: {}", display_argument_value(value, 180)))
                }
            })
        })
        .collect::<Vec<_>>();
    if parts.is_empty() {
        None
    } else {
        Some(trim_text(&parts.join(" / "), 500))
    }
}

fn display_argument_value(value: &Value, limit: usize) -> String {
    match value {
        Value::String(text) => trim_text(text, limit),
        Value::Array(items) => {
            let values = items
                .iter()
                .take(5)
                .map(|item| display_argument_value(item, 80))
                .collect::<Vec<_>>();
            let suffix = if items.len() > 5 { ", ..." } else { "" };
            format!("[{}{}]", values.join(", "), suffix)
        }
        Value::Object(_) => trim_text(
            &serde_json::to_string(&ai_visible_argument_value(value))
                .unwrap_or_else(|_| "{}".to_string()),
            limit,
        ),
        other => trim_text(&other.to_string(), limit),
    }
}

fn ai_visible_arguments(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = Map::new();
            for (key, item) in map.iter() {
                let key_lower = key.to_ascii_lowercase();
                if key_lower.contains("token")
                    || key_lower.contains("secret")
                    || key_lower.contains("password")
                    || key_lower.contains("authorization")
                    || key_lower.contains("cookie")
                    || key_lower.contains("api_key")
                {
                    continue;
                }
                out.insert(key.clone(), ai_visible_argument_value(item));
            }
            Value::Object(out)
        }
        other => ai_visible_argument_value(other),
    }
}

fn ai_visible_argument_value(value: &Value) -> Value {
    match value {
        Value::String(text) => Value::String(trim_text(text, 240)),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .take(10)
                .map(ai_visible_argument_value)
                .collect(),
        ),
        Value::Object(map) => {
            let mut out = Map::new();
            for (key, item) in map.iter().take(20) {
                out.insert(key.clone(), ai_visible_argument_value(item));
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn web_search_result_for_user(content: &str) -> String {
    let mut lines = Vec::new();
    let mut skipping_header = true;
    for line in content.lines() {
        let trimmed = line.trim();
        if skipping_header
            && (trimmed.is_empty()
                || trimmed.starts_with("Query:")
                || trimmed.starts_with("Search URL:")
                || trimmed.starts_with("Categories:")
                || trimmed.starts_with("Language:")
                || trimmed.starts_with("Time range:")
                || trimmed.starts_with("Safesearch:"))
        {
            continue;
        }
        skipping_header = false;
        lines.push(line);
    }
    let result = lines.join("\n").trim().to_string();
    if result.is_empty() {
        content.trim().to_string()
    } else {
        result
    }
}

fn agent_max_steps() -> usize {
    crate::common::env::env_optional_string("AI_AGENT_MAX_STEPS")
        .and_then(|value| value.parse::<isize>().ok())
        .map(|value| value.max(0) as usize)
        .unwrap_or(DEFAULT_AGENT_MAX_STEPS)
}

pub(super) fn retryable_tool_error_reprompt(ctx: &ChatSessionState) -> Value {
    let last_failed = ctx
        .failed_calls
        .last()
        .cloned()
        .unwrap_or_else(|| json!({}));
    json!({
        "role": "user",
        "content": format!(
            "前回の Tool 実行結果には retryable な error が含まれています。\n\
             Tool 結果の error / hint / recommended_retry / workflow_state を読み、別 Tool または別引数で解決できる場合は次の Tool Call を返してください。\n\
             同じ Tool を同じ引数で繰り返してはいけません。\n\
             まだユーザー依頼が完了していないのに、用件を聞き返すだけの最終回答で終了してはいけません。\n\
             どうしても続行不能な場合だけ、その理由と必要な追加情報を最終回答してください。\n\
             {}\n\
             failed_call:\n{}",
            ctx.language.reply_instruction(),
            serde_json::to_string_pretty(&last_failed).unwrap_or_else(|_| "{}".to_string())
        )
    })
}

/// The nudges are instructions to the model, written once in Japanese like
/// the rest of the prompt; only the language of the answer they ask for
/// follows the turn. This one used to ask for the final answer "in
/// Japanese" whatever the user's language (AR-35).
pub(super) fn generic_tool_result_reprompt(language: language::Language) -> Value {
    json!({
        "role": "user",
        "content": format!(
            "直前の Tool 実行結果は既に会話に含まれています。元のユーザー依頼と Tool 結果を読み、必要なら次の Tool Call を返してください。完了できる場合は、用件を聞き返すのではなく、Tool 結果に基づいて最終回答してください。{}",
            language.reply_instruction()
        ),
    })
}

pub(super) fn is_generic_help_reply(content: &str) -> bool {
    let text = normalize_whitespace(content).to_ascii_lowercase();
    if text.is_empty() {
        return false;
    }
    text.contains("どのようなお手伝い")
        || text.contains("何か知りたいこと")
        || text.contains("お気軽にお申し付け")
        || text.contains("ご要望をお聞かせ")
        || text.contains("how can i help")
        || text.contains("what would you like")
}

/// Resource group of the model row the chat turn runs on; batch workers on
/// this group yield to interactive turns. A hosted API sits in its own
/// group, so the claim pauses nothing.
pub(super) fn chat_gpu_group(state: &ChatContext, model_id: Option<&str>) -> String {
    chat_group(state, model_id)
}

/// When each user last raised the typing standby. In the chat's state.
#[derive(Default)]
pub(super) struct GpuPriority {
    typing: std::sync::Mutex<HashMap<u32, Instant>>,
}

impl GpuPriority {
    /// Whether `uid` may raise the typing standby at `now`; records it when so.
    fn typing_allowed(&self, uid: u32, now: Instant) -> bool {
        let Ok(mut last) = self.typing.lock() else {
            return true;
        };
        if last
            .get(&uid)
            .is_some_and(|at| now.saturating_duration_since(*at) < CHAT_TYPING_MIN_INTERVAL)
        {
            return false;
        }
        last.insert(uid, now);
        true
    }
}

fn chat_typing_standby_seconds() -> u64 {
    crate::common::env::env_u64("AI_CHAT_TYPING_STANDBY_SECONDS", 15)
}

/// The fastest one user may raise the typing standby
/// (security-review-fixes-2026-10-06.md SR-68). The page pings at most every 4
/// seconds while the user types.
const CHAT_TYPING_MIN_INTERVAL: Duration = Duration::from_secs(3);

/// A typing ping from the chat's composer: the GPU group the chat would use
/// is held for it a while, so the batch workers yield before the turn comes.
/// `false` when the user pings more often than the limit allows.
pub(crate) fn note_typing(state: &ChatContext, uid: u32, model_id: Option<&str>) -> bool {
    let gpu = &crate::common::arbiter::arbiter().gpu;
    if !gpu.policy().enabled() {
        return true;
    }
    // One user, one ping every few seconds; the group's run of chat claims
    // has a length after which it takes a break, the arbiter's
    // (security-review-fixes-2026-10-06.md SR-68).
    if !state.chat.gpu_priority.typing_allowed(uid, Instant::now()) {
        return false;
    }
    let group = chat_gpu_group(state, model_id);
    gpu.claim_interactive(&group, &format!("ai-chat-typing-{uid}"), Duration::from_secs(chat_typing_standby_seconds()));
    true
}

fn send_status_stage(tx: &mpsc::Sender<Value>, stage: &str) {
    let _ = tx.try_send(json!({"type": "status", "stage": stage}));
}

/// Emit `model_downloading` (with the pulled blob's bytes) while a pull of
/// the chat model is registered, `model_loading` while its server loads it,
/// and `inference` once it is resident (`LlmClient::residency`). Each stage
/// change is one event; a download re-sends whenever its byte count moves
/// (the 500 ms poll is the throttle). The loop is bounded while loading, but
/// a download keeps it alive for as long as the pull runs, since that is what
/// the user waits on (ollama-pull-progress-in-chat-2026-09-20.md). The
/// frontend ignores status events once real tokens arrive, so this poller
/// runs beside the chat request.
fn spawn_model_status_poller(
    state: ChatContext,
    tx: mpsc::Sender<Value>,
    client: crate::common::llm::LlmClient,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let row = client.row();
        let mut last_sent: Option<Value> = None;
        let mut polls_without_download = 0usize;
        while polls_without_download < 240 {
            if client.residency().await == crate::common::llm::Residency::Loaded {
                send_status_stage(&tx, "inference");
                return;
            }
            let event = match crate::common::ollama::active_pull(&state.llm_models.puller().progress, &row.url, &row.model) {
                Some(progress) => download_status_event(&progress),
                None => {
                    polls_without_download += 1;
                    json!({"type": "status", "stage": "model_loading"})
                }
            };
            if last_sent.as_ref() != Some(&event) {
                let _ = tx.try_send(event.clone());
                last_sent = Some(event);
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
}

/// `{"type":"status","stage":"model_downloading","completed":N,"total":M}`;
/// the byte fields are absent until Ollama has resolved the manifest.
fn download_status_event(progress: &crate::common::ollama::PullProgress) -> Value {
    let mut event = json!({"type": "status", "stage": "model_downloading"});
    if let Some(total) = progress.total {
        event["total"] = Value::from(total);
    }
    if let Some(completed) = progress.completed {
        event["completed"] = Value::from(completed);
    }
    event
}

pub(super) async fn chat_stream_inner(
    state: ChatContext,
    uid: u32,
    request: ChatRequest,
    accept_language: Option<String>,
    tx: mpsc::Sender<Value>,
) {
    // The rows of the turn, once: every step, tool and card of it asks these
    // (architecture-review-turn-context-2026-10-18.md).
    // The row's use is held until the turn ends: the uses that pick among
    // rows count it (`common::row_choice`).
    // On a bundle the turn goes on with the row that answered the one
    // before, while that row can take it (`llm_bundles::choose_member`).
    let previous_row = request
        .session_id
        .as_deref()
        .and_then(|session_id| state.ai_chat_store.last_answering_row(session_id).ok().flatten());
    let (models, _row_use) = match TurnModels::resolve_for_turn(&state, request.model_id.as_deref(), previous_row.as_deref()) {
        Ok((models, used)) => (models.with_thinking(request.thinking).with_thinking_level(request.thinking_level), used),
        Err(error) => {
            let _ = tx
                .send(json_event(
                    "token",
                    [("content", Value::String(format!("(エラー: {})", shown_error(&error))))],
                ))
                .await;
            let _ = tx.send(json!({"type":"done"})).await;
            return;
        }
    };
    // The turn's claim on its group (`common::arbiter::gpu`): batches pause
    // at their next item; "queue_wait" until they let go of the device
    // (bounded). Let go when the turn ends, a panic included.
    let lease = InteractiveLease::for_turn(&models.row().group, "ai-chat");
    lease.wait_for_batches(Duration::from_secs(60), || send_status_stage(&tx, "queue_wait")).await;
    let status_poller = spawn_model_status_poller(state.clone(), tx.clone(), models.client().clone());
    run_chat_request(state, uid, request, models, accept_language, tx).await;
    status_poller.abort();
    drop(lease);
}

/// What a turn was started under, and so what has to go on holding for it to
/// go on: a session, or no sign-in at all while authentication was off.
#[derive(Clone)]
pub(crate) enum TurnBinding {
    Session(crate::services::sessions::SessionBinding),
    NoAuth(crate::common::no_auth::NoAuthBinding),
}

/// What holds a turn to the session it was started from: a task that stops it
/// as soon as the session ends (a logout announces itself, an expiry is seen
/// at the next look), and the look the loop takes itself before every step and
/// tool. A turn started with no sign-in (the no-auth mode) is held the same
/// way to authentication staying off: it runs as the operator, which stops
/// being what a request with no credentials is once authentication is on
/// (security-review-fixes-2026-10-12.md SE-30).
pub(super) fn bind_turn_to_session(
    state: &ChatContext,
    stop: &tokio_util::sync::CancellationToken,
    binding: Option<TurnBinding>,
) -> (Option<tokio::task::JoinHandle<()>>, Option<SessionAlive>) {
    match binding {
        None => (None, None),
        Some(TurnBinding::Session(binding)) => {
            let watcher = {
                let (app, stop, binding) = (Arc::new(state.app.clone()), stop.clone(), binding.clone());
                tokio::spawn(async move {
                    crate::services::sessions::session_ended(app, binding).await;
                    stop.cancel();
                })
            };
            let state = state.clone();
            let alive: SessionAlive = Arc::new(move || binding.still_holds(&state));
            (Some(watcher), Some(alive))
        }
        Some(TurnBinding::NoAuth(binding)) => {
            let auth = state.admins.auth().clone();
            let watcher = {
                let (stop, news, auth) = (stop.clone(), state.session_news.clone(), auth.clone());
                tokio::spawn(async move {
                    crate::services::sessions::no_auth_ended(news, auth, binding).await;
                    stop.cancel();
                })
            };
            let alive: SessionAlive = Arc::new(move || auth.holds(&binding));
            (Some(watcher), Some(alive))
        }
    }
}

pub(super) async fn with_sse_stream(
    state: ChatContext,
    uid: u32,
    request: ChatRequest,
    accept_language: Option<String>,
    turn_guard: SessionTurnGuard,
    binding: Option<TurnBinding>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let (tx, rx) = mpsc::channel::<Value>(128);
    // A turn written into a conversation is relayed, so a reader who leaves
    // and comes back can join it where it is (live_turns.rs).
    let loop_tx = match request
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        Some(session_id) => relay_turn(&state.chat.live_turns, session_id, tx),
        None => tx,
    };
    tokio::spawn(async move {
        // The turn goes on after its reader has gone, but not after the session
        // it was started from: a logout, a forced logout and a user who left
        // the directory all end it. Before each step and tool the loop looks at
        // the session itself (`session_alive`); this wakes it at once, and
        // stops a tool that is already running (SD-42).
        let stop = turn_guard.stop_token();
        let (watcher, session_alive) = bind_turn_to_session(&state, &stop, binding);
        run_turn_bound(
            stop,
            session_alive,
            chat_stream_inner(state, uid, request, accept_language, loop_tx),
        )
        .await;
        if let Some(watcher) = watcher {
            watcher.abort();
        }
        drop(turn_guard);
    });
    let stream = ReceiverStream::new(rx).map(|value| Ok::<Event, Infallible>(sse_event(value)));
    Sse::new(stream)
}

/// Why a chat turn was not started.
#[derive(Debug)]
pub(crate) enum TurnRefusal {
    /// The conversation is not the caller's (or does not exist).
    SessionNotFound,
    /// The conversation is already answering (PA-194), or the chat or the
    /// user is running as many turns as the settings allow.
    Busy(TurnBusy),
    /// What the request carries is past what a request or the user may.
    Attachments(AttachmentRefusal),
    Store(String),
}

impl TurnBinding {
    /// What the request's middleware found: a session, or no sign-in while
    /// authentication is off (never both).
    pub(crate) fn of(
        session: Option<crate::services::sessions::SessionBinding>,
        no_auth: Option<crate::common::no_auth::NoAuthBinding>,
    ) -> Option<Self> {
        match (session, no_auth) {
            (Some(session), _) => Some(Self::Session(session)),
            (None, Some(no_auth)) => Some(Self::NoAuth(no_auth)),
            (None, None) => None,
        }
    }
}

/// Start a turn in a conversation of `uid`'s, streamed as SSE.
pub(crate) async fn start_turn(
    state: ChatContext,
    uid: u32,
    request: ChatRequest,
    accept_language: Option<String>,
    binding: Option<TurnBinding>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, TurnRefusal> {
    // The conversation has to be the caller's before anything is keyed by its
    // id. The one-turn lock and the relay used to come first, so whoever knew
    // the id could hold someone's conversation at 409 and stream their own
    // turn into what its owner follows (security-review-fixes-2026-10-06.md SR-64).
    if let Some(session_id) = request
        .session_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        match state.ai_chat_store.get_session(session_id, uid) {
            Ok(Some(_)) => {}
            Ok(None) => return Err(TurnRefusal::SessionNotFound),
            Err(error) => return Err(TurnRefusal::Store(error.to_string())),
        }
    }
    // Held to what a request and a user may carry before a turn is made of it.
    check_request_attachments(&state, uid, &request).await.map_err(TurnRefusal::Attachments)?;
    let limits = TurnLimits::of(&state.settings.current());
    let turn_guard = SessionTurnGuard::acquire_within(&state.chat.active_turns, request.session_id.as_deref(), uid, limits)
        .map_err(TurnRefusal::Busy)?;
    Ok(with_sse_stream(state, uid, request, accept_language, turn_guard, binding).await)
}

/// Why an approved operation was not run.
#[derive(Debug)]
pub(crate) enum OperationRefusal {
    /// The turn registry could not hold it.
    Unavailable,
    /// It is not one of `uid`'s waiting for approval (or was already taken).
    NotPending(String),
    /// It ran and failed; it is put back for another approval.
    Failed(String),
}

/// Run an operation `uid` approved, from its stored form (the client's copy
/// only names it), as a chat turn held to the session.
pub(crate) async fn run_operation(
    state: ChatContext,
    uid: u32,
    payload: ExecuteOperationRequest,
    binding: Option<TurnBinding>,
) -> Result<Value, OperationRefusal> {
    // An approved delegation runs the children's loops from this request, so
    // it is held to the session as a chat turn is: listed under the user
    // (a forced logout and a user who left reach it) and ended by the
    // session's end. It was a turn outside both, and went on as the user
    // after the logout (security-review-fixes-2026-10-12.md SE-31).
    // クライアントが送ってきた operation は operation_id の参照としてのみ使い、
    // 実行内容はサーバー側に登録済みのものを使う(改変防止)。
    let operation_id = field_str(&payload.operation, "operation_id")
        .unwrap_or("")
        .to_string();
    // Listed under the card too, so its run has a stop of its own
    // (`stop_operation`); the same card is not run twice at once.
    let turn_guard = if operation_id.trim().is_empty() {
        SessionTurnGuard::acquire(&state.chat.active_turns, None, uid).ok_or(OperationRefusal::Unavailable)?
    } else {
        SessionTurnGuard::acquire_operation(&state.chat.active_turns, &operation_id, uid)
            .ok_or_else(|| OperationRefusal::NotPending("the operation is already running".to_string()))?
    };
    let stored = match take_pending_operation(&state, &operation_id, uid) {
        Ok(stored) => stored,
        Err(error) => return Err(OperationRefusal::NotPending(error)),
    };
    // On its own task: a reload or a closed tab drops this request, and with
    // it the operation (a yt-dlp download runs for minutes) was cut off half
    // way and never put back — it had already been taken out (PA-252).
    let task_state = state.clone();
    let outcome = tokio::spawn(async move {
        let stop = turn_guard.stop_token();
        let (watcher, session_alive) = bind_turn_to_session(&task_state, &stop, binding);
        // The card's own message, where an MCP result's pictures and sounds go.
        let file_to = stored.session_id.as_deref().and_then(|session_id| {
            let message_id = task_state.ai_chat_store.message_holding_card(session_id, &operation_id).ok().flatten()?;
            Some(FileTo { session_id: session_id.to_string(), message_id })
        });
        let result = run_turn_bound(stop, session_alive, execute_pending_operation_in(&task_state, uid, &stored.operation, file_to.as_ref())).await;
        if let Some(watcher) = watcher {
            watcher.abort();
        }
        drop(turn_guard);
        // Kept for the follow-up turn, which tells the model from this, not
        // from what the client sends (SC-56).
        let run = match &result {
            Ok(outcome) => OperationRun::Executed {
                operation: stored.operation.clone(),
                context: outcome
                    .get("context")
                    .and_then(Value::as_str)
                    .filter(|text| !text.trim().is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| {
                        serde_json::to_string(&outcome_for_model(outcome)).unwrap_or_else(|_| "{}".to_string())
                    }),
            },
            Err(error) => OperationRun::Failed { operation: stored.operation.clone(), error: shown_error(&error.message) },
        };
        task_state.chat.operation_runs.record(uid, &operation_id, run);
        // The card in the conversation's record, for a reload or another
        // tab: it waited there for a click that had already been made.
        let error_text = result.as_ref().err().map(|error| shown_error(&error.message));
        let outcome = match (&result, error_text.as_deref()) {
            (Ok(outcome), _) => CardOutcome::Executed(outcome),
            (Err(_), error) => CardOutcome::Failed(error.unwrap_or_default()),
        };
        record_card_outcome(&task_state, stored.session_id.as_deref(), &operation_id, outcome);
        if result.is_err() {
            // 実行失敗時は登録を戻し、ユーザーが原因解消後に再承認できるようにする
            restore_pending_operation(&task_state, stored, uid);
        }
        result
    })
    .await
    .unwrap_or_else(|error| Err(format!("the operation stopped: {error}").into()));
    outcome.map_err(|error| OperationRefusal::Failed(shown_error(&error.message)))
}

#[cfg(test)]
mod reply_language_tests {
    use super::*;

    /// AR-35: in an English turn, no nudge asks for the answer in Japanese,
    /// and each one carries the English reply instruction; so does the image
    /// description the vision model is asked for.
    #[test]
    fn an_english_turn_is_not_nudged_into_japanese() {
        let en = language::Language::En;
        let ctx = ChatSessionState {
            language: en,
            ..Default::default()
        };
        let mut ledger = FileOperationLedger::default();
        ledger.record("write_file", &json!({"target": "/a.txt"}), Some("denied"));
        let nudges = [
            generic_tool_result_reprompt(en).to_string(),
            retryable_tool_error_reprompt(&ctx).to_string(),
            unfinished_work_reprompt(&ledger, &[], en).unwrap().to_string(),
        ];
        for nudge in &nudges {
            assert!(!nudge.contains("日本語で"), "{nudge}");
            assert!(nudge.contains("Reply in natural English"), "{nudge}");
        }
        let prompt = en.image_description_prompt("what is this?");
        assert!(!prompt.contains("日本語"), "{prompt}");
        assert!(prompt.contains("in English"), "{prompt}");
    }
}

#[cfg(test)]
mod priority_guard_tests {
    use super::*;

    /// PA-251: a turn that panics still lets go of the GPU priority it held.
    #[tokio::test]
    async fn a_panicking_turn_releases_the_gpu_priority() {
        let _env = crate::common::arbiter::gpu::POLICY_ENV_TEST.lock().await;
        crate::common::env::set_for_test("AI_CHAT_GPU_PRIORITY_LINGER_SECONDS", Some("0"));
        // A group of its own: the arbiter is the process's, and other tests
        // claim the default one.
        let group = "gpu-priority-guard-test".to_string();
        let guard = InteractiveLease::for_turn(&group, "ai-chat");
        assert!(guard.claimed(), "priority is on by default");
        let gpu = &crate::common::arbiter::arbiter().gpu;
        assert!(gpu.wait_claims_over(&group, Duration::ZERO).await);
        let turn = tokio::spawn(async move {
            let _guard = guard;
            panic!("the turn failed");
        });
        assert!(turn.await.is_err());
        assert!(!gpu.wait_claims_over(&group, Duration::ZERO).await);
        crate::common::env::set_for_test("AI_CHAT_GPU_PRIORITY_LINGER_SECONDS", None);
    }
}

#[cfg(test)]
mod stop_tests {
    use super::*;

    /// PA-194: a turn the user stops keeps, as its answer, what had streamed
    /// to the screen, is stored as stopped, and lets the conversation take
    /// the next turn at once.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_stopped_turn_keeps_what_was_shown() {
        let state = crate::api::test_support::test_chat();
        let base = super::super::provider::test_server::slow_stream_server().await;
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "slow"}])
                .to_string(),
        ));
        state.settings.save(&config).unwrap();
        let session = state.ai_chat_store.create_session(1000, None, None).unwrap();
        let request = ChatRequest {
            text: "hello".to_string(),
            session_id: Some(session.id.clone()),
            ..Default::default()
        };

        let guard = SessionTurnGuard::acquire(&state.chat.active_turns, Some(&session.id), 1000).unwrap();
        let stop = guard.stop_token();
        let (tx, mut rx) = mpsc::channel::<Value>(256);
        let turn = tokio::spawn(run_turn_stoppable(
            stop,
            run_chat_request(state.clone(), 1000, request, TurnModels::resolve(&state, None).unwrap(), None, tx),
        ));
        let mut drafts = 0;
        while let Some(event) = tokio::time::timeout(std::time::Duration::from_secs(10), rx.recv())
            .await
            .expect("the model streamed")
        {
            if event.get("type").and_then(Value::as_str) == Some("draft_token") {
                drafts += 1;
                if drafts == 3 {
                    assert!(state.chat.stop_turn(&session.id, 1000));
                }
            }
        }
        tokio::time::timeout(std::time::Duration::from_secs(5), turn)
            .await
            .expect("the turn ended soon after the stop")
            .unwrap();
        drop(guard);

        let messages = state.ai_chat_store.list_messages(&session.id).unwrap();
        let answer = messages
            .iter()
            .rev()
            .find(|message| message.role == crate::stores::ai_chat_store::MessageRole::Assistant)
            .expect("the answer row");
        assert!(answer.content.starts_with("t0t1t2"), "{:?}", answer.content);
        assert!(!answer.content.contains("t9"), "not the rest of the answer: {:?}", answer.content);
        assert_eq!(answer.status, MessageStatus::Stopped);
        assert!(SessionTurnGuard::acquire(&state.chat.active_turns, Some(&session.id), 1000).is_some(), "free for the next turn");
    }
}

#[cfg(test)]
mod session_end_tests {
    use super::*;

    /// SD-42: logging a user out everywhere stops the turns that run as them,
    /// the one of a conversation and one with none.
    #[test]
    fn logging_a_user_out_everywhere_stops_their_turns() {
        let api = crate::api::test_support::test_state();
        let state = api.chat_context();
        let uid = 987_010;
        let in_conversation = SessionTurnGuard::acquire(&state.chat.active_turns, Some("session-of-987010"), uid).unwrap();
        let without = SessionTurnGuard::acquire(&state.chat.active_turns, None, uid).unwrap();
        let other = SessionTurnGuard::acquire(&state.chat.active_turns, Some("session-of-987011"), uid + 1).unwrap();
        crate::api::auth::end_sessions_of(&api, uid).unwrap();
        assert!(in_conversation.stop_token().is_cancelled());
        assert!(without.stop_token().is_cancelled());
        assert!(!other.stop_token().is_cancelled());
    }

    /// A turn of the slow model, bound as `binding` says, and `cut` run when
    /// three tokens have been written. Returns once the turn is over, with
    /// the answer row it left.
    async fn turn_cut_after_three_tokens(
        state: &ChatContext,
        binding: Option<TurnBinding>,
        cut: impl FnOnce(),
    ) -> crate::stores::ai_chat_store::ChatMessage {
        let base = super::super::provider::test_server::slow_stream_server().await;
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "slow"}])
                .to_string(),
        ));
        state.settings.save(&config).unwrap();
        let session = state.ai_chat_store.create_session(1000, None, None).unwrap();
        let request = ChatRequest {
            text: "hello".to_string(),
            session_id: Some(session.id.clone()),
            ..Default::default()
        };
        let guard = SessionTurnGuard::acquire(&state.chat.active_turns, Some(&session.id), 1000).unwrap();
        let (watcher, alive) = bind_turn_to_session(state, &guard.stop_token(), binding);
        let (tx, mut rx) = mpsc::channel::<Value>(256);
        let turn = tokio::spawn(run_turn_bound(
            guard.stop_token(),
            alive,
            run_chat_request(state.clone(), 1000, request, TurnModels::resolve(state, None).unwrap(), None, tx),
        ));
        let (mut drafts, mut cut) = (0, Some(cut));
        while let Some(event) = tokio::time::timeout(std::time::Duration::from_secs(10), rx.recv())
            .await
            .expect("the model streamed")
        {
            if event.get("type").and_then(Value::as_str) == Some("draft_token") {
                drafts += 1;
                if drafts == 3 {
                    (cut.take().unwrap())();
                }
            }
        }
        tokio::time::timeout(std::time::Duration::from_secs(5), turn)
            .await
            .expect("the turn ended soon after the cut")
            .unwrap();
        if let Some(watcher) = watcher {
            watcher.abort();
        }
        drop(guard);
        let messages = state.ai_chat_store.list_messages(&session.id).unwrap();
        messages
            .into_iter()
            .rev()
            .find(|message| message.role == crate::stores::ai_chat_store::MessageRole::Assistant)
            .expect("the answer row")
    }

    /// SD-42: a turn that runs as a session stops when that session's row is
    /// deleted (a logout), without anyone pressing stop: it keeps what was
    /// written, marked stopped, and frees the conversation.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_turn_ends_with_the_session_it_was_started_from() {
        let state = crate::api::test_support::test_chat();
        let cookie = crate::services::sessions::issue_session(&state, 1000, false, None).unwrap();
        let (_, binding) = crate::services::sessions::resolve_session_binding(&state, &cookie).unwrap();
        let answer = turn_cut_after_three_tokens(&state, Some(TurnBinding::Session(binding)), || {
            // The logout: the row goes, and the turn is told.
            assert!(crate::services::sessions::end_session(&state, &cookie).is_some());
            state.session_news.announce();
        })
        .await;
        assert!(!answer.content.contains("t9"), "not the rest of the answer: {:?}", answer.content);
        assert_eq!(answer.status, MessageStatus::Stopped);
    }

    /// SE-30: a turn started with no sign-in (authentication off) does not go
    /// on as the operator once authentication is turned on.
    #[tokio::test]
    async fn a_turn_started_without_a_sign_in_ends_when_authentication_is_turned_on() {
        let state = crate::api::test_support::test_chat();
        state.admins.auth().set_disabled(true);
        let binding = state.admins.auth().binding();
        let (auth, news) = (state.admins.auth().clone(), state.session_news.clone());
        let answer = turn_cut_after_three_tokens(&state, Some(TurnBinding::NoAuth(binding)), move || {
            auth.set_disabled(false);
            news.announce();
        })
        .await;
        assert!(!answer.content.contains("t9"), "not the rest of the answer: {:?}", answer.content);
        assert_eq!(answer.status, MessageStatus::Stopped);
    }
}

#[cfg(test)]
mod approved_operation_session_tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// Not 1000: a forced logout stops every turn of its uid, and the other
    /// tests' turns run in this process at the same time.
    const UID: u32 = 987_031;

    /// A chat completions endpoint that answers every request, after 200 ms,
    /// with one `search_files` call (a different query each time), and
    /// counts the requests.
    async fn tool_calling_server(count: Arc<AtomicUsize>) -> String {
        calling_server(count, "search_files").await
    }

    /// `tool_calling_server`, asking for the tool `tool` (one that takes a
    /// `query`).
    async fn calling_server(count: Arc<AtomicUsize>, tool: &'static str) -> String {
        use axum::routing::post;
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move || {
                let count = count.clone();
                async move {
                    let n = count.fetch_add(1, Ordering::SeqCst);
                    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                    let call = json!({"choices": [{"delta": {"tool_calls": [{
                        "index": 0,
                        "id": format!("call-{n}"),
                        "function": {"name": tool, "arguments": json!({"query": format!("q{n}")}).to_string()},
                    }]}}]});
                    let body = format!("data: {call}\n\ndata: [DONE]\n\n");
                    axum::response::Response::builder()
                        .header("Content-Type", "text/event-stream")
                        .body(axum::body::Body::from(body))
                        .unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/v1")
    }

    /// An approved delegation of one `explore` child on row `b`, the parent
    /// on row `a`, both served by `base`, running from a click of the
    /// session `uid` holds.
    fn start_approved_delegation(
        state: &ChatContext,
        uid: u32,
        base: &str,
    ) -> tokio::task::JoinHandle<Result<Value, OperationRefusal>> {
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([
                {"service": "openai", "url": base, "group": "g0", "model": "m", "id": "a", "confirm_reads": false},
                {"service": "openai", "url": base, "group": "g1", "model": "m", "id": "b", "confirm_reads": false},
            ])
            .to_string(),
        ));
        state.settings.save(&config).unwrap();
        let pending = super::fs_helpers::pending_operation(
            super::subagent::TASK_DELEGATE_KIND,
            json!({
                "arguments": {"tasks": [{"description": "look", "prompt": "x", "agent": "explore", "model_id": "b"}]},
                "selected_parent_path": "/",
                "parent_model_id": "a",
                "language": "ja",
                "parent_has_read": false,
            }),
            "/".to_string(),
            String::new(),
            "delegate".to_string(),
            "",
        );
        let operation_id = field_str(&pending, "operation_id").unwrap().to_string();
        register_pending_operation(state, &pending, uid, None);
        let cookie = crate::services::sessions::issue_session(state, uid, false, None).unwrap();
        let (_, binding) = crate::services::sessions::resolve_session_binding(state, &cookie).unwrap();
        let state = state.clone();
        tokio::spawn(async move {
            run_operation(
                state,
                uid,
                ExecuteOperationRequest {
                    operation: json!({"operation_id": operation_id}),
                },
                Some(TurnBinding::Session(binding)),
            )
            .await
        })
    }

    /// SE-31: an approved delegation runs the children's loops from the
    /// click, so it ends with the session that clicked, as a chat turn does
    /// (SD-42). A forced logout used to leave the child asking its row and
    /// running tools as the user, and the report came back in the answer.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn an_approved_delegation_ends_with_the_session_that_approved_it() {
        crate::common::env::set_for_test("AI_SUBAGENT_MAX_STEPS", Some("6"));
        let api = crate::api::test_support::test_state();
        let state = api.chat_context();
        let requests = Arc::new(AtomicUsize::new(0));
        let base = tool_calling_server(requests.clone()).await;
        let call = start_approved_delegation(&state, UID, &base);
        let started = std::time::Instant::now();
        while requests.load(Ordering::SeqCst) < 2 {
            assert!(started.elapsed() < std::time::Duration::from_secs(10), "the child ran");
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        crate::api::auth::end_sessions_of(&api, UID).unwrap();
        let at_end = requests.load(Ordering::SeqCst);
        let response = tokio::time::timeout(std::time::Duration::from_secs(5), call)
            .await
            .expect("the approval's answer came soon after the logout")
            .unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        let after = requests.load(Ordering::SeqCst);
        crate::common::env::set_for_test("AI_SUBAGENT_MAX_STEPS", None);
        assert!(after <= at_end + 1, "the child went on asking its row: {at_end} -> {after}");
        assert!(matches!(response, Err(OperationRefusal::Failed(_))), "a stopped run is not a report: {response:?}");
    }

    /// SE-31: a tool the child has started is dropped when the session ends,
    /// as the parent's is (PA-194), not left to run as the user until its
    /// own timeout. The child's search waits on a SearXNG that never answers
    /// (the search's timeout is 20 s); the logout ends the approval's answer
    /// and the search's connection at once.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_tool_a_child_is_running_is_dropped_when_the_session_ends() {
        use axum::routing::get;
        let _env = SEARXNG_ENV_TEST_LOCK.lock().await;
        // Counts the searches that came in and the ones still waiting: a
        // dropped request frees its handler.
        let arrived = Arc::new(AtomicUsize::new(0));
        let waiting = Arc::new(AtomicUsize::new(0));
        struct Waiting(Arc<AtomicUsize>);
        impl Drop for Waiting {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::SeqCst);
            }
        }
        let (arrived_in, waiting_in) = (arrived.clone(), waiting.clone());
        let app = axum::Router::new().route(
            "/search",
            get(move || {
                let (arrived, waiting) = (arrived_in.clone(), waiting_in.clone());
                async move {
                    arrived.fetch_add(1, Ordering::SeqCst);
                    waiting.fetch_add(1, Ordering::SeqCst);
                    let _held = Waiting(waiting);
                    tokio::time::sleep(std::time::Duration::from_secs(60)).await;
                    "{}"
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        crate::common::env::set_for_test("SEARXNG_URL", Some(&format!("http://{address}")));
        let api = crate::api::test_support::test_state();
        let state = api.chat_context();
        let base = calling_server(Arc::new(AtomicUsize::new(0)), "web_search").await;
        let call = start_approved_delegation(&state, UID + 1, &base);
        let started = std::time::Instant::now();
        while arrived.load(Ordering::SeqCst) < 1 {
            assert!(started.elapsed() < std::time::Duration::from_secs(10), "the child searched");
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        crate::api::auth::end_sessions_of(&api, UID + 1).unwrap();
        let answered = tokio::time::timeout(std::time::Duration::from_secs(5), call).await;
        let dropped = {
            let until = std::time::Instant::now();
            while waiting.load(Ordering::SeqCst) > 0 && until.elapsed() < std::time::Duration::from_secs(3) {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            waiting.load(Ordering::SeqCst) == 0
        };
        crate::common::env::set_for_test("SEARXNG_URL", None);
        let response = answered.expect("the answer came soon after the logout, not after the search's timeout");
        assert!(matches!(response.unwrap(), Err(OperationRefusal::Failed(_))));
        assert!(dropped, "the search was left running");
    }
}

#[cfg(test)]
mod session_owner_tests {
    use super::*;

    /// security-review-fixes-2026-10-06.md SR-64: a turn sent into someone else's
    /// conversation is refused before the lock and the relay are taken, so
    /// the owner's next turn and their follow are untouched.
    #[tokio::test]
    async fn a_turn_for_someone_elses_conversation_takes_nothing() {
        let state = crate::api::test_support::test_chat();
        let session = state.ai_chat_store.create_session(1000, None, None).unwrap();
        let request = ChatRequest {
            text: "hello".to_string(),
            session_id: Some(session.id.clone()),
            ..Default::default()
        };
        let refused = start_turn(state.clone(), 2000, request, None, None).await.err();
        assert!(matches!(refused, Some(TurnRefusal::SessionNotFound)));
        assert_eq!(turn_has_reader(&state.chat.live_turns, &session.id), None, "no relay was registered");
        assert!(
            SessionTurnGuard::acquire(&state.chat.active_turns, Some(&session.id), 1000).is_some(),
            "the owner's conversation is not locked"
        );
        // An id that is nobody's is refused the same way.
        let request = ChatRequest {
            text: "hello".to_string(),
            session_id: Some("no-such-session".to_string()),
            ..Default::default()
        };
        let refused = start_turn(state.clone(), 1000, request, None, None).await.err();
        assert!(matches!(refused, Some(TurnRefusal::SessionNotFound)));
    }
}

#[cfg(test)]
mod chat_priority_tests {
    use super::*;

    #[test]
    fn one_user_pings_at_most_every_few_seconds() {
        let priority = GpuPriority::default();
        let now = Instant::now();
        assert!(priority.typing_allowed(4_242_001, now));
        assert!(!priority.typing_allowed(4_242_001, now + Duration::from_secs(1)));
        assert!(priority.typing_allowed(4_242_002, now + Duration::from_secs(1)), "another user");
        assert!(priority.typing_allowed(4_242_001, now + CHAT_TYPING_MIN_INTERVAL));
    }

    #[tokio::test]
    async fn a_ping_too_soon_is_refused() {
        let state = crate::api::test_support::test_chat();
        assert!(note_typing(&state, 4242003, None));
        assert!(!note_typing(&state, 4242003, None), "a ping too soon");
    }
}

#[cfg(test)]
mod turn_limit_tests {
    use super::*;

    /// A turn past the limits is refused before anything is written, with a
    /// code the page turns into its words, 429 and a time to wait; the
    /// limits are the settings' (ai-router-2026-11-01.md A3).
    #[tokio::test]
    async fn a_turn_past_the_limits_is_refused_with_chat_busy() {
        let api = crate::api::test_support::test_state();
        let state = api.chat_context();
        let mut config = state.settings.stored();
        config.ai_chat_max_turns = Some(2);
        config.ai_chat_max_turns_per_user = Some(1);
        state.settings.save(&config).unwrap();

        let limits = TurnLimits::of(&state.settings.current());
        let _mine = SessionTurnGuard::acquire_within(&state.chat.active_turns, None, 1000, limits).unwrap();
        let refused = |uid: u32| {
            let (api, request) = (api.clone(), ChatRequest { text: "hi".to_string(), ..Default::default() });
            async move {
                crate::api::ai_chat::chat(
                    crate::api::util::AuthUid(uid),
                    axum::http::HeaderMap::new(),
                    axum::extract::State(api),
                    None,
                    None,
                    axum::Json(request),
                )
                .await
            }
        };
        let response = refused(1000).await;
        assert_eq!(response.status(), axum::http::StatusCode::TOO_MANY_REQUESTS, "one user's second turn");
        assert_eq!(response.headers().get(axum::http::header::RETRY_AFTER).and_then(|value| value.to_str().ok()), Some("5"));
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["error"], "chat_busy");

        let _other = SessionTurnGuard::acquire_within(&state.chat.active_turns, None, 1001, limits).unwrap();
        assert_eq!(refused(1002).await.status(), axum::http::StatusCode::TOO_MANY_REQUESTS, "the chat's own limit, for a user with none");
        drop(_other);
        // Once a turn ends its place is free.
        assert!(SessionTurnGuard::acquire_within(&state.chat.active_turns, None, 1002, limits).is_ok());
    }
}
