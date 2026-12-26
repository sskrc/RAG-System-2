//! Who can see something below a folder (`inode_visibility`, ghost
//! traversal): kept right in each change's transaction, announced once
//! committed, checked and rebuilt; and the chain of folders below one.

use super::*;

impl TreeStore {
    // --- Visibility helpers -------------------------------------------------

    /// Principals that can see something directly below `ino`: owners and
    /// Read grantees of its children, plus whatever the children themselves
    /// expose from further down.
    fn compute_visibility(conn: &Connection, ino: u64) -> rusqlite::Result<BTreeSet<String>> {
        let kids = "SELECT child_ino FROM dir_entries WHERE parent_ino = ?1";
        let mut stmt = conn.prepare_cached(&format!(
            "{} UNION SELECT v.principal FROM inode_visibility v WHERE v.ino IN ({kids})",
            crate::common::acl::readers_sql(kids)
        ))?;
        let rows = stmt.query_map(params![ino as i64], |row| row.get::<_, String>(0))?;
        rows.collect()
    }

    fn stored_visibility(conn: &Connection, ino: u64) -> rusqlite::Result<BTreeSet<String>> {
        let mut stmt =
            conn.prepare_cached("SELECT principal FROM inode_visibility WHERE ino = ?1")?;
        let rows = stmt.query_map(params![ino as i64], |row| row.get::<_, String>(0))?;
        rows.collect()
    }

    /// What `child` puts into its folder's set: its owner, its ACL's readers,
    /// and what can be seen below it ([`Self::compute_visibility`] for one
    /// child).
    pub(super) fn principals_of(conn: &Connection, child: u64) -> rusqlite::Result<BTreeSet<String>> {
        let mut stmt = conn.prepare_cached(&format!(
            "{} UNION SELECT principal FROM inode_visibility WHERE ino = ?1",
            crate::common::acl::readers_sql("?1")
        ))?;
        let rows = stmt.query_map(params![child as i64], |row| row.get::<_, String>(0))?;
        rows.collect()
    }

    /// `child` was named in `parent`: add what it puts in to `parent`'s set
    /// and, as far as anything was new, to the folders above. A new name can
    /// only add, so nothing is recomputed: a create used to rescan every entry
    /// of its folder, which made a flat import quadratic.
    pub(super) fn visibility_after_naming(tx: &Transaction<'_>, parent: u64, child: u64) -> rusqlite::Result<Vec<(u64, u64)>> {
        let mut changed = Vec::new();
        let mut added = Self::principals_of(tx, child)?;
        let mut node = parent;
        let mut seen = HashSet::new();
        while seen.insert(node) {
            let stored = Self::stored_visibility(tx, node)?;
            let new: BTreeSet<String> = added.difference(&stored).cloned().collect();
            if new.is_empty() {
                break;
            }
            let mut insert = tx.prepare_cached("INSERT INTO inode_visibility (ino, principal) VALUES (?1, ?2)")?;
            for principal in &new {
                insert.execute(params![node as i64, principal])?;
            }
            // A folder has one name (the root none).
            let above = Self::parents_of(tx, node)?.first().copied();
            changed.push((node, above.unwrap_or(0)));
            let Some(above) = above else {
                break;
            };
            node = above;
            added = new;
        }
        Ok(changed)
    }

    /// Whether an entry of `folder` puts `principal` into its set. Stops at
    /// the first that does.
    fn puts_in(conn: &Connection, folder: u64, principal: &str) -> rusqlite::Result<bool> {
        let mut stmt = conn.prepare_cached(&format!(
            "SELECT 1 FROM dir_entries d
             WHERE d.parent_ino = ?1
               AND ?2 IN ({} UNION SELECT v.principal FROM inode_visibility v WHERE v.ino = d.child_ino)
             LIMIT 1",
            crate::common::acl::readers_sql("d.child_ino")
        ))?;
        stmt.exists(params![folder as i64, principal])
    }

    /// Entries that put `principals` in left `parent`. Its set is recomputed
    /// only when none of those left puts one of them in: as a rule the next
    /// entry is the same owner's, and reading them all made each rename and
    /// each removal cost as much as its folder is large
    /// (performance-2026-12-26.md).
    pub(super) fn visibility_after_leaving(
        tx: &Transaction<'_>,
        parent: u64,
        principals: &BTreeSet<String>,
    ) -> rusqlite::Result<Vec<(u64, u64)>> {
        for principal in principals {
            if !Self::puts_in(tx, parent, principal)? {
                return Self::recompute_visibility(tx, [parent]);
            }
        }
        Ok(Vec::new())
    }

    /// `child` went from a name in `from` to one in `to`.
    pub(super) fn visibility_after_move(tx: &Transaction<'_>, child: u64, from: u64, to: u64) -> rusqlite::Result<Vec<(u64, u64)>> {
        if from == to {
            return Ok(Vec::new());
        }
        let mut changed = Self::visibility_after_leaving(tx, from, &Self::principals_of(tx, child)?)?;
        changed.extend(Self::visibility_after_naming(tx, to, child)?);
        Ok(changed)
    }

    /// `child`'s owner or ACL was changed; it put `before` into each folder
    /// it is named in.
    pub(super) fn visibility_after_change(
        tx: &Transaction<'_>,
        child: u64,
        before: &BTreeSet<String>,
    ) -> rusqlite::Result<Vec<(u64, u64)>> {
        let now = Self::principals_of(tx, child)?;
        if now == *before {
            return Ok(Vec::new());
        }
        let gone: BTreeSet<String> = before.difference(&now).cloned().collect();
        let mut changed = Vec::new();
        for parent in Self::parents_of(tx, child)? {
            changed.extend(Self::visibility_after_leaving(tx, parent, &gone)?);
            changed.extend(Self::visibility_after_naming(tx, parent, child)?);
        }
        Ok(changed)
    }

    /// Recompute the sets of `starts` and, where one changed, the folders
    /// above.
    pub(super) fn recompute_visibility(
        tx: &Transaction<'_>,
        starts: impl IntoIterator<Item = u64>,
    ) -> rusqlite::Result<Vec<(u64, u64)>> {
        let mut changed = Vec::new();
        let mut seen: HashSet<u64> = HashSet::new();
        let mut queue: VecDeque<u64> = starts.into_iter().collect();
        while let Some(node) = queue.pop_front() {
            if !seen.insert(node) {
                continue;
            }
            let new = Self::compute_visibility(tx, node)?;
            if new == Self::stored_visibility(tx, node)? {
                continue;
            }
            Self::write_visibility(tx, node, &new)?;
            let parents = Self::parents_of(tx, node)?;
            changed.push((node, parents.first().copied().unwrap_or(0)));
            queue.extend(parents);
        }
        Ok(changed)
    }

    /// Send `AclUpdated` for each folder whose set changed, once the change
    /// is committed.
    pub(super) fn announce_visibility(&self, changed: Vec<(u64, u64)>) {
        let Some(events) = self.visibility_events.get() else {
            return;
        };
        for (ino, parent_ino) in changed {
            events.announce(crate::common::event::FsEvent::AclUpdated { ino, parent_ino });
        }
    }

    /// Where folders whose visibility set changed are announced. Set once,
    /// by the FileOps that changes the tree.
    pub fn announce_visibility_to(&self, events: Arc<crate::common::event::EventBus>) {
        let _ = self.visibility_events.set(events);
    }

    /// The folders whose stored set is not what their entries give. Each
    /// change keeps the sets right in its own transaction; this is the check
    /// that they are, for the start (AR-16).
    pub fn verify_visibility(&self) -> Result<Vec<u64>, BoxError> {
        let conn = self.reader();
        let mut wrong = Vec::new();
        for folder in Self::folders_deepest_first(&conn)? {
            if Self::compute_visibility(&conn, folder)? != Self::stored_visibility(&conn, folder)? {
                wrong.push(folder);
            }
        }
        Ok(wrong)
    }

    /// Recompute every folder's set, the deepest first so each folder reads
    /// the final sets of the ones below it. Returns how many changed.
    ///
    /// The folders go in transactions of [`VISIBILITY_REBUILD_BATCH`], the
    /// writer let go between them: one transaction over a large tree held
    /// the one write connection, and every write of the server with it, for
    /// as long as the whole walk took. A change made between two batches
    /// keeps its own folders right in its own transaction.
    pub fn rebuild_visibility(&self) -> Result<usize, BoxError> {
        self.rebuild_visibility_in(VISIBILITY_REBUILD_BATCH, &mut || {})
    }

    /// [`Self::rebuild_visibility`] with the batch size, and what runs
    /// between two batches (the writer is free then).
    pub(super) fn rebuild_visibility_in(&self, batch: usize, between: &mut dyn FnMut()) -> Result<usize, BoxError> {
        let folders = Self::folders_deepest_first(&self.reader())?;
        let mut rewritten = 0;
        for (n, chunk) in folders.chunks(batch.max(1)).enumerate() {
            if n > 0 {
                between();
            }
            let mut conn = self.writer();
            let tx = crate::stores::db::begin_write(&mut conn)?;
            for &folder in chunk {
                let new = Self::compute_visibility(&tx, folder)?;
                if new != Self::stored_visibility(&tx, folder)? {
                    Self::write_visibility(&tx, folder, &new)?;
                    rewritten += 1;
                }
            }
            tx.commit()?;
        }
        Ok(rewritten)
    }

    fn folders_deepest_first(conn: &Connection) -> rusqlite::Result<Vec<u64>> {
        let mut stmt = conn.prepare(
            "SELECT p.ino FROM inode_paths p JOIN inodes i ON i.ino = p.ino
             WHERE i.kind = ?1
             GROUP BY p.ino
             ORDER BY MAX(CASE WHEN p.path = '/' THEN 0
                               ELSE LENGTH(p.path) - LENGTH(REPLACE(p.path, '/', '')) END) DESC, p.ino",
        )?;
        let rows = stmt.query_map(params![Self::kind_to_int(&FileKind::Directory)], |row| {
            row.get::<_, i64>(0).map(|ino| ino as u64)
        })?;
        rows.collect()
    }

    fn write_visibility(
        tx: &Transaction<'_>,
        ino: u64,
        principals: &BTreeSet<String>,
    ) -> rusqlite::Result<()> {
        tx.cached_execute(
            "DELETE FROM inode_visibility WHERE ino = ?1",
            params![ino as i64],
        )?;
        let mut insert = tx
            .prepare_cached("INSERT INTO inode_visibility (ino, principal) VALUES (?1, ?2)")?;
        for principal in principals {
            insert.execute(params![ino as i64, principal])?;
        }
        Ok(())
    }
    // --- Descendant visibility --------------------------------------------

    /// The longest chain of folder names below `ino` (each with its `/`)
    /// among the folders `visible` lets through, stopping once it is past
    /// `limit`: what a move, a rename or a copy of a folder tree puts below
    /// its new path (SE-54).
    pub fn folder_chain_below(&self, ino: u64, limit: usize, visible: &dyn Fn(&Inode) -> bool) -> Result<usize, BoxError> {
        let mut longest = 0usize;
        let mut work = vec![(ino, 0usize)];
        while let Some((folder, chain)) = work.pop() {
            for entry in self.readdir(folder)? {
                if entry.name == "." || entry.name == ".." || entry.ino == folder {
                    continue;
                }
                let Some(child) = self.get_inode(entry.ino)? else {
                    continue;
                };
                if child.kind != FileKind::Directory || !visible(&child) {
                    continue;
                }
                let chain = chain + 1 + entry.name.len();
                longest = longest.max(chain);
                if longest > limit {
                    return Ok(longest);
                }
                work.push((entry.ino, chain));
            }
        }
        Ok(longest)
    }

    /// Whether `uid` reads something below the folder `ino` (its visibility
    /// set holds a name of the caller's, `common::acl`).
    pub fn is_visible_via_descendants(&self, ino: u64, uid: u32) -> Result<bool, BoxError> {
        let conn = self.reader();
        let hit: Option<i64> = conn
            .cached_row(
                "SELECT 1 FROM inode_visibility
                 WHERE ino = ?1 AND principal IN (SELECT value FROM json_each(?2)) LIMIT 1",
                params![ino as i64, crate::common::acl::Subject::of(uid).names_json()],
                |row| row.get(0),
            )
            .optional()?;
        Ok(hit.is_some())
    }

    /// [`Self::is_visible_via_descendants`] of many folders at once: the ones
    /// among `inos` that `uid` reads something below. A listing asked it once
    /// per subfolder, a query each (explorer-huge-folders-2026-12-11.md).
    pub fn visible_via_descendants(&self, inos: &[u64], uid: u32) -> Result<HashSet<u64>, BoxError> {
        let names = crate::common::acl::Subject::of(uid).names_json();
        let mut out = HashSet::new();
        for chunk in inos.chunks(BULK_CHUNK) {
            let conn = self.reader();
            let sql = format!(
                "SELECT DISTINCT ino FROM inode_visibility
                 WHERE ino IN ({}) AND principal IN (SELECT value FROM json_each(?))",
                placeholders(chunk.len())
            );
            let mut params: Vec<Box<dyn rusqlite::ToSql>> = chunk
                .iter()
                .map(|ino| Box::new(*ino as i64) as Box<dyn rusqlite::ToSql>)
                .collect();
            params.push(Box::new(names.clone()));
            let mut stmt = conn.prepare_cached(&sql)?;
            let rows = stmt.query_map(params_from_iter(params.iter().map(|p| p.as_ref())), |row| row.get::<_, i64>(0))?;
            for row in rows {
                out.insert(row? as u64);
            }
        }
        Ok(out)
    }
}
