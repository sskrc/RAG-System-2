use super::*;
use crate::api::test_support::{folder_chain, make_inode, test_state_with_pool};
use crate::common::metadata::ROOT_INODE;

/// Deep enough that a call per level does not fit the 2 MiB of a test
/// thread (or of a tokio worker).
const DEEP: usize = 6000;

fn as_root() -> crate::api::util::AuthUid {
    crate::api::util::AuthUid(0)
}

fn put_file(state: &Arc<crate::api::ApiState>, id: u64, parent: u64, name: &str, size: u64) {
    let mut file = make_inode(id, parent, name, FileKind::File, 0);
    file.size = size;
    state.metadata.save_inode(Arc::new(file)).unwrap();
    state.metadata.link_child(parent, name, id).unwrap();
}

/// How many folders deep the chain of `name` under `parent` goes.
fn depth_of(state: &Arc<crate::api::ApiState>, parent: u64, name: &str) -> usize {
    let mut depth = 0;
    let mut cursor = parent;
    while let Some(next) = state.metadata.lookup(cursor, name).unwrap() {
        depth += 1;
        cursor = next;
    }
    depth
}

#[tokio::test]
async fn a_very_deep_folder_is_deleted_whole() {
    let (state, pool) = test_state_with_pool();
    let chain = folder_chain(&state, ROOT_INODE, "a", DEEP);
    let deepest = *chain.last().unwrap();
    put_file(&state, 9_000_000, deepest, "f.txt", 3);

    state.files.remove_name(&crate::fsops::OpCtx::user(0, crate::fsops::Source::Web), ROOT_INODE, "a", chain[0]).unwrap();

    assert_eq!(state.metadata.lookup(ROOT_INODE, "a").unwrap(), None);
    assert!(state.metadata.get_inode(deepest).unwrap().is_none());
    assert!(state.metadata.get_inode(9_000_000).unwrap().is_none());
    let _ = std::fs::remove_dir_all(&pool);
}

/// The folders are taken out deepest first, as the call per level did,
/// and a file's name goes before its folder's.
#[tokio::test]
async fn a_folder_is_deleted_deepest_first() {
    let (state, pool) = test_state_with_pool();
    let top = folder_chain(&state, ROOT_INODE, "t", 1)[0];
    let inner = folder_chain(&state, top, "i", 1)[0];
    put_file(&state, 9_000_001, inner, "x.txt", 1);
    put_file(&state, 9_000_002, top, "y.txt", 1);
    let mut events = state.event_tx.subscribe();

    state.files.remove_name(&crate::fsops::OpCtx::user(0, crate::fsops::Source::Web), ROOT_INODE, "t", top).unwrap();

    let mut order = Vec::new();
    while let Ok(event) = events.try_recv() {
        if let crate::common::event::FsEvent::FileDeleted { name, .. } = event {
            order.push(name);
        }
    }
    assert_eq!(order, vec!["x.txt".to_string(), "y.txt".to_string()]);
    assert!(state.metadata.get_inode(top).unwrap().is_none());
    assert!(state.metadata.get_inode(inner).unwrap().is_none());
    let _ = std::fs::remove_dir_all(&pool);
}

#[tokio::test]
async fn a_batch_copy_copies_a_deep_folder_whole() {
    let (state, pool) = test_state_with_pool();
    // "/a copy" and 1,199 more "/a" is 2,405 bytes: inside the limit. (Each
    // folder's copy asks whether it lands in its own source, one step per
    // level above it: a deeper tree makes this test slow.)
    let chain = folder_chain(&state, ROOT_INODE, "a", 1200);
    put_file(&state, 9_000_003, *chain.last().unwrap(), "f.txt", 3);

    let response = batch_copy_files(
        as_root(),
        State(state.clone()),
        Json(BatchCopyRequest { inos: vec![chain[0]], destination_parent_ino: ROOT_INODE }),
    )
    .await
    .into_response();

    assert_eq!(response.status(), StatusCode::OK);
    let copy = state.metadata.lookup(ROOT_INODE, "a copy").unwrap().expect("the copy");
    assert_ne!(copy, chain[0]);
    assert_eq!(depth_of(&state, copy, "a") + 1, 1200);
    let _ = std::fs::remove_dir_all(&pool);
}

/// The copy of a tree is measured before anything is made: a copy that
/// would put a folder past the limit makes nothing at all.
#[tokio::test]
async fn a_batch_copy_that_would_pass_the_path_limit_makes_nothing() {
    let (state, pool) = test_state_with_pool();
    let source = folder_chain(&state, ROOT_INODE, "a", 2000);
    let bottom = *folder_chain(&state, ROOT_INODE, "b", 1000).last().unwrap();

    let response = batch_copy_files(
        as_root(),
        State(state.clone()),
        Json(BatchCopyRequest { inos: vec![source[0]], destination_parent_ino: bottom }),
    )
    .await
    .into_response();

    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body["copied_count"], 0);
    assert_eq!(body["skipped"], serde_json::json!([{ "ino": source[0], "name": "a", "reason": "other" }]));
    assert!(state.metadata.readdir(bottom).unwrap().is_empty(), "not even the top folder");
    let _ = std::fs::remove_dir_all(&pool);
}

#[tokio::test]
async fn a_batch_move_that_would_pass_the_path_limit_moves_nothing() {
    let (state, pool) = test_state_with_pool();
    let tall = folder_chain(&state, ROOT_INODE, "a", 2000);
    let bottom = *folder_chain(&state, ROOT_INODE, "b", 1000).last().unwrap();
    let small = folder_chain(&state, ROOT_INODE, "s", 1)[0];

    let moved = |inos: Vec<u64>| {
        let state = state.clone();
        async move {
            let response = batch_move_files(
                as_root(),
                State(state),
                Json(BatchMoveRequest { inos, destination_parent_ino: bottom }),
            )
            .await
            .into_response();
            let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            serde_json::from_slice::<serde_json::Value>(&body).unwrap()["moved_count"].as_u64()
        }
    };
    assert_eq!(moved(vec![tall[0]]).await, Some(0));
    assert_eq!(state.metadata.lookup(ROOT_INODE, "a").unwrap(), Some(tall[0]));
    assert!(state.metadata.readdir(bottom).unwrap().is_empty());
    // A folder that fits still moves.
    assert_eq!(moved(vec![small]).await, Some(1));
    assert_eq!(state.metadata.lookup(bottom, "s").unwrap(), Some(small));
    let _ = std::fs::remove_dir_all(&pool);
}

#[tokio::test]
async fn a_rename_that_would_pass_the_path_limit_is_refused() {
    let (state, pool) = test_state_with_pool();
    // "/a" and 1,999 more "/a": 4,000 bytes.
    let first = folder_chain(&state, ROOT_INODE, "a", 2000)[0];

    let rename = |new_name: &str| {
        let state = state.clone();
        let new_name = new_name.to_string();
        async move {
            rename_file(as_root(), Path(first), State(state), Json(RenameFileRequest { new_name }))
                .await
                .into_response()
                .status()
        }
    };
    assert_eq!(rename(&"x".repeat(200)).await, StatusCode::BAD_REQUEST);
    assert_eq!(state.metadata.lookup(ROOT_INODE, "a").unwrap(), Some(first));
    assert_eq!(rename("bb").await, StatusCode::OK, "4,001 bytes");
    assert_eq!(state.metadata.lookup(ROOT_INODE, "bb").unwrap(), Some(first));
    let _ = std::fs::remove_dir_all(&pool);
}

#[test]
fn a_very_deep_folder_is_walked_for_a_zip() {
    let (state, pool) = test_state_with_pool();
    let chain = folder_chain(&state, ROOT_INODE, "a", DEEP);
    put_file(&state, 9_000_004, *chain.last().unwrap(), "f.txt", 3);
    let mut walked = crate::services::zip::ZipCollection { entries: Vec::new(), bytes: 0, max_files: 10, max_bytes: 100 };

    crate::services::zip::walk_directory(&state, ROOT_INODE, "top", 0, &mut walked).unwrap();

    assert_eq!(walked.entries.len(), 1);
    assert!(walked.entries[0].0.ends_with("/a/f.txt"), "{}", walked.entries[0].0);
    let _ = std::fs::remove_dir_all(&pool);
}

/// The walk's order is the order of the entries, a folder's whole tree
/// where the folder is listed.
#[test]
fn a_zip_walk_keeps_the_order_of_the_entries() {
    let (state, pool) = test_state_with_pool();
    let z = folder_chain(&state, ROOT_INODE, "z", 1)[0];
    let two = folder_chain(&state, z, "2", 1)[0];
    put_file(&state, 9_000_005, z, "1.jpg", 1);
    put_file(&state, 9_000_006, two, "x.jpg", 1);
    put_file(&state, 9_000_007, z, "3.jpg", 1);
    let mut walked = crate::services::zip::ZipCollection { entries: Vec::new(), bytes: 0, max_files: 10, max_bytes: 100 };

    crate::services::zip::walk_directory(&state, z, "z", 0, &mut walked).unwrap();

    let paths: Vec<&str> = walked.entries.iter().map(|(path, _)| path.as_str()).collect();
    assert_eq!(paths, ["z/1.jpg", "z/2/x.jpg", "z/3.jpg"]);
    let _ = std::fs::remove_dir_all(&pool);
}
