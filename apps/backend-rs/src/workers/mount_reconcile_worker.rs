//! The background walk of the external mounts the settings name
//! (architecture-review-2026-10-16.md 段 S13d・S14).
//!
//! A folder is compared with its source when it is listed; what changes
//! where nobody looks (a file written by a host user, a folder made by a
//! sync tool, a file someone put on the Drive) is found here. A host folder
//! is walked whole every few minutes. A Google Drive says what changed
//! through its change feed, followed every minute, and is walked whole when
//! the feed starts and then rarely, in case the feed missed something. The
//! inodes whose names the source took away, and that were not found under
//! another name meanwhile, go here too.

use crate::common::inode::FileKind;
use crate::fsops::reconcile::{Followed, VANISHED_GRACE};
use crate::fsops::FileOps;
use crate::storage::sources::MountSource;
use crate::storage::tree::MountRow;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// How often the inodes waiting to be found are looked at.
const SETTLE_INTERVAL: Duration = Duration::from_secs(15);
/// How often a Drive's change feed is read, and the mounts looked at.
const TICK: Duration = Duration::from_secs(60);
/// How long after one walk of a host folder the next starts.
const HOST_WALK_INTERVAL: Duration = Duration::from_secs(10 * 60);
/// How long after one walk of a Drive the next starts: the feed says what
/// changed, and a walk asks Drive once per folder.
const DRIVE_WALK_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);
/// The pause between two folders of a walk, so that a large mount does not
/// hold the database's writer (nor Drive's request budget).
const FOLDER_PAUSE: Duration = Duration::from_millis(20);

pub async fn start_mount_reconcile_worker(app: Arc<crate::services::context::AppContext>) {
    let files = app.files.clone();
    tracing::info!("mount reconcile worker started");
    {
        let files = files.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(SETTLE_INTERVAL).await;
                let files = files.clone();
                let removed = tokio::task::spawn_blocking(move || files.settle_vanished(VANISHED_GRACE)).await.unwrap_or(0);
                if removed > 0 {
                    tracing::info!(removed, "entries their source deleted went from the tree");
                }
            }
        });
    }
    // When each mount was last walked whole.
    let mut walked: HashMap<u64, Instant> = HashMap::new();
    loop {
        let mounts = match files.sources().tree().list_mounts() {
            Ok(mounts) => mounts,
            Err(error) => {
                tracing::warn!(%error, "the mounts could not be listed for the walk");
                tokio::time::sleep(TICK).await;
                continue;
            }
        };
        for mount in mounts.into_iter().filter(|mount| mount.attached) {
            let Some(attached) = files.sources().mount(mount.id) else {
                continue;
            };
            let interval = match attached.source {
                MountSource::Local(_) => HOST_WALK_INTERVAL,
                MountSource::Drive(_) => {
                    let follower = files.clone();
                    let id = mount.id;
                    match tokio::task::spawn_blocking(move || follower.follow_drive_changes(id)).await {
                        Ok(Ok(Followed::Started)) => {
                            walked.remove(&mount.id);
                        }
                        // A feed that was already running brought in what
                        // changed while the server was down: no walk now.
                        Ok(Ok(Followed::Changes(count))) => {
                            walked.entry(mount.id).or_insert_with(Instant::now);
                            if count > 0 {
                                tracing::debug!(mount = mount.config_id, count, "Drive changes followed");
                            }
                        }
                        Ok(Err(error)) => tracing::warn!(mount = mount.config_id, %error, "the Drive change feed could not be read"),
                        Err(error) => tracing::warn!(mount = mount.config_id, %error, "the Drive change feed task failed"),
                    }
                    DRIVE_WALK_INTERVAL
                }
            };
            if walked.get(&mount.id).is_none_or(|at| at.elapsed() >= interval) {
                walk_mount(&files, &mount).await;
                walked.insert(mount.id, Instant::now());
            }
        }
        tokio::time::sleep(TICK).await;
    }
}

/// Compare every folder of `mount` with its source, the shallow ones first.
async fn walk_mount(files: &Arc<FileOps>, mount: &MountRow) {
    let mut pending = vec![mount.root_ino];
    let mut folders = 0usize;
    while let Some(ino) = pending.pop() {
        let files = files.clone();
        let children = tokio::task::spawn_blocking(move || {
            let tree = files.sources().tree();
            let folder = tree.get_inode(ino).ok().flatten()?;
            if let Err(error) = files.reconcile_folder(&folder) {
                tracing::debug!(ino, %error, "a mount's folder could not be compared with its source");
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
    tracing::debug!(mount = mount.config_id, folders, "a mount's folders were compared with its source");
}
