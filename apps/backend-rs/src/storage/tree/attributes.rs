//! What is kept beside an inode's attributes: who last wrote its content,
//! and what the pipeline extracted from its bytes.

use super::*;

/// The key prefix of [`TreeStore::mark_writing`]'s rows.
const WRITING_MARK: &str = "fuse-writing:";

impl TreeStore {
    // --- Files the mount is writing ----------------------------------------

    /// Note that the mount writes `ino` through a handle, and the size its
    /// writes reached is on the row only once a second (PA-129). A mark left
    /// at the next start is a write the backend stopped in the middle of
    /// (fuse-terminal-audit-2026-12-15.md F12). Kept in `system_kv`, one row
    /// a file.
    pub fn mark_writing(&self, ino: u64) -> Result<(), BoxError> {
        let conn = self.writer();
        conn.cached_execute(
            "INSERT OR IGNORE INTO system_kv (key, value) VALUES (?1, '')",
            params![format!("{WRITING_MARK}{ino}")],
        )?;
        Ok(())
    }

    /// The mount's writes to `ino` are all on the row ([`Self::mark_writing`]).
    pub fn unmark_writing(&self, ino: u64) -> Result<(), BoxError> {
        let conn = self.writer();
        conn.cached_execute("DELETE FROM system_kv WHERE key = ?1", params![format!("{WRITING_MARK}{ino}")])?;
        Ok(())
    }

    /// The files marked as being written ([`Self::mark_writing`]).
    pub fn marked_writing(&self) -> Result<Vec<u64>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare("SELECT key FROM system_kv WHERE key LIKE ?1")?;
        let keys = stmt.query_map(params![format!("{WRITING_MARK}%")], |row| row.get::<_, String>(0))?;
        let mut inos = Vec::new();
        for key in keys {
            if let Some(ino) = key?.strip_prefix(WRITING_MARK).and_then(|ino| ino.parse().ok()) {
                inos.push(ino);
            }
        }
        Ok(inos)
    }

    // --- Rich metadata ----------------------------------------------------

    pub fn get_content_writer(&self, ino: u64) -> Result<Option<u32>, BoxError> {
        let conn = self.reader();
        let writer: Option<Option<i64>> = conn
            .cached_row(
                "SELECT content_writer_uid FROM inodes WHERE ino = ?1",
                params![ino as i64],
                |row| row.get(0),
            )
            .optional()?;
        Ok(writer.flatten().and_then(|uid| u32::try_from(uid).ok()))
    }

    /// Read on a reader first: FUSE asks on every write (SE-18), and the
    /// same user writing again needs no write transaction.
    pub fn note_content_writer(&self, ino: u64, uid: u32) -> Result<(), BoxError> {
        if self.get_content_writer(ino)? == Some(uid) {
            return Ok(());
        }
        Ok(Self::set_content_writer_in(&self.writer(), ino, uid)?)
    }

    pub(super) fn set_content_writer_in(conn: &Connection, ino: u64, uid: u32) -> rusqlite::Result<()> {
        conn.cached_execute(
            "UPDATE inodes SET content_writer_uid = ?1 WHERE ino = ?2",
            params![i64::from(uid), ino as i64],
        )?;
        Ok(())
    }

    /// What the pipeline extracted from the bytes of `ino`, and of which
    /// content version.
    pub fn get_rich_metadata(&self, ino: u64) -> Result<Option<RichMetadataRow>, BoxError> {
        let conn = self.reader();
        Ok(conn
            .cached_row(
                "SELECT source_version, json FROM inode_rich_metadata WHERE ino = ?1",
                params![ino as i64],
                |row| {
                    Ok(RichMetadataRow {
                        source_version: row.get::<_, i64>(0)? as u64,
                        json: row.get::<_, Option<String>>(1)?,
                    })
                },
            )
            .optional()?)
    }

    /// Record what was extracted from the bytes of `ino` at `source_version`
    /// (`None`: it found nothing).
    pub fn set_rich_metadata(&self, ino: u64, source_version: u64, json: Option<&str>) -> Result<(), BoxError> {
        self.writer().cached_execute(
            "INSERT INTO inode_rich_metadata (ino, source_version, json) VALUES (?1, ?2, ?3)
             ON CONFLICT(ino) DO UPDATE SET source_version = excluded.source_version, json = excluded.json",
            params![ino as i64, source_version as i64, json],
        )?;
        Ok(())
    }
}
