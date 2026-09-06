use crate::common::dedup::{DedupEvent, DedupStatsStore};
use crate::stores::db::Database;
use chrono::Local;
use rusqlite::{params, Connection, OptionalExtension};
use std::error::Error;
use std::sync::{Arc, Mutex};

pub struct SqliteDedupStatsStore {
    conn: Mutex<Connection>,
}

impl SqliteDedupStatsStore {
    /// Schema and PRAGMAs are owned by [`Database`].
    pub fn new(db: Arc<Database>) -> Result<Self, Box<dyn Error>> {
        let conn = db.open_connection()?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn import_stats(
        &self,
        saved: u64,
        inline: u64,
        count: u64,
        events: Vec<DedupEvent>,
    ) -> Result<(), Box<dyn Error>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;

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
            stmt.execute(params![e.timestamp, e.path, e.saved_bytes, e.event_type])?;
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
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?; // Use transaction for atomicity

        let timestamp = Local::now().format("%Y-%m-%d %H:%M:%S").to_string();

        // 1. Log event
        tx.execute(
            "INSERT INTO dedup_events (timestamp, path, saved_bytes, event_type) VALUES (?, ?, ?, ?)",
            params![timestamp, path, bytes, event_type],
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
        let conn = self.conn.lock().unwrap();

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
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT timestamp, path, saved_bytes, event_type FROM dedup_events ORDER BY id DESC LIMIT ?")?;

        let rows = stmt.query_map(params![limit], |row| {
            Ok(DedupEvent {
                timestamp: row.get(0)?,
                path: row.get(1)?,
                saved_bytes: row.get(2)?,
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
