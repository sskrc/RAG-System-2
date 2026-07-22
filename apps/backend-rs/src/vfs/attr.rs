use crate::common::metadata::MetadataStore;
use crate::def::VirtualFS;
use crate::inode::FileKind;
use crate::util::TTL;
use fuser::{ReplyAttr, ReplyEntry, Request, TimeOrNow};
use libc::{EACCES, ENOENT, ENOTDIR, EPERM};
use std::{sync::Arc, time::SystemTime};

impl VirtualFS {
    pub fn lookup(
        &mut self,
        req: &Request,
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

        match self.metadata.get_inode(parent) {
            Ok(Some(parent_inode)) => {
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
                    reply.entry(&TTL, &attr, 0);
                    return;
                }

                if name_str == ".." {
                    if let Ok(Some(parent_of_parent_inode)) =
                        self.metadata.get_inode(parent_inode.parent_id)
                    {
                        let attr = Self::file_attr(parent_inode.parent_id, &parent_of_parent_inode);
                        reply.entry(&TTL, &attr, 0);
                        return;
                    } else {
                        reply.error(ENOENT);
                        return;
                    }
                }

                if let Some(child_ino) = parent_inode.children.get(name_str) {
                    if let Ok(Some(child_inode)) = self.metadata.get_inode(*child_ino) {
                        // Visibility Check
                        if self.is_visible(&child_inode, req.uid(), req.gid()) {
                            let attr = Self::file_attr(*child_ino, &child_inode);
                            reply.entry(&TTL, &attr, 0);
                            return;
                        }
                    }
                }
            }
            _ => {} // Handle other cases (Ok(None) or Err) by falling through to the final error
        }
        // If parent not found, or child not found, or child not visible:
        reply.error(ENOENT);
    }

    pub fn getattr(&mut self, req: &Request, ino: u64, reply: ReplyAttr) {
        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            if self.is_visible(&inode, req.uid(), req.gid()) {
                let attr = Self::file_attr(ino, &inode);
                reply.attr(&TTL, &attr);
            } else {
                reply.error(ENOENT);
            }
        } else {
            reply.error(ENOENT);
        }
    }

    pub fn access(&mut self, req: &Request, ino: u64, mask: i32, reply: fuser::ReplyEmpty) {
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

    pub fn truncate(&mut self, ino: u64, size: u64) -> Result<(), i32> {
        let inode_arc = self
            .metadata
            .get_inode(ino)
            .map_err(|_| libc::EIO)?
            .ok_or(ENOENT)?;
        let inode = (*inode_arc).clone();

        if inode.size == size {
            return Ok(());
        }

        if let Some(pattern) = inode.inline_pattern {
            if size > inode.size && pattern != 0 {
                let mut materialized = inode.clone();
                self.materialize_inline_file(&mut materialized)?;
            } else {
                return self.update_content_metadata(ino, Some(size));
            }
        }

        self.metadata.truncate(ino, size).map_err(|_| libc::EIO)?;
        self.update_content_metadata(ino, Some(size))
    }

    pub fn chmod(&mut self, ino: u64, mode: u32) {
        if let Ok(Some(inode_arc)) = self.metadata.get_inode(ino) {
            let mut inode = (*inode_arc).clone();
            inode.mode = mode & 0o7777; // Keep all 12 bits (rwx + special)
            inode.ctime = SystemTime::now();
            let _ = self.metadata.save_inode(Arc::new(inode));
        }
    }

    pub fn chown(&mut self, ino: u64, uid: Option<u32>, gid: Option<u32>) {
        if let Ok(Some(inode_arc)) = self.metadata.get_inode(ino) {
            let mut inode = (*inode_arc).clone();
            if let Some(u) = uid {
                inode.owner_uid = u;
            }
            if let Some(g) = gid {
                inode.owner_gid = g;
            }
            inode.ctime = SystemTime::now();
            let _ = self.metadata.save_inode(Arc::new(inode));
        }
    }

    pub fn utimens(&mut self, ino: u64, atime: Option<TimeOrNow>, mtime: Option<TimeOrNow>) {
        if let Ok(Some(inode_arc)) = self.metadata.get_inode(ino) {
            let mut inode = (*inode_arc).clone();
            let now = SystemTime::now();
            if let Some(a) = atime {
                inode.atime = match a {
                    TimeOrNow::SpecificTime(t) => t,
                    TimeOrNow::Now => now,
                };
            }
            if let Some(m) = mtime {
                inode.mtime = match m {
                    TimeOrNow::SpecificTime(t) => t,
                    TimeOrNow::Now => now,
                };
            }
            inode.ctime = now;
            let _ = self.metadata.save_inode(Arc::new(inode));
        }
    }

    pub fn setattr(
        &mut self,
        req: &Request,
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
        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            // Visibility check first
            if !self.is_visible(&inode, req.uid(), req.gid()) {
                reply.error(ENOENT);
                return;
            }

            // 基本的に所有者のみが chmod/chown/utimens 可能 (システム管理者は Root)
            if req.uid() != 0
                && req.uid() != inode.owner_uid
                && !self.admin_uids.contains(&req.uid())
            {
                if mode.is_some()
                    || uid.is_some()
                    || gid.is_some()
                    || atime.is_some()
                    || mtime.is_some()
                    || crtime.is_some()
                    || flags.is_some()
                {
                    reply.error(EPERM);
                    return;
                }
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

        if let Some(m) = mode {
            self.chmod(ino, m);
        }

        if uid.is_some() || gid.is_some() {
            self.chown(ino, uid, gid);
        }

        if let Some(s) = size {
            if let Err(err) = self.truncate(ino, s) {
                reply.error(err);
                return;
            }
        }

        if atime.is_some() || mtime.is_some() {
            self.utimens(ino, atime, mtime);
        }

        if ctime.is_some() || crtime.is_some() || flags.is_some() {
            if let Ok(Some(inode_arc)) = self.metadata.get_inode(ino) {
                let mut inode = (*inode_arc).clone();
                if let Some(c) = ctime {
                    inode.ctime = c;
                }
                if let Some(crt) = crtime {
                    inode.crtime = crt;
                }
                if let Some(f) = flags {
                    inode.flags = f;
                    inode.ctime = SystemTime::now();
                }
                let _ = self.metadata.save_inode(Arc::new(inode));
            }
        }

        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            let attr = Self::file_attr(ino, &inode);
            reply.attr(&TTL, &attr);
        } else {
            reply.error(ENOENT);
        }
    }
}
