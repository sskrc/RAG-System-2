//! A download of files and folders, for the owner side or a share's visitor
//! (`file_access::Reader`, architecture-review-photo-access-2026-10-17.md,
//! AR-24). The routes are mounted under `/api/fs` and under
//! `/api/v1/public/shares/:token`: one item by `?uuid=` (a file as an
//! attachment, a folder as a ZIP, streamed), or a selection as one ZIP. The
//! owner side used to post inode ids to `files/download_batch`, and a share
//! had a handler of its own for each.

use crate::api::error::AppError;
use crate::api::file_access::Reader;
use crate::api::shares::ShareNode;
use crate::api::ApiState;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use std::sync::Arc;

/// The download routes under `prefix` (`/api/fs`, or a share's root).
pub(crate) fn download_routes(prefix: &str) -> Router<Arc<ApiState>> {
    let path = |sub: &str| format!("{prefix}/download{sub}");
    Router::new().route(&path(""), get(download_one).post(download_selection))
}

#[derive(Deserialize)]
pub struct DownloadQuery {
    pub uuid: Option<String>,
}

#[derive(Deserialize)]
pub struct DownloadSelection {
    pub uuids: Vec<String>,
}

/// One item: the file `?uuid=` as an attachment, or the folder as a ZIP.
/// Through a share, without `?uuid=`, the share itself (an album too).
pub(crate) async fn download_one(
    reader: Reader,
    State(state): State<Arc<ApiState>>,
    headers: axum::http::HeaderMap,
    Query(query): Query<DownloadQuery>,
) -> Result<Response, AppError> {
    let uuid = query.uuid.as_deref().map(str::trim).filter(|uuid| !uuid.is_empty());
    let node = match (uuid, &reader) {
        (Some(uuid), _) => ShareNode::Inode(reader.resolve(&state, uuid)?),
        (None, Reader::Share { root, .. }) => root.clone(),
        (None, Reader::Owner { .. }) => return Err(AppError::bad_request("uuid is required")),
    };
    let uid = reader.uid();
    let inode = match node {
        ShareNode::Album(album) => {
            // The album's entries are listed on a blocking thread, in a heavy
            // read slot (SD-14).
            let filename = format!("{}.zip", album.title);
            let folder = ShareNode::Album(album);
            let list_state = state.clone();
            let entries = crate::api::shares::scan_share(true, move || {
                let mut entries = Vec::new();
                for (name, child_ino) in crate::api::shares::share_children(&list_state, &folder)? {
                    let Ok(Some(child)) = list_state.metadata.get_inode(child_ino) else {
                        continue;
                    };
                    if child.kind == crate::common::inode::FileKind::File
                        && crate::services::access::check_visible(&list_state, &child, uid)
                    {
                        entries.push((name.clone(), child.file_uuid.clone()));
                    }
                }
                Ok(entries)
            })
            .await?;
            return zip_response(state, entries, filename).await;
        }
        ShareNode::Inode(inode) => inode,
        // A shared conversation is no file: its files are downloaded one by one.
        ShareNode::Chat(_) => return Err(AppError::bad_request("uuid is required")),
    };
    // Through a share, the name below the share's root: a hard link's first
    // name may be a folder of the creator's outside it.
    let name = match &reader {
        Reader::Share { root, .. } => crate::api::shares::share_shown_name(&state, root, &inode)?,
        Reader::Owner { .. } => inode.name.clone(),
    };
    if inode.kind == crate::common::inode::FileKind::File {
        let mut response = crate::api::files::serve_file_content(&state, &inode, &headers).await;
        let disposition = crate::api::util::attachment_disposition(&name);
        response.headers_mut().insert(
            axum::http::header::CONTENT_DISPOSITION,
            axum::http::HeaderValue::from_str(&disposition).map_err(|e| AppError::internal(e.to_string()))?,
        );
        return Ok(response);
    }
    let entries = collect(&state, vec![(inode.id, Some(name.clone()))], uid).await?;
    zip_response(state, entries, format!("{name}.zip")).await
}

/// The selected files and folders, as one ZIP. Each is named by its own
/// name, an album's photos by the names the album lists them under.
pub(crate) async fn download_selection(
    reader: Reader,
    State(state): State<Arc<ApiState>>,
    Json(selection): Json<DownloadSelection>,
) -> Result<Response, AppError> {
    // Each is resolved with lookups of its own, and through a share for
    // anyone with the link.
    if selection.uuids.len() > crate::services::zip::ZIP_MAX_SELECTION {
        return Err(AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "Too many items selected for one ZIP"));
    }
    let uuids: Vec<String> = selection
        .uuids
        .into_iter()
        .map(|uuid| uuid.trim().to_string())
        .filter(|uuid| !uuid.is_empty())
        .collect();
    if uuids.is_empty() {
        return Err(AppError::bad_request("No items selected"));
    }
    // Resolved on a blocking thread; an album's against its listing read
    // once, in a heavy read slot (SD-14).
    let uid = reader.uid();
    let album = matches!(reader, Reader::Share { root: ShareNode::Album(_), .. });
    let resolve_state = state.clone();
    let roots = crate::api::shares::scan_share(album, move || {
        let state = resolve_state;
        let names = match &reader {
            Reader::Share { root: root @ ShareNode::Album(_), .. } => crate::api::shares::share_children(&state, root)?,
            _ => Vec::new(),
        };
        let name_of: std::collections::HashMap<u64, String> =
            names.into_iter().map(|(name, ino)| (ino, name)).collect();
        uuids
            .iter()
            .map(|uuid| {
                let inode = reader.resolve(&state, uuid)?;
                let name = match &reader {
                    // The name below the share's root, for a folder's tree as
                    // for a file (an album's are its own listing's).
                    Reader::Share { root: root @ ShareNode::Inode(_), .. } => {
                        Some(crate::api::shares::share_shown_name(&state, root, &inode)?)
                    }
                    _ => name_of.get(&inode.id).cloned(),
                };
                Ok((inode.id, name))
            })
            .collect::<Result<Vec<_>, AppError>>()
    })
    .await?;
    let entries = collect(&state, roots, uid).await?;
    zip_response(state, entries, "selected.zip".to_string()).await
}

/// The ZIP entries of `roots` as `uid` sees them, collected on a blocking
/// thread and bounded (PA-202).
async fn collect(
    state: &Arc<ApiState>,
    roots: Vec<(u64, Option<String>)>,
    uid: u32,
) -> Result<Vec<(String, String)>, AppError> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || crate::services::zip::collect_zip_entries(&state, &roots, uid))
        .await
        .map_err(|error| AppError::internal(error.to_string()))?
        .map_err(AppError::from)
}

/// `entries` as a ZIP named `filename`, streamed. The archive is built by a
/// thread of its own for as long as the client reads it, so it takes one of
/// a few stream slots per requester (and, through a share, per share: SD-3).
async fn zip_response(
    state: Arc<ApiState>,
    entries: Vec<(String, String)>,
    filename: String,
) -> Result<Response, AppError> {
    if entries.is_empty() {
        return Err(AppError::not_found("No accessible files found"));
    }
    let Some(slot) = crate::common::heavy_read::enter_stream().await else {
        return Ok(AppError::from(crate::common::heavy_read::Busy).into_response());
    };
    Ok(stream_zip_response(
        (*state.app).clone(),
        entries,
        crate::api::util::attachment_disposition(&filename),
        slot,
    ))
}

/// A ZIP of `files` (`(archive path, file uuid)`) as the response body,
/// written by a thread of its own (`services::zip::write_zip`) for as long
/// as the client reads it. `slot` goes into that thread and is given back
/// when it ends, however the client behaves.
pub(crate) fn stream_zip_response(
    app: crate::services::context::AppContext,
    files: Vec<(String, String)>,
    content_disposition: String,
    slot: crate::common::heavy_read::HeavyRead,
) -> Response {
    let (out, body_stream) = crate::common::heavy_read::outlet(
        crate::services::zip::ZIP_STREAM_CHUNKS_IN_FLIGHT,
        crate::common::heavy_read::stall_limit(),
    );
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        crate::services::zip::write_zip(&app, files, out);
    });
    let mut response = Response::new(axum::body::Body::from_stream(body_stream));
    let headers = response.headers_mut();
    headers.insert(axum::http::header::CONTENT_TYPE, axum::http::HeaderValue::from_static("application/zip"));
    if let Ok(value) = axum::http::HeaderValue::from_str(&content_disposition) {
        headers.insert(axum::http::header::CONTENT_DISPOSITION, value);
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A selection past the cap is refused before anything is looked up.
    #[tokio::test]
    async fn a_selection_past_the_cap_is_refused() {
        let state = crate::api::test_support::test_state();
        let refused = download_selection(
            Reader::Owner { uid: 1000 },
            State(state),
            Json(DownloadSelection { uuids: vec!["u".to_string(); crate::services::zip::ZIP_MAX_SELECTION + 1] }),
        )
        .await
        .unwrap_err();
        assert_eq!(refused.status(), StatusCode::PAYLOAD_TOO_LARGE);
    }
}
