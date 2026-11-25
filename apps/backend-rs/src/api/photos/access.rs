//! Who reads the photo library, and how much of it
//! (architecture-review-photo-access-2026-10-17.md, AR-24): its owner side
//! (a signed-in user, by the user's visibility, the whole library) or a
//! share's visitor (the photos the share covers, by its creator's
//! visibility). The photo routes (`api::photo_routes`) are mounted under
//! `/api/fs` and under `/api/v1/public/shares/:token`, and each handler asks
//! this what to show and how to name it. A shared gallery used to have its
//! own copy of each handler.

use crate::api::error::AppError;
use crate::api::shares::SharePhotoScope;
use crate::api::ApiState;
use crate::stores::photo_store::{AssetGate, CatalogScope, PhotoAsset};
use axum::extract::{FromRef, FromRequestParts, RawPathParams};
use axum::http::request::Parts;
use axum::response::{IntoResponse, Response};
use std::sync::Arc;

/// A share's gallery: the share's token, whether it allows the photo mode,
/// and the photos it covers.
pub(crate) struct SharedGallery {
    pub(crate) token: String,
    pub(crate) allow_photo_mode: bool,
    pub(crate) scope: SharePhotoScope,
}

/// A reader of the photo library. Only the extractor makes one.
pub struct PhotoAccess {
    uid: u32,
    shared: Option<SharedGallery>,
}

impl PhotoAccess {
    /// Whose visibility the read uses: the caller's, or the share's creator's.
    pub fn uid(&self) -> u32 {
        self.uid
    }

    /// The share the gallery is read through; `None` on the owner side.
    pub(crate) fn shared(&self) -> Option<&SharedGallery> {
        self.shared.as_ref()
    }

    /// For the gallery's own views (search, places, people, the stream): a
    /// share must allow its photo mode. A photo's detail and preview are
    /// read in a share's file view too.
    pub fn require_gallery(&self) -> Result<(), AppError> {
        match &self.shared {
            Some(gallery) if !gallery.allow_photo_mode => Err(AppError::forbidden("Photo mode is not allowed")),
            _ => Ok(()),
        }
    }

    /// The photos the reader is shown, for the catalog's queries.
    pub(crate) fn catalog_scope(&self) -> CatalogScope {
        match &self.shared {
            None => CatalogScope::Everything,
            Some(gallery) => gallery.scope.as_catalog_scope(),
        }
    }

    /// The same, with the reader's index rules and visibility, as SQL.
    pub(crate) fn gate(&self, state: &ApiState) -> AssetGate {
        super::asset_gate(state, self.uid, self.catalog_scope())
    }

    /// Whether the reader is shown `asset`.
    pub(crate) fn sees(&self, state: &ApiState, asset: &PhotoAsset) -> bool {
        match &self.shared {
            None => super::asset_visible_in_photo_index(state, asset, self.uid),
            Some(gallery) => crate::api::shares::photo_asset_visible_for_share(state, &gallery.scope, asset, self.uid),
        }
    }

    /// Whether the owner side is an admin's (what counts the whole library).
    pub(crate) fn owner_admin(&self, state: &ApiState) -> bool {
        self.shared.is_none() && state.is_admin_uid(self.uid)
    }

    /// A file's route, as the reader reaches it (`api::file_routes`).
    pub(crate) fn file_url(&self, file_uuid: &str, sub: &str) -> String {
        file_url(self.shared.as_ref(), file_uuid, sub)
    }

    /// `asset` as the reader is shown it (`asset_response`).
    pub(crate) fn asset_response(&self, asset: PhotoAsset) -> super::PhotoAssetResponse {
        asset_response(self.shared.as_ref(), asset)
    }
}

/// Where the photo routes start, as the reader reaches them.
fn photos_root(shared: Option<&SharedGallery>) -> String {
    match shared {
        None => "/api/fs/photos".to_string(),
        Some(gallery) => format!(
            "/api/v1/public/shares/{}/photos",
            crate::common::encoding::percent_encode_component(&gallery.token)
        ),
    }
}

fn file_url(shared: Option<&SharedGallery>, file_uuid: &str, sub: &str) -> String {
    crate::api::file_access::file_url(shared.map(|gallery| gallery.token.as_str()), file_uuid, sub)
}

/// `asset` as the owner side is shown it, for the owner's own routes
/// (albums, a preview made anew).
pub(crate) fn owner_asset_response(asset: PhotoAsset) -> super::PhotoAssetResponse {
    asset_response(None, asset)
}

/// `asset` as the reader is shown it. Through a share, its `virtual_path` is
/// the path inside the share: the stored one names the creator's folders
/// above the shared one. The derivative URLs carry the derivatives'
/// version, so a client holding an updated asset (from the stream or a
/// refetch) asks again after they are made anew instead of reusing the
/// browser's cached copy.
fn asset_response(shared: Option<&SharedGallery>, mut asset: PhotoAsset) -> super::PhotoAssetResponse {
    if let Some(gallery) = shared {
        let inside = crate::api::shares::share_relative_photo_path(&gallery.scope, &asset);
        asset.virtual_path = format!("/{}", inside.trim_start_matches('/'));
    }
    let version = asset.derivative_updated_at.unwrap_or(0);
    // The square thumbnail is cut again around the faces once they are known
    // (thumbnail-square-faces-2026-11-24.md), with the analysis and before its event.
    let thumbnail_version = version.max(asset.last_indexed_at.unwrap_or(0));
    let photos = photos_root(shared);
    super::PhotoAssetResponse {
        thumbnail_url: format!("{}?v={thumbnail_version}", file_url(shared, &asset.file_uuid, "thumbnail")),
        content_url: file_url(shared, &asset.file_uuid, ""),
        preview_url: format!("{photos}/assets/{}/preview?v={version}", asset.id),
        high_quality_url: super::is_heic_asset(&asset)
            .then(|| format!("{photos}/assets/{}/high-quality?v={version}", asset.id)),
        asset,
        match_frame_ms: None,
    }
}

#[axum::async_trait]
impl<S> FromRequestParts<S> for PhotoAccess
where
    S: Send + Sync,
    Arc<ApiState>: FromRef<S>,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let api_state = Arc::<ApiState>::from_ref(state);
        let params = RawPathParams::from_request_parts(parts, state).await.map_err(IntoResponse::into_response)?;
        let token = params.iter().find(|(key, _)| *key == "token").map(|(_, value)| value.to_string());
        match token {
            Some(token) => {
                let (share, scope) =
                    crate::api::shares::ensure_photo_share_asset_context(&api_state, &token, &parts.headers)
                        .map_err(IntoResponse::into_response)?;
                Ok(Self {
                    uid: share.created_by,
                    shared: Some(SharedGallery { token, allow_photo_mode: share.allow_photo_mode, scope }),
                })
            }
            None => {
                let crate::api::util::AuthUid(uid) = crate::api::util::AuthUid::from_request_parts(parts, state).await?;
                super::ensure_enabled(&api_state)?;
                Ok(Self { uid, shared: None })
            }
        }
    }
}

/// The route's parameter `name`, parsed. A photo route's parameters are
/// read by name: the share's copy of a route has its `:token` in front.
pub(crate) fn path_param<T: std::str::FromStr>(
    params: &std::collections::HashMap<String, String>,
    name: &str,
) -> Result<T, AppError> {
    params
        .get(name)
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| AppError::bad_request(format!("Invalid {name}")))
}

impl PhotoAccess {
    /// `work`, which reads many of the photos the reader is shown, on a worker
    /// thread inside the heavy-read gate: through a share, since a share link
    /// reaches it without an account (SD-29, SC-10); on the owner side too,
    /// since an account is a way in as well, and a library of many thousands
    /// of groups or clusters kept an async worker for as long as the scan
    /// took (46d, security-leftovers-fixes-2026-10-30.md).
    pub(crate) async fn heavy<T: Send + 'static>(
        &self,
        work: impl FnOnce() -> Result<T, AppError> + Send + 'static,
    ) -> Result<T, AppError> {
        crate::api::shares::share_heavy_read(work).await
    }
}

#[cfg(test)]
impl PhotoAccess {
    /// The owner side of `uid`, as the extractor makes it (tests).
    pub(crate) fn owner_for_test(uid: u32) -> Self {
        Self { uid, shared: None }
    }

    /// A share's visitor, through the extractor's own resolution (tests).
    pub(crate) fn share_for_test(
        state: &Arc<ApiState>,
        token: &str,
        headers: &axum::http::HeaderMap,
    ) -> Result<Self, AppError> {
        let (share, scope) = crate::api::shares::ensure_photo_share_asset_context(state, token, headers)?;
        Ok(Self {
            uid: share.created_by,
            shared: Some(SharedGallery { token: token.to_string(), allow_photo_mode: share.allow_photo_mode, scope }),
        })
    }
}

#[cfg(test)]
impl PhotoAccess {
    /// A share's visitor with this scope, made without a share (tests of
    /// what the visitor is shown).
    pub(crate) fn gallery_for_test(token: &str, scope: SharePhotoScope, creator: u32) -> Self {
        Self {
            uid: creator,
            shared: Some(SharedGallery { token: token.to_string(), allow_photo_mode: true, scope }),
        }
    }
}
