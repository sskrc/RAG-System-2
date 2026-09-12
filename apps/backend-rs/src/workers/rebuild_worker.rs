use crate::common::metadata::MetadataStore;
use crate::storage::Storage;
use std::fs;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

/// NOTE: not started by `main.rs` today (no caller); kept compiling so the
/// mirror rebuild can be wired up once FUSE writes fan out to every mirror.
pub fn start_rebuild_worker(metadata: Arc<dyn MetadataStore + Send + Sync>, storage: Storage) {
    thread::spawn(move || {
        println!("Background Rebuild Worker started.");
        loop {
            match rebuild_iteration(&metadata, &storage) {
                Ok(has_more) => {
                    if !has_more {
                        // All synced, wait longer
                        thread::sleep(Duration::from_secs(60));
                    } else {
                        // Continue soon
                        thread::sleep(Duration::from_millis(100));
                    }
                }
                Err(e) => {
                    crate::util::log_structured_error(
                        metadata.as_ref(),
                        0,
                        None,
                        None,
                        &format!("Background rebuild error: {}", e),
                    );
                    thread::sleep(Duration::from_secs(10));
                }
            }
        }
    });
}

fn rebuild_iteration(
    metadata: &Arc<dyn MetadataStore + Send + Sync>,
    storage: &Storage,
) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
    // Walk every blob in id order, a page at a time; the cursor survives
    // restarts in system_kv and wraps around when the end is reached.
    let last_blob = metadata
        .get_system_param("rebuild_last_blob")?
        .filter(|v| !v.is_empty());

    let blobs = metadata.list_blob_ids(last_blob.clone(), 10)?;
    if blobs.is_empty() {
        if last_blob.is_some() {
            println!("Rebuild worker reached the end of the blob list. Resetting for next full scan.");
            metadata.set_system_param("rebuild_last_blob".to_string(), "".to_string())?;
        }
        return Ok(false);
    }

    println!(
        "Rebuild iteration: processing {} blobs starting after {:?}",
        blobs.len(),
        last_blob
    );

    for uuid in &blobs {
        let existing_paths = storage.get_existing_paths(uuid);
        if existing_paths.is_empty() {
            continue;
        }

        let target_paths = storage.get_mirrors_for_uuid(uuid);

        for target in target_paths {
            if !target.exists() {
                let source = &existing_paths[0];
                println!("Rebuilding missing mirror: {:?} -> {:?}", source, target);

                if let Some(parent) = target.parent() {
                    let _ = fs::create_dir_all(parent);
                }

                if let Err(e) = fs::copy(source, &target) {
                    crate::util::log_structured_error(
                        metadata.as_ref(),
                        0,
                        Some(uuid),
                        Some(&target.to_string_lossy()),
                        &format!("Failed to copy during rebuild: {}", e),
                    );
                }
            }
        }
    }

    if let Some(last) = blobs.last() {
        metadata.set_system_param("rebuild_last_blob".to_string(), last.clone())?;
    }

    Ok(true)
}
