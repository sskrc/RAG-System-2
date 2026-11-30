use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::FileKind;
use crate::common::metadata::ROOT_INODE;
use axum::body::Body;
use tower::ServiceExt;

fn share(token: &str, password_hash: Option<String>) -> Share {
    Share {
        token: token.to_string(),
        target: ShareTarget::Tree(2),
        password_hash,
        expires_at: None,
        created_at: 0,
        created_by: 1000,
        allow_write: false,
        allow_photo_mode: false,
    }
}

async fn get(state: &Arc<ApiState>, uri: &str, cookie: Option<&str>) -> axum::response::Response {
    let mut request = axum::http::Request::get(uri);
    if let Some(cookie) = cookie {
        request = request.header(axum::http::header::COOKIE, cookie);
    }
    crate::api::build_router(state.clone())
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap()
}

fn values(response: &axum::response::Response, name: axum::http::HeaderName) -> Vec<String> {
    response
        .headers()
        .get_all(name)
        .iter()
        .flat_map(|value| value.to_str().unwrap().split(',').map(|part| part.trim().to_ascii_lowercase()))
        .collect()
}

/// SE-25: what a password share answers depends on the unlock cookie (the
/// real info or a redacted one, the body or a 401, a WOPI token or a 401),
/// yet nothing said so: a cache in front that keys on the URL could keep
/// the unlocked answer and give it to a visitor holding the link only.
/// Every answer of a share with a password now says `private, no-store`
/// and `Vary: Cookie`, whatever the spelling of the token in the path;
/// a share without a password keeps the router's default.
#[tokio::test]
async fn answers_of_a_password_share_are_kept_out_of_caches() {
    let state = test_state();
    state
        .metadata
        .save_inode(Arc::new(make_inode(2, ROOT_INODE, "notes.txt", FileKind::File, 1000)))
        .unwrap();
    state.metadata.link_child(ROOT_INODE, "notes.txt", 2).unwrap();
    let hash = crate::common::util::hash_password("pw");
    let locked = "0123456789abcdef0123456789abcd10";
    let open = "0123456789abcdef0123456789abcd11";
    state.system.create_share(share(locked, Some(hash.clone()))).unwrap();
    state.system.create_share(share(open, None)).unwrap();
    let cookie = format!("share_{locked}={}", crate::common::util::sign_access_token(locked, &hash));

    let cache = axum::http::header::CACHE_CONTROL;
    let vary = axum::http::header::VARY;
    let uris = vec![
        format!("/api/v1/public/shares/{locked}/info"),
        format!("/api/v1/public/shares/{locked}/wopi-token"),
        format!("/api/v1/public/shares/{locked}/children"),
        format!("/api/v1/public/shares/{locked}/download"),
        // A file's own routes, merged into the share's router.
        format!("/api/v1/public/shares/{locked}/files/uuid-2"),
        format!("/api/v1/public/shares/{locked}/files/uuid-2/thumbnail"),
        format!("/share/{locked}"),
        format!("/share/{locked}/x.css"),
        // The token spelled with a percent sign still finds the share.
        "/api/v1/public/shares/0123456789abcdef0123456789abcd1%30/info".to_string(),
    ];
    for uri in &uris {
        for with_cookie in [None, Some(cookie.as_str())] {
            let response = get(&state, uri, with_cookie).await;
            assert_eq!(
                values(&response, cache.clone()),
                vec!["private".to_string(), "no-store".to_string()],
                "{uri} (cookie: {})",
                with_cookie.is_some()
            );
            assert!(values(&response, vary.clone()).contains(&"cookie".to_string()), "{uri}");
        }
    }
    // Both ends of the lock are answered, and the URL alone does not tell
    // them apart.
    let locked_info = get(&state, &uris[0], None).await;
    assert_eq!(locked_info.status(), StatusCode::OK);
    let unlocked_info = get(&state, &uris[0], Some(&cookie)).await;
    assert_eq!(unlocked_info.status(), StatusCode::OK);
    let unlocked_token = get(&state, &uris[1], Some(&cookie)).await;
    assert_eq!(unlocked_token.status(), StatusCode::OK);
    assert_eq!(get(&state, &uris[1], None).await.status(), StatusCode::UNAUTHORIZED);

    // No password: no `no-store`, and the router's default stands.
    let plain = get(&state, &format!("/api/v1/public/shares/{open}/info"), None).await;
    assert_eq!(plain.status(), StatusCode::OK);
    assert_eq!(values(&plain, cache.clone()), vec!["private".to_string(), "no-cache".to_string()]);
    assert!(!values(&plain, vary).contains(&"cookie".to_string()));

    // An expiry is the same: a copy kept past it would be served after it.
    let expiring = "0123456789abcdef0123456789abcd12";
    let mut share_with_expiry = share(expiring, None);
    share_with_expiry.expires_at = Some(4_102_444_800);
    state.system.create_share(share_with_expiry).unwrap();
    let timed = get(&state, &format!("/api/v1/public/shares/{expiring}/info"), None).await;
    assert_eq!(timed.status(), StatusCode::OK);
    assert_eq!(values(&timed, cache), vec!["private".to_string(), "no-store".to_string()]);
}
