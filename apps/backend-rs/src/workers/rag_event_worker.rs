use crate::common::event::FsEvent;
use crate::common::inode::{FileKind, Inode};
use crate::common::metadata::MetadataStore;
use crate::workers::catch_up::CatchUp;
use crate::workers::task_kind::{RagDeletePayload, RagFilePayload, TaskKind};
use crate::workers::task_queue::{Task, TaskQueue};
use std::sync::Arc;
use tokio::sync::{broadcast, mpsc};

/// Deep enough that a bulk import burst (mass upload, recursive copy) queues
/// here instead of lagging the broadcast channel and dropping events.
const RAG_EVENT_QUEUE_CAPACITY: usize = 8192;

/// How deep a renamed directory is walked when refreshing the stored paths of
/// everything under it. Beyond this the walk stops and says so: the payloads
/// are only used for display and lexical scoring, so a truncated refresh
/// degrades gracefully, whereas an unbounded walk under a rename of `/` would
/// not.
const REPATH_SUBTREE_LIMIT: usize = 20_000;

/// Dropped events of this worker. The pass that finds the files they named
/// is `rag_reconcile_worker`'s, which waits on this as well as on its clock.
pub(crate) static RAG_CATCH_UP: CatchUp = CatchUp::new("RAG event worker");

enum RagWorkItem {
    /// Index (or re-index) the file behind this inode.
    Upsert(u64),
    /// A rename or move: classified against the tree in the worker loop,
    /// where the metadata store is available.
    Renamed {
        ino: u64,
        old_name: String,
        new_name: String,
    },
    /// Permissions changed: refresh the visibility hints in the payload.
    AclChanged(u64),
    /// Drop every vector stored for this file uuid (the inode is gone).
    Delete { ino: u64, file_uuid: String },
}

/// Single entry point for RAG index maintenance: every code path that
/// materializes, rewrites, renames, or deletes file content only has to emit
/// the matching `FsEvent` — this worker turns those events into durable
/// `rag_index` / `rag_repath` / `rag_delete` tasks.
///
/// Renames and moves produce `rag_repath`, not `rag_index`: since the file's
/// name is confined to one index unit, refreshing it costs a payload update
/// and at most one embedding instead of re-running whisper and every frame
/// caption. Three cases feed it — renaming a file,
/// moving one (the name need not change), and renaming or moving a directory,
/// which changes the stored path of everything beneath it. A rename that
/// changes the *extension* still re-indexes, because the extension is what
/// selects the pipeline (a `.bin` renamed to `.mp4` has to be transcribed).
pub async fn start_rag_event_worker(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    task_queue: Arc<TaskQueue>,
    mut event_rx: broadcast::Receiver<FsEvent>,
    config_store: Arc<crate::stores::config_store::ConfigStore>,
) {
    tracing::info!(
        indexing = if config_store.ai_processing_enabled() {
            "enabled"
        } else {
            "disabled for now; deletions still cleaned up"
        },
        "RAG event worker started, listening for FsEvents"
    );
    let dispatch_config = config_store.clone();
    let (queue_tx, mut queue_rx) = mpsc::channel::<RagWorkItem>(RAG_EVENT_QUEUE_CAPACITY);

    let dispatcher = tokio::spawn(async move {
        // A lag asks rag_reconcile_worker for a pass (RAG_CATCH_UP).
        while let Some(event) = RAG_CATCH_UP.recv(&mut event_rx).await {
            let item = match event {
                FsEvent::FileCreated { ino, .. } | FsEvent::FileModified { ino, .. } => {
                    // Indexing is opt-in, but stale-vector cleanup below is not.
                    // Asked per event, so the switch takes effect at once.
                    if !dispatch_config.ai_processing_enabled() {
                        continue;
                    }
                    RagWorkItem::Upsert(ino)
                }
                FsEvent::Renamed {
                    ino,
                    old_name,
                    new_name,
                    ..
                } => RagWorkItem::Renamed {
                    ino,
                    old_name,
                    new_name,
                },
                FsEvent::AclUpdated { ino, .. } => RagWorkItem::AclChanged(ino),
                FsEvent::FileDeleted {
                    ino,
                    file_uuid: Some(file_uuid),
                    ..
                } => RagWorkItem::Delete { ino, file_uuid },
                _ => continue,
            };
            if queue_tx.send(item).await.is_err() {
                break;
            }
        }
    });

    while let Some(item) = queue_rx.recv().await {
        match item {
            RagWorkItem::Upsert(ino) => {
                enqueue_rag_index_for_ino(metadata.as_ref(), &task_queue, ino, false).await;
            }
            RagWorkItem::Renamed {
                ino,
                old_name,
                new_name,
            } => {
                handle_rename(
                    metadata.as_ref(),
                    &task_queue,
                    ino,
                    &old_name,
                    &new_name,
                    config_store.ai_processing_enabled(),
                )
                .await;
            }
            RagWorkItem::AclChanged(ino) => {
                handle_acl_change(metadata.as_ref(), &task_queue, ino).await;
            }
            RagWorkItem::Delete { ino, file_uuid } => {
                enqueue_rag_delete(metadata.as_ref(), &task_queue, ino, &file_uuid).await;
            }
        }
    }

    if let Err(e) = dispatcher.await {
        tracing::error!(error = %e, "RAG event dispatcher failed");
    }
}

/// Lowercased extension, the thing that decides which ingestion pipeline a
/// file gets.
fn extension_of(name: &str) -> String {
    std::path::Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

async fn handle_rename(
    metadata: &(dyn MetadataStore + Send + Sync),
    task_queue: &TaskQueue,
    ino: u64,
    old_name: &str,
    new_name: &str,
    ai_processing_enabled: bool,
) {
    let inode = match metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        Ok(None) => return,
        Err(e) => {
            tracing::error!(ino, error = %e, "RAG event worker failed to resolve a renamed ino");
            return;
        }
    };

    if inode.kind == FileKind::Directory {
        // The directory itself is not indexed, but every file under it now
        // reports a different path.
        let truncated = enqueue_rag_repath_for_subtree(metadata, task_queue, ino).await;
        if truncated {
            tracing::warn!(
                ino,
                limit = REPATH_SUBTREE_LIMIT,
                "RAG event worker: subtree of a renamed directory exceeded the file limit; \
                 the remainder keeps its old indexed path until it is next modified"
            );
        }
        return;
    }

    // A new extension means a different pipeline, so this one really does
    // have to be re-ingested rather than re-labelled. Forced: a rename leaves
    // size and mtime alone, so the freshness check would SKIP it and neither
    // the pipeline nor the indexed name would ever change (PA-138).
    if extension_of(old_name) != extension_of(new_name) {
        if ai_processing_enabled {
            enqueue_rag_index_for_ino(metadata, task_queue, ino, true).await;
        }
        return;
    }
    enqueue_rag_repath_for_ino(metadata, task_queue, ino).await;
}

/// A permission change: the payload carries the principals the search
/// pre-filters on, so it has to follow. Directories
/// propagate their ACL downwards, so those take the subtree with them.
async fn handle_acl_change(
    metadata: &(dyn MetadataStore + Send + Sync),
    task_queue: &TaskQueue,
    ino: u64,
) {
    let inode = match metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        _ => return,
    };
    if inode.kind != FileKind::Directory {
        enqueue_rag_repath_for_ino(metadata, task_queue, ino).await;
        return;
    }
    let truncated = enqueue_rag_repath_for_subtree(metadata, task_queue, ino).await;
    if truncated {
        tracing::warn!(
            ino,
            limit = REPATH_SUBTREE_LIMIT,
            "RAG event worker: subtree of a re-ACLed directory exceeded the file limit; \
             the remainder keeps its old visibility hints until it is next touched"
        );
    }
}

/// Queue a repath for every file below `dir_ino`. Returns whether the
/// subtree was cut at [`REPATH_SUBTREE_LIMIT`]. Prefers the store's single
/// `inode_paths` query (one round trip for the whole subtree, no per-file
/// `get_inode` / `get_full_path`); falls back to the breadth-first walk for
/// backends without a path table.
async fn enqueue_rag_repath_for_subtree(
    metadata: &(dyn MetadataStore + Send + Sync),
    task_queue: &TaskQueue,
    dir_ino: u64,
) -> bool {
    match metadata.list_descendant_files(dir_ino, REPATH_SUBTREE_LIMIT + 1) {
        Ok(Some(descendants)) => {
            let truncated = descendants.len() > REPATH_SUBTREE_LIMIT;
            let mut seen = std::collections::HashSet::new();
            for file in descendants.into_iter().take(REPATH_SUBTREE_LIMIT) {
                let Some(file_uuid) = file.file_uuid else {
                    continue;
                };
                if file.inline || !seen.insert(file_uuid.clone()) {
                    continue;
                }
                let name = file
                    .path
                    .rsplit('/')
                    .next()
                    .unwrap_or_default()
                    .to_string();
                if name.starts_with(".noscan_benchmark") {
                    continue;
                }
                enqueue_rag_repath_task(task_queue, &file_uuid, &name, &file.path).await;
            }
            truncated
        }
        Ok(None) | Err(_) => {
            let (files, truncated) = collect_subtree_files(metadata, dir_ino);
            for child in files {
                enqueue_rag_repath_for_ino(metadata, task_queue, child).await;
            }
            truncated
        }
    }
}

/// Every file inode under `root`, breadth-first, capped at
/// [`REPATH_SUBTREE_LIMIT`]. The bool says whether the cap was hit.
fn collect_subtree_files(
    metadata: &(dyn MetadataStore + Send + Sync),
    root: u64,
) -> (Vec<u64>, bool) {
    let mut files = Vec::new();
    let mut queue = std::collections::VecDeque::from([root]);
    let mut visited = std::collections::HashSet::new();
    while let Some(dir) = queue.pop_front() {
        if !visited.insert(dir) {
            continue;
        }
        let entries = match metadata.readdir(dir) {
            Ok(entries) => entries,
            Err(e) => {
                tracing::warn!(dir, error = %e, "RAG event worker: readdir failed during the repath walk");
                continue;
            }
        };
        for entry in entries {
            match metadata.get_inode(entry.ino) {
                Ok(Some(inode)) if inode.kind == FileKind::Directory => queue.push_back(entry.ino),
                Ok(Some(_)) => {
                    files.push(entry.ino);
                    if files.len() >= REPATH_SUBTREE_LIMIT {
                        return (files, true);
                    }
                }
                _ => {}
            }
        }
    }
    (files, false)
}

/// Queue a name/path refresh for one file. Unlike indexing this runs even
/// when AI processing is off: like `rag_delete`, it only keeps vectors that
/// already exist consistent with the tree.
async fn enqueue_rag_repath_for_ino(
    metadata: &(dyn MetadataStore + Send + Sync),
    task_queue: &TaskQueue,
    ino: u64,
) {
    let inode = match metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        Ok(None) => return,
        Err(e) => {
            tracing::error!(ino, error = %e, "RAG event worker failed to resolve an ino for repath");
            return;
        }
    };
    if inode.kind != FileKind::File || inode.inline_pattern.is_some() {
        return;
    }
    let Some(file_uuid) = inode.file_uuid.clone() else {
        return;
    };
    if inode.name.starts_with(".noscan_benchmark") {
        return;
    }
    let full_path =
        crate::util::get_full_path(metadata, ino).unwrap_or_else(|_| inode.name.clone());
    enqueue_rag_repath_task(task_queue, &file_uuid, &inode.name, &full_path).await;
}

/// The `rag_repath` task itself, for callers that already know the file's
/// uuid, name and current path. One row per file: a repeat lands on the row
/// already queued (or re-runs a running one once).
async fn enqueue_rag_repath_task(task_queue: &TaskQueue, file_uuid: &str, name: &str, path: &str) {
    let task = Task::new(
        TaskKind::RagRepath,
        TaskKind::RagRepath.file_task_id(file_uuid),
        &RagFilePayload {
            uuid: file_uuid.to_string(),
            filename: name.to_string(),
            path: path.to_string(),
            force: false,
        },
    );
    if let Err(e) = task_queue.enqueue(&task).await {
        tracing::error!(
            name,
            uuid = file_uuid,
            error = %e,
            "RAG event worker failed to enqueue rag_repath"
        );
    }
}

async fn enqueue_rag_delete(
    metadata: &(dyn MetadataStore + Send + Sync),
    task_queue: &TaskQueue,
    ino: u64,
    file_uuid: &str,
) {
    // A uuid can be shared by several inodes (hard links). The vectors belong
    // to the content, so they stay as long as any inode still points at it —
    // but the name and path we indexed were the ones that just disappeared,
    // so point them at a surviving link instead of leaving a dangling path.
    if crate::util::uuid_still_referenced(metadata, file_uuid) {
        crate::util::log_event(
            metadata,
            "AI_index",
            "DELETE_SKIPPED",
            "INFO",
            ino,
            Some(file_uuid),
            None,
            "Content still referenced by another inode; RAG vectors kept",
        );
        if let Ok(Some(surviving)) = metadata.get_inode_by_uuid(file_uuid) {
            enqueue_rag_repath_for_ino(metadata, task_queue, surviving.id).await;
        }
        return;
    }
    let task = Task::new(
        TaskKind::RagDelete,
        uuid::Uuid::new_v4().to_string(),
        &RagDeletePayload { uuid: file_uuid.to_string() },
    );
    if let Err(e) = task_queue.enqueue(&task).await {
        tracing::error!(
            uuid = file_uuid,
            error = %e,
            "RAG event worker failed to enqueue rag_delete"
        );
    } else {
        crate::util::log_event(
            metadata,
            "AI_index",
            "DELETE",
            "INFO",
            ino,
            Some(file_uuid),
            None,
            &format!("Queued RAG deletion task for {}", file_uuid),
        );
    }
}

/// `force` re-indexes even when the bytes are the ones last indexed.
async fn enqueue_rag_index_for_ino(
    metadata: &(dyn MetadataStore + Send + Sync),
    task_queue: &TaskQueue,
    ino: u64,
    force: bool,
) {
    let inode = match metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        // Already deleted again (or a race with a rename): nothing to index.
        Ok(None) => return,
        Err(e) => {
            tracing::error!(ino, error = %e, "RAG event worker failed to resolve an ino");
            return;
        }
    };
    let Some(task) = rag_index_task(metadata, &inode, force) else {
        return;
    };
    let file_uuid = inode.file_uuid.clone().unwrap_or_default();
    if let Err(e) = task_queue.enqueue(&task).await {
        tracing::error!(
            name = inode.name,
            uuid = file_uuid,
            error = %e,
            "RAG event worker failed to enqueue rag_index"
        );
    } else {
        crate::util::log_event(
            metadata,
            "AI_index",
            "START",
            "INFO",
            ino,
            Some(&file_uuid),
            Some(&inode.name),
            &format!(
                "Auto-queued RAG index task for {} ({})",
                inode.name, file_uuid
            ),
        );
    }
}

/// The `rag_index` task for `inode`, or `None` when the index does not take
/// the file: not a regular file, inline or without content to fetch, or a
/// benchmark file (they opt out of all background processing). The event
/// path and the reconcile pass both queue through this, so they take the
/// same files (AR-48).
pub(crate) fn rag_index_task(
    metadata: &(dyn MetadataStore + Send + Sync),
    inode: &Inode,
    force: bool,
) -> Option<Task> {
    if inode.kind != FileKind::File || inode.inline_pattern.is_some() || inode.name.starts_with(".noscan_benchmark") {
        return None;
    }
    let uuid = inode.file_uuid.clone()?;
    let path = crate::util::get_full_path(metadata, inode.id).unwrap_or_else(|_| inode.name.clone());
    Some(Task::new(
        TaskKind::RagIndex,
        TaskKind::RagIndex.file_task_id(&uuid),
        &RagFilePayload { uuid, filename: inode.name.clone(), path, force },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extension_decides_reindex_versus_repath() {
        // Same extension (or none on either side): a repath is enough.
        assert_eq!(extension_of("report.PDF"), extension_of("final report.pdf"));
        assert_eq!(extension_of("README"), extension_of("NOTES"));
        // A new extension selects a different ingestion pipeline.
        assert_ne!(extension_of("clip.bin"), extension_of("clip.mp4"));
        assert_ne!(extension_of("notes"), extension_of("notes.md"));
        // Dotfiles have no extension, they are not "gitignore".
        assert_eq!(extension_of(".gitignore"), "");
    }

    /// PA-138: the re-index a new extension asks for is forced, since the
    /// rename left size and mtime as the last run recorded them; a write's
    /// re-index is not.
    #[tokio::test]
    async fn a_rename_to_a_new_extension_forces_the_reindex() {
        let (state, metadata) = crate::api::test_support::test_state_for_workers();
        let inode = crate::api::test_support::make_inode(10, 1, "clip.mp4", FileKind::File, 1000);
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        state.metadata.link_child(1, "clip.mp4", 10).unwrap();
        let queued = |tasks: Vec<Task>| {
            tasks
                .into_iter()
                .find(|task| task.kind == TaskKind::RagIndex)
                .map(|task| task.payload::<RagFilePayload>().unwrap().force)
        };

        enqueue_rag_index_for_ino(metadata.as_ref(), &state.task_queue, 10, false).await;
        let tasks = state.task_queue.list_pending_tasks().await.unwrap();
        assert_eq!(queued(tasks), Some(false));

        handle_rename(metadata.as_ref(), &state.task_queue, 10, "clip.bin", "clip.mp4", true).await;
        let tasks = state.task_queue.list_pending_tasks().await.unwrap();
        assert_eq!(queued(tasks), Some(true));
    }

    /// SR-36: changing a folder's ACL again and again queues one repath per
    /// file, not one per change. A repath already running is run once more,
    /// not queued beside itself.
    #[tokio::test]
    async fn repeated_acl_changes_queue_one_repath_per_file() {
        let (state, metadata) = crate::api::test_support::test_state_for_workers();
        let dir = crate::api::test_support::make_inode(20, 1, "team", FileKind::Directory, 1000);
        state.metadata.save_inode(Arc::new(dir)).unwrap();
        state.metadata.link_child(1, "team", 20).unwrap();
        for (ino, name) in [(21, "a.txt"), (22, "b.txt")] {
            let file = crate::api::test_support::make_inode(ino, 20, name, FileKind::File, 1000);
            state.metadata.save_inode(Arc::new(file)).unwrap();
            state.metadata.link_child(20, name, ino).unwrap();
        }
        let repaths = |tasks: Vec<Task>| {
            let mut ids: Vec<String> = tasks
                .into_iter()
                .filter(|task| task.kind == TaskKind::RagRepath)
                .map(|task| task.id)
                .collect();
            ids.sort();
            ids
        };
        for _ in 0..5 {
            handle_acl_change(metadata.as_ref(), &state.task_queue, 20).await;
        }
        let tasks = state.task_queue.list_pending_tasks().await.unwrap();
        assert_eq!(repaths(tasks), vec!["rag_repath:uuid-21", "rag_repath:uuid-22"]);

        let running = state
            .task_queue
            .claim(&[TaskKind::RagRepath.queue().to_string()], "w", 60)
            .unwrap()
            .unwrap();
        handle_acl_change(metadata.as_ref(), &state.task_queue, 20).await;
        let tasks = state.task_queue.list_pending_tasks().await.unwrap();
        assert_eq!(repaths(tasks).len(), 2);
        assert!(state.task_queue.complete(&running.id).unwrap(), "the running repath runs once more");
    }
}
