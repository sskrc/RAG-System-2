//! Each user's own instructions to the chat (`ai_chat_user_preferences`),
//! kept apart from the conversations: one row per user, read once per turn
//! (chat-features-2026-10-22.md D).

use super::{AiChatStore, StoreResult};
use crate::common::user_news::ChatSettingsChange;
use rusqlite::{params, OptionalExtension};

/// The longest instructions a user may keep (the schema CHECKs the same).
pub const MAX_CUSTOM_INSTRUCTIONS_CHARS: usize = 4_000;

/// Why instructions were not kept.
#[derive(Debug, PartialEq, Eq)]
pub enum InstructionsRefused {
    TooLong { chars: usize },
}

impl AiChatStore {
    /// The user's instructions, or `None` when they have none.
    pub fn custom_instructions(&self, uid: u32) -> StoreResult<Option<String>> {
        let conn = self.reader();
        Ok(conn
            .query_row(
                "SELECT custom_instructions FROM ai_chat_user_preferences WHERE uid = ?1",
                params![uid as i64],
                |row| row.get(0),
            )
            .optional()?)
    }

    /// Keep `text` as the user's instructions; blank removes them. Refused
    /// past [`MAX_CUSTOM_INSTRUCTIONS_CHARS`] rather than cut, since half an
    /// instruction can say something else.
    pub fn set_custom_instructions(&self, uid: u32, text: &str) -> StoreResult<Result<Option<String>, InstructionsRefused>> {
        let text = text.trim();
        let chars = text.chars().count();
        if chars > MAX_CUSTOM_INSTRUCTIONS_CHARS {
            return Ok(Err(InstructionsRefused::TooLong { chars }));
        }
        let conn = self.writer();
        if text.is_empty() {
            conn.execute("DELETE FROM ai_chat_user_preferences WHERE uid = ?1", params![uid as i64])?;
            self.news.chat_settings(uid, ChatSettingsChange::Instructions);
            return Ok(Ok(None));
        }
        conn.execute(
            "INSERT INTO ai_chat_user_preferences (uid, custom_instructions, updated_at) VALUES (?1, ?2, ?3) \
             ON CONFLICT(uid) DO UPDATE SET custom_instructions = excluded.custom_instructions, updated_at = excluded.updated_at",
            params![uid as i64, text, crate::common::util::unix_now_secs_i64()],
        )?;
        self.news.chat_settings(uid, ChatSettingsChange::Instructions);
        Ok(Ok(Some(text.to_string())))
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
    fn each_user_reads_only_their_own() {
        let store = store();
        assert_eq!(store.set_custom_instructions(1000, "  です・ます調で  ").unwrap(), Ok(Some("です・ます調で".to_string())));
        assert_eq!(store.custom_instructions(1000).unwrap().as_deref(), Some("です・ます調で"));
        assert_eq!(store.custom_instructions(1001).unwrap(), None);
        store.set_custom_instructions(1000, "箇条書きで").unwrap().unwrap();
        assert_eq!(store.custom_instructions(1000).unwrap().as_deref(), Some("箇条書きで"));
    }

    #[test]
    fn blank_removes_them() {
        let store = store();
        store.set_custom_instructions(1000, "短く").unwrap().unwrap();
        assert_eq!(store.set_custom_instructions(1000, "   ").unwrap(), Ok(None));
        assert_eq!(store.custom_instructions(1000).unwrap(), None);
    }

    #[test]
    fn past_the_limit_is_refused_not_cut() {
        let store = store();
        let at = "あ".repeat(MAX_CUSTOM_INSTRUCTIONS_CHARS);
        assert!(store.set_custom_instructions(1000, &at).unwrap().is_ok());
        let past = "あ".repeat(MAX_CUSTOM_INSTRUCTIONS_CHARS + 1);
        assert_eq!(
            store.set_custom_instructions(1000, &past).unwrap(),
            Err(InstructionsRefused::TooLong { chars: MAX_CUSTOM_INSTRUCTIONS_CHARS + 1 })
        );
        assert_eq!(store.custom_instructions(1000).unwrap(), Some(at));
    }
}
