use crate::common::metadata::MetadataStore;
use crate::def::VirtualFS;
use crate::inode::FileKind;
use crate::util::TTL;
use fuser::{ReplyCreate, ReplyEmpty, ReplyEntry, ReplyOpen, Request};
use libc::{EEXIST, EISDIR, ENOENT, ENOTDIR};
use std::ffi::OsStr;
use std::sync::Arc;
use std::time::SystemTime;

const READ_MASK: i32 = 4;
const WRITE_MASK: i32 = 2;

impl VirtualFS {
    pub fn mknod(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        mode: u32,
        umask: u32,
        rdev: u32,
        reply: ReplyEntry,
    ) {
        let name_str = match name.to_str() {
            Some(s) => s.to_string(),
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        let parent_inode_arc = match self.metadata.get_inode(parent) {
            Ok(Some(p)) => p,
            Ok(None) => {
                reply.error(ENOENT);
                return;
            }
            Err(e) => {
                self.log_error(
                    parent,
                    None,
                    None,
                    &format!("mknod: failed to get parent inode: {}", e),
                );
                reply.error(libc::EIO);
                return;
            }
        };
        let parent_inode = (*parent_inode_arc).clone();

        if parent_inode.kind != FileKind::Directory {
            reply.error(ENOTDIR);
            return;
        }

        // Parent dir write check (ACL-based)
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
                    &format!("mknod: next_inode failed: {}", e),
                );
                reply.error(libc::EIO);
                return;
            }
        };

        let file_type = mode & libc::S_IFMT;
        let kind = match file_type {
            libc::S_IFREG => FileKind::File,
            libc::S_IFDIR => FileKind::Directory,
            libc::S_IFCHR => FileKind::CharDevice,
            libc::S_IFBLK => FileKind::BlockDevice,
            libc::S_IFIFO => FileKind::NamedPipe,
            libc::S_IFSOCK => FileKind::Socket,
            _ => FileKind::File, // Default
        };

        // GID inheritance
        let parent_gid = if (parent_inode.mode & 0o2000) != 0 {
            parent_inode.owner_gid
        } else {
            req.gid()
        };

        let (owner_uid, owner_gid) = if parent_inode.acl.inherit_owner {
            (parent_inode.owner_uid, parent_inode.owner_gid)
        } else {
            (req.uid(), parent_gid)
        };

        // Create new inode
        let new_inode = Self::new_inode(
            ino,
            name_str.clone(),
            None,
            kind.clone(),
            parent,
            0,
            rdev,
            owner_uid,
            owner_gid,
            mode,
            umask,
            Some(&parent_inode.acl),
            self.metadata.get_storage_mode(),
        );

        if let Err(e) = self.metadata.save_inode(Arc::new(new_inode)) {
            self.log_error(ino, None, None, &format!("mknod: save_inode failed: {}", e));
            reply.error(libc::EIO);
            return;
        }
        if let Err(e) = self.metadata.link_child(parent, &name_str, ino) {
            let _ = self.metadata.remove_inode(ino);
            self.log_error(
                parent,
                None,
                None,
                &format!("mknod: link_child failed: {}", e),
            );
            reply.error(libc::EIO);
            return;
        }

        // Propagate visibility
        Self::propagate_visibility(&*self.metadata, parent);

        let inode = self.metadata.get_inode(ino).unwrap().unwrap();

        // Broadcast Event
        let _ = self
            .event_tx
            .send(crate::common::event::FsEvent::FileCreated {
                ino,
                parent_ino: parent,
                name: name_str,
            });

        let attr = Self::file_attr(ino, &inode);
        reply.entry(&TTL, &attr, 0);
    }

    pub fn create(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        mode: u32,
        umask: u32,
        flags: i32,
        reply: ReplyCreate,
    ) {
        let name_str = match name.to_str() {
            Some(s) => s.to_string(),
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        let parent_inode_arc = match self.metadata.get_inode(parent) {
            Ok(Some(p)) => p,
            _ => {
                reply.error(ENOENT);
                return;
            }
        };
        let parent_inode = (*parent_inode_arc).clone();

        if parent_inode.kind != FileKind::Directory {
            reply.error(ENOTDIR);
            return;
        }

        // Parent dir write check (ACL-based)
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
                    &format!("create: next_inode failed: {}", e),
                );
                reply.error(libc::EIO);
                return;
            }
        };

        // GID inheritance
        let parent_gid = if (parent_inode.mode & 0o2000) != 0 {
            parent_inode.owner_gid
        } else {
            req.gid()
        };

        let (owner_uid, owner_gid) = if parent_inode.acl.inherit_owner {
            (parent_inode.owner_uid, parent_inode.owner_gid)
        } else {
            (req.uid(), parent_gid)
        };

        // Create new inode
        let mut new_inode = Self::new_inode(
            ino,
            name_str.clone(),
            None,
            FileKind::File,
            parent,
            0,
            0,
            owner_uid,
            owner_gid,
            mode,
            umask,
            Some(&parent_inode.acl),
            self.metadata.get_storage_mode(),
        );

        // Optimization: Initialize as inline_pattern=0 (size 0)
        // No physical file creation needed!
        new_inode.inline_pattern = Some(0);

        if let Err(e) = self.metadata.save_inode(Arc::new(new_inode.clone())) {
            self.log_error(
                ino,
                None,
                None,
                &format!("create: save_inode failed: {}", e),
            );
            reply.error(libc::EIO);
            return;
        }
        if let Err(e) = self.metadata.link_child(parent, &name_str, ino) {
            let _ = self.metadata.remove_inode(ino);
            self.log_error(
                parent,
                None,
                None,
                &format!("create: link_child failed: {}", e),
            );
            reply.error(libc::EIO);
            return;
        }

        // Propagate visibility
        let affected = Self::propagate_visibility(&*self.metadata, parent);
        for (a_ino, a_parent_ino) in affected {
            let _ = self
                .event_tx
                .send(crate::common::event::FsEvent::AclUpdated {
                    ino: a_ino,
                    parent_ino: a_parent_ino,
                });
        }

        let inode = self.metadata.get_inode(ino).unwrap().unwrap();
        let attr = Self::file_attr(ino, &inode);

        // Broadcast Event
        let _ = self
            .event_tx
            .send(crate::common::event::FsEvent::FileCreated {
                ino,
                parent_ino: parent,
                name: name_str,
            });

        // Open the newly created file
        match self.metadata.open(ino, flags) {
            Ok(backend_file) => {
                let fh = self.next_fh;
                self.next_fh += 1;
                {
                    let mut open_files = self.open_files.lock().unwrap();
                    open_files.insert(
                        fh,
                        crate::def::OpenedFile {
                            ino,
                            file: backend_file,
                        },
                    );
                }
                reply.created(&TTL, &attr, 0, fh, flags as u32);
            }
            Err(e) => {
                reply.error(e);
            }
        }
    }

    pub fn open(&mut self, req: &Request, ino: u64, flags: i32, reply: ReplyOpen) {
        let inode_arc = match self.metadata.get_inode(ino) {
            Ok(Some(i)) => i,
            _ => {
                reply.error(libc::ENOENT);
                return;
            }
        };
        let inode = (*inode_arc).clone();

        if inode.kind == FileKind::Directory {
            reply.error(EISDIR);
            return;
        }

        // ACL Check
        let access_mask = match flags & libc::O_ACCMODE {
            libc::O_RDONLY => READ_MASK,
            libc::O_WRONLY => WRITE_MASK,
            libc::O_RDWR => READ_MASK | WRITE_MASK,
            _ => READ_MASK,
        };
        if (access_mask & READ_MASK) != 0
            && !self.check_acl(&inode, req.uid(), crate::common::inode::Permission::Read)
        {
            reply.error(libc::EACCES);
            return;
        }
        if (access_mask & WRITE_MASK) != 0
            && !self.check_acl(&inode, req.uid(), crate::common::inode::Permission::Write)
        {
            reply.error(libc::EACCES);
            return;
        }

        // Delegate to RoutingMetadataStore
        match self.metadata.open(ino, flags) {
            Ok(backend_file) => {
                if (flags & libc::O_TRUNC) != 0 && (access_mask & WRITE_MASK) != 0 {
                    if let Err(err) = self.update_content_metadata(ino, Some(0)) {
                        reply.error(err);
                        return;
                    }
                }

                let fh = self.next_fh;
                self.next_fh += 1;
                let mut open_files = self.open_files.lock().unwrap();
                open_files.insert(
                    fh,
                    crate::def::OpenedFile {
                        ino,
                        file: backend_file,
                    },
                );
                reply.opened(fh, flags as u32);
            }
            Err(e) => {
                reply.error(e);
            }
        }
    }

    pub fn read(
        &mut self,
        _req: &Request,
        ino: u64,
        fh: u64,
        offset: i64,
        size: u32,
        _flags: i32,
        _lock_owner: Option<u64>,
        reply: fuser::ReplyData,
    ) {
        // Check inline pattern first (Global optimization)
        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            if let Some(pattern) = inode.inline_pattern {
                let file_size = inode.size as i64;
                if offset >= file_size {
                    reply.data(&[]);
                    return;
                }
                let read_len = std::cmp::min(size as i64, file_size - offset) as usize;
                let data = vec![pattern; read_len];
                reply.data(&data);
                return;
            }
        }

        let mut open_files = self.open_files.lock().unwrap();
        if let Some(opened) = open_files.get_mut(&fh) {
            use std::io::{Read, Seek, SeekFrom};
            let file = &mut opened.file;
            if let Err(e) = file.seek(SeekFrom::Start(offset as u64)) {
                reply.error(e.raw_os_error().unwrap_or(libc::EIO));
                return;
            }
            let mut data = vec![0; size as usize];
            match file.read(&mut data) {
                Ok(n) => {
                    reply.data(&data[..n]);
                }
                Err(e) => {
                    reply.error(e.raw_os_error().unwrap_or(libc::EIO));
                }
            }
        } else {
            reply.error(libc::EBADF);
        }
    }

    pub fn write(
        &mut self,
        _req: &Request,
        ino: u64,
        fh: u64,
        offset: i64,
        data: &[u8],
        _write_flags: u32,
        _flags: i32,
        _lock_owner: Option<u64>,
        reply: fuser::ReplyWrite,
    ) {
        // Inline pattern check (Global optimization)
        if let Ok(Some(inode_arc)) = self.metadata.get_inode(ino) {
            let inode = (*inode_arc).clone();
            if let Some(pattern) = inode.inline_pattern {
                let matches = data.iter().all(|&b| b == pattern);
                if matches {
                    if !data.is_empty() {
                        let far_end = (offset as u64) + (data.len() as u64);
                        let new_size = inode.size.max(far_end);
                        if let Err(err) = self.update_content_metadata(ino, Some(new_size)) {
                            reply.error(err);
                            return;
                        }
                    }
                    reply.written(data.len() as u32);
                    return;
                }
                // Materialization should be handled by backend or VirtualFS
                // For now, if it doesn't match, we fall through to backend write
            }
        }

        let mut open_files = self.open_files.lock().unwrap();
        if let Some(opened) = open_files.get_mut(&fh) {
            use std::io::{Seek, SeekFrom, Write};
            let file = &mut opened.file;
            if let Err(e) = file.seek(SeekFrom::Start(offset as u64)) {
                reply.error(e.raw_os_error().unwrap_or(libc::EIO));
                return;
            }
            match file.write(data) {
                Ok(n) => {
                    if n > 0 {
                        let far_end = (offset as u64) + (n as u64);
                        let new_size = match self.metadata.get_inode(ino) {
                            Ok(Some(inode_arc)) => Some(inode_arc.size.max(far_end)),
                            Ok(None) => {
                                reply.error(libc::ENOENT);
                                return;
                            }
                            Err(_) => {
                                reply.error(libc::EIO);
                                return;
                            }
                        };
                        if let Err(err) = self.update_content_metadata(ino, new_size) {
                            reply.error(err);
                            return;
                        }
                    }
                    reply.written(n as u32);
                }
                Err(e) => {
                    reply.error(e.raw_os_error().unwrap_or(libc::EIO));
                }
            }
        } else {
            reply.error(libc::EBADF);
        }
    }

    pub fn release(
        &mut self,
        _req: &Request,
        _ino: u64,
        fh: u64,
        flags: i32,
        _lock_owner: Option<u64>,
        _flush: bool,
        reply: ReplyEmpty,
    ) {
        let mut open_files = self.open_files.lock().unwrap();

        // Remove file handle first
        if let Some(opened) = open_files.remove(&fh) {
            let ino = opened.ino;
            let file = opened.file;
            let access_mask = match flags & libc::O_ACCMODE {
                libc::O_RDONLY => READ_MASK,
                libc::O_WRONLY => WRITE_MASK,
                libc::O_RDWR => READ_MASK | WRITE_MASK,
                _ => READ_MASK,
            };

            if (access_mask & WRITE_MASK) != 0 {
                // Was open for write. Calculate Hash.
                drop(file); // Close handle

                if let Ok(Some(inode_arc)) = self.metadata.get_inode(ino) {
                    if inode_arc.inline_pattern.is_some() {
                        // Metadata only, no dedupe needed
                    } else if inode_arc.file_uuid.is_some() {
                        // Skip background tasks for benchmark files to avoid overhead and clutter
                        if inode_arc.name.starts_with(".noscan_benchmark") {
                            return;
                        }

                        // BACKGROUND DEDUP: Send to worker
                        if let Err(e) = self.dedup_sender.send(ino) {
                            self.log_error(
                                ino,
                                None,
                                None,
                                &format!("Failed to queue dedup task for {}: {}", ino, e),
                            );
                        }
                    }
                    let _ = self
                        .event_tx
                        .send(crate::common::event::FsEvent::FileModified {
                            ino: inode_arc.id,
                            parent_ino: inode_arc.parent_id,
                        });
                }
            }
        }
        reply.ok();
    }

    pub fn flush(
        &mut self,
        _req: &Request,
        ino: u64,
        fh: u64,
        _lock_owner: u64,
        reply: ReplyEmpty,
    ) {
        let mut open_files = self.open_files.lock().unwrap();
        if let Some(opened) = open_files.get_mut(&fh) {
            match opened.file.sync_all() {
                Ok(_) => {}
                Err(e) => {
                    self.log_error(
                        ino,
                        None,
                        None,
                        &format!("Flush failed (fh: {}): {}", fh, e),
                    );
                    reply.error(libc::EIO);
                    return;
                }
            }
        }
        reply.ok();
    }

    pub fn fsync(&mut self, _req: &Request, ino: u64, fh: u64, _datasync: bool, reply: ReplyEmpty) {
        let mut open_files = self.open_files.lock().unwrap();
        if let Some(opened) = open_files.get_mut(&fh) {
            match opened.file.sync_all() {
                Ok(_) => {
                    reply.ok();
                }
                Err(e) => {
                    self.log_error(
                        ino,
                        None,
                        None,
                        &format!("Fsync failed (fh: {}): {}", fh, e),
                    );
                    reply.error(libc::EIO);
                }
            }
        } else {
            reply.error(libc::EBADF);
        }
    }

    pub fn fallocate(
        &mut self,
        _req: &Request,
        ino: u64,
        fh: u64,
        offset: i64,
        length: i64,
        mode: i32,
        reply: ReplyEmpty,
    ) {
        let mut open_files = self.open_files.lock().unwrap();
        if let Some(opened) = open_files.get_mut(&fh) {
            match opened.file.fallocate(mode, offset, length) {
                Ok(_) => {
                    if let Ok(Some(inode_arc)) = self.metadata.get_inode(ino) {
                        let mut inode = (*inode_arc).clone();
                        let keep_size = (mode & libc::FALLOC_FL_KEEP_SIZE) != 0;
                        if !keep_size {
                            let new_len = (offset + length) as u64;
                            if new_len > inode.size {
                                inode.size = new_len;
                            }
                        }
                        inode.ctime = SystemTime::now();
                        inode.mtime = SystemTime::now();
                        let _ = self.metadata.save_inode(Arc::new(inode));
                    }
                    reply.ok();
                }
                Err(e) => {
                    reply.error(e.raw_os_error().unwrap_or(libc::EIO));
                }
            }
        } else {
            // Fallback: Open a temporary handle if fh is invalid (some clients might do this)
            // But usually we should have fh.
            reply.error(libc::EBADF);
        }
    }

    pub fn unlink(&mut self, req: &Request, parent: u64, name: &OsStr, reply: ReplyEmpty) {
        let name_str = match name.to_str() {
            Some(s) => s.to_string(),
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        let parent_inode_arc = match self.metadata.get_inode(parent) {
            Ok(Some(p)) => p,
            _ => {
                reply.error(ENOENT);
                return;
            }
        };
        let parent_inode = (*parent_inode_arc).clone();

        // Parent directory Write permission check (for deletion)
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

        let ino = match self.metadata.lookup(parent, &name_str) {
            Ok(Some(i)) => i,
            _ => {
                reply.error(ENOENT);
                return;
            }
        };

        // Sticky bit check
        if (parent_inode.mode & 0o1000) != 0 {
            if let Ok(Some(child_inode)) = self.metadata.get_inode(ino) {
                let is_admin = req.uid() == 0 || self.is_admin_uid(req.uid());
                if !is_admin
                    && req.uid() != parent_inode.owner_uid
                    && req.uid() != child_inode.owner_uid
                {
                    reply.error(libc::EPERM); // or EACCES
                    return;
                }
            }
        }

        let inode_arc = match self.metadata.get_inode(ino) {
            Ok(Some(i)) => i,
            _ => {
                reply.error(ENOENT);
                return;
            }
        };
        let inode = (*inode_arc).clone(); // Clone for ownership to use in refcount logic

        // A hard-linked file survives as long as another name points at it.
        let other_links_remain = inode.nlink > 1;

        if let Err(e) = self.metadata.unlink_child(parent, &name_str) {
            self.log_error(parent, None, None, &format!("unlink: unlink_child failed: {}", e));
            reply.error(libc::EIO);
            return;
        }
        if !other_links_remain {
            // Data first: remove_inode_data needs the row to find the blob.
            let _ = self.metadata.remove_inode_data(ino);
            let _ = self.metadata.remove_inode(ino);
        }

        // Propagate visibility removal
        Self::propagate_visibility(&*self.metadata, parent);

        // Broadcast Event (uuid lets the RAG event worker queue rag_delete)
        let _ = self
            .event_tx
            .send(crate::common::event::FsEvent::FileDeleted {
                ino,
                parent_ino: parent,
                name: name_str,
                file_uuid: inode.file_uuid.clone(),
            });

        reply.ok();
    }

    pub fn rename(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        newparent: u64,
        newname: &OsStr,
        _flags: u32,
        reply: ReplyEmpty,
    ) {
        let name_str = match name.to_str() {
            Some(s) => s.to_string(),
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };
        let newname_str = match newname.to_str() {
            Some(s) => s.to_string(),
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        let old_parent_arc = match self.metadata.get_inode(parent) {
            Ok(Some(p)) => p,
            _ => {
                reply.error(ENOENT);
                return;
            }
        };
        let old_parent = (*old_parent_arc).clone();

        if old_parent.kind != FileKind::Directory {
            reply.error(ENOTDIR);
            return;
        }

        if !self.check_acl(
            &old_parent,
            req.uid(),
            crate::common::inode::Permission::Write,
        ) {
            reply.error(libc::EACCES);
            return;
        }
        if !self.check_acl(
            &old_parent,
            req.uid(),
            crate::common::inode::Permission::Execute,
        ) {
            reply.error(libc::EACCES);
            return;
        }

        let ino = match self.metadata.lookup(parent, &name_str) {
            Ok(Some(i)) => i,
            _ => {
                reply.error(ENOENT);
                return;
            }
        };

        // Sticky bit check for source
        if (old_parent.mode & 0o1000) != 0 {
            if let Ok(Some(child_inode)) = self.metadata.get_inode(ino) {
                if req.uid() != 0
                    && req.uid() != old_parent.owner_uid
                    && req.uid() != child_inode.owner_uid
                    && !self.is_admin_uid(req.uid())
                {
                    reply.error(libc::EPERM);
                    return;
                }
            }
        }

        let new_parent = if parent == newparent {
            old_parent.clone()
        } else {
            match self.metadata.get_inode(newparent) {
                Ok(Some(i)) => (*i).clone(),
                _ => {
                    reply.error(ENOENT);
                    return;
                }
            }
        };

        if !self.check_acl(
            &new_parent,
            req.uid(),
            crate::common::inode::Permission::Write,
        ) {
            reply.error(libc::EACCES);
            return;
        }
        if !self.check_acl(
            &new_parent,
            req.uid(),
            crate::common::inode::Permission::Execute,
        ) {
            reply.error(libc::EACCES);
            return;
        }

        if let Ok(Some(existing_ino)) = self.metadata.lookup(newparent, &newname_str) {
            if existing_ino == ino {
                // Renaming a hard link onto itself is a successful no-op.
                reply.ok();
                return;
            }
            // Target exists. Check if it is a directory and not empty.
            if let Ok(Some(existing_inode_arc)) = self.metadata.get_inode(existing_ino) {
                let existing_inode = (*existing_inode_arc).clone();
                if existing_inode.kind == FileKind::Directory {
                    let empty = self
                        .metadata
                        .readdir(existing_ino)
                        .map(|entries| entries.is_empty())
                        .unwrap_or(false);
                    if !empty {
                        reply.error(libc::ENOTEMPTY);
                        return;
                    }
                }

                // Sticky bit check for destination parent
                if (new_parent.mode & 0o1000) != 0 {
                    if req.uid() != 0
                        && req.uid() != new_parent.owner_uid
                        && req.uid() != existing_inode.owner_uid
                        && !self.is_admin_uid(req.uid())
                    {
                        reply.error(libc::EPERM);
                        return;
                    }
                }

                // Replace the existing target.
                let _ = self.metadata.unlink_child(newparent, &newname_str);
                if existing_inode.nlink <= 1 {
                    let _ = self.metadata.remove_inode_data(existing_ino);
                    let _ = self.metadata.remove_inode(existing_ino);
                }
            }
        }

        if let Err(e) = self
            .metadata
            .rename_entry(parent, &name_str, newparent, &newname_str)
        {
            self.log_error(ino, None, None, &format!("rename: rename_entry failed: {}", e));
            reply.error(libc::EIO);
            return;
        }

        self.save_metadata();

        // Visibility follows the subtree: refresh both sides of the move.
        Self::propagate_visibility(&*self.metadata, parent);
        if parent != newparent {
            Self::propagate_visibility(&*self.metadata, newparent);
        }

        // Broadcast Event
        let _ = self.event_tx.send(crate::common::event::FsEvent::Renamed {
            ino,
            old_parent_ino: parent,
            new_parent_ino: newparent,
            old_name: name_str,
            new_name: newname_str,
        });

        reply.ok();
    }
}
