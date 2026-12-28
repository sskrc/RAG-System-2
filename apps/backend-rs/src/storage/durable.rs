//! Writing blobs so that what the metadata store records is on disk, and a
//! replacement never leaves a half-written file where a whole one was
//! (PA-30, PA-77).

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// fsync the directory holding `path`, so a create or a rename in it survives
/// a crash (the file's own fsync does not cover its directory entry).
pub fn sync_parent_dir(path: &Path) -> io::Result<()> {
    match path.parent() {
        Some(dir) if !dir.as_os_str().is_empty() => File::open(dir)?.sync_all(),
        _ => Ok(()),
    }
}

/// `fs::copy` that returns only once the copy and its directory entry are on
/// disk. `import_file` used to commit the inode right after a plain copy, and
/// the upload handler then deleted its (synced) temp file, so a crash could
/// leave an inode pointing at a blob that never reached the disk.
pub fn durable_copy(from: &Path, to: &Path) -> io::Result<u64> {
    let copied = fs::copy(from, to)?;
    OpenOptions::new().write(true).open(to)?.sync_all()?;
    sync_parent_dir(to)?;
    Ok(copied)
}

/// Move `from` to `to` durably: a rename when both are on one filesystem
/// (an upload's temp file into the pool, PA-201), otherwise
/// [`durable_copy`], leaving `from` for the caller to remove.
pub fn durable_move(from: &Path, to: &Path) -> io::Result<u64> {
    match fs::rename(from, to) {
        Ok(()) => {
            let file = OpenOptions::new().write(true).open(to)?;
            file.sync_all()?;
            sync_parent_dir(to)?;
            Ok(file.metadata()?.len())
        }
        Err(error) if error.raw_os_error() == Some(libc::EXDEV) => durable_copy(from, to),
        Err(error) => Err(error),
    }
}

/// The sibling a replacement is written to before it is renamed into place.
/// Nothing lists blob directories (blobs are found through the metadata
/// store), so a leftover from a crash is only wasted space.
fn staging_path(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    path.with_file_name(format!(".{name}.replace-{}", uuid::Uuid::new_v4()))
}

/// Replace every file in `paths` (the mirrors of one blob) with `content`.
/// Each gets a synced sibling first; only when all of them are written are
/// they renamed over the originals, and then the directories are synced. So a
/// full disk or a failed write leaves every original as it was, and a reader
/// sees the old bytes or the new ones, never a truncated mix. The in-place
/// `fs::write` this replaced truncated first: an ENOSPC half way lost the old
/// document, and the rebuild sweep then copied the broken mirror, the newest,
/// over the healthy ones. An error says that nothing was replaced; once one
/// file has the new bytes, how far it went is said ([`Replaced`]).
pub fn replace_all(paths: &[PathBuf], content: &[u8]) -> io::Result<Replaced> {
    replace_all_with(paths, &|file| file.write_all(content))
}

/// [`replace_all`] with the new bytes read from `source`, for a body that was
/// streamed to disk rather than held in memory (WebDAV PUT, PA-46).
pub fn replace_all_from_file(paths: &[PathBuf], source: &Path) -> io::Result<Replaced> {
    replace_all_with(paths, &|file| copy_from(source, file))
}

fn copy_from(source: &Path, file: &mut File) -> io::Result<()> {
    io::copy(&mut File::open(source)?, file).map(|_| ())
}

/// How far a replacement went that the first file has.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[must_use]
pub struct Replaced {
    /// Every other file has the new bytes too. When not, the first is the one
    /// to copy from.
    pub everywhere: bool,
    /// The directories are synced: a crash does not bring the old bytes back.
    pub synced: bool,
}

fn replace_all_with(paths: &[PathBuf], fill: &dyn Fn(&mut File) -> io::Result<()>) -> io::Result<Replaced> {
    let mut staged: Vec<PathBuf> = Vec::with_capacity(paths.len());
    let mut write_all = || -> io::Result<()> {
        for path in paths {
            if let Some(dir) = path.parent() {
                fs::create_dir_all(dir)?;
            }
            let temp = staging_path(path);
            staged.push(temp.clone());
            let mut file = OpenOptions::new().write(true).create_new(true).open(&temp)?;
            fill(&mut file)?;
            file.sync_all()?;
        }
        Ok(())
    };
    let written = write_all();
    if let Err(error) = written {
        for temp in &staged {
            let _ = fs::remove_file(temp);
        }
        return Err(error);
    }
    let mut replaced = Replaced { everywhere: true, synced: true };
    for (index, (temp, path)) in staged.iter().zip(paths).enumerate() {
        let Err(error) = fs::rename(temp, path) else {
            continue;
        };
        if index == 0 {
            for temp in &staged {
                let _ = fs::remove_file(temp);
            }
            return Err(error);
        }
        tracing::error!(path = %path.display(), %error, "a mirror did not take a file's new content");
        let _ = fs::remove_file(temp);
        replaced.everywhere = false;
    }
    for path in paths {
        if let Err(error) = sync_parent_dir(path) {
            tracing::error!(path = %path.display(), %error, "a file's new content is in place, and its directory could not be synced");
            replaced.synced = false;
        }
    }
    Ok(replaced)
}

/// [`replace_all`] for one file that is a user's own (the local-directory
/// backend), the new bytes read from `source` (PA-46): the replacement keeps
/// the file's mode and, when the process may set it, its owner. A file with
/// other hard links is refused: a rename would leave the other names on the
/// old bytes, and writing it in place wrote, as root, whatever file outside
/// the root another link named (security-review-fixes-2026-10-07.md SC-46).
/// So is a set-user-ID or set-group-ID file, whose bit the replacement would
/// carry over.
pub fn replace_user_file_from_file(path: &Path, source: &Path) -> io::Result<()> {
    replace_user_file_with(path, &|file| copy_from(source, file))
}

fn replace_user_file_with(path: &Path, fill: &dyn Fn(&mut File) -> io::Result<()>) -> io::Result<()> {
    use std::os::unix::fs::MetadataExt;
    // The name itself: a symlink is not replaced, and its target is not
    // written through it (the backend is root, security-review-2026-10-06.md
    // SR-18). `metadata` followed it, and the in-place branch truncated
    // whatever it pointed at.
    let original = fs::symlink_metadata(path)?;
    if original.file_type().is_symlink() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "a symbolic link is not replaced"));
    }
    if original.nlink() > 1 {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "a file with other hard links is not written"));
    }
    if original.mode() & (libc::S_ISUID | libc::S_ISGID) != 0 {
        return Err(io::Error::new(io::ErrorKind::PermissionDenied, "a set-user-ID or set-group-ID file is not written"));
    }
    let temp = staging_path(path);
    let staged = (|| -> io::Result<()> {
        let mut file = OpenOptions::new().write(true).create_new(true).open(&temp)?;
        fill(&mut file)?;
        file.set_permissions(original.permissions())?;
        // Only root may give a file away; otherwise it stays the writer's.
        let _ = std::os::unix::fs::fchown(&file, Some(original.uid()), Some(original.gid()));
        file.sync_all()?;
        fs::rename(&temp, path)
    })();
    if let Err(error) = staged {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    sync_parent_dir(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// [`replace_user_file_from_file`] with the bytes in memory.
    fn replace_user_file(path: &Path, content: &[u8]) -> io::Result<()> {
        replace_user_file_with(path, &|file| file.write_all(content))
    }

    fn temp_dir() -> PathBuf {
        let dir = crate::common::scratch::test_root().join(format!("rag-durable-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn entries(dir: &Path) -> Vec<String> {
        let mut names = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        names.sort();
        names
    }

    /// PA-201: a move within one filesystem is a rename; across two it is
    /// a copy, and the source stays for the caller to remove.
    #[test]
    fn a_move_renames_where_it_can_and_copies_where_it_cannot() {
        use std::os::unix::fs::MetadataExt;
        let dir = temp_dir();
        let from = dir.join("upload");
        fs::write(&from, b"body").unwrap();
        assert_eq!(durable_move(&from, &dir.join("blob")).unwrap(), 4);
        assert!(!from.exists());
        assert_eq!(fs::read(dir.join("blob")).unwrap(), b"body");

        // Only where a second filesystem is at hand (/dev/shm is its own
        // tmpfs on Linux).
        let other = Path::new("/dev/shm");
        if other.is_dir() && fs::metadata(other).unwrap().dev() != fs::metadata(&dir).unwrap().dev() {
            let across = other.join(format!("rag-durable-move-{}", uuid::Uuid::new_v4()));
            fs::write(&across, b"far").unwrap();
            assert_eq!(durable_move(&across, &dir.join("far")).unwrap(), 3);
            assert!(across.exists(), "a copy leaves the source");
            let _ = fs::remove_file(&across);
        }
        let _ = fs::remove_dir_all(dir);
    }

    /// PA-46: the same replacement, with the bytes coming from a file.
    #[test]
    fn a_replacement_can_come_from_a_file() {
        let (a, b, src) = (temp_dir(), temp_dir(), temp_dir());
        let paths = vec![a.join("blob"), b.join("blob")];
        for path in &paths {
            fs::write(path, b"old contents").unwrap();
        }
        let source = src.join("payload");
        fs::write(&source, b"streamed").unwrap();
        assert_eq!(replace_all_from_file(&paths, &source).unwrap(), Replaced { everywhere: true, synced: true });
        for path in &paths {
            assert_eq!(fs::read(path).unwrap(), b"streamed");
        }
        assert_eq!(entries(&a), ["blob"]);
        let user = a.join("mine.txt");
        fs::write(&user, b"old").unwrap();
        replace_user_file_from_file(&user, &source).unwrap();
        assert_eq!(fs::read(&user).unwrap(), b"streamed");
        for dir in [a, b, src] {
            let _ = fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn every_mirror_gets_the_new_bytes_and_no_staging_file_stays() {
        let (a, b) = (temp_dir(), temp_dir());
        let paths = vec![a.join("blob"), b.join("blob")];
        for path in &paths {
            fs::write(path, b"old contents").unwrap();
        }
        assert_eq!(replace_all(&paths, b"new").unwrap(), Replaced { everywhere: true, synced: true });
        for path in &paths {
            assert_eq!(fs::read(path).unwrap(), b"new");
        }
        assert_eq!(entries(&a), vec!["blob".to_string()]);
        let _ = (fs::remove_dir_all(&a), fs::remove_dir_all(&b));
    }

    /// A write that fails part way (here: the second mirror's directory is
    /// a file, so its staging file cannot be made) leaves every original
    /// whole and removes what was staged.
    #[test]
    fn a_failed_write_leaves_every_original_as_it_was() {
        let a = temp_dir();
        let blocked = temp_dir().join("not-a-dir");
        fs::write(&blocked, b"").unwrap();
        let paths = vec![a.join("blob"), blocked.join("blob")];
        fs::write(&paths[0], b"old contents").unwrap();
        assert!(replace_all(&paths, b"new").is_err());
        assert_eq!(fs::read(&paths[0]).unwrap(), b"old contents");
        assert_eq!(entries(&a), vec!["blob".to_string()]);
        let _ = fs::remove_dir_all(&a);
    }

    /// metadata-architecture-fixes-2026-12-28.md M1: once the first mirror has
    /// the new bytes the content has changed, whatever the next ones say; a
    /// first one that refuses leaves everything as it was.
    #[test]
    fn a_mirror_that_refuses_its_rename_is_told_of_not_an_error() {
        let (a, b) = (temp_dir(), temp_dir());
        let paths = vec![a.join("blob"), b.join("blob")];
        fs::write(&paths[0], b"old contents").unwrap();
        // A file is not renamed over a directory.
        fs::create_dir(&paths[1]).unwrap();
        assert_eq!(replace_all(&paths, b"new").unwrap(), Replaced { everywhere: false, synced: true });
        assert_eq!(fs::read(&paths[0]).unwrap(), b"new");
        assert_eq!(entries(&b), ["blob"], "nothing staged is left");

        let refused = [paths[1].clone(), paths[0].clone()];
        assert!(replace_all(&refused, b"newer").is_err());
        assert_eq!(fs::read(&paths[0]).unwrap(), b"new");
        assert_eq!((entries(&a), entries(&b)), (vec!["blob".to_string()], vec!["blob".to_string()]));
        let _ = (fs::remove_dir_all(&a), fs::remove_dir_all(&b));
    }

    /// A reader that opened the blob before the replace keeps reading the old
    /// bytes whole, instead of a file truncated under it.
    #[test]
    fn an_open_reader_keeps_the_old_bytes() {
        use std::io::Read;
        let a = temp_dir();
        let path = a.join("blob");
        fs::write(&path, b"old contents").unwrap();
        let mut reader = File::open(&path).unwrap();
        let _ = replace_all(std::slice::from_ref(&path), b"new").unwrap();
        let mut seen = String::new();
        reader.read_to_string(&mut seen).unwrap();
        assert_eq!(seen, "old contents");
        let _ = fs::remove_dir_all(&a);
    }

    #[test]
    fn a_users_file_keeps_its_mode_and_is_not_written_through_another_link() {
        use std::os::unix::fs::PermissionsExt;
        let a = temp_dir();
        let path = a.join("note.txt");
        fs::write(&path, b"old").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        replace_user_file(&path, b"new").unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o640);
        assert_eq!(entries(&a), vec!["note.txt".to_string()]);

        // SC-46: not a file with another hard link (it may name a file
        // elsewhere), nor a set-user-ID one; both are left as they were.
        fs::hard_link(&path, a.join("other-name.txt")).unwrap();
        assert_eq!(replace_user_file(&path, b"newer").unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(fs::read(a.join("other-name.txt")).unwrap(), b"new");
        fs::remove_file(a.join("other-name.txt")).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o4755)).unwrap();
        assert_eq!(replace_user_file(&path, b"newer").unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert_eq!(fs::read(&path).unwrap(), b"new");
        let _ = fs::remove_dir_all(&a);
    }

    #[test]
    fn a_durable_copy_is_a_copy() {
        let a = temp_dir();
        fs::write(a.join("source"), b"bytes").unwrap();
        assert_eq!(durable_copy(&a.join("source"), &a.join("copy")).unwrap(), 5);
        assert_eq!(fs::read(a.join("copy")).unwrap(), b"bytes");
        let _ = fs::remove_dir_all(&a);
    }
}
