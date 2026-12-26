use super::*;
use crate::api::test_support::{make_inode, seed_photo_asset, test_state};
use crate::common::inode::FileKind;
use crate::common::metadata::ROOT_INODE;

fn visitor(state: &Arc<ApiState>, token: &str) -> crate::api::photos::PhotoAccess {
    crate::api::photos::PhotoAccess::share_for_test(state, token, &axum::http::HeaderMap::new()).unwrap()
}

/// security-review-fixes-2026-10-06.md SR-21: a shared folder's search is held
/// to the folder in SQL. A filter the visitor chooses (a place, a folder
/// above the share) neither finds nor counts the creator's photos
/// outside it, nor anyone else's.
#[tokio::test]
async fn a_shared_folders_search_counts_only_the_folder() {
    let state = test_state();
    state.metadata.save_inode(Arc::new(make_inode(30, ROOT_INODE, "trips", FileKind::Directory, 1000))).unwrap();
    state.metadata.link_child(ROOT_INODE, "trips", 30).unwrap();
    seed_photo_asset(&state, 31, "beach.jpg", "image", Some("病院"));
    state.metadata.unlink_child(ROOT_INODE, "beach.jpg").unwrap();
    state.metadata.link_child(30, "beach.jpg", 31).unwrap();
    for ino in 40..60u64 {
        seed_photo_asset(&state, ino, &format!("private-{ino}.jpg"), "image", Some("病院"));
    }
    state.system.create_share(Share {
            token: "tok".into(),
            target: ShareTarget::Tree(30),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: true,
        })
        .unwrap();
    let search = |body: serde_json::Value| {
        let state = state.clone();
        async move {
            let response = crate::api::photos::search_unified::search_photos(
                visitor(&state, "tok"),
                State(state.clone()),
                Query(Default::default()),
                Json(serde_json::from_value(body).unwrap()),
            )
            .await
            .unwrap()
            .into_response();
            let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            serde_json::from_slice::<serde_json::Value>(&body).unwrap()
        }
    };

    let page = search(serde_json::json!({"places": ["病院"], "limit": 5})).await;
    assert_eq!(page["assets"].as_array().unwrap().len(), 1, "{page}");
    assert_eq!(page["assets"][0]["id"], 31);
    assert_eq!((page["next_offset"].as_i64(), page["has_more"].as_bool()), (Some(1), Some(false)));
    let page = search(serde_json::json!({"places": ["病院"], "dir_prefixes": ["/"], "limit": 5})).await;
    assert_eq!(page["next_offset"], 1, "{page}");
    let page = search(serde_json::json!({"dir_prefixes": ["/private-41.jpg"], "limit": 5})).await;
    assert_eq!((page["assets"].as_array().map(Vec::len), page["next_offset"].as_i64()), (Some(0), Some(0)), "{page}");
}

/// AR-67: a name in the query is a chip in a shared gallery as it is in
/// the owner's — not a filter ANDed on. Both find the same photos for the
/// same words, and both name the person.
#[tokio::test]
async fn a_name_in_a_shared_search_finds_what_the_owners_search_finds() {
    let state = test_state();
    seed_photo_asset(&state, 31, "佐藤と海.jpg", "image", None);
    seed_photo_asset(&state, 32, "佐藤の家.jpg", "image", None);
    let face = state.photo_store.seed_face_for_tests(31, "face_sato");
    let sato = state
        .photo_store
        .create_person("佐藤".to_string(), Vec::new(), vec![face])
        .unwrap();
    state.system.create_share(Share {
            token: "tok".into(),
            target: ShareTarget::Tree(ROOT_INODE),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: true,
        })
        .unwrap();
    let body = serde_json::json!({"query": "佐藤", "limit": 10});
    let ids = |page: &serde_json::Value| {
        let mut ids: Vec<i64> = page["assets"]
            .as_array()
            .unwrap()
            .iter()
            .map(|asset| asset["id"].as_i64().unwrap())
            .collect();
        ids.sort_unstable();
        ids
    };
    let shared = crate::api::photos::search_unified::search_photos(
        visitor(&state, "tok"),
        State(state.clone()),
        Query(Default::default()),
        Json(serde_json::from_value(body.clone()).unwrap()),
    )
    .await
    .unwrap()
    .into_response();
    let shared: serde_json::Value =
        serde_json::from_slice(&axum::body::to_bytes(shared.into_body(), usize::MAX).await.unwrap()).unwrap();
    let owner = crate::api::photos::search_unified::search_photos(
        crate::api::photos::PhotoAccess::owner_for_test(1000),
        State(state.clone()),
        Query(Default::default()),
        Json(serde_json::from_value(body).unwrap()),
    )
    .await
    .unwrap()
    .into_response();
    let owner: serde_json::Value =
        serde_json::from_slice(&axum::body::to_bytes(owner.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(ids(&shared), ids(&owner), "shared {shared} owner {owner}");
    assert_eq!(ids(&shared), vec![31, 32], "{shared}");
    assert_eq!(shared["resolved_people"][0]["id"], sato.id);
    // How many each retriever found is over the creator's index: theirs to
    // read, not the visitor's (project-review-fixes-2026-12-26.md).
    assert!(owner["search_meta"]["retrievers"]["lexical"].is_u64(), "{owner}");
    assert_eq!(shared["search_meta"]["retrievers"], serde_json::json!({}), "{shared}");
}

/// architecture-review-photo-search-entry-2026-10-18.md: a typed name is
/// offered from the scope's people. The owner is offered their person
/// on a photo outside the shared folder; the share's visitor, searching
/// the same words, is not.
#[tokio::test]
async fn a_typed_name_is_offered_from_the_scopes_people() {
    let state = test_state();
    state.metadata.save_inode(Arc::new(make_inode(30, ROOT_INODE, "trips", FileKind::Directory, 1000))).unwrap();
    state.metadata.link_child(ROOT_INODE, "trips", 30).unwrap();
    seed_photo_asset(&state, 31, "beach.jpg", "image", None);
    state.metadata.unlink_child(ROOT_INODE, "beach.jpg").unwrap();
    state.metadata.link_child(30, "beach.jpg", 31).unwrap();
    seed_photo_asset(&state, 41, "home.jpg", "image", None);
    let inside = state.photo_store.seed_face_for_tests(31, "face_inside");
    let outside = state.photo_store.seed_face_for_tests(41, "face_outside");
    let hanako = state.photo_store.create_person("佐藤 花子".to_string(), Vec::new(), vec![inside]).unwrap();
    let jiro = state.photo_store.create_person("佐藤 次郎".to_string(), Vec::new(), vec![outside]).unwrap();
    state.system.create_share(Share {
            token: "tok".into(),
            target: ShareTarget::Tree(30),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: true,
        })
        .unwrap();
    let offered = |access: crate::api::photos::PhotoAccess, query: &str| {
        let state = state.clone();
        let body = serde_json::json!({"query": query, "limit": 5});
        async move {
            let response = crate::api::photos::search_unified::search_photos(
                access,
                State(state),
                Query(Default::default()),
                Json(serde_json::from_value(body).unwrap()),
            )
            .await
            .unwrap()
            .into_response();
            let page: serde_json::Value =
                serde_json::from_slice(&axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
            page["resolved_people"].as_array().unwrap().iter().map(|person| person["id"].as_i64().unwrap()).collect::<Vec<_>>()
        }
    };
    let owner = || crate::api::photos::PhotoAccess::owner_for_test(1000);
    assert_eq!(offered(owner(), "次郎").await, vec![jiro.id]);
    assert!(offered(visitor(&state, "tok"), "次郎").await.is_empty(), "not the share's");
    assert_eq!(offered(owner(), "佐藤").await, vec![jiro.id, hanako.id], "by name: 次 before 花");
    assert_eq!(offered(visitor(&state, "tok"), "佐藤").await, vec![hanako.id]);
}

/// AR-24: a shared gallery has the places of the photos it shows — and
/// only of those — addressed through the share. Its map picker asked for
/// this and got a 404.
#[tokio::test]
async fn a_shared_folder_has_the_places_of_its_own_photos() {
    let state = test_state();
    state.metadata.save_inode(Arc::new(make_inode(30, ROOT_INODE, "trips", FileKind::Directory, 1000))).unwrap();
    state.metadata.link_child(ROOT_INODE, "trips", 30).unwrap();
    seed_photo_asset(&state, 31, "beach.jpg", "image", Some("海"));
    state.metadata.unlink_child(ROOT_INODE, "beach.jpg").unwrap();
    state.metadata.link_child(30, "beach.jpg", 31).unwrap();
    seed_photo_asset(&state, 41, "private.jpg", "image", Some("山"));
    state.system.create_share(Share {
            token: "tok".into(),
            target: ShareTarget::Tree(30),
            password_hash: None,
            expires_at: None,
            created_at: 0,
            created_by: 1000,
            allow_write: false,
            allow_photo_mode: true,
        })
        .unwrap();
    let response = crate::api::photos::places::list_place_options(visitor(&state, "tok"), State(state.clone()))
    .await
    .unwrap()
    .into_response();
    assert_eq!(response.status(), StatusCode::OK);
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let places: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let labels: Vec<&str> = places["places"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|place| place["label"].as_str())
        .collect();
    assert_eq!(labels, ["海"], "{places}");
    let cover = places["places"][0]["cover"]["thumbnail_url"].as_str().unwrap();
    assert!(cover.starts_with("/api/v1/public/shares/tok/"), "{cover}");
}
