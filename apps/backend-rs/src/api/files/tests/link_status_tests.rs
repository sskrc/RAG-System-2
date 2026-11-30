use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::Permission;
use crate::common::metadata::{PublishedPage, Share, ROOT_INODE};

fn as_user(uid: u32) -> crate::api::util::AuthUid {
    crate::api::util::AuthUid(uid)
}

async fn status(state: &Arc<crate::api::ApiState>, uid: u32, ino: u64) -> serde_json::Value {
    let response = get_link_status(as_user(uid), Path(ino), State(state.clone())).await.into_response();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&body).unwrap()
}

/// 1000 owns /team and /team/docs/plan.txt, and has a link and a page on
/// /team. 2000 may read only the file (so sees /team and /team/docs as
/// folders on the way to it), 3000 may read /team, and 4000 made a link
/// of their own on the file.
fn seed(state: &Arc<crate::api::ApiState>) {
    let mut team = make_inode(2, ROOT_INODE, "team", FileKind::Directory, 1000);
    team.acl.entries.insert("3000".into(), vec![Permission::Read]);
    let docs = make_inode(3, 2, "docs", FileKind::Directory, 1000);
    let mut plan = make_inode(4, 3, "plan.txt", FileKind::File, 1000);
    plan.acl.entries.insert("2000".into(), vec![Permission::Read]);
    plan.acl.entries.insert("3000".into(), vec![Permission::Read]);
    plan.acl.entries.insert("4000".into(), vec![Permission::Read]);
    for (inode, parent) in [(team, ROOT_INODE), (docs, 2), (plan, 3)] {
        let (id, name) = (inode.id, inode.name.clone());
        state.metadata.save_inode(Arc::new(inode)).unwrap();
        state.metadata.link_child(parent, &name, id).unwrap();
    }
    let share = |token: &str, ino: u64, by: u32| Share {
        token: token.into(),
        target: crate::common::metadata::ShareTarget::Tree(ino),
        password_hash: None,
        expires_at: None,
        created_at: 0,
        created_by: by,
        allow_write: false,
        allow_photo_mode: false,
    };
    state.system.create_share(share("team-link", 2, 1000)).unwrap();
    state.system.create_share(share("mine-on-file", 4, 4000)).unwrap();
    state.system.upsert_page(PublishedPage {
            slug: "team-page".into(),
            inode_id: 2,
            is_dir: true,
            owner_uid: 1000,
            password_hash: None,
            expires_at: None,
        })
        .unwrap();
}

#[tokio::test]
async fn a_link_on_a_folder_the_caller_cannot_read_is_not_told_of() {
    let state = test_state();
    seed(&state);
    // The owner sees everything of theirs.
    let owner = status(&state, 1000, 4).await;
    assert_eq!(owner["inherited_shared"], true);
    assert_eq!(owner["inherited_published"], true);
    assert_eq!(owner["direct_shared"], true, "4000's link on the file is a link on the file");
    // 2000 reads the file, and /team only as a way to it: nothing of
    // /team's link or page, nor 4000's link on the file.
    let reader = status(&state, 2000, 4).await;
    assert_eq!(reader["inherited_shared"], false);
    assert_eq!(reader["inherited_published"], false);
    // 3000 reads /team: its link and page are told of.
    let team_reader = status(&state, 3000, 4).await;
    assert_eq!(team_reader["inherited_shared"], true);
    assert_eq!(team_reader["inherited_published"], true);
    // 4000's own link on the file is theirs to know of, and /team's is not.
    let maker = status(&state, 4000, 4).await;
    assert_eq!(maker["direct_shared"], true);
    assert_eq!(maker["inherited_shared"], false);
}
