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

/// A file's route (`file_routes`) as its reader reaches it: under `/api/fs`,
/// or under the root of the share `share_token`. `sub` empty names the
/// file's bytes.
pub(crate) fn file_url(share_token: Option<&str>, file_uuid: &str, sub: &str) -> String {
    let root = match share_token {
        None => "/api/fs".to_string(),
        Some(token) => format!("/api/v1/public/shares/{}", crate::common::encoding::percent_encode_component(token)),
    };
    let file = format!("{root}/files/{}", crate::common::encoding::percent_encode_component(file_uuid));
    if sub.is_empty() { file } else { format!("{file}/{sub}") }
}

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

    /// The file `uuid`, as `uid` sees it (404 for one it does not see): the
    /// owner's side of a handler, for the tests.
    #[cfg(test)]
    pub(crate) fn for_owner(state: &ApiState, uid: u32, uuid: &str) -> Result<Self, AppError> {
        let inode = owner_file(state, uid, uuid)?;
        Ok(Self { inode, uid, shared: None })
    }

    /// An owner's access to `inode`, unchecked (tests).
    #[cfg(test)]
    pub(crate) fn for_test(inode: Arc<Inode>, uid: u32) -> Self {
        Self { inode, uid, shared: None }
    }

}

/// The file `uuid`, as `uid` sees it (404 for one it does not see).
fn owner_file(state: &ApiState, uid: u32, uuid: &str) -> Result<Arc<Inode>, AppError> {
    let inode = state
        .metadata
        .get_inode_by_uuid(uuid)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("Not found"))?;
    if !crate::services::access::check_visible(state, &inode, uid) {
        return Err(AppError::not_found("Not found"));
    }
    Ok(inode)
}

/// Whose files a request reads, before it names one: the owner side (a
/// signed-in user) or a share's visitor (the route's `:token`: a share that
/// is open and unlocked by the request's cookie). [`FileAccess`] is this
/// with the route's `:uuid` resolved; a route that takes its files from the
/// request (a download's selection) takes this and resolves each.
pub(crate) enum Reader {
    Owner { uid: u32 },
    Share { share: crate::common::metadata::Share, root: ShareNode },
}

impl Reader {
    /// Whose rights the read uses: the caller's, or the share's creator's.
    pub fn uid(&self) -> u32 {
        match self {
            Self::Owner { uid } => *uid,
            Self::Share { share, .. } => share.created_by,
        }
    }

    /// The file `uuid`, when the reader may read it (404 otherwise): one the
    /// owner side sees, or one inside the share.
    pub(crate) fn resolve(&self, state: &Arc<ApiState>, uuid: &str) -> Result<Arc<Inode>, AppError> {
        match self {
            Self::Owner { uid } => owner_file(state, *uid, uuid),
            Self::Share { share, root } => {
                crate::api::shares::resolve_shared_inode_by_uuid(state, root, uuid, share.created_by)
            }
        }
    }
}

#[axum::async_trait]
impl<S> FromRequestParts<S> for Reader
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
                let (share, root) = crate::api::shares::load_public_share(&api_state, &token, Some(&parts.headers))
                    .map_err(IntoResponse::into_response)?;
                Ok(Self::Share { share, root })
            }
            None => {
                let crate::api::util::AuthUid(uid) =
                    crate::api::util::AuthUid::from_request_parts(parts, state).await?;
                Ok(Self::Owner { uid })
            }
        }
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
        let Some(uuid) = params.iter().find(|(key, _)| *key == "uuid").map(|(_, value)| value.to_string()) else {
            return Err(AppError::internal("route has no :uuid for FileAccess").into_response());
        };
        let reader = Reader::from_request_parts(parts, state).await?;
        let inode = reader.resolve(&api_state, &uuid).map_err(IntoResponse::into_response)?;
        let uid = reader.uid();
        let shared = match reader {
            Reader::Owner { .. } => None,
            Reader::Share { root, .. } => Some(SharedFile { root }),
        };
        Ok(Self { inode, uid, shared })
    }
}
