//! A folder of the host as the source of a mount's content
//! (architecture-review-2026-10-16.md 段 S13).
//!
//! The tree keeps the mount's inodes like any other: their names, owners,
//! ACLs and uuids are rows. The host folder holds the bytes and the names as
//! the host sees them, and `Reconciler` (段 S13d) brings what changed there
//! into the tree. Everything here takes a path relative to the mount's root
//! and opens it one component at a time beneath that root, never through a
//! symbolic link: the backend runs as root, and anyone who can make a link
//! in the folder (a host user, another service, a bind mount) could point a
//! name at any file of the host (security-review-2026-10-06.md SR-18).

use crate::common::inode::FileKind;
use crate::storage::local_read::LocalRead;
use std::ffi::{CString, OsStr, OsString};
use std::fs;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::os::unix::io::{AsRawFd, FromRawFd};
use std::path::{Component, Path, PathBuf};
use std::time::SystemTime;

/// The mode bits a change may give a file here: the permissions and the
/// sticky bit, not set-user-ID or set-group-ID.
const SETTABLE_MODE_BITS: u32 = 0o1777;

/// What the host says about one entry of the folder.
#[derive(Debug, Clone, PartialEq)]
pub struct HostEntry {
    pub kind: FileKind,
    pub size: u64,
    /// The permission bits (`st_mode & 0o7777`).
    pub mode: u32,
    pub mtime: SystemTime,
    /// What the host knows the entry by while it lives: `st_dev:st_ino`. A
    /// key seen under another name is the same entry moved.
    pub key: String,
    /// Its content as last written: `size:mtime_ns` (a folder's names: its
    /// mtime). A version that moved is new content (or new names).
    pub version: String,
    pub symlink_target: Option<String>,
}

impl HostEntry {
    fn of(meta: &fs::Metadata, symlink_target: Option<String>) -> Option<Self> {
        let kind = kind_of(meta)?;
        let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        let mtime_ns = meta.mtime() as i128 * 1_000_000_000 + meta.mtime_nsec() as i128;
        let size = if kind == FileKind::File { meta.len() } else { 0 };
        Some(Self {
            kind,
            size,
            mode: meta.mode() & 0o7777,
            mtime,
            key: format!("{}:{}", meta.dev(), meta.ino()),
            version: format!("{size}:{mtime_ns}"),
            symlink_target,
        })
    }
}

/// `None` for a FIFO, a socket or a device: none of them is shown as a
/// file, and a read of a FIFO waited for a writer forever
/// (security-review-fixes-2026-10-07.md SC-11).
fn kind_of(meta: &fs::Metadata) -> Option<FileKind> {
    let kind = meta.file_type();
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

pub struct LocalDir {
    /// The folder, resolved once: the admin may have named it through a
    /// link; nothing below it is followed.
    root: PathBuf,
}

impl LocalDir {
    pub fn new(root: &Path) -> io::Result<Self> {
        let root = root.canonicalize()?;
        if !fs::metadata(&root)?.is_dir() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "a mount's folder is a folder"));
        }
        Ok(Self { root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// `name` (one component) in `dir`, with `flags`; the caller adds
    /// O_NOFOLLOW where a symlink must not be followed.
    fn openat(dir: &fs::File, name: &OsStr, flags: libc::c_int, mode: libc::mode_t) -> io::Result<fs::File> {
        let name = CString::new(name.as_bytes())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a name with a NUL byte"))?;
        // SAFETY: a valid directory descriptor and a NUL-terminated name.
        let fd = unsafe { libc::openat(dir.as_raw_fd(), name.as_ptr(), flags | libc::O_CLOEXEC, mode as libc::c_uint) };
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

    /// The plain names of `rel`; anything else (`..`, a root) is refused.
    fn names(rel: &Path) -> io::Result<Vec<&OsStr>> {
        rel.components()
            .map(|component| match component {
                Component::Normal(name) => Ok(name),
                _ => Err(io::Error::new(io::ErrorKind::InvalidInput, "not a plain name")),
            })
            .collect()
    }

    /// `rel` (the root when empty) opened with `flags`, one component at a
    /// time, without following a symbolic link in any of them: the folders
    /// are opened O_NOFOLLOW | O_DIRECTORY and the last name with O_NOFOLLOW
    /// (with O_PATH, a symlink there is opened as itself). A folder swapped
    /// for a symlink half way is refused at whatever step it is met (SR-18).
    fn open_beneath(&self, rel: &Path, flags: libc::c_int) -> io::Result<fs::File> {
        let names = Self::names(rel)?;
        let root = CString::new(self.root.as_os_str().as_bytes())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a root with a NUL byte"))?;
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

    /// `rel` opened with `flags` if it is a regular file: opened first as
    /// itself (O_PATH, beneath the root), looked at, and opened again
    /// through that descriptor, so what was looked at is what is opened
    /// (SC-11). For writing, a file with other hard links or with the
    /// set-user-ID or set-group-ID bit is refused (SC-46): another link may
    /// name a file outside the root, written here as root, and root's write
    /// leaves those bits on.
    fn open_regular_beneath(&self, rel: &Path, flags: libc::c_int) -> io::Result<fs::File> {
        let handle = self.open_beneath(rel, libc::O_PATH)?;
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
        let through = CString::new(Self::fd_path(&handle).into_os_string().as_bytes())
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a path with a NUL byte"))?;
        // SAFETY: a NUL-terminated path; the descriptor behind it is open.
        let fd = unsafe { libc::open(through.as_ptr(), (flags & !libc::O_CREAT) | libc::O_CLOEXEC) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a descriptor just opened, owned by nobody else.
        Ok(unsafe { fs::File::from_raw_fd(fd) })
    }

    /// Whether root may write the file `meta` describes (SC-46).
    fn may_write(meta: &fs::Metadata) -> io::Result<()> {
        if meta.nlink() > 1 {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "a file with other hard links is not written"));
        }
        if meta.mode() & (libc::S_ISUID | libc::S_ISGID) != 0 {
            return Err(io::Error::new(io::ErrorKind::PermissionDenied, "a set-user-ID or set-group-ID file is not written"));
        }
        Ok(())
    }

    /// The folder holding `rel`, opened beneath the root (O_PATH), and
    /// `rel`'s last name: for the calls that act on a name in a folder
    /// (rename, unlink, create), which then never follow a symlink above it.
    fn parent_beneath(&self, rel: &Path) -> io::Result<(fs::File, OsString)> {
        let names = Self::names(rel)?;
        let Some((last, parents)) = names.split_last() else {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "the root has no parent"));
        };
        let parent: PathBuf = parents.iter().collect();
        let dir = self.open_beneath(&parent, libc::O_PATH | libc::O_DIRECTORY)?;
        Ok((dir, last.to_os_string()))
    }

    /// fsync the folder `dir` refers to (an O_PATH descriptor cannot be
    /// synced itself).
    fn sync_dir(dir: &fs::File) -> io::Result<()> {
        fs::File::open(Self::fd_path(dir))?.sync_all()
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

    /// What the host says about `rel` now; `None` when it is not there or
    /// is not a file, a folder or a symlink.
    pub fn stat(&self, rel: &Path) -> io::Result<Option<HostEntry>> {
        let handle = match self.open_beneath(rel, libc::O_PATH) {
            Ok(handle) => handle,
            Err(error) if matches!(error.raw_os_error(), Some(libc::ENOENT) | Some(libc::ENOTDIR)) => return Ok(None),
            Err(error) => return Err(error),
        };
        // fstat of the O_PATH descriptor: the entry itself, a symlink as
        // the link (the /proc path would stat the descriptor's own link).
        let meta = handle.metadata()?;
        let target = meta.file_type().is_symlink().then(|| Self::symlink_target(&handle)).flatten();
        Ok(HostEntry::of(&meta, target))
    }

    /// The entries of the folder `rel`, by name. Names that cannot be names
    /// in the tree (not UTF-8, or refused by `validate_component_name`) and
    /// FIFOs, sockets and devices are left out.
    pub fn list(&self, rel: &Path) -> io::Result<Vec<(String, HostEntry)>> {
        let dir = self.open_beneath(rel, libc::O_RDONLY | libc::O_DIRECTORY)?;
        let mut entries = Vec::new();
        for entry in fs::read_dir(Self::fd_path(&dir))? {
            let entry = entry?;
            let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            if crate::common::names::validate_component_name(&name).is_err() {
                continue;
            }
            let Ok(handle) = Self::openat(&dir, OsStr::new(&name), libc::O_PATH | libc::O_NOFOLLOW, 0) else {
                continue;
            };
            let Ok(meta) = handle.metadata() else {
                continue;
            };
            let target = meta.file_type().is_symlink().then(|| Self::symlink_target(&handle)).flatten();
            if let Some(host) = HostEntry::of(&meta, target) {
                entries.push((name, host));
            }
        }
        entries.sort_by(|a, b| a.0.cmp(&b.0));
        Ok(entries)
    }

    /// The regular file `rel` for reading, opened once (SR-91).
    pub fn read(&self, rel: &Path) -> io::Result<LocalRead> {
        Ok(LocalRead::held(self.open_regular_beneath(rel, libc::O_RDONLY)?))
    }

    /// The regular file `rel` opened with the access and truncation of
    /// `flags`, for a handle of the mount (FUSE, SMB). Only a regular file,
    /// and not one written as root through another hard link.
    pub fn open(&self, rel: &Path, flags: libc::c_int) -> io::Result<fs::File> {
        let passed = flags & (libc::O_ACCMODE | libc::O_APPEND | libc::O_TRUNC);
        self.open_regular_beneath(rel, passed)
    }

    /// Make the file `rel` (its name must be free; a dangling symlink there
    /// counts as taken) with the bytes of `source`, or empty. The copy is
    /// held to the free-space floor of the disk under the folder, before the
    /// name is made (security-review-2026-10-12.md SE-59).
    pub fn create_file(&self, rel: &Path, source: Option<&Path>, mode: u32) -> io::Result<HostEntry> {
        let (dir, name) = self.parent_beneath(rel)?;
        let size = match source {
            Some(source) => fs::metadata(source)?.len(),
            None => 0,
        };
        let _reserved = crate::common::disk_floor::admit_server_write(self.root.clone(), size)
            .map_err(|full| io::Error::new(io::ErrorKind::StorageFull, full.to_string()))?;
        let mut file = Self::openat(&dir, &name, libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW, mode & 0o777)?;
        if let Some(source) = source {
            io::copy(&mut fs::File::open(source)?, &mut file)?;
        }
        file.set_permissions(fs::Permissions::from_mode(mode & SETTABLE_MODE_BITS))?;
        file.sync_all()?;
        Self::sync_dir(&dir)?;
        self.made(rel)
    }

    /// New contents for the file `rel`: staged beside it and renamed into
    /// place, keeping its mode and owner (PA-30), copied from `source`
    /// rather than held in memory (PA-46).
    pub fn replace(&self, rel: &Path, source: &Path) -> io::Result<HostEntry> {
        let current = self.open_regular_beneath(rel, libc::O_RDONLY)?;
        Self::may_write(&current.metadata()?)?;
        let (dir, name) = self.parent_beneath(rel)?;
        crate::storage::durable::replace_user_file_from_file(&Self::fd_path(&dir).join(name), source)?;
        self.made(rel)
    }

    /// Make the folder `rel`.
    pub fn mkdir(&self, rel: &Path, mode: u32) -> io::Result<HostEntry> {
        let (dir, name) = self.parent_beneath(rel)?;
        fs::create_dir(Self::fd_path(&dir).join(&name))?;
        if let Ok(made) = Self::openat(&dir, &name, libc::O_PATH | libc::O_DIRECTORY | libc::O_NOFOLLOW, 0) {
            let _ = fs::set_permissions(Self::fd_path(&made), fs::Permissions::from_mode(mode & SETTABLE_MODE_BITS));
        }
        self.made(rel)
    }

    /// Take the name `rel` away: a file, a symlink (not what it points at) or
    /// an empty folder (`ENOTEMPTY` otherwise). Through the parent's
    /// descriptor, so a folder above swapped for a symlink cannot send the
    /// removal elsewhere (SR-18).
    pub fn remove(&self, rel: &Path) -> io::Result<()> {
        let (dir, name) = self.parent_beneath(rel)?;
        let entry = Self::fd_path(&dir).join(&name);
        match fs::symlink_metadata(&entry) {
            Ok(meta) if meta.is_dir() => fs::remove_dir(&entry),
            Ok(_) => fs::remove_file(&entry),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(error) => Err(error),
        }
    }

    /// Move `from` to `to`, in folders opened beneath the root. Without
    /// `replace`, a taken name is an error (`RENAME_NOREPLACE`); with it the
    /// kernel replaces a file or an empty folder in the same step and refuses
    /// a folder that has entries (`ENOTEMPTY`).
    pub fn rename(&self, from: &Path, to: &Path, replace: bool) -> io::Result<()> {
        let (from_dir, from_name) = self.parent_beneath(from)?;
        let (to_dir, to_name) = self.parent_beneath(to)?;
        let (old, new) = (
            CString::new(from_name.as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?,
            CString::new(to_name.as_bytes()).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?,
        );
        let flags = if replace { 0 } else { libc::RENAME_NOREPLACE };
        // SAFETY: valid directory descriptors and NUL-terminated names.
        let renamed = unsafe { libc::renameat2(from_dir.as_raw_fd(), old.as_ptr(), to_dir.as_raw_fd(), new.as_ptr(), flags) };
        if renamed != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Cut or lengthen the regular file `rel` (not through a symlink, and
    /// only one root may write: SC-11, SC-46).
    pub fn truncate(&self, rel: &Path, size: u64) -> io::Result<()> {
        self.open_regular_beneath(rel, libc::O_WRONLY)?.set_len(size)
    }

    /// Blocks, free blocks, blocks free to users, and the block size of the
    /// disk under the folder.
    pub fn statfs(&self) -> (u64, u64, u64, u32) {
        let Ok(path) = CString::new(self.root.as_os_str().as_bytes()) else {
            return (0, 0, 0, 4096);
        };
        // SAFETY: zeroed is a valid statvfs; the call fills it.
        let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
        // SAFETY: a NUL-terminated path and a statvfs to fill.
        if unsafe { libc::statvfs(path.as_ptr(), &mut stat) } != 0 {
            return (0, 0, 0, 4096);
        }
        (stat.f_blocks, stat.f_bfree, stat.f_bavail, stat.f_frsize as u32)
    }

    fn made(&self, rel: &Path) -> io::Result<HostEntry> {
        self.stat(rel)?
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "the entry just made is gone"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A host folder with `a` (a file "a"), `full/` (with `full/x`) and
    /// `empty/`.
    fn folder() -> (LocalDir, PathBuf) {
        let root = std::env::temp_dir().join(format!("rag-localdir-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(root.join("full")).unwrap();
        fs::create_dir_all(root.join("empty")).unwrap();
        fs::write(root.join("a"), "a").unwrap();
        fs::write(root.join("full/x"), "x").unwrap();
        (LocalDir::new(&root).unwrap(), root)
    }

    #[test]
    fn the_folder_is_listed_with_keys_and_versions() {
        let (dir, root) = folder();
        let names: Vec<String> = dir.list(Path::new("")).unwrap().into_iter().map(|(name, _)| name).collect();
        assert_eq!(names, vec!["a", "empty", "full"]);
        let a = dir.stat(Path::new("a")).unwrap().unwrap();
        assert_eq!((a.kind.clone(), a.size), (FileKind::File, 1));
        let meta = fs::metadata(root.join("a")).unwrap();
        assert_eq!(a.key, format!("{}:{}", meta.dev(), meta.ino()));
        fs::write(root.join("a"), "longer").unwrap();
        let after = dir.stat(Path::new("a")).unwrap().unwrap();
        assert_eq!(after.key, a.key, "the same entry");
        assert_ne!(after.version, a.version, "new content");
        assert_eq!(dir.stat(Path::new("gone")).unwrap(), None);
        let _ = fs::remove_dir_all(root);
    }

    /// SC-11: a FIFO is neither listed nor opened (a read waited for a writer
    /// forever).
    #[test]
    fn a_fifo_is_neither_listed_nor_opened() {
        let (dir, root) = folder();
        let fifo = CString::new(root.join("pipe").as_os_str().as_bytes()).unwrap();
        // SAFETY: a NUL-terminated path.
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o644) }, 0);
        assert!(!dir.list(Path::new("")).unwrap().iter().any(|(name, _)| name == "pipe"));
        assert_eq!(dir.stat(Path::new("pipe")).unwrap(), None);
        assert_eq!(dir.read(Path::new("pipe")).unwrap_err().raw_os_error(), Some(libc::ENXIO));
        let _ = fs::remove_dir_all(root);
    }

    /// SR-18: a symlink in the folder leads nowhere: not read, not written,
    /// not listed as what it points at, and a folder replaced by a link is
    /// not gone through.
    #[test]
    fn a_symlink_leads_nowhere_outside_the_root() {
        let (dir, root) = folder();
        let outside = std::env::temp_dir().join(format!("rag-outside-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secret"), "root only").unwrap();
        std::os::unix::fs::symlink(outside.join("secret"), root.join("link")).unwrap();
        std::os::unix::fs::symlink(&outside, root.join("linked-dir")).unwrap();
        let link = dir.stat(Path::new("link")).unwrap().unwrap();
        assert_eq!(link.kind, FileKind::Symlink);
        assert!(dir.read(Path::new("link")).is_err());
        assert!(dir.truncate(Path::new("link"), 0).is_err());
        assert!(dir.read(Path::new("linked-dir/secret")).is_err());
        assert!(dir.create_file(Path::new("linked-dir/new"), None, 0o644).is_err());
        assert!(dir.create_file(Path::new("link"), None, 0o644).is_err(), "a taken name, dangling or not");
        assert_eq!(fs::read_to_string(outside.join("secret")).unwrap(), "root only");
        assert!(dir.read(Path::new("../outside")).is_err());
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(outside);
    }

    /// SC-46: a file with another hard link, or with set-user-ID, is not
    /// written; reading it is fine.
    #[test]
    fn a_hard_linked_or_set_user_id_file_is_not_written() {
        let (dir, root) = folder();
        fs::hard_link(root.join("a"), root.join("a2")).unwrap();
        let source = root.join("full/x");
        assert!(dir.truncate(Path::new("a"), 0).is_err());
        assert!(dir.replace(Path::new("a"), &source).is_err());
        assert!(dir.open(Path::new("a"), libc::O_WRONLY).is_err());
        assert!(dir.read(Path::new("a")).is_ok());
        fs::write(root.join("suid"), "s").unwrap();
        fs::set_permissions(root.join("suid"), fs::Permissions::from_mode(0o4755)).unwrap();
        assert!(dir.replace(Path::new("suid"), &source).is_err());
        assert_eq!(fs::read_to_string(root.join("a")).unwrap(), "a");
        let _ = fs::remove_dir_all(root);
    }

    /// SE-59: a copy into the folder is held to the free-space floor of the
    /// disk under it, and makes no name when it is refused.
    #[test]
    fn a_copy_keeps_the_free_space_floor() {
        let (dir, root) = folder();
        let _floor = crate::common::disk_floor::FloorUnderForTest::set(dir.root(), 1 << 60);
        let refused = dir.create_file(Path::new("copy"), Some(&root.join("a")), 0o644).unwrap_err();
        assert_eq!(refused.kind(), io::ErrorKind::StorageFull);
        assert!(!root.join("copy").exists(), "no name was made");
        let _ = fs::remove_dir_all(root);
    }

    /// SR-91: a reader gets the file opened, not a path to open again: the
    /// file moved away after it is handed out is still what is read.
    #[test]
    fn a_reader_gets_the_file_opened_not_a_path_to_open_again() {
        let (dir, root) = folder();
        let read = dir.read(Path::new("a")).unwrap();
        fs::rename(root.join("a"), root.join("moved")).unwrap();
        fs::write(root.join("a"), "someone else's").unwrap();
        assert_eq!(fs::read_to_string(read.path()).unwrap(), "a");
        let _ = fs::remove_dir_all(root);
    }

    /// Making, replacing, renaming and removing names, as the tree asks.
    #[test]
    fn names_and_contents_change_as_asked() {
        let (dir, root) = folder();
        let source = root.join("full/x");
        let made = dir.create_file(Path::new("full/new"), Some(&source), 0o640).unwrap();
        assert_eq!((made.kind.clone(), made.size), (FileKind::File, 1));
        assert_eq!(fs::metadata(root.join("full/new")).unwrap().mode() & 0o777, 0o640);
        assert_eq!(dir.create_file(Path::new("full/new"), None, 0o644).unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        fs::write(root.join("bigger"), "bigger").unwrap();
        let replaced = dir.replace(Path::new("full/new"), &root.join("bigger")).unwrap();
        // Staged and renamed into place: a new entry of the host, which the
        // tree records as the same file.
        assert_eq!(replaced.size, 6);
        assert_ne!(replaced.key, made.key);
        dir.mkdir(Path::new("empty/sub"), 0o755).unwrap();
        assert_eq!(dir.remove(Path::new("full")).unwrap_err().raw_os_error(), Some(libc::ENOTEMPTY));
        dir.rename(Path::new("full/new"), Path::new("empty/sub/new"), false).unwrap();
        assert_eq!(dir.rename(Path::new("a"), Path::new("empty/sub/new"), false).unwrap_err().raw_os_error(), Some(libc::EEXIST));
        dir.rename(Path::new("a"), Path::new("empty/sub/new"), true).unwrap();
        assert_eq!(fs::read_to_string(root.join("empty/sub/new")).unwrap(), "a");
        dir.remove(Path::new("empty/sub/new")).unwrap();
        dir.remove(Path::new("empty/sub")).unwrap();
        assert!(!root.join("empty/sub").exists());
        let _ = fs::remove_dir_all(root);
    }
}
