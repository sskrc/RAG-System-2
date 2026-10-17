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
