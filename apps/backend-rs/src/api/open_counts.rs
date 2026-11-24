//! How many long connections (event streams) each key holds open, with the
//! place of each given back when it is dropped. A share and an address hold
//! public photo streams (SD-74), a user the gallery's (SD-27).

use std::collections::HashMap;
use std::hash::Hash;
use std::sync::{Arc, Mutex};

pub struct OpenCounts<K> {
    counts: Arc<Mutex<HashMap<K, usize>>>,
}

impl<K> Default for OpenCounts<K> {
    fn default() -> Self {
        Self { counts: Arc::new(Mutex::new(HashMap::new())) }
    }
}

impl<K: Eq + Hash + Clone> OpenCounts<K> {
    /// A place under each of `keys` (each with its limit), or `None` when one
    /// of them is at its limit.
    pub fn take(&self, keys: &[(K, usize)]) -> Option<OpenSlot<K>> {
        let mut counts = self.counts.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if keys.iter().any(|(key, limit)| counts.get(key).copied().unwrap_or(0) >= *limit) {
            return None;
        }
        for (key, _) in keys {
            *counts.entry(key.clone()).or_insert(0) += 1;
        }
        Some(OpenSlot { keys: keys.iter().map(|(key, _)| key.clone()).collect(), counts: self.counts.clone() })
    }

    /// Whether `key` holds none (tests).
    #[cfg(test)]
    pub fn holds_none(&self, key: &K) -> bool {
        !self.counts.lock().unwrap().contains_key(key)
    }

    /// Whether no key matching `matches` holds any (tests).
    #[cfg(test)]
    pub fn none_held(&self, matches: impl Fn(&K) -> bool) -> bool {
        !self.counts.lock().unwrap().keys().any(matches)
    }
}

/// One open connection, counted under its keys until it is dropped.
pub struct OpenSlot<K: Eq + Hash> {
    keys: Vec<K>,
    counts: Arc<Mutex<HashMap<K, usize>>>,
}

impl<K: Eq + Hash> Drop for OpenSlot<K> {
    fn drop(&mut self) {
        let mut counts = self.counts.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for key in &self.keys {
            if let Some(count) = counts.get_mut(key) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    counts.remove(key);
                }
            }
        }
    }
}

/// The long-lived event streams of a signed-in user other than the gallery's:
/// the explorer's events, a summary's, the jobs', the log's. Each kind is
/// counted on its own, so a user's tabs of one page do not take the places of
/// another (github-issues-2-13-2026-11-24.md A5).
pub type UserStreams = OpenCounts<(u32, &'static str)>;

/// How many streams of one kind one user may hold open. A tab opens up to two
/// of a kind (the explorer's and the chat's file events), so this is a dozen
/// tabs and more; one past it is retried by the screen when a place frees.
pub const USER_STREAMS_PER_KIND: usize = 32;

/// A place for one more `kind` stream of `uid`, or the refusal (429).
pub fn take_user_stream(
    open: &UserStreams,
    uid: u32,
    kind: &'static str,
) -> Result<OpenSlot<(u32, &'static str)>, axum::response::Response> {
    use axum::response::IntoResponse;
    open.take(&[((uid, kind), USER_STREAMS_PER_KIND)]).ok_or_else(|| {
        crate::api::error::AppError::new(
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            "Too many event streams are open; close one and retry",
        )
        .into_response()
    })
}
