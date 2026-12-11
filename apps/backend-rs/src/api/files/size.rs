//! The shape of an inode in an answer, and the size of a folder: the sum
//! of the files below it that the caller can see, cached briefly.

use super::*;

/// Shape an inode for an API response.
///
/// This used to mint a directory's URL UUID here when it had none, which made
/// every read-only handler take `Database::writer()` — the same single mutex
/// FUSE writes through — and open a `BEGIN IMMEDIATE` transaction per listed
/// subdirectory. Directories are given their UUID where
/// they are created instead: FUSE `mkdir` was the only path that skipped it,
/// and migration 4 backfilled the ones created before that. The synthetic
/// mount-point directories of a multi-backend routing store still have none,
/// exactly as before — they are not persisted anywhere to mint one into.
///
/// `uid` is who the response is for: a folder's size counts the files that
/// uid can see, not the whole subtree (security-review-2026-10-12.md SE-4).
pub(crate) fn inode_for_response(
    state: &crate::api::ApiState,
    inode_arc: &Arc<Inode>,
    uid: u32,
) -> Inode {
    let mut inode = inode_arc.as_ref().clone();
    if needs_recursive_size(&inode) {
        inode.size = recursive_sizes(state, &[inode.id], uid)
            .get(&inode.id)
            .copied()
            .unwrap_or(0);
    }
    inode
}

/// [`inode_for_response`] for one caller, who has passed `check_visible`. A
/// directory it sees only because something below it is visible comes
/// without its ACL (who else has rights there), its xattrs (WebDAV
/// properties, SMB attributes) and its subtree size, all of which describe
/// what the caller cannot read (security-review-fixes-2026-10-06.md SR-53).
pub(crate) fn inode_for_viewer(state: &crate::api::ApiState, inode_arc: &Arc<Inode>, uid: u32) -> Inode {
    let (mut inode, sized) = shape_for_viewer(state, inode_arc, uid);
    if sized {
        inode.size = recursive_sizes(state, &[inode.id], uid)
            .get(&inode.id)
            .copied()
            .unwrap_or(0);
    }
    inode
}

/// [`inode_for_viewer`] without counting the folder's size: the inode as
/// the caller may see it, and whether its size is a subtree total still to
/// be counted ([`recursive_sizes`]). A listing sends its rows first and the
/// folders' sizes after them (explorer-huge-folders-2026-12-11.md).
pub(super) fn shape_for_viewer(state: &crate::api::ApiState, inode_arc: &Arc<Inode>, uid: u32) -> (Inode, bool) {
    let mut inode = inode_arc.as_ref().clone();
    if crate::services::access::seen_only_through_descendants(state, inode_arc, uid) {
        inode.acl = Acl::default();
        inode.xattrs.clear();
        return (inode, false);
    }
    let sized = needs_recursive_size(&inode);
    (inode, sized)
}

/// Whether this inode's reported size is the sum of its subtree.
fn needs_recursive_size(inode: &Inode) -> bool {
    inode.kind == FileKind::Directory
}

/// Recursive directory sizes, cached briefly.
///
/// A listing asks for one per subdirectory, and each answer used to be its own
/// subtree walk: 20 top-level directories of 100k files each meant 2 million
/// rows scanned per listing, with nothing cached.
///
/// Two changes, neither of which touches the write path. The store answers all
/// the directories in one query now, and this caches the result for
/// `DIR_SIZE_TTL`. A maintained aggregate table would make the numbers exact
/// and instant, but it would have to be updated in every transaction that
/// changes a size or the tree — including the FUSE write path, which already
/// contends on the single writer mutex (item 4). A displayed folder size being
/// a few seconds stale is the cheaper trade; the size a write is flushed with
/// is itself only refreshed once a second.
///
/// The size is the caller's: an admin's counts every file, anyone else's only
/// the files `check_visible` lets that uid see (SE-4). The cache is keyed by
/// that viewer as well as the directory, so one user's total is never served
/// to another.
pub(super) fn recursive_sizes(
    state: &crate::api::ApiState,
    inos: &[u64],
    uid: u32,
) -> std::collections::HashMap<u64, u64> {
    use std::collections::HashMap;
    let viewer = (!state.is_admin_uid(uid)).then_some(uid);
    let cache = &state.dir_sizes;
    let mut out = HashMap::with_capacity(inos.len());
    let mut missing = Vec::new();
    {
        let entries = cache.lock();
        for ino in inos {
            match entries.get(&(viewer, *ino)) {
                Some((computed_at, size)) if computed_at.elapsed() < DIR_SIZE_TTL => {
                    out.insert(*ino, *size);
                }
                _ => missing.push(*ino),
            }
        }
    }
    if missing.is_empty() {
        return out;
    }
    let fresh = match viewer {
        None => state.metadata.get_recursive_sizes(&missing),
        Some(uid) => state.metadata.get_recursive_sizes_visible_to(&missing, uid),
    };
    // A failed count is not a size of 0: it was cached as one for every
    // folder asked, and shown so (explorer-huge-folders-2026-12-11.md). The
    // folders are left out instead, and asked about again next time.
    let fresh = match fresh {
        Ok(fresh) => fresh,
        Err(error) => {
            tracing::warn!(%error, folders = missing.len(), "folder sizes could not be counted");
            return out;
        }
    };
    let now = std::time::Instant::now();
    let mut entries = cache.lock();
    if entries.len() > DIR_SIZE_CACHE_MAX {
        entries.retain(|_, (computed_at, _)| computed_at.elapsed() < DIR_SIZE_TTL);
    }
    for ino in missing {
        // Absent from the query means no descendants, which is a size of 0 and
        // worth caching too — an empty directory is the cheap case to repeat.
        let size = fresh.get(&ino).copied().unwrap_or(0);
        entries.insert((viewer, ino), (now, size));
        out.insert(ino, size);
    }
    out
}

/// Short enough that a folder size follows an upload within a refresh, long
/// enough that scrolling a directory does not recompute it.
const DIR_SIZE_TTL: std::time::Duration = std::time::Duration::from_secs(5);
/// Bounded so a walk of a huge tree cannot pin memory; pruned on insert.
const DIR_SIZE_CACHE_MAX: usize = 50_000;
