use crate::common::event::FsEvent;
use crate::common::inode::FileKind;
use crate::common::metadata::MetadataStore;
use crate::storage::Storage;
use crate::workers::catch_up::{CatchUp, Wake};
use crate::workers::media_jobs::{self, MediaJobClass};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::{broadcast, Semaphore};

const MAX_THUMBNAIL_WORKERS: usize = 20;

/// Inodes with a generation already running, and whether another event asked
/// for a rerun while it ran. The event bus happily delivers several
/// `FileCreated`/`FileModified` for one upload (VFS write, mirror, metadata
/// refresh); without this each one would decode the file again.
fn inflight_inodes() -> &'static Mutex<HashMap<u64, bool>> {
    static INFLIGHT: OnceLock<Mutex<HashMap<u64, bool>>> = OnceLock::new();
    INFLIGHT.get_or_init(|| Mutex::new(HashMap::new()))
}

/// RAII claim on one inode's thumbnail generation.
struct InflightGuard(u64);

impl InflightGuard {
    /// `None` when another task already holds this inode; that task is asked
    /// to run once more, so a file modified mid-generation is not missed.
    fn claim(ino: u64) -> Option<Self> {
        let mut inflight = inflight_inodes().lock().ok()?;
        match inflight.entry(ino) {
            std::collections::hash_map::Entry::Occupied(mut entry) => {
                entry.insert(true);
                None
            }
            std::collections::hash_map::Entry::Vacant(entry) => {
                entry.insert(false);
                Some(InflightGuard(ino))
            }
        }
    }

    /// Whether an event arrived during the run, clearing the request.
    fn take_rerun(&self) -> bool {
        let Ok(mut inflight) = inflight_inodes().lock() else {
            return false;
        };
        inflight
            .get_mut(&self.0)
            .map(|rerun| std::mem::replace(rerun, false))
            .unwrap_or(false)
    }
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        if let Ok(mut inflight) = inflight_inodes().lock() {
            inflight.remove(&self.0);
        }
    }
}

fn thumbnail_worker_count() -> usize {
    if let Some(raw) = crate::common::env::env_optional_string("FS_THUMBNAIL_WORKERS") {
        if let Ok(value) = raw.parse::<usize>() {
            if value > 0 {
                return value.min(MAX_THUMBNAIL_WORKERS);
            }
        }
    }

    std::thread::available_parallelism()
        .map(|n| n.get().clamp(1, MAX_THUMBNAIL_WORKERS))
        .unwrap_or(2)
}

async fn remove_cached_thumbnails(storage: &Storage, uuid: &str) {
    for path in storage.get_thumbnail_paths(uuid) {
        let marker = crate::common::thumbnail::heic_primary_cache_marker_path(&path);
        let negative = crate::common::thumbnail::thumbnail_negative_marker_path(&path);
        let _ = tokio::fs::remove_file(path).await;
        let _ = tokio::fs::remove_file(marker).await;
        let _ = tokio::fs::remove_file(negative).await;
    }
}

async fn refresh_zip_metadata(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    read_path: std::path::PathBuf,
    inode: Arc<crate::common::inode::Inode>,
) {
    if let Some(rich_meta) =
        crate::common::metadata_extractor::extract_inode_rich_metadata(&read_path, &inode.name).await
    {
        if let Err(e) = metadata.set_rich_metadata(inode.id, Some(rich_meta)) {
            tracing::warn!(
                name = inode.name,
                error = %e,
                "thumbnail worker failed to update ZIP rich metadata"
            );
        }
    }
}

/// Generate the thumbnail for one inode. `Ok(true)` when a thumbnail was
/// written; `Ok(false)` when there was nothing to do — not a file, not a
/// thumbnail-able type, or a type the decoders produce nothing for (audio
/// without cover art). The last case leaves a negative marker so the
/// reconcile pass does not redo the work every half hour.
pub(crate) async fn generate_for_inode(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    storage: Storage,
    event_tx: &broadcast::Sender<FsEvent>,
    ino: u64,
    class: MediaJobClass,
) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
    let Some(inode) = metadata.get_inode(ino)? else {
        return Ok(false);
    };
    if inode.kind != FileKind::File {
        return Ok(false);
    }

    let Some(uuid) = inode.file_uuid.as_deref() else {
        return Ok(false);
    };
    if uuid.chars().all(|c| c.is_ascii_digit()) {
        return Ok(false);
    }

    let ext = inode.name.rsplit('.').next().unwrap_or("").to_lowercase();
    let Some(read_path) = storage.get_read_path(uuid) else {
        tracing::warn!(uuid, "thumbnail worker: read path not found");
        return Ok(false);
    };

    if ext == "zip" {
        refresh_zip_metadata(metadata, read_path, inode).await;
        return Ok(false);
    }

    if !crate::api::files::is_thumbnail_supported_ext(&ext) {
        remove_cached_thumbnails(&storage, uuid).await;
        return Ok(false);
    }

    remove_cached_thumbnails(&storage, uuid).await;
    let thumb_paths = storage.get_thumbnail_paths(uuid);
    if thumb_paths.is_empty() {
        return Ok(false);
    }

    let _permit = media_jobs::acquire(class).await;
    let Some(thumb_data) = crate::api::files::generate_thumbnail_data(&read_path, &ext).await
    else {
        tracing::debug!(
            name = inode.name,
            uuid,
            "thumbnail worker: generation returned nothing"
        );
        for path in &thumb_paths {
            if let Some(parent) = path.parent() {
                tokio::fs::create_dir_all(parent).await?;
            }
            let marker = crate::common::thumbnail::thumbnail_negative_marker_path(path);
            tokio::fs::write(marker, b"").await?;
        }
        return Ok(false);
    };

    for path in &thumb_paths {
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        tokio::fs::write(path, &thumb_data).await?;
        if matches!(ext.as_str(), "heic" | "heif") {
            let marker = crate::common::thumbnail::heic_primary_cache_marker_path(path);
            tokio::fs::write(marker, b"").await?;
        }
    }

    // Tell listing clients the thumbnail exists now. A file shows up in a
    // listing the moment it is written, seconds before its thumbnail is ready;
    // without this the browser would keep the icon it fell back to until the
    // listing changed for some unrelated reason. No content pipeline reacts to
    // this event, by design (see `FsEvent::AttributesChanged`).
    let _ = event_tx.send(FsEvent::AttributesChanged {
        ino: inode.id,
        parent_ino: inode.parent_id,
    });

    tracing::info!(
        name = inode.name,
        bytes = thumb_data.len(),
        "thumbnail worker saved a thumbnail"
    );
    // The full-size decode above is exactly the kind of burst glibc keeps.
    crate::common::mem::trim_heap_throttled();
    Ok(true)
}

pub async fn start_thumbnail_worker(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    storage: Storage,
    event_tx: broadcast::Sender<FsEvent>,
    mut event_rx: broadcast::Receiver<FsEvent>,
) {
    let worker_count = thumbnail_worker_count();
    let semaphore = Arc::new(Semaphore::new(worker_count));
    tracing::info!(worker_count, "thumbnail worker started, listening for FsEvents");

    // The broadcast receiver must never wait on a permit: while it did, a
    // burst of uploads overflowed the 1,024-slot bus and events were dropped
    // (`Lagged`). Inodes are handed to a deep mpsc queue and a separate task
    // pulls them through the semaphore (efficiency-fixes-2026-09-19.md 段 4).
    let (work_tx, mut work_rx) = tokio::sync::mpsc::channel::<u64>(WORK_QUEUE_DEPTH);
    {
        let metadata = metadata.clone();
        let storage = storage.clone();
        let event_tx = event_tx.clone();
        tokio::spawn(async move {
            while let Some(ino) = work_rx.recv().await {
                let Ok(permit) = semaphore.clone().acquire_owned().await else {
                    break;
                };
                let metadata = metadata.clone();
                let storage = storage.clone();
                let event_tx = event_tx.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    let Some(inflight) = InflightGuard::claim(ino) else {
                        tracing::debug!(ino, "thumbnail worker: generation already running");
                        return;
                    };
                    loop {
                        if let Err(e) = generate_for_inode(
                            metadata.clone(),
                            storage.clone(),
                            &event_tx,
                            ino,
                            MediaJobClass::Thumbnail,
                        )
                        .await
                        {
                            tracing::error!(ino, error = %e, "thumbnail worker failed");
                        }
                        if !inflight.take_rerun() {
                            break;
                        }
                    }
                });
            }
        });
    }

    while let Some(event) = THUMBNAIL_CATCH_UP.recv(&mut event_rx).await {
        let ino = match event {
            FsEvent::FileCreated { ino, .. } | FsEvent::FileModified { ino, .. } => ino,
            FsEvent::FileDeleted {
                file_uuid: Some(uuid),
                ..
            } => {
                // Thumbnails are keyed by uuid: only remove them once no
                // inode (hard link) refers to that content any more.
                if !crate::util::uuid_still_referenced(metadata.as_ref(), &uuid) {
                    remove_cached_thumbnails(&storage, &uuid).await;
                }
                continue;
            }
            _ => continue,
        };

        if let Err(error) = work_tx.try_send(ino) {
            // Full queue: the backfill pass regenerates what this drops, so
            // shedding here beats stalling the event bus — and it is a drop
            // like a lag, so the pass runs as soon as the burst is over.
            tracing::warn!(ino, %error, "thumbnail worker work queue is full; dropping event");
            THUMBNAIL_CATCH_UP.request();
        }
    }
}

/// Dropped events of the thumbnail worker; the pass that finds what they
/// named is the reconcile sweep.
static THUMBNAIL_CATCH_UP: CatchUp = CatchUp::new("thumbnail worker");
/// Quiet time on the bus before a sweep after dropped events.
const CATCH_UP_SETTLE: std::time::Duration = std::time::Duration::from_secs(60);

/// Depth of the per-worker hand-off queue between the event bus and the
/// bounded generation pool.
const WORK_QUEUE_DEPTH: usize = 8_192;

/// Delay before the first backfill pass, so the event-driven path gets first
/// refusal on anything that changed while the process was down.
const RECONCILE_FIRST_PASS_DELAY: std::time::Duration = std::time::Duration::from_secs(120);
/// Gap between backfill passes.
const RECONCILE_PASS_INTERVAL: std::time::Duration = std::time::Duration::from_secs(30 * 60);
/// Inodes examined per pass (a stat each).
const RECONCILE_SCAN_PER_PASS: usize = 5_000;
/// Generations attempted per pass, so a large backlog drains over several
/// passes instead of monopolising the media slots in one go.
const RECONCILE_ATTEMPTS_PER_PASS: usize = 200;

/// Catches files whose thumbnail was never produced.
///
/// The endpoint used to generate on the first request, which hid every gap —
/// and turned each client retry into another decode
/// (media-job-queue-2026-09-16.md). Now that it only serves what
/// exists, the event-driven path needs the same safety net the RAG index has
/// (`rag_reconcile_worker`): the bus is a lossy broadcast, and a bulk import
/// can outrun a subscriber. This covers the file-grid thumbnail of every
/// type; photo previews have their own pass in `photo_preview_worker`.
pub async fn start_thumbnail_reconcile_worker(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    storage: Storage,
    event_tx: broadcast::Sender<FsEvent>,
) {
    tracing::info!(
        first_pass_secs = RECONCILE_FIRST_PASS_DELAY.as_secs(),
        interval_secs = RECONCILE_PASS_INTERVAL.as_secs(),
        "thumbnail reconcile worker started"
    );
    let mut wake = THUMBNAIL_CATCH_UP
        .next_pass(RECONCILE_FIRST_PASS_DELAY, CATCH_UP_SETTLE)
        .await;
    let mut cursor = 0u64;
    loop {
        let outcome = match wake {
            Wake::Period => reconcile_pass(&metadata, &storage, &event_tx, &mut cursor).await,
            // The files the dropped events named can be anywhere in the tree
            // (new ones at its far end), and a pass only looks at the next
            // window of it. So after a drop, walk all of it once (PA-64).
            Wake::Requested => reconcile_sweep(&metadata, &storage, &event_tx).await,
        };
        if outcome.attempted > 0 {
            tracing::info!(
                generated = outcome.generated,
                attempted = outcome.attempted,
                after_dropped_events = wake == Wake::Requested,
                "thumbnail reconcile pass generated backfills"
            );
        }
        wake = THUMBNAIL_CATCH_UP
            .next_pass(RECONCILE_PASS_INTERVAL, CATCH_UP_SETTLE)
            .await;
    }
}

/// Every file of the tree, [`RECONCILE_ATTEMPTS_PER_PASS`] generations at a
/// time. They queue at the lowest media-job priority, like a pass's, so a
/// fresh upload still goes first.
async fn reconcile_sweep(
    metadata: &Arc<dyn MetadataStore + Send + Sync>,
    storage: &Storage,
    event_tx: &broadcast::Sender<FsEvent>,
) -> ReconcileOutcome {
    let mut cursor = 0u64;
    let mut total = ReconcileOutcome::default();
    loop {
        let outcome = reconcile_pass(metadata, storage, event_tx, &mut cursor).await;
        total.attempted += outcome.attempted;
        total.generated += outcome.generated;
        if outcome.wrapped || outcome.failed {
            return total;
        }
    }
}

#[derive(Default)]
struct ReconcileOutcome {
    /// Inodes the pass ran the generator for.
    attempted: usize,
    /// Of those, the ones that produced a thumbnail. The rest left a negative
    /// marker and are not retried until it expires or the file changes.
    generated: usize,
    /// The walk reached the last inode and starts over next time.
    wrapped: bool,
    /// The inodes could not be listed.
    failed: bool,
}

/// One pass over up to [`RECONCILE_SCAN_PER_PASS`] inodes from `cursor`.
/// Wraps back to the start once the walk runs out, so the whole tree is
/// revisited over time.
async fn reconcile_pass(
    metadata: &Arc<dyn MetadataStore + Send + Sync>,
    storage: &Storage,
    event_tx: &broadcast::Sender<FsEvent>,
    cursor: &mut u64,
) -> ReconcileOutcome {
    let mut scanned = 0usize;
    let mut outcome = ReconcileOutcome::default();

    while scanned < RECONCILE_SCAN_PER_PASS && outcome.attempted < RECONCILE_ATTEMPTS_PER_PASS {
        let page = match metadata.list_file_inos_after(*cursor, 500) {
            Ok(page) => page,
            Err(error) => {
                tracing::error!(%error, "thumbnail reconcile could not list inodes");
                outcome.failed = true;
                return outcome;
            }
        };
        if page.is_empty() {
            *cursor = 0;
            outcome.wrapped = true;
            break;
        }
        for ino in page {
            *cursor = ino;
            scanned += 1;
            if !needs_thumbnail(metadata.as_ref(), storage, ino) {
                continue;
            }
            // Backfill is catch-up work: it queues below previews and below
            // the indexers, so a large sweep never delays a fresh upload.
            outcome.attempted += 1;
            match generate_for_inode(
                metadata.clone(),
                storage.clone(),
                event_tx,
                ino,
                MediaJobClass::Index,
            )
            .await
            {
                Ok(true) => outcome.generated += 1,
                Ok(false) => {}
                Err(error) => {
                    tracing::warn!(ino, %error, "thumbnail reconcile failed for an inode");
                }
            }
            if outcome.attempted >= RECONCILE_ATTEMPTS_PER_PASS {
                break;
            }
        }
    }
    outcome
}

/// Whether this inode is a thumbnail-able file with nothing cached yet.
fn needs_thumbnail(
    metadata: &(dyn MetadataStore + Send + Sync),
    storage: &Storage,
    ino: u64,
) -> bool {
    let Ok(Some(inode)) = metadata.get_inode(ino) else {
        return false;
    };
    if inode.kind != FileKind::File {
        return false;
    }
    let Some(uuid) = inode.file_uuid.as_deref() else {
        return false;
    };
    if uuid.chars().all(|c| c.is_ascii_digit()) {
        return false;
    }
    let ext = inode.name.rsplit('.').next().unwrap_or("").to_lowercase();
    if ext == "zip" || !crate::api::files::is_thumbnail_supported_ext(&ext) {
        return false;
    }
    let paths = storage.get_thumbnail_paths(uuid);
    !paths.is_empty()
        && !paths.iter().any(|path| {
            path.exists()
                || crate::common::thumbnail::thumbnail_negative_marker_is_current(
                    &crate::common::thumbnail::thumbnail_negative_marker_path(path),
                )
        })
}
