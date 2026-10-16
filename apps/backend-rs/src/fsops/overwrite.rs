//! Writing a copy or a move over a name that is taken (WebDAV's
//! `Overwrite: T`). The old entry steps aside under a hidden name, and goes
//! only once what replaces it is in; if that fails, it comes back. It used to
//! be deleted first, so a failed move or copy lost both (PA-10).

use crate::common::fs_error::FsError;
use crate::common::inode::{FileKind, Inode};
use crate::common::metadata::RenameOutcome;
use crate::fsops::effects::Op;
use crate::fsops::mkdir::join;
use crate::fsops::{FileOps, OpCtx};
use std::sync::Arc;

/// An entry stepped aside for what replaces it.
#[derive(Debug)]
pub struct SetAside {
    parent: u64,
    name: String,
    hidden: String,
    inode: Inode,
}

impl FileOps {
    /// Step `existing`, at `parent/name`, out of the way. Replacing it is
    /// deleting it: the same rights as a delete, asked before anything moves
    /// (PA-8). The hidden name is not announced: the entry comes back under
    /// its own name, or is deleted.
    pub fn set_aside(&self, ctx: &OpCtx, parent: u64, name: &str, existing: &Inode) -> Result<SetAside, FsError> {
        let folder = self.inode(parent)?;
        self.policy().authorize_unlink(&folder, existing, ctx.actor.authority(), true)?;
        let hidden = format!(".dav-replaced-{}", uuid::Uuid::new_v4());
        match self
            .metadata()
            .rename_entry_if(parent, name, existing.id, parent, &hidden, None)
            .map_err(FsError::from_store)?
        {
            RenameOutcome::Renamed { .. } => {}
            RenameOutcome::NameChanged => return Err(FsError::Changed),
            RenameOutcome::PathTooLong => return Err(FsError::PathTooLong),
            RenameOutcome::TargetTaken | RenameOutcome::TargetNotEmpty => return Err(FsError::already_exists(&hidden)),
        }
        let mut inode = existing.clone();
        inode.parent_id = parent;
        inode.name = hidden.clone();
        Ok(SetAside { parent, name: name.to_string(), hidden, inode })
    }

    /// What replaced the entry is in: the entry goes, recorded under the
    /// name it had.
    pub async fn drop_set_aside(self: &Arc<Self>, ctx: &OpCtx, aside: SetAside) -> Result<(), FsError> {
        let (this, ctx) = (self.clone(), ctx.clone());
        tokio::task::spawn_blocking(move || {
            this.remove_name(&ctx, aside.parent, &aside.hidden, aside.inode.id)?;
            if aside.inode.kind == FileKind::Directory {
                this.unnamed(&aside.inode, aside.parent, &aside.name, true);
            }
            let path = join(this.path_of(aside.parent)?.as_deref(), &aside.name);
            this.audit(&ctx, Op::Delete, aside.inode.id, &path, Some("replaced".to_string()));
            Ok(())
        })
        .await
        .map_err(FsError::io)?
    }

    /// What was to replace the entry failed: it comes back under its name.
    pub fn restore(&self, aside: SetAside) -> Result<(), FsError> {
        match self
            .metadata()
            .rename_entry_if(aside.parent, &aside.hidden, aside.inode.id, aside.parent, &aside.name, None)
            .map_err(FsError::from_store)?
        {
            RenameOutcome::Renamed { .. } => Ok(()),
            _ => Err(FsError::Changed),
        }
    }
}
