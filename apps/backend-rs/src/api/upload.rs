use super::util::{check_writable, extract_uid};
use crate::common::inode::{Acl, FileKind, Inode};
use axum::body::Bytes;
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

        if name == "parent_id" {
            if let Ok(val) = field.text().await {
                parent_id = val.parse::<u64>().ok();
            }
        } else if name == "overwrite" {
            if let Ok(val) = field.text().await {
                overwrite = val.parse::<bool>().unwrap_or(false);
            }
        } else if name == "path" {
            if let Ok(val) = field.text().await {
                relative_path = Some(val);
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
                Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
            };

            let parent = match load_writable_parent(&state, final_parent_id, uid) {
                Ok(parent) => parent,
                Err(response) => return response.into_response(),
            };

            let filename = field.file_name().unwrap_or("uploaded_file").to_string();
            if let Err(response) =
                delete_existing_if_needed(&state, &parent, &filename, overwrite).await
            {
                return response.into_response();
            }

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

            let acl = inherited_acl(&parent);
            let (owner_uid, owner_gid) = resolve_owner(&parent, uid, user_default_gid);
            let rich_metadata =
                crate::metadata_extractor::extract_inode_rich_metadata(&temp_file, &filename).await;

            let new_inode = match state.metadata.import_file(
                final_parent_id,
                &filename,
                &temp_file,
                owner_uid,
                owner_gid,
                0o644,
                acl,
                rich_metadata,
            ) {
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

    if parent.kind != FileKind::Directory {
        return (StatusCode::BAD_REQUEST, "Parent is not a directory").into_response();
    }
    if !check_writable(&state, &parent, uid) {
        return (StatusCode::FORBIDDEN, "Write access denied").into_response();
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

    (StatusCode::OK, Json(UploadInitResponse { upload_id })).into_response()
}

#[derive(serde::Deserialize)]
pub struct ChunkQuery {
    pub index: u32,
}

pub async fn upload_chunk(
    _headers: axum::http::HeaderMap,
    State(_state): State<Arc<super::ApiState>>,
    AxumPath(upload_id): AxumPath<String>,
    Query(query): Query<ChunkQuery>,
    body: Bytes,
) -> impl IntoResponse {
    let temp_dir = upload_temp_dir(&upload_id);
    if !temp_dir.exists() {
        return (StatusCode::NOT_FOUND, "Upload session not found").into_response();
    }

    let chunk_path = temp_dir.join(query.index.to_string());
    if let Err(e) = tokio::fs::write(&chunk_path, &body).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to write chunk: {}", e),
        )
            .into_response();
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
    let user_default_gid = resolve_user_default_gid(uid);
    let filename = payload.filename;
    let temp_dir = upload_temp_dir(&upload_id);

    if !temp_dir.exists() {
        return (StatusCode::NOT_FOUND, "Upload session not found").into_response();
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
        Err(e) => {
            cleanup_temp_dir(&temp_dir).await;
            return (StatusCode::INTERNAL_SERVER_ERROR, e).into_response();
        }
    };

    let parent = match load_writable_parent(&state, final_parent_id, uid) {
        Ok(parent) => parent,
        Err(response) => {
            cleanup_temp_dir(&temp_dir).await;
            return response.into_response();
        }
    };

    if let Err(response) = delete_existing_if_needed(
        &state,
        &parent,
        &filename,
        payload.overwrite.unwrap_or(false),
    )
    .await
    {
        cleanup_temp_dir(&temp_dir).await;
        return response.into_response();
    }

    let payload_path = temp_dir.join("payload");
    let (total_size, is_binary) =
        match combine_chunks(&temp_dir, &payload_path, payload.total_chunks).await {
            Ok(result) => result,
            Err(response) => {
                cleanup_temp_dir(&temp_dir).await;
                return response.into_response();
            }
        };

    let acl = inherited_acl(&parent);
    let (owner_uid, owner_gid) = resolve_owner(&parent, uid, user_default_gid);
    let rich_metadata =
        crate::metadata_extractor::extract_inode_rich_metadata(&payload_path, &filename).await;

    let new_inode = match state.metadata.import_file(
        final_parent_id,
        &filename,
        &payload_path,
        owner_uid,
        owner_gid,
        0o644,
        acl,
        rich_metadata,
    ) {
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

async fn resolve_upload_parent(
    state: &Arc<super::ApiState>,
    parent_id: u64,
    relative_path: Option<&str>,
    uid: u32,
    user_default_gid: u32,
) -> Result<u64, String> {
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
) -> Result<u64, String> {
    let parent_arc = state
        .metadata
        .get_inode(parent_id)
        .map_err(|e| e.to_string())?
        .ok_or("Parent not found")?;
    let parent = (*parent_arc).clone();

    if parent.kind != FileKind::Directory {
        return Err("Parent is not a directory".to_string());
    }
    if !check_writable(state, &parent, uid) {
        return Err("Write access denied".to_string());
    }

    if let Some(&ino) = parent.children.get(name) {
        let child = state
            .metadata
            .get_inode(ino)
            .map_err(|e| e.to_string())?
            .ok_or("Child inode not found")?;
        if child.kind == FileKind::Directory {
            return Ok(ino);
        }
        return Err(format!("'{}' exists but is not a directory", name));
    }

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
        .map_err(|e| e.to_string())?;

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

    if parent.kind != FileKind::Directory {
        return Err((
            StatusCode::BAD_REQUEST,
            "Parent is not a directory".to_string(),
        ));
    }
    if !check_writable(state, &parent, uid) {
        return Err((StatusCode::FORBIDDEN, "Write access denied".to_string()));
    }

    Ok(parent)
}

pub(crate) async fn delete_existing_if_needed(
    state: &Arc<super::ApiState>,
    parent: &Inode,
    filename: &str,
    overwrite: bool,
) -> Result<(), (StatusCode, String)> {
    let Some(existing_ino) = parent.children.get(filename).copied() else {
        return Ok(());
    };

    if !overwrite {
        return Err((StatusCode::CONFLICT, "File already exists".to_string()));
    }

    super::files::delete_recursive(state, existing_ino)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    remove_parent_child_link(state, parent.id, filename)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    Ok(())
}

fn remove_parent_child_link(
    state: &Arc<super::ApiState>,
    parent_id: u64,
    filename: &str,
) -> Result<(), String> {
    let Some(parent_arc) = state
        .metadata
        .get_inode(parent_id)
        .map_err(|e| e.to_string())?
    else {
        return Ok(());
    };

    let mut parent = (*parent_arc).clone();
    parent.children.remove(filename);
    let now = std::time::SystemTime::now();
    parent.mtime = now;
    parent.ctime = now;
    state
        .metadata
        .save_inode(Arc::new(parent))
        .map_err(|e| e.to_string())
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
    is_binary: bool,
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

    let index_state = state.clone();
    let index_inode = inode.clone();
    let index_filename = filename.to_string();
    tokio::spawn(async move {
        maybe_queue_auto_index(&index_state, &index_inode, &index_filename, is_binary).await;
    });
}

fn propagate_visibility(state: &Arc<super::ApiState>, parent_id: u64, inode: &Arc<Inode>) {
    let direct_users = crate::def::VirtualFS::get_direct_visible_users(inode);
    if direct_users.is_empty() {
        return;
    }

    let affected = crate::def::VirtualFS::update_visibility_recursive(
        state.metadata.as_ref(),
        parent_id,
        direct_users,
        std::collections::HashSet::new(),
    );
    for (a_ino, a_parent_ino) in affected {
        let _ = state
            .event_tx
            .send(crate::common::event::FsEvent::AclUpdated {
                ino: a_ino,
                parent_ino: a_parent_ino,
            });
    }
}

async fn maybe_queue_auto_index(
    state: &Arc<super::ApiState>,
    inode: &Arc<Inode>,
    filename: &str,
    _is_binary: bool,
) {
    if !state.auto_index || !state.ai_processing_enabled {
        return;
    }

    let Some(file_uuid) = inode.file_uuid.as_ref() else {
        return;
    };

    let full_path = crate::util::get_full_path(state.metadata.as_ref(), inode.id)
        .unwrap_or_else(|_| filename.to_string());
    let task = crate::task_queue::Task {
        id: uuid::Uuid::new_v4().to_string(),
        task_type: "rag_index".to_string(),
        payload: serde_json::json!({
            "uuid": file_uuid,
            "filename": filename,
            "path": full_path
        }),
    };

    if let Err(e) = state.task_queue.enqueue(&task).await {
        crate::api::util::log_api_error(
            inode.id,
            Some(file_uuid),
            None,
            &format!(
                "AI_index: Failed to auto-queue RAG index task for {}: {}",
                filename, e
            ),
        );
    } else {
        crate::util::log_event(
            state.metadata.as_ref(),
            "AI_index",
            "START",
            "INFO",
            inode.id,
            Some(file_uuid),
            Some(filename),
            &format!(
                "Auto-queued RAG index task for {} ({})",
                filename, file_uuid
            ),
        );
    }
}

pub(crate) fn upload_temp_root() -> PathBuf {
    std::env::var("FS_UPLOAD_TEMP_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir().join("rag-system-uploads"))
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
