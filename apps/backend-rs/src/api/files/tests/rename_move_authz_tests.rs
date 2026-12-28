use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::Permission;
use crate::common::metadata::ROOT_INODE;

fn as_user(uid: u32) -> crate::api::util::AuthUid {
    crate::api::util::AuthUid(uid)
}

/// 1001's folder, which 1002 may read but not write, holding a file 1002
/// was given Write on. Taking the file out of the folder needs the
/// folder's Write (PA-42): the file's own Write used to be enough.
fn seed() -> Arc<crate::api::ApiState> {
    let state = test_state();
    let mut folder = make_inode(2, ROOT_INODE, "alice", FileKind::Directory, 1001);
    folder.acl.entries.insert("1002".to_string(), vec![Permission::Read, Permission::Execute]);
    let mut file = make_inode(3, 2, "shared.txt", FileKind::File, 1001);
    file.acl.entries.insert("1002".to_string(), vec![Permission::Read, Permission::Write]);
    let mut drop_box = make_inode(4, ROOT_INODE, "bob", FileKind::Directory, 1002);
    drop_box.mode = 0o755;
    for inode in [folder, file, drop_box] {
        state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
        state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
    }
    state
}

#[tokio::test]
async fn renaming_needs_the_folders_write_not_the_files() {
    let state = seed();
    let rename = |uid: u32| {
        let state = state.clone();
        async move {
            rename_file(as_user(uid), Path(3), State(state), Json(RenameFileRequest { new_name: "renamed.txt".to_string() }))
                .await
                .into_response()
                .status()
        }
    };
    assert_eq!(rename(1002).await, StatusCode::FORBIDDEN);
    assert_eq!(rename(1001).await, StatusCode::OK);
}

#[tokio::test]
async fn moving_out_needs_the_old_folders_write() {
    let state = seed();
    let moved = |uid: u32| {
        let state = state.clone();
        async move {
            let response = batch_move_files(
                as_user(uid),
                State(state),
                Json(BatchMoveRequest { inos: vec![3], destination_parent_ino: 4 }),
            )
            .await
            .into_response();
            let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
            serde_json::from_slice::<serde_json::Value>(&body).unwrap()["moved_count"].as_u64()
        }
    };
    assert_eq!(moved(1002).await, Some(0), "1002 cannot take the file out of alice's folder");
    assert_eq!(state.metadata.lookup(2, "shared.txt").unwrap(), Some(3));
}

async fn batch(state: &Arc<crate::api::ApiState>, uid: u32, copy: bool, inos: Vec<u64>, to: u64) -> serde_json::Value {
    let response = if copy {
        batch_copy_files(as_user(uid), State(state.clone()), Json(BatchCopyRequest { inos, destination_parent_ino: to }))
            .await
            .into_response()
    } else {
        batch_move_files(as_user(uid), State(state.clone()), Json(BatchMoveRequest { inos, destination_parent_ino: to }))
            .await
            .into_response()
    };
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&body).unwrap()
}

/// A batch move names what it left out and why
/// (feature-gaps-2026-12-28.md 18). It answered with a count alone, and the
/// screen took a move that left items behind for a whole one.
#[tokio::test]
async fn a_batch_move_says_what_it_left_out() {
    let state = seed();
    for (ino, parent, name, kind) in [
        (5, 4, "taken.txt", FileKind::File),
        (6, ROOT_INODE, "mine", FileKind::Directory),
        (7, 6, "taken.txt", FileKind::File),
        (8, 6, "free.txt", FileKind::File),
        (9, 4, "inner", FileKind::Directory),
    ] {
        let mut inode = make_inode(ino, parent, name, kind, 1002);
        inode.mode = 0o755;
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        state.metadata.link_child(parent, name, ino).unwrap();
    }

    let body = batch(&state, 1002, false, vec![3, 7, 8, 5], 4).await;
    assert_eq!(body["moved_count"], 1);
    // 5 was in the folder already: neither moved nor left out.
    assert_eq!(
        body["skipped"],
        serde_json::json!([
            { "ino": 3, "name": "shared.txt", "reason": "denied" },
            { "ino": 7, "name": "taken.txt", "reason": "name_taken" },
        ])
    );
    assert_eq!(state.metadata.lookup(4, "free.txt").unwrap(), Some(8));

    let body = batch(&state, 1002, false, vec![4], 9).await;
    assert_eq!(body["moved_count"], 0);
    assert_eq!(body["skipped"][0]["ino"], 4);
}

/// An item the caller does not see answers as one that is not there: no
/// name, no reason, wherever it is, the destination included.
#[tokio::test]
async fn a_batch_does_not_name_what_the_caller_does_not_see() {
    let state = seed();
    for (ino, parent, name) in [(10, 2, "secret.txt"), (11, 4, "hidden.txt")] {
        state.metadata.save_inode(Arc::new(make_inode(ino, parent, name, FileKind::File, 1001))).unwrap();
        state.metadata.link_child(parent, name, ino).unwrap();
    }
    for copy in [false, true] {
        let body = batch(&state, 1002, copy, vec![10, 11, 999], 4).await;
        let unseen = |ino: u64| serde_json::json!({ "ino": ino, "name": null, "reason": "other" });
        assert_eq!(body["skipped"], serde_json::json!([unseen(10), unseen(11), unseen(999)]), "copy: {copy}");
        assert!(!body.to_string().contains("secret"));
    }
}

#[tokio::test]
async fn a_folder_into_itself_says_so() {
    let state = seed();
    let mut inner = make_inode(12, 4, "inner", FileKind::Directory, 1002);
    inner.mode = 0o755;
    state.metadata.save_inode(Arc::new(inner)).unwrap();
    state.metadata.link_child(4, "inner", 12).unwrap();
    let body = batch(&state, 1002, true, vec![4], 12).await;
    assert_eq!(body["skipped"], serde_json::json!([{ "ino": 4, "name": "bob", "reason": "into_itself" }]));
}
