use crate::fsops::names::Node;
use crate::common::event::FsEvent;
use crate::vfs::def::{VirtualFS, WRITE_METADATA_FLUSH_INTERVAL};
use crate::common::inode::FileKind;
use crate::util::ttl_for;
use fuser::{ReplyCreate, ReplyEmpty, ReplyEntry, ReplyOpen};
use crate::vfs::def::Caller;
use libc::EISDIR;
use std::ffi::OsStr;

const READ_MASK: i32 = 4;
const WRITE_MASK: i32 = 2;

impl VirtualFS {
    /// A FIFO, a socket or an empty file (`mknod`), made by FileOps. No
    /// device nodes: the store keeps no device number, and a device of this
    /// storage is not one of the machine's anyway (`nodev`).
    pub fn mknod(&self, req: &Caller, parent: u64, name: &OsStr, mode: u32, umask: u32, reply: ReplyEntry) {
        let Some(name) = name.to_str() else {
            reply.error(libc::EILSEQ);
            return;
        };
        let node = match mode & libc::S_IFMT {
            0 | libc::S_IFREG => Node::File,
            libc::S_IFIFO => Node::Pipe,
            libc::S_IFSOCK => Node::Socket,
            libc::S_IFCHR | libc::S_IFBLK => {
                reply.error(libc::EPERM);
                return;
            }
            _ => {
                reply.error(libc::EINVAL);
                return;
            }
        };
        match self.files.make_node(&Self::ctx(req), parent, name, node, Some((mode & 0o7777) & !umask)) {
            Ok(inode) => reply.entry(&ttl_for(&inode), &Self::file_attr(inode.id, &inode), 0),
            Err(error) => reply.error(error.errno()),
        }
    }

    /// An empty file made by FileOps, then opened (`create`).
    #[allow(clippy::too_many_arguments)]
    pub fn create(&self, req: &Caller, parent: u64, name: &OsStr, mode: u32, umask: u32, flags: i32, reply: ReplyCreate) {
        let Some(name) = name.to_str() else {
            reply.error(libc::EILSEQ);
            return;
        };
        let inode = match self.files.make_node(&Self::ctx(req), parent, name, Node::File, Some((mode & 0o7777) & !umask)) {
            Ok(inode) => inode,
            Err(error) => {
                reply.error(error.errno());
                return;
            }
        };
        let attr = Self::file_attr(inode.id, &inode);
        let opened = self.sources.open(&inode, flags).and_then(|backend_file| {
            let writable = (flags & libc::O_ACCMODE) != libc::O_RDONLY;
            // An unlink on another thread can already have taken the name.
            self.register_handle(crate::vfs::def::OpenedFile::new(inode.id, backend_file, writable))
        });
        match opened {
            Ok(fh) => reply.created(&ttl_for(&inode), &attr, 0, fh, crate::vfs::def::OPEN_REPLY_FLAGS),
            Err(errno) => reply.error(errno),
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
        // Unlinked, its blob about to go (`fsops::lifecycle`).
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

        let backend_file = self.sources.open(&inode, flags)?;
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
        self.register_handle(crate::vfs::def::OpenedFile::new(ino, backend_file, writable))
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
            // That includes one an unlink on another thread just queued. The
            // last handle on it removes it.
            if self.files.lifecycle().closed(ino) {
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

    /// `unlink`'s work (FileOps), answering with the errno instead of a
    /// reply (the tests call this).
    pub(super) fn unlink_inner(&self, req: &Caller, parent: u64, name: &OsStr) -> Result<(), i32> {
        let name = name.to_str().ok_or(libc::EILSEQ)?;
        self.files.unlink_name(&Self::ctx(req), parent, name, false).map_err(|error| error.errno())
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

    /// `rename`'s work (FileOps), answering with the errno instead of a
    /// reply (the tests call this).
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
        if flags & !RENAME_NOREPLACE != 0 {
            return Err(libc::EINVAL);
        }
        let name = name.to_str().ok_or(libc::EILSEQ)?;
        let newname = newname.to_str().ok_or(libc::EILSEQ)?;
        self.files
            .rename_name(&Self::ctx(req), parent, name, newparent, newname, flags & RENAME_NOREPLACE != 0)
            .map_err(|error| error.errno())
    }
}
