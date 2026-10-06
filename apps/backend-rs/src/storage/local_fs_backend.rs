use crate::storage::backend::{BackendResult, StorageBackend};
use crate::storage::backend_access::BackendAccess;
use crate::common::inode::{Acl, FileKind, Inode};
use crate::common::metadata::{MetadataStore, ROOT_INODE};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use parking_lot::Mutex;
use std::sync::Arc;
use std::time::SystemTime;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

const WEB_DAV_XATTR_PREFIX: &str = "user.webdav.prop.";

/// The mode bits a change may give a file here: the permissions and the
/// sticky bit, not set-user-ID or set-group-ID.
const SETTABLE_MODE_BITS: u32 = 0o1777;

/// Reject file/directory names that could escape the intended parent directory
/// when joined onto a filesystem path. A valid name is a single path component:
/// no separators, no `.`/`..`, no NUL, and not an absolute path (which
/// `Path::join` would treat as a full replacement of the base).
fn validate_component_name(name: &str) -> BackendResult<()> {
    // Shared rule with the API layer (common::names); kept here as the last
    // line of defence for callers that bypass the HTTP handlers.
    crate::common::names::validate_component_name(name).map_err(Into::into)
}

pub struct LocalFSBackend {
    root_path: PathBuf,
    /// Owner and ACL every entry carries: a directory on the host has no
    /// app users, so they come from the backend's settings, and unset it is
    /// admins only (security-review-2026-10-06.md SR-17).
    access: BackendAccess,
    // Transient cache to resolve Inode -> Path
    // Since we don't have a DB, we need this to handle get_inode(ino)
    // In a real stateless system, we might need a better way, but for now this works.
    ino_to_path: Mutex<HashMap<u64, PathBuf>>,
}

impl LocalFSBackend {
    pub fn new(root_path: PathBuf, access: BackendAccess) -> Self {
        let mut ino_to_path = HashMap::new();
        let _root_ino = Self::path_to_ino(&root_path);
        ino_to_path.insert(ROOT_INODE, root_path.clone());

        Self {
            root_path,
            access,
            ino_to_path: Mutex::new(ino_to_path),
        }
    }

    fn path_to_ino(path: &Path) -> u64 {
        let mut s = DefaultHasher::new();
        path.hash(&mut s);
        // Truncate to 48 bits to fit within RoutingMetadataStore::BACKEND_RANGE
        let hash = s.finish() & ((1 << 48) - 1);
        // Ensure it's not 0 or 1 (reserved)
        if hash <= 1 {
            hash + 2
        } else {
            hash
        }
    }

    fn ino_to_url_uuid(ino: u64) -> String {
        format!("00000000-0000-0000-0000-{:012x}", ino & ((1 << 48) - 1))
    }

    fn url_uuid_to_ino(uuid: &str) -> Option<u64> {
        uuid.strip_prefix("00000000-0000-0000-0000-")
            .and_then(|value| {
                if value.len() == 12 && value.chars().all(|c| c.is_ascii_hexdigit()) {
                    u64::from_str_radix(value, 16).ok()
                } else {
                    None
                }
            })
    }

    fn get_path(&self, ino: u64) -> Option<PathBuf> {
        if ino == ROOT_INODE {
            return Some(self.root_path.clone());
        }
        let cache = self.ino_to_path.lock();
        cache.get(&ino).cloned()
    }

    /// Validate `name` and join it to `parent_path`, guaranteeing the result
    /// stays inside the backend root. Defense in depth on top of API-boundary
    /// checks: even a malformed/absolute/`..` name cannot escape the root.
    fn safe_child_path(&self, parent_path: &Path, name: &str) -> BackendResult<PathBuf> {
        validate_component_name(name)?;
        // The parent must already resolve under the (canonical) root; assert the
        // joined path is still contained.
        let root = self
            .root_path
            .canonicalize()
            .unwrap_or_else(|_| self.root_path.clone());
        let canonical_parent = parent_path
            .canonicalize()
            .map_err(|e| format!("Cannot resolve parent path: {}", e))?;
        if !canonical_parent.starts_with(&root) {
            return Err("Parent directory escapes storage root".into());
        }
        let dest_path = canonical_parent.join(name);
        if !dest_path.starts_with(&root) {
            return Err("Resolved path escapes storage root".into());
        }
        Ok(dest_path)
    }

    fn path_for_inode(&self, inode: &Inode) -> Option<PathBuf> {
        if inode.id == ROOT_INODE {
            return Some(self.root_path.clone());
        }
        self.get_path(inode.parent_id)
            .map(|parent_path| parent_path.join(&inode.name))
            .or_else(|| self.get_path(inode.id))
    }

    fn register_path(&self, path: PathBuf) -> u64 {
        let ino = if path == self.root_path {
            ROOT_INODE
        } else {
            Self::path_to_ino(&path)
        };
        let mut cache = self.ino_to_path.lock();
        cache.insert(ino, path);
        ino
    }

    #[cfg(unix)]
    fn load_xattrs(path: &Path) -> HashMap<String, Vec<u8>> {
        let mut xattrs = HashMap::new();
        if let Ok(list) = xattr::list(path) {
            for attr in list {
                let Ok(name) = attr.into_string() else {
                    continue;
                };
                if !name.starts_with(WEB_DAV_XATTR_PREFIX) {
                    continue;
                }
                if let Ok(Some(value)) = xattr::get(path, &name) {
                    xattrs.insert(name, value);
                }
            }
        }
        xattrs
    }

    #[cfg(not(unix))]
    fn load_xattrs(_path: &Path) -> HashMap<String, Vec<u8>> {
        HashMap::new()
    }

    fn file_attr_to_kind(metadata: &fs::Metadata) -> FileKind {
        if metadata.is_dir() {
            FileKind::Directory
        } else if metadata.is_symlink() {
            FileKind::Symlink
        } else {
            FileKind::File
        }
    }
}

impl MetadataStore for LocalFSBackend {
    fn get_inode(
        &self,
        ino: u64,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        let path = match self.get_path(ino) {
            Some(p) => p,
            None => return Ok(None),
        };

        let attr = match fs::metadata(&path) {
            Ok(a) => a,
            Err(_) => return Ok(None),
        };

        let kind = Self::file_attr_to_kind(&attr);
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .to_string();
        let parent_path = path.parent().unwrap_or(&path);
        let parent_id = if path == self.root_path {
            0
        } else {
            self.register_path(parent_path.to_path_buf())
        };

        #[cfg(unix)]
        let mode = attr.permissions().mode() & 0o7777;
        #[cfg(not(unix))]
        let mode = 0o755;
        let mut inode = Inode {
            id: ino,
            parent_id,
            name,
            kind: kind.clone(),
            owner_uid: 0,
            owner_gid: 0,
            // The file's own mode: one made up here (0755) was written back
            // to the file by the next attribute change.
            mode,
            acl: crate::common::inode::Acl::default(),
            file_uuid: Some(Self::ino_to_url_uuid(ino)),
            size: attr.len(),
            atime: attr.accessed().unwrap_or(SystemTime::now()),
            mtime: attr.modified().unwrap_or(SystemTime::now()),
            ctime: attr.created().unwrap_or(SystemTime::now()),
            crtime: attr.created().unwrap_or(SystemTime::now()),
            nlink: 1,
            rdev: 0,
            xattrs: Self::load_xattrs(&path),
            flags: 0,
            inline_pattern: None,
            symlink_target: None,
            storage_mode: Some(crate::common::inode::StorageMode::FileSystem),
        };

        // Every entry's owner and ACL are the backend's (SR-17). They were
        // uid 1000's with `*` reading, writing and deleting.
        self.access.stamp(&mut inode);

        Ok(Some(Arc::new(inode)))
    }

    fn lookup(
        &self,
        parent: u64,
        name: &str,
    ) -> Result<Option<u64>, Box<dyn std::error::Error + Send + Sync>> {
        let Some(parent_path) = self.get_path(parent) else {
            return Ok(None);
        };
        let child_path = self.safe_child_path(&parent_path, name)?;
        if !child_path.exists() {
            return Ok(None);
        }
        Ok(Some(self.register_path(child_path)))
    }

    fn readdir(
        &self,
        parent: u64,
    ) -> Result<Vec<crate::common::metadata::DirEntry>, Box<dyn std::error::Error + Send + Sync>>
    {
        let Some(parent_path) = self.get_path(parent) else {
            return Ok(Vec::new());
        };
        if !parent_path.is_dir() {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();
        for entry in fs::read_dir(&parent_path)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().to_string();
            let ino = self.register_path(entry.path());
            out.push(crate::common::metadata::DirEntry { name, ino });
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    /// The directory entry is the file itself on a local filesystem;
    /// `import_file` / `create_directory` already created it.
    fn link_child(
        &self,
        parent: u64,
        name: &str,
        child: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if let Some(parent_path) = self.get_path(parent) {
            let child_path = self.safe_child_path(&parent_path, name)?;
            if child_path.exists() {
                let mut cache = self.ino_to_path.lock();
                cache.insert(child, child_path);
            }
        }
        Ok(())
    }

    fn unlink_child(
        &self,
        parent: u64,
        name: &str,
    ) -> Result<Option<u64>, Box<dyn std::error::Error + Send + Sync>> {
        // Removal happens in remove_inode / remove_inode_data.
        self.lookup(parent, name)
    }

    fn rename_entry(
        &self,
        old_parent: u64,
        old_name: &str,
        new_parent: u64,
        new_name: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let old_parent_path = self
            .get_path(old_parent)
            .ok_or_else(|| format!("Parent inode {} is not mapped", old_parent))?;
        let new_parent_path = self
            .get_path(new_parent)
            .ok_or_else(|| format!("Parent inode {} is not mapped", new_parent))?;
        let from = self.safe_child_path(&old_parent_path, old_name)?;
        let to = self.safe_child_path(&new_parent_path, new_name)?;
        if to.exists() {
            return Err(format!("'{}' already exists", new_name).into());
        }
        fs::rename(&from, &to)?;
        let mut cache = self.ino_to_path.lock();
        let ino = Self::path_to_ino(&from);
        cache.insert(ino, to);
        Ok(())
    }

    fn get_inode_by_uuid(
        &self,
        uuid: &str,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        if let Some(ino) = Self::url_uuid_to_ino(uuid).or_else(|| uuid.parse::<u64>().ok()) {
            self.get_inode(ino)
        } else {
            Ok(None)
        }
    }

    /// The owner and the ACL are the settings', not the entry's to change:
    /// they were dropped while the change reported success (SR-17). The rest
    /// goes the default way, through `save_inode`.
    fn update_inode(
        &self,
        ino: u64,
        update: &crate::common::metadata::InodeUpdate,
    ) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        if let Some(refusal) = self.access.refusal(update) {
            return Err(refusal.into());
        }
        let Some(inode) = self.get_inode(ino)? else {
            return Ok(false);
        };
        let mut inode = (*inode).clone();
        update.apply_to(&mut inode);
        self.save_inode(Arc::new(inode))?;
        Ok(true)
    }

    fn save_inode(
        &self,
        inode: Arc<Inode>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let path = self
            .path_for_inode(&inode)
            .unwrap_or_else(|| self.root_path.clone());

        let mut cache = self.ino_to_path.lock();
        cache.insert(inode.id, path.clone());

        #[cfg(unix)]
        {
            // The backend is root: set-user-ID and set-group-ID bits a user
            // asked for would make root's file run as root (SR-17).
            let permissions = fs::Permissions::from_mode(inode.mode & SETTABLE_MODE_BITS);
            let _ = fs::set_permissions(&path, permissions);

            if let Ok(existing) = xattr::list(&path) {
                for attr in existing {
                    let Ok(name) = attr.into_string() else {
                        continue;
                    };
                    if name.starts_with(WEB_DAV_XATTR_PREFIX) {
                        let _ = xattr::remove(&path, &name);
                    }
                }
            }

            for (name, value) in &inode.xattrs {
                if name.starts_with(WEB_DAV_XATTR_PREFIX) {
                    let _ = xattr::set(&path, name, value);
                }
            }
        }

        Ok(())
    }

    fn remove_inode(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if let Some(path) = self.get_path(ino) {
            if path.is_dir() {
                fs::remove_dir_all(path)?;
            } else {
                fs::remove_file(path)?;
            }
        }
        Ok(())
    }

    /// There is no allocator: an ino here is a hash of the path, known only
    /// once the file exists, and entries are created by path (`import_file`,
    /// `create_directory`). This answered `Ok(0)`, so FUSE create / mknod
    /// stored an inode that never appeared and then panicked reading it back
    /// (PA-28). The error makes those fail at the start, with EIO.
    fn next_inode(&self) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        Err("the fs backend creates entries by path; creating one by inode is not supported".into())
    }

    fn save_metadata(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn set_next_inode(&self, _next: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn list_blob_ids(
        &self,
        _start_after: Option<String>,
        _limit: usize,
    ) -> Result<Vec<String>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(Vec::new())
    }

    fn get_system_param(
        &self,
        _key: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(None)
    }

    fn set_system_param(
        &self,
        _key: String,
        _value: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn log_audit(
        &self,
        _entry: crate::common::audit::AuditEntry,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn get_audit_logs(
        &self,
        _limit: usize,
        _since_id: Option<i64>,
        _uid: Option<u32>,
    ) -> Result<Vec<crate::common::audit::AuditEntry>, Box<dyn std::error::Error + Send + Sync>>
    {
        Ok(Vec::new())
    }

    fn list_inodes(
        &self,
        _limit: usize,
        _offset: usize,
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(Vec::new())
    }

    fn get_recursive_size(
        &self,
        ino: u64,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let path = match self.get_path(ino) {
            Some(p) => p,
            None => return Ok(0),
        };

        let mut total = 0;
        if path.is_dir() {
            for entry in walkdir::WalkDir::new(path) {
                let entry: walkdir::DirEntry = entry?;
                if entry.file_type().is_file() {
                    total += entry.metadata()?.len();
                }
            }
        } else {
            total = fs::metadata(path)?.len();
        }
        Ok(total)
    }

    fn create_share(
        &self,
        _share: crate::common::metadata::Share,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn get_share(
        &self,
        _token: &str,
    ) -> Result<Option<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>>
    {
        Ok(None)
    }

    fn delete_share(&self, _token: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn list_shares_for_inode(
        &self,
        _inode_id: u64,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(Vec::new())
    }

    fn list_all_shares(
        &self,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(Vec::new())
    }

    fn upsert_page(
        &self,
        _page: crate::common::metadata::PublishedPage,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn get_page(
        &self,
        _slug: &str,
    ) -> Result<
        Option<crate::common::metadata::PublishedPage>,
        Box<dyn std::error::Error + Send + Sync>,
    > {
        Ok(None)
    }

    fn delete_page(&self, _slug: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn list_pages(
        &self,
    ) -> Result<Vec<crate::common::metadata::PublishedPage>, Box<dyn std::error::Error + Send + Sync>>
    {
        Ok(Vec::new())
    }

    fn delete_pages_for_inode(
        &self,
        _inode_id: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn get_local_path(&self, ino: u64) -> Option<std::path::PathBuf> {
        self.get_path(ino)
    }

    fn get_storage_mode(&self) -> crate::common::inode::StorageMode {
        crate::common::inode::StorageMode::FileSystem
    }

    fn remove_inode_data(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        <Self as StorageBackend>::remove_inode_data(self, ino)
    }
}

impl StorageBackend for LocalFSBackend {
    fn as_metadata(&self) -> &dyn MetadataStore {
        self
    }

    fn open(&self, ino: u64, flags: i32) -> Result<Box<dyn crate::storage::backend::BackendFile>, i32> {
        let path = self
            .ino_to_path
            .lock()
            .get(&ino)
            .ok_or(libc::ENOENT)?
            .clone();
        let mut options = std::fs::OpenOptions::new();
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
        if (flags & libc::O_TRUNC) != 0 {
            options.truncate(true);
        }
        if (flags & libc::O_CREAT) != 0 {
            options.create(true);
        }

        let file = options
            .open(path)
            .map_err(|e| e.raw_os_error().unwrap_or(libc::EIO))?;
        Ok(Box::new(crate::storage::backend::StdFile(file)))
    }

    fn statfs(&self) -> (u64, u64, u64, u32) {
        // Dummy values for now, can be improved with nix::sys::statfs
        (
            1024 * 1024 * 1024 / 4096,
            512 * 1024 * 1024 / 4096,
            512 * 1024 * 1024 / 4096,
            4096,
        )
    }

    fn remove_inode_data(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut mapping = self.ino_to_path.lock();
        if let Some(path) = mapping.remove(&ino) {
            if path.is_file() {
                std::fs::remove_file(path)?;
            } else if path.is_dir() {
                std::fs::remove_dir_all(path)?;
            }
        }
        Ok(())
    }

    fn import_file(
        &self,
        parent: u64,
        name: &str,
        source_path: &Path,
        _owner_uid: u32,
        _owner_gid: u32,
        mode: u32,
        _acl: Acl,
        _rich_metadata: Option<String>,
    ) -> BackendResult<Arc<Inode>> {
        let parent_path = self
            .get_path(parent)
            .ok_or_else(|| format!("Parent inode {} is not mapped", parent))?;
        if !parent_path.is_dir() {
            return Err("Parent is not a directory".into());
        }

        let dest_path = self.safe_child_path(&parent_path, name)?;
        if dest_path.exists() {
            return Err(format!("'{}' already exists", name).into());
        }
        if let Some(dir) = dest_path.parent() {
            fs::create_dir_all(dir)?;
        }
        super::durable::durable_copy(source_path, &dest_path)?;

        #[cfg(unix)]
        {
            let permissions = fs::Permissions::from_mode(mode & SETTABLE_MODE_BITS);
            let _ = fs::set_permissions(&dest_path, permissions);
        }

        let ino = self.register_path(dest_path);
        self.get_inode(ino)?
            .ok_or_else(|| format!("Failed to read imported inode {}", ino).into())
    }

    /// Staged and renamed into place, keeping the file's mode and owner,
    /// instead of the trait default's in-place O_TRUNC write (PA-30).
    fn replace_file_contents(&self, ino: u64, content: &[u8]) -> BackendResult<Arc<Inode>> {
        let path = self
            .get_path(ino)
            .ok_or_else(|| format!("Inode {} is not mapped", ino))?;
        super::durable::replace_user_file(&path, content)?;
        self.get_inode(ino)?
            .ok_or_else(|| format!("Inode {} not found", ino).into())
    }

    /// Same, copied from a file rather than held in memory (PA-46).
    fn replace_file_contents_from_file(&self, ino: u64, source: &Path) -> BackendResult<Arc<Inode>> {
        let path = self
            .get_path(ino)
            .ok_or_else(|| format!("Inode {} is not mapped", ino))?;
        super::durable::replace_user_file_from_file(&path, source)?;
        self.get_inode(ino)?
            .ok_or_else(|| format!("Inode {} not found", ino).into())
    }

    fn create_directory(
        &self,
        parent: u64,
        name: &str,
        _owner_uid: u32,
        _owner_gid: u32,
        mode: u32,
        _acl: Acl,
    ) -> BackendResult<Arc<Inode>> {
        let parent_path = self
            .get_path(parent)
            .ok_or_else(|| format!("Parent inode {} is not mapped", parent))?;
        if !parent_path.is_dir() {
            return Err("Parent is not a directory".into());
        }

        let dest_path = self.safe_child_path(&parent_path, name)?;
        if dest_path.exists() {
            return Err(format!("'{}' already exists", name).into());
        }
        fs::create_dir(&dest_path)?;

        #[cfg(unix)]
        {
            let permissions = fs::Permissions::from_mode(mode & SETTABLE_MODE_BITS);
            let _ = fs::set_permissions(&dest_path, permissions);
        }

        let ino = self.register_path(dest_path);
        self.get_inode(ino)?
            .ok_or_else(|| format!("Failed to read created directory inode {}", ino).into())
    }

    fn truncate(
        &self,
        ino: u64,
        size: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mapping = self.ino_to_path.lock();
        if let Some(path) = mapping.get(&ino) {
            let file = std::fs::OpenOptions::new().write(true).open(path)?;
            file.set_len(size)?;
        }
        Ok(())
    }

    fn materialize(&self, _ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PA-28: FUSE create / mknod ask for an ino before anything is stored;
    /// this backend has none to give, and says so instead of answering 0.
    #[test]
    fn creating_by_inode_is_refused_up_front() {
        let root = std::env::temp_dir().join(format!("rag-localfs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let backend = LocalFSBackend::new(root.clone(), BackendAccess::admin_only());
        assert!(backend.next_inode().is_err());
        assert!(backend.next_inode_for_parent(ROOT_INODE).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// SR-17: every entry carries the settings' owner and ACL, and unset
    /// that is root's with nobody else on it (it was uid 1000's with `*`
    /// reading, writing and deleting). An entry's own ACL or owner cannot be
    /// changed (it was dropped and reported done), and a chmod does not put
    /// set-user-ID or set-group-ID bits on root's file.
    #[test]
    fn entries_carry_the_settings_access_and_keep_it() {
        use crate::common::inode::Permission;
        use crate::common::metadata::InodeUpdate;
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("rag-localfs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.txt"), b"a").unwrap();
        std::fs::set_permissions(root.join("a.txt"), std::fs::Permissions::from_mode(0o640)).unwrap();

        let unset = LocalFSBackend::new(root.clone(), BackendAccess::admin_only());
        let ino = unset.lookup(ROOT_INODE, "a.txt").unwrap().unwrap();
        let file = unset.get_inode(ino).unwrap().unwrap();
        assert_eq!((file.owner_uid, file.owner_gid), (0, 0));
        assert!(file.acl.entries.is_empty());
        assert_eq!(file.mode, 0o640, "the file's own mode");
        assert!(!file.is_visible_by_owner_or_acl(1000));
        assert!(!file.is_visible_by_owner_or_acl(20_000));

        let shared = LocalFSBackend::new(
            root.clone(),
            BackendAccess {
                owner_uid: 20_001,
                owner_gid: 20_001,
                acl: crate::common::inode::Acl {
                    entries: [("*".to_string(), vec![Permission::Read])].into(),
                    ..Default::default()
                },
            },
        );
        let ino = shared.lookup(ROOT_INODE, "a.txt").unwrap().unwrap();
        let file = shared.get_inode(ino).unwrap().unwrap();
        assert_eq!(file.owner_uid, 20_001);
        assert!(file.is_visible_by_owner_or_acl(20_002));
        assert!(!file.check_acl(20_002, Permission::Write, &Default::default()));

        let take_away = InodeUpdate { acl: Some(Default::default()), ..Default::default() };
        assert!(shared.update_inode(ino, &take_away).is_err());
        let give_away = InodeUpdate { owner_uid: Some(20_002), ..Default::default() };
        assert!(shared.update_inode(ino, &give_away).is_err());
        assert_eq!(shared.get_inode(ino).unwrap().unwrap().acl.entries.len(), 1);

        let setuid = InodeUpdate { mode: Some(0o4755), ..Default::default() };
        assert!(shared.update_inode(ino, &setuid).unwrap());
        let mode = std::fs::metadata(root.join("a.txt")).unwrap().permissions().mode() & 0o7777;
        assert_eq!(mode, 0o755);
        let _ = std::fs::remove_dir_all(&root);
    }
}
