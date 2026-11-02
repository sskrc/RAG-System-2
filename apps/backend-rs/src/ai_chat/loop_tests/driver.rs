//! The loop run in this process, for the tests of the files' tools through the
//! harness's own loop (ACL, hidden names, read before edit, the cards, the
//! checklist, the guards).
//!
//! The chat's turns run on AI-Router (`router_turn`); nothing outside the tests
//! runs the harness's loop here (chat-on-ai-router-2026-11-01.md). The tools of
//! the files are ours and are the same whoever asks for them, and what is
//! guaranteed of them (what a user may see and change, what a card pins) is
//! tested through the loop that offers them, so the loop is kept for the tests.

use super::super::*;
use crate::common::arbiter::gpu::InteractiveLease;
use crate::ai_chat::runtime::{bind_turn_to_session, OperationRefusal, TurnBinding};

/// One turn on `models` (resolved once by `chat_stream_inner`): the driver
/// reads for the loop, runs it and writes what it made (`TurnDriver`).
pub(crate) async fn run_chat_request(
    state: ServerChat,
    uid: u32,
    request: ChatRequest,
    models: TurnModels,
    accept_language: Option<String>,
    tx: mpsc::Sender<Value>,
) {
    TurnDriver::new(state, uid, tx).run(request, models, accept_language).await;
}


fn send_status_stage(tx: &mpsc::Sender<Value>, stage: &str) {
    let _ = tx.try_send(LoopEvent::stage(stage).into_value());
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
    tx: mpsc::Sender<Value>,
    client: crate::common::llm::LlmClient,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut last_sent: Option<Value> = None;
        let mut polls_without_download = 0usize;
        while polls_without_download < 240 {
            if client.residency().await == crate::common::llm::Residency::Loaded {
                send_status_stage(&tx, "inference");
                return;
            }
            // No model is fetched here (the chat's models are AI-Router's).
            polls_without_download += 1;
            let event = LoopEvent::stage("model_loading").into_value();
            if last_sent.as_ref() != Some(&event) {
                let _ = tx.try_send(event.clone());
                last_sent = Some(event);
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    })
}

pub(crate) async fn chat_stream_inner(
    state: ServerChat,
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
        .and_then(|session_id| state.app.ai_chat_store.last_answering_row(session_id).ok().flatten());
    let (models, _row_use) = match TurnModels::resolve_for_turn(&state, request.model_id.as_deref(), previous_row.as_deref()) {
        Ok((models, used)) => (models.with_thinking(request.thinking).with_thinking_level(request.thinking_level), used),
        Err(error) => {
            let _ = tx.send(LoopEvent::Token { content: format!("(エラー: {})", shown_error(&error)) }.into_value()).await;
            let _ = tx.send(LoopEvent::Done.into_value()).await;
            return;
        }
    };
    // The turn's claim on its group (`common::arbiter::gpu`): batches pause
    // at their next item; "queue_wait" until they let go of the device
    // (bounded). Let go when the turn ends, a panic included.
    let lease = InteractiveLease::for_turn(&models.row().group, "ai-chat");
    lease.wait_for_batches(Duration::from_secs(60), || send_status_stage(&tx, "queue_wait")).await;
    let status_poller = spawn_model_status_poller(tx.clone(), models.client().clone());
    run_chat_request(state, uid, request, models, accept_language, tx).await;
    status_poller.abort();
    drop(lease);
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
pub(crate) struct TurnDriver {
    state: ServerChat,
    uid: u32,
    tx: mpsc::Sender<Value>,
}

impl TurnDriver {
    pub(crate) fn new(state: ServerChat, uid: u32, tx: mpsc::Sender<Value>) -> Self {
        Self { state, uid, tx }
    }

    /// One turn on `models` (resolved once by `chat_stream_inner`).
    pub(crate) async fn run(self, request: ChatRequest, models: TurnModels, accept_language: Option<String>) {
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
            Some(models.row().id.as_str()),
            &request_text,
            language,
            &[],
        )
        .await;
        let attachment_ids = plan_attachment_ids(&request);
        let mut effective_prompt = request_message_content(&request, &attachment_context, &attachment_ids, &[]);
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
                files_note: turn.as_ref().and_then(|turn| crate::ai_chat::chat_files::recent_note(&state, uid, &turn.record.session_id, &attachment_ids)),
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
        finish_turn(&state, turn, &TurnResult::from(&outcome.ctx), &outcome.final_reply, &outcome.thinking, status);
    }
}


/// Run an operation the loop kept, as the server ran an approved card when the
/// loop ran here (the tests of the loop's cards).
pub(crate) async fn run_loop_operation(
    state: ServerChat,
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
            let message_id = task_state.app.ai_chat_store.message_holding_card(session_id, &operation_id).ok().flatten()?;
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

/// A chat completions server that streams its replies in order, one a
/// request, and keeps the bodies it was sent (the tests of the files' tools
/// through the loop).
pub(in crate::ai_chat) async fn recording_model(replies: Vec<Value>) -> (String, Arc<std::sync::Mutex<Vec<Value>>>) {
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
