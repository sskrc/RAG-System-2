//! A Google Drive folder as the source of a mount's content
//! (architecture-review-2026-10-16.md 段 S14).
//!
//! As for a host folder, the tree keeps the mount's inodes: names, owners,
//! ACLs and uuids are rows, and each inode's Drive file id is its key in
//! `external_entries`. Drive holds the bytes. A file is read from a copy in
//! the mount's cache, named by its id and its content version, so a copy is
//! downloaded once per version and never served for another one. What
//! changed on Drive comes into the tree through the comparison of a folder's
//! listing and Drive's own change feed (`fsops::reconcile`).
//!
//! The client is blocking: the content operations are synchronous (FileOps
//! runs them off the async threads; the mount runs on its own threads), and
//! a call made on a runtime's worker hands the worker back first
//! ([`off_runtime`]).

use crate::common::fs_error::FsError;
use crate::common::inode::FileKind;
use crate::storage::local_read::LocalRead;
use crate::storage::sources::SourceEntry;
use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use reqwest::blocking::{Client, RequestBuilder, Response};
use reqwest::StatusCode;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

const DRIVE_API_BASE: &str = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE: &str = "https://www.googleapis.com/upload/drive/v3";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
/// The metadata every Drive call asks for (`md5Checksum` versions a copy).
const DRIVE_FILE_FIELDS: &str = "id,name,mimeType,size,modifiedTime,parents,md5Checksum,trashed";
const GOOGLE_FOLDER_MIME: &str = "application/vnd.google-apps.folder";
/// Google's own documents, sheets and slides have no bytes to download (they
/// would have to be exported), and shortcuts point elsewhere: neither is
/// listed.
const GOOGLE_NATIVE_MIME_PREFIX: &str = "application/vnd.google-apps.";

/// Budget for a metadata round trip (lookups, listings, renames). A Drive
/// that has not answered by then is better reported than waited on.
const METADATA_TIMEOUT: Duration = Duration::from_secs(30);
/// Content transfers get this much plus one second per
/// `TRANSFER_MIN_BYTES_PER_SECOND`, so a large file is not cut off at a
/// metadata-sized budget.
const TRANSFER_TIMEOUT_FLOOR: Duration = Duration::from_secs(120);
const TRANSFER_MIN_BYTES_PER_SECOND: u64 = 1024 * 1024;
/// How much the copies of one mount may take when the settings say nothing.
const DEFAULT_CACHE_GB: u64 = 10;

fn transfer_timeout(bytes: u64) -> Duration {
    TRANSFER_TIMEOUT_FLOOR + Duration::from_secs(bytes / TRANSFER_MIN_BYTES_PER_SECOND)
}

/// A blocking round trip from wherever it is called. On a multi-threaded
/// runtime's worker it is run with `block_in_place`, so the worker's other
/// tasks move to another thread instead of waiting behind Drive. On a
/// current-thread runtime, which has no other thread to hand its tasks to
/// (and where the blocking client may not run), it runs on a thread of its
/// own while the caller waits. Elsewhere (FUSE threads, `spawn_blocking`)
/// it just runs.
fn off_runtime<T: Send>(round_trip: impl FnOnce() -> T + Send) -> T {
    match tokio::runtime::Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(round_trip)
        }
        Ok(_) => std::thread::scope(|scope| {
            scope.spawn(round_trip).join().unwrap_or_else(|panic| std::panic::resume_unwind(panic))
        }),
        Err(_) => round_trip(),
    }
}

/// What a Drive call failed with.
#[derive(Debug)]
pub enum DriveError {
    /// Drive has no such file, or not where it was looked for.
    NotFound,
    /// The account's storage is full.
    QuotaExceeded,
    /// Drive turned the request away (the status, and its reason).
    Refused(StatusCode, String),
    /// Drive did not answer, said to wait, or answered with what could not
    /// be read.
    Unreachable(String),
    /// Not a file with bytes (a folder, a Google document).
    NoBytes,
    /// The copies on this host.
    Local(io::Error),
}

impl std::fmt::Display for DriveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound => write!(f, "Google Drive has no such file"),
            Self::QuotaExceeded => write!(f, "the Google Drive account's storage is full"),
            Self::Refused(status, reason) => write!(f, "Google Drive refused the request ({status}): {reason}"),
            Self::Unreachable(why) => write!(f, "Google Drive did not answer: {why}"),
            Self::NoBytes => write!(f, "not a Google Drive file with bytes to read"),
            Self::Local(error) => write!(f, "the Google Drive cache: {error}"),
        }
    }
}

impl std::error::Error for DriveError {}

impl From<io::Error> for DriveError {
    fn from(error: io::Error) -> Self {
        Self::Local(error)
    }
}

impl From<reqwest::Error> for DriveError {
    fn from(error: reqwest::Error) -> Self {
        Self::Unreachable(error.to_string())
    }
}

impl DriveError {
    /// As a file operation's failure, `name` being the entry it was about.
    pub fn into_fs(self, name: &str) -> FsError {
        match self {
            Self::NotFound => FsError::NotFound,
            Self::QuotaExceeded => FsError::NoSpace,
            Self::Refused(StatusCode::UNAUTHORIZED, reason) => FsError::Unavailable(reason),
            Self::Refused(StatusCode::FORBIDDEN, reason) => FsError::Denied(format!("Google Drive: {reason}")),
            Self::Refused(status, reason) => FsError::Io(format!("Google Drive {status}: {reason}")),
            Self::Unreachable(why) => FsError::Unavailable(why),
            Self::NoBytes => FsError::Denied("A Google document has no file to read".to_string()),
            Self::Local(error) => FsError::from_host(error, name),
        }
    }
}

/// The answer, or what it failed with: the status and Drive's reason. A
/// 403 is the account's quota, a rate limit (wait), or a refusal.
fn checked(response: Response) -> Result<Response, DriveError> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let body = response.text().unwrap_or_default();
    let reason = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|value| {
            let error = &value["error"];
            error["errors"][0]["reason"]
                .as_str()
                .or_else(|| error["status"].as_str())
                .or_else(|| error.as_str())
                .map(str::to_string)
        })
        .unwrap_or_default();
    Err(match (status, reason.as_str()) {
        (StatusCode::NOT_FOUND, _) => DriveError::NotFound,
        (_, "storageQuotaExceeded" | "teamDriveFileLimitExceeded" | "quotaExceeded") => DriveError::QuotaExceeded,
        (_, "rateLimitExceeded" | "userRateLimitExceeded") => DriveError::Unreachable("rate limited".to_string()),
        (StatusCode::TOO_MANY_REQUESTS, _) => DriveError::Unreachable("rate limited".to_string()),
        (status, _) if status.is_server_error() => DriveError::Unreachable(status.to_string()),
        (status, reason) => DriveError::Refused(status, reason.to_string()),
    })
}

/// Where the Drive and OAuth APIs are (a local stand-in in the tests).
#[derive(Clone, Debug)]
pub struct DriveEndpoints {
    pub api: String,
    pub upload: String,
    pub token: String,
}

impl Default for DriveEndpoints {
    fn default() -> Self {
        Self {
            api: DRIVE_API_BASE.to_string(),
            upload: DRIVE_UPLOAD_BASE.to_string(),
            token: GOOGLE_TOKEN_URL.to_string(),
        }
    }
}

/// What a Drive mount is set up with.
#[derive(Clone, Debug)]
pub struct DriveSettings {
    pub client_id: String,
    pub client_secret: String,
    pub refresh_token: String,
    /// The folder mounted: `root` (My Drive) when the settings say nothing.
    pub root_folder_id: String,
    pub shared_drive_id: Option<String>,
    pub cache_dir: PathBuf,
    /// How many bytes the copies may take; the least recently read go
    /// first.
    pub cache_budget: u64,
}

impl DriveSettings {
    /// The settings of one `gdrive` entry of `FS_BACKENDS`.
    pub fn from_backend(config: &crate::common::config::BackendConfig) -> Result<Self, String> {
        let given = |value: Option<&str>| value.map(str::trim).filter(|value| !value.is_empty()).map(str::to_string);
        let required = |value: Option<&str>, name: &str| given(value).ok_or_else(|| format!("a Google Drive mount needs {name}"));
        let root_folder_id = given(config.google_root_folder_id.as_deref()).unwrap_or_else(|| "root".to_string());
        if root_folder_id != "root" && !is_drive_id(&root_folder_id) {
            return Err("google_root_folder_id is not a Google Drive folder id".to_string());
        }
        Ok(Self {
            client_id: required(config.google_client_id.as_deref(), "google_client_id")?,
            client_secret: required(config.google_client_secret.as_deref(), "google_client_secret")?,
            refresh_token: required(config.google_refresh_token.as_deref(), "google_refresh_token")?,
            root_folder_id,
            shared_drive_id: given(config.google_shared_drive_id.as_deref()),
            cache_dir: given(config.google_cache_dir.as_deref())
                .map(PathBuf::from)
                .unwrap_or_else(|| default_cache_dir(&config.name)),
            cache_budget: config.google_cache_max_gb.unwrap_or(DEFAULT_CACHE_GB).max(1) << 30,
        })
    }
}

/// Where the copies of Drive files go when the settings name no
/// `google_cache_dir`: below the data directory, which only root may enter
/// (security-review-fixes-2026-10-06.md SR-46). The folder is named by the
/// mount's name as far as it is ASCII, and a hash of all of it, so that two
/// mounts named in Japanese do not share one.
fn default_cache_dir(name: &str) -> PathBuf {
    use sha2::Digest;
    let name = name.trim_matches('/');
    let hash = sha2::Sha256::digest(name.as_bytes());
    let hash: String = hash.iter().take(6).map(|byte| format!("{byte:02x}")).collect();
    let readable: String = sanitize_filename(name).chars().filter(|c| *c != '_').take(32).collect();
    let folder = if readable.is_empty() { hash } else { format!("{readable}-{hash}") };
    crate::common::env::env_path("RAG_DATA_DIR")
        .unwrap_or_else(crate::stores::config_store::default_state_dir)
        .join("cache")
        .join("gdrive")
        .join(folder)
}

/// The copies of a removed mount named `name`, kept where the settings put
/// them when they named no `google_cache_dir`. One the settings put
/// elsewhere is the admin's to remove.
pub fn forget_default_cache(name: &str) {
    let dir = default_cache_dir(name);
    if dir.is_dir() {
        if let Err(error) = fs::remove_dir_all(&dir) {
            tracing::warn!(cache = %dir.display(), %error, "a removed Drive mount's copies could not be removed");
        }
    }
}

#[derive(Clone)]
struct CachedToken {
    access_token: String,
    expires_at: Instant,
}

#[derive(Debug, Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: Option<u64>,
}

/// One file of Drive, as its API describes it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveFile {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub size: Option<String>,
    pub modified_time: Option<String>,
    pub parents: Option<Vec<String>>,
    pub md5_checksum: Option<String>,
    #[serde(default)]
    pub trashed: bool,
}

impl DriveFile {
    fn is_folder(&self) -> bool {
        self.mime_type == GOOGLE_FOLDER_MIME
    }

    /// A Google document, sheet, slide or shortcut (nothing to download).
    fn is_google_native(&self) -> bool {
        self.mime_type.starts_with(GOOGLE_NATIVE_MIME_PREFIX) && !self.is_folder()
    }

    /// What the tree records of it: the id as its key, and as its content
    /// version the size and the md5 (which a rename does not change), or
    /// the modification time when Drive keeps no md5.
    pub fn entry(&self) -> SourceEntry {
        let kind = if self.is_folder() { FileKind::Directory } else { FileKind::File };
        let size = if kind == FileKind::File {
            self.size.as_deref().and_then(|size| size.parse().ok()).unwrap_or(0)
        } else {
            0
        };
        let modified = self.modified_time.as_deref().unwrap_or("");
        let version = match (&kind, &self.md5_checksum) {
            (FileKind::Directory, _) => format!("folder:{modified}"),
            (_, Some(md5)) => format!("{size}:md5:{md5}"),
            (_, None) => format!("{size}:time:{modified}"),
        };
        SourceEntry {
            mode: if kind == FileKind::Directory { 0o755 } else { 0o644 },
            kind,
            size,
            mtime: parse_google_time(self.modified_time.as_deref()),
            key: self.id.clone(),
            version,
            symlink_target: None,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListFilesResponse {
    next_page_token: Option<String>,
    files: Vec<DriveFile>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AboutResponse {
    storage_quota: Option<StorageQuota>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StorageQuota {
    limit: Option<String>,
    usage: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StartPageToken {
    start_page_token: String,
}

/// One entry of Drive's change feed.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveChange {
    pub file_id: Option<String>,
    #[serde(default)]
    pub removed: bool,
    pub file: Option<DriveFile>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChangeList {
    next_page_token: Option<String>,
    new_start_page_token: Option<String>,
    #[serde(default)]
    changes: Vec<DriveChange>,
}

/// Whether `id` has the shape of a Drive file id: letters, digits, `_` and
/// `-`. Anything else would be read as more of the URL once put in its
/// path (security-review-fixes-2026-10-07.md SC-44).
fn is_drive_id(id: &str) -> bool {
    (1..=128).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

/// `<base>/files/<file_id>`, the id one path segment of its own.
fn file_url(base: &str, file_id: &str) -> Result<reqwest::Url, DriveError> {
    if !is_drive_id(file_id) {
        return Err(DriveError::NotFound);
    }
    let mut url = reqwest::Url::parse(base).map_err(|error| DriveError::Unreachable(error.to_string()))?;
    url.path_segments_mut()
        .map_err(|()| DriveError::Unreachable("the Google Drive endpoint cannot hold a path".to_string()))?
        .pop_if_empty()
        .extend(["files", file_id]);
    Ok(url)
}

fn escape_drive_query(value: &str) -> String {
    value.replace('\\', "\\\\").replace('\'', "\\'")
}

fn parse_google_time(value: Option<&str>) -> SystemTime {
    value
        .and_then(|raw| DateTime::parse_from_rfc3339(raw).ok())
        .map(|time| {
            let utc = time.with_timezone(&Utc);
            SystemTime::UNIX_EPOCH
                + Duration::from_secs(utc.timestamp().max(0) as u64)
                + Duration::from_nanos(utc.timestamp_subsec_nanos() as u64)
        })
        .unwrap_or(SystemTime::UNIX_EPOCH)
}

/// The name an entry is listed under. A Drive name may hold a `/` or a
/// control character, be `..`, or be longer than a component may be: such
/// a name made the mount's readdir fail for the whole folder (SD-59). A
/// name that is a plain component stays as it is; any other has those
/// characters replaced by `_`, is cut to fit, and ends in a few characters
/// of the id, so that two of them, or one and an ordinary name, do not come
/// out the same.
pub fn display_name(name: &str, id: &str) -> String {
    use crate::common::names::{is_forbidden_name_char, validate_component_name, MAX_COMPONENT_BYTES};
    if validate_component_name(name).is_ok() {
        return name.to_string();
    }
    let replaced: String = name.chars().map(|c| if is_forbidden_name_char(c) { '_' } else { c }).collect();
    with_id_suffix(&replaced, id, MAX_COMPONENT_BYTES)
}

/// `name (<8 characters of id>)`, cut to `max` bytes.
fn with_id_suffix(name: &str, id: &str, max: usize) -> String {
    let suffix: String = id.chars().filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')).take(8).collect();
    let suffix = format!(" ({suffix})");
    let mut shown = name.to_string();
    if shown.trim().is_empty() || shown == "." || shown == ".." {
        shown = "_".to_string();
    }
    let room = max.saturating_sub(suffix.len());
    if shown.len() > room {
        let mut end = room;
        while !shown.is_char_boundary(end) {
            end -= 1;
        }
        shown.truncate(end);
    }
    shown.push_str(&suffix);
    shown
}

fn sanitize_filename(value: &str) -> String {
    value
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
        .collect()
}

/// Options for a file in the cache: never through a symlink, and readable
/// by this process only when it is created (SR-46).
fn cache_file_options() -> fs::OpenOptions {
    use std::os::unix::fs::OpenOptionsExt;
    let mut options = fs::OpenOptions::new();
    options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    options
}

/// The Drive API, with the mount's credentials.
pub struct DriveClient {
    http: Client,
    endpoints: DriveEndpoints,
    settings: DriveSettings,
    token: Mutex<Option<CachedToken>>,
}

impl DriveClient {
    fn new(settings: DriveSettings, endpoints: DriveEndpoints) -> Result<Self, DriveError> {
        Ok(Self {
            // The connect phase is bounded too, so an unreachable endpoint
            // fails fast instead of holding the caller's thread for the
            // whole budget. Content transfers set their own, size-based
            // budget (`transfer_timeout`).
            // The blocking client starts a runtime of its own, which may not
            // be done from inside another one.
            http: off_runtime(|| Client::builder().connect_timeout(Duration::from_secs(10)).timeout(METADATA_TIMEOUT).build())?,
            endpoints,
            settings,
            token: Mutex::new(None),
        })
    }

    fn access_token(&self) -> Result<String, DriveError> {
        if let Some(cached) = self.token.lock().as_ref() {
            if cached.expires_at > Instant::now() + Duration::from_secs(60) {
                return Ok(cached.access_token.clone());
            }
        }
        let request = self.http.post(&self.endpoints.token).form(&[
            ("client_id", self.settings.client_id.as_str()),
            ("client_secret", self.settings.client_secret.as_str()),
            ("refresh_token", self.settings.refresh_token.as_str()),
            ("grant_type", "refresh_token"),
        ]);
        let token: TokenResponse = match off_runtime(|| Ok::<_, DriveError>(checked(request.send()?)?.json()?)) {
            Ok(token) => token,
            // A refresh token Google no longer takes is the credentials,
            // not one request.
            Err(DriveError::Refused(_, reason)) => {
                return Err(DriveError::Refused(StatusCode::UNAUTHORIZED, format!("the OAuth token was refused: {reason}")))
            }
            Err(other) => return Err(other),
        };
        *self.token.lock() = Some(CachedToken {
            access_token: token.access_token.clone(),
            expires_at: Instant::now() + Duration::from_secs(token.expires_in.unwrap_or(3600)),
        });
        Ok(token.access_token)
    }

    /// One metadata round trip, its answer read as `T`.
    fn json<T: DeserializeOwned + Send>(&self, request: RequestBuilder) -> Result<T, DriveError> {
        let request = request.bearer_auth(self.access_token()?);
        off_runtime(|| Ok(checked(request.send()?)?.json()?))
    }

    fn all_drives() -> Vec<(&'static str, String)> {
        vec![("supportsAllDrives", "true".to_string())]
    }

    fn with_fields() -> Vec<(&'static str, String)> {
        vec![("supportsAllDrives", "true".to_string()), ("fields", DRIVE_FILE_FIELDS.to_string())]
    }

    /// files.get; `None` when Drive has no such file.
    pub fn find_file(&self, file_id: &str) -> Result<Option<DriveFile>, DriveError> {
        match self.json(self.http.get(file_url(&self.endpoints.api, file_id)?).query(&Self::with_fields())) {
            Ok(file) => Ok(Some(file)),
            Err(DriveError::NotFound) => Ok(None),
            Err(other) => Err(other),
        }
    }

    fn get_file(&self, file_id: &str) -> Result<DriveFile, DriveError> {
        self.find_file(file_id)?.ok_or(DriveError::NotFound)
    }

    /// The files in the folder `parent_id` (not in the trash).
    pub fn list_children(&self, parent_id: &str) -> Result<Vec<DriveFile>, DriveError> {
        let mut all = Vec::new();
        let mut page_token: Option<String> = None;
        loop {
            let mut params = vec![
                ("supportsAllDrives", "true".to_string()),
                ("includeItemsFromAllDrives", "true".to_string()),
                ("pageSize", "1000".to_string()),
                ("fields", format!("nextPageToken,files({DRIVE_FILE_FIELDS})")),
                ("q", format!("'{}' in parents and trashed = false", escape_drive_query(parent_id))),
            ];
            if let Some(shared) = &self.settings.shared_drive_id {
                params.push(("corpora", "drive".to_string()));
                params.push(("driveId", shared.clone()));
            }
            if let Some(token) = &page_token {
                params.push(("pageToken", token.clone()));
            }
            let page: ListFilesResponse = self.json(self.http.get(format!("{}/files", self.endpoints.api)).query(&params))?;
            all.extend(page.files);
            page_token = page.next_page_token;
            if page_token.is_none() {
                return Ok(all);
            }
        }
    }

    fn create_folder(&self, name: &str, parent_id: &str) -> Result<DriveFile, DriveError> {
        self.json(
            self.http
                .post(format!("{}/files", self.endpoints.api))
                .query(&Self::with_fields())
                .json(&json!({ "name": name, "mimeType": GOOGLE_FOLDER_MIME, "parents": [parent_id] })),
        )
    }

    /// A new file `name` in `parent_id` with the bytes of `source`: made
    /// empty, then given its content (and taken away again if that fails).
    fn create_file(&self, name: &str, parent_id: &str, source: &Path) -> Result<DriveFile, DriveError> {
        let boundary = format!("rag-system-{}", uuid::Uuid::new_v4());
        let metadata = json!({ "name": name, "parents": [parent_id] }).to_string();
        let mut body = Vec::new();
        body.extend_from_slice(format!("--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n").as_bytes());
        body.extend_from_slice(metadata.as_bytes());
        body.extend_from_slice(format!("\r\n--{boundary}\r\nContent-Type: application/octet-stream\r\n\r\n\r\n--{boundary}--\r\n").as_bytes());
        let mut params = Self::with_fields();
        params.push(("uploadType", "multipart".to_string()));
        let created: DriveFile = self.json(
            self.http
                .post(format!("{}/files", self.endpoints.upload))
                .query(&params)
                .header(reqwest::header::CONTENT_TYPE, format!("multipart/related; boundary={boundary}"))
                .body(body),
        )?;
        self.upload_media(&created.id, source).inspect_err(|_| {
            let _ = self.delete_file(&created.id);
        })
    }

    /// The content of `file_id` replaced with all of `source`.
    fn upload_media(&self, file_id: &str, source: &Path) -> Result<DriveFile, DriveError> {
        let file = fs::File::open(source)?;
        let size = file.metadata()?.len();
        let mut params = Self::with_fields();
        params.push(("uploadType", "media".to_string()));
        self.json(
            self.http
                .patch(file_url(&self.endpoints.upload, file_id)?)
                .query(&params)
                .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
                .timeout(transfer_timeout(size))
                .body(reqwest::blocking::Body::sized(file, size)),
        )
    }

    /// A new name for `file_id`, and a new folder when the two differ.
    fn update_metadata(&self, file_id: &str, name: &str, from_parent: &str, to_parent: &str) -> Result<DriveFile, DriveError> {
        let mut params = Self::with_fields();
        if from_parent != to_parent {
            params.push(("addParents", to_parent.to_string()));
            params.push(("removeParents", from_parent.to_string()));
        }
        self.json(self.http.patch(file_url(&self.endpoints.api, file_id)?).query(&params).json(&json!({ "name": name })))
    }

    /// `file_id` to Drive's trash: a delete the account can undo there.
    fn trash_file(&self, file_id: &str) -> Result<(), DriveError> {
        let trashed: Result<DriveFile, _> = self.json(
            self.http
                .patch(file_url(&self.endpoints.api, file_id)?)
                .query(&Self::with_fields())
                .json(&json!({ "trashed": true })),
        );
        match trashed {
            Ok(_) | Err(DriveError::NotFound) => Ok(()),
            Err(other) => Err(other),
        }
    }

    /// `file_id` gone for good: only a file this mount made a moment ago
    /// and could not finish.
    fn delete_file(&self, file_id: &str) -> Result<(), DriveError> {
        let request = self
            .http
            .delete(file_url(&self.endpoints.api, file_id)?)
            .query(&Self::all_drives())
            .bearer_auth(self.access_token()?);
        off_runtime(|| match checked(request.send()?) {
            Ok(_) | Err(DriveError::NotFound) => Ok(()),
            Err(other) => Err(other),
        })
    }

    /// The bytes of `file_id` into `out`.
    fn download(&self, file_id: &str, out: &mut fs::File, size: u64) -> Result<(), DriveError> {
        let mut params = Self::all_drives();
        params.push(("alt", "media".to_string()));
        let request = self
            .http
            .get(file_url(&self.endpoints.api, file_id)?)
            .query(&params)
            .timeout(transfer_timeout(size))
            .bearer_auth(self.access_token()?);
        off_runtime(|| {
            let mut response = checked(request.send()?)?;
            io::copy(&mut response, out).map_err(|error| match error.kind() {
                io::ErrorKind::StorageFull => DriveError::Local(error),
                _ => DriveError::Unreachable(error.to_string()),
            })?;
            Ok(())
        })
    }

    /// The account's quota and what it uses, when Drive says.
    fn quota(&self) -> Option<(u64, u64)> {
        let about: AboutResponse = self
            .json(self.http.get(format!("{}/about", self.endpoints.api)).query(&[("fields", "storageQuota(limit,usage)")]))
            .ok()?;
        let quota = about.storage_quota?;
        let limit = quota.limit?.parse().ok()?;
        Some((limit, quota.usage.and_then(|usage| usage.parse().ok()).unwrap_or(0)))
    }

    fn change_params(&self) -> Vec<(&'static str, String)> {
        let mut params = vec![("supportsAllDrives", "true".to_string()), ("includeItemsFromAllDrives", "true".to_string())];
        if let Some(shared) = &self.settings.shared_drive_id {
            params.push(("driveId", shared.clone()));
        }
        params
    }

    /// Where Drive's change feed stands now.
    pub fn start_page_token(&self) -> Result<String, DriveError> {
        let token: StartPageToken = self.json(
            self.http
                .get(format!("{}/changes/startPageToken", self.endpoints.api))
                .query(&self.change_params()),
        )?;
        Ok(token.start_page_token)
    }

    /// The changes since `token`, and where the feed stands after them.
    pub fn changes_since(&self, token: &str) -> Result<(Vec<DriveChange>, String), DriveError> {
        let mut changes = Vec::new();
        let mut page = token.to_string();
        loop {
            let mut params = self.change_params();
            params.push(("pageToken", page.clone()));
            params.push(("pageSize", "1000".to_string()));
            params.push(("fields", format!("nextPageToken,newStartPageToken,changes(fileId,removed,file({DRIVE_FILE_FIELDS}))")));
            let list: ChangeList = self.json(self.http.get(format!("{}/changes", self.endpoints.api)).query(&params))?;
            changes.extend(list.changes);
            match (list.next_page_token, list.new_start_page_token) {
                (Some(next), _) => page = next,
                (None, Some(new_start)) => return Ok((changes, new_start)),
                (None, None) => return Ok((changes, page)),
            }
        }
    }
}

/// A Drive mount's source: the client, the mounted folder, and the copies.
pub struct Drive {
    client: DriveClient,
    cache_dir: PathBuf,
    cache_budget: u64,
    /// The mounted folder's id, once Drive has said it (`root` is an alias).
    root: Mutex<Option<String>>,
    /// Downloads in flight, one turn per file id, so two readers of a file
    /// do not both fetch it.
    fetching: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    /// One eviction at a time, so two do not count the same copies.
    evicting: Mutex<()>,
}

impl Drive {
    pub fn new(settings: DriveSettings) -> Result<Self, DriveError> {
        Self::with_endpoints(settings, DriveEndpoints::default())
    }

    pub fn with_endpoints(settings: DriveSettings, endpoints: DriveEndpoints) -> Result<Self, DriveError> {
        crate::common::scratch::prepare_private_dir(&settings.cache_dir)?;
        // A download cut off by a restart left its temporary file.
        for entry in fs::read_dir(&settings.cache_dir)?.flatten() {
            if entry.file_name().to_string_lossy().contains(".tmp-") {
                let _ = fs::remove_file(entry.path());
            }
        }
        let (cache_dir, cache_budget) = (settings.cache_dir.clone(), settings.cache_budget);
        Ok(Self {
            client: DriveClient::new(settings, endpoints)?,
            cache_dir,
            cache_budget,
            root: Mutex::new(None),
            fetching: Mutex::new(HashMap::new()),
            evicting: Mutex::new(()),
        })
    }

    pub fn client(&self) -> &DriveClient {
        &self.client
    }

    /// The mounted folder's id; asked of Drive the first time (and until it
    /// answers).
    pub fn root_id(&self) -> Result<String, DriveError> {
        if let Some(root) = self.root.lock().clone() {
            return Ok(root);
        }
        let folder = self.client.get_file(&self.client.settings.root_folder_id)?;
        if !folder.is_folder() {
            return Err(DriveError::Refused(StatusCode::BAD_REQUEST, "the mounted id is not a folder".to_string()));
        }
        *self.root.lock() = Some(folder.id.clone());
        Ok(folder.id)
    }

    /// The entries of the folder `id`, by the names they are listed under:
    /// a name the tree cannot hold is changed (SD-59), and a name Drive has
    /// twice in the folder gets the id's characters on all but the first
    /// (the files in the order of their ids, so the same one keeps it).
    pub fn list(&self, id: &str) -> Result<Vec<(String, SourceEntry)>, DriveError> {
        let mut files: Vec<DriveFile> =
            self.client.list_children(id)?.into_iter().filter(|file| !file.is_google_native()).collect();
        files.sort_by(|a, b| a.id.cmp(&b.id));
        let mut seen = std::collections::HashSet::new();
        let mut entries = Vec::new();
        for file in files {
            let mut name = display_name(&file.name, &file.id);
            if !seen.insert(name.clone()) {
                name = with_id_suffix(&name, &file.id, crate::common::names::MAX_COMPONENT_BYTES);
                seen.insert(name.clone());
            }
            entries.push((name, file.entry()));
        }
        Ok(entries)
    }

    /// What Drive says about `id` now; `None` when it is gone or in the
    /// trash.
    pub fn stat(&self, id: &str) -> Result<Option<SourceEntry>, DriveError> {
        Ok(self.client.find_file(id)?.filter(|file| !file.trashed).map(|file| file.entry()))
    }

    /// The file `id` to read. `recorded` is the content version the tree
    /// has for it: a copy of that version is read as it is, without asking
    /// Drive (what changed there comes in through the change feed). Any
    /// other is downloaded first, at the version Drive has now.
    pub fn read(&self, id: &str, recorded: Option<&str>) -> Result<LocalRead, DriveError> {
        Ok(LocalRead::held(self.open_copy(id, recorded)?))
    }

    /// The copy of `id`, open to read: the recorded version's when there is
    /// one, else Drive's current one, downloaded.
    pub fn open_copy(&self, id: &str, recorded: Option<&str>) -> Result<fs::File, DriveError> {
        if !is_drive_id(id) {
            return Err(DriveError::NotFound);
        }
        let turn = self.fetching.lock().entry(id.to_string()).or_default().clone();
        let opened = {
            let _turn = turn.lock();
            self.open_copy_in_turn(id, recorded)
        };
        drop(turn);
        self.fetching.lock().retain(|_, turn| Arc::strong_count(turn) > 1);
        opened
    }

    fn open_copy_in_turn(&self, id: &str, recorded: Option<&str>) -> Result<fs::File, DriveError> {
        if let Some(version) = recorded {
            if let Ok(file) = self.open_cached(id, version) {
                return Ok(file);
            }
        }
        let file = self.client.get_file(id)?;
        if file.trashed {
            return Err(DriveError::NotFound);
        }
        if file.is_folder() || file.is_google_native() {
            return Err(DriveError::NoBytes);
        }
        let entry = file.entry();
        if let Ok(file) = self.open_cached(id, &entry.version) {
            return Ok(file);
        }
        let _reserved = self.make_room(id, entry.size)?;
        let temp = self.cache_dir.join(format!("{id}.tmp-{}", uuid::Uuid::new_v4()));
        let fetched = (|| {
            // A fresh name in the mount's own folder (SR-46): 0600, and
            // nothing that was already there.
            let mut out = cache_file_options().write(true).create_new(true).open(&temp)?;
            self.client.download(id, &mut out, entry.size)?;
            out.sync_all()?;
            fs::rename(&temp, self.copy_path(id, &entry.version))?;
            Ok::<_, DriveError>(())
        })();
        if let Err(error) = fetched {
            let _ = fs::remove_file(&temp);
            return Err(error);
        }
        self.remove_copies(id, Some(&entry.version));
        self.open_cached(id, &entry.version).map_err(DriveError::Local)
    }

    /// `<id>@<version>`: the copy of one version of one file.
    fn copy_path(&self, id: &str, version: &str) -> PathBuf {
        self.cache_dir.join(format!("{id}@{}", sanitize_filename(version)))
    }

    /// The copy of `id` at `version`, opened, its date moved to now (the
    /// eviction takes the least recently read first).
    fn open_cached(&self, id: &str, version: &str) -> io::Result<fs::File> {
        let file = cache_file_options().read(true).open(self.copy_path(id, version))?;
        let _ = file.set_modified(SystemTime::now());
        Ok(file)
    }

    /// The copies of `id`, all but `keep`'s version.
    fn remove_copies(&self, id: &str, keep: Option<&str>) {
        let prefix = format!("{id}@");
        let kept = keep.map(|version| format!("{id}@{}", sanitize_filename(version)));
        let Ok(entries) = fs::read_dir(&self.cache_dir) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with(&prefix) && Some(&name) != kept.as_ref() {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    /// Room for `incoming` bytes: the least recently read copies (not
    /// `id`'s) go until the copies fit the budget and the disk keeps its
    /// floor. A copy that is open stays readable through its descriptor.
    /// Returns the disk's reservation for the download.
    fn make_room(&self, id: &str, incoming: u64) -> Result<crate::common::disk_floor::ServerWrite, DriveError> {
        let _evicting = self.evicting.lock();
        let own = format!("{id}@");
        let mut copies: Vec<(SystemTime, u64, PathBuf)> = fs::read_dir(&self.cache_dir)?
            .flatten()
            .filter(|entry| {
                let name = entry.file_name().to_string_lossy().into_owned();
                name.contains('@') && !name.contains(".tmp-") && !name.starts_with(&own)
            })
            .filter_map(|entry| {
                let meta = entry.metadata().ok()?;
                Some((meta.modified().unwrap_or(SystemTime::UNIX_EPOCH), meta.len(), entry.path()))
            })
            .collect();
        copies.sort();
        let mut held: u64 = copies.iter().map(|(_, size, _)| size).sum();
        let mut copies = copies.into_iter();
        loop {
            if held + incoming <= self.cache_budget {
                if let Ok(reserved) = crate::common::disk_floor::admit_server_write(self.cache_dir.clone(), incoming) {
                    return Ok(reserved);
                }
            }
            match copies.next() {
                Some((_, size, path)) => {
                    let _ = fs::remove_file(path);
                    held -= size;
                }
                // Nothing left to evict: a file larger than the budget is
                // still read; the disk's floor is not crossed.
                None => {
                    return crate::common::disk_floor::admit_server_write(self.cache_dir.clone(), incoming)
                        .map_err(|full| DriveError::Local(io::Error::new(io::ErrorKind::StorageFull, full.to_string())))
                }
            }
        }
    }

    pub fn create_file(&self, parent_id: &str, name: &str, source: &Path) -> Result<SourceEntry, DriveError> {
        Ok(self.client.create_file(name, parent_id, source)?.entry())
    }

    pub fn mkdir(&self, parent_id: &str, name: &str) -> Result<SourceEntry, DriveError> {
        Ok(self.client.create_folder(name, parent_id)?.entry())
    }

    /// New contents for `id`. The copy of the old version goes.
    pub fn replace(&self, id: &str, source: &Path) -> Result<SourceEntry, DriveError> {
        let uploaded = self.client.upload_media(id, source)?.entry();
        self.remove_copies(id, None);
        Ok(uploaded)
    }

    /// `id` to Drive's trash, and its copies out of the cache.
    pub fn remove(&self, id: &str) -> Result<(), DriveError> {
        self.client.trash_file(id)?;
        self.remove_copies(id, None);
        Ok(())
    }

    /// `id`, which this mount made a moment ago and the tree would not
    /// take, gone for good (not to the trash: nobody saw it).
    pub fn discard(&self, id: &str) {
        let _ = self.client.delete_file(id);
        self.remove_copies(id, None);
    }

    /// The copies of a file the tree no longer has (gone from Drive).
    pub fn forget(&self, id: &str) {
        if is_drive_id(id) {
            self.remove_copies(id, None);
        }
    }

    pub fn rename(&self, id: &str, name: &str, from_parent: &str, to_parent: &str) -> Result<SourceEntry, DriveError> {
        Ok(self.client.update_metadata(id, name, from_parent, to_parent)?.entry())
    }

    /// Blocks, free blocks, blocks free to users, and the block size, from
    /// the account's quota (1 TiB free when Drive says nothing: a shared
    /// drive has no quota of its own).
    pub fn statfs(&self) -> (u64, u64, u64, u32) {
        const BLOCK: u64 = 4096;
        let (limit, usage) = self.client.quota().unwrap_or((1 << 40, 0));
        let free = limit.saturating_sub(usage) / BLOCK;
        (limit / BLOCK, free, free, BLOCK as u32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::test_drive::FakeDrive;
    use std::io::Read;
    use std::sync::atomic::Ordering;

    struct Cache(PathBuf);

    impl Cache {
        fn new() -> Self {
            Self(std::env::temp_dir().join(format!("rag-drive-cache-{}", uuid::Uuid::new_v4())))
        }

        /// The copies, by name.
        fn copies(&self) -> Vec<String> {
            let mut names: Vec<String> =
                fs::read_dir(&self.0).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
            names.sort();
            names
        }
    }

    impl Drop for Cache {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn read_all(read: &LocalRead) -> String {
        let mut text = String::new();
        fs::File::open(read.path()).unwrap().read_to_string(&mut text).unwrap();
        text
    }

    /// PA-73: a copy is downloaded once per content version. A read that
    /// names the version the tree has does not ask Drive; a new version
    /// replaces the old copy.
    #[test]
    fn a_copy_is_downloaded_once_per_version() {
        let fake = FakeDrive::new();
        let root = fake.put_folder("myDriveRoot", "mounted");
        let id = fake.put(&root, "a.txt", b"one");
        let cache = Cache::new();
        let drive = fake.source(&root, &cache.0, 1 << 30);

        let version = drive.stat(&id).unwrap().unwrap().version;
        assert_eq!(read_all(&drive.read(&id, None).unwrap()), "one");
        assert_eq!(read_all(&drive.read(&id, Some(&version)).unwrap()), "one");
        assert_eq!(fake.downloads.load(Ordering::SeqCst), 1);

        fake.edit(&id, |file| file.content = b"two".to_vec());
        // The tree's version is the old one until the feed says otherwise:
        // its copy is read as it is.
        assert_eq!(read_all(&drive.read(&id, Some(&version)).unwrap()), "one");
        assert_eq!(read_all(&drive.read(&id, None).unwrap()), "two");
        assert_eq!(fake.downloads.load(Ordering::SeqCst), 2);
        assert_eq!(cache.copies().len(), 1, "the old copy went: {:?}", cache.copies());
    }

    /// The copies keep to the budget, the least recently read going first;
    /// one still open stays readable.
    #[test]
    fn the_cache_keeps_to_its_budget() {
        let fake = FakeDrive::new();
        let root = fake.put_folder("myDriveRoot", "mounted");
        let a = fake.put(&root, "a", b"aaaaaa");
        let b = fake.put(&root, "b", b"bbbbbb");
        let cache = Cache::new();
        let drive = fake.source(&root, &cache.0, 10);
        let held = drive.read(&a, None).unwrap();
        drive.read(&b, None).unwrap();
        let copies = cache.copies();
        assert_eq!(copies.len(), 1);
        assert!(copies[0].starts_with(&format!("{b}@")), "{copies:?}");
        assert_eq!(read_all(&held), "aaaaaa", "an open copy is read to the end");
    }

    /// SD-59: a name the tree cannot hold is listed changed, two of the same
    /// name apart, and a Google document not at all; every page is read.
    #[test]
    fn a_folder_is_listed_by_names_the_tree_can_hold() {
        let fake = FakeDrive::new();
        let root = fake.put_folder("myDriveRoot", "mounted");
        let slash = fake.put(&root, "a/b", b"");
        let first = fake.put(&root, "same", b"1");
        let second = fake.put(&root, "same", b"2");
        fake.put(&root, "..", b"");
        fake.put_document(&root, "notes");
        let cache = Cache::new();
        let drive = fake.source(&root, &cache.0, 1 << 30);
        let listed: HashMap<String, String> =
            drive.list(&root).unwrap().into_iter().map(|(name, entry)| (name, entry.key)).collect();
        assert_eq!(listed.len(), 4, "{listed:?}");
        assert_eq!(listed[&format!("a_b ({slash})")], slash);
        assert_eq!(listed["same"], first);
        assert_eq!(listed[&format!("same ({second})")], second);
        assert!(listed.keys().all(|name| crate::common::names::validate_component_name(name).is_ok()));
        let long = display_name(&"あ".repeat(200), "abcdefghijk");
        assert!(long.len() <= crate::common::names::MAX_COMPONENT_BYTES && long.ends_with(" (abcdefgh)"), "{long}");
    }

    /// What Drive answers with comes back as what it means for a file
    /// operation: the account's quota is a full disk, a rate limit or a
    /// server's failure is Drive not answering, a refusal a denial.
    #[test]
    fn drive_errors_come_back_typed() {
        let fake = FakeDrive::new();
        let root = fake.put_folder("myDriveRoot", "mounted");
        let id = fake.put(&root, "a", b"a");
        let cache = Cache::new();
        let drive = fake.source(&root, &cache.0, 1 << 30);
        let failing = |status: u16, reason: &'static str| {
            *fake.failing.lock() = Some((status, reason));
            drive.stat(&id).unwrap_err().into_fs("a")
        };
        assert_eq!(failing(403, "storageQuotaExceeded"), FsError::NoSpace);
        assert!(matches!(failing(403, "userRateLimitExceeded"), FsError::Unavailable(_)));
        assert!(matches!(failing(503, "backendError"), FsError::Unavailable(_)));
        assert!(matches!(failing(403, "insufficientFilePermissions"), FsError::Denied(_)));
        *fake.failing.lock() = None;
        assert!(drive.stat("not/an id").is_err_and(|error| matches!(error, DriveError::NotFound)));
    }

    /// Two mounts named in Japanese get folders of their own.
    #[test]
    fn mounts_named_alike_get_cache_folders_of_their_own() {
        let a = default_cache_dir("/ドライブ");
        let b = default_cache_dir("/写真共有");
        assert_ne!(a, b);
        let folder = |name: &str| default_cache_dir(name).file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(folder("/ドライブ").len(), 12, "the hash alone");
        assert!(folder("/team/Drive").starts_with("teamDrive-"));
        assert_ne!(folder("/team/Drive"), folder("/teamDrive"));
    }

    /// The blocking client runs from a multi-threaded runtime's worker, a
    /// current-thread runtime, a blocking thread, and no runtime at all.
    #[test]
    fn off_runtime_runs_from_anywhere() {
        let fake = FakeDrive::new();
        let root = fake.put_folder("myDriveRoot", "mounted");
        let cache = Cache::new();
        let drive = Arc::new(fake.source(&root, &cache.0, 1 << 30));
        assert_eq!(drive.root_id().unwrap(), root);
        let current = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        assert!(current.block_on(async { drive.stat(&root) }).unwrap().is_some());
        let multi = tokio::runtime::Builder::new_multi_thread().worker_threads(1).enable_all().build().unwrap();
        let on_worker = drive.clone();
        assert!(multi.block_on(async move { tokio::spawn(async move { on_worker.stat(&root) }).await }).unwrap().unwrap().is_some());
        let blocking = drive.clone();
        assert!(multi.block_on(async move { tokio::task::spawn_blocking(move || blocking.statfs()).await }).unwrap().0 > 0);
    }
}
