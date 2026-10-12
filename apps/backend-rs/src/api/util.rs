use super::ApiState;
use crate::common::env::env_opt_in;
use crate::common::inode::Permission;

/// Has an `expires_at` (UNIX seconds, `None` = never) passed?
///
/// One implementation for every expiring public artefact — share links and
/// published pages alike. These checks gate unauthenticated access, so the
/// failure mode of a hand-copied one is fail-*open*; keep new expiring things
/// on this function rather than re-deriving `now > exp`.
pub fn is_expired(expires_at: Option<u64>) -> bool {
    let Some(exp) = expires_at else {
        return false;
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    now > exp
}

/// Uid a handler sees when `X-User-ID` is missing or malformed.
///
/// `auth_middleware` sets the header on every authenticated route, so a
/// handler reached without it is a routing bug (a route mounted outside the
/// middleware that still asks for the caller). The old default, 1000 — the
/// first ordinary user — made that bug fail *open*. `u32::MAX` matches no
/// owner, no ACL principal and no admin set, so it fails closed while still
/// letting the handler answer 403/404 instead of panicking (remaining.md 13).
/// An ACL's `*` does not speak for it either: [`check_visible`] leaves `*`
/// out for this uid (SE-17).
/// New handlers should take [`AuthUid`], which turns the same condition into
/// a 401 before the handler body runs.
pub const NOBODY_UID: u32 = u32::MAX;

/// The caller's uid from `X-User-ID`, if present and well-formed.
pub fn try_extract_uid(headers: &axum::http::HeaderMap) -> Option<u32> {
    headers
        .get("X-User-ID")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse().ok())
}

pub fn extract_uid(headers: &axum::http::HeaderMap) -> u32 {
    try_extract_uid(headers).unwrap_or_else(|| {
        tracing::warn!(
            source = "API",
            uid = NOBODY_UID,
            "handler reached without a valid X-User-ID; acting as nobody"
        );
        NOBODY_UID
    })
}

/// Extractor: the authenticated caller's uid, or `401` when the header the
/// middleware should have set is missing.
///
/// ```ignore
/// async fn handler(AuthUid(uid): AuthUid, State(state): State<Arc<ApiState>>) { .. }
/// ```
pub struct AuthUid(pub u32);

#[axum::async_trait]
impl<S> axum::extract::FromRequestParts<S> for AuthUid
where
    S: Send + Sync,
{
    type Rejection = axum::response::Response;

    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        _state: &S,
    ) -> Result<Self, Self::Rejection> {
        use axum::response::IntoResponse;
        try_extract_uid(&parts.headers).map(AuthUid).ok_or_else(|| {
            (
                axum::http::StatusCode::UNAUTHORIZED,
                "Missing or invalid X-User-ID",
            )
                .into_response()
        })
    }
}

/// Extractor: the inode named by the route's `:uuid` (or `:ino`) parameter,
/// already checked with [`check_visible`] for the caller.
///
/// One place to resolve-and-authorize instead of every handler choosing
/// between `check_visible`, `Inode::is_visible` and `Vfs::is_visible` (three
/// implementations that disagree on OIDC admins and ghost traversal —
/// remaining.md 13). Unknown or invisible inodes are both `404`, so callers
/// cannot probe for existence.
pub struct VisibleInode {
    pub uid: u32,
    pub inode: std::sync::Arc<crate::common::inode::Inode>,
}

#[axum::async_trait]
impl<S> axum::extract::FromRequestParts<S> for VisibleInode
where
    S: Send + Sync,
    std::sync::Arc<ApiState>: axum::extract::FromRef<S>,
{
    type Rejection = axum::response::Response;

    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        state: &S,
    ) -> Result<Self, Self::Rejection> {
        use axum::extract::{FromRef, RawPathParams};
        use axum::http::StatusCode;
        use axum::response::IntoResponse;
        use std::sync::Arc;

        let AuthUid(uid) = AuthUid::from_request_parts(parts, state).await?;
        let api_state = Arc::<ApiState>::from_ref(state);
        let params = RawPathParams::from_request_parts(parts, state)
            .await
            .map_err(|e| e.into_response())?;
        let mut target: Option<InodeRef> = None;
        for (key, value) in params.iter() {
            match key {
                "uuid" => target = Some(InodeRef::Uuid(value.to_string())),
                "ino" => target = value.parse::<u64>().ok().map(InodeRef::Ino),
                _ => {}
            }
        }
        let Some(target) = target else {
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                "route has no :uuid / :ino parameter for VisibleInode",
            )
                .into_response());
        };
        VisibleInode::resolve(&api_state, uid, &target).map_err(|e| e.into_response())
    }
}

/// How a route names the inode it operates on.
pub enum InodeRef {
    Uuid(String),
    Ino(u64),
}

impl VisibleInode {
    /// Resolve + authorize outside the extractor path — for the public share
    /// handlers, which act as the share's creator rather than as a logged-in
    /// caller and therefore have no `X-User-ID` to extract.
    pub fn for_uid(state: &ApiState, uid: u32, uuid: &str) -> Result<Self, (axum::http::StatusCode, String)> {
        Self::resolve(state, uid, &InodeRef::Uuid(uuid.to_string()))
    }

    fn resolve(
        state: &ApiState,
        uid: u32,
        target: &InodeRef,
    ) -> Result<Self, (axum::http::StatusCode, String)> {
        use axum::http::StatusCode;
        let looked_up = match target {
            InodeRef::Uuid(uuid) => state.metadata.get_inode_by_uuid(uuid),
            InodeRef::Ino(ino) => state.metadata.get_inode(*ino),
        };
        let inode = match looked_up {
            Ok(Some(inode)) => inode,
            Ok(None) => return Err((StatusCode::NOT_FOUND, "Not found".to_string())),
            Err(e) => return Err((StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
        };
        if !check_visible(state, &inode, uid) {
            return Err((StatusCode::NOT_FOUND, "Not found".to_string()));
        }
        Ok(VisibleInode { uid, inode })
    }
}

pub fn is_physical_storage(inode: &crate::common::inode::Inode) -> bool {
    if let Some(uuid) = &inode.file_uuid {
        // Physical storage UUIDs are purely numeric (inodes)
        return !uuid.is_empty() && uuid.chars().all(|c| c.is_ascii_digit());
    }
    false
}

/// Whether physical-storage inodes bypass per-user ACLs. Enumerable numeric
/// inode UUIDs mean this bypass allows cross-user access, so it must be opted
/// into explicitly for single-tenant / shared-backend deployments. Defaults to
/// off (fail closed) — set `FS_PHYSICAL_STORAGE_ACL_BYPASS=1` to enable.
pub(crate) fn physical_storage_acl_bypass_enabled() -> bool {
    use std::sync::OnceLock;
    static ENABLED: OnceLock<bool> = OnceLock::new();
    *ENABLED.get_or_init(|| env_opt_in("FS_PHYSICAL_STORAGE_ACL_BYPASS", false))
}

pub fn check_visible(state: &ApiState, inode: &crate::common::inode::Inode, uid: u32) -> bool {
    if state.is_admin_uid(uid) {
        return true;
    }
    // Bypass ACL for physical storage only when explicitly enabled (single-tenant).
    if physical_storage_acl_bypass_enabled() && is_physical_storage(inode) {
        return true;
    }
    // `*` speaks for the app's users, not for nobody: a caller with no
    // identity (or a page nobody wrote, files.rs get_file_relative_content)
    // reads what its owner or an ACL names, never what `*` grants (SE-17;
    // FUSE's wildcard_applies is the same rule).
    let wildcard = uid != NOBODY_UID;
    if inode.is_visible_by_owner_or_acl_as(uid, wildcard) {
        return true;
    }
    // Ghost traversal: a directory is visible when something below it is.
    if inode.kind == crate::common::inode::FileKind::Directory
        && if wildcard {
            state.metadata.is_visible_via_descendants(inode.id, uid)
        } else {
            state.metadata.is_visible_via_descendants_named(inode.id, uid)
        }
        .unwrap_or(false)
    {
        return true;
    }
    false
}

/// For an inode [`check_visible`] already passed: whether `uid` sees it only
/// through ghost traversal (something below it is visible), not as an admin,
/// its owner or a reader its ACL names. Such a directory's ACL and xattrs
/// describe what the caller cannot read (security-review-2026-10-06.md
/// SR-53).
pub fn seen_only_through_descendants(
    state: &ApiState,
    inode: &crate::common::inode::Inode,
    uid: u32,
) -> bool {
    !state.is_admin_uid(uid)
        && !(physical_storage_acl_bypass_enabled() && is_physical_storage(inode))
        && !inode.is_visible_by_owner_or_acl(uid)
}

pub fn check_writable(state: &ApiState, inode: &crate::common::inode::Inode, uid: u32) -> bool {
    if state.is_admin_uid(uid) {
        return true;
    }
    // Bypass ACL for physical storage only when explicitly enabled (single-tenant).
    if physical_storage_acl_bypass_enabled() && is_physical_storage(inode) {
        return true;
    }
    // Owner check for Unix write bit
    if inode.owner_uid == uid && (inode.mode & 0o200) != 0 {
        return true;
    }
    // ACL check
    if let Some(perms) = inode.acl.entries.get(&uid.to_string()) {
        if perms.contains(&Permission::Write) {
            return true;
        }
    }
    if let Some(perms) = inode.acl.entries.get("*") {
        if perms.contains(&Permission::Write) {
            return true;
        }
    }
    false
}
/// Records `uid` as the last to write `ino`'s content
/// (security-review-2026-10-06.md SR-12), once the write is in. A failure is
/// logged rather than returned: the content has been written either way.
pub fn note_content_writer(state: &ApiState, ino: u64, uid: u32) {
    if let Err(error) = state.metadata.note_content_writer(ino, uid) {
        tracing::warn!(source = "API", ino, uid, %error, "could not record who wrote the content");
    }
}

/// Why `uid` may not write `inode`, as the status to answer: `None` when it
/// may, 403 when it can see the inode, 404 when it cannot
/// (security-review-2026-10-06.md SR-54). Asking for Write alone answered 403
/// for what the caller cannot see, and inode numbers are sequential, so the
/// 403 / 404 told which ones exist. Write without Read (a drop box) is still
/// Write.
pub fn write_denial(
    state: &ApiState,
    inode: &crate::common::inode::Inode,
    uid: u32,
) -> Option<axum::http::StatusCode> {
    if check_writable(state, inode, uid) {
        return None;
    }
    Some(if check_visible(state, inode, uid) {
        axum::http::StatusCode::FORBIDDEN
    } else {
        axum::http::StatusCode::NOT_FOUND
    })
}

/// Whether `uid` may take one name out of `parent`: Write on the directory, and
/// for a sticky one (1777) being its owner, the item's owner or an admin. The
/// rule FUSE applies to unlink / rmdir.
fn may_take_name_out(
    state: &ApiState,
    parent: &crate::common::inode::Inode,
    child: &crate::common::inode::Inode,
    uid: u32,
) -> Result<(), &'static str> {
    if !check_writable(state, parent, uid) {
        return Err("Write access denied on the parent directory");
    }
    if parent.mode & 0o1000 != 0
        && !state.is_admin_uid(uid)
        && uid != parent.owner_uid
        && uid != child.owner_uid
    {
        return Err("Only the owner can remove this item from a sticky directory");
    }
    Ok(())
}

/// Whether `uid` may take `target` out of `parent` - delete it, move it away,
/// rename it, overwrite it (PA-8). Every such entrance calls this, so the Web
/// API, WebDAV and the AI chat cannot do what FUSE refuses:
///
/// - `target` is visible to `uid` (inode numbers are sequential, so a caller
///   could otherwise name what it cannot see);
/// - `parent` is writable, and if sticky, `uid` owns it or `target` or is an
///   admin;
/// - with `with_contents` (a delete or an overwrite of a directory), the same
///   for every entry below it, checked before anything is removed. FUSE's
///   `rm -rf` needs Write on each directory, passes each sticky check, and
///   cannot remove what it cannot list.
pub fn authorize_unlink(
    state: &ApiState,
    parent: &crate::common::inode::Inode,
    target: &crate::common::inode::Inode,
    uid: u32,
    with_contents: bool,
) -> Result<(), (axum::http::StatusCode, String)> {
    use axum::http::StatusCode;
    if !check_visible(state, target, uid) {
        return Err((StatusCode::NOT_FOUND, "File not found".to_string()));
    }
    may_take_name_out(state, parent, target, uid).map_err(|m| (StatusCode::FORBIDDEN, m.to_string()))?;
    if !with_contents || target.kind != crate::common::inode::FileKind::Directory {
        return Ok(());
    }

    let mut directories = vec![target.clone()];
    while let Some(directory) = directories.pop() {
        let entries = state
            .metadata
            .readdir(directory.id)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        for entry in entries {
            let Some(child) = state
                .metadata
                .get_inode(entry.ino)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            else {
                continue;
            };
            authorize_entry_below(state, &directory, &child, uid)?;
            if child.kind == crate::common::inode::FileKind::Directory {
                directories.push((*child).clone());
            }
        }
    }
    Ok(())
}

/// Whether `uid` may take `child` out of `directory` as part of deleting the
/// folder above it: `child` is visible to `uid` (FUSE's `rm -rf` cannot remove
/// what it cannot list), and `uid` may take its name out of `directory`. Asked
/// by [`authorize_unlink`] before anything is removed, and again by the delete
/// itself for each entry it reaches (`files::delete_name`, SE-20): what moved
/// into the folder in between was not in the first look.
pub fn authorize_entry_below(
    state: &ApiState,
    directory: &crate::common::inode::Inode,
    child: &crate::common::inode::Inode,
    uid: u32,
) -> Result<(), (axum::http::StatusCode, String)> {
    use axum::http::StatusCode;
    if !check_visible(state, child, uid) {
        return Err((
            StatusCode::FORBIDDEN,
            "The folder contains items you cannot see".to_string(),
        ));
    }
    may_take_name_out(state, directory, child, uid)
        .map_err(|m| (StatusCode::FORBIDDEN, format!("{m}: {}", directory.name)))
}

/// Whether the request carries the configured `X-Internal-Token`. Comparison is
/// constant-time so the token cannot be recovered byte-by-byte via timing.
pub fn internal_token_matches(headers: &axum::http::HeaderMap, state: &ApiState) -> bool {
    let Some(expected) = &state.internal_token else {
        return false;
    };
    headers
        .get("X-Internal-Token")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|incoming| {
            crate::common::util::constant_time_eq(incoming.as_bytes(), expected.as_bytes())
        })
}

/// Whether the request carries the configured AI-node token *and* that token
/// is genuinely distinct from the full internal token.
///
/// When `FS_AI_INTERNAL_API_TOKEN` is unset it falls back to the shared value
/// ([`crate::common::http::ai_internal_api_token_from_env`]), and then this
/// returns `false` for every request: the caller is indistinguishable from a
/// trusted worker, so it keeps the pre-split behaviour instead of silently
/// losing access. The restriction only engages once an operator sets a
/// separate value.
pub fn ai_internal_token_matches(headers: &axum::http::HeaderMap, state: &ApiState) -> bool {
    let Some(expected) = &state.ai_internal_token else {
        return false;
    };
    if state.internal_token.as_deref() == Some(expected.as_str()) {
        return false;
    }
    headers
        .get("X-Internal-Token")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|incoming| {
            crate::common::util::constant_time_eq(incoming.as_bytes(), expected.as_bytes())
        })
}

/// Everything an AI node may reach on the backend with its own token.
///
/// Deliberately an exact-match list rather than a prefix: `/api/v1/internal/`
/// is 200-odd routes over every user's files, and a prefix rule would quietly
/// grant each new one. The AI worker's only inbound call is its config fetch
/// ([`crate::api::config::get_ai_worker_config`]); everything else an AI node
/// does is the backend calling *out* to it.
pub const AI_TOKEN_ALLOWED_PATHS: &[&str] = &["/api/v1/internal/ai/worker-config"];

/// Whether an AI-node token may be used on `path`.
pub fn ai_token_path_allowed(path: &str) -> bool {
    AI_TOKEN_ALLOWED_PATHS.contains(&path)
}

/// Why a request presenting the internal token is nevertheless not trusted.
#[derive(Debug, PartialEq, Eq)]
pub enum UntrustedInternalCaller {
    /// Arrived through the reverse proxy (carries `X-Forwarded-*` /
    /// `Forwarded`): Caddy always adds these and a client cannot remove them,
    /// so their presence proves the request came from the public side.
    Proxied,
    /// TCP peer is not loopback / a private range (the API is normally bound
    /// to 127.0.0.1; this matters when `FS_API_BIND_HOST` is opened up).
    PublicPeer(std::net::IpAddr),
}

/// The internal token is a bearer credential that lets the caller pick any
/// `X-User-ID` (including 0 = admin). It is meant for workers on the same
/// host / private network, never for the Internet, but the token is also
/// distributed to AI nodes and Caddy does not strip the header on the public
/// site (remaining.md 12). Refuse to honour it when the request evidently did
/// not come from a trusted network position.
///
/// `FS_INTERNAL_TOKEN_ALLOW_PROXIED=true` disables the proxy-header check for
/// deployments that deliberately route a remote worker through the reverse
/// proxy; the peer-address check stays on.
pub fn internal_caller_check(
    headers: &axum::http::HeaderMap,
    peer: Option<std::net::IpAddr>,
) -> Result<(), UntrustedInternalCaller> {
    internal_caller_check_with(headers, peer, internal_token_allow_proxied())
}

fn internal_caller_check_with(
    headers: &axum::http::HeaderMap,
    peer: Option<std::net::IpAddr>,
    allow_proxied: bool,
) -> Result<(), UntrustedInternalCaller> {
    const PROXY_HEADERS: [&str; 4] = [
        "x-forwarded-for",
        "x-forwarded-host",
        "x-forwarded-proto",
        "forwarded",
    ];
    if !allow_proxied && PROXY_HEADERS.iter().any(|name| headers.contains_key(*name)) {
        return Err(UntrustedInternalCaller::Proxied);
    }
    if let Some(ip) = peer {
        if !is_loopback_or_private(ip) {
            return Err(UntrustedInternalCaller::PublicPeer(ip));
        }
    }
    Ok(())
}

fn internal_token_allow_proxied() -> bool {
    use std::sync::OnceLock;
    static ALLOW: OnceLock<bool> = OnceLock::new();
    *ALLOW.get_or_init(|| env_opt_in("FS_INTERNAL_TOKEN_ALLOW_PROXIED", false))
}

/// Loopback, RFC 1918, link-local, CGNAT (100.64/10 — what Tailscale hands
/// out), and their IPv6 counterparts (::1, fc00::/7, fe80::/10). IPv4-mapped
/// IPv6 peers are classified by the embedded IPv4 address.
pub fn is_loopback_or_private(ip: std::net::IpAddr) -> bool {
    use std::net::IpAddr;
    match ip {
        IpAddr::V4(v4) => {
            let o = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || (o[0] == 100 && (64..=127).contains(&o[1]))
        }
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_loopback_or_private(IpAddr::V4(v4));
            }
            let seg = v6.segments();
            v6.is_loopback() || (seg[0] & 0xfe00) == 0xfc00 || (seg[0] & 0xffc0) == 0xfe80
        }
    }
}

/// Guard for worker-only endpoints (task queue claim/ack, index-result
/// callbacks, ...). The auth middleware lets any logged-in user reach
/// `/api/v1/internal/*`, so handlers that must only be driven by trusted
/// workers have to check the internal token themselves.
pub fn ensure_internal_request(
    headers: &axum::http::HeaderMap,
    state: &ApiState,
) -> Result<(), axum::response::Response> {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;
    if state.internal_token.is_none() {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "Internal API token is not configured",
        )
            .into_response());
    }
    // The middleware already refused proxied callers, but this is the last
    // line for worker-only endpoints, so re-apply the header half of the
    // check (the peer address is not available from headers alone).
    if internal_token_matches(headers, state) && internal_caller_check(headers, None).is_ok() {
        Ok(())
    } else {
        Err(StatusCode::FORBIDDEN.into_response())
    }
}

/// Guard for endpoints an AI node may call with its own token: accepts either
/// the full internal token or the AI one, and nothing else.
///
/// Handlers behind this must not consult the caller's uid — an AI-token
/// request has no `X-User-ID` (the middleware strips it), so `extract_uid`
/// would report [`NOBODY_UID`]. Only return data that is the same for every
/// user.
pub fn ensure_internal_or_ai_request(
    headers: &axum::http::HeaderMap,
    state: &ApiState,
) -> Result<(), axum::response::Response> {
    use axum::http::StatusCode;
    use axum::response::IntoResponse;
    if state.internal_token.is_none() && state.ai_internal_token.is_none() {
        return Err((
            StatusCode::SERVICE_UNAVAILABLE,
            "Internal API token is not configured",
        )
            .into_response());
    }
    let presented =
        internal_token_matches(headers, state) || ai_internal_token_matches(headers, state);
    if presented && internal_caller_check(headers, None).is_ok() {
        Ok(())
    } else {
        Err(StatusCode::FORBIDDEN.into_response())
    }
}

/// The client address of a request, as [`resolve_client_address`] found it:
/// for rate-limit keys. "unknown" when the request did not pass that layer
/// (a handler called directly).
pub fn client_ip(headers: &axum::http::HeaderMap) -> String {
    headers
        .get(CLIENT_ADDRESS_HEADER)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("unknown")
        .to_string()
}

/// Where [`resolve_client_address`] leaves the address for the handlers. Its
/// own: any value a client sends under this name is removed first.
const CLIENT_ADDRESS_HEADER: &str = "x-rag-client-address";

/// The header Caddy sets on every request it passes to the backend, to the
/// value of `FS_PROXY_SECRET` (async-setup.sh `caddy_proxy_handle`). Caddy
/// replaces whatever a client sent under the name.
const PROXY_SECRET_HEADER: &str = "x-rag-proxy";

/// Left on a request's extensions by [`resolve_client_address`] when the
/// request carried Caddy's key: it came through the proxy. With no
/// credential at all, in no-auth mode, this is what lets a request be the
/// operator's (SE-14): the backend's port is open to every uid of this
/// machine, Caddy's key is not. Only that layer makes one; a header cannot.
#[derive(Clone, Copy, Debug)]
pub struct ThroughProxy;

/// The client address, outermost on the router. Caddy appends the peer
/// address to `X-Forwarded-For` (the last element is the one the client did
/// not write, remaining.md 15), but those headers were believed from anyone:
/// a process that reached the backend's port directly - a local user, a
/// compromised converter - chose its address afresh on every password guess
/// (security-review-2026-10-07.md SC-31). The forwarded headers now count
/// only on a request that carries Caddy's secret; anything else is its TCP
/// peer. Without a configured secret (a setup from before) they count as
/// they used to.
pub async fn resolve_client_address(
    mut request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let peer = request
        .extensions()
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|info| info.0.ip().to_string());
    let secret = proxy_secret();
    let address = client_address_for(request.headers(), peer.as_deref(), secret.as_deref());
    // Not the "no secret, believe it" of the address: without a key to compare
    // with, nothing came through the proxy.
    let through_proxy = carries_proxy_secret(request.headers(), secret.as_deref());
    request.extensions_mut().remove::<ThroughProxy>();
    if through_proxy {
        request.extensions_mut().insert(ThroughProxy);
    }
    let headers = request.headers_mut();
    headers.remove(PROXY_SECRET_HEADER);
    headers.remove(CLIENT_ADDRESS_HEADER);
    if let Ok(value) = axum::http::HeaderValue::from_str(&address) {
        headers.insert(CLIENT_ADDRESS_HEADER, value);
    }
    // What the heavy-read gate counts a slot against (SD-6).
    crate::common::heavy_read::with_requester(
        crate::common::heavy_read::Requester::from_address(&address),
        next.run(request),
    )
    .await
}

fn proxy_secret() -> Option<String> {
    crate::common::env::env_optional_string("FS_PROXY_SECRET").filter(|secret| !secret.is_empty())
}

/// Whether the request carries `secret` under Caddy's header. False when
/// there is no secret: a request cannot prove it came through the proxy
/// with a key nobody holds.
fn carries_proxy_secret(headers: &axum::http::HeaderMap, secret: Option<&str>) -> bool {
    secret.is_some_and(|secret| {
        headers
            .get(PROXY_SECRET_HEADER)
            .is_some_and(|value| crate::common::util::constant_time_eq(value.as_bytes(), secret.as_bytes()))
    })
}

fn client_address_for(headers: &axum::http::HeaderMap, peer: Option<&str>, secret: Option<&str>) -> String {
    let forwarded = || {
        client_ip_from(
            headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()),
            headers.get("x-real-ip").and_then(|v| v.to_str().ok()),
        )
    };
    let from_proxy = secret.is_none() || carries_proxy_secret(headers, secret);
    if from_proxy {
        let address = forwarded();
        if address != "unknown" {
            return address;
        }
    }
    peer.map(|peer| peer.chars().take(64).collect()).unwrap_or_else(|| "unknown".to_string())
}

fn client_ip_from(forwarded_for: Option<&str>, real_ip: Option<&str>) -> String {
    forwarded_for
        .and_then(|v| v.rsplit(',').next())
        .map(|v| v.trim())
        .filter(|v| !v.is_empty())
        .or_else(|| real_ip.map(|v| v.trim()).filter(|v| !v.is_empty()))
        .unwrap_or("unknown")
        .chars()
        .take(64)
        .collect()
}

/// Scheme, host and port of a URL, as a browser compares origins (the
/// scheme's default port filled in). `None` for anything but http(s).
fn web_origin(url: &str) -> Option<(String, String, u16)> {
    let url = url::Url::parse(url.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let host = url.host_str()?.to_ascii_lowercase();
    Some((url.scheme().to_string(), host, url.port_or_known_default()?))
}

/// Whether a request's `Origin` is this site (security-review-2026-10-06.md
/// SR-49): APP_PUBLIC_URL, or the host the request was sent to — the
/// proxy's X-Forwarded-Host or the browser's own Host — at the same port. A
/// page cannot choose either header, so a page on another port of the same
/// host (to which the browser still sends the Lax session cookie) does not
/// pass. No `Origin` passes: a browser always sends one with a WebSocket
/// handshake, so a request without it is not a page's. `null` does not.
pub fn origin_is_this_site(headers: &axum::http::HeaderMap) -> bool {
    let Some(origin) = headers.get(axum::http::header::ORIGIN) else {
        return true;
    };
    let Some((origin_scheme, origin_host, origin_port)) =
        origin.to_str().ok().and_then(web_origin)
    else {
        return false;
    };
    if crate::common::env::env_optional_string("APP_PUBLIC_URL")
        .and_then(|url| web_origin(&url))
        .is_some_and(|public| public == (origin_scheme.clone(), origin_host.clone(), origin_port))
    {
        return true;
    }
    let first = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.split(',').next())
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };
    // A Host without a port means the request's own scheme's default port.
    let scheme = first("x-forwarded-proto")
        .filter(|scheme| scheme.eq_ignore_ascii_case("https"))
        .map_or("http", |_| "https");
    [first("x-forwarded-host"), first(axum::http::header::HOST.as_str())]
        .into_iter()
        .flatten()
        .filter_map(|host| web_origin(&format!("{scheme}://{host}")))
        .any(|(_, host, port)| host == origin_host && port == origin_port)
}

/// Whether a request that changes something came from this site's own pages
/// (security-review-2026-10-06.md SR-87): the browser says `Sec-Fetch-Site:
/// same-origin`, or the `Origin` is this site ([`origin_is_this_site`], whose
/// rule for a request without one this keeps) or one the admin allowed for
/// CORS in `FS_CORS_ALLOWED_ORIGINS`. The session cookie is SameSite=Lax, so
/// a page on another port of the same host, or on a sibling subdomain, still
/// gets it attached to a form POST or a multipart upload, which need no CORS
/// preflight.
pub fn request_is_from_this_site(headers: &axum::http::HeaderMap) -> bool {
    let same_origin_fetch = headers
        .get("sec-fetch-site")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("same-origin"));
    if same_origin_fetch || origin_is_this_site(headers) {
        return true;
    }
    let Some(origin) = headers
        .get(axum::http::header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .and_then(web_origin)
    else {
        return false;
    };
    crate::common::env::env_string("FS_CORS_ALLOWED_ORIGINS", "")
        .split(',')
        .filter_map(web_origin)
        .any(|allowed| allowed == origin)
}

/// Whether a request's `Host` names this site, for the no-auth mode
/// (security-review-2026-10-07.md SC-6). With no credential at all, a page on
/// another site whose name the attacker points at this server (DNS
/// rebinding) is same-origin with it in the browser, passes the same-site
/// check (SR-87) and reads every answer. Only a name can be rebound, so an
/// IP literal is this server; a name has to be APP_PUBLIC_URL's, `localhost`
/// or one in `FS_ALLOWED_HOSTS`. A request without `Host` (no browser sends
/// one) passes.
pub fn host_is_this_site(headers: &axum::http::HeaderMap) -> bool {
    let public = crate::common::env::env_optional_string("APP_PUBLIC_URL")
        .and_then(|url| url::Url::parse(url.trim()).ok())
        .and_then(|url| url.host_str().map(str::to_string));
    let extra = crate::common::env::env_string("FS_ALLOWED_HOSTS", "");
    let extra: Vec<&str> = extra.split(',').map(str::trim).filter(|name| !name.is_empty()).collect();
    host_allowed(
        headers.get(axum::http::header::HOST).and_then(|value| value.to_str().ok()),
        public.as_deref(),
        &extra,
    )
}

fn host_allowed(host: Option<&str>, public: Option<&str>, extra: &[&str]) -> bool {
    let Some(host) = host else { return true };
    let Ok(authority) = host.trim().parse::<axum::http::uri::Authority>() else {
        return false;
    };
    let name = authority.host().trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    let name = name.trim_end_matches('.');
    if name.parse::<std::net::IpAddr>().is_ok() || name == "localhost" || name.ends_with(".localhost") {
        return true;
    }
    public
        .into_iter()
        .chain(extra.iter().copied())
        .any(|allowed| allowed.trim_end_matches('.').eq_ignore_ascii_case(name))
}

/// For WebSocket routes, before the upgrade: a WebSocket is not covered by
/// CORS, and the browser attaches the session cookie to a handshake started
/// by a page on another port of the same host (SR-49).
pub async fn require_same_origin(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    if !origin_is_this_site(request.headers()) {
        tracing::warn!(
            source = "API",
            origin = ?request.headers().get(axum::http::header::ORIGIN),
            path = request.uri().path(),
            "refused a WebSocket handshake from another origin"
        );
        return (axum::http::StatusCode::FORBIDDEN, "Cross-origin request refused").into_response();
    }
    next.run(request).await
}

/// For routes only the admin screens read (security-review-2026-10-06.md
/// SR-51): everyone else gets 403 before the handler runs. Inside
/// `auth_middleware`, which has set the caller's uid.
pub async fn require_admin(
    axum::extract::State(state): axum::extract::State<std::sync::Arc<ApiState>>,
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    use axum::response::IntoResponse;
    let admin = try_extract_uid(request.headers()).is_some_and(|uid| state.is_admin_uid(uid));
    if !admin {
        return (axum::http::StatusCode::FORBIDDEN, "Admin privileges required").into_response();
    }
    next.run(request).await
}

/// The two keys a public password check counts failures against: the link's
/// and the visitor's. The visitor is the client address with an IPv6 one cut
/// to its /64 (a visitor owns the whole range, so a fresh address in it is
/// not a fresh visitor: security-review-2026-10-10.md SD-13).
pub fn password_attempt_keys(
    scope: &str,
    link_id: &str,
    headers: &axum::http::HeaderMap,
) -> (String, String) {
    let link_key = format!("{scope}:{link_id}");
    let client_key = format!(
        "{scope}:{link_id}:{}",
        crate::common::heavy_read::source_key(&client_ip(headers))
    );
    (link_key, client_key)
}

/// How a public link's password check ended.
pub enum LinkPasswordCheck {
    Right,
    Wrong,
    /// Turned away before checking; retry after this many seconds.
    Throttled(u64),
}

/// Check the password of a public share or page link, with the budgets of
/// SD-13: each visitor gets a few failures per window, and a link that is
/// being guessed at makes its checks take turns (never a lock-out for
/// everyone). Whoever holds a valid unlock cookie must not come here: they
/// are not counted.
pub async fn check_link_password(
    scope: &str,
    link_id: &str,
    headers: &axum::http::HeaderMap,
    stored_hash: &str,
    provided: Option<String>,
) -> LinkPasswordCheck {
    use crate::common::util::{
        clear_password_attempts, pace_password_attempt, reserve_password_attempt,
        trust_password_source, verify_password_blocking, PasswordGate, PASSWORD_MAX_ATTEMPTS,
    };
    let (link_key, client_key) = password_attempt_keys(scope, link_id, headers);
    // Counted before it is checked (SE-74): the budget of this visitor, and
    // the link's failures for the pacing, include the checks still running.
    let mut attempt = match reserve_password_attempt(&[
        (&client_key, Some(PASSWORD_MAX_ATTEMPTS)),
        (&link_key, None),
    ]) {
        Ok(attempt) => attempt,
        Err(retry) => return LinkPasswordCheck::Throttled(retry),
    };
    match pace_password_attempt(&link_key, &client_key, attempt.count_before(&link_key)) {
        PasswordGate::Open => {}
        PasswordGate::Wait(wait) => tokio::time::sleep(wait).await,
        PasswordGate::Refused { retry_after_secs } => {
            attempt.give_back_all();
            return LinkPasswordCheck::Throttled(retry_after_secs);
        }
    }
    attempt.start_check();
    if verify_password_blocking(provided.unwrap_or_default(), stored_hash.to_string()).await {
        // The right password is not a failure of the link; the visitor's own
        // count is cleared as a whole.
        attempt.give_back(&[&link_key]);
        clear_password_attempts(&client_key);
        trust_password_source(&client_key);
        LinkPasswordCheck::Right
    } else {
        attempt.keep();
        LinkPasswordCheck::Wrong
    }
}

/// Whether a folder called `name` may be made under `parent_id`
/// ([`crate::common::names::ensure_path_fits`]): the parent's path is one
/// lookup. The error is safe to return to clients.
pub fn ensure_new_folder_fits(
    state: &ApiState,
    parent_id: u64,
    name: &str,
) -> Result<(), String> {
    match state.metadata.get_path(parent_id) {
        Ok(Some(parent_path)) => crate::common::names::ensure_path_fits(&parent_path, name),
        // No path on record (a synthetic parent): nothing to measure.
        _ => Ok(()),
    }
}

/// Whether the folder `source` (and the folders of it that `uid` sees, the
/// ones a copy makes) fits at `dest_parent_id/name`: a copy puts a whole tree
/// at a new path without going through the creation of each folder that
/// measures it ([`ensure_new_folder_fits`], SE-54). A file has no folders.
pub fn ensure_copy_fits(
    state: &ApiState,
    uid: u32,
    dest_parent_id: u64,
    name: &str,
    source: &crate::common::inode::Inode,
) -> Result<(), String> {
    if source.kind != crate::common::inode::FileKind::Directory {
        return Ok(());
    }
    let Ok(Some(parent_path)) = state.metadata.get_path(dest_parent_id) else {
        // No path on record (a synthetic parent): nothing to measure.
        return Ok(());
    };
    let below = state
        .metadata
        .folder_chain_below(source.id, crate::common::names::MAX_PATH_BYTES, &|folder| {
            check_visible(state, folder, uid)
        })
        .map_err(|e| e.to_string())?;
    crate::common::names::ensure_tree_fits(&parent_path, name, below)
}

pub fn log_api_error(ino: u64, uuid: Option<&str>, path: Option<&str>, message: &str) {
    tracing::error!(source = "API", ino, uuid, path, "{message}");
}

/// `Content-Disposition: attachment` for a file name the server did not
/// choose: an ASCII `filename` with every quote, backslash, `;` and control
/// character replaced, and the real name in `filename*` (RFC 5987). Always a
/// valid header value, whatever the name holds — FUSE and SMB create names the
/// Web's name check never saw (security-review-2026-10-06.md SR-55).
pub(crate) fn attachment_disposition(filename: &str) -> String {
    let fallback = filename
        .chars()
        .map(|ch| {
            if ch.is_ascii_graphic() && ch != '"' && ch != '\\' && ch != ';' {
                ch
            } else {
                '_'
            }
        })
        .collect::<String>();
    let fallback = if fallback.trim_matches('_').is_empty() {
        "download".to_string()
    } else {
        fallback
    };
    format!(
        "attachment; filename=\"{}\"; filename*=UTF-8''{}",
        fallback,
        percent_encode_component(filename)
    )
}

/// Percent-encode a string for a URL component or an RFC 5987
/// `filename*=UTF-8''...` value: everything outside the unreserved set goes
/// to `%XX`.
pub(crate) fn percent_encode_component(value: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                encoded.push(byte as char);
            }
            _ => {
                encoded.push('%');
                encoded.push(HEX[(byte >> 4) as usize] as char);
                encoded.push(HEX[(byte & 0x0f) as usize] as char);
            }
        }
    }
    encoded
}

#[cfg(test)]
mod authorize_unlink_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::{FileKind, Inode, Permission};
    use crate::common::metadata::ROOT_INODE;
    use std::sync::Arc;

    fn put(state: &Arc<ApiState>, inode: Inode) -> Inode {
        state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
        state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
        state.metadata.refresh_visibility(inode.id).unwrap();
        inode
    }

    fn shared_dir(id: u64, name: &str, mode: u32) -> Inode {
        let mut dir = make_inode(id, ROOT_INODE, name, FileKind::Directory, 0);
        dir.mode = mode;
        dir.acl.entries.insert("*".to_string(), vec![Permission::Read, Permission::Write, Permission::Execute]);
        dir
    }

    /// The audit's case: /shared is writable by everyone; A's private folder
    /// in it is A's alone. B used to delete it, contents and all.
    #[test]
    fn a_private_folder_in_a_shared_one_is_not_anyone_elses_to_delete() {
        let state = test_state();
        let shared = put(&state, shared_dir(2, "shared", 0o777));
        let private = put(&state, make_inode(3, 2, "A-private", FileKind::Directory, 1001));
        put(&state, make_inode(4, 3, "secret.txt", FileKind::File, 1001));

        assert_eq!(authorize_unlink(&state, &shared, &private, 1002, true).unwrap_err().0, axum::http::StatusCode::NOT_FOUND);
        assert!(authorize_unlink(&state, &shared, &private, 1001, true).is_ok());
    }

    #[test]
    fn a_sticky_directory_lets_only_the_owners_remove() {
        let state = test_state();
        let tmp = put(&state, shared_dir(2, "tmp", 0o1777));
        let mut theirs = make_inode(3, 2, "a.txt", FileKind::File, 1001);
        theirs.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
        let theirs = put(&state, theirs);

        assert_eq!(authorize_unlink(&state, &tmp, &theirs, 1002, false).unwrap_err().0, axum::http::StatusCode::FORBIDDEN);
        assert!(authorize_unlink(&state, &tmp, &theirs, 1001, false).is_ok(), "the item's owner");
        assert!(authorize_unlink(&state, &tmp, &theirs, 0, false).is_ok(), "root");
    }

    /// Deleting a folder takes everything below it; FUSE could not remove
    /// what B cannot see or what sits in a directory B cannot write.
    #[test]
    fn a_folder_is_deleted_only_if_everything_in_it_could_be() {
        let state = test_state();
        let shared = put(&state, shared_dir(2, "shared", 0o777));
        let mine = put(&state, make_inode(3, 2, "mine", FileKind::Directory, 1002));
        put(&state, make_inode(4, 3, "note.txt", FileKind::File, 1002));
        assert!(authorize_unlink(&state, &shared, &mine, 1002, true).is_ok());

        // Someone else's file, hidden from 1002, inside 1002's folder.
        put(&state, make_inode(5, 3, "theirs.txt", FileKind::File, 1001));
        let err = authorize_unlink(&state, &shared, &mine, 1002, true).unwrap_err();
        assert_eq!(err.0, axum::http::StatusCode::FORBIDDEN, "{}", err.1);
        // Moving or renaming the folder does not touch what is inside.
        assert!(authorize_unlink(&state, &shared, &mine, 1002, false).is_ok());
    }
    /// PA-130: after `chmod 000` the owner lost its own file on the Web too,
    /// and could not delete it.
    #[test]
    fn the_owner_still_sees_and_deletes_a_file_it_made_unreadable() {
        let state = test_state();
        let shared = put(&state, shared_dir(2, "shared", 0o777));
        let mut locked = make_inode(3, 2, "locked.txt", FileKind::File, 1001);
        locked.mode = 0o000;
        let locked = put(&state, locked);

        assert!(check_visible(&state, &locked, 1001));
        assert!(!check_visible(&state, &locked, 1002), "nobody else");
        assert!(authorize_unlink(&state, &shared, &locked, 1001, false).is_ok());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(pairs: &[(&str, &str)]) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        for (name, value) in pairs {
            headers.insert(
                axum::http::HeaderName::from_bytes(name.as_bytes()).unwrap(),
                value.parse().unwrap(),
            );
        }
        headers
    }

    /// SR-49: only a page of this site may start a WebSocket. Another port
    /// of the same host, another host, `null` and a scheme whose default
    /// port differs are refused; the proxy's X-Forwarded-Host and the
    /// browser's Host both name this site.
    #[test]
    fn only_this_sites_pages_pass_the_origin_check() {
        let host = "100.89.33.65:28080";
        let passes = |pairs: &[(&str, &str)]| origin_is_this_site(&headers(pairs));
        assert!(passes(&[("host", host), ("origin", "http://100.89.33.65:28080")]));
        assert!(passes(&[("host", host), ("origin", "HTTP://100.89.33.65:28080/")]));
        assert!(passes(&[("host", host)]), "no Origin: not a page's request");
        // The scheme is not compared: nothing else can listen on the same
        // host and port, and a proxy's X-Forwarded-Proto may not know it.
        for refused in [
            "http://100.89.33.65:28081",
            "http://100.89.33.65",
            "http://evil.example:28080",
            "http://100.89.33.65.evil.example:28080",
            "null",
            "file://",
            "",
        ] {
            assert!(!passes(&[("host", host), ("origin", refused)]), "{refused:?}");
        }

        // Behind the proxy: X-Forwarded-Host (Caddy writes the public host)
        // or the browser's Host, at the request's scheme's default port.
        let proxied = [
            ("host", "127.0.0.1:3000"),
            ("x-forwarded-host", "files.example"),
            ("x-forwarded-proto", "https"),
        ];
        let with_origin = |origin: &str| {
            let mut pairs = proxied.to_vec();
            pairs.push(("origin", origin));
            passes(&pairs)
        };
        assert!(with_origin("https://files.example"));
        assert!(with_origin("https://FILES.example:443"));
        assert!(!with_origin("http://files.example"), "port 80 is another origin");
        assert!(!with_origin("https://files.example:8443"));
        assert!(!with_origin("https://sub.files.example"));
        assert!(passes(&[
            ("host", "localhost:28080"),
            ("x-forwarded-host", host),
            ("origin", "http://localhost:28080"),
        ]));
    }

    /// SR-87: a change has to come from this site's pages. The browser's
    /// `Sec-Fetch-Site: same-origin` is enough on its own (the dev server's
    /// proxy rewrites Host); otherwise the Origin decides, and a request
    /// without one passes as it does for the WebSocket.
    #[test]
    fn a_change_must_come_from_this_sites_pages() {
        let host = "100.89.33.65:28080";
        let passes = |pairs: &[(&str, &str)]| request_is_from_this_site(&headers(pairs));
        assert!(passes(&[("host", host), ("origin", "http://100.89.33.65:28080")]));
        assert!(passes(&[("host", host)]), "no Origin: the mobile app's client, curl");
        assert!(passes(&[
            ("host", "127.0.0.1:8080"),
            ("origin", "http://localhost:5173"),
            ("sec-fetch-site", "same-origin"),
        ]));
        for (origin, site) in [
            ("http://100.89.33.65:28081", "same-site"),
            ("http://files.100.89.33.65.nip.io:28080", "cross-site"),
            ("null", "cross-site"),
        ] {
            assert!(
                !passes(&[("host", host), ("origin", origin), ("sec-fetch-site", site)]),
                "{origin}"
            );
            assert!(!passes(&[("host", host), ("origin", origin)]), "{origin} without Sec-Fetch-Site");
        }
    }

    #[test]
    fn internal_token_is_refused_from_behind_the_proxy_or_a_public_peer() {
        use std::net::IpAddr;
        let mut proxied = axum::http::HeaderMap::new();
        proxied.insert("x-forwarded-for", "203.0.113.9".parse().unwrap());
        let direct = axum::http::HeaderMap::new();
        let lo: IpAddr = "127.0.0.1".parse().unwrap();
        let lan: IpAddr = "192.168.5.4".parse().unwrap();
        let ts: IpAddr = "100.89.33.65".parse().unwrap();
        let pub_ip: IpAddr = "203.0.113.9".parse().unwrap();
        let mapped: IpAddr = "::ffff:10.1.2.3".parse().unwrap();

        assert_eq!(internal_caller_check_with(&direct, Some(lo), false), Ok(()));
        assert_eq!(internal_caller_check_with(&direct, Some(lan), false), Ok(()));
        assert_eq!(internal_caller_check_with(&direct, Some(ts), false), Ok(()));
        assert_eq!(internal_caller_check_with(&direct, Some(mapped), false), Ok(()));
        assert_eq!(internal_caller_check_with(&direct, None, false), Ok(()));
        assert_eq!(
            internal_caller_check_with(&proxied, Some(lo), false),
            Err(UntrustedInternalCaller::Proxied)
        );
        assert_eq!(
            internal_caller_check_with(&direct, Some(pub_ip), false),
            Err(UntrustedInternalCaller::PublicPeer(pub_ip))
        );
        // Escape hatch lifts the proxy check only; a public peer is still out.
        assert_eq!(internal_caller_check_with(&proxied, Some(lo), true), Ok(()));
        assert_eq!(
            internal_caller_check_with(&proxied, Some(pub_ip), true),
            Err(UntrustedInternalCaller::PublicPeer(pub_ip))
        );
    }

    /// The AI-node allowlist is what keeps a compromised inference box from
    /// reaching the file API. Prefix rules are the failure mode to guard
    /// against: `/api/v1/internal/` is every user's files.
    #[test]
    fn ai_token_reaches_only_its_config_endpoint() {
        assert!(ai_token_path_allowed("/api/v1/internal/ai/worker-config"));
        for denied in [
            "/api/v1/internal/config",
            "/api/v1/internal/files",
            "/api/v1/internal/metadata/1",
            "/api/v1/internal/ai/worker-config/",
            "/api/v1/internal/ai/worker-config/../config",
            "/api/v1/internal",
            "/",
        ] {
            assert!(!ai_token_path_allowed(denied), "{denied} must be refused");
        }
        // Nothing may be added to the list without a matching middleware
        // review; handlers behind it see NOBODY_UID, so anything user-scoped
        // would 403/404 rather than serve the AI node.
        assert_eq!(AI_TOKEN_ALLOWED_PATHS.len(), 1);
    }

    #[test]
    fn missing_user_header_is_nobody_not_the_first_user() {
        let mut headers = axum::http::HeaderMap::new();
        assert_eq!(try_extract_uid(&headers), None);
        assert_eq!(extract_uid(&headers), NOBODY_UID);
        headers.insert("X-User-ID", "abc".parse().unwrap());
        assert_eq!(extract_uid(&headers), NOBODY_UID);
        headers.insert("X-User-ID", " 1001 ".parse().unwrap());
        assert_eq!(try_extract_uid(&headers), Some(1001));
    }

    /// The API layer must go through `check_visible` (or the `VisibleInode`
    /// extractor). `Inode::is_visible` ignores OIDC / NSS admins and ghost
    /// traversal, so a handler calling it directly answers 404 to people who
    /// should see the file — and the reverse mistake is a leak.
    #[test]
    fn api_layer_does_not_call_inode_is_visible_directly() {
        fn walk(dir: &std::path::Path, hits: &mut Vec<String>) {
            for entry in std::fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    walk(&path, hits);
                } else if path.extension().is_some_and(|e| e == "rs") {
                    let text = std::fs::read_to_string(&path).unwrap();
                    // Built at runtime so this test's own source does not match.
                    let needle = format!(".is_{}(", "visible");
                    for (n, line) in text.lines().enumerate() {
                        if line.contains(&needle) && !line.trim_start().starts_with("//") {
                            hits.push(format!("{}:{}", path.display(), n + 1));
                        }
                    }
                }
            }
        }
        let mut hits = Vec::new();
        walk(
            &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/api"),
            &mut hits,
        );
        assert!(
            hits.is_empty(),
            "use check_visible / VisibleInode instead of Inode::is_visible in: {hits:?}"
        );
    }

    #[test]
    fn client_ip_uses_the_proxy_appended_last_hop() {
        // Attacker-supplied first element must not become the rate-limit key.
        assert_eq!(
            client_ip_from(Some("1.2.3.4, 203.0.113.9"), None),
            "203.0.113.9"
        );
        assert_eq!(client_ip_from(Some("203.0.113.9"), None), "203.0.113.9");
        assert_eq!(client_ip_from(Some(" , "), Some("10.0.0.5")), "10.0.0.5");
        assert_eq!(client_ip_from(None, None), "unknown");
    }

    /// SC-6: in the no-auth mode a name the attacker could point here is not
    /// this site; an address, localhost and the configured names are.
    #[test]
    fn only_this_sites_names_are_its_hosts() {
        let public = Some("files.example");
        for host in [
            "files.example", "FILES.example:28080", "files.example.", "127.0.0.1:28080", "100.89.33.65",
            "[::1]:3000", "localhost:5173", "app.localhost", "nas.lan",
        ] {
            assert!(host_allowed(Some(host), public, &["nas.lan"]), "{host}");
        }
        for host in ["evil.example", "files.example.evil.example", "evil.example:28080", "localhost.evil.example", "bad host"] {
            assert!(!host_allowed(Some(host), public, &["nas.lan"]), "{host}");
        }
        assert!(host_allowed(None, public, &[]));
        assert!(!host_allowed(Some("files.example"), None, &[]));
    }

    /// SC-31: the forwarded headers are Caddy's only when the request carries
    /// Caddy's secret; a direct caller is its TCP peer.
    #[test]
    fn forwarded_addresses_count_only_from_the_proxy() {
        let headers = |pairs: &[(&'static str, &str)]| {
            let mut map = axum::http::HeaderMap::new();
            for (name, value) in pairs {
                map.insert(*name, value.parse().unwrap());
            }
            map
        };
        let forged = headers(&[("x-forwarded-for", "198.51.100.7")]);
        assert_eq!(client_address_for(&forged, Some("127.0.0.1"), Some("s3cret")), "127.0.0.1");
        let wrong = headers(&[("x-forwarded-for", "198.51.100.7"), ("x-rag-proxy", "guess")]);
        assert_eq!(client_address_for(&wrong, Some("127.0.0.1"), Some("s3cret")), "127.0.0.1");
        let proxied = headers(&[("x-forwarded-for", "1.2.3.4, 203.0.113.9"), ("x-rag-proxy", "s3cret")]);
        assert_eq!(client_address_for(&proxied, Some("127.0.0.1"), Some("s3cret")), "203.0.113.9");
        // Through the proxy but without the header: the peer.
        let bare = headers(&[("x-rag-proxy", "s3cret")]);
        assert_eq!(client_address_for(&bare, Some("127.0.0.1"), Some("s3cret")), "127.0.0.1");
        // No secret configured (a setup from before): as it was.
        assert_eq!(client_address_for(&forged, Some("127.0.0.1"), None), "198.51.100.7");
        assert_eq!(client_address_for(&headers(&[]), None, Some("s3cret")), "unknown");
    }

    /// SE-14: "came through the proxy" is the key and nothing else, and with
    /// no key configured nothing did (the address above believes the
    /// forwarded headers then; the no-auth operator does not).
    #[test]
    fn only_the_configured_key_is_through_the_proxy() {
        let with = |value: &str| {
            let mut map = axum::http::HeaderMap::new();
            map.insert("x-rag-proxy", value.parse().unwrap());
            map
        };
        assert!(carries_proxy_secret(&with("s3cret"), Some("s3cret")));
        assert!(!carries_proxy_secret(&with("s3cre"), Some("s3cret")));
        assert!(!carries_proxy_secret(&with("S3CRET"), Some("s3cret")));
        assert!(!carries_proxy_secret(&axum::http::HeaderMap::new(), Some("s3cret")));
        assert!(!carries_proxy_secret(&with("s3cret"), None));
        assert!(!carries_proxy_secret(&with(""), None));
        let mut forwarded = axum::http::HeaderMap::new();
        forwarded.insert("x-forwarded-for", "203.0.113.9".parse().unwrap());
        assert!(!carries_proxy_secret(&forwarded, Some("s3cret")));
    }
}

#[cfg(test)]
mod link_password_tests {
    use super::*;

    fn from(address: &str) -> axum::http::HeaderMap {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(CLIENT_ADDRESS_HEADER, address.parse().unwrap());
        headers
    }

    #[test]
    fn an_ipv6_visitor_is_one_key_for_its_whole_64() {
        let (_, a) = password_attempt_keys("share", "tok", &from("2001:db8:1:2:aaaa::1"));
        let (_, b) = password_attempt_keys("share", "tok", &from("2001:db8:1:2:bbbb:cccc:dddd:eeee"));
        let (_, other) = password_attempt_keys("share", "tok", &from("2001:db8:1:3::1"));
        assert_eq!(a, b);
        assert_ne!(a, other);
        let (_, v4) = password_attempt_keys("share", "tok", &from("198.51.100.7"));
        assert_eq!(v4, "share:tok:198.51.100.7");
    }

    /// SD-13: addresses that fail again and again make the link slow, not
    /// closed. A new visitor with the right password still gets in, and the
    /// failed ones are turned into waits rather than a refusal for all.
    #[tokio::test]
    async fn a_guessed_link_still_opens_for_the_right_password() {
        let hash = crate::common::util::hash_password("right");
        let link = "guessed-link";
        for i in 0..4 {
            let from_here = from(&format!("203.0.113.{i}"));
            // Each guesser stays within its own budget of 10. The link has
            // the 20 free failures by the end; the checks were not paced.
            for _ in 0..5 {
                let _ = check_link_password("share", link, &from_here, &hash, Some("wrong".into())).await;
            }
        }
        let reader = from("198.51.100.200");
        match check_link_password("share", link, &reader, &hash, Some("right".into())).await {
            LinkPasswordCheck::Right => {}
            LinkPasswordCheck::Wrong => panic!("the right password was refused"),
            LinkPasswordCheck::Throttled(_) => panic!("a new visitor was locked out"),
        }
        // Having got in once, the same visitor is no longer held back.
        match check_link_password("share", link, &reader, &hash, Some("right".into())).await {
            LinkPasswordCheck::Right => {}
            _ => panic!("a trusted visitor was held back"),
        }
    }

    /// One visitor still has its own small budget, and is turned away past it.
    #[tokio::test]
    async fn one_visitor_is_limited_to_its_own_budget() {
        let hash = crate::common::util::hash_password("right");
        let guesser = from("2001:db8:9:9::5");
        for _ in 0..10 {
            assert!(matches!(
                check_link_password("share", "own-budget", &guesser, &hash, Some("x".into())).await,
                LinkPasswordCheck::Wrong
            ));
        }
        // An address elsewhere in the /64 shares the count.
        let neighbour = from("2001:db8:9:9::77");
        assert!(matches!(
            check_link_password("share", "own-budget", &neighbour, &hash, Some("right".into())).await,
            LinkPasswordCheck::Throttled(_)
        ));
    }

    /// SE-74: attempts that arrive together are counted before any of them
    /// is checked. One source's budget is 10 failures; the guesses that were
    /// in flight when the 10th was recorded used to be checked as well.
    #[tokio::test]
    async fn concurrent_guesses_from_one_source_stay_within_its_budget() {
        use crate::common::util::PASSWORD_MAX_ATTEMPTS;
        let hash = crate::common::util::hash_password("right");
        let guesser = from("203.0.113.77");
        let tries = (0..24).map(|_| {
            check_link_password("share", "race-link-one-source", &guesser, &hash, Some("wrong".into()))
        });
        let results = futures::future::join_all(tries).await;
        let checked = results.iter().filter(|r| matches!(r, LinkPasswordCheck::Wrong)).count();
        let turned_away = results.iter().filter(|r| matches!(r, LinkPasswordCheck::Throttled(_))).count();
        assert!(checked <= PASSWORD_MAX_ATTEMPTS as usize, "{checked} guesses were checked");
        assert_eq!(checked + turned_away, 24);
    }

    /// A caller that goes away while its check runs still spent the guess:
    /// the check goes on in the blocking thread, so the budget does not get
    /// it back.
    #[tokio::test]
    async fn a_guess_that_is_dropped_while_it_is_checked_still_counts() {
        use crate::common::util::{failed_password_count, PASSWORD_MAX_ATTEMPTS};
        let hash = crate::common::util::hash_password("right");
        let guesser = from("203.0.113.78");
        let (_, client_key) = password_attempt_keys("share", "race-link-dropped", &guesser);
        for _ in 0..PASSWORD_MAX_ATTEMPTS {
            let attempt = check_link_password("share", "race-link-dropped", &guesser, &hash, Some("x".into()));
            // Polled once (so the check has started), then dropped.
            let _ = tokio::time::timeout(std::time::Duration::from_millis(1), attempt).await;
        }
        assert_eq!(failed_password_count(&client_key), PASSWORD_MAX_ATTEMPTS);
        assert!(matches!(
            check_link_password("share", "race-link-dropped", &guesser, &hash, Some("right".into())).await,
            LinkPasswordCheck::Throttled(_)
        ));
    }
}
