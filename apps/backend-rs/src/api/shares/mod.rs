use crate::api::error::AppError;
use crate::common::event::{FsEvent, PhotoEvent};
use crate::common::metadata::{Share, ShareTarget};
use axum::{
    extract::{Multipart, Path, Query, State},
    http::StatusCode,
    response::{
        sse::{Event, Sse},
        IntoResponse,
    },
    routing::{delete, get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    convert::Infallible,
    sync::Arc,
};
use tokio_stream::{wrappers::BroadcastStream, StreamExt};

use crate::api::files::inode_for_response;
use crate::api::ApiState;
use crate::stores::photo_store::{CatalogScope, PathMatch, PhotoAsset, PhotoPerson};

// The pieces, by what they do (backend-split-shares-2026-11-30.md).
mod album;
mod links;
mod live;
mod page;
mod photo;
mod walk;
mod write;
#[cfg(test)]
mod tests;

use album::*;
use links::*;
use live::*;
use page::*;
use photo::*;
use walk::*;
use write::*;

// What the rest of the crate names through `shares::`.
#[cfg(test)]
pub(crate) use crate::services::sharing::{ensure_share_quota, find_reusable_share, MAX_OWN_SHARES_PER_TARGET, MAX_SHARES_PER_USER};
pub(crate) use page::keep_password_share_out_of_caches;
pub(crate) use photo::{
    ensure_photo_share_asset_context, people_named_in_share, person_for_share_response,
    resolve_public_photo_face_thumbnail_id, share_asset_gate, share_heavy_read, share_person_summaries,
    share_relative_photo_path, shared_gallery_events, end_stream_with_share, StreamOf,
};
pub(crate) use walk::{
    load_public_share, resolve_shared_inode_by_uuid, resolve_shared_relative, scan_share, share_children,
    share_relative_path, share_shown_name, verify_and_get_inode_uuid,
};

pub(crate) fn sharing_enabled(state: &Arc<ApiState>) -> bool {
    state
        .settings
        .current().allow_sharing
}

#[derive(Default, Clone)]
pub(crate) struct SharePersonSummary {
    representative_face_id: Option<i64>,
    primary_cluster_id: Option<i64>,
    cluster_ids: Vec<i64>,
    asset_count: i64,
    face_count: i64,
}

// ------------------------------------------------------------------
// Internal API (a signed-in caller: AuthUid)
// ------------------------------------------------------------------

#[derive(Deserialize)]
pub struct CreateShareRequest {
    pub password: Option<String>,
    pub expires_in_seconds: Option<u64>,
    pub allow_write: Option<bool>,
    pub allow_photo_mode: Option<bool>,
}

impl CreateShareRequest {
    /// The request as the sharing service takes it.
    pub(crate) fn ask(self) -> crate::services::sharing::ShareAsk {
        crate::services::sharing::ShareAsk {
            password: self.password,
            expires_in_seconds: self.expires_in_seconds,
            allow_write: self.allow_write.unwrap_or(false),
            allow_photo_mode: self.allow_photo_mode.unwrap_or(false),
        }
    }
}

impl From<crate::services::sharing::SharingError> for AppError {
    fn from(error: crate::services::sharing::SharingError) -> Self {
        use crate::services::sharing::SharingError as E;
        match error {
            E::Disabled(words) | E::Denied(words) => AppError::forbidden(words.to_string()),
            E::NotFound(words) => AppError::not_found(words.to_string()),
            E::Invalid(words) => AppError::bad_request(words),
            E::Conflict(words) => AppError::conflict(words),
            E::TooMany(words) => AppError::new(StatusCode::TOO_MANY_REQUESTS, words),
            E::AlbumPhotoNotWritable => AppError::coded(
                StatusCode::FORBIDDEN,
                crate::api::error::ErrorCode::AlbumPhotoNotWritable,
                "A shared album can hold only photos its owner may write",
            ),
            E::Failed(words) => AppError::internal(words),
        }
    }
}

/// One share link as the three lists show it: a file's (`files/:ino/shares`),
/// an album's (`photos/albums/:id/shares`) and the caller's own
/// (`/shares`). They were three hand-built shapes (architecture-review-api-routes-2026-10-18.md).
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ShareListing {
    /// The link's secret: to its creator (and an admin) only. Everyone else
    /// who may revoke it uses `handle`; the token acts with the creator's
    /// rights, which can reach further than the reader's own.
    pub token: Option<String>,
    /// An opaque name for the share that `DELETE /shares/:id` takes.
    pub handle: String,
    pub has_password: bool,
    /// Seconds since the epoch.
    pub expires_at: Option<u64>,
    pub created_at: u64,
    pub created_by: u32,
    pub allow_write: bool,
    pub allow_photo_mode: bool,
    /// What it shares.
    #[serde(flatten)]
    pub target: ShareListingTarget,
}

/// A share's target, as the lists name it.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ShareListingTarget {
    /// A file or folder.
    Tree { inode_id: u64, inode_name: String },
    /// A photo album: read only, in the photo view.
    Album { photo_album_id: i64, title: String },
    /// An AI chat conversation: read only (chat-share-link-2026-11-22.md).
    Chat { session_id: String, title: String },
}

impl ShareListing {
    /// `visible`: whether the caller may see the token.
    pub(crate) fn of(share: &Share, visible: bool, target: ShareListingTarget) -> Self {
        let album = matches!(target, ShareListingTarget::Album { .. });
        let tree = matches!(target, ShareListingTarget::Tree { .. });
        Self {
            token: visible.then(|| share.token.clone()),
            handle: crate::common::util::share_handle(&share.token),
            has_password: share.password_hash.is_some(),
            expires_at: share.expires_at,
            created_at: share.created_at,
            created_by: share.created_by,
            allow_write: tree && share.allow_write,
            allow_photo_mode: album || (tree && share.allow_photo_mode),
            target,
        }
    }
}

#[derive(Serialize)]
pub struct PublicShareInfo {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime: u64,
    pub file_uuid: Option<String>,
    pub preview_url: Option<String>,
    pub has_password: bool,
    pub expires_at: Option<u64>,
    pub mime_type: Option<String>,
    pub allow_write: bool,
    pub allow_photo_mode: bool,
    pub is_photo_album: bool,
    /// An AI chat conversation: the page shows it read only, from
    /// `/api/v1/public/shares/:token/chat` (chat-share-link-2026-11-22.md).
    pub is_chat: bool,
    /// `true` unless the share has a password the caller has not yet
    /// verified. The frontend uses it to skip the password prompt for a
    /// returning visitor and to know when the redacted fields are real.
    pub password_verified: bool,
}

use crate::common::encoding::escape_html;

/// The album an album share opens on: one folder of the share, holding the
/// photos the album lists wherever in the tree they are. It is no inode: it
/// was one, made up (a number above `1 << 62`, the root's attributes), and
/// each place that met it had to tell it from a real one
/// (architecture-review-shares-2026-10-17.md, AR-31).
#[derive(Debug)]
pub(crate) struct SharedAlbum {
    pub id: i64,
    /// The share's creator: the album is theirs, and the share shows their
    /// view of its photos.
    pub owner: u32,
    pub title: String,
    /// Seconds since the epoch.
    pub updated_at: i64,
}

/// A place in what a share shows: the album of an album share, or a file or
/// folder of the tree. A share's root is one, and so is each step of a walk
/// below it.
#[derive(Clone, Debug)]
pub(crate) enum ShareNode {
    Album(Arc<SharedAlbum>),
    Inode(Arc<crate::common::inode::Inode>),
    /// The conversation of a chat share. It is no folder: nothing is walked
    /// from it, and a file of the tree is reached by its uuid alone, when the
    /// conversation showed it (`ensure_under_share_root`).
    Chat(Arc<SharedChat>),
}

/// The conversation a chat share opens on (chat-share-link-2026-11-22.md).
#[derive(Debug)]
pub(crate) struct SharedChat {
    pub session_id: String,
    /// The share's creator, who owns the conversation: the visitor reads it,
    /// and the files it showed, with their rights.
    pub owner: u32,
    pub title: String,
    /// Seconds since the epoch.
    pub updated_at: i64,
}

impl ShareNode {
    fn is_dir(&self) -> bool {
        match self {
            ShareNode::Album(_) => true,
            ShareNode::Inode(inode) => inode.kind == crate::common::inode::FileKind::Directory,
            ShareNode::Chat(_) => false,
        }
    }

    /// The inode, for a request that needs a file or a folder of the tree:
    /// the album is a folder of the share only, and names no file; the
    /// conversation is no file either.
    fn into_inode(self) -> Result<Arc<crate::common::inode::Inode>, AppError> {
        match self {
            ShareNode::Album(_) => Err(AppError::bad_request("Item is a directory")),
            ShareNode::Inode(inode) => Ok(inode),
            ShareNode::Chat(_) => Err(AppError::not_found("File not found")),
        }
    }
}

/// The folder a walk found an entry in, and the name it used there.
type WalkedName = (ShareNode, String);

/// The checks that narrow a share visitor's request to what the share
/// covers, and the proof they ran.
///
/// A public-share endpoint runs unauthenticated but acts with the share's
/// *creator*'s rights (a change through a writable share is the creator's,
/// as `Actor::ShareVisitor`), so the entire permission boundary is "was the
/// target checked against the share's scope first". The creator's uid for
/// that comes only from [`ScopedShare`], whose fields are private to this
/// module: the parent module cannot build one, and every function here that
/// hands one out performs the check its name describes. Forgetting the check
/// is a compile error rather than a silent hole. The reads of a file or a
/// photo are the owner's handlers, which resolve the share themselves
/// (`FileAccess`, `PhotoAccess`); no handler is called with an identity
/// made for the creator.
mod share_scope {
    use super::{ApiState, PhotoAsset, ShareNode, SharePhotoScope};
    use crate::api::error::AppError;
    use std::sync::Arc;

    type Inode = Arc<crate::common::inode::Inode>;
    type Failure = AppError;

    /// Proof that a public-share request was narrowed to something the share
    /// covers, and the creator whose rights it acts with.
    pub(super) struct ScopedShare {
        owner_uid: u32,
    }

    impl ScopedShare {
        /// Private on purpose: the checked constructors below are the only
        /// callers, which is what makes holding a `ScopedShare` mean something.
        fn mint(owner_uid: u32) -> Self {
            Self { owner_uid }
        }

        /// The share's creator: public callers act with that user's rights.
        pub(super) fn owner_uid(&self) -> u32 {
            self.owner_uid
        }
    }

    /// Resolve `uuid` / `path` to what actually lives under the share's
    /// root — the check every file-tree endpoint depends on.
    pub(super) fn resolve_inode(
        state: &Arc<ApiState>,
        root: &ShareNode,
        owner_uid: u32,
        query_uuid: Option<&String>,
        query_path: Option<&String>,
    ) -> Result<(ShareNode, ScopedShare), Failure> {
        let query_uuid = query_uuid.filter(|uuid| !uuid.trim().is_empty());
        let query_path = query_path.filter(|path| !path.trim().is_empty());
        let node = match (query_uuid, query_path) {
            // Both: `path` is relative to the file `uuid`, which is how a
            // viewer resolves a reference found inside the file it is showing
            // (viewer-relative-asset-resolution-2026-09-21.md).
            (Some(uuid), Some(path)) => {
                ShareNode::Inode(super::resolve_shared_relative(state, root, uuid, path, owner_uid)?)
            }
            (Some(uuid), None) => {
                ShareNode::Inode(super::resolve_shared_inode_by_uuid(state, root, uuid, owner_uid)?)
            }
            (None, path) => super::resolve_shared_path(state, root, path, owner_uid)?,
        };
        Ok((node, ScopedShare::mint(owner_uid)))
    }

    /// An entry of the share and the name it was reached by: what a request
    /// that changes a name (delete, rename) acts on (SE-2).
    pub(super) struct NamedEntry {
        /// The folder holding the name, inside the share or the share root
        /// itself. `None` for the share root, which has no name in the share.
        pub(super) parent: Option<ShareNode>,
        /// The entry, with `parent_id` and `name` set to `parent` and the name
        /// the request used, not the first name of an inode that has several.
        pub(super) target: Inode,
    }

    /// [`resolve_inode`] for an endpoint that changes the name it resolved.
    ///
    /// `path` is walked from the share root as `parent / name`, and the entry
    /// is returned under that pair (see `named_by_the_walk`). A `uuid` names
    /// the file and not a name: it is the name it has below the share root
    /// that is returned (its first name when that is inside, else the name
    /// `get_path_below` finds, as the request by that path would).
    ///
    /// Used by the delete and the rename. The share's path display (SE-6) asks
    /// for the same thing, a name below the share root; the resolution of
    /// references inside a file (SE-36) walks on its own and shares only the
    /// check on the first name of its result (`ensure_under_share_root`).
    pub(super) fn resolve_named_entry(
        state: &Arc<ApiState>,
        root: &ShareNode,
        owner_uid: u32,
        query_uuid: Option<&String>,
        query_path: Option<&String>,
    ) -> Result<(NamedEntry, ScopedShare), Failure> {
        let by_uuid = query_uuid.filter(|uuid| !uuid.trim().is_empty()).is_some();
        let by_path = |path: Option<&String>| -> Result<NamedEntry, Failure> {
            let path = path.filter(|path| !path.trim().is_empty());
            let (walked, target) = super::walk_shared_path(state, root, path, owner_uid)?;
            let target = target.into_inode()?;
            Ok(match walked {
                Some(walked) => NamedEntry {
                    target: Arc::new(super::named_by_the_walk(&walked, &target)),
                    parent: Some(walked.0),
                },
                None => NamedEntry { parent: None, target },
            })
        };
        // A uuid's target, and for a file whose first name is outside the share
        // the name it has below the root: it is acted on by that name, as a
        // request by that path is. The first name's parent is a folder of the
        // creator's, and an entry made of it would delete or rename the name
        // outside.
        let resolved = if by_uuid {
            let (target, _) = resolve_inode(state, root, owner_uid, query_uuid, query_path)?;
            Some(target.into_inode()?)
        } else {
            None
        };
        let below = match (&resolved, root) {
            (Some(target), ShareNode::Inode(root_inode))
                if target.id != root_inode.id && !super::first_name_is_below(state, root_inode, target)? =>
            {
                Some(
                    state
                        .metadata
                        .get_path_below(target.id, root_inode.id)
                        .map_err(|e| AppError::internal(e.to_string()))?
                        .ok_or(AppError::not_found("File not found".to_string()))?,
                )
            }
            _ => None,
        };
        let entry = if let Some(below) = below {
            by_path(Some(&below))?
        } else if let Some(target) = resolved {
            let parent = match root {
                ShareNode::Inode(root_inode) if target.id == root_inode.id => None,
                ShareNode::Inode(_) => Some(ShareNode::Inode(
                    state
                        .metadata
                        .get_inode(target.parent_id)
                        .map_err(|e| AppError::internal(e.to_string()))?
                        .ok_or(AppError::not_found("File not found".to_string()))?,
                )),
                // A photo's name in an album share is the album's.
                ShareNode::Album(_) => Some(root.clone()),
                // A conversation's share changes no name.
                ShareNode::Chat(_) => return Err(AppError::not_found("File not found".to_string())),
            };
            NamedEntry { parent, target }
        } else {
            by_path(query_path)?
        };
        Ok((entry, ScopedShare::mint(owner_uid)))
    }

    /// Whether the share's scope covers `asset` and its owner can see it: what
    /// a share's visitor is shown of the gallery (`PhotoAccess::sees`, and
    /// the listings' filters).
    pub(crate) fn photo_asset_visible_for_share(
        state: &ApiState,
        root: &SharePhotoScope,
        asset: &PhotoAsset,
        uid: u32,
    ) -> bool {
        if !root.contains(asset) {
            return false;
        }
        let inode = match state.metadata.get_inode(asset.ino) {
            Ok(Some(inode)) => inode,
            _ => return false,
        };
        crate::services::access::check_visible(state, &inode, uid)
            && state
                .photo_store
                .asset_index_visible_for_user(uid, asset)
                .unwrap_or(true)
    }

    /// The photo event stream is scoped by directory prefix rather than by one
    /// asset, so the check is that the share is a directory share at all.
    pub(super) fn scope_photo_directory(
        root: &SharePhotoScope,
        owner_uid: u32,
    ) -> Option<(String, ScopedShare)> {
        root.directory_path()
            .map(|path| (path.to_string(), ScopedShare::mint(owner_uid)))
    }
}

pub(crate) use share_scope::photo_asset_visible_for_share;
use share_scope::ScopedShare;

/// The photos a share covers: a folder's tree, or an album's items.
#[derive(Clone)]
pub(crate) enum SharePhotoScope {
    Directory {
        virtual_path: String,
    },
    Album {
        album_id: i64,
        owner_uid: u32,
        asset_ids: Arc<HashSet<i64>>,
    },
}

impl SharePhotoScope {
    pub(crate) fn contains(&self, asset: &PhotoAsset) -> bool {
        match self {
            Self::Directory { virtual_path } => {
                let root_path = virtual_path.trim_end_matches('/');
                root_path.is_empty()
                    || asset.virtual_path == root_path
                    || asset.virtual_path.starts_with(&format!("{root_path}/"))
            }
            Self::Album { asset_ids, .. } => asset_ids.contains(&asset.id),
        }
    }

    pub(crate) fn directory_path(&self) -> Option<&str> {
        match self {
            Self::Directory { virtual_path } => Some(virtual_path),
            Self::Album { .. } => None,
        }
    }

    /// The path a visitor's words are matched against: the one the response
    /// shows (`share_relative_photo_path`), never the folders above the
    /// share (security-review-2026-10-12.md SE-5).
    pub(crate) fn path_match(&self) -> PathMatch {
        match self {
            Self::Directory { virtual_path } => PathMatch::BelowRoot(virtual_path.clone()),
            Self::Album { .. } => PathMatch::Hidden,
        }
    }

    /// The folder filters a visitor typed, as the stored paths they name.
    /// The visitor sees paths inside the share (`/sub`), so a filter is a
    /// path inside it and the share's folder is put in front; typed as an
    /// absolute path it is read the same way, and cannot name a folder
    /// above the share. `/` is the whole share. A filter that steps out
    /// with `..` names nothing, and an album's has no folders to name, so
    /// it is dropped (SE-5).
    pub(crate) fn dir_prefixes_for_visitor(&self, prefixes: Vec<String>) -> Vec<String> {
        let Self::Directory { virtual_path } = self else {
            return Vec::new();
        };
        let root = virtual_path.trim_end_matches('/');
        prefixes
            .iter()
            .map(|prefix| {
                let mut below: Vec<&str> = Vec::new();
                for part in prefix.split('/').map(str::trim) {
                    match part {
                        "" | "." => {}
                        ".." => return NO_SUCH_FOLDER.to_string(),
                        part => below.push(part),
                    }
                }
                if below.is_empty() {
                    "/".to_string()
                } else {
                    format!("{root}/{}", below.join("/"))
                }
            })
            .collect()
    }

    /// The same confinement as [`Self::contains`], for the catalog queries to
    /// apply in SQL instead of filtering rows in Rust.
    ///
    /// The album arm selects through `photo_album_items`, which is where
    /// `asset_ids` came from in the first place
    /// ([`PhotoStore::list_album_asset_ids`]), so the two agree by
    /// construction.
    pub(crate) fn as_catalog_scope(&self) -> CatalogScope {
        match self {
            Self::Directory { virtual_path } => CatalogScope::Directory(virtual_path.clone()),
            Self::Album {
                album_id,
                owner_uid,
                ..
            } => CatalogScope::Album {
                album_id: *album_id,
                owner_uid: *owner_uid,
            },
        }
    }
}

// Router combining these standard routes
pub fn internal_router() -> Router<Arc<ApiState>> {
    Router::new()
        .route(
            "/api/fs/files/:ino/shares",
            post(create_share).get(list_shares),
        )
        .route("/api/fs/shares", get(list_all_shares))
        .route("/api/fs/shares/:token", delete(delete_share))
        .route(
            "/api/fs/photos/albums/:id/shares",
            post(create_photo_album_share).get(list_photo_album_shares),
        )
}

pub fn public_router() -> Router<Arc<ApiState>> {
    Router::new()
        .route("/share/*path", get(serve_public_share_page))
        .route(
            "/api/v1/public/shares/:token/info",
            get(get_public_share_info),
        )
        .route(
            "/api/v1/public/shares/:token/verify",
            post(verify_public_share),
        )
        // A folder of the share, by `?path=` (or a folder's `?uuid=`). A
        // file's own routes are `file_routes`, merged below.
        .route(
            "/api/v1/public/shares/:token/children",
            get(get_public_share_children),
        )
        // What changes in the share, for the visitor's page (`live`).
        .route("/api/v1/public/shares/:token/events", get(public_share_events))
        .route(
            "/api/v1/public/shares/:token/upload",
            // A file's content, streamed; the router's small public limit is
            // for everything else under it (PA-13).
            post(upload_public_share_file)
                .layer(axum::extract::DefaultBodyLimit::max(super::BODY_LIMIT_FILE)),
        )
        .route("/api/v1/public/shares/:token/upload/init", post(upload_public_share_init))
        .route(
            "/api/v1/public/shares/:token/upload/chunk/:upload_id",
            // As the owner's chunk route: the handler streams the body after
            // the share and the session are known and holds it to the chunk
            // limit itself; the layer is the ceiling.
            post(upload_public_share_chunk)
                .layer(axum::extract::DefaultBodyLimit::max(super::BODY_LIMIT_LARGE_JSON)),
        )
        .route("/api/v1/public/shares/:token/upload/finish/:upload_id", post(upload_public_share_finish))
        .route("/api/v1/public/shares/:token/upload/abort/:upload_id", post(upload_public_share_abort))
        .route(
            "/api/v1/public/shares/:token/directories",
            post(create_public_share_directory),
        )
        .route(
            "/api/v1/public/shares/:token/files",
            delete(delete_public_share_path),
        )
        .route(
            "/api/v1/public/shares/:token/files/rename",
            post(rename_public_share_path),
        )
        // A score's text drawn as the viewer draws it: the owner's handler,
        // for a visitor of a share that is open (`music_score`).
        .route(
            "/api/v1/public/shares/:token/music/score/render",
            post(crate::api::music_score::render)
                .layer(axum::extract::DefaultBodyLimit::max(crate::api::music_score::BODY_LIMIT)),
        )
        // The gallery's routes: the owner's handlers, with the photos the
        // share covers (`photos::PhotoAccess`, AR-24).
        .merge(crate::api::photo_routes("/api/v1/public/shares/:token", false))
        // One item or a selection, as a download: the owner's handlers
        // (`download`, AR-24).
        .merge(crate::api::download::download_routes("/api/v1/public/shares/:token"))
        // A file's routes: the owner's handlers, with the file resolved
        // inside the share (`file_access::FileAccess`, AR-24).
        .merge(crate::api::file_routes("/api/v1/public/shares/:token", false))
        // A shared conversation and its files (`chat_shares`).
        .merge(crate::api::chat_shares::public_routes())
        .route_layer(axum::middleware::from_fn(refuse_cross_site_share_change))
        // The heavy-read gate counts a visitor's slots against the share as
        // well as the address (SD-6).
        .route_layer(axum::middleware::from_fn(crate::common::heavy_read::share_requester_scope))
}

#[derive(Deserialize)]
pub struct VerifyShareRequest {
    pub password: Option<String>,
}

#[derive(Deserialize)]
pub struct PublicCreateDirectoryRequest {
    pub parent_uuid: Option<String>,
    pub path: Option<String>,
    pub name: String,
    pub overwrite: Option<bool>,
}

#[derive(Deserialize)]
pub struct PublicRenameRequest {
    pub uuid: Option<String>,
    pub path: Option<String>,
    pub new_name: String,
}

#[derive(Deserialize)]
pub struct PublicUploadInitRequest {
    pub parent_uuid: Option<String>,
}

#[derive(Deserialize)]
pub struct PublicUploadFinishRequest {
    pub filename: String,
    pub parent_uuid: Option<String>,
    pub total_chunks: u32,
    pub overwrite: Option<bool>,
}

/// Public streams (the gallery's, the share's own, a conversation's) one share, and one address, may hold open at once.
const PUBLIC_STREAMS_PER_SHARE: usize = 64;
const PUBLIC_STREAMS_PER_SOURCE: usize = 8;

/// The public streams of the shares: how many each share and each
/// address hold open. The news that a share changed, on which each stream
/// looks at its share again, is the shared handles' (`services::sharing`).
/// The API's (`ApiState::share_streams`).
#[derive(Default)]
pub struct ShareStreams {
    open: crate::api::open_counts::OpenCounts<String>,
}

impl ShareStreams {
    /// A place for one more stream of `token` from this address, or the
    /// refusal (SD-74: nothing bounded how many an anonymous visitor kept
    /// open, each one a subscriber to every event of the process).
    pub(crate) fn take(&self, token: &str, headers: &axum::http::HeaderMap) -> Result<PublicStreamSlot, AppError> {
        self.take_within(token, headers, PUBLIC_STREAMS_PER_SHARE, PUBLIC_STREAMS_PER_SOURCE)
    }

    fn take_within(
        &self,
        token: &str,
        headers: &axum::http::HeaderMap,
        per_share: usize,
        per_source: usize,
    ) -> Result<PublicStreamSlot, AppError> {
        let source = crate::common::heavy_read::source_key(&crate::api::util::client_ip(headers));
        self.open
            .take(&[(format!("share:{token}"), per_share), (format!("source:{source}"), per_source)])
            .ok_or_else(|| AppError::new(StatusCode::TOO_MANY_REQUESTS, "Too many event streams are open; close one and retry"))
    }
}

/// One open public stream, counted against its share and its address until
/// it is dropped (with the stream).
type PublicStreamSlot = crate::api::open_counts::OpenSlot<String>;

/// One entry of a shared folder: what the visitor's listing shows, and the
/// file uuid its own routes take. The share's settings are the share's
/// (`PublicShareInfo`); an entry used to be one of those with its password,
/// expiry and permissions made up.
#[derive(Serialize)]
pub struct ShareEntry {
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub mtime: u64,
    pub file_uuid: String,
    pub preview_url: Option<String>,
    pub mime_type: Option<String>,
}

impl ShareEntry {
    /// `inode`, reached through the share `token` by the name `name` (a file
    /// may have others outside it): a listing's row, and the answer to a
    /// visitor's upload or new folder, which says no more than the listing
    /// does (project-review-fixes-2026-12-26.md).
    pub(crate) fn of(token: &str, name: &str, inode: &crate::common::inode::Inode) -> Self {
        let is_dir = inode.kind == crate::common::inode::FileKind::Directory;
        Self {
            name: name.to_string(),
            is_dir,
            size: inode.size,
            mtime: inode.mtime.duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs(),
            preview_url: (!is_dir).then(|| public_share_preview_url(token, &inode.file_uuid)),
            file_uuid: inode.file_uuid.clone(),
            mime_type: (!is_dir).then(|| crate::common::media_types::content_type_for_name(name)),
        }
    }
}
