use crate::api::test_support::{folder_chain, test_state_with_pool};
use crate::common::fs_error::FsError;
use crate::common::inode::Acl;
use crate::common::metadata::ROOT_INODE;
use crate::fsops::{CopyDepth, CopyName, OpCtx, Source};

fn root() -> OpCtx {
    OpCtx::user(0, Source::WebDav)
}

#[tokio::test]
async fn a_deep_folder_is_copied_whole_without_a_call_per_level() {
    let (state, pool) = test_state_with_pool();
    // "/c" and 1,999 more "/a" is 4,000 bytes: inside the limit.
    let chain = folder_chain(&state, ROOT_INODE, "a", 2000);

    let copy = state.files.copy(&root(), chain[0], ROOT_INODE, CopyName::Exact("c"), CopyDepth::Tree).await.unwrap();

    let mut depth = 0;
    let mut cursor = copy.id;
    while let Some(next) = state.metadata.lookup(cursor, "a").unwrap() {
        depth += 1;
        cursor = next;
    }
    assert_eq!(depth, 1999);
    let _ = std::fs::remove_dir_all(&pool);
}

/// SE-59: a COPY that would leave the disk under its free-space floor is
/// 507, and makes no file.
#[tokio::test]
async fn a_copy_keeps_the_free_space_floor() {
    let (state, pool) = test_state_with_pool();
    let source = pool.join("upload");
    std::fs::write(&source, b"copy me").unwrap();
    let file = state
        .files.sources().native()
        .import_file(ROOT_INODE, "a.txt", &source, 0, 0, 0o644, Acl::default())
        .unwrap();
    let _floor = crate::common::disk_floor::FloorUnderForTest::set(&pool, 1 << 60);

    let error = state.files.copy(&root(), file.id, ROOT_INODE, CopyName::Exact("b.txt"), CopyDepth::Tree).await.unwrap_err();

    assert_eq!(error, FsError::NoSpace);
    assert_eq!(crate::api::error::AppError::from(error).status(), axum::http::StatusCode::INSUFFICIENT_STORAGE);
    assert!(state.metadata.lookup(ROOT_INODE, "b.txt").unwrap().is_none());
    let _ = std::fs::remove_dir_all(&pool);
}

#[tokio::test]
async fn a_copy_that_would_pass_the_path_limit_makes_nothing() {
    let (state, pool) = test_state_with_pool();
    let chain = folder_chain(&state, ROOT_INODE, "a", 2000);
    let bottom = *folder_chain(&state, ROOT_INODE, "b", 1000).last().unwrap();

    let error = state.files.copy(&root(), chain[0], bottom, CopyName::Exact("a"), CopyDepth::Tree).await.unwrap_err();

    assert_eq!(error, FsError::PathTooLong);
    assert!(state.metadata.readdir(bottom).unwrap().is_empty());
    // The folder alone, without its children, is a short path.
    state.files.copy(&root(), chain[0], bottom, CopyName::Exact("a"), CopyDepth::Entry).await.unwrap();
    assert!(state.metadata.lookup(bottom, "a").unwrap().is_some());
    let _ = std::fs::remove_dir_all(&pool);
}

#[tokio::test]
async fn a_move_that_would_pass_the_path_limit_is_refused() {
    let (state, pool) = test_state_with_pool();
    let chain = folder_chain(&state, ROOT_INODE, "a", 2000);
    let bottom = *folder_chain(&state, ROOT_INODE, "b", 1000).last().unwrap();
    let source = state.metadata.get_inode(chain[0]).unwrap().unwrap();

    assert_eq!(state.files.rename(&root(), &source, bottom, "a").unwrap_err(), FsError::PathTooLong);
    assert_eq!(state.metadata.lookup(ROOT_INODE, "a").unwrap(), Some(chain[0]));
    assert!(state.metadata.readdir(bottom).unwrap().is_empty());
    let _ = std::fs::remove_dir_all(&pool);
}
