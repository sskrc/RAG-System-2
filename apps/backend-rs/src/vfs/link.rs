use crate::common::metadata::MetadataStore;
use crate::def::VirtualFS;
use crate::inode::FileKind;
use crate::util::TTL;
use fuser::{ReplyData, ReplyEntry, Request};
use libc::{EEXIST, ENOENT, ENOTDIR};
use std::ffi::OsStr;
use std::sync::Arc;
use std::time::SystemTime;

impl VirtualFS {
    pub fn symlink(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        link: &std::path::Path,
        reply: ReplyEntry,
    ) {
        let name_str = match name.to_str() {
            Some(s) => s.to_string(),
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };
        let link_str = match link.to_str() {
            Some(s) => s.to_string(),
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        let parent_inode = match self.metadata.get_inode(parent) {
            Ok(Some(p)) => p,
            _ => {
                reply.error(ENOENT);
                return;
            }
        };

        if parent_inode.kind != FileKind::Directory {
            reply.error(ENOTDIR);
            return;
        }

        // 親ディレクトリの書き込み権限チェック (ACL-based)
        if !self.check_acl(
            &parent_inode,
            req.uid(),
            crate::common::inode::Permission::Write,
        ) {
            reply.error(libc::EACCES);
            return;
        }

        if matches!(self.metadata.lookup(parent, &name_str), Ok(Some(_))) {
            reply.error(EEXIST);
            return;
        }

        let ino = match self.metadata.next_inode_for_parent(parent) {
            Ok(i) => i,
            Err(e) => {
                self.log_error(
                    parent,
                    None,
                    None,
                    &format!("symlink: next_inode failed: {}", e),
                );
                reply.error(libc::EIO);
                return;
            }
        };

        let (owner_uid, owner_gid) = if parent_inode.acl.inherit_owner {
            (parent_inode.owner_uid, parent_inode.owner_gid)
        } else {
            (req.uid(), req.gid())
        };

        let mut new_inode = Self::new_inode(
            ino,
            name_str.clone(),
            None,
            FileKind::Symlink,
            parent,
            0,
            0,
            owner_uid,
            owner_gid,
            0o777,
            0,
            Some(&parent_inode.acl),
            self.metadata.get_storage_mode(),
        );
        new_inode.symlink_target = Some(link_str);

        if let Err(e) = self.metadata.save_inode(Arc::new(new_inode)) {
            self.log_error(ino, None, None, &format!("symlink: save_inode failed: {}", e));
            reply.error(libc::EIO);
            return;
        }
        if let Err(e) = self.metadata.link_child(parent, &name_str, ino) {
            let _ = self.metadata.remove_inode(ino);
            self.log_error(parent, None, None, &format!("symlink: link_child failed: {}", e));
            reply.error(libc::EIO);
            return;
        }
        // Propagate visibility
        let affected = VirtualFS::propagate_visibility(&*self.metadata, parent);
        for (a_ino, a_parent_ino) in affected {
            let _ = self
                .event_tx
                .send(crate::common::event::FsEvent::AclUpdated {
                    ino: a_ino,
                    parent_ino: a_parent_ino,
                });
        }

        self.save_metadata();

        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            let attr = Self::file_attr(ino, &inode);
            reply.entry(&TTL, &attr, 0);
        } else {
            reply.error(ENOENT);
        }
    }

    pub fn readlink(&mut self, req: &Request, ino: u64, reply: ReplyData) {
        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            if !self.is_visible(&inode, req.uid(), req.gid()) {
                reply.error(ENOENT);
                return;
            }
            if inode.kind != FileKind::Symlink {
                reply.error(libc::EINVAL);
            } else {
                if let Some(ref target) = inode.symlink_target {
                    reply.data(target.as_bytes());
                } else {
                    reply.error(ENOENT);
                }
            }
        } else {
            reply.error(ENOENT);
        }
    }

    pub fn link(
        &mut self,
        req: &Request,
        ino: u64,
        newparent: u64,
        newname: &OsStr,
        reply: ReplyEntry,
    ) {
        let name_str = match newname.to_str() {
            Some(s) => s.to_string(),
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        let parent_inode = match self.metadata.get_inode(newparent) {
            Ok(Some(p)) => p,
            _ => {
                reply.error(ENOENT);
                return;
            }
        };

        if parent_inode.kind != FileKind::Directory {
            reply.error(ENOTDIR);
            return;
        }

        // 親ディレクトリの書き込み権限チェック (ACL-based)
        if !self.check_acl(
            &parent_inode,
            req.uid(),
            crate::common::inode::Permission::Write,
        ) {
            reply.error(libc::EACCES);
            return;
        }

        if matches!(self.metadata.lookup(newparent, &name_str), Ok(Some(_))) {
            reply.error(EEXIST);
            return;
        }

        let child_inode_arc = match self.metadata.get_inode(ino) {
            Ok(Some(i)) => i,
            _ => {
                reply.error(ENOENT);
                return;
            }
        };
        let mut child_inode = (*child_inode_arc).clone();

        if child_inode.kind == FileKind::Directory {
            reply.error(libc::EPERM);
            return;
        }

        child_inode.ctime = SystemTime::now();
        let _ = self.metadata.save_inode(Arc::new(child_inode));

        if let Err(e) = self.metadata.link_child(newparent, &name_str, ino) {
            self.log_error(newparent, None, None, &format!("link: link_child failed: {}", e));
            reply.error(libc::EIO);
            return;
        }

        // Propagate visibility
        let affected = VirtualFS::propagate_visibility(&*self.metadata, newparent);
        for (a_ino, a_parent_ino) in affected {
            let _ = self
                .event_tx
                .send(crate::common::event::FsEvent::AclUpdated {
                    ino: a_ino,
                    parent_ino: a_parent_ino,
                });
        }

        self.save_metadata();

        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            let attr = Self::file_attr(ino, &inode);
            reply.entry(&TTL, &attr, 0);
        } else {
            reply.error(ENOENT);
        }
    }
}
