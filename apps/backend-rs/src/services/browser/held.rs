//! Work in a folder this process holds open, by name relative to its descriptor: what the browser's
//! home is worked in by (`uploads`, `downloads`). The home is the browser's own, so a path in it may
//! lead anywhere by the time it is used; a name in a folder held open, never followed when it is a
//! link, stays in the folder.

use std::ffi::{CStr, CString, OsStr};
use std::fs::File;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

const DIR_FLAGS: libc::c_int = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_NONBLOCK;

/// How many names of a folder are listed at once while it is emptied: a folder of millions is gone
/// through in turns, not held whole.
const NAMES_AT_ONCE: usize = 4096;

fn c_name(name: &OsStr) -> io::Result<CString> {
    CString::new(name.as_bytes()).map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "a name with a NUL byte"))
}

/// `name` opened in `dir` (or from here, when none) with `flags`.
pub(super) fn open_at(dir: Option<&File>, name: impl AsRef<OsStr>, flags: libc::c_int, mode: libc::mode_t) -> io::Result<File> {
    let name = c_name(name.as_ref())?;
    let base = dir.map_or(libc::AT_FDCWD, AsRawFd::as_raw_fd);
    // SAFETY: a valid directory descriptor (or AT_FDCWD) and a NUL-terminated name.
    let fd = unsafe { libc::openat(base, name.as_ptr(), flags | libc::O_CLOEXEC, mode as libc::c_uint) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a descriptor just opened, owned by nobody else.
    Ok(unsafe { File::from_raw_fd(fd) })
}

/// The folder at `path`, held open (not a link's).
pub(super) fn hold(path: &Path) -> io::Result<File> {
    open_at(None, path, DIR_FLAGS, 0)
}

/// The folder `name` of `dir`, held open (not a link's).
pub(super) fn hold_in(dir: &File, name: impl AsRef<OsStr>) -> io::Result<File> {
    open_at(Some(dir), name, DIR_FLAGS, 0)
}

/// A new folder `name` in `dir` with exactly `mode` (the backend's umask is 0077), held open.
pub(super) fn make_dir_at(dir: &File, name: &str, mode: u32) -> io::Result<File> {
    use std::os::unix::fs::PermissionsExt;
    let wanted = c_name(OsStr::new(name))?;
    // SAFETY: a valid directory descriptor and a NUL-terminated name.
    if unsafe { libc::mkdirat(dir.as_raw_fd(), wanted.as_ptr(), 0o700) } < 0 {
        return Err(io::Error::last_os_error());
    }
    let made = hold_in(dir, name)?;
    made.set_permissions(std::fs::Permissions::from_mode(mode))?;
    Ok(made)
}

/// `name` removed from `dir`: a file, or a link itself; an empty folder with `AT_REMOVEDIR`.
pub(super) fn unlink_at(dir: &File, name: impl AsRef<OsStr>, flags: libc::c_int) -> io::Result<()> {
    let name = c_name(name.as_ref())?;
    // SAFETY: a valid directory descriptor and a NUL-terminated name.
    if unsafe { libc::unlinkat(dir.as_raw_fd(), name.as_ptr(), flags) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// The first names in the folder `dir` holds open. Read through its descriptor: `/proc/self/fd` leads
/// to the folder itself, wherever its name has gone.
fn some_names(dir: &File) -> io::Result<Vec<CString>> {
    let mut names = Vec::new();
    for entry in std::fs::read_dir(format!("/proc/self/fd/{}", dir.as_raw_fd()))?.take(NAMES_AT_ONCE) {
        names.push(c_name(&entry?.file_name())?);
    }
    Ok(names)
}

fn missing_is_fine(result: io::Result<()>) -> io::Result<()> {
    match result {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

/// Whether `name` in `dir` went as a file or a link (false: it is a folder).
fn file_gone(dir: &File, name: &CStr) -> io::Result<bool> {
    match unlink_at(dir, OsStr::from_bytes(name.to_bytes()), 0) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(true),
        // Linux says EISDIR of a folder, POSIX EPERM.
        Err(error) if matches!(error.raw_os_error(), Some(libc::EISDIR | libc::EPERM)) => Ok(false),
        Err(error) => Err(error),
    }
}

/// Everything in the folder `dir` holds open, removed. The tree is the browser's making, so it is not
/// walked down: a folder found in it is emptied into `dir` itself (its files removed, its folders moved
/// up under names of ours) and removed, until none is left. However deep the tree is, two folders are
/// open and nothing recurses (`std::fs::remove_dir_all` runs out of stack in a deep enough one), and
/// every step is on a name in a folder held open, so a folder swapped for a link leads nowhere.
pub(super) fn empty(dir: &File) -> io::Result<()> {
    loop {
        let names = some_names(dir)?;
        if names.is_empty() {
            return Ok(());
        }
        for name in names {
            if file_gone(dir, &name)? {
                continue;
            }
            let shown = OsStr::from_bytes(name.to_bytes());
            let inner = match hold_in(dir, shown) {
                Ok(inner) => inner,
                Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error),
            };
            loop {
                let below = some_names(&inner)?;
                if below.is_empty() {
                    break;
                }
                for child in below {
                    if file_gone(&inner, &child)? {
                        continue;
                    }
                    let up = c_name(OsStr::new(&format!("up-{}", uuid::Uuid::new_v4().simple())))?;
                    // SAFETY: two valid directory descriptors and NUL-terminated names.
                    let moved = unsafe { libc::renameat(inner.as_raw_fd(), child.as_ptr(), dir.as_raw_fd(), up.as_ptr()) };
                    if moved < 0 {
                        missing_is_fine(Err(io::Error::last_os_error()))?;
                    }
                }
            }
            missing_is_fine(unlink_at(dir, shown, libc::AT_REMOVEDIR))?;
        }
    }
}

/// `name` removed from `dir` with everything in it, whatever it is (nothing there is fine).
pub(super) fn remove_tree_at(dir: &File, name: &str) -> io::Result<()> {
    if file_gone(dir, &c_name(OsStr::new(name))?)? {
        return Ok(());
    }
    empty(&hold_in(dir, name)?)?;
    missing_is_fine(unlink_at(dir, name, libc::AT_REMOVEDIR))
}

#[cfg(test)]
pub(super) fn temp(what: &str) -> std::path::PathBuf {
    let base = std::env::var_os("HOME").map(std::path::PathBuf::from).unwrap_or_else(std::env::temp_dir).join("claude-tmp");
    let dir = base.join(format!("rag-{what}-test-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tree with links out of it goes whole, and what the links lead to stays.
    #[test]
    fn a_tree_is_removed_and_what_its_links_lead_to_stays() {
        let root = temp("held");
        let outside = root.join("outside");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("kept"), "x").unwrap();
        let tree = root.join("tree");
        std::fs::create_dir_all(tree.join("a/b/c")).unwrap();
        std::fs::write(tree.join("a/b/file"), "x").unwrap();
        std::os::unix::fs::symlink(&outside, tree.join("a/b/link")).unwrap();
        std::os::unix::fs::symlink(&outside, tree.join("link")).unwrap();
        let held = hold(&root).unwrap();
        remove_tree_at(&held, "tree").unwrap();
        assert!(!tree.exists());
        assert!(outside.join("kept").exists(), "a link is removed, not followed");
        remove_tree_at(&held, "tree").unwrap();
        // A link in the place of the tree goes itself.
        std::os::unix::fs::symlink(&outside, &tree).unwrap();
        remove_tree_at(&held, "tree").unwrap();
        assert!(std::fs::symlink_metadata(&tree).is_err() && outside.join("kept").exists());
        let _ = std::fs::remove_dir_all(root);
    }

    /// A tree deeper than any path (and than a recursion's stack) goes too.
    #[test]
    fn a_tree_too_deep_for_a_path_is_removed() {
        let root = temp("held-deep");
        let held = hold(&root).unwrap();
        let mut at = make_dir_at(&held, "deep", 0o700).unwrap();
        for _ in 0..5_000 {
            at = make_dir_at(&at, "d", 0o700).unwrap();
        }
        drop(at);
        remove_tree_at(&held, "deep").unwrap();
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 0);
        let _ = std::fs::remove_dir_all(root);
    }
}
