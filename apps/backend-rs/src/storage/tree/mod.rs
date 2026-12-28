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
use crate::stores::db::{CachedSql, Database};
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Transaction};
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

mod attributes;
pub use attributes::ContentChange;
mod entries;
mod inodes;
mod mounts;
mod names;
mod numbers;
mod paths;
mod recent;
mod rows;
mod sizes;
mod visibility;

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
    recent: recent::Recent,
    /// Inode numbers taken from the sequence and not given out yet
    /// ([`Self::next_inode`]).
    numbers: parking_lot::Mutex<std::ops::Range<u64>>,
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
            recent: Default::default(),
            numbers: Default::default(),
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
        let mut numbers = self.numbers.lock();
        *numbers = 0..0;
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


/// What a mount's source last said about one of its inodes
/// (`external_entries`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExternalEntry {
    pub ino: u64,
    pub mount_id: u64,
    pub key: String,
    pub version: String,
}

/// An entry of an external mount's folder with what its source last said of
/// it (none before the first comparison).
#[derive(Debug, Clone, PartialEq)]
pub struct KnownChild {
    pub name: String,
    pub ino: u64,
    pub kind: FileKind,
    pub key: Option<String>,
    pub version: Option<String>,
}

impl KnownChild {
    /// Whether `found`, what the source has under the name now, is what was
    /// recorded: the same entry with the same content.
    pub fn is_still(&self, found: &crate::storage::sources::SourceEntry) -> bool {
        self.kind == found.kind
            && self.key.as_deref() == Some(found.key.as_str())
            && self.version.as_deref() == Some(found.version.as_str())
    }
}

#[cfg(test)]
mod tests;
