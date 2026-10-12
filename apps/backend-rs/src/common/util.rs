// ---------------------------------------------------------------------------
// Brute-force throttling for public password checks (share / page links).
//
// Fixed-window, in-memory, keyed by the caller-supplied key (e.g. share token).
// Argon2 already makes each guess expensive, but without a cap an attacker who
// holds a public link can still grind offline-speed guesses. This bounds guesses
// per window per link. Per-process only — good enough for a self-hosted instance.
// ---------------------------------------------------------------------------

struct PasswordAttempts {
    count: u32,
    window_start: std::time::Instant,
}

fn password_attempt_store(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, PasswordAttempts>> {
    static STORE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, PasswordAttempts>>,
    > = std::sync::OnceLock::new();
    STORE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// Attempts allowed per (link, client IP) window.
pub const PASSWORD_MAX_ATTEMPTS: u32 = 10;
/// Failures a link takes from all its visitors together before it starts to
/// pace the next attempts (see [`pace_password_attempt`]).
pub const PASSWORD_FREE_FAILURES_PER_LINK: u32 = 20;
/// Gap between two checks on a link that is being paced.
const PASSWORD_PACE_STEP: std::time::Duration = std::time::Duration::from_secs(1);
/// The longest a check waits for its turn on a paced link. Past it the
/// request is refused instead (the queue is full).
const PASSWORD_PACE_MAX_WAIT: std::time::Duration = std::time::Duration::from_secs(15);
/// How long a source that gave the right password stays out of the pacing.
const PASSWORD_TRUST_SECS: u64 = 3600;
const PASSWORD_TRUST_MAX_ENTRIES: usize = 4096;
const PASSWORD_WINDOW_SECS: u64 = 300;

/// One password attempt, counted before it is checked (security-review-2026-10-12.md
/// SE-74). The budgets used to be read from the failures recorded so far, and
/// a failure was recorded only after the check (Argon2 behind a queue, or a
/// bind with the directory), so every attempt that arrived while others were
/// still being checked saw the same count and was checked too. Now
/// [`reserve_password_attempt`] tests the budgets and adds one to every key in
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
    keys: Vec<String>,
    /// What each key held before this attempt was added.
    before: Vec<u32>,
    checking: bool,
    settled: bool,
}

/// Count one attempt against every key in `keys` unless one of the keys with
/// a budget (`Some(max)`) has already used it up in the current window; then
/// nothing is counted and the answer is the seconds until that window ends.
/// The test and the counting are one step. Call before checking.
pub fn reserve_password_attempt(keys: &[(&str, Option<u32>)]) -> Result<PasswordReservation, u64> {
    // A poisoned table cannot be trusted to count, so it refuses.
    let Ok(mut store) = password_attempt_store().lock() else {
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
    let now = std::time::Instant::now();
    let mut before = Vec::with_capacity(keys.len());
    for (key, _) in keys {
        let entry = store.entry((*key).to_string()).or_insert(PasswordAttempts {
            count: 0,
            window_start: now,
        });
        before.push(entry.count);
        entry.count = entry.count.saturating_add(1);
    }
    Ok(PasswordReservation {
        keys: keys.iter().map(|(key, _)| (*key).to_string()).collect(),
        before,
        checking: false,
        settled: false,
    })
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
                forgive_failed_passwords(key, 1);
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
            forgive_failed_passwords(key, 1);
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

/// How many failures `key` holds in its current window.
pub fn failed_password_count(key: &str) -> u32 {
    let Ok(store) = password_attempt_store().lock() else {
        return 0;
    };
    store
        .get(key)
        .filter(|entry| entry.window_start.elapsed().as_secs() < PASSWORD_WINDOW_SECS)
        .map_or(0, |entry| entry.count)
}

/// Take `count` failures back from `key`, leaving the rest of its window.
pub fn forgive_failed_passwords(key: &str, count: u32) {
    if count == 0 {
        return;
    }
    if let Ok(mut store) = password_attempt_store().lock() {
        if let Some(entry) = store.get_mut(key) {
            entry.count = entry.count.saturating_sub(count);
        }
    }
}

/// Clear the attempt counter for `key` after a successful verification.
pub fn clear_password_attempts(key: &str) {
    if let Ok(mut store) = password_attempt_store().lock() {
        store.remove(key);
    }
}

/// What a link's password check does with the next attempt.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasswordGate {
    /// Check now.
    Open,
    /// The link is being guessed at: check after this long.
    Wait(std::time::Duration),
    /// So many attempts are already waiting that this one is turned away.
    Refused { retry_after_secs: u64 },
}

fn password_pace_store(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>> {
    static STORE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
    > = std::sync::OnceLock::new();
    STORE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

fn password_trust_store(
) -> &'static std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>> {
    static STORE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
    > = std::sync::OnceLock::new();
    STORE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// The link-wide part of the password budget (security-review-2026-10-10.md
/// SD-13). It used to refuse everyone once the link had 200 failures in a
/// window, so a stranger with a few addresses (or one IPv6 /64) could keep
/// the real viewers out for as long as they liked. Now the link only slows
/// down: after [`PASSWORD_FREE_FAILURES_PER_LINK`] failures, checks take
/// turns one [`PASSWORD_PACE_STEP`] apart, whoever sends them, which bounds
/// the guessing rate of every address together. Someone who has already
/// given the right password from this source ([`trust_password_source`])
/// is not held back, and the wait is capped; only a queue longer than the
/// cap turns an attempt away. Call before checking, with the link's key and
/// the source's key from [`crate::api::util::password_attempt_keys`], and the
/// failures the link held before this attempt was reserved
/// ([`PasswordReservation::count_before`]: the checks still running count).
pub fn pace_password_attempt(link_key: &str, source_key: &str, link_failures: u32) -> PasswordGate {
    pace_password_attempt_at(link_key, source_key, link_failures, std::time::Instant::now())
}

fn pace_password_attempt_at(
    link_key: &str,
    source_key: &str,
    link_failures: u32,
    now: std::time::Instant,
) -> PasswordGate {
    if link_failures < PASSWORD_FREE_FAILURES_PER_LINK || source_is_trusted(source_key, now) {
        return PasswordGate::Open;
    }
    let Ok(mut turns) = password_pace_store().lock() else {
        return PasswordGate::Open;
    };
    // Forget links whose turns have all passed (by the real clock: `now` may
    // be a test's).
    let real = std::time::Instant::now();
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

fn source_is_trusted(source_key: &str, now: std::time::Instant) -> bool {
    password_trust_store()
        .lock()
        .ok()
        .and_then(|trusted| trusted.get(source_key).copied())
        .is_some_and(|until| until > now)
}

/// Remember that `source_key` gave the right password: for an hour its
/// attempts are not paced by the link's failures.
pub fn trust_password_source(source_key: &str) {
    trust_password_source_at(source_key, std::time::Instant::now());
}

fn trust_password_source_at(source_key: &str, now: std::time::Instant) {
    if let Ok(mut trusted) = password_trust_store().lock() {
        insert_trusted(&mut trusted, source_key, now);
    }
}

fn insert_trusted(
    trusted: &mut std::collections::HashMap<String, std::time::Instant>,
    source_key: &str,
    now: std::time::Instant,
) {
    if trusted.len() >= PASSWORD_TRUST_MAX_ENTRIES {
        trusted.retain(|_, until| *until > now);
    }
    if trusted.len() >= PASSWORD_TRUST_MAX_ENTRIES {
        // Still full of live entries: forget the one that ends first.
        if let Some(oldest) = trusted.iter().min_by_key(|(_, until)| **until).map(|(k, _)| k.clone()) {
            trusted.remove(&oldest);
        }
    }
    trusted.insert(
        source_key.to_string(),
        now + std::time::Duration::from_secs(PASSWORD_TRUST_SECS),
    );
}

/// How many Argon2 runs go at once (19 MiB each, tens of milliseconds of
/// CPU). The check used to run on the async workers, which bounded it by
/// their number; on blocking threads it needs a bound of its own, or a
/// burst of requests holds hundreds of runs (and their memory) at the same
/// time.
fn argon2_slots() -> std::sync::Arc<tokio::sync::Semaphore> {
    static SLOTS: std::sync::OnceLock<std::sync::Arc<tokio::sync::Semaphore>> =
        std::sync::OnceLock::new();
    SLOTS
        .get_or_init(|| {
            let cores = std::thread::available_parallelism().map_or(2, |n| n.get());
            std::sync::Arc::new(tokio::sync::Semaphore::new(cores.clamp(2, 8)))
        })
        .clone()
}

/// Run `work` (Argon2) on a blocking thread, holding one of the slots until
/// it has finished, even if the caller goes away meanwhile.
async fn argon2_blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    let permit = argon2_slots().acquire_owned().await.ok()?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        work()
    })
    .await
    .ok()
}

/// [`verify_password`] without holding an async worker.
pub async fn verify_password_blocking(password: String, stored: String) -> bool {
    argon2_blocking(move || verify_password(&password, &stored)).await.unwrap_or(false)
}

/// The index of the first of `stored` that `password` matches, checked in
/// one blocking task (security-review-2026-10-10.md SD-30: a share that is
/// asked for again compares against the caller's own shares of the target).
pub async fn find_matching_password_blocking(password: String, stored: Vec<String>) -> Option<usize> {
    argon2_blocking(move || stored.iter().position(|hash| verify_password(&password, hash)))
        .await
        .flatten()
}

/// [`hash_password`] without holding an async worker.
pub async fn hash_password_blocking(password: String) -> Option<String> {
    argon2_blocking(move || hash_password(&password)).await
}

pub fn is_text_content(data: &[u8]) -> bool {
    // Check first 1024 bytes for null byte
    let check_len = std::cmp::min(data.len(), 1024);
    if check_len == 0 {
        return true;
    } // empty file is technically text

    let chunk = &data[..check_len];
    if chunk.contains(&0) {
        return false;
    }

    // Additional heuristics can be added here
    true
}

/// Hash a password for storage using Argon2id with a random per-record salt.
/// Returns a self-describing PHC string (e.g. `$argon2id$v=19$...`).
pub fn hash_password(password: &str) -> String {
    use argon2::password_hash::{rand_core::OsRng, PasswordHasher, SaltString};
    use argon2::Argon2;
    let salt = SaltString::generate(&mut OsRng);
    // The error cases are invalid parameters, salt or output length, all of
    // which are fixed here — so this cannot fail for any input. It used to
    // fall back to an unsalted SHA-256 instead, which would have silently
    // stored a weaker hash than the caller asked for.
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .expect("Argon2id with default parameters and a generated salt cannot fail")
        .to_string()
}

/// Verify a password against a stored Argon2 PHC hash, in constant time.
/// Anything that is not a PHC string is refused rather than compared against
/// some other scheme.
pub fn verify_password(password: &str, stored: &str) -> bool {
    use argon2::password_hash::{PasswordHash, PasswordVerifier};
    use argon2::Argon2;
    match PasswordHash::new(stored) {
        Ok(parsed) => Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok(),
        Err(_) => false,
    }
}

/// Constant-time byte comparison to avoid timing side channels.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    use subtle::ConstantTimeEq;
    if a.len() != b.len() {
        return false;
    }
    a.ct_eq(b).into()
}

/// Server-side secret used to sign share/page verification cookies. Read from
/// `FS_SHARE_COOKIE_SECRET` (generated by the setup script) so verification
/// survives restarts. Without it a per-process random key is used and a
/// warning is logged: viewers of password-protected links then have to
/// re-enter the password after every backend restart. Deliberately *not*
/// shared with any other signing purpose (WOPI, sessions) so one leaked
/// secret cannot forge the others.
fn cookie_signing_secret() -> &'static [u8] {
    use std::sync::OnceLock;
    static SECRET: OnceLock<Vec<u8>> = OnceLock::new();
    SECRET.get_or_init(|| {
        if let Some(s) = crate::common::env::env_optional_string("FS_SHARE_COOKIE_SECRET") {
            return format!("share-cookie:{s}").into_bytes();
        }
        tracing::warn!(
            source = "API",
            "FS_SHARE_COOKIE_SECRET is not set; share/page password cookies use a per-process key and expire on every restart."
        );
        use rand::RngCore;
        let mut bytes = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut bytes);
        bytes.to_vec()
    })
}

/// Produce an unforgeable verification marker bound to a share/page token
/// and to its current password (`binding` is the stored password hash). A
/// client that never learned the password cannot compute this value because
/// it does not know the server secret, and changing the password changes the
/// hash, so every marker issued for the old one stops verifying.
pub fn sign_access_token(token: &str, binding: &str) -> String {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    let mut mac = Hmac::<Sha256>::new_from_slice(cookie_signing_secret())
        .expect("HMAC accepts keys of any length");
    mac.update(token.as_bytes());
    mac.update(b"\0");
    mac.update(binding.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Opaque, stable handle for a share whose token the caller must not see.
/// The token *is* the share -- whoever holds it acts with its creator's
/// rights -- so people who may revoke a share without owning it (the file's
/// owner or writers) get this instead. The message is domain-separated so it
/// is never equal to the unlock marker [`sign_access_token`] makes.
pub fn share_handle(token: &str) -> String {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    let mut mac = Hmac::<Sha256>::new_from_slice(cookie_signing_secret())
        .expect("HMAC accepts keys of any length");
    mac.update(b"share-handle\0");
    mac.update(token.as_bytes());
    let mut hex = hex::encode(mac.finalize().into_bytes());
    hex.truncate(32);
    hex
}

/// Verify a marker previously issued by [`sign_access_token`] for `token`
/// under the same `binding`.
pub fn verify_access_token(token: &str, binding: &str, provided: &str) -> bool {
    constant_time_eq(sign_access_token(token, binding).as_bytes(), provided.as_bytes())
}

/// JSON text that is safe to paste inside an inline `<script>` element.
/// serde_json leaves `<`, `>` and `&` alone, so a value containing
/// `</script>` would close the element and whatever follows would run as
/// markup on the app origin. U+2028/U+2029 are escaped too: they are legal in
/// JSON strings but line terminators in older JavaScript parsers.
pub fn json_for_script_tag(value: &serde_json::Value) -> String {
    let json = serde_json::to_string(value).unwrap_or_else(|_| "null".to_string());
    let mut out = String::with_capacity(json.len());
    for ch in json.chars() {
        match ch {
            '<' => out.push_str("\\u003c"),
            '>' => out.push_str("\\u003e"),
            '&' => out.push_str("\\u0026"),
            '\u{2028}' => out.push_str("\\u2028"),
            '\u{2029}' => out.push_str("\\u2029"),
            _ => out.push(ch),
        }
    }
    out
}

/// Extract a single cookie value by exact name from a raw `Cookie` header.
pub fn extract_cookie_value<'a>(cookie_header: &'a str, name: &str) -> Option<&'a str> {
    cookie_header.split(';').find_map(|c| {
        let (k, v) = c.trim().split_once('=')?;
        if k == name {
            Some(v)
        } else {
            None
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn script_json_cannot_close_the_script_element() {
        let value = serde_json::json!({
            "error": "</script><script>alert(1)</script> & \u{2028}",
        });
        let text = json_for_script_tag(&value);
        assert!(!text.contains('<'));
        assert!(!text.contains('>'));
        assert!(!text.contains('&'));
        assert!(!text.contains('\u{2028}'));
        let back: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(back, value);
    }

    fn now() -> std::time::Instant {
        std::time::Instant::now()
    }

    #[test]
    fn a_link_below_its_free_failures_is_never_paced() {
        let at = now();
        for _ in 0..50 {
            assert_eq!(
                pace_password_attempt_at("pace-free", "src", PASSWORD_FREE_FAILURES_PER_LINK - 1, at),
                PasswordGate::Open
            );
        }
    }

    #[test]
    fn a_guessed_link_takes_turns_and_does_not_lock_anyone_out() {
        let at = now();
        let failures = PASSWORD_FREE_FAILURES_PER_LINK;
        // The first one goes straight through, the next ones wait one step
        // longer each: the link is slowed, not closed.
        assert_eq!(pace_password_attempt_at("pace-slow", "a", failures, at), PasswordGate::Open);
        for i in 1..=5u64 {
            assert_eq!(
                pace_password_attempt_at("pace-slow", &format!("s{i}"), failures, at),
                PasswordGate::Wait(PASSWORD_PACE_STEP * i as u32)
            );
        }
        // Time passing frees the turns again.
        let later = at + std::time::Duration::from_secs(30);
        assert_eq!(pace_password_attempt_at("pace-slow", "late", failures, later), PasswordGate::Open);
    }

    #[test]
    fn only_a_queue_longer_than_the_cap_is_turned_away() {
        let at = now();
        let failures = PASSWORD_FREE_FAILURES_PER_LINK + 100;
        let mut refused = 0;
        for i in 0..40 {
            match pace_password_attempt_at("pace-full", &format!("s{i}"), failures, at) {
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
        let at = now();
        let failures = PASSWORD_FREE_FAILURES_PER_LINK + 100;
        for i in 0..40 {
            let _ = pace_password_attempt_at("pace-trust", &format!("s{i}"), failures, at);
        }
        trust_password_source_at("pace-trusted-source", at);
        assert_eq!(
            pace_password_attempt_at("pace-trust", "pace-trusted-source", failures, at),
            PasswordGate::Open
        );
        // The trust ends with the hour.
        let after = at + std::time::Duration::from_secs(PASSWORD_TRUST_SECS + 1);
        assert!(!source_is_trusted("pace-trusted-source", after));
    }

    /// SE-74: an attempt that has not been checked yet is already counted.
    #[test]
    fn a_reserved_attempt_counts_before_it_is_checked() {
        let key = "se74-reserved";
        let held: Vec<_> = (0..3)
            .map(|_| reserve_password_attempt(&[(key, Some(3))]).ok().unwrap())
            .collect();
        assert_eq!(failed_password_count(key), 3);
        // Nobody settled the three, and the fourth is turned away.
        assert!(matches!(reserve_password_attempt(&[(key, Some(3))]), Err(retry) if retry > 0));
        assert_eq!(failed_password_count(key), 3);
        // A wrong guess keeps its place; a right one (or an attempt that
        // was not made) opens a place again.
        let mut held = held.into_iter();
        held.next().unwrap().keep();
        held.next().unwrap().give_back(&[key]);
        assert_eq!(failed_password_count(key), 2);
        assert!(reserve_password_attempt(&[(key, Some(3))]).is_ok());
        drop(held);
    }

    #[test]
    fn a_refused_reservation_counts_nothing_on_any_key() {
        let (full, other) = ("se74-refused-full", "se74-refused-other");
        let _held = reserve_password_attempt(&[(full, Some(1))]).ok().unwrap();
        assert!(reserve_password_attempt(&[(other, None), (full, Some(1))]).is_err());
        assert_eq!(failed_password_count(other), 0);
    }

    #[test]
    fn a_reservation_dropped_unsettled_keeps_its_count_only_once_the_check_began() {
        let (waiting, checking) = ("se74-drop-waiting", "se74-drop-checking");
        drop(reserve_password_attempt(&[(waiting, Some(5))]).ok().unwrap());
        assert_eq!(failed_password_count(waiting), 0);
        let mut attempt = reserve_password_attempt(&[(checking, Some(5))]).ok().unwrap();
        attempt.start_check();
        drop(attempt);
        assert_eq!(failed_password_count(checking), 1);
    }

    /// The link-wide pacing sees the attempts that are still being checked:
    /// the 21st to arrive is paced whether or not the first 20 are done.
    #[test]
    fn a_burst_on_one_link_is_paced_before_any_of_it_is_checked() {
        let link = "se74-burst-link";
        let at = now();
        let mut open = 0;
        let mut held = Vec::new();
        for i in 0..30 {
            let source = format!("se74-burst-source-{i}");
            let attempt = reserve_password_attempt(&[(&source, Some(PASSWORD_MAX_ATTEMPTS)), (link, None)])
                .ok()
                .unwrap();
            match pace_password_attempt_at(link, &source, attempt.count_before(link), at) {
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
        let mut table = std::collections::HashMap::new();
        for i in 0..(PASSWORD_TRUST_MAX_ENTRIES + 50) {
            insert_trusted(&mut table, &format!("bounded-{i}"), at);
        }
        assert!(table.len() <= PASSWORD_TRUST_MAX_ENTRIES);
    }
}

