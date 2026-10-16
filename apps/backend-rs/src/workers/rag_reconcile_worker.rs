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

use crate::common::metadata::MetadataStore;
use crate::workers::rag_event_worker::RAG_CATCH_UP;
use crate::workers::task_queue::{Task, TaskQueue};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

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

pub async fn start_rag_reconcile_worker(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    task_queue: Arc<TaskQueue>,
    config_store: Arc<crate::stores::config_store::ConfigStore>,
) {
    tracing::info!(
        first_pass_secs = FIRST_PASS_DELAY.as_secs(),
        interval_secs = PASS_INTERVAL.as_secs(),
        "RAG reconcile worker started"
    );
    let http = reqwest::Client::new();
    // Dropped events bring the next pass forward. It waits out the settle
    // period after the last drop: the pass leaves younger files alone, and
    // the dropped ones are as young as the burst (PA-64).
    let wait = || RAG_CATCH_UP.next_pass(PASS_INTERVAL, SETTLE_PERIOD);
    RAG_CATCH_UP
        .next_pass(FIRST_PASS_DELAY, SETTLE_PERIOD)
        .await;
    loop {
        // Asked each pass: with AI processing off the pass waits instead of
        // the worker exiting for good at startup (PA-71). What it misses
        // while off is not recorded as indexed (PA-36), so it is found then.
        if !config_store.ai_processing_enabled() {
            wait().await;
            continue;
        }
        let outcome = reconcile_pass(metadata.as_ref(), &task_queue, &http).await;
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
    metadata: &(dyn MetadataStore + Send + Sync),
    task_queue: &TaskQueue,
    http: &reqwest::Client,
) -> PassOutcome {
    let cutoff_ns = match SystemTime::now()
        .checked_sub(SETTLE_PERIOD)
        .and_then(|at| at.duration_since(UNIX_EPOCH).ok())
    {
        Some(duration) => duration.as_nanos() as i64,
        None => return PassOutcome::default(),
    };
    let stale = match metadata.list_rag_stale_inos(cutoff_ns, MAX_PER_PASS) {
        Ok(stale) => stale,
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
        if !had_state && adopt_if_already_indexed(metadata, http, ino).await {
            outcome.adopted += 1;
            continue;
        }
        match enqueue_index(metadata, task_queue, ino).await {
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
    metadata: &(dyn MetadataStore + Send + Sync),
    http: &reqwest::Client,
    ino: u64,
) -> bool {
    let Ok(Some(inode)) = metadata.get_inode(ino) else {
        return false;
    };
    let Some(file_uuid) = inode.file_uuid.clone() else {
        return false;
    };
    match crate::common::qdrant::has_vectors_for(http, &file_uuid).await {
        Ok(true) => {
            let mtime_ns = inode
                .mtime
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos() as i64;
            if let Err(error) =
                metadata.record_rag_index_state(&file_uuid, "ok", inode.size, mtime_ns)
            {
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

/// Queue one file, applying the same exclusions as the event path.
async fn enqueue_index(
    metadata: &(dyn MetadataStore + Send + Sync),
    task_queue: &TaskQueue,
    ino: u64,
) -> EnqueueResult {
    let inode = match metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        _ => return EnqueueResult::Skipped,
    };
    let Some(file_uuid) = inode.file_uuid.clone() else {
        return EnqueueResult::Skipped;
    };
    if inode.inline_pattern.is_some() || inode.name.starts_with(".noscan_benchmark") {
        return EnqueueResult::Skipped;
    }
    let task_id = crate::workers::task_queue::rag_index_task_id(&file_uuid);
    // A slow backlog is not a missing index: if the file's task is already
    // queued or running, this pass has nothing to add.
    if task_queue.is_active(&task_id).unwrap_or(false) {
        return EnqueueResult::InFlight;
    }
    let full_path =
        crate::util::get_full_path(metadata, ino).unwrap_or_else(|_| inode.name.clone());
    let task = Task {
        id: task_id,
        task_type: "rag_index".to_string(),
        payload: serde_json::json!({
            "uuid": file_uuid,
            "filename": inode.name,
            "path": full_path
        }),
    };
    if let Err(error) = task_queue.enqueue(&task).await {
        tracing::error!(
            name = inode.name,
            uuid = file_uuid,
            %error,
            "RAG reconcile failed to enqueue a file"
        );
        return EnqueueResult::Skipped;
    }
    crate::util::log_event(
        metadata,
        "AI_index",
        "RECONCILE",
        "INFO",
        ino,
        Some(&file_uuid),
        Some(&inode.name),
        "Queued by the RAG reconcile pass (no current index state)",
    );
    EnqueueResult::Queued
}

#[cfg(test)]
mod tests {
    use crate::common::inode::{Acl, FileKind, Inode, StorageMode};
    use crate::common::metadata::{MetadataStore, ROOT_INODE};
    use crate::stores::db::Database;
    use crate::stores::metadata_store_sqlite::SqliteMetadataStore;
    use std::collections::HashMap;
    use std::sync::Arc;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    fn ns(at: SystemTime) -> i64 {
        at.duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos() as i64
    }

    fn store() -> SqliteMetadataStore {
        SqliteMetadataStore::new(Arc::new(Database::open_temp().unwrap())).unwrap()
    }

    fn add_file(store: &SqliteMetadataStore, ino: u64, name: &str, size: u64, mtime: SystemTime) {
        let inode = Inode {
            id: ino,
            parent_id: ROOT_INODE,
            name: name.to_string(),
            kind: FileKind::File,
            owner_uid: 1000,
            owner_gid: 1000,
            mode: 0o644,
            acl: Acl::default(),
            file_uuid: Some(format!("blob-{ino}")),
            size,
            atime: mtime,
            mtime,
            ctime: mtime,
            crtime: mtime,
            nlink: 1,
            rdev: 0,
            xattrs: HashMap::new(),
            flags: 0,
            inline_pattern: None,
            symlink_target: None,
            storage_mode: Some(StorageMode::Object),
        };
        store.save_inode(Arc::new(inode)).unwrap();
        store.link_child(ROOT_INODE, name, ino).unwrap();
    }

    #[tokio::test]
    async fn enqueue_index_skips_a_file_whose_task_is_already_queued() {
        use crate::stores::task_queue_store::TaskQueueStore;
        use crate::workers::task_queue::{rag_index_task_id, TaskQueue};

        let store = store();
        let long_ago = SystemTime::now() - Duration::from_secs(3600);
        add_file(&store, 30, "queued.txt", 5, long_ago);
        let queue = TaskQueue::new(
            Arc::new(TaskQueueStore::new_in_memory().unwrap()),
            Arc::new(crate::workers::task_queue::NoOutcomes),
        );

        // First pass: nothing queued yet → queued.
        assert!(matches!(
            super::enqueue_index(&store, &queue, 30).await,
            super::EnqueueResult::Queued
        ));
        assert!(queue.is_active(&rag_index_task_id("blob-30")).unwrap());
        // Second pass while the task is still pending → left alone.
        assert!(matches!(
            super::enqueue_index(&store, &queue, 30).await,
            super::EnqueueResult::InFlight
        ));
        // The queue still holds exactly one task for the file.
        let claimed = queue
            .claim(&["tasks:rag_index".to_string()], "w", 60)
            .unwrap()
            .unwrap();
        assert_eq!(claimed.id, rag_index_task_id("blob-30"));
        assert!(queue
            .claim(&["tasks:rag_index".to_string()], "w", 60)
            .unwrap()
            .is_none());
    }

    #[test]
    fn stale_query_finds_unindexed_and_rewritten_files_only() {
        let store = store();
        let long_ago = SystemTime::now() - Duration::from_secs(3600);
        add_file(&store, 10, "never-indexed.txt", 5, long_ago);
        add_file(&store, 11, "current.txt", 5, long_ago);
        add_file(&store, 12, "rewritten.txt", 5, long_ago);
        add_file(&store, 13, "permanently-broken.txt", 5, long_ago);

        store
            .record_rag_index_state("blob-11", "ok", 5, ns(long_ago))
            .unwrap();
        // Indexed at an older size: the file has been written since.
        store
            .record_rag_index_state("blob-12", "ok", 4, ns(long_ago))
            .unwrap();
        // Failed for good against exactly this content.
        store
            .record_rag_index_state("blob-13", "failed", 5, ns(long_ago))
            .unwrap();

        let cutoff = ns(SystemTime::now());
        let stale = store.list_rag_stale_inos(cutoff, 100).unwrap();
        assert_eq!(
            stale,
            vec![(10, false), (12, true)],
            "expected the unindexed file (no state) and the rewritten one (stale state)"
        );

        // Once it is recorded as current, the rewritten file drops out.
        store
            .record_rag_index_state("blob-12", "ok", 5, ns(long_ago))
            .unwrap();
        assert_eq!(store.list_rag_stale_inos(cutoff, 100).unwrap(), vec![(10, false)]);

        // Deleting the state makes it eligible again (what rag_delete does).
        store.clear_rag_index_state("blob-11").unwrap();
        assert_eq!(
            store.list_rag_stale_inos(cutoff, 100).unwrap(),
            vec![(10, false), (11, false)]
        );
    }

    #[test]
    fn files_written_moments_ago_are_left_to_the_event_path() {
        let store = store();
        let now = SystemTime::now();
        add_file(&store, 20, "just-written.txt", 3, now);
        add_file(&store, 21, "settled.txt", 3, now - Duration::from_secs(3600));
        let cutoff = ns(now - Duration::from_secs(600));
        assert_eq!(store.list_rag_stale_inos(cutoff, 100).unwrap(), vec![(21, false)]);
    }

    #[test]
    fn directories_are_never_queued() {
        let store = store();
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
            file_uuid: Some("blob-31".to_string()),
            size: 0,
            atime: long_ago,
            mtime: long_ago,
            ctime: long_ago,
            crtime: long_ago,
            nlink: 2,
            rdev: 0,
            xattrs: HashMap::new(),
            flags: 0,
            inline_pattern: None,
            symlink_target: None,
            storage_mode: Some(StorageMode::Object),
        };
        store.save_inode(Arc::new(dir)).unwrap();
        store.link_child(ROOT_INODE, "a-dir", 31).unwrap();
        let cutoff = ns(SystemTime::now());
        assert_eq!(store.list_rag_stale_inos(cutoff, 100).unwrap(), vec![(30, false)]);
    }
}
