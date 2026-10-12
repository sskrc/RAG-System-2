use crate::common::metadata::MetadataStore;
use crate::vfs::def::{refuse_new_name, VirtualFS};
use crate::common::inode::FileKind;
use crate::util::ttl_for;
use fuser::{ReplyData, ReplyEntry};
use crate::vfs::def::Caller;
use libc::{EEXIST, ENOENT, ENOTDIR};
use std::ffi::OsStr;
use std::sync::Arc;
use std::time::SystemTime;

impl VirtualFS {
    pub fn symlink(
        &self,
        req: &Caller,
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
        if let Some(errno) = refuse_new_name(&name_str) {
            reply.error(errno);
            return;
        }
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

        // Inode and name in one transaction; a name taken in a race is EEXIST
        // and leaves no unreachable inode (PA-78).
        if let Err(e) = self.metadata.create_linked_inode(Arc::new(new_inode), parent, &name_str) {
            self.log_error(parent, None, None, &format!("symlink: create_linked_inode failed: {}", e));
            reply.error(if e.to_string().contains("already exists") { EEXIST } else { libc::EIO });
            return;
        }
        self.refresh_visibility_from(parent);
        self.save_metadata();

        // A new name appeared in the directory: same announcement as mknod /
        // create so listing clients refresh (symlinks carry no content, so
        // the content pipelines skip them on their own).
        self.send_event(crate::common::event::FsEvent::FileCreated {
            ino,
            parent_ino: parent,
            name: name_str,
        });

        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            let attr = Self::file_attr(ino, &inode);
            reply.entry(&ttl_for(&inode), &attr, 0);
        } else {
            reply.error(ENOENT);
        }
    }

    pub fn readlink(&self, req: &Caller, ino: u64, reply: ReplyData) {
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
        &self,
        req: &Caller,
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
        if let Some(errno) = refuse_new_name(&name_str) {
            reply.error(errno);
            return;
        }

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
        // The file itself, not only the new directory (SR-59).
        if let Err(errno) = self.authorize_link(req.uid(), req.gid(), &child_inode_arc) {
            reply.error(errno);
            return;
        }

        // ctime only (PA-86).
        let touched = crate::common::metadata::InodeUpdate {
            ctime: Some(SystemTime::now()),
            ..Default::default()
        };
        let _ = self.metadata.update_inode(ino, &touched);

        // Not onto an inode whose last name went since the lookup (SE-19):
        // its removal is on its way and would take the new name with it.
        match self.metadata.link_existing_child(newparent, &name_str, ino) {
            Ok(true) => {}
            Ok(false) => {
                reply.error(ENOENT);
                return;
            }
            Err(e) => {
                self.log_error(newparent, None, None, &format!("link: link_child failed: {}", e));
                reply.error(libc::EIO);
                return;
            }
        }

        self.refresh_visibility_from(newparent);
        self.save_metadata();

        // The existing inode gained a name in `newparent`.
        self.send_event(crate::common::event::FsEvent::FileCreated {
            ino,
            parent_ino: newparent,
            name: name_str,
        });

        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            let attr = Self::file_attr(ino, &inode);
            reply.entry(&ttl_for(&inode), &attr, 0);
        } else {
            reply.error(ENOENT);
        }
    }
}
