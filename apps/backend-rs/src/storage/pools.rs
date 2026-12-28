//! The native store's pools, as a set (architecture-review-pools-2026-10-17.md,
//! AR-18): the pools the settings name, which pool each directory
//! is (its identity file, PA-98), which are there right now, and the order
//! they are read in. The list itself never changes while the server runs:
//! the benchmark reorders reads, the health check takes a pool out and puts
//! it back, and neither touches the list.

use crate::common::config::StoragePool;
use parking_lot::{Mutex, RwLock};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// The file in each pool that says which pool it is (PA-98).
pub const POOL_ID_FILE: &str = ".rag-pool-id";
/// Where the pool identities are kept in the system's settings.
const POOL_IDS_PARAM: &str = "storage_pool_ids";
/// How often the pools' identity files are looked at again.
const POOL_HEALTH_INTERVAL: Duration = Duration::from_secs(5);

#[derive(Debug)]
pub struct PoolSet {
    /// As the settings name them.
    pools: Vec<StoragePool>,
    /// Their paths in read order: the fastest first once the benchmark has
    /// measured them, as configured before.
    read_order: RwLock<Vec<String>>,
    /// Pool path → the id its identity file must hold.
    identities: RwLock<HashMap<String, String>>,
    /// Pools left out of every read, write and copy: not mounted, or a
    /// different disk mounted in their place (PA-98).
    offline: RwLock<HashSet<String>>,
    health_checked: Mutex<Option<Instant>>,
}

impl PoolSet {
    pub fn new(pools: Vec<StoragePool>) -> Self {
        let read_order = pools.iter().map(|pool| pool.path.clone()).collect();
        Self {
            pools,
            read_order: RwLock::new(read_order),
            identities: RwLock::new(HashMap::new()),
            offline: RwLock::new(HashSet::new()),
            health_checked: Mutex::new(None),
        }
    }

    /// Every pool, online or not, as the settings name them.
    pub fn all(&self) -> &[StoragePool] {
        &self.pools
    }

    /// The pools in use, in read order: every pool but the offline ones.
    pub fn online(&self) -> Vec<StoragePool> {
        self.refresh_health();
        let offline = self.offline.read();
        let by_path: HashMap<&str, &StoragePool> = self.pools.iter().map(|pool| (pool.path.as_str(), pool)).collect();
        self.read_order
            .read()
            .iter()
            .filter(|path| !offline.contains(*path))
            .filter_map(|path| by_path.get(path.as_str()).map(|pool| (*pool).clone()))
            .collect()
    }

    /// The roots of the pools in use, in read order.
    pub fn online_paths(&self) -> Vec<PathBuf> {
        self.online().into_iter().map(|pool| PathBuf::from(pool.path)).collect()
    }

    /// Read the pools in this order from now on (the benchmark's ranking).
    /// A pool it did not name keeps its place after the named ones.
    pub fn set_read_order(&self, ranked: &[String]) {
        let mut order: Vec<String> = ranked.iter().filter(|path| self.pools.iter().any(|pool| &pool.path == *path)).cloned().collect();
        for pool in &self.pools {
            if !order.contains(&pool.path) {
                order.push(pool.path.clone());
            }
        }
        *self.read_order.write() = order;
    }

    /// Settles which pool is which, against the identities recorded from
    /// earlier runs. A pool with the identity file it had before is online.
    /// A known pool without it (its disk not mounted, so the directory is
    /// the empty mount point on the disk below) or with another pool's is
    /// offline: nothing is written, read or mirrored there. The mirror sync
    /// used to fill such a directory with a copy of every blob, on the root
    /// filesystem (PA-98). A pool not seen before gets a new identity. Call
    /// before the pools are used.
    pub fn adopt_identities(&self, system: &crate::stores::system_store::SystemStore) {
        let mut known: HashMap<String, String> = system
            .get_system_param(POOL_IDS_PARAM)
            .ok()
            .flatten()
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default();
        let before = known.clone();
        for pool in &self.pools {
            let found = read_pool_id(&pool.path);
            match (found, known.get(&pool.path)) {
                (Some(found), Some(expected)) if &found != expected => {
                    tracing::error!(pool = pool.path, found, expected, "a different storage pool is mounted here; leaving it offline");
                }
                (Some(found), _) => {
                    known.insert(pool.path.clone(), found);
                }
                (None, Some(_)) => {
                    tracing::error!(pool = pool.path, "storage pool has lost its identity file (not mounted?); leaving it offline");
                }
                (None, None) => match write_pool_id(&pool.path) {
                    Ok(id) => {
                        known.insert(pool.path.clone(), id);
                    }
                    Err(error) => {
                        tracing::error!(pool = pool.path, %error, "could not give the storage pool an identity; leaving it offline")
                    }
                },
            }
        }
        if known != before {
            if let Ok(json) = serde_json::to_string(&known) {
                if let Err(error) = system.set_system_param(POOL_IDS_PARAM.to_string(), json) {
                    tracing::warn!(%error, "could not record the storage pool identities");
                }
            }
        }
        *self.identities.write() = known;
        *self.health_checked.lock() = None;
        self.refresh_health();
    }

    /// Whether the pool at `pool` has its disk there right now (its identity
    /// file). Every pool is present before the identities are adopted
    /// (tests, a store with no pools).
    pub fn is_present(&self, pool: &str) -> bool {
        match self.identities.read().get(pool) {
            Some(expected) => read_pool_id(pool).as_deref() == Some(expected.as_str()),
            None => self.identities.read().is_empty(),
        }
    }

    /// Look at the identity files at the next use (tests).
    #[cfg(test)]
    pub(crate) fn recheck(&self) {
        *self.health_checked.lock() = None;
    }

    /// Looks at the identity files again (at most every
    /// `POOL_HEALTH_INTERVAL`): a pool whose disk went away goes offline,
    /// one whose disk came back returns.
    fn refresh_health(&self) {
        {
            let mut checked = self.health_checked.lock();
            if checked.is_some_and(|at| at.elapsed() < POOL_HEALTH_INTERVAL) {
                return;
            }
            *checked = Some(Instant::now());
        }
        let identities = self.identities.read().clone();
        if identities.is_empty() {
            return;
        }
        let offline: HashSet<String> = self
            .pools
            .iter()
            .filter(|pool| {
                identities.get(&pool.path).is_none_or(|expected| read_pool_id(&pool.path).as_deref() != Some(expected.as_str()))
            })
            .map(|pool| pool.path.clone())
            .collect();
        let mut current = self.offline.write();
        for pool in offline.difference(&current) {
            tracing::error!(pool, "storage pool is offline (identity file missing or different)");
        }
        for pool in current.difference(&offline) {
            tracing::info!(pool, "storage pool is back online");
        }
        *current = offline;
    }
}

/// The id in `pool`'s identity file, if it has one.
fn read_pool_id(pool: &str) -> Option<String> {
    let id = std::fs::read_to_string(Path::new(pool).join(POOL_ID_FILE)).ok()?;
    let id = id.trim();
    (!id.is_empty()).then(|| id.to_string())
}

/// Gives `pool` a new identity file and returns its id.
fn write_pool_id(pool: &str) -> std::io::Result<String> {
    let id = uuid::Uuid::new_v4().to_string();
    let path = Path::new(pool).join(POOL_ID_FILE);
    if !crate::storage::durable::replace_all(&[path], id.as_bytes())?.synced {
        return Err(std::io::Error::other("the pool's directory could not be synced"));
    }
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pool(path: &str) -> StoragePool {
        StoragePool { path: path.to_string(), group: "g".to_string() }
    }

    /// The benchmark reorders reads and never drops a pool: one it did not
    /// measure (offline then) keeps its place after the measured ones.
    #[test]
    fn the_read_order_changes_and_the_set_does_not() {
        let set = PoolSet::new(vec![pool("/a"), pool("/b"), pool("/c")]);
        set.set_read_order(&["/c".to_string(), "/a".to_string(), "/elsewhere".to_string()]);
        let order: Vec<String> = set.online().into_iter().map(|pool| pool.path).collect();
        assert_eq!(order, ["/c", "/a", "/b"]);
        assert_eq!(set.all().len(), 3);
    }
}
