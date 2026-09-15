use crate::common::inode::FileKind;
use fuser::FileType;
use std::time::Duration;

/// How long the kernel may cache a dentry or an inode's attributes.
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
}
