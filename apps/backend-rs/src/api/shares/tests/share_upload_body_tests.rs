use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::FileKind;
use crate::common::metadata::ROOT_INODE;
use axum::body::Body;
use std::sync::atomic::{AtomicBool, Ordering};
use tower::ServiceExt;

const BOUNDARY: &str = "sr3-boundary";

fn multipart_body(path: &str) -> Vec<u8> {
    format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"path\"\r\n\r\n{path}\r\n\
         --{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\r\n\r\nhello\r\n\
         --{BOUNDARY}--\r\n"
    )
    .into_bytes()
}

/// POST an upload through the real router; whether the body was read.
async fn upload(state: &Arc<ApiState>, token: &str, path: &str, cookie: Option<&str>) -> (StatusCode, bool) {
    let read = Arc::new(AtomicBool::new(false));
    let body = {
        let (read, body) = (read.clone(), multipart_body(path));
        Body::from_stream(futures::stream::once(async move {
            read.store(true, Ordering::SeqCst);
            Ok::<_, std::io::Error>(axum::body::Bytes::from(body))
        }))
    };
    let mut request = axum::http::Request::post(format!("/api/v1/public/shares/{token}/upload"))
        .header(
            axum::http::header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={BOUNDARY}"),
        );
    if let Some(cookie) = cookie {
        request = request.header(axum::http::header::COOKIE, cookie);
    }
    let response = crate::api::build_router(state.clone())
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap();
    (response.status(), read.load(Ordering::SeqCst))
}

fn share(token: &str, allow_write: bool, password_hash: Option<String>) -> Share {
    Share {
        token: token.to_string(),
        target: ShareTarget::Tree(2),
        password_hash,
        expires_at: None,
        created_at: 0,
        created_by: 1000,
        allow_write,
        allow_photo_mode: false,
    }
}

/// SR-3: a share that does not take uploads is refused before any of
/// the body is read; the steering fields of one that does are capped.
#[tokio::test]
async fn a_share_upload_checks_the_share_before_reading_the_body() {
    let state = test_state();
    state
        .metadata
        .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
        .unwrap();
    state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
    let hash = crate::common::util::hash_password("pw");
    for (token, allow_write, password) in [
        ("0123456789abcdef0123456789abcd01", false, None),
        ("0123456789abcdef0123456789abcd02", true, Some(hash.clone())),
        ("0123456789abcdef0123456789abcd03", true, None),
    ] {
        state.system.create_share(share(token, allow_write, password)).unwrap();
    }

    let missing = "0123456789abcdef0123456789abcdff";
    assert_eq!(upload(&state, missing, "", None).await, (StatusCode::NOT_FOUND, false));
    let read_only = "0123456789abcdef0123456789abcd01";
    assert_eq!(upload(&state, read_only, "", None).await, (StatusCode::FORBIDDEN, false));
    let locked = "0123456789abcdef0123456789abcd02";
    assert_eq!(upload(&state, locked, "", None).await, (StatusCode::UNAUTHORIZED, false));
    // With the unlock cookie it gets as far as reading the body.
    let cookie = format!("share_{locked}={}", crate::common::util::sign_access_token(locked, &hash));
    let (_, read) = upload(&state, locked, "missing", Some(&cookie)).await;
    assert!(read);

    let writable = "0123456789abcdef0123456789abcd03";
    let too_long = "a".repeat(crate::api::upload::UPLOAD_CONTROL_FIELD_LIMIT + 1);
    assert_eq!(upload(&state, writable, &too_long, None).await.0, StatusCode::PAYLOAD_TOO_LARGE);
    let (status, read) = upload(&state, writable, "missing", None).await;
    assert!(read);
    assert_ne!(status, StatusCode::PAYLOAD_TOO_LARGE);
}

/// SC-41: with the share's unlock cookie, a change comes from this site
/// or is refused before its body is read; without it, the share's own
/// checks decide.
#[tokio::test]
async fn a_change_with_the_share_cookie_comes_from_this_site() {
    let state = test_state();
    state
        .metadata
        .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
        .unwrap();
    state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
    let hash = crate::common::util::hash_password("pw");
    let locked = "0123456789abcdef0123456789abcd05";
    state.system.create_share(share(locked, true, Some(hash.clone()))).unwrap();
    let cookie = format!("share_{locked}={}", crate::common::util::sign_access_token(locked, &hash));

    let send = |site: Option<&'static str>, cookie: Option<String>| {
        let state = state.clone();
        async move {
            let read = Arc::new(AtomicBool::new(false));
            let body = {
                let (read, body) = (read.clone(), multipart_body("missing"));
                Body::from_stream(futures::stream::once(async move {
                    read.store(true, Ordering::SeqCst);
                    Ok::<_, std::io::Error>(axum::body::Bytes::from(body))
                }))
            };
            let mut request = axum::http::Request::post(format!("/api/v1/public/shares/{locked}/upload"))
                .header(axum::http::header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"));
            if let Some(site) = site {
                request = request
                    .header("sec-fetch-site", site)
                    .header(axum::http::header::ORIGIN, "http://other.example:8443");
            }
            if let Some(cookie) = cookie {
                request = request.header(axum::http::header::COOKIE, cookie);
            }
            let status = crate::api::build_router(state)
                .oneshot(request.body(body).unwrap())
                .await
                .unwrap()
                .status();
            (status, read.load(Ordering::SeqCst))
        }
    };
    assert_eq!(send(Some("same-site"), Some(cookie.clone())).await, (StatusCode::FORBIDDEN, false));
    assert_eq!(send(Some("cross-site"), Some(cookie.clone())).await, (StatusCode::FORBIDDEN, false));
    let (status, read) = send(Some("same-origin"), Some(cookie.clone())).await;
    assert_ne!(status, StatusCode::FORBIDDEN);
    assert!(read);
    // Without the cookie it is held to the same rule (SD-53: the cookie's
    // name was looked for in the path as sent, which a `%61` in the token
    // got around) ...
    assert_eq!(send(Some("same-site"), None).await, (StatusCode::FORBIDDEN, false));
    let other = format!("share_0123456789abcdef0123456789abcd06={}", "x");
    assert_eq!(send(Some("same-site"), Some(other)).await, (StatusCode::FORBIDDEN, false));
    // ... and from this site, with no cookie, the share asks for its password.
    assert_eq!(send(Some("same-origin"), None).await, (StatusCode::UNAUTHORIZED, false));
}

/// SD-53: a token written with a percent escape reaches the same share
/// in the handler, so it is held to the same-site rule too.
#[tokio::test]
async fn an_escaped_token_does_not_get_around_the_same_site_rule() {
    let state = test_state();
    state
        .metadata
        .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
        .unwrap();
    state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
    let hash = crate::common::util::hash_password("pw");
    let locked = "0123456789abcdef0123456789abcd0a";
    state.system.create_share(share(locked, true, Some(hash.clone()))).unwrap();
    let cookie = format!("share_{locked}={}", crate::common::util::sign_access_token(locked, &hash));
    // "...0a" written "...%30a": the same token once decoded.
    let escaped = format!("{}%30a", &locked[..31]);
    for (path_token, expected) in [(locked.to_string(), StatusCode::FORBIDDEN), (escaped, StatusCode::FORBIDDEN)] {
        let request = axum::http::Request::post(format!("/api/v1/public/shares/{path_token}/upload"))
            .header(axum::http::header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
            .header("sec-fetch-site", "same-site")
            .header(axum::http::header::ORIGIN, "http://other.example:8443")
            .header(axum::http::header::COOKIE, cookie.clone())
            .body(Body::from(multipart_body("missing")))
            .unwrap();
        let status = crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status();
        assert_eq!(status, expected, "{path_token}");
    }
}

/// Upload `name` holding "hello" to the top of the share.
async fn upload_named(state: &Arc<ApiState>, token: &str, name: &str) -> StatusCode {
    let body = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n\r\nhello\r\n\
         --{BOUNDARY}--\r\n"
    );
    let request = axum::http::Request::post(format!("/api/v1/public/shares/{token}/upload"))
        .header(axum::http::header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
        .body(Body::from(body))
        .unwrap();
    crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status()
}

/// security-review-fixes-2026-10-07.md SC-40: a writable share counts what it
/// takes, refuses past its limit, and does not count what failed to go in.
#[tokio::test]
async fn a_share_counts_its_uploads_and_stops_at_its_limit() {
    let token = "0123456789abcdef0123456789abcd04";
    let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();

    let (state, pool) = crate::api::test_support::test_state_with_pool();
    state
        .metadata
        .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
        .unwrap();
    state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
    state.system.create_share(share(token, true, None)).unwrap();
    assert_eq!(upload_named(&state, token, "a.txt").await, StatusCode::CREATED);
    assert_eq!(state.share_uploads.usage(token).unwrap(), (5, 1));
    // Fill the share's allowance to the last 4 bytes: "hello" is 5.
    assert!(state.share_uploads.reserve(token, limits.max_bytes - 9, limits).unwrap());
    assert_eq!(upload_named(&state, token, "b.txt").await, StatusCode::INSUFFICIENT_STORAGE);
    assert!(state.metadata.lookup(2, "b.txt").unwrap().is_none());
    let _ = std::fs::remove_dir_all(pool);

    // No pool to import into: the upload fails and is not counted.
    let state = test_state();
    state
        .metadata
        .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
        .unwrap();
    state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
    state.system.create_share(share(token, true, None)).unwrap();
    assert_eq!(upload_named(&state, token, "a.txt").await, StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(state.share_uploads.usage(token).unwrap(), (0, 0));
}

/// POST `body` (JSON, or a chunk's bytes) to a share's route: the status
/// and the answer.
async fn post_share(state: &Arc<ApiState>, token: &str, route: &str, body: Body, json: bool) -> (StatusCode, serde_json::Value) {
    let mut request = axum::http::Request::post(format!("/api/v1/public/shares/{token}/{route}"));
    if json {
        request = request.header(axum::http::header::CONTENT_TYPE, "application/json");
    }
    let response = crate::api::build_router(state.clone()).oneshot(request.body(body).unwrap()).await.unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null))
}

async fn open_session(state: &Arc<ApiState>, token: &str) -> (StatusCode, String) {
    let (status, answer) = post_share(state, token, "upload/init", Body::from("{}"), true).await;
    (status, answer["upload_id"].as_str().unwrap_or_default().to_string())
}

async fn send_chunk(state: &Arc<ApiState>, token: &str, id: &str, index: u32, bytes: &'static [u8]) -> StatusCode {
    post_share(state, token, &format!("upload/chunk/{id}?index={index}"), Body::from(bytes), false).await.0
}

async fn finish(state: &Arc<ApiState>, token: &str, id: &str, name: &str, total_chunks: u32) -> StatusCode {
    let body = serde_json::json!({ "filename": name, "total_chunks": total_chunks }).to_string();
    post_share(state, token, &format!("upload/finish/{id}"), Body::from(body), true).await.0
}

/// shared-upload-chunks-2026-10-18.md: a share takes a file in chunks.
/// The session holds one file of the share's allowance from its opening
/// and each chunk's bytes (a chunk sent again counts once); a finished
/// session keeps what its file used, a given-up or failed one gives it
/// all back. Another share, or a user's session, cannot reach it.
#[tokio::test]
async fn a_share_takes_a_file_in_chunks_and_counts_it_once() {
    let token = "0123456789abcdef0123456789abcd0b";
    let other = "0123456789abcdef0123456789abcd0c";
    let read_only = "0123456789abcdef0123456789abcd0d";
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    state
        .metadata
        .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
        .unwrap();
    state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
    state.system.create_share(share(token, true, None)).unwrap();
    state.system.create_share(share(other, true, None)).unwrap();
    state.system.create_share(share(read_only, false, None)).unwrap();

    assert_eq!(open_session(&state, read_only).await.0, StatusCode::FORBIDDEN);

    let (status, id) = open_session(&state, token).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(state.share_uploads.usage(token).unwrap(), (0, 1));
    assert_eq!(send_chunk(&state, token, &id, 0, b"hel").await, StatusCode::OK);
    assert_eq!(send_chunk(&state, token, &id, 1, b"lo").await, StatusCode::OK);
    assert_eq!(send_chunk(&state, token, &id, 1, b"lo").await, StatusCode::OK);
    assert_eq!(state.share_uploads.usage(token).unwrap(), (5, 1));
    // Not this share's session, nor a user's.
    assert_eq!(send_chunk(&state, other, &id, 2, b"x").await, StatusCode::NOT_FOUND);
    let user_session = crate::api::upload::open_session(crate::api::upload::SessionOwner::User { uid: 1000 })
        .await
        .unwrap();
    assert_eq!(send_chunk(&state, token, &user_session, 0, b"x").await, StatusCode::NOT_FOUND);
    crate::api::upload::cleanup_temp_dir(&crate::api::upload::upload_temp_dir(&user_session)).await;

    assert_eq!(finish(&state, token, &id, "big.txt", 2).await, StatusCode::CREATED);
    let file = state.metadata.lookup(2, "big.txt").unwrap().expect("the file is in");
    assert_eq!(state.metadata.get_inode(file).unwrap().unwrap().size, 5);
    assert_eq!(state.share_uploads.usage(token).unwrap(), (5, 1));
    assert!(!crate::api::upload::upload_temp_dir(&id).exists());

    // Given up: the file and the bytes go back.
    let (_, id) = open_session(&state, token).await;
    assert_eq!(send_chunk(&state, token, &id, 0, b"more").await, StatusCode::OK);
    assert_eq!(state.share_uploads.usage(token).unwrap(), (9, 2));
    assert_eq!(post_share(&state, token, &format!("upload/abort/{id}"), Body::empty(), false).await.0, StatusCode::NO_CONTENT);
    assert_eq!(state.share_uploads.usage(token).unwrap(), (5, 1));
    assert!(!crate::api::upload::upload_temp_dir(&id).exists());

    // A finish that fails (the name is taken) gives it back as well.
    let (_, id) = open_session(&state, token).await;
    assert_eq!(send_chunk(&state, token, &id, 0, b"again").await, StatusCode::OK);
    assert_eq!(finish(&state, token, &id, "big.txt", 1).await, StatusCode::CONFLICT);
    assert_eq!(state.share_uploads.usage(token).unwrap(), (5, 1));
    assert!(!crate::api::upload::upload_temp_dir(&id).exists());

    // A share with no file left opens no session.
    let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();
    for _ in 1..limits.max_files {
        assert!(state.share_uploads.reserve(token, 0, limits).unwrap());
    }
    assert_eq!(open_session(&state, token).await.0, StatusCode::INSUFFICIENT_STORAGE);
    let _ = std::fs::remove_dir_all(pool);
}

/// POST /directories to a share: the status.
async fn make_folder(state: &Arc<ApiState>, token: &str, path: &str, name: &str) -> StatusCode {
    let body = serde_json::json!({ "path": path, "name": name }).to_string();
    let request = axum::http::Request::post(format!("/api/v1/public/shares/{token}/directories"))
        .header(axum::http::header::CONTENT_TYPE, "application/json")
        .body(Body::from(body))
        .unwrap();
    crate::api::build_router(state.clone()).oneshot(request).await.unwrap().status()
}

/// SD-12: a folder made through a writable share counts as one of the
/// share's entries, is given back when it is not made, and stops at the
/// share's limit.
#[tokio::test]
async fn a_share_counts_its_folders_and_stops_at_its_limit() {
    let token = "0123456789abcdef0123456789abcd07";
    let limits = crate::stores::share_uploads::ShareUploadLimits::from_env();
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    state
        .metadata
        .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
        .unwrap();
    state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
    state.system.create_share(share(token, true, None)).unwrap();

    assert!(make_folder(&state, token, "", "one").await.is_success());
    assert_eq!(state.share_uploads.usage(token).unwrap(), (0, 1));
    // A folder that was not made (it is there already) is not counted.
    assert_eq!(make_folder(&state, token, "", "one").await, StatusCode::CONFLICT);
    assert_eq!(state.share_uploads.usage(token).unwrap(), (0, 1));

    // Up to the last entry the share may take.
    for _ in 1..limits.max_files - 1 {
        assert!(state.share_uploads.reserve(token, 0, limits).unwrap());
    }
    assert!(make_folder(&state, token, "", "last").await.is_success());
    assert_eq!(make_folder(&state, token, "", "past").await, StatusCode::INSUFFICIENT_STORAGE);
    assert!(state.metadata.lookup(2, "past").unwrap().is_none());
    assert_eq!(state.share_uploads.usage(token).unwrap().1, limits.max_files);
    let _ = std::fs::remove_dir_all(pool);
}

/// SD-12: nested folders stop at the longest path a folder may have.
#[tokio::test]
async fn folders_nest_only_as_deep_as_the_path_limit_allows() {
    let token = "0123456789abcdef0123456789abcd08";
    let (state, pool) = crate::api::test_support::test_state_with_pool();
    state
        .metadata
        .save_inode(Arc::new(make_inode(2, ROOT_INODE, "drop", FileKind::Directory, 1000)))
        .unwrap();
    state.metadata.link_child(ROOT_INODE, "drop", 2).unwrap();
    state.system.create_share(share(token, true, None)).unwrap();
    let name = "n".repeat(crate::common::names::MAX_COMPONENT_BYTES);
    let mut path = String::new();
    let mut made = 0;
    let refused = loop {
        let status = make_folder(&state, token, &path, &name).await;
        if !status.is_success() {
            break status;
        }
        made += 1;
        assert!(made < 40, "no limit was reached");
        if !path.is_empty() {
            path.push('/');
        }
        path.push_str(&name);
    };
    assert_eq!(refused, StatusCode::BAD_REQUEST);
    // "/drop" and 255-byte names under it: 4096 bytes hold 15 of them.
    assert!((14..=16).contains(&made), "{made}");
    let _ = std::fs::remove_dir_all(pool);
}
