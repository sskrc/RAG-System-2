//! Asset listing, detail and search — the surface the gallery reads.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use crate::api::error::AppError;
use super::*;

/// One photo and its faces, for its owner side or a share's visitor
/// (`PhotoAccess`).
pub async fn get_asset(
    access: PhotoAccess,
    Path(params): Path<HashMap<String, String>>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> Result<Json<PhotoAssetDetailResponse>, AppError> {
    let asset_id: i64 = access::path_param(&params, "id")?;
    let asset = state
        .photo_store
        .get_asset(asset_id)
        .map_err(|e| AppError::internal(e.to_string()))?
        .filter(|asset| access.sees(&state, asset))
        .ok_or(AppError::not_found("Photo asset not found"))?;
    asset_detail(&state, &access, asset)
}

/// The photo of a file, for its owner side or a share's visitor.
pub async fn get_asset_by_file_uuid(
    access: PhotoAccess,
    Path(params): Path<HashMap<String, String>>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> Result<Json<PhotoAssetDetailResponse>, AppError> {
    let file_uuid: String = access::path_param(&params, "uuid")?;
    let asset = state
        .photo_store
        .get_asset_by_file_uuid(&file_uuid)
        .map_err(|e| AppError::internal(e.to_string()))?
        .filter(|asset| access.sees(&state, asset))
        .ok_or(AppError::not_found("Photo asset not found"))?;
    asset_detail(&state, &access, asset)
}

fn asset_detail(
    state: &crate::api::ApiState,
    access: &PhotoAccess,
    asset: PhotoAsset,
) -> Result<Json<PhotoAssetDetailResponse>, AppError> {
    let faces = state
        .photo_store
        .list_asset_faces(asset.id)
        .map_err(|e| AppError::internal(e.to_string()))?;
    Ok(Json(PhotoAssetDetailResponse { asset: access.asset_response(asset), faces }))
}

/// How many photos the gallery shows, and whether similar ones are grouped.
/// It returns one integer, so it counts in SQL. Loading the whole catalog to
/// `.filter(asset_visible).count()` it in Rust cost 36 columns per asset plus
/// one `get_inode()` (3 queries) each, on every mount of the photo explorer.
pub async fn get_summary(
    access: PhotoAccess,
    State(state): State<Arc<crate::api::ApiState>>,
) -> Result<Json<PhotoSummaryResponse>, AppError> {
    access.require_gallery()?;
    let uid = access.uid();
    let asset_count = state
        .photo_store
        .count_assets_for_index_catalog(Some(uid), asset_visibility_filter(&state, uid), &access.catalog_scope())
        .map_err(|e| AppError::internal(e.to_string()))?;
    // Counts the whole library, so an admin of the owner side only.
    let clip_pending = access
        .owner_admin(&state)
        .then(|| state.photo_store.count_unpublished_clip().ok())
        .flatten();
    Ok(Json(PhotoSummaryResponse {
        asset_count,
        similarity_enabled: crate::workers::photo_similarity_worker::similarity_enabled(&state.settings),
        clip_pending,
    }))
}

pub(crate) fn normalize_virtual_path(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return "/".to_string();
    }
    if trimmed.starts_with('/') {
        trimmed.to_string()
    } else {
        format!("/{}", trimmed)
    }
}

pub(crate) fn directory_path(path: &str) -> String {
    let normalized = normalize_virtual_path(path);
    match normalized.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(index) => normalized[..index].to_string(),
    }
}

pub(crate) fn parent_dir_path(path: &str) -> Option<String> {
    if path == "/" {
        return None;
    }
    match path.rfind('/') {
        Some(0) | None => Some("/".to_string()),
        Some(index) => Some(path[..index].to_string()),
    }
}

