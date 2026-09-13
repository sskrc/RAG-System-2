use crate::common::event::{FsEvent, PhotoEvent};
use crate::stores::photo_store::PhotoStore;
use std::sync::Arc;
use tokio::sync::{broadcast, mpsc};

pub const PHOTO_SIMILARITY_QUEUE_CAPACITY: usize = 4096;

#[derive(Debug, Clone, Copy)]
pub struct PhotoSimilarityJob {
    pub asset_id: i64,
}

pub async fn start_photo_similarity_worker(
    photo_store: Arc<PhotoStore>,
    mut queue_rx: mpsc::Receiver<PhotoSimilarityJob>,
    event_tx: broadcast::Sender<FsEvent>,
) {
    tracing::info!("photo similarity worker started, processing one asset at a time");
    while let Some(job) = queue_rx.recv().await {
        let worker_store = photo_store.clone();
        let asset_id = job.asset_id;
        match tokio::task::spawn_blocking(move || {
            worker_store.refresh_similarity_for_asset_by_id(asset_id)
        })
        .await
        {
            Ok(Ok(Some(group_id))) => {
                tracing::info!(asset_id, group_id, "photo similarity worker refreshed an asset into a group");
                let _ = event_tx.send(FsEvent::PhotoUpdate {
                    event: PhotoEvent::SimilarityChanged {
                        asset_id: Some(asset_id),
                        group_id: Some(group_id),
                        status: Some("pending".to_string()),
                        reason: "similarity_refreshed".to_string(),
                    },
                });
            }
            Ok(Ok(None)) => {}
            Ok(Err(e)) => {
                tracing::error!(asset_id, error = %e, "photo similarity worker failed");
            }
            Err(e) => {
                tracing::error!(asset_id, error = %e, "photo similarity worker task failed");
            }
        }
    }
}
