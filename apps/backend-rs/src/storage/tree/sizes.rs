//! The size of a folder: the sum of the files below it, for everyone or
//! for one viewer.

use super::*;

impl TreeStore {
    /// One pass for every requested directory, instead of one subtree walk per
    /// directory. The recursion carries the directory it
    /// started from, so a single `GROUP BY` yields all the totals.
    ///
    /// `viewer` is the uid to count only the files it can see (SE-4), `None`
    /// for every file. Directories absent
    /// from the result have nothing to count; the caller treats a missing
    /// key as 0.
    fn recursive_sizes_filtered(
        &self,
        inos: &[u64],
        viewer: Option<u32>,
    ) -> Result<HashMap<u64, u64>, BoxError> {
        let mut out = HashMap::with_capacity(inos.len());
        // In chunks: one `IN (...)` of every folder of a large listing went
        // past SQLite's parameter limit (32766), and the error read as "every
        // size is 0" (explorer-huge-folders-2026-12-11.md). Each chunk takes
        // a read connection of its own, so a long walk does not hold one.
        for chunk in inos.chunks(BULK_CHUNK) {
            self.recursive_sizes_chunk(chunk, viewer, &mut out)?;
        }
        Ok(out)
    }

    /// [`Self::recursive_sizes_filtered`] for at most [`BULK_CHUNK`] folders.
    fn recursive_sizes_chunk(
        &self,
        inos: &[u64],
        viewer: Option<u32>,
        out: &mut HashMap<u64, u64>,
    ) -> Result<(), BoxError> {
        let conn = self.reader();
        let marks = placeholders(inos.len());
        // What the viewer reads of the files (`common::acl`): no ghost
        // traversal, which is for folders.
        let mut visible = String::new();
        let mut visible_params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if let Some(uid) = viewer {
            crate::common::acl::push_reads(&mut visible, &mut visible_params, "i", crate::common::acl::Subject::of(uid));
        }
        // CROSS JOIN keeps the order: the planner takes `sub` for large and reads
        // every inode of the server for a folder of a few files.
        let sql = format!(
            "WITH RECURSIVE sub(root, ino) AS (
                 SELECT d.parent_ino, d.child_ino FROM dir_entries d
                 WHERE d.parent_ino IN ({marks})
                 UNION ALL
                 SELECT s.root, d.child_ino
                 FROM dir_entries d JOIN sub s ON d.parent_ino = s.ino
             )
             SELECT s.root, COALESCE(SUM(i.size), 0)
             FROM sub s CROSS JOIN inodes i ON i.ino = s.ino
             WHERE i.kind != 1{visible}
             GROUP BY s.root"
        );
        let mut params: Vec<Box<dyn rusqlite::ToSql>> = inos
            .iter()
            .map(|ino| Box::new(*ino as i64) as Box<dyn rusqlite::ToSql>)
            .collect();
        params.extend(visible_params);
        let mut stmt = conn.prepare_cached(&sql)?;
        let rows = stmt.query_map(
            params_from_iter(params.iter().map(|p| p.as_ref())),
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
        )?;
        for row in rows {
            let (root, total) = row?;
            out.insert(root as u64, total.max(0) as u64);
        }
        Ok(())
    }
}
impl TreeStore {
    #[cfg(test)]
    pub fn get_recursive_size(&self, ino: u64) -> Result<u64, BoxError> {
        let conn = self.reader();
        let (kind_int, size): (i32, i64) = conn.query_row(
            "SELECT kind, size FROM inodes WHERE ino = ?1",
            params![ino as i64],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if Self::int_to_kind(kind_int) != FileKind::Directory {
            return Ok(size.max(0) as u64);
        }
        let total: Option<i64> = conn.query_row(
            "WITH RECURSIVE under_dir(ino) AS (
                 SELECT child_ino FROM dir_entries WHERE parent_ino = ?1
                 UNION ALL
                 SELECT d.child_ino FROM dir_entries d JOIN under_dir u ON d.parent_ino = u.ino
             )
             SELECT SUM(i.size) FROM inodes i JOIN under_dir u ON i.ino = u.ino WHERE i.kind != 1",
            params![ino as i64],
            |row| row.get(0),
        )?;
        Ok(total.unwrap_or(0).max(0) as u64)
    }

    /// One pass for every requested directory, instead of one subtree walk per
    /// directory. The recursion carries the directory it
    /// started from, so a single `GROUP BY` yields all the totals.
    ///
    /// Directories absent from the result have no descendants; the caller
    /// treats a missing key as 0.
    pub fn get_recursive_sizes(&self, inos: &[u64]) -> Result<HashMap<u64, u64>, BoxError> {
        self.recursive_sizes_filtered(inos, None)
    }

    /// [`Self::get_recursive_sizes`] over the files `uid` can see: the
    /// condition `services::access::check_visible` gives a file (its owner, an ACL
    /// Read for the uid or `*`), so a folder's
    /// size does not carry the total of what the caller cannot read
    /// (security-review-2026-10-12.md SE-4). The caller answers for an admin
    /// with the unfiltered one.
    pub fn get_recursive_sizes_visible_to(
        &self,
        inos: &[u64],
        uid: u32,
    ) -> Result<HashMap<u64, u64>, BoxError> {
        self.recursive_sizes_filtered(inos, Some(uid))
    }
}
