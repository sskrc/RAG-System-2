use crate::common::inode::FileKind;
use fuser::FileType;
use std::time::Duration;

/// How long the kernel may cache a dentry or an inode's attributes that every
/// user sees ([`ttl_for`] decides per inode).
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
/// read-heavy trees (remaining.md W-1).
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
/// So only what everyone sees - ACL Read for `*` - is cached; everything else
/// is asked again each time. Decided from the inode alone (no query): a
/// directory everyone sees only through something below it is not cached.
///
/// Not caching costs: on dev, 500 lstat of private files went from ~26 ms to
/// ~120 ms cold and from ~2 ms to ~115 ms warm. Without authentication every
/// viewer is the admin and sees everything anyway, so the cache stays; and
/// `FS_ATTR_CACHE_PRIVATE` keeps it where one user has the mount to itself.
pub fn ttl_for(inode: &crate::common::inode::Inode) -> Duration {
    if everyone_sees(inode) || crate::common::no_auth::auth_disabled() || cache_private() {
        ttl()
    } else {
        Duration::ZERO
    }
}

fn everyone_sees(inode: &crate::common::inode::Inode) -> bool {
    inode
        .acl
        .entries
        .get("*")
        .is_some_and(|perms| perms.contains(&crate::common::inode::Permission::Read))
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

    /// PA-132: the kernel's caches are shared by all users, so only an inode
    /// everyone may see is cached (`ttl_for` also reads the process-wide auth
    /// state, which other tests flip, so the inode half is tested alone).
    #[test]
    fn only_what_everyone_sees_is_cached_by_the_kernel() {
        use crate::common::inode::Permission;
        let mut inode = crate::api::test_support::make_inode(2, 1, "a.txt", FileKind::File, 1001);
        assert!(!everyone_sees(&inode), "the owner's alone");
        inode.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
        assert!(!everyone_sees(&inode), "shared with one user");
        inode.acl.entries.insert("*".to_string(), vec![Permission::Write]);
        assert!(!everyone_sees(&inode), "everyone writes but does not see");
        inode.acl.entries.insert("*".to_string(), vec![Permission::Read]);
        assert!(everyone_sees(&inode));
    }
}
