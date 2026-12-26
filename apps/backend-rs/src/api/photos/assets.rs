//! Asset listing, detail and search — the surface the gallery reads.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).

use crate::api::error::AppError;
use super::*;
use crate::stores::photo_store::PhotoStore;

/// One photo and its faces, for its owner side or a share's visitor
/// (`PhotoAccess`).
pub async fn get_asset(
    access: PhotoAccess,
    Path(params): Path<HashMap<String, String>>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> Result<Json<PhotoAssetDetailResponse>, AppError> {
    let asset_id: i64 = access::path_param(&params, "id")?;
    asset_detail(state, access, move |store| store.get_asset(asset_id)).await
}

/// The photo of a file, for its owner side or a share's visitor.
pub async fn get_asset_by_file_uuid(
    access: PhotoAccess,
    Path(params): Path<HashMap<String, String>>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> Result<Json<PhotoAssetDetailResponse>, AppError> {
    let file_uuid: String = access::path_param(&params, "uuid")?;
    asset_detail(state, access, move |store| store.get_asset_by_file_uuid(&file_uuid)).await
}

/// The photo `find` reads, if `access` is shown it, with its faces.
async fn asset_detail(
    state: Arc<crate::api::ApiState>,
    access: PhotoAccess,
    find: impl FnOnce(&PhotoStore) -> Result<Option<PhotoAsset>, Box<dyn std::error::Error + Send + Sync>> + Send + 'static,
) -> Result<Json<PhotoAssetDetailResponse>, AppError> {
    reading(move || {
        let asset = find(&state.photo_store)
            .map_err(|e| AppError::internal(e.to_string()))?
            .filter(|asset| access.sees(&state, asset))
            .ok_or(AppError::not_found("Photo asset not found"))?;
        let faces = state
            .photo_store
            .list_asset_faces(asset.id)
            .map_err(|e| AppError::internal(e.to_string()))?;
        Ok(Json(PhotoAssetDetailResponse { asset: access.asset_response(asset), faces }))
    })
    .await
}

/// `work`, a read of the library, on a thread that may block.
async fn reading<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| AppError::internal(error.to_string()))?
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
    reading(move || {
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
    })
    .await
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

