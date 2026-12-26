//! A folder's names: looked up and listed, linked, taken out and moved,
//! by name or as the inode the caller authorized (SE-19).

use super::*;

impl TreeStore {
    /// Take the name `parent/name` away from `expected`, keeping the inode
    /// and everything below it (a host folder's entry that may have moved,
    /// see `FileOps::reconcile_folder`). False when the name is not
    /// `expected`'s.
    pub fn detach_name(&self, parent: u64, name: &str, expected: u64) -> Result<bool, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)? != Some(expected) {
            return Ok(false);
        }
        let put_in = Self::principals_of(&tx, expected)?;
        Self::unlink_entry_in(&tx, parent, name)?;
        let changed = Self::visibility_after_leaving(&tx, parent, &put_in)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(true)
    }

    pub fn link_child(&self, parent: u64, name: &str, child: u64) -> Result<(), BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)?.is_some() {
            return Err(crate::common::fs_error::FsError::already_exists(name).into());
        }
        Self::link_child_in(&tx, parent, name, child)?;
        let changed = Self::visibility_after_naming(&tx, parent, child)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(())
    }

    pub fn link_existing_child(&self, parent: u64, name: &str, child: u64) -> Result<bool, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)?.is_some() {
            return Err(crate::common::fs_error::FsError::already_exists(name).into());
        }
        if Self::names_of(&tx, child)? == 0 {
            return Ok(false);
        }
        Self::link_child_in(&tx, parent, name, child)?;
        let changed = Self::visibility_after_naming(&tx, parent, child)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(true)
    }
    // --- Directory tree ---------------------------------------------------

    pub fn lookup(&self, parent: u64, name: &str) -> Result<Option<u64>, BoxError> {
        let as_of = self.db.settled();
        if let Some(child) = as_of.and_then(|now| self.recent.name(now, parent, name)) {
            return Ok(child);
        }
        let child = Self::entry_child(&self.reader(), parent, name)?;
        if let Some(as_of) = as_of {
            self.recent.keep_name(as_of, parent, name, child);
        }
        Ok(child)
    }

    pub fn readdir(&self, parent: u64) -> Result<Vec<DirEntry>, BoxError> {
        let conn = self.reader();
        let mut stmt = conn.prepare_cached(
            "SELECT name, child_ino FROM dir_entries WHERE parent_ino = ?1 ORDER BY name",
        )?;
        let rows = stmt.query_map(params![parent as i64], |row| {
            Ok(DirEntry {
                name: row.get(0)?,
                ino: row.get::<_, i64>(1)? as u64,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }


    #[cfg(test)]
    pub fn unlink_child(&self, parent: u64, name: &str) -> Result<Option<u64>, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let Some(child) = Self::entry_child(&tx, parent, name)? else {
            return Ok(None);
        };
        let put_in = Self::principals_of(&tx, child)?;
        Self::unlink_entry_in(&tx, parent, name)?;
        let changed = Self::visibility_after_leaving(&tx, parent, &put_in)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(Some(child))
    }

    pub fn unlink_child_if(
        &self,
        parent: u64,
        name: &str,
        expected: u64,
    ) -> Result<UnlinkOutcome, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)? != Some(expected) {
            return Ok(UnlinkOutcome::NameChanged);
        }
        if Self::kind_of(&tx, expected)? == Some(FileKind::Directory)
            && Self::entries_of(&tx, expected)? > 0
        {
            return Ok(UnlinkOutcome::NotEmpty);
        }
        let put_in = Self::principals_of(&tx, expected)?;
        Self::unlink_entry_in(&tx, parent, name)?;
        // Counted after the name went, in the same transaction: a name added
        // or removed by anything else is in the number or cannot be.
        let last_name = Self::names_of(&tx, expected)? == 0;
        let changed = Self::visibility_after_leaving(&tx, parent, &put_in)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(UnlinkOutcome::Removed { last_name })
    }

    /// [`Self::unlink_child_if`] for several names of one folder in one
    /// transaction, each its own outcome in the order given. None of them is
    /// a folder's. A transaction and a new look at who sees the folder for
    /// every file made a delete of many files slow by the square of them
    /// (project-review-fixes-2026-12-26.md).
    pub fn unlink_files_if(&self, parent: u64, files: &[(&str, u64)]) -> Result<Vec<UnlinkOutcome>, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let mut outcomes = Vec::with_capacity(files.len());
        let mut put_in = BTreeSet::new();
        for (name, expected) in files {
            if Self::entry_child(&tx, parent, name)? != Some(*expected) {
                outcomes.push(UnlinkOutcome::NameChanged);
                continue;
            }
            put_in.extend(Self::principals_of(&tx, *expected)?);
            Self::unlink_entry_in(&tx, parent, name)?;
            outcomes.push(UnlinkOutcome::Removed { last_name: Self::names_of(&tx, *expected)? == 0 });
        }
        let changed = Self::visibility_after_leaving(&tx, parent, &put_in)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(outcomes)
    }

    pub fn remove_empty_directory(
        &self,
        parent: u64,
        name: &str,
        expected: u64,
    ) -> Result<RemoveDirOutcome, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, parent, name)? != Some(expected) {
            return Ok(RemoveDirOutcome::NameChanged);
        }
        if Self::kind_of(&tx, expected)? != Some(FileKind::Directory) {
            return Ok(RemoveDirOutcome::NotADirectory);
        }
        if Self::entries_of(&tx, expected)? > 0 {
            return Ok(RemoveDirOutcome::NotEmpty);
        }
        let put_in = Self::principals_of(&tx, expected)?;
        Self::unlink_entry_in(&tx, parent, name)?;
        Self::delete_inode_row(&tx, expected)?;
        let changed = Self::visibility_after_leaving(&tx, parent, &put_in)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(RemoveDirOutcome::Removed)
    }

    #[cfg(test)]
    pub fn rename_entry(
        &self,
        old_parent: u64,
        old_name: &str,
        new_parent: u64,
        new_name: &str,
    ) -> Result<(), BoxError> {
        if old_parent == new_parent && old_name == new_name {
            return Ok(());
        }
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        let Some(child) = Self::entry_child(&tx, old_parent, old_name)? else {
            return Err(format!("'{old_name}' not found in directory {old_parent}").into());
        };
        if Self::entry_child(&tx, new_parent, new_name)?.is_some() {
            return Err(crate::common::fs_error::FsError::already_exists(new_name).into());
        }
        Self::rename_in(&tx, child, (old_parent, old_name), (new_parent, new_name))?;
        let changed = Self::visibility_after_move(&tx, child, old_parent, new_parent)?;
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(())
    }

    pub fn rename_entry_if(
        &self,
        old_parent: u64,
        old_name: &str,
        expected: u64,
        new_parent: u64,
        new_name: &str,
        replaces: Option<u64>,
    ) -> Result<RenameOutcome, BoxError> {
        let mut conn = self.writer();
        let tx = crate::stores::db::begin_write(&mut conn)?;
        if Self::entry_child(&tx, old_parent, old_name)? != Some(expected) {
            return Ok(RenameOutcome::NameChanged);
        }
        if old_parent == new_parent && old_name == new_name {
            return Ok(RenameOutcome::Renamed { replaced: None });
        }
        let mut replaced = None;
        let mut replaced_put_in = BTreeSet::new();
        if let Some(target) = Self::entry_child(&tx, new_parent, new_name)? {
            if replaces != Some(target) {
                return Ok(RenameOutcome::TargetTaken);
            }
            if target == expected {
                // Two names of one inode: nothing to do.
                return Ok(RenameOutcome::Renamed { replaced: None });
            }
            let is_directory = Self::kind_of(&tx, target)? == Some(FileKind::Directory);
            if is_directory && Self::entries_of(&tx, target)? > 0 {
                return Ok(RenameOutcome::TargetNotEmpty);
            }
            replaced_put_in = Self::principals_of(&tx, target)?;
            Self::unlink_entry_in(&tx, new_parent, new_name)?;
            let last_name = if is_directory {
                Self::delete_inode_row(&tx, target)?;
                true
            } else {
                Self::names_of(&tx, target)? == 0
            };
            replaced = Some(ReplacedName { ino: target, last_name });
        }
        match Self::rename_in(&tx, expected, (old_parent, old_name), (new_parent, new_name)) {
            Ok(()) => {}
            // The transaction goes with it: a name already put out of the
            // way comes back.
            Err(error) if error.downcast_ref::<crate::common::fs_error::FsError>() == Some(&crate::common::fs_error::FsError::PathTooLong) => {
                return Ok(RenameOutcome::PathTooLong);
            }
            Err(error) => return Err(error),
        }
        let mut changed = Self::visibility_after_move(&tx, expected, old_parent, new_parent)?;
        changed.extend(Self::visibility_after_leaving(&tx, new_parent, &replaced_put_in)?);
        tx.commit()?;
        drop(conn);
        self.announce_visibility(changed);
        Ok(RenameOutcome::Renamed { replaced })
    }
    // --- Bulk retrieval -----------------------------------------------------

    pub fn get_children_metadata(&self, parent_ino: u64) -> Result<Vec<Arc<Inode>>, BoxError> {
        let conn = self.reader();
        let entries: Vec<(String, i64)> = {
            let mut stmt = conn.prepare_cached(
                "SELECT name, child_ino FROM dir_entries WHERE parent_ino = ?1 ORDER BY name",
            )?;
            let rows = stmt.query_map(params![parent_ino as i64], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let ids: Vec<i64> = entries.iter().map(|(_, ino)| *ino).collect();
        let loaded: HashMap<i64, Inode> = Self::load_inodes(&conn, &ids)?
            .into_iter()
            .map(|inode| (inode.id as i64, inode))
            .collect();
        let mut out = Vec::with_capacity(entries.len());
        for (name, ino) in entries {
            // Two names of one inode in this folder (hard links) are two
            // entries: listing the first only left `rm -r` unable to empty
            // the folder.
            if let Some(inode) = loaded.get(&ino) {
                // Present each child under the name it has in *this* directory.
                let mut inode = inode.clone();
                inode.parent_id = parent_ino;
                inode.name = name;
                out.push(Arc::new(inode));
            }
        }
        Ok(out)
    }
}
