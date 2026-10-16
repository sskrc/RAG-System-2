pub mod backend;
pub mod backend_access;
pub mod durable;
pub mod google_drive_backend;
pub mod local_fs_backend;
pub mod local_read;
pub mod object_storage_backend;
pub mod routing_metadata_store;

use crate::common::config::StoragePool;
use std::collections::HashMap;
use std::ffi::CString;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use parking_lot::{Mutex, RwLock};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, serde::Serialize)]
pub struct PerformanceStats {
    pub latency_us: u128,
    pub seq_read_mbps: f64,
    pub seq_write_mbps: f64,
    pub rand_read_iops: f64,
}

#[derive(Debug, Clone)]
struct CachedStats {
    total: u64,
    free: u64,
    avail: u64,
    timestamp: Instant,
}

/// The file in each pool that says which pool it is (PA-98).
const POOL_ID_FILE: &str = ".rag-pool-id";
/// The directory in each pool of blobs whose copy there is newer than the
/// other mirrors' (PA-31).
const PENDING_DIR: &str = ".mirror-pending";
/// Where the pool identities are kept in the backend's metadata DB.
const POOL_IDS_PARAM: &str = "storage_pool_ids";
/// How often the pools' identity files are looked at again.
const POOL_HEALTH_INTERVAL: Duration = Duration::from_secs(5);

#[derive(Debug, Clone)]
pub struct Storage {
    pools: Arc<RwLock<Vec<StoragePool>>>,
    stats_cache: Arc<Mutex<HashMap<String, CachedStats>>>,
    perf_stats: Arc<Mutex<HashMap<String, PerformanceStats>>>,
    fuse_perf: Arc<Mutex<Option<PerformanceStats>>>,
    ttl: Duration,
    /// Pool path → the id its identity file must hold.
    identities: Arc<RwLock<HashMap<String, String>>>,
    /// Pools left out of every read, write and copy: not mounted, or a
    /// different disk mounted in their place (PA-98).
    offline: Arc<RwLock<std::collections::HashSet<String>>>,
    health_checked: Arc<Mutex<Option<Instant>>>,
}

impl Storage {
    pub fn empty() -> Self {
        Self::with_pools(Vec::new())
    }

    fn with_pools(pools: Vec<StoragePool>) -> Self {
        Self {
            pools: Arc::new(RwLock::new(pools)),
            stats_cache: Arc::new(Mutex::new(HashMap::new())),
            perf_stats: Arc::new(Mutex::new(HashMap::new())),
            fuse_perf: Arc::new(Mutex::new(None)),
            ttl: Duration::from_secs(5),
            identities: Arc::new(RwLock::new(HashMap::new())),
            offline: Arc::new(RwLock::new(std::collections::HashSet::new())),
            health_checked: Arc::new(Mutex::new(None)),
        }
    }

    pub fn new_with_pools(pools: Vec<StoragePool>) -> Self {
        // Ensure directories exist
        for p in &pools {
            if let Err(e) = std::fs::create_dir_all(&p.path) {
                tracing::error!(path = p.path, error = %e, "failed to create storage dir");
            }
        }

        Self::with_pools(pools)
    }

    /// Runs the pool benchmark in the background. Called once the pools'
    /// identities are known, so a pool that is not mounted gets no 512 MB
    /// test file on the disk underneath it (PA-98).
    pub fn start_benchmarks(&self) {
        // Not under `cargo test`: the benchmark writes a 512 MB file into every
        // pool, and a unit test's pool is a throwaway directory under /tmp. The
        // thread outlives the test, so the file was usually still there (and
        // still growing) when the process exited — 200-odd leftover test
        // directories had filled /tmp with 86 GB of them.
        #[cfg(not(test))]
        {
            let storage_clone = self.clone();
            std::thread::spawn(move || {
                let mut s = storage_clone;
                s.run_full_benchmarks();
            });
        }
    }

    pub fn get_pools(&self) -> Vec<StoragePool> {
        self.pools.read().clone()
    }

    /// The pools in use: every pool but the offline ones (PA-98).
    fn online_pools(&self) -> Vec<StoragePool> {
        self.refresh_pool_health();
        let offline = self.offline.read();
        self.pools
            .read()
            .iter()
            .filter(|pool| !offline.contains(&pool.path))
            .cloned()
            .collect()
    }

    /// The roots of the pools in use, in read order. Everything this
    /// process writes into a pool on its own (chat attachments, staged chat
    /// uploads, edit backups, derivative sweeps) goes through here: a pool
    /// that is not mounted is the empty mount point on the disk below, and a
    /// write there lands on the root filesystem (PA-98).
    pub fn online_pool_paths(&self) -> Vec<PathBuf> {
        self.online_pools()
            .into_iter()
            .map(|pool| PathBuf::from(pool.path))
            .collect()
    }

    /// Settles which pool is which, against the identities recorded in
    /// `metadata` from earlier runs. A pool with the identity file it had
    /// before is online. A known pool without it — its disk not mounted, so
    /// the directory is the empty mount point on the disk below — or with
    /// another pool's is offline: nothing is written, read or mirrored
    /// there. The mirror sync used to fill such a directory with a copy of
    /// every blob, on the root filesystem (PA-98). A pool not seen before
    /// gets a new identity. Call before the pools are used.
    pub fn adopt_pool_identities(&self, metadata: &dyn crate::common::metadata::MetadataStore) {
        let mut known: HashMap<String, String> = metadata
            .get_system_param(POOL_IDS_PARAM)
            .ok()
            .flatten()
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default();
        let before = known.clone();
        for pool in self.pools.read().iter() {
            let found = read_pool_id(&pool.path);
            match (found, known.get(&pool.path)) {
                (Some(found), Some(expected)) if &found != expected => {
                    tracing::error!(
                        pool = pool.path,
                        found,
                        expected,
                        "a different storage pool is mounted here; leaving it offline"
                    );
                }
                (Some(found), _) => {
                    known.insert(pool.path.clone(), found);
                }
                (None, Some(_)) => {
                    tracing::error!(
                        pool = pool.path,
                        "storage pool has lost its identity file (not mounted?); leaving it offline"
                    );
                }
                (None, None) => match write_pool_id(&pool.path) {
                    Ok(id) => {
                        known.insert(pool.path.clone(), id);
                    }
                    Err(error) => tracing::error!(
                        pool = pool.path,
                        %error,
                        "could not give the storage pool an identity; leaving it offline"
                    ),
                },
            }
        }
        if known != before {
            if let Ok(json) = serde_json::to_string(&known) {
                if let Err(error) = metadata.set_system_param(POOL_IDS_PARAM.to_string(), json) {
                    tracing::warn!(%error, "could not record the storage pool identities");
                }
            }
        }
        *self.identities.write() = known;
        *self.health_checked.lock() = None;
        self.refresh_pool_health();
    }

    /// Looks at the identity files again (at most every
    /// `POOL_HEALTH_INTERVAL`): a pool whose disk went away goes offline,
    /// one whose disk came back returns. Before `adopt_pool_identities`
    /// (tests, `Storage::empty`), every pool is online.
    fn refresh_pool_health(&self) {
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
        let mut offline = std::collections::HashSet::new();
        for pool in self.pools.read().iter() {
            let present = identities
                .get(&pool.path)
                .is_some_and(|expected| read_pool_id(&pool.path).as_deref() == Some(expected.as_str()));
            if !present {
                offline.insert(pool.path.clone());
            }
        }
        let mut current = self.offline.write();
        for pool in offline.difference(&current) {
            tracing::error!(pool, "storage pool is offline (identity file missing or different)");
        }
        for pool in current.difference(&offline) {
            tracing::info!(pool, "storage pool is back online");
        }
        *current = offline;
    }

    /// Records that the copy of a blob at `blob_path` has content the other
    /// mirrors of its group do not: a FUSE / SMB write reaches one pool, and
    /// the mirror sync copies from the pool recorded here rather than the
    /// one with the newest mtime — a truncate applied to every mirror made
    /// the stale one newest, and it was copied over what the user wrote
    /// (PA-31). Nothing to record without mirror groups.
    pub fn mark_pending(&self, blob_path: &Path) {
        if !self.has_mirror_groups() {
            return;
        }
        let (Some(pool), Some(uuid)) = (blob_path.parent(), blob_path.file_name()) else {
            return;
        };
        let marker = pool.join(PENDING_DIR).join(uuid);
        let written = marker
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|_| std::fs::File::create(&marker).map(drop));
        if let Err(error) = written {
            tracing::warn!(marker = %marker.display(), %error, "could not record a pending mirror copy");
        }
    }

    /// The copy of `uuid` recorded as newer than its mirrors, if any (the
    /// most recently recorded one if several pools have one).
    pub fn pending_path(&self, uuid: &str) -> Option<PathBuf> {
        self.online_pools()
            .iter()
            .filter_map(|pool| {
                let marker = Path::new(&pool.path).join(PENDING_DIR).join(uuid);
                let recorded = std::fs::metadata(&marker).ok()?.modified().ok()?;
                let blob = Self::path_in_pool(&pool.path, uuid);
                blob.exists().then_some((recorded, blob))
            })
            .max_by_key(|(recorded, _)| *recorded)
            .map(|(_, blob)| blob)
    }

    /// Forgets the pending records of `uuid` made at or before `upto`: the
    /// mirrors now all have that content. A record made later (a handle
    /// that went on writing) stays.
    pub fn clear_pending(&self, uuid: &str, upto: Option<std::time::SystemTime>) {
        for pool in self.pools.read().iter() {
            let marker = Path::new(&pool.path).join(PENDING_DIR).join(uuid);
            let Ok(recorded) = std::fs::metadata(&marker).and_then(|meta| meta.modified()) else {
                continue;
            };
            if upto.is_none_or(|upto| recorded <= upto) {
                let _ = std::fs::remove_file(&marker);
            }
        }
    }

    /// When the pending record of `uuid` at `blob_path` was made.
    pub fn pending_recorded_at(&self, blob_path: &Path) -> Option<std::time::SystemTime> {
        let marker = blob_path.parent()?.join(PENDING_DIR).join(blob_path.file_name()?);
        std::fs::metadata(marker).ok()?.modified().ok()
    }

    /// Whether the pool holding `blob_path` has its disk there right now
    /// (its identity file). Every pool is present before the identities are
    /// adopted (tests, `Storage::empty`).
    pub fn is_pool_present(&self, blob_path: &Path) -> bool {
        let Some(pool) = blob_path.parent().and_then(Path::to_str) else {
            return false;
        };
        match self.identities.read().get(pool) {
            Some(expected) => read_pool_id(pool).as_deref() == Some(expected.as_str()),
            None => self.identities.read().is_empty(),
        }
    }

    /// Where a write to `uuid`'s blob goes: the copy already ahead of its
    /// mirrors if there is one, else the first. FUSE's open and truncate
    /// both use it, so they write the same copy.
    pub fn get_write_path(&self, uuid: &str) -> Option<PathBuf> {
        self.pending_path(uuid)
            .or_else(|| self.get_existing_paths(uuid).into_iter().next())
    }

    /// Helper: Group pools by their group name.
    fn get_groups<'a>(&self, pools: &'a [StoragePool]) -> HashMap<String, Vec<&'a StoragePool>> {
        let mut groups: HashMap<String, Vec<&StoragePool>> = HashMap::new();
        for p in pools.iter() {
            groups.entry(p.group.clone()).or_default().push(p);
        }
        groups
    }

    /// Helper: Construct path for a UUID in a given pool.
    fn path_in_pool(pool_path: &str, uuid: &str) -> PathBuf {
        PathBuf::from(pool_path).join(uuid)
    }

    /// Allocates paths for a new UUID based on load balancing strategy.
    /// Returns all paths in the selected group (Mirroring).
    pub fn allocate_write_paths(&self, uuid: &str) -> Vec<PathBuf> {
        let pools = self.online_pools();
        let groups = self.get_groups(&pools);

        // Calculate capacity for each group
        // Capacity = Min(Free Space of any drive in group)
        let mut group_capacities: Vec<(String, u64)> = Vec::new();

        for (group_name, pools) in &groups {
            let mut min_free = u64::MAX;
            for p in pools {
                let free = self.disk_free(&p.path);
                if free < min_free {
                    min_free = free;
                }
            }
            group_capacities.push((group_name.clone(), min_free));
        }

        // Sort by capacity DESC (Use largest available space)
        group_capacities.sort_by_key(|(_, free)| std::cmp::Reverse(*free));

        if let Some((best_group, _)) = group_capacities.first() {
            // Return all paths in the best group (Mirroring)
            if let Some(target_pools) = groups.get(best_group) {
                return target_pools
                    .iter()
                    .map(|p| Self::path_in_pool(&p.path, uuid))
                    .collect();
            }
        }

        // Fallback: Use first pool if logic fails (should not happen if pools exist)
        if let Some(first) = pools.first() {
            vec![Self::path_in_pool(&first.path, uuid)]
        } else {
            vec![]
        }
    }

    /// Finds the path to read: the copy ahead of its mirrors if a write
    /// has not reached them yet, else the first one there.
    pub fn get_read_path(&self, uuid: &str) -> Option<PathBuf> {
        if let Some(pending) = self.pending_path(uuid) {
            return Some(pending);
        }
        let pools = self.online_pools();
        for p in pools.iter() {
            let path = Self::path_in_pool(&p.path, uuid);
            if path.exists() {
                return Some(path);
            }
        }
        None
    }

    /// Returns ALL existing paths for a UUID (across all pools).
    /// Used for updates (write to all mirrors) and deletions.
    pub fn get_existing_paths(&self, uuid: &str) -> Vec<PathBuf> {
        let pools = self.online_pools();
        let mut paths = Vec::new();
        for p in pools.iter() {
            let path = Self::path_in_pool(&p.path, uuid);
            if path.exists() {
                paths.push(path);
            }
        }
        paths
    }

    /// Returns ALL healthy pool paths that contain the given UUID.
    fn get_pools_with_uuid(&self, uuid: &str) -> Vec<PathBuf> {
        let pools = self.online_pools();
        pools
            .iter()
            .filter(|p| Self::path_in_pool(&p.path, uuid).exists())
            .map(|p| PathBuf::from(&p.path))
            .collect()
    }

    /// Returns possible thumbnail locations (mirrored across all pools containing the file).
    pub fn get_thumbnail_paths(&self, uuid: &str) -> Vec<PathBuf> {
        self.get_pools_with_uuid(uuid)
            .into_iter()
            .map(|pool| pool.join("thumbnails").join(format!("{}.webp", uuid)))
            .collect()
    }

    /// Returns possible photo preview locations (mirrored across all pools containing the file).
    pub fn get_photo_preview_paths(&self, uuid: &str, extension: &str) -> Vec<PathBuf> {
        let extension = extension.trim_start_matches('.');
        self.get_pools_with_uuid(uuid)
            .into_iter()
            .map(|pool| {
                pool.join("photo-previews")
                    .join(format!("{}.{}", uuid, extension))
            })
            .collect()
    }

    /// Returns possible full-resolution HEIC PNG derivative locations.
    pub fn get_photo_heic_high_quality_paths(&self, uuid: &str) -> Vec<PathBuf> {
        self.get_pools_with_uuid(uuid)
            .into_iter()
            .map(|pool| {
                pool.join("photo-heic-high-quality")
                    .join(format!("{}.png", uuid))
            })
            .collect()
    }

    /// Returns all possible HEIC PNG derivative locations for cleanup.
    pub fn get_all_photo_heic_high_quality_paths(&self, uuid: &str) -> Vec<PathBuf> {
        self.pools
            .read()
            .iter()
            .map(|pool| {
                PathBuf::from(&pool.path)
                    .join("photo-heic-high-quality")
                    .join(format!("{}.png", uuid))
            })
            .collect()
    }

    /// Returns possible photo preview locations across all pools.
    /// Useful for cleanup after the original mirror has already been removed.
    pub fn get_all_photo_preview_paths(&self, uuid: &str) -> Vec<PathBuf> {
        let pools = self.pools.read();
        let mut paths = Vec::new();
        for p in pools.iter() {
            let pool = PathBuf::from(&p.path);
            for extension in ["webp", "webm", "mp4"] {
                paths.push(
                    pool.join("photo-previews")
                        .join(format!("{}.{}", uuid, extension)),
                );
            }
        }
        paths
    }

    /// Where an AI chat attachment's bytes live, in every pool.
    ///
    /// The metadata database holds only the row: this database is the whole
    /// VFS's metadata, and a 12 MB image per chat message would be paid for
    /// by every reader of it (ai-chat-session-storage-2026-09-23.md). The
    /// name carries no extension — the row's `mime` is what the download
    /// endpoint serves it as.
    pub fn ai_chat_attachment_paths(&self, session_id: &str, attachment_id: &str) -> Vec<PathBuf> {
        self.online_pool_paths()
            .into_iter()
            .map(|pool| {
                pool.join("ai-chat-attachments")
                    .join(session_id)
                    .join(attachment_id)
            })
            .collect()
    }

    /// Every online pool's directory for one session's attachments, for
    /// cleanup.
    pub fn ai_chat_attachment_dirs(&self, session_id: &str) -> Vec<PathBuf> {
        self.online_pool_paths()
            .into_iter()
            .map(|pool| pool.join("ai-chat-attachments").join(session_id))
            .collect()
    }

    /// Every online pool's directory for one derivative kind
    /// (`photo-previews`, `ai-chat-uploads`, ...), in read order.
    pub fn derivative_dirs(&self, kind: &str) -> Vec<PathBuf> {
        self.online_pool_paths()
            .into_iter()
            .map(|pool| pool.join(kind))
            .collect()
    }

    /// Returns possible face thumbnail locations for a photo asset.
    pub fn get_photo_face_thumbnail_paths(&self, uuid: &str, face_id: i64) -> Vec<PathBuf> {
        self.get_pools_with_uuid(uuid)
            .into_iter()
            .map(|pool| {
                pool.join("photo-face-thumbnails")
                    .join(uuid)
                    .join(format!("{}.webp", face_id))
            })
            .collect()
    }

    /// The directory of `uuid`'s face crops in every pool, whether or not the
    /// file itself is still there: a deleted photo's crops are looked for
    /// after its blob is gone (PA-121).
    pub fn photo_face_thumbnail_dirs(&self, uuid: &str) -> Vec<PathBuf> {
        self.pools
            .read()
            .iter()
            .map(|pool| PathBuf::from(&pool.path).join("photo-face-thumbnails").join(uuid))
            .collect()
    }

    /// Remove `uuid`'s face crops from every pool.
    pub async fn remove_photo_face_thumbnails(&self, uuid: &str) {
        for dir in self.photo_face_thumbnail_dirs(uuid) {
            if let Err(error) = tokio::fs::remove_dir_all(&dir).await {
                if error.kind() != std::io::ErrorKind::NotFound {
                    tracing::warn!(dir = %dir.display(), %error, "failed to remove face crops");
                }
            }
        }
    }

    /// Returns all paths that SHOULD have the file based on where it currently exists.
    /// This keeps rebuilds within groups that already contain the file.
    /// Whether any pool group has two or more pools, i.e. whether there is
    /// anything for the mirror sync / sweep to do. With a single pool the
    /// sweep used to walk every blob (a stat per pool per blob, a writer
    /// transaction per page) and find nothing to copy, forever
    /// (efficiency-fixes-2026-09-19.md 段 4).
    pub fn has_mirror_groups(&self) -> bool {
        let pools = self.online_pools();
        let mut per_group = std::collections::HashMap::<&str, usize>::new();
        for pool in pools.iter() {
            *per_group.entry(pool.group.as_str()).or_insert(0) += 1;
        }
        per_group.values().any(|count| *count >= 2)
    }

    pub fn get_mirrors_for_uuid(&self, uuid: &str) -> Vec<PathBuf> {
        let pools = self.online_pools();
        let mut groups_to_rebuild = std::collections::HashSet::new();
        for p in pools.iter() {
            let path = Self::path_in_pool(&p.path, uuid);
            if path.exists() {
                groups_to_rebuild.insert(p.group.clone());
            }
        }

        let mut targets = Vec::new();
        for p in pools.iter() {
            if groups_to_rebuild.contains(&p.group) {
                targets.push(Self::path_in_pool(&p.path, uuid));
            }
        }
        targets
    }

    /// Compatibility Wrapper: Returns a single path (first found or allocated).
    /// DEPRECATED: Only use for single-file assumptions (e.g. tests).
    /// Warning: This might return a path that doesn't exist yet!
    pub fn path(&self, uuid: &str) -> PathBuf {
        if let Some(p) = self.get_read_path(uuid) {
            return p;
        }
        // If not found, return first possible location (allocation logic omitted here for simplicity)
        // Default to first pool
        let pools = self.online_pools();
        if let Some(first) = pools.first() {
            Self::path_in_pool(&first.path, uuid)
        } else {
            PathBuf::from(uuid) // Should not happen
        }
    }

    /// Deletes all physical mirrors and thumbnails for a given UUID.
    pub fn delete_physical_file(&self, uuid: &str) {
        let thumb_paths = self.get_thumbnail_paths(uuid);
        let preview_paths = self.get_all_photo_preview_paths(uuid);
        let heic_high_quality_paths = self.get_all_photo_heic_high_quality_paths(uuid);
        let paths = self.get_existing_paths(uuid);
        for p in paths {
            let _ = std::fs::remove_file(p);
        }
        // Also delete thumbnails
        for tp in thumb_paths {
            let marker = crate::common::thumbnail::heic_primary_cache_marker_path(&tp);
            let negative = crate::common::thumbnail::thumbnail_negative_marker_path(&tp);
            let _ = std::fs::remove_file(tp);
            let _ = std::fs::remove_file(marker);
            let _ = std::fs::remove_file(negative);
        }
        for pp in preview_paths {
            let marker = crate::common::thumbnail::heic_primary_cache_marker_path(&pp);
            let _ = std::fs::remove_file(pp);
            let _ = std::fs::remove_file(marker);
        }
        for path in heic_high_quality_paths {
            let _ = std::fs::remove_file(path);
        }
    }

    /// Returns detailed stats for each pool (path, group, total, available, latency).
    pub fn get_pool_stats(&self) -> Vec<serde_json::Value> {
        let pools = self.pools.read();
        let perf_stats = self.perf_stats.lock();

        pools
            .iter()
            .map(|p| {
                let stats = self.get_cached_stats(&p.path);
                let perf = perf_stats.get(&p.path).cloned();
                serde_json::json!({
                    "path": p.path,
                    "group": p.group,
                    "total_bytes": stats.total,
                    "available_bytes": stats.avail,
                    "used_bytes": stats.total.saturating_sub(stats.avail),
                    "performance": perf,
                })
            })
            .collect()
    }

    /// Returns the FUSE system performance stats.
    pub fn get_fuse_performance(&self) -> Option<PerformanceStats> {
        self.fuse_perf.lock().clone()
    }

    fn get_cached_stats(&self, path: &str) -> CachedStats {
        let mut cache = self.stats_cache.lock();
        if let Some(cached) = cache.get(path) {
            if cached.timestamp.elapsed() < self.ttl {
                return cached.clone();
            }
        }

        // Cache miss or expired
        let path_c = match CString::new(path) {
            Ok(c) => c,
            Err(_) => {
                return CachedStats {
                    total: 0,
                    free: 0,
                    avail: 0,
                    timestamp: Instant::now(),
                }
            }
        };

        let mut stats_vfs: libc::statvfs = unsafe { std::mem::zeroed() };
        let cached = if unsafe { libc::statvfs(path_c.as_ptr(), &mut stats_vfs) } == 0 {
            CachedStats {
                total: (stats_vfs.f_blocks as u64).saturating_mul(stats_vfs.f_frsize as u64),
                free: (stats_vfs.f_bfree as u64).saturating_mul(stats_vfs.f_frsize as u64),
                avail: (stats_vfs.f_bavail as u64).saturating_mul(stats_vfs.f_frsize as u64),
                timestamp: Instant::now(),
            }
        } else {
            CachedStats {
                total: 0,
                free: 0,
                avail: 0,
                timestamp: Instant::now(),
            }
        };

        cache.insert(path.to_string(), cached.clone());
        cached
    }

    // Helper: Get free space in bytes
    pub fn disk_free(&self, path: &str) -> u64 {
        self.get_cached_stats(path).avail
    }

    /// Aggregate stats for statfs
    /// Returns (total_blocks, free_blocks, available_blocks, block_size)
    pub fn get_total_stats(&self) -> (u64, u64, u64, u64) {
        let mut total_blocks = 0;
        let mut total_free = 0;
        let mut total_avail = 0;
        let mut block_size = 4096; // Default

        let pools = self.pools.read();
        for p in pools.iter() {
            let stats = self.get_cached_stats(&p.path);

            // Re-calculate blocks roughly based on 4KB fragments
            // This is used by FUSE statfs to report overall capacity
            total_blocks += stats.total / 4096;
            total_free += stats.free / 4096;
            total_avail += stats.avail / 4096;
            block_size = 4096;
        }
        (total_blocks, total_free, total_avail, block_size)
    }

    /// Benchmark storage pools and sort them by read latency (fastest first).
    /// This optimization ensures that subsequent reads hit the fastest drive.
    // Its only caller is gated out under `cargo test` (see `new_with_pools`),
    // which would otherwise make this read as dead code there.
    #[cfg_attr(test, allow(dead_code))]
    fn run_full_benchmarks(&mut self) {
        tracing::info!("running full storage benchmarks for performance analysis");
        use rand::RngCore;

        let pools_snapshot = self.online_pools();
        let mut temporary_stats: HashMap<String, PerformanceStats> = HashMap::new();

        for pool in pools_snapshot.iter() {
            let test_file = PathBuf::from(&pool.path).join(".benchmark_full");
            let chunk_size = 1024 * 1024; // 1MB
            let num_chunks = 512; // 512MB total
            let mut data = vec![0u8; chunk_size];
            // Use random data to bypass deduplication
            rand::thread_rng().fill_bytes(&mut data);

            // 1. Sequential Write
            let start_write = Instant::now();
            let mut file = match std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open(&test_file)
            {
                Ok(f) => f,
                Err(e) => {
                    tracing::warn!(pool = pool.path, error = %e, "benchmark write open failed");
                    continue;
                }
            };

            for _ in 0..num_chunks {
                if let Err(e) = file.write_all(&data) {
                    tracing::warn!(pool = pool.path, error = %e, "benchmark write failed");
                    break;
                }
            }
            let _ = file.sync_all();
            let write_duration = start_write.elapsed();
            let seq_write_mbps = (num_chunks as f64) / write_duration.as_secs_f64();

            // Flush page cache so the read benchmark hits actual disk
            // Without this, Linux serves reads from RAM (inflated ~10x)
            {
                use std::os::unix::io::AsRawFd;
                let fd = file.as_raw_fd();
                let file_len = (num_chunks as i64) * (chunk_size as i64);
                unsafe {
                    libc::posix_fadvise(fd, 0, file_len, libc::POSIX_FADV_DONTNEED);
                }
            }
            drop(file); // Close write handle

            // 2. Sequential Read
            let start_read = Instant::now();
            let mut file = match std::fs::File::open(&test_file) {
                Ok(f) => f,
                Err(e) => {
                    tracing::warn!(pool = pool.path, error = %e, "benchmark read open failed");
                    continue;
                }
            };
            let mut buffer = vec![0u8; chunk_size];
            for _ in 0..num_chunks {
                if let Err(e) = file.read_exact(&mut buffer) {
                    tracing::warn!(pool = pool.path, error = %e, "benchmark read failed");
                    break;
                }
            }
            let read_duration = start_read.elapsed();
            let seq_read_mbps = (num_chunks as f64) / read_duration.as_secs_f64();

            // 3. Random Read (IOPS)
            // Perform 1000 random 4KB reads
            let num_rand_reads = 1000;
            let rand_buffer_size = 4096;
            let mut rand_buffer = vec![0u8; rand_buffer_size];
            let file_size = num_chunks as u64 * chunk_size as u64;
            let start_rand = Instant::now();
            for _ in 0..num_rand_reads {
                let offset = rand::random::<u64>() % (file_size - rand_buffer_size as u64);
                let _ = file.seek(SeekFrom::Start(offset));
                let _ = file.read_exact(&mut rand_buffer);
            }
            let rand_duration = start_rand.elapsed();
            let rand_read_iops = (num_rand_reads as f64) / rand_duration.as_secs_f64();

            // 4. Latency (already measured roughly, but let's do a dedicated small read)
            let start_lat = Instant::now();
            let _ = file.seek(SeekFrom::Start(0));
            let _ = file.read_exact(&mut rand_buffer);
            let latency_us = start_lat.elapsed().as_micros();

            let stats = PerformanceStats {
                latency_us,
                seq_read_mbps,
                seq_write_mbps,
                rand_read_iops,
            };

            tracing::info!(
                pool = pool.path,
                latency_us,
                seq_read_mibps = seq_read_mbps,
                seq_write_mibps = seq_write_mbps,
                rand_read_iops,
                "storage pool benchmark"
            );

            temporary_stats.insert(pool.path.clone(), stats);

            // Cleanup
            drop(file);
            let _ = std::fs::remove_file(&test_file);
        }

        // Store performance stats
        {
            let mut perf_lock = self.perf_stats.lock();
            *perf_lock = temporary_stats.clone();
        }

        // Reorder, never shrink: the measured pools are only the online ones,
        // and a pool offline right now has to stay in the list to come back
        // when its disk does (refresh_pool_health looks only at the list).
        {
            let mut pools_lock = self.pools.write();
            let ranked = rank_pools(&pools_lock, &temporary_stats);
            *pools_lock = ranked;
        }
        tracing::info!("storage pools sorted by performance profile");
    }

    /// Benchmarks the FUSE system by performing I/O on the mount point.
    /// This measures the overhead of the FUSE layer itself.
    pub fn benchmark_fuse_mount(&self, mount_point: &str) {
        use rand::RngCore;
        let random_id = uuid::Uuid::new_v4().to_string();
        let filename = format!(".noscan_benchmark_{}", random_id);
        let test_file = PathBuf::from(mount_point).join(&filename);

        tracing::info!(mount_point, "running FUSE system benchmark");

        let chunk_size = 1024 * 1024; // 1MB
        let num_chunks = 128; // 128MB total (fast enough for startup)
        let mut data = vec![0u8; chunk_size];
        rand::thread_rng().fill_bytes(&mut data);

        // 1. Sequential Write
        let start_write = Instant::now();
        let mut file = match std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&test_file)
        {
            Ok(f) => f,
            Err(e) => {
                tracing::warn!(error = %e, "FUSE benchmark write open failed");
                return;
            }
        };

        for _ in 0..num_chunks {
            if let Err(e) = file.write_all(&data) {
                tracing::warn!(error = %e, "FUSE benchmark write failed");
                break;
            }
        }
        let _ = file.sync_all();
        let write_duration = start_write.elapsed();
        let seq_write_mbps = (num_chunks as f64) / write_duration.as_secs_f64();

        // Flush page cache so read benchmark measures FUSE overhead, not RAM speed
        {
            use std::os::unix::io::AsRawFd;
            let fd = file.as_raw_fd();
            let file_len = (num_chunks as i64) * (chunk_size as i64);
            unsafe {
                libc::posix_fadvise(fd, 0, file_len, libc::POSIX_FADV_DONTNEED);
            }
        }
        drop(file); // Close write handle

        // 2. Sequential Read
        let start_read = Instant::now();
        let mut file = match std::fs::File::open(&test_file) {
            Ok(f) => f,
            Err(e) => {
                tracing::warn!(error = %e, "FUSE benchmark read open failed");
                return;
            }
        };
        let mut buffer = vec![0u8; chunk_size];
        for _ in 0..num_chunks {
            if let Err(e) = file.read_exact(&mut buffer) {
                tracing::warn!(error = %e, "FUSE benchmark read failed");
                break;
            }
        }
        let read_duration = start_read.elapsed();
        let seq_read_mbps = (num_chunks as f64) / read_duration.as_secs_f64();

        // 3. Random Read (IOPS)
        let num_rand_reads = 500; // Fewer for FUSE
        let rand_buffer_size = 4096;
        let mut rand_buffer = vec![0u8; rand_buffer_size];
        let file_size = num_chunks as u64 * chunk_size as u64;
        let start_rand = Instant::now();
        for _ in 0..num_rand_reads {
            let offset = rand::random::<u64>() % (file_size - rand_buffer_size as u64);
            let _ = file.seek(SeekFrom::Start(offset));
            let _ = file.read_exact(&mut rand_buffer);
        }
        let rand_duration = start_rand.elapsed();
        let rand_read_iops = (num_rand_reads as f64) / rand_duration.as_secs_f64();

        // 4. Latency
        let start_lat = Instant::now();
        let _ = file.seek(SeekFrom::Start(0));
        let _ = file.read_exact(&mut rand_buffer);
        let latency_us = start_lat.elapsed().as_micros();

        let stats = PerformanceStats {
            latency_us,
            seq_read_mbps,
            seq_write_mbps,
            rand_read_iops,
        };

        tracing::info!(
            latency_us,
            seq_read_mibps = seq_read_mbps,
            seq_write_mibps = seq_write_mbps,
            rand_read_iops,
            "FUSE performance"
        );

        {
            let mut fuse_lock = self.fuse_perf.lock();
            *fuse_lock = Some(stats);
        }

        // Cleanup
        drop(file);
        let _ = std::fs::remove_file(&test_file);
    }
}

/// Whether `mountpoint` is a FUSE mount, polling until `limit` passes.
pub fn wait_for_fuse_mount(mountpoint: &str, limit: Duration) -> bool {
    const FUSE_SUPER_MAGIC: i64 = 0x6573_5546;
    let Ok(path) = CString::new(mountpoint) else {
        return false;
    };
    let deadline = Instant::now() + limit;
    loop {
        let mut stats: libc::statfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statfs(path.as_ptr(), &mut stats) } == 0 && stats.f_type as i64 == FUSE_SUPER_MAGIC {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

/// Create the FUSE mount point and whatever of its path is missing, each
/// directory 0755.
///
/// Others go through it: Samba serves the mount as the connecting user, and
/// the host's users reach it too. The backend's unit has `UMask=0077`
/// (security-review-2026-10-06.md SR-16), which would leave a new directory
/// on the way to it root's alone. Each one is made closed and then opened to
/// exactly 0755, so the result does not depend on the umask. Directories
/// already there are left as they are.
pub fn create_mount_point(path: &Path) -> std::io::Result<()> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
    let missing: Vec<&Path> = path
        .ancestors()
        .take_while(|dir| !dir.as_os_str().is_empty() && !dir.exists())
        .collect();
    for dir in missing.into_iter().rev() {
        match std::fs::DirBuilder::new().mode(0o700).create(dir) {
            Ok(()) => std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o755))?,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

/// The id in `pool`'s identity file, if it has one.
/// `pools` in read order: the measured ones by sequential read speed
/// (fastest first) and then latency, the rest (offline, or a benchmark that
/// failed) after them in the order they had. Every pool is kept.
fn rank_pools(
    pools: &[StoragePool],
    stats: &HashMap<String, PerformanceStats>,
) -> Vec<StoragePool> {
    let mut measured: Vec<(&StoragePool, &PerformanceStats)> = pools
        .iter()
        .filter_map(|pool| stats.get(&pool.path).map(|stats| (pool, stats)))
        .collect();
    measured.sort_by(|(_, a), (_, b)| {
        b.seq_read_mbps
            .partial_cmp(&a.seq_read_mbps)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.latency_us.cmp(&b.latency_us))
    });
    measured
        .into_iter()
        .map(|(pool, _)| pool.clone())
        .chain(pools.iter().filter(|pool| !stats.contains_key(&pool.path)).cloned())
        .collect()
}

fn read_pool_id(pool: &str) -> Option<String> {
    let id = std::fs::read_to_string(Path::new(pool).join(POOL_ID_FILE)).ok()?;
    let id = id.trim();
    (!id.is_empty()).then(|| id.to_string())
}

/// Gives `pool` a new identity file and returns its id.
fn write_pool_id(pool: &str) -> std::io::Result<String> {
    let id = uuid::Uuid::new_v4().to_string();
    let path = Path::new(pool).join(POOL_ID_FILE);
    crate::storage::durable::replace_all(&[path], id.as_bytes())?;
    Ok(id)
}

#[cfg(test)]
mod face_crop_tests {
    use super::*;

    /// PA-121: a deleted photo's face crops go from every pool, even once
    /// the photo itself is gone.
    #[tokio::test]
    async fn face_crops_are_removed_from_every_pool() {
        let root = std::env::temp_dir().join(format!("rag-crops-{}", uuid::Uuid::new_v4()));
        let pools = ["a", "b"]
            .iter()
            .map(|name| crate::common::config::StoragePool {
                path: root.join(name).to_string_lossy().into_owned(),
                group: "g".to_string(),
            })
            .collect::<Vec<_>>();
        let storage = Storage::new_with_pools(pools);
        for dir in storage.photo_face_thumbnail_dirs("uuid-1") {
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("7.webp"), b"crop").unwrap();
        }
        storage.remove_photo_face_thumbnails("uuid-1").await;
        assert!(storage.photo_face_thumbnail_dirs("uuid-1").iter().all(|dir| !dir.exists()));
        // Nothing left to remove is not an error.
        storage.remove_photo_face_thumbnails("uuid-1").await;
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod pool_tests {
    use super::*;

    fn pools(root: &Path, names: &[&str]) -> Vec<StoragePool> {
        names
            .iter()
            .map(|name| StoragePool {
                path: root.join(name).to_string_lossy().into_owned(),
                group: (*name).to_string(),
            })
            .collect()
    }

    fn stats(read: f64, latency: u128) -> PerformanceStats {
        PerformanceStats {
            latency_us: latency,
            seq_read_mbps: read,
            seq_write_mbps: 0.0,
            rand_read_iops: 0.0,
        }
    }

    /// AR-18: the benchmark measures the online pools only. A pool that was
    /// offline then stays in the list, after the measured ones, so it is
    /// used again once its disk is back.
    #[test]
    fn the_ranking_keeps_pools_it_did_not_measure() {
        let all = pools(Path::new("/p"), &["slow", "offline", "fast"]);
        let measured = HashMap::from([
            ("/p/slow".to_string(), stats(100.0, 900)),
            ("/p/fast".to_string(), stats(900.0, 100)),
        ]);
        let order: Vec<String> = rank_pools(&all, &measured)
            .into_iter()
            .map(|pool| pool.path)
            .collect();
        assert_eq!(order, ["/p/fast", "/p/slow", "/p/offline"]);
    }

    /// A pool whose disk is not mounted gets none of the files this process
    /// writes on its own, and comes back when the disk does.
    #[test]
    fn nothing_is_written_to_an_offline_pool_and_it_returns_with_its_disk() {
        let root = std::env::temp_dir().join(format!("rag-pools-{}", uuid::Uuid::new_v4()));
        let storage = Storage::new_with_pools(pools(&root, &["a", "b"]));
        let id_a = write_pool_id(&root.join("a").to_string_lossy()).unwrap();
        let id_b = write_pool_id(&root.join("b").to_string_lossy()).unwrap();
        *storage.identities.write() = HashMap::from([
            (root.join("a").to_string_lossy().into_owned(), id_a),
            (root.join("b").to_string_lossy().into_owned(), id_b.clone()),
        ]);
        // b's disk goes away: its directory loses the identity file.
        std::fs::remove_file(root.join("b").join(POOL_ID_FILE)).unwrap();
        *storage.health_checked.lock() = None;

        let only_a = |paths: Vec<PathBuf>| paths.iter().all(|path| path.starts_with(root.join("a")));
        assert!(only_a(storage.ai_chat_attachment_paths("s", "att")));
        assert!(only_a(storage.ai_chat_attachment_dirs("s")));
        assert!(only_a(storage.derivative_dirs("ai-chat-uploads")));
        assert_eq!(storage.online_pool_paths(), vec![root.join("a")]);

        std::fs::write(root.join("b").join(POOL_ID_FILE), &id_b).unwrap();
        *storage.health_checked.lock() = None;
        assert_eq!(storage.online_pool_paths(), vec![root.join("a"), root.join("b")]);
        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod fuse_wait_tests {
    /// The mount point and the directories made on the way to it are open to
    /// everyone; what was already there is not touched (SR-16).
    #[test]
    fn a_new_mount_point_is_reachable_by_everyone() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &std::path::Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o7777;
        let base = std::env::temp_dir().join(format!("rag-mount-point-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&base).unwrap();
        std::fs::set_permissions(&base, std::fs::Permissions::from_mode(0o750)).unwrap();

        let mount = base.join("srv").join("rag");
        super::create_mount_point(&mount).unwrap();
        assert_eq!(mode(&base.join("srv")), 0o755);
        assert_eq!(mode(&mount), 0o755);
        assert_eq!(mode(&base), 0o750, "an existing directory was changed");
        // Already there: nothing to do.
        super::create_mount_point(&mount).unwrap();
        std::fs::remove_dir_all(&base).unwrap();
    }

    /// A plain directory is not a FUSE mount: the wait gives up at its limit.
    #[test]
    fn a_plain_directory_is_not_taken_for_the_mount() {
        let started = std::time::Instant::now();
        assert!(!super::wait_for_fuse_mount(
            std::env::temp_dir().to_str().unwrap(),
            std::time::Duration::from_millis(300)
        ));
        assert!(started.elapsed() >= std::time::Duration::from_millis(300));
    }
}
