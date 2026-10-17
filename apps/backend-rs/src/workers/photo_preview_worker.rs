use crate::common::event::{FsEvent, PhotoEvent};
use crate::stores::config_store::ConfigStore;
use crate::stores::photo_store::{derivative_status, PhotoAsset, PhotoStore};
use crate::fsops::FileOps;
use crate::storage::Storage;
use crate::workers::catch_up::{CatchUp, Wake};
use crate::common::media_jobs::MediaJobClass;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{broadcast, mpsc, Notify, Semaphore};

const MAX_PHOTO_PREVIEW_WORKERS: usize = 4;

fn photo_preview_worker_count() -> usize {
    if let Some(raw) = crate::common::env::env_optional_string("PHOTO_PREVIEW_WORKERS") {
        if let Ok(value) = raw.parse::<usize>() {
            if value > 0 {
                return value.min(MAX_PHOTO_PREVIEW_WORKERS);
            }
        }
    }

    std::thread::available_parallelism()
        .map(|n| n.get().clamp(1, MAX_PHOTO_PREVIEW_WORKERS))
        .unwrap_or(2)
}

fn emit_asset_changed(
    event_tx: &broadcast::Sender<FsEvent>,
    asset: &crate::stores::photo_store::PhotoAsset,
    reason: &str,
) {
    let _ = event_tx.send(FsEvent::PhotoUpdate {
        event: PhotoEvent::AssetChanged {
            asset_id: asset.id,
            ino: asset.ino,
            file_uuid: asset.file_uuid.clone(),
            virtual_path: asset.virtual_path.clone(),
            media_type: asset.media_type.clone(),
            status: asset.photo_index_status.clone(),
            reason: reason.to_string(),
        },
    });
}

/// Write the derivative status and say so when it fails. `let _ =` here is
/// how "generating" and "missing" failed the schema CHECK for months without
/// anyone noticing (photo-preview-cache-loss-2026-09-20.md).
fn set_derivative_status(photo_store: &PhotoStore, asset: &PhotoAsset, status: &str, error: Option<&str>) {
    if let Err(e) = photo_store.mark_asset_derivative_status(asset.id, status, error) {
        tracing::error!(
            asset_id = asset.id,
            filename = asset.filename,
            status,
            error = %e,
            "photo preview worker could not record the derivative status"
        );
    }
}

fn should_generate_preview(reason: &str) -> bool {
    // Ignore preview-status updates emitted by this worker itself so we do
    // not recursively retrigger preview generation for the same asset.
    !reason.starts_with("preview_")
}

/// One unit of work for the generation pool: which asset, and which media-job
/// class its ffmpeg / ImageMagick run queues under. The upload pipeline uses
/// `Preview`; the reconcile pass uses `Index`, the lowest class, so catch-up
/// work never delays a fresh upload's preview.
#[derive(Clone, Copy, Debug)]
struct PreviewJob {
    asset_id: i64,
    class: MediaJobClass,
}

async fn generate_for_asset(
    config_store: Arc<ConfigStore>,
    photo_store: Arc<PhotoStore>,
    storage: Storage,
    files: Arc<FileOps>,
    event_tx: broadcast::Sender<FsEvent>,
    job: PreviewJob,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let Some(asset) = photo_store.get_asset(job.asset_id)? else {
        return Ok(());
    };
    let preview_enabled = crate::services::photo_derivatives::photo_derivative_generation_enabled(&config_store);
    let heic_high_quality_enabled =
        crate::services::photo_derivatives::photo_heic_high_quality_enabled(&config_store)
            && crate::services::photo_derivatives::is_heic_asset(&asset);
    if !preview_enabled && !heic_high_quality_enabled {
        return Ok(());
    }

    if heic_high_quality_enabled {
        match crate::services::photo_derivatives::ensure_cached_photo_heic_high_quality(
            &storage,
            &files,
            &asset,
            job.class,
        )
        .await
        {
            Ok(Some(path)) => tracing::info!(
                filename = asset.filename,
                path = %path.display(),
                "photo preview worker cached the HEIC high-quality PNG"
            ),
            Ok(None) => tracing::warn!(
                filename = asset.filename,
                uuid = asset.file_uuid,
                "photo preview worker: HEIC original not found"
            ),
            Err(error) => tracing::error!(
                filename = asset.filename,
                uuid = asset.file_uuid,
                %error,
                "photo preview worker failed to cache the HEIC high-quality PNG"
            ),
        }
    }

    if !preview_enabled {
        return Ok(());
    }

    // Most triggers (photo event + index result + index scan) arrive for an
    // asset whose preview already exists. Answer those with a stat, not with
    // two status writes and two broadcasts.
    if let Some(path) = crate::services::photo_derivatives::fresh_cached_photo_preview(&storage, &files, &asset) {
        if asset.derivative_status != derivative_status::READY {
            set_derivative_status(&photo_store, &asset, derivative_status::READY, None);
            if let Ok(Some(updated)) = photo_store.get_asset(asset.id) {
                emit_asset_changed(&event_tx, &updated, "preview_ready");
            }
        }
        tracing::debug!(
            filename = asset.filename,
            path = %path.display(),
            "photo preview worker: preview already current"
        );
        return Ok(());
    }

    if asset.derivative_status != derivative_status::PENDING {
        set_derivative_status(&photo_store, &asset, derivative_status::PENDING, None);
    }
    if let Ok(Some(updated)) = photo_store.get_asset(asset.id) {
        emit_asset_changed(&event_tx, &updated, "preview_generating");
    }
    let cache_generation = crate::services::photo_derivatives::derivative_cache_generation();
    match crate::services::photo_derivatives::ensure_cached_photo_preview(
        &storage,
        &files,
        &config_store,
        &asset,
        job.class,
    )
    .await
    {
        Ok(Some(path)) => {
            set_derivative_status(&photo_store, &asset, derivative_status::READY, None);
            if let Ok(Some(updated)) = photo_store.get_asset(asset.id) {
                emit_asset_changed(&event_tx, &updated, "preview_ready");
            }
            tracing::info!(
                filename = asset.filename,
                path = %path.display(),
                "photo preview worker cached a preview"
            );
            crate::common::mem::trim_heap_throttled();
        }
        Ok(None) => {
            set_derivative_status(
                &photo_store,
                &asset,
                derivative_status::ERROR,
                Some(derivative_status::ORIGINAL_NOT_FOUND),
            );
            if let Ok(Some(updated)) = photo_store.get_asset(asset.id) {
                emit_asset_changed(&event_tx, &updated, "preview_missing");
            }
            tracing::warn!(
                filename = asset.filename,
                uuid = asset.file_uuid,
                "photo preview worker: original file not found"
            );
        }
        Err(e) => {
            // A cache drop (`invalidate_photo_derivatives`) that lands while
            // this run is writing takes the output directory away under
            // ffmpeg, and the rename of the temp file fails. That is not this
            // asset's fault: leave it `pending` for the reconcile pass the
            // drop has just requested, instead of parking it in `error`
            // (seen on dev with two settings changes 70 s apart).
            if crate::services::photo_derivatives::derivative_cache_generation() != cache_generation {
                tracing::info!(
                    filename = asset.filename,
                    error = %e,
                    "photo preview worker: cache dropped mid-run; left pending for the reconcile pass"
                );
                set_derivative_status(&photo_store, &asset, derivative_status::PENDING, None);
                return Ok(());
            }
            set_derivative_status(&photo_store, &asset, derivative_status::ERROR, Some(&e));
            if let Ok(Some(updated)) = photo_store.get_asset(asset.id) {
                emit_asset_changed(&event_tx, &updated, "preview_error");
            }
            tracing::error!(
                filename = asset.filename,
                uuid = asset.file_uuid,
                error = %e,
                "photo preview worker failed to cache a preview"
            );
        }
    }

    Ok(())
}

pub async fn start_photo_preview_worker(
    app: Arc<crate::services::context::AppContext>,
) {
    let metadata = app.metadata.clone();
    let config_store = app.config_store.clone();
    let photo_store = app.photo_store.clone();
    let storage = app.storage.clone();
    let files = app.files.clone();
    let event_tx = app.event_tx.clone();
    let mut event_rx = app.event_tx.subscribe();
    let worker_count = photo_preview_worker_count();
    let semaphore = Arc::new(Semaphore::new(worker_count));
    tracing::info!(worker_count, "photo preview worker started, listening for PhotoEvents");

    // Same shape as the thumbnail worker: the broadcast receiver only
    // forwards, a separate task takes permits, so a burst cannot lag the bus.
    let (work_tx, mut work_rx) = mpsc::channel::<PreviewJob>(WORK_QUEUE_DEPTH);
    {
        let config_store = config_store.clone();
        let photo_store = photo_store.clone();
        let storage = storage.clone();
        let files = files.clone();
        let event_tx = event_tx.clone();
        tokio::spawn(async move {
            while let Some(job) = work_rx.recv().await {
                let Ok(permit) = semaphore.clone().acquire_owned().await else {
                    break;
                };
                let config_store = config_store.clone();
                let photo_store = photo_store.clone();
                let storage = storage.clone();
                let files = files.clone();
                let event_tx = event_tx.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    if let Err(e) = generate_for_asset(
                        config_store,
                        photo_store,
                        storage,
                        files,
                        event_tx,
                        job,
                    )
                    .await
                    {
                        tracing::error!(asset_id = job.asset_id, error = %e, "photo preview worker failed");
                    }
                });
            }
        });
    }

    // The safety net for everything the event path cannot see; it feeds the
    // same queue, so backfills and uploads share one pool and one gate.
    let reconcile_notify = Arc::new(Notify::new());
    tokio::spawn(run_reconcile_loop(
        config_store.clone(),
        photo_store.clone(),
        storage.clone(),
        files.clone(),
        work_tx.clone(),
        reconcile_notify.clone(),
    ));

    // A lag asks the reconcile loop for a walk of the library
    // (PREVIEW_CATCH_UP).
    while let Some(event) = PREVIEW_CATCH_UP.recv(&mut event_rx).await {
        match event {
            FsEvent::PhotoUpdate {
                event:
                    PhotoEvent::AssetChanged {
                        asset_id, reason, ..
                    },
            } => {
                if !should_generate_preview(&reason) {
                    continue;
                }
                let job = PreviewJob {
                    asset_id,
                    class: MediaJobClass::Preview,
                };
                if let Err(error) = work_tx.try_send(job) {
                    // A drop like a lag: the walk finds it once the burst is
                    // over.
                    tracing::warn!(asset_id, %error, "photo preview work queue is full; dropping event");
                    PREVIEW_CATCH_UP.request();
                }
            }
            FsEvent::PhotoUpdate {
                event: PhotoEvent::AssetDeleted { file_uuid, .. },
            } => {
                // Previews are keyed by uuid; another inode (hard link) may
                // still present the same content.
                if !metadata.uuid_in_use(&file_uuid) {
                    crate::services::photo_derivatives::remove_cached_photo_previews(&storage, &file_uuid).await;
                }
            }
            FsEvent::PhotoUpdate {
                event: PhotoEvent::DerivativesInvalidated { count, reason },
            } => {
                // The whole cache went (a preview setting changed). Do not
                // wait for the next interval: rebuild now, from the start.
                tracing::info!(
                    count,
                    reason,
                    "photo preview worker: derivative cache dropped, running the reconcile pass now"
                );
                reconcile_notify.notify_one();
            }
            // FileCreated / FileModified / Renamed used to be handled here too,
            // with a 3 s sleep while holding one of the 4 permits and no media
            // filter — a text-file upload blocked a slot for 3 s, and a 500-file
            // upload lagged the broadcast receiver. The photo event worker
            // emits `AssetChanged("filesystem_event")` after it upserts the
            // asset, which is the trigger that matters, so the raw file
            // events are no longer needed (efficiency-fixes-2026-09-19.md 段 2).
            _ => {}
        }
    }
}

/// Dropped events of the preview worker; the pass that finds what they
/// named is the reconcile walk (PA-329).
static PREVIEW_CATCH_UP: CatchUp = CatchUp::new("photo preview worker");
/// Quiet time on the bus before that walk.
const PREVIEW_CATCH_UP_SETTLE: Duration = Duration::from_secs(60);

/// Depth of the hand-off queue between the event bus and the bounded
/// generation pool.
const WORK_QUEUE_DEPTH: usize = 8_192;

/// Delay before the first reconcile pass, so the event-driven path and the
/// startup `run_photo_index_scan` get first refusal on whatever changed while
/// the process was down.
const RECONCILE_FIRST_PASS_DELAY: Duration = Duration::from_secs(120);
/// Gap between passes when the previous one ran to the end of the library.
const RECONCILE_PASS_INTERVAL: Duration = Duration::from_secs(30 * 60);
/// Gap between passes while a pass stops at one of its caps: a whole-library
/// rebuild after a settings change drains in chunks a minute apart instead of
/// one chunk per half hour.
const RECONCILE_CATCH_UP_DELAY: Duration = Duration::from_secs(60);
/// Assets examined per pass (a row read and a few stats each).
const RECONCILE_SCAN_PER_PASS: usize = 20_000;
/// Assets queued per pass. Well below `WORK_QUEUE_DEPTH`, so an upload burst
/// arriving mid-pass still finds room in the queue.
const RECONCILE_QUEUE_PER_PASS: usize = 2_000;
/// How long an asset in `error` is left alone before a pass tries it again.
/// Retrying every pass would re-run a failing transcode every half hour;
/// never retrying would leave a transient failure (ffmpeg taken down by a
/// restart, a full disk) in place forever.
const RECONCILE_ERROR_RETRY_AFTER: Duration = Duration::from_secs(60 * 60);

/// Catches assets whose derivative is missing while their row says otherwise.
///
/// Derivatives are produced here only, on events, and the handlers serve
/// what exists (media-job-queue-2026-09-16.md). Whatever removes a derivative
/// without an event — a settings change that drops the cache, a manual
/// delete, a pool moved by hand — used to leave the asset `ready` forever:
/// the startup scan skips assets whose file is unchanged, and the bus has
/// nothing to say (photo-preview-cache-loss-2026-09-20.md). This is the same
/// safety net the file-grid thumbnails have
/// (`thumbnail_worker::start_thumbnail_reconcile_worker`): periodic, paged,
/// and woken at once by `PhotoEvent::DerivativesInvalidated`, or once the
/// bus has dropped events and gone quiet (PA-329).
async fn run_reconcile_loop(
    config_store: Arc<ConfigStore>,
    photo_store: Arc<PhotoStore>,
    storage: Storage,
    files: Arc<FileOps>,
    work_tx: mpsc::Sender<PreviewJob>,
    notify: Arc<Notify>,
) {
    tracing::info!(
        first_pass_secs = RECONCILE_FIRST_PASS_DELAY.as_secs(),
        interval_secs = RECONCILE_PASS_INTERVAL.as_secs(),
        "photo preview reconcile worker started"
    );
    let mut cursor = 0i64;
    let mut delay = RECONCILE_FIRST_PASS_DELAY;
    loop {
        let woken = tokio::select! {
            wake = PREVIEW_CATCH_UP.next_pass(delay, PREVIEW_CATCH_UP_SETTLE) => {
                wake == Wake::Requested
            }
            _ = notify.notified() => true,
        };
        if woken {
            // The whole cache went, or events were dropped and the assets
            // they named can be anywhere (new ones at the far end): start
            // over rather than from wherever the last pass stopped. A capped
            // pass is followed a minute later, so the walk reaches the end.
            cursor = 0;
        }
        let outcome = reconcile_pass(
            &config_store,
            &photo_store,
            &storage,
            &files,
            &work_tx,
            &mut cursor,
        )
        .await;
        if outcome.queued > 0 {
            tracing::info!(
                queued = outcome.queued,
                scanned = outcome.scanned,
                "photo preview reconcile pass queued backfills"
            );
        }
        delay = if outcome.capped {
            RECONCILE_CATCH_UP_DELAY
        } else {
            RECONCILE_PASS_INTERVAL
        };
    }
}

#[derive(Default)]
struct ReconcileOutcome {
    scanned: usize,
    queued: usize,
    /// The pass stopped at a cap with assets still unexamined, so the next
    /// one should follow soon.
    capped: bool,
}

/// One pass over up to [`RECONCILE_SCAN_PER_PASS`] assets from `cursor`,
/// queueing at most [`RECONCILE_QUEUE_PER_PASS`] backfills. Resets `cursor`
/// once the walk runs off the end, so the whole library is revisited over
/// time.
async fn reconcile_pass(
    config_store: &ConfigStore,
    photo_store: &PhotoStore,
    storage: &Storage,
    files: &FileOps,
    work_tx: &mpsc::Sender<PreviewJob>,
    cursor: &mut i64,
) -> ReconcileOutcome {
    let mut outcome = ReconcileOutcome::default();
    let preview_enabled = crate::services::photo_derivatives::photo_derivative_generation_enabled(config_store);
    let heic_enabled = crate::services::photo_derivatives::photo_heic_high_quality_enabled(config_store);
    if !preview_enabled && !heic_enabled {
        return outcome;
    }

    while outcome.scanned < RECONCILE_SCAN_PER_PASS {
        let page = match photo_store.list_asset_ids_after(*cursor, 500) {
            Ok(page) => page,
            Err(error) => {
                tracing::error!(%error, "photo preview reconcile could not list assets");
                return outcome;
            }
        };
        if page.is_empty() {
            *cursor = 0;
            return outcome;
        }
        for asset_id in page {
            *cursor = asset_id;
            outcome.scanned += 1;
            let asset = match photo_store.get_asset(asset_id) {
                Ok(Some(asset)) => asset,
                _ => continue,
            };
            if !needs_derivatives(
                storage,
                files,
                &asset,
                preview_enabled,
                heic_enabled,
            ) {
                continue;
            }
            // Backfill is catch-up work: it queues below the upload pipeline
            // and below the indexers.
            let job = PreviewJob {
                asset_id,
                class: MediaJobClass::Index,
            };
            if work_tx.send(job).await.is_err() {
                return outcome;
            }
            outcome.queued += 1;
            if outcome.queued >= RECONCILE_QUEUE_PER_PASS {
                outcome.capped = true;
                return outcome;
            }
        }
    }
    outcome.capped = true;
    outcome
}

/// Whether an `error` row is old enough for the reconcile pass to try again.
/// A row without a timestamp is treated as due.
fn error_retry_due(derivative_updated_at: Option<i64>, now: i64) -> bool {
    derivative_updated_at
        .is_none_or(|at| now - at >= RECONCILE_ERROR_RETRY_AFTER.as_secs() as i64)
}

fn unix_now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Whether `asset` lacks a derivative it should have. Rows in `error` are
/// retried only once [`RECONCILE_ERROR_RETRY_AFTER`] has passed; before that
/// they are left to the explicit retry (the regenerate button, or the file
/// event when a missing original reappears).
fn needs_derivatives(
    storage: &Storage,
    files: &FileOps,
    asset: &PhotoAsset,
    preview_enabled: bool,
    heic_enabled: bool,
) -> bool {
    if asset.derivative_status == derivative_status::ERROR
        && !error_retry_due(asset.derivative_updated_at, unix_now())
    {
        return false;
    }
    let preview_missing = preview_enabled
        && crate::services::photo_derivatives::photo_preview_extension(&asset.media_type).is_some()
        && crate::services::photo_derivatives::fresh_cached_photo_preview(storage, files, asset).is_none();
    let heic_missing = heic_enabled
        && crate::services::photo_derivatives::is_heic_asset(asset)
        && crate::services::photo_derivatives::fresh_cached_photo_heic_high_quality(storage, files, asset)
            .is_none();
    preview_missing || heic_missing
}

#[cfg(test)]
mod tests {
    use super::{error_retry_due, should_generate_preview, RECONCILE_ERROR_RETRY_AFTER};

    #[test]
    fn error_rows_are_retried_only_after_the_cooldown() {
        let cooldown = RECONCILE_ERROR_RETRY_AFTER.as_secs() as i64;
        let now = 1_800_000_000;
        // Just failed: leave it to the explicit retry.
        assert!(!error_retry_due(Some(now), now));
        assert!(!error_retry_due(Some(now - cooldown + 1), now));
        // Old enough (or never timestamped): the pass may try again.
        assert!(error_retry_due(Some(now - cooldown), now));
        assert!(error_retry_due(Some(now - 10 * cooldown), now));
        assert!(error_retry_due(None, now));
    }

    #[test]
    fn ignores_preview_status_events() {
        assert!(!should_generate_preview("preview_generating"));
        assert!(!should_generate_preview("preview_ready"));
        assert!(!should_generate_preview("preview_missing"));
        assert!(!should_generate_preview("preview_error"));
        assert!(!should_generate_preview("preview_regenerating"));
    }

    #[test]
    fn keeps_source_change_events() {
        assert!(should_generate_preview("filesystem_event"));
        assert!(should_generate_preview("index_result"));
        assert!(should_generate_preview("root_scan"));
        assert!(should_generate_preview("reindex_queued"));
    }

    #[test]
    fn acts_on_an_explicit_regenerate_request() {
        // The regenerate endpoint and the rotate handler no longer generate
        // anything themselves; they drop the cache and emit this reason, so
        // dropping it here would leave the derivative missing forever.
        assert!(should_generate_preview(
            crate::services::photo_derivatives::DERIVATIVE_REGENERATE_REASON
        ));
    }
}
