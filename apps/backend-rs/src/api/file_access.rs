//! Who reads a file, and the file (architecture-review-file-access-2026-10-17.md,
//! AR-24). The route's `:uuid`, resolved and authorised for the owner side (a
//! signed-in user, by the user's visibility) or for a share's visitor (the
//! route's `:token`: a share that is open, unlocked, and holds the file; read
//! with its creator's visibility). One handler answers both: the file routes
//! (`file_routes`) are mounted under `/api/fs` and under
//! `/api/v1/public/shares/:token`. The share's copies of them used to be
//! handlers of their own, named the file by `?uuid=` and called the owner's
//! handler with the creator's identity made up as a header.

use crate::api::error::AppError;
use crate::api::shares::ShareNode;
use crate::api::ApiState;
use crate::common::inode::Inode;
use axum::extract::{FromRef, FromRequestParts, RawPathParams};
use axum::http::request::Parts;
use axum::response::{IntoResponse, Response};
use std::sync::Arc;

/// A share a file is read through: what it opens on.
pub(crate) struct SharedFile {
    pub(crate) root: ShareNode,
}

/// A file a request may read, and whose rights the read uses. Only the
/// extractor and [`FileAccess::for_owner`] make one, so holding one means
/// the check ran.
pub struct FileAccess {
    inode: Arc<Inode>,
    uid: u32,
    shared: Option<SharedFile>,
}

impl FileAccess {
    pub fn inode(&self) -> &Arc<Inode> {
        &self.inode
    }

    /// Whose rights the read uses: the caller's, or the share's creator's.
    pub fn uid(&self) -> u32 {
        self.uid
    }

    /// The share the file is read through; `None` on the owner side.
    pub(crate) fn shared(&self) -> Option<&SharedFile> {
        self.shared.as_ref()
    }

    /// The file `uuid`, as `uid` sees it (404 for one it does not see).
    pub fn for_owner(state: &ApiState, uid: u32, uuid: &str) -> Result<Self, AppError> {
        let inode = state
            .metadata
            .get_inode_by_uuid(uuid)
            .map_err(|e| AppError::internal(e.to_string()))?
            .ok_or(AppError::not_found("Not found"))?;
        if !crate::api::util::check_visible(state, &inode, uid) {
            return Err(AppError::not_found("Not found"));
        }
        Ok(Self { inode, uid, shared: None })
    }

    /// An owner's access to `inode`, unchecked (tests).
    #[cfg(test)]
    pub(crate) fn for_test(inode: Arc<Inode>, uid: u32) -> Self {
        Self { inode, uid, shared: None }
    }

    /// The file `uuid` inside the share `token` (open, unlocked by the
    /// request's cookie), read with the creator's visibility.
    fn through_share(state: &Arc<ApiState>, token: &str, uuid: &str, parts: &Parts) -> Result<Self, AppError> {
        let (share, root) = crate::api::shares::load_public_share(state, token, Some(&parts.headers))?;
        let uid = share.created_by;
        let inode = crate::api::shares::resolve_shared_inode_by_uuid(state, &root, uuid, uid)?;
        Ok(Self { inode, uid, shared: Some(SharedFile { root }) })
    }
}

#[axum::async_trait]
impl<S> FromRequestParts<S> for FileAccess
where
    S: Send + Sync,
    Arc<ApiState>: FromRef<S>,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let api_state = Arc::<ApiState>::from_ref(state);
        let params = RawPathParams::from_request_parts(parts, state).await.map_err(IntoResponse::into_response)?;
        let (mut uuid, mut token) = (None, None);
        for (key, value) in params.iter() {
            match key {
                "uuid" => uuid = Some(value.to_string()),
                "token" => token = Some(value.to_string()),
                _ => {}
            }
        }
        let Some(uuid) = uuid else {
            return Err(AppError::internal("route has no :uuid for FileAccess").into_response());
        };
        let access = match token {
            Some(token) => Self::through_share(&api_state, &token, &uuid, parts),
            None => {
                let crate::api::util::AuthUid(uid) =
                    crate::api::util::AuthUid::from_request_parts(parts, state).await?;
                Self::for_owner(&api_state, uid, &uuid)
            }
        };
        access.map_err(IntoResponse::into_response)
    }
}
