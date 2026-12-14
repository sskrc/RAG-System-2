//! The versions of a design the user made on the canvas beside the chat (a
//! direct edit, the tweak controls' values), kept in the conversation as a
//! line of their own (design-workspace-2026-11-23.md D6): an assistant row the
//! model did not write, holding the page as its attachment and a trace line
//! that names it. Its transcript is empty, so nothing of it is sent back to the
//! model as something it said; the next turn is told of the version instead
//! (`ai_chat::design::canvas_note`).

use super::{new_id, AiChatStore, StoreResult};
use crate::stores::db::begin_write;
use rusqlite::params;
use serde_json::Value;

/// Why the line was not added.
#[derive(Debug, PartialEq, Eq)]
pub enum CanvasLineRefused {
    /// Not the user's conversation.
    NotFound,
    /// A turn is writing the conversation: the line would land inside its answer.
    TurnRunning,
}

impl AiChatStore {
    /// Adds the line, empty of words, holding `trace` and nothing for the model; its id.
    pub fn append_canvas_line(&self, session_id: &str, owner_uid: u32, trace: &Value) -> StoreResult<Result<String, CanvasLineRefused>> {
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
            return Ok(Err(CanvasLineRefused::NotFound));
        }
        let running: i64 = tx.query_row(
            "SELECT COUNT(*) FROM ai_chat_messages WHERE session_id = ?1 AND status = 'streaming'",
            params![session_id],
            |row| row.get(0),
        )?;
        if running > 0 {
            return Ok(Err(CanvasLineRefused::TurnRunning));
        }
        let seq: i64 = tx.query_row("SELECT COALESCE(MAX(seq), 0) + 1 FROM ai_chat_messages WHERE session_id = ?1", params![session_id], |row| row.get(0))?;
        tx.execute(
            "INSERT INTO ai_chat_messages (id, session_id, seq, role, content, tool_trace, transcript, status, created_at, updated_at) \
             VALUES (?1, ?2, ?3, 'assistant', '', ?4, '[]', 'complete', ?5, ?5)",
            params![id, session_id, seq, serde_json::to_string(&Value::Array(vec![trace.clone()]))?, now],
        )?;
        tx.execute("UPDATE ai_chat_sessions SET updated_at = ?2 WHERE id = ?1", params![session_id, now])?;
        tx.commit()?;
        // Not told yet: the line holds its page only once `set_canvas_trace` has run (the canvas tells it then).
        Ok(Ok(id))
    }

    /// Takes back a line whose page could not be kept (its attachment rows go with it).
    pub fn remove_canvas_line(&self, message_id: &str) -> StoreResult<()> {
        self.writer().execute(
            "DELETE FROM ai_chat_messages WHERE id = ?1 AND role = 'assistant' AND content = '' AND transcript = '[]'",
            params![message_id],
        )?;
        Ok(())
    }

    /// Points the line's trace at the page once the page has its id.
    pub fn set_canvas_trace(&self, message_id: &str, trace: &Value) -> StoreResult<()> {
        self.writer().execute(
            "UPDATE ai_chat_messages SET tool_trace = ?2 WHERE id = ?1 AND role = 'assistant' AND transcript = '[]'",
            params![message_id, serde_json::to_string(&Value::Array(vec![trace.clone()]))?],
        )?;
        Ok(())
    }
}
