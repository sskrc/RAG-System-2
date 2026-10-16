//! Putting a file's bytes in the tree: a new file under a free name, or new
//! contents for a file that is there.
//!
//! Each step is asked twice: once before the body is read, so a refusal
//! costs the sender nothing (security-review-fixes-2026-10-06.md SR-2), and
//! again once it is in, since the body took as long as its sender liked
//! (security-review-fixes-2026-10-10.md SD-10). Overwriting a file writes its
//! contents in place: it keeps its ino and uuid, and with them its owner,
//! ACL, shares, public pages, album entries and photo asset (AR-11).

use crate::common::fs_error::FsError;
use crate::common::inode::{FileKind, Inode};
use crate::fsops::effects::Op;
use crate::fsops::mkdir::join;
use crate::fsops::{FileOps, NewChild, OpCtx};
use crate::storage::native::Mtime;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// Where a file's bytes will go, decided before they are read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreatePlan {
    parent: u64,
    name: String,
    target: Target,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Target {
    /// The name is free: a new file is made.
    Free,
    /// The name holds this file, and its contents are replaced.
    Replace { ino: u64 },
}

impl CreatePlan {
    pub fn parent(&self) -> u64 {
        self.parent
    }

    pub fn name(&self) -> &str {
        &self.name
    }

    /// Whether the plan writes over a file that is there.
    pub fn replaces(&self) -> bool {
        matches!(self.target, Target::Replace { .. })
    }
}

/// A file's bytes put in place.
#[derive(Debug, Clone)]
pub struct Written {
    pub inode: Arc<Inode>,
    /// Whether they replaced the contents of a file that was there.
    pub replaced: bool,
}

/// Where a new file's bytes come from.
#[derive(Debug, Clone, Copy)]
pub enum Origin<'a> {
    /// A file made for it that nothing else needs: a received body
    /// ([`crate::fsops::staging::Staged::path`]), a job's output, a download. Moved in when the
    /// store can (PA-201).
    Spent(&'a Path),
    /// A file that stays where it is (a chat's attachment): copied.
    Kept(&'a Path),
}

impl Origin<'_> {
    fn path(&self) -> &Path {
        match self {
            Origin::Spent(path) | Origin::Kept(path) => path,
        }
    }
}

/// New contents for a file.
pub enum Contents {
    /// A file on disk, copied in (a staged body).
    File(PathBuf),
    /// Bytes in memory (a text editor's save).
    Bytes(Vec<u8>),
}

impl FileOps {
    /// Where the bytes for `parent/name` go: a new file needs Write on the
    /// folder. With `overwrite`, a file of that name has its contents
    /// replaced, which is writing to that file: Write on it, not on the
    /// folder. A folder of that name, or a taken name without `overwrite`,
    /// is [`FsError::AlreadyExists`].
    pub fn plan_create(&self, ctx: &OpCtx, parent: u64, name: &str, overwrite: bool) -> Result<CreatePlan, FsError> {
        crate::common::names::validate_component_name(name).map_err(FsError::InvalidName)?;
        let authority = ctx.actor.authority();
        let folder = self.inode(parent)?;
        if !self.policy().may_see(&folder, authority) {
            return Err(FsError::NotFound);
        }
        if folder.kind != FileKind::Directory {
            return Err(FsError::NotADirectory);
        }
        let target = match self.metadata().lookup(parent, name).map_err(FsError::from_store)? {
            None => {
                self.policy().require_write(&folder, authority)?;
                if let Some(parent_path) = self.path_of(parent)? {
                    crate::common::names::ensure_path_fits(&parent_path, name).map_err(|_| FsError::PathTooLong)?;
                }
                Target::Free
            }
            Some(_) if !overwrite => return Err(FsError::already_exists(name)),
            Some(ino) => {
                let existing = self.inode(ino).map_err(|_| FsError::Changed)?;
                self.may_replace(&existing, authority).map_err(|refused| match refused {
                    FsError::IsADirectory => FsError::already_exists(name),
                    other => other,
                })?;
                Target::Replace { ino }
            }
        };
        Ok(CreatePlan { parent, name: name.to_string(), target })
    }

    /// Put the bytes from `origin` where `plan` said, asking again first: the
    /// folder's Write for a new file (a name taken meanwhile is
    /// [`FsError::AlreadyExists`]), and for a replacement that the name still
    /// holds the planned file ([`FsError::Changed`] otherwise) and that the
    /// actor may still write it.
    pub async fn commit_create(self: &Arc<Self>, ctx: &OpCtx, plan: &CreatePlan, origin: Origin<'_>) -> Result<Written, FsError> {
        let rich_metadata = crate::common::metadata_extractor::extract_inode_rich_metadata_metered(origin.path(), &plan.name).await;
        let moved = matches!(origin, Origin::Spent(_));
        let (this, ctx, plan, source) = (self.clone(), ctx.clone(), plan.clone(), origin.path().to_path_buf());
        tokio::task::spawn_blocking(move || this.commit_blocking(&ctx, &plan, &source, moved, rich_metadata))
            .await
            .map_err(FsError::io)?
    }

    /// A new file in `parent` under `name`, or under the first of
    /// `stem_1.ext`, `stem_2.ext`, ... that is free: a job's output never
    /// takes the place of what is there. A name taken between the look and
    /// the write moves on to the next.
    pub async fn create_unique(self: &Arc<Self>, ctx: &OpCtx, parent: u64, name: &str, origin: Origin<'_>) -> Result<Written, FsError> {
        for candidate in numbered_names(name).take(1000) {
            let plan = match self.plan_create(ctx, parent, &candidate, false) {
                Err(FsError::AlreadyExists { .. }) => continue,
                plan => plan?,
            };
            match self.commit_create(ctx, &plan, origin).await {
                Err(FsError::AlreadyExists { .. }) => continue,
                written => return written,
            }
        }
        Err(FsError::already_exists(name))
    }

    fn commit_blocking(
        &self,
        ctx: &OpCtx,
        plan: &CreatePlan,
        source: &Path,
        moved: bool,
        rich_metadata: Option<String>,
    ) -> Result<Written, FsError> {
        let authority = ctx.actor.authority();
        match plan.target {
            Target::Free => {
                let parent = self.inode(plan.parent)?;
                self.policy().require_write(&parent, authority)?;
                let child = NewChild::derive(&parent, &ctx.actor, &FileKind::File, None);
                let (owner, gid, mode) = (child.owner_uid, child.owner_gid, child.mode);
                let store = self.native();
                let inode = if moved {
                    store.import_temp_file(parent.id, &plan.name, source, owner, gid, mode, child.acl, rich_metadata)
                } else {
                    store.import_file(parent.id, &plan.name, source, owner, gid, mode, child.acl, rich_metadata)
                }
                .map_err(FsError::from_store)?;
                let path = join(self.path_of(parent.id)?.as_deref(), &plan.name);
                self.announce_created(ctx, Op::Create, &inode, parent.id, &path);
                Ok(Written { inode, replaced: false })
            }
            Target::Replace { ino } => {
                if self.metadata().lookup(plan.parent, &plan.name).map_err(FsError::from_store)? != Some(ino) {
                    return Err(FsError::Changed);
                }
                let existing = self.inode(ino).map_err(|_| FsError::Changed)?;
                self.may_replace(&existing, authority)?;
                let inode = self.write_contents(ctx, &existing, &Contents::File(source.to_path_buf()), rich_metadata)?;
                Ok(Written { inode, replaced: true })
            }
        }
    }

    /// The file `ino`, if the actor may write its contents: asked before a
    /// body is read, so a refusal costs nothing.
    pub fn plan_replace(&self, ctx: &OpCtx, ino: u64) -> Result<Arc<Inode>, FsError> {
        let existing = self.inode(ino)?;
        self.may_replace(&existing, ctx.actor.authority())?;
        Ok(existing)
    }

    /// Replace the contents of `ino` in place (a save from the Web, WOPI,
    /// WebDAV, the editor or the AI chat), asking [`Self::plan_replace`]
    /// again first.
    pub async fn replace_contents(self: &Arc<Self>, ctx: &OpCtx, ino: u64, contents: Contents) -> Result<Arc<Inode>, FsError> {
        let existing = self.plan_replace(ctx, ino)?;
        let rich_metadata = match &contents {
            Contents::File(path) => crate::common::metadata_extractor::extract_inode_rich_metadata_metered(path, &existing.name).await,
            Contents::Bytes(_) => None,
        };
        let (this, ctx) = (self.clone(), ctx.clone());
        tokio::task::spawn_blocking(move || {
            let existing = this.plan_replace(&ctx, ino)?;
            this.write_contents(&ctx, &existing, &contents, rich_metadata)
        })
        .await
        .map_err(FsError::io)?
    }

    /// Write `contents` over `existing`'s, with its description (the one of
    /// the old bytes would answer for the new; `None` leaves it to be made
    /// again when it is asked for), in the file's turn.
    fn write_contents(&self, ctx: &OpCtx, existing: &Inode, contents: &Contents, rich_metadata: Option<String>) -> Result<Arc<Inode>, FsError> {
        let turn = self.content_turn(existing.id);
        let _turn = turn.lock();
        self.write_contents_in_turn(ctx, existing, contents, rich_metadata, Mtime::Now)
    }

    /// [`Self::write_contents`] for a caller that holds the file's turn.
    pub(super) fn write_contents_in_turn(
        &self,
        ctx: &OpCtx,
        existing: &Inode,
        contents: &Contents,
        rich_metadata: Option<String>,
        mtime: Mtime,
    ) -> Result<Arc<Inode>, FsError> {
        let inode = match contents {
            Contents::File(path) => self.native().replace_file_contents_from_file(existing.id, path, mtime),
            Contents::Bytes(bytes) => self.native().replace_file_contents(existing.id, bytes, mtime),
        }
        .map_err(FsError::from_store)?;
        if let Err(error) = self.metadata().set_rich_metadata(existing.id, rich_metadata) {
            tracing::warn!(ino = existing.id, %error, "could not replace the description of a file's contents");
        }
        let path = self.path_of(existing.id)?.unwrap_or_else(|| existing.name.clone());
        self.announce_modified(ctx, &inode, &path);
        Ok(inode)
    }

    /// Writing a file's contents is writing to that file: Write on it. One
    /// the actor cannot see is [`FsError::NotFound`] (SR-54).
    fn may_replace(&self, existing: &Inode, authority: u32) -> Result<(), FsError> {
        self.policy().require_write(existing, authority)?;
        match existing.kind {
            FileKind::File => Ok(()),
            FileKind::Directory => Err(FsError::IsADirectory),
            _ => Err(FsError::Denied("Only a regular file's contents can be written".to_string())),
        }
    }
}

/// `name`, then `stem_1.ext`, `stem_2.ext`, ...
fn numbered_names(name: &str) -> impl Iterator<Item = String> + '_ {
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, Some(ext)),
        _ => (name, None),
    };
    std::iter::once(name.to_string()).chain((1..).map(move |n| match ext {
        Some(ext) => format!("{stem}_{n}.{ext}"),
        None => format!("{stem}_{n}"),
    }))
}

#[cfg(test)]
mod tests {
    use super::{numbered_names, Contents, Origin};
    use crate::api::test_support::test_state_with_pool;
    use crate::common::event::FsEvent;
    use crate::common::fs_error::FsError;
    use crate::common::inode::{Acl, Permission};
    use crate::common::metadata::{InodeUpdate, ROOT_INODE};
    use crate::fsops::staging::{Cap, Staged};
    use crate::fsops::{Actor, OpCtx, Source};
    use std::collections::HashMap;

    async fn staged(text: &'static str) -> Staged {
        let body = futures::stream::iter([Ok::<_, String>(bytes::Bytes::from_static(text.as_bytes()))]);
        Staged::receive(body, Cap::default()).await.unwrap()
    }

    fn acl(entries: &[(&str, &[Permission])]) -> Acl {
        Acl {
            entries: entries.iter().map(|(who, perms)| (who.to_string(), perms.to_vec())).collect::<HashMap<_, _>>(),
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn an_overwrite_keeps_the_file_and_needs_write_on_it_not_on_the_folder() {
        let (state, pool) = test_state_with_pool();
        let root = OpCtx::user(0, Source::Web);
        let folder = state.files.mkdir(&root, ROOT_INODE, "work", None).unwrap();
        let plan = state.files.plan_create(&root, folder.id, "doc.txt", false).unwrap();
        let first = state.files.commit_create(&root, &plan, Origin::Spent(staged("one").await.path())).await.unwrap();
        assert!(!first.replaced);

        // Alice may read the folder and write the file.
        state.metadata.update_inode(folder.id, &InodeUpdate { acl: Some(acl(&[("1000", &[Permission::Read])])), ..Default::default() }).unwrap();
        state
            .metadata
            .update_inode(first.inode.id, &InodeUpdate { acl: Some(acl(&[("1000", &[Permission::Read, Permission::Write])])), ..Default::default() })
            .unwrap();
        let alice = OpCtx::user(1000, Source::Web);
        assert!(matches!(state.files.plan_create(&alice, folder.id, "new.txt", false), Err(FsError::Denied(_))));
        assert_eq!(state.files.plan_create(&alice, folder.id, "doc.txt", false).unwrap_err(), FsError::already_exists("doc.txt"));
        let plan = state.files.plan_create(&alice, folder.id, "doc.txt", true).unwrap();
        assert!(plan.replaces());
        let mut events = state.event_tx.subscribe();
        let second = state.files.commit_create(&alice, &plan, Origin::Spent(staged("two").await.path())).await.unwrap();
        assert!(second.replaced);
        assert_eq!((second.inode.id, &second.inode.file_uuid), (first.inode.id, &first.inode.file_uuid));
        assert!(matches!(events.try_recv().unwrap(), FsEvent::FileModified { ino, .. } if ino == first.inode.id));
        assert_eq!(state.metadata.get_content_writer(first.inode.id).unwrap(), Some(1000));
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[tokio::test]
    async fn what_changed_while_the_body_came_in_is_asked_again() {
        let (state, pool) = test_state_with_pool();
        let root = OpCtx::user(0, Source::Web);
        let plan = state.files.plan_create(&root, ROOT_INODE, "doc.txt", true).unwrap();
        let first = state.files.commit_create(&root, &plan, Origin::Spent(staged("one").await.path())).await.unwrap();
        // Taken meanwhile: a free plan does not write over it.
        assert_eq!(
            state.files.commit_create(&root, &plan, Origin::Spent(staged("two").await.path())).await.unwrap_err(),
            FsError::already_exists("doc.txt")
        );
        // Planned over one file; the name holds another by the time the
        // body is in.
        let over = state.files.plan_create(&root, ROOT_INODE, "doc.txt", true).unwrap();
        state.metadata.rename_entry(ROOT_INODE, "doc.txt", ROOT_INODE, "aside.txt").unwrap();
        let other = state.files.plan_create(&root, ROOT_INODE, "doc.txt", false).unwrap();
        state.files.commit_create(&root, &other, Origin::Spent(staged("other").await.path())).await.unwrap();
        assert_eq!(state.files.commit_create(&root, &over, Origin::Spent(staged("two").await.path())).await.unwrap_err(), FsError::Changed);
        assert_eq!(state.metadata.lookup(ROOT_INODE, "aside.txt").unwrap(), Some(first.inode.id));
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[test]
    fn numbered_names_keep_the_extension() {
        let names: Vec<String> = numbered_names("out.wav").take(3).collect();
        assert_eq!(names, ["out.wav", "out_1.wav", "out_2.wav"]);
        let names: Vec<String> = numbered_names("README").take(2).collect();
        assert_eq!(names, ["README", "README_1"]);
        let names: Vec<String> = numbered_names(".env").take(2).collect();
        assert_eq!(names, [".env", ".env_1"]);
    }

    #[tokio::test]
    async fn a_jobs_output_takes_the_next_free_name_and_a_kept_source_stays() {
        let (state, pool) = test_state_with_pool();
        let root = OpCtx::user(0, Source::Conversion);
        let source = pool.join("attachment");
        std::fs::write(&source, b"x").unwrap();
        let first = state.files.create_unique(&root, ROOT_INODE, "out.wav", Origin::Kept(&source)).await.unwrap();
        let second = state.files.create_unique(&root, ROOT_INODE, "out.wav", Origin::Kept(&source)).await.unwrap();
        assert_eq!((first.inode.name.as_str(), second.inode.name.as_str()), ("out.wav", "out_1.wav"));
        assert!(source.exists(), "a kept source is copied");
        let _ = std::fs::remove_dir_all(&pool);
    }

    #[tokio::test]
    async fn a_share_visitor_writes_as_nobody_and_owns_nothing() {
        let (state, pool) = test_state_with_pool();
        let root = OpCtx::user(0, Source::Web);
        let folder = state.files.mkdir(&root, ROOT_INODE, "inbox", None).unwrap();
        state.metadata.update_inode(folder.id, &InodeUpdate { owner_uid: Some(1000), ..Default::default() }).unwrap();
        let visitor = OpCtx::new(Actor::ShareVisitor { creator: 1000, token: "t".to_string() }, Source::Share);
        let plan = state.files.plan_create(&visitor, folder.id, "drop.txt", false).unwrap();
        let written = state.files.commit_create(&visitor, &plan, Origin::Spent(staged("x").await.path())).await.unwrap();
        assert_eq!(written.inode.owner_uid, 1000);
        assert_eq!(state.metadata.get_content_writer(written.inode.id).unwrap(), Some(crate::fsops::policy::NOBODY_UID));
        // A save over it as bytes is the same write.
        let saved = state.files.replace_contents(&root, written.inode.id, Contents::Bytes(b"saved".to_vec())).await.unwrap();
        assert_eq!(saved.size, 5);
        assert_eq!(state.metadata.get_content_writer(written.inode.id).unwrap(), Some(0));
        assert_eq!(
            state.files.replace_contents(&root, folder.id, Contents::Bytes(Vec::new())).await.unwrap_err(),
            FsError::IsADirectory
        );
        let _ = std::fs::remove_dir_all(&pool);
    }
}
