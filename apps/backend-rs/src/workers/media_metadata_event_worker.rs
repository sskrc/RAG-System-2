use crate::common::event::FsEvent;
use crate::common::inode::FileKind;
use crate::common::media_types::media_kind_for_name;
use crate::common::metadata::MetadataStore;
use crate::stores::media_metadata::{ensure_media_metadata, ContentFingerprint, MediaMetadataStore};
use crate::storage::Storage;
use crate::workers::catch_up::CatchUp;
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

/// Dropped events of this worker (PA-329). The pass that finds what they
/// named is [`catch_up_items`]. Nothing else would: a missing row is filled
/// when someone reads it, but a media search reads only the rows there are,
/// and a stale caption keeps answering the photo search.
static MEDIA_CATCH_UP: CatchUp = CatchUp::new("media metadata event worker");
/// Quiet time on the bus before that pass runs, so an import that keeps
/// lagging the bus is scanned once, after it.
const MEDIA_CATCH_UP_SETTLE: Duration = Duration::from_secs(30);
/// Inodes listed per page by the catch-up pass.
const CATCH_UP_PAGE: usize = 500;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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

    {
        let queue_tx = queue_tx.clone();
        let metadata = metadata.clone();
        let store = media_metadata_store.clone();
        tokio::spawn(async move {
            loop {
                MEDIA_CATCH_UP.requested(MEDIA_CATCH_UP_SETTLE).await;
                let (metadata, store) = (metadata.clone(), store.clone());
                let items = match tokio::task::spawn_blocking(move || {
                    catch_up_items(metadata.as_ref(), &store)
                })
                .await
                {
                    Ok(items) => items,
                    Err(error) => {
                        tracing::error!(%error, "media metadata catch-up pass failed");
                        continue;
                    }
                };
                tracing::info!(
                    items = items.len(),
                    "media metadata catch-up pass queued the files the dropped events named"
                );
                for item in items {
                    if queue_tx.send(item).await.is_err() {
                        return;
                    }
                }
            }
        });
    }

    tokio::spawn(async move {
        // A lag asks for a catch-up pass (MEDIA_CATCH_UP); only a closed bus
        // ends the dispatcher.
        while let Some(event) = MEDIA_CATCH_UP.recv(&mut event_rx).await {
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

/// The files whose derived rows no longer describe them — what the dropped
/// events named, found by looking at every file instead. Each is redone as
/// an upsert, which also drops the rows of a file that stopped being media.
/// A file deleted meanwhile needs nothing: its blob went, and the rows with
/// it.
fn catch_up_items(
    metadata: &(dyn MetadataStore + Send + Sync),
    store: &MediaMetadataStore,
) -> Vec<MediaWorkItem> {
    let mut items = Vec::new();
    let mut cursor = 0;
    loop {
        let page = match metadata.list_file_inos_after(cursor, CATCH_UP_PAGE) {
            Ok(page) => page,
            Err(error) => {
                tracing::error!(%error, "media metadata catch-up pass could not list inodes");
                return items;
            }
        };
        let Some(&last) = page.last() else {
            return items;
        };
        cursor = last;
        for ino in page {
            let Ok(Some(inode)) = metadata.get_inode(ino) else {
                continue;
            };
            if inode.kind != FileKind::File {
                continue;
            }
            match store.describes(&inode) {
                Ok(true) => {}
                Ok(false) => items.push(MediaWorkItem::Upsert(ino)),
                Err(error) => {
                    tracing::warn!(ino, %error, "media metadata catch-up pass could not read the rows");
                }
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
    /// the batch back past its cap. On a paused clock, where the cap is
    /// exact: a loaded machine took longer than the 1.5 s the real clock
    /// allowed.
    #[tokio::test(start_paused = true)]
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

    /// PA-329: after dropped events, the pass finds every file whose rows do
    /// not describe it — none, stale, a caption of other bytes, rows left on
    /// a file that stopped being media — and leaves the rest alone.
    #[tokio::test]
    async fn the_catch_up_pass_finds_the_files_whose_rows_are_out_of_date() {
        use crate::api::test_support::{make_inode, seed_photo_asset, test_state};
        let state = test_state();
        let store = state.media_metadata_store.as_ref();
        let ensure = |ino: u64| {
            let inode = state.metadata.get_inode(ino).unwrap().unwrap();
            let state = state.clone();
            async move {
                ensure_media_metadata(
                    state.media_metadata_store.as_ref(),
                    state.metadata.as_ref(),
                    &state.storage,
                    &inode,
                )
                .await
                .unwrap();
            }
        };
        // Fresh: nothing to do.
        seed_photo_asset(&state, 10, "fresh.jpg", "image", None);
        ensure(10).await;
        // A row from before the last write (the seed's mtime is its ino).
        seed_photo_asset(&state, 11, "stale.jpg", "image", None);
        // A caption of other bytes.
        seed_photo_asset(&state, 12, "captioned.jpg", "image", None);
        ensure(12).await;
        let caption = crate::stores::media_metadata::ImageCaptionRecord {
            caption_text: "古い写真".to_string(),
            caption_model: String::new(),
            caption_provider: String::new(),
            keywords: Vec::new(),
        };
        store
            .upsert_image_caption("uuid-12", &caption, ContentFingerprint { size: 1, mtime: 1 })
            .unwrap();
        // No row at all.
        let mut new = make_inode(13, 1, "new.mp4", FileKind::File, 1000);
        new.size = 100;
        state.metadata.save_inode(Arc::new(new)).unwrap();
        state.metadata.link_child(1, "new.mp4", 13).unwrap();
        // Rows left on a file renamed out of media.
        seed_photo_asset(&state, 14, "renamed.jpg", "image", None);
        state.metadata.rename_entry(1, "renamed.jpg", 1, "renamed.txt").unwrap();
        // A plain file with nothing derived.
        state
            .metadata
            .save_inode(Arc::new(make_inode(15, 1, "notes.txt", FileKind::File, 1000)))
            .unwrap();
        state.metadata.link_child(1, "notes.txt", 15).unwrap();

        let metadata = state.metadata.clone();
        let items = catch_up_items(metadata.as_ref(), store);
        assert_eq!(
            items,
            vec![
                MediaWorkItem::Upsert(11),
                MediaWorkItem::Upsert(12),
                MediaWorkItem::Upsert(13),
                MediaWorkItem::Upsert(14),
            ]
        );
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
