//! Search across a user's conversations, and its index made whole again.

use super::*;

impl AiChatStore {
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
}
