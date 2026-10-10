//! Album CRUD and membership.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use super::*;

/// Held while sharing an album and while adding photos to one, from the check
/// to the write. Each asked "is it shared?" or "may every photo be shared?"
/// and then wrote separately, so the two sent together let a photo its owner
/// may only read into a public link (security-review-2026-10-07.md SC-38).
/// One process writes both, and these are the only two paths, so one lock per
/// album is all the two need. It is held only across the cheap part: what
/// takes time (the check of a whole album, Argon2) is done before taking it,
/// and inside only what changed since is checked again (SD-77; it was one
/// lock for the whole process, held across all of it).
pub(crate) async fn lock_album_sharing(album_id: i64) -> tokio::sync::OwnedMutexGuard<()> {
    static LOCKS: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<i64, std::sync::Arc<tokio::sync::Mutex<()>>>>,
    > = std::sync::OnceLock::new();
    let lock = {
        let mut locks = LOCKS
            .get_or_init(Default::default)
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        // An album nobody holds or waits for needs no entry.
        locks.retain(|_, lock| std::sync::Arc::strong_count(lock) > 1);
        locks.entry(album_id).or_default().clone()
    };
    lock.lock_owned().await
}

pub async fn list_albums(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Query(query): Query<PhotoAlbumListQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let page_size = query.limit.unwrap_or(100).clamp(1, 200);
    let offset = query.offset.unwrap_or(0).max(0);
    let mut albums = match state.photo_store.list_albums(uid, page_size + 1, offset) {
        Ok(albums) => albums,
        Err(error) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
        }
    };
    let has_more = albums.len() as i64 > page_size;
    albums.truncate(page_size as usize);
    let next_offset = offset + albums.len() as i64;
    let albums = albums
        .into_iter()
        .map(|album| album_response(&state, album, uid))
        .collect();
    (
        StatusCode::OK,
        Json(PhotoAlbumListResponse {
            albums,
            next_offset,
            has_more,
        }),
    )
        .into_response()
}

pub async fn create_album(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<CreatePhotoAlbumRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let title = match normalize_album_title(&payload.title) {
        Ok(title) => title,
        Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
    };
    let description = match normalize_album_description(payload.description) {
        Ok(description) => description,
        Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
    };
    let uid = extract_uid(&headers);
    match state.photo_store.create_album(uid, title, description) {
        Ok(album) => (
            StatusCode::CREATED,
            Json(album_response(&state, album, uid)),
        )
            .into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, error.to_string()).into_response(),
    }
}

pub async fn get_album(
    headers: axum::http::HeaderMap,
    Path(album_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Query(query): Query<PhotoAlbumListQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let album = match state.photo_store.get_album(album_id, uid) {
        Ok(Some(album)) => album,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo album not found").into_response(),
        Err(error) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
        }
    };

    let page_size = query.limit.unwrap_or(200).clamp(1, 500);
    let mut next_offset = query.offset.unwrap_or(0).max(0);
    let mut visible = Vec::new();
    let mut has_more = false;
    const MAX_SCAN_ROWS: i64 = 10_000;
    let mut scanned = 0i64;
    'scan: loop {
        let batch = match state
            .photo_store
            .list_album_assets(album_id, uid, page_size, next_offset)
        {
            Ok(batch) => batch,
            Err(error) => {
                return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
            }
        };
        let batch_len = batch.len() as i64;
        for (index, asset) in batch.into_iter().enumerate() {
            if !asset_visible_in_photo_index(&state, &asset, uid) {
                continue;
            }
            visible.push(asset_response(asset));
            if visible.len() as i64 >= page_size {
                let consumed = index as i64 + 1;
                next_offset += consumed;
                has_more = consumed < batch_len || batch_len >= page_size;
                break 'scan;
            }
        }
        next_offset += batch_len;
        scanned += batch_len;
        if batch_len < page_size {
            break;
        }
        if scanned >= MAX_SCAN_ROWS {
            has_more = true;
            break;
        }
    }

    (
        StatusCode::OK,
        Json(PhotoAlbumDetailResponse {
            album: album_response(&state, album, uid),
            assets: visible,
            next_offset,
            has_more,
        }),
    )
        .into_response()
}

pub async fn patch_album(
    headers: axum::http::HeaderMap,
    Path(album_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<PatchPhotoAlbumRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let current = match state.photo_store.get_album(album_id, uid) {
        Ok(Some(album)) => album,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo album not found").into_response(),
        Err(error) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
        }
    };
    let title = match payload.title {
        Some(title) => match normalize_album_title(&title) {
            Ok(title) => title,
            Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
        },
        None => current.title,
    };
    let description = match payload.description {
        Some(description) => match normalize_album_description(Some(description)) {
            Ok(description) => description,
            Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
        },
        None => current.description,
    };
    match state
        .photo_store
        .update_album(album_id, uid, title, description)
    {
        Ok(Some(album)) => {
            (StatusCode::OK, Json(album_response(&state, album, uid))).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Photo album not found").into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, error.to_string()).into_response(),
    }
}

pub async fn delete_album(
    headers: axum::http::HeaderMap,
    Path(album_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    match state.photo_store.delete_album(album_id, uid) {
        Ok(true) => {
            crate::api::shares::delete_photo_album_shares(&state, album_id);
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(false) => (StatusCode::NOT_FOUND, "Photo album not found").into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

pub async fn add_album_items(
    headers: axum::http::HeaderMap,
    Path(album_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<PhotoAlbumItemsRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !album_exists_for_user(&state, album_id, uid) {
        return (StatusCode::NOT_FOUND, "Photo album not found").into_response();
    }
    let asset_ids = match normalize_album_asset_ids(payload.asset_ids) {
        Ok(asset_ids) => asset_ids,
        Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
    };
    for asset_id in &asset_ids {
        let asset = match state.photo_store.get_asset(*asset_id) {
            Ok(Some(asset)) => asset,
            _ => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        };
        if !asset_visible_in_photo_index(&state, &asset, uid) {
            return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
        }
    }
    // A shared album is a public link to every photo in it: what goes in
    // must be its owner's to share, as the share itself asked (SR-57).
    let _sharing = lock_album_sharing(album_id).await;
    let shared = match state.metadata.list_shares_for_photo_album(album_id) {
        Ok(shares) => !shares.is_empty(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if shared {
        for asset_id in &asset_ids {
            let writable = matches!(
                state.photo_store.get_asset(*asset_id),
                Ok(Some(asset)) if asset_writable_by(&state, &asset, uid)
            );
            if !writable {
                return album_photo_not_writable();
            }
        }
    }
    let changed_count = match state.photo_store.add_album_items(album_id, uid, &asset_ids) {
        Ok(changed_count) => changed_count,
        Err(error) => return (StatusCode::BAD_REQUEST, error.to_string()).into_response(),
    };
    album_mutation_response(&state, album_id, uid, changed_count)
}

pub async fn remove_album_items(
    headers: axum::http::HeaderMap,
    Path(album_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<PhotoAlbumItemsRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !album_exists_for_user(&state, album_id, uid) {
        return (StatusCode::NOT_FOUND, "Photo album not found").into_response();
    }
    let asset_ids = match normalize_album_asset_ids(payload.asset_ids) {
        Ok(asset_ids) => asset_ids,
        Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
    };
    let changed_count = match state
        .photo_store
        .remove_album_items(album_id, uid, &asset_ids)
    {
        Ok(changed_count) => changed_count,
        Err(error) => return (StatusCode::BAD_REQUEST, error.to_string()).into_response(),
    };
    album_mutation_response(&state, album_id, uid, changed_count)
}

pub async fn set_album_cover(
    headers: axum::http::HeaderMap,
    Path(album_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
    Json(payload): Json<SetPhotoAlbumCoverRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if let Some(asset_id) = payload.asset_id {
        let asset = match state.photo_store.get_asset(asset_id) {
            Ok(Some(asset)) => asset,
            _ => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        };
        if !asset_visible_in_photo_index(&state, &asset, uid) {
            return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
        }
    }
    match state
        .photo_store
        .set_album_cover(album_id, uid, payload.asset_id)
    {
        Ok(Some(album)) => {
            (StatusCode::OK, Json(album_response(&state, album, uid))).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Photo album not found").into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, error.to_string()).into_response(),
    }
}

pub(crate) fn album_mutation_response(
    state: &crate::api::ApiState,
    album_id: i64,
    uid: u32,
    changed_count: usize,
) -> axum::response::Response {
    match state.photo_store.get_album(album_id, uid) {
        Ok(Some(album)) => (
            StatusCode::OK,
            Json(PhotoAlbumItemsMutationResponse {
                album: album_response(state, album, uid),
                changed_count,
            }),
        )
            .into_response(),
        Ok(None) => (StatusCode::NOT_FOUND, "Photo album not found").into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

pub(crate) fn album_response(state: &crate::api::ApiState, album: PhotoAlbum, uid: u32) -> PhotoAlbumResponse {
    let cover_asset = album
        .cover_asset_id
        .and_then(|asset_id| state.photo_store.get_asset(asset_id).ok().flatten())
        .filter(|asset| asset_visible_in_photo_index(state, asset, uid))
        .map(asset_response);
    PhotoAlbumResponse { album, cover_asset }
}

pub(crate) fn album_exists_for_user(state: &crate::api::ApiState, album_id: i64, uid: u32) -> bool {
    state
        .photo_store
        .get_album(album_id, uid)
        .ok()
        .flatten()
        .is_some()
}

pub(crate) fn normalize_album_title(value: &str) -> Result<String, &'static str> {
    let title = value.trim().to_string();
    let length = title.chars().count();
    if length == 0 {
        return Err("Album title is required");
    }
    if length > 100 {
        return Err("Album title must be 100 characters or fewer");
    }
    Ok(title)
}

pub(crate) fn normalize_album_description(value: Option<String>) -> Result<Option<String>, &'static str> {
    let description = value
        .map(|description| description.trim().to_string())
        .filter(|description| !description.is_empty());
    if description
        .as_ref()
        .is_some_and(|description| description.chars().count() > 1000)
    {
        return Err("Album description must be 1000 characters or fewer");
    }
    Ok(description)
}

pub(crate) fn normalize_album_asset_ids(values: Vec<i64>) -> Result<Vec<i64>, &'static str> {
    let mut seen = HashSet::new();
    let values = values
        .into_iter()
        .filter(|asset_id| *asset_id > 0 && seen.insert(*asset_id))
        .collect::<Vec<_>>();
    if values.is_empty() {
        return Err("At least one photo asset is required");
    }
    if values.len() > 500 {
        return Err("At most 500 photo assets can be changed at once");
    }
    Ok(values)
}
