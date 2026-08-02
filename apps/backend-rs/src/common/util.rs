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

const PASSWORD_MAX_ATTEMPTS: u32 = 10;
const PASSWORD_WINDOW_SECS: u64 = 300;

/// Returns `Some(retry_after_secs)` if `key` has already exhausted its attempt
/// budget for the current window, otherwise `None`. Call before verifying.
pub fn password_rate_limited(key: &str) -> Option<u64> {
    let mut store = password_attempt_store().lock().ok()?;
    store.retain(|_, r| r.window_start.elapsed().as_secs() < PASSWORD_WINDOW_SECS);
    let entry = store.get(key)?;
    if entry.count >= PASSWORD_MAX_ATTEMPTS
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
    match Argon2::default().hash_password(password.as_bytes(), &salt) {
        Ok(hash) => hash.to_string(),
        // Argon2 with defaults does not fail in practice; fall back to the
        // legacy scheme only so this function stays infallible.
        Err(_) => legacy_sha256_hex(password),
    }
}

/// Verify a password against a stored hash. Accepts both the current Argon2
/// PHC format and legacy unsalted SHA-256 hex hashes (for shares/pages created
/// before the KDF upgrade), always comparing in constant time.
pub fn verify_password(password: &str, stored: &str) -> bool {
    if stored.starts_with("$argon2") {
        use argon2::password_hash::{PasswordHash, PasswordVerifier};
        use argon2::Argon2;
        match PasswordHash::new(stored) {
            Ok(parsed) => Argon2::default()
                .verify_password(password.as_bytes(), &parsed)
                .is_ok(),
            Err(_) => false,
        }
    } else {
        let computed = legacy_sha256_hex(password);
        constant_time_eq(computed.as_bytes(), stored.as_bytes())
    }
}

fn legacy_sha256_hex(password: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(password.as_bytes());
    format!("{:x}", hasher.finalize())
}

/// Constant-time byte comparison to avoid timing side channels.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    use subtle::ConstantTimeEq;
    if a.len() != b.len() {
        return false;
    }
    a.ct_eq(b).into()
}

/// Server-side secret used to sign share/page verification cookies. Prefers a
/// stable secret from the environment (so verification survives restarts) and
/// falls back to a per-process random key. Never derived from anything a client
/// can observe.
fn cookie_signing_secret() -> &'static [u8] {
    use std::sync::OnceLock;
    static SECRET: OnceLock<Vec<u8>> = OnceLock::new();
    SECRET.get_or_init(|| {
        for var in ["FS_SHARE_COOKIE_SECRET", "FS_WOPI_TOKEN_SECRET"] {
            if let Ok(s) = std::env::var(var) {
                let s = s.trim();
                if !s.is_empty() {
                    return format!("share-cookie:{s}").into_bytes();
                }
            }
        }
        use rand::RngCore;
        let mut bytes = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut bytes);
        bytes.to_vec()
    })
}

/// Produce an unforgeable verification marker bound to a share/page token.
/// A client that never learned the password cannot compute this value because
/// it does not know the server secret.
pub fn sign_access_token(token: &str) -> String {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    let mut mac = Hmac::<Sha256>::new_from_slice(cookie_signing_secret())
        .expect("HMAC accepts keys of any length");
    mac.update(token.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Verify a marker previously issued by [`sign_access_token`] for `token`.
pub fn verify_access_token(token: &str, provided: &str) -> bool {
    constant_time_eq(sign_access_token(token).as_bytes(), provided.as_bytes())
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
