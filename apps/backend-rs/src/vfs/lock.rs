use crate::def::VirtualFS;
use fuser::{ReplyEmpty, ReplyLock, Request};

impl VirtualFS {
    pub fn getlk(
        &mut self,
        _req: &Request,
        _ino: u64,
        fh: u64,
        _lock_owner: u64,
        start: u64,
        end: u64,
        typ: i32,
        pid: u32,
        reply: ReplyLock,
    ) {
        {
            let open_files = self.open_files.lock().unwrap();
            if let Some(opened) = open_files.get(&fh) {
                if let Some(fd) = opened.file.as_raw_fd() {
                    let mut flock = libc::flock {
                        l_type: typ as i16,
                        l_whence: libc::SEEK_SET as i16,
                        l_start: start as i64,
                        l_len: if end == 0 {
                            0
                        } else {
                            (end - start + 1) as i64
                        },
                        l_pid: pid as i32,
                    };

                    // F_OFD_GETLK = 36
                    let ret = unsafe { libc::fcntl(fd, 36, &mut flock) };

                    if ret == 0 {
                        reply.locked(
                            flock.l_start as u64,
                            if flock.l_len == 0 {
                                0
                            } else {
                                (flock.l_start + flock.l_len - 1) as u64
                            },
                            flock.l_type as i32,
                            flock.l_pid as u32,
                        );
                    } else {
                        let err = std::io::Error::last_os_error();
                        reply.error(err.raw_os_error().unwrap_or(libc::EIO));
                    }
                } else {
                    reply.error(libc::EBADF);
                }
            } else {
                reply.error(libc::EBADF);
            }
        }
    }

    pub fn setlk(
        &mut self,
        _req: &Request,
        _ino: u64,
        fh: u64,
        _lock_owner: u64,
        start: u64,
        end: u64,
        typ: i32,
        pid: u32,
        sleep: bool,
        reply: ReplyEmpty,
    ) {
        {
            let open_files = self.open_files.lock().unwrap();
            if let Some(opened) = open_files.get(&fh) {
                if let Some(fd) = opened.file.as_raw_fd() {
                    let flock = libc::flock {
                        l_type: typ as i16,
                        l_whence: libc::SEEK_SET as i16,
                        l_start: start as i64,
                        l_len: if end == 0 {
                            0
                        } else {
                            (end - start + 1) as i64
                        },
                        l_pid: pid as i32,
                    };

                    // F_OFD_SETLK = 37, F_OFD_SETLKW = 38
                    let cmd = if sleep { 38 } else { 37 };

                    let ret = unsafe { libc::fcntl(fd, cmd, &flock) };

                    if ret == 0 {
                        reply.ok();
                    } else {
                        let err = std::io::Error::last_os_error();
                        reply.error(err.raw_os_error().unwrap_or(libc::EACCES));
                    }
                } else {
                    reply.error(libc::EBADF);
                }
            } else {
                reply.error(libc::EBADF);
            }
        }
    }
}
