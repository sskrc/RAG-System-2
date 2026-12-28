use crate::common::event::{AssetChange, FsEvent, PhotoEvent};
use crate::stores::settings_store::SettingsStore;
use crate::stores::photo_store::{derivative_status, PhotoAsset, PhotoStore};
use crate::fsops::FileOps;
use crate::storage::Storage;
use crate::services::context::AppContext;
use crate::services::photo_derivatives::DerivativeRuns;
use crate::common::catch_up::Wake;
use crate::common::arbiter::media::MediaJobClass;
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
    reason: AssetChange,
) {
    crate::common::event::send_photo_event(event_tx, asset.changed(reason));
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

/// Runs `work` (the database, and stats of the derivatives) on a blocking
/// thread. `None` when it panicked, which is logged where it did.
async fn off_the_runtime<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    tokio::task::spawn_blocking(work).await.ok()
}

/// Records where the asset's preview has got to, and tells the screens
/// (`reason`) with the row as it is now.
async fn preview_reached(app: &Arc<AppContext>, asset: &PhotoAsset, status: &'static str, error: Option<String>, reason: AssetChange) {
    let (app, asset) = (app.clone(), asset.clone());
    off_the_runtime(move || {
        // An asset that is waiting already is not written again.
        if status != derivative_status::PENDING || asset.derivative_status != derivative_status::PENDING {
            set_derivative_status(&app.photo_store, &asset, status, error.as_deref());
        }
        if let Ok(Some(updated)) = app.photo_store.get_asset(asset.id) {
            emit_asset_changed(&app.event_tx, &updated, reason);
        }
    })
    .await;
}

/// What the preview worker is asked to do.
enum PreviewWork {
    Make(PreviewJob),
    /// The asset's content lost a name: its previews go once no inode
    /// presents it any more.
    Forget(String),
    /// The whole cache went: the reconcile pass runs now.
    Rebuild { count: usize, reason: String },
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
    app: Arc<AppContext>,
    job: PreviewJob,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let (settings_store, photo_store, storage, files) =
        (app.settings.clone(), app.photo_store.clone(), app.storage.clone(), app.files.clone());
    let Some(asset) = tokio::task::spawn_blocking({
        let photo_store = photo_store.clone();
        move || photo_store.get_asset(job.asset_id)
    })
    .await??
    else {
        return Ok(());
    };
    let preview_enabled = settings_store.current().photo_derivative_generation_enabled;
    let heic_high_quality_enabled =
        settings_store.current().photo_heic_high_quality_enabled
            && crate::services::photo_derivatives::has_full_png(&asset);
    if !preview_enabled && !heic_high_quality_enabled {
        return Ok(());
    }

    if heic_high_quality_enabled {
        let made = crate::services::photo_derivatives::ensure_cached_photo_heic_high_quality(
            &app.derivative_runs,
            &storage,
            &files,
            &asset,
            job.class,
        )
        .await;
        app.derivative_runs.full_png_tried(&asset.file_uuid, matches!(made, Ok(Some(_))));
        match made {
            Ok(Some(path)) => tracing::info!(
                filename = asset.filename,
                path = %path.display(),
                "photo preview worker cached the high-quality PNG"
            ),
            Ok(None) => tracing::warn!(
                filename = asset.filename,
                uuid = asset.file_uuid,
                "photo preview worker: the original of the high-quality PNG was not found"
            ),
            Err(error) => tracing::error!(
                filename = asset.filename,
                uuid = asset.file_uuid,
                %error,
                "photo preview worker failed to cache the high-quality PNG"
            ),
        }
    }

    if !preview_enabled {
        return Ok(());
    }

    // Most triggers (photo event + index result + index scan) arrive for an
    // asset whose preview already exists. Answer those with a stat, not with
    // two status writes and two broadcasts.
    let current = off_the_runtime({
        let (storage, files, asset) = (storage.clone(), files.clone(), asset.clone());
        move || crate::services::photo_derivatives::fresh_cached_photo_preview(&storage, &files, &asset)
    })
    .await
    .flatten();
    if let Some(path) = current {
        if asset.derivative_status != derivative_status::READY {
            preview_reached(&app, &asset, derivative_status::READY, None, AssetChange::PreviewReady).await;
        }
        tracing::debug!(
            filename = asset.filename,
            path = %path.display(),
            "photo preview worker: preview already current"
        );
        return Ok(());
    }

    preview_reached(&app, &asset, derivative_status::PENDING, None, AssetChange::PreviewGenerating).await;
    let cache_generation = app.derivative_runs.generation();
    match crate::services::photo_derivatives::ensure_cached_photo_preview(
        &app.derivative_runs,
        &storage,
        &files,
        &settings_store,
        &asset,
        job.class,
    )
    .await
    {
        Ok(Some(path)) => {
            preview_reached(&app, &asset, derivative_status::READY, None, AssetChange::PreviewReady).await;
            tracing::info!(
                filename = asset.filename,
                path = %path.display(),
                "photo preview worker cached a preview"
            );
            crate::common::mem::trim_heap_throttled();
        }
        Ok(None) => {
            let why = derivative_status::ORIGINAL_NOT_FOUND.to_string();
            preview_reached(&app, &asset, derivative_status::ERROR, Some(why), AssetChange::PreviewMissing).await;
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
            if app.derivative_runs.generation() != cache_generation {
                tracing::info!(
                    filename = asset.filename,
                    error = %e,
                    "photo preview worker: cache dropped mid-run; left pending for the reconcile pass"
                );
                off_the_runtime(move || set_derivative_status(&photo_store, &asset, derivative_status::PENDING, None)).await;
                return Ok(());
            }
            preview_reached(&app, &asset, derivative_status::ERROR, Some(e.clone()), AssetChange::PreviewError).await;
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
    let settings_store = app.settings.clone();
    let photo_store = app.photo_store.clone();
    let storage = app.storage.clone();
    let files = app.files.clone();
    let worker_count = photo_preview_worker_count();
    let semaphore = Arc::new(Semaphore::new(worker_count));
    tracing::info!(worker_count, "photo preview worker started, listening for PhotoEvents");

    let (work_tx, mut work_rx) = crate::workers::fs_subscriber::queue::<PreviewWork>();
    // A lag asks the reconcile loop for a walk of the library.
    crate::workers::fs_subscriber::relay(
        &app.event_tx,
        app.catch_ups.clone(),
        |catch_ups| &catch_ups.photo_previews,
        work_tx.clone(),
        |event| match event {
            FsEvent::PhotoUpdate { event: PhotoEvent::AssetChanged { asset_id, reason, .. } } => {
                reason.route().preview.then_some(PreviewWork::Make(PreviewJob { asset_id, class: MediaJobClass::Preview }))
            }
            FsEvent::PhotoUpdate { event: PhotoEvent::AssetDeleted { file_uuid, .. } } => Some(PreviewWork::Forget(file_uuid)),
            FsEvent::PhotoUpdate { event: PhotoEvent::DerivativesInvalidated { count, reason } } => {
                Some(PreviewWork::Rebuild { count, reason })
            }
            // FileCreated / FileModified / Renamed used to be handled here too,
            // with a 3 s sleep while holding one of the 4 permits and no media
            // filter — a text-file upload blocked a slot for 3 s, and a 500-file
            // upload lagged the broadcast receiver. The photo event worker
            // emits `AssetChanged("filesystem_event")` after it upserts the
            // asset, which is the trigger that matters, so the raw file
            // events are no longer needed (efficiency-fixes-2026-09-19.md 段 2).
            _ => None,
        },
    );

    // The safety net for everything the event path cannot see; it feeds the
    // same queue, so backfills and uploads share one pool and one gate.
    let reconcile_notify = Arc::new(Notify::new());
    tokio::spawn(run_reconcile_loop(
        app.clone(),
        settings_store.clone(),
        photo_store.clone(),
        storage.clone(),
        files.clone(),
        work_tx,
        reconcile_notify.clone(),
    ));

    // The queue is pulled through the semaphore, so the relay never waits on
    // a permit.
    while let Some(work) = work_rx.recv().await {
        match work {
            PreviewWork::Make(job) => {
                let Ok(permit) = semaphore.clone().acquire_owned().await else {
                    break;
                };
                let app = app.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    if let Err(e) = generate_for_asset(app, job).await {
                        tracing::error!(asset_id = job.asset_id, error = %e, "photo preview worker failed");
                    }
                });
            }
            PreviewWork::Forget(file_uuid) => {
                // Previews are keyed by uuid. An asset can leave the library
                // while its file stays (moved out of the photo folders): the
                // previews go only with the file's last name.
                let metadata = metadata.clone();
                let uuid = file_uuid.clone();
                // Unanswered counts as named: nothing is removed on a guess.
                let named = off_the_runtime(move || metadata.uuid_is_named(&uuid)).await.unwrap_or(true);
                if !named {
                    crate::services::photo_derivatives::remove_cached_photo_previews(&storage, &file_uuid).await;
                }
            }
            PreviewWork::Rebuild { count, reason } => {
                // The whole cache went (a preview setting changed). Do not
                // wait for the next interval: rebuild now, from the start.
                tracing::info!(
                    count,
                    reason,
                    "photo preview worker: derivative cache dropped, running the reconcile pass now"
                );
                reconcile_notify.notify_one();
            }
        }
    }
}

/// Quiet time on the bus after the preview worker dropped events before the
/// reconcile walk that finds what they named (PA-329).
const PREVIEW_CATCH_UP_SETTLE: Duration = Duration::from_secs(60);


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
/// Assets queued per pass. Well below the queue's depth (`fs_subscriber::EVENT_QUEUE_CAPACITY`), so an upload burst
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
    app: Arc<AppContext>,
    settings_store: Arc<SettingsStore>,
    photo_store: Arc<PhotoStore>,
    storage: Storage,
    files: Arc<FileOps>,
    work_tx: mpsc::Sender<PreviewWork>,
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
            wake = app.catch_ups.photo_previews.next_pass(delay, PREVIEW_CATCH_UP_SETTLE) => {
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
            &app.derivative_runs,
            &settings_store,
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
    runs: &Arc<DerivativeRuns>,
    settings_store: &SettingsStore,
    photo_store: &Arc<PhotoStore>,
    storage: &Storage,
    files: &Arc<FileOps>,
    work_tx: &mpsc::Sender<PreviewWork>,
    cursor: &mut i64,
) -> ReconcileOutcome {
    let mut outcome = ReconcileOutcome::default();
    let preview_enabled = settings_store.current().photo_derivative_generation_enabled;
    let heic_enabled = settings_store.current().photo_heic_high_quality_enabled;
    if !preview_enabled && !heic_enabled {
        return outcome;
    }

    while outcome.scanned < RECONCILE_SCAN_PER_PASS {
        // The page's rows and the stats of its previews: on a blocking thread,
        // a page at a time.
        let page = off_the_runtime({
            let (runs, photo_store, storage, files) = (runs.clone(), photo_store.clone(), storage.clone(), files.clone());
            let after = *cursor;
            move || -> Result<Vec<(i64, bool)>, String> {
                let ids = photo_store.list_asset_ids_after(after, 500).map_err(|error| error.to_string())?;
                let lacks = |id| match photo_store.get_asset(id) {
                    Ok(Some(asset)) => needs_derivatives(&runs, &storage, &files, &asset, preview_enabled, heic_enabled),
                    _ => false,
                };
                Ok(ids.into_iter().map(|id| (id, lacks(id))).collect())
            }
        })
        .await
        .unwrap_or_else(|| Err("the page's look failed".to_string()));
        let page = match page {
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
        for (asset_id, lacks_derivatives) in page {
            *cursor = asset_id;
            outcome.scanned += 1;
            if !lacks_derivatives {
                continue;
            }
            // Backfill is catch-up work: it queues below the upload pipeline
            // and below the indexers.
            let job = PreviewJob {
                asset_id,
                class: MediaJobClass::Index,
            };
            if work_tx.send(PreviewWork::Make(job)).await.is_err() {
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
/// event when a missing original reappears). So is a full PNG that failed,
/// which the row does not say (`DerivativeRuns::full_png_failed_within`).
fn needs_derivatives(
    runs: &DerivativeRuns,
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
        && crate::services::photo_derivatives::has_full_png(asset)
        && !runs.full_png_failed_within(&asset.file_uuid, RECONCILE_ERROR_RETRY_AFTER)
        && crate::services::photo_derivatives::fresh_cached_photo_heic_high_quality(storage, files, asset)
            .is_none();
    preview_missing || heic_missing
}

#[cfg(test)]
mod tests {
    use super::{error_retry_due, RECONCILE_ERROR_RETRY_AFTER};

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
    fn a_full_png_that_failed_is_left_for_the_cooldown() {
        let runs = super::DerivativeRuns::default();
        assert!(!runs.full_png_failed_within("u", RECONCILE_ERROR_RETRY_AFTER), "never tried");
        runs.full_png_tried("u", false);
        assert!(runs.full_png_failed_within("u", RECONCILE_ERROR_RETRY_AFTER));
        assert!(!runs.full_png_failed_within("v", RECONCILE_ERROR_RETRY_AFTER), "another photo");
        assert!(!runs.full_png_failed_within("u", std::time::Duration::ZERO), "the cooldown passed");
        runs.full_png_tried("u", false);
        runs.full_png_tried("u", true);
        assert!(!runs.full_png_failed_within("u", RECONCILE_ERROR_RETRY_AFTER), "made since");
    }

    /// AR-72: the preview worker makes previews for a change of the file,
    /// the rescan, the analysis and an explicit request, and not for its own
    /// progress (which would loop). The vector follows the content only.
    #[test]
    fn a_change_says_who_acts_on_it() {
        use crate::common::event::AssetChange::*;
        for own in [PreviewGenerating, PreviewReady, PreviewMissing, PreviewError] {
            assert!(!own.route().preview && !own.route().vector, "{own:?}");
        }
        for source in [FileEvent, Rescan, Analysed] {
            assert!(source.route().preview && source.route().vector, "{source:?}");
        }
        // The regenerate endpoint and the rotate handler drop the cache and
        // ask: dropping the request would leave the derivative missing.
        assert!(PreviewRequested.route().preview && !PreviewRequested.route().vector);
    }
}
