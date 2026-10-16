//! Login sessions: the rows behind the session cookie
//! (security-review-fixes-2026-10-06.md SR-48).
//!
//! The cookie used to carry the uid, the admin flag and the issue time, and
//! nothing on the server knew it existed: logging out cleared the browser's
//! copy, and any other copy stayed good until it expired (7 days, 1 hour for
//! an admin). Now the cookie carries a random id and the row here is what
//! makes it a session, so deleting the row ends every copy at once.
//!
//! The id itself is not stored, only its SHA-256 (`api::auth` hashes it):
//! someone who can read the database still cannot make a cookie.

use rusqlite::{params, OptionalExtension};
use std::sync::Arc;

use crate::stores::db::{begin_write, Database};

pub type StoreResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// What a session row says. Lifetimes are judged by the caller against the
/// current settings, so a shorter `FS_SESSION_MAX_AGE_SECONDS` applies to
/// sessions already issued.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRow {
    pub uid: u32,
    pub oidc_admin: bool,
    /// Unix seconds.
    pub issued_at: u64,
    /// `FS_SESSION_GENERATION` at the time of issue.
    pub generation: String,
}

/// Which rows a new login sweeps out: those past the longest lifetime, and
/// admin rows past the admin lifetime (unix seconds).
#[derive(Debug, Clone, Copy)]
pub struct SessionSweep {
    pub issued_before: u64,
    pub admin_issued_before: u64,
    /// Sessions kept per uid, newest first; older ones are logged out.
    pub max_per_uid: u32,
}

pub struct SessionStore {
    db: Arc<Database>,
}

impl SessionStore {
    pub fn new(db: Arc<Database>) -> Self {
        Self { db }
    }

    /// Record a new session under `id_hash`, after sweeping out expired rows
    /// and the uid's oldest beyond `sweep.max_per_uid`.
    pub fn create(
        &self,
        id_hash: &str,
        row: &SessionRow,
        oidc_sid: Option<&str>,
        sweep: SessionSweep,
    ) -> StoreResult<()> {
        let mut conn = self.db.writer();
        let tx = begin_write(&mut conn)?;
        tx.execute(
            "DELETE FROM auth_sessions
             WHERE issued_at < ?1 OR (oidc_admin = 1 AND issued_at < ?2)",
            params![sweep.issued_before as i64, sweep.admin_issued_before as i64],
        )?;
        tx.execute(
            "INSERT INTO auth_sessions (id_hash, uid, oidc_admin, issued_at, generation, oidc_sid)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                id_hash,
                row.uid,
                row.oidc_admin as i64,
                row.issued_at as i64,
                row.generation,
                oidc_sid,
            ],
        )?;
        tx.execute(
            "DELETE FROM auth_sessions
             WHERE uid = ?1 AND id_hash NOT IN (
                 SELECT id_hash FROM auth_sessions WHERE uid = ?1
                 ORDER BY issued_at DESC, rowid DESC LIMIT ?2)",
            params![row.uid, sweep.max_per_uid],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn get(&self, id_hash: &str) -> StoreResult<Option<SessionRow>> {
        let conn = self.db.reader();
        let row = conn
            .query_row(
                "SELECT uid, oidc_admin, issued_at, generation FROM auth_sessions WHERE id_hash = ?1",
                params![id_hash],
                |row| {
                    Ok(SessionRow {
                        uid: row.get(0)?,
                        oidc_admin: row.get::<_, i64>(1)? != 0,
                        issued_at: row.get::<_, i64>(2)?.max(0) as u64,
                        generation: row.get(3)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    /// Log one session out. Returns its uid when there was one.
    pub fn delete(&self, id_hash: &str) -> StoreResult<Option<u32>> {
        let mut conn = self.db.writer();
        let tx = begin_write(&mut conn)?;
        let uid = tx
            .query_row(
                "DELETE FROM auth_sessions WHERE id_hash = ?1 RETURNING uid",
                params![id_hash],
                |row| row.get(0),
            )
            .optional()?;
        tx.commit()?;
        Ok(uid)
    }

    /// Log out every session the IdP's session `oidc_sid` opened. Returns
    /// their uids.
    pub fn delete_by_oidc_sid(&self, oidc_sid: &str) -> StoreResult<Vec<u32>> {
        let mut conn = self.db.writer();
        let tx = begin_write(&mut conn)?;
        let uids = {
            let mut stmt = tx.prepare("DELETE FROM auth_sessions WHERE oidc_sid = ?1 RETURNING uid")?;
            let uids = stmt
                .query_map(params![oidc_sid], |row| row.get(0))?
                .collect::<Result<Vec<u32>, _>>()?;
            uids
        };
        tx.commit()?;
        Ok(uids)
    }
}

impl SessionStore {
    /// Log out every session of `uid` (security-review-2026-10-07.md
    /// SC-33). Returns how many there were.
    pub fn delete_by_uid(&self, uid: u32) -> StoreResult<usize> {
        let mut conn = self.db.writer();
        let tx = begin_write(&mut conn)?;
        let deleted = tx.execute("DELETE FROM auth_sessions WHERE uid = ?1", params![uid])?;
        tx.commit()?;
        Ok(deleted)
    }

    /// The uids that have a session.
    pub fn uids(&self) -> StoreResult<Vec<u32>> {
        let conn = self.db.reader();
        let mut stmt = conn.prepare("SELECT DISTINCT uid FROM auth_sessions ORDER BY uid")?;
        let uids = stmt.query_map([], |row| row.get(0))?.collect::<Result<Vec<u32>, _>>()?;
        Ok(uids)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_users_sessions_end_together() {
        let store = store();
        store.create("a", &row(20_000, false, 100), None, KEEP_ALL).unwrap();
        store.create("b", &row(20_000, true, 101), None, KEEP_ALL).unwrap();
        store.create("c", &row(20_001, false, 102), None, KEEP_ALL).unwrap();
        assert_eq!(store.uids().unwrap(), vec![20_000, 20_001]);
        assert_eq!(store.delete_by_uid(20_000).unwrap(), 2);
        assert!(store.get("a").unwrap().is_none() && store.get("b").unwrap().is_none());
        assert!(store.get("c").unwrap().is_some());
        assert_eq!(store.uids().unwrap(), vec![20_001]);
        assert_eq!(store.delete_by_uid(20_000).unwrap(), 0);
    }

    fn store() -> SessionStore {
        SessionStore::new(Arc::new(Database::open_temp().unwrap()))
    }

    fn row(uid: u32, oidc_admin: bool, issued_at: u64) -> SessionRow {
        SessionRow {
            uid,
            oidc_admin,
            issued_at,
            generation: String::new(),
        }
    }

    const KEEP_ALL: SessionSweep = SessionSweep {
        issued_before: 0,
        admin_issued_before: 0,
        max_per_uid: 100,
    };

    #[test]
    fn a_session_is_found_until_it_is_deleted() {
        let store = store();
        store.create("a", &row(20_000, false, 100), None, KEEP_ALL).unwrap();
        assert_eq!(store.get("a").unwrap(), Some(row(20_000, false, 100)));
        assert_eq!(store.get("b").unwrap(), None);
        assert_eq!(store.delete("a").unwrap(), Some(20_000));
        assert_eq!(store.get("a").unwrap(), None);
        assert_eq!(store.delete("a").unwrap(), None);
    }

    #[test]
    fn the_idps_session_logs_out_every_row_it_opened() {
        let store = store();
        store.create("a", &row(20_000, true, 100), Some("idp-1"), KEEP_ALL).unwrap();
        store.create("b", &row(20_000, false, 101), Some("idp-1"), KEEP_ALL).unwrap();
        store.create("c", &row(20_001, false, 102), Some("idp-2"), KEEP_ALL).unwrap();
        store.create("d", &row(20_002, false, 103), None, KEEP_ALL).unwrap();
        let mut uids = store.delete_by_oidc_sid("idp-1").unwrap();
        uids.sort();
        assert_eq!(uids, vec![20_000, 20_000]);
        assert!(store.get("a").unwrap().is_none() && store.get("b").unwrap().is_none());
        assert!(store.get("c").unwrap().is_some() && store.get("d").unwrap().is_some());
        assert!(store.delete_by_oidc_sid("idp-9").unwrap().is_empty());
    }

    #[test]
    fn a_login_sweeps_expired_rows_and_a_uids_oldest() {
        let store = store();
        store.create("old", &row(20_000, false, 10), None, KEEP_ALL).unwrap();
        store.create("old-admin", &row(20_001, true, 500), None, KEEP_ALL).unwrap();
        store.create("admin", &row(20_001, true, 900), None, KEEP_ALL).unwrap();
        let sweep = SessionSweep {
            issued_before: 100,
            admin_issued_before: 800,
            max_per_uid: 2,
        };
        store.create("new", &row(20_002, false, 1_000), None, sweep).unwrap();
        assert!(store.get("old").unwrap().is_none());
        assert!(store.get("old-admin").unwrap().is_none());
        assert!(store.get("admin").unwrap().is_some());

        for (i, id) in ["n1", "n2", "n3"].iter().enumerate() {
            store.create(id, &row(20_002, false, 1_001 + i as u64), None, sweep).unwrap();
        }
        // Two kept for the uid: the newest.
        assert!(store.get("new").unwrap().is_none() && store.get("n1").unwrap().is_none());
        assert!(store.get("n2").unwrap().is_some() && store.get("n3").unwrap().is_some());
        assert!(store.get("admin").unwrap().is_some(), "another uid's rows are not counted");
    }
}
