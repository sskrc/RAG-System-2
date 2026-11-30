use super::*;
use crate::api::test_support::test_state;
use crate::common::heavy_read::{current_requester, with_requester, Requester};

const TOKEN: &str = "0123456789abcdef0123456789abcd0a";

fn seed() -> Arc<ApiState> {
    let state = test_state();
    state.system.create_share(Share {
            token: TOKEN.to_string(),
            target: ShareTarget::Tree(crate::common::metadata::ROOT_INODE),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: false,
        })
        .unwrap();
    state
}

/// The requester a handler holds after it resolved the share the path
/// named, the layer having keyed it by `spelled`.
async fn requester_after_lookup(state: &Arc<ApiState>, spelled: &str, token: &str) -> Requester {
    with_requester(Requester::from_address("192.0.2.1").in_share(spelled), async {
        let _ = load_public_share_record(state, token, None);
        current_requester()
    })
    .await
}

#[tokio::test]
async fn two_spellings_of_one_share_are_one_key_in_the_gate() {
    let state = seed();
    // "%30" is "0": axum hands the handler the second, and the layer saw
    // the first.
    let spelled = TOKEN.replace("0a", "%30a");
    assert_ne!(spelled, TOKEN);
    let plain = requester_after_lookup(&state, TOKEN, TOKEN).await;
    let escaped = requester_after_lookup(&state, &spelled, TOKEN).await;
    assert_eq!(escaped, plain);
    assert_eq!(escaped, Requester::from_address("192.0.2.1").in_share(TOKEN));
}

/// A path that names no share keeps what the layer saw: nothing counts
/// against a share that is not there, since nothing is served.
#[tokio::test]
async fn a_token_that_names_no_share_does_not_change_the_key() {
    let state = seed();
    let kept = requester_after_lookup(&state, "nothing%30here", "nothing0here").await;
    assert_eq!(kept, Requester::from_address("192.0.2.1").in_share("nothing%30here"));
}
