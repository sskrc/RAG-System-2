//! The chat's schedules (`ai_chat_schedules`;
//! chat-design-memory-schedule-2026-11-23.md S1): kept, listed, and taken
//! when due. When a schedule runs next is worked out by `ai_chat::schedules`
//! (it knows the time zones); this keeps what it says.

use super::{new_id, AiChatStore, StoreResult};
use crate::common::user_news::ChatSettingsChange;
use rusqlite::{params, OptionalExtension};

/// The most schedules one user keeps.
pub const MAX_SCHEDULES_PER_USER: usize = 20;

/// A schedule as it is kept.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScheduleRow {
    pub id: String,
    pub owner_uid: u32,
    pub session_id: String,
    pub title: String,
    pub prompt: String,
    pub repeat: String,
    pub at_local: Option<String>,
    pub time_of_day: Option<String>,
    /// Bit 0 Monday … bit 6 Sunday.
    pub weekdays: Option<u8>,
    pub every_hours: Option<u32>,
    pub time_zone: String,
    pub model_id: Option<String>,
    pub no_auth: bool,
    pub enabled: bool,
    pub next_run_at: Option<i64>,
    pub last_run_at: Option<i64>,
    pub last_status: Option<String>,
    pub last_error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    /// The folders a run may write, delete or move in without a click (`/` is
    /// all of them; none: every such change waits for the owner)
    /// (schedule-unattended-access-2026-11-28.md).
    pub writable_places: Vec<String>,
}

const COLUMNS: &str = "id, owner_uid, session_id, title, prompt, repeat, at_local, time_of_day, weekdays, every_hours, time_zone, model_id, \
     no_auth, enabled, next_run_at, last_run_at, last_status, last_error, created_at, updated_at, writable_places";

fn row_of(row: &rusqlite::Row<'_>) -> rusqlite::Result<ScheduleRow> {
    Ok(ScheduleRow {
        id: row.get(0)?,
        owner_uid: row.get::<_, i64>(1)? as u32,
        session_id: row.get(2)?,
        title: row.get(3)?,
        prompt: row.get(4)?,
        repeat: row.get(5)?,
        at_local: row.get(6)?,
        time_of_day: row.get(7)?,
        weekdays: row.get::<_, Option<i64>>(8)?.map(|days| days as u8),
        every_hours: row.get::<_, Option<i64>>(9)?.map(|hours| hours as u32),
        time_zone: row.get(10)?,
        model_id: row.get(11)?,
        no_auth: row.get::<_, i64>(12)? != 0,
        enabled: row.get::<_, i64>(13)? != 0,
        next_run_at: row.get(14)?,
        last_run_at: row.get(15)?,
        last_status: row.get(16)?,
        last_error: row.get(17)?,
        created_at: row.get(18)?,
        updated_at: row.get(19)?,
        // Kept by this file only, as JSON: what does not read is no place.
        writable_places: serde_json::from_str(&row.get::<_, String>(20)?).unwrap_or_default(),
    })
}

fn places_json(places: &[String]) -> String {
    serde_json::to_string(places).unwrap_or_else(|_| "[]".to_string())
}

/// Why a schedule was not kept.
#[derive(Debug, PartialEq, Eq)]
pub enum ScheduleRefused {
    TooMany,
}

impl AiChatStore {
    /// The user's schedules, the newest first.
    pub fn schedules(&self, uid: u32) -> StoreResult<Vec<ScheduleRow>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(&format!("SELECT {COLUMNS} FROM ai_chat_schedules WHERE owner_uid = ?1 ORDER BY created_at DESC, id"))?;
        let rows = stmt.query_map(params![uid as i64], row_of)?.collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// One of the user's schedules; another user's is not found.
    pub fn schedule(&self, uid: u32, id: &str) -> StoreResult<Option<ScheduleRow>> {
        let conn = self.reader();
        Ok(conn
            .query_row(&format!("SELECT {COLUMNS} FROM ai_chat_schedules WHERE id = ?1 AND owner_uid = ?2"), params![id, uid as i64], row_of)
            .optional()?)
    }

    /// Keep a new schedule (its id and times are the caller's to have set,
    /// but for the id, made here). Refused past the user's limit.
    pub fn insert_schedule(&self, mut row: ScheduleRow) -> StoreResult<Result<ScheduleRow, ScheduleRefused>> {
        row.id = format!("sch_{}", &new_id().replace('-', "")[..12]);
        let conn = self.writer();
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM ai_chat_schedules WHERE owner_uid = ?1", params![row.owner_uid as i64], |r| r.get(0))?;
        if count as usize >= MAX_SCHEDULES_PER_USER {
            return Ok(Err(ScheduleRefused::TooMany));
        }
        conn.execute(
            &format!("INSERT INTO ai_chat_schedules ({COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)"),
            params![
                row.id,
                row.owner_uid as i64,
                row.session_id,
                row.title,
                row.prompt,
                row.repeat,
                row.at_local,
                row.time_of_day,
                row.weekdays.map(i64::from),
                row.every_hours.map(i64::from),
                row.time_zone,
                row.model_id,
                row.no_auth as i64,
                row.enabled as i64,
                row.next_run_at,
                row.last_run_at,
                row.last_status,
                row.last_error,
                row.created_at,
                row.updated_at,
                places_json(&row.writable_places),
            ],
        )?;
        self.news.chat_settings(row.owner_uid, ChatSettingsChange::Schedules);
        Ok(Ok(row))
    }

    /// Change what a schedule of the user's says and when it runs next (the
    /// conversation, the owner and the record of runs stay).
    pub fn update_schedule(&self, row: &ScheduleRow) -> StoreResult<bool> {
        let conn = self.writer();
        let updated = conn.execute(
            "UPDATE ai_chat_schedules SET title = ?3, prompt = ?4, repeat = ?5, at_local = ?6, time_of_day = ?7, weekdays = ?8, every_hours = ?9, \
             time_zone = ?10, model_id = ?11, enabled = ?12, next_run_at = ?13, updated_at = ?14, writable_places = ?15 WHERE id = ?1 AND owner_uid = ?2",
            params![
                row.id,
                row.owner_uid as i64,
                row.title,
                row.prompt,
                row.repeat,
                row.at_local,
                row.time_of_day,
                row.weekdays.map(i64::from),
                row.every_hours.map(i64::from),
                row.time_zone,
                row.model_id,
                row.enabled as i64,
                row.next_run_at,
                row.updated_at,
                places_json(&row.writable_places),
            ],
        )? > 0;
        if updated {
            self.news.chat_settings(row.owner_uid, ChatSettingsChange::Schedules);
        }
        Ok(updated)
    }

    pub fn delete_schedule(&self, uid: u32, id: &str) -> StoreResult<bool> {
        let conn = self.writer();
        let deleted = conn.execute("DELETE FROM ai_chat_schedules WHERE id = ?1 AND owner_uid = ?2", params![id, uid as i64])? > 0;
        if deleted {
            self.news.chat_settings(uid, ChatSettingsChange::Schedules);
        }
        Ok(deleted)
    }

    /// The schedules that are on and due at `now`, the longest waiting first.
    pub fn due_schedules(&self, now: i64, limit: usize) -> StoreResult<Vec<ScheduleRow>> {
        let conn = self.reader();
        let mut stmt = conn.prepare(&format!(
            "SELECT {COLUMNS} FROM ai_chat_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?1 ORDER BY next_run_at LIMIT ?2"
        ))?;
        let rows = stmt.query_map(params![now, limit as i64], row_of)?.collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Take a due run: its next time becomes `next` only if it is still the
    /// `due` that was read, so two takers never run it twice.
    pub fn take_schedule_run(&self, id: &str, due: i64, next: Option<i64>, now: i64) -> StoreResult<bool> {
        let conn = self.writer();
        let taken = conn.execute(
            "UPDATE ai_chat_schedules SET next_run_at = ?3, last_run_at = ?4 WHERE id = ?1 AND enabled = 1 AND next_run_at = ?2",
            params![id, due, next, now],
        )? > 0;
        if taken {
            self.tell_schedule_owner(&conn, id);
        }
        Ok(taken)
    }

    /// The owner of schedule `id` hears that it changed (a run taken or finished, which name no owner).
    fn tell_schedule_owner(&self, conn: &rusqlite::Connection, id: &str) {
        let owner: Option<i64> = conn
            .query_row("SELECT owner_uid FROM ai_chat_schedules WHERE id = ?1", params![id], |row| row.get(0))
            .ok();
        if let Some(owner) = owner {
            self.news.chat_settings(owner as u32, ChatSettingsChange::Schedules);
        }
    }

    /// How a run went; `stop` also turns the schedule off (its owner or the sign-in mode is gone).
    pub fn finish_schedule_run(&self, id: &str, status: &str, error: Option<&str>, stop: bool) -> StoreResult<()> {
        let conn = self.writer();
        conn.execute(
            "UPDATE ai_chat_schedules SET last_status = ?2, last_error = ?3, enabled = CASE WHEN ?4 THEN 0 ELSE enabled END WHERE id = ?1",
            params![id, status, error, stop],
        )?;
        self.tell_schedule_owner(&conn, id);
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

    fn daily(store: &AiChatStore, uid: u32, next: Option<i64>) -> ScheduleRow {
        let session = store.create_session(uid, Some("朝のまとめ"), None).unwrap().id;
        ScheduleRow {
            id: String::new(),
            owner_uid: uid,
            session_id: session,
            title: "朝のまとめ".into(),
            prompt: "今日の予定をまとめて".into(),
            repeat: "daily".into(),
            at_local: None,
            time_of_day: Some("07:00".into()),
            weekdays: None,
            every_hours: None,
            time_zone: "Asia/Tokyo".into(),
            model_id: None,
            no_auth: false,
            enabled: true,
            next_run_at: next,
            last_run_at: None,
            last_status: None,
            last_error: None,
            created_at: 1,
            updated_at: 1,
            writable_places: Vec::new(),
        }
    }

    /// feature-gaps-2026-12-28.md: the automatic deletions took a conversation
    /// with its schedule or its link, and nobody was told.
    #[test]
    fn a_conversation_with_a_schedule_or_a_link_is_not_swept() {
        let store = store();
        let scheduled = store.insert_schedule(daily(&store, 1000, None)).unwrap().unwrap().session_id;
        let shared = store.create_session(1000, None, None).unwrap().id;
        store
            .writer()
            .execute("INSERT INTO shares (token, chat_session_id, created_at, created_by) VALUES ('t', ?1, 1, 1000)", params![shared])
            .unwrap();
        let empty = store.create_session(1000, None, None).unwrap().id;
        let later = crate::common::util::unix_now_secs_i64() + 60;
        assert_eq!(store.delete_empty_sessions(1000, later).unwrap(), [empty]);
        let [one, two] = [(); 2].map(|()| store.create_session(1000, None, None).unwrap().id);
        let pruned = store.prune_sessions(1000, 1).unwrap();
        assert!(pruned.len() == 1 && (pruned[0] == one || pruned[0] == two), "{pruned:?}");
        for kept in [&scheduled, &shared] {
            assert!(store.get_session(kept, 1000).unwrap().is_some());
        }
    }

    #[test]
    fn a_due_run_is_taken_once() {
        let store = store();
        let kept = store.insert_schedule(daily(&store, 1000, Some(100))).unwrap().unwrap();
        assert!(kept.id.starts_with("sch_"));
        assert_eq!(store.schedule(1000, &kept.id).unwrap().unwrap(), kept);
        assert!(store.schedule(1001, &kept.id).unwrap().is_none(), "another user's is not found");
        assert!(store.due_schedules(99, 10).unwrap().is_empty());
        let due = store.due_schedules(100, 10).unwrap();
        assert_eq!(due.len(), 1);
        assert!(store.take_schedule_run(&kept.id, 100, Some(200), 100).unwrap());
        assert!(!store.take_schedule_run(&kept.id, 100, Some(200), 100).unwrap(), "the second taker finds it taken");
        store.finish_schedule_run(&kept.id, "ok", None, false).unwrap();
        let after = store.schedule(1000, &kept.id).unwrap().unwrap();
        assert_eq!((after.next_run_at, after.last_run_at, after.last_status.as_deref()), (Some(200), Some(100), Some("ok")));
        store.finish_schedule_run(&kept.id, "stopped", Some("gone"), true).unwrap();
        assert!(!store.schedule(1000, &kept.id).unwrap().unwrap().enabled);
        assert!(store.due_schedules(1_000, 10).unwrap().is_empty(), "an off one is never due");
    }

    #[test]
    fn the_places_a_run_may_write_are_kept() {
        let store = store();
        let mut row = daily(&store, 1000, None);
        row.writable_places = vec!["/メモ".into(), "/a b".into()];
        let mut kept = store.insert_schedule(row).unwrap().unwrap();
        assert_eq!(store.schedule(1000, &kept.id).unwrap().unwrap().writable_places, ["/メモ", "/a b"]);
        kept.writable_places = vec!["/".into()];
        assert!(store.update_schedule(&kept).unwrap());
        assert_eq!(store.schedule(1000, &kept.id).unwrap().unwrap().writable_places, ["/"]);
    }

    #[test]
    fn the_cards_a_run_left_are_counted() {
        let store = store();
        let session = store.create_session(1000, None, None).unwrap().id;
        store.put_pending_operation("op1", 1000, Some(&session), &serde_json::json!({"kind": "write_file"}), 3600, 100).unwrap();
        let now = crate::common::util::unix_now_secs_i64();
        assert_eq!(store.pending_operations_since(&session, now - 5).unwrap(), 1);
        assert_eq!(store.pending_operations_since(&session, now + 5).unwrap(), 0, "one made before the run");
    }

    #[test]
    fn a_user_keeps_so_many_and_their_conversation_takes_them_with_it() {
        let store = store();
        for _ in 0..MAX_SCHEDULES_PER_USER {
            store.insert_schedule(daily(&store, 1000, None)).unwrap().unwrap();
        }
        assert_eq!(store.insert_schedule(daily(&store, 1000, None)).unwrap().unwrap_err(), ScheduleRefused::TooMany);
        let one = store.insert_schedule(daily(&store, 1001, None)).unwrap().unwrap();
        assert!(store.delete_session(&one.session_id, 1001).unwrap());
        assert!(store.schedule(1001, &one.id).unwrap().is_none(), "the conversation's schedule goes with it");
    }
}
