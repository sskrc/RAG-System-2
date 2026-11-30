use super::*;
use crate::api::test_support::test_state_with_pool;
use crate::common::inode::Acl;
use crate::common::metadata::ROOT_INODE;

const TOKEN: &str = "0123456789abcdef0123456789abcd77";

#[tokio::test]
async fn a_visitors_folder_rename_and_delete_are_recorded_as_the_shares() {
    let (state, pool) = test_state_with_pool();
    let shared = state
        .files.sources().native()
        .create_directory(ROOT_INODE, "shared", 1000, 1000, 0o755, Acl::default())
        .unwrap()
        .id;
    state.system.create_share(Share {
            token: TOKEN.to_string(),
            target: ShareTarget::Tree(shared),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: true,
            allow_photo_mode: false,
        })
        .unwrap();
    let made = create_public_share_directory(
        State(state.clone()),
        Path(TOKEN.to_string()),
        axum::http::HeaderMap::new(),
        Json(PublicCreateDirectoryRequest {
            parent_uuid: None,
            path: None,
            name: "made".to_string(),
            overwrite: None,
        }),
    )
    .await
    .unwrap()
    .into_response();
    assert!(made.status().is_success(), "{}", made.status());
    let renamed = rename_public_share_path(
        State(state.clone()),
        Path(TOKEN.to_string()),
        axum::http::HeaderMap::new(),
        Json(PublicRenameRequest {
            uuid: None,
            path: Some("/made".to_string()),
            new_name: "renamed".to_string(),
        }),
    )
    .await
    .unwrap()
    .into_response();
    assert!(renamed.status().is_success(), "{}", renamed.status());
    let query = std::collections::HashMap::from([("path".to_string(), "/renamed".to_string())]);
    let deleted = delete_public_share_path(
        State(state.clone()),
        Path(TOKEN.to_string()),
        Query(query),
        axum::http::HeaderMap::new(),
    )
    .await
    .unwrap()
    .into_response();
    assert!(deleted.status().is_success(), "{}", deleted.status());

    // The audit rows are written by their own thread. They are the
    // creator's, through the share, by nobody with an account.
    let mut rows = Vec::new();
    for _ in 0..100 {
        rows = state.system.get_audit_logs(50, None, Some(1000))
            .unwrap()
            .into_iter()
            .filter(|row| row.detail.as_deref().is_some_and(|detail| detail.contains(TOKEN)))
            .collect::<Vec<_>>();
        if rows.len() >= 3 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(rows.iter().all(|row| row.source == "share" && row.actor_uid.is_none()), "{rows:?}");
    let mut actions = rows.iter().map(|row| row.action.as_str()).collect::<Vec<_>>();
    actions.sort();
    assert_eq!(actions, ["delete", "mkdir", "rename"]);
    let _ = std::fs::remove_dir_all(&pool);
}
