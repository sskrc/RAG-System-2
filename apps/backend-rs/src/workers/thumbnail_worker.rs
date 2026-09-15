use crate::common::event::FsEvent;
use crate::common::inode::FileKind;
use crate::common::metadata::MetadataStore;
use crate::storage::Storage;
use std::sync::Arc;
use tokio::sync::{broadcast, Semaphore};

const MAX_THUMBNAIL_WORKERS: usize = 20;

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
        let _ = tokio::fs::remove_file(path).await;
        let _ = tokio::fs::remove_file(marker).await;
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

pub(crate) async fn generate_for_inode(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    storage: Storage,
    ino: u64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let Some(inode) = metadata.get_inode(ino)? else {
        return Ok(());
    };
    if inode.kind != FileKind::File {
        return Ok(());
    }

    let Some(uuid) = inode.file_uuid.as_deref() else {
        return Ok(());
    };
    if uuid.chars().all(|c| c.is_ascii_digit()) {
        return Ok(());
    }

    let ext = inode.name.rsplit('.').next().unwrap_or("").to_lowercase();
    let Some(read_path) = storage.get_read_path(uuid) else {
        tracing::warn!(uuid, "thumbnail worker: read path not found");
        return Ok(());
    };

    if ext == "zip" {
        refresh_zip_metadata(metadata, read_path, inode).await;
        return Ok(());
    }

    if !crate::api::files::is_thumbnail_supported_ext(&ext) {
        remove_cached_thumbnails(&storage, uuid).await;
        return Ok(());
    }

    remove_cached_thumbnails(&storage, uuid).await;
    let Some(thumb_data) = crate::api::files::generate_thumbnail_data(&read_path, &ext).await
    else {
        tracing::debug!(
            name = inode.name,
            uuid,
            "thumbnail worker: generation returned nothing"
        );
        return Ok(());
    };

    let thumb_paths = storage.get_thumbnail_paths(uuid);
    if thumb_paths.is_empty() {
        return Ok(());
    }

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

    tracing::info!(
        name = inode.name,
        bytes = thumb_data.len(),
        "thumbnail worker saved a thumbnail"
    );
    Ok(())
}

pub async fn start_thumbnail_worker(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    storage: Storage,
    mut event_rx: broadcast::Receiver<FsEvent>,
) {
    let worker_count = thumbnail_worker_count();
    let semaphore = Arc::new(Semaphore::new(worker_count));
    tracing::info!(worker_count, "thumbnail worker started, listening for FsEvents");

    loop {
        let event = match event_rx.recv().await {
            Ok(event) => event,
            Err(broadcast::error::RecvError::Lagged(skipped)) => {
                tracing::warn!(skipped, "thumbnail worker skipped lagged events");
                continue;
            }
            Err(broadcast::error::RecvError::Closed) => break,
        };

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

        let Ok(permit) = semaphore.clone().acquire_owned().await else {
            break;
        };
        let metadata = metadata.clone();
        let storage = storage.clone();

        tokio::spawn(async move {
            let _permit = permit;
            if let Err(e) = generate_for_inode(metadata, storage, ino).await {
                tracing::error!(ino, error = %e, "thumbnail worker failed");
            }
        });
    }
}
