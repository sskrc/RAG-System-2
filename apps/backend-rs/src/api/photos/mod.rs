use crate::api::error::AppError;
use crate::common::event::{FsEvent, PhotoEvent};
use crate::common::inode::FileKind;
use crate::services::photo_derivatives::*;
use crate::services::photo_visibility::*;
use crate::search::photos::SearchPhotosRequest;
use crate::stores::photo_store::{
    GroupsToLeave, CatalogScope, PhotoAlbum, PhotoAsset, PhotoAssetFace,
    PhotoGeocodeMetadata,
    PhotoPerson, PhotoSimilarityGroup,
};
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, StatusCode},
    response::{
        sse::{Event, Sse},
        IntoResponse,
    },
    Json,
};
use futures::stream::Stream;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::convert::Infallible;
use std::path::Path as FsPath;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::fs::File;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;
use tokio_util::io::ReaderStream;


pub mod access;
pub use access::PhotoAccess;
pub mod assets;
pub mod preview;
pub mod people;
pub mod faces;
pub mod albums;
pub mod places;
pub mod events;
pub mod settings;
pub mod search_unified;
pub mod visibility;

pub use assets::*;
pub use preview::*;
pub use people::*;
pub use faces::*;
pub use albums::*;
pub use places::*;
pub use events::*;
pub use settings::*;
pub(crate) use visibility::*;

/// A page of a list: how many, from where.
#[derive(Debug, Deserialize)]
pub struct PageQuery {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}
#[derive(Debug, Deserialize)]
pub struct ListCameraOptionsQuery {
    pub q: Option<String>,
}
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PhotoAssetResponse {
    #[serde(flatten)]
    pub asset: PhotoAsset,
    pub thumbnail_url: String,
    pub content_url: String,
    pub preview_url: String,
    pub high_quality_url: Option<String>,
    /// For a video found by its picture: the moment that matched. Absent for
    /// a still, and absent when the match came from text rather than from the
    /// image vectors, because only those carry a timestamp.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub match_frame_ms: Option<i64>,
}
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct PhotoAssetDetailResponse {
    pub asset: PhotoAssetResponse,
    pub faces: Vec<PhotoAssetFace>,
}
#[derive(Debug, Serialize)]
pub struct PhotoCameraOptionResponse {
    pub key: String,
    pub label: String,
    pub search_text: String,
    pub asset_count: i64,
}
#[derive(Debug, Serialize)]
pub struct PhotoPlaceOptionResponse<C = PhotoAssetResponse> {
    pub key: String,
    /// The place's name: the one the place filter (`places`) matches.
    pub label: String,
    pub asset_count: i64,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    /// The newest photo of the place, addressed the way the caller reads
    /// assets: the owner's API, or a share's public one.
    pub cover: Option<C>,
}
#[derive(Debug, Serialize)]
pub struct PhotoGeoAssetResponse {
    pub id: i64,
    pub lat: f64,
    pub lon: f64,
    pub media_type: String,
    pub captured_at: Option<String>,
    pub place_label: Option<String>,
    pub thumbnail_url: String,
}
#[derive(Debug, Serialize)]
pub struct PhotoPlacesResponse<C = PhotoAssetResponse> {
    pub places: Vec<PhotoPlaceOptionResponse<C>>,
    pub geo_assets: Vec<PhotoGeoAssetResponse>,
    pub geo_asset_total: i64,
    // GPS coordinates still waiting on background reverse geocoding; the
    // client can refetch until this drops to zero.
    pub pending_geocode: i64,
}
#[derive(Debug, Serialize)]
pub struct PhotoSearchResponse {
    pub assets: Vec<PhotoAssetResponse>,
    pub resolved_people: Vec<PhotoPerson>,
    // DB offset consumed to build this page; pass back as `offset` to page.
    pub next_offset: i64,
    pub has_more: bool,
}
#[derive(Debug, Serialize)]
pub struct PhotoSummaryResponse {
    pub asset_count: usize,
    /// Whether similar photos are grouped; the gallery shows its "similar"
    /// tab only then (AR-73).
    pub similarity_enabled: bool,
    /// Assets with an image vector not yet in the search index. Admins only:
    /// it counts the whole library, not what the viewer can see.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clip_pending: Option<i64>,
}
#[derive(Debug, Serialize)]
pub struct PhotoAlbumResponse {
    #[serde(flatten)]
    pub album: PhotoAlbum,
    pub cover_asset: Option<PhotoAssetResponse>,
}
#[derive(Debug, Serialize)]
pub struct PhotoAlbumListResponse {
    pub albums: Vec<PhotoAlbumResponse>,
    pub next_offset: i64,
    pub has_more: bool,
}
#[derive(Debug, Serialize)]
pub struct PhotoAlbumDetailResponse {
    pub album: PhotoAlbumResponse,
    pub assets: Vec<PhotoAssetResponse>,
    pub next_offset: i64,
    pub has_more: bool,
}
#[derive(Debug, Serialize)]
pub struct PhotoAlbumItemsMutationResponse {
    pub album: PhotoAlbumResponse,
    pub changed_count: usize,
}
#[derive(Debug, Deserialize)]
pub struct PhotoAlbumListQuery {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}
#[derive(Debug, Deserialize)]
pub struct CreatePhotoAlbumRequest {
    pub title: String,
    pub description: Option<String>,
}
#[derive(Debug, Deserialize)]
pub struct PatchPhotoAlbumRequest {
    pub title: Option<String>,
    pub description: Option<String>,
}
#[derive(Debug, Deserialize)]
pub struct PhotoAlbumItemsRequest {
    #[serde(default)]
    pub asset_ids: Vec<i64>,
}
#[derive(Debug, Deserialize)]
pub struct SetPhotoAlbumCoverRequest {
    pub asset_id: Option<i64>,
}
#[derive(Debug, Serialize)]
pub struct PhotoSimilarityItemResponse {
    pub asset: PhotoAssetResponse,
    pub score: Option<f64>,
    pub rank: Option<i64>,
}
#[derive(Debug, Serialize)]
pub struct PhotoSimilarityGroupResponse {
    pub id: i64,
    pub group_key: String,
    pub reason: String,
    pub time_window_seconds: Option<i64>,
    pub representative_asset_id: Option<i64>,
    pub score: Option<f64>,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub items: Vec<PhotoSimilarityItemResponse>,
}
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
// A field the client may leave out is optional (`Option`, `#[serde(default)]`).
#[cfg_attr(test, ts(optional_fields))]
pub struct CreatePersonRequest {
    pub display_name: String,
    #[serde(default)]

    #[cfg_attr(test, ts(as = "Option<bool>", optional))]

    pub is_unnamed: bool,
    #[serde(default)]

    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]

    pub aliases: Vec<String>,
    #[serde(default)]

    #[cfg_attr(test, ts(as = "Option<Vec<i64>>", optional))]

    pub cluster_ids: Vec<i64>,
}
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
// A field the client may leave out is optional (`Option`, `#[serde(default)]`).
#[cfg_attr(test, ts(optional_fields))]
pub struct PatchPersonRequest {
    pub display_name: Option<String>,
    pub aliases: Option<Vec<String>>,
    pub primary_cluster_id: Option<i64>,
    pub cluster_ids: Option<Vec<i64>>,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
// A field the client may leave out is optional (`Option`, `#[serde(default)]`).
#[cfg_attr(test, ts(optional_fields))]
pub struct CreatePersonGroupRequest {
    pub name: String,
    pub description: Option<String>,
    #[serde(default)]

    #[cfg_attr(test, ts(as = "Option<Vec<i64>>", optional))]

    pub parent_group_ids: Vec<i64>,
    #[serde(default)]

    #[cfg_attr(test, ts(as = "Option<Vec<i64>>", optional))]

    pub members: Vec<i64>,
    #[serde(default)]

    #[cfg_attr(test, ts(as = "Option<bool>", optional))]

    pub exclusive_members: bool,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
// A field the client may leave out is optional (`Option`, `#[serde(default)]`).
#[cfg_attr(test, ts(optional_fields))]
pub struct PatchPersonGroupRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub parent_group_ids: Option<Vec<i64>>,
    pub members: Option<Vec<i64>>,
    #[serde(default)]

    #[cfg_attr(test, ts(as = "Option<bool>", optional))]

    pub exclusive_members: bool,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg_attr(test, derive(ts_rs::TS))]
// A field the client may leave out is optional (`Option`, `#[serde(default)]`).
#[cfg_attr(test, ts(optional_fields))]
pub struct MovePeopleToPersonGroupRequest {
    #[serde(default)]

    #[cfg_attr(test, ts(as = "Option<Vec<i64>>", optional))]

    pub person_ids: Vec<i64>,
}
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
// A field the client may leave out is optional (`Option`, `#[serde(default)]`).
#[cfg_attr(test, ts(optional_fields))]
pub struct MergePersonRequest {
    pub target_person_id: i64,
}
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
// A field the client may leave out is optional (`Option`, `#[serde(default)]`).
#[cfg_attr(test, ts(optional_fields))]
pub struct AssignClusterRequest {
    pub person_id: i64,
    /// Make it the person's primary cluster (the one that shows them).
    #[serde(default)]

    #[cfg_attr(test, ts(as = "Option<bool>", optional))]

    pub primary: bool,
}
#[derive(Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
// A field the client may leave out is optional (`Option`, `#[serde(default)]`).
#[cfg_attr(test, ts(optional_fields))]
pub struct FaceMoveRequest {
    pub target_cluster_id: Option<i64>,
}
#[derive(Debug, Deserialize)]
pub struct SimilarityQuery {
    pub status: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

/// A page of face clusters. `next_offset` counts rows read, not clusters
/// returned: the ones the caller cannot see are skipped (PA-59).
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FaceClusterPage<T> {
    pub clusters: Vec<T>,
    pub next_offset: i64,
    pub has_more: bool,
}

/// A page of similarity groups, like [`FaceClusterPage`].
#[derive(Debug, Serialize)]
pub struct SimilarityGroupPage<T> {
    pub groups: Vec<T>,
    pub next_offset: i64,
    pub has_more: bool,
    /// False while similar-photo grouping is turned off: the list is then
    /// empty (the groups made before are kept, for when it is on again).
    pub enabled: bool,
}

impl<T> SimilarityGroupPage<T> {
    /// The page while grouping is off (AR-73).
    pub fn disabled() -> Self {
        Self {
            groups: Vec::new(),
            next_offset: 0,
            has_more: false,
            enabled: false,
        }
    }
}

/// One page of a list whose rows are kept or dropped only after the query
/// (they are checked for visibility): read `page_size` rows at a time from
/// `start` until `page_size` are kept or the rows run out, and report where
/// the next page starts, in rows read. The scheme `search_assets` uses. The
/// clusters and similarity groups used to cut the page in SQL and filter it
/// afterwards, so a short page read as the end and there was no next one
/// (PA-59). `fetch(offset, limit)` must return `limit` rows while that many
/// remain; `keep` answers for a whole batch, in order, so it can decide it in
/// one query.
///
/// The offsets count the rows `fetch` returned, so `fetch` must already
/// leave out what the caller may not see (an `AssetGate` in SQL): a row
/// `keep` drops is counted, and the count of someone else's rows behind a
/// filter was the leak (security-review-fixes-2026-10-06.md SR-21). `keep` stays
/// the authority, for what changed between the two.
pub(crate) fn fill_page<T, U>(
    start: i64,
    page_size: i64,
    mut fetch: impl FnMut(i64, i64) -> Result<Vec<T>, Box<dyn std::error::Error + Send + Sync>>,
    mut keep: impl FnMut(Vec<T>) -> Vec<Option<U>>,
) -> Result<(Vec<U>, i64, bool), Box<dyn std::error::Error + Send + Sync>> {
    const MAX_SCAN_ROWS: i64 = 5_000;
    let page_size = page_size.max(1);
    let mut next_offset = start.max(0);
    let mut scanned = 0;
    let mut kept = Vec::new();
    loop {
        let batch = fetch(next_offset, page_size)?;
        let batch_len = batch.len() as i64;
        for (index, item) in keep(batch).into_iter().enumerate() {
            let Some(item) = item else { continue };
            kept.push(item);
            if kept.len() as i64 >= page_size {
                let consumed = index as i64 + 1;
                let has_more = consumed < batch_len || batch_len >= page_size;
                return Ok((kept, next_offset + consumed, has_more));
            }
        }
        next_offset += batch_len;
        scanned += batch_len;
        if batch_len < page_size {
            return Ok((kept, next_offset, false));
        }
        if scanned >= MAX_SCAN_ROWS {
            // Bound one request; the caller resumes from `next_offset`.
            return Ok((kept, next_offset, true));
        }
    }
}
#[derive(Debug, Clone, Deserialize)]
pub struct PhotoEventsQuery {
    pub tab: Option<String>,
    pub media_type: Option<String>,
    pub dir_prefix: Option<String>,
    pub dir_prefixes: Option<String>,
    pub person_id: Option<i64>,
    pub cluster_id: Option<i64>,
    /// Set by the server, never by the client (a public share's root): every
    /// path-bearing event must fall under it, whatever the prefixes say.
    #[serde(skip)]
    pub scope_root: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct PhotoIndexDirectorySetting {
    pub path: String,
    pub parent_path: Option<String>,
    pub name: String,
    pub depth: usize,
    pub asset_count: usize,
    pub enabled: bool,
}
#[derive(Debug, Serialize)]
pub struct PhotoIndexExtensionSetting {
    pub extension: String,
    pub media_type: String,
    pub asset_count: usize,
    pub enabled: bool,
}
#[derive(Debug, Serialize)]
pub struct PhotoIndexSettingsResponse {
    pub mode: String,
    pub directories: Vec<PhotoIndexDirectorySetting>,
    pub extensions: Vec<PhotoIndexExtensionSetting>,
}
#[derive(Debug, Deserialize)]
pub struct PhotoIndexDirectoryRuleRequest {
    pub path: String,
    pub enabled: bool,
}
#[derive(Debug, Deserialize)]
pub struct PhotoIndexExtensionRuleRequest {
    pub extension: String,
    pub enabled: bool,
}
#[derive(Debug, Deserialize)]
pub struct PatchPhotoIndexSettingsRequest {
    pub mode: Option<String>,
    pub directories: Option<Vec<PhotoIndexDirectoryRuleRequest>>,
    pub extensions: Option<Vec<PhotoIndexExtensionRuleRequest>>,
}
fn ensure_enabled(state: &super::ApiState) -> Result<(), axum::response::Response> {
    let enabled = state
        .settings
        .current().photo_explorer_enabled;
    if enabled {
        Ok(())
    } else {
        Err(AppError::not_found("Photo Explorer is disabled").into_response())
    }
}

/// A similarity group's key and score as made from the photos a viewer sees
/// (`items`, as `(asset id, score)`). The stored key names the photo the
/// group was made from and the start of its hash, and the stored score is
/// its best match: either may be a photo the viewer cannot see
/// (security-review-fixes-2026-10-07.md SC-62). The key stays while that photo is
/// seen; the score is the best of the seen matches.
pub(crate) fn similarity_key_and_score_as_seen(
    group_id: i64,
    group_key: &str,
    anchor: Option<i64>,
    items: impl Iterator<Item = (i64, Option<f64>)>,
) -> (String, Option<f64>) {
    let mut anchor_seen = false;
    let mut score: Option<f64> = None;
    for (asset_id, item_score) in items {
        if anchor == Some(asset_id) {
            anchor_seen = true;
            continue;
        }
        if let Some(item_score) = item_score {
            score = Some(score.map_or(item_score, |best| best.max(item_score)));
        }
    }
    let key = if anchor_seen {
        group_key.to_string()
    } else {
        format!("similar_group_{group_id}")
    };
    (key, score)
}

fn similarity_group_response(access: &PhotoAccess, group: PhotoSimilarityGroup) -> PhotoSimilarityGroupResponse {
    let (group_key, score) = similarity_key_and_score_as_seen(
        group.id,
        &group.group_key,
        group.representative_asset_id,
        group.items.iter().map(|item| (item.asset.id, item.score)),
    );
    let items = group
        .items
        .into_iter()
        .map(|item| PhotoSimilarityItemResponse {
            asset: access.asset_response(item.asset),
            score: item.score,
            rank: item.rank,
        })
        .collect::<Vec<_>>();
    let representative_asset_id = group
        .representative_asset_id
        .filter(|id| items.iter().any(|item| item.asset.asset.id == *id))
        .or_else(|| items.first().map(|item| item.asset.asset.id));
    PhotoSimilarityGroupResponse {
        id: group.id,
        group_key,
        reason: group.reason,
        time_window_seconds: group.time_window_seconds,
        representative_asset_id,
        score,
        status: group.status,
        created_at: group.created_at,
        updated_at: group.updated_at,
        items,
    }
}
#[cfg(test)]
mod tests {
    use super::{
        build_legacy_image_preview_args, build_reverse_geocoded_full_address,
        build_reverse_geocoded_place_label, build_video_preview_args,
        is_heic_extension, photo_preview_content_type, photo_preview_extension,
        serve_preview_file,
        video_preview_encoder_quality, video_preview_fps_filter, video_preview_scale_filter,
        NominatimReverseResponse, VideoPreviewEncoder,
    };
    use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
    use crate::stores::photo_store::CatalogScope;
    use std::collections::HashMap;

    /// PA-55 / PA-18: a name typed into the search box, or given to the AI,
    /// resolves only among the people this user can see. 田中花子 is on
    /// 2000's private photo only.
    #[test]
    fn a_name_resolves_only_to_people_the_user_can_see() {
        use crate::api::test_support::{seed_photo_asset, test_state};
        use std::sync::Arc;
        let state = test_state();
        seed_photo_asset(&state, 10, "mine.jpg", "image", None);
        seed_photo_asset(&state, 11, "theirs.jpg", "image", None);
        let mut theirs = (*state.metadata.get_inode(11).unwrap().unwrap()).clone();
        theirs.owner_uid = 2000;
        theirs.mode = 0o600;
        state.metadata.save_inode(Arc::new(theirs)).unwrap();
        let mine_cluster = state.photo_store.seed_face_for_tests(10, "face_mine");
        let their_cluster = state.photo_store.seed_face_for_tests(11, "face_theirs");
        let taro = state
            .photo_store
            .create_person("田中太郎".to_string(), Vec::new(), vec![mine_cluster])
            .unwrap();
        let hanako = state
            .photo_store
            .create_person("田中花子".to_string(), Vec::new(), vec![their_cluster])
            .unwrap();
        let names = |query: &str, uid: u32| {
            crate::services::photo_visibility::people_named(&state, query, uid)
                .into_iter()
                .map(|person| person.id)
                .collect::<Vec<_>>()
        };

        assert_eq!(names("田中太郎と海", 1000), vec![taro.id], "a full name in the query");
        assert!(names("田中花子", 1000).is_empty(), "someone else's person, even by full name");
        assert_eq!(names("田中", 1000), vec![taro.id], "the partial-match fallback");
        assert_eq!(names("田中", 2000), vec![hanako.id]);
        let visible = super::visible_people(&state, state.photo_store.list_people().unwrap(), 1000);
        assert_eq!(visible.iter().map(|person| person.id).collect::<Vec<_>>(), vec![taro.id]);
    }

    /// The full-resolution PNG is offered for the photos the browser cannot
    /// draw, and only while `photo_heic_high_quality_enabled` is on: off, the
    /// route answers 404 as it does for HEIC; a JPEG has none (415)
    /// (browser-unreadable-images-2026-12-01.md).
    #[tokio::test]
    async fn the_full_png_is_offered_for_the_pictures_the_browser_cannot_draw() {
        use crate::api::test_support::{seed_photo_asset, test_state_with_pool};
        use axum::extract::{Path, State};
        use axum::response::IntoResponse;
        let (state, pool) = test_state_with_pool();
        let names = ["a.wdp", "b.jxr", "c.exr", "d.hif", "e.jxl", "f.dds", "g.heic", "h.jpg"];
        for (ino, name) in (10..).zip(names) {
            seed_photo_asset(&state, ino, name, "image", None);
        }
        let asset = |ino: u64| state.photo_store.get_asset_by_file_uuid(&format!("uuid-{ino}")).unwrap().unwrap();
        let status = |id: i64| {
            let state = state.clone();
            async move {
                let params = HashMap::from([("id".to_string(), id.to_string())]);
                super::high_quality_asset(super::PhotoAccess::owner_for_test(1000), HeaderMap::new(), Path(params), State(state))
                    .await
                    .into_response()
                    .status()
            }
        };
        for (ino, name) in (10..).zip(names) {
            let offered = super::access::owner_asset_response(asset(ino)).high_quality_url.is_some();
            let jpeg = name.ends_with(".jpg");
            assert_eq!(offered, !jpeg, "{name}");
            // Not made yet (no worker here): not found; a JPEG has none to make.
            let expected = if jpeg { StatusCode::UNSUPPORTED_MEDIA_TYPE } else { StatusCode::NOT_FOUND };
            assert_eq!(status(asset(ino).id).await, expected, "{name}");
        }

        // Once the worker made it, it is served; with the setting off, not.
        let made = crate::services::photo_derivatives::current_photo_heic_high_quality_paths(&state.storage, "uuid-10").remove(0);
        std::fs::create_dir_all(made.parent().unwrap()).unwrap();
        crate::services::photo_derivatives::write_derivative(&made, b"\x89PNG").unwrap();
        assert_eq!(status(asset(10).id).await, StatusCode::OK, "the .wdp's PNG");
        state
            .settings
            .save(&crate::common::settings::SettingsLayer { photo_heic_high_quality_enabled: Some(false), ..Default::default() })
            .unwrap();
        assert!(!state.settings.current().photo_heic_high_quality_enabled);
        assert_eq!(status(asset(10).id).await, StatusCode::NOT_FOUND, "off, the made one is not served");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// Two photos: 10 is 1000's, 11 is 2000's and private. 田中太郎 is on
    /// 10, 田中花子 on 11, 混在 on both; one similarity group of 11 alone and
    /// a person group of 田中花子 alone.
    struct PhotoPeopleFixture {
        state: std::sync::Arc<crate::api::ApiState>,
        mine: i64,
        theirs: i64,
        taro: i64,
        hanako: i64,
        mixed: i64,
        mixed_mine: i64,
        mixed_theirs: i64,
        their_group: i64,
    }

    fn photo_people_fixture() -> PhotoPeopleFixture {
        use crate::api::test_support::{seed_photo_asset, test_state};
        let state = test_state();
        seed_photo_asset(&state, 10, "mine.jpg", "image", None);
        seed_photo_asset(&state, 11, "theirs.jpg", "image", None);
        let mut theirs = (*state.metadata.get_inode(11).unwrap().unwrap()).clone();
        theirs.owner_uid = 2000;
        theirs.mode = 0o600;
        state.metadata.save_inode(std::sync::Arc::new(theirs)).unwrap();
        let store = &state.photo_store;
        let mine = store.seed_face_for_tests(10, "face_mine");
        let theirs = store.seed_face_for_tests(11, "face_theirs");
        let mixed_mine = store.seed_face_for_tests(10, "face_mixed_mine");
        let mixed_theirs = store.seed_face_for_tests(11, "face_mixed_theirs");
        let taro = store.create_person("田中太郎".into(), Vec::new(), vec![mine]).unwrap().id;
        let hanako = store.create_person("田中花子".into(), Vec::new(), vec![theirs]).unwrap().id;
        let mixed = store
            .create_person("混在".into(), Vec::new(), vec![mixed_mine, mixed_theirs])
            .unwrap()
            .id;
        let their_group = store
            .create_person_group("2000 の家族".into(), None, Vec::new(), vec![hanako])
            .unwrap()
            .id;
        PhotoPeopleFixture {
            state,
            mine,
            theirs,
            taro,
            hanako,
            mixed,
            mixed_mine,
            mixed_theirs,
            their_group,
        }
    }

    /// SR-94: a people change no photo is behind reaches an admin, and who
    /// sees one of the people or clusters it names, with only the ids they
    /// see; one that names no one, and a public share's listener, hear
    /// nothing.
    #[test]
    fn a_people_change_reaches_only_who_sees_the_people() {
        use super::events::{people_event_as_seen_by, photo_event_relevant};
        use super::PhotoEventsQuery;
        use crate::common::event::PhotoEvent;
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        let everywhere: PhotoEventsQuery = serde_json::from_value(serde_json::json!({})).unwrap();
        let mut in_a_share = everywhere.clone();
        in_a_share.scope_root = Some("/".to_string());
        let changed = |person_ids: Vec<i64>, cluster_ids: Vec<i64>| PhotoEvent::PeopleChanged {
            asset_id: None,
            person_ids,
            cluster_ids,
            reason: "person_updated".to_string(),
            actor: None,
            also_told: Default::default(),
        };
        let heard = |uid: u32, event: &PhotoEvent| photo_event_relevant(&state, uid, &everywhere, event);

        // 田中花子 is only on 2000's private photo.
        let hanako = changed(vec![fx.hanako], vec![fx.theirs]);
        assert!(!heard(1000, &hanako));
        assert!(heard(2000, &hanako));
        // Who made a change hears it on every screen of theirs, though they see no one it names (a
        // person they deleted is no longer there to be seen; live-sync-photos-2026-12-15.md P3), but
        // not on a share's stream; making it gives no one else's screens anything.
        let by = |actor: u32| match changed(vec![fx.hanako], vec![fx.theirs]) {
            PhotoEvent::PeopleChanged { asset_id, person_ids, cluster_ids, reason, .. } => {
                PhotoEvent::PeopleChanged { asset_id, person_ids, cluster_ids, reason, actor: Some(actor), also_told: Default::default() }
            }
            _ => unreachable!(),
        };
        assert!(heard(1000, &by(1000)));
        assert!(!photo_event_relevant(&state, 1000, &in_a_share, &by(1000)));
        assert!(!heard(1000, &by(3000)));
        match people_event_as_seen_by(&state, 1000, by(1000)) {
            PhotoEvent::PeopleChanged { person_ids, cluster_ids, .. } => {
                assert!(person_ids.is_empty() && cluster_ids.is_empty(), "the ids it does not see stay home");
            }
            other => panic!("{other:?}"),
        }
        assert!(heard(0, &hanako), "an admin");
        let taro = changed(vec![fx.taro], vec![fx.mine]);
        assert!(heard(1000, &taro));
        assert!(!photo_event_relevant(&state, 1000, &in_a_share, &taro), "a share's listener");
        // A share its maker is an admin of is heard by the same listener,
        // and the admin's pass-through is for the admin's own stream, not
        // the share's (SE-37). Every ids-and-clusters event, however the
        // listener asks.
        for event in [&hanako, &taro, &changed(Vec::new(), Vec::new())] {
            assert!(!photo_event_relevant(&state, 0, &in_a_share, event), "an admin creator's share listener: {event:?}");
        }
        let mut people_tab_in_a_share = in_a_share.clone();
        people_tab_in_a_share.tab = Some("people".to_string());
        assert!(!photo_event_relevant(&state, 0, &people_tab_in_a_share, &hanako));
        // And the second hand never lets one through, were the first to
        // miss it.
        assert!(super::events::photo_event_as_seen_by(&state, 0, &in_a_share, hanako.clone()).is_none());
        assert!(super::events::photo_event_as_seen_by(&state, 0, &everywhere, hanako.clone()).is_some());
        // A person with no cluster yet is its creator's and the admins' alone
        // (SE-1).
        let shell = state.photo_store.create_person_as(Some(2000), "名前だけ".into(), Vec::new(), Vec::new()).unwrap().id;
        assert!(!heard(1000, &changed(vec![shell], Vec::new())));
        assert!(heard(2000, &changed(vec![shell], Vec::new())));
        assert!(heard(0, &changed(vec![shell], Vec::new())));
        assert!(!heard(1000, &changed(Vec::new(), Vec::new())), "names no one");
        assert!(heard(0, &changed(Vec::new(), Vec::new())));

        // A merge of someone 1000 sees with someone it does not: 1000 hears
        // of its own side only.
        let merged = changed(vec![fx.taro, fx.hanako], vec![fx.mine, fx.theirs]);
        match people_event_as_seen_by(&state, 1000, merged.clone()) {
            PhotoEvent::PeopleChanged { person_ids, cluster_ids, .. } => {
                assert_eq!((person_ids, cluster_ids), (vec![fx.taro], vec![fx.mine]));
            }
            other => panic!("{other:?}"),
        }
        match people_event_as_seen_by(&state, 0, merged) {
            PhotoEvent::PeopleChanged { person_ids, .. } => assert_eq!(person_ids.len(), 2),
            other => panic!("{other:?}"),
        }
    }

    /// A person with no face is its creator's and the admins' alone (SE-1). When an admin deletes it,
    /// or merges it into someone the creator does not see, the creator's screens hear of it too: the
    /// person is gone by the time the news is judged, so who saw it is read before
    /// (live-sync-tail-2026-12-15.md T1). Nobody else does.
    #[tokio::test]
    async fn an_empty_person_an_admin_removes_is_heard_by_its_creator() {
        use super::events::photo_event_relevant;
        use super::PhotoEventsQuery;
        use crate::common::event::{FsEvent, PhotoEvent};
        use axum::extract::{Path, State};
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        let everywhere: PhotoEventsQuery = serde_json::from_value(serde_json::json!({})).unwrap();
        let mut in_a_share = everywhere.clone();
        in_a_share.scope_root = Some("/".to_string());
        let admin = 0;
        let make = || state.photo_store.create_person_as(Some(2000), "名前だけ".into(), Vec::new(), Vec::new()).unwrap().id;
        let told = |events: &mut tokio::sync::broadcast::Receiver<FsEvent>| {
            std::iter::from_fn(|| events.try_recv().ok())
                .find_map(|event| match event {
                    FsEvent::PhotoUpdate { event: event @ PhotoEvent::PeopleChanged { .. } } => Some(event),
                    _ => None,
                })
                .expect("a people change")
        };

        let deleted = make();
        let mut events = state.event_tx.subscribe();
        assert_eq!(status_of(super::delete_person(as_uid(admin), Path(deleted), State(state.clone())).await).await, StatusCode::NO_CONTENT);
        let news = told(&mut events);
        assert!(photo_event_relevant(&state, 2000, &everywhere, &news), "the creator: {news:?}");
        assert!(!photo_event_relevant(&state, 1000, &everywhere, &news), "anyone else");
        assert!(!photo_event_relevant(&state, 2000, &in_a_share, &news), "not on a share's stream");
        assert!(super::events::photo_event_as_seen_by(&state, 2000, &everywhere, news.clone()).is_some());

        // 田中太郎, on a photo of 1000's kept from 2000, takes the empty person in: 2000 sees
        // neither afterwards.
        let mut mine = (*state.metadata.get_inode(10).unwrap().unwrap()).clone();
        mine.mode = 0o600;
        state.metadata.save_inode(std::sync::Arc::new(mine)).unwrap();
        assert!(!photo_event_relevant(&state, 2000, &everywhere, &PhotoEvent::PeopleChanged {
            asset_id: None,
            person_ids: vec![fx.taro],
            cluster_ids: Vec::new(),
            reason: "person_updated".to_string(),
            actor: None,
            also_told: Default::default(),
        }));
        let merged = make();
        let mut events = state.event_tx.subscribe();
        let answer = super::merge_person(
            as_uid(admin),
            Path(merged),
            State(state.clone()),
            json_body(serde_json::json!({"target_person_id": fx.taro})),
        )
        .await;
        assert_eq!(status_of(answer).await, StatusCode::OK);
        let news = told(&mut events);
        assert!(photo_event_relevant(&state, 2000, &everywhere, &news), "the creator: {news:?}");
    }

    /// A person group's news reaches who sees one of its members, before the change or after, and
    /// everyone while it has no one in it (every user's list shows it). A rename used to name no
    /// one, and reached only its maker and the admins (live-sync-tail-2026-12-15.md T1).
    #[tokio::test]
    async fn a_person_groups_news_reaches_whoever_lists_the_group() {
        use super::events::photo_event_relevant;
        use super::PhotoEventsQuery;
        use crate::common::event::{FsEvent, PhotoEvent};
        use axum::extract::{Path, State};
        use axum::response::IntoResponse;
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        let everywhere: PhotoEventsQuery = serde_json::from_value(serde_json::json!({})).unwrap();
        let mut in_a_share = everywhere.clone();
        in_a_share.scope_root = Some("/".to_string());
        let admin = 0;
        let told = |events: &mut tokio::sync::broadcast::Receiver<FsEvent>| {
            std::iter::from_fn(|| events.try_recv().ok())
                .find_map(|event| match event {
                    FsEvent::PhotoUpdate { event: event @ PhotoEvent::PeopleChanged { .. } } => Some(event),
                    _ => None,
                })
                .expect("a people change")
        };
        let heard = |uid: u32, event: &PhotoEvent| photo_event_relevant(&state, uid, &everywhere, event);

        // 2000's family (田中花子, whom only 2000 sees) renamed by an admin: 2000 hears it, 1000 does not.
        let mut events = state.event_tx.subscribe();
        let renamed = super::patch_person_group(
            as_uid(admin),
            Path(fx.their_group),
            State(state.clone()),
            json_body(serde_json::json!({"name": "田中家"})),
        )
        .await;
        assert_eq!(status_of(renamed).await, StatusCode::OK);
        let news = told(&mut events);
        assert!(heard(2000, &news), "{news:?}");
        assert!(!heard(1000, &news));

        // An empty group, which everyone lists: made, renamed and deleted by 1000, heard by 2000 each
        // time, but not on a share's stream.
        let mut events = state.event_tx.subscribe();
        let created = super::create_person_group(
            as_uid(1000),
            State(state.clone()),
            json_body(serde_json::json!({"name": "空の組"})),
        )
        .await
        .into_response();
        assert_eq!(created.status(), StatusCode::CREATED);
        let body = axum::body::to_bytes(created.into_body(), usize::MAX).await.unwrap();
        let empty = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["id"].as_i64().unwrap();
        let news = told(&mut events);
        assert!(heard(2000, &news), "{news:?}");
        assert!(!photo_event_relevant(&state, 2000, &in_a_share, &news));
        let renamed = super::patch_person_group(
            as_uid(1000),
            Path(empty),
            State(state.clone()),
            json_body(serde_json::json!({"name": "まだ空"})),
        )
        .await;
        assert_eq!(status_of(renamed).await, StatusCode::OK);
        assert!(heard(2000, &told(&mut events)));
        // 1000 puts 田中太郎 in: the group leaves 2000's list (2000 does not see him), which 2000 hears.
        let mut mine = (*state.metadata.get_inode(10).unwrap().unwrap()).clone();
        mine.mode = 0o600;
        state.metadata.save_inode(std::sync::Arc::new(mine)).unwrap();
        let moved = super::move_people_to_person_group(
            as_uid(1000),
            Path(empty),
            State(state.clone()),
            json_body(serde_json::json!({"person_ids": [fx.taro]})),
        )
        .await;
        assert_eq!(status_of(moved).await, StatusCode::OK);
        assert!(heard(2000, &told(&mut events)));
        // Now a group of 1000's alone: its deletion is not 2000's news.
        assert_eq!(status_of(super::delete_person_group(as_uid(1000), Path(empty), State(state.clone())).await).await, StatusCode::NO_CONTENT);
        assert!(!heard(2000, &told(&mut events)));
    }

    /// A change of who reads what reaches every photo listener, a share's too (it shows what its
    /// maker reads), and goes out as the word to read again, with nothing else in it
    /// (live-sync-tail-2026-12-15.md T4).
    #[test]
    fn a_change_of_who_reads_what_tells_every_listener_to_read_again() {
        use super::events::{photo_event_as_seen_by, photo_event_for_client, photo_event_relevant};
        use super::PhotoEventsQuery;
        use crate::common::event::PhotoEvent;
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        let everywhere: PhotoEventsQuery = serde_json::from_value(serde_json::json!({"tab": "people"})).unwrap();
        let mut in_a_share = everywhere.clone();
        in_a_share.scope_root = Some("/".to_string());
        for (uid, query) in [(1000, &everywhere), (2000, &everywhere), (1000, &in_a_share)] {
            assert!(photo_event_relevant(&state, uid, query, &PhotoEvent::AccessChanged));
            let seen = photo_event_as_seen_by(&state, uid, query, PhotoEvent::AccessChanged).expect("heard");
            let sent = format!("{:?}", photo_event_for_client(seen).unwrap());
            assert!(sent.contains(r#"{\"type\":\"resync\"}"#), "{sent}");
        }
    }

    /// SE-1: a person that lost its last cluster (its owner gave it to
    /// another person, or took another's by a new cluster list) is its
    /// creator's and the admins',
    /// not everyone's: 1000 has no right to 2000's photos, and read the
    /// person's name and aliases, its groups' names and the news of it
    /// anyway. The ones nobody made are the admins'.
    #[tokio::test]
    async fn a_person_who_lost_its_last_cluster_is_not_shown_to_everyone() {
        use super::events::photo_event_relevant;
        use super::PhotoEventsQuery;
        use crate::common::event::PhotoEvent;
        use axum::extract::State;
        use std::collections::HashSet;
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        let store = &state.photo_store;
        let on_hers = |key: &str| store.seed_face_for_tests(11, key);

        // 1. assign_cluster_to_person: the previous owner of the cluster.
        let given = on_hers("face_given");
        let given_person = store
            .create_person_as(Some(2000), "渡した人".into(), vec!["渡しの別名".into()], vec![given])
            .unwrap()
            .id;
        store.assign_cluster_to_person(fx.hanako, given, false).unwrap();
        // 2. a person made with (or updated to) a list that has the cluster.
        let taken = on_hers("face_taken");
        let taken_person = store
            .create_person_as(Some(2000), "取られた人".into(), vec!["取られの別名".into()], vec![taken])
            .unwrap()
            .id;
        store.create_person_as(Some(2000), "取った人".into(), Vec::new(), vec![taken]).unwrap();
        // 3. one made outside the API, with a name and no cluster.
        let nobodys = store.create_person("誰のでもない人".into(), vec!["誰の別名".into()], Vec::new()).unwrap().id;
        let emptied = [given_person, taken_person];
        for id in emptied {
            assert!(store.get_person(id).unwrap().unwrap().cluster_ids.is_empty(), "person {id} still has a cluster");
        }
        let group = store
            .create_person_group_by(2000, "2000 の整理済み".into(), None, Vec::new(), vec![given_person], None)
            .unwrap()
            .id;

        let listed = |uid: u32| {
            let state = state.clone();
            async move {
                let response = axum::response::IntoResponse::into_response(
                    super::list_people(super::PhotoAccess::owner_for_test(uid), State(state)).await,
                );
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                serde_json::from_slice::<Vec<serde_json::Value>>(&body).unwrap()
            }
        };
        let grouped = |uid: u32| {
            let state = state.clone();
            async move {
                let response = axum::response::IntoResponse::into_response(
                    super::list_person_groups(as_uid(uid), State(state)).await,
                );
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                serde_json::from_slice::<Vec<serde_json::Value>>(&body).unwrap()
            }
        };
        let ids = |people: &[serde_json::Value]| {
            people.iter().map(|person| person["id"].as_i64().unwrap()).collect::<HashSet<_>>()
        };
        let everywhere: PhotoEventsQuery = serde_json::from_value(serde_json::json!({})).unwrap();
        let heard = |uid: u32, person: i64| {
            let event = PhotoEvent::PeopleChanged {
                asset_id: None,
                person_ids: vec![person],
                cluster_ids: Vec::new(),
                reason: "person_updated".to_string(),
                actor: None,
                also_told: Default::default(),
            };
            photo_event_relevant(&state, uid, &everywhere, &event)
        };

        // 1000: not the list, not the groups, not a name typed or asked of
        // the AI, not the person's page, not the news.
        let seen = ids(&listed(1000).await);
        for id in emptied.into_iter().chain([nobodys]) {
            assert!(!seen.contains(&id), "person {id} is in 1000's list");
            assert!(super::require_person_visible(&state, id, 1000).is_err(), "person {id} opens for 1000");
            assert!(!heard(1000, id), "1000 hears of person {id}");
        }
        assert!(seen.contains(&fx.taro), "1000's own person is still there");
        assert!(
            grouped(1000).await.iter().all(|g| g["id"].as_i64() != Some(group)),
            "the group of 2000's emptied person is listed for 1000"
        );
        for name in ["渡した人", "渡しの別名", "取られた人", "誰のでもない人"] {
            assert!(crate::services::photo_visibility::people_named(&state, name, 1000).is_empty(), "{name} resolves for 1000");
        }

        // Its creator and an admin: still there.
        let seen = ids(&listed(2000).await);
        assert!(emptied.into_iter().all(|id| seen.contains(&id)), "the creator lost its people");
        assert!(!seen.contains(&nobodys), "one nobody made is not 2000's");
        assert!(grouped(2000).await.iter().any(|g| g["id"].as_i64() == Some(group)));
        assert!(heard(2000, given_person));
        assert_eq!(crate::services::photo_visibility::people_named(&state, "渡した人", 2000).len(), 1);
        let seen = ids(&listed(0).await);
        assert!(emptied.into_iter().chain([nobodys]).all(|id| seen.contains(&id)), "an admin sees all");
        assert!(super::require_person_visible(&state, nobodys, 0).is_ok());
        assert!(heard(0, nobodys));
    }

    /// SC-39, SC-64: a share's listener hears of its own photos only, and of
    /// no scan, invalidation or similarity change no photo is behind. Who
    /// signed in hears a scan or an invalidation without the library's
    /// numbers (an admin with them), and a move as the signal alone, for
    /// everyone (SD-27: counting for each stream was a catalog scan each).
    #[test]
    fn library_news_reaches_listeners_without_the_librarys_numbers() {
        use super::events::{photo_event_as_seen_by, photo_event_relevant};
        use super::PhotoEventsQuery;
        use crate::common::event::PhotoEvent;
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        let everywhere: PhotoEventsQuery = serde_json::from_value(serde_json::json!({})).unwrap();
        let mut in_a_share = everywhere.clone();
        in_a_share.scope_root = Some("/album".to_string());
        let heard = |uid: u32, query: &PhotoEventsQuery, event: PhotoEvent| {
            photo_event_relevant(&state, uid, query, &event)
                .then(|| photo_event_as_seen_by(&state, uid, query, event))
                .flatten()
        };

        let scan = PhotoEvent::ScanCompleted { scanned: 9, changed: 8, removed: 7 };
        assert!(heard(1000, &in_a_share, scan.clone()).is_none());
        assert!(matches!(
            heard(1000, &everywhere, scan.clone()),
            Some(PhotoEvent::ScanCompleted { scanned: 0, changed: 0, removed: 0 })
        ));
        assert!(matches!(heard(0, &everywhere, scan), Some(PhotoEvent::ScanCompleted { scanned: 9, .. })));
        let dropped = PhotoEvent::DerivativesInvalidated { count: 5, reason: "settings".into() };
        assert!(heard(1000, &in_a_share, dropped.clone()).is_none());
        assert!(matches!(heard(1000, &everywhere, dropped), Some(PhotoEvent::DerivativesInvalidated { count: 0, .. })));

        // A move is the signal alone: no one is counted, and no one counts
        // photos for each stream that listens (SD-27).
        let moved = PhotoEvent::AssetsMoved { old_path: "/old".into(), new_path: "/".into(), count: 2 };
        for uid in [1000, 3000, 0] {
            assert!(matches!(heard(uid, &everywhere, moved.clone()), Some(PhotoEvent::AssetsMoved { count: 0, .. })), "{uid}");
        }
        let elsewhere = PhotoEvent::AssetsMoved { old_path: "/x".into(), new_path: "/y".into(), count: 2 };
        assert!(heard(1000, &in_a_share, elsewhere).is_none(), "a move outside the share's root");

        // 1000 sees its photo; the share of /album does not hold it.
        let people = PhotoEvent::PeopleChanged {
            asset_id: Some(10),
            person_ids: vec![fx.taro],
            cluster_ids: vec![fx.mine],
            reason: "face_moved".into(),
            actor: None,
            also_told: Default::default(),
        };
        assert!(heard(1000, &everywhere, people.clone()).is_some());
        assert!(heard(1000, &in_a_share, people).is_none());
        let similar = |asset_id: Option<i64>| PhotoEvent::SimilarityChanged {
            asset_id,
            group_id: Some(1),
            status: Some("dismissed".into()),
            reason: "similarity_status_changed".into(),
        };
        assert!(heard(1000, &in_a_share, similar(Some(10))).is_none());
        assert!(heard(1000, &in_a_share, similar(None)).is_none());
        let mut at_top = in_a_share.clone();
        at_top.scope_root = Some("/".to_string());
        assert!(heard(1000, &at_top, similar(Some(10))).is_some(), "inside the share");
    }

    fn as_uid(uid: u32) -> crate::api::util::AuthUid {
        crate::api::util::AuthUid(uid)
    }

    fn json_body<T: serde::de::DeserializeOwned>(value: serde_json::Value) -> axum::Json<T> {
        axum::Json(serde_json::from_value(value).unwrap())
    }

    async fn status_of(response: impl axum::response::IntoResponse) -> StatusCode {
        axum::response::IntoResponse::into_response(response).status()
    }

    /// 46d (SE-1): a person with no cluster left goes by a delete, for its
    /// creator and for an admin only; anyone else has the 404 of a person that
    /// is not there, and a person with faces is refused.
    #[tokio::test]
    async fn a_person_with_no_cluster_is_deleted_by_its_creator_or_an_admin() {
        use axum::extract::{Path, State};
        let fx = photo_people_fixture();
        let state = &fx.state;
        let admin = 0; // root
        assert!(state.is_admin_uid(admin));
        let make = |name: &str, creator: u32| {
            state.photo_store.create_person_as(Some(creator), name.into(), Vec::new(), Vec::new()).unwrap().id
        };
        let delete = |uid: u32, id: i64| {
            let state = state.clone();
            async move { status_of(super::delete_person(as_uid(uid), Path(id), State(state)).await).await }
        };
        // Someone else's empty person: not there for 1001, there for 1000 and the admin.
        let empty = make("空の人", 1000);
        assert_eq!(delete(1001, empty).await, StatusCode::NOT_FOUND);
        assert!(state.photo_store.get_person(empty).unwrap().is_some());
        assert_eq!(delete(1000, empty).await, StatusCode::NO_CONTENT);
        assert!(state.photo_store.get_person(empty).unwrap().is_none());
        assert_eq!(delete(1000, empty).await, StatusCode::NOT_FOUND);
        let theirs = make("空の人 2", 2000);
        assert_eq!(delete(admin, theirs).await, StatusCode::NO_CONTENT);
        // One made outside the API (no creator) is the admin's alone.
        let nobody = state.photo_store.create_person("作成者なし".into(), Vec::new(), Vec::new()).unwrap().id;
        assert_eq!(delete(1000, nobody).await, StatusCode::NOT_FOUND);
        assert_eq!(delete(admin, nobody).await, StatusCode::NO_CONTENT);
        // A person with faces stays, whoever asks.
        assert_eq!(delete(1000, fx.taro).await, StatusCode::CONFLICT);
        assert!(state.photo_store.get_person(fx.taro).unwrap().is_some());
        // Its groups let go of it with it.
        let group_member = make("組の人", 1000);
        let group = state.photo_store.create_person_group("組".into(), None, Vec::new(), vec![group_member]).unwrap().id;
        assert_eq!(delete(1000, group_member).await, StatusCode::NO_CONTENT);
        assert!(state.photo_store.get_person_group(group).unwrap().unwrap().members.is_empty());
    }

    /// SD-26: a name is taken per creator. Another user's person of that name
    /// is no reason to refuse (and not something a refusal can show), and a
    /// refusal is the same 409 with no SQL text in it.
    #[tokio::test]
    async fn a_person_name_is_refused_only_for_the_same_creators_people() {
        use axum::extract::{Path, State};
        let state = crate::api::test_support::test_state();
        let create = |uid: u32, name: &str| {
            super::create_person(
                as_uid(uid),
                State(state.clone()),
                json_body(serde_json::json!({"display_name": name, "cluster_ids": []})),
            )
        };
        let body_of = |response: axum::response::Response| async move {
            let status = response.status();
            let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let json = serde_json::from_slice::<serde_json::Value>(&body).unwrap();
            (status, json["message"].as_str().unwrap().to_string())
        };
        let first = axum::response::IntoResponse::into_response(create(1000, "Mother").await);
        assert_eq!(first.status(), StatusCode::CREATED);
        // Another user's person of the name does not stand in the way.
        assert_eq!(status_of(create(2000, "mother").await).await, StatusCode::CREATED);
        let (status, message) = body_of(axum::response::IntoResponse::into_response(create(1000, "MOTHER").await)).await;
        assert_eq!(status, StatusCode::CONFLICT);
        assert_eq!(message, "A person with that name already exists");
        // A rename into one of its own creator's names is the same refusal.
        let father = axum::response::IntoResponse::into_response(create(1000, "Father").await);
        let body = axum::body::to_bytes(father.into_body(), usize::MAX).await.unwrap();
        let father_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["id"].as_i64().unwrap();
        let renamed = super::patch_person(
            as_uid(1000),
            Path(father_id),
            State(state.clone()),
            json_body(serde_json::json!({"display_name": "mother"})),
        )
        .await;
        let (status, message) = body_of(axum::response::IntoResponse::into_response(renamed)).await;
        assert_eq!((status, message.as_str()), (StatusCode::CONFLICT, "A person with that name already exists"));
    }

    /// PA-22: a person another user's photos alone show is not there for
    /// 1000: not readable, not renamable, its cluster not takeable.
    #[tokio::test]
    async fn another_users_person_cannot_be_read_or_changed() {
        use axum::extract::{Path, State};
        let fx = photo_people_fixture();
        let patch = |person: i64, body: serde_json::Value| {
            super::patch_person(as_uid(1000), Path(person), State(fx.state.clone()), json_body(body))
        };

        assert_eq!(status_of(patch(fx.hanako, serde_json::json!({})).await).await, StatusCode::NOT_FOUND);
        assert_eq!(
            status_of(patch(fx.hanako, serde_json::json!({"display_name": "x"})).await).await,
            StatusCode::NOT_FOUND
        );
        assert_eq!(fx.state.photo_store.get_person(fx.hanako).unwrap().unwrap().display_name, "田中花子");
        assert_eq!(
            status_of(patch(fx.taro, serde_json::json!({"primary_cluster_id": fx.theirs, "cluster_ids": []})).await).await,
            StatusCode::NOT_FOUND,
            "taking someone else's cluster as primary"
        );
        assert_eq!(fx.state.photo_store.get_person(fx.hanako).unwrap().unwrap().cluster_ids, vec![fx.theirs]);

        // A shared person: 1000 sees it but may not write 2000's photo of
        // it, so it changes nothing (SR-22; PA-22 let it rewrite the
        // clusters it saw).
        assert_eq!(
            status_of(patch(fx.mixed, serde_json::json!({"cluster_ids": []})).await).await,
            StatusCode::FORBIDDEN
        );
        let mixed = fx.state.photo_store.get_person(fx.mixed).unwrap().unwrap();
        assert!(mixed.cluster_ids.contains(&fx.mixed_mine), "{:?}", mixed.cluster_ids);
        assert!(mixed.cluster_ids.contains(&fx.mixed_theirs), "{:?}", mixed.cluster_ids);

        let merged = super::merge_person(
            as_uid(1000),
            Path(fx.taro),
            State(fx.state.clone()),
            json_body(serde_json::json!({"target_person_id": fx.hanako})),
        )
        .await;
        assert_eq!(status_of(merged).await, StatusCode::NOT_FOUND);
    }

    /// PA-56: 1000's own cluster cannot be attached to 2000's person.
    #[tokio::test]
    async fn a_cluster_goes_only_to_a_person_the_user_can_see() {
        use axum::extract::{Path, State};
        let fx = photo_people_fixture();
        let assign = |person: i64| {
            super::assign_cluster_to_person(
                as_uid(1000),
                Path(fx.mine),
                State(fx.state.clone()),
                json_body(serde_json::json!({"person_id": person})),
            )
        };
        assert_eq!(status_of(assign(fx.hanako).await).await, StatusCode::NOT_FOUND);
        assert_eq!(fx.state.photo_store.get_person(fx.hanako).unwrap().unwrap().cluster_ids, vec![fx.theirs]);
        // The shared person is seen but not 1000's to change (SR-22); its
        // own person is.
        assert_eq!(status_of(assign(fx.mixed).await).await, StatusCode::FORBIDDEN);
        assert_eq!(status_of(assign(fx.taro).await).await, StatusCode::OK);
    }

    /// SC-63: a face goes only into a cluster the caller may write. 1000
    /// sees 2000's cluster through a read-only share, and its own face put
    /// there would have kept 2000 from merging or assigning it.
    #[tokio::test]
    async fn a_face_moves_only_into_a_cluster_the_caller_may_write() {
        use axum::extract::{Path, State};
        use crate::common::inode::Permission;
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        let mut shared = (*state.metadata.get_inode(11).unwrap().unwrap()).clone();
        shared.acl.entries.insert("1000".to_string(), vec![Permission::Read]);
        state.metadata.save_inode(std::sync::Arc::new(shared)).unwrap();
        let own_face = state
            .photo_store
            .list_asset_faces(10)
            .unwrap()
            .into_iter()
            .find(|face| face.cluster_id == Some(fx.mixed_mine))
            .unwrap()
            .id;
        let move_to = |cluster: i64| {
            super::move_face(
                as_uid(1000),
                Path(own_face),
                State(state.clone()),
                json_body(serde_json::json!({"target_cluster_id": cluster})),
            )
        };
        assert_eq!(status_of(move_to(fx.theirs).await).await, StatusCode::FORBIDDEN);
        assert_eq!(state.photo_store.get_face(own_face).unwrap().unwrap().effective_cluster_id, Some(fx.mixed_mine));
        assert_eq!(status_of(move_to(fx.mine).await).await, StatusCode::OK);
        assert_eq!(state.photo_store.get_face(own_face).unwrap().unwrap().effective_cluster_id, Some(fx.mine));
    }

    /// security-review-2026-10-06.md SR-22: reading a photo of a person is
    /// not enough to change them. 2000 shares its photo read-only with 1000,
    /// and 1000 puts its own photo in 2000's cluster (what the automatic
    /// clustering does): 1000 sees 田中花子 both ways and still cannot
    /// rename, merge, take or empty her. A person with no cluster is its
    /// creator's. A merge moves only the clusters the caller sees.
    #[tokio::test]
    async fn seeing_a_persons_photo_does_not_let_anyone_change_them() {
        use axum::extract::{Path, State};
        use crate::common::inode::Permission;
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        let mut shared = (*state.metadata.get_inode(11).unwrap().unwrap()).clone();
        shared.acl.entries.insert("1000".to_string(), vec![Permission::Read]);
        state.metadata.save_inode(std::sync::Arc::new(shared)).unwrap();
        // 1000's own photo, clustered with 2000's face of 田中花子.
        state.photo_store.seed_face_for_tests(10, "face_theirs");

        let patch = |uid: u32, person: i64, body: serde_json::Value| {
            super::patch_person(as_uid(uid), Path(person), State(state.clone()), json_body(body))
        };
        let merge = |uid: u32, source: i64, target: i64| {
            super::merge_person(
                as_uid(uid),
                Path(source),
                State(state.clone()),
                json_body(serde_json::json!({"target_person_id": target})),
            )
        };
        assert_eq!(status_of(patch(1000, fx.hanako, serde_json::json!({"display_name": "x"})).await).await, StatusCode::FORBIDDEN);
        assert_eq!(status_of(merge(1000, fx.taro, fx.hanako).await).await, StatusCode::FORBIDDEN, "into her");
        assert_eq!(status_of(merge(1000, fx.hanako, fx.taro).await).await, StatusCode::FORBIDDEN, "her into another");
        let hanako = state.photo_store.get_person(fx.hanako).unwrap().unwrap();
        assert_eq!((hanako.display_name.as_str(), hanako.cluster_ids.clone()), ("田中花子", vec![fx.theirs]));
        assert_eq!(
            status_of(patch(2000, fx.hanako, serde_json::json!({"display_name": "花子"})).await).await,
            StatusCode::FORBIDDEN,
            "1000's photo is in her cluster now: 2000 may not write it either"
        );

        // Her face on 2000's photo: seen, not 1000's to mark or move. 1000's
        // own face is.
        let face_on = |asset_id: i64| state.photo_store.list_asset_faces(asset_id).unwrap()[0].id;
        let not_a_face = |uid: u32, face: i64| {
            super::mark_not_a_face(as_uid(uid), Path(face), State(state.clone()))
        };
        assert_eq!(status_of(not_a_face(1000, face_on(11)).await).await, StatusCode::FORBIDDEN);
        let own_face_in_her_cluster = state
            .photo_store
            .list_asset_faces(10)
            .unwrap()
            .into_iter()
            .find(|face| face.cluster_id == Some(fx.theirs))
            .unwrap()
            .id;
        assert_eq!(status_of(not_a_face(1000, own_face_in_her_cluster).await).await, StatusCode::OK);

        // A person with no cluster is visible to, and changeable by, its
        // creator (and admins) only (SE-1; SR-22); one made outside the API
        // by no one is an admin's.
        let created = super::create_person(
            as_uid(2000),
            State(state.clone()),
            json_body(serde_json::json!({"display_name": "名前だけ", "cluster_ids": []})),
        )
        .await;
        let created = axum::response::IntoResponse::into_response(created);
        assert_eq!(created.status(), StatusCode::CREATED);
        let body = axum::body::to_bytes(created.into_body(), usize::MAX).await.unwrap();
        let empty = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["id"].as_i64().unwrap();
        assert_eq!(status_of(patch(1000, empty, serde_json::json!({"display_name": "x"})).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status_of(merge(1000, empty, fx.taro).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status_of(patch(2000, empty, serde_json::json!({"display_name": "名前"})).await).await, StatusCode::OK);
        let nobodys = state.photo_store.create_person("誰の".into(), Vec::new(), Vec::new()).unwrap().id;
        assert_eq!(status_of(patch(2000, nobodys, serde_json::json!({"display_name": "x"})).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status_of(patch(0, nobodys, serde_json::json!({"display_name": "x"})).await).await, StatusCode::OK);

        // 1000 may write a photo it cannot see (a drop box: Write, no Read).
        // Its person of both is its own; a merge moves the cluster it sees
        // and leaves the other with the source.
        crate::api::test_support::seed_photo_asset(&state, 12, "dropped.jpg", "image", None);
        let mut dropped = (*state.metadata.get_inode(12).unwrap().unwrap()).clone();
        dropped.owner_uid = 2000;
        dropped.mode = 0o600;
        dropped.acl.entries.insert("1000".to_string(), vec![Permission::Write]);
        state.metadata.save_inode(std::sync::Arc::new(dropped)).unwrap();
        let seen = state.photo_store.seed_face_for_tests(10, "face_seen");
        let unseen = state.photo_store.seed_face_for_tests(12, "face_unseen");
        let both = state.photo_store.create_person("両方".into(), Vec::new(), vec![seen, unseen]).unwrap().id;
        state.photo_store.set_person_creator(both, 1000).unwrap();
        assert_eq!(status_of(merge(1000, both, fx.taro).await).await, StatusCode::OK);
        let taro = state.photo_store.get_person(fx.taro).unwrap().unwrap();
        assert!(taro.cluster_ids.contains(&seen) && !taro.cluster_ids.contains(&unseen), "{:?}", taro.cluster_ids);
        let left = state.photo_store.get_person(both).unwrap().expect("the source keeps what it did not move");
        assert_eq!(left.cluster_ids, vec![unseen]);
    }

    /// security-review-2026-10-06.md SR-63: a person or cluster on photos
    /// of two users is counted, keyed and represented, for each, over the
    /// photos that user sees; a share's list, over the share.
    #[tokio::test]
    async fn a_shared_person_is_counted_over_the_photos_the_viewer_sees() {
        use axum::extract::{Query, State};
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        let listed = |uid: u32| {
            let state = state.clone();
            async move {
                let response = axum::response::IntoResponse::into_response(
                    super::list_people(super::PhotoAccess::owner_for_test(uid), State(state)).await,
                );
                let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
                serde_json::from_slice::<Vec<serde_json::Value>>(&body).unwrap()
            }
        };
        let mixed_for = |people: &[serde_json::Value]| {
            people.iter().find(|person| person["id"] == fx.mixed).cloned().unwrap()
        };
        let face_on = |asset_id: i64, cluster: i64| {
            state
                .photo_store
                .list_asset_faces(asset_id)
                .unwrap()
                .into_iter()
                .find(|face| face.cluster_id == Some(cluster))
                .unwrap()
                .id
        };

        let mixed = mixed_for(&listed(1000).await);
        assert_eq!(mixed["cluster_ids"], serde_json::json!([fx.mixed_mine]), "{mixed}");
        assert_eq!((mixed["asset_count"].as_i64(), mixed["face_count"].as_i64()), (Some(1), Some(1)));
        assert_eq!(mixed["primary_cluster_id"], fx.mixed_mine);
        assert_eq!(mixed["representative_face_id"], face_on(10, fx.mixed_mine));
        let mixed = mixed_for(&listed(2000).await);
        assert_eq!(mixed["cluster_ids"], serde_json::json!([fx.mixed_theirs]), "{mixed}");
        assert_eq!(mixed["asset_count"], 1);

        // A cluster of both photos, whose stored representative is on 2000's.
        let both = state.photo_store.seed_face_for_tests(10, "face_both");
        state.photo_store.seed_face_for_tests(11, "face_both");
        let theirs_face = face_on(11, both);
        state.photo_store.seed_cluster_representative_for_tests(both, theirs_face);
        let page = axum::response::IntoResponse::into_response(
            super::list_face_clusters(
                super::PhotoAccess::owner_for_test(1000),
                State(state.clone()),
                Query(serde_json::from_value(serde_json::json!({})).unwrap()),
            )
            .await,
        );
        let body = axum::body::to_bytes(page.into_body(), usize::MAX).await.unwrap();
        let page = serde_json::from_slice::<serde_json::Value>(&body).unwrap();
        let cluster = page["clusters"].as_array().unwrap().iter().find(|c| c["id"] == both).cloned().unwrap();
        assert_eq!((cluster["face_count"].as_i64(), cluster["asset_count"].as_i64()), (Some(1), Some(1)), "{cluster}");
        assert_eq!(cluster["representative_face_id"], face_on(10, both));
        assert_eq!(cluster["representative_asset_id"], 10);

        // Within a share of a folder 10 is not in, nothing of it counts.
        let raw = state.photo_store.get_face_cluster(both).unwrap().unwrap();
        let shared = super::clusters_as_seen_by(
            &state,
            vec![raw],
            2000,
            &CatalogScope::Directory("/elsewhere".to_string()),
        );
        assert_eq!((shared[0].face_count, shared[0].representative_face_id), (0, None));
    }

    /// 46d: the owner's listings that page through the photos (the similar
    /// groups here) wait in the heavy-read gate as a share's do, and say "busy"
    /// when a requester holds all the slots it may.
    #[tokio::test(start_paused = true)]
    async fn the_owners_similarity_listing_waits_in_the_heavy_read_gate() {
        use crate::common::heavy_read::{enter, with_requester, Requester};
        use axum::extract::{Query, State};
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        let list = || {
            let state = state.clone();
            async move {
                super::list_similarity_groups(
                    super::PhotoAccess::owner_for_test(1000),
                    State(state),
                    Query(serde_json::from_value(serde_json::json!({})).unwrap()),
                )
                .await
            }
        };
        let (busy, free) = with_requester(Requester::from_address("192.0.2.7"), async {
            let mut held = Vec::new();
            while let Some(slot) = enter().await {
                held.push(slot);
                assert!(held.len() <= 8, "the gate gave one requester every slot");
            }
            let busy = list().await;
            drop(held);
            (busy, list().await)
        })
        .await;
        assert_eq!(busy.err().map(|error| error.status()), Some(StatusCode::SERVICE_UNAVAILABLE));
        assert!(free.unwrap().0.enabled, "the listing was not served once a slot was free");
    }

    /// SC-62: a similarity group's key and score are made from the photos
    /// the viewer sees.
    #[tokio::test]
    async fn a_similarity_groups_key_and_score_are_made_from_what_the_viewer_sees() {
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        let pair = state.photo_store.seed_similarity_group_for_tests("similar_11_abcd", &[11, 10]);

        // Made from 11 (the anchor) with 10 and 12 as matches.
        let group = state.photo_store.get_similarity_group(pair).unwrap().unwrap();
        let seen = |items: &[(i64, f64)]| {
            super::similarity_key_and_score_as_seen(
                group.id,
                "similar_11_abcd",
                Some(11),
                items.iter().map(|(id, score)| (*id, Some(*score))),
            )
        };
        assert_eq!(seen(&[(11, 1.0), (10, 0.91), (12, 0.97)]), ("similar_11_abcd".to_string(), Some(0.97)));
        assert_eq!(
            seen(&[(10, 0.91), (12, 0.97)]),
            (format!("similar_group_{}", group.id), Some(0.97)),
            "without the anchor, neither its id nor its hash"
        );
        assert_eq!(seen(&[(11, 1.0), (10, 0.91)]), ("similar_11_abcd".to_string(), Some(0.91)), "not the unseen best");
    }

    /// AR-73: while grouping is off the similar list is empty and says it
    /// is off, and the summary says so for the tab; the groups made before
    /// stay, for when it is on again.
    #[tokio::test]
    async fn the_similar_list_is_empty_while_grouping_is_off() {
        use axum::extract::{Query, State};
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        crate::api::test_support::seed_photo_asset(&state, 12, "mine-too.jpg", "image", None);
        state.photo_store.seed_similarity_group_for_tests("similar_10", &[10, 12]);
        let read = |response: axum::response::Response| async move {
            let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            serde_json::from_slice::<serde_json::Value>(&body).unwrap()
        };
        let list = || async {
            read(axum::response::IntoResponse::into_response(
                super::list_similarity_groups(
                    super::PhotoAccess::owner_for_test(1000),
                    State(state.clone()),
                    Query(serde_json::from_value(serde_json::json!({})).unwrap()),
                )
                .await,
            ))
            .await
        };
        let summary = || async {
            read(axum::response::IntoResponse::into_response(
                super::get_summary(super::PhotoAccess::owner_for_test(1000), State(state.clone())).await,
            ))
            .await
        };
        let on = list().await;
        assert_eq!((on["enabled"].as_bool(), on["groups"].as_array().map(Vec::len)), (Some(true), Some(1)), "{on}");
        assert_eq!(summary().await["similarity_enabled"], true);

        let mut config = state.settings.stored();
        config.photo_similarity_detection_enabled = Some(false);
        state.settings.save(&config).unwrap();
        let off = list().await;
        assert_eq!((off["enabled"].as_bool(), off["groups"].as_array().map(Vec::len)), (Some(false), Some(0)), "{off}");
        assert_eq!(summary().await["similarity_enabled"], false);
        assert_eq!(state.photo_store.list_similarity_groups(None, 10, 0).unwrap().len(), 1, "kept");
    }

    /// PA-60: a person group of 2000's people alone is neither listed to
    /// 1000 nor renamable, and 1000 cannot move its people into it.
    #[tokio::test]
    async fn a_person_group_of_hidden_people_is_not_anyone_elses() {
        use axum::extract::{Path, State};
        let fx = photo_people_fixture();
        let renamed = super::patch_person_group(
            as_uid(1000),
            Path(fx.their_group),
            State(fx.state.clone()),
            json_body(serde_json::json!({"name": "x"})),
        )
        .await;
        assert_eq!(status_of(renamed).await, StatusCode::NOT_FOUND);
        let moved = super::move_people_to_person_group(
            as_uid(1000),
            Path(fx.their_group),
            State(fx.state.clone()),
            json_body(serde_json::json!({"person_ids": [fx.taro]})),
        )
        .await;
        assert_eq!(status_of(moved).await, StatusCode::NOT_FOUND);
        let group = fx.state.photo_store.get_person_group(fx.their_group).unwrap().unwrap();
        assert_eq!((group.name.as_str(), group.members.clone()), ("2000 の家族", vec![fx.hanako]));

        fx.state
            .photo_store
            .create_person_group("空".into(), None, Vec::new(), Vec::new())
            .unwrap();
        let listed = axum::response::IntoResponse::into_response(
            super::list_person_groups(as_uid(1000), State(fx.state.clone())).await,
        );
        let body = axum::body::to_bytes(listed.into_body(), usize::MAX).await.unwrap();
        let names = serde_json::from_slice::<Vec<serde_json::Value>>(&body)
            .unwrap()
            .into_iter()
            .map(|group| group["name"].as_str().unwrap().to_string())
            .collect::<Vec<_>>();
        assert_eq!(names, vec!["空".to_string()]);
    }

    /// SC-61: 1000 sees 2000's 田中花子 through a read-only share, and with
    /// her 2000's group. Seeing is not changing: renaming, deleting or
    /// moving people into the group is 403, a parent link to it too, and a
    /// move or an unassign takes her out of 1000's own groups only. A group
    /// 1000 made stays 1000's with her in it. The list names a parent or a
    /// child only when it lists that group too.
    #[tokio::test]
    async fn seeing_a_groups_people_does_not_let_anyone_change_it() {
        use axum::extract::{Path, State};
        use crate::common::inode::Permission;
        let fx = photo_people_fixture();
        let state = fx.state.clone();
        let mut shared = (*state.metadata.get_inode(11).unwrap().unwrap()).clone();
        shared.acl.entries.insert("1000".to_string(), vec![Permission::Read]);
        state.metadata.save_inode(std::sync::Arc::new(shared)).unwrap();
        let their_hidden = state
            .photo_store
            .create_person_group("2000 の親".into(), None, Vec::new(), vec![fx.hanako])
            .unwrap()
            .id;
        let hidden_parent = state
            .photo_store
            .create_person_group("見えない".into(), None, Vec::new(), Vec::new())
            .unwrap();
        state
            .photo_store
            .update_person_group(fx.their_group, None, None, Some(vec![their_hidden]), None)
            .unwrap();
        state
            .photo_store
            .update_person_group(their_hidden, None, None, Some(vec![hidden_parent.id]), None)
            .unwrap();

        let patch = |uid: u32, group: i64, body: serde_json::Value| {
            super::patch_person_group(as_uid(uid), Path(group), State(state.clone()), json_body(body))
        };
        assert_eq!(status_of(patch(1000, fx.their_group, serde_json::json!({"name": "x"})).await).await, StatusCode::FORBIDDEN);
        let deleted = super::delete_person_group(as_uid(1000), Path(fx.their_group), State(state.clone())).await;
        assert_eq!(status_of(deleted).await, StatusCode::FORBIDDEN);
        let moved_in = super::move_people_to_person_group(
            as_uid(1000),
            Path(fx.their_group),
            State(state.clone()),
            json_body(serde_json::json!({"person_ids": [fx.taro]})),
        )
        .await;
        assert_eq!(status_of(moved_in).await, StatusCode::FORBIDDEN);

        // 1000's own group, with her in it, is still 1000's.
        let created = super::create_person_group(
            as_uid(1000),
            State(state.clone()),
            json_body(serde_json::json!({"name": "友人", "members": [fx.taro]})),
        )
        .await;
        let created = axum::response::IntoResponse::into_response(created);
        assert_eq!(created.status(), StatusCode::CREATED);
        let body = axum::body::to_bytes(created.into_body(), usize::MAX).await.unwrap();
        let mine = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["id"].as_i64().unwrap();
        let moved = super::move_people_to_person_group(
            as_uid(1000),
            Path(mine),
            State(state.clone()),
            json_body(serde_json::json!({"person_ids": [fx.hanako]})),
        )
        .await;
        assert_eq!(status_of(moved).await, StatusCode::OK);
        let theirs = state.photo_store.get_person_group(fx.their_group).unwrap().unwrap();
        assert_eq!(theirs.members, vec![fx.hanako], "she stays in 2000's group");
        assert_eq!(status_of(patch(1000, mine, serde_json::json!({"name": "友だち"})).await).await, StatusCode::OK);
        let parented = patch(1000, mine, serde_json::json!({"parent_group_ids": [fx.their_group]})).await;
        assert_eq!(status_of(parented).await, StatusCode::FORBIDDEN, "a child of 2000's group");

        let unassigned = super::unassign_people_from_person_groups(
            as_uid(1000),
            State(state.clone()),
            json_body(serde_json::json!({"person_ids": [fx.hanako]})),
        )
        .await;
        assert_eq!(status_of(unassigned).await, StatusCode::NO_CONTENT);
        assert_eq!(state.photo_store.get_person_group(fx.their_group).unwrap().unwrap().members, vec![fx.hanako]);
        assert_eq!(state.photo_store.get_person_group(mine).unwrap().unwrap().members, vec![fx.taro]);

        // 2000 may change its own group.
        assert_eq!(status_of(patch(2000, fx.their_group, serde_json::json!({"name": "家族"})).await).await, StatusCode::OK);

        // The list: 見えない (empty, no one's) is listed, so its id shows;
        // a parent that is not listed does not.
        let mut unshared = (*state.metadata.get_inode(11).unwrap().unwrap()).clone();
        unshared.acl.entries.clear();
        state.metadata.save_inode(std::sync::Arc::new(unshared)).unwrap();
        let listed = axum::response::IntoResponse::into_response(
            super::list_person_groups(as_uid(1000), State(state.clone())).await,
        );
        let body = axum::body::to_bytes(listed.into_body(), usize::MAX).await.unwrap();
        let groups = serde_json::from_slice::<Vec<serde_json::Value>>(&body).unwrap();
        let ids = groups.iter().map(|group| group["id"].as_i64().unwrap()).collect::<Vec<_>>();
        assert!(!ids.contains(&their_hidden) && !ids.contains(&fx.their_group), "{groups:?}");
        let listed_parent = groups.iter().find(|group| group["id"] == hidden_parent.id).unwrap();
        assert_eq!(listed_parent["child_group_ids"], serde_json::json!([]), "{listed_parent}");
    }

    /// PA-204: someone 2000 shared a photo with read-only cannot make the
    /// server rebuild its preview; 2000 can; a stranger gets 404.
    #[tokio::test]
    async fn rebuilding_what_a_photo_derives_needs_write() {
        use axum::extract::{Path, State};
        let fx = photo_people_fixture();
        let mut shared = (*fx.state.metadata.get_inode(11).unwrap().unwrap()).clone();
        shared
            .acl
            .entries
            .insert("1000".to_string(), vec![crate::common::inode::Permission::Read]);
        fx.state.metadata.save_inode(std::sync::Arc::new(shared)).unwrap();

        let regenerate = |uid: u32| {
            super::regenerate_asset_preview(as_uid(uid), Path(11), State(fx.state.clone()))
        };
        assert_eq!(status_of(regenerate(1000).await).await, StatusCode::FORBIDDEN);
        assert_eq!(status_of(regenerate(3000).await).await, StatusCode::NOT_FOUND);
        assert_eq!(status_of(regenerate(2000).await).await, StatusCode::ACCEPTED);
    }

    /// PA-59: a page is filled past the rows the viewer cannot see, and says
    /// where the next one starts.
    #[test]
    fn a_filtered_page_is_filled_and_says_where_to_go_on() {
        let rows = (0..10).collect::<Vec<i64>>();
        let fetch = |offset: i64, limit: i64| {
            Ok(rows.iter().copied().skip(offset as usize).take(limit as usize).collect())
        };
        let evens = |batch: Vec<i64>| batch.into_iter().map(|n| (n % 2 == 0).then_some(n)).collect();
        let (page, next, more) = super::fill_page(0, 3, fetch, evens).unwrap();
        assert_eq!((page, next, more), (vec![0, 2, 4], 5, true));
        let (page, next, more) = super::fill_page(next, 3, fetch, evens).unwrap();
        assert_eq!((page, next, more), (vec![6, 8], 10, false));
        let none = |batch: Vec<i64>| batch.into_iter().map(|_| None::<i64>).collect();
        assert_eq!(super::fill_page(0, 4, fetch, none).unwrap(), (Vec::new(), 10, false));
    }

    /// PA-59: following `next_offset` walks every cluster 1000 can see, one
    /// per page, and nothing else.
    #[tokio::test]
    async fn the_cluster_list_pages_through_what_the_user_sees() {
        use axum::extract::{Query, State};
        let fx = photo_people_fixture();
        let mut seen = Vec::new();
        let mut offset = 0;
        for _ in 0..10 {
            let query: super::PageQuery =
                serde_json::from_value(serde_json::json!({"limit": 1, "offset": offset})).unwrap();
            let response = axum::response::IntoResponse::into_response(
                super::list_face_clusters(super::PhotoAccess::owner_for_test(1000), State(fx.state.clone()), Query(query)).await,
            );
            let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let page: serde_json::Value = serde_json::from_slice(&body).unwrap();
            for cluster in page["clusters"].as_array().unwrap() {
                seen.push(cluster["id"].as_i64().unwrap());
            }
            offset = page["next_offset"].as_i64().unwrap();
            if !page["has_more"].as_bool().unwrap() {
                break;
            }
        }
        seen.sort_unstable();
        let mut expected = vec![fx.mine, fx.mixed_mine];
        expected.sort_unstable();
        assert_eq!(seen, expected);
    }

    /// SE-55: a query that is longer than the CLIP encoder takes (512
    /// characters), or holds more distinct tokens than anyone types, is
    /// refused at the door instead of being tokenised, matched against every
    /// retriever and scanned through the transcripts of 60 videos.
    #[tokio::test]
    async fn a_query_past_the_limits_is_refused_at_the_door() {
        use crate::api::test_support::{seed_photo_asset, test_state};
        use axum::extract::{Query, State};
        let state = test_state();
        seed_photo_asset(&state, 10, "a.jpg", "image", Some("病院"));
        let status_of = |response: axum::response::Response| response.status();
        let unified = |query: String| {
            let state = state.clone();
            async move {
                status_of(axum::response::IntoResponse::into_response(
                    super::search_unified::search_photos(
                        super::PhotoAccess::owner_for_test(1000),
                        State(state),
                        Query(Default::default()),
                        json_body(serde_json::json!({ "query": query })),
                    )
                    .await,
                ))
            }
        };
        let long_chars = "あ".repeat(513);
        // 301 different kanji in a row are 300 different bi-grams.
        let many_tokens: String = (0..301u32).filter_map(|n| char::from_u32(0x4E00 + n)).collect();
        assert!(many_tokens.chars().count() <= 512);
        for query in [long_chars, many_tokens, "x".repeat(200_000)] {
            assert_eq!(unified(query).await, axum::http::StatusCode::BAD_REQUEST);
        }
        // A query at the limit still searches.
        assert_ne!(unified("a".repeat(512)).await, axum::http::StatusCode::BAD_REQUEST);
    }

    /// security-review-fixes-2026-10-06.md SR-21: a page and its next_offset
    /// count only the photos the caller sees. 2000 keeps 30 private photos
    /// named "secret"; 1000 asking for that name gets nothing and an offset
    /// of 0, not 30. The face clusters and similarity groups page the same
    /// way.
    #[tokio::test]
    async fn a_search_does_not_count_photos_the_caller_cannot_see() {
        use crate::api::test_support::{seed_photo_asset, test_state};
        use axum::extract::{Query, State};
        let state = test_state();
        for ino in 40..70u64 {
            seed_photo_asset(&state, ino, &format!("secret-{ino}.jpg"), "image", Some("病院"));
            let mut inode = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
            inode.owner_uid = 2000;
            inode.mode = 0o600;
            state.metadata.save_inode(std::sync::Arc::new(inode)).unwrap();
        }
        seed_photo_asset(&state, 70, "mine.jpg", "image", Some("病院"));
        let body_of = |response: axum::response::Response| async move {
            let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
            serde_json::from_slice::<serde_json::Value>(&body).unwrap()
        };
        let search = |uid: u32, body: serde_json::Value| {
            let state = state.clone();
            async move {
                axum::response::IntoResponse::into_response(
                    super::search_unified::search_photos(super::PhotoAccess::owner_for_test(uid), State(state), Query(Default::default()), json_body(body))
                        .await,
                )
            }
        };

        let page = body_of(search(1000, serde_json::json!({"query": "secret"})).await).await;
        assert_eq!(page["assets"].as_array().unwrap().len(), 0);
        assert_eq!((page["next_offset"].as_i64(), page["has_more"].as_bool()), (Some(0), Some(false)), "{page}");
        let page = body_of(search(1000, serde_json::json!({"places": ["病院"], "limit": 2})).await).await;
        assert_eq!(page["assets"].as_array().unwrap().len(), 1);
        assert_eq!(page["assets"][0]["id"], 70);
        assert_eq!((page["next_offset"].as_i64(), page["has_more"].as_bool()), (Some(1), Some(false)), "{page}");
        let page = body_of(search(2000, serde_json::json!({"query": "secret"})).await).await;
        assert_eq!(page["assets"].as_array().unwrap().len(), 30, "the owner sees them");

        let unified = body_of(axum::response::IntoResponse::into_response(
            super::search_unified::search_photos(
                super::PhotoAccess::owner_for_test(1000),
                State(state.clone()),
                Query(Default::default()),
                json_body(serde_json::json!({"places": ["病院"], "limit": 5})),
            )
            .await,
        ))
        .await;
        assert_eq!(unified["assets"].as_array().unwrap().len(), 1, "{unified}");
        assert_eq!(unified["next_offset"], 1);

        // 30 clusters and a group of 2000's photos, one cluster of 1000's.
        for ino in 40..70i64 {
            state.photo_store.seed_face_for_tests(ino, &format!("face_secret_{ino}"));
        }
        let mine = state.photo_store.seed_face_for_tests(70, "face_mine");
        state.photo_store.seed_similarity_group_for_tests("theirs", &[40, 41]);
        let clusters = body_of(axum::response::IntoResponse::into_response(
            super::list_face_clusters(
                super::PhotoAccess::owner_for_test(1000),
                State(state.clone()),
                Query(serde_json::from_value(serde_json::json!({"limit": 2})).unwrap()),
            )
            .await,
        ))
        .await;
        assert_eq!(clusters["clusters"].as_array().map(Vec::len), Some(1));
        assert_eq!(clusters["clusters"][0]["id"], mine);
        assert_eq!((clusters["next_offset"].as_i64(), clusters["has_more"].as_bool()), (Some(1), Some(false)), "{clusters}");
        let groups = body_of(axum::response::IntoResponse::into_response(
            super::list_similarity_groups(
                super::PhotoAccess::owner_for_test(1000),
                State(state.clone()),
                Query(serde_json::from_value(serde_json::json!({})).unwrap()),
            )
            .await,
        ))
        .await;
        assert_eq!((groups["next_offset"].as_i64(), groups["groups"].as_array().map(Vec::len)), (Some(0), Some(0)), "{groups}");
    }

    #[test]
    fn video_previews_use_webm() {
        assert_eq!(photo_preview_extension("video"), Some("webm"));
        assert_eq!(photo_preview_content_type("video"), Some("video/webm"));
    }

    #[test]
    fn high_quality_derivative_is_limited_to_heic_extensions() {
        assert!(is_heic_extension("HEIC"));
        assert!(is_heic_extension(".heif"));
        assert!(is_heic_extension("HIF"));
        assert!(!is_heic_extension("jpg"));
        assert!(!is_heic_extension("avif"));
    }

    #[test]
    fn video_preview_scale_keeps_smaller_sources() {
        assert_eq!(
            video_preview_scale_filter(Some(640), Some(360)),
            "scale=trunc(iw/2)*2:trunc(ih/2)*2"
        );
    }

    #[test]
    fn video_preview_scale_limits_large_sources() {
        let filter = video_preview_scale_filter(Some(1920), Some(1080));
        assert!(filter.contains("1280:720"));
        assert!(filter.contains("force_original_aspect_ratio=decrease"));
    }

    #[test]
    fn video_preview_fps_caps_faster_sources() {
        assert_eq!(
            video_preview_fps_filter(Some(60.0)).as_deref(),
            Some("fps=30")
        );
    }

    #[test]
    fn video_preview_fps_keeps_slower_sources() {
        assert_eq!(video_preview_fps_filter(Some(29.97)), None);
        assert_eq!(video_preview_fps_filter(Some(30.0)), None);
    }

    #[test]
    fn the_preview_crf_means_the_same_on_both_encoders() {
        assert_eq!(video_preview_encoder_quality(VideoPreviewEncoder::LibvpxVp9, 30), 30);
        assert_eq!(video_preview_encoder_quality(VideoPreviewEncoder::Av1Nvenc, 30), 120);
        assert_eq!(video_preview_encoder_quality(VideoPreviewEncoder::Av1Nvenc, 63), 252);
    }

    #[test]
    fn video_preview_maps_only_the_primary_audio_stream() {
        let args = build_video_preview_args(VideoPreviewEncoder::LibvpxVp9, "scale=1280:720", 30);
        let mapped_streams = args
            .windows(2)
            .filter_map(|window| (window[0] == "-map").then_some(window[1].as_str()))
            .collect::<Vec<_>>();

        assert_eq!(mapped_streams, vec!["0:v:0", "0:a:0?"]);
    }

    /// The arguments between the input and the output: `imagemagick::run`
    /// adds the input (by its coder, as a descriptor) and the WebP output.
    #[test]
    fn legacy_image_preview_args_resize_and_quality() {
        let args = build_legacy_image_preview_args("png", 80, 1280).unwrap();
        assert!(args.iter().any(|arg| arg == "-auto-orient"));
        assert!(args.iter().any(|arg| arg == "-colorspace"));
        assert!(args.iter().any(|arg| arg == "sRGB"));
        assert!(args.iter().any(|arg| arg == "1280x1280>"));
        assert!(args.iter().any(|arg| arg == "80"));
        assert!(!args.iter().any(|arg| arg.contains(':') && arg.starts_with("webp:/")), "no output path");
        assert!(build_legacy_image_preview_args(".PSD", 80, 1280).is_some());
    }

    /// PA-154: no coder, no ImageMagick — SVG is drawn by rsvg-convert, and
    /// a name no coder reads is not handed over to be sniffed.
    #[test]
    fn legacy_image_preview_args_refuse_a_file_no_coder_reads() {
        assert!(build_legacy_image_preview_args("svg", 80, 1280).is_none());
        assert!(build_legacy_image_preview_args("txt", 80, 1280).is_none());
    }

    #[test]
    fn legacy_image_preview_args_allow_disable_resize() {
        let args = build_legacy_image_preview_args("png", 80, 0).unwrap();
        assert!(!args.iter().any(|arg| arg == "-resize"));
    }

    #[tokio::test]
    async fn preview_file_range_returns_partial_content_headers() {
        let path = std::env::temp_dir().join(format!(
            "rag-photo-preview-range-test-{}-{}",
            std::process::id(),
            1
        ));
        tokio::fs::write(&path, b"0123456789").await.unwrap();

        let mut headers = HeaderMap::new();
        headers.insert(header::RANGE, HeaderValue::from_static("bytes=2-5"));

        let response = serve_preview_file(&headers, &path, "video/webm", "private, max-age=86400")
            .await
            .unwrap();

        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            response.headers().get(header::CONTENT_RANGE).unwrap(),
            "bytes 2-5/10"
        );
        assert_eq!(response.headers().get(header::CONTENT_LENGTH).unwrap(), "4");
        assert_eq!(
            response.headers().get(header::ACCEPT_RANGES).unwrap(),
            "bytes"
        );
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "video/webm"
        );

        let _ = tokio::fs::remove_file(&path).await;
    }

    /// The coordinate sent to the geocoder (the setting's own answers are
    /// `common::external_services`'s test).
    #[test]
    fn a_coordinate_goes_with_five_decimals() {
        assert_eq!(super::coordinate_for_geocoder(35.681_236_789), "35.68124");
        assert_eq!(super::coordinate_for_geocoder(-139.767_125_1), "-139.76713");
    }

    /// SR-85: with external services off, opening the places list does not
    /// queue the photo's coordinates for the geocoder, and does not call
    /// them pending.
    #[tokio::test]
    async fn the_places_list_sends_nothing_with_external_services_off() {
        use crate::api::test_support::{seed_photo_asset, test_state};
        let state = test_state();
        seed_photo_asset(&state, 30, "tokyo.jpg", "image", None);
        let mut metadata = state.media_metadata_store.get_by_uuid("uuid-30").unwrap().unwrap();
        metadata.gps_lat = Some(35.681_236);
        metadata.gps_lon = Some(139.767_125);
        state.media_metadata_store.upsert(&metadata).unwrap();
        state
            .settings
            .save(&crate::common::settings::SettingsLayer {
                external_services: Some(rag_core::external_services::ExternalServices { enabled: false, ..Default::default() }),
                ..Default::default()
            })
            .unwrap();
        let response = axum::response::IntoResponse::into_response(
            super::list_place_options(super::PhotoAccess::owner_for_test(1000), axum::extract::State(state.clone())).await,
        );
        assert_eq!(response.status(), StatusCode::OK);
        let body = axum::body::to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["geo_asset_total"], 1, "{body}");
        assert_eq!(body["pending_geocode"], 0, "{body}");
        assert!(!state.place_names.is_resolving("35.681236:139.767125"));
    }

    #[test]
    fn reverse_geocoded_place_label_prefers_locality_parts() {
        let mut address = HashMap::new();
        address.insert("suburb".to_string(), "Shibuya".to_string());
        address.insert("city".to_string(), "Tokyo".to_string());
        address.insert("country".to_string(), "Japan".to_string());
        let result = NominatimReverseResponse {
            name: None,
            category: None,
            display_name: Some("Shibuya, Tokyo, Japan".to_string()),
            address,
        };

        assert_eq!(
            build_reverse_geocoded_place_label(&result).as_deref(),
            Some("Shibuya, Tokyo, Japan")
        );
    }

    #[test]
    fn reverse_geocoded_place_label_prefers_facility_name() {
        let mut address = HashMap::new();
        address.insert("suburb".to_string(), "Yoyogi".to_string());
        address.insert("city".to_string(), "Shibuya".to_string());
        let poi = NominatimReverseResponse {
            name: Some("Yoyogi Park".to_string()),
            category: Some("leisure".to_string()),
            display_name: Some("Yoyogi Park, Shibuya, Tokyo, Japan".to_string()),
            address: address.clone(),
        };
        assert_eq!(
            build_reverse_geocoded_place_label(&poi).as_deref(),
            Some("Yoyogi Park, Shibuya")
        );

        // Road names are worse labels than the neighbourhood.
        let road = NominatimReverseResponse {
            name: Some("Route 16".to_string()),
            category: Some("highway".to_string()),
            display_name: None,
            address,
        };
        assert_eq!(
            build_reverse_geocoded_place_label(&road).as_deref(),
            Some("Yoyogi, Shibuya")
        );
    }

    #[test]
    fn reverse_geocoded_full_address_builds_japanese_postal_address() {
        let address = HashMap::from([
            ("country_code".to_string(), "jp".to_string()),
            ("state".to_string(), "東京都".to_string()),
            ("city".to_string(), "千代田区".to_string()),
            ("suburb".to_string(), "千代田".to_string()),
            ("house_number".to_string(), "1-1".to_string()),
            ("postcode".to_string(), "100-8111".to_string()),
        ]);
        let result = NominatimReverseResponse {
            name: Some("皇居".to_string()),
            category: Some("historic".to_string()),
            display_name: Some("皇居, 千代田1-1, 千代田区, 東京都, 100-8111, 日本".to_string()),
            address,
        };

        assert_eq!(
            build_reverse_geocoded_full_address(&result).as_deref(),
            Some("東京都千代田区千代田1-1")
        );
    }

    #[test]
    fn a_tokyo_ward_hit_without_a_state_still_names_the_prefecture() {
        // The shape Nominatim actually returns inside the 23 wards: no
        // `state`, the prefecture only as an ISO 3166-2 code.
        let address = HashMap::from([
            ("neighbourhood".to_string(), "丸の内一丁目".to_string()),
            ("quarter".to_string(), "丸の内".to_string()),
            ("city".to_string(), "千代田区".to_string()),
            ("ISO3166-2-lvl4".to_string(), "JP-13".to_string()),
            ("postcode".to_string(), "100-0005".to_string()),
            ("country".to_string(), "日本".to_string()),
            ("country_code".to_string(), "jp".to_string()),
        ]);
        let result = NominatimReverseResponse {
            name: Some("東京駅".to_string()),
            category: Some("railway".to_string()),
            display_name: None,
            address,
        };
        let full = build_reverse_geocoded_full_address(&result).expect("address");
        assert!(full.starts_with("東京都千代田区"), "{full}");

        // Hokkaido is 01 and Okinawa 47: the table is not off by one.
        for (code, name) in [("JP-01", "北海道"), ("JP-47", "沖縄県"), ("JP-26", "京都府")] {
            let address = HashMap::from([
                ("city".to_string(), "中央区".to_string()),
                ("ISO3166-2-lvl4".to_string(), code.to_string()),
                ("country_code".to_string(), "jp".to_string()),
            ]);
            let result = NominatimReverseResponse {
                name: None,
                category: None,
                display_name: None,
                address,
            };
            let full = build_reverse_geocoded_full_address(&result).expect("address");
            assert!(full.starts_with(name), "{code}: {full}");
        }
    }
}


