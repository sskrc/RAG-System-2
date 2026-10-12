use super::util::extract_uid;
use crate::common::inode::{Acl, FileKind, Inode};
use axum::{
    extract::{Multipart, Path as AxumPath, Query, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use std::path::{Path as FsPath, PathBuf};
use std::sync::Arc;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub async fn upload_file(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    mut multipart: Multipart,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let user_default_gid = resolve_user_default_gid(uid);

    let mut parent_id: Option<u64> = None;
    let mut overwrite = false;
    let mut relative_path: Option<String> = None;

    while let Ok(Some(mut field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();

        if name == "parent_id" || name == "overwrite" || name == "path" {
            let value = match read_control_field(&mut field).await {
                Ok(value) => value,
                Err(response) => return response.into_response(),
            };
            match name.as_str() {
                "parent_id" => parent_id = value.parse::<u64>().ok(),
                "overwrite" => overwrite = value.parse::<bool>().unwrap_or(false),
                _ => relative_path = Some(value),
            }
        } else if name == "file" {
            let Some(root_parent_id) = parent_id else {
                return (
                    StatusCode::BAD_REQUEST,
                    "parent_id must be sent before file".to_string(),
                )
                    .into_response();
            };

            let final_parent_id = match resolve_upload_parent(
                &state,
                root_parent_id,
                relative_path.as_deref(),
                uid,
                user_default_gid,
            )
            .await
            {
                Ok(id) => id,
                Err(response) => return response.into_response(),
            };

            let parent = match load_writable_parent(&state, final_parent_id, uid) {
                Ok(parent) => parent,
                Err(response) => return response.into_response(),
            };

            let filename = field.file_name().unwrap_or("uploaded_file").to_string();
            if let Err(message) = crate::common::names::validate_component_name(&filename) {
                return (StatusCode::BAD_REQUEST, message).into_response();
            }
            let target =
                match plan_upload_target(&state, &parent, &filename, overwrite, uid).await {
                    Ok(target) => target,
                    Err(response) => return response.into_response(),
                };

            let mut floor = match DiskFloor::enter(0) {
                Ok(floor) => floor,
                Err(response) => return response.into_response(),
            };
            let upload_id = uuid::Uuid::new_v4().to_string();
            let temp_dir = upload_temp_dir(&upload_id);
            if let Err(e) = tokio::fs::create_dir_all(&temp_dir).await {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed to create upload temp dir: {}", e),
                )
                    .into_response();
            }
            let temp_file = temp_dir.join("payload");
            let mut out = match File::create(&temp_file).await {
                Ok(file) => file,
                Err(e) => {
                    cleanup_temp_dir(&temp_dir).await;
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("Failed to create upload temp file: {}", e),
                    )
                        .into_response();
                }
            };

            let mut total_size: u64 = 0;
            let mut is_binary = false;
            let mut sampled = false;

            loop {
                match field.chunk().await {
                    Ok(Some(chunk)) => {
                        if !sampled {
                            is_binary = !crate::common::util::is_text_content(&chunk);
                            sampled = true;
                        }
                        total_size += chunk.len() as u64;
                        if let Err(response) = floor.wrote(chunk.len() as u64) {
                            cleanup_temp_dir(&temp_dir).await;
                            return response.into_response();
                        }
                        if let Err(e) = out.write_all(&chunk).await {
                            cleanup_temp_dir(&temp_dir).await;
                            return (
                                StatusCode::INTERNAL_SERVER_ERROR,
                                format!("Failed to write upload temp file: {}", e),
                            )
                                .into_response();
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        cleanup_temp_dir(&temp_dir).await;
                        return (
                            StatusCode::BAD_REQUEST,
                            format!("Failed to read upload field: {}", e),
                        )
                            .into_response();
                    }
                }
            }

            if let Err(e) = out.sync_all().await {
                crate::api::util::log_api_error(
                    0,
                    None,
                    Some(&temp_file.to_string_lossy()),
                    &format!("UPLOAD: Failed to sync temp file: {}", e),
                );
            }
            drop(out);
            drop(field);
            if let Err(response) = reject_trailing_control_field(&mut multipart).await {
                cleanup_temp_dir(&temp_dir).await;
                return response.into_response();
            }

            // The body took as long as its sender liked: the folder is read
            // and its Write asked again before anything is put in it (SD-10).
            let parent = match load_writable_parent(&state, final_parent_id, uid) {
                Ok(parent) => parent,
                Err(response) => {
                    cleanup_temp_dir(&temp_dir).await;
                    return response.into_response();
                }
            };
            let acl = inherited_acl(&parent);
            let (owner_uid, owner_gid) = resolve_owner(&parent, uid, user_default_gid);
            let rich_metadata =
                crate::common::metadata_extractor::extract_inode_rich_metadata_metered(&temp_file, &filename).await;

            let new_inode = match import_uploaded_file(
                &state,
                final_parent_id,
                target.import_name(&filename),
                &temp_file,
                owner_uid,
                owner_gid,
                0o644,
                acl,
                rich_metadata,
                uid,
            )
            .await
            {
                Ok(inode) => inode,
                Err(e) => {
                    cleanup_temp_dir(&temp_dir).await;
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("Failed to import uploaded file: {}", e),
                    )
                        .into_response();
                }
            };

            cleanup_temp_dir(&temp_dir).await;
            let new_inode =
                match commit_upload_target(&state, &target, &parent, &filename, uid, new_inode).await {
                    Ok(inode) => inode,
                    Err(response) => return response.into_response(),
                };

            finalize_uploaded_file(
                &state,
                uid,
                owner_gid,
                &new_inode,
                final_parent_id,
                &filename,
                "Upload",
                format!("Created file via normal upload, ino={}", new_inode.id),
                is_binary,
            )
            .await;

            crate::util::log_event(
                state.metadata.as_ref(),
                "UPLOAD",
                "COMPLETE",
                "INFO",
                new_inode.id,
                new_inode.file_uuid.as_deref(),
                Some(&filename),
                &format!(
                    "Imported uploaded file via backend-aware path, size={} bytes",
                    total_size
                ),
            );

            return (StatusCode::CREATED, Json((*new_inode).clone())).into_response();
        }
    }

    (StatusCode::BAD_REQUEST, "No file field found").into_response()
}

#[derive(serde::Deserialize)]
pub struct CreateUploadDirsRequest {
    pub parent_id: u64,
    pub paths: Vec<String>,
}

/// Creates the directories a folder upload cannot carry on its own.
///
/// An uploaded file builds its own parent chain out of the `path` field, so
/// every directory holding a file appears as a side effect of that file. A
/// directory with nothing underneath has no file to ride along with, and used
/// to vanish from the upload entirely -- the client sends those paths here.
///
/// `mkdir -p` semantics: each component is created if missing and reused if
/// present, so re-uploading a folder merges instead of conflicting, exactly
/// like the implicit chain built for files.
pub async fn create_upload_dirs(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<CreateUploadDirsRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let user_default_gid = resolve_user_default_gid(uid);

    if let Err((status, message)) = load_writable_parent(&state, payload.parent_id, uid) {
        return (status, message).into_response();
    }

    let mut created: Vec<Inode> = Vec::new();
    let mut reported: std::collections::HashSet<u64> = std::collections::HashSet::new();

    for path in &payload.paths {
        let parts: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
        if parts.is_empty() {
            continue;
        }

        let mut current = payload.parent_id;
        let mut top: Option<u64> = None;
        for name in parts {
            current = match create_dir_if_not_exists(&state, current, name, uid, user_default_gid)
                .await
            {
                Ok(ino) => ino,
                Err(response) => return response.into_response(),
            };
            top.get_or_insert(current);
        }

        // Only the directory sitting directly under the upload target is
        // reported back: that is the one the explorer listing has to show.
        if let Some(top) = top {
            if reported.insert(top) {
                if let Ok(Some(inode)) = state.metadata.get_inode(top) {
                    // As any listing shows it to this caller (SR-53).
                    created.push(super::files::inode_for_viewer(&state, &inode, uid));
                }
            }
        }
    }

    (StatusCode::CREATED, Json(created)).into_response()
}

#[derive(serde::Deserialize)]
pub struct UploadInitRequest {
    pub filename: String,
    pub parent_id: u64,
    pub path: Option<String>,
}

#[derive(serde::Serialize)]
pub struct UploadInitResponse {
    pub upload_id: String,
}

pub async fn upload_init(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<UploadInitRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let parent = match state.metadata.get_inode(payload.parent_id) {
        Ok(Some(parent)) => parent,
        Ok(None) => return (StatusCode::NOT_FOUND, "Parent directory not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    // Unseen is missing, before anything else tells it apart (SR-54).
    match super::util::write_denial(&state, &parent, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return (StatusCode::FORBIDDEN, "Write access denied").into_response()
        }
        Some(status) => return (status, "Parent directory not found").into_response(),
    }
    if parent.kind != FileKind::Directory {
        return (StatusCode::BAD_REQUEST, "Parent is not a directory").into_response();
    }

    let upload_id = uuid::Uuid::new_v4().to_string();
    let temp_dir = upload_temp_dir(&upload_id);
    if let Err(e) = tokio::fs::create_dir_all(&temp_dir).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to create temp dir: {}", e),
        )
            .into_response();
    }
    let manifest = UploadSessionManifest {
        uid,
        parent_id: payload.parent_id,
        created_at_secs: unix_now_secs(),
    };
    if let Err(e) = write_upload_manifest(&temp_dir, &manifest).await {
        cleanup_temp_dir(&temp_dir).await;
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to record upload session: {}", e),
        )
            .into_response();
    }

    (StatusCode::OK, Json(UploadInitResponse { upload_id })).into_response()
}

// ---------------------------------------------------------------------------
// Chunked upload sessions
//
// `upload_init` records who opened the session and when in a manifest inside
// the temp dir. `upload_chunk` / `upload_finish` only accept requests from
// that uid, and a background task removes sessions that were never finished
// so an abandoned or malicious client cannot fill the disk indefinitely.
// ---------------------------------------------------------------------------

const UPLOAD_MANIFEST_FILE: &str = "session.json";
/// Upper bound on chunk indices / count per session (with the 1 GiB body
/// limit this is far beyond any realistic single file).
pub(crate) const MAX_UPLOAD_CHUNKS: u32 = 100_000;

#[derive(serde::Serialize, serde::Deserialize)]
struct UploadSessionManifest {
    uid: u32,
    parent_id: u64,
    created_at_secs: u64,
}

fn unix_now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// How long an unfinished chunked upload session (or any stray upload temp
/// dir) is kept before the cleanup task deletes it. `FS_UPLOAD_SESSION_TTL_SECONDS`.
pub(crate) fn upload_session_ttl() -> std::time::Duration {
    let secs = crate::common::env::env_optional_u64("FS_UPLOAD_SESSION_TTL_SECONDS")
        .filter(|v| *v >= 60)
        .unwrap_or(24 * 60 * 60);
    std::time::Duration::from_secs(secs)
}

/// Largest single chunk accepted (`FS_UPLOAD_MAX_CHUNK_BYTES`, default 256 MiB).
fn upload_max_chunk_bytes() -> usize {
    crate::common::env::env_positive_usize("FS_UPLOAD_MAX_CHUNK_BYTES", 256 * 1024 * 1024)
}

async fn write_upload_manifest(
    temp_dir: &FsPath,
    manifest: &UploadSessionManifest,
) -> std::io::Result<()> {
    let bytes = serde_json::to_vec(manifest).map_err(std::io::Error::other)?;
    tokio::fs::write(temp_dir.join(UPLOAD_MANIFEST_FILE), bytes).await
}

async fn read_upload_manifest(temp_dir: &FsPath) -> Option<UploadSessionManifest> {
    let bytes = tokio::fs::read(temp_dir.join(UPLOAD_MANIFEST_FILE))
        .await
        .ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Verify that the session exists, belongs to `uid` and has not expired.
/// Sessions of other users are reported as 404 so their ids cannot be probed.
async fn ensure_upload_session_owner(
    temp_dir: &FsPath,
    uid: u32,
) -> Result<UploadSessionManifest, axum::response::Response> {
    let not_found = || (StatusCode::NOT_FOUND, "Upload session not found").into_response();
    if !temp_dir.is_dir() {
        return Err(not_found());
    }
    let Some(manifest) = read_upload_manifest(temp_dir).await else {
        return Err(not_found());
    };
    if manifest.uid != uid {
        return Err(not_found());
    }
    let age = unix_now_secs().saturating_sub(manifest.created_at_secs);
    if age > upload_session_ttl().as_secs() {
        cleanup_temp_dir(temp_dir).await;
        return Err((StatusCode::GONE, "Upload session expired").into_response());
    }
    Ok(manifest)
}

/// Remove upload temp dirs older than the session TTL. Sessions carry their
/// creation time in the manifest; anything else (legacy dirs, single-shot
/// upload leftovers after a crash) falls back to the directory mtime.
pub(crate) async fn cleanup_expired_upload_sessions() -> usize {
    let root = upload_temp_root();
    let ttl = upload_session_ttl();
    let Ok(mut entries) = tokio::fs::read_dir(&root).await else {
        return 0;
    };
    let now_secs = unix_now_secs();
    let mut removed = 0;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let created_secs = match read_upload_manifest(&path).await {
            Some(manifest) => Some(manifest.created_at_secs),
            None => tokio::fs::metadata(&path)
                .await
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_secs()),
        };
        let Some(created_secs) = created_secs else {
            continue;
        };
        if now_secs.saturating_sub(created_secs) > ttl.as_secs() {
            cleanup_temp_dir(&path).await;
            removed += 1;
        }
    }
    removed
}

/// Background loop: sweep expired upload sessions at startup and then hourly.
pub async fn run_upload_temp_cleanup() {
    loop {
        let removed = cleanup_expired_upload_sessions().await;
        if removed > 0 {
            tracing::info!(
                source = "UPLOAD",
                removed,
                "removed expired upload temp dir(s)"
            );
        }
        tokio::time::sleep(std::time::Duration::from_secs(60 * 60)).await;
    }
}

#[derive(serde::Deserialize)]
pub struct ChunkQuery {
    pub index: u32,
}

/// The largest chunk the route takes: the setting, and never past the
/// route's own 64 MiB (`BODY_LIMIT_LARGE_JSON`), which was the cap while the
/// body was read into memory.
fn chunk_body_limit() -> u64 {
    (upload_max_chunk_bytes() as u64).min(super::BODY_LIMIT_LARGE_JSON as u64)
}

/// A chunk goes to the session's directory as it arrives. It was a `Bytes`
/// argument: up to 64 MiB read into memory before the session's owner was
/// looked at, for any upload id, from any number of requests at once
/// (security-review-2026-10-10.md SD-9).
pub async fn upload_chunk(
    headers: axum::http::HeaderMap,
    State(_state): State<Arc<super::ApiState>>,
    AxumPath(upload_id): AxumPath<String>,
    Query(query): Query<ChunkQuery>,
    request: axum::extract::Request,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let temp_dir = upload_temp_dir(&upload_id);
    if let Err(response) = ensure_upload_session_owner(&temp_dir, uid).await {
        return response;
    }
    if query.index >= MAX_UPLOAD_CHUNKS {
        return (
            StatusCode::BAD_REQUEST,
            format!("Chunk index must be below {MAX_UPLOAD_CHUNKS}"),
        )
            .into_response();
    }
    let limit = chunk_body_limit();
    let declared = headers
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if declared.is_some_and(|length| length > limit) {
        return (StatusCode::PAYLOAD_TOO_LARGE, "Chunk too large").into_response();
    }
    let mut floor = match DiskFloor::enter(declared.unwrap_or(0)) {
        Ok(floor) => floor,
        Err(response) => return response.into_response(),
    };

    // Written beside the chunk under another name and renamed when whole, so
    // a body that stops half way never leaves a short chunk to be combined.
    let chunk_path = temp_dir.join(query.index.to_string());
    let partial = temp_dir.join(format!("{}.part", query.index));
    let written = write_body_to_file(request.into_body(), &partial, limit, &mut floor).await;
    let refusal = match written {
        Ok(_) => tokio::fs::rename(&partial, &chunk_path).await.err().map(|e| {
            (StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to write chunk: {e}")).into_response()
        }),
        Err(response) => Some(response),
    };
    if let Some(response) = refusal {
        let _ = tokio::fs::remove_file(&partial).await;
        return response;
    }

    StatusCode::OK.into_response()
}

/// A request body written to `path` as it arrives, past `limit` bytes refused
/// with 413 (what is written is the caller's to remove). Returns the length.
async fn write_body_to_file(
    body: axum::body::Body,
    path: &FsPath,
    limit: u64,
    floor: &mut DiskFloor,
) -> Result<u64, axum::response::Response> {
    use tokio_stream::StreamExt;
    let internal = |e: std::io::Error| {
        (StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to write chunk: {e}")).into_response()
    };
    let mut file = File::create(path).await.map_err(internal)?;
    let mut stream = body.into_data_stream();
    let mut received: u64 = 0;
    while let Some(piece) = stream.next().await {
        // A client that stops half way is not a server error.
        let piece = piece.map_err(|e| {
            (StatusCode::BAD_REQUEST, format!("Failed to read the request body: {e}")).into_response()
        })?;
        received += piece.len() as u64;
        if received > limit {
            return Err((StatusCode::PAYLOAD_TOO_LARGE, "Chunk too large").into_response());
        }
        floor.wrote(piece.len() as u64).map_err(IntoResponse::into_response)?;
        file.write_all(&piece).await.map_err(internal)?;
    }
    file.sync_all().await.map_err(internal)?;
    Ok(received)
}

#[derive(serde::Deserialize)]
pub struct UploadFinishRequest {
    pub filename: String,
    pub parent_id: u64,
    pub total_chunks: u32,
    pub overwrite: Option<bool>,
    pub path: Option<String>,
}

pub async fn upload_finish(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    AxumPath(upload_id): AxumPath<String>,
    Json(payload): Json<UploadFinishRequest>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    let user_default_gid = resolve_user_default_gid(uid);
    let filename = payload.filename;
    if let Err(message) = crate::common::names::validate_component_name(&filename) {
        return (StatusCode::BAD_REQUEST, message).into_response();
    }
    let temp_dir = upload_temp_dir(&upload_id);

    if let Err(response) = ensure_upload_session_owner(&temp_dir, uid).await {
        return response;
    }
    if payload.total_chunks > MAX_UPLOAD_CHUNKS {
        cleanup_temp_dir(&temp_dir).await;
        return (
            StatusCode::BAD_REQUEST,
            format!("total_chunks exceeds the limit of {MAX_UPLOAD_CHUNKS}"),
        )
            .into_response();
    }

    let final_parent_id = match resolve_upload_parent(
        &state,
        payload.parent_id,
        payload.path.as_deref(),
        uid,
        user_default_gid,
    )
    .await
    {
        Ok(id) => id,
        Err(response) => {
            cleanup_temp_dir(&temp_dir).await;
            return response.into_response();
        }
    };

    let parent = match load_writable_parent(&state, final_parent_id, uid) {
        Ok(parent) => parent,
        Err(response) => {
            cleanup_temp_dir(&temp_dir).await;
            return response.into_response();
        }
    };

    let target = match plan_upload_target(
        &state,
        &parent,
        &filename,
        payload.overwrite.unwrap_or(false),
        uid,
    )
    .await
    {
        Ok(target) => target,
        Err(response) => {
            cleanup_temp_dir(&temp_dir).await;
            return response.into_response();
        }
    };

    let payload_path = temp_dir.join("payload");
    let (total_size, is_binary) =
        match combine_chunks(&temp_dir, &payload_path, payload.total_chunks).await {
            Ok(result) => result,
            Err(response) => {
                cleanup_temp_dir(&temp_dir).await;
                return response.into_response();
            }
        };

    // Joining the chunks took time too: the folder's Write is asked again
    // before anything is put in it (SD-10).
    let parent = match load_writable_parent(&state, final_parent_id, uid) {
        Ok(parent) => parent,
        Err(response) => {
            cleanup_temp_dir(&temp_dir).await;
            return response.into_response();
        }
    };
    let acl = inherited_acl(&parent);
    let (owner_uid, owner_gid) = resolve_owner(&parent, uid, user_default_gid);
    let rich_metadata =
        crate::common::metadata_extractor::extract_inode_rich_metadata_metered(&payload_path, &filename).await;

    let new_inode = match import_uploaded_file(
        &state,
        final_parent_id,
        target.import_name(&filename),
        &payload_path,
        owner_uid,
        owner_gid,
        0o644,
        acl,
        rich_metadata,
        uid,
    )
    .await
    {
        Ok(inode) => inode,
        Err(e) => {
            cleanup_temp_dir(&temp_dir).await;
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to import uploaded file: {}", e),
            )
                .into_response();
        }
    };

    cleanup_temp_dir(&temp_dir).await;
    let new_inode =
        match commit_upload_target(&state, &target, &parent, &filename, uid, new_inode).await {
            Ok(inode) => inode,
            Err(response) => return response.into_response(),
        };

    finalize_uploaded_file(
        &state,
        uid,
        owner_gid,
        &new_inode,
        final_parent_id,
        &filename,
        "Upload Chunked",
        format!("Completed chunked upload, ino={}", new_inode.id),
        is_binary,
    )
    .await;

    crate::util::log_event(
        state.metadata.as_ref(),
        "UPLOAD",
        "COMPLETE",
        "INFO",
        new_inode.id,
        new_inode.file_uuid.as_deref(),
        Some(&filename),
        &format!(
            "Imported chunked upload via backend-aware path, size={} bytes",
            total_size
        ),
    );

    (StatusCode::OK, Json((*new_inode).clone())).into_response()
}

/// The directory an upload lands in: `relative_path` minus the file name,
/// created as needed under `parent_id`. A failure carries its own status: a
/// destination the caller may not write to is 403, which the mobile app
/// stops syncing on; it used to be a 500 like any other error (PA-182).
async fn resolve_upload_parent(
    state: &Arc<super::ApiState>,
    parent_id: u64,
    relative_path: Option<&str>,
    uid: u32,
    user_default_gid: u32,
) -> Result<u64, (StatusCode, String)> {
    let mut current_parent = parent_id;
    let Some(path_str) = relative_path else {
        return Ok(current_parent);
    };

    let parts: Vec<&str> = path_str.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() <= 1 {
        return Ok(current_parent);
    }

    for dir_name in &parts[..parts.len() - 1] {
        current_parent =
            create_dir_if_not_exists(state, current_parent, dir_name, uid, user_default_gid)
                .await?;
    }

    Ok(current_parent)
}

async fn create_dir_if_not_exists(
    state: &Arc<super::ApiState>,
    parent_id: u64,
    name: &str,
    uid: u32,
    user_default_gid: u32,
) -> Result<u64, (StatusCode, String)> {
    let internal = |e: String| (StatusCode::INTERNAL_SERVER_ERROR, e);
    crate::common::names::validate_component_name(name)
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
    let parent = load_writable_parent(state, parent_id, uid)?;

    if let Ok(Some(ino)) = state.metadata.lookup(parent_id, name) {
        let child = state
            .metadata
            .get_inode(ino)
            .map_err(|e| internal(e.to_string()))?
            .ok_or_else(|| internal("Child inode not found".to_string()))?;
        // A folder the caller cannot see is only a name taken, as mkdir
        // says; it is not used, and nothing of it goes back. It used to be
        // reused and returned whole - owner, ACL, xattrs, uuid
        // (security-review-2026-10-07.md SC-34).
        if child.kind == FileKind::Directory && super::util::check_visible(state, &child, uid) {
            return Ok(ino);
        }
        return Err((
            StatusCode::CONFLICT,
            format!("'{}' already exists", name),
        ));
    }

    super::util::ensure_new_folder_fits(state, parent_id, name)
        .map_err(|message| (StatusCode::BAD_REQUEST, message))?;

    let acl = inherited_acl(&parent);
    let (owner_uid, owner_gid) = resolve_owner(&parent, uid, user_default_gid);
    let mode = if (parent.mode & 0o2000) != 0 {
        0o2755
    } else {
        0o755
    };

    let new_inode = state
        .metadata
        .create_directory(parent_id, name, owner_uid, owner_gid, mode, acl)
        .map_err(|e| internal(e.to_string()))?;

    propagate_visibility(state, parent_id, &new_inode);

    let _ = state
        .event_tx
        .send(crate::common::event::FsEvent::FileCreated {
            ino: new_inode.id,
            parent_ino: parent_id,
            name: name.to_string(),
        });

    let _ = state.metadata.log_audit(crate::common::audit::AuditEntry {
        id: None,
        timestamp: std::time::SystemTime::now(),
        uid,
        gid: owner_gid,
        action: "Mkdir (Auto)".to_string(),
        path: name.to_string(),
        status: 0,
        detail: Some(format!(
            "Auto-created intermediate directory, ino={}",
            new_inode.id
        )),
    });

    Ok(new_inode.id)
}

pub(crate) fn load_writable_parent(
    state: &Arc<super::ApiState>,
    parent_id: u64,
    uid: u32,
) -> Result<Inode, (StatusCode, String)> {
    let parent_arc = match state.metadata.get_inode(parent_id) {
        Ok(Some(i)) => i,
        Ok(None) => {
            return Err((
                StatusCode::NOT_FOUND,
                "Parent directory not found".to_string(),
            ))
        }
        Err(e) => return Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
    };
    let parent = (*parent_arc).clone();

    // Unseen is missing, before anything else tells it apart (SR-54).
    match super::util::write_denial(state, &parent, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return Err((StatusCode::FORBIDDEN, "Write access denied".to_string()))
        }
        Some(status) => return Err((status, "Parent directory not found".to_string())),
    }
    if parent.kind != FileKind::Directory {
        return Err((
            StatusCode::BAD_REQUEST,
            "Parent is not a directory".to_string(),
        ));
    }

    Ok(parent)
}

/// The multipart fields that steer an upload (`parent_uuid` is the public
/// share's). The handler acts on `file` as it streams in, so they only count
/// when they come before it.
const UPLOAD_CONTROL_FIELDS: [&str; 4] = ["parent_id", "parent_uuid", "path", "overwrite"];

/// The most a steering field may carry: a path is at most PATH_MAX (4096
/// bytes). `field.text()` read up to the route's limit (1 GiB), and held it
/// twice while turning it into a String (SR-3).
pub(crate) const UPLOAD_CONTROL_FIELD_LIMIT: usize = 8 * 1024;

/// A steering field's value, read up to [`UPLOAD_CONTROL_FIELD_LIMIT`].
pub(crate) async fn read_control_field(
    field: &mut axum::extract::multipart::Field<'_>,
) -> Result<String, (StatusCode, String)> {
    let name = field.name().unwrap_or("").to_string();
    let mut value = Vec::new();
    loop {
        match field.chunk().await {
            Ok(Some(chunk)) => {
                if value.len() + chunk.len() > UPLOAD_CONTROL_FIELD_LIMIT {
                    return Err((StatusCode::PAYLOAD_TOO_LARGE, format!("'{name}' is too long")));
                }
                value.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(e) => {
                return Err((StatusCode::BAD_REQUEST, format!("Failed to read '{name}': {e}")))
            }
        }
    }
    String::from_utf8(value).map_err(|_| (StatusCode::BAD_REQUEST, format!("'{name}' is not UTF-8")))
}

/// After `file`: refuse a steering field that came too late, instead of
/// ignoring it. The Web sent `overwrite` after the file, so choosing
/// "overwrite" in the conflict dialog never took effect (PA-11).
pub(crate) async fn reject_trailing_control_field(
    multipart: &mut Multipart,
) -> Result<(), (StatusCode, String)> {
    if let Ok(Some(field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        if UPLOAD_CONTROL_FIELDS.contains(&name.as_str()) {
            return Err((
                StatusCode::BAD_REQUEST,
                format!("'{name}' must be sent before 'file'"),
            ));
        }
    }
    Ok(())
}

/// Bring a finished upload's temp file into the store, off the async
/// threads: the store copies the whole body — or moves it, when the temp
/// directory is on the pool's filesystem (PA-201). Every upload entrance
/// goes through here: single and chunked uploads, WebDAV PUT, share
/// uploads, the AI chat's own writes. The caller still removes the temp
/// directory afterwards.
///
/// `writer` is who wrote the bytes, recorded as the file's author: it is not
/// always `owner_uid` (an `inherit_owner` folder gives the file to the
/// folder's owner, a share upload to the share's creator), and a reference
/// in the file has to be readable by its author (SR-12).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn import_uploaded_file(
    state: &Arc<super::ApiState>,
    parent: u64,
    name: &str,
    source: &FsPath,
    owner_uid: u32,
    owner_gid: u32,
    mode: u32,
    acl: Acl,
    rich_metadata: Option<String>,
    writer: u32,
) -> Result<Arc<Inode>, String> {
    let metadata = state.metadata.clone();
    let (name, source) = (name.to_string(), source.to_path_buf());
    tokio::task::spawn_blocking(move || {
        let inode = metadata
            .import_temp_file(parent, &name, &source, owner_uid, owner_gid, mode, acl, rich_metadata)
            .map_err(|e| e.to_string())?;
        // The file is in either way; see `util::note_content_writer`.
        if let Err(error) = metadata.note_content_writer(inode.id, writer) {
            tracing::warn!(source = "API", ino = inode.id, writer, %error, "could not record who wrote the content");
        }
        Ok(inode)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// What an upload into `parent/filename` does about a name already taken.
/// Decided, and authorized like a delete (PA-8), before the upload is read;
/// the old item goes only after the new one is fully in, so a failed upload
/// or import leaves it as it was (PA-44). It used to be deleted first,
/// contents and all.
pub(crate) enum UploadTarget {
    /// The name is free: import straight to it.
    Free,
    /// Import under `staging_name` (hidden, same folder), then
    /// [`commit_upload_target`] removes the old item and renames the new one.
    Replace { staging_name: String },
}

impl UploadTarget {
    /// The name `import_file` writes to.
    pub(crate) fn import_name<'a>(&'a self, filename: &'a str) -> &'a str {
        match self {
            Self::Free => filename,
            Self::Replace { staging_name, .. } => staging_name,
        }
    }
}

pub(crate) async fn plan_upload_target(
    state: &Arc<super::ApiState>,
    parent: &Inode,
    filename: &str,
    overwrite: bool,
    uid: u32,
) -> Result<UploadTarget, (StatusCode, String)> {
    let Ok(Some(existing_ino)) = state.metadata.lookup(parent.id, filename) else {
        return Ok(UploadTarget::Free);
    };
    if !overwrite {
        return Err((StatusCode::CONFLICT, "File already exists".to_string()));
    }
    authorize_replacing(state, parent, existing_ino, uid)?;
    // Not derived from `filename`: a long name plus a suffix could pass the
    // 255-byte limit a local backend has.
    Ok(UploadTarget::Replace {
        staging_name: format!(".upload-{}", uuid::Uuid::new_v4()),
    })
}

/// Overwriting deletes what was there: the same checks as a delete (PA-8).
fn authorize_replacing(
    state: &Arc<super::ApiState>,
    parent: &Inode,
    existing_ino: u64,
    uid: u32,
) -> Result<(), (StatusCode, String)> {
    if let Some(existing) = state
        .metadata
        .get_inode(existing_ino)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    {
        crate::api::util::authorize_unlink(state, parent, &existing, uid, true)?;
    }
    Ok(())
}

/// After a successful import, give the new item its name: delete whatever
/// holds the name now, then rename the staged import. Returns the inode as it
/// now reads. If the rename fails the upload is still there under its staging
/// name.
///
/// The body took as long as its sender liked, so what was decided before it
/// was read is decided again here, whether the name still holds the planned
/// inode or not: the caller's Write on the folder, and the delete of what
/// holds the name, contents and all (what was put in the folder meanwhile may
/// be something the caller cannot see; SD-10). A refusal removes the staged
/// import, which the caller no longer has the right to leave there.
pub(crate) async fn commit_upload_target(
    state: &Arc<super::ApiState>,
    target: &UploadTarget,
    parent: &Inode,
    filename: &str,
    uid: u32,
    imported: Arc<Inode>,
) -> Result<Arc<Inode>, (StatusCode, String)> {
    let UploadTarget::Replace { staging_name } = target else {
        return Ok(imported);
    };
    let internal = |e: String| (StatusCode::INTERNAL_SERVER_ERROR, e);
    let refuse = |refusal: (StatusCode, String)| {
        let (state, staging_name, parent_id, staged) =
            (state.clone(), staging_name.clone(), parent.id, imported.id);
        async move {
            let _ = super::files::delete_name(&state, parent_id, staging_name, staged, uid).await;
            refusal
        }
    };
    let parent_now = match load_writable_parent(state, parent.id, uid) {
        Ok(parent_now) => parent_now,
        Err(refusal) => return Err(refuse(refusal).await),
    };
    if let Ok(Some(current)) = state.metadata.lookup(parent.id, filename) {
        if let Err(refusal) = authorize_replacing(state, &parent_now, current, uid) {
            return Err(refuse(refusal).await);
        }
        // What was authorized above, not whatever holds the name by now
        // (SE-19).
        super::files::delete_name(state, parent.id, filename.to_string(), current, uid)
            .await
            .map_err(|e| (super::files::delete_failure_status(&e), e))?;
    }
    // The staged import goes to the name only while it is still the staged
    // import under its staging name, and the name is still free.
    let kept = |message: &str| format!("The upload is kept as '{staging_name}' next to it: {message}");
    match state
        .metadata
        .rename_entry_if(parent.id, staging_name, imported.id, parent.id, filename, None)
    {
        Ok(crate::common::metadata::RenameOutcome::Renamed { .. }) => {}
        Ok(crate::common::metadata::RenameOutcome::NameChanged) => {
            return Err((StatusCode::CONFLICT, kept("it was moved meanwhile")));
        }
        Ok(_) => return Err((StatusCode::CONFLICT, kept("the name was taken meanwhile"))),
        Err(e) => return Err(internal(kept(&e.to_string()))),
    }
    Ok(state
        .metadata
        .get_inode(imported.id)
        .ok()
        .flatten()
        .unwrap_or(imported))
}

pub(crate) fn inherited_acl(parent: &Inode) -> Acl {
    let mut acl = Acl::default();
    if parent.acl.inherit {
        acl.entries = parent.acl.entries.clone();
        acl.inherit = true;
        acl.inherit_owner = parent.acl.inherit_owner;
    }
    acl
}

pub(crate) fn resolve_owner(parent: &Inode, uid: u32, user_default_gid: u32) -> (u32, u32) {
    if parent.acl.inherit_owner {
        return (parent.owner_uid, parent.owner_gid);
    }

    let owner_gid = if (parent.mode & 0o2000) != 0 {
        parent.owner_gid
    } else {
        user_default_gid
    };
    (uid, owner_gid)
}

async fn combine_chunks(
    temp_dir: &FsPath,
    payload_path: &FsPath,
    total_chunks: u32,
) -> Result<(u64, bool), (StatusCode, String)> {
    // The merged copy is written beside the chunks, so it needs their size
    // again on the disk.
    let mut staged = 0u64;
    for i in 0..total_chunks {
        if let Ok(meta) = tokio::fs::metadata(temp_dir.join(i.to_string())).await {
            staged += meta.len();
        }
    }
    DiskFloor::enter(staged)?;
    let mut dest_file = File::create(payload_path).await.map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to create upload payload: {}", e),
        )
    })?;
    let mut total_size = 0;
    let mut is_binary = false;

    for i in 0..total_chunks {
        let chunk_path = temp_dir.join(i.to_string());
        let mut chunk_file = File::open(&chunk_path).await.map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Missing chunk {}: {}", i, e),
            )
        })?;

        if i == 0 {
            let mut sample = vec![0; 8192];
            let sample_len = chunk_file.read(&mut sample).await.map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed to read chunk {}: {}", i, e),
                )
            })?;
            sample.truncate(sample_len);
            is_binary = !crate::common::util::is_text_content(&sample);
            dest_file.write_all(&sample).await.map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed to write upload payload: {}", e),
                )
            })?;
            total_size += sample_len as u64;
        }

        let copied = tokio::io::copy(&mut chunk_file, &mut dest_file)
            .await
            .map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed to append chunk {}: {}", i, e),
                )
            })?;
        total_size += copied;
    }

    if let Err(e) = dest_file.sync_all().await {
        crate::api::util::log_api_error(
            0,
            None,
            Some(&payload_path.to_string_lossy()),
            &format!("UPLOAD: Failed to sync chunked payload: {}", e),
        );
    }

    Ok((total_size, is_binary))
}

pub(crate) async fn finalize_uploaded_file(
    state: &Arc<super::ApiState>,
    uid: u32,
    audit_gid: u32,
    inode: &Arc<Inode>,
    parent_id: u64,
    filename: &str,
    action: &str,
    detail: String,
    _is_binary: bool,
) {
    propagate_visibility(state, parent_id, inode);

    let _ = state
        .event_tx
        .send(crate::common::event::FsEvent::FileCreated {
            ino: inode.id,
            parent_ino: parent_id,
            name: filename.to_string(),
        });

    let _ = state.metadata.log_audit(crate::common::audit::AuditEntry {
        id: None,
        timestamp: std::time::SystemTime::now(),
        uid,
        gid: audit_gid,
        action: action.to_string(),
        path: filename.to_string(),
        status: 0,
        detail: Some(detail),
    });

}

fn propagate_visibility(state: &Arc<super::ApiState>, parent_id: u64, inode: &Arc<Inode>) {
    let direct_users = crate::vfs::def::VirtualFS::get_direct_visible_users(inode);
    if direct_users.is_empty() {
        return;
    }

    crate::vfs::def::propagate_visibility_and_notify(
        state.metadata.as_ref(),
        &state.event_tx,
        parent_id,
    );
}

/// `FS_UPLOAD_TEMP_DIR`, else `$RAG_DATA_DIR/tmp/uploads`: on the pool's
/// disk, where a finished upload is moved in by rename (PA-201) instead of
/// copied out of the RAM-backed /tmp (PA-103).
pub(crate) fn upload_temp_root() -> PathBuf {
    crate::common::env::env_path("FS_UPLOAD_TEMP_DIR")
        .unwrap_or_else(|| crate::common::scratch::work_dir("uploads"))
}

/// What an upload must leave free on the disk it is staged on
/// (`FS_UPLOAD_MIN_FREE_BYTES`, default 1 GiB; 0 turns the check off). The
/// staging area is in the data directory, next to the metadata database:
/// uploads used to be taken until the disk was full, and then every write
/// failed, the database's included (security-review-2026-10-07.md SC-40).
fn upload_min_free_bytes() -> u64 {
    crate::common::env::env_u64("FS_UPLOAD_MIN_FREE_BYTES", 1024 * 1024 * 1024)
}

/// How much all the uploads together write between two looks at the free
/// space.
const DISK_FLOOR_RECHECK_BYTES: u64 = 64 * 1024 * 1024;

/// What every upload has written since the free space was last measured and
/// found above the floor. One count for the whole process: each request
/// looked only at its own 64 MiB, so N in parallel went N times past the
/// floor before any of them looked (security-review-2026-10-10.md SD-50).
/// A look that finds the disk under the floor leaves it as it is, so every
/// write after it looks again, and refuses.
static UNCHECKED_UPLOAD_BYTES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Holds an upload to the free-space floor while it is written: checked
/// before the first byte (with what is known to be coming) and again every
/// [`DISK_FLOOR_RECHECK_BYTES`] of what all uploads write.
pub(crate) struct DiskFloor {
    dir: PathBuf,
    floor: u64,
    unchecked: &'static std::sync::atomic::AtomicU64,
}

impl DiskFloor {
    /// `incoming` is what is known to be on its way (0 when the size is not
    /// known up front).
    pub(crate) fn enter(incoming: u64) -> Result<Self, (StatusCode, String)> {
        Self::at(upload_temp_root(), upload_min_free_bytes(), incoming, &UNCHECKED_UPLOAD_BYTES)
    }

    fn at(
        dir: PathBuf,
        floor: u64,
        incoming: u64,
        unchecked: &'static std::sync::atomic::AtomicU64,
    ) -> Result<Self, (StatusCode, String)> {
        let guard = Self { dir, floor, unchecked };
        guard.ensure(incoming)?;
        Ok(guard)
    }

    fn ensure(&self, incoming: u64) -> Result<(), (StatusCode, String)> {
        if self.floor == 0 {
            return Ok(());
        }
        // The staging root is made on first use; until then its nearest
        // existing ancestor is on the same disk.
        let free = self
            .dir
            .ancestors()
            .find(|dir| dir.exists())
            .and_then(crate::common::scratch::free_bytes);
        match free {
            Some(free) if free < self.floor.saturating_add(incoming) => Err((
                StatusCode::INSUFFICIENT_STORAGE,
                "Not enough free disk space to take this upload".to_string(),
            )),
            // A disk that cannot be measured is not refused.
            _ => Ok(()),
        }
    }

    /// Note `bytes` written; once all uploads have written past the recheck
    /// interval, look again.
    pub(crate) fn wrote(&mut self, bytes: u64) -> Result<(), (StatusCode, String)> {
        use std::sync::atomic::Ordering::Relaxed;
        let total = self.unchecked.fetch_add(bytes, Relaxed).saturating_add(bytes);
        if total < DISK_FLOOR_RECHECK_BYTES {
            return Ok(());
        }
        self.ensure(0)?;
        // Only what this look has seen: others have written meanwhile.
        let _ = self.unchecked.fetch_update(Relaxed, Relaxed, |now| Some(now.saturating_sub(total)));
        Ok(())
    }
}

pub(crate) fn upload_temp_dir(upload_id: &str) -> PathBuf {
    upload_temp_root().join(sanitize_upload_id(upload_id))
}

fn sanitize_upload_id(upload_id: &str) -> String {
    let sanitized: String = upload_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    if sanitized.is_empty() {
        uuid::Uuid::new_v4().to_string()
    } else {
        sanitized
    }
}

pub(crate) async fn cleanup_temp_dir(path: &FsPath) {
    let _ = tokio::fs::remove_dir_all(path).await;
}

/// A request body written to a private temp directory as it arrives
/// (PA-46): WebDAV's PUT and Collabora's PutFile. The caller checks the
/// token and the target first; reading the body is the last refusal
/// (SR-2).
pub(crate) struct StagedBody {
    dir: PathBuf,
    pub(crate) payload: PathBuf,
    /// The first bytes, to tell text from binary without reading the file.
    pub(crate) head: Vec<u8>,
}

impl StagedBody {
    /// Past `limit` bytes the body is refused with 413 and nothing is kept.
    /// `None` is WebDAV's PUT: a filesystem has no cap.
    pub(crate) async fn receive(
        body: axum::body::Body,
        limit: Option<u64>,
    ) -> Result<Self, axum::response::Response> {
        use tokio_stream::StreamExt;
        let internal = |what: &str, e: &dyn std::fmt::Display| {
            (StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to {what}: {e}")).into_response()
        };
        let mut floor = DiskFloor::enter(0).map_err(IntoResponse::into_response)?;
        let dir = upload_temp_dir(&uuid::Uuid::new_v4().to_string());
        if let Err(e) = tokio::fs::create_dir_all(&dir).await {
            return Err(internal("create upload temp dir", &e));
        }
        let mut staged = Self {
            payload: dir.join("payload"),
            dir,
            head: Vec::new(),
        };
        let written = async {
            let mut file = File::create(&staged.payload)
                .await
                .map_err(|e| internal("write request body", &e))?;
            let mut stream = body.into_data_stream();
            let mut received: u64 = 0;
            while let Some(chunk) = stream.next().await {
                // A client that stops half way is not a server error.
                let chunk = chunk.map_err(|e| {
                    (StatusCode::BAD_REQUEST, format!("Failed to read the request body: {e}"))
                        .into_response()
                })?;
                received += chunk.len() as u64;
                if limit.is_some_and(|limit| received > limit) {
                    return Err(
                        (StatusCode::PAYLOAD_TOO_LARGE, "Request body is too large").into_response()
                    );
                }
                floor.wrote(chunk.len() as u64).map_err(IntoResponse::into_response)?;
                if staged.head.len() < 8192 {
                    let take = (8192 - staged.head.len()).min(chunk.len());
                    staged.head.extend_from_slice(&chunk[..take]);
                }
                file.write_all(&chunk)
                    .await
                    .map_err(|e| internal("write request body", &e))?;
            }
            file.sync_all()
                .await
                .map_err(|e| internal("write request body", &e))
        }
        .await;
        match written {
            Ok(()) => Ok(staged),
            Err(response) => {
                staged.discard().await;
                Err(response)
            }
        }
    }

    pub(crate) async fn discard(&self) {
        cleanup_temp_dir(&self.dir).await;
    }
}

pub(crate) fn resolve_user_default_gid(uid: u32) -> u32 {
    users::get_user_by_uid(uid)
        .map(|u| u.primary_group_id())
        .unwrap_or(uid)
}

#[cfg(test)]
mod disk_floor_tests {
    use super::*;

    fn meter() -> &'static std::sync::atomic::AtomicU64 {
        Box::leak(Box::new(std::sync::atomic::AtomicU64::new(0)))
    }

    /// SC-40: an upload is refused when it would leave the disk below the
    /// floor, before it starts and again while it is written.
    #[test]
    fn an_upload_keeps_the_disks_floor() {
        let dir = std::env::temp_dir();
        let free = crate::common::scratch::free_bytes(&dir).expect("the temp dir's disk is measurable");
        assert!(DiskFloor::at(dir.clone(), 0, u64::MAX, meter()).is_ok(), "0 turns the check off");
        assert!(DiskFloor::at(dir.clone(), 1, 0, meter()).is_ok());
        // Far past what is free: other tests write to and free the same
        // disk meanwhile, and one byte past it did not always stay past it.
        let refused = DiskFloor::at(dir.clone(), 1, free.saturating_mul(4).max(1 << 50), meter()).err().unwrap();
        assert_eq!(refused.0, StatusCode::INSUFFICIENT_STORAGE);
        // A directory not made yet is measured by the one above it.
        assert!(DiskFloor::at(dir.join("not-made-yet/below"), 1, 0, meter()).is_ok());

        // Past the floor while writing: noticed at the next recheck.
        let mut floor = DiskFloor::at(dir.clone(), 1, 0, meter()).unwrap();
        floor.floor = u64::MAX;
        assert!(floor.wrote(1).is_ok(), "between checks");
        let refused = floor.wrote(DISK_FLOOR_RECHECK_BYTES).err().unwrap();
        assert_eq!(refused.0, StatusCode::INSUFFICIENT_STORAGE);
    }

    /// SD-50: the recheck interval is counted over every upload at once, so N
    /// uploads each under it still look when together they are past it, and
    /// once the disk is found under the floor, none of them goes on writing.
    #[test]
    fn uploads_in_parallel_are_counted_together() {
        let dir = std::env::temp_dir();
        let together = meter();
        let mut uploads: Vec<DiskFloor> = (0..4).map(|_| DiskFloor::at(dir.clone(), 1, 0, together).unwrap()).collect();
        for upload in &mut uploads {
            upload.floor = u64::MAX;
        }
        let each = DISK_FLOOR_RECHECK_BYTES / 4;
        // Each is far under 64 MiB, and the first three together too.
        for upload in &mut uploads[..3] {
            assert!(upload.wrote(each).is_ok());
        }
        // The fourth brings them to the interval: it looks, and the disk is under the floor.
        assert_eq!(uploads[3].wrote(each).err().unwrap().0, StatusCode::INSUFFICIENT_STORAGE);
        // Every one of them looks at its next write, not only after another 64 MiB.
        for upload in &mut uploads {
            assert_eq!(upload.wrote(1).err().unwrap().0, StatusCode::INSUFFICIENT_STORAGE);
        }
        // A disk that is fine resets the count: the next look is 64 MiB away.
        for upload in &mut uploads {
            upload.floor = 1;
        }
        assert!(uploads[0].wrote(1).is_ok());
        assert_eq!(together.load(std::sync::atomic::Ordering::Relaxed), 0, "counted from zero again");
        assert!(uploads[1].wrote(DISK_FLOOR_RECHECK_BYTES - 1).is_ok());
    }
}

#[cfg(test)]
mod overwrite_tests {
    use super::*;
    use crate::api::test_support::test_state_with_pool;

    /// SR-3: a steering field is read up to its cap; one byte more is 413.
    #[tokio::test]
    async fn a_control_field_past_its_limit_is_refused() {
        use axum::extract::FromRequest;
        async fn read_path_field(value: &str) -> Result<String, (StatusCode, String)> {
            let body = format!(
                "--b\r\nContent-Disposition: form-data; name=\"path\"\r\n\r\n{value}\r\n--b--\r\n"
            );
            let request = axum::http::Request::post("/")
                .header("content-type", "multipart/form-data; boundary=b")
                .body(axum::body::Body::from(body))
                .unwrap();
            let mut multipart = Multipart::from_request(request, &()).await.unwrap();
            let mut field = multipart.next_field().await.unwrap().unwrap();
            read_control_field(&mut field).await
        }
        let longest = "a".repeat(UPLOAD_CONTROL_FIELD_LIMIT);
        assert_eq!(read_path_field(&longest).await.unwrap(), longest);
        let refused = read_path_field(&format!("{longest}a")).await.unwrap_err();
        assert_eq!(refused.0, StatusCode::PAYLOAD_TOO_LARGE);
    }

    /// SR-2: a staged body past its cap is refused with 413; one at the cap
    /// is kept whole until it is discarded.
    #[tokio::test]
    async fn a_staged_body_past_its_limit_is_refused() {
        let staged = StagedBody::receive(axum::body::Body::from(vec![b'x'; 10]), Some(10))
            .await
            .ok()
            .unwrap();
        assert_eq!(std::fs::read(&staged.payload).unwrap().len(), 10);
        assert!(staged.dir.starts_with(upload_temp_root()));
        staged.discard().await;
        assert!(!staged.dir.exists());

        let refused = StagedBody::receive(axum::body::Body::from(vec![b'x'; 11]), Some(10)).await;
        assert_eq!(refused.err().unwrap().status(), StatusCode::PAYLOAD_TOO_LARGE);
    }

    /// PA-201: an upload's temp file is moved into the pool when it can be
    /// (same filesystem), and a plain import still copies.
    #[tokio::test]
    async fn an_upload_is_moved_in_and_a_copy_keeps_its_source() {
        use crate::common::metadata::ROOT_INODE;
        let (state, pool) = test_state_with_pool();
        let temp = pool.join("upload-temp");
        std::fs::write(&temp, b"uploaded").unwrap();
        let moved = import_uploaded_file(&state, ROOT_INODE, "moved.txt", &temp, 0, 0, 0o644, Acl::default(), None, 0)
            .await
            .unwrap();
        assert!(!temp.exists(), "the temp file was moved, not copied");
        assert_eq!(moved.size, 8);
        let blob = state.storage.get_read_path(moved.file_uuid.as_deref().unwrap()).unwrap();
        assert_eq!(std::fs::read(&blob).unwrap(), b"uploaded");

        std::fs::write(&temp, b"kept").unwrap();
        state
            .metadata
            .import_file(ROOT_INODE, "copied.txt", &temp, 0, 0, 0o644, Acl::default(), None)
            .unwrap();
        assert!(temp.exists(), "import_file copies");
        let _ = std::fs::remove_dir_all(&pool);
    }
    use crate::common::metadata::ROOT_INODE;

    fn root(state: &Arc<super::super::ApiState>) -> Inode {
        (*state.metadata.get_inode(ROOT_INODE).unwrap().unwrap()).clone()
    }

    fn import(state: &Arc<super::super::ApiState>, name: &str, source: &FsPath) -> Result<Arc<Inode>, String> {
        state
            .metadata
            .import_file(ROOT_INODE, name, source, 1000, 1000, 0o644, Acl::default(), None)
            .map_err(|e| e.to_string())
    }

    /// PA-44: overwriting keeps the old file until the new one is in. A
    /// failed import leaves it whole; a good one replaces it under the same
    /// name and leaves no staging entry behind.
    #[tokio::test]
    async fn an_overwrite_removes_the_old_file_only_once_the_new_one_is_in() {
        let (state, pool) = test_state_with_pool();
        let source = pool.join("upload-old");
        std::fs::write(&source, b"old contents").unwrap();
        let old = import(&state, "doc.txt", &source).unwrap();
        let parent = root(&state);

        let target = plan_upload_target(&state, &parent, "doc.txt", true, 0).await.unwrap();
        assert!(matches!(target, UploadTarget::Replace { .. }));
        assert_ne!(target.import_name("doc.txt"), "doc.txt");
        assert!(import(&state, target.import_name("doc.txt"), &pool.join("missing")).is_err());
        assert_eq!(state.metadata.lookup(ROOT_INODE, "doc.txt").unwrap(), Some(old.id));
        let old_blob = pool.join(old.file_uuid.as_deref().unwrap());
        assert_eq!(std::fs::read(&old_blob).unwrap(), b"old contents");

        let target = plan_upload_target(&state, &parent, "doc.txt", true, 0).await.unwrap();
        let staging = target.import_name("doc.txt").to_string();
        let source = pool.join("upload-new");
        std::fs::write(&source, b"new").unwrap();
        let imported = import(&state, &staging, &source).unwrap();
        let committed = commit_upload_target(&state, &target, &parent, "doc.txt", 0, imported.clone())
            .await
            .unwrap();
        assert_eq!(committed.id, imported.id);
        assert_eq!(state.metadata.lookup(ROOT_INODE, "doc.txt").unwrap(), Some(imported.id));
        assert_eq!(state.metadata.lookup(ROOT_INODE, &staging).unwrap(), None);
        assert!(state.metadata.get_inode(old.id).unwrap().is_none(), "the old file is gone");
        assert_eq!(
            std::fs::read(pool.join(imported.file_uuid.as_deref().unwrap())).unwrap(),
            b"new"
        );

        assert_eq!(
            plan_upload_target(&state, &parent, "doc.txt", false, 0).await.err().map(|e| e.0),
            Some(StatusCode::CONFLICT)
        );
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SE-19: the staged import goes to the name only while it is still the
    /// one under its staging name. A move that put another file there is a
    /// 409; the other file is not renamed, and the name stays free.
    #[tokio::test]
    async fn a_staged_name_swapped_before_the_commit_is_not_renamed() {
        let (state, pool) = test_state_with_pool();
        let source = pool.join("upload-source");
        std::fs::write(&source, b"body").unwrap();
        let old = import(&state, "doc.txt", &source).unwrap();
        let parent = root(&state);
        let target = plan_upload_target(&state, &parent, "doc.txt", true, 0).await.unwrap();
        assert!(matches!(target, UploadTarget::Replace { .. }));
        let staging = target.import_name("doc.txt").to_string();
        let staged = import(&state, &staging, &source).unwrap();
        // The staged import steps aside; another file takes the staging name.
        state.metadata.rename_entry(ROOT_INODE, &staging, ROOT_INODE, "aside").unwrap();
        let stranger = import(&state, &staging, &source).unwrap();

        let refused = commit_upload_target(&state, &target, &parent, "doc.txt", 0, staged.clone())
            .await
            .expect_err("the staging name is not the staged import any more");

        assert_eq!(refused.0, StatusCode::CONFLICT);
        assert_eq!(state.metadata.lookup(ROOT_INODE, &staging).unwrap(), Some(stranger.id), "the other file was not renamed");
        assert_ne!(state.metadata.lookup(ROOT_INODE, "doc.txt").unwrap(), Some(staged.id), "nothing took the name");
        assert_ne!(state.metadata.lookup(ROOT_INODE, "doc.txt").unwrap(), Some(stranger.id));
        assert!(old.id != staged.id);
        assert_eq!(state.metadata.lookup(ROOT_INODE, "aside").unwrap(), Some(staged.id));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SD-10: what was decided before the body was read is decided again when
    /// the upload is put in place, even when the name still holds the planned
    /// inode: a folder that got something its caller cannot see meanwhile is
    /// not deleted with it, and a folder the caller lost Write on takes
    /// nothing. A refusal leaves the old item, and no staged import.
    #[tokio::test]
    async fn an_overwrite_is_authorized_again_once_the_body_is_in() {
        let (state, pool) = test_state_with_pool();
        let source = pool.join("upload-source");
        std::fs::write(&source, b"body").unwrap();
        let alice = 1001;
        let make_dir = |parent: u64, name: &str| {
            state
                .metadata
                .create_directory(parent, name, alice, alice, 0o755, Acl::default())
                .unwrap()
                .id
        };
        let work = make_dir(ROOT_INODE, "work");
        let slot = make_dir(work, "slot");
        let parent_of = |id: u64| (*state.metadata.get_inode(id).unwrap().unwrap()).clone();
        let stage = |parent: &Inode, target: &UploadTarget| {
            state
                .metadata
                .import_file(parent.id, target.import_name("slot"), &source, alice, alice, 0o644, Acl::default(), None)
                .unwrap()
        };

        // Planned over an empty folder; meanwhile bob puts a private file in it.
        let parent = parent_of(work);
        let target = plan_upload_target(&state, &parent, "slot", true, alice).await.unwrap();
        let staged = stage(&parent, &target);
        state
            .metadata
            .import_file(slot, "secret.txt", &source, 1002, 1002, 0o600, Acl::default(), None)
            .unwrap();
        let refused = commit_upload_target(&state, &target, &parent, "slot", alice, staged.clone())
            .await
            .expect_err("the folder now holds what alice cannot see");
        assert_eq!(refused.0, StatusCode::FORBIDDEN);
        assert_eq!(state.metadata.lookup(work, "slot").unwrap(), Some(slot), "the folder stays");
        assert!(state.metadata.lookup(slot, "secret.txt").unwrap().is_some(), "and so does bob's file");
        assert!(state.metadata.get_inode(staged.id).unwrap().is_none(), "the staged import is removed");

        // Planned while alice could write the folder; then she cannot.
        let old = make_dir(work, "doc.txt");
        let parent = parent_of(work);
        let target = plan_upload_target(&state, &parent, "doc.txt", true, alice).await.unwrap();
        let staged = state
            .metadata
            .import_file(work, target.import_name("doc.txt"), &source, alice, alice, 0o644, Acl::default(), None)
            .unwrap();
        let mut taken = parent_of(work);
        taken.owner_uid = 1002;
        taken.mode = 0o755;
        state.metadata.save_inode(Arc::new(taken)).unwrap();
        let refused = commit_upload_target(&state, &target, &parent, "doc.txt", alice, staged.clone())
            .await
            .expect_err("alice no longer writes the folder");
        assert!(matches!(refused.0, StatusCode::FORBIDDEN | StatusCode::NOT_FOUND), "{refused:?}");
        assert_eq!(state.metadata.lookup(work, "doc.txt").unwrap(), Some(old));
        assert!(state.metadata.get_inode(staged.id).unwrap().is_none());
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SC-34: an existing folder the caller cannot see is a name taken, not
    /// a folder to upload into, and nothing of it is answered; one they can
    /// see comes back as their listing shows it.
    #[tokio::test]
    async fn an_unseen_folder_is_neither_used_nor_described() {
        use crate::api::test_support::make_inode;
        use crate::common::inode::Permission;
        let (state, pool) = test_state_with_pool();
        let mut team = make_inode(2, ROOT_INODE, "team", FileKind::Directory, 2000);
        team.acl.entries.insert("*".to_string(), vec![Permission::Read, Permission::Write]);
        let mut secret = make_inode(3, 2, "secret", FileKind::Directory, 2000);
        secret.xattrs.insert("user.note".to_string(), b"bob only".to_vec());
        for (inode, parent) in [(team, ROOT_INODE), (secret, 2)] {
            let (id, name) = (inode.id, inode.name.clone());
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, &name, id).unwrap();
            state.metadata.refresh_visibility(id).unwrap();
        }
        let mut alice = axum::http::HeaderMap::new();
        alice.insert("x-user-id", "1000".parse().unwrap());
        let call = |paths: Vec<&str>| {
            let (state, alice) = (state.clone(), alice.clone());
            let paths = paths.into_iter().map(str::to_string).collect();
            async move {
                let response = create_upload_dirs(alice, State(state), Json(CreateUploadDirsRequest { parent_id: 2, paths }))
                    .await
                    .into_response();
                let status = response.status();
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                (status, String::from_utf8_lossy(&body).into_owned())
            }
        };
        let (status, body) = call(vec!["secret/new"]).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert!(!body.contains("bob only") && !body.contains("uuid-3"), "{body}");
        assert_eq!(state.metadata.lookup(3, "new").unwrap(), None);

        let (status, body) = call(vec!["mine/new"]).await;
        assert_eq!(status, StatusCode::CREATED, "{body}");
        assert!(body.contains("\"name\":\"mine\""));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// PA-182: the directory chain of an upload answers with the status of
    /// what went wrong. The mobile app stops on a 403 (no write permission
    /// on the destination) and used to see a 500 for it.
    #[tokio::test]
    async fn the_directory_chain_of_an_upload_answers_with_its_own_status() {
        let (state, pool) = test_state_with_pool();
        let status = |r: Result<u64, (StatusCode, String)>| r.err().map(|e| e.0);
        // The root is uid 0's, and everyone else may only read it.
        let stranger = 4242;
        assert_eq!(
            status(resolve_upload_parent(&state, ROOT_INODE, Some("2026/09/a.jpg"), stranger, stranger).await),
            Some(StatusCode::FORBIDDEN)
        );
        assert_eq!(state.metadata.lookup(ROOT_INODE, "2026").unwrap(), None);
        assert_eq!(
            status(resolve_upload_parent(&state, 999_999, Some("2026/a.jpg"), 0, 0).await),
            Some(StatusCode::NOT_FOUND)
        );
        assert_eq!(
            status(resolve_upload_parent(&state, ROOT_INODE, Some("../a.jpg"), 0, 0).await),
            Some(StatusCode::BAD_REQUEST)
        );
        let source = pool.join("upload-file");
        std::fs::write(&source, b"x").unwrap();
        import(&state, "taken", &source).unwrap();
        assert_eq!(
            status(resolve_upload_parent(&state, ROOT_INODE, Some("taken/a.jpg"), 0, 0).await),
            Some(StatusCode::CONFLICT)
        );
        // And the chain is still made where the caller may write.
        let made = resolve_upload_parent(&state, ROOT_INODE, Some("2026/09/a.jpg"), 0, 0)
            .await
            .unwrap();
        let year = state.metadata.lookup(ROOT_INODE, "2026").unwrap().unwrap();
        assert_eq!(state.metadata.lookup(year, "09").unwrap(), Some(made));
        let _ = std::fs::remove_dir_all(&pool);
    }
}

#[cfg(test)]
mod chunk_upload_tests {
    use super::*;
    use crate::api::test_support::test_state_with_pool;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn as_user(uid: u32) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("X-User-ID", uid.to_string().parse().unwrap());
        headers
    }

    /// A body that records whether anything read it.
    fn watched(read: &Arc<AtomicBool>, bytes: &'static [u8]) -> axum::body::Body {
        let read = read.clone();
        axum::body::Body::from_stream(futures::stream::once(async move {
            read.store(true, Ordering::SeqCst);
            Ok::<_, std::io::Error>(axum::body::Bytes::from_static(bytes))
        }))
    }

    /// SD-9: a chunk is looked at for its session's owner before its body is
    /// read (it was a `Bytes` argument: 64 MiB in memory for any upload id),
    /// and it goes to the session's directory as it arrives, whole or not at
    /// all.
    #[tokio::test]
    async fn a_chunk_is_refused_before_its_body_is_read_and_streamed_to_the_session() {
        let (state, pool) = test_state_with_pool();
        let init = upload_init(
            as_user(0),
            State(state.clone()),
            Json(UploadInitRequest { filename: "big.bin".into(), parent_id: crate::common::metadata::ROOT_INODE, path: None }),
        )
        .await
        .into_response();
        assert_eq!(init.status(), StatusCode::OK);
        let body = axum::body::to_bytes(init.into_body(), usize::MAX).await.unwrap();
        let upload_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["upload_id"]
            .as_str()
            .unwrap()
            .to_string();

        let send = |uid: u32, id: &str, index: u32, declared: Option<u64>, bytes: &'static [u8]| {
            let (state, id) = (state.clone(), id.to_string());
            async move {
                let read = Arc::new(AtomicBool::new(false));
                let mut headers = as_user(uid);
                if let Some(declared) = declared {
                    headers.insert("content-length", declared.to_string().parse().unwrap());
                }
                let request = axum::http::Request::post("/").body(watched(&read, bytes)).unwrap();
                let status = upload_chunk(headers, State(state), AxumPath(id), Query(ChunkQuery { index }), request)
                    .await
                    .into_response()
                    .status();
                (status, read.load(Ordering::SeqCst))
            }
        };

        // Someone else's session, and one that does not exist: not read.
        assert_eq!(send(1001, &upload_id, 0, None, b"x").await, (StatusCode::NOT_FOUND, false));
        assert_eq!(send(0, "no-such-session", 0, None, b"x").await, (StatusCode::NOT_FOUND, false));
        // Declared past the chunk limit, or an index past the limit: not read.
        let past = chunk_body_limit() + 1;
        assert_eq!(send(0, &upload_id, 0, Some(past), b"x").await, (StatusCode::PAYLOAD_TOO_LARGE, false));
        assert_eq!(send(0, &upload_id, MAX_UPLOAD_CHUNKS, None, b"x").await, (StatusCode::BAD_REQUEST, false));

        // The owner's chunk is written under its index, with nothing left over.
        assert_eq!(send(0, &upload_id, 3, None, b"chunk three").await, (StatusCode::OK, true));
        let dir = upload_temp_dir(&upload_id);
        assert_eq!(std::fs::read(dir.join("3")).unwrap(), b"chunk three");
        assert!(!dir.join("3.part").exists());

        // A body past the limit while it is written is 413 and leaves no chunk.
        let mut floor = DiskFloor::enter(0).unwrap();
        let refused = write_body_to_file(axum::body::Body::from(vec![b'x'; 11]), &dir.join("9.part"), 10, &mut floor).await;
        assert_eq!(refused.err().unwrap().status(), StatusCode::PAYLOAD_TOO_LARGE);
        let written = write_body_to_file(axum::body::Body::from(vec![b'x'; 10]), &dir.join("8.part"), 10, &mut floor).await;
        assert_eq!(written.ok(), Some(10));

        cleanup_temp_dir(&dir).await;
        let _ = std::fs::remove_dir_all(&pool);
    }
}
