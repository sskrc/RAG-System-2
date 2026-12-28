use crate::api::error::AppError;
use crate::common::inode::Permission;

use crate::fsops::staging::{Cap, Staged};
use axum::body::Body;
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{
        sse::{Event, Sse},
        IntoResponse,
    },
    Json,
};
use futures::stream::{self, StreamExt};
use std::convert::Infallible;
use std::sync::Arc;
use tokio::fs::File;

use crate::common::archive::{
    archive_extract_max_bytes, extract_archive_entry, list_archive, ArchiveEntrySink, ARCHIVE_ENTRY_ENCRYPTED,
    ARCHIVE_ENTRY_TOO_LARGE, ARCHIVE_LIST_MAX_READ, ARCHIVE_SKIP_TOO_LARGE, ARCHIVE_SOLID_SKIP_MAX_BYTES,
    ARCHIVE_STREAM_CHUNKS_IN_FLIGHT,
};
use crate::common::rom::{detect_rom_from_zip_path, RomDetectionResponse};
use crate::services::access::check_visible;
use crate::common::inode::{Acl, FileKind, Inode};
use serde::{Deserialize, Serialize};

// The pieces, by what they do (backend-split-files-2026-11-30.md).
mod archive;
mod crud;
mod download;
mod guard;
mod listing;
mod metadata;
mod save;
mod size;

pub use archive::{detect_rom_type, get_archive_file_content, list_archive_contents, mail_archive};
pub use crud::{batch_copy_files, batch_move_files, create_directory, delete_file, rename_file, update_acl, SkippedItem};
pub(crate) use crud::{create_directory_as, delete_named_inode, rename_named_inode};
// Named by the types written out for the app (`api::response_types`).
#[cfg(test)]
pub(crate) use {archive::ArchiveContents, crud::SkipReason};
#[cfg(test)]
use crud::{MAX_BATCH_COPY_INOS, MAX_BATCH_MOVE_INOS};
pub use download::{get_file_content, get_file_content_with_filename, get_file_relative_content, get_file_thumbnail};
pub(crate) use download::{relative_steps, serve_file_content};
#[cfg(test)]
use download::{resolve_relative_inode, RELATIVE_PATH_MAX_STEPS};
pub(crate) use guard::{fetched_as_xslt, guard_user_content, guard_user_content_with, is_active_content_type, served_content_type};
pub use listing::{get_children, get_children_stream};
#[cfg(test)]
use listing::DEFAULT_CHILDREN_LIMIT;
pub use metadata::{get_link_status, get_metadata, get_metadata_by_uuid};
pub use save::{rotate_image_file, update_file_content};
pub(crate) use size::{inode_for_response, inode_for_viewer};
use size::{recursive_sizes, shape_for_viewer};

#[derive(Serialize)]
pub struct LinkStatusResponse {
    pub direct_shared: bool,
    pub inherited_shared: bool,
    pub direct_published: bool,
    pub inherited_published: bool,
}

#[derive(Serialize)]
pub struct InodeMetadataResponse {
    #[serde(flatten)]
    pub inode: Inode,
    pub virtual_path: String,
    /// How this blob was last indexed, when known. Lets the RAG worker skip a
    /// task whose file is unchanged since the last successful run
    /// (efficiency-fixes-2026-09-19.md 段 1).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rag_index_state: Option<crate::common::metadata::RagIndexState>,
}

/// The folder sizes [`recursive_sizes`] computed, by (viewer, folder), with
/// when. One is in the API's state.
pub type DirSizes = parking_lot::Mutex<std::collections::HashMap<(Option<u32>, u64), (std::time::Instant, u64)>>;

#[derive(Deserialize)]
pub struct RelativeAssetQuery {
    pub path: String,
}

#[derive(Deserialize)]
pub struct ListChildrenQuery {
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

#[derive(serde::Deserialize)]
pub struct UpdateFileRequest {
    pub content: String,
}

#[derive(serde::Deserialize)]
pub struct RotateFileRequest {
    pub delta_degrees: i32,
}

#[derive(serde::Serialize)]
pub struct RotateFileResponse {
    pub orientation_degrees: u16,
    pub rotated_at: i64,
}

/// `GET …/thumbnail[?whole=1]`.
#[derive(Debug, Default, serde::Deserialize)]
pub struct ThumbnailQuery {
    /// The whole picture in the thumbnail's box, not the square one: what a
    /// viewer shows in place of a file the browser cannot draw, and a video's
    /// poster (thumbnail-square-faces-2026-11-24.md).
    #[serde(default, deserialize_with = "crate::api::ai_chat::query_flag")]
    pub whole: bool,
}

#[derive(serde::Deserialize)]
pub struct CreateDirectoryRequest {
    pub parent_id: u64,
    pub name: String,
    pub overwrite: Option<bool>,
}

#[derive(serde::Deserialize)]
pub struct UpdateAclRequest {
    pub entries: std::collections::HashMap<String, Vec<Permission>>,
    pub inherit: bool,
    pub inherit_owner: Option<bool>,
    pub recursive: Option<bool>,
    pub owner_uid: Option<u32>,
    pub owner_gid: Option<u32>,
    /// With `recursive`, also give everything below the new owner. Without
    /// it, a new owner is set on the target alone (PA-6).
    #[serde(default)]
    pub recursive_owner: Option<bool>,
}

#[derive(serde::Deserialize)]
pub struct RenameFileRequest {
    pub new_name: String,
}

#[derive(serde::Deserialize)]
pub struct BatchMoveRequest {
    pub inos: Vec<u64>,
    pub destination_parent_ino: u64,
}

#[derive(serde::Deserialize)]
pub struct BatchCopyRequest {
    pub inos: Vec<u64>,
    pub destination_parent_ino: u64,
}

#[derive(Serialize)]
pub struct BatchCopyResponse {
    pub copied_count: usize,
    pub copied: Vec<Inode>,
    pub skipped: Vec<SkippedItem>,
}

#[cfg(test)]
mod tests;
