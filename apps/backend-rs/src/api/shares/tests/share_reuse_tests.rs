use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::FileKind;
use crate::common::metadata::ROOT_INODE;

fn as_user(uid: u32) -> crate::api::util::AuthUid {
    crate::api::util::AuthUid(uid)
}

fn seed(state: &Arc<ApiState>) {
    state.metadata.save_inode(Arc::new(make_inode(40, ROOT_INODE, "doc.txt", FileKind::File, 1000))).unwrap();
    state.metadata.link_child(ROOT_INODE, "doc.txt", 40).unwrap();
}

async fn create(
    state: &Arc<ApiState>,
    password: Option<&str>,
    expires_in_seconds: Option<u64>,
) -> Result<String, AppError> {
    let request = CreateShareRequest {
        password: password.map(str::to_string),
        expires_in_seconds,
        allow_write: None,
        allow_photo_mode: None,
    };
    let response = create_share(State(state.clone()), Path(40), as_user(1000), Json(request))
        .await?
        .into_response();
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    Ok(json["token"].as_str().unwrap().to_string())
}

fn share_row(token: &str, hash: Option<&str>, expires_at: Option<u64>) -> Share {
    Share {
        token: token.to_string(),
        target: ShareTarget::Tree(40),
        password_hash: hash.map(str::to_string),
        expires_at,
        created_at: 0,
        created_by: 1000,
        allow_write: false,
        allow_photo_mode: false,
    }
}

#[tokio::test]
async fn the_same_settings_give_back_the_same_share() {
    let state = test_state();
    seed(&state);
    let plain = create(&state, None, None).await.unwrap();
    assert_eq!(create(&state, None, None).await.unwrap(), plain);
    let locked = create(&state, Some("pw"), None).await.unwrap();
    assert_ne!(locked, plain);
    assert_eq!(create(&state, Some("pw"), None).await.unwrap(), locked);
    // Another password is another share.
    let other = create(&state, Some("other"), None).await.unwrap();
    assert_ne!(other, locked);
    assert_eq!(state.system.list_shares_for_inode(40).unwrap().len(), 3);
}

/// SD-30: shares that differ in the cheap settings never reach Argon2.
/// A lookup against many password shares of another expiry takes less
/// than one check does.
#[tokio::test]
async fn the_cheap_settings_are_compared_before_any_argon2() {
    let hash = crate::common::util::hash_password("pw");
    let started = std::time::Instant::now();
    assert!(crate::common::util::verify_password("pw", &hash));
    let one_check = started.elapsed();

    let mine: Vec<Share> = (0..50)
        .map(|i| share_row(&format!("t{i}"), Some(&hash), Some(1_000 + i)))
        .collect();
    let started = std::time::Instant::now();
    let found = find_reusable_share(&mine, |share| share.expires_at == Some(5), Some("pw")).await;
    assert!(found.is_none());
    assert!(started.elapsed() < one_check, "{:?} vs {:?}", started.elapsed(), one_check);

    // A share without a password never matches a request with one, nor
    // the other way round, and neither costs a check.
    let plain = vec![share_row("plain", None, None)];
    let started = std::time::Instant::now();
    assert!(find_reusable_share(&plain, |_| true, Some("pw")).await.is_none());
    assert_eq!(find_reusable_share(&plain, |_| true, None).await.unwrap().token, "plain");
    let locked = vec![share_row("locked", Some(&hash), None)];
    assert!(find_reusable_share(&locked, |_| true, None).await.is_none());
    assert!(started.elapsed() < one_check);
    // And the one that matches is the one found among several.
    let two = vec![
        share_row("first", Some(&crate::common::util::hash_password("nope")), None),
        share_row("second", Some(&hash), None),
    ];
    assert_eq!(find_reusable_share(&two, |_| true, Some("pw")).await.unwrap().token, "second");
}

/// A time these tests do not reach: only open shares count.
const FAR_AHEAD: u64 = 10_000_000_000;

#[tokio::test]
async fn one_user_cannot_pile_up_shares_on_one_item() {
    let state = test_state();
    seed(&state);
    for i in 0..MAX_OWN_SHARES_PER_TARGET {
        let expires = (i > 0).then_some(FAR_AHEAD + i as u64);
        state.system.create_share(share_row(&format!("t{i}"), None, expires)).unwrap();
    }
    // A request for settings that already exist is answered; one that
    // would be the 101st is not.
    assert_eq!(create(&state, None, None).await.unwrap(), "t0");
    let refused = create(&state, None, Some(7)).await.unwrap_err();
    assert_eq!(refused.status(), StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(state.system.list_shares_for_inode(40).unwrap().len(), MAX_OWN_SHARES_PER_TARGET);
}

#[tokio::test]
async fn a_users_shares_in_all_are_capped() {
    let state = test_state();
    seed(&state);
    for i in 0..MAX_SHARES_PER_USER {
        state.system.create_share(share_row(&format!("u{i}"), None, Some(FAR_AHEAD + i as u64))).unwrap();
    }
    assert_eq!(state.system.count_shares_created_by(1000).unwrap(), MAX_SHARES_PER_USER);
    assert_eq!(state.system.count_shares_created_by(2000).unwrap(), 0);
    assert_eq!(AppError::from(ensure_share_quota(&state, 1000, 0).unwrap_err()).status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(ensure_share_quota(&state, 2000, 0).is_ok());
}
