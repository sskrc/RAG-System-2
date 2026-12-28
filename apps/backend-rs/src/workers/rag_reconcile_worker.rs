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
//! a bounded number at a time. A file with no recorded state is indexed again
//! even when the vector store holds vectors for it: nothing says which content
//! they were made from, and counting them as current would let text the owner
//! has since overwritten be found (sync-index-fixes-2026-12-26.md S1).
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
    // Qdrant is asked which files it holds vectors for: no token.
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
            // A vector store started anew has no collection: it is made empty
            // first, so that the sweep reads that it holds nothing.
            if let Some(record) = crate::services::index_router::recorded(&app) {
                let made = qdrant
                    .ensure_collection(qdrant.rag_collection(), record.dimension, crate::common::qdrant::RAG_PAYLOAD_INDEXES)
                    .await;
                if let Err(error) = made {
                    tracing::warn!(%error, "RAG reconcile could not make sure of the vector collection");
                }
            }
            let swept = sweep_vectors(&system, &task_queue, &qdrant).await;
            if swept.deleted > 0 {
                tracing::info!(deleted = swept.deleted, "RAG reconcile queued the deletion of vectors whose file is gone");
            }
            if swept.forgotten > 0 {
                tracing::warn!(files = swept.forgotten, "the vector store lacks files recorded as indexed; they are indexed again");
            }
            last_sweep = Some(Instant::now());
        }
        let served = crate::workers::rag_index_state::served_rag_stages(&settings_store.current(), &settings_store.offered());
        let outcome = reconcile_pass(metadata.as_ref(), &system, &task_queue, served).await;
        if outcome.queued > 0 || outcome.in_flight > 0 {
            tracing::info!(queued = outcome.queued, in_flight = outcome.in_flight, "RAG reconcile pass finished");
        }
        wait().await;
    }
}

#[derive(Default)]
struct PassOutcome {
    /// Files handed to the index queue.
    queued: usize,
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
    served: Vec<crate::stores::task_kind::Stage>,
) -> PassOutcome {
    let cutoff_ns = match SystemTime::now()
        .checked_sub(SETTLE_PERIOD)
        .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
    {
        Some(duration) => duration.as_nanos() as i64,
        None => return PassOutcome::default(),
    };
    // The index tasks there are already, read once for the pass.
    let queue = task_queue.clone();
    let active = tokio::task::spawn_blocking(move || queue.active_ids(TaskKind::RagIndex).map_err(|error| error.to_string()))
        .await
        .unwrap_or_else(|error| Err(error.to_string()));
    let active = match active {
        Ok(active) => active,
        Err(error) => {
            tracing::error!(%error, "RAG reconcile could not list the index tasks");
            return PassOutcome::default();
        }
    };

    // On past the files already queued: a page of nothing else hid the ones
    // behind it from every pass (metadata-architecture-fixes-2026-12-28.md M7).
    let mut outcome = PassOutcome::default();
    let mut after_ino = 0;
    loop {
        let (listing, served) = (system.clone(), served.clone());
        let page = tokio::task::spawn_blocking(move || {
            listing.list_rag_stale_inos(after_ino, cutoff_ns, MAX_PER_PASS, &served).map_err(|error| error.to_string())
        })
        .await
        .unwrap_or_else(|error| Err(error.to_string()));
        let page = match page {
            Ok(page) => page,
            Err(error) => {
                tracing::error!(%error, "RAG reconcile could not list stale files");
                return outcome;
            }
        };
        let last_page = page.len() < MAX_PER_PASS;
        for ino in page {
            if outcome.queued == MAX_PER_PASS {
                return outcome;
            }
            after_ino = ino;
            match enqueue_index(metadata, task_queue, &active, ino).await {
                EnqueueResult::Queued => outcome.queued += 1,
                EnqueueResult::InFlight => outcome.in_flight += 1,
                EnqueueResult::Skipped => {}
            }
        }
        if last_page {
            return outcome;
        }
    }
}

enum EnqueueResult {
    Queued,
    InFlight,
    Skipped,
}

#[derive(Debug, Default, PartialEq)]
struct Swept {
    /// `rag_delete` tasks queued.
    deleted: usize,
    /// Files whose index state was forgotten.
    forgotten: usize,
}

/// Compares the files the RAG collection holds vectors for with the tree and
/// the index state: queues a `rag_delete` for each that has no name now, and
/// forgets the state of the files whose vectors are gone.
async fn sweep_vectors(system: &Arc<SystemStore>, task_queue: &TaskQueue, qdrant: &crate::common::qdrant::Qdrant) -> Swept {
    // What is indexed from here on may be missing from the listing.
    let started = crate::common::util::unix_now_secs_i64();
    let uuids = match qdrant.rag_file_uuids().await {
        Ok(uuids) => uuids,
        Err(error) => {
            tracing::warn!(%error, "RAG reconcile could not list the files the vector store holds");
            return Swept::default();
        }
    };
    // Thousands of files to a statement: nearly all of them are named, so a
    // question for each was one for every file of the library
    // (project-review-fixes-2026-12-26.md).
    let asking = system.clone();
    let compared = tokio::task::spawn_blocking(move || {
        let forgotten = asking.forget_unheld_rag_index_state(&uuids, started).map_err(|error| error.to_string())?;
        let uuids: Vec<String> = uuids.into_iter().collect();
        let mut gone = Vec::new();
        for asked in uuids.chunks(SWEEP_ASKS) {
            gone.extend(asking.nameless_uuids(asked, MAX_DELETES_PER_SWEEP - gone.len()).map_err(|error| error.to_string())?);
            if gone.len() >= MAX_DELETES_PER_SWEEP {
                break;
            }
        }
        Ok::<_, String>((gone, forgotten))
    })
    .await
    .unwrap_or_else(|error| Err(error.to_string()));
    let (gone, forgotten) = match compared {
        Ok(compared) => compared,
        Err(error) => {
            tracing::warn!(%error, "RAG reconcile could not compare the vector store with the files");
            return Swept::default();
        }
    };
    let mut deleted = 0;
    for uuid in &gone {
        match task_queue.enqueue(&crate::workers::rag_event_worker::rag_delete_task(uuid)).await {
            Ok(_) => deleted += 1,
            Err(error) => tracing::error!(uuid, %error, "RAG reconcile failed to enqueue rag_delete"),
        }
    }
    Swept { deleted, forgotten }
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

    /// metadata-architecture-fixes-2026-12-28.md M7: files already queued do
    /// not use up the pass.
    #[tokio::test]
    async fn a_pass_reads_on_past_the_files_already_queued() {
        use crate::services::task_queue::TaskQueue;
        use crate::stores::task_queue_store::TaskQueueStore;
        let (store, system) = stores();
        let system = Arc::new(system);
        let long_ago = SystemTime::now() - Duration::from_secs(3600);
        for ino in 1000..1000 + super::MAX_PER_PASS as u64 + 1 {
            add_file(&store, ino, &format!("{ino}.txt"), 5, long_ago);
        }
        let queue = Arc::new(TaskQueue::new(
            Arc::new(TaskQueueStore::new_in_memory().unwrap()),
            Arc::new(crate::services::task_queue::NoOutcomes),
        ));
        let pass = || super::reconcile_pass(&store, &system, &queue, Vec::new());
        assert_eq!(pass().await.queued, super::MAX_PER_PASS);
        let second = pass().await;
        assert_eq!((second.queued, second.in_flight), (1, super::MAX_PER_PASS));
        assert_eq!(pass().await.queued, 0);
    }

    /// sync-index-fixes-2026-12-26.md S1: vectors with no recorded
    /// state say nothing about which content they were made from. The file is
    /// indexed again, and until then it does not count as current.
    #[tokio::test]
    async fn vectors_of_an_unknown_version_are_not_taken_for_the_current_content() {
        use crate::services::task_queue::TaskQueue;
        use crate::stores::task_kind::TaskKind;
        use crate::stores::task_queue_store::TaskQueueStore;
        let (store, system) = stores();
        let system = Arc::new(system);
        let long_ago = SystemTime::now() - Duration::from_secs(3600);
        add_file(&store, 30, "rewritten.txt", 5, long_ago);
        store
            .update_inode(30, &crate::common::metadata::InodeUpdate::content_written(Some(5), long_ago))
            .unwrap();
        let queue = Arc::new(TaskQueue::new(
            Arc::new(TaskQueueStore::new_in_memory().unwrap()),
            Arc::new(crate::services::task_queue::NoOutcomes),
        ));

        let outcome = super::reconcile_pass(&store, &system, &queue, Vec::new()).await;

        let inode = store.get_inode(30).unwrap().unwrap();
        assert!(!system.rag_index_is_current(&inode), "nothing says what the vectors were made from");
        assert_eq!(outcome.queued, 1);
        assert_eq!(queue.claim_one_for_tests(TaskKind::RagIndex.queue(), "w").unwrap().id, TaskKind::RagIndex.file_task_id("blob-30"));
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

        // Recorded as indexed, with its words, and no vectors in the store.
        for (ino, uuid) in [(31, "blob-31"), (32, "blob-32")] {
            add_file(&store, ino, &format!("{uuid}.txt"), 5, SystemTime::now());
            system.record_rag_index_state(uuid, "ok", 0, None, &[]).unwrap();
        }
        // The one without words may have nothing to hold vectors for.
        let words = crate::stores::system_store::RagLexicalUnit { unit_index: 0, unit_type: "text".into(), modality: "text".into(), text: "words".into() };
        assert!(system.replace_rag_lexical("blob-31", &[words], true).unwrap());
        assert_eq!(super::sweep_vectors(&system, &queue, &qdrant).await, super::Swept { deleted: 1, forgotten: 0 }, "just indexed");
        let task = queue.claim_one_for_tests(TaskKind::RagDelete.queue(), "w").unwrap();
        assert_eq!(task.payload::<RagDeletePayload>().unwrap().uuid, "gone-1");
        assert!(queue.claim_one_for_tests(TaskKind::RagDelete.queue(), "w").is_none());
        system.age_rag_index_state_for_tests(60);

        assert_eq!(super::sweep_vectors(&system, &queue, &qdrant).await, super::Swept { deleted: 1, forgotten: 1 });
        assert!(system.get_rag_index_state("blob-31").unwrap().is_none());
        assert!(system.get_rag_index_state("blob-32").unwrap().is_some());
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
        let stale = system.list_rag_stale_inos(0, cutoff, 100, &[]).unwrap();
        assert_eq!(
            stale,
            vec![10, 12],
            "expected the unindexed file (no state) and the rewritten one (stale state)"
        );

        // Once it is recorded as current, the rewritten file drops out.
        system.record_rag_index_state("blob-12", "ok", 1, None, &[]).unwrap();
        assert_eq!(system.list_rag_stale_inos(0, cutoff, 100, &[]).unwrap(), vec![10]);

        // Deleting the state makes it eligible again (what rag_delete does).
        system.clear_rag_index_state("blob-11").unwrap();
        assert_eq!(
            system.list_rag_stale_inos(0, cutoff, 100, &[]).unwrap(),
            vec![10, 11]
        );
    }

    #[test]
    fn files_written_moments_ago_are_left_to_the_event_path() {
        let (store, system) = stores();
        let now = SystemTime::now();
        add_file(&store, 20, "just-written.txt", 3, now);
        add_file(&store, 21, "settled.txt", 3, now - Duration::from_secs(3600));
        let cutoff = ns(now - Duration::from_secs(600));
        assert_eq!(system.list_rag_stale_inos(0, cutoff, 100, &[]).unwrap(), vec![21]);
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
        assert_eq!(system.list_rag_stale_inos(0, cutoff, 100, &[]).unwrap(), vec![30]);
    }
}
