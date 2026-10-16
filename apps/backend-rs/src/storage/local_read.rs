//! Where to read a file's bytes on this host, for the readers that take a
//! path: downloads, thumbnails, metadata extraction and indexing. Handed out
//! by `FileOps::read` (AR-3).
//!
//! A file in the storage pool is read by its path: the pool belongs to root
//! and nobody else writes there. A file of a host folder's mount is opened
//! beneath the mount's root and read through the open descriptor: a path
//! checked and opened again later could, by then, lead through a symlink
//! someone put on the way to a file outside the mount
//! (security-review-fixes-2026-10-06.md SR-91).

use std::os::fd::AsRawFd;
use std::path::{Path, PathBuf};

/// A file to read by path. Hold it for as long as the path is used: for a
/// file opened beneath a mount's root, the path names the open descriptor
/// (`/proc/<pid>/fd/N`), so opening it opens that very file, whatever has
/// taken its old place since, and stops working once this is dropped.
#[derive(Debug)]
pub struct LocalRead {
    path: PathBuf,
    _held: Option<std::fs::File>,
}

impl LocalRead {
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// A path read as it is, for a file nobody but root writes (the pool,
    /// the chat's attachments) or one an admin named.
    pub fn at(path: PathBuf) -> Self {
        Self { path, _held: None }
    }

    /// A file already opened, read through its descriptor. `/proc/<pid>`,
    /// not `/proc/self`, so the path means this process's descriptor on any
    /// thread and in any helper. A converter does not open it: it runs as
    /// another user, whom the file's mode turns away, and is handed a
    /// descriptor this process opens from the path (`common::converter`,
    /// security-review-2026-10-06.md SR-44).
    pub fn held(file: std::fs::File) -> Self {
        let path = PathBuf::from(format!("/proc/{}/fd/{}", std::process::id(), file.as_raw_fd()));
        Self { path, _held: Some(file) }
    }
}

#[cfg(test)]
mod tests {
    use crate::common::source_scan::{production_lines, rust_sources};

    /// AR-3: the bytes of a file are found through `FileOps::read` alone, so
    /// that a file of an external mount (段 S13・S14) is read through its
    /// source and not looked for in the pools. The pools' own upkeep (the
    /// mirror sweep) is the storage's, and lives with it.
    #[test]
    fn readers_find_files_through_file_ops() {
        const POOL_PATHS: &[&str] = &["get_read_path(", "get_existing_paths(", "get_mirrors_for_uuid("];
        const ALLOWED: &[(&str, &str)] = &[
            ("src/workers/rebuild_worker.rs", "the mirror sweep is the pools' own upkeep"),
        ];
        let mut found = Vec::new();
        for (rel, path) in rust_sources() {
            if rel.starts_with("src/storage/")
                || rel.starts_with("src/fsops/")
                || ALLOWED.iter().any(|(file, _)| *file == rel)
            {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for (n, line) in production_lines(&text) {
                if POOL_PATHS.iter().any(|call| line.contains(call)) && !line.contains("fn ") {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "read through FileOps::read instead:\n{}", found.join("\n"));
    }
}
