//! A step that failed on its way to the model is asked again, whatever the
//! failure (chat-upstream-errors-2026-12-09.md, and the user's "すべてのエラーで
//! 10 回やり直して" of 12-09: a model's server answered its own crash as a
//! refusal, HTTP 400, and the step was not asked again;
//! chat-retry-not-triggered-2026-12-09.md). The tries are one place, here: an
//! AI-Router asks its row once (stream-whole-timeout-2026-12-09.md in its
//! repository), so a failure is not tried ten times ten.

use llm_wire::chat_error::ChatError;
use std::time::Duration;

/// How many times one step is asked again at most, after its first try: the
/// user's "10 回" (12-09).
pub const STEP_RETRIES: usize = 10;

/// The waits before the retries: 2, 4, 8, 16 seconds, then 30 each (about 3.5
/// minutes for all ten). A busy row's own wait is kept when longer.
const WAITS: [u64; 4] = [2, 4, 8, 16];
const LONGEST_WAIT: Duration = Duration::from_secs(30);

/// AI-Router's codes of a wait it says to keep before asking again (its
/// `Retry-After`, which the wire does not hand on: the values AI-Router sends
/// with them).
const BUSY_WAITS: [(&str, u64); 7] = [
    ("model_busy", 5),
    ("rows_busy", 5),
    ("model_down", 5),
    ("queue_full", 5),
    ("unavailable", 5),
    ("too_many_running", 1),
    ("rate_limited", 5),
];

/// Why a step failed, and how long to wait at least before it is asked again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StepFailure {
    /// The words the turn ends with when the retries are used up
    /// (`shown_error` reads them).
    pub said: String,
    /// The wait the failure itself asks for, before the schedule's
    /// ([`wait_before`]).
    pub at_least: Duration,
}

impl StepFailure {
    /// A failure with no wait of its own.
    pub fn new(said: impl Into<String>) -> Self {
        Self { said: said.into(), at_least: Duration::ZERO }
    }

    /// What AI-Router said with `code`: a busy code keeps AI-Router's wait.
    pub fn of_code(said: impl Into<String>, code: Option<&str>) -> Self {
        let wait = code.and_then(|code| BUSY_WAITS.iter().find(|(busy, _)| *busy == code)).map_or(0, |(_, wait)| *wait);
        Self { said: said.into(), at_least: Duration::from_secs(wait) }
    }

    /// A step on a model's server of its own (not AI-Router).
    pub fn of_chat(error: ChatError) -> Self {
        Self::new(error.said)
    }
}

impl From<String> for StepFailure {
    fn from(said: String) -> Self {
        Self::new(said)
    }
}

/// How long to wait before retry `retry` (1 for the first): [`WAITS`], then
/// [`LONGEST_WAIT`], never less than the failure's own `at_least`.
pub fn wait_before(retry: usize, at_least: Duration) -> Duration {
    let wait = WAITS.get(retry.saturating_sub(1)).map_or(LONGEST_WAIT, |seconds| Duration::from_secs(*seconds));
    wait.max(at_least)
}

/// The wait the loop sleeps: [`wait_before`]. In the tests (this crate's, and
/// the backend's, which build it with `test-support`) a second of it is a
/// millisecond, so a turn whose fake model fails does not take minutes; the
/// schedule is the same (`the_waits_grow_to_half_a_minute_and_keep_a_longer_one`).
pub fn pause_before(retry: usize, at_least: Duration) -> Duration {
    let wait = wait_before(retry, at_least);
    if cfg!(any(test, feature = "test-support")) {
        wait / 1000
    } else {
        wait
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_busy_code_keeps_its_wait_and_any_other_failure_waits_the_schedule() {
        for code in ["model_busy", "rows_busy", "queue_full", "rate_limited"] {
            assert_eq!(StepFailure::of_code("x", Some(code)).at_least, Duration::from_secs(5), "{code}: AI-Router's Retry-After");
        }
        for code in [Some("upstream_error"), Some("upstream_refused"), Some("upstream_silent"), Some("invalid_request"), None] {
            assert_eq!(StepFailure::of_code("x", code).at_least, Duration::ZERO, "{code:?}");
        }
        assert_eq!(StepFailure::of_chat(ChatError::refused("HTTP 400")), StepFailure::new("HTTP 400"));
    }

    #[test]
    fn the_waits_grow_to_half_a_minute_and_keep_a_longer_one() {
        let waits: Vec<u64> = (1..=STEP_RETRIES).map(|retry| wait_before(retry, Duration::ZERO).as_secs()).collect();
        assert_eq!(waits, [2, 4, 8, 16, 30, 30, 30, 30, 30, 30]);
        assert_eq!(wait_before(1, Duration::from_secs(5)), Duration::from_secs(5));
        assert_eq!(waits.iter().sum::<u64>(), 210, "about three and a half minutes for all ten");
    }
}
