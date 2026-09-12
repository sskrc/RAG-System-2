use crate::vfs::def::VirtualFS;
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
        let fd = {
            let open_files = self.open_files.lock().unwrap();
            match open_files.get(&fh).and_then(|opened| opened.file.as_raw_fd()) {
                Some(fd) => fd,
                None => {
                    reply.error(libc::EBADF);
                    return;
                }
            }
        };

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
        if !sleep {
            let ret = unsafe { libc::fcntl(fd, 37, &flock) };
            if ret == 0 {
                reply.ok();
            } else {
                let err = std::io::Error::last_os_error();
                reply.error(err.raw_os_error().unwrap_or(libc::EACCES));
            }
            return;
        }

        // F_OFD_SETLKW blocks until the conflicting lock goes away. fuser
        // dispatches every request on one thread, so waiting here would freeze
        // the whole mount. Wait on a dup of the descriptor instead: it shares
        // the open file description, so the lock lands on the same OFD, and
        // the reply is sent from the helper thread once fcntl returns.
        let dup_fd = unsafe { libc::dup(fd) };
        if dup_fd < 0 {
            let err = std::io::Error::last_os_error();
            reply.error(err.raw_os_error().unwrap_or(libc::EBADF));
            return;
        }
        let spawned = std::thread::Builder::new()
            .name("fuse-setlkw".into())
            .spawn(move || {
                let ret = unsafe { libc::fcntl(dup_fd, 38, &flock) };
                if ret == 0 {
                    reply.ok();
                } else {
                    let err = std::io::Error::last_os_error();
                    reply.error(err.raw_os_error().unwrap_or(libc::EACCES));
                }
                unsafe {
                    libc::close(dup_fd);
                }
            });
        if spawned.is_err() {
            // The reply moved into the closure only on success; a failed spawn
            // hands it back through the error path of the builder, which we
            // cannot recover, so the request is answered by fuser's Drop (EIO).
            unsafe {
                libc::close(dup_fd);
            }
        }
    }
}
