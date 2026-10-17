use crate::common::event::FsEvent;
use crate::common::inode::FileKind;
use crate::common::media_types::media_kind_for_name;
use crate::storage::tree::TreeStore;
use crate::services::media_metadata::ensure_media_metadata;
use crate::stores::media_metadata::{ContentFingerprint, MediaMetadataStore};
use crate::fsops::FileOps;
use crate::services::photo_search_jobs::PhotoSearchIndexJob;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::mpsc;
use tokio::time::{sleep, Duration, Instant};

const MEDIA_EVENT_DEBOUNCE: Duration = Duration::from_secs(2);
/// A batch is processed this long after its first event at the latest. The
/// debounce is one timer for the whole filesystem, so without a cap any
/// steady stream of writes anywhere (a bulk copy, an SMB sync, a growing
/// log) postponed every file's metadata — and the dropping of an
/// overwritten file's stale derivatives — indefinitely (PA-143).
const MEDIA_EVENT_MAX_WAIT: Duration = Duration::from_secs(10);
const MEDIA_EVENT_QUEUE_CAPACITY: usize = 4096;

/// Quiet time on the bus before the catch-up pass ([`catch_up_items`]) runs
/// after dropped events (PA-329), so an import that keeps lagging the bus is
/// scanned once, after it. Nothing else would find what they named: a
/// missing row is filled when someone reads it, but a media search reads
/// only the rows there are, and a stale caption keeps answering the photo
/// search.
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
    app: Arc<crate::services::context::AppContext>,
) {
    let metadata = app.metadata.clone();
    let files = app.files.clone();
    let media_metadata_store = app.media_metadata_store.clone();
    let mut event_rx = app.event_tx.subscribe();
    let photo_search_index_tx = app.photo_search_index_tx.clone();
    tracing::info!("media metadata event worker started, listening for FsEvents");
    let (queue_tx, mut queue_rx) = mpsc::channel(MEDIA_EVENT_QUEUE_CAPACITY);

    {
        let queue_tx = queue_tx.clone();
        let metadata = metadata.clone();
        let store = media_metadata_store.clone();
        let app = app.clone();
        tokio::spawn(async move {
            loop {
                app.catch_ups.media_metadata.requested(MEDIA_CATCH_UP_SETTLE).await;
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

    // One pass at the start too: what was written while the worker was
    // down, or before it described such files, is found then.
    app.catch_ups.media_metadata.request();

    tokio::spawn(async move {
        // A lag asks for a catch-up pass; only a closed bus ends the
        // dispatcher.
        while let Some(event) = app.catch_ups.media_metadata.recv(&mut event_rx).await {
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
                &files,
                media_metadata_store.as_ref(),
                &photo_search_index_tx,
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

/// Extract the description of a file that is not a photo or a video (ffprobe
/// or exiftool output, a ZIP's listing) unless its row describes the bytes
/// it has now: the one place it is made (architecture-review-rich-metadata-2026-10-17.md).
/// The version is read before the extraction, so bytes written meanwhile
/// leave the row out of date and their own event extracts again.
async fn describe_file(
    metadata: &TreeStore,
    files: &FileOps,
    inode: &crate::common::inode::Inode,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if !crate::common::metadata_extractor::extraction_does_work(&inode.name) || describes(metadata, inode) {
        return Ok(());
    }
    // As its backend opened it (SR-91).
    let Ok(readable) = files.read(inode) else {
        return Ok(());
    };
    let extracted = crate::common::metadata_extractor::extract_inode_rich_metadata(readable.path(), &inode.name).await;
    metadata.set_rich_metadata(inode.id, inode.content_version, extracted.as_deref())
}

/// Whether the stored description is of the bytes `inode` has now.
fn describes(metadata: &TreeStore, inode: &crate::common::inode::Inode) -> bool {
    metadata.get_rich_metadata(inode.id).ok().flatten().is_some_and(|row| row.describes(inode))
}

/// The files whose derived rows no longer describe them — what the dropped
/// events named, found by looking at every file instead. Each is redone as
/// an upsert, which drops what describes other bytes and the metadata row of
/// a file renamed out of the photo and video kinds. A file deleted meanwhile
/// needs nothing: its blob went, and the rows with it.
fn catch_up_items(
    metadata: &TreeStore,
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
            let described = media_kind_for_name(&inode.name).is_some()
                || !crate::common::metadata_extractor::extraction_does_work(&inode.name)
                || describes(metadata, &inode);
            match store.describes(&inode) {
                Ok(true) if described => {}
                Ok(_) => items.push(MediaWorkItem::Upsert(ino)),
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
    metadata: &TreeStore,
    files: &FileOps,
    media_metadata_store: &MediaMetadataStore,
    photo_search_index_tx: &mpsc::Sender<PhotoSearchIndexJob>,
    item: MediaWorkItem,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let ino = item.ino();
    // A deleted name whose inode is gone needs nothing: every row here hangs
    // off the blob and goes with it. One whose inode is still there (another
    // hard link) is checked like any other change.
    let Some(inode) = metadata.get_inode(ino)? else {
        return Ok(());
    };
    if inode.kind != FileKind::File {
        return media_metadata_store.delete_by_ino(ino);
    }

    // What was derived from the content — the transcription, the frame
    // captions, the image caption — lives exactly as long as those bytes,
    // whatever the file is called. RAG keeps the transcription of an audio
    // file or of a video the photo table does not list (.flv, .mpg), and the
    // chat's media tools reuse it; the name only decides whether the file
    // also gets a metadata row below. Overwriting in place keeps the uuid, so
    // the fingerprint is what tells that the bytes changed.
    let file_uuid = inode.file_uuid.as_str();
    let current = ContentFingerprint::of(&inode);
    let dropped = [
        (
            "transcription",
            media_metadata_store.delete_stale_transcription(file_uuid, current),
        ),
        (
            "frame captions",
            media_metadata_store.delete_stale_frame_captions(file_uuid, current),
        ),
        (
            "image caption",
            media_metadata_store.delete_stale_image_caption(file_uuid, current),
        ),
    ];
    let mut any_dropped = false;
    for (what, outcome) in dropped {
        match outcome {
            Ok(true) => {
                any_dropped = true;
                tracing::info!(
                    ino,
                    file_uuid = %file_uuid,
                    "dropped the {what} of overwritten content"
                )
            }
            Ok(false) => {}
            Err(error) => tracing::warn!(
                ino,
                %error,
                "failed to check the stored {what} against the current content"
            ),
        }
    }
    // All three are words of the photo's search document, which nothing
    // else rebuilds when they go: an overwritten photo kept answering
    // searches for the picture it used to be. A full queue leaves it to
    // the search index's reconcile, as for every other enqueue.
    if any_dropped {
        let _ = photo_search_index_tx.try_send(PhotoSearchIndexJob::Text { ino: ino as i64 });
    }

    // The metadata row (EXIF and the like) is for the photo and video kinds
    // only; a file renamed out of them loses it. Any other file's
    // description (an audio file's tags, a ZIP's listing) is its own row.
    if media_kind_for_name(&inode.name).is_none() {
        media_metadata_store.delete_by_ino(ino)?;
        return describe_file(metadata, files, &inode).await;
    }

    // This worker has no AI or Photo Explorer settings gate. It maintains only
    // file-intrinsic RDB metadata; RAG and PhotoIndex independently decide
    // whether their own work should run.
    ensure_media_metadata(media_metadata_store, metadata, files, &inode).await?;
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
                    &state.files,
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
            .upsert_image_caption("uuid-12", &caption, ContentFingerprint { version: 1 })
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

    /// AR-32: the worker describes a file that is not a photo or a video (a
    /// fab package's ZIP here), once for each version of its bytes.
    #[tokio::test]
    async fn a_zip_is_described_once_for_each_version_of_its_bytes() {
        use std::io::Write;
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        for name in ["board-F_Cu.gbr", "board-B_Cu.gbr", "board-Edge_Cuts.gbr"] {
            writer.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            writer.write_all(b"x").unwrap();
        }
        let source = pool.join("upload");
        std::fs::write(&source, writer.finish().unwrap().into_inner()).unwrap();
        let inode = state
            .files
            .sources()
            .native()
            .import_file(1, "board.zip", &source, 1000, 1000, 0o644, Default::default())
            .unwrap();
        let (search_tx, _search_rx) = mpsc::channel(8);
        let process = || {
            process_media_event(
                state.metadata.as_ref(),
                &state.files,
                state.media_metadata_store.as_ref(),
                &search_tx,
                MediaWorkItem::Upsert(inode.id),
            )
        };
        process().await.unwrap();
        let row = state.metadata.get_rich_metadata(inode.id).unwrap().expect("described");
        assert!(row.describes(&inode));
        assert!(row.json.as_deref().is_some_and(|json| json.contains("gerber")), "{row:?}");

        // Already described: the bytes are not even opened again.
        std::fs::remove_file(pool.join(&inode.file_uuid)).unwrap();
        process().await.unwrap();
        assert_eq!(state.metadata.get_rich_metadata(inode.id).unwrap(), Some(row));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// AR-46: a transcription belongs to the bytes, not to the name. An audio
    /// file, or a video the photo table does not list, keeps the one RAG saved
    /// through a rename (which reaches this worker as an upsert) and through
    /// the catch-up pass; only a change of content drops it.
    #[tokio::test]
    async fn a_transcription_outlives_renames_and_goes_only_with_its_content() {
        use crate::api::test_support::{make_inode, test_state};
        let state = test_state();
        let store = state.media_metadata_store.as_ref();
        let text = serde_json::json!({"segments": [{"text": "こんにちは"}]});
        let mut files = Vec::new();
        for (ino, name) in [(20u64, "song.mp3"), (21, "clip.flv"), (22, "talk.mp3")] {
            let mut inode = make_inode(ino, 1, name, FileKind::File, 1000);
            inode.size = 4096;
            let inode = Arc::new(inode);
            state.metadata.save_inode(inode.clone()).unwrap();
            state.metadata.link_child(1, name, ino).unwrap();
            store
                .upsert_transcription(
                    &format!("uuid-{ino}"),
                    ino,
                    &text,
                    ContentFingerprint::of(&inode),
                )
                .unwrap();
            // Described already, as the bytes are now (the probe found
            // nothing in these made-up files).
            state.metadata.set_rich_metadata(ino, inode.content_version, None).unwrap();
            files.push(inode);
        }
        // talk.mp3 is overwritten in place: same uuid, other bytes.
        let written = crate::common::metadata::InodeUpdate::content_written(Some(8192), std::time::SystemTime::now());
        state.metadata.update_inode(22, &written).unwrap();

        // The catch-up pass lists only the file whose content changed.
        let metadata = state.metadata.clone();
        assert_eq!(
            catch_up_items(metadata.as_ref(), store),
            vec![MediaWorkItem::Upsert(22)]
        );

        let (search_tx, mut search_rx) = mpsc::channel(8);
        for ino in [20, 21, 22] {
            process_media_event(
                state.metadata.as_ref(),
                &state.files,
                store,
                &search_tx,
                MediaWorkItem::Upsert(ino),
            )
            .await
            .unwrap();
        }
        assert!(store.get_transcription_by_uuid("uuid-20").unwrap().is_some());
        assert!(store.get_transcription_by_uuid("uuid-21").unwrap().is_some());
        assert_eq!(store.get_transcription_by_uuid("uuid-22").unwrap(), None);
        // AR-74: what was dropped was in the photo's search document, which
        // is rebuilt; the files that kept theirs are not touched.
        assert!(matches!(search_rx.try_recv(), Ok(PhotoSearchIndexJob::Text { ino: 22 })));
        assert!(search_rx.try_recv().is_err(), "only the overwritten file");

        // A deleted name of an inode that is still there is a change like any
        // other, not a reason to drop what its content produced.
        process_media_event(
            state.metadata.as_ref(),
            &state.files,
            store,
            &search_tx,
            MediaWorkItem::Delete(20),
        )
        .await
        .unwrap();
        assert!(store.get_transcription_by_uuid("uuid-20").unwrap().is_some());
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
