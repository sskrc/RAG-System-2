use axum::{
    extract::{OriginalUri, Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::{delete, get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

use crate::api::util::{check_visible, extract_uid};
use crate::api::ApiState;
use crate::common::metadata::PublishedPage;
use axum_extra::extract::cookie::{Cookie, SameSite};

/// CSP for published HTML/SVG documents: sandboxed (opaque origin) but with
/// scripts, forms, popups and downloads allowed so ordinary static sites work.
const PUBLISHED_PAGE_CSP: &str =
    "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads";

/// Every 200 that serves a published page's bytes (single file, directory
/// index, generated listing) starts here. Published HTML is untrusted user
/// content on the app's own origin: scripts may run so interactive pages keep
/// working, but without `allow-same-origin` the document gets an opaque origin
/// and cannot read the viewer's cookies or make credentialed same-origin API
/// calls on their behalf.
fn published_file_builder(content_type: &str) -> axum::http::response::Builder {
    crate::api::files::guard_user_content_with(
        axum::response::Response::builder()
            .status(StatusCode::OK)
            .header(axum::http::header::CONTENT_TYPE, content_type),
        content_type,
        PUBLISHED_PAGE_CSP,
    )
}

fn publishing_enabled(state: &Arc<ApiState>) -> bool {
    state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|c| c.allow_publishing)
        .unwrap_or(true)
}

pub fn public_router() -> Router<Arc<ApiState>> {
    Router::new().route("/pages/*path", get(serve_page)).route(
        "/api/v1/public/pages/:slug/verify",
        post(verify_public_page),
    )
}

pub fn internal_router() -> Router<Arc<ApiState>> {
    Router::new()
        .route("/api/v1/internal/pages", post(publish_page).get(list_pages))
        .route("/api/v1/internal/pages/:slug", delete(unpublish_page))
}

#[derive(Deserialize)]
pub struct PublishRequest {
    pub slug: String,
    pub inode_id: u64,
    pub is_dir: Option<bool>,
    pub password: Option<String>,
    pub expires_in_seconds: Option<u64>,
}

#[derive(Serialize)]
pub struct PublishResponse {
    pub slug: String,
    pub inode_id: u64,
    pub is_dir: bool,
    pub has_password: bool,
    pub expires_at: Option<u64>,
}

#[derive(Serialize)]
pub struct PageListItem {
    pub slug: String,
    pub inode_id: u64,
    pub is_dir: bool,
    pub owner_uid: u32,
    pub has_password: bool,
    pub expires_at: Option<u64>,
}

pub async fn publish_page(
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
    Json(payload): Json<PublishRequest>,
) -> impl IntoResponse {
    if !publishing_enabled(&state) {
        return (
            StatusCode::FORBIDDEN,
            "Publishing is disabled by administrator",
        )
            .into_response();
    }

    let uid = extract_uid(&headers);

    if payload.slug.trim().is_empty() || payload.slug.contains(' ') || payload.slug.contains('/') {
        return (StatusCode::BAD_REQUEST, "Invalid slug").into_response();
    }

    let inode = match state.metadata.get_inode(payload.inode_id) {
        Ok(Some(i)) => i,
        Ok(None) => return (StatusCode::NOT_FOUND, "Target inode not found").into_response(),
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to load target inode: {}", e),
            )
                .into_response()
        }
    };

    if !check_visible(&state, &inode, uid) {
        return (StatusCode::FORBIDDEN, "Read permission required").into_response();
    }

    let normalized_slug = payload.slug.trim().to_string();
    match state.metadata.get_page(&normalized_slug) {
        Ok(Some(existing)) if existing.inode_id != payload.inode_id => {
            return (
                StatusCode::CONFLICT,
                format!(
                    "Slug '{}' is already used by another file or directory",
                    normalized_slug
                ),
            )
                .into_response()
        }
        Ok(_) => {}
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to check existing publish mapping: {}", e),
            )
                .into_response()
        }
    }

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let expires_at = payload.expires_in_seconds.map(|secs| now + secs);
    let password_hash = payload.password.as_ref().and_then(|p| {
        let trimmed = p.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(crate::common::util::hash_password(trimmed))
        }
    });

    let is_dir = inode.kind == crate::common::inode::FileKind::Directory;
    let page = PublishedPage {
        slug: normalized_slug.clone(),
        inode_id: payload.inode_id,
        is_dir,
        owner_uid: uid,
        password_hash: password_hash.clone(),
        expires_at,
    };

    if let Err(e) = state.metadata.upsert_page(page) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to save publish mapping: {}", e),
        )
            .into_response();
    }

    (
        StatusCode::OK,
        Json(PublishResponse {
            slug: normalized_slug,
            inode_id: payload.inode_id,
            is_dir,
            has_password: password_hash.is_some(),
            expires_at,
        }),
    )
        .into_response()
}

pub async fn unpublish_page(
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
    Path(slug): Path<String>,
) -> impl IntoResponse {
    if !publishing_enabled(&state) {
        return (
            StatusCode::FORBIDDEN,
            "Publishing is disabled by administrator",
        )
            .into_response();
    }

    let uid = extract_uid(&headers);
    let is_admin = state.is_admin_uid(uid);

    if !is_admin {
        let page = match state.metadata.get_page(&slug) {
            Ok(Some(p)) => p,
            Ok(None) => return (StatusCode::NOT_FOUND, "Not found").into_response(),
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed to load publish mapping: {}", e),
                )
                    .into_response()
            }
        };
        if page.owner_uid != uid {
            return (
                StatusCode::FORBIDDEN,
                "Not allowed to unpublish this mapping",
            )
                .into_response();
        }
    }

    if let Err(e) = state.metadata.delete_page(&slug) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to delete publish mapping: {}", e),
        )
            .into_response();
    }

    (StatusCode::OK, "Unpublished").into_response()
}

#[derive(Deserialize)]
pub struct ListQuery {
    pub inode_id: Option<u64>,
}

pub async fn list_pages(
    State(state): State<Arc<ApiState>>,
    Query(q): Query<ListQuery>,
) -> impl IntoResponse {
    if !publishing_enabled(&state) {
        return Json(Vec::<PageListItem>::new()).into_response();
    }

    match state.metadata.list_pages() {
        Ok(mut list) => {
            if let Some(target) = q.inode_id {
                list.retain(|p| p.inode_id == target);
            }
            let safe_list: Vec<PageListItem> = list
                .into_iter()
                .map(|p| PageListItem {
                    slug: p.slug,
                    inode_id: p.inode_id,
                    is_dir: p.is_dir,
                    owner_uid: p.owner_uid,
                    has_password: p.password_hash.is_some(),
                    expires_at: p.expires_at,
                })
                .collect();
            Json(safe_list).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to load list: {}", e),
        )
            .into_response(),
    }
}

pub async fn serve_page(
    State(state): State<Arc<ApiState>>,
    headers: HeaderMap,
    OriginalUri(orig): OriginalUri,
    Path(path): Path<String>,
) -> impl IntoResponse {
    if !publishing_enabled(&state) {
        return StatusCode::NOT_FOUND.into_response();
    }

    let mut parts = path.split('/').filter(|s| !s.is_empty());
    let slug = if let Some(s) = parts.next() {
        s
    } else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let remaining: Vec<String> = parts.map(|s| s.to_string()).collect();

    let page = match state.metadata.get_page(slug) {
        Ok(Some(p)) => p,
        _ => return StatusCode::NOT_FOUND.into_response(),
    };

    if let Err((status, msg)) = ensure_page_authorized(&page, slug, &headers) {
        if status == StatusCode::UNAUTHORIZED {
            let default_language = state
                .config_store
                .load()
                .ok()
                .flatten()
                .and_then(|c| c.default_language)
                .unwrap_or_else(|| "ja".to_string());
            let html = build_page_password_html(slug, &orig.path().to_string(), &default_language);
            return axum::response::Response::builder()
                .status(StatusCode::UNAUTHORIZED)
                .header(axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8")
                .body(axum::body::Body::from(html))
                .unwrap();
        }
        return (status, msg).into_response();
    }

    // Resolve inode
    let mut current_inode = match state.metadata.get_inode(page.inode_id) {
        Ok(Some(i)) => i,
        _ => return StatusCode::NOT_FOUND.into_response(),
    };

    // Traverse path if directory publish
    if page.is_dir {
        for segment in remaining.iter() {
            let next = match state.metadata.lookup(current_inode.id, segment) {
                Ok(Some(child_id)) => match state.metadata.get_inode(child_id) {
                    Ok(Some(child)) => child,
                    _ => return StatusCode::NOT_FOUND.into_response(),
                },
                _ => return StatusCode::NOT_FOUND.into_response(),
            };
            current_inode = next;
        }
    } else if !remaining.is_empty() {
        return StatusCode::NOT_FOUND.into_response();
    }

    // Directory handling: redirect to trailing slash for relative asset resolution
    if page.is_dir && remaining.is_empty() && !orig.path().ends_with('/') {
        let location = format!("/pages/{}/", slug);
        return axum::response::Response::builder()
            .status(StatusCode::PERMANENT_REDIRECT)
            .header(axum::http::header::LOCATION, location)
            .body(axum::body::Body::empty())
            .unwrap();
    }

    // Directory handling: serve index.html/htm if present, otherwise directory listing
    if current_inode.kind == crate::common::inode::FileKind::Directory {
        // Try index files
        let index_candidates = ["index.html", "index.htm", "index.xhtml"];
        for name in index_candidates.iter() {
            if let Ok(Some(child_ino)) = state.metadata.lookup(current_inode.id, name) {
                if let Ok(Some(child)) = state.metadata.get_inode(child_ino) {
                    if let Some(uuid) = &child.file_uuid {
                        if let Some(path) = state.storage.get_read_path(uuid) {
                            let mime =
                                crate::common::media_types::content_type_for_name(&child.name);
                            match tokio::fs::read(path).await {
                                Ok(bytes) => {
                                    // `/pages/<slug>/` lands here (the redirect above
                                    // sends every directory page to it), so the index
                                    // needs the same sandbox as the single-file path.
                                    return published_file_builder(&mime)
                                        .body(axum::body::Body::from(bytes))
                                        .unwrap()
                                }
                                Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
                            }
                        }
                    }
                }
            }
        }

        // Directory listing
        let mut entries: Vec<(String, bool)> = state
            .metadata
            .get_children_metadata(current_inode.id)
            .unwrap_or_default()
            .into_iter()
            .map(|child| {
                (
                    child.name.clone(),
                    child.kind == crate::common::inode::FileKind::Directory,
                )
            })
            .collect();
        entries.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()));

        let path_prefix = if remaining.is_empty() {
            format!("/pages/{}", slug)
        } else {
            format!("/pages/{}/{}", slug, remaining.join("/"))
        };

        let escape = |s: &str| {
            s.replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;")
                .replace('"', "&quot;")
        };

        let mut html = String::new();
        html.push_str("<!doctype html><html><head><meta charset=\"utf-8\"><title>Index of ");
        html.push_str(&escape(&path_prefix));
        html.push_str("</title><style>body{font-family:Inter,system-ui,sans-serif;background:#0f1115;color:#e5e7eb;margin:0;padding:24px;} a{color:#60a5fa;text-decoration:none;} table{width:100%;border-collapse:collapse;} th,td{padding:8px 6px;border-bottom:1px solid rgba(255,255,255,0.05);} tr:hover td{background:rgba(255,255,255,0.02);} .dir{color:#a5b4fc}</style></head><body>");
        html.push_str("<h2>Index of ");
        html.push_str(&escape(&path_prefix));
        html.push_str("</h2><table><thead><tr><th>Name</th><th>Type</th></tr></thead><tbody>");
        for (name, is_dir) in entries {
            let href = if remaining.is_empty() {
                format!("/pages/{}/{}", slug, name)
            } else {
                format!("/pages/{}/{}/{}", slug, remaining.join("/"), name)
            };
            html.push_str("<tr><td><a href=\"");
            html.push_str(&escape(&href));
            html.push_str("\">");
            html.push_str(&escape(&name));
            html.push_str("</a></td><td>");
            html.push_str(if is_dir {
                "<span class=\"dir\">Directory</span>"
            } else {
                "File"
            });
            html.push_str("</td></tr>");
        }
        html.push_str("</tbody></table></body></html>");

        return published_file_builder("text/html; charset=utf-8")
            .body(axum::body::Body::from(html))
            .unwrap();
    }

    if let Some(uuid) = &current_inode.file_uuid {
        if let Some(path) = state.storage.get_read_path(uuid) {
            let mime =
                crate::common::media_types::content_type_for_name(&current_inode.name);
            match tokio::fs::read(path).await {
                Ok(bytes) => {
                    return published_file_builder(&mime)
                        .body(axum::body::Body::from(bytes))
                        .unwrap();
                }
                Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
            }
        }
    }

    StatusCode::NOT_FOUND.into_response()
}

#[derive(Deserialize)]
pub struct VerifyPageRequest {
    pub password: Option<String>,
}

pub async fn verify_public_page(
    State(state): State<Arc<ApiState>>,
    Path(slug): Path<String>,
    headers: HeaderMap,
    Json(payload): Json<VerifyPageRequest>,
) -> impl IntoResponse {
    if !publishing_enabled(&state) {
        return (StatusCode::NOT_FOUND, "Published page not found").into_response();
    }

    let page = match state.metadata.get_page(&slug) {
        Ok(Some(p)) => p,
        Ok(None) => return (StatusCode::NOT_FOUND, "Published page not found").into_response(),
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to load publish mapping: {}", e),
            )
                .into_response()
        }
    };

    if crate::api::util::is_expired(page.expires_at) {
        return (StatusCode::GONE, "Published page has expired").into_response();
    }

    if let Some(hash) = page.password_hash {
        let (link_key, client_key) =
            crate::api::util::password_attempt_keys("page", &slug, &headers);
        if let Some(retry) = crate::api::util::password_rate_limited_for(&link_key, &client_key) {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                format!("Too many attempts. Retry in {retry}s."),
            )
                .into_response();
        }
        let provided = payload.password.unwrap_or_default();
        if !crate::common::util::verify_password(&provided, &hash) {
            crate::common::util::note_failed_password(&link_key);
            crate::common::util::note_failed_password(&client_key);
            return (StatusCode::UNAUTHORIZED, "Invalid password").into_response();
        }
        crate::common::util::clear_password_attempts(&client_key);
    }

    let cookie_name = format!("page_{}", slug);
    let cookie_val = crate::common::util::sign_access_token(&slug);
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
    response
}

fn ensure_page_authorized(
    page: &PublishedPage,
    slug: &str,
    headers: &HeaderMap,
) -> Result<(), (StatusCode, String)> {
    if crate::api::util::is_expired(page.expires_at) {
        return Err((StatusCode::GONE, "Published page has expired".to_string()));
    }

    if page.password_hash.is_some() {
        let cookie_name = format!("page_{}", slug);
        let cookies = headers
            .get(axum::http::header::COOKIE)
            .and_then(|h| h.to_str().ok())
            .unwrap_or("");

        let verified = crate::common::util::extract_cookie_value(cookies, &cookie_name)
            .map(|value| crate::common::util::verify_access_token(slug, value))
            .unwrap_or(false);

        if !verified {
            return Err((
                StatusCode::UNAUTHORIZED,
                "Password verification required".to_string(),
            ));
        }
    }

    Ok(())
}

fn build_page_password_html(slug: &str, return_path: &str, language: &str) -> String {
    let is_ja = language.to_lowercase().starts_with("ja");
    let title = if is_ja {
        "パスワードが必要です"
    } else {
        "Password Required"
    };
    let subtitle = if is_ja {
        "この公開ページは保護されています。"
    } else {
        "This published page is protected."
    };
    let placeholder = if is_ja { "パスワード" } else { "Password" };
    let unlock = if is_ja { "解除" } else { "Unlock" };
    let verify_failed = if is_ja {
        "認証に失敗しました"
    } else {
        "Verification failed"
    };
    let network_error = if is_ja {
        "ネットワークエラー"
    } else {
        "Network error"
    };

    format!(
        r#"<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Protected Page</title>
  <style>
    body {{ margin:0; font-family: Inter, system-ui, sans-serif; background:#0f1115; color:#e5e7eb; display:flex; min-height:100vh; align-items:center; justify-content:center; }}
    .card {{ width:min(92vw,420px); background:rgba(255,255,255,0.04); border:1px solid rgba(255,255,255,0.12); border-radius:14px; padding:18px; }}
    .title {{ font-size:16px; font-weight:700; margin-bottom:8px; }}
    .muted {{ color:#94a3b8; font-size:12px; margin-bottom:12px; }}
    .row {{ display:flex; gap:8px; }}
    input {{ flex:1; background:#0b0d11; color:#fff; border:1px solid rgba(255,255,255,0.16); border-radius:8px; padding:9px 10px; font-size:13px; }}
    button {{ background:#4f46e5; color:#fff; border:none; border-radius:8px; padding:9px 12px; cursor:pointer; font-size:13px; }}
    .err {{ margin-top:10px; color:#fda4af; font-size:12px; min-height:16px; }}
  </style>
</head>
<body>
  <div class="card">
    <div class="title">{title}</div>
    <div class="muted">{subtitle}</div>
    <div class="row">
      <input id="pw" type="password" placeholder="{placeholder}" />
      <button id="ok">{unlock}</button>
    </div>
    <div class="err" id="err"></div>
  </div>
  <script>
    const err = document.getElementById('err');
    const btn = document.getElementById('ok');
    const input = document.getElementById('pw');
    async function submit() {{
      err.textContent = '';
      btn.disabled = true;
      try {{
        const res = await fetch('/api/v1/public/pages/{slug}/verify', {{
          method: 'POST',
          headers: {{ 'Content-Type': 'application/json' }},
          body: JSON.stringify({{ password: input.value || '' }})
        }});
        if (!res.ok) {{
          const text = await res.text();
          err.textContent = text || '{verify_failed}';
          return;
        }}
        window.location.href = '{return_path}';
      }} catch (e) {{
        err.textContent = '{network_error}';
      }} finally {{
        btn.disabled = false;
      }}
    }}
    btn.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {{ if (e.key === 'Enter') submit(); }});
  </script>
</body>
</html>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn published_html_and_listings_get_the_page_sandbox() {
        for ct in ["text/html", "text/html; charset=utf-8", "application/xhtml+xml"] {
            let response = published_file_builder(ct).body(()).unwrap();
            assert_eq!(response.headers()["Content-Security-Policy"], PUBLISHED_PAGE_CSP);
            assert_eq!(response.headers()["X-Content-Type-Options"], "nosniff");
        }
        assert!(!PUBLISHED_PAGE_CSP.contains("allow-same-origin"));
        let css = published_file_builder("text/css").body(()).unwrap();
        assert!(css.headers().get("Content-Security-Policy").is_none());
    }
}

