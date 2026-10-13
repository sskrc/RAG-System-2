use crate::storage::backend::{BackendResult, StorageBackend};
use crate::storage::backend_access::BackendAccess;
use crate::common::inode::{Acl, FileKind, Inode};
use crate::common::metadata::{MetadataStore, ROOT_INODE};
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::hash::{Hash, Hasher};
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::io::{AsRawFd, FromRawFd};
use std::path::{Component, Path, PathBuf};
use parking_lot::Mutex;
use std::sync::Arc;
use std::time::SystemTime;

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
        // Its own path, once: every path below is the root plus names, and
        // nothing below the root is followed (`open_beneath`).
        let root_path = root_path.canonicalize().unwrap_or(root_path);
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

    /// The backend's own form of an entry's uuid. It names nothing outside
    /// this backend: the routing store qualifies it with the backend's
    /// number before it leaves (`fs<n>-<ino>`, SE-22), and takes only that
    /// form back.
    pub(crate) fn ino_to_url_uuid(ino: u64) -> String {
        format!("00000000-0000-0000-0000-{:012x}", ino & ((1 << 48) - 1))
    }

    pub(crate) fn url_uuid_to_ino(uuid: &str) -> Option<u64> {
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
    /// Lexical: the paths here are the root plus names, and nothing is
    /// resolved until `open_beneath` opens it.
    fn safe_child_path(&self, parent_path: &Path, name: &str) -> BackendResult<PathBuf> {
        validate_component_name(name)?;
        if !parent_path.starts_with(&self.root_path) {
            return Err("Parent directory escapes storage root".into());
        }
        Ok(parent_path.join(name))
    }

    /// `name` (one component) in `dir`, with `flags`; the caller adds
    /// O_NOFOLLOW where a symlink must not be followed.
    fn openat(dir: &fs::File, name: &OsStr, flags: libc::c_int, mode: libc::mode_t) -> io::Result<fs::File> {
        let name = std::ffi::CString::new(name.as_bytes())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a name with a NUL byte"))?;
        // SAFETY: a valid directory descriptor and a NUL-terminated name.
        let fd = unsafe { libc::openat(dir.as_raw_fd(), name.as_ptr(), flags | libc::O_CLOEXEC, mode) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a descriptor just opened, owned by nobody else.
        Ok(unsafe { fs::File::from_raw_fd(fd) })
    }

    /// The path of what `file` refers to, through its descriptor: opening,
    /// chmod-ing or reading attributes through it reaches that very inode,
    /// whatever has been renamed or swapped at its path since.
    fn fd_path(file: &fs::File) -> PathBuf {
        PathBuf::from(format!("/proc/self/fd/{}", file.as_raw_fd()))
    }

    /// `path` (the root or below it) opened with `flags`, one component at a
    /// time, without following a symbolic link in any of them: the
    /// directories are opened O_NOFOLLOW | O_DIRECTORY and the last name with
    /// O_NOFOLLOW (with O_PATH, a symlink there is opened as itself).
    ///
    /// The backend runs as root, and anyone who can make a symlink in the
    /// directory (a host user, another service, a bind mount) could point a
    /// name at any file of the host: lookup tested `exists()`, get_inode
    /// read `metadata()`, open, truncate and chmod all followed it, so the
    /// app's users read and overwrote files only root may, and through the
    /// mount the local account could do it itself (security-review-2026-10-06.md
    /// SR-18). A directory swapped for a symlink half way is refused the
    /// same way, at whatever step it is met.
    fn open_beneath(&self, path: &Path, flags: libc::c_int) -> io::Result<fs::File> {
        let below = path
            .strip_prefix(&self.root_path)
            .map_err(|_| io::Error::new(io::ErrorKind::PermissionDenied, "outside the backend's root"))?;
        let names = below
            .components()
            .map(|component| match component {
                Component::Normal(name) => Ok(name),
                _ => Err(io::Error::new(io::ErrorKind::InvalidInput, "not a plain name")),
            })
            .collect::<io::Result<Vec<&OsStr>>>()?;
        let root = std::ffi::CString::new(self.root_path.as_os_str().as_bytes())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a root with a NUL byte"))?;
        // The root itself may be a link the admin chose; nothing below it is.
        // SAFETY: a NUL-terminated path.
        let fd = unsafe { libc::open(root.as_ptr(), libc::O_PATH | libc::O_DIRECTORY | libc::O_CLOEXEC) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a descriptor just opened, owned by nobody else.
        let mut dir = unsafe { fs::File::from_raw_fd(fd) };
        let Some((last, parents)) = names.split_last() else {
            return Self::openat(&dir, OsStr::new("."), flags, 0o644);
        };
        for name in parents {
            dir = Self::openat(&dir, name, libc::O_PATH | libc::O_DIRECTORY | libc::O_NOFOLLOW, 0)?;
        }
        Self::openat(&dir, last, flags | libc::O_NOFOLLOW, 0o644)
    }

    /// `path` opened with `flags` if it is a regular file: opened first as
    /// itself (O_PATH, beneath the root, never through a symlink), looked at,
    /// and opened again through that descriptor, so what was looked at is
    /// what is opened. A FIFO used to be opened straight away, without
    /// O_NONBLOCK, and a read waited for a writer forever - a web worker or a
    /// FUSE thread per try (security-review-2026-10-07.md SC-11); a device
    /// was read as bytes.
    ///
    /// For writing, a file with other hard links or with the set-user-ID or
    /// set-group-ID bit is refused (SC-46): another link may name a file
    /// outside the root, written here as root, and root's write leaves those
    /// bits on.
    fn open_regular_beneath(&self, path: &Path, flags: libc::c_int) -> io::Result<fs::File> {
        let handle = self.open_beneath(path, libc::O_PATH)?;
        let meta = handle.metadata()?;
        let kind = meta.file_type();
        if kind.is_symlink() {
            return Err(io::Error::from_raw_os_error(libc::ELOOP));
        }
        if kind.is_dir() {
            return Err(io::Error::from_raw_os_error(libc::EISDIR));
        }
        if !kind.is_file() {
            return Err(io::Error::from_raw_os_error(libc::ENXIO));
        }
        let writes = flags & libc::O_ACCMODE != libc::O_RDONLY || flags & libc::O_TRUNC != 0;
        if writes {
            Self::may_write(&meta)?;
        }
        let through = std::ffi::CString::new(Self::fd_path(&handle).into_os_string().as_bytes())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a path with a NUL byte"))?;
        // SAFETY: a NUL-terminated path; the descriptor behind it is open.
        let fd = unsafe { libc::open(through.as_ptr(), (flags & !libc::O_CREAT) | libc::O_CLOEXEC) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a descriptor just opened, owned by nobody else.
        Ok(unsafe { fs::File::from_raw_fd(fd) })
    }

    /// Whether the backend may write the file `meta` describes (SC-46).
    fn may_write(meta: &fs::Metadata) -> io::Result<()> {
        use std::os::unix::fs::MetadataExt;
        if meta.nlink() > 1 {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "a file with other hard links is not written"));
        }
        if meta.mode() & (libc::S_ISUID | libc::S_ISGID) != 0 {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "a set-user-ID or set-group-ID file is not written"));
        }
        Ok(())
    }

    /// The directory holding `path`, opened beneath the root (O_PATH), and
    /// `path`'s last name: for the calls that act on a name in a directory
    /// (rename, unlink, create), which then never follow a symlink above it.
    fn parent_beneath(&self, path: &Path) -> io::Result<(fs::File, OsString)> {
        let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "the root has no parent"));
        };
        if path == self.root_path {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "the root has no parent"));
        }
        let dir = self.open_beneath(parent, libc::O_PATH | libc::O_DIRECTORY)?;
        Ok((dir, name.to_os_string()))
    }

    /// A symbolic link's target, read from its O_PATH descriptor.
    fn symlink_target(link: &fs::File) -> Option<String> {
        let mut buf = vec![0u8; libc::PATH_MAX as usize];
        // SAFETY: an empty name reads the link the descriptor refers to; the
        // buffer is as long as said.
        let read = unsafe { libc::readlinkat(link.as_raw_fd(), c"".as_ptr(), buf.as_mut_ptr().cast(), buf.len()) };
        if read < 0 {
            return None;
        }
        buf.truncate(read as usize);
        String::from_utf8(buf).ok()
    }

    /// fsync the directory `dir` refers to (an O_PATH descriptor cannot be
    /// synced itself).
    fn sync_dir(dir: &fs::File) -> io::Result<()> {
        fs::File::open(Self::fd_path(dir))?.sync_all()
    }

    /// Remove the name `path`: a directory with everything below it, a file
    /// or a symlink (not what it points at). Through the parent's descriptor,
    /// so a directory above swapped for a symlink cannot send the removal
    /// elsewhere (SR-18); `remove_dir_all` does not follow links below.
    fn remove_path(&self, path: &Path) -> io::Result<()> {
        let (dir, name) = self.parent_beneath(path)?;
        let entry = Self::fd_path(&dir).join(name);
        match fs::symlink_metadata(&entry) {
            Ok(meta) if meta.is_dir() => fs::remove_dir_all(&entry),
            Ok(_) => fs::remove_file(&entry),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }

    fn path_for_inode(&self, inode: &Inode) -> Option<PathBuf> {
        if inode.id == ROOT_INODE {
            return Some(self.root_path.clone());
        }
        self.get_path(inode.parent_id)
            .map(|parent_path| parent_path.join(&inode.name))
            .or_else(|| self.get_path(inode.id))
    }

    /// The `errno` of an error that came from a system call.
    fn errno_of(error: &(dyn std::error::Error + Send + Sync + 'static)) -> Option<i32> {
        error.downcast_ref::<io::Error>().and_then(io::Error::raw_os_error)
    }

    /// The file system's own rename, in directories opened beneath the root:
    /// with `RENAME_NOREPLACE` a name that is taken is an error, with 0 the
    /// kernel replaces a file or an empty directory in the same step and
    /// refuses a directory that has entries (`ENOTEMPTY`). A failure of the
    /// call itself is an `io::Error`.
    fn rename_with(
        &self,
        old_parent: u64,
        old_name: &str,
        new_parent: u64,
        new_name: &str,
        flags: u32,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let old_parent_path = self
            .get_path(old_parent)
            .ok_or_else(|| format!("Parent inode {} is not mapped", old_parent))?;
        let new_parent_path = self
            .get_path(new_parent)
            .ok_or_else(|| format!("Parent inode {} is not mapped", new_parent))?;
        let from = self.safe_child_path(&old_parent_path, old_name)?;
        let to = self.safe_child_path(&new_parent_path, new_name)?;
        // Names in directories opened beneath the root (SR-18). Over an
        // existing name (a dangling symlink included) only when the caller
        // passes 0 for `flags`: the symlink itself is replaced, not followed.
        let from_dir = self.open_beneath(&old_parent_path, libc::O_PATH | libc::O_DIRECTORY)?;
        let to_dir = self.open_beneath(&new_parent_path, libc::O_PATH | libc::O_DIRECTORY)?;
        let (old_c, new_c) = (std::ffi::CString::new(old_name)?, std::ffi::CString::new(new_name)?);
        // SAFETY: valid directory descriptors and NUL-terminated names.
        let renamed = unsafe {
            libc::renameat2(
                from_dir.as_raw_fd(),
                old_c.as_ptr(),
                to_dir.as_raw_fd(),
                new_c.as_ptr(),
                flags,
            )
        };
        if renamed != 0 {
            return Err(io::Error::last_os_error().into());
        }
        let mut cache = self.ino_to_path.lock();
        // What was at the new name is gone: its ino (the hash of this path)
        // must not lead to the file moved here, or the removal that follows
        // a replacement would delete it.
        cache.remove(&Self::path_to_ino(&to));
        let ino = Self::path_to_ino(&from);
        cache.insert(ino, to);
        Ok(())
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

    /// A test's stand-in for two paths that hash to one ino (48 bits of a
    /// hash): `path` is cached under `ino`.
    #[cfg(test)]
    pub(crate) fn register_path_at(&self, ino: u64, path: PathBuf) {
        self.ino_to_path.lock().insert(ino, path);
    }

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

    /// None for a FIFO, a socket or a device: none of them is shown as a
    /// file (SC-11).
    fn file_attr_to_kind(metadata: &fs::Metadata) -> Option<FileKind> {
        let kind = metadata.file_type();
        if kind.is_symlink() {
            Some(FileKind::Symlink)
        } else if kind.is_dir() {
            Some(FileKind::Directory)
        } else if kind.is_file() {
            Some(FileKind::File)
        } else {
            None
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

        // The entry itself: a symlink is a symlink, and a path through one
        // is no entry at all (SR-18).
        let Ok(handle) = self.open_beneath(&path, libc::O_PATH) else {
            return Ok(None);
        };
        let attr = match handle.metadata() {
            Ok(a) => a,
            Err(_) => return Ok(None),
        };

        let Some(kind) = Self::file_attr_to_kind(&attr) else {
            return Ok(None);
        };
        let (symlink_target, xattrs) = if kind == FileKind::Symlink {
            (Self::symlink_target(&handle), HashMap::new())
        } else {
            (None, Self::load_xattrs(&Self::fd_path(&handle)))
        };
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

        let mode = attr.permissions().mode() & 0o7777;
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
            xattrs,
            flags: 0,
            inline_pattern: None,
            symlink_target,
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
        // The name itself, link or not; `exists()` asked about its target.
        // Not a FIFO, a socket or a device (SC-11).
        let shown = self
            .open_beneath(&child_path, libc::O_PATH)
            .and_then(|handle| handle.metadata())
            .is_ok_and(|meta| Self::file_attr_to_kind(&meta).is_some());
        if !shown {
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
        // A directory, not a symlink to one: `is_dir()` and `read_dir`
        // followed it and listed wherever it pointed (SR-18).
        let Ok(dir) = self.open_beneath(&parent_path, libc::O_RDONLY | libc::O_DIRECTORY) else {
            return Ok(Vec::new());
        };
        let mut out = Vec::new();
        for entry in fs::read_dir(Self::fd_path(&dir))? {
            let entry = entry?;
            // A FIFO, a socket or a device is not listed (SC-11).
            let kind = entry.file_type()?;
            if !(kind.is_file() || kind.is_dir() || kind.is_symlink()) {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let ino = self.register_path(parent_path.join(entry.file_name()));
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
            if self.open_beneath(&child_path, libc::O_PATH).is_ok() {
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

    /// The kernel's own check does it: `unlinkat(AT_REMOVEDIR)` refuses a
    /// directory that has an entry, however late the entry came. The default
    /// would read the entries first and leave the directory to
    /// `remove_inode_data`, which removes what is in it (SE-21).
    fn remove_empty_directory(
        &self,
        parent: u64,
        name: &str,
        expected: u64,
    ) -> Result<crate::common::metadata::RemoveDirOutcome, Box<dyn std::error::Error + Send + Sync>> {
        use crate::common::metadata::RemoveDirOutcome;
        if self.lookup(parent, name)? != Some(expected) {
            return Ok(RemoveDirOutcome::NameChanged);
        }
        let Some(parent_path) = self.get_path(parent) else {
            return Ok(RemoveDirOutcome::NameChanged);
        };
        let path = self.safe_child_path(&parent_path, name)?;
        let (dir, entry) = self.parent_beneath(&path)?;
        let entry = std::ffi::CString::new(entry.as_bytes())?;
        // SAFETY: a valid directory descriptor and a NUL-terminated name.
        let removed =
            unsafe { libc::unlinkat(dir.as_raw_fd(), entry.as_ptr(), libc::AT_REMOVEDIR) };
        if removed != 0 {
            let error = io::Error::last_os_error();
            return match error.raw_os_error() {
                Some(libc::ENOTEMPTY) | Some(libc::EEXIST) => Ok(RemoveDirOutcome::NotEmpty),
                Some(libc::ENOTDIR) => Ok(RemoveDirOutcome::NotADirectory),
                Some(libc::ENOENT) => Ok(RemoveDirOutcome::NameChanged),
                _ => Err(error.into()),
            };
        }
        self.ino_to_path.lock().remove(&expected);
        Ok(RemoveDirOutcome::Removed)
    }

    fn rename_entry(
        &self,
        old_parent: u64,
        old_name: &str,
        new_parent: u64,
        new_name: &str,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        match self.rename_with(old_parent, old_name, new_parent, new_name, libc::RENAME_NOREPLACE) {
            Err(error) if Self::errno_of(&*error) == Some(libc::EEXIST) => {
                Err(format!("'{}' already exists", new_name).into())
            }
            other => other,
        }
    }

    /// The kernel replaces the name in the same step as the move
    /// (`rename_with`), so the data of what it replaced is already gone:
    /// `last_name` is false, and the caller does not call `remove_inode_data`
    /// for it. That call would resolve the replaced ino (the hash of the new
    /// path) to the file moved there by any lookup in between, and delete it.
    /// The default would take the name out and then fail on the move
    /// (`unlink_child` removes nothing here, and the move never replaces).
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
        if self.lookup(old_parent, old_name)? != Some(expected) {
            return Ok(RenameOutcome::NameChanged);
        }
        if old_parent == new_parent && old_name == new_name {
            return Ok(RenameOutcome::Renamed { replaced: None });
        }
        let target = self.lookup(new_parent, new_name)?;
        if let Some(target) = target {
            if replaces != Some(target) {
                return Ok(RenameOutcome::TargetTaken);
            }
            if target == expected {
                return Ok(RenameOutcome::Renamed { replaced: None });
            }
        }
        let flags = if target.is_some() { 0 } else { libc::RENAME_NOREPLACE };
        match self.rename_with(old_parent, old_name, new_parent, new_name, flags) {
            Ok(()) => Ok(RenameOutcome::Renamed {
                replaced: target.map(|ino| ReplacedName { ino, last_name: false }),
            }),
            Err(error) => {
                match Self::errno_of(&*error) {
                    // A directory with entries, which the caller did not say
                    // it replaces (or no longer empty).
                    Some(libc::ENOTEMPTY) => Ok(RenameOutcome::TargetNotEmpty),
                    // A file over a directory or the reverse.
                    Some(libc::EISDIR) | Some(libc::ENOTDIR) => Ok(RenameOutcome::TargetTaken),
                    Some(libc::ENOENT) => Ok(RenameOutcome::NameChanged),
                    // The name was taken since the lookup.
                    Some(libc::EEXIST) => Ok(RenameOutcome::TargetTaken),
                    _ => Err(error),
                }
            }
        }
    }

    /// The directory is removed with its name by `remove_empty_directory`:
    /// what `remove_inode_data` does afterwards is to be left out. It would
    /// resolve the removed ino (the hash of the path) to a folder made at that
    /// path in between, by a lookup that registered it again, and delete that
    /// with everything in it (SE-21).
    fn removes_directory_with_its_name(&self, _ino: u64) -> bool {
        true
    }

    fn get_inode_by_uuid(
        &self,
        uuid: &str,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        // Only the backend's own form: a decimal ino named any backend's
        // entry of that number (SE-22).
        if let Some(ino) = Self::url_uuid_to_ino(uuid) {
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

        self.ino_to_path.lock().insert(inode.id, path.clone());

        // The entry itself, through its descriptor: chmod and the attribute
        // calls follow a symlink, and root's chmod changed the mode of
        // whatever one pointed at (SR-18). A link has neither to set.
        let Ok(handle) = self.open_beneath(&path, libc::O_PATH) else {
            return Ok(());
        };
        let Ok(meta) = handle.metadata() else {
            return Ok(());
        };
        if meta.file_type().is_symlink() {
            return Ok(());
        }
        let target = Self::fd_path(&handle);

        // The backend is root: set-user-ID and set-group-ID bits a user
        // asked for would make root's file run as root (SR-17).
        //
        // A mode that is already the file's is not set again, which also
        // leaves alone the bits of a file this does not write. One that
        // would change is refused for a file with other hard links or with
        // a set-user-ID / set-group-ID bit, as a write is (SC-46): the other
        // link may name a file outside the root, and root's chmod would
        // change that file's mode (security-review-2026-10-10.md SD-56).
        use std::os::unix::fs::MetadataExt;
        let wanted = inode.mode & SETTABLE_MODE_BITS;
        if wanted != meta.mode() & SETTABLE_MODE_BITS {
            if meta.file_type().is_file() {
                Self::may_write(&meta)?;
            }
            let _ = fs::set_permissions(&target, fs::Permissions::from_mode(wanted));
        }

        if let Ok(existing) = xattr::list(&target) {
            for attr in existing {
                let Ok(name) = attr.into_string() else {
                    continue;
                };
                if name.starts_with(WEB_DAV_XATTR_PREFIX) {
                    let _ = xattr::remove(&target, &name);
                }
            }
        }

        for (name, value) in &inode.xattrs {
            if name.starts_with(WEB_DAV_XATTR_PREFIX) {
                let _ = xattr::set(&target, name, value);
            }
        }

        Ok(())
    }

    fn remove_inode(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        if let Some(path) = self.get_path(ino) {
            self.remove_path(&path)?;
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

        // From the entry's descriptor, so a symlink (or one above it) is not
        // walked into (SR-18); the walk follows no link below it.
        let Ok(handle) = self.open_beneath(&path, libc::O_PATH) else {
            return Ok(0);
        };
        let meta = handle.metadata()?;
        let mut total = 0;
        if meta.is_dir() {
            for entry in walkdir::WalkDir::new(Self::fd_path(&handle)) {
                let entry: walkdir::DirEntry = entry?;
                if entry.file_type().is_file() {
                    total += entry.metadata()?.len();
                }
            }
        } else if meta.is_file() {
            total = meta.len();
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

    /// Only a regular file or a directory reached without a symlink below
    /// the root is handed out (SR-18). A caller that opens this path can be
    /// sent elsewhere by a component swapped for a symlink in between, so the
    /// readers (downloads, previews, indexing) take `open_local` instead
    /// (SR-91).
    fn get_local_path(&self, ino: u64) -> Option<std::path::PathBuf> {
        let path = self.get_path(ino)?;
        let meta = self.open_beneath(&path, libc::O_PATH).ok()?.metadata().ok()?;
        (meta.is_file() || meta.is_dir()).then_some(path)
    }

    /// Opened beneath the root, one name at a time without following a
    /// symlink (`open_beneath`), and handed over open: there is no path
    /// left to swap (security-review-2026-10-06.md SR-91).
    fn open_local(&self, ino: u64) -> Option<std::fs::File> {
        let path = self.get_path(ino)?;
        self.open_regular_beneath(&path, libc::O_RDONLY).ok()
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
        // Not through a symlink, at the end or above it (SR-18): root opened
        // (and with O_TRUNC emptied) whatever one pointed at.
        // Only a regular file, looked at before it is opened (SC-11), and
        // not one written as root through another hard link (SC-46). A name
        // not there yet is created (O_CREAT) as before.
        let passed = flags & (libc::O_ACCMODE | libc::O_APPEND | libc::O_TRUNC | libc::O_CREAT);
        let opened = match self.open_regular_beneath(&path, passed) {
            Err(error) if error.raw_os_error() == Some(libc::ENOENT) && passed & libc::O_CREAT != 0 => {
                self.open_beneath(&path, passed)
            }
            other => other,
        };
        let file = opened.map_err(|e| e.raw_os_error().unwrap_or(libc::EACCES))?;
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
        let removed = self.ino_to_path.lock().remove(&ino);
        if let Some(path) = removed {
            self.remove_path(&path)?;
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
        let dest_path = self.safe_child_path(&parent_path, name)?;
        // The copy is held to the free-space floor of the disk under the
        // folder, before the name is made (security-review-2026-10-12.md
        // SE-59).
        // Reserved until the copy is done.
        let _reserved = crate::common::disk_floor::admit_server_write(parent_path.clone(), fs::metadata(source_path)?.len())
            .map_err(|full| -> Box<dyn std::error::Error + Send + Sync> { Box::new(full) })?;
        // Created new in the directory opened beneath the root: O_EXCL with
        // O_NOFOLLOW fails on any name already there, a dangling symlink
        // included. `exists()` said no to one, and the copy then wrote
        // wherever it pointed, as root (SR-18).
        let dir = self
            .open_beneath(&parent_path, libc::O_PATH | libc::O_DIRECTORY)
            .map_err(|_| "Parent is not a directory")?;
        let mut dest = match Self::openat(
            &dir,
            OsStr::new(name),
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW,
            mode & 0o777,
        ) {
            Ok(dest) => dest,
            Err(error) if error.raw_os_error() == Some(libc::EEXIST) => {
                return Err(format!("'{}' already exists", name).into());
            }
            Err(error) => return Err(error.into()),
        };
        io::copy(&mut fs::File::open(source_path)?, &mut dest)?;
        dest.set_permissions(fs::Permissions::from_mode(mode & SETTABLE_MODE_BITS))?;
        dest.sync_all()?;
        Self::sync_dir(&dir)?;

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
        let (dir, name) = self.parent_beneath(&path)?;
        super::durable::replace_user_file(&Self::fd_path(&dir).join(name), content)?;
        self.get_inode(ino)?
            .ok_or_else(|| format!("Inode {} not found", ino).into())
    }

    /// Same, copied from a file rather than held in memory (PA-46).
    fn replace_file_contents_from_file(&self, ino: u64, source: &Path) -> BackendResult<Arc<Inode>> {
        let path = self
            .get_path(ino)
            .ok_or_else(|| format!("Inode {} is not mapped", ino))?;
        let (dir, name) = self.parent_beneath(&path)?;
        super::durable::replace_user_file_from_file(&Self::fd_path(&dir).join(name), source)?;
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
        let dest_path = self.safe_child_path(&parent_path, name)?;
        // In the directory opened beneath the root (SR-18); mkdir never
        // follows a name already there.
        let dir = self
            .open_beneath(&parent_path, libc::O_PATH | libc::O_DIRECTORY)
            .map_err(|_| "Parent is not a directory")?;
        let entry = Self::fd_path(&dir).join(name);
        match fs::create_dir(&entry) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                return Err(format!("'{}' already exists", name).into());
            }
            Err(error) => return Err(error.into()),
        }
        if let Ok(created) = Self::openat(&dir, OsStr::new(name), libc::O_PATH | libc::O_DIRECTORY | libc::O_NOFOLLOW, 0) {
            let permissions = fs::Permissions::from_mode(mode & SETTABLE_MODE_BITS);
            let _ = fs::set_permissions(Self::fd_path(&created), permissions);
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
        let path = self.ino_to_path.lock().get(&ino).cloned();
        if let Some(path) = path {
            // Not through a symlink (SR-18), and only a regular file root
            // may write (SC-11, SC-46).
            let file = self.open_regular_beneath(&path, libc::O_WRONLY)?;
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

    /// A root with `a` and `b` (files, contents "a" and "b") and the folders
    /// `full` (with a file in it) and `empty`.
    fn root_for_renames() -> (PathBuf, LocalFSBackend) {
        let root = std::env::temp_dir().join(format!("rag-localfs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("full")).unwrap();
        std::fs::create_dir_all(root.join("empty")).unwrap();
        std::fs::write(root.join("full").join("kept"), b"kept").unwrap();
        std::fs::write(root.join("a"), b"a").unwrap();
        std::fs::write(root.join("b"), b"b").unwrap();
        let backend = LocalFSBackend::new(root.clone(), BackendAccess::admin_only());
        (root, backend)
    }

    /// SE-59: a copy into the backend's folder is held to the free-space
    /// floor of the disk under it, and makes no name when it is refused.
    #[test]
    fn an_import_keeps_the_free_space_floor() {
        let (root, backend) = root_for_renames();
        let source = root.join("a");
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(&root, 1 << 60);
        let refused = StorageBackend::import_file(&backend, ROOT_INODE, "copy", &source, 0, 0, 0o644, Acl::default(), None)
            .unwrap_err();
        assert!(crate::common::disk_floor::is_storage_full(&*refused), "{refused}");
        assert!(!root.join("copy").exists(), "no name was made");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// SE-19: an editor saves by renaming a temporary file over the file. The
    /// default `rename_entry_if` took the name out first (which removes
    /// nothing here) and then moved without replacing, so it failed every
    /// time; the file system replaces in the move itself.
    #[test]
    fn rename_entry_if_replaces_a_file_in_the_same_step() {
        use crate::common::metadata::{RenameOutcome, ReplacedName};
        let (root, backend) = root_for_renames();
        let a = backend.lookup(ROOT_INODE, "a").unwrap().unwrap();
        let b = backend.lookup(ROOT_INODE, "b").unwrap().unwrap();

        let outcome = backend.rename_entry_if(ROOT_INODE, "a", a, ROOT_INODE, "b", Some(b)).unwrap();

        assert_eq!(outcome, RenameOutcome::Renamed { replaced: Some(ReplacedName { ino: b, last_name: false }) });
        assert_eq!(std::fs::read(root.join("b")).unwrap(), b"a");
        assert!(!root.join("a").exists());
        // The replaced ino leads nowhere: a removal of it (the caller's, were
        // it to make one) does not touch the file that is at the name now.
        StorageBackend::remove_inode_data(&backend, b).unwrap();
        assert_eq!(std::fs::read(root.join("b")).unwrap(), b"a");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rename_entry_if_replaces_only_what_the_caller_authorized() {
        use crate::common::metadata::RenameOutcome;
        let (root, backend) = root_for_renames();
        let a = backend.lookup(ROOT_INODE, "a").unwrap().unwrap();
        let b = backend.lookup(ROOT_INODE, "b").unwrap().unwrap();
        let empty = backend.lookup(ROOT_INODE, "empty").unwrap().unwrap();
        let full = backend.lookup(ROOT_INODE, "full").unwrap().unwrap();
        let unchanged = || {
            assert_eq!(std::fs::read(root.join("a")).unwrap(), b"a");
            assert_eq!(std::fs::read(root.join("b")).unwrap(), b"b");
        };

        // A taken name the caller did not say it replaces, or named another.
        assert_eq!(backend.rename_entry_if(ROOT_INODE, "a", a, ROOT_INODE, "b", None).unwrap(), RenameOutcome::TargetTaken);
        assert_eq!(backend.rename_entry_if(ROOT_INODE, "a", a, ROOT_INODE, "b", Some(a)).unwrap(), RenameOutcome::TargetTaken);
        // The old name is not the inode that was authorized.
        assert_eq!(backend.rename_entry_if(ROOT_INODE, "a", b, ROOT_INODE, "empty", Some(empty)).unwrap(), RenameOutcome::NameChanged);
        assert_eq!(backend.rename_entry_if(ROOT_INODE, "ghost", a, ROOT_INODE, "b", Some(b)).unwrap(), RenameOutcome::NameChanged);
        unchanged();
        // A file over a folder, a folder over a file, and over a folder that
        // has entries: the kernel refuses each.
        assert_eq!(backend.rename_entry_if(ROOT_INODE, "a", a, ROOT_INODE, "empty", Some(empty)).unwrap(), RenameOutcome::TargetTaken);
        assert_eq!(backend.rename_entry_if(ROOT_INODE, "empty", empty, ROOT_INODE, "b", Some(b)).unwrap(), RenameOutcome::TargetTaken);
        assert_eq!(backend.rename_entry_if(ROOT_INODE, "empty", empty, ROOT_INODE, "full", Some(full)).unwrap(), RenameOutcome::TargetNotEmpty);
        unchanged();
        assert!(root.join("empty").is_dir());
        assert_eq!(std::fs::read(root.join("full").join("kept")).unwrap(), b"kept");

        // Over an empty folder, and onto a free name.
        let moved_over_empty = backend.rename_entry_if(ROOT_INODE, "full", full, ROOT_INODE, "empty", Some(empty)).unwrap();
        assert!(matches!(moved_over_empty, RenameOutcome::Renamed { replaced: Some(_) }));
        assert_eq!(std::fs::read(root.join("empty").join("kept")).unwrap(), b"kept");
        assert!(!root.join("full").exists());
        assert_eq!(
            backend.rename_entry_if(ROOT_INODE, "a", a, ROOT_INODE, "free", None).unwrap(),
            RenameOutcome::Renamed { replaced: None }
        );
        assert_eq!(std::fs::read(root.join("free")).unwrap(), b"a");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// SE-21: the folder goes with its name, so the callers leave
    /// `remove_inode_data` out for it.
    #[test]
    fn a_folder_removed_with_its_name_has_no_data_to_remove() {
        let (root, backend) = root_for_renames();
        let empty = backend.lookup(ROOT_INODE, "empty").unwrap().unwrap();
        assert!(backend.removes_directory_with_its_name(empty));
        assert_eq!(
            backend.remove_empty_directory(ROOT_INODE, "empty", empty).unwrap(),
            crate::common::metadata::RemoveDirOutcome::Removed
        );
        assert!(!root.join("empty").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// SC-11: a FIFO (or a socket, a device) is no file: not listed, not
    /// looked up, and not opened - an open used to wait for a writer forever.
    #[test]
    fn a_fifo_is_neither_listed_nor_opened() {
        let root = std::env::temp_dir().join(format!("rag-localfs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("plain.txt"), b"x").unwrap();
        let fifo = std::ffi::CString::new(root.join("pipe").as_os_str().as_bytes()).unwrap();
        // SAFETY: a NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o644) }, 0);
        let backend = LocalFSBackend::new(root.clone(), BackendAccess::admin_only());

        let names: Vec<String> = backend.readdir(ROOT_INODE).unwrap().into_iter().map(|entry| entry.name).collect();
        assert_eq!(names, vec!["plain.txt".to_string()]);
        assert_eq!(backend.lookup(ROOT_INODE, "pipe").unwrap(), None);

        // Even reached by its path, it is not an inode and does not open.
        let ino = backend.register_path(root.join("pipe"));
        assert!(backend.get_inode(ino).unwrap().is_none());
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let opener = LocalFSBackend::new(root.clone(), BackendAccess::admin_only());
        std::thread::spawn(move || {
            let ino = opener.register_path(opener.root_path.join("pipe"));
            let local = opener.open_local(ino).is_none();
            let read = opener.open(ino, libc::O_RDONLY).err();
            let _ = done_tx.send((local, read));
        });
        let (local_none, read) = done_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .expect("opening the FIFO returned instead of waiting for a writer");
        assert!(local_none);
        assert_eq!(read, Some(libc::ENXIO));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// SE-19 / SE-21: a directory that has an entry is not removed, however
    /// late the entry came; and only the inode the name was authorized for.
    #[test]
    fn remove_empty_directory_leaves_a_folder_that_has_an_entry() {
        use crate::common::metadata::RemoveDirOutcome;
        let root = std::env::temp_dir().join(format!("rag-localfs-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("d")).unwrap();
        std::fs::create_dir_all(root.join("e")).unwrap();
        std::fs::write(root.join("file"), b"x").unwrap();
        let backend = LocalFSBackend::new(root.clone(), BackendAccess::admin_only());
        let d = backend.lookup(ROOT_INODE, "d").unwrap().unwrap();
        let e = backend.lookup(ROOT_INODE, "e").unwrap().unwrap();
        let file = backend.lookup(ROOT_INODE, "file").unwrap().unwrap();

        assert_eq!(backend.remove_empty_directory(ROOT_INODE, "d", e).unwrap(), RemoveDirOutcome::NameChanged);
        assert_eq!(backend.remove_empty_directory(ROOT_INODE, "file", file).unwrap(), RemoveDirOutcome::NotADirectory);
        std::fs::write(root.join("d").join("late"), b"kept").unwrap();
        assert_eq!(backend.remove_empty_directory(ROOT_INODE, "d", d).unwrap(), RemoveDirOutcome::NotEmpty);
        assert_eq!(std::fs::read(root.join("d").join("late")).unwrap(), b"kept");

        std::fs::remove_file(root.join("d").join("late")).unwrap();
        assert_eq!(backend.remove_empty_directory(ROOT_INODE, "d", d).unwrap(), RemoveDirOutcome::Removed);
        assert!(!root.join("d").exists());
        assert!(root.join("e").exists(), "the other folder was not touched");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// SC-46: root writes neither a file with another hard link (it may name
    /// a file outside the root) nor a set-user-ID one; both still read.
    #[test]
    fn a_hard_linked_or_set_user_id_file_is_not_written() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("rag-localfs-{}", uuid::Uuid::new_v4()));
        let outside = std::env::temp_dir().join(format!("rag-localfs-outside-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("target"), b"keep").unwrap();
        std::fs::hard_link(outside.join("target"), root.join("linked")).unwrap();
        std::fs::write(root.join("suid"), b"keep").unwrap();
        std::fs::set_permissions(root.join("suid"), std::fs::Permissions::from_mode(0o4755)).unwrap();
        let backend = LocalFSBackend::new(root.clone(), BackendAccess::admin_only());

        for name in ["linked", "suid"] {
            let ino = backend.lookup(ROOT_INODE, name).unwrap().unwrap();
            assert!(backend.open(ino, libc::O_WRONLY).is_err(), "{name}");
            assert!(backend.open(ino, libc::O_RDWR | libc::O_TRUNC).is_err(), "{name}");
            assert!(<LocalFSBackend as StorageBackend>::truncate(&backend, ino, 0).is_err(), "{name}");
            assert!(MetadataStore::replace_file_contents(&backend, ino, b"changed").is_err(), "{name}");
            assert!(backend.open(ino, libc::O_RDONLY).is_ok(), "{name} still reads");
        }
        assert_eq!(std::fs::read(outside.join("target")).unwrap(), b"keep");
        assert_eq!(std::fs::read(root.join("suid")).unwrap(), b"keep");
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    /// SD-56: the mode of a file with another hard link (it may name a file
    /// outside the root, with another owner) or with a set-user-ID bit is
    /// not changed either; the same mode, and anything else about the file,
    /// still goes through. An ordinary file and a directory are changed.
    #[test]
    fn the_mode_of_a_hard_linked_or_set_user_id_file_is_not_changed() {
        use crate::common::metadata::InodeUpdate;
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("rag-localfs-{}", uuid::Uuid::new_v4()));
        let outside = std::env::temp_dir().join(format!("rag-localfs-outside-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("dir")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("target"), b"keep").unwrap();
        std::fs::set_permissions(outside.join("target"), std::fs::Permissions::from_mode(0o660)).unwrap();
        std::fs::hard_link(outside.join("target"), root.join("linked")).unwrap();
        std::fs::write(root.join("suid"), b"keep").unwrap();
        std::fs::set_permissions(root.join("suid"), std::fs::Permissions::from_mode(0o4755)).unwrap();
        std::fs::write(root.join("plain"), b"keep").unwrap();
        std::fs::set_permissions(root.join("plain"), std::fs::Permissions::from_mode(0o644)).unwrap();
        let backend = LocalFSBackend::new(root.clone(), BackendAccess::admin_only());
        let mode_of = |path: std::path::PathBuf| std::fs::metadata(path).unwrap().permissions().mode() & 0o7777;

        let open_up = InodeUpdate { mode: Some(0o777), ..Default::default() };
        for (name, kept) in [("linked", outside.join("target")), ("suid", root.join("suid"))] {
            let ino = backend.lookup(ROOT_INODE, name).unwrap().unwrap();
            let before = mode_of(kept.clone());
            let refused = backend.update_inode(ino, &open_up).unwrap_err();
            let refused = refused.downcast_ref::<std::io::Error>().expect("an I/O error");
            assert_eq!(refused.kind(), std::io::ErrorKind::PermissionDenied, "{name}");
            assert_eq!(mode_of(kept), before, "{name} keeps its mode");
        }

        // What leaves the mode as it is passes, and does not strip a bit.
        let ino = backend.lookup(ROOT_INODE, "suid").unwrap().unwrap();
        let touch = InodeUpdate { ctime: Some(std::time::SystemTime::now()), ..Default::default() };
        assert!(backend.update_inode(ino, &touch).unwrap());
        assert_eq!(mode_of(root.join("suid")), 0o4755);
        let ino = backend.lookup(ROOT_INODE, "linked").unwrap().unwrap();
        assert!(backend.update_inode(ino, &touch).unwrap());
        assert_eq!(mode_of(outside.join("target")), 0o660);

        // Ordinary files and directories are changed as before.
        for (name, to) in [("plain", 0o600), ("dir", 0o700)] {
            let ino = backend.lookup(ROOT_INODE, name).unwrap().unwrap();
            let update = InodeUpdate { mode: Some(to), ..Default::default() };
            assert!(backend.update_inode(ino, &update).unwrap(), "{name}");
            assert_eq!(mode_of(root.join(name)), to, "{name}");
        }
        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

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

    /// SR-18: no name is followed through a symlink, at the end of a path or
    /// above it. A link is listed as a link; opening, truncating, chmod-ing,
    /// replacing or creating over it leave its target alone; a directory
    /// that becomes a link half way is no way out; and callers are not given
    /// a path through one.
    #[test]
    fn a_reader_gets_the_file_opened_not_a_path_to_open_again() {
        use std::os::unix::fs::symlink;
        let base = std::env::temp_dir().join(format!("rag-localfs-open-{}", uuid::Uuid::new_v4()));
        let (root, outside) = (base.join("root"), base.join("outside"));
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(root.join("sub").join("file"), b"inside").unwrap();
        std::fs::write(outside.join("file"), b"root only").unwrap();
        symlink(outside.join("file"), root.join("link")).unwrap();
        let backend = LocalFSBackend::new(root.clone(), BackendAccess::admin_only());
        let sub = backend.lookup(ROOT_INODE, "sub").unwrap().unwrap();
        let file = backend.lookup(sub, "file").unwrap().unwrap();
        let link = backend.lookup(ROOT_INODE, "link").unwrap().unwrap();

        // security-review-2026-10-06.md SR-91: the reader holds the file the
        // backend opened. Swapping the directory on the way for a symlink to
        // the outside after that changes nothing it reads; a path, opened
        // again, would have gone there.
        let readable = crate::storage::local_read::local_read(
            &crate::storage::Storage::empty(),
            &backend,
            None,
            file,
        )
        .expect("a regular file below the root");
        assert!(readable.path().starts_with("/proc/"));
        std::fs::rename(root.join("sub"), base.join("moved")).unwrap();
        symlink(&outside, root.join("sub")).unwrap();
        assert_eq!(std::fs::read(readable.path()).unwrap(), b"inside");
        assert_eq!(std::fs::read(root.join("sub").join("file")).unwrap(), b"root only", "the old path now leads out");
        drop(readable);

        // Not opened at all: a symlink, a directory, a file through the
        // swapped directory.
        assert!(backend.open_local(link).is_none());
        assert!(backend.open_local(ROOT_INODE).is_none());
        assert!(backend.open_local(file).is_none());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn a_symlink_leads_nowhere_outside_the_root() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let base = std::env::temp_dir().join(format!("rag-localfs-links-{}", uuid::Uuid::new_v4()));
        let (root, outside) = (base.join("root"), base.join("outside"));
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("secret.txt"), b"root only").unwrap();
        std::fs::set_permissions(outside.join("secret.txt"), std::fs::Permissions::from_mode(0o600)).unwrap();
        std::fs::write(outside.join("file"), b"outside").unwrap();
        std::fs::write(root.join("sub").join("file"), b"inside").unwrap();
        symlink(outside.join("secret.txt"), root.join("link.txt")).unwrap();
        symlink(&outside, root.join("linkdir")).unwrap();
        symlink(outside.join("new.txt"), root.join("dangling")).unwrap();
        let secret = || std::fs::read(outside.join("secret.txt")).unwrap();
        let backend = LocalFSBackend::new(root.clone(), BackendAccess::admin_only());

        let link = backend.lookup(ROOT_INODE, "link.txt").unwrap().expect("the link is an entry");
        let inode = backend.get_inode(link).unwrap().unwrap();
        assert_eq!(inode.kind, FileKind::Symlink);
        assert_eq!(inode.symlink_target.as_deref(), outside.join("secret.txt").to_str());
        assert_eq!(backend.open(link, libc::O_RDONLY).err(), Some(libc::ELOOP));
        assert!(backend.open(link, libc::O_WRONLY | libc::O_TRUNC).is_err());
        assert!(backend.truncate(link, 0).is_err());
        assert!(StorageBackend::replace_file_contents(&backend, link, b"overwritten").is_err());
        let chmod = crate::common::metadata::InodeUpdate { mode: Some(0o666), ..Default::default() };
        let _ = backend.update_inode(link, &chmod);
        assert_eq!(secret(), b"root only");
        let mode = std::fs::metadata(outside.join("secret.txt")).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "the target's mode");
        assert!(backend.get_local_path(link).is_none());

        let linkdir = backend.lookup(ROOT_INODE, "linkdir").unwrap().unwrap();
        assert!(backend.readdir(linkdir).unwrap().is_empty(), "not listed through the link");
        assert_eq!(backend.lookup(linkdir, "secret.txt").unwrap(), None);
        assert_eq!(backend.get_recursive_size(linkdir).unwrap(), 0);

        // Creating or renaming over a dangling link writes nothing outside.
        let source = base.join("upload");
        std::fs::write(&source, b"upload").unwrap();
        let created = StorageBackend::import_file(&backend, ROOT_INODE, "dangling", &source, 0, 0, 0o644, Acl::default(), None);
        assert!(created.unwrap_err().to_string().contains("already exists"));
        assert!(!outside.join("new.txt").exists());
        std::fs::write(root.join("real.txt"), b"real").unwrap();
        assert!(backend.rename_entry(ROOT_INODE, "real.txt", ROOT_INODE, "dangling").is_err());
        assert!(!outside.join("new.txt").exists());

        // A directory swapped for a link after its file was seen.
        let sub = backend.lookup(ROOT_INODE, "sub").unwrap().unwrap();
        let file = backend.lookup(sub, "file").unwrap().unwrap();
        assert!(backend.get_inode(file).unwrap().is_some());
        std::fs::rename(root.join("sub"), root.join("sub.old")).unwrap();
        symlink(&outside, root.join("sub")).unwrap();
        assert!(backend.get_inode(file).unwrap().is_none());
        assert!(backend.open(file, libc::O_RDWR).is_err());
        assert!(backend.get_local_path(file).is_none());
        let _ = StorageBackend::remove_inode_data(&backend, file);
        assert_eq!(std::fs::read(outside.join("file")).unwrap(), b"outside", "not removed through the link");

        // What is really below the root still works.
        let real = backend.lookup(ROOT_INODE, "real.txt").unwrap().unwrap();
        StorageBackend::replace_file_contents(&backend, real, b"replaced").unwrap();
        assert_eq!(std::fs::read(root.join("real.txt")).unwrap(), b"replaced");
        let mut handle = backend.open(real, libc::O_RDONLY).unwrap();
        let mut text = String::new();
        std::io::Read::read_to_string(&mut handle, &mut text).unwrap();
        assert_eq!(text, "replaced");
        let _ = std::fs::remove_dir_all(&base);
    }
}
