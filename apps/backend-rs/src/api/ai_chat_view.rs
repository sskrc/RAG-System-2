//! What opening a conversation sends, and what the page fetches when a
//! folded part of a message is opened (chat-history-light-2026-10-23.md).
//!
//! A long conversation used to come back whole: every answer's thinking (up
//! to 32,000 characters), the unsummarised tool results and the bodies of
//! the files its approval cards would write. Opening one of 30 turns sent
//! 10.7 MB, almost all of it folded away on the screen
//! (research chat-history-weight-2026-10-23.md). Now the opening answer is
//! the newest page of messages with the thinking's last line and the long
//! strings of the trace cut, and the rest comes from `details` when a
//! message's panel is opened.

use crate::api::error::AppError;
use crate::api::util::AuthUid;
use crate::api::ApiState;
use crate::stores::ai_chat_store::ChatMessage;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::Value;
use std::sync::Arc;

/// Messages one page holds: the opening one, and each one read above it.
pub const PAGE_MESSAGES: i64 = 50;
/// Characters a string of a trace item keeps in the opening answer.
pub const TRACE_STRING_CHARS: usize = 2_000;

pub use ai_host_contract::conversations::{MessageDetails, MessageView, SessionDetailResponse};

impl From<ChatMessage> for MessageView {
    fn from(message: ChatMessage) -> Self {
        Self {
            id: message.id,
            seq: message.seq,
            role: message.role,
            content: message.content,
            thinking_chars: message.thinking_chars,
            thinking_tail: message.thinking_tail,
            tool_trace: message.tool_trace.map(abridge_trace),
            sources: message.sources,
            presented_files: message.presented_files,
            todos: message.todos,
            status: message.status,
            created_at: message.created_at,
            updated_at: message.updated_at,
            row_id: message.row_id,
            generation: message.generation,
            attachments: message.attachments,
            versions: (!message.versions.is_empty()).then_some(message.versions),
        }
    }
}

#[derive(Debug, Default, Deserialize)]
pub struct SessionPageQuery {
    /// A message id: the page ends just before it.
    pub before: Option<String>,
    pub limit: Option<i64>,
}

/// The part of a message `details` answers with.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DetailPart {
    /// The thinking, as far as it was kept.
    Thinking,
    /// The trace with nothing cut (approval cards included).
    Trace,
}

#[derive(Debug, Deserialize)]
pub struct DetailQuery {
    pub part: DetailPart,
}

/// `trace` with every string longer than [`TRACE_STRING_CHARS`] cut to its
/// start. An item that lost text says so (`abridged: true`) and how many
/// characters it lost (`abridged_chars`); the page fetches the whole trace
/// when one is opened. An approval card's operation is cut like the rest:
/// approving it names only its `operation_id`, and the server runs what it
/// registered (`ai_chat_pending_operations`).
pub fn abridge_trace(trace: Value) -> Value {
    let Value::Array(items) = trace else {
        return trace;
    };
    Value::Array(
        items
            .into_iter()
            .map(|mut item| {
                let lost = cut_long_strings(&mut item);
                if lost > 0 {
                    if let Value::Object(fields) = &mut item {
                        fields.insert("abridged".to_string(), Value::Bool(true));
                        fields.insert("abridged_chars".to_string(), Value::from(lost));
                    }
                }
                item
            })
            .collect(),
    )
}

/// Cut the long strings under `value`; the characters taken out.
fn cut_long_strings(value: &mut Value) -> usize {
    match value {
        Value::String(text) => {
            let Some((cut_at, _)) = text.char_indices().nth(TRACE_STRING_CHARS) else {
                return 0;
            };
            let lost = text[cut_at..].chars().count();
            text.truncate(cut_at);
            lost
        }
        Value::Array(items) => items.iter_mut().map(cut_long_strings).sum(),
        Value::Object(fields) => fields.values_mut().map(cut_long_strings).sum(),
        _ => 0,
    }
}

fn internal_error(error: impl std::fmt::Display) -> Response {
    AppError::internal(error.to_string()).into_response()
}

fn message_not_found() -> Response {
    AppError::not_found("Chat message not found").into_response()
}

/// `GET /ai/chat/sessions/:id[?before=<message id>&limit=]`.
pub async fn get_session(
    AuthUid(uid): AuthUid,
    Path(session_id): Path<String>,
    State(state): State<Arc<ApiState>>,
    Query(query): Query<SessionPageQuery>,
) -> Response {
    // Its owner opening it has seen what a schedule's run left (chat-design-memory-schedule-2026-11-23.md S1).
    if query.before.as_deref().is_none_or(str::is_empty) {
        if let Err(error) = state.ai_chat_store.set_session_unread(&session_id, uid, false) {
            tracing::warn!(%error, "AI chat: a conversation could not be marked seen");
        }
    }
    match session_page(&state, uid, &session_id, &query) {
        Ok(page) => (StatusCode::OK, Json(page)).into_response(),
        Err(refused) => refused,
    }
}

/// The conversation `session_id` of `owner_uid` and one page of its messages:
/// what its owner opens, and what its share link shows
/// (chat-share-link-2026-11-22.md). Another's conversation and one that never
/// was answer alike (404).
pub(crate) fn session_page(state: &ApiState, owner_uid: u32, session_id: &str, query: &SessionPageQuery) -> Result<SessionDetailResponse, Response> {
    let session = match state.ai_chat_store.get_session(session_id, owner_uid) {
        Ok(Some(session)) => session,
        Ok(None) => return Err(AppError::not_found("Chat session not found").into_response()),
        Err(error) => return Err(internal_error(error)),
    };
    let limit = query.limit.unwrap_or(PAGE_MESSAGES).clamp(1, PAGE_MESSAGES);
    let before = query.before.as_deref().filter(|id| !id.is_empty());
    let (messages, has_more) = match state.ai_chat_store.list_visible_page(session_id, before, limit) {
        Ok(Some(page)) => page,
        Ok(None) => return Err(message_not_found()),
        Err(error) => return Err(internal_error(error)),
    };
    let messages = messages
        .into_iter()
        .map(|mut message| {
            for attachment in &mut message.attachments {
                if let Some(mime) = sound_alone_mime(attachment, state.storage.ai_chat_attachment_paths(session_id, &attachment.id)) {
                    attachment.mime = mime.to_string();
                }
            }
            MessageView::from(message)
        })
        .collect();
    Ok(SessionDetailResponse { session, messages, has_more })
}

/// `audio/webm` for an attachment kept as `video/webm` whose bytes are sound
/// alone: the browser sends every `.webm` as a video, and an upload from
/// before the server looked at its head (webm-audio-only-2026-12-15.md W3)
/// still says so; its card in the thread played it as a video
/// (webm-audio-only-remaining-2026-12-15.md R2). Its head is read when the
/// page is, as the explorer and the viewer read theirs; the row is not
/// written again. `paths`: where its bytes may be.
fn sound_alone_mime(attachment: &ai_host_contract::conversations::ChatAttachmentRow, paths: impl IntoIterator<Item = std::path::PathBuf>) -> Option<&'static str> {
    if !attachment.mime.eq_ignore_ascii_case("video/webm") {
        return None;
    }
    let path = paths.into_iter().find(|path| path.is_file())?;
    let row = crate::common::media_types::ext_info_at("webm", &path)?;
    (row.kind == crate::common::media_types::Kind::Audio).then_some("audio/webm")
}

/// `GET /ai/chat/sessions/:id/messages/:message_id/details?part=thinking|trace`.
pub async fn message_details(
    AuthUid(uid): AuthUid,
    Path((session_id, message_id)): Path<(String, String)>,
    State(state): State<Arc<ApiState>>,
    Query(query): Query<DetailQuery>,
) -> Response {
    details_response(state.ai_chat_store.get_owned_message(&session_id, uid, &message_id), query.part)
}

/// A folded part of the message `message_id` of the conversation `session_id`
/// of `owner_uid`, for a visitor of its share link: of a message the page
/// shows now, and no other (project-review-fixes-2026-12-26.md).
pub(crate) fn shown_message_details(state: &ApiState, owner_uid: u32, session_id: &str, message_id: &str, part: DetailPart) -> Response {
    details_response(state.ai_chat_store.get_shown_message(session_id, owner_uid, message_id), part)
}

fn details_response(message: crate::stores::ai_chat_store::StoreResult<Option<ChatMessage>>, part: DetailPart) -> Response {
    match message {
        Ok(Some(message)) => (StatusCode::OK, Json(details_of(message, part))).into_response(),
        Ok(None) => message_not_found(),
        Err(error) => internal_error(error),
    }
}

fn details_of(message: ChatMessage, part: DetailPart) -> MessageDetails {
    match part {
        DetailPart::Thinking => MessageDetails {
            thinking: Some(message.thinking.unwrap_or_default()),
            thinking_chars: Some(message.thinking_chars),
            ..Default::default()
        },
        DetailPart::Trace => MessageDetails {
            tool_trace: Some(message.tool_trace.unwrap_or_else(|| Value::Array(Vec::new()))),
            ..Default::default()
        },
    }
}

#[cfg(test)]
pub(crate) mod heavy {
    //! A long conversation of the heavy kind: every answer thought for the
    //! whole stored cap, ran code with a long output and asked to write a big
    //! file. The same rows measure the opening answer before and after it was
    //! cut down (research chat-history-weight-2026-10-23.md).
    use crate::stores::ai_chat_store::{AiChatStore, MessageCompletion, MessageRole, MessageStatus};
    use serde_json::{json, Value};

    pub const TURNS: usize = 30;

    /// `chars` characters of lines that read like a model's output.
    pub fn text(seed: usize, chars: usize) -> String {
        let mut out = String::with_capacity(chars * 3);
        let mut line = 0usize;
        while out.chars().count() < chars {
            out.push_str(&format!(
                "{seed}-{line}: ファイルの中身を確かめ、次の手を決める。value = {} を足して検算する。\n",
                seed * 7919 + line
            ));
            line += 1;
        }
        out.chars().take(chars).collect()
    }

    fn trace(turn: usize) -> Value {
        let body = text(turn + 100, 50_000);
        let diff: String = body.lines().map(|line| format!("+{line}\n")).collect();
        json!([
            {"type": "tool_start", "tool": "read_file", "call_id": format!("r{turn}"), "step": 1, "label": "read_file"},
            {"type": "tool_result", "tool": "read_file", "call_id": format!("r{turn}"), "step": 1, "summary": text(turn, 900), "content": text(turn, 900)},
            {"type": "tool_start", "tool": "run_code", "call_id": format!("c{turn}"), "step": 2, "label": "run_code"},
            {"type": "tool_result", "tool": "run_code", "call_id": format!("c{turn}"), "step": 2, "code": text(turn + 1, 2_000), "content": text(turn + 2, 30_000)},
            {"type": "tool_start", "tool": "write_file", "call_id": format!("w{turn}"), "step": 3, "label": "write_file"},
            {"type": "tool_result", "tool": "write_file", "call_id": format!("w{turn}"), "step": 3,
             "content": "Waiting for approval.",
             "pending_operation": {
                "operation_id": format!("op{turn}"),
                "kind": "write_file",
                "arguments": {"path": format!("/notes/report-{turn}.md"), "content": body},
                "target": {"path": format!("/notes/report-{turn}.md"), "name": format!("report-{turn}.md")},
                "expected_sha256": "",
                "preview": {"summary": "新しいファイルを作る", "warning": "", "diff": diff, "added": 1000, "removed": 0},
                "created_at": 1_760_000_000,
             }},
        ])
    }

    /// The conversation, written through the store as the turns write it.
    pub fn conversation(store: &AiChatStore, uid: u32) -> String {
        let session = store.create_session(uid, Some("長い会話"), None).unwrap();
        for turn in 0..TURNS {
            store
                .append_message(&session.id, uid, MessageRole::User, &text(turn, 200), None, MessageStatus::Complete, false)
                .unwrap();
            let (assistant, _) = store
                .append_message(&session.id, uid, MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
                .unwrap();
            store
                .finish_message(
                    &assistant,
                    &MessageCompletion {
                        content: text(turn + 50, 2_000),
                        thinking: Some(text(turn + 70, 60_000)),
                        tool_trace: Some(trace(turn)),
                        ..Default::default()
                    },
                )
                .unwrap();
        }
        session.id
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stores::ai_chat_store::{
        AiChatStore, MessageCompletion, MessageRole, MessageStatus, PendingTake, ThinkingSummary, MAX_THINKING_CHARS,
    };
    use crate::stores::db::Database;
    use serde_json::json;

    /// webm-audio-only-remaining-2026-12-15.md R2: an attachment kept as a
    /// video says it is sound when its bytes are; any other stays as it was.
    #[test]
    fn a_webm_attachment_of_sound_alone_is_sent_as_audio() {
        let dir = std::env::temp_dir().join(format!("sound-alone-mime-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let song = dir.join("song");
        std::fs::write(&song, include_bytes!("../../core/tests/fixtures/webm/opus-only.webm")).unwrap();
        let clip = dir.join("clip");
        std::fs::write(&clip, include_bytes!("../../core/tests/fixtures/webm/vp9-opus.webm")).unwrap();
        let row = |mime: &str| ai_host_contract::conversations::ChatAttachmentRow {
            id: "a1".into(),
            position: 0,
            kind: "document".into(),
            name: "rec.webm".into(),
            mime: mime.into(),
            size: 1,
            truncated: false,
            preview: None,
        };
        assert_eq!(sound_alone_mime(&row("video/webm"), [dir.join("gone"), song.clone()]), Some("audio/webm"));
        assert_eq!(sound_alone_mime(&row("video/webm"), [clip]), None, "a picture in it: the video it says");
        assert_eq!(sound_alone_mime(&row("audio/webm"), [song.clone()]), None, "already sound");
        assert_eq!(sound_alone_mime(&row("video/webm"), [dir.join("gone")]), None, "its bytes are gone");
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn store() -> AiChatStore {
        AiChatStore::new(Arc::new(Database::open_temp().unwrap())).unwrap()
    }

    fn opening(store: &AiChatStore, id: &str, before: Option<&str>) -> SessionDetailResponse {
        let session = store.get_session(id, 1000).unwrap().unwrap();
        let (messages, has_more) = store.list_visible_page(id, before, PAGE_MESSAGES).unwrap().unwrap();
        SessionDetailResponse { session, messages: messages.into_iter().map(MessageView::from).collect(), has_more }
    }

    /// The answer that opens the heavy conversation: the newest page, with
    /// no thinking text and no long string. 10.7 MB before
    /// (research chat-history-weight-2026-10-23.md). The answer is also
    /// written to `<temp dir>/rag-chat-heavy-opening.json`, for the browser
    /// measurement (e2e/measure-chat-weight.mjs).
    #[test]
    fn opening_the_heavy_conversation() {
        let store = store();
        let id = heavy::conversation(&store, 1000);
        let page = opening(&store, &id, None);
        let body = serde_json::to_string(&page).unwrap();
        std::fs::write(std::env::temp_dir().join("rag-chat-heavy-opening.json"), &body).unwrap();
        assert_eq!(page.messages.len() as i64, PAGE_MESSAGES);
        assert!(page.has_more);
        assert!(body.len() < 1024 * 1024, "{} bytes", body.len());
        let answer = page.messages.last().unwrap();
        assert_eq!(answer.thinking_chars, 60_000);
        assert!(answer.thinking_tail.as_deref().is_some_and(|tail| tail.starts_with("99-")), "{:?}", answer.thinking_tail);
    }

    /// A page is the newest messages the thread shows; `before` reads the
    /// ones above it, and a message of another conversation is not a place
    /// to read from.
    #[test]
    fn pages_go_back_from_the_newest() {
        let store = store();
        let id = heavy::conversation(&store, 1000);
        // A hidden follow-up and a system line are never on a page.
        store.append_message(&id, 1000, MessageRole::System, "followup", None, MessageStatus::Complete, true).unwrap();
        store.append_message(&id, 1000, MessageRole::User, "resume", None, MessageStatus::Complete, true).unwrap();
        let newest = opening(&store, &id, None);
        assert!(newest.messages.iter().all(|m| m.role != MessageRole::System && m.content != "resume"));
        assert_eq!(newest.messages.first().unwrap().seq, 11);
        let older = opening(&store, &id, Some(&newest.messages[0].id));
        assert_eq!(older.messages.iter().map(|m| m.seq).collect::<Vec<_>>(), (1..=10).collect::<Vec<_>>());
        assert!(!older.has_more);

        let other = heavy::conversation(&store, 1000);
        let foreign = opening(&store, &other, None).messages[0].id.clone();
        assert!(store.list_visible_page(&id, Some(&foreign), 10).unwrap().is_none());
    }

    #[test]
    fn long_strings_of_a_trace_are_cut_and_the_item_says_how_much() {
        let long = "あ".repeat(TRACE_STRING_CHARS + 500);
        let trace = abridge_trace(json!([
            {"type": "tool_start", "tool": "read_file", "label": "read_file"},
            {"type": "tool_result", "tool": "run_code", "content": long, "code": "print(1)"},
            {"type": "subagent", "children": [{"type": "tool_result", "content": long}]},
        ]));
        assert_eq!(trace[0].get("abridged"), None, "a short item is left as it was");
        assert_eq!(trace[1]["content"].as_str().unwrap().chars().count(), TRACE_STRING_CHARS);
        assert_eq!(trace[1]["abridged"], json!(true));
        assert_eq!(trace[1]["abridged_chars"], json!(500));
        assert_eq!(trace[1]["code"], json!("print(1)"));
        assert_eq!(trace[2]["abridged_chars"], json!(500), "a child's string counts for its card");
    }

    /// The page holds a cut card; approving it names its `operation_id`,
    /// and the store hands back what was registered, body and all
    /// (`run_operation` reads nothing else from the client's copy).
    #[test]
    fn a_cut_approval_card_still_approves_the_whole_operation() {
        let store = store();
        let body = "行\n".repeat(20_000);
        let operation = json!({"operation_id": "op-big", "kind": "write_file", "arguments": {"path": "/a.md", "content": body}});
        store.put_pending_operation("op-big", 1000, None, &operation, 3600, 20).unwrap();
        let card = abridge_trace(json!([{"type": "tool_result", "tool": "write_file", "pending_operation": operation}]));
        let shown = &card[0]["pending_operation"];
        assert!(shown["arguments"]["content"].as_str().unwrap().len() < body.len());
        match store.take_pending_operation(shown["operation_id"].as_str().unwrap(), 1000, 3600).unwrap() {
            PendingTake::Found { operation: stored, .. } => assert_eq!(stored["arguments"]["content"].as_str(), Some(body.as_str())),
            other => panic!("{other:?}"),
        }
    }

    /// `details` answers with the kept thinking and its length, or the trace
    /// uncut, and only to the conversation's owner.
    #[test]
    fn details_are_the_owners_and_hold_what_the_page_cut() {
        let store = store();
        let id = heavy::conversation(&store, 1000);
        let answer = opening(&store, &id, None).messages.last().unwrap().id.clone();
        assert!(store.get_owned_message(&id, 2000, &answer).unwrap().is_none());
        let message = store.get_owned_message(&id, 1000, &answer).unwrap().unwrap();
        let thinking = details_of(message.clone(), DetailPart::Thinking);
        assert_eq!(thinking.thinking.unwrap().chars().count(), MAX_THINKING_CHARS);
        assert_eq!(thinking.thinking_chars, Some(60_000));
        let trace = details_of(message, DetailPart::Trace).tool_trace.unwrap();
        assert_eq!(trace[3]["content"].as_str().unwrap().chars().count(), 30_000);
        assert_eq!(trace[3].get("abridged"), None);
    }

    /// The row keeps how long the thinking was and its last line; a turn
    /// that continues an answer adds its length to the earlier one's.
    #[test]
    fn the_row_keeps_the_thinkings_length_and_last_line() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        let (id, _) = store.append_message(&session.id, 1000, MessageRole::Assistant, "", None, MessageStatus::Streaming, false).unwrap();
        let completion = |thinking: &str, summary: Option<ThinkingSummary>| MessageCompletion {
            content: "a".into(),
            thinking: Some(thinking.into()),
            thinking_summary: summary,
            ..Default::default()
        };
        store.finish_message(&id, &completion("一行目\n二行目\n  \n", None)).unwrap();
        let row = store.get_message(&id).unwrap().unwrap();
        assert_eq!((row.thinking_chars, row.thinking_tail.as_deref()), (11, Some("二行目")));
        let summary = ThinkingSummary { chars: 90_000, tail: Some("終わり".into()) };
        store.finish_message(&id, &completion("x", Some(summary))).unwrap();
        let row = store.get_message(&id).unwrap().unwrap();
        assert_eq!((row.thinking_chars, row.thinking_tail.as_deref()), (90_000, Some("終わり")));
        assert_eq!(crate::stores::ai_chat_store::thinking_tail(&"末".repeat(1_000)).unwrap().chars().count(), 400);
    }
}
