use crate::vfs::def::DirEntrySnapshot;
use crate::vfs::def::VirtualFS;
use crate::common::inode::FileKind;
use crate::vfs::kernel::ttl_for;
use fuser::{FileType, ReplyDirectory, ReplyEmpty, ReplyEntry, ReplyOpen};
use crate::vfs::def::Caller;
use libc::{ENOENT, ENOTDIR};
use std::ffi::OsStr;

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

            // An external mount: what its source changed first (段 S13d).
            self.files.reconcile_before_listing(&inode);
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
                .insert(fh, crate::vfs::def::OpenedDir { entries });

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
                    crate::vfs::kernel::file_kind_to_file_type(entry.kind.clone()),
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

    /// A folder made by FileOps (`mkdir`).
    pub fn mkdir(&self, req: &Caller, parent: u64, name: &OsStr, mode: u32, umask: u32, reply: ReplyEntry) {
        let Some(name) = name.to_str() else {
            reply.error(libc::EILSEQ);
            return;
        };
        match self.files.mkdir(&Self::ctx(req), parent, name, Some((mode & 0o7777) & !umask)) {
            Ok(inode) => reply.entry(&ttl_for(&inode), &Self::file_attr(inode.id, &inode), 0),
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
