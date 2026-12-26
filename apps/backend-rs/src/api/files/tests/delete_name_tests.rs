use super::*;
use crate::api::test_support::test_state_with_pool;
use crate::common::inode::Acl;
use crate::common::metadata::ROOT_INODE;

/// PA-7: the Web delete takes out one name. A file hard-linked into
/// another folder (`ln`, or `git clone` over FUSE) keeps its bytes and
/// its other name; the inode and blob go with the last name.
#[tokio::test]
async fn a_hard_link_survives_deleting_the_folder_with_its_other_name() {
    let (state, pool) = test_state_with_pool();
    let dir = |name: &str| {
        state
            .files.sources().native()
            .create_directory(ROOT_INODE, name, 10000, 10000, 0o755, Acl::default())
            .unwrap()
            .id
    };
    let (repo, clone) = (dir("repo"), dir("clone"));
    let source = pool.join("object");
    std::fs::write(&source, b"git object").unwrap();
    let object = state
        .files.sources().native()
        .import_file(repo, "object", &source, 10000, 10000, 0o644, Acl::default())
        .unwrap();
    state.metadata.link_child(clone, "object", object.id).unwrap();
    let blob = pool.join(&object.file_uuid);

    state.files.remove_name(&crate::fsops::OpCtx::user(10000, crate::fsops::Source::Web), ROOT_INODE, "repo", repo).unwrap();
    assert_eq!(state.metadata.lookup(ROOT_INODE, "repo").unwrap(), None);
    assert_eq!(state.metadata.lookup(clone, "object").unwrap(), Some(object.id));
    assert_eq!(std::fs::read(&blob).unwrap(), b"git object");

    state.files.remove_name(&crate::fsops::OpCtx::user(10000, crate::fsops::Source::Web), clone, "object", object.id).unwrap();
    state.files.lifecycle().settle();
    assert!(state.metadata.get_inode(object.id).unwrap().is_none());
    assert!(!blob.exists(), "the last name took the bytes");
    let _ = std::fs::remove_dir_all(&pool);
}

/// SE-19: the delete was authorized for the folder `x` named, `a`. A
/// move that puts another user's folder under that name in between must
/// not make the delete empty it.
#[tokio::test]
async fn a_name_swapped_after_the_check_is_not_deleted() {
    let (state, pool) = test_state_with_pool();
    let dir = |parent: u64, name: &str, owner: u32| {
        state
            .files.sources().native()
            .create_directory(parent, name, owner, owner, 0o755, Acl::default())
            .unwrap()
            .id
    };
    let source = pool.join("secret");
    std::fs::write(&source, b"not yours").unwrap();
    let shared = dir(ROOT_INODE, "shared", 10001);
    let a = dir(shared, "x", 10001);
    let theirs = dir(shared, "d", 10002);
    let secret = state
        .files.sources().native()
        .import_file(theirs, "secret", &source, 10002, 10002, 0o600, Acl::default())
        .unwrap();
    // The move the delete races with: `a` steps aside, `theirs` takes its name.
    state.metadata.rename_entry(shared, "x", shared, "y").unwrap();
    state.metadata.rename_entry(shared, "d", shared, "x").unwrap();

    let result = state.files.remove_name(&crate::fsops::OpCtx::user(10001, crate::fsops::Source::Web), shared, "x", a);

    assert_eq!(result, Err(crate::common::fs_error::FsError::Changed), "the name is not the folder that was authorized");
    assert_eq!(state.metadata.lookup(shared, "x").unwrap(), Some(theirs));
    assert_eq!(state.metadata.lookup(theirs, "secret").unwrap(), Some(secret.id));
    assert!(state.metadata.get_inode(secret.id).unwrap().is_some());
    assert_eq!(state.metadata.lookup(shared, "y").unwrap(), Some(a));
    let _ = std::fs::remove_dir_all(&pool);
}

fn put(state: &Arc<crate::api::ApiState>, inode: crate::common::inode::Inode) -> crate::common::inode::Inode {
    state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
    state.metadata.link_child(inode.parent_id, &inode.name, inode.id).unwrap();
    inode
}

/// A shared folder everyone may write, and in it the caller's `D` (a file
/// and an empty subfolder `z`) and the caller's folder `M`: the state a
/// delete is authorized in (SE-20).
fn shared_with_two_folders(state: &Arc<crate::api::ApiState>) -> u64 {
    use crate::api::test_support::make_inode;
    use crate::common::inode::{FileKind, Permission};
    let mut shared = make_inode(2, ROOT_INODE, "shared", FileKind::Directory, 0);
    shared.mode = 0o777;
    shared
        .acl
        .entries
        .insert("*".to_string(), vec![Permission::Read, Permission::Write, Permission::Execute]);
    put(state, shared);
    put(state, make_inode(3, 2, "D", FileKind::Directory, 10002));
    put(state, make_inode(4, 3, "a.txt", FileKind::File, 10002));
    put(state, make_inode(5, 3, "z", FileKind::Directory, 10002));
    put(state, make_inode(6, 2, "M", FileKind::Directory, 10002));
    3
}

/// SE-20: `authorize_unlink` looked at what was under `D` once. A folder
/// moved into `D` afterwards (moving a folder does not look inside it)
/// brought another user's file the caller cannot see, and the walk took it
/// out unchecked. FUSE's `rm -rf` asks again for each entry; so does this.
#[tokio::test]
async fn an_entry_that_arrived_after_the_check_and_is_not_the_callers_to_see_stays() {
    let (state, pool) = test_state_with_pool();
    let d = shared_with_two_folders(&state);
    put(&state, crate::api::test_support::make_inode(7, 6, "theirs.txt", crate::common::inode::FileKind::File, 10001));
    let shared = state.metadata.get_inode(2).unwrap().unwrap();
    let d_inode = state.metadata.get_inode(d).unwrap().unwrap();
    assert!(state.files.policy().authorize_unlink(&shared, &d_inode, 10002, true).is_ok());
    // The move: `M` (with the other user's file) goes into `D/z`.
    state.metadata.rename_entry(2, "M", 5, "M").unwrap();
    assert!(
        state.files.policy().authorize_unlink(&shared, &d_inode, 10002, true).is_err(),
        "asked again, the delete is refused"
    );

    let result = state.files.remove_name(&crate::fsops::OpCtx::user(10002, crate::fsops::Source::Web), 2, "D", d);

    let error = result.expect_err("a delete that reaches what it may not see is refused");
    assert_eq!(AppError::from(error.clone()).status(), StatusCode::FORBIDDEN, "{error}");
    assert!(state.metadata.get_inode(7).unwrap().is_some(), "the file the caller cannot see");
    assert_eq!(state.metadata.lookup(5, "M").unwrap(), Some(6));
    assert_eq!(state.metadata.lookup(3, "z").unwrap(), Some(5), "its ancestors stay");
    assert_eq!(state.metadata.lookup(2, "D").unwrap(), Some(d));
    let _ = std::fs::remove_dir_all(&pool);
}

/// The other shape: the caller sees the arrived folder and its file but
/// has no Write on the folder, so FUSE could not take the file out.
#[tokio::test]
async fn an_entry_in_a_folder_the_caller_cannot_write_stays() {
    use crate::api::test_support::make_inode;
    use crate::common::inode::{FileKind, Permission};
    let (state, pool) = test_state_with_pool();
    let d = shared_with_two_folders(&state);
    // `M` is another user's, readable by everyone; so is its file.
    let mut theirs_folder = make_inode(6, 2, "M", FileKind::Directory, 10001);
    theirs_folder.acl.entries.insert("*".to_string(), vec![Permission::Read]);
    state.metadata.save_inode(Arc::new(theirs_folder)).unwrap();
    let mut theirs = make_inode(7, 6, "theirs.txt", FileKind::File, 10001);
    theirs.acl.entries.insert("*".to_string(), vec![Permission::Read]);
    put(&state, theirs);
    state.metadata.rename_entry(2, "M", 5, "M").unwrap();

    let result = state.files.remove_name(&crate::fsops::OpCtx::user(10002, crate::fsops::Source::Web), 2, "D", d);

    let error = result.expect_err("a delete FUSE would refuse is refused");
    assert_eq!(AppError::from(error.clone()).status(), StatusCode::FORBIDDEN, "{error}");
    assert!(state.metadata.get_inode(7).unwrap().is_some());
    assert_eq!(state.metadata.lookup(6, "theirs.txt").unwrap(), Some(7));
    assert_eq!(state.metadata.lookup(2, "D").unwrap(), Some(d));
    let _ = std::fs::remove_dir_all(&pool);
}

/// What the caller may take is still taken: the check is per entry, not a
/// refusal of every recursive delete.
#[tokio::test]
async fn a_folder_of_the_callers_own_is_deleted_whole() {
    use crate::api::test_support::make_inode;
    let (state, pool) = test_state_with_pool();
    let d = shared_with_two_folders(&state);
    put(&state, make_inode(7, 6, "mine.txt", crate::common::inode::FileKind::File, 10002));
    state.metadata.rename_entry(2, "M", 5, "M").unwrap();

    state.files.remove_name(&crate::fsops::OpCtx::user(10002, crate::fsops::Source::Web), 2, "D", d).unwrap();
    state.files.lifecycle().settle();

    for ino in [3, 4, 5, 6, 7] {
        assert!(state.metadata.get_inode(ino).unwrap().is_none(), "ino {ino}");
    }
    let _ = std::fs::remove_dir_all(&pool);
}

/// Many files go together, and as they would one by one: a folder between
/// them, two names of one file, and each file announced. One the caller
/// cannot see stops the delete there: what comes before it is gone, it and
/// what comes after it stay (project-review-fixes-2026-12-26.md).
#[tokio::test]
async fn many_files_are_deleted_together_up_to_one_that_is_refused() {
    use crate::api::test_support::make_inode;
    use crate::common::event::FsEvent;
    use crate::common::inode::FileKind;
    let (state, pool) = test_state_with_pool();
    let d = shared_with_two_folders(&state);
    for i in 0..225u64 {
        put(&state, make_inode(1000 + i, d, &format!("f{i:03}"), FileKind::File, 10002));
    }
    state.metadata.link_child(d, "f000-again", 1000).unwrap();
    put(&state, make_inode(2000, d, "f100-folder", FileKind::Directory, 10002));
    put(&state, make_inode(2001, 2000, "inner", FileKind::File, 10002));
    let theirs = make_inode(1220, d, "f220", FileKind::File, 10001);
    state.metadata.save_inode(Arc::new(theirs)).unwrap();
    let ctx = crate::fsops::OpCtx::user(10002, crate::fsops::Source::Web);

    let refused = state.files.remove_name(&ctx, 2, "D", d).expect_err("one file is not the caller's to see");
    assert_eq!(AppError::from(refused).status(), StatusCode::FORBIDDEN);
    state.files.lifecycle().settle();
    let left: Vec<String> = state.metadata.readdir(d).unwrap().into_iter().map(|entry| entry.name).collect();
    let after: Vec<String> = (220..225).map(|i| format!("f{i:03}")).chain(["z".to_string()]).collect();
    assert_eq!(left, after);
    for gone in [4, 1000, 1219, 2000, 2001] {
        assert!(state.metadata.get_inode(gone).unwrap().is_none(), "ino {gone}");
    }

    state.metadata.save_inode(Arc::new(make_inode(1220, d, "f220", FileKind::File, 10002))).unwrap();
    // (Few are left: the tests' bus holds 16 events.)
    let mut events = state.event_tx.subscribe();
    state.files.remove_name(&ctx, 2, "D", d).unwrap();
    assert_eq!(state.metadata.lookup(2, "D").unwrap(), None);
    let mut announced = Vec::new();
    while let Ok(event) = events.try_recv() {
        if let FsEvent::FileDeleted { name, file_uuid, .. } = event {
            assert!(file_uuid.is_some(), "{name} was its last name");
            announced.push(name);
        }
    }
    assert_eq!(announced, after[..5].to_vec());
    let _ = std::fs::remove_dir_all(&pool);
}
