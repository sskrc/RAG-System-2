//! Who may see and change a file, as the work below the HTTP layer asks it:
//! the tree's policy (`fsops::Policy`) through the shared handles, and the
//! path-length checks a new folder or a copied tree must pass.

use crate::services::context::AppContext;

/// [`crate::fsops::Policy::may_see`].
pub fn check_visible(state: &AppContext, inode: &crate::common::inode::Inode, uid: u32) -> bool {
    state.files.policy().may_see(inode, uid)
}

/// [`crate::fsops::Policy::visible_among`].
pub fn visible_among(
    state: &AppContext,
    inodes: Vec<std::sync::Arc<crate::common::inode::Inode>>,
    uid: u32,
) -> Vec<std::sync::Arc<crate::common::inode::Inode>> {
    state.files.policy().visible_among(inodes, uid)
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
