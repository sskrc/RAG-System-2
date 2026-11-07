use serde::{Deserialize, Serialize};

/// What a backend is: the native store, a host folder, a Google Drive folder.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(any(test, feature = "test-support"), derive(ts_rs::TS))]
#[serde(rename_all = "lowercase")]
pub enum BackendType {
    Object,
    Fs,
    Gdrive,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[cfg_attr(any(test, feature = "test-support"), derive(ts_rs::TS), ts(optional_fields = nullable))]
pub struct BackendConfig {
    pub name: String,
    pub backend_type: BackendType,
    /// The host folder (`fs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    /// The pools (`object`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub storage_pools: Option<Vec<StoragePool>>,
    /// The OAuth client (`gdrive`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub google_client_id: Option<String>,
    /// The OAuth client's secret (`gdrive`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub google_client_secret: Option<String>,
    /// The refresh token of the sign-in (`gdrive`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub google_refresh_token: Option<String>,
    /// The folder mounted (`gdrive`); `root` when unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub google_root_folder_id: Option<String>,
    /// A shared drive to mount from (`gdrive`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub google_shared_drive_id: Option<String>,
    /// Where the downloaded copies are kept (`gdrive`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub google_cache_dir: Option<String>,
    /// For "gdrive": how many GiB the downloaded copies may take (10 when
    /// unset); the least recently read go first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub google_cache_max_gb: Option<u64>,
    /// For "fs" and "gdrive", which keep no owner or ACL per entry: the owner
    /// every entry has (default root, uid 0) and its group (default the
    /// owner's uid).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_uid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_gid: Option<u32>,
    /// For "fs" and "gdrive": the ACL every entry carries, uid (or "*") to
    /// permissions. Unset, nobody but the owner and admins may see the
    /// backend (`storage::backend_access`, security-review-2026-10-06.md
    /// SR-17).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acl: Option<std::collections::HashMap<String, Vec<crate::inode::Permission>>>,
}

impl BackendConfig {
    /// The native store at `/`, with one pool at `path`.
    pub fn native(path: &str) -> Self {
        Self {
            name: String::new(),
            backend_type: BackendType::Object,
            path: None,
            storage_pools: Some(vec![StoragePool { path: path.to_string(), group: "default".to_string() }]),
            google_client_id: None,
            google_client_secret: None,
            google_refresh_token: None,
            google_root_folder_id: None,
            google_shared_drive_id: None,
            google_cache_dir: None,
            google_cache_max_gb: None,
            owner_uid: None,
            owner_gid: None,
            acl: None,
        }
    }

    /// How many of `backends` are mounted at `/` (a name that is empty or
    /// only slashes): more than one is a configuration not to start with.
    pub fn root_mounts(backends: &[BackendConfig]) -> usize {
        backends.iter().filter(|b| b.name.trim().trim_matches('/').is_empty()).count()
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[cfg_attr(any(test, feature = "test-support"), derive(ts_rs::TS))]
pub struct StoragePool {
    pub path: String,
    pub group: String,
}
