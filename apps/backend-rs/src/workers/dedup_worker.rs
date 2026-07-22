use crate::common::dedup::DedupStatsStore;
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
) {
    thread::spawn(move || {
        while let Ok(ino) = receiver.recv() {
            if let Err(e) = process_dedup(ino, &metadata, &storage, &stats, secure_verify) {
                crate::util::log_structured_error(
                    metadata.as_ref(),
                    ino,
                    None,
                    None,
                    &format!("Dedup error: {}", e),
                );
            }
        }
    });
}

fn process_dedup(
    ino: u64,
    metadata: &Arc<dyn MetadataStore>,
    storage: &Storage,
    stats: &Arc<dyn DedupStatsStore>,
    secure_verify: bool,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    // 1. Get Inode
    let inode_arc = match metadata.get_inode(ino)? {
        Some(i) => i,
        None => return Ok(()), // Deleted
    };
    let mut inode = (*inode_arc).clone();

    if inode.inline_pattern.is_some() {
        return Ok(()); // Already optimized
    }

    if inode.size == 0 {
        return Ok(());
    }

    let uuid = match &inode.file_uuid {
        Some(u) => u.clone(),
        None => return Ok(()), // No data?
    };

    // 2. Read Data & Calculate Hash
    // Note: This reads the whole file. For huge files, we might want chunking or limit?
    // For now, simple read.
    let path = match storage.get_read_path(&uuid) {
        Some(p) => p,
        None => return Ok(()),
    };

    let data = std::fs::read(&path)?;
    let hash = sha256::digest(&data);

    // 3. CAS Check
    if let Some(existing_uuid) = metadata.get_cas_uuid(&hash)? {
        if existing_uuid == uuid {
            // Already deduplicated or same file registered
            return Ok(());
        }

        // --- SAFETY CHECKS ---
        let existing_path = storage.get_read_path(&existing_uuid);
        if existing_path.is_none() {
            // Existing file missing? Should not happen if ref count > 0.
            // Treat as new content (overwrite CAS).
            metadata.set_cas_uuid(hash.clone(), uuid.clone())?;
            metadata.increment_ref_count(&uuid)?;
            inode.content_hash = Some(hash);
            metadata.save_inode(Arc::new(inode))?;
            return Ok(());
        }
        let existing_path = existing_path.unwrap();

        // A. Size Check (Always)
        let existing_size = std::fs::metadata(&existing_path)?.len();
        if existing_size != data.len() as u64 {
            crate::util::log_structured_error(
                metadata.as_ref(),
                ino,
                Some(&existing_uuid),
                Some(&existing_path.to_string_lossy()),
                "Dedup Collision Detected (Size Mismatch)",
            );
            return Ok(()); // ABORT DEDUP
        }

        // B. Secure Verify (Optional)
        if secure_verify {
            let existing_data = std::fs::read(&existing_path)?;
            if existing_data != data {
                crate::util::log_structured_error(
                    metadata.as_ref(),
                    ino,
                    Some(&existing_uuid),
                    Some(&existing_path.to_string_lossy()),
                    "Dedup Collision Detected (Content Mismatch)",
                );
                return Ok(()); // ABORT DEDUP
            }
        }
        // ---------------------

        // DUPLICATE FOUND!
        // Switch to existing_uuid
        let _old_uuid = uuid.clone();
        inode.file_uuid = Some(existing_uuid.clone());
        // Simple hash check for debug/metadata
        inode.content_hash = Some(hash.clone());

        metadata.save_inode(Arc::new(inode))?;

        // Increment ref count for existing
        metadata.increment_ref_count(&existing_uuid)?;

        // Remove old file (all instances)
        storage.delete_physical_file(&uuid);

        // Record Stats
        stats.record_dedup(data.len() as u64, &format!("/inode_{}", ino), "dedup")?;
    } else {
        // New Unique Content
        // Register it
        metadata.set_cas_uuid(hash.clone(), uuid.clone())?;
        metadata.increment_ref_count(&uuid)?;

        // Update inode with hash
        inode.content_hash = Some(hash);
        metadata.save_inode(Arc::new(inode))?;
    }

    Ok(())
}
