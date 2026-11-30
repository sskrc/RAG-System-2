use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::{FileKind, Permission};
use crate::common::metadata::{Share, ROOT_INODE};

/// The signed-in caller, as auth_middleware leaves it.
fn as_user(uid: u32) -> crate::api::util::AuthUid {
    crate::api::util::AuthUid(uid)
}

async fn json(response: axum::response::Response) -> serde_json::Value {
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

/// alice (1000) owns /team; bob (2000) may read it, carol (3000) may write
/// it. alice has made a writable share link.
fn seed(state: &Arc<ApiState>) {
    let mut team = make_inode(2, ROOT_INODE, "team", FileKind::Directory, 1000);
    team.acl.entries.insert("2000".into(), vec![Permission::Read]);
    team.acl
        .entries
        .insert("3000".into(), vec![Permission::Read, Permission::Write]);
    state.metadata.save_inode(Arc::new(team)).unwrap();
    state.metadata.link_child(ROOT_INODE, "team", 2).unwrap();
    state.system.create_share(Share {
            token: "alice-secret-token".into(),
            target: ShareTarget::Tree(2),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: true,
            allow_photo_mode: false,
        })
        .unwrap();
}

async fn listed(state: &Arc<ApiState>, uid: u32) -> serde_json::Value {
    json(
        list_shares(State(state.clone()), Path(2), as_user(uid))
            .await
            .unwrap()
            .into_response(),
    )
    .await
}

#[tokio::test]
async fn a_reader_sees_that_a_share_exists_but_never_its_token() {
    let state = test_state();
    seed(&state);
    let for_bob = listed(&state, 2000).await;
    assert_eq!(for_bob[0]["token"], serde_json::Value::Null);
    assert!(for_bob[0]["handle"].as_str().is_some_and(|h| !h.is_empty()));
    assert_eq!(listed(&state, 1000).await[0]["token"], "alice-secret-token");

    let all_for_bob = json(
        list_all_shares(State(state.clone()), as_user(2000))
            .await
            .unwrap()
            .into_response(),
    )
    .await;
    assert_eq!(all_for_bob, serde_json::json!([]));
}

/// SC-3: carol can write /team and asks for a share with the same
/// settings as alice's. She gets a share of her own, not alice's token.
#[tokio::test]
async fn making_a_share_never_hands_back_another_users_token() {
    let state = test_state();
    seed(&state);
    let request = || CreateShareRequest {
        password: None,
        expires_in_seconds: None,
        allow_write: Some(true),
        allow_photo_mode: None,
    };
    let made = |uid: u32| {
        let state = state.clone();
        async move {
            json(
                create_share(State(state), Path(2), as_user(uid), Json(request()))
                    .await
                    .unwrap()
                    .into_response(),
            )
            .await["token"]
                .as_str()
                .unwrap()
                .to_string()
        }
    };
    let carols = made(3000).await;
    assert_ne!(carols, "alice-secret-token");
    assert_eq!(state.system.get_share(&carols).unwrap().unwrap().created_by, 3000);
    // Her own share with the same settings is still reused.
    assert_eq!(made(3000).await, carols);
    assert_eq!(made(1000).await, "alice-secret-token");
}

#[tokio::test]
async fn a_writer_revokes_through_the_handle_and_a_reader_cannot() {
    let state = test_state();
    seed(&state);
    let handle = listed(&state, 3000).await[0]["handle"]
        .as_str()
        .unwrap()
        .to_string();
    assert_ne!(handle, crate::common::util::sign_access_token("alice-secret-token", ""));

    let denied = delete_share(State(state.clone()), Path(handle.clone()), as_user(2000)).await;
    assert_eq!(denied.err().unwrap().status(), StatusCode::FORBIDDEN);
    assert!(state.system.get_share("alice-secret-token").unwrap().is_some());

    delete_share(State(state.clone()), Path(handle), as_user(3000))
        .await
        .unwrap();
    assert!(state.system.get_share("alice-secret-token").unwrap().is_none());
}

/// SD-43: a link made by an account the directory no longer has serves
/// nothing (and takes no password), while the directory is there to say
/// so; a directory that does not answer is not taken for everyone leaving.
#[tokio::test]
async fn a_share_whose_creator_has_left_the_directory_is_not_served() {
    use crate::common::directory_accounts::ScriptedDirectory;
    let mut state = test_state();
    seed(&state);
    let served = |state: &Arc<ApiState>| load_public_share_record(state, "alice-secret-token", None).is_ok();
    assert!(served(&state), "a directory that has everyone");

    // alice (1000) is gone; the directory answers.
    crate::api::test_support::set_directory(&mut state, ScriptedDirectory::of(&[2000, 3000], Some(true)).directory());
    let gone = load_public_share_record(&state, "alice-secret-token", None).err().unwrap();
    assert_eq!(gone.status(), StatusCode::NOT_FOUND);
    let verify = verify_public_share(
        State(state.clone()),
        Path("alice-secret-token".to_string()),
        axum::http::HeaderMap::new(),
        Json(VerifyShareRequest { password: None }),
    )
    .await;
    assert_eq!(verify.err().unwrap().status(), StatusCode::NOT_FOUND);

    // The same lookups with the directory silent: served.
    crate::api::test_support::set_directory(&mut state, ScriptedDirectory::of(&[2000, 3000], Some(false)).directory());
    assert!(served(&state));
    // ... and with no group to ask.
    crate::api::test_support::set_directory(&mut state, ScriptedDirectory::of(&[2000, 3000], None).directory());
    assert!(served(&state));
    // alice still there: served.
    crate::api::test_support::set_directory(&mut state, ScriptedDirectory::of(&[1000], Some(true)).directory());
    assert!(served(&state));
}

/// SE-77: inode numbers are sequential, so answering 403 for what the
/// caller cannot see and 404 for what is not there told which numbers
/// exist. A file nobody named bob on answers as a number that is not
/// there; only what he can see answers 403 (create) or 200 (list).
#[tokio::test]
async fn an_inode_the_caller_cannot_see_answers_as_one_that_is_not_there() {
    let state = test_state();
    seed(&state);
    // 5: alice's private file (no ACL). 6: the same, with bob on Read.
    let private = make_inode(5, ROOT_INODE, "private.txt", FileKind::File, 1000);
    state.metadata.save_inode(Arc::new(private)).unwrap();
    state.metadata.link_child(ROOT_INODE, "private.txt", 5).unwrap();
    let mut shared = make_inode(6, ROOT_INODE, "shared.txt", FileKind::File, 1000);
    shared.acl.entries.insert("2000".into(), vec![Permission::Read]);
    state.metadata.save_inode(Arc::new(shared)).unwrap();
    state.metadata.link_child(ROOT_INODE, "shared.txt", 6).unwrap();

    let request = || CreateShareRequest {
        password: None,
        expires_in_seconds: None,
        allow_write: None,
        allow_photo_mode: None,
    };
    let created = |ino: u64, uid: u32| {
        let state = state.clone();
        async move {
            create_share(State(state), Path(ino), as_user(uid), Json(request()))
                .await
                .err()
                .map(|error| error.status())
        }
    };
    let listing = |ino: u64, uid: u32| {
        let state = state.clone();
        async move {
            list_shares(State(state), Path(ino), as_user(uid))
                .await
                .err()
                .map(|error| error.status())
        }
    };

    assert_eq!(listing(5, 2000).await, Some(StatusCode::NOT_FOUND));
    assert_eq!(listing(99, 2000).await, Some(StatusCode::NOT_FOUND));
    assert_eq!(created(5, 2000).await, Some(StatusCode::NOT_FOUND));
    assert_eq!(created(99, 2000).await, Some(StatusCode::NOT_FOUND));
    // No share was made by the refused asks.
    assert!(state.system.list_shares_for_inode(5).unwrap().is_empty());

    // What bob can see but not write is still a 403 to make, a list to read.
    assert_eq!(created(6, 2000).await, Some(StatusCode::FORBIDDEN));
    assert_eq!(listing(6, 2000).await, None);
    // The owner and an administrator are not turned away.
    assert_eq!(created(5, 1000).await, None);
    assert_eq!(listing(5, 1000).await, None);
    assert_eq!(listing(5, 0).await, None);
}
