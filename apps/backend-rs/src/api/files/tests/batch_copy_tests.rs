use super::*;
use crate::common::inode::Acl;
use crate::common::metadata::ROOT_INODE;

/// PA-43: the copy runs off the async threads and still answers with
/// what it copied.
#[tokio::test]
async fn a_batch_copy_copies_the_bytes() {
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let source = pool.join("upload");
    std::fs::write(&source, b"copy me").unwrap();
    let file = state
        .files.sources().native()
        .import_file(ROOT_INODE, "a.txt", &source, 0, 0, 0o644, Acl::default())
        .unwrap();
    let dest = state
        .files.sources().native()
        .create_directory(ROOT_INODE, "dest", 0, 0, 0o755, Acl::default())
        .unwrap();
    let response = batch_copy_files(
        crate::api::util::AuthUid(0),
        State(state.clone()),
        Json(BatchCopyRequest { inos: vec![file.id], destination_parent_ino: dest.id }),
    )
    .await
    .into_response();
    assert_eq!(response.status(), StatusCode::OK);
    let copy = state.metadata.lookup(dest.id, "a.txt").unwrap().unwrap();
    let copy = state.metadata.get_inode(copy).unwrap().unwrap();
    assert_ne!(copy.file_uuid, file.file_uuid);
    let path = state.files.read(&copy).unwrap().path().to_path_buf();
    assert_eq!(std::fs::read(path).unwrap(), b"copy me");
    let _ = std::fs::remove_dir_all(&pool);
}

/// A pool with `a.txt` (4 KiB) in the root and an empty `dest`.
fn a_file_and_a_destination() -> (Arc<crate::api::ApiState>, std::path::PathBuf, Inode, Inode) {
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let source = pool.join("upload");
    std::fs::write(&source, vec![b'x'; 4096]).unwrap();
    let file = state
        .files.sources().native()
        .import_file(ROOT_INODE, "a.txt", &source, 0, 0, 0o644, Acl::default())
        .unwrap();
    let dest = state
        .files.sources().native()
        .create_directory(ROOT_INODE, "dest", 0, 0, 0o755, Acl::default())
        .unwrap();
    (state, pool, (*file).clone(), (*dest).clone())
}

async fn batch_copy(
    state: &Arc<crate::api::ApiState>,
    inos: Vec<u64>,
    destination_parent_ino: u64,
) -> axum::response::Response {
    batch_copy_files(
        crate::api::util::AuthUid(0),
        State(state.clone()),
        Json(BatchCopyRequest { inos, destination_parent_ino }),
    )
    .await
    .into_response()
}

fn blob_count(pool: &std::path::Path) -> usize {
    std::fs::read_dir(pool)
        .unwrap()
        .flatten()
        .filter(|entry| uuid::Uuid::parse_str(&entry.file_name().to_string_lossy()).is_ok())
        .count()
}

/// SE-59: a batch copy is held to the free-space floor: 507, and no
/// inode and no blob, however many times the same ino is named.
#[tokio::test]
async fn a_batch_copy_keeps_the_free_space_floor() {
    let (state, pool, file, dest) = a_file_and_a_destination();
    let blobs = blob_count(&pool);
    let _floor = crate::common::disk_floor::FloorUnderForTest::set(&pool, 1 << 60);

    let response = batch_copy(&state, vec![file.id; 3], dest.id).await;

    assert_eq!(response.status(), StatusCode::INSUFFICIENT_STORAGE);
    assert!(state.metadata.readdir(dest.id).unwrap().is_empty(), "no inode was made");
    assert_eq!(blob_count(&pool), blobs, "no blob was written");
    let _ = std::fs::remove_dir_all(&pool);
}

/// SE-59: the same ino named again is copied once, and a request names
/// only so many.
#[tokio::test]
async fn a_batch_copy_takes_each_ino_once_and_only_so_many() {
    let (state, pool, file, dest) = a_file_and_a_destination();
    let _floor = crate::common::disk_floor::FloorUnderForTest::set(&pool, 0);

    let response = batch_copy(&state, vec![file.id; 3], dest.id).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(state.metadata.readdir(dest.id).unwrap().len(), 1, "one copy, not three");

    let response = batch_copy(&state, vec![file.id; MAX_BATCH_COPY_INOS + 1], dest.id).await;
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(state.metadata.readdir(dest.id).unwrap().len(), 1, "a request over the limit copies nothing");
    // The limit is on what is sent, not on what is distinct.
    let response = batch_copy(&state, vec![file.id; MAX_BATCH_COPY_INOS], dest.id).await;
    assert_eq!(response.status(), StatusCode::OK);
    let _ = std::fs::remove_dir_all(&pool);
}

/// A batch move names only so many, and moves what it names
/// (github-issues-2-13-2026-11-24.md A4).
#[tokio::test]
async fn a_batch_move_takes_only_so_many() {
    let (state, pool, file, dest) = a_file_and_a_destination();
    let moved = |inos: Vec<u64>| {
        let state = state.clone();
        async move {
            batch_move_files(
                crate::api::util::AuthUid(0),
                State(state),
                Json(BatchMoveRequest { inos, destination_parent_ino: dest.id }),
            )
            .await
            .into_response()
        }
    };
    let response = moved(vec![file.id; MAX_BATCH_MOVE_INOS + 1]).await;
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert!(state.metadata.readdir(dest.id).unwrap().is_empty(), "a request over the limit moves nothing");
    let response = moved(vec![file.id]).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(state.metadata.readdir(dest.id).unwrap().len(), 1);
    let _ = std::fs::remove_dir_all(&pool);
}
