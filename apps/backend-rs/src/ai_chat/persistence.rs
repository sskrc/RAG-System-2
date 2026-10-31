//! Writing a turn into its conversation, and reading the previous ones back.
//!
//! The browser used to hold the only copy of a conversation and post back a
//! thin summary of it (`{role, content}` for the last 8 messages), so the
//! model never saw the tool results, attachments or thoughts the UI was
//! showing (ai-chat-session-storage-2026-09-23.md). The loop now writes each
//! turn here as it runs and builds the next prompt from these rows.
//!
//! Nothing in this module is allowed to fail a turn: a conversation that
//! cannot be written is still a conversation worth answering, so every
//! failure is logged and the turn carries on with what it has.

use super::*;
use crate::common::disk_floor::DiskFloor;
use crate::stores::ai_chat_store::{
    thinking_tail, ChatMessage, MessageCompletion, MessageRole, PromptEntry, ThinkingSummary, MAX_ATTACHMENT_PREVIEW_CHARS,
};
// Re-exported so the loop can name the state it is closing a turn in.
pub(super) use crate::stores::ai_chat_store::MessageStatus;

// ---------------------------------------------------------------------------
// One turn at a time, per conversation
// ---------------------------------------------------------------------------
//
// Two tabs on the same conversation used to be harmless: each browser had
// its own copy. Now they write to the same rows, and interleaved turns would
// scramble both the order of the messages and which assistant row a
// continuation belongs to. The second sender gets a 409 instead.

/// A running turn: who asked, and the flag that stops it (PA-194).
struct ActiveTurn {
    owner_uid: u32,
    stop: tokio_util::sync::CancellationToken,
    /// A turn of the chat, as against the run of an approved card, which the
    /// limits of the turns do not count (`TurnLimits`).
    counted: bool,
}

/// How many turns may run at once, as the settings say: in all, and for one
/// user. `None` is no limit (ai-router-2026-11-01.md A3).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct TurnLimits {
    pub(super) total: Option<usize>,
    pub(super) per_user: Option<usize>,
}

impl TurnLimits {
    /// What the settings hold now (`ai_chat_max_turns`, `ai_chat_max_turns_per_user`).
    pub(super) fn of(settings: &crate::common::settings::Settings) -> Self {
        let limit = |value: u64| usize::try_from(value).ok().filter(|value| *value > 0);
        Self { total: limit(settings.ai_chat_max_turns), per_user: limit(settings.ai_chat_max_turns_per_user) }
    }
}

/// Why a turn was not let in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum TurnBusy {
    /// The conversation is already answering (PA-194).
    Conversation,
    /// The chat is running as many turns as it may in all.
    Everyone,
    /// The user is running as many turns as they may.
    User,
}

type TurnTable = Arc<std::sync::Mutex<HashMap<String, ActiveTurn>>>;

/// The turns running now, by conversation. In the chat's state.
#[derive(Default)]
pub(super) struct ActiveTurns {
    turns: TurnTable,
    /// Numbers the keys of the turns with no conversation.
    next: std::sync::atomic::AtomicU64,
}

/// Held for the length of a turn. Dropping it lets the conversation take the
/// next one, including when the task is cancelled.
pub struct SessionTurnGuard {
    turns: TurnTable,
    session_id: Option<String>,
    stop: tokio_util::sync::CancellationToken,
}

impl SessionTurnGuard {
    /// `None` when another turn of the same conversation is still running.
    /// A request with no conversation takes no lock (there is nothing to
    /// scramble), but is listed under a key of its own, so that whoever the
    /// turn runs as can still be asked about it ([`ActiveTurns::stop_all_of`]).
    /// No limit on how many turns run (what the tests and the card runs
    /// that are not turns ask for); a request asks [`Self::acquire_within`].
    pub(super) fn acquire(active: &ActiveTurns, session_id: Option<&str>, owner_uid: u32) -> Option<Self> {
        Self::acquire_within(active, session_id, owner_uid, TurnLimits::default()).ok()
    }

    /// [`Self::acquire`], refused too when the chat already runs as many
    /// turns as `limits` allow: in all, or for `owner_uid`. A request with no
    /// conversation is counted as one with (it makes the same load).
    pub(super) fn acquire_within(
        active: &ActiveTurns,
        session_id: Option<&str>,
        owner_uid: u32,
        limits: TurnLimits,
    ) -> Result<Self, TurnBusy> {
        let stop = tokio_util::sync::CancellationToken::new();
        let Ok(mut turns) = active.turns.lock() else {
            return Err(TurnBusy::Everyone);
        };
        let session_id = session_id.map(str::trim).filter(|id| !id.is_empty());
        if session_id.is_some_and(|id| turns.contains_key(id)) {
            return Err(TurnBusy::Conversation);
        }
        let running = turns.values().filter(|turn| turn.counted);
        if limits.total.is_some_and(|total| running.clone().count() >= total) {
            return Err(TurnBusy::Everyone);
        }
        if limits.per_user.is_some_and(|per_user| running.filter(|turn| turn.owner_uid == owner_uid).count() >= per_user) {
            return Err(TurnBusy::User);
        }
        let key = session_id.map(str::to_string).unwrap_or_else(|| {
            // A key no conversation id can have (ids are uuids).
            format!("\0turn-without-conversation-{}", active.next.fetch_add(1, std::sync::atomic::Ordering::Relaxed))
        });
        turns.insert(key.clone(), ActiveTurn { owner_uid, stop: stop.clone(), counted: true });
        Ok(Self { turns: active.turns.clone(), session_id: Some(key), stop })
    }

    /// The run of the approved card `operation_id` (`run_operation`): listed
    /// under the user, as a turn with no conversation is, and under the
    /// card, which [`ActiveTurns::stop_operation`] names. Not under the
    /// conversation: a card's run leaves the conversation free. `None` when
    /// that card is already running.
    pub(super) fn acquire_operation(active: &ActiveTurns, operation_id: &str, owner_uid: u32) -> Option<Self> {
        let stop = tokio_util::sync::CancellationToken::new();
        let key = operation_key(operation_id);
        let mut turns = active.turns.lock().ok()?;
        if turns.contains_key(&key) {
            return None;
        }
        turns.insert(key.clone(), ActiveTurn { owner_uid, stop: stop.clone(), counted: false });
        Some(Self { turns: active.turns.clone(), session_id: Some(key), stop })
    }

    /// The flag this turn stops at (see `run_turn_stoppable`).
    pub(super) fn stop_token(&self) -> tokio_util::sync::CancellationToken {
        self.stop.clone()
    }
}

/// The key a card's run is listed under: one no conversation id can have
/// (ids are uuids), as the turns with no conversation have.
fn operation_key(operation_id: &str) -> String {
    format!("\0operation-{}", operation_id.trim())
}

impl Drop for SessionTurnGuard {
    fn drop(&mut self) {
        let Some(session_id) = self.session_id.as_ref() else {
            return;
        };
        if let Ok(mut turns) = self.turns.lock() {
            turns.remove(session_id);
        }
    }
}

impl ActiveTurns {
    /// Stops the running turn of `session_id` if `uid` started it. The stop
    /// button used to abort the browser's request only: the turn went on to
    /// the end, and a message sent meanwhile got a 409 (PA-194). `false` when
    /// there is no such turn (or it is someone else's: not told apart).
    pub(super) fn stop(&self, session_id: &str, uid: u32) -> bool {
        let Ok(turns) = self.turns.lock() else {
            return false;
        };
        match turns.get(session_id.trim()) {
            Some(turn) if turn.owner_uid == uid => {
                turn.stop.cancel();
                true
            }
            _ => false,
        }
    }

    /// Stops the run of the approved card `operation_id` if `uid` clicked it
    /// (chat-stop-and-follow-2026-10-30.md CS1). `false` when it is not
    /// running (or is someone else's: not told apart).
    pub(super) fn stop_operation(&self, operation_id: &str, uid: u32) -> bool {
        let operation_id = operation_id.trim();
        !operation_id.is_empty() && self.stop(&operation_key(operation_id), uid)
    }

    /// Stops every running turn that runs as `uid`: the user was logged out
    /// everywhere, or left the directory. A turn is detached from the request
    /// that started it on purpose, so ending the session ended the stream and
    /// nothing else, and the turn went on as that user for up to a full loop
    /// of steps (security-review-2026-10-10.md SD-42). Returns how many were
    /// stopped.
    pub(super) fn stop_all_of(&self, uid: u32) -> usize {
        let Ok(turns) = self.turns.lock() else {
            return 0;
        };
        let mut stopped = 0;
        for turn in turns.values().filter(|turn| turn.owner_uid == uid) {
            turn.stop.cancel();
            stopped += 1;
        }
        stopped
    }
}

/// Whether the session a turn was started from is still one.
pub(crate) type SessionAlive = Arc<dyn Fn() -> bool + Send + Sync>;

/// What a running turn is held to: the flag the user stops it with (PA-194),
/// and, when it was started from a session, a look at whether that session
/// still holds (SD-42).
struct TurnControl {
    stop: tokio_util::sync::CancellationToken,
    session_alive: Option<SessionAlive>,
}

tokio::task_local! {
    /// The control of the turn this task runs.
    static TURN_STOP: TurnControl;
}

/// Runs `turn` where [`turn_stopped`] and [`until_turn_stopped`] see `stop`
/// (a turn with no session to look at; the tests' turns).
#[cfg(test)]
pub(super) async fn run_turn_stoppable<F: std::future::Future>(
    stop: tokio_util::sync::CancellationToken,
    turn: F,
) -> F::Output {
    run_turn_bound(stop, None, turn).await
}

/// [`run_turn_stoppable`] for a turn started from a session: the turn counts
/// as stopped as soon as `session_alive` says the session is over, which is
/// looked at before every step and every tool.
pub(super) async fn run_turn_bound<F: std::future::Future>(
    stop: tokio_util::sync::CancellationToken,
    session_alive: Option<SessionAlive>,
    turn: F,
) -> F::Output {
    TURN_STOP.scope(TurnControl { stop, session_alive }, turn).await
}

/// Whether the user stopped the turn this task runs, or the session it was
/// started from ended.
pub(super) fn turn_stopped() -> bool {
    TURN_STOP
        .try_with(|control| {
            if control.stop.is_cancelled() {
                return true;
            }
            if control.session_alive.as_ref().is_some_and(|alive| !alive()) {
                control.stop.cancel();
                return true;
            }
            false
        })
        .unwrap_or(false)
}

/// Resolves when the user stops the turn this task runs (never, outside a
/// turn).
pub(super) async fn until_turn_stopped() {
    match TURN_STOP.try_with(|control| control.stop.clone()) {
        Ok(stop) => stop.cancelled().await,
        Err(_) => std::future::pending().await,
    }
}

/// What a call that was running when it was stopped reports.
pub(super) fn stopped_error() -> ToolError {
    ToolError::final_error(super::runtime::STOPPED_TOOL_ERROR)
}

/// `work`, unless the turn this task runs is stopped first (or was already):
/// then `work` is dropped where it stands, which kills the programs it
/// started (their process groups) and removes its scratch, and the call is
/// [`stopped_error`]. The stop is also the end of the session the turn was
/// started from (`bind_turn_to_session` cancels it), so a card's run does not
/// outlive its session either (security-review-fixes-2026-10-12.md SE-31).
///
/// For work that only waits on a program or a server. A change of the
/// user's files is not put here: dropped half way, it would be left half
/// made (chat-stop-and-follow-2026-10-30.md CS1).
pub(super) async fn unless_turn_stopped<T>(
    work: impl std::future::Future<Output = Result<T, ToolError>>,
) -> Result<T, ToolError> {
    if turn_stopped() {
        return Err(stopped_error());
    }
    tokio::select! {
        biased;
        _ = until_turn_stopped() => Err(stopped_error()),
        outcome = work => match outcome {
            // A failure that comes after the stop is the stop's: what it did
            // (a child's loop that ended at it).
            Err(_) if turn_stopped() => Err(stopped_error()),
            outcome => outcome,
        },
    }
}

/// The rows one turn owns, handed from the start of the turn to its end.
#[derive(Debug, Clone)]
pub(super) struct TurnRecord {
    pub session_id: String,
    /// The assistant row to fill in when the turn ends.
    pub assistant_message_id: String,
    /// The user row this turn opened with. The prompt's history stops just
    /// before it, because the loop appends the current message itself.
    pub user_seq: i64,
    /// Set when the assistant row already had text: a continuation after an
    /// approved operation appends to the same bubble rather than opening a
    /// new one, which is what the UI draws.
    pub appending: bool,
    /// The automatic title this turn gave the conversation — set only on the
    /// first message, which is the one turn an LLM title may follow.
    pub auto_title: Option<String>,
}

/// The first line of the first user message, as the conversation's name.
///
/// Deterministic on purpose: an LLM-written title is a separate, optional
/// thing, and this one has to exist the moment the message is sent.
fn auto_title(text: &str) -> String {
    let line = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let title: String = line.chars().take(40).collect();
    if title.chars().count() < line.chars().count() {
        format!("{title}…")
    } else {
        title
    }
}

/// The bytes behind an attachment, however the client encoded them.
fn attachment_bytes(att: &ChatAttachment) -> Option<Vec<u8>> {
    if let Some(content) = att.content.as_ref() {
        return Some(content.as_bytes().to_vec());
    }
    let payload = att.data.as_deref()?;
    if let Some((_, bytes)) = parse_data_url(payload) {
        return Some(bytes);
    }
    BASE64_STANDARD.decode(payload.as_bytes()).ok()
}

/// Which of the three stored kinds an attachment is. The column is CHECKed,
/// so an unknown `kind` from the client cannot reach it.
fn attachment_kind(att: &ChatAttachment) -> &'static str {
    if is_image_attachment(att) {
        "image"
    } else if is_text_attachment(att) {
        "text"
    } else {
        "document"
    }
}

/// Write one attachment's bytes into every pool that has a directory for the
/// session. Returns false when nothing could be written.
pub(super) async fn write_attachment_bytes(
    state: &ChatContext,
    session_id: &str,
    attachment_id: &str,
    bytes: &[u8],
) -> bool {
    let mut written = false;
    for path in state
        .storage
        .ai_chat_attachment_paths(session_id, attachment_id)
    {
        if let Some(parent) = path.parent() {
            // Under the free-space floor like every write of a user's bytes
            // (SE-58): a pool's disk is measured where this lands, and an
            // attachment the disk has no room for is not written.
            let mut floor = match DiskFloor::enter_at(parent.to_path_buf(), bytes.len() as u64) {
                Ok(floor) => floor,
                Err(reason) => {
                    tracing::warn!(?path, %reason, "AI chat: an attachment was not written");
                    continue;
                }
            };
            if floor.wrote(bytes.len() as u64).is_err() || fs::create_dir_all(parent).await.is_err() {
                continue;
            }
        }
        match fs::write(&path, bytes).await {
            Ok(()) => written = true,
            Err(error) => {
                tracing::warn!(?path, %error, "AI chat: writing an attachment failed");
            }
        }
    }
    written
}

async fn record_attachments(
    state: &ChatContext,
    uid: u32,
    session_id: &str,
    message_id: &str,
    request: &ChatRequest,
    ids: &[String],
    camera_words: Option<&str>,
) -> Option<String> {
    // At most one shared camera frame is taken (as the model reads it), and
    // its row is the marker only: no bytes, no file, no preview.
    let mut live_marked = false;
    let mut marker_id = None;
    for (position, att) in request.attachments.iter().enumerate() {
        if att.live {
            if !live_marked && is_image_attachment(att) {
                live_marked = true;
                match state.ai_chat_store.add_attachment(
                    message_id,
                    position as i64,
                    "text",
                    "camera-frame",
                    CAMERA_FRAME_MIME,
                    0,
                    false,
                    // The words the model read of it: shown in the bubble,
                    // and what the user can delete.
                    camera_words,
                ) {
                    Ok(id) => marker_id = Some(id),
                    Err(error) => tracing::warn!(%error, "AI chat: recording the camera frame's marker failed"),
                }
            }
            continue;
        }
        if let Some(upload_id) = att.upload_id.as_deref().map(str::trim).filter(|id| !id.is_empty()) {
            if !file_staged_upload(state, uid, session_id, message_id, position as i64, upload_id)
                .await
            {
                tracing::warn!(upload_id, "AI chat: a staged upload named by the request was not found");
            }
            continue;
        }
        let Some(bytes) = attachment_bytes(att) else {
            continue;
        };
        let preview = if is_text_attachment(att) {
            att.content.as_deref().map(|text| {
                text.chars()
                    .take(MAX_ATTACHMENT_PREVIEW_CHARS)
                    .collect::<String>()
            })
        } else {
            None
        };
        // Under the id the prompt told the model (`plan_attachment_ids`).
        let planned = ids.get(position).filter(|id| !id.is_empty()).cloned().unwrap_or_else(|| Uuid::new_v4().to_string());
        let attachment_id = match state.ai_chat_store.add_attachment_as(
            &planned,
            message_id,
            position as i64,
            attachment_kind(att),
            &att.name,
            &att.mime,
            bytes.len() as i64,
            att.truncated.unwrap_or(false),
            preview.as_deref(),
        ) {
            Ok(id) => id,
            Err(error) => {
                tracing::warn!(%error, "AI chat: recording an attachment failed");
                continue;
            }
        };
        if !write_attachment_bytes(state, session_id, &attachment_id, &bytes).await {
            // The row would then point at nothing; better no row at all.
            tracing::warn!(attachment_id, "AI chat: attachment bytes went nowhere");
        }
    }
    marker_id
}

/// Open the turn: the user's message, the follow-up that resumed it, and the
/// empty assistant row the answer lands in.
///
/// Returns `None` when there is no session to write to — the turn then runs
/// exactly as before, just without a record of it.
pub(super) async fn begin_turn(
    state: &ChatContext,
    uid: u32,
    request: &ChatRequest,
    effective_prompt: &str,
    followup_system: Option<&str>,
    attachment_ids: &[String],
    camera_words: Option<&str>,
    row_id: &str,
    tx: &mpsc::Sender<Value>,
) -> Option<TurnRecord> {
    let session_id = request.session_id.as_deref()?.trim().to_string();
    if session_id.is_empty() {
        return None;
    }
    let store = &state.ai_chat_store;
    if store.get_session(&session_id, uid).ok().flatten().is_none() {
        tracing::warn!(session_id, uid, "AI chat: turn for an unknown session");
        return None;
    }

    let first_message = !store.has_visible_messages(&session_id).unwrap_or(true);

    // A continuation after an approved operation appends to the assistant
    // bubble that asked for the approval, so the UI and the stored
    // conversation agree on where the turn ended.
    let continuing = request.hidden_user_message;
    let existing_assistant = if continuing {
        store
            .list_messages(&session_id)
            .ok()
            .and_then(|messages| messages.into_iter().rev().find(|m| !m.hidden))
            .filter(|m| m.role == MessageRole::Assistant)
    } else {
        None
    };

    // The server's own sentence for an answered card: nothing the client
    // sent, and no result, is stored as `system` (SC-56).
    if let Some(followup) = followup_system.map(str::trim).filter(|text| !text.is_empty()) {
        if let Err(error) = store.append_message(
            &session_id,
            uid,
            MessageRole::System,
            followup,
            None,
            MessageStatus::Complete,
            true,
        ) {
            tracing::warn!(%error, "AI chat: recording the operation follow-up failed");
        }
    }

    let (user_seq, camera_marker) = match store.append_message(
        &session_id,
        uid,
        MessageRole::User,
        &request.text,
        Some(effective_prompt),
        MessageStatus::Complete,
        request.hidden_user_message,
    ) {
        Ok((message_id, seq)) => {
            let marker = record_attachments(state, uid, &session_id, &message_id, request, attachment_ids, camera_words).await;
            (seq, marker)
        }
        Err(error) => {
            tracing::warn!(%error, "AI chat: recording the user message failed");
            return None;
        }
    };

    let mut title: Option<String> = None;
    if first_message && !request.hidden_user_message {
        let candidate = auto_title(&request.text);
        if !candidate.is_empty() {
            if let Err(error) = store.set_auto_title(&session_id, uid, &candidate) {
                tracing::warn!(%error, "AI chat: naming the conversation failed");
            } else {
                title = Some(candidate);
            }
        }
    }

    let (assistant_message_id, assistant_seq, appending) = match existing_assistant {
        Some(message) => (message.id, message.seq, true),
        None => match store.append_message(
            &session_id,
            uid,
            MessageRole::Assistant,
            "",
            None,
            MessageStatus::Streaming,
            false,
        ) {
            Ok((id, seq)) => (id, seq, false),
            Err(error) => {
                tracing::warn!(%error, "AI chat: opening the assistant message failed");
                return None;
            }
        },
    };

    // The row that answers goes on the message as the turn opens it, so a
    // turn that is cut off still says who it was, and the next turn on a
    // bundle goes on with that row (`llm_bundles::choose_member`).
    if let Err(error) = store.set_message_row(&assistant_message_id, row_id) {
        tracing::warn!(%error, "AI chat: recording the answering row failed");
    }

    // The client needs the row numbers to edit or retry a message it has
    // only just sent, without refetching the conversation.
    let mut fields = vec![
        ("session_id".to_string(), Value::String(session_id.clone())),
        ("user_seq".to_string(), Value::Number(user_seq.into())),
        (
            "assistant_seq".to_string(),
            Value::Number(assistant_seq.into()),
        ),
        ("row_id".to_string(), Value::String(row_id.to_string())),
    ];
    if let Some(title) = title.as_ref() {
        fields.push(("title".to_string(), Value::String(title.clone())));
    }
    // The words the frame showed, under the marker's id: the bubble shows
    // them and can delete them (chat-camera-text-2026-10-30.md).
    if let (Some(id), Some(words)) = (camera_marker, camera_words) {
        fields.push(("camera".to_string(), json!({"id": id, "words": words})));
    }
    let _ = tx.send(json_event("session", fields)).await;

    Some(TurnRecord {
        session_id,
        assistant_message_id,
        user_seq,
        appending,
        auto_title: title,
    })
}

// ---------------------------------------------------------------------------
// A short name from the model, after the first answer
// ---------------------------------------------------------------------------

/// `AI_CHAT_LLM_TITLES`: after a conversation's first answer, ask the same
/// model for a short title. Off by default — it is one more request on the
/// GPU the answer just used, and the automatic title already exists.
fn llm_titles_enabled() -> bool {
    crate::common::env::env_opt_in("AI_CHAT_LLM_TITLES")
}

/// The answer is already on screen; this only holds back the "done". A model
/// that cannot name a conversation in this long is not going to.
const LLM_TITLE_TIMEOUT: Duration = Duration::from_secs(12);

/// What is asked for is 12 characters; a little over is still a title, a
/// sentence is not.
const LLM_TITLE_MAX_CHARS: usize = 24;

/// How much of the question and the answer the naming request carries.
const LLM_TITLE_CONTEXT_CHARS: usize = 400;

const LLM_TITLE_INSTRUCTION: &str = "あなたは会話に短いタイトルを付ける係です。\
次の質問と回答の内容を表すタイトルを、質問と同じ言語で 12 文字以内で 1 つだけ書いてください。\
タイトルだけを 1 行で返し、引用符・句点・説明は付けないでください。";

/// The model's reply as a title, or `None` when it is not one.
///
/// Models wrap the answer in quotes, prefix it with "タイトル:", or add a
/// trailing full stop; all of that goes. What is left has to be one short
/// line — anything longer is a model that did not follow the instruction,
/// and the automatic title stays.
fn clean_llm_title(reply: &str) -> Option<String> {
    let line = reply.lines().map(str::trim).find(|line| !line.is_empty())?;
    let mut title = line.to_string();
    for prefix in ["タイトル:", "タイトル：", "Title:", "title:"] {
        if let Some(rest) = title.strip_prefix(prefix) {
            title = rest.trim().to_string();
        }
    }
    let quotes: &[char] = &['"', '\'', '「', '」', '『', '』', '“', '”', '*', '#', '`'];
    let title = title
        .trim_matches(|ch: char| quotes.contains(&ch) || ch.is_whitespace())
        .trim_end_matches(['。', '.', '．'])
        .trim()
        .to_string();
    let length = title.chars().count();
    (length > 0 && length <= LLM_TITLE_MAX_CHARS).then_some(title)
}

fn clip_chars(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
}

/// Rename a conversation after its first answer, when that is turned on.
///
/// Runs before the turn's "done" so the new title reaches the client on the
/// same stream (it stops reading at "done"). Every failure — the setting is
/// off, the model is slow, the reply is not a title, the user renamed the
/// conversation meanwhile — leaves the automatic title as it is.
pub(super) async fn name_first_turn(
    state: &ChatContext,
    uid: u32,
    record: Option<&TurnRecord>,
    client: &crate::common::llm::LlmClient,
    question: &str,
    answer: &str,
    tx: &mpsc::Sender<Value>,
) {
    let Some(record) = record else {
        return;
    };
    let Some(auto_title) = record.auto_title.as_deref() else {
        return;
    };
    if !llm_titles_enabled() || answer.trim().is_empty() {
        return;
    }
    let messages = vec![
        json!({"role": "system", "content": LLM_TITLE_INSTRUCTION}),
        json!({
            "role": "user",
            "content": format!(
                "質問:\n{}\n\n回答:\n{}",
                clip_chars(question.trim(), LLM_TITLE_CONTEXT_CHARS),
                clip_chars(answer.trim(), LLM_TITLE_CONTEXT_CHARS),
            ),
        }),
    ];
    // A title needs no thought: off where the model can stop, the least
    // where it cannot (chat-features-2026-10-22.md T, decision 11).
    let client = client.clone().with_thinking(crate::common::thinking::ThinkingAsk::Least);
    let reply = match tokio::time::timeout(
        LLM_TITLE_TIMEOUT,
        chat_once(state, &client, uid, messages, None, false, None, None),
    )
    .await
    {
        Ok(Ok(reply)) => reply,
        Ok(Err(error)) => {
            tracing::debug!(%error, "AI chat: the model could not name the conversation");
            return;
        }
        Err(_) => {
            tracing::debug!("AI chat: naming the conversation timed out");
            return;
        }
    };
    let Some(title) = clean_llm_title(&reply.content) else {
        return;
    };
    match state
        .ai_chat_store
        .replace_auto_title(&record.session_id, uid, auto_title, &title)
    {
        Ok(true) => {
            let _ = tx
                .send(json_event(
                    "session",
                    vec![
                        ("session_id".to_string(), Value::String(record.session_id.clone())),
                        ("title".to_string(), Value::String(title)),
                    ],
                ))
                .await;
        }
        Ok(false) => {}
        Err(error) => tracing::warn!(%error, "AI chat: saving the model's title failed"),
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
fn fit_history(entries: Vec<PromptEntry>, budget: Option<usize>) -> Vec<PromptEntry> {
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
    while kept
        .first()
        .is_some_and(|entry| entry.role == MessageRole::Assistant)
    {
        kept.remove(0);
    }
    kept
}

/// The turns before this one, as prompt messages.
///
/// `before_seq` is the row the loop is about to send itself, so the current
/// message is not handed to the model twice. `AI_CHAT_HISTORY_MESSAGES` is
/// the most it reads; of those it keeps the newest that fit what the window
/// has left once `fixed_tokens` are in (see [`history_budget`]).
pub(super) fn load_history(
    state: &ChatContext,
    session_id: &str,
    before_seq: i64,
    window: Option<u64>,
    fixed_tokens: usize,
) -> Vec<Value> {
    let limit = chat_history_messages();
    match state
        .ai_chat_store
        .history_for_prompt(session_id, before_seq, limit)
    {
        Ok(entries) => {
            let read = entries.len();
            let budget = history_budget(window, fixed_tokens);
            let kept = fit_history(entries, budget);
            if kept.len() < read {
                tracing::debug!(
                    session_id,
                    read,
                    kept = kept.len(),
                    ?window,
                    fixed_tokens,
                    ?budget,
                    "AI chat: history trimmed to the window"
                );
            }
            kept.into_iter()
                .map(|entry| json!({"role": entry.role.as_str(), "content": entry.content}))
                .collect()
        }
        Err(error) => {
            tracing::warn!(%error, "AI chat: reading the conversation history failed");
            Vec::new()
        }
    }
}

/// A JSON array column, or `None` when there is nothing in it.
fn array_column(items: &[Value]) -> Option<Value> {
    if items.is_empty() {
        None
    } else {
        Some(Value::Array(items.to_vec()))
    }
}

/// Close the turn: the answer, everything the UI redraws with it, and the
/// window accounting the composer's gauge restores from.
pub(super) fn finish_turn(
    state: &ChatContext,
    record: &TurnRecord,
    ctx: &ChatSessionState,
    final_reply: &str,
    final_thinking: &str,
    status: MessageStatus,
) {
    let store = &state.ai_chat_store;
    let mut completion = MessageCompletion {
        content: final_reply.to_string(),
        thinking: Some(final_thinking.to_string()),
        thinking_summary: None,
        tool_trace: array_column(&ctx.tool_trace),
        sources: array_column(&ctx.sources),
        presented_files: array_column(&ctx.presented_files),
        todos: array_column(&ctx.todos),
        status: Some(status),
    };
    if record.appending {
        completion = merge_with_existing(store, &record.assistant_message_id, completion);
    }
    if let Err(error) = store.finish_message(&record.assistant_message_id, &completion) {
        tracing::warn!(%error, "AI chat: closing the assistant message failed");
    }
    // What this turn read goes on the conversation for the turns after it.
    if ctx.has_read {
        mark_conversation_read(state, &record.session_id);
    }
    if let Some(usage) = ctx.context_usage {
        if let Err(error) = store.set_context_usage(
            &record.session_id,
            Some(usage.prompt_tokens as i64),
            usage.context_length.map(|length| length as i64),
        ) {
            tracing::warn!(%error, "AI chat: recording the window usage failed");
        }
    }
}

/// Record that the conversation has read something (SD-65). A failed write is
/// logged and nothing more: the turn's own flag still holds for the turn.
pub(super) fn mark_conversation_read(state: &ChatContext, session_id: &str) {
    if let Err(error) = state.ai_chat_store.mark_session_read(session_id) {
        tracing::warn!(%error, "AI chat: recording that the conversation read something failed");
    }
}

/// How an approval card was answered, for its line in the record.
pub(super) enum CardOutcome<'a> {
    /// Ran: what `POST /ai/operations/execute` answered.
    Executed(&'a Value),
    /// Failed to run; the card waits again.
    Failed(&'a str),
    Rejected,
    /// A question answered on its card: the answers as the model got them.
    Answered(&'a Value),
    /// A question gone past with a message from the composer.
    Skipped,
}

/// The first of `values` that is a list.
fn first_list<'a>(values: impl IntoIterator<Item = Option<&'a Value>>) -> Option<&'a Value> {
    values.into_iter().flatten().find(|value| value.is_array())
}

/// Writes how a card was answered into its line in the conversation's
/// record, the fields the screen that clicked puts on it
/// (`useOperationApprovals`): a reload or another tab drew the card waiting
/// again, and its button answered 409 (chat-ui-feedback-2026-10-29.md U3b).
/// A card in no conversation, or no longer in it, is left alone.
pub(super) fn record_card_outcome(state: &ChatContext, session_id: Option<&str>, operation_id: &str, outcome: CardOutcome<'_>) {
    let Some(session_id) = session_id.filter(|id| !id.is_empty()) else {
        return;
    };
    let settled = state.ai_chat_store.settle_trace_card(session_id, operation_id, |card| match outcome {
        CardOutcome::Executed(answer) => {
            let meta_result = answer.get("meta").and_then(|meta| meta.get("operation_result")).filter(|value| value.is_object());
            let result = meta_result
                .or_else(|| answer.get("operation_result").filter(|value| value.is_object()))
                .unwrap_or(answer);
            let jobs = first_list([answer.get("jobs"), result.get("jobs")]).filter(|jobs| jobs.as_array().is_some_and(|list| !list.is_empty()));
            let uploaded = first_list([answer.get("uploaded"), result.get("uploaded")]).filter(|list| list.as_array().is_some_and(|list| !list.is_empty()));
            let uploaded_count = answer
                .get("uploaded_count")
                .or_else(|| result.get("uploaded_count"))
                .and_then(Value::as_u64)
                .or_else(|| uploaded.and_then(Value::as_array).map(|list| list.len() as u64));
            // The first job is the one the line follows (an upscale's progress).
            if let Some(job) = jobs.and_then(|jobs| jobs.get(0)) {
                if let Some(id) = field_str(job, "job_id") {
                    card.insert("job_id".into(), Value::from(id));
                }
                if let Some(name) = field_str(job, "output_name") {
                    card.insert("output_filename".into(), Value::from(name));
                }
                if let Some(save) = job.get("save_to_storage").and_then(Value::as_bool) {
                    card.insert("save_to_storage".into(), Value::from(save));
                }
            }
            if let Some(jobs) = jobs {
                card.insert("jobs".into(), jobs.clone());
            }
            if let Some(uploaded) = uploaded {
                card.insert("uploaded".into(), uploaded.clone());
            }
            if let Some(count) = uploaded_count {
                card.insert("uploaded_count".into(), Value::from(count));
            }
            // The files the card made in the conversation (an MCP result's
            // pictures and sounds): a reload draws them under the card.
            if let Some(generated) = answer.get("generated").filter(|list| list.as_array().is_some_and(|list| !list.is_empty())) {
                card.insert("generated".into(), generated.clone());
            }
            if let Some(summary) = field_str(answer, "context") {
                card.insert("operation_summary".into(), Value::from(summary));
            }
            card.insert("operation_result".into(), result.clone());
            card.insert("operation_status".into(), Value::from("executed"));
            card.remove("operation_error");
            card.remove("pending_operation");
        }
        CardOutcome::Failed(error) => {
            card.insert("operation_status".into(), Value::from("error"));
            card.insert("operation_error".into(), Value::from(error));
        }
        CardOutcome::Rejected => {
            card.insert("operation_status".into(), Value::from("rejected"));
        }
        CardOutcome::Answered(answers) => {
            card.insert("operation_status".into(), Value::from("answered"));
            card.insert("question_answers".into(), answers.clone());
        }
        CardOutcome::Skipped => {
            card.insert("operation_status".into(), Value::from("skipped"));
        }
    });
    if let Err(error) = settled {
        tracing::warn!(%error, operation_id, "AI chat: writing a card's outcome into the conversation failed");
    }
}

/// Fold this turn into the assistant row it is continuing.
fn merge_with_existing(
    store: &crate::stores::ai_chat_store::AiChatStore,
    message_id: &str,
    mut completion: MessageCompletion,
) -> MessageCompletion {
    let Some(existing) = load_message(store, message_id) else {
        return completion;
    };
    if !existing.content.trim().is_empty() {
        completion.content = if completion.content.trim().is_empty() {
            existing.content
        } else {
            format!("{}\n{}", existing.content.trim_end(), completion.content)
        };
    }
    // The row has only the start of the earlier thinking; its length is
    // what it was in all.
    let earlier = existing.thinking.as_deref().is_some_and(|text| !text.trim().is_empty());
    let next = completion.thinking.as_deref().filter(|text| !text.trim().is_empty());
    completion.thinking_summary = match (earlier, next) {
        (true, Some(next)) => Some(ThinkingSummary {
            chars: existing.thinking_chars + 1 + next.chars().count() as i64,
            tail: thinking_tail(next),
        }),
        (true, None) => Some(ThinkingSummary { chars: existing.thinking_chars, tail: existing.thinking_tail.clone() }),
        (false, _) => None,
    };
    completion.thinking = join_text(existing.thinking, completion.thinking);
    completion.tool_trace = concat_arrays(existing.tool_trace, completion.tool_trace);
    completion.sources = concat_arrays(existing.sources, completion.sources);
    completion.presented_files = concat_arrays(existing.presented_files, completion.presented_files);
    // The checklist is a snapshot, not a log: the newest one wins.
    completion.todos = completion.todos.or(existing.todos);
    completion
}

fn load_message(
    store: &crate::stores::ai_chat_store::AiChatStore,
    message_id: &str,
) -> Option<ChatMessage> {
    store.get_message(message_id).ok().flatten()
}

fn join_text(existing: Option<String>, next: Option<String>) -> Option<String> {
    let existing = existing.filter(|text| !text.trim().is_empty());
    let next = next.filter(|text| !text.trim().is_empty());
    match (existing, next) {
        (Some(a), Some(b)) => Some(format!("{a}\n{b}")),
        (Some(a), None) => Some(a),
        (None, next) => next,
    }
}

fn concat_arrays(existing: Option<Value>, next: Option<Value>) -> Option<Value> {
    let mut items = match existing {
        Some(Value::Array(items)) => items,
        _ => Vec::new(),
    };
    if let Some(Value::Array(more)) = next {
        items.extend(more);
    }
    if items.is_empty() {
        None
    } else {
        Some(Value::Array(items))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// chat-ui-feedback-2026-10-29.md U3b: a card run on a click is written
    /// into the record as the clicking screen drew it, and a reload finds it
    /// done; a rejected one says so and keeps what it asked.
    #[test]
    fn a_cards_outcome_reaches_the_record() {
        use crate::stores::ai_chat_store::{MessageCompletion, MessageRole, MessageStatus};
        let state = crate::api::test_support::test_chat();
        let store = &state.ai_chat_store;
        let session = store.create_session(1000, None, None).unwrap();
        let (id, _) = store
            .append_message(&session.id, 1000, MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
            .unwrap();
        let card = |operation_id: &str| json!({"type": "tool_result", "tool": "image_upscale", "pending_operation": {"operation_id": operation_id}});
        store
            .finish_message(&id, &MessageCompletion { tool_trace: Some(json!([card("op-run"), card("op-no"), card("op-bad")])), ..Default::default() })
            .unwrap();

        let answer = json!({
            "status": "executed",
            "context": "高解像度化を始めました",
            "jobs": [{"job_id": "j1", "output_name": "a_x4.png", "save_to_storage": true}],
            "uploaded": [{"path": "/pics/a_x4.png", "filename": "a_x4.png"}],
            // What an MCP call put in the conversation (ai-router-2026-11-01.md A6).
            "generated": [{"id": "f1", "name": "mcp-image-1.jpg", "mime": "image/jpeg", "size": 3, "kind": "image"}],
        });
        record_card_outcome(&state, Some(&session.id), "op-run", CardOutcome::Executed(&answer));
        record_card_outcome(&state, Some(&session.id), "op-no", CardOutcome::Rejected);
        record_card_outcome(&state, Some(&session.id), "op-bad", CardOutcome::Failed("できませんでした"));
        record_card_outcome(&state, None, "op-bad", CardOutcome::Rejected);

        let trace = store.get_message(&id).unwrap().unwrap().tool_trace.unwrap();
        let run = &trace[0];
        assert_eq!(run["operation_status"], "executed");
        assert!(run.get("pending_operation").is_none(), "{run}");
        assert_eq!(run["operation_summary"], "高解像度化を始めました");
        assert_eq!((run["job_id"].as_str(), run["output_filename"].as_str()), (Some("j1"), Some("a_x4.png")));
        assert_eq!(run["save_to_storage"], true);
        assert_eq!(run["uploaded_count"], 1);
        assert_eq!(run["generated"][0]["name"], "mcp-image-1.jpg", "a reload draws the card's files");
        assert!(trace[1].get("generated").is_none());
        assert_eq!(run["operation_result"]["status"], "executed");
        assert_eq!(trace[1]["operation_status"], "rejected");
        assert_eq!(trace[1]["pending_operation"]["operation_id"], "op-no");
        assert_eq!((trace[2]["operation_status"].as_str(), trace[2]["operation_error"].as_str()), (Some("error"), Some("できませんでした")));
        assert_eq!(trace[2]["pending_operation"]["operation_id"], "op-bad", "a failed card waits again");
    }

    #[test]
    fn a_title_is_the_first_line_of_the_first_message() {
        assert_eq!(auto_title("  これは何ですか\n続き  "), "これは何ですか");
        assert_eq!(auto_title("\n\nhello"), "hello");
        assert_eq!(auto_title("   "), "");
    }

    #[test]
    fn a_long_first_line_is_cut_with_an_ellipsis() {
        let title = auto_title(&"あ".repeat(60));
        assert_eq!(title.chars().count(), 41);
        assert!(title.ends_with('…'));
    }

    fn entry(role: MessageRole, text: &str) -> PromptEntry {
        PromptEntry {
            role,
            content: text.to_string(),
        }
    }

    #[test]
    fn the_history_keeps_the_newest_turns_that_fit_and_starts_on_a_question() {
        let entries = vec![
            entry(MessageRole::User, &"あ".repeat(100)),       // 100 tokens
            entry(MessageRole::Assistant, &"い".repeat(100)),  // 100
            entry(MessageRole::User, &"う".repeat(100)),       // 100
            entry(MessageRole::Assistant, &"え".repeat(100)),  // 100
        ];
        // Room for three: the oldest question goes, and the answer to it
        // would open the history, so it goes too.
        let kept = fit_history(entries.clone(), Some(320));
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].role, MessageRole::User);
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

    #[test]
    fn a_model_title_loses_its_quotes_prefix_and_full_stop() {
        assert_eq!(clean_llm_title("「京都の紅葉めぐり」").as_deref(), Some("京都の紅葉めぐり"));
        assert_eq!(clean_llm_title("タイトル: Rust の所有権。\n").as_deref(), Some("Rust の所有権"));
        assert_eq!(clean_llm_title("\n\n\"Trip plan\"").as_deref(), Some("Trip plan"));
        assert_eq!(clean_llm_title("**写真の整理**").as_deref(), Some("写真の整理"));
    }

    #[test]
    fn a_reply_that_is_not_a_title_keeps_the_automatic_one() {
        assert_eq!(clean_llm_title(""), None);
        assert_eq!(clean_llm_title("「」"), None);
        assert_eq!(
            clean_llm_title("この会話は京都の紅葉の見頃と、おすすめの寺院の回り方についての相談です。"),
            None
        );
    }

    #[test]
    fn continuing_a_turn_concatenates_its_trace_onto_the_previous_one() {
        let merged = concat_arrays(Some(json!([1, 2])), Some(json!([3])));
        assert_eq!(merged, Some(json!([1, 2, 3])));
        assert_eq!(concat_arrays(None, Some(json!([3]))), Some(json!([3])));
        assert_eq!(concat_arrays(Some(json!([1])), None), Some(json!([1])));
        assert_eq!(concat_arrays(None, None), None);
    }
}

#[cfg(test)]
mod turn_guard_tests {
    use super::*;

    #[test]
    fn a_conversation_answers_one_turn_at_a_time() {
        let turns = ActiveTurns::default();
        let first = SessionTurnGuard::acquire(&turns, Some("session-a"), 1000).expect("first turn");
        assert!(SessionTurnGuard::acquire(&turns, Some("session-a"), 1000).is_none());
        // A different conversation is unaffected.
        assert!(SessionTurnGuard::acquire(&turns, Some("session-b"), 1000).is_some());
        drop(first);
        assert!(SessionTurnGuard::acquire(&turns, Some("session-a"), 1000).is_some());
    }

    #[test]
    fn a_request_without_a_conversation_takes_no_lock() {
        let turns = ActiveTurns::default();
        assert!(SessionTurnGuard::acquire(&turns, None, 1000).is_some());
        assert!(SessionTurnGuard::acquire(&turns, None, 1000).is_some());
        assert!(SessionTurnGuard::acquire(&turns, Some("   "), 1000).is_some());
    }

    /// ai-router-2026-11-01.md A3: turns are counted in all and for each
    /// user, with or without a conversation, and a card's run is not one;
    /// a turn that ends (or is dropped) leaves its place.
    #[test]
    fn turns_are_limited_in_all_and_for_one_user() {
        let turns = ActiveTurns::default();
        let limits = TurnLimits { total: Some(4), per_user: Some(2) };
        let take = |session: Option<&str>, uid| SessionTurnGuard::acquire_within(&turns, session, uid, limits);
        let first = take(Some("a"), 1000).unwrap();
        let _second = take(None, 1000).unwrap();
        assert_eq!(take(Some("c"), 1000).err(), Some(TurnBusy::User), "a third of one user's");
        assert_eq!(take(Some("a"), 1001).err(), Some(TurnBusy::Conversation), "a conversation answers one at a time, whoever asks");
        let _third = take(Some("d"), 1001).unwrap();
        let _fourth = take(None, 1002).unwrap();
        assert_eq!(take(Some("e"), 1003).err(), Some(TurnBusy::Everyone), "the chat's own limit");
        // A card's run is listed, and is not counted.
        let card = SessionTurnGuard::acquire_operation(&turns, "op-1", 1003).unwrap();
        drop(first);
        let again = take(Some("e"), 1003).unwrap();
        assert!(take(Some("f"), 1003).is_err());
        drop((card, again));
        // No limit: 0 in the settings.
        let none = TurnLimits::of(&crate::common::settings::Settings { ai_chat_max_turns: 0, ai_chat_max_turns_per_user: 0, ..Default::default() });
        assert_eq!(none, TurnLimits::default());
        let some = TurnLimits::of(&Default::default());
        assert_eq!((some.total, some.per_user), (Some(16), Some(3)), "the defaults");
        let many: Vec<_> = (0..40).map(|n| SessionTurnGuard::acquire_within(&turns, None, 2000 + n, TurnLimits::default()).unwrap()).collect();
        assert_eq!(many.len(), 40);
    }

    /// PA-194: the one who started a turn can stop it; anyone else is told
    /// there is nothing to stop, and so is a stop after the turn ended.
    #[tokio::test]
    async fn only_the_owner_stops_a_turn() {
        let turns = ActiveTurns::default();
        let turn = SessionTurnGuard::acquire(&turns, Some("session-stop"), 1000).unwrap();
        let stop = turn.stop_token();
        assert!(!turns.stop("session-stop", 1001));
        assert!(!stop.is_cancelled());
        assert!(turns.stop("session-stop", 1000));
        assert!(stop.is_cancelled());
        let seen = run_turn_stoppable(stop, async { turn_stopped() }).await;
        assert!(seen, "the turn's task sees the stop");
        assert!(!turn_stopped(), "outside a turn nothing is stopped");
        drop(turn);
        assert!(!turns.stop("session-stop", 1000));
    }

    /// SD-42: the turns that run as a user are found by the user, those of a
    /// request with no conversation too, and nobody else's is touched.
    #[test]
    fn the_turns_of_a_user_are_stopped_together() {
        let turns = ActiveTurns::default();
        let uid = 987_001;
        let in_conversation = SessionTurnGuard::acquire(&turns, Some("session-of-987001"), uid).unwrap();
        let without = SessionTurnGuard::acquire(&turns, None, uid).unwrap();
        let someone_else = SessionTurnGuard::acquire(&turns, Some("session-of-987002"), uid + 1).unwrap();
        assert_eq!(turns.stop_all_of(uid), 2);
        assert!(in_conversation.stop_token().is_cancelled() && without.stop_token().is_cancelled());
        assert!(!someone_else.stop_token().is_cancelled());
        assert_eq!(turns.stop_all_of(uid + 100), 0);
        // The key of a turn with no conversation is not one a request can name.
        assert!(!turns.stop("\0turn-without-conversation-0", uid) || without.stop_token().is_cancelled());
        drop(without);
        assert_eq!(turns.stop_all_of(uid), 1, "a finished turn is no longer listed");
    }

    /// CS1: the run of an approved card is listed under the card: its owner
    /// stops it by the id, anyone else cannot, and the same card is not run
    /// twice at once.
    #[tokio::test]
    async fn a_card_run_is_stopped_by_its_operation_id() {
        let turns = ActiveTurns::default();
        let run = SessionTurnGuard::acquire_operation(&turns, "op-1", 1000).unwrap();
        assert!(SessionTurnGuard::acquire_operation(&turns, "op-1", 1000).is_none(), "already running");
        assert!(SessionTurnGuard::acquire_operation(&turns, "op-2", 1000).is_some());
        assert!(!turns.stop_operation("op-1", 1001), "someone else's");
        assert!(!turns.stop_operation("", 1000));
        assert!(!run.stop_token().is_cancelled());
        assert!(turns.stop_operation(" op-1 ", 1000));
        assert!(run.stop_token().is_cancelled());
        // The conversation named like the card is not the card.
        assert!(!turns.stop("op-1", 1000) || run.stop_token().is_cancelled());
        // And it is found by its user, as any run is (SD-42).
        let other = SessionTurnGuard::acquire_operation(&turns, "op-3", 1002).unwrap();
        assert_eq!(turns.stop_all_of(1002), 1);
        assert!(other.stop_token().is_cancelled());
        drop(run);
        assert!(!turns.stop_operation("op-1", 1000), "a finished run is no longer listed");
    }

    fn pid_alive(pid: i32) -> bool {
        // A zombie is gone for this purpose: its program has been killed.
        std::fs::read_to_string(format!("/proc/{pid}/stat"))
            .map(|stat| !stat.rsplit(") ").next().unwrap_or("").starts_with('Z'))
            .unwrap_or(false)
    }

    /// CS1: a program that never ends by itself is killed, with its group, by
    /// the stop of the turn, and the call says it was stopped.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_stop_kills_the_program_a_call_waits_on() {
        let dir = std::env::temp_dir().join(format!("chat-stop-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let pid_file = dir.join("pid");
        let child_file = dir.join("child");
        let stop = tokio_util::sync::CancellationToken::new();
        let script = format!("echo $$ > {}; sleep 300 & echo $! > {}; wait", pid_file.display(), child_file.display());
        let work = run_turn_stoppable(stop.clone(), async move {
            unless_turn_stopped(async {
                let mut command = tokio::process::Command::new("sh");
                command.args(["-c", &script]);
                crate::common::process::run_capped(command, std::time::Duration::from_secs(300), 1024)
                    .await
                    .map(|_| ())
                    .map_err(|error| ToolError::from(error.to_string()))
            })
            .await
        });
        let task = tokio::spawn(work);
        let read_pid = |file: &std::path::Path| {
            std::fs::read_to_string(file).ok().and_then(|text| text.trim().parse::<i32>().ok())
        };
        let (mut leader, mut grandchild) = (None, None);
        for _ in 0..100 {
            (leader, grandchild) = (read_pid(&pid_file), read_pid(&child_file));
            if leader.is_some() && grandchild.is_some() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        let (leader, grandchild) = (leader.expect("the program started"), grandchild.expect("and its child"));
        assert!(pid_alive(leader) && pid_alive(grandchild));
        stop.cancel();
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(5), task)
            .await
            .expect("the call ended at the stop")
            .unwrap();
        assert_eq!(outcome.unwrap_err().message, super::super::runtime::STOPPED_TOOL_ERROR);
        for _ in 0..100 {
            if !pid_alive(leader) && !pid_alive(grandchild) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert!(!pid_alive(leader), "the program was killed");
        assert!(!pid_alive(grandchild), "and what it started");
        std::fs::remove_dir_all(&dir).ok();
    }

    /// CS1: a call that comes after the stop does not start.
    #[tokio::test]
    async fn a_call_after_the_stop_does_not_start() {
        let stop = tokio_util::sync::CancellationToken::new();
        stop.cancel();
        let started = std::sync::atomic::AtomicBool::new(false);
        let outcome = run_turn_stoppable(stop, unless_turn_stopped(async {
            started.store(true, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        }))
        .await;
        assert!(outcome.is_err() && !started.load(std::sync::atomic::Ordering::SeqCst));
        // Outside a turn nothing is stopped.
        assert!(unless_turn_stopped(async { Ok(1) }).await.is_ok());
    }

    /// SD-42: a turn started from a session is stopped the moment the session
    /// is not one any more, even if nobody called stop.
    #[tokio::test]
    async fn a_turn_stops_when_its_session_ends() {
        let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let session_alive: SessionAlive = {
            let alive = alive.clone();
            Arc::new(move || alive.load(std::sync::atomic::Ordering::SeqCst))
        };
        let stop = tokio_util::sync::CancellationToken::new();
        run_turn_bound(stop.clone(), Some(session_alive), async {
            assert!(!turn_stopped(), "the session holds");
            alive.store(false, std::sync::atomic::Ordering::SeqCst);
            assert!(turn_stopped(), "the session ended: the next step is not taken");
            tokio::time::timeout(std::time::Duration::from_secs(1), until_turn_stopped())
                .await
                .expect("a tool that is running is let go of");
        })
        .await;
        assert!(stop.is_cancelled());
        // No session to look at: only the stop flag counts.
        let plain = tokio_util::sync::CancellationToken::new();
        assert!(!run_turn_bound(plain, None, async { turn_stopped() }).await);
    }
}

#[cfg(test)]
mod camera_frame_tests {
    use super::*;

    fn picture(name: &str, bytes: &[u8], live: bool) -> ChatAttachment {
        ChatAttachment {
            kind: "image".to_string(),
            name: name.to_string(),
            mime: "image/jpeg".to_string(),
            size: bytes.len(),
            data: Some(format!("data:image/jpeg;base64,{}", BASE64_STANDARD.encode(bytes))),
            live,
            ..Default::default()
        }
    }

    /// chat-media-input-2026-10-24.md H2: a frame of the shared camera is
    /// never kept. The conversation gets a marker row with no bytes (and no
    /// file under the session's directory), only one frame of a request is
    /// marked, and a picture the user attached beside it is kept as usual.
    #[tokio::test]
    async fn a_shared_camera_frame_leaves_a_marker_and_no_bytes() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let session = state.ai_chat_store.create_session(1000, None, None).unwrap();
        let (message_id, _) = state
            .ai_chat_store
            .append_message(&session.id, 1000, MessageRole::User, "what is this?", None, MessageStatus::Complete, false)
            .unwrap();
        let request = ChatRequest {
            text: "what is this?".to_string(),
            attachments: vec![
                picture("camera-live.jpg", b"FRAME-ONE-BYTES", true),
                picture("photo.jpg", b"CHOSEN-PHOTO-BYTES", false),
                picture("camera-live.jpg", b"FRAME-TWO-BYTES", true),
            ],
            ..Default::default()
        };
        record_attachments(&state, 1000, &session.id, &message_id, &request, &super::attachments::plan_attachment_ids(&request), None).await;

        let rows = state.ai_chat_store.list_messages(&session.id).unwrap().remove(0).attachments;
        assert_eq!(rows.len(), 2, "the marker and the photo: {rows:?}");
        let marker = rows.iter().find(|row| row.mime == CAMERA_FRAME_MIME).unwrap();
        assert_eq!((marker.size, marker.preview.as_deref()), (0, None));
        let photo = rows.iter().find(|row| row.name == "photo.jpg").unwrap();
        assert_eq!(photo.size, b"CHOSEN-PHOTO-BYTES".len() as i64);

        // On disk: the photo's file, and nothing that holds a frame's bytes.
        let dir = pool.join("ai-chat-attachments").join(&session.id);
        let files: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|entry| entry.unwrap().path()).collect();
        assert_eq!(files.len(), 1, "{files:?}");
        for file in files {
            let bytes = std::fs::read(file).unwrap();
            assert!(!String::from_utf8_lossy(&bytes).contains("FRAME"));
        }
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// chat-files-2026-10-30.md: the prompt tells the model the id each file
    /// will have, before its row exists, and the rows are filed under them.
    /// A recording uploaded ahead keeps its upload's id; a camera frame has
    /// none.
    #[tokio::test]
    async fn the_files_are_filed_under_the_ids_the_prompt_told() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let session = state.ai_chat_store.create_session(1000, None, None).unwrap();
        let (message_id, _) = state
            .ai_chat_store
            .append_message(&session.id, 1000, MessageRole::User, "look", None, MessageStatus::Complete, false)
            .unwrap();
        let request = ChatRequest {
            text: "look".to_string(),
            attachments: vec![picture("camera.jpg", b"FRAME", true), picture("a.jpg", b"AAA", false), picture("b.jpg", b"BBB", false)],
            ..Default::default()
        };
        let ids = super::attachments::plan_attachment_ids(&request);
        assert_eq!(ids[0], "");
        assert!(!ids[1].is_empty() && ids[1] != ids[2]);
        let prompt = request_message_content(&request, &ChatAttachmentContext { text: String::new(), camera: None }, &ids);
        record_attachments(&state, 1000, &session.id, &message_id, &request, &ids, None).await;
        let rows = state.ai_chat_store.list_messages(&session.id).unwrap().remove(0).attachments;
        for (name, id) in [("a.jpg", &ids[1]), ("b.jpg", &ids[2])] {
            let row = rows.iter().find(|row| row.name == name).unwrap();
            assert_eq!(&row.id, id, "{name} is filed under the id it was told");
            assert!(prompt.contains(&format!("chat:{id}")), "the prompt names {name} by it: {prompt}");
        }
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// chat-camera-text-2026-10-30.md: the words a frame showed are kept
    /// beside its marker (for the bubble) and in what the next turn sends;
    /// deleting them takes both away. Another user cannot, and nobody can
    /// while a message of the conversation is being written.
    #[tokio::test]
    async fn the_words_of_a_camera_frame_can_be_deleted() {
        use crate::stores::ai_chat_store::CameraWordsRemoval;
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let session = state.ai_chat_store.create_session(1000, None, None).unwrap();
        let request = ChatRequest {
            text: "これは?".to_string(),
            attachments: vec![picture("camera-live.jpg", b"FRAME", true)],
            ..Default::default()
        };
        let context = ChatAttachmentContext { text: String::new(), camera: Some("机の上に赤いマグカップ".to_string()) };
        let prompt = request_message_content(&request, &context, &[String::new()]);
        assert!(prompt.contains("机の上に赤いマグカップ"), "{prompt}");
        let (message_id, _) = state
            .ai_chat_store
            .append_message(&session.id, 1000, MessageRole::User, "これは?", Some(&prompt), MessageStatus::Complete, false)
            .unwrap();
        record_attachments(&state, 1000, &session.id, &message_id, &request, &[String::new()], context.camera.as_deref()).await;
        let marker = state.ai_chat_store.list_messages(&session.id).unwrap().remove(0).attachments.remove(0);
        assert_eq!(marker.preview.as_deref(), Some("机の上に赤いマグカップ"));
        let remove = |uid: u32| {
            state.ai_chat_store.remove_camera_words(&marker.id, uid, CAMERA_FRAME_MIME, &super::attachments::without_camera_block).unwrap()
        };

        assert_eq!(remove(2000), CameraWordsRemoval::NotFound, "another user's");
        let (running, _) = state
            .ai_chat_store
            .append_message(&session.id, 1000, MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
            .unwrap();
        assert_eq!(remove(1000), CameraWordsRemoval::TurnRunning, "not while a turn is writing");
        assert_eq!(state.ai_chat_store.list_messages(&session.id).unwrap()[0].attachments[0].preview.as_deref(), Some("机の上に赤いマグカップ"));
        state.ai_chat_store.finish_message(&running, &Default::default()).unwrap();

        assert_eq!(remove(1000), CameraWordsRemoval::Removed);
        let after = state.ai_chat_store.list_messages(&session.id).unwrap().remove(0).attachments.remove(0);
        assert_eq!(after.preview, None);
        let sent = state.ai_chat_store.history_for_prompt(&session.id, 99, 10).unwrap();
        assert!(sent.iter().all(|entry| !entry.content.contains("マグカップ") && !entry.content.contains("カメラの映像")), "{sent:?}");
        assert!(sent[0].content.ends_with("ユーザー依頼:\nこれは?"), "{sent:?}");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// A frame that is not a picture is not taken at all.
    #[tokio::test]
    async fn a_shared_frame_that_is_not_a_picture_is_ignored() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let session = state.ai_chat_store.create_session(1000, None, None).unwrap();
        let (message_id, _) = state
            .ai_chat_store
            .append_message(&session.id, 1000, MessageRole::User, "hi", None, MessageStatus::Complete, false)
            .unwrap();
        let not_a_picture = ChatAttachment {
            kind: "document".to_string(),
            name: "notes.txt".to_string(),
            mime: "text/plain".to_string(),
            content: Some("secret".to_string()),
            live: true,
            ..Default::default()
        };
        let request = ChatRequest { text: "hi".to_string(), attachments: vec![not_a_picture], ..Default::default() };
        record_attachments(&state, 1000, &session.id, &message_id, &request, &super::attachments::plan_attachment_ids(&request), None).await;
        assert!(state.ai_chat_store.list_messages(&session.id).unwrap().remove(0).attachments.is_empty());
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod attachment_floor_tests {
    use super::*;

    /// SE-58: an attachment that came in a request's data URL is written
    /// under the free-space floor too (SC-40), in every pool.
    #[tokio::test]
    async fn an_attachment_keeps_the_disks_floor() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let path = pool.join("ai-chat-attachments/s/a");
        {
            let _floor = crate::common::disk_floor::FloorForTest::set(1 << 60);
            assert!(!write_attachment_bytes(&state, "s", "a", b"x").await);
            assert!(!path.exists());
        }
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        assert!(write_attachment_bytes(&state, "s", "a", b"x").await);
        assert_eq!(std::fs::read(&path).unwrap(), b"x");
        let _ = std::fs::remove_dir_all(&pool);
    }
}
