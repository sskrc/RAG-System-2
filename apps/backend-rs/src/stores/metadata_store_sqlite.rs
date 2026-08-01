use crate::common::inode::{Acl, FileKind, Inode};
use crate::common::metadata::MetadataStore;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub struct SqliteMetadataStore {
    conn: Mutex<Connection>,
}

impl SqliteMetadataStore {
    pub fn new(path: PathBuf) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        let conn = Connection::open(&path)?;

        // Optimizations
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA cache_size = -2000;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )?;

        // Initialize tables
        conn.execute_batch(
            r#"
            -- 1. Inode Metadata (Core)
            CREATE TABLE IF NOT EXISTS inodes (
                id INTEGER PRIMARY KEY,
                kind INTEGER NOT NULL,
                mode INTEGER NOT NULL,
                uid INTEGER NOT NULL,
                gid INTEGER NOT NULL,
                size INTEGER NOT NULL,
                atime INTEGER NOT NULL,
                mtime INTEGER NOT NULL,
                ctime INTEGER NOT NULL,
                crtime INTEGER NOT NULL,
                nlink INTEGER NOT NULL DEFAULT 1,
                inline_data BLOB,
                parent_id INTEGER NOT NULL DEFAULT 0,
                name TEXT NOT NULL DEFAULT '',
                file_uuid TEXT,
                content_hash TEXT,
                acl_inherit BOOLEAN NOT NULL DEFAULT 0,
                acl_inherit_owner BOOLEAN NOT NULL DEFAULT 0,
                rich_metadata TEXT
            );

            -- 2. Directory Hierarchy
            CREATE TABLE IF NOT EXISTS dir_entries (
                parent_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                child_id INTEGER NOT NULL,
                file_type INTEGER NOT NULL,
                PRIMARY KEY (parent_id, name),
                FOREIGN KEY (parent_id) REFERENCES inodes(id) ON DELETE CASCADE,
                FOREIGN KEY (child_id) REFERENCES inodes(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_child_id ON dir_entries(child_id);

            -- 3. Access Control Lists
            CREATE TABLE IF NOT EXISTS acls (
                inode_id INTEGER NOT NULL,
                principal TEXT NOT NULL,
                permission TEXT NOT NULL,
                allow BOOLEAN NOT NULL DEFAULT 1,
                PRIMARY KEY (inode_id, principal, permission),
                FOREIGN KEY (inode_id) REFERENCES inodes(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_acl_principal ON acls(principal, permission);

            -- 4. CAS / Deduplication
            CREATE TABLE IF NOT EXISTS cas_blocks (
                hash TEXT PRIMARY KEY,
                storage_uuid TEXT NOT NULL UNIQUE,
                ref_count INTEGER NOT NULL DEFAULT 0,
                compressed_algo TEXT,
                original_size INTEGER NOT NULL
            );

            -- 5. Extended Attributes
            CREATE TABLE IF NOT EXISTS xattrs (
                inode_id INTEGER NOT NULL,
                name TEXT NOT NULL,
                value BLOB,
                PRIMARY KEY (inode_id, name),
                FOREIGN KEY (inode_id) REFERENCES inodes(id) ON DELETE CASCADE
            );
            
            -- 6. Statistics / Sequences
            CREATE TABLE IF NOT EXISTS system_stats (
                key TEXT PRIMARY KEY,
                value_int INTEGER
            );

            -- 7. System Parameters (String)
            CREATE TABLE IF NOT EXISTS system_params (
                key TEXT PRIMARY KEY,
                value TEXT
            );

            -- 8. Visibility Cache (Counts)
            CREATE TABLE IF NOT EXISTS visibility_cache (
                inode_id INTEGER NOT NULL,
                principal TEXT NOT NULL,
                count INTEGER NOT NULL,
                PRIMARY KEY (inode_id, principal),
                FOREIGN KEY (inode_id) REFERENCES inodes(id) ON DELETE CASCADE
            );

            -- 8. Audit Logs
            CREATE TABLE IF NOT EXISTS audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                timestamp INTEGER NOT NULL,
                uid INTEGER NOT NULL,
                gid INTEGER NOT NULL,
                action TEXT NOT NULL,
                path TEXT NOT NULL,
                status INTEGER NOT NULL,
                detail TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp DESC);

            -- 9. URL Shares
            CREATE TABLE IF NOT EXISTS shares (
                token TEXT PRIMARY KEY,
                inode_id INTEGER NOT NULL,
                password_hash TEXT,
                expires_at INTEGER,
                created_at INTEGER NOT NULL,
                created_by INTEGER NOT NULL,
                allow_write INTEGER NOT NULL DEFAULT 0,
                allow_photo_mode INTEGER NOT NULL DEFAULT 0,
                photo_album_id INTEGER,
                FOREIGN KEY (inode_id) REFERENCES inodes(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_shares_inode ON shares(inode_id);

            -- 10. Web Publishing
            CREATE TABLE IF NOT EXISTS published_pages (
                slug TEXT PRIMARY KEY,
                inode_id INTEGER NOT NULL,
                is_dir INTEGER NOT NULL,
                owner_uid INTEGER NOT NULL DEFAULT 0,
                password_hash TEXT NULL,
                expires_at INTEGER NULL,
                created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
                FOREIGN KEY (inode_id) REFERENCES inodes(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_published_inode ON published_pages(inode_id);
            "#,
        )?;

        // Migration: Add columns if they don't exist
        let _ = conn.execute(
            "ALTER TABLE inodes ADD COLUMN acl_inherit BOOLEAN NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE inodes ADD COLUMN acl_inherit_owner BOOLEAN NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute("ALTER TABLE inodes ADD COLUMN rich_metadata TEXT", []);
        let _ = conn.execute(
            "ALTER TABLE shares ADD COLUMN allow_write INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute(
            "ALTER TABLE shares ADD COLUMN allow_photo_mode INTEGER NOT NULL DEFAULT 0",
            [],
        );
        let _ = conn.execute("ALTER TABLE shares ADD COLUMN photo_album_id INTEGER", []);
        let _ = conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_shares_photo_album ON shares(photo_album_id)",
            [],
        );

        let store = Self {
            conn: Mutex::new(conn),
        };

        // Ensure Root Inode (1) exists
        if let Ok(None) = store.get_inode(1) {
            let now = SystemTime::now();
            let mut root = Inode {
                id: 1,
                parent_id: 0,
                name: ".".to_string(),
                kind: FileKind::Directory,
                owner_uid: 0,
                owner_gid: 0,
                mode: 0o755,
                acl: crate::common::inode::Acl::default(),
                file_uuid: None,
                content_hash: None,
                size: 0,
                atime: now,
                mtime: now,
                ctime: now,
                crtime: now,
                nlink: 2,
                rdev: 0,
                xattrs: std::collections::HashMap::new(),
                flags: 0,
                inline_pattern: None,
                children: BTreeMap::new(),
                visible_users: std::collections::HashMap::new(),
                rich_metadata: None,
                storage_mode: Some(crate::common::inode::StorageMode::Object),
            };
            // Add Guest Read permission to root by default
            root.acl.entries.insert(
                "*".to_string(),
                vec![
                    crate::common::inode::Permission::Read,
                    crate::common::inode::Permission::Execute,
                ],
            );

            let _ = store.save_inode(Arc::new(root));
            let _ = store.set_next_inode(2);
        }

        Ok(store)
    }

    fn kind_to_int(kind: &FileKind) -> i32 {
        match kind {
            FileKind::File => 0,
            FileKind::Directory => 1,
            FileKind::Symlink => 2,
            FileKind::NamedPipe => 3,
            FileKind::Socket => 4,
            FileKind::BlockDevice => 5,
            FileKind::CharDevice => 6,
        }
    }

    fn int_to_kind(i: i32) -> FileKind {
        match i {
            0 => FileKind::File,
            1 => FileKind::Directory,
            2 => FileKind::Symlink,
            3 => FileKind::NamedPipe,
            4 => FileKind::Socket,
            5 => FileKind::BlockDevice,
            6 => FileKind::CharDevice,
            _ => FileKind::File, // Fallback
        }
    }

    fn time_to_int(t: SystemTime) -> i64 {
        t.duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos() as i64
    }

    fn int_to_time(i: i64) -> SystemTime {
        UNIX_EPOCH + std::time::Duration::from_nanos(i as u64)
    }

    pub fn set_next_inode(
        &self,
        next: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO system_stats (key, value_int) VALUES ('next_inode', ?)",
            params![next],
        )?;
        Ok(())
    }

    pub fn set_ref_count(
        &self,
        uuid: &str,
        count: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "UPDATE cas_blocks SET ref_count = ? WHERE storage_uuid = ?",
            params![count, uuid],
        )?;
        Ok(())
    }
}

use tracing::instrument;

impl MetadataStore for SqliteMetadataStore {
    #[instrument(skip(self))]
    fn get_inode(
        &self,
        ino: u64,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();

        let mut stmt = conn.prepare(
            "SELECT id, kind, mode, uid, gid, size, atime, mtime, ctime, crtime, nlink, 
            inline_data, parent_id, name, file_uuid, content_hash, acl_inherit, acl_inherit_owner, rich_metadata
            FROM inodes WHERE id = ?1",
        )?;

        let inode_row = stmt
            .query_row(params![ino], |row| {
                let id: u64 = row.get(0)?;
                let kind_int: i32 = row.get(1)?;
                let mode: u32 = row.get(2)?;
                let uid: u32 = row.get(3)?;
                let gid: u32 = row.get(4)?;
                let size: u64 = row.get(5)?;
                let atime: i64 = row.get(6)?;
                let mtime: i64 = row.get(7)?;
                let ctime: i64 = row.get(8)?;
                let crtime: i64 = row.get(9)?;
                let nlink: u32 = row.get(10)?;
                let inline_data: Option<Vec<u8>> = row.get(11)?;
                let parent_id: u64 = row.get(12)?;
                let name: String = row.get(13)?;
                let file_uuid: Option<String> = row.get(14)?;
                let content_hash: Option<String> = row.get(15)?;
                let acl_inherit: bool = row.get(16)?;
                let acl_inherit_owner: bool = row.get(17)?;
                let rich_metadata: Option<String> = row.get(18)?;

                // Initialize with default ACL, will populate later
                let mut acl = Acl::default();
                acl.inherit = acl_inherit;
                acl.inherit_owner = acl_inherit_owner;

                let mut inode = Inode {
                    id,
                    parent_id,
                    name,
                    kind: Self::int_to_kind(kind_int),
                    owner_uid: uid,
                    owner_gid: gid,
                    mode,
                    acl,
                    file_uuid,
                    content_hash,
                    size,
                    atime: Self::int_to_time(atime),
                    mtime: Self::int_to_time(mtime),
                    ctime: Self::int_to_time(ctime),
                    crtime: Self::int_to_time(crtime),
                    nlink,
                    rdev: 0,
                    xattrs: HashMap::new(),
                    flags: 0,
                    inline_pattern: None,
                    children: BTreeMap::new(),
                    visible_users: HashMap::new(),
                    rich_metadata,
                    storage_mode: Some(crate::common::inode::StorageMode::Object),
                };

                if let Some(data) = inline_data {
                    if !data.is_empty() {
                        inode.inline_pattern = Some(data[0]);
                    }
                }

                Ok(inode)
            })
            .optional()?;

        if let Some(mut inode) = inode_row {
            // Load Xattrs
            let mut xstmt = conn.prepare("SELECT name, value FROM xattrs WHERE inode_id = ?")?;
            let xattrs_rows = xstmt.query_map(params![ino], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Vec<u8>>(1)?))
            })?;
            for x in xattrs_rows {
                let (k, v) = x?;
                inode.xattrs.insert(k, v);
            }

            // Load Directory Children
            if inode.kind == FileKind::Directory {
                let mut cstmt =
                    conn.prepare("SELECT name, child_id FROM dir_entries WHERE parent_id = ?")?;
                let children_rows = cstmt.query_map(params![ino], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, u64>(1)?))
                })?;
                for c in children_rows {
                    let (name, child_id) = c?;
                    inode.children.insert(name, child_id);
                }
            }

            // Load ACLs (Normalized)
            {
                let mut acl_stmt =
                    conn.prepare("SELECT principal, permission FROM acls WHERE inode_id = ?")?;
                let acl_rows = acl_stmt.query_map(params![ino], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;

                for r in acl_rows {
                    let (principal, perm_str) = r?;
                    let permission = match perm_str.as_str() {
                        "Read" => Some(crate::common::inode::Permission::Read),
                        "Write" => Some(crate::common::inode::Permission::Write),
                        "Delete" => Some(crate::common::inode::Permission::Delete),
                        "Admin" => Some(crate::common::inode::Permission::Admin),
                        "Execute" => Some(crate::common::inode::Permission::Execute),
                        _ => None,
                    };
                    if let Some(p) = permission {
                        inode.acl.entries.entry(principal).or_default().push(p);
                    }
                }
            }
            // Load Visibility Cache
            {
                let mut vis_stmt = conn
                    .prepare("SELECT principal, count FROM visibility_cache WHERE inode_id = ?")?;
                let vis_rows = vis_stmt.query_map(params![ino], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?))
                })?;

                for r in vis_rows {
                    let (principal, count) = r?;
                    inode.visible_users.insert(principal, count);
                }
            }

            Ok(Some(Arc::new(inode)))
        } else {
            Ok(None)
        }
    }

    #[instrument(skip(self))]
    fn get_inode_by_uuid(
        &self,
        uuid: &str,
    ) -> Result<Option<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        let ino = {
            let conn = self.conn.lock().unwrap();
            let mut stmt = conn.prepare("SELECT id FROM inodes WHERE file_uuid = ?1")?;
            stmt.query_row(params![uuid], |row| row.get(0)).optional()?
        };

        if let Some(ino) = ino {
            self.get_inode(ino)
        } else {
            Ok(None)
        }
    }

    #[instrument(skip(self))]
    fn save_inode(
        &self,
        inode: Arc<Inode>,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;

        let kind_int = Self::kind_to_int(&inode.kind);
        let atime = Self::time_to_int(inode.atime);
        let mtime = Self::time_to_int(inode.mtime);
        let ctime = Self::time_to_int(inode.ctime);
        let crtime = Self::time_to_int(inode.crtime);

        let inline_data = if let Some(p) = inode.inline_pattern {
            Some(vec![p])
        } else {
            None
        };

        // 1. Upsert Inode - Use UPSERT to avoid DELETE CASCADE
        tx.execute(
            r#"INSERT INTO inodes 
            (id, kind, mode, uid, gid, size, atime, mtime, ctime, crtime, nlink, inline_data, parent_id, name, file_uuid, content_hash, acl_inherit, acl_inherit_owner, rich_metadata)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
            ON CONFLICT(id) DO UPDATE SET
                kind = excluded.kind,
                mode = excluded.mode,
                uid = excluded.uid,
                gid = excluded.gid,
                size = excluded.size,
                atime = excluded.atime,
                mtime = excluded.mtime,
                ctime = excluded.ctime,
                crtime = excluded.crtime,
                nlink = excluded.nlink,
                inline_data = excluded.inline_data,
                parent_id = excluded.parent_id,
                name = excluded.name,
                file_uuid = excluded.file_uuid,
                content_hash = excluded.content_hash,
                acl_inherit = excluded.acl_inherit,
                acl_inherit_owner = excluded.acl_inherit_owner,
                rich_metadata = excluded.rich_metadata
            "#,
            params![
                inode.id, kind_int, inode.mode, inode.owner_uid, inode.owner_gid, inode.size,
                atime, mtime, ctime, crtime, inode.nlink, inline_data,
                inode.parent_id, inode.name, inode.file_uuid, inode.content_hash,
                inode.acl.inherit, inode.acl.inherit_owner, inode.rich_metadata
            ]
        )?;

        // 2. Update Children (Dir Entries)
        if inode.kind == FileKind::Directory {
            tx.execute(
                "DELETE FROM dir_entries WHERE parent_id = ?",
                params![inode.id],
            )?;
            {
                let mut insert_child = tx.prepare("INSERT INTO dir_entries (parent_id, name, child_id, file_type) VALUES (?, ?, ?, ?)")?;
                let mut child_exists_stmt =
                    tx.prepare("SELECT 1 FROM inodes WHERE id = ? LIMIT 1")?;
                for (name, child_id) in &inode.children {
                    let child_exists = child_exists_stmt
                        .query_row(params![child_id], |_row| Ok(()))
                        .optional()?
                        .is_some();
                    if !child_exists {
                        tracing::warn!(
                            "Skipping invalid child reference while saving inode: parent_id={} name={} child_id={}",
                            inode.id,
                            name,
                            child_id
                        );
                        continue;
                    }
                    insert_child.execute(params![inode.id, name, child_id, 0])?;
                }
            }
        }

        // 3. Update Xattrs
        tx.execute("DELETE FROM xattrs WHERE inode_id = ?", params![inode.id])?;
        {
            let mut insert_xattr =
                tx.prepare("INSERT INTO xattrs (inode_id, name, value) VALUES (?, ?, ?)")?;
            for (k, v) in &inode.xattrs {
                insert_xattr.execute(params![inode.id, k, v])?;
            }
        }

        // 4. Update ACLs (Normalized)
        tx.execute("DELETE FROM acls WHERE inode_id = ?", params![inode.id])?;
        {
            let mut insert_acl =
                tx.prepare("INSERT INTO acls (inode_id, principal, permission) VALUES (?, ?, ?)")?;
            for (principal, perms) in &inode.acl.entries {
                for permission in perms {
                    let perm_str = format!("{:?}", permission);
                    insert_acl.execute(params![inode.id, principal, perm_str])?;
                }
            }
        }

        // 5. Update Visibility Cache
        tx.execute(
            "DELETE FROM visibility_cache WHERE inode_id = ?",
            params![inode.id],
        )?;
        {
            let mut insert_vis = tx.prepare(
                "INSERT INTO visibility_cache (inode_id, principal, count) VALUES (?, ?, ?)",
            )?;
            for (principal, count) in &inode.visible_users {
                insert_vis.execute(params![inode.id, principal, *count])?;
            }
        }

        tx.commit()?;
        Ok(())
    }

    #[instrument(skip(self))]
    fn remove_inode(&self, ino: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM inodes WHERE id = ?", params![ino])?;
        Ok(())
    }

    #[instrument(skip(self))]
    fn next_inode(&self) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn.transaction()?;

        let current_val: Option<i64> = tx
            .query_row(
                "SELECT value_int FROM system_stats WHERE key = 'next_inode'",
                [],
                |row| row.get(0),
            )
            .optional()?;

        let mut next = current_val.map(|v| v as u64).unwrap_or(2); // Start at 2

        // Ensure strictly increasing (max check)
        let max_id_val: Option<i64> = tx
            .query_row("SELECT MAX(id) FROM inodes", [], |row| row.get(0))
            .optional()?;
        let max_id = max_id_val.map(|v| v as u64).unwrap_or(0);

        if next <= max_id {
            next = max_id + 1;
        }

        tx.execute(
            "INSERT OR REPLACE INTO system_stats (key, value_int) VALUES ('next_inode', ?)",
            params![next + 1],
        )?;

        tx.commit()?;
        Ok(next)
    }

    fn get_cas_uuid(
        &self,
        hash: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let uuid: Option<String> = conn
            .query_row(
                "SELECT storage_uuid FROM cas_blocks WHERE hash = ?",
                params![hash],
                |row| row.get(0),
            )
            .optional()?;
        Ok(uuid)
    }

    fn set_cas_uuid(
        &self,
        hash: String,
        uuid: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO cas_blocks (hash, storage_uuid, original_size) VALUES (?, ?, 0)", 
            params![hash, uuid]
        )?;
        Ok(())
    }

    fn remove_cas_uuid(&self, hash: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM cas_blocks WHERE hash = ?", params![hash])?;
        Ok(())
    }

    fn get_ref_count(&self, uuid: &str) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let count: Option<u64> = conn
            .query_row(
                "SELECT ref_count FROM cas_blocks WHERE storage_uuid = ?",
                params![uuid],
                |row| row.get(0),
            )
            .optional()?;
        Ok(count.unwrap_or(0))
    }

    fn increment_ref_count(
        &self,
        uuid: &str,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        // Use RETURNING to get the new count atomically
        let count: u64 = conn.query_row(
            "INSERT INTO cas_blocks (hash, storage_uuid, ref_count, original_size) 
             VALUES ('pending_' || hex(randomblob(4)), ?1, 1, 0)
             ON CONFLICT(storage_uuid) DO UPDATE SET ref_count = ref_count + 1
             RETURNING ref_count",
            params![uuid],
            |row| row.get(0),
        )?;
        Ok(count)
    }

    fn decrement_ref_count(
        &self,
        uuid: &str,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let count: u64 = conn.query_row(
            "UPDATE cas_blocks SET ref_count = max(0, ref_count - 1) WHERE storage_uuid = ? RETURNING ref_count",
            params![uuid],
            |row| row.get(0)
        )?;
        Ok(count)
    }

    fn save_metadata(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        // SQLite saves immediately/transactionally
        Ok(())
    }

    fn set_next_inode(&self, next: u64) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        // Reuse the inherent method
        self.set_next_inode(next)
    }

    fn get_cas_blocks(
        &self,
        start_after: Option<String>,
        limit: usize,
    ) -> Result<Vec<(String, String)>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let mut out = Vec::new();

        if let Some(after) = start_after {
            let mut stmt = conn.prepare(
                "SELECT hash, storage_uuid FROM cas_blocks WHERE hash > ? ORDER BY hash LIMIT ?",
            )?;
            let rows =
                stmt.query_map(params![after, limit], |row| Ok((row.get(0)?, row.get(1)?)))?;
            for row in rows {
                out.push(row?);
            }
        } else {
            let mut stmt =
                conn.prepare("SELECT hash, storage_uuid FROM cas_blocks ORDER BY hash LIMIT ?")?;
            let rows = stmt.query_map(params![limit], |row| Ok((row.get(0)?, row.get(1)?)))?;
            for row in rows {
                out.push(row?);
            }
        };

        Ok(out)
    }

    fn get_system_param(
        &self,
        key: &str,
    ) -> Result<Option<String>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let val: Option<String> = conn
            .query_row(
                "SELECT value FROM system_params WHERE key = ?",
                [key],
                |row| row.get(0),
            )
            .optional()?;
        Ok(val)
    }

    fn set_system_param(
        &self,
        key: String,
        value: String,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO system_params (key, value) VALUES (?1, ?2)",
            params![key, value],
        )?;
        Ok(())
    }

    #[instrument(skip(self))]
    fn log_audit(
        &self,
        entry: crate::common::audit::AuditEntry,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        use std::time::UNIX_EPOCH;
        let conn = self.conn.lock().unwrap();
        let ts = entry
            .timestamp
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;

        conn.execute(
            "INSERT INTO audit_logs (timestamp, uid, gid, action, path, status, detail) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                ts,
                entry.uid,
                entry.gid,
                entry.action,
                entry.path,
                entry.status,
                entry.detail,
            ],
        )?;
        Ok(())
    }

    fn get_audit_logs(
        &self,
        limit: usize,
        since_id: Option<i64>,
    ) -> Result<Vec<crate::common::audit::AuditEntry>, Box<dyn std::error::Error + Send + Sync>>
    {
        use std::time::UNIX_EPOCH;
        let conn = self.conn.lock().unwrap();

        let mut logs = Vec::new();
        if let Some(sid) = since_id {
            let mut stmt = conn.prepare(
                "SELECT timestamp, uid, gid, action, path, status, detail, id FROM audit_logs WHERE id > ?1 ORDER BY id DESC LIMIT ?2",
            )?;
            let rows = stmt.query_map(params![sid, limit as i64], |row| {
                let ts_secs: i64 = row.get(0)?;
                Ok(crate::common::audit::AuditEntry {
                    id: Some(row.get(7)?),
                    timestamp: UNIX_EPOCH + std::time::Duration::from_secs(ts_secs as u64),
                    uid: row.get(1)?,
                    gid: row.get(2)?,
                    action: row.get(3)?,
                    path: row.get(4)?,
                    status: row.get(5)?,
                    detail: row.get(6)?,
                })
            })?;
            for res in rows {
                logs.push(res?);
            }
        } else {
            let mut stmt = conn.prepare(
                "SELECT timestamp, uid, gid, action, path, status, detail, id FROM audit_logs ORDER BY id DESC LIMIT ?1",
            )?;
            let rows = stmt.query_map(params![limit as i64], |row| {
                let ts_secs: i64 = row.get(0)?;
                Ok(crate::common::audit::AuditEntry {
                    id: Some(row.get(7)?),
                    timestamp: UNIX_EPOCH + std::time::Duration::from_secs(ts_secs as u64),
                    uid: row.get(1)?,
                    gid: row.get(2)?,
                    action: row.get(3)?,
                    path: row.get(4)?,
                    status: row.get(5)?,
                    detail: row.get(6)?,
                })
            })?;
            for res in rows {
                logs.push(res?);
            }
        }
        Ok(logs)
    }

    fn list_inodes(
        &self,
        limit: usize,
        offset: usize,
    ) -> Result<Vec<Arc<Inode>>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT id, kind, mode, uid, gid, size, atime, mtime, ctime, crtime, nlink, 
            inline_data, parent_id, name, file_uuid, content_hash, acl_inherit, acl_inherit_owner, rich_metadata
            FROM inodes ORDER BY id ASC LIMIT ?1 OFFSET ?2",
        )?;

        let rows = stmt.query_map(params![limit as i64, offset as i64], |row| {
            let id: u64 = row.get(0)?;
            let kind_int: i32 = row.get(1)?;
            let mode: u32 = row.get(2)?;
            let uid: u32 = row.get(3)?;
            let gid: u32 = row.get(4)?;
            let size: u64 = row.get(5)?;
            let atime: i64 = row.get(6)?;
            let mtime: i64 = row.get(7)?;
            let ctime: i64 = row.get(8)?;
            let crtime: i64 = row.get(9)?;
            let nlink: u32 = row.get(10)?;
            let inline_data: Option<Vec<u8>> = row.get(11)?;
            let parent_id: u64 = row.get(12)?;
            let name: String = row.get(13)?;
            let file_uuid: Option<String> = row.get(14)?;
            let content_hash: Option<String> = row.get(15)?;
            let acl_inherit: bool = row.get(16)?;
            let acl_inherit_owner: bool = row.get(17)?;
            let rich_metadata: Option<String> = row.get(18)?;

            let mut acl = crate::common::inode::Acl::default();
            acl.inherit = acl_inherit;
            acl.inherit_owner = acl_inherit_owner;

            let mut inode = Inode {
                id,
                parent_id,
                name,
                kind: Self::int_to_kind(kind_int),
                owner_uid: uid,
                owner_gid: gid,
                mode,
                acl,
                file_uuid,
                content_hash,
                size,
                atime: Self::int_to_time(atime),
                mtime: Self::int_to_time(mtime),
                ctime: Self::int_to_time(ctime),
                crtime: Self::int_to_time(crtime),
                nlink,
                rdev: 0,
                xattrs: HashMap::new(),
                flags: 0,
                inline_pattern: None,
                children: std::collections::BTreeMap::new(),
                visible_users: std::collections::HashMap::new(),
                rich_metadata,
                storage_mode: Some(crate::common::inode::StorageMode::Object),
            };

            if let Some(data) = inline_data {
                if !data.is_empty() {
                    inode.inline_pattern = Some(data[0]);
                }
            }

            Ok(inode)
        })?;

        let mut out = Vec::new();
        for res in rows {
            let mut inode = res?;

            // Load ACLs
            {
                let mut acl_stmt =
                    conn.prepare("SELECT principal, permission FROM acls WHERE inode_id = ?")?;
                let acl_rows = acl_stmt.query_map(params![inode.id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;

                for r in acl_rows {
                    let (principal, perm_str) = r?;
                    let permission = match perm_str.as_str() {
                        "Read" => Some(crate::common::inode::Permission::Read),
                        "Write" => Some(crate::common::inode::Permission::Write),
                        "Delete" => Some(crate::common::inode::Permission::Delete),
                        "Admin" => Some(crate::common::inode::Permission::Admin),
                        "Execute" => Some(crate::common::inode::Permission::Execute),
                        _ => None,
                    };
                    if let Some(p) = permission {
                        inode.acl.entries.entry(principal).or_default().push(p);
                    }
                }
            }

            // Load Visibility Cache
            {
                let mut vis_stmt = conn
                    .prepare("SELECT principal, count FROM visibility_cache WHERE inode_id = ?")?;
                let vis_rows = vis_stmt.query_map(params![inode.id], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?))
                })?;
                for r in vis_rows {
                    let (principal, count) = r?;
                    inode.visible_users.insert(principal, count);
                }
            }

            out.push(Arc::new(inode));
        }

        Ok(out)
    }

    fn get_recursive_size(
        &self,
        ino: u64,
    ) -> Result<u64, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();

        // 1. Get the target inode
        let (kind_int, size): (i32, u64) = conn.query_row(
            "SELECT kind, size FROM inodes WHERE id = ?",
            params![ino],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let kind = Self::int_to_kind(kind_int);

        if kind != FileKind::Directory {
            return Ok(size);
        }

        // 2. Fetch all directory hierarchy down to files
        // A recursive CTE is the fastest way in SQLite
        let mut stmt = conn.prepare(
            r#"
            WITH RECURSIVE
              under_dir(child_id) AS (
                SELECT child_id FROM dir_entries WHERE parent_id = ?1
                UNION ALL
                SELECT d.child_id FROM dir_entries d
                JOIN under_dir u ON d.parent_id = u.child_id
              )
            SELECT SUM(i.size) FROM inodes i JOIN under_dir u ON i.id = u.child_id WHERE i.kind != 1;
            "#,
        )?;

        let total_size: Option<u64> = stmt.query_row(params![ino], |row| row.get(0))?;
        Ok(total_size.unwrap_or(0))
    }

    fn clear_visibility_cache(&self) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM visibility_cache", [])?;
        Ok(())
    }

    // --- URL Sharing Methods ---

    fn create_share(
        &self,
        share: crate::common::metadata::Share,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO shares (token, inode_id, password_hash, expires_at, created_at, created_by, allow_write, allow_photo_mode, photo_album_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![
                share.token,
                share.inode_id,
                share.password_hash,
                share.expires_at.map(|v| v as i64),
                share.created_at as i64,
                share.created_by,
                if share.allow_write { 1 } else { 0 },
                if share.allow_photo_mode { 1 } else { 0 },
                share.photo_album_id,
            ],
        )?;
        Ok(())
    }

    fn get_share(
        &self,
        token: &str,
    ) -> Result<Option<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>>
    {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT token, inode_id, password_hash, expires_at, created_at, created_by, allow_write, allow_photo_mode, photo_album_id FROM shares WHERE token = ?1",
        )?;

        let share = stmt
            .query_row(params![token], |row| {
                let expires_at_val: Option<i64> = row.get(3)?;
                Ok(crate::common::metadata::Share {
                    token: row.get(0)?,
                    inode_id: row.get(1)?,
                    password_hash: row.get(2)?,
                    expires_at: expires_at_val.map(|v| v as u64),
                    created_at: row.get::<_, i64>(4)? as u64,
                    created_by: row.get::<_, u32>(5)?,
                    allow_write: row.get::<_, i64>(6)? != 0,
                    allow_photo_mode: row.get::<_, i64>(7)? != 0,
                    photo_album_id: row.get(8)?,
                })
            })
            .optional()?;

        Ok(share)
    }

    fn delete_share(&self, token: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM shares WHERE token = ?1", params![token])?;
        Ok(())
    }

    fn list_shares_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT token, inode_id, password_hash, expires_at, created_at, created_by, allow_write, allow_photo_mode, photo_album_id FROM shares WHERE inode_id = ?1 AND photo_album_id IS NULL ORDER BY created_at DESC",
        )?;

        let rows = stmt.query_map(params![inode_id], |row| {
            let expires_at_val: Option<i64> = row.get(3)?;
            Ok(crate::common::metadata::Share {
                token: row.get(0)?,
                inode_id: row.get(1)?,
                password_hash: row.get(2)?,
                expires_at: expires_at_val.map(|v| v as u64),
                created_at: row.get::<_, i64>(4)? as u64,
                created_by: row.get::<_, u32>(5)?,
                allow_write: row.get::<_, i64>(6)? != 0,
                allow_photo_mode: row.get::<_, i64>(7)? != 0,
                photo_album_id: row.get(8)?,
            })
        })?;

        let mut shares = Vec::new();
        for r in rows {
            shares.push(r?);
        }
        Ok(shares)
    }

    fn list_shares_for_photo_album(
        &self,
        album_id: i64,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT token, inode_id, password_hash, expires_at, created_at, created_by, allow_write, allow_photo_mode, photo_album_id FROM shares WHERE photo_album_id = ?1 ORDER BY created_at DESC",
        )?;
        let rows = stmt.query_map(params![album_id], |row| {
            let expires_at_val: Option<i64> = row.get(3)?;
            Ok(crate::common::metadata::Share {
                token: row.get(0)?,
                inode_id: row.get(1)?,
                password_hash: row.get(2)?,
                expires_at: expires_at_val.map(|value| value as u64),
                created_at: row.get::<_, i64>(4)? as u64,
                created_by: row.get::<_, u32>(5)?,
                allow_write: row.get::<_, i64>(6)? != 0,
                allow_photo_mode: row.get::<_, i64>(7)? != 0,
                photo_album_id: row.get(8)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>().map_err(Into::into)
    }

    fn list_all_shares(
        &self,
    ) -> Result<Vec<crate::common::metadata::Share>, Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare(
            "SELECT token, inode_id, password_hash, expires_at, created_at, created_by, allow_write, allow_photo_mode, photo_album_id FROM shares ORDER BY created_at DESC",
        )?;

        let rows = stmt.query_map([], |row| {
            let expires_at_val: Option<i64> = row.get(3)?;
            Ok(crate::common::metadata::Share {
                token: row.get(0)?,
                inode_id: row.get(1)?,
                password_hash: row.get(2)?,
                expires_at: expires_at_val.map(|v| v as u64),
                created_at: row.get::<_, i64>(4)? as u64,
                created_by: row.get::<_, u32>(5)?,
                allow_write: row.get::<_, i64>(6)? != 0,
                allow_photo_mode: row.get::<_, i64>(7)? != 0,
                photo_album_id: row.get(8)?,
            })
        })?;

        let mut shares = Vec::new();
        for r in rows {
            shares.push(r?);
        }
        Ok(shares)
    }

    // --- Web Publishing Methods ---

    fn upsert_page(
        &self,
        page: crate::common::metadata::PublishedPage,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO published_pages (slug, inode_id, is_dir, owner_uid, password_hash, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                page.slug,
                page.inode_id,
                page.is_dir as i32,
                page.owner_uid,
                page.password_hash,
                page.expires_at.map(|v| v as i64)
            ],
        )?;
        Ok(())
    }

    fn get_page(
        &self,
        slug: &str,
    ) -> Result<
        Option<crate::common::metadata::PublishedPage>,
        Box<dyn std::error::Error + Send + Sync>,
    > {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT slug, inode_id, is_dir, owner_uid, password_hash, expires_at FROM published_pages WHERE slug = ?1")?;
        let page = stmt
            .query_row(params![slug], |row| {
                Ok(crate::common::metadata::PublishedPage {
                    slug: row.get(0)?,
                    inode_id: row.get::<_, i64>(1)? as u64,
                    is_dir: row.get::<_, i32>(2)? != 0,
                    owner_uid: row.get::<_, i32>(3)? as u32,
                    password_hash: row.get(4)?,
                    expires_at: row.get::<_, Option<i64>>(5)?.map(|v| v as u64),
                })
            })
            .optional()?;
        Ok(page)
    }

    fn delete_page(&self, slug: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM published_pages WHERE slug = ?1", params![slug])?;
        Ok(())
    }

    fn list_pages(
        &self,
    ) -> Result<Vec<crate::common::metadata::PublishedPage>, Box<dyn std::error::Error + Send + Sync>>
    {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare("SELECT slug, inode_id, is_dir, owner_uid, password_hash, expires_at FROM published_pages ORDER BY slug")?;
        let rows = stmt.query_map([], |row| {
            Ok(crate::common::metadata::PublishedPage {
                slug: row.get(0)?,
                inode_id: row.get::<_, i64>(1)? as u64,
                is_dir: row.get::<_, i32>(2)? != 0,
                owner_uid: row.get::<_, i32>(3)? as u32,
                password_hash: row.get(4)?,
                expires_at: row.get::<_, Option<i64>>(5)?.map(|v| v as u64),
            })
        })?;
        let mut pages = Vec::new();
        for r in rows {
            pages.push(r?);
        }
        Ok(pages)
    }

    fn delete_pages_for_inode(
        &self,
        inode_id: u64,
    ) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "DELETE FROM published_pages WHERE inode_id = ?1",
            params![inode_id as i64],
        )?;
        Ok(())
    }

    fn get_local_path(&self, _ino: u64) -> Option<std::path::PathBuf> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::inode::Permission;

    #[test]
    fn test_acl_persistence() {
        let store = SqliteMetadataStore::new(PathBuf::from(":memory:")).unwrap();

        // Create an ACL with some entries
        let mut acl = Acl::default();
        acl.entries.insert(
            "user:1001".to_string(),
            vec![Permission::Read, Permission::Write],
        );
        acl.entries
            .insert("group:staff".to_string(), vec![Permission::Read]);

        let inode = Inode {
            id: 100,
            acl: acl.clone(),
            ..create_test_inode(100)
        };

        store.save_inode(Arc::new(inode)).unwrap();

        // Retrieve and verify
        let loaded = store.get_inode(100).unwrap().expect("Inode should exist");

        let user_perms = loaded
            .acl
            .entries
            .get("user:1001")
            .expect("Should have user perms");
        assert!(user_perms.contains(&Permission::Read));
        assert!(user_perms.contains(&Permission::Write));

        let group_perms = loaded
            .acl
            .entries
            .get("group:staff")
            .expect("Should have group perms");
        assert!(group_perms.contains(&Permission::Read));
        assert_eq!(group_perms.len(), 1);
    }

    #[test]
    fn test_visibility_propagation_logic() {
        use crate::def::VirtualFS;
        use std::collections::HashSet;

        let store = SqliteMetadataStore::new(PathBuf::from(":memory:")).unwrap();

        // 1. Create root (id=1)
        let root = create_test_inode(1);
        store.save_inode(Arc::new(root)).unwrap();

        // 2. Create parent (id=2)
        let mut parent = create_test_inode(2);
        parent.parent_id = 1;
        store.save_inode(Arc::new(parent)).unwrap();

        // 3. Create child (id=3) with direct visibility for user "1001"
        let mut child = create_test_inode(3);
        child.parent_id = 2;
        child.acl.entries.insert(
            "1001".to_string(),
            vec![crate::common::inode::Permission::Read],
        );
        store.save_inode(Arc::new(child.clone())).unwrap();

        // 4. Propagate visibility from child to parents
        let direct_users = VirtualFS::get_direct_visible_users(&child);
        assert!(direct_users.contains("1001"));

        VirtualFS::update_visibility_recursive(&store, 2, direct_users, HashSet::new());

        // 5. Verify parent (id=2) has user "1001" in visible_users
        let p_after = store.get_inode(2).unwrap().unwrap();
        assert!(p_after.visible_users.contains_key("1001"));
        assert_eq!(*p_after.visible_users.get("1001").unwrap(), 1);

        // 6. Verify root (id=1) has user "1001" in visible_users
        let r_after = store.get_inode(1).unwrap().unwrap();
        assert!(r_after.visible_users.contains_key("1001"));
        assert_eq!(*r_after.visible_users.get("1001").unwrap(), 1);
    }

    #[test]
    fn photo_album_share_round_trips_without_appearing_as_an_inode_share() {
        let store = SqliteMetadataStore::new(PathBuf::from(":memory:")).unwrap();
        store
            .create_share(crate::common::metadata::Share {
                token: "album-share".to_string(),
                inode_id: crate::common::metadata::ROOT_INODE,
                password_hash: Some("hashed".to_string()),
                expires_at: Some(12345),
                created_at: 100,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: true,
                photo_album_id: Some(42),
            })
            .unwrap();

        let loaded = store.get_share("album-share").unwrap().unwrap();
        assert_eq!(loaded.photo_album_id, Some(42));
        assert!(loaded.allow_photo_mode);
        assert!(store
            .list_shares_for_inode(crate::common::metadata::ROOT_INODE)
            .unwrap()
            .is_empty());
        assert_eq!(store.list_shares_for_photo_album(42).unwrap().len(), 1);
    }

    fn create_test_inode(id: u64) -> Inode {
        Inode {
            id,
            parent_id: 1,
            name: "test".to_string(),
            kind: FileKind::File,
            owner_uid: 1000,
            owner_gid: 1000,
            mode: 0o644,
            acl: Acl::default(),
            file_uuid: None,
            content_hash: None,
            size: 0,
            atime: SystemTime::now(),
            mtime: SystemTime::now(),
            ctime: SystemTime::now(),
            crtime: SystemTime::now(),
            nlink: 1,
            rdev: 0,
            xattrs: HashMap::new(),
            flags: 0,
            inline_pattern: None,
            children: BTreeMap::new(),
            visible_users: HashMap::new(),
            rich_metadata: None,
            storage_mode: Some(crate::common::inode::StorageMode::Object),
        }
    }
}
