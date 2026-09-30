use crate::common::inode::{Acl, Inode};
use crate::common::metadata::MetadataStore;
use std::io::{Read, Seek, Write};
use std::os::unix::io::AsRawFd;
use std::path::Path;
use std::sync::Arc;

pub type BackendResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

/// Unified interface for storage backends (Metadata + Data)
pub trait StorageBackend: MetadataStore + Send + Sync {
    fn as_metadata(&self) -> &dyn MetadataStore;

    // Data operations
    fn open(&self, ino: u64, flags: i32) -> Result<Box<dyn BackendFile>, i32>;
    fn statfs(&self) -> (u64, u64, u64, u32);
    fn remove_inode_data(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn truncate(&self, ino: u64, size: u64)
        -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn materialize(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn import_file(
        &self,
        _parent: u64,
        _name: &str,
        _source_path: &Path,
        _owner_uid: u32,
        _owner_gid: u32,
        _mode: u32,
        _acl: Acl,
        _rich_metadata: Option<String>,
    ) -> BackendResult<Arc<Inode>> {
        Err("Backend does not support direct file import".into())
    }
    /// See [`crate::common::metadata::MetadataStore::import_temp_file`]. The
    /// default copies, like `import_file`.
    fn import_temp_file(
        &self,
        parent: u64,
        name: &str,
        source_path: &Path,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
        rich_metadata: Option<String>,
    ) -> BackendResult<Arc<Inode>> {
        StorageBackend::import_file(self, parent, name, source_path, owner_uid, owner_gid, mode, acl, rich_metadata)
    }
    fn replace_file_contents(&self, ino: u64, content: &[u8]) -> BackendResult<Arc<Inode>> {
        let mut file = self
            .open(ino, libc::O_WRONLY | libc::O_TRUNC)
            .map_err(std::io::Error::from_raw_os_error)?;
        file.write_all(content)?;
        file.sync_all()?;
        drop(file);

        let inode_arc = self
            .get_inode(ino)?
            .ok_or_else(|| format!("Inode {} not found", ino))?;
        let mut inode = (*inode_arc).clone();
        let now = std::time::SystemTime::now();
        inode.size = content.len() as u64;
        inode.mtime = now;
        inode.ctime = now;
        let updated = Arc::new(inode);
        self.save_inode(updated.clone())?;
        Ok(self.get_inode(ino)?.unwrap_or(updated))
    }
    /// [`Self::replace_file_contents`] with the new bytes in the file at
    /// `source` (a body streamed to disk, PA-46). The default reads it into
    /// memory; backends that store files on disk copy it instead.
    fn replace_file_contents_from_file(&self, ino: u64, source: &Path) -> BackendResult<Arc<Inode>> {
        let content = std::fs::read(source)?;
        StorageBackend::replace_file_contents(self, ino, &content)
    }
    fn create_directory(
        &self,
        _parent: u64,
        _name: &str,
        _owner_uid: u32,
        _owner_gid: u32,
        _mode: u32,
        _acl: Acl,
    ) -> BackendResult<Arc<Inode>> {
        Err("Backend does not support direct directory creation".into())
    }
}

/// Abstract file handle returned by a backend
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

// A dummy file that does nothing, used for virtual/inline files where VirtualFS handles I/O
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
