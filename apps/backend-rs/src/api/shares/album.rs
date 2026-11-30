//! A photo album's share links: making one, its list, and taking them away
//! with the album.

use super::*;

pub async fn create_photo_album_share(
    State(state): State<Arc<ApiState>>,
    Path(album_id): Path<i64>,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Json(payload): Json<CreateShareRequest>,
) -> Result<impl IntoResponse, AppError> {
    if !sharing_enabled(&state) {
        return Err(AppError::forbidden("Sharing is disabled by administrator".to_string()));
    }

    state
        .photo_store
        .get_album(album_id, uid)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("Photo album not found".to_string()))?;

    // Write on each photo, as a file or folder share needs Write on what it
    // shares: seeing a photo was enough to put it on a public link
    // (security-review-2026-10-06.md SR-57). Photos added later are held to
    // the same rule while the album is shared (`add_album_items`), and the
    // album's lock keeps a photo from going in between the last check and
    // the share (SC-38). What takes time is done before taking the lock: the
    // check of the whole album and the Argon2 work. Inside it, only the
    // photos that came since are checked, and the share is written
    // (SD-77).
    let checked = match album_assets_not_writable(&state, album_id, uid, HashSet::new()).await {
        Ok(Ok(checked)) => checked,
        Ok(Err(())) => return Ok(crate::api::photos::album_photo_not_writable()),
        Err(error) => return Err(error),
    };

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let expires_at = payload.expires_in_seconds.map(|seconds| now + seconds);
    let requested_password = payload.password.filter(|password| !password.is_empty());

    let mine: Vec<Share> = state.system.list_shares_for_photo_album(album_id)
        .map_err(|e| AppError::internal(e.to_string()))?
        .into_iter()
        .filter(|share| share.created_by == uid)
        .collect();
    if let Some(share) = find_reusable_share(
        &mine,
        |share| share.expires_at == expires_at,
        requested_password.as_deref(),
    )
    .await
    {
        return Ok(Json(serde_json::json!({
            "token": share.token,
            "expires_at": share.expires_at,
            "allow_write": false,
            "allow_photo_mode": true,
            "is_photo_album": true,
        }))
        .into_response());
    }
    ensure_share_quota(&state, uid, mine.len())?;
    let password_hash = hash_requested_password(requested_password).await?;

    let _sharing = state.album_sharing.lock(album_id).await;
    match album_assets_not_writable(&state, album_id, uid, checked).await {
        Ok(Ok(_)) => {}
        Ok(Err(())) => return Ok(crate::api::photos::album_photo_not_writable()),
        Err(error) => return Err(error),
    }
    let token = Uuid::new_v4().to_string().replace('-', "");
    state.system.create_share(Share {
            token: token.clone(),
            target: ShareTarget::Album(album_id),
            password_hash,
            expires_at,
            created_at: now,
            created_by: uid,
            allow_write: false,
            allow_photo_mode: true,
        })
        .map_err(|e| AppError::internal(e.to_string()))?;

    Ok(Json(serde_json::json!({
        "token": token,
        "expires_at": expires_at,
        "allow_write": false,
        "allow_photo_mode": true,
        "is_photo_album": true,
    }))
    .into_response())
}

/// Whether the caller may write every photo in the album that is not in
/// `already_checked`, on a blocking thread. `Ok(Ok(all))` is the set of the
/// album's photos (what was checked before and now), `Ok(Err(()))` a photo
/// the caller may not write.
pub(super) async fn album_assets_not_writable(
    state: &Arc<ApiState>,
    album_id: i64,
    uid: u32,
    already_checked: HashSet<i64>,
) -> Result<Result<HashSet<i64>, ()>, AppError> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let asset_ids = state
            .photo_store
            .list_album_asset_ids(album_id, uid)
            .map_err(|e| AppError::internal(e.to_string()))?;
        let mut checked = HashSet::with_capacity(asset_ids.len());
        for asset_id in asset_ids {
            if !already_checked.contains(&asset_id) {
                let writable = matches!(
                    state.photo_store.get_asset(asset_id),
                    Ok(Some(asset)) if crate::services::photo_visibility::asset_writable_by(&state, &asset, uid)
                );
                if !writable {
                    return Ok(Err(()));
                }
            }
            checked.insert(asset_id);
        }
        Ok(Ok(checked))
    })
    .await
    .map_err(|e| AppError::internal(e.to_string()))?
}

pub async fn list_photo_album_shares(
    State(state): State<Arc<ApiState>>,
    Path(album_id): Path<i64>,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
) -> Result<impl IntoResponse, AppError> {
    if !sharing_enabled(&state) {
        return Ok(Json(Vec::<ShareListing>::new()));
    }

    let album = state
        .photo_store
        .get_album(album_id, uid)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("Photo album not found".to_string()))?;

    let shares = state.system.list_shares_for_photo_album(album_id)
        .map_err(|e| AppError::internal(e.to_string()))?;
    let safe_shares = shares
        .into_iter()
        .filter(|share| share.created_by == uid)
        .map(|share| ShareListing::of(&share, true, ShareListingTarget::Album { photo_album_id: album_id, title: album.title.clone() }))
        .collect::<Vec<_>>();
    Ok(Json(safe_shares))
}

pub(crate) fn delete_photo_album_shares(state: &ApiState, album_id: i64) {
    let Ok(shares) = state.system.list_shares_for_photo_album(album_id) else {
        return;
    };
    for share in shares {
        let _ = state.system.delete_share(&share.token);
    }
    state.share_streams.announce_changed();
}
