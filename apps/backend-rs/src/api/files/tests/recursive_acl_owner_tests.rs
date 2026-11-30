use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::Permission;
use crate::common::metadata::ROOT_INODE;

fn as_user(uid: u32) -> crate::api::util::AuthUid {
    crate::api::util::AuthUid(uid)
}

/// dir(2, owned by `dir_owner`) -> a.txt(3, 1001), b.txt(4, 1002)
fn seed(dir_owner: u32) -> Arc<crate::api::ApiState> {
    let state = test_state();
    for inode in [
        make_inode(2, ROOT_INODE, "projects", FileKind::Directory, dir_owner),
        make_inode(3, 2, "a.txt", FileKind::File, 1001),
        make_inode(4, 2, "b.txt", FileKind::File, 1002),
    ] {
        state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
        state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
    }
    state
}

fn request(owner_uid: Option<u32>, recursive_owner: bool) -> UpdateAclRequest {
    let mut entries = std::collections::HashMap::new();
    entries.insert("1005".to_string(), vec![Permission::Read]);
    UpdateAclRequest {
        entries,
        inherit: false,
        inherit_owner: None,
        recursive: Some(true),
        owner_uid,
        owner_gid: None,
        recursive_owner: Some(recursive_owner),
    }
}

async fn update(state: &Arc<crate::api::ApiState>, uid: u32, req: UpdateAclRequest) -> (StatusCode, serde_json::Value) {
    let response = update_acl(as_user(uid), State(state.clone()), Path(2), Json(req)).await.into_response();
    let status = response.status();
    let body = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap_or(serde_json::Value::Null))
}

fn owner_of(state: &Arc<crate::api::ApiState>, ino: u64) -> u32 {
    state.metadata.get_inode(ino).unwrap().unwrap().owner_uid
}

/// The audit's first case: the editor sends the current owner (0) with
/// every save, and a recursive "give 1005 Read" made every file root's.
#[tokio::test]
async fn an_admins_recursive_acl_keeps_everyones_ownership() {
    let state = seed(0);
    let (status, body) = update(&state, 0, request(Some(0), false)).await;
    assert_eq!((status, body["skipped"].as_u64()), (StatusCode::OK, Some(0)));
    assert_eq!((owner_of(&state, 3), owner_of(&state, 4)), (1001, 1002));
    let b = state.metadata.get_inode(4).unwrap().unwrap();
    assert_eq!(b.acl.entries.get("1005"), Some(&vec![Permission::Read]), "the ACL itself still goes down");
}

/// The audit's second case: 1001 owns the folder; 1002 keeps a file in
/// it. 1001 could take it over by "changing" the owner to itself.
#[tokio::test]
async fn a_folder_owner_cannot_take_over_or_rewrite_other_users_files() {
    let state = seed(1001);
    let before = state.metadata.get_inode(4).unwrap().unwrap().acl.clone();
    let (status, body) = update(&state, 1001, request(Some(1001), true)).await;
    assert_eq!((status, body["skipped"].as_u64()), (StatusCode::OK, Some(1)));
    assert_eq!(owner_of(&state, 4), 1002);
    assert_eq!(state.metadata.get_inode(4).unwrap().unwrap().acl.entries, before.entries);
    // Its own file below did get the ACL.
    let a = state.metadata.get_inode(3).unwrap().unwrap();
    assert_eq!(a.acl.entries.get("1005"), Some(&vec![Permission::Read]));
}

/// Giving everything below a new owner is still possible, on purpose.
#[tokio::test]
async fn an_admin_can_still_hand_a_whole_tree_over_when_asked() {
    let state = seed(0);
    let (status, _) = update(&state, 0, request(Some(1003), false)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((owner_of(&state, 2), owner_of(&state, 3), owner_of(&state, 4)), (1003, 1001, 1002));
    let (status, _) = update(&state, 0, request(Some(1004), true)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!((owner_of(&state, 2), owner_of(&state, 3), owner_of(&state, 4)), (1004, 1004, 1004));
}
