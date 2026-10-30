use crate::fsops::attributes::AttrChange;
use crate::vfs::def::VirtualFS;
use crate::common::inode::FileKind;
use crate::vfs::kernel::ttl_for;
use fuser::{ReplyAttr, ReplyEntry, TimeOrNow};
use crate::vfs::def::Caller;
use libc::{EACCES, ENOENT, ENOTDIR};
use std::time::SystemTime;

impl VirtualFS {
    pub fn lookup(
        &self,
        req: &Caller,
        parent: u64,
        name: &std::ffi::OsStr,
        reply: ReplyEntry,
    ) {
        let name_str = match name.to_str() {
            Some(s) => s,
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        // Ok(None) or Err falls through to the final error.
        if let Ok(Some(parent_inode)) = self.metadata.get_inode(parent) {
            if parent_inode.kind != FileKind::Directory {
                reply.error(ENOTDIR);
                return;
            }

            // Parent directory Execute (Search) permission check
            if !self.check_acl(
                &parent_inode,
                req.uid(),
                crate::common::inode::Permission::Execute,
            ) {
                // Ghost Traversal: If parent is visible (due to children), allow lookup to proceed
                if !self.is_visible(&parent_inode, req.uid(), req.gid()) {
                    reply.error(ENOENT);
                    return;
                }
            }

            if name_str == "." {
                let attr = Self::file_attr(parent, &parent_inode);
                reply.entry(&ttl_for(&parent_inode), &attr, 0);
                return;
            }

            if name_str == ".." {
                if let Ok(Some(parent_of_parent_inode)) =
                    self.metadata.get_inode(parent_inode.parent_id)
                {
                    let attr = Self::file_attr(parent_inode.parent_id, &parent_of_parent_inode);
                    reply.entry(&ttl_for(&parent_of_parent_inode), &attr, 0);
                    return;
                } else {
                    reply.error(ENOENT);
                    return;
                }
            }

            // A name of an external mount the tree does not know yet may be
            // one its source made: compared first (段 S13d).
            if parent_inode.mount_id != crate::common::inode::NATIVE_MOUNT
                && matches!(self.metadata.lookup(parent, name_str), Ok(None))
            {
                self.files.reconcile_before_listing(&parent_inode);
            }
            if let Ok(Some(child_ino)) = self.metadata.lookup(parent, name_str) {
                // Before the row (see `pending_size`).
                let pending = self.pending_size(child_ino);
                if let Ok(Some(child_inode)) = self.metadata.get_inode(child_ino) {
                    // Visibility Check
                    if self.is_visible(&child_inode, req.uid(), req.gid()) {
                        let attr = Self::file_attr_with_pending(child_ino, &child_inode, pending);
                        reply.entry(&ttl_for(&child_inode), &attr, 0);
                        return;
                    }
                }
            }
        }
        // If parent not found, or child not found, or child not visible:
        reply.error(ENOENT);
    }

    pub fn getattr(&self, req: &Caller, ino: u64, reply: ReplyAttr) {
        // Before the row (see `pending_size`).
        let pending = self.pending_size(ino);
        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            if req.may_stat_mount_root(ino) || self.is_visible(&inode, req.uid(), req.gid()) {
                let attr = Self::file_attr_with_pending(ino, &inode, pending);
                reply.attr(&ttl_for(&inode), &attr);
            } else {
                reply.error(ENOENT);
            }
        } else {
            reply.error(ENOENT);
        }
    }

    pub fn access(&self, req: &Caller, ino: u64, mask: i32, reply: fuser::ReplyEmpty) {
        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            // The mount's root folder is open to look at and search for a
            // root request from another process (smbd's connect); never to
            // write (`Caller::may_stat_mount_root`).
            if req.may_stat_mount_root(ino) {
                if (mask as u32) & 2 == 0 {
                    reply.ok();
                } else {
                    reply.error(EACCES);
                }
                return;
            }
            // First check visibility
            if !self.is_visible(&inode, req.uid(), req.gid()) {
                reply.error(ENOENT);
                return;
            }

            // mask: R_OK=4, W_OK=2, X_OK=1
            // mask: R_OK=4, W_OK=2, X_OK=1
            // Convert mask to Permission
            let mu = mask as u32;
            let read_req = (mu & 4) != 0;
            let write_req = (mu & 2) != 0;
            let exec_req = (mu & 1) != 0;

            let mut allowed = true;
            if read_req
                && !self.check_acl(&inode, req.uid(), crate::common::inode::Permission::Read)
            {
                allowed = false;
            }
            if write_req
                && !self.check_acl(&inode, req.uid(), crate::common::inode::Permission::Write)
            {
                allowed = false;
            }
            if exec_req
                && !self.check_acl(&inode, req.uid(), crate::common::inode::Permission::Execute)
            {
                allowed = false;
            }

            if allowed {
                reply.ok();
            } else {
                reply.error(EACCES);
            }
        } else {
            reply.error(ENOENT);
        }
    }

    /// `setattr`: the change is FileOps' ([`crate::fsops::FileOps::set_attributes`]).
    /// A size change while a handle may write the file is announced at that
    /// handle's close, so the handles open for writing are marked.
    #[allow(clippy::too_many_arguments)]
    pub fn setattr(
        &self,
        req: &Caller,
        ino: u64,
        mode: Option<u32>,
        uid: Option<u32>,
        gid: Option<u32>,
        size: Option<u64>,
        atime: Option<TimeOrNow>,
        mtime: Option<TimeOrNow>,
        ctime: Option<SystemTime>,
        _fh: Option<u64>,
        crtime: Option<SystemTime>,
        _chgtime: Option<SystemTime>,
        _bkuptime: Option<SystemTime>,
        flags: Option<u32>,
        reply: ReplyAttr,
    ) {
        // Sizes still buffered by open write handles must be on the row before
        // a truncate is applied on top of them or attributes are reported.
        self.flush_pending_size_for_ino(ino);
        let now = SystemTime::now();
        let resolve = |time: TimeOrNow| match time {
            TimeOrNow::SpecificTime(time) => time,
            TimeOrNow::Now => now,
        };
        let change = AttrChange {
            mode,
            owner_uid: uid,
            owner_gid: gid,
            size,
            atime: atime.map(resolve),
            mtime: mtime.map(resolve),
            ctime,
            crtime,
            flags: flags.is_some(),
        };
        let writing = size.is_some() && self.mark_writing_handles(ino);
        match self.files.set_attributes(&Self::ctx(req), ino, &change, !writing) {
            Ok(inode) => reply.attr(&ttl_for(&inode), &Self::file_attr(ino, &inode)),
            Err(error) => reply.error(error.errno()),
        }
    }
}
