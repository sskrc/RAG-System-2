//! Rewriting a file's content from what it holds now: an edit of the bytes
//! that keeps everything else of the file (an EXIF rotation).

use crate::common::fs_error::FsError;
use crate::common::inode::Inode;
use crate::common::scratch::{work_dir, ScratchPath};
use crate::fsops::create::Contents;
use crate::fsops::{FileOps, OpCtx};
use crate::storage::native::Mtime;
use std::path::Path;
use std::sync::Arc;

/// The working directory of the copies being edited.
const REWRITE_WORK: &str = "rewrite";

impl FileOps {
    /// Edit `ino`'s content: `edit` changes a private copy of what the file
    /// holds now, and the copy replaces the content in every mirror at once,
    /// as any save does (FileModified, the writer, an audit row). The file's
    /// writes take turns ([`Self::content_turn`]), so two rewrites that
    /// arrive together both apply, each to what the other left (PA-149).
    /// With [`Mtime::Keep`] the file keeps its date; its content version
    /// moves either way, so what was made of the old bytes is made again.
    pub async fn rewrite<T: Send + 'static>(
        self: &Arc<Self>,
        ctx: &OpCtx,
        ino: u64,
        mtime: Mtime,
        edit: impl FnOnce(&Path) -> Result<T, String> + Send + 'static,
    ) -> Result<(Arc<Inode>, T), FsError> {
        let (this, ctx) = (self.clone(), ctx.clone());
        tokio::task::spawn_blocking(move || {
            let turn = this.content_turn(ino);
            let _turn = turn.lock();
            let existing = this.plan_replace(&ctx, ino)?;
            let current = this.read(&existing)?;
            let copy = ScratchPath::new(work_dir(REWRITE_WORK).join(uuid::Uuid::new_v4().to_string()));
            std::fs::copy(current.path(), copy.path()).map_err(FsError::io)?;
            let edited = edit(copy.path()).map_err(FsError::Io)?;
            // The description is of the bytes before the edit: made again
            // when it is asked for.
            let contents = Contents::File(copy.path().to_path_buf());
            let inode = this.write_contents_in_turn(&ctx, &existing, &contents, None, mtime)?;
            Ok((inode, edited))
        })
        .await
        .map_err(FsError::io)?
    }
}
