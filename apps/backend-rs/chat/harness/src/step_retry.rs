//! A step that failed on its way to the model, and whether it is asked again
//! (chat-upstream-errors-2026-12-09.md).
//!
//! A step is asked again only when the same step may pass: AI-Router not
//! reached or its answer broken off, a row that failed in a way that may not
//! happen again (`upstream_error`), a row or model busy for now. Never when the
//! model's server refused the request itself (`upstream_refused`) or said
//! nothing for its whole limit (`upstream_silent`, AI-Router's 900 s silence),
//! which a step asked again meets the same. The tries are one place, here: an
//! AI-Router asks its row once (stream-whole-timeout-2026-12-09.md in its
//! repository), so a failure is not tried ten times ten.

use llm_wire::chat_error::{ChatError, ChatFailure};
use std::time::Duration;

/// How many times one step is asked again at most, after its first try: the
/// user's "about ten times" (12-09).
pub const STEP_RETRIES: usize = 10;

/// The waits before the retries: 2, 4, 8, 16 seconds, then 30 each (about 3.5
/// minutes for all ten). A busy row's own wait is kept when longer.
const WAITS: [u64; 4] = [2, 4, 8, 16];
const LONGEST_WAIT: Duration = Duration::from_secs(30);

/// AI-Router's codes of a failure the same step asked again may pass, and how
/// long it says to wait at least (its `Retry-After`, which the wire does not
/// hand on: the values AI-Router sends with them).
const PASSING_CODES: [(&str, u64); 9] = [
    ("upstream_error", 0),
    ("model_busy", 5),
    ("rows_busy", 5),
    ("model_down", 5),
    ("queue_full", 5),
    ("unavailable", 5),
    ("too_many_running", 1),
    ("rate_limited", 5),
    ("internal", 0),
];

/// Why a step failed, and whether it is asked again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepFailure {
    /// The words the turn ends with when it is not asked again (`shown_error`
    /// reads them).
    pub said: String,
    /// `Some(at_least)`: the same step asked again may pass, after this at
    /// least. `None`: it fails the same.
    pub again: Option<Duration>,
}

impl StepFailure {
    /// A failure the same step meets again.
    pub fn last(said: impl Into<String>) -> Self {
        Self { said: said.into(), again: None }
    }

    /// A failure the same step asked again may not meet.
    pub fn passing(said: impl Into<String>, at_least: Duration) -> Self {
        Self { said: said.into(), again: Some(at_least) }
    }

    /// What AI-Router said with `code`: a failure that may pass when its code is one
    /// of [`PASSING_CODES`].
    pub fn of_code(said: impl Into<String>, code: Option<&str>) -> Self {
        match code.and_then(|code| PASSING_CODES.iter().find(|(passing, _)| *passing == code)) {
            Some((_, wait)) => Self::passing(said, Duration::from_secs(*wait)),
            None => Self::last(said),
        }
    }

    /// A step on a model's server of its own (not AI-Router): a connection that
    /// broke may pass, a refusal or a silence does not.
    pub fn of_chat(error: ChatError) -> Self {
        match error.failure {
            ChatFailure::Broken => Self::passing(error.said, Duration::ZERO),
            ChatFailure::Refused | ChatFailure::Silent => Self::last(error.said),
        }
    }
}

/// A failure of no known kind: not asked again.
impl From<String> for StepFailure {
    fn from(said: String) -> Self {
        Self::last(said)
    }
}

/// How long to wait before retry `retry` (1 for the first): [`WAITS`], then
/// [`LONGEST_WAIT`], never less than the failure's own `at_least`.
pub fn wait_before(retry: usize, at_least: Duration) -> Duration {
    let wait = WAITS.get(retry.saturating_sub(1)).map_or(LONGEST_WAIT, |seconds| Duration::from_secs(*seconds));
    wait.max(at_least)
}

/// The wait the loop sleeps: [`wait_before`]. In this crate's tests a second of
/// it is a millisecond, so a turn that is asked again ten times does not take
/// minutes; the schedule is the same (`the_waits_grow_to_half_a_minute_and_keep_a_longer_one`).
pub fn pause_before(retry: usize, at_least: Duration) -> Duration {
    let wait = wait_before(retry, at_least);
    if cfg!(test) {
        wait / 1000
    } else {
        wait
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failure_that_may_pass_is_one_of_its_codes() {
        for code in ["upstream_error", "model_busy", "rows_busy", "queue_full", "too_many_running", "internal"] {
            assert!(StepFailure::of_code("x", Some(code)).again.is_some(), "{code}");
        }
        for code in ["upstream_refused", "upstream_silent", "model_not_found", "invalid_request", "window_required"] {
            assert_eq!(StepFailure::of_code("x", Some(code)).again, None, "{code}");
        }
        assert_eq!(StepFailure::of_code("x", None).again, None, "no code, no knowing");
        assert_eq!(StepFailure::of_code("x", Some("model_busy")).again, Some(Duration::from_secs(5)), "AI-Router's Retry-After");
    }

    #[test]
    fn a_step_of_its_own_server_is_asked_again_when_its_connection_broke() {
        assert_eq!(StepFailure::of_chat(ChatError::broken("reset")).again, Some(Duration::ZERO));
        assert_eq!(StepFailure::of_chat(ChatError::refused("HTTP 400")).again, None);
        assert_eq!(StepFailure::of_chat(ChatError::silent("nothing came")).again, None);
    }

    #[test]
    fn the_waits_grow_to_half_a_minute_and_keep_a_longer_one() {
        let waits: Vec<u64> = (1..=STEP_RETRIES).map(|retry| wait_before(retry, Duration::ZERO).as_secs()).collect();
        assert_eq!(waits, [2, 4, 8, 16, 30, 30, 30, 30, 30, 30]);
        assert_eq!(wait_before(1, Duration::from_secs(5)), Duration::from_secs(5));
        assert_eq!(waits.iter().sum::<u64>(), 210, "about three and a half minutes for all ten");
    }
}
