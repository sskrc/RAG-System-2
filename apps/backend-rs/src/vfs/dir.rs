use crate::common::metadata::{MetadataStore, RemoveDirOutcome};
use crate::vfs::def::DirEntrySnapshot;
use crate::vfs::def::{refuse_new_name, VirtualFS};
use crate::common::inode::FileKind;
use crate::util::ttl_for;
use fuser::{FileType, ReplyDirectory, ReplyEmpty, ReplyEntry, ReplyOpen};
use crate::vfs::def::Caller;
use libc::{EEXIST, ENOENT, ENOTDIR, ENOTEMPTY};
use std::ffi::OsStr;
use std::sync::Arc;

impl VirtualFS {
    pub fn opendir(&self, req: &Caller, ino: u64, _flags: i32, reply: ReplyOpen) {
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
            for child in self.metadata.get_children_metadata(ino).unwrap_or_default() {
                // Filter: Only add visible children
                if self.is_visible(&child, req.uid(), req.gid()) {
                    entries.push(DirEntrySnapshot {
                        name: child.name.clone(),
                        ino: child.id,
                        kind: child.kind.clone(),
                    });
                }
            }

            let fh = self.next_handle();

            self.open_dirs
                .lock()
                .insert(fh, crate::vfs::def::OpenedDir { ino, entries });

            reply.opened(fh, crate::vfs::def::OPEN_REPLY_FLAGS);
        } else {
            reply.error(ENOENT);
        }
    }

    pub fn readdir(
        &self,
        _req: &Caller,
        ino: u64,
        fh: u64,
        offset: i64,
        mut reply: ReplyDirectory,
    ) {
        let open_dirs = self.open_dirs.lock();
        if let Some(opened) = open_dirs.get(&fh) {
            let entries = &opened.entries;
            // . and .. are virtual
            if offset == 0 && reply.add(ino, 1, FileType::Directory, ".") {
                return;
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
        &self,
        _req: &Caller,
        _ino: u64,
        fh: u64,
        _flags: i32,
        reply: ReplyEmpty,
    ) {
        self.open_dirs.lock().remove(&fh);
        reply.ok();
    }

    pub fn mkdir(
        &self,
        req: &Caller,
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
        if let Some(errno) = refuse_new_name(&name_str) {
            reply.error(errno);
            return;
        }

        if let Ok(Some(parent_inode)) = self.metadata.get_inode(parent) {
            if parent_inode.kind != FileKind::Directory {
                reply.error(ENOTDIR);
                return;
            }
            // A folder's path is kept whole in a row of its own (SD-12).
            if let Ok(Some(parent_path)) = self.metadata.get_path(parent) {
                if crate::common::names::ensure_path_fits(&parent_path, &name_str).is_err() {
                    reply.error(libc::ENAMETOOLONG);
                    return;
                }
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
            if matches!(self.metadata.lookup(parent, &name_str), Ok(Some(_))) {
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

            // The URL UUID is issued here, in the same INSERT as the rest of
            // the inode. It used to be minted lazily by `inode_for_response`,
            // which made read-only API calls take the global write mutex
            // (remaining.md W-6). Every other directory-creating path — the
            // API, WebDAV MKCOL, the local_fs backend — already assigned one;
            // `mkdir` was the only one that did not.
            let new_inode = Self::new_inode(
                ino,
                name_str.clone(),
                Some(uuid::Uuid::new_v4().to_string()),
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

            // Inode and name in one transaction; a name taken in a race is EEXIST
            // and leaves no unreachable inode (PA-78).
            if let Err(e) = self.metadata.create_linked_inode(Arc::new(new_inode), parent, &name_str) {
                self.log_error(parent, None, None, &format!("mkdir: create_linked_inode failed: {}", e));
                reply.error(if e.to_string().contains("already exists") { EEXIST } else { libc::EIO });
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
                reply.entry(&ttl_for(&inode), &attr, 0);
            } else {
                reply.error(ENOENT);
            }
        } else {
            reply.error(ENOENT);
        }
    }

    pub fn rmdir(&self, req: &Caller, parent: u64, name: &OsStr, reply: fuser::ReplyEmpty) {
        match self.rmdir_inner(req, parent, name) {
            Ok(()) => reply.ok(),
            Err(errno) => reply.error(errno),
        }
    }

    /// `rmdir`'s work, answering with the errno instead of a reply (the
    /// tests call this).
    pub(super) fn rmdir_inner(&self, req: &Caller, parent: u64, name: &OsStr) -> Result<(), i32> {
        let name_str = match name.to_str() {
            Some(s) => s.to_string(),
            None => return Err(libc::EILSEQ),
        };

        let child_ino = if let Ok(Some(parent_inode)) = self.metadata.get_inode(parent) {
            if parent_inode.kind != FileKind::Directory {
                return Err(ENOTDIR);
            }
            let ino = match self.metadata.lookup(parent, &name_str) {
                Ok(Some(ino)) => ino,
                _ => return Err(ENOENT),
            };
            let Ok(Some(child_inode)) = self.metadata.get_inode(ino) else {
                return Err(ENOENT);
            };
            self.authorize_unlink(req.uid(), req.gid(), &parent_inode, &child_inode)?;
            ino
        } else {
            return Err(ENOENT);
        };

        if let Ok(Some(child_inode)) = self.metadata.get_inode(child_ino) {
            if child_inode.kind != FileKind::Directory {
                return Err(ENOTDIR);
            }
            if !self
                .metadata
                .readdir(child_ino)
                .map(|entries| entries.is_empty())
                .unwrap_or(false)
            {
                return Err(ENOTEMPTY);
            }
        } else {
            return Err(ENOENT);
        }
        self.after_authorized("source");

        // The name, the emptiness and the directory's row in one step
        // (SE-19, SE-21): checked before, an entry that arrived in between
        // went with the row's cascade, nameless, and a name swapped by a
        // move took the wrong folder's row.
        match self.metadata.remove_empty_directory(parent, &name_str, child_ino) {
            Ok(RemoveDirOutcome::Removed) => {}
            // As if this had run before the name was moved.
            Ok(RemoveDirOutcome::NameChanged) => return Err(ENOENT),
            Ok(RemoveDirOutcome::NotADirectory) => return Err(ENOTDIR),
            Ok(RemoveDirOutcome::NotEmpty) => return Err(ENOTEMPTY),
            Err(e) => {
                self.log_error(parent, None, None, &format!("rmdir: remove_empty_directory failed: {}", e));
                return Err(libc::EIO);
            }
        }

        // Whatever the backend keeps of it besides the row. On a file system
        // backend the directory is already gone with the name, and the call
        // would remove one made at that path since (SE-21).
        if !self.metadata.removes_directory_with_its_name(child_ino) {
            let _ = self.metadata.remove_inode_data(child_ino);
        }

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

        // Broadcast Event
        let _ = self
            .event_tx
            .send(crate::common::event::FsEvent::DirectoryDeleted {
                ino: child_ino,
                parent_ino: parent,
                name: name_str,
            });

        Ok(())
    }
}
