//! The share's public page: the /share HTML, its info, the password check,
//! a folder's children, and the middleware every public route goes through.

use super::*;

pub(super) fn request_origin(headers: &axum::http::HeaderMap) -> String {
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

pub(super) fn absolute_url(origin: &str, path: &str) -> String {
    if path.starts_with("http://") || path.starts_with("https://") {
        return path.to_string();
    }

    format!("{}{}", origin.trim_end_matches('/'), path)
}

pub(super) fn share_kind_label(info: &PublicShareInfo, language: crate::common::language::Language) -> &'static str {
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

pub(super) fn share_description(info: &PublicShareInfo, language: crate::common::language::Language) -> String {
    let name = info.name.trim();
    let label = share_kind_label(info, language);
    if name.is_empty() {
        label.to_string()
    } else {
        format!("{label}: {name}")
    }
}

pub(super) fn share_title(info: &PublicShareInfo, instance_name: &str, language: crate::common::language::Language) -> String {
    let name = info.name.trim();
    let instance = instance_name.trim();
    match (!name.is_empty(), !instance.is_empty()) {
        (true, true) => format!("{name} | {instance}"),
        (true, false) => name.to_string(),
        (false, true) => instance.to_string(),
        (false, false) => crate::api::page_text::page_text(language).share.to_string(),
    }
}

pub(super) fn share_og_image_url(origin: &str, info: &PublicShareInfo) -> String {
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

pub(super) fn replace_first_title_tag(html: &str, title: &str) -> String {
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

pub(super) fn inject_into_head(html: &str, injection: &str) -> String {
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

pub(super) fn apply_html_lang(html: &str, language: crate::common::language::Language) -> String {
    let lang = language.tag();
    if html.contains("<html lang=") {
        return html.to_string();
    }

    html.replacen("<html>", &format!("<html lang=\"{lang}\">"), 1)
}

pub(super) fn build_share_page_html(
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
    const POLICIES: &str = include_str!("../../../../../deploy/content-security-policies.env");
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
pub(super) fn load_frontend_index_html() -> Result<String, std::io::Error> {
    let site = crate::common::env::env_path("FS_FRONTEND_SITE_DIR").ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::NotFound, "FS_FRONTEND_SITE_DIR is not set")
    })?;
    std::fs::read_to_string(site.join("index.html"))
}

/// What a share's page says of what it opens on.
pub(super) fn build_public_share_info(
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
pub(super) fn public_share_info_for_request(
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

pub(super) fn redact_public_share_info(info: PublicShareInfo) -> PublicShareInfo {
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
pub(super) async fn refuse_cross_site_share_change(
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
