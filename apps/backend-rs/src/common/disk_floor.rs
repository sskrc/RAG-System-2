//! The free-space floor every write of a user's bytes keeps to
//! (security-review-fixes-2026-10-07.md SC-40, security-review-fixes-2026-10-10.md SD-50,
//! security-review-2026-10-12.md SE-58).
//!
//! It lives here, not in the upload handlers: the chat's media upload and the
//! attachments written from a request's data URLs are not uploads in
//! `api/upload.rs`, and a floor each handler called for itself was missed by
//! the ones written later. A writer that puts a user's bytes on the data disk
//! enters the floor for the directory it writes into and reports what it
//! wrote.

use std::path::PathBuf;

/// `FS_UPLOAD_TEMP_DIR`, else `$RAG_DATA_DIR/tmp/uploads`: on the pool's
/// disk, where a finished upload is moved in by rename (PA-201) instead of
/// copied out of the RAM-backed /tmp (PA-103).
pub(crate) fn upload_temp_root() -> PathBuf {
    crate::common::env::env_path("FS_UPLOAD_TEMP_DIR")
        .unwrap_or_else(|| crate::common::scratch::work_dir("uploads"))
}

/// What a write of a user's bytes must leave free on the disk it is made on
/// (`FS_UPLOAD_MIN_FREE_BYTES`, default 1 GiB; 0 turns the check off): the
/// disk the upload is staged on, and the disk under a pool's directory for the
/// chat's attachments and a server-side copy (SE-58, SE-59). The staging
/// area is in the data directory, next to the metadata database:
/// uploads used to be taken until the disk was full, and then every write
/// failed, the database's included (security-review-fixes-2026-10-07.md SC-40).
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

#[cfg(test)]
thread_local! {
    /// The recheck interval and the free bytes the next looks find, for the
    /// calling thread ([`LooksForTest`]).
    static TEST_LOOKS: std::cell::RefCell<Option<(u64, Vec<u64>)>> = const { std::cell::RefCell::new(None) };
}

/// The next free-space value of a scripted run: each look takes the first,
/// and the last stays for the looks after it.
#[cfg(test)]
fn next_free(values: &mut Vec<u64>) -> Option<u64> {
    match values.len() {
        0 => None,
        1 => Some(values[0]),
        _ => Some(values.remove(0)),
    }
}

/// Scripts the looks at the free space the calling thread makes: the
/// recheck interval, and what each look finds (the last repeats). A write
/// that is under the floor only some way into the body cannot be made with
/// a real disk without writing as much as the interval.
#[cfg(test)]
pub(crate) struct LooksForTest;

#[cfg(test)]
impl LooksForTest {
    pub(crate) fn set(recheck_bytes: u64, free: &[u64]) -> Self {
        TEST_LOOKS.with(|looks| *looks.borrow_mut() = Some((recheck_bytes, free.to_vec())));
        Self
    }
}

#[cfg(test)]
impl Drop for LooksForTest {
    fn drop(&mut self) {
        TEST_LOOKS.with(|looks| *looks.borrow_mut() = None);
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
/// download's take-in. What is admitted stays reserved on the disk until the
/// returned [`ServerWrite`] is dropped, and every look at the free space,
/// the uploads' included, leaves it out of what is free: a copy writes in one
/// go and does not report what it has written, so N copies at the same
/// moment would otherwise each be measured against the same free space and
/// together go past the floor (security-review-fixes-2026-10-10.md SD-50,
/// security-review-2026-10-12.md SE-59). Hold the guard until the write is
/// done.
pub(crate) fn admit_server_write(dir: PathBuf, bytes: u64) -> Result<ServerWrite, StorageFull> {
    let floor = min_free_bytes_for(&dir);
    let meter = meter_for(&dir);
    ServerWrite::reserve(dir, floor, bytes, meter)
}

/// What is admitted to be written on a disk and not yet done: held by
/// [`admit_server_write`] until the write is over.
pub(crate) struct ServerWrite {
    meter: &'static DiskMeter,
    bytes: u64,
}

impl ServerWrite {
    /// Reserves first and measures after, so that two at once each see the
    /// other (a pair that looks at the same moment may both be refused, not
    /// both let through).
    fn reserve(dir: PathBuf, floor: u64, bytes: u64, meter: &'static DiskMeter) -> Result<Self, StorageFull> {
        use std::sync::atomic::Ordering::SeqCst;
        meter.reserved.fetch_add(bytes, SeqCst);
        // Released by its drop when the look below refuses.
        let held = Self { meter, bytes };
        DiskFloor { dir, floor, meter }.ensure(0).map_err(|_| StorageFull)?;
        Ok(held)
    }
}

impl Drop for ServerWrite {
    fn drop(&mut self) {
        saturating_sub(&self.meter.reserved, self.bytes, std::sync::atomic::Ordering::SeqCst);
    }
}

/// `counter -= amount`, stopping at zero, against other threads' changes.
/// (A loop of its own: `fetch_update` is deprecated in newer toolchains and
/// its successor `try_update` is newer than the crate's rust-version.)
fn saturating_sub(counter: &std::sync::atomic::AtomicU64, amount: u64, order: std::sync::atomic::Ordering) {
    let mut now = counter.load(order);
    while let Err(seen) = counter.compare_exchange_weak(now, now.saturating_sub(amount), order, order) {
        now = seen;
    }
}

/// Whether the disk under `dir` is under the floor now, with nothing added:
/// what a job that writes by itself (ffmpeg's output file) is looked at with
/// while it runs. A disk that cannot be measured is not under it.
pub(crate) fn is_under_floor(dir: &std::path::Path) -> bool {
    let floor = min_free_bytes_for(dir);
    floor != 0 && matches!(free_under(dir), Some(free) if free < floor)
}

/// Resolves when the disk under `dir` is under the floor, looking at once
/// and then every `every`. A running job races its work against this and is
/// stopped when this wins (SE-59).
pub(crate) async fn until_under_floor(dir: PathBuf, every: std::time::Duration) {
    loop {
        let measured = dir.clone();
        // The look is a statvfs: off the async workers.
        if tokio::task::spawn_blocking(move || is_under_floor(&measured)).await.unwrap_or(false) {
            return;
        }
        tokio::time::sleep(every).await;
    }
}

/// The free bytes of the disk under `dir`, which need not exist yet: its
/// nearest existing ancestor is on the same disk.
fn free_under(dir: &std::path::Path) -> Option<u64> {
    #[cfg(test)]
    if let Some(free) = TEST_LOOKS.with(|looks| looks.borrow_mut().as_mut().and_then(|(_, free)| next_free(free))) {
        return Some(free);
    }
    dir.ancestors().find(|dir| dir.exists()).and_then(crate::common::scratch::free_bytes)
}

/// How much all the uploads together write between two looks at the free
/// space.
const DISK_FLOOR_RECHECK_BYTES: u64 = 64 * 1024 * 1024;

fn recheck_bytes() -> u64 {
    #[cfg(test)]
    if let Some(bytes) = TEST_LOOKS.with(|looks| looks.borrow().as_ref().map(|(bytes, _)| *bytes)) {
        return bytes;
    }
    DISK_FLOOR_RECHECK_BYTES
}

/// What is counted for one disk. Each disk has its own: a count shared by
/// writers on different disks was reset by a look at one of them, and the
/// writes on the others were not looked at for as long as it took the first
/// to write 64 MiB again (security-review-2026-10-12.md SE-58).
struct DiskMeter {
    /// What every upload has written on the disk since its free space was
    /// last measured and found above the floor. One count for the whole
    /// process: each request looked only at its own 64 MiB, so N in parallel
    /// went N times past the floor before any of them looked
    /// (security-review-fixes-2026-10-10.md SD-50). A look that finds the disk
    /// under the floor leaves it as it is, so every write after it looks
    /// again, and refuses.
    unchecked: std::sync::atomic::AtomicU64,
    /// What [`ServerWrite`]s have admitted and not finished writing.
    reserved: std::sync::atomic::AtomicU64,
}

impl DiskMeter {
    const fn new() -> Self {
        Self { unchecked: std::sync::atomic::AtomicU64::new(0), reserved: std::sync::atomic::AtomicU64::new(0) }
    }
}

/// The meter of the disk under `dir` (its `st_dev`; one meter for a disk
/// that cannot be told). Made on first use and kept: a machine has a few
/// disks.
fn meter_for(dir: &std::path::Path) -> &'static DiskMeter {
    use std::os::unix::fs::MetadataExt;
    static METERS: std::sync::Mutex<Vec<(u64, &'static DiskMeter)>> = std::sync::Mutex::new(Vec::new());
    let device = dir
        .ancestors()
        .find_map(|dir| std::fs::metadata(dir).ok())
        .map(|meta| meta.dev())
        .unwrap_or(u64::MAX);
    let mut meters = METERS.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((_, meter)) = meters.iter().find(|(known, _)| *known == device) {
        return meter;
    }
    let meter: &'static DiskMeter = Box::leak(Box::new(DiskMeter::new()));
    meters.push((device, meter));
    meter
}

/// Holds an upload to the free-space floor while it is written: checked
/// before the first byte (with what is known to be coming) and again every
/// [`DISK_FLOOR_RECHECK_BYTES`] of what all uploads write on its disk.
pub(crate) struct DiskFloor {
    dir: PathBuf,
    floor: u64,
    meter: &'static DiskMeter,
}

impl DiskFloor {
    /// `incoming` is what is known to be on its way (0 when the size is not
    /// known up front).
    pub(crate) fn enter(incoming: u64) -> Result<Self, StorageFull> {
        Self::enter_at(upload_temp_root(), incoming)
    }

    /// The same floor for a write that lands somewhere other than the upload
    /// staging area: the disk measured is the one under `dir`, which need not
    /// exist yet (a pool's derivative directories are not on the staging
    /// disk when the pools are on their own), and it is counted with the
    /// writes on that disk.
    pub(crate) fn enter_at(dir: PathBuf, incoming: u64) -> Result<Self, StorageFull> {
        let floor = min_free_bytes_for(&dir);
        let meter = meter_for(&dir);
        Self::at(dir, floor, incoming, meter)
    }

    fn at(dir: PathBuf, floor: u64, incoming: u64, meter: &'static DiskMeter) -> Result<Self, StorageFull> {
        let guard = Self { dir, floor, meter };
        guard.ensure(incoming)?;
        Ok(guard)
    }

    /// What is free on the disk, less what the server's own writes have
    /// reserved, must stay above the floor with `incoming` more.
    fn ensure(&self, incoming: u64) -> Result<(), StorageFull> {
        if self.floor == 0 {
            return Ok(());
        }
        // The staging root is made on first use; until then its nearest
        // existing ancestor is on the same disk.
        let reserved = self.meter.reserved.load(std::sync::atomic::Ordering::SeqCst);
        match free_under(&self.dir) {
            Some(free) if free < self.floor.saturating_add(incoming).saturating_add(reserved) => {
                Err(StorageFull)
            }
            // A disk that cannot be measured is not refused.
            _ => Ok(()),
        }
    }

    /// Note `bytes` written; once all uploads on the disk have written past
    /// the recheck interval, look again.
    pub(crate) fn wrote(&mut self, bytes: u64) -> Result<(), StorageFull> {
        use std::sync::atomic::Ordering::Relaxed;
        let unchecked = &self.meter.unchecked;
        let total = unchecked.fetch_add(bytes, Relaxed).saturating_add(bytes);
        if total < recheck_bytes() {
            return Ok(());
        }
        self.ensure(0)?;
        // Only what this look has seen: others have written meanwhile.
        saturating_sub(unchecked, total, Relaxed);
        Ok(())
    }
}

#[cfg(test)]
mod disk_floor_tests {
    use super::*;

    fn meter() -> &'static DiskMeter {
        Box::leak(Box::new(DiskMeter::new()))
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
        assert_eq!(refused, StorageFull);
        // A directory not made yet is measured by the one above it.
        assert!(DiskFloor::at(dir.join("not-made-yet/below"), 1, 0, meter()).is_ok());

        // Past the floor while writing: noticed at the next recheck.
        let mut floor = DiskFloor::at(dir.clone(), 1, 0, meter()).unwrap();
        floor.floor = u64::MAX;
        assert!(floor.wrote(1).is_ok(), "between checks");
        let refused = floor.wrote(DISK_FLOOR_RECHECK_BYTES).err().unwrap();
        assert_eq!(refused, StorageFull);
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
        assert_eq!(uploads[3].wrote(each).err(), Some(StorageFull));
        // Every one of them looks at its next write, not only after another 64 MiB.
        for upload in &mut uploads {
            assert_eq!(upload.wrote(1).err(), Some(StorageFull));
        }
        // A disk that is fine resets the count: the next look is 64 MiB away.
        for upload in &mut uploads {
            upload.floor = 1;
        }
        assert!(uploads[0].wrote(1).is_ok());
        assert_eq!(together.unchecked.load(std::sync::atomic::Ordering::Relaxed), 0, "counted from zero again");
        assert!(uploads[1].wrote(DISK_FLOOR_RECHECK_BYTES - 1).is_ok());
    }

    /// SE-58: the count of what is unchecked is one per disk: a look at one
    /// disk does not wipe what has been written on another since its own.
    #[test]
    fn each_disk_counts_its_own_writes() {
        let dir = std::env::temp_dir();
        let (x, y) = (meter(), meter());
        let mut on_x = DiskFloor::at(dir.clone(), 1, 0, x).unwrap();
        let mut on_y = DiskFloor::at(dir.clone(), 1, 0, y).unwrap();
        on_y.wrote(1024).unwrap();
        // x writes past the interval and looks: its count starts again.
        on_x.wrote(DISK_FLOOR_RECHECK_BYTES).unwrap();
        assert_eq!(x.unchecked.load(std::sync::atomic::Ordering::Relaxed), 0);
        assert_eq!(y.unchecked.load(std::sync::atomic::Ordering::Relaxed), 1024, "y's count is y's own");
        // And the meters the writers get are told apart by the disk: a
        // directory not made yet is on its ancestor's, /proc is another.
        let tmp = std::env::temp_dir();
        assert!(std::ptr::eq(meter_for(&tmp), meter_for(&tmp.join("not-made-yet/below"))));
        assert!(!std::ptr::eq(meter_for(&tmp), meter_for(std::path::Path::new("/proc"))));
    }

    /// SE-59: what a server-side write is admitted for stays reserved until
    /// it is done, so copies at the same moment are measured against what
    /// is left, not each against all of it.
    #[test]
    fn server_writes_in_parallel_are_reserved_together() {
        let dir = std::env::temp_dir();
        let free = crate::common::scratch::free_bytes(&dir).expect("the temp dir's disk is measurable");
        let each = free / 4;
        // Room for one of them and half of the next.
        let floor = free - each * 3 / 2;
        let disk = meter();
        let first = ServerWrite::reserve(dir.clone(), floor, each, disk).expect("room for the first");
        assert!(ServerWrite::reserve(dir.clone(), floor, each, disk).is_err(), "the second is past the floor");
        assert_eq!(
            disk.reserved.load(std::sync::atomic::Ordering::SeqCst),
            each,
            "a refused one reserves nothing"
        );
        // An upload entering meanwhile counts it too.
        assert_eq!(DiskFloor::at(dir.clone(), floor, each, disk).err(), Some(StorageFull));
        drop(first);
        assert_eq!(disk.reserved.load(std::sync::atomic::Ordering::SeqCst), 0);
        // Done: the next one has room again.
        let _again = ServerWrite::reserve(dir, floor, each, disk).expect("room once the first is done");
    }

    /// SE-59: a job that writes by itself is stopped when the disk goes under
    /// the floor, and not before.
    #[tokio::test]
    async fn a_running_job_is_told_when_the_disk_is_under_the_floor() {
        let dir = std::env::temp_dir().join("disk-floor-watch");
        let every = std::time::Duration::from_millis(5);
        let _plenty = FloorUnderForTest::set(&dir, 1);
        assert!(!is_under_floor(&dir));
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(50), until_under_floor(dir.clone(), every))
                .await
                .is_err(),
            "a disk above the floor does not end the wait"
        );
        drop(_plenty);
        let _scarce = FloorUnderForTest::set(&dir, u64::MAX);
        assert!(is_under_floor(&dir));
        tokio::time::timeout(std::time::Duration::from_secs(5), until_under_floor(dir.clone(), every))
            .await
            .expect("a disk under the floor ends the wait");
    }

    /// SE-58, SE-59: the writers of a user's bytes keep the floor, the ones
    /// that receive them and the ones that make them on the server (a copy,
    /// a job's output, a download's take-in). A writer added later is added
    /// to this list. A job's outputs are reserved when it starts
    /// (`user_jobs/mod.rs`), whatever engine makes them: the upscale's own
    /// copy out of a workspace went with the local engine.
    #[test]
    fn the_writers_of_a_users_bytes_enter_the_floor() {
        for file in [
            "src/api/upload.rs",
            "src/api/shares/write.rs",
            "src/ai_chat/uploads.rs",
            "src/ai_chat/server_ports.rs",
            "src/fsops/staging.rs",
            "src/storage/native.rs",
            "src/services/user_jobs/mod.rs",
            "src/ai_chat/operations.rs",
            "src/ai_chat/safety.rs",
        ] {
            let text = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(file)).unwrap();
            let enters = crate::common::source_scan::production_lines(&text)
                .into_iter()
                .any(|(_, line)| line.contains("DiskFloor::enter") || line.contains("admit_server_write"));
            assert!(enters, "{file} writes a user's bytes and does not enter the DiskFloor");
        }
    }
}

