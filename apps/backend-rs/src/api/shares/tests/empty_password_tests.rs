use super::*;
use crate::api::test_support::{make_inode, test_state};
use crate::common::inode::FileKind;
use crate::common::metadata::ROOT_INODE;

/// PA-145: a file share created with an empty password has none, as an
/// album share does; it used to store the hash of "".
#[tokio::test]
async fn an_empty_password_is_no_password() {
    let state = test_state();
    state.metadata.save_inode(Arc::new(make_inode(40, ROOT_INODE, "doc.txt", FileKind::File, 1000))).unwrap();
    state.metadata.link_child(ROOT_INODE, "doc.txt", 40).unwrap();
    let request = CreateShareRequest {
        password: Some(String::new()),
        expires_in_seconds: None,
        allow_write: None,
        allow_photo_mode: None,
    };
    create_share(State(state.clone()), Path(40), crate::api::util::AuthUid(1000), Json(request))
        .await
        .map_err(|error| error.to_string())
        .unwrap();
    let shares = state.system.list_shares_for_inode(40).unwrap();
    assert_eq!(shares.len(), 1);
    assert!(shares[0].password_hash.is_none());
}
