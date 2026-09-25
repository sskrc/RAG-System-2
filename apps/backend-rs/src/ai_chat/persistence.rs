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
use crate::stores::ai_chat_store::{
    ChatMessage, MessageCompletion, MessageRole, MAX_ATTACHMENT_PREVIEW_CHARS,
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

fn active_turns() -> &'static std::sync::Mutex<HashSet<String>> {
    static ACTIVE: OnceLock<std::sync::Mutex<HashSet<String>>> = OnceLock::new();
    ACTIVE.get_or_init(|| std::sync::Mutex::new(HashSet::new()))
}

/// Held for the length of a turn. Dropping it lets the conversation take the
/// next one, including when the task is cancelled.
pub struct SessionTurnGuard(Option<String>);

impl SessionTurnGuard {
    /// `None` when another turn of the same conversation is still running.
    /// A request with no session takes no lock: there is nothing to scramble.
    pub(super) fn acquire(session_id: Option<&str>) -> Option<Self> {
        let Some(session_id) = session_id.map(str::trim).filter(|id| !id.is_empty()) else {
            return Some(Self(None));
        };
        let mut active = active_turns().lock().ok()?;
        if !active.insert(session_id.to_string()) {
            return None;
        }
        Some(Self(Some(session_id.to_string())))
    }
}

impl Drop for SessionTurnGuard {
    fn drop(&mut self) {
        let Some(session_id) = self.0.as_ref() else {
            return;
        };
        if let Ok(mut active) = active_turns().lock() {
            active.remove(session_id);
        }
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
    let payload = att.data.as_deref().or(att.data_url.as_deref())?;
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
    state: &ApiState,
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
            if fs::create_dir_all(parent).await.is_err() {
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
    state: &ApiState,
    uid: u32,
    session_id: &str,
    message_id: &str,
    request: &ChatRequest,
) {
    for (position, att) in request.attachments.iter().enumerate() {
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
        let attachment_id = match state.ai_chat_store.add_attachment(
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
}

/// Open the turn: the user's message, the follow-up that resumed it, and the
/// empty assistant row the answer lands in.
///
/// Returns `None` when there is no session to write to — the turn then runs
/// exactly as before, just without a record of it.
pub(super) async fn begin_turn(
    state: &Arc<ApiState>,
    uid: u32,
    request: &ChatRequest,
    effective_prompt: &str,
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

    if let Some(followup) = request
        .system_followup
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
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

    let user_seq = match store.append_message(
        &session_id,
        uid,
        MessageRole::User,
        &request.text,
        Some(effective_prompt),
        MessageStatus::Complete,
        request.hidden_user_message,
    ) {
        Ok((message_id, seq)) => {
            record_attachments(state, uid, &session_id, &message_id, request).await;
            seq
        }
        Err(error) => {
            tracing::warn!(%error, "AI chat: recording the user message failed");
            return None;
        }
    };

    let mut title = None;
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

    // The client needs the row numbers to edit or retry a message it has
    // only just sent, without refetching the conversation.
    let mut fields = vec![
        ("session_id".to_string(), Value::String(session_id.clone())),
        ("user_seq".to_string(), Value::Number(user_seq.into())),
        (
            "assistant_seq".to_string(),
            Value::Number(assistant_seq.into()),
        ),
    ];
    if let Some(title) = title {
        fields.push(("title".to_string(), Value::String(title)));
    }
    let _ = tx.send(json_event("session", fields)).await;

    Some(TurnRecord {
        session_id,
        assistant_message_id,
        user_seq,
        appending,
    })
}

/// The turns before this one, as prompt messages.
///
/// `before_seq` is the row the loop is about to send itself, so the current
/// message is not handed to the model twice.
pub(super) fn load_history(state: &ApiState, session_id: &str, before_seq: i64) -> Vec<Value> {
    let limit = chat_history_messages();
    match state
        .ai_chat_store
        .history_for_prompt(session_id, before_seq, limit)
    {
        Ok(entries) => entries
            .into_iter()
            .map(|entry| json!({"role": entry.role.as_str(), "content": entry.content}))
            .collect(),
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
    state: &ApiState,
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
        let first = SessionTurnGuard::acquire(Some("session-a")).expect("first turn");
        assert!(SessionTurnGuard::acquire(Some("session-a")).is_none());
        // A different conversation is unaffected.
        assert!(SessionTurnGuard::acquire(Some("session-b")).is_some());
        drop(first);
        assert!(SessionTurnGuard::acquire(Some("session-a")).is_some());
    }

    #[test]
    fn a_request_without_a_conversation_takes_no_lock() {
        assert!(SessionTurnGuard::acquire(None).is_some());
        assert!(SessionTurnGuard::acquire(None).is_some());
        assert!(SessionTurnGuard::acquire(Some("   ")).is_some());
    }
}
