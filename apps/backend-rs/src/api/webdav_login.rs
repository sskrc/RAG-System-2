//! The WebDAV login: HTTP Basic credentials checked against the directory
//! (Authentik's LDAP), with a short cache of good logins, one directory
//! question per name and password at a time, and limits on failures per
//! client and per name (SR-9). `api::middleware::dav_middleware` asks it.

use super::*;

/// Why a WebDAV login did not give a uid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WebdavLoginFailure {
    /// The directory said no (wrong password, unknown name), or the name is
    /// not an account that may be logged in as (SR-8). Counted.
    Rejected,
    /// The directory could not be asked: down, or slower than
    /// `WEBDAV_LDAP_TIMEOUT`. Not counted, so an outage does not leave
    /// everybody locked out once it is over.
    Unavailable,
    /// Too many failures from this client or for this name; the directory
    /// was not asked (SR-9).
    Throttled { retry_after_secs: u64 },
}

fn ldap_escape_dn_value(value: &str) -> String {
    let mut escaped = String::new();
    for (idx, ch) in value.chars().enumerate() {
        match ch {
            ',' | '+' | '"' | '\\' | '<' | '>' | ';' | '=' => {
                escaped.push('\\');
                escaped.push(ch);
            }
            '#' if idx == 0 => escaped.push_str("\\#"),
            _ => escaped.push(ch),
        }
    }
    if escaped.ends_with(' ') {
        escaped.pop();
        escaped.push_str("\\ ");
    }
    escaped
}

fn authentik_ldap_config() -> Option<(String, String)> {
    let ldap_uri =
        env_optional_string("SSSD_LDAP_URI").unwrap_or_else(|| "ldap://127.0.0.1:389".to_string());
    let base_dn = env_optional_string("AUTHENTIK_LDAP_BASE_DN")
        .or_else(|| env_optional_string("SSSD_LDAP_SEARCH_BASE"))
        .unwrap_or_else(|| "DC=rag,DC=local".to_string());
    Some((ldap_uri, base_dn))
}

fn uid_from_ldap_entry(attrs: &std::collections::HashMap<String, Vec<String>>) -> Option<u32> {
    attrs
        .get("uidNumber")
        .and_then(|values| values.first())
        .and_then(|value| value.parse::<u32>().ok())
}

/// Whether the entry's `cn` is the name that was typed, byte for byte. The
/// directory compares a DN's value the way its matching rule says (case,
/// spacing, Unicode forms are the directory's to fold), and NSS compares what
/// sssd is set to; a login under a spelling the directory folds is not asked
/// to be the account whose name is that spelling (42d). The attribute's name
/// is matched without regard to case, as LDAP does.
fn cn_is(attrs: &std::collections::HashMap<String, Vec<String>>, name: &str) -> bool {
    attrs
        .iter()
        .filter(|(attribute, _)| attribute.eq_ignore_ascii_case("cn"))
        .any(|(_, values)| values.iter().any(|value| value == name))
}

struct WebdavAuthCacheEntry {
    uid: u32,
    expires_at: std::time::Instant,
}

/// Failed WebDAV logins allowed per client address in the window of
/// `api::password_limits` (5 minutes): the same budget as a share's password.
const WEBDAV_MAX_FAILURES_PER_CLIENT: u32 = crate::api::password_limits::PASSWORD_MAX_ATTEMPTS;

/// Failed logins allowed per user name in the window, from every client
/// together: what caps a guesser spread over many addresses. Low, because
/// the password is the user's SSO password; reaching it shuts that user out
/// of WebDAV until the window ends, not out of the Web UI.
const WEBDAV_MAX_FAILURES_PER_USER: u32 = 30;

/// How long one step with the directory (connect, bind, search) may take.
/// Without it a silent LDAP server held a blocking thread per request.
const WEBDAV_LDAP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// The client's, the name's, and the two together.
fn webdav_attempt_keys(username: &str, client: &str) -> (String, String, String) {
    let name: String = username.trim().to_lowercase().chars().take(256).collect();
    (
        format!("webdav-client:{client}"),
        format!("webdav-user:{name}"),
        format!("webdav-client-user:{client}:{name}"),
    )
}

/// A login that is with the directory, for the same credentials from the same
/// client to wait for (SE-74).
struct WebdavFlight {
    done: std::sync::Mutex<Option<Result<u32, WebdavLoginFailure>>>,
    ready: std::sync::Condvar,
}

type WebdavFlightKey = (String, [u8; 32]);

type WebdavFlights = std::sync::Mutex<std::collections::HashMap<WebdavFlightKey, Arc<WebdavFlight>>>;

/// What the WebDAV logins keep between requests, owned by the API's state
/// (architecture-review-2026-10-10.md AR-7): the good logins of the last
/// minute, the logins with the directory now, the forced logouts that
/// overtook them, and the failures counted per client and per name.
pub struct WebdavLogins {
    /// How long a verified credential stays valid without re-binding
    /// (`FS_WEBDAV_AUTH_CACHE_SECONDS`, 0 turns the cache off). A password
    /// change in Authentik is therefore honoured within this window at the
    /// latest.
    ttl: std::time::Duration,
    /// Successful WebDAV Basic-auth results, keyed by a salted fingerprint of
    /// the credentials (see `smb::credential_fingerprint`; never the password
    /// itself). WebDAV clients send the same credentials on every
    /// PROPFIND/GET, and binding to Authentik's LDAP outpost for each of them
    /// makes Authentik the bottleneck.
    cache: std::sync::Mutex<std::collections::HashMap<[u8; 32], WebdavAuthCacheEntry>>,
    flights: WebdavFlights,
    /// Counts the [`Self::forget`] calls, and `forgotten` holds which count
    /// was the last one for each uid. A login that was already asking the
    /// directory when its user's sessions ended is the one whose count is
    /// below that: its answer is neither cached nor mirrored into Samba,
    /// since the password it checked may be the one that was changed
    /// (SE-28). Per uid, so another user's logout does not take a login's
    /// answer away.
    sequence: std::sync::atomic::AtomicU64,
    forgotten: std::sync::Mutex<std::collections::HashMap<u32, u64>>,
    /// The failures per client, per name and per the two (SR-9).
    limits: crate::api::password_limits::PasswordLimits,
}

impl WebdavLogins {
    /// With the cache's lifetime from `FS_WEBDAV_AUTH_CACHE_SECONDS` (60 s).
    pub fn from_env() -> Self {
        let seconds = crate::common::env::env_u64("FS_WEBDAV_AUTH_CACHE_SECONDS", 60);
        Self::with_ttl(std::time::Duration::from_secs(seconds))
    }

    pub fn with_ttl(ttl: std::time::Duration) -> Self {
        Self {
            ttl,
            cache: Default::default(),
            flights: Default::default(),
            sequence: Default::default(),
            forgotten: Default::default(),
            limits: Default::default(),
        }
    }

    /// A WebDAV password check with the directory, counted against the client
    /// address and the user name (security-review-2026-10-06.md SR-9): past
    /// either budget it answers `Throttled` without asking LDAP, so the SSO
    /// password cannot be guessed online through /dav. Also whether the
    /// directory itself checked this password just now. A success the cache
    /// answered is `false`: the password may be
    /// one that was changed since, so it must not be copied anywhere (SE-28).
    pub(crate) fn login_verified(
        &self,
        username: &str,
        password: &str,
        client: &str,
    ) -> Result<(u32, bool), WebdavLoginFailure> {
        let verified = std::cell::Cell::new(false);
        let uid = self.login_with(username, password, client, |name, secret| {
            let (uid, by_directory) = self.cached_authentication(name, secret, authenticate_webdav_uncached)?;
            verified.set(by_directory);
            Ok(uid)
        })?;
        Ok((uid, verified.get()))
    }

    /// A login the directory checks now, never answered from the cache: for
    /// what must not rest on a password that may have been changed since (the
    /// SMB enable form copies it into Samba; security-leftovers-fixes-2026-10-30.md
    /// 46a). It is counted like [`Self::login_verified`] but does not share a flight
    /// with one, since the login ahead of it may have been answered by the
    /// cache. A forced logout that overtook it makes it `Unavailable`.
    pub(crate) fn login_fresh(&self, username: &str, password: &str, client: &str) -> Result<u32, WebdavLoginFailure> {
        self.login_fresh_with(username, password, client, authenticate_webdav_uncached)
    }

    fn login_fresh_with(
        &self,
        username: &str,
        password: &str,
        client: &str,
        uncached: impl FnOnce(&str, &str) -> Result<u32, WebdavLoginFailure>,
    ) -> Result<u32, WebdavLoginFailure> {
        self.login_counted(username, password, client, |name, secret| {
            let since = self.sequence.load(std::sync::atomic::Ordering::SeqCst);
            let uid = uncached(name, secret)?;
            if self.forgotten_since(uid, since) {
                return Err(WebdavLoginFailure::Unavailable);
            }
            Ok(uid)
        })
    }

    /// A WebDAV login for credentials that another login from the same client
    /// is already checking waits for that one's answer instead of being
    /// counted and checked again (SE-74). It is the same guess: it adds
    /// nothing for a guesser, and a client that opens many connections with
    /// one right password before the cache is warm (a sync tool's transfers,
    /// a NAT in front of several users) would otherwise be throttled by its
    /// own attempts in flight.
    fn login_with(
        &self,
        username: &str,
        password: &str,
        client: &str,
        authenticate: impl FnOnce(&str, &str) -> Result<u32, WebdavLoginFailure>,
    ) -> Result<u32, WebdavLoginFailure> {
        if username.trim().is_empty() || password.is_empty() {
            return Err(WebdavLoginFailure::Rejected);
        }
        let key = (client.to_string(), smb::credential_fingerprint(username, password));
        let flight = Arc::new(WebdavFlight {
            done: std::sync::Mutex::new(None),
            ready: std::sync::Condvar::new(),
        });
        let waiting_for = match self.flights.lock() {
            Ok(mut flights) => match flights.get(&key) {
                Some(ahead) => Some(ahead.clone()),
                None => {
                    flights.insert(key.clone(), flight.clone());
                    None
                }
            },
            // A table that cannot be trusted does not wait: every login counts.
            Err(_) => None,
        };
        if let Some(ahead) = waiting_for {
            let waited = ahead.done.lock().ok().and_then(|done| {
                ahead
                    .ready
                    .wait_timeout_while(done, WEBDAV_FLIGHT_MAX_WAIT, |done| done.is_none())
                    .ok()
                    .and_then(|(done, _)| *done)
            });
            return waited.unwrap_or(Err(WebdavLoginFailure::Unavailable));
        }
        let leader = WebdavFlightLeader { flights: &self.flights, key, flight, finished: false };
        let result = self.login_counted(username, password, client, authenticate);
        leader.finish(result)
    }

    fn login_counted(
        &self,
        username: &str,
        password: &str,
        client: &str,
        authenticate: impl FnOnce(&str, &str) -> Result<u32, WebdavLoginFailure>,
    ) -> Result<u32, WebdavLoginFailure> {
        if username.trim().is_empty() || password.is_empty() {
            return Err(WebdavLoginFailure::Rejected);
        }
        // Before the cache too: a cached password answered while the budget was
        // spent would tell a guesser which guess was right.
        let (client_key, user_key, pair_key) = webdav_attempt_keys(username, client);
        // The attempt is counted against the three keys before the directory is
        // asked (SE-74), so logins that arrive together cannot all pass a count
        // that none of them has added to yet.
        let mut attempt = self
            .limits
            .reserve(&[
                (&client_key, Some(WEBDAV_MAX_FAILURES_PER_CLIENT)),
                (&user_key, Some(WEBDAV_MAX_FAILURES_PER_USER)),
                (&pair_key, None),
            ])
            .map_err(|retry_after_secs| WebdavLoginFailure::Throttled { retry_after_secs })?;
        attempt.start_check();
        let result = authenticate(username, password);
        match result {
            // A success takes back the failures this client made for this name
            // only: the right user's slips before the right password, which
            // behind a NAT would otherwise lock out everyone there. It used to
            // clear the client's whole count, so a guesser with an account of
            // their own reset it with their own password every few tries and
            // sprayed everyone's at the per-name rate (security-review-2026-10-07.md
            // SC-28). Other names' failures stay until the window ends. The
            // name's own count takes back this attempt alone; the pair's count
            // (which holds it too) is what the client gets back.
            Ok(_) => {
                attempt.give_back(&[&user_key]);
                self.limits.forgive(&client_key, self.limits.failed_count(&pair_key));
                self.limits.clear(&pair_key);
            }
            Err(WebdavLoginFailure::Rejected) => attempt.keep(),
            // An outage counts against nobody.
            Err(_) => attempt.give_back_all(),
        }
        result
    }

    /// Whether the sessions of `uid` were ended by force after `since`, a value
    /// of `sequence` read before the directory was asked.
    fn forgotten_since(&self, uid: u32, since: u64) -> bool {
        self.forgotten.lock().map_or(true, |forgotten| forgotten.get(&uid).is_some_and(|at| *at > since))
    }

    /// The uid of a login and whether the directory answered it (`false` when
    /// it came from the cache, or a forced logout overtook it).
    fn cached_authentication(
        &self,
        username: &str,
        password: &str,
        uncached: impl FnOnce(&str, &str) -> Result<u32, WebdavLoginFailure>,
    ) -> Result<(u32, bool), WebdavLoginFailure> {
        if self.ttl.is_zero() {
            let since = self.sequence.load(std::sync::atomic::Ordering::SeqCst);
            let uid = uncached(username, password)?;
            return Ok((uid, !self.forgotten_since(uid, since)));
        }
        let fingerprint = smb::credential_fingerprint(username, password);
        let now = std::time::Instant::now();
        if let Ok(cache) = self.cache.lock() {
            if let Some(entry) = cache.get(&fingerprint) {
                if entry.expires_at > now {
                    return Ok((entry.uid, false));
                }
            }
        }
        let since = self.sequence.load(std::sync::atomic::Ordering::SeqCst);
        let uid = uncached(username, password)?;
        if let Ok(mut cache) = self.cache.lock() {
            // Read under the lock, as `forget` takes it after noting the
            // logout.
            if self.forgotten_since(uid, since) {
                return Ok((uid, false));
            }
            cache.retain(|_, entry| entry.expires_at > now);
            cache.insert(fingerprint, WebdavAuthCacheEntry { uid, expires_at: now + self.ttl });
        }
        Ok((uid, true))
    }

    /// Drop the cached WebDAV logins of `uid`. Called when its sessions are
    /// ended by force: the cache outlives a password change by up to its TTL,
    /// and what it answers for the old password is what the end of the
    /// sessions has to take back (security-review-fixes-2026-10-12.md SE-28).
    pub(crate) fn forget(&self, uid: u32) {
        let at = self.sequence.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        if let Ok(mut forgotten) = self.forgotten.lock() {
            forgotten.insert(uid, at);
        }
        if let Ok(mut cache) = self.cache.lock() {
            cache.retain(|_, entry| entry.uid != uid);
        }
    }
}

/// The login that goes to the directory for its credentials. It hands its
/// answer to the logins that waited, also when it is dropped without one (a
/// panic): they then answer `Unavailable`, which counts against nobody.
struct WebdavFlightLeader<'a> {
    flights: &'a WebdavFlights,
    key: WebdavFlightKey,
    flight: Arc<WebdavFlight>,
    finished: bool,
}

impl WebdavFlightLeader<'_> {
    fn finish(mut self, result: Result<u32, WebdavLoginFailure>) -> Result<u32, WebdavLoginFailure> {
        self.publish(result);
        result
    }

    fn publish(&mut self, result: Result<u32, WebdavLoginFailure>) {
        self.finished = true;
        if let Ok(mut flights) = self.flights.lock() {
            flights.remove(&self.key);
        }
        if let Ok(mut done) = self.flight.done.lock() {
            *done = Some(result);
        }
        self.flight.ready.notify_all();
    }
}

impl Drop for WebdavFlightLeader<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.publish(Err(WebdavLoginFailure::Unavailable));
        }
    }
}

/// The longest a login waits for the one with the directory for the same
/// credentials: past a few steps of `WEBDAV_LDAP_TIMEOUT` it has failed to
/// answer, and the waiting login says so.
const WEBDAV_FLIGHT_MAX_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// A WebDAV login, with its password mirrored into Samba by `mirror` when the
/// directory itself checked it just now: not for a success the cache
/// answered, nor one a forced logout overtook
/// (`WebdavLogins::cached_authentication`). That password may be the one
/// that was changed, and the logout took its SMB copy away (SE-28). What is
/// left is a login that passed the directory's check just before a logout
/// and whose `mirror` starts after the passdb's row was removed; it is as
/// wide as the SMB tools take to start.
pub(crate) fn mirror_verified_login(
    login: Result<(u32, bool), WebdavLoginFailure>,
    password: &str,
    mirror: impl FnOnce(u32, &str),
) -> Result<u32, WebdavLoginFailure> {
    if let Ok((uid, true)) = login {
        mirror(uid, password);
    }
    login.map(|(uid, _)| uid)
}

fn authenticate_webdav_uncached(username: &str, password: &str) -> Result<u32, WebdavLoginFailure> {
    let (ldap_uri, base_dn) = authentik_ldap_config().ok_or(WebdavLoginFailure::Unavailable)?;
    authenticate_with_ldap(&ldap_uri, &base_dn, username, password, WEBDAV_LDAP_TIMEOUT)
}

fn authenticate_with_ldap(
    ldap_uri: &str,
    base_dn: &str,
    username: &str,
    password: &str,
    timeout: std::time::Duration,
) -> Result<u32, WebdavLoginFailure> {
    authenticate_with_ldap_via(
        ldap_uri,
        base_dn,
        username,
        password,
        timeout,
        crate::common::directory_accounts::directory_uid_for_name,
    )
}

/// The login of `authenticate_with_ldap`, with the name-to-uid lookup of the
/// host (`directory_uid_for_name`) given by the caller so a test can stand in
/// for NSS.
///
/// The bind proves the password of the directory entry `cn=<name>`; the uid
/// the request then runs as has to be that entry's, not whatever NSS happens
/// to answer for the same string (security-review-2026-10-12.md SE-13). So the
/// name is read by NSS only as an account of exactly that name, and when NSS
/// has one, the bound entry's own uidNumber has to be the same uid. A name
/// NSS does not know takes the entry's uidNumber.
fn authenticate_with_ldap_via(
    ldap_uri: &str,
    base_dn: &str,
    username: &str,
    password: &str,
    timeout: std::time::Duration,
    resolve: impl FnOnce(&str) -> Result<u32, crate::common::directory_accounts::NameRefusal>,
) -> Result<u32, WebdavLoginFailure> {
    use crate::common::directory_accounts::{login_name_is_plain, NameRefusal};
    let unavailable = |step: &str, error: ldap3::LdapError| {
        tracing::warn!(source = "API", step, %error, "WebDAV login: the directory did not answer");
        WebdavLoginFailure::Unavailable
    };
    let name = username.trim();
    // `@`, a backslash or a control character is what sssd splits a name on
    // (and a DN reads differently): never put such a name to the directory.
    if !login_name_is_plain(name) {
        tracing::warn!(source = "API", username = name, "refused a WebDAV login whose name is not a plain account name");
        return Err(WebdavLoginFailure::Rejected);
    }
    let user_dn = format!("cn={},ou=users,{}", ldap_escape_dn_value(name), base_dn);

    let settings = ldap3::LdapConnSettings::new().set_conn_timeout(timeout);
    let mut ldap = ldap3::LdapConn::with_settings(settings, ldap_uri)
        .map_err(|error| unavailable("connect", error))?;
    let bind = ldap
        .with_timeout(timeout)
        .simple_bind(&user_dn, password)
        .map_err(|error| unavailable("bind", error))?;
    if bind.rc != 0 {
        return Err(WebdavLoginFailure::Rejected);
    }

    // The uidNumber of the entry that was bound, read over the bound
    // connection; none when the entry's `cn` is not the name that was typed
    // (the directory matched it under another spelling: 42d).
    let mut bound_uid = || -> Result<Option<u32>, WebdavLoginFailure> {
        let ldap3::SearchResult(entries, result) = ldap
            .with_timeout(timeout)
            .search(&user_dn, ldap3::Scope::Base, "(objectClass=*)", vec!["uidNumber", "cn"])
            .map_err(|error| unavailable("search", error))?;
        if result.rc != 0 {
            return Err(WebdavLoginFailure::Rejected);
        }
        Ok(entries.into_iter().map(ldap3::SearchEntry::construct).find_map(|entry| {
            if !cn_is(&entry.attrs, name) {
                tracing::warn!(
                    source = "API",
                    username = name,
                    "refused a WebDAV login whose bound directory entry is not named exactly as typed"
                );
                return None;
            }
            uid_from_ldap_entry(&entry.attrs)
        }))
    };
    let uid = match resolve(name) {
        Ok(host_uid) => {
            // NSS answered with the account of this very name; it has to be
            // the entry that was bound.
            if bound_uid()? != Some(host_uid) {
                tracing::warn!(
                    source = "API",
                    username = name,
                    uid = host_uid,
                    "refused a WebDAV login whose bound directory entry is not the account NSS has under that name"
                );
                return Err(WebdavLoginFailure::Rejected);
            }
            host_uid
        }
        Err(NameRefusal::NotFound) => {
            let uid = bound_uid()?.ok_or(WebdavLoginFailure::Rejected)?;
            // The range check (SR-8) the name lookup would have made.
            if !auth::directory_uid_allowed(uid) {
                tracing::warn!(
                    source = "API",
                    username = name,
                    uid,
                    "refused a WebDAV login whose directory entry has a local or system uid"
                );
                return Err(WebdavLoginFailure::Rejected);
            }
            uid
        }
        Err(refusal) => {
            // A local or system account (SR-8), an account of another name
            // reached through an alias, or a name that is not plain.
            tracing::warn!(
                source = "API",
                username = name,
                ?refusal,
                "refused a WebDAV login whose name the host does not resolve to a directory account of that name"
            );
            return Err(WebdavLoginFailure::Rejected);
        }
    };
    Ok(uid)
}

#[cfg(test)]
mod webdav_login_tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use std::io::{Read, Write};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    use tower::ServiceExt;

    /// One BER element: tag, definite length, content.
    fn tlv(tag: u8, content: &[u8]) -> Vec<u8> {
        let mut out = vec![tag];
        match content.len() {
            len @ 0..=127 => out.push(len as u8),
            len @ 128..=255 => out.extend([0x81, len as u8]),
            len => out.extend([0x82, (len >> 8) as u8, len as u8]),
        }
        out.extend_from_slice(content);
        out
    }

    fn ldap_result(tag: u8, rc: u8) -> Vec<u8> {
        tlv(tag, &[tlv(0x0a, &[rc]), tlv(0x04, b""), tlv(0x04, b"")].concat())
    }

    /// One LDAPMessage off the wire: its message id, operation tag and the
    /// operation's content.
    fn read_message(stream: &mut std::net::TcpStream) -> Option<(Vec<u8>, u8, Vec<u8>)> {
        fn length(bytes: &[u8]) -> (usize, usize) {
            if bytes[0] < 0x80 {
                (bytes[0] as usize, 1)
            } else {
                let count = (bytes[0] & 0x7f) as usize;
                (bytes[1..=count].iter().fold(0usize, |len, byte| (len << 8) | *byte as usize), 1 + count)
            }
        }
        let mut head = [0u8; 2];
        stream.read_exact(&mut head).ok()?;
        let len = if head[1] < 0x80 {
            head[1] as usize
        } else {
            let mut bytes = vec![0u8; (head[1] & 0x7f) as usize];
            stream.read_exact(&mut bytes).ok()?;
            bytes.iter().fold(0usize, |len, byte| (len << 8) | *byte as usize)
        };
        let mut content = vec![0u8; len];
        stream.read_exact(&mut content).ok()?;
        let id_len = content[1] as usize;
        let op = 2 + id_len;
        let (_, header) = length(&content[op + 1..]);
        Some((content[2..op].to_vec(), content[op], content[op + 1 + header..].to_vec()))
    }

    /// The name in a bind request's DN (`cn=<name>,...`): the request is a
    /// version, then the DN as an octet string.
    fn bound_name(bind: &[u8]) -> String {
        let dn = &bind[3 + 2..3 + 2 + bind[4] as usize];
        let dn = String::from_utf8_lossy(dn);
        dn.trim_start_matches("cn=").split(',').next().unwrap_or_default().replace('\\', "")
    }

    /// What the fake directory says the bound entry's `cn` is.
    #[derive(Clone, Copy)]
    enum Cn {
        /// The name that was bound.
        Echo,
        /// This name (the directory matched the typed one under another spelling).
        Is(&'static str),
        /// None at all.
        Missing,
    }

    /// A directory that answers every bind with `bind_rc` and every search
    /// with one entry carrying `uid_number` (or none). `silent` never
    /// answers at all. Counts the connections it is asked over.
    struct FakeLdap {
        uri: String,
        connections: Arc<AtomicUsize>,
    }

    fn fake_ldap(bind_rc: u8, uid_number: Option<&'static str>, silent: bool) -> FakeLdap {
        fake_ldap_cn(bind_rc, uid_number, Cn::Echo, silent)
    }

    fn fake_ldap_cn(bind_rc: u8, uid_number: Option<&'static str>, cn: Cn, silent: bool) -> FakeLdap {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let uri = format!("ldap://{}", listener.local_addr().unwrap());
        let connections = Arc::new(AtomicUsize::new(0));
        let counter = connections.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                counter.fetch_add(1, Ordering::SeqCst);
                std::thread::spawn(move || {
                    let mut bound = String::new();
                    while let Some((id, op, body)) = read_message(&mut stream) {
                        if silent {
                            continue;
                        }
                        let id = tlv(0x02, &id);
                        let replies = match op {
                            0x60 => {
                                bound = bound_name(&body);
                                vec![ldap_result(0x61, bind_rc)]
                            }
                            0x63 => {
                                let mut replies = Vec::new();
                                if let Some(uid) = uid_number {
                                    let attribute = |name: &[u8], value: &[u8]| {
                                        tlv(0x30, &[tlv(0x04, name), tlv(0x31, &tlv(0x04, value))].concat())
                                    };
                                    let mut attributes = attribute(b"uidNumber", uid.as_bytes());
                                    match cn {
                                        Cn::Echo => attributes.extend(attribute(b"cn", bound.as_bytes())),
                                        Cn::Is(value) => attributes.extend(attribute(b"cn", value.as_bytes())),
                                        Cn::Missing => {}
                                    }
                                    replies.push(tlv(
                                        0x64,
                                        &[tlv(0x04, b"cn=x,ou=users,dc=test"), tlv(0x30, &attributes)].concat(),
                                    ));
                                }
                                replies.push(ldap_result(0x65, 0));
                                replies
                            }
                            _ => return,
                        };
                        for reply in replies {
                            if stream.write_all(&tlv(0x30, &[id.clone(), reply].concat())).is_err() {
                                return;
                            }
                        }
                    }
                });
            }
        });
        FakeLdap { uri, connections }
    }

    const BASE: &str = "dc=test";
    const QUICK: Duration = Duration::from_secs(3);

    /// SR-8: a password the directory accepts does not make the name's
    /// local account loginable. root answers from /etc/passwd as uid 0; a
    /// name only the directory knows takes its uidNumber, inside the range.
    #[test]
    fn a_directory_bind_only_logs_in_as_a_directory_uid() {
        let accepts = fake_ldap(0, Some("20000"), false);
        for local in ["root", "nobody", "daemon"] {
            assert_eq!(
                authenticate_with_ldap(&accepts.uri, BASE, local, "pw", QUICK),
                Err(WebdavLoginFailure::Rejected),
                "{local}"
            );
        }
        assert_eq!(authenticate_with_ldap(&accepts.uri, BASE, "sr8-ldap-only", "pw", QUICK), Ok(20_000));
        for uid_number in ["0", "999", "65534"] {
            let ldap = fake_ldap(0, Some(uid_number), false);
            assert_eq!(
                authenticate_with_ldap(&ldap.uri, BASE, "sr8-ldap-only", "pw", QUICK),
                Err(WebdavLoginFailure::Rejected),
                "{uid_number}"
            );
        }
        let no_uid = fake_ldap(0, None, false);
        assert_eq!(
            authenticate_with_ldap(&no_uid.uri, BASE, "sr8-ldap-only", "pw", QUICK),
            Err(WebdavLoginFailure::Rejected)
        );
        let refuses = fake_ldap(49, Some("20000"), false);
        assert_eq!(
            authenticate_with_ldap(&refuses.uri, BASE, "sr8-ldap-only", "pw", QUICK),
            Err(WebdavLoginFailure::Rejected)
        );
    }

    /// SE-13: the uid a Basic login runs as is the bound entry's. A name NSS
    /// answers with another uid than the bound entry's uidNumber, an account
    /// of another name reached through an alias, and a name sssd would split
    /// are all refused; the same account on both sides is let through.
    #[test]
    fn a_bind_logs_in_only_as_the_entry_that_was_bound() {
        use crate::common::directory_accounts::NameRefusal;
        // Through the real NSS, which `authenticate_with_ldap` hands to the
        // login: root is a host account of uid 0 wherever this runs. A lookup
        // that took NSS's answer as it is (`get_user_by_name`) would let a
        // bound entry whose uidNumber is 0 in as uid 0.
        let root = fake_ldap(0, Some("0"), false);
        assert_eq!(
            authenticate_with_ldap(&root.uri, BASE, "root", "pw", QUICK),
            Err(WebdavLoginFailure::Rejected),
            "a bound entry of uid 0 is not root's account to log in as"
        );

        // With NSS stood in for.
        let via = |ldap: &FakeLdap, name: &str, nss: Result<u32, NameRefusal>| {
            authenticate_with_ldap_via(&ldap.uri, BASE, name, "pw", QUICK, |_| nss)
        };
        let bound = fake_ldap(0, Some("20000"), false);
        assert_eq!(via(&bound, "victim", Ok(20_000)), Ok(20_000));
        assert_eq!(via(&bound, "victim", Ok(20_001)), Err(WebdavLoginFailure::Rejected));
        assert_eq!(via(&bound, "victim", Err(NameRefusal::OtherAccount)), Err(WebdavLoginFailure::Rejected));
        assert_eq!(via(&bound, "victim", Err(NameRefusal::NotDirectory(0))), Err(WebdavLoginFailure::Rejected));
        assert_eq!(via(&bound, "victim", Err(NameRefusal::NotFound)), Ok(20_000));
        // The trimmed name is the one asked of NSS.
        let asked = std::cell::RefCell::new(String::new());
        let _ = authenticate_with_ldap_via(&bound.uri, BASE, "  victim ", "pw", QUICK, |name| {
            *asked.borrow_mut() = name.to_string();
            Ok(20_000)
        });
        assert_eq!(asked.into_inner(), "victim");

        // A name sssd would split never reaches the directory or NSS.
        let untouched = fake_ldap(0, Some("20000"), false);
        for split in ["victim@authentik", "authentik\\victim", "vic\ttim", "a\0b", "  "] {
            assert_eq!(
                authenticate_with_ldap_via(&untouched.uri, BASE, split, "pw", QUICK, |_| panic!("NSS asked {split:?}")),
                Err(WebdavLoginFailure::Rejected),
                "{split:?}"
            );
        }
        assert_eq!(untouched.connections.load(Ordering::SeqCst), 0);
    }

    /// 42d: the entry that was bound is named exactly what was typed. The
    /// directory folds a DN's value its own way (case, spacing, Unicode
    /// forms), so a name it matched under another spelling, or an entry that
    /// does not say its name, is not logged in as; a plain match is.
    #[test]
    fn a_bind_under_another_spelling_of_the_name_is_refused() {
        use crate::common::directory_accounts::NameRefusal;
        let via = |ldap: &FakeLdap, name: &str, nss: Result<u32, NameRefusal>| {
            authenticate_with_ldap_via(&ldap.uri, BASE, name, "pw", QUICK, |_| nss)
        };
        let exact = fake_ldap(0, Some("20000"), false);
        assert_eq!(via(&exact, "victim", Err(NameRefusal::NotFound)), Ok(20_000));
        assert_eq!(via(&exact, "victim", Ok(20_000)), Ok(20_000));
        // The same name the directory folds: "Victim" matched cn=victim.
        let folded = fake_ldap_cn(0, Some("20000"), Cn::Is("victim"), false);
        assert_eq!(via(&folded, "Victim", Err(NameRefusal::NotFound)), Err(WebdavLoginFailure::Rejected));
        assert_eq!(via(&folded, "Victim", Ok(20_000)), Err(WebdavLoginFailure::Rejected));
        assert_eq!(via(&folded, "victim", Err(NameRefusal::NotFound)), Ok(20_000));
        // A name with the Unicode forms the directory may treat as one.
        let composed = fake_ldap_cn(0, Some("20000"), Cn::Is("\u{304c}"), false);
        assert_eq!(via(&composed, "\u{304b}\u{3099}", Err(NameRefusal::NotFound)), Err(WebdavLoginFailure::Rejected));
        // An entry that carries no name cannot be told from another one.
        let nameless = fake_ldap_cn(0, Some("20000"), Cn::Missing, false);
        assert_eq!(via(&nameless, "victim", Err(NameRefusal::NotFound)), Err(WebdavLoginFailure::Rejected));
    }

    /// SR-9: a directory that never answers gives up within the timeout
    /// instead of holding the blocking thread.
    #[test]
    fn a_silent_directory_times_out() {
        let silent = fake_ldap(0, None, true);
        let started = std::time::Instant::now();
        assert_eq!(
            authenticate_with_ldap(&silent.uri, BASE, "someone", "pw", Duration::from_millis(300)),
            Err(WebdavLoginFailure::Unavailable)
        );
        assert!(started.elapsed() < Duration::from_secs(3), "{:?}", started.elapsed());
        assert_eq!(silent.connections.load(Ordering::SeqCst), 1);
        // Nothing listening at all.
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let uri = format!("ldap://{}", closed.local_addr().unwrap());
        drop(closed);
        assert_eq!(
            authenticate_with_ldap(&uri, BASE, "someone", "pw", Duration::from_millis(300)),
            Err(WebdavLoginFailure::Unavailable)
        );
    }

    /// SE-28: a success the cache answers is not the directory's. Only a
    /// login the directory checked itself is mirrored into Samba, since a
    /// forced logout had just taken that copy away and the cache still holds
    /// the old password for up to its TTL.
    #[test]
    fn a_cached_login_is_not_one_the_directory_verified() {
        let logins = WebdavLogins::with_ttl(Duration::from_secs(60));
        let asked = AtomicUsize::new(0);
        let directory = |_: &str, _: &str| {
            asked.fetch_add(1, Ordering::SeqCst);
            Ok(987_020)
        };
        assert_eq!(logins.cached_authentication("se28-cached", "old", directory), Ok((987_020, true)));
        assert_eq!(logins.cached_authentication("se28-cached", "old", directory), Ok((987_020, false)));
        assert_eq!(asked.load(Ordering::SeqCst), 1);
        // With the cache off, every success is the directory's.
        let uncached = WebdavLogins::with_ttl(Duration::ZERO);
        assert_eq!(uncached.cached_authentication("se28-uncached", "old", directory), Ok((987_020, true)));
        assert_eq!(uncached.cached_authentication("se28-uncached", "old", directory), Ok((987_020, true)));
    }

    /// SE-28: the password is mirrored into Samba only for a login the
    /// directory checked, which is what the middleware's /dav branch goes
    /// through.
    #[test]
    fn only_a_login_the_directory_verified_is_mirrored_into_samba() {
        let mirrored = std::cell::RefCell::new(Vec::new());
        let mirror = |uid: u32, password: &str| mirrored.borrow_mut().push((uid, password.to_string()));
        assert_eq!(mirror_verified_login(Ok((987_030, false)), "old", mirror), Ok(987_030));
        assert!(mirrored.borrow().is_empty(), "a cached success was mirrored");
        assert_eq!(mirror_verified_login(Err(WebdavLoginFailure::Rejected), "pw", mirror), Err(WebdavLoginFailure::Rejected));
        assert_eq!(
            mirror_verified_login(Err(WebdavLoginFailure::Unavailable), "pw", mirror),
            Err(WebdavLoginFailure::Unavailable)
        );
        assert!(mirrored.borrow().is_empty());
        assert_eq!(mirror_verified_login(Ok((987_031, true)), "pw", mirror), Ok(987_031));
        assert_eq!(*mirrored.borrow(), vec![(987_031, "pw".to_string())]);

        // The middleware goes through it, with the verdict of the login. The
        // text up to the first test module is the middleware's own: this
        // file's tests spell out the same strings.
        let source = include_str!("middleware.rs");
        let from = source.find("pub async fn dav_middleware").unwrap();
        let middleware = &source[from..from + source[from..].find("#[cfg(test)]").unwrap()];
        assert!(middleware.contains(
            "mirror_verified_login(\n                logins.login_verified(&username, &password, &client),"
        ));
        assert!(middleware.contains("|uid, password| passdb.sync_after_webdav_auth(uid, password),"));
        assert_eq!(middleware.matches("sync_after_webdav_auth").count(), 1, "another path into Samba");
    }

    /// SE-28: ending a user's sessions by force takes back what the cache
    /// would still answer for their old password, so the next /dav request
    /// with it asks the directory. Another user's entries stay.
    #[test]
    fn a_forced_logout_drops_the_cached_webdav_logins_of_the_user() {
        let state = crate::api::test_support::test_state();
        let logins = &state.webdav_logins;
        let (uid, other) = (987_021, 987_022);
        let ok = |uid: u32| move |_: &str, _: &str| Ok(uid);
        assert_eq!(logins.cached_authentication("se28-user", "old", ok(uid)), Ok((uid, true)));
        assert_eq!(logins.cached_authentication("se28-other", "pw", ok(other)), Ok((other, true)));
        crate::api::auth::end_sessions_of(&state, uid).unwrap();
        let rejected = |_: &str, _: &str| Err(WebdavLoginFailure::Rejected);
        assert_eq!(
            logins.cached_authentication("se28-user", "old", rejected),
            Err(WebdavLoginFailure::Rejected),
            "the old password was answered from the cache after the forced logout"
        );
        assert_eq!(logins.cached_authentication("se28-other", "pw", rejected), Ok((other, false)));
    }

    /// 46a: the SMB enable form's login asks the directory every time. A
    /// password the cache holds is not enough, and a login that a forced
    /// logout overtook does not pass.
    #[test]
    fn a_fresh_login_is_never_answered_from_the_cache() {
        let logins = WebdavLogins::with_ttl(Duration::from_secs(60));
        let uid = 987_040;
        let ok = move |_: &str, _: &str| Ok(uid);
        assert_eq!(logins.cached_authentication("fresh-user", "old", ok), Ok((uid, true)));
        // The cache would answer for "old" now; the fresh login goes to the
        // directory, which no longer takes it.
        assert_eq!(logins.cached_authentication("fresh-user", "old", ok), Ok((uid, false)));
        let rejected = |_: &str, _: &str| Err(WebdavLoginFailure::Rejected);
        assert_eq!(logins.login_fresh_with("fresh-user", "old", "client-a", rejected), Err(WebdavLoginFailure::Rejected));
        assert_eq!(logins.login_fresh_with("fresh-user", "new", "client-a", ok), Ok(uid));
        let overtaken = |_: &str, _: &str| {
            logins.forget(uid);
            Ok(uid)
        };
        assert_eq!(
            logins.login_fresh_with("fresh-user", "new", "client-b", overtaken),
            Err(WebdavLoginFailure::Unavailable)
        );
    }

    /// SE-28: a login that was already asking the directory when the sessions
    /// ended does not put its answer into the cache afterwards.
    #[test]
    fn a_login_in_flight_during_a_forced_logout_is_not_cached() {
        let logins = WebdavLogins::with_ttl(Duration::from_secs(60));
        let uid = 987_023;
        let racing = |_: &str, _: &str| {
            logins.forget(uid);
            Ok(uid)
        };
        // Not verified either: it is not mirrored into the passdb row the
        // logout removed.
        assert_eq!(logins.cached_authentication("se28-racing", "old", racing), Ok((uid, false)));
        let rejected = |_: &str, _: &str| Err(WebdavLoginFailure::Rejected);
        assert_eq!(logins.cached_authentication("se28-racing", "old", rejected), Err(WebdavLoginFailure::Rejected));
        // With the cache off too.
        let uncached = WebdavLogins::with_ttl(Duration::ZERO);
        let racing_uncached = |_: &str, _: &str| {
            uncached.forget(uid + 1);
            Ok(uid + 1)
        };
        assert_eq!(
            uncached.cached_authentication("se28-racing-uncached", "old", racing_uncached),
            Ok((uid + 1, false))
        );
        // A logout that came before the login asked is not the login's to
        // lose, and another user's logout is not either.
        logins.forget(uid + 2);
        let after = |_: &str, _: &str| Ok(uid + 2);
        assert_eq!(logins.cached_authentication("se28-after", "pw", after), Ok((uid + 2, true)));
        let other = |_: &str, _: &str| {
            logins.forget(uid + 4);
            Ok(uid + 3)
        };
        assert_eq!(logins.cached_authentication("se28-bystander", "pw", other), Ok((uid + 3, true)));
    }

    /// SR-9: failures are counted per client and per name; past either
    /// budget the directory is not asked. An outage is not counted, and a
    /// success clears the client's count.
    #[test]
    fn failed_logins_are_throttled_before_the_directory_is_asked() {
        let logins = WebdavLogins::with_ttl(Duration::from_secs(60));
        let asked = AtomicUsize::new(0);
        let rejected = |_: &str, _: &str| {
            asked.fetch_add(1, Ordering::SeqCst);
            Err(WebdavLoginFailure::Rejected)
        };
        for _ in 0..WEBDAV_MAX_FAILURES_PER_CLIENT {
            assert_eq!(logins.login_with("sr9-a", "guess", "192.0.2.1", rejected), Err(WebdavLoginFailure::Rejected));
        }
        let throttled = logins.login_with("sr9-a", "guess", "192.0.2.1", rejected);
        assert!(matches!(throttled, Err(WebdavLoginFailure::Throttled { retry_after_secs }) if retry_after_secs > 0));
        // Another name from the same client is throttled too.
        assert!(matches!(
            logins.login_with("sr9-other", "guess", "192.0.2.1", rejected),
            Err(WebdavLoginFailure::Throttled { .. })
        ));
        assert_eq!(asked.load(Ordering::SeqCst), WEBDAV_MAX_FAILURES_PER_CLIENT as usize);

        // One name from many clients: the name's budget ends it, whatever
        // the case and spaces.
        asked.store(0, Ordering::SeqCst);
        for i in 0..WEBDAV_MAX_FAILURES_PER_USER {
            let name = if i % 2 == 0 { "sr9-b" } else { " SR9-B " };
            let _ = logins.login_with(name, "guess", &format!("198.51.100.{i}"), rejected);
        }
        assert!(matches!(
            logins.login_with("sr9-b", "guess", "203.0.113.9", rejected),
            Err(WebdavLoginFailure::Throttled { .. })
        ));
        assert_eq!(asked.load(Ordering::SeqCst), WEBDAV_MAX_FAILURES_PER_USER as usize);

        // An outage counts against nobody.
        let down = |_: &str, _: &str| Err(WebdavLoginFailure::Unavailable);
        for _ in 0..WEBDAV_MAX_FAILURES_PER_USER + 5 {
            assert_eq!(logins.login_with("sr9-c", "pw", "192.0.2.3", down), Err(WebdavLoginFailure::Unavailable));
        }
        // A success takes back that name's slips from the client's count
        // (not the name's own count).
        let ok = |_: &str, _: &str| Ok(20_000);
        for _ in 0..WEBDAV_MAX_FAILURES_PER_CLIENT - 1 {
            let _ = logins.login_with("sr9-d", "guess", "192.0.2.4", rejected);
        }
        assert_eq!(logins.login_with("sr9-d", "pw", "192.0.2.4", ok), Ok(20_000));
        for _ in 0..WEBDAV_MAX_FAILURES_PER_CLIENT - 1 {
            assert_eq!(logins.login_with("sr9-e", "guess", "192.0.2.4", rejected), Err(WebdavLoginFailure::Rejected));
        }

        // SC-28: but not other names' failures. A guesser who logs in with
        // their own account between guesses does not get the client's budget
        // back.
        for i in 0..WEBDAV_MAX_FAILURES_PER_CLIENT - 1 {
            let victim = format!("sc28-victim-{i}");
            assert_eq!(logins.login_with(&victim, "guess", "192.0.2.6", rejected), Err(WebdavLoginFailure::Rejected));
            assert_eq!(logins.login_with("sc28-mallory", "own-pw", "192.0.2.6", ok), Ok(20_000));
        }
        assert_eq!(logins.login_with("sc28-victim-last", "guess", "192.0.2.6", rejected), Err(WebdavLoginFailure::Rejected));
        assert!(matches!(
            logins.login_with("sc28-victim-more", "guess", "192.0.2.6", rejected),
            Err(WebdavLoginFailure::Throttled { .. })
        ));
        // Empty credentials never reach the directory.
        assert_eq!(logins.login_with("", "pw", "192.0.2.5", ok), Err(WebdavLoginFailure::Rejected));
        assert_eq!(logins.login_with("sr9-f", "", "192.0.2.5", ok), Err(WebdavLoginFailure::Rejected));
    }

    /// SE-74: logins that arrive while others are still with the directory
    /// are counted before they are asked. The budget used to be read from
    /// the failures recorded so far, so every login that was already in
    /// flight when the 10th failure was recorded reached LDAP as well.
    #[test]
    fn simultaneous_logins_stay_within_the_budget() {
        let threads = 24;
        let logins = Arc::new(WebdavLogins::with_ttl(Duration::from_secs(60)));
        let asked = Arc::new(AtomicUsize::new(0));
        let start = Arc::new(std::sync::Barrier::new(threads));
        let handles: Vec<_> = (0..threads)
            .map(|i| {
                let (asked, start, logins) = (asked.clone(), start.clone(), logins.clone());
                std::thread::spawn(move || {
                    start.wait();
                    // Each a guess of its own: the same guess would be one.
                    logins.login_with("se74-race-user", &format!("guess-{i}"), "100.64.74.9", move |_, _| {
                        asked.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(300));
                        Err(WebdavLoginFailure::Rejected)
                    })
                })
            })
            .collect();
        let results: Vec<_> = handles.into_iter().map(|handle| handle.join().unwrap()).collect();
        let asked = asked.load(Ordering::SeqCst);
        assert!(asked <= WEBDAV_MAX_FAILURES_PER_CLIENT as usize, "{asked} logins reached the directory");
        let throttled = results.iter().filter(|r| matches!(r, Err(WebdavLoginFailure::Throttled { .. }))).count();
        assert_eq!(asked + throttled, threads);
    }

    /// SE-74: the logins of one client for the same credentials, that arrive
    /// together while the cache is cold, are one check with the directory.
    /// More of them than the client's budget all pass when the password is
    /// right, and none of them is counted against it afterwards.
    #[test]
    fn simultaneous_logins_with_the_right_password_all_pass() {
        let threads = 3 * WEBDAV_MAX_FAILURES_PER_CLIENT as usize / 2;
        let logins = Arc::new(WebdavLogins::with_ttl(Duration::from_secs(60)));
        let asked = Arc::new(AtomicUsize::new(0));
        let start = Arc::new(std::sync::Barrier::new(threads));
        let handles: Vec<_> = (0..threads)
            .map(|_| {
                let (asked, start, logins) = (asked.clone(), start.clone(), logins.clone());
                std::thread::spawn(move || {
                    start.wait();
                    logins.login_with("se74-right-user", "right", "100.64.74.10", move |_, _| {
                        asked.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(500));
                        Ok(20_074)
                    })
                })
            })
            .collect();
        for handle in handles {
            assert_eq!(handle.join().unwrap(), Ok(20_074));
        }
        let asked = asked.load(Ordering::SeqCst);
        assert!(asked < threads, "{asked} logins reached the directory");
        assert_eq!(logins.limits.failed_count("webdav-client:100.64.74.10"), 0);
    }

    /// SE-74: the ones that waited answer as the one that asked did, and a
    /// guess that is wrong is one failure, however many logins sent it. A
    /// next one, when the first is over, is a guess of its own again.
    #[test]
    fn logins_that_waited_answer_as_the_one_that_asked() {
        let threads = 12;
        let logins = Arc::new(WebdavLogins::with_ttl(Duration::from_secs(60)));
        let asked = Arc::new(AtomicUsize::new(0));
        let start = Arc::new(std::sync::Barrier::new(threads));
        let handles: Vec<_> = (0..threads)
            .map(|_| {
                let (asked, start, logins) = (asked.clone(), start.clone(), logins.clone());
                std::thread::spawn(move || {
                    start.wait();
                    logins.login_with("se74-wrong-user", "wrong", "100.64.74.11", move |_, _| {
                        asked.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(500));
                        Err(WebdavLoginFailure::Rejected)
                    })
                })
            })
            .collect();
        for handle in handles {
            assert_eq!(handle.join().unwrap(), Err(WebdavLoginFailure::Rejected));
        }
        let failures = logins.limits.failed_count("webdav-client:100.64.74.11");
        assert_eq!(failures as usize, asked.load(Ordering::SeqCst));
        assert!(asked.load(Ordering::SeqCst) < threads);
        // Another client with the same credentials is not waited for.
        let ok = |_: &str, _: &str| Ok(20_075);
        assert_eq!(logins.login_with("se74-wrong-user", "wrong", "100.64.74.12", ok), Ok(20_075));
    }

    /// SE-74: a login that dies while it asks hands the ones that waited an
    /// answer that counts against nobody, and the next login asks anew.
    #[test]
    fn a_login_that_panics_does_not_leave_the_others_waiting() {
        let logins = Arc::new(WebdavLogins::with_ttl(Duration::from_secs(60)));
        let (entered, asking) = std::sync::mpsc::channel();
        let leader = std::thread::spawn({
            let logins = logins.clone();
            move || logins.login_with("se74-panic-user", "pw", "100.64.74.13", move |_, _| {
                entered.send(()).unwrap();
                std::thread::sleep(Duration::from_millis(300));
                panic!("the directory's client broke");
            })
        });
        asking.recv().unwrap();
        let waited = logins.login_with("se74-panic-user", "pw", "100.64.74.13", |_, _| Ok(1));
        assert!(leader.join().is_err());
        assert_eq!(waited, Err(WebdavLoginFailure::Unavailable));
        assert_eq!(logins.limits.failed_count("webdav-client:100.64.74.13"), 1);
        assert_eq!(logins.login_with("se74-panic-user", "pw", "100.64.74.13", |_, _| Ok(20_076)), Ok(20_076));
    }

    /// SR-9 through the middleware and a directory on the wire: once the
    /// client's budget is spent, /dav answers 429 and no connection reaches
    /// LDAP.
    #[tokio::test]
    async fn dav_answers_429_without_asking_the_directory() {
        let ldap = fake_ldap(49, None, false);
        crate::common::env::set_for_test("SSSD_LDAP_URI", Some(&ldap.uri));
        let state = test_support::test_state();
        state
            .settings
            .save(&crate::common::settings::SettingsLayer {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let app = axum::Router::new()
            .route("/dav/*path", axum::routing::any(|| async { "reached" }))
            .layer(axum::middleware::from_fn_with_state(state, crate::api::middleware::dav_middleware));
        let basic = format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode("sr9-wire:guess")
        );
        let request = || {
            Request::get("/dav/home/a.txt")
                .header(header::AUTHORIZATION, &basic)
                .header("x-forwarded-for", "203.0.113.50")
                .body(Body::empty())
                .unwrap()
        };
        for _ in 0..WEBDAV_MAX_FAILURES_PER_CLIENT {
            let response = app.clone().oneshot(request()).await.unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
        assert_eq!(ldap.connections.load(Ordering::SeqCst), WEBDAV_MAX_FAILURES_PER_CLIENT as usize);
        let response = app.clone().oneshot(request()).await.unwrap();
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert!(response.headers().contains_key(header::RETRY_AFTER));
        assert_eq!(ldap.connections.load(Ordering::SeqCst), WEBDAV_MAX_FAILURES_PER_CLIENT as usize);
        crate::common::env::set_for_test("SSSD_LDAP_URI", None);
    }
}
