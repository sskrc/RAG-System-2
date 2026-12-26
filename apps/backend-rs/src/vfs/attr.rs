use crate::fsops::attributes::AttrChange;
use crate::vfs::def::VirtualFS;
use crate::common::inode::{FileKind, Inode};
use crate::vfs::kernel::ttl_for;
use fuser::{FileAttr, ReplyAttr, ReplyEntry, TimeOrNow};
use crate::vfs::def::Caller;
use libc::{EACCES, ENOENT, ENOTDIR};
use std::sync::Arc;
use std::time::SystemTime;

impl VirtualFS {
    pub fn lookup(
        &self,
        req: &Caller,
        parent: u64,
        name: &std::ffi::OsStr,
        reply: ReplyEntry,
    ) {
        match self.lookup_inner(req, parent, name) {
            Ok((inode, attr)) => reply.entry(&ttl_for(&inode), &attr, 0),
            Err(errno) => reply.error(errno),
        }
    }

    /// `lookup`'s work, answering with the inode and what `req` is told of
    /// it, or the errno, instead of a reply (the tests call this). A parent
    /// or a child that is not there, or that `req` does not see, is ENOENT.
    pub(super) fn lookup_inner(&self, req: &Caller, parent: u64, name: &std::ffi::OsStr) -> Result<(Arc<Inode>, FileAttr), i32> {
        let name = crate::vfs::def::name_of(name)?;
        let found = |inode: Result<Option<Arc<Inode>>, _>| inode.ok().flatten().ok_or(ENOENT);

        let folder = found(self.metadata.get_inode(parent))?;
        if folder.kind != FileKind::Directory {
            return Err(ENOTDIR);
        }

        // Search on the parent: granted, or a folder seen through what
        // is below it (ghost traversal); its owner by the x bit.
        self.searches(req, &folder)?;

        if name == "." {
            let attr = self.file_attr(req, parent, &folder);
            return Ok((folder, attr));
        }
        if name == ".." {
            let above = found(self.metadata.get_inode(folder.parent_id))?;
            let attr = self.file_attr(req, folder.parent_id, &above);
            return Ok((above, attr));
        }

        // A name of an external mount the tree does not know yet may be
        // one its source made: asked for first (段 S13d).
        if folder.mount_id != crate::common::inode::NATIVE_MOUNT && matches!(self.metadata.lookup(parent, name), Ok(None)) {
            self.files.reconcile_name(&folder, name);
        }
        let ino = self.metadata.lookup(parent, name).ok().flatten().ok_or(ENOENT)?;
        self.attr_of(req, ino)
    }

    /// The inode `ino`, seen by `req`, with the attributes it is told.
    fn attr_of(&self, req: &Caller, ino: u64) -> Result<(Arc<Inode>, FileAttr), i32> {
        // Before the row (see `pending_size`).
        let pending = self.pending_size(ino);
        let inode = self.metadata.get_inode(ino).ok().flatten().ok_or(ENOENT)?;
        if !req.may_stat_mount_root(ino) && !self.is_visible(&inode, req.uid(), req.gid()) {
            return Err(ENOENT);
        }
        let attr = self.file_attr_with_pending(req, ino, &inode, pending);
        Ok((inode, attr))
    }

    pub fn getattr(&self, req: &Caller, ino: u64, reply: ReplyAttr) {
        match self.attr_of(req, ino) {
            Ok((inode, attr)) => reply.attr(&ttl_for(&inode), &attr),
            Err(errno) => reply.error(errno),
        }
    }

    pub fn access(&self, req: &Caller, ino: u64, mask: i32, reply: fuser::ReplyEmpty) {
        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            // The mount's root folder is open to look at and search for a
            // root request from another process (smbd's connect)
            // (`Caller::may_stat_mount_root`); anything else it does not see.
            if !req.may_stat_mount_root(ino) && !self.is_visible(&inode, req.uid(), req.gid()) {
                reply.error(ENOENT);
                return;
            }
            // R_OK 4, W_OK 2, X_OK 1, as `rights` has them: the same answer
            // as the mode `ls -l` shows the caller, and as `cd` (X on a
            // folder) and `lookup` take (F4).
            let wanted = (mask as u32) & 0o7;
            if self.rights(req, &inode) & wanted == wanted {
                reply.ok();
            } else {
                reply.error(EACCES);
            }
        } else {
            reply.error(ENOENT);
        }
    }

    /// `setattr`: the change is FileOps' ([`crate::fsops::FileOps::set_attributes`]).
    /// A size change while a handle may write the file is announced at that
    /// handle's close, so the handles open for writing are marked.
    #[allow(clippy::too_many_arguments)]
    pub fn setattr(
        &self,
        req: &Caller,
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
        // Sizes still buffered by open write handles must be on the row before
        // a truncate is applied on top of them or attributes are reported.
        self.flush_pending_size_for_ino(ino);
        let now = SystemTime::now();
        let resolve = |time: TimeOrNow| match time {
            TimeOrNow::SpecificTime(time) => time,
            TimeOrNow::Now => now,
        };
        let times_now = matches!((&atime, &mtime), (Some(TimeOrNow::Now), Some(TimeOrNow::Now)));
        let change = AttrChange {
            mode,
            owner_uid: uid,
            owner_gid: gid,
            size,
            atime: atime.map(resolve),
            mtime: mtime.map(resolve),
            ctime,
            crtime,
            flags: flags.is_some(),
            times_now,
        };
        let writing = size.is_some() && self.mark_writing_handles(ino);
        match self.files.set_attributes(&Self::ctx(req), ino, &change, !writing) {
            Ok(inode) => reply.attr(&ttl_for(&inode), &self.file_attr(req, ino, &inode)),
            Err(error) => reply.error(error.errno()),
        }
    }
}
