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
use uuid::Uuid;

use crate::api::files::inode_for_response;
use crate::api::ApiState;
use crate::stores::photo_store::{CatalogScope, PathMatch, PhotoAsset, PhotoPerson};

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

pub async fn create_share(
    State(state): State<Arc<ApiState>>,
    Path(ino): Path<u64>,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Json(payload): Json<CreateShareRequest>,
) -> Result<impl IntoResponse, AppError> {
    if !sharing_enabled(&state) {
        return Err(AppError::forbidden("Sharing is disabled by administrator".to_string()));
    }


    let inode = state.metadata.get_inode(ino).map_err(|e| {
        AppError::internal(format!("Database error: {}", e))
    })?;

    let inode = match inode {
        Some(i) => i,
        None => return Err(AppError::not_found("File not found".to_string())),
    };

    // Write permission, and 404 rather than 403 for what the caller cannot see:
    // inode numbers are sequential, so the 403 / 404 told which exist
    // (security-review-fixes-2026-10-12.md SE-77, the rule of SR-54).
    if let Some(status) = crate::api::util::write_denial(&state, &inode, uid) {
        let message = if status == StatusCode::NOT_FOUND {
            "File not found"
        } else {
            "Permission denied"
        };
        return Err(AppError::new(status, message));
    }

    let is_dir = inode.kind == crate::common::inode::FileKind::Directory;
    let allow_write = payload.allow_write.unwrap_or(false);
    let allow_photo_mode = payload.allow_photo_mode.unwrap_or(false);
    if (allow_write || allow_photo_mode) && !is_dir {
        return Err(AppError::bad_request("Writable shares and photo mode are only available for directories".to_string()));
    }
    let token = Uuid::new_v4().to_string().replace("-", "");

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();

    let expires_at = payload.expires_in_seconds.map(|secs| now + secs);
    // An empty password is no password, as for album shares: stored, it
    // asked visitors for a password nobody can type (PA-145).
    let requested_password = payload.password.filter(|password| !password.is_empty());

    // Reuse the caller's own share with the same settings. Only their own: a
    // share acts with its creator's rights, and handing back another user's
    // token gave a writer the owner's reach (security-review-2026-10-07.md
    // SC-3; list_shares hides the token for the same reason).
    let mine: Vec<Share> = state.system.list_shares_for_inode(ino)
        .unwrap_or_default()
        .into_iter()
        .filter(|share| share.created_by == uid)
        .collect();
    let same_settings = |share: &Share| {
        share.expires_at == expires_at
            && share.allow_write == allow_write
            && share.allow_photo_mode == allow_photo_mode
    };
    if let Some(share) =
        find_reusable_share(&mine, same_settings, requested_password.as_deref()).await
    {
        return Ok(Json(serde_json::json!({
            "token": share.token,
            "expires_at": share.expires_at,
            "allow_write": share.allow_write,
            "allow_photo_mode": share.allow_photo_mode,
        })));
    }
    ensure_share_quota(&state, uid, mine.len())?;
    let password_hash = hash_requested_password(requested_password).await?;

    let share = Share {
        token: token.clone(),
        target: ShareTarget::Tree(ino),
        password_hash,
        expires_at,
        created_at: now,
        created_by: uid,
        allow_write,
        allow_photo_mode,
    };

    state.system.create_share(share).map_err(|e| {
        AppError::internal(format!("Database error: {}", e))
    })?;

    Ok(Json(serde_json::json!({
        "token": token,
        "expires_at": expires_at,
        "allow_write": allow_write,
        "allow_photo_mode": allow_photo_mode,
    })))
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

pub async fn list_shares(
    State(state): State<Arc<ApiState>>,
    Path(ino): Path<u64>,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
) -> Result<impl IntoResponse, AppError> {
    if !sharing_enabled(&state) {
        return Ok(Json(Vec::<ShareListing>::new()));
    }


    let is_admin = state.is_admin_uid(uid);

    let inode = state.metadata.get_inode(ino).map_err(|e| {
        AppError::internal(format!("Database error: {}", e))
    })?;

    if inode.is_none() {
        return Err(AppError::not_found("File not found".to_string()));
    }

    let inode = inode.unwrap();

    // What the caller cannot see is as good as absent (404, as above); what
    // it sees but cannot read is 403 (SE-77).
    if !crate::services::access::check_visible(&state, &inode, uid) {
        return Err(AppError::not_found("File not found".to_string()));
    }
    if !state.files.policy().grants(&inode, uid, crate::common::inode::Permission::Read) {
        return Err(AppError::forbidden("Permission denied".to_string()));
    }

    let shares = state.system.list_shares_for_inode(ino).map_err(|e| {
        AppError::internal(format!("Database error: {}", e))
    })?;

    // Being able to read the file is enough to see that shares exist and to
    // revoke them through `handle` (with write access), but the token itself
    // goes only to its creator: it acts with the creator's rights, which can
    // reach further than the reader's own.
    let safe_shares: Vec<ShareListing> = shares
        .into_iter()
        .map(|s| {
            let visible = is_admin || s.created_by == uid;
            ShareListing::of(&s, visible, ShareListingTarget::Tree { inode_id: ino, inode_name: inode.name.clone() })
        })
        .collect();

    Ok(Json(safe_shares))
}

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
async fn album_assets_not_writable(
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

pub async fn list_all_shares(
    State(state): State<Arc<ApiState>>,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
) -> Result<impl IntoResponse, AppError> {
    if !sharing_enabled(&state) {
        return Ok(Json(Vec::<ShareListing>::new()));
    }

    let is_admin = state.is_admin_uid(uid);

    let shares = state.system.list_all_shares().map_err(|e| {
        AppError::internal(format!("Database error: {}", e))
    })?;

    let mut safe_shares = Vec::new();
    for s in shares {
        let ino = match &s.target {
            ShareTarget::Tree(ino) => *ino,
            ShareTarget::Chat(session_id) => {
                if !is_admin && s.created_by != uid {
                    continue;
                }
                let Ok(Some(session)) = state.ai_chat_store.get_session(session_id, s.created_by) else {
                    continue;
                };
                safe_shares.push(ShareListing::of(&s, true, ShareListingTarget::Chat { session_id: session.id, title: session.title }));
                continue;
            }
            &ShareTarget::Album(album_id) => {
            let album = match state.photo_store.get_album(album_id, s.created_by) {
                Ok(Some(album)) => album,
                _ => continue,
            };
            if !is_admin && s.created_by != uid {
                continue;
            }
            safe_shares.push(ShareListing::of(&s, true, ShareListingTarget::Album { photo_album_id: album_id, title: album.title.clone() }));
            continue;
            }
        };
        let inode = state.metadata.get_inode(ino).map_err(|e| {
            AppError::internal(format!("Database error: {}", e))
        })?;

        let inode = match inode {
            Some(i) => i,
            None => continue,
        };

        // This is "my share links": other people's tokens are never listed
        // (they act with their creator's rights). Shares on a file you can
        // manage are shown, token-less, in that file's own share list.
        if !is_admin && s.created_by != uid {
            continue;
        }

        safe_shares.push(ShareListing::of(&s, true, ShareListingTarget::Tree { inode_id: ino, inode_name: inode.name.clone() }));
    }

    Ok(Json(safe_shares))
}

/// `DELETE /shares/:id` takes either the token (its creator) or the opaque
/// handle the share lists hand to everyone else who may revoke it.
fn resolve_share_token_or_handle(
    state: &Arc<ApiState>,
    id: &str,
) -> Result<Option<crate::common::metadata::Share>, AppError> {
    let db_error = |e: Box<dyn std::error::Error + Send + Sync>| {
        AppError::internal(format!("Database error: {}", e))
    };
    if let Some(share) = state.system.get_share(id).map_err(db_error)? {
        return Ok(Some(share));
    }
    Ok(state.system.list_all_shares()
        .map_err(db_error)?
        .into_iter()
        .find(|share| crate::common::util::share_handle(&share.token) == id))
}

pub async fn delete_share(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
) -> Result<impl IntoResponse, AppError> {
    if !sharing_enabled(&state) {
        return Err(AppError::forbidden("Sharing is disabled by administrator".to_string()));
    }


    let is_admin = state.is_admin_uid(uid);

    let share = resolve_share_token_or_handle(&state, &token)?;

    if let Some(share) = share {
        let token = share.token.clone();
        // Must be admin or the creator of the share to delete it, or have write access to the inode
        let can_delete = match share.target {
            ShareTarget::Album(_) | ShareTarget::Chat(_) => is_admin || share.created_by == uid,
            ShareTarget::Tree(ino) => {
                let inode = state.metadata.get_inode(ino).unwrap_or(None);
                is_admin || share.created_by == uid || inode.is_some_and(|i| state.files.policy().may_write(&i, uid))
            }
        };

        if !can_delete {
            return Err(AppError::forbidden("Permission denied".to_string()));
        }

        state.system.delete_share(&token).map_err(|e| {
            AppError::internal(format!("Database error: {}", e))
        })?;
        state.share_streams.announce_changed();
    }

    Ok(StatusCode::NO_CONTENT)
}

// ------------------------------------------------------------------
// Public API (No Auth required, access based on Token and Password)
// ------------------------------------------------------------------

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

fn request_origin(headers: &axum::http::HeaderMap) -> String {
    let scheme = headers
        .get("x-forwarded-proto")
        .or_else(|| headers.get("X-Forwarded-Proto"))
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or("http");

    let host = headers
        .get("x-forwarded-host")
        .or_else(|| headers.get("X-Forwarded-Host"))
        .or_else(|| headers.get(axum::http::header::HOST))
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(',').next())
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or("127.0.0.1:3000");

    format!("{scheme}://{host}")
}

fn absolute_url(origin: &str, path: &str) -> String {
    if path.starts_with("http://") || path.starts_with("https://") {
        return path.to_string();
    }

    format!("{}{}", origin.trim_end_matches('/'), path)
}

fn share_kind_label(info: &PublicShareInfo, language: crate::common::language::Language) -> &'static str {
    let text = crate::api::page_text::page_text(language);
    if info.is_chat {
        return text.shared_chat;
    }
    if info.is_photo_album {
        return text.shared_photo_album;
    }
    match (info.allow_photo_mode, info.is_dir) {
        (true, true) => text.photo_gallery,
        (_, true) => text.shared_folder,
        (_, false) => text.shared_file,
    }
}

fn share_description(info: &PublicShareInfo, language: crate::common::language::Language) -> String {
    let name = info.name.trim();
    let label = share_kind_label(info, language);
    if name.is_empty() {
        label.to_string()
    } else {
        format!("{label}: {name}")
    }
}

fn share_title(info: &PublicShareInfo, instance_name: &str, language: crate::common::language::Language) -> String {
    let name = info.name.trim();
    let instance = instance_name.trim();
    match (!name.is_empty(), !instance.is_empty()) {
        (true, true) => format!("{name} | {instance}"),
        (true, false) => name.to_string(),
        (false, true) => instance.to_string(),
        (false, false) => crate::api::page_text::page_text(language).share.to_string(),
    }
}

fn share_og_image_url(origin: &str, info: &PublicShareInfo) -> String {
    if !info.has_password {
        if let Some(preview_url) = info
            .preview_url
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            return absolute_url(origin, preview_url);
        }
    }

    absolute_url(origin, "/api/v1/public/branding/icon-512x512.png")
}

fn replace_first_title_tag(html: &str, title: &str) -> String {
    let escaped_title = escape_html(title);
    if let Some(title_start) = html.find("<title>") {
        if let Some(title_end_rel) = html[title_start..].find("</title>") {
            let title_end = title_start + title_end_rel + "</title>".len();
            let mut updated = String::with_capacity(html.len() + escaped_title.len());
            updated.push_str(&html[..title_start]);
            updated.push_str("<title>");
            updated.push_str(&escaped_title);
            updated.push_str("</title>");
            updated.push_str(&html[title_end..]);
            return updated;
        }
    }

    if let Some(head_start) = html.find("<head>") {
        let insertion = format!("<title>{}</title>", escaped_title);
        let head_end = head_start + "<head>".len();
        let mut updated = String::with_capacity(html.len() + insertion.len());
        updated.push_str(&html[..head_end]);
        updated.push_str(&insertion);
        updated.push_str(&html[head_end..]);
        return updated;
    }

    html.to_string()
}

fn inject_into_head(html: &str, injection: &str) -> String {
    if let Some(head_end) = html.find("</head>") {
        let mut updated = String::with_capacity(html.len() + injection.len());
        updated.push_str(&html[..head_end]);
        updated.push_str(injection);
        updated.push_str(&html[head_end..]);
        return updated;
    }

    let mut updated = String::with_capacity(html.len() + injection.len());
    updated.push_str(html);
    updated.push_str(injection);
    updated
}

fn apply_html_lang(html: &str, language: crate::common::language::Language) -> String {
    let lang = language.tag();
    if html.contains("<html lang=") {
        return html.to_string();
    }

    html.replacen("<html>", &format!("<html lang=\"{lang}\">"), 1)
}

fn build_share_page_html(
    base_html: &str,
    language: crate::common::language::Language,
    instance_name: &str,
    title: &str,
    description: &str,
    canonical_url: &str,
    image_url: &str,
) -> String {
    let html = apply_html_lang(base_html, language);
    let html = replace_first_title_tag(&html, title);
    let locale = language.og_locale();

    let escaped_title = escape_html(title);
    let escaped_description = escape_html(description);
    let escaped_instance_name = escape_html(instance_name);
    let escaped_canonical_url = escape_html(canonical_url);
    let escaped_image_url = escape_html(image_url);
    let escaped_image_alt = escape_html(title);
    let meta = format!(
        r#"
    <meta name="description" content="{escaped_description}" />
    <link rel="canonical" href="{escaped_canonical_url}" />
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="{escaped_instance_name}" />
    <meta property="og:title" content="{escaped_title}" />
    <meta property="og:description" content="{escaped_description}" />
    <meta property="og:url" content="{escaped_canonical_url}" />
    <meta property="og:image" content="{escaped_image_url}" />
    <meta property="og:image:alt" content="{escaped_image_alt}" />
    <meta property="og:locale" content="{locale}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="{escaped_title}" />
    <meta name="twitter:description" content="{escaped_description}" />
    <meta name="twitter:image" content="{escaped_image_url}" />
"#
    );

    inject_into_head(&html, &meta)
}

/// The app's pages may run scripts from this server only, so a script injected
/// into the page does not run (spa-csp-2026-10-05.md). The value is the one in
/// deploy/content-security-policies.env, which the Caddyfile and the built
/// index.html take too (architecture-review-share-page-2026-10-17.md, AR-28).
pub(crate) fn spa_content_security_policy() -> &'static str {
    const POLICIES: &str = include_str!("../../../../deploy/content-security-policies.env");
    POLICIES
        .lines()
        .find_map(|line| line.strip_prefix("SPA_CONTENT_SECURITY_POLICY="))
        .map(|value| value.trim_matches('"'))
        .expect("deploy/content-security-policies.env defines SPA_CONTENT_SECURITY_POLICY")
}

/// The built app's index.html, which the /share page is made from: in the
/// site the setup publishes (`FS_FRONTEND_SITE_DIR`). It was looked for at
/// five paths, relative ones among them, and the setup linked `dist` into the
/// tree for it.
fn load_frontend_index_html() -> Result<String, std::io::Error> {
    let site = crate::common::env::env_path("FS_FRONTEND_SITE_DIR").ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::NotFound, "FS_FRONTEND_SITE_DIR is not set")
    })?;
    std::fs::read_to_string(site.join("index.html"))
}

/// What a share's page says of what it opens on.
fn build_public_share_info(
    state: &Arc<ApiState>,
    token: &str,
    share: &Share,
    root: &ShareNode,
) -> Result<PublicShareInfo, AppError> {
    let base = PublicShareInfo {
        name: String::new(),
        is_dir: true,
        size: 0,
        mtime: 0,
        file_uuid: None,
        preview_url: None,
        has_password: share.password_hash.is_some(),
        expires_at: share.expires_at,
        mime_type: None,
        allow_write: share.allow_write,
        allow_photo_mode: share.allow_photo_mode,
        is_photo_album: false,
        is_chat: false,
        password_verified: true,
    };
    Ok(match root {
        ShareNode::Chat(chat) => PublicShareInfo {
            name: chat.title.clone(),
            is_dir: false,
            mtime: chat.updated_at.max(0) as u64,
            allow_write: false,
            allow_photo_mode: false,
            is_chat: true,
            ..base
        },
        ShareNode::Album(album) => PublicShareInfo {
            name: album.title.clone(),
            size: album_share_total_size(state, album.owner, album.id)?,
            mtime: album.updated_at.max(0) as u64,
            is_photo_album: true,
            ..base
        },
        ShareNode::Inode(inode) => {
            let is_dir = inode.kind == crate::common::inode::FileKind::Directory;
            PublicShareInfo {
                name: inode.name.clone(),
                is_dir,
                size: inode.size,
                mtime: inode
                    .mtime
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_secs(),
                file_uuid: Some(inode.file_uuid.clone()),
                preview_url: (!is_dir).then(|| public_share_preview_url(token, &inode.file_uuid)),
                mime_type: (!is_dir).then(|| crate::common::media_types::content_type_for_name(&inode.name)),
                ..base
            }
        }
    })
}

/// The info a caller may see before/after proving the share password.
///
/// A password-protected share used to hand out name / size / mtime /
/// `file_uuid` / MIME / preview URL to anyone holding the link — and
/// `serve_public_share_page` put them into OGP tags, so pasting the link into
/// a chat app leaked them to its crawler. Until the password
/// cookie checks out only the fields the lock screen needs survive: what kind
/// of thing it is, that it is locked, and until when.
fn public_share_info_for_request(
    state: &Arc<ApiState>,
    token: &str,
    share: &Share,
    root: &ShareNode,
    headers: Option<&axum::http::HeaderMap>,
) -> Result<PublicShareInfo, AppError> {
    let verified = match headers {
        Some(headers) => ensure_share_cookie(share, headers).is_ok(),
        None => share.password_hash.is_none(),
    };
    let info = build_public_share_info(state, token, share, root)?;
    Ok(if verified {
        info
    } else {
        redact_public_share_info(info)
    })
}

fn redact_public_share_info(info: PublicShareInfo) -> PublicShareInfo {
    PublicShareInfo {
        name: String::new(),
        is_dir: info.is_dir,
        size: 0,
        mtime: 0,
        file_uuid: None,
        preview_url: None,
        has_password: info.has_password,
        expires_at: info.expires_at,
        mime_type: None,
        allow_write: false,
        allow_photo_mode: false,
        is_photo_album: info.is_photo_album,
        is_chat: info.is_chat,
        password_verified: false,
    }
}

fn is_share_valid(share: &Share) -> Result<(), AppError> {
    if crate::api::util::is_expired(share.expires_at) {
        return Err(AppError::new(StatusCode::GONE, "Share link has expired".to_string()));
    }
    Ok(())
}

/// The share's lock (`api::link_gate`).
fn share_gate<'a>(share: &'a Share) -> crate::api::link_gate::LinkGate<'a> {
    crate::api::link_gate::LinkGate::new(crate::api::link_gate::LinkScope::Share, &share.token, share.password_hash.as_deref())
}

fn ensure_share_cookie(
    share: &Share,
    headers: &axum::http::HeaderMap,
) -> Result<(), AppError> {
    share_gate(share).require_unlocked(headers)
}

pub(crate) fn load_public_share_record(
    state: &Arc<ApiState>,
    token: &str,
    headers: Option<&axum::http::HeaderMap>,
) -> Result<Share, AppError> {
    if !sharing_enabled(state) {
        return Err(AppError::not_found("Share not found".to_string()));
    }

    let share = state.system.get_share(token)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("Share not found".to_string()))?;
    // The heavy-read gate counts the share by this token, the one it is
    // stored under, not by how the path spelled it (SE-68).
    crate::common::heavy_read::settle_share(&share.token);
    // A link acts as the account that made it. One whose creator the identity
    // provider no longer has is not served, whatever it was set to allow
    // (security-review-2026-10-10.md SD-43).
    if state.directory.account_is_gone(share.created_by) {
        return Err(AppError::not_found("Share not found".to_string()));
    }
    is_share_valid(&share)?;

    if let Some(headers) = headers {
        ensure_share_cookie(&share, headers)?;
    }

    Ok(share)
}

fn unique_album_child_name(
    children: &std::collections::BTreeMap<String, u64>,
    filename: &str,
    asset_id: i64,
) -> String {
    if !children.contains_key(filename) {
        return filename.to_string();
    }
    let path = std::path::Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or(filename);
    let extension = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| format!(".{value}"))
        .unwrap_or_default();
    let candidate = format!("{stem} ({asset_id}){extension}");
    if !children.contains_key(&candidate) {
        return candidate;
    }

    let mut suffix = 2_u32;
    loop {
        let candidate = format!("{stem} ({asset_id}-{suffix}){extension}");
        if !children.contains_key(&candidate) {
            return candidate;
        }
        suffix = suffix.saturating_add(1);
    }
}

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

/// The photos of an album share that its owner may see, as a directory
/// listing would name them: `(name, inode)`, in the album's order, with the
/// names made unique. One query (the owner's index rules and visibility are
/// in its SQL), then names in memory; it used to read each photo's row,
/// inode, ACL and index rules in turn on every request (SD-14).
fn album_share_entries(
    state: &Arc<ApiState>,
    owner_uid: u32,
    album_id: i64,
) -> Result<Vec<(String, u64)>, AppError> {
    let gate = album_share_gate(state, owner_uid, album_id);
    let rows = state
        .photo_store
        .album_share_rows(album_id, &gate)
        .map_err(|e| AppError::internal(e.to_string()))?;
    let mut names: std::collections::BTreeMap<String, u64> = std::collections::BTreeMap::new();
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        let child_name = unique_album_child_name(&names, &row.filename, row.asset_id);
        names.insert(child_name.clone(), row.ino);
        out.push((child_name, row.ino));
    }
    Ok(out)
}

/// What `owner_uid` may see of an album, as SQL (`asset_gate` with the album
/// as its scope).
fn album_share_gate(
    state: &Arc<ApiState>,
    owner_uid: u32,
    album_id: i64,
) -> crate::stores::photo_store::AssetGate {
    crate::services::photo_visibility::asset_gate(state, owner_uid, CatalogScope::Album { album_id, owner_uid })
}

/// The sum of the sizes of an album share's photos: one aggregate query.
fn album_share_total_size(
    state: &Arc<ApiState>,
    owner_uid: u32,
    album_id: i64,
) -> Result<u64, AppError> {
    let gate = album_share_gate(state, owner_uid, album_id);
    state
        .photo_store
        .album_share_total_size(&gate)
        .map_err(|e| AppError::internal(e.to_string()))
}

/// The entries of a folder of a share: a folder's in the tree, an album's
/// from the photo store.
pub(crate) fn share_children(
    state: &Arc<ApiState>,
    folder: &ShareNode,
) -> Result<Vec<(String, u64)>, AppError> {
    let inode = match folder {
        ShareNode::Album(album) => return album_share_entries(state, album.owner, album.id),
        ShareNode::Inode(inode) => inode,
        ShareNode::Chat(_) => return Ok(Vec::new()),
    };
    Ok(state
        .metadata
        .readdir(inode.id)
        .map_err(|e| AppError::internal(e.to_string()))?
        .into_iter()
        .map(|entry| (entry.name, entry.ino))
        .collect())
}

/// Run a scan of a share's directory (`work`) on a blocking thread rather
/// than on an async worker. An album's scan (a listing with one inode read
/// per photo, a ZIP's entries) is also one of the few heavy reads at a time,
/// the slot held by the thread that scans (`gated`; SD-14).
pub(crate) async fn scan_share<T: Send + 'static>(
    gated: bool,
    work: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    let slot = if gated {
        match crate::common::heavy_read::enter().await {
            Some(slot) => Some(slot),
            None => {
                return Err(AppError::new(StatusCode::SERVICE_UNAVAILABLE, "Too many large reads at once; try again shortly".to_string()))
            }
        }
    } else {
        None
    };
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        work()
    })
    .await
    .map_err(|e| AppError::internal(e.to_string()))?
}

fn share_lookup(
    state: &Arc<ApiState>,
    folder: &ShareNode,
    name: &str,
) -> Result<Option<u64>, AppError> {
    let inode = match folder {
        ShareNode::Album(_) => {
            return Ok(share_children(state, folder)?
                .into_iter()
                .find(|(child_name, _)| child_name == name)
                .map(|(_, ino)| ino))
        }
        ShareNode::Inode(inode) => inode,
        ShareNode::Chat(_) => return Ok(None),
    };
    state
        .metadata
        .lookup(inode.id, name)
        .map_err(|e| AppError::internal(e.to_string()))
}

/// The album `share` was made on, as its creator has it.
fn load_shared_album(
    state: &Arc<ApiState>,
    share: &Share,
    album_id: i64,
) -> Result<Arc<SharedAlbum>, AppError> {
    let album = state
        .photo_store
        .get_album(album_id, share.created_by)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("Photo album not found".to_string()))?;
    Ok(Arc::new(SharedAlbum {
        id: album.id,
        owner: share.created_by,
        title: album.title,
        updated_at: album.updated_at,
    }))
}

/// A share by its token, and what it opens on. `headers` carries the
/// browser cookies for the password check; `None` only for a caller that
/// authorised the request otherwise.
pub(crate) fn load_public_share(
    state: &Arc<ApiState>,
    token: &str,
    headers: Option<&axum::http::HeaderMap>,
) -> Result<(Share, ShareNode), AppError> {
    let share = load_public_share_record(state, token, headers)?;
    let root_ino = match &share.target {
        &ShareTarget::Album(album_id) => {
            let album = load_shared_album(state, &share, album_id)?;
            return Ok((share, ShareNode::Album(album)));
        }
        ShareTarget::Chat(session_id) => {
            // The creator's conversation, while it is still theirs.
            let session = state
                .ai_chat_store
                .get_session(session_id, share.created_by)
                .map_err(|e| AppError::internal(e.to_string()))?
                .ok_or(AppError::not_found("Share not found".to_string()))?;
            let chat = SharedChat {
                session_id: session.id,
                owner: share.created_by,
                title: session.title,
                updated_at: session.updated_at,
            };
            return Ok((share, ShareNode::Chat(Arc::new(chat))));
        }
        &ShareTarget::Tree(ino) => ino,
    };
    let root_inode = state
        .metadata
        .get_inode(root_ino)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("Target file not found or deleted".to_string()))?;

    // A root that lost its last name (unlinked while a handle is open, or
    // waiting in the removal queue) is gone: it is nowhere in the tree to
    // be walked from, and its path is nothing, not `/`
    // (security-review-2026-10-12.md SE-24).
    if share_root_path(state, root_inode.id)?.is_none() {
        return Err(AppError::not_found("Target file not found or deleted".to_string()));
    }

    let root_inode = Arc::new(crate::api::files::inode_for_response(
        state.as_ref(),
        &root_inode,
        share.created_by,
    ));

    if !crate::services::access::check_visible(state, &root_inode, share.created_by) {
        return Err(AppError::not_found("Share not found".to_string()));
    }

    Ok((share, ShareNode::Inode(root_inode)))
}

/// The path of a share's root inode: `/` for the root folder, `None` for an
/// inode with no name in the tree. `util::get_full_path` answers `/` for
/// both, which is right for a label and wrong for a confinement.
fn share_root_path(
    state: &Arc<ApiState>,
    ino: u64,
) -> Result<Option<String>, AppError> {
    state
        .metadata
        .get_path(ino)
        .map_err(|e| AppError::internal(e.to_string()))
}

/// What a `path` below the share root names.
fn resolve_shared_path(
    state: &Arc<ApiState>,
    root: &ShareNode,
    query_path: Option<&String>,
    uid: u32,
) -> Result<ShareNode, AppError> {
    walk_shared_path(state, root, query_path, uid).map(|(_, target)| target)
}

/// The inode a `path` below the share root names: not the album of an album
/// share.
fn resolve_shared_inode(
    state: &Arc<ApiState>,
    root: &ShareNode,
    query_path: Option<&String>,
    uid: u32,
) -> Result<Arc<crate::common::inode::Inode>, AppError> {
    resolve_shared_path(state, root, query_path, uid)?.into_inode()
}

/// The folder a walk found an entry in, and the name it used there.
type WalkedName = (ShareNode, String);

/// The inode a `path` below the share root names, and the folder and name the
/// walk found it by (`None` for the root itself).
///
/// The target is returned as the store read it, which for a file with more
/// than one name is its first name, not the one the walk used (`load_inodes`
/// orders by parent and name). What an endpoint that changes a name needs is
/// [`named_by_the_walk`] of this pair.
fn walk_shared_path(
    state: &Arc<ApiState>,
    root: &ShareNode,
    query_path: Option<&String>,
    uid: u32,
) -> Result<(Option<WalkedName>, ShareNode), AppError> {
    let mut parent: Option<WalkedName> = None;
    let mut current = root.clone();
    if let Some(req_path) = query_path {
        for part in req_path.split('/') {
            if part.is_empty() {
                continue;
            }
            if part == "." || part == ".." {
                return Err(AppError::bad_request("Invalid path".to_string()));
            }
            if !current.is_dir() {
                return Err(AppError::bad_request("Cannot navigate into a file".to_string()));
            }
            let child_ino = share_lookup(state, &current, part)?.ok_or(AppError::not_found(format!("Path part not found: {}", part)))?;
            let child = state
                .metadata
                .get_inode(child_ino)
                .map_err(|e| AppError::internal(e.to_string()))?
                .ok_or(AppError::not_found("File not found".to_string()))?;
            if !crate::services::access::check_visible(state, &child, uid) {
                return Err(AppError::not_found("File not found".to_string()));
            }
            parent = Some((current, part.to_string()));
            current = ShareNode::Inode(child);
        }
    }

    Ok((parent, current))
}

/// `target` under the name the walk reached it by: a copy whose `parent_id`
/// and `name` are `parent`'s id and `name` (SE-2).
///
/// An inode with hard links has a name in each of several folders, and the
/// store keeps only the first (`parent_id` / `name`, ordered by folder number
/// and name). The walk proved the name it used lies in the share; the first
/// name may be in the owner's tree outside it. A delete or a rename that went
/// by the first name took out, or renamed, a name the share does not cover,
/// and the next delete of the name inside then took the file and its content.
/// An album is no folder of the tree, so it leaves the inode as it was.
fn named_by_the_walk(
    (parent, name): &WalkedName,
    target: &crate::common::inode::Inode,
) -> crate::common::inode::Inode {
    let mut named = target.clone();
    if let ShareNode::Inode(parent) = parent {
        named.parent_id = parent.id;
        named.name = name.clone();
    }
    named
}

/// Whether `candidate` is the share root or lives under it, with every step of
/// the way visible to the share's owner.
///
/// Two shapes, because an album's photos have their real parents elsewhere
/// in the tree: the chain walk would never reach the album, so a photo is
/// matched against its items instead.
fn ensure_under_share_root(
    state: &Arc<ApiState>,
    root: &ShareNode,
    candidate: &Arc<crate::common::inode::Inode>,
    uid: u32,
) -> Result<(), AppError> {
    let missing = || AppError::not_found("File not found".to_string());

    // Only an album is matched against its items. A folder share read its
    // whole root for every `?uuid=` request first, before the walk up that
    // decides it (security-review-fixes-2026-10-06.md SR-58).
    let root_inode = match root {
        ShareNode::Inode(inode) => inode,
        // A file the conversation showed (its messages' `presented_files`
        // and `sources`, a card's `uploaded`), as its owner sees it now: a
        // file they lost the sight of is not served (chat-share-link-2026-11-22.md).
        // A folder it showed is its name in the message only: through it the
        // download's ZIP and the walks would reach every file below.
        ShareNode::Chat(chat) => {
            if candidate.kind == crate::common::inode::FileKind::Directory {
                return Err(missing());
            }
            let shown = state
                .ai_chat_store
                .session_shows_file(&chat.session_id, &candidate.file_uuid)
                .map_err(|e| AppError::internal(e.to_string()))?;
            if shown && crate::services::access::check_visible(state, candidate, uid) {
                return Ok(());
            }
            return Err(missing());
        }
        ShareNode::Album(album) => {
            // One lookup in the album's items, then the owner's view of that
            // one photo: not the whole album's listing on every request
            // (SD-14).
            let listed = state
                .photo_store
                .album_has_asset(album.id, album.owner, candidate.id as i64)
                .map_err(|e| AppError::internal(e.to_string()))?;
            let in_index = state
                .photo_store
                .get_asset(candidate.id as i64)
                .map_err(|e| AppError::internal(e.to_string()))?
                .is_some_and(|asset| {
                    state
                        .photo_store
                        .asset_index_visible_for_user(uid, &asset)
                        .unwrap_or(true)
                });
            if listed && in_index && crate::services::access::check_visible(state, candidate, uid) {
                return Ok(());
            }
            return Err(missing());
        }
    };

    let by_parents = (|| {
        let mut current_inode = candidate.clone();
        loop {
            if !crate::services::access::check_visible(state, &current_inode, uid) {
                return Err(missing());
            }

            if current_inode.id == root_inode.id {
                return Ok(());
            }

            if current_inode.parent_id == 0 || current_inode.parent_id == current_inode.id {
                return Err(missing());
            }

            current_inode = state
                .metadata
                .get_inode(current_inode.parent_id)
                .map_err(|e| AppError::internal(e.to_string()))?
                .ok_or_else(missing)?;
        }
    })();
    // A hard-linked file has a parent for its first name only: with that one
    // outside the share, the walk up never meets the root. Its other names
    // are looked at too, and the file is in the share when one of them is
    // below the root and each folder down to it is visible to the creator.
    if by_parents.is_err() && candidate.kind == crate::common::inode::FileKind::File {
        if let Some(path) = state.metadata.get_path_below(candidate.id, root_inode.id).map_err(|e| AppError::internal(e.to_string()))? {
            if name_below_is_visible(state, root_inode, &path, candidate.id, uid)? {
                return Ok(());
            }
        }
    }
    by_parents
}

/// Whether the first name of `inode` (the parent the store keeps for it) is
/// below the share's `root`: the walk up its parents meets the root.
fn first_name_is_below(
    state: &Arc<ApiState>,
    root: &Arc<crate::common::inode::Inode>,
    inode: &Arc<crate::common::inode::Inode>,
) -> Result<bool, AppError> {
    let mut current = inode.clone();
    for _ in 0..=crate::common::names::MAX_PATH_BYTES {
        if current.id == root.id {
            return Ok(true);
        }
        if current.parent_id == 0 || current.parent_id == current.id {
            return Ok(false);
        }
        current = match state.metadata.get_inode(current.parent_id).map_err(|e| AppError::internal(e.to_string()))? {
            Some(parent) => parent,
            None => return Ok(false),
        };
    }
    Ok(false)
}

/// Whether `path` (a name below `root`, `a/b/file`) leads to the file `ino`
/// through folders the creator `uid` may see, root and file included.
fn name_below_is_visible(
    state: &Arc<ApiState>,
    root: &Arc<crate::common::inode::Inode>,
    path: &str,
    ino: u64,
    uid: u32,
) -> Result<bool, AppError> {
    let internal = |e: Box<dyn std::error::Error + Send + Sync>| AppError::internal(e.to_string());
    let mut current = root.clone();
    if !crate::services::access::check_visible(state, &current, uid) {
        return Ok(false);
    }
    for segment in path.split('/').filter(|segment| !segment.is_empty()) {
        let Some(child) = state.metadata.lookup(current.id, segment).map_err(internal)? else {
            return Ok(false);
        };
        let Some(inode) = state.metadata.get_inode(child).map_err(internal)? else {
            return Ok(false);
        };
        if !crate::services::access::check_visible(state, &inode, uid) {
            return Ok(false);
        }
        current = inode;
    }
    Ok(current.id == ino)
}

/// The name a file is shown by through a share: its last name below the
/// share's root, not the first name the store keeps, which a hard link may
/// have in a folder outside the share (open-research-priority-fixes-2026-10-26.md).
/// The root itself is shown by its own name.
pub(crate) fn share_shown_name(
    state: &Arc<ApiState>,
    root: &ShareNode,
    inode: &Arc<crate::common::inode::Inode>,
) -> Result<String, AppError> {
    let relative = share_relative_path(state, root, inode)?;
    Ok(relative.rsplit('/').next().unwrap_or(&relative).to_string())
}

pub(crate) fn resolve_shared_inode_by_uuid(
    state: &Arc<ApiState>,
    root: &ShareNode,
    query_uuid: &str,
    uid: u32,
) -> Result<Arc<crate::common::inode::Inode>, AppError> {
    let candidate = state
        .metadata
        .get_inode_by_uuid(query_uuid)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("File not found".to_string()))?;

    ensure_under_share_root(state, root, &candidate, uid)?;
    Ok(candidate)
}

/// A reference written inside a shared file (`tex/body.png` in a PMX,
/// `images/a.png` in a markdown file), resolved against the directory holding
/// that file.
///
/// The base is the file rather than the share root because a viewer knows the
/// uuid it was handed and not its path below the root - `?path=` alone cannot
/// serve a model in a subfolder. A file share is refused: it says "this one
/// file", and resolving from its parent would hand out the neighbours.
///
/// `..` is allowed (OBJ/MTL and PMX write it), but the walk keeps the folders
/// it is in as a stack that starts at the share root, and a `..` at the root
/// has nowhere to go. The walk never reads a folder the share does not cover,
/// and every way it can fail - a name that is not there, a name the owner
/// cannot see, a file entered as if it were a folder, a step above the root -
/// is the same 404. Held only to a check on the result, the status code of a
/// walk that went out and came back told a visitor which names exist in the
/// owner's folders, and whether each is a file (SE-36). An album share is one
/// folder whose entries are its photos, so its walk starts there and not in
/// the photo's real folder.
pub(crate) fn resolve_shared_relative(
    state: &Arc<ApiState>,
    root: &ShareNode,
    query_uuid: &str,
    relative: &str,
    uid: u32,
) -> Result<Arc<crate::common::inode::Inode>, AppError> {
    let missing = || AppError::not_found("File not found".to_string());
    let internal = |e: Box<dyn std::error::Error + Send + Sync>| AppError::internal(e.to_string());
    if !root.is_dir() {
        return Err(AppError::bad_request("Share is a single file".to_string()));
    }
    // The shape of the reference says nothing about the tree, so its refusals
    // may stay 400.
    let steps = crate::api::files::relative_steps(relative)?;

    let base = resolve_shared_inode_by_uuid(state, root, query_uuid, uid)?;

    // The folders from the share root down to the one the base is in.
    let mut folders: Vec<ShareNode> = Vec::new();
    if let ShareNode::Inode(root_inode) = root {
        let mut folder = if base.kind == crate::common::inode::FileKind::Directory {
            base.clone()
        } else {
            state
                .metadata
                .get_inode(base.parent_id)
                .map_err(internal)?
                .ok_or_else(missing)?
        };
        while folder.id != root_inode.id {
            let parent_id = folder.parent_id;
            folders.push(ShareNode::Inode(folder));
            if parent_id == 0 || folders.len() > crate::common::names::MAX_PATH_BYTES {
                return Err(missing());
            }
            folder = state
                .metadata
                .get_inode(parent_id)
                .map_err(internal)?
                .ok_or_else(missing)?;
        }
        folders.reverse();
    }
    folders.insert(0, root.clone());

    let visible = |inode: &crate::common::inode::Inode| crate::services::access::check_visible(state, inode, uid);
    let mut current = folders.last().cloned().ok_or_else(missing)?;
    let last = steps.len() - 1;
    for (n, part) in steps.into_iter().enumerate() {
        if part == ".." {
            // The share root is the floor.
            if folders.len() <= 1 {
                return Err(missing());
            }
            folders.pop();
            current = folders.last().cloned().ok_or_else(missing)?;
            continue;
        }
        let child_ino = share_lookup(state, &current, part)?.ok_or_else(missing)?;
        let child = state
            .metadata
            .get_inode(child_ino)
            .map_err(internal)?
            .ok_or_else(missing)?;
        if !visible(&child) {
            return Err(missing());
        }
        let child = ShareNode::Inode(child);
        if child.is_dir() {
            folders.push(child.clone());
        } else if n != last {
            return Err(missing());
        }
        current = child;
    }

    // A walk that ends on the album (`a/..`) names no file.
    let current = current.into_inode().map_err(|_| missing())?;
    // The walk is by names below the root; this is the first name of the
    // result, which a request that changes a name (resolve_named_entry) acts
    // on, so it has to be inside the share as well.
    ensure_under_share_root(state, root, &current, uid)?;
    Ok(current)
}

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
                ShareNode::Chat(_) => return Err(AppError::not_found("File not found".to_string()).into()),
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

/// A folder filter that no stored path is at or below.
const NO_SUCH_FOLDER: &str = "/\0";

/// The scope of a share's root. A root whose path cannot be read has no
/// scope at all: `/` here means the creator's whole library, so it is the
/// answer for the root folder only, never for "no path" and never a guess
/// from the inode's own name (SE-24).
fn share_photo_scope_for_inode(
    state: &Arc<ApiState>,
    inode: &crate::common::inode::Inode,
) -> Result<SharePhotoScope, AppError> {
    let virtual_path = share_root_path(state, inode.id)?.ok_or(AppError::not_found("Target file not found or deleted".to_string()))?;
    Ok(SharePhotoScope::Directory { virtual_path })
}

pub async fn get_public_share_info(
    State(state): State<Arc<ApiState>>,
    headers: axum::http::HeaderMap,
    Path(token): Path<String>,
) -> Result<impl IntoResponse, AppError> {
    // Loaded without the cookie check so the lock screen can render, then
    // redacted unless the cookie proves the password.
    let (share, root) = load_public_share(&state, &token, None)?;
    Ok(Json(public_share_info_for_request(&state, &token, &share, &root, Some(&headers))?))
}

pub async fn serve_public_share_page(
    State(state): State<Arc<ApiState>>,
    headers: axum::http::HeaderMap,
    Path(path): Path<String>,
) -> impl IntoResponse {
    let token = path
        .split('/')
        .find(|segment| !segment.is_empty())
        .unwrap_or("");
    if token.is_empty() {
        return AppError::from(StatusCode::NOT_FOUND).into_response();
    }

    let info = match load_public_share(&state, token, None)
        .and_then(|(share, root)| public_share_info_for_request(&state, token, &share, &root, Some(&headers)))
    {
        Ok(info) => info,
        Err(error) => return error.into_response(),
    };

    let app_config = state.settings.current();
    let instance_name = app_config.instance_name.trim().to_string();
    let language = crate::common::language::Language::of_request(&headers, app_config.default_language);
    let origin = request_origin(&headers);
    let title = share_title(&info, &instance_name, language);
    let description = share_description(&info, language);
    let canonical_url = format!("{}/share/{}", origin.trim_end_matches('/'), token);
    let image_url = share_og_image_url(&origin, &info);

    let base_html = match load_frontend_index_html() {
        Ok(html) => html,
        Err(err) => {
            tracing::error!(error = %err, "failed to load the frontend index.html for a shared page");
            return AppError::new(StatusCode::SERVICE_UNAVAILABLE, "Frontend assets are not built")
                .into_response();
        }
    };

    let html = build_share_page_html(
        &base_html,
        language,
        &instance_name,
        &title,
        &description,
        &canonical_url,
        &image_url,
    );

    axum::response::Response::builder()
        .status(StatusCode::OK)
        .header(axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8")
        .header(
            axum::http::header::CONTENT_SECURITY_POLICY,
            spa_content_security_policy(),
        )
        .body(axum::body::Body::from(html))
        .unwrap()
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

/// Shares one user may keep on one file, folder or album, and in all
/// (security-review-2026-10-10.md SD-30: a share could be made again and
/// again with a new expiry, and each one is one more Argon2 check on every
/// later request to make the same share).
const MAX_OWN_SHARES_PER_TARGET: usize = 100;
const MAX_SHARES_PER_USER: usize = 5000;

pub(crate) fn ensure_share_quota(
    state: &Arc<ApiState>,
    uid: u32,
    own_on_target: usize,
) -> Result<(), AppError> {
    let too_many = |what: &str| {
        AppError::new(StatusCode::TOO_MANY_REQUESTS, format!("Too many shares {what}; delete some first"))
    };
    if own_on_target >= MAX_OWN_SHARES_PER_TARGET {
        return Err(too_many("on this item"));
    }
    match state.system.count_shares_created_by(uid) {
        Ok(count) if count >= MAX_SHARES_PER_USER => Err(too_many("by this user")),
        Ok(_) => Ok(()),
        Err(error) => Err(AppError::internal(format!("Database error: {error}"))),
    }
}

/// The hash of the password a new share asks for (none for none), made on a
/// blocking thread.
pub(crate) async fn hash_requested_password(
    requested: Option<String>,
) -> Result<Option<String>, AppError> {
    let Some(password) = requested else {
        return Ok(None);
    };
    crate::common::util::hash_password_blocking(password)
        .await
        .map(Some)
        .ok_or(AppError::internal("Could not hash the password".to_string()))
}

/// Which of the caller's own shares of a target a request for the same
/// settings can take back. The cheap parts (`same_settings`, whether there
/// is a password at all) decide first; the password is checked, with one
/// Argon2 run each on a blocking thread, only against what is left
/// (SD-30, SD-77).
pub(crate) async fn find_reusable_share(
    mine: &[Share],
    same_settings: impl Fn(&Share) -> bool,
    requested_password: Option<&str>,
) -> Option<Share> {
    let candidates: Vec<&Share> = mine
        .iter()
        .filter(|share| same_settings(share))
        .filter(|share| share.password_hash.is_some() == requested_password.is_some())
        .collect();
    let Some(password) = requested_password else {
        return candidates.first().map(|share| (*share).clone());
    };
    let hashes: Vec<String> = candidates
        .iter()
        .filter_map(|share| share.password_hash.clone())
        .collect();
    let index =
        crate::common::util::find_matching_password_blocking(password.to_string(), hashes).await?;
    candidates.get(index).map(|share| (*share).clone())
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

/// What a share with a password answers depends on the unlock cookie: the real
/// info or a redacted one, the body or a 401, a WOPI token or a 401 (SE-25).
/// The URL names no cookie, so a cache in front that keys on it could keep the
/// unlocked answer for a visitor who holds the link only. Every answer for such
/// a share says `private, no-store` and `Vary: Cookie`; so does one with an
/// expiry, which a copy kept by a cache in front would outlive (as
/// `published_file_builder` does for a page). One for a share with neither
/// keeps what the handler set, or the router's default (SE-26). The share is found by the path as the handler decodes it, so a
/// token spelled with `%` signs is the same share here.
pub(crate) async fn keep_password_share_out_of_caches(
    State(state): State<Arc<ApiState>>,
    params: Option<Path<std::collections::HashMap<String, String>>>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let token = params.and_then(|Path(params)| match params.get("token") {
        Some(token) => Some(token.clone()),
        // `/share/*path`: the token is the first segment, as serve_public_share_page reads it.
        None => params
            .get("path")
            .and_then(|path| path.split('/').find(|segment| !segment.is_empty()))
            .map(str::to_string),
    });
    let mut response = next.run(request).await;
    let locked = token
        .and_then(|token| state.system.get_share(&token).ok().flatten())
        .is_some_and(|share| share.password_hash.is_some() || share.expires_at.is_some());
    if locked {
        let headers = response.headers_mut();
        headers.insert(
            axum::http::header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static("private, no-store"),
        );
        headers.append(axum::http::header::VARY, axum::http::HeaderValue::from_static("Cookie"));
    }
    response
}

/// A change to a share comes from this site's own pages. The cookie is
/// SameSite=Lax, so a page on another origin of the same site (another port,
/// a sibling host) had the browser attach it, and a multipart upload needs no
/// CORS preflight: such a page could upload into a password-protected share
/// through a visitor who had unlocked it (security-review-2026-10-07.md
/// SC-41). auth_middleware does the same for the session cookie (SR-87); these
/// routes are outside it.
///
/// Every change is held to it, whether or not it carries the share's cookie.
/// It used to look for the cookie by the name in the path, which is the path
/// as it was sent: a token with a letter written as `%61` found no cookie
/// there, while the handler (which decodes it) found the share and its
/// cookie (SD-53). A request without an `Origin` is no page's (the rule of
/// [`crate::api::util::request_is_from_this_site`]), so scripts and the apps'
/// own clients are not held back.
async fn refuse_cross_site_share_change(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::http::Method;
    let changes = !matches!(*request.method(), Method::GET | Method::HEAD | Method::OPTIONS);
    if changes && !crate::api::util::request_is_from_this_site(request.headers()) {
        tracing::warn!(
            source = "API",
            method = %request.method(),
            origin = ?request.headers().get(axum::http::header::ORIGIN),
            sec_fetch_site = ?request.headers().get("sec-fetch-site"),
            "refused a change to a share from another origin"
        );
        return AppError::forbidden("Cross-origin request refused").into_response();
    }
    next.run(request).await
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

fn ensure_share_writable_dir(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
    uuid: Option<&String>,
    path: Option<&String>,
) -> Result<(Share, Arc<crate::common::inode::Inode>, ScopedShare), AppError> {
    let (share, root) = load_public_share(state, token, Some(headers))?;
    if !share.allow_write {
        return Err(AppError::forbidden("Share is read-only".to_string()));
    }
    if !root.is_dir() {
        return Err(AppError::bad_request("Writable shares require a directory".to_string()));
    }
    let (node, scope) = share_scope::resolve_inode(state, &root, share.created_by, uuid, path)?;
    // An album share is never writable (`create_photo_album_share`).
    let ShareNode::Inode(inode) = node else {
        return Err(AppError::forbidden("Share is read-only".to_string()));
    };
    if inode.kind != crate::common::inode::FileKind::Directory {
        return Err(AppError::bad_request("Target is not a directory".to_string()));
    }
    if !crate::services::access::check_writable(state, &inode, share.created_by) {
        return Err(AppError::forbidden("Write access denied".to_string()));
    }
    Ok((share, inode, scope))
}

fn ensure_safe_child_name(name: &str) -> Result<(), AppError> {
    crate::common::names::validate_component_name(name).map_err(AppError::bad_request)
}

pub async fn create_public_share_directory(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<PublicCreateDirectoryRequest>,
) -> Result<impl IntoResponse, AppError> {
    ensure_safe_child_name(&payload.name)?;
    let (share, parent, scope) = ensure_share_writable_dir(
        &state,
        &token,
        &headers,
        payload.parent_uuid.as_ref(),
        payload.path.as_ref(),
    )?;
    // A folder is one of the share's entries, as a file is: it counts
    // against the share's file allowance (and is given back if it is not
    // made), and the disk's floor holds it too (SC-40; SD-12 - the folders
    // had neither).
    let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();
    crate::common::disk_floor::DiskFloor::enter(0)?;
    match state.share_uploads.reserve(&share.token, 0, limits) {
        Ok(true) => {}
        Ok(false) => return Err(share_upload_quota_spent()),
        Err(e) => return Err(AppError::internal(e.to_string())),
    }
    let visitor = crate::fsops::OpCtx::new(
        crate::fsops::Actor::ShareVisitor { creator: scope.owner_uid(), token: share.token.clone() },
        crate::fsops::Source::Share,
    );
    let response = crate::api::files::create_directory_as(
        &state,
        &visitor,
        crate::api::files::CreateDirectoryRequest {
            parent_id: parent.id,
            name: payload.name,
            overwrite: payload.overwrite,
        },
    )
    .await;
    if !response.status().is_success() {
        if let Err(error) = state.share_uploads.release(&share.token, 0) {
            tracing::warn!(source = "API", %error, "could not give back a share's upload allowance");
        }
    }
    Ok(response)
}

pub async fn delete_public_share_path(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    let (share, root) = load_public_share(&state, &token, Some(&headers))?;
    if !share.allow_write {
        return Err(AppError::forbidden("Share is read-only".to_string()));
    }
    // The name the walk went through is the one taken out, not the first name
    // the store keeps for the file (SE-2).
    let (entry, scope) = share_scope::resolve_named_entry(
        &state,
        &root,
        share.created_by,
        query.get("uuid"),
        query.get("path"),
    )?;
    if Some(entry.target.id) == share.tree_root() || entry.parent.is_none() {
        return Err(AppError::bad_request("Cannot delete shared root".to_string()));
    }
    let visitor = crate::fsops::OpCtx::new(
        crate::fsops::Actor::ShareVisitor { creator: scope.owner_uid(), token: share.token.clone() },
        crate::fsops::Source::Share,
    );
    Ok(crate::api::files::delete_named_inode(&state, &visitor, &entry.target).await)
}

pub async fn rename_public_share_path(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<PublicRenameRequest>,
) -> Result<impl IntoResponse, AppError> {
    ensure_safe_child_name(&payload.new_name)?;
    let (share, root) = load_public_share(&state, &token, Some(&headers))?;
    if !share.allow_write {
        return Err(AppError::forbidden("Share is read-only".to_string()));
    }
    let (entry, scope) = share_scope::resolve_named_entry(
        &state,
        &root,
        share.created_by,
        payload.uuid.as_ref(),
        payload.path.as_ref(),
    )?;
    if Some(entry.target.id) == share.tree_root() || entry.parent.is_none() {
        return Err(AppError::bad_request("Cannot rename shared root".to_string()));
    }
    let visitor = crate::fsops::OpCtx::new(
        crate::fsops::Actor::ShareVisitor { creator: scope.owner_uid(), token: share.token.clone() },
        crate::fsops::Source::Share,
    );
    Ok(crate::api::files::rename_named_inode(&state, &visitor, &entry.target, &payload.new_name))
}

/// A writable share that has taken all it may (SC-40): 507, the status for a
/// store that cannot take more.
fn share_upload_quota_spent() -> AppError {
    AppError::new(StatusCode::INSUFFICIENT_STORAGE, "This share has taken all the uploads it allows".to_string())
}

pub async fn upload_public_share_file(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    mut multipart: Multipart,
) -> Result<impl IntoResponse, AppError> {
    // The route takes no session and a body up to BODY_LIMIT_FILE, so the
    // share has to take uploads before any of the body is read: sharing on,
    // the share there, not expired, its password cookie, allow_write (SR-3).
    // The directory is resolved once `parent_uuid` / `path` have arrived.
    let share = load_public_share_record(&state, &token, Some(&headers))?;
    if !share.allow_write {
        return Err(AppError::forbidden("Share is read-only".to_string()));
    }

    let mut target_path: Option<String> = None;
    let mut target_uuid: Option<String> = None;
    let mut overwrite = false;

    while let Ok(Some(mut field)) = multipart.next_field().await {
        let name = field.name().unwrap_or("").to_string();
        if name == "parent_uuid" {
            target_uuid = Some(crate::api::upload::read_control_field(&mut field).await?);
            continue;
        }
        if name == "path" {
            target_path = Some(crate::api::upload::read_control_field(&mut field).await?);
            continue;
        }
        if name == "overwrite" {
            overwrite = crate::api::upload::read_control_field(&mut field)
                .await?
                .parse::<bool>()
                .unwrap_or(false);
            continue;
        }
        if name != "file" {
            continue;
        }

        let filename = field.file_name().unwrap_or("uploaded_file").to_string();
        ensure_safe_child_name(&filename)?;
        let (_share, parent, scope) = ensure_share_writable_dir(
            &state,
            &token,
            &headers,
            target_uuid.as_ref(),
            target_path.as_ref(),
        )?;
        // The share's creator's rights, and written by nobody: a reference in
        // it is resolved for no one (files.rs `get_file_relative_content`,
        // SR-12).
        let visitor = crate::fsops::OpCtx::new(
            crate::fsops::Actor::ShareVisitor { creator: scope.owner_uid(), token: share.token.clone() },
            crate::fsops::Source::Share,
        );
        let plan = state.files.plan_create(&visitor, parent.id, &filename, overwrite)?;

        // What this share may still take, and the disk's floor (SC-40): the
        // file is taken before the body is staged and the bytes as it is, a
        // block at a time, so parallel uploads share what is left instead of
        // each writing up to all of it (SD-50). Given back if it fails.
        let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();
        let mut hold = match crate::stores::share_uploads::ShareReservation::take(
            &state.share_uploads,
            &share.token,
            limits,
        ) {
            Ok(Some(hold)) => hold,
            Ok(None) => return Err(share_upload_quota_spent()),
            Err(e) => return Err(AppError::internal(e.to_string())),
        };
        let cap = crate::fsops::staging::Cap { max_bytes: None, allowance: Some(&mut hold) };
        let staged = crate::fsops::staging::Staged::receive(field, cap).await?;
        crate::api::upload::reject_trailing_control_field(&mut multipart).await?;
        // The body took as long as its sender liked: the share is asked again
        // (deleted, expired, its creator gone, its folder moved out of it,
        // the name now another folder) before anything is put in; the
        // folder's Write is asked again by the commit (SD-10, SE-35).
        match ensure_share_writable_dir(&state, &token, &headers, target_uuid.as_ref(), target_path.as_ref()) {
            Ok((_, again, _)) if again.id == parent.id => {}
            Ok(_) => return Err(AppError::conflict("The target folder changed during the upload".to_string())),
            Err(error) => return Err(error),
        }
        // The part of the last block the body did not fill goes back.
        hold.settle(staged.size()).map_err(|e| AppError::internal(e.to_string()))?;
        // Not in: the reservation is dropped with the error, and gives the
        // share back what it held.
        let written = state.files.commit_create(&visitor, &plan, crate::fsops::Origin::Spent(staged.path())).await?;
        staged.discard().await;
        hold.keep();
        return Ok(crate::api::upload::written_response(Ok(written)));
    }

    Err(AppError::bad_request("No file field found".to_string()))
}

// A share's chunked upload: the owner's sessions (`api::upload`), opened by
// the share's visitor. A file past what one request carries (the single
// upload takes up to BODY_LIMIT_FILE), sent in parts the visitor can follow
// and stop (shared-upload-chunks-2026-10-18.md). Each request asks the share
// again (there, not expired, its password cookie, allow_write) before it
// reads a body; the session holds one file of the share's allowance from its
// opening and each chunk's bytes as they come (SC-40, SD-50).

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

/// The share of `token` as it takes an upload, and its session's owner.
fn share_upload_owner(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
) -> Result<(Share, crate::api::upload::SessionOwner), AppError> {
    let share = load_public_share_record(state, token, Some(headers))?;
    if !share.allow_write {
        return Err(AppError::forbidden("Share is read-only".to_string()));
    }
    let owner = crate::api::upload::SessionOwner::Share { token: share.token.clone() };
    Ok((share, owner))
}

pub async fn upload_public_share_init(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<PublicUploadInitRequest>,
) -> Result<Json<crate::api::upload::UploadInitResponse>, AppError> {
    // The folder is looked at now so a refused one fails before any chunk;
    // the finish resolves it again.
    let (share, _, _) = ensure_share_writable_dir(&state, &token, &headers, payload.parent_uuid.as_ref(), None)?;
    let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();
    if !state.share_uploads.reserve(&share.token, 0, limits).map_err(|e| AppError::internal(e.to_string()))? {
        return Err(share_upload_quota_spent());
    }
    match crate::api::upload::open_session(crate::api::upload::SessionOwner::Share { token: share.token.clone() }).await {
        Ok(upload_id) => Ok(Json(crate::api::upload::UploadInitResponse { upload_id })),
        Err(error) => {
            let _ = state.share_uploads.release(&share.token, 0);
            Err(error)
        }
    }
}

pub async fn upload_public_share_chunk(
    State(state): State<Arc<ApiState>>,
    Path((token, upload_id)): Path<(String, String)>,
    Query(query): Query<crate::api::upload::ChunkQuery>,
    headers: axum::http::HeaderMap,
    request: axum::extract::Request,
) -> Result<StatusCode, AppError> {
    let (share, owner) = share_upload_owner(&state, &token, &headers)?;
    let temp_dir = crate::api::upload::session_of(&upload_id, &owner, &state.share_uploads).await?;
    let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();
    let mut hold = crate::stores::share_uploads::ShareReservation::bytes_only(&state.share_uploads, &share.token, limits);
    let replaced = crate::api::upload::receive_chunk(&temp_dir, query.index, &headers, request, Some(&mut hold)).await?;
    // The chunk is in and the session holds its bytes; a chunk sent again
    // gives back the one it replaced.
    hold.keep();
    if replaced > 0 {
        state.share_uploads.release_bytes(&share.token, replaced).map_err(|e| AppError::internal(e.to_string()))?;
    }
    Ok(StatusCode::OK)
}

pub async fn upload_public_share_finish(
    State(state): State<Arc<ApiState>>,
    Path((token, upload_id)): Path<(String, String)>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<PublicUploadFinishRequest>,
) -> Result<axum::response::Response, AppError> {
    let (share, owner) = share_upload_owner(&state, &token, &headers)?;
    let temp_dir = crate::api::upload::session_of(&upload_id, &owner, &state.share_uploads).await?;
    // Read before the chunks are joined: the directory goes with the body.
    let held = crate::api::upload::session_bytes(&temp_dir).await;
    let written = async {
        if payload.total_chunks > crate::api::upload::MAX_UPLOAD_CHUNKS {
            return Err(AppError::bad_request(format!(
                "total_chunks exceeds the limit of {}",
                crate::api::upload::MAX_UPLOAD_CHUNKS
            )));
        }
        ensure_safe_child_name(&payload.filename)?;
        // The share and the folder as they are now: the chunks took as long
        // as the visitor liked (SD-10, SE-35). The commit asks the folder's
        // Write again.
        let (_, parent, scope) = ensure_share_writable_dir(&state, &token, &headers, payload.parent_uuid.as_ref(), None)?;
        let visitor = crate::fsops::OpCtx::new(
            crate::fsops::Actor::ShareVisitor { creator: scope.owner_uid(), token: share.token.clone() },
            crate::fsops::Source::Share,
        );
        let plan = state.files.plan_create(&visitor, parent.id, &payload.filename, payload.overwrite.unwrap_or(false))?;
        let staged = crate::fsops::staging::Staged::join_chunks(temp_dir.clone(), payload.total_chunks).await?;
        let joined = staged.size();
        let written = state.files.commit_create(&visitor, &plan, crate::fsops::Origin::Spent(staged.path())).await?;
        staged.discard().await;
        Ok((written, joined))
    }
    .await;
    match written {
        Ok((written, joined)) => {
            crate::api::upload::keep_share_session(&state.share_uploads, &share.token, held, joined);
            Ok(crate::api::upload::written_response(Ok(written)))
        }
        Err(error) => {
            crate::api::upload::fail_share_session(&temp_dir, &state.share_uploads, &share.token, held).await;
            Err(error)
        }
    }
}

/// The visitor gave the upload up: the session and what it held of the
/// share go now, not when it would expire.
pub async fn upload_public_share_abort(
    State(state): State<Arc<ApiState>>,
    Path((token, upload_id)): Path<(String, String)>,
    headers: axum::http::HeaderMap,
) -> Result<StatusCode, AppError> {
    let (_, owner) = share_upload_owner(&state, &token, &headers)?;
    let temp_dir = crate::api::upload::session_of(&upload_id, &owner, &state.share_uploads).await?;
    crate::api::upload::discard_session(&temp_dir, &owner, &state.share_uploads).await;
    Ok(StatusCode::NO_CONTENT)
}

fn ensure_photo_feature_enabled(state: &ApiState) -> Result<(), AppError> {
    let enabled = state
        .settings
        .current().photo_explorer_enabled;
    if enabled {
        Ok(())
    } else {
        Err(AppError::not_found("Photo Explorer is disabled".to_string()))
    }
}

// Scope resolution shared by photo-mode endpoints and per-asset detail endpoints.
// Accepts any share kind: album shares scope to album assets, directory shares to
// the subtree, and single-file shares to the file itself (its full path).
pub(crate) fn ensure_photo_share_asset_context(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
) -> Result<(Share, SharePhotoScope), AppError> {
    ensure_photo_feature_enabled(state)?;
    let (share, root) = load_public_share(state, token, Some(headers))?;
    let scope = match root {
        ShareNode::Album(album) => {
            let asset_ids = state
                .photo_store
                .list_album_asset_ids(album.id, album.owner)
                .map_err(|e| AppError::internal(e.to_string()))?
                .into_iter()
                .collect::<HashSet<_>>();
            SharePhotoScope::Album {
                album_id: album.id,
                owner_uid: album.owner,
                asset_ids: Arc::new(asset_ids),
            }
        }
        ShareNode::Inode(inode) => share_photo_scope_for_inode(state, &inode)?,
        ShareNode::Chat(_) => return Err(AppError::not_found("Photo not found".to_string())),
    };
    Ok((share, scope))
}

pub(crate) fn share_relative_photo_path(root: &SharePhotoScope, asset: &PhotoAsset) -> String {
    let Some(directory_path) = root.directory_path() else {
        return asset.filename.clone();
    };
    let root_path = directory_path.trim_end_matches('/');
    let asset_path = asset.virtual_path.as_str();
    if root_path.is_empty() || root_path == "/" {
        return asset_path.trim_start_matches('/').to_string();
    }
    if asset_path == root_path {
        return asset.filename.clone();
    }
    // An asset whose path is not below the root (a hard link's first name)
    // is shown by its file name, never by the path that names the creator's
    // folders.
    asset_path
        .strip_prefix(&format!("{root_path}/"))
        .map(|inside| inside.trim_start_matches('/').to_string())
        .unwrap_or_else(|| asset.filename.clone())
}

/// A shared file's photo preview: the file's own route from the share's root.
fn public_share_preview_url(token: &str, file_uuid: &str) -> String {
    crate::api::file_access::file_url(Some(token), file_uuid, "preview")
}

/// What a share's photo listing may show, as SQL: the creator's index rules
/// and visibility, and the share's scope.
pub(crate) fn share_asset_gate(
    state: &ApiState,
    root: &SharePhotoScope,
    uid: u32,
) -> crate::stores::photo_store::AssetGate {
    crate::services::photo_visibility::asset_gate(state, uid, root.as_catalog_scope())
}

/// Run `work` on a worker thread inside the heavy-read gate, for a photo
/// listing of a share that scans the share's photos. A share link reaches it
/// without an account; run on an async worker, a few requests at once held
/// them all (SD-29, as SC-10 for the people).
pub(crate) async fn share_heavy_read<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return Err(AppError::new(StatusCode::SERVICE_UNAVAILABLE, "Too many large reads at once; try again shortly".to_string()));
    };
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        work()
    })
    .await
    .map_err(|e| AppError::internal(e.to_string()))?
}

fn face_visible_for_share(
    state: &ApiState,
    root: &SharePhotoScope,
    face_id: i64,
    uid: u32,
) -> bool {
    let face = match state.photo_store.get_face(face_id) {
        Ok(Some(face)) => face,
        _ => return false,
    };
    match state.photo_store.get_asset(face.asset_id) {
        Ok(Some(asset)) => photo_asset_visible_for_share(state, root, &asset, uid),
        _ => false,
    }
}

pub(crate) fn resolve_public_photo_face_thumbnail_id(
    state: &ApiState,
    root: &SharePhotoScope,
    face_ref_id: i64,
    uid: u32,
) -> Result<Option<i64>, AppError> {
    if face_visible_for_share(state, root, face_ref_id, uid) {
        return Ok(Some(face_ref_id));
    }

    if let Ok(Some(asset)) = state.photo_store.get_asset(face_ref_id) {
        if photo_asset_visible_for_share(state, root, &asset, uid) {
            let faces = state
                .photo_store
                .list_asset_faces(asset.id)
                .map_err(|e| AppError::internal(e.to_string()))?;
            if let Some(face) = faces
                .into_iter()
                .find(|face| face_visible_for_share(state, root, face.id, uid))
            {
                return Ok(Some(face.id));
            }
        }
    }

    // A cluster's representative, as SQL picks it within the share: the
    // scan of 500 clusters and 1,000 faces ran for every unauthenticated
    // request (security-review-fixes-2026-10-06.md SR-58).
    state
        .photo_store
        .representative_face_in_scope(
            face_ref_id,
            Some(uid),
            crate::services::photo_visibility::asset_visibility_filter(state, uid),
            &root.as_catalog_scope(),
        )
        .map_err(|e| AppError::internal(e.to_string()))
}

fn build_share_person_summaries(
    state: &ApiState,
    root: &SharePhotoScope,
    uid: u32,
) -> Result<HashMap<i64, SharePersonSummary>, AppError> {
    // 共有スコープと可視性は SQL 述語で落とす。顔は残った
    // 写真の分を 1 本の SQL でまとめて引く (SC-10)。
    let asset_ids: Vec<i64> = state
        .photo_store
        .list_assets_for_index_catalog_visible(
            Some(uid),
            crate::services::photo_visibility::asset_visibility_filter(state, uid),
            &root.as_catalog_scope(),
        )
        .map_err(|e| AppError::internal(e.to_string()))?
        .into_iter()
        .map(|asset| asset.id)
        .collect();
    let mut faces_by_asset = state
        .photo_store
        .list_faces_for_assets(&asset_ids)
        .map_err(|e| AppError::internal(e.to_string()))?;

    let mut summaries: HashMap<i64, SharePersonSummary> = HashMap::new();
    let mut seen_asset_ids: HashMap<i64, HashSet<i64>> = HashMap::new();

    for asset_id in asset_ids {
        let faces = faces_by_asset.remove(&asset_id).unwrap_or_default();
        for face in faces {
            if !face.counted {
                continue;
            }
            let Some(person_id) = face.person_id else {
                continue;
            };

            let summary = summaries.entry(person_id).or_default();
            let seen_assets = seen_asset_ids.entry(person_id).or_default();
            if seen_assets.insert(asset_id) {
                summary.asset_count += 1;
            }
            summary.face_count += 1;
            if summary.representative_face_id.is_none() {
                summary.representative_face_id = Some(face.id);
            }

            if let Some(cluster_id) = face.effective_cluster_id {
                if !summary.cluster_ids.contains(&cluster_id) {
                    summary.cluster_ids.push(cluster_id);
                }
                if summary.primary_cluster_id.is_none() {
                    summary.primary_cluster_id = Some(cluster_id);
                }
            }
        }
    }

    Ok(summaries)
}

/// [`build_share_person_summaries`] off the async workers and inside the
/// heavy-read gate: it reads every photo of the share and its faces, and a
/// share link reaches it without an account. Run on a worker thread, a few
/// requests at once stalled the whole web API (security-review-2026-10-07.md
/// SC-10).
pub(crate) async fn share_person_summaries(
    state: &Arc<ApiState>,
    root: &SharePhotoScope,
    uid: u32,
) -> Result<HashMap<i64, SharePersonSummary>, AppError> {
    let (state, root) = (state.clone(), root.clone());
    share_heavy_read(move || build_share_person_summaries(&state, &root, uid)).await
}

pub(crate) fn person_for_share_response(mut person: PhotoPerson, summary: &SharePersonSummary) -> PhotoPerson {
    person.representative_face_id = summary.representative_face_id;
    person.primary_cluster_id = summary.primary_cluster_id;
    person.cluster_ids = summary.cluster_ids.clone();
    person.asset_count = summary.asset_count;
    person.face_count = summary.face_count;
    person
}

/// The people `query` names among the share's people
/// ([`crate::stores::photo_store::PhotoStore::people_named`]), each as the
/// share shows them.
pub(crate) fn people_named_in_share(
    state: &ApiState,
    summaries: &HashMap<i64, SharePersonSummary>,
    query: &str,
) -> Vec<PhotoPerson> {
    state
        .photo_store
        .people_named(query, |ids| ids.iter().copied().filter(|id| summaries.contains_key(id)).collect())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|id| {
            let person = state.photo_store.get_person(id).ok().flatten()?;
            summaries.get(&id).map(|summary| person_for_share_response(person, summary))
        })
        .collect()
}

/// How often a public stream looks at its share again. A deleted share also
/// tells them to look at once ([`announce_shares_changed`]).
#[cfg(not(test))]
const SHARE_STREAM_RECHECK: std::time::Duration = std::time::Duration::from_secs(30);
#[cfg(test)]
const SHARE_STREAM_RECHECK: std::time::Duration = std::time::Duration::from_millis(200);

/// Public photo streams one share, and one address, may hold open at once.
const PUBLIC_STREAMS_PER_SHARE: usize = 64;
const PUBLIC_STREAMS_PER_SOURCE: usize = 8;

/// The public photo streams of the shares: how many each share and each
/// address hold open, and the news that a share changed, on which each
/// stream looks at its share again. The API's (`ApiState::share_streams`).
pub struct ShareStreams {
    changed: tokio::sync::broadcast::Sender<()>,
    open: crate::api::open_counts::OpenCounts<String>,
}

impl Default for ShareStreams {
    fn default() -> Self {
        Self { changed: tokio::sync::broadcast::channel(16).0, open: Default::default() }
    }
}

impl ShareStreams {
    /// Tell every public stream to look at its share now: one was deleted.
    pub(crate) fn announce_changed(&self) {
        let _ = self.changed.send(());
    }

    fn subscribe(&self) -> tokio::sync::broadcast::Receiver<()> {
        self.changed.subscribe()
    }

    /// A place for one more stream of `token` from this address, or the
    /// refusal (SD-74: nothing bounded how many an anonymous visitor kept
    /// open, each one a subscriber to every event of the process).
    fn take(&self, token: &str, headers: &axum::http::HeaderMap) -> Result<PublicStreamSlot, AppError> {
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

/// Whether a photo share still lets its visitor in: the checks that opened
/// the stream, asked again. The share is there, not expired, sharing and the
/// photo explorer are on, the visitor's unlock cookie still matches the
/// password, photo mode is allowed, and what the share points at is still
/// there for its creator (the album, or the shared folder as they see it).
fn photo_share_still_open(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
) -> bool {
    if ensure_photo_feature_enabled(state).is_err() {
        return false;
    }
    load_public_share(state, token, Some(headers)).is_ok_and(|(share, _)| share.allow_photo_mode)
}

/// Resolves once the share the stream was opened on no longer lets the
/// visitor in: at the next look after a deletion (at once) or the periodic
/// one.
async fn public_share_closed(state: Arc<ApiState>, token: String, headers: axum::http::HeaderMap) {
    let mut changed = state.share_streams.subscribe();
    let mut recheck = tokio::time::interval_at(
        tokio::time::Instant::now() + SHARE_STREAM_RECHECK,
        SHARE_STREAM_RECHECK,
    );
    recheck.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = recheck.tick() => {}
            // Lagged or not, look; the sender lives as long as the process.
            _ = changed.recv() => {}
        }
        if !photo_share_still_open(&state, &token, &headers) {
            return;
        }
    }
}

/// `response`, with an SSE body cut off when its public share stops letting
/// the visitor in, and holding `slot` for as long as the body lives. The
/// public routes have no session to bind a stream to (`auth.rs`
/// `end_streams_with_session`), so the share is what it is held to
/// (SD-74).
fn end_stream_with_share(
    response: axum::response::Response,
    state: Arc<ApiState>,
    token: String,
    headers: axum::http::HeaderMap,
    slot: PublicStreamSlot,
) -> axum::response::Response {
    let is_stream = response
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("text/event-stream"));
    if !is_stream {
        return response;
    }
    let (parts, body) = response.into_parts();
    let ended = futures::StreamExt::take_until(
        body.into_data_stream(),
        Box::pin(public_share_closed(state, token, headers)),
    );
    let body = tokio_stream::StreamExt::map(ended, move |chunk| {
        let _held = &slot;
        chunk
    });
    axum::response::Response::from_parts(parts, axum::body::Body::from_stream(body))
}

/// Whether an album share's visitor may hear of `event`: for a photo that is
/// in the album *now* and that its creator still sees, not the album as it
/// was when the stream opened (a photo taken out of the album, or one the
/// creator can no longer see, went on being announced). A deletion is also
/// told for a photo the album had when the stream opened, since the visitor's
/// gallery holds it.
fn album_event_relevant(
    state: &Arc<ApiState>,
    album_id: i64,
    owner_uid: u32,
    opened_with: &HashSet<i64>,
    event: &PhotoEvent,
) -> bool {
    let in_album_and_seen = |asset_id: i64| {
        state
            .photo_store
            .album_has_asset(album_id, owner_uid, asset_id)
            .unwrap_or(false)
            && state
                .photo_store
                .get_asset(asset_id)
                .ok()
                .flatten()
                .is_some_and(|asset| crate::services::photo_visibility::asset_visible_in_photo_index(state, &asset, owner_uid))
    };
    match event {
        PhotoEvent::AssetChanged { asset_id, .. } => in_album_and_seen(*asset_id),
        PhotoEvent::AssetDeleted { asset_id, .. } => opened_with.contains(asset_id),
        // A people change no photo is behind names people and clusters
        // of anyone's photos, nothing of the album's
        // (security-review-2026-10-06.md SR-94).
        PhotoEvent::PeopleChanged { asset_id, .. } => asset_id.is_some_and(in_album_and_seen),
        // The album's photos only: a change no photo is behind, a scan,
        // a folder moved or the derivatives dropped are the library's
        // news, with its numbers (security-review-2026-10-07.md SC-39,
        // SC-64). The album's own photos announce themselves as they
        // change.
        PhotoEvent::SimilarityChanged { asset_id, .. } => asset_id.is_some_and(in_album_and_seen),
        PhotoEvent::ScanCompleted { .. }
        | PhotoEvent::AssetsMoved { .. }
        | PhotoEvent::DerivativesInvalidated { .. } => false,
    }
}

/// A shared gallery's photo event stream (`photos::events::stream_photo_events`
/// answers a share's visitor with it). It is counted by the share and the
/// address (`PublicStreamSlot`), not by the creator's own gallery's slots
/// (SE-57), and ends when the share stops letting the visitor in (SD-74).
pub(crate) async fn shared_gallery_events(
    state: Arc<ApiState>,
    gallery: &crate::api::photos::access::SharedGallery,
    creator: u32,
    headers: axum::http::HeaderMap,
    mut query: crate::api::photos::PhotoEventsQuery,
) -> Result<axum::response::Response, AppError> {
    let token = gallery.token.clone();
    let root = gallery.scope.clone();
    let slot = state.share_streams.take(&token, &headers)?;
    if let Some((directory_path, scope)) = share_scope::scope_photo_directory(&root, creator) {
        // Anonymous viewers may not choose what the stream covers: their own
        // `dir_prefixes` would otherwise be OR-ed with the share root.
        query.dir_prefixes = None;
        query.scope_root = Some(directory_path.clone());
        query.dir_prefix = Some(directory_path);
        // Not the owner side's slot: that is one of the creator's own
        // gallery (16 a user), and a visitor's stream is counted by the
        // share and the address (`slot`) alone (SE-57).
        let stream = crate::api::photos::photo_event_stream(
            state.clone(),
            scope.owner_uid(),
            query,
            state.event_tx.subscribe(),
        );
        let response = Sse::new(stream)
            .keep_alive(axum::response::sse::KeepAlive::default())
            .into_response();
        return Ok(end_stream_with_share(response, state, token, headers, slot));
    }

    let SharePhotoScope::Album { album_id, owner_uid, asset_ids } = root else {
        unreachable!();
    };
    let rx = state.event_tx.subscribe();
    let event_state = state.clone();
    let stream = BroadcastStream::new(rx).filter_map(move |result| {
        let Ok(FsEvent::PhotoUpdate { event }) = result else {
            return None;
        };
        if !album_event_relevant(&event_state, album_id, owner_uid, &asset_ids, &event) {
            return None;
        }
        Event::default()
            .json_data(crate::api::photos::redact_photo_event_for_client(event))
            .ok()
            .map(Ok::<Event, Infallible>)
    });
    let response = Sse::new(stream)
        .keep_alive(axum::response::sse::KeepAlive::default())
        .into_response();
    Ok(end_stream_with_share(response, state, token, headers, slot))
}

pub async fn verify_public_share(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<VerifyShareRequest>,
) -> Result<impl IntoResponse, AppError> {
    if !sharing_enabled(&state) {
        return Err(AppError::not_found("Share not found".to_string()));
    }

    let share = state.system.get_share(&token)
        .map_err(|e| AppError::internal(e.to_string()))?;

    let share = share.ok_or(AppError::not_found("Share not found".to_string()))?;
    if state.directory.account_is_gone(share.created_by) {
        return Err(AppError::not_found("Share not found".to_string()));
    }
    is_share_valid(&share)?;

    share_gate(&share).unlock(&state.link_passwords, &headers, payload.password).await
}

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

/// The entries of a folder of the share (`?path=`, or a folder's `?uuid=`):
/// names, sizes, times and the file uuids their own routes take.
pub async fn get_public_share_children(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, AppError> {
    let (share, root) = load_public_share(&state, &token, Some(&headers))?;
    let (node, _scope) = share_scope::resolve_inode(
        &state,
        &root,
        share.created_by,
        query.get("uuid"),
        query.get("path"),
    )?;

    if node.is_dir() {
        // Return children list, limited metadata
        let gated = matches!(node, ShareNode::Album(_));
        let owner_uid = share.created_by;
        let listing_state = state.clone();
        let listing_token = token.clone();
        let children = scan_share(gated, move || {
            let state = listing_state;
            let token = listing_token;
            let mut children = Vec::new();
            for (name, child_ino) in share_children(&state, &node)? {
                if let Ok(Some(child_arc)) = state.metadata.get_inode(child_ino) {
                    if !crate::services::access::check_visible(&state, &child_arc, owner_uid) {
                        continue;
                    }
                    let child = inode_for_response(&state, &child_arc, owner_uid);
                    let is_dir = child.kind == crate::common::inode::FileKind::Directory;
                    let mime_type = if is_dir {
                        None
                    } else {
                        Some(crate::common::media_types::content_type_for_name(
                            &name,
                        ))
                    };

                    children.push(ShareEntry {
                        name: name.clone(),
                        is_dir,
                        size: child.size,
                        mtime: child
                            .mtime
                            .duration_since(std::time::UNIX_EPOCH)
                            .unwrap()
                            .as_secs(),
                        preview_url: (!is_dir).then(|| public_share_preview_url(&token, &child.file_uuid)),
                        file_uuid: child.file_uuid.clone(),
                        mime_type,
                    });
                }
            }
            Ok(children)
        })
        .await?;
        Ok(Json(children).into_response())
    } else {
        // A file is read by its own routes (`files/:uuid`, `file_routes`).
        Err(AppError::bad_request("Item is a file"))
    }
}

/// The path of `inode` inside the share, for what a visitor is shown (the AI
/// report's path, a selection ZIP's entry names). `inode` is already known to
/// be in the share; 404 when none of its names is below the share root.
pub(crate) fn share_relative_path(
    state: &Arc<ApiState>,
    root: &ShareNode,
    inode: &Arc<crate::common::inode::Inode>,
) -> Result<String, AppError> {
    let root_inode = match root {
        ShareNode::Album(_) => {
            return share_children(state, root)?
                .into_iter()
                .find_map(|(name, child_ino)| (child_ino == inode.id).then_some(name))
                .ok_or(AppError::not_found("File not found".to_string()))
        }
        ShareNode::Inode(root_inode) => root_inode,
        // A file a conversation showed is named by its own name: the row the
        // visitor reads already says where it is.
        ShareNode::Chat(_) => return Ok(inode.name.clone()),
    };
    if inode.id == root_inode.id {
        return Ok(inode.name.clone());
    }

    // A hard-linked file has a name for each folder it is in. The one shown
    // is one of the names below the share root: the first name the store
    // keeps may be in a folder outside the share, and showing that is
    // showing the creator's folders (SE-6).
    state
        .metadata
        .get_path_below(inode.id, root_inode.id)
        .map_err(|e| AppError::internal(e.to_string()))?
        .ok_or(AppError::not_found("File not found".to_string()))
}

/// Resolve a share token to its file. `headers` carries the browser cookies
/// for the password check; pass `None` only after the caller has authorised
/// the request by other means (WOPI share tokens).
pub(crate) async fn verify_and_get_inode_uuid(
    state: &Arc<ApiState>,
    token: &str,
    headers: Option<&axum::http::HeaderMap>,
    query_path: Option<&String>,
) -> Result<(String, crate::common::inode::Inode), AppError> {
    let (share, root) = load_public_share(state, token, headers)?;
    let inode = resolve_shared_inode(state, &root, query_path, share.created_by)?;

    if inode.kind == crate::common::inode::FileKind::Directory {
        return Err(AppError::bad_request("Item is a directory".to_string()));
    }

    Ok((inode.file_uuid.clone(), (*inode).clone()))
}

#[cfg(test)]
mod public_share_access_tests {
    use super::*;

    #[test]
    fn unverified_password_share_info_keeps_only_lock_screen_fields() {
        let full = PublicShareInfo {
            name: "budget-2026.xlsx".to_string(),
            is_dir: false,
            size: 1234,
            mtime: 1_700_000_000,
            file_uuid: Some("abc".to_string()),
            preview_url: Some("/api/v1/public/shares/t/files/abc/preview".to_string()),
            has_password: true,
            expires_at: Some(1_800_000_000),
            mime_type: Some("application/vnd.ms-excel".to_string()),
            allow_write: true,
            allow_photo_mode: true,
            is_photo_album: false,
            is_chat: false,
            password_verified: true,
        };
        let redacted = redact_public_share_info(full);
        assert_eq!(redacted.name, "");
        assert_eq!(redacted.size, 0);
        assert_eq!(redacted.mtime, 0);
        assert!(redacted.file_uuid.is_none());
        assert!(redacted.preview_url.is_none());
        assert!(redacted.mime_type.is_none());
        assert!(!redacted.allow_write);
        assert!(!redacted.allow_photo_mode);
        assert!(!redacted.password_verified);
        // What the lock screen still needs.
        assert!(redacted.has_password);
        assert_eq!(redacted.expires_at, Some(1_800_000_000));
        assert!(!redacted.is_dir);
    }
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;
    use std::time::SystemTime;

    fn share_with(expires_at: Option<u64>, password_hash: Option<String>) -> Share {
        Share {
            token: "tok".to_string(),
            target: ShareTarget::Tree(2),
            password_hash,
            expires_at,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: false,
        }
    }

    fn now_secs() -> u64 {
        SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_secs()
    }

    // ---------------------------------------------------------------- expiry

    #[test]
    fn expired_share_is_gone_and_unexpired_is_ok() {
        let expired = share_with(Some(now_secs() - 60), None);
        let err = is_share_valid(&expired).unwrap_err();
        assert_eq!(err.status(), StatusCode::GONE, "expired share must not resolve");

        assert!(is_share_valid(&share_with(Some(now_secs() + 3600), None)).is_ok());
        assert!(is_share_valid(&share_with(None, None)).is_ok(), "no expiry = never expires");
    }

    // -------------------------------------------------------------- password

    #[test]
    fn password_share_requires_a_matching_signed_cookie() {
        let share = share_with(None, Some("argon2-hash".to_string()));
        let token = "tok";

        // No cookie at all.
        let err = ensure_share_cookie(&share, &axum::http::HeaderMap::new()).unwrap_err();
        assert_eq!(err.status(), StatusCode::UNAUTHORIZED);

        // A cookie whose value was not signed for this token (forged/replayed).
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            format!("share_{token}=not-a-valid-token").parse().unwrap(),
        );
        let err = ensure_share_cookie(&share, &headers).unwrap_err();
        assert_eq!(err.status(), StatusCode::UNAUTHORIZED, "forged cookie must not pass");

        // The value signed for *another* share's token must not unlock this one.
        let binding = share.password_hash.as_deref().unwrap();
        let other = crate::common::util::sign_access_token("different-token", binding);
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            format!("share_{token}={other}").parse().unwrap(),
        );
        let err = ensure_share_cookie(&share, &headers).unwrap_err();
        assert_eq!(err.status(), StatusCode::UNAUTHORIZED, "cookie is bound to its own token");

        // The correctly signed value passes.
        let good = crate::common::util::sign_access_token(token, binding);
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            format!("share_{token}={good}").parse().unwrap(),
        );
        assert!(ensure_share_cookie(&share, &headers).is_ok());

        // Changing the password retires every cookie issued for the old one.
        let rehashed = share_with(None, Some(crate::common::util::hash_password("new password")));
        assert_eq!(
            ensure_share_cookie(&rehashed, &headers).unwrap_err().status(),
            StatusCode::UNAUTHORIZED,
            "a new password must not accept the old unlock cookie"
        );

        // A share without a password never demands a cookie.
        assert!(ensure_share_cookie(&share_with(None, None), &axum::http::HeaderMap::new()).is_ok());
    }

    // ------------------------------------------------------- escaping a share

    /// ```text
    /// root(1) -> shared(2, dir) -> inside(3, file)
    ///                           -> model.pmx(5, file)
    ///                           -> tex(6, dir) -> body.png(7, file)
    ///         -> outside.txt(4, file)
    ///         -> elsewhere(8, dir) -> other.png(9, file)
    /// ```
    ///
    /// The share targets inode 2, so `inside`, `model.pmx` and `tex/body.png`
    /// are reachable; `outside.txt` and `elsewhere/` are not.
    fn seed_tree(state: &Arc<ApiState>) {
        let uid = 1000;
        for (id, parent, name, kind) in [
            (2u64, ROOT_INODE, "shared", FileKind::Directory),
            (3, 2, "inside.txt", FileKind::File),
            (4, ROOT_INODE, "outside.txt", FileKind::File),
            (5, 2, "model.pmx", FileKind::File),
            (6, 2, "tex", FileKind::Directory),
            (7, 6, "body.png", FileKind::File),
            (8, ROOT_INODE, "elsewhere", FileKind::Directory),
            (9, 8, "other.png", FileKind::File),
        ] {
            state
                .metadata
                .save_inode(Arc::new(make_inode(id, parent, name, kind, uid)))
                .unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        }
    }

    fn shared_root(state: &Arc<ApiState>) -> ShareNode {
        ShareNode::Inode(Arc::new((*state.metadata.get_inode(2).unwrap().unwrap()).clone()))
    }

    #[test]
    fn path_traversal_out_of_the_share_is_rejected() {
        let state = test_state();
        seed_tree(&state);
        let root = shared_root(&state);

        // The file that really is inside the share resolves.
        let ok = resolve_shared_inode(&state, &root, Some(&"inside.txt".to_string()), 1000)
            .expect("a file inside the share must resolve");
        assert_eq!(ok.id, 3);

        // Every spelling of "climb out of the share" is refused.
        for attempt in [
            "../outside.txt",
            "..",
            "./../outside.txt",
            "inside.txt/../../outside.txt",
            "/../outside.txt",
        ] {
            let err = resolve_shared_inode(&state, &root, Some(&attempt.to_string()), 1000)
                .err()
                .unwrap_or_else(|| panic!("{attempt} must not resolve"));
            assert_eq!(err.status(), StatusCode::BAD_REQUEST, "{attempt}");
        }

        // A name that simply is not in the share is a 404, not a silent root hit.
        let err = resolve_shared_inode(&state, &root, Some(&"outside.txt".to_string()), 1000)
            .expect_err("a sibling of the share root must not resolve");
        assert_eq!(err.status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn uuid_outside_the_share_subtree_is_rejected() {
        let state = test_state();
        seed_tree(&state);
        let root = shared_root(&state);

        // The uuid of a file inside the share resolves.
        let ok = resolve_shared_inode_by_uuid(&state, &root, "uuid-3", 1000)
            .expect("a uuid inside the share must resolve");
        assert_eq!(ok.id, 3);

        // The uuid of a file outside it must not, even though the visitor
        // knows the uuid and the share owner can read the file.
        let err = resolve_shared_inode_by_uuid(&state, &root, "uuid-4", 1000)
            .expect_err("a uuid outside the share must not resolve");
        assert_eq!(err.status(), StatusCode::NOT_FOUND);

        // An unknown uuid is a 404 rather than a panic.
        let err = resolve_shared_inode_by_uuid(&state, &root, "uuid-does-not-exist", 1000)
            .expect_err("unknown uuid must not resolve");
        assert_eq!(err.status(), StatusCode::NOT_FOUND);
    }

    #[test]
    fn share_scope_resolve_reads_path_as_relative_to_the_uuid() {
        let state = test_state();
        seed_tree(&state);
        let root = shared_root(&state);

        // Both present: the path is resolved from the directory holding the
        // uuid, which is how a viewer resolves a reference found inside the
        // file it is showing. `tex/` is a level below the share root, and the
        // old share listing could not address it at all.
        let got = share_scope::resolve_inode(
            &state,
            &root,
            1000,
            Some(&"uuid-5".to_string()),
            Some(&"tex/body.png".to_string()),
        )
        .map(|(node, _scope)| node.into_inode().unwrap())
        .unwrap();
        assert_eq!(got.id, 7);

        // The uuid branch stays confined to the share, so an outside uuid
        // cannot be used to bypass the path check.
        let err = share_scope::resolve_inode(
            &state,
            &root,
            1000,
            Some(&"uuid-4".to_string()),
            Some(&"inside.txt".to_string()),
        )
        .err()
        .expect("an outside uuid must not resolve even with a valid path alongside");
        assert_eq!(err.status(), StatusCode::NOT_FOUND);

        // A blank uuid falls through to the path branch rather than resolving
        // the share root by accident.
        let got = share_scope::resolve_inode(
            &state,
            &root,
            1000,
            Some(&"   ".to_string()),
            Some(&"inside.txt".to_string()),
        )
        .map(|(node, _scope)| node.into_inode().unwrap())
        .unwrap();
        assert_eq!(got.id, 3);

        // A uuid on its own still resolves to that file.
        let got = share_scope::resolve_inode(
            &state,
            &root,
            1000,
            Some(&"uuid-3".to_string()),
            None,
        )
        .map(|(node, _scope)| node.into_inode().unwrap())
        .unwrap();
        assert_eq!(got.id, 3);
    }

    #[test]
    fn relative_reference_resolves_from_the_files_own_directory() {
        let state = test_state();
        seed_tree(&state);
        let root = shared_root(&state);

        for reference in ["tex/body.png", "./tex/body.png", "tex/./body.png", "tex/../tex/body.png"] {
            let got = resolve_shared_relative(&state, &root, "uuid-5", reference, 1000)
                .unwrap_or_else(|e| panic!("{reference} must resolve, got {e:?}"));
            assert_eq!(got.id, 7, "{reference}");
        }

        // A sibling of the model, i.e. the `mtllib` case.
        let got = resolve_shared_relative(&state, &root, "uuid-5", "inside.txt", 1000).unwrap();
        assert_eq!(got.id, 3);
    }

    /// `..` is allowed during the walk because OBJ/MTL and PMX write it, so the
    /// containment check on the *result* is what keeps a share closed.
    #[test]
    fn relative_reference_cannot_climb_out_of_the_share() {
        let state = test_state();
        seed_tree(&state);
        let root = shared_root(&state);

        // Inside the share, `..` is a legitimate step: from tex/body.png back
        // up to a sibling of the model.
        let got = resolve_shared_relative(&state, &root, "uuid-7", "../inside.txt", 1000)
            .expect("climbing back inside the share is fine");
        assert_eq!(got.id, 3);

        for attempt in [
            "../outside.txt",
            "../elsewhere/other.png",
            "tex/../../outside.txt",
            "../../outside.txt",
        ] {
            let err = resolve_shared_relative(&state, &root, "uuid-5", attempt, 1000)
                .err()
                .unwrap_or_else(|| panic!("{attempt} must not resolve"));
            assert_eq!(err.status(), StatusCode::NOT_FOUND, "{attempt}");
        }

        // A root-absolute reference is refused rather than quietly treated as
        // relative: only the caller knows what its root is.
        let err = resolve_shared_relative(&state, &root, "uuid-5", "/outside.txt", 1000)
            .expect_err("an absolute path must not resolve");
        assert_eq!(err.status(), StatusCode::BAD_REQUEST);

        // The share root itself is not a way out either.
        let err = resolve_shared_relative(&state, &root, "uuid-4", "outside.txt", 1000)
            .expect_err("a base outside the share must not resolve");
        assert_eq!(err.status(), StatusCode::NOT_FOUND);
    }

    /// A walk that went out of the share and came back, or that stopped on a
    /// name outside it, used to answer with a status code that told a visitor
    /// whether the name exists and whether it is a file (SE-36). Every way out
    /// is the same 404, with the same text.
    #[test]
    fn relative_reference_gives_the_same_answer_for_every_name_outside() {
        let state = test_state();
        seed_tree(&state);
        let root = shared_root(&state);

        let outcome = |reference: &str| {
            resolve_shared_relative(&state, &root, "uuid-5", reference, 1000)
                .err()
                .unwrap_or_else(|| panic!("{reference} must not resolve"))
        };
        // A file outside, a folder outside, a name that is not there, entered
        // as if it were a folder or not, and back into the share.
        let outside = [
            "../outside.txt",
            "../outside.txt/x",
            "../no-such.txt",
            "../no-such.txt/x",
            "../elsewhere",
            "../elsewhere/other.png",
            "../elsewhere/no-such.png",
            "../outside.txt/../shared/inside.txt",
            "../no-such/../shared/inside.txt",
            "../elsewhere/../shared/inside.txt",
            "../elsewhere/../shared/tex/body.png",
            "../../outside.txt",
            "tex/../../outside.txt",
            "..",
        ];
        for reference in outside {
            assert_eq!(
                outcome(reference),
                AppError::not_found("File not found".to_string()),
                "{reference}"
            );
        }

        // Inside the share a file is not a folder either: the same 404 as a
        // name that is not there, not a 400 about files.
        for reference in ["inside.txt/x", "tex/body.png/x", "tex/body.png/../x", "tex/no-such/x"] {
            assert_eq!(
                outcome(reference),
                AppError::not_found("File not found".to_string()),
                "{reference}"
            );
        }
    }

    /// The root is the floor of the walk, not a place it may not stand: a
    /// `..` that lands on it is a reference to the share root, and anything
    /// that stays inside still resolves.
    #[test]
    fn relative_reference_may_stand_on_the_share_root() {
        let state = test_state();
        seed_tree(&state);
        let root = shared_root(&state);
        let from_body = |reference: &str| {
            resolve_shared_relative(&state, &root, "uuid-7", reference, 1000).map(|inode| inode.id)
        };
        assert_eq!(from_body(".."), Ok(2));
        assert_eq!(from_body("../inside.txt"), Ok(3));
        assert_eq!(from_body("../tex/body.png"), Ok(7));
        assert_eq!(from_body("../tex/../inside.txt"), Ok(3));
        assert_eq!(from_body("../../shared/inside.txt").map_err(|e| e.status()), Err(StatusCode::NOT_FOUND));
        assert_eq!(from_body("../../outside.txt").map_err(|e| e.status()), Err(StatusCode::NOT_FOUND));
    }

    /// The same, through the entry the public routes use.
    #[test]
    fn relative_reference_by_uuid_and_path_is_closed_too() {
        let state = test_state();
        seed_tree(&state);
        let root = shared_root(&state);
        for reference in [
            "../outside.txt/x",
            "../no-such.txt/x",
            "../outside.txt/../shared/inside.txt",
            "../no-such/../shared/inside.txt",
            "../elsewhere/../shared/inside.txt",
        ] {
            let err = share_scope::resolve_inode(
                &state,
                &root,
                1000,
                Some(&"uuid-5".to_string()),
                Some(&reference.to_string()),
            )
            .err()
            .unwrap_or_else(|| panic!("{reference} must not resolve"));
            assert_eq!(err.status(), StatusCode::NOT_FOUND, "{reference}");
        }
    }

    /// A single-file share says "this one file". Resolving from its parent
    /// would hand out the neighbours it deliberately did not share.
    #[test]
    fn relative_reference_needs_a_directory_share() {
        let state = test_state();
        seed_tree(&state);
        let file_root = ShareNode::Inode(Arc::new((*state.metadata.get_inode(5).unwrap().unwrap()).clone()));

        let err = resolve_shared_relative(&state, &file_root, "uuid-5", "tex/body.png", 1000)
            .expect_err("a file share must not resolve relative references");
        assert_eq!(err.status(), StatusCode::BAD_REQUEST);
    }

    /// Public-share handlers run unauthenticated but act with the share's
    /// creator's rights, so the whole permission boundary is "was the target
    /// checked against the share's scope first". The creator's uid for a
    /// change comes only from a `ScopedShare`, whose fields and constructor
    /// are private to `share_scope` — the compiler refuses `ScopedShare { .. }`
    /// and `ScopedShare::mint(..)` from out here, which is what makes holding
    /// one mean the check ran. The reads are the owner's handlers, which
    /// resolve the share themselves (`FileAccess`, `PhotoAccess`, the
    /// downloads' `Reader`); none is called with an identity made for the
    /// creator (architecture-review-photo-access-2026-10-17.md).
    ///
    /// This pins what privacy cannot express: that no signed-in identity
    /// (`AuthUid`) is made for anyone on the share's paths, and that every
    /// `ScopedShare` handed out by `share_scope` comes from a function that
    /// checks something.
    #[test]
    fn owner_impersonation_only_comes_from_a_scope_check() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/api");
        // `AuthUid(..)` is only ever a pattern — a handler's parameter
        // (`AuthUid(uid): AuthUid`) or an extractor's `let` — never a value
        // made for someone.
        let identity = regex::Regex::new(r"AuthUid\(\w+\)(\s*[:=])?").unwrap();
        for file in ["shares.rs", "file_access.rs", "photos/access.rs", "download.rs"] {
            let source = std::fs::read_to_string(root.join(file)).unwrap();
            for (n, line) in crate::common::source_scan::production_lines(&source) {
                for hit in identity.captures_iter(line) {
                    assert!(hit.get(1).is_some(), "{file}:{} makes an identity: {}", n + 1, line.trim());
                }
            }
        }

        // Every function in share_scope that hands out a ScopedShare has to be
        // one that checks something, so list them explicitly: adding one is a
        // deliberate act that shows up here.
        let source = std::fs::read_to_string(root.join("shares.rs")).unwrap();
        let module_start = source.find("mod share_scope {").expect("the share_scope module moved");
        let module_end = source[module_start..]
            .find("\n}\n")
            .map(|end| module_start + end)
            .expect("could not find the end of share_scope");
        let minting: Vec<&str> = source[module_start..module_end]
            .lines()
            .filter(|line| line.contains("ScopedShare::mint("))
            .collect();
        assert_eq!(
            minting.len(),
            3,
            "a new ScopedShare source appeared; confirm it performs a scope check first: {minting:?}"
        );
    }
}

#[cfg(test)]
mod share_token_disclosure_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::{FileKind, Permission};
    use crate::common::metadata::{Share, ROOT_INODE};

    /// The signed-in caller, as auth_middleware leaves it.
    fn as_user(uid: u32) -> crate::api::util::AuthUid {
        crate::api::util::AuthUid(uid)
    }

    async fn json(response: axum::response::Response) -> serde_json::Value {
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&bytes).unwrap()
    }

    /// alice (1000) owns /team; bob (2000) may read it, carol (3000) may write
    /// it. alice has made a writable share link.
    fn seed(state: &Arc<ApiState>) {
        let mut team = make_inode(2, ROOT_INODE, "team", FileKind::Directory, 1000);
        team.acl.entries.insert("2000".into(), vec![Permission::Read]);
        team.acl
            .entries
            .insert("3000".into(), vec![Permission::Read, Permission::Write]);
        state.metadata.save_inode(Arc::new(team)).unwrap();
        state.metadata.link_child(ROOT_INODE, "team", 2).unwrap();
        state.system.create_share(Share {
                token: "alice-secret-token".into(),
                target: ShareTarget::Tree(2),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: true,
                allow_photo_mode: false,
            })
            .unwrap();
    }

    async fn listed(state: &Arc<ApiState>, uid: u32) -> serde_json::Value {
        json(
            list_shares(State(state.clone()), Path(2), as_user(uid))
                .await
                .unwrap()
                .into_response(),
        )
        .await
    }

    #[tokio::test]
    async fn a_reader_sees_that_a_share_exists_but_never_its_token() {
        let state = test_state();
        seed(&state);
        let for_bob = listed(&state, 2000).await;
        assert_eq!(for_bob[0]["token"], serde_json::Value::Null);
        assert!(for_bob[0]["handle"].as_str().is_some_and(|h| !h.is_empty()));
        assert_eq!(listed(&state, 1000).await[0]["token"], "alice-secret-token");

        let all_for_bob = json(
            list_all_shares(State(state.clone()), as_user(2000))
                .await
                .unwrap()
                .into_response(),
        )
        .await;
        assert_eq!(all_for_bob, serde_json::json!([]));
    }

    /// SC-3: carol can write /team and asks for a share with the same
    /// settings as alice's. She gets a share of her own, not alice's token.
    #[tokio::test]
    async fn making_a_share_never_hands_back_another_users_token() {
        let state = test_state();
        seed(&state);
        let request = || CreateShareRequest {
            password: None,
            expires_in_seconds: None,
            allow_write: Some(true),
            allow_photo_mode: None,
        };
        let made = |uid: u32| {
            let state = state.clone();
            async move {
                json(
                    create_share(State(state), Path(2), as_user(uid), Json(request()))
                        .await
                        .unwrap()
                        .into_response(),
                )
                .await["token"]
                    .as_str()
                    .unwrap()
                    .to_string()
            }
        };
        let carols = made(3000).await;
        assert_ne!(carols, "alice-secret-token");
        assert_eq!(state.system.get_share(&carols).unwrap().unwrap().created_by, 3000);
        // Her own share with the same settings is still reused.
        assert_eq!(made(3000).await, carols);
        assert_eq!(made(1000).await, "alice-secret-token");
    }

    #[tokio::test]
    async fn a_writer_revokes_through_the_handle_and_a_reader_cannot() {
        let state = test_state();
        seed(&state);
        let handle = listed(&state, 3000).await[0]["handle"]
            .as_str()
            .unwrap()
            .to_string();
        assert_ne!(handle, crate::common::util::sign_access_token("alice-secret-token", ""));

        let denied = delete_share(State(state.clone()), Path(handle.clone()), as_user(2000)).await;
        assert_eq!(denied.err().unwrap().status(), StatusCode::FORBIDDEN);
        assert!(state.system.get_share("alice-secret-token").unwrap().is_some());

        delete_share(State(state.clone()), Path(handle), as_user(3000))
            .await
            .unwrap();
        assert!(state.system.get_share("alice-secret-token").unwrap().is_none());
    }

    /// SD-43: a link made by an account the directory no longer has serves
    /// nothing (and takes no password), while the directory is there to say
    /// so; a directory that does not answer is not taken for everyone leaving.
    #[tokio::test]
    async fn a_share_whose_creator_has_left_the_directory_is_not_served() {
        use crate::common::directory_accounts::ScriptedDirectory;
        let mut state = test_state();
        seed(&state);
        let served = |state: &Arc<ApiState>| load_public_share_record(state, "alice-secret-token", None).is_ok();
        assert!(served(&state), "a directory that has everyone");

        // alice (1000) is gone; the directory answers.
        crate::api::test_support::set_directory(&mut state, ScriptedDirectory::of(&[2000, 3000], Some(true)).directory());
        let gone = load_public_share_record(&state, "alice-secret-token", None).err().unwrap();
        assert_eq!(gone.status(), StatusCode::NOT_FOUND);
        let verify = verify_public_share(
            State(state.clone()),
            Path("alice-secret-token".to_string()),
            axum::http::HeaderMap::new(),
            Json(VerifyShareRequest { password: None }),
        )
        .await;
        assert_eq!(verify.err().unwrap().status(), StatusCode::NOT_FOUND);

        // The same lookups with the directory silent: served.
        crate::api::test_support::set_directory(&mut state, ScriptedDirectory::of(&[2000, 3000], Some(false)).directory());
        assert!(served(&state));
        // ... and with no group to ask.
        crate::api::test_support::set_directory(&mut state, ScriptedDirectory::of(&[2000, 3000], None).directory());
        assert!(served(&state));
        // alice still there: served.
        crate::api::test_support::set_directory(&mut state, ScriptedDirectory::of(&[1000], Some(true)).directory());
        assert!(served(&state));
    }

    /// SE-77: inode numbers are sequential, so answering 403 for what the
    /// caller cannot see and 404 for what is not there told which numbers
    /// exist. A file nobody named bob on answers as a number that is not
    /// there; only what he can see answers 403 (create) or 200 (list).
    #[tokio::test]
    async fn an_inode_the_caller_cannot_see_answers_as_one_that_is_not_there() {
        let state = test_state();
        seed(&state);
        // 5: alice's private file (no ACL). 6: the same, with bob on Read.
        let private = make_inode(5, ROOT_INODE, "private.txt", FileKind::File, 1000);
        state.metadata.save_inode(Arc::new(private)).unwrap();
        state.metadata.link_child(ROOT_INODE, "private.txt", 5).unwrap();
        let mut shared = make_inode(6, ROOT_INODE, "shared.txt", FileKind::File, 1000);
        shared.acl.entries.insert("2000".into(), vec![Permission::Read]);
        state.metadata.save_inode(Arc::new(shared)).unwrap();
        state.metadata.link_child(ROOT_INODE, "shared.txt", 6).unwrap();

        let request = || CreateShareRequest {
            password: None,
            expires_in_seconds: None,
            allow_write: None,
            allow_photo_mode: None,
        };
        let created = |ino: u64, uid: u32| {
            let state = state.clone();
            async move {
                create_share(State(state), Path(ino), as_user(uid), Json(request()))
                    .await
                    .err()
                    .map(|error| error.status())
            }
        };
        let listing = |ino: u64, uid: u32| {
            let state = state.clone();
            async move {
                list_shares(State(state), Path(ino), as_user(uid))
                    .await
                    .err()
                    .map(|error| error.status())
            }
        };

        assert_eq!(listing(5, 2000).await, Some(StatusCode::NOT_FOUND));
        assert_eq!(listing(99, 2000).await, Some(StatusCode::NOT_FOUND));
        assert_eq!(created(5, 2000).await, Some(StatusCode::NOT_FOUND));
        assert_eq!(created(99, 2000).await, Some(StatusCode::NOT_FOUND));
        // No share was made by the refused asks.
        assert!(state.system.list_shares_for_inode(5).unwrap().is_empty());

        // What bob can see but not write is still a 403 to make, a list to read.
        assert_eq!(created(6, 2000).await, Some(StatusCode::FORBIDDEN));
        assert_eq!(listing(6, 2000).await, None);
        // The owner and an administrator are not turned away.
        assert_eq!(created(5, 1000).await, None);
        assert_eq!(listing(5, 1000).await, None);
        assert_eq!(listing(5, 0).await, None);
    }
}

#[cfg(test)]
mod public_disclosure_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::{Share, ROOT_INODE};

    fn gallery(token: &str, scope: SharePhotoScope) -> crate::api::photos::PhotoAccess {
        crate::api::photos::PhotoAccess::gallery_for_test(token, scope, 1000)
    }

    fn asset_at(virtual_path: &str) -> PhotoAsset {
        serde_json::from_value(serde_json::json!({
            "id": 7, "file_uuid": "u-7", "ino": 70, "virtual_path": virtual_path,
            "filename": "a.jpg", "media_type": "image", "extension": "jpg", "size": 1,
            "has_faces": false, "face_count": 0,
            "photo_index_status": "ready", "derivative_status": "ready",
        }))
        .unwrap()
    }

    #[test]
    fn a_shared_gallery_never_names_the_folders_above_the_share() {
        let root = SharePhotoScope::Directory {
            virtual_path: "/home/alice/trips".to_string(),
        };
        let response = gallery("tok", root).asset_response(asset_at("/home/alice/trips/2026/a.jpg"));
        assert_eq!(response.asset.virtual_path, "/2026/a.jpg");
        let json = serde_json::to_string(&response).unwrap();
        assert!(!json.contains("/home/alice"), "{json}");
    }

    /// A photo whose path is not below the share's root (a hard link whose
    /// first name is elsewhere) is shown by its file name, not by the path
    /// that names the creator's folders.
    #[test]
    fn a_photo_outside_the_root_is_shown_by_its_file_name() {
        let root = SharePhotoScope::Directory { virtual_path: "/home/alice/trips".to_string() };
        let response = gallery("tok", root).asset_response(asset_at("/home/bob/secret-project/a.jpg"));
        assert_eq!(response.asset.virtual_path, "/a.jpg");
        let json = serde_json::to_string(&response).unwrap();
        assert!(!json.contains("bob") && !json.contains("secret-project"), "{json}");
    }

    /// PA-256: a shared gallery's search hands on the moment a video
    /// matched, as the owner's does; a listing carries no such key.
    #[test]
    fn a_shared_search_hit_keeps_the_moment_the_video_matched() {
        let root = SharePhotoScope::Directory {
            virtual_path: "/home/alice/trips".to_string(),
        };
        let mut video = asset_at("/home/alice/trips/clip.mp4");
        video.media_type = "video".to_string();
        let mut hit = gallery("tok", root.clone()).asset_response(video.clone());
        hit.match_frame_ms = Some(261_000);
        let json = serde_json::to_value(&hit).unwrap();
        assert_eq!(json["match_frame_ms"], 261_000);
        assert_eq!(json["virtual_path"], "/clip.mp4");

        let listed = serde_json::to_value(gallery("tok", root).asset_response(video)).unwrap();
        assert!(listed.get("match_frame_ms").is_none());
    }

    /// AR-24: a shared photo's file URLs are the file's own routes from the
    /// share's root (`file_routes`). They named `content?uuid=` and
    /// `thumbnail?uuid=` after those routes were gone.
    #[tokio::test]
    async fn a_shared_photo_names_the_files_own_routes() {
        use tower::ServiceExt;
        let root = SharePhotoScope::Directory { virtual_path: "/home/alice/trips".to_string() };
        let photo = asset_at("/home/alice/trips/a.jpg");
        let uuid = photo.file_uuid.clone();
        let json = serde_json::to_value(gallery("tok", root).asset_response(photo)).unwrap();
        assert_eq!(json["content_url"], format!("/api/v1/public/shares/tok/files/{uuid}"));
        assert_eq!(json["thumbnail_url"], format!("/api/v1/public/shares/tok/files/{uuid}/thumbnail?v=0"));
        assert_eq!(json["preview_url"], "/api/v1/public/shares/tok/photos/assets/7/preview?v=0");
        // Routes the router has: the handler answers (no such share), not
        // the fallback's bare 404.
        let state = crate::api::test_support::test_state();
        // The folder listing's preview of a file is the file's route too.
        let listed = public_share_preview_url("tok", &uuid);
        assert_eq!(listed, format!("/api/v1/public/shares/tok/files/{uuid}/preview"));
        for url in ["content_url", "thumbnail_url", "preview_url"].map(|key| json[key].as_str().unwrap()).into_iter().chain([listed.as_str()]) {
            let request = axum::http::Request::get(url).body(axum::body::Body::empty()).unwrap();
            let response = crate::api::build_router(state.clone()).oneshot(request).await.unwrap();
            let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let error: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(error["message"], "Share not found", "{url}");
        }
    }

    /// security-review-2026-10-06.md SR-72: a shared file's transcript names
    /// its path inside the share, not the creator's folders above it (the
    /// summary takes the same path, and drops the index's owner and ACL:
    /// `api::ai`'s tests).
    #[tokio::test]
    async fn a_shared_files_transcript_names_only_the_path_inside_the_share() {
        let state = test_state();
        for (id, parent, name, kind) in [
            (2u64, ROOT_INODE, "home", FileKind::Directory),
            (3, 2, "alice", FileKind::Directory),
            (4, 3, "talk.mp3", FileKind::File),
        ] {
            state.metadata.save_inode(Arc::new(make_inode(id, parent, name, kind, 1000))).unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        }
        state
            .media_metadata_store
            .upsert_transcription(
                "uuid-4",
                4,
                &serde_json::json!({"transcription": {"text": "hello", "chunks": [{"start": 0.0, "end": 1.0, "text": "hello"}]}}),
                crate::stores::media_metadata::ContentFingerprint { version: 0 },
            )
            .unwrap();
        state.system.create_share(Share {
                token: "tok".into(),
                target: ShareTarget::Tree(3),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: false,
            })
            .unwrap();

        // The owner's handler, on the share's path (`file_routes`, AR-24).
        use tower::ServiceExt;
        let request = axum::http::Request::get("/api/v1/public/shares/tok/files/uuid-4/transcript")
            .body(axum::body::Body::empty())
            .unwrap();
        let response = crate::api::build_router(state).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["path"], "/talk.mp3");
        assert_eq!(json["units"][0]["path"], "/talk.mp3");
        assert_eq!(json["units"][0]["source_text"], "hello");
        let text = json.to_string();
        assert!(!text.contains("/home/alice"), "{text}");
    }
}

#[cfg(test)]
mod album_share_write_tests {
    use super::*;
    use crate::api::test_support::{seed_photo_asset, test_state};
    use crate::common::inode::Permission;

    fn as_user(uid: u32) -> crate::api::util::AuthUid {
        crate::api::util::AuthUid(uid)
    }

    async fn share(state: &Arc<ApiState>, album_id: i64, uid: u32) -> (StatusCode, serde_json::Value) {
        let request = CreateShareRequest {
            password: None,
            expires_in_seconds: None,
            allow_write: None,
            allow_photo_mode: None,
        };
        let response = create_photo_album_share(State(state.clone()), Path(album_id), as_user(uid), Json(request))
            .await
            .into_response();
        let status = response.status();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null))
    }

    async fn add(state: &Arc<ApiState>, album_id: i64, uid: u32, asset_id: i64) -> StatusCode {
        let request: crate::api::photos::PhotoAlbumItemsRequest =
            serde_json::from_value(serde_json::json!({ "asset_ids": [asset_id] })).unwrap();
        crate::api::photos::add_album_items(as_user(uid), Path(album_id), State(state.clone()), Json(request))
            .await
            .into_response()
            .status()
    }

    /// security-review-2026-10-06.md SR-57: an album share needs Write on
    /// every photo in it, as a file or folder share needs Write on what it
    /// shares; while it is shared, a photo its owner may only read cannot
    /// go in.
    #[tokio::test]
    async fn a_shared_album_holds_only_photos_its_owner_may_write() {
        let state = test_state();
        for (ino, name, owner, readers) in [
            (10u64, "mine.jpg", 20_001u32, Vec::<&str>::new()),
            (11, "theirs-readable.jpg", 20_002, vec!["20001"]),
            (12, "mine-too.jpg", 20_001, Vec::new()),
        ] {
            seed_photo_asset(&state, ino, name, "image", None);
            let mut inode = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
            inode.owner_uid = owner;
            for reader in readers {
                inode.acl.entries.insert(reader.to_string(), vec![Permission::Read]);
            }
            state.metadata.save_inode(Arc::new(inode)).unwrap();
        }
        let album = state.photo_store.create_album(20_001, "trip".into(), None).unwrap();
        assert_eq!(add(&state, album.id, 20_001, 10).await, StatusCode::OK);
        assert_eq!(add(&state, album.id, 20_001, 11).await, StatusCode::OK, "not shared yet");

        let (status, body) = share(&state, album.id, 20_001).await;
        assert_eq!(status, StatusCode::FORBIDDEN);
        assert_eq!(body["error"], "album_photo_not_writable");
        assert!(state.system.list_shares_for_photo_album(album.id).unwrap().is_empty());

        state.photo_store.remove_album_items(album.id, 20_001, &[11]).unwrap();
        let (status, body) = share(&state, album.id, 20_001).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        assert!(body["token"].is_string());

        assert_eq!(add(&state, album.id, 20_001, 11).await, StatusCode::FORBIDDEN, "shared now");
        assert_eq!(add(&state, album.id, 20_001, 12).await, StatusCode::OK);
        assert_eq!(state.photo_store.list_album_asset_ids(album.id, 20_001).unwrap().len(), 2);
    }

    /// SC-38: sharing an album and adding to it each check and write under
    /// one lock, so neither can slip between the other's check and write.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn sharing_and_adding_wait_for_each_other() {
        let state = test_state();
        for (ino, name, owner, readers) in [
            (10u64, "mine.jpg", 20_001u32, Vec::<&str>::new()),
            (11, "theirs-readable.jpg", 20_002, vec!["20001"]),
        ] {
            seed_photo_asset(&state, ino, name, "image", None);
            let mut inode = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
            inode.owner_uid = owner;
            for reader in readers {
                inode.acl.entries.insert(reader.to_string(), vec![Permission::Read]);
            }
            state.metadata.save_inode(Arc::new(inode)).unwrap();
        }
        // An add waits while a share is being made; once the share is in,
        // the photo it may only read is refused.
        let album = state.photo_store.create_album(20_001, "a".into(), None).unwrap();
        let held = state.album_sharing.lock(album.id).await;
        let adding = tokio::spawn({
            let state = state.clone();
            async move { add(&state, album.id, 20_001, 11).await }
        });
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(!adding.is_finished());
        state.system.create_share(Share {
                token: "album-tok".into(),
                target: ShareTarget::Album(album.id),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 20_001,
                allow_write: false,
                allow_photo_mode: true,
            })
            .unwrap();
        drop(held);
        assert_eq!(adding.await.unwrap(), StatusCode::FORBIDDEN);

        // A share waits while a photo is being added; once the photo is in,
        // the share is refused.
        let album = state.photo_store.create_album(20_001, "b".into(), None).unwrap();
        state.photo_store.add_album_items(album.id, 20_001, &[10]).unwrap();
        let held = state.album_sharing.lock(album.id).await;
        let sharing = tokio::spawn({
            let state = state.clone();
            async move { share(&state, album.id, 20_001).await }
        });
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(!sharing.is_finished());
        state.photo_store.add_album_items(album.id, 20_001, &[11]).unwrap();
        drop(held);
        let (status, body) = sharing.await.unwrap();
        assert_eq!(status, StatusCode::FORBIDDEN, "{body}");
        assert!(state.system.list_shares_for_photo_album(album.id).unwrap().is_empty());
    }

    /// SR-58: an album share still resolves a uuid by its listing (the only
    /// share whose entries live elsewhere in the tree); a folder share walks
    /// up from the file instead (`uuid_outside_the_share_subtree_is_rejected`).
    #[test]
    fn an_album_share_resolves_only_the_photos_it_lists() {
        let state = test_state();
        seed_photo_asset(&state, 10, "in-album.jpg", "image", None);
        seed_photo_asset(&state, 11, "not-in-album.jpg", "image", None);
        let album = state.photo_store.create_album(1000, "trip".into(), None).unwrap();
        state.photo_store.add_album_items(album.id, 1000, &[10]).unwrap();
        let share = Share {
            token: "tok".into(),
            target: ShareTarget::Album(album.id),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: true,
        };
        let root = ShareNode::Album(load_shared_album(&state, &share, album.id).unwrap());
        assert_eq!(resolve_shared_inode_by_uuid(&state, &root, "uuid-10", 1000).unwrap().id, 10);
        let refused = resolve_shared_inode_by_uuid(&state, &root, "uuid-11", 1000).unwrap_err();
        assert_eq!(refused.status(), StatusCode::NOT_FOUND);
    }

    /// SE-36: a reference inside an album share's photo is walked from the
    /// album, one synthetic folder with the photos it lists, and not from the
    /// photo's real folder: the album's own other photos are reachable, the
    /// real folder's other names and everything above the album are the same
    /// 404.
    #[test]
    fn a_reference_in_an_album_share_walks_from_the_album() {
        let state = test_state();
        seed_photo_asset(&state, 10, "in-album.jpg", "image", None);
        seed_photo_asset(&state, 11, "also-in-album.jpg", "image", None);
        seed_photo_asset(&state, 12, "not-in-album.jpg", "image", None);
        let album = state.photo_store.create_album(1000, "trip".into(), None).unwrap();
        state.photo_store.add_album_items(album.id, 1000, &[10, 11]).unwrap();
        let share = Share {
            token: "tok".into(),
            target: ShareTarget::Album(album.id),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: true,
        };
        let root = ShareNode::Album(load_shared_album(&state, &share, album.id).unwrap());
        let walk = |reference: &str| {
            resolve_shared_relative(&state, &root, "uuid-10", reference, 1000)
                .map(|inode| inode.id)
                .map_err(|e| e.status())
        };
        assert_eq!(walk("also-in-album.jpg"), Ok(11));
        assert_eq!(walk("./in-album.jpg"), Ok(10));
        // The real folder holds `not-in-album.jpg` beside both photos, but
        // the album does not list it.
        assert_eq!(walk("not-in-album.jpg"), Err(StatusCode::NOT_FOUND));
        // The album is the floor: nothing above it, and a way out and back
        // in is no different.
        for reference in ["..", "../x", "../also-in-album.jpg", "../../x", "a/../../also-in-album.jpg"] {
            assert_eq!(walk(reference), Err(StatusCode::NOT_FOUND), "{reference}");
        }
        // A photo that is not in the album is no base.
        let refused = resolve_shared_relative(&state, &root, "uuid-12", "in-album.jpg", 1000);
        assert_eq!(refused.err().map(|e| e.status()), Some(StatusCode::NOT_FOUND));
    }

    /// SD-77: the lock is the album's own, so one album being shared (or
    /// added to) does not hold up another's.
    #[tokio::test]
    async fn the_sharing_lock_is_per_album() {
        let state = test_state();
        seed_photo_asset(&state, 10, "mine.jpg", "image", None);
        let busy = state.photo_store.create_album(1000, "busy".into(), None).unwrap();
        let other = state.photo_store.create_album(1000, "other".into(), None).unwrap();
        state.photo_store.add_album_items(other.id, 1000, &[10]).unwrap();
        let held = state.album_sharing.lock(busy.id).await;
        let (status, body) = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            share(&state, other.id, 1000),
        )
        .await
        .expect("another album's share waited for this album's lock");
        assert_eq!(status, StatusCode::OK, "{body}");
        drop(held);
        // The table of locks forgets albums nobody holds.
        let _ = state.album_sharing.lock(busy.id).await;
    }

    /// SD-77: the check of a whole album is done before the lock; inside it
    /// only a photo that is not among those already checked is looked at.
    #[tokio::test]
    async fn only_photos_not_yet_checked_are_checked_again() {
        let state = test_state();
        for (ino, owner) in [(10u64, 20_001u32), (11, 20_002)] {
            seed_photo_asset(&state, ino, &format!("p{ino}.jpg"), "image", None);
            let mut inode = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
            inode.owner_uid = owner;
            inode.acl.entries.insert("20001".to_string(), vec![Permission::Read]);
            state.metadata.save_inode(Arc::new(inode)).unwrap();
        }
        let album = state.photo_store.create_album(20_001, "a".into(), None).unwrap();
        state.photo_store.add_album_items(album.id, 20_001, &[10, 11]).unwrap();
        // 11 is only readable: refused when it is looked at ...
        assert!(album_assets_not_writable(&state, album.id, 20_001, HashSet::new())
            .await
            .unwrap()
            .is_err());
        // ... and passed over when it was already checked, which is the
        // lock's second look (the first one saw it).
        let seen: HashSet<i64> = state
            .photo_store
            .list_album_asset_ids(album.id, 20_001)
            .unwrap()
            .into_iter()
            .collect();
        let again = album_assets_not_writable(&state, album.id, 20_001, seen.clone())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(again, seen);
    }
}

#[cfg(test)]
mod album_share_listing_tests {
    use super::*;
    use crate::api::test_support::{seed_photo_asset, test_state};
    use crate::common::inode::Permission;

    /// The listing of an album share as it was made before SD-14: each photo's
    /// row, inode, visibility and index rule read one after another.
    fn listing_one_photo_at_a_time(
        state: &Arc<ApiState>,
        owner_uid: u32,
        album_id: i64,
    ) -> (Vec<(String, u64)>, u64) {
        let mut names: std::collections::BTreeMap<String, u64> = Default::default();
        let mut out = Vec::new();
        let mut total = 0;
        for asset_id in state.photo_store.list_album_asset_ids(album_id, owner_uid).unwrap() {
            let Some(asset) = state.photo_store.get_asset(asset_id).unwrap() else { continue };
            let Some(inode) = state.metadata.get_inode(asset.ino).unwrap() else { continue };
            if !crate::services::access::check_visible(state, &inode, owner_uid)
                || !state.photo_store.asset_index_visible_for_user(owner_uid, &asset).unwrap_or(true)
            {
                continue;
            }
            let name = unique_album_child_name(&names, &asset.filename, asset.id);
            names.insert(name.clone(), inode.id);
            total += inode.size;
            out.push((name, inode.id));
        }
        (out, total)
    }

    fn seed(state: &Arc<ApiState>) -> i64 {
        // 10, 12 and 14: the album owner's. 11: another user's, not shared
        // with them. 13: theirs, but a type their index leaves out.
        // 15: another user's that shares it with them.
        for (ino, name, owner, reader) in [
            (10u64, "a.jpg", 20_001u32, false),
            (11, "b.jpg", 20_002, false),
            (12, "c.png", 20_001, false),
            (13, "d.gif", 20_001, false),
            (14, "e.jpg", 20_001, false),
            (15, "f.jpg", 20_002, true),
        ] {
            seed_photo_asset(state, ino, name, "image", None);
            let mut inode = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
            inode.owner_uid = owner;
            inode.size = 100 + ino;
            if reader {
                inode.acl.entries.insert("20001".to_string(), vec![Permission::Read]);
            }
            state.metadata.save_inode(Arc::new(inode)).unwrap();
        }
        state
            .photo_store
            .save_user_index_settings(20_001, "blacklist".into(), vec![], vec![("gif".into(), false)])
            .unwrap();
        let album = state.photo_store.create_album(20_001, "trip".into(), None).unwrap();
        // Added in an order that is not the ino order.
        state.photo_store.add_album_items(album.id, 20_001, &[14, 10, 11, 15, 12, 13]).unwrap();
        album.id
    }

    #[test]
    fn the_one_query_listing_is_what_the_photo_by_photo_listing_was() {
        let state = test_state();
        let album_id = seed(&state);
        let (names, total) = listing_one_photo_at_a_time(&state, 20_001, album_id);
        assert_eq!(
            names.iter().map(|(_, ino)| *ino).collect::<Vec<_>>(),
            vec![14, 10, 15, 12],
            "the fixture: what the owner sees, in the album's order"
        );
        assert_eq!(album_share_entries(&state, 20_001, album_id).unwrap(), names);
        assert_eq!(album_share_total_size(&state, 20_001, album_id).unwrap(), total);
        // The share's page gives the album that size.
        let share = Share {
            token: "t".into(),
            target: ShareTarget::Album(album_id),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 20_001,
            allow_write: false,
            allow_photo_mode: true,
        };
        let root = ShareNode::Album(load_shared_album(&state, &share, album_id).unwrap());
        assert_eq!(build_public_share_info(&state, "t", &share, &root).unwrap().size, total);
    }

    #[test]
    fn a_name_in_the_album_resolves_to_its_photo_and_a_hidden_one_does_not() {
        let state = test_state();
        let album_id = seed(&state);
        let share = Share {
            token: "t".into(),
            target: ShareTarget::Album(album_id),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 20_001,
            allow_write: false,
            allow_photo_mode: true,
        };
        let root = ShareNode::Album(load_shared_album(&state, &share, album_id).unwrap());
        let found = resolve_shared_inode(&state, &root, Some(&"c.png".to_string()), 20_001).unwrap();
        assert_eq!(found.id, 12);
        for hidden in ["b.jpg", "d.gif", "nope.jpg"] {
            let refused = resolve_shared_inode(&state, &root, Some(&hidden.to_string()), 20_001).unwrap_err();
            assert_eq!(refused.status(), StatusCode::NOT_FOUND, "{hidden}");
        }
    }

    /// SD-14: what remains of an album's scan runs on a blocking thread, with
    /// a heavy read slot (given back when the scan ends).
    #[tokio::test]
    async fn a_scan_runs_off_the_async_worker_and_gives_back_its_slot() {
        let here = std::thread::current().id();
        for gated in [false, true] {
            let there = scan_share(gated, || Ok(std::thread::current().id())).await.unwrap();
            assert_ne!(here, there);
        }
        let failed: Result<(), _> =
            scan_share(true, || Err(AppError::not_found("gone".to_string()))).await;
        assert_eq!(failed.unwrap_err().status(), StatusCode::NOT_FOUND);
        // The slot is back: scans go on being admitted.
        for _ in 0..20 {
            scan_share(true, || Ok(())).await.unwrap();
        }
    }

    /// `?uuid=`: a lookup of the photo in the album, not the album's whole
    /// listing; the same answers as the listing gave.
    #[test]
    fn membership_by_uuid_matches_the_listing() {
        let state = test_state();
        let album_id = seed(&state);
        let share = Share {
            token: "t".into(),
            target: ShareTarget::Album(album_id),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 20_001,
            allow_write: false,
            allow_photo_mode: true,
        };
        let root = ShareNode::Album(load_shared_album(&state, &share, album_id).unwrap());
        let listed: Vec<u64> = album_share_entries(&state, 20_001, album_id).unwrap().into_iter().map(|(_, ino)| ino).collect();
        for ino in [10u64, 11, 12, 13, 14, 15] {
            let answer = resolve_shared_inode_by_uuid(&state, &root, &format!("uuid-{ino}"), 20_001);
            assert_eq!(answer.is_ok(), listed.contains(&ino), "photo {ino}");
        }
    }
}

#[cfg(test)]
mod share_reuse_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;

    fn as_user(uid: u32) -> crate::api::util::AuthUid {
        crate::api::util::AuthUid(uid)
    }

    fn seed(state: &Arc<ApiState>) {
        state.metadata.save_inode(Arc::new(make_inode(40, ROOT_INODE, "doc.txt", FileKind::File, 1000))).unwrap();
        state.metadata.link_child(ROOT_INODE, "doc.txt", 40).unwrap();
    }

    async fn create(
        state: &Arc<ApiState>,
        password: Option<&str>,
        expires_in_seconds: Option<u64>,
    ) -> Result<String, AppError> {
        let request = CreateShareRequest {
            password: password.map(str::to_string),
            expires_in_seconds,
            allow_write: None,
            allow_photo_mode: None,
        };
        let response = create_share(State(state.clone()), Path(40), as_user(1000), Json(request))
            .await?
            .into_response();
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        Ok(json["token"].as_str().unwrap().to_string())
    }

    fn share_row(token: &str, hash: Option<&str>, expires_at: Option<u64>) -> Share {
        Share {
            token: token.to_string(),
            target: ShareTarget::Tree(40),
            password_hash: hash.map(str::to_string),
            expires_at,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: false,
        }
    }

    #[tokio::test]
    async fn the_same_settings_give_back_the_same_share() {
        let state = test_state();
        seed(&state);
        let plain = create(&state, None, None).await.unwrap();
        assert_eq!(create(&state, None, None).await.unwrap(), plain);
        let locked = create(&state, Some("pw"), None).await.unwrap();
        assert_ne!(locked, plain);
        assert_eq!(create(&state, Some("pw"), None).await.unwrap(), locked);
        // Another password is another share.
        let other = create(&state, Some("other"), None).await.unwrap();
        assert_ne!(other, locked);
        assert_eq!(state.system.list_shares_for_inode(40).unwrap().len(), 3);
    }

    /// SD-30: shares that differ in the cheap settings never reach Argon2.
    /// A lookup against many password shares of another expiry takes less
    /// than one check does.
    #[tokio::test]
    async fn the_cheap_settings_are_compared_before_any_argon2() {
        let hash = crate::common::util::hash_password("pw");
        let started = std::time::Instant::now();
        assert!(crate::common::util::verify_password("pw", &hash));
        let one_check = started.elapsed();

        let mine: Vec<Share> = (0..50)
            .map(|i| share_row(&format!("t{i}"), Some(&hash), Some(1_000 + i)))
            .collect();
        let started = std::time::Instant::now();
        let found = find_reusable_share(&mine, |share| share.expires_at == Some(5), Some("pw")).await;
        assert!(found.is_none());
        assert!(started.elapsed() < one_check, "{:?} vs {:?}", started.elapsed(), one_check);

        // A share without a password never matches a request with one, nor
        // the other way round, and neither costs a check.
        let plain = vec![share_row("plain", None, None)];
        let started = std::time::Instant::now();
        assert!(find_reusable_share(&plain, |_| true, Some("pw")).await.is_none());
        assert_eq!(find_reusable_share(&plain, |_| true, None).await.unwrap().token, "plain");
        let locked = vec![share_row("locked", Some(&hash), None)];
        assert!(find_reusable_share(&locked, |_| true, None).await.is_none());
        assert!(started.elapsed() < one_check);
        // And the one that matches is the one found among several.
        let two = vec![
            share_row("first", Some(&crate::common::util::hash_password("nope")), None),
            share_row("second", Some(&hash), None),
        ];
        assert_eq!(find_reusable_share(&two, |_| true, Some("pw")).await.unwrap().token, "second");
    }

    #[tokio::test]
    async fn one_user_cannot_pile_up_shares_on_one_item() {
        let state = test_state();
        seed(&state);
        for i in 0..MAX_OWN_SHARES_PER_TARGET {
            let expires = (i > 0).then_some(10_000 + i as u64);
            state.system.create_share(share_row(&format!("t{i}"), None, expires)).unwrap();
        }
        // A request for settings that already exist is answered; one that
        // would be the 101st is not.
        assert_eq!(create(&state, None, None).await.unwrap(), "t0");
        let refused = create(&state, None, Some(7)).await.unwrap_err();
        assert_eq!(refused.status(), StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(state.system.list_shares_for_inode(40).unwrap().len(), MAX_OWN_SHARES_PER_TARGET);
    }

    #[tokio::test]
    async fn a_users_shares_in_all_are_capped() {
        let state = test_state();
        seed(&state);
        for i in 0..MAX_SHARES_PER_USER {
            state.system.create_share(share_row(&format!("u{i}"), None, Some(10_000 + i as u64))).unwrap();
        }
        assert_eq!(state.system.count_shares_created_by(1000).unwrap(), MAX_SHARES_PER_USER);
        assert_eq!(state.system.count_shares_created_by(2000).unwrap(), 0);
        assert_eq!(ensure_share_quota(&state, 1000, 0).unwrap_err().status(), StatusCode::TOO_MANY_REQUESTS);
        assert!(ensure_share_quota(&state, 2000, 0).is_ok());
    }
}

#[cfg(test)]
mod share_search_scope_tests {
    use super::*;
    use crate::api::test_support::{make_inode, seed_photo_asset, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;

    fn visitor(state: &Arc<ApiState>, token: &str) -> crate::api::photos::PhotoAccess {
        crate::api::photos::PhotoAccess::share_for_test(state, token, &axum::http::HeaderMap::new()).unwrap()
    }

    /// security-review-fixes-2026-10-06.md SR-21: a shared folder's search is held
    /// to the folder in SQL. A filter the visitor chooses (a place, a folder
    /// above the share) neither finds nor counts the creator's photos
    /// outside it, nor anyone else's.
    #[tokio::test]
    async fn a_shared_folders_search_counts_only_the_folder() {
        let state = test_state();
        state.metadata.save_inode(Arc::new(make_inode(30, ROOT_INODE, "trips", FileKind::Directory, 1000))).unwrap();
        state.metadata.link_child(ROOT_INODE, "trips", 30).unwrap();
        seed_photo_asset(&state, 31, "beach.jpg", "image", Some("病院"));
        state.metadata.unlink_child(ROOT_INODE, "beach.jpg").unwrap();
        state.metadata.link_child(30, "beach.jpg", 31).unwrap();
        for ino in 40..60u64 {
            seed_photo_asset(&state, ino, &format!("private-{ino}.jpg"), "image", Some("病院"));
        }
        state.system.create_share(Share {
                token: "tok".into(),
                target: ShareTarget::Tree(30),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: true,
            })
            .unwrap();
        let search = |body: serde_json::Value| {
            let state = state.clone();
            async move {
                let response = crate::api::photos::search_unified::search_photos(
                    visitor(&state, "tok"),
                    State(state.clone()),
                    Query(Default::default()),
                    Json(serde_json::from_value(body).unwrap()),
                )
                .await
                .unwrap()
                .into_response();
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                serde_json::from_slice::<serde_json::Value>(&body).unwrap()
            }
        };

        let page = search(serde_json::json!({"places": ["病院"], "limit": 5})).await;
        assert_eq!(page["assets"].as_array().unwrap().len(), 1, "{page}");
        assert_eq!(page["assets"][0]["id"], 31);
        assert_eq!((page["next_offset"].as_i64(), page["has_more"].as_bool()), (Some(1), Some(false)));
        let page = search(serde_json::json!({"places": ["病院"], "dir_prefixes": ["/"], "limit": 5})).await;
        assert_eq!(page["next_offset"], 1, "{page}");
        let page = search(serde_json::json!({"dir_prefixes": ["/private-41.jpg"], "limit": 5})).await;
        assert_eq!((page["assets"].as_array().map(Vec::len), page["next_offset"].as_i64()), (Some(0), Some(0)), "{page}");
    }

    /// AR-67: a name in the query is a chip in a shared gallery as it is in
    /// the owner's — not a filter ANDed on. Both find the same photos for the
    /// same words, and both name the person.
    #[tokio::test]
    async fn a_name_in_a_shared_search_finds_what_the_owners_search_finds() {
        let state = test_state();
        seed_photo_asset(&state, 31, "佐藤と海.jpg", "image", None);
        seed_photo_asset(&state, 32, "佐藤の家.jpg", "image", None);
        let face = state.photo_store.seed_face_for_tests(31, "face_sato");
        let sato = state
            .photo_store
            .create_person("佐藤".to_string(), Vec::new(), vec![face])
            .unwrap();
        state.system.create_share(Share {
                token: "tok".into(),
                target: ShareTarget::Tree(ROOT_INODE),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: true,
            })
            .unwrap();
        let body = serde_json::json!({"query": "佐藤", "limit": 10});
        let ids = |page: &serde_json::Value| {
            let mut ids: Vec<i64> = page["assets"]
                .as_array()
                .unwrap()
                .iter()
                .map(|asset| asset["id"].as_i64().unwrap())
                .collect();
            ids.sort_unstable();
            ids
        };
        let shared = crate::api::photos::search_unified::search_photos(
            visitor(&state, "tok"),
            State(state.clone()),
            Query(Default::default()),
            Json(serde_json::from_value(body.clone()).unwrap()),
        )
        .await
        .unwrap()
        .into_response();
        let shared: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(shared.into_body(), usize::MAX).await.unwrap()).unwrap();
        let owner = crate::api::photos::search_unified::search_photos(
            crate::api::photos::PhotoAccess::owner_for_test(1000),
            State(state.clone()),
            Query(Default::default()),
            Json(serde_json::from_value(body).unwrap()),
        )
        .await
        .unwrap()
        .into_response();
        let owner: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(owner.into_body(), usize::MAX).await.unwrap()).unwrap();
        assert_eq!(ids(&shared), ids(&owner), "shared {shared} owner {owner}");
        assert_eq!(ids(&shared), vec![31, 32], "{shared}");
        assert_eq!(shared["resolved_people"][0]["id"], sato.id);
    }

    /// architecture-review-photo-search-entry-2026-10-18.md: a typed name is
    /// offered from the scope's people. The owner is offered their person
    /// on a photo outside the shared folder; the share's visitor, searching
    /// the same words, is not.
    #[tokio::test]
    async fn a_typed_name_is_offered_from_the_scopes_people() {
        let state = test_state();
        state.metadata.save_inode(Arc::new(make_inode(30, ROOT_INODE, "trips", FileKind::Directory, 1000))).unwrap();
        state.metadata.link_child(ROOT_INODE, "trips", 30).unwrap();
        seed_photo_asset(&state, 31, "beach.jpg", "image", None);
        state.metadata.unlink_child(ROOT_INODE, "beach.jpg").unwrap();
        state.metadata.link_child(30, "beach.jpg", 31).unwrap();
        seed_photo_asset(&state, 41, "home.jpg", "image", None);
        let inside = state.photo_store.seed_face_for_tests(31, "face_inside");
        let outside = state.photo_store.seed_face_for_tests(41, "face_outside");
        let hanako = state.photo_store.create_person("佐藤 花子".to_string(), Vec::new(), vec![inside]).unwrap();
        let jiro = state.photo_store.create_person("佐藤 次郎".to_string(), Vec::new(), vec![outside]).unwrap();
        state.system.create_share(Share {
                token: "tok".into(),
                target: ShareTarget::Tree(30),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: true,
            })
            .unwrap();
        let offered = |access: crate::api::photos::PhotoAccess, query: &str| {
            let state = state.clone();
            let body = serde_json::json!({"query": query, "limit": 5});
            async move {
                let response = crate::api::photos::search_unified::search_photos(
                    access,
                    State(state),
                    Query(Default::default()),
                    Json(serde_json::from_value(body).unwrap()),
                )
                .await
                .unwrap()
                .into_response();
                let page: serde_json::Value =
                    serde_json::from_slice(&axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
                page["resolved_people"].as_array().unwrap().iter().map(|person| person["id"].as_i64().unwrap()).collect::<Vec<_>>()
            }
        };
        let owner = || crate::api::photos::PhotoAccess::owner_for_test(1000);
        assert_eq!(offered(owner(), "次郎").await, vec![jiro.id]);
        assert!(offered(visitor(&state, "tok"), "次郎").await.is_empty(), "not the share's");
        assert_eq!(offered(owner(), "佐藤").await, vec![jiro.id, hanako.id], "by name: 次 before 花");
        assert_eq!(offered(visitor(&state, "tok"), "佐藤").await, vec![hanako.id]);
    }

    /// AR-24: a shared gallery has the places of the photos it shows — and
    /// only of those — addressed through the share. Its map picker asked for
    /// this and got a 404.
    #[tokio::test]
    async fn a_shared_folder_has_the_places_of_its_own_photos() {
        let state = test_state();
        state.metadata.save_inode(Arc::new(make_inode(30, ROOT_INODE, "trips", FileKind::Directory, 1000))).unwrap();
        state.metadata.link_child(ROOT_INODE, "trips", 30).unwrap();
        seed_photo_asset(&state, 31, "beach.jpg", "image", Some("海"));
        state.metadata.unlink_child(ROOT_INODE, "beach.jpg").unwrap();
        state.metadata.link_child(30, "beach.jpg", 31).unwrap();
        seed_photo_asset(&state, 41, "private.jpg", "image", Some("山"));
        state.system.create_share(Share {
                token: "tok".into(),
                target: ShareTarget::Tree(30),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: true,
            })
            .unwrap();
        let response = crate::api::photos::places::list_place_options(visitor(&state, "tok"), State(state.clone()))
        .await
        .unwrap()
        .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let places: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let labels: Vec<&str> = places["places"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|place| place["label"].as_str())
            .collect();
        assert_eq!(labels, ["海"], "{places}");
        let cover = places["places"][0]["cover"]["thumbnail_url"].as_str().unwrap();
        assert!(cover.starts_with("/api/v1/public/shares/tok/"), "{cover}");
    }
}

#[cfg(test)]
mod nameless_share_root_tests {
    use super::*;
    use crate::api::test_support::{seed_photo_asset, test_state};
    use crate::common::metadata::ROOT_INODE;

    fn share_of(state: &Arc<ApiState>, token: &str, inode_id: u64) {
        state.system.create_share(Share {
                token: token.into(),
                target: ShareTarget::Tree(inode_id),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: false,
            })
            .unwrap();
    }

    /// What a visitor's request for `/photos/assets/{asset}<sub>` answers,
    /// through the router (the share is resolved before the handler).
    async fn status_of(state: &Arc<ApiState>, token: &str, asset: i64, sub: &str) -> StatusCode {
        use tower::ServiceExt;
        let uri = format!("/api/v1/public/shares/{token}/photos/assets/{asset}{sub}");
        let request = axum::http::Request::get(uri).body(axum::body::Body::empty()).unwrap();
        crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status()
    }

    async fn status_of_detail(state: &Arc<ApiState>, token: &str, asset: i64) -> StatusCode {
        status_of(state, token, asset, "").await
    }

    async fn status_of_preview(state: &Arc<ApiState>, token: &str, asset: i64) -> StatusCode {
        status_of(state, token, asset, "/preview").await
    }

    /// security-review-2026-10-12.md SE-24: a share whose root lost its last
    /// name (unlinked while a handle is open, or waiting in the removal
    /// queue) has no path. The photo scope was `/`, the whole library of
    /// its creator, so the link of one photo opened every other photo.
    #[tokio::test]
    async fn a_share_root_without_a_name_does_not_widen_to_the_library() {
        let state = test_state();
        seed_photo_asset(&state, 31, "beach.jpg", "image", None);
        seed_photo_asset(&state, 40, "private-40.jpg", "image", None);
        share_of(&state, "f", 31);

        assert_eq!(status_of_detail(&state, "f", 40).await, StatusCode::NOT_FOUND);
        assert_eq!(status_of_detail(&state, "f", 31).await, StatusCode::OK);

        // The name goes; the inode stays, as it does while a handle is open.
        state.metadata.unlink_child(ROOT_INODE, "beach.jpg").unwrap();
        assert!(state.metadata.get_inode(31).unwrap().is_some());
        assert_eq!(state.metadata.get_path(31).unwrap(), None);

        assert_eq!(status_of_detail(&state, "f", 40).await, StatusCode::NOT_FOUND);
        assert_eq!(status_of_preview(&state, "f", 40).await, StatusCode::NOT_FOUND);
        // The nameless root is not served either, as the file or as a photo.
        assert_eq!(status_of_detail(&state, "f", 31).await, StatusCode::NOT_FOUND);
        let scope = ensure_photo_share_asset_context(&state, "f", &axum::http::HeaderMap::new());
        assert!(scope.is_err(), "no scope is made for a root with no path");
        // The scope's own check, without load_public_share ahead of it: the
        // two refuse a nameless root separately, and either one alone must.
        let inode = state.metadata.get_inode(31).unwrap().unwrap();
        assert_eq!(
            share_photo_scope_for_inode(&state, &inode).err().map(|error| error.status()),
            Some(StatusCode::NOT_FOUND)
        );
        assert_eq!(
            load_public_share(&state, "f", None).err().map(|error| error.status()),
            Some(StatusCode::NOT_FOUND)
        );
    }

    /// The share of the whole tree is the one whose path is `/` on purpose.
    #[tokio::test]
    async fn a_share_of_the_root_folder_still_covers_the_library() {
        let state = test_state();
        seed_photo_asset(&state, 40, "private-40.jpg", "image", None);
        share_of(&state, "all", ROOT_INODE);
        assert_eq!(status_of_detail(&state, "all", 40).await, StatusCode::OK);
    }
}

#[cfg(test)]
mod share_photo_path_oracle_tests {
    use super::*;
    use crate::api::test_support::{make_inode, seed_photo_asset, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;

    /// A tree the visitor sees only the part of:
    /// /alice/secret-project/trip/beach.jpg and .../trip/sub/deep.jpg, shared
    /// from `trip`. They see `/beach.jpg` and `/sub/deep.jpg`.
    fn seeded() -> Arc<ApiState> {
        let state = test_state();
        let dirs = [(10u64, ROOT_INODE, "alice"), (11, 10, "secret-project"), (12, 11, "trip"), (13, 12, "sub")];
        for (ino, parent, name) in dirs {
            state.metadata.save_inode(Arc::new(make_inode(ino, parent, name, FileKind::Directory, 1000))).unwrap();
            state.metadata.link_child(parent, name, ino).unwrap();
        }
        for (ino, name, parent) in [(21u64, "beach.jpg", 12u64), (22, "deep.jpg", 13)] {
            seed_photo_asset(&state, ino, name, "image", None);
            state.metadata.unlink_child(ROOT_INODE, name).unwrap();
            state.metadata.link_child(parent, name, ino).unwrap();
            // A move re-indexes the photo, as the event worker does.
            let text = state.photo_store.search_text_for_asset(ino as i64).unwrap().unwrap();
            state.photo_store.update_search_text(ino as i64, &text).unwrap();
        }
        let album = state.photo_store.create_album(1000, "mine".into(), None).unwrap();
        state.photo_store.add_album_items(album.id, 1000, &[21, 22]).unwrap();
        for (token, target) in [("tok", ShareTarget::Tree(12)), ("album", ShareTarget::Album(album.id))] {
            state.system.create_share(Share {
                    token: token.into(),
                    target,
                    password_hash: None,
                    expires_at: None,
                    created_at: 0,
                    created_by: 1000,
                    allow_write: false,
                    allow_photo_mode: true,
                })
                .unwrap();
        }
        state
    }

    async fn body_json(response: axum::response::Response) -> serde_json::Value {
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    /// The ids a visitor's search with this body returns.
    async fn searched(state: &Arc<ApiState>, token: &str, body: serde_json::Value) -> Vec<i64> {
        let visitor = crate::api::photos::PhotoAccess::share_for_test(state, token, &axum::http::HeaderMap::new()).unwrap();
        let response = crate::api::photos::search_unified::search_photos(
            visitor,
            State(state.clone()),
            Query(Default::default()),
            Json(serde_json::from_value(body).unwrap()),
        )
        .await
        .unwrap()
        .into_response();
        let mut ids: Vec<i64> = body_json(response).await["assets"]
            .as_array()
            .unwrap()
            .iter()
            .map(|asset| asset["id"].as_i64().unwrap())
            .collect();
        ids.sort_unstable();
        ids
    }

    /// SE-55: a visitor's search with a query too long to search is a 400,
    /// before the share's gate is built; a short one still answers.
    #[tokio::test]
    async fn a_visitors_search_refuses_a_query_past_the_limits() {
        let state = seeded();
        for query in ["a".repeat(513), "x".repeat(200_000)] {
            let visitor =
                crate::api::photos::PhotoAccess::share_for_test(&state, "tok", &axum::http::HeaderMap::new()).unwrap();
            let refused = crate::api::photos::search_unified::search_photos(
                visitor,
                State(state.clone()),
                Query(Default::default()),
                Json(serde_json::from_value(serde_json::json!({ "query": query })).unwrap()),
            )
            .await;
            assert_eq!(refused.err().map(|error| error.status()), Some(StatusCode::BAD_REQUEST));
        }
        assert_eq!(searched(&state, "tok", serde_json::json!({})).await, vec![21, 22]);
    }

    /// SE-5: words, places and folders are matched against the path the
    /// response shows, so one naming a folder above the share finds nothing,
    /// whatever its case. An album's photos show their file name alone, so no
    /// folder name matches, and a folder filter has nothing to name.
    #[tokio::test]
    async fn a_shared_searchs_filters_do_not_see_the_folders_above_the_share() {
        let state = seeded();
        for hidden in ["secret-project", "alice", "trip"] {
            assert!(searched(&state, "tok", serde_json::json!({"places": [hidden]})).await.is_empty());
            assert!(searched(&state, "album", serde_json::json!({"places": [hidden]})).await.is_empty());
        }
        for hidden in [
            "/alice",
            "/alice/secret-project",
            "/alice/secret-project/trip",
            "/alice/secret-project/trip/sub",
            "/../trip/sub",
            "/sub/../../trip",
            "/other",
        ] {
            assert!(searched(&state, "tok", serde_json::json!({"dir_prefixes": [hidden]})).await.is_empty(), "{hidden}");
        }
        assert_eq!(searched(&state, "tok", serde_json::json!({"dir_prefixes": ["/"]})).await, vec![21, 22]);
        // Words reach the lexical index, which holds the folders above each
        // photo (the vector retrievers have no index here to answer).
        for hidden in ["secret-project", "SECRET-PROJECT"] {
            assert!(searched(&state, "tok", serde_json::json!({"query": hidden})).await.is_empty(), "{hidden}");
        }
        assert_eq!(searched(&state, "tok", serde_json::json!({"query": "beach"})).await, vec![21]);
        assert_eq!(searched(&state, "tok", serde_json::json!({"places": ["sub"]})).await, vec![22]);
        assert_eq!(searched(&state, "tok", serde_json::json!({"dir_prefixes": ["/sub"]})).await, vec![22]);
        assert_eq!(searched(&state, "album", serde_json::json!({"dir_prefixes": ["/alice"]})).await, vec![21, 22]);
    }

    /// The lexical index holds the two folders above each photo, so a word
    /// naming one found the share's photos. Judged on what the visitor sees.
    #[tokio::test]
    async fn the_lexical_index_is_judged_on_what_the_visitor_sees() {
        let state = seeded();
        let store = &state.photo_store;
        let below = PathMatch::BelowRoot("/alice/secret-project/trip".to_string());
        // The owner's search still finds a photo by the folders above it
        // (the two above the file).
        assert_eq!(store.search_fts_seen_as("secret-project", 300, None, &PathMatch::Absolute).unwrap(), vec![21]);
        for hidden in ["secret-project", "secret project", "SECRET-PROJECT", "trip"] {
            assert!(store.search_fts_seen_as(hidden, 300, None, &below).unwrap().is_empty(), "{hidden}");
            assert!(store.search_fts_seen_as(hidden, 300, None, &PathMatch::Hidden).unwrap().is_empty(), "{hidden}");
        }
        assert_eq!(store.search_fts_seen_as("beach", 300, None, &below).unwrap(), vec![21]);
        assert_eq!(store.search_fts_seen_as("sub", 300, None, &below).unwrap(), vec![22]);
        assert!(store.search_fts_seen_as("sub", 300, None, &PathMatch::Hidden).unwrap().is_empty());
        assert_eq!(store.search_fts_seen_as("deep", 300, None, &PathMatch::Hidden).unwrap(), vec![22]);
        // Words ANDed: one visible and one hidden does not match.
        assert!(store.search_fts_seen_as("beach alice", 300, None, &below).unwrap().is_empty());
    }

    /// A word that is only a hidden folder name must not use up the cut: of
    /// more photos than the cut, the ones that match what is visible are
    /// still found.
    #[tokio::test]
    async fn hidden_matches_do_not_crowd_out_visible_ones() {
        let state = seeded();
        let store = &state.photo_store;
        seed_trip_crowd(&state);
        let page = store.search_fts("trip", 3, None).unwrap();
        assert!(page.iter().all(|ino| !(50..53).contains(ino)), "the cut is full of hidden matches: {page:?}");

        let below = PathMatch::BelowRoot("/alice/secret-project/trip".to_string());
        let mut found = store.search_fts_seen_as("trip", 3, None, &below).unwrap();
        found.sort_unstable();
        assert_eq!(found, vec![50, 51, 52]);
    }

    /// 12 photos that hold the share's own folder name only in their path,
    /// ranked first, and 3 that hold it in a caption
    /// (security-review-2026-10-12.md SE-5): a word the visitor sees only on
    /// the latter.
    fn seed_trip_crowd(state: &Arc<ApiState>) {
        let store = &state.photo_store;
        let into_trip = |ino: u64| {
            let name = format!("p{ino}.jpg");
            seed_photo_asset(state, ino, &name, "image", None);
            state.metadata.unlink_child(ROOT_INODE, &name).unwrap();
            state.metadata.link_child(12, &name, ino).unwrap();
            store.search_text_for_asset(ino as i64).unwrap().unwrap()
        };
        // `trip` is the share's own folder: it matches these only through
        // the path, and their short documents rank first.
        for ino in 30..42u64 {
            let text = into_trip(ino);
            store.update_search_text(ino as i64, &text).unwrap();
        }
        // These have it in a caption, among other words.
        let filler = (0..40).map(|n| format!("filler{n}")).collect::<Vec<_>>().join(" ");
        for ino in 50..53u64 {
            into_trip(ino);
            let caption = crate::stores::media_metadata::ImageCaptionRecord {
                caption_text: format!("{filler} trip"),
                caption_model: "m".into(),
                caption_provider: "p".into(),
                keywords: Vec::new(),
            };
            state
                .media_metadata_store
                .upsert_image_caption(
                    &format!("uuid-{ino}"),
                    &caption,
                    crate::stores::media_metadata::ContentFingerprint::of(
                        &state.metadata.get_inode(ino).unwrap().unwrap(),
                    ),
                )
                .unwrap();
            let text = store.search_text_for_asset(ino as i64).unwrap().unwrap();
            store.update_search_text(ino as i64, &text).unwrap();
        }
    }

    /// 46d (SE-5): of the photos a visitor's word matches, the best are taken
    /// from the documents the visitor sees. The stored index counts the
    /// folders above each photo, so a photo in a folder of the word's name
    /// ranked ahead of one that has the word as plainly in what is shown.
    #[tokio::test]
    async fn the_visitors_ranking_does_not_count_hidden_folder_names() {
        let state = seeded();
        let store = &state.photo_store;
        // 61 sits in a folder of a different name, 62 in `sunset`; both hold the
        // word in a caption of the same length, and the file names are as long.
        for (ino, parent, name) in [(70u64, ROOT_INODE, "misc"), (71, ROOT_INODE, "sunset")] {
            state.metadata.save_inode(Arc::new(make_inode(ino, parent, name, FileKind::Directory, 1000))).unwrap();
            state.metadata.link_child(parent, name, ino).unwrap();
        }
        for (ino, folder) in [(61u64, 70u64), (62, 71)] {
            let name = format!("IMG_00{ino}.jpg");
            seed_photo_asset(&state, ino, &name, "image", None);
            state.metadata.unlink_child(ROOT_INODE, &name).unwrap();
            state.metadata.link_child(folder, &name, ino).unwrap();
            let caption = crate::stores::media_metadata::ImageCaptionRecord {
                caption_text: "a quiet sunset".into(),
                caption_model: "m".into(),
                caption_provider: "p".into(),
                keywords: Vec::new(),
            };
            state
                .media_metadata_store
                .upsert_image_caption(
                    &format!("uuid-{ino}"),
                    &caption,
                    crate::stores::media_metadata::ContentFingerprint::of(&state.metadata.get_inode(ino).unwrap().unwrap()),
                )
                .unwrap();
            let text = store.search_text_for_asset(ino as i64).unwrap().unwrap();
            store.update_search_text(ino as i64, &text).unwrap();
        }
        // The stored index puts 62 first, the folder naming the word as well.
        assert_eq!(store.search_fts("sunset", 1, None).unwrap(), vec![62]);
        // The visitor sees two equal documents: the order is the id's, in whichever
        // size of cut.
        for limit in [1, 2, 300] {
            let found = store.search_fts_seen_as("sunset", limit, None, &PathMatch::Hidden).unwrap();
            assert_eq!(found, vec![61, 62][..(limit as usize).min(2)], "limit {limit}");
        }
    }

    /// The scan stops at its bound: a visitor's word that only the hidden
    /// folder name matches, ahead of a visible match, cannot make it read
    /// the whole share. Within the bound the visible photos are found; a
    /// bound that cuts the scan short loses them (the search degrades).
    #[tokio::test]
    async fn the_visible_scan_stops_at_its_bound() {
        let state = seeded();
        let store = &state.photo_store;
        seed_trip_crowd(&state);
        let below = PathMatch::BelowRoot("/alice/secret-project/trip".to_string());
        // 12 hidden-only hits come first (and 2 from the seeded photos'
        // folder, which `trip` also names): 14 ahead of the visible three.
        let mut within = store.search_fts_seen_as_within("trip", 3, None, &below, 100).unwrap();
        within.sort_unstable();
        assert_eq!(within, vec![50, 51, 52]);
        assert!(store.search_fts_seen_as_within("trip", 3, None, &below, 6).unwrap().is_empty());
        // Never past the bound, whatever the page size.
        assert!(store.search_fts_seen_as_within("trip", 3, None, &below, 14).unwrap().is_empty());
        assert!(store.search_fts_seen_as_within("trip", 300, None, &below, 4).unwrap().is_empty());
    }

    #[test]
    fn the_visible_path_is_the_same_in_rust_and_in_sql() {
        let below = PathMatch::BelowRoot("/アリス/旅".to_string());
        assert_eq!(below.visible_path("/アリス/旅/海/a.jpg", "a.jpg"), "海/a.jpg");
        assert_eq!(below.visible_path("/アリス/旅/a.jpg", "a.jpg"), "a.jpg");
        // Named elsewhere (a hard link): the file name alone.
        assert_eq!(below.visible_path("/other/旅/a.jpg", "a.jpg"), "a.jpg");
        assert_eq!(below.visible_path("/アリス/旅", "旅"), "旅");
        assert_eq!(PathMatch::BelowRoot("/".to_string()).visible_path("/x/a.jpg", "a.jpg"), "x/a.jpg");
        assert_eq!(PathMatch::Hidden.visible_path("/x/a.jpg", "a.jpg"), "a.jpg");

        let conn = rusqlite::Connection::open_in_memory().unwrap();
        for (path_match, virtual_path, filename) in [
            (below.clone(), "/アリス/旅/海/a.jpg", "a.jpg"),
            (below.clone(), "/アリス/旅/a.jpg", "a.jpg"),
            (below.clone(), "/other/旅/a.jpg", "a.jpg"),
            (below.clone(), "/アリス/旅", "旅"),
            (below.clone(), "/アリス/旅行/b.jpg", "b.jpg"),
            (PathMatch::BelowRoot("/".to_string()), "/x/a.jpg", "a.jpg"),
            (PathMatch::BelowRoot("/it's".to_string()), "/it's/a.jpg", "a.jpg"),
            (PathMatch::Hidden, "/x/a.jpg", "a.jpg"),
            (PathMatch::Absolute, "/x/a.jpg", "a.jpg"),
        ] {
            let (expression, bound) = path_match.sql_expression();
            // The expression's placeholders come first in the text.
            let sql = format!("SELECT {expression} FROM (SELECT ? AS virtual_path, ? AS filename)");
            let mut values: Vec<Box<dyn rusqlite::ToSql>> = bound;
            values.push(Box::new(virtual_path.to_string()));
            values.push(Box::new(filename.to_string()));
            let from_sql: String = conn
                .query_row(&sql, rusqlite::params_from_iter(values.iter().map(|v| &**v)), |row| row.get(0))
                .unwrap();
            assert_eq!(from_sql, path_match.visible_path(virtual_path, filename), "{path_match:?} {virtual_path}");
        }
    }
}

#[cfg(test)]
mod empty_password_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;

    /// PA-145: a file share created with an empty password has none, as an
    /// album share does; it used to store the hash of "".
    #[tokio::test]
    async fn an_empty_password_is_no_password() {
        let state = test_state();
        state.metadata.save_inode(Arc::new(make_inode(40, ROOT_INODE, "doc.txt", FileKind::File, 1000))).unwrap();
        state.metadata.link_child(ROOT_INODE, "doc.txt", 40).unwrap();
        let request = CreateShareRequest {
            password: Some(String::new()),
            expires_in_seconds: None,
            allow_write: None,
            allow_photo_mode: None,
        };
        create_share(State(state.clone()), Path(40), crate::api::util::AuthUid(1000), Json(request))
            .await
            .map_err(|error| error.to_string())
            .unwrap();
        let shares = state.system.list_shares_for_inode(40).unwrap();
        assert_eq!(shares.len(), 1);
        assert!(shares[0].password_hash.is_none());
    }
}

#[cfg(test)]
mod content_security_policy_tests {
    use super::spa_content_security_policy;

    /// The /share page and every other page of the app carry the same
    /// policy: the setup sources the file the backend compiles in, and the
    /// Caddyfile uses the value.
    #[test]
    fn the_share_page_and_caddy_send_the_same_policy() {
        let script = crate::common::setup_script::setup_sources();
        assert!(script.contains("\nCONTENT_SECURITY_POLICIES=\"${RAG_TREE:-/opt/rag-system}/deploy/content-security-policies.env\"\n"));
        assert!(script.contains("\n  source \"$CONTENT_SECURITY_POLICIES\" || return 1\n"));
        assert!(script.contains(r#"Content-Security-Policy "${SPA_CONTENT_SECURITY_POLICY}""#));
        assert!(spa_content_security_policy().starts_with("script-src "));
    }

    /// The point of the policy: no inline script, nothing from elsewhere.
    #[test]
    fn the_policy_allows_scripts_from_this_server_only() {
        let script_src = spa_content_security_policy()
            .split(';')
            .map(str::trim)
            .find(|directive| directive.starts_with("script-src "))
            .unwrap();
        for source in script_src.split_whitespace().skip(1) {
            assert!(
                ["'self'", "'wasm-unsafe-eval'"].contains(&source),
                "script-src allows {source}"
            );
        }
    }
}

#[cfg(test)]
mod share_page_html_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;
    use axum::body::Body;
    use tower::ServiceExt;

    fn share(token: &str, password_hash: Option<String>) -> Share {
        Share {
            token: token.to_string(),
            target: ShareTarget::Tree(2),
            password_hash,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: false,
        }
    }

    async fn page(state: &Arc<ApiState>, token: &str) -> (axum::http::response::Parts, String) {
        let request = axum::http::Request::get(format!("/share/{token}"))
            .header(axum::http::header::HOST, "files.test")
            .header("x-forwarded-proto", "https")
            .body(Body::empty())
            .unwrap();
        let response = crate::api::build_router(state.clone()).oneshot(request).await.unwrap();
        let (parts, body) = response.into_parts();
        let body = axum::body::to_bytes(body, 1 << 20).await.unwrap();
        (parts, String::from_utf8(body.to_vec()).unwrap())
    }

    /// The /share page is made by the backend from the built app's index.html
    /// (the dev server answers /share itself, since its page needs inline
    /// scripts that the app's policy forbids; AR-28,
    /// architecture-review-share-page-2026-10-17.md): the Open Graph tags that
    /// a link preview reads, a title and a language of the share's own, the
    /// app's policy as a header, and for a password share none of the share's
    /// name until the cookie proves the password.
    #[tokio::test]
    async fn the_share_page_carries_the_open_graph_tags_and_the_apps_policy() {
        let site = std::env::temp_dir().join(format!("rag-share-page-site-{}", std::process::id()));
        std::fs::create_dir_all(&site).unwrap();
        std::fs::write(
            site.join("index.html"),
            "<!doctype html><html><head><title>app</title></head><body><div id=\"root\"></div></body></html>",
        )
        .unwrap();
        crate::common::env::set_for_test("FS_FRONTEND_SITE_DIR", Some(site.to_str().unwrap()));

        let state = test_state();
        let name = "q\"><script>alert(1)</script>.txt";
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, name, FileKind::File, 1000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, name, 2).unwrap();
        let open = "0123456789abcdef0123456789abcd21";
        let locked = "0123456789abcdef0123456789abcd22";
        state.system.create_share(share(open, None)).unwrap();
        state.system.create_share(share(locked, Some(crate::common::util::hash_password("pw")))).unwrap();

        let (parts, html) = page(&state, open).await;
        assert_eq!(parts.status, StatusCode::OK);
        assert_eq!(parts.headers[axum::http::header::CONTENT_TYPE], "text/html; charset=utf-8");
        assert_eq!(parts.headers[axum::http::header::CONTENT_SECURITY_POLICY], spa_content_security_policy());
        // The tags a link preview reads: the canonical URL is the request's
        // own origin and the token; the name is HTML-escaped, never markup.
        assert!(html.contains(&format!("<meta property=\"og:url\" content=\"https://files.test/share/{open}\" />")), "{html}");
        assert!(html.contains(&format!("<link rel=\"canonical\" href=\"https://files.test/share/{open}\" />")), "{html}");
        for tag in ["og:type", "og:site_name", "og:title", "og:description", "og:image", "og:image:alt", "og:locale"] {
            assert!(html.contains(&format!("<meta property=\"{tag}\" content=\"")), "{tag}: {html}");
        }
        for tag in ["twitter:card", "twitter:title", "twitter:description", "twitter:image", "description"] {
            assert!(html.contains(&format!("<meta name=\"{tag}\" content=\"")), "{tag}: {html}");
        }
        assert!(html.contains(&format!("content=\"https://files.test/api/v1/public/shares/{open}/files/uuid-2/preview\"")), "{html}");
        assert!(html.contains("q&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;.txt"), "{html}");
        assert!(!html.contains("<script>alert(1)"), "{html}");
        assert!(html.contains("<html lang=\""), "{html}");
        assert!(!html.contains("<title>app</title>"), "{html}");
        // The built page is kept whole.
        assert!(html.contains("<div id=\"root\"></div>"), "{html}");

        // A password share shows a link preview nothing of what it shares.
        let (parts, html) = page(&state, locked).await;
        assert_eq!(parts.status, StatusCode::OK);
        assert_eq!(parts.headers[axum::http::header::CONTENT_SECURITY_POLICY], spa_content_security_policy());
        assert!(!html.contains("<script") && !html.contains(".txt"), "{html}");
        assert!(html.contains("og:title"), "{html}");
        // Its image is the instance's own icon, not a preview of the file.
        assert!(html.contains("content=\"https://files.test/api/v1/public/branding/icon-512x512.png\""), "{html}");

        crate::common::env::set_for_test("FS_FRONTEND_SITE_DIR", None);
        let _ = std::fs::remove_dir_all(&site);
    }
}

#[cfg(test)]
mod share_upload_body_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;
    use axum::body::Body;
    use std::sync::atomic::{AtomicBool, Ordering};
    use tower::ServiceExt;

    const BOUNDARY: &str = "sr3-boundary";

    fn multipart_body(path: &str) -> Vec<u8> {
        format!(
            "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"path\"\r\n\r\n{path}\r\n\
             --{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\r\n\r\nhello\r\n\
             --{BOUNDARY}--\r\n"
        )
        .into_bytes()
    }

    /// POST an upload through the real router; whether the body was read.
    async fn upload(state: &Arc<ApiState>, token: &str, path: &str, cookie: Option<&str>) -> (StatusCode, bool) {
        let read = Arc::new(AtomicBool::new(false));
        let body = {
            let (read, body) = (read.clone(), multipart_body(path));
            Body::from_stream(futures::stream::once(async move {
                read.store(true, Ordering::SeqCst);
                Ok::<_, std::io::Error>(axum::body::Bytes::from(body))
            }))
        };
        let mut request = axum::http::Request::post(format!("/api/v1/public/shares/{token}/upload"))
            .header(
                axum::http::header::CONTENT_TYPE,
                format!("multipart/form-data; boundary={BOUNDARY}"),
            );
        if let Some(cookie) = cookie {
            request = request.header(axum::http::header::COOKIE, cookie);
        }
        let response = crate::api::build_router(state.clone())
            .oneshot(request.body(body).unwrap())
            .await
            .unwrap();
        (response.status(), read.load(Ordering::SeqCst))
    }

    fn share(token: &str, allow_write: bool, password_hash: Option<String>) -> Share {
        Share {
            token: token.to_string(),
            target: ShareTarget::Tree(2),
            password_hash,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write,
            allow_photo_mode: false,
        }
    }

    /// SR-3: a share that does not take uploads is refused before any of
    /// the body is read; the steering fields of one that does are capped.
    #[tokio::test]
    async fn a_share_upload_checks_the_share_before_reading_the_body() {
        let state = test_state();
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
        let hash = crate::common::util::hash_password("pw");
        for (token, allow_write, password) in [
            ("0123456789abcdef0123456789abcd01", false, None),
            ("0123456789abcdef0123456789abcd02", true, Some(hash.clone())),
            ("0123456789abcdef0123456789abcd03", true, None),
        ] {
            state.system.create_share(share(token, allow_write, password)).unwrap();
        }

        let missing = "0123456789abcdef0123456789abcdff";
        assert_eq!(upload(&state, missing, "", None).await, (StatusCode::NOT_FOUND, false));
        let read_only = "0123456789abcdef0123456789abcd01";
        assert_eq!(upload(&state, read_only, "", None).await, (StatusCode::FORBIDDEN, false));
        let locked = "0123456789abcdef0123456789abcd02";
        assert_eq!(upload(&state, locked, "", None).await, (StatusCode::UNAUTHORIZED, false));
        // With the unlock cookie it gets as far as reading the body.
        let cookie = format!("share_{locked}={}", crate::common::util::sign_access_token(locked, &hash));
        let (_, read) = upload(&state, locked, "missing", Some(&cookie)).await;
        assert!(read);

        let writable = "0123456789abcdef0123456789abcd03";
        let too_long = "a".repeat(crate::api::upload::UPLOAD_CONTROL_FIELD_LIMIT + 1);
        assert_eq!(upload(&state, writable, &too_long, None).await.0, StatusCode::PAYLOAD_TOO_LARGE);
        let (status, read) = upload(&state, writable, "missing", None).await;
        assert!(read);
        assert_ne!(status, StatusCode::PAYLOAD_TOO_LARGE);
    }

    /// SC-41: with the share's unlock cookie, a change comes from this site
    /// or is refused before its body is read; without it, the share's own
    /// checks decide.
    #[tokio::test]
    async fn a_change_with_the_share_cookie_comes_from_this_site() {
        let state = test_state();
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
        let hash = crate::common::util::hash_password("pw");
        let locked = "0123456789abcdef0123456789abcd05";
        state.system.create_share(share(locked, true, Some(hash.clone()))).unwrap();
        let cookie = format!("share_{locked}={}", crate::common::util::sign_access_token(locked, &hash));

        let send = |site: Option<&'static str>, cookie: Option<String>| {
            let state = state.clone();
            async move {
                let read = Arc::new(AtomicBool::new(false));
                let body = {
                    let (read, body) = (read.clone(), multipart_body("missing"));
                    Body::from_stream(futures::stream::once(async move {
                        read.store(true, Ordering::SeqCst);
                        Ok::<_, std::io::Error>(axum::body::Bytes::from(body))
                    }))
                };
                let mut request = axum::http::Request::post(format!("/api/v1/public/shares/{locked}/upload"))
                    .header(axum::http::header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"));
                if let Some(site) = site {
                    request = request
                        .header("sec-fetch-site", site)
                        .header(axum::http::header::ORIGIN, "http://other.example:8443");
                }
                if let Some(cookie) = cookie {
                    request = request.header(axum::http::header::COOKIE, cookie);
                }
                let status = crate::api::build_router(state)
                    .oneshot(request.body(body).unwrap())
                    .await
                    .unwrap()
                    .status();
                (status, read.load(Ordering::SeqCst))
            }
        };
        assert_eq!(send(Some("same-site"), Some(cookie.clone())).await, (StatusCode::FORBIDDEN, false));
        assert_eq!(send(Some("cross-site"), Some(cookie.clone())).await, (StatusCode::FORBIDDEN, false));
        let (status, read) = send(Some("same-origin"), Some(cookie.clone())).await;
        assert_ne!(status, StatusCode::FORBIDDEN);
        assert!(read);
        // Without the cookie it is held to the same rule (SD-53: the cookie's
        // name was looked for in the path as sent, which a `%61` in the token
        // got around) ...
        assert_eq!(send(Some("same-site"), None).await, (StatusCode::FORBIDDEN, false));
        let other = format!("share_0123456789abcdef0123456789abcd06={}", "x");
        assert_eq!(send(Some("same-site"), Some(other)).await, (StatusCode::FORBIDDEN, false));
        // ... and from this site, with no cookie, the share asks for its password.
        assert_eq!(send(Some("same-origin"), None).await, (StatusCode::UNAUTHORIZED, false));
    }

    /// SD-53: a token written with a percent escape reaches the same share
    /// in the handler, so it is held to the same-site rule too.
    #[tokio::test]
    async fn an_escaped_token_does_not_get_around_the_same_site_rule() {
        let state = test_state();
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
        let hash = crate::common::util::hash_password("pw");
        let locked = "0123456789abcdef0123456789abcd0a";
        state.system.create_share(share(locked, true, Some(hash.clone()))).unwrap();
        let cookie = format!("share_{locked}={}", crate::common::util::sign_access_token(locked, &hash));
        // "...0a" written "...%30a": the same token once decoded.
        let escaped = format!("{}%30a", &locked[..31]);
        for (path_token, expected) in [(locked.to_string(), StatusCode::FORBIDDEN), (escaped, StatusCode::FORBIDDEN)] {
            let request = axum::http::Request::post(format!("/api/v1/public/shares/{path_token}/upload"))
                .header(axum::http::header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
                .header("sec-fetch-site", "same-site")
                .header(axum::http::header::ORIGIN, "http://other.example:8443")
                .header(axum::http::header::COOKIE, cookie.clone())
                .body(Body::from(multipart_body("missing")))
                .unwrap();
            let status = crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status();
            assert_eq!(status, expected, "{path_token}");
        }
    }

    /// Upload `name` holding "hello" to the top of the share.
    async fn upload_named(state: &Arc<ApiState>, token: &str, name: &str) -> StatusCode {
        let body = format!(
            "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n\r\nhello\r\n\
             --{BOUNDARY}--\r\n"
        );
        let request = axum::http::Request::post(format!("/api/v1/public/shares/{token}/upload"))
            .header(axum::http::header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
            .body(Body::from(body))
            .unwrap();
        crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status()
    }

    /// security-review-fixes-2026-10-07.md SC-40: a writable share counts what it
    /// takes, refuses past its limit, and does not count what failed to go in.
    #[tokio::test]
    async fn a_share_counts_its_uploads_and_stops_at_its_limit() {
        let token = "0123456789abcdef0123456789abcd04";
        let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();

        let (state, pool) = crate::api::test_support::test_state_with_pool();
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
        state.system.create_share(share(token, true, None)).unwrap();
        assert_eq!(upload_named(&state, token, "a.txt").await, StatusCode::CREATED);
        assert_eq!(state.share_uploads.usage(token).unwrap(), (5, 1));
        // Fill the share's allowance to the last 4 bytes: "hello" is 5.
        assert!(state.share_uploads.reserve(token, limits.max_bytes - 9, limits).unwrap());
        assert_eq!(upload_named(&state, token, "b.txt").await, StatusCode::INSUFFICIENT_STORAGE);
        assert!(state.metadata.lookup(2, "b.txt").unwrap().is_none());
        let _ = std::fs::remove_dir_all(pool);

        // No pool to import into: the upload fails and is not counted.
        let state = test_state();
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
        state.system.create_share(share(token, true, None)).unwrap();
        assert_eq!(upload_named(&state, token, "a.txt").await, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(state.share_uploads.usage(token).unwrap(), (0, 0));
    }

    /// POST `body` (JSON, or a chunk's bytes) to a share's route: the status
    /// and the answer.
    async fn post_share(state: &Arc<ApiState>, token: &str, route: &str, body: Body, json: bool) -> (StatusCode, serde_json::Value) {
        let mut request = axum::http::Request::post(format!("/api/v1/public/shares/{token}/{route}"));
        if json {
            request = request.header(axum::http::header::CONTENT_TYPE, "application/json");
        }
        let response = crate::api::build_router(state.clone()).oneshot(request.body(body).unwrap()).await.unwrap();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
    }

    async fn open_session(state: &Arc<ApiState>, token: &str) -> (StatusCode, String) {
        let (status, answer) = post_share(state, token, "upload/init", Body::from("{}"), true).await;
        (status, answer["upload_id"].as_str().unwrap_or_default().to_string())
    }

    async fn send_chunk(state: &Arc<ApiState>, token: &str, id: &str, index: u32, bytes: &'static [u8]) -> StatusCode {
        post_share(state, token, &format!("upload/chunk/{id}?index={index}"), Body::from(bytes), false).await.0
    }

    async fn finish(state: &Arc<ApiState>, token: &str, id: &str, name: &str, total_chunks: u32) -> StatusCode {
        let body = serde_json::json!({ "filename": name, "total_chunks": total_chunks }).to_string();
        post_share(state, token, &format!("upload/finish/{id}"), Body::from(body), true).await.0
    }

    /// shared-upload-chunks-2026-10-18.md: a share takes a file in chunks.
    /// The session holds one file of the share's allowance from its opening
    /// and each chunk's bytes (a chunk sent again counts once); a finished
    /// session keeps what its file used, a given-up or failed one gives it
    /// all back. Another share, or a user's session, cannot reach it.
    #[tokio::test]
    async fn a_share_takes_a_file_in_chunks_and_counts_it_once() {
        let token = "0123456789abcdef0123456789abcd0b";
        let other = "0123456789abcdef0123456789abcd0c";
        let read_only = "0123456789abcdef0123456789abcd0d";
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
        state.system.create_share(share(token, true, None)).unwrap();
        state.system.create_share(share(other, true, None)).unwrap();
        state.system.create_share(share(read_only, false, None)).unwrap();

        assert_eq!(open_session(&state, read_only).await.0, StatusCode::FORBIDDEN);

        let (status, id) = open_session(&state, token).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(state.share_uploads.usage(token).unwrap(), (0, 1));
        assert_eq!(send_chunk(&state, token, &id, 0, b"hel").await, StatusCode::OK);
        assert_eq!(send_chunk(&state, token, &id, 1, b"lo").await, StatusCode::OK);
        assert_eq!(send_chunk(&state, token, &id, 1, b"lo").await, StatusCode::OK);
        assert_eq!(state.share_uploads.usage(token).unwrap(), (5, 1));
        // Not this share's session, nor a user's.
        assert_eq!(send_chunk(&state, other, &id, 2, b"x").await, StatusCode::NOT_FOUND);
        let user_session = crate::api::upload::open_session(crate::api::upload::SessionOwner::User { uid: 1000 })
            .await
            .unwrap();
        assert_eq!(send_chunk(&state, token, &user_session, 0, b"x").await, StatusCode::NOT_FOUND);
        crate::api::upload::cleanup_temp_dir(&crate::api::upload::upload_temp_dir(&user_session)).await;

        assert_eq!(finish(&state, token, &id, "big.txt", 2).await, StatusCode::CREATED);
        let file = state.metadata.lookup(2, "big.txt").unwrap().expect("the file is in");
        assert_eq!(state.metadata.get_inode(file).unwrap().unwrap().size, 5);
        assert_eq!(state.share_uploads.usage(token).unwrap(), (5, 1));
        assert!(!crate::api::upload::upload_temp_dir(&id).exists());

        // Given up: the file and the bytes go back.
        let (_, id) = open_session(&state, token).await;
        assert_eq!(send_chunk(&state, token, &id, 0, b"more").await, StatusCode::OK);
        assert_eq!(state.share_uploads.usage(token).unwrap(), (9, 2));
        assert_eq!(post_share(&state, token, &format!("upload/abort/{id}"), Body::empty(), false).await.0, StatusCode::NO_CONTENT);
        assert_eq!(state.share_uploads.usage(token).unwrap(), (5, 1));
        assert!(!crate::api::upload::upload_temp_dir(&id).exists());

        // A finish that fails (the name is taken) gives it back as well.
        let (_, id) = open_session(&state, token).await;
        assert_eq!(send_chunk(&state, token, &id, 0, b"again").await, StatusCode::OK);
        assert_eq!(finish(&state, token, &id, "big.txt", 1).await, StatusCode::CONFLICT);
        assert_eq!(state.share_uploads.usage(token).unwrap(), (5, 1));
        assert!(!crate::api::upload::upload_temp_dir(&id).exists());

        // A share with no file left opens no session.
        let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();
        for _ in 1..limits.max_files {
            assert!(state.share_uploads.reserve(token, 0, limits).unwrap());
        }
        assert_eq!(open_session(&state, token).await.0, StatusCode::INSUFFICIENT_STORAGE);
        let _ = std::fs::remove_dir_all(pool);
    }

    /// POST /directories to a share: the status.
    async fn make_folder(state: &Arc<ApiState>, token: &str, path: &str, name: &str) -> StatusCode {
        let body = serde_json::json!({ "path": path, "name": name }).to_string();
        let request = axum::http::Request::post(format!("/api/v1/public/shares/{token}/directories"))
            .header(axum::http::header::CONTENT_TYPE, "application/json")
            .body(Body::from(body))
            .unwrap();
        crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status()
    }

    /// SD-12: a folder made through a writable share counts as one of the
    /// share's entries, is given back when it is not made, and stops at the
    /// share's limit.
    #[tokio::test]
    async fn a_share_counts_its_folders_and_stops_at_its_limit() {
        let token = "0123456789abcdef0123456789abcd07";
        let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
        state.system.create_share(share(token, true, None)).unwrap();

        assert!(make_folder(&state, token, "", "one").await.is_success());
        assert_eq!(state.share_uploads.usage(token).unwrap(), (0, 1));
        // A folder that was not made (it is there already) is not counted.
        assert_eq!(make_folder(&state, token, "", "one").await, StatusCode::CONFLICT);
        assert_eq!(state.share_uploads.usage(token).unwrap(), (0, 1));

        // Up to the last entry the share may take.
        for _ in 1..limits.max_files - 1 {
            assert!(state.share_uploads.reserve(token, 0, limits).unwrap());
        }
        assert!(make_folder(&state, token, "", "last").await.is_success());
        assert_eq!(make_folder(&state, token, "", "past").await, StatusCode::INSUFFICIENT_STORAGE);
        assert!(state.metadata.lookup(2, "past").unwrap().is_none());
        assert_eq!(state.share_uploads.usage(token).unwrap().1, limits.max_files);
        let _ = std::fs::remove_dir_all(pool);
    }

    /// SD-12: nested folders stop at the longest path a folder may have.
    #[tokio::test]
    async fn folders_nest_only_as_deep_as_the_path_limit_allows() {
        let token = "0123456789abcdef0123456789abcd08";
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
        state.system.create_share(share(token, true, None)).unwrap();
        let name = "n".repeat(crate::common::names::MAX_COMPONENT_BYTES);
        let mut path = String::new();
        let mut made = 0;
        let refused = loop {
            let status = make_folder(&state, token, &path, &name).await;
            if !status.is_success() {
                break status;
            }
            made += 1;
            assert!(made < 40, "no limit was reached");
            if !path.is_empty() {
                path.push('/');
            }
            path.push_str(&name);
        };
        assert_eq!(refused, StatusCode::BAD_REQUEST);
        // "/drop" and 255-byte names under it: 4096 bytes hold 15 of them.
        assert!((14..=16).contains(&made), "{made}");
        let _ = std::fs::remove_dir_all(pool);
    }
}

#[cfg(test)]
mod public_stream_tests {
    use super::*;
    use crate::api::test_support::{make_inode, seed_photo_asset, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;
    use axum::body::Body;
    use tower::ServiceExt;

    fn from(address: &str) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("x-rag-client-address", address.parse().unwrap());
        headers
    }

    fn share(token: &str, target: ShareTarget, password_hash: Option<String>) -> Share {
        Share {
            token: token.to_string(),
            target,
            password_hash,
            expires_at: None,
            created_at: 0,
            created_by: 20_001,
            allow_write: false,
            allow_photo_mode: true,
        }
    }

    async fn open(state: &Arc<ApiState>, token: &str, cookie: Option<&str>) -> axum::response::Response {
        let mut request = axum::http::Request::get(format!("/api/v1/public/shares/{token}/photos/events"));
        if let Some(cookie) = cookie {
            request = request.header(axum::http::header::COOKIE, cookie);
        }
        crate::api::build_router(state.clone())
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap()
    }

    /// Whether the body of `response` ends within a few seconds (a stream
    /// with nothing to say otherwise keeps open).
    async fn ends_within(response: axum::response::Response, secs: u64) -> bool {
        let mut data = response.into_body().into_data_stream();
        tokio::time::timeout(std::time::Duration::from_secs(secs), async {
            while futures::StreamExt::next(&mut data).await.is_some() {}
        })
        .await
        .is_ok()
    }

    fn seed_folder_share(state: &Arc<ApiState>, token: &str, password_hash: Option<String>) {
        let mut inode = make_inode(2, ROOT_INODE, "pics", FileKind::Directory, 20_001);
        inode.mode = 0o755;
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        state.metadata.link_child(ROOT_INODE, "pics", 2).unwrap();
        state.system.create_share(share(token, ShareTarget::Tree(2), password_hash)).unwrap();
    }

    /// SD-74: a stream that was open on a share ends when the share is
    /// deleted, at once.
    #[tokio::test]
    async fn a_folder_stream_ends_when_its_share_is_deleted() {
        let state = test_state();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab11";
        seed_folder_share(&state, token, None);
        let response = open(&state, token, None).await;
        assert_eq!(response.status(), StatusCode::OK);
        state.system.delete_share(token).unwrap();
        state.share_streams.announce_changed();
        assert!(ends_within(response, 5).await, "the stream stayed open after its share was deleted");
    }

    /// ... or expires, with nothing announced: the periodic look finds out.
    #[tokio::test]
    async fn a_stream_ends_when_its_share_expires() {
        let state = test_state();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab12";
        seed_folder_share(&state, token, None);
        let response = open(&state, token, None).await;
        assert_eq!(response.status(), StatusCode::OK);
        let mut expired = share(token, ShareTarget::Tree(2), None);
        expired.expires_at = Some(1);
        state.system.delete_share(token).unwrap();
        state.system.create_share(expired).unwrap();
        assert!(ends_within(response, 5).await);
    }

    /// ... or its creator can no longer see what it shares.
    #[tokio::test]
    async fn a_folder_stream_ends_when_its_creator_loses_sight_of_the_folder() {
        let state = test_state();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab18";
        seed_folder_share(&state, token, None);
        let response = open(&state, token, None).await;
        assert_eq!(response.status(), StatusCode::OK);
        let mut inode = (*state.metadata.get_inode(2).unwrap().unwrap()).clone();
        inode.owner_uid = 20_002;
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        assert!(ends_within(response, 5).await);
    }

    /// ... or its password is changed, so the visitor's cookie no longer
    /// matches; or photo mode is turned off.
    #[tokio::test]
    async fn a_stream_ends_when_the_password_changes_or_photo_mode_goes() {
        for change in ["password", "photo mode"] {
            let state = test_state();
            let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab13";
            let hash = crate::common::util::hash_password("pw");
            seed_folder_share(&state, token, Some(hash.clone()));
            let cookie = format!("share_{token}={}", crate::common::util::sign_access_token(token, &hash));
            let response = open(&state, token, Some(&cookie)).await;
            assert_eq!(response.status(), StatusCode::OK, "{change}");
            let mut changed = share(token, ShareTarget::Tree(2), Some(hash.clone()));
            match change {
                "password" => changed.password_hash = Some(crate::common::util::hash_password("other")),
                _ => changed.allow_photo_mode = false,
            }
            state.system.delete_share(token).unwrap();
            state.system.create_share(changed).unwrap();
            assert!(ends_within(response, 5).await, "{change}");
        }
    }

    #[tokio::test]
    async fn an_album_stream_ends_when_its_album_goes() {
        let state = test_state();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab14";
        let album = state.photo_store.create_album(20_001, "trip".into(), None).unwrap();
        state.system.create_share(share(token, ShareTarget::Album(album.id), None)).unwrap();
        let response = open(&state, token, None).await;
        assert_eq!(response.status(), StatusCode::OK);
        state.photo_store.delete_album(album.id, 20_001).unwrap();
        state.share_streams.announce_changed();
        assert!(ends_within(response, 5).await);
    }

    /// A stream whose share is fine goes on.
    #[tokio::test]
    async fn a_stream_of_a_share_that_stands_stays_open() {
        let state = test_state();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab15";
        seed_folder_share(&state, token, None);
        let response = open(&state, token, None).await;
        state.share_streams.announce_changed();
        assert!(!ends_within(response, 1).await);
    }

    /// SD-74: an album's stream hears of a photo that is in the album and
    /// that its creator sees, as the album is now.
    #[test]
    fn an_album_stream_follows_the_album_as_it_is_now() {
        let state = test_state();
        for (ino, owner) in [(10u64, 20_001u32), (11, 20_002)] {
            seed_photo_asset(&state, ino, &format!("p{ino}.jpg"), "image", None);
            let mut inode = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
            inode.owner_uid = owner;
            state.metadata.save_inode(Arc::new(inode)).unwrap();
        }
        let album = state.photo_store.create_album(20_001, "a".into(), None).unwrap();
        state.photo_store.add_album_items(album.id, 20_001, &[10, 11]).unwrap();
        let opened_with: HashSet<i64> = [10, 11].into_iter().collect();
        let changed = |asset_id: i64| PhotoEvent::AssetChanged {
            asset_id,
            ino: asset_id as u64,
            file_uuid: String::new(),
            virtual_path: String::new(),
            media_type: "image".into(),
            status: "ready".into(),
            reason: crate::common::event::AssetChange::FileEvent,
        };
        let deleted = |asset_id: i64| PhotoEvent::AssetDeleted {
            asset_id,
            ino: asset_id as u64,
            file_uuid: String::new(),
            virtual_path: String::new(),
            media_type: "image".into(),
            readers: Vec::new(),
        };
        let relevant = |event: &PhotoEvent| album_event_relevant(&state, album.id, 20_001, &opened_with, event);
        assert!(relevant(&changed(10)));
        // 11 is another user's, not shared with the creator: in the album
        // list but not seen.
        assert!(!relevant(&changed(11)));
        assert!(!relevant(&changed(99)));
        // Taken out of the album: no longer announced ...
        state.photo_store.remove_album_items(album.id, 20_001, &[10]).unwrap();
        assert!(!relevant(&changed(10)));
        // ... except that it is gone, for a gallery that still holds it.
        assert!(relevant(&deleted(10)));
        assert!(!relevant(&deleted(99)));
        assert!(!relevant(&PhotoEvent::ScanCompleted { scanned: 1, changed: 1, removed: 0 }));
    }

    #[test]
    fn open_streams_are_counted_per_share_and_per_address_and_given_back() {
        let streams = ShareStreams::default();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab16";
        let a = from("198.51.100.1");
        let mut held = Vec::new();
        for _ in 0..3 {
            held.push(streams.take_within(token, &a, 100, 3).unwrap());
        }
        // The address is at its limit (even on another share); another address is not.
        assert!(streams.take_within(token, &a, 100, 3).is_err());
        assert!(streams.take_within("another-share-token", &a, 100, 3).is_err());
        let b = from("198.51.100.2");
        held.push(streams.take_within(token, &b, 4, 3).unwrap());
        // The share is at its limit of 4, whoever asks.
        assert!(streams.take_within(token, &from("198.51.100.3"), 4, 3).is_err());
        // A closed stream gives its place back.
        held.pop();
        assert!(streams.take_within(token, &from("198.51.100.3"), 4, 3).is_ok());
        drop(held);
        assert!(streams.open.none_held(|key| key.contains(token)));
    }

    #[tokio::test]
    async fn the_handler_refuses_a_stream_over_the_address_limit() {
        let state = test_state();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab17";
        seed_folder_share(&state, token, None);
        let open_from = |address: &'static str| {
            let state = state.clone();
            async move {
                let headers = from(address);
                crate::api::photos::stream_photo_events(
                    crate::api::photos::PhotoAccess::share_for_test(&state, token, &headers).unwrap(),
                    State(state.clone()),
                    headers,
                    Query(serde_json::from_value(serde_json::json!({})).unwrap()),
                )
                .await
            }
        };
        let mut open_streams = Vec::new();
        for _ in 0..PUBLIC_STREAMS_PER_SOURCE {
            let response = open_from("198.51.100.77").await;
            assert_eq!(response.status(), StatusCode::OK);
            open_streams.push(response);
        }
        assert_eq!(open_from("198.51.100.77").await.status(), StatusCode::TOO_MANY_REQUESTS);
        // Another address is not held to this one's count.
        assert_eq!(open_from("198.51.100.78").await.status(), StatusCode::OK);
        drop(open_streams.pop());
        assert_eq!(open_from("198.51.100.77").await.status(), StatusCode::OK);
    }

    /// SE-57: a visitor's stream is counted against the share and the
    /// address only. It does not take the creator's own gallery slots
    /// (PhotoStreamSlot, 16 a user), so a crowd on one share leaves the
    /// creator's gallery and their other shares their live updates.
    #[tokio::test]
    async fn a_visitors_stream_does_not_use_the_creators_gallery_slots() {
        let state = test_state();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab18";
        seed_folder_share(&state, token, None);
        let mut open_streams = Vec::new();
        // More than the creator's 16, from addresses that each stay under
        // the per-address limit, and under the per-share one (64).
        for i in 0..20 {
            let headers = from(&format!("198.51.100.{}", 100 + i));
            let response = crate::api::photos::stream_photo_events(
                crate::api::photos::PhotoAccess::share_for_test(&state, token, &headers).unwrap(),
                State(state.clone()),
                headers,
                Query(serde_json::from_value(serde_json::json!({})).unwrap()),
            )
            .await;
            assert_eq!(response.status(), StatusCode::OK, "stream {i} was refused");
            open_streams.push(response);
        }
        // The creator's own gallery stream, and a stream of another share
        // of theirs, still open.
        let gallery = crate::api::photos::stream_photo_events(
            crate::api::photos::PhotoAccess::owner_for_test(20001),
            State(state.clone()),
            axum::http::HeaderMap::new(),
            Query(serde_json::from_value(serde_json::json!({})).unwrap()),
        )
        .await;
        assert_eq!(gallery.status(), StatusCode::OK);
        let other = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab19";
        state.system.create_share(share(other, ShareTarget::Tree(2), None)).unwrap();
        assert_eq!(open(&state, other, None).await.status(), StatusCode::OK);
    }
}

/// SE-2: a delete or a rename through a writable share acts on the name the
/// path went through, not on the first name the store keeps for a file that
/// has more than one.
#[cfg(test)]
mod share_hardlink_name_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;
    use axum::body::Body;
    use tower::ServiceExt;

    const TOKEN: &str = "0123456789abcdef0123456789abcd31";
    const CLONE: u64 = 50;
    const SUB: u64 = 55;
    const A: u64 = 60;
    const C: u64 = 61;
    const ONLY: u64 = 62;

    /// ```text
    /// root(1) -> repo(OUTSIDE, dir)  -> b.txt  \
    ///         -> clone(50, dir, shared) -> a.txt  > ino 60 (two names)
    ///                                  -> sub(55, dir) -> c.txt > ino 61 (two names)
    ///                                  -> only.txt(62)
    /// repo -> d.txt (ino 61's other name)
    /// ```
    ///
    /// `outside` is the number of the folder holding the names outside the
    /// share. The store keeps the first name in the lower-numbered folder, so
    /// an `outside` below `CLONE` (50) puts the first name outside the share
    /// and one above it puts the first name inside.
    fn seed(outside: u64) -> Arc<ApiState> {
        let state = test_state();
        let uid = 1000;
        for (id, parent, name, kind) in [
            (outside, ROOT_INODE, "repo", FileKind::Directory),
            (CLONE, ROOT_INODE, "clone", FileKind::Directory),
            (SUB, CLONE, "sub", FileKind::Directory),
            (A, CLONE, "a.txt", FileKind::File),
            (C, SUB, "c.txt", FileKind::File),
            (ONLY, CLONE, "only.txt", FileKind::File),
        ] {
            state
                .metadata
                .save_inode(Arc::new(make_inode(id, parent, name, kind, uid)))
                .unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        }
        state.metadata.link_child(outside, "b.txt", A).unwrap();
        state.metadata.link_child(outside, "d.txt", C).unwrap();
        state.system.create_share(Share {
                token: TOKEN.to_string(),
                target: ShareTarget::Tree(CLONE),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: uid,
                allow_write: true,
                allow_photo_mode: false,
            })
            .unwrap();
        state
    }

    async fn delete(state: &Arc<ApiState>, query: &str) -> StatusCode {
        let request = axum::http::Request::delete(format!("/api/v1/public/shares/{TOKEN}/files?{query}"))
            .body(Body::empty())
            .unwrap();
        crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status()
    }

    async fn rename(state: &Arc<ApiState>, body: serde_json::Value) -> StatusCode {
        let request = axum::http::Request::post(format!("/api/v1/public/shares/{TOKEN}/files/rename"))
            .header(axum::http::header::CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status()
    }

    fn lookup(state: &Arc<ApiState>, parent: u64, name: &str) -> Option<u64> {
        state.metadata.lookup(parent, name).unwrap()
    }

    /// Whatever the order of the folder numbers, the delete takes out the name
    /// inside the share and leaves the other one, with the file.
    #[tokio::test]
    async fn a_delete_takes_out_the_name_inside_the_share() {
        for outside in [10u64, 100] {
            // The first name of ino 60 is in `repo` when `outside` is below
            // `CLONE` (10), and in `clone` when it is above (100).
            let state = seed(outside);
            let first = state.metadata.get_inode(A).unwrap().unwrap();
            assert_eq!(first.parent_id, outside.min(CLONE), "the layout is the one meant");

            assert_eq!(delete(&state, "path=a.txt").await, StatusCode::OK, "{outside}");
            assert_eq!(lookup(&state, CLONE, "a.txt"), None, "{outside}");
            assert_eq!(lookup(&state, outside, "b.txt"), Some(A), "{outside}");
            assert!(state.metadata.get_inode(A).unwrap().is_some(), "{outside}");

            // A name below a folder of the share, in the same way.
            assert_eq!(delete(&state, "path=sub/c.txt").await, StatusCode::OK, "{outside}");
            assert_eq!(lookup(&state, SUB, "c.txt"), None, "{outside}");
            assert_eq!(lookup(&state, outside, "d.txt"), Some(C), "{outside}");
            assert!(state.metadata.get_inode(C).unwrap().is_some(), "{outside}");

            // A file with one name loses it: that was its last.
            assert_eq!(delete(&state, "path=only.txt").await, StatusCode::OK, "{outside}");
            assert_eq!(lookup(&state, CLONE, "only.txt"), None, "{outside}");
        }
    }

    #[tokio::test]
    async fn a_rename_changes_the_name_inside_the_share() {
        for outside in [10u64, 100] {
            let state = seed(outside);
            let status = rename(&state, serde_json::json!({ "path": "a.txt", "new_name": "x.txt" })).await;
            assert_eq!(status, StatusCode::OK, "{outside}");
            assert_eq!(lookup(&state, CLONE, "x.txt"), Some(A), "{outside}");
            assert_eq!(lookup(&state, CLONE, "a.txt"), None, "{outside}");
            assert_eq!(lookup(&state, outside, "b.txt"), Some(A), "{outside}");
            assert_eq!(lookup(&state, outside, "x.txt"), None, "{outside}");

            let status = rename(&state, serde_json::json!({ "path": "sub/c.txt", "new_name": "y.txt" })).await;
            assert_eq!(status, StatusCode::OK, "{outside}");
            assert_eq!(lookup(&state, SUB, "y.txt"), Some(C), "{outside}");
            assert_eq!(lookup(&state, outside, "d.txt"), Some(C), "{outside}");
            assert_eq!(lookup(&state, outside, "y.txt"), None, "{outside}");
        }
    }

    /// A `uuid` names the file and not a name: with its first name outside
    /// the share the name it has inside is the one acted on (the name
    /// outside stays), and with the first name inside it is that name.
    #[tokio::test]
    async fn a_uuid_acts_on_the_name_inside_the_share() {
        let state = seed(10);
        let status = rename(&state, serde_json::json!({ "uuid": "uuid-60", "new_name": "x.txt" })).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(lookup(&state, 10, "b.txt"), Some(A), "the name outside is left as it was");
        assert_eq!(lookup(&state, CLONE, "a.txt"), None);
        assert_eq!(lookup(&state, CLONE, "x.txt"), Some(A));
        assert_eq!(delete(&state, "uuid=uuid-60").await, StatusCode::OK);
        assert_eq!(lookup(&state, 10, "b.txt"), Some(A), "the file stays, by its name outside");
        assert_eq!(lookup(&state, CLONE, "x.txt"), None);

        let state = seed(100);
        assert_eq!(delete(&state, "uuid=uuid-60").await, StatusCode::OK);
        assert_eq!(lookup(&state, CLONE, "a.txt"), None);
        assert_eq!(lookup(&state, 100, "b.txt"), Some(A));
    }

    /// The share root has no name in the share: it is neither deleted nor
    /// renamed, by an empty path or by its own uuid.
    #[tokio::test]
    async fn the_share_root_is_neither_deleted_nor_renamed() {
        let state = seed(100);
        for query in ["path=", "uuid=uuid-50", "path=/"] {
            assert_eq!(delete(&state, query).await, StatusCode::BAD_REQUEST, "{query}");
        }
        let status = rename(&state, serde_json::json!({ "path": "", "new_name": "x" })).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
        assert_eq!(lookup(&state, ROOT_INODE, "clone"), Some(CLONE));
    }

    /// `named_by_the_walk` and the walk behind it: the pair the walk used.
    #[test]
    fn the_walk_names_the_entry_by_the_pair_it_went_through() {
        let state = seed(10);
        let root = ShareNode::Inode(Arc::new((*state.metadata.get_inode(CLONE).unwrap().unwrap()).clone()));
        let (entry, _scope) = share_scope::resolve_named_entry(
            &state,
            &root,
            1000,
            None,
            Some(&"a.txt".to_string()),
        )
        .unwrap();
        assert_eq!(entry.parent.as_ref().and_then(|parent| match parent {
            ShareNode::Inode(parent) => Some(parent.id),
            ShareNode::Album(_) | ShareNode::Chat(_) => None,
        }), Some(CLONE));
        assert_eq!((entry.target.parent_id, entry.target.name.as_str()), (CLONE, "a.txt"));

        let (entry, _scope) = share_scope::resolve_named_entry(
            &state,
            &root,
            1000,
            None,
            Some(&"sub/c.txt".to_string()),
        )
        .unwrap();
        assert_eq!(entry.parent.as_ref().and_then(|parent| match parent {
            ShareNode::Inode(parent) => Some(parent.id),
            ShareNode::Album(_) | ShareNode::Chat(_) => None,
        }), Some(SUB));
        assert_eq!((entry.target.parent_id, entry.target.name.as_str()), (SUB, "c.txt"));
    }
}

/// SE-6: the path a public share shows for a file (the AI report's path, a
/// selection ZIP's entry names) is one of the file's names below the share
/// root, never the first name the store sorts to when that is outside it.
#[cfg(test)]
mod share_shown_path_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;

    const TOKEN: &str = "0123456789abcdef0123456789abcd36";
    const ALICE: u64 = 20;
    const SHARED: u64 = 50;
    const SUB: u64 = 51;
    const OUTSIDE: u64 = 100;
    const LINKED: u64 = 60;
    const DEEP: u64 = 61;
    const OUTSIDE_ONLY: u64 = 62;
    const INSIDE_ONLY: u64 = 63;

    /// ```text
    /// root -> alice(20) -> shared(50) -> report.pdf (60, two names)
    ///                              \-> sub(51) -> deep.txt (61, two names)
    ///                              \-> mine.txt (63)
    ///      -> a-archive(100) -> report.pdf (60) , deep-copy.txt (61), other.txt (62)
    /// ```
    ///
    /// `/a-archive/...` sorts before `/alice/shared/...`, and the archive is
    /// numbered after the share, so the first name the store keeps by folder
    /// number is inside the share while the first path by sort order is not.
    fn seed(share_root: u64) -> Arc<ApiState> {
        let state = test_state();
        let uid = 1000;
        for (id, parent, name, kind) in [
            (ALICE, ROOT_INODE, "alice", FileKind::Directory),
            (SHARED, ALICE, "shared", FileKind::Directory),
            (SUB, SHARED, "sub", FileKind::Directory),
            (OUTSIDE, ROOT_INODE, "a-archive", FileKind::Directory),
            (LINKED, SHARED, "report.pdf", FileKind::File),
            (DEEP, SUB, "deep.txt", FileKind::File),
            (INSIDE_ONLY, SHARED, "mine.txt", FileKind::File),
            (OUTSIDE_ONLY, OUTSIDE, "other.txt", FileKind::File),
        ] {
            state.metadata.save_inode(Arc::new(make_inode(id, parent, name, kind, uid))).unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        }
        state.metadata.link_child(OUTSIDE, "report.pdf", LINKED).unwrap();
        state.metadata.link_child(OUTSIDE, "deep-copy.txt", DEEP).unwrap();
        state.system.create_share(Share {
                token: TOKEN.to_string(),
                target: ShareTarget::Tree(share_root),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: uid,
                allow_write: false,
                allow_photo_mode: false,
            })
            .unwrap();
        state
    }

    fn inode(state: &Arc<ApiState>, ino: u64) -> Arc<crate::common::inode::Inode> {
        Arc::new((*state.metadata.get_inode(ino).unwrap().unwrap()).clone())
    }

    fn shown(state: &Arc<ApiState>, root: u64, ino: u64) -> Result<String, StatusCode> {
        share_relative_path(state, &ShareNode::Inode(inode(state, root)), &inode(state, ino)).map_err(|e| e.status())
    }

    #[test]
    fn the_shown_path_is_a_name_below_the_share_root() {
        let state = seed(SHARED);
        // The store's own first path is in the archive: the leak.
        assert_eq!(state.metadata.get_path(LINKED).unwrap().unwrap(), "/a-archive/report.pdf");
        assert_eq!(shown(&state, SHARED, LINKED), Ok("report.pdf".to_string()));
        assert_eq!(shown(&state, SHARED, DEEP), Ok("sub/deep.txt".to_string()));
        assert_eq!(shown(&state, SHARED, INSIDE_ONLY), Ok("mine.txt".to_string()));
        // A share of a folder below: the path is below that root.
        assert_eq!(shown(&state, SUB, DEEP), Ok("deep.txt".to_string()));
    }

    #[test]
    fn no_name_below_the_share_root_is_a_404_not_the_absolute_path() {
        let state = seed(SHARED);
        assert_eq!(shown(&state, SHARED, OUTSIDE_ONLY), Err(StatusCode::NOT_FOUND));
        // The archive's file is not below `sub` either, nor is `sub` below itself.
        assert_eq!(shown(&state, SUB, LINKED), Err(StatusCode::NOT_FOUND));
        // A folder whose name only begins like the share root's is not below it.
        let state = seed(SHARED);
        state.metadata.save_inode(Arc::new(make_inode(70, ALICE, "shared-2", FileKind::Directory, 1000))).unwrap();
        state.metadata.link_child(ALICE, "shared-2", 70).unwrap();
        state.metadata.save_inode(Arc::new(make_inode(71, 70, "x.txt", FileKind::File, 1000))).unwrap();
        state.metadata.link_child(70, "x.txt", 71).unwrap();
        assert_eq!(shown(&state, SHARED, 71), Err(StatusCode::NOT_FOUND));
    }

    #[test]
    fn a_share_of_the_whole_tree_shows_the_path_from_the_top() {
        let state = seed(ROOT_INODE);
        assert_eq!(shown(&state, ROOT_INODE, LINKED), Ok("a-archive/report.pdf".to_string()));
        assert_eq!(shown(&state, ROOT_INODE, DEEP), Ok("a-archive/deep-copy.txt".to_string()));
    }

    /// The AI report names the shown path: one of the file's names below
    /// the share root, not its first name in the archive outside it.
    #[tokio::test]
    async fn the_report_names_the_path_inside_the_share() {
        use tower::ServiceExt;
        let state = seed(SHARED);
        let request = axum::http::Request::get(format!("/api/v1/public/shares/{TOKEN}/files/uuid-60/transcript"))
            .body(axum::body::Body::empty())
            .unwrap();
        let response = crate::api::build_router(state).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["path"], "/report.pdf");
    }

    /// The selection ZIP's entries are named by the path inside the share.
    #[test]
    fn the_selection_zip_names_entries_inside_the_share() {
        let state = seed(SHARED);
        let rel = shown(&state, SHARED, LINKED).unwrap();
        let entries = crate::services::zip::collect_zip_entries(&state, &[(LINKED, Some(rel))], 1000).unwrap();
        assert_eq!(entries, vec![("report.pdf".to_string(), "uuid-60".to_string())]);
        assert!(entries.iter().all(|(name, _)| !name.contains("a-archive")));
    }

    /// A hard-linked file is a base by the folder of its first name, which
    /// the uuid check holds to the share; the walk starts there, and the
    /// archive that holds its other names is out of reach.
    #[test]
    fn a_reference_from_a_hard_linked_file_stays_in_the_share() {
        let state = seed(SHARED);
        let root = ShareNode::Inode(inode(&state, SHARED));
        let from_deep = |reference: &str| {
            resolve_shared_relative(&state, &root, "uuid-61", reference, 1000)
                .map(|inode| inode.id)
                .map_err(|e| e.status())
        };
        assert_eq!(from_deep("../report.pdf"), Ok(LINKED));
        assert_eq!(from_deep("../mine.txt"), Ok(INSIDE_ONLY));
        for reference in [
            "../../a-archive/deep-copy.txt",
            "../../a-archive/other.txt/x",
            "../../alice/shared/mine.txt",
            "../../../a-archive/other.txt",
            // These two are what the walk by the result's check alone got
            // wrong: a file entered as a folder was a 400, and a way out
            // that came back into the share was a 200.
            "../../../a-archive/other.txt/x",
            "../../../alice/shared/mine.txt",
        ] {
            assert_eq!(from_deep(reference), Err(StatusCode::NOT_FOUND), "{reference}");
        }
        // A share below it: the file's folder is the root, and `..` has nowhere to go.
        let sub = ShareNode::Inode(inode(&state, SUB));
        let got = resolve_shared_relative(&state, &sub, "uuid-61", "../mine.txt", 1000);
        assert_eq!(got.err().map(|e| e.status()), Some(StatusCode::NOT_FOUND));
        let got = resolve_shared_relative(&state, &sub, "uuid-61", "deep.txt", 1000).unwrap();
        assert_eq!(got.id, DEEP);
    }

    const OUTSIDE_FIRST: u64 = 64;

    /// A file whose first name (the inode's own name and parent) is in a
    /// folder outside the share, with another name inside it.
    fn seed_outside_first() -> Arc<ApiState> {
        let state = seed(SHARED);
        // The store keeps the first name in the lower-numbered folder.
        state.metadata.save_inode(Arc::new(make_inode(30, ROOT_INODE, "elsewhere", FileKind::Directory, 1000))).unwrap();
        state.metadata.link_child(ROOT_INODE, "elsewhere", 30).unwrap();
        state
            .metadata
            .save_inode(Arc::new(make_inode(OUTSIDE_FIRST, 30, "secret-original.txt", FileKind::File, 1000)))
            .unwrap();
        state.metadata.link_child(30, "secret-original.txt", OUTSIDE_FIRST).unwrap();
        state.metadata.link_child(SHARED, "copy.txt", OUTSIDE_FIRST).unwrap();
        state
    }

    /// A uuid is found in the share by the name it has below the root, not
    /// only by its first name; the visitor is shown that name, in a download
    /// and in the ZIP of a selection, and not the one outside.
    #[test]
    fn a_file_with_its_first_name_outside_is_found_and_shown_by_its_name_inside() {
        let state = seed_outside_first();
        let root = ShareNode::Inode(inode(&state, SHARED));
        let found = resolve_shared_inode_by_uuid(&state, &root, &format!("uuid-{OUTSIDE_FIRST}"), 1000).unwrap();
        assert_eq!(found.id, OUTSIDE_FIRST);
        assert_eq!(found.name, "secret-original.txt", "the store's own name is the outside one");
        assert_eq!(share_shown_name(&state, &root, &found).unwrap(), "copy.txt");
        let entries = crate::services::zip::collect_zip_entries(&state, &[(found.id, Some(share_shown_name(&state, &root, &found).unwrap()))], 1000).unwrap();
        assert_eq!(entries, vec![("copy.txt".to_string(), format!("uuid-{OUTSIDE_FIRST}"))]);
        // A file that has no name inside is still 404, and a folder of the
        // way that the creator cannot see closes the second name too.
        let outside_only = resolve_shared_inode_by_uuid(&state, &root, &format!("uuid-{OUTSIDE_ONLY}"), 1000);
        assert_eq!(outside_only.err().map(|e| e.status()), Some(StatusCode::NOT_FOUND));
        let sub = ShareNode::Inode(inode(&state, SUB));
        let not_below = resolve_shared_inode_by_uuid(&state, &sub, &format!("uuid-{OUTSIDE_FIRST}"), 1000);
        assert_eq!(not_below.err().map(|e| e.status()), Some(StatusCode::NOT_FOUND));
    }

    #[test]
    fn get_path_below_across_names() {
        let state = seed(SHARED);
        let below = |ino, dir| state.metadata.get_path_below(ino, dir).unwrap();
        assert_eq!(below(LINKED, SHARED).as_deref(), Some("report.pdf"));
        assert_eq!(below(LINKED, OUTSIDE).as_deref(), Some("report.pdf"));
        assert_eq!(below(LINKED, ALICE).as_deref(), Some("shared/report.pdf"));
        assert_eq!(below(LINKED, ROOT_INODE).as_deref(), Some("a-archive/report.pdf"));
        assert_eq!(below(LINKED, SUB), None);
        assert_eq!(below(SHARED, SHARED), None);
        assert_eq!(below(OUTSIDE_ONLY, SHARED), None);
        assert_eq!(below(9999, SHARED), None);
    }
}

/// AR-24: what a share's visitor does is recorded as coming through the
/// share — the creator's row, marked "(Share)" and naming the link — not as
/// the creator's own operation with the group 1000.
#[cfg(test)]
mod share_visitor_audit_tests {
    use super::*;
    use crate::api::test_support::test_state_with_pool;
    use crate::common::inode::Acl;
    use crate::common::metadata::ROOT_INODE;

    const TOKEN: &str = "0123456789abcdef0123456789abcd77";

    #[tokio::test]
    async fn a_visitors_folder_rename_and_delete_are_recorded_as_the_shares() {
        let (state, pool) = test_state_with_pool();
        let shared = state
            .files.sources().native()
            .create_directory(ROOT_INODE, "shared", 1000, 1000, 0o755, Acl::default())
            .unwrap()
            .id;
        state.system.create_share(Share {
                token: TOKEN.to_string(),
                target: ShareTarget::Tree(shared),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: true,
                allow_photo_mode: false,
            })
            .unwrap();
        let made = create_public_share_directory(
            State(state.clone()),
            Path(TOKEN.to_string()),
            axum::http::HeaderMap::new(),
            Json(PublicCreateDirectoryRequest {
                parent_uuid: None,
                path: None,
                name: "made".to_string(),
                overwrite: None,
            }),
        )
        .await
        .unwrap()
        .into_response();
        assert!(made.status().is_success(), "{}", made.status());
        let renamed = rename_public_share_path(
            State(state.clone()),
            Path(TOKEN.to_string()),
            axum::http::HeaderMap::new(),
            Json(PublicRenameRequest {
                uuid: None,
                path: Some("/made".to_string()),
                new_name: "renamed".to_string(),
            }),
        )
        .await
        .unwrap()
        .into_response();
        assert!(renamed.status().is_success(), "{}", renamed.status());
        let query = std::collections::HashMap::from([("path".to_string(), "/renamed".to_string())]);
        let deleted = delete_public_share_path(
            State(state.clone()),
            Path(TOKEN.to_string()),
            Query(query),
            axum::http::HeaderMap::new(),
        )
        .await
        .unwrap()
        .into_response();
        assert!(deleted.status().is_success(), "{}", deleted.status());

        // The audit rows are written by their own thread. They are the
        // creator's, through the share, by nobody with an account.
        let mut rows = Vec::new();
        for _ in 0..100 {
            rows = state.system.get_audit_logs(50, None, Some(1000))
                .unwrap()
                .into_iter()
                .filter(|row| row.detail.as_deref().is_some_and(|detail| detail.contains(TOKEN)))
                .collect::<Vec<_>>();
            if rows.len() >= 3 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        assert!(rows.iter().all(|row| row.source == "share" && row.actor_uid.is_none()), "{rows:?}");
        let mut actions = rows.iter().map(|row| row.action.as_str()).collect::<Vec<_>>();
        actions.sort();
        assert_eq!(actions, ["delete", "mkdir", "rename"]);
        let _ = std::fs::remove_dir_all(&pool);
    }
}

/// security-review-fixes-2026-10-12.md SE-35: the body of an upload takes as long as
/// its sender likes, so what the share allowed when the request came in is
/// asked again once the body is in. A share deleted, a folder that is not the
/// one the request named, takes nothing - and an overwrite leaves the old
/// file.
#[cfg(test)]
mod public_upload_revalidation_tests {
    use super::*;
    use crate::api::test_support::test_state_with_pool;
    use crate::common::inode::Acl;
    use crate::common::metadata::ROOT_INODE;
    use axum::body::Body;
    use tower::ServiceExt;

    const TOKEN: &str = "0123456789abcdef0123456789abcd35";
    const OWNER: u32 = 1000;

    fn seed() -> (Arc<ApiState>, std::path::PathBuf, u64, u64) {
        let (state, pool) = test_state_with_pool();
        let make_dir = |parent: u64, name: &str| {
            state
                .files.sources().native()
                .create_directory(parent, name, OWNER, OWNER, 0o755, Acl::default())
                .unwrap()
                .id
        };
        let shared = make_dir(ROOT_INODE, "shared");
        let sub = make_dir(shared, "sub");
        state.system.create_share(Share {
                token: TOKEN.to_string(),
                target: ShareTarget::Tree(shared),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: OWNER,
                allow_write: true,
                allow_photo_mode: false,
            })
            .unwrap();
        (state, pool, shared, sub)
    }

    fn part_head(path: &str, overwrite: bool) -> Vec<u8> {
        format!(
            "--b\r\nContent-Disposition: form-data; name=\"path\"\r\n\r\n{path}\r\n\
             --b\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\n{overwrite}\r\n\
             --b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"doc.txt\"\r\n\
             Content-Type: text/plain\r\n\r\nfirst half, "
        )
        .into_bytes()
    }

    /// Sends the head of an upload, waits until the handler holds the share's
    /// file allowance (it is reading the body), runs `meanwhile`, then sends
    /// the rest and returns the response status.
    async fn upload_with(
        state: &Arc<ApiState>,
        path: &str,
        overwrite: bool,
        meanwhile: impl FnOnce(&Arc<ApiState>),
    ) -> StatusCode {
        let (tx, rx) = tokio::sync::mpsc::channel::<Result<Vec<u8>, std::convert::Infallible>>(4);
        let request = axum::http::Request::post(format!("/api/v1/public/shares/{TOKEN}/upload"))
            .header("content-type", "multipart/form-data; boundary=b")
            .body(Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx)))
            .unwrap();
        let router = crate::api::build_router(state.clone());
        let handle = tokio::spawn(async move { router.oneshot(request).await.unwrap().status() });
        tx.send(Ok(part_head(path, overwrite))).await.unwrap();
        for _ in 0..200 {
            if state.share_uploads.usage(TOKEN).map(|(_, files)| files).unwrap_or(0) > 0 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
        assert!(
            state.share_uploads.usage(TOKEN).map(|(_, files)| files).unwrap_or(0) > 0,
            "the handler never reached the body"
        );
        meanwhile(state);
        tx.send(Ok(b"second half\r\n--b--\r\n".to_vec())).await.unwrap();
        drop(tx);
        handle.await.unwrap()
    }

    fn lookup(state: &Arc<ApiState>, parent: u64, name: &str) -> Option<u64> {
        state.metadata.lookup(parent, name).unwrap()
    }

    #[tokio::test]
    async fn an_upload_not_disturbed_is_taken() {
        let (state, pool, _shared, sub) = seed();
        let status = upload_with(&state, "sub", false, |_| {}).await;
        assert_eq!(status, StatusCode::CREATED);
        assert!(lookup(&state, sub, "doc.txt").is_some());
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// A share deleted while the body was coming in takes nothing.
    #[tokio::test]
    async fn a_share_deleted_during_the_body_takes_nothing() {
        let (state, pool, _shared, sub) = seed();
        let status = upload_with(&state, "sub", false, |state| {
            state.system.delete_share(TOKEN).unwrap();
        })
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(lookup(&state, sub, "doc.txt"), None);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// An overwrite is no different: the file the name holds stays.
    #[tokio::test]
    async fn an_overwrite_after_the_share_is_gone_leaves_the_old_file() {
        let (state, pool, _shared, sub) = seed();
        let source = pool.join("old-source");
        std::fs::write(&source, b"old").unwrap();
        let old = state
            .files.sources().native()
            .import_file(sub, "doc.txt", &source, OWNER, OWNER, 0o644, Acl::default())
            .unwrap();
        let status = upload_with(&state, "sub", true, |state| {
            state.system.delete_share(TOKEN).unwrap();
        })
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(lookup(&state, sub, "doc.txt"), Some(old.id));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// A share that ran out while the body was coming in takes nothing: the
    /// time is the share's own (`expires_at`), which only passes.
    #[tokio::test]
    async fn a_share_that_expired_during_the_body_takes_nothing() {
        let (state, pool, shared, sub) = seed();
        let status = upload_with(&state, "sub", false, |state| {
            state.system.delete_share(TOKEN).unwrap();
            state.system.create_share(Share {
                    token: TOKEN.to_string(),
                    target: ShareTarget::Tree(shared),
                    password_hash: None,
                    expires_at: Some(1),
                    created_at: 0,
                    created_by: OWNER,
                    allow_write: true,
                    allow_photo_mode: false,
                })
                .unwrap();
        })
        .await;
        assert_eq!(status, StatusCode::GONE);
        assert_eq!(lookup(&state, sub, "doc.txt"), None);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The folder the request named by path is another folder by the end of
    /// the body: nothing goes into the one that took its place.
    #[tokio::test]
    async fn a_folder_replaced_during_the_body_takes_nothing() {
        let (state, pool, shared, sub) = seed();
        let status = upload_with(&state, "sub", false, |state| {
            state.metadata.rename_entry(shared, "sub", shared, "sub-moved").unwrap();
            state
                .files.sources().native()
                .create_directory(shared, "sub", OWNER, OWNER, 0o755, Acl::default())
                .unwrap();
        })
        .await;
        assert_ne!(status, StatusCode::CREATED);
        let replacement = lookup(&state, shared, "sub").unwrap();
        assert_ne!(replacement, sub);
        assert_eq!(lookup(&state, replacement, "doc.txt"), None);
        assert_eq!(lookup(&state, sub, "doc.txt"), None);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The folder moved out of the share during the body: not written to.
    #[tokio::test]
    async fn a_folder_moved_out_of_the_share_during_the_body_takes_nothing() {
        let (state, pool, shared, sub) = seed();
        let status = upload_with(&state, "sub", false, |state| {
            state.metadata.rename_entry(shared, "sub", ROOT_INODE, "escaped").unwrap();
        })
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(lookup(&state, sub, "doc.txt"), None);
        let _ = std::fs::remove_dir_all(&pool);
    }
}

/// security-review-fixes-2026-10-12.md SE-68: the heavy-read gate counts a share
/// by the token the share is stored under, not by the way the request spelled
/// it in the path.
#[cfg(test)]
mod share_gate_key_tests {
    use super::*;
    use crate::api::test_support::test_state;
    use crate::common::heavy_read::{current_requester, with_requester, Requester};

    const TOKEN: &str = "0123456789abcdef0123456789abcd0a";

    fn seed() -> Arc<ApiState> {
        let state = test_state();
        state.system.create_share(Share {
                token: TOKEN.to_string(),
                target: ShareTarget::Tree(crate::common::metadata::ROOT_INODE),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: false,
            })
            .unwrap();
        state
    }

    /// The requester a handler holds after it resolved the share the path
    /// named, the layer having keyed it by `spelled`.
    async fn requester_after_lookup(state: &Arc<ApiState>, spelled: &str, token: &str) -> Requester {
        with_requester(Requester::from_address("192.0.2.1").in_share(spelled), async {
            let _ = load_public_share_record(state, token, None);
            current_requester()
        })
        .await
    }

    #[tokio::test]
    async fn two_spellings_of_one_share_are_one_key_in_the_gate() {
        let state = seed();
        // "%30" is "0": axum hands the handler the second, and the layer saw
        // the first.
        let spelled = TOKEN.replace("0a", "%30a");
        assert_ne!(spelled, TOKEN);
        let plain = requester_after_lookup(&state, TOKEN, TOKEN).await;
        let escaped = requester_after_lookup(&state, &spelled, TOKEN).await;
        assert_eq!(escaped, plain);
        assert_eq!(escaped, Requester::from_address("192.0.2.1").in_share(TOKEN));
    }

    /// A path that names no share keeps what the layer saw: nothing counts
    /// against a share that is not there, since nothing is served.
    #[tokio::test]
    async fn a_token_that_names_no_share_does_not_change_the_key() {
        let state = seed();
        let kept = requester_after_lookup(&state, "nothing%30here", "nothing0here").await;
        assert_eq!(kept, Requester::from_address("192.0.2.1").in_share("nothing%30here"));
    }
}

/// security-review-fixes-2026-10-12.md SE-69: the share's similarity-group list
/// scans the share's photos like its sibling listings, so it goes through the
/// heavy-read gate and a worker thread as they do (SD-29).
#[cfg(test)]
mod share_similarity_groups_gate_tests {
    use super::*;
    use crate::api::test_support::test_state;
    use crate::common::heavy_read::{enter, with_requester, Requester};

    // One share per test: the heavy-read gate is process-wide and keyed by
    // share, and the tests run in parallel, so a test that fills a share's
    // slots must not be filling the share another test reads.
    const TOKEN: &str = "0123456789abcdef0123456789abcd0b";
    const BUSY_TOKEN: &str = "0123456789abcdef0123456789abcd0c";

    fn seed(token: &str) -> Arc<ApiState> {
        let state = test_state();
        state.system.create_share(Share {
                token: token.to_string(),
                target: ShareTarget::Tree(crate::common::metadata::ROOT_INODE),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 10000,
                allow_write: false,
                allow_photo_mode: true,
            })
            .unwrap();
        state
    }

    async fn list(state: &Arc<ApiState>, token: &str) -> StatusCode {
        let visitor = match crate::api::photos::PhotoAccess::share_for_test(state, token, &axum::http::HeaderMap::new()) {
            Ok(visitor) => visitor,
            Err(error) => return error.status(),
        };
        match crate::api::photos::faces::list_similarity_groups(
            visitor,
            State(state.clone()),
            Query(crate::api::photos::SimilarityQuery { status: None, limit: Some(200), offset: None }),
        )
        .await
        {
            Ok(response) => response.into_response().status(),
            Err(error) => error.status(),
        }
    }

    /// One address per share too: the gate counts the address as well, and
    /// a visitor of the other test holding a slot under the same one let the
    /// busy test's list in once that slot was given back.
    fn visitor(token: &str) -> Requester {
        let address = if token == BUSY_TOKEN { "192.0.2.70" } else { "192.0.2.69" };
        Requester::from_address(address).in_share(token)
    }

    #[tokio::test(start_paused = true)]
    async fn the_list_answers_while_the_visitor_holds_no_slot() {
        let state = seed(TOKEN);
        let status = with_requester(visitor(TOKEN), list(&state, TOKEN)).await;
        assert_eq!(status, StatusCode::OK);
    }

    /// A visitor who already holds all the slots the gate gives one requester
    /// is turned away, as for the face clusters; before, the list ran outside
    /// the gate and answered anyway.
    #[tokio::test(start_paused = true)]
    async fn the_list_waits_in_the_gate_with_the_other_scans_of_a_share() {
        let state = seed(BUSY_TOKEN);
        let status = with_requester(visitor(BUSY_TOKEN), async {
            let mut held = Vec::new();
            while let Some(slot) = enter().await {
                held.push(slot);
                assert!(held.len() <= 8, "the gate gave one requester every slot");
            }
            assert!(!held.is_empty());
            list(&state, BUSY_TOKEN).await
        })
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    }

    /// The photo handlers that page through the photos with `fill_page` run
    /// it in `PhotoAccess::heavy`, which takes a share's visitor through the
    /// gate (the next one added is checked too). The share's copies of the
    /// handlers are gone (architecture-review-photo-access-2026-10-17.md), so
    /// the owner's handlers are the ones a visitor reaches.
    #[test]
    fn every_photo_listing_that_pages_the_photos_runs_in_the_gate() {
        let mut checked = 0;
        for source in [
            include_str!("photos/assets.rs"),
            include_str!("photos/faces.rs"),
            include_str!("photos/people.rs"),
            include_str!("photos/places.rs"),
            include_str!("photos/search_unified.rs"),
        ] {
            let source = &source[..source.find("#[cfg(test)]\nmod ").unwrap_or(source.len())];
            let mut starts: Vec<usize> = source
                .match_indices("\npub async fn ")
                .chain(source.match_indices("\nasync fn "))
                .chain(source.match_indices("\nfn "))
                .map(|(at, _)| at)
                .collect();
            starts.sort_unstable();
            for (index, &start) in starts.iter().enumerate() {
                let end = starts.get(index + 1).copied().unwrap_or(source.len());
                let body = &source[start..end];
                if body.contains("fill_page(") {
                    checked += 1;
                    let name = body.trim_start().lines().next().unwrap_or_default();
                    assert!(body.contains(".heavy("), "{name} pages the photos outside the gate");
                }
            }
        }
        assert!(checked >= 2, "found only {checked} listings that call fill_page");
    }
}

#[cfg(test)]
mod password_share_cache_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;
    use axum::body::Body;
    use tower::ServiceExt;

    fn share(token: &str, password_hash: Option<String>) -> Share {
        Share {
            token: token.to_string(),
            target: ShareTarget::Tree(2),
            password_hash,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: false,
        }
    }

    async fn get(state: &Arc<ApiState>, uri: &str, cookie: Option<&str>) -> axum::response::Response {
        let mut request = axum::http::Request::get(uri);
        if let Some(cookie) = cookie {
            request = request.header(axum::http::header::COOKIE, cookie);
        }
        crate::api::build_router(state.clone())
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap()
    }

    fn values(response: &axum::response::Response, name: axum::http::HeaderName) -> Vec<String> {
        response
            .headers()
            .get_all(name)
            .iter()
            .flat_map(|value| value.to_str().unwrap().split(',').map(|part| part.trim().to_ascii_lowercase()))
            .collect()
    }

    /// SE-25: what a password share answers depends on the unlock cookie (the
    /// real info or a redacted one, the body or a 401, a WOPI token or a 401),
    /// yet nothing said so: a cache in front that keys on the URL could keep
    /// the unlocked answer and give it to a visitor holding the link only.
    /// Every answer of a share with a password now says `private, no-store`
    /// and `Vary: Cookie`, whatever the spelling of the token in the path;
    /// a share without a password keeps the router's default.
    #[tokio::test]
    async fn answers_of_a_password_share_are_kept_out_of_caches() {
        let state = test_state();
        state
            .metadata
            .save_inode(Arc::new(make_inode(2, ROOT_INODE, "notes.txt", FileKind::File, 1000)))
            .unwrap();
        state.metadata.link_child(ROOT_INODE, "notes.txt", 2).unwrap();
        let hash = crate::common::util::hash_password("pw");
        let locked = "0123456789abcdef0123456789abcd10";
        let open = "0123456789abcdef0123456789abcd11";
        state.system.create_share(share(locked, Some(hash.clone()))).unwrap();
        state.system.create_share(share(open, None)).unwrap();
        let cookie = format!("share_{locked}={}", crate::common::util::sign_access_token(locked, &hash));

        let cache = axum::http::header::CACHE_CONTROL;
        let vary = axum::http::header::VARY;
        let uris = vec![
            format!("/api/v1/public/shares/{locked}/info"),
            format!("/api/v1/public/shares/{locked}/wopi-token"),
            format!("/api/v1/public/shares/{locked}/children"),
            format!("/api/v1/public/shares/{locked}/download"),
            // A file's own routes, merged into the share's router.
            format!("/api/v1/public/shares/{locked}/files/uuid-2"),
            format!("/api/v1/public/shares/{locked}/files/uuid-2/thumbnail"),
            format!("/share/{locked}"),
            format!("/share/{locked}/x.css"),
            // The token spelled with a percent sign still finds the share.
            "/api/v1/public/shares/0123456789abcdef0123456789abcd1%30/info".to_string(),
        ];
        for uri in &uris {
            for with_cookie in [None, Some(cookie.as_str())] {
                let response = get(&state, uri, with_cookie).await;
                assert_eq!(
                    values(&response, cache.clone()),
                    vec!["private".to_string(), "no-store".to_string()],
                    "{uri} (cookie: {})",
                    with_cookie.is_some()
                );
                assert!(values(&response, vary.clone()).contains(&"cookie".to_string()), "{uri}");
            }
        }
        // Both ends of the lock are answered, and the URL alone does not tell
        // them apart.
        let locked_info = get(&state, &uris[0], None).await;
        assert_eq!(locked_info.status(), StatusCode::OK);
        let unlocked_info = get(&state, &uris[0], Some(&cookie)).await;
        assert_eq!(unlocked_info.status(), StatusCode::OK);
        let unlocked_token = get(&state, &uris[1], Some(&cookie)).await;
        assert_eq!(unlocked_token.status(), StatusCode::OK);
        assert_eq!(get(&state, &uris[1], None).await.status(), StatusCode::UNAUTHORIZED);

        // No password: no `no-store`, and the router's default stands.
        let plain = get(&state, &format!("/api/v1/public/shares/{open}/info"), None).await;
        assert_eq!(plain.status(), StatusCode::OK);
        assert_eq!(values(&plain, cache.clone()), vec!["private".to_string(), "no-cache".to_string()]);
        assert!(!values(&plain, vary).contains(&"cookie".to_string()));

        // An expiry is the same: a copy kept past it would be served after it.
        let expiring = "0123456789abcdef0123456789abcd12";
        let mut share_with_expiry = share(expiring, None);
        share_with_expiry.expires_at = Some(4_102_444_800);
        state.system.create_share(share_with_expiry).unwrap();
        let timed = get(&state, &format!("/api/v1/public/shares/{expiring}/info"), None).await;
        assert_eq!(timed.status(), StatusCode::OK);
        assert_eq!(values(&timed, cache), vec!["private".to_string(), "no-store".to_string()]);
    }
}
