//! What follows a change to the tree, in one place: the event by the
//! inode's kind, the content's writer, and one audit row. The visibility of
//! the folders above follows in the store's own write (AR-16).

use crate::common::audit::AuditEntry;
use crate::common::event::FsEvent;
use crate::common::inode::{FileKind, Inode};
use crate::fsops::mkdir::join;
use crate::fsops::{Actor, FileOps, OpCtx};

/// The operations the audit log names.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Op {
    Create,
    Mkdir,
    Replace,
    Copy,
    Rename,
    Delete,
    Link,
    Write,
    SetAttr,
    Acl,
    Xattr,
}

impl Op {
    pub const fn as_str(self) -> &'static str {
        match self {
            Op::Create => "create",
            Op::Mkdir => "mkdir",
            Op::Replace => "replace",
            Op::Copy => "copy",
            Op::Rename => "rename",
            Op::Delete => "delete",
            Op::Link => "link",
            Op::Write => "write",
            Op::SetAttr => "setattr",
            Op::Acl => "acl",
            Op::Xattr => "xattr",
        }
    }
}

impl FileOps {
    /// `inode` was made under `parent`, written by the actor: its event, its
    /// writer, and its audit row.
    pub(crate) fn announce_created(&self, ctx: &OpCtx, op: Op, inode: &Inode, parent: u64, path: &str) {
        self.made(inode, parent, ctx.actor.author());
        self.audit(ctx, op, inode.id, path, None);
    }

    /// `inode` was made under `parent`: its event by its kind (so a folder
    /// is never announced to the file workers as a file, AR-13), and for a
    /// file who wrote its content (a copy's is its source's, SR-12).
    pub(crate) fn made(&self, inode: &Inode, parent: u64, writer: u32) {
        let event = match inode.kind {
            FileKind::Directory => FsEvent::DirectoryCreated { ino: inode.id, parent_ino: parent, name: inode.name.clone() },
            _ => FsEvent::FileCreated { ino: inode.id, parent_ino: parent, name: inode.name.clone() },
        };
        if inode.kind == FileKind::File {
            self.note_writer(inode.id, writer);
        }
        let _ = self.events().send(event);
    }

    /// `inode`'s content was written.
    pub(crate) fn announce_modified(&self, ctx: &OpCtx, inode: &Inode, path: &str) {
        self.note_writer(inode.id, ctx.actor.author());
        let _ = self.events().send(FsEvent::FileModified { ino: inode.id, parent_ino: inode.parent_id });
        self.audit(ctx, Op::Replace, inode.id, path, Some(format!("size={}", inode.size)));
    }

    /// The name `parent/name` of `inode` was taken out. A file's event
    /// carries its uuid only when this was its last name: while another name
    /// keeps the inode, the content is still there (as FUSE's unlink
    /// announces it); with the uuid the RAG worker drops its index.
    pub(crate) fn unnamed(&self, inode: &Inode, parent: u64, name: &str, last_name: bool) {
        let event = match inode.kind {
            FileKind::Directory => FsEvent::DirectoryDeleted { ino: inode.id, parent_ino: parent, name: name.to_string() },
            _ => FsEvent::FileDeleted {
                ino: inode.id,
                parent_ino: parent,
                name: name.to_string(),
                file_uuid: last_name.then(|| inode.file_uuid.clone()),
                readers: crate::common::acl::reader_list(inode),
                // The folder is still there: a folder's tree goes from the
                // bottom up.
                path: join(self.path_of(parent).ok().flatten().as_deref(), name),
            },
        };
        let _ = self.events().send(event);
    }

    /// `ino` went from `old_parent/old_name` to `new_parent/new_name`.
    pub(crate) fn renamed(&self, ino: u64, (old_parent, old_name): (u64, &str), (new_parent, new_name): (u64, &str)) {
        let _ = self.events().send(FsEvent::Renamed {
            ino,
            old_parent_ino: old_parent,
            new_parent_ino: new_parent,
            old_name: old_name.to_string(),
            new_name: new_name.to_string(),
        });
    }

    /// Record who wrote `ino`'s content (security-review-fixes-2026-10-06.md
    /// SR-12). A failure is logged: the content is written either way.
    pub(super) fn note_writer(&self, ino: u64, writer: u32) {
        if let Err(error) = self.metadata().note_content_writer(ino, writer) {
            tracing::warn!(ino, writer, %error, "could not record who wrote the content");
        }
    }

    /// One row of the audit log for `op` on `ino` at `path`, in the
    /// authority's log. A share's visitor is nobody with an account; its row
    /// says which link it came through.
    pub(crate) fn audit(&self, ctx: &OpCtx, op: Op, ino: u64, path: &str, detail: Option<String>) {
        if ctx.source == crate::fsops::Source::Mount && !self.mount_audit().get().logs_writes() {
            return;
        }
        let detail = match &ctx.actor {
            Actor::ShareVisitor { token, .. } => {
                Some(detail.map_or(format!("share {token}"), |detail| format!("{detail}, share {token}")))
            }
            _ => detail,
        };
        let entry = AuditEntry {
            actor_uid: ctx.actor.account(),
            actor_gid: ctx.actor.account().map(|_| ctx.actor.gid()),
            ino: Some(ino),
            detail,
            ..AuditEntry::by(ctx.actor.authority(), ctx.source.as_str(), op.as_str(), path)
        };
        let _ = self.metadata().log_audit(entry);
    }
}
