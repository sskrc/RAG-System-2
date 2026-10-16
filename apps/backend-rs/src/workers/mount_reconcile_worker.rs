//! The background walk of the host folders the settings mount
//! (architecture-review-2026-10-16.md 段 S13d).
//!
//! A folder is compared with the host when it is listed; what changes where
//! nobody looks (a file written by a host user, a folder made by a sync
//! tool) is found by this walk, which compares every folder of each mount in
//! turn. The inodes whose names the host took away, and that were not found
//! under another name meanwhile, go here too.

use crate::common::inode::FileKind;
use crate::fsops::reconcile::VANISHED_GRACE;
use crate::fsops::FileOps;
use crate::storage::tree::MountKind;
use std::sync::Arc;
use std::time::Duration;

/// How often the inodes waiting to be found are looked at.
const SETTLE_INTERVAL: Duration = Duration::from_secs(15);
/// How long after one walk of the mounts the next starts.
const WALK_INTERVAL: Duration = Duration::from_secs(10 * 60);
/// The pause between two folders of a walk, so that a large mount does not
/// hold the database's writer.
const FOLDER_PAUSE: Duration = Duration::from_millis(20);

pub async fn start_mount_reconcile_worker(files: Arc<FileOps>) {
    tracing::info!("mount reconcile worker started");
    {
        let files = files.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(SETTLE_INTERVAL).await;
                let files = files.clone();
                let removed = tokio::task::spawn_blocking(move || files.settle_vanished(VANISHED_GRACE)).await.unwrap_or(0);
                if removed > 0 {
                    tracing::info!(removed, "entries the host deleted went from the tree");
                }
            }
        });
    }
    loop {
        walk_mounts(&files).await;
        tokio::time::sleep(WALK_INTERVAL).await;
    }
}

/// Compare every folder of every attached host folder's mount with the host,
/// the shallow ones first.
async fn walk_mounts(files: &Arc<FileOps>) {
    let mounts = match files.sources().tree().list_mounts() {
        Ok(mounts) => mounts,
        Err(error) => {
            tracing::warn!(%error, "the mounts could not be listed for the walk");
            return;
        }
    };
    for mount in mounts.into_iter().filter(|mount| mount.kind == MountKind::LocalDir && mount.attached) {
        if files.sources().local_mount(mount.id).is_none() {
            continue;
        }
        let mut pending = vec![mount.root_ino];
        let mut folders = 0usize;
        while let Some(ino) = pending.pop() {
            let files = files.clone();
            let children = tokio::task::spawn_blocking(move || {
                let tree = files.sources().tree();
                let folder = tree.get_inode(ino).ok().flatten()?;
                if let Err(error) = files.reconcile_folder(&folder) {
                    tracing::debug!(ino, %error, "a mount's folder could not be compared with its host");
                }
                Some(
                    tree.get_children_metadata(ino)
                        .unwrap_or_default()
                        .into_iter()
                        .filter(|child| child.kind == FileKind::Directory)
                        .map(|child| child.id)
                        .collect::<Vec<_>>(),
                )
            })
            .await
            .ok()
            .flatten()
            .unwrap_or_default();
            pending.extend(children);
            folders += 1;
            tokio::time::sleep(FOLDER_PAUSE).await;
        }
        tracing::debug!(mount = mount.config_id, folders, "a mount's folders were compared with its host");
    }
}
