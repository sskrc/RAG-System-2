use crate::common::metadata::MetadataStore;
use crate::def::VirtualFS;
use fuser::{ReplyEmpty, ReplyXattr, Request};
use std::ffi::OsStr;
use std::sync::Arc;

impl VirtualFS {
    // Extended Attributes
    pub fn getxattr(
        &mut self,
        _req: &Request,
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
        &mut self,
        req: &Request,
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
        let mut inode = (*inode_arc).clone();

        // Special handling for ACL
        if name_str == "system.acl" {
            // Check permission: Admin OR Owner OR ACL_admin
            let is_admin = req.uid() == 0 || self.admin_uids.contains(&req.uid());
            let has_acl_admin =
                self.check_acl(&inode, req.uid(), crate::common::inode::Permission::Admin);
            if !is_admin && inode.owner_uid != req.uid() && !has_acl_admin {
                reply.error(libc::EACCES);
                return;
            }

            if let Ok(new_acl) = serde_json::from_slice::<crate::common::inode::Acl>(value) {
                if let Ok(Some(old_inode)) = self.metadata.get_inode(ino) {
                    let old_visible = VirtualFS::get_all_visible_users_of_inode(&old_inode);

                    // Update ACL
                    inode.acl = new_acl;
                    inode.ctime = std::time::SystemTime::now();

                    let new_visible = VirtualFS::get_all_visible_users_of_inode(&inode);

                    // Calculate Diff
                    let added: std::collections::HashSet<_> =
                        new_visible.difference(&old_visible).cloned().collect();
                    let removed: std::collections::HashSet<_> =
                        old_visible.difference(&new_visible).cloned().collect();

                    if let Err(_) = self.metadata.save_inode(Arc::new(inode.clone())) {
                        reply.error(libc::EIO);
                        return;
                    }

                    if !added.is_empty() || !removed.is_empty() {
                        let affected = VirtualFS::update_visibility_recursive(
                            &*self.metadata,
                            inode.parent_id,
                            added,
                            removed,
                        );
                        for (a_ino, a_parent_ino) in affected {
                            let _ = self
                                .event_tx
                                .send(crate::common::event::FsEvent::AclUpdated {
                                    ino: a_ino,
                                    parent_ino: a_parent_ino,
                                });
                        }
                    }
                } else {
                    reply.error(libc::ENOENT);
                    return;
                }

                self.save_metadata();
                reply.ok();
                return;
            } else {
                reply.error(libc::EINVAL);
                return;
            }
        }

        let name_string = name_str.to_string();

        // Limit checks
        if name_string.len() > 255 {
            reply.error(libc::ERANGE);
            return;
        }
        if value.len() > 65536 {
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

        inode.xattrs.insert(name_string, value.to_vec());
        if let Err(_) = self.metadata.save_inode(Arc::new(inode)) {
            reply.error(libc::EIO);
            return;
        }
        self.save_metadata();
        reply.ok();
    }

    pub fn listxattr(&mut self, _req: &Request, ino: u64, size: u32, reply: ReplyXattr) {
        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            let mut data = Vec::new();
            for key in inode.xattrs.keys() {
                data.extend_from_slice(key.as_bytes());
                data.push(0); // Null terminator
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

    pub fn removexattr(&mut self, _req: &Request, ino: u64, name: &OsStr, reply: ReplyEmpty) {
        let name_str = match name.to_str() {
            Some(s) => s,
            None => {
                reply.error(libc::EILSEQ);
                return;
            }
        };

        if name_str == "system.acl" {
            if let Ok(Some(inode_arc)) = self.metadata.get_inode(ino) {
                let mut inode = (*inode_arc).clone();
                let parent_id = inode.parent_id;
                let old_visible = VirtualFS::get_all_visible_users_of_inode(&inode);

                // Clear ACL
                inode.acl = crate::inode::Acl::default();
                inode.ctime = std::time::SystemTime::now();

                let new_visible = VirtualFS::get_all_visible_users_of_inode(&inode);
                let removed: std::collections::HashSet<_> =
                    old_visible.difference(&new_visible).cloned().collect();

                if let Err(_) = self.metadata.save_inode(Arc::new(inode.clone())) {
                    reply.error(libc::EIO);
                    return;
                }

                if !removed.is_empty() {
                    let affected = VirtualFS::update_visibility_recursive(
                        &*self.metadata,
                        parent_id,
                        std::collections::HashSet::new(),
                        removed,
                    );
                    for (a_ino, a_parent_ino) in affected {
                        let _ = self
                            .event_tx
                            .send(crate::common::event::FsEvent::AclUpdated {
                                ino: a_ino,
                                parent_ino: a_parent_ino,
                            });
                    }
                }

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
        let mut inode = (*inode_arc).clone();

        if inode.xattrs.remove(name_str).is_some() {
            if let Err(_) = self.metadata.save_inode(Arc::new(inode)) {
                reply.error(libc::EIO);
                return;
            }
            self.save_metadata();
            reply.ok();
        } else {
            #[cfg(target_os = "linux")]
            reply.error(libc::ENODATA);
            #[cfg(not(target_os = "linux"))]
            reply.error(libc::ENOENT);
        }
    }
}
