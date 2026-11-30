//! The turns this process runs, so a restart can stop what it left; and
//! the messages a crash left streaming.

use super::*;

impl AiChatStore {
    /// The turns this process is reading from the chat server, so that a
    /// restart can stop what it left running there (`ai_chat_running_turns`).
    /// A turn that is followed on (the decision on a card) is the same turn.
    pub fn begin_running_turn(&self, turn_id: &str, owner_uid: u32) -> StoreResult<()> {
        self.writer().execute(
            "INSERT INTO ai_chat_running_turns (turn_id, owner_uid, started_at) VALUES (?1, ?2, ?3) \
             ON CONFLICT(turn_id) DO UPDATE SET owner_uid = excluded.owner_uid, started_at = excluded.started_at",
            params![turn_id, owner_uid as i64, crate::common::util::unix_now_secs_i64()],
        )?;
        Ok(())
    }

    /// The message a running turn writes, once it is opened.
    pub fn attach_running_turn(&self, turn_id: &str, message_id: &str) -> StoreResult<()> {
        self.writer().execute("UPDATE ai_chat_running_turns SET message_id = ?2 WHERE turn_id = ?1", params![turn_id, message_id])?;
        Ok(())
    }

    /// The turn's stream is over (it ended, or it was stopped): it is not this
    /// process's to stop any more.
    pub fn end_running_turn(&self, turn_id: &str) -> StoreResult<()> {
        self.writer().execute("DELETE FROM ai_chat_running_turns WHERE turn_id = ?1", params![turn_id])?;
        Ok(())
    }

    /// (the turn, its user) of each turn a process left running.
    pub fn running_turns(&self) -> StoreResult<Vec<(String, u32)>> {
        let conn = self.reader();
        let mut stmt = conn.prepare("SELECT turn_id, owner_uid FROM ai_chat_running_turns ORDER BY started_at, turn_id")?;
        let turns = stmt.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)? as u32)))?.collect::<Result<Vec<_>, _>>()?;
        Ok(turns)
    }

    /// Rows nothing is going to finish: the message a turn that was running
    /// when the process died was writing, and any row left `streaming`. Each
    /// is `stopped`, and says so in its words (`note`) after what it had, so
    /// the conversation shows why the answer is not there.
    pub fn sweep_orphan_streaming(&self, note: &str) -> StoreResult<usize> {
        let mut conn = self.writer();
        let tx = begin_write(&mut conn)?;
        let mark = "UPDATE ai_chat_messages SET status = 'stopped', updated_at = ?2, \
                    content = CASE WHEN content = '' THEN ?1 ELSE content || char(10) || char(10) || ?1 END";
        let now = crate::common::util::unix_now_secs_i64();
        // A continuation after a card writes into the row that asked for the
        // card, which is `complete` until it ends.
        let swept = tx.execute(
            &format!("{mark} WHERE id IN (SELECT message_id FROM ai_chat_running_turns WHERE message_id IS NOT NULL) AND status <> 'stopped'"),
            params![note, now],
        )?;
        let streaming = tx.execute(&format!("{mark} WHERE status = 'streaming'"), params![note, now])?;
        tx.commit()?;
        Ok(swept + streaming)
    }
}
