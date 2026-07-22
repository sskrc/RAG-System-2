use crate::common::event::{FsEvent, PhotoEvent};
use crate::common::inode::FileKind;
use crate::common::media_types::media_kind_for_name;
use crate::common::metadata::MetadataStore;
use crate::config_store::ConfigStore;
use crate::media_metadata::{ensure_media_metadata, MediaMetadataStore};
use crate::photo_store::{PhotoAsset, PhotoAssetUpsert, PhotoRoot, PhotoStore};
use crate::storage::Storage;
use crate::task_queue::{Task, TaskQueue};
use std::sync::Arc;
use tokio::sync::{broadcast, mpsc};
use tokio::time::{sleep, Duration, Instant};

const PHOTO_EVENT_DEBOUNCE: Duration = Duration::from_secs(2);
const PHOTO_EVENT_QUEUE_CAPACITY: usize = 4096;

#[derive(Debug)]
enum PhotoWorkItem {
    Upsert(u64),
    Delete(u64),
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
    println!("Photo event worker started, listening for FsEvents...");
    let (queue_tx, queue_rx) = mpsc::channel::<PhotoWorkItem>(PHOTO_EVENT_QUEUE_CAPACITY);

    let dispatcher = tokio::spawn(async move {
        while let Ok(event) = event_rx.recv().await {
            match event {
                FsEvent::FileCreated { ino, .. }
                | FsEvent::FileModified { ino, .. }
                | FsEvent::Renamed { ino, .. } => {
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
        eprintln!("Photo event dispatcher failed: {}", e);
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
    while let Some(first_ino) = queue_rx.recv().await {
        let mut pending = vec![first_ino];

        let debounce = sleep(PHOTO_EVENT_DEBOUNCE);
        tokio::pin!(debounce);

        loop {
            tokio::select! {
                next_ino = queue_rx.recv() => {
                    match next_ino {
                        Some(item) => {
                            pending.push(item);
                            debounce.as_mut().reset(Instant::now() + PHOTO_EVENT_DEBOUNCE);
                        }
                        None => {
                            break;
                        }
                    }
                }
                _ = &mut debounce => {
                    break;
                }
            }
        }

        for item in pending {
            match item {
                PhotoWorkItem::Upsert(ino) => {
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
                        eprintln!("Photo event worker failed for ino {}: {}", ino, e);
                    }
                }
                PhotoWorkItem::Delete(ino) => {
                    let deleted_assets = photo_store.list_assets_by_ino(ino).unwrap_or_default();
                    if let Err(e) = photo_store.delete_assets_by_ino(ino) {
                        eprintln!("Photo event worker failed to remove ino {}: {}", ino, e);
                    } else {
                        for asset in deleted_assets {
                            emit_photo_event(&event_tx, photo_asset_deleted_event(&asset));
                            emit_photo_event(
                                &event_tx,
                                PhotoEvent::PeopleChanged {
                                    asset_id: Some(asset.id),
                                    root_id: Some(asset.root_id),
                                    person_ids: Vec::new(),
                                    cluster_ids: Vec::new(),
                                    reason: "asset_deleted".to_string(),
                                },
                            );
                            emit_photo_event(
                                &event_tx,
                                PhotoEvent::SimilarityChanged {
                                    asset_id: Some(asset.id),
                                    root_id: Some(asset.root_id),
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

    let Some(root) = matching_photo_root(metadata.as_ref(), photo_store.as_ref(), ino)? else {
        return Ok(());
    };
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

    let asset = photo_store.upsert_asset(PhotoAssetUpsert::from_media_metadata(
        root.id,
        &shared_metadata,
    ))?;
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

fn matching_photo_root(
    metadata: &dyn MetadataStore,
    photo_store: &PhotoStore,
    ino: u64,
) -> Result<Option<PhotoRoot>, Box<dyn std::error::Error + Send + Sync>> {
    let roots = photo_store.list_roots()?;
    if roots.is_empty() {
        return Ok(None);
    }

    let mut current = Some(ino);
    while let Some(current_ino) = current {
        if let Some(root) = roots
            .iter()
            .find(|root| root.enabled && root.root_ino == current_ino)
            .cloned()
        {
            return Ok(Some(root));
        }
        let Some(inode) = metadata.get_inode(current_ino)? else {
            break;
        };
        if inode.parent_id == current_ino || inode.parent_id == 0 {
            break;
        }
        current = Some(inode.parent_id);
    }
    Ok(None)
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
    // filters. We still analyze hidden assets under an enabled photo root so
    // face clusters, duplicate groups, and previews are already populated if
    // the user later changes the visibility rules.
    let task_id = uuid::Uuid::new_v4().to_string();
    let task = Task {
        id: task_id.clone(),
        task_type: "photo_index".to_string(),
        payload: serde_json::json!({
            "asset_id": asset.id,
            "root_id": asset.root_id,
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
    if asset.media_type.eq_ignore_ascii_case("video") {
        return face_enabled && video_enabled;
    }
    if asset.media_type.eq_ignore_ascii_case("image") {
        return face_enabled || similarity_enabled;
    }
    false
}

fn emit_photo_event(event_tx: &broadcast::Sender<FsEvent>, event: PhotoEvent) {
    let _ = event_tx.send(FsEvent::PhotoUpdate { event });
}

fn photo_asset_changed_event(asset: &PhotoAsset, reason: &str) -> PhotoEvent {
    PhotoEvent::AssetChanged {
        asset_id: asset.id,
        root_id: asset.root_id,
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
        root_id: asset.root_id,
        ino: asset.ino,
        file_uuid: asset.file_uuid.clone(),
        virtual_path: asset.virtual_path.clone(),
        media_type: asset.media_type.clone(),
    }
}
