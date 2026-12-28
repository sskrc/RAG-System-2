//! Where each inode's content is, and the content operations that go there
//! (architecture-review-2026-10-16.md 段 S13・S14).
//!
//! The tree is one; the content of an inode comes from its mount's source:
//! the native store's pools, a host folder ([`LocalDir`]) or a Google Drive
//! folder ([`Drive`]). `FileOps` and the mount (VFS) ask here, and every
//! operation that changes a name or the content of an external mount's
//! entry changes the source first and the tree after, so the two say the
//! same. What changes in the source from outside is brought into the tree
//! by the reconciler (`fsops::reconcile`).

use crate::common::fs_error::FsError;
use crate::common::inode::{Acl, FileKind, Inode, NATIVE_MOUNT};
use crate::common::metadata::InodeUpdate;
use crate::storage::drive::Drive;
use crate::storage::file::{BackendFile, StdFile};
use crate::storage::local_dir::LocalDir;
use crate::storage::local_read::LocalRead;
use crate::storage::native::{Mtime, Native};
use crate::storage::tree::{ContentChange, TreeStore};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;

/// What a mount's source says about one entry: a host folder's, or a Google
/// Drive's.
#[derive(Debug, Clone, PartialEq)]
pub struct SourceEntry {
    pub kind: FileKind,
    pub size: u64,
    /// The permission bits.
    pub mode: u32,
    pub mtime: SystemTime,
    /// What the source knows the entry by while it lives (a host folder's
    /// `st_dev:st_ino`, a Drive file's id). A key seen under another name is
    /// the same entry moved.
    pub key: String,
    /// Its content as last written. A version that moved is new content.
    pub version: String,
    pub symlink_target: Option<String>,
}

/// What an external mount reads and writes.
#[derive(Clone)]
pub enum MountSource {
    Local(Arc<LocalDir>),
    Drive(Arc<Drive>),
}

/// An external mount, as attached.
#[derive(Clone)]
pub struct AttachedMount {
    pub source: MountSource,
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
    Drive {
        drive: Arc<Drive>,
        /// Its Drive file id.
        id: String,
        /// The content version the tree has for it (none for the root).
        version: Option<String>,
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
    mounts: parking_lot::RwLock<HashMap<u64, AttachedMount>>,
}

impl Sources {
    pub fn new(native: Arc<Native>) -> Self {
        Self { tree: native.tree().clone(), native, mounts: Default::default() }
    }

    pub fn native(&self) -> &Native {
        self.native.as_ref()
    }

    pub fn tree(&self) -> &Arc<TreeStore> {
        &self.tree
    }

    /// Mount `mount_id`'s source: there from now on, or gone (`None`).
    pub fn attach(&self, mount_id: u64, mount: Option<AttachedMount>) {
        let mut mounts = self.mounts.write();
        match mount {
            Some(mount) => {
                mounts.insert(mount_id, mount);
            }
            None => {
                mounts.remove(&mount_id);
            }
        }
    }

    pub fn mount(&self, mount_id: u64) -> Option<AttachedMount> {
        self.mounts.read().get(&mount_id).cloned()
    }

    /// Whether `inode` is the root of a mount other than the native one.
    pub fn is_mount_root(&self, inode: &Inode) -> bool {
        inode.mount_id != NATIVE_MOUNT && self.mount(inode.mount_id).is_some_and(|mount| mount.root_ino == inode.id)
    }

    /// Whether mount `mount_id`'s source knows an entry by one key for as
    /// long as it lives, whatever is written to it (a Drive file's id): a
    /// name whose key changed is then another entry. A host folder's key
    /// changes when an editor saves by renaming a new file into place, and
    /// the name stays the same entry.
    pub fn keys_outlive_writes(&self, mount_id: u64) -> bool {
        self.is_drive(mount_id)
    }

    fn is_drive(&self, mount_id: u64) -> bool {
        matches!(self.mount(mount_id).map(|mount| mount.source), Some(MountSource::Drive(_)))
    }

    /// Whether listing a folder of mount `mount_id` asks a remote service
    /// (and so is not done again for every listing).
    pub fn is_remote(&self, mount_id: u64) -> bool {
        self.keys_outlive_writes(mount_id)
    }

    /// Whether any mount attached is a remote one ([`Self::is_remote`]).
    pub fn has_remote(&self) -> bool {
        self.mounts.read().values().any(|mount| matches!(mount.source, MountSource::Drive(_)))
    }

    /// Whether mount `mount_id` takes a file's content only whole (a Drive):
    /// the mount's create, writes and truncate are refused there
    /// ([`FsError::ReadOnly`]), before anything asks the source.
    fn writes_whole_files(&self, mount_id: u64) -> bool {
        self.is_drive(mount_id)
    }

    /// Where `inode`'s content is. An inode of a mount that is not attached,
    /// or one its source does not know, is [`FsError::NotFound`].
    pub fn place(&self, inode: &Inode) -> Result<Place, FsError> {
        if inode.mount_id == NATIVE_MOUNT {
            return Ok(Place::Native);
        }
        let mount = self.mount(inode.mount_id).ok_or(FsError::NotFound)?;
        match mount.source {
            MountSource::Local(dir) => {
                if inode.id == mount.root_ino {
                    return Ok(Place::Local { dir, rel: PathBuf::new() });
                }
                let rel = self
                    .tree
                    .get_path_below(inode.id, mount.root_ino)
                    .map_err(FsError::from_store)?
                    .ok_or(FsError::NotFound)?;
                Ok(Place::Local { dir, rel: PathBuf::from(rel) })
            }
            MountSource::Drive(drive) => {
                if inode.id == mount.root_ino {
                    let id = drive.root_id().map_err(|error| error.into_fs(&inode.name))?;
                    return Ok(Place::Drive { drive, id, version: None });
                }
                let entry = self.tree.external_entry(inode.id).map_err(FsError::from_store)?.ok_or(FsError::NotFound)?;
                Ok(Place::Drive { drive, id: entry.key, version: Some(entry.version) })
            }
        }
    }

    /// What the source of `folder` has in it, by name; `None` in the native
    /// store, which has nothing to compare with.
    pub fn list_source(&self, folder: &Inode) -> Result<Option<Vec<(String, SourceEntry)>>, FsError> {
        match self.place(folder)? {
            Place::Native => Ok(None),
            Place::Local { dir, rel } => dir.list(&rel).map(Some).map_err(|error| FsError::from_host(error, &folder.name)),
            Place::Drive { drive, id, .. } => drive.list(&id).map(Some).map_err(|error| error.into_fs(&folder.name)),
        }
    }

    /// What the host folder of `folder`, one of a mount, has at `name` now;
    /// `None` when there is nothing there, for a name the tree would not
    /// take, and for any other source.
    pub fn stat_name(&self, folder: &Inode, name: &str) -> Result<Option<SourceEntry>, FsError> {
        if crate::common::names::validate_component_name(name).is_err() {
            return Ok(None);
        }
        match self.place(folder)? {
            Place::Local { dir, rel } => dir.stat(&rel.join(name)).map_err(|error| FsError::from_host(error, name)),
            Place::Native | Place::Drive { .. } => Ok(None),
        }
    }

    /// What the source says about `inode` itself now.
    pub fn stat_source(&self, inode: &Inode) -> Result<Option<SourceEntry>, FsError> {
        match self.place(inode)? {
            Place::Native => Ok(None),
            Place::Local { dir, rel } => dir.stat(&rel).map_err(|error| FsError::from_host(error, &inode.name)),
            Place::Drive { drive, id, .. } => drive.stat(&id).map_err(|error| error.into_fs(&inode.name)),
        }
    }

    /// Whether the source still has the entry `key` where the tree names
    /// `inode`: a host file can have a second name (a hard link). A Drive
    /// file is in one folder, so one found elsewhere has moved.
    pub fn still_named(&self, inode: &Inode, key: &str) -> bool {
        match self.place(inode) {
            Ok(Place::Local { dir, rel }) => dir.stat(&rel).ok().flatten().is_some_and(|there| there.key == key),
            _ => false,
        }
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
            Place::Drive { drive, id, version } => {
                drive.read(&id, version.as_deref()).map_err(|error| error.into_fs(&inode.name))
            }
        }
    }

    /// A handle on `inode`'s content for the mount (FUSE, SMB). A Drive
    /// file opens to read only: it is written whole, through FileOps.
    pub fn open(&self, inode: &Inode, flags: i32) -> Result<Box<dyn BackendFile>, i32> {
        let writes = flags & libc::O_ACCMODE != libc::O_RDONLY || flags & libc::O_TRUNC != 0;
        if writes && self.writes_whole_files(inode.mount_id) {
            return Err(FsError::ReadOnly.errno());
        }
        match self.place(inode).map_err(|error| error.errno())? {
            Place::Native => self.native.open(inode.id, flags),
            Place::Local { dir, rel } => dir
                .open(&rel, flags)
                .map(|file| Box::new(StdFile(file)) as Box<dyn BackendFile>)
                .map_err(|error| error.raw_os_error().unwrap_or(libc::EIO)),
            Place::Drive { drive, id, version } => drive
                    .open_copy(&id, version.as_deref())
                .map(|file| Box::new(StdFile(file)) as Box<dyn BackendFile>)
                .map_err(|error| error.into_fs(&inode.name).errno()),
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
    ) -> Result<Arc<Inode>, FsError> {
        let inode = match self.place(parent)? {
            Place::Native => {
                return if consume {
                    self.native.import_temp_file(parent.id, name, source, owner_uid, owner_gid, mode, acl)
                } else {
                    self.native.import_file(parent.id, name, source, owner_uid, owner_gid, mode, acl)
                }
                .map_err(FsError::from_store)
            }
            Place::Local { dir, rel } => {
                let rel = rel.join(name);
                let made = dir.create_file(&rel, Some(source), mode).map_err(|error| FsError::from_host(error, name))?;
                let undo = || {
                    let _ = dir.remove(&rel);
                };
                self.record_new(&undo, parent, name, &made, FileKind::File, owner_uid, owner_gid, mode, acl)?
            }
            Place::Drive { drive, id: parent_id, .. } => {
                let made = drive.create_file(&parent_id, name, source).map_err(|error| error.into_fs(name))?;
                let undo = || drive.discard(&made.key);
                self.record_new(&undo, parent, name, &made, FileKind::File, owner_uid, owner_gid, mode, acl)?
            }
        };
        Ok(inode)
    }

    /// A new empty file, `inode` named `parent/name` (the mount's create).
    pub fn create_empty_file(&self, inode: Arc<Inode>, parent: &Inode, name: &str, writer: u32) -> Result<Arc<Inode>, FsError> {
        if self.writes_whole_files(parent.mount_id) {
            return Err(FsError::ReadOnly);
        }
        match self.place(parent)? {
            Place::Native => {
                self.native.create_empty_file(inode.clone(), parent.id, name, writer).map_err(FsError::from_store)?;
                Ok(self.tree.get_inode(inode.id).map_err(FsError::from_store)?.unwrap_or(inode))
            }
            Place::Local { dir, rel } => {
                let rel = rel.join(name);
                let made = dir.create_file(&rel, None, inode.mode).map_err(|error| FsError::from_host(error, name))?;
                let undo = || {
                    let _ = dir.remove(&rel);
                };
                self.link_new(&undo, inode, parent, name, &made)
            }
            Place::Drive { .. } => unreachable!("refused above"),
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
                let made = dir.mkdir(&rel, mode).map_err(|error| FsError::from_host(error, name))?;
                let undo = || {
                    let _ = dir.remove(&rel);
                };
                self.record_new(&undo, parent, name, &made, FileKind::Directory, owner_uid, owner_gid, mode, acl)
            }
            Place::Drive { drive, id: parent_id, .. } => {
                let made = drive.mkdir(&parent_id, name).map_err(|error| error.into_fs(name))?;
                let undo = || drive.discard(&made.key);
                self.record_new(&undo, parent, name, &made, FileKind::Directory, owner_uid, owner_gid, mode, acl)
            }
        }
    }

    /// New contents for the file `inode`, in every place it is kept at once.
    pub fn replace(&self, inode: &Inode, contents: NewContents<'_>, mtime: Mtime) -> Result<Arc<Inode>, FsError> {
        let place = self.place(inode)?;
        if let Place::Native = place {
            return match contents {
                NewContents::File(path) => self.native.replace_file_contents_from_file(inode.id, path, mtime),
                NewContents::Bytes(bytes) => self.native.replace_file_contents(inode.id, bytes, mtime),
            }
            .map_err(FsError::from_store);
        }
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
        let written = match place {
            Place::Native => unreachable!("the native store returned above"),
            Place::Local { dir, rel } => dir.replace(&rel, source).map_err(|error| FsError::from_host(error, &inode.name))?,
            Place::Drive { drive, id, .. } => drive.replace(&id, source).map_err(|error| error.into_fs(&inode.name))?,
        };
        let now = SystemTime::now();
        let update = match mtime {
            Mtime::Now => InodeUpdate::content_written(Some(written.size), now),
            Mtime::Keep => InodeUpdate::content_rewritten(Some(written.size), now),
        };
        self.tree.update_inode(inode.id, &update).map_err(FsError::from_store)?;
        self.tree.record_external(inode.id, &written.key, &written.version).map_err(FsError::from_store)?;
        self.tree.get_inode(inode.id).map_err(FsError::from_store)?.ok_or(FsError::NotFound)
    }

    /// Before the content of `inode` is changed in place, outside
    /// [`Self::replace`] (a truncation): what records the change when it is
    /// done. `None` for a mount, whose source is compared when it is listed.
    pub fn begin_content_change(&self, inode: &Inode) -> Result<Option<ContentChange>, FsError> {
        match self.place(inode)? {
            Place::Native => self.tree.begin_content_change(inode.id).map(Some).map_err(FsError::from_store),
            _ => Ok(None),
        }
    }

    /// Cut or lengthen the file `inode` (the mount's truncate).
    pub fn truncate(&self, inode: &Inode, size: u64) -> Result<(), FsError> {
        if self.writes_whole_files(inode.mount_id) {
            return Err(FsError::ReadOnly);
        }
        match self.place(inode)? {
            Place::Native => self.native.truncate(inode.id, size).map_err(FsError::from_store),
            Place::Local { dir, rel } => dir.truncate(&rel, size).map_err(|error| FsError::from_host(error, &inode.name)),
            Place::Drive { .. } => unreachable!("refused above"),
        }
    }

    /// Take the name `parent/name` of `inode` away in its source, before the
    /// tree does: the native store keeps no names; a host folder does, and
    /// a Drive file goes to Drive's trash. A mount's root is not removed
    /// ([`FsError::Busy`]).
    pub fn remove_name(&self, parent: &Inode, name: &str, inode: &Inode) -> Result<(), FsError> {
        if self.is_mount_root(inode) {
            return Err(FsError::Busy);
        }
        match self.place(parent)? {
            Place::Native => Ok(()),
            Place::Local { dir, rel } => dir.remove(&rel.join(name)).map_err(|error| FsError::from_host(error, name)),
            Place::Drive { .. } => match self.place(inode)? {
                Place::Drive { drive, id, .. } => drive.remove(&id).map_err(|error| error.into_fs(name)),
                _ => Err(FsError::NotFound),
            },
        }
    }

    /// Move `from_parent/from_name` (`moving`) to `to_parent/to_name` in its
    /// source, before the tree does. Within one mount only
    /// ([`FsError::CrossDevice`] otherwise); a mount's root does not move
    /// ([`FsError::Busy`]). With `replace`, what `to_name` was goes in the
    /// same step (in a Drive, to its trash just before).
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
            (Place::Drive { drive, id: from, .. }, Place::Drive { id: to, .. }) => {
                let Place::Drive { id, .. } = self.place(moving)? else {
                    return Err(FsError::NotFound);
                };
                if replace {
                    if let Some(taken) = self.tree.lookup(to_parent.id, to_name).map_err(FsError::from_store)? {
                        let taken = self.tree.get_inode(taken).map_err(FsError::from_store)?.ok_or(FsError::NotFound)?;
                        if let Place::Drive { id: taken, .. } = self.place(&taken)? {
                            drive.remove(&taken).map_err(|error| error.into_fs(to_name))?;
                        }
                    }
                }
                drive.rename(&id, to_name, &from, &to).map(drop).map_err(|error| error.into_fs(to_name))
            }
            _ => Ok(()),
        }
    }

    /// An inode with no name left goes, and what was made of it (its blob in
    /// the pools, its thumbnails and previews, by uuid; a Drive file's
    /// copies).
    pub fn remove_inode_data(&self, ino: u64) -> Result<(), FsError> {
        if let Ok(Some(inode)) = self.tree.get_inode(ino) {
            if let Some(MountSource::Drive(drive)) = self.mount(inode.mount_id).map(|mount| mount.source) {
                if let Ok(Some(entry)) = self.tree.external_entry(ino) {
                    drive.forget(&entry.key);
                }
            }
        }
        self.native.remove_inode_data(ino).map_err(FsError::from_store)
    }

    /// Record an entry the source just made as the inode `parent/name`.
    #[allow(clippy::too_many_arguments)]
    fn record_new(
        &self,
        undo: &dyn Fn(),
        parent: &Inode,
        name: &str,
        made: &SourceEntry,
        kind: FileKind,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
    ) -> Result<Arc<Inode>, FsError> {
        let now = SystemTime::now();
        let id = match self.tree.next_inode() {
            Ok(id) => id,
            Err(error) => {
                undo();
                return Err(FsError::from_store(error));
            }
        };
        let inode = Arc::new(Inode {
            id,
            parent_id: parent.id,
            name: name.to_string(),
            kind,
            owner_uid,
            owner_gid,
            mode,
            acl,
            file_uuid: uuid::Uuid::new_v4().to_string(),
            size: made.size,
            content_version: 0,
            mount_id: parent.mount_id,
            atime: now,
            mtime: made.mtime,
            ctime: now,
            crtime: now,
            nlink: 1,
            xattrs: Default::default(),
            symlink_target: None,
        });
        self.link_new(undo, inode, parent, name, made)
    }

    /// Name `inode` `parent/name` with what the source says of it; the
    /// source's entry goes again if the tree will not take it (the name was
    /// taken there meanwhile).
    fn link_new(&self, undo: &dyn Fn(), inode: Arc<Inode>, parent: &Inode, name: &str, made: &SourceEntry) -> Result<Arc<Inode>, FsError> {
        let id = inode.id;
        if let Err(error) = self.tree.create_linked_external(inode.clone(), parent.id, name, &made.key, &made.version) {
            undo();
            return Err(FsError::from_store(error));
        }
        Ok(self.tree.get_inode(id).map_err(FsError::from_store)?.unwrap_or(inode))
    }
}
