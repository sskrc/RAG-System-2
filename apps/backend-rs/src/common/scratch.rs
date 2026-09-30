//! Temporary files and directories that clean up after themselves, and where
//! they go (audit stage 11).

use std::path::{Path, PathBuf};

/// A temporary file or directory, removed when this is dropped — on every
/// return path, error and cancellation included. The four guards that did
/// this each on their own (and the places that did not) now use this.
#[derive(Debug)]
pub struct ScratchPath {
    path: PathBuf,
}

impl ScratchPath {
    /// Take charge of `path` (which need not exist yet).
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self { path: path.into() }
    }

    /// A fresh, empty directory `<prefix>-<uuid>` under `parent`.
    pub fn directory_in(parent: &Path, prefix: &str) -> std::io::Result<Self> {
        let path = parent.join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path)?;
        Ok(Self { path })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Stop guarding: the path stays, and is the caller's.
    pub fn keep(mut self) -> PathBuf {
        std::mem::take(&mut self.path)
    }
}

impl AsRef<Path> for ScratchPath {
    fn as_ref(&self) -> &Path {
        &self.path
    }
}

impl Drop for ScratchPath {
    fn drop(&mut self) {
        if self.path.as_os_str().is_empty() {
            return;
        }
        match std::fs::symlink_metadata(&self.path) {
            Ok(meta) if meta.is_dir() => {
                let _ = std::fs::remove_dir_all(&self.path);
            }
            Ok(_) => {
                let _ = std::fs::remove_file(&self.path);
            }
            Err(_) => {}
        }
    }
}

/// The working directory for scratch files of one `kind`
/// (`$RAG_DATA_DIR/tmp/<kind>`), created on first use.
///
/// On the data disk, not in `/tmp`: that is a RAM-backed tmpfs in the
/// containers setup creates, where a large video's conversion, a whisper
/// upload or an upscale's tiles held memory until they were deleted (PA-103).
/// Without `RAG_DATA_DIR` (tests, bare runs) it falls back to the temp dir.
pub fn work_dir(kind: &str) -> PathBuf {
    let root = crate::common::env::env_path("RAG_DATA_DIR")
        .map(|data| data.join("tmp"))
        .unwrap_or_else(|| std::env::temp_dir().join("rag-system-work"));
    let dir = root.join(kind);
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Empty `kind`'s working directory: at startup, whatever is there was left
/// by a run that ended without cleaning up. Only the process that owns the
/// kind calls this.
pub fn clear_work_dir(kind: &str) {
    let dir = work_dir(kind);
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            drop(ScratchPath::new(entry.path()));
        }
    }
}

/// Bytes free to an unprivileged writer on the filesystem holding `path`.
pub fn free_bytes(path: &Path) -> Option<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c_path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: a valid NUL-terminated path and a zeroed out-parameter.
    if unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) } != 0 {
        return None;
    }
    Some(stat.f_bavail as u64 * stat.f_frsize as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_scratch_path_goes_when_dropped_unless_kept() {
        let dir = ScratchPath::directory_in(&std::env::temp_dir(), "rag-scratch-test").unwrap();
        let inside = dir.path().join("file");
        std::fs::write(&inside, b"x").unwrap();
        let path = dir.path().to_path_buf();
        drop(dir);
        assert!(!path.exists());

        let file = ScratchPath::new(std::env::temp_dir().join(format!("rag-scratch-{}", uuid::Uuid::new_v4())));
        std::fs::write(file.path(), b"x").unwrap();
        let kept = file.keep();
        assert!(kept.exists());
        std::fs::remove_file(kept).unwrap();
        // A path that never came to be is fine.
        drop(ScratchPath::new("/nonexistent/rag-scratch"));
    }
}
