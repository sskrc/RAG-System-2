use crate::common::event::{FsEvent, PhotoEvent};
use crate::common::metadata::Share;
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
    collections::{BTreeMap, HashMap, HashSet},
    convert::Infallible,
    sync::Arc,
};
use tokio_stream::{wrappers::BroadcastStream, StreamExt};
use uuid::Uuid;

use crate::api::files::inode_for_response;
use crate::api::ApiState;
use crate::stores::photo_store::{
    CatalogScope, PathMatch, PhotoAsset, PhotoAssetQuery, PhotoFaceCluster, PhotoPerson,
    PhotoSimilarityGroup,
};

fn sharing_enabled(state: &Arc<ApiState>) -> bool {
    state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|c| c.allow_sharing)
        .unwrap_or(true)
}

#[derive(Default, Clone)]
struct SharePersonSummary {
    representative_face_id: Option<i64>,
    primary_cluster_id: Option<i64>,
    cluster_ids: Vec<i64>,
    cluster_keys: Vec<String>,
    asset_count: i64,
    face_count: i64,
}

fn public_photo_mutation_denied() -> (StatusCode, String) {
    (
        StatusCode::FORBIDDEN,
        "Shared photo galleries are read-only".to_string(),
    )
}

// ------------------------------------------------------------------
// Internal API (Requires Authentication via X-User-ID)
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
    headers: axum::http::HeaderMap,
    Json(payload): Json<CreateShareRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    if !sharing_enabled(&state) {
        return Err((
            StatusCode::FORBIDDEN,
            "Sharing is disabled by administrator".to_string(),
        ));
    }

    let uid = crate::api::util::try_extract_uid(&headers)
        .ok_or((StatusCode::UNAUTHORIZED, "Missing X-User-ID".to_string()))?;

    let inode = state.metadata.get_inode(ino).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Database error: {}", e),
        )
    })?;

    let inode = match inode {
        Some(i) => i,
        None => return Err((StatusCode::NOT_FOUND, "File not found".to_string())),
    };

    // Write permission, and 404 rather than 403 for what the caller cannot see:
    // inode numbers are sequential, so the 403 / 404 told which exist
    // (security-review-2026-10-12.md SE-77, the rule of SR-54).
    if let Some(status) = crate::api::util::write_denial(&state, &inode, uid) {
        let message = if status == StatusCode::NOT_FOUND {
            "File not found"
        } else {
            "Permission denied"
        };
        return Err((status, message.to_string()));
    }

    let is_dir = inode.kind == crate::common::inode::FileKind::Directory;
    let allow_write = payload.allow_write.unwrap_or(false);
    let allow_photo_mode = payload.allow_photo_mode.unwrap_or(false);
    if (allow_write || allow_photo_mode) && !is_dir {
        return Err((
            StatusCode::BAD_REQUEST,
            "Writable shares and photo mode are only available for directories".to_string(),
        ));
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
    let mine: Vec<Share> = state
        .metadata
        .list_shares_for_inode(ino)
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
        inode_id: Some(ino),
        password_hash,
        expires_at,
        created_at: now,
        created_by: uid,
        allow_write,
        allow_photo_mode,
        photo_album_id: None,
    };

    state.metadata.create_share(share).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Database error: {}", e),
        )
    })?;

    Ok(Json(serde_json::json!({
        "token": token,
        "expires_at": expires_at,
        "allow_write": allow_write,
        "allow_photo_mode": allow_photo_mode,
    })))
}

pub async fn list_shares(
    State(state): State<Arc<ApiState>>,
    Path(ino): Path<u64>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    if !sharing_enabled(&state) {
        return Ok(Json(Vec::<serde_json::Value>::new()));
    }

    let uid = crate::api::util::try_extract_uid(&headers)
        .ok_or((StatusCode::UNAUTHORIZED, "Missing X-User-ID".to_string()))?;

    let is_admin = state.is_admin_uid(uid);

    let inode = state.metadata.get_inode(ino).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Database error: {}", e),
        )
    })?;

    if inode.is_none() {
        return Err((StatusCode::NOT_FOUND, "File not found".to_string()));
    }

    let inode = inode.unwrap();

    // What the caller cannot see is as good as absent (404, as above); what
    // it sees but cannot read is 403 (SE-77).
    if !crate::api::util::check_visible(&state, &inode, uid) {
        return Err((StatusCode::NOT_FOUND, "File not found".to_string()));
    }
    if !is_admin && !inode.can_read(uid, 1000) {
        return Err((StatusCode::FORBIDDEN, "Permission denied".to_string()));
    }

    let shares = state.metadata.list_shares_for_inode(ino).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Database error: {}", e),
        )
    })?;

    // Being able to read the file is enough to see that shares exist and to
    // revoke them through `handle` (with write access), but the token itself
    // goes only to its creator: it acts with the creator's rights, which can
    // reach further than the reader's own.
    let safe_shares: Vec<_> = shares
        .into_iter()
        .map(|s| {
            let token = (is_admin || s.created_by == uid).then(|| s.token.clone());
            serde_json::json!({
                "token": token,
                "handle": crate::common::util::share_handle(&s.token),
                "has_password": s.password_hash.is_some(),
                "expires_at": s.expires_at,
                "created_at": s.created_at,
                "created_by": s.created_by,
                "allow_write": s.allow_write,
                "allow_photo_mode": s.allow_photo_mode,
            })
        })
        .collect();

    Ok(Json(safe_shares))
}

pub async fn create_photo_album_share(
    State(state): State<Arc<ApiState>>,
    Path(album_id): Path<i64>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<CreateShareRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    if !sharing_enabled(&state) {
        return Err((
            StatusCode::FORBIDDEN,
            "Sharing is disabled by administrator".to_string(),
        ));
    }

    let uid = crate::api::util::extract_uid(&headers);
    state
        .photo_store
        .get_album(album_id, uid)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "Photo album not found".to_string()))?;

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

    let mine: Vec<Share> = state
        .metadata
        .list_shares_for_photo_album(album_id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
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

    let _sharing = crate::api::photos::lock_album_sharing(album_id).await;
    match album_assets_not_writable(&state, album_id, uid, checked).await {
        Ok(Ok(_)) => {}
        Ok(Err(())) => return Ok(crate::api::photos::album_photo_not_writable()),
        Err(error) => return Err(error),
    }
    let token = Uuid::new_v4().to_string().replace('-', "");
    state
        .metadata
        .create_share(Share {
            token: token.clone(),
            inode_id: None,
            password_hash,
            expires_at,
            created_at: now,
            created_by: uid,
            allow_write: false,
            allow_photo_mode: true,
            photo_album_id: Some(album_id),
        })
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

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
) -> Result<Result<HashSet<i64>, ()>, (StatusCode, String)> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || {
        let asset_ids = state
            .photo_store
            .list_album_asset_ids(album_id, uid)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let mut checked = HashSet::with_capacity(asset_ids.len());
        for asset_id in asset_ids {
            if !already_checked.contains(&asset_id) {
                let writable = matches!(
                    state.photo_store.get_asset(asset_id),
                    Ok(Some(asset)) if crate::api::photos::asset_writable_by(&state, &asset, uid)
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
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
}

pub async fn list_photo_album_shares(
    State(state): State<Arc<ApiState>>,
    Path(album_id): Path<i64>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    if !sharing_enabled(&state) {
        return Ok(Json(Vec::<serde_json::Value>::new()));
    }

    let uid = crate::api::util::extract_uid(&headers);
    state
        .photo_store
        .get_album(album_id, uid)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "Photo album not found".to_string()))?;

    let shares = state
        .metadata
        .list_shares_for_photo_album(album_id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let safe_shares = shares
        .into_iter()
        .filter(|share| share.created_by == uid)
        .map(|share| {
            serde_json::json!({
                "token": share.token,
                "has_password": share.password_hash.is_some(),
                "expires_at": share.expires_at,
                "created_at": share.created_at,
                "created_by": share.created_by,
                "allow_write": false,
                "allow_photo_mode": true,
                "is_photo_album": true,
            })
        })
        .collect::<Vec<_>>();
    Ok(Json(safe_shares))
}

pub(crate) fn delete_photo_album_shares(state: &ApiState, album_id: i64) {
    let Ok(shares) = state.metadata.list_shares_for_photo_album(album_id) else {
        return;
    };
    for share in shares {
        let _ = state.metadata.delete_share(&share.token);
    }
    announce_shares_changed();
}

pub async fn list_all_shares(
    State(state): State<Arc<ApiState>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    if !sharing_enabled(&state) {
        return Ok(Json(Vec::<serde_json::Value>::new()));
    }

    let uid = crate::api::util::try_extract_uid(&headers)
        .ok_or((StatusCode::UNAUTHORIZED, "Missing X-User-ID".to_string()))?;
    let is_admin = state.is_admin_uid(uid);

    let shares = state.metadata.list_all_shares().map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Database error: {}", e),
        )
    })?;

    let mut safe_shares = Vec::new();
    for s in shares {
        if let Some(album_id) = s.photo_album_id {
            let album = match state.photo_store.get_album(album_id, s.created_by) {
                Ok(Some(album)) => album,
                _ => continue,
            };
            if !is_admin && s.created_by != uid {
                continue;
            }
            safe_shares.push(serde_json::json!({
                "token": s.token,
                "handle": crate::common::util::share_handle(&s.token),
                "photo_album_id": album_id,
                "inode_id": null,
                "inode_name": album.title,
                "has_password": s.password_hash.is_some(),
                "expires_at": s.expires_at,
                "created_at": s.created_at,
                "created_by": s.created_by,
                "allow_write": false,
                "allow_photo_mode": true,
                "is_photo_album": true,
            }));
            continue;
        }

        let Some(inode_id) = s.inode_id else {
            continue;
        };
        let inode = state.metadata.get_inode(inode_id).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Database error: {}", e),
            )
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

        safe_shares.push(serde_json::json!({
            "token": s.token,
            "handle": crate::common::util::share_handle(&s.token),
            "inode_id": s.inode_id,
            "inode_name": inode.name,
            "has_password": s.password_hash.is_some(),
            "expires_at": s.expires_at,
            "created_at": s.created_at,
            "created_by": s.created_by,
            "allow_write": s.allow_write,
            "allow_photo_mode": s.allow_photo_mode,
            "is_photo_album": false,
        }));
    }

    Ok(Json(safe_shares))
}

/// `DELETE /shares/:id` takes either the token (its creator) or the opaque
/// handle the share lists hand to everyone else who may revoke it.
fn resolve_share_token_or_handle(
    state: &Arc<ApiState>,
    id: &str,
) -> Result<Option<crate::common::metadata::Share>, (StatusCode, String)> {
    let db_error = |e: Box<dyn std::error::Error + Send + Sync>| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Database error: {}", e),
        )
    };
    if let Some(share) = state.metadata.get_share(id).map_err(db_error)? {
        return Ok(Some(share));
    }
    Ok(state
        .metadata
        .list_all_shares()
        .map_err(db_error)?
        .into_iter()
        .find(|share| crate::common::util::share_handle(&share.token) == id))
}

pub async fn delete_share(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    if !sharing_enabled(&state) {
        return Err((
            StatusCode::FORBIDDEN,
            "Sharing is disabled by administrator".to_string(),
        ));
    }

    let uid = crate::api::util::try_extract_uid(&headers)
        .ok_or((StatusCode::UNAUTHORIZED, "Missing X-User-ID".to_string()))?;

    let is_admin = state.is_admin_uid(uid);

    let share = resolve_share_token_or_handle(&state, &token)?;

    if let Some(share) = share {
        let token = share.token.clone();
        // Must be admin or the creator of the share to delete it, or have write access to the inode
        let can_delete = if share.photo_album_id.is_some() {
            is_admin || share.created_by == uid
        } else {
            let inode = share
                .inode_id
                .and_then(|ino| state.metadata.get_inode(ino).unwrap_or(None));
            is_admin || share.created_by == uid || inode.is_some_and(|i| i.can_write(uid, 1000))
        };

        if !can_delete {
            return Err((StatusCode::FORBIDDEN, "Permission denied".to_string()));
        }

        state.metadata.delete_share(&token).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Database error: {}", e),
            )
        })?;
        announce_shares_changed();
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
    /// `true` unless the share has a password the caller has not yet
    /// verified. The frontend uses it to skip the password prompt for a
    /// returning visitor and to know when the redacted fields are real.
    pub password_verified: bool,
}

fn escape_html(value: &str) -> String {
    let mut escaped = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '"' => escaped.push_str("&quot;"),
            '\'' => escaped.push_str("&#39;"),
            _ => escaped.push(ch),
        }
    }
    escaped
}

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

fn share_kind_label(info: &PublicShareInfo, language: &str) -> &'static str {
    let is_ja = language.to_lowercase().starts_with("ja");
    if info.is_photo_album {
        return if is_ja {
            "共有写真アルバム"
        } else {
            "Shared photo album"
        };
    }
    match (info.allow_photo_mode, info.is_dir, is_ja) {
        (true, true, true) => "写真ギャラリー",
        (true, true, false) => "Photo gallery",
        (_, true, true) => "共有フォルダ",
        (_, true, false) => "Shared folder",
        (_, false, true) => "共有ファイル",
        (_, false, false) => "Shared file",
    }
}

fn share_description(info: &PublicShareInfo, language: &str) -> String {
    let name = info.name.trim();
    let label = share_kind_label(info, language);
    if name.is_empty() {
        label.to_string()
    } else {
        format!("{label}: {name}")
    }
}

fn share_title(info: &PublicShareInfo, instance_name: &str) -> String {
    let name = info.name.trim();
    let instance = instance_name.trim();
    match (!name.is_empty(), !instance.is_empty()) {
        (true, true) => format!("{name} | {instance}"),
        (true, false) => name.to_string(),
        (false, true) => instance.to_string(),
        (false, false) => "Share".to_string(),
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

fn apply_html_lang(html: &str, language: &str) -> String {
    let lang = if language.to_lowercase().starts_with("ja") {
        "ja"
    } else {
        "en"
    };

    if html.contains("<html lang=") {
        return html.to_string();
    }

    html.replacen("<html>", &format!("<html lang=\"{lang}\">"), 1)
}

fn build_share_page_html(
    base_html: &str,
    language: &str,
    instance_name: &str,
    title: &str,
    description: &str,
    canonical_url: &str,
    image_url: &str,
) -> String {
    let html = apply_html_lang(base_html, language);
    let html = replace_first_title_tag(&html, title);
    let locale = if language.to_lowercase().starts_with("ja") {
        "ja_JP"
    } else {
        "en_US"
    };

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
/// into the page does not run (spa-csp-2026-10-05.md). Caddy sends it with the
/// app's other pages (async-setup.sh `SPA_CONTENT_SECURITY_POLICY`); this is
/// the copy for the /share page, which the backend serves itself. A test holds
/// the two together.
pub(crate) const SPA_CONTENT_SECURITY_POLICY: &str =
    "script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'";

fn load_frontend_index_html() -> Result<String, std::io::Error> {
    const CANDIDATES: [&str; 5] = [
        "../frontend-web/dist/index.html",
        "../../frontend-web/dist/index.html",
        "../../../frontend-web/dist/index.html",
        "apps/frontend-web/dist/index.html",
        "/opt/rag-system/apps/frontend-web/dist/index.html",
    ];

    let mut last_error = None;
    for candidate in CANDIDATES {
        match std::fs::read_to_string(candidate) {
            Ok(html) => return Ok(html),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                last_error = Some(err);
            }
            Err(err) => return Err(err),
        }
    }

    Err(last_error.unwrap_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "frontend dist index.html not found",
        )
    }))
}

fn build_public_share_info(
    token: &str,
    share: &Share,
    inode: &crate::common::inode::Inode,
) -> PublicShareInfo {
    let mime_type = if inode.kind == crate::common::inode::FileKind::Directory {
        None
    } else {
        Some(crate::common::media_types::content_type_for_name(
            &inode.name,
        ))
    };

    PublicShareInfo {
        name: inode.name.clone(),
        is_dir: inode.kind == crate::common::inode::FileKind::Directory,
        size: inode.size,
        mtime: inode
            .mtime
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs(),
        file_uuid: inode.file_uuid.clone(),
        preview_url: if inode.kind == crate::common::inode::FileKind::Directory {
            None
        } else {
            inode
                .file_uuid
                .as_ref()
                .map(|uuid| public_share_preview_url(token, uuid))
        },
        has_password: share.password_hash.is_some(),
        expires_at: share.expires_at,
        mime_type,
        allow_write: share.allow_write,
        allow_photo_mode: share.allow_photo_mode,
        is_photo_album: share.photo_album_id.is_some(),
        password_verified: true,
    }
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
    token: &str,
    share: &Share,
    inode: &crate::common::inode::Inode,
    headers: Option<&axum::http::HeaderMap>,
) -> PublicShareInfo {
    let info = build_public_share_info(token, share, inode);
    let verified = match headers {
        Some(headers) => ensure_share_cookie(share, token, headers).is_ok(),
        None => share.password_hash.is_none(),
    };
    if verified {
        info
    } else {
        redact_public_share_info(info)
    }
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
        password_verified: false,
    }
}

fn is_share_valid(share: &Share) -> Result<(), (StatusCode, String)> {
    if crate::api::util::is_expired(share.expires_at) {
        return Err((StatusCode::GONE, "Share link has expired".to_string()));
    }
    Ok(())
}

fn ensure_share_cookie(
    share: &Share,
    token: &str,
    headers: &axum::http::HeaderMap,
) -> Result<(), (StatusCode, String)> {
    let Some(password_hash) = share.password_hash.as_deref() else {
        return Ok(());
    };

    let cookie_name = format!("share_{}", token);
    let cookies = headers
        .get(axum::http::header::COOKIE)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("");

    let verified = crate::common::util::extract_cookie_value(cookies, &cookie_name)
        .map(|value| crate::common::util::verify_access_token(token, password_hash, value))
        .unwrap_or(false);
    if verified {
        Ok(())
    } else {
        Err((
            StatusCode::UNAUTHORIZED,
            "Password verification required".to_string(),
        ))
    }
}

pub(crate) fn load_public_share_record(
    state: &Arc<ApiState>,
    token: &str,
    headers: Option<&axum::http::HeaderMap>,
) -> Result<Share, (StatusCode, String)> {
    if !sharing_enabled(state) {
        return Err((StatusCode::NOT_FOUND, "Share not found".to_string()));
    }

    let share = state
        .metadata
        .get_share(token)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "Share not found".to_string()))?;
    // The heavy-read gate counts the share by this token, the one it is
    // stored under, not by how the path spelled it (SE-68).
    crate::common::heavy_read::settle_share(&share.token);
    // A link acts as the account that made it. One whose creator the identity
    // provider no longer has is not served, whatever it was set to allow
    // (security-review-2026-10-10.md SD-43).
    if state.directory.account_is_gone(share.created_by) {
        return Err((StatusCode::NOT_FOUND, "Share not found".to_string()));
    }
    is_share_valid(&share)?;

    if let Some(headers) = headers {
        ensure_share_cookie(&share, token, headers)?;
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

/// Synthetic inode numbers for album shares: `ALBUM_SHARE_INODE_BASE + album_id`.
/// Real inodes never reach this range (backends use `(idx + 1) << 48` at most).
pub(crate) const ALBUM_SHARE_INODE_BASE: u64 = 1 << 62;

fn album_share_id(inode: &crate::common::inode::Inode) -> Option<i64> {
    (inode.id >= ALBUM_SHARE_INODE_BASE).then(|| (inode.id - ALBUM_SHARE_INODE_BASE) as i64)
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
) -> Result<Vec<(String, u64)>, (StatusCode, String)> {
    let gate = album_share_gate(state, owner_uid, album_id);
    let rows = state
        .photo_store
        .album_share_rows(album_id, &gate)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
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
    crate::api::photos::asset_gate(
        state,
        owner_uid,
        CatalogScope::Album { album_id, owner_uid },
        |asset| crate::api::photos::asset_visible(state, asset, owner_uid),
    )
}

/// The sum of the sizes of an album share's photos: one aggregate query, plus
/// the photos on another backend (which SQL cannot size) by their inode.
fn album_share_total_size(
    state: &Arc<ApiState>,
    owner_uid: u32,
    album_id: i64,
) -> Result<u64, (StatusCode, String)> {
    let gate = album_share_gate(state, owner_uid, album_id);
    let mut total = state
        .photo_store
        .album_share_total_size(&gate)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    for foreign in &gate.visible_foreign {
        if let Ok(Some(inode)) = state.metadata.get_inode(*foreign as u64) {
            total = total.saturating_add(inode.size);
        }
    }
    Ok(total)
}

/// Directory entries of a share root or any directory below it. Album shares
/// are synthetic directories whose entries come from the photo store.
fn share_children(
    state: &Arc<ApiState>,
    inode: &crate::common::inode::Inode,
) -> Result<Vec<(String, u64)>, (StatusCode, String)> {
    if let Some(album_id) = album_share_id(inode) {
        return album_share_entries(state, inode.owner_uid, album_id);
    }
    Ok(state
        .metadata
        .readdir(inode.id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .into_iter()
        .map(|entry| (entry.name, entry.ino))
        .collect())
}

/// Run a scan of a share's directory (`work`) on a blocking thread rather
/// than on an async worker. An album's scan (a listing with one inode read
/// per photo, a ZIP's entries) is also one of the few heavy reads at a time,
/// the slot held by the thread that scans (`gated`; SD-14).
async fn scan_share<T: Send + 'static>(
    gated: bool,
    work: impl FnOnce() -> Result<T, (StatusCode, String)> + Send + 'static,
) -> Result<T, (StatusCode, String)> {
    let slot = if gated {
        match crate::common::heavy_read::enter().await {
            Some(slot) => Some(slot),
            None => {
                return Err((
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Too many large reads at once; try again shortly".to_string(),
                ))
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
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
}

fn share_lookup(
    state: &Arc<ApiState>,
    inode: &crate::common::inode::Inode,
    name: &str,
) -> Result<Option<u64>, (StatusCode, String)> {
    if album_share_id(inode).is_some() {
        return Ok(share_children(state, inode)?
            .into_iter()
            .find(|(child_name, _)| child_name == name)
            .map(|(_, ino)| ino));
    }
    state
        .metadata
        .lookup(inode.id, name)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

fn build_album_share_inode(
    state: &Arc<ApiState>,
    share: &Share,
    album_id: i64,
) -> Result<Arc<crate::common::inode::Inode>, (StatusCode, String)> {
    let album = state
        .photo_store
        .get_album(album_id, share.created_by)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "Photo album not found".to_string()))?;

    // The synthetic album directory borrows the root's attributes.
    let anchor = state
        .metadata
        .get_inode(crate::common::metadata::ROOT_INODE)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((
            StatusCode::NOT_FOUND,
            "Share storage anchor not found".to_string(),
        ))?;
    let mut inode = anchor.as_ref().clone();
    inode.id = ALBUM_SHARE_INODE_BASE + album_id as u64;
    inode.parent_id = 0;
    inode.name = album.title;
    inode.kind = crate::common::inode::FileKind::Directory;
    inode.owner_uid = share.created_by;
    inode.file_uuid = None;
    inode.size = 0;
    let album_time =
        std::time::UNIX_EPOCH + std::time::Duration::from_secs(album.updated_at.max(0) as u64);
    inode.atime = album_time;
    inode.mtime = album_time;
    inode.ctime = album_time;
    inode.crtime = album_time;

    inode.size = album_share_total_size(state, share.created_by, album_id)?;

    Ok(Arc::new(inode))
}

pub(crate) fn load_public_share(
    state: &Arc<ApiState>,
    token: &str,
    headers: Option<&axum::http::HeaderMap>,
) -> Result<(Share, Arc<crate::common::inode::Inode>), (StatusCode, String)> {
    let share = load_public_share_record(state, token, headers)?;
    if let Some(album_id) = share.photo_album_id {
        let album_inode = build_album_share_inode(state, &share, album_id)?;
        return Ok((share, album_inode));
    }

    let root_ino = share
        .inode_id
        .ok_or((StatusCode::NOT_FOUND, "Share has no target".to_string()))?;
    let root_inode = state
        .metadata
        .get_inode(root_ino)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((
            StatusCode::NOT_FOUND,
            "Target file not found or deleted".to_string(),
        ))?;

    // A root that lost its last name (unlinked while a handle is open, or
    // waiting in the removal queue) is gone: it is nowhere in the tree to
    // be walked from, and its path is nothing, not `/`
    // (security-review-2026-10-12.md SE-24).
    if share_root_path(state, root_inode.id)?.is_none() {
        return Err((
            StatusCode::NOT_FOUND,
            "Target file not found or deleted".to_string(),
        ));
    }

    let root_inode = Arc::new(crate::api::files::inode_for_response(
        state.as_ref(),
        &root_inode,
        share.created_by,
    ));

    if !crate::api::util::check_visible(state, &root_inode, share.created_by) {
        return Err((StatusCode::NOT_FOUND, "Share not found".to_string()));
    }

    Ok((share, root_inode))
}

/// The path of a share's root inode: `/` for the root folder, `None` for an
/// inode with no name in the tree. `util::get_full_path` answers `/` for
/// both, which is right for a label and wrong for a confinement.
fn share_root_path(
    state: &Arc<ApiState>,
    ino: u64,
) -> Result<Option<String>, (StatusCode, String)> {
    state
        .metadata
        .get_path(ino)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

fn resolve_shared_inode(
    state: &Arc<ApiState>,
    root_inode: Arc<crate::common::inode::Inode>,
    query_path: Option<&String>,
    uid: u32,
) -> Result<Arc<crate::common::inode::Inode>, (StatusCode, String)> {
    walk_shared_path(state, root_inode, query_path, uid).map(|(_, target)| target)
}

/// The folder a walk found an entry in, and the name it used there.
type WalkedName = (Arc<crate::common::inode::Inode>, String);

/// The inode a `path` below the share root names, and the folder and name the
/// walk found it by (`None` for the root itself).
///
/// The target is returned as the store read it, which for a file with more
/// than one name is its first name, not the one the walk used (`load_inodes`
/// orders by parent and name). What an endpoint that changes a name needs is
/// [`named_by_the_walk`] of this pair.
fn walk_shared_path(
    state: &Arc<ApiState>,
    root_inode: Arc<crate::common::inode::Inode>,
    query_path: Option<&String>,
    uid: u32,
) -> Result<(Option<WalkedName>, Arc<crate::common::inode::Inode>), (StatusCode, String)> {
    let mut parent: Option<WalkedName> = None;
    let mut current_inode = root_inode;
    if let Some(req_path) = query_path {
        for part in req_path.split('/') {
            if part.is_empty() {
                continue;
            }
            if part == "." || part == ".." {
                return Err((StatusCode::BAD_REQUEST, "Invalid path".to_string()));
            }
            if current_inode.kind != crate::common::inode::FileKind::Directory {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "Cannot navigate into a file".to_string(),
                ));
            }
            let child_ino = share_lookup(state, &current_inode, part)?.ok_or((
                StatusCode::NOT_FOUND,
                format!("Path part not found: {}", part),
            ))?;
            let child = state
                .metadata
                .get_inode(child_ino)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
                .ok_or((StatusCode::NOT_FOUND, "File not found".to_string()))?;
            if !crate::api::util::check_visible(state, &child, uid) {
                return Err((StatusCode::NOT_FOUND, "File not found".to_string()));
            }
            parent = Some((current_inode, part.to_string()));
            current_inode = child;
        }
    }

    Ok((parent, current_inode))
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
/// An album's synthetic folder is no real parent, so it leaves the inode as
/// it was.
fn named_by_the_walk(
    (parent, name): &WalkedName,
    target: &crate::common::inode::Inode,
) -> crate::common::inode::Inode {
    let mut named = target.clone();
    if album_share_id(parent).is_none() {
        named.parent_id = parent.id;
        named.name = name.clone();
    }
    named
}

/// Whether `candidate` is the share root or lives under it, with every step of
/// the way visible to the share's owner.
///
/// Two shapes, because an album share is a synthetic directory whose entries'
/// real parents are elsewhere in the tree: the chain walk would never reach it,
/// so its children are matched against the listing instead.
fn ensure_under_share_root(
    state: &Arc<ApiState>,
    root_inode: &Arc<crate::common::inode::Inode>,
    candidate: &Arc<crate::common::inode::Inode>,
    uid: u32,
) -> Result<(), (StatusCode, String)> {
    let missing = || (StatusCode::NOT_FOUND, "File not found".to_string());

    // Only an album is matched against its listing. A folder share read its
    // whole root for every `?uuid=` request first, before the walk up that
    // decides it (security-review-2026-10-06.md SR-58).
    if let Some(album_id) = album_share_id(root_inode) {
        // One lookup in the album's items, then the owner's view of that
        // one photo: not the whole album's listing on every request
        // (SD-14).
        let listed = state
            .photo_store
            .album_has_asset(album_id, root_inode.owner_uid, candidate.id as i64)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let in_index = state
            .photo_store
            .get_asset(candidate.id as i64)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .is_some_and(|asset| {
                state
                    .photo_store
                    .asset_index_visible_for_user(uid, &asset)
                    .unwrap_or(true)
            });
        if listed && in_index && crate::api::util::check_visible(state, candidate, uid) {
            return Ok(());
        }
        return Err(missing());
    }

    let mut current_inode = candidate.clone();
    loop {
        if !crate::api::util::check_visible(state, &current_inode, uid) {
            return Err(missing());
        }

        if current_inode.id == root_inode.id {
            return Ok(());
        }

        if current_inode.parent_id == 0 || current_inode.parent_id == current_inode.id {
            break;
        }

        current_inode = state
            .metadata
            .get_inode(current_inode.parent_id)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or_else(missing)?;
    }

    Err(missing())
}

pub(crate) fn resolve_shared_inode_by_uuid(
    state: &Arc<ApiState>,
    root_inode: Arc<crate::common::inode::Inode>,
    query_uuid: &str,
    uid: u32,
) -> Result<Arc<crate::common::inode::Inode>, (StatusCode, String)> {
    let candidate = state
        .metadata
        .get_inode_by_uuid(query_uuid)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "File not found".to_string()))?;

    ensure_under_share_root(state, &root_inode, &candidate, uid)?;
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
/// synthetic folder whose entries are its photos, so its walk starts there
/// and not in the photo's real folder.
fn resolve_shared_relative(
    state: &Arc<ApiState>,
    root_inode: Arc<crate::common::inode::Inode>,
    query_uuid: &str,
    relative: &str,
    uid: u32,
) -> Result<Arc<crate::common::inode::Inode>, (StatusCode, String)> {
    let missing = || (StatusCode::NOT_FOUND, "File not found".to_string());
    let internal = |e: Box<dyn std::error::Error + Send + Sync>| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string());
    if root_inode.kind != crate::common::inode::FileKind::Directory {
        return Err((
            StatusCode::BAD_REQUEST,
            "Share is a single file".to_string(),
        ));
    }
    // The shape of the reference says nothing about the tree, so its refusals
    // may stay 400.
    let steps = crate::api::files::relative_steps(relative)?;

    let base = resolve_shared_inode_by_uuid(state, root_inode.clone(), query_uuid, uid)?;

    // The folders from the share root down to the one the base is in.
    let mut folders: Vec<Arc<crate::common::inode::Inode>> = Vec::new();
    if album_share_id(&root_inode).is_none() {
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
            folders.push(folder);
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
    folders.insert(0, root_inode.clone());

    let visible = |inode: &crate::common::inode::Inode| crate::api::util::check_visible(state, inode, uid);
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
        if child.kind == crate::common::inode::FileKind::Directory {
            folders.push(child.clone());
        } else if n != last {
            return Err(missing());
        }
        current = child;
    }

    // The walk is by names below the root; this is the first name of the
    // result, which a request that changes a name (resolve_named_entry) acts
    // on, so it has to be inside the share as well.
    ensure_under_share_root(state, &root_inode, &current, uid)?;
    Ok(current)
}

/// Everything that can act as a share's owner.
///
/// A public-share endpoint runs unauthenticated but calls internal handlers as
/// the share's *creator*, so the entire permission boundary is "was the target
/// checked against the share's scope first". Each handler used to synthesise
/// the owner's headers itself after its own preamble, and one handler
/// forgetting a check would have let a share visitor reach the creator's whole
/// tree.
///
/// Those headers now exist only inside [`ScopedShare`], whose fields are
/// private to this module: the parent module cannot build one, and every
/// function here that hands one out performs the check its name describes.
/// Forgetting the check is a compile error rather than a silent hole.
mod share_scope {
    use super::{ApiState, PhotoAsset, SharePhotoScope};
    use axum::http::{HeaderMap, StatusCode};
    use std::sync::Arc;

    type Inode = Arc<crate::common::inode::Inode>;
    type Failure = (StatusCode, String);

    /// Proof that a public-share request was narrowed to something the share
    /// covers, and the only source of owner-impersonating headers.
    pub(super) struct ScopedShare {
        owner_uid: u32,
        owner_headers: HeaderMap,
    }

    impl ScopedShare {
        /// Private on purpose: the checked constructors below are the only
        /// callers, which is what makes holding a `ScopedShare` mean something.
        fn mint(visitor_headers: &HeaderMap, owner_uid: u32) -> Self {
            let mut owner_headers = HeaderMap::new();
            if let Ok(uid_header) = axum::http::HeaderValue::from_str(&owner_uid.to_string()) {
                owner_headers.insert("X-User-ID", uid_header);
            }
            // `Range` is the visitor's own and is the only header carried
            // across; nothing else from an unauthenticated request is trusted.
            if let Some(range) = visitor_headers.get("Range") {
                owner_headers.insert("Range", range.clone());
            }
            Self {
                owner_uid,
                owner_headers,
            }
        }

        /// The share's creator: public callers act with that user's visibility.
        pub(super) fn owner_uid(&self) -> u32 {
            self.owner_uid
        }

        /// Headers for calling an internal handler on the owner's behalf.
        pub(super) fn owner_headers(self) -> HeaderMap {
            self.owner_headers
        }
    }

    /// Resolve `uuid` / `path` to an inode that actually lives under the
    /// share's root — the check every file-tree endpoint depends on.
    pub(super) fn resolve_inode(
        state: &Arc<ApiState>,
        visitor_headers: &HeaderMap,
        root_inode: Inode,
        owner_uid: u32,
        query_uuid: Option<&String>,
        query_path: Option<&String>,
    ) -> Result<(Inode, ScopedShare), Failure> {
        let query_uuid = query_uuid.filter(|uuid| !uuid.trim().is_empty());
        let query_path = query_path.filter(|path| !path.trim().is_empty());
        let inode = match (query_uuid, query_path) {
            // Both: `path` is relative to the file `uuid`, which is how a
            // viewer resolves a reference found inside the file it is showing
            // (viewer-relative-asset-resolution-2026-09-21.md).
            (Some(uuid), Some(path)) => {
                super::resolve_shared_relative(state, root_inode, uuid, path, owner_uid)?
            }
            (Some(uuid), None) => {
                super::resolve_shared_inode_by_uuid(state, root_inode, uuid, owner_uid)?
            }
            (None, path) => super::resolve_shared_inode(state, root_inode, path, owner_uid)?,
        };
        Ok((inode, ScopedShare::mint(visitor_headers, owner_uid)))
    }

    /// An entry of the share and the name it was reached by: what a request
    /// that changes a name (delete, rename) acts on (SE-2).
    pub(super) struct NamedEntry {
        /// The folder holding the name, inside the share or the share root
        /// itself. `None` for the share root, which has no name in the share.
        pub(super) parent: Option<Inode>,
        /// The entry, with `parent_id` and `name` set to `parent` and the name
        /// the request used, not the first name of an inode that has several.
        pub(super) target: Inode,
    }

    /// [`resolve_inode`] for an endpoint that changes the name it resolved.
    ///
    /// `path` is walked from the share root as `parent / name`, and the entry
    /// is returned under that pair (see `named_by_the_walk`). A `uuid` names
    /// the file and not a name, so it must have its first name inside the
    /// share (`ensure_under_share_root`, which `resolve_inode` already holds
    /// it to), and that is the name returned.
    ///
    /// Used by the delete and the rename. The share's path display (SE-6) asks
    /// for the same thing, a name below the share root; the resolution of
    /// references inside a file (SE-36) walks on its own and shares only the
    /// check on the first name of its result (`ensure_under_share_root`).
    pub(super) fn resolve_named_entry(
        state: &Arc<ApiState>,
        visitor_headers: &HeaderMap,
        root_inode: Inode,
        owner_uid: u32,
        query_uuid: Option<&String>,
        query_path: Option<&String>,
    ) -> Result<(NamedEntry, ScopedShare), Failure> {
        let by_uuid = query_uuid.filter(|uuid| !uuid.trim().is_empty()).is_some();
        let entry = if by_uuid {
            let (target, _) = resolve_inode(
                state,
                visitor_headers,
                root_inode.clone(),
                owner_uid,
                query_uuid,
                query_path,
            )?;
            let parent = if target.id == root_inode.id {
                None
            } else {
                Some(
                    state
                        .metadata
                        .get_inode(target.parent_id)
                        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
                        .ok_or((StatusCode::NOT_FOUND, "File not found".to_string()))?,
                )
            };
            NamedEntry { parent, target }
        } else {
            let query_path = query_path.filter(|path| !path.trim().is_empty());
            let (walked, target) = super::walk_shared_path(state, root_inode, query_path, owner_uid)?;
            match walked {
                Some(walked) => NamedEntry {
                    target: Arc::new(super::named_by_the_walk(&walked, &target)),
                    parent: Some(walked.0),
                },
                None => NamedEntry { parent: None, target },
            }
        };
        Ok((entry, ScopedShare::mint(visitor_headers, owner_uid)))
    }

    /// Whether the share's scope covers `asset` and its owner can see it.
    /// Exposed as a plain predicate for the listing filters; the endpoints that
    /// go on to call an internal handler use [`scope_photo_asset`] instead, so
    /// that both answers come from this one implementation.
    pub(super) fn photo_asset_visible_for_share(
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
        crate::api::util::check_visible(state, &inode, uid)
            && state
                .photo_store
                .asset_index_visible_for_user(uid, asset)
                .unwrap_or(true)
    }

    /// [`photo_asset_visible_for_share`], as the permission to act for the
    /// owner on that one asset.
    pub(super) fn scope_photo_asset(
        state: &ApiState,
        visitor_headers: &HeaderMap,
        root: &SharePhotoScope,
        asset: &PhotoAsset,
        owner_uid: u32,
    ) -> Option<ScopedShare> {
        photo_asset_visible_for_share(state, root, asset, owner_uid)
            .then(|| ScopedShare::mint(visitor_headers, owner_uid))
    }

    /// The face behind a thumbnail request, resolved to one the share covers.
    pub(super) fn scope_photo_face(
        state: &ApiState,
        visitor_headers: &HeaderMap,
        root: &SharePhotoScope,
        face_ref_id: i64,
        owner_uid: u32,
    ) -> Result<Option<(i64, ScopedShare)>, Failure> {
        Ok(
            super::resolve_public_photo_face_thumbnail_id(state, root, face_ref_id, owner_uid)?
                .map(|face_id| (face_id, ScopedShare::mint(visitor_headers, owner_uid))),
        )
    }

    /// The photo event stream is scoped by directory prefix rather than by one
    /// asset, so the check is that the share is a directory share at all.
    pub(super) fn scope_photo_directory(
        visitor_headers: &HeaderMap,
        root: &SharePhotoScope,
        owner_uid: u32,
    ) -> Option<(String, ScopedShare)> {
        root.directory_path()
            .map(|path| (path.to_string(), ScopedShare::mint(visitor_headers, owner_uid)))
    }
}

use share_scope::{photo_asset_visible_for_share, ScopedShare};

/// Which query key carries the path within the share for a given endpoint.
///
/// Historical split: the endpoints that address a file directly use `path`,
/// while the ones that then reach *inside* that file (archive entries, SQLite
/// tables) use `subpath` and keep `path` for the entry within the container.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum SharePathKey {
    Path,
    Subpath,
}

impl SharePathKey {
    fn as_str(self) -> &'static str {
        match self {
            SharePathKey::Path => "path",
            SharePathKey::Subpath => "subpath",
        }
    }
}

/// A public-share request that has been fully authorised: the token was valid
/// and unexpired, the password cookie checked, and the requested `uuid`/`path`
/// resolved to a file that actually lives under the shared root.
///
/// `owner_headers` comes from a [`share_scope::ScopedShare`], so it can only
/// exist for a target the share was checked to cover.
pub(crate) struct PublicShareTarget {
    pub uuid: String,
    /// The share's creator: public callers act with that user's visibility.
    pub owner_uid: u32,
    pub owner_headers: axum::http::HeaderMap,
}

/// The single entry point for "resolve a public-share token + query to a file".
///
/// Replaces the copy of `load_public_share` -> resolve -> `file_uuid.ok_or` ->
/// owner headers that each delegating handler used to carry.
pub(crate) fn resolve_public_share_target(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
    query: &std::collections::HashMap<String, String>,
    path_key: SharePathKey,
) -> Result<PublicShareTarget, (StatusCode, String)> {
    let (share, root_inode) = load_public_share(state, token, Some(headers))?;
    let (inode, scope) = share_scope::resolve_inode(
        state,
        headers,
        root_inode,
        share.created_by,
        query.get("uuid"),
        query.get(path_key.as_str()),
    )?;
    let uuid = inode.file_uuid.clone().ok_or((
        StatusCode::BAD_REQUEST,
        "Item is a directory or missing UUID".to_string(),
    ))?;
    Ok(PublicShareTarget {
        uuid,
        owner_uid: scope.owner_uid(),
        owner_headers: scope.owner_headers(),
    })
}

#[derive(Clone)]
enum SharePhotoScope {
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
    fn contains(&self, asset: &PhotoAsset) -> bool {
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

    fn directory_path(&self) -> Option<&str> {
        match self {
            Self::Directory { virtual_path } => Some(virtual_path),
            Self::Album { .. } => None,
        }
    }

    /// The path a visitor's words are matched against: the one the response
    /// shows (`share_relative_photo_path`), never the folders above the
    /// share (security-review-2026-10-12.md SE-5).
    fn path_match(&self) -> PathMatch {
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
    fn dir_prefixes_for_visitor(&self, prefixes: Vec<String>) -> Vec<String> {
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
    fn as_catalog_scope(&self) -> CatalogScope {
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
) -> Result<SharePhotoScope, (StatusCode, String)> {
    let virtual_path = share_root_path(state, inode.id)?.ok_or((
        StatusCode::NOT_FOUND,
        "Target file not found or deleted".to_string(),
    ))?;
    Ok(SharePhotoScope::Directory { virtual_path })
}

pub async fn get_public_share_info(
    State(state): State<Arc<ApiState>>,
    headers: axum::http::HeaderMap,
    Path(token): Path<String>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    // Loaded without the cookie check so the lock screen can render, then
    // redacted unless the cookie proves the password.
    let (share, inode) = load_public_share(&state, &token, None)?;
    let inode = inode_for_response(&state, &inode, share.created_by);
    Ok(Json(public_share_info_for_request(
        &token,
        &share,
        &inode,
        Some(&headers),
    )))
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
        return StatusCode::NOT_FOUND.into_response();
    }

    let (share, inode) = match load_public_share(&state, token, None) {
        Ok(value) => value,
        Err((status, message)) => return (status, message).into_response(),
    };
    let inode = inode_for_response(&state, &inode, share.created_by);
    let info = public_share_info_for_request(token, &share, &inode, Some(&headers));

    let app_config = crate::api::config::resolve_app_config(&state);
    let instance_name = app_config.instance_name.trim().to_string();
    let default_language = app_config.default_language.trim().to_string();
    let origin = request_origin(&headers);
    let title = share_title(&info, &instance_name);
    let description = share_description(&info, &default_language);
    let canonical_url = format!("{}/share/{}", origin.trim_end_matches('/'), token);
    let image_url = share_og_image_url(&origin, &info);

    let base_html = match load_frontend_index_html() {
        Ok(html) => html,
        Err(err) => {
            tracing::error!(error = %err, "failed to load the frontend index.html for a shared page");
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                "Frontend assets are not built",
            )
                .into_response();
        }
    };

    let html = build_share_page_html(
        &base_html,
        &default_language,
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
            SPA_CONTENT_SECURITY_POLICY,
        )
        .body(axum::body::Body::from(html))
        .unwrap()
}

// Router combining these standard routes
pub fn internal_router() -> Router<Arc<ApiState>> {
    Router::new()
        .route(
            "/api/v1/internal/files/:ino/shares",
            post(create_share).get(list_shares),
        )
        .route("/api/v1/internal/shares", get(list_all_shares))
        .route("/api/v1/internal/shares/:token", delete(delete_share))
        .route(
            "/api/v1/internal/photos/albums/:id/shares",
            post(create_photo_album_share).get(list_photo_album_shares),
        )
}

/// Shares one user may keep on one file, folder or album, and in all
/// (security-review-2026-10-10.md SD-30: a share could be made again and
/// again with a new expiry, and each one is one more Argon2 check on every
/// later request to make the same share).
const MAX_OWN_SHARES_PER_TARGET: usize = 100;
const MAX_SHARES_PER_USER: usize = 5000;

fn ensure_share_quota(
    state: &Arc<ApiState>,
    uid: u32,
    own_on_target: usize,
) -> Result<(), (StatusCode, String)> {
    let too_many = |what: &str| {
        (StatusCode::TOO_MANY_REQUESTS, format!("Too many shares {what}; delete some first"))
    };
    if own_on_target >= MAX_OWN_SHARES_PER_TARGET {
        return Err(too_many("on this item"));
    }
    match state.metadata.count_shares_created_by(uid) {
        Ok(count) if count >= MAX_SHARES_PER_USER => Err(too_many("by this user")),
        Ok(_) => Ok(()),
        Err(error) => Err((StatusCode::INTERNAL_SERVER_ERROR, format!("Database error: {error}"))),
    }
}

/// The hash of the password a new share asks for (none for none), made on a
/// blocking thread.
async fn hash_requested_password(
    requested: Option<String>,
) -> Result<Option<String>, (StatusCode, String)> {
    let Some(password) = requested else {
        return Ok(None);
    };
    crate::common::util::hash_password_blocking(password)
        .await
        .map(Some)
        .ok_or((StatusCode::INTERNAL_SERVER_ERROR, "Could not hash the password".to_string()))
}

/// Which of the caller's own shares of a target a request for the same
/// settings can take back. The cheap parts (`same_settings`, whether there
/// is a password at all) decide first; the password is checked, with one
/// Argon2 run each on a blocking thread, only against what is left
/// (SD-30, SD-77).
async fn find_reusable_share(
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
        .route(
            "/api/v1/public/shares/:token/content",
            get(get_public_share_content),
        )
        .route(
            "/api/v1/public/shares/:token/preview",
            get(get_public_share_preview),
        )
        .route(
            "/api/v1/public/shares/:token/upload",
            // A file's content, streamed; the router's small public limit is
            // for everything else under it (PA-13).
            post(upload_public_share_file)
                .layer(axum::extract::DefaultBodyLimit::max(super::BODY_LIMIT_FILE)),
        )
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
        .route(
            "/api/v1/public/shares/:token/download",
            get(get_public_share_download).post(post_public_share_download_selection),
        )
        .route(
            "/api/v1/public/shares/:token/thumbnail",
            get(get_public_share_thumbnail),
        )
        .route(
            "/api/v1/public/shares/:token/metadata",
            get(get_public_share_metadata),
        )
        .route(
            "/api/v1/public/shares/:token/metadata/rich",
            get(get_public_share_rich_metadata),
        )
        .route(
            "/api/v1/public/shares/:token/metadata/ocr",
            get(get_public_share_ocr_metadata),
        )
        .route(
            "/api/v1/public/shares/:token/ai/summary",
            get(get_public_share_ai_summary),
        )
        .route(
            "/api/v1/public/shares/:token/ai/transcript",
            get(get_public_share_ai_transcript),
        )
        .route(
            "/api/v1/public/shares/:token/archive/contents",
            get(get_public_share_archive_contents),
        )
        .route(
            "/api/v1/public/shares/:token/archive/extract",
            get(get_public_share_archive_extract),
        )
        .route(
            "/api/v1/public/shares/:token/sqlite/tables",
            get(get_public_share_sqlite_tables),
        )
        .route(
            "/api/v1/public/shares/:token/sqlite/tables/:table/content",
            get(get_public_share_sqlite_table_content),
        )
        .route(
            "/api/v1/public/shares/:token/rom/detect",
            get(detect_public_share_rom_type),
        )
        .route(
            "/api/v1/public/shares/:token/photos/assets",
            get(list_public_photo_assets).post(search_public_photo_assets),
        )
        // Same path shape as the owner's gallery so the one Photo Explorer
        // component posts to `${apiBase}/search` either way.
        .route(
            "/api/v1/public/shares/:token/photos/search",
            post(search_public_photo_assets),
        )
        .route(
            "/api/v1/public/shares/:token/photos/summary",
            get(get_public_photo_summary),
        )
        .route(
            "/api/v1/public/shares/:token/photos/cameras",
            get(list_public_photo_camera_options),
        )
        .route(
            "/api/v1/public/shares/:token/photos/places",
            get(list_public_photo_places),
        )
        .route(
            "/api/v1/public/shares/:token/photos/events",
            get(stream_public_photo_events),
        )
        .route(
            "/api/v1/public/shares/:token/photos/assets/:id",
            get(get_public_photo_asset),
        )
        .route(
            "/api/v1/public/shares/:token/photos/assets/by-file/:uuid",
            get(get_public_photo_asset_by_file_uuid),
        )
        .route(
            "/api/v1/public/shares/:token/photos/assets/:id/preview",
            get(preview_public_photo_asset),
        )
        .route(
            "/api/v1/public/shares/:token/photos/assets/:id/high-quality",
            get(high_quality_public_photo_asset),
        )
        .route(
            "/api/v1/public/shares/:token/photos/people",
            get(list_public_photo_people).post(create_public_photo_person),
        )
        .route(
            "/api/v1/public/shares/:token/photos/people/:id",
            axum::routing::patch(patch_public_photo_person),
        )
        .route(
            "/api/v1/public/shares/:token/photos/people/:id/merge",
            post(merge_public_photo_person),
        )
        .route(
            "/api/v1/public/shares/:token/photos/face-clusters",
            get(list_public_photo_face_clusters),
        )
        .route(
            "/api/v1/public/shares/:token/photos/face-clusters/:id/person",
            post(assign_public_photo_cluster_to_person),
        )
        .route(
            "/api/v1/public/shares/:token/photos/face-clusters/:id/faces",
            get(list_public_photo_cluster_faces),
        )
        .route(
            "/api/v1/public/shares/:token/photos/face-clusters/merge",
            post(merge_public_photo_face_clusters),
        )
        .route(
            "/api/v1/public/shares/:token/photos/face-clusters/split",
            post(split_public_photo_faces),
        )
        .route(
            "/api/v1/public/shares/:token/photos/faces/:id/move",
            post(move_public_photo_face),
        )
        .route(
            "/api/v1/public/shares/:token/photos/faces/:id/ignore",
            post(ignore_public_photo_face),
        )
        .route(
            "/api/v1/public/shares/:token/photos/faces/:id/not-a-face",
            post(mark_public_photo_not_a_face),
        )
        .route(
            "/api/v1/public/shares/:token/photos/faces/:id/confirm",
            post(confirm_public_photo_face),
        )
        .route(
            "/api/v1/public/shares/:token/photos/faces/:id/thumbnail",
            get(get_public_photo_face_thumbnail),
        )
        .route(
            "/api/v1/public/shares/:token/photos/similarity/groups",
            get(list_public_photo_similarity_groups),
        )
        .route(
            "/api/v1/public/shares/:token/photos/similarity/groups/:id",
            axum::routing::patch(patch_public_photo_similarity_group),
        )
        .route_layer(axum::middleware::from_fn(refuse_cross_site_share_change))
        // The heavy-read gate counts a visitor's slots against the share as
        // well as the address (SD-6).
        .route_layer(axum::middleware::from_fn(crate::common::heavy_read::share_requester_scope))
}

/// What a share with a password answers depends on the unlock cookie: the real
/// info or a redacted one, the body or a 401, a WOPI token or a 401 (SE-25).
/// The URL names no cookie, so a cache in front that keys on it could keep the
/// unlocked answer for a visitor who holds the link only. Every answer for such
/// a share says `private, no-store` and `Vary: Cookie`; one for a share
/// without a password keeps what the handler set, or the router's default
/// (SE-26). The share is found by the path as the handler decodes it, so a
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
        .and_then(|token| state.metadata.get_share(&token).ok().flatten())
        .is_some_and(|share| share.password_hash.is_some());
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
        return (StatusCode::FORBIDDEN, "Cross-origin request refused").into_response();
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

#[derive(Deserialize)]
pub struct PublicDownloadSelectionRequest {
    #[serde(default)]
    pub uuids: Vec<String>,
    #[serde(default)]
    pub paths: Vec<String>,
}

fn ensure_share_writable_dir(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
    uuid: Option<&String>,
    path: Option<&String>,
) -> Result<(Share, Arc<crate::common::inode::Inode>, ScopedShare), (StatusCode, String)> {
    let (share, root_inode) = load_public_share(state, token, Some(headers))?;
    if !share.allow_write {
        return Err((StatusCode::FORBIDDEN, "Share is read-only".to_string()));
    }
    if root_inode.kind != crate::common::inode::FileKind::Directory {
        return Err((
            StatusCode::BAD_REQUEST,
            "Writable shares require a directory".to_string(),
        ));
    }
    let (inode, scope) =
        share_scope::resolve_inode(state, headers, root_inode, share.created_by, uuid, path)?;
    if inode.kind != crate::common::inode::FileKind::Directory {
        return Err((
            StatusCode::BAD_REQUEST,
            "Target is not a directory".to_string(),
        ));
    }
    if !crate::api::util::check_writable(state, &inode, share.created_by) {
        return Err((StatusCode::FORBIDDEN, "Write access denied".to_string()));
    }
    Ok((share, inode, scope))
}

fn ensure_safe_child_name(name: &str) -> Result<(), (StatusCode, String)> {
    crate::common::names::validate_component_name(name).map_err(|e| (StatusCode::BAD_REQUEST, e))
}

pub async fn create_public_share_directory(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<PublicCreateDirectoryRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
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
        Err(e) => return Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
    }
    let response = crate::api::files::create_directory_as(
        &state,
        scope.owner_uid(),
        crate::api::files::CreateDirectoryRequest {
            parent_id: parent.id,
            name: payload.name,
            overwrite: payload.overwrite,
        },
        &crate::common::audit::Attribution::ShareVisitor { token: share.token.clone() },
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
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root_inode) = load_public_share(&state, &token, Some(&headers))?;
    if !share.allow_write {
        return Err((StatusCode::FORBIDDEN, "Share is read-only".to_string()));
    }
    // The name the walk went through is the one taken out, not the first name
    // the store keeps for the file (SE-2).
    let (entry, scope) = share_scope::resolve_named_entry(
        &state,
        &headers,
        root_inode,
        share.created_by,
        query.get("uuid"),
        query.get("path"),
    )?;
    if Some(entry.target.id) == share.inode_id || entry.parent.is_none() {
        return Err((
            StatusCode::BAD_REQUEST,
            "Cannot delete shared root".to_string(),
        ));
    }
    Ok(crate::api::files::delete_named_inode(
        &state,
        scope.owner_uid(),
        (*entry.target).clone(),
        &crate::common::audit::Attribution::ShareVisitor { token: share.token.clone() },
    )
    .await)
}

pub async fn rename_public_share_path(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<PublicRenameRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    ensure_safe_child_name(&payload.new_name)?;
    let (share, root_inode) = load_public_share(&state, &token, Some(&headers))?;
    if !share.allow_write {
        return Err((StatusCode::FORBIDDEN, "Share is read-only".to_string()));
    }
    let (entry, scope) = share_scope::resolve_named_entry(
        &state,
        &headers,
        root_inode,
        share.created_by,
        payload.uuid.as_ref(),
        payload.path.as_ref(),
    )?;
    if Some(entry.target.id) == share.inode_id || entry.parent.is_none() {
        return Err((
            StatusCode::BAD_REQUEST,
            "Cannot rename shared root".to_string(),
        ));
    }
    Ok(crate::api::files::rename_named_inode(
        &state,
        scope.owner_uid(),
        entry.target,
        payload.new_name,
        &crate::common::audit::Attribution::ShareVisitor { token: share.token.clone() },
    )
    .await)
}

/// A writable share that has taken all it may (SC-40): 507, the status for a
/// store that cannot take more.
fn share_upload_quota_spent() -> (StatusCode, String) {
    (
        StatusCode::INSUFFICIENT_STORAGE,
        "This share has taken all the uploads it allows".to_string(),
    )
}

pub async fn upload_public_share_file(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    mut multipart: Multipart,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    // The route takes no session and a body up to BODY_LIMIT_FILE, so the
    // share has to take uploads before any of the body is read: sharing on,
    // the share there, not expired, its password cookie, allow_write (SR-3).
    // The directory is resolved once `parent_uuid` / `path` have arrived.
    let share = load_public_share_record(&state, &token, Some(&headers))?;
    if !share.allow_write {
        return Err((StatusCode::FORBIDDEN, "Share is read-only".to_string()));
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
        // This one imports the file itself instead of delegating to an
        // internal handler, so it wants the owner's uid rather than headers —
        // but it still has to come from the scope check.
        let (_share, parent, scope) = ensure_share_writable_dir(
            &state,
            &token,
            &headers,
            target_uuid.as_ref(),
            target_path.as_ref(),
        )?;
        let owner = scope.owner_uid();

        let target =
            crate::api::upload::plan_upload_target(&state, &parent, &filename, overwrite, owner)
                .await?;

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
            Err(e) => return Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
        };
        let mut floor = crate::common::disk_floor::DiskFloor::enter(0)?;

        let upload_id = Uuid::new_v4().to_string();
        let temp_dir = crate::api::upload::upload_temp_dir(&upload_id);
        tokio::fs::create_dir_all(&temp_dir).await.map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to create upload temp dir: {}", e),
            )
        })?;
        let temp_file = temp_dir.join("payload");
        let mut out = tokio::fs::File::create(&temp_file).await.map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to create upload temp file: {}", e),
            )
        })?;

        let mut total_size: u64 = 0;
        let mut is_binary = false;
        let mut sampled = false;
        loop {
            match field.chunk().await {
                Ok(Some(chunk)) => {
                    if !sampled {
                        is_binary = !crate::common::util::is_text_content(&chunk);
                        sampled = true;
                    }
                    total_size += chunk.len() as u64;
                    match hold.grow_to(total_size) {
                        Ok(true) => {}
                        Ok(false) => {
                            crate::api::upload::cleanup_temp_dir(&temp_dir).await;
                            return Err(share_upload_quota_spent());
                        }
                        Err(e) => {
                            crate::api::upload::cleanup_temp_dir(&temp_dir).await;
                            return Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string()));
                        }
                    }
                    if let Err(error) = floor.wrote(chunk.len() as u64) {
                        crate::api::upload::cleanup_temp_dir(&temp_dir).await;
                        return Err(error);
                    }
                    if let Err(e) = tokio::io::AsyncWriteExt::write_all(&mut out, &chunk).await {
                        crate::api::upload::cleanup_temp_dir(&temp_dir).await;
                        return Err((
                            StatusCode::INTERNAL_SERVER_ERROR,
                            format!("Failed to write upload temp file: {}", e),
                        ));
                    }
                }
                Ok(None) => break,
                Err(e) => {
                    crate::api::upload::cleanup_temp_dir(&temp_dir).await;
                    return Err((
                        StatusCode::BAD_REQUEST,
                        format!("Failed to read upload field: {}", e),
                    ));
                }
            }
        }
        let _ = tokio::io::AsyncWriteExt::flush(&mut out).await;
        drop(out);
        drop(field);
        if let Err(error) = crate::api::upload::reject_trailing_control_field(&mut multipart).await {
            crate::api::upload::cleanup_temp_dir(&temp_dir).await;
            return Err(error);
        }
        // The body took as long as its sender liked: the share is asked again
        // (deleted, expired, its creator gone, its folder moved out of it,
        // the name now another folder), then the folder is read and the share
        // creator's Write on it asked again before anything is put in
        // (SD-10, SE-35).
        match ensure_share_writable_dir(
            &state,
            &token,
            &headers,
            target_uuid.as_ref(),
            target_path.as_ref(),
        ) {
            Ok((_, again, _)) if again.id == parent.id => {}
            Ok(_) => {
                crate::api::upload::cleanup_temp_dir(&temp_dir).await;
                return Err((
                    StatusCode::CONFLICT,
                    "The target folder changed during the upload".to_string(),
                ));
            }
            Err(error) => {
                crate::api::upload::cleanup_temp_dir(&temp_dir).await;
                return Err(error);
            }
        }
        let parent = match crate::api::upload::load_writable_parent(&state, parent.id, owner) {
            Ok(parent) => Arc::new(parent),
            Err(error) => {
                crate::api::upload::cleanup_temp_dir(&temp_dir).await;
                return Err(error);
            }
        };
        // The part of the last block the body did not fill goes back.
        if let Err(e) = hold.settle(total_size) {
            crate::api::upload::cleanup_temp_dir(&temp_dir).await;
            return Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string()));
        }

        let user_default_gid = crate::api::upload::resolve_user_default_gid(owner);
        let acl = crate::api::upload::inherited_acl(&parent);
        let (owner_uid, owner_gid) =
            crate::api::upload::resolve_owner(&parent, owner, user_default_gid);
        let rich_metadata =
            crate::common::metadata_extractor::extract_inode_rich_metadata_metered(&temp_file, &filename).await;
        // Written by a visitor without an account: no reference in it is
        // resolved for anyone (files.rs `get_file_relative_content`, SR-12).
        let stored = crate::api::upload::store_upload(
            &state,
            &target,
            &parent,
            &filename,
            &temp_file,
            owner,
            crate::api::upload::NewFile { owner_uid, owner_gid, acl },
            rich_metadata,
            crate::api::util::NOBODY_UID,
        )
        .await;
        crate::api::upload::cleanup_temp_dir(&temp_dir).await;
        // Not in: the reservation is dropped with the error, and gives the
        // share back what it held.
        let stored = stored?;
        hold.keep();
        crate::api::upload::finalize_uploaded_file(
            &state,
            owner,
            owner_gid,
            &stored,
            parent.id,
            &filename,
            "Upload (Share)",
            format!("writable share {token}, size={total_size} bytes"),
            is_binary,
        )
        .await;

        let status = if stored.replaced { StatusCode::OK } else { StatusCode::CREATED };
        return Ok((status, Json((*stored.inode).clone())).into_response());
    }

    Err((StatusCode::BAD_REQUEST, "No file field found".to_string()))
}

#[derive(Serialize)]
pub struct PublicPhotoAssetResponse {
    #[serde(flatten)]
    pub asset: PhotoAsset,
    pub thumbnail_url: String,
    pub content_url: String,
    pub preview_url: String,
    pub high_quality_url: Option<String>,
    pub share_path: String,
    /// As in the owner's search: the moment of a video its picture matched.
    /// The share's search computed it and dropped it here, so the gallery
    /// showed no time badge and played from the start (PA-256).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub match_frame_ms: Option<i64>,
}

#[derive(Serialize)]
pub struct PublicPhotoAssetListResponse {
    pub assets: Vec<PublicPhotoAssetResponse>,
}

#[derive(Serialize)]
pub struct PublicPhotoAssetDetailResponse {
    pub asset: PublicPhotoAssetResponse,
    pub faces: Vec<crate::stores::photo_store::PhotoAssetFace>,
}

#[derive(Serialize)]
pub struct PublicPhotoSearchResponse {
    pub assets: Vec<PublicPhotoAssetResponse>,
    pub resolved_people: Vec<PhotoPerson>,
    pub cluster_keys: Vec<String>,
    /// Paging, so a shared gallery stops guessing end-of-list from a short
    /// page the way it had to when this route returned neither.
    pub next_offset: i64,
    pub has_more: bool,
}

#[derive(Serialize)]
pub struct PublicPhotoClusterFaceResponse {
    pub face: crate::stores::photo_store::PhotoAssetFace,
    pub asset: PublicPhotoAssetResponse,
}

#[derive(Serialize)]
pub struct PublicPhotoClusterFacesResponse {
    pub faces: Vec<PublicPhotoClusterFaceResponse>,
}

#[derive(Serialize)]
pub struct PublicPhotoSimilarityItemResponse {
    pub asset: PublicPhotoAssetResponse,
    pub score: Option<f64>,
    pub rank: Option<i64>,
}

#[derive(Serialize)]
pub struct PublicPhotoSimilarityGroupResponse {
    pub id: i64,
    pub group_key: String,
    pub reason: String,
    pub time_window_seconds: Option<i64>,
    pub representative_asset_id: Option<i64>,
    pub score: Option<f64>,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub items: Vec<PublicPhotoSimilarityItemResponse>,
}

fn ensure_photo_feature_enabled(state: &ApiState) -> Result<(), (StatusCode, String)> {
    let enabled = state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.photo_explorer_enabled)
        .unwrap_or(true);
    if enabled {
        Ok(())
    } else {
        Err((
            StatusCode::NOT_FOUND,
            "Photo Explorer is disabled".to_string(),
        ))
    }
}

// Scope resolution shared by photo-mode endpoints and per-asset detail endpoints.
// Accepts any share kind: album shares scope to album assets, directory shares to
// the subtree, and single-file shares to the file itself (its full path).
fn ensure_photo_share_asset_context(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
) -> Result<(Share, SharePhotoScope), (StatusCode, String)> {
    ensure_photo_feature_enabled(state)?;
    let share = load_public_share_record(state, token, Some(headers))?;
    if let Some(album_id) = share.photo_album_id {
        state
            .photo_store
            .get_album(album_id, share.created_by)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .ok_or((StatusCode::NOT_FOUND, "Photo album not found".to_string()))?;
        let asset_ids = state
            .photo_store
            .list_album_asset_ids(album_id, share.created_by)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .into_iter()
            .collect::<HashSet<_>>();
        let owner_uid = share.created_by;
        return Ok((
            share,
            SharePhotoScope::Album {
                album_id,
                owner_uid,
                asset_ids: Arc::new(asset_ids),
            },
        ));
    }

    let (_, root_inode) = load_public_share(state, token, Some(headers))?;
    let root = share_photo_scope_for_inode(state, &root_inode)?;
    Ok((share, root))
}

fn ensure_photo_share_context(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
) -> Result<(Share, SharePhotoScope), (StatusCode, String)> {
    let (share, root) = ensure_photo_share_asset_context(state, token, headers)?;
    if !share.allow_photo_mode {
        return Err((
            StatusCode::FORBIDDEN,
            "Photo mode is not allowed".to_string(),
        ));
    }
    Ok((share, root))
}

fn share_relative_photo_path(root: &SharePhotoScope, asset: &PhotoAsset) -> String {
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
    asset_path
        .strip_prefix(&format!("{root_path}/"))
        .unwrap_or(asset_path)
        .trim_start_matches('/')
        .to_string()
}

fn public_share_uuid_url(token: &str, endpoint: &str, file_uuid: &str) -> String {
    format!(
        "/api/v1/public/shares/{}/{}?uuid={}",
        token,
        endpoint,
        crate::api::util::percent_encode_component(file_uuid)
    )
}

fn public_share_preview_url(token: &str, file_uuid: &str) -> String {
    public_share_uuid_url(token, "preview", file_uuid)
}

fn public_photo_asset_response(
    token: &str,
    root: &SharePhotoScope,
    mut asset: PhotoAsset,
) -> PublicPhotoAssetResponse {
    let share_path = share_relative_photo_path(root, &asset);
    // The stored path starts at the VFS root, i.e. it names the creator's
    // folders above the shared one. Anonymous viewers get the path inside
    // the share instead (the gallery filters on it, so keep the field).
    asset.virtual_path = format!("/{}", share_path.trim_start_matches('/'));
    let content_url = public_share_uuid_url(token, "content", &asset.file_uuid);
    let high_quality_url = crate::api::photos::is_heic_asset(&asset).then(|| {
        format!(
            "/api/v1/public/shares/{}/photos/assets/{}/high-quality",
            token, asset.id
        )
    });
    PublicPhotoAssetResponse {
        thumbnail_url: public_share_uuid_url(token, "thumbnail", &asset.file_uuid),
        preview_url: public_share_preview_url(token, &asset.file_uuid),
        content_url,
        high_quality_url,
        share_path,
        asset,
        match_frame_ms: None,
    }
}

/// One row of a shared gallery's search: the asset as the share shows it,
/// and the moment of a video the search matched (PA-256).
fn public_search_hit(
    token: &str,
    root: &SharePhotoScope,
    row: crate::api::photos::search_unified::RankedAsset,
) -> PublicPhotoAssetResponse {
    PublicPhotoAssetResponse {
        match_frame_ms: row.match_frame_ms,
        ..public_photo_asset_response(token, root, row.asset)
    }
}

fn list_share_photo_assets(
    state: &ApiState,
    root: &SharePhotoScope,
    uid: u32,
    query: PhotoAssetQuery,
) -> Result<Vec<PhotoAsset>, (StatusCode, String)> {
    let mut query = query;
    // Scope and visibility in SQL (SR-21): a page cut before them came back
    // short, with rows of the creator's whole library behind its offset.
    let gate = crate::api::photos::asset_gate(state, uid, root.as_catalog_scope(), |asset| {
        photo_asset_visible_for_share(state, root, asset, uid)
    });
    query.index_uid = Some(uid);
    query.scope = gate.scope;
    query.visibility = Some(gate.visibility);
    query.visible_foreign = gate.visible_foreign;
    state
        .photo_store
        .list_assets(query)
        .map(|assets| {
            assets
                .into_iter()
                .filter(|asset| photo_asset_visible_for_share(state, root, asset, uid))
                .collect::<Vec<_>>()
        })
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

/// What a share's photo listing may show, as SQL: the creator's index rules
/// and visibility, the share's scope, and the photos on another backend the
/// share admits (judged one by one, here, once).
fn share_asset_gate(
    state: &ApiState,
    root: &SharePhotoScope,
    uid: u32,
) -> crate::stores::photo_store::AssetGate {
    crate::api::photos::asset_gate(state, uid, root.as_catalog_scope(), |asset| {
        photo_asset_visible_for_share(state, root, asset, uid)
    })
}

/// Run `work` on a worker thread inside the heavy-read gate, for a photo
/// listing of a share that scans the share's photos. A share link reaches it
/// without an account; run on an async worker, a few requests at once held
/// them all (SD-29, as SC-10 for the people).
async fn share_heavy_read<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, (StatusCode, String)> + Send + 'static,
) -> Result<T, (StatusCode, String)> {
    let Some(slot) = crate::common::heavy_read::enter().await else {
        return Err((StatusCode::SERVICE_UNAVAILABLE, "Too many large reads at once; try again shortly".to_string()));
    };
    tokio::task::spawn_blocking(move || {
        let _slot = slot;
        work()
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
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

fn resolve_public_photo_face_thumbnail_id(
    state: &ApiState,
    root: &SharePhotoScope,
    face_ref_id: i64,
    uid: u32,
) -> Result<Option<i64>, (StatusCode, String)> {
    if face_visible_for_share(state, root, face_ref_id, uid) {
        return Ok(Some(face_ref_id));
    }

    if let Ok(Some(asset)) = state.photo_store.get_asset(face_ref_id) {
        if photo_asset_visible_for_share(state, root, &asset, uid) {
            let faces = state
                .photo_store
                .list_asset_faces(asset.id)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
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
    // request (security-review-2026-10-06.md SR-58).
    let found = state
        .photo_store
        .representative_face_in_scope(
            face_ref_id,
            Some(uid),
            crate::api::photos::asset_visibility_filter(state, uid),
            &root.as_catalog_scope(),
        )
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    if let Some(face_id) = found.face_id {
        return Ok(Some(face_id));
    }
    // Photos on another backend, which SQL cannot judge; normally none.
    Ok(found
        .foreign
        .into_iter()
        .find(|face_id| face_visible_for_share(state, root, *face_id, uid)))
}

fn build_share_person_summaries(
    state: &ApiState,
    root: &SharePhotoScope,
    uid: u32,
) -> Result<HashMap<i64, SharePersonSummary>, (StatusCode, String)> {
    // 共有スコープと可視性は SQL 述語で落とす。顔は残った
    // 写真の分を 1 本の SQL でまとめて引く (SC-10)。
    let catalog = state
        .photo_store
        .list_assets_for_index_catalog_visible(
            Some(uid),
            crate::api::photos::asset_visibility_filter(state, uid),
            &root.as_catalog_scope(),
        )
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let assets = catalog.rows.into_iter().chain(
        catalog
            .foreign
            .into_iter()
            .filter(|asset| photo_asset_visible_for_share(state, root, asset, uid)),
    );

    let asset_ids: Vec<i64> = assets.map(|asset| asset.id).collect();
    let mut faces_by_asset = state
        .photo_store
        .list_faces_for_assets(&asset_ids)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut summaries: HashMap<i64, SharePersonSummary> = HashMap::new();
    let mut seen_asset_ids: HashMap<i64, HashSet<i64>> = HashMap::new();

    for asset_id in asset_ids {
        let faces = faces_by_asset.remove(&asset_id).unwrap_or_default();
        for face in faces {
            if matches!(face.manual_status.as_str(), "not_a_face" | "ignored") {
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

            if let Some(cluster_id) = face.effective_cluster_id.or(face.cluster_id) {
                if !summary.cluster_ids.contains(&cluster_id) {
                    summary.cluster_ids.push(cluster_id);
                }
                if summary.primary_cluster_id.is_none() {
                    summary.primary_cluster_id = Some(cluster_id);
                }
            }

            if let Some(cluster_key) = face
                .effective_cluster_key
                .as_deref()
                .or(face.cluster_key.as_deref())
            {
                if !summary
                    .cluster_keys
                    .iter()
                    .any(|existing| existing == cluster_key)
                {
                    summary.cluster_keys.push(cluster_key.to_string());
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
async fn share_person_summaries(
    state: &Arc<ApiState>,
    root: &SharePhotoScope,
    uid: u32,
) -> Result<HashMap<i64, SharePersonSummary>, (StatusCode, String)> {
    let (state, root) = (state.clone(), root.clone());
    share_heavy_read(move || build_share_person_summaries(&state, &root, uid)).await
}

fn person_for_share_response(mut person: PhotoPerson, summary: &SharePersonSummary) -> PhotoPerson {
    person.representative_face_id = summary.representative_face_id;
    person.primary_cluster_id = summary.primary_cluster_id;
    person.cluster_ids = summary.cluster_ids.clone();
    person.cluster_keys = summary.cluster_keys.clone();
    person.asset_count = summary.asset_count;
    person.face_count = summary.face_count;
    person
}

fn public_similarity_group_response(
    token: &str,
    root: &SharePhotoScope,
    group: PhotoSimilarityGroup,
    state: &ApiState,
    uid: u32,
) -> Option<PublicPhotoSimilarityGroupResponse> {
    let items = group
        .items
        .into_iter()
        .filter(|item| photo_asset_visible_for_share(state, root, &item.asset, uid))
        .map(|item| PublicPhotoSimilarityItemResponse {
            asset: public_photo_asset_response(token, root, item.asset),
            score: item.score,
            rank: item.rank,
        })
        .collect::<Vec<_>>();
    if items.len() < 2 {
        return None;
    }
    let (group_key, score) = crate::api::photos::similarity_key_and_score_as_seen(
        group.id,
        &group.group_key,
        group.representative_asset_id,
        items.iter().map(|item| (item.asset.asset.id, item.score)),
    );
    let representative_asset_id = group
        .representative_asset_id
        .filter(|id| items.iter().any(|item| item.asset.asset.id == *id))
        .or_else(|| items.first().map(|item| item.asset.asset.id));
    Some(PublicPhotoSimilarityGroupResponse {
        id: group.id,
        group_key,
        reason: group.reason,
        time_window_seconds: group.time_window_seconds,
        representative_asset_id,
        score,
        status: group.status,
        created_at: group.created_at,
        updated_at: group.updated_at,
        items,
    })
}

pub async fn list_public_photo_assets(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Query(query): Query<crate::api::photos::ListAssetsQuery>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_context(&state, &token, &headers)?;
    let assets = list_share_photo_assets(
        &state,
        &root,
        share.created_by,
        PhotoAssetQuery {
            media_type: query.media_type,
            q: query.q,
            file_uuids: Vec::new(),
            inos: Vec::new(),
                camera: query.camera,
            cameras: Vec::new(),
            camera_match_all: false,
            place: query.place,
            places: Vec::new(),
            place_match_all: false,
            gps_bounds: None,
            date_from: query.date_from,
            date_to: query.date_to,
            dir_prefixes: root.dir_prefixes_for_visitor(
                query.dir_prefix.map(|value| vec![value]).unwrap_or_default(),
            ),
            person_ids: query
                .person_id
                .unwrap_or_default()
                .split(',')
                .filter_map(|part| part.trim().parse::<i64>().ok())
                .collect(),
            person_match_all: crate::api::photos::is_match_all(query.person_match.as_deref()),
            person_id_groups: Vec::new(),
            cluster_ids: query
                .cluster_id
                .unwrap_or_default()
                .split(',')
                .filter_map(|part| part.trim().parse::<i64>().ok())
                .collect(),
            cluster_keys: query
                .cluster_key
                .unwrap_or_default()
                .split(',')
                .map(|part| part.trim().to_string())
                .filter(|part| !part.is_empty())
                .collect(),
            scope: CatalogScope::Everything,
            path_match: root.path_match(),
            index_uid: Some(share.created_by),
            visibility: None,
            visible_foreign: Vec::new(),
            limit: query.limit.unwrap_or(120),
            offset: query.offset.unwrap_or(0),
        },
    )?;
    Ok(Json(PublicPhotoAssetListResponse {
        assets: assets
            .into_iter()
            .map(|asset| public_photo_asset_response(&token, &root, asset))
            .collect(),
    }))
}

pub async fn get_public_photo_summary(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_context(&state, &token, &headers)?;
    // 整数 1 個なので SQL で数える。
    let counted = state
        .photo_store
        .count_assets_for_index_catalog(
            Some(share.created_by),
            crate::api::photos::asset_visibility_filter(&state, share.created_by),
            &root.as_catalog_scope(),
        )
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let asset_count = counted.visible.max(0) as usize
        + counted
            .foreign
            .iter()
            .filter(|asset| photo_asset_visible_for_share(&state, &root, asset, share.created_by))
            .count();
    Ok(Json(crate::api::photos::PhotoSummaryResponse {
        asset_count,
        similarity_enabled: crate::workers::photo_similarity_worker::similarity_enabled(
            &state.config_store,
        ),
        clip_pending: None,
    }))
}

/// The shared gallery's places and map points: what its map area picker
/// reads. The owner's `/photos/places` from the same code, over the photos
/// the share shows, addressed through the share; the picker used to ask for
/// a route the share did not have and got a 404 (AR-24). It reads every
/// photo of the share, so it runs in the heavy-read gate (SD-29).
pub async fn list_public_photo_places(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_context(&state, &token, &headers)?;
    let creator = share.created_by;
    let response = share_heavy_read(move || {
        let catalog = state
            .photo_store
            .list_assets_for_index_catalog_visible(
                Some(creator),
                crate::api::photos::asset_visibility_filter(&state, creator),
                &root.as_catalog_scope(),
            )
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let assets = catalog.rows.into_iter().chain(
            catalog
                .foreign
                .into_iter()
                .filter(|asset| photo_asset_visible_for_share(&state, &root, asset, creator)),
        );
        Ok(crate::api::photos::place_options(
            &state,
            assets,
            |asset| public_share_uuid_url(&token, "thumbnail", &asset.file_uuid),
            |asset| public_photo_asset_response(&token, &root, asset),
        ))
    })
    .await?;
    Ok(Json(response))
}

pub async fn list_public_photo_camera_options(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Query(query): Query<crate::api::photos::ListCameraOptionsQuery>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_context(&state, &token, &headers)?;
    let needle = query
        .q
        .as_deref()
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| !value.is_empty());

    // SQL が生の (make, model) で束ね、このループは正規化後のマージだけをする
    // — 本体側の /photos/cameras と同じ形。
    let grouped = state
        .photo_store
        .group_catalog_cameras(
            Some(share.created_by),
            crate::api::photos::asset_visibility_filter(&state, share.created_by),
            &root.as_catalog_scope(),
        )
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let mut camera_counts = grouped.rows;
    for asset in &grouped.foreign {
        if photo_asset_visible_for_share(&state, &root, asset, share.created_by) {
            camera_counts.push((asset.camera_make.clone(), asset.camera_model.clone(), 1));
        }
    }

    #[derive(Debug)]
    struct CameraOptionAccumulator {
        key: String,
        label: String,
        search_text: String,
        asset_count: i64,
    }

    let mut options: BTreeMap<String, CameraOptionAccumulator> = BTreeMap::new();
    for (raw_make, raw_model, count) in camera_counts {
        let make = crate::api::photos::normalize_camera_text(raw_make.as_deref());
        let model = crate::api::photos::normalize_camera_text(raw_model.as_deref());
        if make.is_none() && model.is_none() {
            continue;
        }

        let label = model.clone().or_else(|| make.clone()).unwrap_or_default();
        let search_text = crate::api::photos::camera_option_search_text(
            &label,
            make.as_deref(),
            model.as_deref(),
        );
        if let Some(needle) = &needle {
            if !search_text.to_ascii_lowercase().contains(needle) {
                continue;
            }
        }

        let key = format!(
            "{}|{}",
            make.as_deref().unwrap_or("").to_ascii_lowercase(),
            model.as_deref().unwrap_or("").to_ascii_lowercase(),
        );
        let entry = options
            .entry(key.clone())
            .or_insert_with(|| CameraOptionAccumulator {
                key,
                label: label.clone(),
                search_text: search_text.clone(),
                asset_count: 0,
            });
        entry.asset_count += count;
    }

    let mut responses = options
        .into_values()
        .map(|entry| crate::api::photos::PhotoCameraOptionResponse {
            key: entry.key,
            label: entry.label,
            search_text: entry.search_text,
            asset_count: entry.asset_count,
        })
        .collect::<Vec<_>>();
    responses.sort_by(|left, right| {
        left.label
            .to_ascii_lowercase()
            .cmp(&right.label.to_ascii_lowercase())
    });

    Ok(Json(responses))
}

fn resolve_people_for_share_query(
    state: &ApiState,
    summaries: &HashMap<i64, SharePersonSummary>,
    query: &str,
) -> Vec<PhotoPerson> {
    let query = query.trim();
    if query.is_empty() {
        return Vec::new();
    }
    let normalized_query = query.to_lowercase();
    let mut people = state
        .photo_store
        .list_people()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|person| {
            let name = person.display_name.to_lowercase();
            let alias_hit = person.aliases.iter().any(|alias| {
                !alias.trim().is_empty() && normalized_query.contains(&alias.to_lowercase())
            });
            if (!name.is_empty() && normalized_query.contains(&name)) || alias_hit {
                summaries
                    .get(&person.id)
                    .map(|summary| person_for_share_response(person, summary))
            } else {
                None
            }
        })
        .collect::<Vec<_>>();
    if people.is_empty() {
        // Cut in SQL from the share's people (SD-78).
        let shown = summaries.keys().copied().collect::<HashSet<_>>();
        people = state
            .photo_store
            .resolve_people(query, &shown)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|person| {
                summaries
                    .get(&person.id)
                    .map(|summary| person_for_share_response(person, summary))
            })
            .collect();
    }
    people
}

pub async fn search_public_photo_assets(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<crate::api::photos::SearchPhotosRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_context(&state, &token, &headers)?;
    // Before the person summaries and the heavy-read gate: a query too long
    // to search is not worth a slot (SE-55).
    crate::api::photos::search_unified::check_query(payload.query.as_deref())?;
    let summaries = share_person_summaries(&state, &root, share.created_by).await?;
    let query_text = payload.query.clone().unwrap_or_default();
    let resolved_people = resolve_people_for_share_query(&state, &summaries, &query_text);

    let mut payload = payload;
    payload.dir_prefixes = root.dir_prefixes_for_visitor(std::mem::take(&mut payload.dir_prefixes));
    // Names typed into the box are offered as chips, as in the owner's
    // search; they are not ANDed onto the query. The share used to push them
    // into the filter, so the same words found different photos in a shared
    // gallery than in the owner's (AR-67). The people are the share's own
    // (`share_person_summaries`), not every person of the creator's library.
    let cluster_keys = {
        let mut keys: Vec<String> = payload
            .cluster_keys
            .iter()
            .cloned()
            .chain(resolved_people.iter().flat_map(|person| person.cluster_keys.clone()))
            .collect();
        keys.sort();
        keys.dedup();
        keys
    };

    // A shared gallery searches the same three ways the owner's does. It used
    // to be the SQL `LIKE` only, which is why the AI toggle was hidden on a
    // share: there was nothing behind it. The share's own visibility rule
    // replaces the owner's, and the pre-filter speaks for the share creator
    // because the points carry their ACL.
    let share_state = state.clone();
    let share_root = root.clone();
    let creator = share.created_by;
    let visible = move |asset: &crate::stores::photo_store::PhotoAsset| {
        photo_asset_visible_for_share(&share_state, &share_root, asset, creator)
    };
    // The share's root and its creator's visibility in SQL as well: the
    // payload's prefixes, places and people searched the creator's whole
    // library, and the offsets counted it (security-review-2026-10-06.md
    // SR-21). With words, the photos it shows are also named to the vector
    // indexes, so their best 300 and the cut taken from them are the share's
    // own (SD-76). Built on a worker thread inside the gate: it judges the
    // photos of another backend one by one.
    let has_words = payload.query.as_deref().is_some_and(|query| !query.trim().is_empty());
    let (work_state, work_root) = (state.clone(), root.clone());
    let (gate, within) = share_heavy_read(move || {
        let gate = share_asset_gate(&work_state, &work_root, creator);
        let within = if has_words {
            work_state
                .photo_store
                .gated_asset_refs(&gate, crate::api::photos::search_unified::SCOPE_REFS_MAX)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
                .map(crate::api::photos::search_unified::ScopeRefs::from_pairs)
        } else {
            None
        };
        Ok((gate, within))
    })
    .await?;
    let scope = crate::api::photos::search_unified::SearchScope {
        index_uid: share.created_by,
        prefilter_uid: Some(share.created_by),
        gate: Some(gate),
        within,
        visible: crate::api::photos::search_unified::Visibility::Custom(&visible),
        path_match: root.path_match(),
    };
    let page = crate::api::photos::search_unified::run_page(&state, &scope, payload).await?;
    Ok(Json(PublicPhotoSearchResponse {
        assets: page
            .assets
            .into_iter()
            .map(|row| public_search_hit(&token, &root, row))
            .collect(),
        resolved_people,
        cluster_keys,
        next_offset: page.next_offset,
        has_more: page.has_more,
    }))
}

pub async fn get_public_photo_asset(
    State(state): State<Arc<ApiState>>,
    Path((token, asset_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_asset_context(&state, &token, &headers)?;
    let asset = state
        .photo_store
        .get_asset(asset_id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "Photo asset not found".to_string()))?;
    if !photo_asset_visible_for_share(&state, &root, &asset, share.created_by) {
        return Err((StatusCode::NOT_FOUND, "Photo asset not found".to_string()));
    }
    let faces = state
        .photo_store
        .list_asset_faces(asset.id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(PublicPhotoAssetDetailResponse {
        asset: public_photo_asset_response(&token, &root, asset),
        faces,
    }))
}

pub async fn get_public_photo_asset_by_file_uuid(
    State(state): State<Arc<ApiState>>,
    Path((token, file_uuid)): Path<(String, String)>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_asset_context(&state, &token, &headers)?;
    let asset = state
        .photo_store
        .list_assets_by_file_uuid(&file_uuid)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .into_iter()
        .find(|asset| photo_asset_visible_for_share(&state, &root, asset, share.created_by))
        .ok_or((StatusCode::NOT_FOUND, "Photo asset not found".to_string()))?;
    let faces = state
        .photo_store
        .list_asset_faces(asset.id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(PublicPhotoAssetDetailResponse {
        asset: public_photo_asset_response(&token, &root, asset),
        faces,
    }))
}

pub async fn preview_public_photo_asset(
    State(state): State<Arc<ApiState>>,
    Path((token, asset_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_asset_context(&state, &token, &headers)?;
    let asset = state
        .photo_store
        .get_asset(asset_id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "Photo asset not found".to_string()))?;
    let Some(scope) =
        share_scope::scope_photo_asset(&state, &headers, &root, &asset, share.created_by)
    else {
        return Err((StatusCode::NOT_FOUND, "Photo asset not found".to_string()));
    };
    Ok(
        crate::api::photos::preview_asset(scope.owner_headers(), Path(asset_id), State(state))
            .await
            .into_response(),
    )
}

pub async fn high_quality_public_photo_asset(
    State(state): State<Arc<ApiState>>,
    Path((token, asset_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_asset_context(&state, &token, &headers)?;
    let asset = state
        .photo_store
        .get_asset(asset_id)
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "Photo asset not found".to_string()))?;
    let Some(scope) =
        share_scope::scope_photo_asset(&state, &headers, &root, &asset, share.created_by)
    else {
        return Err((StatusCode::NOT_FOUND, "Photo asset not found".to_string()));
    };
    Ok(
        crate::api::photos::high_quality_asset(scope.owner_headers(), Path(asset_id), State(state))
            .await
            .into_response(),
    )
}

pub async fn get_public_photo_face_thumbnail(
    State(state): State<Arc<ApiState>>,
    Path((token, face_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_asset_context(&state, &token, &headers)?;
    let Some((resolved_face_id, scope)) =
        share_scope::scope_photo_face(&state, &headers, &root, face_id, share.created_by)?
    else {
        return Err((StatusCode::NOT_FOUND, "Face not found".to_string()));
    };
    Ok(crate::api::photos::get_face_thumbnail(
        scope.owner_headers(),
        Path(resolved_face_id),
        State(state),
    )
    .await
    .into_response())
}

pub async fn list_public_photo_people(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_context(&state, &token, &headers)?;
    let summaries = share_person_summaries(&state, &root, share.created_by).await?;
    let people = state
        .photo_store
        .list_people()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .into_iter()
        .filter_map(|person| {
            summaries
                .get(&person.id)
                .map(|summary| person_for_share_response(person, summary))
        })
        .collect::<Vec<_>>();
    Ok(Json(people))
}

pub async fn list_public_photo_face_clusters(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Query(query): Query<crate::api::photos::ListAssetsQuery>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_context(&state, &token, &headers)?;
    // Paged like the owner's list (PA-59): filtering a SQL page made short
    // pages and gave no way on.
    let page_size = query
        .limit
        .unwrap_or(200)
        .clamp(1, crate::stores::photo_store::FACE_CLUSTERS_PAGE_MAX);
    let offset = query.offset.unwrap_or(0);
    let creator = share.created_by;
    let page = share_heavy_read(move || {
        let (state, root) = (state, root);
        // Cut in SQL from the clusters the share shows (SR-21). The gate is
        // the share's whole rule, so a cluster it returns has a photo the
        // share shows: asking again per cluster built the gate (and judged
        // every photo of another backend) once for each of up to 500
        // clusters (SD-29).
        let gate = share_asset_gate(&state, &root, creator);
        crate::api::photos::fill_page(
            offset,
            page_size,
            |offset, limit| state.photo_store.list_visible_face_clusters(limit, offset, &gate),
            |clusters: Vec<PhotoFaceCluster>| {
                // Counted over the share, not the creator's whole library and
                // everyone else's (security-review-2026-10-06.md SR-63).
                crate::api::photos::clusters_as_seen_by(
                    &state,
                    clusters,
                    creator,
                    &root.as_catalog_scope(),
                    |asset| photo_asset_visible_for_share(&state, &root, asset, creator),
                )
                .into_iter()
                .map(Some)
                .collect()
            },
        )
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
    })
    .await?;
    let (clusters, next_offset, has_more) = page;
    Ok(Json(crate::api::photos::FaceClusterPage {
        clusters,
        next_offset,
        has_more,
    }))
}

pub async fn list_public_photo_cluster_faces(
    State(state): State<Arc<ApiState>>,
    Path((token, cluster_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
    Query(query): Query<crate::api::photos::ListAssetsQuery>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_context(&state, &token, &headers)?;
    let creator = share.created_by;
    let (limit, offset) = (query.limit.unwrap_or(300), query.offset.unwrap_or(0));
    let (work_state, work_root) = (state.clone(), root.clone());
    let shown = share_heavy_read(move || {
        let (state, root) = (work_state, work_root);
        // The page is cut in SQL from the faces the share shows (SD-24).
        let gate = share_asset_gate(&state, &root, creator);
        let store_error = |e: Box<dyn std::error::Error + Send + Sync>| {
            (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
        };
        let mut faces = state
            .photo_store
            .list_faces_for_cluster(cluster_id, &gate, limit, offset)
            .map_err(store_error)?;
        if faces.is_empty() {
            // Past the last page, or a cluster the share shows no face of.
            let first = state
                .photo_store
                .list_faces_for_cluster(cluster_id, &gate, 1, 0)
                .map_err(store_error)?;
            if first.is_empty() {
                return Err((StatusCode::NOT_FOUND, "Face cluster not found".to_string()));
            }
            faces = Vec::new();
        }
        let mut shown = Vec::new();
        for face in faces {
            let asset = match state.photo_store.get_asset(face.asset_id) {
                Ok(Some(asset)) => asset,
                Ok(None) => continue,
                Err(e) => return Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
            };
            shown.push((face, asset));
        }
        Ok(shown)
    })
    .await?;
    Ok(Json(PublicPhotoClusterFacesResponse {
        faces: shown
            .into_iter()
            .map(|(face, asset)| PublicPhotoClusterFaceResponse {
                face,
                asset: public_photo_asset_response(&token, &root, asset),
            })
            .collect(),
    }))
}

pub async fn list_public_photo_similarity_groups(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Query(query): Query<crate::api::photos::SimilarityQuery>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_context(&state, &token, &headers)?;
    if !crate::workers::photo_similarity_worker::similarity_enabled(&state.config_store) {
        return Ok(Json(crate::api::photos::SimilarityGroupPage::disabled()));
    }
    let page_size = query
        .limit
        .unwrap_or(50)
        .clamp(1, crate::stores::photo_store::SIMILARITY_GROUPS_PAGE_MAX);
    let creator = share.created_by;
    let offset = query.offset.unwrap_or(0);
    let status = query.status;
    // Scans the share's photos like the face-cluster list, so it runs on a
    // worker thread inside the heavy-read gate (SE-69, as SD-29).
    let (groups, next_offset, has_more) = share_heavy_read(move || {
        // Cut in SQL from the groups the share shows two photos of (SR-21).
        let gate = share_asset_gate(&state, &root, creator);
        crate::api::photos::fill_page(
            offset,
            page_size,
            |offset, limit| {
                state
                    .photo_store
                    .list_visible_similarity_groups(status.clone(), limit, offset, &gate)
            },
            |groups| {
                groups
                    .into_iter()
                    .map(|group| public_similarity_group_response(&token, &root, group, &state, creator))
                    .collect()
            },
        )
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
    })
    .await?;
    Ok(Json(crate::api::photos::SimilarityGroupPage {
        groups,
        next_offset,
        has_more,
        enabled: true,
    }))
}

pub async fn create_public_photo_person(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<crate::api::photos::CreatePersonRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let _ = payload;
    ensure_photo_share_context(&state, &token, &headers)?;
    Ok(public_photo_mutation_denied())
}

pub async fn patch_public_photo_person(
    State(state): State<Arc<ApiState>>,
    Path((token, person_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<crate::api::photos::PatchPersonRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let _ = (person_id, payload);
    ensure_photo_share_context(&state, &token, &headers)?;
    Ok(public_photo_mutation_denied())
}

pub async fn merge_public_photo_person(
    State(state): State<Arc<ApiState>>,
    Path((token, person_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<crate::api::photos::MergePersonRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let _ = (person_id, payload);
    ensure_photo_share_context(&state, &token, &headers)?;
    Ok(public_photo_mutation_denied())
}

pub async fn assign_public_photo_cluster_to_person(
    State(state): State<Arc<ApiState>>,
    Path((token, cluster_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<crate::api::photos::AssignClusterRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let _ = (cluster_id, payload);
    ensure_photo_share_context(&state, &token, &headers)?;
    Ok(public_photo_mutation_denied())
}

pub async fn move_public_photo_face(
    State(state): State<Arc<ApiState>>,
    Path((token, face_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<crate::api::photos::FaceMoveRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let _ = (face_id, payload);
    ensure_photo_share_context(&state, &token, &headers)?;
    Ok(public_photo_mutation_denied())
}

async fn public_photo_face_status_action(
    state: Arc<ApiState>,
    token: String,
    face_id: i64,
    headers: axum::http::HeaderMap,
    payload: crate::api::photos::FaceActionRequest,
    action: &str,
) -> Result<axum::response::Response, (StatusCode, String)> {
    let _ = (face_id, payload, action);
    ensure_photo_share_context(&state, &token, &headers)?;
    Ok(public_photo_mutation_denied().into_response())
}

pub async fn ignore_public_photo_face(
    State(state): State<Arc<ApiState>>,
    Path((token, face_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<crate::api::photos::FaceActionRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    public_photo_face_status_action(state, token, face_id, headers, payload, "ignore").await
}

pub async fn mark_public_photo_not_a_face(
    State(state): State<Arc<ApiState>>,
    Path((token, face_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<crate::api::photos::FaceActionRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    public_photo_face_status_action(state, token, face_id, headers, payload, "not-a-face").await
}

pub async fn confirm_public_photo_face(
    State(state): State<Arc<ApiState>>,
    Path((token, face_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<crate::api::photos::FaceActionRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    public_photo_face_status_action(state, token, face_id, headers, payload, "confirm").await
}

pub async fn merge_public_photo_face_clusters(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<crate::api::photos::MergeClustersRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let _ = payload;
    ensure_photo_share_context(&state, &token, &headers)?;
    Ok(public_photo_mutation_denied())
}

pub async fn split_public_photo_faces(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<crate::api::photos::SplitFacesRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let _ = payload;
    ensure_photo_share_context(&state, &token, &headers)?;
    Ok(public_photo_mutation_denied())
}

pub async fn patch_public_photo_similarity_group(
    State(state): State<Arc<ApiState>>,
    Path((token, group_id)): Path<(String, i64)>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<crate::api::photos::PatchSimilarityGroupRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let _ = (group_id, payload);
    ensure_photo_share_context(&state, &token, &headers)?;
    Ok(public_photo_mutation_denied())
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

fn shares_changed_channel() -> &'static tokio::sync::broadcast::Sender<()> {
    static CHANNEL: std::sync::OnceLock<tokio::sync::broadcast::Sender<()>> = std::sync::OnceLock::new();
    CHANNEL.get_or_init(|| tokio::sync::broadcast::channel(16).0)
}

/// Tell every public stream to look at its share now: one was deleted.
pub(crate) fn announce_shares_changed() {
    let _ = shares_changed_channel().send(());
}

/// One open public stream, counted against its share and its address until
/// it is dropped (with the stream).
struct PublicStreamSlot {
    keys: [String; 2],
}

fn public_stream_counts() -> &'static std::sync::Mutex<HashMap<String, usize>> {
    static COUNTS: std::sync::OnceLock<std::sync::Mutex<HashMap<String, usize>>> = std::sync::OnceLock::new();
    COUNTS.get_or_init(Default::default)
}

impl PublicStreamSlot {
    /// A place for one more stream of `token` from this address, or the
    /// refusal (SD-74: nothing bounded how many an anonymous visitor kept
    /// open, each one a subscriber to every event of the process).
    fn take(token: &str, headers: &axum::http::HeaderMap) -> Result<Self, (StatusCode, String)> {
        Self::take_within(token, headers, PUBLIC_STREAMS_PER_SHARE, PUBLIC_STREAMS_PER_SOURCE)
    }

    fn take_within(
        token: &str,
        headers: &axum::http::HeaderMap,
        per_share: usize,
        per_source: usize,
    ) -> Result<Self, (StatusCode, String)> {
        let keys = [
            format!("share:{token}"),
            format!("source:{}", crate::common::heavy_read::source_key(&crate::api::util::client_ip(headers))),
        ];
        let mut counts = public_stream_counts().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if counts.get(&keys[0]).copied().unwrap_or(0) >= per_share
            || counts.get(&keys[1]).copied().unwrap_or(0) >= per_source
        {
            return Err((
                StatusCode::TOO_MANY_REQUESTS,
                "Too many event streams are open; close one and retry".to_string(),
            ));
        }
        for key in &keys {
            *counts.entry(key.clone()).or_insert(0) += 1;
        }
        Ok(Self { keys })
    }
}

impl Drop for PublicStreamSlot {
    fn drop(&mut self) {
        let mut counts = public_stream_counts().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for key in &self.keys {
            if let Some(count) = counts.get_mut(key) {
                *count = count.saturating_sub(1);
                if *count == 0 {
                    counts.remove(key);
                }
            }
        }
    }
}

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
    let Ok(share) = load_public_share_record(state, token, Some(headers)) else {
        return false;
    };
    if !share.allow_photo_mode {
        return false;
    }
    match share.photo_album_id {
        Some(album_id) => matches!(state.photo_store.get_album(album_id, share.created_by), Ok(Some(_))),
        None => load_public_share(state, token, Some(headers)).is_ok(),
    }
}

/// Resolves once the share the stream was opened on no longer lets the
/// visitor in: at the next look after a deletion (at once) or the periodic
/// one.
async fn public_share_closed(state: Arc<ApiState>, token: String, headers: axum::http::HeaderMap) {
    let mut changed = shares_changed_channel().subscribe();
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
                .is_some_and(|asset| crate::api::photos::asset_visible_in_photo_index(state, &asset, owner_uid))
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

pub async fn stream_public_photo_events(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Query(mut query): Query<crate::api::photos::PhotoEventsQuery>,
) -> Result<axum::response::Response, (StatusCode, String)> {
    let (share, root) = ensure_photo_share_context(&state, &token, &headers)?;
    let slot = PublicStreamSlot::take(&token, &headers)?;
    if let Some((directory_path, scope)) =
        share_scope::scope_photo_directory(&headers, &root, share.created_by)
    {
        // Anonymous viewers may not choose what the stream covers: their own
        // `dir_prefixes` would otherwise be OR-ed with the share root.
        query.dir_prefixes = None;
        query.scope_root = Some(directory_path.clone());
        query.dir_prefix = Some(directory_path);
        // Not stream_photo_events: that takes a slot of the creator's own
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
) -> Result<impl IntoResponse, (StatusCode, String)> {
    if !sharing_enabled(&state) {
        return Err((StatusCode::NOT_FOUND, "Share not found".to_string()));
    }

    let share = state
        .metadata
        .get_share(&token)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let share = share.ok_or((StatusCode::NOT_FOUND, "Share not found".to_string()))?;
    if state.directory.account_is_gone(share.created_by) {
        return Err((StatusCode::NOT_FOUND, "Share not found".to_string()));
    }
    is_share_valid(&share)?;

    // Someone who already holds the unlock cookie is not asked again, and
    // is not counted against the link's budgets (SD-13).
    if let Some(hash) = share.password_hash.as_deref() {
        if ensure_share_cookie(&share, &token, &headers).is_err() {
            use crate::api::util::{check_link_password, LinkPasswordCheck};
            match check_link_password("share", &token, &headers, hash, payload.password).await {
                LinkPasswordCheck::Right => {}
                LinkPasswordCheck::Wrong => {
                    return Err((StatusCode::UNAUTHORIZED, "Invalid password".to_string()))
                }
                LinkPasswordCheck::Throttled(retry) => {
                    return Err((
                        StatusCode::TOO_MANY_REQUESTS,
                        format!("Too many attempts. Retry in {retry}s."),
                    ))
                }
            }
        }
    }

    // Set a specialized cookie for this share. The value is an HMAC bound to the
    // token, so it cannot be forged by anyone who only knows the (public) token.
    use axum_extra::extract::cookie::{Cookie, SameSite};
    let cookie_name = format!("share_{}", token);
    let cookie_val = crate::common::util::sign_access_token(
        &token,
        share.password_hash.as_deref().unwrap_or(""),
    );

    let cookie = Cookie::build((cookie_name, cookie_val))
        .path("/")
        .http_only(true)
        .secure(crate::api::auth::cookie_secure())
        .same_site(SameSite::Lax)
        .build();

    let mut response = StatusCode::OK.into_response();
    response.headers_mut().insert(
        axum::http::header::SET_COOKIE,
        axum::http::HeaderValue::from_str(&cookie.to_string()).unwrap(),
    );

    Ok(response)
}

pub async fn get_public_share_content(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root_inode) = load_public_share(&state, &token, Some(&headers))?;
    let (inode, scope) = share_scope::resolve_inode(
        &state,
        &headers,
        root_inode,
        share.created_by,
        query.get("uuid"),
        query.get("path"),
    )?;

    if inode.kind == crate::common::inode::FileKind::Directory {
        // Return children list, limited metadata
        let gated = album_share_id(&inode).is_some();
        let owner_uid = share.created_by;
        let listing_state = state.clone();
        let listing_token = token.clone();
        let children = scan_share(gated, move || {
            let state = listing_state;
            let token = listing_token;
            let mut children = Vec::new();
            for (name, child_ino) in share_children(&state, &inode)? {
                if let Ok(Some(child_arc)) = state.metadata.get_inode(child_ino) {
                    if !crate::api::util::check_visible(&state, &child_arc, owner_uid) {
                        continue;
                    }
                    let child = inode_for_response(&state, &child_arc, owner_uid);
                    let is_dir = child.kind == crate::common::inode::FileKind::Directory;
                    let mime_type = if is_dir {
                        None
                    } else {
                        Some(crate::common::media_types::content_type_for_name(
                            &child.name,
                        ))
                    };

                    children.push(PublicShareInfo {
                        name: name.clone(),
                        is_dir,
                        size: child.size,
                        mtime: child
                            .mtime
                            .duration_since(std::time::UNIX_EPOCH)
                            .unwrap()
                            .as_secs(),
                        file_uuid: child.file_uuid.clone(),
                        preview_url: if is_dir {
                            None
                        } else {
                            child
                                .file_uuid
                                .as_ref()
                                .map(|uuid| public_share_preview_url(&token, uuid))
                        },
                        has_password: false,
                        expires_at: None,
                        mime_type,
                        password_verified: true,
                        allow_write: false,
                        allow_photo_mode: false,
                        is_photo_album: false,
                    });
                }
            }
            Ok(children)
        })
        .await?;
        Ok(Json(children).into_response())
    } else {
        // Serve the file content
        let uuid = inode.file_uuid.clone().ok_or((
            StatusCode::INTERNAL_SERVER_ERROR,
            "File UUID missing".to_string(),
        ))?;
        Ok(
            crate::api::files::get_file_content_impl(scope.owner_headers(), uuid, state)
                .await
                .into_response(),
        )
    }
}

pub async fn get_public_share_preview(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let requested_uuid = query
        .get("uuid")
        .filter(|uuid| !uuid.trim().is_empty())
        .ok_or((StatusCode::BAD_REQUEST, "UUID is required".to_string()))?;
    let (share, root_inode) = load_public_share(&state, &token, Some(&headers))?;
    let (inode, scope) = share_scope::resolve_inode(
        &state,
        &headers,
        root_inode,
        share.created_by,
        Some(requested_uuid),
        None,
    )?;
    if inode.kind == crate::common::inode::FileKind::Directory {
        return Err((
            StatusCode::BAD_REQUEST,
            "Item is a directory or missing UUID".to_string(),
        ));
    }

    let file_uuid = inode.file_uuid.clone().ok_or((
        StatusCode::BAD_REQUEST,
        "Item is a directory or missing UUID".to_string(),
    ))?;
    let assets = state
        .photo_store
        .list_assets_by_file_uuid(&file_uuid)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let is_preview_visible = |asset: &PhotoAsset| -> bool {
        match state.metadata.get_inode(asset.ino) {
            Ok(Some(asset_inode)) => {
                crate::api::util::check_visible(&state, asset_inode.as_ref(), share.created_by)
                    && state
                        .photo_store
                        .asset_index_visible_for_user(share.created_by, asset)
                        .unwrap_or(true)
            }
            _ => false,
        }
    };
    let asset = assets
        .iter()
        .find(|asset| asset.ino == inode.id && is_preview_visible(asset))
        .or_else(|| assets.iter().find(|asset| is_preview_visible(asset)))
        .cloned()
        .ok_or((
            StatusCode::NOT_FOUND,
            "Photo preview not available".to_string(),
        ))?;

    Ok(
        crate::api::photos::preview_asset(scope.owner_headers(), Path(asset.id), State(state))
            .await
            .into_response(),
    )
}

pub async fn get_public_share_download(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (share, root_inode) = load_public_share(&state, &token, Some(&headers))?;
    let (inode, scope) = share_scope::resolve_inode(
        &state,
        &headers,
        root_inode.clone(),
        share.created_by,
        query.get("uuid"),
        query.get("path"),
    )?;

    if inode.kind == crate::common::inode::FileKind::File {
        // Just Use the regular content endpoint logic for single file download
        let uuid = inode.file_uuid.clone().ok_or((
            StatusCode::INTERNAL_SERVER_ERROR,
            "File UUID missing".to_string(),
        ))?;
        let mut response =
            crate::api::files::get_file_content_impl(scope.owner_headers(), uuid, state)
                .await
                .into_response();

        // Add Content-Disposition as attachment
        let content_disposition = crate::api::util::attachment_disposition(&inode.name);
        response.headers_mut().insert(
            axum::http::header::CONTENT_DISPOSITION,
            axum::http::HeaderValue::from_str(&content_disposition).unwrap(),
        );
        Ok(response)
    } else {
        if share.photo_album_id.is_some() && inode.id == root_inode.id {
            // The entries are collected on a blocking thread, in a heavy
            // read slot (it was a scan on this async worker, before any
            // slot was taken: SD-14).
            let collect_state = state.clone();
            let owner_uid = share.created_by;
            let album_inode = inode.clone();
            let files_to_zip = scan_share(true, move || {
                let mut files_to_zip = Vec::new();
                for (name, child_ino) in share_children(&collect_state, &album_inode)? {
                    let Ok(Some(child)) = collect_state.metadata.get_inode(child_ino) else {
                        continue;
                    };
                    if child.kind != crate::common::inode::FileKind::File
                        || !crate::api::util::check_visible(&collect_state, &child, owner_uid)
                    {
                        continue;
                    }
                    if let Some(file_uuid) = &child.file_uuid {
                        files_to_zip.push((name.clone(), file_uuid.clone()));
                    }
                }
                Ok(files_to_zip)
            })
            .await?;
            let filename = format!("{}.zip", inode.name);
            return build_zip_download_response(state, files_to_zip, filename).await;
        }

        // ZIP the directory
        let files_to_zip =
            collect_share_zip(&state, vec![(inode.id, Some(inode.name.clone()))], share.created_by).await?;

        let filename = format!("{}.zip", inode.name);
        build_zip_download_response(state, files_to_zip, filename).await
    }
}

pub async fn post_public_share_download_selection(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    headers: axum::http::HeaderMap,
    Json(payload): Json<PublicDownloadSelectionRequest>,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let PublicDownloadSelectionRequest { uuids, paths } = payload;
    // Each is resolved with lookups of its own, for anyone with the link.
    if uuids.len().max(paths.len()) > crate::api::files::ZIP_MAX_SELECTION {
        return Err((StatusCode::PAYLOAD_TOO_LARGE, "Too many items selected for one ZIP".to_string()));
    }
    let uuids = uuids
        .into_iter()
        .map(|uuid| uuid.trim().to_string())
        .filter(|uuid| !uuid.is_empty())
        .collect::<Vec<_>>();
    let paths = paths
        .into_iter()
        .map(|path| path.trim_matches('/').to_string())
        .filter(|path| !path.is_empty())
        .collect::<Vec<_>>();
    if uuids.is_empty() && paths.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "No items selected".to_string()));
    }

    let (share, root_inode) = load_public_share(&state, &token, Some(&headers))?;
    if root_inode.kind != crate::common::inode::FileKind::Directory {
        return Err((
            StatusCode::BAD_REQUEST,
            "Selected downloads require a directory share".to_string(),
        ));
    }

    // Every selected item is resolved on a blocking thread (an album's in a
    // heavy read slot), against the album's listing read once: it was one
    // listing per selected photo, on an async worker (SD-14).
    let gated = album_share_id(&root_inode).is_some();
    let resolve_state = state.clone();
    let owner_uid = share.created_by;
    let selection_root = root_inode.clone();
    let roots = scan_share(gated, move || {
        let state = resolve_state;
        let root_inode = selection_root;
        let names = album_share_id(&root_inode)
            .map(|album_id| album_share_entries(&state, owner_uid, album_id))
            .transpose()?;
        let name_of: std::collections::HashMap<u64, &String> = names
            .iter()
            .flatten()
            .map(|(name, ino)| (*ino, name))
            .collect();
        let mut roots = Vec::new();
        if !uuids.is_empty() {
            for uuid in uuids {
                let inode = resolve_shared_inode_by_uuid(&state, root_inode.clone(), &uuid, owner_uid)?;
                let relative_path = match name_of.get(&inode.id) {
                    Some(name) if inode.id != root_inode.id => (*name).clone(),
                    _ => share_relative_path(&state, &root_inode, &inode)?,
                };
                roots.push((inode.id, Some(relative_path)));
            }
        } else {
            for path in paths {
                let inode = resolve_shared_inode(&state, root_inode.clone(), Some(&path), owner_uid)?;
                roots.push((inode.id, Some(path)));
            }
        }
        Ok(roots)
    })
    .await?;
    let files_to_zip = collect_share_zip(&state, roots, share.created_by).await?;

    build_zip_download_response(state, files_to_zip, "selected.zip".to_string()).await
}

/// The ZIP entries of `roots` as `uid` (the share's creator) sees them,
/// collected on a blocking thread and bounded (PA-202).
async fn collect_share_zip(
    state: &Arc<ApiState>,
    roots: Vec<(u64, Option<String>)>,
    uid: u32,
) -> Result<Vec<(String, String)>, (StatusCode, String)> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || crate::api::files::collect_zip_entries(&state, &roots, uid))
        .await
        .map_err(|error| (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
}

/// The path of `inode` inside the share, for what a visitor is shown (the AI
/// report's path, a selection ZIP's entry names). `inode` is already known to
/// be in the share; 404 when none of its names is below the share root.
fn share_relative_path(
    state: &Arc<ApiState>,
    root_inode: &Arc<crate::common::inode::Inode>,
    inode: &Arc<crate::common::inode::Inode>,
) -> Result<String, (StatusCode, String)> {
    if inode.id == root_inode.id {
        return Ok(inode.name.clone());
    }
    if album_share_id(root_inode).is_some() {
        return share_children(state, root_inode)?
            .into_iter()
            .find_map(|(name, child_ino)| (child_ino == inode.id).then_some(name))
            .ok_or((StatusCode::NOT_FOUND, "File not found".to_string()));
    }

    // A hard-linked file has a name for each folder it is in. The one shown
    // is one of the names below the share root: the first name the store
    // keeps may be in a folder outside the share, and showing that is
    // showing the creator's folders (SE-6).
    state
        .metadata
        .get_path_below(inode.id, root_inode.id)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "File not found".to_string()))
}

async fn build_zip_download_response(
    state: Arc<ApiState>,
    files_to_zip: Vec<(String, String)>,
    filename: String,
) -> Result<axum::response::Response, (StatusCode, String)> {
    if files_to_zip.is_empty() {
        return Err((
            StatusCode::NOT_FOUND,
            "No accessible files found".to_string(),
        ));
    }

    // The ZIP is built and sent by a thread of its own for as long as the
    // client reads it, so it takes one of a few stream slots per requester
    // and per share (SD-3). All three public routes - the folder, the album
    // and the selection - come through here.
    let Some(slot) = crate::common::heavy_read::enter_stream().await else {
        return Ok(crate::common::heavy_read::busy());
    };
    Ok(crate::api::files::stream_zip_response(
        state.clone(),
        files_to_zip,
        crate::api::util::attachment_disposition(&filename),
        slot,
    ))
}

/// Resolve a share token to its file. `headers` carries the browser cookies
/// for the password check; pass `None` only after the caller has authorised
/// the request by other means (WOPI share tokens).
pub(crate) async fn verify_and_get_inode_uuid(
    state: &Arc<ApiState>,
    token: &str,
    headers: Option<&axum::http::HeaderMap>,
    query_path: Option<&String>,
) -> Result<(String, crate::common::inode::Inode), (StatusCode, String)> {
    let (share, root_inode) = load_public_share(state, token, headers)?;
    let inode = resolve_shared_inode(state, root_inode, query_path, share.created_by)?;

    if inode.kind == crate::common::inode::FileKind::Directory {
        return Err((
            StatusCode::BAD_REQUEST,
            "Item is a directory or missing UUID".to_string(),
        ));
    }

    let uuid = inode.file_uuid.clone().ok_or((
        StatusCode::BAD_REQUEST,
        "Item is a directory or missing UUID".to_string(),
    ))?;
    Ok((uuid, (*inode).clone()))
}

pub async fn get_public_share_thumbnail(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let target = resolve_public_share_target(&state, &token, &headers, &query, SharePathKey::Path)?;
    Ok(
        crate::api::files::get_file_thumbnail(State(state), target.owner_headers, Path(target.uuid))
            .await
            .into_response(),
    )
}

pub async fn get_public_share_rich_metadata(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    axum::extract::Query(query): axum::extract::Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let target = resolve_public_share_target(&state, &token, &headers, &query, SharePathKey::Path)?;
    let visible = crate::api::util::VisibleInode::for_uid(&state, target.owner_uid, &target.uuid)?;
    Ok(
        crate::api::media_meta::get_rich_metadata(visible, Path(target.uuid), State(state))
            .await
            .into_response(),
    )
}

pub async fn get_public_share_ocr_metadata(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    axum::extract::Query(query): axum::extract::Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let target = resolve_public_share_target(&state, &token, &headers, &query, SharePathKey::Path)?;
    let visible = crate::api::util::VisibleInode::for_uid(&state, target.owner_uid, &target.uuid)?;
    Ok(
        crate::api::media_meta::get_ocr_metadata(visible, Path(target.uuid), State(state))
            .await
            .into_response(),
    )
}

pub async fn get_public_share_metadata(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let target = resolve_public_share_target(&state, &token, &headers, &query, SharePathKey::Path)?;
    let inode = state
        .metadata
        .get_inode_by_uuid(&target.uuid)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or((StatusCode::NOT_FOUND, "File not found".to_string()))?;
    // Not the internal metadata response: that one carries the absolute
    // virtual path (the creator's folders above the share), the ACL and the
    // xattrs, none of which an anonymous link holder should learn.
    Ok(Json(PublicInodeMetadata {
        name: inode.name.clone(),
        size: inode.size,
        mtime: inode
            .mtime
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0),
        file_uuid: target.uuid,
        mime_type: crate::common::media_types::content_type_for_name(&inode.name),
    }))
}

#[derive(Serialize)]
pub struct PublicInodeMetadata {
    pub name: String,
    pub size: u64,
    /// Milliseconds since the epoch.
    pub mtime: u64,
    pub file_uuid: String,
    pub mime_type: String,
}

/// The file a public share's AI report is about, and its path inside the
/// share: the report names that path, not the creator's folders above the
/// share (security-review-2026-10-06.md SR-72).
fn resolve_public_share_report_target(
    state: &Arc<ApiState>,
    token: &str,
    headers: &axum::http::HeaderMap,
    query: &std::collections::HashMap<String, String>,
) -> Result<(String, String), (StatusCode, String)> {
    let (share, root_inode) = load_public_share(state, token, Some(headers))?;
    let (inode, _scope) = share_scope::resolve_inode(
        state,
        headers,
        root_inode.clone(),
        share.created_by,
        query.get("uuid"),
        query.get(SharePathKey::Path.as_str()),
    )?;
    let uuid = inode.file_uuid.clone().ok_or((
        StatusCode::BAD_REQUEST,
        "Item is a directory or missing UUID".to_string(),
    ))?;
    let shown = share_relative_path(state, &root_inode, &inode)?;
    Ok((uuid, format!("/{}", shown.trim_start_matches('/'))))
}

pub async fn get_public_share_ai_summary(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (uuid, shown_path) = resolve_public_share_report_target(&state, &token, &headers, &query)?;

    let summary_query = crate::api::ai::SummaryQuery {
        mode: query.get("mode").cloned(),
    };

    // Share access was already validated above; skip the session visibility check.
    Ok(crate::api::ai::summary_response(
        &state,
        &uuid,
        summary_query,
        crate::api::ai::ReportAudience::Share { path: &shown_path },
    )
    .await)
}

pub async fn get_public_share_ai_transcript(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let (uuid, shown_path) = resolve_public_share_report_target(&state, &token, &headers, &query)?;

    // Share access was already validated above; skip the session visibility check.
    Ok(crate::api::ai::transcript_response(
        &state,
        &uuid,
        crate::api::ai::ReportAudience::Share { path: &shown_path },
    )
    .await)
}

pub async fn get_public_share_archive_extract(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    axum::extract::Query(query): axum::extract::Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    // 'entry' is the file INSIDE the archive
    let entry = query
        .get("entry")
        .or_else(|| query.get("path"))
        .ok_or((
            StatusCode::BAD_REQUEST,
            "Missing entry parameter".to_string(),
        ))?
        .clone();

    let target = resolve_public_share_target(&state, &token, &headers, &query, SharePathKey::Subpath)?;

    let mut forwarded_query = query.clone();
    forwarded_query.insert("path".to_string(), entry);
    forwarded_query.remove("entry");
    forwarded_query.remove("subpath");
    forwarded_query.remove("uuid");

    Ok(crate::api::files::get_archive_file_content(
        target.owner_headers,
        Path(target.uuid),
        axum::extract::Query(forwarded_query),
        State(state),
    )
    .await
    .into_response())
}

pub async fn get_public_share_archive_contents(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let target = resolve_public_share_target(&state, &token, &headers, &query, SharePathKey::Subpath)?;
    Ok(
        crate::api::files::list_archive_contents(target.owner_headers, Path(target.uuid), State(state))
            .await
            .into_response(),
    )
}

/// SQLite table listing for a shared .db/.sqlite file.
///
/// The share already serves the whole file through `/content`, so a viewer
/// reading its table names discloses nothing extra; this only spares the
/// browser from downloading and parsing the database itself. Both handlers
/// delegate to the authenticated implementation under the share owner's
/// identity, which is read-only and opens the file `immutable`.
pub async fn get_public_share_sqlite_tables(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let target = resolve_public_share_target(&state, &token, &headers, &query, SharePathKey::Subpath)?;
    Ok(
        crate::api::db::list_tables(target.owner_headers, Path(target.uuid), State(state))
            .await
            .into_response(),
    )
}

pub async fn get_public_share_sqlite_table_content(
    State(state): State<Arc<ApiState>>,
    Path((token, table)): Path<(String, String)>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let target = resolve_public_share_target(&state, &token, &headers, &query, SharePathKey::Subpath)?;
    Ok(
        crate::api::db::get_table_data(target.owner_headers, Path((target.uuid, table)), State(state))
            .await
            .into_response(),
    )
}

pub async fn detect_public_share_rom_type(
    State(state): State<Arc<ApiState>>,
    Path(token): Path<String>,
    Query(query): Query<std::collections::HashMap<String, String>>,
    headers: axum::http::HeaderMap,
) -> Result<impl IntoResponse, (StatusCode, String)> {
    let target = resolve_public_share_target(&state, &token, &headers, &query, SharePathKey::Path)?;
    Ok(
        crate::api::files::detect_rom_type(target.owner_headers, Path(target.uuid), State(state))
            .await
            .into_response(),
    )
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
            preview_url: Some("/api/v1/public/shares/t/preview?uuid=abc".to_string()),
            has_password: true,
            expires_at: Some(1_800_000_000),
            mime_type: Some("application/vnd.ms-excel".to_string()),
            allow_write: true,
            allow_photo_mode: true,
            is_photo_album: false,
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
    use crate::common::inode::{FileKind, Inode};
    use crate::common::metadata::ROOT_INODE;
    use std::time::SystemTime;

    fn share_with(expires_at: Option<u64>, password_hash: Option<String>) -> Share {
        Share {
            token: "tok".to_string(),
            inode_id: Some(2),
            password_hash,
            expires_at,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: false,
            photo_album_id: None,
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
        assert_eq!(err.0, StatusCode::GONE, "expired share must not resolve");

        assert!(is_share_valid(&share_with(Some(now_secs() + 3600), None)).is_ok());
        assert!(is_share_valid(&share_with(None, None)).is_ok(), "no expiry = never expires");
    }

    // -------------------------------------------------------------- password

    #[test]
    fn password_share_requires_a_matching_signed_cookie() {
        let share = share_with(None, Some("argon2-hash".to_string()));
        let token = "tok";

        // No cookie at all.
        let err = ensure_share_cookie(&share, token, &axum::http::HeaderMap::new()).unwrap_err();
        assert_eq!(err.0, StatusCode::UNAUTHORIZED);

        // A cookie whose value was not signed for this token (forged/replayed).
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            format!("share_{token}=not-a-valid-token").parse().unwrap(),
        );
        let err = ensure_share_cookie(&share, token, &headers).unwrap_err();
        assert_eq!(err.0, StatusCode::UNAUTHORIZED, "forged cookie must not pass");

        // The value signed for *another* share's token must not unlock this one.
        let binding = share.password_hash.as_deref().unwrap();
        let other = crate::common::util::sign_access_token("different-token", binding);
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            format!("share_{token}={other}").parse().unwrap(),
        );
        let err = ensure_share_cookie(&share, token, &headers).unwrap_err();
        assert_eq!(err.0, StatusCode::UNAUTHORIZED, "cookie is bound to its own token");

        // The correctly signed value passes.
        let good = crate::common::util::sign_access_token(token, binding);
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(
            axum::http::header::COOKIE,
            format!("share_{token}={good}").parse().unwrap(),
        );
        assert!(ensure_share_cookie(&share, token, &headers).is_ok());

        // Changing the password retires every cookie issued for the old one.
        let rehashed = share_with(None, Some(crate::common::util::hash_password("new password")));
        assert_eq!(
            ensure_share_cookie(&rehashed, token, &headers).unwrap_err().0,
            StatusCode::UNAUTHORIZED,
            "a new password must not accept the old unlock cookie"
        );

        // A share without a password never demands a cookie.
        assert!(ensure_share_cookie(&share_with(None, None), token, &axum::http::HeaderMap::new()).is_ok());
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

    fn shared_root(state: &Arc<ApiState>) -> Arc<Inode> {
        Arc::new((*state.metadata.get_inode(2).unwrap().unwrap()).clone())
    }

    #[test]
    fn path_traversal_out_of_the_share_is_rejected() {
        let state = test_state();
        seed_tree(&state);
        let root = shared_root(&state);

        // The file that really is inside the share resolves.
        let ok = resolve_shared_inode(&state, root.clone(), Some(&"inside.txt".to_string()), 1000)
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
            let err = resolve_shared_inode(&state, root.clone(), Some(&attempt.to_string()), 1000)
                .err()
                .unwrap_or_else(|| panic!("{attempt} must not resolve"));
            assert_eq!(err.0, StatusCode::BAD_REQUEST, "{attempt}");
        }

        // A name that simply is not in the share is a 404, not a silent root hit.
        let err = resolve_shared_inode(&state, root, Some(&"outside.txt".to_string()), 1000)
            .expect_err("a sibling of the share root must not resolve");
        assert_eq!(err.0, StatusCode::NOT_FOUND);
    }

    #[test]
    fn uuid_outside_the_share_subtree_is_rejected() {
        let state = test_state();
        seed_tree(&state);
        let root = shared_root(&state);

        // The uuid of a file inside the share resolves.
        let ok = resolve_shared_inode_by_uuid(&state, root.clone(), "uuid-3", 1000)
            .expect("a uuid inside the share must resolve");
        assert_eq!(ok.id, 3);

        // The uuid of a file outside it must not, even though the visitor
        // knows the uuid and the share owner can read the file.
        let err = resolve_shared_inode_by_uuid(&state, root.clone(), "uuid-4", 1000)
            .expect_err("a uuid outside the share must not resolve");
        assert_eq!(err.0, StatusCode::NOT_FOUND);

        // An unknown uuid is a 404 rather than a panic.
        let err = resolve_shared_inode_by_uuid(&state, root, "uuid-does-not-exist", 1000)
            .expect_err("unknown uuid must not resolve");
        assert_eq!(err.0, StatusCode::NOT_FOUND);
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
            &axum::http::HeaderMap::new(),
            root.clone(),
            1000,
            Some(&"uuid-5".to_string()),
            Some(&"tex/body.png".to_string()),
        )
        .map(|(inode, _scope)| inode)
        .unwrap();
        assert_eq!(got.id, 7);

        // The uuid branch stays confined to the share, so an outside uuid
        // cannot be used to bypass the path check.
        let err = share_scope::resolve_inode(
            &state,
            &axum::http::HeaderMap::new(),
            root.clone(),
            1000,
            Some(&"uuid-4".to_string()),
            Some(&"inside.txt".to_string()),
        )
        .err()
        .expect("an outside uuid must not resolve even with a valid path alongside");
        assert_eq!(err.0, StatusCode::NOT_FOUND);

        // A blank uuid falls through to the path branch rather than resolving
        // the share root by accident.
        let got = share_scope::resolve_inode(
            &state,
            &axum::http::HeaderMap::new(),
            root.clone(),
            1000,
            Some(&"   ".to_string()),
            Some(&"inside.txt".to_string()),
        )
        .map(|(inode, _scope)| inode)
        .unwrap();
        assert_eq!(got.id, 3);

        // A uuid on its own still resolves to that file.
        let got = share_scope::resolve_inode(
            &state,
            &axum::http::HeaderMap::new(),
            root,
            1000,
            Some(&"uuid-3".to_string()),
            None,
        )
        .map(|(inode, _scope)| inode)
        .unwrap();
        assert_eq!(got.id, 3);
    }

    #[test]
    fn relative_reference_resolves_from_the_files_own_directory() {
        let state = test_state();
        seed_tree(&state);
        let root = shared_root(&state);

        for reference in ["tex/body.png", "./tex/body.png", "tex/./body.png", "tex/../tex/body.png"] {
            let got = resolve_shared_relative(&state, root.clone(), "uuid-5", reference, 1000)
                .unwrap_or_else(|e| panic!("{reference} must resolve, got {e:?}"));
            assert_eq!(got.id, 7, "{reference}");
        }

        // A sibling of the model, i.e. the `mtllib` case.
        let got = resolve_shared_relative(&state, root, "uuid-5", "inside.txt", 1000).unwrap();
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
        let got = resolve_shared_relative(&state, root.clone(), "uuid-7", "../inside.txt", 1000)
            .expect("climbing back inside the share is fine");
        assert_eq!(got.id, 3);

        for attempt in [
            "../outside.txt",
            "../elsewhere/other.png",
            "tex/../../outside.txt",
            "../../outside.txt",
        ] {
            let err = resolve_shared_relative(&state, root.clone(), "uuid-5", attempt, 1000)
                .err()
                .unwrap_or_else(|| panic!("{attempt} must not resolve"));
            assert_eq!(err.0, StatusCode::NOT_FOUND, "{attempt}");
        }

        // A root-absolute reference is refused rather than quietly treated as
        // relative: only the caller knows what its root is.
        let err = resolve_shared_relative(&state, root.clone(), "uuid-5", "/outside.txt", 1000)
            .expect_err("an absolute path must not resolve");
        assert_eq!(err.0, StatusCode::BAD_REQUEST);

        // The share root itself is not a way out either.
        let err = resolve_shared_relative(&state, root, "uuid-4", "outside.txt", 1000)
            .expect_err("a base outside the share must not resolve");
        assert_eq!(err.0, StatusCode::NOT_FOUND);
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
            resolve_shared_relative(&state, root.clone(), "uuid-5", reference, 1000)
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
                (StatusCode::NOT_FOUND, "File not found".to_string()),
                "{reference}"
            );
        }

        // Inside the share a file is not a folder either: the same 404 as a
        // name that is not there, not a 400 about files.
        for reference in ["inside.txt/x", "tex/body.png/x", "tex/body.png/../x", "tex/no-such/x"] {
            assert_eq!(
                outcome(reference),
                (StatusCode::NOT_FOUND, "File not found".to_string()),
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
            resolve_shared_relative(&state, root.clone(), "uuid-7", reference, 1000).map(|inode| inode.id)
        };
        assert_eq!(from_body(".."), Ok(2));
        assert_eq!(from_body("../inside.txt"), Ok(3));
        assert_eq!(from_body("../tex/body.png"), Ok(7));
        assert_eq!(from_body("../tex/../inside.txt"), Ok(3));
        assert_eq!(from_body("../../shared/inside.txt").map_err(|e| e.0), Err(StatusCode::NOT_FOUND));
        assert_eq!(from_body("../../outside.txt").map_err(|e| e.0), Err(StatusCode::NOT_FOUND));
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
                &axum::http::HeaderMap::new(),
                root.clone(),
                1000,
                Some(&"uuid-5".to_string()),
                Some(&reference.to_string()),
            )
            .err()
            .unwrap_or_else(|| panic!("{reference} must not resolve"));
            assert_eq!(err.0, StatusCode::NOT_FOUND, "{reference}");
        }
    }

    /// A single-file share says "this one file". Resolving from its parent
    /// would hand out the neighbours it deliberately did not share.
    #[test]
    fn relative_reference_needs_a_directory_share() {
        let state = test_state();
        seed_tree(&state);
        let file_root = Arc::new((*state.metadata.get_inode(5).unwrap().unwrap()).clone());

        let err = resolve_shared_relative(&state, file_root, "uuid-5", "tex/body.png", 1000)
            .expect_err("a file share must not resolve relative references");
        assert_eq!(err.0, StatusCode::BAD_REQUEST);
    }

    /// Public-share handlers run unauthenticated but call internal handlers as
    /// the share's creator, so the whole permission boundary is "was the target
    /// checked against the share's scope first". The
    /// headers that carry that impersonation live only inside `ScopedShare`,
    /// whose fields and constructor are private to `share_scope` — the
    /// compiler refuses `ScopedShare { .. }` and `ScopedShare::mint(..)` from
    /// out here, which is what makes holding one mean the check ran.
    ///
    /// This pins the two halves that privacy cannot express: that no handler
    /// builds owner headers by hand, and that every `ScopedShare` handed out
    /// by `share_scope` comes from a function that checks something.
    #[test]
    fn owner_impersonation_only_comes_from_a_scope_check() {
        let source = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/api/shares.rs"),
        )
        .unwrap();
        let module_start = source
            .find("mod share_scope {")
            .expect("the share_scope module moved");
        let module_end = source[module_start..]
            .find("\n}\n")
            .map(|end| module_start + end)
            .expect("could not find the end of share_scope");
        let (outside, module) = (
            format!("{}{}", &source[..module_start], &source[module_end..]),
            &source[module_start..module_end],
        );

        // Built at runtime so this test's own source does not match.
        let uid_header = format!("\"X-{}-ID\"", "User");
        assert!(
            module.contains(&uid_header),
            "share_scope should be the only place that writes the owner uid header"
        );
        for (n, line) in outside.lines().enumerate() {
            assert!(
                !line.contains(&uid_header),
                "line {} synthesises {uid_header} outside share_scope: {}",
                n + 1,
                line.trim()
            );
        }

        // Every function in share_scope that hands out a ScopedShare has to be
        // one that checks something, so list them explicitly: adding one is a
        // deliberate act that shows up here.
        let minting: Vec<&str> = module
            .lines()
            .filter(|line| line.contains("ScopedShare::mint("))
            .collect();
        assert_eq!(
            minting.len(),
            5,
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

    /// The authenticated caller, as auth_middleware would set it. Spelled in
    /// lowercase so `owner_impersonation_only_comes_from_a_scope_check` (which
    /// looks for the canonical spelling in this file) stays about handlers.
    fn as_user(uid: u32) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("x-user-id", uid.to_string().parse().unwrap());
        headers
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
        state
            .metadata
            .create_share(Share {
                token: "alice-secret-token".into(),
                inode_id: Some(2),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: true,
                allow_photo_mode: false,
                photo_album_id: None,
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
        assert_eq!(state.metadata.get_share(&carols).unwrap().unwrap().created_by, 3000);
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
        assert_eq!(denied.err().unwrap().0, StatusCode::FORBIDDEN);
        assert!(state.metadata.get_share("alice-secret-token").unwrap().is_some());

        delete_share(State(state.clone()), Path(handle), as_user(3000))
            .await
            .unwrap();
        assert!(state.metadata.get_share("alice-secret-token").unwrap().is_none());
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
        Arc::get_mut(&mut state).unwrap().directory = ScriptedDirectory::of(&[2000, 3000], Some(true)).directory();
        let gone = load_public_share_record(&state, "alice-secret-token", None).err().unwrap();
        assert_eq!(gone.0, StatusCode::NOT_FOUND);
        let verify = verify_public_share(
            State(state.clone()),
            Path("alice-secret-token".to_string()),
            axum::http::HeaderMap::new(),
            Json(VerifyShareRequest { password: None }),
        )
        .await;
        assert_eq!(verify.err().unwrap().0, StatusCode::NOT_FOUND);

        // The same lookups with the directory silent: served.
        Arc::get_mut(&mut state).unwrap().directory = ScriptedDirectory::of(&[2000, 3000], Some(false)).directory();
        assert!(served(&state));
        // ... and with no group to ask.
        Arc::get_mut(&mut state).unwrap().directory = ScriptedDirectory::of(&[2000, 3000], None).directory();
        assert!(served(&state));
        // alice still there: served.
        Arc::get_mut(&mut state).unwrap().directory = ScriptedDirectory::of(&[1000], Some(true)).directory();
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
                    .map(|(status, _)| status)
            }
        };
        let listing = |ino: u64, uid: u32| {
            let state = state.clone();
            async move {
                list_shares(State(state), Path(ino), as_user(uid))
                    .await
                    .err()
                    .map(|(status, _)| status)
            }
        };

        assert_eq!(listing(5, 2000).await, Some(StatusCode::NOT_FOUND));
        assert_eq!(listing(99, 2000).await, Some(StatusCode::NOT_FOUND));
        assert_eq!(created(5, 2000).await, Some(StatusCode::NOT_FOUND));
        assert_eq!(created(99, 2000).await, Some(StatusCode::NOT_FOUND));
        // No share was made by the refused asks.
        assert!(state.metadata.list_shares_for_inode(5).unwrap().is_empty());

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
        let response = public_photo_asset_response("tok", &root, asset_at("/home/alice/trips/2026/a.jpg"));
        assert_eq!(response.asset.virtual_path, "/2026/a.jpg");
        assert_eq!(response.share_path, "2026/a.jpg");
        let json = serde_json::to_string(&response).unwrap();
        assert!(!json.contains("/home/alice"), "{json}");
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
        let hit = public_search_hit(
            "tok",
            &root,
            crate::api::photos::search_unified::RankedAsset {
                asset: video.clone(),
                match_frame_ms: Some(261_000),
            },
        );
        let json = serde_json::to_value(&hit).unwrap();
        assert_eq!(json["match_frame_ms"], 261_000);
        assert_eq!(json["share_path"], "clip.mp4");

        let listed = serde_json::to_value(public_photo_asset_response("tok", &root, video)).unwrap();
        assert!(listed.get("match_frame_ms").is_none());
    }

    #[tokio::test]
    async fn public_file_metadata_has_no_path_acl_or_xattrs() {
        let state = test_state();
        for (id, parent, name, kind) in [
            (2u64, ROOT_INODE, "home", FileKind::Directory),
            (3, 2, "alice", FileKind::Directory),
            (4, 3, "report.pdf", FileKind::File),
        ] {
            let mut inode = make_inode(id, parent, name, kind, 1000);
            if id == 4 {
                inode.xattrs.insert("user.secret".into(), b"x".to_vec());
            }
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        }
        state
            .metadata
            .create_share(Share {
                token: "tok".into(),
                inode_id: Some(4),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: false,
                photo_album_id: None,
            })
            .unwrap();

        let response = get_public_share_metadata(
            State(state),
            Path("tok".to_string()),
            Query(serde_json::from_value(serde_json::json!({})).unwrap()),
            axum::http::HeaderMap::new(),
        )
        .await
        .unwrap()
        .into_response();
        assert_eq!(response.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["name"], "report.pdf");
        let text = json.to_string();
        for leak in ["/home/alice", "acl", "xattrs", "user.secret", "owner_uid"] {
            assert!(!text.contains(leak), "{leak} leaked: {text}");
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
                crate::stores::media_metadata::ContentFingerprint { size: 1, mtime: 1 },
            )
            .unwrap();
        state
            .metadata
            .create_share(Share {
                token: "tok".into(),
                inode_id: Some(3),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: false,
                photo_album_id: None,
            })
            .unwrap();

        let response = get_public_share_ai_transcript(
            State(state),
            Path("tok".to_string()),
            Query([("uuid".to_string(), "uuid-4".to_string())].into()),
            axum::http::HeaderMap::new(),
        )
        .await
        .unwrap()
        .into_response();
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

    fn as_user(uid: u32) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(axum::http::HeaderName::from_static("x-user-id"), uid.to_string().parse().unwrap());
        headers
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
        assert!(state.metadata.list_shares_for_photo_album(album.id).unwrap().is_empty());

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
        let held = crate::api::photos::lock_album_sharing(album.id).await;
        let adding = tokio::spawn({
            let state = state.clone();
            async move { add(&state, album.id, 20_001, 11).await }
        });
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        assert!(!adding.is_finished());
        state
            .metadata
            .create_share(Share {
                token: "album-tok".into(),
                inode_id: None,
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 20_001,
                allow_write: false,
                allow_photo_mode: true,
                photo_album_id: Some(album.id),
            })
            .unwrap();
        drop(held);
        assert_eq!(adding.await.unwrap(), StatusCode::FORBIDDEN);

        // A share waits while a photo is being added; once the photo is in,
        // the share is refused.
        let album = state.photo_store.create_album(20_001, "b".into(), None).unwrap();
        state.photo_store.add_album_items(album.id, 20_001, &[10]).unwrap();
        let held = crate::api::photos::lock_album_sharing(album.id).await;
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
        assert!(state.metadata.list_shares_for_photo_album(album.id).unwrap().is_empty());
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
            inode_id: None,
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: true,
            photo_album_id: Some(album.id),
        };
        let root = build_album_share_inode(&state, &share, album.id).unwrap();
        assert_eq!(resolve_shared_inode_by_uuid(&state, root.clone(), "uuid-10", 1000).unwrap().id, 10);
        let refused = resolve_shared_inode_by_uuid(&state, root, "uuid-11", 1000).unwrap_err();
        assert_eq!(refused.0, StatusCode::NOT_FOUND);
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
            inode_id: None,
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: true,
            photo_album_id: Some(album.id),
        };
        let root = build_album_share_inode(&state, &share, album.id).unwrap();
        let walk = |reference: &str| {
            resolve_shared_relative(&state, root.clone(), "uuid-10", reference, 1000)
                .map(|inode| inode.id)
                .map_err(|e| e.0)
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
        let refused = resolve_shared_relative(&state, root, "uuid-12", "in-album.jpg", 1000);
        assert_eq!(refused.err().map(|e| e.0), Some(StatusCode::NOT_FOUND));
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
        let held = crate::api::photos::lock_album_sharing(busy.id).await;
        let (status, body) = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            share(&state, other.id, 1000),
        )
        .await
        .expect("another album's share waited for this album's lock");
        assert_eq!(status, StatusCode::OK, "{body}");
        drop(held);
        // The table of locks forgets albums nobody holds.
        let _ = crate::api::photos::lock_album_sharing(busy.id).await;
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
            if !crate::api::util::check_visible(state, &inode, owner_uid)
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
        // The album's directory carries that size.
        let share = Share {
            token: "t".into(),
            inode_id: None,
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 20_001,
            allow_write: false,
            allow_photo_mode: true,
            photo_album_id: Some(album_id),
        };
        assert_eq!(build_album_share_inode(&state, &share, album_id).unwrap().size, total);
    }

    #[test]
    fn a_name_in_the_album_resolves_to_its_photo_and_a_hidden_one_does_not() {
        let state = test_state();
        let album_id = seed(&state);
        let share = Share {
            token: "t".into(),
            inode_id: None,
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 20_001,
            allow_write: false,
            allow_photo_mode: true,
            photo_album_id: Some(album_id),
        };
        let root = build_album_share_inode(&state, &share, album_id).unwrap();
        let found = resolve_shared_inode(&state, root.clone(), Some(&"c.png".to_string()), 20_001).unwrap();
        assert_eq!(found.id, 12);
        for hidden in ["b.jpg", "d.gif", "nope.jpg"] {
            let refused = resolve_shared_inode(&state, root.clone(), Some(&hidden.to_string()), 20_001).unwrap_err();
            assert_eq!(refused.0, StatusCode::NOT_FOUND, "{hidden}");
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
            scan_share(true, || Err((StatusCode::NOT_FOUND, "gone".to_string()))).await;
        assert_eq!(failed.unwrap_err().0, StatusCode::NOT_FOUND);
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
            inode_id: None,
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 20_001,
            allow_write: false,
            allow_photo_mode: true,
            photo_album_id: Some(album_id),
        };
        let root = build_album_share_inode(&state, &share, album_id).unwrap();
        let listed: Vec<u64> = album_share_entries(&state, 20_001, album_id).unwrap().into_iter().map(|(_, ino)| ino).collect();
        for ino in [10u64, 11, 12, 13, 14, 15] {
            let answer = resolve_shared_inode_by_uuid(&state, root.clone(), &format!("uuid-{ino}"), 20_001);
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

    fn as_user(uid: u32) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("x-user-id", uid.to_string().parse().unwrap());
        headers
    }

    fn seed(state: &Arc<ApiState>) {
        state.metadata.save_inode(Arc::new(make_inode(40, ROOT_INODE, "doc.txt", FileKind::File, 1000))).unwrap();
        state.metadata.link_child(ROOT_INODE, "doc.txt", 40).unwrap();
    }

    async fn create(
        state: &Arc<ApiState>,
        password: Option<&str>,
        expires_in_seconds: Option<u64>,
    ) -> Result<String, (StatusCode, String)> {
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
            inode_id: Some(40),
            password_hash: hash.map(str::to_string),
            expires_at,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: false,
            photo_album_id: None,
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
        assert_eq!(state.metadata.list_shares_for_inode(40).unwrap().len(), 3);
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
            state.metadata.create_share(share_row(&format!("t{i}"), None, expires)).unwrap();
        }
        // A request for settings that already exist is answered; one that
        // would be the 101st is not.
        assert_eq!(create(&state, None, None).await.unwrap(), "t0");
        let refused = create(&state, None, Some(7)).await.unwrap_err();
        assert_eq!(refused.0, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(state.metadata.list_shares_for_inode(40).unwrap().len(), MAX_OWN_SHARES_PER_TARGET);
    }

    #[tokio::test]
    async fn a_users_shares_in_all_are_capped() {
        let state = test_state();
        seed(&state);
        for i in 0..MAX_SHARES_PER_USER {
            state.metadata.create_share(share_row(&format!("u{i}"), None, Some(10_000 + i as u64))).unwrap();
        }
        assert_eq!(state.metadata.count_shares_created_by(1000).unwrap(), MAX_SHARES_PER_USER);
        assert_eq!(state.metadata.count_shares_created_by(2000).unwrap(), 0);
        assert_eq!(ensure_share_quota(&state, 1000, 0).unwrap_err().0, StatusCode::TOO_MANY_REQUESTS);
        assert!(ensure_share_quota(&state, 2000, 0).is_ok());
    }
}

#[cfg(test)]
mod share_search_scope_tests {
    use super::*;
    use crate::api::test_support::{make_inode, seed_photo_asset, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;

    /// security-review-2026-10-06.md SR-21: a shared folder's search is held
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
        state
            .metadata
            .create_share(Share {
                token: "tok".into(),
                inode_id: Some(30),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: true,
                photo_album_id: None,
            })
            .unwrap();
        let search = |body: serde_json::Value| {
            let state = state.clone();
            async move {
                let response = search_public_photo_assets(
                    State(state),
                    Path("tok".to_string()),
                    axum::http::HeaderMap::new(),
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
        state
            .metadata
            .create_share(Share {
                token: "tok".into(),
                inode_id: Some(ROOT_INODE),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: true,
                photo_album_id: None,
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
        let shared = search_public_photo_assets(
            State(state.clone()),
            Path("tok".to_string()),
            axum::http::HeaderMap::new(),
            Json(serde_json::from_value(body.clone()).unwrap()),
        )
        .await
        .unwrap()
        .into_response();
        let shared: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(shared.into_body(), usize::MAX).await.unwrap()).unwrap();
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("x-user-id", "1000".parse().unwrap());
        let owner = crate::api::photos::search_unified::search_photos(
            headers,
            State(state.clone()),
            Query(Default::default()),
            Json(serde_json::from_value(body).unwrap()),
        )
        .await
        .into_response();
        let owner: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(owner.into_body(), usize::MAX).await.unwrap()).unwrap();
        assert_eq!(ids(&shared), ids(&owner), "shared {shared} owner {owner}");
        assert_eq!(ids(&shared), vec![31, 32], "{shared}");
        assert_eq!(shared["resolved_people"][0]["id"], sato.id);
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
        state
            .metadata
            .create_share(Share {
                token: "tok".into(),
                inode_id: Some(30),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: true,
                photo_album_id: None,
            })
            .unwrap();
        let response = list_public_photo_places(
            State(state.clone()),
            Path("tok".to_string()),
            axum::http::HeaderMap::new(),
        )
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
            .filter_map(|place| place["display_label"].as_str())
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
        state
            .metadata
            .create_share(Share {
                token: token.into(),
                inode_id: Some(inode_id),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: false,
                photo_album_id: None,
            })
            .unwrap();
    }

    async fn status_of_detail(state: &Arc<ApiState>, token: &str, asset: i64) -> StatusCode {
        match get_public_photo_asset(
            State(state.clone()),
            Path((token.to_string(), asset)),
            axum::http::HeaderMap::new(),
        )
        .await
        {
            Ok(response) => response.into_response().status(),
            Err((status, _)) => status,
        }
    }

    async fn status_of_preview(state: &Arc<ApiState>, token: &str, asset: i64) -> StatusCode {
        match preview_public_photo_asset(
            State(state.clone()),
            Path((token.to_string(), asset)),
            axum::http::HeaderMap::new(),
        )
        .await
        {
            Ok(response) => response.into_response().status(),
            Err((status, _)) => status,
        }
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
            share_photo_scope_for_inode(&state, &inode).err().map(|(status, _)| status),
            Some(StatusCode::NOT_FOUND)
        );
        assert_eq!(
            load_public_share(&state, "f", None).err().map(|(status, _)| status),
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
        for (token, inode_id, photo_album_id) in [("tok", Some(12), None), ("album", None, Some(album.id))] {
            state
                .metadata
                .create_share(Share {
                    token: token.into(),
                    inode_id,
                    password_hash: None,
                    expires_at: None,
                    created_at: 0,
                    created_by: 1000,
                    allow_write: false,
                    allow_photo_mode: true,
                    photo_album_id,
                })
                .unwrap();
        }
        state
    }

    async fn body_json(response: axum::response::Response) -> serde_json::Value {
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        serde_json::from_slice(&body).unwrap()
    }

    /// The ids a visitor's GET with these filters returns.
    async fn listed(state: &Arc<ApiState>, token: &str, filter: &[(&str, &str)]) -> Vec<i64> {
        let mut query = serde_json::Map::new();
        for (key, value) in filter {
            query.insert(key.to_string(), serde_json::json!(value));
        }
        let query: crate::api::photos::ListAssetsQuery = serde_json::from_value(query.into()).unwrap();
        let response = list_public_photo_assets(
            State(state.clone()),
            Path(token.to_string()),
            axum::http::HeaderMap::new(),
            Query(query),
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

    /// The ids a visitor's search with this body returns.
    async fn searched(state: &Arc<ApiState>, token: &str, body: serde_json::Value) -> Vec<i64> {
        let response = search_public_photo_assets(
            State(state.clone()),
            Path(token.to_string()),
            axum::http::HeaderMap::new(),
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
            let refused = search_public_photo_assets(
                State(state.clone()),
                Path("tok".to_string()),
                axum::http::HeaderMap::new(),
                Json(serde_json::from_value(serde_json::json!({ "query": query })).unwrap()),
            )
            .await;
            assert_eq!(refused.err().map(|(status, _)| status), Some(StatusCode::BAD_REQUEST));
        }
        assert_eq!(searched(&state, "tok", serde_json::json!({})).await, vec![21, 22]);
    }

    /// SE-5: `q`, `place` and `dir_prefix` are matched against the path the
    /// response shows, so a word naming a folder above the share finds
    /// nothing, whatever its case.
    #[tokio::test]
    async fn a_shared_folders_filters_do_not_see_the_folders_above_it() {
        let state = seeded();
        // Above the share, and the share's own folder name: not visible.
        for hidden in ["secret-project", "SECRET-PROJECT", "alice", "alice/", "trip", "/alice/secret-project"] {
            assert!(listed(&state, "tok", &[("q", hidden)]).await.is_empty(), "q={hidden}");
            assert!(listed(&state, "tok", &[("place", hidden)]).await.is_empty(), "place={hidden}");
        }
        // What the visitor sees: the file name and the path inside the share.
        assert_eq!(listed(&state, "tok", &[("q", "beach")]).await, vec![21]);
        assert_eq!(listed(&state, "tok", &[("q", "sub/deep")]).await, vec![22]);
        assert_eq!(listed(&state, "tok", &[("q", "sub")]).await, vec![22]);
        assert_eq!(listed(&state, "tok", &[("place", "sub")]).await, vec![22]);
        assert_eq!(listed(&state, "tok", &[("q", ".jpg")]).await, vec![21, 22]);

        // A folder filter is a path inside the share.
        assert_eq!(listed(&state, "tok", &[("dir_prefix", "/")]).await, vec![21, 22]);
        assert_eq!(listed(&state, "tok", &[("dir_prefix", "/sub")]).await, vec![22]);
        assert_eq!(listed(&state, "tok", &[("dir_prefix", "sub/")]).await, vec![22]);
        for hidden in [
            "/alice",
            "/alice/secret-project",
            "/alice/secret-project/trip",
            "/alice/secret-project/trip/sub",
            "/../trip/sub",
            "/sub/../../trip",
            "/other",
        ] {
            assert!(
                listed(&state, "tok", &[("dir_prefix", hidden)]).await.is_empty(),
                "dir_prefix={hidden}"
            );
        }
    }

    /// An album's photos show their file name alone, so no folder name
    /// matches, and a folder filter has nothing to name.
    #[tokio::test]
    async fn an_album_shares_filters_do_not_see_any_folder() {
        let state = seeded();
        for hidden in ["secret-project", "alice", "trip", "sub/deep"] {
            assert!(listed(&state, "album", &[("q", hidden)]).await.is_empty(), "q={hidden}");
            assert!(listed(&state, "album", &[("place", hidden)]).await.is_empty(), "place={hidden}");
        }
        assert_eq!(listed(&state, "album", &[("q", "deep")]).await, vec![22]);
        assert_eq!(listed(&state, "album", &[("place", "deep")]).await, vec![22]);
        assert_eq!(listed(&state, "album", &[("dir_prefix", "/alice")]).await, vec![21, 22]);
    }

    /// The same for the search the gallery's box sends.
    #[tokio::test]
    async fn a_shared_searchs_filters_do_not_see_the_folders_above_the_share() {
        let state = seeded();
        for hidden in ["secret-project", "alice"] {
            assert!(searched(&state, "tok", serde_json::json!({"places": [hidden]})).await.is_empty());
            assert!(searched(&state, "album", serde_json::json!({"places": [hidden]})).await.is_empty());
        }
        for hidden in ["/alice", "/alice/secret-project/trip/sub", "/../trip"] {
            assert!(searched(&state, "tok", serde_json::json!({"dir_prefixes": [hidden]})).await.is_empty());
        }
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
    /// ranked first, and 3 that hold it in a caption (security-review-
    /// 2026-10-12.md SE-5): a word the visitor sees only on the latter.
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
        let mut headers = axum::http::HeaderMap::new();
        // The caller, as the auth middleware leaves it (lower case: the
        // header is only ever written in share_scope).
        headers.insert(axum::http::HeaderName::from_static("x-user-id"), "1000".parse().unwrap());
        let request = CreateShareRequest {
            password: Some(String::new()),
            expires_in_seconds: None,
            allow_write: None,
            allow_photo_mode: None,
        };
        create_share(State(state.clone()), Path(40), headers, Json(request))
            .await
            .map_err(|(status, message)| format!("{status} {message}"))
            .unwrap();
        let shares = state.metadata.list_shares_for_inode(40).unwrap();
        assert_eq!(shares.len(), 1);
        assert!(shares[0].password_hash.is_none());
    }
}

#[cfg(test)]
mod content_security_policy_tests {
    use super::SPA_CONTENT_SECURITY_POLICY;

    /// The /share page and every other page of the app must carry the same
    /// policy; the others get theirs from the Caddyfile async-setup.sh writes.
    #[test]
    fn the_share_page_and_caddy_send_the_same_policy() {
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../async-setup.sh");
        let script = std::fs::read_to_string(&path).unwrap();
        let line = script
            .lines()
            .find_map(|line| line.strip_prefix("SPA_CONTENT_SECURITY_POLICY="))
            .expect("async-setup.sh defines SPA_CONTENT_SECURITY_POLICY");
        assert_eq!(line.trim_matches('"'), SPA_CONTENT_SECURITY_POLICY);
        // And the Caddyfile actually uses it.
        assert!(script.contains(r#"Content-Security-Policy "${SPA_CONTENT_SECURITY_POLICY}""#));
    }

    /// The point of the policy: no inline script, nothing from elsewhere.
    #[test]
    fn the_policy_allows_scripts_from_this_server_only() {
        let script_src = SPA_CONTENT_SECURITY_POLICY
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
            inode_id: Some(2),
            password_hash,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write,
            allow_photo_mode: false,
            photo_album_id: None,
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
            state.metadata.create_share(share(token, allow_write, password)).unwrap();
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
        state.metadata.create_share(share(locked, true, Some(hash.clone()))).unwrap();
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
        state.metadata.create_share(share(locked, true, Some(hash.clone()))).unwrap();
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

    /// security-review-2026-10-07.md SC-40: a writable share counts what it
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
        state.metadata.create_share(share(token, true, None)).unwrap();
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
        state.metadata.create_share(share(token, true, None)).unwrap();
        assert_eq!(upload_named(&state, token, "a.txt").await, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(state.share_uploads.usage(token).unwrap(), (0, 0));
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
        state.metadata.create_share(share(token, true, None)).unwrap();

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
        state.metadata.create_share(share(token, true, None)).unwrap();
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

    fn share(token: &str, inode_id: Option<u64>, album: Option<i64>, password_hash: Option<String>) -> Share {
        Share {
            token: token.to_string(),
            inode_id,
            password_hash,
            expires_at: None,
            created_at: 0,
            created_by: 20_001,
            allow_write: false,
            allow_photo_mode: true,
            photo_album_id: album,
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
        state.metadata.create_share(share(token, Some(2), None, password_hash)).unwrap();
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
        state.metadata.delete_share(token).unwrap();
        announce_shares_changed();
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
        let mut expired = share(token, Some(2), None, None);
        expired.expires_at = Some(1);
        state.metadata.delete_share(token).unwrap();
        state.metadata.create_share(expired).unwrap();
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
            let mut changed = share(token, Some(2), None, Some(hash.clone()));
            match change {
                "password" => changed.password_hash = Some(crate::common::util::hash_password("other")),
                _ => changed.allow_photo_mode = false,
            }
            state.metadata.delete_share(token).unwrap();
            state.metadata.create_share(changed).unwrap();
            assert!(ends_within(response, 5).await, "{change}");
        }
    }

    #[tokio::test]
    async fn an_album_stream_ends_when_its_album_goes() {
        let state = test_state();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab14";
        let album = state.photo_store.create_album(20_001, "trip".into(), None).unwrap();
        state.metadata.create_share(share(token, None, Some(album.id), None)).unwrap();
        let response = open(&state, token, None).await;
        assert_eq!(response.status(), StatusCode::OK);
        state.photo_store.delete_album(album.id, 20_001).unwrap();
        announce_shares_changed();
        assert!(ends_within(response, 5).await);
    }

    /// A stream whose share is fine goes on.
    #[tokio::test]
    async fn a_stream_of_a_share_that_stands_stays_open() {
        let state = test_state();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab15";
        seed_folder_share(&state, token, None);
        let response = open(&state, token, None).await;
        announce_shares_changed();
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
            reason: "test".into(),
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
        assert!(!relevant(&PhotoEvent::ScanCompleted { scanned: 1, indexed: 1, queued: 0, skipped: 0 }));
    }

    #[test]
    fn open_streams_are_counted_per_share_and_per_address_and_given_back() {
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab16";
        let a = from("198.51.100.1");
        let mut held = Vec::new();
        for _ in 0..3 {
            held.push(PublicStreamSlot::take_within(token, &a, 100, 3).unwrap());
        }
        // The address is at its limit (even on another share); another address is not.
        assert!(PublicStreamSlot::take_within(token, &a, 100, 3).is_err());
        assert!(PublicStreamSlot::take_within("another-share-token", &a, 100, 3).is_err());
        let b = from("198.51.100.2");
        held.push(PublicStreamSlot::take_within(token, &b, 4, 3).unwrap());
        // The share is at its limit of 4, whoever asks.
        assert!(PublicStreamSlot::take_within(token, &from("198.51.100.3"), 4, 3).is_err());
        // A closed stream gives its place back.
        held.pop();
        assert!(PublicStreamSlot::take_within(token, &from("198.51.100.3"), 4, 3).is_ok());
        drop(held);
        assert!(public_stream_counts().lock().unwrap().keys().all(|key| !key.contains(token)));
    }

    #[tokio::test]
    async fn the_handler_refuses_a_stream_over_the_address_limit() {
        let state = test_state();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab17";
        seed_folder_share(&state, token, None);
        let open_from = |address: &'static str| {
            let state = state.clone();
            async move {
                stream_public_photo_events(
                    State(state),
                    Path(token.to_string()),
                    from(address),
                    Query(serde_json::from_value(serde_json::json!({})).unwrap()),
                )
                .await
            }
        };
        let mut open_streams = Vec::new();
        for _ in 0..PUBLIC_STREAMS_PER_SOURCE {
            open_streams.push(open_from("198.51.100.77").await.unwrap());
        }
        assert_eq!(open_from("198.51.100.77").await.unwrap_err().0, StatusCode::TOO_MANY_REQUESTS);
        // Another address is not held to this one's count.
        assert!(open_from("198.51.100.78").await.is_ok());
        drop(open_streams.pop());
        assert!(open_from("198.51.100.77").await.is_ok());
    }

    /// SE-57: a visitor's stream is counted against the share and the
    /// address only. It does not take the creator's own gallery slots
    /// (PhotoStreamSlot, 16 a user), so a crowd on one share leaves the
    /// creator's gallery and their other shares their live updates -- and
    /// the answer inside the `Ok` is looked at, a 429 from the stream the
    /// handler wraps is an `Ok` too.
    #[tokio::test]
    async fn a_visitors_stream_does_not_use_the_creators_gallery_slots() {
        let state = test_state();
        let token = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab18";
        seed_folder_share(&state, token, None);
        let mut open_streams = Vec::new();
        // More than the creator's 16, from addresses that each stay under
        // the per-address limit, and under the per-share one (64).
        for i in 0..20 {
            let response = stream_public_photo_events(
                State(state.clone()),
                Path(token.to_string()),
                from(&format!("198.51.100.{}", 100 + i)),
                Query(serde_json::from_value(serde_json::json!({})).unwrap()),
            )
            .await
            .unwrap();
            assert_eq!(response.status(), StatusCode::OK, "stream {i} was refused");
            open_streams.push(response);
        }
        // The creator's own gallery stream, and a stream of another share
        // of theirs, still open.
        let mut owner = axum::http::HeaderMap::new();
        owner.insert("x-user-id", "20001".parse().unwrap());
        let gallery = crate::api::photos::stream_photo_events(
            owner,
            State(state.clone()),
            Query(serde_json::from_value(serde_json::json!({})).unwrap()),
        )
        .await
        .into_response();
        assert_eq!(gallery.status(), StatusCode::OK);
        let other = "5ca1ab1e5ca1ab1e5ca1ab1e5ca1ab19";
        state.metadata.create_share(share(other, Some(2), None, None)).unwrap();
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
        state
            .metadata
            .create_share(Share {
                token: TOKEN.to_string(),
                inode_id: Some(CLONE),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: uid,
                allow_write: true,
                allow_photo_mode: false,
                photo_album_id: None,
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
    /// the share it is refused, with it inside it is that name that goes.
    #[tokio::test]
    async fn a_uuid_acts_only_on_a_first_name_inside_the_share() {
        let state = seed(10);
        assert_eq!(delete(&state, "uuid=uuid-60").await, StatusCode::NOT_FOUND);
        let status = rename(&state, serde_json::json!({ "uuid": "uuid-60", "new_name": "x.txt" })).await;
        assert_eq!(status, StatusCode::NOT_FOUND);
        assert_eq!(lookup(&state, 10, "b.txt"), Some(A));
        assert_eq!(lookup(&state, CLONE, "a.txt"), Some(A));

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
        let root = Arc::new((*state.metadata.get_inode(CLONE).unwrap().unwrap()).clone());
        let (entry, _scope) = share_scope::resolve_named_entry(
            &state,
            &axum::http::HeaderMap::new(),
            root.clone(),
            1000,
            None,
            Some(&"a.txt".to_string()),
        )
        .unwrap();
        assert_eq!(entry.parent.as_ref().map(|parent| parent.id), Some(CLONE));
        assert_eq!((entry.target.parent_id, entry.target.name.as_str()), (CLONE, "a.txt"));

        let (entry, _scope) = share_scope::resolve_named_entry(
            &state,
            &axum::http::HeaderMap::new(),
            root,
            1000,
            None,
            Some(&"sub/c.txt".to_string()),
        )
        .unwrap();
        assert_eq!(entry.parent.as_ref().map(|parent| parent.id), Some(SUB));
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
        state
            .metadata
            .create_share(Share {
                token: TOKEN.to_string(),
                inode_id: Some(share_root),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: uid,
                allow_write: false,
                allow_photo_mode: false,
                photo_album_id: None,
            })
            .unwrap();
        state
    }

    fn inode(state: &Arc<ApiState>, ino: u64) -> Arc<crate::common::inode::Inode> {
        Arc::new((*state.metadata.get_inode(ino).unwrap().unwrap()).clone())
    }

    fn shown(state: &Arc<ApiState>, root: u64, ino: u64) -> Result<String, StatusCode> {
        share_relative_path(state, &inode(state, root), &inode(state, ino)).map_err(|e| e.0)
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

    /// The AI report names the shown path, for a request by path and by uuid.
    #[test]
    fn the_report_names_the_path_inside_the_share() {
        let state = seed(SHARED);
        for (key, value) in [("path", "report.pdf"), ("uuid", "uuid-60")] {
            let query = std::collections::HashMap::from([(key.to_string(), value.to_string())]);
            let (uuid, path) =
                resolve_public_share_report_target(&state, TOKEN, &axum::http::HeaderMap::new(), &query).unwrap();
            assert_eq!((uuid.as_str(), path.as_str()), ("uuid-60", "/report.pdf"), "{key}");
        }
    }

    /// The selection ZIP's entries are named by the path inside the share.
    #[test]
    fn the_selection_zip_names_entries_inside_the_share() {
        let state = seed(SHARED);
        let rel = shown(&state, SHARED, LINKED).unwrap();
        let entries = crate::api::files::collect_zip_entries(&state, &[(LINKED, Some(rel))], 1000).unwrap();
        assert_eq!(entries, vec![("report.pdf".to_string(), "uuid-60".to_string())]);
        assert!(entries.iter().all(|(name, _)| !name.contains("a-archive")));
    }

    /// A hard-linked file is a base by the folder of its first name, which
    /// the uuid check holds to the share; the walk starts there, and the
    /// archive that holds its other names is out of reach.
    #[test]
    fn a_reference_from_a_hard_linked_file_stays_in_the_share() {
        let state = seed(SHARED);
        let root = inode(&state, SHARED);
        let from_deep = |reference: &str| {
            resolve_shared_relative(&state, root.clone(), "uuid-61", reference, 1000)
                .map(|inode| inode.id)
                .map_err(|e| e.0)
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
        let sub = inode(&state, SUB);
        let got = resolve_shared_relative(&state, sub.clone(), "uuid-61", "../mine.txt", 1000);
        assert_eq!(got.err().map(|e| e.0), Some(StatusCode::NOT_FOUND));
        let got = resolve_shared_relative(&state, sub, "uuid-61", "deep.txt", 1000).unwrap();
        assert_eq!(got.id, DEEP);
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
            .metadata
            .create_directory(ROOT_INODE, "shared", 1000, 1000, 0o755, Acl::default())
            .unwrap()
            .id;
        state
            .metadata
            .create_share(Share {
                token: TOKEN.to_string(),
                inode_id: Some(shared),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: true,
                allow_photo_mode: false,
                photo_album_id: None,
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

        // The audit rows are written by their own thread.
        let mut actions = Vec::new();
        for _ in 0..100 {
            let rows = state.metadata.get_audit_logs(50, None, Some(1000)).unwrap();
            actions = rows
                .iter()
                .filter(|row| row.detail.as_deref().is_some_and(|detail| detail.contains(TOKEN)))
                .map(|row| row.action.clone())
                .collect::<Vec<_>>();
            if actions.len() >= 3 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        actions.sort();
        assert_eq!(actions, ["Delete (Share)", "Mkdir (Share)", "Rename (Share)"]);
        let _ = std::fs::remove_dir_all(&pool);
    }
}

/// security-review-2026-10-12.md SE-35: the body of an upload takes as long as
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
                .metadata
                .create_directory(parent, name, OWNER, OWNER, 0o755, Acl::default())
                .unwrap()
                .id
        };
        let shared = make_dir(ROOT_INODE, "shared");
        let sub = make_dir(shared, "sub");
        state
            .metadata
            .create_share(Share {
                token: TOKEN.to_string(),
                inode_id: Some(shared),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: OWNER,
                allow_write: true,
                allow_photo_mode: false,
                photo_album_id: None,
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
            state.metadata.delete_share(TOKEN).unwrap();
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
            .metadata
            .import_file(sub, "doc.txt", &source, OWNER, OWNER, 0o644, Acl::default(), None)
            .unwrap();
        let status = upload_with(&state, "sub", true, |state| {
            state.metadata.delete_share(TOKEN).unwrap();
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
            state.metadata.delete_share(TOKEN).unwrap();
            state
                .metadata
                .create_share(Share {
                    token: TOKEN.to_string(),
                    inode_id: Some(shared),
                    password_hash: None,
                    expires_at: Some(1),
                    created_at: 0,
                    created_by: OWNER,
                    allow_write: true,
                    allow_photo_mode: false,
                    photo_album_id: None,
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
                .metadata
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

/// security-review-2026-10-12.md SE-68: the heavy-read gate counts a share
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
        state
            .metadata
            .create_share(Share {
                token: TOKEN.to_string(),
                inode_id: Some(crate::common::metadata::ROOT_INODE),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: false,
                photo_album_id: None,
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

/// security-review-2026-10-12.md SE-69: the share's similarity-group list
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
        state
            .metadata
            .create_share(Share {
                token: token.to_string(),
                inode_id: Some(crate::common::metadata::ROOT_INODE),
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: true,
                photo_album_id: None,
            })
            .unwrap();
        state
    }

    async fn list(state: &Arc<ApiState>, token: &str) -> StatusCode {
        match list_public_photo_similarity_groups(
            State(state.clone()),
            Path(token.to_string()),
            axum::http::HeaderMap::new(),
            Query(crate::api::photos::SimilarityQuery { status: None, limit: Some(200), offset: None }),
        )
        .await
        {
            Ok(response) => response.into_response().status(),
            Err((status, _)) => status,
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

    /// The listings of a share that page through its photos with `fill_page`
    /// run inside `share_heavy_read` (the next one added to this file is checked too).
    #[test]
    fn every_share_listing_that_pages_the_photos_runs_in_the_gate() {
        let source = include_str!("shares.rs");
        // Up to the first test module, not the first `#[cfg(test)]`: a
        // `cfg(test)` item sits in the middle of the file (security-review-
        // 2026-10-12.md SE-69). Only this file is checked.
        let source = &source[..source.find("#[cfg(test)]\nmod ").unwrap_or(source.len())];
        let mut starts: Vec<usize> = source
            .match_indices("\npub async fn ")
            .chain(source.match_indices("\nasync fn "))
            .chain(source.match_indices("\nfn "))
            .map(|(at, _)| at)
            .collect();
        starts.sort_unstable();
        let mut checked = 0;
        for (index, &start) in starts.iter().enumerate() {
            let end = starts.get(index + 1).copied().unwrap_or(source.len());
            let body = &source[start..end];
            if body.contains("photos::fill_page(") {
                checked += 1;
                let name = body.trim_start().lines().next().unwrap_or_default();
                assert!(body.contains("share_heavy_read("), "{name} pages a share's photos outside the gate");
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
            inode_id: Some(2),
            password_hash,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: false,
            photo_album_id: None,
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
        state.metadata.create_share(share(locked, Some(hash.clone()))).unwrap();
        state.metadata.create_share(share(open, None)).unwrap();
        let cookie = format!("share_{locked}={}", crate::common::util::sign_access_token(locked, &hash));

        let cache = axum::http::header::CACHE_CONTROL;
        let vary = axum::http::header::VARY;
        let uris = vec![
            format!("/api/v1/public/shares/{locked}/info"),
            format!("/api/v1/public/shares/{locked}/wopi-token"),
            format!("/api/v1/public/shares/{locked}/content"),
            format!("/api/v1/public/shares/{locked}/download"),
            format!("/api/v1/public/shares/{locked}/metadata"),
            format!("/api/v1/public/shares/{locked}/thumbnail"),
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
    }
}
