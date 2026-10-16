//! Who may see and change what: the rules every entrance of the API and the
//! file operations ask. They lived in `api/util.rs` as the API's helpers.
//! FUSE keeps its own copy until its name operations go through
//! [`crate::fsops::FileOps`] too (段 S11, S12).

use crate::common::admin::AdminResolver;
use crate::common::fs_error::FsError;
use crate::common::inode::{FileKind, Inode, Permission};
use crate::common::metadata::MetadataStore;
use std::sync::Arc;

/// The uid of a caller with no identity. An ACL's `*` does not speak for it
/// (SE-17).
pub const NOBODY_UID: u32 = u32::MAX;

pub struct Policy {
    admins: Arc<AdminResolver>,
    metadata: Arc<dyn MetadataStore>,
}

impl Policy {
    pub fn new(admins: Arc<AdminResolver>, metadata: Arc<dyn MetadataStore>) -> Self {
        Self { admins, metadata }
    }

    pub fn is_admin(&self, uid: u32) -> bool {
        self.admins.is_admin(uid)
    }

    /// An admin, the owner, a reader the ACL names (or `*`, for anyone with an
    /// identity), or, for a folder, someone who can see something below it
    /// (ghost traversal).
    pub fn may_see(&self, inode: &Inode, uid: u32) -> bool {
        if self.is_admin(uid) {
            return true;
        }
        let wildcard = uid != NOBODY_UID;
        if inode.is_visible_by_owner_or_acl_as(uid, wildcard) {
            return true;
        }
        inode.kind == FileKind::Directory
            && if wildcard {
                self.metadata.is_visible_via_descendants(inode.id, uid)
            } else {
                self.metadata.is_visible_via_descendants_named(inode.id, uid)
            }
            .unwrap_or(false)
    }

    /// For an inode [`Self::may_see`] passed: whether `uid` sees it only
    /// through something below it. Such a folder's ACL and attributes
    /// describe what the caller cannot read (security-review-fixes-2026-10-06.md SR-53).
    pub fn sees_only_through_descendants(&self, inode: &Inode, uid: u32) -> bool {
        !self.is_admin(uid) && !inode.is_visible_by_owner_or_acl(uid)
    }

    /// An admin, the owner while the mode lets the owner write, or Write in
    /// the ACL (for `uid` or `*`).
    pub fn may_write(&self, inode: &Inode, uid: u32) -> bool {
        if self.is_admin(uid) {
            return true;
        }
        if inode.owner_uid == uid && inode.mode & 0o200 != 0 {
            return true;
        }
        [uid.to_string().as_str(), "*"].iter().any(|principal| {
            inode.acl.entries.get(*principal).is_some_and(|permissions| permissions.contains(&Permission::Write))
        })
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

    /// Whether `uid` may take one name out of `parent`: Write on the folder,
    /// and in a sticky one (1777) being its owner, the item's owner or an
    /// admin.
    pub fn may_take_name_out(&self, parent: &Inode, child: &Inode, uid: u32) -> Result<(), FsError> {
        if !self.may_write(parent, uid) {
            return Err(FsError::Denied("Write access denied on the parent directory".to_string()));
        }
        if parent.mode & 0o1000 != 0 && !self.is_admin(uid) && uid != parent.owner_uid && uid != child.owner_uid {
            return Err(FsError::Denied("Only the owner can remove this item from a sticky directory".to_string()));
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
