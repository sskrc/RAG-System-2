use crate::common::inode::FileKind;
use fuser::FileType;
use std::time::Duration;

pub const TTL: Duration = Duration::from_secs(1);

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
