//! A turn's rows written: messages appended (a new version among them) and
//! finished, the transcript the model is given back, and the line cut back.

use super::*;

impl AiChatStore {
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
        let appended = self.append_in(session_id, owner_uid, role, content, model_content, status, hidden, None)?;
        self.news.chat(owner_uid, session_id, ChatChange::Messages);
        Ok(appended)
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
        let appended = self.append_in(session_id, owner_uid, MessageRole::User, content, model_content, MessageStatus::Complete, false, Some(edited))?;
        self.news.chat(owner_uid, session_id, ChatChange::Messages);
        Ok(appended)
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
            index_new_message_text(&tx, session_id, &id, content)?;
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
        // The row of a turn is made empty, and an empty one is not in the
        // search index: only one that said something already (a turn going on
        // after its card) has an entry to replace.
        let was_empty = tx
            .query_row(
                "SELECT content = '' FROM ai_chat_messages WHERE id = ?1",
                params![message_id],
                |row| row.get::<_, bool>(0),
            )
            .optional()?
            .unwrap_or(false);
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
            if was_empty {
                index_new_message_text(&tx, &session_id, message_id, &completion.content)?;
            } else {
                index_message_text(&tx, &session_id, message_id, &completion.content)?;
            }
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

    /// What the next turn is given of the turns before `before_seq`
    /// (chat-context-compaction-2026-12-13.md): the newest summary on the line
    /// made before it, and the messages of the rows after what that summary
    /// covers, the router's own form, oldest first. A turn the router wrote
    /// down (`transcript`) is given as it came, with the calls and the
    /// thinking's signatures; a turn with none (its stream was lost) is the
    /// user's message and the answer as text. Past `limit` rows, all but the
    /// newest half of `limit` are held back (`held_back` counts their
    /// messages, which come first): the turn summarizes them rather than send
    /// them, and the turns after it have room before the next summary.
    pub fn prompt_history(&self, session_id: &str, before_seq: i64, limit: i64) -> StoreResult<PromptHistory> {
        if limit <= 0 {
            return Ok(PromptHistory::default());
        }
        let conn = self.reader();
        let summary: Option<(i64, String)> = conn
            .query_row(
                concat!(
                    "SELECT c.through_seq, c.summary FROM ai_chat_compactions c \
                     JOIN ai_chat_messages m ON m.id = c.message_id \
                     WHERE m.session_id = ?1 AND m.seq < ?2 AND ",
                    m_on_line!(),
                    " ORDER BY m.seq DESC LIMIT 1"
                ),
                params![session_id, before_seq],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let after = summary.as_ref().map_or(0, |(through, _)| *through);
        // The rows past the limit are read too, so the turn can summarize
        // them; a few times the limit, as a summary that keeps failing must
        // not make every turn read the whole conversation.
        let read = limit.saturating_mul(HELD_BACK_ROWS_FACTOR);
        let mut stmt = conn.prepare(
            concat!(
                "SELECT seq, role, COALESCE(NULLIF(model_content, ''), content), transcript \
                 FROM ai_chat_messages \
                 WHERE session_id = ?1 AND seq > ?2 AND seq < ?3 AND status <> 'streaming' AND ",
                on_line!(),
                " ORDER BY seq DESC LIMIT ?4"
            ),
        )?;
        let mut rows = stmt
            .query_map(params![session_id, after, before_seq, read], |row| {
                Ok((row.get::<_, i64>(0)?, MessageRole::from_name(&row.get::<_, String>(1)?), row.get::<_, String>(2)?, row.get::<_, Option<String>>(3)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        rows.reverse();
        let limit_rows = usize::try_from(limit).unwrap_or(usize::MAX);
        let held_rows = if rows.len() > limit_rows { rows.len() - (limit_rows / 2).max(1) } else { 0 };
        let mut history = PromptHistory { summary: summary.map(|(_, text)| text), ..PromptHistory::default() };
        let mut asked: Option<String> = None;
        for (at, (seq, role, content, transcript)) in rows.into_iter().enumerate() {
            let before = history.messages.len();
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
                        Some(items) => history.messages.extend(items.into_iter().filter(|message| !is_empty_assistant(message))),
                        None => {
                            if let Some(question) = asked.take().filter(|text| !text.trim().is_empty()) {
                                history.messages.push(serde_json::json!({"role": "user", "content": question}));
                            }
                            if !content.trim().is_empty() {
                                history.messages.push(serde_json::json!({"role": "assistant", "content": content}));
                            }
                        }
                    }
                    asked = None;
                }
                MessageRole::System => {}
            }
            let given = history.messages.len() - before;
            history.rows.push((seq, given));
            if at < held_rows {
                history.held_back += given;
            }
        }
        Ok(history)
    }

    /// The messages of [`Self::prompt_history`] alone, for a reader that
    /// gives no summary.
    #[cfg(test)]
    pub fn transcript_for_prompt(&self, session_id: &str, before_seq: i64, limit: i64) -> StoreResult<Vec<Value>> {
        Ok(self.prompt_history(session_id, before_seq, limit)?.messages)
    }

    /// Keep the summary the turn answered by `message_id` made of the rows up
    /// to `through_seq`. A continuation of the same answer that makes another
    /// keeps the newer.
    pub fn save_compaction(&self, message_id: &str, through_seq: i64, summary: &str) -> StoreResult<()> {
        self.writer().execute(
            "INSERT INTO ai_chat_compactions (message_id, through_seq, summary, created_at) VALUES (?1, ?2, ?3, ?4) \
             ON CONFLICT(message_id) DO UPDATE SET through_seq = excluded.through_seq, summary = excluded.summary, created_at = excluded.created_at",
            params![message_id, through_seq, summary, crate::common::util::unix_now_secs_i64()],
        )?;
        Ok(())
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
        self.news.chat(owner_uid, session_id, ChatChange::Messages);
        Ok(attachment_ids)
    }
}
