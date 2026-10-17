//! Making folders: one folder ([`FileOps::mkdir`]) and a chain of them
//! ([`FileOps::mkdir_p`]). The Web, a share's visitors, WebDAV's MKCOL, the
//! folders of an upload and the AI chat made them with five copies of the
//! same steps; the upload's announced each folder as a file, so the RAG and
//! photo workers looked for a blob that was never there (AR-13).

use crate::common::fs_error::FsError;
use crate::common::inode::{FileKind, Inode};
use crate::fsops::effects::Op;
use crate::fsops::{FileOps, NewChild, OpCtx};
use std::sync::Arc;

/// What [`FileOps::mkdir_p`] did: the last folder of the chain, and the
/// folders it made on the way (in order; the ones that were there are not
/// in it).
#[derive(Debug)]
pub struct FolderChain {
    pub folder: Arc<Inode>,
    pub created: Vec<Arc<Inode>>,
}

impl FileOps {
    /// Make the folder `name` in `parent`, with what [`NewChild::derive`]
    /// gives it and `mode` if the caller asked for one.
    ///
    /// The actor needs Write on `parent`; a `parent` it cannot see is
    /// [`FsError::NotFound`]. A name already taken is
    /// [`FsError::AlreadyExists`], whatever holds it.
    pub fn mkdir(&self, ctx: &OpCtx, parent: u64, name: &str, mode: Option<u32>) -> Result<Arc<Inode>, FsError> {
        crate::common::names::validate_component_name(name).map_err(FsError::InvalidName)?;
        let parent = self.inode(parent)?;
        self.policy().require_write(&parent, ctx.actor.authority())?;
        if parent.kind != FileKind::Directory {
            return Err(FsError::NotADirectory);
        }
        if self.metadata().lookup(parent.id, name).map_err(FsError::from_store)?.is_some() {
            return Err(FsError::already_exists(name));
        }
        let parent_path = self.path_of(parent.id)?;
        if let Some(parent_path) = &parent_path {
            crate::common::names::ensure_path_fits(parent_path, name).map_err(|_| FsError::PathTooLong)?;
        }
        let child = NewChild::derive(&parent, &ctx.actor, &FileKind::Directory, mode);
        let folder = self
            .sources()
            .create_directory(&parent, name, child.owner_uid, child.owner_gid, child.mode, child.acl)?;
        let path = join(parent_path.as_deref(), name);
        self.announce_created(ctx, Op::Mkdir, &folder, parent.id, &path);
        Ok(folder)
    }

    /// Walk `names` down from `parent`, making each folder that is not there
    /// (`mkdir -p`). A folder that is there is gone into when the actor can
    /// see it; anything else under the name, or a folder it cannot see, is
    /// [`FsError::AlreadyExists`]: the name is taken, and nothing of what
    /// holds it is used (security-review-fixes-2026-10-07.md SC-34).
    ///
    /// Write is needed only where a folder is made. Another request making
    /// the same folder at the same moment (two files of one folder upload)
    /// is not an error: its folder is gone into.
    pub fn mkdir_p(&self, ctx: &OpCtx, parent: u64, names: &[&str]) -> Result<FolderChain, FsError> {
        let authority = ctx.actor.authority();
        let mut folder = self.inode(parent)?;
        if !self.policy().may_see(&folder, authority) {
            return Err(FsError::NotFound);
        }
        if folder.kind != FileKind::Directory {
            return Err(FsError::NotADirectory);
        }
        let mut created = Vec::new();
        for name in names {
            crate::common::names::validate_component_name(name).map_err(FsError::InvalidName)?;
            folder = match self.existing_folder(&folder, name, authority)? {
                Some(existing) => existing,
                None => match self.mkdir(ctx, folder.id, name, None) {
                    Ok(made) => {
                        created.push(made.clone());
                        made
                    }
                    Err(FsError::AlreadyExists { .. }) => self
                        .existing_folder(&folder, name, authority)?
                        .ok_or_else(|| FsError::already_exists(name))?,
                    Err(error) => return Err(error),
                },
            };
        }
        Ok(FolderChain { folder, created })
    }

    /// The folder `name` in `folder` if it is one `authority` sees; `None` if
    /// the name is free, and [`FsError::AlreadyExists`] if something else
    /// holds it.
    fn existing_folder(&self, folder: &Inode, name: &str, authority: u32) -> Result<Option<Arc<Inode>>, FsError> {
        let Some(ino) = self.metadata().lookup(folder.id, name).map_err(FsError::from_store)? else {
            return Ok(None);
        };
        match self.metadata().get_inode(ino).map_err(FsError::from_store)? {
            Some(child) if child.kind == FileKind::Directory && self.policy().may_see(&child, authority) => {
                Ok(Some(child))
            }
            _ => Err(FsError::already_exists(name)),
        }
    }

    pub(crate) fn inode(&self, ino: u64) -> Result<Arc<Inode>, FsError> {
        self.metadata().get_inode(ino).map_err(FsError::from_store)?.ok_or(FsError::NotFound)
    }

    /// The path of `ino`, or `None` for an inode with no path on record (a
    /// synthetic folder of a mount): nothing to measure, and the audit row
    /// names it by its name.
    pub(crate) fn path_of(&self, ino: u64) -> Result<Option<String>, FsError> {
        self.metadata().get_path(ino).map_err(FsError::from_store)
    }
}

/// `name` in the folder at `parent_path`.
pub(crate) fn join(parent_path: Option<&str>, name: &str) -> String {
    match parent_path {
        Some(parent) => format!("{}/{name}", parent.trim_end_matches('/')),
        None => name.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use crate::api::test_support::test_state_with_pool;
    use crate::common::event::FsEvent;
    use crate::common::fs_error::FsError;
    use crate::common::inode::{Acl, Permission};
    use crate::common::metadata::ROOT_INODE;
    use crate::common::metadata::InodeUpdate;
    use crate::fsops::{OpCtx, Source};
    use std::collections::HashMap;

    #[tokio::test]
    async fn a_chain_of_folders_is_announced_as_folders() {
        let (state, pool) = test_state_with_pool();
        let mut events = state.event_tx.subscribe();
        let ctx = OpCtx::user(0, Source::Web);
        let chain = state.files.mkdir_p(&ctx, ROOT_INODE, &["2026", "09"]).unwrap();
        assert_eq!(chain.created.len(), 2);
        // The tree's news of readers comes between (AclUpdated).
        let mut told = std::iter::from_fn(|| events.try_recv().ok()).filter(|event| !matches!(event, FsEvent::AclUpdated { .. }));
        for made in &chain.created {
            match told.next().unwrap() {
                FsEvent::DirectoryCreated { ino, .. } => assert_eq!(ino, made.id),
                other => panic!("a folder was announced as {other:?}"),
            }
        }
        // Again: nothing is made, and the same folder comes back.
        let again = state.files.mkdir_p(&ctx, ROOT_INODE, &["2026", "09"]).unwrap();
        assert!(again.created.is_empty());
        assert_eq!(again.folder.id, chain.folder.id);
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[tokio::test]
    async fn a_name_held_by_what_the_actor_cannot_use_is_taken() {
        let (state, pool) = test_state_with_pool();
        let root = OpCtx::user(0, Source::Web);
        let shared = state.files.mkdir(&root, ROOT_INODE, "shared", None).unwrap();
        let private = state.files.mkdir(&root, shared.id, "private", None).unwrap();
        let everyone = Acl {
            entries: HashMap::from([("*".to_string(), vec![Permission::Read, Permission::Write])]),
            ..Default::default()
        };
        state
            .metadata
            .update_inode(shared.id, &InodeUpdate { acl: Some(everyone), ..Default::default() })
            .unwrap();
        let stranger = OpCtx::user(14242, Source::Web);
        assert_eq!(
            state.files.mkdir_p(&stranger, shared.id, &["private", "x"]).unwrap_err(),
            FsError::already_exists("private")
        );
        assert!(state.metadata.lookup(private.id, "x").unwrap().is_none());
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[tokio::test]
    async fn a_folder_is_made_only_where_the_actor_may_write() {
        let (state, pool) = test_state_with_pool();
        let stranger = OpCtx::user(14242, Source::Web);
        // The root is uid 0's; others may read it.
        assert!(matches!(state.files.mkdir(&stranger, ROOT_INODE, "x", None), Err(FsError::Denied(_))));
        let root = OpCtx::user(0, Source::Web);
        let hidden = state.files.mkdir(&root, ROOT_INODE, "hidden", None).unwrap();
        assert_eq!(state.files.mkdir(&stranger, hidden.id, "x", None).unwrap_err(), FsError::NotFound);
        assert_eq!(state.files.mkdir_p(&stranger, hidden.id, &["x"]).unwrap_err(), FsError::NotFound);
        // Write in the ACL is enough, and the chain goes through a folder
        // it may only read.
        let acl = Acl {
            entries: HashMap::from([("14242".to_string(), vec![Permission::Read, Permission::Write])]),
            ..Default::default()
        };
        state
            .metadata
            .update_inode(hidden.id, &InodeUpdate { acl: Some(acl), ..Default::default() })
            .unwrap();
        let made = state.files.mkdir_p(&stranger, ROOT_INODE, &["hidden", "x"]).unwrap();
        assert_eq!(made.folder.owner_uid, 14242);
        assert_eq!(state.files.mkdir(&root, ROOT_INODE, "../x", None).unwrap_err(), FsError::InvalidName(
            "Invalid name '../x': contains a path separator, a control character or a non-character".to_string()
        ));
        let _ = std::fs::remove_dir_all(&pool);
    }
}
