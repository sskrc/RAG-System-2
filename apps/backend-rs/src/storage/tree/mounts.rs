//! The mounts (`mounts`) and what an external mount's source last said
//! about its inodes (`external_entries`): the rows, attaching and detaching,
//! the change feed's cursor.

use super::*;

impl TreeStore {
    pub fn list_mounts(&self) -> Result<Vec<MountRow>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached("SELECT id, config_id, kind, root_ino, attached FROM mounts ORDER BY id")?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })?;
        let mut mounts = Vec::new();
        for row in rows {
            let (id, config_id, kind, root_ino, attached) = row?;
            let kind = MountKind::parse(&kind).ok_or_else(|| format!("mount {id} has an unknown kind {kind}"))?;
            mounts.push(MountRow { id: id as u64, config_id, kind, root_ino: root_ino as u64, attached: attached != 0 });
        }
        Ok(mounts)
    }

    /// Make the mount `config_id` of `kind`, with `root` (a folder) as its
    /// root named `parent/name`: the row, the root and its name in one
    /// transaction. The root is the first inode of the new mount.
    pub fn create_mount(
        &self,
        config_id: &str,
        kind: MountKind,
        root: &Inode,
        parent: u64,
        name: &str,
    ) -> Result<MountRow, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)?.is_some() {
            return Err(crate::common::fs_error::FsError::already_exists(name).into());
        }
        tx.cached_execute(
            "INSERT INTO mounts (config_id, kind, root_ino) VALUES (?1, ?2, ?3)",
            params![config_id, kind.as_str(), root.id as i64],
        )?;
        let id = tx.last_insert_rowid() as u64;
        let mut root = root.clone();
        root.mount_id = id;
        Self::save_inode_in(&tx, &root)?;
        Self::link_child_in(&tx, parent, name, root.id)?;
        let changed = Self::visibility_after_naming(&tx, parent, root.id)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(MountRow { id, config_id: config_id.to_string(), kind, root_ino: root.id, attached: true })
    }

    /// Name mount `id`'s root `parent/name` (attach), or take its name away
    /// (detach): the inodes under it stay, with their shares, pages and
    /// photos, until the mount is attached again.
    pub fn place_mount(&self, id: u64, at: Option<(u64, &str)>) -> Result<(), BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let root: i64 = tx.cached_row("SELECT root_ino FROM mounts WHERE id = ?1", params![id as i64], |row| row.get(0))?;
        let root = root as u64;
        let named: Vec<(u64, String)> = {
            let mut stmt = tx.prepare_cached("SELECT parent_ino, name FROM dir_entries WHERE child_ino = ?1")?;
            let rows = stmt.query_map(params![root as i64], |row| Ok((row.get::<_, i64>(0)? as u64, row.get::<_, String>(1)?)))?;
            rows.collect::<Result<_, _>>()?
        };
        let mut changed = Vec::new();
        for (parent, name) in &named {
            if at.is_some_and(|(to, to_name)| to == *parent && to_name == name) {
                continue;
            }
            Self::unlink_entry_in(&tx, *parent, name)?;
            changed.extend(Self::visibility_after_change(&tx, [*parent])?);
        }
        if let Some((parent, name)) = at {
            if !named.iter().any(|(from, from_name)| *from == parent && from_name == name) {
                if Self::entry_child(&tx, parent, name)?.is_some() {
                    return Err(crate::common::fs_error::FsError::already_exists(name).into());
                }
                Self::link_child_in(&tx, parent, name, root)?;
                changed.extend(Self::visibility_after_naming(&tx, parent, root)?);
            }
        }
        tx.cached_execute(
            "UPDATE mounts SET attached = ?2 WHERE id = ?1",
            params![id as i64, at.is_some() as i64],
        )?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(())
    }
}

impl TreeStore {
    /// The inodes of mount `id`, named or not.
    pub fn inodes_of_mount(&self, id: u64) -> Result<Vec<u64>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached("SELECT ino FROM inodes WHERE mount_id = ?1 ORDER BY ino")?;
        let rows = stmt.query_map(params![id as i64], |row| row.get::<_, i64>(0))?;
        Ok(rows.map(|row| row.map(|ino| ino as u64)).collect::<Result<_, _>>()?)
    }

    /// How many inodes mount `id` holds.
    pub fn count_mount_inodes(&self, id: u64) -> Result<u64, BoxError> {
        let conn = self.reader();
        let count: i64 = conn.cached_row("SELECT COUNT(*) FROM inodes WHERE mount_id = ?1", params![id as i64], |row| row.get(0))?;
        Ok(count as u64)
    }

    /// Take away the row of mount `id`: one the settings no longer name
    /// (detached) and that holds no inode any more. The native store's row
    /// stays.
    pub fn remove_mount_row(&self, id: u64) -> Result<(), BoxError> {
        use crate::common::fs_error::FsError;
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let attached: Option<i64> =
            tx.cached_row("SELECT attached FROM mounts WHERE id = ?1", params![id as i64], |row| row.get(0)).optional()?;
        match attached {
            None => return Err(FsError::NotFound.into()),
            Some(_) if id == crate::common::inode::NATIVE_MOUNT => {
                return Err(FsError::Denied("The native store is not a mount to remove".to_string()).into())
            }
            Some(attached) if attached != 0 => return Err(FsError::Busy.into()),
            Some(_) => {}
        }
        let left: i64 = tx.cached_row("SELECT COUNT(*) FROM inodes WHERE mount_id = ?1", params![id as i64], |row| row.get(0))?;
        if left > 0 {
            return Err(FsError::NotEmpty.into());
        }
        tx.cached_execute("DELETE FROM mounts WHERE id = ?1", params![id as i64])?;
        tx.commit()?;
        Ok(())
    }
}

impl TreeStore {
    /// Where mount `id`'s source's change feed stood when last followed.
    pub fn mount_cursor(&self, id: u64) -> Result<Option<String>, BoxError> {
        let conn = self.reader();
        Ok(conn
            .cached_row("SELECT sync_cursor FROM mounts WHERE id = ?1", params![id as i64], |row| row.get::<_, Option<String>>(0))
            .optional()?
            .flatten())
    }

    /// Record where mount `id`'s change feed stands (`None`: start again).
    pub fn set_mount_cursor(&self, id: u64, cursor: Option<&str>) -> Result<(), BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        tx.cached_execute("UPDATE mounts SET sync_cursor = ?2 WHERE id = ?1", params![id as i64, cursor])?;
        tx.commit()?;
        Ok(())
    }
}
impl TreeStore {
    pub(super) fn record_external_in(tx: &Transaction<'_>, ino: u64, mount: i64, key: &str, version: &str) -> rusqlite::Result<()> {
        // An entry is known by one inode: one that had this key before (its
        // name was put over this one, or the host used the number again)
        // is known by nothing until its own name is compared.
        tx.cached_execute(
            "UPDATE external_entries SET source_key = 'superseded:' || ino, source_version = ''
             WHERE mount_id = ?1 AND source_key = ?2 AND ino != ?3",
            params![mount, key, ino as i64],
        )?;
        tx.cached_execute(
            "INSERT INTO external_entries (ino, mount_id, source_key, source_version, checked_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(ino) DO UPDATE SET
                 source_key = excluded.source_key,
                 source_version = excluded.source_version,
                 checked_at = excluded.checked_at",
            params![ino as i64, mount, key, version, crate::common::util::unix_now_secs_i64()],
        )?;
        Ok(())
    }

    /// Record what the source of `ino`'s mount says about it now.
    pub fn record_external(&self, ino: u64, key: &str, version: &str) -> Result<(), BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let mount: i64 = tx.cached_row("SELECT mount_id FROM inodes WHERE ino = ?1", params![ino as i64], |row| row.get(0))?;
        Self::record_external_in(&tx, ino, mount, key, version)?;
        tx.commit()?;
        Ok(())
    }

    pub fn external_entry(&self, ino: u64) -> Result<Option<ExternalEntry>, BoxError> {
        let conn = self.reader();
        Ok(conn
            .cached_row(
                "SELECT ino, mount_id, source_key, source_version FROM external_entries WHERE ino = ?1",
                params![ino as i64],
                |row| {
                    Ok(ExternalEntry {
                        ino: row.get::<_, i64>(0)? as u64,
                        mount_id: row.get::<_, i64>(1)? as u64,
                        key: row.get(2)?,
                        version: row.get(3)?,
                    })
                },
            )
            .optional()?)
    }

    /// The entries of `folder` with what their source last said of them, in
    /// one query: a comparison reads the rows of the ones that differ only
    /// (project-review-fixes-2026-12-26.md).
    pub fn children_with_source(&self, folder: u64) -> Result<Vec<KnownChild>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(
            "SELECT d.name, d.child_ino, i.kind, e.source_key, e.source_version
             FROM dir_entries d
             JOIN inodes i ON i.ino = d.child_ino
             LEFT JOIN external_entries e ON e.ino = d.child_ino
             WHERE d.parent_ino = ?1
             ORDER BY d.name",
        )?;
        let rows = stmt.query_map(params![folder as i64], |row| {
            Ok(KnownChild {
                name: row.get(0)?,
                ino: row.get::<_, i64>(1)? as u64,
                kind: Self::int_to_kind(row.get(2)?),
                key: row.get(3)?,
                version: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// The inode of mount `mount_id` its source knows by `key`.
    pub fn external_by_key(&self, mount_id: u64, key: &str) -> Result<Option<u64>, BoxError> {
        let conn = self.reader();
        Ok(conn
            .cached_row(
                "SELECT ino FROM external_entries WHERE mount_id = ?1 AND source_key = ?2",
                params![mount_id as i64, key],
                |row| row.get::<_, i64>(0),
            )
            .optional()?
            .map(|ino| ino as u64))
    }
}
