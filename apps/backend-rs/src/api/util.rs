use super::ApiState;
use crate::inode::Permission;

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
    // visible_users cache
    if inode.visible_users.contains_key(&uid.to_string()) || inode.visible_users.contains_key("*") {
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
