use crate::api::error::AppError;
use super::util::extract_uid;
use crate::common::inode::{Acl, FileKind, Inode};
use axum::{
    extract::{Multipart, Path as AxumPath, Query, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use crate::common::disk_floor::{upload_temp_root, DiskFloor};
use crate::fsops::staging::{Cap, Staged};
use crate::fsops::{OpCtx, Source, Written};
use std::path::{Path as FsPath, PathBuf};
use std::sync::Arc;

pub async fn upload_file(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    mut multipart: Multipart,
) -> impl IntoResponse {
    let ctx = OpCtx::user(extract_uid(&headers), Source::Web);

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
                return AppError::bad_request("parent_id must be sent before file".to_string())
                    .into_response();
            };
            let filename = field.file_name().unwrap_or("uploaded_file").to_string();
            let plan = async {
                let folder = resolve_upload_parent(&state, &ctx, root_parent_id, relative_path.as_deref()).await?;
                Ok::<_, AppError>(state.files.plan_create(&ctx, folder, &filename, overwrite)?)
            }
            .await;
            let plan = match plan {
                Ok(plan) => plan,
                Err(error) => return error.into_response(),
            };
            let staged = match Staged::receive(field, Cap::default()).await {
                Ok(staged) => staged,
                Err(error) => return AppError::from(error).into_response(),
            };
            if let Err(error) = reject_trailing_control_field(&mut multipart).await {
                return error.into_response();
            }
            let written = state.files.commit_create(&ctx, &plan, &staged).await.map_err(AppError::from);
            staged.discard().await;
            return written_response(written);
        }
    }

    AppError::bad_request("No file field found").into_response()
}

/// An upload's answer: the file, 200 when it replaced the contents of one
/// that was there and 201 when it is new.
pub(crate) fn written_response(written: Result<Written, AppError>) -> axum::response::Response {
    match written {
        Ok(written) => {
            let status = if written.replaced { StatusCode::OK } else { StatusCode::CREATED };
            (status, Json((*written.inode).clone())).into_response()
        }
        Err(error) => error.into_response(),
    }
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
    let ctx = crate::fsops::OpCtx::user(uid, crate::fsops::Source::Web);
    let mut created: Vec<Inode> = Vec::new();
    let mut reported: std::collections::HashSet<u64> = std::collections::HashSet::new();

    for path in &payload.paths {
        let parts: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
        let Some(first) = parts.first() else {
            continue;
        };
        let top = match state.files.mkdir_p(&ctx, payload.parent_id, &[first]) {
            Ok(top) => top.folder,
            Err(error) => return AppError::from(error).into_response(),
        };
        if let Err(error) = state.files.mkdir_p(&ctx, top.id, &parts[1..]) {
            return AppError::from(error).into_response();
        }
        // Only the directory sitting directly under the upload target is
        // reported back: that is the one the explorer listing has to show.
        if reported.insert(top.id) {
            // As any listing shows it to this caller (SR-53).
            created.push(super::files::inode_for_viewer(&state, &top, uid));
        }
    }

    (StatusCode::CREATED, Json(created)).into_response()
}

#[derive(serde::Deserialize)]
pub struct UploadInitRequest {
    pub parent_id: u64,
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
        Ok(None) => return AppError::not_found("Parent directory not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };

    // Unseen is missing, before anything else tells it apart (SR-54).
    match super::util::write_denial(&state, &parent, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return AppError::forbidden("Write access denied").into_response()
        }
        Some(status) => return (status, "Parent directory not found").into_response(),
    }
    if parent.kind != FileKind::Directory {
        return AppError::bad_request("Parent is not a directory").into_response();
    }

    let upload_id = uuid::Uuid::new_v4().to_string();
    let temp_dir = upload_temp_dir(&upload_id);
    if let Err(e) = tokio::fs::create_dir_all(&temp_dir).await {
        return AppError::internal(format!("Failed to create temp dir: {}", e))
            .into_response();
    }
    let manifest = UploadSessionManifest {
        uid,
        parent_id: payload.parent_id,
        created_at_secs: unix_now_secs(),
    };
    if let Err(e) = write_upload_manifest(&temp_dir, &manifest).await {
        cleanup_temp_dir(&temp_dir).await;
        return AppError::internal(format!("Failed to record upload session: {}", e))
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
    let not_found = || AppError::not_found("Upload session not found").into_response();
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
        return Err(AppError::new(StatusCode::GONE, "Upload session expired").into_response());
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
        return AppError::bad_request(format!("Chunk index must be below {MAX_UPLOAD_CHUNKS}"))
            .into_response();
    }
    let limit = chunk_body_limit();
    let declared = headers
        .get(axum::http::header::CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok());
    if declared.is_some_and(|length| length > limit) {
        return AppError::new(StatusCode::PAYLOAD_TOO_LARGE, "Chunk too large").into_response();
    }
    let mut floor = match DiskFloor::enter(declared.unwrap_or(0)) {
        Ok(floor) => floor,
        Err(full) => return AppError::from(full).into_response(),
    };

    // Written beside the chunk under another name and renamed when whole, so
    // a body that stops half way never leaves a short chunk to be joined.
    let chunk_path = temp_dir.join(query.index.to_string());
    let partial = temp_dir.join(format!("{}.part", query.index));
    let written = crate::fsops::staging::write_stream(
        request.into_body().into_data_stream(),
        &partial,
        Cap::at_most(limit),
        &mut floor,
    )
    .await
    .map_err(AppError::from);
    let refusal = match written {
        Ok(_) => tokio::fs::rename(&partial, &chunk_path)
            .await
            .err()
            .map(|e| AppError::internal(format!("Failed to write chunk: {e}"))),
        Err(error) => Some(error),
    };
    if let Some(error) = refusal {
        let _ = tokio::fs::remove_file(&partial).await;
        return error.into_response();
    }

    StatusCode::OK.into_response()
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
    let ctx = OpCtx::user(uid, Source::Web);
    let temp_dir = upload_temp_dir(&upload_id);
    if let Err(response) = ensure_upload_session_owner(&temp_dir, uid).await {
        return response;
    }
    let written = async {
        if payload.total_chunks > MAX_UPLOAD_CHUNKS {
            return Err(AppError::bad_request(format!("total_chunks exceeds the limit of {MAX_UPLOAD_CHUNKS}")));
        }
        let folder = resolve_upload_parent(&state, &ctx, payload.parent_id, payload.path.as_deref()).await?;
        let plan = state.files.plan_create(&ctx, folder, &payload.filename, payload.overwrite.unwrap_or(false))?;
        // The session's directory goes with the joined body.
        let staged = Staged::join_chunks(temp_dir.clone(), payload.total_chunks).await?;
        let written = state.files.commit_create(&ctx, &plan, &staged).await?;
        staged.discard().await;
        Ok(written)
    }
    .await;
    if written.is_err() {
        cleanup_temp_dir(&temp_dir).await;
    }
    written_response(written)
}

/// The directory an upload lands in: `relative_path` minus the file name,
/// created as needed under `parent_id`. A failure carries its own status: a
/// destination the caller may not write to is 403, which the mobile app
/// stops syncing on; it used to be a 500 like any other error (PA-182).
async fn resolve_upload_parent(
    state: &Arc<super::ApiState>,
    ctx: &crate::fsops::OpCtx,
    parent_id: u64,
    relative_path: Option<&str>,
) -> Result<u64, AppError> {
    let Some(path_str) = relative_path else {
        return Ok(parent_id);
    };
    let parts: Vec<&str> = path_str.split('/').filter(|s| !s.is_empty()).collect();
    let Some((_, folders)) = parts.split_last() else {
        return Ok(parent_id);
    };
    Ok(state.files.mkdir_p(ctx, parent_id, folders)?.folder.id)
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
) -> Result<String, AppError> {
    let name = field.name().unwrap_or("").to_string();
    let mut value = Vec::new();
    loop {
        match field.chunk().await {
            Ok(Some(chunk)) => {
                if value.len() + chunk.len() > UPLOAD_CONTROL_FIELD_LIMIT {
                    return Err(AppError::new(StatusCode::PAYLOAD_TOO_LARGE, format!("'{name}' is too long")));
                }
                value.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(e) => {
                return Err(AppError::bad_request(format!("Failed to read '{name}': {e}")))
            }
        }
    }
    String::from_utf8(value).map_err(|_| AppError::bad_request(format!("'{name}' is not UTF-8")))
}

/// After `file`: refuse a steering field that came too late, instead of
/// ignoring it. The Web sent `overwrite` after the file, so choosing
/// "overwrite" in the conflict dialog never took effect (PA-11).
pub(crate) async fn reject_trailing_control_field(
    multipart: &mut Multipart,
) -> Result<(), AppError> {
    if let Ok(Some(field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        if UPLOAD_CONTROL_FIELDS.contains(&name.as_str()) {
            return Err(AppError::bad_request(format!("'{name}' must be sent before 'file'")));
        }
    }
    Ok(())
}

/// Bring a finished upload's temp file into the store, off the async
/// threads: the store copies the whole body — or moves it, when the temp
/// directory is on the pool's filesystem (PA-201). Single, chunked and
/// share uploads of a new file come here through [`store_upload`]; WebDAV
/// PUT and the AI chat's uploads call it directly. The caller still removes
/// the temp directory afterwards.
///
/// `writer` is who wrote the bytes, recorded as the file's author: it is not
/// always `owner_uid` (an `inherit_owner` folder gives the file to the
/// folder's owner, a share upload to the share's creator), and a reference
/// in the file has to be readable by its author (SR-12).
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

pub(crate) fn resolve_user_default_gid(uid: u32) -> u32 {
    users::get_user_by_uid(uid)
        .map(|u| u.primary_group_id())
        .unwrap_or(uid)
}

#[cfg(test)]
mod overwrite_tests {
    use super::*;
    use crate::api::test_support::test_state_with_pool;

    /// SR-3: a steering field is read up to its cap; one byte more is 413.
    #[tokio::test]
    async fn a_control_field_past_its_limit_is_refused() {
        use axum::extract::FromRequest;
        async fn read_path_field(value: &str) -> Result<String, AppError> {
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
        assert_eq!(refused.status(), StatusCode::PAYLOAD_TOO_LARGE);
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

    fn import(state: &Arc<super::super::ApiState>, name: &str, source: &FsPath) -> Result<Arc<Inode>, String> {
        state
            .metadata
            .import_file(ROOT_INODE, name, source, 1000, 1000, 0o644, Acl::default(), None)
            .map_err(|e| e.to_string())
    }

    async fn staged(bytes: &'static [u8]) -> Staged {
        let body = futures::stream::iter([Ok::<_, String>(bytes::Bytes::from_static(bytes))]);
        Staged::receive(body, Cap::default()).await.unwrap()
    }

    /// AR-11: an overwriting upload replaces the contents of the file that
    /// is there, like a PUT. The file keeps its ino and uuid, and with them
    /// its share links and public pages; a failed replacement leaves the old
    /// contents whole (PA-44).
    #[tokio::test]
    async fn an_overwrite_replaces_the_contents_and_keeps_the_file() {
        let (state, pool) = test_state_with_pool();
        let source = pool.join("upload-old");
        std::fs::write(&source, b"old contents").unwrap();
        let old = import(&state, "doc.txt", &source).unwrap();
        let blob = pool.join(old.file_uuid.as_deref().unwrap());
        state
            .metadata
            .create_share(crate::common::metadata::Share {
                token: "tok".to_string(),
                inode_id: Some(old.id),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: false,
                photo_album_id: None,
            })
            .unwrap();
        let ctx = OpCtx::user(0, Source::Web);
        let plan = state.files.plan_create(&ctx, ROOT_INODE, "doc.txt", true).unwrap();
        assert!(plan.replaces());

        let failed = state
            .files
            .replace_contents(&ctx, old.id, crate::fsops::Contents::File(pool.join("missing")))
            .await;
        assert!(failed.is_err());
        assert_eq!(std::fs::read(&blob).unwrap(), b"old contents");

        let written = state.files.commit_create(&ctx, &plan, &staged(b"new").await).await.unwrap();
        assert!(written.replaced);
        assert_eq!((written.inode.id, &written.inode.file_uuid), (old.id, &old.file_uuid));
        assert_eq!(state.metadata.lookup(ROOT_INODE, "doc.txt").unwrap(), Some(old.id));
        assert_eq!(std::fs::read(&blob).unwrap(), b"new");
        assert!(state.metadata.get_share("tok").unwrap().is_some(), "the share link still works");

        let refused = state.files.plan_create(&ctx, ROOT_INODE, "doc.txt", false).unwrap_err();
        assert_eq!(AppError::from(refused).status(), StatusCode::CONFLICT);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// A folder of the uploaded name is not a file to write to.
    #[tokio::test]
    async fn an_overwrite_of_a_folder_is_refused() {
        let (state, pool) = test_state_with_pool();
        let ctx = OpCtx::user(0, Source::Web);
        state.files.mkdir(&ctx, ROOT_INODE, "doc.txt", None).unwrap();
        let refused = state.files.plan_create(&ctx, ROOT_INODE, "doc.txt", true).unwrap_err();
        assert_eq!(AppError::from(refused).status(), StatusCode::CONFLICT);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SD-10: what was decided before the body was read is decided again when
    /// the upload is put in place. A file the caller lost Write on is not
    /// written; the contents stay as they were.
    #[tokio::test]
    async fn an_overwrite_is_authorized_again_once_the_body_is_in() {
        let (state, pool) = test_state_with_pool();
        let source = pool.join("upload-source");
        std::fs::write(&source, b"body").unwrap();
        let alice = 1001;
        let work = state
            .metadata
            .create_directory(ROOT_INODE, "work", alice, alice, 0o755, Acl::default())
            .unwrap()
            .id;
        let mine = state
            .metadata
            .import_file(work, "doc.txt", &source, alice, alice, 0o644, Acl::default(), None)
            .unwrap();
        let blob = pool.join(mine.file_uuid.as_deref().unwrap());

        // Planned while alice could write the file; then it is bob's.
        let ctx = OpCtx::user(alice, Source::Web);
        let plan = state.files.plan_create(&ctx, work, "doc.txt", true).unwrap();
        state
            .metadata
            .update_inode(mine.id, &crate::common::metadata::InodeUpdate { owner_uid: Some(1002), ..Default::default() })
            .unwrap();
        let refused = state.files.commit_create(&ctx, &plan, &staged(b"new").await).await.unwrap_err();
        assert!(
            matches!(AppError::from(refused.clone()).status(), StatusCode::FORBIDDEN | StatusCode::NOT_FOUND),
            "{refused:?}"
        );
        assert_eq!(std::fs::read(&blob).unwrap(), b"body");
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
        let status = |r: Result<u64, AppError>| r.err().map(|e| e.status());
        // The root is uid 0's, and everyone else may only read it.
        let stranger = crate::fsops::OpCtx::user(4242, crate::fsops::Source::Web);
        let root = crate::fsops::OpCtx::user(0, crate::fsops::Source::Web);
        assert_eq!(
            status(resolve_upload_parent(&state, &stranger, ROOT_INODE, Some("2026/09/a.jpg")).await),
            Some(StatusCode::FORBIDDEN)
        );
        assert_eq!(state.metadata.lookup(ROOT_INODE, "2026").unwrap(), None);
        assert_eq!(
            status(resolve_upload_parent(&state, &root, 999_999, Some("2026/a.jpg")).await),
            Some(StatusCode::NOT_FOUND)
        );
        assert_eq!(
            status(resolve_upload_parent(&state, &root, ROOT_INODE, Some("../a.jpg")).await),
            Some(StatusCode::BAD_REQUEST)
        );
        let source = pool.join("upload-file");
        std::fs::write(&source, b"x").unwrap();
        import(&state, "taken", &source).unwrap();
        assert_eq!(
            status(resolve_upload_parent(&state, &root, ROOT_INODE, Some("taken/a.jpg")).await),
            Some(StatusCode::CONFLICT)
        );
        // And the chain is still made where the caller may write.
        let made = resolve_upload_parent(&state, &root, ROOT_INODE, Some("2026/09/a.jpg"))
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
            Json(UploadInitRequest { parent_id: crate::common::metadata::ROOT_INODE }),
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

        // A body past the limit while it is written is 413.
        let write = |bytes: Vec<u8>, name: &'static str| {
            let path = dir.join(name);
            async move {
                let mut floor = DiskFloor::enter(0).unwrap();
                let body = axum::body::Body::from(bytes).into_data_stream();
                crate::fsops::staging::write_stream(body, &path, Cap::at_most(10), &mut floor).await
            }
        };
        let refused = write(vec![b'x'; 11], "9.part").await.map_err(AppError::from);
        assert_eq!(refused.err().unwrap().status(), StatusCode::PAYLOAD_TOO_LARGE);
        assert_eq!(write(vec![b'x'; 10], "8.part").await.ok(), Some(10));

        cleanup_temp_dir(&dir).await;
        let _ = std::fs::remove_dir_all(&pool);
    }
}
