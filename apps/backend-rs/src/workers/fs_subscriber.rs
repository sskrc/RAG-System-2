//! The FsEvent subscribers' one skeleton
//! (architecture-review-fs-subscriber-2026-10-17.md AR-49): the relay from
//! the bus to a subscriber's queue, and the one walk of the tree that finds
//! what lagging subscribers lost.
//!
//! Seven subscribers each wrote the relay, with an overflow policy of their
//! own: one held the bus back, two dropped into a catch-up pass, one dropped
//! with no pass at all, one carried on past a lag. And a lag made three of
//! them (media metadata, photos, thumbnails) walk every inode, each by
//! itself. Now every relay does the same: a full queue holds the relay, the
//! bus buffers behind it and, past its depth, lags; a lag asks the
//! subscriber's catch-up for a pass. The subscribers that find lost work by
//! looking at the files join one walk ([`start_tree_recovery_worker`]).

use crate::common::catch_up::{CatchUp, CatchUps, TreeRecovery, TreeWalk};
use crate::common::event::FsEvent;
use crate::storage::tree::TreeStore;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{broadcast, mpsc};

/// The depth of every subscriber's queue.
pub const EVENT_QUEUE_CAPACITY: usize = 8192;

/// A subscriber's queue, of [`EVENT_QUEUE_CAPACITY`].
pub fn queue<T>() -> (mpsc::Sender<T>, mpsc::Receiver<T>) {
    mpsc::channel(EVENT_QUEUE_CAPACITY)
}

/// Relay the bus to `tx`, with what `map` makes of each event (none, one,
/// or several items). Subscribed before this returns, so no event after the
/// call is missed. A lag asks the subscriber's catch-up (`which`) for a pass
/// and the relay goes on; a full queue holds the relay. Ends with the bus,
/// or when the queue is gone.
pub fn relay<T, I>(
    bus: &broadcast::Sender<FsEvent>,
    catch_ups: Arc<CatchUps>,
    which: fn(&CatchUps) -> &CatchUp,
    tx: mpsc::Sender<T>,
    mut map: impl FnMut(FsEvent) -> I + Send + 'static,
) where
    T: Send + 'static,
    I: IntoIterator<Item = T>,
    I::IntoIter: Send,
{
    let mut events = bus.subscribe();
    tokio::spawn(async move {
        while let Some(event) = which(&catch_ups).recv(&mut events).await {
            for item in map(event) {
                if tx.send(item).await.is_err() {
                    return;
                }
            }
        }
    });
}

/// How long the bus must stay quiet after a lag before the walk: a bulk
/// import lags it again and again while it lasts, and a walk per lag would
/// look at the tree over and over under the import's feet.
const TREE_WALK_SETTLE: Duration = Duration::from_secs(30);

/// Files listed per page of a walk.
const TREE_WALK_PAGE: usize = 500;

/// The one walk of the tree's files for the subscribers that asked
/// ([`TreeRecovery`]). Waits for the first request among the registered
/// subscribers and a quiet bus, takes every request made by then, and walks
/// the files once for all of them.
pub async fn start_tree_recovery_worker(app: Arc<crate::services::context::AppContext>) {
    tracing::info!("tree recovery worker started");
    let catch_ups = app.catch_ups.clone();
    loop {
        let (version, registered) = catch_ups.tree.registered();
        if registered.is_empty() {
            catch_ups.tree.changed_since(version).await;
            continue;
        }
        let asked = |recovery: &Arc<dyn TreeRecovery>| recovery.catch_up(&catch_ups).is_pending();
        // The first request: the pending flags say who asked, the wake-ups
        // only wake (one taken by a wait given up is not missed).
        if !wait_for(&catch_ups, &registered, version, |registered| registered.iter().any(asked), None).await {
            continue;
        }
        // Then a quiet bus: every further request restarts the wait.
        if !wait_for(&catch_ups, &registered, version, |_| false, Some(TREE_WALK_SETTLE)).await {
            continue;
        }
        let asked: Vec<Arc<dyn TreeRecovery>> =
            registered.into_iter().filter(|recovery| recovery.catch_up(&catch_ups).take_pending()).collect();
        if asked.is_empty() {
            continue;
        }
        let names: Vec<&'static str> = asked.iter().map(|recovery| recovery.name()).collect();
        tracing::info!(subscribers = ?names, "walking the tree for the work the dropped events named");
        let metadata = app.metadata.clone();
        let walked = tokio::task::spawn_blocking(move || {
            let mut walks: Vec<Box<dyn TreeWalk>> = asked.iter().filter_map(|recovery| recovery.begin()).collect();
            let complete = walk_tree(metadata.as_ref(), &mut walks);
            (walks, complete)
        })
        .await;
        match walked {
            Ok((walks, complete)) => {
                for walk in walks {
                    walk.finish(complete).await;
                }
            }
            Err(error) => tracing::error!(%error, "the tree walk failed"),
        }
    }
}

/// Wait until `ready` says so (checked after the wake-ups are armed, so a
/// request between the check and the wait is not missed), or, with
/// `quiet`, until that long passes with no request. `false` when the set of
/// subscribers changed meanwhile: the caller starts over with the new one.
async fn wait_for(
    catch_ups: &CatchUps,
    registered: &[Arc<dyn TreeRecovery>],
    version: u64,
    ready: impl Fn(&[Arc<dyn TreeRecovery>]) -> bool,
    quiet: Option<Duration>,
) -> bool {
    loop {
        let mut woken: Vec<_> = registered.iter().map(|recovery| Box::pin(recovery.catch_up(catch_ups).notified())).collect();
        for wake in &mut woken {
            wake.as_mut().enable();
        }
        if ready(registered) {
            return true;
        }
        let quiet_ended = async {
            match quiet {
                Some(quiet) => tokio::time::sleep(quiet).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            _ = futures::future::select_all(woken) => {
                if quiet.is_none() {
                    continue;
                }
                // A request during the quiet time: it starts again.
            }
            _ = quiet_ended => return true,
            _ = catch_ups.tree.changed_since(version) => return false,
        }
    }
}

/// Every file of the tree, to each walk. Whether it saw them all.
pub fn walk_tree(metadata: &TreeStore, walks: &mut [Box<dyn TreeWalk>]) -> bool {
    if walks.is_empty() {
        return true;
    }
    let mut cursor = 0;
    loop {
        let page = match metadata.list_file_inos_after(cursor, TREE_WALK_PAGE) {
            Ok(page) => page,
            Err(error) => {
                tracing::error!(%error, "the tree walk could not list the files");
                return false;
            }
        };
        let Some(&last) = page.last() else {
            return true;
        };
        cursor = last;
        for ino in page {
            match metadata.get_inode(ino) {
                Ok(Some(inode)) => walks.iter_mut().for_each(|walk| walk.file(&inode)),
                Ok(None) => {}
                Err(_) => walks.iter_mut().for_each(|walk| walk.unreadable(ino)),
            }
        }
    }
}

/// Every file of the tree, in walk order (the tests' walk).
#[cfg(test)]
pub fn files_for_tests(metadata: &TreeStore) -> Vec<Arc<crate::common::inode::Inode>> {
    let mut files = Vec::new();
    let mut cursor = 0;
    while let Some(&last) = metadata.list_file_inos_after(cursor, TREE_WALK_PAGE).unwrap().last() {
        for ino in metadata.list_file_inos_after(cursor, TREE_WALK_PAGE).unwrap() {
            if let Ok(Some(inode)) = metadata.get_inode(ino) {
                files.push(inode);
            }
        }
        cursor = last;
    }
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A relay keeps what its map keeps, in order, and goes on after a lag,
    /// which asks the subscriber's catch-up for a pass.
    #[tokio::test]
    async fn a_relay_keeps_what_its_map_keeps_and_asks_for_a_pass_on_a_lag() {
        let (bus, _keep) = broadcast::channel::<FsEvent>(4);
        let catch_ups = Arc::new(CatchUps::default());
        let (tx, mut rx) = queue::<u64>();
        relay(&bus, catch_ups.clone(), |catch_ups| &catch_ups.thumbnails, tx, |event| match event {
            FsEvent::FileModified { ino, .. } => Some(ino),
            _ => None,
        });
        let modified = |ino| FsEvent::FileModified { ino, parent_ino: 1 };
        bus.send(modified(1)).unwrap();
        bus.send(FsEvent::FileDeleted { ino: 2, parent_ino: 1, name: "x".into(), file_uuid: None, path: String::new(), readers: Vec::new() }).unwrap();
        bus.send(modified(3)).unwrap();
        assert_eq!(rx.recv().await, Some(1));
        assert_eq!(rx.recv().await, Some(3));
        assert!(!catch_ups.thumbnails.take_pending());
        // Ten at once overflow the bus of four: the relay lags, asks for a
        // pass, and still relays the newest.
        for ino in 10..20 {
            bus.send(modified(ino)).unwrap();
        }
        let mut seen = Vec::new();
        while let Ok(Some(ino)) = tokio::time::timeout(Duration::from_millis(200), rx.recv()).await {
            seen.push(ino);
        }
        assert!(seen.contains(&19), "{seen:?}");
        assert!(catch_ups.thumbnails.take_pending(), "the lag asked for a pass");
    }

    /// One walk hands every file of the tree to every subscriber in it.
    #[tokio::test]
    async fn one_walk_hands_every_file_to_every_subscriber() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        struct Count(Arc<AtomicUsize>);
        #[async_trait::async_trait]
        impl TreeWalk for Count {
            fn file(&mut self, _inode: &crate::common::inode::Inode) {
                self.0.fetch_add(1, Ordering::Relaxed);
            }
            async fn finish(self: Box<Self>, complete: bool) {
                assert!(complete);
            }
        }
        let state = crate::api::test_support::test_state();
        for (ino, name) in [(41, "a.jpg"), (42, "b.txt"), (43, "c.mp4")] {
            let inode = crate::api::test_support::make_inode(ino, crate::common::metadata::ROOT_INODE, name, crate::common::inode::FileKind::File, 1000);
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(crate::common::metadata::ROOT_INODE, name, ino).unwrap();
        }
        let files = files_for_tests(&state.metadata).len();
        assert!(files >= 3);
        let (media, photos) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let mut walks: Vec<Box<dyn TreeWalk>> = vec![Box::new(Count(media.clone())), Box::new(Count(photos.clone()))];
        assert!(walk_tree(&state.metadata, &mut walks));
        for walk in walks {
            walk.finish(true).await;
        }
        assert_eq!((media.load(Ordering::Relaxed), photos.load(Ordering::Relaxed)), (files, files));
    }

    /// A request made before the walker waits is walked, though a
    /// subscriber registers while it waits for the bus to settle (the
    /// start: each worker registers as it comes up, the media worker asking
    /// for a walk at once). The first build waited for a wake-up that a wait
    /// given up had taken, and never walked.
    #[tokio::test(start_paused = true)]
    async fn a_request_made_before_the_walker_waits_is_walked() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        struct Fake(&'static str, Arc<AtomicUsize>);
        struct Walked(Arc<AtomicUsize>);
        impl TreeRecovery for Fake {
            fn name(&self) -> &'static str {
                self.0
            }
            fn catch_up<'a>(&self, catch_ups: &'a CatchUps) -> &'a CatchUp {
                match self.0 {
                    "first" => &catch_ups.thumbnails,
                    _ => &catch_ups.photos,
                }
            }
            fn begin(&self) -> Option<Box<dyn TreeWalk>> {
                Some(Box::new(Walked(self.1.clone())))
            }
        }
        #[async_trait::async_trait]
        impl TreeWalk for Walked {
            fn file(&mut self, _inode: &crate::common::inode::Inode) {}
            async fn finish(self: Box<Self>, _complete: bool) {
                self.0.fetch_add(1, Ordering::Relaxed);
            }
        }
        let state = crate::api::test_support::test_state();
        let (first, second) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        state.catch_ups.tree.register(Arc::new(Fake("first", first.clone())));
        state.catch_ups.thumbnails.request();
        let walker = tokio::spawn(start_tree_recovery_worker(state.app.clone()));
        tokio::time::sleep(Duration::from_secs(5)).await;
        state.catch_ups.tree.register(Arc::new(Fake("second", second.clone())));
        for _ in 0..120 {
            if first.load(Ordering::Relaxed) > 0 {
                break;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        assert_eq!(first.load(Ordering::Relaxed), 1, "the request was walked");
        assert_eq!(second.load(Ordering::Relaxed), 0, "only who asked is in the walk");
        walker.abort();
    }
}
