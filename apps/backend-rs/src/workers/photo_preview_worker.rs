use crate::common::event::{FsEvent, PhotoEvent};
use crate::common::metadata::MetadataStore;
use crate::stores::config_store::ConfigStore;
use crate::stores::photo_store::PhotoStore;
use crate::storage::Storage;
use std::sync::Arc;
use tokio::sync::{broadcast, Semaphore};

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

fn derivative_generation_enabled(config_store: &ConfigStore) -> bool {
    config_store
        .load()
        .ok()
        .flatten()
        .and_then(|config| config.photo_derivative_generation_enabled)
        .unwrap_or(true)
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

fn should_generate_preview(reason: &str) -> bool {
    // Ignore preview-status updates emitted by this worker itself so we do
    // not recursively retrigger preview generation for the same asset.
    !reason.starts_with("preview_")
}

async fn generate_for_asset(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    config_store: Arc<ConfigStore>,
    photo_store: Arc<PhotoStore>,
    storage: Storage,
    event_tx: broadcast::Sender<FsEvent>,
    asset_id: i64,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let Some(asset) = photo_store.get_asset(asset_id)? else {
        return Ok(());
    };
    let preview_enabled = derivative_generation_enabled(&config_store);
    let heic_high_quality_enabled =
        crate::api::photos::photo_heic_high_quality_enabled(&config_store)
            && crate::api::photos::is_heic_asset(&asset);
    if !preview_enabled && !heic_high_quality_enabled {
        return Ok(());
    }

    if heic_high_quality_enabled {
        match crate::api::photos::ensure_cached_photo_heic_high_quality(
            &storage,
            metadata.as_ref(),
            &asset,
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
    if let Some(path) = crate::api::photos::fresh_cached_photo_preview(
        &storage,
        metadata.as_ref(),
        &asset,
    ) {
        if asset.derivative_status != "ready" {
            let _ = photo_store.mark_asset_derivative_status(asset.id, "ready", None);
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

    let _ = photo_store.mark_asset_derivative_status(asset.id, "generating", None);
    if let Ok(Some(updated)) = photo_store.get_asset(asset.id) {
        emit_asset_changed(&event_tx, &updated, "preview_generating");
    }
    match crate::api::photos::ensure_cached_photo_preview(
        &storage,
        metadata.as_ref(),
        &config_store,
        &asset,
    )
    .await
    {
        Ok(Some(path)) => {
            let _ = photo_store.mark_asset_derivative_status(asset.id, "ready", None);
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
            let _ = photo_store.mark_asset_derivative_status(
                asset.id,
                "missing",
                Some("Original file not found"),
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
            let _ = photo_store.mark_asset_derivative_status(asset.id, "error", Some(&e));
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
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    config_store: Arc<ConfigStore>,
    photo_store: Arc<PhotoStore>,
    storage: Storage,
    event_tx: broadcast::Sender<FsEvent>,
    mut event_rx: broadcast::Receiver<FsEvent>,
) {
    let worker_count = photo_preview_worker_count();
    let semaphore = Arc::new(Semaphore::new(worker_count));
    tracing::info!(worker_count, "photo preview worker started, listening for PhotoEvents");

    // Same shape as the thumbnail worker: the broadcast receiver only
    // forwards, a separate task takes permits, so a burst cannot lag the bus.
    let (work_tx, mut work_rx) = tokio::sync::mpsc::channel::<i64>(WORK_QUEUE_DEPTH);
    {
        let metadata = metadata.clone();
        let config_store = config_store.clone();
        let photo_store = photo_store.clone();
        let storage = storage.clone();
        let event_tx = event_tx.clone();
        tokio::spawn(async move {
            while let Some(asset_id) = work_rx.recv().await {
                let Ok(permit) = semaphore.clone().acquire_owned().await else {
                    break;
                };
                let metadata = metadata.clone();
                let config_store = config_store.clone();
                let photo_store = photo_store.clone();
                let storage = storage.clone();
                let event_tx = event_tx.clone();
                tokio::spawn(async move {
                    let _permit = permit;
                    if let Err(e) = generate_for_asset(
                        metadata,
                        config_store,
                        photo_store,
                        storage,
                        event_tx,
                        asset_id,
                    )
                    .await
                    {
                        tracing::error!(asset_id, error = %e, "photo preview worker failed");
                    }
                });
            }
        });
    }

    loop {
        let event = match event_rx.recv().await {
            Ok(event) => event,
            Err(broadcast::error::RecvError::Lagged(skipped)) => {
                tracing::warn!(skipped, "photo preview worker skipped lagged events");
                continue;
            }
            Err(broadcast::error::RecvError::Closed) => break,
        };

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
                if let Err(error) = work_tx.try_send(asset_id) {
                    tracing::warn!(asset_id, %error, "photo preview work queue is full; dropping event");
                }
            }
            FsEvent::PhotoUpdate {
                event: PhotoEvent::AssetDeleted { file_uuid, .. },
            } => {
                // Previews are keyed by uuid; another inode (hard link) may
                // still present the same content.
                if !crate::util::uuid_still_referenced(metadata.as_ref(), &file_uuid) {
                    crate::api::photos::remove_cached_photo_previews(&storage, &file_uuid).await;
                }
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

/// Depth of the hand-off queue between the event bus and the bounded
/// generation pool.
const WORK_QUEUE_DEPTH: usize = 8_192;

#[cfg(test)]
mod tests {
    use super::should_generate_preview;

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
            crate::api::photos::DERIVATIVE_REGENERATE_REASON
        ));
    }
}
