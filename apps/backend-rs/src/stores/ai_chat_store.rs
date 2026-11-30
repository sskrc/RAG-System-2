//! Chat sessions, their messages, and the attachments hanging off them.
//!
//! The conversation used to live in one IndexedDB entry in the browser, and
//! what the model saw was a separate, thinner copy the client posted back
//! (ai-chat-session-storage-2026-09-23.md). This store is the single copy of
//! both: the chat loop appends to it as a turn runs, the next turn rebuilds
//! its prompt from it, and the UI renders it.
//!
//! Attachment *bytes* are not here. They go under
//! `<pool>/ai-chat-attachments/<session_id>/<id>` like every other
//! derivative, because this database is the whole VFS's metadata and a 12 MB
//! image row would be paid for by every reader of it.

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::sync::Arc;

use crate::common::text_tokens;
pub use ai_host_contract::GenerationSpeed;
use crate::stores::db::{begin_write, Database};

mod canvas;
mod memories;
mod schedules;
mod preferences;
pub use canvas::CanvasLineRefused;
pub use memories::{MemoryRefused, MAX_MEMORY_CHARS};
pub use schedules::{ScheduleRefused, ScheduleRow, MAX_SCHEDULES_PER_USER};
pub use preferences::{InstructionsRefused, MAX_CUSTOM_INSTRUCTIONS_CHARS};

pub type StoreResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// Longest title we keep (the schema CHECKs the same bound).
pub const MAX_TITLE_CHARS: usize = 200;

/// Caps applied on the way *in*, so one runaway turn cannot make a session
/// unopenable. These used to live in the browser
/// (`chatHistoryPersistence.ts`), which meant the client decided what the
/// server remembered.
pub const MAX_CONTENT_CHARS: usize = 64_000;
pub const MAX_THINKING_CHARS: usize = 32_000;
/// The longest last line of a thinking kept for the collapsed card.
pub const MAX_THINKING_TAIL_CHARS: usize = 400;
/// The JSON columns (`tool_trace`, `sources`, ...) together make up most of a
/// row; a single one past this is dropped rather than truncated, because half
/// a JSON document is not parseable on the way out.
pub const MAX_JSON_CHARS: usize = 512 * 1024;
/// Enough for the snippet the bubble's chip shows.
pub const MAX_ATTACHMENT_PREVIEW_CHARS: usize = 512;

// What the chat's screen reads of a conversation is the contract's (the TypeScript is
// its test's); this store fills it.
pub use ai_host_contract::conversations::{ChatAttachmentRow, ChatSession, MessageRole, MessageStatus};

/// What `remove_camera_words` did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CameraWordsRemoval {
    Removed,
    /// No such camera marker among this user's conversations.
    NotFound,
    /// A message of the conversation is being written.
    TurnRunning,
}

/// An attachment as the store keeps it: the row the screen reads, and the id
/// the chat server knows the file by (`ai_chat_attachments.server_file`), which the
/// screen is not told. It reads as the row.
#[derive(Debug, Clone)]
pub struct StoredAttachment {
    pub row: ChatAttachmentRow,
    pub server_file: Option<String>,
}

impl std::ops::Deref for StoredAttachment {
    type Target = ChatAttachmentRow;

    fn deref(&self) -> &ChatAttachmentRow {
        &self.row
    }
}

/// A file of a conversation and whose message carries it: the user's
/// (an attachment) or the assistant's (a tool made it).
#[derive(Debug, Clone)]
pub struct SessionFile {
    pub row: StoredAttachment,
    pub made_by: MessageRole,
}

#[derive(Debug, Clone, Serialize)]
pub struct ChatMessage {
    pub id: String,
    pub seq: i64,
    pub role: MessageRole,
    pub content: String,
    /// The first [`MAX_THINKING_CHARS`]; `thinking_chars` is how long it was.
    pub thinking: Option<String>,
    pub thinking_chars: i64,
    /// Its last line that was not blank, for the collapsed card.
    pub thinking_tail: Option<String>,
    pub tool_trace: Option<Value>,
    pub sources: Option<Value>,
    pub presented_files: Option<Value>,
    pub todos: Option<Value>,
    pub hidden: bool,
    pub status: MessageStatus,
    pub created_at: i64,
    pub updated_at: i64,
    /// The endpoint-table row that answered (an assistant message): for a
    /// model named by a bundle, the member that took the turn.
    pub row_id: Option<String>,
    /// How fast the answer was written, when it was timed.
    pub generation: Option<GenerationSpeed>,
    pub attachments: Vec<ChatAttachmentRow>,
    /// The versions of a user message the user edited, oldest first, this
    /// one among them; empty when it has only the one
    /// (chat-message-edit-branch-2026-11-30.md). Filled in by the page.
    pub versions: Vec<String>,
}

/// A message as the conversation shows it, and the row that wrote an answer
/// ([`AiChatStore::shown_tail`]).
#[derive(Debug, Clone, PartialEq)]
pub struct ShownMessage {
    pub role: MessageRole,
    pub status: MessageStatus,
    pub content: String,
    pub row_id: Option<String>,
}

/// One entry of the prompt the next turn is built from.
#[derive(Debug, Clone)]
pub struct PromptEntry {
    pub role: MessageRole,
    pub content: String,
}

/// The fields an assistant row gets once its turn is over.
#[derive(Debug, Clone, Default)]
pub struct MessageCompletion {
    pub content: String,
    /// The whole thinking: the row keeps its start, its length and its last line.
    pub thinking: Option<String>,
    /// Its length and last line, when `thinking` is not all of it (a
    /// continuation joins the stored start of the earlier one to its own).
    pub thinking_summary: Option<ThinkingSummary>,
    pub tool_trace: Option<Value>,
    pub sources: Option<Value>,
    pub presented_files: Option<Value>,
    pub todos: Option<Value>,
    pub status: Option<MessageStatus>,
    /// How fast the answer was written; `None` leaves the row not timed.
    pub generation: Option<GenerationSpeed>,
}

/// How long a thinking was and how it ended.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ThinkingSummary {
    pub chars: i64,
    pub tail: Option<String>,
}

/// What a caller wants changed on a session row. `None` = leave alone.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct SessionPatch {
    pub title: Option<String>,
    pub model_id: Option<Option<String>>,
    pub pinned: Option<bool>,
}

pub struct AiChatStore {
    /// Writes go through the process-wide writer connection owned by
    /// [`Database`] (shared with every other store on the same file).
    db: Arc<Database>,
}

/// How many matching messages the search reads before folding them into one
/// hit per conversation.
const SEARCH_CANDIDATES: i64 = 300;

/// Characters of context kept on each side of the first match.
const SNIPPET_BEFORE: usize = 30;
const SNIPPET_AFTER: usize = 70;

/// One conversation that matched a search, with its best message.
#[derive(Debug, Clone, Serialize)]
pub struct ChatSearchHit {
    pub session_id: String,
    pub title: String,
    pub updated_at: i64,
    pub message_id: String,
    pub seq: i64,
    pub role: String,
    /// The matched message around its first match, one line.
    pub snippet: String,
}

/// What taking an approval card found.
#[derive(Debug, Clone, PartialEq)]
pub enum PendingTake {
    /// The card, and the conversation it was asked for in (none for a card
    /// not tied to one).
    Found { operation: Value, session_id: Option<String> },
    /// Never registered, already run, or expired.
    Missing,
    /// Registered by another user.
    Forbidden,
}

/// Rewrite one message's row in the search index.
fn index_message_text(
    tx: &rusqlite::Transaction<'_>,
    session_id: &str,
    message_id: &str,
    text: &str,
) -> rusqlite::Result<()> {
    tx.execute(
        "DELETE FROM ai_chat_messages_fts WHERE message_id = ?1",
        params![message_id],
    )?;
    let grams = text_tokens::fts_document(text);
    if !grams.trim().is_empty() {
        tx.execute(
            "INSERT INTO ai_chat_messages_fts (session_id, message_id, grams, kanji) \
             VALUES (?1, ?2, ?3, ?4)",
            params![session_id, message_id, grams, text_tokens::fts_kanji(text)],
        )?;
    }
    Ok(())
}

/// The message around the first place a query word appears, on one line.
fn search_snippet(content: &str, words: &[String]) -> String {
    let flat: String = content.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = flat.to_lowercase();
    let start_byte = words
        .iter()
        .filter_map(|word| lower.find(word.as_str()))
        .min()
        .unwrap_or(0);
    // Lowercasing can change byte lengths; count characters on the lowered
    // text and cut the original at the same character positions.
    let start_char = lower[..start_byte.min(lower.len())].chars().count();
    let chars: Vec<char> = flat.chars().collect();
    let from = start_char.saturating_sub(SNIPPET_BEFORE).min(chars.len());
    let to = (start_char + SNIPPET_AFTER).min(chars.len());
    let mut snippet: String = chars[from..to].iter().collect();
    if from > 0 {
        snippet.insert(0, '…');
    }
    if to < chars.len() {
        snippet.push('…');
    }
    snippet
}

/// The rows of the line a conversation shows (chat-message-edit-branch-2026-11-30.md):
/// the rest are set aside under a version of a message the user left, and come
/// back with it. Every read of a conversation's messages as a conversation (its
/// page, the prompt, the preview, the search, the cards, its files) holds to
/// it; the readers of every row (ownership, attachments, the room, `seq`, the
/// sweeps) are named in `every_line_reader_says_so`.
macro_rules! on_line {
    () => {
        "stashed_in IS NULL"
    };
}

/// [`on_line`] for a query that names the messages `m`.
macro_rules! m_on_line {
    () => {
        "m.stashed_in IS NULL"
    };
}

/// The line of `session_id` from the user's message `edited` on set aside
/// under `edited`'s id, for a new version to take its place; the versions'
/// group (`fork_of`) the new one joins. Refused when `edited` is not a message
/// of the user's on the line, or a turn still writes the line.
fn set_line_aside_from(tx: &rusqlite::Transaction<'_>, session_id: &str, edited: &str) -> StoreResult<String> {
    let found: Option<(i64, String, Option<String>)> = tx
        .query_row(
            concat!("SELECT seq, role, fork_of FROM ai_chat_messages WHERE id = ?1 AND session_id = ?2 AND ", on_line!()),
            params![edited, session_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((from, role, fork_of)) = found else {
        return Err("the message is not on the conversation's line".into());
    };
    if role != MessageRole::User.as_str() {
        return Err("only a message of the user's has versions".into());
    }
    refuse_while_written(tx, session_id)?;
    tx.execute(
        concat!("UPDATE ai_chat_messages SET stashed_in = ?3 WHERE session_id = ?1 AND seq >= ?2 AND ", on_line!()),
        params![session_id, from, edited],
    )?;
    Ok(fork_of.unwrap_or_else(|| edited.to_string()))
}

/// A turn still writes the line: its rows are not set aside under it.
fn refuse_while_written(tx: &rusqlite::Transaction<'_>, session_id: &str) -> StoreResult<()> {
    let writing: i64 = tx.query_row(
        concat!("SELECT COUNT(*) FROM ai_chat_messages WHERE session_id = ?1 AND status = 'streaming' AND ", on_line!()),
        params![session_id],
        |row| row.get(0),
    )?;
    if writing > 0 {
        return Err("a turn is still writing the conversation".into());
    }
    Ok(())
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Cut to `max` *characters* (not bytes): a truncation in the middle of a
/// multi-byte character would not round-trip as text.
fn clamp_chars(value: &str, max: usize) -> String {
    if value.chars().count() <= max {
        return value.to_string();
    }
    value.chars().take(max).collect()
}

/// JSON for a column, or `None` when it is empty or too big to be worth
/// keeping. Half a document cannot be parsed back, so this drops rather than
/// truncates.
/// An assistant message of the router's record with nothing in it.
fn is_empty_assistant(message: &Value) -> bool {
    message.get("role").and_then(Value::as_str) == Some("assistant")
        && message.get("content").and_then(Value::as_str).is_none_or(|text| text.trim().is_empty())
        && message.get("tool_calls").and_then(Value::as_array).is_none_or(Vec::is_empty)
        && message.get("wire_blocks").is_none_or(Value::is_null)
}

fn json_column(value: Option<&Value>) -> Option<String> {
    let value = value?;
    let empty = match value {
        Value::Null => true,
        Value::Array(items) => items.is_empty(),
        Value::Object(map) => map.is_empty(),
        Value::String(text) => text.is_empty(),
        _ => false,
    };
    if empty {
        return None;
    }
    let text = serde_json::to_string(value).ok()?;
    if text.chars().count() > MAX_JSON_CHARS {
        tracing::warn!(
            chars = text.chars().count(),
            "ai chat: dropping an oversized JSON column"
        );
        return None;
    }
    Some(text)
}

/// A JSON column on the way out. A row whose JSON no longer parses loses that
/// one field rather than the whole message.
fn parse_json_column(raw: Option<String>) -> Option<Value> {
    let raw = raw?;
    match serde_json::from_str(&raw) {
        Ok(value) => Some(value),
        Err(error) => {
            tracing::warn!(%error, "ai chat: unparseable JSON column, dropping it");
            None
        }
    }
}

/// The first line of a message, for the session list.
fn preview_of(content: &str) -> Option<String> {
    let line = content
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())?;
    Some(clamp_chars(line, 120))
}

const SESSION_COLUMNS: &str = concat!(
    "s.id, s.title, s.title_overridden, s.model_id, s.pinned, \
     s.last_prompt_tokens, s.last_context_length, s.created_at, s.updated_at, \
     (SELECT COUNT(*) FROM ai_chat_messages m WHERE m.session_id = s.id AND m.hidden = 0 AND ",
    m_on_line!(),
    "), (SELECT m.content FROM ai_chat_messages m \
        WHERE m.session_id = s.id AND m.hidden = 0 AND m.content <> '' AND ",
    m_on_line!(),
    " ORDER BY m.seq DESC LIMIT 1), s.unread"
);

fn map_session(row: &rusqlite::Row<'_>) -> rusqlite::Result<ChatSession> {
    let preview: Option<String> = row.get(10)?;
    Ok(ChatSession {
        id: row.get(0)?,
        title: row.get(1)?,
        title_overridden: row.get::<_, i64>(2)? != 0,
        model_id: row.get(3)?,
        pinned: row.get::<_, i64>(4)? != 0,
        last_prompt_tokens: row.get(5)?,
        last_context_length: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
        message_count: row.get(9)?,
        preview: preview.as_deref().and_then(preview_of),
        unread: row.get::<_, i64>(11)? != 0,
    })
}

const MESSAGE_COLUMNS: &str = "id, seq, role, content, thinking, tool_trace, \
     sources, presented_files, todos, hidden, status, created_at, updated_at, \
     thinking_chars, thinking_tail, row_id, generated_tokens, generating_ms";

fn map_message(row: &rusqlite::Row<'_>) -> rusqlite::Result<ChatMessage> {
    Ok(ChatMessage {
        id: row.get(0)?,
        seq: row.get(1)?,
        role: MessageRole::from_name(&row.get::<_, String>(2)?),
        content: row.get(3)?,
        thinking: row.get(4)?,
        tool_trace: parse_json_column(row.get(5)?),
        sources: parse_json_column(row.get(6)?),
        presented_files: parse_json_column(row.get(7)?),
        todos: parse_json_column(row.get(8)?),
        hidden: row.get::<_, i64>(9)? != 0,
        status: MessageStatus::from_name(&row.get::<_, String>(10)?),
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
        thinking_chars: row.get(13)?,
        thinking_tail: row.get(14)?,
        row_id: row.get(15)?,
        generation: match (row.get::<_, Option<i64>>(16)?, row.get::<_, Option<i64>>(17)?) {
            (Some(tokens), Some(ms)) => Some(GenerationSpeed { tokens: tokens.max(0) as u64, ms: ms.max(0) as u64 }),
            _ => None,
        },
        attachments: Vec::new(),
        versions: Vec::new(),
    })
}

/// The last line of `text` that is not blank, its end kept when it is long.
/// The `uuid`s of the files of the tree a message showed: its
/// `presented_files` and `sources`, and the `uploaded` lists of its trace.
fn shown_file_rows<'a>(
    presented: Option<&'a str>,
    sources: Option<&'a str>,
    trace: Option<&'a str>,
) -> impl Iterator<Item = String> + 'a {
    let parse = |text: Option<&str>| -> Vec<Value> {
        match text.and_then(|text| serde_json::from_str::<Value>(text).ok()) {
            Some(Value::Array(items)) => items,
            _ => Vec::new(),
        }
    };
    let uuid_of = |row: &Value| row.get("uuid").and_then(Value::as_str).map(str::to_string);
    let mut rows: Vec<String> = parse(presented).iter().chain(parse(sources).iter()).filter_map(uuid_of).collect();
    for item in parse(trace) {
        if let Some(Value::Array(uploaded)) = item.get("uploaded") {
            rows.extend(uploaded.iter().filter_map(uuid_of));
        }
    }
    rows.into_iter()
}

pub fn thinking_tail(text: &str) -> Option<String> {
    let line = text.lines().rev().map(str::trim_end).find(|line| !line.trim().is_empty())?;
    let chars = line.chars().count();
    Some(line.chars().skip(chars.saturating_sub(MAX_THINKING_TAIL_CHARS)).collect())
}

impl AiChatStore {
    /// Lock the shared write connection. Never call another store while
    /// holding it (they share the mutex).
    #[track_caller]
    fn writer(&self) -> crate::stores::db::WriterGuard<'_> {
        self.db.writer()
    }

    /// A read-only connection from the shared pool ([`Database::reader`]).
    fn reader(&self) -> parking_lot::MutexGuard<'_, Connection> {
        self.db.reader()
    }

    /// Schema and PRAGMAs are owned by [`Database`].
    /// The database the store keeps its rows in, which the turn engine's own
    /// tables (`ai_chat_engine_*`) share.
    pub fn database(&self) -> Arc<Database> {
        self.db.clone()
    }

    pub fn new(db: Arc<Database>) -> StoreResult<Self> {
        Ok(Self { db })
    }

    // ---------------------------------------------------------------
    // Sessions
    // ---------------------------------------------------------------

    pub fn list_sessions(
        &self,
        owner_uid: u32,
        limit: i64,
        offset: i64,
    ) -> StoreResult<Vec<ChatSession>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(&format!(
            "SELECT {SESSION_COLUMNS} FROM ai_chat_sessions s \
             WHERE s.owner_uid = ?1 \
             ORDER BY s.pinned DESC, s.updated_at DESC, s.id DESC \
             LIMIT ?2 OFFSET ?3"
        ))?;
        let sessions = stmt
            .query_map(
                params![owner_uid as i64, limit.clamp(1, 500), offset.max(0)],
                map_session,
            )?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(sessions)
    }

    pub fn get_session(&self, id: &str, owner_uid: u32) -> StoreResult<Option<ChatSession>> {
        let conn = self.reader();
        let session = conn
            .query_row(
                &format!(
                    "SELECT {SESSION_COLUMNS} FROM ai_chat_sessions s \
                     WHERE s.id = ?1 AND s.owner_uid = ?2"
                ),
                params![id, owner_uid as i64],
                map_session,
            )
            .optional()?;
        Ok(session)
    }

    /// Mark the conversation as answered by a schedule while its owner was away
    /// (`unread`), or as seen (chat-design-memory-schedule-2026-11-23.md S1).
    pub fn set_session_unread(&self, id: &str, owner_uid: u32, unread: bool) -> StoreResult<bool> {
        let conn = self.writer();
        Ok(conn.execute(
            "UPDATE ai_chat_sessions SET unread = ?3 WHERE id = ?1 AND owner_uid = ?2 AND unread <> ?3",
            params![id, owner_uid as i64, unread as i64],
        )? > 0)
    }

    /// Whether a session id is still a row, regardless of owner. Used by
    /// the sweep that removes attachment directories left behind by rows
    /// SQL deleted in bulk.
    pub fn session_exists(&self, id: &str) -> StoreResult<bool> {
        let conn = self.reader();
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM ai_chat_sessions WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )?;
        Ok(count > 0)
    }

    pub fn create_session(
        &self,
        owner_uid: u32,
        title: Option<&str>,
        model_id: Option<&str>,
    ) -> StoreResult<ChatSession> {
        let id = new_id();
        let now = crate::common::util::unix_now_secs_i64();
        let title = clamp_chars(title.unwrap_or("").trim(), MAX_TITLE_CHARS);
        {
            let conn = self.writer();
            conn.execute(
                "INSERT INTO ai_chat_sessions (id, owner_uid, title, model_id, created_at, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                params![id, owner_uid as i64, title, model_id, now],
            )?;
        }
        self.get_session(&id, owner_uid)?
            .ok_or_else(|| "created chat session not found".into())
    }

    pub fn update_session(
        &self,
        id: &str,
        owner_uid: u32,
        patch: &SessionPatch,
    ) -> StoreResult<Option<ChatSession>> {
        let now = crate::common::util::unix_now_secs_i64();
        {
            let conn = self.writer();
            if let Some(title) = patch.title.as_deref() {
                // A rename pins the name: automatic titling checks this flag.
                conn.execute(
                    "UPDATE ai_chat_sessions \
                     SET title = ?3, title_overridden = 1, updated_at = ?4 \
                     WHERE id = ?1 AND owner_uid = ?2",
                    params![
                        id,
                        owner_uid as i64,
                        clamp_chars(title.trim(), MAX_TITLE_CHARS),
                        now
                    ],
                )?;
            }
            if let Some(model_id) = patch.model_id.as_ref() {
                conn.execute(
                    "UPDATE ai_chat_sessions SET model_id = ?3, updated_at = ?4 \
                     WHERE id = ?1 AND owner_uid = ?2",
                    params![id, owner_uid as i64, model_id, now],
                )?;
            }
            if let Some(pinned) = patch.pinned {
                conn.execute(
                    "UPDATE ai_chat_sessions SET pinned = ?3, updated_at = ?4 \
                     WHERE id = ?1 AND owner_uid = ?2",
                    params![id, owner_uid as i64, i64::from(pinned), now],
                )?;
            }
        }
        self.get_session(id, owner_uid)
    }

    /// Give a session its automatic title, unless the user has renamed it.
    pub fn set_auto_title(&self, id: &str, owner_uid: u32, title: &str) -> StoreResult<()> {
        let conn = self.writer();
        conn.execute(
            "UPDATE ai_chat_sessions SET title = ?3 \
             WHERE id = ?1 AND owner_uid = ?2 AND title_overridden = 0",
            params![
                id,
                owner_uid as i64,
                clamp_chars(title.trim(), MAX_TITLE_CHARS)
            ],
        )?;
        Ok(())
    }

    /// Replace the automatic title with a better one, but only while it is
    /// still exactly the automatic one: a rename by the user (or anything
    /// else that changed it in the meantime) wins. Returns whether it changed.
    pub fn replace_auto_title(
        &self,
        id: &str,
        owner_uid: u32,
        expected: &str,
        title: &str,
    ) -> StoreResult<bool> {
        let conn = self.writer();
        let changed = conn.execute(
            "UPDATE ai_chat_sessions SET title = ?4 \
             WHERE id = ?1 AND owner_uid = ?2 AND title_overridden = 0 AND title = ?3",
            params![
                id,
                owner_uid as i64,
                clamp_chars(expected.trim(), MAX_TITLE_CHARS),
                clamp_chars(title.trim(), MAX_TITLE_CHARS)
            ],
        )?;
        Ok(changed > 0)
    }

    /// Record the last step's window accounting, so reopening the session can
    /// redraw the composer's gauge.
    pub fn set_context_usage(
        &self,
        id: &str,
        prompt_tokens: Option<i64>,
        context_length: Option<i64>,
    ) -> StoreResult<()> {
        let conn = self.writer();
        conn.execute(
            "UPDATE ai_chat_sessions SET last_prompt_tokens = ?2, last_context_length = ?3 \
             WHERE id = ?1",
            params![id, prompt_tokens, context_length],
        )?;
        Ok(())
    }

    /// Delete a session and everything under it.
    ///
    /// The FK cascade only reaches the database: the caller unlinks the
    /// attachment bytes, which sit under the session's directory in every
    /// pool (`Storage::ai_chat_attachment_dirs`).
    pub fn delete_session(&self, id: &str, owner_uid: u32) -> StoreResult<bool> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let deleted = tx.execute(
            "DELETE FROM ai_chat_sessions WHERE id = ?1 AND owner_uid = ?2",
            params![id, owner_uid as i64],
        )?;
        tx.commit()?;
        Ok(deleted > 0)
    }

    /// Sessions with no visible message and no activity since `before`, deleted.
    /// Their ids, for the caller to unlink what the rows never held (attachment
    /// bytes, the engine's files).
    ///
    /// Opening the chat creates a session; abandoning it without typing
    /// should not leave a row in the list for ever.
    pub fn delete_empty_sessions(&self, owner_uid: u32, before: i64) -> StoreResult<Vec<String>> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        // `ai_chat_sessions.id` is spelled out on purpose: `ai_chat_messages`
        // has an `id` column too, and an unqualified `id` inside the subquery
        // binds to *that*, which makes NOT EXISTS always true.
        let ids: Vec<String> = tx
            .prepare(
                "SELECT id FROM ai_chat_sessions \
                 WHERE owner_uid = ?1 AND updated_at < ?2 AND pinned = 0 \
                   AND NOT EXISTS (SELECT 1 FROM ai_chat_messages m \
                                   WHERE m.session_id = ai_chat_sessions.id)",
            )?
            .query_map(params![owner_uid as i64, before], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        for id in &ids {
            tx.execute("DELETE FROM ai_chat_sessions WHERE id = ?1", params![id])?;
        }
        tx.commit()?;
        Ok(ids)
    }

    /// Trim a user's oldest unpinned sessions down to `keep`. The ids deleted.
    pub fn prune_sessions(&self, owner_uid: u32, keep: i64) -> StoreResult<Vec<String>> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let ids: Vec<String> = tx
            .prepare(
                "SELECT id FROM ai_chat_sessions \
                 WHERE owner_uid = ?1 AND pinned = 0 \
                 ORDER BY updated_at DESC, id DESC \
                 LIMIT -1 OFFSET ?2",
            )?
            .query_map(params![owner_uid as i64, keep.max(1)], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        for id in &ids {
            tx.execute("DELETE FROM ai_chat_sessions WHERE id = ?1", params![id])?;
        }
        tx.commit()?;
        Ok(ids)
    }

    // ---------------------------------------------------------------
    // Messages
    // ---------------------------------------------------------------

    /// Every message of a session, oldest first, attachments included.
    pub fn list_messages(&self, session_id: &str) -> StoreResult<Vec<ChatMessage>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM ai_chat_messages \
             WHERE session_id = ?1 AND {} ORDER BY seq ASC",
            on_line!()
        ))?;
        let mut messages = stmt
            .query_map(params![session_id], map_message)?
            .collect::<Result<Vec<_>, _>>()?;
        Self::attach(&conn, session_id, (0, i64::MAX), &mut messages)?;
        Ok(messages)
    }

    /// One page of the messages a conversation shows (not the hidden ones
    /// nor `system`): the newest `limit` before the message `before` (from
    /// the end when `None`), oldest first, and whether older ones remain.
    /// `None` when `before` is not a message of the session.
    pub fn list_visible_page(
        &self,
        session_id: &str,
        before: Option<&str>,
        limit: i64,
    ) -> StoreResult<Option<(Vec<ChatMessage>, bool)>> {
        let conn = self.reader();
        let before_seq = match before {
            None => i64::MAX,
            Some(message_id) => match conn
                .query_row(
                    "SELECT seq FROM ai_chat_messages WHERE id = ?1 AND session_id = ?2",
                    params![message_id, session_id],
                    |row| row.get::<_, i64>(0),
                )
                .optional()?
            {
                Some(seq) => seq,
                None => return Ok(None),
            },
        };
        let limit = limit.clamp(1, 500);
        let mut stmt = conn.prepare(&format!(
            "SELECT {MESSAGE_COLUMNS} FROM ai_chat_messages \
             WHERE session_id = ?1 AND seq < ?2 AND hidden = 0 AND role <> 'system' AND {} \
             ORDER BY seq DESC LIMIT ?3",
            on_line!()
        ))?;
        // One more than asked answers "is there an older page?".
        let mut messages = stmt
            .query_map(params![session_id, before_seq, limit + 1], map_message)?
            .collect::<Result<Vec<_>, _>>()?;
        let has_more = messages.len() as i64 > limit;
        messages.truncate(limit as usize);
        messages.reverse();
        let from_seq = messages.first().map_or(0, |message| message.seq);
        Self::attach(&conn, session_id, (from_seq, before_seq), &mut messages)?;
        Self::fill_versions(&conn, session_id, &mut messages)?;
        Ok(Some((messages, has_more)))
    }

    /// The versions of each user message of `messages` that was edited
    /// (`ChatMessage::versions`): the message the group began with and every
    /// later version (`fork_of`), oldest first.
    fn fill_versions(conn: &Connection, session_id: &str, messages: &mut [ChatMessage]) -> StoreResult<()> {
        let mut stmt = conn.prepare(
            "SELECT id, COALESCE(fork_of, id) FROM ai_chat_messages \
             WHERE session_id = ?1 AND role = 'user' \
               AND (fork_of IS NOT NULL OR id IN (SELECT fork_of FROM ai_chat_messages WHERE session_id = ?1 AND fork_of IS NOT NULL)) \
             ORDER BY seq",
        )?;
        let mut groups: std::collections::HashMap<String, Vec<String>> = std::collections::HashMap::new();
        for row in stmt.query_map(params![session_id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))? {
            let (id, group) = row?;
            groups.entry(group).or_default().push(id);
        }
        if groups.is_empty() {
            return Ok(());
        }
        let group_of: std::collections::HashMap<&str, &str> =
            groups.iter().flat_map(|(group, ids)| ids.iter().map(move |id| (id.as_str(), group.as_str()))).collect();
        for message in messages.iter_mut().filter(|message| message.role == MessageRole::User) {
            if let Some(versions) = group_of.get(message.id.as_str()).and_then(|group| groups.get(*group)) {
                if versions.len() > 1 {
                    message.versions = versions.clone();
                }
            }
        }
        Ok(())
    }

    /// A message of the user's on the line of `owner_uid`'s conversation, as a
    /// new version of it is sent (chat-message-edit-branch-2026-11-30.md): its
    /// place (`seq`) and its files, in their order. `None` when there is no
    /// such message (another conversation's, one set aside, an answer).
    pub fn version_target(&self, session_id: &str, owner_uid: u32, message_id: &str) -> StoreResult<Option<(i64, Vec<StoredAttachment>)>> {
        let conn = self.reader();
        let seq: Option<i64> = conn
            .query_row(
                concat!(
                    "SELECT m.seq FROM ai_chat_messages m JOIN ai_chat_sessions s ON s.id = m.session_id \
                     WHERE m.id = ?1 AND m.session_id = ?2 AND s.owner_uid = ?3 AND m.role = 'user' AND m.hidden = 0 AND ",
                    m_on_line!()
                ),
                params![message_id, session_id, owner_uid as i64],
                |row| row.get(0),
            )
            .optional()?;
        let Some(seq) = seq else { return Ok(None) };
        let mut stmt = conn.prepare(
            "SELECT id, position, kind, name, mime, size, truncated, preview, server_file \
             FROM ai_chat_attachments WHERE message_id = ?1 ORDER BY position",
        )?;
        let files = stmt
            .query_map(params![message_id], |row| {
                Ok(StoredAttachment {
                    row: ChatAttachmentRow {
                        id: row.get(0)?,
                        position: row.get(1)?,
                        kind: row.get(2)?,
                        name: row.get(3)?,
                        mime: row.get(4)?,
                        size: row.get(5)?,
                        truncated: row.get::<_, i64>(6)? != 0,
                        preview: row.get(7)?,
                    },
                    server_file: row.get(8)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Some((seq, files)))
    }

    /// The version `chosen` of a message of the user's brought back onto the
    /// line, and the version that was there set aside under its own id with
    /// what follows it (chat-message-edit-branch-2026-11-30.md). `false` when
    /// `chosen` is on the line already. Refused when it is no version of a
    /// message whose place is on the line (one set aside inside another
    /// version is picked from there), or a turn still writes the line.
    pub fn switch_version(&self, session_id: &str, owner_uid: u32, chosen: &str) -> StoreResult<bool> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let owned: i64 = tx.query_row(
            "SELECT COUNT(*) FROM ai_chat_sessions WHERE id = ?1 AND owner_uid = ?2",
            params![session_id, owner_uid as i64],
            |row| row.get(0),
        )?;
        if owned == 0 {
            return Err("chat session not found".into());
        }
        let found: Option<(Option<String>, Option<String>, String)> = tx
            .query_row(
                "SELECT stashed_in, fork_of, role FROM ai_chat_messages WHERE id = ?1 AND session_id = ?2",
                params![chosen, session_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((stashed_in, fork_of, role)) = found else {
            return Err("no such message in the conversation".into());
        };
        if role != MessageRole::User.as_str() {
            return Err("only a message of the user's has versions".into());
        }
        match stashed_in.as_deref() {
            None => return Ok(false),
            Some(under) if under != chosen => return Err("the version is set aside inside another one".into()),
            Some(_) => {}
        }
        let group = fork_of.unwrap_or_else(|| chosen.to_string());
        let shown: Option<(String, i64)> = tx
            .query_row(
                concat!(
                    "SELECT id, seq FROM ai_chat_messages WHERE session_id = ?1 AND role = 'user' AND (id = ?2 OR fork_of = ?2) AND ",
                    on_line!()
                ),
                params![session_id, group],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((shown, from)) = shown else {
            return Err("the message's place is not on the line".into());
        };
        refuse_while_written(&tx, session_id)?;
        tx.execute(
            concat!("UPDATE ai_chat_messages SET stashed_in = ?3 WHERE session_id = ?1 AND seq >= ?2 AND ", on_line!()),
            params![session_id, from, shown],
        )?;
        tx.execute("UPDATE ai_chat_messages SET stashed_in = NULL WHERE session_id = ?1 AND stashed_in = ?2", params![session_id, chosen])?;
        tx.execute(
            "UPDATE ai_chat_sessions SET updated_at = ?2 WHERE id = ?1",
            params![session_id, crate::common::util::unix_now_secs_i64()],
        )?;
        tx.commit()?;
        Ok(true)
    }

    /// Whether the conversation showed the file of the tree `file_uuid`: a
    /// row of a shown message's `presented_files` or `sources`, or of an
    /// `uploaded` list in its trace (what a card saved), names it by its
    /// `uuid`. What a conversation's share link lets its visitor read of the
    /// owner's files (chat-share-link-2026-11-22.md). `instr` narrows the
    /// rows; the JSON decides, so a uuid that only appears in the text does
    /// not count.
    pub fn session_shows_file(&self, session_id: &str, file_uuid: &str) -> StoreResult<bool> {
        let file_uuid = file_uuid.trim();
        if file_uuid.is_empty() {
            return Ok(false);
        }
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(
            concat!(
                "SELECT presented_files, sources, tool_trace FROM ai_chat_messages \
                 WHERE session_id = ?1 AND hidden = 0 AND role <> 'system' AND ",
                on_line!(),
                " AND (instr(presented_files, ?2) > 0 OR instr(sources, ?2) > 0 OR instr(tool_trace, ?2) > 0)"
            ),
        )?;
        let rows = stmt.query_map(params![session_id, file_uuid], |row| {
            Ok((
                row.get::<_, Option<String>>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })?;
        for row in rows {
            let (presented, sources, trace) = row?;
            if shown_file_rows(presented.as_deref(), sources.as_deref(), trace.as_deref())
                .any(|uuid| uuid == file_uuid)
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// One message of a session the caller owns, without its attachments.
    pub fn get_owned_message(
        &self,
        session_id: &str,
        owner_uid: u32,
        message_id: &str,
    ) -> StoreResult<Option<ChatMessage>> {
        let conn = self.reader();
        let message = conn
            .query_row(
                &format!(
                    "SELECT {MESSAGE_COLUMNS} FROM ai_chat_messages \
                     WHERE id = ?1 AND session_id = ?2 \
                       AND session_id IN (SELECT id FROM ai_chat_sessions WHERE owner_uid = ?3)"
                ),
                params![message_id, session_id, owner_uid as i64],
                map_message,
            )
            .optional()?;
        Ok(message)
    }

    /// Hang the attachments of `messages` (rows of `session_id` with a seq
    /// in `seqs`, end excluded) off them.
    fn attach(conn: &Connection, session_id: &str, seqs: (i64, i64), messages: &mut [ChatMessage]) -> StoreResult<()> {
        let mut attachments = conn.prepare(
            "SELECT a.message_id, a.id, a.position, a.kind, a.name, a.mime, a.size, a.truncated, \
                    a.preview \
             FROM ai_chat_attachments a \
             JOIN ai_chat_messages m ON m.id = a.message_id \
             WHERE m.session_id = ?1 AND m.seq >= ?2 AND m.seq < ?3 ORDER BY a.position ASC",
        )?;
        let rows = attachments
            .query_map(params![session_id, seqs.0, seqs.1], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    ChatAttachmentRow {
                        id: row.get(1)?,
                        position: row.get(2)?,
                        kind: row.get(3)?,
                        name: row.get(4)?,
                        mime: row.get(5)?,
                        size: row.get(6)?,
                        truncated: row.get::<_, i64>(7)? != 0,
                        preview: row.get(8)?,
                    },
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let index: std::collections::HashMap<String, usize> =
            messages.iter().enumerate().map(|(at, message)| (message.id.clone(), at)).collect();
        for (message_id, attachment) in rows {
            if let Some(&at) = index.get(&message_id) {
                messages[at].attachments.push(attachment);
            }
        }
        Ok(())
    }

    /// The prompt history for the next turn: the newest `limit` messages
    /// before `before_seq`, oldest first.
    ///
    /// `model_content` wins over `content` — what the model was given is not
    /// what the bubble shows (attachments were folded in), and a turn has to
    /// see the same text the previous one ran with.
    pub fn history_for_prompt(
        &self,
        session_id: &str,
        before_seq: i64,
        limit: i64,
    ) -> StoreResult<Vec<PromptEntry>> {
        if limit <= 0 {
            return Ok(Vec::new());
        }
        let conn = self.reader();
        let mut stmt = conn.prepare(
            concat!(
                "SELECT role, COALESCE(NULLIF(model_content, ''), content) \
                 FROM ai_chat_messages \
                 WHERE session_id = ?1 AND seq < ?2 AND status <> 'streaming' AND ",
                on_line!(),
                " ORDER BY seq DESC LIMIT ?3"
            ),
        )?;
        let mut entries = stmt
            .query_map(params![session_id, before_seq, limit], |row| {
                Ok(PromptEntry {
                    role: MessageRole::from_name(&row.get::<_, String>(0)?),
                    content: row.get(1)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        entries.retain(|entry| !entry.content.trim().is_empty());
        entries.reverse();
        Ok(entries)
    }

    /// The newest `limit` messages the conversation shows (not the hidden
    /// ones nor `system`), oldest first, as their bubbles show them. What the
    /// next message is guessed from (chat-input-suggestion-2026-11-28.md).
    pub fn shown_tail(&self, session_id: &str, limit: i64) -> StoreResult<Vec<ShownMessage>> {
        if limit <= 0 {
            return Ok(Vec::new());
        }
        let conn = self.reader();
        let mut stmt = conn.prepare(
            concat!(
                "SELECT role, status, content, row_id FROM ai_chat_messages \
                 WHERE session_id = ?1 AND hidden = 0 AND role <> 'system' AND ",
                on_line!(),
                " ORDER BY seq DESC LIMIT ?2"
            ),
        )?;
        let mut tail = stmt
            .query_map(params![session_id, limit], |row| {
                Ok(ShownMessage {
                    role: MessageRole::from_name(&row.get::<_, String>(0)?),
                    status: MessageStatus::from_name(&row.get::<_, String>(1)?),
                    content: row.get(2)?,
                    row_id: row.get(3)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        tail.reverse();
        Ok(tail)
    }

    /// Whether the conversation has read something: what the user can see,
    /// search results, MCP results, or an attachment, any of which can hold
    /// words aimed at the model (security-review-2026-10-07.md SC-51). A flag
    /// the turns set (`mark_session_read`), not something worked out from
    /// what they stored (security-review-2026-10-10.md SD-65). A session that
    /// is not there counts as having read.
    pub fn session_has_read(&self, session_id: &str) -> StoreResult<bool> {
        let conn = self.reader();
        let flag: Option<i64> = conn
            .query_row(
                "SELECT has_read FROM ai_chat_sessions WHERE id = ?1",
                params![session_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(flag.is_none_or(|flag| flag != 0))
    }

    /// Set the flag [`Self::session_has_read`] reads. Never cleared: editing
    /// a message cuts the history, not what the model already saw.
    pub fn mark_session_read(&self, session_id: &str) -> StoreResult<()> {
        let conn = self.writer();
        conn.execute(
            "UPDATE ai_chat_sessions SET has_read = 1 WHERE id = ?1 AND has_read = 0",
            params![session_id],
        )?;
        Ok(())
    }

    /// Append a message and bump the session's `updated_at`. Returns the new
    /// row's id and seq.
    ///
    /// `seq` is allocated inside the same write transaction as the insert, so
    /// two turns racing on one session cannot land on the same number.
    pub fn append_message(
        &self,
        session_id: &str,
        owner_uid: u32,
        role: MessageRole,
        content: &str,
        model_content: Option<&str>,
        status: MessageStatus,
        hidden: bool,
    ) -> StoreResult<(String, i64)> {
        self.append_in(session_id, owner_uid, role, content, model_content, status, hidden, None)
    }

    /// The user's message sent again as a new version of `edited`, a message
    /// of the user's on the line (chat-message-edit-branch-2026-11-30.md): the
    /// line from `edited` on is set aside under `edited`'s id, and the new
    /// version takes its place, in one transaction. Refused, with nothing set
    /// aside, when `edited` is not such a message or a turn still writes the
    /// line.
    pub fn append_version(
        &self,
        session_id: &str,
        owner_uid: u32,
        edited: &str,
        content: &str,
        model_content: Option<&str>,
    ) -> StoreResult<(String, i64)> {
        self.append_in(session_id, owner_uid, MessageRole::User, content, model_content, MessageStatus::Complete, false, Some(edited))
    }

    #[allow(clippy::too_many_arguments)]
    fn append_in(
        &self,
        session_id: &str,
        owner_uid: u32,
        role: MessageRole,
        content: &str,
        model_content: Option<&str>,
        status: MessageStatus,
        hidden: bool,
        edited: Option<&str>,
    ) -> StoreResult<(String, i64)> {
        let id = new_id();
        let now = crate::common::util::unix_now_secs_i64();
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let owned: i64 = tx.query_row(
            "SELECT COUNT(*) FROM ai_chat_sessions WHERE id = ?1 AND owner_uid = ?2",
            params![session_id, owner_uid as i64],
            |row| row.get(0),
        )?;
        if owned == 0 {
            return Err("chat session not found".into());
        }
        let fork_of = match edited {
            None => None,
            Some(edited) => Some(set_line_aside_from(&tx, session_id, edited)?),
        };
        // Every row counts, the ones set aside too: a number is never given twice.
        let seq: i64 = tx.query_row(
            "SELECT COALESCE(MAX(seq), 0) + 1 FROM ai_chat_messages WHERE session_id = ?1",
            params![session_id],
            |row| row.get(0),
        )?;
        tx.execute(
            "INSERT INTO ai_chat_messages \
             (id, session_id, seq, role, content, model_content, hidden, status, created_at, updated_at, fork_of) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10)",
            params![
                id,
                session_id,
                seq,
                role.as_str(),
                clamp_chars(content, MAX_CONTENT_CHARS),
                model_content.map(|text| clamp_chars(text, MAX_CONTENT_CHARS)),
                i64::from(hidden),
                status.as_str(),
                now,
                fork_of,
            ],
        )?;
        tx.execute(
            "UPDATE ai_chat_sessions SET updated_at = ?2 WHERE id = ?1",
            params![session_id, now],
        )?;
        if !hidden && role != MessageRole::System {
            index_message_text(&tx, session_id, &id, content)?;
        }
        tx.commit()?;
        Ok((id, seq))
    }

    /// Fill in an assistant row once its turn is over.
    pub fn finish_message(
        &self,
        message_id: &str,
        completion: &MessageCompletion,
    ) -> StoreResult<()> {
        let now = crate::common::util::unix_now_secs_i64();
        let thinking = completion.thinking.as_deref().filter(|text| !text.trim().is_empty());
        let summary = match (thinking, &completion.thinking_summary) {
            (None, _) => ThinkingSummary::default(),
            (Some(_), Some(summary)) => summary.clone(),
            (Some(text), None) => ThinkingSummary { chars: text.chars().count() as i64, tail: thinking_tail(text) },
        };
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        tx.execute(
            "UPDATE ai_chat_messages SET \
                content = ?2, thinking = ?3, tool_trace = ?4, sources = ?5, \
                presented_files = ?6, todos = ?7, status = ?8, updated_at = ?9, \
                thinking_chars = ?10, thinking_tail = ?11, \
                generated_tokens = ?12, generating_ms = ?13 \
             WHERE id = ?1",
            params![
                message_id,
                clamp_chars(&completion.content, MAX_CONTENT_CHARS),
                thinking.map(|text| clamp_chars(text, MAX_THINKING_CHARS)),
                json_column(completion.tool_trace.as_ref()),
                json_column(completion.sources.as_ref()),
                json_column(completion.presented_files.as_ref()),
                json_column(completion.todos.as_ref()),
                completion.status.unwrap_or(MessageStatus::Complete).as_str(),
                now,
                summary.chars,
                summary.tail,
                completion.generation.map(|speed| i64::try_from(speed.tokens).unwrap_or(i64::MAX)),
                completion.generation.map(|speed| i64::try_from(speed.ms).unwrap_or(i64::MAX)),
            ],
        )?;
        tx.execute(
            "UPDATE ai_chat_sessions SET updated_at = ?2 \
             WHERE id = (SELECT session_id FROM ai_chat_messages WHERE id = ?1)",
            params![message_id, now],
        )?;
        let visible: Option<String> = tx
            .query_row(
                "SELECT session_id FROM ai_chat_messages \
                 WHERE id = ?1 AND hidden = 0 AND role IN ('user', 'assistant')",
                params![message_id],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(session_id) = visible {
            index_message_text(&tx, &session_id, message_id, &completion.content)?;
        }
        tx.commit()?;
        Ok(())
    }

    /// What the turn added to what the model reads next time, put after what
    /// the row holds already (a continuation after an approved card adds to the
    /// turn that stopped for it): `items` are the router's `transcript_append`,
    /// kept whole.
    pub fn append_transcript(&self, message_id: &str, items: &[Value]) -> StoreResult<()> {
        if items.is_empty() {
            return Ok(());
        }
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let held: Option<String> = tx
            .query_row("SELECT transcript FROM ai_chat_messages WHERE id = ?1", params![message_id], |row| row.get(0))
            .optional()?
            .flatten();
        let mut all: Vec<Value> = held.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default();
        all.extend(items.iter().cloned());
        tx.execute("UPDATE ai_chat_messages SET transcript = ?2 WHERE id = ?1", params![message_id, serde_json::to_string(&all).map_err(|error| error.to_string())?])?;
        tx.commit()?;
        Ok(())
    }

    /// The messages the next turn is given of the turns before `before_seq`,
    /// the router's own form, oldest first. A turn the router wrote down
    /// (`transcript`) is given as it came, with the calls and the thinking's
    /// signatures; a turn with none (its stream was lost) is the user's
    /// message and the answer as text. At most the newest `limit` rows.
    pub fn transcript_for_prompt(&self, session_id: &str, before_seq: i64, limit: i64) -> StoreResult<Vec<Value>> {
        if limit <= 0 {
            return Ok(Vec::new());
        }
        let conn = self.reader();
        let mut stmt = conn.prepare(
            concat!(
                "SELECT role, COALESCE(NULLIF(model_content, ''), content), transcript \
                 FROM ai_chat_messages \
                 WHERE session_id = ?1 AND seq < ?2 AND status <> 'streaming' AND ",
                on_line!(),
                " ORDER BY seq DESC LIMIT ?3"
            ),
        )?;
        let mut rows = stmt
            .query_map(params![session_id, before_seq, limit], |row| {
                Ok((MessageRole::from_name(&row.get::<_, String>(0)?), row.get::<_, String>(1)?, row.get::<_, Option<String>>(2)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        rows.reverse();
        let mut messages: Vec<Value> = Vec::new();
        let mut asked: Option<String> = None;
        for (role, content, transcript) in rows {
            match role {
                // Only a user message an answer follows is the prompt's: the
                // answer's own transcript holds the one it answered.
                MessageRole::User => asked = Some(content),
                MessageRole::Assistant => {
                    let written: Option<Vec<Value>> = transcript.and_then(|text| serde_json::from_str(&text).ok()).filter(|items: &Vec<Value>| !items.is_empty());
                    match written {
                        // A message the router left with neither words nor calls
                        // (the call it made was a card, taken out until it is
                        // answered) is not given: a model's server refuses an
                        // empty one.
                        Some(items) => messages.extend(items.into_iter().filter(|message| !is_empty_assistant(message))),
                        None => {
                            if let Some(question) = asked.take().filter(|text| !text.trim().is_empty()) {
                                messages.push(serde_json::json!({"role": "user", "content": question}));
                            }
                            if !content.trim().is_empty() {
                                messages.push(serde_json::json!({"role": "assistant", "content": content}));
                            }
                        }
                    }
                    asked = None;
                }
                MessageRole::System => {}
            }
        }
        Ok(messages)
    }

    /// Record the row that answers an assistant message, when its turn
    /// opens it (`row_id`).
    pub fn set_message_row(&self, message_id: &str, row_id: &str) -> StoreResult<()> {
        self.writer().execute("UPDATE ai_chat_messages SET row_id = ?2 WHERE id = ?1", params![message_id, row_id])?;
        Ok(())
    }

    /// One message by id, without its attachments. Used when a continuation
    /// folds itself into the assistant row it is extending.
    pub fn get_message(&self, message_id: &str) -> StoreResult<Option<ChatMessage>> {
        let conn = self.reader();
        let message = conn
            .query_row(
                &format!("SELECT {MESSAGE_COLUMNS} FROM ai_chat_messages WHERE id = ?1"),
                params![message_id],
                map_message,
            )
            .optional()?;
        Ok(message)
    }

    /// Whether a session already holds a visible message. Used to decide
    /// whether the first user message should name the session.
    pub fn has_visible_messages(&self, session_id: &str) -> StoreResult<bool> {
        let conn = self.reader();
        let count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM ai_chat_messages WHERE session_id = ?1 AND hidden = 0",
            params![session_id],
            |row| row.get(0),
        )?;
        Ok(count > 0)
    }

    /// Drop everything from `from_seq` onwards — what editing or retrying a
    /// message does. Returns the attachment ids whose bytes the caller must
    /// unlink.
    pub fn truncate_from(
        &self,
        session_id: &str,
        owner_uid: u32,
        from_seq: i64,
    ) -> StoreResult<Vec<String>> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let owned: i64 = tx.query_row(
            "SELECT COUNT(*) FROM ai_chat_sessions WHERE id = ?1 AND owner_uid = ?2",
            params![session_id, owner_uid as i64],
            |row| row.get(0),
        )?;
        if owned == 0 {
            return Err("chat session not found".into());
        }
        // A message taken back (a stop): the line from `from_seq` on, and what hangs
        // under it, goes; the other versions of the message cut at (the version sent
        // before, with what followed it) stay, and the newest of them comes back on the
        // line, as the conversation stood before this version was sent
        // (chat-message-edit-branch-2026-11-30.md). Further down, a message's other
        // versions hang under what goes, and go with it.
        let mut gone: Vec<String> = {
            let mut stmt = tx.prepare(concat!("SELECT id FROM ai_chat_messages WHERE session_id = ?1 AND seq >= ?2 AND ", on_line!(), " ORDER BY seq"))?;
            let ids = stmt.query_map(params![session_id, from_seq], |row| row.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
            ids
        };
        let cut_at = gone.first().cloned();
        let cut_group: Option<(String, String)> = match cut_at.as_deref() {
            Some(id) => tx
                .query_row("SELECT role, COALESCE(fork_of, id) FROM ai_chat_messages WHERE id = ?1", params![id], |row| Ok((row.get(0)?, row.get(1)?)))
                .optional()?,
            None => None,
        };
        let mut seen: std::collections::HashSet<String> = gone.iter().cloned().collect();
        let mut at = 0;
        while at < gone.len() {
            let id = gone[at].clone();
            at += 1;
            let versions_too = Some(&id) != cut_at.as_ref();
            let mut stmt = tx.prepare(
                "SELECT id FROM ai_chat_messages WHERE session_id = ?1 AND ( \
                   stashed_in = ?2 \
                   OR (?3 AND fork_of = (SELECT COALESCE(fork_of, id) FROM ai_chat_messages WHERE id = ?2 AND role = 'user')) \
                   OR (?3 AND id = (SELECT COALESCE(fork_of, id) FROM ai_chat_messages WHERE id = ?2 AND role = 'user')))",
            )?;
            let hanging = stmt.query_map(params![session_id, id, versions_too], |row| row.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
            for next in hanging {
                if seen.insert(next.clone()) {
                    gone.push(next);
                }
            }
        }
        let mut attachment_ids = Vec::new();
        for id in &gone {
            let mut stmt = tx.prepare("SELECT id FROM ai_chat_attachments WHERE message_id = ?1")?;
            let ids = stmt.query_map(params![id], |row| row.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
            attachment_ids.extend(ids);
            tx.execute("DELETE FROM ai_chat_messages WHERE id = ?1 AND session_id = ?2", params![id, session_id])?;
        }
        // The newest other version of the message cut at, back on the line.
        if let Some((role, group)) = cut_group.filter(|(role, _)| role == MessageRole::User.as_str()) {
            let _ = role;
            let back: Option<String> = tx
                .query_row(
                    "SELECT id FROM ai_chat_messages WHERE session_id = ?1 AND role = 'user' AND (id = ?2 OR fork_of = ?2) AND stashed_in = id \
                     ORDER BY seq DESC LIMIT 1",
                    params![session_id, group],
                    |row| row.get(0),
                )
                .optional()?;
            if let Some(back) = back {
                tx.execute("UPDATE ai_chat_messages SET stashed_in = NULL WHERE session_id = ?1 AND stashed_in = ?2", params![session_id, back])?;
            }
        }
        tx.execute(
            "UPDATE ai_chat_sessions SET updated_at = ?2 WHERE id = ?1",
            params![session_id, crate::common::util::unix_now_secs_i64()],
        )?;
        tx.commit()?;
        Ok(attachment_ids)
    }

    // ---------------------------------------------------------------
    // Search across conversations
    // ---------------------------------------------------------------

    /// Conversations of `owner_uid` whose messages hold every word of
    /// `query`, best match first, one hit (the best message) per conversation.
    pub fn search_messages(
        &self,
        owner_uid: u32,
        query: &str,
        limit: i64,
    ) -> StoreResult<Vec<ChatSearchHit>> {
        // A one-kanji word is looked up in `kanji`, every other word in
        // `grams` (PA-328).
        let Some(expression) = text_tokens::fts_match_query_with_kanji(query, "grams", "kanji")
        else {
            return Ok(Vec::new());
        };
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT f.session_id, f.message_id FROM ai_chat_messages_fts f \
             JOIN ai_chat_sessions s ON s.id = f.session_id \
             WHERE ai_chat_messages_fts MATCH ?1 AND s.owner_uid = ?2 \
             ORDER BY bm25(ai_chat_messages_fts) LIMIT ?3",
        )?;
        let rows = match stmt.query_map(
            params![expression, owner_uid as i64, SEARCH_CANDIDATES],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        ) {
            Ok(rows) => rows.collect::<Result<Vec<_>, _>>()?,
            // A query FTS5 cannot parse is the user's typing, not a failure.
            Err(_) => return Ok(Vec::new()),
        };
        let words = text_tokens::unique_tokens(query);
        let mut seen = std::collections::HashSet::new();
        let mut hits = Vec::new();
        for (session_id, message_id) in rows {
            if hits.len() as i64 >= limit.clamp(1, 100) {
                break;
            }
            // A conversation counts once, by its best hit on the line it shows: a hit in
            // a version set aside is passed over, not the conversation.
            if seen.contains(&session_id) {
                continue;
            }
            let hit = conn
                .query_row(
                    concat!(
                        "SELECT s.id, s.title, s.updated_at, m.id, m.seq, m.role, m.content \
                         FROM ai_chat_messages m JOIN ai_chat_sessions s ON s.id = m.session_id \
                         WHERE m.id = ?1 AND s.owner_uid = ?2 AND ",
                        m_on_line!()
                    ),
                    params![message_id, owner_uid as i64],
                    |row| {
                        Ok(ChatSearchHit {
                            session_id: row.get(0)?,
                            title: row.get(1)?,
                            updated_at: row.get(2)?,
                            message_id: row.get(3)?,
                            seq: row.get(4)?,
                            role: row.get(5)?,
                            snippet: search_snippet(&row.get::<_, String>(6)?, &words),
                        })
                    },
                )
                .optional()?;
            if hit.is_some() {
                seen.insert(session_id.clone());
            }
            hits.extend(hit);
        }
        Ok(hits)
    }

    /// Index the messages the search does not know yet. Run at start: it is
    /// how conversations written before the index existed become findable,
    /// and a no-op afterwards.
    pub fn backfill_search_index(&self) -> StoreResult<usize> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let missing = {
            let mut stmt = tx.prepare(
                "SELECT m.session_id, m.id, m.content FROM ai_chat_messages m \
                 WHERE m.hidden = 0 AND m.role IN ('user', 'assistant') AND m.content != '' \
                   AND NOT EXISTS (SELECT 1 FROM ai_chat_messages_fts f WHERE f.message_id = m.id)",
            )?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            rows
        };
        for (session_id, message_id, content) in &missing {
            index_message_text(&tx, session_id, message_id, content)?;
        }
        tx.commit()?;
        Ok(missing.len())
    }

    // ---------------------------------------------------------------
    // Approval cards
    // ---------------------------------------------------------------

    /// Register an operation that waits for the user's click. Expired rows
    /// go first, and past `max_per_owner` the owner's own oldest ones: the cap
    /// is counted per user, so one user's cards cannot push out anyone
    /// else's (security-review-fixes-2026-10-06.md SR-65).
    /// How many cards wait in a conversation that were made at `since` or after
    /// (a schedule's run that stopped at one says so: schedule-unattended-access-2026-11-28.md).
    pub fn pending_operations_since(&self, session_id: &str, since: i64) -> StoreResult<i64> {
        Ok(self.reader().query_row(
            "SELECT COUNT(*) FROM ai_chat_pending_operations WHERE session_id = ?1 AND created_at >= ?2",
            params![session_id, since],
            |row| row.get(0),
        )?)
    }

    pub fn put_pending_operation(
        &self,
        operation_id: &str,
        owner_uid: u32,
        session_id: Option<&str>,
        operation: &Value,
        ttl_secs: i64,
        max_per_owner: i64,
    ) -> StoreResult<()> {
        let now = crate::common::util::unix_now_secs_i64();
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        tx.execute(
            "DELETE FROM ai_chat_pending_operations WHERE created_at < ?1",
            params![now - ttl_secs.max(1)],
        )?;
        let count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM ai_chat_pending_operations \
             WHERE owner_uid = ?2 AND operation_id != ?1",
            params![operation_id, owner_uid as i64],
            |row| row.get(0),
        )?;
        let excess = count - (max_per_owner.max(1) - 1);
        if excess > 0 {
            tx.execute(
                "DELETE FROM ai_chat_pending_operations WHERE operation_id IN (\
                   SELECT operation_id FROM ai_chat_pending_operations \
                   WHERE owner_uid = ?3 AND operation_id != ?1 \
                   ORDER BY created_at, operation_id LIMIT ?2)",
                params![operation_id, excess, owner_uid as i64],
            )?;
        }
        // A session that is gone (or never existed) must not fail the
        // registration; the card then simply is not tied to one.
        let session_id = match session_id {
            Some(id) => tx
                .query_row(
                    "SELECT id FROM ai_chat_sessions WHERE id = ?1 AND owner_uid = ?2",
                    params![id, owner_uid as i64],
                    |row| row.get::<_, String>(0),
                )
                .optional()?,
            None => None,
        };
        // An id is its owner's: a card kept again under it replaces the owner's own
        // row, and never another user's (the ids of the chat server's cards are the
        // chat server's to make; one that came again for someone else is not kept).
        let kept = tx.execute(
            "INSERT INTO ai_chat_pending_operations \
             (operation_id, owner_uid, session_id, operation, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5) \
             ON CONFLICT(operation_id) DO UPDATE SET session_id = excluded.session_id, operation = excluded.operation, created_at = excluded.created_at \
             WHERE ai_chat_pending_operations.owner_uid = excluded.owner_uid",
            params![
                operation_id,
                owner_uid as i64,
                session_id,
                operation.to_string(),
                now
            ],
        )?;
        if kept == 0 {
            tracing::warn!(operation_id, "AI chat: a card's id is another user's: it is not kept");
        }
        tx.commit()?;
        Ok(())
    }

    /// Take a registered operation out, for running it. Someone else's
    /// operation is refused and left where it is.
    pub fn take_pending_operation(
        &self,
        operation_id: &str,
        owner_uid: u32,
        ttl_secs: i64,
    ) -> StoreResult<PendingTake> {
        let now = crate::common::util::unix_now_secs_i64();
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let row: Option<(i64, String, Option<String>)> = tx
            .query_row(
                "SELECT owner_uid, operation, session_id FROM ai_chat_pending_operations \
                 WHERE operation_id = ?1 AND created_at >= ?2",
                params![operation_id, now - ttl_secs.max(1)],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((owner, operation, session_id)) = row else {
            return Ok(PendingTake::Missing);
        };
        if owner != owner_uid as i64 {
            return Ok(PendingTake::Forbidden);
        }
        tx.execute(
            "DELETE FROM ai_chat_pending_operations WHERE operation_id = ?1",
            params![operation_id],
        )?;
        tx.commit()?;
        Ok(serde_json::from_str(&operation)
            .map(|operation| PendingTake::Found { operation, session_id })
            .unwrap_or(PendingTake::Missing))
    }

    /// Rewrite the approval card `operation_id` in the stored trace: the
    /// newest assistant row of `session_id` holding it, the card item whose
    /// `pending_operation` names it. `settle` gets that item. The card's
    /// outcome lived only on the screen that clicked, so a reload drew the
    /// card waiting again and its button answered 409
    /// (chat-ui-feedback-2026-10-29.md U3b). False when no row holds it.
    pub fn settle_trace_card(
        &self,
        session_id: &str,
        operation_id: &str,
        settle: impl FnOnce(&mut Map<String, Value>),
    ) -> StoreResult<bool> {
        let needle = serde_json::to_string(operation_id)?;
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let row: Option<(String, String)> = tx
            .query_row(
                "SELECT id, tool_trace FROM ai_chat_messages \
                 WHERE session_id = ?1 AND role = 'assistant' AND instr(tool_trace, ?2) > 0 \
                 ORDER BY seq DESC LIMIT 1",
                params![session_id, needle],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((message_id, text)) = row else {
            return Ok(false);
        };
        let mut trace: Value = serde_json::from_str(&text)?;
        let card = trace.as_array_mut().and_then(|items| {
            items.iter_mut().rev().filter_map(Value::as_object_mut).find(|item| {
                item.get("pending_operation").and_then(|pending| pending.get("operation_id")).and_then(Value::as_str)
                    == Some(operation_id)
            })
        });
        let Some(card) = card else {
            return Ok(false);
        };
        settle(card);
        let Some(text) = json_column(Some(&trace)) else {
            return Ok(false);
        };
        tx.execute("UPDATE ai_chat_messages SET tool_trace = ?2 WHERE id = ?1", params![message_id, text])?;
        tx.commit()?;
        Ok(true)
    }

    /// The assistant message of `session_id` whose trace holds the card
    /// `operation_id` (the one [`Self::settle_trace_card`] settles): where
    /// what the card makes in the conversation is filed.
    pub fn message_holding_card(&self, session_id: &str, operation_id: &str) -> StoreResult<Option<String>> {
        let needle = serde_json::to_string(operation_id)?;
        let conn = self.reader();
        Ok(conn
            .query_row(
                concat!(
                    "SELECT id FROM ai_chat_messages \
                     WHERE session_id = ?1 AND role = 'assistant' AND instr(tool_trace, ?2) > 0 AND ",
                    on_line!(),
                    " ORDER BY seq DESC LIMIT 1"
                ),
                params![session_id, needle],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// The turns this process is reading from the chat server, so that a
    /// restart can stop what it left running there (`ai_chat_running_turns`).
    /// A turn that is followed on (the decision on a card) is the same turn.
    pub fn begin_running_turn(&self, turn_id: &str, owner_uid: u32) -> StoreResult<()> {
        self.writer().execute(
            "INSERT INTO ai_chat_running_turns (turn_id, owner_uid, started_at) VALUES (?1, ?2, ?3) \
             ON CONFLICT(turn_id) DO UPDATE SET owner_uid = excluded.owner_uid, started_at = excluded.started_at",
            params![turn_id, owner_uid as i64, crate::common::util::unix_now_secs_i64()],
        )?;
        Ok(())
    }

    /// The message a running turn writes, once it is opened.
    pub fn attach_running_turn(&self, turn_id: &str, message_id: &str) -> StoreResult<()> {
        self.writer().execute("UPDATE ai_chat_running_turns SET message_id = ?2 WHERE turn_id = ?1", params![turn_id, message_id])?;
        Ok(())
    }

    /// The turn's stream is over (it ended, or it was stopped): it is not this
    /// process's to stop any more.
    pub fn end_running_turn(&self, turn_id: &str) -> StoreResult<()> {
        self.writer().execute("DELETE FROM ai_chat_running_turns WHERE turn_id = ?1", params![turn_id])?;
        Ok(())
    }

    /// (the turn, its user) of each turn a process left running.
    pub fn running_turns(&self) -> StoreResult<Vec<(String, u32)>> {
        let conn = self.reader();
        let mut stmt = conn.prepare("SELECT turn_id, owner_uid FROM ai_chat_running_turns ORDER BY started_at, turn_id")?;
        let turns = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? as u32)))?.collect::<Result<Vec<_>, _>>()?;
        Ok(turns)
    }

    /// Rows nothing is going to finish: the message a turn that was running
    /// when the process died was writing, and any row left `streaming`. Each
    /// is `stopped`, and says so in its words (`note`) after what it had, so
    /// the conversation shows why the answer is not there.
    pub fn sweep_orphan_streaming(&self, note: &str) -> StoreResult<usize> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let mark = "UPDATE ai_chat_messages SET status = 'stopped', updated_at = ?2, \
                    content = CASE WHEN content = '' THEN ?1 ELSE content || char(10) || char(10) || ?1 END";
        let now = crate::common::util::unix_now_secs_i64();
        // A continuation after a card writes into the row that asked for the
        // card, which is `complete` until it ends.
        let swept = tx.execute(
            &format!("{mark} WHERE id IN (SELECT message_id FROM ai_chat_running_turns WHERE message_id IS NOT NULL) AND status <> 'stopped'"),
            params![note, now],
        )?;
        let streaming = tx.execute(&format!("{mark} WHERE status = 'streaming'"), params![note, now])?;
        tx.commit()?;
        Ok(swept + streaming)
    }

    // ---------------------------------------------------------------
    // Attachments
    // ---------------------------------------------------------------

    pub fn add_attachment(
        &self,
        message_id: &str,
        position: i64,
        kind: &str,
        name: &str,
        mime: &str,
        size: i64,
        truncated: bool,
        preview: Option<&str>,
    ) -> StoreResult<String> {
        self.add_attachment_as(&new_id(), message_id, position, kind, name, mime, size, truncated, preview)
    }

    /// [`Self::add_attachment`] under an id the caller made: the id the
    /// model was told in the turn's prompt, before the row existed
    /// (chat-files-2026-10-30.md).
    pub fn add_attachment_as(
        &self,
        id: &str,
        message_id: &str,
        position: i64,
        kind: &str,
        name: &str,
        mime: &str,
        size: i64,
        truncated: bool,
        preview: Option<&str>,
    ) -> StoreResult<String> {
        self.insert_attachment(
            id,
            message_id,
            Some(position),
            kind,
            name,
            mime,
            size,
            truncated,
            preview,
        )
    }

    /// An attachment after whatever the message already has.
    ///
    /// For what a tool leaves on the assistant message (`run_code`'s charts,
    /// `video_frames`' stills): one turn can call such a tool several times,
    /// and numbering each call's files from 0 hit `UNIQUE(message_id,
    /// position)` on the second call.
    pub fn append_attachment(
        &self,
        message_id: &str,
        kind: &str,
        name: &str,
        mime: &str,
        size: i64,
    ) -> StoreResult<String> {
        self.insert_attachment(&new_id(), message_id, None, kind, name, mime, size, false, None)
    }

    /// [`Self::append_attachment`] under an id the caller made, for bytes
    /// written before the row: a row whose bytes did not land would be drawn
    /// as a broken picture.
    pub fn append_attachment_with_id(
        &self,
        id: &str,
        message_id: &str,
        kind: &str,
        name: &str,
        mime: &str,
        size: i64,
    ) -> StoreResult<String> {
        self.insert_attachment(id, message_id, None, kind, name, mime, size, false, None)
    }

    /// An attachment under an id the caller already handed out: a media
    /// file uploaded ahead of its message keeps the id the model was told
    /// about (chat-media-input-2026-09-25.md 3-A).
    pub fn add_attachment_with_id(
        &self,
        id: &str,
        message_id: &str,
        position: i64,
        kind: &str,
        name: &str,
        mime: &str,
        size: i64,
    ) -> StoreResult<String> {
        self.insert_attachment(id, message_id, Some(position), kind, name, mime, size, false, None)
    }

    fn insert_attachment(
        &self,
        id: &str,
        message_id: &str,
        position: Option<i64>,
        kind: &str,
        name: &str,
        mime: &str,
        size: i64,
        truncated: bool,
        preview: Option<&str>,
    ) -> StoreResult<String> {
        let conn = self.writer();
        conn.execute(
            "INSERT INTO ai_chat_attachments \
             (id, message_id, position, kind, name, mime, size, truncated, preview, created_at) \
             VALUES (?1, ?2, COALESCE(?3, (SELECT COALESCE(MAX(position) + 1, 0) \
                 FROM ai_chat_attachments WHERE message_id = ?2)), ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                id,
                message_id,
                position,
                kind,
                clamp_chars(name, 512),
                clamp_chars(mime, 128),
                size,
                i64::from(truncated),
                preview.map(|text| clamp_chars(text, MAX_ATTACHMENT_PREVIEW_CHARS)),
                crate::common::util::unix_now_secs_i64(),
            ],
        )?;
        Ok(id.to_string())
    }

    /// The files of one conversation (what its messages carry), newest
    /// first, for the caller that owns it. Empty for another user's session.
    pub fn list_session_files(&self, session_id: &str, owner_uid: u32) -> StoreResult<Vec<SessionFile>> {
        let conn = self.reader();
        let mut statement = conn.prepare(
            "SELECT a.id, a.position, a.kind, a.name, a.mime, a.size, a.truncated, a.preview, m.role, a.server_file \
             FROM ai_chat_attachments a \
             JOIN ai_chat_messages m ON m.id = a.message_id \
             JOIN ai_chat_sessions s ON s.id = m.session_id \
             WHERE m.session_id = ?1 AND s.owner_uid = ?2 AND m.stashed_in IS NULL \
             ORDER BY m.seq DESC, a.position DESC",
        )?;
        let rows = statement
            .query_map(params![session_id, owner_uid as i64], |row| {
                Ok(SessionFile {
                    row: StoredAttachment {
                        row: ChatAttachmentRow {
                            id: row.get(0)?,
                            position: row.get(1)?,
                            kind: row.get(2)?,
                            name: row.get(3)?,
                            mime: row.get(4)?,
                            size: row.get(5)?,
                            truncated: row.get::<_, i64>(6)? != 0,
                            preview: row.get(7)?,
                        },
                        server_file: row.get(9)?,
                    },
                    made_by: MessageRole::from_name(&row.get::<_, String>(8)?),
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Delete the words a camera frame left (chat-camera-text-2026-10-30.md):
    /// the marker row's preview, and `strip` applied to its message's
    /// `model_content`, so the words are gone from what the next turn sends.
    ///
    /// Only between turns: a message of the conversation is still being
    /// written, and an earlier message must not change under it (a thinking
    /// signature binds to the messages before it). `marker_mime` is what the
    /// marker row's MIME type is. The frame is looked for in the conversation
    /// `session` of its owner only: another conversation's id is not found.
    pub fn remove_camera_words(
        &self,
        session: &str,
        attachment_id: &str,
        owner_uid: u32,
        marker_mime: &str,
        strip: &dyn Fn(&str) -> String,
    ) -> StoreResult<CameraWordsRemoval> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let found: Option<(String, String)> = tx
            .query_row(
                "SELECT m.id, m.session_id \
                 FROM ai_chat_attachments a \
                 JOIN ai_chat_messages m ON m.id = a.message_id \
                 JOIN ai_chat_sessions s ON s.id = m.session_id \
                 WHERE a.id = ?1 AND a.mime = ?2 AND s.owner_uid = ?3 AND s.id = ?4",
                params![attachment_id, marker_mime, owner_uid as i64, session],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((message_id, session_id)) = found else {
            return Ok(CameraWordsRemoval::NotFound);
        };
        let running: i64 = tx.query_row(
            "SELECT COUNT(*) FROM ai_chat_messages WHERE session_id = ?1 AND status = 'streaming'",
            params![session_id],
            |row| row.get(0),
        )?;
        if running > 0 {
            return Ok(CameraWordsRemoval::TurnRunning);
        }
        let model_content: Option<String> =
            tx.query_row("SELECT model_content FROM ai_chat_messages WHERE id = ?1", params![message_id], |row| row.get(0))?;
        if let Some(text) = model_content {
            tx.execute(
                "UPDATE ai_chat_messages SET model_content = ?2 WHERE id = ?1",
                params![message_id, strip(&text)],
            )?;
        }
        tx.execute("UPDATE ai_chat_attachments SET preview = NULL WHERE id = ?1", params![attachment_id])?;
        tx.commit()?;
        Ok(CameraWordsRemoval::Removed)
    }

    /// An attachment row of the conversation `session`, checked against its
    /// owner: another user's, another conversation's and an id that never was
    /// are all `None` (chat-file-isolation-2026-11-20.md). Returns the session id
    /// too, because the bytes are filed under it. `attachment_id` is the id of
    /// ours or the id the engine knows the file by (the model names it by the
    /// engine's); the row is always read back with ours.
    pub fn get_attachment(&self, attachment_id: &str, owner_uid: u32, session: &str) -> StoreResult<Option<(String, StoredAttachment)>> {
        self.find_attachment(attachment_id, owner_uid, session)
    }

    /// [`Self::get_attachment`]: the engine keeps one file per upload, so the id
    /// it gave may be on a file of several conversations; this one's is the one.
    pub fn find_attachment(&self, attachment_id: &str, owner_uid: u32, session: &str) -> StoreResult<Option<(String, StoredAttachment)>> {
        let conn = self.reader();
        let row = conn
            .query_row(
                "SELECT m.session_id, a.id, a.position, a.kind, a.name, a.mime, a.size, \
                        a.truncated, a.preview, a.server_file \
                 FROM ai_chat_attachments a \
                 JOIN ai_chat_messages m ON m.id = a.message_id \
                 JOIN ai_chat_sessions s ON s.id = m.session_id \
                 WHERE (a.id = ?1 OR a.server_file = ?1) AND s.owner_uid = ?2 AND m.session_id = ?3 \
                 ORDER BY (a.id = ?1) DESC, a.created_at DESC LIMIT 1",
                params![attachment_id, owner_uid as i64, session],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        StoredAttachment {
                            row: ChatAttachmentRow {
                                id: row.get(1)?,
                                position: row.get(2)?,
                                kind: row.get(3)?,
                                name: row.get(4)?,
                                mime: row.get(5)?,
                                size: row.get(6)?,
                                truncated: row.get::<_, i64>(7)? != 0,
                                preview: row.get(8)?,
                            },
                            server_file: row.get(9)?,
                        },
                    ))
                },
            )
            .optional()?;
        Ok(row)
    }

    /// The id of ours of the file of `session` that `id` names (ours or the
    /// router's): `id` itself when the conversation has no such file.
    pub fn attachment_id_in_session(&self, session_id: &str, id: &str) -> StoreResult<String> {
        let conn = self.reader();
        let found: Option<String> = conn
            .query_row(
                "SELECT a.id FROM ai_chat_attachments a JOIN ai_chat_messages m ON m.id = a.message_id \
                 WHERE m.session_id = ?1 AND (a.id = ?2 OR a.server_file = ?2) ORDER BY (a.id = ?2) DESC LIMIT 1",
                params![session_id, id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.unwrap_or_else(|| id.to_string()))
    }

    /// Records the id the chat server knows the file by.
    pub fn set_server_file(&self, attachment_id: &str, server_file: &str) -> StoreResult<()> {
        self.writer().execute("UPDATE ai_chat_attachments SET server_file = ?2 WHERE id = ?1", params![attachment_id, server_file])?;
        Ok(())
    }
}

impl AiChatStore {
    /// The bytes of the files `owner_uid`'s conversations hold: what they
    /// attached and what the tools made (the rows of `ai_chat_attachments`;
    /// the marker of a shared camera frame is a row of size 0). One of the
    /// two parts of what a user's chat files are held to
    /// (security-leftovers-fixes-2026-10-30.md 46b); the other is the
    /// recordings waiting to be sent.
    pub fn attachment_bytes_of(&self, owner_uid: u32) -> StoreResult<u64> {
        let conn = self.reader();
        let bytes: i64 = conn.query_row(
            "SELECT COALESCE(SUM(a.size), 0) \
             FROM ai_chat_attachments a \
             JOIN ai_chat_messages m ON m.id = a.message_id \
             JOIN ai_chat_sessions s ON s.id = m.session_id \
             WHERE s.owner_uid = ?1",
            params![owner_uid as i64],
            |row| row.get(0),
        )?;
        Ok(bytes.max(0) as u64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> AiChatStore {
        let db = Arc::new(Database::open_temp().unwrap());
        AiChatStore::new(db).unwrap()
    }

    /// SD-65: the flag starts off, `mark_session_read` sets it and nothing
    /// clears it.
    #[test]
    fn the_read_flag_is_kept() {
        let store = store();
        let plain = store.create_session(1000, None, None).unwrap();
        store
            .append_message(&plain.id, 1000, MessageRole::User, "q", None, MessageStatus::Complete, false)
            .unwrap();
        assert!(!store.session_has_read(&plain.id).unwrap());
        store.mark_session_read(&plain.id).unwrap();
        assert!(store.session_has_read(&plain.id).unwrap());
        assert!(store.session_has_read("missing").unwrap(), "no row counts as read");
    }

    #[test]
    fn sessions_are_scoped_to_their_owner() {
        let store = store();
        let mine = store.create_session(1000, Some("mine"), None).unwrap();
        store.create_session(1001, Some("theirs"), None).unwrap();

        let listed = store.list_sessions(1000, 50, 0).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, mine.id);
        assert!(store.get_session(&mine.id, 1001).unwrap().is_none());
        assert!(!store.delete_session(&mine.id, 1001).unwrap());
        assert!(store.delete_session(&mine.id, 1000).unwrap());
    }

    #[test]
    fn history_prefers_model_content_and_skips_streaming() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        store
            .append_message(
                &session.id,
                1000,
                MessageRole::User,
                "見て",
                Some("見て\n\n[添付] a.txt"),
                MessageStatus::Complete,
                false,
            )
            .unwrap();
        store
            .append_message(
                &session.id,
                1000,
                MessageRole::Assistant,
                "はい",
                None,
                MessageStatus::Complete,
                false,
            )
            .unwrap();
        // The turn in flight must not feed itself its own empty row.
        store
            .append_message(
                &session.id,
                1000,
                MessageRole::Assistant,
                "",
                None,
                MessageStatus::Streaming,
                false,
            )
            .unwrap();

        let history = store.history_for_prompt(&session.id, 99, 8).unwrap();
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].content, "見て\n\n[添付] a.txt");
        assert_eq!(history[1].content, "はい");
    }

    #[test]
    fn history_window_keeps_the_newest_in_order() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        for index in 0..6 {
            store
                .append_message(
                    &session.id,
                    1000,
                    MessageRole::User,
                    &format!("m{index}"),
                    None,
                    MessageStatus::Complete,
                    false,
                )
                .unwrap();
        }
        let history = store.history_for_prompt(&session.id, 99, 3).unwrap();
        let texts: Vec<_> = history.iter().map(|entry| entry.content.as_str()).collect();
        assert_eq!(texts, vec!["m3", "m4", "m5"]);
    }

    #[test]
    fn finishing_a_message_stores_the_trace_and_bumps_the_session() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        let (id, seq) = store
            .append_message(
                &session.id,
                1000,
                MessageRole::Assistant,
                "",
                None,
                MessageStatus::Streaming,
                false,
            )
            .unwrap();
        assert_eq!(seq, 1);
        store
            .finish_message(
                &id,
                &MessageCompletion {
                    content: "終わった".to_string(),
                    thinking: Some("  ".to_string()),
                    tool_trace: Some(serde_json::json!([{"type": "tool_start"}])),
                    sources: Some(serde_json::json!([])),
                    ..Default::default()
                },
            )
            .unwrap();

        let messages = store.list_messages(&session.id).unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].content, "終わった");
        assert_eq!(messages[0].status, MessageStatus::Complete);
        // Whitespace-only thinking and an empty array are not worth a column.
        assert!(messages[0].thinking.is_none());
        assert!(messages[0].sources.is_none());
        assert!(messages[0].tool_trace.is_some());
    }

    #[test]
    fn truncate_returns_attachment_ids_and_drops_later_messages() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        let (first, _) = store
            .append_message(
                &session.id,
                1000,
                MessageRole::User,
                "1",
                None,
                MessageStatus::Complete,
                false,
            )
            .unwrap();
        store
            .add_attachment(&first, 0, "image", "a.png", "image/png", 10, false, None)
            .unwrap();
        let (second, second_seq) = store
            .append_message(
                &session.id,
                1000,
                MessageRole::User,
                "2",
                None,
                MessageStatus::Complete,
                false,
            )
            .unwrap();
        let doomed = store
            .add_attachment(&second, 0, "image", "b.png", "image/png", 10, false, None)
            .unwrap();

        let removed = store
            .truncate_from(&session.id, 1000, second_seq)
            .unwrap();
        assert_eq!(removed, vec![doomed]);
        let messages = store.list_messages(&session.id).unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].attachments.len(), 1);
        assert_eq!(messages[0].attachments[0].name, "a.png");
    }

    #[test]
    fn deleting_a_session_cascades_to_messages_and_attachments() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        let (message, _) = store
            .append_message(
                &session.id,
                1000,
                MessageRole::User,
                "hi",
                None,
                MessageStatus::Complete,
                false,
            )
            .unwrap();
        let attachment = store
            .add_attachment(&message, 0, "image", "a.png", "image/png", 10, false, None)
            .unwrap();

        assert!(store.delete_session(&session.id, 1000).unwrap());
        assert!(store.list_messages(&session.id).unwrap().is_empty());
        assert!(store.get_attachment(&attachment, 1000, &session.id).unwrap().is_none());
    }

    #[test]
    fn appended_attachments_take_the_next_free_position() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        let (message, _) = store
            .append_message(
                &session.id,
                1000,
                MessageRole::Assistant,
                "",
                None,
                MessageStatus::Complete,
                false,
            )
            .unwrap();
        // Two tool calls in one turn each file their outputs on the same
        // message; the second must not collide with the first.
        let first = store.append_attachment(&message, "image", "a.png", "image/png", 1).unwrap();
        let second = store.append_attachment(&message, "image", "b.png", "image/png", 1).unwrap();
        let named = store
            .add_attachment_with_id("upload-1", &message, 7, "document", "v.mp4", "video/mp4", 9)
            .unwrap();
        assert_eq!(named, "upload-1");
        let third = store.append_attachment(&message, "image", "c.png", "image/png", 1).unwrap();
        let position = |id: &str| store.get_attachment(id, 1000, &session.id).unwrap().unwrap().1.position;
        assert_eq!(position(&first), 0);
        assert_eq!(position(&second), 1);
        assert_eq!(position("upload-1"), 7);
        assert_eq!(position(&third), 8);
    }

    #[test]
    fn rename_pins_the_title_against_auto_naming() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        store.set_auto_title(&session.id, 1000, "自動").unwrap();
        assert_eq!(
            store.get_session(&session.id, 1000).unwrap().unwrap().title,
            "自動"
        );

        store
            .update_session(
                &session.id,
                1000,
                &SessionPatch {
                    title: Some("手で付けた".to_string()),
                    ..Default::default()
                },
            )
            .unwrap();
        store.set_auto_title(&session.id, 1000, "上書き").unwrap();
        let session = store.get_session(&session.id, 1000).unwrap().unwrap();
        assert_eq!(session.title, "手で付けた");
        assert!(session.title_overridden);
    }

    #[test]
    fn a_model_title_replaces_only_the_automatic_one_it_was_asked_about() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        store.set_auto_title(&session.id, 1000, "京都の紅葉はいつ見頃ですか").unwrap();
        // Another user cannot rename it, and a stale expectation does nothing.
        assert!(!store.replace_auto_title(&session.id, 2000, "京都の紅葉はいつ見頃ですか", "x").unwrap());
        assert!(!store.replace_auto_title(&session.id, 1000, "別の題", "x").unwrap());
        assert!(store
            .replace_auto_title(&session.id, 1000, "京都の紅葉はいつ見頃ですか", "京都の紅葉")
            .unwrap());
        assert_eq!(store.get_session(&session.id, 1000).unwrap().unwrap().title, "京都の紅葉");

        // Once the user has named it, the model never does.
        let named = store.create_session(1000, None, None).unwrap();
        store.set_auto_title(&named.id, 1000, "自動").unwrap();
        store
            .update_session(
                &named.id,
                1000,
                &SessionPatch {
                    title: Some("自動".to_string()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!store.replace_auto_title(&named.id, 1000, "自動", "モデルの題").unwrap());
    }

    fn say(store: &AiChatStore, session: &str, uid: u32, role: MessageRole, text: &str) -> String {
        let (id, _) = store
            .append_message(session, uid, role, text, None, MessageStatus::Complete, false)
            .unwrap();
        id
    }

    #[test]
    fn a_search_finds_two_character_japanese_in_the_owners_conversations_only() {
        let store = store();
        let kyoto = store.create_session(1000, None, None).unwrap();
        say(&store, &kyoto.id, 1000, MessageRole::User, "京都の紅葉はいつが見頃ですか");
        let other = store.create_session(2000, None, None).unwrap();
        say(&store, &other.id, 2000, MessageRole::User, "京都の旅館を探しています");

        let hits = store.search_messages(1000, "京都", 10).unwrap();
        assert_eq!(hits.len(), 1, "{hits:?}");
        assert_eq!(hits[0].session_id, kyoto.id);
        assert!(hits[0].snippet.contains("京都"));
        assert!(store.search_messages(1000, "旅館", 10).unwrap().is_empty());
        // Nothing searchable is an empty answer, not an error.
        assert!(store.search_messages(1000, "の", 10).unwrap().is_empty());
        // One kanji is found inside a word too (PA-328): 紅 sits in 紅葉 only.
        let hits = store.search_messages(1000, "紅", 10).unwrap();
        assert_eq!(hits.len(), 1, "{hits:?}");
        assert!(hits[0].snippet.contains("紅葉"));
        assert_eq!(store.search_messages(1000, "紅 京都", 10).unwrap().len(), 1);
        assert!(store.search_messages(1000, "紅 旅館", 10).unwrap().is_empty());
        assert!(store.search_messages(1000, "旅", 10).unwrap().is_empty());
    }

    #[test]
    fn a_conversation_is_one_hit_and_the_answer_is_searchable_once_finished() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        say(&store, &session.id, 1000, MessageRole::User, "写真の整理について");
        let (answer, _) = store
            .append_message(&session.id, 1000, MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
            .unwrap();
        assert!(store.search_messages(1000, "アルバム", 10).unwrap().is_empty());
        store
            .finish_message(
                &answer,
                &MessageCompletion {
                    content: "写真はアルバムにまとめると整理しやすいです".to_string(),
                    thinking: None,
                    thinking_summary: None,
                    tool_trace: None,
                    sources: None,
                    presented_files: None,
                    todos: None,
                    status: Some(MessageStatus::Complete),
                    generation: None,
                },
            )
            .unwrap();
        let hits = store.search_messages(1000, "アルバム", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].message_id, answer);
        assert_eq!(hits[0].role, "assistant");
        // Both messages say 写真; the conversation still comes back once.
        assert_eq!(store.search_messages(1000, "写真", 10).unwrap().len(), 1);
    }

    #[test]
    fn deleting_or_truncating_takes_the_messages_out_of_the_search() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        say(&store, &session.id, 1000, MessageRole::User, "最初の質問は東京タワー");
        say(&store, &session.id, 1000, MessageRole::User, "次の質問は大阪城");
        store.truncate_from(&session.id, 1000, 2).unwrap();
        assert!(store.search_messages(1000, "大阪城", 10).unwrap().is_empty());
        assert_eq!(store.search_messages(1000, "東京タワー", 10).unwrap().len(), 1);

        // Session delete cascades to the messages; the trigger follows.
        assert!(store.delete_session(&session.id, 1000).unwrap());
        assert!(store.search_messages(1000, "東京タワー", 10).unwrap().is_empty());
        let rows: i64 = store
            .reader()
            .query_row("SELECT COUNT(*) FROM ai_chat_messages_fts", [], |row| row.get(0))
            .unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn the_backfill_indexes_messages_the_search_does_not_know() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        say(&store, &session.id, 1000, MessageRole::User, "古い会話の鎌倉旅行");
        // As if written before the index existed.
        store
            .writer()
            .execute("DELETE FROM ai_chat_messages_fts", [])
            .unwrap();
        assert!(store.search_messages(1000, "鎌倉", 10).unwrap().is_empty());
        assert_eq!(store.backfill_search_index().unwrap(), 1);
        assert_eq!(store.search_messages(1000, "鎌倉", 10).unwrap().len(), 1);
        assert_eq!(store.backfill_search_index().unwrap(), 0);
    }

    #[test]
    fn a_snippet_is_centred_on_the_first_match() {
        let text = format!("{}ここに京都の話がある{}", "前".repeat(50), "後".repeat(100));
        let snippet = search_snippet(&text, &["京都".to_string()]);
        assert!(snippet.starts_with('…') && snippet.ends_with('…'), "{snippet}");
        assert!(snippet.contains("京都の話"));
        assert!(snippet.chars().count() <= SNIPPET_BEFORE + SNIPPET_AFTER + 2);
    }

    #[test]
    fn approval_cards_expire_and_keep_to_the_cap() {
        let store = store();
        for index in 0..3 {
            store
                .put_pending_operation(&format!("op-{index}"), 1000, None, &json_value(index), 3600, 2)
                .unwrap();
        }
        // The cap of 2 dropped the oldest.
        assert_eq!(store.take_pending_operation("op-0", 1000, 3600).unwrap(), PendingTake::Missing);
        assert_eq!(store.take_pending_operation("op-2", 2000, 3600).unwrap(), PendingTake::Forbidden);
        assert_eq!(
            store.take_pending_operation("op-2", 1000, 3600).unwrap(),
            PendingTake::Found { operation: json_value(2), session_id: None }
        );
        // Deleting the session takes its cards with it.
        let session = store.create_session(1000, None, None).unwrap();
        store
            .put_pending_operation("op-s", 1000, Some(&session.id), &json_value(9), 3600, 10)
            .unwrap();
        store.delete_session(&session.id, 1000).unwrap();
        assert_eq!(store.take_pending_operation("op-s", 1000, 3600).unwrap(), PendingTake::Missing);
    }

    /// chat-ui-feedback-2026-10-29.md U3b: the card's outcome goes into the
    /// stored trace, on the card that names the operation and nowhere else,
    /// and the card is found through the conversation the take returns.
    #[test]
    fn a_settled_card_is_written_into_the_stored_trace() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        store.put_pending_operation("op-a", 1000, Some(&session.id), &json_value(1), 3600, 10).unwrap();
        assert_eq!(
            store.take_pending_operation("op-a", 1000, 3600).unwrap(),
            PendingTake::Found { operation: json_value(1), session_id: Some(session.id.clone()) }
        );
        let (id, _) = store
            .append_message(&session.id, 1000, MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
            .unwrap();
        let trace = serde_json::json!([
            {"type": "tool_start", "tool": "move_file"},
            {"type": "tool_result", "tool": "move_file", "pending_operation": {"operation_id": "op-b"}},
            {"type": "tool_result", "tool": "move_file", "pending_operation": {"operation_id": "op-a"}},
        ]);
        store
            .finish_message(&id, &MessageCompletion { tool_trace: Some(trace), ..Default::default() })
            .unwrap();

        // The message that holds the card is found before it is settled (a
        // card's result files go under it), in its own conversation only.
        assert_eq!(store.message_holding_card(&session.id, "op-a").unwrap(), Some(id.clone()));
        assert_eq!(store.message_holding_card(&session.id, "op-none").unwrap(), None);
        let elsewhere = store.create_session(1000, None, None).unwrap();
        assert_eq!(store.message_holding_card(&elsewhere.id, "op-a").unwrap(), None);
        let settled = store
            .settle_trace_card(&session.id, "op-a", |card| {
                card.remove("pending_operation");
                card.insert("operation_status".into(), Value::from("executed"));
            })
            .unwrap();
        assert!(settled);
        let stored = store.get_message(&id).unwrap().unwrap().tool_trace.unwrap();
        assert_eq!(stored[2]["operation_status"], "executed");
        assert!(stored[2].get("pending_operation").is_none());
        assert_eq!(stored[1]["pending_operation"]["operation_id"], "op-b", "{stored}");
        assert!(stored[1].get("operation_status").is_none());
        // Settled once, the card no longer names it; another conversation never had it.
        assert!(!store.settle_trace_card(&session.id, "op-a", |_| {}).unwrap());
        let other = store.create_session(1000, None, None).unwrap();
        assert!(!store.settle_trace_card(&other.id, "op-b", |_| {}).unwrap());
    }

    /// security-review-fixes-2026-10-06.md SR-65: the cap is counted per user. A
    /// user who makes many cards loses their own oldest, never another's.
    #[test]
    fn one_users_cards_do_not_push_out_anothers() {
        let store = store();
        for index in 0..2 {
            store
                .put_pending_operation(&format!("alice-{index}"), 1000, None, &json_value(index), 3600, 3)
                .unwrap();
        }
        for index in 0..10 {
            store
                .put_pending_operation(&format!("bob-{index}"), 2000, None, &json_value(index), 3600, 3)
                .unwrap();
        }
        for index in 0..2 {
            assert!(
                matches!(store.take_pending_operation(&format!("alice-{index}"), 1000, 3600).unwrap(), PendingTake::Found { .. }),
                "alice-{index}"
            );
        }
        // Bob keeps his newest three.
        for index in 0..7 {
            assert_eq!(store.take_pending_operation(&format!("bob-{index}"), 2000, 3600).unwrap(), PendingTake::Missing, "bob-{index}");
        }
        for index in 7..10 {
            assert!(matches!(store.take_pending_operation(&format!("bob-{index}"), 2000, 3600).unwrap(), PendingTake::Found { .. }), "bob-{index}");
        }
    }

    fn json_value(index: i64) -> Value {
        serde_json::json!({ "operation_id": format!("op-{index}"), "n": index })
    }

    #[test]
    fn empty_sessions_are_swept_but_used_ones_stay() {
        let store = store();
        let empty = store.create_session(1000, None, None).unwrap();
        let used = store.create_session(1000, None, None).unwrap();
        store
            .append_message(
                &used.id,
                1000,
                MessageRole::User,
                "hi",
                None,
                MessageStatus::Complete,
                false,
            )
            .unwrap();

        let swept = store
            .delete_empty_sessions(1000, crate::common::util::unix_now_secs_i64() + 60)
            .unwrap();
        assert_eq!(swept, vec![empty.id.clone()], "the ids come back for the caller to unlink the bytes");
        assert!(store.get_session(&empty.id, 1000).unwrap().is_none());
        assert!(store.get_session(&used.id, 1000).unwrap().is_some());
    }

    #[test]
    fn a_crash_leaves_no_message_streaming_for_ever() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        store
            .append_message(
                &session.id,
                1000,
                MessageRole::Assistant,
                "",
                None,
                MessageStatus::Streaming,
                false,
            )
            .unwrap();
        assert_eq!(store.sweep_orphan_streaming("(中断)").unwrap(), 1);
        let rows = store.list_messages(&session.id).unwrap();
        assert_eq!((rows[0].status, rows[0].content.as_str()), (MessageStatus::Stopped, "(中断)"));
    }

    /// A restart says why a turn has no answer: the message it was writing is
    /// `stopped` with the note after the words it had, whether it was still
    /// `streaming` or the continuation of a card's row (`complete` until it
    /// ends), and a message that is not a running turn's is left as it is.
    #[test]
    fn a_restart_marks_the_message_a_running_turn_was_writing() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap();
        let make = |content: &str, status| store.append_message(&session.id, 1000, MessageRole::Assistant, content, None, status, false).unwrap().0;
        let opened = make("", MessageStatus::Streaming);
        let continued = make("カードの前の答え", MessageStatus::Complete);
        let finished = make("終わった答え", MessageStatus::Complete);
        store.begin_running_turn("turn_a", 1000).unwrap();
        store.attach_running_turn("turn_a", &opened).unwrap();
        store.begin_running_turn("turn_b", 2000).unwrap();
        store.attach_running_turn("turn_b", &continued).unwrap();
        // Not opened yet: nothing to mark, and it is still there to stop.
        store.begin_running_turn("turn_c", 1000).unwrap();
        assert_eq!(store.sweep_orphan_streaming("(中断)").unwrap(), 2);
        let rows: std::collections::HashMap<_, _> = store.list_messages(&session.id).unwrap().into_iter().map(|row| (row.id.clone(), row)).collect();
        assert_eq!((rows[&opened].status, rows[&opened].content.as_str()), (MessageStatus::Stopped, "(中断)"));
        assert_eq!((rows[&continued].status, rows[&continued].content.as_str()), (MessageStatus::Stopped, "カードの前の答え\n\n(中断)"));
        assert_eq!((rows[&finished].status, rows[&finished].content.as_str()), (MessageStatus::Complete, "終わった答え"));
        // Started in the same second: in the order of their ids.
        assert_eq!(store.running_turns().unwrap(), vec![("turn_a".to_string(), 1000), ("turn_b".to_string(), 2000), ("turn_c".to_string(), 1000)]);
        // Sweeping again marks nothing twice.
        assert_eq!(store.sweep_orphan_streaming("(中断)").unwrap(), 0);
        store.end_running_turn("turn_a").unwrap();
        store.end_running_turn("turn_b").unwrap();
        store.end_running_turn("turn_c").unwrap();
        assert!(store.running_turns().unwrap().is_empty());
    }

    /// chat-message-edit-branch-2026-11-30.md: the messages as a tree (a message
    /// of the user's edited is a sibling of the version it was made from), and the
    /// line the conversation shows is the path through the versions picked, after
    /// any run of sends, edits and picks, a fork inside a fork among them. A cut
    /// from a message of the line takes the path from it on and what hangs under
    /// it, and leaves the other branches.
    #[test]
    fn the_line_is_the_path_through_the_versions_picked() {
        use rand::{Rng, SeedableRng};
        use std::collections::{HashMap, HashSet};
        struct Node {
            children: Vec<String>,
            picked: usize,
        }
        fn path(tree: &HashMap<String, Node>) -> Vec<String> {
            let mut out = Vec::new();
            let mut at = String::new();
            while let Some(next) = tree[&at].children.get(tree[&at].picked) {
                out.push(next.clone());
                at = next.clone();
            }
            out
        }
        fn grow(tree: &mut HashMap<String, Node>, parent_of: &mut HashMap<String, String>, parent: &str, id: &str) {
            let node = tree.get_mut(parent).unwrap();
            node.children.push(id.to_string());
            node.picked = node.children.len() - 1;
            tree.insert(id.to_string(), Node { children: Vec::new(), picked: 0 });
            parent_of.insert(id.to_string(), parent.to_string());
        }
        fn subtree(tree: &HashMap<String, Node>, id: &str, out: &mut Vec<String>) {
            out.push(id.to_string());
            for child in &tree[id].children {
                subtree(tree, child, out);
            }
        }
        let count = |store: &AiChatStore, session: &str| -> i64 {
            store.reader().query_row("SELECT COUNT(*) FROM ai_chat_messages WHERE session_id = ?1", params![session], |row| row.get(0)).unwrap()
        };
        for seed in 0..60u64 {
            let mut rng = rand::rngs::StdRng::seed_from_u64(seed);
            let store = store();
            let session = store.create_session(1000, None, None).unwrap().id;
            let mut tree: HashMap<String, Node> = HashMap::new();
            tree.insert(String::new(), Node { children: Vec::new(), picked: 0 });
            let mut parent_of: HashMap<String, String> = HashMap::new();
            let mut users: HashSet<String> = HashSet::new();
            let answer = |store: &AiChatStore| store.append_message(&session, 1000, MessageRole::Assistant, "a", None, MessageStatus::Complete, false).unwrap().0;
            for step in 0..40 {
                let line = path(&tree);
                let on_line: Vec<String> = line.iter().filter(|id| users.contains(*id)).cloned().collect();
                let choice = if on_line.is_empty() { 0 } else { rng.gen_range(0..3) };
                match choice {
                    0 => {
                        let parent = line.last().cloned().unwrap_or_default();
                        let asked = store.append_message(&session, 1000, MessageRole::User, "q", None, MessageStatus::Complete, false).unwrap().0;
                        grow(&mut tree, &mut parent_of, &parent, &asked);
                        users.insert(asked.clone());
                        let answered = answer(&store);
                        grow(&mut tree, &mut parent_of, &asked, &answered);
                    }
                    1 => {
                        let edited = on_line[rng.gen_range(0..on_line.len())].clone();
                        let version = store.append_version(&session, 1000, &edited, "q2", None).unwrap().0;
                        let parent = parent_of[&edited].clone();
                        grow(&mut tree, &mut parent_of, &parent, &version);
                        users.insert(version.clone());
                        let answered = answer(&store);
                        grow(&mut tree, &mut parent_of, &version, &answered);
                    }
                    _ => {
                        let at = on_line[rng.gen_range(0..on_line.len())].clone();
                        let parent = parent_of[&at].clone();
                        let siblings = tree[&parent].children.clone();
                        let chosen = rng.gen_range(0..siblings.len());
                        let moved = store.switch_version(&session, 1000, &siblings[chosen]).unwrap();
                        assert_eq!(moved, siblings[chosen] != at, "seed {seed} step {step}");
                        tree.get_mut(&parent).unwrap().picked = chosen;
                    }
                }
                let shown: Vec<String> = store.list_messages(&session).unwrap().into_iter().map(|message| message.id).collect();
                assert_eq!(shown, path(&tree), "seed {seed} step {step}");
            }
            // The page names each edited message's versions, oldest first.
            let (page, _) = store.list_visible_page(&session, None, 500).unwrap().unwrap();
            for message in page.iter().filter(|message| message.role == MessageRole::User) {
                let siblings = &tree[&parent_of[&message.id]].children;
                let expected: Vec<String> = if siblings.len() > 1 { siblings.clone() } else { Vec::new() };
                assert_eq!(message.versions, expected, "seed {seed}");
            }
            // A cut from a message of the line.
            let line = path(&tree);
            if line.is_empty() {
                continue;
            }
            let from = rng.gen_range(0..line.len());
            let cut_seq = store.list_messages(&session).unwrap()[from].seq;
            let parent = parent_of[&line[from]].clone();
            let mut gone = Vec::new();
            subtree(&tree, &line[from], &mut gone);
            store.truncate_from(&session, 1000, cut_seq).unwrap();
            // The message cut at goes with what follows it; its other versions stay,
            // and the newest of them is back on the line.
            let node = tree.get_mut(&parent).unwrap();
            node.children.retain(|child| child != &line[from]);
            node.picked = node.children.len().saturating_sub(1);
            for id in &gone {
                tree.remove(id);
            }
            assert_eq!(store.list_messages(&session).unwrap().into_iter().map(|message| message.id).collect::<Vec<_>>(), path(&tree), "seed {seed}");
            assert_eq!(count(&store, &session), tree.len() as i64 - 1, "seed {seed}: the other branches and versions stay, nothing under the cut does");
        }
    }

    /// A new version is refused, with nothing set aside, for an answer, a message
    /// set aside, another conversation's, or while a turn writes the line.
    #[test]
    fn a_version_is_made_only_of_a_message_of_the_users_on_the_line() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap().id;
        let other = store.create_session(1000, None, None).unwrap().id;
        let (asked, _) = store.append_message(&session, 1000, MessageRole::User, "q", None, MessageStatus::Complete, false).unwrap();
        let (answered, _) = store.append_message(&session, 1000, MessageRole::Assistant, "a", None, MessageStatus::Complete, false).unwrap();
        assert!(store.append_version(&session, 1000, &answered, "x", None).is_err());
        assert!(store.append_version(&other, 1000, &asked, "x", None).is_err());
        assert!(store.append_version(&session, 2000, &asked, "x", None).is_err());
        assert!(store.version_target(&session, 2000, &asked).unwrap().is_none(), "another user's");
        let (writing, _) = store.append_message(&session, 1000, MessageRole::Assistant, "", None, MessageStatus::Streaming, false).unwrap();
        assert!(store.append_version(&session, 1000, &asked, "x", None).is_err(), "a turn writes the line");
        assert_eq!(store.list_messages(&session).unwrap().len(), 3, "nothing set aside");
        store.truncate_from(&session, 1000, store.get_message(&writing).unwrap().unwrap().seq).unwrap();
        let (version, _) = store.append_version(&session, 1000, &asked, "x", None).unwrap();
        assert!(store.append_version(&session, 1000, &asked, "y", None).is_err(), "set aside now");
        assert!(store.version_target(&session, 1000, &asked).unwrap().is_none());
        assert_eq!(store.version_target(&session, 1000, &version).unwrap().map(|(seq, _)| seq), Some(3), "the number the cut freed");
        // Back to the first: the answer comes back with it.
        assert!(store.switch_version(&session, 1000, &asked).unwrap());
        assert_eq!(store.list_messages(&session).unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>(), vec![asked.clone(), answered]);
        assert!(!store.switch_version(&session, 1000, &asked).unwrap(), "on the line already");
        assert!(store.switch_version(&session, 2000, &version).is_err(), "another user's");
    }

    /// Every query of the conversation's messages holds to the line the
    /// conversation shows, but the readers of every row, named here
    /// (chat-message-edit-branch-2026-11-30.md).
    #[test]
    fn every_line_reader_says_so() {
        const EVERY_ROW: &[&str] = &[
            "index_message_text", "delete_empty_sessions", "attach", "get_owned_message", "append_in", "finish_message",
            "append_transcript", "set_message_row", "get_message", "has_visible_messages", "truncate_from",
            "backfill_search_index", "settle_trace_card", "sweep_orphan_streaming", "remove_camera_words", "find_attachment",
            "attachment_id_in_session", "attachment_bytes_of", "fill_versions", "switch_version", "version_target",
            "append_canvas_line", "remove_canvas_line", "set_canvas_trace", "list_visible_page", "search_messages",
        ];
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/stores");
        let mut found = Vec::new();
        for file in ["ai_chat_store.rs", "ai_chat_store/canvas.rs"] {
            let text = std::fs::read_to_string(dir.join(file)).unwrap();
            let production = text.split("#[cfg(test)]").next().unwrap();
            for piece in production.split("\n    pub fn ").flat_map(|piece| piece.split("\n    fn ")).flat_map(|piece| piece.split("\nfn ")).skip(1) {
                let name = piece.split(['(', '<']).next().unwrap_or_default().trim().to_string();
                let reads = piece.contains("FROM ai_chat_messages ") || piece.contains("FROM ai_chat_messages\"") || piece.contains("JOIN ai_chat_messages");
                if reads && !piece.contains("on_line!()") && !piece.contains("stashed_in IS NULL") && !EVERY_ROW.contains(&name.as_str()) {
                    found.push(format!("{file}: {name}"));
                }
            }
        }
        assert!(found.is_empty(), "a read of the conversation's messages that does not hold to the line (on_line!), or say it reads every row: {found:?}");
    }
}
