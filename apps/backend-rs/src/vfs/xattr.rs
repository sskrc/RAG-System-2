use crate::common::inode::XattrLimit;
use crate::common::metadata::{InodeUpdate, MetadataStore};
use crate::vfs::def::VirtualFS;
use fuser::{ReplyEmpty, ReplyXattr};
use crate::vfs::def::Caller;
use std::ffi::OsStr;

/// What a caller may read of an inode's attributes ([`VirtualFS::xattr_view`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum XattrView {
    /// It cannot see the inode: ENOENT, as lookup and getattr answer.
    Hidden,
    /// It sees a directory only because something below it is visible: the
    /// ACL and the attributes describe what it cannot read (SR-53).
    Empty,
    /// The ACL (`system.acl`) and every attribute.
    Full,
}

/// The errno for an attribute past one of the limits (SR-20).
fn xattr_limit_errno(limit: XattrLimit) -> libc::c_int {
    match limit {
        XattrLimit::NameTooLong => libc::ERANGE,
        XattrLimit::ValueTooLarge => libc::E2BIG,
        XattrLimit::TooMany | XattrLimit::TooLarge => libc::ENOSPC,
    }
}

impl VirtualFS {
    /// getxattr and listxattr went straight to the inode, so a handle or a
    /// cwd opened before an ACL change kept reading the current ACL (who it
    /// is shared with) and attributes of what its user no longer sees: a new
    /// lookup is refused, but these took the inode number as given
    /// (security-review-2026-10-06.md SR-60). They ask what getattr and the
    /// Web's metadata ask.
    pub(crate) fn xattr_view(&self, inode: &crate::common::inode::Inode, uid: u32, gid: u32) -> XattrView {
        if !self.is_visible(inode, uid, gid) {
            XattrView::Hidden
        } else if self.sees_only_through_descendants(inode, uid) {
            XattrView::Empty
        } else {
            XattrView::Full
        }
    }

    // Extended Attributes
    pub fn getxattr(
        &self,
        req: &Caller,
        ino: u64,
        name: &OsStr,
        size: u32,
        reply: ReplyXattr,
    ) {
        let name_str = match name.to_str() {
            Some(s) => s,
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            match self.xattr_view(&inode, req.uid(), req.gid()) {
                XattrView::Full => {}
                XattrView::Hidden => {
                    reply.error(libc::ENOENT);
                    return;
                }
                XattrView::Empty => {
                    #[cfg(target_os = "linux")]
                    reply.error(libc::ENODATA);
                    #[cfg(not(target_os = "linux"))]
                    reply.error(libc::ENOENT);
                    return;
                }
            }
            if name_str == "system.acl" {
                // Return ACL as JSON
                if let Ok(json) = serde_json::to_string(&inode.acl) {
                    let data = json.as_bytes();
                    if size == 0 {
                        reply.size(data.len() as u32);
                    } else if data.len() <= size as usize {
                        reply.data(data);
                    } else {
                        reply.error(libc::ERANGE);
                    }
                    return;
                } else {
                    self.log_error(ino, None, None, "getxattr: failed to serialize ACL to JSON");
                    reply.error(libc::EIO);
                    return;
                }
            }

            if let Some(value) = inode.xattrs.get(name_str) {
                if size == 0 {
                    reply.size(value.len() as u32);
                } else if value.len() <= size as usize {
                    reply.data(value);
                } else {
                    reply.error(libc::ERANGE);
                }
            } else {
                #[cfg(target_os = "linux")]
                reply.error(libc::ENODATA);
                #[cfg(not(target_os = "linux"))]
                reply.error(libc::ENOENT);
            }
        } else {
            reply.error(libc::ENOENT);
        }
    }

    pub fn setxattr(
        &self,
        req: &Caller,
        ino: u64,
        name: &OsStr,
        value: &[u8],
        _flags: i32,
        _position: u32,
        reply: ReplyEmpty,
    ) {
        let name_str = match name.to_str() {
            Some(s) => s,
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        let inode_arc = match self.metadata.get_inode(ino) {
            Ok(Some(i)) => i,
            _ => {
                reply.error(libc::ENOENT);
                return;
            }
        };
        let inode = (*inode_arc).clone();

        // Special handling for ACL
        if name_str == "system.acl" {
            if !self.can_change_acl(&inode, req.uid()) {
                reply.error(libc::EACCES);
                return;
            }

            let Ok(new_acl) = serde_json::from_slice::<crate::common::inode::Acl>(value) else {
                reply.error(libc::EINVAL);
                return;
            };
            let old_visible = inode.direct_visible_principals();
            let mut changed = inode.clone();
            changed.acl = new_acl;
            let new_visible = changed.direct_visible_principals();

            // The ACL alone, not the rest of the row as read above (PA-86).
            let update = InodeUpdate {
                acl: Some(changed.acl),
                ctime: Some(std::time::SystemTime::now()),
                ..InodeUpdate::default()
            };
            match self.metadata.update_inode(ino, &update) {
                Ok(true) => {}
                Ok(false) => {
                    reply.error(libc::ENOENT);
                    return;
                }
                Err(_) => {
                    reply.error(libc::EIO);
                    return;
                }
            }

            if new_visible != old_visible && inode.parent_id != 0 {
                self.refresh_visibility_from(inode.parent_id);
            }
            // The inode's own permissions changed even when the
            // visible-principal set did not (e.g. Write granted).
            self.send_event(crate::common::event::FsEvent::AclUpdated {
                ino,
                parent_ino: inode.parent_id,
            });

            self.save_metadata();
            reply.ok();
            return;
        }

        let name_string = name_str.to_string();

        // Limit checks
        if name_string.len() > crate::common::inode::XATTR_NAME_MAX {
            reply.error(libc::ERANGE);
            return;
        }
        if value.len() > crate::common::inode::XATTR_VALUE_MAX {
            reply.error(libc::E2BIG);
            return;
        }

        // Namespace check
        if !name_string.starts_with("user.")
            && !name_string.starts_with("system.")
            && !name_string.starts_with("security.")
            && !name_string.starts_with("trusted.")
        {
            reply.error(libc::EOPNOTSUPP);
            return;
        }

        // A WebDAV property's name has to be one PROPFIND can write as an
        // element (SC-42).
        if !crate::api::webdav::xattr_name_allowed(&name_string) {
            reply.error(libc::EINVAL);
            return;
        }

        // The file's metadata: the owner or someone with Write (PA-27).
        if !self.can_change_xattrs(&inode, req.uid()) {
            reply.error(libc::EACCES);
            return;
        }
        // How many, and how much in all, as WebDAV's PROPPATCH (SR-20).
        if let Err(limit) = inode.xattr_fits(&name_string, value.len()) {
            reply.error(xattr_limit_errno(limit));
            return;
        }

        let parent_ino = inode.parent_id;
        let update = InodeUpdate {
            set_xattrs: vec![(name_string, value.to_vec())],
            ..InodeUpdate::default()
        };
        if self.metadata.update_inode(ino, &update).is_err() {
            reply.error(libc::EIO);
            return;
        }
        self.save_metadata();
        self.send_event(crate::common::event::FsEvent::AttributesChanged { ino, parent_ino });
        reply.ok();
    }

    pub fn listxattr(&self, req: &Caller, ino: u64, size: u32, reply: ReplyXattr) {
        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            let view = self.xattr_view(&inode, req.uid(), req.gid());
            if view == XattrView::Hidden {
                reply.error(libc::ENOENT);
                return;
            }
            let mut data = Vec::new();
            if view == XattrView::Full {
                for key in inode.xattrs.keys() {
                    data.extend_from_slice(key.as_bytes());
                    data.push(0); // Null terminator
                }
            }

            if size == 0 {
                reply.size(data.len() as u32);
            } else if data.len() <= size as usize {
                reply.data(&data);
            } else {
                reply.error(libc::ERANGE);
            }
        } else {
            reply.error(libc::ENOENT);
        }
    }

    pub fn removexattr(&self, req: &Caller, ino: u64, name: &OsStr, reply: ReplyEmpty) {
        let name_str = match name.to_str() {
            Some(s) => s,
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        if name_str == "system.acl" {
            if let Ok(Some(inode_arc)) = self.metadata.get_inode(ino) {
                // The same three who may set it (PA-27). Clearing a shared
                // directory's ACL cut everyone it was shared with off.
                if !self.can_change_acl(&inode_arc, req.uid()) {
                    reply.error(libc::EACCES);
                    return;
                }
                let mut inode = (*inode_arc).clone();
                let parent_id = inode.parent_id;
                let old_visible = inode.direct_visible_principals();

                // Clear ACL
                inode.acl = crate::common::inode::Acl::default();
                let new_visible = inode.direct_visible_principals();

                let update = InodeUpdate {
                    acl: Some(inode.acl),
                    ctime: Some(std::time::SystemTime::now()),
                    ..InodeUpdate::default()
                };
                if self.metadata.update_inode(ino, &update).is_err() {
                    reply.error(libc::EIO);
                    return;
                }

                if new_visible != old_visible && parent_id != 0 {
                    self.refresh_visibility_from(parent_id);
                }
                self.send_event(crate::common::event::FsEvent::AclUpdated {
                    ino,
                    parent_ino: parent_id,
                });

                self.save_metadata();
                reply.ok();
            } else {
                reply.error(libc::ENOENT);
            }
            return;
        }

        let inode_arc = match self.metadata.get_inode(ino) {
            Ok(Some(i)) => i,
            _ => {
                reply.error(libc::ENOENT);
                return;
            }
        };
        // Other attributes (user.*, WebDAV dead properties) are the file's
        // metadata: the owner or someone with Write (PA-27).
        if !self.can_change_xattrs(&inode_arc, req.uid()) {
            reply.error(libc::EACCES);
            return;
        }
        if inode_arc.xattrs.contains_key(name_str) {
            let parent_ino = inode_arc.parent_id;
            let update = InodeUpdate {
                remove_xattrs: vec![name_str.to_string()],
                ..InodeUpdate::default()
            };
            if self.metadata.update_inode(ino, &update).is_err() {
                reply.error(libc::EIO);
                return;
            }
            self.save_metadata();
            self.send_event(crate::common::event::FsEvent::AttributesChanged { ino, parent_ino });
            reply.ok();
        } else {
            #[cfg(target_os = "linux")]
            reply.error(libc::ENODATA);
            #[cfg(not(target_os = "linux"))]
            reply.error(libc::ENOENT);
        }
    }
}
