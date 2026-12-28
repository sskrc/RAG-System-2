//! Path resolution: an inode's absolute path (`inode_paths`), its path
//! below a folder, and whether a uuid still has a name.

use super::*;

impl TreeStore {
    /// Absolute virtual path of `ino`. One indexed lookup (`inode_paths`); an
    /// inode that is not linked anywhere resolves to "/".
    pub fn full_path(&self, ino: u64) -> Result<String, BoxError> {
        Ok(self.get_path(ino)?.unwrap_or_else(|| "/".to_string()))
    }

    /// Whether the inode with the uuid `uuid` still has a name. The
    /// subscribers of `FileDeleted { file_uuid }` ask before discarding
    /// per-uuid state (vectors, thumbnail and preview caches).
    ///
    /// Not whether the inode exists: `FileDeleted` carries the uuid only when
    /// the last name went, and the nameless inode stays until the removal
    /// thread takes it, or until the last close of a handle the mount has on
    /// it. Asking for the row found it nearly every time, and a deleted
    /// file kept its vectors, thumbnails and previews
    /// (deleted-file-state-kept-2026-10-18.md). A uuid names one inode, so a
    /// hard link is the same row and keeps its name here.
    pub fn uuid_is_named(&self, uuid: &str) -> bool {
        let conn = self.reader();
        conn.cached_row(
            "SELECT 1 FROM inodes JOIN dir_entries ON dir_entries.child_ino = inodes.ino WHERE inodes.uuid = ?1 LIMIT 1",
            params![uuid],
            |_| Ok(()),
        )
        .optional()
        .map(|found| found.is_some())
        // A store that cannot answer keeps the state: what is dropped for a
        // file that still exists is not made again until it changes.
        .unwrap_or(true)
    }

    pub fn get_path(&self, ino: u64) -> Result<Option<String>, BoxError> {
        if ino == ROOT_INODE {
            return Ok(Some("/".to_string()));
        }
        let conn = self.reader();
        Ok(conn
            .cached_row(
                "SELECT CASE p.path WHEN '/' THEN '/' ELSE p.path || '/' END || d.name
                 FROM dir_entries d JOIN inode_paths p ON p.ino = d.parent_ino
                 WHERE d.child_ino = ?1
                 ORDER BY d.parent_ino, d.name LIMIT 1",
                params![ino as i64],
                |row| row.get::<_, String>(0),
            )
            .optional()?)
    }

    pub fn get_path_below(&self, ino: u64, dir_ino: u64) -> Result<Option<String>, BoxError> {
        let Some(dir_path) = self.get_path(dir_ino)? else {
            return Ok(None);
        };
        let conn = self.reader();
        // Every name of the inode is a row of `inode_paths`; the ones below
        // the folder are a range on its key (`'0'` is the character after
        // `'/'`), so the folder's name is not read as a pattern.
        let dir_path = dir_path.trim_end_matches('/');
        let path: Option<String> = if dir_path.is_empty() {
            conn.cached_row(
                "SELECT path FROM inode_paths WHERE ino = ?1 AND path > '/' ORDER BY path LIMIT 1",
                params![ino as i64],
                |row| row.get(0),
            )
            .optional()?
        } else {
            conn.cached_row(
                "SELECT path FROM inode_paths
                 WHERE ino = ?1 AND path >= ?2 || '/' AND path < ?2 || '0'
                 ORDER BY path LIMIT 1",
                params![ino as i64, dir_path],
                |row| row.get(0),
            )
            .optional()?
        };
        Ok(path.and_then(|path| crate::common::metadata::strip_dir_prefix(&path, dir_path)))
    }
}
