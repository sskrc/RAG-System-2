//! The budgets of the password checks the API makes for anyone who asks: a
//! public link's password (a share, a published page) and the directory
//! password of a WebDAV login (security-review-2026-10-06.md SR-9,
//! security-review-fixes-2026-10-10.md SD-13).
//!
//! Fixed windows in memory, keyed by what the caller counts against (a link,
//! a visitor, a user name). Argon2 already makes each guess expensive, but
//! without a cap someone who holds a public link could still grind guesses;
//! this bounds them per window. Each table belongs to the state of the
//! checks that use it (architecture-review-2026-10-10.md AR-7); it is per
//! process, which is enough for a self-hosted instance.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

struct PasswordAttempts {
    count: u32,
    window_start: Instant,
}

type AttemptTable = Arc<Mutex<HashMap<String, PasswordAttempts>>>;

/// Attempts allowed per (link, client IP) window.
pub const PASSWORD_MAX_ATTEMPTS: u32 = 10;
/// Failures a link takes from all its visitors together before it starts to
/// pace the next attempts (see [`PasswordLimits::pace`]).
pub const PASSWORD_FREE_FAILURES_PER_LINK: u32 = 20;
/// Gap between two checks on a link that is being paced.
const PASSWORD_PACE_STEP: Duration = Duration::from_secs(1);
/// The longest a check waits for its turn on a paced link. Past it the
/// request is refused instead (the queue is full).
const PASSWORD_PACE_MAX_WAIT: Duration = Duration::from_secs(15);
/// How long a source that gave the right password stays out of the pacing.
const PASSWORD_TRUST_SECS: u64 = 3600;
const PASSWORD_TRUST_MAX_ENTRIES: usize = 4096;
const PASSWORD_WINDOW_SECS: u64 = 300;

/// The failures counted per key, the turns of the links being paced, and the
/// sources that gave a link's right password.
#[derive(Default)]
pub struct PasswordLimits {
    attempts: AttemptTable,
    turns: Mutex<HashMap<String, Instant>>,
    trusted: Mutex<HashMap<String, Instant>>,
}

/// One password attempt, counted before it is checked (security-review-2026-10-12.md
/// SE-74). The budgets used to be read from the failures recorded so far, and
/// a failure was recorded only after the check (Argon2 behind a queue, or a
/// bind with the directory), so every attempt that arrived while others were
/// still being checked saw the same count and was checked too. Now
/// [`PasswordLimits::reserve`] tests the budgets and adds one to every key in
/// one step under the lock, so an attempt in flight is already a failure for
/// the next one to arrive. The result then settles it: a wrong password
/// keeps the count ([`PasswordReservation::keep`]), a right one or an attempt
/// that was never checked takes it back ([`PasswordReservation::give_back`]).
///
/// An attempt that is dropped without a result (the caller went away, or
/// panicked) while its check was running keeps the count: the check goes on
/// without it. One dropped before [`PasswordReservation::start_check`] (while
/// it waited for its turn) gives it back.
#[must_use = "a reservation that is not settled is settled by its drop"]
pub struct PasswordReservation {
    attempts: AttemptTable,
    keys: Vec<String>,
    /// What each key held before this attempt was added.
    before: Vec<u32>,
    checking: bool,
    settled: bool,
}

/// What a link's password check does with the next attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasswordGate {
    /// Check now.
    Open,
    /// The link is being guessed at: check after this long.
    Wait(Duration),
    /// So many attempts are already waiting that this one is turned away.
    Refused { retry_after_secs: u64 },
}

impl PasswordLimits {
    /// Count one attempt against every key in `keys` unless one of the keys
    /// with a budget (`Some(max)`) has already used it up in the current
    /// window; then nothing is counted and the answer is the seconds until
    /// that window ends. The test and the counting are one step. Call before
    /// checking.
    pub fn reserve(&self, keys: &[(&str, Option<u32>)]) -> Result<PasswordReservation, u64> {
        // A poisoned table cannot be trusted to count, so it refuses.
        let Ok(mut store) = self.attempts.lock() else {
            return Err(PASSWORD_WINDOW_SECS);
        };
        store.retain(|_, r| r.window_start.elapsed().as_secs() < PASSWORD_WINDOW_SECS);
        for (key, max) in keys {
            let Some(max) = max else { continue };
            if let Some(entry) = store.get(*key) {
                if entry.count >= *max {
                    return Err(PASSWORD_WINDOW_SECS.saturating_sub(entry.window_start.elapsed().as_secs()));
                }
            }
        }
        let now = Instant::now();
        let mut before = Vec::with_capacity(keys.len());
        for (key, _) in keys {
            let entry = store
                .entry((*key).to_string())
                .or_insert(PasswordAttempts { count: 0, window_start: now });
            before.push(entry.count);
            entry.count = entry.count.saturating_add(1);
        }
        Ok(PasswordReservation {
            attempts: self.attempts.clone(),
            keys: keys.iter().map(|(key, _)| (*key).to_string()).collect(),
            before,
            checking: false,
            settled: false,
        })
    }

    /// How many failures `key` holds in its current window.
    pub fn failed_count(&self, key: &str) -> u32 {
        let Ok(store) = self.attempts.lock() else {
            return 0;
        };
        store
            .get(key)
            .filter(|entry| entry.window_start.elapsed().as_secs() < PASSWORD_WINDOW_SECS)
            .map_or(0, |entry| entry.count)
    }

    /// Take `count` failures back from `key`, leaving the rest of its window.
    pub fn forgive(&self, key: &str, count: u32) {
        forgive_in(&self.attempts, key, count);
    }

    /// Clear the attempt counter for `key` after a successful verification.
    pub fn clear(&self, key: &str) {
        if let Ok(mut store) = self.attempts.lock() {
            store.remove(key);
        }
    }

    /// The link-wide part of the password budget (security-review-2026-10-10.md
    /// SD-13). It used to refuse everyone once the link had 200 failures in a
    /// window, so a stranger with a few addresses (or one IPv6 /64) could keep
    /// the real viewers out for as long as they liked. Now the link only slows
    /// down: after [`PASSWORD_FREE_FAILURES_PER_LINK`] failures, checks take
    /// turns one [`PASSWORD_PACE_STEP`] apart, whoever sends them, which bounds
    /// the guessing rate of every address together. Someone who has already
    /// given the right password from this source ([`Self::trust_source`])
    /// is not held back, and the wait is capped; only a queue longer than the
    /// cap turns an attempt away. Call before checking, with the link's key and
    /// the source's key, and the failures the link held before this attempt
    /// was reserved ([`PasswordReservation::count_before`]: the checks still
    /// running count).
    pub fn pace(&self, link_key: &str, source_key: &str, link_failures: u32) -> PasswordGate {
        self.pace_at(link_key, source_key, link_failures, Instant::now())
    }

    fn pace_at(&self, link_key: &str, source_key: &str, link_failures: u32, now: Instant) -> PasswordGate {
        if link_failures < PASSWORD_FREE_FAILURES_PER_LINK || self.source_is_trusted(source_key, now) {
            return PasswordGate::Open;
        }
        let Ok(mut turns) = self.turns.lock() else {
            return PasswordGate::Open;
        };
        // Forget links whose turns have all passed (by the real clock: `now` may
        // be a test's).
        let real = Instant::now();
        turns.retain(|_, next| *next > real);
        let next = turns.get(link_key).copied().unwrap_or(now).max(now);
        let wait = next.saturating_duration_since(now);
        if wait > PASSWORD_PACE_MAX_WAIT {
            return PasswordGate::Refused { retry_after_secs: wait.as_secs().max(1) };
        }
        turns.insert(link_key.to_string(), next + PASSWORD_PACE_STEP);
        if wait.is_zero() {
            PasswordGate::Open
        } else {
            PasswordGate::Wait(wait)
        }
    }

    fn source_is_trusted(&self, source_key: &str, now: Instant) -> bool {
        self.trusted
            .lock()
            .ok()
            .and_then(|trusted| trusted.get(source_key).copied())
            .is_some_and(|until| until > now)
    }

    /// Remember that `source_key` gave the right password: for an hour its
    /// attempts are not paced by the link's failures.
    pub fn trust_source(&self, source_key: &str) {
        self.trust_source_at(source_key, Instant::now());
    }

    fn trust_source_at(&self, source_key: &str, now: Instant) {
        if let Ok(mut trusted) = self.trusted.lock() {
            insert_trusted(&mut trusted, source_key, now);
        }
    }
}

fn forgive_in(attempts: &Mutex<HashMap<String, PasswordAttempts>>, key: &str, count: u32) {
    if count == 0 {
        return;
    }
    if let Ok(mut store) = attempts.lock() {
        if let Some(entry) = store.get_mut(key) {
            entry.count = entry.count.saturating_sub(count);
        }
    }
}

fn insert_trusted(trusted: &mut HashMap<String, Instant>, source_key: &str, now: Instant) {
    if trusted.len() >= PASSWORD_TRUST_MAX_ENTRIES {
        trusted.retain(|_, until| *until > now);
    }
    if trusted.len() >= PASSWORD_TRUST_MAX_ENTRIES {
        // Still full of live entries: forget the one that ends first.
        if let Some(oldest) = trusted.iter().min_by_key(|(_, until)| **until).map(|(k, _)| k.clone()) {
            trusted.remove(&oldest);
        }
    }
    trusted.insert(source_key.to_string(), now + Duration::from_secs(PASSWORD_TRUST_SECS));
}

impl PasswordReservation {
    /// What `key` held before this attempt was added to it (0 for a key that
    /// is not in the reservation).
    pub fn count_before(&self, key: &str) -> u32 {
        self.keys.iter().position(|k| k == key).map_or(0, |i| self.before[i])
    }

    /// The check begins: from here the attempt counts even if it is dropped.
    pub fn start_check(&mut self) {
        self.checking = true;
    }

    /// The guess was wrong: every key keeps its count.
    pub fn keep(mut self) {
        self.settled = true;
    }

    /// Take the attempt back from `keys` only; the other keys keep it.
    pub fn give_back(mut self, keys: &[&str]) {
        self.settled = true;
        for key in keys {
            if self.keys.iter().any(|k| k == key) {
                forgive_in(&self.attempts, key, 1);
            }
        }
    }

    /// The attempt was not made after all: take it back from every key.
    pub fn give_back_all(mut self) {
        self.settled = true;
        self.take_back_all();
    }

    fn take_back_all(&self) {
        for key in &self.keys {
            forgive_in(&self.attempts, key, 1);
        }
    }
}

impl Drop for PasswordReservation {
    fn drop(&mut self) {
        if !self.settled && !self.checking {
            self.take_back_all();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn now() -> Instant {
        Instant::now()
    }

    #[test]
    fn a_link_below_its_free_failures_is_never_paced() {
        let limits = PasswordLimits::default();
        let at = now();
        for _ in 0..50 {
            assert_eq!(
                limits.pace_at("pace-free", "src", PASSWORD_FREE_FAILURES_PER_LINK - 1, at),
                PasswordGate::Open
            );
        }
    }

    #[test]
    fn a_guessed_link_takes_turns_and_does_not_lock_anyone_out() {
        let limits = PasswordLimits::default();
        let at = now();
        let failures = PASSWORD_FREE_FAILURES_PER_LINK;
        // The first one goes straight through, the next ones wait one step
        // longer each: the link is slowed, not closed.
        assert_eq!(limits.pace_at("pace-slow", "a", failures, at), PasswordGate::Open);
        for i in 1..=5u64 {
            assert_eq!(
                limits.pace_at("pace-slow", &format!("s{i}"), failures, at),
                PasswordGate::Wait(PASSWORD_PACE_STEP * i as u32)
            );
        }
        // Time passing frees the turns again.
        let later = at + Duration::from_secs(30);
        assert_eq!(limits.pace_at("pace-slow", "late", failures, later), PasswordGate::Open);
    }

    #[test]
    fn only_a_queue_longer_than_the_cap_is_turned_away() {
        let limits = PasswordLimits::default();
        let at = now();
        let failures = PASSWORD_FREE_FAILURES_PER_LINK + 100;
        let mut refused = 0;
        for i in 0..40 {
            match limits.pace_at("pace-full", &format!("s{i}"), failures, at) {
                PasswordGate::Refused { retry_after_secs } => {
                    assert!(retry_after_secs >= 1);
                    refused += 1;
                }
                PasswordGate::Wait(wait) => assert!(wait <= PASSWORD_PACE_MAX_WAIT),
                PasswordGate::Open => {}
            }
        }
        // 1 immediate + 15 waiting; the rest are refused.
        assert_eq!(refused, 40 - 16);
    }

    #[test]
    fn a_source_that_gave_the_right_password_is_not_paced() {
        let limits = PasswordLimits::default();
        let at = now();
        let failures = PASSWORD_FREE_FAILURES_PER_LINK + 100;
        for i in 0..40 {
            let _ = limits.pace_at("pace-trust", &format!("s{i}"), failures, at);
        }
        limits.trust_source_at("pace-trusted-source", at);
        assert_eq!(limits.pace_at("pace-trust", "pace-trusted-source", failures, at), PasswordGate::Open);
        // The trust ends with the hour.
        let after = at + Duration::from_secs(PASSWORD_TRUST_SECS + 1);
        assert!(!limits.source_is_trusted("pace-trusted-source", after));
    }

    /// SE-74: an attempt that has not been checked yet is already counted.
    #[test]
    fn a_reserved_attempt_counts_before_it_is_checked() {
        let limits = PasswordLimits::default();
        let key = "se74-reserved";
        let held: Vec<_> = (0..3).map(|_| limits.reserve(&[(key, Some(3))]).ok().unwrap()).collect();
        assert_eq!(limits.failed_count(key), 3);
        // Nobody settled the three, and the fourth is turned away.
        assert!(matches!(limits.reserve(&[(key, Some(3))]), Err(retry) if retry > 0));
        assert_eq!(limits.failed_count(key), 3);
        // A wrong guess keeps its place; a right one (or an attempt that
        // was not made) opens a place again.
        let mut held = held.into_iter();
        held.next().unwrap().keep();
        held.next().unwrap().give_back(&[key]);
        assert_eq!(limits.failed_count(key), 2);
        assert!(limits.reserve(&[(key, Some(3))]).is_ok());
        drop(held);
    }

    #[test]
    fn a_refused_reservation_counts_nothing_on_any_key() {
        let limits = PasswordLimits::default();
        let (full, other) = ("se74-refused-full", "se74-refused-other");
        let _held = limits.reserve(&[(full, Some(1))]).ok().unwrap();
        assert!(limits.reserve(&[(other, None), (full, Some(1))]).is_err());
        assert_eq!(limits.failed_count(other), 0);
    }

    #[test]
    fn a_reservation_dropped_unsettled_keeps_its_count_only_once_the_check_began() {
        let limits = PasswordLimits::default();
        let (waiting, checking) = ("se74-drop-waiting", "se74-drop-checking");
        drop(limits.reserve(&[(waiting, Some(5))]).ok().unwrap());
        assert_eq!(limits.failed_count(waiting), 0);
        let mut attempt = limits.reserve(&[(checking, Some(5))]).ok().unwrap();
        attempt.start_check();
        drop(attempt);
        assert_eq!(limits.failed_count(checking), 1);
    }

    /// The link-wide pacing sees the attempts that are still being checked:
    /// the 21st to arrive is paced whether or not the first 20 are done.
    #[test]
    fn a_burst_on_one_link_is_paced_before_any_of_it_is_checked() {
        let limits = PasswordLimits::default();
        let link = "se74-burst-link";
        let at = now();
        let mut open = 0;
        let mut held = Vec::new();
        for i in 0..30 {
            let source = format!("se74-burst-source-{i}");
            let attempt = limits.reserve(&[(&source, Some(PASSWORD_MAX_ATTEMPTS)), (link, None)]).ok().unwrap();
            match limits.pace_at(link, &source, attempt.count_before(link), at) {
                PasswordGate::Open => open += 1,
                PasswordGate::Wait(_) | PasswordGate::Refused { .. } => {}
            }
            held.push(attempt);
        }
        // 20 free ones and the first of the paced turns go straight through.
        assert_eq!(open, PASSWORD_FREE_FAILURES_PER_LINK + 1);
    }

    #[test]
    fn the_trust_table_stays_bounded() {
        let at = now();
        let mut table = HashMap::new();
        for i in 0..(PASSWORD_TRUST_MAX_ENTRIES + 50) {
            insert_trusted(&mut table, &format!("bounded-{i}"), at);
        }
        assert!(table.len() <= PASSWORD_TRUST_MAX_ENTRIES);
    }
}
