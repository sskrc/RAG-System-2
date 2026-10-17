//! Who may see and change a file, as the work below the HTTP layer asks it:
//! the tree's policy (`fsops::Policy`) through the shared handles, and the
//! path-length checks a new folder or a copied tree must pass.

use crate::services::context::AppContext;

/// [`crate::fsops::Policy::may_see`].
pub fn check_visible(state: &AppContext, inode: &crate::common::inode::Inode, uid: u32) -> bool {
    state.files.policy().may_see(inode, uid)
}

/// [`crate::fsops::Policy::sees_only_through_descendants`].
pub fn seen_only_through_descendants(state: &AppContext, inode: &crate::common::inode::Inode, uid: u32) -> bool {
    state.files.policy().sees_only_through_descendants(inode, uid)
}

/// [`crate::fsops::Policy::may_write`].
pub fn check_writable(state: &AppContext, inode: &crate::common::inode::Inode, uid: u32) -> bool {
    state.files.policy().may_write(inode, uid)
}

/// Whether a folder called `name` may be made under `parent_id`
/// ([`crate::common::names::ensure_path_fits`]): the parent's path is one
/// lookup. The error is safe to return to clients.
pub fn ensure_new_folder_fits(
    state: &AppContext,
    parent_id: u64,
    name: &str,
) -> Result<(), String> {
    match state.metadata.get_path(parent_id) {
        Ok(Some(parent_path)) => crate::common::names::ensure_path_fits(&parent_path, name),
        // No path on record (a synthetic parent): nothing to measure.
        _ => Ok(()),
    }
}

/// Whether the folder `source` (and the folders of it that `uid` sees, the
/// ones a copy makes) fits at `dest_parent_id/name`: a copy puts a whole tree
/// at a new path without going through the creation of each folder that
/// measures it ([`ensure_new_folder_fits`], SE-54). A file has no folders.
pub fn ensure_copy_fits(
    state: &AppContext,
    uid: u32,
    dest_parent_id: u64,
    name: &str,
    source: &crate::common::inode::Inode,
) -> Result<(), String> {
    if source.kind != crate::common::inode::FileKind::Directory {
        return Ok(());
    }
    let Ok(Some(parent_path)) = state.metadata.get_path(dest_parent_id) else {
        // No path on record (a synthetic parent): nothing to measure.
        return Ok(());
    };
    let below = state
        .metadata
        .folder_chain_below(source.id, crate::common::names::MAX_PATH_BYTES, &|folder| {
            check_visible(state, folder, uid)
        })
        .map_err(|e| e.to_string())?;
    crate::common::names::ensure_tree_fits(&parent_path, name, below)
}
