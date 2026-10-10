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

use std::time::Duration;
use tokio::sync::{broadcast, Notify};

pub struct CatchUp {
    /// For the log line: whose events were dropped.
    subscriber: &'static str,
    requested: Notify,
}

impl CatchUp {
    pub const fn new(subscriber: &'static str) -> Self {
        CatchUp {
            subscriber,
            requested: Notify::const_new(),
        }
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
