use crate::common::event::{FsEvent, PhotoEvent};
use crate::common::inode::{FileKind, StorageMode};
use crate::common::media_types::media_kind_for_name;
use crate::common::metadata::MetadataStore;
use crate::stores::config_store::ConfigStore;
use crate::stores::media_metadata::{ensure_media_metadata, MediaMetadataStore};
use crate::stores::photo_store::{PhotoAsset, PhotoAssetUpsert, PhotoStore};
use crate::storage::Storage;
use crate::workers::task_queue::{Task, TaskQueue};
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::{broadcast, mpsc};
use tokio::time::{sleep_until, Duration, Instant};

// デバウンスは ino 単位。同じファイルへのイベントが続く間はそのファイルの
// 処理だけを先送りし、他のファイルを巻き込まない。
const PHOTO_EVENT_DEBOUNCE: Duration = Duration::from_secs(2);
const PHOTO_EVENT_QUEUE_CAPACITY: usize = 4096;

#[derive(Debug)]
enum PhotoWorkItem {
    Upsert(u64),
    Delete(u64),
    /// A rename/move whose subject may be a directory. Directories are not
    /// assets, but every asset below them stores a denormalized virtual_path
    /// that has to follow the rename.
    DirectoryMoved {
        ino: u64,
        old_parent_ino: u64,
        old_name: String,
    },
}

#[derive(Debug, Clone, Copy)]
enum PhotoWorkKind {
    Upsert,
    Delete,
}

pub async fn start_photo_event_worker(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    storage: Storage,
    media_metadata_store: Arc<MediaMetadataStore>,
    config_store: Arc<ConfigStore>,
    photo_store: Arc<PhotoStore>,
    task_queue: Arc<TaskQueue>,
    mut event_rx: broadcast::Receiver<FsEvent>,
    event_tx: broadcast::Sender<FsEvent>,
) {
    tracing::info!("photo event worker started, listening for FsEvents");
    let (queue_tx, queue_rx) = mpsc::channel::<PhotoWorkItem>(PHOTO_EVENT_QUEUE_CAPACITY);

    let dispatcher = tokio::spawn(async move {
        loop {
            // `Lagged` only means events were dropped; the receiver stays
            // usable. A `while let Ok(..)` here ended the dispatcher (and
            // photo indexing) for good on the first bulk import.
            let event = match event_rx.recv().await {
                Ok(event) => event,
                Err(broadcast::error::RecvError::Lagged(missed)) => {
                    tracing::warn!(
                        missed,
                        "photo event worker lagged behind the event bus; events dropped \
                         (affected files are picked up by the next scan or modification)"
                    );
                    continue;
                }
                Err(broadcast::error::RecvError::Closed) => break,
            };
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
                FsEvent::FileDeleted { ino, .. } => {
                    if queue_tx.send(PhotoWorkItem::Delete(ino)).await.is_err() {
                        break;
                    }
                }
                _ => {}
            }
        }
    });

    process_photo_queue(
        metadata,
        storage,
        media_metadata_store,
        config_store,
        photo_store,
        task_queue,
        event_tx,
        queue_rx,
    )
    .await;

    if let Err(e) = dispatcher.await {
        tracing::error!(error = %e, "photo event dispatcher failed");
    }
}

async fn process_photo_queue(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    storage: Storage,
    media_metadata_store: Arc<MediaMetadataStore>,
    config_store: Arc<ConfigStore>,
    photo_store: Arc<PhotoStore>,
    task_queue: Arc<TaskQueue>,
    event_tx: broadcast::Sender<FsEvent>,
    mut queue_rx: mpsc::Receiver<PhotoWorkItem>,
) {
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
                let now = Instant::now();
                let mut due: Vec<(u64, Instant, PhotoWorkKind)> = pending
                    .iter()
                    .filter(|(_, (deadline, _))| *deadline <= now)
                    .map(|(&ino, &(deadline, kind))| (ino, deadline, kind))
                    .collect();
                due.sort_by_key(|&(_, deadline, _)| deadline);
                for (ino, _, kind) in due {
                    pending.remove(&ino);
                    run_photo_work_item(
                        &metadata,
                        &storage,
                        &media_metadata_store,
                        &config_store,
                        &photo_store,
                        &task_queue,
                        &event_tx,
                        ino,
                        kind,
                    )
                    .await;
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
        run_photo_work_item(
            &metadata,
            &storage,
            &media_metadata_store,
            &config_store,
            &photo_store,
            &task_queue,
            &event_tx,
            ino,
            kind,
        )
        .await;
    }
}

async fn run_photo_work_item(
    metadata: &Arc<dyn MetadataStore + Send + Sync>,
    storage: &Storage,
    media_metadata_store: &Arc<MediaMetadataStore>,
    config_store: &Arc<ConfigStore>,
    photo_store: &Arc<PhotoStore>,
    task_queue: &Arc<TaskQueue>,
    event_tx: &broadcast::Sender<FsEvent>,
    ino: u64,
    kind: PhotoWorkKind,
) {
    match kind {
        PhotoWorkKind::Upsert => {
            if let Err(e) = handle_photo_file_event(
                metadata.clone(),
                storage.clone(),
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
            let deleted_assets = photo_store.list_assets_by_ino(ino).unwrap_or_default();
            if let Err(e) = photo_store.delete_assets_by_ino(ino) {
                tracing::error!(ino, error = %e, "photo event worker failed to remove an ino");
            } else {
                for asset in deleted_assets {
                    emit_photo_event(event_tx, photo_asset_deleted_event(&asset));
                    emit_photo_event(
                        event_tx,
                        PhotoEvent::PeopleChanged {
                            asset_id: Some(asset.id),
                            person_ids: Vec::new(),
                            cluster_ids: Vec::new(),
                            reason: "asset_deleted".to_string(),
                        },
                    );
                    emit_photo_event(
                        event_tx,
                        PhotoEvent::SimilarityChanged {
                            asset_id: Some(asset.id),
                            group_id: None,
                            status: None,
                            reason: "asset_deleted".to_string(),
                        },
                    );
                }
            }
        }
    }
}

fn join_virtual_path(parent: &str, name: &str) -> String {
    format!("{}/{}", parent.trim_end_matches('/'), name)
}

/// Fix the denormalized `photo_assets.virtual_path` under a directory that
/// was renamed or moved. The inode tree has already been updated when the
/// event arrives, so the new path comes from the inode and the old path from
/// the (unchanged) old parent plus the old name.
fn handle_directory_moved(
    metadata: &Arc<dyn MetadataStore + Send + Sync>,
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
    let old_parent_path = match crate::util::get_full_path(metadata.as_ref(), old_parent_ino) {
        Ok(path) => path,
        Err(_) => return,
    };
    let old_path = join_virtual_path(&old_parent_path, old_name);
    let new_path = match crate::util::get_full_path(metadata.as_ref(), ino) {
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
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    storage: Storage,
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

    // 写真インデックスの対象はオブジェクトストレージのみ
    // (FS パススルー / Google Drive のマウントは対象外)。
    if metadata.get_storage_mode_ino(ino) != StorageMode::Object {
        return Ok(());
    }
    let Some(shared_metadata) = ensure_media_metadata(
        media_metadata_store.as_ref(),
        metadata.as_ref(),
        &storage,
        &inode,
    )
    .await?
    else {
        return Ok(());
    };

    let asset =
        photo_store.upsert_asset(PhotoAssetUpsert::from_media_metadata(&shared_metadata))?;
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

async fn queue_photo_index(
    config_store: &ConfigStore,
    photo_store: &PhotoStore,
    task_queue: &TaskQueue,
    asset: &PhotoAsset,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if !photo_index_has_enabled_work(config_store, asset) {
        return Ok(());
    }

    // Per-user directory/extension rules are display filters, not processing
    // filters. We still analyze hidden assets so face clusters, duplicate
    // groups, and previews are already populated if the user later changes
    // the visibility rules.
    let task_id = crate::workers::task_queue::photo_index_task_id(&asset.file_uuid);
    let task = Task {
        id: task_id.clone(),
        task_type: "photo_index".to_string(),
        payload: serde_json::json!({
            "asset_id": asset.id,
            "uuid": asset.file_uuid,
            "ino": asset.ino,
            "filename": asset.filename,
            "path": asset.virtual_path,
            "media_type": asset.media_type,
            "extension": asset.extension,
            "size": asset.size,
            "modified_at": asset.modified_at,
            "captured_at": asset.captured_at,
        }),
    };
    task_queue.enqueue(&task).await?;
    photo_store.mark_asset_index_queued(asset.id, &task_id)?;
    Ok(())
}

fn photo_index_has_enabled_work(config_store: &ConfigStore, asset: &PhotoAsset) -> bool {
    let config = config_store.load().ok().flatten();
    let photo_explorer_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_explorer_enabled)
        .unwrap_or(true);
    if !photo_explorer_enabled {
        return false;
    }
    let face_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_face_detection_enabled)
        .unwrap_or(true);
    let similarity_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_similarity_detection_enabled)
        .unwrap_or(true);
    let video_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_video_analysis_enabled)
        .unwrap_or(true);
    let semantic_search_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_semantic_search_enabled)
        .unwrap_or(true);
    crate::workers::photo_index_worker::photo_index_has_work(
        &asset.media_type,
        face_enabled,
        similarity_enabled,
        semantic_search_enabled,
        video_enabled,
    )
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

fn photo_asset_deleted_event(asset: &PhotoAsset) -> PhotoEvent {
    PhotoEvent::AssetDeleted {
        asset_id: asset.id,
        ino: asset.ino,
        file_uuid: asset.file_uuid.clone(),
        virtual_path: asset.virtual_path.clone(),
        media_type: asset.media_type.clone(),
    }
}
