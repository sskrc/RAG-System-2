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
///
/// The answer depends on the fetch metadata ([`fetched_as_app_script`]), so
/// a browser's cache must not hand a copy fetched as a page to a script tag.
///
/// It depends on the page too: a password page answers by the unlock cookie,
/// a page with an expiry by the clock, and any page by whether it is still
/// published and its owner still there. The URL names none of that, so a cache
/// in front that keys on it could keep an answer for a visitor who has no
/// cookie, or past the expiry (SE-27). A page with a password or an expiry
/// says `private, no-store` and `Vary: Cookie`; any other is
/// [`CACHE_PRIVATE_REVALIDATE`], so a cache asks again.
fn published_file_builder(content_type: &str, page: &PublishedPage) -> axum::http::response::Builder {
    let locked = page.password_hash.is_some() || page.expires_at.is_some();
    crate::api::files::guard_user_content_with(
        axum::response::Response::builder()
            .status(StatusCode::OK)
            .header(axum::http::header::CONTENT_TYPE, content_type)
            .header(
                axum::http::header::VARY,
                if locked { "Sec-Fetch-Site, Sec-Fetch-Dest, Cookie" } else { "Sec-Fetch-Site, Sec-Fetch-Dest" },
            )
            .header(
                axum::http::header::CACHE_CONTROL,
                if locked { "private, no-store" } else { crate::api::CACHE_PRIVATE_REVALIDATE },
            ),
        content_type,
        PUBLISHED_PAGE_CSP,
    )
}

/// A published file's bytes, streamed from the file - with Range - and never
/// read whole into memory. A page is public, and reading the file whole once
/// per request let anyone with the URL fill the backend's memory by asking
/// for a big file many times at once (security-review-2026-10-07.md SC-5).
async fn published_file_response(
    path: &std::path::Path,
    content_type: &str,
    headers: &HeaderMap,
    page: &PublishedPage,
) -> axum::response::Response {
    use crate::common::http::{parse_byte_range, ByteRange};
    use tokio::io::{AsyncReadExt, AsyncSeekExt};

    let Ok(mut file) = tokio::fs::File::open(path).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    // The size of the file opened, not of whatever the path names later.
    let Ok(size) = file.metadata().await.map(|meta| meta.len()) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let range = headers.get(axum::http::header::RANGE).and_then(|value| value.to_str().ok());
    match parse_byte_range(range, size) {
        ByteRange::NotSatisfiable => axum::response::Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(axum::http::header::CONTENT_RANGE, format!("bytes */{size}"))
            .body(axum::body::Body::empty())
            .unwrap(),
        ByteRange::Full => published_file_builder(content_type, page)
            .header(axum::http::header::CONTENT_LENGTH, size)
            .header(axum::http::header::ACCEPT_RANGES, "bytes")
            .body(axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(file)))
            .unwrap(),
        ByteRange::Partial { start, end } => {
            if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            }
            let length = end - start + 1;
            published_file_builder(content_type, page)
                .status(StatusCode::PARTIAL_CONTENT)
                .header(axum::http::header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"))
                .header(axum::http::header::CONTENT_LENGTH, length)
                .header(axum::http::header::ACCEPT_RANGES, "bytes")
                .body(axum::body::Body::from_stream(tokio_util::io::ReaderStream::new(file.take(length))))
                .unwrap()
        }
    }
}

/// Whether the browser is fetching a published file to run it as a script
/// or a worker of an app page: `Sec-Fetch-Site: same-origin` with a script
/// destination. `/pages` is on the app's origin, so the SPA's CSP
/// (`script-src 'self'`, `worker-src 'self'`) let a user's published `.js`
/// run as the app's own script wherever HTML could be injected
/// (security-review-2026-10-06.md SR-39). A published page's own scripts
/// still load: its document is sandboxed to an opaque origin, so its
/// requests arrive as `cross-site`. A browser that sends no fetch metadata
/// is not refused.
fn fetched_as_app_script(headers: &HeaderMap) -> bool {
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(|value| value.trim().to_ascii_lowercase())
    };
    header("sec-fetch-site").as_deref() == Some("same-origin")
        && header("sec-fetch-dest").is_some_and(|dest| {
            matches!(
                dest.as_str(),
                "script" | "worker" | "sharedworker" | "serviceworker" | "audioworklet" | "paintworklet" | "xslt"
            )
        })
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
    Router::new()
        .route("/pages/*path", get(serve_page))
        .route("/api/v1/public/pages/:slug/verify", post(verify_public_page))
        .route(PAGE_UNLOCK_SCRIPT_PATH, get(serve_page_unlock_script))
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

    // The slug is a URL path segment (`/pages/<slug>/`), part of a cookie name
    // and the DELETE route's parameter, so only characters that need no
    // escaping in any of them. `a#b` reached DELETE as `a` (another page),
    // and `?` or `%` made the page unreachable (PA-259).
    let slug_is_valid = !payload.slug.is_empty()
        && payload.slug.len() <= 128
        && payload.slug != "."
        && payload.slug != ".."
        && payload
            .slug
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    if !slug_is_valid {
        return (
            StatusCode::BAD_REQUEST,
            "Invalid slug: use letters, digits, '.', '_' and '-'",
        )
            .into_response();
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

    // Publishing hands the tree to anonymous readers, so it takes the same
    // right as creating a share link: write access to the target itself.
    // Being able to *see* it is not enough -- a directory is visible to anyone
    // with something visible below it (ROOT, other users' homes).
    match crate::api::util::write_denial(&state, &inode, uid) {
        None => {}
        Some(StatusCode::FORBIDDEN) => {
            return (StatusCode::FORBIDDEN, "Write permission required").into_response()
        }
        Some(status) => return (status, "Target inode not found").into_response(),
    }

    let normalized_slug = payload.slug.trim().to_string();
    match state.metadata.get_page(&normalized_slug) {
        // Re-publishing replaces owner, password and expiry, so only the
        // current owner (or an admin) may do it.
        Ok(Some(existing)) if existing.owner_uid != uid && !state.is_admin_uid(uid) => {
            return (
                StatusCode::CONFLICT,
                format!("Slug '{}' is already used", normalized_slug),
            )
                .into_response()
        }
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
    headers: HeaderMap,
    State(state): State<Arc<ApiState>>,
    Query(q): Query<ListQuery>,
) -> impl IntoResponse {
    if !publishing_enabled(&state) {
        return Json(Vec::<PageListItem>::new()).into_response();
    }
    let uid = extract_uid(&headers);
    let is_admin = state.is_admin_uid(uid);

    match state.metadata.list_pages() {
        Ok(mut list) => {
            if !is_admin {
                list.retain(|p| p.owner_uid == uid);
            }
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
    if fetched_as_app_script(&headers) {
        return (StatusCode::FORBIDDEN, "Published files are not scripts of this site").into_response();
    }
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
    // Served as its owner: an owner the identity provider no longer has serves
    // nothing (security-review-2026-10-10.md SD-43).
    if state.directory.account_is_gone(page.owner_uid) {
        return StatusCode::NOT_FOUND.into_response();
    }

    if let Err((status, msg)) = ensure_page_authorized(&page, slug, &headers) {
        if status == StatusCode::UNAUTHORIZED {
            let default_language = state
                .config_store
                .load()
                .ok()
                .flatten()
                .and_then(|c| c.default_language)
                .unwrap_or_else(|| "ja".to_string());
            let html = build_page_password_html(slug, &default_language);
            return axum::response::Response::builder()
                .status(StatusCode::UNAUTHORIZED)
                .header(axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8")
                .header(axum::http::header::CONTENT_SECURITY_POLICY, PAGE_PASSWORD_CSP)
                .header(axum::http::header::X_CONTENT_TYPE_OPTIONS, "nosniff")
                .header(axum::http::header::CACHE_CONTROL, "no-store")
                .body(axum::body::Body::from(html))
                .unwrap();
        }
        return (status, msg).into_response();
    }

    // Everything below is served anonymously *as the page's owner*, the way a
    // share link acts as its creator: each step, the index and the listing
    // must be visible to them, and a page whose owner lost access serves
    // nothing.
    let owner = page.owner_uid;
    let mut current_inode = match state.metadata.get_inode(page.inode_id) {
        Ok(Some(i)) if check_visible(&state, &i, owner) => i,
        _ => return StatusCode::NOT_FOUND.into_response(),
    };

    // Traverse path if directory publish
    if page.is_dir {
        for segment in remaining.iter() {
            let next = match state.metadata.lookup(current_inode.id, segment) {
                Ok(Some(child_id)) => match state.metadata.get_inode(child_id) {
                    Ok(Some(child)) if check_visible(&state, &child, owner) => child,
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
                    if !check_visible(&state, &child, owner) {
                        continue;
                    }
                    if let Some(uuid) = &child.file_uuid {
                        if let Some(path) = state.storage.get_read_path(uuid) {
                            let mime =
                                crate::common::media_types::content_type_for_name(&child.name);
                            // `/pages/<slug>/` lands here (the redirect above
                            // sends every directory page to it), so the index
                            // needs the same sandbox as the single-file path.
                            return published_file_response(&path, &mime, &headers, &page).await;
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
            .filter(|child| check_visible(&state, child, owner))
            .map(|child| {
                (
                    child.name.clone(),
                    child.kind == crate::common::inode::FileKind::Directory,
                )
            })
            .collect();
        entries.sort_by_key(|a| a.0.to_lowercase());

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

        return published_file_builder("text/html; charset=utf-8", &page)
            .body(axum::body::Body::from(html))
            .unwrap();
    }

    if let Some(uuid) = &current_inode.file_uuid {
        if let Some(path) = state.storage.get_read_path(uuid) {
            let mime =
                crate::common::media_types::content_type_for_name(&current_inode.name);
            return published_file_response(&path, &mime, &headers, &page).await;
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

    if state.directory.account_is_gone(page.owner_uid) {
        return (StatusCode::NOT_FOUND, "Published page not found").into_response();
    }
    if crate::api::util::is_expired(page.expires_at) {
        return (StatusCode::GONE, "Published page has expired").into_response();
    }

    // Someone who already holds the unlock cookie is not asked again, and
    // is not counted against the link's budgets (SD-13).
    if let Some(hash) = page.password_hash.as_deref() {
        if ensure_page_authorized(&page, &slug, &headers).is_err() {
            use crate::api::util::{check_link_password, LinkPasswordCheck};
            match check_link_password("page", &slug, &headers, hash, payload.password).await {
                LinkPasswordCheck::Right => {}
                LinkPasswordCheck::Wrong => {
                    return (StatusCode::UNAUTHORIZED, "Invalid password").into_response()
                }
                LinkPasswordCheck::Throttled(retry) => {
                    return (
                        StatusCode::TOO_MANY_REQUESTS,
                        format!("Too many attempts. Retry in {retry}s."),
                    )
                        .into_response()
                }
            }
        }
    }

    let cookie_name = format!("page_{}", slug);
    let cookie_val = crate::common::util::sign_access_token(
        &slug,
        page.password_hash.as_deref().unwrap_or(""),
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

    if let Some(password_hash) = page.password_hash.as_deref() {
        let cookie_name = format!("page_{}", slug);
        let cookies = headers
            .get(axum::http::header::COOKIE)
            .and_then(|h| h.to_str().ok())
            .unwrap_or("");

        let verified = crate::common::util::extract_cookie_value(cookies, &cookie_name)
            .map(|value| crate::common::util::verify_access_token(slug, password_hash, value))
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

/// The password screen of a protected page, served on the app's own origin
/// (it has to be: the cookie it earns is the page's). It used to carry an
/// inline script with the request's path written into a string, which a
/// crafted URL could break out of (security-review-2026-10-07.md SC-4). Now
/// nothing from the request goes into it, the script comes from this server
/// ([`PAGE_UNLOCK_SCRIPT`]) and the policy allows no other.
const PAGE_PASSWORD_CSP: &str = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; \
     connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

const PAGE_UNLOCK_SCRIPT_PATH: &str = "/api/v1/public/pages-unlock.js";

/// Reads the slug and the messages from the screen's `data-*` attributes,
/// verifies, and reloads the page it was shown for: the 401 answers the
/// requested URL itself, so reloading is how to get back to it.
const PAGE_UNLOCK_SCRIPT: &str = r#"(function () {
  var card = document.getElementById('unlock');
  var err = document.getElementById('err');
  var btn = document.getElementById('ok');
  var input = document.getElementById('pw');
  if (!card || !err || !btn || !input) return;
  var slug = card.getAttribute('data-slug') || '';
  async function submit() {
    err.textContent = '';
    btn.disabled = true;
    try {
      var res = await fetch('/api/v1/public/pages/' + encodeURIComponent(slug) + '/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: input.value || '' })
      });
      if (!res.ok) {
        var text = await res.text();
        err.textContent = text || card.getAttribute('data-verify-failed') || '';
        return;
      }
      window.location.reload();
    } catch (e) {
      err.textContent = card.getAttribute('data-network-error') || '';
    } finally {
      btn.disabled = false;
    }
  }
  btn.addEventListener('click', submit);
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter') submit(); });
})();
"#;

pub async fn serve_page_unlock_script() -> impl IntoResponse {
    (
        [
            (axum::http::header::CONTENT_TYPE, "text/javascript; charset=utf-8"),
            (axum::http::header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (axum::http::header::CACHE_CONTROL, "no-cache"),
        ],
        PAGE_UNLOCK_SCRIPT,
    )
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn build_page_password_html(slug: &str, language: &str) -> String {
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
    let slug = escape_html(slug);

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
  <script src="{PAGE_UNLOCK_SCRIPT_PATH}" defer></script>
</head>
<body>
  <div class="card" id="unlock" data-slug="{slug}" data-verify-failed="{verify_failed}" data-network-error="{network_error}">
    <div class="title">{title}</div>
    <div class="muted">{subtitle}</div>
    <div class="row">
      <input id="pw" type="password" placeholder="{placeholder}" />
      <button id="ok">{unlock}</button>
    </div>
    <div class="err" id="err"></div>
  </div>
</body>
</html>"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state, test_state_with_pool};
    use crate::common::inode::{FileKind, Permission};
    use crate::common::metadata::ROOT_INODE;

    fn as_user(uid: u32) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert("X-User-ID", uid.to_string().parse().unwrap());
        headers
    }

    /// ```text
    /// root -> alice(2, 1000) -> site(3, 1000) -> index-less
    ///      -> bob(4, 2000)   -> private(5, 2000) -> tax.pdf(6, 2000)
    ///                        -> for-alice(7, 2000, alice: Read)
    ///      -> team(8, 2000, *: Read+Write) -> bob-only(9, 2000)
    /// ```
    fn seed(state: &Arc<ApiState>) {
        for (id, parent, name, kind, uid, grant) in [
            (2u64, ROOT_INODE, "alice", FileKind::Directory, 1000u32, None),
            (3, 2, "site", FileKind::Directory, 1000, None),
            (4, ROOT_INODE, "bob", FileKind::Directory, 2000, None),
            (5, 4, "private", FileKind::Directory, 2000, None),
            (6, 5, "tax.pdf", FileKind::File, 2000, None),
            (7, 4, "for-alice", FileKind::Directory, 2000, Some(("1000", vec![Permission::Read]))),
            (8, ROOT_INODE, "team", FileKind::Directory, 2000, Some(("*", vec![Permission::Read, Permission::Write]))),
            (9, 8, "bob-only", FileKind::Directory, 2000, None),
        ] {
            let mut inode = make_inode(id, parent, name, kind, uid);
            if let Some((who, perms)) = grant {
                inode.acl.entries.insert(who.to_string(), perms);
            }
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
            // The ghost-traversal index, so ROOT and bob's home are visible
            // to alice the way they are in a running system: a folder she
            // cannot see at all is 404, not 403 (SR-54).
            state.metadata.refresh_visibility(id).unwrap();
        }
    }

    async fn publish(state: &Arc<ApiState>, uid: u32, slug: &str, ino: u64) -> StatusCode {
        publish_page(
            as_user(uid),
            State(state.clone()),
            Json(PublishRequest {
                slug: slug.to_string(),
                inode_id: ino,
                is_dir: None,
                password: None,
                expires_in_seconds: None,
            }),
        )
        .await
        .into_response()
        .status()
    }

    async fn serve(state: &Arc<ApiState>, path: &str) -> axum::response::Response {
        serve_with(state, path, HeaderMap::new()).await
    }

    async fn serve_with(state: &Arc<ApiState>, path: &str, headers: HeaderMap) -> axum::response::Response {
        serve_page(
            State(state.clone()),
            headers,
            OriginalUri(format!("/pages/{path}").parse().unwrap()),
            Path(path.to_string()),
        )
        .await
        .into_response()
    }

    async fn body_text(response: axum::response::Response) -> String {
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        String::from_utf8(bytes.to_vec()).unwrap()
    }

    #[tokio::test]
    async fn seeing_a_directory_is_not_enough_to_publish_it() {
        let state = test_state();
        seed(&state);
        // ROOT and bob's home are visible to alice only through what she can
        // see below them.
        assert_eq!(publish(&state, 1000, "everything", ROOT_INODE).await, StatusCode::FORBIDDEN);
        assert_eq!(publish(&state, 1000, "bob", 4).await, StatusCode::FORBIDDEN);
        assert_eq!(publish(&state, 1000, "shared-to-me", 7).await, StatusCode::FORBIDDEN);
        assert_eq!(publish(&state, 1000, "mine", 3).await, StatusCode::OK);
    }

    #[tokio::test]
    async fn a_slug_is_only_letters_digits_dot_underscore_and_dash() {
        let state = test_state();
        seed(&state);
        for bad in ["a#b", "a?b", "50%", "a b", "a/b", " mine", "..", ".", ""] {
            assert_eq!(publish(&state, 1000, bad, 3).await, StatusCode::BAD_REQUEST, "{bad:?}");
        }
        assert_eq!(publish(&state, 1000, "My_page-1.0", 3).await, StatusCode::OK);
    }

    #[tokio::test]
    async fn another_user_cannot_take_over_a_slug() {
        let state = test_state();
        seed(&state);
        assert_eq!(publish(&state, 2000, "team", 8).await, StatusCode::OK);
        // alice can write /team too, but re-publishing would make her the
        // owner and drop bob's password and expiry.
        assert_eq!(publish(&state, 1000, "team", 8).await, StatusCode::CONFLICT);
        assert_eq!(state.metadata.get_page("team").unwrap().unwrap().owner_uid, 2000);
        assert_eq!(publish(&state, 2000, "team", 8).await, StatusCode::OK);
    }

    #[tokio::test]
    async fn a_published_directory_serves_only_what_its_owner_can_see() {
        let state = test_state();
        seed(&state);
        // alice publishes /team; bob keeps a private folder inside it.
        assert_eq!(publish(&state, 1000, "t", 8).await, StatusCode::OK);

        let listing = serve(&state, "t/").await;
        assert_eq!(listing.status(), StatusCode::OK);
        assert!(!body_text(listing).await.contains("bob-only"));
        assert_eq!(serve(&state, "t/bob-only/").await.status(), StatusCode::NOT_FOUND);

        // Once alice loses access to the root, the page serves nothing.
        let mut team = (*state.metadata.get_inode(8).unwrap().unwrap()).clone();
        team.acl.entries.clear();
        state.metadata.save_inode(Arc::new(team)).unwrap();
        assert_eq!(serve(&state, "t/").await.status(), StatusCode::NOT_FOUND);
    }

    /// SD-43: a page whose owner the directory no longer has serves nothing,
    /// while the directory is there to say so.
    #[tokio::test]
    async fn a_page_whose_owner_has_left_the_directory_serves_nothing() {
        use crate::common::directory_accounts::ScriptedDirectory;
        let mut state = test_state();
        seed(&state);
        assert_eq!(publish(&state, 1000, "t", 8).await, StatusCode::OK);
        assert_eq!(serve(&state, "t/").await.status(), StatusCode::OK);

        Arc::get_mut(&mut state).unwrap().directory = ScriptedDirectory::of(&[2000], Some(true)).directory();
        assert_eq!(serve(&state, "t/").await.status(), StatusCode::NOT_FOUND);

        Arc::get_mut(&mut state).unwrap().directory = ScriptedDirectory::of(&[2000], Some(false)).directory();
        assert_eq!(serve(&state, "t/").await.status(), StatusCode::OK, "the directory is not answering");

        Arc::get_mut(&mut state).unwrap().directory = ScriptedDirectory::of(&[1000], Some(true)).directory();
        assert_eq!(serve(&state, "t/").await.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn the_page_list_shows_only_your_own_pages() {
        let state = test_state();
        seed(&state);
        assert_eq!(publish(&state, 1000, "a", 3).await, StatusCode::OK);
        assert_eq!(publish(&state, 2000, "b", 5).await, StatusCode::OK);
        let response = list_pages(as_user(1000), State(state.clone()), Query(ListQuery { inode_id: None }))
            .await
            .into_response();
        let text = body_text(response).await;
        assert!(text.contains("\"slug\":\"a\""));
        assert!(!text.contains("\"slug\":\"b\""));
    }

    /// security-review-2026-10-06.md SR-39: an app page cannot load a
    /// published file as its script or worker; the page's own (sandboxed,
    /// so cross-site) loads, navigations and browsers without fetch metadata
    /// are served.
    #[tokio::test]
    async fn an_app_page_cannot_load_a_published_file_as_a_script() {
        let state = test_state();
        seed(&state);
        assert_eq!(publish(&state, 1000, "t", 8).await, StatusCode::OK);
        let fetch = |site: &str, dest: &str| {
            let mut headers = HeaderMap::new();
            headers.insert("Sec-Fetch-Site", site.parse().unwrap());
            headers.insert("Sec-Fetch-Dest", dest.parse().unwrap());
            headers
        };
        for dest in ["script", "worker", "sharedworker", "serviceworker", "audioworklet", "paintworklet", "xslt"] {
            let response = serve_with(&state, "t/", fetch("same-origin", dest)).await;
            assert_eq!(response.status(), StatusCode::FORBIDDEN, "{dest}");
        }
        for (site, dest) in [("cross-site", "script"), ("same-origin", "document"), ("same-origin", "iframe"), ("none", "document")] {
            let response = serve_with(&state, "t/", fetch(site, dest)).await;
            assert_eq!(response.status(), StatusCode::OK, "{site} {dest}");
        }
        let served = serve(&state, "t/").await;
        assert_eq!(served.status(), StatusCode::OK);
        assert_eq!(served.headers()["Vary"], "Sec-Fetch-Site, Sec-Fetch-Dest");
    }

    /// security-review-2026-10-07.md SC-4: the password screen carries
    /// nothing from the request, no inline script, and a policy that runs
    /// only this server's script.
    #[tokio::test]
    async fn the_password_screen_reflects_nothing_and_runs_no_inline_script() {
        let state = test_state();
        seed(&state);
        let published = publish_page(
            as_user(1000),
            State(state.clone()),
            Json(PublishRequest {
                slug: "locked".to_string(),
                inode_id: 3,
                is_dir: None,
                password: Some("pw".to_string()),
                expires_in_seconds: None,
            }),
        )
        .await
        .into_response();
        assert_eq!(published.status(), StatusCode::OK);

        // http passes a single quote through as it is (SC-4).
        let response = serve(&state, "locked/a'b%3Cx%3E").await;
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        let csp = response.headers()["Content-Security-Policy"].to_str().unwrap().to_string();
        assert_eq!(csp, PAGE_PASSWORD_CSP);
        assert_eq!(response.headers()["X-Content-Type-Options"], "nosniff");
        let script_src = csp.split(';').map(str::trim).find(|d| d.starts_with("script-src")).unwrap();
        assert_eq!(script_src, "script-src 'self'");
        let html = body_text(response).await;
        assert!(!html.contains("a'b"), "{html}");
        assert!(!html.contains("%3Cx"), "{html}");
        // Every script element loads a file; none has a body.
        assert_eq!(html.matches("<script").count(), 1);
        assert!(html.contains(&format!(r#"<script src="{PAGE_UNLOCK_SCRIPT_PATH}" defer></script>"#)));
        assert!(html.contains(r#"data-slug="locked""#));

        let script = serve_page_unlock_script().await.into_response();
        assert_eq!(script.headers()["Content-Type"], "text/javascript; charset=utf-8");
        assert_eq!(script.headers()["X-Content-Type-Options"], "nosniff");
        assert!(body_text(script).await.contains("encodeURIComponent(slug)"));
    }

    #[test]
    fn the_password_screen_escapes_what_it_is_given() {
        let html = build_page_password_html("x\"><img>", "en");
        assert!(html.contains(r#"data-slug="x&quot;&gt;&lt;img&gt;""#));
        assert!(!html.contains("<img>"));
    }

    /// security-review-2026-10-07.md SC-5: a published file is streamed from
    /// the file, whole or by Range, with the page's sandbox.
    #[tokio::test]
    async fn a_published_file_is_streamed_with_ranges() {
        let (state, pool) = test_state_with_pool();
        seed(&state);
        let data: Vec<u8> = (0..(512 * 1024 + 7)).map(|i| (i % 253) as u8).collect();
        for (id, name, bytes) in [(20u64, "big.bin", data.as_slice()), (21, "index.html", b"<p>hi</p>".as_slice())] {
            let inode = make_inode(id, 3, name, FileKind::File, 1000);
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(3, name, id).unwrap();
            std::fs::write(pool.join(format!("uuid-{id}")), bytes).unwrap();
        }
        assert_eq!(publish(&state, 1000, "file", 20).await, StatusCode::OK);
        assert_eq!(publish(&state, 1000, "site", 3).await, StatusCode::OK);

        let whole = serve(&state, "file").await;
        assert_eq!(whole.status(), StatusCode::OK);
        assert_eq!(whole.headers()["Content-Length"], data.len().to_string());
        assert_eq!(whole.headers()["Accept-Ranges"], "bytes");
        let bytes = axum::body::to_bytes(whole.into_body(), usize::MAX).await.unwrap();
        assert_eq!(bytes.as_ref(), data.as_slice());

        let mut range = HeaderMap::new();
        range.insert("Range", "bytes=10-19".parse().unwrap());
        let part = serve_with(&state, "file", range).await;
        assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(part.headers()["Content-Range"], format!("bytes 10-19/{}", data.len()));
        let bytes = axum::body::to_bytes(part.into_body(), usize::MAX).await.unwrap();
        assert_eq!(bytes.as_ref(), &data[10..20]);

        let mut past = HeaderMap::new();
        past.insert("Range", format!("bytes={}-", data.len() + 5).parse().unwrap());
        assert_eq!(serve_with(&state, "file", past).await.status(), StatusCode::RANGE_NOT_SATISFIABLE);

        let index = serve(&state, "site/").await;
        assert_eq!(index.status(), StatusCode::OK);
        assert_eq!(index.headers()["Content-Security-Policy"], PUBLISHED_PAGE_CSP);
        assert_eq!(body_text(index).await, "<p>hi</p>");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// SE-27: what a page answers depends on its unlock cookie and its expiry,
    /// and the URL names neither. A page with a password or an expiry says
    /// `private, no-store` and `Vary: Cookie` on every answer that carries its
    /// bytes (the whole file, a range, the index, the listing); any other page
    /// still says `private, no-cache`, so a cache in front asks again and a
    /// page unpublished or its owner gone stops being served.
    #[tokio::test]
    async fn a_page_with_a_password_or_an_expiry_is_kept_out_of_caches() {
        let (state, pool) = test_state_with_pool();
        seed(&state);
        for (id, name, bytes) in [(22u64, "a.pdf", b"%PDF-1.4 secret".as_slice()), (21, "index.html", b"<p>hi</p>".as_slice())] {
            let inode = make_inode(id, 3, name, FileKind::File, 1000);
            state.metadata.save_inode(Arc::new(inode)).unwrap();
            state.metadata.link_child(3, name, id).unwrap();
            std::fs::write(pool.join(format!("uuid-{id}")), bytes).unwrap();
        }
        // A folder with no index: the generated listing.
        state.metadata.save_inode(Arc::new(make_inode(10, 2, "plain", FileKind::Directory, 1000))).unwrap();
        state.metadata.link_child(2, "plain", 10).unwrap();
        state.metadata.refresh_visibility(10).unwrap();
        let publish_as = |slug: &'static str, inode_id: u64, password: Option<&'static str>, expires: Option<u64>| {
            let state = state.clone();
            async move {
                let published = publish_page(
                    as_user(1000),
                    State(state),
                    Json(PublishRequest {
                        slug: slug.to_string(),
                        inode_id,
                        is_dir: None,
                        password: password.map(str::to_string),
                        expires_in_seconds: expires,
                    }),
                )
                .await
                .into_response();
                assert_eq!(published.status(), StatusCode::OK);
            }
        };
        publish_as("locked-pdf", 22, Some("pw"), None).await;
        publish_as("timed-pdf", 22, None, Some(3600)).await;
        publish_as("open-pdf", 22, None, None).await;
        publish_as("locked-site", 3, Some("pw"), None).await;
        publish_as("locked-list", 10, Some("pw"), None).await;
        publish_as("open-site", 3, None, None).await;

        let unlocked = |slug: &str| {
            let hash = state.metadata.get_page(slug).unwrap().unwrap().password_hash.unwrap();
            format!("page_{slug}={}", crate::common::util::sign_access_token(slug, &hash))
        };
        let with = |cookie: Option<String>, range: bool| {
            let mut headers = HeaderMap::new();
            if let Some(cookie) = cookie {
                headers.insert("Cookie", cookie.parse().unwrap());
            }
            if range {
                headers.insert("Range", "bytes=0-1".parse().unwrap());
            }
            headers
        };
        let directive = |response: &axum::response::Response| {
            response.headers().get("Cache-Control").map(|v| v.to_str().unwrap().to_string())
        };
        let varies_on_cookie = |response: &axum::response::Response| {
            response
                .headers()
                .get_all("Vary")
                .iter()
                .flat_map(|v| v.to_str().unwrap().split(','))
                .any(|name| name.trim().eq_ignore_ascii_case("cookie"))
        };

        // The password page: the whole file and a range, both unlocked.
        for range in [false, true] {
            let response = serve_with(&state, "locked-pdf", with(Some(unlocked("locked-pdf")), range)).await;
            assert_eq!(response.status(), if range { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK });
            assert_eq!(directive(&response).as_deref(), Some("private, no-store"), "range={range}");
            assert!(varies_on_cookie(&response), "range={range}");
            // The fetch metadata the answer already depends on is still named.
            let vary = response.headers().get_all("Vary").iter().map(|v| v.to_str().unwrap().to_ascii_lowercase()).collect::<Vec<_>>().join(",");
            assert!(vary.contains("sec-fetch-site") && vary.contains("sec-fetch-dest"), "{vary}");
        }
        // Its directory's index and listing too.
        let index = serve_with(&state, "locked-site/", with(Some(unlocked("locked-site")), false)).await;
        assert_eq!(index.status(), StatusCode::OK);
        assert_eq!(directive(&index).as_deref(), Some("private, no-store"));
        assert!(varies_on_cookie(&index));
        let listing = serve_with(&state, "locked-list/", with(Some(unlocked("locked-list")), false)).await;
        assert_eq!(listing.status(), StatusCode::OK);
        assert_eq!(directive(&listing).as_deref(), Some("private, no-store"));
        assert!(varies_on_cookie(&listing));

        // The page with an expiry.
        for range in [false, true] {
            let response = serve_with(&state, "timed-pdf", with(None, range)).await;
            assert_eq!(response.status(), if range { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK });
            assert_eq!(directive(&response).as_deref(), Some("private, no-store"), "range={range}");
        }

        // A page with neither is private, and asked again.
        for range in [false, true] {
            let response = serve_with(&state, "open-pdf", with(None, range)).await;
            assert_eq!(directive(&response).as_deref(), Some("private, no-cache"), "range={range}");
            assert!(!varies_on_cookie(&response));
        }
        let index = serve(&state, "open-site/").await;
        assert_eq!(directive(&index).as_deref(), Some("private, no-cache"));
        let _ = std::fs::remove_dir_all(pool);
    }

    #[test]
    fn published_html_and_listings_get_the_page_sandbox() {
        let page = PublishedPage {
            slug: "p".to_string(),
            inode_id: 1,
            is_dir: false,
            owner_uid: 1000,
            password_hash: None,
            expires_at: None,
        };
        for ct in ["text/html", "text/html; charset=utf-8", "application/xhtml+xml"] {
            let response = published_file_builder(ct, &page).body(()).unwrap();
            assert_eq!(response.headers()["Content-Security-Policy"], PUBLISHED_PAGE_CSP);
            assert_eq!(response.headers()["X-Content-Type-Options"], "nosniff");
        }
        assert!(!PUBLISHED_PAGE_CSP.contains("allow-same-origin"));
        let css = published_file_builder("text/css", &page).body(()).unwrap();
        assert!(css.headers().get("Content-Security-Policy").is_none());
    }
}

