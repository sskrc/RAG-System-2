//! Who may see and change what: the rules every entrance asks, the API, the
//! file operations and the mount alike. An admin passes every check; for
//! anyone else, `common::acl` reads the owner, the mode and the ACL
//! (architecture-review-acl-2026-10-17.md).

use crate::common::acl::{self, Subject};
use crate::common::admin::AdminResolver;
use crate::common::fs_error::FsError;
use crate::common::inode::{FileKind, Inode, Permission};
use crate::storage::tree::TreeStore;
use std::sync::Arc;

/// The uid of a caller with no identity. An ACL's `*` does not speak for it
/// (SE-17): it is none of the app's users ([`Subject::of`]).
pub const NOBODY_UID: u32 = u32::MAX;

pub struct Policy {
    admins: Arc<AdminResolver>,
    metadata: Arc<TreeStore>,
}

impl Policy {
    pub fn new(admins: Arc<AdminResolver>, metadata: Arc<TreeStore>) -> Self {
        Self { admins, metadata }
    }

    pub fn is_admin(&self, uid: u32) -> bool {
        self.admins.is_admin(uid)
    }

    /// An admin, someone who reads it directly ([`acl::reads`]), or, for a
    /// folder, someone who reads something below it (ghost traversal).
    pub fn may_see(&self, inode: &Inode, uid: u32) -> bool {
        if self.is_admin(uid) || acl::reads(inode, Subject::of(uid)) {
            return true;
        }
        inode.kind == FileKind::Directory && self.metadata.is_visible_via_descendants(inode.id, uid).unwrap_or(false)
    }

    /// [`Self::may_see`] of a folder's children, keeping the ones `uid` sees
    /// in their order. The folders it reads nothing of directly are asked
    /// about what is below them together, in chunks, instead of a query each
    /// (explorer-huge-folders-2026-12-11.md). A failed query hides them, as
    /// [`Self::may_see`] does.
    pub fn visible_among(&self, inodes: Vec<Arc<Inode>>, uid: u32) -> Vec<Arc<Inode>> {
        if self.is_admin(uid) {
            return inodes;
        }
        let subject = Subject::of(uid);
        let through_below: Vec<u64> = inodes
            .iter()
            .filter(|inode| inode.kind == FileKind::Directory && !acl::reads(inode, subject))
            .map(|inode| inode.id)
            .collect();
        let below = if through_below.is_empty() {
            Default::default()
        } else {
            self.metadata.visible_via_descendants(&through_below, uid).unwrap_or_else(|error| {
                tracing::warn!(%error, "which folders are seen through what is below them could not be read");
                Default::default()
            })
        };
        inodes
            .into_iter()
            .filter(|inode| acl::reads(inode, subject) || below.contains(&inode.id))
            .collect()
    }

    /// For an inode [`Self::may_see`] passed: whether `uid` sees it only
    /// through something below it. Such a folder's ACL and attributes
    /// describe what the caller cannot read (security-review-fixes-2026-10-06.md SR-53).
    pub fn sees_only_through_descendants(&self, inode: &Inode, uid: u32) -> bool {
        !self.is_admin(uid) && !acl::reads(inode, Subject::of(uid))
    }

    /// An admin, or someone `inode` grants `permission` ([`acl::grants`]):
    /// the mount's open, search and attribute changes.
    pub fn grants(&self, inode: &Inode, uid: u32, permission: Permission) -> bool {
        self.is_admin(uid) || acl::grants(inode, Subject::of(uid), permission)
    }

    /// An admin, or someone who may write `inode` ([`acl::writes`]).
    pub fn may_write(&self, inode: &Inode, uid: u32) -> bool {
        self.is_admin(uid) || acl::writes(inode, Subject::of(uid))
    }

    /// Who may change an inode's extended attributes (the mount's `user.*`,
    /// WebDAV's dead properties), the file's metadata: an admin, its owner,
    /// or someone it grants Write (PA-27).
    pub fn may_change_xattrs(&self, inode: &Inode, uid: u32) -> bool {
        inode.owner_uid == uid || self.grants(inode, uid, Permission::Write)
    }

    /// Who may change an inode's ACL: an admin, its owner, or someone its ACL
    /// gives Admin. The Web's ACL change and the mount's `setxattr` /
    /// `removexattr("system.acl")` ask this (PA-27).
    pub fn may_change_acl(&self, inode: &Inode, uid: u32) -> bool {
        self.grants(inode, uid, Permission::Admin)
    }

    /// [`Self::may_write`] as an answer: [`FsError::NotFound`] for an inode
    /// `uid` cannot see, so the answer does not tell what exists
    /// (security-review-fixes-2026-10-06.md SR-54), and [`FsError::Denied`]
    /// for one it can. Write without Read (a drop box) is still Write.
    pub fn require_write(&self, inode: &Inode, uid: u32) -> Result<(), FsError> {
        if self.may_write(inode, uid) {
            Ok(())
        } else if self.may_see(inode, uid) {
            Err(FsError::Denied("Write access denied".to_string()))
        } else {
            Err(FsError::NotFound)
        }
    }

    /// Whether `uid` may take one name out of `parent`, as POSIX has it:
    /// Write and search (Execute) on the folder, and in a sticky one (1777)
    /// being its owner, the item's owner or an admin
    /// ([`FsError::NotPermitted`]). The Web asked for Write alone, the mount
    /// for both (AR-15); a folder shared as Read + Write searches.
    pub fn may_take_name_out(&self, parent: &Inode, child: &Inode, uid: u32) -> Result<(), FsError> {
        if !self.grants(parent, uid, Permission::Write) || !self.grants(parent, uid, Permission::Execute) {
            return Err(FsError::Denied("Write access denied on the parent directory".to_string()));
        }
        if parent.mode & 0o1000 != 0 && !self.is_admin(uid) && uid != parent.owner_uid && uid != child.owner_uid {
            return Err(FsError::NotPermitted("Only the owner can remove this item from a sticky directory".to_string()));
        }
        Ok(())
    }

    /// Whether `uid` may take `target` out of `parent`: delete it, move it
    /// away, rename it, overwrite it (PA-8).
    ///
    /// - `target` is visible to `uid` (inode numbers are sequential, so a
    ///   caller could otherwise name what it cannot see);
    /// - `uid` may take the name out of `parent` ([`Self::may_take_name_out`]);
    /// - with `with_contents` (a delete or an overwrite of a folder), the same
    ///   for every entry below it, checked before anything is removed.
    pub fn authorize_unlink(&self, parent: &Inode, target: &Inode, uid: u32, with_contents: bool) -> Result<(), FsError> {
        if !self.may_see(target, uid) {
            return Err(FsError::NotFound);
        }
        self.may_take_name_out(parent, target, uid)?;
        if !with_contents || target.kind != FileKind::Directory {
            return Ok(());
        }
        let mut folders = vec![target.clone()];
        while let Some(folder) = folders.pop() {
            for entry in self.metadata.readdir(folder.id).map_err(FsError::from_store)? {
                let Some(child) = self.metadata.get_inode(entry.ino).map_err(FsError::from_store)? else {
                    continue;
                };
                self.authorize_entry_below(&folder, &child, uid)?;
                if child.kind == FileKind::Directory {
                    folders.push((*child).clone());
                }
            }
        }
        Ok(())
    }

    /// Whether `uid` may give `source` another name (a hard link): it sees
    /// the file, and owns it or may both read and write it, the kernel's
    /// `protected_hardlinks` rule. Write on the new folder alone let anyone
    /// who could read a file pin it under a name of their own, past its
    /// owner's delete and ACL changes (security-review-fixes-2026-10-06.md
    /// SR-59).
    pub fn authorize_link(&self, source: &Inode, uid: u32) -> Result<(), FsError> {
        if !self.may_see(source, uid) {
            return Err(FsError::NotFound);
        }
        if source.kind == FileKind::Directory {
            return Err(FsError::NotPermitted("A folder has one name".to_string()));
        }
        let owns = self.is_admin(uid) || source.owner_uid == uid;
        if !(owns || (self.grants(source, uid, Permission::Read) && self.grants(source, uid, Permission::Write))) {
            return Err(FsError::NotPermitted("Only who may read and write a file gives it another name".to_string()));
        }
        Ok(())
    }

    /// Whether `uid` may take `child` out of `folder` as part of deleting the
    /// folder above it: `child` is visible (FUSE's `rm -rf` cannot remove what
    /// it cannot list), and its name may be taken out. Asked before anything
    /// is removed, and again by the delete for each entry it reaches: what
    /// moved into the folder in between was not in the first look (SE-20).
    pub fn authorize_entry_below(&self, folder: &Inode, child: &Inode, uid: u32) -> Result<(), FsError> {
        if !self.may_see(child, uid) {
            return Err(FsError::Denied("The folder contains items you cannot see".to_string()));
        }
        self.may_take_name_out(folder, child, uid)
            .map_err(|denied| FsError::Denied(format!("{denied}: {}", folder.name)))
    }
}
