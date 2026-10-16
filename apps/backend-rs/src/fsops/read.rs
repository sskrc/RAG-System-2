//! Reading a file's bytes: the one way the API, the AI chat and the workers
//! find them (AR-3). A file of the native store is read at its blob in a
//! pool; a file of an external mount (段 S13・S14) will be read through its
//! source, which is why the readers ask here and not the pools.

use crate::common::fs_error::FsError;
use crate::common::inode::Inode;
use crate::fsops::FileOps;
use crate::storage::local_read::LocalRead;

impl FileOps {
    /// Where to read `inode`'s content on this host: a pool's copy, or the
    /// host folder's file opened beneath its mount's root. `NotFound` when
    /// no online pool holds it (its disk is not mounted), or its mount is
    /// not attached.
    pub fn read(&self, inode: &Inode) -> Result<LocalRead, FsError> {
        self.sources().read(inode)
    }

    /// [`Self::read`] of the file named by `uuid`, for a reader that holds
    /// the uuid and not the inode (a queued job, a derived row).
    pub fn read_uuid(&self, uuid: &str) -> Result<LocalRead, FsError> {
        let inode = self
            .metadata()
            .get_inode_by_uuid(uuid)
            .map_err(FsError::from_store)?
            .ok_or(FsError::NotFound)?;
        self.read(&inode)
    }
}
