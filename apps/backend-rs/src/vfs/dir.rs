use crate::vfs::def::DirEntrySnapshot;
use crate::vfs::def::VirtualFS;
use crate::common::inode::FileKind;
use crate::vfs::kernel::ttl_for;
use fuser::{FileType, ReplyDirectory, ReplyEmpty, ReplyEntry, ReplyOpen};
use crate::vfs::def::Caller;
use libc::{ENOENT, ENOTDIR};
use std::ffi::OsStr;
use std::sync::Arc;

impl VirtualFS {
    /// The entries `req` sees, taken when the folder is opened: `readdir`
    /// hands them out from the handle. A folder it does not see is ENOENT;
    /// one it may not list ([`VirtualFS::rights`]: its owner without the r
    /// bit) EACCES.
    pub fn opendir(&self, req: &Caller, ino: u64, _flags: i32, reply: ReplyOpen) {
        let Ok(Some(inode)) = self.metadata.get_inode(ino) else {
            reply.error(ENOENT);
            return;
        };
        if inode.kind != FileKind::Directory {
            reply.error(ENOTDIR);
            return;
        }
        if req.may_stat_mount_root(ino) {
            // A root request from another process searches the mount's
            // root, and sees nothing in it (`Caller::may_stat_mount_root`):
            // `ls` is refused, as `stat` said the folder is there (F10).
            reply.error(libc::EACCES);
            return;
        }
        if !self.is_visible(&inode, req.uid(), req.gid()) {
            reply.error(ENOENT);
            return;
        }
        if self.rights(req, &inode) & 0o4 == 0 {
            reply.error(libc::EACCES);
            return;
        }

        // An external mount: what its source changed first (段 S13d).
        self.files.reconcile_before_listing(&inode);
        let children = self.metadata.get_children_metadata(ino).unwrap_or_default();
        // The children seen through what is below them are asked about
        // together, not one query each (F8).
        let entries = self
            .files
            .policy()
            .visible_among(children, req.uid())
            .into_iter()
            .map(|child| DirEntrySnapshot { name: child.name.clone(), ino: child.id, kind: child.kind.clone() })
            .collect();

        let fh = self.next_handle();
        self.open_dirs
            .lock()
            .insert(fh, crate::vfs::def::OpenedDir { parent: inode.parent_id, entries: Arc::new(entries) });
        reply.opened(fh, crate::vfs::def::OPEN_REPLY_FLAGS);
    }

    pub fn readdir(
        &self,
        _req: &Caller,
        ino: u64,
        fh: u64,
        offset: i64,
        mut reply: ReplyDirectory,
    ) {
        // Taken out of the table, so the listings of other folders do not
        // wait on this one's replies.
        let Some((parent, entries)) = self.open_dirs.lock().get(&fh).map(|opened| (opened.parent, opened.entries.clone())) else {
            reply.error(libc::EBADF);
            return;
        };
        // . and .. are virtual
        if offset == 0 && reply.add(ino, 1, FileType::Directory, ".") {
            reply.ok();
            return;
        }
        if offset <= 1 && reply.add(parent, 2, FileType::Directory, "..") {
            reply.ok();
            return;
        }

        // Children start at offset 2
        let skip = if offset > 1 { (offset - 2) as usize } else { 0 };

        for (i, entry) in entries.iter().enumerate().skip(skip) {
            let next_offset = (i + 3) as i64;
            if reply.add(
                entry.ino,
                next_offset,
                crate::vfs::kernel::file_kind_to_file_type(entry.kind.clone()),
                &entry.name,
            ) {
                break;
            }
        }
        reply.ok();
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

    /// A folder made by FileOps (`mkdir`).
    pub fn mkdir(&self, req: &Caller, parent: u64, name: &OsStr, mode: u32, umask: u32, reply: ReplyEntry) {
        let name = match crate::vfs::def::name_of(name) {
            Ok(name) => name,
            Err(errno) => {
                reply.error(errno);
                return;
            }
        };
        match self.files.mkdir(&Self::ctx(req), parent, name, Some((mode & 0o7777) & !umask)) {
            Ok(inode) => reply.entry(&ttl_for(&inode), &self.file_attr(req, inode.id, &inode), 0),
            Err(error) => reply.error(error.errno()),
        }
    }

    pub fn rmdir(&self, req: &Caller, parent: u64, name: &OsStr, reply: fuser::ReplyEmpty) {
        match self.rmdir_inner(req, parent, name) {
            Ok(()) => reply.ok(),
            Err(errno) => reply.error(errno),
        }
    }

    /// `rmdir`'s work (FileOps), answering with the errno instead of a
    /// reply (the tests call this).
    pub(super) fn rmdir_inner(&self, req: &Caller, parent: u64, name: &OsStr) -> Result<(), i32> {
        let name = name.to_str().ok_or(libc::EILSEQ)?;
        self.files.unlink_name(&Self::ctx(req), parent, name, true).map_err(|error| error.errno())
    }
}
