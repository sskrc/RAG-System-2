use crate::common::event::{FsEvent, PhotoEvent};
use crate::stores::config_store::ConfigStore;
use crate::stores::photo_store::PhotoStore;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::broadcast;

pub const PHOTO_SIMILARITY_QUEUE_CAPACITY: usize = 4096;

/// How often the pending groups get their upkeep (prune + backfill). It used
/// to run inside every `GET /photos/similarity/groups` (PA-25).
const UPKEEP_INTERVAL: Duration = Duration::from_secs(10 * 60);

/// How many pending groups the backfill tries to have: the largest page the
/// listing serves.
const UPKEEP_TARGET_GROUPS: usize = 200;

#[derive(Debug, Clone, Copy)]
pub struct PhotoSimilarityJob {
    pub asset_id: i64,
}

/// Whether similar photos are grouped at all (`photo_similarity_detection_enabled`).
/// Read at each job and each upkeep, so turning it off stops both at once.
pub fn similarity_enabled(config_store: &ConfigStore) -> bool {
    crate::workers::photo_index_worker::PhotoIndexSwitches::from_config(
        config_store.load().ok().flatten().as_ref(),
    )
    .similarity
}

pub async fn start_photo_similarity_worker(
    app: Arc<crate::services::context::AppContext>,
    queue_rx: crate::services::context::SharedReceiver<PhotoSimilarityJob>,
) {
    let mut queue_rx = queue_rx.lock().await;
    let photo_store = app.photo_store.clone();
    let config_store = app.config_store.clone();
    let event_tx = app.event_tx.clone();
    tracing::info!("photo similarity worker started, processing one asset at a time");
    // Photos the backfill found no group for, so the next run skips them. A
    // job for one (it was indexed again) makes it a candidate again.
    let mut tried = HashSet::new();
    // The first tick is immediate: upkeep once at startup.
    let mut upkeep = tokio::time::interval(UPKEEP_INTERVAL);
    upkeep.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            job = queue_rx.recv() => {
                let Some(job) = job else { break };
                tried.remove(&job.asset_id);
                if similarity_enabled(&config_store) {
                    refresh_one(&photo_store, &event_tx, job.asset_id).await;
                }
            }
            _ = upkeep.tick() => {
                if similarity_enabled(&config_store) {
                    tried = run_upkeep(&photo_store, &event_tx, tried).await;
                }
            }
        }
    }
}

async fn refresh_one(photo_store: &Arc<PhotoStore>, event_tx: &broadcast::Sender<FsEvent>, asset_id: i64) {
    let worker_store = photo_store.clone();
    match tokio::task::spawn_blocking(move || worker_store.refresh_similarity_for_asset_by_id(asset_id)).await {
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

/// One upkeep run off the async threads. Hands `tried` back (it moves into
/// the blocking task); a failed task starts it over empty.
async fn run_upkeep(
    photo_store: &Arc<PhotoStore>,
    event_tx: &broadcast::Sender<FsEvent>,
    mut tried: HashSet<i64>,
) -> HashSet<i64> {
    let worker_store = photo_store.clone();
    let outcome = tokio::task::spawn_blocking(move || {
        let result = worker_store.maintain_similarity_groups(UPKEEP_TARGET_GROUPS, &mut tried);
        (result, tried)
    })
    .await;
    match outcome {
        Ok((Ok(upkeep), tried)) => {
            if upkeep.pruned > 0 || upkeep.created > 0 {
                tracing::info!(pruned = upkeep.pruned, created = upkeep.created, "photo similarity upkeep changed the pending groups");
                let _ = event_tx.send(FsEvent::PhotoUpdate {
                    event: PhotoEvent::SimilarityChanged {
                        asset_id: None,
                        group_id: None,
                        status: Some("pending".to_string()),
                        reason: "similarity_upkeep".to_string(),
                    },
                });
            }
            tried
        }
        Ok((Err(e), tried)) => {
            tracing::error!(error = %e, "photo similarity upkeep failed");
            tried
        }
        Err(e) => {
            tracing::error!(error = %e, "photo similarity upkeep task failed");
            HashSet::new()
        }
    }
}
