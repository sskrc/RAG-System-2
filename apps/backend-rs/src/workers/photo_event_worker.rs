use crate::common::event::{FsEvent, PhotoEvent};
use crate::common::inode::FileKind;
use crate::common::media_types::{media_kind_for_extension, media_kind_for_name};
use crate::storage::tree::TreeStore;
use crate::stores::config_store::ConfigStore;
use crate::services::media_metadata::ensure_media_metadata;
use crate::stores::media_metadata::MediaMetadataStore;
use crate::stores::photo_store::{PhotoAsset, PhotoAssetUpsert, PhotoStore, RemovedPhoto};
use crate::fsops::FileOps;
use crate::storage::Storage;
use crate::workers::catch_up::CatchUp;
use crate::workers::photo_reconcile::{asset_is_current, queue_photo_index};
use crate::services::task_queue::TaskQueue;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use tokio::sync::{broadcast, mpsc};
use tokio::time::{sleep_until, Duration, Instant};

// デバウンスは ino 単位。同じファイルへのイベントが続く間はそのファイルの
// 処理だけを先送りし、他のファイルを巻き込まない。
const PHOTO_EVENT_DEBOUNCE: Duration = Duration::from_secs(2);
const PHOTO_EVENT_QUEUE_CAPACITY: usize = 4096;

/// Dropped events of this worker. The pass that finds what they named is
/// [`catch_up_items`]; a restart has its own, the boot scan.
static PHOTO_CATCH_UP: CatchUp = CatchUp::new("photo event worker");
/// Quiet time on the bus before that pass runs, so an import that keeps
/// lagging the bus is scanned once, after it.
const PHOTO_CATCH_UP_SETTLE: Duration = Duration::from_secs(30);

/// Ask for a catch-up pass: the photo index switches changed, and assets
/// indexed before may lack what is asked of them now.
pub fn request_photo_catch_up() {
    PHOTO_CATCH_UP.request();
}
/// Inodes listed per page by the catch-up pass.
const CATCH_UP_PAGE: usize = 500;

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
    let config_store = app.config_store.clone();
    let photo_store = app.photo_store.clone();
    let task_queue = app.task_queue.clone();
    let mut event_rx = app.event_tx.subscribe();
    let event_tx = app.event_tx.clone();
    tracing::info!("photo event worker started, listening for FsEvents");
    let (queue_tx, queue_rx) = mpsc::channel::<PhotoWorkItem>(PHOTO_EVENT_QUEUE_CAPACITY);
    let deleted_files = Arc::new(DeletedFiles::default());

    // What the bus dropped goes through the same queue as the events, so the
    // debounce folds a file found by both into one run.
    let catch_up = {
        let metadata = metadata.clone();
        let photo_store = photo_store.clone();
        let config_store = config_store.clone();
        let task_queue = task_queue.clone();
        let queue_tx = queue_tx.clone();
        tokio::spawn(async move {
            loop {
                PHOTO_CATCH_UP.requested(PHOTO_CATCH_UP_SETTLE).await;
                if !photo_config_enabled(&config_store) {
                    continue;
                }
                let (metadata, photo_store, task_queue) =
                    (metadata.clone(), photo_store.clone(), task_queue.clone());
                let config = config_store.load().ok().flatten();
                let items = match tokio::task::spawn_blocking(move || {
                    catch_up_items(metadata.as_ref(), &photo_store, &task_queue, config.as_ref())
                })
                .await
                {
                    Ok(items) => items,
                    Err(error) => {
                        tracing::error!(%error, "photo catch-up pass failed");
                        continue;
                    }
                };
                tracing::info!(
                    items = items.len(),
                    "photo catch-up pass queued the files the dropped events named"
                );
                for item in items {
                    if queue_tx.send(item).await.is_err() {
                        return;
                    }
                }
            }
        })
    };

    let dispatcher_deleted = deleted_files.clone();
    let dispatcher = tokio::spawn(async move {
        while let Some(event) = PHOTO_CATCH_UP.recv(&mut event_rx).await {
            match event {
                FsEvent::FileCreated { ino, .. } | FsEvent::FileModified { ino, .. } => {
                    if queue_tx.send(PhotoWorkItem::Upsert(ino)).await.is_err() {
                        break;
                    }
                }
                FsEvent::Renamed {
                    ino,
                    old_parent_ino,
                    old_name,
                    ..
                } => {
                    // Files re-resolve their own path through Upsert; the
                    // directory case is handled by DirectoryMoved.
                    if queue_tx
                        .send(PhotoWorkItem::DirectoryMoved {
                            ino,
                            old_parent_ino,
                            old_name,
                        })
                        .await
                        .is_err()
                    {
                        break;
                    }
                    if queue_tx.send(PhotoWorkItem::Upsert(ino)).await.is_err() {
                        break;
                    }
                }
                FsEvent::FileDeleted {
                    ino,
                    file_uuid,
                    readers,
                    path,
                    ..
                } => {
                    // No uuid: another hard link keeps the inode and its
                    // content, so the asset stays and only follows its
                    // remaining name. Deleting it took its albums and manual
                    // face work with it (PA-26).
                    let item = if file_uuid.is_some() {
                        dispatcher_deleted.note(ino, DeletedFile { readers, path });
                        PhotoWorkItem::Delete(ino)
                    } else {
                        PhotoWorkItem::Upsert(ino)
                    };
                    // Not an `if` alone in the arm: clippy would fold it into a
                    // match guard, and a guard that sends is easy to misread.
                    let sent = queue_tx.send(item).await;
                    if sent.is_err() {
                        break;
                    }
                }
                _ => {}
            }
        }
        // The bus is gone: let the queue close so the worker finishes what
        // it holds and returns.
        catch_up.abort();
    });

    process_photo_queue(
        metadata,
        storage,
        files,
        media_metadata_store,
        config_store,
        photo_store,
        task_queue,
        event_tx,
        queue_rx,
        deleted_files,
    )
    .await;

    if let Err(e) = dispatcher.await {
        tracing::error!(error = %e, "photo event dispatcher failed");
    }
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
    config_store: Arc<ConfigStore>,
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
                    &config_store,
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

/// What the dropped events would have said, found from the tree: media
/// files whose asset is missing or describes other content, assets of files
/// that are no longer photos, and the tombstones of deleted photos nobody
/// announced.
///
/// All go through the ordinary queue, which checks again when it gets to
/// them — an Upsert re-reads the file, a Delete keeps the asset if the inode
/// still has a name — so a file whose events were not lost only costs one
/// more look.
fn catch_up_items(
    metadata: &TreeStore,
    photo_store: &PhotoStore,
    task_queue: &TaskQueue,
    config: Option<&crate::common::config::Config>,
) -> Vec<PhotoWorkItem> {
    let assets = match photo_store.list_all_assets() {
        Ok(assets) => assets,
        Err(error) => {
            tracing::error!(%error, "photo catch-up pass could not list assets");
            return Vec::new();
        }
    };
    let mut unseen: HashMap<u64, &PhotoAsset> =
        assets.iter().map(|asset| (asset.ino, asset)).collect();
    let mut items = Vec::new();
    let mut cursor = 0;
    loop {
        let page = match metadata.list_file_inos_after(cursor, CATCH_UP_PAGE) {
            Ok(page) => page,
            Err(error) => {
                // A partial walk cannot tell a gone file from an unlisted
                // one, so it deletes nothing.
                tracing::error!(%error, "photo catch-up pass could not list inodes");
                return items;
            }
        };
        let Some(&last) = page.last() else {
            break;
        };
        cursor = last;
        for ino in page {
            let inode = match metadata.get_inode(ino) {
                Ok(Some(inode)) => inode,
                Ok(None) => continue,
                Err(_) => {
                    // Unreadable is not gone.
                    unseen.remove(&ino);
                    continue;
                }
            };
            if inode.kind != FileKind::File || media_kind_for_name(&inode.name).is_none() {
                continue;
            }
            match unseen.remove(&ino) {
                Some(asset) if asset_is_current(config, photo_store, task_queue, asset, &inode) => {}
                _ => items.push(PhotoWorkItem::Upsert(ino)),
            }
        }
    }
    let mut gone: Vec<u64> = unseen.into_keys().collect();
    match photo_store.removed_photo_inos() {
        Ok(removed) => gone.extend(removed),
        Err(error) => tracing::error!(%error, "photo catch-up pass could not list deleted photos"),
    }
    gone.sort_unstable();
    gone.dedup();
    items.extend(gone.into_iter().map(PhotoWorkItem::Delete));
    items
}

async fn run_photo_work_item(
    metadata: &Arc<TreeStore>,
    storage: &Storage,
    files: &Arc<FileOps>,
    media_metadata_store: &Arc<MediaMetadataStore>,
    config_store: &Arc<ConfigStore>,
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
    match kind {
        PhotoWorkKind::Upsert => {
            if let Err(e) = handle_photo_file_event(
                metadata.clone(),
                files.clone(),
                media_metadata_store.clone(),
                config_store.clone(),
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
            let assets = photo_store.list_assets_by_ino(ino).unwrap_or_default();
            if !assets.is_empty() {
                if let Err(e) = photo_store.delete_assets_by_ino(ino) {
                    tracing::error!(ino, error = %e, "photo event worker failed to remove an ino");
                    return;
                }
                for asset in &assets {
                    storage.remove_photo_face_thumbnails(&asset.file_uuid).await;
                }
                gone.extend(assets.iter().map(GonePhoto::from_asset));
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
        Ok(count) => emit_photo_event(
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

async fn handle_photo_file_event(
    metadata: Arc<TreeStore>,
    files: Arc<FileOps>,
    media_metadata_store: Arc<MediaMetadataStore>,
    config_store: Arc<ConfigStore>,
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
    if !photo_config_enabled(&config_store) {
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
        config_store.as_ref(),
        photo_store.as_ref(),
        task_queue.as_ref(),
        &asset,
    )
    .await?;
    let changed = photo_store.get_asset(asset.id)?.unwrap_or(asset);
    emit_photo_event(
        &event_tx,
        photo_asset_changed_event(&changed, "filesystem_event"),
    );
    Ok(())
}

fn photo_config_enabled(config_store: &ConfigStore) -> bool {
    config_store
        .load()
        .ok()
        .flatten()
        .map(|config| config.photo_explorer_enabled.unwrap_or(true))
        .unwrap_or(true)
}

fn emit_photo_event(event_tx: &broadcast::Sender<FsEvent>, event: PhotoEvent) {
    let _ = event_tx.send(FsEvent::PhotoUpdate { event });
}

fn photo_asset_changed_event(asset: &PhotoAsset, reason: &str) -> PhotoEvent {
    PhotoEvent::AssetChanged {
        asset_id: asset.id,
        ino: asset.ino,
        file_uuid: asset.file_uuid.clone(),
        virtual_path: asset.virtual_path.clone(),
        media_type: asset.media_type.clone(),
        status: asset.photo_index_status.clone(),
        reason: reason.to_string(),
    }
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
        emit_photo_event(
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
            emit_photo_event(
                event_tx,
                PhotoEvent::PeopleChanged {
                    asset_id: Some(asset_id),
                    person_ids: Vec::new(),
                    cluster_ids: Vec::new(),
                    reason: "asset_deleted".to_string(),
                },
            );
        }
        emit_photo_event(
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
            &state.config_store,
            &state.photo_store,
            &state.task_queue,
            &state.event_tx,
            ino,
            kind,
            DeletedFile::default(),
        )
        .await;
    }

    /// The seeded asset records `modified_at = ino`; give the inode the same
    /// time so the asset describes it.
    fn match_mtime(state: &crate::api::ApiState, ino: u64) {
        let update = crate::common::metadata::InodeUpdate {
            mtime: Some(std::time::UNIX_EPOCH + Duration::from_secs(ino)),
            ..Default::default()
        };
        assert!(state.metadata.update_inode(ino, &update).unwrap());
    }

    /// AR-37: with AI processing off, a file event queues no photo analysis,
    /// just as the start-up scan queues none.
    #[test]
    fn no_photo_analysis_is_queued_while_ai_processing_is_off() {
        let (state, _metadata) = test_state_for_workers();
        seed_photo_asset(&state, 10, "a.jpg", "image", None);
        let asset = state.photo_store.list_assets_by_ino(10).unwrap().remove(0);
        let save = |enabled: bool| {
            state
                .config_store
                .save(&crate::common::config::Config {
                    ai_processing_enabled: Some(enabled),
                    ..Default::default()
                })
                .unwrap()
        };
        let wanted = || {
            let config = state.config_store.load().unwrap();
            crate::workers::photo_reconcile::wanted_work(config.as_ref(), &asset.media_type).any()
        };
        save(true);
        assert!(wanted());
        save(false);
        assert!(!wanted());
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
        match_mtime(&state, 10);
        seed_photo_asset(&state, 11, "rewritten.jpg", "image", None);
        match_mtime(&state, 11);
        // Written again after the asset was made.
        let update = crate::common::metadata::InodeUpdate {
            mtime: Some(std::time::UNIX_EPOCH + Duration::from_secs(500)),
            ..Default::default()
        };
        state.metadata.update_inode(11, &update).unwrap();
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

        let ai_off = crate::common::config::Config {
            ai_processing_enabled: Some(false),
            ..Default::default()
        };
        let items = catch_up_items(metadata.as_ref(), &state.photo_store, &state.task_queue, Some(&ai_off));
        assert_eq!(
            items,
            vec![
                PhotoWorkItem::Upsert(11),
                PhotoWorkItem::Upsert(20),
                PhotoWorkItem::Delete(12),
            ]
        );
    }

    /// AR-71: the catch-up pass asks what the startup scan asks. Unchanged
    /// files are redone when their analysis is not what the switches ask for
    /// now: a vector of another model, faces never looked for while face
    /// detection is on, a queued state with no task behind it.
    #[test]
    fn the_catch_up_pass_redoes_what_the_switches_ask_for_now() {
        let (state, metadata) = test_state_for_workers();
        let model = crate::common::photo_embedding::model_id();
        let indexed = |ino: u64, vector_model: &str, faces: bool| {
            seed_photo_asset(&state, ino, &format!("{ino}.jpg"), "image", None);
            match_mtime(&state, ino);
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
        match_mtime(&state, 33);

        let pass = |face: bool| {
            let config = crate::common::config::Config {
                ai_processing_enabled: Some(true),
                photo_face_detection_enabled: Some(face),
                ..Default::default()
            };
            catch_up_items(metadata.as_ref(), &state.photo_store, &state.task_queue, Some(&config))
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
        assert!(state.photo_store.list_assets_by_ino(10).unwrap().is_empty(), "gone with the inode");
        let mut events = state.event_tx.subscribe();
        run_photo_work_item(
            &metadata,
            &state.storage,
            &state.files,
            &state.media_metadata_store,
            &state.config_store,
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
        assert_eq!(state.photo_store.list_assets_by_ino(10).unwrap().len(), 1);

        // The last name goes while FUSE still holds it open (PA-69): the
        // inode row stays, nameless, and the asset still goes.
        state.metadata.unlink_child(1, "album-a.jpg").unwrap();
        assert!(state.metadata.get_inode(10).unwrap().is_some());
        run(&state, &metadata, 10, PhotoWorkKind::Delete).await;
        assert!(state.photo_store.list_assets_by_ino(10).unwrap().is_empty());
        // Closed at last: nothing is left to announce twice.
        state.metadata.remove_inode(10).unwrap();
        assert_eq!(state.photo_store.take_removed_photo(10).unwrap(), None);
    }
}
