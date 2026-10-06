use crate::api::ApiState;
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

pub(crate) const COOKIE_SESSION_NAME: &str = "rag_session";
const COOKIE_CSRF_NAME: &str = "rag_csrf";
const COOKIE_NONCE_NAME: &str = "rag_nonce";
const COOKIE_RETURN_TO_NAME: &str = "rag_return_to";
const COOKIE_ID_TOKEN_NAME: &str = "rag_id_token";
/// PKCE code verifier for the login in flight. Lives in the encrypted jar
/// like the CSRF token and nonce; consumed by the callback.
const COOKIE_PKCE_NAME: &str = "rag_pkce";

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

/// Session cookie payload format: `v2:{uid}:{role}:{issued_at_unix}:{generation}`.
///
/// The cookie is encrypted + authenticated by `PrivateCookieJar`, so these
/// fields cannot be forged; what they add is a *lifetime*. Because the cookie
/// key is persistent (`FS_COOKIE_KEY`) a leaked cookie would otherwise stay
/// valid until the key is rotated. `issued_at` bounds that to
/// `FS_SESSION_MAX_AGE_SECONDS` (default 7 days), and bumping
/// `FS_SESSION_GENERATION` invalidates every outstanding session at once
/// without touching the key.
const SESSION_FORMAT_VERSION: &str = "v2";
const DEFAULT_SESSION_MAX_AGE_SECS: u64 = 7 * 24 * 60 * 60;
/// Admin sessions expire sooner. The `admin` flag is evaluated from the ID
/// token at login and then trusted for the life of the cookie — nothing
/// re-asks the IdP — so a role revoked in the IdP would otherwise stay in
/// force for the full 7 days (remaining.md 14). Expiring admin sessions after
/// `FS_ADMIN_SESSION_MAX_AGE_SECONDS` (default 1 h) forces a re-login, which
/// re-evaluates the roles; with an active IdP session that redirect is
/// silent. Non-admin sessions keep the long lifetime.
const DEFAULT_ADMIN_SESSION_MAX_AGE_SECS: u64 = 60 * 60;
/// Tolerated clock skew for cookies whose `issued_at` is in the future.
const SESSION_FUTURE_SKEW_SECS: u64 = 5 * 60;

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

pub(crate) fn encode_session_value(uid: u32, oidc_admin: bool) -> String {
    encode_session_value_at(uid, oidc_admin, unix_now_secs(), &session_generation())
}

fn encode_session_value_at(uid: u32, oidc_admin: bool, issued_at: u64, generation: &str) -> String {
    format!(
        "{SESSION_FORMAT_VERSION}:{uid}:{}:{issued_at}:{generation}",
        if oidc_admin { "admin" } else { "user" }
    )
}

pub(crate) fn decode_session_value(value: &str) -> Option<SessionClaims> {
    decode_session_value_at(
        value,
        unix_now_secs(),
        SessionLifetimes {
            max_age_secs: session_max_age_secs(),
            admin_max_age_secs: admin_session_max_age_secs(),
        },
        &session_generation(),
    )
}

#[derive(Clone, Copy)]
struct SessionLifetimes {
    max_age_secs: u64,
    /// Applied instead of `max_age_secs` when the session carries the admin flag.
    admin_max_age_secs: u64,
}

/// Legacy `{uid}` / `{uid}:{role}` cookies (no issue time) are rejected: they
/// have no bounded lifetime, so users holding one simply log in again once.
fn decode_session_value_at(
    value: &str,
    now: u64,
    lifetimes: SessionLifetimes,
    expected_generation: &str,
) -> Option<SessionClaims> {
    let mut parts = value.split(':');
    if parts.next()? != SESSION_FORMAT_VERSION {
        return None;
    }
    let uid = parts.next()?.parse::<u32>().ok()?;
    let oidc_admin = matches!(
        parts.next()?.trim().to_ascii_lowercase().as_str(),
        "admin" | "true" | "1"
    );
    let issued_at = parts.next()?.parse::<u64>().ok()?;
    let generation = parts.next()?;
    if parts.next().is_some() || generation != expected_generation {
        return None;
    }
    if issued_at > now.saturating_add(SESSION_FUTURE_SKEW_SECS) {
        return None;
    }
    let max_age_secs = if oidc_admin {
        lifetimes.admin_max_age_secs.min(lifetimes.max_age_secs)
    } else {
        lifetimes.max_age_secs
    };
    if now.saturating_sub(issued_at) > max_age_secs {
        return None;
    }

    Some(SessionClaims {
        uid,
        oidc_admin,
        issued_at,
    })
}

/// The first uid Authentik's LDAP provider hands out (its `uid_start_number`,
/// AUTHENTIK_LDAP_UID_START in the setup). A directory account is this plus
/// the user's id in Authentik.
const DEFAULT_DIRECTORY_UID_START: u32 = 10_000;
/// Below this are the host's own accounts (login.defs `UID_MIN`), whatever
/// the start is set to.
const MIN_DIRECTORY_UID_START: u32 = 1_000;

fn directory_uid_start() -> u32 {
    env_optional_u64("AUTHENTIK_LDAP_UID_START")
        .and_then(|value| u32::try_from(value).ok())
        .unwrap_or(DEFAULT_DIRECTORY_UID_START)
        .max(MIN_DIRECTORY_UID_START)
}

/// Whether a uid found by a name the IdP or the directory vouched for may
/// be logged in as (security-review-2026-10-06.md SR-8). The name goes
/// through NSS, where /etc/passwd comes before sssd: a directory user who
/// could choose `root` or `www-data` as a name would become that local
/// account, and uid 0 is an admin unconditionally. Only Authentik's LDAP
/// range passes, without the overflow ids (`nobody`, `(uid_t)-1`).
pub(crate) fn directory_uid_allowed(uid: u32) -> bool {
    directory_uid_allowed_from(uid, directory_uid_start())
}

fn directory_uid_allowed_from(uid: u32, start: u32) -> bool {
    uid != 0 && uid >= start && !matches!(uid, 65_534 | 65_535 | 4_294_967_294 | u32::MAX)
}

/// The host uid an OIDC login with `username` (preferred_username) becomes.
fn host_uid_for_login(username: &str) -> Result<u32, (StatusCode, String)> {
    let Some(user) = users::get_user_by_name(username) else {
        return Err((
            StatusCode::FORBIDDEN,
            format!("User '{}' is not registered on the host system.", username),
        ));
    };
    let uid = user.uid();
    if !directory_uid_allowed(uid) {
        tracing::warn!(
            username,
            uid,
            "refused a login whose name is a local or system account, not a directory one"
        );
        return Err((
            StatusCode::FORBIDDEN,
            format!("User '{}' is not a directory account.", username),
        ));
    }
    Ok(uid)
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

/// Whether auth cookies carry the `Secure` attribute. Defaults to true so the
/// bearer session cookie is never transmitted over plaintext HTTP; set
/// `FS_COOKIE_SECURE=false` only for local HTTP development.
pub fn cookie_secure() -> bool {
    crate::common::env::env_opt_out("FS_COOKIE_SECURE", true)
}

fn build_logout_cookie(name: &'static str) -> Cookie<'static> {
    Cookie::build((name, ""))
        .path("/")
        .http_only(true)
        .secure(cookie_secure())
        .same_site(SameSite::Lax)
        .build()
}

fn clear_auth_cookies(jar: PrivateCookieJar) -> PrivateCookieJar {
    jar.remove(build_logout_cookie(COOKIE_SESSION_NAME))
        .remove(build_logout_cookie(COOKIE_CSRF_NAME))
        .remove(build_logout_cookie(COOKIE_NONCE_NAME))
        .remove(build_logout_cookie(COOKIE_PKCE_NAME))
        .remove(build_logout_cookie(COOKIE_RETURN_TO_NAME))
        .remove(build_logout_cookie(COOKIE_ID_TOKEN_NAME))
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
        .add(
            Cookie::build((COOKIE_PKCE_NAME, pkce_verifier.secret().to_string()))
                .path("/")
                .http_only(true)
                .secure(cookie_secure())
                .same_site(SameSite::Lax)
                .build(),
        )
        .add(
            Cookie::build((COOKIE_CSRF_NAME, csrf_token.secret().to_string()))
                .path("/")
                .http_only(true)
                .secure(cookie_secure())
                .same_site(SameSite::Lax)
                .build(),
        )
        .add(
            Cookie::build((COOKIE_NONCE_NAME, nonce.secret().to_string()))
                .path("/")
                .http_only(true)
                .secure(cookie_secure())
                .same_site(SameSite::Lax)
                .build(),
        )
        .add(
            Cookie::build((COOKIE_RETURN_TO_NAME, return_to))
                .path("/")
                .http_only(true)
                .secure(cookie_secure())
                .same_site(SameSite::Lax)
                .build(),
        );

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
        .get(COOKIE_CSRF_NAME)
        .ok_or((StatusCode::BAD_REQUEST, "Missing CSRF cookie".to_string()))?;
    let nonce_cookie = jar
        .get(COOKIE_NONCE_NAME)
        .ok_or((StatusCode::BAD_REQUEST, "Missing Nonce cookie".to_string()))?;
    let pkce_cookie = jar
        .get(COOKIE_PKCE_NAME)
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
    state
        .api_state
        .set_oidc_admin_uid(uid, oidc_admin, admin_grant_until(unix_now_secs()));

    tracing::info!(username, uid, oidc_admin, "successful login");

    // Create a simple session cookie with the UID.
    // In a real production system with high security requirements, this should be a signed JWT or a random session ID stored in Redis.
    // For this internal RAG system, a PrivateCookieJar (encrypted and signed) storing the UID directly is sufficient.
    let return_to = jar
        .get(COOKIE_RETURN_TO_NAME)
        .map(|cookie| sanitize_return_to(Some(cookie.value())))
        .unwrap_or_else(|| "/".to_string());

    let updated_jar = jar
        .remove(build_logout_cookie(COOKIE_CSRF_NAME))
        .remove(build_logout_cookie(COOKIE_NONCE_NAME))
        .remove(build_logout_cookie(COOKIE_PKCE_NAME))
        .remove(build_logout_cookie(COOKIE_RETURN_TO_NAME))
        .add(
            Cookie::build((COOKIE_SESSION_NAME, encode_session_value(uid, oidc_admin)))
                .path("/")
                .http_only(true)
                .secure(cookie_secure())
                .same_site(SameSite::Lax)
                .build(),
        )
        .add(
            Cookie::build((COOKIE_ID_TOKEN_NAME, id_token.to_string()))
                .path("/")
                .http_only(true)
                .secure(cookie_secure())
                .same_site(SameSite::Lax)
                .build(),
        );

    Ok((updated_jar, Redirect::temporary(return_to.as_str())))
}

pub async fn logout_handler(
    State(state): State<AuthState>,
    jar: PrivateCookieJar,
) -> impl IntoResponse {
    let id_token_hint = jar
        .get(COOKIE_ID_TOKEN_NAME)
        .map(|cookie| cookie.value().to_string());
    // The admin grant is what SMB/FUSE/WebDAV go by, so it ends with the
    // logout rather than lingering until the session would have expired.
    if let Some(session) = jar
        .get(COOKIE_SESSION_NAME)
        .and_then(|cookie| decode_session_value(cookie.value()))
    {
        state.api_state.oidc_admin_uids.revoke(session.uid);
    }
    let updated_jar = clear_auth_cookies(jar);
    if let Some(logout_url) = build_oidc_logout_redirect(&state, id_token_hint.as_deref()).await {
        return (updated_jar, Redirect::temporary(logout_url.as_str()));
    }

    (updated_jar, Redirect::temporary("/"))
}

pub async fn frontchannel_logout_handler(jar: PrivateCookieJar) -> impl IntoResponse {
    (clear_auth_cookies(jar), StatusCode::NO_CONTENT)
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

    #[test]
    fn session_value_round_trips_and_expires() {
        let value = encode_session_value_at(1001, true, 1_000_000, "gen1");
        let claims = decode_session_value_at(&value, 1_000_100, HOUR, "gen1").unwrap();
        assert_eq!(claims.uid, 1001);
        assert!(claims.oidc_admin);

        // expired
        assert!(decode_session_value_at(&value, 1_000_000 + 3601, HOUR, "gen1").is_none());
        // generation bumped → every session invalid
        assert!(decode_session_value_at(&value, 1_000_100, HOUR, "gen2").is_none());
        // issued far in the future → reject
        assert!(decode_session_value_at(&value, 999_000, HOUR, "gen1").is_none());
        // small skew tolerated
        assert!(decode_session_value_at(&value, 999_900, HOUR, "gen1").is_some());
    }

    #[test]
    fn admin_sessions_expire_on_the_shorter_admin_lifetime() {
        let lifetimes = SessionLifetimes {
            max_age_secs: 7 * 24 * 3600,
            admin_max_age_secs: 3600,
        };
        let admin = encode_session_value_at(1001, true, 1_000_000, "");
        let user = encode_session_value_at(1002, false, 1_000_000, "");
        // Two hours later: the admin must log in again (roles re-evaluated),
        // the ordinary user is still signed in.
        let later = 1_000_000 + 2 * 3600;
        assert!(decode_session_value_at(&admin, later, lifetimes, "").is_none());
        assert!(decode_session_value_at(&user, later, lifetimes, "").is_some());
        assert!(decode_session_value_at(&admin, 1_000_000 + 3599, lifetimes, "").is_some());
        // A misconfigured admin lifetime longer than the session lifetime is
        // clamped rather than extending admin sessions.
        let inverted = SessionLifetimes {
            max_age_secs: 3600,
            admin_max_age_secs: 10 * 3600,
        };
        assert!(decode_session_value_at(&admin, later, inverted, "").is_none());
    }

    #[test]
    fn legacy_session_values_are_rejected() {
        assert!(decode_session_value_at("1000", 10, HOUR, "").is_none());
        assert!(decode_session_value_at("1000:admin", 10, HOUR, "").is_none());
        assert!(decode_session_value_at("v2:1000:user:5", 10, HOUR, "").is_none());
        assert!(decode_session_value_at("v2:1000:user:5:", 10, HOUR, "").is_some());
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
    }

    #[test]
    fn logout_cookie_keeps_root_path_when_marked_for_removal() {
        let mut cookie = build_logout_cookie(COOKIE_SESSION_NAME);
        assert_eq!(cookie.path(), Some("/"));

        cookie.make_removal();

        assert_eq!(cookie.path(), Some("/"));
        assert!(cookie.to_string().contains("Max-Age=0"));
    }
}
