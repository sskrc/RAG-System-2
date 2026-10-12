use crate::storage::backend::{BackendResult, StorageBackend};
use crate::storage::backend_access::BackendAccess;
use crate::common::config::BackendConfig;
use crate::common::inode::{Acl, FileKind, Inode, StorageMode};
use crate::common::metadata::{MetadataStore, ROOT_INODE};
use chrono::{DateTime, Utc};
use reqwest::blocking::Client;
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::json;
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use parking_lot::Mutex;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

const DRIVE_API_BASE: &str = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE: &str = "https://www.googleapis.com/upload/drive/v3";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
/// The metadata every Drive call asks for (`md5Checksum` versions the cache).
const DRIVE_FILE_FIELDS: &str = "id,name,mimeType,size,createdTime,modifiedTime,parents,md5Checksum";
const GOOGLE_FOLDER_MIME: &str = "application/vnd.google-apps.folder";
const BLOCK_SIZE: u64 = 4096;

type BoxError = Box<dyn std::error::Error + Send + Sync>;

/// Where the Drive and OAuth APIs are (a local stand-in in the tests).
#[derive(Clone)]
struct DriveEndpoints {
    api: String,
    upload: String,
    token: String,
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

#[derive(Clone)]
struct GoogleDriveClient {
    http: Client,
    endpoints: DriveEndpoints,
    client_id: String,
    client_secret: String,
    refresh_token: String,
    shared_drive_id: Option<String>,
    token: Arc<Mutex<Option<CachedToken>>>,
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

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DriveFile {
    id: String,
    name: String,
    mime_type: String,
    size: Option<String>,
    created_time: Option<String>,
    modified_time: Option<String>,
    parents: Option<Vec<String>>,
    md5_checksum: Option<String>,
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

/// How long an unreachable Drive is left alone before the next attempt.
const ROOT_RETRY: Duration = Duration::from_secs(30);

/// Most folders one uuid lookup asks Drive about on its way up to the
/// mounted folder; a file deeper than that (or in a parent cycle) is refused.
const MAX_ANCESTOR_LOOKUPS: usize = 64;

/// How long a folder found below the mounted one is trusted to still be
/// there, so a page of files in one folder costs one walk, not one each.
const INSIDE_FOLDER_TTL: Duration = Duration::from_secs(60);

/// Most entries remembered as inside the mounted folder at once. Past it the
/// stale ones go, then all: what is forgotten is asked about again, never
/// trusted.
const INSIDE_CAP: usize = 100_000;

/// How long a uuid this backend did not find below the mounted folder is
/// answered from memory. Every uuid the other backends do not know reaches
/// Drive, and a shared link's recipient can send them; each cost one
/// files.get, or up to `MAX_ANCESTOR_LOOKUPS` for an id outside the mount,
/// against the account's quota (security-review-2026-10-07.md SC-44).
const MISSING_ID_TTL: Duration = Duration::from_secs(60);

/// Most uuids remembered as missing at once.
const MISSING_ID_CAP: usize = 4096;

/// Whether `id` has the shape of a Drive file id: letters, digits, `_` and
/// `-`. Anything else was read as more of the URL (`/`, `..`, `?`, `#`)
/// once put in its path (SC-44).
fn is_drive_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

/// `<base>/files/<file_id>`, the id one path segment of its own.
fn file_url(base: &str, file_id: &str) -> Result<reqwest::Url, BoxError> {
    if !is_drive_id(file_id) {
        return Err("not a Google Drive file id".into());
    }
    let mut url = reqwest::Url::parse(base)?;
    url.path_segments_mut()
        .map_err(|()| "the Google Drive endpoint cannot hold a path")?
        .pop_if_empty()
        .extend(["files", file_id]);
    Ok(url)
}

/// Whether the Drive folder this backend mounts has been reached.
///
/// Resolved at startup, but a failure there no longer stops the service: the
/// backend keeps its place in the list (the global inos of every backend after
/// it depend on that position) and stays empty until the folder answers
/// (PA-32).
enum RootState {
    Online(String),
    Offline {
        reason: String,
        retry_at: Instant,
        /// A configuration error: nothing to retry until the settings change.
        permanent: bool,
    },
}

pub struct GoogleDriveBackend {
    client: GoogleDriveClient,
    requested_root: String,
    root: Mutex<RootState>,
    cache_dir: PathBuf,
    /// Owner and ACL every Drive entry carries: Drive has no uids, so they
    /// come from the backend's settings (PA-76), and unset it is admins only
    /// (security-review-2026-10-06.md SR-17).
    access: BackendAccess,
    ino_to_id: Mutex<HashMap<u64, String>>,
    id_to_ino: Mutex<HashMap<String, u64>>,
    /// Folders a uuid lookup found below the mounted one, and when.
    inside_folders: Mutex<HashMap<String, Instant>>,
    /// Uuids a lookup did not find below the mounted one, and when (SC-44).
    missing_ids: Mutex<HashMap<String, Instant>>,
    writers: Writers,
    next_temp_ino: AtomicU64,
}

impl GoogleDriveBackend {
    pub fn from_config(config: &BackendConfig) -> Result<Self, BoxError> {
        Self::with_endpoints(config, DriveEndpoints::default())
    }

    fn with_endpoints(config: &BackendConfig, endpoints: DriveEndpoints) -> Result<Self, BoxError> {
        let client_id = required_config(config.google_client_id.as_deref(), "google_client_id")?;
        let client_secret = required_config(
            config.google_client_secret.as_deref(),
            "google_client_secret",
        )?;
        let refresh_token = required_config(
            config.google_refresh_token.as_deref(),
            "google_refresh_token",
        )?;
        let shared_drive_id = config
            .google_shared_drive_id
            .as_ref()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty());
        let cache_dir = config
            .google_cache_dir
            .as_ref()
            .map(PathBuf::from)
            .unwrap_or_else(|| default_cache_dir(&config.name));
        prepare_cache_dir(&cache_dir)?;
        // A mistyped ACL makes the backend unavailable, not wide open.
        let access = BackendAccess::from_config(config)?;

        let client = GoogleDriveClient::new(
            client_id,
            client_secret,
            refresh_token,
            shared_drive_id,
            endpoints,
        )?;
        let requested_root = config
            .google_root_folder_id
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .unwrap_or("root")
            .to_string();
        let backend = Self {
            client,
            requested_root,
            root: Mutex::new(RootState::Offline {
                reason: "not resolved yet".to_string(),
                retry_at: Instant::now(),
                permanent: false,
            }),
            cache_dir,
            access,
            ino_to_id: Mutex::new(HashMap::new()),
            id_to_ino: Mutex::new(HashMap::new()),
            inside_folders: Mutex::new(HashMap::new()),
            missing_ids: Mutex::new(HashMap::new()),
            writers: Writers::default(),
            next_temp_ino: AtomicU64::new(2),
        };
        // Reached now if it can be; otherwise the backend starts offline and
        // tries again on use — a network that is not up yet or an expired
        // refresh token used to stop the whole service (PA-32).
        if backend.root_id().is_none() {
            tracing::warn!(
                name = config.name,
                "Google Drive backend is offline; it stays empty until Drive answers"
            );
        }
        Ok(backend)
    }

    /// A Drive backend that cannot work with the settings it has (missing
    /// credentials, an unusable cache directory). It keeps its place in the
    /// backend list, empty, so one bad mount does not take the service down
    /// (PA-32).
    pub fn unavailable(config: &BackendConfig, reason: String) -> Self {
        let client = GoogleDriveClient::new(
            String::new(),
            String::new(),
            String::new(),
            None,
            DriveEndpoints::default(),
        )
        .expect("building an HTTP client with fixed settings");
        Self {
            client,
            requested_root: String::new(),
            root: Mutex::new(RootState::Offline {
                reason,
                retry_at: Instant::now(),
                permanent: true,
            }),
            // Never created or used: the backend stays offline.
            cache_dir: default_cache_dir(&config.name),
            // An ACL that does not parse (maybe why it is unavailable) grants
            // nothing.
            access: BackendAccess::from_config(config).unwrap_or_else(|_| BackendAccess::admin_only()),
            ino_to_id: Mutex::new(HashMap::new()),
            id_to_ino: Mutex::new(HashMap::new()),
            inside_folders: Mutex::new(HashMap::new()),
            missing_ids: Mutex::new(HashMap::new()),
            writers: Writers::default(),
            next_temp_ino: AtomicU64::new(2),
        }
    }

    /// The Drive id of the mounted folder, reaching Drive for it when the
    /// backend is offline and a retry is due. `None` while it is offline.
    fn root_id(&self) -> Option<String> {
        {
            let mut root = self.root.lock();
            match &mut *root {
                RootState::Online(id) => return Some(id.clone()),
                RootState::Offline { permanent: true, .. } => return None,
                RootState::Offline { retry_at, .. } => {
                    if Instant::now() < *retry_at {
                        return None;
                    }
                    // Pushed back before the (slow) attempt, so the callers
                    // that arrive meanwhile do not all try at once.
                    *retry_at = Instant::now() + ROOT_RETRY;
                }
            }
        }
        let resolved = self.client.get_file(&self.requested_root).and_then(|file| {
            if file.mime_type == GOOGLE_FOLDER_MIME {
                Ok(file.id)
            } else {
                Err(format!(
                    "google_root_folder_id '{}' is not a Google Drive folder",
                    self.requested_root
                )
                .into())
            }
        });
        let mut root = self.root.lock();
        match resolved {
            Ok(id) => {
                self.ino_to_id.lock().insert(ROOT_INODE, id.clone());
                self.id_to_ino.lock().insert(id.clone(), ROOT_INODE);
                tracing::info!(root = id, "Google Drive backend is online");
                *root = RootState::Online(id.clone());
                Some(id)
            }
            Err(error) => {
                let reason = error.to_string();
                tracing::warn!(error = reason, "Google Drive is unreachable; retrying later");
                *root = RootState::Offline {
                    reason,
                    retry_at: Instant::now() + ROOT_RETRY,
                    permanent: false,
                };
                None
            }
        }
    }

    fn register_drive_id(&self, drive_id: &str) -> u64 {
        if self.root_id().as_deref() == Some(drive_id) {
            return ROOT_INODE;
        }

        if let Some(ino) = self.id_to_ino.lock().get(drive_id).copied() {
            return ino;
        }

        let mut candidate = drive_id_to_ino(drive_id);
        let mut ino_to_id = self.ino_to_id.lock();
        loop {
            match ino_to_id.get(&candidate) {
                Some(existing) if existing != drive_id => {
                    candidate += 1;
                    if candidate <= ROOT_INODE {
                        candidate = 2;
                    }
                }
                _ => break,
            }
        }

        ino_to_id.insert(candidate, drive_id.to_string());
        self.id_to_ino
            .lock()
            .insert(drive_id.to_string(), candidate);
        candidate
    }

    /// Whether `file` lies below the folder `root_id`, asking Drive for the
    /// parents of each folder on the way that no recent lookup vouched for.
    fn is_below_root(&self, root_id: &str, file: &DriveFile) -> bool {
        self.parents_reach_root(root_id, file.parents.clone().unwrap_or_default())
    }

    /// Whether one of `parents` is `root_id` or lies below it.
    fn parents_reach_root(&self, root_id: &str, parents: Vec<String>) -> bool {
        let now = Instant::now();
        let found = {
            let is_known_inside = |folder: &str| {
                self.inside_folders
                    .lock()
                    .get(folder)
                    .is_some_and(|checked| now.duration_since(*checked) < INSIDE_FOLDER_TTL)
            };
            walk_up_to_root(root_id, parents, is_known_inside, |folder| {
                Ok(self.client.get_file(folder)?.parents.unwrap_or_default())
            })
        };
        let Some(folders) = found else {
            return false;
        };
        let mut inside = self.inside_folders.lock();
        inside.retain(|_, checked| now.duration_since(*checked) < INSIDE_FOLDER_TTL);
        for folder in folders {
            inside.insert(folder, now);
        }
        true
    }

    /// The first of `file`'s parents that is the mounted folder or below it.
    /// A parent outside it is not a way out: the entry was moved there on
    /// Drive's side after it was seen inside, and naming that folder as its
    /// parent walks from the entry to the rest of the Drive
    /// (security-review-2026-10-10.md SD-58).
    fn inside_parent(&self, root_id: &str, file: &DriveFile) -> Option<String> {
        file.parents
            .iter()
            .flatten()
            .find(|parent| self.parents_reach_root(root_id, vec![(*parent).clone()]))
            .cloned()
    }

    /// Whether `file` is the mounted folder or lies below it; one that does
    /// is remembered as inside for a while.
    fn entry_is_inside(&self, root_id: &str, file: &DriveFile) -> bool {
        if file.id == root_id {
            return true;
        }
        if self.inside_parent(root_id, file).is_none() {
            return false;
        }
        self.mark_inside(&file.id);
        true
    }

    /// `id` was seen below the mounted folder just now (a listing of a
    /// folder that is inside, a lookup that walked up to the mount).
    fn mark_inside(&self, id: &str) {
        let now = Instant::now();
        let mut inside = self.inside_folders.lock();
        if inside.len() >= INSIDE_CAP {
            inside.retain(|_, checked| now.duration_since(*checked) < INSIDE_FOLDER_TTL);
            if inside.len() >= INSIDE_CAP {
                inside.clear();
            }
        }
        inside.insert(id.to_string(), now);
    }

    fn recently_inside(&self, id: &str) -> bool {
        self.inside_folders
            .lock()
            .get(id)
            .is_some_and(|checked| checked.elapsed() < INSIDE_FOLDER_TTL)
    }

    /// The mapping of `ino` is dropped: the entry is not (or no longer) in
    /// the mounted folder, and has no inode here.
    fn forget(&self, ino: u64, drive_id: &str) {
        if ino == ROOT_INODE {
            return;
        }
        self.ino_to_id.lock().remove(&ino);
        self.id_to_ino.lock().remove(drive_id);
    }

    fn recently_missing(&self, uuid: &str) -> bool {
        self.missing_ids
            .lock()
            .get(uuid)
            .is_some_and(|asked| asked.elapsed() < MISSING_ID_TTL)
    }

    fn remember_missing(&self, uuid: &str) {
        let mut missing = self.missing_ids.lock();
        if missing.len() >= MISSING_ID_CAP {
            missing.retain(|_, asked| asked.elapsed() < MISSING_ID_TTL);
            if missing.len() >= MISSING_ID_CAP {
                missing.clear();
            }
        }
        missing.insert(uuid.to_string(), Instant::now());
    }

    fn associate_inode(&self, ino: u64, drive_id: &str) {
        self.ino_to_id
            .lock()
            .insert(ino, drive_id.to_string());
        self.id_to_ino
            .lock()
            .insert(drive_id.to_string(), ino);
    }

    fn drive_id_for_ino(&self, ino: u64) -> Option<String> {
        if let Some(id) = self.ino_to_id.lock().get(&ino).cloned() {
            return Some(id);
        }
        // The root is mapped once Drive has been reached: until then every
        // path below it is unknown, and asking is the moment to retry.
        (ino == ROOT_INODE).then(|| self.root_id()).flatten()
    }

    /// [`Self::drive_id_for_ino`] for an entry that is the mounted folder or
    /// below it, which Drive is asked about when no lookup in the last
    /// minute vouched for it. The mapping outlives a move on Drive's side
    /// out of the mount, and a folder moved out would still be listed, made
    /// into, and moved into (security-review-2026-10-10.md SD-58). `Ok(None)`:
    /// not mapped, or not inside (and then forgotten).
    fn inside_id_for_ino(&self, ino: u64) -> Result<Option<String>, BoxError> {
        let Some(id) = self.drive_id_for_ino(ino) else {
            return Ok(None);
        };
        if ino == ROOT_INODE || self.recently_inside(&id) {
            return Ok(Some(id));
        }
        let Some(root_id) = self.root_id() else {
            return Ok(None);
        };
        let file = self.client.get_file(&id)?;
        if self.entry_is_inside(&root_id, &file) {
            return Ok(Some(id));
        }
        self.forget(ino, &id);
        Ok(None)
    }

    fn parent_drive_id(&self, parent_ino: u64) -> Result<String, BoxError> {
        if let Some(id) = self.inside_id_for_ino(parent_ino)? {
            return Ok(id);
        }
        if let RootState::Offline { reason, .. } = &*self.root.lock() {
            return Err(format!("Google Drive is offline: {reason}").into());
        }
        Err(format!("Parent inode {} is not mapped to Google Drive", parent_ino).into())
    }

    fn drive_file_to_inode(&self, ino: u64, file: DriveFile) -> Inode {
        let kind = if file.mime_type == GOOGLE_FOLDER_MIME {
            FileKind::Directory
        } else {
            FileKind::File
        };
        // The mounted folder's own parent is outside the mount: mapping it
        // gave `..` from the root a way into the rest of the Drive (PA-76).
        // The parent is one inside the mount: an entry moved out of it on
        // Drive's side has none, and its old one would lead out (SD-58).
        let parent_id = if ino == ROOT_INODE {
            0
        } else {
            self.root_id()
                .and_then(|root_id| self.inside_parent(&root_id, &file))
                .map(|parent| self.register_drive_id(&parent))
                .unwrap_or(0)
        };

        let created = parse_google_time(file.created_time.as_deref());
        let modified = parse_google_time(file.modified_time.as_deref());

        Inode {
            id: ino,
            parent_id,
            name: display_name(&file.name, &file.id),
            kind: kind.clone(),
            owner_uid: self.access.owner_uid,
            owner_gid: self.access.owner_gid,
            mode: if kind == FileKind::Directory {
                0o755
            } else {
                0o644
            },
            acl: self.access.acl.clone(),
            file_uuid: if kind == FileKind::File || kind == FileKind::Directory {
                Some(file.id.clone())
            } else {
                None
            },
            size: file.size.and_then(|s| s.parse().ok()).unwrap_or(0),
            atime: modified,
            mtime: modified,
            ctime: modified,
            crtime: created,
            nlink: if kind == FileKind::Directory { 2 } else { 1 },
            rdev: 0,
            xattrs: HashMap::new(),
            flags: 0,
            inline_pattern: None,
            symlink_target: None,
            storage_mode: Some(StorageMode::GoogleDrive),
        }
    }

    fn list_entries(&self, parent: u64) -> Result<Vec<crate::common::metadata::DirEntry>, BoxError> {
        let Some(drive_id) = self.inside_id_for_ino(parent)? else {
            return Ok(Vec::new());
        };
        let mut out = Vec::new();
        for child in self.client.list_children(&drive_id)? {
            let ino = self.register_drive_id(&child.id);
            // A child of a folder that is inside is inside. A folder is
            // remembered so that listing it, or what is made in it, does
            // not walk up again for a minute.
            if child.mime_type == GOOGLE_FOLDER_MIME {
                self.mark_inside(&child.id);
            }
            out.push(crate::common::metadata::DirEntry {
                // As the inode names it (SD-59): a name with a `/` in it
                // made FUSE fail the whole directory read.
                name: display_name(&child.name, &child.id),
                ino,
            });
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(out)
    }

    fn create_drive_entry(&self, inode: &Inode) -> Result<String, BoxError> {
        let parent_id = self.parent_drive_id(inode.parent_id)?;
        let created = if inode.kind == FileKind::Directory {
            self.client.create_folder(&inode.name, &parent_id)?
        } else if inode.kind == FileKind::File {
            self.client.create_empty_file(&inode.name, &parent_id)?
        } else {
            return Err("Google Drive backend only supports files and directories".into());
        };
        self.associate_inode(inode.id, &created.id);
        Ok(created.id)
    }

    fn cache_path(&self, drive_id: &str) -> PathBuf {
        self.cache_dir.join(sanitize_filename(drive_id))
    }

    fn remove_cached(&self, drive_id: &str) {
        let _ = fs::remove_file(self.cache_path(drive_id));
        let _ = fs::remove_file(version_path(&self.cache_path(drive_id)));
    }

    /// Whether a writable handle other than the caller's `own` has the
    /// copy of `drive_id` open.
    fn has_other_writer(&self, drive_id: &str, own: usize) -> bool {
        self.writers.lock().get(drive_id).is_some_and(|count| *count > own)
    }

    /// The cached copy of `drive_id`. It is downloaded again only when
    /// Drive's size or content version is not the one the copy was made
    /// from: the copy outlives the process, and used as it was it hid every
    /// change made on Drive — and the next write sent the stale copy back
    /// over them (PA-73). While a handle has it open for writing, the copy
    /// is the newest content and is never replaced under it (PA-74).
    /// `known` is Drive's metadata when the caller has just fetched it;
    /// `own_writers` is how many of the open writers are the caller's.
    fn cached_copy(
        &self,
        drive_id: &str,
        known: Option<DriveFile>,
        own_writers: usize,
    ) -> Result<PathBuf, BoxError> {
        let path = self.cache_path(drive_id);
        if self.has_other_writer(drive_id, own_writers) && path.exists() {
            return Ok(path);
        }
        let file = match known {
            Some(file) => file,
            None => self.client.get_file(drive_id)?,
        };
        let version = content_version(&file);
        if path.exists() && read_version(&path).as_deref() == Some(version.as_str()) {
            return Ok(path);
        }
        let temp = self.cache_dir.join(format!(
            "{}.tmp-{}",
            sanitize_filename(drive_id),
            uuid::Uuid::new_v4()
        ));
        let size = file.size.as_deref().and_then(|size| size.parse().ok());
        if let Err(error) = self.client.download_file(drive_id, &temp, size) {
            let _ = fs::remove_file(&temp);
            return Err(error);
        }
        // A writer that opened the copy meanwhile keeps it.
        if self.has_other_writer(drive_id, own_writers) && path.exists() {
            let _ = fs::remove_file(&temp);
            return Ok(path);
        }
        fs::rename(&temp, &path)?;
        write_version(&path, &version);
        Ok(path)
    }
}

/// Where the copies of Drive files go when the backend names no
/// `google_cache_dir`: below the data directory, which only root may enter.
/// It was `/tmp/rag-system-gdrive-<name>`, a name anyone on the host could
/// guess and make first, in a /tmp the backend shares with every local
/// account (security-review-2026-10-06.md SR-46).
fn default_cache_dir(name: &str) -> PathBuf {
    let name = if name.trim().is_empty() { "root" } else { name };
    crate::common::env::env_path("RAG_DATA_DIR")
        .unwrap_or_else(crate::stores::config_store::default_state_dir)
        .join("cache")
        .join("gdrive")
        .join(sanitize_filename(name))
}

/// Makes `dir` the backend's own: a directory (not a symlink) owned by this
/// process, mode 0700, below directories nobody else may rename it out of
/// (owned by root or this process; writable by others only when sticky, as
/// /tmp is). One someone else made first, or one reached through theirs,
/// is refused, and the backend stays offline instead of writing Drive's
/// files where they can read or swap them (SR-46). `create_dir_all` took
/// whatever was there, and made the rest 0755.
fn prepare_cache_dir(dir: &Path) -> Result<(), BoxError> {
    crate::common::scratch::prepare_private_dir(dir)
        .map_err(|error| format!("the Google Drive cache {}: {error}", dir.display()).into())
}

/// Options for a file in the cache: never through a symlink, and readable
/// by this process only when it is created (SR-46).
fn cache_file_options() -> fs::OpenOptions {
    use std::os::unix::fs::OpenOptionsExt;
    let mut options = fs::OpenOptions::new();
    options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    options
}

/// What a cached copy holds, as Drive describes the content: the size, and
/// the md5 when Drive keeps one (a rename does not change it), else the
/// modification time.
fn content_version(file: &DriveFile) -> String {
    let size = file.size.as_deref().unwrap_or("0");
    match &file.md5_checksum {
        Some(md5) => format!("{size}:md5:{md5}"),
        None => format!("{size}:time:{}", file.modified_time.as_deref().unwrap_or("")),
    }
}

/// The file beside a cached copy that records its [`content_version`].
fn version_path(cache_path: &Path) -> PathBuf {
    let mut name = cache_path.as_os_str().to_os_string();
    name.push(".version");
    PathBuf::from(name)
}

fn read_version(cache_path: &Path) -> Option<String> {
    let mut version = String::new();
    cache_file_options()
        .read(true)
        .open(version_path(cache_path))
        .and_then(|mut file| file.read_to_string(&mut version))
        .ok()?;
    Some(version)
}

/// Records `version` for the copy; if that fails the copy just reads as
/// stale next time.
fn write_version(cache_path: &Path, version: &str) {
    let target = version_path(cache_path);
    let mut temp = target.as_os_str().to_os_string();
    temp.push(format!(".tmp-{}", uuid::Uuid::new_v4()));
    let temp = PathBuf::from(temp);
    let written = cache_file_options()
        .write(true)
        .create_new(true)
        .open(&temp)
        .and_then(|mut file| file.write_all(version.as_bytes()))
        .and_then(|_| fs::rename(&temp, &target));
    if written.is_err() {
        let _ = fs::remove_file(&temp);
        let _ = fs::remove_file(&target);
    }
}

/// A count of the open writable handles per Drive id; the copy of an id
/// with one is not replaced (PA-74).
type Writers = Arc<Mutex<HashMap<String, usize>>>;

/// One writable handle's place in [`Writers`], given back on drop.
struct WriterSlot {
    writers: Writers,
    drive_id: String,
}

impl WriterSlot {
    fn take(writers: &Writers, drive_id: &str) -> Self {
        *writers.lock().entry(drive_id.to_string()).or_insert(0) += 1;
        Self {
            writers: writers.clone(),
            drive_id: drive_id.to_string(),
        }
    }
}

impl Drop for WriterSlot {
    fn drop(&mut self) {
        let mut writers = self.writers.lock();
        if let Some(count) = writers.get_mut(&self.drive_id) {
            *count = count.saturating_sub(1);
            if *count == 0 {
                writers.remove(&self.drive_id);
            }
        }
    }
}

impl MetadataStore for GoogleDriveBackend {
    fn get_inode(&self, ino: u64) -> Result<Option<Arc<Inode>>, BoxError> {
        let drive_id = match self.drive_id_for_ino(ino) {
            Some(id) => id,
            None => return Ok(None),
        };
        let file = self.client.get_file(&drive_id)?;
        // The mapping was made when the entry was inside. Moved out on
        // Drive's side since, it is no entry of this mount any more (SD-58).
        if ino != ROOT_INODE {
            let inside = self
                .root_id()
                .is_some_and(|root_id| self.entry_is_inside(&root_id, &file));
            if !inside {
                self.forget(ino, &drive_id);
                return Ok(None);
            }
        }
        Ok(Some(Arc::new(self.drive_file_to_inode(ino, file))))
    }

    fn get_inode_by_uuid(&self, uuid: &str) -> Result<Option<Arc<Inode>>, BoxError> {
        // Every uuid lookup the other backends do not answer reaches here;
        // while Drive is offline, do not spend a network round trip on each.
        let Some(root_id) = self.root_id() else {
            return Ok(None);
        };
        // Not a Drive id, or one asked about a moment ago (SC-44).
        if !is_drive_id(uuid) || self.recently_missing(uuid) {
            return Ok(None);
        }
        let file = match self.client.find_file(uuid) {
            Ok(Some(file)) => file,
            Ok(None) => {
                self.remember_missing(uuid);
                return Ok(None);
            }
            // Drive or the token failed: not a sign the id is missing.
            Err(_) => return Ok(None),
        };
        // Drive answers for any id these credentials can see — the alias
        // `root` (the whole My Drive) included — and every entry here grants
        // the same ACL, so an id from outside the mounted folder opened the
        // rest of the Drive to everyone (PA-76).
        if file.id != root_id && !self.is_below_root(&root_id, &file) {
            self.remember_missing(uuid);
            return Ok(None);
        }
        self.mark_inside(&file.id);
        let ino = self.register_drive_id(&file.id);
        Ok(Some(Arc::new(self.drive_file_to_inode(ino, file))))
    }

    /// The owner and the ACL are the settings', not the entry's to change
    /// (SR-17); the rest goes the default way, through `save_inode`.
    fn update_inode(&self, ino: u64, update: &crate::common::metadata::InodeUpdate) -> Result<bool, BoxError> {
        if let Some(refusal) = self.access.refusal(update) {
            return Err(refusal.into());
        }
        let Some(inode) = self.get_inode(ino)? else {
            return Ok(false);
        };
        let mut inode = (*inode).clone();
        update.apply_to(&mut inode);
        self.save_inode(Arc::new(inode))?;
        Ok(true)
    }

    fn save_inode(&self, inode: Arc<Inode>) -> Result<(), BoxError> {
        let drive_id = match self.drive_id_for_ino(inode.id) {
            Some(id) => id,
            None => {
                self.create_drive_entry(&inode)?;
                return Ok(());
            }
        };

        if inode.kind == FileKind::File || inode.kind == FileKind::Directory {
            // A parent only when it is inside the mount: a move into a
            // folder outside it is no move this backend makes (SD-58).
            let parent_id = if inode.parent_id == 0 {
                None
            } else {
                self.inside_id_for_ino(inode.parent_id)?
            };
            self.client
                .update_metadata(&drive_id, &inode.name, parent_id.as_deref())?;
        }
        Ok(())
    }

    fn remove_inode(&self, _ino: u64) -> Result<(), BoxError> {
        Ok(())
    }

    fn lookup(&self, parent: u64, name: &str) -> Result<Option<u64>, BoxError> {
        Ok(self
            .list_entries(parent)?
            .into_iter()
            .find(|entry| entry.name == name)
            .map(|entry| entry.ino))
    }

    fn readdir(&self, parent: u64) -> Result<Vec<crate::common::metadata::DirEntry>, BoxError> {
        self.list_entries(parent)
    }

    /// Drive files carry their own parent; `import_file` / `create_directory`
    /// already placed the entry.
    fn link_child(&self, _parent: u64, _name: &str, _child: u64) -> Result<(), BoxError> {
        Ok(())
    }

    fn unlink_child(&self, parent: u64, name: &str) -> Result<Option<u64>, BoxError> {
        self.lookup(parent, name)
    }

    fn rename_entry(
        &self,
        old_parent: u64,
        old_name: &str,
        new_parent: u64,
        new_name: &str,
    ) -> Result<(), BoxError> {
        let ino = self
            .lookup(old_parent, old_name)?
            .ok_or_else(|| format!("'{}' not found", old_name))?;
        if self.lookup(new_parent, new_name)?.is_some() {
            return Err(format!("'{}' already exists", new_name).into());
        }
        let drive_id = self
            .drive_id_for_ino(ino)
            .ok_or_else(|| format!("inode {} is not mapped", ino))?;
        let parent_id = if old_parent == new_parent {
            None
        } else {
            Some(self.parent_drive_id(new_parent)?)
        };
        self.client
            .update_metadata(&drive_id, new_name, parent_id.as_deref())?;
        Ok(())
    }

    fn next_inode(&self) -> Result<u64, BoxError> {
        Ok(self.next_temp_ino.fetch_add(1, Ordering::SeqCst))
    }

    fn save_metadata(&self) -> Result<(), BoxError> {
        Ok(())
    }

    fn set_next_inode(&self, _next: u64) -> Result<(), BoxError> {
        Ok(())
    }

    fn list_blob_ids(
        &self,
        _start_after: Option<String>,
        _limit: usize,
    ) -> Result<Vec<String>, BoxError> {
        Ok(Vec::new())
    }

    fn get_system_param(&self, _key: &str) -> Result<Option<String>, BoxError> {
        Ok(None)
    }

    fn set_system_param(&self, _key: String, _value: String) -> Result<(), BoxError> {
        Ok(())
    }

    fn log_audit(&self, _entry: crate::common::audit::AuditEntry) -> Result<(), BoxError> {
        Ok(())
    }

    fn get_audit_logs(
        &self,
        _limit: usize,
        _since_id: Option<i64>,
        _uid: Option<u32>,
    ) -> Result<Vec<crate::common::audit::AuditEntry>, BoxError> {
        Ok(Vec::new())
    }

    fn list_inodes(&self, _limit: usize, _offset: usize) -> Result<Vec<Arc<Inode>>, BoxError> {
        match self.get_inode(ROOT_INODE)? {
            Some(root) => Ok(vec![root]),
            None => Ok(Vec::new()),
        }
    }

    fn get_recursive_size(&self, ino: u64) -> Result<u64, BoxError> {
        let inode = match self.get_inode(ino)? {
            Some(inode) => inode,
            None => return Ok(0),
        };
        if inode.kind != FileKind::Directory {
            return Ok(inode.size);
        }

        let mut total = 0;
        for entry in self.list_entries(ino)? {
            total += self.get_recursive_size(entry.ino)?;
        }
        Ok(total)
    }

    fn create_share(&self, _share: crate::common::metadata::Share) -> Result<(), BoxError> {
        Ok(())
    }

    fn get_share(&self, _token: &str) -> Result<Option<crate::common::metadata::Share>, BoxError> {
        Ok(None)
    }

    fn delete_share(&self, _token: &str) -> Result<(), BoxError> {
        Ok(())
    }

    fn list_shares_for_inode(
        &self,
        _inode_id: u64,
    ) -> Result<Vec<crate::common::metadata::Share>, BoxError> {
        Ok(Vec::new())
    }

    fn list_all_shares(&self) -> Result<Vec<crate::common::metadata::Share>, BoxError> {
        Ok(Vec::new())
    }

    fn upsert_page(&self, _page: crate::common::metadata::PublishedPage) -> Result<(), BoxError> {
        Ok(())
    }

    fn get_page(
        &self,
        _slug: &str,
    ) -> Result<Option<crate::common::metadata::PublishedPage>, BoxError> {
        Ok(None)
    }

    fn delete_page(&self, _slug: &str) -> Result<(), BoxError> {
        Ok(())
    }

    fn list_pages(&self) -> Result<Vec<crate::common::metadata::PublishedPage>, BoxError> {
        Ok(Vec::new())
    }

    fn delete_pages_for_inode(&self, _inode_id: u64) -> Result<(), BoxError> {
        Ok(())
    }

    fn get_local_path(&self, ino: u64) -> Option<PathBuf> {
        let drive_id = self.inside_id_for_ino(ino).ok().flatten()?;
        self.cached_copy(&drive_id, None, 0).ok()
    }

    fn get_storage_mode(&self) -> StorageMode {
        StorageMode::GoogleDrive
    }

    fn remove_inode_data(&self, ino: u64) -> Result<(), BoxError> {
        <Self as StorageBackend>::remove_inode_data(self, ino)
    }
}

impl StorageBackend for GoogleDriveBackend {
    fn as_metadata(&self) -> &dyn MetadataStore {
        self
    }

    fn open(&self, ino: u64, flags: i32) -> Result<Box<dyn crate::storage::backend::BackendFile>, i32> {
        let drive_id = self.drive_id_for_ino(ino).ok_or(libc::ENOENT)?;
        let file = self.client.get_file(&drive_id).map_err(|_| libc::EIO)?;
        let inside = self
            .root_id()
            .is_some_and(|root_id| self.entry_is_inside(&root_id, &file));
        if !inside {
            self.forget(ino, &drive_id);
            return Err(libc::ENOENT);
        }
        if file.mime_type == GOOGLE_FOLDER_MIME {
            return Err(libc::EISDIR);
        }

        let acc_mode = flags & libc::O_ACCMODE;
        let writeable = acc_mode == libc::O_WRONLY || acc_mode == libc::O_RDWR;
        let readable = acc_mode == libc::O_RDONLY || acc_mode == libc::O_RDWR;
        let path = self.cache_path(&drive_id);
        // Held from before the copy is touched, so no reader replaces it
        // under this handle.
        let writer = writeable.then(|| WriterSlot::take(&self.writers, &drive_id));

        if (flags & libc::O_TRUNC) != 0 && writeable {
            cache_file_options()
                .write(true)
                .create(true)
                .truncate(true)
                .open(&path)
                .map_err(|e| e.raw_os_error().unwrap_or(libc::EIO))?;
            let _ = fs::remove_file(version_path(&path));
        } else {
            self.cached_copy(&drive_id, Some(file), usize::from(writer.is_some()))
                .map_err(|_| libc::EIO)?;
        }

        let mut options = cache_file_options();
        options.read(readable || writeable).write(writeable);
        if (flags & libc::O_APPEND) != 0 {
            options.append(true);
        }
        if (flags & libc::O_CREAT) != 0 {
            options.create(true);
        }

        let file = options
            .open(&path)
            .map_err(|e| e.raw_os_error().unwrap_or(libc::EIO))?;

        Ok(Box::new(GoogleDriveFile {
            file,
            path,
            drive_id,
            client: self.client.clone(),
            dirty: false,
            writeable,
            _writer: writer,
        }))
    }

    fn statfs(&self) -> (u64, u64, u64, u32) {
        match self.client.get_about() {
            Ok(Some((limit, usage))) if limit > 0 => {
                let free = limit.saturating_sub(usage) / BLOCK_SIZE;
                let total = limit / BLOCK_SIZE;
                (total, free, free, BLOCK_SIZE as u32)
            }
            _ => {
                let total = 1024 * 1024 * 1024 * 1024u64 / BLOCK_SIZE;
                (total, total / 2, total / 2, BLOCK_SIZE as u32)
            }
        }
    }

    fn remove_inode_data(&self, ino: u64) -> Result<(), BoxError> {
        if let Some(drive_id) = self.inside_id_for_ino(ino)? {
            self.client.delete_file(&drive_id)?;
            self.remove_cached(&drive_id);
            self.ino_to_id.lock().remove(&ino);
            self.id_to_ino.lock().remove(&drive_id);
        }
        Ok(())
    }

    fn import_file(
        &self,
        parent: u64,
        name: &str,
        source_path: &Path,
        _owner_uid: u32,
        _owner_gid: u32,
        _mode: u32,
        _acl: Acl,
        _rich_metadata: Option<String>,
    ) -> BackendResult<Arc<Inode>> {
        let parent_inode = self
            .get_inode(parent)?
            .ok_or_else(|| format!("Parent inode {} not found", parent))?;
        if parent_inode.kind != FileKind::Directory {
            return Err("Parent is not a directory".into());
        }
        if self.lookup(parent, name)?.is_some() {
            return Err(format!("'{}' already exists", name).into());
        }

        let parent_id = self.parent_drive_id(parent)?;
        let drive_file = self
            .client
            .create_file_from_path(name, &parent_id, source_path)?;
        let ino = self.register_drive_id(&drive_file.id);
        // The backend's owner and ACL, as every later read gives it, not the
        // creator's (SR-17).
        Ok(Arc::new(self.drive_file_to_inode(ino, drive_file)))
    }

    fn create_directory(
        &self,
        parent: u64,
        name: &str,
        _owner_uid: u32,
        _owner_gid: u32,
        _mode: u32,
        _acl: Acl,
    ) -> BackendResult<Arc<Inode>> {
        let parent_inode = self
            .get_inode(parent)?
            .ok_or_else(|| format!("Parent inode {} not found", parent))?;
        if parent_inode.kind != FileKind::Directory {
            return Err("Parent is not a directory".into());
        }
        if self.lookup(parent, name)?.is_some() {
            return Err(format!("'{}' already exists", name).into());
        }

        let parent_id = self.parent_drive_id(parent)?;
        let drive_file = self.client.create_folder(name, &parent_id)?;
        let ino = self.register_drive_id(&drive_file.id);
        Ok(Arc::new(self.drive_file_to_inode(ino, drive_file)))
    }

    fn truncate(&self, ino: u64, size: u64) -> Result<(), BoxError> {
        let drive_id = self
            .inside_id_for_ino(ino)?
            .ok_or_else(|| format!("Inode {} is not mapped to Google Drive", ino))?;
        // From the current content: a file that was not cached used to be
        // created empty here, so Drive got `size` NUL bytes (PA-75).
        let path = self.cached_copy(&drive_id, None, 0)?;
        let file = cache_file_options().write(true).open(&path)?;
        let _ = fs::remove_file(version_path(&path));
        file.set_len(size)?;
        let uploaded = self.client.upload_media_from_path(&drive_id, &path)?;
        if !self.has_other_writer(&drive_id, 0) {
            write_version(&path, &content_version(&uploaded));
        }
        Ok(())
    }

    fn materialize(&self, ino: u64) -> Result<(), BoxError> {
        if let Some(drive_id) = self.inside_id_for_ino(ino)? {
            self.cached_copy(&drive_id, None, 0)?;
        }
        Ok(())
    }
}

/// Budget for a metadata round trip (lookups, listings, renames). A Drive
/// that has not answered by then is better reported than waited on.
const METADATA_TIMEOUT: Duration = Duration::from_secs(30);
/// Content transfers get this much plus one second per
/// `TRANSFER_MIN_BYTES_PER_SECOND`, so a large file is not cut off at a
/// metadata-sized budget.
const TRANSFER_TIMEOUT_FLOOR: Duration = Duration::from_secs(120);
const TRANSFER_MIN_BYTES_PER_SECOND: u64 = 1024 * 1024;

fn transfer_timeout(bytes: u64) -> Duration {
    TRANSFER_TIMEOUT_FLOOR + Duration::from_secs(bytes / TRANSFER_MIN_BYTES_PER_SECOND)
}

/// Runs a Drive round trip without holding up the async runtime.
///
/// The client is blocking (the StorageBackend trait is synchronous), and the
/// trait is reached from async handlers through `state.metadata` — any of the
/// handlers' store calls may land on a gdrive inode. On the multi-threaded
/// runtime, `block_in_place` first hands this worker's other tasks to another
/// thread, so a slow Drive holds up the one request that waits for it rather
/// than a worker of the whole runtime (remaining.md W-4). Elsewhere (FUSE
/// threads, `spawn_blocking`, a current-thread runtime in tests) the call just
/// runs: there is no runtime worker to free, and `block_in_place` panics on a
/// current-thread runtime.
fn off_runtime<T>(round_trip: impl FnOnce() -> T) -> T {
    match tokio::runtime::Handle::try_current() {
        Ok(handle) if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread => {
            tokio::task::block_in_place(round_trip)
        }
        _ => round_trip(),
    }
}

impl GoogleDriveClient {
    fn new(
        client_id: String,
        client_secret: String,
        refresh_token: String,
        shared_drive_id: Option<String>,
        endpoints: DriveEndpoints,
    ) -> Result<Self, BoxError> {
        Ok(Self {
            endpoints,
            http: Client::builder()
                // This is a blocking client behind the synchronous
                // StorageBackend trait, so every call occupies its caller's
                // thread (see `off_runtime`). Bound the connect phase too, so
                // an unreachable endpoint fails fast instead of holding the
                // thread for the full request budget. Content transfers set
                // their own, size-based budget (`transfer_timeout`).
                .connect_timeout(Duration::from_secs(10))
                .timeout(METADATA_TIMEOUT)
                .build()?,
            client_id,
            client_secret,
            refresh_token,
            shared_drive_id,
            token: Arc::new(Mutex::new(None)),
        })
    }

    fn access_token(&self) -> Result<String, BoxError> {
        off_runtime(|| {
            {
                let token = self.token.lock();
                if let Some(cached) = token.as_ref() {
                    if cached.expires_at > Instant::now() + Duration::from_secs(60) {
                        return Ok(cached.access_token.clone());
                    }
                }
            }

            let resp = self
                .http
                .post(&self.endpoints.token)
                .form(&[
                    ("client_id", self.client_id.as_str()),
                    ("client_secret", self.client_secret.as_str()),
                    ("refresh_token", self.refresh_token.as_str()),
                    ("grant_type", "refresh_token"),
                ])
                .send()?;
            if !resp.status().is_success() {
                return Err(format!("Google OAuth token refresh failed: {}", resp.status()).into());
            }
            let token_resp: TokenResponse = resp.json()?;
            let expires_in = token_resp.expires_in.unwrap_or(3600);
            let cached = CachedToken {
                access_token: token_resp.access_token.clone(),
                expires_at: Instant::now() + Duration::from_secs(expires_in),
            };
            *self.token.lock() = Some(cached);
            Ok(token_resp.access_token)
        })
    }

    fn supports_all_drives_params(&self) -> Vec<(&'static str, String)> {
        vec![("supportsAllDrives", "true".to_string())]
    }

    fn list_params(&self) -> Vec<(&'static str, String)> {
        let mut params = vec![
            ("supportsAllDrives", "true".to_string()),
            ("includeItemsFromAllDrives", "true".to_string()),
        ];
        if let Some(shared_drive_id) = &self.shared_drive_id {
            params.push(("corpora", "drive".to_string()));
            params.push(("driveId", shared_drive_id.clone()));
        }
        params
    }

    fn get_file(&self, file_id: &str) -> Result<DriveFile, BoxError> {
        self.find_file(file_id)?
            .ok_or_else(|| format!("Google Drive files.get failed: {}", StatusCode::NOT_FOUND).into())
    }

    /// files.get, `None` when Drive has no such file.
    fn find_file(&self, file_id: &str) -> Result<Option<DriveFile>, BoxError> {
        off_runtime(|| {
            let url = file_url(&self.endpoints.api, file_id)?;
            let mut params = self.supports_all_drives_params();
            params.push((
                "fields",
                DRIVE_FILE_FIELDS.to_string(),
            ));
            let resp = self
                .http
                .get(url)
                .bearer_auth(self.access_token()?)
                .query(&params)
                .send()?;
            if resp.status() == StatusCode::NOT_FOUND {
                return Ok(None);
            }
            if !resp.status().is_success() {
                return Err(format!("Google Drive files.get failed: {}", resp.status()).into());
            }
            Ok(Some(resp.json()?))
        })
    }

    fn list_children(&self, parent_id: &str) -> Result<Vec<DriveFile>, BoxError> {
        off_runtime(|| {
            let mut all = Vec::new();
            let mut page_token: Option<String> = None;

            loop {
                let mut params = self.list_params();
                params.push(("pageSize", "1000".to_string()));
                params.push((
                    "fields",
                    format!("nextPageToken,files({DRIVE_FILE_FIELDS})"),
                ));
                params.push((
                    "q",
                    format!(
                        "'{}' in parents and trashed = false",
                        escape_drive_query(parent_id)
                    ),
                ));
                if let Some(token) = &page_token {
                    params.push(("pageToken", token.clone()));
                }

                let resp = self
                    .http
                    .get(format!("{}/files", self.endpoints.api))
                    .bearer_auth(self.access_token()?)
                    .query(&params)
                    .send()?;
                if !resp.status().is_success() {
                    return Err(format!("Google Drive files.list failed: {}", resp.status()).into());
                }
                let page: ListFilesResponse = resp.json()?;
                all.extend(page.files);
                page_token = page.next_page_token;
                if page_token.is_none() {
                    break;
                }
            }

            Ok(all)
        })
    }

    fn create_folder(&self, name: &str, parent_id: &str) -> Result<DriveFile, BoxError> {
        off_runtime(|| {
            let metadata = json!({
                "name": name,
                "mimeType": GOOGLE_FOLDER_MIME,
                "parents": [parent_id],
            });
            let mut params = self.supports_all_drives_params();
            params.push((
                "fields",
                DRIVE_FILE_FIELDS.to_string(),
            ));
            let resp = self
                .http
                .post(format!("{}/files", self.endpoints.api))
                .bearer_auth(self.access_token()?)
                .query(&params)
                .json(&metadata)
                .send()?;
            if !resp.status().is_success() {
                return Err(format!("Google Drive folder create failed: {}", resp.status()).into());
            }
            Ok(resp.json()?)
        })
    }

    fn create_empty_file(&self, name: &str, parent_id: &str) -> Result<DriveFile, BoxError> {
        self.create_multipart_file(name, parent_id, b"")
    }

    fn create_file_from_path(
        &self,
        name: &str,
        parent_id: &str,
        path: &Path,
    ) -> Result<DriveFile, BoxError> {
        let created = self.create_empty_file(name, parent_id)?;
        if let Err(err) = self.upload_media_from_path(&created.id, path) {
            let _ = self.delete_file(&created.id);
            return Err(err);
        }
        self.get_file(&created.id)
    }

    fn create_multipart_file(
        &self,
        name: &str,
        parent_id: &str,
        data: &[u8],
    ) -> Result<DriveFile, BoxError> {
        off_runtime(|| {
            let boundary = format!("rag-system-{}", uuid::Uuid::new_v4());
            let metadata = json!({
                "name": name,
                "parents": [parent_id],
            })
            .to_string();
            let mut body = Vec::new();
            body.extend_from_slice(format!("--{}\r\n", boundary).as_bytes());
            body.extend_from_slice(b"Content-Type: application/json; charset=UTF-8\r\n\r\n");
            body.extend_from_slice(metadata.as_bytes());
            body.extend_from_slice(format!("\r\n--{}\r\n", boundary).as_bytes());
            body.extend_from_slice(b"Content-Type: application/octet-stream\r\n\r\n");
            body.extend_from_slice(data);
            body.extend_from_slice(format!("\r\n--{}--\r\n", boundary).as_bytes());

            let mut params = self.supports_all_drives_params();
            params.push(("uploadType", "multipart".to_string()));
            params.push((
                "fields",
                DRIVE_FILE_FIELDS.to_string(),
            ));
            let resp = self
                .http
                .post(format!("{}/files", self.endpoints.upload))
                .bearer_auth(self.access_token()?)
                .query(&params)
                .header(
                    reqwest::header::CONTENT_TYPE,
                    format!("multipart/related; boundary={}", boundary),
                )
                .body(body)
                .send()?;
            if !resp.status().is_success() {
                return Err(format!("Google Drive file create failed: {}", resp.status()).into());
            }
            Ok(resp.json()?)
        })
    }

    fn update_metadata(
        &self,
        file_id: &str,
        name: &str,
        parent_id: Option<&str>,
    ) -> Result<DriveFile, BoxError> {
        off_runtime(|| {
            let current = self.get_file(file_id)?;
            let mut params = self.supports_all_drives_params();
            params.push((
                "fields",
                DRIVE_FILE_FIELDS.to_string(),
            ));
            if let Some(parent_id) = parent_id {
                let current_parents = current.parents.unwrap_or_default();
                if !current_parents.iter().any(|p| p == parent_id) {
                    params.push(("addParents", parent_id.to_string()));
                    if !current_parents.is_empty() {
                        params.push(("removeParents", current_parents.join(",")));
                    }
                }
            }

            let metadata = json!({ "name": name });
            let resp = self
                .http
                .patch(file_url(&self.endpoints.api, file_id)?)
                .bearer_auth(self.access_token()?)
                .query(&params)
                .json(&metadata)
                .send()?;
            if !resp.status().is_success() {
                return Err(format!("Google Drive metadata update failed: {}", resp.status()).into());
            }
            Ok(resp.json()?)
        })
    }

    /// `size` is Drive's size of the content, when known; it sets how long
    /// the transfer may take.
    fn download_file(
        &self,
        file_id: &str,
        target: &PathBuf,
        size: Option<u64>,
    ) -> Result<(), BoxError> {
        off_runtime(|| {
            let mut params = self.supports_all_drives_params();
            params.push(("alt", "media".to_string()));
            let mut resp = self
                .http
                .get(file_url(&self.endpoints.api, file_id)?)
                .bearer_auth(self.access_token()?)
                .query(&params)
                .timeout(transfer_timeout(size.unwrap_or(0)))
                .send()?;
            if resp.status() == StatusCode::BAD_REQUEST {
                return Err("Google Workspace-native files must be exported before download".into());
            }
            if !resp.status().is_success() {
                return Err(format!("Google Drive download failed: {}", resp.status()).into());
            }
            // A fresh name in the backend's own directory (SR-46): 0600,
            // and nothing that was already there.
            let mut out = cache_file_options().write(true).create_new(true).open(target)?;
            std::io::copy(&mut resp, &mut out)?;
            Ok(())
        })
    }

    fn upload_media_from_path(&self, file_id: &str, path: &Path) -> Result<DriveFile, BoxError> {
        self.upload_media_from_file(file_id, &fs::File::open(path)?)
    }

    /// Replaces the content of `file_id` with all of `file`, and returns
    /// Drive's metadata of the new content.
    fn upload_media_from_file(&self, file_id: &str, file: &fs::File) -> Result<DriveFile, BoxError> {
        off_runtime(|| {
            let size = file.metadata()?.len();
            let body = ReadFromStart {
                file: file.try_clone()?,
                position: 0,
            };
            let mut params = self.supports_all_drives_params();
            params.push(("uploadType", "media".to_string()));
            params.push(("fields", DRIVE_FILE_FIELDS.to_string()));
            let resp = self
                .http
                .patch(file_url(&self.endpoints.upload, file_id)?)
                .bearer_auth(self.access_token()?)
                .query(&params)
                .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
                .header(reqwest::header::CONTENT_LENGTH, size)
                .timeout(transfer_timeout(size))
                .body(reqwest::blocking::Body::sized(body, size))
                .send()?;
            if !resp.status().is_success() {
                return Err(format!("Google Drive media upload failed: {}", resp.status()).into());
            }
            Ok(resp.json()?)
        })
    }

    fn delete_file(&self, file_id: &str) -> Result<(), BoxError> {
        off_runtime(|| {
            let resp = self
                .http
                .delete(file_url(&self.endpoints.api, file_id)?)
                .bearer_auth(self.access_token()?)
                .query(&self.supports_all_drives_params())
                .send()?;
            if !resp.status().is_success() && resp.status() != StatusCode::NOT_FOUND {
                return Err(format!("Google Drive delete failed: {}", resp.status()).into());
            }
            Ok(())
        })
    }

    fn get_about(&self) -> Result<Option<(u64, u64)>, BoxError> {
        off_runtime(|| {
            let resp = self
                .http
                .get(format!("{}/about", self.endpoints.api))
                .bearer_auth(self.access_token()?)
                .query(&[("fields", "storageQuota(limit,usage)")])
                .send()?;
            if !resp.status().is_success() {
                return Ok(None);
            }
            let about: AboutResponse = resp.json()?;
            let Some(quota) = about.storage_quota else {
                return Ok(None);
            };
            let Some(limit) = quota.limit.and_then(|v| v.parse::<u64>().ok()) else {
                return Ok(None);
            };
            let usage = quota.usage.and_then(|v| v.parse::<u64>().ok()).unwrap_or(0);
            Ok(Some((limit, usage)))
        })
    }
}

struct GoogleDriveFile {
    file: fs::File,
    path: PathBuf,
    drive_id: String,
    client: GoogleDriveClient,
    dirty: bool,
    writeable: bool,
    /// Keeps the copy from being replaced while this handle may write it;
    /// last, so it is given back after `drop` has uploaded (PA-74).
    _writer: Option<WriterSlot>,
}

impl GoogleDriveFile {
    fn mark_dirty(&mut self) {
        if !self.dirty {
            // The copy no longer is the content Drive has, until uploaded.
            let _ = fs::remove_file(version_path(&self.path));
            self.dirty = true;
        }
    }

    fn upload_if_dirty(&mut self) -> std::io::Result<()> {
        if !self.writeable || !self.dirty {
            return Ok(());
        }
        // From this handle's own file: the path is only where the copy was
        // when it opened (PA-74).
        let uploaded = self
            .client
            .upload_media_from_file(&self.drive_id, &self.file)
            .map_err(|e| std::io::Error::other(e.to_string()))?;
        self.dirty = false;
        if is_same_file(&self.file, &self.path) {
            write_version(&self.path, &content_version(&uploaded));
        }
        Ok(())
    }
}

/// Whether `path` still names the file `file` has open.
fn is_same_file(file: &fs::File, path: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (file.metadata(), fs::metadata(path)) {
        (Ok(open), Ok(named)) => open.dev() == named.dev() && open.ino() == named.ino(),
        _ => false,
    }
}

/// Reads a file from its start with `read_at`, leaving the shared offset
/// of the handle it was cloned from alone.
struct ReadFromStart {
    file: fs::File,
    position: u64,
}

impl Read for ReadFromStart {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        use std::os::unix::fs::FileExt;
        let read = self.file.read_at(buf, self.position)?;
        self.position += read as u64;
        Ok(read)
    }
}

impl Read for GoogleDriveFile {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.file.read(buf)
    }
}

impl Write for GoogleDriveFile {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let written = self.file.write(buf)?;
        if written > 0 {
            self.mark_dirty();
        }
        Ok(written)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.file.flush()
    }
}

impl Seek for GoogleDriveFile {
    fn seek(&mut self, pos: std::io::SeekFrom) -> std::io::Result<u64> {
        self.file.seek(pos)
    }
}

impl crate::storage::backend::BackendFile for GoogleDriveFile {
    fn sync_all(&mut self) -> std::io::Result<()> {
        self.file.sync_all()?;
        self.upload_if_dirty()
    }

    /// The write reaches Drive when the file is closed, and a failed upload
    /// fails the close (PA-70 took the fsync out of every close).
    fn flush_on_close(&mut self) -> std::io::Result<()> {
        self.upload_if_dirty()
    }

    fn as_raw_fd(&self) -> Option<i32> {
        use std::os::unix::io::AsRawFd;
        Some(self.file.as_raw_fd())
    }

    fn fallocate(&mut self, mode: i32, offset: i64, length: i64) -> std::io::Result<()> {
        use std::os::unix::io::AsRawFd;
        let fd = self.file.as_raw_fd();
        let ret = unsafe { libc::fallocate(fd, mode, offset, length) };
        if ret == 0 {
            self.mark_dirty();
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }
}

impl Drop for GoogleDriveFile {
    fn drop(&mut self) {
        let _ = self.upload_if_dirty();
    }
}

fn required_config(value: Option<&str>, name: &str) -> Result<String, BoxError> {
    value
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(ToString::to_string)
        .ok_or_else(|| format!("Google Drive backend requires '{}'", name).into())
}

/// Walks up from `parents` (a file's parent folders) until one is `root_id`
/// or `is_known_inside`, asking `parents_of` for the parents of every other
/// folder. Returns the folders passed through on the way to the root — all
/// of them below it — or `None` when no path leads there: a file outside the
/// mount, the parentless My Drive root, a cycle, a folder that cannot be read,
/// or more than `MAX_ANCESTOR_LOOKUPS` folders to ask about.
fn walk_up_to_root(
    root_id: &str,
    parents: Vec<String>,
    is_known_inside: impl Fn(&str) -> bool,
    mut parents_of: impl FnMut(&str) -> Result<Vec<String>, BoxError>,
) -> Option<Vec<String>> {
    // Each folder still to look at, with the index in `asked` of the child
    // it was reached from (None: a parent of the file itself).
    let mut pending: Vec<(String, Option<usize>)> =
        parents.into_iter().map(|folder| (folder, None)).collect();
    let mut asked: Vec<(String, Option<usize>)> = Vec::new();
    let mut seen = HashSet::new();
    while let Some((folder, child)) = pending.pop() {
        if folder == root_id || is_known_inside(&folder) {
            let mut inside = Vec::new();
            let mut at = child;
            while let Some(index) = at {
                inside.push(asked[index].0.clone());
                at = asked[index].1;
            }
            return Some(inside);
        }
        if !seen.insert(folder.clone()) {
            continue;
        }
        if asked.len() == MAX_ANCESTOR_LOOKUPS {
            return None;
        }
        // One folder that cannot be read closes only its own path; a file
        // with another parent may still be inside.
        let grandparents = parents_of(&folder).unwrap_or_default();
        asked.push((folder, child));
        let index = asked.len() - 1;
        pending.extend(grandparents.into_iter().map(|parent| (parent, Some(index))));
    }
    None
}

fn drive_id_to_ino(drive_id: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    drive_id.hash(&mut hasher);
    let hash = hasher.finish() & ((1 << 48) - 1);
    if hash <= ROOT_INODE {
        hash + 2
    } else {
        hash
    }
}

fn parse_google_time(value: Option<&str>) -> SystemTime {
    value
        .and_then(|raw| DateTime::parse_from_rfc3339(raw).ok())
        .map(|dt| {
            let utc = dt.with_timezone(&Utc);
            SystemTime::UNIX_EPOCH
                + Duration::from_secs(utc.timestamp().max(0) as u64)
                + Duration::from_nanos(utc.timestamp_subsec_nanos() as u64)
        })
        .unwrap_or_else(SystemTime::now)
}

fn escape_drive_query(value: &str) -> String {
    value.replace('\\', "\\\\").replace('\'', "\\'")
}

/// The name an entry is listed and looked up under. A Drive name may hold a
/// `/`, a control character or be `..`, longer than a component may be: one
/// such name made FUSE's readdir fail with EIO for the whole folder, and
/// the ones after it in the listing could not be read (SD-59). A name that
/// is a plain component stays as it is; any other has those characters
/// replaced by `_`, is cut to fit, and ends in a few characters of the Drive
/// id so that two of them, or one and an ordinary name, do not come out
/// the same.
fn display_name(name: &str, id: &str) -> String {
    use crate::common::names::{validate_component_name, MAX_COMPONENT_BYTES};
    if validate_component_name(name).is_ok() {
        return name.to_string();
    }
    let suffix: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .take(8)
        .collect();
    let suffix = format!(" ({suffix})");
    let mut shown: String = name
        .chars()
        .map(|c| if crate::common::names::is_forbidden_name_char(c) { '_' } else { c })
        .collect();
    if shown.trim().is_empty() || shown == "." || shown == ".." {
        shown = "_".to_string();
    }
    let room = MAX_COMPONENT_BYTES - suffix.len();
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
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::inode::Permission;

    /// PA-32: a Drive backend that cannot start stays in the list, empty,
    /// and answers at once — no network round trip per lookup.
    #[test]
    fn an_unusable_drive_backend_stays_empty_without_touching_the_network() {
        let config: BackendConfig =
            serde_json::from_value(json!({"name": "drive", "backend_type": "gdrive"})).unwrap();
        // Missing credentials are a settings error; main puts this in its place.
        assert!(GoogleDriveBackend::from_config(&config).is_err());
        let backend = GoogleDriveBackend::unavailable(&config, "google_client_id is missing".into());
        let started = Instant::now();
        assert!(backend.get_inode(ROOT_INODE).unwrap().is_none());
        assert!(backend.get_inode_by_uuid("some-file").unwrap().is_none());
        let listing = backend.readdir(ROOT_INODE);
        assert!(listing.as_ref().map(|entries| entries.is_empty()).unwrap_or(true));
        let error = backend.parent_drive_id(ROOT_INODE).unwrap_err().to_string();
        assert!(error.contains("offline") && error.contains("google_client_id"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(1), "{:?}", started.elapsed());
    }

    /// A Drive where each folder has the listed parents.
    fn drive(folders: &[(&str, &[&str])]) -> HashMap<String, Vec<String>> {
        folders
            .iter()
            .map(|(id, parents)| (id.to_string(), parents.iter().map(|p| p.to_string()).collect()))
            .collect()
    }

    fn walk(
        tree: &HashMap<String, Vec<String>>,
        parents: &[&str],
        known_inside: &[&str],
        asked: &mut Vec<String>,
    ) -> Option<Vec<String>> {
        walk_up_to_root(
            "mounted",
            parents.iter().map(|p| p.to_string()).collect(),
            |folder| known_inside.contains(&folder),
            |folder| {
                asked.push(folder.to_string());
                tree.get(folder).cloned().ok_or_else(|| "404".into())
            },
        )
    }

    /// PA-76: only a file below the mounted folder is ours. My Drive's root
    /// (what the alias `root` resolves to) has no parents; a folder next to
    /// the mounted one leads to My Drive's root, never through the mount.
    #[test]
    fn a_file_is_ours_only_below_the_mounted_folder() {
        let tree = drive(&[
            ("mydrive", &[]),
            ("mounted", &["mydrive"]),
            ("a", &["mounted"]),
            ("b", &["a"]),
            ("elsewhere", &["mydrive"]),
            ("loop1", &["loop2"]),
            ("loop2", &["loop1"]),
        ]);
        let mut asked = Vec::new();
        assert_eq!(walk(&tree, &["mounted"], &[], &mut asked), Some(vec![]));
        let mut found = walk(&tree, &["b"], &[], &mut asked).unwrap();
        found.sort();
        assert_eq!(found, vec!["a", "b"], "the folders on the way are below the mount");

        // The alias `root`, a sibling of the mount, a cycle, a parent that
        // cannot be read.
        for parents in [&[][..], &["mydrive"], &["elsewhere"], &["loop1"], &["gone"]] {
            assert_eq!(walk(&tree, parents, &[], &mut Vec::new()), None, "{parents:?}");
        }
        // One of two parents inside is enough.
        assert!(walk(&tree, &["elsewhere", "a"], &[], &mut Vec::new()).is_some());

        // A folder a recent lookup vouched for ends the walk there.
        let mut asked = Vec::new();
        assert_eq!(walk(&tree, &["b"], &["a"], &mut asked), Some(vec!["b".to_string()]));
        assert_eq!(asked, vec!["b"]);
    }

    /// A chain deeper than the budget is refused without asking past it.
    #[test]
    fn a_walk_stops_after_the_lookup_budget() {
        let names: Vec<String> = (0..=MAX_ANCESTOR_LOOKUPS).map(|i| format!("f{i}")).collect();
        let mut tree = drive(&[("mounted", &[])]);
        for pair in names.windows(2) {
            tree.insert(pair[0].clone(), vec![pair[1].clone()]);
        }
        tree.insert(names[MAX_ANCESTOR_LOOKUPS].clone(), vec!["mounted".to_string()]);
        let mut asked = Vec::new();
        assert_eq!(walk(&tree, &["f0"], &[], &mut asked), None);
        assert_eq!(asked.len(), MAX_ANCESTOR_LOOKUPS);
    }

    fn file(id: &str, parents: &[&str]) -> DriveFile {
        DriveFile {
            id: id.to_string(),
            name: id.to_string(),
            mime_type: GOOGLE_FOLDER_MIME.to_string(),
            size: None,
            created_time: None,
            modified_time: None,
            parents: Some(parents.iter().map(|p| p.to_string()).collect()),
            md5_checksum: None,
        }
    }

    /// PA-76: the entries carry the configured owner and ACL, and the
    /// mounted folder does not name (or map) its own parent, which is
    /// outside the mount.
    #[test]
    fn entries_carry_the_configured_access_and_the_root_has_no_parent() {
        let config: BackendConfig = serde_json::from_value(json!({
            "name": "drive",
            "backend_type": "gdrive",
            "acl": {"*": ["Read", "Execute"], "1001": ["Read", "Write", "Delete", "Execute"]},
            "owner_uid": 1001,
            "owner_gid": 100,
        }))
        .unwrap();
        let backend = GoogleDriveBackend::unavailable(&config, "offline in the test".into());

        let root = backend.drive_file_to_inode(ROOT_INODE, file("mounted", &["mydrive"]));
        assert_eq!(root.parent_id, 0);
        assert!(backend.id_to_ino.lock().get("mydrive").is_none());

        let entry = backend.drive_file_to_inode(7, file("a", &["mounted"]));
        assert_eq!((entry.owner_uid, entry.owner_gid), (1001, 100));
        assert_eq!(entry.acl.entries["*"], vec![Permission::Read, Permission::Execute]);
        let admins = HashSet::new();
        assert!(!entry.check_acl(1002, Permission::Write, &admins));
        assert!(entry.check_acl(1002, Permission::Read, &admins));

        // Unset, root's and shared with nobody: only admins see it (SR-17).
        let unset = GoogleDriveBackend::unavailable(
            &serde_json::from_value(json!({"name": "d", "backend_type": "gdrive"})).unwrap(),
            "offline in the test".into(),
        );
        let entry = unset.drive_file_to_inode(7, file("a", &["mounted"]));
        assert_eq!((entry.owner_uid, entry.owner_gid), (0, 0));
        assert!(entry.acl.entries.is_empty());
        assert!(!entry.is_visible_by_owner_or_acl(1000));
        assert!(!entry.check_acl(20_000, Permission::Read, &admins));

        // An entry's own owner or ACL cannot be changed.
        let take_away = crate::common::metadata::InodeUpdate {
            acl: Some(Acl::default()),
            ..Default::default()
        };
        assert!(backend.update_inode(7, &take_away).is_err());
    }

    /// A principal that is neither a uid nor "*" is a settings error, so the
    /// backend starts unavailable rather than with an ACL nobody meant.
    #[test]
    fn a_mistyped_acl_is_a_settings_error() {
        let config: BackendConfig = serde_json::from_value(json!({
            "name": "drive",
            "backend_type": "gdrive",
            "acl": {"alice": ["Read"]},
        }))
        .unwrap();
        let error = BackendAccess::from_config(&config).err().unwrap().to_string();
        assert!(error.contains("alice"), "{error}");
        // Unavailable, it grants nothing.
        let backend = GoogleDriveBackend::unavailable(&config, error);
        assert!(backend.access.acl.entries.is_empty());
    }

    /// A stand-in for the Drive and OAuth APIs, enough for the cache:
    /// files.get (metadata and `alt=media`), the media upload, the token.
    #[derive(Default)]
    struct FakeDrive {
        files: parking_lot::Mutex<HashMap<String, FakeFile>>,
        downloads: std::sync::atomic::AtomicUsize,
        /// Every files.get, metadata or content.
        gets: std::sync::atomic::AtomicUsize,
        uploads: parking_lot::Mutex<Vec<(String, Vec<u8>)>>,
        /// How long files.get takes to answer.
        delay_ms: std::sync::atomic::AtomicU64,
    }

    #[derive(Clone)]
    struct FakeFile {
        /// What Drive calls it; the id when not set.
        name: Option<String>,
        parents: Vec<String>,
        folder: bool,
        content: Vec<u8>,
        revision: u64,
    }

    impl FakeDrive {
        fn put(&self, id: &str, parents: &[&str], folder: bool, content: &[u8]) {
            let mut files = self.files.lock();
            let revision = files.get(id).map_or(1, |f| f.revision + 1);
            let name = files.get(id).and_then(|f| f.name.clone());
            files.insert(
                id.to_string(),
                FakeFile {
                    name,
                    parents: parents.iter().map(|p| p.to_string()).collect(),
                    folder,
                    content: content.to_vec(),
                    revision,
                },
            );
        }

        fn content(&self, id: &str) -> Vec<u8> {
            self.files.lock()[id].content.clone()
        }

        /// Drive's name for `id`.
        fn name(&self, id: &str, name: &str) {
            self.files.lock().get_mut(id).unwrap().name = Some(name.to_string());
        }

        fn downloads(&self) -> usize {
            self.downloads.load(Ordering::SeqCst)
        }

        fn metadata(id: &str, file: &FakeFile) -> serde_json::Value {
            json!({
                "id": id,
                "name": file.name.as_deref().unwrap_or(id),
                "mimeType": if file.folder { GOOGLE_FOLDER_MIME } else { "application/octet-stream" },
                "size": file.content.len().to_string(),
                "modifiedTime": format!("2026-09-30T00:00:{:02}Z", file.revision % 60),
                "parents": file.parents,
                "md5Checksum": format!("rev-{}", file.revision),
            })
        }

        /// Serves on a port of its own, from a thread with its own runtime
        /// (the backend's client is blocking).
        fn serve(self: &Arc<Self>) -> DriveEndpoints {
            use axum::extract::{Path as UrlPath, Query, State};
            use axum::http::StatusCode as Status;
            use axum::response::IntoResponse;
            use axum::routing::{get, patch, post};

            async fn get_file(
                State(drive): State<Arc<FakeDrive>>,
                UrlPath(id): UrlPath<String>,
                Query(query): Query<HashMap<String, String>>,
            ) -> axum::response::Response {
                drive.gets.fetch_add(1, Ordering::SeqCst);
                let delay = drive.delay_ms.load(Ordering::SeqCst);
                if delay > 0 {
                    tokio::time::sleep(Duration::from_millis(delay)).await;
                }
                let Some(file) = drive.files.lock().get(&id).cloned() else {
                    return Status::NOT_FOUND.into_response();
                };
                if query.get("alt").map(String::as_str) == Some("media") {
                    drive.downloads.fetch_add(1, Ordering::SeqCst);
                    return file.content.into_response();
                }
                axum::Json(FakeDrive::metadata(&id, &file)).into_response()
            }

            /// files.list for `'<id>' in parents and trashed = false`.
            async fn list(
                State(drive): State<Arc<FakeDrive>>,
                Query(query): Query<HashMap<String, String>>,
            ) -> axum::response::Response {
                let parent = query
                    .get("q")
                    .and_then(|q| q.split('\'').nth(1))
                    .unwrap_or_default()
                    .to_string();
                let mut found: Vec<_> = drive
                    .files
                    .lock()
                    .iter()
                    .filter(|(_, file)| file.parents.contains(&parent))
                    .map(|(id, file)| FakeDrive::metadata(id, file))
                    .collect();
                found.sort_by_key(|file| file["id"].as_str().unwrap_or_default().to_string());
                axum::Json(json!({ "files": found })).into_response()
            }

            async fn upload(
                State(drive): State<Arc<FakeDrive>>,
                UrlPath(id): UrlPath<String>,
                body: axum::body::Bytes,
            ) -> axum::response::Response {
                drive.uploads.lock().push((id.clone(), body.to_vec()));
                let Some(parents) = drive.files.lock().get(&id).map(|f| f.parents.clone()) else {
                    return Status::NOT_FOUND.into_response();
                };
                let parents: Vec<&str> = parents.iter().map(String::as_str).collect();
                drive.put(&id, &parents, false, &body);
                let file = drive.files.lock()[&id].clone();
                axum::Json(FakeDrive::metadata(&id, &file)).into_response()
            }

            let app = axum::Router::new()
                .route(
                    "/token",
                    post(|| async { axum::Json(json!({"access_token": "t", "expires_in": 3600})) }),
                )
                .route("/api/files", get(list))
                .route("/api/files/:id", get(get_file))
                .route("/upload/files/:id", patch(upload))
                .with_state(self.clone());
            let (sender, receiver) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let runtime = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .unwrap();
                runtime.block_on(async move {
                    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                    sender.send(listener.local_addr().unwrap()).unwrap();
                    axum::serve(listener, app).await.unwrap();
                });
            });
            let address = receiver.recv().unwrap();
            DriveEndpoints {
                api: format!("http://{address}/api"),
                upload: format!("http://{address}/upload"),
                token: format!("http://{address}/token"),
            }
        }
    }

    /// A backend mounting the fake Drive's folder `mounted`, caching in a
    /// directory of its own.
    fn fake_backend(
        drive: &Arc<FakeDrive>,
    ) -> (GoogleDriveBackend, crate::common::scratch::ScratchPath) {
        drive.put("mydrive", &[], true, b"");
        drive.put("mounted", &["mydrive"], true, b"");
        let cache = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "gdrive-cache-test")
            .unwrap();
        let config: BackendConfig = serde_json::from_value(json!({
            "name": "drive",
            "backend_type": "gdrive",
            "google_client_id": "id",
            "google_client_secret": "secret",
            "google_refresh_token": "refresh",
            "google_root_folder_id": "mounted",
            "google_cache_dir": cache.path(),
        }))
        .unwrap();
        let backend = GoogleDriveBackend::with_endpoints(&config, drive.serve()).unwrap();
        (backend, cache)
    }

    fn read_all(backend: &GoogleDriveBackend, ino: u64) -> String {
        let mut handle = backend.open(ino, libc::O_RDONLY).unwrap();
        let mut text = String::new();
        handle.read_to_string(&mut text).unwrap();
        text
    }

    /// SC-44: a uuid that is not a Drive id never reaches Drive, and one
    /// Drive does not have, or has outside the mounted folder, is asked
    /// about once a while, not on every lookup.
    #[test]
    fn a_uuid_drive_cannot_have_or_did_not_have_is_not_asked_again() {
        let drive = Arc::new(FakeDrive::default());
        let (backend, _cache) = fake_backend(&drive);
        let gets = || drive.gets.load(Ordering::SeqCst);
        let before = gets();
        for bad in ["../about", "f1?alt=media", "f1#x", "a/b", "", "a b", &"x".repeat(129)] {
            assert!(backend.get_inode_by_uuid(bad).unwrap().is_none(), "{bad:?}");
        }
        assert_eq!(gets(), before, "nothing went to Drive");

        for _ in 0..3 {
            assert!(backend.get_inode_by_uuid("nope").unwrap().is_none());
        }
        assert_eq!(gets(), before + 1);

        drive.put("outside", &["mydrive"], false, b"x");
        let before = gets();
        for _ in 0..3 {
            assert!(backend.get_inode_by_uuid("outside").unwrap().is_none());
        }
        assert_eq!(gets(), before + 2, "the file and its folder, once");

        drive.put("f1", &["mounted"], false, b"one");
        let ino = backend.get_inode_by_uuid("f1").unwrap().unwrap().id;
        assert_eq!(read_all(&backend, ino), "one");
        assert!(file_url("http://drive/api", "a/b").is_err());
        assert_eq!(file_url("http://drive/api/", "f-1_x").unwrap().as_str(), "http://drive/api/files/f-1_x");
    }

    /// PA-73: the cached copy is used while Drive has the same content, and
    /// downloaded again once Drive's content changed.
    #[test]
    fn the_cache_follows_changes_made_on_drive() {
        let drive = Arc::new(FakeDrive::default());
        let (backend, _cache) = fake_backend(&drive);
        drive.put("f1", &["mounted"], false, b"one");
        let ino = backend.get_inode_by_uuid("f1").unwrap().unwrap().id;

        assert_eq!(read_all(&backend, ino), "one");
        assert_eq!(read_all(&backend, ino), "one");
        assert_eq!(drive.downloads(), 1, "an unchanged file is not downloaded again");

        drive.put("f1", &["mounted"], false, b"two");
        assert_eq!(read_all(&backend, ino), "two");
        assert_eq!(drive.downloads(), 2);
    }

    /// SR-46: without `google_cache_dir` the cache is below the data
    /// directory, not in /tmp; the directory is made 0700, and one that is
    /// not this process's own (a symlink, another owner, below a directory
    /// others may rename things in) is refused.
    #[test]
    fn a_cache_directory_is_the_backends_own_and_private() {
        use std::os::unix::fs::{symlink, MetadataExt, PermissionsExt};
        let mode = |path: &Path| fs::symlink_metadata(path).unwrap().mode() & 0o7777;
        let default = default_cache_dir("/drive");
        assert!(default.ends_with("cache/gdrive/drive") || default.ends_with("cache/gdrive/_drive"), "{default:?}");
        assert!(!default.starts_with(std::env::temp_dir().join("rag-system-gdrive")), "{default:?}");

        let base = crate::common::scratch::ScratchPath::directory_in(&std::env::temp_dir(), "gdrive-cache-dirs").unwrap();
        fs::set_permissions(base.path(), fs::Permissions::from_mode(0o755)).unwrap();
        let fresh = base.path().join("fresh");
        prepare_cache_dir(&fresh).unwrap();
        assert_eq!(mode(&fresh), 0o700);
        let loose = base.path().join("loose");
        fs::create_dir(&loose).unwrap();
        fs::set_permissions(&loose, fs::Permissions::from_mode(0o755)).unwrap();
        prepare_cache_dir(&loose).unwrap();
        assert_eq!(mode(&loose), 0o700, "made private");

        // Somebody else's: a symlink to their directory, or their directory.
        let theirs = base.path().join("theirs");
        fs::create_dir(&theirs).unwrap();
        symlink(&theirs, base.path().join("planted")).unwrap();
        assert!(prepare_cache_dir(&base.path().join("planted")).is_err());
        if unsafe { libc::geteuid() } == 0 {
            std::os::unix::fs::chown(&theirs, Some(65_534), Some(65_534)).unwrap();
            assert!(prepare_cache_dir(&theirs).is_err());
        }
        // Below a directory anyone may rename things in.
        let open = base.path().join("open");
        fs::create_dir(&open).unwrap();
        fs::set_permissions(&open, fs::Permissions::from_mode(0o777)).unwrap();
        assert!(prepare_cache_dir(&open.join("cache")).is_err());
        // A sticky one (/tmp) keeps others from renaming ours.
        fs::set_permissions(&open, fs::Permissions::from_mode(0o1777)).unwrap();
        prepare_cache_dir(&open.join("cache")).unwrap();
    }

    /// SR-46: the copies are 0600, and a symlink planted where a copy goes
    /// is not written through.
    #[test]
    fn cached_copies_are_private_and_not_written_through_a_symlink() {
        use std::os::unix::fs::{symlink, MetadataExt};
        let drive = Arc::new(FakeDrive::default());
        let (backend, cache) = fake_backend(&drive);
        drive.put("f1", &["mounted"], false, b"drive content");
        drive.put("f2", &["mounted"], false, b"other");
        let ino = backend.get_inode_by_uuid("f1").unwrap().unwrap().id;
        assert_eq!(read_all(&backend, ino), "drive content");
        let copy = backend.cache_path("f1");
        assert_eq!(fs::metadata(&copy).unwrap().mode() & 0o777, 0o600);
        assert_eq!(fs::metadata(version_path(&copy)).unwrap().mode() & 0o777, 0o600);

        let victim = cache.path().join("victim");
        fs::write(&victim, b"keep").unwrap();
        let planted = backend.cache_path("f2");
        symlink(&victim, &planted).unwrap();
        let other = backend.get_inode_by_uuid("f2").unwrap().unwrap().id;
        assert!(backend.open(other, libc::O_WRONLY | libc::O_TRUNC).is_err());
        assert_eq!(fs::read(&victim).unwrap(), b"keep");
    }

    /// PA-74: while a handle writes the copy, reading the file through the
    /// API does not replace (and so discard) it, and the upload sends what
    /// the handle wrote even if the path names another file by then.
    #[test]
    fn a_writing_handle_keeps_its_copy_and_uploads_its_own_file() {
        let drive = Arc::new(FakeDrive::default());
        let (backend, _cache) = fake_backend(&drive);
        drive.put("f1", &["mounted"], false, b"old");
        let ino = backend.get_inode_by_uuid("f1").unwrap().unwrap().id;

        let mut handle = backend.open(ino, libc::O_RDWR).unwrap();
        handle.seek(std::io::SeekFrom::Start(0)).unwrap();
        handle.write_all(b"NEW").unwrap();
        drive.put("f1", &["mounted"], false, b"changed on drive");
        let path = backend.get_local_path(ino).unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"NEW", "the copy under the writer stays");
        assert_eq!(drive.downloads(), 1);

        // Closing a descriptor (FUSE flush) sends it; no fsync needed.
        handle.flush_on_close().unwrap();
        assert_eq!(drive.content("f1"), b"NEW");
        handle.seek(std::io::SeekFrom::Start(0)).unwrap();
        handle.write_all(b"NEW").unwrap();

        // Something else takes the path; the handle still has its file.
        fs::write(path.with_extension("other"), b"someone else").unwrap();
        fs::rename(path.with_extension("other"), &path).unwrap();
        drop(handle);
        assert_eq!(drive.content("f1"), b"NEW");
        // The path's content was not what was uploaded, so it is not taken
        // for Drive's current content.
        assert_eq!(read_all(&backend, ino), "NEW");
        assert_eq!(drive.downloads(), 2);
    }

    /// W-4: a Drive that takes its time holds up the request waiting on it,
    /// not the runtime. With one worker thread, the timer below cannot fire
    /// until Drive answers unless the lookup gives its worker up.
    #[test]
    fn a_slow_drive_does_not_hold_up_the_runtime() {
        let drive = Arc::new(FakeDrive::default());
        let (backend, _cache) = fake_backend(&drive);
        drive.put("slow", &["mounted"], false, b"x");
        drive.delay_ms.store(1500, Ordering::SeqCst);
        let backend = Arc::new(backend);
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()
            .unwrap();
        let (lookup, timer) = runtime.block_on(async move {
            let started = Instant::now();
            let lookup = tokio::spawn(async move {
                assert!(backend.get_inode_by_uuid("slow").unwrap().is_some());
                started.elapsed()
            });
            let timer = tokio::spawn(async move {
                tokio::time::sleep(Duration::from_millis(50)).await;
                started.elapsed()
            });
            (lookup.await.unwrap(), timer.await.unwrap())
        });
        assert!(lookup >= Duration::from_millis(1500), "{lookup:?}");
        assert!(timer < Duration::from_millis(1000), "the timer waited for Drive: {timer:?}");
    }

    /// `block_in_place` panics on a current-thread runtime (tests, small
    /// tools); there the round trip simply runs.
    #[test]
    fn off_runtime_runs_in_place_where_it_cannot_hand_off() {
        assert_eq!(off_runtime(|| 1), 1);
        let current = tokio::runtime::Builder::new_current_thread().build().unwrap();
        assert_eq!(current.block_on(async { off_runtime(|| 2) }), 2);
        let multi = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .build()
            .unwrap();
        assert_eq!(multi.block_on(async { tokio::spawn(async { off_runtime(|| 3) }).await }).unwrap(), 3);
        assert_eq!(
            multi.block_on(async { tokio::task::spawn_blocking(|| off_runtime(|| 4)).await }).unwrap(),
            4
        );
    }

    /// PA-75: truncating a file that is not cached keeps its first bytes;
    /// it used to upload NUL bytes.
    #[test]
    fn truncating_an_uncached_file_keeps_its_content() {
        let drive = Arc::new(FakeDrive::default());
        let (backend, _cache) = fake_backend(&drive);
        drive.put("f2", &["mounted"], false, b"hello world");
        let ino = backend.get_inode_by_uuid("f2").unwrap().unwrap().id;

        StorageBackend::truncate(&backend, ino, 5).unwrap();
        assert_eq!(drive.content("f2"), b"hello");
        // The copy is Drive's content now: reading it downloads nothing.
        assert_eq!(read_all(&backend, ino), "hello");
        assert_eq!(drive.downloads(), 1);
    }

    /// SD-59: a Drive name that is no plain component (`/`, a control
    /// character, `..`, too long) is listed and looked up under a plain one
    /// that ends in a bit of its id, so the listing is one FUSE can read and
    /// two such names do not meet. A name that is plain stays as it is.
    #[test]
    fn a_name_that_is_no_component_is_listed_under_a_plain_one() {
        use crate::common::names::{validate_component_name, MAX_COMPONENT_BYTES};
        let drive = Arc::new(FakeDrive::default());
        let (backend, _cache) = fake_backend(&drive);
        let long = "\u{3042}".repeat(200);
        let names = [
            ("ok", "report 2026.pdf"),
            ("slash", "a/b"),
            ("slash2", "a/b"),
            ("dots", ".."),
            ("dot", "."),
            ("ctl", "tab\there\u{7}"),
            ("back", "c:\\dir\\file"),
            ("blank", "   "),
            ("long", long.as_str()),
            ("both", "x/y/z"),
        ];
        for (id, name) in names {
            drive.put(id, &["mounted"], false, b"x");
            drive.name(id, name);
        }
        let entries = backend.readdir(ROOT_INODE).unwrap();
        assert_eq!(entries.len(), names.len());
        for entry in &entries {
            assert!(validate_component_name(&entry.name).is_ok(), "{:?}", entry.name);
            assert!(entry.name.len() <= MAX_COMPONENT_BYTES, "{}", entry.name.len());
        }
        let shown: HashSet<&str> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(shown.len(), names.len(), "no two names meet: {shown:?}");
        assert!(shown.contains("report 2026.pdf"), "a plain name is left alone");

        // Looked up, and named by the inode, as listed.
        for entry in &entries {
            assert_eq!(backend.lookup(ROOT_INODE, &entry.name).unwrap(), Some(entry.ino));
            let inode = backend.get_inode(entry.ino).unwrap().unwrap();
            assert_eq!(inode.name, entry.name);
        }
        assert_eq!(backend.lookup(ROOT_INODE, "a/b").unwrap(), None);
        assert!(shown.contains("a_b (slash)") && shown.contains("a_b (slash2)"), "{shown:?}");
    }

    /// SD-58: an entry seen inside the mount and moved out of it on Drive's
    /// side is not reachable any more, and neither is what is below a
    /// folder moved out. Its old inode answers nothing, the folder it was in
    /// is not listed, and an outside parent is never mapped.
    #[test]
    fn an_entry_moved_out_of_the_mount_leads_nowhere() {
        let drive = Arc::new(FakeDrive::default());
        let (backend, _cache) = fake_backend(&drive);
        drive.put("elsewhere", &["mydrive"], true, b"");
        drive.put("inner", &["mounted"], true, b"");
        drive.put("doc", &["inner"], false, b"d");
        drive.put("moved", &["mounted"], false, b"m");

        let top = backend.readdir(ROOT_INODE).unwrap();
        let inner = top.iter().find(|e| e.name == "inner").unwrap().ino;
        let moved = top.iter().find(|e| e.name == "moved").unwrap().ino;
        let doc = backend.readdir(inner).unwrap()[0].ino;
        assert_eq!(backend.get_inode(doc).unwrap().unwrap().parent_id, inner);
        assert!(backend.get_inode(moved).unwrap().is_some());

        // Drive's side: `moved` goes to an outside folder, `inner` (with
        // `doc` in it) too. A minute passes.
        drive.put("moved", &["elsewhere"], false, b"m");
        drive.put("inner", &["elsewhere"], true, b"");
        backend.inside_folders.lock().clear();

        assert!(backend.get_inode(moved).unwrap().is_none());
        assert!(backend.open(moved, libc::O_RDONLY).is_err());
        assert!(backend.readdir(inner).unwrap().is_empty(), "a folder moved out is not listed");
        assert!(backend.get_inode(inner).unwrap().is_none());
        assert!(backend.get_inode(doc).unwrap().is_none(), "nor what is below it");
        assert!(backend.parent_drive_id(inner).is_err(), "nor made into");
        let id_to_ino = backend.id_to_ino.lock();
        for outside in ["elsewhere", "mydrive"] {
            assert!(id_to_ino.get(outside).is_none(), "{outside} was mapped");
        }
        drop(id_to_ino);
        assert_eq!(backend.readdir(ROOT_INODE).unwrap().len(), 0);
    }

    /// SD-58: of an entry's parents, the one inside the mount is its parent;
    /// one outside is not mapped, whichever Drive lists first.
    #[test]
    fn the_parent_of_an_entry_is_one_inside_the_mount() {
        let drive = Arc::new(FakeDrive::default());
        let (backend, _cache) = fake_backend(&drive);
        drive.put("elsewhere", &["mydrive"], true, b"");
        drive.put("a", &["mounted"], true, b"");
        drive.put("both", &["elsewhere", "a"], false, b"x");
        drive.put("only-outside", &["elsewhere"], false, b"x");

        let a = backend.readdir(ROOT_INODE).unwrap()[0].ino;
        let inode = backend.get_inode_by_uuid("both").unwrap().unwrap();
        assert_eq!(inode.parent_id, a);
        assert!(backend.id_to_ino.lock().get("elsewhere").is_none());
        // One that has no parent inside is no entry of the mount at all.
        assert!(backend.get_inode_by_uuid("only-outside").unwrap().is_none());
        // And naming it directly does not give it a parent.
        let file = backend.client.get_file("only-outside").unwrap();
        let ino = backend.drive_file_to_inode(99, file);
        assert_eq!(ino.parent_id, 0);
        assert!(backend.id_to_ino.lock().get("elsewhere").is_none());
    }
}
