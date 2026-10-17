//! The mount's benchmark folder (architecture-review-benchmark-2026-10-17.md,
//! AR-23): where an admin's measure of the mount writes its file. It is
//! root's 0700 folder at `/`, and its inode, kept in the system's settings,
//! is what says it is the folder, not its name. Nothing that happens in it
//! is announced, so no background task takes up the benchmark's file. The
//! benchmark used to write at the mount's root under a name prefix
//! (`.noscan_benchmark`), at every start, and each task that was to pass it
//! over matched the prefix itself (some did not).

use super::effects::Op;
use super::mkdir::join;
use super::{FileOps, OpCtx};
use crate::common::event::FsEvent;
use crate::common::fs_error::FsError;
use crate::common::inode::{Acl, FileKind};
use crate::common::metadata::ROOT_INODE;

/// Where the folder's inode is kept in the system's settings.
pub(super) const BENCHMARK_FOLDER_PARAM: &str = "fuse_benchmark_folder";
/// The folder's name under `/` when it is made.
const BENCHMARK_FOLDER_NAME: &str = ".rag-benchmark";

impl FileOps {
    /// The benchmark folder's inode, once it was made.
    pub fn benchmark_folder_ino(&self) -> Option<u64> {
        self.bus.quiet_folder()
    }

    /// The benchmark folder and its path, made if it is not there: root's,
    /// 0700, no ACL, under a name at `/` nothing else has. For an admin
    /// only.
    pub fn benchmark_folder(&self, ctx: &OpCtx) -> Result<(u64, String), FsError> {
        if !self.policy().is_admin(ctx.actor.authority()) {
            return Err(FsError::Denied("Only an admin measures the mount".to_string()));
        }
        if let Some(ino) = self.benchmark_folder_ino() {
            if let Ok(folder) = self.inode(ino) {
                if folder.kind == FileKind::Directory {
                    if let Some(path) = self.path_of(ino)? {
                        return Ok((ino, path));
                    }
                }
            }
        }
        let root = self.inode(ROOT_INODE)?;
        let mut name = BENCHMARK_FOLDER_NAME.to_string();
        let mut n = 1;
        while self.metadata().lookup(root.id, &name).map_err(FsError::from_store)?.is_some() {
            n += 1;
            name = format!("{BENCHMARK_FOLDER_NAME}-{n}");
        }
        let folder = self.sources().create_directory(&root, &name, 0, 0, 0o700, Acl::default())?;
        self.system()
            .set_system_param(BENCHMARK_FOLDER_PARAM.to_string(), folder.id.to_string())
            .map_err(FsError::from_store)?;
        self.bus.set_quiet_folder(folder.id);
        let path = join(Some("/"), &name);
        self.announce_created(ctx, Op::Mkdir, &folder, root.id, &path);
        Ok((folder.id, path))
    }

    /// Tells the bus of `event`, unless it happened in the benchmark folder
    /// ([`crate::common::event::EventBus::announce`]).
    pub(crate) fn announce(&self, event: FsEvent) {
        self.bus.announce(event);
    }
}

#[cfg(test)]
mod tests {
    use crate::api::test_support::test_state;
    use crate::common::event::FsEvent;
    use crate::fsops::{Actor, OpCtx, Source};

    fn admin() -> OpCtx {
        OpCtx::new(Actor::User { uid: 0 }, Source::Web)
    }

    /// AR-23: the folder is root's 0700 with no ACL, kept by its inode, made
    /// once, and for an admin only.
    #[test]
    fn the_benchmark_folder_is_roots_and_made_once() {
        let state = test_state();
        let user = OpCtx::new(Actor::User { uid: 10_001 }, Source::Web);
        assert!(state.files.benchmark_folder(&user).is_err());
        let (ino, path) = state.files.benchmark_folder(&admin()).unwrap();
        assert_eq!(path, "/.rag-benchmark");
        let folder = state.metadata.get_inode(ino).unwrap().unwrap();
        assert_eq!((folder.owner_uid, folder.owner_gid, folder.mode & 0o7777), (0, 0, 0o700));
        assert!(folder.acl.entries.is_empty());
        assert!(!state.files.policy().may_see(&folder, 10_001));
        assert_eq!(state.files.benchmark_folder(&admin()).unwrap(), (ino, path.clone()));
        assert_eq!(
            state.system.get_system_param(super::BENCHMARK_FOLDER_PARAM).unwrap(),
            Some(ino.to_string())
        );
        // The inode says which folder it is: renamed, it is still the one.
        state.metadata.rename_entry(crate::common::metadata::ROOT_INODE, ".rag-benchmark", crate::common::metadata::ROOT_INODE, "moved").unwrap();
        assert_eq!(state.files.benchmark_folder(&admin()).unwrap(), (ino, "/moved".to_string()));
    }

    /// AR-23: what happens in the folder is not announced, by FileOps or by
    /// the tree's news of readers; the rest is.
    #[test]
    fn nothing_in_the_benchmark_folder_is_announced() {
        let (state, _pool) = crate::api::test_support::test_state_with_pool();
        let (folder, _) = state.files.benchmark_folder(&admin()).unwrap();
        let mut events = state.event_tx.subscribe();
        let mount = OpCtx::new(Actor::Local { uid: 0, gid: 0 }, Source::Mount);
        let file = state.files.make_node(&mount, folder, "measured", crate::fsops::names::Node::File, None).unwrap();
        state.files.finished_writing(&mount, file.id);
        state.files.unlink_name(&mount, folder, "measured", false).unwrap();
        state.files.lifecycle().settle();
        if let Ok(event) = events.try_recv() {
            panic!("the benchmark's file was announced: {event:?}");
        }
        for parent in [folder, crate::common::metadata::ROOT_INODE] {
            state.files.announce(FsEvent::FileCreated { ino: 99, parent_ino: parent, name: "x".into() });
            state.files.announce(FsEvent::FileModified { ino: 99, parent_ino: parent });
        }
        let mut heard = Vec::new();
        while let Ok(event) = events.try_recv() {
            heard.push(event);
        }
        assert_eq!(heard.len(), 2, "{heard:?}");
        assert!(heard.iter().all(|event| matches!(
            event,
            FsEvent::FileCreated { parent_ino: 1, .. } | FsEvent::FileModified { parent_ino: 1, .. }
        )));
    }
}
