//! Copying an entry, and a folder's tree with it: the Web's copy and
//! WebDAV's COPY. Each had its own (one carried the dead properties and
//! removed a copy that failed half way, the other picked a free name), and
//! only one of them brought the visibility of the folders above along.

use crate::common::fs_error::FsError;
use crate::common::inode::{FileKind, Inode};
use crate::common::metadata::{InodeUpdate, ROOT_INODE};
use crate::fsops::effects::Op;
use crate::fsops::mkdir::join;
use crate::fsops::{FileOps, NewChild, OpCtx};
use std::sync::Arc;

/// What a copy is called.
#[derive(Debug, Clone, Copy)]
pub enum CopyName<'a> {
    /// This name; [`FsError::AlreadyExists`] if it is taken.
    Exact(&'a str),
    /// The source's name, or the first free one of `name copy`,
    /// `name copy 2`, ... (`photo copy.jpg` for a file with an extension).
    Free,
}

/// How much of a folder a copy takes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CopyDepth {
    /// The entry alone: a folder is made empty (WebDAV's `Depth: 0`).
    Entry,
    /// The folder's whole tree.
    Tree,
}

impl FileOps {
    /// Copy `source` into `dest_parent`. The actor sees the source and may
    /// write the folder; a folder does not go into itself, and its whole
    /// tree is measured against the path limit before anything is made
    /// (SE-54). What the actor cannot see below it is not copied (PA-111).
    ///
    /// Each copy is made as anything new in that folder is
    /// ([`NewChild::derive`], with the source's permission bits), keeps the
    /// source's description and extended attributes (not those of a folder
    /// the actor sees only through what is below it, SC-43), and is recorded
    /// as written by the source's writer: a reference in it has to be
    /// readable by the one who wrote it (SR-12). A copy that fails half way
    /// is removed again (PA-111).
    pub async fn copy(
        self: &Arc<Self>,
        ctx: &OpCtx,
        source: u64,
        dest_parent: u64,
        name: CopyName<'_>,
        depth: CopyDepth,
    ) -> Result<Arc<Inode>, FsError> {
        let name = match name {
            CopyName::Exact(name) => Some(name.to_string()),
            CopyName::Free => None,
        };
        let (this, ctx) = (self.clone(), ctx.clone());
        tokio::task::spawn_blocking(move || this.copy_blocking(&ctx, source, dest_parent, name, depth))
            .await
            .map_err(FsError::io)?
    }

    fn copy_blocking(
        &self,
        ctx: &OpCtx,
        source: u64,
        dest_parent: u64,
        name: Option<String>,
        depth: CopyDepth,
    ) -> Result<Arc<Inode>, FsError> {
        let authority = ctx.actor.authority();
        let source = self.inode(source)?;
        if !self.policy().may_see(&source, authority) {
            return Err(FsError::NotFound);
        }
        if source.id == ROOT_INODE {
            return Err(FsError::Denied("Cannot copy the root".to_string()));
        }
        let folder = self.inode(dest_parent)?;
        self.policy().require_write(&folder, authority)?;
        if folder.kind != FileKind::Directory {
            return Err(FsError::NotADirectory);
        }
        if source.kind == FileKind::Directory && self.is_within(dest_parent, source.id)? {
            return Err(FsError::IntoItself);
        }
        let name = match name {
            Some(name) => {
                crate::common::names::validate_component_name(&name).map_err(FsError::InvalidName)?;
                if self.metadata().lookup(dest_parent, &name).map_err(FsError::from_store)?.is_some() {
                    return Err(FsError::already_exists(&name));
                }
                name
            }
            None => self.free_copy_name(dest_parent, &source)?,
        };
        let folder_path = self.path_of(dest_parent)?;
        if source.kind == FileKind::Directory && depth == CopyDepth::Tree {
            if let Some(folder_path) = &folder_path {
                let below = self
                    .metadata()
                    .folder_chain_below(source.id, crate::common::names::MAX_PATH_BYTES, &|inode| {
                        self.policy().may_see(inode, authority)
                    })
                    .map_err(FsError::from_store)?;
                crate::common::names::ensure_tree_fits(folder_path, &name, below).map_err(|_| FsError::PathTooLong)?;
            }
        }
        let top = self.copy_entry(ctx, &source, &folder, &name)?;
        if depth == CopyDepth::Tree && top.kind == FileKind::Directory {
            if let Err(error) = self.fill_copy(ctx, source.id, top.id) {
                if let Err(cleanup) = self.remove_name(ctx, dest_parent, &name, top.id) {
                    tracing::warn!(ino = top.id, %cleanup, "a copy that failed half way could not be removed");
                }
                return Err(error);
            }
        }
        let source_path = self.path_of(source.id)?.unwrap_or_else(|| source.name.clone());
        self.audit(ctx, Op::Copy, top.id, &join(folder_path.as_deref(), &name), Some(format!("from {source_path}")));
        self.inode(top.id)
    }

    /// Fill the copy `copy_folder` of `source_folder` with copies of what is
    /// below it, by a work list of the folders still to fill rather than a
    /// call per level, as deep as a tree may be (SE-54).
    fn fill_copy(&self, ctx: &OpCtx, source_folder: u64, copy_folder: u64) -> Result<(), FsError> {
        let authority = ctx.actor.authority();
        let mut work = vec![(source_folder, copy_folder)];
        while let Some((source_folder, copy_folder)) = work.pop() {
            let folder = self.inode(copy_folder)?;
            for entry in self.metadata().readdir(source_folder).map_err(FsError::from_store)? {
                let Some(child) = self.metadata().get_inode(entry.ino).map_err(FsError::from_store)? else {
                    continue;
                };
                if !self.policy().may_see(&child, authority) || !matches!(child.kind, FileKind::File | FileKind::Directory) {
                    continue;
                }
                let copied = match self.copy_entry(ctx, &child, &folder, &entry.name) {
                    Ok(copied) => copied,
                    // A file whose bytes are not there is left out, not the
                    // whole copy.
                    Err(FsError::NotFound) if child.kind == FileKind::File => {
                        tracing::warn!(ino = child.id, "a file without its content was left out of a copy");
                        continue;
                    }
                    Err(error) => return Err(error),
                };
                if copied.kind == FileKind::Directory {
                    work.push((child.id, copied.id));
                }
            }
        }
        Ok(())
    }

    /// One entry: a file copied whole, a folder made empty.
    fn copy_entry(&self, ctx: &OpCtx, source: &Inode, folder: &Inode, name: &str) -> Result<Arc<Inode>, FsError> {
        let child = NewChild::derive(folder, &ctx.actor, &source.kind, Some(source.mode & 0o777));
        let store = self.metadata();
        let made = match source.kind {
            FileKind::File => {
                let content = self.read(source)?;
                let copied = self.sources().import_file(
                    folder,
                    name,
                    content.path(),
                    false,
                    child.owner_uid,
                    child.owner_gid,
                    child.mode,
                    child.acl,
                )?;
                // The same bytes: what was extracted from the source still
                // describes them, so the pipeline need not extract again.
                if let Some(row) = store.get_rich_metadata(source.id).ok().flatten().filter(|row| row.describes(source)) {
                    if let Err(error) = store.set_rich_metadata(copied.id, copied.content_version, row.json.as_deref()) {
                        tracing::warn!(ino = copied.id, %error, "could not carry the description over to a copy");
                    }
                }
                copied
            }
            FileKind::Directory => {
                if let Some(folder_path) = self.path_of(folder.id)? {
                    crate::common::names::ensure_path_fits(&folder_path, name).map_err(|_| FsError::PathTooLong)?;
                }
                self.sources()
                    .create_directory(folder, name, child.owner_uid, child.owner_gid, child.mode, child.acl)?
            }
            _ => return Err(FsError::Denied("This kind of entry cannot be copied".to_string())),
        };
        let authority = ctx.actor.authority();
        if !source.xattrs.is_empty() && !self.policy().sees_only_through_descendants(source, authority) {
            let update = InodeUpdate {
                set_xattrs: source.xattrs.iter().map(|(key, value)| (key.clone(), value.clone())).collect(),
                ..Default::default()
            };
            store.update_inode(made.id, &update).map_err(FsError::from_store)?;
        }
        let writer = store.get_content_writer(source.id).ok().flatten().unwrap_or(source.owner_uid);
        self.made(&made, folder.id, writer);
        Ok(made)
    }

    /// The source's name if it is free in `folder`, else the first free
    /// `name copy`, `name copy 2`, ...
    fn free_copy_name(&self, folder: u64, source: &Inode) -> Result<String, FsError> {
        let taken = |name: &str| self.metadata().lookup(folder, name).map(|found| found.is_some()).map_err(FsError::from_store);
        if !taken(&source.name)? {
            return Ok(source.name.clone());
        }
        for index in 1..10_000 {
            let candidate = copy_name(&source.name, source.kind == FileKind::File, index);
            if !taken(&candidate)? {
                return Ok(candidate);
            }
        }
        Err(FsError::already_exists(&source.name))
    }
}

/// The `index`th copy's name of `name`: `photo copy.jpg`, `photo copy 2.jpg`
/// for a file with an extension, `notes copy 2` otherwise.
fn copy_name(name: &str, is_file: bool, index: usize) -> String {
    let suffix = if index == 1 { " copy".to_string() } else { format!(" copy {index}") };
    match name.rsplit_once('.') {
        Some((stem, ext)) if is_file && !stem.is_empty() && !ext.is_empty() => format!("{stem}{suffix}.{ext}"),
        _ => format!("{name}{suffix}"),
    }
}

#[cfg(test)]
mod tests {
    use super::{copy_name, CopyDepth, CopyName};
    use crate::api::test_support::test_state_with_pool;
    use crate::common::fs_error::FsError;
    use crate::common::metadata::{InodeUpdate, ROOT_INODE};
    use crate::fsops::{OpCtx, Origin, Source};

    #[test]
    fn a_copy_is_named_after_its_source() {
        assert_eq!(copy_name("photo.jpg", true, 1), "photo copy.jpg");
        assert_eq!(copy_name("photo.jpg", true, 2), "photo copy 2.jpg");
        assert_eq!(copy_name("v1.2", false, 1), "v1.2 copy");
        assert_eq!(copy_name(".env", true, 1), ".env copy");
    }

    #[tokio::test]
    async fn a_tree_is_copied_with_its_writer_and_attributes_and_a_free_name() {
        let (state, pool) = test_state_with_pool();
        let root = OpCtx::user(0, Source::Web);
        let album = state.files.mkdir(&root, ROOT_INODE, "album", None).unwrap();
        let inner = state.files.mkdir(&root, album.id, "inner", None).unwrap();
        let source = pool.join("photo");
        std::fs::write(&source, b"jpeg").unwrap();
        let plan = state.files.plan_create(&OpCtx::user(0, Source::Web), inner.id, "a.jpg", false).unwrap();
        let photo = state.files.commit_create(&root, &plan, Origin::Kept(&source)).await.unwrap().inode;
        state.metadata.note_content_writer(photo.id, 1234).unwrap();
        state
            .metadata
            .update_inode(photo.id, &InodeUpdate { set_xattrs: vec![("user.note".to_string(), b"x".to_vec())], ..Default::default() })
            .unwrap();

        let copied = state.files.copy(&root, album.id, ROOT_INODE, CopyName::Free, CopyDepth::Tree).await.unwrap();
        assert_eq!(copied.name, "album copy");
        let inner_copy = state.metadata.lookup(copied.id, "inner").unwrap().unwrap();
        let photo_copy = state.metadata.lookup(inner_copy, "a.jpg").unwrap().unwrap();
        let photo_copy = state.metadata.get_inode(photo_copy).unwrap().unwrap();
        assert_ne!(photo_copy.file_uuid, photo.file_uuid);
        assert_eq!(photo_copy.xattrs.get("user.note").map(Vec::as_slice), Some(&b"x"[..]));
        assert_eq!(state.metadata.get_content_writer(photo_copy.id).unwrap(), Some(1234));

        // Depth 0 makes the folder alone; a taken exact name is taken; a
        // folder does not go into itself.
        let empty = state.files.copy(&root, album.id, ROOT_INODE, CopyName::Exact("bare"), CopyDepth::Entry).await.unwrap();
        assert!(state.metadata.readdir(empty.id).unwrap().is_empty());
        assert_eq!(
            state.files.copy(&root, album.id, ROOT_INODE, CopyName::Exact("bare"), CopyDepth::Tree).await.unwrap_err(),
            FsError::already_exists("bare")
        );
        assert_eq!(
            state.files.copy(&root, album.id, inner.id, CopyName::Free, CopyDepth::Tree).await.unwrap_err(),
            FsError::IntoItself
        );
        let _ = std::fs::remove_dir_all(&pool);
    }
}
