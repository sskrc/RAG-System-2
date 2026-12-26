//! Catches files the RAG index never heard about.
//!
//! `rag_event_worker` turns `FsEvent`s into durable tasks, but the bus it
//! listens on is a lossy broadcast: a bulk import can outrun a subscriber, and
//! the events dropped in between name files that then stay unindexed until
//! someone writes them again. Photos recover through `photo_index` scanning;
//! RAG had no equivalent.
//!
//! This worker is that equivalent. `rag_index_state` records the size and
//! mtime each file had when its index task finished, so "never indexed" and
//! "indexed, then written again" are both a SQL join away — no call to Qdrant
//! and no walk of the tree. Anything the join returns is queued for indexing,
//! a bounded number at a time.
//!
//! It also sweeps the other way: the vectors of a file that has no name any
//! more. The delete is the event path's too, but an event handled after its
//! file's last name went is not written down anywhere first: a process that
//! stops in between leaves the vectors for good, and so did every Web delete
//! while the event path asked whether the nameless inode still existed
//! (deleted-file-state-kept-2026-10-18.md). Search drops such hits against
//! the live tree, after they took a candidate slot.

use crate::storage::tree::TreeStore;
use crate::stores::system_store::SystemStore;
use crate::services::task_queue::TaskQueue;
use crate::stores::task_kind::TaskKind;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Delay before the first pass, so the event-driven path gets first refusal on
/// anything that changed while the process was down.
const FIRST_PASS_DELAY: Duration = Duration::from_secs(120);
/// Gap between passes.
const PASS_INTERVAL: Duration = Duration::from_secs(30 * 60);
/// Files queued per pass. A backlog drains over several passes rather than
/// flooding the GPU queue in one go.
const MAX_PER_PASS: usize = 200;
/// Files written more recently than this are left alone: their index task is
/// most likely still queued or running.
const SETTLE_PERIOD: Duration = Duration::from_secs(10 * 60);
/// Gap between sweeps for the vectors of files that are gone. A sweep reads
/// the uuid of every point, so it runs on the first pass and then seldom.
const SWEEP_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
/// Deletions one sweep queues; the rest wait for the next.
const MAX_DELETES_PER_SWEEP: usize = 1000;
/// Files a sweep asks the tree about in one statement.
const SWEEP_ASKS: usize = 5000;

pub async fn start_rag_reconcile_worker(
    app: Arc<crate::services::context::AppContext>,
) {
    let metadata = app.metadata.clone();
    let system = app.system.clone();
    let task_queue = app.task_queue.clone();
    let settings_store = app.settings.clone();
    tracing::info!(
        first_pass_secs = FIRST_PASS_DELAY.as_secs(),
        interval_secs = PASS_INTERVAL.as_secs(),
        "RAG reconcile worker started"
    );
    // Qdrant is asked whether a file already has vectors: no token.
    let qdrant = app.qdrant.clone();
    // Dropped events bring the next pass forward. It waits out the settle
    // period after the last drop: the pass leaves younger files alone, and
    // the dropped ones are as young as the burst (PA-64).
    let catch_up = &app.catch_ups.rag;
    let wait = || catch_up.next_pass(PASS_INTERVAL, SETTLE_PERIOD);
    catch_up.next_pass(FIRST_PASS_DELAY, SETTLE_PERIOD).await;
    let mut last_sweep: Option<Instant> = None;
    loop {
        // Asked each pass: with AI processing off the pass waits instead of
        // the worker exiting for good at startup (PA-71). What it misses
        // while off is not recorded as indexed (PA-36), so it is found then.
        if !settings_store.current().ai_processing_enabled {
            wait().await;
            continue;
        }
        if last_sweep.is_none_or(|at| at.elapsed() >= SWEEP_INTERVAL) {
            let deleted = sweep_gone_files(&system, &task_queue, &qdrant).await;
            if deleted > 0 {
                tracing::info!(deleted, "RAG reconcile queued the deletion of vectors whose file is gone");
            }
            last_sweep = Some(Instant::now());
        }
        let served = crate::workers::rag_index_state::served_rag_stages(&settings_store.current(), &settings_store.offered());
        let outcome = reconcile_pass(metadata.as_ref(), &system, &task_queue, &qdrant, served).await;
        if outcome.queued > 0 || outcome.adopted > 0 || outcome.in_flight > 0 {
            tracing::info!(
                queued = outcome.queued,
                adopted = outcome.adopted,
                in_flight = outcome.in_flight,
                "RAG reconcile pass finished"
            );
        }
        wait().await;
    }
}

#[derive(Default)]
struct PassOutcome {
    /// Files handed to the index queue.
    queued: usize,
    /// Files that turned out to be indexed already, and were recorded as such
    /// instead of being re-indexed.
    adopted: usize,
    /// Files whose index task is already queued or running. Left alone: the
    /// pass used to re-queue these every 30 minutes for as long as the
    /// backlog lasted, which ran the vision model up to 4 times per photo
    /// (efficiency-fixes-2026-09-19.md 段 1).
    in_flight: usize,
}

/// One pass.
async fn reconcile_pass(
    metadata: &TreeStore,
    system: &Arc<SystemStore>,
    task_queue: &Arc<TaskQueue>,
    qdrant: &crate::common::qdrant::Qdrant,
    served: Vec<crate::stores::task_kind::Stage>,
) -> PassOutcome {
    let cutoff_ns = match SystemTime::now()
        .checked_sub(SETTLE_PERIOD)
        .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
    {
        Some(duration) => duration.as_nanos() as i64,
        None => return PassOutcome::default(),
    };
    // The files, and the index tasks there are already, read once for the
    // pass and off the async threads.
    let (listing, queue) = (system.clone(), task_queue.clone());
    let listed = tokio::task::spawn_blocking(move || {
        let stale = listing.list_rag_stale_inos(cutoff_ns, MAX_PER_PASS, &served).map_err(|error| error.to_string())?;
        let active = queue.active_ids(TaskKind::RagIndex).map_err(|error| error.to_string())?;
        Ok::<_, String>((stale, active))
    })
    .await
    .unwrap_or_else(|error| Err(error.to_string()));
    let (stale, active) = match listed {
        Ok(listed) => listed,
        Err(error) => {
            tracing::error!(%error, "RAG reconcile could not list stale files");
            return PassOutcome::default();
        }
    };

    let mut outcome = PassOutcome::default();
    for (ino, had_state) in stale {
        // No state row means "we have no idea", not "never indexed" — which is
        // what every file looks like the first time this runs on a deployment
        // that was indexing long before the table existed. Re-indexing all of
        // them would re-run whisper and every frame caption across the whole
        // corpus, so ask the vector store first and adopt what is already
        // there. A row that exists but disagrees with the file is a genuine
        // re-index: the content changed after we indexed it.
        if !had_state && adopt_if_already_indexed(metadata, system, qdrant, ino).await {
            outcome.adopted += 1;
            continue;
        }
        match enqueue_index(metadata, task_queue, &active, ino).await {
            EnqueueResult::Queued => outcome.queued += 1,
            EnqueueResult::InFlight => outcome.in_flight += 1,
            EnqueueResult::Skipped => {}
        }
    }
    outcome
}

enum EnqueueResult {
    Queued,
    InFlight,
    Skipped,
}

/// If the vector store already holds this file, record that and skip it.
///
/// Returns false when it is genuinely unindexed — and also when Qdrant cannot
/// be reached, in which case the file is left to `enqueue_index`; a task that
/// waits in a durable queue is the right answer while the vector store is
/// down, and the task itself will retry.
async fn adopt_if_already_indexed(
    metadata: &TreeStore,
    system: &SystemStore,
    qdrant: &crate::common::qdrant::Qdrant,
    ino: u64,
) -> bool {
    let Ok(Some(inode)) = metadata.get_inode(ino) else {
        return false;
    };
    let file_uuid = &inode.file_uuid;
    match qdrant.has_vectors_for(file_uuid).await {
        Ok(true) => {
            if let Err(error) = system.record_rag_index_state(file_uuid, "ok", inode.content_version, None, &[]) {
                tracing::warn!(uuid = file_uuid, %error, "RAG reconcile could not record adopted index state");
                return false;
            }
            true
        }
        Ok(false) => false,
        Err(error) => {
            tracing::warn!(uuid = file_uuid, %error, "RAG reconcile could not ask Qdrant whether a file is indexed");
            false
        }
    }
}

/// Queue a `rag_delete` for each file the RAG collection holds vectors for
/// that has no name now. How many were queued.
async fn sweep_gone_files(system: &Arc<SystemStore>, task_queue: &TaskQueue, qdrant: &crate::common::qdrant::Qdrant) -> usize {
    let uuids = match qdrant.rag_file_uuids().await {
        Ok(uuids) => uuids,
        Err(error) => {
            tracing::warn!(%error, "RAG reconcile could not list the files the vector store holds");
            return 0;
        }
    };
    // Thousands of files to a statement: nearly all of them are named, so a
    // question for each was one for every file of the library
    // (project-review-fixes-2026-12-26.md).
    let asking = system.clone();
    let gone = tokio::task::spawn_blocking(move || {
        let uuids: Vec<String> = uuids.into_iter().collect();
        let mut gone = Vec::new();
        for asked in uuids.chunks(SWEEP_ASKS) {
            gone.extend(asking.nameless_uuids(asked, MAX_DELETES_PER_SWEEP - gone.len()).map_err(|error| error.to_string())?);
            if gone.len() >= MAX_DELETES_PER_SWEEP {
                break;
            }
        }
        Ok::<_, String>(gone)
    })
    .await
    .unwrap_or_else(|error| Err(error.to_string()));
    let gone = match gone {
        Ok(gone) => gone,
        Err(error) => {
            tracing::warn!(%error, "RAG reconcile could not ask which files are gone");
            return 0;
        }
    };
    let mut queued = 0;
    for uuid in &gone {
        match task_queue.enqueue(&crate::workers::rag_event_worker::rag_delete_task(uuid)).await {
            Ok(_) => queued += 1,
            Err(error) => tracing::error!(uuid, %error, "RAG reconcile failed to enqueue rag_delete"),
        }
    }
    queued
}

/// Queue one file the event path would take ([`crate::workers::rag_event_worker::rag_index_task`]).
/// `active` are the index tasks queued or running as the pass began.
async fn enqueue_index(
    metadata: &TreeStore,
    task_queue: &TaskQueue,
    active: &HashSet<String>,
    ino: u64,
) -> EnqueueResult {
    let inode = match metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        _ => return EnqueueResult::Skipped,
    };
    let Some(task) = crate::workers::rag_event_worker::rag_index_task(metadata, &inode, false) else {
        return EnqueueResult::Skipped;
    };
    // A slow backlog is not a missing index: if the file's task is already
    // queued or running, this pass has nothing to add.
    if active.contains(&task.id) {
        return EnqueueResult::InFlight;
    }
    let file_uuid = &inode.file_uuid;
    if let Err(error) = task_queue.enqueue(&task).await {
        tracing::error!(
            name = inode.name,
            uuid = file_uuid,
            %error,
            "RAG reconcile failed to enqueue a file"
        );
        return EnqueueResult::Skipped;
    }
    tracing::info!(ino, uuid = file_uuid, name = %inode.name, action = "RECONCILE", "Queued by the RAG reconcile pass (no current index state)");
    EnqueueResult::Queued
}

#[cfg(test)]
mod tests {
    use crate::common::inode::{Acl, FileKind, Inode};
    use crate::common::metadata::ROOT_INODE;
    use crate::storage::tree::TreeStore;
    use crate::stores::db::Database;
    use std::collections::HashMap;
    use std::sync::Arc;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    fn ns(at: SystemTime) -> i64 {
        at.duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos() as i64
    }

    fn store() -> TreeStore {
        stores().0
    }

    /// The tree's store and the system's, on one database.
    fn stores() -> (TreeStore, crate::stores::system_store::SystemStore) {
        let db = Arc::new(Database::open_temp().unwrap());
        (TreeStore::new(db.clone()).unwrap(), crate::stores::system_store::SystemStore::new(db).unwrap())
    }

    fn add_file(store: &TreeStore, ino: u64, name: &str, size: u64, mtime: SystemTime) {
        let inode = Inode {
            id: ino,
            parent_id: ROOT_INODE,
            name: name.to_string(),
            kind: FileKind::File,
            owner_uid: 1000,
            owner_gid: 1000,
            mode: 0o644,
            acl: Acl::default(),
            file_uuid: format!("blob-{ino}"),
            size,
            content_version: 0,
            mount_id: crate::common::inode::NATIVE_MOUNT,
            atime: mtime,
            mtime,
            ctime: mtime,
            crtime: mtime,
            nlink: 1,
            xattrs: HashMap::new(),
            symlink_target: None,
        };
        store.save_inode(Arc::new(inode)).unwrap();
        store.link_child(ROOT_INODE, name, ino).unwrap();
    }

    #[tokio::test]
    async fn enqueue_index_skips_a_file_whose_task_is_already_queued() {
        use crate::stores::task_queue_store::TaskQueueStore;
        use crate::stores::task_kind::TaskKind;
        use crate::services::task_queue::TaskQueue;
        let rag_index_task_id = |uuid: &str| TaskKind::RagIndex.file_task_id(uuid);

        let store = store();
        let long_ago = SystemTime::now() - Duration::from_secs(3600);
        add_file(&store, 30, "queued.txt", 5, long_ago);
        let queue = TaskQueue::new(
            Arc::new(TaskQueueStore::new_in_memory().unwrap()),
            Arc::new(crate::services::task_queue::NoOutcomes),
        );

        // First pass: nothing queued yet → queued.
        assert!(matches!(
            super::enqueue_index(&store, &queue, &queue.active_ids(TaskKind::RagIndex).unwrap(), 30).await,
            super::EnqueueResult::Queued
        ));
        assert!(queue.is_active(&rag_index_task_id("blob-30")).unwrap());
        // Second pass while the task is still pending → left alone.
        assert!(matches!(
            super::enqueue_index(&store, &queue, &queue.active_ids(TaskKind::RagIndex).unwrap(), 30).await,
            super::EnqueueResult::InFlight
        ));
        // The queue still holds exactly one task for the file.
        let claimed = queue.claim_one_for_tests(TaskKind::RagIndex.queue(), "w").unwrap();
        assert_eq!(claimed.id, rag_index_task_id("blob-30"));
        assert!(queue.claim_one_for_tests(TaskKind::RagIndex.queue(), "w").is_none());
    }

    /// deleted-file-state-kept-2026-10-18.md: the sweep deletes the vectors
    /// of the files that have no name, and only those.
    #[tokio::test]
    async fn the_sweep_deletes_the_vectors_of_files_that_are_gone() {
        use crate::services::task_queue::TaskQueue;
        use crate::stores::task_kind::{RagDeletePayload, TaskKind};
        use crate::stores::task_queue_store::TaskQueueStore;
        use serde_json::{json, Value};
        let (store, system) = stores();
        let system = Arc::new(system);
        add_file(&store, 30, "kept.txt", 5, SystemTime::now());
        let qdrant_app = axum::Router::new().fallback(|axum::Json(body): axum::Json<Value>| async move {
            assert_eq!(body["with_payload"], json!(["uuid"]));
            let points = json!([
                { "id": 1, "payload": { "uuid": "blob-30" } },
                { "id": 2, "payload": { "uuid": "gone-1" } },
                { "id": 3, "payload": { "uuid": "gone-1" } },
            ]);
            axum::Json(json!({ "result": { "points": points, "next_page_offset": null } }))
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, qdrant_app).await.unwrap() });
        let qdrant = crate::common::qdrant::Qdrant::new(
            crate::common::http::Clients::new(None).unwrap().support,
            crate::common::qdrant::QdrantConfig {
                url: format!("http://{address}"),
                api_key: None,
                rag_collection: "units".to_string(),
                photo_collection: "photos".to_string(),
            },
        );
        let queue = TaskQueue::new(
            Arc::new(TaskQueueStore::new_in_memory().unwrap()),
            Arc::new(crate::services::task_queue::NoOutcomes),
        );

        assert_eq!(super::sweep_gone_files(&system, &queue, &qdrant).await, 1);
        let task = queue.claim_one_for_tests(TaskKind::RagDelete.queue(), "w").unwrap();
        assert_eq!(task.payload::<RagDeletePayload>().unwrap().uuid, "gone-1");
        assert!(queue.claim_one_for_tests(TaskKind::RagDelete.queue(), "w").is_none());
    }

    #[test]
    fn stale_query_finds_unindexed_and_rewritten_files_only() {
        let (store, system) = stores();
        let long_ago = SystemTime::now() - Duration::from_secs(3600);
        add_file(&store, 10, "never-indexed.txt", 5, long_ago);
        add_file(&store, 11, "current.txt", 5, long_ago);
        add_file(&store, 12, "rewritten.txt", 5, long_ago);
        add_file(&store, 13, "permanently-broken.txt", 5, long_ago);

        system.record_rag_index_state("blob-11", "ok", 0, None, &[]).unwrap();
        // Indexed, then written again.
        system.record_rag_index_state("blob-12", "ok", 0, None, &[]).unwrap();
        store
            .update_inode(12, &crate::common::metadata::InodeUpdate::content_written(Some(5), long_ago))
            .unwrap();
        // Failed for good against exactly this content.
        system.record_rag_index_state("blob-13", "failed", 0, None, &[]).unwrap();

        let cutoff = ns(SystemTime::now());
        let stale = system.list_rag_stale_inos(cutoff, 100, &[]).unwrap();
        assert_eq!(
            stale,
            vec![(10, false), (12, true)],
            "expected the unindexed file (no state) and the rewritten one (stale state)"
        );

        // Once it is recorded as current, the rewritten file drops out.
        system.record_rag_index_state("blob-12", "ok", 1, None, &[]).unwrap();
        assert_eq!(system.list_rag_stale_inos(cutoff, 100, &[]).unwrap(), vec![(10, false)]);

        // Deleting the state makes it eligible again (what rag_delete does).
        system.clear_rag_index_state("blob-11").unwrap();
        assert_eq!(
            system.list_rag_stale_inos(cutoff, 100, &[]).unwrap(),
            vec![(10, false), (11, false)]
        );
    }

    #[test]
    fn files_written_moments_ago_are_left_to_the_event_path() {
        let (store, system) = stores();
        let now = SystemTime::now();
        add_file(&store, 20, "just-written.txt", 3, now);
        add_file(&store, 21, "settled.txt", 3, now - Duration::from_secs(3600));
        let cutoff = ns(now - Duration::from_secs(600));
        assert_eq!(system.list_rag_stale_inos(cutoff, 100, &[]).unwrap(), vec![(21, false)]);
    }

    #[test]
    fn directories_are_never_queued() {
        let (store, system) = stores();
        let long_ago = SystemTime::now() - Duration::from_secs(3600);
        add_file(&store, 30, "a-file.txt", 1, long_ago);
        let dir = Inode {
            id: 31,
            parent_id: ROOT_INODE,
            name: "a-dir".to_string(),
            kind: FileKind::Directory,
            owner_uid: 1000,
            owner_gid: 1000,
            mode: 0o755,
            acl: Acl::default(),
            file_uuid: "blob-31".to_string(),
            size: 0,
            content_version: 0,
            mount_id: crate::common::inode::NATIVE_MOUNT,
            atime: long_ago,
            mtime: long_ago,
            ctime: long_ago,
            crtime: long_ago,
            nlink: 2,
            xattrs: HashMap::new(),
            symlink_target: None,
        };
        store.save_inode(Arc::new(dir)).unwrap();
        store.link_child(ROOT_INODE, "a-dir", 31).unwrap();
        let cutoff = ns(SystemTime::now());
        assert_eq!(system.list_rag_stale_inos(cutoff, 100, &[]).unwrap(), vec![(30, false)]);
    }
}
