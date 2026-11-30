use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::Permission;
use crate::common::metadata::ROOT_INODE;

fn as_user(uid: u32) -> crate::api::util::AuthUid {
    crate::api::util::AuthUid(uid)
}

/// 1001's tree as 1002 meets it:
/// - 2 `private/` holding 3 `secret.txt`: nothing 1002 can see;
/// - 4 `projects/`, shared with 1003 and carrying a WebDAV property,
///   holding 5 `plan.txt` that 1002 may read: 1002 sees the folder only
///   through the file (ghost traversal);
/// - 6 `readme.txt`, which 1002 may read but not write;
/// - 7, a file with no name (unlinked while open).
fn seed() -> Arc<crate::api::ApiState> {
    let state = test_state();
    let mut private = make_inode(2, ROOT_INODE, "private", FileKind::Directory, 1001);
    private.mode = 0o700;
    let secret = make_inode(3, 2, "secret.txt", FileKind::File, 1001);
    let mut projects = make_inode(4, ROOT_INODE, "projects", FileKind::Directory, 1001);
    projects.mode = 0o700;
    projects
        .acl
        .entries
        .insert("1003".to_string(), vec![Permission::Read, Permission::Write]);
    projects
        .xattrs
        .insert("user.webdav.prop.owner-note".to_string(), b"bonus list".to_vec());
    let mut plan = make_inode(5, 4, "plan.txt", FileKind::File, 1001);
    plan.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
    let mut readme = make_inode(6, ROOT_INODE, "readme.txt", FileKind::File, 1001);
    readme.acl.entries.insert("1002".to_string(), vec![Permission::Read]);
    for inode in [private, secret, projects, plan, readme] {
        state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
        state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
    }
    state
        .metadata
        .save_inode(Arc::new(make_inode(7, 0, "", FileKind::File, 1001)))
        .unwrap();
    state
}

async fn status(response: impl IntoResponse) -> StatusCode {
    response.into_response().status()
}

async fn json(response: impl IntoResponse) -> serde_json::Value {
    let body = axum::body::to_bytes(response.into_response().into_body(), usize::MAX)
        .await
        .unwrap();
    serde_json::from_slice(&body).unwrap()
}

/// SR-54: what a caller cannot see answers like what does not exist; 403
/// is left for what it sees but may not change.
#[tokio::test]
async fn an_unseen_inode_answers_404_and_a_seen_one_403() {
    let state = seed();
    let link_status = |ino: u64| get_link_status(as_user(1002), Path(ino), State(state.clone()));
    assert_eq!(status(link_status(3).await).await, StatusCode::NOT_FOUND);
    assert_eq!(status(link_status(999).await).await, StatusCode::NOT_FOUND);
    assert_eq!(status(link_status(6).await).await, StatusCode::OK);

    let put = |uuid: &str| {
        update_file_content(
            as_user(1002),
            axum::http::HeaderMap::new(),
            Path(uuid.to_string()),
            State(state.clone()),
            axum::http::Request::new(axum::body::Body::from("changed")),
        )
    };
    assert_eq!(status(put("uuid-3").await).await, StatusCode::NOT_FOUND);
    assert_eq!(status(put("uuid-6").await).await, StatusCode::FORBIDDEN);

    let mkdir = |parent_id: u64| {
        create_directory(
            as_user(1002),
            State(state.clone()),
            Json(CreateDirectoryRequest {
                parent_id,
                name: "new".to_string(),
                overwrite: None,
            }),
        )
    };
    assert_eq!(status(mkdir(2).await).await, StatusCode::NOT_FOUND);
    assert_eq!(status(mkdir(3).await).await, StatusCode::NOT_FOUND, "a file, unseen");
    assert_eq!(status(mkdir(4).await).await, StatusCode::FORBIDDEN);

    let acl = |ino: u64| {
        update_acl(
            as_user(1002),
            State(state.clone()),
            Path(ino),
            Json(UpdateAclRequest {
                entries: Default::default(),
                inherit: false,
                inherit_owner: None,
                recursive: None,
                owner_uid: None,
                owner_gid: None,
                recursive_owner: None,
            }),
        )
    };
    assert_eq!(status(acl(3).await).await, StatusCode::NOT_FOUND);
    assert_eq!(status(acl(6).await).await, StatusCode::FORBIDDEN);

    // What 1002 cannot see is not found, by any of the file's routes
    // (`FileAccess`, which the thumbnail takes).
    let unseen = crate::api::file_access::FileAccess::for_owner(&state, 1002, "uuid-3");
    assert_eq!(unseen.err().map(|e| e.status()), Some(StatusCode::NOT_FOUND));
}

/// SR-50: an inode with no name has no folder to decide who may remove
/// it; only an admin may, and anyone else cannot tell it exists.
#[tokio::test]
async fn only_an_admin_deletes_an_unnamed_inode() {
    let state = seed();
    let delete = |uid: u32| delete_file(as_user(uid), Path(7), State(state.clone()));
    assert_eq!(status(delete(1002).await).await, StatusCode::NOT_FOUND);
    assert_eq!(status(delete(1001).await).await, StatusCode::FORBIDDEN, "even its owner");
    assert!(state.metadata.get_inode(7).unwrap().is_some());

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs();
    state.set_oidc_admin_uid(20_001, true, now + 600);
    assert_eq!(status(delete(20_001).await).await, StatusCode::OK);
}

/// SR-53: a folder seen only through something below it comes without
/// its ACL and xattrs; its owner still gets them.
#[tokio::test]
async fn a_folder_seen_through_its_contents_hides_its_acl_and_xattrs() {
    let state = seed();
    let ghost = json(get_metadata(as_user(1002), Path(4), State(state.clone())).await).await;
    assert_eq!(ghost["name"], "projects");
    assert_eq!(ghost["acl"]["entries"], serde_json::json!({}), "{ghost}");
    assert_eq!(ghost["xattrs"], serde_json::json!({}), "{ghost}");

    let owner = json(get_metadata(as_user(1001), Path(4), State(state.clone())).await).await;
    assert!(owner["acl"]["entries"]["1003"].is_array(), "{owner}");
    assert!(owner["xattrs"]["user.webdav.prop.owner-note"].is_array(), "{owner}");

    let listing = json(
        get_children(
            as_user(1002),
            Path(ROOT_INODE),
            Query(ListChildrenQuery { limit: None, offset: None }),
            State(state.clone()),
        )
        .await,
    )
    .await;
    let projects = listing
        .as_array()
        .unwrap()
        .iter()
        .find(|child| child["name"] == "projects")
        .expect("1002 sees projects through plan.txt");
    assert_eq!(projects["acl"]["entries"], serde_json::json!({}));
    assert_eq!(projects["xattrs"], serde_json::json!({}));
    let readme = listing
        .as_array()
        .unwrap()
        .iter()
        .find(|child| child["name"] == "readme.txt")
        .unwrap();
    assert!(readme["acl"]["entries"]["1002"].is_array(), "a file it reads keeps its ACL");
}
