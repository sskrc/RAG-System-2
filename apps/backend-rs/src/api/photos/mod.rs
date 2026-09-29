use super::util::{check_visible, ensure_internal_request, extract_uid};
use crate::common::config::{
    Config, DEFAULT_PHOTO_HEIC_HIGH_QUALITY_ENABLED, DEFAULT_PHOTO_PREVIEW_MAX_EDGE,
    DEFAULT_PHOTO_PREVIEW_VIDEO_CRF, DEFAULT_PHOTO_PREVIEW_WEBP_QUALITY,
};
use crate::common::event::{FsEvent, PhotoEvent};
use crate::common::inode::{FileKind, Inode};
use crate::common::media_types::media_kind_for_name;
use crate::stores::config_store::ConfigStore;
use crate::stores::media_metadata::ensure_media_metadata;
use crate::workers::photo_similarity_worker::PhotoSimilarityJob;
use crate::stores::photo_store::{
    geocode_cache_key, AssetVisibilityFilter, CatalogScope, PhotoAlbum, PhotoAsset, PhotoAssetFace,
    PhotoAssetQuery, PhotoAssetUpsert, PhotoGeocodeMetadata, PhotoGpsBounds, PhotoIndexResult,
    PhotoPerson, PhotoSimilarityGroup, PhotoStore,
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
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::fs::File;
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;
use tokio_util::io::ReaderStream;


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

#[derive(Debug, Deserialize)]
pub struct ListAssetsQuery {
    pub media_type: Option<String>,
    pub q: Option<String>,
    pub camera: Option<String>,
    pub place: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub dir_prefix: Option<String>,
    pub person_id: Option<String>,
    pub person_match: Option<String>,
    pub cluster_id: Option<String>,
    pub cluster_key: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}
#[derive(Debug, Deserialize)]
pub struct ListCameraOptionsQuery {
    pub q: Option<String>,
}
#[derive(Debug, Serialize)]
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
    pub match_frame_ms: Option<i64>,
}
#[derive(Debug, Serialize)]
pub struct PhotoAssetListResponse {
    pub assets: Vec<PhotoAssetResponse>,
}
#[derive(Debug, Serialize)]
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
pub struct PhotoPlaceOptionResponse {
    pub key: String,
    pub label: String,
    pub display_label: String,
    // Raw EXIF place labels merged into this place. Coordinate-like labels
    // from different shots of the same spot resolve to one display label, so
    // filtering the place's photos needs every underlying raw label.
    pub labels: Vec<String>,
    pub asset_count: i64,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub cover: Option<PhotoAssetResponse>,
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
pub struct PhotoPlacesResponse {
    pub places: Vec<PhotoPlaceOptionResponse>,
    pub geo_assets: Vec<PhotoGeoAssetResponse>,
    pub geo_asset_total: i64,
    // GPS coordinates still waiting on background reverse geocoding; the
    // client can refetch until this drops to zero.
    pub pending_geocode: i64,
}
#[derive(Debug, Serialize)]
pub struct PhotoClusterFaceResponse {
    pub face: PhotoAssetFace,
    pub asset: PhotoAssetResponse,
}
#[derive(Debug, Serialize)]
pub struct PhotoClusterFacesResponse {
    pub faces: Vec<PhotoClusterFaceResponse>,
}
#[derive(Debug, Deserialize, Default)]
pub struct SearchPhotosRequest {
    pub query: Option<String>,
    pub media_type: Option<String>,
    pub camera: Option<String>,
    #[serde(default)]
    pub cameras: Vec<String>,
    pub camera_match: Option<String>,
    pub place: Option<String>,
    #[serde(default)]
    pub places: Vec<String>,
    pub place_match: Option<String>,
    pub gps_bounds: Option<GpsBoundsRequest>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    #[serde(default)]
    pub dir_prefixes: Vec<String>,
    #[serde(default)]
    pub person_ids: Vec<i64>,
    pub person_match: Option<String>,
    #[serde(default)]
    pub cluster_ids: Vec<i64>,
    #[serde(default)]
    pub cluster_keys: Vec<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}
#[derive(Debug, Serialize)]
pub struct PhotoSearchResponse {
    pub assets: Vec<PhotoAssetResponse>,
    pub resolved_people: Vec<PhotoPerson>,
    pub cluster_keys: Vec<String>,
    // DB offset consumed to build this page; pass back as `offset` to page.
    pub next_offset: i64,
    pub has_more: bool,
}
#[derive(Debug, Serialize)]
pub struct PhotoSummaryResponse {
    pub asset_count: usize,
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
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct GpsBoundsRequest {
    pub min_lat: f64,
    pub max_lat: f64,
    pub min_lon: f64,
    pub max_lon: f64,
}
impl From<GpsBoundsRequest> for PhotoGpsBounds {
    fn from(value: GpsBoundsRequest) -> Self {
        let (min_lat, max_lat) = if value.min_lat <= value.max_lat {
            (value.min_lat, value.max_lat)
        } else {
            (value.max_lat, value.min_lat)
        };
        PhotoGpsBounds {
            min_lat: min_lat.clamp(-90.0, 90.0),
            max_lat: max_lat.clamp(-90.0, 90.0),
            // Longitude order is preserved: min > max means the area crosses
            // the antimeridian.
            min_lon: value.min_lon.clamp(-180.0, 180.0),
            max_lon: value.max_lon.clamp(-180.0, 180.0),
        }
    }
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
pub struct CreatePersonRequest {
    pub display_name: String,
    #[serde(default)]
    pub is_unnamed: bool,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub cluster_ids: Vec<i64>,
}
#[derive(Debug, Deserialize)]
pub struct PatchPersonRequest {
    pub display_name: Option<String>,
    pub aliases: Option<Vec<String>>,
    pub primary_cluster_id: Option<i64>,
    pub cluster_ids: Option<Vec<i64>>,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreatePersonGroupRequest {
    pub name: String,
    pub description: Option<String>,
    #[serde(default)]
    pub parent_group_ids: Vec<i64>,
    #[serde(default)]
    pub members: Vec<i64>,
    #[serde(default)]
    pub exclusive_members: bool,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PatchPersonGroupRequest {
    pub name: Option<String>,
    pub description: Option<String>,
    pub parent_group_ids: Option<Vec<i64>>,
    pub members: Option<Vec<i64>>,
    #[serde(default)]
    pub exclusive_members: bool,
}
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MovePeopleToPersonGroupRequest {
    #[serde(default)]
    pub person_ids: Vec<i64>,
}
#[derive(Debug, Deserialize)]
pub struct MergePersonRequest {
    pub target_person_id: i64,
}
#[derive(Debug, Deserialize)]
pub struct AssignClusterRequest {
    pub person_id: i64,
    pub relation: Option<String>,
}
#[derive(Debug, Deserialize)]
pub struct FaceMoveRequest {
    pub target_cluster_id: Option<i64>,
    pub note: Option<String>,
}
#[derive(Debug, Deserialize)]
pub struct FaceActionRequest {
    pub note: Option<String>,
}
#[derive(Debug, Deserialize)]
pub struct MergeClustersRequest {
    pub target_cluster_id: i64,
    #[serde(default)]
    pub source_cluster_ids: Vec<i64>,
    pub note: Option<String>,
}
#[derive(Debug, Deserialize)]
pub struct SplitFacesRequest {
    #[serde(default)]
    pub face_ids: Vec<i64>,
    pub note: Option<String>,
}
#[derive(Debug, Deserialize)]
pub struct SimilarityQuery {
    pub status: Option<String>,
    pub limit: Option<i64>,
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
#[derive(Debug, Deserialize)]
pub struct PatchSimilarityGroupRequest {
    pub status: String,
}
#[derive(Debug, Serialize)]
pub struct PhotoDirectoryNode {
    pub path: String,
    pub parent_path: Option<String>,
    pub name: String,
    pub depth: usize,
    pub asset_count: usize,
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
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.photo_explorer_enabled)
        .unwrap_or(true);
    if enabled {
        Ok(())
    } else {
        Err((StatusCode::NOT_FOUND, "Photo Explorer is disabled").into_response())
    }
}
fn asset_response(asset: PhotoAsset) -> PhotoAssetResponse {
    // Version the derivative URLs so clients holding an updated asset (SSE or
    // refetch) get a different URL after regeneration and re-request the image
    // instead of reusing the stale browser cache entry.
    let version = asset.derivative_updated_at.unwrap_or(0);
    let preview_url = format!("/api/fs/photos/assets/{}/preview?v={}", asset.id, version);
    let high_quality_url = is_heic_asset(&asset).then(|| {
        format!(
            "/api/fs/photos/assets/{}/high-quality?v={}",
            asset.id, version
        )
    });
    PhotoAssetResponse {
        thumbnail_url: format!("/api/fs/files/{}/thumbnail?v={}", asset.file_uuid, version),
        content_url: format!("/api/fs/files/{}", asset.file_uuid),
        preview_url,
        high_quality_url,
        asset,
        match_frame_ms: None,
    }
}
fn similarity_group_response(group: PhotoSimilarityGroup) -> PhotoSimilarityGroupResponse {
    let items = group
        .items
        .into_iter()
        .map(|item| PhotoSimilarityItemResponse {
            asset: asset_response(item.asset),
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
        group_key: group.group_key,
        reason: group.reason,
        time_window_seconds: group.time_window_seconds,
        representative_asset_id,
        score: group.score,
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
        build_reverse_geocoded_place_label, build_video_preview_args, coordinate_like_place_label,
        is_heic_extension, photo_preview_content_type, photo_preview_extension,
        resolve_preview_range, serve_preview_file,
        video_preview_encoder_quality, video_preview_fps_filter, video_preview_scale_filter,
        NominatimReverseResponse, PreviewRange, VideoPreviewEncoder,
    };
    use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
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
            super::resolve_people_from_query(&state, query, uid)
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

    #[test]
    fn video_previews_use_webm() {
        assert_eq!(photo_preview_extension("video"), Some("webm"));
        assert_eq!(photo_preview_content_type("video"), Some("video/webm"));
    }

    #[test]
    fn high_quality_derivative_is_limited_to_heic_extensions() {
        assert!(is_heic_extension("HEIC"));
        assert!(is_heic_extension(".heif"));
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

    /// A stored 80 from the old 0..=100 field is what VP9 always made of it.
    #[test]
    fn an_old_out_of_range_crf_reads_as_the_largest() {
        assert_eq!(video_preview_encoder_quality(VideoPreviewEncoder::LibvpxVp9, 80), 63);
        assert_eq!(crate::common::config::clamp_photo_preview_video_crf(80), 63);
    }

    #[test]
    fn video_preview_maps_only_the_primary_audio_stream() {
        let args = build_video_preview_args(
            VideoPreviewEncoder::LibvpxVp9,
            "/input.mov",
            "/output.webm",
            "scale=1280:720",
            30,
        );
        let mapped_streams = args
            .windows(2)
            .filter_map(|window| (window[0] == "-map").then_some(window[1].as_str()))
            .collect::<Vec<_>>();

        assert_eq!(mapped_streams, vec!["0:v:0", "0:a:0?"]);
    }

    #[test]
    fn legacy_image_preview_args_resize_and_quality() {
        let args = build_legacy_image_preview_args("/input.png", "/output.webp", "png", 80, 1280);
        assert_eq!(args.first().map(String::as_str), Some("/input.png"));
        assert!(args.iter().any(|arg| arg == "-auto-orient"));
        assert!(args.iter().any(|arg| arg == "-colorspace"));
        assert!(args.iter().any(|arg| arg == "sRGB"));
        assert!(args.iter().any(|arg| arg == "1280x1280>"));
        assert!(args.iter().any(|arg| arg == "80"));
        assert!(args.iter().any(|arg| arg == "webp:/output.webp"));
    }

    #[test]
    fn legacy_image_preview_args_use_first_frame_for_multipage_sources() {
        let args = build_legacy_image_preview_args("/input.psd", "/output.webp", "psd", 80, 1280);
        assert_eq!(args.first().map(String::as_str), Some("/input.psd[0]"));
        assert!(args.iter().any(|arg| arg == "webp:/output.webp"));
    }

    #[test]
    fn legacy_image_preview_args_allow_disable_resize() {
        let args = build_legacy_image_preview_args("/input.png", "/output.webp", "png", 80, 0);
        assert!(!args.iter().any(|arg| arg == "-resize"));
    }

    #[test]
    fn preview_range_parser_handles_partial_and_unsatisfiable_ranges() {
        match resolve_preview_range(Some("bytes=2-5"), 10) {
            PreviewRange::Partial { start, end } => {
                assert_eq!(start, 2);
                assert_eq!(end, 5);
            }
            other => panic!(
                "unexpected range result: {:?}",
                std::mem::discriminant(&other)
            ),
        }

        assert!(matches!(
            resolve_preview_range(Some("bytes=20-"), 10),
            PreviewRange::NotSatisfiable
        ));
        assert!(matches!(
            resolve_preview_range(None, 10),
            PreviewRange::Full
        ));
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

    #[test]
    fn coordinate_like_place_label_detects_coordinate_strings() {
        assert!(coordinate_like_place_label(
            "35 deg 39' 43.0\" N, 139 deg 41' 30.0\" E"
        ));
        assert!(coordinate_like_place_label("+35.6895+139.6917/"));
        assert!(!coordinate_like_place_label("Tokyo"));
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


