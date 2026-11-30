use super::*;
use crate::api::test_support::test_state_with_pool;
use crate::common::inode::Acl;
use crate::common::metadata::ROOT_INODE;
use axum::body::Body;
use tower::ServiceExt;

const TOKEN: &str = "0123456789abcdef0123456789abcd35";
const OWNER: u32 = 1000;

fn seed() -> (Arc<ApiState>, std::path::PathBuf, u64, u64) {
    let (state, pool) = test_state_with_pool();
    let make_dir = |parent: u64, name: &str| {
        state
            .files.sources().native()
            .create_directory(parent, name, OWNER, OWNER, 0o755, Acl::default())
            .unwrap()
            .id
    };
    let shared = make_dir(ROOT_INODE, "shared");
    let sub = make_dir(shared, "sub");
    state.system.create_share(Share {
            token: TOKEN.to_string(),
            target: ShareTarget::Tree(shared),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: OWNER,
            allow_write: true,
            allow_photo_mode: false,
        })
        .unwrap();
    (state, pool, shared, sub)
}

fn part_head(path: &str, overwrite: bool) -> Vec<u8> {
    format!(
        "--b\r\nContent-Disposition: form-data; name=\"path\"\r\n\r\n{path}\r\n\
         --b\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\n{overwrite}\r\n\
         --b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"doc.txt\"\r\n\
         Content-Type: text/plain\r\n\r\nfirst half, "
    )
    .into_bytes()
}

/// Sends the head of an upload, waits until the handler holds the share's
/// file allowance (it is reading the body), runs `meanwhile`, then sends
/// the rest and returns the response status.
async fn upload_with(
    state: &Arc<ApiState>,
    path: &str,
    overwrite: bool,
    meanwhile: impl FnOnce(&Arc<ApiState>),
) -> StatusCode {
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<Vec<u8>, std::convert::Infallible>>(4);
    let request = axum::http::Request::post(format!("/api/v1/public/shares/{TOKEN}/upload"))
        .header("content-type", "multipart/form-data; boundary=b")
        .body(Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx)))
        .unwrap();
    let router = crate::api::build_router(state.clone());
    let handle = tokio::spawn(async move { router.oneshot(request).await.unwrap().status() });
    tx.send(Ok(part_head(path, overwrite))).await.unwrap();
    for _ in 0..200 {
        if state.share_uploads.usage(TOKEN).map(|(_, files)| files).unwrap_or(0) > 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
    assert!(
        state.share_uploads.usage(TOKEN).map(|(_, files)| files).unwrap_or(0) > 0,
        "the handler never reached the body"
    );
    meanwhile(state);
    tx.send(Ok(b"second half\r\n--b--\r\n".to_vec())).await.unwrap();
    drop(tx);
    handle.await.unwrap()
}

fn lookup(state: &Arc<ApiState>, parent: u64, name: &str) -> Option<u64> {
    state.metadata.lookup(parent, name).unwrap()
}

#[tokio::test]
async fn an_upload_not_disturbed_is_taken() {
    let (state, pool, _shared, sub) = seed();
    let status = upload_with(&state, "sub", false, |_| {}).await;
    assert_eq!(status, StatusCode::CREATED);
    assert!(lookup(&state, sub, "doc.txt").is_some());
    let _ = std::fs::remove_dir_all(&pool);
}

/// A share deleted while the body was coming in takes nothing.
#[tokio::test]
async fn a_share_deleted_during_the_body_takes_nothing() {
    let (state, pool, _shared, sub) = seed();
    let status = upload_with(&state, "sub", false, |state| {
        state.system.delete_share(TOKEN).unwrap();
    })
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(lookup(&state, sub, "doc.txt"), None);
    let _ = std::fs::remove_dir_all(&pool);
}

/// An overwrite is no different: the file the name holds stays.
#[tokio::test]
async fn an_overwrite_after_the_share_is_gone_leaves_the_old_file() {
    let (state, pool, _shared, sub) = seed();
    let source = pool.join("old-source");
    std::fs::write(&source, b"old").unwrap();
    let old = state
        .files.sources().native()
        .import_file(sub, "doc.txt", &source, OWNER, OWNER, 0o644, Acl::default())
        .unwrap();
    let status = upload_with(&state, "sub", true, |state| {
        state.system.delete_share(TOKEN).unwrap();
    })
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(lookup(&state, sub, "doc.txt"), Some(old.id));
    let _ = std::fs::remove_dir_all(&pool);
}

/// A share that ran out while the body was coming in takes nothing: the
/// time is the share's own (`expires_at`), which only passes.
#[tokio::test]
async fn a_share_that_expired_during_the_body_takes_nothing() {
    let (state, pool, shared, sub) = seed();
    let status = upload_with(&state, "sub", false, |state| {
        state.system.delete_share(TOKEN).unwrap();
        state.system.create_share(Share {
                token: TOKEN.to_string(),
                target: ShareTarget::Tree(shared),
                password_hash: None,
                expires_at: Some(1),
                created_at: 0,
                created_by: OWNER,
                allow_write: true,
                allow_photo_mode: false,
            })
            .unwrap();
    })
    .await;
    assert_eq!(status, StatusCode::GONE);
    assert_eq!(lookup(&state, sub, "doc.txt"), None);
    let _ = std::fs::remove_dir_all(&pool);
}

/// The folder the request named by path is another folder by the end of
/// the body: nothing goes into the one that took its place.
#[tokio::test]
async fn a_folder_replaced_during_the_body_takes_nothing() {
    let (state, pool, shared, sub) = seed();
    let status = upload_with(&state, "sub", false, |state| {
        state.metadata.rename_entry(shared, "sub", shared, "sub-moved").unwrap();
        state
            .files.sources().native()
            .create_directory(shared, "sub", OWNER, OWNER, 0o755, Acl::default())
            .unwrap();
    })
    .await;
    assert_ne!(status, StatusCode::CREATED);
    let replacement = lookup(&state, shared, "sub").unwrap();
    assert_ne!(replacement, sub);
    assert_eq!(lookup(&state, replacement, "doc.txt"), None);
    assert_eq!(lookup(&state, sub, "doc.txt"), None);
    let _ = std::fs::remove_dir_all(&pool);
}

/// The folder moved out of the share during the body: not written to.
#[tokio::test]
async fn a_folder_moved_out_of_the_share_during_the_body_takes_nothing() {
    let (state, pool, shared, sub) = seed();
    let status = upload_with(&state, "sub", false, |state| {
        state.metadata.rename_entry(shared, "sub", ROOT_INODE, "escaped").unwrap();
    })
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(lookup(&state, sub, "doc.txt"), None);
    let _ = std::fs::remove_dir_all(&pool);
}
