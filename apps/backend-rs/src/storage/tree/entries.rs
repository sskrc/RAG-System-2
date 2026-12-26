//! The tree's own rows inside a write transaction: a folder's entries
//! (`dir_entries`) and the paths they make (`inode_paths`), named, taken out
//! and moved.

use super::*;

impl TreeStore {
    // --- Tree helpers -----------------------------------------------------

    pub(super) fn entry_child(conn: &Connection, parent: u64, name: &str) -> rusqlite::Result<Option<u64>> {
        conn.cached_row(
            "SELECT child_ino FROM dir_entries WHERE parent_ino = ?1 AND name = ?2",
            params![parent as i64, name],
            |row| row.get::<_, i64>(0).map(|v| v as u64),
        )
        .optional()
    }

    /// Every absolute path of `ino` (usually one; several for a hard link).
    fn paths_of(conn: &Connection, ino: u64) -> rusqlite::Result<Vec<String>> {
        let mut stmt =
            conn.prepare_cached("SELECT path FROM inode_paths WHERE ino = ?1 ORDER BY path")?;
        let rows = stmt.query_map(params![ino as i64], |row| row.get::<_, String>(0))?;
        rows.collect()
    }

    /// Parents of `ino` (one for directories; several for a hard-linked file).
    pub(super) fn parents_of(conn: &Connection, ino: u64) -> rusqlite::Result<Vec<u64>> {
        let mut stmt = conn.prepare_cached(
            "SELECT DISTINCT parent_ino FROM dir_entries WHERE child_ino = ?1 ORDER BY parent_ino",
        )?;
        let rows = stmt.query_map(params![ino as i64], |row| {
            row.get::<_, i64>(0).map(|v| v as u64)
        })?;
        rows.collect()
    }

    /// Record `root_path` for `child` and the paths of everything below it.
    fn insert_subtree_paths(
        tx: &Transaction<'_>,
        child: u64,
        root_path: &str,
    ) -> rusqlite::Result<()> {
        tx.cached_execute(
            "WITH RECURSIVE sub(ino, path) AS (
                 SELECT ?1, ?2
                 UNION ALL
                 SELECT d.child_ino, sub.path || '/' || d.name
                 FROM dir_entries d JOIN sub ON d.parent_ino = sub.ino
             )
             INSERT OR IGNORE INTO inode_paths (path, ino) SELECT path, ino FROM sub",
            params![child as i64, root_path],
        )?;
        Ok(())
    }

    /// Delete `path` and every path below it.
    fn delete_subtree_paths(tx: &Transaction<'_>, path: &str) -> rusqlite::Result<()> {
        // '0' is the character after '/', so this range is exactly "path/…".
        tx.cached_execute(
            "DELETE FROM inode_paths
             WHERE path = ?1 OR (path >= ?1 || '/' AND path < ?1 || '0')",
            params![path],
        )?;
        Ok(())
    }

    fn touch(tx: &Transaction<'_>, ino: u64, now_ns: i64) -> rusqlite::Result<()> {
        tx.cached_execute(
            "UPDATE inodes SET mtime_ns = ?2, ctime_ns = ?2 WHERE ino = ?1",
            params![ino as i64, now_ns],
        )?;
        Ok(())
    }

    /// `unlink_child`'s writes, inside the caller's transaction: the entry,
    /// the paths below it and the parent's times.
    pub(super) fn unlink_entry_in(tx: &Transaction<'_>, parent: u64, name: &str) -> rusqlite::Result<()> {
        tx.cached_execute(
            "DELETE FROM dir_entries WHERE parent_ino = ?1 AND name = ?2",
            params![parent as i64, name],
        )?;
        for parent_path in Self::paths_of(tx, parent)? {
            Self::delete_subtree_paths(tx, &join_path(&parent_path, name))?;
        }
        Self::touch(tx, parent, Self::time_to_int(SystemTime::now()))?;
        Ok(())
    }

    /// How many names point at `ino`.
    pub(super) fn names_of(conn: &Connection, ino: u64) -> rusqlite::Result<i64> {
        conn.cached_row(
            "SELECT COUNT(*) FROM dir_entries WHERE child_ino = ?1",
            params![ino as i64],
            |row| row.get(0),
        )
    }

    /// How many entries the directory `ino` holds.
    pub(super) fn entries_of(conn: &Connection, ino: u64) -> rusqlite::Result<i64> {
        conn.cached_row(
            "SELECT COUNT(*) FROM dir_entries WHERE parent_ino = ?1",
            params![ino as i64],
            |row| row.get(0),
        )
    }

    pub(super) fn kind_of(conn: &Connection, ino: u64) -> rusqlite::Result<Option<FileKind>> {
        Ok(conn
            .cached_row(
                "SELECT kind FROM inodes WHERE ino = ?1",
                params![ino as i64],
                |row| row.get::<_, i32>(0),
            )
            .optional()?
            .map(Self::int_to_kind))
    }

    /// The rows of the directory `ino` itself (not its entries, which are
    /// empty by now): what `remove_inode` removes, without the blob step a
    /// directory has no use for.
    pub(super) fn delete_inode_row(tx: &Transaction<'_>, ino: u64) -> rusqlite::Result<()> {
        tx.cached_execute("DELETE FROM inodes WHERE ino = ?1", params![ino as i64])?;
        Ok(())
    }

    /// `rename_entry`'s writes, inside the caller's transaction: `child` is
    /// what `old_parent/old_name` points at, and `new_parent/new_name` is free.
    pub(super) fn rename_in(
        tx: &Transaction<'_>,
        child: u64,
        (old_parent, old_name): (u64, &str),
        (new_parent, new_name): (u64, &str),
    ) -> Result<(), BoxError> {
        let old_paths: Vec<String> = Self::paths_of(tx, old_parent)?
            .iter()
            .map(|p| join_path(p, old_name))
            .collect();
        let new_paths: Vec<String> = Self::paths_of(tx, new_parent)?
            .iter()
            .map(|p| join_path(p, new_name))
            .collect();
        for old in &old_paths {
            for new in &new_paths {
                if new == old || new.starts_with(&format!("{old}/")) {
                    return Err("cannot move a directory into itself".into());
                }
            }
        }

        // Folders are measured where they are made (SD-12); a move puts a
        // whole tree at a new path without that, so its deepest folder is
        // asked here, before anything is written (SE-54).
        if Self::kind_of(tx, child)? == Some(FileKind::Directory) {
            let mut below = 0usize;
            for old in &old_paths {
                let deepest: Option<i64> = tx.cached_row(
                    "SELECT MAX(length(CAST(p.path AS BLOB)))
                     FROM inode_paths p JOIN inodes i ON i.ino = p.ino
                     WHERE i.kind = 1 AND p.path >= ?1 || '/' AND p.path < ?1 || '0'",
                    params![old],
                    |row| row.get(0),
                )?;
                if let Some(deepest) = deepest {
                    below = below.max((deepest as usize).saturating_sub(old.len()));
                }
            }
            for new in &new_paths {
                if new.len() + below > crate::common::names::MAX_PATH_BYTES {
                    return Err(Box::new(crate::common::fs_error::FsError::PathTooLong));
                }
            }
        }

        tx.cached_execute(
            "UPDATE dir_entries SET parent_ino = ?3, name = ?4
             WHERE parent_ino = ?1 AND name = ?2",
            params![old_parent as i64, old_name, new_parent as i64, new_name],
        )?;

        if old_paths.len() == 1 && new_paths.len() == 1 {
            // The common case: one prefix rewrite covers the whole subtree.
            tx.cached_execute(
                "UPDATE inode_paths
                 SET path = ?2 || substr(path, length(?1) + 1)
                 WHERE path = ?1 OR (path >= ?1 || '/' AND path < ?1 || '0')",
                params![&old_paths[0], &new_paths[0]],
            )?;
        } else {
            for old in &old_paths {
                Self::delete_subtree_paths(tx, old)?;
            }
            for new in &new_paths {
                Self::insert_subtree_paths(tx, child, new)?;
            }
        }

        let now = Self::time_to_int(SystemTime::now());
        Self::touch(tx, old_parent, now)?;
        if new_parent != old_parent {
            Self::touch(tx, new_parent, now)?;
        }
        tx.cached_execute(
            "UPDATE inodes SET ctime_ns = ?2 WHERE ino = ?1",
            params![child as i64, now],
        )?;
        Ok(())
    }
    /// `link_child`'s writes, inside the caller's transaction (the name was
    /// checked free by the caller).
    pub(super) fn link_child_in(
        tx: &rusqlite::Transaction<'_>,
        parent: u64,
        name: &str,
        child: u64,
    ) -> Result<(), BoxError> {
        tx.cached_execute(
            "INSERT INTO dir_entries (parent_ino, name, child_ino) VALUES (?1, ?2, ?3)",
            params![parent as i64, name, child as i64],
        )?;
        for parent_path in Self::paths_of(tx, parent)? {
            Self::insert_subtree_paths(tx, child, &join_path(&parent_path, name))?;
        }
        Self::touch(tx, parent, Self::time_to_int(SystemTime::now()))?;
        Ok(())
    }
}
