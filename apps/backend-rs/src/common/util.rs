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
/// Attempts allowed per link across all clients. Much higher than the per-IP
/// budget so a stranger hammering a link cannot lock out its real viewers,
/// while still capping distributed guessing.
pub const PASSWORD_MAX_ATTEMPTS_PER_LINK: u32 = 200;
const PASSWORD_WINDOW_SECS: u64 = 300;

/// Returns `Some(retry_after_secs)` if `key` has already exhausted its attempt
/// budget for the current window, otherwise `None`. Call before verifying.
pub fn password_rate_limited(key: &str) -> Option<u64> {
    password_rate_limited_with(key, PASSWORD_MAX_ATTEMPTS)
}

/// Same as [`password_rate_limited`] with an explicit attempt budget.
pub fn password_rate_limited_with(key: &str, max_attempts: u32) -> Option<u64> {
    let mut store = password_attempt_store().lock().ok()?;
    store.retain(|_, r| r.window_start.elapsed().as_secs() < PASSWORD_WINDOW_SECS);
    let entry = store.get(key)?;
    if entry.count >= max_attempts
        && entry.window_start.elapsed().as_secs() < PASSWORD_WINDOW_SECS
    {
        Some(PASSWORD_WINDOW_SECS.saturating_sub(entry.window_start.elapsed().as_secs()))
    } else {
        None
    }
}

/// Record a failed password attempt for `key`.
pub fn note_failed_password(key: &str) {
    let Ok(mut store) = password_attempt_store().lock() else {
        return;
    };
    let now = std::time::Instant::now();
    let entry = store.entry(key.to_string()).or_insert(PasswordAttempts {
        count: 0,
        window_start: now,
    });
    if entry.window_start.elapsed().as_secs() >= PASSWORD_WINDOW_SECS {
        entry.count = 0;
        entry.window_start = now;
    }
    entry.count = entry.count.saturating_add(1);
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
}

