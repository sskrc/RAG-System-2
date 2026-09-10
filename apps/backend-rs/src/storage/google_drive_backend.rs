use crate::backend::{BackendResult, StorageBackend};
use crate::common::config::BackendConfig;
use crate::common::inode::{Acl, FileKind, Inode, Permission, StorageMode};
use crate::common::metadata::{MetadataStore, ROOT_INODE};
use chrono::{DateTime, Utc};
use reqwest::blocking::Client;
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::json;
use std::collections::hash_map::DefaultHasher;
use std::collections::HashMap;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

const DRIVE_API_BASE: &str = "https://www.googleapis.com/drive/v3";
const DRIVE_UPLOAD_BASE: &str = "https://www.googleapis.com/upload/drive/v3";
const GOOGLE_TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_FOLDER_MIME: &str = "application/vnd.google-apps.folder";
const BLOCK_SIZE: u64 = 4096;

type BoxError = Box<dyn std::error::Error + Send + Sync>;

#[derive(Clone)]
struct GoogleDriveClient {
    http: Client,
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

pub struct GoogleDriveBackend {
    client: GoogleDriveClient,
    root_folder_id: String,
    cache_dir: PathBuf,
    ino_to_id: Mutex<HashMap<u64, String>>,
    id_to_ino: Mutex<HashMap<String, u64>>,
    next_temp_ino: AtomicU64,
}

impl GoogleDriveBackend {
    pub fn from_config(config: &BackendConfig) -> Result<Self, BoxError> {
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
            .unwrap_or_else(|| {
                std::env::temp_dir().join(format!(
                    "rag-system-gdrive-{}",
                    sanitize_filename(if config.name.trim().is_empty() {
                        "root"
                    } else {
                        &config.name
                    })
                ))
            });

        fs::create_dir_all(&cache_dir)?;

        let client =
            GoogleDriveClient::new(client_id, client_secret, refresh_token, shared_drive_id)?;
        let requested_root = config
            .google_root_folder_id
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .unwrap_or("root");
        let root_file = client.get_file(requested_root)?;
        if root_file.mime_type != GOOGLE_FOLDER_MIME {
            return Err(format!(
                "google_root_folder_id '{}' is not a Google Drive folder",
                requested_root
            )
            .into());
        }

        let mut ino_to_id = HashMap::new();
        ino_to_id.insert(ROOT_INODE, root_file.id.clone());
        let mut id_to_ino = HashMap::new();
        id_to_ino.insert(root_file.id.clone(), ROOT_INODE);

        Ok(Self {
            client,
            root_folder_id: root_file.id,
            cache_dir,
            ino_to_id: Mutex::new(ino_to_id),
            id_to_ino: Mutex::new(id_to_ino),
            next_temp_ino: AtomicU64::new(2),
        })
    }

    fn register_drive_id(&self, drive_id: &str) -> u64 {
        if drive_id == self.root_folder_id {
            return ROOT_INODE;
        }

        if let Some(ino) = self.id_to_ino.lock().unwrap().get(drive_id).copied() {
            return ino;
        }

        let mut candidate = drive_id_to_ino(drive_id);
        let mut ino_to_id = self.ino_to_id.lock().unwrap();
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
            .unwrap()
            .insert(drive_id.to_string(), candidate);
        candidate
    }

    fn associate_inode(&self, ino: u64, drive_id: &str) {
        self.ino_to_id
            .lock()
            .unwrap()
            .insert(ino, drive_id.to_string());
        self.id_to_ino
            .lock()
            .unwrap()
            .insert(drive_id.to_string(), ino);
    }

    fn drive_id_for_ino(&self, ino: u64) -> Option<String> {
        self.ino_to_id.lock().unwrap().get(&ino).cloned()
    }

    fn parent_drive_id(&self, parent_ino: u64) -> Result<String, BoxError> {
        self.drive_id_for_ino(parent_ino).ok_or_else(|| {
            format!("Parent inode {} is not mapped to Google Drive", parent_ino).into()
        })
    }

    fn drive_file_to_inode(&self, ino: u64, file: DriveFile) -> Inode {
        let kind = if file.mime_type == GOOGLE_FOLDER_MIME {
            FileKind::Directory
        } else {
            FileKind::File
        };
        let parent_id = file
            .parents
            .as_ref()
            .and_then(|parents| parents.first())
            .map(|parent| {
                if parent == &self.root_folder_id {
                    ROOT_INODE
                } else {
                    self.register_drive_id(parent)
                }
            })
            .unwrap_or(0);

        let mut acl = Acl::default();
        acl.entries.insert(
            "*".to_string(),
            vec![
                Permission::Read,
                Permission::Write,
                Permission::Delete,
                Permission::Execute,
            ],
        );

        let created = parse_google_time(file.created_time.as_deref());
        let modified = parse_google_time(file.modified_time.as_deref());
        let inode = Inode {
            id: ino,
            parent_id,
            name: file.name,
            kind: kind.clone(),
            owner_uid: 1000,
            owner_gid: 1000,
            mode: if kind == FileKind::Directory {
                0o755
            } else {
                0o644
            },
            acl,
            file_uuid: if kind == FileKind::File || kind == FileKind::Directory {
                Some(file.id.clone())
            } else {
                None
            },
            content_hash: None,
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
        };

        inode
    }

    fn list_entries(&self, parent: u64) -> Result<Vec<crate::common::metadata::DirEntry>, BoxError> {
        let Some(drive_id) = self.drive_id_for_ino(parent) else {
            return Ok(Vec::new());
        };
        let mut out = Vec::new();
        for child in self.client.list_children(&drive_id)? {
            let ino = self.register_drive_id(&child.id);
            out.push(crate::common::metadata::DirEntry {
                name: child.name,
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
    }

    fn download_to_cache(&self, drive_id: &str) -> Result<PathBuf, BoxError> {
        let target = self.cache_path(drive_id);
        let temp = self.cache_dir.join(format!(
            "{}.tmp-{}",
            sanitize_filename(drive_id),
            uuid::Uuid::new_v4()
        ));
        self.client.download_file(drive_id, &temp)?;
        fs::rename(&temp, &target)?;
        Ok(target)
    }
}

impl MetadataStore for GoogleDriveBackend {
    fn get_inode(&self, ino: u64) -> Result<Option<Arc<Inode>>, BoxError> {
        let drive_id = match self.drive_id_for_ino(ino) {
            Some(id) => id,
            None => return Ok(None),
        };
        let file = self.client.get_file(&drive_id)?;
        Ok(Some(Arc::new(self.drive_file_to_inode(ino, file))))
    }

    fn get_inode_by_uuid(&self, uuid: &str) -> Result<Option<Arc<Inode>>, BoxError> {
        let file = match self.client.get_file(uuid) {
            Ok(file) => file,
            Err(_) => return Ok(None),
        };
        let ino = self.register_drive_id(&file.id);
        Ok(Some(Arc::new(self.drive_file_to_inode(ino, file))))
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
            let parent_id = if inode.parent_id == 0 {
                None
            } else {
                self.drive_id_for_ino(inode.parent_id)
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
            self.drive_id_for_ino(new_parent)
        };
        self.client
            .update_metadata(&drive_id, new_name, parent_id.as_deref())?;
        Ok(())
    }

    fn next_inode(&self) -> Result<u64, BoxError> {
        Ok(self.next_temp_ino.fetch_add(1, Ordering::SeqCst))
    }

    fn get_cas_uuid(&self, _hash: &str) -> Result<Option<String>, BoxError> {
        Ok(None)
    }

    fn set_cas_uuid(&self, _hash: String, _uuid: String) -> Result<(), BoxError> {
        Ok(())
    }

    fn remove_cas_uuid(&self, _hash: &str) -> Result<(), BoxError> {
        Ok(())
    }

    fn get_ref_count(&self, _uuid: &str) -> Result<u64, BoxError> {
        Ok(0)
    }

    fn increment_ref_count(&self, _uuid: &str) -> Result<u64, BoxError> {
        Ok(0)
    }

    fn decrement_ref_count(&self, _uuid: &str) -> Result<u64, BoxError> {
        Ok(0)
    }

    fn save_metadata(&self) -> Result<(), BoxError> {
        Ok(())
    }

    fn set_next_inode(&self, _next: u64) -> Result<(), BoxError> {
        Ok(())
    }

    fn get_cas_blocks(
        &self,
        _start_after: Option<String>,
        _limit: usize,
    ) -> Result<Vec<(String, String)>, BoxError> {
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
        let drive_id = self.drive_id_for_ino(ino)?;
        self.download_to_cache(&drive_id).ok()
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

    fn open(&self, ino: u64, flags: i32) -> Result<Box<dyn crate::backend::BackendFile>, i32> {
        let inode = self
            .get_inode(ino)
            .map_err(|_| libc::EIO)?
            .ok_or(libc::ENOENT)?;
        if inode.kind != FileKind::File {
            return Err(libc::EISDIR);
        }
        let drive_id = self.drive_id_for_ino(ino).ok_or(libc::ENOENT)?;
        if inode.inline_pattern.is_some() {
            self.materialize(ino).map_err(|_| libc::EIO)?;
        }

        let acc_mode = flags & libc::O_ACCMODE;
        let writeable = acc_mode == libc::O_WRONLY || acc_mode == libc::O_RDWR;
        let readable = acc_mode == libc::O_RDONLY || acc_mode == libc::O_RDWR;
        let path = self.cache_path(&drive_id);

        if (flags & libc::O_TRUNC) != 0 && writeable {
            fs::File::create(&path).map_err(|e| e.raw_os_error().unwrap_or(libc::EIO))?;
        } else if !path.exists() {
            self.download_to_cache(&drive_id).map_err(|_| libc::EIO)?;
        }

        let mut options = fs::OpenOptions::new();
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
        if let Some(drive_id) = self.drive_id_for_ino(ino) {
            self.client.delete_file(&drive_id)?;
            self.remove_cached(&drive_id);
            self.ino_to_id.lock().unwrap().remove(&ino);
            self.id_to_ino.lock().unwrap().remove(&drive_id);
        }
        Ok(())
    }

    fn import_file(
        &self,
        parent: u64,
        name: &str,
        source_path: &Path,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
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
        let mut inode = self.drive_file_to_inode(ino, drive_file);
        inode.owner_uid = owner_uid;
        inode.owner_gid = owner_gid;
        inode.mode = mode;
        inode.acl = acl;
        inode.storage_mode = Some(StorageMode::GoogleDrive);

        Ok(Arc::new(inode))
    }

    fn create_directory(
        &self,
        parent: u64,
        name: &str,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32,
        acl: Acl,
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
        let mut inode = self.drive_file_to_inode(ino, drive_file);
        inode.owner_uid = owner_uid;
        inode.owner_gid = owner_gid;
        inode.mode = mode;
        inode.acl = acl;
        inode.storage_mode = Some(StorageMode::GoogleDrive);

        Ok(Arc::new(inode))
    }

    fn truncate(&self, ino: u64, size: u64) -> Result<(), BoxError> {
        let drive_id = self
            .drive_id_for_ino(ino)
            .ok_or_else(|| format!("Inode {} is not mapped to Google Drive", ino))?;
        let path = self.cache_path(&drive_id);
        let file = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(&path)?;
        file.set_len(size)?;
        self.client.upload_media_from_path(&drive_id, &path)?;
        Ok(())
    }

    fn materialize(&self, ino: u64) -> Result<(), BoxError> {
        if let Some(drive_id) = self.drive_id_for_ino(ino) {
            if !self.cache_path(&drive_id).exists() {
                self.download_to_cache(&drive_id)?;
            }
        }
        Ok(())
    }
}

impl GoogleDriveClient {
    fn new(
        client_id: String,
        client_secret: String,
        refresh_token: String,
        shared_drive_id: Option<String>,
    ) -> Result<Self, BoxError> {
        Ok(Self {
            http: Client::builder()
                // This is a blocking client behind the synchronous
                // StorageBackend trait, so every call occupies its caller's
                // thread. Bound the connect phase too, so an unreachable
                // endpoint fails fast instead of holding the thread for the
                // full request budget.
                .connect_timeout(Duration::from_secs(10))
                .timeout(Duration::from_secs(120))
                .build()?,
            client_id,
            client_secret,
            refresh_token,
            shared_drive_id,
            token: Arc::new(Mutex::new(None)),
        })
    }

    fn access_token(&self) -> Result<String, BoxError> {
        {
            let token = self.token.lock().unwrap();
            if let Some(cached) = token.as_ref() {
                if cached.expires_at > Instant::now() + Duration::from_secs(60) {
                    return Ok(cached.access_token.clone());
                }
            }
        }

        let resp = self
            .http
            .post(GOOGLE_TOKEN_URL)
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
        *self.token.lock().unwrap() = Some(cached);
        Ok(token_resp.access_token)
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
        let url = format!("{}/files/{}", DRIVE_API_BASE, file_id);
        let mut params = self.supports_all_drives_params();
        params.push((
            "fields",
            "id,name,mimeType,size,createdTime,modifiedTime,parents".to_string(),
        ));
        let resp = self
            .http
            .get(url)
            .bearer_auth(self.access_token()?)
            .query(&params)
            .send()?;
        if !resp.status().is_success() {
            return Err(format!("Google Drive files.get failed: {}", resp.status()).into());
        }
        Ok(resp.json()?)
    }

    fn list_children(&self, parent_id: &str) -> Result<Vec<DriveFile>, BoxError> {
        let mut all = Vec::new();
        let mut page_token: Option<String> = None;

        loop {
            let mut params = self.list_params();
            params.push(("pageSize", "1000".to_string()));
            params.push((
                "fields",
                "nextPageToken,files(id,name,mimeType,size,createdTime,modifiedTime,parents)"
                    .to_string(),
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
                .get(format!("{}/files", DRIVE_API_BASE))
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
    }

    fn create_folder(&self, name: &str, parent_id: &str) -> Result<DriveFile, BoxError> {
        let metadata = json!({
            "name": name,
            "mimeType": GOOGLE_FOLDER_MIME,
            "parents": [parent_id],
        });
        let mut params = self.supports_all_drives_params();
        params.push((
            "fields",
            "id,name,mimeType,size,createdTime,modifiedTime,parents".to_string(),
        ));
        let resp = self
            .http
            .post(format!("{}/files", DRIVE_API_BASE))
            .bearer_auth(self.access_token()?)
            .query(&params)
            .json(&metadata)
            .send()?;
        if !resp.status().is_success() {
            return Err(format!("Google Drive folder create failed: {}", resp.status()).into());
        }
        Ok(resp.json()?)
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
            "id,name,mimeType,size,createdTime,modifiedTime,parents".to_string(),
        ));
        let resp = self
            .http
            .post(format!("{}/files", DRIVE_UPLOAD_BASE))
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
    }

    fn update_metadata(
        &self,
        file_id: &str,
        name: &str,
        parent_id: Option<&str>,
    ) -> Result<DriveFile, BoxError> {
        let current = self.get_file(file_id)?;
        let mut params = self.supports_all_drives_params();
        params.push((
            "fields",
            "id,name,mimeType,size,createdTime,modifiedTime,parents".to_string(),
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
            .patch(format!("{}/files/{}", DRIVE_API_BASE, file_id))
            .bearer_auth(self.access_token()?)
            .query(&params)
            .json(&metadata)
            .send()?;
        if !resp.status().is_success() {
            return Err(format!("Google Drive metadata update failed: {}", resp.status()).into());
        }
        Ok(resp.json()?)
    }

    fn download_file(&self, file_id: &str, target: &PathBuf) -> Result<(), BoxError> {
        let mut params = self.supports_all_drives_params();
        params.push(("alt", "media".to_string()));
        let mut resp = self
            .http
            .get(format!("{}/files/{}", DRIVE_API_BASE, file_id))
            .bearer_auth(self.access_token()?)
            .query(&params)
            .send()?;
        if resp.status() == StatusCode::BAD_REQUEST {
            return Err("Google Workspace-native files must be exported before download".into());
        }
        if !resp.status().is_success() {
            return Err(format!("Google Drive download failed: {}", resp.status()).into());
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut out = fs::File::create(target)?;
        std::io::copy(&mut resp, &mut out)?;
        Ok(())
    }

    fn upload_media_from_path(&self, file_id: &str, path: &Path) -> Result<(), BoxError> {
        let file = fs::File::open(path)?;
        let size = file.metadata()?.len();
        let mut params = self.supports_all_drives_params();
        params.push(("uploadType", "media".to_string()));
        params.push((
            "fields",
            "id,name,mimeType,size,createdTime,modifiedTime,parents".to_string(),
        ));
        let resp = self
            .http
            .patch(format!("{}/files/{}", DRIVE_UPLOAD_BASE, file_id))
            .bearer_auth(self.access_token()?)
            .query(&params)
            .header(reqwest::header::CONTENT_TYPE, "application/octet-stream")
            .header(reqwest::header::CONTENT_LENGTH, size)
            .body(reqwest::blocking::Body::new(file))
            .send()?;
        if !resp.status().is_success() {
            return Err(format!("Google Drive media upload failed: {}", resp.status()).into());
        }
        Ok(())
    }

    fn delete_file(&self, file_id: &str) -> Result<(), BoxError> {
        let resp = self
            .http
            .delete(format!("{}/files/{}", DRIVE_API_BASE, file_id))
            .bearer_auth(self.access_token()?)
            .query(&self.supports_all_drives_params())
            .send()?;
        if !resp.status().is_success() && resp.status() != StatusCode::NOT_FOUND {
            return Err(format!("Google Drive delete failed: {}", resp.status()).into());
        }
        Ok(())
    }

    fn get_about(&self) -> Result<Option<(u64, u64)>, BoxError> {
        let resp = self
            .http
            .get(format!("{}/about", DRIVE_API_BASE))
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
    }
}

struct GoogleDriveFile {
    file: fs::File,
    path: PathBuf,
    drive_id: String,
    client: GoogleDriveClient,
    dirty: bool,
    writeable: bool,
}

impl GoogleDriveFile {
    fn upload_if_dirty(&mut self) -> std::io::Result<()> {
        if !self.writeable || !self.dirty {
            return self.file.sync_all();
        }
        self.file.sync_all()?;
        self.client
            .upload_media_from_path(&self.drive_id, &self.path)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;
        self.dirty = false;
        Ok(())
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
            self.dirty = true;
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

impl crate::backend::BackendFile for GoogleDriveFile {
    fn sync_all(&mut self) -> std::io::Result<()> {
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
            self.dirty = true;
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
