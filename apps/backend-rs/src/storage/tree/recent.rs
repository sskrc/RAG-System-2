//! The rows and names read lately, kept until anything is written
//! (performance-2026-12-26.md). The kernel keeps nothing it is told about
//! this mount (`vfs::kernel::ttl_for`), so every step of every path asks
//! again: the same few folders' rows, three queries each.
//!
//! Only what the database says is kept, never what a user may see of it: the
//! checks run on every request, on the row as it is now. "Now" is the count
//! of [`Database::settled`]: a row is given out only while nobody has taken
//! the writer since before it was read. All that writes this database goes
//! through that one writer, so a commit is seen by the first request after it,
//! as it is when the row is read again. A change made around the server (an
//! operator's `sqlite3`) is not counted: [`KEPT_FOR`] bounds how long that
//! goes unseen.
//!
//! [`Database::settled`]: crate::stores::db::Database::settled

use crate::common::inode::Inode;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Rows, and as many names, before starting over. A walk through a large
/// tree fills it; the paths in use come back at once.
const KEPT: usize = 4096;

/// A row with more than this in its attributes and ACL is read again each
/// time: at [`KEPT`] rows it is the bound on what is held.
const LARGEST_ROW: usize = 4096;

/// What is kept is read again after this long, written or not.
const KEPT_FOR: Duration = Duration::from_secs(1);

#[derive(Default)]
pub(super) struct Recent {
    kept: Mutex<Kept>,
}

#[derive(Default)]
struct Kept {
    /// What [`Database::settled`](crate::stores::db::Database::settled) said
    /// before all of this was read.
    as_of: u64,
    /// When the first of it was kept.
    since: Option<Instant>,
    inodes: HashMap<u64, Arc<Inode>>,
    names: HashMap<(u64, String), Option<u64>>,
}

impl Kept {
    fn holds(&self, now: u64) -> bool {
        self.as_of == now && self.since.is_some_and(|since| since.elapsed() < KEPT_FOR)
    }

    /// Ready to keep something read as of `as_of`. False when what is here is
    /// newer.
    fn turn_to(&mut self, as_of: u64) -> bool {
        if as_of < self.as_of {
            return false;
        }
        if !self.holds(as_of) {
            self.inodes.clear();
            self.names.clear();
            self.as_of = as_of;
            self.since = Some(Instant::now());
        }
        true
    }
}

impl Recent {
    pub(super) fn inode(&self, now: u64, ino: u64) -> Option<Arc<Inode>> {
        let kept = self.kept.lock();
        kept.holds(now).then(|| kept.inodes.get(&ino).cloned()).flatten()
    }

    pub(super) fn keep_inode(&self, as_of: u64, inode: &Arc<Inode>) {
        if size_of_row(inode) > LARGEST_ROW {
            return;
        }
        let mut kept = self.kept.lock();
        if kept.turn_to(as_of) {
            if kept.inodes.len() >= KEPT {
                kept.inodes.clear();
            }
            kept.inodes.insert(inode.id, inode.clone());
        }
    }

    /// What `parent/name` names: `Some(None)` when it is known to name nothing.
    pub(super) fn name(&self, now: u64, parent: u64, name: &str) -> Option<Option<u64>> {
        let kept = self.kept.lock();
        if !kept.holds(now) {
            return None;
        }
        kept.names.get(&(parent, name.to_string())).copied()
    }

    pub(super) fn keep_name(&self, as_of: u64, parent: u64, name: &str, child: Option<u64>) {
        let mut kept = self.kept.lock();
        if kept.turn_to(as_of) {
            if kept.names.len() >= KEPT {
                kept.names.clear();
            }
            kept.names.insert((parent, name.to_string()), child);
        }
    }
}

fn size_of_row(inode: &Inode) -> usize {
    let xattrs: usize = inode.xattrs.iter().map(|(name, value)| name.len() + value.len()).sum();
    let acl: usize = inode.acl.entries.iter().map(|(who, what)| who.len() + what.len()).sum();
    xattrs + acl + inode.symlink_target.as_ref().map_or(0, String::len)
}
