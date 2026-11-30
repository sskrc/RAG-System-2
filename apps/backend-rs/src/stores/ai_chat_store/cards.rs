//! Approval cards: an operation that waits for the user's click, taken
//! once, and its decision written into the tool trace of the message.

use super::*;

impl AiChatStore {
    // ---------------------------------------------------------------
    // Approval cards
    // ---------------------------------------------------------------

    /// Register an operation that waits for the user's click. Expired rows
    /// go first, and past `max_per_owner` the owner's own oldest ones: the cap
    /// is counted per user, so one user's cards cannot push out anyone
    /// else's (security-review-fixes-2026-10-06.md SR-65).
    /// How many cards wait in a conversation that were made at `since` or after
    /// (a schedule's run that stopped at one says so: schedule-unattended-access-2026-11-28.md).
    pub fn pending_operations_since(&self, session_id: &str, since: i64) -> StoreResult<i64> {
        Ok(self.reader().query_row(
            "SELECT COUNT(*) FROM ai_chat_pending_operations WHERE session_id = ?1 AND created_at >= ?2",
            params![session_id, since],
            |row| row.get(0),
        )?)
    }

    pub fn put_pending_operation(
        &self,
        operation_id: &str,
        owner_uid: u32,
        session_id: Option<&str>,
        operation: &Value,
        ttl_secs: i64,
        max_per_owner: i64,
    ) -> StoreResult<()> {
        let now = crate::common::util::unix_now_secs_i64();
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        tx.execute(
            "DELETE FROM ai_chat_pending_operations WHERE created_at < ?1",
            params![now - ttl_secs.max(1)],
        )?;
        let count: i64 = tx.query_row(
            "SELECT COUNT(*) FROM ai_chat_pending_operations \
             WHERE owner_uid = ?2 AND operation_id != ?1",
            params![operation_id, owner_uid as i64],
            |row| row.get(0),
        )?;
        let excess = count - (max_per_owner.max(1) - 1);
        if excess > 0 {
            tx.execute(
                "DELETE FROM ai_chat_pending_operations WHERE operation_id IN (\
                   SELECT operation_id FROM ai_chat_pending_operations \
                   WHERE owner_uid = ?3 AND operation_id != ?1 \
                   ORDER BY created_at, operation_id LIMIT ?2)",
                params![operation_id, excess, owner_uid as i64],
            )?;
        }
        // A session that is gone (or never existed) must not fail the
        // registration; the card then simply is not tied to one.
        let session_id = match session_id {
            Some(id) => tx
                .query_row(
                    "SELECT id FROM ai_chat_sessions WHERE id = ?1 AND owner_uid = ?2",
                    params![id, owner_uid as i64],
                    |row| row.get::<_, String>(0),
                )
                .optional()?,
            None => None,
        };
        // An id is its owner's: a card kept again under it replaces the owner's own
        // row, and never another user's (the ids of the chat server's cards are the
        // chat server's to make; one that came again for someone else is not kept).
        let kept = tx.execute(
            "INSERT INTO ai_chat_pending_operations \
             (operation_id, owner_uid, session_id, operation, created_at) \
             VALUES (?1, ?2, ?3, ?4, ?5) \
             ON CONFLICT(operation_id) DO UPDATE SET session_id = excluded.session_id, operation = excluded.operation, created_at = excluded.created_at \
             WHERE ai_chat_pending_operations.owner_uid = excluded.owner_uid",
            params![
                operation_id,
                owner_uid as i64,
                session_id,
                operation.to_string(),
                now
            ],
        )?;
        if kept == 0 {
            tracing::warn!(operation_id, "AI chat: a card's id is another user's: it is not kept");
        }
        tx.commit()?;
        Ok(())
    }

    /// Take a registered operation out, for running it. Someone else's
    /// operation is refused and left where it is.
    pub fn take_pending_operation(
        &self,
        operation_id: &str,
        owner_uid: u32,
        ttl_secs: i64,
    ) -> StoreResult<PendingTake> {
        let now = crate::common::util::unix_now_secs_i64();
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let row: Option<(i64, String, Option<String>)> = tx
            .query_row(
                "SELECT owner_uid, operation, session_id FROM ai_chat_pending_operations \
                 WHERE operation_id = ?1 AND created_at >= ?2",
                params![operation_id, now - ttl_secs.max(1)],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let Some((owner, operation, session_id)) = row else {
            return Ok(PendingTake::Missing);
        };
        if owner != owner_uid as i64 {
            return Ok(PendingTake::Forbidden);
        }
        tx.execute(
            "DELETE FROM ai_chat_pending_operations WHERE operation_id = ?1",
            params![operation_id],
        )?;
        tx.commit()?;
        Ok(serde_json::from_str(&operation)
            .map(|operation| PendingTake::Found { operation, session_id })
            .unwrap_or(PendingTake::Missing))
    }

    /// Rewrite the approval card `operation_id` in the stored trace: the
    /// newest assistant row of `session_id` holding it, the card item whose
    /// `pending_operation` names it. `settle` gets that item. The card's
    /// outcome lived only on the screen that clicked, so a reload drew the
    /// card waiting again and its button answered 409
    /// (chat-ui-feedback-2026-10-29.md U3b). False when no row holds it.
    pub fn settle_trace_card(
        &self,
        session_id: &str,
        operation_id: &str,
        settle: impl FnOnce(&mut Map<String, Value>),
    ) -> StoreResult<bool> {
        let needle = serde_json::to_string(operation_id)?;
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let row: Option<(String, String)> = tx
            .query_row(
                "SELECT id, tool_trace FROM ai_chat_messages \
                 WHERE session_id = ?1 AND role = 'assistant' AND instr(tool_trace, ?2) > 0 \
                 ORDER BY seq DESC LIMIT 1",
                params![session_id, needle],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((message_id, text)) = row else {
            return Ok(false);
        };
        let mut trace: Value = serde_json::from_str(&text)?;
        let card = trace.as_array_mut().and_then(|items| {
            items.iter_mut().rev().filter_map(Value::as_object_mut).find(|item| {
                item.get("pending_operation").and_then(|pending| pending.get("operation_id")).and_then(Value::as_str)
                    == Some(operation_id)
            })
        });
        let Some(card) = card else {
            return Ok(false);
        };
        settle(card);
        let Some(text) = json_column(Some(&trace)) else {
            return Ok(false);
        };
        tx.execute("UPDATE ai_chat_messages SET tool_trace = ?2 WHERE id = ?1", params![message_id, text])?;
        tx.commit()?;
        Ok(true)
    }

    /// The assistant message of `session_id` whose trace holds the card
    /// `operation_id` (the one [`Self::settle_trace_card`] settles): where
    /// what the card makes in the conversation is filed.
    pub fn message_holding_card(&self, session_id: &str, operation_id: &str) -> StoreResult<Option<String>> {
        let needle = serde_json::to_string(operation_id)?;
        let conn = self.reader();
        Ok(conn
            .query_row(
                concat!(
                    "SELECT id FROM ai_chat_messages \
                     WHERE session_id = ?1 AND role = 'assistant' AND instr(tool_trace, ?2) > 0 AND ",
                    on_line!(),
                    " ORDER BY seq DESC LIMIT 1"
                ),
                params![session_id, needle],
                |row| row.get(0),
            )
            .optional()?)
    }
}
