//! Where to read a file's bytes on this host, for the readers that take a
//! path: downloads, thumbnails, metadata extraction and indexing.
//!
//! A file in the storage pool is read by its path: the pool belongs to root
//! and nobody else writes there. A file a backend keeps in a directory on the
//! host (fs, the Drive cache) is opened by its backend and read through the
//! open descriptor. The path the readers used to get for it was checked and
//! then opened again, and a directory on the way swapped for a symlink in
//! between sent root to a file outside the backend's root
//! (security-review-fixes-2026-10-06.md SR-91).

use crate::common::metadata::MetadataStore;
use crate::storage::Storage;
use std::os::fd::AsRawFd;
use std::path::{Path, PathBuf};

/// A file to read by path. Hold it for as long as the path is used: for a
/// file its backend opened, the path names the open descriptor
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

    #[cfg(test)]
    /// For a file its backend opened, so a reader that wants a descriptor
    /// can have one without going through the path.
    pub fn opened(&self) -> Option<&std::fs::File> {
        self._held.as_ref()
    }

    /// A path read as it is, for a file nobody but root writes (the pool,
    /// the chat's attachments) or one an admin named.
    pub fn at(path: PathBuf) -> Self {
        Self { path, _held: None }
    }

    fn held(file: std::fs::File) -> Self {
        // `/proc/<pid>`, not `/proc/self`, so the path means this process's
        // descriptor on any thread and in any helper. A converter does not
        // open it: it runs as another user, whom the file's mode turns away,
        // and is handed a descriptor this process opens from the path
        // (`common::converter`, security-review-2026-10-06.md SR-44).
        let path = PathBuf::from(format!("/proc/{}/fd/{}", std::process::id(), file.as_raw_fd()));
        Self {
            path,
            _held: Some(file),
        }
    }
}

/// The pool's copy of `file_uuid` if it has one, else the file behind `ino`
/// as its backend opens it (`MetadataStore::open_local`).
pub fn local_read(
    storage: &Storage,
    metadata: &dyn MetadataStore,
    file_uuid: Option<&str>,
    ino: u64,
) -> Option<LocalRead> {
    if let Some(path) = file_uuid.and_then(|uuid| storage.get_read_path(uuid)) {
        return Some(LocalRead::at(path));
    }
    metadata.open_local(ino).map(LocalRead::held)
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
            // The trait, and `open_local`'s default for the Drive cache.
            "src/common/metadata.rs",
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
