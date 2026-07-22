use crate::inode::FileKind;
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

pub fn get_full_path(
    metadata: &dyn crate::common::metadata::MetadataStore,
    ino: u64,
) -> Result<String, Box<dyn std::error::Error + Send + Sync>> {
    let mut path_parts = Vec::new();
    let mut current_ino = ino;

    while current_ino != crate::common::metadata::ROOT_INODE {
        if let Some(inode) = metadata.get_inode(current_ino)? {
            path_parts.push(inode.name.clone());
            current_ino = inode.parent_id;
        } else {
            break;
        }
    }

    path_parts.reverse();
    if path_parts.is_empty() {
        Ok("/".to_string())
    } else {
        Ok(format!("/{}", path_parts.join("/")))
    }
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

    eprintln!(
        "{}",
        serde_json::json!({
            "level": level,
            "service": service,
            "action": action,
            "ino": ino,
            "uuid": final_uuid,
            "path": final_path,
            "message": message,
        })
    );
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
