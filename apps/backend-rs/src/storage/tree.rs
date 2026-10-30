//! The tree: every inode, its names, paths, ACL, visibility and attributes,
//! in the one metadata database (architecture-review-2026-10-16.md 段 S8).
//! What the server keeps beside the tree in the same database (the audit
//! log, `system_kv`, shares, pages, the index state) is
//! `stores::system_store::SystemStore`'s.
//! It is a concrete type: the trait of 74 methods it implemented, two layers
//! of forwarding (a backend and a router) and their silent defaults are gone
//! (AR-4).
//!
//! Schema (see `schema/metadata.sql`): the hierarchy lives only in
//! `dir_entries`; `inodes` holds attributes; `inode_paths` materialises every
//! absolute path; `acls` / `xattrs` are normalised rows written as diffs; and
//! `inode_visibility` is the per-directory set of principals that can see
//! something below it (ghost traversal), recomputed on change rather than
//! carried around on the `Inode` struct.
//!
//! Reads go through a dedicated read-only connection so WAL readers never wait
//! behind the writer's mutex.

use crate::common::inode::{Acl, FileKind, Inode, Permission};
use crate::common::metadata::{
    DirEntry, RemoveDirOutcome, RenameOutcome, ReplacedName, UnlinkOutcome, ROOT_INODE,
};
use crate::stores::db::Database;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Transaction};
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// Rows per `IN (...)` chunk when loading inodes in bulk.
const BULK_CHUNK: usize = 500;



/// `/a/b` + `c` -> `/a/b/c`; `/` + `c` -> `/c`.
fn join_path(parent: &str, name: &str) -> String {
    if parent == "/" || parent.is_empty() {
        format!("/{name}")
    } else {
        format!("{parent}/{name}")
    }
}

fn placeholders(n: usize) -> String {
    let mut s = String::with_capacity(n * 2);
    for i in 0..n {
        if i > 0 {
            s.push(',');
        }
        s.push('?');
    }
    s
}

/// What the pipeline extracted from a file's bytes (ffprobe and exiftool
/// output, a ZIP's listing), and the content version it describes. `json`
/// is `None` when the extraction found nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RichMetadataRow {
    pub source_version: u64,
    pub json: Option<String>,
}

impl RichMetadataRow {
    /// Whether it describes the bytes `inode` has now.
    pub fn describes(&self, inode: &crate::common::inode::Inode) -> bool {
        self.source_version == inode.content_version
    }
}

/// The folders one transaction of `rebuild_visibility` rewrites.
const VISIBILITY_REBUILD_BATCH: usize = 200;

pub struct TreeStore {
    /// Writes go through the process-wide writer connection owned by
    /// [`Database`] (shared with every other store on the same file).
    db: Arc<Database>,
    /// Where the folders whose visibility set changed are announced, as
    /// `AclUpdated` (the pages listing them look again).
    visibility_events: std::sync::OnceLock<Arc<crate::common::event::EventBus>>,
}







impl TreeStore {
    /// A read-only connection from the shared pool ([`Database::reader`]).
    /// Never waits on the writer.
    fn reader(&self) -> parking_lot::MutexGuard<'_, Connection> {
        self.db.reader()
    }

    /// Lock the shared write connection. Never call another store while
    /// holding it (they share the mutex).
    #[track_caller]
    fn writer(&self) -> crate::stores::db::WriterGuard<'_> {
        self.db.writer()
    }


    /// Schema and PRAGMAs are owned by [`Database`]; this only opens the
    /// store's read connection and seeds the root inode.
    pub fn new(db: Arc<Database>) -> Result<Self, BoxError> {
        let store = Self {
            db,
            visibility_events: std::sync::OnceLock::new(),
        };

        if store.get_inode(ROOT_INODE)?.is_none() {
            let now = SystemTime::now();
            let mut root = Inode {
                id: ROOT_INODE,
                parent_id: 0,
                name: ".".to_string(),
                kind: FileKind::Directory,
                owner_uid: 0,
                owner_gid: 0,
                mode: 0o755,
                acl: Acl::default(),
                file_uuid: uuid::Uuid::new_v4().to_string(),
                size: 0,
                content_version: 0,
                mount_id: crate::common::inode::NATIVE_MOUNT,
                atime: now,
                mtime: now,
                ctime: now,
                crtime: now,
                nlink: 1,
                xattrs: HashMap::new(),
                symlink_target: None,
            };
            // Guests may read and traverse the root by default.
            root.acl.entries.insert(
                "*".to_string(),
                vec![Permission::Read, Permission::Execute],
            );
            store.save_inode(Arc::new(root))?;
            store.writer().execute(
                "INSERT OR IGNORE INTO inode_paths (path, ino) VALUES ('/', ?1)",
                params![ROOT_INODE as i64],
            )?;
            store.set_next_inode(2)?;
        }

        Ok(store)
    }

    pub fn set_next_inode(&self, next: u64) -> Result<(), BoxError> {
        let conn = self.writer();
        conn.execute(
            "INSERT INTO inode_sequence (id, next) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET next = excluded.next",
            params![next as i64],
        )?;
        Ok(())
    }

    // --- Encoding helpers ---------------------------------------------------

    fn kind_to_int(kind: &FileKind) -> i32 {
        match kind {
            FileKind::File => 0,
            FileKind::Directory => 1,
            FileKind::Symlink => 2,
            FileKind::NamedPipe => 3,
            FileKind::Socket => 4,
        }
    }

    fn int_to_kind(i: i32) -> FileKind {
        match i {
            1 => FileKind::Directory,
            2 => FileKind::Symlink,
            3 => FileKind::NamedPipe,
            4 => FileKind::Socket,
            _ => FileKind::File,
        }
    }

    fn time_to_int(t: SystemTime) -> i64 {
        t.duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos() as i64
    }

    fn int_to_time(i: i64) -> SystemTime {
        UNIX_EPOCH + std::time::Duration::from_nanos(i.max(0) as u64)
    }

    // --- Bulk loading -----------------------------------------------------

    /// Load inodes by id in one pass per table (inodes, acls, xattrs), with
    /// `parent_id` / `name` / `nlink` derived from `dir_entries`. Result order
    /// follows `inos`; missing ids are skipped.
    fn load_inodes(conn: &Connection, inos: &[i64]) -> rusqlite::Result<Vec<Inode>> {
        let mut by_id: HashMap<i64, Inode> = HashMap::with_capacity(inos.len());
        for chunk in inos.chunks(BULK_CHUNK) {
            let marks = placeholders(chunk.len());
            let sql = format!(
                "SELECT i.ino, i.kind, i.mode, i.uid, i.gid, i.size,
                        i.atime_ns, i.mtime_ns, i.ctime_ns, i.crtime_ns,
                        i.uuid,
                        i.acl_inherit, i.acl_inherit_owner, i.symlink_target,
                        i.content_version, i.mount_id,
                        (SELECT d.parent_ino FROM dir_entries d WHERE d.child_ino = i.ino
                           ORDER BY d.parent_ino, d.name LIMIT 1),
                        (SELECT d.name FROM dir_entries d WHERE d.child_ino = i.ino
                           ORDER BY d.parent_ino, d.name LIMIT 1),
                        (SELECT COUNT(*) FROM dir_entries d WHERE d.child_ino = i.ino)
                 FROM inodes i WHERE i.ino IN ({marks})"
            );
            let mut stmt = conn.prepare_cached(&sql)?;
            let rows = stmt.query_map(params_from_iter(chunk.iter()), |row| {
                let id: i64 = row.get(0)?;
                let kind = Self::int_to_kind(row.get(1)?);
                let parent_id: Option<i64> = row.get(16)?;
                let name: Option<String> = row.get(17)?;
                let link_count: i64 = row.get(18)?;
                let acl = Acl {
                    inherit: row.get::<_, i64>(11)? != 0,
                    inherit_owner: row.get::<_, i64>(12)? != 0,
                    ..Acl::default()
                };
                let nlink = if kind == FileKind::Directory {
                    1
                } else {
                    link_count.max(1) as u32
                };
                Ok(Inode {
                    id: id as u64,
                    parent_id: parent_id.unwrap_or(0) as u64,
                    name: name.unwrap_or_else(|| {
                        if id as u64 == ROOT_INODE {
                            ".".to_string()
                        } else {
                            String::new()
                        }
                    }),
                    kind,
                    owner_uid: row.get::<_, i64>(3)? as u32,
                    owner_gid: row.get::<_, i64>(4)? as u32,
                    mode: row.get::<_, i64>(2)? as u32,
                    acl,
                    file_uuid: row.get(10)?,
                    size: row.get::<_, i64>(5)?.max(0) as u64,
                    content_version: row.get::<_, i64>(14)?.max(0) as u64,
                    mount_id: row.get::<_, i64>(15)? as u64,
                    atime: Self::int_to_time(row.get(6)?),
                    mtime: Self::int_to_time(row.get(7)?),
                    ctime: Self::int_to_time(row.get(8)?),
                    crtime: Self::int_to_time(row.get(9)?),
                    nlink,
                    xattrs: HashMap::new(),
                    symlink_target: row.get(13)?,
                })
            })?;
            for row in rows {
                let inode = row?;
                by_id.insert(inode.id as i64, inode);
            }

            let sql = format!(
                "SELECT ino, principal, permission FROM acls WHERE ino IN ({marks})"
            );
            let mut stmt = conn.prepare_cached(&sql)?;
            let rows = stmt.query_map(params_from_iter(chunk.iter()), |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?;
            for row in rows {
                let (ino, principal, permission) = row?;
                if let (Some(inode), Some(permission)) =
                    (by_id.get_mut(&ino), Permission::parse(&permission))
                {
                    inode.acl.entries.entry(principal).or_default().push(permission);
                }
            }

            let sql = format!("SELECT ino, name, value FROM xattrs WHERE ino IN ({marks})");
            let mut stmt = conn.prepare_cached(&sql)?;
            let rows = stmt.query_map(params_from_iter(chunk.iter()), |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<Vec<u8>>>(2)?,
                ))
            })?;
            for row in rows {
                let (ino, name, value) = row?;
                if let Some(inode) = by_id.get_mut(&ino) {
                    inode.xattrs.insert(name, value.unwrap_or_default());
                }
            }
        }

        let mut out = Vec::with_capacity(by_id.len());
        for ino in inos {
            if let Some(inode) = by_id.remove(ino) {
                out.push(inode);
            }
        }
        Ok(out)
    }

    fn load_inode(conn: &Connection, ino: u64) -> rusqlite::Result<Option<Inode>> {
        Ok(Self::load_inodes(conn, &[ino as i64])?.into_iter().next())
    }

    // --- Tree helpers -----------------------------------------------------

    fn entry_child(conn: &Connection, parent: u64, name: &str) -> rusqlite::Result<Option<u64>> {
        conn.query_row(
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
    fn parents_of(conn: &Connection, ino: u64) -> rusqlite::Result<Vec<u64>> {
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
        tx.execute(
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
        tx.execute(
            "DELETE FROM inode_paths
             WHERE path = ?1 OR (path >= ?1 || '/' AND path < ?1 || '0')",
            params![path],
        )?;
        Ok(())
    }

    fn touch(tx: &Transaction<'_>, ino: u64, now_ns: i64) -> rusqlite::Result<()> {
        tx.execute(
            "UPDATE inodes SET mtime_ns = ?2, ctime_ns = ?2 WHERE ino = ?1",
            params![ino as i64, now_ns],
        )?;
        Ok(())
    }

    /// `unlink_child`'s writes, inside the caller's transaction: the entry,
    /// the paths below it and the parent's times.
    fn unlink_entry_in(tx: &Transaction<'_>, parent: u64, name: &str) -> rusqlite::Result<()> {
        tx.execute(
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
    fn names_of(conn: &Connection, ino: u64) -> rusqlite::Result<i64> {
        conn.query_row(
            "SELECT COUNT(*) FROM dir_entries WHERE child_ino = ?1",
            params![ino as i64],
            |row| row.get(0),
        )
    }

    /// How many entries the directory `ino` holds.
    fn entries_of(conn: &Connection, ino: u64) -> rusqlite::Result<i64> {
        conn.query_row(
            "SELECT COUNT(*) FROM dir_entries WHERE parent_ino = ?1",
            params![ino as i64],
            |row| row.get(0),
        )
    }

    fn kind_of(conn: &Connection, ino: u64) -> rusqlite::Result<Option<FileKind>> {
        Ok(conn
            .query_row(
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
    fn delete_inode_row(tx: &Transaction<'_>, ino: u64) -> rusqlite::Result<()> {
        tx.execute("DELETE FROM inodes WHERE ino = ?1", params![ino as i64])?;
        Ok(())
    }

    /// `rename_entry`'s writes, inside the caller's transaction: `child` is
    /// what `old_parent/old_name` points at, and `new_parent/new_name` is free.
    fn rename_in(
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
                let deepest: Option<i64> = tx.query_row(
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

        tx.execute(
            "UPDATE dir_entries SET parent_ino = ?3, name = ?4
             WHERE parent_ino = ?1 AND name = ?2",
            params![old_parent as i64, old_name, new_parent as i64, new_name],
        )?;

        if old_paths.len() == 1 && new_paths.len() == 1 {
            // The common case: one prefix rewrite covers the whole subtree.
            tx.execute(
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
        tx.execute(
            "UPDATE inodes SET ctime_ns = ?2 WHERE ino = ?1",
            params![child as i64, now],
        )?;
        Ok(())
    }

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
    fn principals_of(conn: &Connection, child: u64) -> rusqlite::Result<BTreeSet<String>> {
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
    fn visibility_after_naming(tx: &Transaction<'_>, parent: u64, child: u64) -> rusqlite::Result<Vec<(u64, u64)>> {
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

    /// Something left `starts` or changed what it puts in (an owner, an ACL):
    /// recompute their sets and, where one changed, the folders above.
    fn visibility_after_change(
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
    fn announce_visibility(&self, changed: Vec<(u64, u64)>) {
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
    fn rebuild_visibility_in(&self, batch: usize, between: &mut dyn FnMut()) -> Result<usize, BoxError> {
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
        tx.execute(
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
    /// `save_inode`'s writes, inside the caller's transaction.
    fn save_inode_in(tx: &rusqlite::Transaction<'_>, inode: &Inode) -> Result<(), BoxError> {
        // The uuid, the content version and the mount go in with the first
        // write and stay: an existing row's uuid and mount are not rewritten,
        // and its version moves only on `InodeUpdate::new_content`.
        if inode.file_uuid.is_empty() {
            return Err(format!("inode {} has no uuid", inode.id).into());
        }
        tx.execute(
            "INSERT INTO inodes
                (ino, uuid, kind, mode, uid, gid, size, atime_ns, mtime_ns, ctime_ns, crtime_ns,
                 acl_inherit, acl_inherit_owner, symlink_target, content_version, mount_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
             ON CONFLICT(ino) DO UPDATE SET
                kind = excluded.kind,
                mode = excluded.mode,
                uid = excluded.uid,
                gid = excluded.gid,
                size = excluded.size,
                atime_ns = excluded.atime_ns,
                mtime_ns = excluded.mtime_ns,
                ctime_ns = excluded.ctime_ns,
                crtime_ns = excluded.crtime_ns,
                acl_inherit = excluded.acl_inherit,
                acl_inherit_owner = excluded.acl_inherit_owner,
                symlink_target = excluded.symlink_target",
            params![
                inode.id as i64,
                inode.file_uuid,
                Self::kind_to_int(&inode.kind),
                inode.mode as i64,
                inode.owner_uid as i64,
                inode.owner_gid as i64,
                inode.size as i64,
                Self::time_to_int(inode.atime),
                Self::time_to_int(inode.mtime),
                Self::time_to_int(inode.ctime),
                Self::time_to_int(inode.crtime),
                inode.acl.inherit as i64,
                inode.acl.inherit_owner as i64,
                inode.symlink_target,
                inode.content_version as i64,
                inode.mount_id as i64,
            ],
        )?;

        // ACL rows as a diff: a directory is re-saved on every mtime touch,
        // so rewriting its grants each time would be O(grants) writes per touch.
        {
            let mut existing: HashSet<(String, String)> = HashSet::new();
            {
                let mut stmt = tx
                    .prepare_cached("SELECT principal, permission FROM acls WHERE ino = ?1")?;
                let rows = stmt.query_map(params![inode.id as i64], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                for row in rows {
                    existing.insert(row?);
                }
            }
            let mut desired: HashSet<(String, String)> = HashSet::new();
            for (principal, perms) in &inode.acl.entries {
                for permission in perms {
                    desired.insert((principal.clone(), permission.as_str().to_string()));
                }
            }
            if existing != desired {
                let mut delete = tx.prepare_cached(
                    "DELETE FROM acls WHERE ino = ?1 AND principal = ?2 AND permission = ?3",
                )?;
                for (principal, permission) in existing.difference(&desired) {
                    delete.execute(params![inode.id as i64, principal, permission])?;
                }
                let mut insert = tx.prepare_cached(
                    "INSERT OR IGNORE INTO acls (ino, principal, permission) VALUES (?1, ?2, ?3)",
                )?;
                for (principal, permission) in desired.difference(&existing) {
                    insert.execute(params![inode.id as i64, principal, permission])?;
                }
            }
        }

        // xattrs as a diff, for the same reason.
        {
            let mut existing: HashMap<String, Vec<u8>> = HashMap::new();
            {
                let mut stmt =
                    tx.prepare_cached("SELECT name, value FROM xattrs WHERE ino = ?1")?;
                let rows = stmt.query_map(params![inode.id as i64], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<Vec<u8>>>(1)?.unwrap_or_default(),
                    ))
                })?;
                for row in rows {
                    let (name, value) = row?;
                    existing.insert(name, value);
                }
            }
            if existing != inode.xattrs {
                let mut delete =
                    tx.prepare_cached("DELETE FROM xattrs WHERE ino = ?1 AND name = ?2")?;
                for name in existing.keys() {
                    if !inode.xattrs.contains_key(name) {
                        delete.execute(params![inode.id as i64, name])?;
                    }
                }
                let mut upsert = tx.prepare_cached(
                    "INSERT INTO xattrs (ino, name, value) VALUES (?1, ?2, ?3)
                     ON CONFLICT(ino, name) DO UPDATE SET value = excluded.value",
                )?;
                for (name, value) in &inode.xattrs {
                    if existing.get(name) != Some(value) {
                        upsert.execute(params![inode.id as i64, name, value])?;
                    }
                }
            }
        }

        Ok(())
    }

    /// `update_inode`'s writes, inside the caller's transaction.
    fn update_inode_in(
        tx: &rusqlite::Transaction<'_>,
        ino: u64,
        update: &crate::common::metadata::InodeUpdate,
    ) -> Result<bool, BoxError> {
        use rusqlite::types::Value;
        let exists = tx
            .query_row("SELECT 1 FROM inodes WHERE ino = ?1", params![ino as i64], |_| Ok(()))
            .optional()?
            .is_some();
        if !exists {
            return Ok(false);
        }

        let mut columns: Vec<&str> = Vec::new();
        let mut values: Vec<Value> = Vec::new();
        let integer = Value::Integer;
        let mut set = |column: &'static str, value: Option<Value>| {
            if let Some(value) = value {
                columns.push(column);
                values.push(value);
            }
        };
        set("size", update.size.map(|size| integer(size as i64)));
        set("mode", update.mode.map(|mode| integer(mode as i64)));
        set("uid", update.owner_uid.map(|uid| integer(uid as i64)));
        set("gid", update.owner_gid.map(|gid| integer(gid as i64)));
        set("atime_ns", update.atime.map(|t| integer(Self::time_to_int(t))));
        set("mtime_ns", update.mtime.map(|t| integer(Self::time_to_int(t))));
        set("ctime_ns", update.ctime.map(|t| integer(Self::time_to_int(t))));
        set("crtime_ns", update.crtime.map(|t| integer(Self::time_to_int(t))));
        if let Some(acl) = &update.acl {
            set("acl_inherit", Some(integer(acl.inherit as i64)));
            set("acl_inherit_owner", Some(integer(acl.inherit_owner as i64)));
        }
        if !columns.is_empty() || update.new_content {
            let mut assignments: Vec<String> = columns.iter().map(|column| format!("{column} = ?")).collect();
            if update.new_content {
                assignments.push("content_version = content_version + 1".to_string());
            }
            values.push(integer(ino as i64));
            tx.execute(
                &format!("UPDATE inodes SET {} WHERE ino = ?", assignments.join(", ")),
                params_from_iter(values),
            )?;
        }
        if let Some(acl) = &update.acl {
            tx.execute("DELETE FROM acls WHERE ino = ?1", params![ino as i64])?;
            let mut insert = tx.prepare_cached(
                "INSERT OR IGNORE INTO acls (ino, principal, permission) VALUES (?1, ?2, ?3)",
            )?;
            for (principal, permissions) in &acl.entries {
                for permission in permissions {
                    insert.execute(params![ino as i64, principal, permission.as_str()])?;
                }
            }
        }
        if !update.set_xattrs.is_empty() {
            let mut upsert = tx.prepare_cached(
                "INSERT INTO xattrs (ino, name, value) VALUES (?1, ?2, ?3)
                 ON CONFLICT(ino, name) DO UPDATE SET value = excluded.value",
            )?;
            for (name, value) in &update.set_xattrs {
                upsert.execute(params![ino as i64, name, value])?;
            }
        }
        if !update.remove_xattrs.is_empty() {
            let mut delete = tx.prepare_cached("DELETE FROM xattrs WHERE ino = ?1 AND name = ?2")?;
            for name in &update.remove_xattrs {
                delete.execute(params![ino as i64, name])?;
            }
        }
        Ok(true)
    }

    /// `link_child`'s writes, inside the caller's transaction (the name was
    /// checked free by the caller).
    fn link_child_in(
        tx: &rusqlite::Transaction<'_>,
        parent: u64,
        name: &str,
        child: u64,
    ) -> Result<(), BoxError> {
        tx.execute(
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

/// What a mount's content comes from (`mounts.kind`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MountKind {
    /// The native store's pools.
    Native,
    /// A folder of the host.
    LocalDir,
    /// A Google Drive.
    Drive,
}

impl MountKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            MountKind::Native => "native",
            MountKind::LocalDir => "local_dir",
            MountKind::Drive => "drive",
        }
    }

    fn parse(text: &str) -> Option<Self> {
        match text {
            "native" => Some(MountKind::Native),
            "local_dir" => Some(MountKind::LocalDir),
            "drive" => Some(MountKind::Drive),
            _ => None,
        }
    }
}

/// One row of `mounts`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MountRow {
    pub id: u64,
    /// The settings' name for it: its place in the tree.
    pub config_id: String,
    pub kind: MountKind,
    pub root_ino: u64,
    pub attached: bool,
}

impl TreeStore {
    pub fn list_mounts(&self) -> Result<Vec<MountRow>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached("SELECT id, config_id, kind, root_ino, attached FROM mounts ORDER BY id")?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })?;
        let mut mounts = Vec::new();
        for row in rows {
            let (id, config_id, kind, root_ino, attached) = row?;
            let kind = MountKind::parse(&kind).ok_or_else(|| format!("mount {id} has an unknown kind {kind}"))?;
            mounts.push(MountRow { id: id as u64, config_id, kind, root_ino: root_ino as u64, attached: attached != 0 });
        }
        Ok(mounts)
    }

    /// Make the mount `config_id` of `kind`, with `root` (a folder) as its
    /// root named `parent/name`: the row, the root and its name in one
    /// transaction. The root is the first inode of the new mount.
    pub fn create_mount(
        &self,
        config_id: &str,
        kind: MountKind,
        root: &Inode,
        parent: u64,
        name: &str,
    ) -> Result<MountRow, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)?.is_some() {
            return Err(crate::common::fs_error::FsError::already_exists(name).into());
        }
        tx.execute(
            "INSERT INTO mounts (config_id, kind, root_ino) VALUES (?1, ?2, ?3)",
            params![config_id, kind.as_str(), root.id as i64],
        )?;
        let id = tx.last_insert_rowid() as u64;
        let mut root = root.clone();
        root.mount_id = id;
        Self::save_inode_in(&tx, &root)?;
        Self::link_child_in(&tx, parent, name, root.id)?;
        let changed = Self::visibility_after_naming(&tx, parent, root.id)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(MountRow { id, config_id: config_id.to_string(), kind, root_ino: root.id, attached: true })
    }

    /// Name mount `id`'s root `parent/name` (attach), or take its name away
    /// (detach): the inodes under it stay, with their shares, pages and
    /// photos, until the mount is attached again.
    pub fn place_mount(&self, id: u64, at: Option<(u64, &str)>) -> Result<(), BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let root: i64 = tx.query_row("SELECT root_ino FROM mounts WHERE id = ?1", params![id as i64], |row| row.get(0))?;
        let root = root as u64;
        let named: Vec<(u64, String)> = {
            let mut stmt = tx.prepare_cached("SELECT parent_ino, name FROM dir_entries WHERE child_ino = ?1")?;
            let rows = stmt.query_map(params![root as i64], |row| Ok((row.get::<_, i64>(0)? as u64, row.get::<_, String>(1)?)))?;
            rows.collect::<Result<_, _>>()?
        };
        let mut changed = Vec::new();
        for (parent, name) in &named {
            if at.is_some_and(|(to, to_name)| to == *parent && to_name == name) {
                continue;
            }
            Self::unlink_entry_in(&tx, *parent, name)?;
            changed.extend(Self::visibility_after_change(&tx, [*parent])?);
        }
        if let Some((parent, name)) = at {
            if !named.iter().any(|(from, from_name)| *from == parent && from_name == name) {
                if Self::entry_child(&tx, parent, name)?.is_some() {
                    return Err(crate::common::fs_error::FsError::already_exists(name).into());
                }
                Self::link_child_in(&tx, parent, name, root)?;
                changed.extend(Self::visibility_after_naming(&tx, parent, root)?);
            }
        }
        tx.execute(
            "UPDATE mounts SET attached = ?2 WHERE id = ?1",
            params![id as i64, at.is_some() as i64],
        )?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(())
    }
}

impl TreeStore {
    /// The inodes of mount `id`, named or not.
    pub fn inodes_of_mount(&self, id: u64) -> Result<Vec<u64>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached("SELECT ino FROM inodes WHERE mount_id = ?1 ORDER BY ino")?;
        let rows = stmt.query_map(params![id as i64], |row| row.get::<_, i64>(0))?;
        Ok(rows.map(|row| row.map(|ino| ino as u64)).collect::<Result<_, _>>()?)
    }

    /// How many inodes mount `id` holds.
    pub fn count_mount_inodes(&self, id: u64) -> Result<u64, BoxError> {
        let conn = self.reader();
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM inodes WHERE mount_id = ?1", params![id as i64], |row| row.get(0))?;
        Ok(count as u64)
    }

    /// Take away the row of mount `id`: one the settings no longer name
    /// (detached) and that holds no inode any more. The native store's row
    /// stays.
    pub fn remove_mount_row(&self, id: u64) -> Result<(), BoxError> {
        use crate::common::fs_error::FsError;
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let attached: Option<i64> =
            tx.query_row("SELECT attached FROM mounts WHERE id = ?1", params![id as i64], |row| row.get(0)).optional()?;
        match attached {
            None => return Err(FsError::NotFound.into()),
            Some(_) if id == crate::common::inode::NATIVE_MOUNT => {
                return Err(FsError::Denied("The native store is not a mount to remove".to_string()).into())
            }
            Some(attached) if attached != 0 => return Err(FsError::Busy.into()),
            Some(_) => {}
        }
        let left: i64 = tx.query_row("SELECT COUNT(*) FROM inodes WHERE mount_id = ?1", params![id as i64], |row| row.get(0))?;
        if left > 0 {
            return Err(FsError::NotEmpty.into());
        }
        tx.execute("DELETE FROM mounts WHERE id = ?1", params![id as i64])?;
        tx.commit()?;
        Ok(())
    }
}

impl TreeStore {
    /// Where mount `id`'s source's change feed stood when last followed.
    pub fn mount_cursor(&self, id: u64) -> Result<Option<String>, BoxError> {
        let conn = self.reader();
        Ok(conn
            .query_row("SELECT sync_cursor FROM mounts WHERE id = ?1", params![id as i64], |row| row.get::<_, Option<String>>(0))
            .optional()?
            .flatten())
    }

    /// Record where mount `id`'s change feed stands (`None`: start again).
    pub fn set_mount_cursor(&self, id: u64, cursor: Option<&str>) -> Result<(), BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        tx.execute("UPDATE mounts SET sync_cursor = ?2 WHERE id = ?1", params![id as i64, cursor])?;
        tx.commit()?;
        Ok(())
    }
}

/// What a mount's source last said about one of its inodes
/// (`external_entries`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExternalEntry {
    pub ino: u64,
    pub mount_id: u64,
    pub key: String,
    pub version: String,
}

impl TreeStore {
    fn record_external_in(tx: &Transaction<'_>, ino: u64, mount: i64, key: &str, version: &str) -> rusqlite::Result<()> {
        tx.execute(
            "INSERT INTO external_entries (ino, mount_id, source_key, source_version, checked_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(ino) DO UPDATE SET
                 source_key = excluded.source_key,
                 source_version = excluded.source_version,
                 checked_at = excluded.checked_at",
            params![ino as i64, mount, key, version, crate::common::util::unix_now_secs_i64()],
        )?;
        Ok(())
    }

    /// Record what the source of `ino`'s mount says about it now.
    pub fn record_external(&self, ino: u64, key: &str, version: &str) -> Result<(), BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let mount: i64 = tx.query_row("SELECT mount_id FROM inodes WHERE ino = ?1", params![ino as i64], |row| row.get(0))?;
        Self::record_external_in(&tx, ino, mount, key, version)?;
        tx.commit()?;
        Ok(())
    }

    pub fn external_entry(&self, ino: u64) -> Result<Option<ExternalEntry>, BoxError> {
        let conn = self.reader();
        Ok(conn
            .query_row(
                "SELECT ino, mount_id, source_key, source_version FROM external_entries WHERE ino = ?1",
                params![ino as i64],
                |row| {
                    Ok(ExternalEntry {
                        ino: row.get::<_, i64>(0)? as u64,
                        mount_id: row.get::<_, i64>(1)? as u64,
                        key: row.get(2)?,
                        version: row.get(3)?,
                    })
                },
            )
            .optional()?)
    }

    /// The inode of mount `mount_id` its source knows by `key`.
    pub fn external_by_key(&self, mount_id: u64, key: &str) -> Result<Option<u64>, BoxError> {
        let conn = self.reader();
        Ok(conn
            .query_row(
                "SELECT ino FROM external_entries WHERE mount_id = ?1 AND source_key = ?2",
                params![mount_id as i64, key],
                |row| row.get::<_, i64>(0),
            )
            .optional()?
            .map(|ino| ino as u64))
    }
}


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
        if inos.is_empty() {
            return Ok(HashMap::new());
        }
        let conn = self.reader();
        let marks = vec!["?"; inos.len()].join(",");
        // What the viewer reads of the files (`common::acl`): no ghost
        // traversal, which is for folders.
        let mut visible = String::new();
        let mut visible_params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
        if let Some(uid) = viewer {
            crate::common::acl::push_reads(&mut visible, &mut visible_params, "i", crate::common::acl::Subject::of(uid));
        }
        let sql = format!(
            "WITH RECURSIVE sub(root, ino) AS (
                 SELECT d.parent_ino, d.child_ino FROM dir_entries d
                 WHERE d.parent_ino IN ({marks})
                 UNION ALL
                 SELECT s.root, d.child_ino
                 FROM dir_entries d JOIN sub s ON d.parent_ino = s.ino
             )
             SELECT s.root, COALESCE(SUM(i.size), 0)
             FROM sub s JOIN inodes i ON i.ino = s.ino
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
        let mut out = HashMap::with_capacity(inos.len());
        for row in rows {
            let (root, total) = row?;
            out.insert(root as u64, total.max(0) as u64);
        }
        Ok(out)
    }
}

impl TreeStore {
    pub fn get_inode(&self, ino: u64) -> Result<Option<Arc<Inode>>, BoxError> {
        let conn = self.reader();
        Ok(Self::load_inode(&conn, ino)?.map(Arc::new))
    }

    pub fn get_inode_by_uuid(&self, uuid: &str) -> Result<Option<Arc<Inode>>, BoxError> {
        let conn = self.reader();
        let ino: Option<i64> = conn
            .query_row(
                "SELECT ino FROM inodes WHERE uuid = ?1",
                params![uuid],
                |row| row.get(0),
            )
            .optional()?;
        match ino {
            Some(ino) => Ok(Self::load_inode(&conn, ino as u64)?.map(Arc::new)),
            None => Ok(None),
        }
    }

    pub fn get_inodes(&self, inos: &[u64]) -> Result<Vec<Arc<Inode>>, BoxError> {
        let ids: Vec<i64> = inos.iter().map(|i| *i as i64).collect();
        let conn = self.reader();
        Ok(Self::load_inodes(&conn, &ids)?
            .into_iter()
            .map(Arc::new)
            .collect())
    }

    pub fn save_inode(&self, inode: Arc<Inode>) -> Result<(), BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        Self::save_inode_in(&tx, &inode)?;
        // Its owner and ACL may be new: the folders it is named in look again.
        let changed = Self::visibility_after_change(&tx, Self::parents_of(&tx, inode.id)?)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(())
    }

    /// Only the given columns, in one transaction, against the row as it is
    /// then (PA-86).
    pub fn update_inode(&self, ino: u64, update: &crate::common::metadata::InodeUpdate) -> Result<bool, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let found = Self::update_inode_in(&tx, ino, update)?;
        let changed = if update.owner_uid.is_some() || update.acl.is_some() {
            Self::visibility_after_change(&tx, Self::parents_of(&tx, ino)?)?
        } else {
            Vec::new()
        };
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(found)
    }

    /// The native store's inodes no name reaches (a file that was open when
    /// its last name went, then a crash). An external mount's are not among
    /// them: its root has no name while the mount is detached, and the
    /// others wait to be found under another name
    /// ([`Self::list_waiting_external_inodes`]).
    pub fn list_nameless_inodes(&self) -> Result<Vec<u64>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT i.ino FROM inodes i
             WHERE i.ino != ?1
               AND i.mount_id = ?2
               AND NOT EXISTS (SELECT 1 FROM dir_entries d WHERE d.child_ino = i.ino)
             ORDER BY i.ino",
        )?;
        let inos = stmt
            .query_map(params![ROOT_INODE as i64, crate::common::inode::NATIVE_MOUNT as i64], |row| row.get::<_, i64>(0))?
            .map(|ino| ino.map(|ino| ino as u64))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(inos)
    }

    /// The inodes of external mounts that no name reaches and that are not
    /// a mount's root: their source took their name away, and they were
    /// waiting to be found under another one when the server stopped.
    pub fn list_waiting_external_inodes(&self) -> Result<Vec<u64>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT i.ino FROM inodes i
             WHERE i.mount_id != ?1
               AND NOT EXISTS (SELECT 1 FROM dir_entries d WHERE d.child_ino = i.ino)
               AND NOT EXISTS (SELECT 1 FROM mounts m WHERE m.root_ino = i.ino)
             ORDER BY i.ino",
        )?;
        let inos = stmt
            .query_map(params![crate::common::inode::NATIVE_MOUNT as i64], |row| row.get::<_, i64>(0))?
            .map(|ino| ino.map(|ino| ino as u64))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(inos)
    }

    /// Make `inode` and name it `parent/name`, in one transaction. It is in
    /// its folder's mount, whatever the caller set: the content of a folder's
    /// children comes from where the folder's does (a mount's root is made
    /// by `create_mount_root`).
    pub fn create_linked_inode(&self, inode: Arc<Inode>, parent: u64, name: &str) -> Result<(), BoxError> {
        self.create_linked(inode, parent, name, None)
    }

    /// [`Self::create_linked_inode`] for an entry of a mount's source, with
    /// what the source knows it by (`external_entries`).
    pub fn create_linked_external(
        &self,
        inode: Arc<Inode>,
        parent: u64,
        name: &str,
        key: &str,
        version: &str,
    ) -> Result<(), BoxError> {
        self.create_linked(inode, parent, name, Some((key, version)))
    }

    fn create_linked(&self, inode: Arc<Inode>, parent: u64, name: &str, external: Option<(&str, &str)>) -> Result<(), BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)?.is_some() {
            return Err(crate::common::fs_error::FsError::already_exists(name).into());
        }
        let mount: i64 = tx.query_row("SELECT mount_id FROM inodes WHERE ino = ?1", params![parent as i64], |row| row.get(0))?;
        let mut inode = (*inode).clone();
        inode.mount_id = mount as u64;
        Self::save_inode_in(&tx, &inode)?;
        if let Some((key, version)) = external {
            Self::record_external_in(&tx, inode.id, mount, key, version)?;
        }
        Self::link_child_in(&tx, parent, name, inode.id)?;
        let changed = Self::visibility_after_naming(&tx, parent, inode.id)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(())
    }

    /// Take the name `parent/name` away from `expected`, keeping the inode
    /// and everything below it (a host folder's entry that may have moved,
    /// see `FileOps::reconcile_folder`). False when the name is not
    /// `expected`'s.
    pub fn detach_name(&self, parent: u64, name: &str, expected: u64) -> Result<bool, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)? != Some(expected) {
            return Ok(false);
        }
        Self::unlink_entry_in(&tx, parent, name)?;
        let changed = Self::visibility_after_change(&tx, [parent])?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(true)
    }

    pub fn link_child(&self, parent: u64, name: &str, child: u64) -> Result<(), BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)?.is_some() {
            return Err(crate::common::fs_error::FsError::already_exists(name).into());
        }
        Self::link_child_in(&tx, parent, name, child)?;
        let changed = Self::visibility_after_naming(&tx, parent, child)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(())
    }

    pub fn link_existing_child(&self, parent: u64, name: &str, child: u64) -> Result<bool, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)?.is_some() {
            return Err(crate::common::fs_error::FsError::already_exists(name).into());
        }
        if Self::names_of(&tx, child)? == 0 {
            return Ok(false);
        }
        Self::link_child_in(&tx, parent, name, child)?;
        let changed = Self::visibility_after_naming(&tx, parent, child)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(true)
    }

    pub fn remove_inode(&self, ino: u64) -> Result<(), BoxError> {
        // dir_entries (both sides), inode_paths, acls, xattrs, the visibility
        // set and the media metadata cascade from this row.
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let parents = Self::parents_of(&tx, ino)?;
        tx.execute("DELETE FROM inodes WHERE ino = ?1", params![ino as i64])?;
        let changed = Self::visibility_after_change(&tx, parents)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(())
    }

    // --- Directory tree ---------------------------------------------------

    pub fn lookup(&self, parent: u64, name: &str) -> Result<Option<u64>, BoxError> {
        let conn = self.reader();
        Ok(Self::entry_child(&conn, parent, name)?)
    }

    pub fn readdir(&self, parent: u64) -> Result<Vec<DirEntry>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(
            "SELECT name, child_ino FROM dir_entries WHERE parent_ino = ?1 ORDER BY name",
        )?;
        let rows = stmt.query_map(params![parent as i64], |row| {
            Ok(DirEntry {
                name: row.get(0)?,
                ino: row.get::<_, i64>(1)? as u64,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }


    pub fn unlink_child(&self, parent: u64, name: &str) -> Result<Option<u64>, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let Some(child) = Self::entry_child(&tx, parent, name)? else {
            return Ok(None);
        };
        Self::unlink_entry_in(&tx, parent, name)?;
        let changed = Self::visibility_after_change(&tx, [parent])?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(Some(child))
    }

    pub fn unlink_child_if(
        &self,
        parent: u64,
        name: &str,
        expected: u64,
    ) -> Result<UnlinkOutcome, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)? != Some(expected) {
            return Ok(UnlinkOutcome::NameChanged);
        }
        if Self::kind_of(&tx, expected)? == Some(FileKind::Directory)
            && Self::entries_of(&tx, expected)? > 0
        {
            return Ok(UnlinkOutcome::NotEmpty);
        }
        Self::unlink_entry_in(&tx, parent, name)?;
        // Counted after the name went, in the same transaction: a name added
        // or removed by anything else is in the number or cannot be.
        let last_name = Self::names_of(&tx, expected)? == 0;
        let changed = Self::visibility_after_change(&tx, [parent])?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(UnlinkOutcome::Removed { last_name })
    }

    pub fn remove_empty_directory(
        &self,
        parent: u64,
        name: &str,
        expected: u64,
    ) -> Result<RemoveDirOutcome, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)? != Some(expected) {
            return Ok(RemoveDirOutcome::NameChanged);
        }
        if Self::kind_of(&tx, expected)? != Some(FileKind::Directory) {
            return Ok(RemoveDirOutcome::NotADirectory);
        }
        if Self::entries_of(&tx, expected)? > 0 {
            return Ok(RemoveDirOutcome::NotEmpty);
        }
        Self::unlink_entry_in(&tx, parent, name)?;
        Self::delete_inode_row(&tx, expected)?;
        let changed = Self::visibility_after_change(&tx, [parent])?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(RemoveDirOutcome::Removed)
    }

    pub fn rename_entry(
        &self,
        old_parent: u64,
        old_name: &str,
        new_parent: u64,
        new_name: &str,
    ) -> Result<(), BoxError> {
        if old_parent == new_parent && old_name == new_name {
            return Ok(());
        }
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let Some(child) = Self::entry_child(&tx, old_parent, old_name)? else {
            return Err(format!("'{old_name}' not found in directory {old_parent}").into());
        };
        if Self::entry_child(&tx, new_parent, new_name)?.is_some() {
            return Err(crate::common::fs_error::FsError::already_exists(new_name).into());
        }
        Self::rename_in(&tx, child, (old_parent, old_name), (new_parent, new_name))?;
        let changed = Self::visibility_after_change(&tx, [old_parent, new_parent])?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(())
    }

    pub fn rename_entry_if(
        &self,
        old_parent: u64,
        old_name: &str,
        expected: u64,
        new_parent: u64,
        new_name: &str,
        replaces: Option<u64>,
    ) -> Result<RenameOutcome, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, old_parent, old_name)? != Some(expected) {
            return Ok(RenameOutcome::NameChanged);
        }
        if old_parent == new_parent && old_name == new_name {
            return Ok(RenameOutcome::Renamed { replaced: None });
        }
        let mut replaced = None;
        if let Some(target) = Self::entry_child(&tx, new_parent, new_name)? {
            if replaces != Some(target) {
                return Ok(RenameOutcome::TargetTaken);
            }
            if target == expected {
                // Two names of one inode: nothing to do.
                return Ok(RenameOutcome::Renamed { replaced: None });
            }
            let is_directory = Self::kind_of(&tx, target)? == Some(FileKind::Directory);
            if is_directory && Self::entries_of(&tx, target)? > 0 {
                return Ok(RenameOutcome::TargetNotEmpty);
            }
            Self::unlink_entry_in(&tx, new_parent, new_name)?;
            let last_name = if is_directory {
                Self::delete_inode_row(&tx, target)?;
                true
            } else {
                Self::names_of(&tx, target)? == 0
            };
            replaced = Some(ReplacedName { ino: target, last_name });
        }
        match Self::rename_in(&tx, expected, (old_parent, old_name), (new_parent, new_name)) {
            Ok(()) => {}
            // The transaction goes with it: a name already put out of the
            // way comes back.
            Err(error) if error.downcast_ref::<crate::common::fs_error::FsError>() == Some(&crate::common::fs_error::FsError::PathTooLong) => {
                return Ok(RenameOutcome::PathTooLong);
            }
            Err(error) => return Err(error),
        }
        let changed = Self::visibility_after_change(&tx, [old_parent, new_parent])?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(RenameOutcome::Renamed { replaced })
    }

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
        conn.query_row(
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
            .query_row(
                "SELECT path FROM inode_paths WHERE ino = ?1 ORDER BY path LIMIT 1",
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
            conn.query_row(
                "SELECT path FROM inode_paths WHERE ino = ?1 AND path > '/' ORDER BY path LIMIT 1",
                params![ino as i64],
                |row| row.get(0),
            )
            .optional()?
        } else {
            conn.query_row(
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
            .query_row(
                "SELECT 1 FROM inode_visibility
                 WHERE ino = ?1 AND principal IN (SELECT value FROM json_each(?2)) LIMIT 1",
                params![ino as i64, crate::common::acl::Subject::of(uid).names_json()],
                |row| row.get(0),
            )
            .optional()?;
        Ok(hit.is_some())
    }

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

    // --- Inode numbers ----------------------------------------------------

    pub fn next_inode(&self) -> Result<u64, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let current: Option<i64> = tx
            .query_row("SELECT next FROM inode_sequence WHERE id = 1", [], |row| {
                row.get(0)
            })
            .optional()?;
        let mut next = current.map(|v| v as u64).unwrap_or(2);
        // MAX on the INTEGER PRIMARY KEY is a single B-tree descent; it guards
        // against callers that saved inodes with explicit numbers.
        let max_id: Option<i64> = tx
            .query_row("SELECT MAX(ino) FROM inodes", [], |row| row.get(0))
            .optional()?
            .flatten();
        if let Some(max_id) = max_id {
            if next <= max_id as u64 {
                next = max_id as u64 + 1;
            }
        }
        tx.execute(
            "INSERT INTO inode_sequence (id, next) VALUES (1, ?1)
             ON CONFLICT(id) DO UPDATE SET next = excluded.next",
            params![(next + 1) as i64],
        )?;
        tx.commit()?;
        Ok(next)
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






    // --- Bulk retrieval -----------------------------------------------------

    pub fn get_children_metadata(&self, parent_ino: u64) -> Result<Vec<Arc<Inode>>, BoxError> {
        let conn = self.reader();
        let entries: Vec<(String, i64)> = {
            let mut stmt = conn.prepare_cached(
                "SELECT name, child_ino FROM dir_entries WHERE parent_ino = ?1 ORDER BY name",
            )?;
            let rows = stmt.query_map(params![parent_ino as i64], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let ids: Vec<i64> = entries.iter().map(|(_, ino)| *ino).collect();
        let loaded: HashMap<i64, Inode> = Self::load_inodes(&conn, &ids)?
            .into_iter()
            .map(|inode| (inode.id as i64, inode))
            .collect();
        let mut out = Vec::with_capacity(entries.len());
        for (name, ino) in entries {
            // Two names of one inode in this folder (hard links) are two
            // entries: listing the first only left `rm -r` unable to empty
            // the folder.
            if let Some(inode) = loaded.get(&ino) {
                // Present each child under the name it has in *this* directory.
                let mut inode = inode.clone();
                inode.parent_id = parent_ino;
                inode.name = name;
                out.push(Arc::new(inode));
            }
        }
        Ok(out)
    }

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





#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> TreeStore {
        TreeStore::new(Arc::new(Database::open_temp().unwrap())).unwrap()
    }

    fn create_test_inode(id: u64) -> Inode {
        Inode {
            id,
            parent_id: 0,
            name: String::new(),
            kind: FileKind::File,
            owner_uid: 1000,
            owner_gid: 1000,
            mode: 0o644,
            acl: Acl::default(),
            file_uuid: uuid::Uuid::new_v4().to_string(),
            size: 0,
            content_version: 0,
            mount_id: crate::common::inode::NATIVE_MOUNT,
            atime: SystemTime::now(),
            mtime: SystemTime::now(),
            ctime: SystemTime::now(),
            crtime: SystemTime::now(),
            nlink: 1,
            xattrs: HashMap::new(),
            symlink_target: None,
        }
    }

    fn create_test_dir(id: u64) -> Inode {
        let mut d = create_test_inode(id);
        d.kind = FileKind::Directory;
        d.mode = 0o755;
        d
    }

    /// PA-86: two changes made from copies read before either lands both
    /// stay, and each touches only its own columns, ACL rows and xattrs.
    #[test]
    fn column_updates_do_not_undo_each_other() {
        use crate::common::metadata::InodeUpdate;
        let store = store();
        let mut file = create_test_inode(10);
        file.file_uuid = "blob-10".to_string();
        file.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
        file.xattrs.insert("user.keep".to_string(), b"k".to_vec());
        file.xattrs.insert("user.drop".to_string(), b"d".to_vec());
        store.create_linked_inode(Arc::new(file), ROOT_INODE, "a.txt").unwrap();

        // What save_inode of a copy read before the first write did: the
        // ACL revoked by the first writer came back with the second's size.
        store
            .update_inode(10, &InodeUpdate { acl: Some(Acl::default()), ..Default::default() })
            .unwrap();
        store.update_inode(10, &InodeUpdate { size: Some(42), ..Default::default() }).unwrap();
        store.update_inode(10, &InodeUpdate { mode: Some(0o600), owner_gid: Some(7), ..Default::default() }).unwrap();
        store
            .update_inode(
                10,
                &InodeUpdate {
                    set_xattrs: vec![("user.new".to_string(), b"n".to_vec())],
                    remove_xattrs: vec!["user.drop".to_string()],
                    ..Default::default()
                },
            )
            .unwrap();

        let now = store.get_inode(10).unwrap().unwrap();
        assert!(now.acl.entries.is_empty(), "the revoked ACL stays revoked");
        assert_eq!(now.size, 42);
        assert_eq!((now.mode, now.owner_uid, now.owner_gid), (0o600, 1000, 7));
        let mut names: Vec<&str> = now.xattrs.keys().map(String::as_str).collect();
        names.sort();
        assert_eq!(names, vec!["user.keep", "user.new"]);
        // The uuid is the inode's for good.
        assert_eq!(now.file_uuid, "blob-10");
        assert!(!store.update_inode(999, &InodeUpdate { size: Some(1), ..Default::default() }).unwrap());
    }


    /// The content version moves on a write of the content and on nothing
    /// else: not a touch, a chmod, or a whole row saved again from a copy.
    #[test]
    fn the_content_version_moves_with_the_content_only() {
        use crate::common::metadata::InodeUpdate;
        let store = store();
        let file = create_test_inode(10);
        store.create_linked_inode(Arc::new(file.clone()), ROOT_INODE, "a.txt").unwrap();
        let version = |store: &TreeStore| store.get_inode(10).unwrap().unwrap().content_version;
        assert_eq!(version(&store), 0);
        store.update_inode(10, &InodeUpdate::content_written(Some(3), SystemTime::now())).unwrap();
        assert_eq!(version(&store), 1);
        let dated = store.get_inode(10).unwrap().unwrap().mtime;
        store.update_inode(10, &InodeUpdate::content_rewritten(Some(3), SystemTime::now())).unwrap();
        assert_eq!(version(&store), 2);
        assert_eq!(store.get_inode(10).unwrap().unwrap().mtime, dated, "a rewrite keeps the date");
        let touch = InodeUpdate { mtime: Some(SystemTime::UNIX_EPOCH), mode: Some(0o600), ..Default::default() };
        store.update_inode(10, &touch).unwrap();
        assert_eq!(version(&store), 2, "a touch and a chmod");
        store.save_inode(Arc::new(file)).unwrap();
        assert_eq!(version(&store), 2, "a stale copy saved again");
    }

    /// PA-78: the inode and its name go in together. When the name is taken,
    /// the new inode is not left behind unreachable.
    #[test]
    fn a_new_inode_and_its_name_go_in_together() {
        let store = store();
        let mut first = create_test_inode(10);
        first.file_uuid = "blob-10".to_string();
        store.create_linked_inode(Arc::new(first), ROOT_INODE, "a.txt").unwrap();
        assert_eq!(store.lookup(ROOT_INODE, "a.txt").unwrap(), Some(10));
        assert_eq!(store.get_path(10).unwrap().as_deref(), Some("/a.txt"));

        let mut second = create_test_inode(11);
        second.file_uuid = "blob-11".to_string();
        let error = store.create_linked_inode(Arc::new(second), ROOT_INODE, "a.txt").unwrap_err();
        assert_eq!(crate::common::fs_error::FsError::errno_of(&*error), libc::EEXIST, "{error}");
        assert!(store.get_inode(11).unwrap().is_none(), "no unreachable inode");
        assert_eq!(store.lookup(ROOT_INODE, "a.txt").unwrap(), Some(10));
    }

    /// Save `inode` and link it as `parent/name`.
    fn add(store: &TreeStore, inode: Inode, parent: u64, name: &str) -> u64 {
        let id = inode.id;
        store.save_inode(Arc::new(inode)).unwrap();
        store.link_child(parent, name, id).unwrap();
        id
    }

    /// 段 S11 (AR-15): every SQL form of the ACL rule says what
    /// `common::acl` says, for every case of owner, mode and ACL and every
    /// kind of caller: what a listing and the photo catalog let a caller
    /// read and write of a file, and a folder's visibility set (seeing a
    /// folder through what is below it).
    #[test]
    fn the_sql_forms_of_the_acl_say_what_the_rust_says() {
        use crate::common::acl::{self, push_reads, push_writes};
        let store = store();
        let count = |sql: &str, params: Vec<Box<dyn rusqlite::ToSql>>| -> bool {
            let conn = store.reader();
            conn.query_row(sql, params_from_iter(params.iter().map(|p| p.as_ref())), |row| row.get::<_, i64>(0)).unwrap() > 0
        };
        for (n, case) in acl::tests::cases().into_iter().enumerate() {
            // Each case alone in a folder only root reads.
            let folder_id = 1_000 + 2 * n as u64;
            let mut folder = create_test_dir(folder_id);
            folder.owner_uid = 0;
            folder.mode = 0o700;
            add(&store, folder, ROOT_INODE, &format!("case-{n}"));
            let mut item = case.clone();
            item.id = folder_id + 1;
            item.file_uuid = uuid::Uuid::new_v4().to_string();
            add(&store, item, folder_id, "item");
            let item = store.get_inode(folder_id + 1).unwrap().unwrap();
            for subject in acl::tests::subjects() {
                let what = format!("{:?} mode {:o} acl {:?}, {subject:?}", item.kind, item.mode, item.acl.entries);
                let mut sql = "SELECT COUNT(*) FROM inodes i WHERE i.ino = ?".to_string();
                let mut params: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(item.id as i64)];
                push_reads(&mut sql, &mut params, "i", subject);
                assert_eq!(count(&sql, params), acl::reads(&item, subject), "reads: {what}");

                let mut sql = "SELECT COUNT(*) FROM inodes i WHERE i.ino = ?".to_string();
                let mut params: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(item.id as i64)];
                push_writes(&mut sql, &mut params, "i", subject, false);
                assert_eq!(count(&sql, params), acl::writes(&item, subject), "writes: {what}");

                assert_eq!(
                    store.is_visible_via_descendants(folder_id, subject.uid).unwrap(),
                    acl::reads(&item, subject),
                    "the folder's visibility set: {what}"
                );
            }
        }
    }

    /// Two names of one inode in one folder are two entries of its listing.
    #[test]
    fn both_names_of_a_hard_link_in_one_folder_are_listed() {
        let store = store();
        let dir = add(&store, create_test_dir(10), ROOT_INODE, "d");
        let file = add(&store, create_test_inode(11), dir, "a");
        store.link_child(dir, "b", file).unwrap();
        let names: Vec<String> = store.get_children_metadata(dir).unwrap().iter().map(|child| child.name.clone()).collect();
        assert_eq!(names, vec!["a".to_string(), "b".to_string()]);
    }

    #[test]
    fn descendant_files_come_from_one_path_range_query() {
        let store = store();
        let a = add(&store, create_test_dir(10), ROOT_INODE, "a");
        let b = add(&store, create_test_dir(11), a, "b");
        let mut x = create_test_inode(20);
        x.file_uuid = "blob-x".to_string();
        add(&store, x, a, "x.txt");
        let mut y = create_test_inode(21);
        y.file_uuid = "blob-y".to_string();
        add(&store, y, b, "y.txt");
        let c = add(&store, create_test_dir(12), ROOT_INODE, "ab"); // shares the "/a" prefix bytes
        let mut z = create_test_inode(22);
        z.file_uuid = "blob-z".to_string();
        add(&store, z, c, "z.txt");

        let under_a = store.list_descendant_files(a, 100).unwrap().unwrap();
        let mut paths: Vec<_> = under_a.iter().map(|f| f.path.as_str()).collect();
        paths.sort();
        assert_eq!(paths, vec!["/a/b/y.txt", "/a/x.txt"], "no directories, nothing from /ab");
        assert_eq!(
            under_a.iter().find(|f| f.path == "/a/x.txt").unwrap().file_uuid,
            "blob-x"
        );

        let everything = store.list_descendant_files(ROOT_INODE, 100).unwrap().unwrap();
        assert_eq!(everything.len(), 3);

        let capped = store.list_descendant_files(ROOT_INODE, 2).unwrap().unwrap();
        assert_eq!(capped.len(), 2);

        assert!(store.list_descendant_files(9_999, 10).unwrap().is_none(), "unknown dir → None");
    }

    #[test]
    fn root_is_seeded_with_path_and_guest_acl() {
        let store = store();
        let root = store.get_inode(ROOT_INODE).unwrap().unwrap();
        assert_eq!(root.kind, FileKind::Directory);
        assert_eq!(root.parent_id, 0);
        assert!(root.acl.entries.get("*").unwrap().contains(&Permission::Read));
        assert_eq!(store.get_path(ROOT_INODE).unwrap().as_deref(), Some("/"));
        assert!(store.readdir(ROOT_INODE).unwrap().is_empty());
    }

    #[test]
    fn test_acl_persistence() {
        let store = store();
        let mut acl = Acl::default();
        acl.entries.insert(
            "user:1001".to_string(),
            vec![Permission::Read, Permission::Write],
        );
        acl.entries
            .insert("group:staff".to_string(), vec![Permission::Read]);
        let inode = Inode {
            acl: acl.clone(),
            ..create_test_inode(100)
        };
        store.save_inode(Arc::new(inode.clone())).unwrap();

        let loaded = store.get_inode(100).unwrap().expect("Inode should exist");
        let user_perms = loaded.acl.entries.get("user:1001").unwrap();
        assert!(user_perms.contains(&Permission::Read));
        assert!(user_perms.contains(&Permission::Write));
        assert_eq!(loaded.acl.entries.get("group:staff").unwrap().len(), 1);

        // Permissions are stored in their stable lowercase form.
        let stored: Vec<String> = {
            let conn = store.writer();
            let mut stmt = conn
                .prepare("SELECT permission FROM acls WHERE ino = 100 ORDER BY permission")
                .unwrap();
            stmt.query_map([], |r| r.get(0))
                .unwrap()
                .collect::<Result<_, _>>()
                .unwrap()
        };
        assert_eq!(stored, vec!["read", "read", "write"]);

        // Re-saving with a smaller ACL removes only the dropped rows.
        let mut smaller = inode.clone();
        smaller.acl.entries.remove("group:staff");
        store.save_inode(Arc::new(smaller)).unwrap();
        let loaded = store.get_inode(100).unwrap().unwrap();
        assert!(!loaded.acl.entries.contains_key("group:staff"));
        assert_eq!(loaded.acl.entries.get("user:1001").unwrap().len(), 2);
    }

    #[test]
    fn xattrs_round_trip_and_diff() {
        let store = store();
        let mut inode = create_test_inode(5);
        inode.xattrs.insert("user.a".into(), b"1".to_vec());
        inode.xattrs.insert("user.b".into(), b"2".to_vec());
        store.save_inode(Arc::new(inode.clone())).unwrap();
        assert_eq!(store.get_inode(5).unwrap().unwrap().xattrs.len(), 2);

        inode.xattrs.remove("user.a");
        inode.xattrs.insert("user.b".into(), b"changed".to_vec());
        store.save_inode(Arc::new(inode)).unwrap();
        let loaded = store.get_inode(5).unwrap().unwrap();
        assert_eq!(loaded.xattrs.len(), 1);
        assert_eq!(loaded.xattrs.get("user.b").unwrap(), b"changed");
    }

    #[test]
    fn tree_is_derived_from_dir_entries() {
        let store = store();
        let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
        let b = add(&store, create_test_dir(3), a, "b");
        let f = add(&store, create_test_inode(4), b, "f.txt");

        assert_eq!(store.lookup(ROOT_INODE, "a").unwrap(), Some(a));
        assert_eq!(store.lookup(a, "b").unwrap(), Some(b));
        assert_eq!(store.lookup(a, "nope").unwrap(), None);
        assert_eq!(
            store.readdir(a).unwrap(),
            vec![DirEntry {
                name: "b".into(),
                ino: b
            }]
        );

        let loaded = store.get_inode(f).unwrap().unwrap();
        assert_eq!(loaded.parent_id, b);
        assert_eq!(loaded.name, "f.txt");
        assert_eq!(loaded.nlink, 1);
        assert_eq!(store.get_path(f).unwrap().as_deref(), Some("/a/b/f.txt"));
        assert_eq!(store.get_path(b).unwrap().as_deref(), Some("/a/b"));

        let children = store.get_children_metadata(b).unwrap();
        assert_eq!(children.len(), 1);
        assert_eq!(children[0].name, "f.txt");
        assert_eq!(children[0].parent_id, b);

        // Duplicate names are rejected.
        assert!(store.link_child(a, "b", f).is_err());
    }

    #[test]
    fn hard_links_have_two_entries_and_two_paths() {
        let store = store();
        let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
        let f = add(&store, create_test_inode(4), ROOT_INODE, "f");
        store.link_child(a, "g", f).unwrap();

        let loaded = store.get_inode(f).unwrap().unwrap();
        assert_eq!(loaded.nlink, 2);
        assert_eq!(loaded.parent_id, ROOT_INODE); // first link wins
        assert_eq!(loaded.name, "f");
        // Listed under the name it has in each directory.
        assert_eq!(store.get_children_metadata(a).unwrap()[0].name, "g");
        assert_eq!(store.get_path(f).unwrap().as_deref(), Some("/a/g"));

        assert_eq!(store.unlink_child(ROOT_INODE, "f").unwrap(), Some(f));
        let loaded = store.get_inode(f).unwrap().unwrap();
        assert_eq!(loaded.nlink, 1);
        assert_eq!(loaded.parent_id, a);
        assert_eq!(store.get_path(f).unwrap().as_deref(), Some("/a/g"));
        assert_eq!(store.unlink_child(ROOT_INODE, "f").unwrap(), None);
    }

    #[test]
    fn rename_rewrites_subtree_paths() {
        let store = store();
        let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
        let b = add(&store, create_test_dir(3), a, "b");
        let f = add(&store, create_test_inode(4), b, "f");
        let c = add(&store, create_test_dir(5), ROOT_INODE, "c");

        // Rename in place.
        store.rename_entry(a, "b", a, "bb").unwrap();
        assert_eq!(store.get_path(f).unwrap().as_deref(), Some("/a/bb/f"));
        assert_eq!(store.get_inode(b).unwrap().unwrap().name, "bb");

        // Move to another directory.
        store.rename_entry(a, "bb", c, "moved").unwrap();
        assert_eq!(store.lookup(a, "bb").unwrap(), None);
        assert_eq!(store.lookup(c, "moved").unwrap(), Some(b));
        assert_eq!(store.get_path(f).unwrap().as_deref(), Some("/c/moved/f"));
        assert_eq!(store.get_inode(b).unwrap().unwrap().parent_id, c);

        // Target exists / into itself / missing source.
        assert!(store.rename_entry(ROOT_INODE, "a", ROOT_INODE, "c").is_err());
        assert!(store.rename_entry(ROOT_INODE, "c", b, "loop").is_err());
        assert!(store.rename_entry(ROOT_INODE, "ghost", ROOT_INODE, "x").is_err());

        // A prefix that merely shares characters is untouched.
        let a2 = add(&store, create_test_dir(6), ROOT_INODE, "a2");
        store.rename_entry(ROOT_INODE, "a", ROOT_INODE, "z").unwrap();
        assert_eq!(store.get_path(a2).unwrap().as_deref(), Some("/a2"));
    }

    #[test]
    fn remove_inode_cascades_entries_and_paths() {
        let store = store();
        let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
        let f = add(&store, create_test_inode(3), a, "f");
        store.unlink_child(a, "f").unwrap();
        store.remove_inode(f).unwrap();
        store.unlink_child(ROOT_INODE, "a").unwrap();
        store.remove_inode(a).unwrap();
        assert!(store.get_inode(f).unwrap().is_none());
        let rows: i64 = store
            .writer()
            .query_row("SELECT COUNT(*) FROM inode_paths", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 1, "only the root path remains");
    }

    // --- SE-19: a name is taken out, or moved, only as the inode that was
    // authorized for it ----------------------------------------------------

    fn path_rows(store: &TreeStore) -> i64 {
        store
            .writer()
            .query_row("SELECT COUNT(*) FROM inode_paths", [], |r| r.get(0))
            .unwrap()
    }

    #[test]
    fn unlink_child_if_takes_out_only_the_authorized_inode() {
        let store = store();
        let a = add(&store, create_test_inode(2), ROOT_INODE, "x");
        // A move puts another inode under the name after `a` was looked up.
        store.rename_entry(ROOT_INODE, "x", ROOT_INODE, "y").unwrap();
        let b = add(&store, create_test_inode(3), ROOT_INODE, "x");

        assert_eq!(store.unlink_child_if(ROOT_INODE, "x", a).unwrap(), UnlinkOutcome::NameChanged);
        assert_eq!(store.lookup(ROOT_INODE, "x").unwrap(), Some(b), "nothing changed");
        assert_eq!(store.lookup(ROOT_INODE, "y").unwrap(), Some(a));
        assert_eq!(store.unlink_child_if(ROOT_INODE, "ghost", a).unwrap(), UnlinkOutcome::NameChanged);

        assert_eq!(
            store.unlink_child_if(ROOT_INODE, "x", b).unwrap(),
            UnlinkOutcome::Removed { last_name: true }
        );
        assert_eq!(store.lookup(ROOT_INODE, "x").unwrap(), None);
    }

    /// The last name is counted when the name goes, not read before it.
    #[test]
    fn unlink_child_if_counts_the_other_names_in_the_same_step() {
        let store = store();
        let dir = add(&store, create_test_dir(2), ROOT_INODE, "dir");
        let f = add(&store, create_test_inode(3), ROOT_INODE, "f");

        // Read as one name, then a second one is added.
        assert_eq!(store.get_inode(f).unwrap().unwrap().nlink, 1);
        store.link_child(dir, "also", f).unwrap();
        assert_eq!(
            store.unlink_child_if(ROOT_INODE, "f", f).unwrap(),
            UnlinkOutcome::Removed { last_name: false },
            "another name keeps the inode"
        );
        assert!(store.get_inode(f).unwrap().is_some());
        assert_eq!(
            store.unlink_child_if(dir, "also", f).unwrap(),
            UnlinkOutcome::Removed { last_name: true }
        );
    }

    /// A second name is added only to an inode that still has one: after the
    /// last name went (the inode waits for its removal) the new name would be
    /// cascaded away with the row.
    #[test]
    fn link_existing_child_adds_a_name_only_to_an_inode_that_has_one() {
        let store = store();
        let dir = add(&store, create_test_dir(2), ROOT_INODE, "dir");
        let f = add(&store, create_test_inode(3), ROOT_INODE, "f");

        assert!(store.link_existing_child(dir, "also", f).unwrap());
        assert_eq!(store.lookup(dir, "also").unwrap(), Some(f));
        assert!(store.link_existing_child(dir, "also", f).is_err(), "a taken name is refused as link_child does");

        assert_eq!(store.unlink_child_if(ROOT_INODE, "f", f).unwrap(), UnlinkOutcome::Removed { last_name: false });
        assert_eq!(store.unlink_child_if(dir, "also", f).unwrap(), UnlinkOutcome::Removed { last_name: true });
        // The caller's lookup was before the last name went; the removal is
        // still to come.
        assert!(!store.link_existing_child(dir, "late", f).unwrap());
        assert_eq!(store.lookup(dir, "late").unwrap(), None, "no name was added");
        store.remove_inode(f).unwrap();
        assert!(store.get_inode(f).unwrap().is_none());
    }

    #[test]
    fn unlink_child_if_refuses_a_folder_with_entries() {
        let store = store();
        let dir = add(&store, create_test_dir(2), ROOT_INODE, "dir");
        let f = add(&store, create_test_inode(3), dir, "f");
        assert_eq!(store.unlink_child_if(ROOT_INODE, "dir", dir).unwrap(), UnlinkOutcome::NotEmpty);
        assert_eq!(store.lookup(ROOT_INODE, "dir").unwrap(), Some(dir));
        assert_eq!(store.lookup(dir, "f").unwrap(), Some(f));
    }

    #[test]
    fn remove_empty_directory_checks_the_name_and_the_entries_in_one_step() {
        let store = store();
        let d = add(&store, create_test_dir(2), ROOT_INODE, "d");
        let f = add(&store, create_test_inode(3), ROOT_INODE, "f");

        // Not a directory, and not the inode the name points at.
        assert_eq!(store.remove_empty_directory(ROOT_INODE, "f", f).unwrap(), RemoveDirOutcome::NotADirectory);
        assert_eq!(store.remove_empty_directory(ROOT_INODE, "d", f).unwrap(), RemoveDirOutcome::NameChanged);
        assert_eq!(store.remove_empty_directory(ROOT_INODE, "ghost", d).unwrap(), RemoveDirOutcome::NameChanged);

        // An entry that arrived after an emptiness check: it is still there
        // afterwards, named, and so is the directory.
        let late = add(&store, create_test_inode(4), d, "late");
        assert_eq!(store.remove_empty_directory(ROOT_INODE, "d", d).unwrap(), RemoveDirOutcome::NotEmpty);
        assert_eq!(store.lookup(d, "late").unwrap(), Some(late));
        assert!(store.get_inode(d).unwrap().is_some());

        store.unlink_child(d, "late").unwrap();
        store.remove_inode(late).unwrap();
        assert_eq!(store.remove_empty_directory(ROOT_INODE, "d", d).unwrap(), RemoveDirOutcome::Removed);
        assert_eq!(store.lookup(ROOT_INODE, "d").unwrap(), None);
        assert!(store.get_inode(d).unwrap().is_none(), "the directory's row goes with its name");
        assert_eq!(path_rows(&store), 2, "the root and f");
    }

    /// SE-21: the sequence that used to lose names. A folder and a file move
    /// into `d` after an emptiness check; the removal then refuses and
    /// nothing is nameless. Once `d` has gone, nothing can be moved into it
    /// (its row is the foreign key), so no entry is ever cascaded away.
    #[test]
    fn entries_that_arrive_before_a_folder_removal_keep_their_names() {
        let store = store();
        let p = add(&store, create_test_dir(2), ROOT_INODE, "p");
        let d = add(&store, create_test_dir(3), p, "d");
        let x = add(&store, create_test_dir(4), ROOT_INODE, "x");
        let f = add(&store, create_test_inode(5), x, "f.txt");
        assert!(store.readdir(d).unwrap().is_empty(), "the check that passed");

        store.rename_entry(ROOT_INODE, "x", d, "x").unwrap();
        let new = add(&store, create_test_inode(7), d, "new.txt");

        assert_eq!(store.remove_empty_directory(p, "d", d).unwrap(), RemoveDirOutcome::NotEmpty);
        assert_eq!(store.lookup(d, "x").unwrap(), Some(x));
        assert_eq!(store.lookup(x, "f.txt").unwrap(), Some(f));
        assert_eq!(store.lookup(d, "new.txt").unwrap(), Some(new));
        assert!(store.list_nameless_inodes().unwrap().is_empty());

        // Emptied, it goes; a move to it afterwards is refused whole.
        store.unlink_child(d, "new.txt").unwrap();
        store.remove_inode(new).unwrap();
        store.rename_entry(d, "x", ROOT_INODE, "x").unwrap();
        assert_eq!(store.remove_empty_directory(p, "d", d).unwrap(), RemoveDirOutcome::Removed);
        assert!(store.rename_entry(ROOT_INODE, "x", d, "x").is_err());
        assert_eq!(store.lookup(ROOT_INODE, "x").unwrap(), Some(x));
        assert_eq!(store.lookup(x, "f.txt").unwrap(), Some(f));
        assert!(store.list_nameless_inodes().unwrap().is_empty());
    }

    /// `depth` folders called `name`, each in the one before, numbered from
    /// `first_id`: the first and the deepest.
    fn folder_chain(store: &TreeStore, first_id: u64, parent: u64, name: &str, depth: usize) -> (u64, u64) {
        let mut cursor = parent;
        let mut first = 0;
        for n in 0..depth {
            cursor = add(store, create_test_dir(first_id + n as u64), cursor, name);
            if n == 0 {
                first = cursor;
            }
        }
        (first, cursor)
    }

    fn all_paths(store: &TreeStore) -> Vec<(String, i64)> {
        let conn = store.writer();
        let mut stmt = conn.prepare("SELECT path, ino FROM inode_paths ORDER BY path").unwrap();
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        let paths: Vec<(String, i64)> = rows.map(|row| row.unwrap()).collect();
        paths
    }

    /// SE-54: a folder tree moved or renamed is held to the path limit the
    /// folder creations keep (SD-12), by its deepest folder; a file has no
    /// folders to measure, and a tree that stays within the limit moves.
    #[test]
    fn a_move_that_would_pass_the_path_limit_changes_nothing() {
        let store = store();
        // "/a" ... 2,000 deep: 4,000 bytes. "/b" ... 1,000 deep: 2,000 bytes.
        let (tall, _) = folder_chain(&store, 10, ROOT_INODE, "a", 2000);
        let (_, bottom) = folder_chain(&store, 10_000, ROOT_INODE, "b", 1000);
        let before = all_paths(&store);

        assert_eq!(
            store.rename_entry_if(ROOT_INODE, "a", tall, bottom, "a", None).unwrap(),
            RenameOutcome::PathTooLong
        );
        assert!(store.rename_entry(ROOT_INODE, "a", bottom, "a").is_err());
        assert_eq!(store.lookup(ROOT_INODE, "a").unwrap(), Some(tall));
        assert!(store.readdir(bottom).unwrap().is_empty());
        assert_eq!(all_paths(&store), before, "no path row changed");

        // The same tree renamed to a name longer than the limit leaves room
        // for; a short one is fine (4,001 bytes).
        let long = "x".repeat(200);
        assert_eq!(
            store.rename_entry_if(ROOT_INODE, "a", tall, ROOT_INODE, &long, None).unwrap(),
            RenameOutcome::PathTooLong
        );
        assert_eq!(all_paths(&store), before);
        assert!(matches!(
            store.rename_entry_if(ROOT_INODE, "a", tall, ROOT_INODE, "bb", None).unwrap(),
            RenameOutcome::Renamed { .. }
        ));

        // A file is not a folder: it goes anywhere a name is free; so does a
        // folder that fits.
        let file = add(&store, create_test_inode(20_000), ROOT_INODE, "f.txt");
        assert!(matches!(
            store.rename_entry_if(ROOT_INODE, "f.txt", file, bottom, "f.txt", None).unwrap(),
            RenameOutcome::Renamed { .. }
        ));
        let small = add(&store, create_test_dir(20_001), ROOT_INODE, "s");
        assert!(matches!(
            store.rename_entry_if(ROOT_INODE, "s", small, bottom, "s", None).unwrap(),
            RenameOutcome::Renamed { .. }
        ));
    }

    /// A rename over a name that goes out of the way is one transaction: a
    /// refusal for the path puts the replaced name back.
    #[test]
    fn a_refused_move_leaves_the_name_it_would_have_replaced() {
        let store = store();
        let (tall, _) = folder_chain(&store, 10, ROOT_INODE, "a", 2000);
        let name = "t".repeat(200);
        let target = add(&store, create_test_dir(20_000), ROOT_INODE, &name);
        let before = all_paths(&store);

        let outcome = store
            .rename_entry_if(ROOT_INODE, "a", tall, ROOT_INODE, &name, Some(target))
            .unwrap();

        assert_eq!(outcome, RenameOutcome::PathTooLong);
        assert_eq!(store.lookup(ROOT_INODE, &name).unwrap(), Some(target));
        assert!(store.get_inode(target).unwrap().is_some());
        assert_eq!(store.lookup(ROOT_INODE, "a").unwrap(), Some(tall));
        assert_eq!(all_paths(&store), before);
    }

    #[test]
    fn rename_entry_if_moves_only_the_authorized_inode() {
        let store = store();
        let a = add(&store, create_test_inode(2), ROOT_INODE, "x");
        store.rename_entry(ROOT_INODE, "x", ROOT_INODE, "y").unwrap();
        let b = add(&store, create_test_inode(3), ROOT_INODE, "x");

        assert_eq!(
            store.rename_entry_if(ROOT_INODE, "x", a, ROOT_INODE, "z", None).unwrap(),
            RenameOutcome::NameChanged
        );
        assert_eq!(store.lookup(ROOT_INODE, "x").unwrap(), Some(b), "the other inode was not moved");
        assert_eq!(store.lookup(ROOT_INODE, "z").unwrap(), None);

        assert_eq!(
            store.rename_entry_if(ROOT_INODE, "y", a, ROOT_INODE, "z", None).unwrap(),
            RenameOutcome::Renamed { replaced: None }
        );
        assert_eq!(store.lookup(ROOT_INODE, "z").unwrap(), Some(a));
        assert_eq!(store.get_path(a).unwrap().as_deref(), Some("/z"));

        // A taken name is not replaced unless the caller said it replaces that inode.
        assert_eq!(
            store.rename_entry_if(ROOT_INODE, "z", a, ROOT_INODE, "x", None).unwrap(),
            RenameOutcome::TargetTaken
        );
        assert_eq!(
            store.rename_entry_if(ROOT_INODE, "z", a, ROOT_INODE, "x", Some(a)).unwrap(),
            RenameOutcome::TargetTaken,
            "the name holds another inode than the one named"
        );
        assert_eq!(store.lookup(ROOT_INODE, "z").unwrap(), Some(a));
        assert_eq!(store.lookup(ROOT_INODE, "x").unwrap(), Some(b));
    }

    #[test]
    fn rename_entry_if_replaces_the_authorized_target_in_the_same_step() {
        let store = store();
        let dir = add(&store, create_test_dir(2), ROOT_INODE, "dir");
        let src = add(&store, create_test_inode(3), ROOT_INODE, "src");
        let dst = add(&store, create_test_inode(4), ROOT_INODE, "dst");
        store.link_child(dir, "dst-too", dst).unwrap();

        assert_eq!(
            store.rename_entry_if(ROOT_INODE, "src", src, ROOT_INODE, "dst", Some(dst)).unwrap(),
            RenameOutcome::Renamed { replaced: Some(ReplacedName { ino: dst, last_name: false }) },
            "dst keeps its name in dir"
        );
        assert_eq!(store.lookup(ROOT_INODE, "dst").unwrap(), Some(src));
        assert_eq!(store.lookup(dir, "dst-too").unwrap(), Some(dst));
        assert!(store.get_inode(dst).unwrap().is_some());

        // A folder is replaced only while it is empty, and goes with its row.
        let d1 = add(&store, create_test_dir(5), ROOT_INODE, "d1");
        let d2 = add(&store, create_test_dir(6), ROOT_INODE, "d2");
        let inside = add(&store, create_test_inode(7), d2, "inside");
        assert_eq!(
            store.rename_entry_if(ROOT_INODE, "d1", d1, ROOT_INODE, "d2", Some(d2)).unwrap(),
            RenameOutcome::TargetNotEmpty
        );
        assert_eq!(store.lookup(d2, "inside").unwrap(), Some(inside), "nothing changed");
        store.unlink_child(d2, "inside").unwrap();
        store.remove_inode(inside).unwrap();
        assert_eq!(
            store.rename_entry_if(ROOT_INODE, "d1", d1, ROOT_INODE, "d2", Some(d2)).unwrap(),
            RenameOutcome::Renamed { replaced: Some(ReplacedName { ino: d2, last_name: true }) }
        );
        assert_eq!(store.lookup(ROOT_INODE, "d2").unwrap(), Some(d1));
        assert!(store.get_inode(d2).unwrap().is_none());
        assert_eq!(store.get_path(d1).unwrap().as_deref(), Some("/d2"));
    }

    /// A move that cannot happen puts back what it would have replaced.
    #[test]
    fn a_failed_rename_entry_if_leaves_the_target_alone() {
        let store = store();
        let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
        let b = add(&store, create_test_dir(3), a, "b");
        let before = path_rows(&store);
        // Moving `a` into its own subtree, over the name `b` holds.
        assert!(store.rename_entry_if(ROOT_INODE, "a", a, a, "b", Some(b)).is_err());
        assert_eq!(store.lookup(a, "b").unwrap(), Some(b));
        assert_eq!(store.lookup(ROOT_INODE, "a").unwrap(), Some(a));
        assert_eq!(path_rows(&store), before);
    }

    /// AR-16: every change to the tree keeps the visibility sets right in its
    /// own transaction, and says which folders' sets changed. Nothing has to
    /// be refreshed after it.
    #[test]
    fn descendant_visibility_follows_every_change_of_the_tree() {
        let store = store();
        let (events, mut heard) = tokio::sync::broadcast::channel(64);
        store.announce_visibility_to(Arc::new(crate::common::event::EventBus::new(events)));
        let mut announced = || {
            let mut inos = Vec::new();
            while let Ok(crate::common::event::FsEvent::AclUpdated { ino, .. }) = heard.try_recv() {
                inos.push(ino);
            }
            inos
        };
        // Root(1) -> A(2) -> B(3) -> C(4); only C is readable by 1001.
        let a = add(&store, create_test_dir(2), ROOT_INODE, "A");
        let b = add(&store, create_test_dir(3), a, "B");
        announced();
        let mut c = create_test_inode(4);
        c.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
        let c = add(&store, c, b, "C");
        let changed = announced();
        assert!(changed.contains(&b) && changed.contains(&a), "{changed:?}");
        for dir in [b, a, ROOT_INODE] {
            assert!(store.is_visible_via_descendants(dir, 1001).unwrap());
        }
        assert!(!store.is_visible_via_descendants(a, 1002).unwrap());
        // The owner (1000) is a direct principal of every node too.
        assert!(store.is_visible_via_descendants(a, 1000).unwrap());

        // Read taken away: the set retracts all the way up.
        let mut c_inode = (*store.get_inode(c).unwrap().unwrap()).clone();
        c_inode.acl.entries.clear();
        store.save_inode(Arc::new(c_inode.clone())).unwrap();
        assert!(!store.is_visible_via_descendants(b, 1001).unwrap());
        assert!(!store.is_visible_via_descendants(ROOT_INODE, 1001).unwrap());

        // A second visible child keeps the folder visible after one is gone.
        let mut d = create_test_inode(5);
        d.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
        add(&store, d, b, "D");
        c_inode.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
        store.save_inode(Arc::new(c_inode)).unwrap();
        store.unlink_child(b, "C").unwrap();
        store.remove_inode(c).unwrap();
        assert!(store.is_visible_via_descendants(b, 1001).unwrap());
        assert!(store.is_visible_via_descendants(a, 1001).unwrap());
        assert!(!store.is_visible_via_descendants(a, 4242).unwrap());

        // A move takes it out of one folder and into another.
        let e = add(&store, create_test_dir(6), ROOT_INODE, "E");
        store.rename_entry(b, "D", e, "D").unwrap();
        assert!(!store.is_visible_via_descendants(b, 1001).unwrap());
        assert!(store.is_visible_via_descendants(e, 1001).unwrap());
        assert!(store.verify_visibility().unwrap().is_empty());
    }

    /// SD-55: a file named in two folders. Read taken away from it is taken
    /// out of both folders and everything above them, not only from the
    /// folder of its first name.
    #[test]
    fn a_hard_linked_file_is_refreshed_above_every_name() {
        let store = store();
        // Root -> A -> B and Root -> C -> D; f is named in B and in D.
        let a = add(&store, create_test_dir(2), ROOT_INODE, "A");
        let b = add(&store, create_test_dir(3), a, "B");
        let c = add(&store, create_test_dir(4), ROOT_INODE, "C");
        let d = add(&store, create_test_dir(5), c, "D");
        let mut f = create_test_inode(6);
        f.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
        let f = add(&store, f, b, "f");
        store.link_child(d, "g", f).unwrap();
        for dir in [b, a, d, c] {
            assert!(store.is_visible_via_descendants(dir, 1001).unwrap());
        }
        let mut inode = (*store.get_inode(f).unwrap().unwrap()).clone();
        inode.acl.entries.clear();
        store.save_inode(Arc::new(inode)).unwrap();
        for dir in [b, a, d, c, ROOT_INODE] {
            assert!(!store.is_visible_via_descendants(dir, 1001).unwrap());
        }
        // The owner stays: the file is still theirs.
        assert!(store.is_visible_via_descendants(c, 1000).unwrap());
    }

    /// The rebuild lets the writer go between batches (it used to hold it for
    /// the whole tree): a write made from `between` would wait forever
    /// otherwise.
    #[test]
    fn the_visibility_rebuild_frees_the_writer_between_batches() {
        let store = store();
        let a = add(&store, create_test_dir(2), ROOT_INODE, "A");
        add(&store, create_test_dir(3), a, "B");
        store.writer().execute("DELETE FROM inode_visibility", []).unwrap();
        let mut gaps = 0;
        let rewritten = store
            .rebuild_visibility_in(1, &mut || {
                gaps += 1;
                store.writer().execute("DELETE FROM inode_visibility WHERE ino = -1", []).unwrap();
            })
            .unwrap();
        assert_eq!(gaps, 2);
        assert_eq!(rewritten, 2);
        assert_eq!(store.rebuild_visibility().unwrap(), 0);
        assert!(store.verify_visibility().unwrap().is_empty());
    }

    /// AR-16: sets that went wrong (a store from before, a write made around
    /// the store) are found, and rebuilt from the deepest folder up.
    #[test]
    fn wrong_visibility_sets_are_found_and_rebuilt() {
        let store = store();
        let a = add(&store, create_test_dir(2), ROOT_INODE, "A");
        let b = add(&store, create_test_dir(3), a, "B");
        let mut f = create_test_inode(4);
        f.acl.entries.insert("1001".to_string(), vec![Permission::Read]);
        add(&store, f, b, "f");
        assert!(store.verify_visibility().unwrap().is_empty());
        store.writer().execute("DELETE FROM inode_visibility", []).unwrap();
        let mut wrong = store.verify_visibility().unwrap();
        wrong.sort();
        assert_eq!(wrong, vec![ROOT_INODE, a, b]);
        assert_eq!(store.rebuild_visibility().unwrap(), 3);
        assert!(store.verify_visibility().unwrap().is_empty());
        assert!(store.is_visible_via_descendants(ROOT_INODE, 1001).unwrap());
    }


    #[test]
    fn file_uuid_lookup_uses_an_index() {
        let store = store();
        let conn = store.writer();
        let mut stmt = conn
            .prepare("EXPLAIN QUERY PLAN SELECT ino FROM inodes WHERE uuid = 'x'")
            .unwrap();
        let plan: Vec<String> = stmt
            .query_map([], |row| row.get::<_, String>(3))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert!(plan.iter().any(|line| line.contains("INDEX")), "{plan:?}");
    }

    #[test]
    fn get_inode_by_uuid_round_trips() {
        let store = store();
        let mut inode = create_test_inode(30);
        inode.file_uuid = "uuid-30".to_string();
        store.save_inode(Arc::new(inode)).unwrap();
        assert_eq!(store.get_inode_by_uuid("uuid-30").unwrap().unwrap().id, 30);
        assert!(store.get_inode_by_uuid("missing").unwrap().is_none());
    }

    #[test]
    fn rich_metadata_is_stored_separately_and_cascades() {
        let store = store();
        store.save_inode(Arc::new(create_test_inode(7))).unwrap();
        assert_eq!(store.get_rich_metadata(7).unwrap(), None);
        store.set_rich_metadata(7, 3, Some("{\"a\":1}")).unwrap();
        assert_eq!(
            store.get_rich_metadata(7).unwrap(),
            Some(RichMetadataRow { source_version: 3, json: Some("{\"a\":1}".to_string()) })
        );
        // Re-saving the inode does not touch it.
        store.save_inode(Arc::new(create_test_inode(7))).unwrap();
        assert!(store.get_rich_metadata(7).unwrap().is_some());
        // Extracted again, and found nothing.
        store.set_rich_metadata(7, 4, None).unwrap();
        assert_eq!(store.get_rich_metadata(7).unwrap(), Some(RichMetadataRow { source_version: 4, json: None }));
        store.remove_inode(7).unwrap();
        assert_eq!(store.get_rich_metadata(7).unwrap(), None);
    }

    #[test]
    fn every_inode_has_its_own_uuid_and_symlinks_keep_their_target() {
        let store = store();
        let mut f = create_test_inode(20);
        f.file_uuid = "blob-20".to_string();
        store.save_inode(Arc::new(f)).unwrap();

        // One uuid, one inode: a second inode with the same uuid is refused,
        // so in-place writes can never leak into another file.
        let mut g = create_test_inode(21);
        g.file_uuid = "blob-20".to_string();
        assert!(store.save_inode(Arc::new(g)).is_err());
        assert!(store.get_inode(21).unwrap().is_none());
        // Saved again with another, it keeps its first; saved without one,
        // it is refused.
        let mut h = create_test_inode(22);
        h.file_uuid = "blob-22".to_string();
        store.save_inode(Arc::new(h.clone())).unwrap();
        h.file_uuid = "blob-22-again".to_string();
        store.save_inode(Arc::new(h)).unwrap();
        assert_eq!(store.get_inode(22).unwrap().unwrap().file_uuid, "blob-22");
        let mut nameless = create_test_inode(23);
        nameless.file_uuid = String::new();
        assert!(store.save_inode(Arc::new(nameless)).is_err());

        let mut link = create_test_inode(30);
        link.kind = FileKind::Symlink;
        link.mode = 0o777;
        link.symlink_target = Some("/somewhere/else".to_string());
        store.save_inode(Arc::new(link)).unwrap();
        let loaded = store.get_inode(30).unwrap().unwrap();
        assert_eq!(loaded.symlink_target.as_deref(), Some("/somewhere/else"));
        // The CHECK constraint refuses a symlink without a target.
        let mut broken = create_test_inode(31);
        broken.kind = FileKind::Symlink;
        assert!(store.save_inode(Arc::new(broken)).is_err());
    }

    #[test]
    fn next_inode_never_reuses_an_existing_id() {
        let store = store();
        store.save_inode(Arc::new(create_test_inode(500))).unwrap();
        assert_eq!(store.next_inode().unwrap(), 501);
        assert_eq!(store.next_inode().unwrap(), 502);
    }

    #[test]
    fn recursive_size_sums_files_below_a_directory() {
        let store = store();
        let a = add(&store, create_test_dir(2), ROOT_INODE, "a");
        let b = add(&store, create_test_dir(3), a, "b");
        let mut f1 = create_test_inode(4);
        f1.size = 10;
        add(&store, f1, a, "f1");
        let mut f2 = create_test_inode(5);
        f2.size = 32;
        add(&store, f2, b, "f2");
        assert_eq!(store.get_recursive_size(a).unwrap(), 42);
        // The batch form answers every directory in one query, and has to
        // agree with the single one for each.
        let empty = add(&store, create_test_dir(6), ROOT_INODE, "empty");
        let batch = store.get_recursive_sizes(&[a, b, 5, empty, 9999]).unwrap();
        assert_eq!(batch.get(&a), Some(&42));
        assert_eq!(batch.get(&b), Some(&32));
        // A file is not a directory: the batch form only walks dir_entries, so
        // a leaf simply has no descendants. Callers ask it only for
        // directories, and a missing key means 0.
        assert_eq!(batch.get(&5), None);
        assert_eq!(batch.get(&empty), None, "an empty directory has no rows");
        assert_eq!(batch.get(&9999), None, "an unknown ino is absent, not an error");
        assert!(store.get_recursive_sizes(&[]).unwrap().is_empty());
        assert_eq!(store.get_recursive_size(b).unwrap(), 32);
        assert_eq!(store.get_recursive_size(5).unwrap(), 32);
    }

    /// SE-4: a folder's size for one caller counts only the files that
    /// caller could see, not the whole subtree.
    #[test]
    fn recursive_size_for_a_viewer_counts_only_the_files_the_viewer_sees() {
        let store = store();
        // /F is shared by Read; its files belong to 10001 (the owner), 10002
        // (the reader), or are readable by 10002 / everyone through the ACL.
        let dir = add(&store, create_test_dir(2), ROOT_INODE, "F");
        let sub = add(&store, create_test_dir(3), dir, "sub");
        let mut hidden = create_test_inode(4);
        hidden.owner_uid = 10001;
        hidden.size = 1000;
        add(&store, hidden, dir, "hidden");
        let mut hidden_deep = create_test_inode(5);
        hidden_deep.owner_uid = 10001;
        hidden_deep.size = 7000;
        add(&store, hidden_deep, sub, "hidden-deep");
        let mut own = create_test_inode(6);
        own.owner_uid = 10002;
        own.size = 5;
        add(&store, own, sub, "own");
        let mut by_acl = create_test_inode(7);
        by_acl.owner_uid = 10001;
        by_acl.size = 20;
        by_acl.acl.entries.insert("10002".to_string(), vec![Permission::Read]);
        add(&store, by_acl, dir, "by-acl");
        let mut by_star = create_test_inode(8);
        by_star.owner_uid = 10001;
        by_star.size = 300;
        by_star.acl.entries.insert("*".to_string(), vec![Permission::Read]);
        add(&store, by_star, sub, "by-star");
        let mut write_only = create_test_inode(9);
        write_only.owner_uid = 10001;
        write_only.size = 40000;
        write_only.acl.entries.insert("10002".to_string(), vec![Permission::Write]);
        add(&store, write_only, dir, "write-only");

        let all = 1000 + 7000 + 5 + 20 + 300 + 40000;
        assert_eq!(store.get_recursive_sizes(&[dir]).unwrap()[&dir], all);

        let seen = |uid: u32| store.get_recursive_sizes_visible_to(&[dir, sub], uid).unwrap();
        // 10002: its own file, the ACL grant and the `*` grant. Not the
        // others' files, and not a Write that carries no Read.
        let reader = seen(10002);
        assert_eq!(reader[&dir], 5 + 20 + 300);
        assert_eq!(reader[&sub], 5 + 300);
        // The owner sees what it owns (not the reader's file), and `*` still
        // reaches a stranger.
        assert_eq!(seen(10001)[&dir], all - 5, "all but the reader's own file");
        assert_eq!(seen(10003)[&dir], 300);
        // Nothing visible is an absent key, which the caller reads as 0.
        assert_eq!(seen(10003).get(&sub), Some(&300));
        assert_eq!(store.get_recursive_sizes_visible_to(&[dir], 14242).unwrap()[&dir], 300);
    }

    #[test]
    fn read_connection_sees_committed_writes_on_disk_db() {
        let dir = std::env::temp_dir().join(format!(
            "metadata-store-read-conn-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("metadata.db");
        let store = TreeStore::new(Arc::new(Database::open(&path, &crate::stores::db::METADATA).unwrap())).unwrap();
        let mut inode = create_test_inode(40);
        inode.file_uuid = "uuid-40".to_string();
        store.save_inode(Arc::new(inode)).unwrap();
        assert!(store.get_inode(40).unwrap().is_some());
        assert_eq!(store.get_inode_by_uuid("uuid-40").unwrap().unwrap().id, 40);
        store.remove_inode(40).unwrap();
        assert!(store.get_inode(40).unwrap().is_none());
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }



    /// SR-12: who wrote an inode's content is kept apart from its owner, and
    /// a later save of the whole row does not drop it.
    #[test]
    fn the_content_writer_is_recorded_and_survives_a_save() {
        let store = store();
        let file = add(&store, create_test_inode(2), ROOT_INODE, "a.txt");
        assert_eq!(store.get_content_writer(file).unwrap(), None);
        store.note_content_writer(file, 2002).unwrap();
        assert_eq!(store.get_content_writer(file).unwrap(), Some(2002));
        let inode = store.get_inode(file).unwrap().unwrap();
        store.save_inode(inode).unwrap();
        assert_eq!(store.get_content_writer(file).unwrap(), Some(2002));
        store.note_content_writer(file, 2003).unwrap();
        assert_eq!(store.get_content_writer(file).unwrap(), Some(2003));
        assert_eq!(store.get_content_writer(999).unwrap(), None);
    }


    #[test]
    fn listing_a_directory_loads_children_in_bulk() {
        let store = store();
        let dir = add(&store, create_test_dir(2), ROOT_INODE, "d");
        for i in 0..50u64 {
            add(&store, create_test_inode(100 + i), dir, &format!("f{i:02}"));
        }
        let children = store.get_children_metadata(dir).unwrap();
        assert_eq!(children.len(), 50);
        assert_eq!(children[0].name, "f00");
        assert_eq!(children[49].name, "f49");
    }
}
