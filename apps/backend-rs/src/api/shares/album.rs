//! A photo album's share links: making one and its list. Taking them away
//! with the album is `services::sharing::delete_album`.

use super::*;

pub async fn create_photo_album_share(
    State(state): State<Arc<ApiState>>,
    Path(album_id): Path<i64>,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Json(payload): Json<CreateShareRequest>,
) -> Result<impl IntoResponse, AppError> {
    // Write on each photo and the album's lock are the service's (SR-57,
    // SC-38), which the chat's tools take too (github-issues-19-30-2026-12-04.md #26).
    let made = crate::services::sharing::create_album_share(&state, uid, album_id, payload.ask()).await?;
    Ok(Json(serde_json::json!({
        "token": made.share.token,
        "expires_at": made.share.expires_at,
        "allow_write": false,
        "allow_photo_mode": true,
        "is_photo_album": true,
    }))
    .into_response())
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
