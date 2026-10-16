//! An open file of the mount: what FUSE reads from and writes to.

use std::io::{Read, Seek, Write};
use std::os::unix::io::AsRawFd;

/// An open file's bytes, whichever store holds them.
pub trait BackendFile: Read + Write + Seek + Send + Sync {
    fn sync_all(&mut self) -> std::io::Result<()>;
    fn as_raw_fd(&self) -> Option<i32>;
    fn fallocate(&mut self, mode: i32, offset: i64, length: i64) -> std::io::Result<()>;

    /// What closing a descriptor on this handle does (FUSE flush, sent on
    /// every close(2)): nothing by default. Durability is fsync's; a sync on
    /// every close made copying and even reading many small files slow
    /// (PA-70). A backend whose writes only reach their store on an explicit
    /// push does it here, so that close(2) reports a failure.
    fn flush_on_close(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

// Wrapper to treat a standard std::fs::File as a BackendFile
pub struct StdFile(pub std::fs::File);

impl Read for StdFile {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.0.read(buf)
    }
}

impl Write for StdFile {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.write(buf)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.0.flush()
    }
}

impl Seek for StdFile {
    fn seek(&mut self, pos: std::io::SeekFrom) -> std::io::Result<u64> {
        self.0.seek(pos)
    }
}

impl BackendFile for StdFile {
    fn sync_all(&mut self) -> std::io::Result<()> {
        self.0.sync_all()
    }
    fn as_raw_fd(&self) -> Option<i32> {
        Some(self.0.as_raw_fd())
    }
    fn fallocate(&mut self, mode: i32, offset: i64, length: i64) -> std::io::Result<()> {
        use std::os::unix::io::AsRawFd;
        let fd = self.0.as_raw_fd();
        let ret = unsafe { libc::fallocate(fd, mode, offset, length) };
        if ret == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }
}

/// A file with nothing behind it: reads are empty and writes go nowhere.
pub struct NullFile;

impl Read for NullFile {
    fn read(&mut self, _buf: &mut [u8]) -> std::io::Result<usize> {
        Ok(0)
    }
}

impl Write for NullFile {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Seek for NullFile {
    fn seek(&mut self, _pos: std::io::SeekFrom) -> std::io::Result<u64> {
        Ok(0)
    }
}

impl BackendFile for NullFile {
    fn sync_all(&mut self) -> std::io::Result<()> {
        Ok(())
    }
    fn as_raw_fd(&self) -> Option<i32> {
        None
    }
    fn fallocate(&mut self, _mode: i32, _offset: i64, _length: i64) -> std::io::Result<()> {
        Ok(())
    }
}
