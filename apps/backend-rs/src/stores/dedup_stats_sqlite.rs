use crate::common::dedup::{DedupEvent, DedupStatsStore};
use crate::stores::db::Database;
use rusqlite::{params, Connection, OptionalExtension};
use std::error::Error;
use std::sync::{Arc, Mutex};

pub struct SqliteDedupStatsStore {
    /// Writes go through the process-wide writer connection owned by
    /// [`Database`] (shared with every other store on the same file).
    db: Arc<Database>,
    /// Reads run on their own connection so they never queue behind
    /// the writer's mutex (see `reader`).
    read_conn: Mutex<Connection>,
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

impl SqliteDedupStatsStore {
    /// Lock the shared write connection. Never call another store while
    /// holding it (they share the mutex).
    fn writer(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.db.writer()
    }

    /// Lock the read-only connection.
    ///
    /// In WAL mode readers never block on the writer — but only if they do
    /// not share the writer's `Mutex`. Routing the read paths here keeps a
    /// long write (a transcript upsert, an index result, a queue claim) from
    /// stalling every concurrent read behind it.
    fn reader(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.read_conn.lock().unwrap()
    }

    /// Schema and PRAGMAs are owned by [`Database`].
    pub fn new(db: Arc<Database>) -> Result<Self, Box<dyn Error>> {
        let read_conn = db.open_reader()?;
        Ok(Self {
            db,
            read_conn: Mutex::new(read_conn),
        })
    }

    pub fn import_stats(
        &self,
        saved: u64,
        inline: u64,
        count: u64,
        events: Vec<DedupEvent>,
    ) -> Result<(), Box<dyn Error>> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;

        tx.execute(
            "INSERT OR REPLACE INTO dedup_stats_global (key, value) VALUES ('saved_bytes', ?)",
            params![saved],
        )?;
        tx.execute("INSERT OR REPLACE INTO dedup_stats_global (key, value) VALUES ('inline_saved_bytes', ?)", params![inline])?;
        tx.execute(
            "INSERT OR REPLACE INTO dedup_stats_global (key, value) VALUES ('dedup_count', ?)",
            params![count],
        )?;

        let mut stmt = tx.prepare("INSERT INTO dedup_events (timestamp, path, saved_bytes, event_type) VALUES (?, ?, ?, ?)")?;
        for e in events {
            let ts = crate::common::media_values::capture_epoch(&e.timestamp).unwrap_or_else(now_secs);
            stmt.execute(params![ts, e.path, e.saved_bytes as i64, e.event_type])?;
        }
        drop(stmt);

        tx.commit()?;
        Ok(())
    }
}

impl DedupStatsStore for SqliteDedupStatsStore {
    fn record_dedup(
        &self,
        bytes: u64,
        path: &str,
        event_type: &str,
    ) -> Result<(), Box<dyn Error + Send + Sync>> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?; // Use transaction for atomicity

        // 1. Log event
        tx.execute(
            "INSERT INTO dedup_events (timestamp, path, saved_bytes, event_type) VALUES (?, ?, ?, ?)",
            params![now_secs(), path, bytes as i64, event_type],
        )?;

        // 2. Update stats
        // Global count
        tx.execute(
            "INSERT INTO dedup_stats_global (key, value) VALUES ('dedup_count', 1)
             ON CONFLICT(key) DO UPDATE SET value = value + 1",
            [],
        )?;

        // Saved bytes
        let key = if event_type == "inline" {
            "inline_saved_bytes"
        } else {
            "saved_bytes"
        };

        tx.execute(
            &format!(
                "INSERT INTO dedup_stats_global (key, value) VALUES (?, ?) 
             ON CONFLICT(key) DO UPDATE SET value = value + ?",
            ),
            params![key, bytes, bytes],
        )?;

        tx.commit()?;
        Ok(())
    }

    fn get_stats(&self) -> Result<(u64, u64, u64), Box<dyn Error + Send + Sync>> {
        let conn = self.reader();

        let saved: u64 = conn
            .query_row(
                "SELECT value FROM dedup_stats_global WHERE key = 'saved_bytes'",
                [],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or(0);

        let inline_saved: u64 = conn
            .query_row(
                "SELECT value FROM dedup_stats_global WHERE key = 'inline_saved_bytes'",
                [],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or(0);

        let count: u64 = conn
            .query_row(
                "SELECT value FROM dedup_stats_global WHERE key = 'dedup_count'",
                [],
                |row| row.get(0),
            )
            .optional()?
            .unwrap_or(0);

        Ok((saved, inline_saved, count))
    }

    fn get_events(&self, limit: usize) -> Result<Vec<DedupEvent>, Box<dyn Error + Send + Sync>> {
        let conn = self.reader();
        let mut stmt = conn.prepare("SELECT timestamp, path, saved_bytes, event_type FROM dedup_events ORDER BY id DESC LIMIT ?")?;

        let rows = stmt.query_map(params![limit as i64], |row| {
            Ok(DedupEvent {
                timestamp: crate::common::media_values::rfc3339_text(row.get::<_, i64>(0)?),
                path: row.get(1)?,
                saved_bytes: row.get::<_, i64>(2)?.max(0) as u64,
                event_type: row.get(3)?,
            })
        })?;

        let mut events = Vec::new();
        for r in rows {
            events.push(r?);
        }
        Ok(events)
    }
}
