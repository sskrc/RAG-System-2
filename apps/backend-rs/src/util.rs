use crate::common::inode::FileKind;
use fuser::FileType;
use std::time::Duration;

/// How long the kernel may cache a dentry or an inode's attributes, where it
/// may cache them at all ([`ttl_for`] decides).
///
/// The default of 1 second is deliberately short: FUSE is not the only writer
/// of this metadata store. The Web API, WebDAV, SMB and the workers all edit
/// inodes directly, and nothing invalidates the kernel's caches when they do,
/// so the TTL is the only thing that bounds how long the mount can disagree
/// with them — "a file I just uploaded in the browser shows up in the mount"
/// is a one-second promise.
///
/// Raise it (via `FS_ATTR_TTL_SECONDS`) only where the mount is the sole
/// writer: `getattr` and `lookup` each cost a `get_inode()` — 3 SQL queries —
/// so a longer TTL cuts metadata traffic by an order of magnitude for
/// read-heavy trees (settled-limits-and-non-issues-2026-10-13.md).
pub fn ttl() -> Duration {
    static TTL: std::sync::OnceLock<Duration> = std::sync::OnceLock::new();
    *TTL.get_or_init(|| {
        let secs = parse_ttl_seconds(crate::common::env::env_raw("FS_ATTR_TTL_SECONDS").as_deref());
        if secs != DEFAULT_ATTR_TTL_SECONDS {
            tracing::info!(seconds = secs, "FUSE attribute/entry TTL overridden");
        }
        Duration::from_secs(secs)
    })
}

const DEFAULT_ATTR_TTL_SECONDS: u64 = 1;

/// Anything unparseable falls back to the default rather than to "no caching"
/// or "cache forever": a typo in the env file should not change consistency.
fn parse_ttl_seconds(raw: Option<&str>) -> u64 {
    raw.and_then(|raw| raw.trim().parse::<u64>().ok())
        .unwrap_or(DEFAULT_ATTR_TTL_SECONDS)
        // A day of stale dentries is never what anyone means.
        .min(3600)
}

/// The TTL for one inode's dentry and attributes. The kernel's caches are
/// shared by every user of the mount (`allow_other`), and a lookup or getattr
/// it answers from them never reaches `is_visible`: for [`ttl`] after one
/// user looked a name up, another user who guesses the name would find it
/// too, with its size and times, even if only the first may see it (PA-132).
///
/// So nothing an ACL decides is cached, an ACL that gives `*` Read included.
/// That used to be cached as "what everyone sees", but `*` speaks only for
/// the app's own accounts (SR-61): a service account or another local login
/// on the server would stat it from the cache for a second after an app user
/// looked it up (security-review-2026-10-06.md SR-92). Taken from the inode
/// so the decision can be made per inode again; today it does not depend on
/// it.
///
/// Without authentication too: the operator is the admin and sees every
/// name, and another local account stat'ed what the operator had just looked
/// up (security-review-2026-10-07.md SC-45). No inode is one every local
/// account may see (`*` is the app's accounts only), so none is cached.
///
/// Not caching costs: on dev, 500 lstat of private files went from ~26 ms to
/// ~120 ms cold and from ~2 ms to ~115 ms warm. `FS_ATTR_CACHE_PRIVATE` keeps
/// the cache where one user has the mount to itself.
pub fn ttl_for(_inode: &crate::common::inode::Inode) -> Duration {
    if cache_private() {
        ttl()
    } else {
        Duration::ZERO
    }
}

fn cache_private() -> bool {
    static CACHE_PRIVATE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *CACHE_PRIVATE.get_or_init(|| crate::common::env::env_opt_in("FS_ATTR_CACHE_PRIVATE", false))
}

pub fn file_kind_to_file_type(kind: FileKind) -> FileType {
    match kind {
        FileKind::File => FileType::RegularFile,
        FileKind::Directory => FileType::Directory,
        FileKind::Symlink => FileType::Symlink,
        FileKind::NamedPipe => FileType::NamedPipe,
        FileKind::Socket => FileType::Socket,
        FileKind::BlockDevice => FileType::BlockDevice,
        FileKind::CharDevice => FileType::CharDevice,
    }
}

/// Absolute virtual path of `ino`. One indexed lookup in the metadata store
/// (`inode_paths`); an inode that is not linked anywhere resolves to "/".
pub fn get_full_path(
    metadata: &dyn crate::common::metadata::MetadataStore,
    ino: u64,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    Ok(metadata.get_path(ino)?.unwrap_or_else(|| "/".to_string()))
}

pub fn is_uniform(data: &[u8]) -> Option<u8> {
    if data.is_empty() {
        return None;
    }
    let first = data[0];
    if data.iter().all(|&b| b == first) {
        Some(first)
    } else {
        None
    }
}

/// Whether some inode still points at the blob `uuid`. Used by subscribers of
/// `FileDeleted { file_uuid }` before discarding per-uuid state (vectors,
/// thumbnail / preview caches): a hard-linked inode outlives the name that
/// was removed, and `FileDeleted` fires per name.
pub fn uuid_still_referenced(
    metadata: &dyn crate::common::metadata::MetadataStore,
    uuid: &str,
) -> bool {
    matches!(metadata.get_inode_by_uuid(uuid), Ok(Some(_)))
}

pub fn log_event(
    metadata: &dyn crate::common::metadata::MetadataStore,
    service: &str,
    action: &str,
    level: &str,
    ino: u64,
    uuid: Option<&str>,
    path: Option<&str>,
    message: &str,
) {
    let final_uuid = if let Some(u) = uuid {
        Some(u.to_string())
    } else {
        if let Ok(Some(inode)) = metadata.get_inode(ino) {
            inode.file_uuid.clone()
        } else {
            None
        }
    };

    let final_path = if let Some(p) = path {
        p.to_string()
    } else {
        get_full_path(metadata, ino).unwrap_or_else(|_| "unknown".to_string())
    };

    // `level` is a runtime string, and the `tracing` macros need a const
    // level, so the dispatch is spelled out. Unknown levels fall back to INFO
    // rather than being dropped.
    macro_rules! emit {
        ($level:ident) => {
            tracing::$level!(
                service,
                action,
                ino,
                uuid = final_uuid.as_deref(),
                path = %final_path,
                "{message}"
            )
        };
    }
    match level.to_ascii_uppercase().as_str() {
        "ERROR" => emit!(error),
        "WARN" | "WARNING" => emit!(warn),
        "DEBUG" => emit!(debug),
        "TRACE" => emit!(trace),
        _ => emit!(info),
    }
}

// Deprecated alias for transition
pub fn log_structured_error(
    metadata: &dyn crate::common::metadata::MetadataStore,
    ino: u64,
    uuid: Option<&str>,
    path: Option<&str>,
    message: &str,
) {
    log_event(metadata, "FS", "ERROR", "ERROR", ino, uuid, path, message);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `ttl()` itself caches in a `OnceLock` and reads a process-global env
    /// var, so the parsing is tested through the pure half.
    #[test]
    fn the_attr_ttl_falls_back_to_the_default_unless_it_parses() {
        assert_eq!(parse_ttl_seconds(None), 1);
        assert_eq!(parse_ttl_seconds(Some("")), 1);
        assert_eq!(parse_ttl_seconds(Some("   ")), 1);
        assert_eq!(parse_ttl_seconds(Some("abc")), 1);
        assert_eq!(parse_ttl_seconds(Some("-5")), 1);
        assert_eq!(parse_ttl_seconds(Some("1.5")), 1);

        assert_eq!(parse_ttl_seconds(Some("0")), 0);
        assert_eq!(parse_ttl_seconds(Some("30")), 30);
        assert_eq!(parse_ttl_seconds(Some(" 5 ")), 5);

        // Clamped, so a stray big number cannot pin stale dentries for a day.
        assert_eq!(parse_ttl_seconds(Some("3600")), 3600);
        assert_eq!(parse_ttl_seconds(Some("86400")), 3600);
    }

    /// PA-132, SR-92, SC-45: the kernel's caches are shared by all users,
    /// so nothing an ACL decides is cached, an inode `*` may read included,
    /// with authentication or without (`ttl_for` no longer reads it).
    #[test]
    fn nothing_an_acl_decides_is_cached_by_the_kernel() {
        use crate::common::inode::{FileKind, Permission};
        let mut open = crate::api::test_support::make_inode(2, 1, "open.txt", FileKind::File, 0);
        open.acl.entries.insert("*".to_string(), vec![Permission::Read]);
        assert!(!cache_private(), "FS_ATTR_CACHE_PRIVATE is off in tests");
        assert_eq!(ttl_for(&open), Duration::ZERO);
    }
}
