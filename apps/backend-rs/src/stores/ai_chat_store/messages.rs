//! A conversation's messages read: the whole of it, a page of its line with
//! the versions of the user's edited messages, a version taken back, what
//! the prompt and the preview get, and whether the model has read it.

use super::*;

impl AiChatStore {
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
        self.news.chat(owner_uid, session_id, ChatChange::Messages);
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

    /// [`Self::get_owned_message`] of a message the conversation shows now, as
    /// [`Self::list_visible_page`] picks them: what a visitor of its share
    /// link may open (project-review-fixes-2026-12-26.md).
    pub fn get_shown_message(&self, session_id: &str, owner_uid: u32, message_id: &str) -> StoreResult<Option<ChatMessage>> {
        let conn = self.reader();
        let message = conn
            .query_row(
                &format!(
                    "SELECT {MESSAGE_COLUMNS} FROM ai_chat_messages \
                     WHERE id = ?1 AND session_id = ?2 AND hidden = 0 AND role <> 'system' AND {} \
                       AND session_id IN (SELECT id FROM ai_chat_sessions WHERE owner_uid = ?3)",
                    on_line!()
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
    #[cfg(test)]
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
}
