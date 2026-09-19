use super::def::VirtualFS;
use fuser::*;
use std::ffi::OsStr;
use std::path::Path;
use std::time::SystemTime;
use tracing::instrument;

impl Filesystem for VirtualFS {
    #[instrument(level = "debug", skip(self, req, reply))]
    fn lookup(&mut self, req: &Request, parent: u64, name: &OsStr, reply: ReplyEntry) {
        self.log_read_action(
            req.uid(),
            req.gid(),
            "lookup",
            name.to_str().unwrap_or(""),
            0,
        );
        VirtualFS::lookup(self, req, parent, name, reply);
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn getattr(&mut self, req: &Request, ino: u64, reply: ReplyAttr) {
        VirtualFS::getattr(self, req, ino, reply);
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn setattr(
        &mut self,
        req: &Request,
        ino: u64,
        mode: Option<u32>,
        uid: Option<u32>,
        gid: Option<u32>,
        size: Option<u64>,
        atime: Option<TimeOrNow>,
        mtime: Option<TimeOrNow>,
        ctime: Option<SystemTime>,
        fh: Option<u64>,
        crtime: Option<SystemTime>,
        _chgtime: Option<SystemTime>,
        _bkuptime: Option<SystemTime>,
        flags: Option<u32>,
        reply: ReplyAttr,
    ) {
        self.log_action(req.uid(), req.gid(), "setattr", &format!("ino:{}", ino), 0);
        VirtualFS::setattr(
            self, req, ino, mode, uid, gid, size, atime, mtime, ctime, fh, crtime, _chgtime,
            _bkuptime, flags, reply,
        );
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn readdir(&mut self, req: &Request, ino: u64, fh: u64, offset: i64, reply: ReplyDirectory) {
        VirtualFS::readdir(self, req, ino, fh, offset, reply);
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn opendir(&mut self, req: &Request, ino: u64, flags: i32, reply: ReplyOpen) {
        VirtualFS::opendir(self, req, ino, flags, reply);
    }

    fn releasedir(&mut self, req: &Request, ino: u64, fh: u64, flags: i32, reply: ReplyEmpty) {
        VirtualFS::releasedir(self, req, ino, fh, flags, reply);
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn mkdir(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        mode: u32,
        umask: u32,
        reply: ReplyEntry,
    ) {
        self.log_action(
            req.uid(),
            req.gid(),
            "mkdir",
            name.to_str().unwrap_or(""),
            0,
        );
        VirtualFS::mkdir(self, req, parent, name, mode, umask, reply);
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn rmdir(&mut self, req: &Request, parent: u64, name: &OsStr, reply: ReplyEmpty) {
        self.log_action(
            req.uid(),
            req.gid(),
            "rmdir",
            name.to_str().unwrap_or(""),
            0,
        );
        VirtualFS::rmdir(self, req, parent, name, reply);
    }

    fn mknod(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        mode: u32,
        umask: u32,
        rdev: u32,
        reply: ReplyEntry,
    ) {
        VirtualFS::mknod(self, req, parent, name, mode, umask, rdev, reply);
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn create(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        mode: u32,
        umask: u32,
        flags: i32,
        reply: ReplyCreate,
    ) {
        self.log_action(
            req.uid(),
            req.gid(),
            "create",
            name.to_str().unwrap_or(""),
            0,
        );
        VirtualFS::create(self, req, parent, name, mode, umask, flags, reply);
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn open(&mut self, req: &Request, ino: u64, flags: i32, reply: ReplyOpen) {
        // Opening for write is a state change (O_TRUNC, later writes); a
        // read-only open is read-side and only audited at level `all`.
        if (flags & libc::O_ACCMODE) == libc::O_RDONLY {
            self.log_read_action(req.uid(), req.gid(), "open", &format!("ino:{}", ino), 0);
        } else {
            self.log_action(req.uid(), req.gid(), "open", &format!("ino:{}", ino), 0);
        }
        VirtualFS::open(self, req, ino, flags, reply);
    }

    fn release(
        &mut self,
        req: &Request,
        ino: u64,
        fh: u64,
        flags: i32,
        lock_owner: Option<u64>,
        flush: bool,
        reply: ReplyEmpty,
    ) {
        VirtualFS::release(self, req, ino, fh, flags, lock_owner, flush, reply);
    }

    #[instrument(level = "debug", skip(self, req, reply, data))]
    fn write(
        &mut self,
        req: &Request,
        ino: u64,
        fh: u64,
        offset: i64,
        data: &[u8],
        write_flags: u32,
        flags: i32,
        lock_owner: Option<u64>,
        reply: ReplyWrite,
    ) {
        // Audited once per handle inside VirtualFS::write, not per chunk.
        VirtualFS::write(
            self,
            req,
            ino,
            fh,
            offset,
            data,
            write_flags,
            flags,
            lock_owner,
            reply,
        );
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn read(
        &mut self,
        req: &Request,
        ino: u64,
        fh: u64,
        offset: i64,
        size: u32,
        flags: i32,
        lock_owner: Option<u64>,
        reply: ReplyData,
    ) {
        // Audited once per handle inside VirtualFS::read, not per chunk.
        VirtualFS::read(self, req, ino, fh, offset, size, flags, lock_owner, reply);
    }

    fn flush(&mut self, req: &Request, ino: u64, fh: u64, lock_owner: u64, reply: ReplyEmpty) {
        VirtualFS::flush(self, req, ino, fh, lock_owner, reply);
    }

    fn fsync(&mut self, req: &Request, ino: u64, fh: u64, datasync: bool, reply: ReplyEmpty) {
        VirtualFS::fsync(self, req, ino, fh, datasync, reply);
    }

    fn fsyncdir(
        &mut self,
        _req: &Request,
        _ino: u64,
        _fh: u64,
        _datasync: bool,
        reply: ReplyEmpty,
    ) {
        // Simple implementation, kept here or could move to dir.rs
        self.save_metadata();
        reply.ok();
    }

    fn access(&mut self, req: &Request, ino: u64, mask: i32, reply: ReplyEmpty) {
        self.log_read_action(
            req.uid(),
            req.gid(),
            "access",
            &format!("ino:{} mask:{:o}", ino, mask),
            0,
        );
        VirtualFS::access(self, req, ino, mask, reply);
    }

    fn fallocate(
        &mut self,
        req: &Request,
        ino: u64,
        fh: u64,
        offset: i64,
        length: i64,
        mode: i32,
        reply: ReplyEmpty,
    ) {
        VirtualFS::fallocate(self, req, ino, fh, offset, length, mode, reply);
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn unlink(&mut self, req: &Request, parent: u64, name: &OsStr, reply: ReplyEmpty) {
        self.log_action(
            req.uid(),
            req.gid(),
            "unlink",
            name.to_str().unwrap_or(""),
            0,
        );
        VirtualFS::unlink(self, req, parent, name, reply);
    }

    #[instrument(level = "debug", skip(self, req, reply))]
    fn rename(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        newparent: u64,
        newname: &OsStr,
        flags: u32,
        reply: ReplyEmpty,
    ) {
        self.log_action(
            req.uid(),
            req.gid(),
            "rename",
            &format!(
                "{}=>{}",
                name.to_str().unwrap_or(""),
                newname.to_str().unwrap_or("")
            ),
            0,
        );
        VirtualFS::rename(self, req, parent, name, newparent, newname, flags, reply);
    }

    fn statfs(&mut self, req: &Request, ino: u64, reply: ReplyStatfs) {
        VirtualFS::statfs(self, req, ino, reply);
    }

    fn symlink(
        &mut self,
        req: &Request,
        parent: u64,
        name: &OsStr,
        link: &Path,
        reply: ReplyEntry,
    ) {
        self.log_action(
            req.uid(),
            req.gid(),
            "symlink",
            name.to_str().unwrap_or(""),
            0,
        );
        VirtualFS::symlink(self, req, parent, name, link, reply);
    }

    fn readlink(&mut self, req: &Request, ino: u64, reply: ReplyData) {
        VirtualFS::readlink(self, req, ino, reply);
    }

    fn link(
        &mut self,
        req: &Request,
        ino: u64,
        newparent: u64,
        newname: &OsStr,
        reply: ReplyEntry,
    ) {
        self.log_action(
            req.uid(),
            req.gid(),
            "link",
            newname.to_str().unwrap_or(""),
            0,
        );
        VirtualFS::link(self, req, ino, newparent, newname, reply);
    }

    fn getxattr(&mut self, req: &Request, ino: u64, name: &OsStr, size: u32, reply: ReplyXattr) {
        VirtualFS::getxattr(self, req, ino, name, size, reply);
    }

    fn setxattr(
        &mut self,
        req: &Request,
        ino: u64,
        name: &OsStr,
        value: &[u8],
        flags: i32,
        position: u32,
        reply: ReplyEmpty,
    ) {
        self.log_action(
            req.uid(),
            req.gid(),
            "setxattr",
            &format!("ino:{} name:{:?}", ino, name),
            0,
        );
        VirtualFS::setxattr(self, req, ino, name, value, flags, position, reply);
    }

    fn listxattr(&mut self, req: &Request, ino: u64, size: u32, reply: ReplyXattr) {
        VirtualFS::listxattr(self, req, ino, size, reply);
    }

    fn removexattr(&mut self, req: &Request, ino: u64, name: &OsStr, reply: ReplyEmpty) {
        self.log_action(
            req.uid(),
            req.gid(),
            "removexattr",
            &format!("ino:{} name:{:?}", ino, name),
            0,
        );
        VirtualFS::removexattr(self, req, ino, name, reply);
    }

    fn getlk(
        &mut self,
        req: &Request,
        ino: u64,
        fh: u64,
        lock_owner: u64,
        start: u64,
        end: u64,
        typ: i32,
        pid: u32,
        reply: ReplyLock,
    ) {
        VirtualFS::getlk(self, req, ino, fh, lock_owner, start, end, typ, pid, reply);
    }

    fn setlk(
        &mut self,
        req: &Request,
        ino: u64,
        fh: u64,
        lock_owner: u64,
        start: u64,
        end: u64,
        typ: i32,
        pid: u32,
        sleep: bool,
        reply: ReplyEmpty,
    ) {
        VirtualFS::setlk(
            self, req, ino, fh, lock_owner, start, end, typ, pid, sleep, reply,
        );
    }
}
