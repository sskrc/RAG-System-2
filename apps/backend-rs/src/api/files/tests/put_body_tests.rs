use super::*;
use crate::common::inode::{Acl, Permission};
use crate::common::metadata::ROOT_INODE;
use std::sync::atomic::{AtomicBool, Ordering};

fn as_user(uid: u32) -> crate::api::util::AuthUid {
    crate::api::util::AuthUid(uid)
}

/// A body that records whether anything read it.
fn watched(read: &Arc<AtomicBool>, bytes: &'static [u8]) -> axum::extract::Request {
    let read = read.clone();
    let body = axum::body::Body::from_stream(futures::stream::once(async move {
        read.store(true, Ordering::SeqCst);
        Ok::<_, std::io::Error>(axum::body::Bytes::from_static(bytes))
    }));
    axum::http::Request::put("/").body(body).unwrap()
}

/// SR-88: PUT files/:uuid answers a missing, unseen or unwritable file
/// and a body declared past the cap before it reads the body; one that
/// passes is staged and replaces the file in place, as raw bytes or as
/// the JSON form.
#[tokio::test]
async fn a_put_is_refused_before_its_body_is_read() {
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let source = pool.join("upload");
    std::fs::write(&source, b"old").unwrap();
    let import = |name: &str, acl: Acl| {
        state
            .files.sources().native()
            .import_file(ROOT_INODE, name, &source, 1001, 1001, 0o644, acl)
            .unwrap()
    };
    let private = import("private.txt", Acl::default());
    let readable = import(
        "readable.txt",
        Acl {
            entries: [("1002".to_string(), vec![Permission::Read])].into(),
            ..Acl::default()
        },
    );
    let put = |uid: u32, uuid: String, headers: Option<(&'static str, String)>, bytes: &'static [u8]| {
        let state = state.clone();
        async move {
            let read = Arc::new(AtomicBool::new(false));
            let mut header_map = axum::http::HeaderMap::new();
            if let Some((name, value)) = headers {
                header_map.insert(name, value.parse().unwrap());
            }
            let status = update_file_content(as_user(uid), header_map, Path(uuid), State(state), watched(&read, bytes))
                .await
                .into_response()
                .status();
            (status, read.load(Ordering::SeqCst))
        }
    };
    let uuid = |inode: &Arc<Inode>| inode.file_uuid.clone();

    assert_eq!(put(1002, "no-such-uuid".into(), None, b"x").await, (StatusCode::NOT_FOUND, false));
    assert_eq!(put(1002, uuid(&private), None, b"x").await, (StatusCode::NOT_FOUND, false));
    assert_eq!(put(1002, uuid(&readable), None, b"x").await, (StatusCode::FORBIDDEN, false));
    let too_large = (crate::api::BODY_LIMIT_FILE as u64 + 1).to_string();
    assert_eq!(
        put(1001, uuid(&private), Some(("content-length", too_large)), b"x").await,
        (StatusCode::PAYLOAD_TOO_LARGE, false)
    );
    assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"old");

    // The owner: raw bytes, then the JSON form, then a broken one.
    assert_eq!(put(1001, uuid(&private), None, b"raw bytes").await, (StatusCode::OK, true));
    assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"raw bytes");
    let json = Some(("content-type", "application/json".to_string()));
    assert_eq!(
        put(1001, uuid(&private), json.clone(), br#"{"content":"from json"}"#).await,
        (StatusCode::OK, true)
    );
    assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"from json");
    assert_eq!(put(1001, uuid(&private), json, b"{not json").await, (StatusCode::BAD_REQUEST, true));
    assert_eq!(std::fs::read(pool.join(uuid(&private))).unwrap(), b"from json");
    assert_eq!(state.metadata.get_inode_by_uuid(&uuid(&private)).unwrap().unwrap().id, private.id);
    let _ = std::fs::remove_dir_all(&pool);
}

/// SD-9: the JSON form is held to the size the editor opens for (it was
/// the 1 GiB of a raw body, parsed into a String); the raw form keeps its
/// larger cap, and both are checked while the body is read, not only by
/// the declared length.
#[tokio::test]
async fn a_json_save_is_held_to_the_editors_size() {
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    let source = pool.join("upload");
    std::fs::write(&source, b"old").unwrap();
    let file = state
        .files.sources().native()
        .import_file(ROOT_INODE, "doc.txt", &source, 1001, 1001, 0o644, Acl::default())
        .unwrap();
    let uuid = file.file_uuid.clone();
    let limit = crate::api::editor_collab::collab_save_body_limit();
    assert!(limit < crate::api::BODY_LIMIT_FILE as u64);

    let put = |json: bool, declared: Option<u64>, body: Vec<u8>| {
        let (state, uuid) = (state.clone(), uuid.clone());
        async move {
            let mut headers = axum::http::HeaderMap::new();
            if json {
                headers.insert("content-type", "application/json".parse().unwrap());
            }
            if let Some(declared) = declared {
                headers.insert("content-length", declared.to_string().parse().unwrap());
            }
            let request = axum::http::Request::put("/").body(axum::body::Body::from(body)).unwrap();
            update_file_content(as_user(1001), headers, Path(uuid), State(state), request).await.into_response().status()
        }
    };
    // Declared past the JSON limit: refused. The raw form takes the same.
    assert_eq!(put(true, Some(limit + 1), b"{}".to_vec()).await, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(put(false, Some(limit + 1), b"raw".to_vec()).await, StatusCode::OK);
    // Not declared: refused while it is written.
    let mut body = br#"{"content":""#.to_vec();
    body.resize(limit as usize + 1, b'x');
    assert_eq!(put(true, None, body).await, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(std::fs::read(pool.join(&uuid)).unwrap(), b"raw", "a refused save changes nothing");
    // Up to the limit it is parsed and saved.
    let mut body = br#"{"content":""#.to_vec();
    body.resize(limit as usize - 2, b'x');
    body.extend_from_slice(b"\"}");
    assert_eq!(put(true, None, body).await, StatusCode::OK);
    assert_eq!(std::fs::read(pool.join(&uuid)).unwrap().len(), limit as usize - 14);
    let _ = std::fs::remove_dir_all(&pool);
}
