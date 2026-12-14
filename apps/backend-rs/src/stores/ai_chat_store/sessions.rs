//! Sessions: listed, read, made, renamed (by the user or the model),
//! marked, deleted, and the empty and the oldest swept.

use super::*;

impl AiChatStore {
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

    /// The places a conversation's cards write under without a click (Issue
    /// #28): none for a conversation that is not the owner's.
    pub fn writable_places(&self, id: &str, owner_uid: u32) -> StoreResult<Vec<String>> {
        let conn = self.reader();
        let text: Option<String> = conn
            .query_row(
                "SELECT writable_places FROM ai_chat_sessions WHERE id = ?1 AND owner_uid = ?2",
                params![id, owner_uid as i64],
                |row| row.get(0),
            )
            .optional()?;
        Ok(text.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default())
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
        let changed = conn.execute(
            "UPDATE ai_chat_sessions SET unread = ?3 WHERE id = ?1 AND owner_uid = ?2 AND unread <> ?3",
            params![id, owner_uid as i64, unread as i64],
        )? > 0;
        if changed {
            self.news.chat(owner_uid, id, ChatChange::Updated);
        }
        Ok(changed)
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
        let created = self.get_session(&id, owner_uid)?.ok_or("created chat session not found")?;
        self.news.chat(owner_uid, &id, ChatChange::Created);
        Ok(created)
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
            // The places do not move the conversation in the list: nothing was said in it.
            if let Some(places) = patch.writable_places.as_ref() {
                conn.execute(
                    "UPDATE ai_chat_sessions SET writable_places = ?3 \
                     WHERE id = ?1 AND owner_uid = ?2",
                    params![id, owner_uid as i64, serde_json::to_string(places).unwrap_or_else(|_| "[]".to_string())],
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
        let updated = self.get_session(id, owner_uid)?;
        if updated.is_some() {
            self.news.chat(owner_uid, id, ChatChange::Updated);
        }
        Ok(updated)
    }

    /// Give a session its automatic title, unless the user has renamed it.
    pub fn set_auto_title(&self, id: &str, owner_uid: u32, title: &str) -> StoreResult<()> {
        let changed = self.writer().execute(
            "UPDATE ai_chat_sessions SET title = ?3 \
             WHERE id = ?1 AND owner_uid = ?2 AND title_overridden = 0",
            params![
                id,
                owner_uid as i64,
                clamp_chars(title.trim(), MAX_TITLE_CHARS)
            ],
        )?;
        if changed > 0 {
            self.news.chat(owner_uid, id, ChatChange::Updated);
        }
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
        if changed > 0 {
            self.news.chat(owner_uid, id, ChatChange::Updated);
        }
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
        if deleted > 0 {
            self.news.chat(owner_uid, id, ChatChange::Deleted);
        }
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
        for id in &ids {
            self.news.chat(owner_uid, id, ChatChange::Deleted);
        }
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
        for id in &ids {
            self.news.chat(owner_uid, id, ChatChange::Deleted);
        }
        Ok(ids)
    }
}
