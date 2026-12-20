use crate::common::event::FsEvent;
use crate::common::inode::FileKind;
use crate::common::media_types::media_kind_for_name;
use crate::storage::tree::TreeStore;
use crate::services::media_metadata::ensure_media_metadata;
use crate::stores::media_metadata::{ContentFingerprint, MediaMetadataStore};
use crate::fsops::FileOps;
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
    let ops = app.ops_log();
    tracing::info!("media metadata event worker started, listening for FsEvents");
    let (queue_tx, mut queue_rx) = crate::workers::fs_subscriber::queue();
    crate::workers::fs_subscriber::relay(
        &app.event_tx,
        app.catch_ups.clone(),
        |catch_ups| &catch_ups.media_metadata,
        queue_tx.clone(),
        |event| match event {
            FsEvent::FileCreated { ino, .. } | FsEvent::FileModified { ino, .. } | FsEvent::Renamed { ino, .. } => {
                Some(MediaWorkItem::Upsert(ino))
            }
            FsEvent::FileDeleted { ino, .. } => Some(MediaWorkItem::Delete(ino)),
            _ => None,
        },
    );
    // What the dropped events named is found by the tree walk, through the
    // same queue, so the debounce folds a file found by both into one run.
    // Nothing else would find it: a missing row is filled when someone reads
    // it, but a media search reads only the rows there are, and a stale
    // caption keeps answering the photo search (PA-329).
    app.catch_ups.tree.register(Arc::new(MediaRecovery {
        metadata: metadata.clone(),
        store: media_metadata_store.clone(),
        queue: queue_tx,
    }));
    // One walk at the start too: what was written while the worker was
    // down, or before it described such files, is found then.
    app.catch_ups.media_metadata.request();

    while let Some(first) = queue_rx.recv().await {
        let pending =
            collect_batch(first, &mut queue_rx, MEDIA_EVENT_DEBOUNCE, MEDIA_EVENT_MAX_WAIT).await;
        for item in pending.into_values() {
            if let Err(error) = process_media_event(
                metadata.as_ref(),
                &files,
                media_metadata_store.as_ref(),
                item,
            )
            .await
            {
                ops.file_failure("metadata", item.ino(), &error.to_string());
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

/// The worker's part of the tree walk.
struct MediaRecovery {
    metadata: Arc<TreeStore>,
    store: Arc<MediaMetadataStore>,
    queue: mpsc::Sender<MediaWorkItem>,
}

impl crate::common::catch_up::TreeRecovery for MediaRecovery {
    fn name(&self) -> &'static str {
        "media metadata event worker"
    }

    fn catch_up<'a>(&self, catch_ups: &'a crate::common::catch_up::CatchUps) -> &'a crate::common::catch_up::CatchUp {
        &catch_ups.media_metadata
    }

    fn begin(&self) -> Option<Box<dyn crate::common::catch_up::TreeWalk>> {
        Some(Box::new(MediaWalk {
            metadata: self.metadata.clone(),
            store: self.store.clone(),
            queue: self.queue.clone(),
            found: Vec::new(),
        }))
    }
}

/// The files whose derived rows no longer describe them, found in a walk.
/// Each is redone as an upsert, which drops what describes other bytes and
/// the metadata row of a file renamed out of the photo and video kinds. A
/// file deleted meanwhile needs nothing: its blob went, and the rows with it.
struct MediaWalk {
    metadata: Arc<TreeStore>,
    store: Arc<MediaMetadataStore>,
    queue: mpsc::Sender<MediaWorkItem>,
    found: Vec<u64>,
}

#[async_trait::async_trait]
impl crate::common::catch_up::TreeWalk for MediaWalk {
    fn file(&mut self, inode: &crate::common::inode::Inode) {
        if needs_redo(self.metadata.as_ref(), self.store.as_ref(), inode) {
            self.found.push(inode.id);
        }
    }

    async fn finish(self: Box<Self>, _complete: bool) {
        tracing::info!(items = self.found.len(), "media metadata: the tree walk queued the files the dropped events named");
        for ino in self.found {
            if self.queue.send(MediaWorkItem::Upsert(ino)).await.is_err() {
                return;
            }
        }
    }
}

/// Whether a file's derived rows no longer describe it.
fn needs_redo(metadata: &TreeStore, store: &MediaMetadataStore, inode: &crate::common::inode::Inode) -> bool {
    if inode.kind != FileKind::File {
        return false;
    }
    // A name whose bytes say (a `.webm`) is looked at with them, and its own
    // row says so either way (`process_media_item`).
    let by_head = crate::common::media_types::media_kind_by_head(&inode.name);
    let described = (media_kind_for_name(&inode.name).is_some() && !by_head)
        || !crate::common::metadata_extractor::extraction_does_work(&inode.name)
        || describes(metadata, inode);
    match store.describes(inode) {
        Ok(true) => !described,
        Ok(false) => true,
        Err(error) => {
            tracing::warn!(ino = inode.id, %error, "media metadata: the walk could not read the rows");
            false
        }
    }
}

/// What a walk would queue now (the tests').
#[cfg(test)]
fn catch_up_items(metadata: &TreeStore, store: &MediaMetadataStore) -> Vec<MediaWorkItem> {
    crate::workers::fs_subscriber::files_for_tests(metadata)
        .iter()
        .filter(|inode| needs_redo(metadata, store, inode))
        .map(|inode| MediaWorkItem::Upsert(inode.id))
        .collect()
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
    // All three are words of the photo's search document: deleting them
    // marks it out of date (`photo_search_dirty`).
    for (what, outcome) in dropped {
        match outcome {
            Ok(true) => {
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
    // The metadata row (EXIF and the like) is for the photo and video kinds
    // only; a file renamed out of them loses it. Any other file's
    // description (an audio file's tags, a ZIP's listing) is its own row.
    // A name two types share is its bytes' (a `.webm` of sound alone is no
    // video; webm-audio-only-remaining-2026-12-15.md R3).
    let by_head = crate::common::media_types::media_kind_by_head(&inode.name);
    let photo_kind = match files.read(&inode) {
        Ok(readable) if by_head => {
            let (name, path) = (inode.name.clone(), readable.path().to_path_buf());
            tokio::task::spawn_blocking(move || crate::common::media_types::media_kind_at(&name, &path)).await.ok().flatten()
        }
        _ => media_kind_for_name(&inode.name),
    };
    if photo_kind.is_none() {
        media_metadata_store.delete_by_ino(ino)?;
        return describe_file(metadata, files, &inode).await;
    }

    // This worker has no AI or Photo Explorer settings gate. It maintains only
    // file-intrinsic RDB metadata; RAG and PhotoIndex independently decide
    // whether their own work should run.
    ensure_media_metadata(media_metadata_store, metadata, files, &inode).await?;
    // Its own row marks that its bytes were looked at, as a video (`needs_redo`).
    if by_head {
        describe_file(metadata, files, &inode).await?;
    }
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
        let process = || {
            process_media_event(
                state.metadata.as_ref(),
                &state.files,
                state.media_metadata_store.as_ref(),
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

    /// webm-audio-only-remaining-2026-12-15.md R3: a `.webm` of sound alone
    /// has no row of the photo kinds (as an `.mp3` has none) and its own row
    /// describes it; one with a picture has the video's row. Neither is found
    /// out of date afterwards.
    #[tokio::test]
    async fn a_webm_is_a_video_or_sound_by_its_bytes() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let mut imported = Vec::new();
        for (name, bytes) in [
            ("song.webm", &include_bytes!("../../core/tests/fixtures/webm/opus-only.webm")[..]),
            ("clip.webm", &include_bytes!("../../core/tests/fixtures/webm/vp9-opus.webm")[..]),
        ] {
            let source = pool.join(format!("upload-{name}"));
            std::fs::write(&source, bytes).unwrap();
            let inode = state.files.sources().native().import_file(1, name, &source, 1000, 1000, 0o644, Default::default()).unwrap();
            process_media_event(state.metadata.as_ref(), &state.files, state.media_metadata_store.as_ref(), MediaWorkItem::Upsert(inode.id))
                .await
                .unwrap();
            imported.push(inode);
        }
        let (song, clip) = (&imported[0], &imported[1]);
        assert!(state.media_metadata_store.get_by_uuid(&song.file_uuid).unwrap().is_none(), "sound alone is no video");
        assert!(state.metadata.get_rich_metadata(song.id).unwrap().is_some_and(|row| row.describes(song)));
        assert_eq!(state.media_metadata_store.get_by_uuid(&clip.file_uuid).unwrap().map(|row| row.media_type), Some("video".to_string()));
        for inode in [song, clip] {
            assert!(!needs_redo(state.metadata.as_ref(), state.media_metadata_store.as_ref(), inode), "{} is up to date", inode.name);
        }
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

        for ino in [20, 21, 22] {
            process_media_event(
                state.metadata.as_ref(),
                &state.files,
                store,
                MediaWorkItem::Upsert(ino),
            )
            .await
            .unwrap();
        }
        assert!(store.get_transcription_by_uuid("uuid-20").unwrap().is_some());
        assert!(store.get_transcription_by_uuid("uuid-21").unwrap().is_some());
        assert_eq!(store.get_transcription_by_uuid("uuid-22").unwrap(), None);

        // A deleted name of an inode that is still there is a change like any
        // other, not a reason to drop what its content produced.
        process_media_event(
            state.metadata.as_ref(),
            &state.files,
            store,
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
