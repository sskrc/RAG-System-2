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
    if !sharing_enabled(&state) {
        return Err(AppError::forbidden("Sharing is disabled by administrator".to_string()));
    }


    let inode = state.metadata.get_inode(ino).map_err(|e| {
        AppError::internal(format!("Database error: {}", e))
    })?;

    let inode = match inode {
        Some(i) => i,
        None => return Err(AppError::not_found("File not found".to_string())),
    };

    // Write permission, and 404 rather than 403 for what the caller cannot see:
    // inode numbers are sequential, so the 403 / 404 told which exist
    // (security-review-fixes-2026-10-12.md SE-77, the rule of SR-54).
    if let Some(status) = crate::api::util::write_denial(&state, &inode, uid) {
        let message = if status == StatusCode::NOT_FOUND {
            "File not found"
        } else {
            "Permission denied"
        };
        return Err(AppError::new(status, message));
    }

    let is_dir = inode.kind == crate::common::inode::FileKind::Directory;
    let allow_write = payload.allow_write.unwrap_or(false);
    let allow_photo_mode = payload.allow_photo_mode.unwrap_or(false);
    if (allow_write || allow_photo_mode) && !is_dir {
        return Err(AppError::bad_request("Writable shares and photo mode are only available for directories".to_string()));
    }
    let token = Uuid::new_v4().to_string().replace("-", "");

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();

    let expires_at = payload.expires_in_seconds.map(|secs| now + secs);
    // An empty password is no password, as for album shares: stored, it
    // asked visitors for a password nobody can type (PA-145).
    let requested_password = payload.password.filter(|password| !password.is_empty());

    // Reuse the caller's own share with the same settings. Only their own: a
    // share acts with its creator's rights, and handing back another user's
    // token gave a writer the owner's reach (security-review-2026-10-07.md
    // SC-3; list_shares hides the token for the same reason).
    let mine: Vec<Share> = state.system.list_shares_for_inode(ino)
        .unwrap_or_default()
        .into_iter()
        .filter(|share| share.created_by == uid)
        .collect();
    let same_settings = |share: &Share| {
        share.expires_at == expires_at
            && share.allow_write == allow_write
            && share.allow_photo_mode == allow_photo_mode
    };
    if let Some(share) =
        find_reusable_share(&mine, same_settings, requested_password.as_deref()).await
    {
        return Ok(Json(serde_json::json!({
            "token": share.token,
            "expires_at": share.expires_at,
            "allow_write": share.allow_write,
            "allow_photo_mode": share.allow_photo_mode,
        })));
    }
    ensure_share_quota(&state, uid, mine.len())?;
    let password_hash = hash_requested_password(requested_password).await?;

    let share = Share {
        token: token.clone(),
        target: ShareTarget::Tree(ino),
        password_hash,
        expires_at,
        created_at: now,
        created_by: uid,
        allow_write,
        allow_photo_mode,
    };

    state.system.create_share(share).map_err(|e| {
        AppError::internal(format!("Database error: {}", e))
    })?;

    Ok(Json(serde_json::json!({
        "token": token,
        "expires_at": expires_at,
        "allow_write": allow_write,
        "allow_photo_mode": allow_photo_mode,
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
pub(super) fn resolve_share_token_or_handle(
    state: &Arc<ApiState>,
    id: &str,
) -> Result<Option<crate::common::metadata::Share>, AppError> {
    let db_error = |e: Box<dyn std::error::Error + Send + Sync>| {
        AppError::internal(format!("Database error: {}", e))
    };
    if let Some(share) = state.system.get_share(id).map_err(db_error)? {
        return Ok(Some(share));
    }
    Ok(state.system.list_all_shares()
        .map_err(db_error)?
        .into_iter()
        .find(|share| crate::common::util::share_handle(&share.token) == id))
}

pub async fn delete_share(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
) -> Result<impl IntoResponse, AppError> {
    if !sharing_enabled(&state) {
        return Err(AppError::forbidden("Sharing is disabled by administrator".to_string()));
    }


    let is_admin = state.is_admin_uid(uid);

    let share = resolve_share_token_or_handle(&state, &token)?;

    if let Some(share) = share {
        let token = share.token.clone();
        // Must be admin or the creator of the share to delete it, or have write access to the inode
        let can_delete = match share.target {
            ShareTarget::Album(_) | ShareTarget::Chat(_) => is_admin || share.created_by == uid,
            ShareTarget::Tree(ino) => {
                let inode = state.metadata.get_inode(ino).unwrap_or(None);
                is_admin || share.created_by == uid || inode.is_some_and(|i| state.files.policy().may_write(&i, uid))
            }
        };

        if !can_delete {
            return Err(AppError::forbidden("Permission denied".to_string()));
        }

        state.system.delete_share(&token).map_err(|e| {
            AppError::internal(format!("Database error: {}", e))
        })?;
        state.share_streams.announce_changed();
    }

    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------
// Public API (No Auth required, access based on Token and Password)
// ------------------------------------------------------------------

/// Shares one user may keep on one file, folder or album, and in all
/// (security-review-2026-10-10.md SD-30: a share could be made again and
/// again with a new expiry, and each one is one more Argon2 check on every
/// later request to make the same share).
pub(super) const MAX_OWN_SHARES_PER_TARGET: usize = 100;
pub(super) const MAX_SHARES_PER_USER: usize = 5000;

pub(crate) fn ensure_share_quota(
    state: &Arc<ApiState>,
    uid: u32,
    own_on_target: usize,
) -> Result<(), AppError> {
    let too_many = |what: &str| {
        AppError::new(StatusCode::TOO_MANY_REQUESTS, format!("Too many shares {what}; delete some first"))
    };
    if own_on_target >= MAX_OWN_SHARES_PER_TARGET {
        return Err(too_many("on this item"));
    }
    match state.system.count_shares_created_by(uid) {
        Ok(count) if count >= MAX_SHARES_PER_USER => Err(too_many("by this user")),
        Ok(_) => Ok(()),
        Err(error) => Err(AppError::internal(format!("Database error: {error}"))),
    }
}

/// The hash of the password a new share asks for (none for none), made on a
/// blocking thread.
pub(crate) async fn hash_requested_password(
    requested: Option<String>,
) -> Result<Option<String>, AppError> {
    let Some(password) = requested else {
        return Ok(None);
    };
    crate::common::util::hash_password_blocking(password)
        .await
        .map(Some)
        .ok_or(AppError::internal("Could not hash the password".to_string()))
}

/// Which of the caller's own shares of a target a request for the same
/// settings can take back. The cheap parts (`same_settings`, whether there
/// is a password at all) decide first; the password is checked, with one
/// Argon2 run each on a blocking thread, only against what is left
/// (SD-30, SD-77).
pub(crate) async fn find_reusable_share(
    mine: &[Share],
    same_settings: impl Fn(&Share) -> bool,
    requested_password: Option<&str>,
) -> Option<Share> {
    let candidates: Vec<&Share> = mine
        .iter()
        .filter(|share| same_settings(share))
        .filter(|share| share.password_hash.is_some() == requested_password.is_some())
        .collect();
    let Some(password) = requested_password else {
        return candidates.first().map(|share| (*share).clone());
    };
    let hashes: Vec<String> = candidates
        .iter()
        .filter_map(|share| share.password_hash.clone())
        .collect();
    let index =
        crate::common::util::find_matching_password_blocking(password.to_string(), hashes).await?;
    candidates.get(index).map(|share| (*share).clone())
}
