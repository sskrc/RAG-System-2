//! Where to read a file's bytes on this host, for the readers that take a
//! path: downloads, thumbnails, metadata extraction and indexing. A file in
//! the storage pool is read by its path: the pool belongs to root and nobody
//! else writes there.

use crate::storage::tree::TreeStore;
use crate::storage::Storage;
use std::path::{Path, PathBuf};

/// A file to read by path.
#[derive(Debug)]
pub struct LocalRead {
    path: PathBuf,
}

impl LocalRead {
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// A path read as it is, for a file nobody but root writes (the pool,
    /// the chat's attachments) or one an admin named.
    pub fn at(path: PathBuf) -> Self {
        Self { path }
    }
}

/// The pool's copy of the file `ino` (whose uuid the caller may already
/// know as `file_uuid`).
pub fn local_read(
    storage: &Storage,
    metadata: &TreeStore,
    file_uuid: Option<&str>,
    ino: u64,
) -> Option<LocalRead> {
    let uuid = match file_uuid {
        Some(uuid) => uuid.to_string(),
        None => metadata.get_inode(ino).ok()??.file_uuid.clone()?,
    };
    storage.get_read_path(&uuid).map(LocalRead::at)
}

#[cfg(test)]
mod tests {
    use crate::common::source_scan::{production_lines, rust_sources};

    /// A file's path from its backend is for the backends themselves. A
    /// reader or a job takes `local_read`, which opens the file once; a path
    /// checked in a request and opened again later, by a job, could lead
    /// outside an fs backend's root by then (SR-91, and the conversion,
    /// high-resolution and chat media jobs of SR-93).
    #[test]
    fn no_reader_opens_a_checked_path_again() {
        const ALLOWED: &[&str] = &[
            // Photos sit in the object store only: the path is the pool's.
            "src/api/photos/preview.rs",
        ];
        let mut found = Vec::new();
        for (rel, path) in rust_sources() {
            if rel.starts_with("src/storage/") || ALLOWED.contains(&rel.as_str()) {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for (n, line) in production_lines(&text) {
                if line.contains("get_local_path(") && !line.contains("fn get_local_path(") {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "paths opened again:\n{}", found.join("\n"));
    }
}
