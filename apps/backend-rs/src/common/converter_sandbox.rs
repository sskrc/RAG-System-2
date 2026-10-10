//! What a converter that the backend starts sees of the host
//! (security-review-2026-10-10.md SD-15, SD-21, SD-61).
//!
//! The backend runs as root with no mount namespace of its own: the FUSE
//! mount it makes has to be seen by everyone. Its converters (ffmpeg,
//! ImageMagick, exiftool, ...) are started from it, ran in that same mount
//! namespace, and a converter that a crafted file took over saw all of it:
//!
//! - the FUSE mount, where an ACL's `*` speaks for the app's users and, once
//!   the converter's uid counted as one, for the converter too (SD-15);
//! - the data directory and the storage the admin set, whose modes are
//!   whatever the host's are;
//! - `/tmp`, `/var/tmp` and `/dev/shm`, which anyone may write, whose files
//!   outlive the uid (the next converter given it reads them), and whose
//!   tmpfs pages stay charged to the converters' cgroup (SD-21).
//!
//! So a converter starts in a mount namespace of its own ([`MountPlan`]): the
//! mounts stay private, the places above are covered by an empty read-only
//! tmpfs (a file, by `/dev/null`), and `/tmp`, `/var/tmp` and `/dev/shm` are
//! its workspace, which is removed when it is done. `rag-convert@.service`
//! does the same with `TemporaryFileSystem=` and `PrivateTmp=`; this is the
//! backend's half of it.
//!
//! The converters also lose the system calls that make a new user namespace,
//! and the ones the kernel's recent holes came through ([`seccomp`], SD-61).

use crate::common::config::{BackendConfig, Config};
use std::ffi::{CStr, CString};
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};

/// What is covered for the converters: directories (by an empty tmpfs) and
/// files (by `/dev/null`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Hidden {
    pub dirs: Vec<PathBuf>,
    pub files: Vec<PathBuf>,
}

static HIDDEN: RwLock<Hidden> = RwLock::new(Hidden { dirs: Vec::new(), files: Vec::new() });

/// The places a converter writes in as if they were the host's: its
/// workspace is bound over each.
const SCRATCH_PLACES: [&CStr; 3] = [c"/tmp", c"/var/tmp", c"/dev/shm"];

/// What a converter needs, and so what may not be covered, nor any directory
/// that holds one: the programs and their libraries, the workspaces, the
/// devices.
const NEEDED: &[&str] = &[
    "/opt/rag-system",
    "/usr",
    "/etc",
    "/bin",
    "/sbin",
    "/lib",
    "/lib32",
    "/lib64",
    "/libx32",
    "/proc",
    "/sys",
    "/dev",
    "/run",
    "/tmp",
    "/var/tmp",
    "/var/lib/rag-convert",
];

/// Whether `path` may be covered: a plain absolute path that is not `/` and
/// is not, holds or lies in anything a converter needs (`NEEDED`, and
/// `workspace`, where it runs).
fn may_cover(path: &Path, workspace: Option<&Path>) -> bool {
    use std::path::Component;
    if !path.is_absolute() || path.components().any(|part| matches!(part, Component::ParentDir | Component::CurDir)) {
        return false;
    }
    if path.components().count() <= 1 {
        return false;
    }
    // Neither one of those, nor above it (it would cover it), nor below it
    // (a part of what the converter runs from).
    let overlaps = |needed: &Path| needed.starts_with(path) || path.starts_with(needed);
    !NEEDED.iter().any(|needed| overlaps(Path::new(needed))) && !workspace.is_some_and(overlaps)
}

/// The paths to cover, for this configuration: the data directory, the FUSE
/// mount (its parent when that can go, else the mount point itself) and what
/// the admin put outside the data directory: the fs backends' directories,
/// the objects' pools and databases, the Google caches, the settings DB.
pub(crate) fn hidden_for(
    mount_point: &str,
    data_dir: Option<&Path>,
    backends: &[BackendConfig],
    config_db: Option<&Path>,
) -> Hidden {
    let mut hidden = Hidden::default();
    let mut dir = |path: &str| {
        let path = PathBuf::from(path.trim());
        if may_cover(&path, None) && !hidden.dirs.contains(&path) {
            hidden.dirs.push(path);
        }
    };
    let mount_point = mount_point.trim().trim_end_matches('/');
    if !mount_point.is_empty() {
        let mount_parent = Path::new(mount_point).parent().map(Path::to_path_buf);
        match mount_parent {
            Some(parent) if may_cover(&parent, None) => dir(&parent.to_string_lossy()),
            // Its parent holds something a converter needs (or is `/`): the
            // mount point alone.
            _ => dir(mount_point),
        }
    }
    if let Some(data) = data_dir {
        dir(&data.to_string_lossy());
    }
    let mut file = Vec::new();
    for backend in backends {
        for path in [&backend.path, &backend.google_cache_dir].into_iter().flatten() {
            dir(path);
        }
        for pool in backend.storage_pools.iter().flatten() {
            dir(&pool.path);
        }
        if let Some(database) = &backend.db_connection {
            file.push(PathBuf::from(database.trim()));
        }
    }
    if let Some(database) = config_db {
        file.push(database.to_path_buf());
        if let Some(parent) = database.parent() {
            file.push(parent.join("runtime_metadata.db"));
        }
    }
    for database in file {
        if !database.is_absolute() {
            continue;
        }
        let name = database.as_os_str().to_string_lossy().to_string();
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let path = PathBuf::from(format!("{name}{suffix}"));
            if !hidden.files.contains(&path) {
                hidden.files.push(path);
            }
        }
    }
    // The parents first: a path under one that is covered is not reached.
    hidden.dirs.sort_by_key(|path| path.components().count());
    hidden
}

/// Cover what `config` names from the converters from now on: called when the
/// backend has its configuration, and again whenever the admin saves it.
pub fn hide_from_converters(config: &Config) {
    let data_dir = crate::common::env::env_path("RAG_DATA_DIR");
    let config_db = crate::common::env::env_path("FS_SYSTEM_CONFIG_DB");
    let hidden = hidden_for(
        &config.mount_point,
        data_dir.as_deref(),
        config.backends.as_deref().unwrap_or_default(),
        config_db.as_deref(),
    );
    if let Ok(mut now) = HIDDEN.write() {
        *now = hidden;
    }
}

#[cfg(test)]
thread_local! {
    /// A test's own view: what is covered, and where the workspace goes. Not
    /// a process-wide setting, since the tests run side by side. Without one,
    /// a test's converters are not given a mount namespace.
    static TEST_VIEW: std::cell::RefCell<Option<(Hidden, Vec<PathBuf>)>> = const { std::cell::RefCell::new(None) };
}

/// Run `body` with converters started on this thread covering `hidden` and
/// binding their workspace over `places`.
#[cfg(test)]
pub(crate) fn with_test_view<T>(hidden: Hidden, places: Vec<PathBuf>, body: impl FnOnce() -> T) -> T {
    TEST_VIEW.with(|view| *view.borrow_mut() = Some((hidden, places)));
    let result = body();
    TEST_VIEW.with(|view| *view.borrow_mut() = None);
    result
}

/// Whether this process may make a mount namespace (root with CAP_SYS_ADMIN):
/// tried once, on a thread of its own, which `unshare` moves alone. When not,
/// the converters run in the backend's mounts, and the first failure is
/// logged: the same as the empty network (SC-13).
fn mount_namespaces_work() -> bool {
    static WORK: OnceLock<bool> = OnceLock::new();
    *WORK.get_or_init(|| {
        let tried = std::thread::spawn(|| {
            // SAFETY: unshare takes a flag and touches no memory.
            if unsafe { libc::unshare(libc::CLONE_NEWNS) } == -1 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        })
        .join()
        .unwrap_or_else(|_| Err(io::Error::other("the thread trying it panicked")));
        if let Err(error) = &tried {
            tracing::error!(%error, "a mount namespace for the converters cannot be made; they run in the backend's mounts, where /mnt/rag, the data directory and /tmp show");
        }
        tried.is_ok()
    })
}

/// What is covered and where the workspace goes, for the converter being
/// made: the backend's (set by [`hide_from_converters`]), or a test's own.
fn current_view() -> Option<(Hidden, Vec<PathBuf>)> {
    #[cfg(test)]
    {
        TEST_VIEW.with(|view| view.borrow().clone())
    }
    #[cfg(not(test))]
    {
        Some((HIDDEN.read().ok()?.clone(), scratch_places()))
    }
}

/// [`SCRATCH_PLACES`] as paths.
pub(crate) fn scratch_places() -> Vec<PathBuf> {
    SCRATCH_PLACES.iter().map(|place| PathBuf::from(std::ffi::OsStr::from_bytes(place.to_bytes()))).collect()
}

/// What the child does about mounts, worked out before the fork (the child
/// may make system calls only).
pub(crate) struct MountPlan {
    cover_dirs: Vec<CString>,
    cover_files: Vec<CString>,
    workspace: CString,
    places: Vec<CString>,
}

impl MountPlan {
    /// The plan for a converter in `workspace`, or `None` where there is no
    /// mount namespace to make.
    pub(crate) fn for_workspace(workspace: &Path) -> Option<MountPlan> {
        let (hidden, places) = current_view()?;
        if !mount_namespaces_work() {
            return None;
        }
        let cstring = |path: &Path| CString::new(path.as_os_str().as_bytes()).ok();
        Some(MountPlan {
            cover_dirs: hidden.dirs.iter().filter(|dir| may_cover(dir, Some(workspace))).filter_map(|dir| cstring(dir)).collect(),
            cover_files: hidden.files.iter().filter_map(|file| cstring(file)).collect(),
            workspace: cstring(workspace)?,
            places: places.iter().filter_map(|place| cstring(place)).collect(),
        })
    }

    /// In the child, still root, before the identity is dropped: a mount
    /// namespace of its own with nothing shared back, what is hidden covered,
    /// the workspace over the scratch places. System calls only.
    pub(crate) fn enter(&self) -> io::Result<()> {
        let check = |result: libc::c_int| if result == -1 { Err(io::Error::last_os_error()) } else { Ok(()) };
        // A path that is not there (or not what it was when the plan was
        // made) is not an error: there is nothing to cover.
        let absent = |error: &io::Error| matches!(error.raw_os_error(), Some(libc::ENOENT) | Some(libc::ENOTDIR));
        // SAFETY: unshare takes a flag; mount reads the NUL-terminated
        // strings given, which live as long as the plan.
        unsafe {
            check(libc::unshare(libc::CLONE_NEWNS))?;
            check(libc::mount(std::ptr::null(), c"/".as_ptr(), std::ptr::null(), libc::MS_REC | libc::MS_PRIVATE, std::ptr::null()))?;
            for dir in &self.cover_dirs {
                let covered = check(libc::mount(
                    c"tmpfs".as_ptr(),
                    dir.as_ptr(),
                    c"tmpfs".as_ptr(),
                    libc::MS_NOSUID | libc::MS_NODEV | libc::MS_NOEXEC | libc::MS_RDONLY,
                    c"mode=0555,size=4k,nr_inodes=2".as_ptr().cast(),
                ));
                if let Err(error) = covered {
                    if !absent(&error) {
                        return Err(error);
                    }
                }
            }
            for file in &self.cover_files {
                let covered = check(libc::mount(c"/dev/null".as_ptr(), file.as_ptr(), std::ptr::null(), libc::MS_BIND, std::ptr::null()));
                if let Err(error) = covered {
                    if !absent(&error) {
                        return Err(error);
                    }
                }
            }
            // The first place is bound from the workspace's path, the rest
            // from that place: once it is bound, the workspace's own path
            // may be under it, and no longer lead anywhere.
            let mut source = self.workspace.as_ptr();
            for place in &self.places {
                match check(libc::mount(source, place.as_ptr(), std::ptr::null(), libc::MS_BIND, std::ptr::null())) {
                    Ok(()) => source = place.as_ptr(),
                    Err(error) if absent(&error) => {}
                    Err(error) => return Err(error),
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn backends(json: serde_json::Value) -> Vec<BackendConfig> {
        serde_json::from_value(json).unwrap()
    }

    /// What the admin put outside the data directory is covered too: an fs
    /// backend's directory, an object backend's pools and database (with the
    /// files SQLite keeps beside it), a Google cache, the settings DB.
    #[test]
    fn the_storage_the_admin_set_is_covered() {
        let backends = backends(serde_json::json!([
            {"name": "files", "backend_type": "fs", "path": "/srv/files"},
            {"name": "objects", "backend_type": "object", "db_connection": "/srv/objects/meta.db",
             "storage_pools": [{"path": "/srv/pool-a", "group": "a"}, {"path": "/srv/pool-b", "group": "b"}]},
            {"name": "drive", "backend_type": "gdrive", "google_cache_dir": "/srv/drive-cache"},
            {"name": "inside the system", "backend_type": "fs", "path": "/usr/share/docs"},
            {"name": "relative", "backend_type": "fs", "path": "relative/dir"},
        ]));
        let hidden = hidden_for("/mnt/rag", Some(Path::new("/srv/rag-data")), &backends, Some(Path::new("/etc/rag/settings.db")));
        let dirs: Vec<&str> = hidden.dirs.iter().map(|dir| dir.to_str().unwrap()).collect();
        assert_eq!(dirs[0], "/mnt", "the parents come first: {dirs:?}");
        for expected in ["/srv/rag-data", "/srv/files", "/srv/pool-a", "/srv/pool-b", "/srv/drive-cache"] {
            assert!(dirs.contains(&expected), "{expected} in {dirs:?}");
        }
        assert!(!dirs.contains(&"/usr/share/docs") && !dirs.contains(&"relative/dir"), "{dirs:?}");
        let files: Vec<&str> = hidden.files.iter().map(|file| file.to_str().unwrap()).collect();
        for expected in [
            "/srv/objects/meta.db",
            "/srv/objects/meta.db-wal",
            "/srv/objects/meta.db-shm",
            "/srv/objects/meta.db-journal",
            "/etc/rag/settings.db",
            "/etc/rag/settings.db-wal",
            "/etc/rag/runtime_metadata.db",
            "/etc/rag/runtime_metadata.db-shm",
        ] {
            assert!(files.contains(&expected), "{expected} in {files:?}");
        }
    }

    /// The workspace's own directory is never covered, whatever is asked.
    #[test]
    fn the_workspace_is_never_covered() {
        assert!(!may_cover(Path::new("/var/lib"), Some(Path::new("/var/lib/rag-convert/rag-convert-1"))));
        assert!(!may_cover(Path::new("/var/lib/rag-convert"), Some(Path::new("/var/lib/rag-convert/rag-convert-1"))));
        assert!(may_cover(Path::new("/srv/data"), Some(Path::new("/var/lib/rag-convert/rag-convert-1"))));
        assert!(!may_cover(Path::new("/srv/../usr"), None));
        assert!(!may_cover(Path::new("/"), None));
    }
}
