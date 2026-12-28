//! What follows the mount's writes to a file's content, and the changes to
//! a file's attributes, ACL and extended attributes from every entrance
//! (architecture-review-fuse-writes-2026-10-17.md).
//!
//! The mount writes through handles, chunk by chunk, and keeps the size it
//! reached in memory between writes (PA-129): what the store records of it
//! (the size and date, the next content version, who wrote it) and the news
//! that the file changed (once the handle closes) come from here. FUSE
//! recorded them itself, announced every handle opened for writing as a
//! change whether it wrote or not, and wrote its audit rows with `ino:N` in
//! place of the path. The Web's ACL editor and WebDAV's PROPPATCH wrote no
//! audit row at all (AR-10).

use crate::common::event::FsEvent;
use crate::common::fs_error::FsError;
use crate::common::inode::{Acl, FileKind, Inode, Permission};
use crate::common::metadata::InodeUpdate;
use crate::fsops::effects::Op;
use crate::fsops::{FileOps, OpCtx};
use crate::storage::tree::ContentChange;
use std::sync::Arc;
use std::time::SystemTime;

/// What a `setattr` asks to change.
#[derive(Debug, Clone, Default)]
pub struct AttrChange {
    pub mode: Option<u32>,
    pub owner_uid: Option<u32>,
    pub owner_gid: Option<u32>,
    pub size: Option<u64>,
    pub atime: Option<SystemTime>,
    pub mtime: Option<SystemTime>,
    pub ctime: Option<SystemTime>,
    pub crtime: Option<SystemTime>,
    /// The file flags (chflags): there is no column for them, so setting
    /// them only moves ctime.
    pub flags: bool,
    /// `atime` and `mtime` are both "now" (`utimensat` with no times, or
    /// `UTIME_NOW` for both): what `touch` asks. POSIX lets whoever may write
    /// the file do that, not only its owner (fuse-terminal-audit-2026-12-15.md F6).
    pub times_now: bool,
}

/// What an ACL change sets: the ACL, and the owner when it changes.
#[derive(Debug, Clone, Default)]
pub struct AccessChange {
    pub acl: Acl,
    pub owner_uid: Option<u32>,
    pub owner_gid: Option<u32>,
    /// On a folder, everything below it too, as far as each entry is the
    /// actor's to change (`setfacl -R`, PA-6).
    pub recursive: bool,
    /// With `recursive`, the owner below too, where the actor may.
    pub owner_below: bool,
}

/// What an ACL change did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AccessChanged {
    pub changed: usize,
    /// Entries below the target the actor may not change, left as they were.
    pub skipped: usize,
}

impl FileOps {
    /// The actor wrote `ino`'s content through a handle: it is the content's
    /// last writer (SR-12, SE-18). The store reads first and writes only when
    /// the writer changes, so every write may ask.
    pub fn wrote(&self, ctx: &OpCtx, ino: u64) {
        self.note_writer(ino, ctx.actor.author());
    }

    /// The size the mount's writes reached (`None`: unchanged), the date, and
    /// the next content version, recorded.
    pub fn content_size(&self, ino: u64, size: Option<u64>) -> Result<(), FsError> {
        let update = InodeUpdate::content_written(size, SystemTime::now());
        match self.metadata().update_inode(ino, &update).map_err(FsError::from_store)? {
            true => Ok(()),
            false => Err(FsError::NotFound),
        }
    }

    /// A truncation on open emptied `ino`: [`Self::content_size`] and
    /// [`Self::wrote`] at once, ending `change`, begun before it.
    pub fn emptied(&self, ctx: &OpCtx, ino: u64, change: Option<ContentChange>) -> Result<(), FsError> {
        match change {
            Some(change) => {
                let update = InodeUpdate::content_written(Some(0), SystemTime::now());
                if !change.record(&update, true).map_err(FsError::from_store)? {
                    return Err(FsError::NotFound);
                }
            }
            None => self.content_size(ino, Some(0))?,
        }
        self.wrote(ctx, ino);
        Ok(())
    }

    /// The mount finished writing `ino`'s content (a handle that wrote it
    /// closed, a truncation by path, a preallocation): the news, so what was
    /// made of it is made again, and one audit row.
    pub fn finished_writing(&self, ctx: &OpCtx, ino: u64) {
        if let Some(inode) = self.announce_content(ino) {
            let path = self.path_of(ino).ok().flatten().unwrap_or_else(|| inode.name.clone());
            self.audit(ctx, Op::Write, ino, &path, Some(format!("size={}", inode.size)));
        }
    }

    /// The news that `ino`'s content changed (not told of a file in the
    /// benchmark folder, [`FileOps::announce`]); `None` for an inode that is
    /// gone.
    fn announce_content(&self, ino: u64) -> Option<Arc<Inode>> {
        let inode = self.metadata().get_inode(ino).ok().flatten()?;
        self.announce(FsEvent::FileModified { ino, parent_ino: inode.parent_id });
        Some(inode)
    }

    /// Change `ino`'s attributes (the mount's `setattr`): its mode and times
    /// by its owner or an admin ([`FsError::NotPermitted`] otherwise; both
    /// times set to now also by whoever may write it), its
    /// owner and group as `Inode::can_change_owner` allows (PA-68), its size
    /// with Write on it. A size change is the content's: `announce_content`
    /// says whether to announce it now (a truncation by path) or leave it to
    /// the close of the handle that writes the file. Returns the inode as it
    /// is now.
    pub fn set_attributes(&self, ctx: &OpCtx, ino: u64, change: &AttrChange, announce_content: bool) -> Result<Arc<Inode>, FsError> {
        let authority = ctx.actor.authority();
        let inode = self.inode(ino)?;
        if !self.policy().may_see(&inode, authority) {
            return Err(FsError::NotFound);
        }
        let owns = self.policy().is_admin(authority) || inode.owner_uid == authority;
        let sets_times = change.atime.is_some() || change.mtime.is_some();
        let touches_own = change.mode.is_some()
            || (sets_times && !change.times_now)
            || change.crtime.is_some()
            || change.flags;
        if touches_own && !owns {
            return Err(FsError::NotPermitted("Only the owner changes the mode and the times".to_string()));
        }
        if sets_times && change.times_now && !owns && !self.policy().grants(&inode, authority, Permission::Write) {
            return Err(FsError::Denied("Write access denied".to_string()));
        }
        let is_admin = self.policy().is_admin(authority);
        if (change.owner_uid.is_some() || change.owner_gid.is_some())
            && !inode.can_change_owner(authority, is_admin, change.owner_uid, change.owner_gid, |gid| {
                crate::common::admin_groups::uid_is_member_of(authority, gid)
            })
        {
            return Err(FsError::NotPermitted("Only an administrator gives a file to someone else".to_string()));
        }
        if change.size.is_some() && !self.policy().grants(&inode, authority, Permission::Write) {
            return Err(FsError::Denied("Write access denied".to_string()));
        }

        let now = SystemTime::now();
        let mut update = InodeUpdate {
            mode: change.mode.map(|mode| mode & 0o7777),
            owner_uid: change.owner_uid,
            owner_gid: change.owner_gid,
            atime: change.atime,
            mtime: change.mtime,
            crtime: change.crtime,
            ..InodeUpdate::default()
        };
        let access_changed = update.mode.is_some() || update.owner_uid.is_some() || update.owner_gid.is_some();
        let mut content_changed = false;
        let mut begun = None;
        if let Some(size) = change.size {
            if size != inode.size {
                begun = self.sources().begin_content_change(&inode)?;
                if let Err(error) = self.sources().truncate(&inode, size) {
                    if let Some(begun) = begun {
                        begun.abandon();
                    }
                    return Err(error);
                }
                update.size = Some(size);
                update.new_content = true;
                content_changed = true;
            }
            // POSIX: a truncation to the length the file has still moves its
            // times.
            update.mtime = update.mtime.or(Some(now));
        }
        let times_changed = update.atime.is_some() || update.mtime.is_some() || update.crtime.is_some() || change.flags;
        update.ctime = Some(change.ctime.unwrap_or(now));
        let found = match begun {
            Some(begun) => begun.record(&update, true),
            None => self.metadata().update_inode(ino, &update),
        };
        if !found.map_err(FsError::from_store)? {
            return Err(FsError::NotFound);
        }
        let inode = self.inode(ino)?;
        let path = self.path_of(ino)?.unwrap_or_else(|| inode.name.clone());
        if access_changed {
            self.announce(FsEvent::AclUpdated { ino, parent_ino: inode.parent_id });
        }
        if content_changed {
            self.wrote(ctx, ino);
            if announce_content {
                self.announce_content(ino);
            }
        } else if times_changed && !access_changed {
            self.announce(FsEvent::AttributesChanged { ino, parent_ino: inode.parent_id });
        }
        let detail = [
            change.mode.map(|mode| format!("mode={:o}", mode & 0o7777)),
            change.owner_uid.map(|uid| format!("uid={uid}")),
            change.owner_gid.map(|gid| format!("gid={gid}")),
            change.size.map(|size| format!("size={size}")),
            times_changed.then(|| "times".to_string()),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" ");
        self.audit(ctx, Op::SetAttr, ino, &path, (!detail.is_empty()).then_some(detail));
        Ok(inode)
    }

    /// Set `change.acl` on `ino`, and the owner when it changes (the Web's
    /// ACL editor, the mount's `system.acl`). The actor needs to be an admin,
    /// the owner, or granted Admin (PA-27); a new owner is for an admin, a
    /// group of the owner's own for the owner (PA-68). With `recursive`, every
    /// entry below a folder the actor may change gets the ACL too, and the
    /// owner with `owner_below`; the others are left as they were and counted
    /// (`setfacl -R`, PA-6).
    pub fn change_access(&self, ctx: &OpCtx, ino: u64, change: &AccessChange) -> Result<AccessChanged, FsError> {
        let authority = ctx.actor.authority();
        let target = self.inode(ino)?;
        if !self.policy().may_change_acl(&target, authority) {
            return Err(if self.policy().may_see(&target, authority) {
                FsError::Denied("Permission denied".to_string())
            } else {
                FsError::NotFound
            });
        }
        let is_admin = self.policy().is_admin(authority);
        let may_change_owner = |inode: &Inode| {
            inode.can_change_owner(authority, is_admin, change.owner_uid, change.owner_gid, |gid| {
                crate::common::admin_groups::uid_is_member_of(authority, gid)
            })
        };
        if !may_change_owner(&target) {
            return Err(FsError::NotPermitted("Only an administrator gives a file to someone else".to_string()));
        }
        let recursive = change.recursive && target.kind == FileKind::Directory;
        let mut outcome = AccessChanged::default();
        let mut pending = vec![ino];
        let mut seen = std::collections::HashSet::new();
        while let Some(current) = pending.pop() {
            if !seen.insert(current) {
                continue;
            }
            let Some(inode) = self.metadata().get_inode(current).map_err(FsError::from_store)? else {
                continue;
            };
            let is_target = current == ino;
            if recursive && inode.kind == FileKind::Directory {
                pending.extend(self.metadata().readdir(current).map_err(FsError::from_store)?.into_iter().map(|entry| entry.ino));
            }
            if !is_target && !self.policy().may_change_acl(&inode, authority) {
                outcome.skipped += 1;
                continue;
            }
            let mut update = InodeUpdate { acl: Some(change.acl.clone()), ctime: Some(SystemTime::now()), ..Default::default() };
            if is_target || (change.owner_below && may_change_owner(&inode)) {
                update.owner_uid = change.owner_uid;
                update.owner_gid = change.owner_gid;
            }
            if self.metadata().update_inode(current, &update).map_err(FsError::from_store)? {
                outcome.changed += 1;
                self.announce(FsEvent::AclUpdated { ino: current, parent_ino: inode.parent_id });
            }
        }
        let path = self.path_of(ino)?.unwrap_or_else(|| target.name.clone());
        let mut detail = format!("entries={}", change.acl.entries.len());
        if recursive {
            detail.push_str(&format!(" recursive changed={} skipped={}", outcome.changed, outcome.skipped));
        }
        if let Some(uid) = change.owner_uid {
            detail.push_str(&format!(" uid={uid}"));
        }
        if let Some(gid) = change.owner_gid {
            detail.push_str(&format!(" gid={gid}"));
        }
        self.audit(ctx, Op::Acl, ino, &path, Some(detail));
        Ok(outcome)
    }

    /// Set and remove extended attributes of `ino` (the mount's `user.*`,
    /// WebDAV's dead properties). They are the file's metadata: its owner,
    /// an admin or someone with Write may change them (PA-27). The callers
    /// hold the names and sizes to their own limits first (`Inode::xattr_fits`).
    pub fn set_xattrs(&self, ctx: &OpCtx, ino: u64, set: Vec<(String, Vec<u8>)>, remove: Vec<String>) -> Result<(), FsError> {
        let authority = ctx.actor.authority();
        let inode = self.inode(ino)?;
        if !self.policy().may_see(&inode, authority) {
            return Err(FsError::NotFound);
        }
        if !self.policy().may_change_xattrs(&inode, authority) {
            return Err(FsError::Denied("Write access denied".to_string()));
        }
        let names: Vec<String> = set.iter().map(|(name, _)| name.clone()).chain(remove.iter().cloned()).collect();
        let update = InodeUpdate { set_xattrs: set, remove_xattrs: remove, ctime: Some(SystemTime::now()), ..Default::default() };
        if !self.metadata().update_inode(ino, &update).map_err(FsError::from_store)? {
            return Err(FsError::NotFound);
        }
        self.announce(FsEvent::AttributesChanged { ino, parent_ino: inode.parent_id });
        let path = self.path_of(ino)?.unwrap_or_else(|| inode.name.clone());
        self.audit(ctx, Op::Xattr, ino, &path, Some(names.join(" ")));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{AccessChange, AttrChange};
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::event::FsEvent;
    use crate::common::fs_error::FsError;
    use crate::common::inode::{Acl, FileKind, Permission};
    use crate::common::metadata::ROOT_INODE;
    use crate::fsops::{Actor, OpCtx, Source};
    use std::collections::HashMap;
    use std::sync::Arc;

    const OWNER: u32 = 10_000;
    const OTHER: u32 = 10_001;

    fn put(state: &crate::api::ApiState, ino: u64, parent: u64, name: &str, kind: FileKind, owner: u32) {
        state.metadata.save_inode(Arc::new(make_inode(ino, parent, name, kind, owner))).unwrap();
        state.metadata.link_child(parent, name, ino).unwrap();
    }

    fn reader(uid: u32) -> Acl {
        Acl { entries: HashMap::from([(uid.to_string(), vec![Permission::Read])]), ..Default::default() }
    }

    /// A recursive change reaches what is below, as far as each entry is the
    /// actor's; the others are skipped (PA-6). Every changed inode is news,
    /// and the change leaves one audit row.
    #[test]
    fn an_acl_change_goes_down_as_far_as_the_actor_may() {
        let state = test_state();
        put(&state, 2, ROOT_INODE, "child", FileKind::Directory, OWNER);
        put(&state, 3, 2, "mine", FileKind::File, OWNER);
        put(&state, 4, 2, "theirs", FileKind::File, OTHER);
        let mut events = state.event_tx.subscribe();
        let change = AccessChange { acl: reader(OTHER), recursive: true, ..Default::default() };
        let done = state.files.change_access(&OpCtx::user(OWNER, Source::Web), 2, &change).unwrap();
        assert_eq!((done.changed, done.skipped), (2, 1));
        assert_eq!(state.metadata.get_inode(3).unwrap().unwrap().acl.entries[&OTHER.to_string()], vec![Permission::Read]);
        assert!(state.metadata.get_inode(4).unwrap().unwrap().acl.entries.is_empty(), "someone else's file");
        let updated: Vec<u64> = std::iter::from_fn(|| events.try_recv().ok())
            .filter_map(|event| match event {
                FsEvent::AclUpdated { ino, .. } => Some(ino),
                _ => None,
            })
            .collect();
        assert!(updated.contains(&2) && updated.contains(&3) && !updated.contains(&4), "{updated:?}");
        state.system.flush_audit();
        let rows = state.system.get_audit_logs(10, None, Some(OWNER)).unwrap();
        assert!(rows.iter().any(|row| row.action == "acl" && row.full_path == "/child" && row.ino == Some(2)));

        // Someone else may neither change the ACL nor give the folder away.
        assert!(matches!(state.files.change_access(&OpCtx::user(OTHER, Source::Web), 2, &change), Err(FsError::Denied(_))));
        let give = AccessChange { owner_uid: Some(OTHER), ..Default::default() };
        assert!(matches!(state.files.change_access(&OpCtx::user(OWNER, Source::Web), 2, &give), Err(FsError::NotPermitted(_))));
    }

    /// SD-55: a file named in two folders loses a grantee: both folders and
    /// their folders stop showing the way down to that grantee.
    #[test]
    fn an_acl_change_refreshes_the_folders_of_every_name() {
        let state = test_state();
        for (ino, parent, name) in [(2, ROOT_INODE, "a"), (3, 2, "b"), (4, ROOT_INODE, "c"), (5, 4, "d")] {
            put(&state, ino, parent, name, FileKind::Directory, OWNER);
        }
        let mut file = make_inode(6, 3, "f", FileKind::File, OWNER);
        file.acl = reader(OTHER);
        state.metadata.save_inode(Arc::new(file)).unwrap();
        state.metadata.link_child(3, "f", 6).unwrap();
        state.metadata.link_child(5, "g", 6).unwrap();
        assert!(state.metadata.is_visible_via_descendants(4, OTHER).unwrap());
        state.files.change_access(&OpCtx::user(OWNER, Source::Web), 6, &AccessChange::default()).unwrap();
        for dir in [2, 3, 4, 5, ROOT_INODE] {
            assert!(!state.metadata.is_visible_via_descendants(dir, OTHER).unwrap(), "folder {dir}");
        }
    }

    /// The mode and times are the owner's to change, the size a writer's; a
    /// size change is content (the next version, and the news unless a
    /// handle open for writing will announce it at its close).
    #[test]
    fn attributes_change_as_their_rules_say() {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let source = pool.join("five");
        std::fs::write(&source, b"12345").unwrap();
        let mut acl = Acl::default();
        acl.entries.insert(OTHER.to_string(), vec![Permission::Read, Permission::Write]);
        let file = state.files.sources().native().import_file(ROOT_INODE, "f", &source, OWNER, OWNER, 0o644, acl).unwrap();
        let other = OpCtx::new(Actor::Local { uid: OTHER, gid: OTHER }, Source::Mount);
        let chmod = AttrChange { mode: Some(0o600), ..Default::default() };
        assert!(matches!(state.files.set_attributes(&other, file.id, &chmod, true), Err(FsError::NotPermitted(_))));

        let mut events = state.event_tx.subscribe();
        let modified = |events: &mut tokio::sync::broadcast::Receiver<FsEvent>| {
            std::iter::from_fn(|| events.try_recv().ok()).any(|event| matches!(event, FsEvent::FileModified { .. }))
        };
        let same = state.files.set_attributes(&other, file.id, &AttrChange { size: Some(5), ..Default::default() }, true).unwrap();
        assert_eq!(same.content_version, file.content_version, "the same size is no new content");
        assert!(!modified(&mut events));
        let cut = state.files.set_attributes(&other, file.id, &AttrChange { size: Some(2), ..Default::default() }, false).unwrap();
        assert_eq!((cut.size, cut.content_version), (2, file.content_version + 1));
        assert!(!modified(&mut events), "left to the handle's close");
        state.files.set_attributes(&other, file.id, &AttrChange { size: Some(1), ..Default::default() }, true).unwrap();
        assert!(modified(&mut events), "a truncation by path is news at once");
        assert_eq!(state.metadata.get_content_writer(file.id).unwrap(), Some(OTHER));

        let owner = OpCtx::new(Actor::Local { uid: OWNER, gid: OWNER }, Source::Mount);
        let inode = state.files.set_attributes(&owner, file.id, &chmod, true).unwrap();
        assert_eq!(inode.mode & 0o7777, 0o600);
        assert!(std::iter::from_fn(|| events.try_recv().ok()).any(|event| matches!(event, FsEvent::AclUpdated { .. })));
        let _ = std::fs::remove_dir_all(&pool);
    }
}
