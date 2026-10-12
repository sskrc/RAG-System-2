use crate::common::inode::{Acl, Inode};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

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
/// out (security-review-2026-10-06.md SR-76).
pub fn rag_index_is_current(metadata: &dyn MetadataStore, inode: &Inode) -> bool {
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
pub trait MetadataStore: Send + Sync {
    fn get_inode(
        &self,
        ino: u64,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>>;
    fn get_inode_by_uuid(
        &self,
        uuid: &str,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>>;
    /// Write the inode's own row (attributes, ACL, xattrs). The tree position
    /// (`parent_id`/`name`) and `nlink` are derived fields and are not written;
    /// use `link_child` / `unlink_child` / `rename_entry` for those.
    fn save_inode(&self, inode: Arc<Inode>)
        -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    /// Changes the given columns of `ino`, and only those (PA-86). This is
    /// how an existing inode is changed; `save_inode` is for new ones.
    /// Returns whether the inode exists. The default reads, applies and
    /// saves, for stores whose `save_inode` has no columns to lose.
    fn update_inode(
        &self,
        ino: u64,
        update: &InodeUpdate,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let Some(inode) = self.get_inode(ino)? else {
            return Ok(false);
        };
        let mut inode = (*inode).clone();
        update.apply_to(&mut inode);
        self.save_inode(Arc::new(inode))?;
        Ok(true)
    }
    fn remove_inode(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    // --- Directory tree -------------------------------------------------

    /// Resolve `name` inside directory `parent`.
    fn lookup(
        &self,
        parent: u64,
        name: &str,
    ) -> Result<Option<u64>, Box<dyn std::error::Error + Send + Sync>>;

    /// Every entry of directory `parent`, sorted by name.
    fn readdir(
        &self,
        parent: u64,
    ) -> Result<Vec<DirEntry>, Box<dyn std::error::Error + Send + Sync>>;

    /// Add the entry `parent/name -> child` and touch the parent's
    /// mtime/ctime. Fails if `name` already exists in `parent`.
    fn link_child(
        &self,
        parent: u64,
        name: &str,
        child: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    /// `link_child` for an inode that has a name already: FUSE's `link`, which
    /// adds a second name to what the caller found by an earlier lookup.
    /// Returns false, and adds nothing, when the inode has no name by now:
    /// the last one went out (SE-19) and the inode is being removed, and the
    /// removal would cascade the new name away with the row and take the
    /// bytes with it. The check and the new name are one step, as the count
    /// `unlink_child_if` makes of the last name is, so one of them comes
    /// first: the name is counted (and the inode kept), or this finds none.
    ///
    /// The default adds the name without the check: for stores whose inode
    /// is the entry itself (a local file system).
    fn link_existing_child(
        &self,
        parent: u64,
        name: &str,
        child: u64,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        self.link_child(parent, name, child)?;
        Ok(true)
    }

    /// Whether `rename_entry` can move an entry from `old_parent` into
    /// `new_parent` (the routing store says no across backends). Asked before
    /// anything is deleted: a rename that replaced its target first and only
    /// then found it could not move lost the target (PA-66).
    fn can_rename_between(&self, _old_parent: u64, _new_parent: u64) -> bool {
        true
    }

    /// Inodes other than the root that no directory entry names: what a
    /// crash leaves of a file that was open when its last name went (PA-69),
    /// or of a create cut off between its two steps (before PA-78). The
    /// default knows of none.
    fn list_nameless_inodes(&self) -> Result<Vec<u64>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(Vec::new())
    }

    /// Remove every nameless inode and its data, returning how many. Run once
    /// at startup, before anything is served: nothing can have one open then,
    /// and no create is half way.
    fn remove_nameless_inodes(&self) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        Ok(0)
    }

    /// Save the new `inode` and link it as `parent/name` in one step: if the
    /// name was taken meanwhile, nothing is left behind. `import_file`,
    /// mkdir and FUSE's create saved the inode (and wrote its blob) first and
    /// linked it last, so losing that race left an unreachable inode (PA-78).
    /// The default runs the two in turn and undoes the save on failure;
    /// SQLite does both in one transaction.
    fn create_linked_inode(
        &self,
        inode: Arc<Inode>,
        parent: u64,
        name: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if self.lookup(parent, name)?.is_some() {
            return Err(format!("'{name}' already exists in directory {parent}").into());
        }
        let ino = inode.id;
        self.save_inode(inode)?;
        if let Err(error) = self.link_child(parent, name, ino) {
            let _ = self.remove_inode(ino);
            return Err(error);
        }
        Ok(())
    }

    /// Remove the entry `parent/name`, touch the parent, and return the child
    /// it pointed at. The child inode itself is left in place (see
    /// `remove_inode`).
    fn unlink_child(
        &self,
        parent: u64,
        name: &str,
    ) -> Result<Option<u64>, Box<dyn std::error::Error + Send + Sync>>;

    /// Move the entry `old_parent/old_name` to `new_parent/new_name`, touching
    /// both parents and the moved inode's ctime. Fails if the target name
    /// exists; callers replace by unlinking the target first.
    fn rename_entry(
        &self,
        old_parent: u64,
        old_name: &str,
        new_parent: u64,
        new_name: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    /// `unlink_child` for a caller that authorized `expected`, not whatever
    /// the name points at by now (SE-19): the authorization read the name in
    /// one step and the removal acts in another, and a move in between
    /// (the Web, WebDAV, the AI chat, another FUSE thread) can put a
    /// different inode under it. Removes the name only if it still points at
    /// `expected`, and reports whether that was the inode's last name, both
    /// in one step. A name that does not match changes nothing.
    ///
    /// A directory is removed with `remove_empty_directory`; this refuses one
    /// that has entries.
    ///
    /// The default checks and removes in turn: for stores that have no
    /// transaction to put them in (a local file system, Drive). SQLite does
    /// both in one.
    fn unlink_child_if(
        &self,
        parent: u64,
        name: &str,
        expected: u64,
    ) -> Result<UnlinkOutcome, Box<dyn std::error::Error + Send + Sync>> {
        if self.lookup(parent, name)? != Some(expected) {
            return Ok(UnlinkOutcome::NameChanged);
        }
        let Some(inode) = self.get_inode(expected)? else {
            return Ok(UnlinkOutcome::NameChanged);
        };
        if inode.kind == crate::common::inode::FileKind::Directory
            && !self.readdir(expected)?.is_empty()
        {
            return Ok(UnlinkOutcome::NotEmpty);
        }
        self.unlink_child(parent, name)?;
        Ok(UnlinkOutcome::Removed {
            last_name: inode.kind == crate::common::inode::FileKind::Directory || inode.nlink <= 1,
        })
    }

    /// Remove the directory `expected`, named `parent/name`, if the name still
    /// points at it and it is still empty: the three checks and the removal
    /// of the name and the directory's row in one step (SE-19, SE-21). An
    /// entry that arrives after a separate emptiness check is cascaded away
    /// with the row, and its inode is left nameless.
    ///
    /// The default checks and removes in turn.
    fn remove_empty_directory(
        &self,
        parent: u64,
        name: &str,
        expected: u64,
    ) -> Result<RemoveDirOutcome, Box<dyn std::error::Error + Send + Sync>> {
        if self.lookup(parent, name)? != Some(expected) {
            return Ok(RemoveDirOutcome::NameChanged);
        }
        match self.get_inode(expected)? {
            Some(inode) if inode.kind == crate::common::inode::FileKind::Directory => {}
            Some(_) => return Ok(RemoveDirOutcome::NotADirectory),
            None => return Ok(RemoveDirOutcome::NameChanged),
        }
        if !self.readdir(expected)?.is_empty() {
            return Ok(RemoveDirOutcome::NotEmpty);
        }
        self.unlink_child(parent, name)?;
        self.remove_inode(expected)?;
        Ok(RemoveDirOutcome::Removed)
    }

    /// Whether `remove_empty_directory` took the directory itself away with
    /// its name, so that the caller has no `remove_inode_data` to call for it
    /// (SE-21). False where the data goes in that call (Drive) or there is
    /// none (SQLite: the row goes with the name).
    fn removes_directory_with_its_name(&self, _ino: u64) -> bool {
        false
    }

    /// `rename_entry` for a caller that authorized `expected` under
    /// `old_parent/old_name` (SE-19; see `unlink_child_if`). The old name
    /// must still point at `expected`.
    ///
    /// `replaces` is the inode the caller authorized to be put out of
    /// `new_parent/new_name` (what a rename over an existing name does); the
    /// name is replaced only if it still points at it, in the same step as the
    /// move. A directory is replaced only while it is empty. With `None` the
    /// new name must be free. Anything else changes nothing.
    ///
    /// The default checks, replaces and moves in turn.
    fn rename_entry_if(
        &self,
        old_parent: u64,
        old_name: &str,
        expected: u64,
        new_parent: u64,
        new_name: &str,
        replaces: Option<u64>,
    ) -> Result<RenameOutcome, Box<dyn std::error::Error + Send + Sync>> {
        if self.lookup(old_parent, old_name)? != Some(expected) {
            return Ok(RenameOutcome::NameChanged);
        }
        if old_parent == new_parent && old_name == new_name {
            return Ok(RenameOutcome::Renamed { replaced: None });
        }
        let mut replaced = None;
        if let Some(target) = self.lookup(new_parent, new_name)? {
            if replaces != Some(target) {
                return Ok(RenameOutcome::TargetTaken);
            }
            if target == expected {
                // Two names of one inode: nothing to do.
                return Ok(RenameOutcome::Renamed { replaced: None });
            }
            let is_directory = matches!(
                self.get_inode(target)?,
                Some(inode) if inode.kind == crate::common::inode::FileKind::Directory
            );
            replaced = if is_directory {
                match self.remove_empty_directory(new_parent, new_name, target)? {
                    RemoveDirOutcome::Removed => Some(ReplacedName { ino: target, last_name: true }),
                    RemoveDirOutcome::NotEmpty => return Ok(RenameOutcome::TargetNotEmpty),
                    _ => return Ok(RenameOutcome::TargetTaken),
                }
            } else {
                match self.unlink_child_if(new_parent, new_name, target)? {
                    UnlinkOutcome::Removed { last_name } => Some(ReplacedName { ino: target, last_name }),
                    UnlinkOutcome::NotEmpty => return Ok(RenameOutcome::TargetNotEmpty),
                    UnlinkOutcome::NameChanged => return Ok(RenameOutcome::TargetTaken),
                }
            };
        }
        self.rename_entry(old_parent, old_name, new_parent, new_name)?;
        Ok(RenameOutcome::Renamed { replaced })
    }

    /// Absolute virtual path of `ino` ("/" for the root). A hard-linked file
    /// reports its first path.
    fn get_path(&self, ino: u64) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        let mut parts = Vec::new();
        let mut current = ino;
        let mut guard = 0usize;
        while current != ROOT_INODE {
            let Some(inode) = self.get_inode(current)? else {
                return Ok(None);
            };
            if inode.parent_id == 0 || inode.parent_id == current {
                return Ok(None);
            }
            parts.push(inode.name.clone());
            current = inode.parent_id;
            guard += 1;
            if guard > 4096 {
                return Err("path resolution loop".into());
            }
        }
        parts.reverse();
        Ok(Some(if parts.is_empty() {
            "/".to_string()
        } else {
            format!("/{}", parts.join("/"))
        }))
    }

    /// The path of `ino` below the folder `dir_ino`, with no leading `/`, from
    /// the first of its names that is below that folder. `Ok(None)` when none
    /// is: a hard-linked file with names in other folders is not "in" the
    /// folder by those (SE-6). A name is the file's own name or one of a
    /// folder above it; `ino == dir_ino` is not below itself.
    ///
    /// The default asks [`Self::get_path`], which has one path per inode: a
    /// backend that keeps several names for an inode overrides it.
    fn get_path_below(
        &self,
        ino: u64,
        dir_ino: u64,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        let (Some(path), Some(dir_path)) = (self.get_path(ino)?, self.get_path(dir_ino)?) else {
            return Ok(None);
        };
        Ok(strip_dir_prefix(&path, &dir_path))
    }

    /// How many bytes the longest chain of folder names below the folder
    /// `ino` takes, each with its `/` (0 for a folder with no folder in it):
    /// what a copy of the tree adds to the path it is put at
    /// ([`crate::common::names::ensure_tree_fits`], SE-54). Only the folders
    /// `visible` accepts are walked into, the ones a copy makes. A work list,
    /// not a recursion, and the walk stops as soon as the chain is longer
    /// than `limit` (the answer is then only "more than `limit`"), so a
    /// loop in a damaged tree ends too.
    fn folder_chain_below(
        &self,
        ino: u64,
        limit: usize,
        visible: &dyn Fn(&Inode) -> bool,
    ) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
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
                if child.kind != crate::common::inode::FileKind::Directory || !visible(&child) {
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

    // --- Descendant visibility ------------------------------------------
    //
    // A user who may read some file deep in a tree must be able to traverse
    // the directories above it ("ghost traversal"). The store keeps, per
    // directory, the set of principals that can see something below it.

    /// Whether `uid` may see `ino` because a descendant is directly visible
    /// to them. Backends without a visibility index return `false`.
    fn is_visible_via_descendants(
        &self,
        _ino: u64,
        _uid: u32,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        Ok(false)
    }

    /// [`Self::is_visible_via_descendants`] counting only what names `uid`
    /// itself, not `*`: for a caller the ACL's `*` does not speak for (a
    /// local account on the mount, security-review-2026-10-06.md SR-61).
    fn is_visible_via_descendants_named(
        &self,
        _ino: u64,
        _uid: u32,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        Ok(false)
    }

    /// Recompute the descendant-visibility sets of `from` and its ancestors
    /// after a change below `from` (create, delete, move, ACL edit). Returns
    /// `(ino, parent_ino)` for every directory whose set changed so callers
    /// can broadcast `AclUpdated`.
    fn refresh_visibility(
        &self,
        _from: u64,
    ) -> Result<Vec<(u64, u64)>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(Vec::new())
    }

    /// [`Self::refresh_visibility`] for a change to `ino` itself (its ACL or
    /// owner): every directory `ino` is named in is computed anew, not only
    /// the one `Inode::parent_id` names. A hard-linked file has a parent per
    /// name, and the others kept the principal whose Read was taken away
    /// (security-review-2026-10-10.md SD-55). A store that keeps no index
    /// has nothing to refresh.
    fn refresh_visibility_above(
        &self,
        _ino: u64,
    ) -> Result<Vec<(u64, u64)>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(Vec::new())
    }

    /// Rebuild the whole descendant-visibility index from scratch.
    fn rebuild_visibility(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    // --- Who wrote the content -----------------------------------------------
    //
    // The owner is not always the author: a file anyone with Write may
    // overwrite, a file created in an `inherit_owner` folder, an anonymous
    // upload to a share all belong to someone else. A reference written in
    // the file (`../private/a.txt` in an HTML page) has to be readable by its
    // author too, so the store keeps who last wrote the content
    // (security-review-2026-10-06.md SR-12). A store without the column
    // records nothing, and the owner stands in.

    /// Who last wrote `ino`'s content; `None` when nobody was recorded.
    fn get_content_writer(
        &self,
        _ino: u64,
    ) -> Result<Option<u32>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(None)
    }

    /// Record `uid` as the last to write `ino`'s content. Called by every
    /// entrance that writes content: the Web's PUT, uploads, WebDAV, WOPI,
    /// the collaborative editor, the AI chat, copies, and FUSE's writes (and
    /// a truncating open, not an open that writes nothing: SE-18). Writes only
    /// when the recorded uid changes.
    fn note_content_writer(
        &self,
        _ino: u64,
        _uid: u32,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    // --- Extracted ("rich") metadata ---------------------------------------
    //
    // A JSON document produced by the metadata extractor (archive listings,
    // document properties, ...). It is read on demand, never as part of a
    // directory listing, so it lives in its own table.

    fn get_rich_metadata(
        &self,
        _ino: u64,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(None)
    }

    fn set_rich_metadata(
        &self,
        _ino: u64,
        _json: Option<String>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }
    fn next_inode(&self) -> Result<u64, Box<dyn std::error::Error + Send + Sync>>;
    fn next_inode_for_parent(
        &self,
        _parent: u64,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        self.next_inode()
    }

    fn import_file(
        &self,
        _parent: u64,
        _name: &str,
        _source_path: &std::path::Path,
        _owner_uid: u32,
        _owner_gid: u32,
        _mode: u32,
        _acl: Acl,
        _rich_metadata: Option<String>,
    ) -> Result<Arc<Inode>, Box<dyn std::error::Error + Send + Sync>> {
        Err("Metadata store does not support backend-aware file import".into())
    }

    /// [`Self::import_file`] for a file the caller is done with — an upload's
    /// temp file. A backend on the same filesystem may move it in rather than
    /// copy it (PA-201); either way the caller removes whatever is left at
    /// `source_path` afterwards. Never for a file that must stay (another
    /// blob, an attachment, a sandbox's output).
    fn import_temp_file(
        &self,
        parent: u64,
        name: &str,
        source_path: &std::path::Path,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
        rich_metadata: Option<String>,
    ) -> Result<Arc<Inode>, Box<dyn std::error::Error + Send + Sync>> {
        self.import_file(parent, name, source_path, owner_uid, owner_gid, mode, acl, rich_metadata)
    }

    fn replace_file_contents(
        &self,
        _ino: u64,
        _content: &[u8],
    ) -> Result<Arc<Inode>, Box<dyn std::error::Error + Send + Sync>> {
        Err("Metadata store does not support backend-aware file content replacement".into())
    }

    /// [`Self::replace_file_contents`] from a file on disk (PA-46).
    fn replace_file_contents_from_file(
        &self,
        _ino: u64,
        _source: &std::path::Path,
    ) -> Result<Arc<Inode>, Box<dyn std::error::Error + Send + Sync>> {
        Err("Metadata store does not support backend-aware file content replacement".into())
    }

    fn create_directory(
        &self,
        _parent: u64,
        _name: &str,
        _owner_uid: u32,
        _owner_gid: u32,
        _mode: u32,
        _acl: Acl,
    ) -> Result<Arc<Inode>, Box<dyn std::error::Error + Send + Sync>> {
        Err("Metadata store does not support backend-aware directory creation".into())
    }

    fn remove_inode_data(&self, _ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    // For transactional/bulk/saving - primarily for JSON impl
    fn save_metadata(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    // Set next inode manually (for initializing root)
    fn set_next_inode(&self, next: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    /// Blob ids in ascending order, `limit` at a time, starting after
    /// `start_after`. Lets the mirror rebuild worker walk every stored object.
    fn list_blob_ids(
        &self,
        start_after: Option<String>,
        limit: usize,
    ) -> Result<Vec<String>, Box<dyn std::error::Error + Send + Sync>>;

    // --- RAG index bookkeeping ------------------------------------------
    //
    // Written when a `rag_index` task finishes and read by the reconcile
    // worker, which is the only thing that notices a file whose indexing
    // event was dropped by the lossy event bus.
    //
    // Only the SQLite store keeps this: the table lives in the same database
    // as `inodes` because the reconcile query is a join against it. The
    // pass-through backends (local FS, Google Drive) inherit these no-ops, so
    // a deployment on one of them simply has no reconcile coverage.

    /// Record how `blob_id` was indexed. `status` is `"ok"` or `"failed"`;
    /// `size` / `mtime_ns` are the inode's at the time, so a later write
    /// makes the entry stale.
    fn record_rag_index_state(
        &self,
        blob_id: &str,
        status: &str,
        size: u64,
        mtime_ns: i64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let _ = (blob_id, status, size, mtime_ns);
        Ok(())
    }

    /// Forget `blob_id` (its vectors were deleted, or the blob is gone).
    fn clear_rag_index_state(
        &self,
        blob_id: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let _ = blob_id;
        Ok(())
    }

    /// Every file below directory `dir_ino`, any depth, at most `limit` rows,
    /// from the materialised `inode_paths` table in one query. `Ok(None)`
    /// means this store cannot answer (the directory is not its own, or the
    /// backend has no path table) and the caller should walk the tree.
    /// Renaming or re-ACLing a directory used to `readdir` + `get_inode`
    /// every descendant (efficiency-fixes-2026-09-19.md 段 6).
    fn list_descendant_files(
        &self,
        dir_ino: u64,
        limit: usize,
    ) -> Result<Option<Vec<DescendantFile>>, Box<dyn std::error::Error + Send + Sync>> {
        let _ = (dir_ino, limit);
        Ok(None)
    }

    /// What was recorded for `blob_id`, if anything. Served to the index
    /// worker with the file's metadata so a task whose file is unchanged since
    /// the last successful run can complete without touching the models
    /// (efficiency-fixes-2026-09-19.md 段 1).
    fn get_rag_index_state(
        &self,
        blob_id: &str,
    ) -> Result<Option<RagIndexState>, Box<dyn std::error::Error + Send + Sync>> {
        let _ = blob_id;
        Ok(None)
    }

    /// Files whose content has never been indexed, or was indexed before its
    /// current bytes. `modified_before_ns` excludes files written moments ago,
    /// whose indexing task is most likely still in flight.
    ///
    /// Each entry is `(ino, had_state)`. `had_state == false` means we have no
    /// record either way — which is every file in a deployment that predates
    /// the table — and the caller is expected to ask the vector store before
    /// concluding the file needs indexing. `true` means we recorded an index
    /// and the content has changed since, so it definitely does.
    fn list_rag_stale_inos(
        &self,
        modified_before_ns: i64,
        limit: usize,
    ) -> Result<Vec<(u64, bool)>, Box<dyn std::error::Error + Send + Sync>> {
        let _ = (modified_before_ns, limit);
        Ok(Vec::new())
    }

    /// A page of regular-file inos greater than `after_ino`, ascending. Lets a
    /// background reconciler walk every file in bounded chunks without holding
    /// a cursor (or a read transaction) open between passes.
    fn list_file_inos_after(
        &self,
        after_ino: u64,
        limit: usize,
    ) -> Result<Vec<u64>, Box<dyn std::error::Error + Send + Sync>> {
        let _ = (after_ino, limit);
        Ok(Vec::new())
    }

    fn get_system_param(
        &self,
        key: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>>;

    fn set_system_param(
        &self,
        key: String,
        value: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    // Unified Logging
    fn log_audit(
        &self,
        entry: crate::common::audit::AuditEntry,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    /// The newest `limit` audit rows after `since_id`, only `uid`'s when it is
    /// given. The filter is the query's, so a caller limited to its own rows
    /// does not read everyone's to keep a few (security-review-2026-10-06.md
    /// SR-13).
    fn get_audit_logs(
        &self,
        limit: usize,
        since_id: Option<i64>,
        uid: Option<u32>,
    ) -> Result<Vec<crate::common::audit::AuditEntry>, Box<dyn std::error::Error + Send + Sync>>;

    // Bulk retrieval
    fn list_inodes(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>>;
    fn get_inodes(
        &self,
        inos: &[u64],
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        let mut results = Vec::new();
        for &ino in inos {
            if let Some(inode) = self.get_inode(ino)? {
                results.push(inode);
            }
        }
        Ok(results)
    }
    /// Inodes of every entry in `parent_ino`, in entry order, with
    /// `parent_id`/`name` set to that entry (so hard links list correctly).
    fn get_children_metadata(
        &self,
        parent_ino: u64,
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        let entries = self.readdir(parent_ino)?;
        let mut out = Vec::with_capacity(entries.len());
        for entry in entries {
            if let Some(inode) = self.get_inode(entry.ino)? {
                let mut inode = (*inode).clone();
                inode.parent_id = parent_ino;
                inode.name = entry.name;
                out.push(Arc::new(inode));
            }
        }
        Ok(out)
    }

    // Recursive size calculation
    fn get_recursive_size(&self, ino: u64)
        -> Result<u64, Box<dyn std::error::Error + Send + Sync>>;

    /// Recursive sizes for several directories at once.
    ///
    /// A directory listing needs one per subdirectory, and calling
    /// `get_recursive_size` in a loop walked each subtree in its own query
    /// (remaining.md W-2). The default falls back to that loop; a store that
    /// can answer them together overrides it.
    fn get_recursive_sizes(
        &self,
        inos: &[u64],
    ) -> Result<std::collections::HashMap<u64, u64>, Box<dyn std::error::Error + Send + Sync>> {
        let mut out = std::collections::HashMap::with_capacity(inos.len());
        for ino in inos {
            out.insert(*ino, self.get_recursive_size(*ino)?);
        }
        Ok(out)
    }

    /// [`Self::get_recursive_sizes`] counting only the files `uid` can see
    /// (what `check_visible` lets a file through for: its owner, an ACL Read
    /// for the uid or `*`, and the physical-storage bypass when
    /// `physical_storage_bypass`). A folder's size must not carry the total
    /// of files its viewer cannot read (security-review-2026-10-12.md
    /// SE-4). The default has no inode rows to judge by and so counts none;
    /// a store that answers `get_recursive_sizes` overrides it.
    fn get_recursive_sizes_visible_to(
        &self,
        inos: &[u64],
        uid: u32,
        physical_storage_bypass: bool,
    ) -> Result<std::collections::HashMap<u64, u64>, Box<dyn std::error::Error + Send + Sync>> {
        let _ = (uid, physical_storage_bypass);
        Ok(inos.iter().map(|ino| (*ino, 0)).collect())
    }

    // URL Sharing
    fn create_share(&self, share: Share) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn get_share(
        &self,
        token: &str,
    ) -> Result<Option<Share>, Box<dyn std::error::Error + Send + Sync>>;
    fn delete_share(&self, token: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn list_shares_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<Vec<Share>, Box<dyn std::error::Error + Send + Sync>>;
    fn list_all_shares(&self) -> Result<Vec<Share>, Box<dyn std::error::Error + Send + Sync>>;
    /// How many shares (of files, folders and albums) `uid` has made: what
    /// the cap on one user's shares counts.
    fn count_shares_created_by(&self, uid: u32) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        Ok(self.list_all_shares()?.iter().filter(|share| share.created_by == uid).count())
    }
    fn list_shares_for_photo_album(
        &self,
        album_id: i64,
    ) -> Result<Vec<Share>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(self
            .list_all_shares()?
            .into_iter()
            .filter(|share| share.photo_album_id == Some(album_id))
            .collect())
    }

    // Web Publishing
    fn upsert_page(
        &self,
        page: PublishedPage,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn get_page(
        &self,
        slug: &str,
    ) -> Result<Option<PublishedPage>, Box<dyn std::error::Error + Send + Sync>>;
    fn delete_page(&self, slug: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn list_pages(&self) -> Result<Vec<PublishedPage>, Box<dyn std::error::Error + Send + Sync>>;
    fn delete_pages_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    // Backend-specific path resolution
    fn get_local_path(&self, ino: u64) -> Option<std::path::PathBuf>;

    /// The regular file behind `ino` on a backend that keeps it on this
    /// host, opened for reading. Read this (`storage::local_read`) rather
    /// than open `get_local_path` again: a directory on the way swapped for
    /// a symlink between the check and the open sent root outside the
    /// backend's root (security-review-2026-10-06.md SR-91). The default
    /// opens that path, for a backend whose files sit where only root
    /// writes (the Drive cache); the fs backend opens beneath its root.
    fn open_local(&self, ino: u64) -> Option<std::fs::File> {
        let file = std::fs::File::open(self.get_local_path(ino)?).ok()?;
        file.metadata().ok()?.is_file().then_some(file)
    }

    fn get_storage_mode(&self) -> crate::common::inode::StorageMode {
        crate::common::inode::StorageMode::Object
    }

    fn get_storage_mode_ino(&self, _ino: u64) -> crate::common::inode::StorageMode {
        self.get_storage_mode()
    }
}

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
            // The trait's defaults (making an inode, and update_inode for
            // stores without columns) and the stores forwarding to one.
            "src/common/metadata.rs",
            "src/storage/routing_metadata_store.rs",
            "src/storage/object_storage_backend.rs",
            "src/stores/metadata_store_sqlite.rs",
            // The fs and gdrive backends keep no columns either: their
            // update_inode refuses an owner or ACL change and otherwise does
            // what the default does (security-review-2026-10-06.md SR-17).
            "src/storage/local_fs_backend.rs",
            "src/storage/google_drive_backend.rs",
            // COPY makes new inodes.
            "src/api/webdav.rs",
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
            "src/common/metadata.rs",
            "src/storage/routing_metadata_store.rs",
            "src/storage/object_storage_backend.rs",
            "src/stores/metadata_store_sqlite.rs",
            "src/storage/local_fs_backend.rs",
            "src/storage/google_drive_backend.rs",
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
