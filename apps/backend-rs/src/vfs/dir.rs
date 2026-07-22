use crate::common::metadata::MetadataStore;
use crate::def::DirEntrySnapshot;
use crate::def::VirtualFS;
use crate::inode::FileKind;
use crate::util::TTL;
use fuser::{FileType, ReplyDirectory, ReplyEmpty, ReplyEntry, ReplyOpen, Request};
use libc::{EEXIST, ENOENT, ENOTDIR, ENOTEMPTY};
use std::ffi::OsStr;
use std::sync::Arc;
use std::time::SystemTime;

impl VirtualFS {
    pub fn opendir(&mut self, req: &Request, ino: u64, flags: i32, reply: ReplyOpen) {
        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            if inode.kind != FileKind::Directory {
                reply.error(ENOTDIR);
                return;
            }

            // Check if directory itself is visible/accessible
            if !self.is_visible(&inode, req.uid(), req.gid()) {
                reply.error(ENOENT);
                return;
            }

            // ディレクトリを開けるか(R)チェック (ACL-based)
            // 実行ビット(X)は今のところ厳密にチェックしていないが(is_visibleで代用)、
            // ls するには Read が必要。
            if !self.check_acl(&inode, req.uid(), crate::common::inode::Permission::Read) {
                // Visibility Route: Allow opendir if the directory is visible (route to a child)
                if !self.is_visible(&inode, req.uid(), req.gid()) {
                    reply.error(libc::EACCES);
                    return;
                }
            }

            let mut entries = Vec::new();
            for (name, child_ino) in &inode.children {
                if let Ok(Some(child)) = self.metadata.get_inode(*child_ino) {
                    // Filter: Only add visible children
                    if self.is_visible(&child, req.uid(), req.gid()) {
                        entries.push(DirEntrySnapshot {
                            name: name.clone(),
                            ino: *child_ino,
                            kind: child.kind.clone(),
                        });
                    }
                }
            }

            let fh = self.next_fh;
            self.next_fh += 1;

            self.open_dirs
                .lock()
                .unwrap()
                .insert(fh, crate::def::OpenedDir { ino, entries });

            reply.opened(fh, flags as u32);
        } else {
            reply.error(ENOENT);
        }
    }

    pub fn readdir(
        &mut self,
        _req: &Request,
        ino: u64,
        fh: u64,
        offset: i64,
        mut reply: ReplyDirectory,
    ) {
        let open_dirs = self.open_dirs.lock().unwrap();
        if let Some(opened) = open_dirs.get(&fh) {
            let entries = &opened.entries;
            // . and .. are virtual
            if offset == 0 {
                if reply.add(ino, 1, FileType::Directory, ".") {
                    return;
                }
            }
            if offset <= 1 {
                if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
                    if reply.add(inode.parent_id, 2, FileType::Directory, "..") {
                        return;
                    }
                }
            }

            // Children start at offset 2
            let skip = if offset > 1 { (offset - 2) as usize } else { 0 };

            for (i, entry) in entries.iter().enumerate().skip(skip) {
                let next_offset = (i + 3) as i64;
                if reply.add(
                    entry.ino,
                    next_offset,
                    crate::util::file_kind_to_file_type(entry.kind.clone()),
                    &entry.name,
                ) {
                    break;
                }
            }
            reply.ok();
        } else {
            reply.error(libc::EBADF);
        }
    }

    pub fn releasedir(
        &mut self,
        _req: &Request,
        _ino: u64,
        fh: u64,
        _flags: i32,
        reply: ReplyEmpty,
    ) {
        self.open_dirs.lock().unwrap().remove(&fh);
        reply.ok();
    }

    pub fn mkdir(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        mode: u32,
        umask: u32,
        reply: ReplyEntry,
    ) {
        let name_str = match name.to_str() {
            Some(s) => s.to_string(),
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        if let Ok(Some(parent_inode)) = self.metadata.get_inode(parent) {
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
            if !self.check_acl(
                &parent_inode,
                req.uid(),
                crate::common::inode::Permission::Execute,
            ) {
                reply.error(libc::EACCES);
                return;
            }
            if parent_inode.children.contains_key(&name_str) {
                reply.error(EEXIST);
                return;
            }

            let ino = if let Ok(ino) = self.metadata.next_inode_for_parent(parent) {
                ino
            } else {
                self.log_error(parent, None, None, "mkdir: next_inode failed");
                reply.error(libc::EIO);
                return;
            };

            // GID継承: Linuxスタイルの実装
            let (owner_uid, owner_gid) = if parent_inode.acl.inherit_owner {
                (parent_inode.owner_uid, parent_inode.owner_gid)
            } else {
                (req.uid(), parent_inode.owner_gid)
            };

            // Create new inode with ACL inheritance
            let parent_acl = Some(parent_inode.acl.clone());

            let new_inode = Self::new_inode(
                ino,
                name_str.clone(),
                None,
                FileKind::Directory,
                parent,
                0,
                0,
                owner_uid,
                owner_gid,
                mode,
                umask,
                parent_acl.as_ref(),
                self.metadata.get_storage_mode(),
            );

            // Calculate visible users for the new child
            let visible_users = VirtualFS::get_all_visible_users_of_inode(&new_inode);

            let _ = self.metadata.save_inode(Arc::new(new_inode));

            // Reload parent to update children
            if let Ok(Some(p_arc)) = self.metadata.get_inode(parent) {
                let mut p = (*p_arc).clone();
                p.children.insert(name_str.clone(), ino);
                p.nlink += 1;
                let now = SystemTime::now();
                p.mtime = now;
                p.ctime = now;
                let _ = self.metadata.save_inode(Arc::new(p));
            }

            // Propagate visibility
            let affected = VirtualFS::update_visibility_recursive(
                &*self.metadata,
                parent,
                visible_users,
                std::collections::HashSet::new(),
            );
            for (a_ino, a_parent_ino) in affected {
                let _ = self
                    .event_tx
                    .send(crate::common::event::FsEvent::AclUpdated {
                        ino: a_ino,
                        parent_ino: a_parent_ino,
                    });
            }

            if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
                // Broadcast Event
                let _ = self
                    .event_tx
                    .send(crate::common::event::FsEvent::DirectoryCreated {
                        ino,
                        parent_ino: parent,
                        name: name_str,
                    });

                let attr = Self::file_attr(ino, &inode);
                reply.entry(&TTL, &attr, 0);
            } else {
                reply.error(ENOENT);
            }
        } else {
            reply.error(ENOENT);
        }
    }

    pub fn rmdir(&mut self, req: &Request, parent: u64, name: &OsStr, reply: fuser::ReplyEmpty) {
        let name_str = match name.to_str() {
            Some(s) => s.to_string(),
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        let child_ino = if let Ok(Some(parent_inode)) = self.metadata.get_inode(parent) {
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
            if !self.check_acl(
                &parent_inode,
                req.uid(),
                crate::common::inode::Permission::Execute,
            ) {
                reply.error(libc::EACCES);
                return;
            }

            let ino = if let Some(ino) = parent_inode.children.get(&name_str) {
                *ino
            } else {
                reply.error(ENOENT);
                return;
            };

            // Sticky bit チェック
            if (parent_inode.mode & 0o1000) != 0 {
                if let Ok(Some(child_inode)) = self.metadata.get_inode(ino) {
                    if req.uid() != 0
                        && req.uid() != parent_inode.owner_uid
                        && req.uid() != child_inode.owner_uid
                        && !self.admin_uids.contains(&req.uid())
                    {
                        reply.error(libc::EACCES);
                        return;
                    }
                }
            }
            ino
        } else {
            reply.error(ENOENT);
            return;
        };

        if let Ok(Some(child_inode)) = self.metadata.get_inode(child_ino) {
            if child_inode.kind != FileKind::Directory {
                reply.error(ENOTDIR);
                return;
            }
            if !child_inode.children.is_empty() {
                reply.error(ENOTEMPTY);
                return;
            }
        } else {
            reply.error(ENOENT);
            return;
        }

        if let Ok(Some(parent_inode_arc)) = self.metadata.get_inode(parent) {
            let mut parent_inode = (*parent_inode_arc).clone();
            parent_inode.children.remove(&name_str);
            parent_inode.nlink -= 1; // Decrease nlink for ".."
            let now = SystemTime::now();
            parent_inode.mtime = now;
            parent_inode.ctime = now;
            let _ = self.metadata.save_inode(Arc::new(parent_inode));
        }

        // Calculate visibility to remove
        let visible_users = if let Ok(Some(child)) = self.metadata.get_inode(child_ino) {
            VirtualFS::get_all_visible_users_of_inode(&child)
        } else {
            std::collections::HashSet::new()
        };

        // Remove child inode from files
        let _ = self.metadata.remove_inode_data(child_ino);

        if !visible_users.is_empty() {
            let affected = VirtualFS::update_visibility_recursive(
                &*self.metadata,
                parent,
                std::collections::HashSet::new(),
                visible_users,
            );
            for (a_ino, a_parent_ino) in affected {
                let _ = self
                    .event_tx
                    .send(crate::common::event::FsEvent::AclUpdated {
                        ino: a_ino,
                        parent_ino: a_parent_ino,
                    });
            }
        }

        self.save_metadata();

        // Broadcast Event
        let _ = self
            .event_tx
            .send(crate::common::event::FsEvent::DirectoryDeleted {
                ino: child_ino,
                parent_ino: parent,
                name: name_str,
            });

        reply.ok();
    }
}
