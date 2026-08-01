use crate::common::inode::Inode;
use crate::common::metadata::{Metadata, MetadataStore};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::Duration;

pub struct JsonMetadataStore {
    pub metadata: Arc<RwLock<Metadata>>,
    pub metadata_path: PathBuf,
    pub dirty: Arc<AtomicBool>,
}

impl JsonMetadataStore {
    pub fn new(metadata: Metadata, metadata_path: PathBuf) -> Self {
        let dirty = Arc::new(AtomicBool::new(false));
        let metadata_arc = Arc::new(RwLock::new(metadata));

        let store_metadata = metadata_arc.clone();
        let store_path = metadata_path.clone();
        let store_dirty = dirty.clone();

        // Background Flush Thread
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(2));
            if store_dirty.load(Ordering::Relaxed) {
                if let Ok(meta) = store_metadata.read() {
                    let tmp = store_path.with_extension("tmp");
                    if let Ok(data) = serde_json::to_vec_pretty(&*meta) {
                        if fs::write(&tmp, data).is_ok() {
                            let _ = fs::rename(&tmp, &store_path);
                            store_dirty.store(false, Ordering::Relaxed);
                        }
                    }
                }
            }
        });

        Self {
            metadata: metadata_arc,
            metadata_path,
            dirty,
        }
    }
}

impl MetadataStore for JsonMetadataStore {
    fn get_inode(
        &self,
        ino: u64,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        let meta = self.metadata.read().unwrap();
        Ok(meta.files.get(&ino).cloned())
    }

    fn get_inode_by_uuid(
        &self,
        uuid: &str,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        let meta = self.metadata.read().unwrap();
        Ok(meta
            .files
            .values()
            .find(|i| i.file_uuid.as_deref() == Some(uuid))
            .cloned())
    }

    fn save_inode(
        &self,
        inode: Arc<Inode>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        meta.files.insert(inode.id, inode);
        self.dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn remove_inode(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        meta.files.remove(&ino);
        meta.shares.retain(|_, share| share.inode_id != ino);
        self.dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn next_inode(&self) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        let ino = meta.next_inode;
        meta.next_inode += 1;
        self.dirty.store(true, Ordering::Relaxed);
        Ok(ino)
    }

    fn get_cas_uuid(
        &self,
        hash: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        let meta = self.metadata.read().unwrap();
        Ok(meta.cas_registry.get(hash).cloned())
    }

    fn set_cas_uuid(
        &self,
        hash: String,
        uuid: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        meta.cas_registry.insert(hash, uuid);
        self.dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn remove_cas_uuid(&self, hash: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        meta.cas_registry.remove(hash);
        self.dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn get_ref_count(&self, uuid: &str) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let meta = self.metadata.read().unwrap();
        Ok(*meta.ref_counts.get(uuid).unwrap_or(&0))
    }

    fn increment_ref_count(
        &self,
        uuid: &str,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        let count = meta.ref_counts.entry(uuid.to_string()).or_insert(0);
        *count += 1;
        self.dirty.store(true, Ordering::Relaxed);
        Ok(*count)
    }

    fn decrement_ref_count(
        &self,
        uuid: &str,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        let count = meta.ref_counts.entry(uuid.to_string()).or_insert(0);
        if *count > 0 {
            *count -= 1;
        }
        self.dirty.store(true, Ordering::Relaxed);
        Ok(*count)
    }

    fn save_metadata(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let meta = self.metadata.read().unwrap();
        let tmp = self.metadata_path.with_extension("tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(&*meta)?)?;
        fs::rename(tmp, &self.metadata_path)?;
        self.dirty.store(false, Ordering::Relaxed);
        Ok(())
    }

    fn set_next_inode(&self, next: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        meta.next_inode = next;
        self.dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn get_cas_blocks(
        &self,
        start_after: Option<String>,
        limit: usize,
    ) -> Result<Vec<(String, String)>, Box<dyn std::error::Error + Send + Sync>> {
        let meta = self.metadata.read().unwrap();
        let mut blocks: Vec<(String, String)> = meta
            .cas_registry
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        blocks.sort_by(|a, b| a.0.cmp(&b.0));

        let mut out = Vec::new();
        for (hash, uuid) in blocks {
            if let Some(after) = &start_after {
                if &hash <= after {
                    continue;
                }
            }
            out.push((hash, uuid));
            if out.len() >= limit {
                break;
            }
        }
        Ok(out)
    }

    fn get_system_param(
        &self,
        _key: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        Ok(None)
    }

    fn set_system_param(
        &self,
        _key: String,
        _value: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn log_audit(
        &self,
        _entry: crate::common::audit::AuditEntry,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        Ok(())
    }

    fn get_audit_logs(
        &self,
        _limit: usize,
        _since_id: Option<i64>,
    ) -> Result<Vec<crate::common::audit::AuditEntry>, Box<dyn std::error::Error + Send + Sync>>
    {
        Ok(Vec::new())
    }

    fn list_inodes(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        let meta = self.metadata.read().unwrap();
        let mut files: Vec<Arc<Inode>> = meta.files.values().cloned().collect();
        // Sort by mtime DESC
        files.sort_by(|a, b| b.mtime.cmp(&a.mtime));
        Ok(files.into_iter().skip(offset).take(limit).collect())
    }

    fn get_recursive_size(
        &self,
        ino: u64,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let meta = self.metadata.read().unwrap();
        Ok(self.calculate_size_inner(&meta, ino))
    }

    fn clear_visibility_cache(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        for inode in meta.files.values_mut() {
            let inode_mut = Arc::make_mut(inode);
            inode_mut.visible_users.clear();
        }
        self.dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn create_share(
        &self,
        share: crate::common::metadata::Share,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        meta.shares.insert(share.token.clone(), share);
        self.dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn get_share(
        &self,
        token: &str,
    ) -> Result<Option<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>>
    {
        let meta = self.metadata.read().unwrap();
        Ok(meta.shares.get(token).cloned())
    }

    fn delete_share(&self, token: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        meta.shares.remove(token);
        self.dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn list_shares_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        let meta = self.metadata.read().unwrap();
        let mut result: Vec<_> = meta
            .shares
            .values()
            .filter(|s| s.inode_id == inode_id && s.photo_album_id.is_none())
            .cloned()
            .collect();
        result.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(result)
    }

    fn list_all_shares(
        &self,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        let meta = self.metadata.read().unwrap();
        let mut result: Vec<_> = meta.shares.values().cloned().collect();
        result.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(result)
    }

    // --- Web Publishing Methods ---

    fn upsert_page(
        &self,
        page: crate::common::metadata::PublishedPage,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        meta.published_pages.insert(page.slug.clone(), page);
        self.dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn get_page(
        &self,
        slug: &str,
    ) -> Result<
        Option<crate::common::metadata::PublishedPage>,
        Box<dyn std::error::Error + Send + Sync>,
    > {
        let meta = self.metadata.read().unwrap();
        Ok(meta.published_pages.get(slug).cloned())
    }

    fn delete_page(&self, slug: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        meta.published_pages.remove(slug);
        self.dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn list_pages(
        &self,
    ) -> Result<Vec<crate::common::metadata::PublishedPage>, Box<dyn std::error::Error + Send + Sync>>
    {
        let meta = self.metadata.read().unwrap();
        let mut result: Vec<_> = meta.published_pages.values().cloned().collect();
        result.sort_by(|a, b| a.slug.cmp(&b.slug));
        Ok(result)
    }

    fn delete_pages_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut meta = self.metadata.write().unwrap();
        meta.published_pages.retain(|_, p| p.inode_id != inode_id);
        self.dirty.store(true, Ordering::Relaxed);
        Ok(())
    }

    fn get_local_path(&self, _ino: u64) -> Option<std::path::PathBuf> {
        None
    }
}

impl JsonMetadataStore {
    fn calculate_size_inner(&self, meta: &crate::common::metadata::Metadata, ino: u64) -> u64 {
        if let Some(inode) = meta.files.get(&ino) {
            match inode.kind {
                crate::common::inode::FileKind::File => inode.size,
                crate::common::inode::FileKind::Directory => {
                    let mut total = 0;
                    for &child_ino in inode.children.values() {
                        total += self.calculate_size_inner(meta, child_ino);
                    }
                    total
                }
                _ => 0,
            }
        } else {
            0
        }
    }
}
