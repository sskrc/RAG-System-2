//! The gate in front of work that holds a lot in memory or on the CPU for one
//! request: an archive entry decompressed for a preview, a user's SQLite file
//! read for one, a whole share's photos counted per person
//! (security-review-2026-10-07.md SC-2, SC-7, SC-10).
//!
//! Each of those already has a limit of its own (an archive entry is at most
//! `FS_ARCHIVE_EXTRACT_MAX_BYTES`). What they lacked was a limit on how many
//! run together: some are reachable from a share link without an account, and
//! parallel requests multiplied the per-request limit until the backend -
//! the web API, WebDAV and FUSE in one process - ran out of memory.
//!
//! A request waits for a slot at most [`WAIT`] and is then turned away with
//! 503 ([`busy`]), so a flood queues briefly instead of piling up.

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use tokio::sync::{OwnedSemaphorePermit, Semaphore};

const DEFAULT_SLOTS: usize = 4;
const WAIT: Duration = Duration::from_secs(10);

fn gate() -> &'static Arc<Semaphore> {
    static GATE: OnceLock<Arc<Semaphore>> = OnceLock::new();
    GATE.get_or_init(|| {
        Arc::new(Semaphore::new(crate::common::env::env_positive_usize(
            "FS_HEAVY_READ_SLOTS",
            DEFAULT_SLOTS,
        )))
    })
}

/// One slot, held until dropped. Move it into whatever holds the memory - the
/// blocking task, the stream that sends the bytes - so the slot is held for as
/// long as the memory is.
#[must_use = "the slot is given back as soon as this is dropped"]
pub struct HeavyRead {
    _permit: OwnedSemaphorePermit,
}

/// A slot, or `None` when none came free in time.
pub async fn enter() -> Option<HeavyRead> {
    enter_within(gate(), WAIT).await
}

async fn enter_within(gate: &Arc<Semaphore>, wait: Duration) -> Option<HeavyRead> {
    match tokio::time::timeout(wait, gate.clone().acquire_owned()).await {
        Ok(Ok(permit)) => Some(HeavyRead { _permit: permit }),
        _ => None,
    }
}

/// The answer when [`enter`] gave no slot.
pub fn busy() -> axum::response::Response {
    use axum::response::IntoResponse;
    (
        axum::http::StatusCode::SERVICE_UNAVAILABLE,
        [(axum::http::header::RETRY_AFTER, "5")],
        "Too many large reads at once; try again shortly",
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_full_gate_turns_the_next_request_away_until_a_slot_is_given_back() {
        let gate = Arc::new(Semaphore::new(2));
        let wait = Duration::from_millis(50);
        let first = enter_within(&gate, wait).await.expect("a free slot");
        let second = enter_within(&gate, wait).await.expect("a free slot");
        assert!(enter_within(&gate, wait).await.is_none());
        drop(first);
        let third = enter_within(&gate, wait).await;
        assert!(third.is_some());
        drop(second);
        drop(third);
        assert_eq!(gate.available_permits(), 2);
    }

    #[test]
    fn busy_says_when_to_try_again() {
        let response = busy();
        assert_eq!(response.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(response.headers()[axum::http::header::RETRY_AFTER], "5");
    }
}
