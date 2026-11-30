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
