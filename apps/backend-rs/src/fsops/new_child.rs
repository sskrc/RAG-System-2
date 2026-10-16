//! What a new entry in a folder gets: its owner, group, mode and ACL.
//!
//! Every way a file or a folder is made takes these from here. The rule was
//! written out at about twelve places and had drifted: under an
//! `inherit_owner` folder the AI chat made the requester the owner while an
//! upload made the folder's owner, and FUSE made every new folder pass its
//! ACL down while the Web and WebDAV did that only under a folder that did
//! (AR-14).

use crate::common::inode::{Acl, FileKind, Inode};
use crate::fsops::Actor;

const SET_GROUP_ID: u32 = 0o2000;

#[derive(Debug, Clone)]
pub struct NewChild {
    pub owner_uid: u32,
    pub owner_gid: u32,
    pub mode: u32,
    pub acl: Acl,
}

impl NewChild {
    /// - Owner: under a folder whose ACL has `inherit_owner`, the folder's
    ///   owner and group. Otherwise the actor's authority, with the folder's
    ///   group if the folder is set-group-ID and the actor's own otherwise.
    /// - Mode: `requested` (the permission bits, as the caller asked for
    ///   them, umask applied), else 0644 for a file, 0755 for a folder and
    ///   0777 for a symbolic link. A folder made in a set-group-ID folder is
    ///   set-group-ID too.
    /// - ACL: the folder's entries and flags when its ACL has `inherit`,
    ///   none otherwise.
    ///
    /// Who asked for the change is not the owner: the content's writer
    /// records that (`Actor::author`).
    pub fn derive(parent: &Inode, actor: &Actor, kind: &FileKind, requested: Option<u32>) -> Self {
        let parent_sgid = parent.mode & SET_GROUP_ID != 0;
        let (owner_uid, owner_gid) = if parent.acl.inherit_owner {
            (parent.owner_uid, parent.owner_gid)
        } else {
            let gid = if parent_sgid { parent.owner_gid } else { actor.gid() };
            (actor.authority(), gid)
        };
        let mut mode = requested.map(|mode| mode & 0o7777).unwrap_or(match kind {
            FileKind::Directory => 0o755,
            FileKind::Symlink => 0o777,
            _ => 0o644,
        });
        if parent_sgid && *kind == FileKind::Directory {
            mode |= SET_GROUP_ID;
        }
        let acl = if parent.acl.inherit {
            Acl { entries: parent.acl.entries.clone(), inherit: true, inherit_owner: parent.acl.inherit_owner }
        } else {
            Acl::default()
        };
        Self { owner_uid, owner_gid, mode, acl }
    }
}

#[cfg(test)]
mod tests {
    use super::NewChild;
    use crate::common::inode::{Acl, FileKind, Inode, Permission};
    use crate::fsops::Actor;
    use std::collections::HashMap;

    fn folder(owner: u32, gid: u32, mode: u32, acl: Acl) -> Inode {
        let mut inode = crate::api::test_support::make_inode(2, 1, "folder", FileKind::Directory, owner);
        inode.owner_gid = gid;
        inode.mode = mode;
        inode.acl = acl;
        inode
    }

    fn reader_acl(inherit: bool, inherit_owner: bool) -> Acl {
        Acl {
            entries: HashMap::from([("2000".to_string(), vec![Permission::Read])]),
            inherit,
            inherit_owner,
        }
    }

    const LOCAL: Actor = Actor::Local { uid: 3000, gid: 3000 };

    #[test]
    fn an_inherit_owner_folder_owns_what_is_made_in_it() {
        let parent = folder(1000, 100, 0o755, reader_acl(true, true));
        let child = NewChild::derive(&parent, &LOCAL, &FileKind::File, None);
        assert_eq!((child.owner_uid, child.owner_gid), (1000, 100));
        assert_eq!(child.acl.entries, parent.acl.entries);
        assert!(child.acl.inherit && child.acl.inherit_owner);
    }

    #[test]
    fn otherwise_the_actor_owns_it_with_the_folders_group_only_under_set_group_id() {
        let plain = folder(1000, 100, 0o755, Acl::default());
        let child = NewChild::derive(&plain, &LOCAL, &FileKind::File, None);
        assert_eq!((child.owner_uid, child.owner_gid, child.mode), (3000, 3000, 0o644));
        let sgid = folder(1000, 100, 0o2775, Acl::default());
        let file = NewChild::derive(&sgid, &LOCAL, &FileKind::File, Some(0o640));
        assert_eq!((file.owner_gid, file.mode), (100, 0o640));
        let dir = NewChild::derive(&sgid, &LOCAL, &FileKind::Directory, None);
        assert_eq!((dir.owner_gid, dir.mode), (100, 0o2755));
    }

    #[test]
    fn a_folder_passes_its_acl_down_only_when_it_says_so() {
        let parent = folder(1000, 100, 0o755, reader_acl(false, false));
        for kind in [FileKind::File, FileKind::Directory] {
            let child = NewChild::derive(&parent, &LOCAL, &kind, None);
            assert_eq!(child.acl.entries.len(), 0, "{kind:?}");
            assert!(!child.acl.inherit, "{kind:?}: a new folder does not start passing ACLs down");
        }
    }

    #[test]
    fn a_share_visitor_makes_what_the_share_creator_would() {
        let parent = folder(1000, 100, 0o755, Acl::default());
        let visitor = Actor::ShareVisitor { creator: 1000, token: "t".to_string() };
        assert_eq!(NewChild::derive(&parent, &visitor, &FileKind::File, None).owner_uid, 1000);
    }
}
