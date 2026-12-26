//! Inodes read, made and changed: by number and uuid, saved whole or by
//! column, made with their first name, removed; and the ones no name reaches.

use super::*;

impl TreeStore {
    pub fn get_inode(&self, ino: u64) -> Result<Option<Arc<Inode>>, BoxError> {
        let as_of = self.db.settled();
        if let Some(inode) = as_of.and_then(|now| self.recent.inode(now, ino)) {
            return Ok(Some(inode));
        }
        let inode = Self::load_inode(&self.reader(), ino)?.map(Arc::new);
        if let (Some(as_of), Some(inode)) = (as_of, &inode) {
            self.recent.keep_inode(as_of, inode);
        }
        Ok(inode)
    }

    pub fn get_inode_by_uuid(&self, uuid: &str) -> Result<Option<Arc<Inode>>, BoxError> {
        let conn = self.reader();
        let ino: Option<i64> = conn
            .cached_row(
                "SELECT ino FROM inodes WHERE uuid = ?1",
                params![uuid],
                |row| row.get(0),
            )
            .optional()?;
        match ino {
            Some(ino) => Ok(Self::load_inode(&conn, ino as u64)?.map(Arc::new)),
            None => Ok(None),
        }
    }

    pub fn get_inodes(&self, inos: &[u64]) -> Result<Vec<Arc<Inode>>, BoxError> {
        let ids: Vec<i64> = inos.iter().map(|i| *i as i64).collect();
        let conn = self.reader();
        Ok(Self::load_inodes(&conn, &ids)?
            .into_iter()
            .map(Arc::new)
            .collect())
    }

    pub fn save_inode(&self, inode: Arc<Inode>) -> Result<(), BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let before = Self::principals_of(&tx, inode.id)?;
        Self::save_inode_in(&tx, &inode)?;
        let changed = Self::visibility_after_change(&tx, inode.id, &before)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(())
    }

    /// Only the given columns, in one transaction, against the row as it is
    /// then (PA-86).
    pub fn update_inode(&self, ino: u64, update: &crate::common::metadata::InodeUpdate) -> Result<bool, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let before = (update.owner_uid.is_some() || update.acl.is_some()).then(|| Self::principals_of(&tx, ino)).transpose()?;
        let found = Self::update_inode_in(&tx, ino, update)?;
        let changed = match before {
            Some(before) => Self::visibility_after_change(&tx, ino, &before)?,
            None => Vec::new(),
        };
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(found)
    }

    /// The native store's inodes no name reaches (a file that was open when
    /// its last name went, then a crash). An external mount's are not among
    /// them: its root has no name while the mount is detached, and the
    /// others wait to be found under another name
    /// ([`Self::list_waiting_external_inodes`]).
    pub fn list_nameless_inodes(&self) -> Result<Vec<u64>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT i.ino FROM inodes i
             WHERE i.ino != ?1
               AND i.mount_id = ?2
               AND NOT EXISTS (SELECT 1 FROM dir_entries d WHERE d.child_ino = i.ino)
             ORDER BY i.ino",
        )?;
        let inos = stmt
            .query_map(params![ROOT_INODE as i64, crate::common::inode::NATIVE_MOUNT as i64], |row| row.get::<_, i64>(0))?
            .map(|ino| ino.map(|ino| ino as u64))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(inos)
    }

    /// The inodes of external mounts that no name reaches and that are not
    /// a mount's root: their source took their name away, and they were
    /// waiting to be found under another one when the server stopped.
    pub fn list_waiting_external_inodes(&self) -> Result<Vec<u64>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare(
            "SELECT i.ino FROM inodes i
             WHERE i.mount_id != ?1
               AND NOT EXISTS (SELECT 1 FROM dir_entries d WHERE d.child_ino = i.ino)
               AND NOT EXISTS (SELECT 1 FROM mounts m WHERE m.root_ino = i.ino)
             ORDER BY i.ino",
        )?;
        let inos = stmt
            .query_map(params![crate::common::inode::NATIVE_MOUNT as i64], |row| row.get::<_, i64>(0))?
            .map(|ino| ino.map(|ino| ino as u64))
            .collect::<Result<Vec<_>, _>>()?;
        Ok(inos)
    }

    /// Make `inode` and name it `parent/name`, in one transaction. It is in
    /// its folder's mount, whatever the caller set: the content of a folder's
    /// children comes from where the folder's does (a mount's root is made
    /// by `create_mount_root`).
    pub fn create_linked_inode(&self, inode: Arc<Inode>, parent: u64, name: &str) -> Result<(), BoxError> {
        self.create_linked(inode, parent, name, None, None)
    }

    /// [`Self::create_linked_inode`] for a file `writer` makes: the last
    /// writer of its content ([`Self::note_content_writer`]) from the start.
    pub fn create_linked_file(&self, inode: Arc<Inode>, parent: u64, name: &str, writer: u32) -> Result<(), BoxError> {
        self.create_linked(inode, parent, name, None, Some(writer))
    }

    /// [`Self::create_linked_inode`] for an entry of a mount's source, with
    /// what the source knows it by (`external_entries`).
    pub fn create_linked_external(
        &self,
        inode: Arc<Inode>,
        parent: u64,
        name: &str,
        key: &str,
        version: &str,
    ) -> Result<(), BoxError> {
        self.create_linked(inode, parent, name, Some((key, version)), None)
    }

    fn create_linked(
        &self,
        inode: Arc<Inode>,
        parent: u64,
        name: &str,
        external: Option<(&str, &str)>,
        writer: Option<u32>,
    ) -> Result<(), BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)?.is_some() {
            return Err(crate::common::fs_error::FsError::already_exists(name).into());
        }
        let mount: i64 = tx.cached_row("SELECT mount_id FROM inodes WHERE ino = ?1", params![parent as i64], |row| row.get(0))?;
        let mut inode = (*inode).clone();
        inode.mount_id = mount as u64;
        Self::save_inode_in(&tx, &inode)?;
        if let Some(writer) = writer {
            Self::set_content_writer_in(&tx, inode.id, writer)?;
        }
        if let Some((key, version)) = external {
            Self::record_external_in(&tx, inode.id, mount, key, version)?;
        }
        Self::link_child_in(&tx, parent, name, inode.id)?;
        let changed = Self::visibility_after_naming(&tx, parent, inode.id)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(())
    }
    pub fn remove_inode(&self, ino: u64) -> Result<(), BoxError> {
        // dir_entries (both sides), inode_paths, acls, xattrs, the visibility
        // set and the media metadata cascade from this row.
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let parents = Self::parents_of(&tx, ino)?;
        let put_in = Self::principals_of(&tx, ino)?;
        tx.cached_execute("DELETE FROM inodes WHERE ino = ?1", params![ino as i64])?;
        let mut changed = Vec::new();
        for parent in parents {
            changed.extend(Self::visibility_after_leaving(&tx, parent, &put_in)?);
        }
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(())
    }
}
