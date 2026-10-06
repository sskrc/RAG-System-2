// SMB credential sync.
//
// SMB2/3 authentication (NTLMv2) is challenge-response: smbd must already hold
// the NT hash of the user's password, so it cannot delegate verification to
// Authentik the way WebDAV Basic auth does. Instead, whenever the backend
// briefly holds a plaintext password that Authentik has just verified (WebDAV
// Basic auth, or the explicit enable endpoint below), it forwards the password
// to Samba's tdbsam via `smbpasswd` so the same username/password works over
// SMB. Unix identity (uid/gid) still comes from SSSD, so file permissions on
// the FUSE mount behave identically to WebDAV.
//
// If the user later changes their password in Authentik, the Samba copy goes
// stale and SMB logins fail until the user authenticates once via WebDAV or
// re-runs the enable dialog.

use crate::common::env::env_optional_string;
use axum::extract::Json;
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use parking_lot::Mutex;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Write as _;
use std::sync::OnceLock;

pub fn smb_enabled() -> bool {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    *ENABLED.get_or_init(|| crate::common::env::env_opt_in("FS_SMB_ENABLED", false))
}

fn share_name() -> String {
    env_optional_string("FS_SMB_SHARE_NAME").unwrap_or_else(|| "rag".to_string())
}

fn log_smb(level: &str, message: String) {
    match level.to_ascii_uppercase().as_str() {
        "ERROR" => tracing::error!(source = "SMB", "{message}"),
        "WARN" | "WARNING" => tracing::warn!(source = "SMB", "{message}"),
        "DEBUG" => tracing::debug!(source = "SMB", "{message}"),
        _ => tracing::info!(source = "SMB", "{message}"),
    }
}

/// Salted fingerprints of the credentials last pushed to Samba, so repeated
/// WebDAV requests don't re-exec smbpasswd. The salt is per-process and random:
/// the map must never become an offline-crackable digest of user passwords.
fn sync_cache() -> &'static Mutex<HashMap<String, [u8; 32]>> {
    static CACHE: OnceLock<Mutex<HashMap<String, [u8; 32]>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn process_salt() -> &'static [u8; 32] {
    static SALT: OnceLock<[u8; 32]> = OnceLock::new();
    SALT.get_or_init(|| {
        let mut salt = [0u8; 32];
        rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut salt);
        salt
    })
}

pub(crate) fn credential_fingerprint(username: &str, password: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(process_salt());
    hasher.update(username.as_bytes());
    hasher.update([0u8]);
    hasher.update(password.as_bytes());
    hasher.finalize().into()
}

fn validate_credentials(username: &str, password: &str) -> Result<(), String> {
    if username.is_empty() || username.starts_with('-') {
        return Err("invalid username".to_string());
    }
    if username
        .chars()
        .any(|c| c.is_control() || c == ':' || c == '\\' || c == '/')
    {
        return Err("invalid username".to_string());
    }
    // `smbpasswd -s` reads the password twice from stdin, newline-terminated;
    // control characters would desync that protocol.
    if password.is_empty()
        || password
            .chars()
            .any(|c| c == '\n' || c == '\r' || c == '\0')
    {
        return Err("unsupported password characters".to_string());
    }
    Ok(())
}

fn run_smbpasswd(username: &str, password: &str) -> Result<(), String> {
    let mut child = std::process::Command::new("smbpasswd")
        .args(["-s", "-a", username])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to spawn smbpasswd: {e}"))?;
    {
        let stdin = child
            .stdin
            .as_mut()
            .ok_or_else(|| "smbpasswd stdin unavailable".to_string())?;
        stdin
            .write_all(format!("{password}\n{password}\n").as_bytes())
            .map_err(|e| format!("failed to write to smbpasswd: {e}"))?;
    }
    let output = child
        .wait_with_output()
        .map_err(|e| format!("smbpasswd did not exit cleanly: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "smbpasswd exited with {}: {}",
            output.status,
            stderr.trim()
        ));
    }
    Ok(())
}

/// Push the (already Authentik-verified) credentials to Samba unless the exact
/// same pair was already synced by this process. Returns true when smbpasswd
/// actually ran. Blocking: call from a blocking context.
pub fn sync_password_if_changed(username: &str, password: &str) -> Result<bool, String> {
    validate_credentials(username, password)?;
    let fingerprint = credential_fingerprint(username, password);
    {
        let cache = sync_cache().lock();
        if cache.get(username) == Some(&fingerprint) {
            return Ok(false);
        }
    }
    run_smbpasswd(username, password)?;
    sync_cache()
        .lock()
        .insert(username.to_string(), fingerprint);
    log_smb(
        "INFO",
        format!("synced SMB credentials for user '{username}'"),
    );
    Ok(true)
}

/// Whether the user already has a Samba passdb entry. Blocking.
fn user_provisioned(username: &str) -> bool {
    if validate_credentials(username, "x").is_err() {
        return false;
    }
    std::process::Command::new("pdbedit")
        .args(["-u", username])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

fn username_from_headers(headers: &HeaderMap) -> Option<String> {
    let uid: u32 = headers
        .get("X-User-ID")
        .and_then(|v| v.to_str().ok())?
        .parse()
        .ok()?;
    users::get_user_by_uid(uid).map(|u| u.name().to_string_lossy().into_owned())
}

pub async fn get_status(headers: HeaderMap) -> impl IntoResponse {
    if !smb_enabled() {
        return Json(serde_json::json!({ "enabled": false })).into_response();
    }
    let Some(username) = username_from_headers(&headers) else {
        return (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": "user_lookup_failed" })),
        )
            .into_response();
    };
    let provisioned = {
        let username = username.clone();
        tokio::task::spawn_blocking(move || user_provisioned(&username))
            .await
            .unwrap_or(false)
    };
    Json(serde_json::json!({
        "enabled": true,
        "username": username,
        "provisioned": provisioned,
        "share": share_name(),
    }))
    .into_response()
}

#[derive(serde::Deserialize)]
pub struct EnableSmbRequest {
    pub password: String,
}

enum SmbEnableFailure {
    InvalidCredentials,
    Throttled(u64),
    Sync(String),
}

pub async fn enable(headers: HeaderMap, Json(req): Json<EnableSmbRequest>) -> impl IntoResponse {
    if !smb_enabled() {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "smb_disabled" })),
        )
            .into_response();
    }
    let Some(username) = username_from_headers(&headers) else {
        return (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": "user_lookup_failed" })),
        )
            .into_response();
    };

    // Counted like a WebDAV login (SR-9): this form checks the user's SSO
    // password too, so a stolen session must not make it a guessing oracle.
    let client = super::util::client_ip(&headers);
    let result = {
        let username = username.clone();
        tokio::task::spawn_blocking(move || {
            match super::webdav_login(&username, &req.password, &client) {
                Ok(_) => {}
                Err(super::WebdavLoginFailure::Throttled { retry_after_secs }) => {
                    return Err(SmbEnableFailure::Throttled(retry_after_secs));
                }
                Err(_) => return Err(SmbEnableFailure::InvalidCredentials),
            }
            sync_password_if_changed(&username, &req.password).map_err(SmbEnableFailure::Sync)
        })
        .await
        .unwrap_or_else(|e| Err(SmbEnableFailure::Sync(format!("sync task panicked: {e}"))))
    };

    match result {
        Ok(_) => Json(serde_json::json!({
            "enabled": true,
            "username": username,
            "provisioned": true,
            "share": share_name(),
        }))
        .into_response(),
        // 400, not 401: the session is fine, the password typed into the form
        // is not. The web client reads any 401 as an expired session and
        // redirects to sign-in, which hid this error (PA-244).
        Err(SmbEnableFailure::InvalidCredentials) => (
            axum::http::StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "invalid_credentials" })),
        )
            .into_response(),
        Err(SmbEnableFailure::Throttled(retry_after_secs)) => (
            axum::http::StatusCode::TOO_MANY_REQUESTS,
            [(axum::http::header::RETRY_AFTER, retry_after_secs.max(1).to_string())],
            Json(serde_json::json!({ "error": "too_many_attempts" })),
        )
            .into_response(),
        Err(SmbEnableFailure::Sync(message)) => {
            log_smb(
                "ERROR",
                format!("SMB credential sync failed for '{username}': {message}"),
            );
            (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "sync_failed" })),
            )
                .into_response()
        }
    }
}

/// Best-effort sync hook for the WebDAV Basic-auth path. Never fails the
/// request; logs and moves on. Blocking: call from a blocking context.
pub fn sync_after_webdav_auth(username: &str, password: &str) {
    if !smb_enabled() {
        return;
    }
    if let Err(message) = sync_password_if_changed(username, password) {
        log_smb(
            "WARN",
            format!("SMB credential sync after WebDAV auth failed for '{username}': {message}"),
        );
    }
}
