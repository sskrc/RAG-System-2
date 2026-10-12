//! The free-space floor every write of a user's bytes keeps to
//! (security-review-2026-10-07.md SC-40, security-review-2026-10-10.md SD-50,
//! security-review-2026-10-12.md SE-58).
//!
//! It lives here, not in the upload handlers: the chat's media upload and the
//! attachments written from a request's data URLs are not uploads in
//! `api/upload.rs`, and a floor each handler called for itself was missed by
//! the ones written later. A writer that puts a user's bytes on the data disk
//! enters the floor for the directory it writes into and reports what it
//! wrote.

use axum::http::StatusCode;
use std::path::PathBuf;

/// `FS_UPLOAD_TEMP_DIR`, else `$RAG_DATA_DIR/tmp/uploads`: on the pool's
/// disk, where a finished upload is moved in by rename (PA-201) instead of
/// copied out of the RAM-backed /tmp (PA-103).
pub(crate) fn upload_temp_root() -> PathBuf {
    crate::common::env::env_path("FS_UPLOAD_TEMP_DIR")
        .unwrap_or_else(|| crate::common::scratch::work_dir("uploads"))
}

/// What an upload must leave free on the disk it is staged on
/// (`FS_UPLOAD_MIN_FREE_BYTES`, default 1 GiB; 0 turns the check off). The
/// staging area is in the data directory, next to the metadata database:
/// uploads used to be taken until the disk was full, and then every write
/// failed, the database's included (security-review-2026-10-07.md SC-40).
fn upload_min_free_bytes() -> u64 {
    #[cfg(test)]
    if let Some(floor) = TEST_FLOOR.with(|floor| floor.get()) {
        return floor;
    }
    crate::common::env::env_u64("FS_UPLOAD_MIN_FREE_BYTES", 1024 * 1024 * 1024)
}

/// The floor for a write under `dir`: in a test, the one set for a directory
/// above it ([`FloorUnderForTest`]), else the one for all uploads.
fn min_free_bytes_for(dir: &std::path::Path) -> u64 {
    #[cfg(test)]
    if let Some((_, floor)) = TEST_FLOOR_UNDER.lock().unwrap().iter().find(|(under, _)| dir.starts_with(under)) {
        return *floor;
    }
    #[cfg(not(test))]
    let _ = dir;
    upload_min_free_bytes()
}

#[cfg(test)]
thread_local! {
    static TEST_FLOOR: std::cell::Cell<Option<u64>> = const { std::cell::Cell::new(None) };
}

#[cfg(test)]
static TEST_FLOOR_UNDER: std::sync::Mutex<Vec<(PathBuf, u64)>> = std::sync::Mutex::new(Vec::new());

/// Sets the floor for the writes under one directory, whichever thread makes
/// them: a handler copies on a blocking thread, where the calling thread's
/// floor ([`FloorForTest`]) is not seen, and a test's pool is its own
/// directory, so other tests are not touched.
#[cfg(test)]
pub(crate) struct FloorUnderForTest(PathBuf);

#[cfg(test)]
impl FloorUnderForTest {
    pub(crate) fn set(dir: &std::path::Path, floor: u64) -> Self {
        TEST_FLOOR_UNDER.lock().unwrap().push((dir.to_path_buf(), floor));
        Self(dir.to_path_buf())
    }
}

#[cfg(test)]
impl Drop for FloorUnderForTest {
    fn drop(&mut self) {
        TEST_FLOOR_UNDER.lock().unwrap().retain(|(under, _)| under != &self.0);
    }
}

/// Sets the floor for the calling thread only (a `#[tokio::test]` runs on
/// one): `FS_UPLOAD_MIN_FREE_BYTES` is read by every other test that writes
/// an upload meanwhile, so it cannot be set for the process.
#[cfg(test)]
pub(crate) struct FloorForTest;

#[cfg(test)]
impl FloorForTest {
    pub(crate) fn set(floor: u64) -> Self {
        TEST_FLOOR.with(|cell| cell.set(Some(floor)));
        Self
    }
}

#[cfg(test)]
impl Drop for FloorForTest {
    fn drop(&mut self) {
        TEST_FLOOR.with(|cell| cell.set(None));
    }
}

/// A server-side write refused for the floor: what a copy, a job's output or
/// a download's take-in answers when the disk under it would be left below
/// it (security-review-2026-10-12.md SE-59). A distinct type so that a
/// caller that gets a `Box<dyn Error>` back can answer 507 and not 500, and a
/// batch can stop instead of trying the next file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct StorageFull;

impl std::fmt::Display for StorageFull {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Not enough free disk space")
    }
}

impl std::error::Error for StorageFull {}

/// Whether `error` (or what it wraps) is a [`StorageFull`].
pub(crate) fn is_storage_full(error: &(dyn std::error::Error + 'static)) -> bool {
    error.downcast_ref::<StorageFull>().is_some()
}

/// The floor for `bytes` the server itself is about to write under `dir`: a
/// copy of a file's content, a conversion's or an upscale's output, a
/// download's take-in. The bytes are counted with every upload's, so that
/// copies in parallel are not each measured against the same free space
/// (SD-50).
pub(crate) fn admit_server_write(dir: PathBuf, bytes: u64) -> Result<(), StorageFull> {
    let mut floor = DiskFloor::enter_at(dir, bytes).map_err(|_| StorageFull)?;
    floor.wrote(bytes).map_err(|_| StorageFull)
}

/// How much all the uploads together write between two looks at the free
/// space."""
const DISK_FLOOR_RECHECK_BYTES: u64 = 64 * 1024 * 1024;

/// What every upload has written since the free space was last measured and
/// found above the floor. One count for the whole process: each request
/// looked only at its own 64 MiB, so N in parallel went N times past the
/// floor before any of them looked (security-review-2026-10-10.md SD-50).
/// A look that finds the disk under the floor leaves it as it is, so every
/// write after it looks again, and refuses.
static UNCHECKED_UPLOAD_BYTES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Holds an upload to the free-space floor while it is written: checked
/// before the first byte (with what is known to be coming) and again every
/// [`DISK_FLOOR_RECHECK_BYTES`] of what all uploads write.
pub(crate) struct DiskFloor {
    dir: PathBuf,
    floor: u64,
    unchecked: &'static std::sync::atomic::AtomicU64,
}

impl DiskFloor {
    /// `incoming` is what is known to be on its way (0 when the size is not
    /// known up front).
    pub(crate) fn enter(incoming: u64) -> Result<Self, (StatusCode, String)> {
        Self::enter_at(upload_temp_root(), incoming)
    }

    /// The same floor for a write that lands somewhere other than the upload
    /// staging area: the disk measured is the one under `dir`, which need not
    /// exist yet (a pool's derivative directories are not on the staging
    /// disk when the pools are on their own).
    pub(crate) fn enter_at(dir: PathBuf, incoming: u64) -> Result<Self, (StatusCode, String)> {
        let floor = min_free_bytes_for(&dir);
        Self::at(dir, floor, incoming, &UNCHECKED_UPLOAD_BYTES)
    }

    fn at(
        dir: PathBuf,
        floor: u64,
        incoming: u64,
        unchecked: &'static std::sync::atomic::AtomicU64,
    ) -> Result<Self, (StatusCode, String)> {
        let guard = Self { dir, floor, unchecked };
        guard.ensure(incoming)?;
        Ok(guard)
    }

    fn ensure(&self, incoming: u64) -> Result<(), (StatusCode, String)> {
        if self.floor == 0 {
            return Ok(());
        }
        // The staging root is made on first use; until then its nearest
        // existing ancestor is on the same disk.
        let free = self
            .dir
            .ancestors()
            .find(|dir| dir.exists())
            .and_then(crate::common::scratch::free_bytes);
        match free {
            Some(free) if free < self.floor.saturating_add(incoming) => Err((
                StatusCode::INSUFFICIENT_STORAGE,
                "Not enough free disk space to take this upload".to_string(),
            )),
            // A disk that cannot be measured is not refused.
            _ => Ok(()),
        }
    }

    /// Note `bytes` written; once all uploads have written past the recheck
    /// interval, look again.
    pub(crate) fn wrote(&mut self, bytes: u64) -> Result<(), (StatusCode, String)> {
        use std::sync::atomic::Ordering::Relaxed;
        let total = self.unchecked.fetch_add(bytes, Relaxed).saturating_add(bytes);
        if total < DISK_FLOOR_RECHECK_BYTES {
            return Ok(());
        }
        self.ensure(0)?;
        // Only what this look has seen: others have written meanwhile.
        let _ = self.unchecked.fetch_update(Relaxed, Relaxed, |now| Some(now.saturating_sub(total)));
        Ok(())
    }
}

#[cfg(test)]
mod disk_floor_tests {
    use super::*;

    fn meter() -> &'static std::sync::atomic::AtomicU64 {
        Box::leak(Box::new(std::sync::atomic::AtomicU64::new(0)))
    }

    /// SC-40: an upload is refused when it would leave the disk below the
    /// floor, before it starts and again while it is written.
    #[test]
    fn an_upload_keeps_the_disks_floor() {
        let dir = std::env::temp_dir();
        let free = crate::common::scratch::free_bytes(&dir).expect("the temp dir's disk is measurable");
        assert!(DiskFloor::at(dir.clone(), 0, u64::MAX, meter()).is_ok(), "0 turns the check off");
        assert!(DiskFloor::at(dir.clone(), 1, 0, meter()).is_ok());
        // Far past what is free: other tests write to and free the same
        // disk meanwhile, and one byte past it did not always stay past it.
        let refused = DiskFloor::at(dir.clone(), 1, free.saturating_mul(4).max(1 << 50), meter()).err().unwrap();
        assert_eq!(refused.0, StatusCode::INSUFFICIENT_STORAGE);
        // A directory not made yet is measured by the one above it.
        assert!(DiskFloor::at(dir.join("not-made-yet/below"), 1, 0, meter()).is_ok());

        // Past the floor while writing: noticed at the next recheck.
        let mut floor = DiskFloor::at(dir.clone(), 1, 0, meter()).unwrap();
        floor.floor = u64::MAX;
        assert!(floor.wrote(1).is_ok(), "between checks");
        let refused = floor.wrote(DISK_FLOOR_RECHECK_BYTES).err().unwrap();
        assert_eq!(refused.0, StatusCode::INSUFFICIENT_STORAGE);
    }

    /// SD-50: the recheck interval is counted over every upload at once, so N
    /// uploads each under it still look when together they are past it, and
    /// once the disk is found under the floor, none of them goes on writing.
    #[test]
    fn uploads_in_parallel_are_counted_together() {
        let dir = std::env::temp_dir();
        let together = meter();
        let mut uploads: Vec<DiskFloor> = (0..4).map(|_| DiskFloor::at(dir.clone(), 1, 0, together).unwrap()).collect();
        for upload in &mut uploads {
            upload.floor = u64::MAX;
        }
        let each = DISK_FLOOR_RECHECK_BYTES / 4;
        // Each is far under 64 MiB, and the first three together too.
        for upload in &mut uploads[..3] {
            assert!(upload.wrote(each).is_ok());
        }
        // The fourth brings them to the interval: it looks, and the disk is under the floor.
        assert_eq!(uploads[3].wrote(each).err().unwrap().0, StatusCode::INSUFFICIENT_STORAGE);
        // Every one of them looks at its next write, not only after another 64 MiB.
        for upload in &mut uploads {
            assert_eq!(upload.wrote(1).err().unwrap().0, StatusCode::INSUFFICIENT_STORAGE);
        }
        // A disk that is fine resets the count: the next look is 64 MiB away.
        for upload in &mut uploads {
            upload.floor = 1;
        }
        assert!(uploads[0].wrote(1).is_ok());
        assert_eq!(together.load(std::sync::atomic::Ordering::Relaxed), 0, "counted from zero again");
        assert!(uploads[1].wrote(DISK_FLOOR_RECHECK_BYTES - 1).is_ok());
    }

    /// SE-58, SE-59: the writers of a user's bytes keep the floor, the ones
    /// that receive them and the ones that make them on the server (a copy,
    /// a job's output, a download's take-in). A writer added later is added
    /// to this list.
    #[test]
    fn the_writers_of_a_users_bytes_enter_the_floor() {
        for file in [
            "src/api/upload.rs",
            "src/api/shares.rs",
            "src/ai_chat/uploads.rs",
            "src/ai_chat/persistence.rs",
            "src/storage/object_storage_backend.rs",
            "src/storage/local_fs_backend.rs",
            "src/workers/ffmpeg_worker.rs",
            "src/workers/image_upscale_worker.rs",
            "src/ai_chat/operations.rs",
        ] {
            let text = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file)).unwrap();
            let enters = crate::common::source_scan::production_lines(&text)
                .into_iter()
                .any(|(_, line)| line.contains("DiskFloor::enter") || line.contains("admit_server_write"));
            assert!(enters, "{file} writes a user's bytes and does not enter the DiskFloor");
        }
    }
}

