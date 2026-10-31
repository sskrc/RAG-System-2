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

use super::runtime::{agent_max_steps, send_metadata_and_done, take_back_draft};
use super::*;

/// The conversation a turn runs in, as the loop needs to know it: whose
/// files these are, and the assistant's message the files it makes go under.
#[derive(Debug, Clone)]
pub(super) struct TurnRecord {
    pub session_id: String,
    pub assistant_message_id: String,
}

/// A message of the turns before this one, as the server kept it.
#[derive(Debug, Clone)]
pub(super) struct Prior {
    /// `user`, `assistant` or `system`.
    pub role: &'static str,
    pub content: String,
}

/// What the server tells a log of the request, which the loop cannot know.
#[derive(Debug, Clone, Default)]
pub(super) struct RequestNote {
    pub session_id: Option<String>,
    pub selected_file_uuid: Option<String>,
    /// What the user typed, with the white space made even.
    pub text: String,
}

/// What the loop is given.
pub(super) struct TurnInput<'a> {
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
    /// The card this turn answers, and what the model is told of it.
    pub followup: Option<OperationFollowup>,
    /// The turns before this one, oldest first: all the server read, which
    /// the loop fits to the window.
    pub previous: Vec<Prior>,
    /// The window the last step of the conversation had, when it is known.
    pub window: Option<u64>,
    /// The user's own instructions to the model.
    pub instructions: Option<String>,
    /// The ids this turn's attachments have, which the note of the files of
    /// the earlier turns leaves out.
    pub attachment_ids: &'a [String],
    /// The conversation holds what a tool read before this turn: an
    /// attachment, a card's result, or a flag it had (SC-51).
    pub has_read: bool,
    pub note: RequestNote,
}

/// How the turn ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum TurnEnd {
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
pub(super) struct TurnOutcome {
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
}

/// The messages a turn adds: the answered card's, the user's, and what the
/// steps pushed after the user's.
fn append_of(followup: Option<&OperationFollowup>, user_message: &str, added: &[Value]) -> Vec<Value> {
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
pub(super) async fn run_turn(state: &ChatContext, input: TurnInput<'_>, tx: &mpsc::Sender<Value>) -> TurnOutcome {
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
        followup,
        previous,
        window,
        instructions,
        attachment_ids,
        has_read,
        note,
    } = input;
    // The core, with the rest named; the answered card's tool is loaded,
    // since the request carries its call (`ToolSet`).
    let mut tools = ToolSet::for_turn_with(state, Some(models), &hosts).await;
    if let Some(followup) = followup.as_ref() {
        tools.load_called(&followup.exchange[0]);
    }
    let tool_schema = tools.schema().to_vec();
    let tools_enabled = !tool_schema.is_empty();
    let mut messages = Vec::new();
    let system_content = if tools_enabled {
        system_prompt(&tools, language, approval, instructions.as_deref())
    } else {
        direct_system_prompt(language, instructions.as_deref())
    };
    // What this turn sends no matter what: the history gets what the window
    // has left after it.
    let fixed_tokens = estimate_tokens(&system_content)
        + estimate_tokens(&serde_json::to_string(&tool_schema).unwrap_or_default())
        + estimate_tokens(&user_message)
        + followup.as_ref().map_or(0, |followup| estimate_tokens(&followup.text));
    let history = fit_previous(previous, window, fixed_tokens, conversation.map(|conversation| conversation.session_id.as_str()));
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
    if let Some(note) = conversation.and_then(|conversation| super::chat_files::recent_note(state, uid, &conversation.session_id, attachment_ids)) {
        messages.push(json!({"role": "user", "content": note}));
    }
    if let Some(note) = &selected_note {
        messages.push(json!({"role": "user", "content": note}));
    }
    messages.push(json!({"role": "user", "content": user_message}));
    // What the steps add starts after the user's message.
    let added_from = messages.len();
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
        has_read,
        answered_questions: followup.as_ref().map(|followup| followup.answered_questions.clone()).unwrap_or_default(),
        ..Default::default()
    };
    let max_agent_steps = agent_max_steps();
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
            "selected_file_uuid": note.selected_file_uuid.clone(),
            "text": note.text.clone(),
            "effective_prompt": user_message.clone(),
            "initial_messages": messages.clone(),
        }),
    )
    .await;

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
                take_back_draft(tx, &mut agent.ctx, step, "", None).await;
                let message = format!("(エラー: {})", shown_error(&error));
                let _ = tx.send(json_event("token", [("content", Value::String(message.clone()))])).await;
                let transcript_append = append_of(followup.as_ref(), &user_message, &agent.messages[added_from..]);
                return TurnOutcome { end: TurnEnd::Failed, final_reply: message, thinking: agent.thinking, ctx: agent.ctx, transcript_append };
            }
            StepEnd::Pending { mut result, mut pending } => {
                let ctx = &mut agent.ctx;
                // The row this turn runs on: a card of outside data goes
                // back to it only (SE-33).
                stamp_card_row(&mut pending, &models.row().id);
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
                let transcript_append = append_of(followup.as_ref(), &user_message, &agent.messages[added_from..]);
                return TurnOutcome { end: TurnEnd::WaitingApproval, final_reply, thinking: agent.thinking, ctx: agent.ctx, transcript_append };
            }
        }
    }
    let transcript_append = append_of(followup.as_ref(), &user_message, &agent.messages[added_from..]);
    let thinking = std::mem::take(&mut agent.thinking);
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
    TurnOutcome { end: if stopped { TurnEnd::Stopped } else { TurnEnd::Answered }, final_reply, thinking, ctx, transcript_append }
}

/// The turn's closing events: what the answer cites and shows, and how full
/// the context is, then the end of the stream. A failed turn has no metadata.
pub(super) async fn send_closing_events(tx: &mpsc::Sender<Value>, outcome: &TurnOutcome) {
    if outcome.end == TurnEnd::Failed {
        let _ = tx.send(json!({"type":"done"})).await;
    } else {
        send_metadata_and_done(tx, &outcome.ctx).await;
    }
}

/// A token count that errs high: UTF-8 bytes over three. A Japanese
/// character is three bytes and rarely less than one token; English runs
/// about four characters to a token, so this over-counts it by a third. Over
/// is the safe side — an under-count overflows the window.
pub(super) fn estimate_tokens(text: &str) -> usize {
    text.len().div_ceil(3)
}

/// The share of the window the prompt may fill before the turn starts. The
/// rest is for what the turn itself adds: tool results, then the answer.
const HISTORY_WINDOW_SHARE: f64 = 0.5;

/// Tokens the history may take, or `None` when the window is unknown (the
/// first turn of a conversation, or a hosted API that does not say).
///
/// The fixed part — system prompt, tool definitions, this message — was
/// measured at 7,541 tokens of a 32,768 window on 2026-09-28, and it grows
/// with every tool added; a fixed count of past messages cannot know that.
pub(super) fn history_budget(window: Option<u64>, fixed_tokens: usize) -> Option<usize> {
    let window = window.filter(|window| *window > 0)? as f64;
    Some(((window * HISTORY_WINDOW_SHARE) as usize).saturating_sub(fixed_tokens))
}

/// The newest entries that fit `budget`, oldest first, starting on a user
/// message so the model does not read an answer to a question it never saw.
fn fit_history(entries: Vec<Prior>, budget: Option<usize>) -> Vec<Prior> {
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
fn fit_previous(previous: Vec<Prior>, window: Option<u64>, fixed_tokens: usize, session_id: Option<&str>) -> Vec<Value> {
    let read = previous.len();
    let budget = history_budget(window, fixed_tokens);
    let kept = fit_history(previous, budget);
    if kept.len() < read {
        tracing::debug!(session_id, read, kept = kept.len(), ?window, fixed_tokens, ?budget, "AI chat: history trimmed to the window");
    }
    kept.into_iter().map(|entry| json!({"role": entry.role, "content": entry.content})).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    use super::super::ask_user::tests::recording_model;
    use super::super::host_tools::{HostToolCall, HostToolOutcome, HostToolSpec, HostTools};
    use super::super::ports::{ChatFiles, FileRow, ListedFile, Maker, PendingStore, PendingTake, StagedFile};
    use std::sync::Mutex;

    /// The cards that were put, and nothing else: no store behind it.
    #[derive(Default)]
    struct PutOnly {
        puts: Mutex<Vec<(String, u32, Option<String>)>>,
    }

    impl PendingStore for PutOnly {
        fn put(&self, operation_id: &str, owner_uid: u32, session_id: Option<&str>, _: &Value, _: i64, _: i64) -> Result<(), String> {
            self.puts.lock().unwrap().push((operation_id.to_string(), owner_uid, session_id.map(str::to_string)));
            Ok(())
        }

        fn take(&self, _: &str, _: u32, _: i64) -> Result<PendingTake, String> {
            Ok(PendingTake::Missing)
        }
    }

    /// A conversation with one file in it, kept nowhere: the lists it was
    /// asked for are kept.
    #[derive(Default)]
    struct OneFile {
        listed: Mutex<Vec<(u32, String)>>,
    }

    #[async_trait::async_trait]
    impl ChatFiles for OneFile {
        fn find(&self, _: u32, _: &str) -> Result<Option<(String, FileRow)>, String> {
            Ok(None)
        }

        fn list(&self, uid: u32, session_id: &str) -> Result<Vec<ListedFile>, String> {
            self.listed.lock().unwrap().push((uid, session_id.to_string()));
            Ok(vec![ListedFile {
                row: FileRow { id: "f1".into(), name: "memo.txt".into(), mime: "text/plain".into(), kind: "text".into(), size: 5 },
                made_by: Maker::User,
            }])
        }

        fn path_of(&self, _: &str, _: &str) -> Option<PathBuf> {
            None
        }

        fn staged(&self, _: u32, _: &str) -> Option<StagedFile> {
            None
        }

        async fn write_bytes(&self, _: &str, _: &str, _: &[u8]) -> bool {
            false
        }

        fn append(&self, _: &str, _: Option<&str>, _: &str, _: &str, _: &str, _: i64) -> Result<String, String> {
            Err("no store".into())
        }
    }

    /// The server's own handles with the conversation's store and the pools
    /// taken out of the loop's way, and one chat row: `base`.
    fn state_on(base: &str, pending: Arc<PutOnly>, files: Arc<OneFile>) -> ChatContext {
        let mut state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "row"}]).to_string(),
        ));
        state.app.settings.save(&config).unwrap();
        state.pending = pending;
        state.chat_files = files;
        state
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
            followup: None,
            previous,
            window: None,
            instructions: None,
            attachment_ids: &[],
            has_read: false,
            note: RequestNote::default(),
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
            vec![HostToolSpec { reads: true, ..HostToolSpec::new("find_note", "メモを探します。", json!({"type": "object"})) }]
        }

        async fn call(&self, _: HostToolCall) -> HostToolOutcome {
            HostToolOutcome::Done { content: "メモ: 買い物リスト".into(), summary: None, sources: Vec::new(), images: Vec::new(), data: None }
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
        let state = state_on(&base, Default::default(), Default::default());
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let previous = vec![Prior { role: "user", content: "前の質問".into() }, Prior { role: "assistant", content: "前の答え".into() }];
        let (tx, mut rx) = mpsc::channel(256);

        let outcome = run_turn(&state, input(&models, &approval, previous, "次の質問"), &tx).await;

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
        assert!(state.app.ai_chat_store.list_sessions(1000, 10, 0).unwrap().is_empty(), "the loop wrote no conversation");
    }

    /// What a tool turn adds holds the model's call, the tool's result and the
    /// answer, in the order the model read them (§7 of the plan: the caller
    /// keeps them for the next turn).
    #[tokio::test]
    async fn a_tool_turn_adds_the_call_the_result_and_the_answer() {
        let (base, _) = recording_model(vec![call_of("c1", "find_note", json!({})), json!({"content": "買い物リストでした"})]).await;
        let state = state_on(&base, Default::default(), Default::default());
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, _rx) = mpsc::channel(256);
        let mut given = input(&models, &approval, Vec::new(), "メモを探して");
        given.hosts = HostToolSet::new(vec![Arc::new(Notes)]).unwrap();

        let outcome = run_turn(&state, given, &tx).await;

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
        let (base, seen) = recording_model(vec![call_of("c1", crate::ai_chat::ASK_USER_TOOL, question)]).await;
        let pending = Arc::new(PutOnly::default());
        let state = state_on(&base, pending.clone(), Default::default());
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, mut rx) = mpsc::channel(256);
        let conversation = TurnRecord { session_id: "s1".into(), assistant_message_id: "m1".into() };
        let mut given = input(&models, &approval, Vec::new(), "動画を変換して");
        given.conversation = Some(&conversation);

        let outcome = run_turn(&state, given, &tx).await;

        assert_eq!(outcome.end, TurnEnd::WaitingApproval);
        assert_eq!(seen.lock().unwrap().len(), 1, "the turn stopped at the card");
        let events = events_of(&mut rx).await;
        let card = events.iter().find_map(|event| event.get("pending_operation").filter(|card| !card.is_null())).expect("the card on the stream");
        let id = field_str(card, "operation_id").unwrap();
        assert_eq!(*pending.puts.lock().unwrap(), vec![(id.to_string(), 1000, Some("s1".to_string()))]);
        assert_eq!(outcome.ctx.pending_operations.len(), 1);
        assert!(
            matches!(state.app.ai_chat_store.take_pending_operation(id, 1000, 3600).unwrap(), crate::stores::ai_chat_store::PendingTake::Missing),
            "nothing reached the conversation's own table"
        );
    }

    /// The files of the conversation the loop tells the model of come through
    /// the files it is given.
    #[tokio::test]
    async fn the_files_the_model_is_told_of_come_through_the_files_the_loop_is_given() {
        let (base, seen) = recording_model(vec![json!({"content": "はい"})]).await;
        let files = Arc::new(OneFile::default());
        let state = state_on(&base, Default::default(), files.clone());
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, _rx) = mpsc::channel(256);
        let conversation = TurnRecord { session_id: "s1".into(), assistant_message_id: "m1".into() };
        let mut given = input(&models, &approval, Vec::new(), "続きです");
        given.conversation = Some(&conversation);

        run_turn(&state, given, &tx).await;

        assert_eq!(*files.listed.lock().unwrap(), vec![(1000, "s1".to_string())]);
        let sent = seen.lock().unwrap()[0]["messages"].to_string();
        assert!(sent.contains("chat:f1") && sent.contains("memo.txt"), "{sent}");
    }

    /// A model that cannot be asked fails the turn: the error is the answer,
    /// and nothing of it is closed (the caller says `done`).
    #[tokio::test]
    async fn a_model_that_cannot_be_asked_fails_the_turn() {
        let state = state_on("http://127.0.0.1:9/v1", Default::default(), Default::default());
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, mut rx) = mpsc::channel(256);

        let outcome = run_turn(&state, input(&models, &approval, Vec::new(), "こんにちは"), &tx).await;

        assert_eq!(outcome.end, TurnEnd::Failed);
        assert!(outcome.final_reply.starts_with("(エラー:"), "{}", outcome.final_reply);
        let events = events_of(&mut rx).await;
        assert!(events.iter().any(|event| event["type"] == "token" && event["content"] == outcome.final_reply.as_str()));
        assert!(events.iter().all(|event| event["type"] != "done"));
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
