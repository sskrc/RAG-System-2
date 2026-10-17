//! Moving a name: a rename in its folder, or a move to another one. The Web's
//! rename and move, a share's visitor's rename, WebDAV's MOVE and the AI
//! chat's move each had their own.

use crate::common::fs_error::FsError;
use crate::common::inode::{FileKind, Inode};
use crate::common::metadata::RenameOutcome;
use crate::fsops::effects::Op;
use crate::fsops::mkdir::join;
use crate::fsops::{FileOps, OpCtx};

impl FileOps {
    /// Move `source`, under the name it was reached by (`source.parent_id`
    /// and `source.name`, see [`FileOps::delete`]), to `new_name` in
    /// `new_parent`.
    ///
    /// Taking the name out of its folder is what is asked of the actor:
    /// the folder's Write and the sticky rule, as FUSE's rename, not the
    /// item's own Write (PA-42); and Write on the folder it goes to. A folder
    /// does not go into itself. The new name has to be free, and the old one
    /// still has to point at `source` when the move is made (SE-19).
    pub fn rename(&self, ctx: &OpCtx, source: &Inode, new_parent: u64, new_name: &str) -> Result<(), FsError> {
        crate::common::names::validate_component_name(new_name).map_err(FsError::InvalidName)?;
        let authority = ctx.actor.authority();
        if source.parent_id == 0 {
            return Err(FsError::Denied("Cannot move the root or an unnamed file".to_string()));
        }
        let old_parent = self.inode(source.parent_id)?;
        self.policy().authorize_unlink(&old_parent, source, authority, false)?;
        let destination = self.inode(new_parent)?;
        self.policy().require_write(&destination, authority)?;
        if destination.kind != FileKind::Directory {
            return Err(FsError::NotADirectory);
        }
        if source.parent_id == new_parent && source.name == new_name {
            return Ok(());
        }
        if source.kind == FileKind::Directory && self.is_within(new_parent, source.id)? {
            return Err(FsError::IntoItself);
        }
        self.not_holding_a_mount(source)?;
        let old_path = join(self.path_of(old_parent.id)?.as_deref(), &source.name);
        self.move_name(&old_parent, &source.name, source, &destination, new_name)?;
        self.renamed(source.id, (source.parent_id, &source.name), (new_parent, new_name));
        let new_path = join(self.path_of(new_parent)?.as_deref(), new_name);
        self.audit(ctx, Op::Rename, source.id, &new_path, Some(format!("from {old_path}")));
        Ok(())
    }

    /// Move the name `old_parent/old_name` of `moving` to
    /// `new_parent/new_name` (which must be free), in the source first and
    /// the tree after; nothing is announced.
    pub(crate) fn move_name(
        &self,
        old_parent: &Inode,
        old_name: &str,
        moving: &Inode,
        new_parent: &Inode,
        new_name: &str,
    ) -> Result<(), FsError> {
        if self.metadata().lookup(new_parent.id, new_name).map_err(FsError::from_store)?.is_some() {
            return Err(FsError::already_exists(new_name));
        }
        self.sources().rename(old_parent, old_name, new_parent, new_name, moving, false)?;
        match self
            .metadata()
            .rename_entry_if(old_parent.id, old_name, moving.id, new_parent.id, new_name, None)
            .map_err(FsError::from_store)?
        {
            RenameOutcome::Renamed { .. } => Ok(()),
            RenameOutcome::NameChanged => Err(FsError::Changed),
            RenameOutcome::TargetTaken => Err(FsError::already_exists(new_name)),
            RenameOutcome::TargetNotEmpty => Err(FsError::NotEmpty),
            RenameOutcome::PathTooLong => Err(FsError::PathTooLong),
        }
    }

    /// A folder that holds a mount's root does not move or go: the mount
    /// stays where the settings put it ([`FsError::Busy`]).
    pub(crate) fn not_holding_a_mount(&self, item: &Inode) -> Result<(), FsError> {
        if item.kind != FileKind::Directory {
            return Ok(());
        }
        for mount in self.metadata().list_mounts().map_err(FsError::from_store)? {
            if mount.id != crate::common::inode::NATIVE_MOUNT && mount.attached && self.is_within(mount.root_ino, item.id)? {
                return Err(FsError::Busy);
            }
        }
        Ok(())
    }

    /// Whether `ino` is `folder` or below it, by its parents.
    pub(crate) fn is_within(&self, ino: u64, folder: u64) -> Result<bool, FsError> {
        let mut cursor = ino;
        let mut seen = std::collections::HashSet::new();
        while cursor != 0 && seen.insert(cursor) {
            if cursor == folder {
                return Ok(true);
            }
            let Some(inode) = self.metadata().get_inode(cursor).map_err(FsError::from_store)? else {
                return Ok(false);
            };
            cursor = inode.parent_id;
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use crate::api::test_support::test_state_with_pool;
    use crate::common::event::FsEvent;
    use crate::common::fs_error::FsError;
    use crate::common::inode::{Acl, Permission};
    use crate::common::metadata::{InodeUpdate, ROOT_INODE};
    use crate::fsops::{OpCtx, Source};
    use std::collections::HashMap;

    #[tokio::test]
    async fn a_move_asks_the_folders_and_not_the_item() {
        let (state, pool) = test_state_with_pool();
        let root = OpCtx::user(0, Source::Web);
        let shared = state.files.mkdir(&root, ROOT_INODE, "shared", None).unwrap();
        let mine = state.files.mkdir(&root, ROOT_INODE, "mine", None).unwrap();
        let item = state.files.mkdir(&root, shared.id, "item", None).unwrap();
        let everyone = Acl {
            entries: HashMap::from([("*".to_string(), vec![Permission::Read, Permission::Write])]),
            ..Default::default()
        };
        for folder in [shared.id, mine.id] {
            state.metadata.update_inode(folder, &InodeUpdate { acl: Some(everyone.clone()), ..Default::default() }).unwrap();
        }
        // 14242 may write both folders, and only read the item.
        let reader = Acl { entries: HashMap::from([("*".to_string(), vec![Permission::Read])]), ..Default::default() };
        state.metadata.update_inode(item.id, &InodeUpdate { acl: Some(reader), ..Default::default() }).unwrap();
        let other = OpCtx::user(14242, Source::Web);
        let item = state.metadata.get_inode(item.id).unwrap().unwrap();
        let mut events = state.event_tx.subscribe();
        state.files.rename(&other, &item, mine.id, "moved").unwrap();
        assert!(matches!(events.try_recv().unwrap(), FsEvent::Renamed { new_name, .. } if new_name == "moved"));
        // A folder does not go into itself; a taken name is taken.
        let moved = state.metadata.get_inode(item.id).unwrap().unwrap();
        assert_eq!(state.files.rename(&root, &mine, moved.id, "loop").unwrap_err(), FsError::IntoItself);
        state.files.mkdir(&root, mine.id, "taken", None).unwrap();
        assert_eq!(state.files.rename(&root, &moved, mine.id, "taken").unwrap_err(), FsError::already_exists("taken"));
        // The sticky rule: in a 1777 folder only the owners take a name out.
        state.metadata.update_inode(mine.id, &InodeUpdate { mode: Some(0o1777), ..Default::default() }).unwrap();
        assert!(matches!(state.files.rename(&other, &moved, shared.id, "back"), Err(FsError::NotPermitted(_))));
        let _ = std::fs::remove_dir_all(&pool);
    }
}
