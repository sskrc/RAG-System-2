//! The native store's pools, as the rest of the server uses them
//! (architecture-review-pools-2026-10-17.md, AR-18): where a blob goes and
//! is read from, where what is made of a file goes ([`PoolArea`]), what the
//! disks hold, and the benchmarks' numbers. Which pools there are and which
//! are there right now is [`PoolSet`]'s; the numbers are [`Benchmarks`]'.

pub mod area;
pub mod benchmarks;
pub mod drive;
pub mod durable;
pub mod file;
pub mod local_dir;
pub mod local_read;
pub mod native;
pub mod pools;
pub mod sources;
#[cfg(test)]
pub(crate) mod test_drive;
pub mod tree;

use crate::common::config::StoragePool;
pub use area::{PoolArea, SQUARE_THUMBNAIL_SUFFIX};
pub use benchmarks::{Benchmarks, PerformanceStats};
pub use pools::PoolSet;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::ffi::CString;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Debug, Clone)]
struct CachedStats {
    total: u64,
    free: u64,
    avail: u64,
    timestamp: Instant,
}

/// The directory in each pool of blobs whose copy there is newer than the
/// other mirrors' (PA-31).
const PENDING_DIR: &str = ".mirror-pending";

#[derive(Debug, Clone)]
pub struct Storage {
    pools: Arc<PoolSet>,
    stats_cache: Arc<Mutex<HashMap<String, CachedStats>>>,
    ttl: Duration,
    benchmarks: Arc<Benchmarks>,
}

impl Storage {
    #[cfg(test)]
    pub fn empty() -> Self {
        Self::with_pools(Vec::new())
    }

    fn with_pools(pools: Vec<StoragePool>) -> Self {
        Self {
            pools: Arc::new(PoolSet::new(pools)),
            stats_cache: Arc::new(Mutex::new(HashMap::new())),
            ttl: Duration::from_secs(5),
            benchmarks: Arc::new(Benchmarks::default()),
        }
    }

    pub fn new_with_pools(pools: Vec<StoragePool>) -> Self {
        for pool in &pools {
            if let Err(e) = std::fs::create_dir_all(&pool.path) {
                tracing::error!(path = pool.path, error = %e, "failed to create storage dir");
            }
        }
        Self::with_pools(pools)
    }

    #[cfg(test)]
    pub fn pools(&self) -> &PoolSet {
        &self.pools
    }

    /// Runs the pool benchmark in the background. Called once the pools'
    /// identities are known, so a pool that is not mounted gets no 512 MB
    /// test file on the disk underneath it (PA-98).
    pub fn start_benchmarks(&self) {
        // Not under `cargo test`: the benchmark writes a 512 MB file into every
        // pool, and a unit test's pool is a throwaway directory under /tmp. The
        // thread outlives the test, so the file was usually still there (and
        // still growing) when the process exited.
        #[cfg(not(test))]
        {
            let (benchmarks, pools) = (self.benchmarks.clone(), self.pools.clone());
            std::thread::spawn(move || benchmarks.run_pools(&pools));
        }
    }

    /// The roots of the pools in use, in read order. Everything this
    /// process writes into a pool on its own (chat attachments, staged chat
    /// uploads, edit backups, derivative sweeps) goes through here: a pool
    /// that is not mounted is the empty mount point on the disk below, and a
    /// write there lands on the root filesystem (PA-98).
    pub fn online_pool_paths(&self) -> Vec<PathBuf> {
        self.pools.online_paths()
    }

    /// [`PoolSet::adopt_identities`].
    pub fn adopt_pool_identities(&self, system: &crate::stores::system_store::SystemStore) {
        self.pools.adopt_identities(system);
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
        self.pools.online()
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
        for pool in self.pools.all() {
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
    /// (its identity file).
    pub fn is_pool_present(&self, blob_path: &Path) -> bool {
        blob_path.parent().and_then(Path::to_str).is_some_and(|pool| self.pools.is_present(pool))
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
        let pools = self.pools.online();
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
        let pools = self.pools.online();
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
        let pools = self.pools.online();
        let mut paths = Vec::new();
        for p in pools.iter() {
            let path = Self::path_in_pool(&p.path, uuid);
            if path.exists() {
                paths.push(path);
            }
        }
        paths
    }

    /// The pools that hold `uuid`'s blob.
    fn pools_with_blob(&self, uuid: &str) -> Vec<PathBuf> {
        self.pools
            .online()
            .iter()
            .filter(|pool| Self::path_in_pool(&pool.path, uuid).exists())
            .map(|pool| PathBuf::from(&pool.path))
            .collect()
    }

    /// The pools what is made of `uuid` goes in: the ones holding its blob,
    /// or, for a file whose content is not in the pools (a file of a host
    /// folder's or a Drive's mount), the first pool in use. Such a file had
    /// no place for its thumbnails at all, and its previews went to a
    /// directory beside the pools.
    fn derivative_pools(&self, uuid: &str) -> Vec<PathBuf> {
        let with_blob = self.pools_with_blob(uuid);
        if !with_blob.is_empty() {
            return with_blob;
        }
        self.pools.online_paths().into_iter().take(1).collect()
    }

    /// Where `uuid`'s things of `area` go: one name of the area in each of
    /// its derivative pools.
    fn derivative_paths(&self, area: PoolArea, uuid: &str, name: &str) -> Vec<PathBuf> {
        self.derivative_pools(uuid).into_iter().map(|pool| pool.join(area.dir()).join(name)).collect()
    }

    /// The lists' and grids' square thumbnail of `uuid`, in each place it may be
    /// (thumbnail-square-faces-2026-11-24.md).
    pub fn get_thumbnail_paths(&self, uuid: &str) -> Vec<PathBuf> {
        self.derivative_paths(PoolArea::Thumbnail, uuid, &format!("{uuid}.{SQUARE_THUMBNAIL_SUFFIX}"))
    }

    /// The whole picture of `uuid` in the thumbnail's box: what a viewer shows in
    /// place of a file the browser cannot draw, and a video's poster. The name the
    /// thumbnail had before it was square, so the ones made then are these.
    pub fn get_whole_thumbnail_paths(&self, uuid: &str) -> Vec<PathBuf> {
        self.derivative_paths(PoolArea::Thumbnail, uuid, &format!("{uuid}.webp"))
    }

    /// The photo viewer's preview of `uuid` in `extension`.
    pub fn get_photo_preview_paths(&self, uuid: &str, extension: &str) -> Vec<PathBuf> {
        self.derivative_paths(PoolArea::PhotoPreview, uuid, &format!("{uuid}.{}", extension.trim_start_matches('.')))
    }

    /// The full-resolution PNG of the HEIC photo `uuid`.
    pub fn get_photo_heic_high_quality_paths(&self, uuid: &str) -> Vec<PathBuf> {
        self.derivative_paths(PoolArea::HeicHq, uuid, &format!("{uuid}.png"))
    }

    /// The crop of face `face_id` of the photo `uuid`.
    pub fn get_photo_face_thumbnail_paths(&self, uuid: &str, face_id: i64) -> Vec<PathBuf> {
        self.derivative_paths(PoolArea::FaceCrops, uuid, &format!("{uuid}/{face_id}.webp"))
    }

    /// The storyboard of the video `uuid` in `extension` (one of
    /// [`area::STORYBOARD_EXTENSIONS`]).
    pub fn get_storyboard_paths(&self, uuid: &str, extension: &str) -> Vec<PathBuf> {
        self.derivative_paths(PoolArea::Storyboard, uuid, &format!("{uuid}.{extension}"))
    }

    /// Every pool in use's directory of `area`, in read order.
    pub fn area_dirs(&self, area: PoolArea) -> Vec<PathBuf> {
        self.pools.online_paths().into_iter().map(|pool| pool.join(area.dir())).collect()
    }

    /// Everything of the file `uuid` the area holds, in every pool in use,
    /// whether the blob is still there or not (to remove it).
    pub fn paths_everywhere(&self, area: PoolArea, uuid: &str) -> Vec<PathBuf> {
        let names = area.names_of(uuid);
        self.pools.online_paths().into_iter().flat_map(|pool| names.iter().map(move |name| pool.join(name))).collect()
    }

    /// The directory of `uuid`'s face crops in every pool in use, whether or
    /// not the file itself is still there: a deleted photo's crops are looked
    /// for after its blob is gone (PA-121).
    pub fn photo_face_thumbnail_dirs(&self, uuid: &str) -> Vec<PathBuf> {
        self.paths_everywhere(PoolArea::FaceCrops, uuid)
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

    /// Where an AI chat attachment's bytes live, in every pool in use.
    ///
    /// The metadata database holds only the row: this database is the whole
    /// VFS's metadata, and a 12 MB image per chat message would be paid for
    /// by every reader of it (ai-chat-session-storage-2026-09-23.md). The
    /// name carries no extension: the row's `mime` is what the download
    /// endpoint serves it as.
    pub fn ai_chat_attachment_paths(&self, session_id: &str, attachment_id: &str) -> Vec<PathBuf> {
        self.area_dirs(PoolArea::ChatAttachments).into_iter().map(|dir| dir.join(session_id).join(attachment_id)).collect()
    }

    /// Every pool in use's directory for one session's attachments, for
    /// cleanup.
    pub fn ai_chat_attachment_dirs(&self, session_id: &str) -> Vec<PathBuf> {
        self.area_dirs(PoolArea::ChatAttachments).into_iter().map(|dir| dir.join(session_id)).collect()
    }

    /// Whether any pool group has two or more pools, i.e. whether there is
    /// anything for the mirror sync / sweep to do. With a single pool the
    /// sweep used to walk every blob (a stat per pool per blob, a writer
    /// transaction per page) and find nothing to copy, forever
    /// (efficiency-fixes-2026-09-19.md 段 4).
    pub fn has_mirror_groups(&self) -> bool {
        let pools = self.pools.online();
        let mut per_group = std::collections::HashMap::<&str, usize>::new();
        for pool in pools.iter() {
            *per_group.entry(pool.group.as_str()).or_insert(0) += 1;
        }
        per_group.values().any(|count| *count >= 2)
    }

    /// Where `uuid`'s blob should be: every pool of each group that holds it
    /// (a rebuild stays within those groups).
    pub fn get_mirrors_for_uuid(&self, uuid: &str) -> Vec<PathBuf> {
        let pools = self.pools.online();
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

    /// Delete the blob `uuid` from every pool, and everything made of it
    /// there ([`PoolArea::OF_A_FILE`]): thumbnails with their markers,
    /// previews, HEIC copies, face crops.
    pub fn delete_physical_file(&self, uuid: &str) {
        for path in self.get_existing_paths(uuid) {
            let _ = std::fs::remove_file(path);
        }
        self.remove_derivatives(uuid);
    }

    /// Everything made of `uuid` in the pools in use, the blob left alone.
    pub fn remove_derivatives(&self, uuid: &str) {
        for area in PoolArea::OF_A_FILE.into_iter().filter(|area| *area != PoolArea::Blob) {
            for path in self.paths_everywhere(area, uuid) {
                match area {
                    PoolArea::FaceCrops => {
                        let _ = std::fs::remove_dir_all(&path);
                    }
                    _ => {
                        let _ = std::fs::remove_file(crate::common::thumbnail::heic_primary_cache_marker_path(&path));
                        let _ = std::fs::remove_file(crate::common::thumbnail::thumbnail_negative_marker_path(&path));
                        let _ = std::fs::remove_file(&path);
                    }
                }
            }
        }
    }

    /// Each pool's size, space and measured speed, and its place in the order
    /// they are read, for `/system/stats`. Of an offline pool only that it is:
    /// its directory is the empty mount point on the disk below, and what that
    /// disk holds was shown as the pool's (feature-gaps-2026-12-28.md 58).
    pub fn get_pool_stats(&self) -> Vec<PoolStats> {
        let online = self.pools.online();
        self.pools
            .all()
            .iter()
            .map(|p| {
                let Some(read_rank) = online.iter().position(|pool| pool.path == p.path) else {
                    return PoolStats {
                        path: p.path.clone(),
                        group: p.group.clone(),
                        offline: true,
                        read_rank: None,
                        total_bytes: 0,
                        available_bytes: 0,
                        used_bytes: 0,
                        performance: None,
                    };
                };
                let stats = self.get_cached_stats(&p.path);
                PoolStats {
                    path: p.path.clone(),
                    group: p.group.clone(),
                    offline: false,
                    read_rank: Some(read_rank as u32),
                    total_bytes: stats.total,
                    available_bytes: stats.avail,
                    used_bytes: stats.total.saturating_sub(stats.avail),
                    performance: self.benchmarks.pool(&p.path),
                }
            })
            .collect()
    }

    // statvfs's fields are u64 on 64-bit Linux and narrower on other targets.
    #[allow(clippy::unnecessary_cast)]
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

        for p in self.pools.all() {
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
}

/// Whether `mountpoint` is a FUSE mount, polling until `limit` passes.
// `f_type` is i64 on 64-bit Linux and narrower on other targets.
#[allow(clippy::unnecessary_cast)]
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
            .map(|name| StoragePool { path: root.join(name).to_string_lossy().into_owned(), group: (*name).to_string() })
            .collect()
    }

    /// A pool whose disk is not mounted gets none of the files this process
    /// writes on its own, and comes back when the disk does.
    #[test]
    fn nothing_is_written_to_an_offline_pool_and_it_returns_with_its_disk() {
        let root = std::env::temp_dir().join(format!("rag-pools-{}", uuid::Uuid::new_v4()));
        let storage = Storage::new_with_pools(pools(&root, &["a", "b"]));
        let system = crate::stores::system_store::SystemStore::new(Arc::new(crate::stores::db::Database::open_temp().unwrap())).unwrap();
        storage.adopt_pool_identities(&system);
        // b's disk goes away: its directory loses the identity file.
        let id_b = std::fs::read(root.join("b").join(pools::POOL_ID_FILE)).unwrap();
        std::fs::remove_file(root.join("b").join(pools::POOL_ID_FILE)).unwrap();
        storage.pools().recheck();

        let only_a = |paths: Vec<PathBuf>| paths.iter().all(|path| path.starts_with(root.join("a")));
        assert!(only_a(storage.ai_chat_attachment_paths("s", "att")));
        assert!(only_a(storage.ai_chat_attachment_dirs("s")));
        assert!(only_a(storage.area_dirs(PoolArea::ChatUploads)));
        assert_eq!(storage.online_pool_paths(), vec![root.join("a")]);
        // What the dashboard is told: nothing of the disk under b's mount point.
        let told = |storage: &Storage| storage.get_pool_stats().iter().map(|pool| (pool.offline, pool.read_rank, pool.total_bytes > 0)).collect::<Vec<_>>();
        assert_eq!(told(&storage), [(false, Some(0), true), (true, None, false)]);

        std::fs::write(root.join("b").join(pools::POOL_ID_FILE), id_b).unwrap();
        storage.pools().recheck();
        assert_eq!(storage.online_pool_paths(), vec![root.join("a"), root.join("b")]);
        // The order they are read in, not the settings'.
        storage.pools().set_read_order(&[root.join("b").to_string_lossy().into_owned()]);
        assert_eq!(told(&storage), [(false, Some(1), true), (false, Some(0), true)]);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// What is made of a file whose content is not in the pools (a host
    /// folder's, a Drive's) goes to the first pool in use; what is made of a
    /// blob goes beside it. Removing the file removes every kind of it.
    #[test]
    fn derivatives_have_a_place_and_go_with_their_file() {
        let root = std::env::temp_dir().join(format!("rag-areas-{}", uuid::Uuid::new_v4()));
        let storage = Storage::new_with_pools(pools(&root, &["a", "b"]));
        assert_eq!(storage.get_thumbnail_paths("outside"), vec![root.join("a/thumbnails/outside.square.webp")]);
        assert_eq!(storage.get_whole_thumbnail_paths("outside"), vec![root.join("a/thumbnails/outside.webp")]);
        std::fs::write(root.join("b").join("inside"), b"blob").unwrap();
        assert_eq!(storage.get_photo_preview_paths("inside", "webp"), vec![root.join("b/photo-previews/inside.webp")]);

        for path in [
            storage.get_thumbnail_paths("inside").remove(0),
            storage.get_whole_thumbnail_paths("inside").remove(0),
            storage.get_photo_preview_paths("inside", "webm").remove(0),
            storage.get_photo_heic_high_quality_paths("inside").remove(0),
            storage.get_photo_face_thumbnail_paths("inside", 3).remove(0),
            storage.get_storyboard_paths("inside", "jpg").remove(0),
            storage.get_storyboard_paths("inside", "json").remove(0),
        ] {
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, b"x").unwrap();
        }
        storage.delete_physical_file("inside");
        for area in PoolArea::OF_A_FILE {
            assert!(storage.paths_everywhere(area, "inside").iter().all(|path| !path.exists()), "{area:?}");
        }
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

/// One storage pool as `/system/stats` reports it.
#[derive(Debug, Clone, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PoolStats {
    pub path: String,
    /// The pools of a group hold the same files (mirrors).
    pub group: String,
    /// Its disk is not there, or another one is in its place: it is neither
    /// read nor written, and the sizes are 0.
    pub offline: bool,
    /// Its place in the order the pools in use are read, 0 first; `None` when
    /// it is offline.
    pub read_rank: Option<u32>,
    pub total_bytes: u64,
    pub available_bytes: u64,
    pub used_bytes: u64,
    /// The last measure of the pool, when it was measured.
    pub performance: Option<PerformanceStats>,
}
