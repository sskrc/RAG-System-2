use crate::common::event::FsEvent;
use crate::common::inode::FileKind;
use crate::common::media_types::media_kind_for_name;
use crate::common::metadata::MetadataStore;
use crate::stores::media_metadata::{ensure_media_metadata, ContentFingerprint, MediaMetadataStore};
use crate::storage::Storage;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::{broadcast, mpsc};
use tokio::time::{sleep, Duration, Instant};

const MEDIA_EVENT_DEBOUNCE: Duration = Duration::from_secs(2);
/// A batch is processed this long after its first event at the latest. The
/// debounce is one timer for the whole filesystem, so without a cap any
/// steady stream of writes anywhere (a bulk copy, an SMB sync, a growing
/// log) postponed every file's metadata — and the dropping of an
/// overwritten file's stale derivatives — indefinitely (PA-143).
const MEDIA_EVENT_MAX_WAIT: Duration = Duration::from_secs(10);
const MEDIA_EVENT_QUEUE_CAPACITY: usize = 4096;

#[derive(Debug, Clone, Copy)]
enum MediaWorkItem {
    Upsert(u64),
    Delete(u64),
}

impl MediaWorkItem {
    fn ino(self) -> u64 {
        match self {
            Self::Upsert(ino) | Self::Delete(ino) => ino,
        }
    }
}

pub async fn start_media_metadata_event_worker(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    storage: Storage,
    media_metadata_store: Arc<MediaMetadataStore>,
    mut event_rx: broadcast::Receiver<FsEvent>,
) {
    tracing::info!("media metadata event worker started, listening for FsEvents");
    let (queue_tx, mut queue_rx) = mpsc::channel(MEDIA_EVENT_QUEUE_CAPACITY);

    tokio::spawn(async move {
        loop {
            // `Lagged` is recoverable; only `Closed` ends the dispatcher.
            let event = match event_rx.recv().await {
                Ok(event) => event,
                Err(broadcast::error::RecvError::Lagged(missed)) => {
                    tracing::warn!(
                        missed,
                        "media metadata event worker lagged behind the event bus; events dropped"
                    );
                    continue;
                }
                Err(broadcast::error::RecvError::Closed) => break,
            };
            let item = match event {
                FsEvent::FileCreated { ino, .. }
                | FsEvent::FileModified { ino, .. }
                | FsEvent::Renamed { ino, .. } => Some(MediaWorkItem::Upsert(ino)),
                FsEvent::FileDeleted { ino, .. } => Some(MediaWorkItem::Delete(ino)),
                _ => None,
            };
            if let Some(item) = item {
                if queue_tx.send(item).await.is_err() {
                    break;
                }
            }
        }
    });

    while let Some(first) = queue_rx.recv().await {
        let pending =
            collect_batch(first, &mut queue_rx, MEDIA_EVENT_DEBOUNCE, MEDIA_EVENT_MAX_WAIT).await;
        for item in pending.into_values() {
            if let Err(error) = process_media_event(
                metadata.as_ref(),
                &storage,
                media_metadata_store.as_ref(),
                item,
            )
            .await
            {
                tracing::error!(
                    ino = item.ino(),
                    %error,
                    "media metadata event worker failed"
                );
            }
        }
    }
}

/// Gather the events that follow `first` until `debounce` passes with none,
/// or `max_wait` after `first`, whichever comes sooner.
async fn collect_batch(
    first: MediaWorkItem,
    queue_rx: &mut mpsc::Receiver<MediaWorkItem>,
    debounce: Duration,
    max_wait: Duration,
) -> HashMap<u64, MediaWorkItem> {
    let mut pending = HashMap::from([(first.ino(), first)]);
    let deadline = Instant::now() + max_wait;
    let timer = sleep(debounce.min(max_wait));
    tokio::pin!(timer);
    loop {
        tokio::select! {
            next = queue_rx.recv() => {
                match next {
                    Some(item) => {
                        // Keep only the latest operation for each inode so a
                        // burst of writes does not invoke exiftool repeatedly.
                        pending.insert(item.ino(), item);
                        timer.as_mut().reset((Instant::now() + debounce).min(deadline));
                    }
                    None => break,
                }
            }
            _ = &mut timer => break,
        }
    }
    pending
}

async fn process_media_event(
    metadata: &dyn MetadataStore,
    storage: &Storage,
    media_metadata_store: &MediaMetadataStore,
    item: MediaWorkItem,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let ino = item.ino();
    if matches!(item, MediaWorkItem::Delete(_)) {
        media_metadata_store.delete_transcription_by_ino(ino)?;
        return media_metadata_store.delete_by_ino(ino);
    }

    let Some(inode) = metadata.get_inode(ino)? else {
        media_metadata_store.delete_transcription_by_ino(ino)?;
        return media_metadata_store.delete_by_ino(ino);
    };
    if inode.kind != FileKind::File || media_kind_for_name(&inode.name).is_none() {
        media_metadata_store.delete_transcription_by_ino(ino)?;
        return media_metadata_store.delete_by_ino(ino);
    }

    // Content changed => the stored transcription describes bytes that are
    // gone. Nothing else notices: blob:inode is 1:1 and overwriting a file in
    // place keeps its uuid, so without this the text would survive its own
    // source and be reused on the next re-index (remaining.md 5).
    let file_uuid = inode.file_uuid.clone();
    if let Some(file_uuid) = file_uuid {
        let current = ContentFingerprint::of(&inode);
        let dropped = [
            (
                "transcription",
                media_metadata_store.delete_stale_transcription(&file_uuid, current),
            ),
            (
                "frame captions",
                media_metadata_store.delete_stale_frame_captions(&file_uuid, current),
            ),
            (
                // Load-bearing for search, not just for re-indexing: the
                // photo lexical document reads this row without checking the
                // fingerprint, so an overwritten photo would keep answering
                // searches for the picture it used to be.
                "image caption",
                media_metadata_store.delete_stale_image_caption(&file_uuid, current),
            ),
        ];
        for (what, outcome) in dropped {
            match outcome {
                Ok(true) => tracing::info!(
                    ino,
                    file_uuid = %file_uuid,
                    "dropped the {what} of overwritten media"
                ),
                Ok(false) => {}
                Err(error) => tracing::warn!(
                    ino,
                    %error,
                    "failed to check the stored {what} against the current content"
                ),
            }
        }
    }

    // This worker has no AI or Photo Explorer settings gate. It maintains only
    // file-intrinsic RDB metadata; RAG and PhotoIndex independently decide
    // whether their own work should run.
    ensure_media_metadata(media_metadata_store, metadata, storage, &inode).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PA-143: events that keep arriving inside the debounce no longer hold
    /// the batch back past its cap.
    #[tokio::test]
    async fn a_steady_stream_of_events_cannot_postpone_a_batch_past_the_cap() {
        let (tx, mut rx) = mpsc::channel(1024);
        tokio::spawn(async move {
            for ino in 2..200u64 {
                if tx.send(MediaWorkItem::Upsert(ino)).await.is_err() {
                    return;
                }
                sleep(Duration::from_millis(20)).await;
            }
        });
        let started = Instant::now();
        let batch = collect_batch(
            MediaWorkItem::Upsert(1),
            &mut rx,
            Duration::from_millis(100),
            Duration::from_millis(400),
        )
        .await;
        let waited = started.elapsed();
        assert!(waited >= Duration::from_millis(400), "{waited:?}");
        assert!(waited < Duration::from_millis(1500), "{waited:?}");
        assert!(batch.contains_key(&1) && batch.len() > 5, "{}", batch.len());
    }

    /// A quiet stretch still ends the batch at the debounce, as before.
    #[tokio::test]
    async fn a_quiet_stretch_ends_the_batch_at_the_debounce() {
        let (_tx, mut rx) = mpsc::channel::<MediaWorkItem>(4);
        let started = Instant::now();
        let batch = collect_batch(
            MediaWorkItem::Delete(7),
            &mut rx,
            Duration::from_millis(50),
            Duration::from_secs(10),
        )
        .await;
        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(batch.len(), 1);
    }
}
