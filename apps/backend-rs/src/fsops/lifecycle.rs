//! When an inode whose last name went is removed
//! (architecture-review-lifecycle-2026-10-17.md, AR-12).
//!
//! POSIX keeps an unlinked file usable through the descriptors that had it
//! open. The mount's handles (FUSE, and SMB through it) are counted here,
//! and every way a last name goes hands the inode here: the mount's unlink,
//! rmdir and rename over a name, the Web's, WebDAV's and the AI chat's
//! delete and overwrite, and a source's own deletion. An inode no handle
//! holds is removed on the removal thread; one a handle holds is removed at
//! that handle's last close. The API used to remove the blob inside the
//! request, under the file an SMB client had open, and FUSE kept this rule
//! to itself.
//!
//! Removing an inode's data also unlinks its thumbnails and previews in the
//! folders the thumbnailer is writing into, and inside a request that held
//! the writer for 0.2–0.5 s (sqlite-writer-hold-leftovers-2026-10-13.md):
//! it is done on a thread of its own. The nameless row is the durable
//! record: if the process stops before the thread gets to it, the next
//! start removes it (`Native::remove_nameless_inodes`).

use crate::storage::sources::Sources;
use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::Arc;

/// How many removals may wait for the thread; past it, the caller removes
/// the inode itself rather than let the queue grow.
const REMOVAL_QUEUE_CAPACITY: usize = 4_096;

#[derive(Default)]
struct State {
    /// How many of the mount's handles hold each inode.
    open: HashMap<u64, usize>,
    /// Nameless inodes a handle holds: removed at the last close.
    orphans: HashSet<u64>,
    /// Nameless inodes no handle holds, waiting for the thread. A handle is
    /// not opened on them, as if they were gone already.
    removing: HashSet<u64>,
}

enum Removal {
    Inode(u64),
    /// Answered once every removal queued before it is done.
    Settle(SyncSender<()>),
}

pub struct InodeLifecycle {
    sources: Arc<Sources>,
    state: Arc<Mutex<State>>,
    removals: SyncSender<Removal>,
}

impl InodeLifecycle {
    /// The lifecycle of `sources`' inodes, with its removal thread (which
    /// ends with it).
    pub fn new(sources: Arc<Sources>) -> Self {
        let (removals, queue) = sync_channel::<Removal>(REMOVAL_QUEUE_CAPACITY);
        let state = Arc::new(Mutex::new(State::default()));
        {
            let (sources, state) = (sources.clone(), state.clone());
            std::thread::Builder::new()
                .name("inode-removals".into())
                .spawn(move || {
                    while let Ok(removal) = queue.recv() {
                        match removal {
                            Removal::Inode(ino) => {
                                remove_now(&sources, ino);
                                state.lock().removing.remove(&ino);
                            }
                            Removal::Settle(done) => {
                                let _ = done.send(());
                            }
                        }
                    }
                })
                .expect("failed to spawn the inode removal thread");
        }
        Self { sources, state, removals }
    }

    /// A handle on `ino` opens; refused (ENOENT) when `ino` lost its last
    /// name and is being removed. Counted in the same step as the removal is
    /// decided ([`Self::last_name_gone`]), so the thread never removes what
    /// a handle was just opened on.
    pub fn opened(&self, ino: u64) -> Result<(), i32> {
        let mut state = self.state.lock();
        if state.removing.contains(&ino) {
            return Err(libc::ENOENT);
        }
        *state.open.entry(ino).or_default() += 1;
        Ok(())
    }

    /// A handle on `ino` closed. The last one on an inode whose last name
    /// went removes it. Returns whether `ino` has no name (nothing to
    /// announce as modified).
    pub fn closed(&self, ino: u64) -> bool {
        let mut state = self.state.lock();
        let left = match state.open.get_mut(&ino) {
            Some(count) => {
                *count = count.saturating_sub(1);
                *count
            }
            None => 0,
        };
        if left == 0 {
            state.open.remove(&ino);
            if state.orphans.remove(&ino) {
                state.removing.insert(ino);
                drop(state);
                self.queue(ino);
                return true;
            }
        }
        state.orphans.contains(&ino) || state.removing.contains(&ino)
    }

    /// The last name of `ino` went: its data and its row go now (on the
    /// thread), or, while a handle holds it, at that handle's last close.
    pub fn last_name_gone(&self, ino: u64) {
        let mut state = self.state.lock();
        if state.open.get(&ino).is_some_and(|count| *count > 0) {
            state.orphans.insert(ino);
            return;
        }
        if !state.removing.insert(ino) {
            return;
        }
        drop(state);
        self.queue(ino);
    }

    /// Whether `ino` lost its last name and is waiting to be removed.
    pub fn is_being_removed(&self, ino: u64) -> bool {
        self.state.lock().removing.contains(&ino)
    }

    /// Whether `ino` lost its last name and waits to be removed, now or at
    /// the last close of a handle.
    pub fn is_nameless(&self, ino: u64) -> bool {
        let state = self.state.lock();
        state.removing.contains(&ino) || state.orphans.contains(&ino)
    }

    /// Wait until every removal queued so far is done.
    pub fn settle(&self) {
        let (done, answer) = sync_channel(1);
        if self.removals.send(Removal::Settle(done)).is_ok() {
            let _ = answer.recv();
        }
    }

    /// Hand `ino` (marked `removing`) to the thread; with the queue full,
    /// remove it here, waiting instead of letting the queue grow.
    fn queue(&self, ino: u64) {
        if self.removals.try_send(Removal::Inode(ino)).is_err() {
            remove_now(&self.sources, ino);
            self.state.lock().removing.remove(&ino);
        }
    }
}

fn remove_now(sources: &Sources, ino: u64) {
    if let Err(error) = sources.remove_inode_data(ino) {
        tracing::warn!(ino, %error, "a nameless inode could not be removed; the next start removes it");
    }
}

#[cfg(test)]
mod tests {
    use crate::api::test_support::{make_inode, test_state};
    use crate::common::inode::FileKind;
    use crate::common::metadata::ROOT_INODE;
    use std::sync::Arc;

    /// An inode a handle holds outlives its last name until the last close;
    /// one nobody holds goes at once; a handle is not opened on one being
    /// removed.
    #[test]
    fn a_held_inode_goes_at_its_last_close() {
        let state = test_state();
        let lifecycle = state.files.lifecycle();
        for (ino, name) in [(10, "open.txt"), (11, "closed.txt")] {
            state.metadata.create_linked_inode(Arc::new(make_inode(ino, ROOT_INODE, name, FileKind::File, 0)), ROOT_INODE, name).unwrap();
        }
        lifecycle.opened(10).unwrap();
        lifecycle.opened(10).unwrap();
        for (ino, name) in [(10, "open.txt"), (11, "closed.txt")] {
            state.metadata.unlink_child(ROOT_INODE, name).unwrap();
            lifecycle.last_name_gone(ino);
        }
        lifecycle.settle();
        assert!(state.metadata.get_inode(10).unwrap().is_some(), "held open");
        assert!(state.metadata.get_inode(11).unwrap().is_none(), "nobody held it");
        assert_eq!(lifecycle.opened(11), Ok(()), "gone already: the open finds no row (the caller checks)");
        lifecycle.closed(11);

        assert!(lifecycle.closed(10), "nameless, one handle left");
        lifecycle.settle();
        assert!(state.metadata.get_inode(10).unwrap().is_some());
        assert!(lifecycle.closed(10), "the last handle");
        lifecycle.settle();
        assert!(state.metadata.get_inode(10).unwrap().is_none(), "gone with the last handle");
        assert!(!lifecycle.closed(10));
    }
}
