//! Taking a name out of the tree, and a folder's tree with it: the Web's
//! delete, a share's visitor's, WebDAV's DELETE, the AI chat's, and what an
//! overwrite does to the name it replaces.

use crate::common::fs_error::FsError;
use crate::common::inode::{FileKind, Inode, NATIVE_MOUNT};
use crate::common::metadata::{RemoveDirOutcome, UnlinkOutcome, ROOT_INODE};
use crate::fsops::effects::Op;
use crate::fsops::mkdir::join;
use crate::fsops::{FileOps, OpCtx};
use crate::storage::tree::KnownChild;
use std::collections::HashMap;
use std::sync::Arc;

/// How many files of a folder being deleted go in one transaction: one entry
/// at a time wrote, and waited for the writer, once per file; a whole folder
/// at once would hold the writer for as long as the folder is large.
const DELETE_TOGETHER: usize = 100;

impl FileOps {
    /// Take `target` out of the tree under the name it was reached by
    /// (`target.parent_id` and `target.name`: an inode read from the store
    /// carries its first name, and a caller that went through another one,
    /// a share's walk (SE-2), passes a copy with that one set).
    ///
    /// The actor may take the name out of the folder (Write, and the sticky
    /// rule), and everything below a folder, looked at before anything goes
    /// (PA-8) and again as the walk reaches it (SE-20). An inode without a
    /// name (unlinked while still open, PA-69) has no folder to decide who
    /// may remove it, and inode numbers are sequential: only an admin may
    /// (security-review-fixes-2026-10-06.md SR-50).
    pub async fn delete(self: &Arc<Self>, ctx: &OpCtx, target: &Inode) -> Result<(), FsError> {
        let (this, ctx, target) = (self.clone(), ctx.clone(), target.clone());
        tokio::task::spawn_blocking(move || this.delete_blocking(&ctx, &target)).await.map_err(FsError::io)?
    }

    fn delete_blocking(&self, ctx: &OpCtx, target: &Inode) -> Result<(), FsError> {
        let authority = ctx.actor.authority();
        if target.id == ROOT_INODE {
            return Err(FsError::Denied("Cannot delete the root directory".to_string()));
        }
        if target.parent_id == 0 {
            if !self.policy().is_admin(authority) {
                return Err(if self.policy().may_see(target, authority) {
                    FsError::Denied("Only an administrator can remove an unnamed file".to_string())
                } else {
                    FsError::NotFound
                });
            }
            // A detached mount's root has no name either: it goes with its
            // mount (`delete_mount`), not on its own.
            if self.metadata().list_mounts().map_err(FsError::from_store)?.iter().any(|mount| mount.root_ino == target.id) {
                return Err(FsError::Busy);
            }
            self.lifecycle().last_name_gone(target.id);
            self.unnamed(target, 0, &target.name, true);
            self.audit(ctx, Op::Delete, target.id, &target.name, Some("unnamed".to_string()));
            return Ok(());
        }
        let parent = self.inode(target.parent_id)?;
        self.policy().authorize_unlink(&parent, target, authority, true)?;
        self.not_holding_a_mount(target)?;
        let path = join(self.path_of(parent.id)?.as_deref(), &target.name);
        self.remove_name(ctx, parent.id, &target.name, target.id)?;
        // Each file below announced itself as it went; the folder itself is
        // announced once, for the whole of it.
        if target.kind == FileKind::Directory {
            self.unnamed(target, parent.id, &target.name, true);
        }
        self.audit(ctx, Op::Delete, target.id, &path, None);
        Ok(())
    }

    /// Take the name `parent/name` out, and a folder's entries first (depth
    /// first). The inode and its data go only when this was its last name:
    /// removing it outright took the file from a hard link somewhere else
    /// too (`ln`, or a local `git clone` over FUSE, which links its objects;
    /// PA-7). The rule is FUSE's `unlink`.
    ///
    /// `expected` is the inode that was authorized. The name is taken out
    /// only while it still points at it, and whether that was its last name
    /// is counted in the same step as the removal (SE-19); a name that points
    /// elsewhere is [`FsError::Changed`], one that is gone already is done.
    ///
    /// What is below a folder is looked at when the walk reaches it, as
    /// FUSE's `rm -rf` does: a folder moved into it after the authorization
    /// brought in entries nobody checked (SE-20). An entry the actor cannot
    /// see, or may not take out of its folder, stops the delete: it stays,
    /// and so does every folder above it. What went before it is gone.
    ///
    /// The folders are walked with a work list, not a call per level: a tree
    /// can be as deep as the paths that were allowed (SE-54).
    pub(crate) fn remove_name(&self, ctx: &OpCtx, parent: u64, name: &str, expected: u64) -> Result<(), FsError> {
        let authority = ctx.actor.authority();
        // The folders being emptied, the outermost first.
        let mut stack: Vec<Frame> = Vec::new();
        // The entry to open next: (its parent, its name, the inode it must be).
        let mut next = Some((parent, name.to_string(), expected));
        loop {
            if let Some((entry_parent, entry_name, entry_ino)) = next.take() {
                let is_top = stack.is_empty();
                match self.open_for_delete(entry_parent, &entry_name, entry_ino) {
                    Ok(Opened::Gone) => {}
                    Ok(Opened::Folder(inode, entries)) => {
                        stack.push(Frame { parent: entry_parent, name: entry_name, inode, entries });
                        continue;
                    }
                    Ok(Opened::Leaf(inode)) => settle(self.remove_entry(entry_parent, &entry_name, &inode), is_top)?,
                    Err(error) => settle(Err(error), is_top)?,
                }
                if is_top {
                    return Ok(());
                }
            }
            let Some(frame) = stack.last_mut() else {
                return Ok(());
            };
            self.remove_files_ahead(authority, frame)?;
            match frame.entries.next() {
                Some(entry) => {
                    // What is under the folder now, not what the
                    // authorization saw. An entry gone since the listing is
                    // not ours to refuse.
                    if let Some(child) = self.metadata().get_inode(entry.ino).map_err(FsError::from_store)? {
                        self.policy().authorize_entry_below(&frame.inode, &child, authority).map_err(refused_below)?;
                    }
                    next = Some((frame.inode.id, entry.name, entry.ino));
                }
                None => {
                    let Some(frame) = stack.pop() else {
                        return Ok(());
                    };
                    let is_top = stack.is_empty();
                    settle(self.remove_entry(frame.parent, &frame.name, &frame.inode), is_top)?;
                    if is_top {
                        return Ok(());
                    }
                }
            }
        }
    }

    /// The files at the front of what is left of `frame`, a folder of the
    /// native store, taken out together, up to the next folder. The same as
    /// one by one: each is looked at as it is now, one that moved since the
    /// listing is left alone, and one the actor may not take out stops the
    /// delete with the ones before it gone. A mount's folder is emptied one
    /// entry at a time, its source first.
    fn remove_files_ahead(&self, authority: u32, frame: &mut Frame) -> Result<(), FsError> {
        if frame.inode.mount_id != NATIVE_MOUNT {
            return Ok(());
        }
        loop {
            // An inode stays the kind it was made.
            let ahead: Vec<KnownChild> = frame
                .entries
                .as_slice()
                .iter()
                .take_while(|entry| entry.kind != FileKind::Directory)
                .take(DELETE_TOGETHER)
                .cloned()
                .collect();
            if ahead.is_empty() {
                return Ok(());
            }
            let inos: Vec<u64> = ahead.iter().map(|entry| entry.ino).collect();
            // By number: two names of one file here are one inode.
            let inodes: HashMap<u64, Arc<Inode>> = self
                .metadata()
                .get_inodes(&inos)
                .map_err(FsError::from_store)?
                .into_iter()
                .map(|inode| (inode.id, inode))
                .collect();
            let mut files: Vec<(&str, &Arc<Inode>)> = Vec::with_capacity(ahead.len());
            let mut refusal = None;
            for entry in &ahead {
                // One gone since the listing is not ours to refuse.
                if let Some(inode) = inodes.get(&entry.ino) {
                    if let Err(refused) = self.policy().authorize_entry_below(&frame.inode, inode, authority) {
                        refusal = Some(refused_below(refused));
                        break;
                    }
                    files.push((entry.name.as_str(), inode));
                }
            }
            if !files.is_empty() {
                let names: Vec<(&str, u64)> = files.iter().map(|(name, inode)| (*name, inode.id)).collect();
                let outcomes = self.metadata().unlink_files_if(frame.inode.id, &names).map_err(FsError::from_store)?;
                for ((name, inode), outcome) in files.iter().zip(outcomes) {
                    if let UnlinkOutcome::Removed { last_name } = outcome {
                        self.name_removed(frame.inode.id, name, inode, last_name);
                    }
                }
            }
            if let Some(refusal) = refusal {
                return Err(refusal);
            }
            frame.entries.by_ref().take(ahead.len()).for_each(drop);
        }
    }

    /// The name `parent/name` as far as `expected` is concerned: still there
    /// and pointing at it ([`FsError::Changed`] if not), and for a folder its
    /// entries.
    fn open_for_delete(&self, parent: u64, name: &str, expected: u64) -> Result<Opened, FsError> {
        match self.metadata().lookup(parent, name).map_err(FsError::from_store)? {
            None => return Ok(Opened::Gone),
            Some(ino) if ino != expected => return Err(FsError::Changed),
            Some(_) => {}
        }
        let inode = self.inode(expected)?;
        if inode.kind == FileKind::Directory {
            let entries = self.metadata().children_with_source(expected).map_err(FsError::from_store)?;
            Ok(Opened::Folder(inode, entries.into_iter()))
        } else {
            Ok(Opened::Leaf(inode))
        }
    }

    /// Take `parent/name` (the entry `inode`, its folder already empty) out
    /// of the tree, and its data with it when this was the last name.
    pub(super) fn remove_entry(&self, parent: u64, name: &str, inode: &Inode) -> Result<(), FsError> {
        let store = self.metadata();
        // The source first (a host folder's name), the tree after.
        let folder = self.inode(parent)?;
        self.sources().remove_name(&folder, name, inode)?;
        let is_directory = inode.kind == FileKind::Directory;
        let last_name = if is_directory {
            match store.remove_empty_directory(parent, name, inode.id).map_err(FsError::from_store)? {
                RemoveDirOutcome::Removed => true,
                RemoveDirOutcome::NameChanged => return Err(FsError::Changed),
                RemoveDirOutcome::NotADirectory => return Err(FsError::NotADirectory),
                RemoveDirOutcome::NotEmpty => return Err(FsError::NotEmpty),
            }
        } else {
            match store.unlink_child_if(parent, name, inode.id).map_err(FsError::from_store)? {
                UnlinkOutcome::Removed { last_name } => last_name,
                UnlinkOutcome::NameChanged => return Err(FsError::Changed),
                UnlinkOutcome::NotEmpty => return Err(FsError::NotEmpty),
            }
        };
        self.name_removed(parent, name, inode, last_name);
        Ok(())
    }

    /// What follows once the tree no longer has the name `parent/name` of
    /// `inode`: its data goes if that was the last one, and the news.
    fn name_removed(&self, parent: u64, name: &str, inode: &Inode, last_name: bool) {
        if last_name {
            let _ = self.system().delete_pages_for_inode(inode.id);
            // Now, or at the last close of a handle the mount has on it.
            self.lifecycle().last_name_gone(inode.id);
        }
        // Per-file FileDeleted is the one word of a deletion the workers
        // act on; the top folder is announced by the caller.
        if inode.kind == FileKind::File {
            self.unnamed(inode, parent, name, last_name);
        }
    }
}

/// An entry below the folder being deleted that the actor may not take out.
fn refused_below(refused: FsError) -> FsError {
    FsError::Denied(format!("Not allowed to delete everything in the folder: {refused}"))
}

/// A folder [`FileOps::remove_name`] is emptying: the name it has, and the
/// entries left to look at.
struct Frame {
    parent: u64,
    name: String,
    inode: Arc<Inode>,
    entries: std::vec::IntoIter<KnownChild>,
}

enum Opened {
    /// The name is gone already: nothing to do.
    Gone,
    Leaf(Arc<Inode>),
    Folder(Arc<Inode>, std::vec::IntoIter<KnownChild>),
}

/// How an entry below the top one ends: one moved since the listing is not
/// the one to delete (if it is still here, its folder is not empty and says
/// so). The top entry's own answer goes to the caller.
fn settle(result: Result<(), FsError>, is_top: bool) -> Result<(), FsError> {
    match result {
        Err(FsError::Changed) if !is_top => Ok(()),
        other => other,
    }
}
