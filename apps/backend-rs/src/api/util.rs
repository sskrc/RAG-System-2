use super::ApiState;
use crate::common::inode::Permission;

/// Has an `expires_at` (UNIX seconds, `None` = never) passed?
///
/// One implementation for every expiring public artefact — share links and
/// published pages alike. These checks gate unauthenticated access, so the
/// failure mode of a hand-copied one is fail-*open*; keep new expiring things
/// on this function rather than re-deriving `now > exp`.
pub fn is_expired(expires_at: Option<u64>) -> bool {
    let Some(exp) = expires_at else {
        return false;
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    now > exp
}

pub fn extract_uid(headers: &axum::http::HeaderMap) -> u32 {
    headers
        .get("X-User-ID")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(1000)
}

pub fn is_physical_storage(inode: &crate::common::inode::Inode) -> bool {
    if let Some(uuid) = &inode.file_uuid {
        // Physical storage UUIDs are purely numeric (inodes)
        return !uuid.is_empty() && uuid.chars().all(|c| c.is_ascii_digit());
    }
    false
}

/// Whether physical-storage inodes bypass per-user ACLs. Enumerable numeric
/// inode UUIDs mean this bypass allows cross-user access, so it must be opted
/// into explicitly for single-tenant / shared-backend deployments. Defaults to
/// off (fail closed) — set `FS_PHYSICAL_STORAGE_ACL_BYPASS=1` to enable.
fn physical_storage_acl_bypass_enabled() -> bool {
    use std::sync::OnceLock;
    static ENABLED: OnceLock<bool> = OnceLock::new();
    *ENABLED.get_or_init(|| {
        matches!(
            std::env::var("FS_PHYSICAL_STORAGE_ACL_BYPASS")
                .unwrap_or_default()
                .trim()
                .to_ascii_lowercase()
                .as_str(),
            "1" | "true" | "yes" | "on"
        )
    })
}

pub fn check_visible(state: &ApiState, inode: &crate::common::inode::Inode, uid: u32) -> bool {
    if state.is_admin_uid(uid) {
        return true;
    }
    // Bypass ACL for physical storage only when explicitly enabled (single-tenant).
    if physical_storage_acl_bypass_enabled() && is_physical_storage(inode) {
        return true;
    }
    // Simple owner/ACL check for read visibility
    if inode.owner_uid == uid && (inode.mode & 0o400) != 0 {
        return true;
    }
    if let Some(perms) = inode.acl.entries.get(&uid.to_string()) {
        if perms.contains(&Permission::Read) {
            return true;
        }
    }
    if let Some(perms) = inode.acl.entries.get("*") {
        if perms.contains(&Permission::Read) {
            return true;
        }
    }
    // Ghost traversal: a directory is visible when something below it is.
    if inode.kind == crate::common::inode::FileKind::Directory
        && state
            .metadata
            .is_visible_via_descendants(inode.id, uid)
            .unwrap_or(false)
    {
        return true;
    }
    false
}

pub fn check_writable(state: &ApiState, inode: &crate::common::inode::Inode, uid: u32) -> bool {
    if state.is_admin_uid(uid) {
        return true;
    }
    // Bypass ACL for physical storage only when explicitly enabled (single-tenant).
    if physical_storage_acl_bypass_enabled() && is_physical_storage(inode) {
        return true;
    }
    // Owner check for Unix write bit
    if inode.owner_uid == uid && (inode.mode & 0o200) != 0 {
        return true;
    }
    // ACL check
    if let Some(perms) = inode.acl.entries.get(&uid.to_string()) {
        if perms.contains(&Permission::Write) {
            return true;
        }
    }
    if let Some(perms) = inode.acl.entries.get("*") {
        if perms.contains(&Permission::Write) {
            return true;
        }
    }
    false
}
/// Whether the request carries the configured `X-Internal-Token`. Comparison is
/// constant-time so the token cannot be recovered byte-by-byte via timing.
pub fn internal_token_matches(headers: &axum::http::HeaderMap, state: &ApiState) -> bool {
    let Some(expected) = &state.internal_token else {
        return false;
    };
    headers
        .get("X-Internal-Token")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|incoming| {
            crate::common::util::constant_time_eq(incoming.as_bytes(), expected.as_bytes())
        })
}

/// Guard for worker-only endpoints (task queue claim/ack, index-result
/// callbacks, ...). The auth middleware lets any logged-in user reach
/// `/api/v1/internal/*`, so handlers that must only be driven by trusted
/// workers have to check the internal token themselves.
pub fn ensure_internal_request(
    headers: &axum::http::HeaderMap,
    state: &ApiState,
) -> Result<(), axum::response::Response> {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;
    if state.internal_token.is_none() {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "Internal API token is not configured",
        )
            .into_response());
    }
    if internal_token_matches(headers, state) {
        Ok(())
    } else {
        Err(StatusCode::FORBIDDEN.into_response())
    }
}

/// Best-effort client address for rate-limit keys.
///
/// Caddy sits in front of the API and *appends* the peer address to any
/// `X-Forwarded-For` the client already sent (it has no `trusted_proxies`
/// configured, so nothing is stripped). The only element the client cannot
/// choose is therefore the LAST one — the first is whatever the client put
/// there, which is how a guesser used to get a fresh per-client budget on
/// every password attempt (remaining.md 15). Falls back to `X-Real-IP`, then
/// to a fixed marker so callers still get a usable (if shared) key.
pub fn client_ip(headers: &axum::http::HeaderMap) -> String {
    client_ip_from(
        headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok()),
        headers.get("x-real-ip").and_then(|v| v.to_str().ok()),
    )
}

fn client_ip_from(forwarded_for: Option<&str>, real_ip: Option<&str>) -> String {
    forwarded_for
        .and_then(|v| v.rsplit(',').next())
        .map(|v| v.trim())
        .filter(|v| !v.is_empty())
        .or_else(|| real_ip.map(|v| v.trim()).filter(|v| !v.is_empty()))
        .unwrap_or("unknown")
        .chars()
        .take(64)
        .collect()
}

/// Rate-limit check for public password verification: a small per-client
/// budget (so one guesser cannot lock a link for everyone) plus a larger
/// per-link budget (so distributed guessing is still capped). Returns the
/// retry delay when either budget is exhausted, and the two keys to record a
/// failure against.
pub fn password_attempt_keys(
    scope: &str,
    link_id: &str,
    headers: &axum::http::HeaderMap,
) -> (String, String) {
    let link_key = format!("{scope}:{link_id}");
    let client_key = format!("{scope}:{link_id}:{}", client_ip(headers));
    (link_key, client_key)
}

pub fn password_rate_limited_for(link_key: &str, client_key: &str) -> Option<u64> {
    use crate::common::util::{
        password_rate_limited_with, PASSWORD_MAX_ATTEMPTS, PASSWORD_MAX_ATTEMPTS_PER_LINK,
    };
    password_rate_limited_with(client_key, PASSWORD_MAX_ATTEMPTS)
        .or_else(|| password_rate_limited_with(link_key, PASSWORD_MAX_ATTEMPTS_PER_LINK))
}

pub fn log_api_error(ino: u64, uuid: Option<&str>, path: Option<&str>, message: &str) {
    eprintln!(
        "{}",
        serde_json::json!({
            "level": "ERROR",
            "source": "API",
            "ino": ino,
            "uuid": uuid,
            "path": path,
            "message": message,
        })
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_ip_uses_the_proxy_appended_last_hop() {
        // Attacker-supplied first element must not become the rate-limit key.
        assert_eq!(
            client_ip_from(Some("1.2.3.4, 203.0.113.9"), None),
            "203.0.113.9"
        );
        assert_eq!(client_ip_from(Some("203.0.113.9"), None), "203.0.113.9");
        assert_eq!(client_ip_from(Some(" , "), Some("10.0.0.5")), "10.0.0.5");
        assert_eq!(client_ip_from(None, None), "unknown");
    }
}
