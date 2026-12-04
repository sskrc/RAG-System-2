//! A signed-in caller's share links: making one of a file or folder, the
//! lists, deleting one, and the limits and the reuse every kind of share
//! takes.

use super::*;

pub async fn create_share(
    State(state): State<Arc<ApiState>>,
    Path(ino): Path<u64>,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Json(payload): Json<CreateShareRequest>,
) -> Result<impl IntoResponse, AppError> {
    // The checks are the service's, which the chat's tools take too
    // (github-issues-19-30-2026-12-04.md #26).
    let made = crate::services::sharing::create_tree_share(&state, uid, ino, payload.ask()).await?;
    let share = made.share;
    Ok(Json(serde_json::json!({
        "token": share.token,
        "expires_at": share.expires_at,
        "allow_write": share.allow_write,
        "allow_photo_mode": share.allow_photo_mode,
    })))
}

pub async fn list_shares(
    State(state): State<Arc<ApiState>>,
    Path(ino): Path<u64>,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
) -> Result<impl IntoResponse, AppError> {
    if !sharing_enabled(&state) {
        return Ok(Json(Vec::<ShareListing>::new()));
    }


    let is_admin = state.is_admin_uid(uid);

    let inode = state.metadata.get_inode(ino).map_err(|e| {
        AppError::internal(format!("Database error: {}", e))
    })?;

    if inode.is_none() {
        return Err(AppError::not_found("File not found".to_string()));
    }

    let inode = inode.unwrap();

    // What the caller cannot see is as good as absent (404, as above); what
    // it sees but cannot read is 403 (SE-77).
    if !crate::services::access::check_visible(&state, &inode, uid) {
        return Err(AppError::not_found("File not found".to_string()));
    }
    if !state.files.policy().grants(&inode, uid, crate::common::inode::Permission::Read) {
        return Err(AppError::forbidden("Permission denied".to_string()));
    }

    let shares = state.system.list_shares_for_inode(ino).map_err(|e| {
        AppError::internal(format!("Database error: {}", e))
    })?;

    // Being able to read the file is enough to see that shares exist and to
    // revoke them through `handle` (with write access), but the token itself
    // goes only to its creator: it acts with the creator's rights, which can
    // reach further than the reader's own.
    let safe_shares: Vec<ShareListing> = shares
        .into_iter()
        .map(|s| {
            let visible = is_admin || s.created_by == uid;
            ShareListing::of(&s, visible, ShareListingTarget::Tree { inode_id: ino, inode_name: inode.name.clone() })
        })
        .collect();

    Ok(Json(safe_shares))
}

pub async fn list_all_shares(
    State(state): State<Arc<ApiState>>,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
) -> Result<impl IntoResponse, AppError> {
    if !sharing_enabled(&state) {
        return Ok(Json(Vec::<ShareListing>::new()));
    }

    let is_admin = state.is_admin_uid(uid);

    let shares = state.system.list_all_shares().map_err(|e| {
        AppError::internal(format!("Database error: {}", e))
    })?;

    let mut safe_shares = Vec::new();
    for s in shares {
        let ino = match &s.target {
            ShareTarget::Tree(ino) => *ino,
            ShareTarget::Chat(session_id) => {
                if !is_admin && s.created_by != uid {
                    continue;
                }
                let Ok(Some(session)) = state.ai_chat_store.get_session(session_id, s.created_by) else {
                    continue;
                };
                safe_shares.push(ShareListing::of(&s, true, ShareListingTarget::Chat { session_id: session.id, title: session.title }));
                continue;
            }
            &ShareTarget::Album(album_id) => {
            let album = match state.photo_store.get_album(album_id, s.created_by) {
                Ok(Some(album)) => album,
                _ => continue,
            };
            if !is_admin && s.created_by != uid {
                continue;
            }
            safe_shares.push(ShareListing::of(&s, true, ShareListingTarget::Album { photo_album_id: album_id, title: album.title.clone() }));
            continue;
            }
        };
        let inode = state.metadata.get_inode(ino).map_err(|e| {
            AppError::internal(format!("Database error: {}", e))
        })?;

        let inode = match inode {
            Some(i) => i,
            None => continue,
        };

        // This is "my share links": other people's tokens are never listed
        // (they act with their creator's rights). Shares on a file you can
        // manage are shown, token-less, in that file's own share list.
        if !is_admin && s.created_by != uid {
            continue;
        }

        safe_shares.push(ShareListing::of(&s, true, ShareListingTarget::Tree { inode_id: ino, inode_name: inode.name.clone() }));
    }

    Ok(Json(safe_shares))
}

/// `DELETE /shares/:id` takes either the token (its creator) or the opaque
/// handle the share lists hand to everyone else who may revoke it.
pub async fn delete_share(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
) -> Result<impl IntoResponse, AppError> {
    crate::services::sharing::delete_share(&state, uid, &token)?;
    Ok(StatusCode::NO_CONTENT)
}
