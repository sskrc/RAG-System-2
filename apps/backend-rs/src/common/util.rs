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

/// SHA-256 of a file's contents as lowercase hex, streamed in 1 MiB chunks so
/// arbitrarily large files never have to be resident in memory.
pub fn sha256_file_hex(path: &std::path::Path) -> std::io::Result<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    const CHUNK: usize = 1 << 20;
    let file = std::fs::File::open(path)?;
    let mut reader = std::io::BufReader::with_capacity(CHUNK, file);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; CHUNK];
    loop {
        let n = reader.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

/// Byte-for-byte comparison of two files without loading either into memory.
pub fn files_identical(a: &std::path::Path, b: &std::path::Path) -> std::io::Result<bool> {
    const CHUNK: usize = 1 << 20;
    if std::fs::metadata(a)?.len() != std::fs::metadata(b)?.len() {
        return Ok(false);
    }
    let mut ra = std::io::BufReader::with_capacity(CHUNK, std::fs::File::open(a)?);
    let mut rb = std::io::BufReader::with_capacity(CHUNK, std::fs::File::open(b)?);
    let mut ba = vec![0u8; CHUNK];
    let mut bb = vec![0u8; CHUNK];
    loop {
        let na = read_full(&mut ra, &mut ba)?;
        let nb = read_full(&mut rb, &mut bb)?;
        if na != nb || ba[..na] != bb[..nb] {
            return Ok(false);
        }
        if na == 0 {
            return Ok(true);
        }
    }
}

/// Fill `buf` as far as possible (short only at EOF).
fn read_full<R: std::io::Read>(reader: &mut R, buf: &mut [u8]) -> std::io::Result<usize> {
    let mut filled = 0;
    while filled < buf.len() {
        let n = reader.read(&mut buf[filled..])?;
        if n == 0 {
            break;
        }
        filled += n;
    }
    Ok(filled)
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
        if let Some(s) = std::env::var("FS_SHARE_COOKIE_SECRET")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            return format!("share-cookie:{s}").into_bytes();
        }
        eprintln!(
            "{}",
            serde_json::json!({
                "level": "WARN",
                "source": "API",
                "message": "FS_SHARE_COOKIE_SECRET is not set; share/page password cookies use a per-process key and expire on every restart.",
            })
        );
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
