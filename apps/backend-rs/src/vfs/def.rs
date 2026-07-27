use std::{
    collections::{BTreeMap, HashMap, HashSet},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::SystemTime,
};

use crate::common::inode::{FileKind, Inode};
use crate::common::metadata::MetadataStore;
use fuser::FileAttr;

pub struct DirEntrySnapshot {
    pub name: String,
    pub ino: u64,
    pub kind: FileKind,
}

pub struct OpenedFile {
    pub ino: u64,
    pub file: Box<dyn crate::backend::BackendFile>,
}

pub struct OpenedDir {
    pub ino: u64,
    pub entries: Vec<DirEntrySnapshot>,
}

pub struct VirtualFS {
    pub metadata: Arc<crate::routing_metadata_store::RoutingMetadataStore>,
    pub metadata_path: PathBuf,
    pub open_files: Mutex<HashMap<u64, OpenedFile>>, // Key: fh
    pub open_dirs: Mutex<HashMap<u64, OpenedDir>>,   // Key: fh
    pub next_fh: u64,
    // Shared with the API server, which populates it from OIDC session claims.
    // Reading it live keeps FUSE/SMB admin bypass identical to the Web API.
    pub admin_uids: Arc<std::sync::RwLock<std::collections::HashSet<u32>>>,
    pub dedup_sender: std::sync::mpsc::Sender<u64>,
    pub dedup_stats: Arc<dyn crate::common::dedup::DedupStatsStore>,
    pub dedup_secure_verify: bool,
    pub task_queue: Option<Arc<crate::task_queue::TaskQueue>>,
    pub ai_processing_enabled: bool,
    pub event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
}

impl VirtualFS {
    pub fn new(
        metadata: Arc<crate::routing_metadata_store::RoutingMetadataStore>,
        metadata_path: PathBuf,
        admin_uids: Arc<std::sync::RwLock<std::collections::HashSet<u32>>>,
        dedup_stats: Arc<dyn crate::common::dedup::DedupStatsStore>,
        dedup_secure_verify: bool,
        task_queue: Option<Arc<crate::task_queue::TaskQueue>>,
        ai_processing_enabled: bool,
        event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    ) -> Self {
        let (tx, rx) = std::sync::mpsc::channel();
        let metadata_clone = metadata.clone();
        std::thread::spawn(move || {
            for ino in rx {
                let _ = metadata_clone.get_recursive_size(ino);
            }
        });

        Self {
            metadata,
            metadata_path,
            open_files: Mutex::new(HashMap::new()),
            open_dirs: Mutex::new(HashMap::new()),
            next_fh: 1,
            admin_uids,
            dedup_sender: tx,
            dedup_stats,
            dedup_secure_verify,
            task_queue,
            ai_processing_enabled,
            event_tx,
        }
    }

    pub fn save_metadata(&self) {
        let _ = self.metadata.save_metadata();
    }

    pub fn update_content_metadata(&self, ino: u64, size: Option<u64>) -> Result<(), i32> {
        let inode_arc = self
            .metadata
            .get_inode(ino)
            .map_err(|_| libc::EIO)?
            .ok_or(libc::ENOENT)?;
        let mut inode = (*inode_arc).clone();
        if let Some(size) = size {
            inode.size = size;
        }
        let now = SystemTime::now();
        inode.mtime = now;
        inode.ctime = now;
        self.metadata
            .save_inode(Arc::new(inode))
            .map_err(|_| libc::EIO)
    }

    pub fn log_action(&self, uid: u32, gid: u32, action: &str, path: &str, status: i32) {
        let entry = crate::common::audit::AuditEntry {
            id: None,
            timestamp: SystemTime::now(),
            uid,
            gid,
            action: action.to_string(),
            path: path.to_string(),
            status,
            detail: None,
        };
        let _ = self.metadata.log_audit(entry);
    }

    pub fn log_event(
        &self,
        action: &str,
        level: &str,
        ino: u64,
        uuid: Option<&str>,
        path: Option<&str>,
        message: &str,
    ) {
        crate::util::log_event(
            &*self.metadata,
            "FS",
            action,
            level,
            ino,
            uuid,
            path,
            message,
        );
    }

    pub fn log_error(&self, ino: u64, uuid: Option<&str>, path: Option<&str>, message: &str) {
        self.log_event("ERROR", "ERROR", ino, uuid, path, message);
    }

    pub fn file_attr(ino: u64, inode: &Inode) -> FileAttr {
        FileAttr {
            ino,
            size: inode.size,
            blocks: (inode.size + 511) / 512,
            atime: inode.atime,
            mtime: inode.mtime,
            ctime: inode.ctime,
            crtime: inode.crtime,
            kind: crate::util::file_kind_to_file_type(inode.kind.clone()),
            // VFS Cheeky Hack:
            // Report full logical permissions (0o777) to the kernel so VFS doesn't block requests.
            // We enforce actual permissions in the FUSE callbacks (open, write, etc.) via check_acl.
            // Preserve special bits (Sticky, SUID, SGID) which are in the upper bits (0o7000).
            perm: (inode.mode & 0o7000) as u16 | 0o777,
            nlink: inode.nlink,
            uid: inode.owner_uid,
            gid: inode.owner_gid,
            rdev: inode.rdev,
            flags: inode.flags,
            blksize: 512,
        }
    }

    pub fn new_inode(
        id: u64,
        name: String,
        file_uuid: Option<String>,
        kind: FileKind,
        parent_id: u64,
        size: u64,
        rdev: u32,
        owner_uid: u32,
        owner_gid: u32,
        mode: u32, // Raw mode from FUSE (includes bits like 0o755)
        umask: u32,
        inherit_acl_from_parent: Option<&crate::common::inode::Acl>,
        storage_mode: crate::common::inode::StorageMode,
    ) -> Inode {
        let now = SystemTime::now();
        // 12ビットすべてを保持しつつ、umask は下位9ビットにのみ適用
        let perm = (mode & 0o7777) & !umask;
        // ディレクトリの場合は 2、それ以外は 1
        let nlink = if kind == FileKind::Directory { 2 } else { 1 };

        let mut acl = crate::common::inode::Acl::default();

        // Initial ACL setup
        if let Some(parent_acl) = inherit_acl_from_parent {
            if parent_acl.inherit {
                // If parent has inherit flag, copy its entries and owner inheritance flag
                acl.entries = parent_acl.entries.clone();
                acl.inherit = true;
                acl.inherit_owner = parent_acl.inherit_owner;
            }
        }

        // Directory defaults to inheriting ACLs
        if kind == FileKind::Directory {
            acl.inherit = true;
        }

        Inode {
            id,
            parent_id,
            name,
            kind,
            owner_uid,
            owner_gid,
            mode: perm,
            acl,
            file_uuid,
            content_hash: None,
            size,
            atime: now,
            mtime: now,
            ctime: now,
            crtime: now,
            nlink,
            rdev,
            xattrs: HashMap::new(),
            flags: 0,
            inline_pattern: None,
            children: BTreeMap::new(),
            visible_users: std::collections::HashMap::new(),
            rich_metadata: None,
            storage_mode: Some(storage_mode),
        }
    }

    pub fn is_admin_uid(&self, uid: u32) -> bool {
        let in_session_set = self
            .admin_uids
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .contains(&uid);
        // Fall back to NSS group membership so admin works over SMB/FUSE
        // without requiring a prior Web login to populate the session set.
        in_session_set || crate::common::admin_groups::resolver().is_admin(uid)
    }

    /// Check if a node is visible to the user.
    pub fn is_visible(&self, inode: &Inode, uid: u32, _gid: u32) -> bool {
        {
            let admins = self
                .admin_uids
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if inode.is_visible(uid, &admins) {
                return true;
            }
        }
        crate::common::admin_groups::resolver().is_admin(uid)
    }

    pub fn check_acl(
        &self,
        inode: &Inode,
        uid: u32,
        required: crate::common::inode::Permission,
    ) -> bool {
        {
            let admins = self
                .admin_uids
                .read()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if inode.check_acl(uid, required, &admins) {
                return true;
            }
        }
        crate::common::admin_groups::resolver().is_admin(uid)
    }

    /// Calculate the set of users who can see a specific inode (directly).
    pub fn get_direct_visible_users(inode: &Inode) -> std::collections::HashSet<String> {
        let mut users = std::collections::HashSet::new();
        users.insert(inode.owner_uid.to_string());
        for (user, perms) in &inode.acl.entries {
            if perms.contains(&crate::common::inode::Permission::Read) {
                users.insert(user.clone());
            }
        }
        users
    }

    /// Helper to gather all users who should propagate visibility from a child
    pub fn get_all_visible_users_of_inode(inode: &Inode) -> std::collections::HashSet<String> {
        let mut users = Self::get_direct_visible_users(inode);
        // Also include users who can see the child because of *its* children (recursive)
        for (u, _) in &inode.visible_users {
            users.insert(u.clone());
        }
        users
    }

    /// Recursively update visibility up the tree.
    /// added_users: Users gaining visibility from a child.
    /// removed_users: Users losing visibility from a child.
    /// Returns: List of (ino, parent_ino) pairs where visibility transitioned (0 <-> 1).
    pub fn update_visibility_recursive(
        metadata: &dyn MetadataStore,
        start_parent_id: u64,
        added_users: std::collections::HashSet<String>,
        removed_users: std::collections::HashSet<String>,
    ) -> Vec<(u64, u64)> {
        if added_users.is_empty() && removed_users.is_empty() {
            return Vec::new();
        }

        let mut affected_inos = Vec::new();
        let mut curr_id = start_parent_id;
        let mut loop_detector = std::collections::HashSet::new();

        // We need to propagate changes up.
        // Current set of users to add/remove for the *next* iteration (parent)
        let mut pending_add = added_users;
        let mut pending_remove = removed_users;

        loop {
            if loop_detector.contains(&curr_id) {
                break;
            }
            loop_detector.insert(curr_id);

            if pending_add.is_empty() && pending_remove.is_empty() {
                break;
            }

            if let Ok(Some(inode_arc)) = metadata.get_inode(curr_id) {
                let mut inode = (*inode_arc).clone();
                let mut next_add = std::collections::HashSet::new();
                let mut next_remove = std::collections::HashSet::new();
                let mut changed = false;
                let mut visibility_transition = false;

                // Process Adds
                for u in &pending_add {
                    let count = inode.visible_users.entry(u.clone()).or_insert(0);
                    if *count == 0 {
                        // 0 -> 1 Transition: Visibility gained for this node
                        next_add.insert(u.clone());
                        visibility_transition = true;
                    }
                    *count += 1;
                    changed = true;
                }

                // Process Removes
                for u in &pending_remove {
                    if let std::collections::hash_map::Entry::Occupied(mut entry) =
                        inode.visible_users.entry(u.clone())
                    {
                        let count = entry.get_mut();
                        if *count > 0 {
                            *count -= 1;
                            changed = true;
                            if *count == 0 {
                                // 1 -> 0 Transition: Visibility lost for this node
                                entry.remove();
                                next_remove.insert(u.clone());
                                visibility_transition = true;
                            }
                        }
                    }
                }

                if changed {
                    let _ = metadata.save_inode(Arc::new(inode.clone()));
                    if visibility_transition {
                        affected_inos.push((inode.id, inode.parent_id));
                    }
                }

                // Prepare for next iteration
                pending_add = next_add;
                pending_remove = next_remove;

                let next_parent = inode.parent_id;
                if next_parent == curr_id {
                    break; // Root
                }
                curr_id = next_parent;
            } else {
                break;
            }
        }
        affected_inos
    }

    pub fn rebuild_visibility_cache(
        metadata: &dyn MetadataStore,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        println!("Rebuilding visibility cache...");
        metadata.clear_visibility_cache()?;

        let mut offset = 0;
        let limit = 100;
        loop {
            let inodes = metadata.list_inodes(limit, offset)?;
            if inodes.is_empty() {
                break;
            }

            for inode in inodes {
                let direct_users = Self::get_direct_visible_users(&inode);
                if !direct_users.is_empty() && inode.parent_id != 0 {
                    Self::update_visibility_recursive(
                        metadata,
                        inode.parent_id,
                        direct_users,
                        HashSet::new(),
                    );
                }
            }
            offset += limit;
        }
        println!("Visibility cache rebuild complete.");
        Ok(())
    }

    /// Convert an inline pattern virtual file to a real storage file.
    pub fn materialize_inline_file(&self, inode: &mut Inode) -> Result<(), i32> {
        self.metadata.materialize(inode.id).map_err(|_| libc::EIO)
    }

    pub fn increment_ref(&self, hash: &str, uuid: &str) {
        let _ = self
            .metadata
            .set_cas_uuid(hash.to_string(), uuid.to_string());
        let _ = self.metadata.increment_ref_count(uuid);
        self.save_metadata(); // CRITICAL: Must save immediately
    }

    pub fn decrement_ref(&self, hash: &str) -> u32 {
        if let Ok(Some(uuid)) = self.metadata.get_cas_uuid(hash) {
            match self.metadata.decrement_ref_count(&uuid) {
                Ok(count) => {
                    if count == 0 {
                        let _ = self.metadata.remove_cas_uuid(hash);
                    }
                    self.save_metadata(); // CRITICAL: Must save immediately
                    count as u32
                }
                Err(_) => 0,
            }
        } else {
            0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::inode::{Acl, Permission};
    use crate::storage::Storage;
    use std::collections::HashMap;
    use std::fs;
    use std::sync::Arc;

    struct NoOpDedupStatsStore;
    impl crate::common::dedup::DedupStatsStore for NoOpDedupStatsStore {
        fn record_dedup(
            &self,
            _bytes: u64,
            _path: &str,
            _event_type: &str,
        ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
            Ok(())
        }
        fn get_stats(&self) -> Result<(u64, u64, u64), Box<dyn std::error::Error + Send + Sync>> {
            Ok((0, 0, 0))
        }
        fn get_events(
            &self,
            _limit: usize,
        ) -> Result<Vec<crate::common::dedup::DedupEvent>, Box<dyn std::error::Error + Send + Sync>>
        {
            Ok(vec![])
        }
    }

    // Helper to create a dummy VirtualFS for tests
    fn create_test_vfs() -> VirtualFS {
        // Use a fixed temp path for testing
        let temp_path = std::env::temp_dir().join(format!("test_fs_{}", uuid::Uuid::new_v4()));
        let storage_path = temp_path.join("storage_data");
        let db_path = temp_path.join("metadata.db");

        // Ensure the storage directory exists
        fs::create_dir_all(&storage_path).expect("Failed to create storage_data dir");

        let metadata = Arc::new(
            crate::metadata_store_sqlite::SqliteMetadataStore::new(db_path.clone())
                .expect("Failed to create sqlite store"),
        );
        let storage = Storage::new_with_pools(vec![crate::common::config::StoragePool {
            path: storage_path.to_string_lossy().to_string(),
            group: "default".to_string(),
        }]);
        let backend = Arc::new(crate::object_storage_backend::ObjectStorageBackend::new(
            metadata, storage,
        ));
        let routing_store = Arc::new(crate::routing_metadata_store::RoutingMetadataStore::new(
            vec![("Default".to_string(), backend)],
        ));

        let dedup_stats = Arc::new(NoOpDedupStatsStore);
        let (event_tx, _) = tokio::sync::broadcast::channel(1);

        VirtualFS::new(
            routing_store,
            db_path,
            Arc::new(std::sync::RwLock::new(Default::default())),
            dedup_stats,
            false,
            None,
            false,
            event_tx,
        )
    }

    fn create_test_inode(uid: u32, acl_map: Option<HashMap<String, Vec<Permission>>>) -> Inode {
        let mut acl = Acl::default();
        if let Some(map) = acl_map {
            acl.entries = map;
        }

        Inode {
            id: 1,
            parent_id: 0,
            name: "test".to_string(),
            kind: crate::inode::FileKind::File,
            owner_uid: uid,
            owner_gid: uid,
            mode: 0o644,
            acl,
            file_uuid: None,
            content_hash: None,
            size: 0,
            atime: std::time::SystemTime::now(),
            mtime: std::time::SystemTime::now(),
            ctime: std::time::SystemTime::now(),
            crtime: std::time::SystemTime::now(),
            nlink: 1,
            rdev: 0,
            xattrs: HashMap::new(),
            flags: 0,
            inline_pattern: None,
            children: BTreeMap::new(),
            visible_users: std::collections::HashMap::new(),
            rich_metadata: None,
            storage_mode: Some(crate::common::inode::StorageMode::Object),
        }
    }

    #[test]
    fn test_is_visible_owner() {
        let vfs = create_test_vfs();
        let inode = create_test_inode(1000, None);

        assert!(vfs.is_visible(&inode, 1000, 1000));
    }

    #[test]
    fn test_is_visible_acl_read() {
        let vfs = create_test_vfs();
        let mut entries = HashMap::new();
        entries.insert("1001".to_string(), vec![Permission::Read]);
        let inode = create_test_inode(1000, Some(entries));

        assert!(vfs.is_visible(&inode, 1001, 1001)); // Has Read
        assert!(!vfs.is_visible(&inode, 1002, 1002)); // No Read
    }

    #[test]
    fn test_check_acl() {
        let vfs = create_test_vfs();
        let mut entries = HashMap::new();
        entries.insert("1001".to_string(), vec![Permission::Write]);
        let inode = create_test_inode(1000, Some(entries));

        // Owner has all implicit? Logic says Owner -> true.
        assert!(vfs.check_acl(&inode, 1000, Permission::Write));
        assert!(vfs.check_acl(&inode, 1000, Permission::Delete));

        // User 1001 has Write
        assert!(vfs.check_acl(&inode, 1001, Permission::Write));
        // User 1001 does NOT have Read or Delete
        assert!(!vfs.check_acl(&inode, 1001, Permission::Read));
        assert!(!vfs.check_acl(&inode, 1001, Permission::Delete));
    }

    #[test]
    fn test_acl_inheritance() {
        let mut parent_acl = Acl::default();
        parent_acl.inherit = true;
        parent_acl
            .entries
            .insert("1001".to_string(), vec![Permission::Read]);

        let child = VirtualFS::new_inode(
            2,
            "child".to_string(),
            None,
            crate::inode::FileKind::File,
            1,
            0,
            0,
            1000,
            1000,
            0o644,
            0,
            Some(&parent_acl),
            crate::inode::StorageMode::Object,
        );

        assert!(child.acl.inherit);
        assert!(child.acl.entries.contains_key("1001"));
        assert!(child
            .acl
            .entries
            .get("1001")
            .unwrap()
            .contains(&Permission::Read));
    }
    #[test]
    fn test_wildcard_acl() {
        let vfs = create_test_vfs();
        let mut entries = HashMap::new();
        entries.insert("*".to_string(), vec![Permission::Read]);
        let inode = create_test_inode(1000, Some(entries));

        // Random user 9999 should have read access due to wildcard
        assert!(vfs.is_visible(&inode, 9999, 9999));
        assert!(vfs.check_acl(&inode, 9999, Permission::Read));

        // But not Write/Delete
        assert!(!vfs.check_acl(&inode, 9999, Permission::Write));
    }

    #[test]
    fn test_acl_inheritance_wildcard() {
        let mut parent_acl = Acl::default();
        parent_acl.inherit = true;
        parent_acl
            .entries
            .insert("*".to_string(), vec![Permission::Read, Permission::Write]);

        let child = VirtualFS::new_inode(
            3,
            "child_public".to_string(),
            None,
            crate::inode::FileKind::File,
            1, // parent
            0,
            0,
            1000,
            1000,
            0o644,
            0,
            Some(&parent_acl),
            crate::inode::StorageMode::Object,
        );

        // Child should have *:[Read, Write]
        assert!(child.acl.entries.contains_key("*"));
        let perms = child.acl.entries.get("*").unwrap();
        assert!(perms.contains(&Permission::Read));
        assert!(perms.contains(&Permission::Write));
    }

    #[test]
    fn test_recursive_visibility_propagation() {
        let temp_dir = std::env::temp_dir().join(format!("test_vfs_prop_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&temp_dir).unwrap();
        let metadata_path = temp_dir.join("metadata.json");
        let storage_path = temp_dir.join("storage");
        fs::create_dir_all(&storage_path).unwrap();

        let store = Arc::new(
            crate::metadata_store_sqlite::SqliteMetadataStore::new(metadata_path.clone())
                .expect("Failed to create sqlite store"),
        );

        // Root (1) -> A (2) -> B (3) -> C (4)
        // User 1001 only has read access to C.

        // Create C (File) with Read perm for 1001
        let mut acl_c = Acl::default();
        acl_c
            .entries
            .insert("1001".to_string(), vec![Permission::Read]);

        let mut c = VirtualFS::new_inode(
            4,
            "C".to_string(),
            None,
            crate::inode::FileKind::File,
            3,
            0,
            0,
            1000,
            1000,
            0o644,
            0,
            None,
            crate::inode::StorageMode::Object,
        );
        c.acl = acl_c;

        // Create B (Dir)
        let b = VirtualFS::new_inode(
            3,
            "B".to_string(),
            None,
            crate::inode::FileKind::Directory,
            2,
            0,
            0,
            1000,
            1000,
            0o755,
            0,
            None,
            crate::inode::StorageMode::Object,
        );

        // Create A (Dir)
        let a = VirtualFS::new_inode(
            2,
            "A".to_string(),
            None,
            crate::inode::FileKind::Directory,
            1,
            0,
            0,
            1000,
            1000,
            0o755,
            0,
            None,
            crate::inode::StorageMode::Object,
        );

        // Insert into store
        let _ = store.save_inode(Arc::new(c));
        let _ = store.save_inode(Arc::new(b));
        let _ = store.save_inode(Arc::new(a));

        // Setup hierarchy
        if let Ok(Some(p_arc)) = store.get_inode(3) {
            let mut p = (*p_arc).clone();
            p.children.insert("C".to_string(), 4);
            let _ = store.save_inode(Arc::new(p));
        }
        if let Ok(Some(p_arc)) = store.get_inode(2) {
            let mut p = (*p_arc).clone();
            p.children.insert("B".to_string(), 3);
            let _ = store.save_inode(Arc::new(p));
        }
        if let Ok(Some(p_arc)) = store.get_inode(1) {
            let mut p = (*p_arc).clone();
            p.children.insert("A".to_string(), 2);
            let _ = store.save_inode(Arc::new(p));
        }

        // Propagate from C -> B (Add 1001)
        let c_inode = store.get_inode(4).unwrap().unwrap();
        let visible_in_c = VirtualFS::get_all_visible_users_of_inode(&c_inode);
        println!("DEBUG: visible_in_c: {:?}", visible_in_c);

        VirtualFS::update_visibility_recursive(
            &*store,
            3,
            visible_in_c.clone(),
            std::collections::HashSet::new(),
        );

        // Propagate from B -> A (Add 1001 via B)
        // In a real scenario, this happens recursively. But here we manually trigger or expect
        // `update_visibility_recursive` to handle it?
        // Wait, `update_visibility_recursive` loops up to root. So calling it on 3 (B) should update B, then A, then 1.
        // So checking A directly should work.

        // Update: My implementation loops up parenting chain.
        // So calling on parent of C (which is B=3) should update B, then A(2), then Root(1).

        // Verify B has 1001
        let b_final = store.get_inode(3).unwrap().unwrap();
        println!("DEBUG: b_final.visible_users: {:?}", b_final.visible_users);
        assert!(b_final.visible_users.contains_key("1001"), "B missing 1001");
        assert_eq!(*b_final.visible_users.get("1001").unwrap(), 1);

        // Verify A has 1001
        let a_final = store.get_inode(2).unwrap().unwrap();
        assert!(a_final.visible_users.contains_key("1001"), "A missing 1001");
        assert_eq!(*a_final.visible_users.get("1001").unwrap(), 1);

        // Test Revocation
        // Remove 1001 from C effectively (simulated by passing removed_users)
        VirtualFS::update_visibility_recursive(
            &*store,
            3,
            std::collections::HashSet::new(),
            visible_in_c,
        );

        let b_revoked = store.get_inode(3).unwrap().unwrap();
        assert!(!b_revoked.visible_users.contains_key("1001"));

        let a_revoked = store.get_inode(2).unwrap().unwrap();
        assert!(!a_revoked.visible_users.contains_key("1001"));

        // Test Multi-Child RefCount
        // Add another child C2 to B with implicit visibility for 1001
        // Manually increment B's count to simulate C2 adding visibility
        let mut users = std::collections::HashSet::new();
        users.insert("1001".to_string());
        VirtualFS::update_visibility_recursive(
            &*store,
            3,
            users.clone(),
            std::collections::HashSet::new(),
        ); // C1
        VirtualFS::update_visibility_recursive(
            &*store,
            3,
            users.clone(),
            std::collections::HashSet::new(),
        ); // C2

        let b_multi = store.get_inode(3).unwrap().unwrap();
        assert_eq!(*b_multi.visible_users.get("1001").unwrap(), 2);

        // Remove one
        VirtualFS::update_visibility_recursive(
            &*store,
            3,
            std::collections::HashSet::new(),
            users.clone(),
        );
        let b_still_vis = store.get_inode(3).unwrap().unwrap();
        assert_eq!(*b_still_vis.visible_users.get("1001").unwrap(), 1);
        assert!(b_still_vis.visible_users.contains_key("1001"));

        // Setup VFS for check methods
        let dedup_stats = Arc::new(NoOpDedupStatsStore);
        let (event_tx, _) = tokio::sync::broadcast::channel(1);
        let backend = Arc::new(crate::object_storage_backend::ObjectStorageBackend::new(
            store.clone(),
            Storage::new_with_pools(vec![crate::common::config::StoragePool {
                path: storage_path.to_string_lossy().to_string(),
                group: "default".to_string(),
            }]),
        ));
        let routing_store = Arc::new(crate::routing_metadata_store::RoutingMetadataStore::new(
            vec![("Default".to_string(), backend)],
        ));
        let vfs = VirtualFS::new(
            routing_store,
            metadata_path,
            Arc::new(std::sync::RwLock::new(Default::default())),
            dedup_stats,
            false,
            None,
            false,
            event_tx,
        );

        let a_ref = store.get_inode(2).unwrap().unwrap();

        // Check 1001 can see A (since we left specific visibility on)
        assert!(vfs.is_visible(&a_ref, 1001, 1001));

        // Check 1001 cannot Write A
        assert!(!vfs.check_acl(&a_ref, 1001, Permission::Write));
    }
}
