//! Where each inode's content is, and the content operations that go there
//! (architecture-review-2026-10-16.md 段 S13).
//!
//! The tree is one; the content of an inode comes from its mount's source:
//! the native store's pools, or a host folder ([`LocalDir`]). `FileOps` and
//! the mount (VFS) ask here, and every operation that changes a name or the
//! content of a host folder's entry changes the folder first and the tree
//! after, so the two say the same. What changes in the folder from outside
//! is brought into the tree by the reconciler.

use crate::common::fs_error::FsError;
use crate::common::inode::{Acl, FileKind, Inode, NATIVE_MOUNT};
use crate::common::metadata::InodeUpdate;
use crate::storage::file::{BackendFile, StdFile};
use crate::storage::local_dir::{HostEntry, LocalDir};
use crate::storage::local_read::LocalRead;
use crate::storage::native::{Mtime, Native};
use crate::storage::tree::TreeStore;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;

/// A host folder's mount, as attached.
#[derive(Clone)]
pub struct LocalMount {
    pub dir: Arc<LocalDir>,
    pub root_ino: u64,
}

/// Where an inode's content is.
pub enum Place {
    Native,
    Local {
        dir: Arc<LocalDir>,
        /// Below the mount's root; empty for the root itself.
        rel: PathBuf,
    },
}

/// What new contents come from.
pub enum NewContents<'a> {
    File(&'a Path),
    Bytes(&'a [u8]),
}

pub struct Sources {
    tree: Arc<TreeStore>,
    native: Arc<Native>,
    local: parking_lot::RwLock<HashMap<u64, LocalMount>>,
}

impl Sources {
    pub fn new(native: Arc<Native>) -> Self {
        Self { tree: native.tree().clone(), native, local: Default::default() }
    }

    pub fn native(&self) -> &Native {
        self.native.as_ref()
    }

    pub fn tree(&self) -> &Arc<TreeStore> {
        &self.tree
    }

    /// Mount `mount_id`'s host folder: there from now on, or gone (`None`).
    pub fn set_local(&self, mount_id: u64, mount: Option<LocalMount>) {
        let mut local = self.local.write();
        match mount {
            Some(mount) => {
                local.insert(mount_id, mount);
            }
            None => {
                local.remove(&mount_id);
            }
        }
    }

    pub fn local_mount(&self, mount_id: u64) -> Option<LocalMount> {
        self.local.read().get(&mount_id).cloned()
    }

    /// Whether `inode` is the root of a mount other than the native one.
    pub fn is_mount_root(&self, inode: &Inode) -> bool {
        inode.mount_id != NATIVE_MOUNT && self.local_mount(inode.mount_id).is_some_and(|mount| mount.root_ino == inode.id)
    }

    /// Where `inode`'s content is. An inode of a mount that is not attached,
    /// or one with no name below its mount's root, is [`FsError::NotFound`].
    pub fn place(&self, inode: &Inode) -> Result<Place, FsError> {
        if inode.mount_id == NATIVE_MOUNT {
            return Ok(Place::Native);
        }
        let mount = self.local_mount(inode.mount_id).ok_or(FsError::NotFound)?;
        if inode.id == mount.root_ino {
            return Ok(Place::Local { dir: mount.dir, rel: PathBuf::new() });
        }
        let rel = self
            .tree
            .get_path_below(inode.id, mount.root_ino)
            .map_err(FsError::from_store)?
            .ok_or(FsError::NotFound)?;
        Ok(Place::Local { dir: mount.dir, rel: PathBuf::from(rel) })
    }

    /// Where the bytes of `inode` (a file) are, to read.
    pub fn read(&self, inode: &Inode) -> Result<LocalRead, FsError> {
        match inode.kind {
            FileKind::File => {}
            FileKind::Directory => return Err(FsError::IsADirectory),
            _ => return Err(FsError::NotFound),
        }
        match self.place(inode)? {
            Place::Native => self
                .native
                .storage()
                .get_read_path(&inode.file_uuid)
                .map(LocalRead::at)
                .ok_or(FsError::NotFound),
            Place::Local { dir, rel } => dir.read(&rel).map_err(|error| FsError::from_host(error, &inode.name)),
        }
    }

    /// A handle on `inode`'s content for the mount (FUSE, SMB).
    pub fn open(&self, inode: &Inode, flags: i32) -> Result<Box<dyn BackendFile>, i32> {
        match self.place(inode).map_err(|error| error.errno())? {
            Place::Native => self.native.open(inode.id, flags),
            Place::Local { dir, rel } => dir
                .open(&rel, flags)
                .map(|file| Box::new(StdFile(file)) as Box<dyn BackendFile>)
                .map_err(|error| error.raw_os_error().unwrap_or(libc::EIO)),
        }
    }

    /// A new file `parent/name` with the bytes of `source` (moved when
    /// `consume` and the native store can take it as it is).
    #[allow(clippy::too_many_arguments)]
    pub fn import_file(
        &self,
        parent: &Inode,
        name: &str,
        source: &Path,
        consume: bool,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
        rich_metadata: Option<String>,
    ) -> Result<Arc<Inode>, FsError> {
        match self.place(parent)? {
            Place::Native => if consume {
                self.native.import_temp_file(parent.id, name, source, owner_uid, owner_gid, mode, acl, rich_metadata)
            } else {
                self.native.import_file(parent.id, name, source, owner_uid, owner_gid, mode, acl, rich_metadata)
            }
            .map_err(FsError::from_store),
            Place::Local { dir, rel } => {
                let rel = rel.join(name);
                let host = dir.create_file(&rel, Some(source), mode).map_err(|error| FsError::from_host(error, name))?;
                let inode = self.record_new(&dir, &rel, parent, name, &host, FileKind::File, owner_uid, owner_gid, mode, acl)?;
                if rich_metadata.is_some() {
                    self.tree.set_rich_metadata(inode.id, rich_metadata).map_err(FsError::from_store)?;
                }
                Ok(inode)
            }
        }
    }

    /// A new empty file, `inode` named `parent/name` (the mount's create).
    pub fn create_empty_file(&self, inode: Arc<Inode>, parent: &Inode, name: &str) -> Result<Arc<Inode>, FsError> {
        match self.place(parent)? {
            Place::Native => {
                self.native.create_empty_file(inode.clone(), parent.id, name).map_err(FsError::from_store)?;
                Ok(self.tree.get_inode(inode.id).map_err(FsError::from_store)?.unwrap_or(inode))
            }
            Place::Local { dir, rel } => {
                let rel = rel.join(name);
                let host = dir.create_file(&rel, None, inode.mode).map_err(|error| FsError::from_host(error, name))?;
                self.link_new(&dir, &rel, inode, parent, name, &host)
            }
        }
    }

    /// A new folder `parent/name`.
    pub fn create_directory(
        &self,
        parent: &Inode,
        name: &str,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
    ) -> Result<Arc<Inode>, FsError> {
        match self.place(parent)? {
            Place::Native => self
                .native
                .create_directory(parent.id, name, owner_uid, owner_gid, mode, acl)
                .map_err(FsError::from_store),
            Place::Local { dir, rel } => {
                let rel = rel.join(name);
                let host = dir.mkdir(&rel, mode).map_err(|error| FsError::from_host(error, name))?;
                self.record_new(&dir, &rel, parent, name, &host, FileKind::Directory, owner_uid, owner_gid, mode, acl)
            }
        }
    }

    /// New contents for the file `inode`, in every place it is kept at once.
    pub fn replace(&self, inode: &Inode, contents: NewContents<'_>, mtime: Mtime) -> Result<Arc<Inode>, FsError> {
        match self.place(inode)? {
            Place::Native => match contents {
                NewContents::File(path) => self.native.replace_file_contents_from_file(inode.id, path, mtime),
                NewContents::Bytes(bytes) => self.native.replace_file_contents(inode.id, bytes, mtime),
            }
            .map_err(FsError::from_store),
            Place::Local { dir, rel } => {
                let staged;
                let source = match contents {
                    NewContents::File(path) => path,
                    NewContents::Bytes(bytes) => {
                        staged = crate::common::scratch::ScratchPath::new(
                            crate::common::scratch::work_dir("replace").join(uuid::Uuid::new_v4().to_string()),
                        );
                        std::fs::write(staged.path(), bytes).map_err(FsError::io)?;
                        staged.path()
                    }
                };
                let host = dir.replace(&rel, source).map_err(|error| FsError::from_host(error, &inode.name))?;
                let now = SystemTime::now();
                let update = match mtime {
                    Mtime::Now => InodeUpdate::content_written(Some(host.size), now),
                    Mtime::Keep => InodeUpdate::content_rewritten(Some(host.size), now),
                };
                self.tree.update_inode(inode.id, &update).map_err(FsError::from_store)?;
                self.tree.record_external(inode.id, &host.key, &host.version).map_err(FsError::from_store)?;
                self.tree.get_inode(inode.id).map_err(FsError::from_store)?.ok_or(FsError::NotFound)
            }
        }
    }

    /// Cut or lengthen the file `inode` (the mount's truncate).
    pub fn truncate(&self, inode: &Inode, size: u64) -> Result<(), FsError> {
        match self.place(inode)? {
            Place::Native => self.native.truncate(inode.id, size).map_err(FsError::from_store),
            Place::Local { dir, rel } => dir.truncate(&rel, size).map_err(|error| FsError::from_host(error, &inode.name)),
        }
    }

    /// Take the name `parent/name` of `inode` away in its source, before the
    /// tree does: the native store keeps no names; a host folder does. A
    /// mount's root is not removed ([`FsError::Busy`]).
    pub fn remove_name(&self, parent: &Inode, name: &str, inode: &Inode) -> Result<(), FsError> {
        if self.is_mount_root(inode) {
            return Err(FsError::Busy);
        }
        match self.place(parent)? {
            Place::Native => Ok(()),
            Place::Local { dir, rel } => dir.remove(&rel.join(name)).map_err(|error| FsError::from_host(error, name)),
        }
    }

    /// Move `from_parent/from_name` (`moving`) to `to_parent/to_name` in its
    /// source, before the tree does. Within one mount only
    /// ([`FsError::CrossDevice`] otherwise); a mount's root does not move
    /// ([`FsError::Busy`]). With `replace`, what `to_name` was goes in the
    /// same step.
    pub fn rename(
        &self,
        from_parent: &Inode,
        from_name: &str,
        to_parent: &Inode,
        to_name: &str,
        moving: &Inode,
        replace: bool,
    ) -> Result<(), FsError> {
        if self.is_mount_root(moving) {
            return Err(FsError::Busy);
        }
        if from_parent.mount_id != to_parent.mount_id {
            return Err(FsError::CrossDevice);
        }
        match (self.place(from_parent)?, self.place(to_parent)?) {
            (Place::Local { dir, rel: from }, Place::Local { rel: to, .. }) => dir
                .rename(&from.join(from_name), &to.join(to_name), replace)
                .map_err(|error| FsError::from_host(error, to_name)),
            _ => Ok(()),
        }
    }

    /// An inode with no name left goes, and what was made of it (its blob in
    /// the pools, its thumbnails and previews, by uuid).
    pub fn remove_inode_data(&self, ino: u64) -> Result<(), FsError> {
        self.native.remove_inode_data(ino).map_err(FsError::from_store)
    }

    /// Record a host entry just made as the inode `parent/name`.
    #[allow(clippy::too_many_arguments)]
    fn record_new(
        &self,
        dir: &LocalDir,
        rel: &Path,
        parent: &Inode,
        name: &str,
        host: &HostEntry,
        kind: FileKind,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
    ) -> Result<Arc<Inode>, FsError> {
        let now = SystemTime::now();
        let inode = Arc::new(Inode {
            id: self.tree.next_inode().map_err(FsError::from_store)?,
            parent_id: parent.id,
            name: name.to_string(),
            kind,
            owner_uid,
            owner_gid,
            mode,
            acl,
            file_uuid: uuid::Uuid::new_v4().to_string(),
            size: host.size,
            content_version: 0,
            mount_id: parent.mount_id,
            atime: now,
            mtime: host.mtime,
            ctime: now,
            crtime: now,
            nlink: 1,
            xattrs: Default::default(),
            symlink_target: None,
        });
        self.link_new(dir, rel, inode, parent, name, host)
    }

    /// Name `inode` `parent/name` with what the host says of it; the host's
    /// entry goes again if the tree will not take it (the name was taken
    /// there meanwhile).
    fn link_new(
        &self,
        dir: &LocalDir,
        rel: &Path,
        inode: Arc<Inode>,
        parent: &Inode,
        name: &str,
        host: &HostEntry,
    ) -> Result<Arc<Inode>, FsError> {
        let id = inode.id;
        if let Err(error) = self.tree.create_linked_external(inode.clone(), parent.id, name, &host.key, &host.version) {
            let _ = dir.remove(rel);
            return Err(FsError::from_store(error));
        }
        Ok(self.tree.get_inode(id).map_err(FsError::from_store)?.unwrap_or(inode))
    }
}
