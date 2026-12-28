use crate::common::event::{FsEvent, PhotoEvent};
use crate::common::inode::FileKind;
use crate::common::media_types::{media_kind_for_extension, media_kind_for_name};
use crate::storage::tree::TreeStore;
use crate::stores::settings_store::SettingsStore;
use crate::services::media_metadata::ensure_media_metadata;
use crate::stores::media_metadata::MediaMetadataStore;
use crate::stores::photo_store::{PhotoAsset, PhotoAssetUpsert, PhotoStore, RemovedPhoto};
use crate::fsops::FileOps;
use crate::storage::Storage;
use crate::workers::photo_reconcile::{freshness, queue_photo_index, AnalysisFactsOfAll};
use crate::services::task_queue::TaskQueue;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use tokio::sync::{broadcast, mpsc};
use tokio::time::{sleep_until, Duration, Instant};

// デバウンスは ino 単位。同じファイルへのイベントが続く間はそのファイルの
// 処理だけを先送りし、他のファイルを巻き込まない。
const PHOTO_EVENT_DEBOUNCE: Duration = Duration::from_secs(2);

#[derive(Debug, PartialEq)]
enum PhotoWorkItem {
    Upsert(u64),
    Delete(u64),
    /// A rename/move whose subject may be a directory. Directories are not
    /// assets, but the path of every asset below them changes with it, and
    /// clients that list by path are told.
    DirectoryMoved {
        ino: u64,
        old_parent_ino: u64,
        old_name: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum PhotoWorkKind {
    Upsert,
    Delete,
}

/// What a file's `FileDeleted` said that its photo's `AssetDeleted` needs.
/// By the time the debounce runs out the inode is gone, and with it the
/// owner and ACL that decide who may hear that the photo went
/// (security-review-fixes-2026-10-06.md SR-62) and the path the stream's
/// filters go by.
#[derive(Debug, Clone, Default, PartialEq)]
struct DeletedFile {
    readers: Vec<String>,
    path: String,
}

/// [`DeletedFile`] of each file whose deletion is waiting to be processed.
/// Taken when the inode is processed, whichever way.
#[derive(Default)]
struct DeletedFiles(Mutex<HashMap<u64, DeletedFile>>);

impl DeletedFiles {
    fn note(&self, ino: u64, file: DeletedFile) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).insert(ino, file);
    }

    /// Empty when nothing was noted (a deletion the catch-up pass found):
    /// then only admins hear of it, and no path filter matches it.
    fn take(&self, ino: u64) -> DeletedFile {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&ino)
            .unwrap_or_default()
    }
}

pub async fn start_photo_event_worker(
    app: Arc<crate::services::context::AppContext>,
) {
    let metadata = app.metadata.clone();
    let storage = app.storage.clone();
    let files = app.files.clone();
    let media_metadata_store = app.media_metadata_store.clone();
    let settings_store = app.settings.clone();
    let photo_store = app.photo_store.clone();
    let task_queue = app.task_queue.clone();
    let event_tx = app.event_tx.clone();
    tracing::info!("photo event worker started, listening for FsEvents");
    {
        let photo_store = photo_store.clone();
        tokio::spawn(relay_access_changes(
            app.event_tx.subscribe(),
            Arc::new(move |inos| access_concerns_photos(&photo_store, &inos)),
            event_tx.clone(),
            (ACCESS_QUIET, ACCESS_MAX_WAIT),
        ));
    }
    let (queue_tx, queue_rx) = crate::workers::fs_subscriber::queue::<PhotoWorkItem>();
    let deleted_files = Arc::new(DeletedFiles::default());
    let relay_deleted = deleted_files.clone();
    crate::workers::fs_subscriber::relay(
        &app.event_tx,
        app.catch_ups.clone(),
        |catch_ups| &catch_ups.photos,
        queue_tx.clone(),
        move |event| match event {
            FsEvent::FileCreated { ino, .. } | FsEvent::FileModified { ino, .. } => vec![PhotoWorkItem::Upsert(ino)],
            // Files re-resolve their own path through Upsert; the directory
            // case is handled by DirectoryMoved.
            FsEvent::Renamed { ino, old_parent_ino, old_name, .. } => {
                vec![PhotoWorkItem::DirectoryMoved { ino, old_parent_ino, old_name }, PhotoWorkItem::Upsert(ino)]
            }
            // No uuid: another hard link keeps the inode and its content, so
            // the asset stays and only follows its remaining name. Deleting
            // it took its albums and manual face work with it (PA-26).
            FsEvent::FileDeleted { ino, file_uuid: Some(_), readers, path, .. } => {
                relay_deleted.note(ino, DeletedFile { readers, path });
                vec![PhotoWorkItem::Delete(ino)]
            }
            FsEvent::FileDeleted { ino, file_uuid: None, .. } => vec![PhotoWorkItem::Upsert(ino)],
            _ => Vec::new(),
        },
    );
    // What the dropped events named is found by the tree walk, through the
    // same queue, so the debounce folds a file found by both into one run.
    // A start asks for one walk too: what changed while the backend was down
    // is found, and deleted, the same way (architecture-review-photo-reconcile-2026-10-18.md).
    app.catch_ups.tree.register(Arc::new(PhotoRecovery {
        photo_store: photo_store.clone(),
        task_queue: task_queue.clone(),
        settings_store: settings_store.clone(),
        queue: queue_tx,
        event_tx: event_tx.clone(),
    }));
    app.catch_ups.photos.request();

    process_photo_queue(
        metadata,
        storage,
        files,
        media_metadata_store,
        settings_store,
        photo_store,
        task_queue,
        event_tx,
        queue_rx,
        deleted_files,
    )
    .await;
}

/// How long changes of who reads what must be quiet before their news goes out, and the longest
/// it waits while they keep coming: a recursive change announces every inode below
/// (live-sync-tail-2026-12-15.md T4).
const ACCESS_QUIET: Duration = Duration::from_millis(800);
const ACCESS_MAX_WAIT: Duration = Duration::from_secs(5);

/// Whether one of `inos` is a photo.
type ConcernsPhotos = Arc<dyn Fn(Vec<u64>) -> bool + Send + Sync>;

/// Turns the changes of who reads what (`AclUpdated`: an owner, a mode or an ACL changed, and the
/// tree's own news of its readers' sets, which comes as folders are made and moved) into one
/// `PhotoEvent::AccessChanged`, once they are quiet, when one of them is a photo's. Every photo
/// stream then reads again (live-sync-tail-2026-12-15.md T4). Changes lost to the bus count as one.
async fn relay_access_changes(
    mut events: broadcast::Receiver<FsEvent>,
    concerns_photos: ConcernsPhotos,
    event_tx: broadcast::Sender<FsEvent>,
    (quiet, max_wait): (Duration, Duration),
) {
    use tokio::sync::broadcast::error::RecvError;
    loop {
        let mut changed = Vec::new();
        let mut missed = false;
        match events.recv().await {
            Ok(FsEvent::AclUpdated { ino, .. }) => changed.push(ino),
            Ok(_) => continue,
            Err(RecvError::Lagged(_)) => missed = true,
            Err(RecvError::Closed) => return,
        }
        let deadline = Instant::now() + max_wait;
        let mut last = Instant::now();
        loop {
            tokio::select! {
                received = events.recv() => match received {
                    Ok(FsEvent::AclUpdated { ino, .. }) => {
                        changed.push(ino);
                        last = Instant::now();
                    }
                    Ok(_) => {}
                    Err(RecvError::Lagged(_)) => {
                        missed = true;
                        last = Instant::now();
                    }
                    Err(RecvError::Closed) => return,
                },
                _ = sleep_until((last + quiet).min(deadline)) => break,
            }
        }
        changed.sort_unstable();
        changed.dedup();
        let concerns_photos = concerns_photos.clone();
        let tell = missed || tokio::task::spawn_blocking(move || concerns_photos(changed)).await.unwrap_or(true);
        if tell {
            let _ = event_tx.send(FsEvent::PhotoUpdate { event: PhotoEvent::AccessChanged });
        }
    }
}

/// [`ConcernsPhotos`] on the photo catalog. Only a photo's own change counts: who sees a photo is
/// read from its own inode (`acl::reads`, as the listings' `append_asset_visibility_filter`), never
/// its folders', and a change made below a folder announces each inode it changed. A folder's news
/// alone (the tree's bookkeeping as folders are made and moved) is no photo's, and tells no gallery
/// to read again. A failed look is taken to concern them.
fn access_concerns_photos(photo_store: &PhotoStore, inos: &[u64]) -> bool {
    photo_store.any_photo_among(inos).unwrap_or(true)
}

/// Inodes whose debounce ran out, waiting for the task that processes them,
/// each with the latest kind asked for.
///
/// Apart from the debounce loop so that processing — exiftool and ffprobe,
/// one file at a time — never stops the loop from draining the queue. While
/// it did, the queue filled during a bulk import, the dispatcher blocked on
/// it, and the bus dropped the events behind it (PA-64).
#[derive(Default)]
struct ReadyInodes {
    kinds: Mutex<HashMap<u64, PhotoWorkKind>>,
}

impl ReadyInodes {
    /// Record `kind` for `ino`. True when the ino was not waiting yet and
    /// has to be handed to the processor; otherwise the waiting entry just
    /// takes the newer kind, so a file is not processed twice in a row.
    fn offer(&self, ino: u64, kind: PhotoWorkKind) -> bool {
        self.kinds
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(ino, kind)
            .is_none()
    }

    fn take(&self, ino: u64) -> Option<PhotoWorkKind> {
        self.kinds
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&ino)
    }
}

async fn process_photo_queue(
    metadata: Arc<TreeStore>,
    storage: Storage,
    files: Arc<FileOps>,
    media_metadata_store: Arc<MediaMetadataStore>,
    settings_store: Arc<SettingsStore>,
    photo_store: Arc<PhotoStore>,
    task_queue: Arc<TaskQueue>,
    event_tx: broadcast::Sender<FsEvent>,
    mut queue_rx: mpsc::Receiver<PhotoWorkItem>,
    deleted_files: Arc<DeletedFiles>,
) {
    let ready = Arc::new(ReadyInodes::default());
    let (ready_tx, mut ready_rx) = mpsc::unbounded_channel::<u64>();
    let processor = {
        let ready = ready.clone();
        let metadata = metadata.clone();
        let photo_store = photo_store.clone();
        let event_tx = event_tx.clone();
        tokio::spawn(async move {
            while let Some(ino) = ready_rx.recv().await {
                let Some(kind) = ready.take(ino) else {
                    continue;
                };
                run_photo_work_item(
                    &metadata,
                    &storage,
                    &files,
                    &media_metadata_store,
                    &settings_store,
                    &photo_store,
                    &task_queue,
                    &event_tx,
                    ino,
                    kind,
                    deleted_files.take(ino),
                )
                .await;
            }
        })
    };
    let hand_over = |ino: u64, kind: PhotoWorkKind| {
        if ready.offer(ino, kind) {
            let _ = ready_tx.send(ino);
        }
    };

    // ino ごとに独立したデバウンス期限を持つ。同じ ino の後続イベントは
    // その ino の期限だけをリセットする (書き込みが落ち着くまで待ち、同一
    // ファイルへの連続イベントを 1 回の処理に畳み込む)。他の ino の処理は
    // 遅延しないため、一括アップロード中も落ち着いたファイルから順に流れる。
    let mut pending: HashMap<u64, (Instant, PhotoWorkKind)> = HashMap::new();

    loop {
        let next_deadline = pending.values().map(|(deadline, _)| *deadline).min();
        // pending が空のときは期限ブランチを precondition で無効化するが、
        // select! は無効ブランチでも式自体は評価するためダミーの期限を渡す。
        let sleep_target =
            next_deadline.unwrap_or_else(|| Instant::now() + Duration::from_secs(3600));

        tokio::select! {
            item = queue_rx.recv() => {
                match item {
                    Some(item) => {
                        let (ino, kind) = match item {
                            PhotoWorkItem::Upsert(ino) => (ino, PhotoWorkKind::Upsert),
                            PhotoWorkItem::Delete(ino) => (ino, PhotoWorkKind::Delete),
                            PhotoWorkItem::DirectoryMoved {
                                ino,
                                old_parent_ino,
                                old_name,
                            } => {
                                // Not debounced: the tree already changed, and the
                                // stale prefix must be fixed before any pending
                                // Upsert for a descendant resolves its path.
                                handle_directory_moved(
                                    &metadata,
                                    &photo_store,
                                    &event_tx,
                                    ino,
                                    old_parent_ino,
                                    &old_name,
                                );
                                continue;
                            }
                        };
                        pending.insert(ino, (Instant::now() + PHOTO_EVENT_DEBOUNCE, kind));
                    }
                    None => break,
                }
            }
            _ = sleep_until(sleep_target), if next_deadline.is_some() => {
                // Handed over, not processed here: the queue keeps draining
                // while the processor works.
                let now = Instant::now();
                let mut due: Vec<(u64, Instant, PhotoWorkKind)> = pending
                    .iter()
                    .filter(|(_, (deadline, _))| *deadline <= now)
                    .map(|(&ino, &(deadline, kind))| (ino, deadline, kind))
                    .collect();
                due.sort_by_key(|&(_, deadline, _)| deadline);
                for (ino, _, kind) in due {
                    pending.remove(&ino);
                    hand_over(ino, kind);
                }
            }
        }
    }

    // チャネルが閉じたら残りを期限順に処理してから終了する。
    let mut remaining: Vec<(u64, Instant, PhotoWorkKind)> = pending
        .into_iter()
        .map(|(ino, (deadline, kind))| (ino, deadline, kind))
        .collect();
    remaining.sort_by_key(|&(_, deadline, _)| deadline);
    for (ino, _, kind) in remaining {
        hand_over(ino, kind);
    }
    drop(ready_tx);
    if let Err(e) = processor.await {
        tracing::error!(error = %e, "photo event processor failed");
    }
}

/// The worker's part of the tree walk.
struct PhotoRecovery {
    photo_store: Arc<PhotoStore>,
    task_queue: Arc<TaskQueue>,
    settings_store: Arc<SettingsStore>,
    queue: mpsc::Sender<PhotoWorkItem>,
    event_tx: broadcast::Sender<FsEvent>,
}

impl crate::common::catch_up::TreeRecovery for PhotoRecovery {
    fn name(&self) -> &'static str {
        "photo event worker"
    }

    fn catch_up<'a>(&self, catch_ups: &'a crate::common::catch_up::CatchUps) -> &'a crate::common::catch_up::CatchUp {
        &catch_ups.photos
    }

    fn begin(&self) -> Option<Box<dyn crate::common::catch_up::TreeWalk>> {
        if !photo_config_enabled(&self.settings_store) {
            return None;
        }
        let assets = match self.photo_store.list_all_assets() {
            Ok(assets) => assets,
            Err(error) => {
                tracing::error!(%error, "photo catch-up could not list assets");
                return None;
            }
        };
        Some(Box::new(PhotoWalk {
            unseen: assets.into_iter().map(|asset| (asset.ino, asset)).collect(),
            facts: AnalysisFactsOfAll::read(&self.photo_store, &self.task_queue, self.settings_store.clip_model()),
            photo_store: self.photo_store.clone(),
            settings: Arc::new(self.settings_store.in_effect()),
            queue: self.queue.clone(),
            event_tx: self.event_tx.clone(),
            upserts: Vec::new(),
            scanned: 0,
        }))
    }
}

/// What the dropped events would have said, found in a walk: media files
/// whose asset is missing or describes other content, assets of files that
/// are no longer photos, and the tombstones of deleted photos nobody
/// announced.
///
/// All go through the ordinary queue, which checks again when it gets to
/// them — an Upsert re-reads the file, a Delete keeps the asset if the inode
/// still has a name — so a file whose events were not lost only costs one
/// more look.
struct PhotoWalk {
    unseen: HashMap<u64, PhotoAsset>,
    /// What the photo index has on record, as of the walk's start like the
    /// assets.
    facts: AnalysisFactsOfAll,
    photo_store: Arc<PhotoStore>,
    settings: Arc<crate::common::settings::Settings>,
    queue: mpsc::Sender<PhotoWorkItem>,
    event_tx: broadcast::Sender<FsEvent>,
    upserts: Vec<u64>,
    /// The photo files the walk saw.
    scanned: usize,
}

#[async_trait::async_trait]
impl crate::common::catch_up::TreeWalk for PhotoWalk {
    fn file(&mut self, inode: &crate::common::inode::Inode) {
        if inode.kind == FileKind::File && media_kind_for_name(&inode.name).is_some() {
            self.scanned += 1;
        }
        if let Some(ino) = photo_needs(&mut self.unseen, &self.settings, &self.facts, inode) {
            self.upserts.push(ino);
        }
    }

    /// Unreadable is not gone.
    fn unreadable(&mut self, ino: u64) {
        self.unseen.remove(&ino);
    }

    async fn finish(self: Box<Self>, complete: bool) {
        let PhotoWalk { unseen, photo_store, queue, event_tx, upserts, scanned, .. } = *self;
        let changed = upserts.len();
        let items = photo_walk_items(upserts, unseen, &photo_store, complete);
        let removed = items.len() - changed;
        tracing::info!(scanned, changed, removed, "photo: the tree walk queued what changed unseen");
        for item in items {
            if queue.send(item).await.is_err() {
                return;
            }
        }
        // The lists reload once the walk is over; each photo also says when
        // it is done.
        crate::common::event::send_photo_event(&event_tx, PhotoEvent::ScanCompleted { scanned, changed, removed });
    }
}

/// The photo file `inode` as the walk sees it: queued when it has no
/// asset, or one that is not current. Its asset, if any, is seen.
fn photo_needs(
    unseen: &mut HashMap<u64, PhotoAsset>,
    settings: &crate::common::settings::Settings,
    facts: &AnalysisFactsOfAll,
    inode: &crate::common::inode::Inode,
) -> Option<u64> {
    if inode.kind != FileKind::File || media_kind_for_name(&inode.name).is_none() {
        return None;
    }
    match unseen.remove(&inode.id) {
        // A WebM made a photo before its head was read (webm-audio-only-2026-12-15.md), in which the index
        // found no picture: the queue reads the head and takes a WebM of sound alone out of the photos.
        // Only a WebM: another video of sound alone (`.mp4`) stays as the index left it, or every walk
        // would queue it again for the skip it gets again.
        Some(asset)
            if asset.extension.eq_ignore_ascii_case("webm")
                && asset.last_error.as_deref() == Some(crate::stores::photo_store::NO_VIDEO_STREAM) =>
        {
            Some(inode.id)
        }
        Some(asset) if freshness(settings, &asset, inode, &facts.of(&asset)) => None,
        _ => Some(inode.id),
    }
}

/// The walk's items: the upserts, then the assets whose file is gone — not
/// seen in a complete walk, or deleted with the inode (the tombstones). A
/// partial walk cannot tell a gone file from an unlisted one, so it deletes
/// only by the tombstones.
fn photo_walk_items(upserts: Vec<u64>, unseen: HashMap<u64, PhotoAsset>, photo_store: &PhotoStore, complete: bool) -> Vec<PhotoWorkItem> {
    let mut items: Vec<PhotoWorkItem> = upserts.into_iter().map(PhotoWorkItem::Upsert).collect();
    let mut gone: Vec<u64> = if complete { unseen.into_keys().collect() } else { Vec::new() };
    match photo_store.removed_photo_inos() {
        Ok(removed) => gone.extend(removed),
        Err(error) => tracing::error!(%error, "photo catch-up could not list deleted photos"),
    }
    gone.sort_unstable();
    gone.dedup();
    items.extend(gone.into_iter().map(PhotoWorkItem::Delete));
    items
}

/// What a walk would queue now (the tests').
#[cfg(test)]
fn catch_up_items(
    metadata: &TreeStore,
    photo_store: &PhotoStore,
    task_queue: &TaskQueue,
    settings: &crate::common::settings::Settings,
) -> Vec<PhotoWorkItem> {
    let mut unseen: HashMap<u64, PhotoAsset> = photo_store.list_all_assets().unwrap().into_iter().map(|asset| (asset.ino, asset)).collect();
    let facts = AnalysisFactsOfAll::read(photo_store, task_queue, Some(crate::common::photo_embedding::TEST_MODEL.to_string()));
    let upserts = crate::workers::fs_subscriber::files_for_tests(metadata)
        .iter()
        .filter_map(|inode| photo_needs(&mut unseen, settings, &facts, inode))
        .collect();
    photo_walk_items(upserts, unseen, photo_store, true)
}

async fn run_photo_work_item(
    metadata: &Arc<TreeStore>,
    storage: &Storage,
    files: &Arc<FileOps>,
    media_metadata_store: &Arc<MediaMetadataStore>,
    settings_store: &Arc<SettingsStore>,
    photo_store: &Arc<PhotoStore>,
    task_queue: &Arc<TaskQueue>,
    event_tx: &broadcast::Sender<FsEvent>,
    ino: u64,
    kind: PhotoWorkKind,
    deleted: DeletedFile,
) {
    // A delete whose inode still has a name (a hard link survived, or the
    // name came back before the debounce ran out) keeps the asset and follows
    // the name that is left (PA-26). A file unlinked while open keeps its
    // inode until it is closed, but no name: `parent_id` 0 (PA-69).
    let kind = match kind {
        PhotoWorkKind::Delete
            if matches!(metadata.get_inode(ino), Ok(Some(inode)) if inode.parent_id != 0) =>
        {
            PhotoWorkKind::Upsert
        }
        kind => kind,
    };
    // Its new name is no photo's: the asset made under the old one goes
    // (metadata-architecture-fixes-2026-12-28.md M6).
    let kind = match kind {
        PhotoWorkKind::Upsert
            if matches!(metadata.get_inode(ino), Ok(Some(inode))
                if inode.kind == FileKind::File && media_kind_for_name(&inode.name).is_none()) =>
        {
            PhotoWorkKind::Delete
        }
        kind => kind,
    };
    // Its name says a video and its bytes say a song (a WebM of sound alone): no photo, and an
    // asset made of it before goes (webm-audio-only-2026-12-15.md W2).
    let kind = match kind {
        PhotoWorkKind::Upsert if bytes_say_no_photo(metadata, files, ino).await => PhotoWorkKind::Delete,
        kind => kind,
    };
    match kind {
        PhotoWorkKind::Upsert => {
            if let Err(e) = handle_photo_file_event(
                metadata.clone(),
                files.clone(),
                media_metadata_store.clone(),
                settings_store.clone(),
                photo_store.clone(),
                task_queue.clone(),
                event_tx.clone(),
                ino,
            )
            .await
            {
                tracing::error!(ino, error = %e, "photo event worker failed");
            }
        }
        PhotoWorkKind::Delete => {
            // A file still there without a name (unlinked while open, PA-69)
            // or no longer a photo: its row is deleted here, its face crops
            // with it.
            let mut gone: Vec<GonePhoto> = Vec::new();
            if let Some(asset) = photo_store.get_asset(ino as i64).ok().flatten() {
                if let Err(e) = photo_store.delete_asset(asset.id) {
                    tracing::error!(ino, error = %e, "photo event worker failed to remove an ino");
                    return;
                }
                storage.remove_photo_face_thumbnails(&asset.file_uuid).await;
                gone.push(GonePhoto::from_asset(&asset));
            }
            // A deleted file's row went with its inode; the tombstone says
            // what it was, and its crops went with the blob.
            match photo_store.take_removed_photo(ino) {
                Ok(Some(removed)) => gone.push(GonePhoto::from_removed(removed, &deleted.path)),
                Ok(None) => {}
                Err(e) => tracing::error!(ino, error = %e, "photo event worker could not read a deleted photo"),
            }
            for photo in gone {
                photo.announce(event_tx, &deleted.readers);
            }
        }
    }
}

fn join_virtual_path(parent: &str, name: &str) -> String {
    format!("{}/{}", parent.trim_end_matches('/'), name)
}

/// Tell clients that the assets under a directory that was renamed or moved
/// have a new path. The paths come from the inode tree, which has already
/// been updated when the event arrives: the new path from the inode, the old
/// one from the (unchanged) old parent plus the old name.
fn handle_directory_moved(
    metadata: &Arc<TreeStore>,
    photo_store: &Arc<PhotoStore>,
    event_tx: &broadcast::Sender<FsEvent>,
    ino: u64,
    old_parent_ino: u64,
    old_name: &str,
) {
    let inode = match metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        _ => return,
    };
    if inode.kind != FileKind::Directory {
        return;
    }
    let old_parent_path = match metadata.full_path(old_parent_ino) {
        Ok(path) => path,
        Err(_) => return,
    };
    let old_path = join_virtual_path(&old_parent_path, old_name);
    let new_path = match metadata.full_path(ino) {
        Ok(path) => path,
        Err(_) => return,
    };
    if old_path == new_path {
        return;
    }
    // Asset paths are derived from the inode tree, so nothing is rewritten;
    // clients are only told how many assets now live under the new path.
    match photo_store.count_assets_under_path(&new_path) {
        Ok(0) => {}
        Ok(count) => crate::common::event::send_photo_event(
            event_tx,
            PhotoEvent::AssetsMoved {
                old_path,
                new_path,
                count,
            },
        ),
        Err(e) => tracing::error!(
            old_path,
            new_path,
            error = %e,
            "photo event worker failed to count moved assets"
        ),
    }
}

/// Whether the file `ino`, of an extension two kinds of file share, is by its first bytes one that is
/// no photo (`media_types::classify`): a WebM of sound alone. False when it cannot be read, or its
/// name alone decides.
async fn bytes_say_no_photo(metadata: &Arc<TreeStore>, files: &Arc<FileOps>, ino: u64) -> bool {
    let Ok(Some(inode)) = metadata.get_inode(ino) else {
        return false;
    };
    let Some(extension) = crate::common::media_types::extension_lower(&inode.name) else {
        return false;
    };
    if inode.kind != FileKind::File || crate::common::media_types::head_needed(&extension) == 0 {
        return false;
    }
    let Ok(readable) = files.read(&inode) else {
        return false;
    };
    crate::common::media_types::ext_info_at_async(&extension, readable.path())
        .await
        .is_some_and(|row| row.photo_kind().is_none())
}

async fn handle_photo_file_event(
    metadata: Arc<TreeStore>,
    files: Arc<FileOps>,
    media_metadata_store: Arc<MediaMetadataStore>,
    settings_store: Arc<SettingsStore>,
    photo_store: Arc<PhotoStore>,
    task_queue: Arc<TaskQueue>,
    event_tx: broadcast::Sender<FsEvent>,
    ino: u64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let inode = match metadata.get_inode(ino)? {
        Some(inode) => inode,
        None => return Ok(()),
    };
    if inode.kind != FileKind::File || media_kind_for_name(&inode.name).is_none() {
        return Ok(());
    }

    // This gate controls only Photo Explorer work. The independent media
    // metadata event worker receives the same FsEvent even when we return here.
    if !photo_config_enabled(&settings_store) {
        return Ok(());
    }

    let Some(shared_metadata) = ensure_media_metadata(
        media_metadata_store.as_ref(),
        metadata.as_ref(),
        &files,
        &inode,
    )
    .await?
    else {
        return Ok(());
    };

    let asset = photo_store.upsert_asset(PhotoAssetUpsert::from_media_metadata(&shared_metadata))?;
    queue_photo_index(
        settings_store.as_ref(),
        photo_store.as_ref(),
        task_queue.as_ref(),
        &asset,
    )
    .await?;
    let changed = photo_store.get_asset(asset.id)?.unwrap_or(asset);
    crate::common::event::send_photo_event(
        &event_tx,
        changed.changed(crate::common::event::AssetChange::FileEvent),
    );
    Ok(())
}

fn photo_config_enabled(settings_store: &SettingsStore) -> bool {
    settings_store
        .current().photo_explorer_enabled
}

/// A photo that went, from its row or its tombstone: what the stream, the
/// search index and the people and similarity views are told.
struct GonePhoto {
    ino: u64,
    file_uuid: String,
    virtual_path: String,
    media_type: String,
    had_faces: bool,
}

impl GonePhoto {
    fn from_asset(asset: &PhotoAsset) -> Self {
        Self {
            ino: asset.ino,
            file_uuid: asset.file_uuid.clone(),
            virtual_path: asset.virtual_path.clone(),
            media_type: asset.media_type.clone(),
            had_faces: asset.face_count > 0,
        }
    }

    fn from_removed(removed: RemovedPhoto, path: &str) -> Self {
        let media_type = if removed.media_type.is_empty() {
            media_kind_for_extension(&removed.extension).unwrap_or_default().to_string()
        } else {
            removed.media_type
        };
        Self {
            ino: removed.ino,
            file_uuid: removed.file_uuid,
            virtual_path: path.to_string(),
            media_type,
            had_faces: removed.face_count > 0,
        }
    }

    fn announce(self, event_tx: &broadcast::Sender<FsEvent>, readers: &[String]) {
        let asset_id = self.ino as i64;
        crate::common::event::send_photo_event(
            event_tx,
            PhotoEvent::AssetDeleted {
                asset_id,
                ino: self.ino,
                file_uuid: self.file_uuid,
                virtual_path: self.virtual_path,
                media_type: self.media_type,
                readers: readers.to_vec(),
            },
        );
        if self.had_faces {
            crate::common::event::send_photo_event(
                event_tx,
                PhotoEvent::PeopleChanged {
                    asset_id: Some(asset_id),
                    person_ids: Vec::new(),
                    cluster_ids: Vec::new(),
                    reason: "asset_deleted".to_string(),
                    actor: None,
                    also_told: Default::default(),
                },
            );
        }
        crate::common::event::send_photo_event(
            event_tx,
            PhotoEvent::SimilarityChanged {
                asset_id: Some(asset_id),
                group_id: None,
                status: None,
                reason: "asset_deleted".to_string(),
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_support::{seed_photo_asset, test_state_for_workers};

    async fn run(
        state: &crate::api::ApiState,
        metadata: &Arc<TreeStore>,
        ino: u64,
        kind: PhotoWorkKind,
    ) {
        run_photo_work_item(
            metadata,
            &state.storage,
            &state.files,
            &state.media_metadata_store,
            &state.settings,
            &state.photo_store,
            &state.task_queue,
            &state.event_tx,
            ino,
            kind,
            DeletedFile::default(),
        )
        .await;
    }

    /// AR-37: with AI processing off, a file event queues no photo analysis,
    /// just as the start-up scan queues none.
    #[test]
    fn no_photo_analysis_is_queued_while_ai_processing_is_off() {
        let (state, _metadata) = test_state_for_workers();
        seed_photo_asset(&state, 10, "a.jpg", "image", None);
        let asset = state.photo_store.get_asset(10).unwrap().unwrap();
        let save = |enabled: bool| {
            state
                .settings
                .save(&crate::common::settings::SettingsLayer {
                    ai_processing_enabled: Some(enabled),
                    ..Default::default()
                })
                .unwrap()
        };
        let wanted = || {
            crate::workers::photo_reconcile::wanted_work(&state.settings.in_effect(), &asset.media_type).any()
        };
        save(true);
        assert!(wanted());
        save(false);
        assert!(!wanted());
    }

    /// metadata-architecture-fixes-2026-12-28.md M6: a photo renamed to what
    /// is no photo leaves the photos, by its event and by the walk alike.
    #[tokio::test]
    async fn a_photo_renamed_to_no_photo_leaves_the_photos() {
        let (state, metadata) = test_state_for_workers();
        for (ino, name) in [(10, "a.jpg"), (11, "b.jpg"), (12, "c.jpg")] {
            seed_photo_asset(&state, ino, name, "image", None);
        }
        state.metadata.rename_entry(1, "a.jpg", 1, "a.txt").unwrap();
        run(&state, &metadata, 10, PhotoWorkKind::Upsert).await;
        assert!(state.photo_store.get_asset(10).unwrap().is_none());

        state.metadata.rename_entry(1, "b.jpg", 1, "b.txt").unwrap();
        let ai_off = crate::common::settings::Settings { ai_processing_enabled: false, ..Default::default() };
        let items = catch_up_items(metadata.as_ref(), &state.photo_store, &state.task_queue, &ai_off);
        assert_eq!(items, vec![PhotoWorkItem::Delete(11)]);
        run(&state, &metadata, 11, PhotoWorkKind::Delete).await;
        assert!(state.photo_store.get_asset(11).unwrap().is_none());
        // The file itself, and a photo that stays one, are left alone.
        assert!(state.metadata.get_inode(11).unwrap().is_some());
        assert!(state.photo_store.get_asset(12).unwrap().is_some());
    }

    /// PA-64: the catch-up pass finds, without events, a media file with no
    /// asset, one whose asset describes older content and a deleted photo
    /// nobody announced — and leaves a current asset and a non-media file
    /// alone.
    /// With AI processing off, so that the content is all there is to check.
    #[test]
    fn the_catch_up_pass_finds_what_the_dropped_events_named() {
        use crate::api::test_support::make_inode;
        let (state, metadata) = test_state_for_workers();
        seed_photo_asset(&state, 10, "current.jpg", "image", None);
        seed_photo_asset(&state, 11, "rewritten.jpg", "image", None);
        // Written again after the asset was made.
        let update = crate::common::metadata::InodeUpdate::content_written(None, std::time::UNIX_EPOCH + Duration::from_secs(500));
        state.metadata.update_inode(11, &update).unwrap();
        // A new date alone is no new content.
        let dated = crate::common::metadata::InodeUpdate { mtime: update.mtime, ..Default::default() };
        state.metadata.update_inode(10, &dated).unwrap();
        seed_photo_asset(&state, 12, "gone.jpg", "image", None);
        state.metadata.unlink_child(1, "gone.jpg").unwrap();
        state.metadata.remove_inode(12).unwrap();
        for (ino, name) in [(20, "new.mp4"), (21, "notes.txt")] {
            state
                .metadata
                .save_inode(Arc::new(make_inode(ino, 1, name, FileKind::File, 1000)))
                .unwrap();
            state.metadata.link_child(1, name, ino).unwrap();
        }

        let ai_off = crate::common::settings::Settings { ai_processing_enabled: false, ..Default::default() };
        let items = catch_up_items(metadata.as_ref(), &state.photo_store, &state.task_queue, &ai_off);
        assert_eq!(
            items,
            vec![
                PhotoWorkItem::Upsert(11),
                PhotoWorkItem::Upsert(20),
                PhotoWorkItem::Delete(12),
            ]
        );
    }

    /// webm-audio-only-2026-12-15.md: a WebM the index found no picture in, made a photo before its
    /// head was read, is looked at again (the queue then takes a sound out); another current one is not,
    /// nor an `.mp4` of sound alone (no head says more of it, and it would be queued on every walk).
    #[test]
    fn the_catch_up_pass_looks_again_at_a_video_with_no_picture() {
        let (state, metadata) = test_state_for_workers();
        for (ino, name) in [(40, "song.webm"), (41, "clip.webm"), (42, "voice.mp4")] {
            seed_photo_asset(&state, ino, name, "video", None);
        }
        for ino in [40, 42] {
            let skipped = serde_json::json!({ "status": "skipped", "error": crate::stores::photo_store::NO_VIDEO_STREAM });
            state.photo_store.apply_index_result(ino, serde_json::from_value(skipped).unwrap()).unwrap();
        }
        assert_eq!(
            state.photo_store.get_asset(40).unwrap().unwrap().last_error.as_deref(),
            Some(crate::stores::photo_store::NO_VIDEO_STREAM)
        );

        let ai_off = crate::common::settings::Settings { ai_processing_enabled: false, ..Default::default() };
        assert_eq!(
            catch_up_items(metadata.as_ref(), &state.photo_store, &state.task_queue, &ai_off),
            vec![PhotoWorkItem::Upsert(40)]
        );
    }

    /// AR-71: the catch-up pass asks what the startup scan asks. Unchanged
    /// files are redone when their analysis is not what the switches ask for
    /// now: a vector of another model, faces never looked for while face
    /// detection is on, a queued state with no task behind it.
    #[test]
    fn the_catch_up_pass_redoes_what_the_switches_ask_for_now() {
        let (state, metadata) = test_state_for_workers();
        let model = crate::common::photo_embedding::TEST_MODEL.to_string();
        let indexed = |ino: u64, vector_model: &str, faces: bool| {
            seed_photo_asset(&state, ino, &format!("{ino}.jpg"), "image", None);
            let mut result = serde_json::json!({
                "status": "ready",
                "image_embedding_model": vector_model,
                "image_embedding": [0.6, 0.8],
                "clip_analyzed": true,
            });
            if faces {
                result["faces"] = serde_json::json!([]);
            }
            state
                .photo_store
                .apply_index_result(ino as i64, serde_json::from_value(result).unwrap())
                .unwrap();
        };
        indexed(30, &model, true);
        indexed(31, "an-older-model", true);
        indexed(32, &model, false);
        seed_photo_asset(&state, 33, "33.jpg", "image", None);

        let pass = |face: bool| {
            let settings = crate::common::settings::Settings {
                ai_processing_enabled: true,
                photo_face_detection_enabled: face,
                ..Default::default()
            };
            catch_up_items(metadata.as_ref(), &state.photo_store, &state.task_queue, &settings)
        };
        assert_eq!(
            pass(true),
            vec![PhotoWorkItem::Upsert(31), PhotoWorkItem::Upsert(32), PhotoWorkItem::Upsert(33)]
        );
        assert_eq!(
            pass(false),
            vec![PhotoWorkItem::Upsert(31), PhotoWorkItem::Upsert(33)],
            "nobody asks for faces"
        );
    }

    /// PA-64: a file whose debounce ran out waits once for the processor,
    /// with the kind asked for last.
    #[test]
    fn a_waiting_inode_takes_the_newer_kind_instead_of_queueing_twice() {
        let ready = ReadyInodes::default();
        assert!(ready.offer(7, PhotoWorkKind::Upsert));
        assert!(!ready.offer(7, PhotoWorkKind::Delete));
        assert_eq!(ready.take(7), Some(PhotoWorkKind::Delete));
        assert_eq!(ready.take(7), None);
        assert!(ready.offer(7, PhotoWorkKind::Upsert), "after processing it can wait again");
    }

    /// SR-62: the readers and the path a file's deletion named go on the
    /// photo's `AssetDeleted`, which the stream uses to choose who hears of
    /// it; the worker keeps them only until the inode is processed. The row
    /// went with the inode; the tombstone it left is taken once.
    #[tokio::test]
    async fn a_photos_deletion_names_who_could_see_it() {
        let deleted = DeletedFile { readers: vec!["20001".to_string()], path: "/a.jpg".to_string() };
        let files = DeletedFiles::default();
        files.note(10, deleted.clone());
        assert_eq!(files.take(10), deleted);
        assert_eq!(files.take(10), DeletedFile::default(), "taken once");

        let (state, metadata) = test_state_for_workers();
        seed_photo_asset(&state, 10, "a.jpg", "image", None);
        state.metadata.unlink_child(1, "a.jpg").unwrap();
        state.metadata.remove_inode(10).unwrap();
        assert!(state.photo_store.get_asset(10).unwrap().is_none(), "gone with the inode");
        let mut events = state.event_tx.subscribe();
        run_photo_work_item(
            &metadata,
            &state.storage,
            &state.files,
            &state.media_metadata_store,
            &state.settings,
            &state.photo_store,
            &state.task_queue,
            &state.event_tx,
            10,
            PhotoWorkKind::Delete,
            deleted,
        )
        .await;
        let mut named = None;
        while let Ok(event) = events.try_recv() {
            if let FsEvent::PhotoUpdate {
                event: PhotoEvent::AssetDeleted { asset_id, file_uuid, virtual_path, media_type, readers, .. },
            } = event
            {
                named = Some((asset_id, file_uuid, virtual_path, media_type, readers));
            }
        }
        assert_eq!(
            named,
            Some((10, "uuid-10".to_string(), "/a.jpg".to_string(), "image".to_string(), vec!["20001".to_string()]))
        );
        assert_eq!(state.photo_store.take_removed_photo(10).unwrap(), None, "taken");
    }

    /// PA-26: a delete while another hard link keeps the inode leaves the
    /// photo asset (its albums and face work) in place; once the inode is
    /// gone, the asset goes.
    #[tokio::test]
    async fn a_surviving_hard_link_keeps_the_photo_asset() {
        let (state, metadata) = test_state_for_workers();
        seed_photo_asset(&state, 10, "a.jpg", "image", None);
        state.metadata.link_child(1, "album-a.jpg", 10).unwrap();
        state.metadata.unlink_child(1, "a.jpg").unwrap();

        run(&state, &metadata, 10, PhotoWorkKind::Delete).await;
        assert!(state.photo_store.get_asset(10).unwrap().is_some());

        // The last name goes while FUSE still holds it open (PA-69): the
        // inode row stays, nameless, and the asset still goes.
        state.metadata.unlink_child(1, "album-a.jpg").unwrap();
        assert!(state.metadata.get_inode(10).unwrap().is_some());
        run(&state, &metadata, 10, PhotoWorkKind::Delete).await;
        assert!(state.photo_store.get_asset(10).unwrap().is_none());
        // Closed at last: nothing is left to announce twice.
        state.metadata.remove_inode(10).unwrap();
        assert_eq!(state.photo_store.take_removed_photo(10).unwrap(), None);
    }

    /// webm-audio-only-2026-12-15.md W2: a WebM of sound alone is a song, not a photo; an asset made
    /// of it before goes. One with a picture stays a video.
    #[tokio::test]
    async fn a_webm_of_sound_alone_is_no_photo() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let metadata = state.metadata.clone();
        let write = |ino: u64, bytes: &[u8]| {
            let inode = state.metadata.get_inode(ino).unwrap().unwrap();
            std::fs::write(pool.join(&inode.file_uuid), bytes).unwrap();
        };
        seed_photo_asset(&state, 10, "song.webm", "video", None);
        write(10, include_bytes!("../../core/tests/fixtures/webm/opus-only.webm"));
        seed_photo_asset(&state, 11, "clip.webm", "video", None);
        write(11, include_bytes!("../../core/tests/fixtures/webm/vp9-opus.webm"));
        assert!(bytes_say_no_photo(&metadata, &state.files, 10).await);
        assert!(!bytes_say_no_photo(&metadata, &state.files, 11).await);
        // A name that alone decides is not read.
        seed_photo_asset(&state, 12, "a.jpg", "image", None);
        assert!(!bytes_say_no_photo(&metadata, &state.files, 12).await);

        run(&state, &metadata, 10, PhotoWorkKind::Upsert).await;
        assert!(state.photo_store.get_asset(10).unwrap().is_none(), "the song's asset went");
    }
    /// The changes of who reads what are told once they are quiet, as one, and only when one of them
    /// concerns photos; while they keep coming, at the longest wait (live-sync-tail-2026-12-15.md T4).
    #[tokio::test]
    async fn changes_of_who_reads_what_are_told_once_when_they_concern_photos() {
        let (bus, _) = broadcast::channel::<FsEvent>(64);
        let looked_at = Arc::new(Mutex::new(Vec::<Vec<u64>>::new()));
        let seen = looked_at.clone();
        let concerns: ConcernsPhotos = Arc::new(move |inos: Vec<u64>| {
            let photo = inos.contains(&7);
            seen.lock().unwrap().push(inos);
            photo
        });
        let mut heard = bus.subscribe();
        tokio::spawn(relay_access_changes(bus.subscribe(), concerns, bus.clone(), (Duration::from_millis(60), Duration::from_millis(400))));
        let acl = |ino: u64| FsEvent::AclUpdated { ino, parent_ino: 1 };
        let told = |heard: &mut broadcast::Receiver<FsEvent>| {
            std::iter::from_fn(|| heard.try_recv().ok())
                .filter(|event| matches!(event, FsEvent::PhotoUpdate { event: PhotoEvent::AccessChanged }))
                .count()
        };
        let wait = |ms: u64| tokio::time::sleep(Duration::from_millis(ms));

        for ino in [3, 7, 3, 1] {
            bus.send(acl(ino)).unwrap();
        }
        wait(200).await;
        assert_eq!(told(&mut heard), 1);
        assert_eq!(looked_at.lock().unwrap().as_slice(), &[vec![1, 3, 7]]);

        // A folder with no photo: nothing.
        bus.send(acl(4)).unwrap();
        wait(200).await;
        assert_eq!(told(&mut heard), 0);

        // Changes that never stop are told at the longest wait, not never.
        for _ in 0..12 {
            bus.send(acl(7)).unwrap();
            wait(40).await;
        }
        assert!(told(&mut heard) >= 1);
    }

    /// What the tree really says: making folders, moving a photo and putting a file that is none beside
    /// it concern no photo, and no gallery reads again; a photo's own mode, or a change made below the
    /// folder it is in, does (live-sync-tail-2026-12-15.md T4).
    #[test]
    fn only_a_change_of_a_photos_own_readers_concerns_photos() {
        use crate::common::inode::Acl;
        use crate::common::metadata::ROOT_INODE;
        use crate::fsops::attributes::{AccessChange, AttrChange};
        use crate::fsops::{OpCtx, Source};
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        // The admin, who may write the root the test's tree starts at.
        let owner = OpCtx::user(0, Source::Web);
        let source = pool.join("bytes");
        std::fs::write(&source, b"12345").unwrap();
        let import = |parent: u64, name: &str| {
            state.files.sources().native().import_file(parent, name, &source, 1000, 1000, 0o644, Acl::default()).unwrap()
        };
        let photo = import(ROOT_INODE, "a.jpg");
        crate::api::test_support::seed_photo_row(&state, photo.id, "a.jpg", "image", None);
        let mut events = state.event_tx.subscribe();
        let changed = |events: &mut broadcast::Receiver<FsEvent>| -> Vec<u64> {
            std::iter::from_fn(|| events.try_recv().ok())
                .filter_map(|event| match event {
                    FsEvent::AclUpdated { ino, .. } => Some(ino),
                    _ => None,
                })
                .collect()
        };
        let concerns = |inos: Vec<u64>| access_concerns_photos(&state.photo_store, &inos);

        let folders = state.files.mkdir_p(&owner, ROOT_INODE, &["pics", "2026"]).unwrap();
        import(ROOT_INODE, "notes.txt");
        let pics = folders.created[0].id;
        state.files.rename(&owner, &state.metadata.get_inode(photo.id).unwrap().unwrap(), pics, "a.jpg").unwrap();
        let told = changed(&mut events);
        assert!(!told.is_empty(), "the tree tells of its folders' readers as they are made and moved");
        assert!(!concerns(told.clone()), "folders made, a photo moved, a file that is none: {told:?}");

        let chmod = AttrChange { mode: Some(0o600), ..Default::default() };
        state.files.set_attributes(&owner, photo.id, &chmod, true).unwrap();
        assert!(concerns(changed(&mut events)), "the photo's own mode");

        let below = AccessChange { acl: Acl::default(), owner_uid: None, owner_gid: None, recursive: true, owner_below: false };
        state.files.change_access(&owner, pics, &below).unwrap();
        assert!(concerns(changed(&mut events)), "a change below the photo's folder");
        let _ = std::fs::remove_dir_all(&pool);
    }
}

