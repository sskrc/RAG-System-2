//! What runs before the handlers: who the request is (`Principal` from the
//! session cookie, the worker tokens, or HTTP Basic for WebDAV), and the
//! defaults every answer gets (a private cache rule, WebDAV's OPTIONS). The
//! routers in `api` layer these on.

use super::*;
use crate::api::webdav_login::{mirror_verified_login, webdav_login_verified, WebdavLoginFailure};

pub(crate) async fn default_cache_control(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let mut response = next.run(req).await;
    if !response.headers().contains_key(axum::http::header::CACHE_CONTROL) {
        response.headers_mut().insert(
            axum::http::header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static(CACHE_PRIVATE_REVALIDATE),
        );
    }
    response
}

pub(crate) async fn webdav_options_middleware(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    if req.method() == axum::http::Method::OPTIONS && req.uri().path().starts_with("/dav") {
        return webdav::options_response();
    }
    next.run(req).await
}

fn parse_basic_auth(headers: &axum::http::HeaderMap) -> Option<(String, String)> {
    let auth = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())?;
    let encoded = auth.strip_prefix("Basic ")?;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    let decoded = String::from_utf8(decoded).ok()?;
    let (user, password) = decoded.split_once(':')?;
    Some((user.to_string(), password.to_string()))
}

fn unauthorized_response(path: &str) -> axum::response::Response {
    if path.starts_with("/dav") {
        axum::response::Response::builder()
            .status(axum::http::StatusCode::UNAUTHORIZED)
            .header(
                axum::http::header::WWW_AUTHENTICATE,
                "Basic realm=\"RAG-System WebDAV\"",
            )
            .body(axum::body::Body::empty())
            .unwrap()
    } else {
        AppError::from(axum::http::StatusCode::UNAUTHORIZED).into_response()
    }
}

/// The address a WebDAV login is counted against (`util::client_ip`: the
/// proxy's last hop, or the TCP peer for a request that did not come
/// through the proxy, SC-31). A handler run without the router's layer
/// falls back to the peer itself.
fn webdav_client(req: &axum::extract::Request) -> String {
    let resolved = util::client_ip(req.headers());
    if resolved != "unknown" {
        return resolved;
    }
    req.extensions()
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|info| info.0.ip().to_string())
        .unwrap_or(resolved)
}

fn webdav_throttled_response(retry_after_secs: u64) -> axum::response::Response {
    axum::response::Response::builder()
        .status(axum::http::StatusCode::TOO_MANY_REQUESTS)
        .header(axum::http::header::RETRY_AFTER, retry_after_secs.max(1).to_string())
        .body(axum::body::Body::from("Too many failed logins. Retry later."))
        .unwrap()
}

/// 403 for a request that changes something on the strength of an ambient
/// credential (the session cookie, or no-auth mode's "whoever reaches the
/// port") and did not come from this site's pages (security-review-2026-10-06.md
/// SR-87). GET, HEAD and OPTIONS change nothing. The internal tokens, WebDAV's
/// Basic and WOPI's access token are presented on purpose, so their requests
/// never get here; the public routes are outside this middleware.
fn refuse_cross_site_change(req: &axum::extract::Request) -> Option<axum::response::Response> {
    use axum::http::Method;
    if matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS)
        || util::request_is_from_this_site(req.headers())
    {
        return None;
    }
    tracing::warn!(
        source = "API",
        method = %req.method(),
        path = req.uri().path(),
        origin = ?req.headers().get(axum::http::header::ORIGIN),
        sec_fetch_site = ?req.headers().get("sec-fetch-site"),
        "refused a state-changing request from another origin"
    );
    Some(AppError::forbidden("Cross-origin request refused").into_response())
}

/// Whether the saved settings ask for authentication, failing closed, and
/// published for `is_admin_uid` (the API's and the mount's) before a
/// handler runs.
fn authentication_required(state: &ApiState) -> bool {
    // Fail closed on config-load errors: a failure to read the config must never
    // silently degrade the whole API to unauthenticated access. Only the saved
    // settings turn on the single-user no-auth mode. An empty table is not
    // "auth off": main saves the settings before serving and stops if that
    // fails, so an empty table here means they were lost, and reading it as
    // off made every request the admin (security-review-fixes-2026-10-06.md SR-47).
    let auth_enabled = match state.config_store.load() {
        Ok(Some(config)) => config.auth_enabled.unwrap_or(false),
        Ok(None) => {
            static WARN_EMPTY: std::sync::Once = std::sync::Once::new();
            WARN_EMPTY.call_once(|| {
                tracing::error!(
                    source = "API",
                    "the settings table is empty; requiring authentication"
                );
            });
            true
        }
        Err(error) => {
            tracing::error!(
                source = "API",
                %error,
                "auth config load failed; failing closed"
            );
            true
        }
    };
    // `auth_enabled` is live-patchable, so the no-auth admin grant cannot be a
    // one-shot startup read: publish the current verdict here, before any
    // branch below runs a handler, so `is_admin_uid` (API *and* FUSE) always
    // sees the state this request was routed under.
    crate::common::no_auth::set_auth_disabled(!auth_enabled);
    auth_enabled
}

/// `/api/fs`: a signed-in user's session, or, with authentication off, the
/// operator through the proxy (architecture-review-routers-2026-10-17.md,
/// AR-26). The workers' token is not taken here: the workers have their own
/// routes (`worker_middleware`).
pub async fn user_middleware(
    State(state): State<Arc<ApiState>>,
    mut req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Result<axum::response::Response, axum::response::Response> {
    if !authentication_required(&state) {
        return operator_without_authentication(req, next).await;
    }
    // Try extracting session cookie from PrivateCookieJar (encrypted)
    let jar = PrivateCookieJar::from_headers(req.headers(), state.cookie_key.clone());
    if let Some(cookie) = jar.get(auth::COOKIE_SESSION.name()) {
        // The cookie names a session row; a logout deleted it (SR-48).
        if let Some((session, mut binding)) = crate::services::sessions::resolve_session_binding(&state, cookie.value()) {
            // Mirror the session's admin claim into the process-wide set. This
            // does NOT consult the IdP: a role revoked there is only noticed
            // when the session is re-issued, which is why admin sessions have
            // the short `FS_ADMIN_SESSION_MAX_AGE_SECONDS` lifetime (see
            // `auth::admin_session_max_age_secs`). To cut every session at
            // once, bump `FS_SESSION_GENERATION` and restart.
            state.set_oidc_admin_uid(
                session.uid,
                session.oidc_admin,
                crate::services::sessions::admin_grant_until(session.issued_at),
            );
            if let Some(refused) = refuse_cross_site_change(&req) {
                return Err(refused);
            }

            req.extensions_mut().insert(principal::Principal::User(session.uid));
            // What outlives the request (a stream, the editor's socket)
            // is held to this session (SC-26).
            binding.was_admin = state.is_admin_uid(session.uid);
            req.extensions_mut().insert(binding.clone());
            let response = next.run(req).await;
            return Ok(auth::end_streams_with_session(response, state.clone(), binding));
        }
    }

    Err(unauthorized_response(req.uri().path()))
}

/// `/api/v1/worker`: a worker of this machine with the internal token, or an
/// AI node with its own token on the paths it is allowed. Caddy answers 404
/// for these routes from the public site.
pub async fn worker_middleware(
    State(state): State<Arc<ApiState>>,
    mut req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Result<axum::response::Response, axum::response::Response> {
    authentication_required(&state);
    // Internal token shortcut (for worker / trusted backend callers). The
    // token acts as the system (uid 0, `Principal::Worker`), so it is only
    // honoured from a trusted network position: not through the reverse
    // proxy, not from a public peer. A token presented from anywhere else is
    // refused outright rather than downgraded — a legitimate browser session
    // never sends this header.
    if util::internal_token_matches(req.headers(), &state) {
        let peer = req
            .extensions()
            .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
            .map(|info| info.0.ip());
        if let Err(reason) = util::internal_caller_check(req.headers(), peer) {
            tracing::warn!(
                source = "API",
                ?reason,
                method = %req.method(),
                path = req.uri().path(),
                "refused X-Internal-Token from untrusted caller"
            );
            return Err(AppError::from(axum::http::StatusCode::FORBIDDEN).into_response());
        }
        req.extensions_mut().insert(principal::Principal::Worker);
        return Ok(next.run(req).await);
    }

    // AI-node token. Same network-position requirement, but deliberately not
    // an identity: the header that would choose a uid is stripped rather than
    // defaulted, and only the allowlisted paths are reachable. A compromised
    // inference node therefore gets its own config back and nothing else.
    if util::ai_internal_token_matches(req.headers(), &state) {
        let peer = req
            .extensions()
            .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
            .map(|info| info.0.ip());
        if let Err(reason) = util::internal_caller_check(req.headers(), peer) {
            tracing::warn!(
                source = "API",
                ?reason,
                method = %req.method(),
                path = req.uri().path(),
                "refused AI X-Internal-Token from untrusted caller"
            );
            return Err(AppError::from(axum::http::StatusCode::FORBIDDEN).into_response());
        }
        let path = req.uri().path().to_string();
        if !util::ai_token_path_allowed(&path) {
            tracing::warn!(
                source = "API",
                method = %req.method(),
                path = %path,
                "refused AI X-Internal-Token outside its allowlist"
            );
            return Err(AppError::from(axum::http::StatusCode::FORBIDDEN).into_response());
        }
        // No identity: a handler that asks for the caller refuses it.
        req.extensions_mut().insert(principal::Principal::AiNode);
        return Ok(next.run(req).await);
    }

    Err(AppError::forbidden("Workers only").into_response())
}

/// `/dav`: a WebDAV login (Basic), or, with authentication off, the operator
/// through the proxy.
pub async fn dav_middleware(
    State(state): State<Arc<ApiState>>,
    mut req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Result<axum::response::Response, axum::response::Response> {
    if !authentication_required(&state) {
        return operator_without_authentication(req, next).await;
    }
    let path = req.uri().path();
    if let Some((username, password)) = parse_basic_auth(req.headers()) {
        let client = webdav_client(&req);
        let auth_result = tokio::task::spawn_blocking(move || {
            // Authentik just verified this plaintext; mirror it into
            // Samba so the same credentials keep working over SMB.
            // The account is the login's uid's own name, not the
            // string typed (SE-13). Only when the directory checked it
            // (SE-28).
            mirror_verified_login(
                webdav_login_verified(&username, &password, &client),
                &password,
                smb::sync_after_webdav_auth,
            )
        })
        .await
        .unwrap_or(Err(WebdavLoginFailure::Unavailable));
        if let Err(WebdavLoginFailure::Throttled { retry_after_secs }) = auth_result {
            return Err(webdav_throttled_response(retry_after_secs));
        }
        if let Ok(uid) = auth_result {
            req.extensions_mut().insert(principal::Principal::User(uid));
            return Ok(next.run(req).await);
        }
    }
    // WebDAV clients authenticate with Basic only. The session cookie is
    // not accepted here: a browser sends it on any top-level navigation
    // to /dav/..., which would let a shared HTML file open in the app's
    // origin with the viewer's session behind it.
    Err(unauthorized_response(path))
}

/// With authentication off: the operator, for a request through the proxy
/// under this site's own name.
async fn operator_without_authentication(
    mut req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Result<axum::response::Response, axum::response::Response> {
    // Only what came through Caddy: with no credential, the operator is
    // whoever reaches the port, and the backend's own port is reached by
    // every uid of this machine (an Ollama runner, an MCP server, the AI
    // services). Caddy's key is held by root and the proxy alone. No key
    // configured is no request through the proxy (SE-14).
    if req.extensions().get::<util::ThroughProxy>().is_none() {
        tracing::warn!(
            source = "API",
            method = %req.method(),
            path = req.uri().path(),
            "refused a request that did not come through the proxy (no-auth mode)"
        );
        return Err(AppError::forbidden("Not through the proxy").into_response());
    }
    // Only under this site's own name: with no credential, a page whose
    // name was pointed at this server would be the admin (SC-6). Reads
    // too, not only changes.
    if !util::host_is_this_site(req.headers()) {
        tracing::warn!(
            source = "API",
            host = ?req.headers().get(axum::http::header::HOST),
            "refused a request under a name that is not this site's (no-auth mode)"
        );
        return Err(AppError::forbidden("Host not allowed").into_response());
    }
    // Running unauthenticated is a deliberate single-user mode, but it is also
    // what a misconfigured deployment falls into. Warn loudly (once) so an
    // operator who did not intend this notices instead of silently serving the
    // whole API as the no-auth operator.
    static WARN_NO_AUTH: std::sync::Once = std::sync::Once::new();
    WARN_NO_AUTH.call_once(|| {
        tracing::warn!(
            source = "API",
            uid = crate::common::no_auth::uid(),
            "authentication is DISABLED; serving all requests without credentials, as this uid, with admin privileges, to everyone who reaches this site. Set auth_enabled=true if this is not intended."
        );
    });
    req.extensions_mut().insert(principal::Principal::User(crate::common::no_auth::uid()));
    // Nothing to steal here, but any page the operator opens — on any
    // site, since no cookie is involved — could post an upload or a form
    // as this admin.
    if let Some(refused) = refuse_cross_site_change(&req) {
        return Err(refused);
    }
    // What outlives the request (a stream, the editor's socket) is held
    // to authentication staying off (SE-30).
    let binding = crate::common::no_auth::NoAuthBinding::now();
    req.extensions_mut().insert(binding);
    let response = next.run(req).await;
    Ok(auth::end_streams_with_no_auth(response, binding))
}

#[cfg(test)]
mod auth_middleware_tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use axum_extra::extract::cookie::{Cookie, PrivateCookieJar};
    use tower::ServiceExt;

    fn session_cookie(state: &Arc<ApiState>) -> String {
        session_cookie_for(state, 20_000, false)
    }

    fn session_cookie_for(state: &Arc<ApiState>, uid: u32, admin: bool) -> String {
        let jar = PrivateCookieJar::new(state.cookie_key.clone()).add(Cookie::new(
            auth::COOKIE_SESSION.name(),
            crate::services::sessions::issue_session(state, uid, admin, None).unwrap(),
        ));
        let response = jar.into_response();
        response.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string()
    }

    fn app(state: Arc<ApiState>) -> axum::Router {
        axum::Router::new()
            .route("/dav/*path", axum::routing::any(|| async { "reached" }))
            .layer(axum::middleware::from_fn_with_state(state.clone(), dav_middleware))
            .merge(
                axum::Router::new()
                    .route("/api/fs/ping", axum::routing::get(|| async { "reached" }))
                    .layer(axum::middleware::from_fn_with_state(state, user_middleware)),
            )
    }

    /// The key Caddy puts on what it passes on (`FS_PROXY_SECRET`). Set once
    /// for the whole test process: the variable is global, and only the tests
    /// of no-auth mode read it (SE-14).
    const PROXY_KEY: &str = "se14-proxy-key";

    fn proxy_key_configured() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| crate::common::env::set_for_test("FS_PROXY_SECRET", Some(PROXY_KEY)));
    }

    /// SE-26: what a login decides (the file body, a WOPI token, any JSON
    /// under /api/fs) went out with no Cache-Control, and the file
    /// route ignores its last segment, so a cache in front that keys on the
    /// URL (a `.css` ending, say) could keep one user's answer for everyone.
    /// The router now marks every answer that has no directive of its own
    /// `private, no-cache`; one that has its own keeps it.
    #[tokio::test]
    async fn answers_without_a_cache_directive_are_private() {
        use crate::common::inode::{Acl, Permission};
        let (state, pool) = test_support::test_state_with_pool();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"secret notes\n").unwrap();
        let mut acl = Acl::default();
        acl.entries.insert("20000".to_string(), vec![Permission::Read]);
        let file = state
            .files.sources().native()
            .import_file(crate::common::metadata::ROOT_INODE, "notes.txt", &source, 1001, 1001, 0o644, acl, None)
            .unwrap();
        let uuid = file.file_uuid.clone();
        let cookie = session_cookie_for(&state, 20_000, false);
        let get = |uri: String, range: Option<&'static str>, cookie: Option<String>| {
            let mut request = Request::get(uri);
            if let Some(range) = range {
                request = request.header(header::RANGE, range);
            }
            if let Some(cookie) = cookie {
                request = request.header(header::COOKIE, cookie);
            }
            let router = build_router(state.clone());
            async move { router.oneshot(request.body(Body::empty()).unwrap()).await.unwrap() }
        };
        let directive = |response: &axum::response::Response| {
            response
                .headers()
                .get_all(header::CACHE_CONTROL)
                .iter()
                .map(|value| value.to_str().unwrap().to_string())
                .collect::<Vec<_>>()
        };
        let private = vec!["private, no-cache".to_string()];

        // The body, whole and in part, under the bare id and with any ending.
        for tail in ["", "/notes.txt", "/x.css", "/x.jpg", "/x.pdf"] {
            let uri = format!("/api/fs/files/{uuid}{tail}");
            let whole = get(uri.clone(), None, Some(cookie.clone())).await;
            assert_eq!(whole.status(), StatusCode::OK, "{uri}");
            assert_eq!(directive(&whole), private, "{uri}");
            let part = get(uri.clone(), Some("bytes=0-3"), Some(cookie.clone())).await;
            assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT, "{uri}");
            assert_eq!(directive(&part), private, "{uri} (206)");
        }

        // The WOPI token, JSON, and a refusal.
        let token = get(format!("/api/fs/wopi/token/{uuid}"), None, Some(cookie.clone())).await;
        assert_eq!(token.status(), StatusCode::OK);
        assert_eq!(directive(&token), private);
        let info = get("/api/fs/user/info".to_string(), None, Some(cookie.clone())).await;
        assert_eq!(info.status(), StatusCode::OK);
        assert_eq!(directive(&info), private);
        let refused = get(format!("/api/fs/files/{uuid}/x.css"), None, None).await;
        assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(directive(&refused), private);

        // An answer with its own directive keeps it, as it is and once. The
        // thumbnail of an image that has none made yet says `no-store`
        // itself; the layer must neither replace it nor add a second.
        let image = state
            .files.sources().native()
            .import_file(
                crate::common::metadata::ROOT_INODE,
                "a.jpg",
                &source,
                1001,
                1001,
                0o644,
                {
                    let mut acl = Acl::default();
                    acl.entries.insert("20000".to_string(), vec![Permission::Read]);
                    acl
                },
                None,
            )
            .unwrap();
        let image_uuid = image.file_uuid.clone();
        let not_ready = get(format!("/api/fs/files/{image_uuid}/thumbnail"), None, Some(cookie.clone())).await;
        assert_eq!(not_ready.status(), StatusCode::NOT_FOUND);
        assert_eq!(directive(&not_ready), vec!["no-store".to_string()]);
        // A kind that has no thumbnail (415) names no rule, so it is private.
        let unsupported = get(format!("/api/fs/files/{uuid}/thumbnail"), None, Some(cookie.clone())).await;
        assert_eq!(unsupported.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert_eq!(directive(&unsupported), private);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// PA-13: body limits by route, on the real router. Unauthenticated
    /// routes stop at 1 MiB; ordinary API routes at 16 MiB; the chat keeps
    /// room for inline attachments.
    #[tokio::test]
    async fn request_bodies_are_limited_by_route() {
        // Auth on: in no-auth mode the middleware flips the process-wide
        // no-auth flag, which makes uid 1000 an admin in every other test.
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let cookie = session_cookie(&state);
        let status = |method: &str, uri: &str, size: usize| {
            let request = Request::builder()
                .method(method)
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::COOKIE, &cookie)
                .body(Body::from(vec![b' '; size]))
                .unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap().status() }
        };
        let too_large = StatusCode::PAYLOAD_TOO_LARGE;
        let public = "/api/v1/public/shares/nope/verify";
        assert_eq!(status("POST", public, BODY_LIMIT_PUBLIC + 1).await, too_large);
        assert_ne!(status("POST", public, 1024).await, too_large);
        assert_eq!(status("POST", "/browser/dist/cool.html", BODY_LIMIT_PUBLIC + 1).await, too_large);
        let command = "/api/fs/fs/directories";
        assert_eq!(status("POST", command, BODY_LIMIT_DEFAULT + 1).await, too_large);
        assert_ne!(status("POST", command, BODY_LIMIT_PUBLIC + 1).await, too_large);
        let chat = "/api/fs/ai/chat";
        assert_ne!(status("POST", chat, BODY_LIMIT_DEFAULT + 1).await, too_large);
    }

    /// SR-10: the session is read only under the cookie name in use. With
    /// `Secure` cookies that is `__Host-rag_session`; a cookie of the same
    /// value under the other name (planted over plain http, say) is not.
    #[tokio::test]
    async fn the_session_is_read_under_the_name_in_use_only() {
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let value = crate::services::sessions::issue_session(&state, 20_000, false, None).unwrap();
        let secure = auth::cookie_secure();
        let in_use = auth::COOKIE_SESSION.name();
        assert_eq!(in_use.starts_with("__Host-"), secure);
        let other = if secure { "rag_session" } else { "__Host-rag_session" };
        for (name, expected) in [(in_use, StatusCode::OK), (other, StatusCode::UNAUTHORIZED)] {
            let cookie = PrivateCookieJar::new(state.cookie_key.clone())
                .add(Cookie::new(name, value.clone()))
                .into_response()
                .headers()[header::SET_COOKIE]
                .to_str()
                .unwrap()
                .split(';')
                .next()
                .unwrap()
                .to_string();
            let response = app(state.clone())
                .oneshot(
                    Request::get("/api/fs/ping")
                        .header(header::COOKIE, cookie)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), expected, "{name}");
        }
    }

    /// SR-49 over a real connection: the collab WebSocket upgrades (101)
    /// for this site's page and for a client without Origin, and is refused
    /// before the upgrade for a page on another port or host.
    #[tokio::test]
    async fn the_collab_websocket_refuses_other_origins_before_the_upgrade() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let file = test_support::make_inode(
            2,
            crate::common::metadata::ROOT_INODE,
            "notes.txt",
            crate::common::inode::FileKind::File,
            20_000,
        );
        state.metadata.save_inode(Arc::new(file)).unwrap();
        state.metadata.link_child(crate::common::metadata::ROOT_INODE, "notes.txt", 2).unwrap();
        let cookie = session_cookie(&state);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(state.clone());
        tokio::spawn(async move {
            axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await
        });

        let handshake = |origin: Option<String>| {
            let cookie = cookie.clone();
            async move {
                let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
                let mut request = format!(
                    "GET /api/fs/files/uuid-2/editor/ws?client_id=c1 HTTP/1.1\r\n\
                     Host: {addr}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
                     Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
                     Cookie: {cookie}\r\n"
                );
                if let Some(origin) = origin {
                    request.push_str(&format!("Origin: {origin}\r\n"));
                }
                request.push_str("\r\n");
                stream.write_all(request.as_bytes()).await.unwrap();
                let mut buffer = vec![0u8; 1024];
                let read = tokio::time::timeout(std::time::Duration::from_secs(10), stream.read(&mut buffer))
                    .await
                    .unwrap()
                    .unwrap();
                String::from_utf8_lossy(&buffer[..read]).lines().next().unwrap_or_default().to_string()
            }
        };
        let switching = "HTTP/1.1 101 Switching Protocols";
        assert_eq!(handshake(Some(format!("http://{addr}"))).await, switching);
        assert_eq!(handshake(None).await, switching);
        let other_port = format!("http://127.0.0.1:{}", addr.port().wrapping_add(1));
        for refused in [other_port.as_str(), "http://evil.example", "null"] {
            assert_eq!(handshake(Some(refused.to_string())).await, "HTTP/1.1 403 Forbidden", "{refused}");
        }
    }

    /// One server frame (unmasked) from the front of `buf`: opcode, payload
    /// and the bytes it took.
    fn parse_ws_frame(buf: &[u8]) -> Option<(u8, Vec<u8>, usize)> {
        if buf.len() < 2 {
            return None;
        }
        let (mut len, mut pos) = ((buf[1] & 0x7f) as usize, 2);
        if len == 126 {
            len = u16::from_be_bytes([*buf.get(2)?, *buf.get(3)?]) as usize;
            pos = 4;
        } else if len == 127 {
            len = u64::from_be_bytes(buf.get(2..10)?.try_into().ok()?) as usize;
            pos = 10;
        }
        let payload = buf.get(pos..pos + len)?.to_vec();
        Some((buf[0] & 0x0f, payload, pos + len))
    }

    /// A WebSocket to the collab route of `file_uuid`, as the session in
    /// `cookie`; `None` when the upgrade was refused. Returns the stream and
    /// what arrived after the handshake.
    async fn open_collab_socket(
        addr: std::net::SocketAddr,
        file_uuid: &str,
        client_id: &str,
        cookie: &str,
    ) -> (tokio::net::TcpStream, Vec<u8>) {
        let (head, stream, rest) = collab_handshake(addr, file_uuid, client_id, cookie).await;
        assert!(head.starts_with("HTTP/1.1 101"), "{head}");
        (stream, rest)
    }

    /// The handshake of [`open_collab_socket`], whatever it answers: the
    /// response head, the stream and what arrived after the head.
    async fn collab_handshake(
        addr: std::net::SocketAddr,
        file_uuid: &str,
        client_id: &str,
        cookie: &str,
    ) -> (String, tokio::net::TcpStream, Vec<u8>) {
        collab_handshake_with(addr, file_uuid, client_id, &format!("Cookie: {cookie}\r\n")).await
    }

    /// `collab_handshake` with the request's own header lines (each ended by
    /// CRLF) in place of the cookie.
    async fn collab_handshake_with(
        addr: std::net::SocketAddr,
        file_uuid: &str,
        client_id: &str,
        headers: &str,
    ) -> (String, tokio::net::TcpStream, Vec<u8>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        let request = format!(
            "GET /api/fs/files/{file_uuid}/editor/ws?client_id={client_id} HTTP/1.1\r\n\
             Host: {addr}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
             Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             {headers}\r\n"
        );
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut received = Vec::new();
        let end = loop {
            if let Some(end) = received.windows(4).position(|w| w == b"\r\n\r\n") {
                break end + 4;
            }
            let mut buffer = [0u8; 4096];
            let read = tokio::time::timeout(std::time::Duration::from_secs(10), stream.read(&mut buffer))
                .await
                .unwrap()
                .unwrap();
            assert!(read > 0, "closed during the handshake");
            received.extend_from_slice(&buffer[..read]);
        };
        let head = String::from_utf8_lossy(&received[..end]).to_string();
        let rest = received.split_off(end);
        (head, stream, rest)
    }

    /// The next frame, or `None` when nothing came within `wait`.
    async fn next_ws_frame(
        stream: &mut tokio::net::TcpStream,
        pending: &mut Vec<u8>,
        wait: std::time::Duration,
    ) -> Option<(u8, Vec<u8>)> {
        use tokio::io::AsyncReadExt;
        loop {
            if let Some((opcode, payload, used)) = parse_ws_frame(pending) {
                pending.drain(..used);
                return Some((opcode, payload));
            }
            let mut buffer = [0u8; 4096];
            let read = tokio::time::timeout(wait, stream.read(&mut buffer)).await.ok()?.unwrap();
            if read == 0 {
                return None;
            }
            pending.extend_from_slice(&buffer[..read]);
        }
    }

    /// SE-30: a collab socket opened with no sign-in is closed when
    /// authentication is turned on. It was left editing as the operator.
    /// (The no-auth flag is the test thread's own, so the server and the
    /// client share this thread.)
    #[tokio::test]
    async fn a_collab_socket_opened_without_a_sign_in_closes_when_authentication_is_turned_on() {
        proxy_key_configured();
        let (state, pool) = test_support::test_state_with_pool();
        state
            .config_store
            .save(&crate::common::config::Config { auth_enabled: Some(false), ..Default::default() })
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"notes\n").unwrap();
        let operator = crate::common::no_auth::uid();
        let file = state
            .files.sources().native()
            .import_file(
                crate::common::metadata::ROOT_INODE,
                "notes.txt",
                &source,
                operator,
                operator,
                0o644,
                crate::common::inode::Acl::default(),
                None,
            )
            .unwrap();
        let file_uuid = file.file_uuid.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(state.clone());
        tokio::spawn(async move {
            axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await
        });

        let (head, mut stream, mut pending) =
            collab_handshake_with(addr, &file_uuid, "c1", &format!("x-rag-proxy: {PROXY_KEY}\r\n")).await;
        assert!(head.starts_with("HTTP/1.1 101"), "{head}");
        assert!(crate::common::no_auth::auth_disabled(), "the middleware let it in as the operator");
        let wait = std::time::Duration::from_millis(500);
        while let Some((opcode, payload)) = next_ws_frame(&mut stream, &mut pending, wait).await {
            assert_ne!(opcode, 8, "closed while authentication is off: {:?}", String::from_utf8_lossy(&payload));
        }

        // What the settings do: publish the verdict, tell the connections.
        crate::common::no_auth::set_auth_disabled(false);
        crate::services::sessions::announce_sessions_ended();
        let mut closed = false;
        while let Some((opcode, _)) = next_ws_frame(&mut stream, &mut pending, std::time::Duration::from_secs(10)).await {
            if opcode == 8 {
                closed = true;
                break;
            }
        }
        assert!(closed, "the socket was not closed when authentication was turned on");
    }

    /// SR-52: when a file's ACL changes, each collab connection asks again
    /// whether its user may still write it. The one taken off the file is
    /// closed with 4403; the owner's stays open.
    #[tokio::test]
    async fn a_collab_connection_is_closed_when_its_write_access_goes() {
        use crate::common::inode::{Acl, Permission};
        let (state, pool) = test_support::test_state_with_pool();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"shared notes\n").unwrap();
        let mut acl = Acl::default();
        acl.entries
            .insert("20000".to_string(), vec![Permission::Read, Permission::Write]);
        let file = state
            .files.sources().native()
            .import_file(crate::common::metadata::ROOT_INODE, "notes.txt", &source, 1001, 1001, 0o644, acl, None)
            .unwrap();
        let file_uuid = file.file_uuid.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(state.clone());
        tokio::spawn(async move {
            axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await
        });

        let wait = std::time::Duration::from_secs(10);
        let editor = session_cookie_for(&state, 20_000, false);
        let (mut editor_socket, mut editor_pending) =
            open_collab_socket(addr, &file_uuid, "editor", &editor).await;
        let (opcode, snapshot) = next_ws_frame(&mut editor_socket, &mut editor_pending, wait).await.unwrap();
        assert_eq!(opcode, 1);
        assert!(String::from_utf8_lossy(&snapshot).contains("\"snapshot\""));
        let owner = session_cookie_for(&state, 1001, false);
        let (mut owner_socket, mut owner_pending) =
            open_collab_socket(addr, &file_uuid, "owner", &owner).await;
        assert!(next_ws_frame(&mut owner_socket, &mut owner_pending, wait).await.is_some());

        let revoke = crate::common::metadata::InodeUpdate {
            acl: Some(Acl::default()),
            ..Default::default()
        };
        assert!(state.metadata.update_inode(file.id, &revoke).unwrap());
        editor_collab::handle_access_event(state.clone(), file.id).await;

        let close = loop {
            let (opcode, payload) = next_ws_frame(&mut editor_socket, &mut editor_pending, wait)
                .await
                .expect("the revoked connection is told and closed");
            if opcode == 8 {
                break payload;
            }
        };
        assert_eq!(u16::from_be_bytes([close[0], close[1]]), 4403);
        let quiet = std::time::Duration::from_millis(300);
        assert!(
            next_ws_frame(&mut owner_socket, &mut owner_pending, quiet).await.is_none(),
            "the owner's connection stays"
        );
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SC-26: a collab connection ends with the login session it was opened
    /// with; another session's connection stays.
    #[tokio::test]
    async fn a_collab_connection_is_closed_when_its_session_ends() {
        use crate::common::inode::{Acl, Permission};
        let (state, pool) = test_support::test_state_with_pool();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"shared notes\n").unwrap();
        let mut acl = Acl::default();
        acl.entries
            .insert("20000".to_string(), vec![Permission::Read, Permission::Write]);
        let file = state
            .files.sources().native()
            .import_file(crate::common::metadata::ROOT_INODE, "notes.txt", &source, 1001, 1001, 0o644, acl, None)
            .unwrap();
        let file_uuid = file.file_uuid.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(state.clone());
        tokio::spawn(async move {
            axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await
        });

        let wait = std::time::Duration::from_secs(10);
        let editor = session_cookie_for(&state, 20_000, false);
        let (mut editor_socket, mut editor_pending) =
            open_collab_socket(addr, &file_uuid, "editor", &editor).await;
        assert!(next_ws_frame(&mut editor_socket, &mut editor_pending, wait).await.is_some());
        let owner = session_cookie_for(&state, 1001, false);
        let (mut owner_socket, mut owner_pending) =
            open_collab_socket(addr, &file_uuid, "owner", &owner).await;
        assert!(next_ws_frame(&mut owner_socket, &mut owner_pending, wait).await.is_some());

        let logout = Request::post("/api/auth/logout")
            .header(header::COOKIE, &editor)
            .body(Body::empty())
            .unwrap();
        assert_eq!(build_router(state.clone()).oneshot(logout).await.unwrap().status(), StatusCode::SEE_OTHER);
        let close = loop {
            let (opcode, payload) = next_ws_frame(&mut editor_socket, &mut editor_pending, wait)
                .await
                .expect("the logged-out connection is closed");
            if opcode == 8 {
                break payload;
            }
        };
        assert_eq!(u16::from_be_bytes([close[0], close[1]]), 4403);
        let quiet = std::time::Duration::from_millis(500);
        assert!(
            next_ws_frame(&mut owner_socket, &mut owner_pending, quiet).await.is_none(),
            "another session's connection stays"
        );
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SR-89: a client id belongs to the user connected under it. Another
    /// user asking for the same id is refused before the upgrade, so it
    /// cannot share the first one's count and awareness, and its leaving
    /// does not take the first one's cursor with it.
    #[tokio::test]
    async fn another_user_cannot_join_under_a_connected_client_id() {
        use crate::common::inode::{Acl, Permission};
        let (state, pool) = test_support::test_state_with_pool();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"shared notes\n").unwrap();
        let mut acl = Acl::default();
        acl.entries
            .insert("20000".to_string(), vec![Permission::Read, Permission::Write]);
        let file = state
            .files.sources().native()
            .import_file(crate::common::metadata::ROOT_INODE, "notes.txt", &source, 1001, 1001, 0o644, acl, None)
            .unwrap();
        let file_uuid = file.file_uuid.clone();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(state.clone());
        tokio::spawn(async move {
            axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await
        });

        let wait = std::time::Duration::from_secs(10);
        let owner = session_cookie_for(&state, 1001, false);
        let (mut owner_socket, mut owner_pending) =
            open_collab_socket(addr, &file_uuid, "taken-id", &owner).await;
        assert!(next_ws_frame(&mut owner_socket, &mut owner_pending, wait).await.is_some());

        let editor = session_cookie_for(&state, 20_000, false);
        let (head, stream, _) = collab_handshake(addr, &file_uuid, "taken-id", &editor).await;
        assert!(head.starts_with("HTTP/1.1 409"), "{head}");
        drop(stream);
        // Its own id is fine, and the same user may open a second tab under
        // the id it holds.
        let (_editor_socket, _) = open_collab_socket(addr, &file_uuid, "editor-id", &editor).await;
        let (_second_tab, _) = open_collab_socket(addr, &file_uuid, "taken-id", &owner).await;
        let quiet = std::time::Duration::from_millis(300);
        let mut frames = Vec::new();
        while let Some((_, payload)) = next_ws_frame(&mut owner_socket, &mut owner_pending, quiet).await {
            frames.push(String::from_utf8_lossy(&payload).into_owned());
        }
        assert!(frames.iter().all(|frame| !frame.contains("taken-id")), "{frames:?}");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SR-87: with the session cookie, a change from a page of another origin
    /// of the same site (another port, here) is refused before the handler
    /// runs; the app's own pages, clients that send no Origin, and reads pass.
    #[tokio::test]
    async fn a_change_from_another_origin_with_the_cookie_is_refused() {
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let cookie = session_cookie(&state);
        let send = |method: &str, uri: &str, origin: Option<&str>, fetch_site: Option<&str>| {
            let mut request = Request::builder()
                .method(method)
                .uri(uri)
                .header(header::HOST, "files.example:28080")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "multipart/form-data; boundary=x");
            if let Some(origin) = origin {
                request = request.header(header::ORIGIN, origin);
            }
            if let Some(site) = fetch_site {
                request = request.header("sec-fetch-site", site);
            }
            let request = request.body(Body::from("--x--\r\n")).unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap().status() }
        };
        let upload = "/api/fs/fs/upload";
        let other_port = Some("http://files.example:28081");
        assert_eq!(send("POST", upload, other_port, Some("same-site")).await, StatusCode::FORBIDDEN);
        assert_eq!(send("POST", upload, other_port, None).await, StatusCode::FORBIDDEN);
        assert_eq!(
            send("DELETE", "/api/fs/fs/files/2", Some("http://evil.example"), Some("cross-site")).await,
            StatusCode::FORBIDDEN
        );
        assert_eq!(send("POST", upload, Some("null"), None).await, StatusCode::FORBIDDEN);
        for (origin, site) in [
            (Some("http://files.example:28080"), Some("same-origin")),
            (Some("http://files.example:28080"), None),
            (None, None),
        ] {
            let status = send("POST", upload, origin, site).await;
            assert_ne!(status, StatusCode::FORBIDDEN, "{origin:?} {site:?}");
            assert_ne!(status, StatusCode::UNAUTHORIZED, "{origin:?} {site:?}");
        }
        assert_eq!(
            send("GET", "/api/fs/user/info", other_port, Some("same-site")).await,
            StatusCode::OK
        );
    }

    /// SR-87: the same rule in no-auth mode, where no cookie is needed at
    /// all. Asked of the function rather than the router: no-auth mode
    /// flips a process-wide flag that would make uid 1000 an admin in the
    /// other tests.
    #[test]
    fn a_cross_origin_change_is_refused_whatever_the_route() {
        let request = |method: &str, origin: Option<&str>| {
            let mut builder = Request::builder()
                .method(method)
                .uri("/api/fs/fs/upload")
                .header(header::HOST, "files.example:28080");
            if let Some(origin) = origin {
                builder = builder.header(header::ORIGIN, origin);
            }
            builder.body(Body::empty()).unwrap()
        };
        let foreign = Some("https://evil.example");
        for method in ["POST", "PUT", "PATCH", "DELETE"] {
            let refused = refuse_cross_site_change(&request(method, foreign)).map(|r| r.status());
            assert_eq!(refused, Some(StatusCode::FORBIDDEN), "{method}");
            assert!(refuse_cross_site_change(&request(method, None)).is_none(), "{method}");
        }
        for method in ["GET", "HEAD", "OPTIONS"] {
            assert!(refuse_cross_site_change(&request(method, foreign)).is_none(), "{method}");
        }
        let source = include_str!("middleware.rs");
        let function = |name: &str| {
            let body = &source[source.find(name).unwrap()..];
            body[..body.find("\n}\n").unwrap()].to_string()
        };
        let session = function("pub async fn user_middleware");
        let no_auth = function("async fn operator_without_authentication");
        assert_eq!(
            session.matches("refuse_cross_site_change(&req)").count() + no_auth.matches("refuse_cross_site_change(&req)").count(),
            2,
            "the no-auth and the session branches both ask"
        );
        // SC-6: the no-auth branch asks for the host first.
        assert!(no_auth.find("util::host_is_this_site(req.headers())").unwrap() < no_auth.find("Principal::User").unwrap());
    }

    /// SR-48: the logout route deletes the session's row, so the cookie it
    /// was sent with — and any copy of it — is refused afterwards.
    #[tokio::test]
    async fn a_logged_out_cookie_is_refused() {
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let cookie = session_cookie(&state);
        let get = |uri: &str| {
            let request = Request::get(uri)
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap() }
        };
        assert_eq!(get("/api/fs/user/info").await.status(), StatusCode::OK);
        let post = |site: &'static str| {
            let request = Request::post("/api/auth/logout")
                .header(header::COOKIE, &cookie)
                .header("sec-fetch-site", site)
                .header(header::ORIGIN, if site == "same-origin" { "http://files.example" } else { "https://evil.example" })
                .header(header::HOST, "files.example")
                .body(Body::empty())
                .unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap() }
        };
        // SC-29: not by a link or an image, nor from another site's page.
        assert_eq!(get("/api/auth/logout").await.status(), StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(post("cross-site").await.status(), StatusCode::FORBIDDEN);
        assert_eq!(get("/api/fs/user/info").await.status(), StatusCode::OK);
        let logout = post("same-origin").await;
        assert_eq!(logout.status(), StatusCode::SEE_OTHER);
        assert_eq!(get("/api/fs/user/info").await.status(), StatusCode::UNAUTHORIZED);
    }

    /// SC-26: a stream opened with a session ends when the session does: at
    /// once on logout, and at the next look when the caller stops being an
    /// admin. A plain answer is not touched.
    #[tokio::test]
    async fn a_stream_ends_with_its_session() {
        use futures::StreamExt;
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let open = |uri: &'static str, cookie: String| {
            let request = Request::get(uri).header(header::COOKIE, cookie).body(Body::empty()).unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap() }
        };
        let ends_within = |body: Body, wait: std::time::Duration| async move {
            let mut frames = body.into_data_stream();
            tokio::time::timeout(wait, async { while frames.next().await.is_some() {} }).await.is_ok()
        };

        // Logged out: the stream ends at once.
        let cookie = session_cookie_for(&state, 20_000, false);
        let events = open("/api/fs/fs/events", cookie.clone()).await;
        assert_eq!(events.status(), StatusCode::OK);
        let (_, body) = events.into_parts();
        let reader = tokio::spawn(ends_within(body, std::time::Duration::from_secs(5)));
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(!reader.is_finished(), "a live session keeps its stream");
        let logout = Request::post("/api/auth/logout")
            .header(header::COOKIE, &cookie)
            .body(Body::empty())
            .unwrap();
        assert_eq!(build_router(state.clone()).oneshot(logout).await.unwrap().status(), StatusCode::SEE_OTHER);
        assert!(reader.await.unwrap(), "the stream ended with the session");

        // No longer an admin: the admin's stream ends at the next look.
        let admin = session_cookie_for(&state, 20_001, true);
        let queue = open("/api/fs/tasks/events", admin.clone()).await;
        assert_eq!(queue.status(), StatusCode::OK);
        let (_, body) = queue.into_parts();
        let reader = tokio::spawn(ends_within(body, std::time::Duration::from_secs(5)));
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(!reader.is_finished());
        state.admins.grants().revoke(20_001);
        assert!(reader.await.unwrap(), "the admin stream ended with the admin's rights");

        // A plain answer is the same as before.
        let info = open("/api/fs/user/info", session_cookie_for(&state, 20_002, false)).await;
        assert_eq!(info.status(), StatusCode::OK);
        assert!(axum::body::to_bytes(info.into_body(), usize::MAX).await.is_ok());
    }

    /// SE-30: a stream opened with no sign-in ends when authentication is
    /// turned on, the logs and the task queue among them: they went on
    /// sending every user's rows to a tab that was the operator once. (The
    /// flag is each test thread's own in the tests, common::no_auth.)
    #[tokio::test]
    async fn no_auth_stream_ends_when_authentication_is_turned_on() {
        use futures::StreamExt;
        let state = test_support::test_state();
        let config = |enabled: bool| crate::common::config::Config {
            auth_enabled: Some(enabled),
            ..Default::default()
        };
        proxy_key_configured();
        state.config_store.save(&config(false)).unwrap();
        // The operator's uid stays an administrator (an OIDC grant) after
        // authentication is turned on: the task queue's own look at the
        // caller's rights would end its stream by itself, hiding whether the
        // stream is held to authentication staying off.
        state.admins.grants().grant(crate::common::no_auth::uid(), u64::MAX / 2);
        let open = |uri: &'static str| {
            let request = Request::get(uri).header("x-rag-proxy", PROXY_KEY).body(Body::empty()).unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap() }
        };
        let ends_within = |body: Body, wait: std::time::Duration| async move {
            let mut frames = body.into_data_stream();
            tokio::time::timeout(wait, async { while frames.next().await.is_some() {} }).await.is_ok()
        };

        let mut readers = Vec::new();
        for uri in ["/api/fs/logs/events", "/api/fs/tasks/events"] {
            let response = open(uri).await;
            assert_eq!(response.status(), StatusCode::OK, "{uri}");
            let (_, body) = response.into_parts();
            readers.push((uri, tokio::spawn(ends_within(body, std::time::Duration::from_secs(10)))));
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        for (uri, reader) in &readers {
            assert!(!reader.is_finished(), "while authentication is off the stream stays: {uri}");
        }

        // What the settings do: save, publish the verdict, tell the streams.
        // That update_config does the last two is looked at below.
        let settings = include_str!("config.rs");
        let verdict = settings.find("no_auth::set_auth_disabled(!cfg.auth_enabled").unwrap();
        assert!(settings[verdict..].contains("announce_sessions_ended()"));
        state.config_store.save(&config(true)).unwrap();
        crate::common::no_auth::set_auth_disabled(false);
        crate::services::sessions::announce_sessions_ended();
        let plain = open("/api/fs/user/info").await;
        assert_eq!(plain.status(), StatusCode::UNAUTHORIZED, "authentication is on");
        for (uri, reader) in readers {
            assert!(reader.await.unwrap(), "the stream ended when authentication went on: {uri}");
        }
    }

    /// SE-30: authentication that went on and off again since a stream opened
    /// still ends it: the flag alone is off again by the next look.
    #[tokio::test]
    async fn no_auth_stream_does_not_come_back_with_the_switch() {
        use futures::StreamExt;
        let state = test_support::test_state();
        proxy_key_configured();
        state
            .config_store
            .save(&crate::common::config::Config { auth_enabled: Some(false), ..Default::default() })
            .unwrap();
        let request = Request::get("/api/fs/logs/events").header("x-rag-proxy", PROXY_KEY).body(Body::empty()).unwrap();
        let response = build_router(state.clone()).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let (_, body) = response.into_parts();
        crate::common::no_auth::set_auth_disabled(false);
        crate::common::no_auth::set_auth_disabled(true);
        let mut frames = body.into_data_stream();
        let ended = tokio::time::timeout(std::time::Duration::from_secs(10), async {
            while frames.next().await.is_some() {}
        })
        .await;
        assert!(ended.is_ok(), "the stream was opened under an earlier no-auth period");
    }

    /// SE-14: with authentication off, the administrator is whoever reached
    /// the port, so only what came through Caddy (its key on the request)
    /// is let in. Another uid of this machine that connects to the backend's
    /// port itself is not: it was the administrator, with no credential.
    #[tokio::test]
    async fn no_auth_grants_the_administrator_only_through_the_proxy() {
        proxy_key_configured();
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config { auth_enabled: Some(false), ..Default::default() })
            .unwrap();
        let ask = |key: Option<&'static str>, host: &'static str| {
            let mut request = Request::get("/api/fs/user/info").header(header::HOST, host);
            if let Some(key) = key {
                request = request.header("x-rag-proxy", key);
            }
            let router = build_router(state.clone());
            async move { router.oneshot(request.body(Body::empty()).unwrap()).await.unwrap() }
        };
        let through_caddy = ask(Some(PROXY_KEY), "127.0.0.1:3000").await;
        assert_eq!(through_caddy.status(), StatusCode::OK);
        let body = axum::body::to_bytes(through_caddy.into_body(), usize::MAX).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["is_admin"], true, "what Caddy passes on is the operator's");
        for (key, host) in [
            (None, "127.0.0.1:3000"),
            (None, "127.0.0.1:28080"),
            (None, "localhost"),
            (Some("a-guess"), "127.0.0.1:3000"),
            (Some(""), "127.0.0.1:3000"),
        ] {
            let response = ask(key, host).await;
            assert_eq!(response.status(), StatusCode::FORBIDDEN, "{key:?} {host}");
        }
        // The other direct paths in: a forwarded address is not the key, and
        // a state change does not pass for want of an Origin either.
        let forged = Request::post("/api/fs/fs/directories")
            .header(header::HOST, "127.0.0.1:3000")
            .header("x-forwarded-for", "203.0.113.9")
            .body(Body::empty())
            .unwrap();
        let response = build_router(state.clone()).oneshot(forged).await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }

    /// SC-33: only an admin logs a user out everywhere.
    #[tokio::test]
    async fn only_an_admin_ends_a_users_sessions() {
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let victim = session_cookie_for(&state, 20_005, false);
        let user = session_cookie_for(&state, 20_006, false);
        let admin = session_cookie_for(&state, 20_007, true);
        let end = |cookie: &String| {
            let request = Request::delete("/api/fs/admin/sessions/20005")
                .header(header::COOKIE, cookie)
                .body(Body::empty())
                .unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap().status() }
        };
        let info = |cookie: &String| {
            let request = Request::get("/api/fs/user/info").header(header::COOKIE, cookie).body(Body::empty()).unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap().status() }
        };
        assert_eq!(end(&user).await, StatusCode::FORBIDDEN);
        assert_eq!(info(&victim).await, StatusCode::OK);
        assert_eq!(end(&admin).await, StatusCode::OK);
        assert_eq!(info(&victim).await, StatusCode::UNAUTHORIZED);
        assert_eq!(info(&user).await, StatusCode::OK);
    }

    /// SR-51: the dashboard's system routes answer an admin only; the
    /// per-user disk usage stays open.
    #[tokio::test]
    async fn the_system_status_routes_are_admin_only() {
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let user = session_cookie_for(&state, 20_000, false);
        let admin = session_cookie_for(&state, 20_001, true);
        let get = |uri: &'static str, cookie: &String| {
            let request = Request::get(uri)
                .header(header::COOKIE, cookie)
                .body(Body::empty())
                .unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap().status() }
        };
        for uri in [
            "/api/fs/system/stats",
            "/api/fs/system/services",
            "/api/fs/system/office-status",
        ] {
            assert_eq!(get(uri, &user).await, StatusCode::FORBIDDEN, "{uri}");
        }
        assert_ne!(get("/api/fs/system/disk-usage", &user).await, StatusCode::FORBIDDEN);
        assert_eq!(get("/api/fs/system/stats", &admin).await, StatusCode::OK);
        // Measuring the mount is an admin's too (AR-23); here no mount is up.
        let measure = |cookie: &String| {
            let request = Request::post("/api/fs/system/fuse-benchmark")
                .header(header::COOKIE, cookie)
                .body(Body::empty())
                .unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap().status() }
        };
        assert_eq!(measure(&user).await, StatusCode::FORBIDDEN);
        assert_eq!(measure(&admin).await, StatusCode::SERVICE_UNAVAILABLE);
    }

    /// SR-47: an empty settings table is not "auth off": a request with no
    /// credentials is refused instead of running as the no-auth admin.
    #[tokio::test]
    async fn an_empty_settings_table_requires_authentication() {
        let state = test_support::test_state();
        assert!(state.config_store.load().unwrap().is_none());
        for path in ["/api/fs/ping", "/dav/home/a.txt"] {
            let response = app(state.clone())
                .oneshot(Request::get(path).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{path}");
        }
    }

    #[tokio::test]
    async fn dav_does_not_accept_the_session_cookie() {
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let cookie = session_cookie(&state);

        let api = app(state.clone())
            .oneshot(
                Request::get("/api/fs/ping")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(api.status(), StatusCode::OK, "the cookie is a valid session");

        let dav = app(state)
            .oneshot(
                Request::get("/dav/home/a/evil.html")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dav.status(), StatusCode::UNAUTHORIZED);
        assert!(dav.headers().contains_key(header::WWW_AUTHENTICATE));
    }
}
