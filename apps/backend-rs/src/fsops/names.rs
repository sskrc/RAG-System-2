//! The mount's name operations, one name at a time as POSIX has them
//! (architecture-review-fuse-names-2026-10-17.md): `mknod`, `create`, `symlink`,
//! `link`, `unlink`, `rmdir` and `rename`. FUSE made them itself: it wrote
//! the tree, announced the change and wrote the audit row on its own, with
//! the owner and ACL of a new entry decided its own way (AR-14), and could
//! not reach a host folder's names, so its name operations there were
//! refused (EROFS). Through here, they take the same rights, the same new
//! entry's owner and ACL, the same source (a host folder's names change on
//! the host), the same events and the same audit rows as every other
//! entrance.
//!
//! Each removal or replacement is carried out only while the name still
//! points at the inode that was authorized (SE-19, SE-21): the check and
//! the change are in different transactions, and another entrance can move
//! a name in between.

use crate::common::fs_error::FsError;
use crate::common::inode::{FileKind, Inode, NATIVE_MOUNT};
use crate::common::metadata::RenameOutcome;
use crate::fsops::effects::Op;
use crate::fsops::mkdir::join;
use crate::fsops::{FileOps, NewChild, OpCtx};
use std::sync::Arc;
use std::time::SystemTime;

/// What a new entry of the mount is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Node {
    /// An empty file (`create`, `mknod` of a regular file).
    File,
    /// A FIFO.
    Pipe,
    Socket,
    /// A symbolic link to the target.
    Symlink(String),
}

impl Node {
    fn kind(&self) -> FileKind {
        match self {
            Node::File => FileKind::File,
            Node::Pipe => FileKind::NamedPipe,
            Node::Socket => FileKind::Socket,
            Node::Symlink(_) => FileKind::Symlink,
        }
    }
}

impl FileOps {
    /// Make the entry `parent/name`, with what [`NewChild::derive`] gives it
    /// and `mode` (the permission bits, umask applied) if the caller asked
    /// for one. The actor needs Write on `parent`. A file's content goes to
    /// the source (an empty blob, or an empty file of the host folder); a
    /// FIFO, a socket or a symbolic link is a name alone, and is made in the
    /// native store only ([`FsError::ReadOnly`] in another mount: a host
    /// folder's symbolic links could point out of it, SR-18).
    pub fn make_node(&self, ctx: &OpCtx, parent: u64, name: &str, node: Node, mode: Option<u32>) -> Result<Arc<Inode>, FsError> {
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
        let kind = node.kind();
        if kind != FileKind::File && parent.mount_id != NATIVE_MOUNT {
            return Err(FsError::ReadOnly);
        }
        let child = NewChild::derive(&parent, &ctx.actor, &kind, mode);
        let now = SystemTime::now();
        let inode = Arc::new(Inode {
            id: self.metadata().next_inode().map_err(FsError::from_store)?,
            parent_id: parent.id,
            name: name.to_string(),
            kind,
            owner_uid: child.owner_uid,
            owner_gid: child.owner_gid,
            mode: child.mode,
            acl: child.acl,
            file_uuid: uuid::Uuid::new_v4().to_string(),
            size: 0,
            content_version: 0,
            mount_id: parent.mount_id,
            atime: now,
            mtime: now,
            ctime: now,
            crtime: now,
            nlink: 1,
            xattrs: Default::default(),
            symlink_target: match &node {
                Node::Symlink(target) => Some(target.clone()),
                _ => None,
            },
        });
        let made = match node {
            Node::File => self.sources().create_empty_file(inode, &parent, name, ctx.actor.author())?,
            _ => {
                let id = inode.id;
                self.metadata().create_linked_inode(inode.clone(), parent.id, name).map_err(FsError::from_store)?;
                self.metadata().get_inode(id).map_err(FsError::from_store)?.unwrap_or(inode)
            }
        };
        self.announce_created(ctx, Op::Create, &made, parent.id, &join(parent_path.as_deref(), name));
        Ok(made)
    }

    /// Give the file `ino` the name `new_parent/new_name` too (a hard link).
    /// The actor needs Write on `new_parent`, and to own the file or both
    /// read and write it (SR-59). Hard links are the native store's: another
    /// mount is [`FsError::NotPermitted`], and a name in another mount than
    /// the file's [`FsError::CrossDevice`].
    pub fn link(&self, ctx: &OpCtx, ino: u64, new_parent: u64, new_name: &str) -> Result<Arc<Inode>, FsError> {
        crate::common::names::validate_component_name(new_name).map_err(FsError::InvalidName)?;
        let authority = ctx.actor.authority();
        let parent = self.inode(new_parent)?;
        self.policy().require_write(&parent, authority)?;
        if parent.kind != FileKind::Directory {
            return Err(FsError::NotADirectory);
        }
        if self.metadata().lookup(parent.id, new_name).map_err(FsError::from_store)?.is_some() {
            return Err(FsError::already_exists(new_name));
        }
        let source = self.inode(ino)?;
        self.policy().authorize_link(&source, authority)?;
        if source.mount_id != parent.mount_id {
            return Err(FsError::CrossDevice);
        }
        if source.mount_id != NATIVE_MOUNT {
            return Err(FsError::NotPermitted("A hard link is made in the native store only".to_string()));
        }
        // ctime only (PA-86).
        let touched = crate::common::metadata::InodeUpdate { ctime: Some(SystemTime::now()), ..Default::default() };
        self.metadata().update_inode(ino, &touched).map_err(FsError::from_store)?;
        // Not onto an inode whose last name went since the lookup (SE-19):
        // its removal is on its way and would take the new name with it.
        if !self.metadata().link_existing_child(parent.id, new_name, ino).map_err(FsError::from_store)? {
            return Err(FsError::NotFound);
        }
        self.announce(crate::common::event::FsEvent::FileCreated {
            ino,
            parent_ino: parent.id,
            name: new_name.to_string(),
        });
        let path = join(self.path_of(parent.id)?.as_deref(), new_name);
        self.audit(ctx, Op::Link, ino, &path, None);
        self.inode(ino)
    }

    /// Take the one name `parent/name` out: a file's or a symbolic link's
    /// (`unlink`, [`FsError::IsADirectory`] for a folder), or an empty
    /// folder's (`rmdir` with `folder`, [`FsError::NotADirectory`] for
    /// anything else, [`FsError::NotEmpty`] for a folder with entries). The
    /// rights are a delete's ([`crate::fsops::Policy::authorize_unlink`]);
    /// the inode goes when this was its last name, now or at the last close
    /// of a handle on it.
    pub fn unlink_name(&self, ctx: &OpCtx, parent: u64, name: &str, folder: bool) -> Result<(), FsError> {
        let parent_inode = self.inode(parent)?;
        if parent_inode.kind != FileKind::Directory {
            return Err(FsError::NotADirectory);
        }
        let ino = self.metadata().lookup(parent, name).map_err(FsError::from_store)?.ok_or(FsError::NotFound)?;
        let target = self.inode(ino)?;
        self.policy().authorize_unlink(&parent_inode, &target, ctx.actor.authority(), false)?;
        match (folder, target.kind == FileKind::Directory) {
            (false, true) => return Err(FsError::IsADirectory),
            (true, false) => return Err(FsError::NotADirectory),
            (true, true) if !self.metadata().readdir(ino).map_err(FsError::from_store)?.is_empty() => {
                return Err(FsError::NotEmpty)
            }
            _ => {}
        }
        self.not_holding_a_mount(&target)?;
        self.after_authorized("source");
        let path = join(self.path_of(parent)?.as_deref(), name);
        self.remove_entry(parent, name, &target)?;
        if folder {
            self.unnamed(&target, parent, name, true);
        }
        self.audit(ctx, Op::Delete, ino, &path, None);
        Ok(())
    }

    /// Move `parent/name` to `new_parent/new_name` (`rename`), replacing what
    /// the new name holds unless `no_replace` ([`FsError::AlreadyExists`]): a
    /// file or a symbolic link over one, a folder over an empty folder. The
    /// actor takes the name out of `parent` as a delete does, may write
    /// `new_parent`, and takes the replaced name out as a delete does. A
    /// folder does not go into itself, nor a folder holding a mount's root
    /// anywhere.
    pub fn rename_name(
        &self,
        ctx: &OpCtx,
        parent: u64,
        name: &str,
        new_parent: u64,
        new_name: &str,
        no_replace: bool,
    ) -> Result<(), FsError> {
        self.move_one(ctx, parent, name, None, new_parent, new_name, no_replace)
    }

    /// [`Self::rename_name`], with the inode the name is expected to point at
    /// when the caller reached it some other way ([`FsError::Changed`] if it
    /// does not any more).
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn move_one(
        &self,
        ctx: &OpCtx,
        parent: u64,
        name: &str,
        expected: Option<u64>,
        new_parent: u64,
        new_name: &str,
        no_replace: bool,
    ) -> Result<(), FsError> {
        crate::common::names::validate_component_name(new_name).map_err(FsError::InvalidName)?;
        let authority = ctx.actor.authority();
        let old_parent = self.inode(parent)?;
        if old_parent.kind != FileKind::Directory {
            return Err(FsError::NotADirectory);
        }
        let ino = self.metadata().lookup(parent, name).map_err(FsError::from_store)?.ok_or(FsError::NotFound)?;
        if expected.is_some_and(|expected| expected != ino) {
            return Err(FsError::Changed);
        }
        let source = self.inode(ino)?;
        self.policy().authorize_unlink(&old_parent, &source, authority, false)?;
        let destination = if new_parent == parent { old_parent.clone() } else { self.inode(new_parent)? };
        self.policy().require_write(&destination, authority)?;
        if destination.kind != FileKind::Directory {
            return Err(FsError::NotADirectory);
        }
        if source.kind == FileKind::Directory && self.is_within(new_parent, ino)? {
            return Err(FsError::IntoItself);
        }
        self.not_holding_a_mount(&source)?;
        self.after_authorized("source");
        // What the new name holds now: the replacement is authorized against
        // that inode, and carried out only while the name still points at it.
        let replaced = match self.metadata().lookup(new_parent, new_name).map_err(FsError::from_store)? {
            None => None,
            // Two names of one inode, or the name itself: nothing to do.
            Some(existing) if existing == ino => return Ok(()),
            Some(_) if no_replace => return Err(FsError::already_exists(new_name)),
            Some(existing) => {
                let target = self.inode(existing)?;
                match (source.kind == FileKind::Directory, target.kind == FileKind::Directory) {
                    (true, false) => return Err(FsError::NotADirectory),
                    (false, true) => return Err(FsError::IsADirectory),
                    (true, true) if !self.metadata().readdir(existing).map_err(FsError::from_store)?.is_empty() => {
                        return Err(FsError::NotEmpty)
                    }
                    _ => {}
                }
                // A name the actor cannot see is refused, not destroyed.
                self.policy().authorize_unlink(&destination, &target, authority, false).map_err(|refused| match refused {
                    FsError::NotFound => FsError::Denied("The name is held by what you cannot see".to_string()),
                    other => other,
                })?;
                self.not_holding_a_mount(&target)?;
                Some(target)
            }
        };
        self.after_authorized("target");
        let replaced_file = replaced.clone();
        let old_path = join(self.path_of(parent)?.as_deref(), name);
        self.sources().rename(&old_parent, name, &destination, new_name, &source, replaced.is_some())?;
        let outcome = self
            .metadata()
            .rename_entry_if(parent, name, ino, new_parent, new_name, replaced.as_ref().map(|target| target.id))
            .map_err(FsError::from_store)?;
        let gone = match outcome {
            RenameOutcome::Renamed { replaced } => replaced,
            RenameOutcome::NameChanged => return Err(FsError::Changed),
            RenameOutcome::TargetTaken => return Err(FsError::already_exists(new_name)),
            RenameOutcome::TargetNotEmpty => return Err(FsError::NotEmpty),
            RenameOutcome::PathTooLong => return Err(FsError::PathTooLong),
        };
        let new_path = join(self.path_of(new_parent)?.as_deref(), new_name);
        // The replaced name went as a delete's goes: without its event, its
        // vectors, thumbnails and photo would stay.
        if let (Some(gone), Some(target)) = (gone, replaced) {
            if gone.last_name {
                self.lifecycle().last_name_gone(gone.ino);
            }
            self.unnamed(&target, new_parent, new_name, gone.last_name);
            self.audit(ctx, Op::Delete, gone.ino, &new_path, Some("replaced".to_string()));
        }
        self.renamed(ino, (parent, name), (new_parent, new_name));
        self.audit(ctx, Op::Rename, ino, &new_path, Some(format!("from {old_path}")));
        if let Some(target) = replaced_file {
            self.keep_sharing(ctx, &source, &target, &new_path);
        }
        Ok(())
    }

    /// A file of the actor's own took the name of a file with an ACL: what
    /// that ACL granted goes on to the new file. `sed -i`, rsync and most
    /// editors save by writing a new file and renaming it over the old one,
    /// and a file shared on its own stopped being shared, and the folders to
    /// it stopped being seen, at every save (fuse-terminal-audit-2026-12-15.md
    /// F5). The actor owns the new file and could share it so itself.
    /// Added to what the new file has, never taken from it.
    fn keep_sharing(&self, ctx: &OpCtx, source: &Inode, target: &Inode, path: &str) {
        let authority = ctx.actor.authority();
        if source.owner_uid != authority || source.kind != FileKind::File || target.kind != FileKind::File {
            return;
        }
        let Some(acl) = merged_acl(&source.acl, &target.acl) else {
            return;
        };
        let entries = acl.entries.len();
        let update = crate::common::metadata::InodeUpdate { acl: Some(acl), ctime: Some(SystemTime::now()), ..Default::default() };
        match self.metadata().update_inode(source.id, &update) {
            Ok(true) => {
                let parent = self.metadata().get_inode(source.id).ok().flatten().map_or(source.parent_id, |now| now.parent_id);
                self.announce(crate::common::event::FsEvent::AclUpdated { ino: source.id, parent_ino: parent });
                self.audit(ctx, Op::Acl, source.id, path, Some(format!("entries={entries} kept from the replaced file")));
            }
            Ok(false) => {}
            Err(error) => tracing::warn!(ino = source.id, %error, "the replaced file's sharing could not be kept"),
        }
    }

    /// Tests only: run between an operation's authorization of a name and
    /// the change it makes, which is where another request can move a name.
    /// Told which authorization it follows ("source" or "target").
    pub(crate) fn after_authorized(&self, _what: &str) {
        #[cfg(test)]
        {
            let hook = self.after_authorized_hook.lock().clone();
            if let Some(hook) = hook {
                hook(_what);
            }
        }
    }
}

/// `ours` with what `replaced` grants added, or `None` when it adds nothing.
fn merged_acl(ours: &crate::common::inode::Acl, replaced: &crate::common::inode::Acl) -> Option<crate::common::inode::Acl> {
    let mut merged = ours.clone();
    let mut added = false;
    for (principal, granted) in &replaced.entries {
        if granted.is_empty() {
            continue;
        }
        let held = merged.entries.entry(principal.clone()).or_default();
        for permission in granted {
            if !held.contains(permission) {
                held.push(permission.clone());
                added = true;
            }
        }
    }
    added |= (replaced.inherit && !ours.inherit) || (replaced.inherit_owner && !ours.inherit_owner);
    merged.inherit |= replaced.inherit;
    merged.inherit_owner |= replaced.inherit_owner;
    added.then_some(merged)
}

#[cfg(test)]
mod tests {
    use super::Node;
    use crate::api::test_support::test_state_with_pool;
    use crate::common::event::FsEvent;
    use crate::common::fs_error::FsError;
    use crate::common::inode::{Acl, FileKind, Permission};
    use crate::common::metadata::{InodeUpdate, ROOT_INODE};
    use crate::fsops::{Actor, OpCtx, Source};
    use std::collections::HashMap;

    const ALICE: u32 = 10_001;

    fn local(uid: u32) -> OpCtx {
        OpCtx::new(Actor::Local { uid, gid: uid }, Source::Mount)
    }

    /// A folder at `/<name>` that every user may write.
    fn shared(state: &crate::api::ApiState, name: &str) -> u64 {
        let folder = state.files.mkdir(&OpCtx::user(0, Source::Web), ROOT_INODE, name, None).unwrap();
        let everyone = Acl { entries: HashMap::from([("*".to_string(), vec![Permission::Read, Permission::Write])]), ..Default::default() };
        state.metadata.update_inode(folder.id, &InodeUpdate { acl: Some(everyone), ..Default::default() }).unwrap();
        folder.id
    }

    /// A name the tree cannot hold is refused by every operation that gives
    /// one (SD-51), and a new entry's owner and ACL come from
    /// `NewChild::derive`: a folder passes its ACL down only under a folder
    /// that does (AR-14).
    #[tokio::test]
    async fn new_names_and_new_entries_follow_the_trees_rules() {
        let (state, pool) = test_state_with_pool();
        let dir = shared(&state, "shared");
        let ctx = local(ALICE);
        for bad in ["a\\b", "line\nbreak", "", &"x".repeat(256)] {
            assert!(matches!(state.files.make_node(&ctx, dir, bad, Node::File, None), Err(FsError::InvalidName(_))), "{bad:?}");
            assert!(matches!(state.files.mkdir(&ctx, dir, bad, None), Err(FsError::InvalidName(_))), "{bad:?}");
        }
        let file = state.files.make_node(&ctx, dir, "a.txt", Node::File, Some(0o600)).unwrap();
        assert_eq!((file.owner_uid, file.mode & 0o777), (ALICE, 0o600));
        assert!(matches!(state.files.rename_name(&ctx, dir, "a.txt", dir, "b\nc", false), Err(FsError::InvalidName(_))));
        assert!(matches!(state.files.link(&ctx, file.id, dir, "esc\u{1b}"), Err(FsError::InvalidName(_))));
        let folder = state.files.mkdir(&ctx, dir, "sub", Some(0o750)).unwrap();
        assert!(!folder.acl.inherit, "the shared folder does not pass its ACL down");
        assert_eq!(folder.owner_uid, ALICE);
        let link = state.files.make_node(&ctx, dir, "to-a", Node::Symlink("a.txt".to_string()), None).unwrap();
        assert_eq!((link.kind.clone(), link.symlink_target.as_deref()), (FileKind::Symlink, Some("a.txt")));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// unlink takes a file's name and not a folder's; rmdir an empty
    /// folder's and nothing else; rename replaces as POSIX does, announcing
    /// what it replaced.
    #[tokio::test]
    async fn names_go_and_move_as_posix_has_them() {
        let (state, pool) = test_state_with_pool();
        let dir = shared(&state, "shared");
        let ctx = local(ALICE);
        let a = state.files.make_node(&ctx, dir, "a", Node::File, None).unwrap();
        let b = state.files.make_node(&ctx, dir, "b", Node::File, None).unwrap();
        state.files.mkdir(&ctx, dir, "d", None).unwrap();
        let e = state.files.mkdir(&ctx, dir, "e", None).unwrap();
        state.files.make_node(&ctx, e.id, "inside", Node::File, None).unwrap();

        assert_eq!(state.files.unlink_name(&ctx, dir, "d", false), Err(FsError::IsADirectory));
        assert_eq!(state.files.unlink_name(&ctx, dir, "a", true), Err(FsError::NotADirectory));
        assert_eq!(state.files.unlink_name(&ctx, dir, "e", true), Err(FsError::NotEmpty));
        assert_eq!(state.files.rename_name(&ctx, dir, "a", dir, "d", false), Err(FsError::IsADirectory));
        assert_eq!(state.files.rename_name(&ctx, dir, "d", dir, "a", false), Err(FsError::NotADirectory));
        assert_eq!(state.files.rename_name(&ctx, dir, "d", dir, "e", false), Err(FsError::NotEmpty));
        assert_eq!(state.files.rename_name(&ctx, dir, "a", dir, "b", true), Err(FsError::already_exists("b")));

        let mut events = state.event_tx.subscribe();
        state.files.rename_name(&ctx, dir, "a", dir, "b", false).unwrap();
        assert_eq!(state.metadata.lookup(dir, "b").unwrap(), Some(a.id));
        let seen: Vec<FsEvent> = std::iter::from_fn(|| events.try_recv().ok()).collect();
        assert!(seen.iter().any(|event| matches!(event, FsEvent::FileDeleted { ino, file_uuid: Some(uuid), .. } if *ino == b.id && *uuid == b.file_uuid)));
        assert!(seen.iter().any(|event| matches!(event, FsEvent::Renamed { ino, new_name, .. } if *ino == a.id && new_name == "b")));
        state.files.lifecycle().settle();
        assert!(state.metadata.get_inode(b.id).unwrap().is_none(), "the replaced file is gone");

        state.files.unlink_name(&ctx, dir, "d", true).unwrap();
        state.files.unlink_name(&ctx, dir, "b", false).unwrap();
        assert_eq!((state.metadata.lookup(dir, "d").unwrap(), state.metadata.lookup(dir, "b").unwrap()), (None, None));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// A hard link: the file's owner, or who may read and write it; not a
    /// folder; not across mounts.
    #[tokio::test]
    async fn a_hard_link_needs_the_file_not_just_the_folder() {
        let (state, pool) = test_state_with_pool();
        let dir = shared(&state, "shared");
        let file = state.files.make_node(&local(ALICE), dir, "mine", Node::File, None).unwrap();
        let reader = Acl { entries: HashMap::from([("*".to_string(), vec![Permission::Read])]), ..Default::default() };
        state.metadata.update_inode(file.id, &InodeUpdate { acl: Some(reader), ..Default::default() }).unwrap();
        assert!(matches!(state.files.link(&local(10_002), file.id, dir, "pinned"), Err(FsError::NotPermitted(_))));
        state.files.link(&local(ALICE), file.id, dir, "also").unwrap();
        assert_eq!(state.metadata.lookup(dir, "also").unwrap(), Some(file.id));
        let folder = state.files.mkdir(&local(ALICE), dir, "f", None).unwrap();
        assert!(matches!(state.files.link(&local(ALICE), folder.id, dir, "f2"), Err(FsError::NotPermitted(_))));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// The mount's rows say where and what, with the inode, and only as far
    /// as the mount's audit level asks; the other entrances always leave
    /// theirs.
    #[tokio::test]
    async fn the_mounts_audit_rows_follow_its_level() {
        use crate::common::audit::AuditLevel;
        let (state, pool) = test_state_with_pool();
        let dir = shared(&state, "shared");
        let made = state.files.make_node(&local(ALICE), dir, "seen.txt", Node::File, None).unwrap();
        state.files.mount_audit().set(AuditLevel::Off);
        state.files.make_node(&local(ALICE), dir, "unseen.txt", Node::File, None).unwrap();
        state.files.make_node(&OpCtx::user(ALICE, Source::Web), dir, "web.txt", Node::File, None).unwrap();
        state.system.flush_audit();
        let rows = state.system.get_audit_logs(100, None, Some(ALICE)).unwrap();
        let paths: Vec<(&str, &str)> = rows.iter().map(|row| (row.source.as_str(), row.full_path.as_str())).collect();
        assert!(paths.contains(&("mount", "/shared/seen.txt")), "{paths:?}");
        assert!(!paths.iter().any(|(_, path)| path.ends_with("unseen.txt")), "{paths:?}");
        assert!(paths.contains(&("web", "/shared/web.txt")), "{paths:?}");
        let row = rows.iter().find(|row| row.full_path == "/shared/seen.txt").unwrap();
        assert_eq!((row.ino, row.actor_uid, row.action.as_str()), (Some(made.id), Some(ALICE), "create"));
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// 段 S12: in a host folder's mount the mount's names change the
    /// folder: folders, files, renames and removals, which were refused
    /// (EROFS). Symbolic links and special files are not made there, nor
    /// hard links.
    #[tokio::test]
    async fn the_mounts_names_change_a_host_folder() {
        use crate::storage::local_dir::LocalDir;
        use crate::storage::sources::{AttachedMount, MountSource};
        use std::sync::Arc;
        let (state, pool) = test_state_with_pool();
        let host = std::env::temp_dir().join(format!("rag-names-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&host).unwrap();
        let mut acl = Acl { inherit: true, ..Acl::default() };
        acl.entries.insert("*".to_string(), vec![Permission::Read, Permission::Write]);
        let setting = crate::fsops::mounts::MountSetting {
            config_id: "/host".to_string(),
            kind: crate::storage::tree::MountKind::LocalDir,
            owner_uid: 0,
            owner_gid: 0,
            acl,
        };
        let row = state.files.attach_mounts(&[setting]).remove(0);
        let dir = Arc::new(LocalDir::new(&host).unwrap());
        state.files.sources().attach(row.id, Some(AttachedMount { source: MountSource::Local(dir), root_ino: row.root_ino }));
        let ctx = local(ALICE);
        let root = row.root_ino;

        let folder = state.files.mkdir(&ctx, root, "docs", None).unwrap();
        state.files.make_node(&ctx, folder.id, "a.txt", Node::File, None).unwrap();
        assert!(host.join("docs/a.txt").is_file());
        state.files.rename_name(&ctx, folder.id, "a.txt", root, "b.txt", false).unwrap();
        assert!(host.join("b.txt").is_file() && !host.join("docs/a.txt").exists());
        state.files.unlink_name(&ctx, root, "b.txt", false).unwrap();
        state.files.unlink_name(&ctx, root, "docs", true).unwrap();
        assert!(!host.join("b.txt").exists() && !host.join("docs").exists());

        assert_eq!(state.files.make_node(&ctx, root, "l", Node::Symlink("/etc".to_string()), None).unwrap_err(), FsError::ReadOnly);
        assert_eq!(state.files.make_node(&ctx, root, "p", Node::Pipe, None).unwrap_err(), FsError::ReadOnly);
        let file = state.files.make_node(&ctx, root, "f", Node::File, None).unwrap();
        assert!(matches!(state.files.link(&ctx, file.id, root, "f2"), Err(FsError::NotPermitted(_))));
        let native = shared(&state, "native");
        assert_eq!(state.files.link(&ctx, file.id, native, "f2").unwrap_err(), FsError::CrossDevice);
        let _ = std::fs::remove_dir_all(&host);
        let _ = std::fs::remove_dir_all(&pool);
    }
}
