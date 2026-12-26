//! What each signed-in user hears of the tree's changes, judged once for all
//! of their screens (`GET /api/fs/events`, `system::stream_events`).
//!
//! Each open screen used to judge every event for itself, on an async thread:
//! an upload of a thousand files asked the database a thousand times for each
//! tab (project-review-fixes-2026-12-26.md). A feed here is one listener of the
//! bus for one user: it judges what came, in order, on a blocking thread, and
//! passes on what the user may see to all of the user's screens. What the user
//! may see is asked anew for every batch and never kept past it, so a change of
//! permissions holds from the next event on.

use crate::common::event::FsEvent;
use crate::services::context::AppContext;
use axum::response::sse::Event;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use tokio::sync::broadcast::{self, error::RecvError, error::TryRecvError};

/// How many events are judged together, where a burst has them waiting.
const BATCH: usize = 256;

/// How many judged events a slow screen may be behind before it is told to
/// read its folder again; as many as the bus itself holds.
const BEHIND: usize = 1024;

/// The feeds running now, by user.
#[derive(Clone, Default)]
pub struct TreeFeeds(Arc<Mutex<HashMap<u32, broadcast::Sender<Event>>>>);

impl TreeFeeds {
    /// What `uid` hears from now on. The first screen of a user starts the
    /// feed; the others join it.
    pub fn subscribe(&self, app: &Arc<AppContext>, uid: u32) -> broadcast::Receiver<Event> {
        let mut feeds = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(feed) = feeds.get(&uid) {
            return feed.subscribe();
        }
        let (feed, heard) = broadcast::channel(BEHIND);
        feeds.insert(uid, feed.clone());
        tokio::spawn(self.clone().run(Arc::downgrade(app), uid, app.event_tx.subscribe(), feed));
        heard
    }

    /// The feed of `uid`, until the bus closes or an event finds no screen
    /// left. The feed holds the state only while it judges.
    async fn run(self, app: Weak<AppContext>, uid: u32, mut bus: broadcast::Receiver<FsEvent>, feed: broadcast::Sender<Event>) {
        loop {
            let first = match bus.recv().await {
                Ok(event) => Some(event),
                Err(RecvError::Lagged(_)) => None,
                Err(RecvError::Closed) => break,
            };
            if self.ended_without_screens(uid, &feed) {
                return;
            }
            // `None` in the batch: some were lost there.
            let mut batch = vec![first];
            while batch.len() < BATCH {
                match bus.try_recv() {
                    Ok(event) => batch.push(Some(event)),
                    Err(TryRecvError::Lagged(_)) => batch.push(None),
                    Err(TryRecvError::Empty | TryRecvError::Closed) => break,
                }
            }
            // These have streams of their own.
            batch.retain(|event| !matches!(event, Some(FsEvent::SummaryUpdate { .. } | FsEvent::PhotoUpdate { .. })));
            if batch.is_empty() {
                continue;
            }
            let Some(app) = app.upgrade() else { break };
            let judged = tokio::task::spawn_blocking(move || {
                let mut seen = HashMap::new();
                batch
                    .into_iter()
                    .filter_map(|event| match event {
                        Some(event) => Event::default().json_data(super::system::fs_event_for_viewer(&app, uid, &event, &mut seen)?).ok(),
                        None => Some(super::util::resync_event()),
                    })
                    .collect::<Vec<_>>()
            })
            .await
            .unwrap_or_else(|error| {
                tracing::error!(source = "API", %error, "the tree's events could not be judged for a user's screens");
                vec![super::util::resync_event()]
            });
            for event in judged {
                // No one listening: the next event ends the feed.
                let _ = feed.send(event);
            }
        }
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).remove(&uid);
    }

    /// Takes the feed out when none of the user's screens listen to it. Under
    /// the lock [`Self::subscribe`] joins it under, so no screen joins a feed
    /// that ends.
    fn ended_without_screens(&self, uid: u32, feed: &broadcast::Sender<Event>) -> bool {
        let mut feeds = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let ended = feed.receiver_count() == 0;
        if ended {
            feeds.remove(&uid);
        }
        ended
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::api::ApiState;
    use crate::common::inode::{Acl, FileKind, Permission};
    use crate::common::metadata::{InodeUpdate, ROOT_INODE};

    const READER: u32 = 10000;

    /// Two files of another user's (2 and 3) that everyone may read.
    fn state_with_shared_files() -> Arc<ApiState> {
        let state = test_state();
        for (id, name) in [(2u64, "readme.txt"), (3, "notes.txt")] {
            let mut inode = make_inode(id, ROOT_INODE, name, FileKind::File, 2000);
            inode.acl.entries.insert("*".into(), vec![Permission::Read]);
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(ROOT_INODE, name, id).unwrap();
        }
        state
    }

    fn created(name: &str) -> FsEvent {
        FsEvent::FileCreated { ino: 2, parent_ino: ROOT_INODE, name: name.into() }
    }

    async fn next(heard: &mut broadcast::Receiver<Event>) -> String {
        let event = tokio::time::timeout(std::time::Duration::from_secs(5), heard.recv()).await.expect("an event in time").unwrap();
        format!("{event:?}")
    }

    /// Two screens of a user are one listener of the bus, and both hear it;
    /// another user has a feed of their own. A feed no screen listens to ends
    /// with the next event.
    #[tokio::test]
    async fn the_screens_of_a_user_share_one_feed() {
        let state = state_with_shared_files();
        let before = state.event_tx.receiver_count();
        let feeds = TreeFeeds::default();
        let (mut tab, mut laptop) = (feeds.subscribe(&state.app, READER), feeds.subscribe(&state.app, READER));
        assert_eq!(state.event_tx.receiver_count(), before + 1);
        let mut other = feeds.subscribe(&state.app, READER + 1);
        assert_eq!(state.event_tx.receiver_count(), before + 2);

        state.event_tx.send(created("readme.txt")).unwrap();
        for screen in [&mut tab, &mut laptop, &mut other] {
            assert!(next(screen).await.contains("readme.txt"));
        }

        drop((tab, laptop));
        state.event_tx.send(created("again.txt")).unwrap();
        assert!(next(&mut other).await.contains("again.txt"));
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while state.event_tx.receiver_count() > before + 1 {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the feed without screens ended");
        assert_eq!(feeds.0.lock().unwrap().keys().copied().collect::<Vec<_>>(), [READER + 1]);
        assert!({
            let mut back = feeds.subscribe(&state.app, READER);
            state.event_tx.send(created("back.txt")).unwrap();
            next(&mut back).await.contains("back.txt")
        });
    }

    /// What the user may see is not remembered from one event to the next.
    #[tokio::test]
    async fn a_change_of_permissions_holds_from_the_next_event() {
        let state = state_with_shared_files();
        let feeds = TreeFeeds::default();
        let mut screen = feeds.subscribe(&state.app, READER);
        state.event_tx.send(created("while-shared.txt")).unwrap();
        assert!(next(&mut screen).await.contains("while-shared.txt"));

        assert!(state.metadata.update_inode(2, &InodeUpdate { acl: Some(Acl::default()), ..Default::default() }).unwrap());
        state.event_tx.send(created("taken-away.txt")).unwrap();
        state.event_tx.send(FsEvent::FileCreated { ino: 3, parent_ino: ROOT_INODE, name: "notes.txt".into() }).unwrap();
        let after = next(&mut screen).await;
        assert!(after.contains("notes.txt"), "{after}");
    }

    /// A feed that fell behind the bus says so to the screens.
    #[tokio::test]
    async fn events_lost_on_the_bus_are_a_word_to_read_again() {
        let state = state_with_shared_files();
        let feeds = TreeFeeds::default();
        let mut screen = feeds.subscribe(&state.app, READER);
        // The feed's task does not run before this one waits.
        for _ in 0..40 {
            state.event_tx.send(created("readme.txt")).unwrap();
        }
        assert!(next(&mut screen).await.contains("resync"));
        assert!(next(&mut screen).await.contains("readme.txt"));
    }
}
