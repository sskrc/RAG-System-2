use crate::common::event::FsEvent;
use crate::common::inode::FileKind;
use crate::common::metadata::MetadataStore;
use crate::workers::task_queue::{Task, TaskQueue};
use std::sync::Arc;
use tokio::sync::{broadcast, mpsc};

/// Deep enough that a bulk import burst (mass upload, recursive copy) queues
/// here instead of lagging the broadcast channel and dropping events.
const RAG_EVENT_QUEUE_CAPACITY: usize = 8192;

enum RagWorkItem {
    /// Index (or re-index) the file behind this inode.
    Upsert(u64),
    /// Drop every vector stored for this file uuid (the inode is gone).
    Delete { ino: u64, file_uuid: String },
}

/// Single entry point for RAG index maintenance: every code path that
/// materializes, rewrites, renames, or deletes file content only has to emit
/// the matching `FsEvent` — this worker turns those events into durable
/// `rag_index` / `rag_delete` tasks. `Renamed` re-indexes only when the NAME
/// changed (filename is embedded in the vectors); a move to another
/// directory with the same name is skipped, so directory renames/moves still
/// leave stale `path` metadata in Qdrant — re-indexing whole subtrees would
/// re-run the full GPU pipeline (whisper / frame captions are not reused).
pub async fn start_rag_event_worker(
    metadata: Arc<dyn MetadataStore + Send + Sync>,
    task_queue: Arc<TaskQueue>,
    mut event_rx: broadcast::Receiver<FsEvent>,
    ai_processing_enabled: bool,
) {
    println!(
        "RAG event worker started, listening for FsEvents (indexing {})...",
        if ai_processing_enabled {
            "enabled"
        } else {
            "disabled; deletions still cleaned up"
        }
    );
    let (queue_tx, mut queue_rx) = mpsc::channel::<RagWorkItem>(RAG_EVENT_QUEUE_CAPACITY);

    let dispatcher = tokio::spawn(async move {
        loop {
            let item = match event_rx.recv().await {
                Ok(FsEvent::FileCreated { ino, .. }) | Ok(FsEvent::FileModified { ino, .. }) => {
                    // Indexing is opt-in, but stale-vector cleanup below is not.
                    if !ai_processing_enabled {
                        continue;
                    }
                    RagWorkItem::Upsert(ino)
                }
                Ok(FsEvent::Renamed {
                    ino,
                    old_name,
                    new_name,
                    ..
                }) => {
                    // Only the filename affects the embedded text; same-name
                    // moves would re-run the GPU pipeline for nothing.
                    if !ai_processing_enabled || old_name == new_name {
                        continue;
                    }
                    RagWorkItem::Upsert(ino)
                }
                Ok(FsEvent::FileDeleted {
                    ino,
                    file_uuid: Some(file_uuid),
                    ..
                }) => RagWorkItem::Delete { ino, file_uuid },
                Ok(_) => continue,
                Err(broadcast::error::RecvError::Lagged(missed)) => {
                    eprintln!(
                        "RAG event worker lagged behind the event bus; {} events dropped \
                         (affected files stay stale until their next modification)",
                        missed
                    );
                    continue;
                }
                Err(broadcast::error::RecvError::Closed) => break,
            };
            if queue_tx.send(item).await.is_err() {
                break;
            }
        }
    });

    while let Some(item) = queue_rx.recv().await {
        match item {
            RagWorkItem::Upsert(ino) => {
                enqueue_rag_index_for_ino(metadata.as_ref(), &task_queue, ino).await;
            }
            RagWorkItem::Delete { ino, file_uuid } => {
                enqueue_rag_delete(metadata.as_ref(), &task_queue, ino, &file_uuid).await;
            }
        }
    }

    if let Err(e) = dispatcher.await {
        eprintln!("RAG event dispatcher failed: {}", e);
    }
}

async fn enqueue_rag_delete(
    metadata: &(dyn MetadataStore + Send + Sync),
    task_queue: &TaskQueue,
    ino: u64,
    file_uuid: &str,
) {
    // A uuid can be shared by several inodes (hard links; content-addressed
    // dedup if it is ever enabled). The vectors belong to the content, so
    // they stay as long as any inode still points at it. The surviving
    // file keeps whatever `path` payload was indexed — the same trade-off
    // as same-name moves (see the module doc).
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
        return;
    }
    let task = Task {
        id: uuid::Uuid::new_v4().to_string(),
        task_type: "rag_delete".to_string(),
        payload: serde_json::json!({ "uuid": file_uuid }),
    };
    if let Err(e) = task_queue.enqueue(&task).await {
        eprintln!(
            "RAG event worker: failed to enqueue rag_delete for {}: {}",
            file_uuid, e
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

async fn enqueue_rag_index_for_ino(
    metadata: &(dyn MetadataStore + Send + Sync),
    task_queue: &TaskQueue,
    ino: u64,
) {
    let inode = match metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        // Already deleted again (or a race with a rename): nothing to index.
        Ok(None) => return,
        Err(e) => {
            eprintln!("RAG event worker: failed to resolve ino {}: {}", ino, e);
            return;
        }
    };
    if inode.kind != FileKind::File || inode.inline_pattern.is_some() {
        return;
    }
    // Inline / uuid-less inodes have no fetchable content; benchmark files
    // opt out of all background processing.
    let Some(file_uuid) = inode.file_uuid.clone() else {
        return;
    };
    if inode.name.starts_with(".noscan_benchmark") {
        return;
    }

    let full_path =
        crate::util::get_full_path(metadata, ino).unwrap_or_else(|_| inode.name.clone());
    let task = Task {
        id: uuid::Uuid::new_v4().to_string(),
        task_type: "rag_index".to_string(),
        payload: serde_json::json!({
            "uuid": file_uuid,
            "filename": inode.name,
            "path": full_path
        }),
    };
    if let Err(e) = task_queue.enqueue(&task).await {
        eprintln!(
            "RAG event worker: failed to enqueue rag_index for {} ({}): {}",
            inode.name, file_uuid, e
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
