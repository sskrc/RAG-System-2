use super::*;
use crate::api::test_support::test_state_with_pool;
use crate::common::inode::Permission;
use crate::common::metadata::ROOT_INODE;

fn as_user(uid: u32) -> crate::api::util::AuthUid {
    crate::api::util::AuthUid(uid)
}

fn acl(entries: &[(&str, &[Permission])]) -> Acl {
    let mut acl = Acl::default();
    for (who, permissions) in entries {
        acl.entries.insert(who.to_string(), permissions.to_vec());
    }
    acl
}

/// SR-12: 1001's `top/shared/report.html`, which 1002 may write, and
/// 1001's `top/private/secret.txt`, which 1002 cannot see. Once 1002 has
/// written the page, a reference in it resolves for 1001 only to what
/// 1002 can read too; once 1001 writes it again, to what 1001 can.
#[tokio::test]
async fn a_reference_resolves_only_to_what_its_last_writer_can_read_too() {
    let (state, pool) = test_state_with_pool();
    let read = [Permission::Read, Permission::Execute];
    let write = [Permission::Read, Permission::Write, Permission::Execute];
    let dir = |parent: u64, name: &str, acl: Acl| {
        state
            .files.sources().native()
            .create_directory(parent, name, 1001, 1001, 0o750, acl)
            .unwrap()
            .id
    };
    let top = dir(ROOT_INODE, "top", acl(&[("1002", &read)]));
    let shared = dir(top, "shared", acl(&[("1002", &write)]));
    let private = dir(top, "private", Acl::default());
    let file = |parent: u64, name: &str, body: &[u8], acl: Acl| {
        let source = pool.join(format!("src-{name}"));
        std::fs::write(&source, body).unwrap();
        state
            .files.sources().native()
            .import_file(parent, name, &source, 1001, 1001, 0o640, acl)
            .unwrap()
    };
    let report = file(shared, "report.html", b"<img src=../private/secret.txt>", acl(&[("1002", &write)]));
    file(shared, "logo.png", b"png", acl(&[("1002", &read)]));
    file(private, "secret.txt", b"salary", Acl::default());
    let uuid = report.file_uuid.clone();

    let fetch = |path: &str| {
        get_file_relative_content(
            crate::api::file_access::FileAccess::for_owner(&state, 1001, &uuid).unwrap(),
            axum::http::HeaderMap::new(),
            Query(RelativeAssetQuery { path: path.to_string() }),
            State(state.clone()),
        )
    };
    let put = |uid: u32| {
        update_file_content(
            as_user(uid),
            axum::http::HeaderMap::new(),
            Path(uuid.clone()),
            State(state.clone()),
            axum::http::Request::new(axum::body::Body::from("<img src=../private/secret.txt>")),
        )
    };
    let status = |response: axum::response::Response| response.status();

    // Nobody recorded yet: the owner stands in, as before.
    assert_eq!(status(fetch("../private/secret.txt").await.into_response()), StatusCode::OK);

    assert_eq!(status(put(1002).await.into_response()), StatusCode::OK);
    assert_eq!(state.metadata.get_content_writer(report.id).unwrap(), Some(1002));
    assert_eq!(
        status(fetch("../private/secret.txt").await.into_response()),
        StatusCode::NOT_FOUND,
        "1002 wrote the page and cannot read the secret"
    );
    assert_eq!(status(fetch("logo.png").await.into_response()), StatusCode::OK);

    assert_eq!(status(put(1001).await.into_response()), StatusCode::OK);
    assert_eq!(status(fetch("../private/secret.txt").await.into_response()), StatusCode::OK);

    // An upload records who sent the bytes, not who the file goes to:
    // here 1002 into a folder that hands its files to 1001.
    state
        .metadata
        .update_inode(shared, &crate::common::metadata::InodeUpdate {
            acl: Some(Acl { inherit_owner: true, ..acl(&[("1002", &write)]) }),
            ..Default::default()
        })
        .unwrap();
    let source = pool.join("upload");
    std::fs::write(&source, b"<script></script>").unwrap();
    let ctx = crate::fsops::OpCtx::user(1002, crate::fsops::Source::Web);
    let plan = state.files.plan_create(&ctx, shared, "page.html", false).unwrap();
    let uploaded = state.files.commit_create(&ctx, &plan, crate::fsops::Origin::Spent(&source)).await.unwrap().inode;
    assert_eq!(uploaded.owner_uid, 1001);
    assert_eq!(state.metadata.get_content_writer(uploaded.id).unwrap(), Some(1002));
    let _ = std::fs::remove_dir_all(&pool);
}

/// SE-17: a page a visitor without an account uploaded is written by
/// `NOBODY_UID`, and no reference in it resolves (shares.rs). The `*` of
/// an ACL speaks for the app's users, not for nobody: a folder that is
/// visible through `*` (its own Read, or one below it) must not let the
/// page's `../..` reach a file outside the share that `*` can read.
#[tokio::test]
async fn a_page_written_by_nobody_resolves_nothing_through_a_wildcard() {
    use crate::fsops::policy::NOBODY_UID;
    let (state, pool) = test_state_with_pool();
    let everyone = [Permission::Read, Permission::Execute];
    let dir = |parent: u64, name: &str, owner: u32, acl: Acl| {
        state
            .files.sources().native()
            .create_directory(parent, name, owner, owner, 0o750, acl)
            .unwrap()
            .id
    };
    let alice = dir(ROOT_INODE, "alice", 10001, Acl::default());
    let drop_dir = dir(alice, "drop", 10001, acl(&[("*", &everyone)]));
    let private = dir(alice, "private", 10001, Acl::default());
    let team = dir(ROOT_INODE, "team", 12000, Acl::default());
    let file = |parent: u64, name: &str, owner: u32, acl: Acl| {
        let source = pool.join(format!("src-{name}"));
        std::fs::write(&source, b"body").unwrap();
        state
            .files.sources().native()
            .import_file(parent, name, &source, owner, owner, 0o644, acl)
            .unwrap()
    };
    file(private, "secret.txt", 10001, Acl::default());
    file(drop_dir, "logo.png", 10001, acl(&[("*", &[Permission::Read])]));
    file(team, "roster.csv", 12000, acl(&[("*", &[Permission::Read])]));
    let source = pool.join("upload");
    std::fs::write(&source, b"<img src=../../team/roster.csv>").unwrap();
    let visitor = crate::fsops::OpCtx::new(
        crate::fsops::Actor::ShareVisitor { creator: 10001, token: "t".to_string() },
        crate::fsops::Source::Share,
    );
    let plan = state.files.plan_create(&visitor, drop_dir, "page.html", false).unwrap();
    let page = state.files.commit_create(&visitor, &plan, crate::fsops::Origin::Spent(&source)).await.unwrap().inode;
    assert_eq!(state.metadata.get_content_writer(page.id).unwrap(), Some(NOBODY_UID));
    let uuid = page.file_uuid.clone();

    let fetch = |reader: u32, path: &str| {
        get_file_relative_content(
            crate::api::file_access::FileAccess::for_owner(&state, reader, &uuid).unwrap(),
            axum::http::HeaderMap::new(),
            Query(RelativeAssetQuery { path: path.to_string() }),
            State(state.clone()),
        )
    };
    for path in ["../../team/roster.csv", "../private/secret.txt", "logo.png", "../.."] {
        assert_eq!(
            fetch(10001, path).await.into_response().status(),
            StatusCode::NOT_FOUND,
            "{path} must not resolve for a page nobody wrote"
        );
    }
    // The same page written by an account does resolve what both can read.
    state.metadata.note_content_writer(page.id, 10001).unwrap();
    assert_eq!(fetch(10001, "logo.png").await.into_response().status(), StatusCode::OK);
    assert_eq!(fetch(10001, "../../team/roster.csv").await.into_response().status(), StatusCode::OK);

    // `nobody` is not a reader of `*` anywhere, ghost traversal included.
    let team_dir = state.metadata.get_inode(team).unwrap().unwrap();
    let roster = state.metadata.lookup(team, "roster.csv").unwrap().unwrap();
    let roster = state.metadata.get_inode(roster).unwrap().unwrap();
    for inode in [&team_dir, &roster, &state.metadata.get_inode(ROOT_INODE).unwrap().unwrap()] {
        assert!(!check_visible(&state, inode, NOBODY_UID), "ino {}", inode.id);
        assert!(check_visible(&state, inode, 10002) || inode.id == team, "ino {}", inode.id);
    }
    let _ = std::fs::remove_dir_all(&pool);
}
