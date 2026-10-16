use crate::common::inode::{Acl, Inode};
use serde::{Deserialize, Serialize};

pub const ROOT_INODE: u64 = 1;

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Share {
    pub token: String,
    /// Shared subtree root; `None` for photo-album shares.
    pub inode_id: Option<u64>,
    pub password_hash: Option<String>,
    pub expires_at: Option<u64>, // UNIX timestamp in seconds
    pub created_at: u64,
    pub created_by: u32,
    #[serde(default)]
    pub allow_write: bool,
    #[serde(default)]
    pub allow_photo_mode: bool,
    /// When present, this share exposes the owner's photo album instead of
    /// an inode subtree (exactly one of the two is set).
    #[serde(default)]
    pub photo_album_id: Option<i64>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct PublishedPage {
    pub slug: String,
    pub inode_id: u64,
    pub is_dir: bool,
    pub owner_uid: u32,
    pub password_hash: Option<String>,
    pub expires_at: Option<u64>,
}

/// One name inside a directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirEntry {
    pub name: String,
    pub ino: u64,
}

/// What `unlink_child_if` did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnlinkOutcome {
    /// The name is gone. `last_name` is whether no other name points at the
    /// inode any more, counted in the step that removed the name: the caller
    /// removes the inode (and its data) only then.
    Removed { last_name: bool },
    /// `name` is missing, or points at another inode than the caller
    /// authorized. Nothing changed.
    NameChanged,
    /// The inode is a directory that has entries. Nothing changed.
    NotEmpty,
}

/// What `remove_empty_directory` did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RemoveDirOutcome {
    /// The name and the directory are gone.
    Removed,
    /// `name` is missing, or points at another inode than the caller
    /// authorized. Nothing changed.
    NameChanged,
    /// The inode is not a directory. Nothing changed.
    NotADirectory,
    /// The directory has entries. Nothing changed.
    NotEmpty,
}

/// The name a `rename_entry_if` put out of the way.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ReplacedName {
    pub ino: u64,
    /// As in [`UnlinkOutcome::Removed`]; always true for a directory. False
    /// for a backend that replaced the name in the move itself (a local file
    /// system): what it kept of the entry is gone already, and the caller
    /// removes nothing.
    pub last_name: bool,
}

/// What `rename_entry_if` did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenameOutcome {
    Renamed { replaced: Option<ReplacedName> },
    /// The old name is missing, or points at another inode than the caller
    /// authorized. Nothing changed.
    NameChanged,
    /// The new name is held by something the caller did not say it replaces.
    /// Nothing changed.
    TargetTaken,
    /// The directory the caller meant to replace has entries. Nothing changed.
    TargetNotEmpty,
    /// A folder moved there would put a folder of its tree at a path longer
    /// than [`crate::common::names::MAX_PATH_BYTES`] (SE-54). Nothing changed.
    PathTooLong,
}

/// A file somewhere below a directory, as `list_descendant_files` reports it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DescendantFile {
    pub ino: u64,
    /// Absolute virtual path (one of them, for a hard-linked file).
    pub path: String,
    pub file_uuid: Option<String>,
    /// Inline (no fetchable content) — the RAG pipelines skip these.
    pub inline: bool,
}

/// One row of `rag_index_state`: how a blob was last indexed and what the
/// inode looked like at that moment.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct RagIndexState {
    pub status: String,
    pub indexed_size: u64,
    pub indexed_mtime_ns: i64,
}

/// `path` below the folder path `dir_path`, with no leading `/`: `None` when
/// it is not below it (the folder itself, a sibling whose name only begins the
/// same way, or a path elsewhere).
pub fn strip_dir_prefix(path: &str, dir_path: &str) -> Option<String> {
    let dir_path = dir_path.trim_end_matches('/');
    let below = if dir_path.is_empty() {
        path.strip_prefix('/')?
    } else {
        path.strip_prefix(dir_path)?.strip_prefix('/')?
    };
    (!below.is_empty()).then(|| below.to_string())
}

/// Whether the index's points for `inode`'s blob were made from the bytes it
/// has now: the last run that wrote them (`ok` or `partial`) read this size
/// and mtime. Anything else (written since, a run that failed, nothing
/// recorded) and the points may hold text the owner has since overwritten.
/// The old points stay until a new run succeeds, which with AI processing off
/// or a run that keeps failing is never, so search and the summary leave them
/// out (security-review-fixes-2026-10-06.md SR-76).
pub fn rag_index_is_current(metadata: &crate::storage::tree::TreeStore, inode: &Inode) -> bool {
    let Some(uuid) = inode.file_uuid.as_deref() else {
        return false;
    };
    let Ok(Some(state)) = metadata.get_rag_index_state(uuid) else {
        return false;
    };
    let mtime_ns = inode
        .mtime
        .duration_since(std::time::UNIX_EPOCH)
        .map(|since| since.as_nanos() as i64)
        .unwrap_or(0);
    matches!(state.status.as_str(), "ok" | "partial")
        && state.indexed_size == inode.size
        && state.indexed_mtime_ns == mtime_ns
}

/// The columns of one inode to change, and only those: every column left
/// `None` keeps whatever the row holds at the moment of the write. Writing a
/// whole `Inode` read earlier put back, from that stale copy, whatever other
/// writers had changed in between — a revoked ACL, a newer size (PA-86).
#[derive(Debug, Clone, Default)]
pub struct InodeUpdate {
    pub size: Option<u64>,
    pub mode: Option<u32>,
    pub owner_uid: Option<u32>,
    pub owner_gid: Option<u32>,
    pub atime: Option<std::time::SystemTime>,
    pub mtime: Option<std::time::SystemTime>,
    pub ctime: Option<std::time::SystemTime>,
    pub crtime: Option<std::time::SystemTime>,
    /// Replaces the whole ACL (entries and the inherit flags).
    pub acl: Option<Acl>,
    /// Extended attributes to set; the others stay.
    pub set_xattrs: Vec<(String, Vec<u8>)>,
    /// Extended attributes to remove; the others stay.
    pub remove_xattrs: Vec<String>,
    /// New content location: the blob, or the inline pattern (both are
    /// written, one of them `None`).
    pub content: Option<InodeContent>,
}

/// Where an inode's bytes are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InodeContent {
    pub file_uuid: Option<String>,
    pub inline_pattern: Option<u8>,
}

impl InodeUpdate {
    /// Size, mtime and ctime, as a write of new content changes them.
    pub fn content_written(size: Option<u64>, at: std::time::SystemTime) -> Self {
        Self {
            size,
            mtime: Some(at),
            ctime: Some(at),
            ..Self::default()
        }
    }

    /// The xattr changes that turn `before` into `after`.
    pub fn xattrs_between(before: &Inode, after: &Inode) -> Self {
        let set_xattrs = after
            .xattrs
            .iter()
            .filter(|(name, value)| before.xattrs.get(*name) != Some(*value))
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect();
        let remove_xattrs = before
            .xattrs
            .keys()
            .filter(|name| !after.xattrs.contains_key(*name))
            .cloned()
            .collect();
        Self { set_xattrs, remove_xattrs, ..Self::default() }
    }

    /// Applies the update to a copy of the inode (for stores without
    /// columns to update one by one).
    pub fn apply_to(&self, inode: &mut Inode) {
        if let Some(size) = self.size {
            inode.size = size;
        }
        if let Some(mode) = self.mode {
            inode.mode = mode;
        }
        if let Some(uid) = self.owner_uid {
            inode.owner_uid = uid;
        }
        if let Some(gid) = self.owner_gid {
            inode.owner_gid = gid;
        }
        if let Some(atime) = self.atime {
            inode.atime = atime;
        }
        if let Some(mtime) = self.mtime {
            inode.mtime = mtime;
        }
        if let Some(ctime) = self.ctime {
            inode.ctime = ctime;
        }
        if let Some(crtime) = self.crtime {
            inode.crtime = crtime;
        }
        if let Some(acl) = &self.acl {
            inode.acl = acl.clone();
        }
        for (name, value) in &self.set_xattrs {
            inode.xattrs.insert(name.clone(), value.clone());
        }
        for name in &self.remove_xattrs {
            inode.xattrs.remove(name);
        }
        if let Some(content) = &self.content {
            inode.file_uuid = content.file_uuid.clone();
            inode.inline_pattern = content.inline_pattern;
        }
    }
}

/// Abstract interface for metadata storage
#[cfg(test)]
mod save_inode_sites {
    use crate::common::source_scan::{production_lines, rust_sources};

    /// PA-86: an existing inode is changed with `update_inode`; `save_inode`
    /// writes whole rows and stays for making inodes (and in the stores that
    /// implement it). A new call elsewhere is most likely a read-modify-write
    /// that undoes other writers' changes.
    #[test]
    fn save_inode_is_only_called_where_inodes_are_made() {
        const ALLOWED: &[&str] = &[
            // The tree, and the native store making a new inode.
            "src/storage/tree.rs",
            "src/storage/native.rs",
            "src/api/test_support.rs",
        ];
        // Built at runtime so this test's own source does not match.
        let needle = format!(".{}(", "save_inode");
        let mut hits = Vec::new();
        for (rel, path) in rust_sources() {
            if ALLOWED.contains(&rel.as_str()) {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for (n, line) in production_lines(&text) {
                if line.contains(needle.as_str()) {
                    hits.push(format!("{rel}:{}", n + 1));
                }
            }
        }
        assert!(hits.is_empty(), "change existing inodes with update_inode, not save_inode: {hits:?}");
    }
    /// SE-19: a name is taken out, or moved, by an inode the caller
    /// authorized (`unlink_child_if`, `remove_empty_directory`,
    /// `rename_entry_if`), not by the name alone: the name can point at
    /// something else by the time it is acted on. The by-name forms stay for
    /// the stores that implement the others on top of them.
    #[test]
    fn names_are_taken_out_and_moved_only_as_an_authorized_inode() {
        const ALLOWED: &[&str] = &[
            "src/storage/tree.rs",
        ];
        // Built at runtime so this test's own source does not match.
        let needles = [format!(".{}(", "unlink_child"), format!(".{}(", "rename_entry")];
        let mut hits = Vec::new();
        for (rel, path) in rust_sources() {
            if ALLOWED.contains(&rel.as_str()) {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for (n, line) in production_lines(&text) {
                if needles.iter().any(|needle| line.contains(needle.as_str())) {
                    hits.push(format!("{rel}:{}", n + 1));
                }
            }
        }
        assert!(
            hits.is_empty(),
            "use unlink_child_if / remove_empty_directory / rename_entry_if with the authorized inode: {hits:?}"
        );
    }
}
