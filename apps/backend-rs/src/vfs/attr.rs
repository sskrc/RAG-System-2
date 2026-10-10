use crate::common::event::FsEvent;
use crate::common::metadata::{InodeUpdate, MetadataStore};
use crate::vfs::def::VirtualFS;
use crate::common::inode::FileKind;
use crate::util::ttl_for;
use fuser::{ReplyAttr, ReplyEntry, TimeOrNow};
use crate::vfs::def::Caller;
use libc::{EACCES, ENOENT, ENOTDIR, EPERM};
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
            if self.is_visible(&inode, req.uid(), req.gid()) {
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

    /// Returns `true` when the content length actually changed.
    pub fn truncate(&self, ino: u64, size: u64) -> Result<bool, i32> {
        let inode_arc = self
            .metadata
            .get_inode(ino)
            .map_err(|_| libc::EIO)?
            .ok_or(ENOENT)?;
        let inode = (*inode_arc).clone();

        if inode.size == size {
            // POSIX: truncate to the current length still updates mtime/ctime.
            self.update_content_metadata(ino, None)?;
            return Ok(false);
        }

        if let Some(pattern) = inode.inline_pattern {
            if size > inode.size && pattern != 0 {
                let mut materialized = inode.clone();
                self.materialize_inline_file(&mut materialized)?;
            } else {
                self.update_content_metadata(ino, Some(size))?;
                return Ok(true);
            }
        }

        self.metadata.truncate(ino, size).map_err(|_| libc::EIO)?;
        self.update_content_metadata(ino, Some(size))?;
        Ok(true)
    }

    // The attribute writes change their own columns only: writing back a
    // whole inode read before undid what another writer changed meanwhile
    // (PA-86).

    /// `Err(EPERM)` when the backend would not change the mode: a file with
    /// other hard links or a set-user-ID / set-group-ID bit on an fs backend
    /// (SD-56). Any other failure was never reported and still is not.
    pub fn chmod(&self, ino: u64, mode: u32) -> Result<(), i32> {
        let update = InodeUpdate {
            mode: Some(mode & 0o7777), // Keep all 12 bits (rwx + special)
            ctime: Some(SystemTime::now()),
            ..InodeUpdate::default()
        };
        match self.metadata.update_inode(ino, &update) {
            Err(error)
                if error
                    .downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == std::io::ErrorKind::PermissionDenied) =>
            {
                Err(EPERM)
            }
            _ => Ok(()),
        }
    }

    pub fn chown(&self, ino: u64, uid: Option<u32>, gid: Option<u32>) {
        let update = InodeUpdate {
            owner_uid: uid,
            owner_gid: gid,
            ctime: Some(SystemTime::now()),
            ..InodeUpdate::default()
        };
        let _ = self.metadata.update_inode(ino, &update);
    }

    pub fn utimens(&self, ino: u64, atime: Option<TimeOrNow>, mtime: Option<TimeOrNow>) {
        let now = SystemTime::now();
        let resolve = |time: TimeOrNow| match time {
            TimeOrNow::SpecificTime(t) => t,
            TimeOrNow::Now => now,
        };
        let update = InodeUpdate {
            atime: atime.map(resolve),
            mtime: mtime.map(resolve),
            ctime: Some(now),
            ..InodeUpdate::default()
        };
        let _ = self.metadata.update_inode(ino, &update);
    }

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
        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            // Visibility check first
            if !self.is_visible(&inode, req.uid(), req.gid()) {
                reply.error(ENOENT);
                return;
            }

            // 基本的に所有者のみが chmod/chown/utimens 可能 (システム管理者は Root)
            if req.uid() != 0
                && req.uid() != inode.owner_uid
                && !self.is_admin_uid(req.uid())
                && (mode.is_some()
                    || uid.is_some()
                    || gid.is_some()
                    || atime.is_some()
                    || mtime.is_some()
                    || crtime.is_some()
                    || flags.is_some())
            {
                reply.error(EPERM);
                return;
            }

            // The owner may not give the file to another uid, only move it to
            // one of its own groups; that is for root and admins (PA-68).
            let is_admin = req.uid() == 0 || self.is_admin_uid(req.uid());
            if (uid.is_some() || gid.is_some())
                && !inode.can_change_owner(req.uid(), is_admin, uid, gid, |gid| {
                    crate::common::admin_groups::uid_is_member_of(req.uid(), gid)
                })
            {
                reply.error(EPERM);
                return;
            }

            // Truncate (size 変更) の場合は W 権限が必要
            if size.is_some() {
                // Check ACL for Write
                if !self.check_acl(&inode, req.uid(), crate::common::inode::Permission::Write) {
                    reply.error(EACCES);
                    return;
                }
            }
        } else {
            reply.error(ENOENT);
            return;
        }

        // What changed, so the matching FsEvent can be broadcast below. Every
        // other inode-writing path emits one; setattr used to be silent.
        let mut permission_changed = false;
        let mut content_changed = false;
        let mut attrs_changed = false;

        if let Some(m) = mode {
            if let Err(errno) = self.chmod(ino, m) {
                reply.error(errno);
                return;
            }
            permission_changed = true;
        }

        if uid.is_some() || gid.is_some() {
            self.chown(ino, uid, gid);
            permission_changed = true;
        }

        if let Some(s) = size {
            match self.truncate(ino, s) {
                Ok(true) => {
                    content_changed = true;
                    self.note_content_writer(ino, req.uid());
                }
                Ok(false) => attrs_changed = true,
                Err(err) => {
                    reply.error(err);
                    return;
                }
            }
        }

        if atime.is_some() || mtime.is_some() {
            self.utimens(ino, atime, mtime);
            attrs_changed = true;
        }

        if ctime.is_some() || crtime.is_some() || flags.is_some() {
            // `flags` has no column: setting them only moves ctime.
            let update = InodeUpdate {
                ctime: if flags.is_some() { Some(SystemTime::now()) } else { ctime },
                crtime,
                ..InodeUpdate::default()
            };
            if matches!(self.metadata.update_inode(ino, &update), Ok(true)) {
                attrs_changed = true;
            }
        }

        let inode = match self.metadata.get_inode(ino) {
            Ok(Some(inode)) => inode,
            _ => {
                reply.error(ENOENT);
                return;
            }
        };
        let parent_ino = inode.parent_id;

        if permission_changed {
            // mode / owner feed is_visible(); refresh the ghost-visibility
            // index exactly like setxattr(system.acl) does.
            self.refresh_visibility_above_from(ino);
            self.send_event(FsEvent::AclUpdated { ino, parent_ino });
        }
        if content_changed {
            // truncate(2) by path: no release will follow, so announce the
            // new content here. ftruncate on a write handle is covered by
            // that handle's release.
            if !self.has_writable_handle(ino) {
                self.send_event(FsEvent::FileModified { ino, parent_ino });
            }
        } else if attrs_changed && !permission_changed {
            self.send_event(FsEvent::AttributesChanged { ino, parent_ino });
        }

        let attr = Self::file_attr(ino, &inode);
        reply.attr(&ttl_for(&inode), &attr);
    }
}
