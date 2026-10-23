//! Makes the videos' storyboards (`services::storyboards`) as the files are
//! written: a follower of the event bus, like the thumbnail worker. One
//! storyboard at a time; each is one ffmpeg pass at the media gate's
//! `Storyboard` class, behind the thumbnails and previews a viewer waits for.
//!
//! The videos that were there before the worker (or that the bus dropped)
//! are found by the tree walk: the worker asks for one at its start, and the
//! walk queues every video without a storyboard of its current content.

use crate::common::event::FsEvent;
use crate::services::storyboards;
use crate::storage::Storage;
use std::sync::Arc;

/// What the worker is asked to do.
enum StoryboardWork {
    /// Make the inode's storyboard, unless one of its content is there.
    Make(u64),
    /// The content `uuid` lost a name: drop its storyboard once no inode
    /// (hard link) refers to it any more.
    Forget(String),
}

/// The inode an event may have given new content, or a video's extension.
/// A modification names no file; whether it is a video is looked at when
/// the work is taken.
fn ino_to_make(event: &FsEvent) -> Option<u64> {
    match event {
        FsEvent::FileCreated { ino, name, .. } => storyboards::may_be_video(name).then_some(*ino),
        FsEvent::FileModified { ino, .. } => Some(*ino),
        FsEvent::Renamed { ino, new_name, .. } => storyboards::may_be_video(new_name).then_some(*ino),
        _ => None,
    }
}

pub async fn start_storyboard_worker(app: Arc<crate::services::context::AppContext>) {
    tracing::info!("storyboard worker started, listening for FsEvents");
    let (work_tx, mut work_rx) = crate::workers::fs_subscriber::queue::<StoryboardWork>();
    crate::workers::fs_subscriber::relay(
        &app.event_tx,
        app.catch_ups.clone(),
        |catch_ups| &catch_ups.storyboards,
        work_tx.clone(),
        |event| match &event {
            FsEvent::FileDeleted { file_uuid: Some(uuid), .. } => Some(StoryboardWork::Forget(uuid.clone())),
            _ => ino_to_make(&event).map(StoryboardWork::Make),
        },
    );
    app.catch_ups.tree.register(Arc::new(StoryboardRecovery { storage: app.storage.clone(), queue: work_tx }));
    // The videos from before: one walk at the start.
    app.catch_ups.storyboards.request();

    let ops = app.ops_log();
    while let Some(work) = work_rx.recv().await {
        match work {
            StoryboardWork::Make(ino) => {
                let inode = match app.metadata.get_inode(ino) {
                    Ok(Some(inode)) => inode,
                    Ok(None) => continue,
                    Err(error) => {
                        ops.file_failure("storyboard", ino, &error.to_string());
                        continue;
                    }
                };
                if let Err(error) = storyboards::make(&app.storage, &app.files, &inode).await {
                    ops.file_failure("storyboard", ino, &error.to_string());
                }
            }
            StoryboardWork::Forget(uuid) => {
                if !app.metadata.uuid_is_named(&uuid) {
                    storyboards::forget(&app.storage, &uuid).await;
                }
            }
        }
    }
}

/// The worker's part of the tree walk.
struct StoryboardRecovery {
    storage: Storage,
    queue: tokio::sync::mpsc::Sender<StoryboardWork>,
}

impl crate::common::catch_up::TreeRecovery for StoryboardRecovery {
    fn name(&self) -> &'static str {
        "storyboard worker"
    }

    fn catch_up<'a>(&self, catch_ups: &'a crate::common::catch_up::CatchUps) -> &'a crate::common::catch_up::CatchUp {
        &catch_ups.storyboards
    }

    fn begin(&self) -> Option<Box<dyn crate::common::catch_up::TreeWalk>> {
        Some(Box::new(StoryboardWalk { storage: self.storage.clone(), queue: self.queue.clone(), found: Vec::new() }))
    }
}

/// The videos of a walk without a storyboard of their content.
struct StoryboardWalk {
    storage: Storage,
    queue: tokio::sync::mpsc::Sender<StoryboardWork>,
    found: Vec<u64>,
}

#[async_trait::async_trait]
impl crate::common::catch_up::TreeWalk for StoryboardWalk {
    fn file(&mut self, inode: &crate::common::inode::Inode) {
        if storyboards::needs_storyboard(&self.storage, inode) {
            self.found.push(inode.id);
        }
    }

    async fn finish(self: Box<Self>, _complete: bool) {
        tracing::info!(items = self.found.len(), "storyboards: the tree walk queued the videos without one");
        for ino in self.found {
            if self.queue.send(StoryboardWork::Make(ino)).await.is_err() {
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_and_video_names_ask_for_a_storyboard() {
        let created = FsEvent::FileCreated { ino: 5, parent_ino: 1, name: "clip.mkv".to_string() };
        assert_eq!(ino_to_make(&created), Some(5));
        let text = FsEvent::FileCreated { ino: 6, parent_ino: 1, name: "notes.txt".to_string() };
        assert_eq!(ino_to_make(&text), None);
        let renamed = FsEvent::Renamed {
            ino: 7,
            old_parent_ino: 1,
            new_parent_ino: 1,
            old_name: "clip.crdownload".to_string(),
            new_name: "clip.mp4".to_string(),
        };
        assert_eq!(ino_to_make(&renamed), Some(7), "a download gets its video name last");
    }
}
