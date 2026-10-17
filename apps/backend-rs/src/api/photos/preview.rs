//! Preview, high-quality and face-thumbnail generation, plus their on-disk cache.
//!
//! Split out of the former single `api/photos.rs` (5,364 lines).
//!
//! **Generation is part of the upload pipeline, never of a request.** The
//! handlers here only serve what the workers already produced, and answer 404
//! while a derivative is still missing. Transcoding inside a handler is what
//! let a single uploaded video accumulate one full ffmpeg run per browser
//! retry (media-job-queue-2026-09-16.md); the client learns the
//! derivative is ready from the `preview_ready` photo event instead.

use crate::api::error::AppError;
use super::*;

pub async fn regenerate_asset_preview(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let derivative_enabled = state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.photo_derivative_generation_enabled)
        .unwrap_or(true);
    if !derivative_enabled {
        return AppError::not_found("Photo derivative generation is disabled")
            .into_response();
    }

    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return AppError::not_found("Photo asset not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    if let Err(response) = require_asset_writable(&state, &asset, uid) {
        return response;
    }

    remove_cached_photo_previews(&state.storage, &asset.file_uuid).await;
    remove_cached_photo_heic_high_quality(&state.storage, &asset.file_uuid).await;
    if let Err(error) = state.photo_store.mark_asset_derivative_status(
        asset.id,
        crate::stores::photo_store::derivative_status::PENDING,
        None,
    ) {
        tracing::warn!(asset_id = asset.id, %error, "failed to mark the derivative pending");
    }

    // Hand the work to the preview worker and answer immediately: the
    // regenerate button must not hold a request open for the length of a
    // transcode. The client already renders `generating` and swaps in the new
    // derivative when the `preview_ready` event arrives.
    let updated = state.photo_store.get_asset(asset.id).ok().flatten();
    match updated {
        Some(asset) => {
            emit_photo_asset_changed(&state, &asset, DERIVATIVE_REGENERATE_REASON);
            (StatusCode::ACCEPTED, Json(access::owner_asset_response(asset))).into_response()
        }
        None => StatusCode::ACCEPTED.into_response(),
    }
}

/// A photo's preview, for its owner side or a share's visitor
/// (`PhotoAccess`).
pub async fn preview_asset(
    access: PhotoAccess,
    headers: axum::http::HeaderMap,
    Path(params): Path<HashMap<String, String>>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    let asset_id: i64 = match access::path_param(&params, "id") {
        Ok(id) => id,
        Err(error) => return error.into_response(),
    };
    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return AppError::not_found("Photo asset not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    if !access.sees(&state, &asset) {
        return AppError::not_found("Photo asset not found").into_response();
    }
    serve_asset_preview(&state, &headers, &asset).await
}

/// The photo preview of a file, for its owner or a share's visitor
/// (`FileAccess`, a file route): the preview of the file's own photo, when
/// the reader's index shows it. A share's folder listing and its page's
/// image name it; 404 for a file with no photo, or none made yet.
pub async fn file_preview(
    access: crate::api::file_access::FileAccess,
    headers: axum::http::HeaderMap,
    State(state): State<Arc<crate::api::ApiState>>,
) -> axum::response::Response {
    let inode = access.inode();
    let assets = match state.photo_store.list_assets_by_file_uuid(&inode.file_uuid) {
        Ok(assets) => assets,
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    let asset = assets.into_iter().find(|asset| {
        asset.ino == inode.id && state.photo_store.asset_index_visible_for_user(access.uid(), asset).unwrap_or(true)
    });
    match asset {
        Some(asset) => serve_asset_preview(&state, &headers, &asset).await,
        None => AppError::not_found("Photo preview not available").into_response(),
    }
}

/// The preview of `asset`, which the caller has decided the request may
/// see: 404 while derivatives are off or not made yet.
pub(crate) async fn serve_asset_preview(
    state: &crate::api::ApiState,
    headers: &axum::http::HeaderMap,
    asset: &PhotoAsset,
) -> axum::response::Response {
    let derivative_enabled = state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.photo_derivative_generation_enabled)
        .unwrap_or(true);
    if !derivative_enabled {
        return AppError::not_found("Photo derivative generation is disabled").into_response();
    }
    let Some(content_type) = photo_preview_content_type(&asset.media_type) else {
        return AppError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "Unsupported media type").into_response();
    };
    let Some(path) = cached_photo_preview_path(&state.storage, asset) else {
        return derivative_not_ready();
    };
    match serve_preview_file(headers, path.as_path(), content_type, "private, no-cache").await {
        Ok(response) => response.into_response(),
        Err(error) => error.into_response(),
    }
}

/// The answer while a derivative has not been produced yet. `no-store` keeps
/// the miss out of the browser cache, so the next load after the
/// `preview_ready` event really does re-fetch.
fn derivative_not_ready() -> axum::response::Response {
    axum::response::Response::builder()
        .status(StatusCode::NOT_FOUND)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::empty())
        .unwrap()
        .into_response()
}

/// A HEIC photo as a full-resolution PNG, for its owner side or a share's
/// visitor.
pub async fn high_quality_asset(
    access: PhotoAccess,
    headers: axum::http::HeaderMap,
    Path(params): Path<HashMap<String, String>>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    let asset_id: i64 = match access::path_param(&params, "id") {
        Ok(id) => id,
        Err(error) => return error.into_response(),
    };
    if !photo_heic_high_quality_enabled(&state.config_store) {
        return AppError::not_found("HEIC high-quality PNG generation is disabled")
            .into_response();
    }

    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return AppError::not_found("Photo asset not found").into_response(),
        Err(error) => {
            return AppError::internal(error.to_string()).into_response()
        }
    };
    if !access.sees(&state, &asset) {
        return AppError::not_found("Photo asset not found").into_response();
    }
    if !is_heic_asset(&asset) {
        return AppError::new(StatusCode::UNSUPPORTED_MEDIA_TYPE, "High-quality PNG is only available for HEIC images")
            .into_response();
    }

    let Some(path) = current_photo_heic_high_quality_paths(&state.storage, &asset.file_uuid)
        .into_iter()
        .find(|path| path.exists())
    else {
        return derivative_not_ready();
    };
    match serve_preview_file(&headers, &path, "image/png", "private, no-cache").await {
        Ok(response) => response.into_response(),
        Err(error) => error.into_response(),
    }
}

/// The crop of a face, for its owner side or a share's visitor. Through a
/// share, the id may name the face, a photo of the share (its first face the
/// share shows) or a cluster (its representative within the share):
/// `resolve_public_photo_face_thumbnail_id`.
pub async fn get_face_thumbnail(
    access: PhotoAccess,
    Path(params): Path<HashMap<String, String>>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    let mut face_id: i64 = match access::path_param(&params, "id") {
        Ok(id) => id,
        Err(error) => return error.into_response(),
    };
    if let Some(gallery) = access.shared() {
        match crate::api::shares::resolve_public_photo_face_thumbnail_id(&state, &gallery.scope, face_id, access.uid()) {
            Ok(Some(resolved)) => face_id = resolved,
            Ok(None) => return AppError::not_found("Face not found").into_response(),
            Err(error) => return error.into_response(),
        }
    }
    let face = match state.photo_store.get_face(face_id) {
        Ok(Some(face)) => face,
        Ok(None) => return AppError::not_found("Face not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    let asset = match state.photo_store.get_asset(face.asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return AppError::not_found("Photo asset not found").into_response(),
        Err(e) => return AppError::internal(e.to_string()).into_response(),
    };
    if !access.sees(&state, &asset) {
        return AppError::not_found("Face not found").into_response();
    }
    let is_heic = asset.media_type == "image"
        && matches!(
            asset
                .extension
                .trim_start_matches('.')
                .to_ascii_lowercase()
                .as_str(),
            "heic" | "heif"
        );

    let crop_paths = state
        .storage
        .get_photo_face_thumbnail_paths(&asset.file_uuid, face.id);
    for path in &crop_paths {
        if path.exists() {
            if is_heic && !crate::common::thumbnail::heic_primary_cache_marker_path(path).exists() {
                continue;
            }
            if let Ok(file) = open_derivative(path).map(File::from_std) {
                let stream = ReaderStream::new(file);
                return axum::response::Response::builder()
                    .header(header::CONTENT_TYPE, "image/webp")
                    .header(header::CACHE_CONTROL, "private, max-age=86400")
                    .body(Body::from_stream(stream))
                    .unwrap()
                    .into_response();
            }
        }
    }

    // Crops are written by the index pipeline when the faces are stored
    // (`workers::photo_index_worker`); a request never cuts one itself.
    derivative_not_ready()
}

/// A derivative's bytes (`api::serve::serve_ranged`): opened once, as the
/// backend's own file, and served from that handle. Preview files are made
/// again in place (after an EXIF rotation), and the ETag of their time and
/// size lets a browser's copy be checked with 304.
pub(crate) async fn serve_preview_file(
    headers: &axum::http::HeaderMap,
    path: &FsPath,
    content_type: &'static str,
    cache_control: &'static str,
) -> Result<axum::response::Response, AppError> {
    let opened = open_derivative(path).map_err(|e| AppError::internal(e.to_string()))?;
    let base = axum::response::Response::builder()
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CACHE_CONTROL, cache_control);
    Ok(crate::api::serve::serve_ranged(File::from_std(opened), headers, false, base).await)
}

/// Drop the derivative cache *and* make the rest of the system agree with
/// that. `clear_*_cache` alone left every asset `ready` while three files
/// remained on disk, and nothing rebuilt them
/// (photo-preview-cache-loss-2026-09-20.md). So, in one step: delete the
/// files, put every asset back to `pending` (the API stops advertising a
/// `preview_url` that 404s and the grid shows the spinner), and tell the
/// preview worker to run its reconcile pass now instead of at the next
/// interval. Generation itself still happens only in the worker.
pub(crate) async fn invalidate_photo_derivatives(
    state: &crate::api::ApiState,
    previews: bool,
    heic_high_quality: bool,
    reason: &str,
) {
    if !previews && !heic_high_quality {
        return;
    }
    if previews {
        state.derivative_runs.clear_photo_preview_cache(&state.storage).await;
    }
    if heic_high_quality {
        clear_photo_heic_high_quality_cache(&state.storage).await;
    }
    // `derivative_status` tracks the preview only; the HEIC PNG has no row
    // state, so a HEIC-only invalidation leaves the statuses alone. With
    // generation disabled nothing would ever move the rows out of
    // `pending`, so they are left alone too — the reconcile pass picks the
    // missing files up once generation is enabled again.
    let mut count = 0usize;
    if previews && photo_derivative_generation_enabled(&state.config_store) {
        match state.photo_store.reset_all_derivative_status(
            crate::stores::photo_store::derivative_status::PENDING,
            None,
        ) {
            Ok(changed) => count = changed,
            Err(error) => tracing::error!(
                %error,
                "failed to reset derivative statuses after dropping the preview cache"
            ),
        }
    }
    tracing::info!(
        previews,
        heic_high_quality,
        count,
        reason,
        "photo derivative cache dropped; reconcile pass requested"
    );
    emit_photo_event(
        state,
        PhotoEvent::DerivativesInvalidated {
            count,
            reason: reason.to_string(),
        },
    );
}

// One argument over the limit since the media-job class rides along; the
// alternative (folding it into `PhotoPreviewSettings`) would mix a queue
// concern into an encoder-settings struct.