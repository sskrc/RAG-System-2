//! An inode's rows: loading inodes in bulk from `inodes`, `acls` and
//! `xattrs` (with the name and link count from `dir_entries`), and writing
//! them back, the ACL and the xattrs as diffs, inside the caller's
//! transaction.

use super::*;

impl TreeStore {
    // --- Bulk loading -----------------------------------------------------

    /// Load inodes by id in one pass per table (inodes, acls, xattrs), with
    /// `parent_id` / `name` / `nlink` derived from `dir_entries`. Result order
    /// follows `inos`; missing ids are skipped.
    pub(super) fn load_inodes(conn: &Connection, inos: &[i64]) -> rusqlite::Result<Vec<Inode>> {
        let mut by_id: HashMap<i64, Inode> = HashMap::with_capacity(inos.len());
        for chunk in inos.chunks(BULK_CHUNK) {
            let marks = placeholders(chunk.len());
            let sql = format!(
                "SELECT i.ino, i.kind, i.mode, i.uid, i.gid, i.size,
                        i.atime_ns, i.mtime_ns, i.ctime_ns, i.crtime_ns,
                        i.uuid,
                        i.acl_inherit, i.acl_inherit_owner, i.symlink_target,
                        i.content_version, i.mount_id,
                        (SELECT d.parent_ino FROM dir_entries d WHERE d.child_ino = i.ino
                           ORDER BY d.parent_ino, d.name LIMIT 1),
                        (SELECT d.name FROM dir_entries d WHERE d.child_ino = i.ino
                           ORDER BY d.parent_ino, d.name LIMIT 1),
                        (SELECT COUNT(*) FROM dir_entries d WHERE d.child_ino = i.ino)
                 FROM inodes i WHERE i.ino IN ({marks})"
            );
            let mut stmt = conn.prepare_cached(&sql)?;
            let rows = stmt.query_map(params_from_iter(chunk.iter()), |row| {
                let id: i64 = row.get(0)?;
                let kind = Self::int_to_kind(row.get(1)?);
                let parent_id: Option<i64> = row.get(16)?;
                let name: Option<String> = row.get(17)?;
                let link_count: i64 = row.get(18)?;
                let acl = Acl {
                    inherit: row.get::<_, i64>(11)? != 0,
                    inherit_owner: row.get::<_, i64>(12)? != 0,
                    ..Acl::default()
                };
                let nlink = if kind == FileKind::Directory {
                    1
                } else {
                    link_count.max(1) as u32
                };
                Ok(Inode {
                    id: id as u64,
                    parent_id: parent_id.unwrap_or(0) as u64,
                    name: name.unwrap_or_else(|| {
                        if id as u64 == ROOT_INODE {
                            ".".to_string()
                        } else {
                            String::new()
                        }
                    }),
                    kind,
                    owner_uid: row.get::<_, i64>(3)? as u32,
                    owner_gid: row.get::<_, i64>(4)? as u32,
                    mode: row.get::<_, i64>(2)? as u32,
                    acl,
                    file_uuid: row.get(10)?,
                    size: row.get::<_, i64>(5)?.max(0) as u64,
                    content_version: row.get::<_, i64>(14)?.max(0) as u64,
                    mount_id: row.get::<_, i64>(15)? as u64,
                    atime: Self::int_to_time(row.get(6)?),
                    mtime: Self::int_to_time(row.get(7)?),
                    ctime: Self::int_to_time(row.get(8)?),
                    crtime: Self::int_to_time(row.get(9)?),
                    nlink,
                    xattrs: HashMap::new(),
                    symlink_target: row.get(13)?,
                })
            })?;
            for row in rows {
                let inode = row?;
                by_id.insert(inode.id as i64, inode);
            }

            let sql = format!(
                "SELECT ino, principal, permission FROM acls WHERE ino IN ({marks})"
            );
            let mut stmt = conn.prepare_cached(&sql)?;
            let rows = stmt.query_map(params_from_iter(chunk.iter()), |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })?;
            for row in rows {
                let (ino, principal, permission) = row?;
                if let (Some(inode), Some(permission)) =
                    (by_id.get_mut(&ino), Permission::parse(&permission))
                {
                    inode.acl.entries.entry(principal).or_default().push(permission);
                }
            }

            let sql = format!("SELECT ino, name, value FROM xattrs WHERE ino IN ({marks})");
            let mut stmt = conn.prepare_cached(&sql)?;
            let rows = stmt.query_map(params_from_iter(chunk.iter()), |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<Vec<u8>>>(2)?,
                ))
            })?;
            for row in rows {
                let (ino, name, value) = row?;
                if let Some(inode) = by_id.get_mut(&ino) {
                    inode.xattrs.insert(name, value.unwrap_or_default());
                }
            }
        }

        let mut out = Vec::with_capacity(by_id.len());
        for ino in inos {
            if let Some(inode) = by_id.remove(ino) {
                out.push(inode);
            }
        }
        Ok(out)
    }

    pub(super) fn load_inode(conn: &Connection, ino: u64) -> rusqlite::Result<Option<Inode>> {
        Ok(Self::load_inodes(conn, &[ino as i64])?.into_iter().next())
    }
    /// `save_inode`'s writes, inside the caller's transaction.
    pub(super) fn save_inode_in(tx: &rusqlite::Transaction<'_>, inode: &Inode) -> Result<(), BoxError> {
        // The uuid, the content version and the mount go in with the first
        // write and stay: an existing row's uuid and mount are not rewritten,
        // and its version moves only on `InodeUpdate::new_content`.
        if inode.file_uuid.is_empty() {
            return Err(format!("inode {} has no uuid", inode.id).into());
        }
        tx.cached_execute(
            "INSERT INTO inodes
                (ino, uuid, kind, mode, uid, gid, size, atime_ns, mtime_ns, ctime_ns, crtime_ns,
                 acl_inherit, acl_inherit_owner, symlink_target, content_version, mount_id)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
             ON CONFLICT(ino) DO UPDATE SET
                kind = excluded.kind,
                mode = excluded.mode,
                uid = excluded.uid,
                gid = excluded.gid,
                size = excluded.size,
                atime_ns = excluded.atime_ns,
                mtime_ns = excluded.mtime_ns,
                ctime_ns = excluded.ctime_ns,
                crtime_ns = excluded.crtime_ns,
                acl_inherit = excluded.acl_inherit,
                acl_inherit_owner = excluded.acl_inherit_owner,
                symlink_target = excluded.symlink_target",
            params![
                inode.id as i64,
                inode.file_uuid,
                Self::kind_to_int(&inode.kind),
                inode.mode as i64,
                inode.owner_uid as i64,
                inode.owner_gid as i64,
                inode.size as i64,
                Self::time_to_int(inode.atime),
                Self::time_to_int(inode.mtime),
                Self::time_to_int(inode.ctime),
                Self::time_to_int(inode.crtime),
                inode.acl.inherit as i64,
                inode.acl.inherit_owner as i64,
                inode.symlink_target,
                inode.content_version as i64,
                inode.mount_id as i64,
            ],
        )?;

        // ACL rows as a diff: a directory is re-saved on every mtime touch,
        // so rewriting its grants each time would be O(grants) writes per touch.
        {
            let mut existing: HashSet<(String, String)> = HashSet::new();
            {
                let mut stmt = tx
                    .prepare_cached("SELECT principal, permission FROM acls WHERE ino = ?1")?;
                let rows = stmt.query_map(params![inode.id as i64], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                for row in rows {
                    existing.insert(row?);
                }
            }
            let mut desired: HashSet<(String, String)> = HashSet::new();
            for (principal, perms) in &inode.acl.entries {
                for permission in perms {
                    desired.insert((principal.clone(), permission.as_str().to_string()));
                }
            }
            if existing != desired {
                let mut delete = tx.prepare_cached(
                    "DELETE FROM acls WHERE ino = ?1 AND principal = ?2 AND permission = ?3",
                )?;
                for (principal, permission) in existing.difference(&desired) {
                    delete.execute(params![inode.id as i64, principal, permission])?;
                }
                let mut insert = tx.prepare_cached(
                    "INSERT OR IGNORE INTO acls (ino, principal, permission) VALUES (?1, ?2, ?3)",
                )?;
                for (principal, permission) in desired.difference(&existing) {
                    insert.execute(params![inode.id as i64, principal, permission])?;
                }
            }
        }

        // xattrs as a diff, for the same reason.
        {
            let mut existing: HashMap<String, Vec<u8>> = HashMap::new();
            {
                let mut stmt =
                    tx.prepare_cached("SELECT name, value FROM xattrs WHERE ino = ?1")?;
                let rows = stmt.query_map(params![inode.id as i64], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<Vec<u8>>>(1)?.unwrap_or_default(),
                    ))
                })?;
                for row in rows {
                    let (name, value) = row?;
                    existing.insert(name, value);
                }
            }
            if existing != inode.xattrs {
                let mut delete =
                    tx.prepare_cached("DELETE FROM xattrs WHERE ino = ?1 AND name = ?2")?;
                for name in existing.keys() {
                    if !inode.xattrs.contains_key(name) {
                        delete.execute(params![inode.id as i64, name])?;
                    }
                }
                let mut upsert = tx.prepare_cached(
                    "INSERT INTO xattrs (ino, name, value) VALUES (?1, ?2, ?3)
                     ON CONFLICT(ino, name) DO UPDATE SET value = excluded.value",
                )?;
                for (name, value) in &inode.xattrs {
                    if existing.get(name) != Some(value) {
                        upsert.execute(params![inode.id as i64, name, value])?;
                    }
                }
            }
        }

        Ok(())
    }

    /// `update_inode`'s writes, inside the caller's transaction.
    pub(super) fn update_inode_in(
        tx: &rusqlite::Transaction<'_>,
        ino: u64,
        update: &crate::common::metadata::InodeUpdate,
    ) -> Result<bool, BoxError> {
        use rusqlite::types::Value;
        let exists = tx
            .cached_row("SELECT 1 FROM inodes WHERE ino = ?1", params![ino as i64], |_| Ok(()))
            .optional()?
            .is_some();
        if !exists {
            return Ok(false);
        }

        let mut columns: Vec<&str> = Vec::new();
        let mut values: Vec<Value> = Vec::new();
        let integer = Value::Integer;
        let mut set = |column: &'static str, value: Option<Value>| {
            if let Some(value) = value {
                columns.push(column);
                values.push(value);
            }
        };
        set("size", update.size.map(|size| integer(size as i64)));
        set("mode", update.mode.map(|mode| integer(mode as i64)));
        set("uid", update.owner_uid.map(|uid| integer(uid as i64)));
        set("gid", update.owner_gid.map(|gid| integer(gid as i64)));
        set("atime_ns", update.atime.map(|t| integer(Self::time_to_int(t))));
        set("mtime_ns", update.mtime.map(|t| integer(Self::time_to_int(t))));
        set("ctime_ns", update.ctime.map(|t| integer(Self::time_to_int(t))));
        set("crtime_ns", update.crtime.map(|t| integer(Self::time_to_int(t))));
        if let Some(acl) = &update.acl {
            set("acl_inherit", Some(integer(acl.inherit as i64)));
            set("acl_inherit_owner", Some(integer(acl.inherit_owner as i64)));
        }
        if !columns.is_empty() || update.new_content {
            let mut assignments: Vec<String> = columns.iter().map(|column| format!("{column} = ?")).collect();
            if update.new_content {
                assignments.push("content_version = content_version + 1".to_string());
            }
            values.push(integer(ino as i64));
            tx.cached_execute(
                &format!("UPDATE inodes SET {} WHERE ino = ?", assignments.join(", ")),
                params_from_iter(values),
            )?;
        }
        if let Some(acl) = &update.acl {
            tx.cached_execute("DELETE FROM acls WHERE ino = ?1", params![ino as i64])?;
            let mut insert = tx.prepare_cached(
                "INSERT OR IGNORE INTO acls (ino, principal, permission) VALUES (?1, ?2, ?3)",
            )?;
            for (principal, permissions) in &acl.entries {
                for permission in permissions {
                    insert.execute(params![ino as i64, principal, permission.as_str()])?;
                }
            }
        }
        if !update.set_xattrs.is_empty() {
            let mut upsert = tx.prepare_cached(
                "INSERT INTO xattrs (ino, name, value) VALUES (?1, ?2, ?3)
                 ON CONFLICT(ino, name) DO UPDATE SET value = excluded.value",
            )?;
            for (name, value) in &update.set_xattrs {
                upsert.execute(params![ino as i64, name, value])?;
            }
        }
        if !update.remove_xattrs.is_empty() {
            let mut delete = tx.prepare_cached("DELETE FROM xattrs WHERE ino = ?1 AND name = ?2")?;
            for name in &update.remove_xattrs {
                delete.execute(params![ino as i64, name])?;
            }
        }
        Ok(true)
    }
}
