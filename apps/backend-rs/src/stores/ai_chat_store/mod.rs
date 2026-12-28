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
use crate::common::user_news::{ChatChange, UserNews};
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

/// A file of one of a user's conversations, for the screen that lists them all
/// (chat-files-view-2026-12-15.md): which conversation, its title, and when.
#[derive(Debug, Clone, Serialize)]
pub struct UserChatFile {
    pub id: String,
    pub session_id: String,
    pub session_title: String,
    pub name: String,
    pub mime: String,
    pub kind: String,
    pub size: i64,
    pub created_at: i64,
    /// `uploaded`: the user's message carries it; `generated`: a tool or the model made it.
    pub origin: &'static str,
}

/// Which of a user's conversation files to list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ChatFileOrigin {
    Uploaded,
    Generated,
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

/// What the next turn is given of the conversation before it
/// (`AiChatStore::prompt_history`, chat-context-compaction-2026-12-13.md).
#[derive(Debug, Clone, Default)]
pub struct PromptHistory {
    /// The newest summary on the line of what came before `messages`.
    pub summary: Option<String>,
    /// The rows after the summary, the router's own form, oldest first.
    pub messages: Vec<Value>,
    /// Each row's `seq` and how many of `messages` it gave, in order.
    pub rows: Vec<(i64, usize)>,
    /// How many of the first `messages` are of rows past the limit.
    pub held_back: usize,
}

impl PromptHistory {
    /// The last row whose messages are all among the first `summarized`: what
    /// a summary of them covers. None when not one row's are.
    pub fn summarized_through(&self, summarized: usize) -> Option<i64> {
        let mut given = 0usize;
        let mut through = None;
        for (seq, count) in &self.rows {
            given += count;
            if given > summarized {
                break;
            }
            through = Some(*seq);
        }
        through
    }
}

/// How many times the row limit `prompt_history` reads, so the rows past it
/// can be summarized.
const HELD_BACK_ROWS_FACTOR: i64 = 4;

/// One entry of the prompt the next turn is built from.
#[cfg(test)]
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
    /// The places the conversation's cards write under without a click
    /// (normalized by the caller: `chat_places::normalized`).
    #[serde(default)]
    pub writable_places: Option<Vec<String>>,
}

pub struct AiChatStore {
    /// Writes go through the process-wide writer connection owned by
    /// [`Database`] (shared with every other store on the same file).
    db: Arc<Database>,
    /// Each write of a conversation is told to its owner's other screens (chat-live-sync-2026-12-15.md).
    news: UserNews,
    /// See [`Self::copies_turn`].
    copies: Arc<parking_lot::Mutex<()>>,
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

/// Rewrite one message's row in the search index; a message that has none goes
/// to [`index_new_message_text`].
fn index_message_text(
    tx: &rusqlite::Transaction<'_>,
    message_id: &str,
    text: &str,
) -> rusqlite::Result<()> {
    tx.execute(
        "DELETE FROM ai_chat_message_texts WHERE message_id = ?1",
        params![message_id],
    )?;
    index_new_message_text(tx, message_id, text)
}

/// Add the search index's row of a message that has none.
fn index_new_message_text(
    tx: &rusqlite::Transaction<'_>,
    message_id: &str,
    text: &str,
) -> rusqlite::Result<()> {
    let grams = text_tokens::fts_document(text);
    if !grams.trim().is_empty() {
        tx.execute("INSERT INTO ai_chat_message_texts (message_id) VALUES (?1)", params![message_id])?;
        tx.execute(
            "INSERT INTO ai_chat_messages_fts (rowid, grams, kanji) VALUES (?1, ?2, ?3)",
            params![tx.last_insert_rowid(), grams, text_tokens::fts_kanji(text)],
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
    " ORDER BY m.seq DESC LIMIT 1), s.unread, s.writable_places"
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
        writable_places: serde_json::from_str(&row.get::<_, String>(12)?).unwrap_or_default(),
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

// Below `on_line!`: a `macro_rules!` is seen by the modules declared after it.
mod sessions;
mod messages;
mod append;
mod search;
mod cards;
mod running;
mod attachments;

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

    /// The turn at the copies of the chat's files, of every turn engine over
    /// this store (`turns::db::Db::copies_turn`).
    pub fn copies_turn(&self) -> Arc<parking_lot::Mutex<()>> {
        self.copies.clone()
    }

    pub fn new(db: Arc<Database>) -> StoreResult<Self> {
        Ok(Self { db, news: UserNews::default(), copies: Arc::default() })
    }

    /// The store, telling its writes on the app's bus rather than one of its own.
    pub fn with_news(self, news: UserNews) -> Self {
        Self { news, ..self }
    }

    /// Where the writes of conversations are told (`GET /api/fs/user/events` reads it).
    pub fn news(&self) -> &UserNews {
        &self.news
    }
}

#[cfg(test)]
mod tests;
