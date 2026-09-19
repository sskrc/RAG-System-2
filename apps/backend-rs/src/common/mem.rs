//! Heap hygiene for the long-running processes.
//!
//! glibc's malloc keeps freed memory inside per-thread arenas: after a burst
//! of image decodes on the blocking pool the backend sat at 773 MB of
//! anonymous memory for a 12 MB database, 709 MB of it in 25 arena-shaped
//! mappings that nothing referenced any more
//! (efficiency-audit-2026-09-19.md C-1). `MALLOC_ARENA_MAX=2` (backend.env)
//! caps the arena count; `trim_heap` hands the freed tail back to the kernel
//! after the heavy work that created it.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Minimum spacing between trims; a trim walks the arenas, so once per burst
/// is plenty and once per thumbnail would be noise.
const MIN_INTERVAL: Duration = Duration::from_secs(5);

static LAST_TRIM_MS: AtomicU64 = AtomicU64::new(0);

/// Return freed heap pages to the OS (glibc only; a no-op elsewhere).
pub fn trim_heap() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        // SAFETY: malloc_trim(0) only releases free memory at the top of the
        // arenas; it does not touch live allocations.
        unsafe {
            libc::malloc_trim(0);
        }
    }
    let _ = Instant::now();
}

/// `trim_heap`, but at most once per `MIN_INTERVAL`. Call after a batch of
/// decodes / model round-trips, not inside the per-item loop.
pub fn trim_heap_throttled() {
    let now_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let last = LAST_TRIM_MS.load(Ordering::Relaxed);
    if now_ms.saturating_sub(last) < MIN_INTERVAL.as_millis() as u64 {
        return;
    }
    if LAST_TRIM_MS
        .compare_exchange(last, now_ms, Ordering::Relaxed, Ordering::Relaxed)
        .is_ok()
    {
        trim_heap();
    }
}
