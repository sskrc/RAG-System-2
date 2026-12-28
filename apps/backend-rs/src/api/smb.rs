// SMB credential sync.
//
// SMB2/3 authentication (NTLMv2) is challenge-response: smbd must already hold
// the NT hash of the user's password, so it cannot delegate verification to
// Authentik the way WebDAV Basic auth does. Instead, whenever the backend
// briefly holds a plaintext password that Authentik has just verified (WebDAV
// Basic auth, or the explicit enable endpoint below), it forwards the password
// to Samba's tdbsam via `smbpasswd` so the same username/password works over
// SMB. Unix identity (uid/gid) still comes from SSSD, so file permissions on
// the FUSE mount behave identically to WebDAV.
//
// If the user later changes their password in Authentik, the Samba copy goes
// stale: the old password keeps working over SMB, and the new one fails, until
// the user authenticates once via WebDAV or re-runs the enable dialog. The old
// one does not work for ever: a copy is removed when its user is logged out
// everywhere or leaves the directory, and in any case [`PASSDB_MAX_AGE`] after
// it was written (security-review-2026-10-10.md SD-41; the passdb section below).

use crate::api::error::{AppError, ErrorCode};
use axum::http::StatusCode;
use crate::common::env::env_optional_string;
use crate::common::process;
use crate::stores::system_store::SystemStore;
use axum::extract::{Json, State};
use axum::http::HeaderMap;
use axum::response::IntoResponse;
use parking_lot::Mutex;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

pub fn smb_enabled() -> bool {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    *ENABLED.get_or_init(|| crate::common::env::env_opt_in("FS_SMB_ENABLED"))
}

fn share_name() -> String {
    env_optional_string("FS_SMB_SHARE_NAME").unwrap_or_else(|| "rag".to_string())
}

fn log_smb(level: &str, message: String) {
    match level.to_ascii_uppercase().as_str() {
        "ERROR" => tracing::error!(source = "SMB", "{message}"),
        "WARN" | "WARNING" => tracing::warn!(source = "SMB", "{message}"),
        "DEBUG" => tracing::debug!(source = "SMB", "{message}"),
        _ => tracing::info!(source = "SMB", "{message}"),
    }
}

fn process_salt() -> &'static [u8; 32] {
    static SALT: OnceLock<[u8; 32]> = OnceLock::new();
    SALT.get_or_init(|| {
        let mut salt = [0u8; 32];
        rand::RngCore::fill_bytes(&mut rand::thread_rng(), &mut salt);
        salt
    })
}

pub(crate) fn credential_fingerprint(username: &str, password: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(process_salt());
    hasher.update(username.as_bytes());
    hasher.update([0u8]);
    hasher.update(password.as_bytes());
    hasher.finalize().into()
}

/// What `Passdb::sync` says of a name sssd would split, in words
/// of its own so a test tells it from `validate_credentials`' refusal.
const NOT_A_PLAIN_NAME: &str = "not a plain account name";

fn validate_credentials(username: &str, password: &str) -> Result<(), String> {
    if username.is_empty() || username.starts_with('-') {
        return Err("invalid username".to_string());
    }
    if username
        .chars()
        .any(|c| c.is_control() || c == ':' || c == '\\' || c == '/')
    {
        return Err("invalid username".to_string());
    }
    // `smbpasswd -s` reads the password twice from stdin, newline-terminated;
    // control characters would desync that protocol.
    if password.is_empty()
        || password
            .chars()
            .any(|c| c == '\n' || c == '\r' || c == '\0')
    {
        return Err("unsupported password characters".to_string());
    }
    Ok(())
}

fn run_smbpasswd(passdb: &Passdb, username: &str, password: &str) -> Result<(), String> {
    let mut command = passdb.command("smbpasswd");
    command.args(["-s", "-a", username]);
    let input = format!("{password}\n{password}\n").into_bytes();
    let output = process::run_blocking_with_input_capped(command, input, PASSDB_TOOL_LIMIT, process::DEFAULT_STDOUT_MAX)
        .map_err(|error| format!("smbpasswd: {error}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!(
            "smbpasswd exited with {}: {}",
            output.status,
            stderr.trim()
        ));
    }
    Ok(())
}

/// Whether the user already has a Samba passdb entry. Blocking.
fn user_provisioned(username: &str) -> bool {
    if validate_credentials(username, "x").is_err() {
        return false;
    }
    let mut command = std::process::Command::new("pdbedit");
    command.args(["-u", username]).stdin(std::process::Stdio::null());
    process::run_blocking(command, PASSDB_TOOL_LIMIT).is_ok_and(|output| output.status.success())
}

fn username_of(uid: u32) -> Option<String> {
    uzers::get_user_by_uid(uid).map(|u| u.name().to_string_lossy().into_owned())
}

pub async fn get_status(super::util::AuthUid(uid): super::util::AuthUid) -> impl IntoResponse {
    if !smb_enabled() {
        return Json(serde_json::json!({ "enabled": false })).into_response();
    }
    let Some(username) = username_of(uid) else {
        return AppError::coded(StatusCode::INTERNAL_SERVER_ERROR, ErrorCode::UserLookupFailed, "")
            .into_response();
    };
    let provisioned = {
        let username = username.clone();
        tokio::task::spawn_blocking(move || user_provisioned(&username))
            .await
            .unwrap_or(false)
    };
    Json(serde_json::json!({
        "enabled": true,
        "username": username,
        "provisioned": provisioned,
        "share": share_name(),
    }))
    .into_response()
}

#[derive(serde::Deserialize)]
pub struct EnableSmbRequest {
    pub password: String,
}

enum SmbEnableFailure {
    InvalidCredentials,
    Throttled(u64),
    Sync(String),
}

pub async fn enable(
    super::util::AuthUid(uid): super::util::AuthUid,
    State(state): State<Arc<super::ApiState>>,
    headers: HeaderMap,
    Json(req): Json<EnableSmbRequest>,
) -> impl IntoResponse {
    if !smb_enabled() {
        return AppError::coded(StatusCode::BAD_REQUEST, ErrorCode::SmbDisabled, "").into_response();
    }
    let Some(username) = username_of(uid) else {
        return AppError::coded(StatusCode::INTERNAL_SERVER_ERROR, ErrorCode::UserLookupFailed, "")
            .into_response();
    };

    // Counted like a WebDAV login (SR-9): this form checks the user's SSO
    // password too, so a stolen session must not make it a guessing oracle.
    let client = super::util::client_ip(&headers);
    let result = {
        let username = username.clone();
        let logins = state.webdav_logins.clone();
        let passdb = state.passdb.clone();
        tokio::task::spawn_blocking(move || {
            match logins.login_fresh(&username, &req.password, &client) {
                // The password has to be that of the signed-in user's own
                // account, not of another that the name reached (SE-13), and
                // the directory has to have checked it just now: the cache
                // may answer for a password that was changed (46a).
                Ok(login) if login == uid => {}
                Ok(_) => return Err(SmbEnableFailure::InvalidCredentials),
                Err(super::webdav_login::WebdavLoginFailure::Throttled { retry_after_secs }) => {
                    return Err(SmbEnableFailure::Throttled(retry_after_secs));
                }
                Err(_) => return Err(SmbEnableFailure::InvalidCredentials),
            }
            passdb.sync(uid, &username, &req.password).map_err(SmbEnableFailure::Sync)
        })
        .await
        .unwrap_or_else(|e| Err(SmbEnableFailure::Sync(format!("sync task panicked: {e}"))))
    };

    if result.is_ok() {
        // The user's other screens show the access as set up (code-leftovers-2026-12-20.md L12).
        state.user_news.tell(uid, crate::common::user_news::UserNewsItem::Smb);
    }
    match result {
        Ok(_) => Json(serde_json::json!({
            "enabled": true,
            "username": username,
            "provisioned": true,
            "share": share_name(),
        }))
        .into_response(),
        // 400, not 401: the session is fine, the password typed into the form
        // is not. The web client reads any 401 as an expired session and
        // redirects to sign-in, which hid this error (PA-244).
        Err(SmbEnableFailure::InvalidCredentials) => {
            AppError::coded(StatusCode::BAD_REQUEST, ErrorCode::InvalidCredentials, "").into_response()
        }
        Err(SmbEnableFailure::Throttled(retry_after_secs)) => {
            AppError::coded(StatusCode::TOO_MANY_REQUESTS, ErrorCode::TooManyAttempts, "")
                .retry_after(retry_after_secs.max(1))
                .into_response()
        }
        Err(SmbEnableFailure::Sync(message)) => {
            log_smb(
                "ERROR",
                format!("SMB credential sync failed for '{username}': {message}"),
            );
            AppError::coded(StatusCode::INTERNAL_SERVER_ERROR, ErrorCode::SyncFailed, "").into_response()
        }
    }
}

/// The name of the host account with `uid`, when asking NSS for that name
/// gives back the same account (`directory_uid_for_name`).
fn account_name_of_uid(uid: u32) -> Option<String> {
    account_name_of_uid_from(
        uid,
        |uid| uzers::get_user_by_uid(uid).map(|u| u.name().to_string_lossy().into_owned()),
        crate::common::directory_accounts::directory_uid_for_name,
    )
}

fn account_name_of_uid_from(
    uid: u32,
    name_of: impl FnOnce(u32) -> Option<String>,
    uid_of: impl FnOnce(&str) -> Result<u32, crate::common::directory_accounts::NameRefusal>,
) -> Option<String> {
    let name = name_of(uid)?;
    (uid_of(&name) == Ok(uid)).then_some(name)
}

// ---------------------------------------------------------------------------
// What is in Samba's passdb, and for how long
// ---------------------------------------------------------------------------
//
// The NT hash of a password goes into the passdb when the backend sees the
// password (above) and used to stay there for good: nothing removed it, and
// nothing in Authentik reaches it. A user whose password was stolen and then
// changed, and whom an admin logged out everywhere, still got in over SMB with
// the old password (SD-41). Three things remove an entry now:
//
// * logging a user out everywhere, and the sweep of users who left the
//   directory (`forget_uid`, from `api::auth::end_sessions_of`);
// * the sweep of entries whose uid the directory no longer has, kept up with
//   even when the user has no session (`purge_passdb`);
// * age: an entry older than [`PASSDB_MAX_AGE`] since it was written (the
//   passdb's own "last changed" time). Whoever still uses SMB writes it again
//   at the next WebDAV sign-in or in the enable dialog.
//
// Only entries of the directory's accounts are touched (`directory_uid_allowed`),
// and the entries whose name NSS cannot resolve at all, whatever made them
// (below). What an operator made by hand for a host account that exists is
// left alone.
//
// The uid column of `pdbedit -L -w` is not stored in the entry: pdbedit asks
// NSS for the name each time it lists, and says `(uid_t)-1` when NSS has no
// such name. A user who left the directory is exactly that, so the entry of
// someone who is gone shows [`UNRESOLVED_UID`], never their old uid, and the
// checks above that look at a uid cannot pick it. Such an entry is removed
// by its name not resolving, and only while the directory answers (sssd being
// down makes every name unresolved) (security-review-fixes-2026-10-12.md SE-7).
//
// For the same reason a name given to another account shows the new account's
// uid beside the old one's password. So the uid of the login an entry was
// written at is kept ([`PASSDB_UIDS_PARAM`]), and an entry whose name has
// another uid now goes (project-review-fixes-2026-12-26.md).

use std::path::PathBuf;
use std::time::Duration;

/// How long an entry written to the passdb is kept.
pub(crate) const PASSDB_MAX_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);

/// How long smbpasswd and pdbedit may take. They ask NSS, and wait for the
/// passdb's lock: one that hung kept a blocking thread, and the login or the
/// sweep behind it, for ever (project-review-fixes-2026-12-26.md).
const PASSDB_TOOL_LIMIT: Duration = Duration::from_secs(30);

/// The `system_kv` row that says whose password each entry holds: the uid of
/// the login it was written at, by name (JSON).
const PASSDB_UIDS_PARAM: &str = "smb_passdb_uids";

/// What the uid column of `pdbedit -L -w` says for a name NSS cannot resolve:
/// `(uid_t)-1`.
pub(crate) const UNRESOLVED_UID: u32 = u32::MAX;

/// One line of `pdbedit -L -w`, without the hashes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct PassdbEntry {
    pub name: String,
    pub uid: u32,
    /// Unix seconds the entry was last written (`LCT-` of the listing).
    pub changed_at: u64,
}

/// The passdb tools, with the config they are told to read (none: Samba's
/// own), what this process pushed into it, and where it is kept whose
/// password each entry is. One is in the API's state.
#[derive(Clone, Default)]
pub struct Passdb {
    config: Option<PathBuf>,
    /// Salted fingerprints of the credentials last pushed to Samba, so
    /// repeated WebDAV requests don't re-exec smbpasswd. The salt is
    /// per-process and random: the map must never become an
    /// offline-crackable digest of user passwords.
    pushed: Arc<Mutex<HashMap<String, [u8; 32]>>>,
    /// Holds [`PASSDB_UIDS_PARAM`].
    system: Option<Arc<SystemStore>>,
    /// Held while that row is read and written again.
    uids_turn: Arc<Mutex<()>>,
}

/// `name:uid:LM hash:NT hash:[flags]:LCT-<hex seconds>:` per line. The hashes
/// are skipped over and not kept.
pub(crate) fn parse_passdb_listing(listing: &str) -> Vec<PassdbEntry> {
    listing
        .lines()
        .filter_map(|line| {
            let mut fields = line.split(':');
            let name = fields.next()?.trim();
            let uid: u32 = fields.next()?.trim().parse().ok()?;
            let changed_at = fields
                .filter_map(|field| field.trim().strip_prefix("LCT-"))
                .find_map(|hex| u64::from_str_radix(hex, 16).ok())?;
            (!name.is_empty()).then(|| PassdbEntry { name: name.to_string(), uid, changed_at })
        })
        .collect()
}

/// Whether the entries whose name NSS cannot resolve are the entries of users
/// who left: only while the directory answers. With sssd or the outpost down
/// every name is unresolved, and every entry would go. Asked of the source
/// now, as `Directory::departed` does: the cached answer of the public routes
/// can be up to 30 seconds old.
fn unresolved_entries_are_gone(directory: &crate::common::directory_accounts::Directory) -> bool {
    directory.answers_now() == Some(true)
}

/// Which of `entries` to remove, and why: the name has another uid than the
/// one its password was written for (`written_for`, by name; whichever kind
/// of account has it now), the directory no longer has the uid (`departed`),
/// the name does not resolve any more and the directory answers
/// (`unresolved_are_gone`), or it was written more than `max_age` before
/// `now`. Other entries of accounts that are not the directory's are left
/// alone.
pub(crate) fn entries_to_remove(
    entries: &[PassdbEntry],
    written_for: &HashMap<String, u32>,
    now: u64,
    max_age: Duration,
    departed: &[u32],
    unresolved_are_gone: bool,
) -> Vec<(PassdbEntry, &'static str)> {
    entries
        .iter()
        .filter(|entry| {
            is_anothers(entry, written_for)
                || (unresolved_are_gone && entry.uid == UNRESOLVED_UID)
                || crate::common::directory_accounts::directory_uid_allowed(entry.uid)
        })
        .filter_map(|entry| {
            if entry.uid == UNRESOLVED_UID {
                Some((entry.clone(), "its name is not in the directory any more"))
            } else if is_anothers(entry, written_for) {
                Some((entry.clone(), ANOTHERS_NAME))
            } else if departed.contains(&entry.uid) {
                Some((entry.clone(), "its user left the directory"))
            } else if now.saturating_sub(entry.changed_at) > max_age.as_secs() {
                Some((entry.clone(), "it is older than the time a password is kept"))
            } else {
                None
            }
        })
        .collect()
}

const ANOTHERS_NAME: &str = "its name is another account's now";

/// Whether the name of `entry` resolves to another account than the one whose
/// password it holds. An entry not recorded (an operator's) is not known to.
fn is_anothers(entry: &PassdbEntry, written_for: &HashMap<String, u32>) -> bool {
    entry.uid != UNRESOLVED_UID && written_for.get(&entry.name).is_some_and(|uid| *uid != entry.uid)
}

impl Passdb {
    /// The passdb of Samba's own config, with whose password each entry holds
    /// kept in `system`.
    pub(crate) fn recording_in(system: Arc<SystemStore>) -> Self {
        Self { system: Some(system), ..Default::default() }
    }

    /// The uid each entry's password was written for, by name.
    fn written_for(&self) -> HashMap<String, u32> {
        let Some(system) = &self.system else {
            return HashMap::new();
        };
        match system.get_system_param(PASSDB_UIDS_PARAM) {
            Ok(Some(json)) => serde_json::from_str(&json).unwrap_or_default(),
            Ok(None) => HashMap::new(),
            Err(error) => {
                log_smb("WARN", format!("could not read whose the SMB passwords are: {error}"));
                HashMap::new()
            }
        }
    }

    /// Keep that the entry `name` holds the password of `uid`, or (`None`)
    /// that there is no such entry any more.
    fn record_uid(&self, name: &str, uid: Option<u32>) -> Result<(), String> {
        let Some(system) = &self.system else {
            return Ok(());
        };
        let _turn = self.uids_turn.lock();
        let mut uids: HashMap<String, u32> = match system.get_system_param(PASSDB_UIDS_PARAM).map_err(|error| error.to_string())? {
            Some(json) => serde_json::from_str(&json).unwrap_or_default(),
            None => HashMap::new(),
        };
        let before = match uid {
            Some(uid) => uids.insert(name.to_string(), uid),
            None => uids.remove(name),
        };
        if before == uid {
            return Ok(());
        }
        let json = serde_json::to_string(&uids).map_err(|error| error.to_string())?;
        system.set_system_param(PASSDB_UIDS_PARAM.to_string(), json).map_err(|error| error.to_string())
    }

    /// [`Self::sync`], unless this process already pushed the exact same pair.
    pub(crate) fn sync_if_changed(&self, uid: u32, username: &str, password: &str) -> Result<(), String> {
        if self.pushed.lock().get(username) == Some(&credential_fingerprint(username, password)) {
            return Ok(());
        }
        self.sync(uid, username, password)
    }

    /// Push the (already Authentik-verified) credentials to Samba. `uid` is the
    /// account they were verified for. Asked for by hand it runs with the same
    /// password too: the entry's age counts from it, and "sync again" used to
    /// leave an entry about to lapse as it was (feature-gaps-2026-12-28.md 24).
    /// Blocking: call from a blocking context.
    pub(crate) fn sync(&self, uid: u32, username: &str, password: &str) -> Result<(), String> {
        validate_credentials(username, password)?;
        // The name smbpasswd resolves through NSS again: nothing sssd would split.
        if !crate::common::directory_accounts::login_name_is_plain(username) {
            return Err(NOT_A_PLAIN_NAME.to_string());
        }
        run_smbpasswd(self, username, password)?;
        // After the password, never before: a record of this uid beside the
        // password of whoever had the name before would keep that one. Not
        // recorded, it is written again at the next login.
        match self.record_uid(username, Some(uid)) {
            Ok(()) => {
                self.pushed.lock().insert(username.to_string(), credential_fingerprint(username, password));
            }
            Err(error) => log_smb("WARN", format!("could not record whose the SMB password of '{username}' is: {error}")),
        }
        log_smb("INFO", format!("synced SMB credentials for user '{username}'"));
        Ok(())
    }

    /// Best-effort sync hook for the WebDAV Basic-auth path. Never fails the
    /// request; logs and moves on. Blocking: call from a blocking context.
    ///
    /// The account written is the one the login's uid has on the host, named
    /// by the host, not the string the client typed: smbpasswd resolves a name
    /// through NSS again, and an alias there is another account's passdb entry
    /// (security-review-2026-10-12.md SE-13).
    pub(crate) fn sync_after_webdav_auth(&self, uid: u32, password: &str) {
        if !smb_enabled() {
            return;
        }
        let Some(username) = account_name_of_uid(uid) else {
            log_smb(
                "WARN",
                format!("SMB credential sync after WebDAV auth skipped: uid {uid} has no plain account name on the host"),
            );
            return;
        };
        if let Err(message) = self.sync_if_changed(uid, &username, password) {
            log_smb("WARN", format!("SMB credential sync after WebDAV auth failed for '{username}': {message}"));
        }
    }

    fn command(&self, program: &str) -> std::process::Command {
        let mut command = std::process::Command::new(program);
        if let Some(config) = &self.config {
            // pdbedit takes -s, smbpasswd takes -c, for the same thing.
            command.arg(if program == "pdbedit" { "-s" } else { "-c" }).arg(config);
        }
        command
    }

    fn pdbedit(&self, args: &[&str]) -> Result<std::process::Output, String> {
        let mut command = self.command("pdbedit");
        command.args(args).stdin(std::process::Stdio::null());
        process::run_blocking(command, PASSDB_TOOL_LIMIT).map_err(|error| format!("pdbedit: {error}"))
    }

    pub(crate) fn list(&self) -> Result<Vec<PassdbEntry>, String> {
        let output = self.pdbedit(&["-L", "-w"])?;
        if !output.status.success() {
            return Err(format!(
                "pdbedit exited with {}: {}",
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            ));
        }
        Ok(parse_passdb_listing(&String::from_utf8_lossy(&output.stdout)))
    }

    /// Take `name` out of the passdb, and forget that its password was pushed,
    /// so the next WebDAV sign-in writes it again instead of finding it cached.
    pub(crate) fn remove(&self, name: &str) -> Result<(), String> {
        validate_credentials(name, "x")?;
        let removed = self.pdbedit(&["-x", "-u", name]);
        self.pushed.lock().remove(name);
        let output = removed?;
        if !output.status.success() {
            // pdbedit's code differs by version and by whether NSS still
            // knows the name (an unknown name answers 255 "does not exist in
            // the passdb"): the row is what counts, so ask for it again
            // (46a).
            let failure = format!(
                "pdbedit exited with {}: {}",
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            );
            match self.list() {
                Ok(entries) if !entries.iter().any(|entry| entry.name == name) => {}
                _ => return Err(failure),
            }
        }
        if let Err(error) = self.record_uid(name, None) {
            log_smb("WARN", format!("could not forget whose the SMB password of '{name}' was: {error}"));
        }
        Ok(())
    }

    /// Remove every entry of `uid` (its name's now, or the one its password
    /// was written for), and the entries of users who left the
    /// directory (their uid column is [`UNRESOLVED_UID`], so `uid` cannot
    /// find them; SE-7). Blocking.
    pub(crate) fn forget_uid(&self, uid: u32, directory: &crate::common::directory_accounts::Directory) -> usize {
        let entries = match self.list() {
            Ok(entries) => entries,
            Err(message) => {
                log_smb("WARN", format!("could not list the SMB passwords: {message}"));
                return 0;
            }
        };
        let unresolved_are_gone = unresolved_entries_are_gone(directory);
        let written_for = self.written_for();
        let mut removed = 0;
        for entry in entries.iter().filter(|entry| {
            entry.uid == uid
                || written_for.get(&entry.name) == Some(&uid)
                || (entry.uid == UNRESOLVED_UID && unresolved_are_gone && name_is_unresolved(&entry.name))
        }) {
            match self.remove(&entry.name) {
                Ok(()) => {
                    removed += 1;
                    log_smb("INFO", format!("removed the SMB password of '{}' (uid {})", entry.name, entry.uid));
                }
                Err(message) => log_smb("WARN", format!("could not remove the SMB password of '{}': {message}", entry.name)),
            }
        }
        removed
    }

    /// Remove what [`entries_to_remove`] picks. Blocking. Returns how many.
    pub(crate) fn purge(&self, directory: &crate::common::directory_accounts::Directory, now: u64, max_age: Duration) -> usize {
        let entries = match self.list() {
            Ok(entries) => entries,
            Err(message) => {
                log_smb("WARN", format!("could not list the SMB passwords: {message}"));
                return 0;
            }
        };
        let uids: Vec<u32> = entries
            .iter()
            .map(|entry| entry.uid)
            .filter(|uid| crate::common::directory_accounts::directory_uid_allowed(*uid))
            .collect();
        let departed = directory.departed(&uids);
        let unresolved_are_gone = unresolved_entries_are_gone(directory);
        let mut removed = 0;
        for (entry, why) in entries_to_remove(&entries, &self.written_for(), now, max_age, &departed, unresolved_are_gone) {
            if entry.uid == UNRESOLVED_UID && !name_is_unresolved(&entry.name) {
                // It resolved again between the listing and now.
                continue;
            }
            if self.written_for().get(&entry.name) == Some(&entry.uid) && why == ANOTHERS_NAME {
                // Its new owner wrote their own password meanwhile.
                continue;
            }
            match self.remove(&entry.name) {
                Ok(()) => {
                    removed += 1;
                    log_smb("INFO", format!("removed the SMB password of '{}' (uid {}): {why}", entry.name, entry.uid));
                }
                Err(message) => log_smb("WARN", format!("could not remove the SMB password of '{}': {message}", entry.name)),
            }
        }
        removed
    }
}

/// The removal of a user's SMB password that [`Passdb::forget_user`] started.
pub(crate) enum SmbForget {
    Done(usize),
    Pending(tokio::task::JoinHandle<usize>),
}

impl SmbForget {
    /// Wait until the passdb tools have finished; how many entries went. A
    /// removal that panicked counts as none.
    pub(crate) async fn finished(self) -> usize {
        match self {
            Self::Done(removed) => removed,
            Self::Pending(handle) => handle.await.unwrap_or(0),
        }
    }
}

/// Whether NSS has no account of this name now (asked again just before an
/// entry is removed for that).
fn name_is_unresolved(name: &str) -> bool {
    uzers::get_user_by_name(name).is_none()
}

impl Passdb {
    /// A user was logged out everywhere or left the directory: their SMB
    /// password is removed too (SD-41). Does nothing unless SMB is on. Runs on
    /// a blocking thread when called inside the runtime (the tools are
    /// processes), so the caller does not wait for it unless it awaits the
    /// handle ([`SmbForget::finished`]; 46a).
    pub(crate) fn forget_user(&self, uid: u32, directory: Arc<crate::common::directory_accounts::Directory>) -> SmbForget {
        if !smb_enabled() {
            return SmbForget::Done(0);
        }
        let passdb = self.clone();
        let work = move || passdb.forget_uid(uid, &directory);
        match tokio::runtime::Handle::try_current() {
            Ok(handle) => SmbForget::Pending(handle.spawn_blocking(work)),
            Err(_) => SmbForget::Done(work()),
        }
    }

    /// The sweep of the passdb: entries of users who left the directory, and
    /// the old ones. Blocking; a no-op unless SMB is on.
    pub(crate) fn purge_stale(&self, directory: &crate::common::directory_accounts::Directory) -> usize {
        if !smb_enabled() {
            return 0;
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_secs())
            .unwrap_or(0);
        self.purge(directory, now, PASSDB_MAX_AGE)
    }
}

#[cfg(test)]
mod passdb_tests {
    use super::*;

    /// SE-13: the account smbpasswd is run for is the login's uid's own name,
    /// and only when asking NSS for that name gives the same uid back.
    #[test]
    fn the_password_is_synced_to_the_account_of_the_uid() {
        use crate::common::directory_accounts::NameRefusal;
        let name_of = |uid: u32| (uid == 20_000).then(|| "victim".to_string());
        assert_eq!(account_name_of_uid_from(20_000, name_of, |_| Ok(20_000)), Some("victim".to_string()));
        assert_eq!(account_name_of_uid_from(20_000, name_of, |_| Ok(20_001)), None);
        assert_eq!(account_name_of_uid_from(20_000, name_of, |_| Err(NameRefusal::OtherAccount)), None);
        assert_eq!(account_name_of_uid_from(20_001, name_of, |_| Ok(20_001)), None, "no such uid");
        // A name sssd would split is not handed to smbpasswd: `@` passes
        // `validate_credentials`, so only the plain-name check stops it before
        // `run_smbpasswd`.
        let passdb = Passdb::default();
        assert_eq!(passdb.sync_if_changed(20_000, "victim@authentik", "pw"), Err(NOT_A_PLAIN_NAME.to_string()));
        for refused in ["authentik\\victim", "-victim", ""] {
            assert_eq!(passdb.sync_if_changed(20_000, refused, "pw"), Err("invalid username".to_string()), "{refused:?}");
        }
    }

    /// 46a: the enable form copies a password into Samba only after the
    /// directory checked it just now, and a logout can be waited for.
    #[test]
    fn enabling_needs_a_fresh_check_and_a_logout_can_be_waited_for() {
        let source = include_str!("smb.rs");
        let enable = &source[source.find("pub async fn enable(").unwrap()..];
        let enable = &enable[..enable.find("match result {").unwrap()];
        assert!(enable.contains("logins.login_fresh("), "the enable form must not take the cached login");
        assert!(!enable.contains("logins.login("), "the enable form must not take the cached login");
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        runtime.block_on(async {
            let finished = Arc::new(std::sync::atomic::AtomicBool::new(false));
            let flag = finished.clone();
            let handle = tokio::task::spawn_blocking(move || {
                std::thread::sleep(Duration::from_millis(100));
                flag.store(true, std::sync::atomic::Ordering::SeqCst);
                2
            });
            assert_eq!(SmbForget::Pending(handle).finished().await, 2);
            assert!(finished.load(std::sync::atomic::Ordering::SeqCst), "finished() returned before the work did");
            assert_eq!(SmbForget::Done(1).finished().await, 1);
        });
    }

    /// SE-7: the rule that removes the entries whose name does not resolve asks
    /// the directory now. A "yes" the public routes cached a moment ago, from
    /// before sssd went down, does not let it delete every entry.
    #[test]
    fn unresolved_entries_are_removed_only_on_a_fresh_answer_from_the_directory() {
        use crate::common::directory_accounts::ScriptedDirectory;
        let script = ScriptedDirectory::of(&[], Some(true));
        let directory = script.directory();
        assert_eq!(directory.is_answering(), Some(true), "cached by a public route");
        assert!(unresolved_entries_are_gone(&directory));
        *script.answers.lock() = Some(false);
        assert_eq!(directory.is_answering(), Some(true), "the cache is what is stale");
        assert!(!unresolved_entries_are_gone(&directory));
        *script.answers.lock() = None;
        assert!(!unresolved_entries_are_gone(&directory));
    }

    fn entry(name: &str, uid: u32, changed_at: u64) -> PassdbEntry {
        PassdbEntry { name: name.to_string(), uid, changed_at }
    }

    /// The listing's hashes are not kept, and a line that is not an entry is
    /// skipped.
    #[test]
    fn the_listing_gives_a_name_a_uid_and_the_time_without_the_hashes() {
        let listing = "alice:10004:XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX:0123456789ABCDEF0123456789ABCDEF:[U          ]:LCT-6AC9E0C3:\n\
                       bob:10005:XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX:FEDCBA9876543210FEDCBA9876543210:[DU         ]:LCT-00000010:\n\
                       not an entry\n\
                       :10006:x:y:[U]:LCT-1:\n\
                       carol:notanumber:x:y:[U]:LCT-1:\n\
                       dave:10007:x:y:[U]:\n";
        let entries = parse_passdb_listing(listing);
        assert_eq!(entries, vec![entry("alice", 10_004, 0x6AC9_E0C3), entry("bob", 10_005, 0x10)]);
        assert!(!format!("{entries:?}").contains("0123456789ABCDEF"));
    }

    /// SD-41: an entry goes when its user left the directory or when it is
    /// older than the time one is kept; one of a host account never does.
    #[test]
    fn entries_go_when_their_user_left_or_they_are_old_and_never_a_host_accounts() {
        let now = 100_000_000u64;
        let day = 24 * 60 * 60;
        let entries = vec![
            entry("fresh", 10_001, now - 3 * day),
            entry("old", 10_002, now - 31 * day),
            entry("just-inside", 10_003, now - 30 * day),
            entry("gone", 10_004, now - day),
            entry("host", 1_000, now - 400 * day),
            entry("service", 63_000, now - 400 * day),
        ];
        let picked: Vec<(String, &str)> = entries_to_remove(&entries, &HashMap::new(), now, PASSDB_MAX_AGE, &[10_004, 1_000], false)
            .into_iter()
            .map(|(entry, why)| (entry.name, why))
            .collect();
        assert_eq!(
            picked,
            vec![
                ("old".to_string(), "it is older than the time a password is kept"),
                ("gone".to_string(), "its user left the directory"),
            ]
        );
    }

    /// SE-7: a user who left shows `(uid_t)-1` in the uid column, not the old
    /// uid. Such an entry is picked while the directory answers, and left
    /// alone when it does not (every name is unresolved then); a host
    /// account's entry is never picked.
    #[test]
    fn the_entry_of_a_user_who_left_is_picked_only_while_the_directory_answers() {
        let now = 100_000_000u64;
        let entries = vec![entry("gone", UNRESOLVED_UID, now - 3600), entry("fresh", 10_001, now - 3600), entry("host", 1_000, now - 3600)];
        let picked = |unresolved_are_gone: bool| -> Vec<(String, &str)> {
            entries_to_remove(&entries, &HashMap::new(), now, PASSDB_MAX_AGE, &[], unresolved_are_gone)
                .into_iter()
                .map(|(entry, why)| (entry.name, why))
                .collect()
        };
        assert!(picked(false).is_empty(), "the directory is silent: nothing is picked");
        assert_eq!(picked(true), vec![("gone".to_string(), "its name is not in the directory any more")]);
    }

    /// A name given to another account shows that account's uid beside the
    /// password of the one who had it: the entry goes, also when the name is
    /// a host account's now. One written for the uid the name still has
    /// stays, and so does one nobody recorded.
    #[test]
    fn the_entry_of_a_name_another_account_has_now_is_picked() {
        let now = 100_000_000u64;
        let entries = vec![
            entry("reused", 10_002, now - 3600),
            entry("local-now", 1_000, now - 3600),
            entry("same", 10_003, now - 3600),
            entry("by-hand", 1_001, now - 3600),
            entry("silent", UNRESOLVED_UID, now - 3600),
        ];
        let written_for: HashMap<String, u32> =
            [("reused", 10_001), ("local-now", 10_004), ("same", 10_003), ("silent", 10_005)].map(|(name, uid)| (name.to_string(), uid)).into();
        let picked: Vec<(String, &str)> = entries_to_remove(&entries, &written_for, now, PASSDB_MAX_AGE, &[], false)
            .into_iter()
            .map(|(entry, why)| (entry.name, why))
            .collect();
        assert_eq!(picked, vec![("reused".to_string(), ANOTHERS_NAME), ("local-now".to_string(), ANOTHERS_NAME)]);
    }

    /// Whose password an entry holds outlives the process, by name, and goes
    /// with the entry.
    #[test]
    fn whose_password_an_entry_holds_is_kept() {
        let state = crate::api::test_support::test_state();
        let passdb = Passdb::recording_in(state.system.clone());
        passdb.record_uid("alice", Some(10_001)).unwrap();
        passdb.record_uid("bob", Some(10_002)).unwrap();
        passdb.record_uid("alice", Some(10_003)).unwrap();
        passdb.record_uid("bob", None).unwrap();
        let restarted = Passdb::recording_in(state.system.clone());
        assert_eq!(restarted.written_for(), HashMap::from([("alice".to_string(), 10_003)]));
        assert!(Passdb::default().written_for().is_empty());
    }

    /// A passdb of its own, run with the real tools, that holds one entry for
    /// a name NSS does not have: a current user's entry with the name changed
    /// to another of the same length (what is left when the account goes away
    /// at the IdP). `None` where Samba is not installed or cannot write one.
    fn passdb_of_a_user_who_left() -> Option<(Passdb, PathBuf, String)> {
        use std::io::Write;
        use std::process::{Command, Stdio};
        // (tdbdump takes a file name for any argument, so it is looked for on
        // PATH and not run.)
        let on_path = |program: &str| {
            std::env::var_os("PATH").is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join(program).is_file()))
        };
        if !["pdbedit", "smbpasswd", "tdbdump", "tdbrestore"].into_iter().all(on_path) {
            return None;
        }
        let user = uzers::get_user_by_uid(uzers::get_current_uid())?;
        let name = user.name().to_string_lossy().into_owned();
        // Long enough not to match a part of the tdb's own keys.
        if name.len() < 4 {
            return None;
        }
        let gone: String = "zq".repeat(name.len()).chars().take(name.len()).collect();
        if uzers::get_user_by_name(&gone).is_some() {
            return None;
        }
        let dir = std::env::temp_dir().join(format!("rag-passdb-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let config = dir.join("smb.conf");
        let private = dir.display();
        std::fs::write(
            &config,
            format!(
                "[global]\n  workgroup = TEST\n  passdb backend = tdbsam:{private}/passdb.tdb\n  private dir = {private}\n  state directory = {private}\n  cache directory = {private}\n  lock directory = {private}\n"
            ),
        )
        .unwrap();
        let cleanup = |dir: &PathBuf| {
            let _ = std::fs::remove_dir_all(dir);
        };
        let mut child = Command::new("smbpasswd")
            .arg("-c")
            .arg(&config)
            .args(["-s", "-a", &name])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(b"pw12345\npw12345\n").unwrap();
        if !child.wait().unwrap().success() {
            cleanup(&dir);
            return None;
        }
        // The name is the same length, so the dump's lengths stay right.
        let tdb = dir.join("passdb.tdb");
        let dump = Command::new("tdbdump").arg(&tdb).output().unwrap().stdout;
        let (from, to) = (name.as_bytes(), gone.as_bytes());
        let mut renamed = Vec::with_capacity(dump.len());
        let mut at = 0;
        while at < dump.len() {
            if dump[at..].starts_with(from) {
                renamed.extend_from_slice(to);
                at += from.len();
            } else {
                renamed.push(dump[at]);
                at += 1;
            }
        }
        let restored = dir.join("restored.tdb");
        let mut restore = Command::new("tdbrestore").arg(&restored).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        restore.stdin.take().unwrap().write_all(&renamed).unwrap();
        if !restore.wait().unwrap().success() || std::fs::rename(&restored, &tdb).is_err() {
            cleanup(&dir);
            return None;
        }
        let passdb = Passdb { config: Some(config), ..Default::default() };
        match passdb.list() {
            Ok(listed) if listed.len() == 1 && listed[0].name == gone => Some((passdb, dir, gone)),
            _ => {
                cleanup(&dir);
                None
            }
        }
    }

    /// SE-7, with the real tools: the entry of a user who left lists with the
    /// uid column `(uid_t)-1`, and the 5-minute sweep removes it while the
    /// directory answers, not while it is silent.
    #[test]
    fn the_sweep_removes_the_entry_of_a_user_who_left_from_a_real_passdb() {
        use crate::common::directory_accounts::ScriptedDirectory;
        let Some((passdb, dir, gone)) = passdb_of_a_user_who_left() else {
            return;
        };
        let listed = passdb.list().unwrap();
        assert_eq!(listed[0].uid, UNRESOLVED_UID, "pdbedit cannot name a uid for a name NSS does not have");
        let now = listed[0].changed_at + 60;
        for (what, answers) in [("silent", Some(false)), ("nothing to ask", None)] {
            let directory = ScriptedDirectory::of(&[], answers).directory();
            assert_eq!(passdb.purge(&directory, now, PASSDB_MAX_AGE), 0, "{what}");
            assert_eq!(passdb.list().unwrap().len(), 1, "{what}");
        }
        let directory = ScriptedDirectory::of(&[], Some(true)).directory();
        assert_eq!(passdb.purge(&directory, now, PASSDB_MAX_AGE), 1);
        assert!(passdb.list().unwrap().is_empty(), "{gone} is still in the passdb");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// SE-7, with the real tools: logging a user out removes the entries of
    /// users who left (their uid is not the one logged out), only while the
    /// directory answers.
    #[test]
    fn logging_out_removes_the_entry_of_a_user_who_left_while_the_directory_answers() {
        use crate::common::directory_accounts::ScriptedDirectory;
        let Some((passdb, dir, gone)) = passdb_of_a_user_who_left() else {
            return;
        };
        passdb.pushed.lock().insert(gone.clone(), [2u8; 32]);
        let silent = ScriptedDirectory::of(&[], Some(false)).directory();
        assert_eq!(passdb.forget_uid(20_000, &silent), 0);
        assert_eq!(passdb.list().unwrap().len(), 1);
        let directory = ScriptedDirectory::of(&[], Some(true)).directory();
        assert_eq!(passdb.forget_uid(20_000, &directory), 1);
        assert!(passdb.list().unwrap().is_empty(), "{gone} is still in the passdb");
        assert!(passdb.pushed.lock().get(&gone).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// With the real tools and a passdb of its own (skipped where Samba is not
    /// installed): the entry of a user is listed, removed by uid, and the
    /// WebDAV sync cache forgets it so the next sign-in writes it again.
    #[test]
    fn a_real_passdb_loses_the_entry_of_a_user() {
        use std::io::Write;
        use std::process::{Command, Stdio};
        if Command::new("pdbedit").arg("--version").output().is_err() {
            // Not installed here (CI): nothing to run it against.
            return;
        }
        // Any user NSS knows by name and uid.
        let Some(user) = uzers::get_user_by_uid(uzers::get_current_uid()) else {
            return;
        };
        let name = user.name().to_string_lossy().into_owned();
        let dir = std::env::temp_dir().join(format!("rag-passdb-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let config = dir.join("smb.conf");
        let private = dir.display();
        std::fs::write(
            &config,
            format!(
                "[global]\n  workgroup = TEST\n  passdb backend = tdbsam:{private}/passdb.tdb\n  private dir = {private}\n  state directory = {private}\n  cache directory = {private}\n  lock directory = {private}\n"
            ),
        )
        .unwrap();
        let mut child = Command::new("smbpasswd")
            .arg("-c")
            .arg(&config)
            .args(["-s", "-a", &name])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(b"pw12345\npw12345\n").unwrap();
        if !child.wait().unwrap().success() {
            // smbpasswd cannot write a passdb here.
            let _ = std::fs::remove_dir_all(&dir);
            return;
        }
        let passdb = Passdb { config: Some(config), ..Default::default() };
        let listed = passdb.list().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].name, name);
        assert_eq!(listed[0].uid, user.uid());
        assert!(listed[0].changed_at > 1_700_000_000);
        // The WebDAV cache thinks it is pushed; removing forgets that.
        passdb.pushed.lock().insert(name.clone(), [1u8; 32]);
        let directory = crate::common::directory_accounts::ScriptedDirectory::everyone().directory();
        assert_eq!(passdb.forget_uid(user.uid() + 1, &directory), 0, "another uid's entry is not this one's");
        assert_eq!(passdb.forget_uid(user.uid(), &directory), 1);
        assert!(passdb.list().unwrap().is_empty());
        assert!(passdb.pushed.lock().get(&name).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// SE-29: the smb.conf the setup writes (`configure_samba`, extracted from
    /// async-setup.sh and run as written) turns off the retries by which smbd
    /// goes back to root after the FUSE refused a user: the time change
    /// (`dos filetimes`) and the write of user.DOSATTRIB (`store dos
    /// attributes`). The FUSE sees the retry as uid 0 and lets it through
    /// without the owner and Write check. Where testparm is there, it is asked
    /// what smbd would run with.
    #[test]
    fn the_smb_conf_does_not_let_smbd_retry_as_root() {
        use std::process::Command;
        // What the setup writes with the share on (its name is FS_SMB_SHARE_NAME's).
        let settings = "FS_SMB_ENABLED = true\nFS_SMB_SHARE_NAME = \"rag\"";
        let conf = crate::common::setup_script::rendered(settings).join("etc/samba/smb.conf");
        let text = std::fs::read_to_string(&conf).unwrap();
        let global = text.split("\n[rag]").next().unwrap();
        for line in ["dos filetimes = no", "store dos attributes = no", "map archive = no", "dos filemode = no"] {
            assert!(global.lines().any(|l| l.trim() == line), "[global] lacks `{line}`:\n{text}");
        }
        let Ok(testparm) = Command::new("testparm").arg("-s").arg("-v").arg("--suppress-prompt").arg(&conf).output() else {
            return;
        };
        let effective = String::from_utf8_lossy(&testparm.stdout).to_string();
        if !effective.contains("dos filetimes") {
            return;
        }
        for key in ["dos filetimes", "store dos attributes", "map archive", "dos filemode"] {
            let value = effective
                .lines()
                .filter_map(|l| l.trim().strip_prefix(key).and_then(|r| r.trim().strip_prefix('=')))
                .next()
                .unwrap_or_else(|| panic!("{key} in {effective}"));
            assert_eq!(value.trim(), "No", "{key} is on for the share:\n{effective}");
        }
    }
}
