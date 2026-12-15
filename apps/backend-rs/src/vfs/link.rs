use crate::fsops::names::Node;
use crate::vfs::def::VirtualFS;
use crate::common::inode::FileKind;
use crate::vfs::kernel::ttl_for;
use fuser::{ReplyData, ReplyEntry};
use crate::vfs::def::Caller;
use libc::ENOENT;
use std::ffi::OsStr;

impl VirtualFS {
    /// A symbolic link made by FileOps (`symlink`).
    pub fn symlink(&self, req: &Caller, parent: u64, name: &OsStr, link: &std::path::Path, reply: ReplyEntry) {
        let name = match crate::vfs::def::name_of(name) {
            Ok(name) => name,
            Err(errno) => {
                reply.error(errno);
                return;
            }
        };
        let Some(target) = link.to_str() else {
            reply.error(libc::EILSEQ);
            return;
        };
        match self.files.make_node(&Self::ctx(req), parent, name, Node::Symlink(target.to_string()), None) {
            Ok(inode) => reply.entry(&ttl_for(&inode), &self.file_attr(req, inode.id, &inode), 0),
            Err(error) => reply.error(error.errno()),
        }
    }

    pub fn readlink(&self, req: &Caller, ino: u64, reply: ReplyData) {
        if let Ok(Some(inode)) = self.metadata.get_inode(ino) {
            if !self.is_visible(&inode, req.uid(), req.gid()) {
                reply.error(ENOENT);
                return;
            }
            if inode.kind != FileKind::Symlink {
                reply.error(libc::EINVAL);
            } else if let Some(ref target) = inode.symlink_target {
                reply.data(target.as_bytes());
            } else {
                reply.error(ENOENT);
            }
        } else {
            reply.error(ENOENT);
        }
    }

    /// Another name for a file, given by FileOps (`link`).
    pub fn link(&self, req: &Caller, ino: u64, newparent: u64, newname: &OsStr, reply: ReplyEntry) {
        let newname = match crate::vfs::def::name_of(newname) {
            Ok(name) => name,
            Err(errno) => {
                reply.error(errno);
                return;
            }
        };
        match self.files.link(&Self::ctx(req), ino, newparent, newname) {
            Ok(inode) => reply.entry(&ttl_for(&inode), &self.file_attr(req, ino, &inode), 0),
            Err(error) => reply.error(error.errno()),
        }
    }
}
