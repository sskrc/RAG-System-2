//! Keeps mirrored storage pools in step with each other.
//!
//! A storage group is a set of pools that hold the same bytes. The API write
//! paths (`import_file`, `replace_file_contents`, `truncate`) write every pool
//! in the group themselves, but a write that arrives through FUSE or SMB opens
//! **one** path (`ObjectStorageBackend::open`) — mirroring a byte stream across
//! N file handles would multiply the cost of every write on the single-threaded
//! FUSE dispatch thread. So those writes land in one pool and this worker
//! copies them to the rest afterwards, driven by the same `FsEvent` bus as
//! every other file side effect (remaining.md 1).
//!
//! Two paths, deliberately:
//!
//! * event-driven — `FileCreated` / `FileModified` name the inode that just
//!   changed, so its group is re-synced within moments of the handle closing;
//! * a periodic sweep — the event bus is lossy (a bulk import can outrun it)
//!   and a pool can come back after being offline, so every blob is walked in
//!   the background as a backstop.

use crate::common::event::FsEvent;
use crate::common::metadata::MetadataStore;
use crate::storage::Storage;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime};
use tokio::sync::broadcast;

/// Blobs examined per sweep iteration.
const SWEEP_PAGE: usize = 64;
/// Pause between sweep iterations while blobs remain.
const SWEEP_STEP_INTERVAL: Duration = Duration::from_millis(200);
/// Pause after a full pass over every blob.
const SWEEP_IDLE_INTERVAL: Duration = Duration::from_secs(300);
/// The resume cursor is persisted every this many pages (a writer
/// transaction each), not every page; a restart re-checks at most this many
/// pages of blobs that were already in sync.
const SWEEP_CURSOR_SAVE_EVERY_PAGES: usize = 16;
/// How much older than the freshest copy a mirror may be before the sweep
/// treats it as stale. The API write paths write each pool in the group in
/// turn, so their mtimes differ by milliseconds; without a tolerance the sweep
/// would copy after every such write for nothing.
const MIRROR_MTIME_TOLERANCE: Duration = Duration::from_secs(2);

/// Start both the event-driven mirror sync and the periodic sweep.
pub fn start_rebuild_worker(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    storage: Storage,
    mut event_rx: broadcast::Receiver<FsEvent>,
) {
    let event_metadata = metadata.clone();
    let event_storage = storage.clone();
    tokio::spawn(async move {
        tracing::info!("mirror sync worker started (event-driven)");
        // Forward inodes to a separate task so the broadcast receiver never
        // waits on the blocking copy (efficiency-fixes-2026-09-19.md 段 4).
        let (work_tx, mut work_rx) = tokio::sync::mpsc::channel::<u64>(8_192);
        {
            let metadata = event_metadata.clone();
            let storage = event_storage.clone();
            tokio::spawn(async move {
                while let Some(ino) = work_rx.recv().await {
                    let Some(uuid) = uuid_for_ino(metadata.as_ref(), ino) else {
                        continue;
                    };
                    let storage_for_task = storage.clone();
                    let copied = tokio::task::spawn_blocking(move || {
                        sync_mirrors(&storage_for_task, &uuid, true)
                    })
                    .await
                    .unwrap_or(Ok(0));
                    if let Err(error) = copied {
                        crate::util::log_structured_error(
                            metadata.as_ref(),
                            0,
                            None,
                            None,
                            &format!("Mirror sync failed for ino {}: {}", ino, error),
                        );
                    }
                }
            });
        }
        loop {
            let ino = match event_rx.recv().await {
                Ok(FsEvent::FileCreated { ino, .. }) | Ok(FsEvent::FileModified { ino, .. }) => ino,
                Ok(_) => continue,
                Err(broadcast::error::RecvError::Lagged(missed)) => {
                    tracing::warn!(
                        missed,
                        "mirror sync worker lagged behind the event bus; events dropped \
                         (the periodic sweep still catches those mirrors)"
                    );
                    continue;
                }
                Err(broadcast::error::RecvError::Closed) => break,
            };
            // With a single pool per group there is nothing to copy; skip the
            // inode lookup as well.
            if !event_storage.has_mirror_groups() {
                continue;
            }
            if let Err(error) = work_tx.try_send(ino) {
                tracing::warn!(ino, %error, "mirror sync work queue is full; dropping event");
            }
        }
    });

    tokio::spawn(async move {
        tracing::info!("mirror sweep worker started (periodic backstop)");
        let mut pages_since_cursor_save = 0usize;
        loop {
            // Nothing to mirror with a single pool per group; check again
            // each idle interval in case pools are added at runtime.
            if !storage.has_mirror_groups() {
                tokio::time::sleep(SWEEP_IDLE_INTERVAL).await;
                continue;
            }
            let metadata = metadata.clone();
            let storage = storage.clone();
            pages_since_cursor_save += 1;
            let save_cursor = pages_since_cursor_save >= SWEEP_CURSOR_SAVE_EVERY_PAGES;
            if save_cursor {
                pages_since_cursor_save = 0;
            }
            let outcome = tokio::task::spawn_blocking(move || {
                sweep_iteration(&metadata, &storage, save_cursor)
            })
            .await;
            match outcome {
                Ok(Ok(true)) => tokio::time::sleep(SWEEP_STEP_INTERVAL).await,
                Ok(Ok(false)) => tokio::time::sleep(SWEEP_IDLE_INTERVAL).await,
                Ok(Err(error)) => {
                    tracing::error!(%error, "mirror sweep error");
                    tokio::time::sleep(SWEEP_IDLE_INTERVAL).await;
                }
                Err(error) => {
                    tracing::error!(%error, "mirror sweep task failed");
                    tokio::time::sleep(SWEEP_IDLE_INTERVAL).await;
                }
            }
        }
    });
}

fn uuid_for_ino(metadata: &(dyn MetadataStore + Send + Sync), ino: u64) -> Option<String> {
    let inode = metadata.get_inode(ino).ok().flatten()?;
    if inode.kind != crate::common::inode::FileKind::File {
        return None;
    }
    inode.file_uuid.clone()
}

#[derive(Debug, Clone, Copy)]
struct MirrorState {
    len: u64,
    mtime: SystemTime,
}

fn mirror_state(path: &Path) -> Option<MirrorState> {
    let metadata = fs::metadata(path).ok()?;
    Some(MirrorState {
        len: metadata.len(),
        mtime: metadata.modified().ok()?,
    })
}

/// Bring every pool in `uuid`'s group to the freshest copy of it.
///
/// `force` (the event path) copies whenever a mirror differs in size or is
/// measurably older, because we have just been told this file changed. The
/// sweep passes `false`, which additionally tolerates a small mtime spread so
/// it does not fight the API write paths that legitimately wrote every pool.
///
/// Returns how many mirrors were written.
fn sync_mirrors(
    storage: &Storage,
    uuid: &str,
    force: bool,
) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
    // Every path in every group that already holds a copy — i.e. the set that
    // is supposed to be identical.
    let paths = storage.get_mirrors_for_uuid(uuid);
    if paths.len() < 2 {
        return Ok(0);
    }

    let mut source: Option<(PathBuf, MirrorState)> = None;
    for path in &paths {
        let Some(state) = mirror_state(path) else {
            continue;
        };
        let newer = match &source {
            None => true,
            Some((_, best)) => state.mtime > best.mtime,
        };
        if newer {
            source = Some((path.clone(), state));
        }
    }
    let Some((source_path, source_state)) = source else {
        // Nothing on disk for this uuid at all: not our problem to invent.
        return Ok(0);
    };

    let mut copied = 0usize;
    for path in &paths {
        if path == &source_path {
            continue;
        }
        let stale = match mirror_state(path) {
            None => true,
            Some(state) => {
                state.len != source_state.len
                    || if force {
                        state.mtime < source_state.mtime
                    } else {
                        source_state
                            .mtime
                            .duration_since(state.mtime)
                            .map(|gap| gap > MIRROR_MTIME_TOLERANCE)
                            .unwrap_or(false)
                    }
            }
        };
        if !stale {
            continue;
        }
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        // Copy to a sibling temp file and rename, so a reader on this pool
        // never observes a half-written mirror.
        let temp = path.with_extension("mirror-tmp");
        // Synced before the rename, like every other blob write (PA-30).
        crate::storage::durable::durable_copy(&source_path, &temp)?;
        // Carry the source's mtime over. `fs::copy` stamps the destination
        // with "now", which would make the fresh mirror *newer* than what it
        // was copied from — so the next pass would pick the mirror as the
        // source and copy back over the original, forever. The sweep's
        // MIRROR_MTIME_TOLERANCE hid that in production; a second forced sync
        // (two events for one blob) still did the pointless round trip.
        if let Ok(handle) = fs::File::options().write(true).open(&temp) {
            let _ = handle.set_times(fs::FileTimes::new().set_modified(source_state.mtime));
        }
        fs::rename(&temp, path)?;
        crate::storage::durable::sync_parent_dir(path)?;
        copied += 1;
    }
    Ok(copied)
}

/// One page of the background sweep. Returns whether more blobs remain.
fn sweep_iteration(
    metadata: &Arc<dyn MetadataStore + Send + Sync>,
    storage: &Storage,
    save_cursor: bool,
) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
    // Walk every blob in id order, a page at a time; the cursor survives
    // restarts in system_kv (persisted every SWEEP_CURSOR_SAVE_EVERY_PAGES
    // pages) and wraps around when the end is reached.
    let last_blob = SWEEP_CURSOR
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
        .or(metadata
            .get_system_param("rebuild_last_blob")?
            .filter(|value| !value.is_empty()));

    let blobs = metadata.list_blob_ids(last_blob.clone(), SWEEP_PAGE)?;
    if blobs.is_empty() {
        *SWEEP_CURSOR
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
        if last_blob.is_some() {
            metadata.set_system_param("rebuild_last_blob".to_string(), String::new())?;
        }
        return Ok(false);
    }

    for uuid in &blobs {
        match sync_mirrors(storage, uuid, false) {
            Ok(0) => {}
            Ok(copied) => tracing::info!(copied, uuid, "mirror sweep repaired mirrors"),
            Err(error) => crate::util::log_structured_error(
                metadata.as_ref(),
                0,
                Some(uuid),
                None,
                &format!("Mirror sweep failed for {}: {}", uuid, error),
            ),
        }
    }

    if let Some(last) = blobs.last() {
        *SWEEP_CURSOR
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(last.clone());
        if save_cursor {
            metadata.set_system_param("rebuild_last_blob".to_string(), last.clone())?;
        }
    }
    Ok(true)
}

/// In-memory resume point of the sweep; the persisted copy lags by up to
/// `SWEEP_CURSOR_SAVE_EVERY_PAGES` pages.
static SWEEP_CURSOR: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::config::StoragePool;

    fn pool_dir(root: &Path, name: &str) -> StoragePool {
        let path = root.join(name);
        std::fs::create_dir_all(&path).unwrap();
        StoragePool {
            path: path.to_string_lossy().into_owned(),
            group: "g1".to_string(),
        }
    }

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rag-mirror-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_write_that_reached_one_pool_is_copied_to_the_others() {
        let root = temp_root();
        let storage = Storage::new_with_pools(vec![
            pool_dir(&root, "a"),
            pool_dir(&root, "b"),
            pool_dir(&root, "c"),
        ]);
        let uuid = "file-uuid";

        // What `ObjectStorageBackend::open` leaves behind: one pool written.
        let written = storage.allocate_write_paths(uuid);
        assert_eq!(written.len(), 3, "the group should offer three paths");
        std::fs::write(&written[0], b"fresh contents").unwrap();

        assert_eq!(sync_mirrors(&storage, uuid, true).unwrap(), 2);
        for path in &written {
            assert_eq!(std::fs::read(path).unwrap(), b"fresh contents");
        }
        // The mirrors carry the source's mtime, so no copy looks newer than
        // what it came from. Without that, a second forced pass picked a
        // mirror as the source and copied back over the original — the test
        // only caught it under load, when the copy landed a tick later.
        let mtimes: Vec<_> = written
            .iter()
            .map(|path| std::fs::metadata(path).unwrap().modified().unwrap())
            .collect();
        assert!(
            mtimes.windows(2).all(|pair| pair[0] == pair[1]),
            "mirrors must share one mtime: {mtimes:?}"
        );
        // Idempotent: nothing left to copy, however many times it runs.
        assert_eq!(sync_mirrors(&storage, uuid, true).unwrap(), 0);
        assert_eq!(sync_mirrors(&storage, uuid, true).unwrap(), 0);
        assert_eq!(sync_mirrors(&storage, uuid, false).unwrap(), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_stale_mirror_of_the_same_length_is_refreshed_from_the_newest_copy() {
        let root = temp_root();
        let storage =
            Storage::new_with_pools(vec![pool_dir(&root, "a"), pool_dir(&root, "b")]);
        let uuid = "file-uuid";
        let paths = storage.allocate_write_paths(uuid);
        // Same size, different content: only the mtime distinguishes them.
        std::fs::write(&paths[0], b"BBBB").unwrap();
        std::fs::write(&paths[1], b"AAAA").unwrap();
        let old = SystemTime::now() - Duration::from_secs(60);
        set_mtime(&paths[1], old);

        assert_eq!(sync_mirrors(&storage, uuid, true).unwrap(), 1);
        assert_eq!(std::fs::read(&paths[1]).unwrap(), b"BBBB");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_sweep_tolerates_the_mtime_spread_of_an_api_write() {
        let root = temp_root();
        let storage =
            Storage::new_with_pools(vec![pool_dir(&root, "a"), pool_dir(&root, "b")]);
        let uuid = "file-uuid";
        let paths = storage.allocate_write_paths(uuid);
        // `replace_file_contents` writes both pools back to back.
        std::fs::write(&paths[0], b"same").unwrap();
        std::fs::write(&paths[1], b"same").unwrap();
        set_mtime(&paths[1], SystemTime::now() - Duration::from_millis(300));
        assert_eq!(sync_mirrors(&storage, uuid, false).unwrap(), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_uuid_with_no_copy_anywhere_is_left_alone() {
        let root = temp_root();
        let storage =
            Storage::new_with_pools(vec![pool_dir(&root, "a"), pool_dir(&root, "b")]);
        assert_eq!(sync_mirrors(&storage, "missing", true).unwrap(), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    fn set_mtime(path: &Path, when: SystemTime) {
        let file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
        file.set_modified(when).unwrap();
    }
}
