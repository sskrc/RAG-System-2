//! Inode numbers given out, and walks over every file by number, blob
//! uuid or path.

use super::*;

/// Inode numbers taken from the sequence in one commit.
const NUMBERS_AT_ONCE: u64 = 64;

impl TreeStore {
    // --- Inode numbers ----------------------------------------------------

    /// A number no inode has had. Taken from the sequence [`NUMBERS_AT_ONCE`]
    /// at a time: a commit for each was one of the six that making a file
    /// took (performance-2026-12-26.md). What is left when the server stops is
    /// skipped, not given out again.
    pub fn next_inode(&self) -> Result<u64, BoxError> {
        let mut numbers = self.numbers.lock();
        // An inode saved with a number of its caller's choosing may be in the
        // range, or past it.
        if numbers.is_empty() || numbers.start <= self.highest_inode()? {
            *numbers = self.take_numbers()?;
        }
        numbers.next().ok_or_else(|| "the inode numbers ran out".into())
    }

    fn take_numbers(&self) -> Result<std::ops::Range<u64>, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let current: Option<i64> = tx
            .cached_row("SELECT next FROM inode_sequence WHERE id = 1", [], |row| {
                row.get(0)
            })
            .optional()?;
        let mut next = current.map(|v| v as u64).unwrap_or(2);
        // MAX on the INTEGER PRIMARY KEY is a single B-tree descent; it guards
        // against callers that saved inodes with explicit numbers.
        let max_id: Option<i64> = tx
            .cached_row("SELECT MAX(ino) FROM inodes", [], |row| row.get(0))
            .optional()?
            .flatten();
        if let Some(max_id) = max_id {
            if next <= max_id as u64 {
                next = max_id as u64 + 1;
            }
        }
        tx.cached_execute(
            "INSERT INTO inode_sequence (id, next) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET next = excluded.next",
            params![(next + NUMBERS_AT_ONCE) as i64],
        )?;
        tx.commit()?;
        Ok(next..next + NUMBERS_AT_ONCE)
    }

    /// The highest inode number in use: how many inodes there are, near
    /// enough, for `statfs` (numbers are given out in order). One descent of
    /// the primary key, where a count would read every row.
    pub fn highest_inode(&self) -> Result<u64, BoxError> {
        let conn = self.reader();
        let max: Option<i64> = conn.cached_row("SELECT MAX(ino) FROM inodes", [], |row| row.get(0))?;
        Ok(max.unwrap_or(0) as u64)
    }

    pub fn list_blob_ids(
        &self,
        start_after: Option<String>,
        limit: usize,
    ) -> Result<Vec<String>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(
            "SELECT uuid FROM inodes WHERE kind = 0 AND uuid > ?1 ORDER BY uuid LIMIT ?2",
        )?;
        let after = start_after.unwrap_or_default();
        let rows = stmt.query_map(params![after, limit as i64], |row| row.get::<_, String>(0))?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }



    pub fn list_descendant_files(
        &self,
        dir_ino: u64,
        limit: usize,
    ) -> Result<Option<Vec<crate::common::metadata::DescendantFile>>, BoxError> {
        let Some(dir_path) = self.get_path(dir_ino)? else {
            return Ok(None);
        };
        // Half-open range on the path primary key: everything that starts
        // with "<dir>/" sorts between "<dir>/" and "<dir>0" ('0' follows '/'
        // in byte order). No LIKE, no escaping, index order.
        let prefix = if dir_path == "/" {
            "/".to_string()
        } else {
            format!("{}/", dir_path.trim_end_matches('/'))
        };
        let upper = format!("{}0", prefix.trim_end_matches('/'));
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(
            "SELECT ip.ino, ip.path, i.uuid
               FROM inode_paths ip
               JOIN inodes i ON i.ino = ip.ino
              WHERE i.kind = 0 AND ip.path > ?1 AND ip.path < ?2
              ORDER BY ip.path
              LIMIT ?3",
        )?;
        let rows = stmt.query_map(params![prefix, upper, limit as i64], |row| {
            Ok(crate::common::metadata::DescendantFile {
                ino: row.get::<_, i64>(0)? as u64,
                path: row.get(1)?,
                file_uuid: row.get(2)?,
            })
        })?;
        Ok(Some(rows.collect::<Result<Vec<_>, _>>()?))
    }


    pub fn list_file_inos_after(&self, after_ino: u64, limit: usize) -> Result<Vec<u64>, BoxError> {
        let conn = self.reader();
        // kind 0 = FileKind::File (see kind_to_int).
        let mut stmt = conn.prepare_cached(
            "SELECT ino FROM inodes
              WHERE kind = 0 AND ino > ?1
              ORDER BY ino
              LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![after_ino as i64, limit as i64], |row| {
            row.get::<_, i64>(0)
        })?;
        Ok(rows
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .map(|ino| ino as u64)
            .collect())
    }





}
