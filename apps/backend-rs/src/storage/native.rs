//! The native store's content: every file's bytes as a blob named by its
//! uuid in the storage pools, mirrored across a pool group
//! (architecture-review-2026-10-16.md 段 S8). Its tree is the [`TreeStore`];
//! this holds what the tree's rows point at.

use crate::common::inode::{Acl, FileKind, Inode};
use crate::storage::file::{BackendFile, StdFile};
use crate::storage::tree::TreeStore;
use crate::storage::Storage;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::SystemTime;

type BackendResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub struct Native {
    metadata: Arc<TreeStore>,
    storage: Storage,
}

impl Native {
    pub fn new(metadata: Arc<TreeStore>, storage: Storage) -> Self {
        Self { metadata, storage }
    }

    pub fn tree(&self) -> &Arc<TreeStore> {
        &self.metadata
    }

    pub fn storage(&self) -> &Storage {
        &self.storage
    }

    /// Make `inode` (a new, empty file with its uuid) as `parent/name`, with
    /// an empty blob on every mirror: FUSE's create and mknod. Every file
    /// has its blob from the start, so every reader can open it.
    pub fn create_empty_file(&self, inode: Arc<Inode>, parent: u64, name: &str, writer: u32) -> BackendResult<()> {
        let uuid = inode.file_uuid.clone();
        let paths = self.storage.allocate_write_paths(&uuid);
        if paths.is_empty() {
            return Err("Failed to allocate object storage paths".into());
        }
        let made: std::io::Result<()> = paths.iter().try_for_each(|path| {
            if let Some(dir) = path.parent() {
                fs::create_dir_all(dir)?;
            }
            fs::File::create(path).map(drop)
        });
        if let Err(error) = made {
            self.storage.delete_physical_file(&uuid);
            return Err(error.into());
        }
        if let Err(error) = self.metadata.create_linked_file(inode, parent, name, writer) {
            self.storage.delete_physical_file(&uuid);
            return Err(error);
        }
        Ok(())
    }

    /// The changes of content the last run did not get on the row
    /// ([`TreeStore::begin_content_change`]) are put there, before anything is
    /// served: the size the newest copy has and a new version, whether or not
    /// the size is another, for the bytes may be. How many.
    pub fn settle_unfinished_changes(&self) -> BackendResult<usize> {
        let changes = self.metadata.unfinished_content_changes()?;
        let found = changes.len();
        for (ino, change) in changes {
            let Some(inode) = self.metadata.get_inode(ino)?.filter(|inode| inode.kind == FileKind::File) else {
                change.abandon();
                continue;
            };
            let newest = self
                .storage
                .get_existing_paths(&inode.file_uuid)
                .into_iter()
                .filter_map(|path| fs::metadata(&path).ok().and_then(|meta| Some((meta.modified().ok()?, meta.len(), path))))
                .max();
            // Its pools may be away: the mark waits for them.
            let Some((_, size, path)) = newest else {
                continue;
            };
            self.storage.mark_pending(&path);
            tracing::warn!(ino, row = inode.size, content = size, "a change of a file's content was cut off; the row follows the content");
            change.record(&crate::common::metadata::InodeUpdate::content_written(Some(size), SystemTime::now()), true)?;
        }
        Ok(found)
    }

    /// Inodes no directory entry names (a file that was open when its last
    /// name went, then a crash) go with their blobs, before anything is
    /// served (PA-69, PA-78).
    pub fn remove_nameless_inodes(&self) -> BackendResult<usize> {
        let inos = self.metadata.list_nameless_inodes()?;
        for ino in &inos {
            self.remove_inode_data(*ino)?;
        }
        Ok(inos.len())
    }
}

impl Native {

    pub fn open(&self, ino: u64, flags: i32) -> Result<Box<dyn BackendFile>, i32> {
        let inode_arc = self
            .metadata
            .get_inode(ino)
            .map_err(|_| libc::EIO)?
            .ok_or(libc::ENOENT)?;

        let uuid = &inode_arc.file_uuid;

        let writing = (flags & libc::O_ACCMODE) != libc::O_RDONLY;
        let path = if !writing {
            match self.storage.get_read_path(uuid) {
                Some(path) => path,
                // An empty file whose blob is not there (its pool is offline,
                // or it went) reads as what it is: nothing.
                None if inode_arc.size == 0 => return Ok(Box::new(crate::storage::file::NullFile)),
                None => return Err(libc::ENOENT),
            }
        } else {
            // One copy of the group: the one already ahead of its mirrors,
            // if a write has not reached them yet.
            match self.storage.get_write_path(uuid) {
                Some(path) => path,
                None => self
                    .storage
                    .allocate_write_paths(uuid)
                    .first()
                    .cloned()
                    .ok_or(libc::EIO)?,
            }
        };
        if writing && (flags & libc::O_TRUNC) != 0 {
            // Opening with O_TRUNC already changes this copy (PA-31).
            self.storage.mark_pending(&path);
        }

        let mut options = fs::OpenOptions::new();
        let acc_mode = flags & libc::O_ACCMODE;
        if acc_mode == libc::O_RDONLY || acc_mode == libc::O_RDWR {
            options.read(true);
        }
        if acc_mode == libc::O_WRONLY || acc_mode == libc::O_RDWR {
            options.write(true);
        }
        if (flags & libc::O_APPEND) != 0 {
            options.append(true);
        }
        // Not when the blob is already empty, as one is right after it is
        // made (every file created through FUSE, opened with the O_TRUNC of
        // a `cp` or an `open(..., "w")`). On ext4 a truncation to
        // zero marks the file to be written out at its next close
        // (`auto_da_alloc`), and on a busy disk that close took 0.1–0.5 s,
        // holding a FUSE request thread — the close of a read-only handle
        // too, when the kernel's RELEASE of the writing one came later
        // (fuse-dispatch-thread-2026-10-06.md).
        if (flags & libc::O_TRUNC) != 0 && !fs::metadata(&path).is_ok_and(|meta| meta.len() == 0) {
            options.truncate(true);
        }
        // A writer makes the blob if it is not there (a file made before its
        // blob was, its pool replaced): there is nothing in it to lose.
        if writing {
            options.create(true);
        }

        let file = options
            .open(&path)
            .map_err(|e| e.raw_os_error().unwrap_or(libc::EIO))?;
        if writing {
            return Ok(Box::new(MirroredWrite {
                file: StdFile(file),
                storage: self.storage.clone(),
                path,
                wrote: (flags & libc::O_TRUNC) != 0,
            }));
        }
        Ok(Box::new(StdFile(file)))
    }

    pub fn statfs(&self) -> (u64, u64, u64, u32) {
        let (t, f, a, b) = self.storage.get_total_stats();
        (t, f, a, b as u32)
    }

    pub fn remove_inode_data(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if let Some(inode) = self.metadata.get_inode(ino)? {
            if inode.kind == FileKind::File {
                // A blob belongs to exactly one inode (hard links share
                // the inode, not the blob; see `idx_inodes_blob`), so the
                // last name going away deletes the bytes.
                self.storage.delete_physical_file(&inode.file_uuid);
            }
        }
        self.metadata.remove_inode(ino)
    }

    pub fn import_file(
        &self,
        parent: u64,
        name: &str,
        source_path: &Path,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
    ) -> BackendResult<Arc<Inode>> {
        self.import_into(parent, name, source_path, false, owner_uid, owner_gid, mode, acl)
    }

    /// The temp file is renamed into the first pool when it is on the same
    /// filesystem, instead of copied (PA-201).
    pub fn import_temp_file(
        &self,
        parent: u64,
        name: &str,
        source_path: &Path,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
    ) -> BackendResult<Arc<Inode>> {
        self.import_into(parent, name, source_path, true, owner_uid, owner_gid, mode, acl)
    }

    pub fn replace_file_contents(&self, ino: u64, content: &[u8], mtime: Mtime) -> BackendResult<Arc<Inode>> {
        self.replace_blob(ino, content.len() as u64, mtime, &|paths| super::durable::replace_all(paths, content))
    }

    /// Copied from the file into each mirror's staging sibling, never read
    /// into memory whole (PA-46).
    pub fn replace_file_contents_from_file(&self, ino: u64, source: &Path, mtime: Mtime) -> BackendResult<Arc<Inode>> {
        let size = std::fs::metadata(source)?.len();
        self.replace_blob(ino, size, mtime, &|paths| super::durable::replace_all_from_file(paths, source))
    }

    pub fn create_directory(
        &self,
        parent: u64,
        name: &str,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
    ) -> BackendResult<Arc<Inode>> {
        let parent_inode = self
            .metadata
            .get_inode(parent)?
            .ok_or_else(|| format!("Parent inode {} not found", parent))?;
        if parent_inode.kind != FileKind::Directory {
            return Err("Parent is not a directory".into());
        }
        if self.metadata.lookup(parent, name)?.is_some() {
            return Err(crate::common::fs_error::FsError::already_exists(name).into());
        }

        let new_ino = self.metadata.next_inode()?;
        let now = SystemTime::now();
        let inode = Arc::new(Inode {
            id: new_ino,
            parent_id: parent,
            name: name.to_string(),
            kind: FileKind::Directory,
            owner_uid,
            owner_gid,
            mode,
            acl,
            file_uuid: uuid::Uuid::new_v4().to_string(),
            size: 0,
            content_version: 0,
            mount_id: crate::common::inode::NATIVE_MOUNT,
            atime: now,
            mtime: now,
            ctime: now,
            crtime: now,
            nlink: 2,
            xattrs: Default::default(),
            symlink_target: None,
        });

        self.metadata.create_linked_inode(inode.clone(), parent, name)?;

        Ok(self.metadata.get_inode(new_ino)?.unwrap_or(inode))
    }

    pub fn truncate(
        &self,
        ino: u64,
        size: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if let Some(inode) = self.metadata.get_inode(ino)? {
            let uuid = &inode.file_uuid;
            // The copy FUSE writes, not every mirror: truncating a mirror
            // that had not received the write yet left it the newest
            // file, and the sync copied it over the write (PA-31). The
            // mirror sync brings the others along.
            let path = match self.storage.get_write_path(uuid) {
                Some(path) => path,
                None => self
                    .storage
                    .allocate_write_paths(uuid)
                    .first()
                    .cloned()
                    .ok_or("Failed to allocate object storage paths")?,
            };
            self.storage.mark_pending(&path);
            let file = std::fs::OpenOptions::new().write(true).create(true).truncate(false).open(&path)?;
            file.set_len(size)?;
        }
        Ok(())
    }

}

impl Native {
    fn import_into(
        &self,
        parent: u64,
        name: &str,
        source_path: &Path,
        consume: bool,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
    ) -> BackendResult<Arc<Inode>> {
        let parent_inode = self
            .metadata
            .get_inode(parent)?
            .ok_or_else(|| format!("Parent inode {} not found", parent))?;
        if parent_inode.kind != FileKind::Directory {
            return Err("Parent is not a directory".into());
        }
        if self.metadata.lookup(parent, name)?.is_some() {
            return Err(crate::common::fs_error::FsError::already_exists(name).into());
        }

        let new_ino = self.metadata.next_inode()?;
        let uuid = uuid::Uuid::new_v4().to_string();
        let paths = self.storage.allocate_write_paths(&uuid);
        if paths.is_empty() {
            return Err("Failed to allocate object storage paths".into());
        }

        // The bytes this import adds: a copy writes the whole file, a move
        // none (when the source is on the pool's disk), and every mirror
        // after the first is a copy. Held to the free-space floor like an
        // upload is, before anything is written: a batch copy, a WebDAV COPY,
        // a conversion's or an upscale's output and a download's take-in
        // all come through here (security-review-2026-10-12.md SE-59).
        // Reserved until the write below is done, so that imports at the
        // same moment are measured against what is left.
        let incoming = fs::metadata(source_path)?.len();
        let mut _reserved = Vec::new();
        for (index, path) in paths.iter().enumerate() {
            let Some(dir) = path.parent() else { continue };
            let adds = index > 0 || !consume || !on_same_disk(source_path, dir);
            if adds {
                _reserved.push(
                    crate::common::disk_floor::admit_server_write(dir.to_path_buf(), incoming)
                        .map_err(|full| -> Box<dyn std::error::Error + Send + Sync> { Box::new(full) })?,
                );
            }
        }

        let write_result: Result<(), Box<dyn std::error::Error + Send + Sync>> = (|| {
            for path in &paths {
                if let Some(dir) = path.parent() {
                    fs::create_dir_all(dir)?;
                }
            }
            // On disk before the inode is committed (PA-77).
            if consume {
                super::durable::durable_move(source_path, &paths[0])?;
            } else {
                super::durable::durable_copy(source_path, &paths[0])?;
            }
            for mirror_path in paths.iter().skip(1) {
                super::durable::durable_copy(&paths[0], mirror_path)?;
            }
            Ok(())
        })();
        if let Err(err) = write_result {
            self.storage.delete_physical_file(&uuid);
            return Err(err);
        }

        let now = SystemTime::now();
        // From the blob: a moved source is gone.
        let size = fs::metadata(&paths[0])?.len();
        let inode = Arc::new(Inode {
            id: new_ino,
            parent_id: parent,
            name: name.to_string(),
            kind: FileKind::File,
            owner_uid,
            owner_gid,
            mode,
            acl,
            file_uuid: uuid,
            size,
            content_version: 0,
            mount_id: crate::common::inode::NATIVE_MOUNT,
            atime: now,
            mtime: now,
            ctime: now,
            crtime: now,
            nlink: 1,
            xattrs: Default::default(),
            symlink_target: None,
        });

        // Inode and name together: a same-named import that won the race
        // leaves no unreachable inode, and its blob goes too (PA-78).
        if let Err(error) = self.metadata.create_linked_inode(inode.clone(), parent, name) {
            self.storage.delete_physical_file(&inode.file_uuid);
            return Err(error);
        }
        Ok(self.metadata.get_inode(new_ino)?.unwrap_or(inode))
    }
}

/// What a content write does to the file's date.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mtime {
    /// Now, as any write.
    Now,
    /// As it was: a rewrite that changes how the content is read, not what
    /// it is (an EXIF rotation), and that would otherwise move a photo with
    /// no capture time to today in the timeline. The content version still
    /// moves, so everything made from the old bytes is made again.
    Keep,
}

impl Native {
    /// Replace the blob of `ino` in place (the uuid stays) through `write`,
    /// which stages and renames every mirror, then record the new size. Marked
    /// first, so that the row follows the content whatever fails in between
    /// ([`TreeStore::begin_content_change`]).
    fn replace_blob(
        &self,
        ino: u64,
        size: u64,
        mtime: Mtime,
        write: &dyn Fn(&[std::path::PathBuf]) -> std::io::Result<super::durable::Replaced>,
    ) -> BackendResult<Arc<Inode>> {
        let inode_arc = self
            .metadata
            .get_inode(ino)?
            .ok_or_else(|| format!("Inode {} not found", ino))?;
        let uuid = &inode_arc.file_uuid;

        let mut paths = self.storage.get_existing_paths(uuid);
        if paths.is_empty() {
            paths = self.storage.allocate_write_paths(uuid);
        }
        if paths.is_empty() {
            return Err("Failed to allocate object storage paths".into());
        }

        // Staged beside each mirror, synced, then renamed into place: a
        // failure leaves the old contents whole (PA-30). The uuid stays, so
        // links, shares and everything derived from it keep pointing here.
        let written_at = SystemTime::now();
        let change = self.metadata.begin_content_change(ino)?;
        let replaced = match write(&paths) {
            Ok(replaced) => replaced,
            Err(error) => {
                change.abandon();
                return Err(error.into());
            }
        };
        // Every mirror has this content now; a FUSE write recorded after it
        // started still counts (PA-100).
        self.storage.clear_pending(uuid, Some(written_at));
        if !replaced.everywhere {
            // The mirror sync brings the others along.
            self.storage.mark_pending(&paths[0]);
        }

        // The content columns alone: the inode was read before the (slow)
        // write, and a chmod or ACL change in between stays (PA-86).
        let update = match mtime {
            Mtime::Now => crate::common::metadata::InodeUpdate::content_written(Some(size), SystemTime::now()),
            Mtime::Keep => crate::common::metadata::InodeUpdate::content_rewritten(Some(size), SystemTime::now()),
        };
        change.record(&update, replaced.synced)?;
        let mut expected = (*inode_arc).clone();
        update.apply_to(&mut expected);
        Ok(self.metadata.get_inode(ino)?.unwrap_or_else(|| Arc::new(expected)))
    }
}

/// A FUSE / SMB write handle on one copy of a mirrored blob. The first
/// write records the copy as ahead of its mirrors — before the bytes land,
/// so a sync that runs meanwhile copies from here — and closing a handle
/// that wrote records it again, so the sync the close sets off copies from
/// it even if a sync in between had cleared the first record (PA-31).
struct MirroredWrite {
    file: StdFile,
    storage: Storage,
    path: std::path::PathBuf,
    wrote: bool,
}

impl MirroredWrite {
    fn about_to_write(&mut self) {
        if !self.wrote {
            self.storage.mark_pending(&self.path);
            self.wrote = true;
        }
    }
}

impl std::io::Read for MirroredWrite {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.file.read(buf)
    }
}

impl std::io::Write for MirroredWrite {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.about_to_write();
        self.file.write(buf)
    }
    fn flush(&mut self) -> std::io::Result<()> {
        self.file.flush()
    }
}

impl std::io::Seek for MirroredWrite {
    fn seek(&mut self, pos: std::io::SeekFrom) -> std::io::Result<u64> {
        self.file.seek(pos)
    }
}

impl BackendFile for MirroredWrite {
    fn sync_all(&mut self) -> std::io::Result<()> {
        self.file.sync_all()
    }
    fn fallocate(&mut self, mode: i32, offset: i64, length: i64) -> std::io::Result<()> {
        self.about_to_write();
        self.file.fallocate(mode, offset, length)
    }
}

impl Drop for MirroredWrite {
    fn drop(&mut self) {
        if self.wrote {
            self.storage.mark_pending(&self.path);
        }
    }
}

/// Whether `file` and the directory `dir` (or the nearest one of its
/// ancestors that exists) are on one disk, so that a rename moves the file
/// into it without writing a byte.
fn on_same_disk(file: &Path, dir: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let Some(existing) = dir.ancestors().find(|ancestor| ancestor.exists()) else {
        return false;
    };
    match (fs::metadata(file), fs::metadata(existing)) {
        (Ok(file), Ok(dir)) => file.dev() == dir.dev(),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::metadata::ROOT_INODE;

    /// A backend over one mirrored pair of pools in a temp directory.
    fn mirrored_backend() -> (Native, std::path::PathBuf) {
        mirrored_backend_over(Arc::new(crate::stores::db::Database::open_temp().unwrap()))
    }

    fn mirrored_backend_over(db: Arc<crate::stores::db::Database>) -> (Native, std::path::PathBuf) {
        let root = std::env::temp_dir().join(format!("rag-objstore-{}", uuid::Uuid::new_v4()));
        let pools = ["a", "b"]
            .iter()
            .map(|name| {
                let path = root.join(name);
                fs::create_dir_all(&path).unwrap();
                crate::common::config::StoragePool {
                    path: path.to_string_lossy().into_owned(),
                    group: "g".to_string(),
                }
            })
            .collect();
        let metadata = Arc::new(TreeStore::new(db).unwrap());
        (Native::new(metadata, Storage::new_with_pools(pools)), root)
    }

    /// SE-59: a copy into the pools (a batch copy, a WebDAV COPY, a job's
    /// output) is held to the free-space floor before a byte is written: it
    /// makes no inode and no blob, on either mirror. A move of a file already
    /// on the pool's disk writes nothing and is not held to it.
    #[test]
    fn a_copy_keeps_the_free_space_floor_and_a_move_does_not() {
        let (backend, root) = mirrored_backend();
        let source = root.join("upload");
        fs::write(&source, b"bytes").unwrap();
        let blobs = |name: &str| fs::read_dir(root.join(name)).unwrap().count();
        {
            let _floor = crate::common::disk_floor::FloorUnderForTest::set(&root, 1 << 60);
            let refused = backend.import_file(ROOT_INODE, "a.txt", &source, 1000, 1000, 0o644, Acl::default())
                .unwrap_err();
            assert!(crate::common::disk_floor::is_storage_full(&*refused), "{refused}");
            assert!(backend.tree().lookup(ROOT_INODE, "a.txt").unwrap().is_none());
            assert_eq!((blobs("a"), blobs("b")), (0, 0), "nothing was written");
            assert!(source.exists());
        }
        // One pool: the move is a rename on the pool's disk.
        let single = root.join("single");
        fs::create_dir_all(&single).unwrap();
        let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
        let metadata = Arc::new(TreeStore::new(db).unwrap());
        let pools = vec![crate::common::config::StoragePool { path: single.to_string_lossy().into_owned(), group: "g".to_string() }];
        let backend = Native::new(metadata, Storage::new_with_pools(pools));
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&root, 1 << 60);
        let moved = backend.import_temp_file(ROOT_INODE, "m.txt", &source, 1000, 1000, 0o644, Acl::default())
            .expect("a move is not a write");
        assert_eq!(fs::read(single.join(&moved.file_uuid)).unwrap(), b"bytes");
        assert!(!source.exists(), "moved");
        let _ = fs::remove_dir_all(&root);
    }

    /// PA-69 / PA-78: at startup, an inode no directory entry names (a file
    /// unlinked while open, then a crash) goes with its blob; the root and
    /// named files stay.
    #[test]
    fn nameless_inodes_are_removed_with_their_blobs() {
        let (backend, root) = mirrored_backend();
        let source = root.join("upload");
        fs::write(&source, b"bytes").unwrap();
        let import = |name: &str| {
            backend.import_file(ROOT_INODE, name, &source, 1000, 1000, 0o644, Acl::default())
                .unwrap()
        };
        let kept = import("kept.txt");
        let lost = import("lost.txt");
        backend.tree().unlink_child(ROOT_INODE, "lost.txt").unwrap();
        let lost_blob = root.join("a").join(&lost.file_uuid);
        assert!(lost_blob.exists());

        assert_eq!(backend.tree().list_nameless_inodes().unwrap(), vec![lost.id]);
        assert_eq!(backend.remove_nameless_inodes().unwrap(), 1);
        assert!(!lost_blob.exists());
        assert!(backend.tree().get_inode(lost.id).unwrap().is_none());
        assert!(backend.tree().get_inode(kept.id).unwrap().is_some());
        assert!(backend.tree().get_inode(ROOT_INODE).unwrap().is_some());
        let _ = fs::remove_dir_all(&root);
    }

    /// PA-30 / PA-45 (every save path - WebDAV PUT, the editor, WOPI - goes
    /// through here): the new bytes land on both mirrors, the uuid (the
    /// file's identity in links, shares and the indexes) stays, the size
    /// follows, and no staging file is left in either pool.
    #[test]
    fn replacing_contents_rewrites_every_mirror_and_keeps_the_uuid() {
        let (backend, root) = mirrored_backend();
        let source = root.join("upload");
        fs::write(&source, b"first version").unwrap();
        let imported = backend.import_file(ROOT_INODE,
            "doc.txt",
            &source,
            1000,
            1000,
            0o644,
            Acl::default())
        .unwrap();
        let uuid = imported.file_uuid.clone();

        let replaced = backend.replace_file_contents(imported.id, b"v2", Mtime::Now).unwrap();
        assert_eq!(replaced.file_uuid, uuid);
        assert_eq!(replaced.size, 2);
        for pool in ["a", "b"] {
            assert_eq!(fs::read(root.join(pool).join(&uuid)).unwrap(), b"v2", "{pool}");
            let names = fs::read_dir(root.join(pool))
                .unwrap()
                .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                .collect::<Vec<_>>();
            assert_eq!(names, vec![uuid.clone()], "{pool}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    /// metadata-architecture-fixes-2026-12-28.md M1: wherever a save fails, the
    /// row and the content are of the same version, at once or from the next
    /// start on.
    #[test]
    fn a_save_that_fails_part_way_leaves_no_new_content_under_the_old_version() {
        let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
        let (backend, root) = mirrored_backend_over(db.clone());
        let source = root.join("upload");
        fs::write(&source, b"first").unwrap();
        let file = backend.import_file(ROOT_INODE, "doc.txt", &source, 1000, 1000, 0o644, Acl::default()).unwrap();
        let blob = |pool: &str| root.join(pool).join(&file.file_uuid);
        let row = || {
            let inode = backend.tree().get_inode(file.id).unwrap().unwrap();
            (inode.content_version, inode.size)
        };
        let sql = |text: &str| db.writer().execute_batch(text).unwrap();
        let (version, _) = row();

        // No mark, no save.
        sql("CREATE TRIGGER no_mark BEFORE INSERT ON system_kv BEGIN SELECT RAISE(ABORT, 'full'); END");
        assert!(backend.replace_file_contents(file.id, b"unmarked", Mtime::Now).is_err());
        sql("DROP TRIGGER no_mark");
        assert_eq!((fs::read(blob("a")).unwrap(), row()), (b"first".to_vec(), (version, 5)));

        // A mirror that does not take it: saved, and that copy is the one to sync from.
        fs::remove_file(blob("b")).unwrap();
        fs::create_dir(blob("b")).unwrap();
        backend.replace_file_contents(file.id, b"second!", Mtime::Now).unwrap();
        assert_eq!((fs::read(blob("a")).unwrap(), row()), (b"second!".to_vec(), (version + 1, 7)));
        assert_eq!(backend.storage().pending_path(&file.file_uuid), Some(blob("a")));
        fs::remove_dir(blob("b")).unwrap();
        assert_eq!(backend.settle_unfinished_changes().unwrap(), 0, "it ended");

        // The row cannot be written: an error, and the next start puts it
        // right though the size is the same.
        sql("CREATE TRIGGER no_row BEFORE UPDATE ON inodes BEGIN SELECT RAISE(ABORT, 'full'); END");
        assert!(backend.replace_file_contents(file.id, b"third!!", Mtime::Now).is_err());
        assert!(backend.settle_unfinished_changes().is_err(), "still full");
        sql("DROP TRIGGER no_row");
        assert_eq!((fs::read(blob("a")).unwrap(), row()), (b"third!!".to_vec(), (version + 1, 7)));
        assert_eq!(backend.settle_unfinished_changes().unwrap(), 1);
        assert_eq!(row(), (version + 2, 7));
        assert_eq!(backend.settle_unfinished_changes().unwrap(), 0);
        let _ = fs::remove_dir_all(&root);
    }

    /// O_TRUNC on a blob with contents still empties it; only an empty blob
    /// is opened without the truncation (ext4's close-time write-out).
    #[test]
    fn opening_with_o_trunc_empties_a_blob_that_has_contents() {
        let (backend, root) = mirrored_backend();
        let source = root.join("upload");
        fs::write(&source, b"some bytes").unwrap();
        let imported = backend.import_file(ROOT_INODE,
            "doc.txt",
            &source,
            1000,
            1000,
            0o644,
            Acl::default())
        .unwrap();
        let blob = root.join("a").join(&imported.file_uuid);
        assert_eq!(fs::read(&blob).unwrap(), b"some bytes");

        let file = backend.open(imported.id, libc::O_WRONLY | libc::O_TRUNC).unwrap();
        drop(file);
        assert_eq!(fs::metadata(&blob).unwrap().len(), 0, "truncated");

        // And again, now that it is empty: still empty, still opens.
        let file = backend.open(imported.id, libc::O_WRONLY | libc::O_TRUNC).unwrap();
        drop(file);
        assert_eq!(fs::metadata(&blob).unwrap().len(), 0);
        let _ = fs::remove_dir_all(&root);
    }
}
