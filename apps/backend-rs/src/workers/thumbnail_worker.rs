use crate::common::event::FsEvent;
use crate::common::inode::FileKind;
use crate::fsops::FileOps;
use crate::storage::tree::TreeStore;
use crate::storage::Storage;
use crate::common::arbiter::media::{self, MediaJobClass};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::sync::{broadcast, Semaphore};

const MAX_THUMBNAIL_WORKERS: usize = 20;

/// Inodes with a generation already running, and whether another event asked
/// for a rerun while it ran. The event bus happily delivers several
/// `FileCreated`/`FileModified` for one upload (VFS write, mirror, metadata
/// refresh); without this each one would decode the file again. Each run of
/// the worker makes its own.
type Inflight = Arc<Mutex<HashMap<u64, bool>>>;

/// RAII claim on one inode's thumbnail generation.
struct InflightGuard {
    table: Inflight,
    ino: u64,
}

impl InflightGuard {
    /// `None` when another task already holds this inode; that task is asked
    /// to run once more, so a file modified mid-generation is not missed.
    fn claim(table: &Inflight, ino: u64) -> Option<Self> {
        let mut inflight = table.lock().ok()?;
        match inflight.entry(ino) {
            std::collections::hash_map::Entry::Occupied(mut entry) => {
                entry.insert(true);
                None
            }
            std::collections::hash_map::Entry::Vacant(entry) => {
                entry.insert(false);
                Some(InflightGuard { table: table.clone(), ino })
            }
        }
    }

    /// Whether an event arrived during the run, clearing the request.
    fn take_rerun(&self) -> bool {
        let Ok(mut inflight) = self.table.lock() else {
            return false;
        };
        inflight
            .get_mut(&self.ino)
            .map(|rerun| std::mem::replace(rerun, false))
            .unwrap_or(false)
    }
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        if let Ok(mut inflight) = self.table.lock() {
            inflight.remove(&self.ino);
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

/// Both thumbnails' places of `uuid` (the square one first).
fn every_thumbnail_path(storage: &Storage, uuid: &str) -> Vec<std::path::PathBuf> {
    let mut paths = storage.get_thumbnail_paths(uuid);
    paths.extend(storage.get_whole_thumbnail_paths(uuid));
    paths
}

/// The faces a photo's square thumbnail is cut around: the still picture's
/// faces the analysis found and nobody said are not faces. None for a file
/// that is no photo, or one not analysed yet (its thumbnail is made again when
/// it is: `photo_index_worker`).
pub(crate) fn face_boxes_of(photo_store: &crate::stores::photo_store::PhotoStore, uuid: &str) -> Vec<crate::common::thumbnail_maker::FaceBox> {
    let Ok(Some(asset)) = photo_store.get_asset_by_file_uuid(uuid) else {
        return Vec::new();
    };
    photo_store
        .list_asset_faces(asset.id)
        .unwrap_or_default()
        .into_iter()
        .filter(|face| face.frame_ms.is_none() && face.counted)
        .map(|face| crate::common::thumbnail_maker::FaceBox { x: face.bbox_x, y: face.bbox_y, w: face.bbox_w, h: face.bbox_h })
        .collect()
}

async fn remove_cached_thumbnails(storage: &Storage, uuid: &str) {
    for path in every_thumbnail_path(storage, uuid) {
        let marker = crate::common::thumbnail::heic_primary_cache_marker_path(&path);
        let negative = crate::common::thumbnail::thumbnail_negative_marker_path(&path);
        let _ = tokio::fs::remove_file(path).await;
        let _ = tokio::fs::remove_file(marker).await;
        let _ = tokio::fs::remove_file(negative).await;
    }
}

/// The part of a name the thumbnail type is decided by.
fn thumbnail_ext(name: &str) -> String {
    name.rsplit('.').next().unwrap_or("").to_lowercase()
}

/// Generate the thumbnail for one inode. `Ok(true)` when a thumbnail was
/// written; `Ok(false)` when there was nothing to do — not a file, not a
/// thumbnail-able type, or a type the decoders produce nothing for (audio
/// without cover art). The last case leaves a negative marker so the
/// reconcile pass does not redo the work every half hour.
pub(crate) async fn generate_for_inode(
    metadata: Arc<TreeStore>,
    storage: Storage,
    files: &FileOps,
    photo_store: &crate::stores::photo_store::PhotoStore,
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

    let uuid = inode.file_uuid.as_str();

    let ext = thumbnail_ext(&inode.name);
    // Held while the thumbnail is made (a host folder's file is read
    // through its descriptor).
    let readable = match files.read(&inode) {
        Ok(readable) => readable,
        Err(error) => {
            tracing::warn!(uuid, %error, "thumbnail worker: the file cannot be read");
            return Ok(false);
        }
    };
    let read_path = readable.path().to_path_buf();

    // A ZIP has no thumbnail; its listing (a fab package's layers) is the
    // media metadata worker's.
    if ext == "zip" {
        return Ok(false);
    }

    let thumb_paths = every_thumbnail_path(&storage, uuid);
    let row = crate::common::media_types::ext_info_at_async(&ext, &read_path).await;
    if row.and_then(crate::common::media_types::ExtInfo::thumb).is_none() {
        remove_cached_thumbnails(&storage, uuid).await;
        // Its name said it may have one and its bytes said not (a
        // TypeScript `.ts`): marked, so the reconcile does not read it again
        // every pass.
        if crate::common::thumbnail_maker::is_thumbnail_supported_ext(&ext) {
            write_negative_markers(&thumb_paths).await?;
        }
        return Ok(false);
    }
    if thumb_paths.is_empty() {
        return Ok(false);
    }

    // The old thumbnail stays until the new one replaces it. Removed first,
    // it was gone from every listing for as long as the generation waited
    // at the media-job gate (PA-144).
    let _permit = media::acquire(class).await;
    let faces = face_boxes_of(photo_store, uuid);
    let Some(thumbnails) = crate::common::thumbnail_maker::generate_thumbnails(&read_path, &ext, faces).await
    else {
        if !crate::common::converter::can_start() {
            // Not the file's doing: no converter could start (the converter
            // user is missing; security-review-2026-10-06.md SR-44). No
            // marker, so a later pass tries again once it exists.
            return Ok(false);
        }
        tracing::debug!(
            name = inode.name,
            uuid,
            "thumbnail worker: generation returned nothing"
        );
        // Whatever is cached was made from other content.
        remove_cached_thumbnails(&storage, uuid).await;
        write_negative_markers(&thumb_paths).await?;
        return Ok(false);
    };

    // The whole one first: the square one is what a listing waits for, and
    // the reconcile looks for (a pass that stops between the two makes both again).
    if !write_thumbnail(&storage.get_whole_thumbnail_paths(uuid), &thumbnails.whole, &ext, uuid).await?
        || !write_thumbnail(&storage.get_thumbnail_paths(uuid), &thumbnails.square, &ext, uuid).await?
    {
        return Ok(false);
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
        bytes = thumbnails.square.len(),
        "thumbnail worker saved a thumbnail"
    );
    // The full-size decode above is exactly the kind of burst glibc keeps.
    crate::common::mem::trim_heap_throttled();
    Ok(true)
}

/// Put one thumbnail in its places; `Ok(false)` when the disk is at its floor
/// (left for a later pass, no marker).
pub(crate) async fn write_thumbnail(
    paths: &[std::path::PathBuf],
    data: &[u8],
    ext: &str,
    uuid: &str,
) -> std::io::Result<bool> {
    for path in paths {
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        // The floor's room for the bytes about to be written.
        let _room = match path
            .parent()
            .map(|parent| crate::services::photo_derivatives::derivative_room(parent, data.len() as u64))
        {
            Some(Err(error)) => {
                tracing::warn!(uuid, %error, "thumbnail worker: no room for the thumbnail");
                return Ok(false);
            }
            Some(Ok(room)) => Some(room),
            None => None,
        };
        crate::storage::area::replace_derivative(path, data).await?;
        let heic_marker = crate::common::thumbnail::heic_primary_cache_marker_path(path);
        if crate::common::media_types::is_heif_extension(ext) {
            tokio::fs::write(heic_marker, b"").await?;
        } else {
            let _ = tokio::fs::remove_file(heic_marker).await;
        }
        let negative = crate::common::thumbnail::thumbnail_negative_marker_path(path);
        let _ = tokio::fs::remove_file(negative).await;
    }
    Ok(true)
}

/// Mark that a file has no thumbnail to make, for the reconcile pass.
async fn write_negative_markers(thumb_paths: &[std::path::PathBuf]) -> std::io::Result<()> {
    for path in thumb_paths {
        if let Some(parent) = path.parent() {
            tokio::fs::create_dir_all(parent).await?;
        }
        tokio::fs::write(crate::common::thumbnail::thumbnail_negative_marker_path(path), b"").await?;
    }
    Ok(())
}

/// What the thumbnail worker is asked to do.
enum ThumbnailWork {
    /// Make the inode's thumbnail (again).
    Make(u64),
    /// The content `uuid` lost a name: drop its thumbnails once no inode
    /// (hard link) refers to it any more.
    Forget(String),
}

pub async fn start_thumbnail_worker(
    app: Arc<crate::services::context::AppContext>,
) {
    let metadata = app.metadata.clone();
    let storage = app.storage.clone();
    let files = app.files.clone();
    let event_tx = app.event_tx.clone();
    let photo_store = app.photo_store.clone();
    let ops = app.ops_log();
    let worker_count = thumbnail_worker_count();
    let semaphore = Arc::new(Semaphore::new(worker_count));
    tracing::info!(worker_count, "thumbnail worker started, listening for FsEvents");

    let (work_tx, mut work_rx) = crate::workers::fs_subscriber::queue::<ThumbnailWork>();
    crate::workers::fs_subscriber::relay(
        &app.event_tx,
        app.catch_ups.clone(),
        |catch_ups| &catch_ups.thumbnails,
        work_tx.clone(),
        |event| match &event {
            FsEvent::FileDeleted { file_uuid: Some(uuid), .. } => Some(ThumbnailWork::Forget(uuid.clone())),
            _ => ino_to_regenerate(&event).map(ThumbnailWork::Make),
        },
    );
    // What the dropped events named is found by the tree walk: the files
    // that should have a thumbnail and have none.
    app.catch_ups.tree.register(Arc::new(ThumbnailRecovery {
        storage: storage.clone(),
        queue: work_tx,
    }));

    // The generation pool: the queue is pulled through the semaphore, so the
    // relay never waits on a permit (efficiency-fixes-2026-09-19.md 段 4).
    let inflight_table = Inflight::default();
    while let Some(work) = work_rx.recv().await {
        let ino = match work {
            ThumbnailWork::Make(ino) => ino,
            ThumbnailWork::Forget(uuid) => {
                if !metadata.uuid_is_named(&uuid) {
                    remove_cached_thumbnails(&storage, &uuid).await;
                }
                continue;
            }
        };
        let Ok(permit) = semaphore.clone().acquire_owned().await else {
            break;
        };
        let metadata = metadata.clone();
        let storage = storage.clone();
        let files = files.clone();
        let event_tx = event_tx.clone();
        let photo_store = photo_store.clone();
        let inflight_table = inflight_table.clone();
        let ops = ops.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let Some(inflight) = InflightGuard::claim(&inflight_table, ino) else {
                tracing::debug!(ino, "thumbnail worker: generation already running");
                return;
            };
            loop {
                if let Err(e) = generate_for_inode(
                    metadata.clone(),
                    storage.clone(),
                    &files,
                    &photo_store,
                    &event_tx,
                    ino,
                    MediaJobClass::Thumbnail,
                )
                .await
                {
                    ops.file_failure("thumbnail", ino, &e.to_string());
                }
                if !inflight.take_rerun() {
                    break;
                }
            }
        });
    }
}

/// The worker's part of the tree walk.
struct ThumbnailRecovery {
    storage: Storage,
    queue: tokio::sync::mpsc::Sender<ThumbnailWork>,
}

impl crate::common::catch_up::TreeRecovery for ThumbnailRecovery {
    fn name(&self) -> &'static str {
        "thumbnail worker"
    }

    fn catch_up<'a>(&self, catch_ups: &'a crate::common::catch_up::CatchUps) -> &'a crate::common::catch_up::CatchUp {
        &catch_ups.thumbnails
    }

    fn begin(&self) -> Option<Box<dyn crate::common::catch_up::TreeWalk>> {
        Some(Box::new(ThumbnailWalk { storage: self.storage.clone(), queue: self.queue.clone(), found: Vec::new() }))
    }
}

/// The files of a walk that have no thumbnail yet.
struct ThumbnailWalk {
    storage: Storage,
    queue: tokio::sync::mpsc::Sender<ThumbnailWork>,
    found: Vec<u64>,
}

#[async_trait::async_trait]
impl crate::common::catch_up::TreeWalk for ThumbnailWalk {
    fn file(&mut self, inode: &crate::common::inode::Inode) {
        if inode_needs_thumbnail(&self.storage, inode) {
            self.found.push(inode.id);
        }
    }

    async fn finish(self: Box<Self>, _complete: bool) {
        tracing::info!(items = self.found.len(), "thumbnails: the tree walk queued the files the dropped events named");
        for ino in self.found {
            if self.queue.send(ThumbnailWork::Make(ino)).await.is_err() {
                return;
            }
        }
    }
}

/// The inode whose thumbnail an event may have changed.
fn ino_to_regenerate(event: &FsEvent) -> Option<u64> {
    match event {
        FsEvent::FileCreated { ino, .. } | FsEvent::FileModified { ino, .. } => Some(*ino),
        // A file written under a temporary name (rsync's `.name.XXXXXX`, a
        // browser's `.crdownload`, Syncthing's `.tmp`) gets the extension
        // that makes it an image only now, after the write events, which saw
        // a type without thumbnails (PA-101). Under the same extension the
        // thumbnail, keyed by content, still holds.
        FsEvent::Renamed {
            ino,
            old_name,
            new_name,
            ..
        } if thumbnail_ext(old_name) != thumbnail_ext(new_name) => Some(*ino),
        _ => None,
    }
}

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
/// (`rag_reconcile_worker`). What dropped events named is found at once by
/// the tree walk (`workers::fs_subscriber`); this pass looks at the next
/// window of the tree every half hour for what failed or was missed
/// otherwise. This covers the file-grid thumbnail of every type; photo
/// previews have their own pass in `photo_preview_worker`.
pub async fn start_thumbnail_reconcile_worker(
    app: Arc<crate::services::context::AppContext>,
) {
    let metadata = app.metadata.clone();
    let storage = app.storage.clone();
    let files = app.files.clone();
    let event_tx = app.event_tx.clone();
    let photo_store = app.photo_store.clone();
    tracing::info!(
        first_pass_secs = RECONCILE_FIRST_PASS_DELAY.as_secs(),
        interval_secs = RECONCILE_PASS_INTERVAL.as_secs(),
        "thumbnail reconcile worker started"
    );
    tokio::time::sleep(RECONCILE_FIRST_PASS_DELAY).await;
    let mut cursor = load_reconcile_cursor(files.system());
    loop {
        let outcome = reconcile_pass(&metadata, &storage, &files, &photo_store, &event_tx, &mut cursor).await;
        save_reconcile_cursor(files.system(), cursor);
        if outcome.attempted > 0 {
            tracing::info!(
                generated = outcome.generated,
                attempted = outcome.attempted,
                "thumbnail reconcile pass generated backfills"
            );
        }
        tokio::time::sleep(RECONCILE_PASS_INTERVAL).await;
    }
}

/// Where the periodic passes have got to, across restarts.
///
/// A pass looks at the next 5,000 inodes from here. Kept in memory only, the
/// walk started from the first inode on every start, and on a tree larger
/// than the passes between two restarts could cover it never reached the
/// newest files at all (PA-142).
const RECONCILE_CURSOR_KEY: &str = "thumbnail_reconcile_cursor";

fn load_reconcile_cursor(system: &crate::stores::system_store::SystemStore) -> u64 {
    system
        .get_system_param(RECONCILE_CURSOR_KEY)
        .ok()
        .flatten()
        .and_then(|value| value.parse().ok())
        .unwrap_or(0)
}

fn save_reconcile_cursor(system: &crate::stores::system_store::SystemStore, cursor: u64) {
    if let Err(error) = system.set_system_param(RECONCILE_CURSOR_KEY.to_string(), cursor.to_string())
    {
        tracing::warn!(%error, "thumbnail reconcile could not save its cursor");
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
    metadata: &Arc<TreeStore>,
    storage: &Storage,
    files: &FileOps,
    photo_store: &crate::stores::photo_store::PhotoStore,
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
                files,
                photo_store,
                event_tx,
                ino,
                MediaJobClass::Index,
            )
            .await
            {
                Ok(true) => outcome.generated += 1,
                Ok(false) => {}
                Err(error) => {
                    // The journal's only: the window comes round every half
                    // hour, and a file that keeps failing would be a row each
                    // time. Its event wrote the app's log row.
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
    metadata: &TreeStore,
    storage: &Storage,
    ino: u64,
) -> bool {
    metadata.get_inode(ino).ok().flatten().is_some_and(|inode| inode_needs_thumbnail(storage, &inode))
}

/// [`needs_thumbnail`] of an inode in hand.
fn inode_needs_thumbnail(storage: &Storage, inode: &crate::common::inode::Inode) -> bool {
    if inode.kind != FileKind::File {
        return false;
    }
    let uuid = inode.file_uuid.as_str();
    let ext = thumbnail_ext(&inode.name);
    if ext == "zip" || !crate::common::thumbnail_maker::is_thumbnail_supported_ext(&ext) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_support::make_inode;

    fn renamed(old_name: &str, new_name: &str) -> FsEvent {
        FsEvent::Renamed {
            ino: 7,
            old_parent_ino: 1,
            new_parent_ino: 1,
            old_name: old_name.to_string(),
            new_name: new_name.to_string(),
        }
    }

    /// PA-101: a rename that gives a file another type regenerates its
    /// thumbnail; one that keeps the type does not.
    #[test]
    fn a_rename_to_another_type_regenerates_the_thumbnail() {
        assert_eq!(ino_to_regenerate(&renamed("photo.jpg.crdownload", "photo.jpg")), Some(7));
        assert_eq!(ino_to_regenerate(&renamed(".photo.jpg.Xa81", "photo.jpg")), Some(7));
        assert_eq!(ino_to_regenerate(&renamed("photo.JPG", "holiday.jpg")), None);
        assert_eq!(ino_to_regenerate(&FsEvent::FileModified { ino: 3, parent_ino: 1 }), Some(3));
    }

    /// PA-142: the periodic passes resume where they stopped.
    #[test]
    fn the_reconcile_cursor_survives_a_restart() {
        let state = crate::api::test_support::test_state();
        assert_eq!(load_reconcile_cursor(&state.system), 0);
        save_reconcile_cursor(&state.system, 12_345);
        assert_eq!(load_reconcile_cursor(&state.system), 12_345);
    }

    /// PA-144: the old thumbnail is replaced, not removed first, and the
    /// replacement leaves no temp file behind and drops a stale negative
    /// marker.
    #[tokio::test]
    async fn a_new_thumbnail_replaces_the_old_one_in_place() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let (metadata, storage) = (state.metadata.clone(), state.storage.clone());
        let mut inode = make_inode(10, 1, "a.png", FileKind::File, 1000);
        let image = image::RgbImage::from_pixel(64, 48, image::Rgb([200, 30, 30]));
        let mut png = std::io::Cursor::new(Vec::new());
        image.write_to(&mut png, image::ImageFormat::Png).unwrap();
        std::fs::write(pool.join("uuid-10"), png.get_ref()).unwrap();
        inode.size = png.get_ref().len() as u64;
        metadata.save_inode(Arc::new(inode)).unwrap();
        metadata.link_child(1, "a.png", 10).unwrap();

        let thumb = storage.get_thumbnail_paths("uuid-10").remove(0);
        std::fs::create_dir_all(thumb.parent().unwrap()).unwrap();
        std::fs::write(&thumb, b"old").unwrap();
        let negative = crate::common::thumbnail::thumbnail_negative_marker_path(&thumb);
        std::fs::write(&negative, b"").unwrap();

        let (event_tx, _rx) = broadcast::channel(4);
        let written =
            generate_for_inode(metadata, storage, &state.files, &state.photo_store, &event_tx, 10, MediaJobClass::Thumbnail)
                .await
                .unwrap();
        assert!(written);
        let new = std::fs::read(&thumb).unwrap();
        assert_ne!(new, b"old");
        assert!(!negative.exists());
        let left: Vec<String> = std::fs::read_dir(thumb.parent().unwrap())
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        let mut left = left;
        left.sort();
        assert_eq!(left, vec!["uuid-10.square.webp".to_string(), "uuid-10.webp".to_string()], "no temp file is left");
        // The square one is square, the whole one keeps the picture's shape.
        let square = image::load_from_memory(&new).unwrap();
        assert_eq!((square.width(), square.height()), (48, 48));
        let whole = image::load_from_memory(&std::fs::read(thumb.with_file_name("uuid-10.webp")).unwrap()).unwrap();
        assert_eq!((whole.width(), whole.height()), (64, 48));
        let _ = std::fs::remove_dir_all(&pool);
    }
}
