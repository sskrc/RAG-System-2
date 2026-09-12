//! Content-addressed deduplication worker.
//!
//! NOTE: `start_dedup_worker` currently has no caller — `VirtualFS` feeds its
//! `dedup_sender` into a recursive-size warm-up thread instead (see
//! `VirtualFS::new`). Wiring it up requires copy-on-write for shared blobs
//! first (docs/problem/vfs-fsevent-audit.md, B-3); the fixes below make the
//! worker safe to enable when that lands.

use crate::common::dedup::DedupStatsStore;
use crate::common::event::FsEvent;
use crate::common::metadata::MetadataStore;
use crate::storage::Storage;
use std::sync::mpsc::Receiver;
use std::sync::Arc;
use std::thread;

pub fn start_dedup_worker(
    receiver: Receiver<u64>,
    metadata: Arc<dyn MetadataStore>,
    storage: Storage,
    stats: Arc<dyn DedupStatsStore>,
    secure_verify: bool,
    event_tx: tokio::sync::broadcast::Sender<FsEvent>,
) {
    thread::spawn(move || {
        while let Ok(ino) = receiver.recv() {
            match process_dedup(ino, &metadata, &storage, &stats, secure_verify) {
                Ok(DedupOutcome::Relinked { parent_ino }) => {
                    // The inode now points at a different blob than the one
                    // the release-time FileModified was indexed under: make
                    // every subscriber (RAG, thumbnails, photo) re-resolve
                    // the uuid instead of leaving them on the deleted one.
                    let _ = event_tx.send(FsEvent::FileModified { ino, parent_ino });
                }
                Ok(DedupOutcome::Unchanged) => {}
                Err(e) => {
                    crate::util::log_structured_error(
                        metadata.as_ref(),
                        ino,
                        None,
                        None,
                        &format!("Dedup error: {}", e),
                    );
                }
            }
        }
    });
}

enum DedupOutcome {
    /// `file_uuid` was switched to an existing blob.
    Relinked { parent_ino: u64 },
    Unchanged,
}

/// `increment_ref_count` is the registration of a blob under a hash; it must
/// happen once per blob, not once per rewrite. `save_inode` creates blob rows
/// with `ref_count = 0`, so a rewritten file (new hash, same uuid) would
/// otherwise climb to 2 with a single inode and never be physically deleted.
fn register_unique_blob(
    metadata: &Arc<dyn MetadataStore>,
    hash: &str,
    uuid: &str,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    metadata.set_cas_uuid(hash.to_string(), uuid.to_string())?;
    if metadata.get_ref_count(uuid)? == 0 {
        metadata.increment_ref_count(uuid)?;
    }
    Ok(())
}

fn process_dedup(
    ino: u64,
    metadata: &Arc<dyn MetadataStore>,
    storage: &Storage,
    stats: &Arc<dyn DedupStatsStore>,
    secure_verify: bool,
) -> Result<DedupOutcome, Box<dyn std::error::Error + Send + Sync>> {
    // 1. Get Inode
    let inode_arc = match metadata.get_inode(ino)? {
        Some(i) => i,
        None => return Ok(DedupOutcome::Unchanged), // Deleted
    };
    let mut inode = (*inode_arc).clone();

    if inode.inline_pattern.is_some() {
        return Ok(DedupOutcome::Unchanged); // Already optimized
    }

    if inode.size == 0 {
        return Ok(DedupOutcome::Unchanged);
    }

    let uuid = match &inode.file_uuid {
        Some(u) => u.clone(),
        None => return Ok(DedupOutcome::Unchanged), // No data?
    };

    // 2. Hash the content. Streamed in 1 MiB chunks so multi-GB media files are
    // never pulled into memory just to be fingerprinted.
    let path = match storage.get_read_path(&uuid) {
        Some(p) => p,
        None => return Ok(DedupOutcome::Unchanged),
    };

    let data_len = std::fs::metadata(&path)?.len();
    let hash = crate::common::util::sha256_file_hex(&path)?;

    // 3. CAS Check
    if let Some(existing_uuid) = metadata.get_cas_uuid(&hash)? {
        if existing_uuid == uuid {
            // Already deduplicated or same file registered
            return Ok(DedupOutcome::Unchanged);
        }

        // --- SAFETY CHECKS ---
        let existing_path = storage.get_read_path(&existing_uuid);
        if existing_path.is_none() {
            // Existing file missing? Should not happen if ref count > 0.
            // Treat as new content (overwrite CAS).
            register_unique_blob(metadata, &hash, &uuid)?;
            inode.content_hash = Some(hash);
            metadata.save_inode(Arc::new(inode))?;
            return Ok(DedupOutcome::Unchanged);
        }
        let existing_path = existing_path.unwrap();

        // A. Size Check (Always)
        let existing_size = std::fs::metadata(&existing_path)?.len();
        if existing_size != data_len {
            crate::util::log_structured_error(
                metadata.as_ref(),
                ino,
                Some(&existing_uuid),
                Some(&existing_path.to_string_lossy()),
                "Dedup Collision Detected (Size Mismatch)",
            );
            return Ok(DedupOutcome::Unchanged); // ABORT DEDUP
        }

        // B. Secure Verify (Optional)
        if secure_verify {
            if !crate::common::util::files_identical(&existing_path, &path)? {
                crate::util::log_structured_error(
                    metadata.as_ref(),
                    ino,
                    Some(&existing_uuid),
                    Some(&existing_path.to_string_lossy()),
                    "Dedup Collision Detected (Content Mismatch)",
                );
                return Ok(DedupOutcome::Unchanged); // ABORT DEDUP
            }
        }
        // ---------------------

        // DUPLICATE FOUND!
        // Switch to existing_uuid
        let parent_ino = inode.parent_id;
        inode.file_uuid = Some(existing_uuid.clone());
        // Simple hash check for debug/metadata
        inode.content_hash = Some(hash.clone());

        metadata.save_inode(Arc::new(inode))?;

        // Increment ref count for existing
        metadata.increment_ref_count(&existing_uuid)?;

        // Remove old file (all instances)
        storage.delete_physical_file(&uuid);

        // Record Stats
        stats.record_dedup(data_len, &format!("/inode_{}", ino), "dedup")?;
        Ok(DedupOutcome::Relinked { parent_ino })
    } else {
        // New Unique Content: register it (once per blob)
        register_unique_blob(metadata, &hash, &uuid)?;

        // Update inode with hash
        inode.content_hash = Some(hash);
        metadata.save_inode(Arc::new(inode))?;
        Ok(DedupOutcome::Unchanged)
    }
}
