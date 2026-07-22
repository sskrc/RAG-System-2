use crate::common::metadata::MetadataStore;
use crate::storage::Storage;
use std::fs;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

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
    let last_hash = metadata.get_system_param("rebuild_last_hash")?;

    let blocks = metadata.get_cas_blocks(last_hash.clone(), 10)?;
    if blocks.is_empty() {
        if last_hash.is_some() {
            println!("Rebuild worker reached the end of hash list. Resetting for next full scan.");
            metadata.set_system_param("rebuild_last_hash".to_string(), "".to_string())?;
            // Clear it
            // We use empty string or None? set_system_param takes String.
            // Let's use a special value or just handle it.
            // Actually, SqliteMetadataStore::get_cas_blocks handles None.
            // But set_system_param protocol might need a way to delete or set to empty.
        }
        return Ok(false);
    }

    println!(
        "Rebuild iteration: processing {} blocks starting after {:?}",
        blocks.len(),
        last_hash
    );

    for (_hash, uuid) in &blocks {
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

    if let Some((last, _)) = blocks.last() {
        metadata.set_system_param("rebuild_last_hash".to_string(), last.clone())?;
    }

    Ok(true)
}
