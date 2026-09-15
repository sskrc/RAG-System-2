//! The one place the process reads its environment (remaining.md 26).
//!
//! Before this, 16 near-identical `env_*` helpers were spread over
//! `ai_chat/`, `api/`, `common/` and `workers/`, and they did not agree:
//! some trimmed, some did not; `env_bool` meant "is one of 1/true/yes/on"
//! while `env_flag_enabled` meant "is not one of 0/false/no/off"; three
//! different `env_usize` differed on whether `0` was accepted. The variants
//! are all kept below, but under names that say which is which, so picking
//! the wrong one is a visible mistake rather than an invisible one.
//!
//! **Values are read from the environment once per name and then cached.**
//! `std::env::var` is a linear scan of `environ`, and some of these are on
//! per-event paths (`ai_chat::trace::trace_enabled` runs for every chat
//! event). The environment does not change under a running process, so the
//! cache is not an approximation — except in tests, which do set variables;
//! those call [`reset_cache`] through their own `with_env`-style helpers.
//!
//! Startup code (`main`, `bootstrap`, `*_from_env`) may still call
//! `std::env::var` directly: it runs once, before anything is cached.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::RwLock;

fn cache() -> &'static RwLock<HashMap<String, Option<String>>> {
    static CACHE: std::sync::OnceLock<RwLock<HashMap<String, Option<String>>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

/// The raw value of `name`, read from the environment at most once.
///
/// A poisoned lock falls through to a direct read rather than panicking: an
/// unreadable cache must not take down a request path.
pub fn raw(name: &str) -> Option<String> {
    if let Ok(cached) = cache().read() {
        if let Some(value) = cached.get(name) {
            return value.clone();
        }
    }
    let value = std::env::var(name).ok();
    if let Ok(mut cached) = cache().write() {
        cached.insert(name.to_string(), value.clone());
    }
    value
}

/// Forget every cached value. Tests that set or clear variables must call
/// this after each change, on both sides of the change.
#[cfg(test)]
pub fn reset_cache() {
    if let Ok(mut cached) = cache().write() {
        cached.clear();
    }
}

/// Trimmed value, or `None` when unset or blank.
pub fn optional_string(name: &str) -> Option<String> {
    raw(name)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Trimmed value, or `default` when unset or blank.
pub fn string(name: &str, default: &str) -> String {
    optional_string(name).unwrap_or_else(|| default.to_string())
}

/// Trimmed value with any trailing `/` removed, or `default`.
pub fn url(name: &str, default: &str) -> String {
    optional_string(name)
        .map(|value| value.trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| default.to_string())
}

/// Trimmed value as a path, or `None` when unset or blank.
pub fn path(name: &str) -> Option<PathBuf> {
    optional_string(name).map(PathBuf::from)
}

/// Opt **in**: true only for `1` / `true` / `yes` / `on`. Any other value —
/// including a typo — is false. Use for switches that are off by default and
/// must be turned on deliberately.
pub fn opt_in(name: &str, default: bool) -> bool {
    raw(name)
        .map(|value| {
            matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(default)
}

/// Opt **out**: false only for `0` / `false` / `no` / `off`; any other set
/// value is true. Use for switches that are on by default, where a typo
/// should not silently disable the feature.
pub fn opt_out(name: &str, default: bool) -> bool {
    raw(name)
        .map(|value| {
            !matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "0" | "false" | "no" | "off"
            )
        })
        .unwrap_or(default)
}

pub fn u64(name: &str, default: u64) -> u64 {
    optional_string(name)
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(default)
}

pub fn usize(name: &str, default: usize) -> usize {
    optional_string(name)
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(default)
}

/// Like [`usize`] but rejects `0`, for counts where zero would mean "never
/// do the thing" and the caller has no such mode.
pub fn positive_usize(name: &str, default: usize) -> usize {
    optional_string(name)
        .and_then(|value| value.parse::<usize>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(default)
}

pub fn optional_usize(name: &str) -> Option<usize> {
    optional_string(name).and_then(|value| value.parse::<usize>().ok())
}

pub fn optional_u64(name: &str) -> Option<u64> {
    optional_string(name).and_then(|value| value.parse::<u64>().ok())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static GUARD: Mutex<()> = Mutex::new(());

    fn with(name: &str, value: Option<&str>, body: impl FnOnce()) {
        let _lock = GUARD.lock().unwrap_or_else(|error| error.into_inner());
        let previous = std::env::var(name).ok();
        match value {
            Some(value) => std::env::set_var(name, value),
            None => std::env::remove_var(name),
        }
        reset_cache();
        body();
        match previous {
            Some(value) => std::env::set_var(name, value),
            None => std::env::remove_var(name),
        }
        reset_cache();
    }

    #[test]
    fn opt_in_and_opt_out_disagree_on_purpose() {
        // The distinction this module exists to make legible: a typo turns an
        // opt-in switch off and leaves an opt-out switch on.
        with("RAG_TEST_FLAG", Some("ture"), || {
            assert!(!opt_in("RAG_TEST_FLAG", false));
            assert!(opt_out("RAG_TEST_FLAG", true));
        });
        with("RAG_TEST_FLAG", Some("off"), || {
            assert!(!opt_in("RAG_TEST_FLAG", true));
            assert!(!opt_out("RAG_TEST_FLAG", true));
        });
        with("RAG_TEST_FLAG", None, || {
            assert!(opt_in("RAG_TEST_FLAG", true));
            assert!(!opt_out("RAG_TEST_FLAG", false));
        });
    }

    #[test]
    fn blank_counts_as_unset_and_values_are_trimmed() {
        with("RAG_TEST_STR", Some("   "), || {
            assert_eq!(optional_string("RAG_TEST_STR"), None);
            assert_eq!(string("RAG_TEST_STR", "fallback"), "fallback");
        });
        with("RAG_TEST_STR", Some("  http://x/  "), || {
            assert_eq!(url("RAG_TEST_STR", "d"), "http://x");
        });
    }

    #[test]
    fn zero_is_a_value_for_usize_but_not_for_positive_usize() {
        with("RAG_TEST_NUM", Some("0"), || {
            assert_eq!(usize("RAG_TEST_NUM", 7), 0);
            assert_eq!(positive_usize("RAG_TEST_NUM", 7), 7);
        });
        with("RAG_TEST_NUM", Some("not a number"), || {
            assert_eq!(usize("RAG_TEST_NUM", 7), 7);
            assert_eq!(u64("RAG_TEST_NUM", 7), 7);
        });
    }

    #[test]
    fn a_value_is_read_from_the_environment_once() {
        with("RAG_TEST_CACHED", Some("first"), || {
            assert_eq!(optional_string("RAG_TEST_CACHED").as_deref(), Some("first"));
            // Changing the variable behind the cache's back is exactly what a
            // running process never does, and what tests must reset for.
            std::env::set_var("RAG_TEST_CACHED", "second");
            assert_eq!(optional_string("RAG_TEST_CACHED").as_deref(), Some("first"));
            reset_cache();
            assert_eq!(optional_string("RAG_TEST_CACHED").as_deref(), Some("second"));
        });
    }
}
