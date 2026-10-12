use crate::api::ApiState;
use crate::stores::session_store::{SessionRow, SessionSweep};
use crate::common::env::{env_optional_string, env_optional_u64, env_string};
use axum::extract::FromRef;
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Redirect},
};
use axum_extra::extract::cookie::{Cookie, Key, PrivateCookieJar, SameSite};
use openidconnect::{
    core::{
        CoreAuthenticationFlow, CoreGenderClaim, CoreIdToken, CoreJweContentEncryptionAlgorithm,
        CoreJwsSigningAlgorithm,
    },
    AdditionalClaims, AuthorizationCode, ClientId, ClientSecret, CsrfToken, IdToken, IssuerUrl,
    LogoutRequest, Nonce, PkceCodeChallenge, PkceCodeVerifier, PostLogoutRedirectUrl,
    ProviderMetadataWithLogout, RedirectUrl, Scope, TokenResponse,
};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use parking_lot::Mutex;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

const ENV_OIDC_ADMIN_ROLES: &str = "FS_OIDC_ADMIN_ROLES";

fn build_oidc_http_client() -> Result<Client, (StatusCode, String)> {
    static CLIENT: OnceLock<Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client.clone());
    }
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to initialize OIDC HTTP client: {}", e),
            )
        })?;
    Ok(CLIENT.get_or_init(|| client).clone())
}

/// Discovery output is static per issuer, so cache it instead of hitting the
/// IdP (discovery document + JWKS) on every login/callback/logout request.
/// Keyed by issuer URL so a config change takes effect within the TTL.
const PROVIDER_METADATA_TTL: Duration = Duration::from_secs(3600);

struct CachedProviderMetadata {
    issuer: String,
    fetched_at: Instant,
    metadata: ProviderMetadataWithLogout,
}

static PROVIDER_METADATA_CACHE: Mutex<Option<CachedProviderMetadata>> = Mutex::new(None);

async fn discover_provider_metadata(
    issuer_url: IssuerUrl,
    http_client: &Client,
) -> Result<ProviderMetadataWithLogout, String> {
    if let Some(cached) = PROVIDER_METADATA_CACHE.lock().as_ref() {
        if cached.issuer == issuer_url.as_str()
            && cached.fetched_at.elapsed() < PROVIDER_METADATA_TTL
        {
            return Ok(cached.metadata.clone());
        }
    }

    let metadata = ProviderMetadataWithLogout::discover_async(issuer_url.clone(), http_client)
        .await
        .map_err(|e| format!("OIDC Discovery failed: {:?}", e))?;

    *PROVIDER_METADATA_CACHE.lock() = Some(CachedProviderMetadata {
        issuer: issuer_url.as_str().to_string(),
        fetched_at: Instant::now(),
        metadata: metadata.clone(),
    });

    Ok(metadata)
}

// Configuration keys for OIDC (from system_config.db / env fallback)
const OIDC_ISSUER_URL: &str = "oidc_issuer_url";
const OIDC_CLIENT_ID: &str = "oidc_client_id";
const OIDC_CLIENT_SECRET: &str = "oidc_client_secret";
const OIDC_REDIRECT_URL: &str = "oidc_redirect_url";
const ENV_OIDC_ISSUER_URL: &str = "FS_OIDC_ISSUER_URL";
const ENV_OIDC_CLIENT_ID: &str = "FS_OIDC_CLIENT_ID";
const ENV_OIDC_CLIENT_SECRET: &str = "FS_OIDC_CLIENT_SECRET";
const ENV_OIDC_REDIRECT_URL: &str = "FS_OIDC_REDIRECT_URL";

/// An auth cookie's name, plain and with the `__Host-` prefix. The prefix
/// is used whenever the cookies are `Secure` (security-review-2026-10-06.md
/// SR-10): a browser takes a `__Host-` cookie only from https, with
/// `Secure`, `Path=/` and no `Domain`, so a page on another port of the
/// same host (cookies do not tell ports apart) cannot plant or replace it
/// over plain http. Changing the name logs everyone out once.
#[derive(Clone, Copy)]
pub(crate) struct AuthCookie {
    plain: &'static str,
    host_only: &'static str,
}

impl AuthCookie {
    /// The name in use: depends on [`cookie_secure`].
    pub(crate) fn name(self) -> &'static str {
        self.name_for(cookie_secure())
    }

    fn name_for(self, secure: bool) -> &'static str {
        if secure {
            self.host_only
        } else {
            self.plain
        }
    }
}

pub(crate) const COOKIE_SESSION: AuthCookie = AuthCookie {
    plain: "rag_session",
    host_only: "__Host-rag_session",
};
const COOKIE_CSRF: AuthCookie = AuthCookie {
    plain: "rag_csrf",
    host_only: "__Host-rag_csrf",
};
const COOKIE_NONCE: AuthCookie = AuthCookie {
    plain: "rag_nonce",
    host_only: "__Host-rag_nonce",
};
const COOKIE_RETURN_TO: AuthCookie = AuthCookie {
    plain: "rag_return_to",
    host_only: "__Host-rag_return_to",
};
const COOKIE_ID_TOKEN: AuthCookie = AuthCookie {
    plain: "rag_id_token",
    host_only: "__Host-rag_id_token",
};
/// PKCE code verifier for the login in flight. Lives in the encrypted jar
/// like the CSRF token and nonce; consumed by the callback.
const COOKIE_PKCE: AuthCookie = AuthCookie {
    plain: "rag_pkce",
    host_only: "__Host-rag_pkce",
};

pub(crate) struct SessionClaims {
    pub uid: u32,
    pub oidc_admin: bool,
    /// Unix seconds the session was issued at.
    pub issued_at: u64,
}

/// When an admin grant learned from a session issued at `issued_at` stops
/// counting: the moment that admin session itself expires.
pub(crate) fn admin_grant_until(issued_at: u64) -> u64 {
    issued_at.saturating_add(admin_session_max_age_secs())
}

/// Session cookie value: `v3:{id}`, where `id` is 32 random bytes
/// (base64url). The cookie is encrypted and authenticated by
/// `PrivateCookieJar`, but what makes it a session is the row its id names
/// in `auth_sessions` (security-review-2026-10-06.md SR-48): the cookie used
/// to carry the uid and role itself, so a logout only cleared the browser's
/// copy and every other copy stayed good until it expired. Deleting the row
/// ends them all.
///
/// The row keeps what the old payload had. `issued_at` bounds a session to
/// `FS_SESSION_MAX_AGE_SECONDS` (default 7 days), judged against the
/// current setting, and bumping `FS_SESSION_GENERATION` still invalidates
/// every outstanding session at once.
const SESSION_FORMAT_VERSION: &str = "v3";
const DEFAULT_SESSION_MAX_AGE_SECS: u64 = 7 * 24 * 60 * 60;
/// Admin sessions expire sooner. The `admin` flag is evaluated from the ID
/// token at login and then trusted for the life of the session — nothing
/// re-asks the IdP — so a role revoked in the IdP would otherwise stay in
/// force for the full 7 days (remaining.md 14). Expiring admin sessions after
/// `FS_ADMIN_SESSION_MAX_AGE_SECONDS` (default 1 h) forces a re-login, which
/// re-evaluates the roles; with an active IdP session that redirect is
/// silent. Non-admin sessions keep the long lifetime.
const DEFAULT_ADMIN_SESSION_MAX_AGE_SECS: u64 = 60 * 60;
/// Tolerated clock skew for sessions whose `issued_at` is in the future.
const SESSION_FUTURE_SKEW_SECS: u64 = 5 * 60;
/// Sessions one user keeps at once (browsers, devices, the mobile app). A
/// login past it logs out that user's oldest.
const MAX_SESSIONS_PER_UID: u32 = 32;

pub(crate) fn session_max_age_secs() -> u64 {
    env_optional_u64("FS_SESSION_MAX_AGE_SECONDS")
        .filter(|v| *v >= 60)
        .unwrap_or(DEFAULT_SESSION_MAX_AGE_SECS)
}

/// Lifetime of a session that carries the admin flag; never longer than the
/// ordinary session lifetime.
pub(crate) fn admin_session_max_age_secs() -> u64 {
    env_optional_u64("FS_ADMIN_SESSION_MAX_AGE_SECONDS")
        .filter(|v| *v >= 60)
        .unwrap_or(DEFAULT_ADMIN_SESSION_MAX_AGE_SECS)
        .min(session_max_age_secs())
}

fn session_generation() -> String {
    env_string("FS_SESSION_GENERATION", "").replace(':', "_")
}

fn unix_now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// What the store keeps for a session id: its SHA-256, so the database
/// alone does not give anyone a cookie.
fn session_id_hash(id: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(id.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The id in a session cookie's value, if it has the current shape. Older
/// shapes (`v2:{uid}:...`, which needed no row) are refused: their holders
/// log in once more.
fn session_id(value: &str) -> Option<&str> {
    let id = value.strip_prefix(SESSION_FORMAT_VERSION)?.strip_prefix(':')?;
    (!id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
        .then_some(id)
}

/// Start a session for `uid` and return the value for its cookie.
/// `oidc_sid` is the IdP's session, for a front-channel logout.
pub(crate) fn issue_session(
    state: &ApiState,
    uid: u32,
    oidc_admin: bool,
    oidc_sid: Option<&str>,
) -> Result<String, String> {
    use base64::Engine;
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let id = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
    let now = unix_now_secs();
    state
        .session_store
        .create(
            &session_id_hash(&id),
            &SessionRow {
                uid,
                oidc_admin,
                issued_at: now,
                generation: session_generation(),
            },
            oidc_sid,
            SessionSweep {
                issued_before: now.saturating_sub(session_max_age_secs()),
                admin_issued_before: now.saturating_sub(admin_session_max_age_secs()),
                max_per_uid: MAX_SESSIONS_PER_UID,
            },
        )
        .map_err(|error| error.to_string())?;
    Ok(format!("{SESSION_FORMAT_VERSION}:{id}"))
}

/// The session a cookie value stands for, while it is still one: its row
/// exists (no logout), its generation is current and it has not expired.
pub(crate) fn resolve_session(state: &ApiState, value: &str) -> Option<SessionClaims> {
    let id = session_id(value)?;
    let row = match state.session_store.get(&session_id_hash(id)) {
        Ok(row) => row?,
        Err(error) => {
            tracing::error!(source = "API", %error, "session lookup failed");
            return None;
        }
    };
    claims_from_row(
        &row,
        unix_now_secs(),
        SessionLifetimes {
            max_age_secs: session_max_age_secs(),
            admin_max_age_secs: admin_session_max_age_secs(),
        },
        &session_generation(),
    )
}

/// [`resolve_session`], with the session's binding for what outlives the
/// request.
pub(crate) fn resolve_session_binding(state: &ApiState, value: &str) -> Option<(SessionClaims, SessionBinding)> {
    let claims = resolve_session(state, value)?;
    let binding = SessionBinding {
        id_hash: session_id_hash(session_id(value)?),
        uid: claims.uid,
        was_admin: false,
    };
    Some((claims, binding))
}

/// The session a request came in with, for what outlives the request: an SSE
/// stream, the editor's WebSocket (security-review-2026-10-07.md SC-26). A
/// logout deleted the session's row (SR-48), but these were checked once when
/// they opened and went on for as long as the client kept them open. The id's
/// hash only, as the store keeps it.
#[derive(Clone, Debug)]
pub struct SessionBinding {
    pub(crate) id_hash: String,
    pub(crate) uid: u32,
    /// Whether the caller was an admin when the request came in. An admin's
    /// stream ends when that does: the admin streams decided it once, on
    /// connect (AUTH-1).
    pub(crate) was_admin: bool,
}

impl SessionBinding {
    /// Whether the session is still one (its row, its generation, its
    /// lifetime) and, if it came in as an admin, still an admin's.
    pub(crate) fn still_holds(&self, state: &ApiState) -> bool {
        let row = match state.session_store.get(&self.id_hash) {
            Ok(Some(row)) => row,
            Ok(None) => return false,
            Err(error) => {
                tracing::error!(source = "API", %error, "session lookup failed");
                return false;
            }
        };
        let lifetimes = SessionLifetimes {
            max_age_secs: session_max_age_secs(),
            admin_max_age_secs: admin_session_max_age_secs(),
        };
        let live = claims_from_row(&row, unix_now_secs(), lifetimes, &session_generation())
            .is_some_and(|claims| claims.uid == self.uid);
        live && (!self.was_admin || state.is_admin_uid(self.uid))
    }
}

/// How often a long connection looks at its session again. A logout also
/// tells them to look at once ([`announce_sessions_ended`]).
#[cfg(not(test))]
const SESSION_RECHECK: Duration = Duration::from_secs(30);
#[cfg(test)]
const SESSION_RECHECK: Duration = Duration::from_millis(200);

fn sessions_ended_channel() -> &'static tokio::sync::broadcast::Sender<()> {
    static CHANNEL: OnceLock<tokio::sync::broadcast::Sender<()>> = OnceLock::new();
    CHANNEL.get_or_init(|| tokio::sync::broadcast::channel(16).0)
}

/// Tell every long connection to look at its session now: some ended.
pub(crate) fn announce_sessions_ended() {
    let _ = sessions_ended_channel().send(());
}

/// Resolves once `binding` no longer holds: at the next look after a logout
/// (at once) or at the periodic one.
pub(crate) async fn session_ended(state: Arc<ApiState>, binding: SessionBinding) {
    let mut ended = sessions_ended_channel().subscribe();
    let mut recheck = tokio::time::interval_at(tokio::time::Instant::now() + SESSION_RECHECK, SESSION_RECHECK);
    recheck.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = recheck.tick() => {}
            // Lagged or not, look; the sender lives as long as the process.
            _ = ended.recv() => {}
        }
        if !binding.still_holds(&state) {
            return;
        }
    }
}

/// Resolves once authentication has been on since `binding` was made: at the
/// next look after the settings turned it on (at once, the settings tell the
/// connections) or at the periodic one.
pub(crate) async fn no_auth_ended(binding: crate::common::no_auth::NoAuthBinding) {
    let mut ended = sessions_ended_channel().subscribe();
    let mut recheck = tokio::time::interval_at(tokio::time::Instant::now() + SESSION_RECHECK, SESSION_RECHECK);
    recheck.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        if !binding.still_holds() {
            return;
        }
        tokio::select! {
            _ = recheck.tick() => {}
            _ = ended.recv() => {}
        }
    }
}

/// `response`, with an SSE body cut off when `ended` resolves; a plain answer
/// is returned as it is.
fn end_stream_when(
    response: axum::response::Response,
    ended: impl std::future::Future<Output = ()> + Send + 'static,
) -> axum::response::Response {
    let is_stream = response
        .headers()
        .get(axum::http::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("text/event-stream"));
    if !is_stream {
        return response;
    }
    use futures::StreamExt;
    let (parts, body) = response.into_parts();
    let body = body.into_data_stream().take_until(Box::pin(ended));
    axum::response::Response::from_parts(parts, axum::body::Body::from_stream(body))
}

/// `response`, with an SSE body cut off when the session it was opened with
/// ends. auth_middleware runs every session request's response through this,
/// so every stream (the file and photo events, the logs, the task queue, a
/// summary, a job) is held to the session without each having to ask.
pub(crate) fn end_streams_with_session(
    response: axum::response::Response,
    state: Arc<ApiState>,
    binding: SessionBinding,
) -> axum::response::Response {
    end_stream_when(response, session_ended(state, binding))
}

/// The same for a request let through with no sign-in: its stream ends when
/// authentication is turned on, so a tab opened as the operator does not go
/// on as one under the new rules (security-review-2026-10-12.md SE-30).
pub(crate) fn end_streams_with_no_auth(
    response: axum::response::Response,
    binding: crate::common::no_auth::NoAuthBinding,
) -> axum::response::Response {
    end_stream_when(response, no_auth_ended(binding))
}

/// End every session of `uid`: its rows, its admin grant, and its streams and
/// sockets (security-review-2026-10-07.md SC-33). Returns how many sessions
/// there were.
pub(crate) fn end_sessions_of(state: &ApiState, uid: u32) -> Result<usize, String> {
    let ended = state.session_store.delete_by_uid(uid).map_err(|error| error.to_string())?;
    state.oidc_admin_uids.revoke(uid);
    announce_sessions_ended();
    // The WebDAV logins the cache still answers for go first, or the next
    // /dav request with the old password would not reach the directory; and
    // a login already asking the directory is no longer mirrored into Samba
    // behind the row removed next (SE-28).
    crate::api::forget_webdav_logins_of(uid);
    // Their SMB password goes too: Samba keeps its own copy of the NT hash,
    // which the end of a session does not reach (SD-41).
    crate::api::smb::forget_user(uid, state.directory.clone());
    // The chat turns that run as this user (they outlive their request, so
    // the streams above do not reach them) (SD-42).
    let turns = crate::ai_chat::stop_turns_of(uid);
    if turns > 0 {
        tracing::info!(source = "API", uid, turns, "stopped the chat turns of a user whose sessions ended");
    }
    Ok(ended)
}

/// Admin: log a user out everywhere. Taking an account away at the IdP left
/// its sessions good for up to 7 days, and the only way to cut one was to
/// cut everyone's (FS_SESSION_GENERATION and a restart) (SC-33).
pub async fn end_user_sessions(
    State(state): State<Arc<ApiState>>,
    axum::extract::Path(uid): axum::extract::Path<u32>,
) -> axum::response::Response {
    match end_sessions_of(&state, uid) {
        Ok(ended) => {
            tracing::info!(source = "API", uid, ended, "an admin logged a user out of every session");
            axum::Json(serde_json::json!({ "uid": uid, "ended": ended })).into_response()
        }
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error).into_response(),
    }
}

/// How often the sessions' users are looked up in the directory.
const DEPARTED_SWEEP_INTERVAL: Duration = Duration::from_secs(5 * 60);

/// Every few minutes, log out the users the directory no longer has: an
/// account disabled or deleted at the IdP drops out of LDAP, and a login
/// found its uid there by name (`host_uid_for_login`), so this asks the same
/// place by uid (SC-33).
pub async fn sweep_departed_sessions(state: Arc<ApiState>) {
    let mut interval = tokio::time::interval_at(
        tokio::time::Instant::now() + DEPARTED_SWEEP_INTERVAL,
        DEPARTED_SWEEP_INTERVAL,
    );
    loop {
        interval.tick().await;
        sweep_departed_once(&state).await;
    }
}

/// One pass of [`sweep_departed_sessions`]. Whether the directory is there
/// to ask is looked at apart from the users: an admin group that is always
/// in it (`Directory::departed`). It used to be "none of the signed-in users
/// were found", which also hid a user who was the only one with a session
/// (security-review-2026-10-10.md SD-48).
pub(crate) async fn sweep_departed_once(state: &Arc<ApiState>) -> Vec<u32> {
    let uids = match state.session_store.uids() {
        Ok(uids) => uids,
        Err(error) => {
            tracing::warn!(source = "API", %error, "could not list the sessions' users");
            return Vec::new();
        }
    };
    let directory = state.directory.clone();
    let departed = tokio::task::spawn_blocking(move || {
        if directory.is_answering() == Some(false) {
            tracing::warn!(
                source = "API",
                "the directory does not answer (the admin group is not found); no one is logged out as departed until it does"
            );
        }
        // The SMB passwords of users who left and of those that got old (SD-41),
        // whether or not they still have a session.
        crate::api::smb::purge_stale_passwords(&directory);
        directory.departed(&uids)
    })
    .await
    .unwrap_or_default();
    for uid in &departed {
        match end_sessions_of(state, *uid) {
            Ok(ended) => tracing::info!(source = "API", uid, ended, "logged out a user the directory no longer has"),
            Err(error) => tracing::warn!(source = "API", uid, %error, "could not log out a departed user"),
        }
    }
    departed
}

/// Log out the session a cookie value stands for. Returns its uid.
pub(crate) fn end_session(state: &ApiState, value: &str) -> Option<u32> {
    let id = session_id(value)?;
    match state.session_store.delete(&session_id_hash(id)) {
        Ok(uid) => uid,
        Err(error) => {
            tracing::error!(source = "API", %error, "session logout failed");
            None
        }
    }
}

#[derive(Clone, Copy)]
struct SessionLifetimes {
    max_age_secs: u64,
    /// Applied instead of `max_age_secs` when the session carries the admin flag.
    admin_max_age_secs: u64,
}

fn claims_from_row(
    row: &SessionRow,
    now: u64,
    lifetimes: SessionLifetimes,
    expected_generation: &str,
) -> Option<SessionClaims> {
    if row.generation != expected_generation {
        return None;
    }
    if row.issued_at > now.saturating_add(SESSION_FUTURE_SKEW_SECS) {
        return None;
    }
    let max_age_secs = if row.oidc_admin {
        lifetimes.admin_max_age_secs.min(lifetimes.max_age_secs)
    } else {
        lifetimes.max_age_secs
    };
    if now.saturating_sub(row.issued_at) > max_age_secs {
        return None;
    }

    Some(SessionClaims {
        uid: row.uid,
        oidc_admin: row.oidc_admin,
        issued_at: row.issued_at,
    })
}

/// Whether a uid found by a name the IdP or the directory vouched for may
/// be logged in as (security-review-2026-10-06.md SR-8). The name goes
/// through NSS, where /etc/passwd comes before sssd: a directory user who
/// could choose `root` or `www-data` as a name would become that local
/// account, and uid 0 is an admin unconditionally. Only Authentik's LDAP
/// range passes, without the overflow ids (`nobody`, `(uid_t)-1`).
pub(crate) use crate::common::directory_accounts::directory_uid_allowed;
#[cfg(test)]
use crate::common::directory_accounts::directory_uid_allowed_from;

/// The host uid an OIDC login with `username` (preferred_username) becomes:
/// the directory account of exactly that name (SE-12), through
/// `directory_uid_for_name`.
fn host_uid_for_login(username: &str) -> Result<u32, (StatusCode, String)> {
    use crate::common::directory_accounts::{directory_uid_for_name, NameRefusal};
    directory_uid_for_name(username).map_err(|refusal| match refusal {
        NameRefusal::Malformed => {
            tracing::warn!(username = ?username, "refused a login whose name has @, a backslash or a control character");
            (StatusCode::FORBIDDEN, "The user name is not a plain account name.".to_string())
        }
        NameRefusal::NotFound => (
            StatusCode::FORBIDDEN,
            format!("User '{}' is not registered on the host system.", username),
        ),
        NameRefusal::OtherAccount => {
            tracing::warn!(username, "refused a login whose name the host resolves to an account of another name");
            (StatusCode::FORBIDDEN, format!("User '{}' is not the host's account of that name.", username))
        }
        NameRefusal::NotDirectory(uid) => {
            tracing::warn!(
                username,
                uid,
                "refused a login whose name is a local or system account, not a directory one"
            );
            (StatusCode::FORBIDDEN, format!("User '{}' is not a directory account.", username))
        }
    })
}

fn sanitize_return_to(value: Option<&str>) -> String {
    let fallback = || "/".to_string();
    let Some(value) = value else {
        return fallback();
    };
    let value = value.trim();
    // Control characters and backslashes are refused outright: browsers drop
    // tabs and newlines from a URL and read `\` as `/`, so `/<TAB>/evil.example`
    // was `//evil.example` — another site (PA-49). Other control characters
    // made the redirect's header value panic.
    if !value.starts_with('/') || value.chars().any(|c| c.is_control() || c == '\\') {
        return fallback();
    }
    // Resolved as a URL against a placeholder origin: whatever the browser
    // would make of it has to stay on that origin, and only its path, query
    // and fragment are kept.
    let base = url::Url::parse("http://return-to.invalid/").expect("a fixed URL");
    let Ok(target) = base.join(value) else {
        return fallback();
    };
    if target.origin() != base.origin() {
        return fallback();
    }
    let mut kept = target.path().to_string();
    if let Some(query) = target.query() {
        kept.push('?');
        kept.push_str(query);
    }
    if let Some(fragment) = target.fragment() {
        kept.push('#');
        kept.push_str(fragment);
    }
    if kept.starts_with("//") || kept.starts_with("/api/auth/") {
        return fallback();
    }
    if axum::http::HeaderValue::from_str(&kept).is_err() {
        return fallback();
    }
    kept
}

/// Whether auth cookies carry the `Secure` attribute, and with it the
/// `__Host-` names (SR-10). An https APP_PUBLIC_URL always does: the login
/// returns there, so a browser that holds the cookie is on https, and
/// without `Secure` it would send the cookie over plain http to the same
/// host too. Otherwise `FS_COOKIE_SECURE` decides, true when unset; the
/// setup writes false for an http APP_PUBLIC_URL, where a browser drops a
/// `Secure` cookie and no login could finish (warned at startup).
pub fn cookie_secure() -> bool {
    cookie_secure_from(
        env_optional_string("APP_PUBLIC_URL").as_deref(),
        crate::common::env::env_opt_out("FS_COOKIE_SECURE", true),
    )
}

fn cookie_secure_from(app_public_url: Option<&str>, fs_cookie_secure: bool) -> bool {
    app_public_url.is_some_and(is_https_url) || fs_cookie_secure
}

fn is_https_url(url: &str) -> bool {
    url.trim()
        .get(..8)
        .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https://"))
}

/// Said once when the API starts (SR-10): the session cookie of an http
/// deployment is readable on the network path and goes to any port of the
/// host, which nothing in the app can fix.
pub(crate) fn warn_if_cookies_are_not_secure(auth_enabled: bool) {
    let app_public_url = env_optional_string("APP_PUBLIC_URL");
    let opted_out = !crate::common::env::env_opt_out("FS_COOKIE_SECURE", true);
    if app_public_url.as_deref().is_some_and(is_https_url) {
        if opted_out {
            tracing::warn!(
                source = "API",
                "FS_COOKIE_SECURE=false is ignored: APP_PUBLIC_URL is https, so the auth cookies are Secure and named __Host-"
            );
        }
        return;
    }
    if auth_enabled && !cookie_secure() {
        tracing::warn!(
            source = "API",
            app_public_url = app_public_url.as_deref().unwrap_or("(unset)"),
            "the session cookie is sent without Secure over plain HTTP: anyone on the network path, \
             and any local user who can listen on this host's address at another port, can take a \
             session. Serve the app over https and set APP_PUBLIC_URL to the https URL"
        );
    }
}

/// An auth cookie with the attributes every one of them has. Name and
/// `Secure` come from one reading of [`cookie_secure`], so a `__Host-`
/// cookie is never built without `Secure`.
fn auth_cookie(cookie: AuthCookie, value: String) -> Cookie<'static> {
    let secure = cookie_secure();
    Cookie::build((cookie.name_for(secure), value))
        .path("/")
        .http_only(true)
        .secure(secure)
        .same_site(SameSite::Lax)
        .build()
}

fn build_logout_cookie(cookie: AuthCookie) -> Cookie<'static> {
    auth_cookie(cookie, String::new())
}

fn clear_auth_cookies(jar: PrivateCookieJar) -> PrivateCookieJar {
    jar.remove(build_logout_cookie(COOKIE_SESSION))
        .remove(build_logout_cookie(COOKIE_CSRF))
        .remove(build_logout_cookie(COOKIE_NONCE))
        .remove(build_logout_cookie(COOKIE_PKCE))
        .remove(build_logout_cookie(COOKIE_RETURN_TO))
        .remove(build_logout_cookie(COOKIE_ID_TOKEN))
}

fn build_post_logout_redirect_url(state: &AuthState) -> Option<PostLogoutRedirectUrl> {
    if let Some(public_url) = env_optional_string("APP_PUBLIC_URL") {
        let trimmed = public_url.trim_end_matches('/');
        if !trimmed.is_empty() {
            let mut public_url = url::Url::parse(trimmed).ok()?;
            public_url.set_path("/");
            public_url.set_query(None);
            public_url.set_fragment(None);
            return PostLogoutRedirectUrl::new(public_url.to_string()).ok();
        }
    }

    let redirect_url = get_oidc_param(
        state,
        OIDC_REDIRECT_URL,
        ENV_OIDC_REDIRECT_URL,
        "Missing redirect URL",
    )
    .ok()?;
    let mut redirect_url = url::Url::parse(&redirect_url).ok()?;
    redirect_url.set_path("/");
    redirect_url.set_query(None);
    redirect_url.set_fragment(None);

    PostLogoutRedirectUrl::new(redirect_url.to_string()).ok()
}

async fn build_oidc_logout_redirect(
    state: &AuthState,
    id_token_hint: Option<&str>,
) -> Option<url::Url> {
    let issuer_url = get_oidc_param(
        state,
        OIDC_ISSUER_URL,
        ENV_OIDC_ISSUER_URL,
        "Missing issuer URL",
    )
    .ok()?;
    let issuer_url = IssuerUrl::new(issuer_url).ok()?;
    let client_id = ClientId::new(
        get_oidc_param(
            state,
            OIDC_CLIENT_ID,
            ENV_OIDC_CLIENT_ID,
            "Missing client ID",
        )
        .ok()?,
    );

    let oidc_http_client = build_oidc_http_client().ok()?;
    let provider_metadata = match discover_provider_metadata(issuer_url, &oidc_http_client).await {
        Ok(metadata) => metadata,
        Err(err) => {
            tracing::error!(error = %err, "OIDC provider metadata discovery failed");
            return None;
        }
    };
    let end_session_endpoint = provider_metadata
        .additional_metadata()
        .end_session_endpoint
        .clone()?;

    let mut logout_request = LogoutRequest::from(end_session_endpoint).set_client_id(client_id);
    if let Some(id_token) = id_token_hint.and_then(|value| value.parse::<CoreIdToken>().ok()) {
        logout_request = logout_request.set_id_token_hint(&id_token);
    }
    if let Some(post_logout_redirect_uri) = build_post_logout_redirect_url(state) {
        logout_request = logout_request.set_post_logout_redirect_uri(post_logout_redirect_uri);
    }

    Some(logout_request.http_get_url())
}

#[derive(Clone)]
pub struct AuthState {
    pub api_state: Arc<ApiState>,
}

impl FromRef<AuthState> for Key {
    fn from_ref(state: &AuthState) -> Self {
        state.api_state.cookie_key.clone()
    }
}

fn get_oidc_param(
    state: &AuthState,
    db_key: &str,
    env_key: &str,
    missing_message: &str,
) -> Result<String, (StatusCode, String)> {
    if let Ok(Some(cfg)) = state.api_state.config_store.load() {
        let from_cfg = match db_key {
            OIDC_ISSUER_URL => cfg.oidc_issuer_url,
            OIDC_CLIENT_ID => cfg.oidc_client_id,
            OIDC_CLIENT_SECRET => cfg.oidc_client_secret,
            OIDC_REDIRECT_URL => cfg.oidc_redirect_url,
            _ => None,
        };
        if let Some(v) = from_cfg {
            let trimmed = v.trim().to_string();
            if !trimmed.is_empty() {
                return Ok(trimmed);
            }
        }
    }
    if let Some(trimmed) = env_optional_string(env_key) {
        return Ok(trimmed);
    }
    Err((
        StatusCode::INTERNAL_SERVER_ERROR,
        missing_message.to_string(),
    ))
}

#[derive(Deserialize)]
pub struct LoginQuery {
    pub return_to: Option<String>,
}

pub async fn login_handler(
    State(state): State<AuthState>,
    jar: PrivateCookieJar,
    Query(query): Query<LoginQuery>,
) -> Result<(PrivateCookieJar, Redirect), (StatusCode, String)> {
    // Check if auth is actually enabled
    // Discovery and Client setup
    let issuer_url = get_oidc_param(
        &state,
        OIDC_ISSUER_URL,
        ENV_OIDC_ISSUER_URL,
        "Missing issuer URL",
    )?;
    let issuer_url = IssuerUrl::new(issuer_url)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let client_id = ClientId::new(get_oidc_param(
        &state,
        OIDC_CLIENT_ID,
        ENV_OIDC_CLIENT_ID,
        "Missing client ID",
    )?);
    let client_secret = ClientSecret::new(get_oidc_param(
        &state,
        OIDC_CLIENT_SECRET,
        ENV_OIDC_CLIENT_SECRET,
        "Missing client secret",
    )?);
    let redirect_url = RedirectUrl::new(get_oidc_param(
        &state,
        OIDC_REDIRECT_URL,
        ENV_OIDC_REDIRECT_URL,
        "Missing redirect URL",
    )?)
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let oidc_http_client = build_oidc_http_client()?;
    let provider_metadata = discover_provider_metadata(issuer_url, &oidc_http_client)
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "OIDC provider metadata discovery failed");
            (StatusCode::INTERNAL_SERVER_ERROR, err)
        })?;

    let client = openidconnect::core::CoreClient::from_provider_metadata(
        provider_metadata,
        client_id,
        Some(client_secret),
    )
    .set_redirect_uri(redirect_url);

    // PKCE (S256). We are a confidential client, so this is defence in depth
    // against an intercepted authorization code rather than a requirement
    // (remaining.md 20): the code alone is useless without the verifier,
    // which never leaves this server's encrypted cookie jar.
    let (pkce_challenge, pkce_verifier) = PkceCodeChallenge::new_random_sha256();

    let (auth_url, csrf_token, nonce): (url::Url, CsrfToken, Nonce) = client
        .authorize_url(
            CoreAuthenticationFlow::AuthorizationCode,
            CsrfToken::new_random,
            Nonce::new_random,
        )
        .add_scope(Scope::new("openid".to_string()))
        .add_scope(Scope::new("profile".to_string()))
        .add_scope(Scope::new("email".to_string()))
        .add_scope(Scope::new("groups".to_string()))
        .set_pkce_challenge(pkce_challenge)
        .url();

    // Store CSRF token, Nonce, PKCE verifier, and the post-login destination in cookies.
    let return_to = sanitize_return_to(query.return_to.as_deref());
    let updated_jar = jar
        .add(auth_cookie(COOKIE_PKCE, pkce_verifier.secret().to_string()))
        .add(auth_cookie(COOKIE_CSRF, csrf_token.secret().to_string()))
        .add(auth_cookie(COOKIE_NONCE, nonce.secret().to_string()))
        .add(auth_cookie(COOKIE_RETURN_TO, return_to));

    Ok((updated_jar, Redirect::temporary(auth_url.as_str())))
}

#[derive(Deserialize)]
pub struct AuthCallbackQuery {
    pub code: String,
    pub state: String,
}

fn parse_env_admin_roles() -> Vec<String> {
    crate::common::env::env_raw(ENV_OIDC_ADMIN_ROLES)
        .map(|v| {
            v.split(',')
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default()
}

/// The non-standard claims this integration reads from the ID token. Typed
/// so they come out of the same signature + nonce verified path as the
/// standard claims instead of a hand-rolled base64 decode of the raw token
/// (remaining.md 22). Authentik emits both as arrays; some IdPs send a single
/// string, which `string_or_list` accepts too.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
struct RoleClaims {
    #[serde(default, deserialize_with = "string_or_list")]
    roles: Vec<String>,
    #[serde(default, deserialize_with = "string_or_list")]
    groups: Vec<String>,
    /// The IdP's session id (OIDC Front-Channel Logout), kept with our
    /// session so a front-channel logout that names it ends ours (SR-48).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sid: Option<String>,
}

impl AdditionalClaims for RoleClaims {}

/// `CoreIdToken` with [`RoleClaims`] attached; verified with the same
/// `CoreIdTokenVerifier` as the standard token.
type RoleIdToken = IdToken<
    RoleClaims,
    CoreGenderClaim,
    CoreJweContentEncryptionAlgorithm,
    CoreJwsSigningAlgorithm,
>;

fn string_or_list<'de, D>(deserializer: D) -> Result<Vec<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum StringOrList {
        One(String),
        Many(Vec<String>),
    }
    Ok(match Option::<StringOrList>::deserialize(deserializer)? {
        None => Vec::new(),
        Some(StringOrList::One(value)) => vec![value],
        Some(StringOrList::Many(values)) => values,
    })
}

fn has_oidc_admin_role(claims: &RoleClaims) -> bool {
    let expected_roles = parse_env_admin_roles();
    if expected_roles.is_empty() {
        return false;
    }
    claims
        .roles
        .iter()
        .chain(claims.groups.iter())
        .map(|role| role.trim().to_ascii_lowercase())
        .filter(|role| !role.is_empty())
        .any(|role| expected_roles.contains(&role))
}

pub async fn callback_handler(
    State(state): State<AuthState>,
    jar: PrivateCookieJar,
    Query(query): Query<AuthCallbackQuery>,
) -> Result<(PrivateCookieJar, Redirect), (StatusCode, String)> {
    let csrf_cookie = jar
        .get(COOKIE_CSRF.name())
        .ok_or((StatusCode::BAD_REQUEST, "Missing CSRF cookie".to_string()))?;
    let nonce_cookie = jar
        .get(COOKIE_NONCE.name())
        .ok_or((StatusCode::BAD_REQUEST, "Missing Nonce cookie".to_string()))?;
    let pkce_cookie = jar
        .get(COOKIE_PKCE.name())
        .ok_or((StatusCode::BAD_REQUEST, "Missing PKCE cookie".to_string()))?;

    if !crate::common::util::constant_time_eq(
        query.state.as_bytes(),
        csrf_cookie.value().as_bytes(),
    ) {
        return Err((StatusCode::BAD_REQUEST, "CSRF token mismatch".to_string()));
    }

    // Discovery and Client setup
    let issuer_url = get_oidc_param(
        &state,
        OIDC_ISSUER_URL,
        ENV_OIDC_ISSUER_URL,
        "Missing issuer URL",
    )?;
    let issuer_url = IssuerUrl::new(issuer_url)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let client_id = ClientId::new(get_oidc_param(
        &state,
        OIDC_CLIENT_ID,
        ENV_OIDC_CLIENT_ID,
        "Missing client ID",
    )?);
    let client_secret = ClientSecret::new(get_oidc_param(
        &state,
        OIDC_CLIENT_SECRET,
        ENV_OIDC_CLIENT_SECRET,
        "Missing client secret",
    )?);
    let redirect_url = RedirectUrl::new(get_oidc_param(
        &state,
        OIDC_REDIRECT_URL,
        ENV_OIDC_REDIRECT_URL,
        "Missing redirect URL",
    )?)
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let oidc_http_client = build_oidc_http_client()?;
    let provider_metadata = discover_provider_metadata(issuer_url, &oidc_http_client)
        .await
        .map_err(|err| {
            tracing::error!(error = %err, "OIDC provider metadata discovery failed");
            (StatusCode::INTERNAL_SERVER_ERROR, err)
        })?;

    let client = openidconnect::core::CoreClient::from_provider_metadata(
        provider_metadata,
        client_id,
        Some(client_secret),
    )
    .set_redirect_uri(redirect_url);

    // Exchange the code with a token
    let token_request = client
        .exchange_code(AuthorizationCode::new(query.code))
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("OIDC client error: {}", e),
            )
        })?
        .set_pkce_verifier(PkceCodeVerifier::new(pkce_cookie.value().to_string()));

    let token_response = token_request
        .request_async(&oidc_http_client)
        .await
        .map_err(|e| {
            let err = format!("OIDC Token exchange failed: {:?}", e);
            tracing::error!(error = %err, "OIDC token exchange failed");
            (StatusCode::INTERNAL_SERVER_ERROR, err)
        })?;

    let id_token = token_response.id_token().ok_or((
        StatusCode::INTERNAL_SERVER_ERROR,
        "Server did not return an ID token".to_string(),
    ))?;

    // Verify the claims
    let claims = id_token
        .claims(
            &client.id_token_verifier(),
            &Nonce::new(nonce_cookie.value().to_string()),
        )
        .map_err(|e| (StatusCode::UNAUTHORIZED, e.to_string()))?;

    // Extract the login identity. We map to a host uid by name, so the claim used
    // here MUST be the immutable, unique account identifier the directory (authentik
    // LDAP outpost) syncs to the host username — i.e. `preferred_username`.
    //
    // We deliberately do NOT fall back to `name` (display name) or `email`: those
    // are user-mutable / non-unique, so accepting them would let a low-privileged
    // account rename itself to a privileged user's login name and inherit that
    // uid's files and permissions. If `preferred_username` is absent, the IdP is
    // misconfigured for this integration and we refuse the login.
    //
    // Complete fix (follow-up): bind identity to the immutable `sub` via a
    // persistent sub→uid mapping rather than any name-shaped claim.
    let username = if let Some(u) = claims.preferred_username() {
        u.to_string()
    } else {
        return Err((
            StatusCode::INTERNAL_SERVER_ERROR,
            "ID token has no preferred_username claim; refusing to map identity by a mutable claim"
                .to_string(),
        ));
    };

    // Get the corresponding system UID: only a directory account (SR-8).
    let uid = host_uid_for_login(&username)?;

    // Re-verify the same token with the role claims typed in. Signature and
    // nonce are checked again (cheap: keys are cached with the provider
    // metadata), so admin status is derived only from verified claims.
    let role_token: RoleIdToken = id_token.to_string().parse().map_err(|e| {
        (
            StatusCode::UNAUTHORIZED,
            format!("ID token could not be re-parsed for role claims: {e}"),
        )
    })?;
    let role_claims = role_token
        .claims(
            &client.id_token_verifier(),
            &Nonce::new(nonce_cookie.value().to_string()),
        )
        .map_err(|e| (StatusCode::UNAUTHORIZED, e.to_string()))?;
    let oidc_admin = has_oidc_admin_role(role_claims.additional_claims());
    // The session row first: the admin grant follows only a session that
    // exists (SR-48).
    let session_value = issue_session(
        &state.api_state,
        uid,
        oidc_admin,
        role_claims.additional_claims().sid.as_deref(),
    )
    .map_err(|error| {
        tracing::error!(error = %error, "could not record the session");
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Could not start the session".to_string(),
        )
    })?;
    state
        .api_state
        .set_oidc_admin_uid(uid, oidc_admin, admin_grant_until(unix_now_secs()));

    tracing::info!(username, uid, oidc_admin, "successful login");

    let return_to = jar
        .get(COOKIE_RETURN_TO.name())
        .map(|cookie| sanitize_return_to(Some(cookie.value())))
        .unwrap_or_else(|| "/".to_string());

    let updated_jar = jar
        .remove(build_logout_cookie(COOKIE_CSRF))
        .remove(build_logout_cookie(COOKIE_NONCE))
        .remove(build_logout_cookie(COOKIE_PKCE))
        .remove(build_logout_cookie(COOKIE_RETURN_TO))
        .add(auth_cookie(COOKIE_SESSION, session_value))
        .add(auth_cookie(COOKIE_ID_TOKEN, id_token.to_string()));

    Ok((updated_jar, Redirect::temporary(return_to.as_str())))
}

/// Logging out is a POST from this site's own pages. As a GET, a link or an
/// image on any page logged the reader out of the app and of the IdP
/// (security-review-2026-10-07.md SC-29). auth_middleware lets /api/auth/
/// through without its own check, so this asks itself.
pub async fn logout_handler(
    State(state): State<AuthState>,
    headers: axum::http::HeaderMap,
    jar: PrivateCookieJar,
) -> axum::response::Response {
    if !crate::api::util::request_is_from_this_site(&headers) {
        return (StatusCode::FORBIDDEN, "Cross-origin request refused").into_response();
    }
    let id_token_hint = jar
        .get(COOKIE_ID_TOKEN.name())
        .map(|cookie| cookie.value().to_string());
    // The row goes, so every copy of the cookie stops working, not only
    // this browser's (SR-48). The admin grant is what SMB/FUSE/WebDAV go by,
    // so it ends with the logout rather than lingering until the session
    // would have expired.
    if let Some(uid) = jar
        .get(COOKIE_SESSION.name())
        .and_then(|cookie| end_session(&state.api_state, cookie.value()))
    {
        state.api_state.oidc_admin_uids.revoke(uid);
        // Its streams and sockets end now, not at their next look (SC-26).
        announce_sessions_ended();
    }
    let updated_jar = clear_auth_cookies(jar);
    // 303, so the browser follows with a GET: the IdP's end-session page is
    // a page, and a 307 would post to it.
    if let Some(logout_url) = build_oidc_logout_redirect(&state, id_token_hint.as_deref()).await {
        return (updated_jar, Redirect::to(logout_url.as_str())).into_response();
    }

    (updated_jar, Redirect::to("/")).into_response()
}

/// OIDC Front-Channel Logout: `iss` and `sid` name the IdP's session.
#[derive(Deserialize)]
pub struct FrontchannelLogoutQuery {
    pub iss: Option<String>,
    pub sid: Option<String>,
}

/// The IdP logs the user out of every application by loading this page in
/// an iframe, naming its session with `iss` and `sid`. The rows that session
/// opened end, with their admin grants (SR-48). Nothing else does: it used to
/// end the row of whatever session cookie came with the request too, and the
/// page is a GET by the spec, so a link on any page logged the reader out
/// (security-review-2026-10-07.md SC-29). The cookies are cleared only when
/// a session ended.
pub async fn frontchannel_logout_handler(
    State(state): State<AuthState>,
    jar: PrivateCookieJar,
    Query(query): Query<FrontchannelLogoutQuery>,
) -> axum::response::Response {
    let mut uids: Vec<u32> = Vec::new();
    if let Some(sid) = query.sid.as_deref().filter(|sid| !sid.is_empty() && sid.len() <= 256) {
        let issuer = get_oidc_param(&state, OIDC_ISSUER_URL, ENV_OIDC_ISSUER_URL, "").ok();
        if same_issuer(query.iss.as_deref(), issuer.as_deref()) {
            match state.api_state.session_store.delete_by_oidc_sid(sid) {
                Ok(found) => uids.extend(found),
                Err(error) => tracing::error!(source = "API", %error, "front-channel logout failed"),
            }
        }
    }
    if uids.is_empty() {
        return StatusCode::NO_CONTENT.into_response();
    }
    for uid in uids {
        state.api_state.oidc_admin_uids.revoke(uid);
    }
    announce_sessions_ended();
    (clear_auth_cookies(jar), StatusCode::NO_CONTENT).into_response()
}

/// Whether a front-channel logout's `iss` is the issuer we log in with (a
/// trailing slash aside). The spec sends `sid` only together with `iss`.
fn same_issuer(iss: Option<&str>, configured: Option<&str>) -> bool {
    match (iss, configured) {
        (Some(iss), Some(configured)) => {
            !iss.is_empty() && iss.trim_end_matches('/') == configured.trim_end_matches('/')
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PA-49: only a path on this site survives; what a browser would turn
    /// into another origin, and what would break the Location header, is "/".
    #[test]
    fn return_to_stays_on_this_site() {
        for kept in ["/", "/files?dir=%2Fa#top", "/photos/albums/3", "/日本語"] {
            let sanitized = sanitize_return_to(Some(kept));
            assert!(sanitized.starts_with('/') && !sanitized.starts_with("//"), "{kept} -> {sanitized}");
            assert!(axum::http::HeaderValue::from_str(&sanitized).is_ok());
        }
        assert_eq!(sanitize_return_to(Some("/files?dir=%2Fa#top")), "/files?dir=%2Fa#top");
        for refused in [
            "/\t/evil.example",
            "//evil.example",
            "/\\evil.example",
            "https://evil.example/",
            "/\u{0}x",
            "/a\u{7f}",
            "/a\r\nSet-Cookie: x",
            "/api/auth/login",
            "relative",
            "",
        ] {
            assert_eq!(sanitize_return_to(Some(refused)), "/", "{refused:?}");
        }
        assert_eq!(sanitize_return_to(None), "/");
    }

    const HOUR: SessionLifetimes = SessionLifetimes {
        max_age_secs: 3600,
        admin_max_age_secs: 3600,
    };

    fn row(uid: u32, oidc_admin: bool, issued_at: u64, generation: &str) -> SessionRow {
        SessionRow {
            uid,
            oidc_admin,
            issued_at,
            generation: generation.to_string(),
        }
    }

    #[test]
    fn a_session_row_counts_until_it_expires() {
        let session = row(1001, true, 1_000_000, "gen1");
        let claims = claims_from_row(&session, 1_000_100, HOUR, "gen1").unwrap();
        assert_eq!(claims.uid, 1001);
        assert!(claims.oidc_admin);
        assert_eq!(claims.issued_at, 1_000_000);

        // expired
        assert!(claims_from_row(&session, 1_000_000 + 3601, HOUR, "gen1").is_none());
        // generation bumped → every session invalid
        assert!(claims_from_row(&session, 1_000_100, HOUR, "gen2").is_none());
        // issued far in the future → reject
        assert!(claims_from_row(&session, 999_000, HOUR, "gen1").is_none());
        // small skew tolerated
        assert!(claims_from_row(&session, 999_900, HOUR, "gen1").is_some());
    }

    #[test]
    fn admin_sessions_expire_on_the_shorter_admin_lifetime() {
        let lifetimes = SessionLifetimes {
            max_age_secs: 7 * 24 * 3600,
            admin_max_age_secs: 3600,
        };
        let admin = row(1001, true, 1_000_000, "");
        let user = row(1002, false, 1_000_000, "");
        // Two hours later: the admin must log in again (roles re-evaluated),
        // the ordinary user is still signed in.
        let later = 1_000_000 + 2 * 3600;
        assert!(claims_from_row(&admin, later, lifetimes, "").is_none());
        assert!(claims_from_row(&user, later, lifetimes, "").is_some());
        assert!(claims_from_row(&admin, 1_000_000 + 3599, lifetimes, "").is_some());
        // A misconfigured admin lifetime longer than the session lifetime is
        // clamped rather than extending admin sessions.
        let inverted = SessionLifetimes {
            max_age_secs: 3600,
            admin_max_age_secs: 10 * 3600,
        };
        assert!(claims_from_row(&admin, later, inverted, "").is_none());
    }

    /// The cookie carries an id only. The old payloads (which needed no
    /// row) are refused.
    #[test]
    fn only_the_id_shape_is_read_from_the_cookie() {
        let id = "A".repeat(43);
        assert_eq!(session_id(&format!("v3:{id}")), Some(id.as_str()));
        assert_eq!(session_id("v3:abc-_09"), Some("abc-_09"));
        for refused in [
            "1000",
            "1000:admin",
            "v2:1000:user:5:",
            "v2:1000:admin:1700000000:",
            "v3:",
            "v3:a:b",
            "v3:a b",
            "v3a",
            &format!("v3:{}", "A".repeat(65)),
        ] {
            assert_eq!(session_id(refused), None, "{refused:?}");
        }
    }

    /// SR-48: a session lives in the store. Logging out deletes the row, so
    /// the same cookie value (any copy of it) no longer resolves; the IdP's
    /// front-channel logout ends the rows its session opened.
    #[tokio::test]
    async fn a_logout_ends_every_copy_of_the_session() {
        let state = crate::api::test_support::test_state();
        let value = issue_session(&state, 20_000, true, Some("idp-session")).unwrap();
        let claims = resolve_session(&state, &value).unwrap();
        assert_eq!((claims.uid, claims.oidc_admin), (20_000, true));
        // The database holds the id's hash, not the id.
        let id = session_id(&value).unwrap();
        assert!(state.session_store.get(id).unwrap().is_none());

        assert_eq!(end_session(&state, &value), Some(20_000));
        assert!(resolve_session(&state, &value).is_none());
        assert_eq!(end_session(&state, &value), None);

        // A value that names no row, and one forged from the old payload.
        assert!(resolve_session(&state, "v3:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA").is_none());
        assert!(resolve_session(&state, "v2:20000:admin:9999999999:").is_none());

        // Front channel: the IdP names its session.
        let a = issue_session(&state, 20_001, false, Some("idp-2")).unwrap();
        let b = issue_session(&state, 20_001, false, Some("idp-2")).unwrap();
        let other = issue_session(&state, 20_002, false, Some("idp-3")).unwrap();
        crate::common::env::set_for_test(ENV_OIDC_ISSUER_URL, Some("https://idp.example/app/"));
        let auth_state = AuthState { api_state: state.clone() };
        let call = |query: &str| {
            let request = axum::http::Request::get(format!("/api/auth/frontchannel-logout{query}"))
                .body(axum::body::Body::empty())
                .unwrap();
            let router = axum::Router::new()
                .route("/api/auth/frontchannel-logout", axum::routing::get(frontchannel_logout_handler))
                .with_state(auth_state.clone());
            async move {
                use tower::ServiceExt;
                router.oneshot(request).await.unwrap().status()
            }
        };
        // Another issuer, or no issuer: nothing ends.
        assert_eq!(call("?iss=https://evil.example/&sid=idp-2").await, StatusCode::NO_CONTENT);
        assert_eq!(call("?sid=idp-2").await, StatusCode::NO_CONTENT);
        assert!(resolve_session(&state, &a).is_some());
        assert_eq!(call("?iss=https://idp.example/app&sid=idp-2").await, StatusCode::NO_CONTENT);
        assert!(resolve_session(&state, &a).is_none() && resolve_session(&state, &b).is_none());
        assert!(resolve_session(&state, &other).is_some());
        crate::common::env::set_for_test(ENV_OIDC_ISSUER_URL, None);
    }

    /// SC-33: a user's sessions end together, and a departed user is the
    /// directory's answer for that user only, never for everyone at once.
    #[tokio::test]
    async fn a_users_sessions_can_be_ended_and_departed_users_are_found() {
        let state = crate::api::test_support::test_state();
        let a = issue_session(&state, 20_000, true, None).unwrap();
        let b = issue_session(&state, 20_000, false, None).unwrap();
        let other = issue_session(&state, 20_001, false, None).unwrap();
        state.set_oidc_admin_uid(20_000, true, unix_now_secs() + 3600);
        let response = end_user_sessions(State(state.clone()), axum::extract::Path(20_000)).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert!(resolve_session(&state, &a).is_none() && resolve_session(&state, &b).is_none());
        assert!(resolve_session(&state, &other).is_some());
        assert!(!state.oidc_admin_uids.is_admin(20_000));

    }

    /// SD-48: whether the directory is there is asked of the admin group, not
    /// guessed from the signed-in users, so a user who is the only one with a
    /// session is still found to be gone, and a directory that does not answer
    /// logs nobody out.
    #[tokio::test]
    async fn a_lone_departed_user_is_logged_out_and_a_silent_directory_logs_out_nobody() {
        use crate::common::directory_accounts::ScriptedDirectory;
        let mut state = crate::api::test_support::test_state();
        let alone = issue_session(&state, 20_020, false, None).unwrap();
        let script = ScriptedDirectory::of(&[20_001], Some(true));
        Arc::get_mut(&mut state).unwrap().directory = script.directory();
        // The directory answers and has not this user: the only session goes.
        assert_eq!(sweep_departed_once(&state).await, vec![20_020]);
        assert!(resolve_session(&state, &alone).is_none());
        // The directory is not answering: the same user is left alone.
        let again = issue_session(&state, 20_020, false, None).unwrap();
        *script.answers.lock() = Some(false);
        assert!(sweep_departed_once(&state).await.is_empty());
        assert!(resolve_session(&state, &again).is_some());
        // With no group to ask, it is the old guess: nobody found, so silent;
        // some found, so the others are gone.
        *script.answers.lock() = None;
        assert!(sweep_departed_once(&state).await.is_empty());
        let kept = issue_session(&state, 20_001, false, None).unwrap();
        assert_eq!(sweep_departed_once(&state).await, vec![20_020]);
        assert!(resolve_session(&state, &kept).is_some() && resolve_session(&state, &again).is_none());
    }

    /// SC-29: the front channel ends only what the IdP names. The session
    /// cookie a request carries is no sign the IdP sent it: a link on any
    /// page would log the reader out.
    #[tokio::test]
    async fn the_front_channel_leaves_the_cookies_session_alone() {
        use tower::ServiceExt;
        let state = crate::api::test_support::test_state();
        let value = issue_session(&state, 20_010, true, None).unwrap();
        state.set_oidc_admin_uid(20_010, true, unix_now_secs() + 3600);
        assert!(state.oidc_admin_uids.is_admin(20_010));
        let cookie = PrivateCookieJar::new(state.cookie_key.clone())
            .add(Cookie::new(COOKIE_SESSION.name(), value.clone()))
            .into_response()
            .headers()[axum::http::header::SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string();
        let router = axum::Router::new()
            .route("/api/auth/frontchannel-logout", axum::routing::get(frontchannel_logout_handler))
            .with_state(AuthState { api_state: state.clone() });
        let response = router
            .oneshot(
                axum::http::Request::get("/api/auth/frontchannel-logout")
                    .header(axum::http::header::COOKIE, cookie)
                    .body(axum::body::Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
        assert!(response.headers().get(axum::http::header::SET_COOKIE).is_none());
        assert!(resolve_session(&state, &value).is_some());
        assert!(state.oidc_admin_uids.is_admin(20_010));
    }

    #[test]
    fn role_claims_accept_string_or_list_and_match_case_insensitively() {
        let many: RoleClaims =
            serde_json::from_str(r#"{"groups":["Staff","rag-admins"],"roles":"Operator"}"#)
                .unwrap();
        assert_eq!(many.groups, vec!["Staff", "rag-admins"]);
        assert_eq!(many.roles, vec!["Operator"]);
        let none: RoleClaims = serde_json::from_str(r#"{"sub":"x"}"#).unwrap();
        assert!(none.groups.is_empty() && none.roles.is_empty());

        crate::common::env::set_for_test(ENV_OIDC_ADMIN_ROLES, Some("RAG-Admins, ops"));
        assert!(has_oidc_admin_role(&many));
        assert!(!has_oidc_admin_role(&none));
        crate::common::env::set_for_test(ENV_OIDC_ADMIN_ROLES, None);
        assert!(!has_oidc_admin_role(&many));
    }

    /// SR-8: a name the IdP vouched for becomes a uid only inside the
    /// directory's range. root, the system accounts and nobody are local
    /// accounts that a chosen user name would otherwise land on.
    #[test]
    fn only_directory_uids_can_be_logged_in_as() {
        let _start = crate::common::directory_accounts::UID_START_ENV.lock();
        for refused in [0, 1, 33, 999, 1000, 9_999, 65_534, 65_535, 4_294_967_294, u32::MAX] {
            assert!(!directory_uid_allowed_from(refused, 10_000), "{refused}");
        }
        for allowed in [10_000, 10_001, 12_345, 65_533, 70_000] {
            assert!(directory_uid_allowed_from(allowed, 10_000), "{allowed}");
        }

        crate::common::env::set_for_test("AUTHENTIK_LDAP_UID_START", Some("20000"));
        assert!(!directory_uid_allowed(10_001));
        assert!(directory_uid_allowed(20_000));
        // A start below the host's own accounts does not let them in.
        crate::common::env::set_for_test("AUTHENTIK_LDAP_UID_START", Some("0"));
        assert!(!directory_uid_allowed(0) && !directory_uid_allowed(999));
        assert!(directory_uid_allowed(1_000));
        crate::common::env::set_for_test("AUTHENTIK_LDAP_UID_START", None);
        assert!(!directory_uid_allowed(1_000) && directory_uid_allowed(10_000));

        // Through the real NSS: these names exist in /etc/passwd.
        for local in ["root", "nobody", "daemon"] {
            let (status, message) = host_uid_for_login(local).unwrap_err();
            assert_eq!(status, StatusCode::FORBIDDEN, "{local}");
            assert!(message.contains("not a directory account"), "{local}: {message}");
        }
        let (status, _) = host_uid_for_login("no-such-user-sr8").unwrap_err();
        assert_eq!(status, StatusCode::FORBIDDEN);
        // SE-12: a name sssd would split (`name@domain`) never reaches NSS.
        for split in ["root@authentik", "authentik\\root", "root\n"] {
            let (status, message) = host_uid_for_login(split).unwrap_err();
            assert_eq!(status, StatusCode::FORBIDDEN, "{split:?}");
            assert!(message.contains("not a plain account name"), "{split:?}: {message}");
        }
    }

    /// SR-10: an https APP_PUBLIC_URL makes the cookies Secure whatever
    /// FS_COOKIE_SECURE says; otherwise FS_COOKIE_SECURE decides.
    #[test]
    fn https_deployments_get_secure_host_only_cookies() {
        for https in ["https://files.example", "HTTPS://files.example:8443/", " https://x"] {
            assert!(cookie_secure_from(Some(https), false), "{https}");
            assert!(cookie_secure_from(Some(https), true), "{https}");
        }
        for http in ["http://100.89.33.65:28080", "httpsx", ""] {
            assert!(!cookie_secure_from(Some(http), false), "{http}");
            assert!(cookie_secure_from(Some(http), true), "{http}");
        }
        assert!(!cookie_secure_from(None, false));
        assert!(cookie_secure_from(None, true));

        assert_eq!(COOKIE_SESSION.name_for(true), "__Host-rag_session");
        assert_eq!(COOKIE_SESSION.name_for(false), "rag_session");
        // Every auth cookie takes the prefix with Secure, and what a browser
        // demands of a __Host- cookie: Secure, Path=/ and no Domain.
        for cookie in [COOKIE_SESSION, COOKIE_CSRF, COOKIE_NONCE, COOKIE_PKCE, COOKIE_RETURN_TO, COOKIE_ID_TOKEN] {
            assert_eq!(cookie.name_for(true), format!("__Host-{}", cookie.name_for(false)));
            let built = auth_cookie(cookie, "v".to_string());
            assert_eq!(built.name().starts_with("__Host-"), cookie_secure());
            assert_eq!(built.secure(), Some(cookie_secure()));
            assert_eq!(built.path(), Some("/"));
            assert_eq!(built.domain(), None);
            assert_eq!(built.http_only(), Some(true));
        }
    }

    #[test]
    fn logout_cookie_keeps_root_path_when_marked_for_removal() {
        let mut cookie = build_logout_cookie(COOKIE_SESSION);
        assert_eq!(cookie.path(), Some("/"));

        cookie.make_removal();

        assert_eq!(cookie.path(), Some("/"));
        assert!(cookie.to_string().contains("Max-Age=0"));
    }
}
