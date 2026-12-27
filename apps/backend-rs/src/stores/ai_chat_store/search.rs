//! Search across a user's conversations, and its index made whole again.

use super::*;

/// The messages the search should know and does not.
const UNINDEXED_MESSAGES: &str = "SELECT m.id, m.content FROM ai_chat_messages m \
     WHERE m.hidden = 0 AND m.role IN ('user', 'assistant') AND m.content != '' \
       AND m.id NOT IN (SELECT message_id FROM ai_chat_message_texts)";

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
            "SELECT m.session_id, m.id FROM ai_chat_messages_fts f \
             JOIN ai_chat_message_texts t ON t.id = f.rowid \
             JOIN ai_chat_messages m ON m.id = t.message_id \
             JOIN ai_chat_sessions s ON s.id = m.session_id \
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
    /// and a no-op afterwards. The indexed ids are read once
    /// (project-review-fixes-2026-12-26.md).
    pub fn backfill_search_index(&self) -> StoreResult<usize> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let missing = {
            let mut stmt = tx.prepare(UNINDEXED_MESSAGES)?;
            let rows = stmt
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            rows
        };
        for (message_id, content) in &missing {
            index_new_message_text(&tx, message_id, content)?;
        }
        tx.commit()?;
        Ok(missing.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A turn's row has one entry in the search index, of what it says last:
    /// made empty it has none, and one finished again (a turn going on after
    /// its card) replaces its own (project-review-fixes-2026-12-26.md).
    #[test]
    fn a_finished_message_has_one_entry_of_what_it_says_last() {
        let store = AiChatStore::new(Arc::new(Database::open_temp().unwrap())).unwrap();
        let session = store.create_session(1000, None, None).unwrap().id;
        let (id, _) = store
            .append_message(&session, 1000, MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
            .unwrap();
        let entries = || -> i64 {
            store.reader().query_row("SELECT COUNT(*) FROM ai_chat_messages_fts", [], |row| row.get(0)).unwrap()
        };
        assert_eq!(entries(), 0);
        for (said, found, not_found) in [("東京タワーの話", "東京", "大阪"), ("大阪城の話", "大阪", "東京")] {
            store
                .finish_message(&id, &MessageCompletion { content: said.to_string(), ..Default::default() })
                .unwrap();
            assert_eq!(entries(), 1);
            assert_eq!(store.search_messages(1000, found, 10).unwrap().len(), 1);
            assert!(store.search_messages(1000, not_found, 10).unwrap().is_empty());
            assert_eq!(store.backfill_search_index().unwrap(), 0, "the search knows it");
        }
    }

    /// The backfill, run at every start, looks each message up by its id and
    /// does not read the index for each (project-review-fixes-2026-12-26.md).
    #[test]
    fn the_backfill_reads_the_index_once() {
        let store = AiChatStore::new(Arc::new(Database::open_temp().unwrap())).unwrap();
        let conn = store.reader();
        let plan = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {UNINDEXED_MESSAGES}"))
            .unwrap()
            .query_map([], |row| row.get::<_, String>(3))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
            .join(" | ");
        assert!(plan.contains("sqlite_autoindex_ai_chat_message_texts_1 FOR IN-OPERATOR") && !plan.contains("CORRELATED"), "{plan}");
    }
    /// A message leaves the search index by its row's number, not by reading
    /// the whole index (chat-search-index-by-rowid-2026-12-27.md).
    #[test]
    fn a_message_leaves_the_index_by_its_number() {
        let store = AiChatStore::new(Arc::new(Database::open_temp().unwrap())).unwrap();
        let conn = store.reader();
        for (sql, by) in [
            ("DELETE FROM ai_chat_message_texts WHERE message_id = 'm'", "(message_id=?)"),
            ("DELETE FROM ai_chat_messages_fts WHERE rowid = 1", "INDEX 0:="),
        ] {
            let plan = conn
                .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
                .unwrap()
                .query_map([], |row| row.get::<_, String>(3))
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap()
                .join(" | ");
            assert!(plan.contains(by), "{sql}: {plan}");
        }
    }
}
