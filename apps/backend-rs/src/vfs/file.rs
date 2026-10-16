use crate::common::event::FsEvent;
use crate::common::metadata::{MetadataStore, RenameOutcome, UnlinkOutcome};
use crate::vfs::def::{refuse_new_name, VirtualFS, WRITE_METADATA_FLUSH_INTERVAL};
use crate::common::inode::{FileKind, Inode};
use crate::util::ttl_for;
use fuser::{ReplyCreate, ReplyEmpty, ReplyEntry, ReplyOpen};
use crate::vfs::def::Caller;
use libc::{EEXIST, EISDIR, ENOENT, ENOTDIR};
use std::ffi::OsStr;
use std::sync::Arc;

const READ_MASK: i32 = 4;
const WRITE_MASK: i32 = 2;

impl VirtualFS {
    pub fn mknod(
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
            libc::S_IFIFO => FileKind::NamedPipe,
            libc::S_IFSOCK => FileKind::Socket,
            // No device nodes: the store keeps no device number, so one
            // came back as (0, 0) after a restart, and a device of this
            // storage is not one of the machine's anyway (`nodev`).
            libc::S_IFCHR | libc::S_IFBLK => {
                reply.error(libc::EPERM);
                return;
            }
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
        let mut new_inode = Self::new_inode(
            ino,
            name_str.clone(),
            None,
            kind.clone(),
            parent,
            0,
            owner_uid,
            owner_gid,
            mode,
            umask,
            Some(&parent_inode.acl),
            self.metadata.get_storage_mode(),
        );
        // A regular file starts empty, like one from create(): with neither a
        // blob nor an inline pattern, every open of it was ENOENT (PA-131).
        if kind == FileKind::File {
            new_inode.inline_pattern = Some(0);
        }

        // Inode and name in one transaction; a name taken in a race is EEXIST
        // and leaves no unreachable inode (PA-78).
        if let Err(e) = self.metadata.create_linked_inode(Arc::new(new_inode), parent, &name_str) {
            self.log_error(parent, None, None, &format!("mknod: create_linked_inode failed: {}", e));
            reply.error(if e.to_string().contains("already exists") { EEXIST } else { libc::EIO });
            return;
        }

        self.refresh_visibility_from(parent);

        let Some(inode) = self.read_back_created(parent, ino, "mknod") else {
            reply.error(libc::EIO);
            return;
        };

        self.send_event(FsEvent::FileCreated {
            ino,
            parent_ino: parent,
            name: name_str,
        });

        let attr = Self::file_attr(ino, &inode);
        reply.entry(&ttl_for(&inode), &attr, 0);
    }

    /// The inode create / mknod just stored, read back for the reply. A
    /// backend that did not really create it (or a lookup error) is logged
    /// and answered EIO: this ran `unwrap().unwrap()`, and a panic here is
    /// on the FUSE session thread, which takes the whole process down (PA-28).
    fn read_back_created(&self, parent: u64, ino: u64, op: &str) -> Option<Arc<Inode>> {
        match self.metadata.get_inode(ino) {
            Ok(Some(inode)) => Some(inode),
            Ok(None) => {
                self.log_error(
                    parent,
                    None,
                    None,
                    &format!("{op}: inode {ino} was not there after it was created"),
                );
                None
            }
            Err(e) => {
                self.log_error(parent, None, None, &format!("{op}: failed to read inode {ino} back: {e}"));
                None
            }
        }
    }

    pub fn create(
        &self,
        req: &Caller,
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
        if let Some(errno) = refuse_new_name(&name_str) {
            reply.error(errno);
            return;
        }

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

        // Inode and name in one transaction; a name taken in a race is EEXIST
        // and leaves no unreachable inode (PA-78).
        if let Err(e) = self.metadata.create_linked_inode(Arc::new(new_inode.clone()), parent, &name_str) {
            self.log_error(parent, None, None, &format!("create: create_linked_inode failed: {}", e));
            reply.error(if e.to_string().contains("already exists") { EEXIST } else { libc::EIO });
            return;
        }
        // The handle create returns writes as the caller. In an
        // `inherit_owner` folder the file is the folder owner's, so the owner
        // cannot stand in for the author (SR-12).
        if owner_uid != req.uid() {
            self.note_content_writer(ino, req.uid());
        }

        self.refresh_visibility_from(parent);

        let Some(inode) = self.read_back_created(parent, ino, "create") else {
            reply.error(libc::EIO);
            return;
        };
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
                let writable = (flags & libc::O_ACCMODE) != libc::O_RDONLY;
                let inline_pattern = self.resolve_open_inline_pattern(ino, &inode);
                // An unlink on another thread can already have taken the name.
                match self.register_handle(crate::vfs::def::OpenedFile::new(
                    ino,
                    backend_file,
                    writable,
                    inline_pattern,
                )) {
                    Ok(fh) => reply.created(
                        &ttl_for(&inode),
                        &attr,
                        0,
                        fh,
                        crate::vfs::def::OPEN_REPLY_FLAGS,
                    ),
                    Err(errno) => reply.error(errno),
                }
            }
            Err(e) => {
                reply.error(e);
            }
        }
    }

    pub fn open(&self, req: &Caller, ino: u64, flags: i32, reply: ReplyOpen) {
        match self.open_inner(req, ino, flags) {
            Ok(fh) => reply.opened(fh, crate::vfs::def::OPEN_REPLY_FLAGS),
            Err(errno) => reply.error(errno),
        }
    }

    /// `open`'s work, answering with the handle or the errno instead of a
    /// reply (the tests call this).
    pub(super) fn open_inner(&self, req: &Caller, ino: u64, flags: i32) -> Result<u64, i32> {
        // Unlinked, its blob about to go (`queue_removal`).
        if self.is_being_removed(ino) {
            return Err(libc::ENOENT);
        }
        let inode_arc = match self.metadata.get_inode(ino) {
            Ok(Some(i)) => i,
            _ => return Err(libc::ENOENT),
        };
        let inode = (*inode_arc).clone();

        if inode.kind == FileKind::Directory {
            return Err(EISDIR);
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
            return Err(libc::EACCES);
        }
        if (access_mask & WRITE_MASK) != 0
            && !self.check_acl(&inode, req.uid(), crate::common::inode::Permission::Write)
        {
            return Err(libc::EACCES);
        }

        // Delegate to RoutingMetadataStore
        let backend_file = self.metadata.open(ino, flags)?;
        // Opening for writing writes nothing: the author is recorded where
        // the content changes (`write`, `fallocate`, a size change in
        // `setattr`), and here only for the truncation, which empties the
        // file. A record made at the open let a user who opened a file
        // without writing take over a reference another user had written
        // into it, and made the reference resolve to what only the opener
        // can read (SE-18).
        if (flags & libc::O_TRUNC) != 0 && (access_mask & WRITE_MASK) != 0 {
            self.update_content_metadata(ino, Some(0))?;
            self.note_content_writer(ino, req.uid());
        }

        let writable = (access_mask & WRITE_MASK) != 0;
        let inline_pattern = self.resolve_open_inline_pattern(ino, &inode);
        self.register_handle(crate::vfs::def::OpenedFile::new(
            ino,
            backend_file,
            writable,
            inline_pattern,
        ))
    }

    /// The `inline_pattern` a freshly opened handle should carry.
    ///
    /// `before` is the inode as it looked *before* `MetadataStore::open`, which
    /// materializes an inline file when it is opened for write. An inode that
    /// was not inline then cannot have become inline (only `create` sets a
    /// pattern), so the common case costs nothing; only a file that was inline
    /// is read back to see whether the backend materialized it.
    pub(super) fn resolve_open_inline_pattern(&self, ino: u64, before: &Inode) -> Option<u8> {
        before.inline_pattern?;
        self.metadata
            .get_inode(ino)
            .ok()
            .flatten()
            .and_then(|after| after.inline_pattern)
    }

    /// `inline_pattern` for the handle `fh`. An `fh` that is not open falls
    /// back to the inode, so a stray handle still answers the way it did
    /// before the pattern moved onto the handle (`read` / `write` go on to
    /// reply `EBADF` for it either way).
    pub(super) fn handle_inline_pattern(&self, fh: u64, ino: u64) -> Option<u8> {
        let known = {
            let open_files = self.open_files.lock();
            open_files.get(&fh).map(|opened| opened.inline_pattern)
        };
        match known {
            Some(pattern) => pattern,
            None => self
                .metadata
                .get_inode(ino)
                .ok()
                .flatten()
                .and_then(|inode| inode.inline_pattern),
        }
    }

    pub fn read(
        &self,
        req: &Caller,
        ino: u64,
        fh: u64,
        offset: i64,
        size: u32,
        _flags: i32,
        _lock_owner: Option<u64>,
        reply: fuser::ReplyData,
    ) {
        match self.read_handle(req.uid(), req.gid(), fh, ino, offset, size) {
            Ok(data) => reply.data(&data),
            Err(err) => reply.error(err),
        }
    }

    /// `read` without the request: up to `size` bytes of `fh` at `offset`.
    pub(crate) fn read_handle(
        &self,
        uid: u32,
        gid: u32,
        fh: u64,
        ino: u64,
        offset: i64,
        size: u32,
    ) -> Result<Vec<u8>, i32> {
        // Inline files are served from the pattern instead of the backend
        // handle (which is a `NullFile` for them). The answer was resolved when
        // the handle was opened, so a file with real content no longer pays a
        // `get_inode()` — 3 SQL queries — per chunk (settled-limits-and-non-issues-2026-10-13.md).
        if let Some(pattern) = self.handle_inline_pattern(fh, ino) {
            // The size still comes from the inode: a write of matching bytes on
            // another handle grows an inline file without materializing it.
            if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
                if inode.inline_pattern.is_some() {
                    let file_size = inode.size as i64;
                    if offset >= file_size {
                        return Ok(Vec::new());
                    }
                    let read_len = std::cmp::min(size as i64, file_size - offset) as usize;
                    return Ok(vec![pattern; read_len]);
                }
                // Another handle materialized and wrote the file since this
                // one opened it inline: it has no real file under it yet, and
                // went on answering the pattern (PA-128).
                self.attach_materialized_file(fh, ino)?;
            }
        }

        let file = {
            let mut open_files = self.open_files.lock();
            let Some(opened) = open_files.get_mut(&fh) else {
                return Err(libc::EBADF);
            };
            if !opened.audited {
                opened.audited = true;
                self.log_read_action(uid, gid, "read", &format!("ino:{}", ino), 0);
            }
            opened.file.clone()
        };
        use std::io::{Read, Seek, SeekFrom};
        let mut file = file.lock();
        file.seek(SeekFrom::Start(offset as u64))
            .map_err(|e| e.raw_os_error().unwrap_or(libc::EIO))?;
        let mut data = vec![0; size as usize];
        let n = file.read(&mut data).map_err(|e| e.raw_os_error().unwrap_or(libc::EIO))?;
        data.truncate(n);
        Ok(data)
    }

    /// Gives the inline handle `fh` the real file of `ino`, now that it has
    /// one, and has it read like any other handle from then on.
    fn attach_materialized_file(&self, fh: u64, ino: u64) -> Result<(), i32> {
        let file = self.metadata.open(ino, libc::O_RDONLY)?;
        if let Some(opened) = self.open_files.lock().get_mut(&fh) {
            opened.file = std::sync::Arc::new(parking_lot::Mutex::new(file));
            opened.inline_pattern = None;
        }
        Ok(())
    }

    pub fn write(
        &self,
        req: &Caller,
        ino: u64,
        fh: u64,
        offset: i64,
        data: &[u8],
        _write_flags: u32,
        _flags: i32,
        _lock_owner: Option<u64>,
        reply: fuser::ReplyWrite,
    ) {
        match self.write_inner(req, ino, fh, offset, data) {
            Ok(n) => reply.written(n),
            Err(errno) => reply.error(errno),
        }
    }

    /// `write`'s work, answering with the byte count or the errno instead of
    /// a reply (the tests call this).
    pub(super) fn write_inner(
        &self,
        req: &Caller,
        ino: u64,
        fh: u64,
        offset: i64,
        data: &[u8],
    ) -> Result<u32, i32> {
        // Same as `read`: the handle already knows (settled-limits-and-non-issues-2026-10-13.md). A
        // writable handle is never inline, because the backend materializes on
        // a write open — this fires for the `mknod` + read-only-open shape.
        if let Some(pattern) = self.handle_inline_pattern(fh, ino) {
            if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
                let matches = data.iter().all(|&b| b == pattern);
                if matches {
                    if !data.is_empty() {
                        let far_end = (offset as u64) + (data.len() as u64);
                        let new_size = inode.size.max(far_end);
                        self.update_content_metadata(ino, Some(new_size))?;
                        self.note_content_writer(ino, req.uid());
                    }
                    return Ok(data.len() as u32);
                }
                // Materialization should be handled by backend or VirtualFS
                // For now, if it doesn't match, we fall through to backend write
            }
        }

        let (file, pending) = {
            let mut open_files = self.open_files.lock();
            let Some(opened) = open_files.get_mut(&fh) else {
                return Err(libc::EBADF);
            };
            if !opened.audited {
                opened.audited = true;
                self.log_action(req.uid(), req.gid(), "write", &format!("ino:{}", ino), 0);
            }
            (opened.file.clone(), opened.pending_size)
        };
        let written = {
            use std::io::{Seek, SeekFrom, Write};
            let mut file = file.lock();
            match file.seek(SeekFrom::Start(offset as u64)) {
                Ok(_) => file.write(data),
                Err(e) => Err(e),
            }
        };
        let n = written.map_err(|e| e.raw_os_error().unwrap_or(libc::EIO))?;
        if n > 0 {
            // The content changed, so this caller is its last writer (SE-18).
            // Every write asks: the record reads on a reader and writes only
            // when it differs, and another user's open or write on the same
            // file in between changes it.
            self.note_content_writer(ino, req.uid());
            // Track the size on the handle and persist it at most once per
            // WRITE_METADATA_FLUSH_INTERVAL (release / flush / fsync /
            // getattr force the final value), so a large copy is not one
            // UPDATE per 128 KiB chunk.
            let far_end = (offset as u64) + (n as u64);
            let base = match pending {
                Some(size) => size,
                None => match self.metadata.get_inode(ino) {
                    Ok(Some(inode_arc)) => inode_arc.size,
                    Ok(None) => return Err(libc::ENOENT),
                    Err(_) => return Err(libc::EIO),
                },
            };
            let due = {
                let mut open_files = self.open_files.lock();
                let Some(opened) = open_files.get_mut(&fh) else {
                    return Err(libc::EBADF);
                };
                let size = opened.pending_size.unwrap_or(base).max(far_end);
                opened.pending_size = Some(size);
                opened.last_meta_flush.elapsed() >= WRITE_METADATA_FLUSH_INTERVAL
            };
            if due {
                self.flush_handle_size(fh, true)?;
            }
        }
        Ok(n as u32)
    }

    pub fn release(
        &self,
        _req: &Caller,
        _ino: u64,
        fh: u64,
        flags: i32,
        _lock_owner: Option<u64>,
        _flush: bool,
        reply: ReplyEmpty,
    ) {
        // Size reached by throttled writes (see VirtualFS::write), after any
        // idle-size write of an older one (PA-129). Written while the handle
        // is still in the table: until then a getattr on another thread finds
        // the size pending instead of reading the old one from the row.
        let persisted = self.flush_handle_size(fh, true);
        let removed = self.open_files.lock().remove(&fh);

        if let Some(opened) = removed {
            let crate::vfs::def::OpenedFile {
                ino,
                file,
                writable,
                ..
            } = opened;
            let access_mask = match flags & libc::O_ACCMODE {
                libc::O_RDONLY => READ_MASK,
                libc::O_WRONLY => WRITE_MASK,
                libc::O_RDWR => READ_MASK | WRITE_MASK,
                _ => READ_MASK,
            };
            drop(file); // Close the handle before anything looks at the file.
            if let Err(err) = persisted {
                self.log_error(
                    ino,
                    None,
                    None,
                    &format!("release: failed to persist the size: errno {}", err),
                );
            }

            // An unlinked file is not "modified": nothing names it any more.
            // That includes one an unlink on another thread just queued.
            if self.settle_orphan(ino) || self.is_being_removed(ino) {
                reply.ok();
                return;
            }

            if writable || (access_mask & WRITE_MASK) != 0 {
                if let Ok(Some(inode_arc)) = self.metadata.get_inode(ino) {
                    // Benchmark files opt out of every background task, but
                    // the close itself must still succeed: returning without
                    // reply.ok() makes fuser answer EIO on drop.
                    if !inode_arc.name.starts_with(".noscan_benchmark") {
                        self.send_event(FsEvent::FileModified {
                            ino: inode_arc.id,
                            parent_ino: inode_arc.parent_id,
                        });
                    }
                }
            }
        }
        reply.ok();
    }

    pub fn flush(
        &self,
        _req: &Caller,
        ino: u64,
        fh: u64,
        _lock_owner: u64,
        reply: ReplyEmpty,
    ) {
        match self.flush_open_file(ino, fh) {
            Ok(()) => reply.ok(),
            Err(err) => reply.error(err),
        }
    }

    /// The part of `flush` that does not need a request: record the size
    /// the handle reached and let the backend do its close work — no fsync
    /// (PA-70).
    pub(crate) fn flush_open_file(&self, ino: u64, fh: u64) -> Result<(), i32> {
        self.flush_handle_size(fh, true)?;
        if let Some(file) = self.handle_file(fh) {
            if let Err(e) = file.lock().flush_on_close() {
                self.log_error(
                    ino,
                    None,
                    None,
                    &format!("Flush failed (fh: {}): {}", fh, e),
                );
                return Err(libc::EIO);
            }
        }
        Ok(())
    }

    pub fn fsync(&self, _req: &Caller, ino: u64, fh: u64, _datasync: bool, reply: ReplyEmpty) {
        if let Err(err) = self.flush_handle_size(fh, true) {
            reply.error(err);
            return;
        }
        if let Some(file) = self.handle_file(fh) {
            let synced = file.lock().sync_all();
            match synced {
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
        &self,
        req: &Caller,
        ino: u64,
        fh: u64,
        offset: i64,
        length: i64,
        mode: i32,
        reply: ReplyEmpty,
    ) {
        match self.fallocate_inner(req, ino, fh, offset, length, mode) {
            Ok(()) => reply.ok(),
            Err(errno) => reply.error(errno),
        }
    }

    /// `fallocate`'s work, answering with the errno instead of a reply (the
    /// tests call this).
    pub(super) fn fallocate_inner(
        &self,
        req: &Caller,
        ino: u64,
        fh: u64,
        offset: i64,
        length: i64,
        mode: i32,
    ) -> Result<(), i32> {
        let file = self.handle_file(fh).ok_or(libc::EBADF)?;
        let result = file.lock().fallocate(mode, offset, length);
        result.map_err(|e| e.raw_os_error().unwrap_or(libc::EIO))?;
        // An allocation changes the content (zeros, or a punched hole): its
        // caller is the last writer (SE-18).
        self.note_content_writer(ino, req.uid());
        // Bring the row up to date with buffered writes first, then apply
        // the allocation on top of it.
        self.flush_handle_size(fh, true)?;
        let keep_size = (mode & libc::FALLOC_FL_KEEP_SIZE) != 0;
        let new_size = if keep_size {
            None
        } else {
            let new_len = (offset + length) as u64;
            match self.metadata.get_inode(ino) {
                Ok(Some(inode_arc)) if new_len > inode_arc.size => Some(new_len),
                _ => None,
            }
        };
        self.update_content_metadata(ino, new_size)?;
        if let Ok(Some(inode_arc)) = self.metadata.get_inode(ino) {
            self.send_event(FsEvent::FileModified {
                ino,
                parent_ino: inode_arc.parent_id,
            });
        }
        Ok(())
    }

    pub fn unlink(&self, req: &Caller, parent: u64, name: &OsStr, reply: ReplyEmpty) {
        match self.unlink_inner(req, parent, name) {
            Ok(()) => reply.ok(),
            Err(errno) => reply.error(errno),
        }
    }

    /// `unlink`'s work, answering with the errno instead of a reply (the
    /// tests call this).
    pub(super) fn unlink_inner(&self, req: &Caller, parent: u64, name: &OsStr) -> Result<(), i32> {
        let name_str = match name.to_str() {
            Some(s) => s.to_string(),
            None => return Err(libc::EILSEQ),
        };

        let parent_inode_arc = match self.metadata.get_inode(parent) {
            Ok(Some(p)) => p,
            _ => return Err(ENOENT),
        };
        let parent_inode = (*parent_inode_arc).clone();

        let ino = match self.metadata.lookup(parent, &name_str) {
            Ok(Some(i)) => i,
            _ => return Err(ENOENT),
        };
        let inode_arc = match self.metadata.get_inode(ino) {
            Ok(Some(i)) => i,
            _ => return Err(ENOENT),
        };
        self.authorize_unlink(req.uid(), req.gid(), &parent_inode, &inode_arc)?;
        self.after_authorized("source");
        let inode = (*inode_arc).clone(); // Clone for ownership to use in refcount logic

        // The name goes only if it still points at the inode that was
        // authorized, and whether that was the last name is counted in the
        // same step (SE-19): both were read before, from other transactions,
        // and a name swapped by a Web, WebDAV or AI-chat move in between made
        // this remove somebody else's file, or an inode that had gained a
        // name, with the names it kept.
        let last_name = match self.metadata.unlink_child_if(parent, &name_str, ino) {
            Ok(UnlinkOutcome::Removed { last_name }) => last_name,
            // As if this had run before the name was moved.
            Ok(UnlinkOutcome::NameChanged) => return Err(ENOENT),
            Ok(UnlinkOutcome::NotEmpty) => return Err(EISDIR),
            Err(e) => {
                self.log_error(parent, None, None, &format!("unlink: unlink_child failed: {}", e));
                return Err(libc::EIO);
            }
        };
        // A hard-linked file survives as long as another name points at it.
        if last_name {
            self.remove_unnamed_inode(ino);
        }

        self.refresh_visibility_from(parent);

        // The uuid tells the RAG event worker to queue rag_delete. While other
        // hard links keep the inode alive the content still exists, so the
        // uuid must not be announced as deleted.
        let file_uuid = if last_name {
            inode.file_uuid.clone()
        } else {
            None
        };
        self.send_event(FsEvent::FileDeleted {
            ino,
            parent_ino: parent,
            name: name_str,
            file_uuid,
            readers: inode.readers_for_event(),
        });

        Ok(())
    }

    pub fn rename(
        &self,
        req: &Caller,
        parent: u64,
        name: &OsStr,
        newparent: u64,
        newname: &OsStr,
        flags: u32,
        reply: ReplyEmpty,
    ) {
        match self.rename_inner(req, parent, name, newparent, newname, flags) {
            Ok(()) => reply.ok(),
            Err(errno) => reply.error(errno),
        }
    }

    /// `rename`'s work, answering with the errno instead of a reply (the
    /// tests call this).
    pub(super) fn rename_inner(
        &self,
        req: &Caller,
        parent: u64,
        name: &OsStr,
        newparent: u64,
        newname: &OsStr,
        flags: u32,
    ) -> Result<(), i32> {
        // renameat2(2) flags. RENAME_EXCHANGE (swap) and RENAME_WHITEOUT are
        // not implemented; silently treating them as a plain rename would
        // destroy one side of the exchange.
        const RENAME_NOREPLACE: u32 = 1;
        const RENAME_EXCHANGE: u32 = 2;
        const RENAME_WHITEOUT: u32 = 4;
        if flags & (RENAME_EXCHANGE | RENAME_WHITEOUT) != 0 {
            return Err(libc::EINVAL);
        }
        if flags & !(RENAME_NOREPLACE | RENAME_EXCHANGE | RENAME_WHITEOUT) != 0 {
            return Err(libc::EINVAL);
        }
        let noreplace = flags & RENAME_NOREPLACE != 0;

        let name_str = match name.to_str() {
            Some(s) => s.to_string(),
            None => {
                return Err(libc::EILSEQ);
            }
        };
        let newname_str = match newname.to_str() {
            Some(s) => s.to_string(),
            None => {
                return Err(libc::EILSEQ);
            }
        };
        if let Some(errno) = refuse_new_name(&newname_str) {
            return Err(errno);
        }

        let old_parent_arc = match self.metadata.get_inode(parent) {
            Ok(Some(p)) => p,
            _ => {
                return Err(ENOENT);
            }
        };
        let old_parent = (*old_parent_arc).clone();

        if old_parent.kind != FileKind::Directory {
            return Err(ENOTDIR);
        }

        let ino = match self.metadata.lookup(parent, &name_str) {
            Ok(Some(i)) => i,
            _ => {
                return Err(ENOENT);
            }
        };
        let source = match self.metadata.get_inode(ino) {
            Ok(Some(i)) => i,
            _ => {
                return Err(ENOENT);
            }
        };
        self.authorize_unlink(req.uid(), req.gid(), &old_parent, &source)?;

        let new_parent = if parent == newparent {
            old_parent.clone()
        } else {
            match self.metadata.get_inode(newparent) {
                Ok(Some(i)) => (*i).clone(),
                _ => {
                    return Err(ENOENT);
                }
            }
        };

        if !self.check_acl(
            &new_parent,
            req.uid(),
            crate::common::inode::Permission::Write,
        ) {
            return Err(libc::EACCES);
        }
        if !self.check_acl(
            &new_parent,
            req.uid(),
            crate::common::inode::Permission::Execute,
        ) {
            return Err(libc::EACCES);
        }

        // Across storage backends there is no rename: say so (EXDEV, so `mv`
        // falls back to copy + unlink) before anything is replaced (PA-66).
        if !self.metadata.can_rename_between(parent, newparent) {
            return Err(libc::EXDEV);
        }

        self.after_authorized("source");
        // What the new name holds now, if anything: the replacement is
        // authorized against that inode and carried out only if the name still
        // points at it (SE-19).
        let mut replaces = None;
        let mut replaced_inode = None;
        if let Ok(Some(existing_ino)) = self.metadata.lookup(newparent, &newname_str) {
            if existing_ino == ino {
                // Renaming a hard link onto itself is a successful no-op.
                return Ok(());
            }
            if noreplace {
                return Err(EEXIST);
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
                        return Err(libc::ENOTEMPTY);
                    }
                }

                // The replaced name goes out of `newparent` just as an unlink
                // would. A name the caller cannot see is refused rather than
                // silently destroyed.
                if let Err(errno) =
                    self.authorize_unlink(req.uid(), req.gid(), &new_parent, &existing_inode)
                {
                    return Err(if errno == ENOENT { libc::EACCES } else { errno });
                }
                replaces = Some(existing_ino);
                replaced_inode = Some(existing_inode);
            }
        }

        self.after_authorized("target");

        // One step: the old name must still point at the inode that was
        // authorized, the replaced name at the one authorized to go, and the
        // replaced name goes with the move. Replacing first and moving after
        // lost the target when the move then failed.
        let outcome = match self.metadata.rename_entry_if(
            parent,
            &name_str,
            ino,
            newparent,
            &newname_str,
            replaces,
        ) {
            Ok(outcome) => outcome,
            Err(e) => {
                self.log_error(ino, None, None, &format!("rename: rename_entry failed: {}", e));
                return Err(libc::EIO);
            }
        };
        let replaced = match outcome {
            RenameOutcome::Renamed { replaced } => replaced,
            // As if this had run before the name was moved.
            RenameOutcome::NameChanged => return Err(ENOENT),
            RenameOutcome::TargetTaken => return Err(EEXIST),
            RenameOutcome::TargetNotEmpty => return Err(libc::ENOTEMPTY),
            // A folder tree whose paths would pass the limit folders are
            // made under (SD-12).
            RenameOutcome::PathTooLong => return Err(libc::ENAMETOOLONG),
        };

        // Announce the replaced name exactly like unlink / rmdir would:
        // without the event the replaced file's vectors, thumbnails and photo
        // asset live on forever.
        if let (Some(replaced), Some(existing_inode)) = (replaced, replaced_inode) {
            if replaced.last_name {
                self.remove_unnamed_inode(replaced.ino);
            }
            if existing_inode.kind == FileKind::Directory {
                self.send_event(FsEvent::DirectoryDeleted {
                    ino: replaced.ino,
                    parent_ino: newparent,
                    name: newname_str.clone(),
                });
            } else {
                self.send_event(FsEvent::FileDeleted {
                    ino: replaced.ino,
                    parent_ino: newparent,
                    name: newname_str.clone(),
                    file_uuid: if replaced.last_name {
                        existing_inode.file_uuid.clone()
                    } else {
                        None
                    },
                    readers: existing_inode.readers_for_event(),
                });
            }
        }


        // Visibility follows the subtree: refresh both sides of the move.
        self.refresh_visibility_from(parent);
        if parent != newparent {
            self.refresh_visibility_from(newparent);
        }

        self.send_event(FsEvent::Renamed {
            ino,
            old_parent_ino: parent,
            new_parent_ino: newparent,
            old_name: name_str,
            new_name: newname_str,
        });

        Ok(())
    }
}
