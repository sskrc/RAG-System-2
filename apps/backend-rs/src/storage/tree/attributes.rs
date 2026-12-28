//! What is kept beside an inode's attributes: who last wrote its content,
//! and what the pipeline extracted from its bytes.

use super::*;

/// The key prefix of [`TreeStore::mark_writing`]'s rows.
const WRITING_MARK: &str = "fuse-writing:";
/// The key prefix of [`TreeStore::begin_content_change`]'s rows.
const CHANGING_MARK: &str = "content-changing:";
/// The waits between the tries to put a change of content on the row.
const RECORD_WAITS: [std::time::Duration; 2] = [std::time::Duration::from_millis(50), std::time::Duration::from_millis(250)];

/// A change of a file's content that is under way
/// ([`TreeStore::begin_content_change`]). Dropped without a word, its mark
/// stays, and the next start gives the row the content's size and a new version.
#[must_use]
pub struct ContentChange {
    tree: Arc<TreeStore>,
    ino: u64,
    key: String,
}

impl ContentChange {
    /// The content changed: `update`, which says so, on the row. Tried a few
    /// times, as the content is there already. `false`: the file is gone.
    /// `settled`: the content on the disk stays what it is now, and the mark
    /// goes; otherwise the next start looks at it again.
    pub fn record(self, update: &crate::common::metadata::InodeUpdate, settled: bool) -> Result<bool, BoxError> {
        let mut waits = RECORD_WAITS.iter();
        let found = loop {
            match (self.tree.update_inode(self.ino, update), waits.next()) {
                (Ok(found), _) => break found,
                (Err(error), Some(wait)) => {
                    tracing::warn!(ino = self.ino, %error, "a file's new content could not be recorded; trying again");
                    std::thread::sleep(*wait);
                }
                (Err(error), None) => {
                    tracing::error!(ino = self.ino, %error, "a file's new content could not be recorded; the next start does");
                    return Err(error);
                }
            }
        };
        if settled || !found {
            self.unmark();
        }
        Ok(found)
    }

    /// Nothing of the content was changed.
    pub fn abandon(self) {
        self.unmark();
    }

    fn unmark(&self) {
        if let Err(error) = self.tree.end_content_change(&self.key) {
            tracing::warn!(ino = self.ino, %error, "could not take the mark of a file's changing content away");
        }
    }
}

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

    // --- Content that is about to change ------------------------------------

    /// Note that the content of `ino` is about to change on the disk, before it
    /// does: the disk and the row are two stores, and a stop or a failure
    /// between them leaves new bytes under the old version, which everything
    /// made of the file goes by (metadata-architecture-fixes-2026-12-28.md M1).
    /// Without the mark the content is not to be changed. One row of `system_kv`
    /// for each change, so that one's end is not another's.
    pub fn begin_content_change(self: &Arc<Self>, ino: u64) -> Result<ContentChange, BoxError> {
        let key = format!("{CHANGING_MARK}{ino}:{}", uuid::Uuid::new_v4());
        self.writer().cached_execute("INSERT INTO system_kv (key, value) VALUES (?1, '')", params![key])?;
        Ok(ContentChange { tree: self.clone(), ino, key })
    }

    fn end_content_change(&self, key: &str) -> Result<(), BoxError> {
        self.writer().cached_execute("DELETE FROM system_kv WHERE key = ?1", params![key])?;
        Ok(())
    }

    /// The changes of content that did not reach the row, for the start to put
    /// there.
    pub fn unfinished_content_changes(self: &Arc<Self>) -> Result<Vec<(u64, ContentChange)>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare("SELECT key FROM system_kv WHERE key LIKE ?1 ORDER BY key")?;
        let keys = stmt.query_map(params![format!("{CHANGING_MARK}%")], |row| row.get::<_, String>(0))?;
        let mut changes = Vec::new();
        for key in keys {
            let key = key?;
            let ino = key.strip_prefix(CHANGING_MARK).and_then(|rest| rest.split(':').next()).and_then(|ino| ino.parse().ok());
            if let Some(ino) = ino {
                changes.push((ino, ContentChange { tree: self.clone(), ino, key }));
            }
        }
        Ok(changes)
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
