use super::*;
use crate::api::test_support::{make_inode, seed_photo_asset, test_state};
use crate::common::inode::FileKind;
use crate::common::metadata::ROOT_INODE;

/// A tree the visitor sees only the part of:
/// /alice/secret-project/trip/beach.jpg and .../trip/sub/deep.jpg, shared
/// from `trip`. They see `/beach.jpg` and `/sub/deep.jpg`.
fn seeded() -> Arc<ApiState> {
    let state = test_state();
    let dirs = [(10u64, ROOT_INODE, "alice"), (11, 10, "secret-project"), (12, 11, "trip"), (13, 12, "sub")];
    for (ino, parent, name) in dirs {
        state.metadata.save_inode(Arc::new(make_inode(ino, parent, name, FileKind::Directory, 1000))).unwrap();
        state.metadata.link_child(parent, name, ino).unwrap();
    }
    for (ino, name, parent) in [(21u64, "beach.jpg", 12u64), (22, "deep.jpg", 13)] {
        seed_photo_asset(&state, ino, name, "image", None);
        state.metadata.unlink_child(ROOT_INODE, name).unwrap();
        state.metadata.link_child(parent, name, ino).unwrap();
        // A move re-indexes the photo, as the event worker does.
        let text = state.photo_store.search_text_for_asset(ino as i64).unwrap().unwrap();
        state.photo_store.update_search_text(ino as i64, &text).unwrap();
    }
    let album = state.photo_store.create_album(1000, "mine".into(), None).unwrap();
    state.photo_store.add_album_items(album.id, 1000, &[21, 22]).unwrap();
    for (token, target) in [("tok", ShareTarget::Tree(12)), ("album", ShareTarget::Album(album.id))] {
        state.system.create_share(Share {
                token: token.into(),
                target,
                password_hash: None,
                expires_at: None,
                created_at: 0,
                created_by: 1000,
                allow_write: false,
                allow_photo_mode: true,
            })
            .unwrap();
    }
    state
}

async fn body_json(response: axum::response::Response) -> serde_json::Value {
    let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
    serde_json::from_slice(&body).unwrap()
}

/// The ids a visitor's search with this body returns.
async fn searched(state: &Arc<ApiState>, token: &str, body: serde_json::Value) -> Vec<i64> {
    let visitor = crate::api::photos::PhotoAccess::share_for_test(state, token, &axum::http::HeaderMap::new()).unwrap();
    let response = crate::api::photos::search_unified::search_photos(
        visitor,
        State(state.clone()),
        Query(Default::default()),
        Json(serde_json::from_value(body).unwrap()),
    )
    .await
    .unwrap()
    .into_response();
    let mut ids: Vec<i64> = body_json(response).await["assets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|asset| asset["id"].as_i64().unwrap())
        .collect();
    ids.sort_unstable();
    ids
}

/// SE-55: a visitor's search with a query too long to search is a 400,
/// before the share's gate is built; a short one still answers.
#[tokio::test]
async fn a_visitors_search_refuses_a_query_past_the_limits() {
    let state = seeded();
    for query in ["a".repeat(513), "x".repeat(200_000)] {
        let visitor =
            crate::api::photos::PhotoAccess::share_for_test(&state, "tok", &axum::http::HeaderMap::new()).unwrap();
        let refused = crate::api::photos::search_unified::search_photos(
            visitor,
            State(state.clone()),
            Query(Default::default()),
            Json(serde_json::from_value(serde_json::json!({ "query": query })).unwrap()),
        )
        .await;
        assert_eq!(refused.err().map(|error| error.status()), Some(StatusCode::BAD_REQUEST));
    }
    assert_eq!(searched(&state, "tok", serde_json::json!({})).await, vec![21, 22]);
}

/// SE-5: words, places and folders are matched against the path the
/// response shows, so one naming a folder above the share finds nothing,
/// whatever its case. An album's photos show their file name alone, so no
/// folder name matches, and a folder filter has nothing to name.
#[tokio::test]
async fn a_shared_searchs_filters_do_not_see_the_folders_above_the_share() {
    let state = seeded();
    for hidden in ["secret-project", "alice", "trip"] {
        assert!(searched(&state, "tok", serde_json::json!({"places": [hidden]})).await.is_empty());
        assert!(searched(&state, "album", serde_json::json!({"places": [hidden]})).await.is_empty());
    }
    for hidden in [
        "/alice",
        "/alice/secret-project",
        "/alice/secret-project/trip",
        "/alice/secret-project/trip/sub",
        "/../trip/sub",
        "/sub/../../trip",
        "/other",
    ] {
        assert!(searched(&state, "tok", serde_json::json!({"dir_prefixes": [hidden]})).await.is_empty(), "{hidden}");
    }
    assert_eq!(searched(&state, "tok", serde_json::json!({"dir_prefixes": ["/"]})).await, vec![21, 22]);
    // Words reach the lexical index, which holds the folders above each
    // photo (the vector retrievers have no index here to answer).
    for hidden in ["secret-project", "SECRET-PROJECT"] {
        assert!(searched(&state, "tok", serde_json::json!({"query": hidden})).await.is_empty(), "{hidden}");
    }
    assert_eq!(searched(&state, "tok", serde_json::json!({"query": "beach"})).await, vec![21]);
    assert_eq!(searched(&state, "tok", serde_json::json!({"places": ["sub"]})).await, vec![22]);
    assert_eq!(searched(&state, "tok", serde_json::json!({"dir_prefixes": ["/sub"]})).await, vec![22]);
    assert_eq!(searched(&state, "album", serde_json::json!({"dir_prefixes": ["/alice"]})).await, vec![21, 22]);
}

/// The lexical index holds the two folders above each photo, so a word
/// naming one found the share's photos. Judged on what the visitor sees.
#[tokio::test]
async fn the_lexical_index_is_judged_on_what_the_visitor_sees() {
    let state = seeded();
    let store = &state.photo_store;
    let below = PathMatch::BelowRoot("/alice/secret-project/trip".to_string());
    // The owner's search still finds a photo by the folders above it
    // (the two above the file).
    assert_eq!(store.search_fts_seen_as("secret-project", 300, None, &PathMatch::Absolute).unwrap(), vec![21]);
    for hidden in ["secret-project", "secret project", "SECRET-PROJECT", "trip"] {
        assert!(store.search_fts_seen_as(hidden, 300, None, &below).unwrap().is_empty(), "{hidden}");
        assert!(store.search_fts_seen_as(hidden, 300, None, &PathMatch::Hidden).unwrap().is_empty(), "{hidden}");
    }
    assert_eq!(store.search_fts_seen_as("beach", 300, None, &below).unwrap(), vec![21]);
    assert_eq!(store.search_fts_seen_as("sub", 300, None, &below).unwrap(), vec![22]);
    assert!(store.search_fts_seen_as("sub", 300, None, &PathMatch::Hidden).unwrap().is_empty());
    assert_eq!(store.search_fts_seen_as("deep", 300, None, &PathMatch::Hidden).unwrap(), vec![22]);
    // Words ANDed: one visible and one hidden does not match.
    assert!(store.search_fts_seen_as("beach alice", 300, None, &below).unwrap().is_empty());
}

/// A word that is only a hidden folder name must not use up the cut: of
/// more photos than the cut, the ones that match what is visible are
/// still found.
#[tokio::test]
async fn hidden_matches_do_not_crowd_out_visible_ones() {
    let state = seeded();
    let store = &state.photo_store;
    seed_trip_crowd(&state);
    let page = store.search_fts("trip", 3, None).unwrap();
    assert!(page.iter().all(|ino| !(50..53).contains(ino)), "the cut is full of hidden matches: {page:?}");

    let below = PathMatch::BelowRoot("/alice/secret-project/trip".to_string());
    let mut found = store.search_fts_seen_as("trip", 3, None, &below).unwrap();
    found.sort_unstable();
    assert_eq!(found, vec![50, 51, 52]);
}

/// 12 photos that hold the share's own folder name only in their path,
/// ranked first, and 3 that hold it in a caption
/// (security-review-2026-10-12.md SE-5): a word the visitor sees only on
/// the latter.
fn seed_trip_crowd(state: &Arc<ApiState>) {
    let store = &state.photo_store;
    let into_trip = |ino: u64| {
        let name = format!("p{ino}.jpg");
        seed_photo_asset(state, ino, &name, "image", None);
        state.metadata.unlink_child(ROOT_INODE, &name).unwrap();
        state.metadata.link_child(12, &name, ino).unwrap();
        store.search_text_for_asset(ino as i64).unwrap().unwrap()
    };
    // `trip` is the share's own folder: it matches these only through
    // the path, and their short documents rank first.
    for ino in 30..42u64 {
        let text = into_trip(ino);
        store.update_search_text(ino as i64, &text).unwrap();
    }
    // These have it in a caption, among other words.
    let filler = (0..40).map(|n| format!("filler{n}")).collect::<Vec<_>>().join(" ");
    for ino in 50..53u64 {
        into_trip(ino);
        let caption = crate::stores::media_metadata::ImageCaptionRecord {
            caption_text: format!("{filler} trip"),
            caption_model: "m".into(),
            caption_provider: "p".into(),
            keywords: Vec::new(),
        };
        state
            .media_metadata_store
            .upsert_image_caption(
                &format!("uuid-{ino}"),
                &caption,
                crate::stores::media_metadata::ContentFingerprint::of(
                    &state.metadata.get_inode(ino).unwrap().unwrap(),
                ),
            )
            .unwrap();
        let text = store.search_text_for_asset(ino as i64).unwrap().unwrap();
        store.update_search_text(ino as i64, &text).unwrap();
    }
}

/// 46d (SE-5): of the photos a visitor's word matches, the best are taken
/// from the documents the visitor sees. The stored index counts the
/// folders above each photo, so a photo in a folder of the word's name
/// ranked ahead of one that has the word as plainly in what is shown.
#[tokio::test]
async fn the_visitors_ranking_does_not_count_hidden_folder_names() {
    let state = seeded();
    let store = &state.photo_store;
    // 61 sits in a folder of a different name, 62 in `sunset`; both hold the
    // word in a caption of the same length, and the file names are as long.
    for (ino, parent, name) in [(70u64, ROOT_INODE, "misc"), (71, ROOT_INODE, "sunset")] {
        state.metadata.save_inode(Arc::new(make_inode(ino, parent, name, FileKind::Directory, 1000))).unwrap();
        state.metadata.link_child(parent, name, ino).unwrap();
    }
    for (ino, folder) in [(61u64, 70u64), (62, 71)] {
        let name = format!("IMG_00{ino}.jpg");
        seed_photo_asset(&state, ino, &name, "image", None);
        state.metadata.unlink_child(ROOT_INODE, &name).unwrap();
        state.metadata.link_child(folder, &name, ino).unwrap();
        let caption = crate::stores::media_metadata::ImageCaptionRecord {
            caption_text: "a quiet sunset".into(),
            caption_model: "m".into(),
            caption_provider: "p".into(),
            keywords: Vec::new(),
        };
        state
            .media_metadata_store
            .upsert_image_caption(
                &format!("uuid-{ino}"),
                &caption,
                crate::stores::media_metadata::ContentFingerprint::of(&state.metadata.get_inode(ino).unwrap().unwrap()),
            )
            .unwrap();
        let text = store.search_text_for_asset(ino as i64).unwrap().unwrap();
        store.update_search_text(ino as i64, &text).unwrap();
    }
    // The stored index puts 62 first, the folder naming the word as well.
    assert_eq!(store.search_fts("sunset", 1, None).unwrap(), vec![62]);
    // The visitor sees two equal documents: the order is the id's, in whichever
    // size of cut.
    for limit in [1, 2, 300] {
        let found = store.search_fts_seen_as("sunset", limit, None, &PathMatch::Hidden).unwrap();
        assert_eq!(found, vec![61, 62][..(limit as usize).min(2)], "limit {limit}");
    }
}

/// The scan stops at its bound: a visitor's word that only the hidden
/// folder name matches, ahead of a visible match, cannot make it read
/// the whole share. Within the bound the visible photos are found; a
/// bound that cuts the scan short loses them (the search degrades).
#[tokio::test]
async fn the_visible_scan_stops_at_its_bound() {
    let state = seeded();
    let store = &state.photo_store;
    seed_trip_crowd(&state);
    let below = PathMatch::BelowRoot("/alice/secret-project/trip".to_string());
    // 12 hidden-only hits come first (and 2 from the seeded photos'
    // folder, which `trip` also names): 14 ahead of the visible three.
    let mut within = store.search_fts_seen_as_within("trip", 3, None, &below, 100).unwrap();
    within.sort_unstable();
    assert_eq!(within, vec![50, 51, 52]);
    assert!(store.search_fts_seen_as_within("trip", 3, None, &below, 6).unwrap().is_empty());
    // Never past the bound, whatever the page size.
    assert!(store.search_fts_seen_as_within("trip", 3, None, &below, 14).unwrap().is_empty());
    assert!(store.search_fts_seen_as_within("trip", 300, None, &below, 4).unwrap().is_empty());
}

#[test]
fn the_visible_path_is_the_same_in_rust_and_in_sql() {
    let below = PathMatch::BelowRoot("/アリス/旅".to_string());
    assert_eq!(below.visible_path("/アリス/旅/海/a.jpg", "a.jpg"), "海/a.jpg");
    assert_eq!(below.visible_path("/アリス/旅/a.jpg", "a.jpg"), "a.jpg");
    // Named elsewhere (a hard link): the file name alone.
    assert_eq!(below.visible_path("/other/旅/a.jpg", "a.jpg"), "a.jpg");
    assert_eq!(below.visible_path("/アリス/旅", "旅"), "旅");
    assert_eq!(PathMatch::BelowRoot("/".to_string()).visible_path("/x/a.jpg", "a.jpg"), "x/a.jpg");
    assert_eq!(PathMatch::Hidden.visible_path("/x/a.jpg", "a.jpg"), "a.jpg");

    let conn = rusqlite::Connection::open_in_memory().unwrap();
    for (path_match, virtual_path, filename) in [
        (below.clone(), "/アリス/旅/海/a.jpg", "a.jpg"),
        (below.clone(), "/アリス/旅/a.jpg", "a.jpg"),
        (below.clone(), "/other/旅/a.jpg", "a.jpg"),
        (below.clone(), "/アリス/旅", "旅"),
        (below.clone(), "/アリス/旅行/b.jpg", "b.jpg"),
        (PathMatch::BelowRoot("/".to_string()), "/x/a.jpg", "a.jpg"),
        (PathMatch::BelowRoot("/it's".to_string()), "/it's/a.jpg", "a.jpg"),
        (PathMatch::Hidden, "/x/a.jpg", "a.jpg"),
        (PathMatch::Absolute, "/x/a.jpg", "a.jpg"),
    ] {
        let (expression, bound) = path_match.sql_expression();
        // The expression's placeholders come first in the text.
        let sql = format!("SELECT {expression} FROM (SELECT ? AS virtual_path, ? AS filename)");
        let mut values: Vec<Box<dyn rusqlite::ToSql>> = bound;
        values.push(Box::new(virtual_path.to_string()));
        values.push(Box::new(filename.to_string()));
        let from_sql: String = conn
            .query_row(&sql, rusqlite::params_from_iter(values.iter().map(|v| &**v)), |row| row.get(0))
            .unwrap();
        assert_eq!(from_sql, path_match.visible_path(virtual_path, filename), "{path_match:?} {virtual_path}");
    }
}
