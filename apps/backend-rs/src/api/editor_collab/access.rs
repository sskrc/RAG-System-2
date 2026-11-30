//! Who may join, save and stay in a session: Read and Write on the file the
//! session was made from.

use super::*;

/// Why `uid` may not join or save `inode`'s session: as [`write_denial`],
/// and also when they cannot read it. The session hands out the whole text -
/// the first snapshot, every save - and Write alone (a drop box) is no right
/// to read (SC-35).
pub(super) fn collab_denial(state: &ApiState, inode: &crate::common::inode::Inode, uid: u32) -> Option<StatusCode> {
    if !crate::services::access::check_visible(state, inode, uid) {
        return Some(StatusCode::NOT_FOUND);
    }
    crate::api::util::write_denial(state, inode, uid)
}

/// Whether `uid` may still write the file. A failed read keeps the
/// connection; the next event or tick asks again.
/// Not when the uuid no longer names the inode the session was made from
/// (`ino`, SE-22).
pub(super) fn still_writable(state: &ApiState, file_uuid: &str, ino: u64, uid: u32) -> bool {
    match state.metadata.get_inode_by_uuid(file_uuid) {
        Ok(Some(inode)) => inode.id == ino && collab_denial(state, &inode, uid).is_none(),
        Ok(None) => false,
        Err(_) => true,
    }
}
