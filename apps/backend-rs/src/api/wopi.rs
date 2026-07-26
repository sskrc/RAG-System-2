use crate::api::util::{check_visible, check_writable};
use crate::api::ApiState;
use axum::body::Body;
use axum::{
    body::Bytes,
    extract::Json as AxumJson,
    extract::{Path, Query, State},
    http::StatusCode,
    response::IntoResponse,
    Json,
};
use jsonwebtoken::{decode, encode, Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio_util::io::ReaderStream;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "PascalCase")]
pub struct CheckFileInfoResponse {
    pub base_file_name: String,
    pub owner_id: String,
    pub size: u64,
    pub user_id: String,
    pub version: String,
    pub user_can_write: bool,
    pub read_only: bool,
    pub supports_update: bool,
    pub supports_locks: bool,
    pub user_can_not_write_relative: bool,
    pub user_friendly_name: String,
}

#[derive(Deserialize)]
pub struct WopiQuery {
    pub access_token: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
struct WopiClaims {
    sub: String,
    uuid: String,
    exp: usize,
}

#[derive(Serialize)]
pub struct WopiTokenResponse {
    pub access_token: String,
    pub expires_at: usize,
}

/// Fixed internal URL Collabora uses to reach the WOPI endpoints, e.g.
/// `http://host.docker.internal:28080`. When set, WOPISrc no longer depends
/// on the public host name the app happens to be served under.
fn wopi_callback_base() -> Option<String> {
    std::env::var("FS_WOPI_CALLBACK_URL")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty())
}

/// Public endpoint: returns the WOPISrc the frontend should hand to
/// Collabora for the given file identifier (a file UUID or `share_<token>`),
/// or null when no internal callback URL is configured (the frontend then
/// falls back to its own origin). The identifier is only ever used to build
/// a URL string; access control happens on the WOPI endpoints themselves.
pub async fn get_wopi_src(Path(identifier): Path<String>) -> impl IntoResponse {
    let valid = !identifier.is_empty()
        && identifier
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'));
    if !valid {
        return (StatusCode::BAD_REQUEST, "Invalid file identifier").into_response();
    }
    let wopi_src =
        wopi_callback_base().map(|base| format!("{}/api/wopi/files/{}", base, identifier));
    Json(serde_json::json!({ "wopi_src": wopi_src })).into_response()
}

fn unix_timestamp_secs() -> usize {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as usize
}

fn validate_wopi_token(
    state: &ApiState,
    token: Option<&str>,
    expected_uuid: &str,
) -> Result<u32, (StatusCode, String)> {
    let token = token
        .filter(|t| !t.trim().is_empty())
        .ok_or((StatusCode::UNAUTHORIZED, "Missing WOPI token".to_string()))?;
    let mut validation = Validation::new(Algorithm::HS256);
    validation.validate_exp = true;
    let data = decode::<WopiClaims>(
        token,
        &DecodingKey::from_secret(state.wopi_token_secret.as_bytes()),
        &validation,
    )
    .map_err(|_| (StatusCode::UNAUTHORIZED, "Invalid WOPI token".to_string()))?;
    if data.claims.uuid != expected_uuid {
        return Err((
            StatusCode::FORBIDDEN,
            "WOPI token UUID mismatch".to_string(),
        ));
    }
    data.claims.sub.parse::<u32>().map_err(|_| {
        (
            StatusCode::UNAUTHORIZED,
            "Invalid WOPI token subject".to_string(),
        )
    })
}

pub async fn issue_wopi_token(
    headers: axum::http::HeaderMap,
    Path(uuid): Path<String>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    let uid = crate::api::util::extract_uid(&headers);
    let inode = match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(inode)) => inode,
        Ok(None) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if !check_visible(&state, &inode, uid) {
        return (StatusCode::FORBIDDEN, "Access denied").into_response();
    }

    let expires_at = unix_timestamp_secs() + 10 * 60;
    let claims = WopiClaims {
        sub: uid.to_string(),
        uuid,
        exp: expires_at,
    };
    let token = match encode(
        &Header::new(Algorithm::HS256),
        &claims,
        &EncodingKey::from_secret(state.wopi_token_secret.as_bytes()),
    ) {
        Ok(token) => token,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    AxumJson(WopiTokenResponse {
        access_token: token,
        expires_at,
    })
    .into_response()
}

pub async fn check_file_info(
    Path(uuid): Path<String>,
    Query(query): Query<WopiQuery>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    println!("WOPI: CheckFileInfo for {}", uuid);

    let (_target_uuid, inode, is_share) = if uuid.starts_with("share_") {
        let token = &uuid[6..];
        let headers = axum::http::HeaderMap::new(); // Dummy headers for now, might need real ones for cookies
        match crate::api::shares::verify_and_get_inode_uuid(&state, token, &headers, None).await {
            Ok((u, i)) => (u, i, true),
            Err((status, msg)) => {
                println!(
                    "WOPI: Share validation failed for {}: {} ({})",
                    token, msg, status
                );
                return (status, msg).into_response();
            }
        }
    } else {
        // Standard user access
        let uid = match validate_wopi_token(&state, query.access_token.as_deref(), &uuid) {
            Ok(uid) => uid,
            Err((status, msg)) => return (status, msg).into_response(),
        };

        let inode = match state.metadata.get_inode_by_uuid(&uuid) {
            Ok(Some(i)) => i,
            Ok(None) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        };

        if !check_visible(&state, &inode, uid) {
            println!("WOPI: CheckFileInfo access denied for user {}", uid);
            return (StatusCode::FORBIDDEN, "Access denied").into_response();
        }
        (uuid.clone(), (*inode).clone(), false)
    };

    let uid = if is_share {
        1000
    } else {
        match validate_wopi_token(&state, query.access_token.as_deref(), &uuid) {
            Ok(uid) => uid,
            Err((status, msg)) => return (status, msg).into_response(),
        }
    };

    let can_write = if is_share {
        false
    } else {
        check_writable(&state, &inode, uid)
    };
    let version = inode
        .mtime
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .to_string();

    let user_friendly_name = if is_share {
        "Guest User".to_string()
    } else {
        users::get_user_by_uid(uid)
            .map(|u| u.name().to_string_lossy().into_owned())
            .unwrap_or_else(|| format!("User {}", uid))
    };

    let response = CheckFileInfoResponse {
        base_file_name: inode.name.clone(),
        owner_id: inode.owner_uid.to_string(),
        size: inode.size,
        user_id: uid.to_string(),
        version,
        user_can_write: can_write,
        read_only: !can_write,
        supports_update: !is_share,
        supports_locks: false,
        user_can_not_write_relative: true,
        user_friendly_name,
    };

    println!(
        "WOPI: CheckFileInfo success for {} (user: {})",
        response.base_file_name, uid
    );
    (StatusCode::OK, Json(response)).into_response()
}

pub async fn get_file(
    Path(uuid): Path<String>,
    Query(query): Query<WopiQuery>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    println!("WOPI: GetFile for {}", uuid);

    let (target_uuid, inode) = if uuid.starts_with("share_") {
        let token = &uuid[6..];
        match crate::api::shares::verify_and_get_inode_uuid(
            &state,
            token,
            &axum::http::HeaderMap::new(),
            None,
        )
        .await
        {
            Ok((u, i)) => (u, i),
            Err((status, msg)) => return (status, msg).into_response(),
        }
    } else {
        let uid = match validate_wopi_token(&state, query.access_token.as_deref(), &uuid) {
            Ok(uid) => uid,
            Err((status, msg)) => return (status, msg).into_response(),
        };

        let inode = match state.metadata.get_inode_by_uuid(&uuid) {
            Ok(Some(i)) => i,
            Ok(None) => return (StatusCode::NOT_FOUND, "File not found").into_response(),
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        };

        if !check_visible(&state, &inode, uid) {
            return (StatusCode::FORBIDDEN, "Access denied").into_response();
        }
        (uuid.clone(), (*inode).clone())
    };

    let read_path = state
        .storage
        .get_read_path(&target_uuid)
        .or_else(|| state.metadata.get_local_path(inode.id));

    let Some(read_path) = read_path else {
        return (StatusCode::NOT_FOUND, "Physical file not found").into_response();
    };

    match tokio::fs::File::open(&read_path).await {
        Ok(file) => {
            let stream = ReaderStream::new(file);
            let body = Body::from_stream(stream);
            println!(
                "WOPI: GetFile streaming {} ({} bytes)",
                inode.name, inode.size
            );
            (
                StatusCode::OK,
                [("Content-Type", "application/octet-stream")],
                body,
            )
                .into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn put_file(
    Path(uuid): Path<String>,
    Query(query): Query<WopiQuery>,
    State(state): State<Arc<ApiState>>,
    body: Bytes,
) -> impl IntoResponse {
    println!("WOPI: PutFile for {} ({} bytes)", uuid, body.len());

    if uuid.starts_with("share_") {
        println!("WOPI: PutFile denied for share token {}", uuid);
        return StatusCode::FORBIDDEN.into_response();
    }

    let uid = match validate_wopi_token(&state, query.access_token.as_deref(), &uuid) {
        Ok(uid) => uid,
        Err((status, msg)) => return (status, msg).into_response(),
    };

    match state.metadata.get_inode_by_uuid(&uuid) {
        Ok(Some(inode)) => {
            if !check_writable(&state, &inode, uid) {
                return (StatusCode::FORBIDDEN, "Write access denied").into_response();
            }

            let updated = match state.metadata.replace_file_contents(inode.id, &body) {
                Ok(updated) => updated,
                Err(e) => {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("Failed to replace file contents: {}", e),
                    )
                        .into_response();
                }
            };

            let _ = state
                .editor_collab
                .sync_from_disk(&state, &uuid, "save")
                .await;

            let _ = state
                .event_tx
                .send(crate::common::event::FsEvent::FileModified {
                    ino: updated.id,
                    parent_ino: updated.parent_id,
                });

            if state.ai_processing_enabled {
                let index_state = state.clone();
                let index_uuid = uuid.clone();
                let index_filename = updated.name.clone();
                let index_ino = updated.id;
                tokio::spawn(async move {
                    let full_path =
                        crate::util::get_full_path(index_state.metadata.as_ref(), index_ino)
                            .unwrap_or_else(|_| index_filename.clone());
                    let task = crate::task_queue::Task {
                        id: uuid::Uuid::new_v4().to_string(),
                        task_type: "rag_index".to_string(),
                        payload: serde_json::json!({
                            "uuid": index_uuid,
                            "filename": index_filename,
                            "path": full_path
                        }),
                    };
                    if let Err(e) = index_state.task_queue.enqueue(&task).await {
                        crate::api::util::log_api_error(
                            index_ino,
                            None,
                            Some(&full_path),
                            &format!("AI_index: Failed to enqueue rag_index task: {}", e),
                        );
                    }
                });
            }

            println!("WOPI: PutFile success for {}", updated.name);

            StatusCode::OK.into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "File not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}
