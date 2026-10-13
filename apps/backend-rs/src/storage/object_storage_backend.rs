use crate::storage::backend::{BackendFile, BackendResult, StdFile, StorageBackend};
use crate::common::inode::{Acl, FileKind, Inode, StorageMode};
use crate::common::metadata::MetadataStore;
use crate::stores::metadata_store_sqlite::SqliteMetadataStore;
use crate::storage::Storage;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::SystemTime;

pub struct ObjectStorageBackend {
    metadata: Arc<SqliteMetadataStore>,
    storage: Storage,
}

impl ObjectStorageBackend {
    pub fn new(metadata: Arc<SqliteMetadataStore>, storage: Storage) -> Self {
        Self { metadata, storage }
    }
}

// Delegate MetadataStore methods to self.metadata
impl MetadataStore for ObjectStorageBackend {
    fn get_inode(
        &self,
        ino: u64,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.get_inode(ino)
    }
    fn get_inode_by_uuid(
        &self,
        uuid: &str,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.get_inode_by_uuid(uuid)
    }
    fn save_inode(
        &self,
        inode: Arc<Inode>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.save_inode(inode)
    }
    fn update_inode(
        &self,
        ino: u64,
        update: &crate::common::metadata::InodeUpdate,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.update_inode(ino, update)
    }
    fn remove_inode(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.remove_inode(ino)
    }
    fn next_inode(&self) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.next_inode()
    }
    fn save_metadata(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.save_metadata()
    }
    fn set_next_inode(&self, next: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.set_next_inode(next)
    }
    fn list_blob_ids(
        &self,
        start_after: Option<String>,
        limit: usize,
    ) -> Result<Vec<String>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.list_blob_ids(start_after, limit)
    }
    fn record_rag_index_state(
        &self,
        blob_id: &str,
        status: &str,
        size: u64,
        mtime_ns: i64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata
            .record_rag_index_state(blob_id, status, size, mtime_ns)
    }

    fn clear_rag_index_state(
        &self,
        blob_id: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.clear_rag_index_state(blob_id)
    }

    fn get_rag_index_state(
        &self,
        blob_id: &str,
    ) -> Result<Option<crate::common::metadata::RagIndexState>, Box<dyn std::error::Error + Send + Sync>>
    {
        self.metadata.get_rag_index_state(blob_id)
    }

    fn list_descendant_files(
        &self,
        dir_ino: u64,
        limit: usize,
    ) -> Result<
        Option<Vec<crate::common::metadata::DescendantFile>>,
        Box<dyn std::error::Error + Send + Sync>,
    > {
        self.metadata.list_descendant_files(dir_ino, limit)
    }

    fn list_file_inos_after(
        &self,
        after_ino: u64,
        limit: usize,
    ) -> Result<Vec<u64>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.list_file_inos_after(after_ino, limit)
    }

    fn list_rag_stale_inos(
        &self,
        modified_before_ns: i64,
        limit: usize,
    ) -> Result<Vec<(u64, bool)>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.list_rag_stale_inos(modified_before_ns, limit)
    }

    fn get_system_param(
        &self,
        key: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.get_system_param(key)
    }
    fn set_system_param(
        &self,
        key: String,
        value: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.set_system_param(key, value)
    }
    fn log_audit(
        &self,
        entry: crate::common::audit::AuditEntry,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.log_audit(entry)
    }
    fn get_audit_logs(
        &self,
        limit: usize,
        since_id: Option<i64>,
        uid: Option<u32>,
    ) -> Result<Vec<crate::common::audit::AuditEntry>, Box<dyn std::error::Error + Send + Sync>>
    {
        self.metadata.get_audit_logs(limit, since_id, uid)
    }
    fn list_inodes(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.list_inodes(limit, offset)
    }
    fn get_recursive_size(
        &self,
        ino: u64,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.get_recursive_size(ino)
    }

    fn get_recursive_sizes(
        &self,
        inos: &[u64],
    ) -> Result<std::collections::HashMap<u64, u64>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.get_recursive_sizes(inos)
    }
    fn get_recursive_sizes_visible_to(
        &self,
        inos: &[u64],
        uid: u32,
        physical_storage_bypass: bool,
    ) -> Result<std::collections::HashMap<u64, u64>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata
            .get_recursive_sizes_visible_to(inos, uid, physical_storage_bypass)
    }
    fn get_inodes(
        &self,
        inos: &[u64],
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.get_inodes(inos)
    }
    fn get_children_metadata(
        &self,
        parent_ino: u64,
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.get_children_metadata(parent_ino)
    }
    fn lookup(
        &self,
        parent: u64,
        name: &str,
    ) -> Result<Option<u64>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.lookup(parent, name)
    }
    fn readdir(
        &self,
        parent: u64,
    ) -> Result<Vec<crate::common::metadata::DirEntry>, Box<dyn std::error::Error + Send + Sync>>
    {
        self.metadata.readdir(parent)
    }
    fn create_linked_inode(
        &self,
        inode: Arc<Inode>,
        parent: u64,
        name: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.create_linked_inode(inode, parent, name)
    }
    fn list_nameless_inodes(&self) -> Result<Vec<u64>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.list_nameless_inodes()
    }
    /// Each with its blob (`remove_inode_data` takes both).
    fn remove_nameless_inodes(&self) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let inos = self.metadata.list_nameless_inodes()?;
        for ino in &inos {
            <Self as StorageBackend>::remove_inode_data(self, *ino)?;
        }
        Ok(inos.len())
    }
    fn link_child(
        &self,
        parent: u64,
        name: &str,
        child: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.link_child(parent, name, child)
    }
    fn link_existing_child(
        &self,
        parent: u64,
        name: &str,
        child: u64,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.link_existing_child(parent, name, child)
    }
    fn unlink_child(
        &self,
        parent: u64,
        name: &str,
    ) -> Result<Option<u64>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.unlink_child(parent, name)
    }
    fn rename_entry(
        &self,
        old_parent: u64,
        old_name: &str,
        new_parent: u64,
        new_name: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata
            .rename_entry(old_parent, old_name, new_parent, new_name)
    }
    fn unlink_child_if(
        &self,
        parent: u64,
        name: &str,
        expected: u64,
    ) -> Result<crate::common::metadata::UnlinkOutcome, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.unlink_child_if(parent, name, expected)
    }
    fn remove_empty_directory(
        &self,
        parent: u64,
        name: &str,
        expected: u64,
    ) -> Result<crate::common::metadata::RemoveDirOutcome, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.remove_empty_directory(parent, name, expected)
    }
    fn rename_entry_if(
        &self,
        old_parent: u64,
        old_name: &str,
        expected: u64,
        new_parent: u64,
        new_name: &str,
        replaces: Option<u64>,
    ) -> Result<crate::common::metadata::RenameOutcome, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata
            .rename_entry_if(old_parent, old_name, expected, new_parent, new_name, replaces)
    }
    fn get_path(&self, ino: u64) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.get_path(ino)
    }
    fn get_path_below(
        &self,
        ino: u64,
        dir_ino: u64,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.get_path_below(ino, dir_ino)
    }
    fn is_visible_via_descendants(
        &self,
        ino: u64,
        uid: u32,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.is_visible_via_descendants(ino, uid)
    }
    fn is_visible_via_descendants_named(
        &self,
        ino: u64,
        uid: u32,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.is_visible_via_descendants_named(ino, uid)
    }
    fn refresh_visibility(
        &self,
        from: u64,
    ) -> Result<Vec<(u64, u64)>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.refresh_visibility(from)
    }
    fn refresh_visibility_above(
        &self,
        ino: u64,
    ) -> Result<Vec<(u64, u64)>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.refresh_visibility_above(ino)
    }
    fn rebuild_visibility(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.rebuild_visibility()
    }
    fn get_rich_metadata(
        &self,
        ino: u64,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.get_rich_metadata(ino)
    }
    fn get_content_writer(
        &self,
        ino: u64,
    ) -> Result<Option<u32>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.get_content_writer(ino)
    }
    fn note_content_writer(
        &self,
        ino: u64,
        uid: u32,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.note_content_writer(ino, uid)
    }
    fn set_rich_metadata(
        &self,
        ino: u64,
        json: Option<String>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.set_rich_metadata(ino, json)
    }
    fn create_share(
        &self,
        share: crate::common::metadata::Share,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.create_share(share)
    }
    fn get_share(
        &self,
        token: &str,
    ) -> Result<Option<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>>
    {
        self.metadata.get_share(token)
    }
    fn delete_share(&self, token: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.delete_share(token)
    }
    fn list_shares_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.list_shares_for_inode(inode_id)
    }
    fn list_all_shares(
        &self,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.list_all_shares()
    }
    fn upsert_page(
        &self,
        page: crate::common::metadata::PublishedPage,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.upsert_page(page)
    }
    fn get_page(
        &self,
        slug: &str,
    ) -> Result<
        Option<crate::common::metadata::PublishedPage>,
        Box<dyn std::error::Error + Send + Sync>,
    > {
        self.metadata.get_page(slug)
    }
    fn delete_page(&self, slug: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.delete_page(slug)
    }
    fn list_pages(
        &self,
    ) -> Result<Vec<crate::common::metadata::PublishedPage>, Box<dyn std::error::Error + Send + Sync>>
    {
        self.metadata.list_pages()
    }
    fn delete_pages_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.metadata.delete_pages_for_inode(inode_id)
    }
    fn get_local_path(&self, ino: u64) -> Option<std::path::PathBuf> {
        self.metadata.get_local_path(ino)
    }

    fn remove_inode_data(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        <Self as StorageBackend>::remove_inode_data(self, ino)
    }
}

impl StorageBackend for ObjectStorageBackend {
    fn as_metadata(&self) -> &dyn MetadataStore {
        self
    }

    fn open(&self, ino: u64, flags: i32) -> Result<Box<dyn BackendFile>, i32> {
        let inode_arc = self
            .metadata
            .get_inode(ino)
            .map_err(|_| libc::EIO)?
            .ok_or(libc::ENOENT)?;

        // If it's an inline file, handle it.
        if inode_arc.inline_pattern.is_some() {
            let acc_mode = flags & libc::O_ACCMODE;
            if acc_mode == libc::O_WRONLY || acc_mode == libc::O_RDWR {
                // Opened for write -> must materialize to have a physical file
                self.materialize(ino).map_err(|_| libc::EIO)?;
            } else {
                // Opened for read-only -> VirtualFS will handle read/write from pattern.
                // We return a NullFile handle so FUSE gets a valid fh.
                return Ok(Box::new(crate::storage::backend::NullFile));
            }
        }

        // Re-get inode in case it was materialized
        let inode_arc = self
            .metadata
            .get_inode(ino)
            .map_err(|_| libc::EIO)?
            .ok_or(libc::ENOENT)?;
        let uuid = inode_arc.file_uuid.as_ref().ok_or(libc::ENOENT)?;

        let writing = (flags & libc::O_ACCMODE) != libc::O_RDONLY;
        let path = if !writing {
            self.storage.get_read_path(uuid).ok_or(libc::ENOENT)?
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
        // Not when the blob is already empty, as one is right after
        // `materialize` (every file created through FUSE, opened with the
        // O_TRUNC of a `cp` or an `open(..., "w")`). On ext4 a truncation to
        // zero marks the file to be written out at its next close
        // (`auto_da_alloc`), and on a busy disk that close took 0.1–0.5 s,
        // holding a FUSE request thread — the close of a read-only handle
        // too, when the kernel's RELEASE of the writing one came later
        // (fuse-dispatch-thread-2026-10-06.md).
        if (flags & libc::O_TRUNC) != 0 && !fs::metadata(&path).is_ok_and(|meta| meta.len() == 0) {
            options.truncate(true);
        }
        if (flags & libc::O_CREAT) != 0 {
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

    fn statfs(&self) -> (u64, u64, u64, u32) {
        let (t, f, a, b) = self.storage.get_total_stats();
        (t, f, a, b as u32)
    }

    fn remove_inode_data(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if let Some(inode) = self.metadata.get_inode(ino)? {
            if inode.kind == FileKind::File {
                if let Some(uuid) = &inode.file_uuid {
                    // A blob belongs to exactly one inode (hard links share
                    // the inode, not the blob; see `idx_inodes_blob`), so the
                    // last name going away deletes the bytes.
                    self.storage.delete_physical_file(uuid);
                }
            }
        }
        self.metadata.remove_inode(ino)
    }

    fn import_file(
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
        self.import_into(parent, name, source_path, false, owner_uid, owner_gid, mode, acl, rich_metadata)
    }

    /// The temp file is renamed into the first pool when it is on the same
    /// filesystem, instead of copied (PA-201).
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
        self.import_into(parent, name, source_path, true, owner_uid, owner_gid, mode, acl, rich_metadata)
    }

    fn replace_file_contents(&self, ino: u64, content: &[u8]) -> BackendResult<Arc<Inode>> {
        self.replace_blob(ino, content.len() as u64, &|paths| super::durable::replace_all(paths, content))
    }

    /// Copied from the file into each mirror's staging sibling, never read
    /// into memory whole (PA-46).
    fn replace_file_contents_from_file(&self, ino: u64, source: &Path) -> BackendResult<Arc<Inode>> {
        let size = std::fs::metadata(source)?.len();
        self.replace_blob(ino, size, &|paths| super::durable::replace_all_from_file(paths, source))
    }

    fn create_directory(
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
            return Err(format!("'{}' already exists", name).into());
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
            file_uuid: Some(uuid::Uuid::new_v4().to_string()),
            size: 0,
            atime: now,
            mtime: now,
            ctime: now,
            crtime: now,
            nlink: 2,
            rdev: 0,
            xattrs: Default::default(),
            flags: 0,
            inline_pattern: None,
            symlink_target: None,
            storage_mode: Some(StorageMode::Object),
        });

        self.metadata.create_linked_inode(inode.clone(), parent, name)?;

        Ok(self.metadata.get_inode(new_ino)?.unwrap_or(inode))
    }

    fn truncate(
        &self,
        ino: u64,
        size: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if let Some(inode) = self.metadata.get_inode(ino)? {
            if let Some(uuid) = &inode.file_uuid {
                // The copy FUSE writes, not every mirror: truncating a mirror
                // that had not received the write yet left it the newest
                // file, and the sync copied it over the write (PA-31). The
                // mirror sync brings the others along.
                let path = self
                    .storage
                    .get_write_path(uuid)
                    .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::NotFound))?;
                self.storage.mark_pending(&path);
                let file = std::fs::OpenOptions::new().write(true).open(&path)?;
                file.set_len(size)?;
            }
        }
        Ok(())
    }

    fn materialize(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if let Some(inode_arc) = self.metadata.get_inode(ino)? {
            if let Some(pattern) = inode_arc.inline_pattern {
                let uuid = inode_arc
                    .file_uuid
                    .as_ref()
                    .cloned()
                    .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

                let paths = self.storage.allocate_write_paths(&uuid);
                let chunk_size = 65536;
                let buf = vec![pattern; chunk_size];

                for p in paths {
                    let mut f = std::fs::File::create(&p)?;
                    let mut remaining = inode_arc.size;
                    use std::io::Write;
                    while remaining > 0 {
                        let to_write = std::cmp::min(remaining, chunk_size as u64);
                        f.write_all(&buf[..to_write as usize])?;
                        remaining -= to_write;
                    }
                }

                // Where the bytes are now, and nothing else (PA-86).
                let update = crate::common::metadata::InodeUpdate {
                    content: Some(crate::common::metadata::InodeContent {
                        file_uuid: Some(uuid),
                        inline_pattern: None,
                    }),
                    ..Default::default()
                };
                self.metadata.update_inode(ino, &update)?;
            }
        }
        Ok(())
    }
}

impl ObjectStorageBackend {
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
        rich_metadata: Option<String>,
    ) -> BackendResult<Arc<Inode>> {
        let parent_inode = self
            .metadata
            .get_inode(parent)?
            .ok_or_else(|| format!("Parent inode {} not found", parent))?;
        if parent_inode.kind != FileKind::Directory {
            return Err("Parent is not a directory".into());
        }
        if self.metadata.lookup(parent, name)?.is_some() {
            return Err(format!("'{}' already exists", name).into());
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
            file_uuid: Some(uuid),
            size,
            atime: now,
            mtime: now,
            ctime: now,
            crtime: now,
            nlink: 1,
            rdev: 0,
            xattrs: Default::default(),
            flags: 0,
            inline_pattern: None,
            symlink_target: None,
            storage_mode: Some(StorageMode::Object),
        });

        // Inode and name together: a same-named import that won the race
        // leaves no unreachable inode, and its blob goes too (PA-78).
        if let Err(error) = self.metadata.create_linked_inode(inode.clone(), parent, name) {
            if let Some(uuid) = &inode.file_uuid {
                self.storage.delete_physical_file(uuid);
            }
            return Err(error);
        }
        if rich_metadata.is_some() {
            self.metadata.set_rich_metadata(new_ino, rich_metadata)?;
        }

        Ok(self.metadata.get_inode(new_ino)?.unwrap_or(inode))
    }
}

impl ObjectStorageBackend {
    /// Replace the blob of `ino` in place (the uuid stays) through `write`,
    /// which stages and renames every mirror, then record the new size.
    fn replace_blob(
        &self,
        ino: u64,
        size: u64,
        write: &dyn Fn(&[std::path::PathBuf]) -> std::io::Result<()>,
    ) -> BackendResult<Arc<Inode>> {
        let inode_arc = self
            .metadata
            .get_inode(ino)?
            .ok_or_else(|| format!("Inode {} not found", ino))?;
        let uuid = inode_arc
            .file_uuid
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

        let mut paths = self.storage.get_existing_paths(&uuid);
        if paths.is_empty() {
            paths = self.storage.allocate_write_paths(&uuid);
        }
        if paths.is_empty() {
            return Err("Failed to allocate object storage paths".into());
        }

        // Staged beside each mirror, synced, then renamed into place: a
        // failure leaves the old contents whole (PA-30). The uuid stays, so
        // links, shares and everything derived from it keep pointing here.
        let written_at = SystemTime::now();
        write(&paths)?;
        // Every mirror has this content now; a FUSE write recorded after it
        // started still counts (PA-100).
        self.storage.clear_pending(&uuid, Some(written_at));

        // The content columns alone: the inode was read before the (slow)
        // write, and a chmod or ACL change in between stays (PA-86).
        let mut update = crate::common::metadata::InodeUpdate::content_written(Some(size), SystemTime::now());
        update.content = Some(crate::common::metadata::InodeContent {
            file_uuid: Some(uuid),
            inline_pattern: None,
        });
        self.metadata.update_inode(ino, &update)?;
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
    fn as_raw_fd(&self) -> Option<i32> {
        self.file.as_raw_fd()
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
    fn mirrored_backend() -> (ObjectStorageBackend, std::path::PathBuf) {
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
        let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
        let metadata = Arc::new(crate::stores::metadata_store_sqlite::SqliteMetadataStore::new(db).unwrap());
        (ObjectStorageBackend::new(metadata, Storage::new_with_pools(pools)), root)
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
            let refused = StorageBackend::import_file(&backend, ROOT_INODE, "a.txt", &source, 1000, 1000, 0o644, Acl::default(), None)
                .unwrap_err();
            assert!(crate::common::disk_floor::is_storage_full(&*refused), "{refused}");
            assert!(MetadataStore::lookup(&backend, ROOT_INODE, "a.txt").unwrap().is_none());
            assert_eq!((blobs("a"), blobs("b")), (0, 0), "nothing was written");
            assert!(source.exists());
        }
        // One pool: the move is a rename on the pool's disk.
        let single = root.join("single");
        fs::create_dir_all(&single).unwrap();
        let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
        let metadata = Arc::new(crate::stores::metadata_store_sqlite::SqliteMetadataStore::new(db).unwrap());
        let pools = vec![crate::common::config::StoragePool { path: single.to_string_lossy().into_owned(), group: "g".to_string() }];
        let backend = ObjectStorageBackend::new(metadata, Storage::new_with_pools(pools));
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&root, 1 << 60);
        let moved = StorageBackend::import_temp_file(&backend, ROOT_INODE, "m.txt", &source, 1000, 1000, 0o644, Acl::default(), None)
            .expect("a move is not a write");
        assert_eq!(fs::read(single.join(moved.file_uuid.as_deref().unwrap())).unwrap(), b"bytes");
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
            StorageBackend::import_file(&backend, ROOT_INODE, name, &source, 1000, 1000, 0o644, Acl::default(), None)
                .unwrap()
        };
        let kept = import("kept.txt");
        let lost = import("lost.txt");
        MetadataStore::unlink_child(&backend, ROOT_INODE, "lost.txt").unwrap();
        let lost_blob = root.join("a").join(lost.file_uuid.as_deref().unwrap());
        assert!(lost_blob.exists());

        assert_eq!(MetadataStore::list_nameless_inodes(&backend).unwrap(), vec![lost.id]);
        assert_eq!(MetadataStore::remove_nameless_inodes(&backend).unwrap(), 1);
        assert!(!lost_blob.exists());
        assert!(MetadataStore::get_inode(&backend, lost.id).unwrap().is_none());
        assert!(MetadataStore::get_inode(&backend, kept.id).unwrap().is_some());
        assert!(MetadataStore::get_inode(&backend, ROOT_INODE).unwrap().is_some());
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
        let imported = StorageBackend::import_file(
            &backend,
            ROOT_INODE,
            "doc.txt",
            &source,
            1000,
            1000,
            0o644,
            Acl::default(),
            None,
        )
        .unwrap();
        let uuid = imported.file_uuid.clone().unwrap();

        let replaced = StorageBackend::replace_file_contents(&backend, imported.id, b"v2").unwrap();
        assert_eq!(replaced.file_uuid.as_deref(), Some(uuid.as_str()));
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

    /// O_TRUNC on a blob with contents still empties it; only an empty blob
    /// is opened without the truncation (ext4's close-time write-out).
    #[test]
    fn opening_with_o_trunc_empties_a_blob_that_has_contents() {
        let (backend, root) = mirrored_backend();
        let source = root.join("upload");
        fs::write(&source, b"some bytes").unwrap();
        let imported = StorageBackend::import_file(
            &backend,
            ROOT_INODE,
            "doc.txt",
            &source,
            1000,
            1000,
            0o644,
            Acl::default(),
            None,
        )
        .unwrap();
        let blob = root.join("a").join(imported.file_uuid.as_deref().unwrap());
        assert_eq!(fs::read(&blob).unwrap(), b"some bytes");

        let file = StorageBackend::open(&backend, imported.id, libc::O_WRONLY | libc::O_TRUNC).unwrap();
        drop(file);
        assert_eq!(fs::metadata(&blob).unwrap().len(), 0, "truncated");

        // And again, now that it is empty: still empty, still opens.
        let file = StorageBackend::open(&backend, imported.id, libc::O_WRONLY | libc::O_TRUNC).unwrap();
        drop(file);
        assert_eq!(fs::metadata(&blob).unwrap().len(), 0);
        let _ = fs::remove_dir_all(&root);
    }
}
