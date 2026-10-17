//! Sessions: what a session cookie stands for (a row in `auth_sessions`,
//! its generation and its lifetime), starting and ending one, and what holds
//! the long connections (an SSE stream, a chat turn, the editor's socket) to
//! the session they were opened from. The login and logout routes and the
//! cookies are the API's (`api::auth`).

use crate::common::env::{env_optional_u64, env_string};
use crate::services::context::AppContext;
use crate::stores::session_store::{SessionRow, SessionSweep};
use std::sync::Arc;
use std::time::Duration;

pub struct SessionClaims {
    pub uid: u32,
    pub oidc_admin: bool,
    /// Unix seconds the session was issued at.
    pub issued_at: u64,
}

/// When an admin grant learned from a session issued at `issued_at` stops
/// counting: the moment that admin session itself expires.
pub fn admin_grant_until(issued_at: u64) -> u64 {
    issued_at.saturating_add(admin_session_max_age_secs())
}

/// Session cookie value: `v3:{id}`, where `id` is 32 random bytes
/// (base64url). The cookie is encrypted and authenticated by
/// `PrivateCookieJar`, but what makes it a session is the row its id names
/// in `auth_sessions` (security-review-fixes-2026-10-06.md SR-48): the cookie used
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
/// force for the full 7 days. Expiring admin sessions after
/// `FS_ADMIN_SESSION_MAX_AGE_SECONDS` (default 1 h) forces a re-login, which
/// re-evaluates the roles; with an active IdP session that redirect is
/// silent. Non-admin sessions keep the long lifetime.
const DEFAULT_ADMIN_SESSION_MAX_AGE_SECS: u64 = 60 * 60;
/// Tolerated clock skew for sessions whose `issued_at` is in the future.
const SESSION_FUTURE_SKEW_SECS: u64 = 5 * 60;
/// Sessions one user keeps at once (browsers, devices, the mobile app). A
/// login past it logs out that user's oldest.
const MAX_SESSIONS_PER_UID: u32 = 32;

pub fn session_max_age_secs() -> u64 {
    env_optional_u64("FS_SESSION_MAX_AGE_SECONDS")
        .filter(|v| *v >= 60)
        .unwrap_or(DEFAULT_SESSION_MAX_AGE_SECS)
}

/// Lifetime of a session that carries the admin flag; never longer than the
/// ordinary session lifetime.
pub fn admin_session_max_age_secs() -> u64 {
    env_optional_u64("FS_ADMIN_SESSION_MAX_AGE_SECONDS")
        .filter(|v| *v >= 60)
        .unwrap_or(DEFAULT_ADMIN_SESSION_MAX_AGE_SECS)
        .min(session_max_age_secs())
}

pub(crate) fn session_generation() -> String {
    env_string("FS_SESSION_GENERATION", "").replace(':', "_")
}

pub(crate) fn unix_now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// What the store keeps for a session id: its SHA-256, so the database
/// alone does not give anyone a cookie.
pub(crate) fn session_id_hash(id: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(id.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The id in a session cookie's value, if it has the current shape. Older
/// shapes (`v2:{uid}:...`, which needed no row) are refused: their holders
/// log in once more.
pub(crate) fn session_id(value: &str) -> Option<&str> {
    let id = value.strip_prefix(SESSION_FORMAT_VERSION)?.strip_prefix(':')?;
    (!id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
        .then_some(id)
}

/// Start a session for `uid` and return the value for its cookie.
/// `oidc_sid` is the IdP's session, for a front-channel logout.
pub fn issue_session(
    state: &AppContext,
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
pub fn resolve_session(state: &AppContext, value: &str) -> Option<SessionClaims> {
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
pub fn resolve_session_binding(state: &AppContext, value: &str) -> Option<(SessionClaims, SessionBinding)> {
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
    pub id_hash: String,
    pub uid: u32,
    /// Whether the caller was an admin when the request came in. An admin's
    /// stream ends when that does: the admin streams decided it once, on
    /// connect (AUTH-1).
    pub was_admin: bool,
}

impl SessionBinding {
    /// Whether the session is still one (its row, its generation, its
    /// lifetime) and, if it came in as an admin, still an admin's.
    pub fn still_holds(&self, state: &AppContext) -> bool {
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
/// tells them to look at once ([`SessionNews::announce`]).
#[cfg(not(test))]
const SESSION_RECHECK: Duration = Duration::from_secs(30);
#[cfg(test)]
const SESSION_RECHECK: Duration = Duration::from_millis(200);

/// The news that sessions ended (a logout, authentication turned on), for
/// every long connection to look at its own at once. One is in the shared
/// handles.
#[derive(Clone)]
pub struct SessionNews(tokio::sync::broadcast::Sender<()>);

impl Default for SessionNews {
    fn default() -> Self {
        Self(tokio::sync::broadcast::channel(16).0)
    }
}

impl SessionNews {
    /// Tell every long connection to look at its session now: some ended.
    pub fn announce(&self) {
        let _ = self.0.send(());
    }
}

/// Resolves once `binding` no longer holds: at the next look after a logout
/// (at once) or at the periodic one.
pub async fn session_ended(state: Arc<AppContext>, binding: SessionBinding) {
    let mut ended = state.session_news.0.subscribe();
    let mut recheck = tokio::time::interval_at(tokio::time::Instant::now() + SESSION_RECHECK, SESSION_RECHECK);
    recheck.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            _ = recheck.tick() => {}
            // Lagged or not, look; the sender lives as long as the handles.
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
pub async fn no_auth_ended(
    news: SessionNews,
    auth: Arc<crate::common::no_auth::AuthSwitch>,
    binding: crate::common::no_auth::NoAuthBinding,
) {
    let mut ended = news.0.subscribe();
    let mut recheck = tokio::time::interval_at(tokio::time::Instant::now() + SESSION_RECHECK, SESSION_RECHECK);
    recheck.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        if !auth.holds(&binding) {
            return;
        }
        tokio::select! {
            _ = recheck.tick() => {}
            _ = ended.recv() => {}
        }
    }
}

/// Log out the session a cookie value stands for. Returns its uid.
pub fn end_session(state: &AppContext, value: &str) -> Option<u32> {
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
pub(crate) struct SessionLifetimes {
    pub(crate) max_age_secs: u64,
    /// Applied instead of `max_age_secs` when the session carries the admin flag.
    pub(crate) admin_max_age_secs: u64,
}

pub(crate) fn claims_from_row(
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

