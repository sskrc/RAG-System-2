use crate::common::event::{FsEvent, PhotoEvent};
use crate::photo_store::PhotoStore;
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
    println!("Photo similarity worker started, processing one asset at a time...");
    while let Some(job) = queue_rx.recv().await {
        let worker_store = photo_store.clone();
        let lookup_store = photo_store.clone();
        let asset_id = job.asset_id;
        match tokio::task::spawn_blocking(move || {
            worker_store.refresh_similarity_for_asset_by_id(asset_id)
        })
        .await
        {
            Ok(Ok(Some(group_id))) => {
                println!(
                    "Photo similarity worker: refreshed asset {} into group {}",
                    asset_id, group_id
                );
                let root_id = lookup_store
                    .get_asset(asset_id)
                    .ok()
                    .flatten()
                    .map(|asset| asset.root_id);
                let _ = event_tx.send(FsEvent::PhotoUpdate {
                    event: PhotoEvent::SimilarityChanged {
                        asset_id: Some(asset_id),
                        root_id,
                        group_id: Some(group_id),
                        status: Some("pending".to_string()),
                        reason: "similarity_refreshed".to_string(),
                    },
                });
            }
            Ok(Ok(None)) => {}
            Ok(Err(e)) => {
                eprintln!(
                    "Photo similarity worker failed for asset {}: {}",
                    asset_id, e
                );
            }
            Err(e) => {
                eprintln!(
                    "Photo similarity worker task failed for asset {}: {}",
                    asset_id, e
                );
            }
        }
    }
}
