//! What is kept beside an inode's attributes: who last wrote its content,
//! and what the pipeline extracted from its bytes.

use super::*;

impl TreeStore {
    // --- Rich metadata ----------------------------------------------------

    pub fn get_content_writer(&self, ino: u64) -> Result<Option<u32>, BoxError> {
        let conn = self.reader();
        let writer: Option<Option<i64>> = conn
            .query_row(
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
        self.writer().execute(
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
            .query_row(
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
        self.writer().execute(
            "INSERT INTO inode_rich_metadata (ino, source_version, json) VALUES (?1, ?2, ?3)
             ON CONFLICT(ino) DO UPDATE SET source_version = excluded.source_version, json = excluded.json",
            params![ino as i64, source_version as i64, json],
        )?;
        Ok(())
    }
}
