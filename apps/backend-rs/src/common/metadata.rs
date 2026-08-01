use crate::common::inode::{Acl, Inode};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;

pub const ROOT_INODE: u64 = 1;

#[derive(Serialize, Deserialize)]
pub struct Metadata {
    pub files: HashMap<u64, Arc<Inode>>,
    pub next_inode: u64,
    pub cas_registry: HashMap<String, String>, // Hash -> UUID
    pub ref_counts: HashMap<String, u64>,      // UUID -> count
    #[serde(default)]
    pub shares: HashMap<String, Share>, // Token -> Share
    #[serde(default)]
    pub published_pages: HashMap<String, PublishedPage>, // Slug -> PublishedPage
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Share {
    pub token: String,
    pub inode_id: u64,
    pub password_hash: Option<String>,
    pub expires_at: Option<u64>, // UNIX timestamp in seconds
    pub created_at: u64,
    pub created_by: u32,
    #[serde(default)]
    pub allow_write: bool,
    #[serde(default)]
    pub allow_photo_mode: bool,
    /// When present, this share exposes the owner's photo album instead of
    /// the inode subtree. `inode_id` remains as a storage anchor for metadata
    /// backends whose share records require an inode foreign key.
    #[serde(default)]
    pub photo_album_id: Option<i64>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct PublishedPage {
    pub slug: String,
    pub inode_id: u64,
    pub is_dir: bool,
    pub owner_uid: u32,
    pub password_hash: Option<String>,
    pub expires_at: Option<u64>,
}

impl Metadata {
    pub fn new() -> Self {
        Self {
            files: HashMap::new(),
            next_inode: ROOT_INODE + 1,
            cas_registry: HashMap::new(),
            ref_counts: HashMap::new(),
            shares: HashMap::new(),
            published_pages: HashMap::new(),
        }
    }
}

/// Abstract interface for metadata storage
pub trait MetadataStore: Send + Sync {
    fn get_inode(
        &self,
        ino: u64,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>>;
    fn get_inode_by_uuid(
        &self,
        uuid: &str,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>>;
    fn save_inode(&self, inode: Arc<Inode>)
        -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn remove_inode(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn next_inode(&self) -> Result<u64, Box<dyn std::error::Error + Send + Sync>>;
    fn next_inode_for_parent(
        &self,
        _parent: u64,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        self.next_inode()
    }

    fn import_file(
        &self,
        _parent: u64,
        _name: &str,
        _source_path: &std::path::Path,
        _owner_uid: u32,
        _owner_gid: u32,
        _mode: u32,
        _acl: Acl,
        _rich_metadata: Option<String>,
    ) -> Result<Arc<Inode>, Box<dyn std::error::Error + Send + Sync>> {
        Err("Metadata store does not support backend-aware file import".into())
    }

    fn replace_file_contents(
        &self,
        _ino: u64,
        _content: &[u8],
    ) -> Result<Arc<Inode>, Box<dyn std::error::Error + Send + Sync>> {
        Err("Metadata store does not support backend-aware file content replacement".into())
    }

    fn create_directory(
        &self,
        _parent: u64,
        _name: &str,
        _owner_uid: u32,
        _owner_gid: u32,
        _mode: u32,
        _acl: Acl,
    ) -> Result<Arc<Inode>, Box<dyn std::error::Error + Send + Sync>> {
        Err("Metadata store does not support backend-aware directory creation".into())
    }

    fn remove_inode_data(&self, _ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn get_cas_uuid(
        &self,
        hash: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>>;
    fn set_cas_uuid(
        &self,
        hash: String,
        uuid: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn remove_cas_uuid(&self, hash: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    fn get_ref_count(&self, uuid: &str) -> Result<u64, Box<dyn std::error::Error + Send + Sync>>;
    fn increment_ref_count(
        &self,
        uuid: &str,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>>;
    fn decrement_ref_count(
        &self,
        uuid: &str,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>>;

    // For transactional/bulk/saving - primarily for JSON impl
    fn save_metadata(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    // Set next inode manually (for initializing root)
    fn set_next_inode(&self, next: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    // Background Rebuild support
    fn get_cas_blocks(
        &self,
        start_after: Option<String>,
        limit: usize,
    ) -> Result<Vec<(String, String)>, Box<dyn std::error::Error + Send + Sync>>; // (hash, uuid)

    fn get_system_param(
        &self,
        key: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>>;

    fn set_system_param(
        &self,
        key: String,
        value: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    // Unified Logging
    fn log_audit(
        &self,
        entry: crate::common::audit::AuditEntry,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn get_audit_logs(
        &self,
        limit: usize,
        since_id: Option<i64>,
    ) -> Result<Vec<crate::common::audit::AuditEntry>, Box<dyn std::error::Error + Send + Sync>>;

    // Bulk retrieval
    fn list_inodes(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>>;
    fn get_inodes(
        &self,
        inos: &[u64],
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        let mut results = Vec::new();
        for &ino in inos {
            if let Some(inode) = self.get_inode(ino)? {
                results.push(inode);
            }
        }
        Ok(results)
    }
    fn get_children_metadata(
        &self,
        parent_ino: u64,
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        if let Some(inode) = self.get_inode(parent_ino)? {
            let child_inos: Vec<u64> = inode.children.values().cloned().collect();
            self.get_inodes(&child_inos)
        } else {
            Ok(Vec::new())
        }
    }

    // Recursive size calculation
    fn get_recursive_size(&self, ino: u64)
        -> Result<u64, Box<dyn std::error::Error + Send + Sync>>;

    // Visibility Cache Management
    fn clear_visibility_cache(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    // URL Sharing
    fn create_share(&self, share: Share) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn get_share(
        &self,
        token: &str,
    ) -> Result<Option<Share>, Box<dyn std::error::Error + Send + Sync>>;
    fn delete_share(&self, token: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn list_shares_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<Vec<Share>, Box<dyn std::error::Error + Send + Sync>>;
    fn list_all_shares(&self) -> Result<Vec<Share>, Box<dyn std::error::Error + Send + Sync>>;
    fn list_shares_for_photo_album(
        &self,
        album_id: i64,
    ) -> Result<Vec<Share>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(self
            .list_all_shares()?
            .into_iter()
            .filter(|share| share.photo_album_id == Some(album_id))
            .collect())
    }

    // Web Publishing
    fn upsert_page(
        &self,
        page: PublishedPage,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn get_page(
        &self,
        slug: &str,
    ) -> Result<Option<PublishedPage>, Box<dyn std::error::Error + Send + Sync>>;
    fn delete_page(&self, slug: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;
    fn list_pages(&self) -> Result<Vec<PublishedPage>, Box<dyn std::error::Error + Send + Sync>>;
    fn delete_pages_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>>;

    // Backend-specific path resolution
    fn get_local_path(&self, ino: u64) -> Option<std::path::PathBuf>;

    fn get_storage_mode(&self) -> crate::common::inode::StorageMode {
        crate::common::inode::StorageMode::Object
    }

    fn get_storage_mode_ino(&self, _ino: u64) -> crate::common::inode::StorageMode {
        self.get_storage_mode()
    }
}
