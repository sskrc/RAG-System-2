use crate::storage::backend::StorageBackend;
use crate::storage::local_fs_backend::LocalFSBackend;
use crate::common::inode::{Acl, FileKind, Inode, Permission};
use crate::common::metadata::{DirEntry, MetadataStore, ROOT_INODE};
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

/// The uuid of the entry with `local` as its ino in the fs backend number
/// `idx` (SE-22): `fs<idx>-<ino as 12 hex digits>`.
fn fs_uuid(idx: usize, local: u64) -> String {
    format!("fs{idx}-{local:012x}")
}

/// `(idx, local ino)` of an uuid in exactly the form [`fs_uuid`] writes
/// (one spelling per entry: the collaborative sessions are keyed by the
/// string).
fn parse_fs_uuid(uuid: &str) -> Option<(usize, u64)> {
    let (idx, hex) = uuid.strip_prefix("fs")?.split_once('-')?;
    if idx.is_empty() || idx.len() > 6 || !idx.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let (idx, local) = (idx.parse::<usize>().ok()?, u64::from_str_radix(hex, 16).ok()?);
    (fs_uuid(idx, local) == uuid).then_some((idx, local))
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

        // Set storage mode based on backend
        let mode = self.backends[backend_idx].get_storage_mode();
        inode.storage_mode = Some(mode);

        // An fs backend's uuid is its entry's ino in the backend, the same
        // for every backend: qualified with the backend's number, it names
        // one entry of one backend (SE-22).
        if mode == crate::common::inode::StorageMode::FileSystem {
            if let Some(local) = inode
                .file_uuid
                .as_deref()
                .and_then(LocalFSBackend::url_uuid_to_ino)
            {
                inode.file_uuid = Some(fs_uuid(backend_idx, local));
            }
        }

        inode
    }

    /// True for the synthetic directories that only exist to hold mount points
    /// (never for the root when a backend is mounted at `/`).
    fn is_pure_virtual(&self, ino: u64) -> bool {
        self.backends.len() > 1
            && self.virtual_dirs.contains_key(&ino)
            && !(ino == ROOT_INODE && self.root_backend_idx.is_some())
    }

    /// Run a visibility refresh in the backend that holds `ino` and put the
    /// `(ino, parent_ino)` pairs it returns back into the global numbers.
    fn refresh_in_backend_of(
        &self,
        ino: u64,
        refresh: impl Fn(
            &Arc<dyn StorageBackend>,
            u64,
        ) -> Result<Vec<(u64, u64)>, Box<dyn std::error::Error + Send + Sync>>,
    ) -> Result<Vec<(u64, u64)>, Box<dyn std::error::Error + Send + Sync>> {
        if self.is_pure_virtual(ino) {
            return Ok(Vec::new());
        }
        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Ok(Vec::new()),
        };
        Ok(refresh(&self.backends[idx], self.to_local_ino(ino))?
            .into_iter()
            .map(|(ino, parent)| {
                (
                    self.to_global_ino(idx, ino),
                    if parent == 0 {
                        0
                    } else {
                        self.to_global_ino(idx, parent)
                    },
                )
            })
            .collect())
    }

    /// Entries contributed by the virtual routing layer under `parent`
    /// (mount points and nested virtual directories).
    fn virtual_entries(&self, parent: u64) -> Vec<DirEntry> {
        if self.backends.len() <= 1 {
            return Vec::new();
        }
        self.virtual_dirs
            .get(&parent)
            .map(|node| {
                node.children
                    .iter()
                    .map(|(name, ino)| DirEntry {
                        name: name.clone(),
                        ino: *ino,
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Absolute path of a virtual directory or mount point, if `ino` is one.
    fn virtual_path(&self, ino: u64) -> Option<String> {
        if self.backends.len() <= 1 {
            return None;
        }
        if ino == ROOT_INODE {
            return Some("/".to_string());
        }
        // Mount points and virtual directories are both children of some
        // virtual node; walk up through the virtual nodes.
        let mut parts = Vec::new();
        let mut current = ino;
        loop {
            let parent = self.virtual_dirs.iter().find_map(|(parent_ino, node)| {
                node.children
                    .iter()
                    .find(|(_, child)| **child == current)
                    .map(|(name, _)| (*parent_ino, name.clone()))
            })?;
            parts.push(parent.1);
            if parent.0 == ROOT_INODE {
                break;
            }
            current = parent.0;
        }
        parts.reverse();
        Some(format!("/{}", parts.join("/")))
    }

    /// The path in the combined tree of `local`, a path inside backend
    /// `idx`: prefixed with the mount point unless it is mounted at "/".
    fn global_path(&self, idx: usize, local: String) -> String {
        let mount = self
            .mount_inodes
            .get(idx)
            .and_then(|mount_ino| self.virtual_path(*mount_ino));
        match mount {
            Some(prefix) if prefix != "/" => {
                if local == "/" {
                    prefix
                } else {
                    format!("{prefix}{local}")
                }
            }
            _ => local,
        }
    }

    fn backend_for(&self, ino: u64) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => Ok(i),
            _ => Err(format!("inode {} is not backed by a storage backend", ino).into()),
        }
    }
}

impl MetadataStore for RoutingMetadataStore {
    fn lookup(
        &self,
        parent: u64,
        name: &str,
    ) -> Result<Option<u64>, Box<dyn std::error::Error + Send + Sync>> {
        if let Some(entry) = self
            .virtual_entries(parent)
            .into_iter()
            .find(|entry| entry.name == name)
        {
            return Ok(Some(entry.ino));
        }
        if self.is_pure_virtual(parent) {
            return Ok(None);
        }
        let idx = match self.get_backend_index(parent) {
            Some(i) if i < self.backends.len() => i,
            _ => return Ok(None),
        };
        Ok(self.backends[idx]
            .lookup(self.to_local_ino(parent), name)?
            .map(|local| self.to_global_ino(idx, local)))
    }

    fn readdir(
        &self,
        parent: u64,
    ) -> Result<Vec<DirEntry>, Box<dyn std::error::Error + Send + Sync>> {
        let mut entries = self.virtual_entries(parent);
        if !self.is_pure_virtual(parent) {
            if let Some(idx) = self.get_backend_index(parent).filter(|i| *i < self.backends.len()) {
                for entry in self.backends[idx].readdir(self.to_local_ino(parent))? {
                    entries.push(DirEntry {
                        name: entry.name,
                        ino: self.to_global_ino(idx, entry.ino),
                    });
                }
            }
        }
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        entries.dedup_by(|a, b| a.name == b.name);
        Ok(entries)
    }

    fn get_children_metadata(
        &self,
        parent_ino: u64,
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        let mut out: Vec<Arc<Inode>> = Vec::new();
        for entry in self.virtual_entries(parent_ino) {
            if let Some(inode) = self.get_inode(entry.ino)? {
                let mut inode = (*inode).clone();
                inode.parent_id = parent_ino;
                inode.name = entry.name;
                out.push(Arc::new(inode));
            }
        }
        if !self.is_pure_virtual(parent_ino) {
            if let Some(idx) = self
                .get_backend_index(parent_ino)
                .filter(|i| *i < self.backends.len())
            {
                for inode in self.backends[idx].get_children_metadata(self.to_local_ino(parent_ino))? {
                    let mut translated = self.translate_inode(idx, (*inode).clone());
                    translated.parent_id = parent_ino;
                    out.push(Arc::new(translated));
                }
            }
        }
        Ok(out)
    }

    fn create_linked_inode(
        &self,
        inode: Arc<Inode>,
        parent: u64,
        name: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if self.is_pure_virtual(parent) {
            return Err("Cannot create entries in a virtual routing directory".into());
        }
        let idx = self.backend_for(parent)?;
        if self.get_backend_index(inode.id) != Some(idx) {
            return Err("Cannot link an inode into a different backend".into());
        }
        let mut local_inode = (*inode).clone();
        local_inode.id = self.to_local_ino(inode.id);
        local_inode.parent_id = self.to_local_ino(inode.parent_id);
        self.backends[idx].create_linked_inode(Arc::new(local_inode), self.to_local_ino(parent), name)
    }

    fn link_child(
        &self,
        parent: u64,
        name: &str,
        child: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if self.is_pure_virtual(parent) {
            return Err("Cannot create entries in a virtual routing directory".into());
        }
        let idx = self.backend_for(parent)?;
        if self.get_backend_index(child) != Some(idx) {
            return Err("Cannot link an inode into a different backend".into());
        }
        self.backends[idx].link_child(self.to_local_ino(parent), name, self.to_local_ino(child))
    }

    fn link_existing_child(
        &self,
        parent: u64,
        name: &str,
        child: u64,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        if self.is_pure_virtual(parent) {
            return Err("Cannot create entries in a virtual routing directory".into());
        }
        let idx = self.backend_for(parent)?;
        if self.get_backend_index(child) != Some(idx) {
            return Err("Cannot link an inode into a different backend".into());
        }
        self.backends[idx].link_existing_child(self.to_local_ino(parent), name, self.to_local_ino(child))
    }

    fn unlink_child(
        &self,
        parent: u64,
        name: &str,
    ) -> Result<Option<u64>, Box<dyn std::error::Error + Send + Sync>> {
        if self.is_pure_virtual(parent) {
            return Err("Cannot remove entries from a virtual routing directory".into());
        }
        let idx = self.backend_for(parent)?;
        Ok(self.backends[idx]
            .unlink_child(self.to_local_ino(parent), name)?
            .map(|local| self.to_global_ino(idx, local)))
    }

    fn unlink_child_if(
        &self,
        parent: u64,
        name: &str,
        expected: u64,
    ) -> Result<crate::common::metadata::UnlinkOutcome, Box<dyn std::error::Error + Send + Sync>> {
        if self.is_pure_virtual(parent) {
            return Err("Cannot remove entries from a virtual routing directory".into());
        }
        let idx = self.backend_for(parent)?;
        if self.get_backend_index(expected) != Some(idx) {
            return Ok(crate::common::metadata::UnlinkOutcome::NameChanged);
        }
        self.backends[idx].unlink_child_if(
            self.to_local_ino(parent),
            name,
            self.to_local_ino(expected),
        )
    }

    fn remove_empty_directory(
        &self,
        parent: u64,
        name: &str,
        expected: u64,
    ) -> Result<crate::common::metadata::RemoveDirOutcome, Box<dyn std::error::Error + Send + Sync>> {
        if self.is_pure_virtual(parent) {
            return Err("Cannot remove entries from a virtual routing directory".into());
        }
        let idx = self.backend_for(parent)?;
        if self.get_backend_index(expected) != Some(idx) {
            return Ok(crate::common::metadata::RemoveDirOutcome::NameChanged);
        }
        self.backends[idx].remove_empty_directory(
            self.to_local_ino(parent),
            name,
            self.to_local_ino(expected),
        )
    }

    fn removes_directory_with_its_name(&self, ino: u64) -> bool {
        match self.get_backend_index(ino) {
            Some(idx) if idx < self.backends.len() => {
                self.backends[idx].removes_directory_with_its_name(self.to_local_ino(ino))
            }
            _ => false,
        }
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
        use crate::common::metadata::{RenameOutcome, ReplacedName};
        if self.is_pure_virtual(old_parent) || self.is_pure_virtual(new_parent) {
            return Err("Cannot rename entries of a virtual routing directory".into());
        }
        let idx = self.backend_for(old_parent)?;
        if self.backend_for(new_parent)? != idx {
            return Err("Moving between storage backends is not supported".into());
        }
        // An inode of another backend cannot be what either name points at.
        if self.get_backend_index(expected) != Some(idx) {
            return Ok(RenameOutcome::NameChanged);
        }
        if replaces.is_some_and(|target| self.get_backend_index(target) != Some(idx)) {
            return Ok(RenameOutcome::TargetTaken);
        }
        let outcome = self.backends[idx].rename_entry_if(
            self.to_local_ino(old_parent),
            old_name,
            self.to_local_ino(expected),
            self.to_local_ino(new_parent),
            new_name,
            replaces.map(|target| self.to_local_ino(target)),
        )?;
        Ok(match outcome {
            RenameOutcome::Renamed { replaced } => RenameOutcome::Renamed {
                replaced: replaced.map(|r| ReplacedName {
                    ino: self.to_global_ino(idx, r.ino),
                    last_name: r.last_name,
                }),
            },
            other => other,
        })
    }

    fn can_rename_between(&self, old_parent: u64, new_parent: u64) -> bool {
        !self.is_pure_virtual(old_parent)
            && !self.is_pure_virtual(new_parent)
            && matches!(
                (self.backend_for(old_parent), self.backend_for(new_parent)),
                (Ok(old), Ok(new)) if old == new
            )
    }

    fn rename_entry(
        &self,
        old_parent: u64,
        old_name: &str,
        new_parent: u64,
        new_name: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if self.is_pure_virtual(old_parent) || self.is_pure_virtual(new_parent) {
            return Err("Cannot rename entries of a virtual routing directory".into());
        }
        let idx = self.backend_for(old_parent)?;
        if self.backend_for(new_parent)? != idx {
            return Err("Moving between storage backends is not supported".into());
        }
        self.backends[idx].rename_entry(
            self.to_local_ino(old_parent),
            old_name,
            self.to_local_ino(new_parent),
            new_name,
        )
    }

    fn get_path(&self, ino: u64) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        if let Some(path) = self.virtual_path(ino) {
            return Ok(Some(path));
        }
        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Ok(None),
        };
        let Some(local) = self.backends[idx].get_path(self.to_local_ino(ino))? else {
            return Ok(None);
        };
        Ok(Some(self.global_path(idx, local)))
    }

    fn get_path_below(
        &self,
        ino: u64,
        dir_ino: u64,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        // Both in one backend: it knows every name of the inode, and the
        // path it gives is below the folder, so no mount prefix is in it.
        if !self.is_pure_virtual(ino) && !self.is_pure_virtual(dir_ino) {
            if let (Some(idx), Some(dir_idx)) = (self.get_backend_index(ino), self.get_backend_index(dir_ino)) {
                if idx == dir_idx && idx < self.backends.len() {
                    return self.backends[idx].get_path_below(self.to_local_ino(ino), self.to_local_ino(dir_ino));
                }
            }
        }
        match (self.get_path(ino)?, self.get_path(dir_ino)?) {
            (Some(path), Some(dir_path)) => Ok(crate::common::metadata::strip_dir_prefix(&path, &dir_path)),
            _ => Ok(None),
        }
    }

    fn is_visible_via_descendants(
        &self,
        ino: u64,
        uid: u32,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        if self.is_pure_virtual(ino) {
            // Virtual directories are world-readable containers.
            return Ok(true);
        }
        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Ok(false),
        };
        self.backends[idx].is_visible_via_descendants(self.to_local_ino(ino), uid)
    }

    fn is_visible_via_descendants_named(
        &self,
        ino: u64,
        uid: u32,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        if self.is_pure_virtual(ino) {
            return Ok(true);
        }
        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Ok(false),
        };
        self.backends[idx].is_visible_via_descendants_named(self.to_local_ino(ino), uid)
    }

    fn refresh_visibility(
        &self,
        from: u64,
    ) -> Result<Vec<(u64, u64)>, Box<dyn std::error::Error + Send + Sync>> {
        self.refresh_in_backend_of(from, |backend, local| backend.refresh_visibility(local))
    }

    fn refresh_visibility_above(
        &self,
        ino: u64,
    ) -> Result<Vec<(u64, u64)>, Box<dyn std::error::Error + Send + Sync>> {
        self.refresh_in_backend_of(ino, |backend, local| backend.refresh_visibility_above(local))
    }

    fn rebuild_visibility(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        for backend in &self.backends {
            backend.rebuild_visibility()?;
        }
        Ok(())
    }

    fn remove_nameless_inodes(&self) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let mut removed = 0;
        for backend in &self.backends {
            removed += backend.remove_nameless_inodes()?;
        }
        Ok(removed)
    }

    fn get_content_writer(
        &self,
        ino: u64,
    ) -> Result<Option<u32>, Box<dyn std::error::Error + Send + Sync>> {
        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Ok(None),
        };
        self.backends[idx].get_content_writer(self.to_local_ino(ino))
    }

    fn note_content_writer(
        &self,
        ino: u64,
        uid: u32,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if self.is_pure_virtual(ino) {
            return Ok(());
        }
        let idx = self.backend_for(ino)?;
        self.backends[idx].note_content_writer(self.to_local_ino(ino), uid)
    }

    fn get_rich_metadata(
        &self,
        ino: u64,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        let idx = match self.get_backend_index(ino) {
            Some(i) if i < self.backends.len() => i,
            _ => return Ok(None),
        };
        self.backends[idx].get_rich_metadata(self.to_local_ino(ino))
    }

    fn set_rich_metadata(
        &self,
        ino: u64,
        json: Option<String>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let idx = self.backend_for(ino)?;
        self.backends[idx].set_rich_metadata(self.to_local_ino(ino), json)
    }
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
                symlink_target: None,
                storage_mode: Some(crate::common::inode::StorageMode::Object),
            };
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
                symlink_target: None,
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
            let translated = self.translate_inode(idx, (*inode_arc).clone());
            Ok(Some(Arc::new(translated)))
        } else {
            Ok(None)
        }
    }

    fn get_inode_by_uuid(
        &self,
        _uuid: &str,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        // An fs backend's uuid carries the backend's number: it is asked of
        // that one backend, never of the others, whose entry of the same ino
        // may be another file with other owners and ACLs (SE-22).
        if let Some((idx, local)) = parse_fs_uuid(_uuid) {
            let Some(backend) = self.backends.get(idx) else {
                return Ok(None);
            };
            if backend.get_storage_mode() != crate::common::inode::StorageMode::FileSystem {
                return Ok(None);
            }
            return Ok(backend
                .get_inode_by_uuid(&LocalFSBackend::ino_to_url_uuid(local))?
                .map(|inode| Arc::new(self.translate_inode(idx, (*inode).clone()))));
        }
        // The rest are the other backends' own uuids (a Drive id, a v4). An
        // fs backend answers only to its qualified form.
        for (i, backend) in self.backends.iter().enumerate() {
            if backend.get_storage_mode() == crate::common::inode::StorageMode::FileSystem {
                continue;
            }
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
        self.backends[idx].save_inode(Arc::new(local_inode))
    }

    fn update_inode(
        &self,
        ino: u64,
        update: &crate::common::metadata::InodeUpdate,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        if self.is_pure_virtual(ino) {
            return Ok(false);
        }
        let idx = self.backend_for(ino)?;
        self.backends[idx].update_inode(self.to_local_ino(ino), update)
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
        let inode = StorageBackend::import_temp_file(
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

    fn replace_file_contents_from_file(
        &self,
        ino: u64,
        source: &Path,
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
        let inode = StorageBackend::replace_file_contents_from_file(
            self.backends[idx].as_ref(),
            self.to_local_ino(ino),
            source,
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

    fn save_metadata(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        for backend in &self.backends {
            let _ = backend.save_metadata();
        }
        Ok(())
    }

    fn set_next_inode(&self, _next: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn list_blob_ids(
        &self,
        start_after: Option<String>,
        limit: usize,
    ) -> Result<Vec<String>, Box<dyn std::error::Error + Send + Sync>> {
        self.backends[0].list_blob_ids(start_after, limit)
    }

    fn record_rag_index_state(
        &self,
        blob_id: &str,
        status: &str,
        size: u64,
        mtime_ns: i64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.backends[0].record_rag_index_state(blob_id, status, size, mtime_ns)
    }

    fn clear_rag_index_state(
        &self,
        blob_id: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.backends[0].clear_rag_index_state(blob_id)
    }

    fn get_rag_index_state(
        &self,
        blob_id: &str,
    ) -> Result<Option<crate::common::metadata::RagIndexState>, Box<dyn std::error::Error + Send + Sync>>
    {
        self.backends[0].get_rag_index_state(blob_id)
    }

    fn list_descendant_files(
        &self,
        dir_ino: u64,
        limit: usize,
    ) -> Result<
        Option<Vec<crate::common::metadata::DescendantFile>>,
        Box<dyn std::error::Error + Send + Sync>,
    > {
        if self.is_single_root() {
            return self.backends[0].list_descendant_files(dir_ino, limit);
        }
        // A directory that only holds mount points has no query of its own;
        // the callers walk the tree instead.
        if self.is_pure_virtual(dir_ino) {
            return Ok(None);
        }
        // In and out through the backend's own inos and paths: a global ino
        // was handed to backend 0 as if it were local, and found nothing
        // (PA-72).
        let idx = self.backend_for(dir_ino)?;
        let Some(files) = self.backends[idx].list_descendant_files(self.to_local_ino(dir_ino), limit)?
        else {
            return Ok(None);
        };
        Ok(Some(
            files
                .into_iter()
                .map(|file| crate::common::metadata::DescendantFile {
                    ino: self.to_global_ino(idx, file.ino),
                    path: self.global_path(idx, file.path),
                    ..file
                })
                .collect(),
        ))
    }

    /// Across the backends in global ino order (backend `i`'s inos are all
    /// below backend `i + 1`'s), translated: the local inos of backend 0
    /// came back as they were, and the thumbnail backfill and the RAG
    /// reconciler looked them up in nothing (PA-72).
    fn list_file_inos_after(
        &self,
        after_ino: u64,
        limit: usize,
    ) -> Result<Vec<u64>, Box<dyn std::error::Error + Send + Sync>> {
        if self.is_single_root() {
            return self.backends[0].list_file_inos_after(after_ino, limit);
        }
        // Inos below BACKEND_RANGE are the virtual tree and the mount
        // points, never files.
        let (start, start_after) = if after_ino < BACKEND_RANGE {
            (0, 0)
        } else {
            ((after_ino / BACKEND_RANGE - 1) as usize, after_ino % BACKEND_RANGE)
        };
        let mut out = Vec::new();
        for idx in start..self.backends.len() {
            let after = if idx == start { start_after } else { 0 };
            let page = self.backends[idx].list_file_inos_after(after, limit - out.len())?;
            out.extend(page.into_iter().map(|local| self.to_global_ino(idx, local)));
            if out.len() >= limit {
                break;
            }
        }
        Ok(out)
    }

    /// From every backend, translated (PA-72).
    fn list_rag_stale_inos(
        &self,
        modified_before_ns: i64,
        limit: usize,
    ) -> Result<Vec<(u64, bool)>, Box<dyn std::error::Error + Send + Sync>> {
        if self.is_single_root() {
            return self.backends[0].list_rag_stale_inos(modified_before_ns, limit);
        }
        let mut out = Vec::new();
        for (idx, backend) in self.backends.iter().enumerate() {
            let page = backend.list_rag_stale_inos(modified_before_ns, limit - out.len())?;
            out.extend(page.into_iter().map(|(local, had_state)| (self.to_global_ino(idx, local), had_state)));
            if out.len() >= limit {
                break;
            }
        }
        Ok(out)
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
        uid: Option<u32>,
    ) -> Result<Vec<crate::common::audit::AuditEntry>, Box<dyn std::error::Error + Send + Sync>>
    {
        self.backends[0].get_audit_logs(limit, since_id, uid)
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

    /// Grouped per backend so each answers its own directories in one query
    /// (remaining.md W-2); the inos are translated on the way in and back out.
    fn get_recursive_sizes(
        &self,
        inos: &[u64],
    ) -> Result<std::collections::HashMap<u64, u64>, Box<dyn std::error::Error + Send + Sync>> {
        let mut by_backend: std::collections::HashMap<usize, Vec<(u64, u64)>> =
            std::collections::HashMap::new();
        for ino in inos {
            if let Some(idx) = self.get_backend_index(*ino) {
                if idx < self.backends.len() {
                    by_backend
                        .entry(idx)
                        .or_default()
                        .push((*ino, self.to_local_ino(*ino)));
                }
            }
        }
        let mut out = std::collections::HashMap::with_capacity(inos.len());
        for (idx, pairs) in by_backend {
            let locals: Vec<u64> = pairs.iter().map(|(_, local)| *local).collect();
            let sizes = self.backends[idx].get_recursive_sizes(&locals)?;
            for (global, local) in pairs {
                if let Some(size) = sizes.get(&local) {
                    out.insert(global, *size);
                }
            }
        }
        Ok(out)
    }

    fn get_recursive_sizes_visible_to(
        &self,
        inos: &[u64],
        uid: u32,
        physical_storage_bypass: bool,
    ) -> Result<std::collections::HashMap<u64, u64>, Box<dyn std::error::Error + Send + Sync>> {
        let mut by_backend: std::collections::HashMap<usize, Vec<(u64, u64)>> =
            std::collections::HashMap::new();
        for ino in inos {
            if let Some(idx) = self.get_backend_index(*ino) {
                if idx < self.backends.len() {
                    by_backend
                        .entry(idx)
                        .or_default()
                        .push((*ino, self.to_local_ino(*ino)));
                }
            }
        }
        let mut out = std::collections::HashMap::with_capacity(inos.len());
        for (idx, pairs) in by_backend {
            let locals: Vec<u64> = pairs.iter().map(|(_, local)| *local).collect();
            let sizes = self.backends[idx].get_recursive_sizes_visible_to(
                &locals,
                uid,
                physical_storage_bypass,
            )?;
            for (global, local) in pairs {
                if let Some(size) = sizes.get(&local) {
                    out.insert(global, *size);
                }
            }
        }
        Ok(out)
    }

    fn get_storage_mode_ino(&self, ino: u64) -> crate::common::inode::StorageMode {
        if let Some(idx) = self.get_backend_index(ino) {
            if idx < self.backends.len() {
                return self.backends[idx].get_storage_mode();
            }
        }
        crate::common::inode::StorageMode::Object // Root/Default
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
            share.inode_id = None;
            return backend.create_share(share);
        }
        let inode_id = share
            .inode_id
            .ok_or("A file share needs a target inode")?;
        let idx = match self.get_backend_index(inode_id) {
            Some(i) if i < self.backends.len() => i,
            _ => return Err("Cannot share virtual root".into()),
        };
        share.inode_id = Some(self.to_local_ino(inode_id));
        self.backends[idx].create_share(share)
    }

    fn get_share(
        &self,
        token: &str,
    ) -> Result<Option<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>>
    {
        for (i, backend) in self.backends.iter().enumerate() {
            if let Some(mut share) = backend.get_share(token)? {
                share.inode_id = share.inode_id.map(|ino| self.to_global_ino(i, ino));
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
                s.inode_id = s.inode_id.map(|ino| self.to_global_ino(idx, ino));
                s
            })
            .collect())
    }

    fn count_shares_created_by(
        &self,
        uid: u32,
    ) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
        let mut total = 0;
        for backend in &self.backends {
            total += backend.count_shares_created_by(uid)?;
        }
        Ok(total)
    }

    fn list_all_shares(
        &self,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        let mut all = Vec::new();
        for (i, backend) in self.backends.iter().enumerate() {
            let shares = backend.list_all_shares()?;
            all.extend(shares.into_iter().map(|mut s| {
                s.inode_id = s.inode_id.map(|ino| self.to_global_ino(i, ino));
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

    fn open_local(&self, ino: u64) -> Option<std::fs::File> {
        let idx = self.get_backend_index(ino)?;
        if idx >= self.backends.len() {
            return None;
        }
        self.backends[idx].open_local(self.to_local_ino(ino))
    }
}

impl RoutingMetadataStore {
    pub fn open(&self, ino: u64, flags: i32) -> Result<Box<dyn crate::storage::backend::BackendFile>, i32> {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn backend() -> Arc<dyn StorageBackend> {
        let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
        let sqlite = Arc::new(crate::stores::metadata_store_sqlite::SqliteMetadataStore::new(db).unwrap());
        Arc::new(crate::storage::object_storage_backend::ObjectStorageBackend::new(
            sqlite,
            crate::storage::Storage::empty(),
        ))
    }

    /// A file named `name` in the mount point `mount` of `store`.
    fn create_file(store: &RoutingMetadataStore, mount: u64, name: &str) -> u64 {
        let ino = store.next_inode_for_parent(mount).unwrap();
        let now = SystemTime::now();
        let inode = Inode {
            id: ino,
            parent_id: mount,
            name: name.to_string(),
            kind: FileKind::File,
            owner_uid: 1000,
            owner_gid: 1000,
            mode: 0o644,
            acl: Default::default(),
            file_uuid: Some(uuid::Uuid::new_v4().to_string()),
            size: 1,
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
            storage_mode: Some(crate::common::inode::StorageMode::Object),
        };
        store.create_linked_inode(Arc::new(inode), mount, name).unwrap();
        ino
    }

    /// PA-72: with two backends, the list queries take and give global inos
    /// (and global paths): each one they return resolves through the store.
    #[test]
    fn listings_across_backends_speak_global_inos() {
        let store = RoutingMetadataStore::new(vec![("a".to_string(), backend()), ("b".to_string(), backend())]);
        let (a, b) = (MOUNT_START_INO, MOUNT_START_INO + 1);
        let in_a = create_file(&store, a, "one.txt");
        let in_b = create_file(&store, b, "two.txt");
        assert!(in_a >= BACKEND_RANGE && in_b >= 2 * BACKEND_RANGE, "{in_a} {in_b}");

        let all = store.list_file_inos_after(0, 10).unwrap();
        assert_eq!(all, vec![in_a, in_b]);
        assert_eq!(store.list_file_inos_after(in_a, 10).unwrap(), vec![in_b]);
        assert_eq!(store.list_file_inos_after(0, 1).unwrap(), vec![in_a], "the limit holds across backends");
        for ino in &all {
            assert!(store.get_inode(*ino).unwrap().is_some(), "{ino}");
        }

        let stale: Vec<u64> = store.list_rag_stale_inos(i64::MAX, 10).unwrap().into_iter().map(|(ino, _)| ino).collect();
        assert_eq!(stale.len(), 2);
        assert!(stale.contains(&in_a) && stale.contains(&in_b));

        let below_b = store.list_descendant_files(b, 10).unwrap().unwrap();
        assert_eq!(below_b.len(), 1);
        assert_eq!(below_b[0].ino, in_b);
        assert_eq!(below_b[0].path, "/b/two.txt");
        assert_eq!(store.get_path(in_b).unwrap().as_deref(), Some("/b/two.txt"));
        assert!(store.list_descendant_files(ROOT_INODE, 10).unwrap().is_none(), "the virtual root is walked");
    }

    /// SE-6: the path below a folder is asked of the backend that holds both
    /// (it knows every name of a hard-linked file), and is the same when the
    /// folder is a mount point or the root of a store with one backend.
    #[test]
    fn a_path_below_a_folder_comes_from_one_backend() {
        let store = RoutingMetadataStore::new(vec![("a".to_string(), backend()), ("b".to_string(), backend())]);
        let (a, b) = (MOUNT_START_INO, MOUNT_START_INO + 1);
        let in_a = create_file(&store, a, "one.txt");
        let in_b = create_file(&store, b, "two.txt");
        assert_eq!(store.get_path_below(in_a, a).unwrap().as_deref(), Some("one.txt"));
        assert_eq!(store.get_path_below(in_b, b).unwrap().as_deref(), Some("two.txt"));
        // Not below a mount point of the other backend.
        assert_eq!(store.get_path_below(in_a, b).unwrap(), None);
        // Below the virtual root: the global path.
        assert_eq!(store.get_path_below(in_b, ROOT_INODE).unwrap().as_deref(), Some("b/two.txt"));
        assert_eq!(store.get_path_below(in_a, in_a).unwrap(), None);
    }

    /// PA-66: across two backends there is no rename, and that is known
    /// before anything is replaced.
    #[test]
    fn a_rename_between_backends_is_known_to_be_impossible() {
        let store = RoutingMetadataStore::new(vec![("a".to_string(), backend()), ("b".to_string(), backend())]);
        let (a, b) = (MOUNT_START_INO, MOUNT_START_INO + 1);
        assert!(store.can_rename_between(a, a));
        assert!(!store.can_rename_between(a, b));
        assert!(!store.can_rename_between(ROOT_INODE, a), "the virtual root holds no entries");
    }

    /// SE-22: an fs backend's uuid names one entry of one backend. Two
    /// entries of two backends with one local ino (48 bits of a hash can
    /// meet) have two uuids, and each resolves to its own file; a uuid in the
    /// backend's own form, or a decimal ino, resolves to nothing.
    #[test]
    fn an_fs_uuid_names_one_backend() {
        use crate::storage::backend_access::BackendAccess;
        use crate::storage::local_fs_backend::LocalFSBackend;
        let base = std::env::temp_dir().join(format!("rag-routing-fs-{}", uuid::Uuid::new_v4()));
        let (r0, r1) = (base.join("r0"), base.join("r1"));
        std::fs::create_dir_all(&r0).unwrap();
        std::fs::create_dir_all(&r1).unwrap();
        std::fs::write(r0.join("g.txt"), b"p-text").unwrap();
        std::fs::write(r1.join("f.txt"), b"q-secret").unwrap();
        let p = Arc::new(LocalFSBackend::new(r0.clone(), BackendAccess::admin_only()));
        let q = Arc::new(LocalFSBackend::new(r1.clone(), BackendAccess::admin_only()));
        let store = RoutingMetadataStore::new(vec![
            ("p".to_string(), p.clone() as Arc<dyn StorageBackend>),
            ("q".to_string(), q.clone() as Arc<dyn StorageBackend>),
        ]);
        let mount_q = MOUNT_START_INO + 1;
        let in_q = store.lookup(mount_q, "f.txt").unwrap().unwrap();
        let uuid_q = store.get_inode(in_q).unwrap().unwrap().file_uuid.clone().unwrap();
        let local = in_q % BACKEND_RANGE;
        assert_eq!(store.get_inode_by_uuid(&uuid_q).unwrap().unwrap().name, "f.txt");

        // The other backend meets the same local ino.
        p.register_path_at(local, r0.join("g.txt"));
        let found = store.get_inode_by_uuid(&uuid_q).unwrap().unwrap();
        assert_eq!((found.name.as_str(), found.id), ("f.txt", in_q), "still q's file");
        assert_eq!(uuid_q, format!("fs1-{local:012x}"), "the backend's number is in it");
        let uuid_p = store.get_inode(BACKEND_RANGE + local).unwrap().unwrap().file_uuid.clone().unwrap();
        assert_eq!(uuid_p, format!("fs0-{local:012x}"));
        assert_ne!(uuid_p, uuid_q);
        assert_eq!(store.get_inode_by_uuid(&uuid_p).unwrap().unwrap().name, "g.txt");

        // No other spelling names an entry: not the backend's own form, not
        // a decimal ino, not another case or a padded number, not a backend
        // that is not there.
        for bad in [
            format!("00000000-0000-0000-0000-{local:012x}"),
            local.to_string(),
            format!("FS1-{local:012x}"),
            format!("fs01-{local:012x}"),
            format!("fs+1-{local:012x}"),
            format!("fs1-{local:012X}"),
            format!("fs1-{local:013x}"),
            format!("fs1-+{local:011x}"),
            format!("fs7-{local:012x}"),
            "fs1".to_string(),
            "fs-".to_string(),
        ] {
            assert!(store.get_inode_by_uuid(&bad).unwrap().is_none(), "{bad}");
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    /// SE-19: through the routing store (what FUSE's rename reaches), a file
    /// of an fs backend is replaced by a rename over it, and the directory
    /// that goes with its name is known to need no `remove_inode_data`.
    #[test]
    fn a_rename_over_a_file_of_an_fs_backend_replaces_it() {
        use crate::common::metadata::{RenameOutcome, ReplacedName};
        use crate::storage::backend_access::BackendAccess;
        use crate::storage::local_fs_backend::LocalFSBackend;
        let root = std::env::temp_dir().join(format!("rag-routing-fs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("doc"), b"old").unwrap();
        std::fs::write(root.join("doc.tmp"), b"saved").unwrap();
        let fs_backend = Arc::new(LocalFSBackend::new(root.clone(), BackendAccess::admin_only()));
        let store = RoutingMetadataStore::new(vec![
            ("a".to_string(), backend()),
            ("p".to_string(), fs_backend as Arc<dyn StorageBackend>),
        ]);
        let mount = MOUNT_START_INO + 1;
        let doc = store.lookup(mount, "doc").unwrap().unwrap();
        let temp = store.lookup(mount, "doc.tmp").unwrap().unwrap();
        let sub = store.lookup(mount, "sub").unwrap().unwrap();

        let outcome = store.rename_entry_if(mount, "doc.tmp", temp, mount, "doc", Some(doc)).unwrap();

        assert_eq!(outcome, RenameOutcome::Renamed { replaced: Some(ReplacedName { ino: doc, last_name: false }) });
        assert_eq!(std::fs::read(root.join("doc")).unwrap(), b"saved");
        assert!(!root.join("doc.tmp").exists());
        assert!(store.removes_directory_with_its_name(sub));
        assert!(!store.removes_directory_with_its_name(MOUNT_START_INO), "the other backend keeps the data to a call");
        let _ = std::fs::remove_dir_all(&root);
    }
}
