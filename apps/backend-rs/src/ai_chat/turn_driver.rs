//! The server's side of a turn: what is read before the loop and written
//! after it.
//!
//! The loop (`turn_loop`) keeps no conversation. The driver opens the turn in
//! the conversation (the user's message and an empty assistant row, written
//! before the first token, so that a turn whose reader walks away still ends
//! up in the conversation), reads what the loop is given (the turns before,
//! the window, the user's instructions, whether the conversation had read
//! something, the folder the screen has open), runs the loop, puts the
//! closing events on the stream, and writes what the turn made into the
//! conversation: the answer, the thoughts, the trace, the sources, the files
//! shown, the checklist and the window's count (`persistence`).
//!
//! `transcript_append`, which the loop returns, is not written: the rows have
//! no place for the calls, the results and the thoughts' signatures it holds,
//! and the next turn reads the rows. What the rows hold is what they held
//! before the loop was split from the driver.

use super::*;

/// The folder the screen has open, and the line that tells the model of the
/// file selected: `"/"` and no line when none is, or the user cannot see it.
fn selected_folder(state: &ServerChat, uid: u32, request: &ChatRequest) -> (String, Option<String>) {
    let mut folder = "/".to_string();
    let mut note = None;
    let selected_uuid = request.selected_file_uuid.as_deref().map(str::trim).unwrap_or("");
    if selected_uuid.is_empty() {
        return (folder, note);
    }
    if let Ok(Some(inode)) = state.app.metadata.get_inode_by_uuid(selected_uuid) {
        if check_visible(&state.app, &inode, uid) {
            if let Ok(path) = state.app.metadata.full_path(inode.id) {
                folder = if inode.kind == FileKind::Directory { normalize_virtual_path(&path) } else { virtual_parent_and_name(&path).0 };
                note = Some(format!("選択中のファイルpath: {path}"));
            }
        }
    }
    (folder, note)
}

/// `place` against storage: the path as `uid` sees it, of the kind the
/// question asks for.
pub(super) fn place_in_storage(state: &ServerChat, uid: u32, path: &str, pick: Option<Pick>, language: language::Language) -> Result<String, String> {
    let en = language == language::Language::En;
    let inode = lookup_path(state, path, uid).map_err(|_| if en { "not found" } else { "見つかりません" }.to_string())?;
    let folder = inode.kind == FileKind::Directory;
    match (pick, folder) {
        (Some(Pick::Folder), false) => Err(if en { "not a folder" } else { "フォルダではありません" }.to_string()),
        (Some(Pick::File), true) => Err(if en { "not a file" } else { "ファイルではありません" }.to_string()),
        _ => Ok(normalize_virtual_path(path)),
    }
}

/// Whether the conversation had read something before this turn: this turn
/// brings an attachment, or answers a card (its result is in the prompt), or
/// the conversation held a read already.
fn had_read(state: &ServerChat, request: &ChatRequest, followup: Option<&OperationFollowup>, turn: Option<&OpenTurn>) -> bool {
    !request.attachments.is_empty()
        || followup.is_some_and(|followup| followup.reads)
        || turn.is_some_and(|turn| conversation_has_read(state, &turn.record.session_id))
}

/// Runs the turns of the chat: reads for the loop, runs it, writes what it
/// made.
pub(super) struct TurnDriver {
    state: ServerChat,
    uid: u32,
    tx: mpsc::Sender<Value>,
}

impl TurnDriver {
    pub(super) fn new(state: ServerChat, uid: u32, tx: mpsc::Sender<Value>) -> Self {
        Self { state, uid, tx }
    }

    /// One turn on `models` (resolved once by `chat_stream_inner`).
    pub(super) async fn run(self, request: ChatRequest, models: TurnModels, accept_language: Option<String>) {
        let Self { state, uid, tx } = self;
        let language = language::Language::resolve(
            request.language.as_deref(),
            accept_language.as_deref(),
            state.settings.current().default_language,
        );
        let approval = ApprovalPolicy::asked_for(&state, request.permission_mode.as_deref(), &request.auto_approve_kinds);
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
        let place = |path: &str, pick: Option<Pick>| place_in_storage(&state, uid, path, pick, language);
        let followup = operation_followup(&state, uid, request.operation_followup.as_ref(), &models, language, &place);
        // The card's answer goes into the conversation's record (a reload or
        // another tab draws the card as it was answered).
        for record in followup.iter().flat_map(|followup| followup.records.iter()) {
            record_answer(&state, record);
        }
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
        let hosts = own_hosts(
            &state,
            uid,
            &models,
            turn.as_ref().map(|turn| &turn.record),
            language,
            &selected_parent_path,
            Some(tx.clone()),
            &request.host_tools,
        );
        state.chat.hosts.keep(uid, &hosts);
        // The turns before this one, and the window the conversation's last
        // step had: the loop fits the one to the other.
        let (previous, window) = match turn.as_ref() {
            Some(turn) => (
                read_history(&state, &turn.record.session_id, turn.user_seq),
                state
                    .app
                    .ai_chat_store
                    .get_session(&turn.record.session_id, uid)
                    .ok()
                    .flatten()
                    .and_then(|session| session.last_context_length)
                    .and_then(|length| u64::try_from(length).ok()),
            ),
            None => (Vec::new(), None),
        };
        let has_read = had_read(&state, &request, followup.as_ref(), turn.as_ref());
        // Put on the conversation now, not only when the turn ends: a turn that
        // is cut off still left the attachment in the history (SD-65).
        if has_read {
            if let Some(turn) = turn.as_ref() {
                mark_conversation_read(&state, &turn.record.session_id);
            }
        }
        let outcome = run_turn(
            &state,
            TurnInput {
                uid,
                language,
                models: &models,
                approval: &approval,
                hosts,
                conversation: turn.as_ref().map(|turn| &turn.record),
                selected_parent_path: &selected_parent_path,
                selected_note,
                user_message: effective_prompt,
                followup,
                previous,
                window,
                instructions: custom_instructions_for(&state, uid),
                files_note: turn.as_ref().and_then(|turn| super::chat_files::recent_note(&state, uid, &turn.record.session_id, &attachment_ids)),
                has_read,
                note: RequestNote {
                    session_id: request.session_id.clone(),
                    selected_file_uuid: request.selected_file_uuid.clone(),
                    text: request_text,
                },
            },
            &tx,
        )
        .await;
        // What the turn added to what the model reads, for the trace of the
        // turn (it is not written to the rows: see the top of this file).
        log_chat_trace(&state.chat.trace, "turn_end", || {
            json!({"end": format!("{:?}", outcome.end), "transcript_append": outcome.transcript_append.clone()})
        })
        .await;
        // A failed turn has no title to give, and no metadata to close with.
        if outcome.end != TurnEnd::Failed {
            name_first_turn(&state, uid, turn.as_ref(), models.client(), &request.text, &outcome.final_reply, &tx).await;
        }
        send_closing_events(&tx, &outcome).await;
        let Some(turn) = turn.as_ref() else {
            return;
        };
        let status = match outcome.end {
            TurnEnd::Failed => MessageStatus::Error,
            // The conversation holds the card the user has to click, and the
            // continuation appends to this row.
            TurnEnd::WaitingApproval => MessageStatus::Complete,
            TurnEnd::Answered | TurnEnd::Stopped => {
                // A closed channel means the reader is gone. The loop was let run to
                // the end anyway, so the answer is here when they come back — it is
                // just marked as the interrupted turn it was.
                // Nobody reading any more — neither the first reader nor anyone who
                // came back to follow the turn.
                let reader_left = turn_has_reader(&state.chat.live_turns, &turn.record.session_id)
                    .map(|has_reader| !has_reader)
                    .unwrap_or_else(|| tx.is_closed());
                if outcome.end == TurnEnd::Stopped || reader_left {
                    MessageStatus::Stopped
                } else {
                    MessageStatus::Complete
                }
            }
        };
        finish_turn(&state, turn, &outcome.ctx, &outcome.final_reply, &outcome.thinking, status);
    }
}

#[cfg(test)]
mod tests {
    use crate::ai_chat::loop_tests::ask_user::tests::recording_model;
    use super::*;
    use crate::stores::ai_chat_store::MessageRole;

    fn state_on(base: &str) -> ServerChat {
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "row"}]).to_string(),
        ));
        state.app.settings.save(&config).unwrap();
        state
    }

    async fn run(state: &ServerChat, text: &str, session_id: &str) -> Vec<Value> {
        let (tx, mut rx) = mpsc::channel(256);
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        let request = ChatRequest { text: text.into(), session_id: Some(session_id.into()), model_id: Some("row".into()), ..Default::default() };
        TurnDriver::new(state.clone(), 1000, tx).run(request, models, None).await;
        let mut events = Vec::new();
        while let Ok(event) = rx.try_recv() {
            // What the screen is sent is the wire's types (`ai_harness::wire`),
            // so the TypeScript made from them is what the screen reads.
            match event["type"].as_str() {
                Some("tool_result" | "tool_error") => assert!(event["tool"].is_string() && event["call_id"].is_string(), "{event}"),
                kind => {
                    serde_json::from_value::<LoopEvent>(event.clone()).unwrap_or_else(|error| panic!("{kind:?} is not a LoopEvent ({error}): {event}"));
                }
            }
            events.push(event);
        }
        events
    }

    /// The driver opens the turn in the conversation before the loop, closes
    /// the stream after it (`metadata`, then `done`, once, last), and writes
    /// the answer and what the screen draws with it into the rows the next
    /// turn reads.
    #[tokio::test]
    async fn a_turn_is_opened_before_the_loop_and_written_after_it() {
        let (base, seen) = recording_model(vec![json!({"content": "はい"}), json!({"content": "二つ目"})]).await;
        let state = state_on(&base);
        let session = state.app.ai_chat_store.create_session(1000, None, None).unwrap();

        let events = run(&state, "こんにちは", &session.id).await;

        let types: Vec<&str> = events.iter().filter_map(|event| event["type"].as_str()).collect();
        assert_eq!(types.first(), Some(&"session"), "the conversation is opened before the first token: {types:?}");
        assert_eq!(&types[types.len() - 2..], ["metadata", "done"], "{types:?}");
        assert_eq!(types.iter().filter(|kind| **kind == "done").count(), 1);
        let rows = state.app.ai_chat_store.list_messages(&session.id).unwrap();
        let roles: Vec<MessageRole> = rows.iter().map(|row| row.role).collect();
        assert_eq!(roles, [MessageRole::User, MessageRole::Assistant]);
        let answer = &rows[1];
        assert_eq!((answer.content.as_str(), answer.status), ("はい", crate::stores::ai_chat_store::MessageStatus::Complete));
        assert_eq!(answer.row_id.as_deref(), Some("row"), "the row that answered");

        // The next turn is given what the first one left: both of its rows.
        run(&state, "続けて", &session.id).await;
        let sent = seen.lock().unwrap()[1]["messages"].to_string();
        assert!(sent.contains("こんにちは") && sent.contains("はい") && sent.contains("続けて"), "{sent}");
    }

    /// A failed turn is closed with `done` alone, and its row holds the error.
    #[tokio::test]
    async fn a_failed_turn_is_closed_without_metadata_and_its_row_holds_the_error() {
        let state = state_on("http://127.0.0.1:9/v1");
        let session = state.app.ai_chat_store.create_session(1000, None, None).unwrap();

        let events = run(&state, "こんにちは", &session.id).await;

        let types: Vec<&str> = events.iter().filter_map(|event| event["type"].as_str()).collect();
        assert_eq!(types.last(), Some(&"done"), "{types:?}");
        assert!(!types.contains(&"metadata"), "{types:?}");
        let rows = state.app.ai_chat_store.list_messages(&session.id).unwrap();
        let answer = rows.iter().find(|row| row.role == MessageRole::Assistant).unwrap();
        assert_eq!(answer.status, crate::stores::ai_chat_store::MessageStatus::Error);
        assert!(answer.content.starts_with("(エラー:"), "{}", answer.content);
    }
}
