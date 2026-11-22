//! Each user's own design systems (`ai_chat_design_systems`), and which one a
//! design conversation is made with (`ai_chat_sessions.design_system`)
//! (design-workspace-2026-11-23.md D3). The ones the app ships are not rows:
//! they are `ai_chat::design`'s, named `builtin:<slug>`.

use super::{clamp_chars, new_id, AiChatStore, DesignSystemRow, StoreResult};
use ai_host_contract::text::DESIGN_SYSTEM_MAX_CHARS;
use rusqlite::{params, OptionalExtension};

/// The longest name (the schema CHECKs the same).
pub const MAX_DESIGN_SYSTEM_NAME_CHARS: usize = 80;

/// The most design systems one user keeps.
const MAX_DESIGN_SYSTEMS_PER_USER: i64 = 50;

/// Why a design system was not kept.
#[derive(Debug, PartialEq, Eq)]
pub enum DesignSystemRefused {
    NoName,
    NoBody,
    /// Past the turn's limit of a `<design_system>`: refused rather than cut,
    /// since half a system can say something else.
    TooLong { chars: usize },
    TooMany,
}

fn checked(name: &str, body: &str) -> Result<(String, String), DesignSystemRefused> {
    let name = clamp_chars(&name.split_whitespace().collect::<Vec<_>>().join(" "), MAX_DESIGN_SYSTEM_NAME_CHARS);
    if name.is_empty() {
        return Err(DesignSystemRefused::NoName);
    }
    let body = body.trim();
    if body.is_empty() {
        return Err(DesignSystemRefused::NoBody);
    }
    let chars = body.chars().count();
    if chars > DESIGN_SYSTEM_MAX_CHARS {
        return Err(DesignSystemRefused::TooLong { chars });
    }
    Ok((name, body.to_string()))
}

/// The first line of a body that is not a heading or blank, for the picker.
pub(crate) fn summary_of(body: &str) -> String {
    let line = body
        .lines()
        .map(|line| line.trim().trim_start_matches('>').trim())
        .find(|line| !line.is_empty() && !line.starts_with('#'))
        .unwrap_or("");
    clamp_chars(line, 120)
}

fn row_of(row: &rusqlite::Row<'_>) -> rusqlite::Result<DesignSystemRow> {
    let body: String = row.get(2)?;
    Ok(DesignSystemRow { id: row.get(0)?, name: row.get(1)?, summary: summary_of(&body), body, builtin: false, updated_at: row.get(3)? })
}

impl AiChatStore {
    /// The user's design systems, the newest first.
    pub fn design_systems(&self, uid: u32) -> StoreResult<Vec<DesignSystemRow>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT id, name, body, updated_at FROM ai_chat_design_systems \
             WHERE owner_uid = ?1 ORDER BY updated_at DESC, id",
        )?;
        let rows = stmt.query_map(params![uid as i64], row_of)?.collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// One of the user's design systems; another user's is not found.
    pub fn design_system(&self, uid: u32, id: &str) -> StoreResult<Option<DesignSystemRow>> {
        let conn = self.reader();
        Ok(conn
            .query_row(
                "SELECT id, name, body, updated_at FROM ai_chat_design_systems WHERE id = ?1 AND owner_uid = ?2",
                params![id, uid as i64],
                row_of,
            )
            .optional()?)
    }

    pub fn create_design_system(&self, uid: u32, name: &str, body: &str) -> StoreResult<Result<DesignSystemRow, DesignSystemRefused>> {
        let (name, body) = match checked(name, body) {
            Ok(fields) => fields,
            Err(refused) => return Ok(Err(refused)),
        };
        let id = new_id();
        let now = crate::common::util::unix_now_secs_i64();
        {
            let conn = self.writer();
            let count: i64 = conn.query_row("SELECT COUNT(*) FROM ai_chat_design_systems WHERE owner_uid = ?1", params![uid as i64], |row| row.get(0))?;
            if count >= MAX_DESIGN_SYSTEMS_PER_USER {
                return Ok(Err(DesignSystemRefused::TooMany));
            }
            conn.execute(
                "INSERT INTO ai_chat_design_systems (id, owner_uid, name, body, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                params![id, uid as i64, name, body, now],
            )?;
        }
        Ok(self.design_system(uid, &id)?.ok_or(DesignSystemRefused::NoBody))
    }

    /// `None`: the user has no such design system.
    pub fn update_design_system(&self, uid: u32, id: &str, name: &str, body: &str) -> StoreResult<Option<Result<DesignSystemRow, DesignSystemRefused>>> {
        let (name, body) = match checked(name, body) {
            Ok(fields) => fields,
            Err(refused) => return Ok(Some(Err(refused))),
        };
        let now = crate::common::util::unix_now_secs_i64();
        let changed = self.writer().execute(
            "UPDATE ai_chat_design_systems SET name = ?3, body = ?4, updated_at = ?5 WHERE id = ?1 AND owner_uid = ?2",
            params![id, uid as i64, name, body, now],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        Ok(self.design_system(uid, id)?.map(Ok))
    }

    /// Removes the user's design system; the conversations made with it are
    /// left without one. False: there was none.
    pub fn delete_design_system(&self, uid: u32, id: &str) -> StoreResult<bool> {
        let conn = self.writer();
        let removed = conn.execute("DELETE FROM ai_chat_design_systems WHERE id = ?1 AND owner_uid = ?2", params![id, uid as i64])?;
        if removed > 0 {
            conn.execute(
                "UPDATE ai_chat_sessions SET design_system = NULL WHERE owner_uid = ?1 AND design_system = ?2",
                params![uid as i64, id],
            )?;
        }
        Ok(removed > 0)
    }

    /// Which design system the user's conversation is made with. The caller
    /// has checked that `design_system` is one the user may use. False: the
    /// user has no such conversation.
    pub fn set_session_design_system(&self, session_id: &str, uid: u32, design_system: Option<&str>) -> StoreResult<bool> {
        let now = crate::common::util::unix_now_secs_i64();
        let changed = self.writer().execute(
            "UPDATE ai_chat_sessions SET design_system = ?3, updated_at = ?4 WHERE id = ?1 AND owner_uid = ?2",
            params![session_id, uid as i64, design_system, now],
        )?;
        Ok(changed > 0)
    }
}

#[cfg(test)]
mod tests {
    use super::super::SessionKind;
    use super::*;
    use crate::stores::db::Database;
    use std::sync::Arc;

    fn store() -> AiChatStore {
        AiChatStore::new(Arc::new(Database::open_temp().unwrap())).unwrap()
    }

    #[test]
    fn a_users_design_systems_are_theirs_alone() {
        let store = store();
        let made = store.create_design_system(1000, "  社内  の色 ", "# 社内\n\n> 青と灰の業務の画面。\n\n## 色\n- 地: #fff").unwrap().unwrap();
        assert_eq!(made.name, "社内 の色");
        assert_eq!(made.summary, "青と灰の業務の画面。");
        assert!(!made.builtin);
        assert_eq!(store.design_systems(1000).unwrap().len(), 1);
        assert!(store.design_systems(1001).unwrap().is_empty());
        assert!(store.design_system(1001, &made.id).unwrap().is_none(), "another user's is not found");
        assert!(store.update_design_system(1001, &made.id, "x", "y").unwrap().is_none());
        assert!(!store.delete_design_system(1001, &made.id).unwrap());
        let changed = store.update_design_system(1000, &made.id, "新しい名", "本文").unwrap().unwrap().unwrap();
        assert_eq!(changed.name, "新しい名");
    }

    #[test]
    fn an_empty_or_long_design_system_is_refused() {
        let store = store();
        assert_eq!(store.create_design_system(1000, " ", "本文").unwrap().unwrap_err(), DesignSystemRefused::NoName);
        assert_eq!(store.create_design_system(1000, "名", "  ").unwrap().unwrap_err(), DesignSystemRefused::NoBody);
        let long = "あ".repeat(DESIGN_SYSTEM_MAX_CHARS + 1);
        assert_eq!(
            store.create_design_system(1000, "名", &long).unwrap().unwrap_err(),
            DesignSystemRefused::TooLong { chars: DESIGN_SYSTEM_MAX_CHARS + 1 }
        );
        assert!(store.create_design_system(1000, "名", &"あ".repeat(DESIGN_SYSTEM_MAX_CHARS)).unwrap().is_ok(), "the limit itself is kept");
    }

    #[test]
    fn a_design_conversation_keeps_its_system_until_the_system_goes() {
        let store = store();
        let design = store.create_session_of(1000, None, None, SessionKind::Design).unwrap();
        let chat = store.create_session(1000, None, None).unwrap();
        assert_eq!(design.kind, SessionKind::Design);
        assert_eq!(chat.kind, SessionKind::Chat);
        let listed: Vec<String> = store.list_sessions(1000, SessionKind::Design, 50, 0).unwrap().into_iter().map(|session| session.id).collect();
        assert_eq!(listed, vec![design.id.clone()], "each page lists its own kind");
        let system = store.create_design_system(1000, "名", "本文").unwrap().unwrap();
        assert!(store.set_session_design_system(&design.id, 1000, Some(&system.id)).unwrap());
        assert!(!store.set_session_design_system(&design.id, 1001, Some("builtin:neutral")).unwrap(), "only the owner's");
        assert_eq!(store.get_session(&design.id, 1000).unwrap().unwrap().design_system.as_deref(), Some(system.id.as_str()));
        store.delete_design_system(1000, &system.id).unwrap();
        assert_eq!(store.get_session(&design.id, 1000).unwrap().unwrap().design_system, None);
    }
}
