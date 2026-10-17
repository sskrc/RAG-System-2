//! Keeps mirrored storage pools in step with each other.
//!
//! A storage group is a set of pools that hold the same bytes. A file's
//! content is written in one of two ways, and the group is kept whole
//! differently for each:
//!
//! * whole contents — a new file (`Native::import_file`,
//!   `create_empty_file`) and new contents for a file
//!   (`Native::replace_file_contents`, which every save, overwrite and
//!   `FileOps::rewrite` goes through) — are written to every pool of the
//!   group at once, each staged beside its copy and renamed into place, so a
//!   copy holds either the old content or the new;
//! * the mount's writes — a byte range at a time through a FUSE or SMB handle
//!   (`Native::open`), and a truncate (`Native::truncate`) — change **one**
//!   copy and mark it pending: mirroring every range across N handles would
//!   multiply the cost of every write. This worker copies the pending copy
//!   over the others afterwards, driven by the same `FsEvent` bus as every
//!   other file side effect.
//!
//! The copying runs two ways, deliberately:
//!
//! * event-driven — `FileCreated` / `FileModified` name the inode that just
//!   changed, so its group is re-synced within moments of the handle closing;
//! * a periodic sweep — the event bus is lossy (a bulk import can outrun it)
//!   and a pool can come back after being offline, so every blob is walked in
//!   the background as a backstop.

use crate::common::event::FsEvent;
use crate::storage::tree::TreeStore;
use crate::storage::Storage;
use std::fs;
use std::path::Path;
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
/// How much older than the freshest copy a mirror may be before it is
/// treated as stale when no write is pending. The API write paths write each
/// pool in the group in turn, so their mtimes differ by milliseconds; without
/// a tolerance every such write was copied again for nothing (PA-100).
const MIRROR_MTIME_TOLERANCE: Duration = Duration::from_secs(2);

/// Start both the event-driven mirror sync and the periodic sweep.
/// The mirror copies of what was written, as the events tell it (FUSE and
/// SMB writes reach one pool of a mirror group; this copies them to the
/// rest).
pub async fn start_mirror_sync_worker(app: Arc<crate::services::context::AppContext>) {
    let event_metadata = app.metadata.clone();
    let event_storage = app.storage.clone();
    let mut event_rx = app.event_tx.subscribe();
    {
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
                        sync_mirrors(&storage_for_task, &uuid)
                    })
                    .await
                    .unwrap_or(Ok(0));
                    if let Err(error) = copied {
                        metadata.log_event(
                            "FS",
                            "ERROR",
                            "ERROR",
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
    }
}

/// The periodic backstop of the mirror copies: a sweep of the tree that
/// copies what the events missed.
pub async fn start_mirror_sweep_worker(app: Arc<crate::services::context::AppContext>) {
    let (metadata, system, storage) = (app.metadata.clone(), app.system.clone(), app.storage.clone());
    {
        tracing::info!("mirror sweep worker started (periodic backstop)");
        let mut pages_since_cursor_save = 0usize;
        // Where the sweep has got to; the persisted copy lags by up to
        // `SWEEP_CURSOR_SAVE_EVERY_PAGES` pages, and `None` reads it.
        let mut cursor: Option<String> = None;
        loop {
            // Nothing to mirror with a single pool per group; check again
            // each idle interval in case pools are added at runtime.
            if !storage.has_mirror_groups() {
                tokio::time::sleep(SWEEP_IDLE_INTERVAL).await;
                continue;
            }
            let metadata = metadata.clone();
            let system = system.clone();
            let storage = storage.clone();
            pages_since_cursor_save += 1;
            let save_cursor = pages_since_cursor_save >= SWEEP_CURSOR_SAVE_EVERY_PAGES;
            if save_cursor {
                pages_since_cursor_save = 0;
            }
            let page = cursor.take();
            let outcome = tokio::task::spawn_blocking(move || {
                let mut page = page;
                let outcome = sweep_iteration(&metadata, &system, &storage, &mut page, save_cursor);
                (outcome, page)
            })
            .await
            .map(|(outcome, page)| {
                cursor = page;
                outcome
            });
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
    }
}

fn uuid_for_ino(metadata: &TreeStore, ino: u64) -> Option<String> {
    let inode = metadata.get_inode(ino).ok().flatten()?;
    (inode.kind == crate::common::inode::FileKind::File).then(|| inode.file_uuid.clone())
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

/// Bring every pool in `uuid`'s group to the current copy of it.
///
/// The current copy is the one a FUSE / SMB write went to, which it records
/// (`Storage::mark_pending`); the others are copied from it unless they
/// already carry its size and mtime (each copy takes over the source's
/// mtime). Picking the newest mtime instead let a stale mirror that had just
/// been truncated win over what the user wrote (PA-31). With no such record
/// the mirrors already agree — the API writes every pool itself (PA-100) —
/// and only a missing, differently sized or clearly older one (a pool that
/// was away) is repaired from the newest.
///
/// Returns how many mirrors were written.
fn sync_mirrors(
    storage: &Storage,
    uuid: &str,
) -> Result<usize, Box<dyn std::error::Error + Send + Sync>> {
    // Every path in every group that already holds a copy — i.e. the set that
    // is supposed to be identical. Offline pools are not in it (PA-98).
    let paths = storage.get_mirrors_for_uuid(uuid);
    if paths.len() < 2 {
        return Ok(0);
    }

    let pending = storage.pending_path(uuid);
    let recorded_at = pending.as_deref().and_then(|path| storage.pending_recorded_at(path));
    let source = match &pending {
        Some(path) => mirror_state(path).map(|state| (path.clone(), state)),
        None => paths
            .iter()
            .filter_map(|path| mirror_state(path).map(|state| (path.clone(), state)))
            .max_by_key(|(_, state)| state.mtime),
    };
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
            Some(state) if pending.is_some() => {
                state.len != source_state.len || state.mtime != source_state.mtime
            }
            Some(state) => {
                state.len != source_state.len
                    || source_state
                        .mtime
                        .duration_since(state.mtime)
                        .map(|gap| gap > MIRROR_MTIME_TOLERANCE)
                        .unwrap_or(false)
            }
        };
        if !stale {
            continue;
        }
        // Only into a pool whose disk is there right now: the directory of
        // one that is not mounted is on the disk underneath (PA-98).
        if !storage.is_pool_present(path) {
            continue;
        }
        // Copy to a sibling temp file and rename, so a reader on this pool
        // never observes a half-written mirror.
        let temp = path.with_extension("mirror-tmp");
        // Synced before the rename, like every other blob write (PA-30).
        crate::storage::durable::durable_copy(&source_path, &temp)?;
        // Carry the source's mtime over. `fs::copy` stamps the destination
        // with "now", which would make the fresh mirror *newer* than what it
        // was copied from; it is also how a mirror that already has the
        // current copy is told apart.
        if let Ok(handle) = fs::File::options().write(true).open(&temp) {
            let _ = handle.set_times(fs::FileTimes::new().set_modified(source_state.mtime));
        }
        fs::rename(&temp, path)?;
        crate::storage::durable::sync_parent_dir(path)?;
        copied += 1;
    }
    if pending.is_some() {
        // A write recorded after this pass began stays pending.
        storage.clear_pending(uuid, recorded_at);
    }
    Ok(copied)
}

/// One page of the background sweep, from `cursor` (the last blob of the
/// page before; `None` reads the persisted one), which it moves on. Returns
/// whether more blobs remain.
fn sweep_iteration(
    metadata: &Arc<TreeStore>,
    system: &crate::stores::system_store::SystemStore,
    storage: &Storage,
    cursor: &mut Option<String>,
    save_cursor: bool,
) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
    // Walk every blob in id order, a page at a time; the cursor survives
    // restarts in system_kv (persisted every SWEEP_CURSOR_SAVE_EVERY_PAGES
    // pages) and wraps around when the end is reached.
    let last_blob = cursor
        .clone()
        .or(system
            .get_system_param("rebuild_last_blob")?
            .filter(|value| !value.is_empty()));

    let blobs = metadata.list_blob_ids(last_blob.clone(), SWEEP_PAGE)?;
    if blobs.is_empty() {
        *cursor = None;
        if last_blob.is_some() {
            system.set_system_param("rebuild_last_blob".to_string(), String::new())?;
        }
        return Ok(false);
    }

    for uuid in &blobs {
        match sync_mirrors(storage, uuid) {
            Ok(0) => {}
            Ok(copied) => tracing::info!(copied, uuid, "mirror sweep repaired mirrors"),
            Err(error) => metadata.log_event(
                "FS",
                "ERROR",
                "ERROR",
                0,
                Some(uuid),
                None,
                &format!("Mirror sweep failed for {}: {}", uuid, error),
            ),
        }
    }

    if let Some(last) = blobs.last() {
        *cursor = Some(last.clone());
        if save_cursor {
            system.set_system_param("rebuild_last_blob".to_string(), last.clone())?;
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::config::StoragePool;
    use std::path::PathBuf;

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

        assert_eq!(sync_mirrors(&storage, uuid).unwrap(), 2);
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
        assert_eq!(sync_mirrors(&storage, uuid).unwrap(), 0);
        assert_eq!(sync_mirrors(&storage, uuid).unwrap(), 0);
        assert_eq!(sync_mirrors(&storage, uuid).unwrap(), 0);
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

        assert_eq!(sync_mirrors(&storage, uuid).unwrap(), 1);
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
        assert_eq!(sync_mirrors(&storage, uuid).unwrap(), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_uuid_with_no_copy_anywhere_is_left_alone() {
        let root = temp_root();
        let storage =
            Storage::new_with_pools(vec![pool_dir(&root, "a"), pool_dir(&root, "b")]);
        assert_eq!(sync_mirrors(&storage, "missing").unwrap(), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The native store over `storage`, with its own metadata DB.
    fn backend_over(storage: &Storage) -> (crate::storage::native::Native, Arc<crate::stores::system_store::SystemStore>) {
        let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
        let metadata = Arc::new(crate::storage::tree::TreeStore::new(db.clone()).unwrap());
        let system = Arc::new(crate::stores::system_store::SystemStore::new(db).unwrap());
        let backend = crate::storage::native::Native::new(metadata, storage.clone());
        (backend, system)
    }

    fn import(
        backend: &crate::storage::native::Native,
        root: &Path,
        content: &[u8],
    ) -> Arc<crate::common::inode::Inode> {
        let source = root.join("upload");
        std::fs::write(&source, content).unwrap();
        backend.import_file(
            crate::common::metadata::ROOT_INODE,
            "file",
            &source,
            1000,
            1000,
            0o644,
            Default::default(),
            None,
        )
        .unwrap()
    }

    /// PA-31: rewriting a mirrored file in place through FUSE — write, then
    /// truncate, then close — keeps what was written. The truncate used to
    /// shorten every mirror, the unwritten one last, and the sync then
    /// copied that newest (stale) mirror over the write.
    #[test]
    fn an_in_place_rewrite_through_fuse_is_what_the_mirrors_get() {
        use std::io::{Seek, Write};
        let root = temp_root();
        let storage = Storage::new_with_pools(vec![pool_dir(&root, "a"), pool_dir(&root, "b")]);
        let (backend, _metadata) = backend_over(&storage);
        let file = import(&backend, &root, &[b'o'; 100]);
        let uuid = file.file_uuid.clone();

        let mut handle = backend.open(file.id, libc::O_RDWR).unwrap();
        handle.seek(std::io::SeekFrom::Start(0)).unwrap();
        handle.write_all(&[b'n'; 60]).unwrap();
        backend.truncate(file.id, 60).unwrap();
        drop(handle);

        assert_eq!(sync_mirrors(&storage, &uuid).unwrap(), 1);
        for path in storage.get_existing_paths(&uuid) {
            assert_eq!(std::fs::read(&path).unwrap(), vec![b'n'; 60], "{}", path.display());
        }
        // Done: nothing pending, nothing more to copy.
        assert!(storage.pending_path(&uuid).is_none());
        assert_eq!(sync_mirrors(&storage, &uuid).unwrap(), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// PA-31: until the sync, the written copy is the one read and written,
    /// whatever order the pools are in.
    #[test]
    fn the_written_copy_is_read_until_the_mirrors_have_it() {
        use std::io::{Read, Write};
        let root = temp_root();
        let storage = Storage::new_with_pools(vec![pool_dir(&root, "a"), pool_dir(&root, "b")]);
        let (backend, _metadata) = backend_over(&storage);
        let file = import(&backend, &root, b"old!");
        let uuid = file.file_uuid.clone();
        // The write lands in the second pool, as if the pools had been
        // reordered since.
        let second = storage.get_existing_paths(&uuid)[1].clone();
        std::fs::write(&second, b"new!").unwrap();
        storage.mark_pending(&second);

        let mut text = String::new();
        backend.open(file.id, libc::O_RDONLY).unwrap().read_to_string(&mut text).unwrap();
        assert_eq!(text, "new!");
        let mut handle = backend.open(file.id, libc::O_WRONLY | libc::O_APPEND).unwrap();
        handle.write_all(b"+").unwrap();
        drop(handle);
        assert_eq!(std::fs::read(&second).unwrap(), b"new!+");
        let _ = std::fs::remove_dir_all(&root);
    }

    /// PA-100: an API write reaches every mirror itself, so the sync its
    /// event sets off copies nothing, even with the mirrors' mtimes apart.
    #[test]
    fn an_api_write_is_not_copied_again() {
        let root = temp_root();
        let storage = Storage::new_with_pools(vec![pool_dir(&root, "a"), pool_dir(&root, "b")]);
        let (backend, _metadata) = backend_over(&storage);
        let file = import(&backend, &root, b"first");
        let uuid = file.file_uuid.clone();
        assert_eq!(sync_mirrors(&storage, &uuid).unwrap(), 0);

        // A FUSE write that the API then replaces: the replacement is on
        // every mirror, so that pending record is done with too.
        storage.mark_pending(&storage.get_existing_paths(&uuid)[0]);
        backend.replace_file_contents(file.id, b"second", crate::storage::native::Mtime::Now).unwrap();
        assert!(storage.pending_path(&uuid).is_none());
        assert_eq!(sync_mirrors(&storage, &uuid).unwrap(), 0);
        for path in storage.get_existing_paths(&uuid) {
            assert_eq!(std::fs::read(&path).unwrap(), b"second");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// PA-98: a pool that had an identity and comes up without it (its disk
    /// not mounted) or with another pool's is offline: no reads, writes or
    /// mirror copies go there. One that loses it while running gets no
    /// copies either.
    #[test]
    fn a_pool_without_its_identity_gets_nothing() {
        let root = temp_root();
        let pools = vec![pool_dir(&root, "a"), pool_dir(&root, "b"), pool_dir(&root, "c")];
        let first = Storage::new_with_pools(pools.clone());
        let (_backend, metadata) = backend_over(&first);
        first.adopt_pool_identities(metadata.as_ref());
        for name in ["a", "b", "c"] {
            assert!(root.join(name).join(POOL_ID_FILE_FOR_TESTS).exists(), "{name}");
        }

        // Restart with b's disk missing (an empty mount point) and c's
        // identity file replaced by one from somewhere else.
        std::fs::remove_dir_all(root.join("b")).unwrap();
        std::fs::create_dir_all(root.join("b")).unwrap();
        std::fs::write(root.join("c").join(POOL_ID_FILE_FOR_TESTS), "another-pool").unwrap();
        let storage = Storage::new_with_pools(pools);
        storage.adopt_pool_identities(metadata.as_ref());
        let uuid = "blob";
        let paths = storage.allocate_write_paths(uuid);
        assert_eq!(paths, vec![root.join("a").join(uuid)], "only a takes writes");
        std::fs::write(&paths[0], b"data").unwrap();
        assert_eq!(sync_mirrors(&storage, uuid).unwrap(), 0);
        assert!(!root.join("b").join(uuid).exists());
        assert!(!root.join("c").join(uuid).exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    /// PA-98: the mirror sync does not copy into a pool whose identity file
    /// went away since the last health check.
    #[test]
    fn a_pool_that_goes_away_gets_no_copies() {
        let root = temp_root();
        let storage = Storage::new_with_pools(vec![pool_dir(&root, "a"), pool_dir(&root, "b")]);
        let (_backend, metadata) = backend_over(&storage);
        storage.adopt_pool_identities(metadata.as_ref());
        let uuid = "blob";
        let paths = storage.allocate_write_paths(uuid);
        assert_eq!(paths.len(), 2);
        std::fs::write(&paths[0], b"data").unwrap();
        std::fs::remove_file(root.join("b").join(POOL_ID_FILE_FOR_TESTS)).unwrap();
        assert_eq!(sync_mirrors(&storage, uuid).unwrap(), 0);
        assert!(!paths[1].exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    const POOL_ID_FILE_FOR_TESTS: &str = ".rag-pool-id";

    fn set_mtime(path: &Path, when: SystemTime) {
        let file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
        file.set_modified(when).unwrap();
    }
}
