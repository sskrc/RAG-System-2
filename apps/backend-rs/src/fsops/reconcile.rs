//! Bringing what changed in an external mount's source from outside into
//! the tree (architecture-review-2026-10-16.md 段 S13d・S14).
//!
//! An external mount is a tree like any other, but its source can change
//! behind it: a user of the machine or a sync tool in a host folder, a
//! person or another app on Google Drive. A folder of the mount is compared
//! with its source when it is listed (the API, WebDAV, the mount's
//! `readdir`) and by the background walk, and one name of it when it is
//! looked up and the tree does not know it ([`FileOps::reconcile_name`]); a Drive's change feed says which
//! folders to compare ([`FileOps::follow_drive_changes`]):
//!
//! - a name the source has and the tree does not is a new inode, with a
//!   uuid of its own, owned as its folder decides;
//! - a name whose content version moved gets the next content version, so
//!   what was made of it is made again;
//! - a name the tree has and the source does not is taken out of the tree
//!   at once, and the inode waits ([`VANISHED_GRACE`]): an entry the source
//!   knows by the same key (a host file's `st_dev:st_ino`, a Drive file's
//!   id) found under another name meanwhile is the same entry moved, and
//!   keeps its inode, its uuid and everything that refers to them (shares,
//!   pages, photos, vectors). One not found goes, as a deletion goes.
//!
//! None of it is a user's action: there is no audit row, and the content's
//! writer is nobody we know.

use crate::common::event::FsEvent;
use crate::common::fs_error::FsError;
use crate::common::inode::{Acl, FileKind, Inode, NATIVE_MOUNT};
use crate::common::metadata::{InodeUpdate, RenameOutcome};
use crate::fsops::policy::NOBODY_UID;
use crate::fsops::FileOps;
use crate::storage::sources::{MountSource, SourceEntry};
use crate::storage::tree::KnownChild;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

/// How long an inode whose name the source took away waits to be found under
/// another name before it goes.
pub const VANISHED_GRACE: Duration = Duration::from_secs(60);

/// How long a folder of a remote mount (a Drive) compared this recently is
/// listed as the tree has it, without asking again: a page lists a folder
/// more than once, and the change feed brings in the rest.
const REMOTE_LISTING_FRESH: Duration = Duration::from_secs(10);

/// How long a remote mount that did not answer, or refused a folder, is not
/// asked again for a listing: each listing waited for the same failure
/// (project-review-fixes-2026-12-26.md).
const REMOTE_FAILURE_KEPT: Duration = Duration::from_secs(10);

/// How many comparison times are kept before the stale ones are dropped.
const COMPARED_PRUNE_AT: usize = 1024;

/// What did not answer a listing: the whole mount (Drive out of reach, its
/// sign-in refused), or one folder of it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Unanswered {
    Mount(u64),
    Folder(u64),
}

/// An inode whose name the source took away, waiting.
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
    /// Compare the folder `folder` of an external mount with its source, and
    /// bring the differences into the tree. Nothing for a folder of the
    /// native store. One comparison of a folder at a time.
    pub fn reconcile_folder(&self, folder: &Inode) -> Result<Reconciled, FsError> {
        if folder.kind != FileKind::Directory || folder.mount_id == NATIVE_MOUNT {
            return Ok(Reconciled::default());
        }
        let turn = self.content_turn(folder.id);
        let _turn = turn.lock();
        self.compare_folder(folder)
    }

    /// [`Self::reconcile_folder`] once the folder's turn is held.
    fn compare_folder(&self, folder: &Inode) -> Result<Reconciled, FsError> {
        let Some(listed) = self.sources().list_source(folder)? else {
            return Ok(Reconciled::default());
        };
        let source: HashMap<String, SourceEntry> = listed.into_iter().collect();
        let keys_outlive_writes = self.sources().keys_outlive_writes(folder.mount_id);
        let store = self.metadata();
        let mut outcome = Reconciled::default();
        let mut kept = HashSet::new();
        for entry in store.children_with_source(folder.id).map_err(FsError::from_store)? {
            // Most are as they were: nothing more is read of them.
            if source.get(&entry.name).is_some_and(|found| entry.is_still(found)) {
                kept.insert(entry.name);
                continue;
            }
            let Some(inode) = store.get_inode(entry.ino).map_err(FsError::from_store)? else {
                continue;
            };
            let same = match source.get(&entry.name) {
                Some(found) if found.kind == inode.kind && keys_outlive_writes => store
                    .external_entry(inode.id)
                    .map_err(FsError::from_store)?
                    .is_none_or(|recorded| recorded.key == found.key)
                    .then_some(found),
                Some(found) if found.kind == inode.kind && !self.is_another_known(&inode, &entry, found)? => Some(found),
                _ => None,
            };
            match same {
                Some(found) => {
                    kept.insert(entry.name);
                    if self.refresh(&inode, found)? {
                        outcome.changed += 1;
                    }
                }
                None => {
                    if self.vanish(folder, &entry.name, &inode)? {
                        outcome.vanished += 1;
                    }
                }
            }
        }
        for (name, found) in &source {
            if kept.contains(name) {
                continue;
            }
            match self.arrive(folder, name, found)? {
                Arrival::Moved => outcome.moved += 1,
                Arrival::New => outcome.found += 1,
                Arrival::Skipped => {}
            }
        }
        // The folder's own key, once: a folder moved in the source is found
        // by it, and a Drive's change feed names folders by it.
        if store.external_entry(folder.id).map_err(FsError::from_store)?.is_none() {
            if let Ok(Some(own)) = self.sources().stat_source(folder) {
                let _ = store.record_external(folder.id, &own.key, &own.version);
            }
        }
        let mut compared = self.compared.lock();
        // Only a time younger than `REMOTE_LISTING_FRESH` is ever read: the
        // older ones go once there are many, or the map kept every folder a
        // mount ever listed, gone ones too (github-issues-2-13-2026-11-24.md A14).
        if compared.len() >= COMPARED_PRUNE_AT {
            compared.retain(|_, at| at.elapsed() < REMOTE_LISTING_FRESH);
        }
        compared.insert(folder.id, Instant::now());
        drop(compared);
        // It answers again.
        let mut unanswered = self.unanswered.lock();
        unanswered.remove(&Unanswered::Mount(folder.mount_id));
        unanswered.remove(&Unanswered::Folder(folder.id));
        drop(unanswered);
        Ok(outcome)
    }

    /// Follow mount `mount_id`'s Drive change feed from where it stood, and
    /// compare the folders it names: the ones a changed file is in now, and
    /// the one the tree has it in. The first time, the feed is only started:
    /// what is there already comes in by the walk ([`Followed::Started`]).
    /// A feed Drive no longer knows starts again.
    pub fn follow_drive_changes(&self, mount_id: u64) -> Result<Followed, FsError> {
        let Some(mount) = self.sources().mount(mount_id) else {
            return Ok(Followed::Changes(0));
        };
        let MountSource::Drive(drive) = mount.source else {
            return Ok(Followed::Changes(0));
        };
        let store = self.metadata();
        let into_fs = |error: crate::storage::drive::DriveError| error.into_fs("");
        let Some(cursor) = store.mount_cursor(mount_id).map_err(FsError::from_store)? else {
            let start = drive.client().start_page_token().map_err(into_fs)?;
            store.set_mount_cursor(mount_id, Some(&start)).map_err(FsError::from_store)?;
            return Ok(Followed::Started);
        };
        let (changes, next) = match drive.client().changes_since(&cursor) {
            Ok(followed) => followed,
            Err(crate::storage::drive::DriveError::Refused(status, _)) if status.is_client_error() => {
                store.set_mount_cursor(mount_id, None).map_err(FsError::from_store)?;
                return self.follow_drive_changes(mount_id);
            }
            Err(error) => return Err(into_fs(error)),
        };
        let root_id = drive.root_id().map_err(into_fs)?;
        let mut folders = BTreeSet::new();
        for change in &changes {
            if let Some(id) = &change.file_id {
                if let Some(ino) = store.external_by_key(mount_id, id).map_err(FsError::from_store)? {
                    if let Some(known) = store.get_inode(ino).map_err(FsError::from_store)? {
                        if known.parent_id != 0 {
                            folders.insert(known.parent_id);
                        }
                    }
                }
            }
            for parent in change.file.iter().flat_map(|file| file.parents.iter().flatten()) {
                if *parent == root_id {
                    folders.insert(mount.root_ino);
                } else if let Some(ino) = store.external_by_key(mount_id, parent).map_err(FsError::from_store)? {
                    folders.insert(ino);
                }
            }
        }
        for ino in folders {
            let Some(folder) = store.get_inode(ino).map_err(FsError::from_store)? else {
                continue;
            };
            if folder.mount_id != mount_id {
                continue;
            }
            if let Err(error) = self.reconcile_folder(&folder) {
                tracing::debug!(ino, %error, "a Drive folder named by the change feed could not be compared");
            }
        }
        store.set_mount_cursor(mount_id, Some(&next)).map_err(FsError::from_store)?;
        Ok(Followed::Changes(changes.len()))
    }

    /// Whether a listing of `folder` waits for a remote service (a Drive):
    /// not for one compared a moment ago, nor while a failure is fresh.
    pub fn listing_asks_remote(&self, folder: &Inode) -> bool {
        folder.kind == FileKind::Directory && self.sources().is_remote(folder.mount_id) && !self.answered_recently(folder)
    }

    fn answered_recently(&self, folder: &Inode) -> bool {
        if self.compared.lock().get(&folder.id).is_some_and(|at| at.elapsed() < REMOTE_LISTING_FRESH) {
            return true;
        }
        let unanswered = self.unanswered.lock();
        [Unanswered::Mount(folder.mount_id), Unanswered::Folder(folder.id)]
            .iter()
            .any(|what| unanswered.get(what).is_some_and(|at| at.elapsed() < REMOTE_FAILURE_KEPT))
    }

    /// Bring the one name `name` of `folder` into the tree, when it is an
    /// external mount's and the tree does not know the name (a lookup, which
    /// a shell or an editor sends for many names that are nowhere). A host
    /// folder is asked for that name only; it is compared whole when the
    /// entry there is one the tree knows by another name, for what became of
    /// the other name decides which of the two keeps the inode. A remote
    /// folder is compared as for a listing.
    pub fn reconcile_name(&self, folder: &Inode, name: &str) {
        if folder.kind != FileKind::Directory || folder.mount_id == NATIVE_MOUNT {
            return;
        }
        if self.sources().is_remote(folder.mount_id) {
            return self.reconcile_before_listing(folder);
        }
        if let Err(error) = self.bring_name(folder, name) {
            tracing::debug!(ino = folder.id, %error, "a name of a mount's folder could not be compared with its source");
        }
    }

    fn bring_name(&self, folder: &Inode, name: &str) -> Result<(), FsError> {
        if self.sources().stat_name(folder, name)?.is_none() {
            return Ok(());
        }
        let turn = self.content_turn(folder.id);
        let _turn = turn.lock();
        let store = self.metadata();
        // Made while the turn was waited for (by the API, or a comparison).
        if store.lookup(folder.id, name).map_err(FsError::from_store)?.is_some() {
            return Ok(());
        }
        let Some(found) = self.sources().stat_name(folder, name)? else {
            return Ok(());
        };
        if store.external_by_key(folder.mount_id, &found.key).map_err(FsError::from_store)?.is_some() {
            self.compare_folder(folder)?;
        } else {
            self.arrive(folder, name, &found)?;
        }
        Ok(())
    }

    /// [`Self::reconcile_folder`] of `folder` before it is listed (the API,
    /// WebDAV, the mount). A folder of a remote mount compared a moment ago
    /// is not asked about again, and neither is one that failed a moment
    /// ago ([`REMOTE_FAILURE_KEPT`]). A failure is logged: the listing shows
    /// what the tree has.
    pub fn reconcile_before_listing(&self, folder: &Inode) {
        if folder.kind != FileKind::Directory || folder.mount_id == NATIVE_MOUNT {
            return;
        }
        let remote = self.sources().is_remote(folder.mount_id);
        if remote && self.answered_recently(folder) {
            return;
        }
        let turn = self.content_turn(folder.id);
        let _turn = turn.lock();
        // Another listing may have asked while this one waited for the turn.
        if remote && self.answered_recently(folder) {
            return;
        }
        if let Err(error) = self.compare_folder(folder) {
            if remote {
                let what = match error {
                    FsError::Unavailable(_) => Unanswered::Mount(folder.mount_id),
                    _ => Unanswered::Folder(folder.id),
                };
                let mut unanswered = self.unanswered.lock();
                if unanswered.len() >= COMPARED_PRUNE_AT {
                    unanswered.retain(|_, at| at.elapsed() < REMOTE_FAILURE_KEPT);
                }
                unanswered.insert(what, Instant::now());
            }
            tracing::debug!(ino = folder.id, %error, "a mount's folder could not be compared with its source");
        }
    }

    /// [`Self::reconcile_before_listing`] of `ino`, off the async threads.
    pub async fn reconcile_before_listing_async(self: &Arc<Self>, ino: u64) {
        let this = self.clone();
        let _ = tokio::task::spawn_blocking(move || {
            if let Ok(Some(folder)) = this.metadata().get_inode(ino) {
                this.reconcile_before_listing(&folder);
            }
        })
        .await;
    }

    /// The inodes an external mount's source took the name of, that were
    /// waiting to be found when the server stopped: they wait again, from
    /// now, and go as any other ([`Self::settle_vanished`]) unless found.
    /// Returns how many there were.
    pub fn adopt_waiting(&self) -> usize {
        let store = self.metadata();
        let inos = match store.list_waiting_external_inodes() {
            Ok(inos) => inos,
            Err(error) => {
                tracing::warn!(%error, "the entries waiting to be found could not be listed");
                return 0;
            }
        };
        let places: HashMap<u64, String> = store
            .list_mounts()
            .unwrap_or_default()
            .into_iter()
            .map(|mount| (mount.id, format!("/{}", mount.config_id.trim_matches('/'))))
            .collect();
        let mut vanished = self.vanished.lock();
        let mut adopted = 0;
        for ino in inos {
            let Ok(Some(inode)) = store.get_inode(ino) else {
                continue;
            };
            vanished.entry(ino).or_insert_with(|| {
                adopted += 1;
                Vanished {
                    parent: 0,
                    name: inode.name.clone(),
                    path: places.get(&inode.mount_id).cloned().unwrap_or_default(),
                    readers: crate::common::acl::reader_list(&inode),
                    since: Instant::now(),
                }
            });
        }
        adopted
    }

    /// The inodes whose name the source took away more than `grace` ago and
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

    /// Whether what a host now has under the name of `inode` is another
    /// entry the tree knows, to be named here in its place: a folder moved
    /// over this one (what is in it goes with it), or a file that has its
    /// old name still (a hard link). A file moved over this one is not: the
    /// name keeps its inode, as it does when an editor puts a new file in
    /// its place, and the moved one's inode goes with its old name.
    fn is_another_known(&self, inode: &Inode, entry: &KnownChild, found: &SourceEntry) -> Result<bool, FsError> {
        if entry.key.as_deref() == Some(found.key.as_str()) {
            return Ok(false);
        }
        let store = self.metadata();
        let Some(ino) = store.external_by_key(inode.mount_id, &found.key).map_err(FsError::from_store)? else {
            return Ok(false);
        };
        let Some(other) = store.get_inode(ino).map_err(FsError::from_store)? else {
            return Ok(false);
        };
        Ok(other.id != inode.id
            && other.kind == found.kind
            && (found.kind == FileKind::Directory || (other.parent_id != 0 && self.sources().still_named(&other, &found.key))))
    }

    /// Whether the content of `inode` moved since it was recorded; when it
    /// did, the next content version, the source's size and date, and the
    /// news (FileModified).
    fn refresh(&self, inode: &Inode, found: &SourceEntry) -> Result<bool, FsError> {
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
            self.announce(FsEvent::FileModified { ino: inode.id, parent_ino: inode.parent_id });
            changed = true;
        }
        store.record_external(inode.id, &found.key, &found.version).map_err(FsError::from_store)?;
        Ok(changed)
    }

    /// The source has no `folder/name` (or it is another kind, or another
    /// entry, now): the name leaves the tree, and the inode waits to be
    /// found under another one. A mount's root never does. Returns whether
    /// an inode is waiting.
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
                readers: crate::common::acl::reader_list(inode),
                since: Instant::now(),
            },
        );
        Ok(true)
    }

    /// The source has `folder/name` and the tree does not: an inode the source
    /// knows by the same key comes here (moved), or a new one is made.
    fn arrive(&self, folder: &Inode, name: &str, found: &SourceEntry) -> Result<Arrival, FsError> {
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
        // As `NewChild::derive` has it: the folder's ACL comes down only
        // from a folder that passes it on (AR-14).
        if folder.acl.inherit {
            acl.entries = folder.acl.entries.clone();
            acl.inherit = true;
            acl.inherit_owner = folder.acl.inherit_owner;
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

    /// `known` is the entry the source now has at `folder/name`: back from
    /// waiting, moved from where the tree still names it, or a second name
    /// a host gave it (a hard link).
    fn arrive_known(&self, folder: &Inode, name: &str, found: &SourceEntry, known: &Inode) -> Result<Arrival, FsError> {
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
        // Still named elsewhere: moved, unless the source still has it there.
        if self.sources().still_named(known, &found.key) {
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

    /// Every inode of `mount` out of the tree, as if its source had deleted
    /// them all: its root's tree, the deepest first, then what of it no name
    /// reaches (waiting to be found). The source is left alone. Returns how
    /// many inodes went.
    pub(crate) fn forget_mount_inodes(&self, mount: &crate::storage::tree::MountRow) -> Result<usize, FsError> {
        let store = self.metadata();
        let place = format!("/{}", mount.config_id.trim_matches('/'));
        let root = Vanished {
            parent: 0,
            name: place.rsplit('/').next().unwrap_or_default().to_string(),
            path: place.clone(),
            readers: Vec::new(),
            since: Instant::now(),
        };
        let mut removed = self.forget_tree(mount.root_ino, &root)?;
        // What went is gone from the store once the removals are done; what
        // is left had no name already, or a handle holds it.
        self.lifecycle().settle();
        for ino in store.inodes_of_mount(mount.id).map_err(FsError::from_store)? {
            if self.lifecycle().is_nameless(ino) {
                continue;
            }
            let waiting = self.vanished.lock().remove(&ino);
            let gone = match waiting {
                Some(gone) => gone,
                None => {
                    let Some(left) = store.get_inode(ino).map_err(FsError::from_store)? else {
                        continue;
                    };
                    Vanished {
                        parent: 0,
                        name: left.name.clone(),
                        path: format!("{place}/{}", left.name),
                        readers: Vec::new(),
                        since: Instant::now(),
                    }
                }
            };
            removed += self.forget_tree(ino, &gone)?;
        }
        Ok(removed)
    }

    /// Take the waiting inode `ino` and everything below it out of the tree,
    /// leaving the source alone (it is gone there already). Returns how many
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
                let outcome = store.remove_empty_directory(folder, &name, child.id).map_err(FsError::from_store)?;
                if outcome == crate::common::metadata::RemoveDirOutcome::Removed {
                    self.lifecycle().last_name_gone(child.id);
                }
                self.announce(FsEvent::DirectoryDeleted { ino: child.id, parent_ino: folder, name });
            } else {
                let outcome = store.unlink_child_if(folder, &name, child.id).map_err(FsError::from_store)?;
                let last_name = matches!(outcome, crate::common::metadata::UnlinkOutcome::Removed { last_name: true });
                if last_name {
                    self.lifecycle().last_name_gone(child.id);
                }
                self.announce_forgotten(&child, folder, &name, path, last_name, Vec::new());
            }
            removed += 1;
        }
        self.lifecycle().last_name_gone(top.id);
        if top.kind == FileKind::Directory {
            self.announce(FsEvent::DirectoryDeleted { ino: top.id, parent_ino: gone.parent, name: gone.name.clone() });
        } else {
            self.announce_forgotten(&top, gone.parent, &gone.name, gone.path.clone(), true, gone.readers.clone());
        }
        Ok(removed + 1)
    }

    /// A file the source deleted is announced as a deletion is: with its uuid
    /// when it was the last name, who could see it, and where it was.
    fn announce_forgotten(&self, inode: &Inode, parent: u64, name: &str, path: String, last_name: bool, readers: Vec<String>) {
        let readers = if readers.is_empty() { crate::common::acl::reader_list(inode) } else { readers };
        self.announce(FsEvent::FileDeleted {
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

/// What following a Drive's change feed did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Followed {
    /// The feed was started: the mount wants a walk.
    Started,
    /// How many changes were read.
    Changes(usize),
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::ApiState;
    use crate::fsops::mounts::MountSetting;
    use crate::storage::local_dir::LocalDir;
    use crate::storage::sources::{AttachedMount, MountSource};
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
        state.files.sources().attach(row.id, Some(AttachedMount { source: MountSource::Local(dir), root_ino: row.root_ino }));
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

    /// What a folder of a mount costs to compare with its source: the first
    /// time, again with nothing changed, and with half of it gone. Run by hand
    /// (performance-2026-12-26.md):
    /// `cargo test --release -p fs --lib what_a_mounted_folder_costs -- --ignored --nocapture`
    #[test]
    #[ignore = "a measurement"]
    fn what_a_mounted_folder_costs() {
        const FILES: usize = 5000;
        let m = mounted();
        for n in 0..FILES {
            std::fs::write(m.host.join(format!("IMG_{n:05}.JPG")), "x").unwrap();
        }
        let timed = |what: &str| {
            let started = Instant::now();
            let outcome = m.reconcile(m.root);
            println!("{what:<20} {:>7.0} ms {outcome:?}", started.elapsed().as_secs_f64() * 1e3);
        };
        timed("the first time");
        timed("nothing changed");
        for n in 0..FILES / 2 {
            std::fs::remove_file(m.host.join(format!("IMG_{n:05}.JPG"))).unwrap();
        }
        timed("half of it gone");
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
        m.state.files.lifecycle().settle();
        assert!(m.state.metadata.get_inode(x).unwrap().is_none());
        let deleted = std::iter::from_fn(|| events.try_recv().ok()).find_map(|event| match event {
            FsEvent::FileDeleted { file_uuid, path, .. } => Some((file_uuid, path)),
            _ => None,
        });
        assert_eq!(deleted, Some((Some(x_uuid), "/host/d/x".to_string())));
    }

    /// A name looked up is asked for by itself: one the host made comes in,
    /// one that is nowhere changes nothing, and neither do the other names.
    #[test]
    fn a_name_looked_up_is_compared_alone() {
        let m = mounted();
        std::fs::write(m.host.join("gone.txt"), "g").unwrap();
        m.reconcile(m.root);
        // Made before the other goes: the host may give a new file the number
        // of one just removed, and it would be that one, renamed.
        std::fs::write(m.host.join("new.txt"), "n").unwrap();
        std::fs::write(m.host.join("other.txt"), "o").unwrap();
        std::fs::remove_file(m.host.join("gone.txt")).unwrap();
        let root = m.state.metadata.get_inode(m.root).unwrap().unwrap();

        for nowhere in [".git", "HEAD", "..", "a/b", ""] {
            m.state.files.reconcile_name(&root, nowhere);
        }
        assert_eq!((m.at(m.root, "new.txt"), m.at(m.root, "other.txt")), (None, None));
        assert!(m.at(m.root, "gone.txt").is_some(), "a listing's to find out");

        m.state.files.reconcile_name(&root, "new.txt");
        let new = m.at(m.root, "new.txt").expect("found by its name");
        assert_eq!(m.at(m.root, "other.txt"), None, "not asked for");
        m.state.files.reconcile_name(&root, "new.txt");
        assert_eq!(m.reconcile(m.root), Reconciled { found: 1, vanished: 1, ..Default::default() });
        assert_eq!(m.at(m.root, "new.txt"), Some(new));
        assert_eq!(m.reconcile(m.root), Reconciled::default(), "nothing changed");
    }

    /// A name looked up whose entry the tree knows by another name: renamed,
    /// it keeps its inode; set aside as a backup by an editor that then
    /// wrote the file anew, the file keeps its inode and the backup is new.
    #[test]
    fn a_name_looked_up_that_was_another_is_settled_as_a_listing_does() {
        let m = mounted();
        std::fs::write(m.host.join("a.txt"), "a").unwrap();
        std::fs::write(m.host.join("doc.txt"), "one").unwrap();
        m.reconcile(m.root);
        let a = m.at(m.root, "a.txt").unwrap();
        let doc = m.at(m.root, "doc.txt").unwrap();
        let root = m.state.metadata.get_inode(m.root).unwrap().unwrap();

        std::fs::rename(m.host.join("a.txt"), m.host.join("b.txt")).unwrap();
        m.state.files.reconcile_name(&root, "b.txt");
        assert_eq!((m.at(m.root, "b.txt"), m.at(m.root, "a.txt")), (Some(a), None));

        std::fs::rename(m.host.join("doc.txt"), m.host.join("doc.txt~")).unwrap();
        std::fs::write(m.host.join("doc.txt"), "two!").unwrap();
        m.state.files.reconcile_name(&root, "doc.txt~");
        assert_eq!(m.at(m.root, "doc.txt"), Some(doc));
        let backup = m.at(m.root, "doc.txt~").expect("the backup is there");
        assert_ne!(backup, doc);
    }

    /// A folder the host deleted goes with everything below it, folders
    /// too, once it has waited.
    #[test]
    fn a_folder_the_host_deleted_goes_whole() {
        let m = mounted();
        std::fs::create_dir_all(m.host.join("top/inner")).unwrap();
        std::fs::write(m.host.join("top/inner/f"), "f").unwrap();
        m.reconcile(m.root);
        let top = m.at(m.root, "top").unwrap();
        m.reconcile(top);
        let inner = m.at(top, "inner").unwrap();
        m.reconcile(inner);
        let f = m.at(inner, "f").unwrap();
        std::fs::remove_dir_all(m.host.join("top")).unwrap();
        assert_eq!(m.reconcile(m.root).vanished, 1);
        assert_eq!(m.state.files.settle_vanished(Duration::ZERO), 3);
        m.state.files.lifecycle().settle();
        for ino in [top, inner, f] {
            assert!(m.state.metadata.get_inode(ino).unwrap().is_none(), "{ino} is gone");
        }
        assert!(m.state.metadata.list_waiting_external_inodes().unwrap().is_empty());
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

    /// A known name renamed over another known one, two names exchanged, a
    /// name made a hard link of another, and a folder moved over an empty
    /// one: each comparison ends with the tree as the host has it, and the
    /// next one finds nothing.
    #[test]
    fn a_known_entry_put_over_another_is_settled() {
        let m = mounted();
        let write = |name: &str, content: &str| std::fs::write(m.host.join(name), content).unwrap();
        let rename = |from: &str, to: &str| std::fs::rename(m.host.join(from), m.host.join(to)).unwrap();
        for (name, content) in [("a", "a"), ("b", "bb"), ("c", "ccc"), ("d", "dddd")] {
            write(name, content);
        }
        for folder in ["e", "f"] {
            std::fs::create_dir(m.host.join(folder)).unwrap();
        }
        write("e/in", "in");
        m.reconcile(m.root);
        let [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map(|name| m.at(m.root, name).unwrap());
        m.reconcile(e);
        let inside = m.at(e, "in").unwrap();
        let size = |ino: u64| m.state.metadata.get_inode(ino).unwrap().unwrap().size;

        // The name after it in the order, and the one before it.
        rename("a", "b");
        m.reconcile(m.root);
        assert_eq!((m.at(m.root, "a"), m.at(m.root, "b"), size(b)), (None, Some(b), 1));
        rename("d", "c");
        m.reconcile(m.root);
        assert_eq!((m.at(m.root, "d"), m.at(m.root, "c"), size(c)), (None, Some(c), 4));
        assert_eq!(m.reconcile(m.root), Reconciled::default());

        rename("b", "t");
        rename("c", "b");
        rename("t", "c");
        m.reconcile(m.root);
        assert_eq!((m.at(m.root, "b"), m.at(m.root, "c")), (Some(b), Some(c)));
        assert_eq!((size(b), size(c)), (4, 1));
        assert_eq!(m.reconcile(m.root), Reconciled::default());

        std::fs::remove_file(m.host.join("b")).unwrap();
        std::fs::hard_link(m.host.join("c"), m.host.join("b")).unwrap();
        m.reconcile(m.root);
        assert_eq!((m.at(m.root, "b"), m.at(m.root, "c")), (Some(c), Some(c)), "one entry of two names");
        assert_eq!(m.reconcile(m.root), Reconciled::default());

        rename("e", "f");
        m.reconcile(m.root);
        assert_eq!((m.at(m.root, "e"), m.at(m.root, "f"), m.at(e, "in")), (None, Some(e), Some(inside)));
        assert_eq!(m.reconcile(m.root), Reconciled::default());

        m.state.files.settle_vanished(Duration::ZERO);
        m.state.files.lifecycle().settle();
        for gone in [a, b, d] {
            assert!(m.state.metadata.get_inode(gone).unwrap().is_none(), "{gone} is gone");
        }
        for kept in [c, e, inside] {
            assert!(m.state.metadata.get_inode(kept).unwrap().is_some(), "{kept} is kept");
        }
    }

    /// An entry waiting to be found when the server stopped is not swept as
    /// a nameless native file at the start (no deletion would be announced,
    /// and a vector would stay): it waits again and goes as a deletion goes.
    /// The root of a detached mount is not swept either.
    #[test]
    fn what_was_waiting_at_a_restart_waits_again() {
        let m = mounted();
        std::fs::write(m.host.join("a.txt"), "a").unwrap();
        m.reconcile(m.root);
        let a = m.at(m.root, "a.txt").unwrap();
        let uuid = m.state.metadata.get_inode(a).unwrap().unwrap().file_uuid.clone();
        std::fs::remove_file(m.host.join("a.txt")).unwrap();
        assert_eq!(m.reconcile(m.root).vanished, 1);
        // A restart: the waiting list is in memory only.
        m.state.files.vanished.lock().clear();
        m.state.files.attach_mounts(&[]);
        assert!(m.state.metadata.list_nameless_inodes().unwrap().is_empty(), "neither the waiting file nor the detached root");
        assert_eq!(m.state.metadata.list_waiting_external_inodes().unwrap(), vec![a]);

        assert_eq!(m.state.files.adopt_waiting(), 1);
        assert_eq!(m.state.files.adopt_waiting(), 0, "once");
        let mut events = m.state.event_tx.subscribe();
        assert_eq!(m.state.files.settle_vanished(Duration::ZERO), 1);
        m.state.files.lifecycle().settle();
        assert!(m.state.metadata.get_inode(a).unwrap().is_none());
        assert!(m.state.metadata.get_inode(m.root).unwrap().is_some(), "the detached root stays");
        let deleted = std::iter::from_fn(|| events.try_recv().ok()).find_map(|event| match event {
            FsEvent::FileDeleted { file_uuid, .. } => Some(file_uuid),
            _ => None,
        });
        assert_eq!(deleted, Some(Some(uuid)));
    }

    /// 段 S14: a Google Drive folder mounted at `/drive`, its feed started.
    struct DriveMounted {
        state: Arc<ApiState>,
        pool: PathBuf,
        cache: PathBuf,
        fake: Arc<crate::storage::test_drive::FakeDrive>,
        /// The mounted folder's Drive id.
        folder: String,
        mount: u64,
        root: u64,
    }

    impl Drop for DriveMounted {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.cache);
            let _ = std::fs::remove_dir_all(&self.pool);
        }
    }

    fn drive_mounted() -> DriveMounted {
        let (state, pool) = crate::api::test_support::test_state_with_pool();
        let fake = crate::storage::test_drive::FakeDrive::new();
        let folder = fake.put_folder("myDriveRoot", "mounted");
        let cache = std::env::temp_dir().join(format!("rag-drive-mount-{}", uuid::Uuid::new_v4()));
        let drive = Arc::new(fake.source(&folder, &cache, 1 << 30));
        let setting = MountSetting {
            config_id: "/drive".to_string(),
            kind: MountKind::Drive,
            owner_uid: 0,
            owner_gid: 0,
            acl: Acl { inherit: true, ..Acl::default() },
        };
        let row = state.files.attach_mounts(&[setting]).remove(0);
        state.files.sources().attach(row.id, Some(AttachedMount { source: MountSource::Drive(drive), root_ino: row.root_ino }));
        assert_eq!(state.files.follow_drive_changes(row.id).unwrap(), Followed::Started);
        DriveMounted { state, pool, cache, fake, folder, mount: row.id, root: row.root_ino }
    }

    impl DriveMounted {
        fn at(&self, folder: u64, name: &str) -> Option<u64> {
            self.state.metadata.lookup(folder, name).unwrap()
        }

        fn inode(&self, ino: u64) -> Arc<Inode> {
            self.state.metadata.get_inode(ino).unwrap().unwrap()
        }

        fn text(&self, ino: u64) -> String {
            let read = self.state.files.read(&self.inode(ino)).unwrap();
            std::fs::read_to_string(read.path()).unwrap()
        }

        fn follow(&self) -> Followed {
            self.state.files.follow_drive_changes(self.mount).unwrap()
        }
    }

    /// What the Web does in a Drive mount is done on Drive first: folders,
    /// uploads, new contents, renames, moves, deletes (to Drive's trash).
    /// The mount's own writes are refused (EROFS); its reads come from the
    /// copy.
    #[tokio::test]
    async fn file_ops_in_a_drive_mount_change_the_drive() {
        use crate::fsops::{Contents, OpCtx, Origin, Source};
        let m = drive_mounted();
        let root = OpCtx::user(0, Source::Web);
        let docs = m.state.files.mkdir(&root, m.root, "docs", None).unwrap();
        let docs_id = m.fake.find(&m.folder, "docs").pop().expect("made on Drive");
        assert_eq!(m.state.metadata.external_entry(docs.id).unwrap().unwrap().key, docs_id);

        let source = m.pool.join("hello.txt");
        std::fs::write(&source, "hello").unwrap();
        let plan = m.state.files.plan_create(&root, docs.id, "a.txt", false).unwrap();
        let written = m.state.files.commit_create(&root, &plan, Origin::Kept(&source)).await.unwrap();
        let a_id = m.fake.find(&docs_id, "a.txt").pop().expect("uploaded");
        assert_eq!(m.fake.file(&a_id).content, b"hello");
        assert_eq!(m.text(written.inode.id), "hello");

        let replaced = m.state.files.replace_contents(&root, written.inode.id, Contents::Bytes(b"bye".to_vec())).await.unwrap();
        assert_eq!(m.fake.file(&a_id).content, b"bye");
        assert_eq!((replaced.content_version, replaced.size), (1, 3));
        assert_eq!(m.text(replaced.id), "bye");

        m.state.files.rename(&root, &m.inode(replaced.id), m.root, "b.txt").unwrap();
        let moved = m.fake.file(&a_id);
        assert_eq!((moved.name.as_str(), moved.parent.as_deref()), ("b.txt", Some(m.folder.as_str())));

        let file = m.inode(replaced.id);
        assert_eq!(m.state.files.sources().open(&file, libc::O_WRONLY).err(), Some(libc::EROFS));
        assert_eq!(m.state.files.sources().truncate(&file, 0), Err(FsError::ReadOnly));
        assert!(m.state.files.sources().open(&file, libc::O_RDONLY).is_ok());

        m.state.files.delete(&root, &file).await.unwrap();
        assert!(m.fake.file(&a_id).trashed, "to Drive's trash");
        let docs = m.inode(docs.id);
        m.state.files.delete(&root, &docs).await.unwrap();
        assert!(m.fake.file(&docs_id).trashed);
        // The mount's own writes were followed in the feed: nothing to do.
        m.follow();
        assert_eq!((m.at(m.root, "b.txt"), m.at(m.root, "docs")), (None, None));
    }

    /// What changes on Drive comes in through the feed: a new file, a new
    /// name, a move to another folder (the same inode and uuid), new
    /// content (the next version, read anew), and the trash (a deletion
    /// once it has waited).
    #[test]
    fn what_changes_on_the_drive_comes_into_the_tree() {
        let m = drive_mounted();
        let sub_id = m.fake.put_folder(&m.folder, "sub");
        let a_id = m.fake.put(&m.folder, "a.txt", b"one");
        // The feed names the folders; the root was never listed.
        assert_eq!(m.follow(), Followed::Changes(2));
        let a = m.at(m.root, "a.txt").expect("found through the feed");
        let sub = m.at(m.root, "sub").unwrap();
        let uuid = m.inode(a).file_uuid.clone();
        assert_eq!(m.text(a), "one");

        m.fake.edit(&a_id, |file| file.name = "renamed.txt".to_string());
        m.follow();
        assert_eq!((m.at(m.root, "renamed.txt"), m.at(m.root, "a.txt")), (Some(a), None));

        m.fake.edit(&a_id, |file| file.parent = Some(sub_id.clone()));
        m.follow();
        assert_eq!(m.at(sub, "renamed.txt"), Some(a));
        assert_eq!(m.inode(a).file_uuid, uuid);

        m.fake.edit(&a_id, |file| file.content = b"two!".to_vec());
        m.follow();
        let changed = m.inode(a);
        assert_eq!((changed.size, changed.content_version), (4, 1));
        assert_eq!(m.text(a), "two!");

        // Moved out of the mounted folder: gone from the tree.
        m.fake.edit(&a_id, |file| file.trashed = true);
        let mut events = m.state.event_tx.subscribe();
        m.follow();
        assert_eq!(m.at(sub, "renamed.txt"), None);
        assert_eq!(m.state.files.settle_vanished(Duration::ZERO), 1);
        m.state.files.lifecycle().settle();
        assert!(m.state.metadata.get_inode(a).unwrap().is_none());
        let deleted = std::iter::from_fn(|| events.try_recv().ok()).find_map(|event| match event {
            FsEvent::FileDeleted { file_uuid, path, .. } => Some((file_uuid, path)),
            _ => None,
        });
        assert_eq!(deleted, Some((Some(uuid), "/drive/sub/renamed.txt".to_string())));
        assert_eq!(m.state.files.settle_vanished(Duration::ZERO), 0);
    }

    /// A Drive that does not answer is not asked again by every listing: for
    /// a while none of the mount's folders is, or only not the one it
    /// refused. A comparison asked for by itself still asks, and once it is
    /// answered so do the listings.
    #[test]
    fn a_drive_that_failed_is_not_asked_by_every_listing() {
        use std::sync::atomic::Ordering;
        let m = drive_mounted();
        m.fake.put_folder(&m.folder, "sub");
        m.fake.put_folder(&m.folder, "side");
        m.follow();
        let (root, sub, side) = (m.inode(m.root), m.inode(m.at(m.root, "sub").unwrap()), m.inode(m.at(m.root, "side").unwrap()));
        let files = &m.state.files;
        let asked = |folder: &Inode| {
            let before = m.fake.lists.load(Ordering::SeqCst);
            files.reconcile_before_listing(folder);
            m.fake.lists.load(Ordering::SeqCst) - before
        };
        assert!(!files.listing_asks_remote(&root), "compared a moment ago");

        *m.fake.refused_lists.lock() = Some(403);
        assert!(files.listing_asks_remote(&sub));
        assert_eq!((asked(&sub), asked(&sub)), (1, 0), "that folder only");
        *m.fake.refused_lists.lock() = Some(503);
        assert_eq!((asked(&side), asked(&side)), (1, 0));
        assert!(!files.listing_asks_remote(&side));

        *m.fake.refused_lists.lock() = None;
        files.reconcile_folder(&side).unwrap();
        files.compared.lock().clear();
        assert_eq!(asked(&side), 1, "answered since");
        assert_eq!(asked(&sub), 0, "its own refusal is still fresh");
        files.reconcile_folder(&sub).unwrap();
        files.compared.lock().clear();
        assert_eq!(asked(&sub), 1);
    }

    /// Two files of one name in a Drive folder are two inodes; the one the
    /// tree had keeps its inode under the name the listing gives it.
    #[test]
    fn a_second_file_of_the_same_name_is_another_inode() {
        let m = drive_mounted();
        let first = m.fake.put(&m.folder, "same.txt", b"1");
        m.follow();
        let ino = m.at(m.root, "same.txt").unwrap();
        let second = m.fake.put(&m.folder, "same.txt", b"2");
        m.follow();
        assert_eq!(m.at(m.root, "same.txt"), Some(ino));
        let other = m.at(m.root, &format!("same.txt ({second})")).unwrap();
        assert_ne!(other, ino);
        assert_eq!(m.state.metadata.external_entry(ino).unwrap().unwrap().key, first);
        assert_eq!(m.text(other), "2");
    }
}
