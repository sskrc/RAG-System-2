use crate::common::inode::Inode;
use crate::common::metadata::MetadataStore;
use std::sync::Arc;

pub struct MultiplexedMetadataStore {
    stores: Vec<Arc<dyn MetadataStore>>,
}

impl MultiplexedMetadataStore {
    pub fn new(stores: Vec<Arc<dyn MetadataStore>>) -> Self {
        Self { stores }
    }
}

use rayon::prelude::*;

impl MetadataStore for MultiplexedMetadataStore {
    fn get_inode(
        &self,
        ino: u64,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        // Read from the first available store (preferred read)
        for store in &self.stores {
            match store.get_inode(ino) {
                Ok(inode) => return Ok(inode),
                Err(e) => eprintln!("Error reading inode from store: {}", e),
            }
        }
        Err("All metadata stores failed to read inode".into())
    }

    fn get_inode_by_uuid(
        &self,
        uuid: &str,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        for store in &self.stores {
            match store.get_inode_by_uuid(uuid) {
                Ok(Some(inode)) => return Ok(Some(inode)),
                Ok(None) => continue,
                Err(e) => eprintln!("Error reading inode by uuid from store: {}", e),
            }
        }
        Ok(None)
    }

    fn save_inode(
        &self,
        inode: Arc<Inode>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        // Write to ALL stores in parallel (redundancy)
        self.stores
            .par_iter()
            .map(|store| store.save_inode(inode.clone()))
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn remove_inode(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.remove_inode(ino))
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn next_inode(&self) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        // Read from first
        for store in &self.stores {
            match store.next_inode() {
                Ok(n) => return Ok(n),
                Err(e) => eprintln!("Error reading next_inode: {}", e),
            }
        }
        Err("All metadata stores failed to read next_inode".into())
    }

    fn get_cas_uuid(
        &self,
        hash: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        for store in &self.stores {
            match store.get_cas_uuid(hash) {
                Ok(uuid) => return Ok(uuid),
                Err(e) => eprintln!("Error reading cas_uuid: {}", e),
            }
        }
        Err("All metadata stores failed to read cas_uuid".into())
    }

    fn set_cas_uuid(
        &self,
        hash: String,
        uuid: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.set_cas_uuid(hash.clone(), uuid.clone()))
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn remove_cas_uuid(&self, hash: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.remove_cas_uuid(hash))
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn get_ref_count(&self, uuid: &str) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        for store in &self.stores {
            match store.get_ref_count(uuid) {
                Ok(count) => return Ok(count),
                Err(e) => eprintln!("Error reading ref_count: {}", e),
            }
        }
        Err("All metadata stores failed to read ref_count".into())
    }

    fn increment_ref_count(
        &self,
        uuid: &str,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let results: Vec<Result<u64, _>> = self
            .stores
            .par_iter()
            .map(|store| store.increment_ref_count(uuid))
            .collect();

        let mut last_count = 0;
        for res in results {
            last_count = res?;
        }
        Ok(last_count)
    }

    fn decrement_ref_count(
        &self,
        uuid: &str,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let results: Vec<Result<u64, _>> = self
            .stores
            .par_iter()
            .map(|store| store.decrement_ref_count(uuid))
            .collect();

        let mut last_count = 0;
        for res in results {
            last_count = res?;
        }
        Ok(last_count)
    }

    fn save_metadata(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.save_metadata())
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn set_next_inode(&self, next: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.set_next_inode(next))
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn get_cas_blocks(
        &self,
        start_after: Option<String>,
        limit: usize,
    ) -> Result<Vec<(String, String)>, Box<dyn std::error::Error + Send + Sync>> {
        for store in &self.stores {
            match store.get_cas_blocks(start_after.clone(), limit) {
                Ok(blocks) => return Ok(blocks),
                Err(e) => eprintln!("Error reading cas_blocks from store: {}", e),
            }
        }
        Err("All metadata stores failed to read cas_blocks".into())
    }

    fn get_system_param(
        &self,
        key: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        for store in &self.stores {
            match store.get_system_param(key) {
                Ok(val) => return Ok(val),
                Err(e) => eprintln!("Error reading system_param from store: {}", e),
            }
        }
        Err("All metadata stores failed to read system_param".into())
    }

    fn set_system_param(
        &self,
        key: String,
        value: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.set_system_param(key.clone(), value.clone()))
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn log_audit(
        &self,
        entry: crate::common::audit::AuditEntry,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.log_audit(entry.clone()))
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn get_audit_logs(
        &self,
        limit: usize,
        since_id: Option<i64>,
    ) -> Result<Vec<crate::common::audit::AuditEntry>, Box<dyn std::error::Error + Send + Sync>>
    {
        for store in &self.stores {
            match store.get_audit_logs(limit, since_id) {
                Ok(logs) => return Ok(logs),
                Err(e) => eprintln!("Error reading audit logs: {}", e),
            }
        }
        Err("All metadata stores failed to read audit logs".into())
    }

    fn list_inodes(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        for store in &self.stores {
            match store.list_inodes(limit, offset) {
                Ok(inodes) => return Ok(inodes),
                Err(e) => eprintln!("Error listing inodes: {}", e),
            }
        }
        Err("All metadata stores failed to list inodes".into())
    }

    fn get_recursive_size(
        &self,
        ino: u64,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        for store in &self.stores {
            match store.get_recursive_size(ino) {
                Ok(size) => return Ok(size),
                Err(e) => eprintln!("Error getting recursive size: {}", e),
            }
        }
        Err("All metadata stores failed to get recursive size".into())
    }

    fn clear_visibility_cache(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.clear_visibility_cache())
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn create_share(
        &self,
        share: crate::common::metadata::Share,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.create_share(share.clone()))
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn get_share(
        &self,
        token: &str,
    ) -> Result<Option<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>>
    {
        for store in &self.stores {
            match store.get_share(token) {
                Ok(share) => return Ok(share),
                Err(e) => eprintln!("Error reading share from store: {}", e),
            }
        }
        Err("All metadata stores failed to read share".into())
    }

    fn delete_share(&self, token: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.delete_share(token))
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn list_shares_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        for store in &self.stores {
            match store.list_shares_for_inode(inode_id) {
                Ok(shares) => return Ok(shares),
                Err(e) => eprintln!("Error listing shares from store: {}", e),
            }
        }
        Err("All metadata stores failed to list shares".into())
    }

    fn list_all_shares(
        &self,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        for store in &self.stores {
            match store.list_all_shares() {
                Ok(shares) => return Ok(shares),
                Err(e) => eprintln!("Error listing all shares from store: {}", e),
            }
        }
        Err("All metadata stores failed to list all shares".into())
    }

    // --- Web Publishing Methods ---

    fn upsert_page(
        &self,
        page: crate::common::metadata::PublishedPage,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.upsert_page(page.clone()))
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn get_page(
        &self,
        slug: &str,
    ) -> Result<
        Option<crate::common::metadata::PublishedPage>,
        Box<dyn std::error::Error + Send + Sync>,
    > {
        for store in &self.stores {
            match store.get_page(slug) {
                Ok(page) => return Ok(page),
                Err(e) => eprintln!("Error reading page from store: {}", e),
            }
        }
        Err("All metadata stores failed to read page".into())
    }

    fn delete_page(&self, slug: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.delete_page(slug))
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn list_pages(
        &self,
    ) -> Result<Vec<crate::common::metadata::PublishedPage>, Box<dyn std::error::Error + Send + Sync>>
    {
        for store in &self.stores {
            match store.list_pages() {
                Ok(pages) => return Ok(pages),
                Err(e) => eprintln!("Error listing pages from store: {}", e),
            }
        }
        Err("All metadata stores failed to list pages".into())
    }

    fn delete_pages_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        self.stores
            .par_iter()
            .map(|store| store.delete_pages_for_inode(inode_id))
            .collect::<Result<Vec<()>, _>>()?;
        Ok(())
    }

    fn get_local_path(&self, ino: u64) -> Option<std::path::PathBuf> {
        for store in &self.stores {
            if let Some(path) = store.get_local_path(ino) {
                return Some(path);
            }
        }
        None
    }
}
