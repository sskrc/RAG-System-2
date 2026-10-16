//! What follows a change to the tree, in one place: the event by the
//! inode's kind, the content's writer, one audit row, and the visibility of
//! the folders above.

use crate::common::audit::AuditEntry;
use crate::common::event::FsEvent;
use crate::common::inode::{FileKind, Inode};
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
        }
    }
}

impl FileOps {
    /// `inode` was made under `parent`: its event (by its kind, so a folder
    /// is never announced to the file workers as a file, AR-13), its writer
    /// for a file, and its audit row. The folders above already see what
    /// they now hold: the store brings their visibility along in the same
    /// write (AR-16).
    pub(crate) fn announce_created(&self, ctx: &OpCtx, op: Op, inode: &Inode, parent: u64, path: &str) {
        let event = match inode.kind {
            FileKind::Directory => FsEvent::DirectoryCreated { ino: inode.id, parent_ino: parent, name: inode.name.clone() },
            _ => FsEvent::FileCreated { ino: inode.id, parent_ino: parent, name: inode.name.clone() },
        };
        if inode.kind == FileKind::File {
            self.note_writer(ctx, inode.id);
        }
        let _ = self.events().send(event);
        self.audit(ctx, op, path, format!("ino={}", inode.id));
    }

    /// `inode`'s content was written.
    pub(crate) fn announce_modified(&self, ctx: &OpCtx, inode: &Inode, path: &str) {
        self.note_writer(ctx, inode.id);
        let _ = self.events().send(FsEvent::FileModified { ino: inode.id, parent_ino: inode.parent_id });
        self.audit(ctx, Op::Replace, path, format!("ino={}, size={}", inode.id, inode.size));
    }

    /// Record who wrote `ino`'s content (security-review-fixes-2026-10-06.md
    /// SR-12). A failure is logged: the content is written either way.
    fn note_writer(&self, ctx: &OpCtx, ino: u64) {
        let author = ctx.actor.author();
        if let Err(error) = self.metadata().note_content_writer(ino, author) {
            tracing::warn!(ino, author, %error, "could not record who wrote the content");
        }
    }

    /// One row of the audit log for `op` on `path`. The row is the
    /// authority's; a share's visitor's row says which link it came through.
    pub(crate) fn audit(&self, ctx: &OpCtx, op: Op, path: &str, detail: String) {
        let detail = match &ctx.actor {
            Actor::ShareVisitor { token, .. } => format!("{detail}, via share {token}"),
            _ => detail,
        };
        let _ = self.metadata().log_audit(AuditEntry {
            id: None,
            timestamp: std::time::SystemTime::now(),
            uid: ctx.actor.authority(),
            gid: ctx.actor.gid(),
            action: format!("{} ({})", op.as_str(), ctx.source.as_str()),
            path: path.to_string(),
            status: 0,
            detail: Some(detail),
        });
    }
}
