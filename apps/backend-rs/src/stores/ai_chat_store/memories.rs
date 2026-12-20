//! What the chat remembers of each user across conversations
//! (`ai_chat_memories`, `ai_chat_memory_off`;
//! chat-design-memory-schedule-2026-11-23.md M1). The model keeps and forgets
//! notes with its tools, the user sees, adds and removes them, and every turn
//! of the user's carries them. A user's notes stay within what a turn can
//! carry (`USER_MEMORY_MAX_CHARS`): a note past it is refused, not cut.

use super::{new_id, AiChatStore, StoreResult};
use ai_host_contract::chat_api::ChatMemory;
use ai_host_contract::text::USER_MEMORY_MAX_CHARS;
use crate::common::user_news::ChatSettingsChange;
use rusqlite::params;

/// The longest note (the schema CHECKs the same).
pub const MAX_MEMORY_CHARS: usize = 400;

/// The most notes one user keeps.
const MAX_MEMORIES_PER_USER: i64 = 100;

/// Why a note was not kept.
#[derive(Debug, PartialEq, Eq)]
pub enum MemoryRefused {
    Empty,
    TooLong { chars: usize },
    /// The user's notes would hold more than a turn carries, or be too many:
    /// one has to go first.
    Full,
}

fn row_of(row: &rusqlite::Row<'_>) -> rusqlite::Result<ChatMemory> {
    Ok(ChatMemory { id: row.get(0)?, text: row.get(1)?, created_at: row.get(2)?, updated_at: row.get(3)? })
}

impl AiChatStore {
    /// The user's notes, oldest first.
    pub fn memories(&self, uid: u32) -> StoreResult<Vec<ChatMemory>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT id, text, created_at, updated_at FROM ai_chat_memories WHERE owner_uid = ?1 ORDER BY created_at, id",
        )?;
        let rows = stmt.query_map(params![uid as i64], row_of)?.collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Keep `text` as a note of the user's: one line, its spaces evened out.
    pub fn add_memory(&self, uid: u32, text: &str) -> StoreResult<Result<ChatMemory, MemoryRefused>> {
        let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
        if text.is_empty() {
            return Ok(Err(MemoryRefused::Empty));
        }
        let chars = text.chars().count();
        if chars > MAX_MEMORY_CHARS {
            return Ok(Err(MemoryRefused::TooLong { chars }));
        }
        let id = format!("m_{}", &new_id().replace('-', "")[..12]);
        let now = crate::common::util::unix_now_secs_i64();
        let conn = self.writer();
        let (count, held): (i64, i64) = conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(length(text)), 0) FROM ai_chat_memories WHERE owner_uid = ?1",
            params![uid as i64],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if count >= MAX_MEMORIES_PER_USER || held as usize + chars > USER_MEMORY_MAX_CHARS {
            return Ok(Err(MemoryRefused::Full));
        }
        conn.execute(
            "INSERT INTO ai_chat_memories (id, owner_uid, text, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
            params![id, uid as i64, text, now],
        )?;
        self.news.chat_settings(uid, ChatSettingsChange::Memory);
        Ok(Ok(ChatMemory { id, text, created_at: now, updated_at: now }))
    }

    /// Remove one of the user's notes; another user's is not found (false).
    pub fn forget_memory(&self, uid: u32, id: &str) -> StoreResult<bool> {
        let conn = self.writer();
        let forgot = conn.execute("DELETE FROM ai_chat_memories WHERE id = ?1 AND owner_uid = ?2", params![id, uid as i64])? > 0;
        if forgot {
            self.news.chat_settings(uid, ChatSettingsChange::Memory);
        }
        Ok(forgot)
    }

    /// The user's own switch (on unless they turned it off).
    pub fn memory_enabled(&self, uid: u32) -> StoreResult<bool> {
        let conn = self.reader();
        let off: i64 = conn.query_row("SELECT COUNT(*) FROM ai_chat_memory_off WHERE uid = ?1", params![uid as i64], |row| row.get(0))?;
        Ok(off == 0)
    }

    pub fn set_memory_enabled(&self, uid: u32, enabled: bool) -> StoreResult<()> {
        let conn = self.writer();
        if enabled {
            conn.execute("DELETE FROM ai_chat_memory_off WHERE uid = ?1", params![uid as i64])?;
        } else {
            conn.execute(
                "INSERT INTO ai_chat_memory_off (uid, since) VALUES (?1, ?2) ON CONFLICT(uid) DO NOTHING",
                params![uid as i64, crate::common::util::unix_now_secs_i64()],
            )?;
        }
        self.news.chat_settings(uid, ChatSettingsChange::Memory);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stores::db::Database;
    use std::sync::Arc;

    fn store() -> AiChatStore {
        AiChatStore::new(Arc::new(Database::open_temp().unwrap())).unwrap()
    }

    #[test]
    fn a_users_notes_are_theirs_alone() {
        let store = store();
        let kept = store.add_memory(1000, "  コーヒーは\n ブラック  ").unwrap().unwrap();
        assert_eq!(kept.text, "コーヒーは ブラック");
        assert!(kept.id.starts_with("m_"));
        assert_eq!(store.memories(1000).unwrap(), vec![kept.clone()]);
        assert!(store.memories(1001).unwrap().is_empty());
        assert!(!store.forget_memory(1001, &kept.id).unwrap(), "another user's is not found");
        assert!(store.forget_memory(1000, &kept.id).unwrap());
        assert!(store.memories(1000).unwrap().is_empty());
    }

    #[test]
    fn a_note_past_the_limits_is_refused() {
        let store = store();
        assert_eq!(store.add_memory(1000, " \n ").unwrap().unwrap_err(), MemoryRefused::Empty);
        assert_eq!(store.add_memory(1000, &"あ".repeat(MAX_MEMORY_CHARS + 1)).unwrap().unwrap_err(), MemoryRefused::TooLong { chars: MAX_MEMORY_CHARS + 1 });
        // Notes of the most length fill what a turn carries, and the next one is refused.
        let fit = USER_MEMORY_MAX_CHARS / MAX_MEMORY_CHARS;
        for _ in 0..fit {
            store.add_memory(1000, &"あ".repeat(MAX_MEMORY_CHARS)).unwrap().unwrap();
        }
        assert_eq!(store.add_memory(1000, "もう一つ").unwrap().unwrap_err(), MemoryRefused::Full);
        assert!(store.add_memory(1001, "別の人").unwrap().is_ok(), "another user's room is their own");
    }

    #[test]
    fn the_switch_is_each_users() {
        let store = store();
        assert!(store.memory_enabled(1000).unwrap());
        store.set_memory_enabled(1000, false).unwrap();
        store.set_memory_enabled(1000, false).unwrap();
        assert!(!store.memory_enabled(1000).unwrap());
        assert!(store.memory_enabled(1001).unwrap());
        store.set_memory_enabled(1000, true).unwrap();
        assert!(store.memory_enabled(1000).unwrap());
    }
}
