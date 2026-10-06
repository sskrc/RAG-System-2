//! Where to read a file's bytes on this host, for the readers that take a
//! path: downloads, thumbnails, metadata extraction and indexing.
//!
//! A file in the storage pool is read by its path: the pool belongs to root
//! and nobody else writes there. A file a backend keeps in a directory on the
//! host (fs, the Drive cache) is opened by its backend and read through the
//! open descriptor. The path the readers used to get for it was checked and
//! then opened again, and a directory on the way swapped for a symlink in
//! between sent root to a file outside the backend's root
//! (security-review-2026-10-06.md SR-91).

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

    /// For a file its backend opened, so a reader that wants a descriptor
    /// can have one without going through the path.
    pub fn opened(&self) -> Option<&std::fs::File> {
        self._held.as_ref()
    }

    fn held(file: std::fs::File) -> Self {
        // `/proc/<pid>`, not `/proc/self`: a child (exiftool, ffprobe)
        // started to read it has its own `self`, and the descriptor is
        // close-on-exec.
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
        return Some(LocalRead { path, _held: None });
    }
    metadata.open_local(ino).map(LocalRead::held)
}
