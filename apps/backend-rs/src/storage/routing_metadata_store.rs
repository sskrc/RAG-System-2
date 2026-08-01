use crate::backend::StorageBackend;
use crate::common::inode::{Acl, FileKind, Inode, Permission};
use crate::common::metadata::{MetadataStore, ROOT_INODE};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::Arc;
use std::time::SystemTime;

pub const BACKEND_RANGE: u64 = 1 << 48; // 281 trillion
pub const MOUNT_START_INO: u64 = 100;
pub const VIRTUAL_DIR_START_INO: u64 = 1_000_000;

#[derive(Clone, Debug)]
struct VirtualDirNode {
    id: u64,
    parent_id: u64,
    name: String,
    children: BTreeMap<String, u64>,
}

pub struct RoutingMetadataStore {
    backends: Vec<Arc<dyn StorageBackend>>,
    mount_inodes: Vec<u64>,
    mount_inode_to_backend: HashMap<u64, usize>,
    virtual_dirs: HashMap<u64, VirtualDirNode>,
    root_backend_idx: Option<usize>,
}

impl RoutingMetadataStore {
    pub fn new(backends: Vec<(String, Arc<dyn StorageBackend>)>) -> Self {
        let mut stores = Vec::new();
        let mut mount_inodes = Vec::new();
        let mut mount_inode_to_backend = HashMap::new();
        let mut virtual_dirs: HashMap<u64, VirtualDirNode> = HashMap::new();
        let mut root_backend_idx = None;
        let mut next_virtual_ino = VIRTUAL_DIR_START_INO;

        let ensure_virtual_dir = |parent_ino: u64,
                                  segment: &str,
                                  virtual_dirs: &mut HashMap<u64, VirtualDirNode>,
                                  next_virtual_ino: &mut u64|
         -> u64 {
            let existing = virtual_dirs
                .get(&parent_ino)
                .and_then(|p| p.children.get(segment).copied());
            if let Some(ino) = existing {
                return ino;
            }

            let new_ino = *next_virtual_ino;
            *next_virtual_ino += 1;

            virtual_dirs.insert(
                new_ino,
                VirtualDirNode {
                    id: new_ino,
                    parent_id: parent_ino,
                    name: segment.to_string(),
                    children: BTreeMap::new(),
                },
            );

            let parent = virtual_dirs
                .entry(parent_ino)
                .or_insert_with(|| VirtualDirNode {
                    id: parent_ino,
                    parent_id: 0,
                    name: ".".to_string(),
                    children: BTreeMap::new(),
                });
            parent.children.insert(segment.to_string(), new_ino);
            new_ino
        };

        virtual_dirs.insert(
            ROOT_INODE,
            VirtualDirNode {
                id: ROOT_INODE,
                parent_id: 0,
                name: ".".to_string(),
                children: BTreeMap::new(),
            },
        );

        for (name, store) in backends {
            let idx = stores.len();
            let backend_name = name;
            stores.push(store);

            let mount_ino = MOUNT_START_INO + idx as u64;
            mount_inodes.push(mount_ino);
            mount_inode_to_backend.insert(mount_ino, idx);

            let raw = backend_name.trim();
            let normalized = raw.trim_matches('/');
            if normalized.is_empty() {
                if root_backend_idx.is_none() {
                    root_backend_idx = Some(idx);
                }
                continue;
            }

            let segments: Vec<&str> = normalized
                .split('/')
                .filter(|s| !s.trim().is_empty())
                .collect();

            let mut parent = ROOT_INODE;
            for (seg_idx, segment) in segments.iter().enumerate() {
                let is_leaf = seg_idx + 1 == segments.len();
                if is_leaf {
                    let parent_node =
                        virtual_dirs
                            .entry(parent)
                            .or_insert_with(|| VirtualDirNode {
                                id: parent,
                                parent_id: 0,
                                name: ".".to_string(),
                                children: BTreeMap::new(),
                            });
                    parent_node
                        .children
                        .insert((*segment).to_string(), mount_ino);
                } else {
                    parent = ensure_virtual_dir(
                        parent,
                        segment,
                        &mut virtual_dirs,
                        &mut next_virtual_ino,
                    );
                }
            }
        }
        Self {
            backends: stores,
            mount_inodes,
            mount_inode_to_backend,
            virtual_dirs,
            root_backend_idx,
        }
    }

    fn is_single_root(&self) -> bool {
        self.backends.len() == 1
    }

    fn get_backend_index(&self, ino: u64) -> Option<usize> {
        if self.is_single_root() {
            return Some(0);
        }
        if ino == ROOT_INODE {
            return self.root_backend_idx;
        }
        if ino < BACKEND_RANGE {
            return self.mount_inode_to_backend.get(&ino).copied();
        }
        Some((ino / BACKEND_RANGE) as usize - 1)
    }

    fn to_local_ino(&self, ino: u64) -> u64 {
        if self.is_single_root() {
            return ino;
        }
        if ino == ROOT_INODE {
            return ROOT_INODE;
        }
        if self.mount_inode_to_backend.contains_key(&ino) {
            return ROOT_INODE;
        }
        ino % BACKEND_RANGE
    }

    fn to_global_ino(&self, backend_idx: usize, local_ino: u64) -> u64 {
        if self.is_single_root() {
            return local_ino;
        }
        if local_ino == ROOT_INODE {
            self.mount_inodes
                .get(backend_idx)
                .copied()
                .unwrap_or(MOUNT_START_INO + backend_idx as u64)
        } else {
            (backend_idx as u64 + 1) * BACKEND_RANGE + local_ino
        }
    }

    fn translate_inode(&self, backend_idx: usize, mut inode: Inode) -> Inode {
        inode.id = self.to_global_ino(backend_idx, inode.id);
        inode.parent_id = self.to_global_ino(backend_idx, inode.parent_id);

        // Translate children
        let mut new_children = BTreeMap::new();
        for (name, child_local_ino) in inode.children {
            new_children.insert(name, self.to_global_ino(backend_idx, child_local_ino));
        }
        inode.children = new_children;

        // Set storage mode based on backend
        inode.storage_mode = Some(self.backends[backend_idx].get_storage_mode());

        inode
    }
}

impl MetadataStore for RoutingMetadataStore {
    fn get_inode(
        &self,
        ino: u64,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        if self.backends.len() > 1 && ino == ROOT_INODE && self.root_backend_idx.is_none() {
            // Virtual Root (no backend mounted at /)
            let now = SystemTime::now();
            let mut root = Inode {
                id: ROOT_INODE,
                parent_id: 0,
                name: ".".to_string(),
                kind: FileKind::Directory,
                owner_uid: 0,
                owner_gid: 0,
                mode: 0o755,
                acl: crate::common::inode::Acl::default(),
                file_uuid: None,
                content_hash: None,
                size: 0,
                atime: now,
                mtime: now,
                ctime: now,
                crtime: now,
                nlink: 2,
                rdev: 0,
                xattrs: std::collections::HashMap::new(),
                flags: 0,
                inline_pattern: None,
                children: BTreeMap::new(),
                visible_users: std::collections::HashMap::new(),
                rich_metadata: None,
                storage_mode: Some(crate::common::inode::StorageMode::Object),
            };
            if let Some(root_node) = self.virtual_dirs.get(&ROOT_INODE) {
                root.children = root_node.children.clone();
            }
            // Add Guest Read permission to root
            root.acl
                .entries
                .insert("*".to_string(), vec![Permission::Read, Permission::Execute]);
            return Ok(Some(Arc::new(root)));
        }

        if self.backends.len() > 1 && self.virtual_dirs.contains_key(&ino) && ino != ROOT_INODE {
            let now = SystemTime::now();
            let node = self.virtual_dirs.get(&ino).unwrap();
            let mut dir = Inode {
                id: node.id,
                parent_id: node.parent_id,
                name: node.name.clone(),
                kind: FileKind::Directory,
                owner_uid: 0,
                owner_gid: 0,
                mode: 0o755,
                acl: crate::common::inode::Acl::default(),
                file_uuid: None,
                content_hash: None,
                size: 0,
                atime: now,
                mtime: now,
                ctime: now,
                crtime: now,
                nlink: 2,
                rdev: 0,
                xattrs: std::collections::HashMap::new(),
                flags: 0,
                inline_pattern: None,
                children: node.children.clone(),
                visible_users: std::collections::HashMap::new(),
                rich_metadata: None,
                storage_mode: Some(crate::common::inode::StorageMode::Object),
            };
            dir.acl
                .entries
                .insert("*".to_string(), vec![Permission::Read, Permission::Execute]);
            return Ok(Some(Arc::new(dir)));
        }

        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Ok(None),
        };

        let local_ino = self.to_local_ino(ino);
        if let Some(inode_arc) = self.backends[idx].get_inode(local_ino)? {
            let mut translated = self.translate_inode(idx, (*inode_arc).clone());
            if ino == ROOT_INODE {
                if let Some(root_node) = self.virtual_dirs.get(&ROOT_INODE) {
                    for (name, child) in &root_node.children {
                        translated.children.insert(name.clone(), *child);
                    }
                }
            }
            Ok(Some(Arc::new(translated)))
        } else {
            Ok(None)
        }
    }

    fn get_inode_by_uuid(
        &self,
        _uuid: &str,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        // This is tricky because UUIDs are backend-specific.
        // For now, we search all backends or skip for routing store.
        // Actually, the API uses this. We might need to encode backend index into UUID or search.
        for (i, backend) in self.backends.iter().enumerate() {
            if let Some(inode_arc) = backend.get_inode_by_uuid(_uuid)? {
                let translated = self.translate_inode(i, (*inode_arc).clone());
                return Ok(Some(Arc::new(translated)));
            }
        }
        Ok(None)
    }

    fn save_inode(
        &self,
        inode: Arc<Inode>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let idx = match self.get_backend_index(inode.id) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err("Cannot save to virtual root".into()),
        };

        // Translate back before saving?
        // Wait, if the backend is stateless (LocalFS), save_inode might be a no-op or error.
        // But for ObjectStorage, it needs to save.
        let mut local_inode = (*inode).clone();
        local_inode.id = self.to_local_ino(inode.id);
        local_inode.parent_id = self.to_local_ino(inode.parent_id);

        // Translate children back
        let mut new_children = BTreeMap::new();
        for (name, child_global_ino) in local_inode.children {
            // Keep only children that actually belong to the same backend.
            // Virtual routing nodes and mountpoints of other backends must not be
            // persisted into a physical backend metadata store.
            if self.get_backend_index(child_global_ino) == Some(idx) {
                new_children.insert(name, self.to_local_ino(child_global_ino));
            }
        }
        local_inode.children = new_children;

        self.backends[idx].save_inode(Arc::new(local_inode))
    }

    fn remove_inode(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err("Cannot remove from virtual root".into()),
        };
        self.backends[idx].remove_inode(self.to_local_ino(ino))
    }

    fn remove_inode_data(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        RoutingMetadataStore::remove_inode_data(self, ino)
    }

    fn next_inode_for_parent(
        &self,
        parent: u64,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        if self.is_single_root() {
            return self.backends[0].next_inode();
        }

        let idx = match self.get_backend_index(parent) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err("Cannot create file in virtual root".into()),
        };

        let local_next = self.backends[idx].next_inode()?;
        Ok(self.to_global_ino(idx, local_next))
    }

    fn next_inode(&self) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        if self.backends.len() == 1 {
            return self.backends[0].next_inode();
        }
        // This is only called when creating new files.
        // We need to know which backend is being used.
        // RoutingMetadataStore::next_inode is ambiguous.
        // In practice, VirtualFS should call next_inode on the specific backend?
        // But VirtualFS only has one 'metadata' store.
        Err("RoutingMetadataStore::next_inode is ambiguous. Use backend-specific calls.".into())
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
    ) -> Result<Arc<Inode>, Box<dyn std::error::Error + Send + Sync>> {
        if self.backends.len() > 1
            && self.virtual_dirs.contains_key(&parent)
            && !(parent == ROOT_INODE && self.root_backend_idx.is_some())
        {
            return Err("Cannot create file in virtual routing directory".into());
        }

        let idx = match self.get_backend_index(parent) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err("Cannot create file in virtual root".into()),
        };
        let local_parent = self.to_local_ino(parent);
        let inode = StorageBackend::import_file(
            self.backends[idx].as_ref(),
            local_parent,
            name,
            source_path,
            owner_uid,
            owner_gid,
            mode,
            acl,
            rich_metadata,
        )?;
        Ok(Arc::new(self.translate_inode(idx, (*inode).clone())))
    }

    fn replace_file_contents(
        &self,
        ino: u64,
        content: &[u8],
    ) -> Result<Arc<Inode>, Box<dyn std::error::Error + Send + Sync>> {
        if self.backends.len() > 1
            && self.virtual_dirs.contains_key(&ino)
            && !(ino == ROOT_INODE && self.root_backend_idx.is_some())
        {
            return Err("Cannot replace file contents for virtual routing directory".into());
        }

        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err("Cannot replace file contents for virtual root".into()),
        };
        let inode = StorageBackend::replace_file_contents(
            self.backends[idx].as_ref(),
            self.to_local_ino(ino),
            content,
        )?;
        Ok(Arc::new(self.translate_inode(idx, (*inode).clone())))
    }

    fn create_directory(
        &self,
        parent: u64,
        name: &str,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
    ) -> Result<Arc<Inode>, Box<dyn std::error::Error + Send + Sync>> {
        if self.backends.len() > 1
            && self.virtual_dirs.contains_key(&parent)
            && !(parent == ROOT_INODE && self.root_backend_idx.is_some())
        {
            return Err("Cannot create directory in virtual routing directory".into());
        }

        let idx = match self.get_backend_index(parent) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err("Cannot create directory in virtual root".into()),
        };
        let local_parent = self.to_local_ino(parent);
        let inode = StorageBackend::create_directory(
            self.backends[idx].as_ref(),
            local_parent,
            name,
            owner_uid,
            owner_gid,
            mode,
            acl,
        )?;
        Ok(Arc::new(self.translate_inode(idx, (*inode).clone())))
    }

    fn get_cas_uuid(
        &self,
        hash: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        // Similar to UUID, we check all backends (or specific ones)
        for backend in &self.backends {
            if let Some(uuid) = backend.get_cas_uuid(hash)? {
                return Ok(Some(uuid));
            }
        }
        Ok(None)
    }

    fn set_cas_uuid(
        &self,
        hash: String,
        uuid: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        // Write to first backend that supports CAS?
        // For now, write to first.
        self.backends[0].set_cas_uuid(hash, uuid)
    }

    fn remove_cas_uuid(&self, hash: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        for backend in &self.backends {
            let _ = backend.remove_cas_uuid(hash);
        }
        Ok(())
    }

    fn get_ref_count(&self, uuid: &str) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        for backend in &self.backends {
            if let Ok(count) = backend.get_ref_count(uuid) {
                if count > 0 {
                    return Ok(count);
                }
            }
        }
        Ok(0)
    }

    fn increment_ref_count(
        &self,
        uuid: &str,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        self.backends[0].increment_ref_count(uuid)
    }

    fn decrement_ref_count(
        &self,
        uuid: &str,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        self.backends[0].decrement_ref_count(uuid)
    }

    fn save_metadata(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        for backend in &self.backends {
            let _ = backend.save_metadata();
        }
        Ok(())
    }

    fn set_next_inode(&self, _next: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn get_cas_blocks(
        &self,
        _start_after: Option<String>,
        _limit: usize,
    ) -> Result<Vec<(String, String)>, Box<dyn std::error::Error + Send + Sync>> {
        self.backends[0].get_cas_blocks(_start_after, _limit)
    }

    fn get_system_param(
        &self,
        key: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        self.backends[0].get_system_param(key)
    }

    fn set_system_param(
        &self,
        key: String,
        value: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.backends[0].set_system_param(key, value)
    }

    fn log_audit(
        &self,
        entry: crate::common::audit::AuditEntry,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.backends[0].log_audit(entry)
    }

    fn get_audit_logs(
        &self,
        limit: usize,
        since_id: Option<i64>,
    ) -> Result<Vec<crate::common::audit::AuditEntry>, Box<dyn std::error::Error + Send + Sync>>
    {
        self.backends[0].get_audit_logs(limit, since_id)
    }

    fn list_inodes(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        // Combine from all backends? This might be huge.
        // For now, just from the first (usually ObjectStorage).
        let inodes = self.backends[0].list_inodes(limit, offset)?;
        Ok(inodes
            .into_iter()
            .map(|i| Arc::new(self.translate_inode(0, (*i).clone())))
            .collect())
    }

    fn get_recursive_size(
        &self,
        ino: u64,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Ok(0),
        };
        self.backends[idx].get_recursive_size(self.to_local_ino(ino))
    }

    fn get_storage_mode_ino(&self, ino: u64) -> crate::common::inode::StorageMode {
        if let Some(idx) = self.get_backend_index(ino) {
            if idx < self.backends.len() {
                return self.backends[idx].get_storage_mode();
            }
        }
        crate::common::inode::StorageMode::Object // Root/Default
    }

    fn clear_visibility_cache(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        for backend in &self.backends {
            let _ = backend.clear_visibility_cache();
        }
        Ok(())
    }

    fn create_share(
        &self,
        mut share: crate::common::metadata::Share,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if share.photo_album_id.is_some() {
            let backend = self
                .backends
                .first()
                .ok_or("No metadata backend is available")?;
            share.inode_id = crate::common::metadata::ROOT_INODE;
            return backend.create_share(share);
        }
        let idx = match self.get_backend_index(share.inode_id) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err("Cannot share virtual root".into()),
        };
        share.inode_id = self.to_local_ino(share.inode_id);
        self.backends[idx].create_share(share)
    }

    fn get_share(
        &self,
        token: &str,
    ) -> Result<Option<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>>
    {
        for (i, backend) in self.backends.iter().enumerate() {
            if let Some(mut share) = backend.get_share(token)? {
                share.inode_id = self.to_global_ino(i, share.inode_id);
                return Ok(Some(share));
            }
        }
        Ok(None)
    }

    fn delete_share(&self, token: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        for backend in &self.backends {
            let _ = backend.delete_share(token);
        }
        Ok(())
    }

    fn list_shares_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        let idx = match self.get_backend_index(inode_id) {
            Some(i) if i < self.backends.len() => i,
            _ => return Ok(Vec::new()),
        };
        let shares = self.backends[idx].list_shares_for_inode(self.to_local_ino(inode_id))?;
        Ok(shares
            .into_iter()
            .map(|mut s| {
                s.inode_id = self.to_global_ino(idx, s.inode_id);
                s
            })
            .collect())
    }

    fn list_all_shares(
        &self,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        let mut all = Vec::new();
        for (i, backend) in self.backends.iter().enumerate() {
            let shares = backend.list_all_shares()?;
            all.extend(shares.into_iter().map(|mut s| {
                s.inode_id = self.to_global_ino(i, s.inode_id);
                s
            }));
        }
        Ok(all)
    }

    fn upsert_page(
        &self,
        mut page: crate::common::metadata::PublishedPage,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let idx = match self.get_backend_index(page.inode_id) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err("Cannot publish virtual root".into()),
        };
        page.inode_id = self.to_local_ino(page.inode_id);
        self.backends[idx].upsert_page(page)
    }

    fn get_page(
        &self,
        slug: &str,
    ) -> Result<
        Option<crate::common::metadata::PublishedPage>,
        Box<dyn std::error::Error + Send + Sync>,
    > {
        for (i, backend) in self.backends.iter().enumerate() {
            if let Some(mut page) = backend.get_page(slug)? {
                page.inode_id = self.to_global_ino(i, page.inode_id);
                return Ok(Some(page));
            }
        }
        Ok(None)
    }

    fn delete_page(&self, slug: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        for backend in &self.backends {
            let _ = backend.delete_page(slug);
        }
        Ok(())
    }

    fn list_pages(
        &self,
    ) -> Result<Vec<crate::common::metadata::PublishedPage>, Box<dyn std::error::Error + Send + Sync>>
    {
        let mut all = Vec::new();
        for (i, backend) in self.backends.iter().enumerate() {
            let pages = backend.list_pages()?;
            all.extend(pages.into_iter().map(|mut p| {
                p.inode_id = self.to_global_ino(i, p.inode_id);
                p
            }));
        }
        Ok(all)
    }

    fn delete_pages_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let idx = match self.get_backend_index(inode_id) {
            Some(i) if i < self.backends.len() => i,
            _ => return Ok(()),
        };
        self.backends[idx].delete_pages_for_inode(self.to_local_ino(inode_id))
    }

    fn get_local_path(&self, ino: u64) -> Option<std::path::PathBuf> {
        let idx = self.get_backend_index(ino)?;
        if idx >= self.backends.len() {
            return None;
        }
        self.backends[idx].get_local_path(self.to_local_ino(ino))
    }
}

impl RoutingMetadataStore {
    pub fn open(&self, ino: u64, flags: i32) -> Result<Box<dyn crate::backend::BackendFile>, i32> {
        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err(libc::ENOENT),
        };
        self.backends[idx].open(self.to_local_ino(ino), flags)
    }

    pub fn statfs(&self) -> (u64, u64, u64, u32) {
        if !self.backends.is_empty() {
            self.backends[0].statfs()
        } else {
            (0, 0, 0, 4096)
        }
    }

    pub fn remove_inode_data(
        &self,
        ino: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err(Box::new(std::io::Error::from(std::io::ErrorKind::NotFound))),
        };
        StorageBackend::remove_inode_data(self.backends[idx].as_ref(), self.to_local_ino(ino))
    }

    pub fn truncate(
        &self,
        ino: u64,
        size: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err(Box::new(std::io::Error::from(std::io::ErrorKind::NotFound))),
        };
        self.backends[idx].truncate(self.to_local_ino(ino), size)
    }

    pub fn materialize(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err(Box::new(std::io::Error::from(std::io::ErrorKind::NotFound))),
        };
        self.backends[idx].materialize(self.to_local_ino(ino))
    }
}
