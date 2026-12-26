//! Writes through a writable share: a folder, a delete, a rename, a file,
//! and the chunked upload.

use super::*;

pub(super) fn ensure_share_writable_dir(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
    uuid: Option<&String>,
    path: Option<&String>,
) -> Result<(Share, Arc<crate::common::inode::Inode>, ScopedShare), AppError> {
    let (share, root) = load_public_share(state, token, Some(headers))?;
    if !share.allow_write {
        return Err(AppError::forbidden("Share is read-only".to_string()));
    }
    if !root.is_dir() {
        return Err(AppError::bad_request("Writable shares require a directory".to_string()));
    }
    let (node, scope) = share_scope::resolve_inode(state, &root, share.created_by, uuid, path)?;
    // An album share is never writable (`create_photo_album_share`).
    let ShareNode::Inode(inode) = node else {
        return Err(AppError::forbidden("Share is read-only".to_string()));
    };
    if inode.kind != crate::common::inode::FileKind::Directory {
        return Err(AppError::bad_request("Target is not a directory".to_string()));
    }
    if !crate::services::access::check_writable(state, &inode, share.created_by) {
        return Err(AppError::forbidden("Write access denied".to_string()));
    }
    Ok((share, inode, scope))
}

pub(super) fn ensure_safe_child_name(name: &str) -> Result<(), AppError> {
    crate::common::names::validate_component_name(name).map_err(AppError::bad_request)
}

pub async fn create_public_share_directory(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<PublicCreateDirectoryRequest>,
) -> Result<impl IntoResponse, AppError> {
    ensure_safe_child_name(&payload.name)?;
    let (share, parent, scope) = ensure_share_writable_dir(
        &state,
        &token,
        &headers,
        payload.parent_uuid.as_ref(),
        payload.path.as_ref(),
    )?;
    // A folder is one of the share's entries, as a file is: it counts
    // against the share's file allowance (and is given back if it is not
    // made), and the disk's floor holds it too (SC-40; SD-12 - the folders
    // had neither).
    let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();
    crate::common::disk_floor::DiskFloor::enter(0)?;
    match state.share_uploads.reserve(&share.token, 0, limits) {
        Ok(true) => {}
        Ok(false) => return Err(share_upload_quota_spent()),
        Err(e) => return Err(AppError::internal(e.to_string())),
    }
    let visitor = crate::fsops::OpCtx::new(
        crate::fsops::Actor::ShareVisitor { creator: scope.owner_uid(), token: share.token.clone() },
        crate::fsops::Source::Share,
    );
    let made = crate::api::files::create_directory_as(
        &state,
        &visitor,
        crate::api::files::CreateDirectoryRequest {
            parent_id: parent.id,
            name: payload.name,
            overwrite: payload.overwrite,
        },
    )
    .await;
    match made {
        Ok(folder) => Ok((StatusCode::CREATED, Json(ShareEntry::of(&share.token, &folder.name, &folder)))),
        Err(refused) => {
            if let Err(error) = state.share_uploads.release(&share.token, 0) {
                tracing::warn!(source = "API", %error, "could not give back a share's upload allowance");
            }
            Err(refused)
        }
    }
}

pub async fn delete_public_share_path(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    let (share, root) = load_public_share(&state, &token, Some(&headers))?;
    if !share.allow_write {
        return Err(AppError::forbidden("Share is read-only".to_string()));
    }
    // The name the walk went through is the one taken out, not the first name
    // the store keeps for the file (SE-2).
    let (entry, scope) = share_scope::resolve_named_entry(
        &state,
        &root,
        share.created_by,
        query.get("uuid"),
        query.get("path"),
    )?;
    if Some(entry.target.id) == share.tree_root() || entry.parent.is_none() {
        return Err(AppError::bad_request("Cannot delete shared root".to_string()));
    }
    let visitor = crate::fsops::OpCtx::new(
        crate::fsops::Actor::ShareVisitor { creator: scope.owner_uid(), token: share.token.clone() },
        crate::fsops::Source::Share,
    );
    Ok(crate::api::files::delete_named_inode(&state, &visitor, &entry.target).await)
}

pub async fn rename_public_share_path(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<PublicRenameRequest>,
) -> Result<impl IntoResponse, AppError> {
    ensure_safe_child_name(&payload.new_name)?;
    let (share, root) = load_public_share(&state, &token, Some(&headers))?;
    if !share.allow_write {
        return Err(AppError::forbidden("Share is read-only".to_string()));
    }
    let (entry, scope) = share_scope::resolve_named_entry(
        &state,
        &root,
        share.created_by,
        payload.uuid.as_ref(),
        payload.path.as_ref(),
    )?;
    if Some(entry.target.id) == share.tree_root() || entry.parent.is_none() {
        return Err(AppError::bad_request("Cannot rename shared root".to_string()));
    }
    let visitor = crate::fsops::OpCtx::new(
        crate::fsops::Actor::ShareVisitor { creator: scope.owner_uid(), token: share.token.clone() },
        crate::fsops::Source::Share,
    );
    Ok(crate::api::files::rename_named_inode(&state, &visitor, &entry.target, &payload.new_name))
}

/// A writable share that has taken all it may (SC-40): 507, the status for a
/// store that cannot take more.
pub(super) fn share_upload_quota_spent() -> AppError {
    AppError::new(StatusCode::INSUFFICIENT_STORAGE, "This share has taken all the uploads it allows".to_string())
}

/// The answer to a visitor's upload of `name`: the row the share's listing
/// has for it. The file's owner, ACL and xattrs are not the visitor's to read
/// (project-review-fixes-2026-12-26.md).
fn written_entry(token: &str, name: &str, written: &crate::fsops::Written) -> axum::response::Response {
    (crate::api::upload::written_status(written), Json(ShareEntry::of(token, name, &written.inode))).into_response()
}

pub async fn upload_public_share_file(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    mut multipart: Multipart,
) -> Result<impl IntoResponse, AppError> {
    // The route takes no session and a body up to BODY_LIMIT_FILE, so the
    // share has to take uploads before any of the body is read: sharing on,
    // the share there, not expired, its password cookie, allow_write (SR-3).
    // The directory is resolved once `parent_uuid` / `path` have arrived.
    let share = load_public_share_record(&state, &token, Some(&headers))?;
    if !share.allow_write {
        return Err(AppError::forbidden("Share is read-only".to_string()));
    }

    let mut target_path: Option<String> = None;
    let mut target_uuid: Option<String> = None;
    let mut overwrite = false;

    while let Ok(Some(mut field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        if name == "parent_uuid" {
            target_uuid = Some(crate::api::upload::read_control_field(&mut field).await?);
            continue;
        }
        if name == "path" {
            target_path = Some(crate::api::upload::read_control_field(&mut field).await?);
            continue;
        }
        if name == "overwrite" {
            overwrite = crate::api::upload::read_control_field(&mut field)
                .await?
                .parse::<bool>()
                .unwrap_or(false);
            continue;
        }
        if name != "file" {
            continue;
        }

        let filename = field.file_name().unwrap_or("uploaded_file").to_string();
        ensure_safe_child_name(&filename)?;
        let (_share, parent, scope) = ensure_share_writable_dir(
            &state,
            &token,
            &headers,
            target_uuid.as_ref(),
            target_path.as_ref(),
        )?;
        // The share's creator's rights, and written by nobody: a reference in
        // it is resolved for no one (files/download.rs `get_file_relative_content`,
        // SR-12).
        let visitor = crate::fsops::OpCtx::new(
            crate::fsops::Actor::ShareVisitor { creator: scope.owner_uid(), token: share.token.clone() },
            crate::fsops::Source::Share,
        );
        let plan = state.files.plan_create(&visitor, parent.id, &filename, overwrite)?;

        // What this share may still take, and the disk's floor (SC-40): the
        // file is taken before the body is staged and the bytes as it is, a
        // block at a time, so parallel uploads share what is left instead of
        // each writing up to all of it (SD-50). Given back if it fails.
        let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();
        let mut hold = match crate::stores::share_uploads::ShareReservation::take(
            &state.share_uploads,
            &share.token,
            limits,
        ) {
            Ok(Some(hold)) => hold,
            Ok(None) => return Err(share_upload_quota_spent()),
            Err(e) => return Err(AppError::internal(e.to_string())),
        };
        let cap = crate::fsops::staging::Cap { max_bytes: None, allowance: Some(&mut hold) };
        let staged = crate::fsops::staging::Staged::receive(field, cap).await?;
        crate::api::upload::reject_trailing_control_field(&mut multipart).await?;
        // The body took as long as its sender liked: the share is asked again
        // (deleted, expired, its creator gone, its folder moved out of it,
        // the name now another folder) before anything is put in; the
        // folder's Write is asked again by the commit (SD-10, SE-35).
        match ensure_share_writable_dir(&state, &token, &headers, target_uuid.as_ref(), target_path.as_ref()) {
            Ok((_, again, _)) if again.id == parent.id => {}
            Ok(_) => return Err(AppError::conflict("The target folder changed during the upload".to_string())),
            Err(error) => return Err(error),
        }
        // The part of the last block the body did not fill goes back.
        hold.settle(staged.size()).map_err(|e| AppError::internal(e.to_string()))?;
        // Not in: the reservation is dropped with the error, and gives the
        // share back what it held.
        let written = state.files.commit_create(&visitor, &plan, crate::fsops::Origin::Spent(staged.path())).await?;
        staged.discard().await;
        hold.keep();
        return Ok(written_entry(&share.token, &filename, &written));
    }

    Err(AppError::bad_request("No file field found".to_string()))
}

// A share's chunked upload: the owner's sessions (`api::upload`), opened by
// the share's visitor. A file past what one request carries (the single
// upload takes up to BODY_LIMIT_FILE), sent in parts the visitor can follow
// and stop (shared-upload-chunks-2026-10-18.md). Each request asks the share
// again (there, not expired, its password cookie, allow_write) before it
// reads a body; the session holds one file of the share's allowance from its
// opening and each chunk's bytes as they come (SC-40, SD-50).

/// The share of `token` as it takes an upload, and its session's owner.
pub(super) fn share_upload_owner(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
) -> Result<(Share, crate::api::upload::SessionOwner), AppError> {
    let share = load_public_share_record(state, token, Some(headers))?;
    if !share.allow_write {
        return Err(AppError::forbidden("Share is read-only".to_string()));
    }
    let owner = crate::api::upload::SessionOwner::Share { token: share.token.clone() };
    Ok((share, owner))
}

pub async fn upload_public_share_init(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<PublicUploadInitRequest>,
) -> Result<Json<crate::api::upload::UploadInitResponse>, AppError> {
    // The folder is looked at now so a refused one fails before any chunk;
    // the finish resolves it again.
    let (share, _, _) = ensure_share_writable_dir(&state, &token, &headers, payload.parent_uuid.as_ref(), None)?;
    let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();
    if !state.share_uploads.reserve(&share.token, 0, limits).map_err(|e| AppError::internal(e.to_string()))? {
        return Err(share_upload_quota_spent());
    }
    match crate::api::upload::open_session(crate::api::upload::SessionOwner::Share { token: share.token.clone() }).await {
        Ok(upload_id) => Ok(Json(crate::api::upload::UploadInitResponse { upload_id })),
        Err(error) => {
            let _ = state.share_uploads.release(&share.token, 0);
            Err(error)
        }
    }
}

pub async fn upload_public_share_chunk(
    State(state): State<Arc<ApiState>>,
    Path((token, upload_id)): Path<(String, String)>,
    Query(query): Query<crate::api::upload::ChunkQuery>,
    headers: axum::http::HeaderMap,
    request: axum::extract::Request,
) -> Result<StatusCode, AppError> {
    let (share, owner) = share_upload_owner(&state, &token, &headers)?;
    let temp_dir = crate::api::upload::session_of(&upload_id, &owner, &state.share_uploads).await?;
    let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();
    let mut hold = crate::stores::share_uploads::ShareReservation::bytes_only(&state.share_uploads, &share.token, limits);
    let replaced = crate::api::upload::receive_chunk(&temp_dir, query.index, &headers, request, Some(&mut hold)).await?;
    // The chunk is in and the session holds its bytes; a chunk sent again
    // gives back the one it replaced.
    hold.keep();
    if replaced > 0 {
        state.share_uploads.release_bytes(&share.token, replaced).map_err(|e| AppError::internal(e.to_string()))?;
    }
    Ok(StatusCode::OK)
}

pub async fn upload_public_share_finish(
    State(state): State<Arc<ApiState>>,
    Path((token, upload_id)): Path<(String, String)>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<PublicUploadFinishRequest>,
) -> Result<axum::response::Response, AppError> {
    let (share, owner) = share_upload_owner(&state, &token, &headers)?;
    let temp_dir = crate::api::upload::session_of(&upload_id, &owner, &state.share_uploads).await?;
    // Read before the chunks are joined: the directory goes with the body.
    let held = crate::api::upload::session_bytes(&temp_dir).await;
    let written = async {
        if payload.total_chunks > crate::api::upload::MAX_UPLOAD_CHUNKS {
            return Err(AppError::bad_request(format!(
                "total_chunks exceeds the limit of {}",
                crate::api::upload::MAX_UPLOAD_CHUNKS
            )));
        }
        ensure_safe_child_name(&payload.filename)?;
        // The share and the folder as they are now: the chunks took as long
        // as the visitor liked (SD-10, SE-35). The commit asks the folder's
        // Write again.
        let (_, parent, scope) = ensure_share_writable_dir(&state, &token, &headers, payload.parent_uuid.as_ref(), None)?;
        let visitor = crate::fsops::OpCtx::new(
            crate::fsops::Actor::ShareVisitor { creator: scope.owner_uid(), token: share.token.clone() },
            crate::fsops::Source::Share,
        );
        let plan = state.files.plan_create(&visitor, parent.id, &payload.filename, payload.overwrite.unwrap_or(false))?;
        let staged = crate::fsops::staging::Staged::join_chunks(temp_dir.clone(), payload.total_chunks).await?;
        let joined = staged.size();
        let written = state.files.commit_create(&visitor, &plan, crate::fsops::Origin::Spent(staged.path())).await?;
        staged.discard().await;
        Ok((written, joined))
    }
    .await;
    match written {
        Ok((written, joined)) => {
            crate::api::upload::keep_share_session(&state.share_uploads, &share.token, held, joined);
            Ok(written_entry(&share.token, &payload.filename, &written))
        }
        Err(error) => {
            crate::api::upload::fail_share_session(&temp_dir, &state.share_uploads, &share.token, held).await;
            Err(error)
        }
    }
}

/// The visitor gave the upload up: the session and what it held of the
/// share go now, not when it would expire.
pub async fn upload_public_share_abort(
    State(state): State<Arc<ApiState>>,
    Path((token, upload_id)): Path<(String, String)>,
    headers: axum::http::HeaderMap,
) -> Result<StatusCode, AppError> {
    let (_, owner) = share_upload_owner(&state, &token, &headers)?;
    let temp_dir = crate::api::upload::session_of(&upload_id, &owner, &state.share_uploads).await?;
    crate::api::upload::discard_session(&temp_dir, &owner, &state.share_uploads).await;
    Ok(StatusCode::NO_CONTENT)
}
