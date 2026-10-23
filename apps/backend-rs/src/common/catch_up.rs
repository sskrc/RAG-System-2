//! What an event-bus subscriber does when the bus drops events for it.
//!
//! The bus is a `broadcast` channel: a subscriber that falls more than its
//! capacity behind loses the oldest events and is told only how many
//! (`Lagged`). The events name files, so the files they named are simply not
//! processed. A bulk import that outran the photo worker left its photos
//! without assets until the next start, and the thumbnail and RAG passes that
//! would find such files ran once every half hour whatever had happened
//! (PA-64).
//!
//! So each subscriber that can lose work pairs its receiver with a
//! [`CatchUp`]: [`CatchUp::recv`] turns a lag into a request, and the
//! subscriber's pass — the one that finds the work by looking at the tree
//! instead of at events — waits on [`CatchUp::requested`] or
//! [`CatchUp::next_pass`] and runs as soon as the burst is over.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::{broadcast, Notify};

pub struct CatchUp {
    /// For the log line: whose events were dropped.
    subscriber: &'static str,
    requested: Notify,
    /// Set by a request, taken by the tree walk ([`CatchUp::take_pending`]),
    /// which serves several subscribers at once and so has to know which of
    /// them asked.
    pending: AtomicBool,
}

impl CatchUp {
    pub const fn new(subscriber: &'static str) -> Self {
        CatchUp {
            subscriber,
            requested: Notify::const_new(),
            pending: AtomicBool::new(false),
        }
    }

    /// Whether a request came since the last take.
    pub fn take_pending(&self) -> bool {
        self.pending.swap(false, Ordering::AcqRel)
    }

    /// [`CatchUp::take_pending`] without taking it.
    pub fn is_pending(&self) -> bool {
        self.pending.load(Ordering::Acquire)
    }

    /// Wakes on the next request (for the tree walk, which waits on several
    /// at once and reads [`CatchUp::is_pending`] for which).
    pub fn notified(&self) -> tokio::sync::futures::Notified<'_> {
        self.requested.notified()
    }

    /// The next event, or `None` once the bus is closed.
    ///
    /// A lag is logged, asks for a catch-up pass, and the receiver carries
    /// on: it stays usable after `Lagged`, and ending on it would stop the
    /// subscriber for good on the first bulk import.
    pub async fn recv<T: Clone>(&self, rx: &mut broadcast::Receiver<T>) -> Option<T> {
        loop {
            match rx.recv().await {
                Ok(event) => return Some(event),
                Err(broadcast::error::RecvError::Lagged(missed)) => {
                    tracing::warn!(
                        subscriber = self.subscriber,
                        missed,
                        "event subscriber lagged behind the event bus; events dropped, \
                         catch-up pass requested"
                    );
                    self.request();
                }
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    }

    /// Ask for a pass. One request is remembered while nobody waits, so a
    /// lag during a pass is answered by the pass after it.
    pub fn request(&self) {
        self.pending.store(true, Ordering::Release);
        self.requested.notify_one();
    }

    /// Wait for a request, then for `settle` without another.
    ///
    /// A bulk import lags the bus again and again while it lasts; a pass per
    /// lag would scan the tree over and over under the import's feet. Every
    /// further request restarts the wait, so the burst makes one pass, after
    /// it.
    pub async fn requested(&self, settle: Duration) {
        self.requested.notified().await;
        loop {
            tokio::select! {
                _ = self.requested.notified() => continue,
                _ = tokio::time::sleep(settle) => return,
            }
        }
    }

    /// The periodic pass's wait: `period`, or less when a lag asked
    /// ([`CatchUp::requested`]). Says which, for a pass that does more after
    /// a lag than on its rounds.
    pub async fn next_pass(&self, period: Duration, settle: Duration) -> Wake {
        tokio::select! {
            _ = tokio::time::sleep(period) => Wake::Period,
            _ = self.requested(settle) => Wake::Requested,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Wake {
    /// The pass's own interval ran out.
    Period,
    /// Events were dropped.
    Requested,
}

/// The catch-up requests of every subscriber that can lose work, made once
/// with the shared handles: a subscriber and its pass share one (the RAG and
/// thumbnail passes are workers of their own), the settings ask the photo
/// worker's for a pass, and a worker started again after a panic finds a
/// request made while it was down.
pub struct CatchUps {
    /// The subscribers whose lost work one walk of the tree's files finds
    /// (media metadata, photos, thumbnails).
    pub tree: TreeRecoveries,
    pub media_metadata: CatchUp,
    /// Its pass is the photo worker's own; the settings ask for one too:
    /// assets indexed before a photo index switch changed may lack what is
    /// asked of them now.
    pub photos: CatchUp,
    pub photo_previews: CatchUp,
    pub photo_search_index: CatchUp,
    /// Asked by the RAG event worker, answered by the RAG reconcile worker.
    pub rag: CatchUp,
    /// Asked by the thumbnail worker, answered by the tree walk.
    pub thumbnails: CatchUp,
    /// Asked by the storyboard worker (and by its start, for the videos
    /// that came before it), answered by the tree walk.
    pub storyboards: CatchUp,
    /// Asked by the mirror sync worker, answered by the mirror sweep.
    pub mirrors: CatchUp,
    /// Asked by the collaborative editor's follower, answered by a check of
    /// every open session.
    pub collab: CatchUp,
}

impl Default for CatchUps {
    fn default() -> Self {
        Self {
            media_metadata: CatchUp::new("media metadata event worker"),
            photos: CatchUp::new("photo event worker"),
            photo_previews: CatchUp::new("photo preview worker"),
            photo_search_index: CatchUp::new("photo search index worker"),
            rag: CatchUp::new("RAG event worker"),
            thumbnails: CatchUp::new("thumbnail worker"),
            storyboards: CatchUp::new("storyboard worker"),
            mirrors: CatchUp::new("mirror sync worker"),
            collab: CatchUp::new("collaborative editor"),
            tree: TreeRecoveries::default(),
        }
    }
}

/// A subscriber whose lost work is found by looking at the tree's files: it
/// joins the one walk the tree recovery worker makes for every subscriber
/// that asked, instead of walking every inode itself. One lag used to make
/// the media metadata, the photo and the thumbnail workers walk the whole
/// tree each (AR-49).
pub trait TreeRecovery: Send + Sync + 'static {
    fn name(&self) -> &'static str;
    /// Its catch-up: a request on it asks for a walk.
    fn catch_up<'a>(&self, catch_ups: &'a CatchUps) -> &'a CatchUp;
    /// A walk's state, made before the walk (on a blocking thread): what
    /// each file is compared with. `None` to sit this walk out (its feature
    /// is off).
    fn begin(&self) -> Option<Box<dyn TreeWalk>>;
}

/// One subscriber's part of a walk.
#[async_trait::async_trait]
pub trait TreeWalk: Send {
    /// One file of the tree (on a blocking thread).
    fn file(&mut self, inode: &crate::common::inode::Inode);
    /// A file whose inode could not be read: not gone.
    fn unreadable(&mut self, _ino: u64) {}
    /// The walk is over; `complete` when it saw every file (a partial walk
    /// cannot tell a gone file from an unlisted one). Hands what it found
    /// to the subscriber's queue.
    async fn finish(self: Box<Self>, complete: bool);
}

/// The subscribers in the tree walk, registered as each starts (again,
/// after a panic: by name, so it replaces itself).
#[derive(Default)]
pub struct TreeRecoveries {
    registered: std::sync::Mutex<(u64, Vec<Arc<dyn TreeRecovery>>)>,
    changed: Notify,
}

impl TreeRecoveries {
    pub fn register(&self, recovery: Arc<dyn TreeRecovery>) {
        if let Ok(mut registered) = self.registered.lock() {
            registered.1.retain(|known| known.name() != recovery.name());
            registered.1.push(recovery);
            registered.0 += 1;
        }
        self.changed.notify_waiters();
    }

    /// The subscribers now, and the version of the set they are.
    pub fn registered(&self) -> (u64, Vec<Arc<dyn TreeRecovery>>) {
        self.registered.lock().map(|registered| registered.clone()).unwrap_or_default()
    }

    /// Wakes when the set is no longer `version`: a registration between
    /// reading it and waiting is not missed.
    pub async fn changed_since(&self, version: u64) {
        loop {
            let notified = self.changed.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.registered.lock().map(|registered| registered.0).unwrap_or(version) != version {
                return;
            }
            notified.await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;

    #[tokio::test]
    async fn a_lag_keeps_the_receiver_and_asks_for_one_pass() {
        static CATCH_UP: CatchUp = CatchUp::new("test");
        let (tx, mut rx) = broadcast::channel(2);
        for n in 0..5 {
            tx.send(n).unwrap();
        }
        // The two newest survive the lag; the receiver goes on with them.
        assert_eq!(CATCH_UP.recv(&mut rx).await, Some(3));
        assert_eq!(CATCH_UP.recv(&mut rx).await, Some(4));

        let started = Instant::now();
        tokio::time::timeout(Duration::from_secs(5), CATCH_UP.requested(Duration::from_millis(20)))
            .await
            .expect("the lag asked for a pass");
        assert!(started.elapsed() >= Duration::from_millis(20), "waited for the bus to settle");

        drop(tx);
        assert_eq!(CATCH_UP.recv(&mut rx).await, None);
    }

    /// On a paused clock: with real sleeps, a loaded machine stretched a 30 ms
    /// gap past the 60 ms `settle`, the pass ran before the burst was over, and
    /// the test failed.
    #[tokio::test(start_paused = true)]
    async fn requests_during_a_burst_make_one_pass_after_it() {
        static CATCH_UP: CatchUp = CatchUp::new("test");
        let settle = Duration::from_millis(60);
        let burst = tokio::spawn(async {
            for _ in 0..4 {
                CATCH_UP.request();
                tokio::time::sleep(Duration::from_millis(30)).await;
            }
        });
        let started = tokio::time::Instant::now();
        CATCH_UP.requested(settle).await;
        // The last request came 90 ms in; the pass waits `settle` after it.
        assert!(started.elapsed() >= Duration::from_millis(150), "{:?}", started.elapsed());
        burst.await.unwrap();
        // Nothing is left over for a second pass.
        let again = tokio::time::timeout(Duration::from_millis(100), CATCH_UP.requested(settle)).await;
        assert!(again.is_err());
    }

    /// The tree walk serves several subscribers: it takes the requests of
    /// the ones that asked, once each.
    #[test]
    fn a_request_is_pending_until_it_is_taken() {
        static CATCH_UP: CatchUp = CatchUp::new("test");
        assert!(!CATCH_UP.take_pending());
        CATCH_UP.request();
        CATCH_UP.request();
        assert!(CATCH_UP.take_pending());
        assert!(!CATCH_UP.take_pending(), "taken once");
    }

    #[tokio::test]
    async fn a_pass_says_whether_its_period_or_a_lag_woke_it() {
        static CATCH_UP: CatchUp = CatchUp::new("test");
        let started = Instant::now();
        let wake = CATCH_UP
            .next_pass(Duration::from_millis(30), Duration::from_secs(60))
            .await;
        assert_eq!(wake, Wake::Period);
        assert!(started.elapsed() < Duration::from_secs(5));

        CATCH_UP.request();
        let wake = CATCH_UP
            .next_pass(Duration::from_secs(60), Duration::from_millis(10))
            .await;
        assert_eq!(wake, Wake::Requested);
    }
}
