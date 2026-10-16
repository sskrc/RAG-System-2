//! Bringing what changed in a host folder from outside into the tree
//! (architecture-review-2026-10-16.md 段 S13d).
//!
//! A host folder's mount is a tree like any other, but the host can change
//! the folder behind it: a user of the machine, a sync tool, a service. A
//! folder of the mount is compared with the host when it is listed (the
//! API, WebDAV, the mount's `readdir`) and by the background walk:
//!
//! - a name the host has and the tree does not is a new inode, with a uuid
//!   of its own, owned as its folder decides;
//! - a name whose content version moved (`size:mtime_ns`) gets the next
//!   content version, so what was made of it is made again;
//! - a name the tree has and the host does not is taken out of the tree at
//!   once, and the inode waits ([`VANISHED_GRACE`]): an entry the host knows
//!   by the same key (`st_dev:st_ino`) found under another name meanwhile is
//!   the same file moved, and keeps its inode, its uuid and everything that
//!   refers to them (shares, pages, photos, vectors). One not found goes, as
//!   a deletion goes.
//!
//! None of it is a user's action: there is no audit row, and the content's
//! writer is nobody we know.

use crate::common::event::FsEvent;
use crate::common::fs_error::FsError;
use crate::common::inode::{Acl, FileKind, Inode};
use crate::common::metadata::{InodeUpdate, RenameOutcome};
use crate::fsops::policy::NOBODY_UID;
use crate::fsops::FileOps;
use crate::storage::local_dir::HostEntry;
use crate::storage::sources::Place;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

/// How long an inode whose name the host took away waits to be found under
/// another name before it goes.
pub const VANISHED_GRACE: Duration = Duration::from_secs(60);

/// An inode whose name the host took away, waiting.
#[derive(Debug, Clone)]
pub(crate) struct Vanished {
    parent: u64,
    name: String,
    /// Its path when it went, for the deletion's event.
    path: String,
    readers: Vec<String>,
    since: Instant,
}

/// What one comparison changed.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Reconciled {
    pub found: usize,
    pub changed: usize,
    pub vanished: usize,
    pub moved: usize,
}

impl FileOps {
    /// Compare the folder `folder` of a host folder's mount with the host,
    /// and bring the differences into the tree. Nothing for a folder of the
    /// native store. One comparison of a folder at a time.
    pub fn reconcile_folder(&self, folder: &Inode) -> Result<Reconciled, FsError> {
        if folder.kind != FileKind::Directory {
            return Ok(Reconciled::default());
        }
        let Place::Local { dir, rel } = self.sources().place(folder)? else {
            return Ok(Reconciled::default());
        };
        let turn = self.content_turn(folder.id);
        let _turn = turn.lock();
        let host: HashMap<String, HostEntry> = dir
            .list(&rel)
            .map_err(|error| FsError::from_host(error, &folder.name))?
            .into_iter()
            .collect();
        let store = self.metadata();
        let mut outcome = Reconciled::default();
        let mut kept = HashSet::new();
        for entry in store.readdir(folder.id).map_err(FsError::from_store)? {
            let Some(inode) = store.get_inode(entry.ino).map_err(FsError::from_store)? else {
                continue;
            };
            match host.get(&entry.name) {
                Some(found) if found.kind == inode.kind => {
                    kept.insert(entry.name);
                    if self.refresh(&inode, found)? {
                        outcome.changed += 1;
                    }
                }
                _ => {
                    if self.vanish(folder, &entry.name, &inode)? {
                        outcome.vanished += 1;
                    }
                }
            }
        }
        for (name, found) in &host {
            if kept.contains(name) {
                continue;
            }
            match self.arrive(folder, name, found)? {
                Arrival::Moved => outcome.moved += 1,
                Arrival::New => outcome.found += 1,
                Arrival::Skipped => {}
            }
        }
        if let Ok(Some(own)) = dir.stat(&rel) {
            let _ = store.record_external(folder.id, &own.key, &own.version);
        }
        Ok(outcome)
    }

    /// [`Self::reconcile_folder`] of `ino` before it is listed (the API,
    /// WebDAV), off the async threads. A failure is logged: the listing
    /// shows what the tree has.
    pub async fn reconcile_before_listing(self: &Arc<Self>, ino: u64) {
        let this = self.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let Ok(Some(folder)) = this.metadata().get_inode(ino) else {
                return;
            };
            if folder.mount_id == crate::common::inode::NATIVE_MOUNT {
                return;
            }
            if let Err(error) = this.reconcile_folder(&folder) {
                tracing::debug!(ino, %error, "a mount's folder could not be compared with its host");
            }
        })
        .await;
    }

    /// The inodes whose name the host took away more than `grace` ago and
    /// that were not found again: they go, with everything below them.
    /// Returns how many inodes went.
    pub fn settle_vanished(&self, grace: Duration) -> usize {
        let expired: Vec<(u64, Vanished)> = {
            let mut vanished = self.vanished.lock();
            let expired: Vec<u64> =
                vanished.iter().filter(|(_, gone)| gone.since.elapsed() >= grace).map(|(ino, _)| *ino).collect();
            expired.into_iter().filter_map(|ino| vanished.remove(&ino).map(|gone| (ino, gone))).collect()
        };
        let mut removed = 0;
        for (ino, gone) in expired {
            match self.forget_tree(ino, &gone) {
                Ok(count) => removed += count,
                Err(error) => tracing::warn!(ino, %error, "a vanished entry of a mount could not be forgotten"),
            }
        }
        removed
    }

    /// Whether the content of `inode` moved since it was recorded; when it
    /// did, the next content version, the host's size and date, and the
    /// news (FileModified).
    fn refresh(&self, inode: &Inode, found: &HostEntry) -> Result<bool, FsError> {
        let store = self.metadata();
        let recorded = store.external_entry(inode.id).map_err(FsError::from_store)?;
        if recorded.as_ref().is_some_and(|recorded| recorded.version == found.version && recorded.key == found.key) {
            return Ok(false);
        }
        let content_moved = recorded.as_ref().is_none_or(|recorded| recorded.version != found.version);
        let mut changed = false;
        if inode.kind == FileKind::File && content_moved {
            let update = InodeUpdate {
                size: Some(found.size),
                mtime: Some(found.mtime),
                ctime: Some(SystemTime::now()),
                new_content: true,
                ..Default::default()
            };
            store.update_inode(inode.id, &update).map_err(FsError::from_store)?;
            let _ = store.note_content_writer(inode.id, NOBODY_UID);
            let _ = self.events().send(FsEvent::FileModified { ino: inode.id, parent_ino: inode.parent_id });
            changed = true;
        }
        store.record_external(inode.id, &found.key, &found.version).map_err(FsError::from_store)?;
        Ok(changed)
    }

    /// The host has no `folder/name` (or it is another kind now): the name
    /// leaves the tree, and the inode waits to be found under another one.
    /// A mount's root never does. Returns whether an inode is waiting.
    fn vanish(&self, folder: &Inode, name: &str, inode: &Inode) -> Result<bool, FsError> {
        if self.sources().is_mount_root(inode) {
            return Ok(false);
        }
        let store = self.metadata();
        let path = crate::fsops::mkdir::join(self.path_of(folder.id)?.as_deref(), name);
        if !store.detach_name(folder.id, name, inode.id).map_err(FsError::from_store)? {
            return Ok(false);
        }
        // Another name (a hard link) keeps it: only this name went.
        if store.get_inode(inode.id).map_err(FsError::from_store)?.is_some_and(|left| left.parent_id != 0) {
            self.unnamed(inode, folder.id, name, false);
            return Ok(false);
        }
        self.vanished.lock().insert(
            inode.id,
            Vanished {
                parent: folder.id,
                name: name.to_string(),
                path,
                readers: inode.readers_for_event(),
                since: Instant::now(),
            },
        );
        Ok(true)
    }

    /// The host has `folder/name` and the tree does not: an inode the host
    /// knows by the same key comes here (moved), or a new one is made.
    fn arrive(&self, folder: &Inode, name: &str, found: &HostEntry) -> Result<Arrival, FsError> {
        let store = self.metadata();
        if let Some(ino) = store.external_by_key(folder.mount_id, &found.key).map_err(FsError::from_store)? {
            if let Some(known) = store.get_inode(ino).map_err(FsError::from_store)? {
                if known.kind == found.kind {
                    return self.arrive_known(folder, name, found, &known);
                }
            }
        }
        if found.kind == FileKind::Symlink && found.symlink_target.is_none() {
            return Ok(Arrival::Skipped);
        }
        let now = SystemTime::now();
        let mut acl = Acl::default();
        if folder.acl.inherit {
            acl.entries = folder.acl.entries.clone();
            acl.inherit = true;
            acl.inherit_owner = folder.acl.inherit_owner;
        }
        if found.kind == FileKind::Directory {
            acl.inherit = true;
        }
        let inode = Arc::new(Inode {
            id: store.next_inode().map_err(FsError::from_store)?,
            parent_id: folder.id,
            name: name.to_string(),
            kind: found.kind.clone(),
            owner_uid: folder.owner_uid,
            owner_gid: folder.owner_gid,
            mode: found.mode & 0o777,
            acl,
            file_uuid: uuid::Uuid::new_v4().to_string(),
            size: found.size,
            content_version: 0,
            mount_id: folder.mount_id,
            atime: found.mtime,
            mtime: found.mtime,
            ctime: now,
            crtime: now,
            nlink: 1,
            xattrs: Default::default(),
            symlink_target: found.symlink_target.clone(),
        });
        if let Err(error) = store.create_linked_external(inode.clone(), folder.id, name, &found.key, &found.version) {
            return match FsError::from_store(error) {
                // Made meanwhile (by the API, or another comparison): it is there.
                FsError::AlreadyExists { .. } => Ok(Arrival::Skipped),
                other => Err(other),
            };
        }
        self.made(&inode, folder.id, NOBODY_UID);
        Ok(Arrival::New)
    }

    /// `known` is the entry the host now has at `folder/name`: back from
    /// waiting, moved from where the tree still names it, or a second name
    /// the host gave it (a hard link).
    fn arrive_known(&self, folder: &Inode, name: &str, found: &HostEntry, known: &Inode) -> Result<Arrival, FsError> {
        let store = self.metadata();
        let waiting = self.vanished.lock().remove(&known.id);
        if let Some(gone) = waiting {
            store.link_child(folder.id, name, known.id).map_err(FsError::from_store)?;
            self.renamed(known.id, (gone.parent, &gone.name), (folder.id, name));
            self.refresh(known, found)?;
            return Ok(Arrival::Moved);
        }
        if known.parent_id == 0 {
            return Ok(Arrival::Skipped);
        }
        // Still named elsewhere: moved, unless the host still has it there.
        let still_there = match self.sources().place(known) {
            Ok(Place::Local { dir, rel }) => dir.stat(&rel).ok().flatten().is_some_and(|there| there.key == found.key),
            _ => false,
        };
        if still_there {
            store.link_child(folder.id, name, known.id).map_err(FsError::from_store)?;
            let mut linked = known.clone();
            linked.name = name.to_string();
            self.made(&linked, folder.id, NOBODY_UID);
            return Ok(Arrival::Moved);
        }
        match store
            .rename_entry_if(known.parent_id, &known.name, known.id, folder.id, name, None)
            .map_err(FsError::from_store)?
        {
            RenameOutcome::Renamed { .. } => {
                self.renamed(known.id, (known.parent_id, &known.name), (folder.id, name));
                self.refresh(known, found)?;
                Ok(Arrival::Moved)
            }
            _ => Ok(Arrival::Skipped),
        }
    }

    /// Take the waiting inode `ino` and everything below it out of the tree,
    /// leaving the host alone (it is gone there already). Returns how many
    /// inodes went.
    fn forget_tree(&self, ino: u64, gone: &Vanished) -> Result<usize, FsError> {
        let store = self.metadata();
        let Some(top) = store.get_inode(ino).map_err(FsError::from_store)? else {
            return Ok(0);
        };
        // The deepest first: (folder, name, inode, its path when it went).
        let mut order: Vec<(u64, String, Arc<Inode>, String)> = Vec::new();
        let mut pending = vec![(top.clone(), gone.path.clone())];
        while let Some((folder, folder_path)) = pending.pop() {
            if folder.kind != FileKind::Directory {
                continue;
            }
            for entry in store.readdir(folder.id).map_err(FsError::from_store)? {
                if let Some(child) = store.get_inode(entry.ino).map_err(FsError::from_store)? {
                    let path = format!("{}/{}", folder_path.trim_end_matches('/'), entry.name);
                    order.push((folder.id, entry.name.clone(), child.clone(), path.clone()));
                    pending.push((child, path));
                }
            }
        }
        let mut removed = 0;
        for (folder, name, child, path) in order.into_iter().rev() {
            if child.kind == FileKind::Directory {
                let _ = store.remove_empty_directory(folder, &name, child.id).map_err(FsError::from_store)?;
                let _ = self.events().send(FsEvent::DirectoryDeleted { ino: child.id, parent_ino: folder, name });
            } else {
                let outcome = store.unlink_child_if(folder, &name, child.id).map_err(FsError::from_store)?;
                let last_name = matches!(outcome, crate::common::metadata::UnlinkOutcome::Removed { last_name: true });
                if last_name {
                    self.sources().remove_inode_data(child.id)?;
                }
                self.announce_forgotten(&child, folder, &name, path, last_name, Vec::new());
            }
            removed += 1;
        }
        self.sources().remove_inode_data(top.id)?;
        if top.kind == FileKind::Directory {
            let _ = self.events().send(FsEvent::DirectoryDeleted { ino: top.id, parent_ino: gone.parent, name: gone.name.clone() });
        } else {
            self.announce_forgotten(&top, gone.parent, &gone.name, gone.path.clone(), true, gone.readers.clone());
        }
        Ok(removed + 1)
    }

    /// A file the host deleted is announced as a deletion is: with its uuid
    /// when it was the last name, who could see it, and where it was.
    fn announce_forgotten(&self, inode: &Inode, parent: u64, name: &str, path: String, last_name: bool, readers: Vec<String>) {
        let readers = if readers.is_empty() { inode.readers_for_event() } else { readers };
        let _ = self.events().send(FsEvent::FileDeleted {
            ino: inode.id,
            parent_ino: parent,
            name: name.to_string(),
            file_uuid: last_name.then(|| inode.file_uuid.clone()),
            readers,
            path,
        });
    }
}

enum Arrival {
    New,
    Moved,
    Skipped,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::ApiState;
    use crate::fsops::mounts::MountSetting;
    use crate::storage::local_dir::LocalDir;
    use crate::storage::sources::LocalMount;
    use crate::storage::tree::MountKind;
    use std::path::PathBuf;

    struct Mounted {
        state: Arc<ApiState>,
        pool: PathBuf,
        host: PathBuf,
        root: u64,
    }

    impl Drop for Mounted {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.host);
            let _ = std::fs::remove_dir_all(&self.pool);
        }
    }

    /// A host folder mounted at `/host`.
    fn mounted() -> Mounted {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let host = std::env::temp_dir().join(format!("rag-reconcile-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&host).unwrap();
        let setting = MountSetting {
            config_id: "/host".to_string(),
            kind: MountKind::LocalDir,
            owner_uid: 0,
            owner_gid: 0,
            acl: Acl { inherit: true, ..Acl::default() },
        };
        let row = state.files.attach_mounts(&[setting]).remove(0);
        let dir = Arc::new(LocalDir::new(&host).unwrap());
        state.files.sources().set_local(row.id, Some(LocalMount { dir, root_ino: row.root_ino }));
        Mounted { state, pool, host, root: row.root_ino }
    }

    impl Mounted {
        fn reconcile(&self, ino: u64) -> Reconciled {
            let folder = self.state.metadata.get_inode(ino).unwrap().unwrap();
            self.state.files.reconcile_folder(&folder).unwrap()
        }

        fn at(&self, folder: u64, name: &str) -> Option<u64> {
            self.state.metadata.lookup(folder, name).unwrap()
        }
    }

    /// New names become inodes, new content a new version, and a name the
    /// host took away leaves the tree at once and its inode goes once it has
    /// waited.
    #[test]
    fn what_the_host_changed_comes_into_the_tree() {
        let m = mounted();
        std::fs::write(m.host.join("a.txt"), "one").unwrap();
        std::fs::create_dir(m.host.join("d")).unwrap();
        std::fs::write(m.host.join("d/x"), "x").unwrap();
        let mut events = m.state.event_tx.subscribe();
        assert_eq!(m.reconcile(m.root), Reconciled { found: 2, ..Default::default() });
        let a = m.at(m.root, "a.txt").unwrap();
        let d = m.at(m.root, "d").unwrap();
        let mut created = Vec::new();
        while let Ok(event) = events.try_recv() {
            match event {
                FsEvent::FileCreated { name, .. } => created.push(format!("file {name}")),
                FsEvent::DirectoryCreated { name, .. } => created.push(format!("folder {name}")),
                _ => {}
            }
        }
        created.sort();
        assert_eq!(created, vec!["file a.txt", "folder d"]);
        assert_eq!(m.reconcile(d).found, 1);
        assert_eq!(m.reconcile(m.root), Reconciled::default(), "nothing changed");

        std::fs::write(m.host.join("a.txt"), "longer").unwrap();
        assert_eq!(m.reconcile(m.root).changed, 1);
        let changed = m.state.metadata.get_inode(a).unwrap().unwrap();
        assert_eq!((changed.size, changed.content_version), (6, 1));
        let read = m.state.files.read(&changed).unwrap();
        assert_eq!(std::fs::read_to_string(read.path()).unwrap(), "longer");

        let x = m.at(d, "x").unwrap();
        let x_uuid = m.state.metadata.get_inode(x).unwrap().unwrap().file_uuid.clone();
        std::fs::remove_file(m.host.join("d/x")).unwrap();
        assert_eq!(m.reconcile(d).vanished, 1);
        assert_eq!(m.at(d, "x"), None, "out of the tree at once");
        assert!(m.state.metadata.get_inode(x).unwrap().is_some(), "waiting");
        let mut events = m.state.event_tx.subscribe();
        assert_eq!(m.state.files.settle_vanished(Duration::ZERO), 1);
        assert!(m.state.metadata.get_inode(x).unwrap().is_none());
        let deleted = std::iter::from_fn(|| events.try_recv().ok()).find_map(|event| match event {
            FsEvent::FileDeleted { file_uuid, path, .. } => Some((file_uuid, path)),
            _ => None,
        });
        assert_eq!(deleted, Some((Some(x_uuid), "/host/d/x".to_string())));
    }

    /// A file renamed in its folder, moved to another folder (whichever is
    /// compared first), and a folder moved with what is in it, keep their
    /// inodes and uuids.
    #[test]
    fn a_file_or_folder_the_host_moved_keeps_its_inode() {
        let m = mounted();
        std::fs::write(m.host.join("a.txt"), "a").unwrap();
        std::fs::create_dir(m.host.join("sub")).unwrap();
        m.reconcile(m.root);
        let sub = m.at(m.root, "sub").unwrap();
        let a = m.at(m.root, "a.txt").unwrap();

        std::fs::rename(m.host.join("a.txt"), m.host.join("b.txt")).unwrap();
        let outcome = m.reconcile(m.root);
        assert_eq!((outcome.vanished, outcome.moved, outcome.found), (1, 1, 0));
        assert_eq!(m.at(m.root, "b.txt"), Some(a));

        // Away first, then found where it went.
        std::fs::rename(m.host.join("b.txt"), m.host.join("sub/b.txt")).unwrap();
        assert_eq!(m.reconcile(m.root).vanished, 1);
        assert_eq!(m.reconcile(sub).moved, 1);
        assert_eq!(m.at(sub, "b.txt"), Some(a));

        // Found where it went first: the old name in the tree is checked.
        std::fs::rename(m.host.join("sub/b.txt"), m.host.join("c.txt")).unwrap();
        assert_eq!(m.reconcile(m.root).moved, 1);
        assert_eq!((m.at(m.root, "c.txt"), m.at(sub, "b.txt")), (Some(a), None));

        // A folder and what is in it.
        std::fs::write(m.host.join("sub/inner"), "i").unwrap();
        m.reconcile(sub);
        let inner = m.at(sub, "inner").unwrap();
        std::fs::rename(m.host.join("sub"), m.host.join("moved")).unwrap();
        assert_eq!(m.reconcile(m.root).moved, 1);
        assert_eq!(m.at(m.root, "moved"), Some(sub));
        assert_eq!(m.at(sub, "inner"), Some(inner));
        assert_eq!(m.state.metadata.get_path(inner).unwrap().as_deref(), Some("/host/moved/inner"));
        assert_eq!(m.state.files.settle_vanished(Duration::ZERO), 0, "nothing was lost");
    }
}
