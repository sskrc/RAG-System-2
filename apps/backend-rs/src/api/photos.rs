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
    geocode_cache_key, PhotoAlbum, PhotoAsset, PhotoAssetFace, PhotoAssetQuery, PhotoAssetUpsert,
    PhotoGeocodeMetadata, PhotoGpsBounds, PhotoIndexResult, PhotoPerson, PhotoSimilarityGroup,
    PhotoStore,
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

const NOMINATIM_REVERSE_ENDPOINT: &str = "https://nominatim.openstreetmap.org/reverse";
const NOMINATIM_USER_AGENT: &str = "RAG-System photo places reverse geocoder";

static NOMINATIM_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
static PLACE_GEOCODE_CACHE: OnceLock<Mutex<HashMap<String, PhotoGeocodeMetadata>>> =
    OnceLock::new();
static PLACE_LABEL_INFLIGHT: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static PLACE_LABEL_CACHE_HYDRATED: OnceLock<()> = OnceLock::new();
static NOMINATIM_SERIAL_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();

#[derive(Debug, Deserialize)]
struct NominatimReverseResponse {
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    display_name: Option<String>,
    #[serde(default)]
    address: HashMap<String, String>,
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

#[derive(Debug, Deserialize)]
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

#[derive(Debug, Deserialize)]
pub struct SemanticSearchPhotosRequest {
    pub query: String,
    pub limit: Option<usize>,
    pub camera: Option<String>,
    pub place: Option<String>,
    pub date_from: Option<String>,
    pub date_to: Option<String>,
    pub gps_bounds: Option<GpsBoundsRequest>,
    #[serde(default)]
    pub person_ids: Vec<i64>,
    pub person_match: Option<String>,
    #[serde(default)]
    pub cluster_ids: Vec<i64>,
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

pub async fn reindex_asset(
    headers: axum::http::HeaderMap,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if !asset_visible_in_photo_index(&state, &asset, uid) {
        return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
    }
    if queue_photo_index(&state, &asset).await {
        if let Ok(Some(updated)) = state.photo_store.get_asset(asset.id) {
            emit_photo_asset_changed(&state, &updated, "reindex_queued");
        }
        StatusCode::ACCEPTED.into_response()
    } else {
        (
            StatusCode::BAD_GATEWAY,
            "Failed to enqueue photo index task",
        )
            .into_response()
    }
}

pub async fn regenerate_asset_preview(
    headers: axum::http::HeaderMap,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let derivative_enabled = state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.photo_derivative_generation_enabled)
        .unwrap_or(true);
    if !derivative_enabled {
        return (
            StatusCode::NOT_FOUND,
            "Photo derivative generation is disabled",
        )
            .into_response();
    }

    let uid = extract_uid(&headers);
    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if !asset_visible_in_photo_index(&state, &asset, uid) {
        return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
    }

    remove_cached_photo_previews(&state.storage, &asset.file_uuid).await;
    let _ = state
        .photo_store
        .mark_asset_derivative_status(asset.id, "generating", None);
    if let Ok(Some(updated)) = state.photo_store.get_asset(asset.id) {
        emit_photo_asset_changed(&state, &updated, "preview_regenerating");
    }

    match ensure_cached_photo_preview(
        &state.storage,
        state.metadata.as_ref(),
        &state.config_store,
        &asset,
        true,
    )
    .await
    {
        Ok(Some(_)) => {
            let _ = state
                .photo_store
                .mark_asset_derivative_status(asset.id, "ready", None);
            if let Ok(Some(updated)) = state.photo_store.get_asset(asset.id) {
                emit_photo_asset_changed(&state, &updated, "preview_ready");
                (StatusCode::OK, Json(asset_response(updated))).into_response()
            } else {
                StatusCode::OK.into_response()
            }
        }
        Ok(None) => {
            let error = "Original file not found";
            let _ =
                state
                    .photo_store
                    .mark_asset_derivative_status(asset.id, "missing", Some(error));
            (StatusCode::NOT_FOUND, error).into_response()
        }
        Err(e) => {
            let _ = state
                .photo_store
                .mark_asset_derivative_status(asset.id, "error", Some(&e));
            (StatusCode::UNSUPPORTED_MEDIA_TYPE, e).into_response()
        }
    }
}

pub async fn apply_asset_index_result(
    headers: axum::http::HeaderMap,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<PhotoIndexResult>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    if let Err(response) = ensure_internal_request(&headers, &state) {
        return response;
    }

    match state.photo_store.apply_index_result(asset_id, payload) {
        Ok(summary) => {
            emit_photo_asset_changed(&state, &summary.asset, "index_result");
            emit_photo_people_changed_for_asset(&state, Some(summary.asset.id), "index_result");
            queue_photo_similarity_refresh(&state, summary.asset.id);
            (StatusCode::OK, Json(summary)).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn list_assets(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Query(query): Query<ListAssetsQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let assets = match state.photo_store.list_assets(PhotoAssetQuery {
        media_type: query.media_type,
        q: query.q,
        file_uuids: Vec::new(),
        camera: query.camera,
        cameras: Vec::new(),
        camera_match_all: false,
        place: query.place,
        places: Vec::new(),
        place_match_all: false,
        gps_bounds: None,
        date_from: query.date_from,
        date_to: query.date_to,
        dir_prefixes: query
            .dir_prefix
            .map(|value| vec![value])
            .unwrap_or_default(),
        person_ids: parse_i64_list(query.person_id),
        person_match_all: is_match_all(query.person_match.as_deref()),
        person_id_groups: Vec::new(),
        cluster_ids: parse_i64_list(query.cluster_id),
        cluster_keys: parse_string_list(query.cluster_key),
        album_id: None,
        album_owner_uid: None,
        index_uid: Some(uid),
        limit: query.limit.unwrap_or(120),
        offset: query.offset.unwrap_or(0),
    }) {
        Ok(assets) => assets,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    let visible = assets
        .into_iter()
        .filter(|asset| asset_visible(&state, asset, uid))
        .map(asset_response)
        .collect::<Vec<_>>();
    (
        StatusCode::OK,
        Json(PhotoAssetListResponse { assets: visible }),
    )
        .into_response()
}

pub async fn get_asset(
    headers: axum::http::HeaderMap,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if !asset_visible_in_photo_index(&state, &asset, uid) {
        return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
    }
    let faces = match state.photo_store.list_asset_faces(asset.id) {
        Ok(faces) => faces,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    (
        StatusCode::OK,
        Json(PhotoAssetDetailResponse {
            asset: asset_response(asset),
            faces,
        }),
    )
        .into_response()
}

pub async fn get_asset_by_file_uuid(
    headers: axum::http::HeaderMap,
    Path(file_uuid): Path<String>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let assets = match state.photo_store.list_assets_by_file_uuid(&file_uuid) {
        Ok(assets) => assets,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let Some(asset) = assets
        .into_iter()
        .find(|asset| asset_visible_in_photo_index(&state, asset, uid))
    else {
        return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
    };
    let faces = match state.photo_store.list_asset_faces(asset.id) {
        Ok(faces) => faces,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    (
        StatusCode::OK,
        Json(PhotoAssetDetailResponse {
            asset: asset_response(asset),
            faces,
        }),
    )
        .into_response()
}

pub async fn preview_asset(
    headers: axum::http::HeaderMap,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let derivative_enabled = state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.photo_derivative_generation_enabled)
        .unwrap_or(true);
    if !derivative_enabled {
        return (
            StatusCode::NOT_FOUND,
            "Photo derivative generation is disabled",
        )
            .into_response();
    }

    let uid = extract_uid(&headers);
    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if !asset_visible_in_photo_index(&state, &asset, uid) {
        return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
    }
    let content_type = match photo_preview_content_type(&asset.media_type) {
        Some(content_type) => content_type,
        None => {
            return (StatusCode::UNSUPPORTED_MEDIA_TYPE, "Unsupported media type").into_response()
        }
    };

    let _ = state
        .photo_store
        .mark_asset_derivative_status(asset.id, "generating", None);
    match ensure_cached_photo_preview(
        &state.storage,
        state.metadata.as_ref(),
        &state.config_store,
        &asset,
        false,
    )
    .await
    {
        Ok(Some(path)) => {
            match serve_preview_file(&headers, path.as_path(), content_type, "private, no-cache")
                .await
            {
                Ok(response) => {
                    let _ = state
                        .photo_store
                        .mark_asset_derivative_status(asset.id, "ready", None);
                    response.into_response()
                }
                Err((status, message)) => {
                    let _ = state.photo_store.mark_asset_derivative_status(
                        asset.id,
                        "error",
                        Some(&message),
                    );
                    (status, message).into_response()
                }
            }
        }
        Ok(None) => {
            let error = "Original file not found";
            let _ =
                state
                    .photo_store
                    .mark_asset_derivative_status(asset.id, "missing", Some(error));
            (StatusCode::NOT_FOUND, error).into_response()
        }
        Err(e) => {
            let _ = state
                .photo_store
                .mark_asset_derivative_status(asset.id, "error", Some(&e));
            (StatusCode::UNSUPPORTED_MEDIA_TYPE, e).into_response()
        }
    }
}

pub async fn high_quality_asset(
    headers: axum::http::HeaderMap,
    Path(asset_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    if !photo_heic_high_quality_enabled(&state.config_store) {
        return (
            StatusCode::NOT_FOUND,
            "HEIC high-quality PNG generation is disabled",
        )
            .into_response();
    }

    let uid = extract_uid(&headers);
    let asset = match state.photo_store.get_asset(asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        Err(error) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
        }
    };
    if !asset_visible_in_photo_index(&state, &asset, uid) {
        return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
    }
    if !is_heic_asset(&asset) {
        return (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "High-quality PNG is only available for HEIC images",
        )
            .into_response();
    }

    match ensure_cached_photo_heic_high_quality(&state.storage, state.metadata.as_ref(), &asset)
        .await
    {
        Ok(Some(path)) => {
            match serve_preview_file(&headers, &path, "image/png", "private, no-cache").await {
                Ok(response) => response.into_response(),
                Err((status, message)) => (status, message).into_response(),
            }
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Original file not found").into_response(),
        Err(error) => (StatusCode::UNSUPPORTED_MEDIA_TYPE, error).into_response(),
    }
}

pub async fn get_face_thumbnail(
    headers: axum::http::HeaderMap,
    Path(face_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let face = match state.photo_store.get_face(face_id) {
        Ok(Some(face)) => face,
        Ok(None) => return (StatusCode::NOT_FOUND, "Face not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let asset = match state.photo_store.get_asset(face.asset_id) {
        Ok(Some(asset)) => asset,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    if !asset_visible_in_photo_index(&state, &asset, uid) {
        return (StatusCode::NOT_FOUND, "Face not found").into_response();
    }
    let is_heic = asset.media_type == "image"
        && matches!(
            asset
                .extension
                .trim_start_matches('.')
                .to_ascii_lowercase()
                .as_str(),
            "heic" | "heif"
        );

    let crop_paths = state
        .storage
        .get_photo_face_thumbnail_paths(&asset.file_uuid, face.id);
    for path in &crop_paths {
        if path.exists() {
            if is_heic && !crate::common::thumbnail::heic_primary_cache_marker_path(path).exists() {
                continue;
            }
            if let Ok(file) = File::open(path).await {
                let stream = ReaderStream::new(file);
                return axum::response::Response::builder()
                    .header(header::CONTENT_TYPE, "image/webp")
                    .header(header::CACHE_CONTROL, "private, max-age=86400")
                    .body(Body::from_stream(stream))
                    .unwrap()
                    .into_response();
            }
        }
    }

    let derivative_enabled = state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.photo_derivative_generation_enabled)
        .unwrap_or(true);
    if !derivative_enabled {
        return (
            StatusCode::NOT_FOUND,
            "Photo derivative generation is disabled",
        )
            .into_response();
    }

    let read_path = state
        .storage
        .get_read_path(&asset.file_uuid)
        .or_else(|| state.metadata.get_local_path(asset.ino));
    let Some(read_path) = read_path else {
        return (StatusCode::NOT_FOUND, "Original file not found").into_response();
    };

    let Some(data) = generate_face_thumbnail_data(
        read_path,
        asset.extension.clone(),
        asset.media_type.clone(),
        face,
    )
    .await
    else {
        return (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Face thumbnail generation failed",
        )
            .into_response();
    };

    for path in &crop_paths {
        if let Some(parent) = path.parent() {
            let _ = tokio::fs::create_dir_all(parent).await;
        }
        if tokio::fs::write(path, &data).await.is_ok() && is_heic {
            let marker = crate::common::thumbnail::heic_primary_cache_marker_path(path);
            let _ = tokio::fs::write(marker, b"").await;
        }
    }

    axum::response::Response::builder()
        .header(header::CONTENT_TYPE, "image/webp")
        .header(header::CACHE_CONTROL, "private, max-age=86400")
        .body(Body::from(data))
        .unwrap()
        .into_response()
}

pub async fn search_assets(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<SearchPhotosRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let query_text = payload.query.clone().unwrap_or_default();
    let resolved_people = resolve_people_from_query(&state, &query_text);
    let mut person_ids = payload.person_ids;
    let mut cluster_keys = payload.cluster_keys;
    for person in &resolved_people {
        person_ids.push(person.id);
        cluster_keys.extend(person.cluster_keys.clone());
    }
    person_ids.sort_unstable();
    person_ids.dedup();
    cluster_keys.sort();
    cluster_keys.dedup();

    let page_size = payload.limit.unwrap_or(120).clamp(1, 500);
    let base_query = PhotoAssetQuery {
        media_type: payload.media_type,
        q: payload.query,
        file_uuids: Vec::new(),
        camera: payload.camera,
        cameras: payload.cameras,
        camera_match_all: is_match_all(payload.camera_match.as_deref()),
        place: payload.place,
        places: payload.places,
        place_match_all: is_match_all(payload.place_match.as_deref()),
        gps_bounds: payload.gps_bounds.map(PhotoGpsBounds::from),
        date_from: payload.date_from,
        date_to: payload.date_to,
        dir_prefixes: payload.dir_prefixes,
        person_ids,
        person_match_all: is_match_all(payload.person_match.as_deref()),
        person_id_groups: Vec::new(),
        cluster_ids: payload.cluster_ids,
        cluster_keys: cluster_keys.clone(),
        album_id: None,
        album_owner_uid: None,
        index_uid: Some(uid),
        limit: page_size,
        offset: 0,
    };

    // ACL visibility is decided per inode after the SQL query, so one DB page
    // can shrink below `page_size` after filtering and the client would read
    // the short page as end-of-list. Keep scanning further DB pages until the
    // response page is full or the rows run out, and report the consumed DB
    // offset so the next page continues from the right row.
    const MAX_SCAN_ROWS: i64 = 10_000;
    let mut next_offset = payload.offset.unwrap_or(0).max(0);
    let mut scanned: i64 = 0;
    let mut visible: Vec<PhotoAssetResponse> = Vec::new();
    let mut has_more = false;
    'scan: loop {
        let mut query = base_query.clone();
        query.offset = next_offset;
        let batch = match state.photo_store.list_assets(query) {
            Ok(batch) => batch,
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        };
        let batch_len = batch.len() as i64;
        for (index, asset) in batch.into_iter().enumerate() {
            if !asset_visible(&state, &asset, uid) {
                continue;
            }
            visible.push(asset_response(asset));
            if visible.len() as i64 >= page_size {
                let consumed = index as i64 + 1;
                next_offset += consumed;
                has_more = consumed < batch_len || batch_len >= page_size;
                break 'scan;
            }
        }
        next_offset += batch_len;
        scanned += batch_len;
        if batch_len < page_size {
            break;
        }
        if scanned >= MAX_SCAN_ROWS {
            // Cap the per-request scan; the client resumes from next_offset.
            has_more = true;
            break;
        }
    }
    (
        StatusCode::OK,
        Json(PhotoSearchResponse {
            assets: visible,
            resolved_people,
            cluster_keys,
            next_offset,
            has_more,
        }),
    )
        .into_response()
}

fn semantic_filters_match(asset: &PhotoAsset, payload: &SemanticSearchPhotosRequest) -> bool {
    if let Some(camera) = payload
        .camera
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let haystack = [
            asset.camera_make.as_deref(),
            asset.camera_model.as_deref(),
            asset.lens_model.as_deref(),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
        if !haystack.contains(&camera.to_lowercase()) {
            return false;
        }
    }
    if let Some(place) = payload
        .place
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        let haystack = [
            asset.place_label.as_deref(),
            Some(asset.virtual_path.as_str()),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
        if !haystack.contains(&place.to_lowercase()) {
            return false;
        }
    }
    if let Some(date_from) = payload
        .date_from
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        match asset.captured_at.as_deref() {
            Some(captured) if captured >= date_from => {}
            _ => return false,
        }
    }
    if let Some(date_to) = payload
        .date_to
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        match asset.captured_at.as_deref() {
            // captured_at is a full timestamp; compare on the date prefix so
            // photos taken during the last day stay included.
            Some(captured) if captured.get(..10).unwrap_or(captured) <= date_to => {}
            _ => return false,
        }
    }
    if let Some(bounds) = payload.gps_bounds.map(PhotoGpsBounds::from) {
        let (Some(lat), Some(lon)) = (asset.gps_lat, asset.gps_lon) else {
            return false;
        };
        if lat < bounds.min_lat || lat > bounds.max_lat {
            return false;
        }
        let lon_ok = if bounds.min_lon <= bounds.max_lon {
            lon >= bounds.min_lon && lon <= bounds.max_lon
        } else {
            lon >= bounds.min_lon || lon <= bounds.max_lon
        };
        if !lon_ok {
            return false;
        }
    }
    true
}

fn requested_ids_match(requested: &[i64], available: &HashSet<i64>, require_all: bool) -> bool {
    if requested.is_empty() {
        return true;
    }
    if require_all {
        requested.iter().all(|id| available.contains(id))
    } else {
        requested.iter().any(|id| available.contains(id))
    }
}

fn semantic_people_filters_match(
    state: &super::ApiState,
    asset_id: i64,
    payload: &SemanticSearchPhotosRequest,
) -> Result<bool, String> {
    if payload.person_ids.is_empty() && payload.cluster_ids.is_empty() {
        return Ok(true);
    }

    let faces = state
        .photo_store
        .list_asset_faces(asset_id)
        .map_err(|error| error.to_string())?;
    let visible_faces = faces
        .iter()
        .filter(|face| face.manual_status != "not_a_face" && face.manual_status != "ignored");
    let mut person_ids = HashSet::new();
    let mut cluster_ids = HashSet::new();
    for face in visible_faces {
        if let Some(person_id) = face.person_id {
            person_ids.insert(person_id);
        }
        if let Some(cluster_id) = face.effective_cluster_id.or(face.cluster_id) {
            cluster_ids.insert(cluster_id);
        }
    }

    Ok(requested_ids_match(
        &payload.person_ids,
        &person_ids,
        is_match_all(payload.person_match.as_deref()),
    ) && requested_ids_match(&payload.cluster_ids, &cluster_ids, false))
}

pub async fn semantic_search_assets(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<SemanticSearchPhotosRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let query = payload.query.trim().to_string();
    if query.is_empty() {
        return (StatusCode::BAD_REQUEST, "query is required").into_response();
    }
    let limit = payload.limit.unwrap_or(30).clamp(1, 60);

    // Over-fetch: RAG hits include non-photo files that map to no asset.
    let uuids =
        match crate::ai_chat::rag_search_photo_uuids(&state, uid, &query, limit.saturating_mul(3))
            .await
        {
            Ok(uuids) => uuids,
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
        };

    let mut seen = HashSet::new();
    let mut assets = Vec::new();
    'outer: for uuid in uuids {
        let found = state
            .photo_store
            .list_assets_by_file_uuid(&uuid)
            .unwrap_or_default();
        for asset in found {
            if !seen.insert(asset.id) {
                continue;
            }
            if !asset_visible_in_photo_index(&state, &asset, uid) {
                continue;
            }
            if !semantic_filters_match(&asset, &payload) {
                continue;
            }
            match semantic_people_filters_match(&state, asset.id, &payload) {
                Ok(true) => {}
                Ok(false) => continue,
                Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e).into_response(),
            }
            assets.push(asset_response(asset));
            if assets.len() >= limit {
                break 'outer;
            }
        }
    }

    (StatusCode::OK, Json(PhotoAssetListResponse { assets })).into_response()
}

pub async fn list_people(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    match state.photo_store.list_people() {
        Ok(people) => {
            let visible = people
                .into_iter()
                .filter(|person| person_has_visible_assets(&state, person, uid))
                .collect::<Vec<_>>();
            (StatusCode::OK, Json(visible)).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn list_person_groups(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let people = match state.photo_store.list_people() {
        Ok(people) => people,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let visible_person_ids = people
        .iter()
        .filter(|person| person_has_visible_assets(&state, person, uid))
        .map(|person| person.id)
        .collect::<HashSet<_>>();
    match state.photo_store.list_person_groups() {
        Ok(mut groups) => {
            for group in &mut groups {
                group
                    .members
                    .retain(|person_id| visible_person_ids.contains(person_id));
            }
            (StatusCode::OK, Json(groups)).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn create_person_group(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<CreatePersonGroupRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !group_members_visible(&state, &payload.members, uid) {
        return (StatusCode::NOT_FOUND, "Person not found").into_response();
    }
    let member_person_ids = payload.members.clone();
    let result = if payload.exclusive_members {
        state
            .photo_store
            .create_person_group_with_exclusive_members(
                payload.name,
                payload.description,
                payload.parent_group_ids,
                payload.members,
            )
    } else {
        state.photo_store.create_person_group(
            payload.name,
            payload.description,
            payload.parent_group_ids,
            payload.members,
        )
    };
    match result {
        Ok(group) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: member_person_ids,
                    cluster_ids: Vec::new(),
                    reason: "person_group_created".to_string(),
                },
            );
            (StatusCode::CREATED, Json(group)).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn move_people_to_person_group(
    headers: axum::http::HeaderMap,
    Path(group_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<MovePeopleToPersonGroupRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !group_members_visible(&state, &payload.person_ids, uid) {
        return (StatusCode::NOT_FOUND, "Person not found").into_response();
    }
    match state
        .photo_store
        .move_people_to_person_group(group_id, payload.person_ids.clone())
    {
        Ok(Some(group)) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: payload.person_ids,
                    cluster_ids: Vec::new(),
                    reason: "person_group_members_moved".to_string(),
                },
            );
            (StatusCode::OK, Json(group)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Person group not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn unassign_people_from_person_groups(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<MovePeopleToPersonGroupRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !group_members_visible(&state, &payload.person_ids, uid) {
        return (StatusCode::NOT_FOUND, "Person not found").into_response();
    }
    match state
        .photo_store
        .unassign_people_from_person_groups(payload.person_ids.clone())
    {
        Ok(()) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: payload.person_ids,
                    cluster_ids: Vec::new(),
                    reason: "person_group_members_unassigned".to_string(),
                },
            );
            StatusCode::NO_CONTENT.into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn patch_person_group(
    headers: axum::http::HeaderMap,
    Path(group_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<PatchPersonGroupRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if let Some(members) = payload.members.as_ref() {
        if !group_members_visible(&state, members, uid) {
            return (StatusCode::NOT_FOUND, "Person not found").into_response();
        }
    }
    let member_person_ids = payload.members.as_ref().cloned().unwrap_or_default();
    let result = if payload.exclusive_members {
        state
            .photo_store
            .update_person_group_with_exclusive_members(
                group_id,
                payload.name,
                payload.description,
                payload.parent_group_ids,
                payload.members,
            )
    } else {
        state.photo_store.update_person_group(
            group_id,
            payload.name,
            payload.description,
            payload.parent_group_ids,
            payload.members,
        )
    };
    match result {
        Ok(Some(group)) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: member_person_ids,
                    cluster_ids: Vec::new(),
                    reason: "person_group_updated".to_string(),
                },
            );
            (StatusCode::OK, Json(group)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Person group not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn delete_person_group(
    headers: axum::http::HeaderMap,
    Path(group_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    // Same rule as patch_person_group: the caller must be able to see the
    // people in the group, otherwise the group does not exist for them.
    let uid = extract_uid(&headers);
    let group = match state.photo_store.list_person_groups() {
        Ok(groups) => groups.into_iter().find(|group| group.id == group_id),
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let Some(group) = group else {
        return (StatusCode::NOT_FOUND, "Person group not found").into_response();
    };
    if !group_members_visible(&state, &group.members, uid) {
        return (StatusCode::NOT_FOUND, "Person group not found").into_response();
    }
    match state.photo_store.delete_person_group(group_id) {
        Ok(true) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: Vec::new(),
                    cluster_ids: Vec::new(),
                    reason: "person_group_deleted".to_string(),
                },
            );
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(false) => (StatusCode::NOT_FOUND, "Person group not found").into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn list_directories(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let assets = match state.photo_store.list_assets_for_index_catalog(Some(uid)) {
        Ok(assets) => assets,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for asset in assets {
        if !asset_visible(&state, &asset, uid) {
            continue;
        }
        for dir in directory_ancestors(&asset.virtual_path) {
            *counts.entry(dir).or_insert(0) += 1;
        }
    }

    let nodes = counts
        .into_iter()
        .map(|(path, asset_count)| {
            let (parent_path, name, depth) = directory_node_parts(&path);
            PhotoDirectoryNode {
                path,
                parent_path,
                name,
                depth,
                asset_count,
            }
        })
        .collect::<Vec<_>>();
    (StatusCode::OK, Json(nodes)).into_response()
}

pub async fn get_summary(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let assets = match state.photo_store.list_assets_for_index_catalog(Some(uid)) {
        Ok(assets) => assets,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let asset_count = assets
        .iter()
        .filter(|asset| asset_visible(&state, asset, uid))
        .count();
    (StatusCode::OK, Json(PhotoSummaryResponse { asset_count })).into_response()
}

pub async fn list_camera_options(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Query(query): Query<ListCameraOptionsQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let needle = query
        .q
        .as_deref()
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| !value.is_empty());

    let assets = match state.photo_store.list_assets_for_index_catalog(Some(uid)) {
        Ok(assets) => assets,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    #[derive(Debug)]
    struct CameraOptionAccumulator {
        key: String,
        label: String,
        search_text: String,
        asset_count: i64,
    }

    let mut options: BTreeMap<String, CameraOptionAccumulator> = BTreeMap::new();
    for asset in assets {
        if !asset_visible_in_photo_index(&state, &asset, uid) {
            continue;
        }

        let make = normalize_camera_text(asset.camera_make.as_deref());
        let model = normalize_camera_text(asset.camera_model.as_deref());
        if make.is_none() && model.is_none() {
            continue;
        }

        let label = model.clone().or_else(|| make.clone()).unwrap_or_default();
        let search_text = camera_option_search_text(&label, make.as_deref(), model.as_deref());
        if let Some(needle) = &needle {
            if !search_text.to_ascii_lowercase().contains(needle) {
                continue;
            }
        }

        let key = format!(
            "{}|{}",
            make.as_deref().unwrap_or("").to_ascii_lowercase(),
            model.as_deref().unwrap_or("").to_ascii_lowercase(),
        );
        let entry = options
            .entry(key.clone())
            .or_insert_with(|| CameraOptionAccumulator {
                key,
                label: label.clone(),
                search_text: search_text.clone(),
                asset_count: 0,
            });
        entry.asset_count += 1;
    }

    let mut responses = options
        .into_values()
        .map(|entry| PhotoCameraOptionResponse {
            key: entry.key,
            label: entry.label,
            search_text: entry.search_text,
            asset_count: entry.asset_count,
        })
        .collect::<Vec<_>>();
    responses.sort_by(|left, right| {
        left.label
            .to_ascii_lowercase()
            .cmp(&right.label.to_ascii_lowercase())
    });

    (StatusCode::OK, Json(responses)).into_response()
}

const MAX_GEO_ASSETS: usize = 20_000;

pub async fn list_place_options(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let assets = match state.photo_store.list_assets_for_index_catalog(Some(uid)) {
        Ok(assets) => assets,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    struct PlaceAccumulator {
        label: String,
        raw_labels: std::collections::BTreeSet<String>,
        asset_count: i64,
        lat_sum: f64,
        lon_sum: f64,
        gps_count: i64,
        date_from: Option<String>,
        date_to: Option<String>,
        cover: PhotoAsset,
        cover_time: (String, i64),
    }

    fn asset_sort_time(asset: &PhotoAsset) -> (String, i64) {
        (
            asset.captured_at.clone().unwrap_or_default(),
            asset.modified_at.unwrap_or(0),
        )
    }

    hydrate_place_label_cache(&state.photo_store);

    let mut places: BTreeMap<String, PlaceAccumulator> = BTreeMap::new();
    let mut geo_assets: Vec<PhotoGeoAssetResponse> = Vec::new();
    let mut geo_asset_total: i64 = 0;
    let mut pending_geocode: HashSet<String> = HashSet::new();

    for asset in assets {
        if !asset_visible_in_photo_index(&state, &asset, uid) {
            continue;
        }

        let gps = asset
            .gps_lat
            .zip(asset.gps_lon)
            .filter(|(lat, lon)| lat.is_finite() && lon.is_finite());
        let cached_geocode = gps.and_then(|(lat, lon)| {
            let cache_key = geocode_cache_key(lat, lon);
            let cached = place_geocode_cache()
                .lock()
                .ok()
                .and_then(|cache| cache.get(&cache_key).cloned());
            if cached.is_none() {
                pending_geocode.insert(cache_key.clone());
                spawn_place_label_warmup(state.photo_store.clone(), cache_key, lat, lon);
            }
            cached
        });
        let raw_label = normalize_camera_text(asset.place_label.as_deref());
        let geocoded_label = cached_geocode
            .as_ref()
            .and_then(|metadata| metadata.place_label.clone());
        let label = match raw_label {
            Some(ref label) if !coordinate_like_place_label(label) => Some(label.clone()),
            Some(label) => geocoded_label.clone().or(Some(label)),
            None => geocoded_label.clone(),
        };

        if let Some((lat, lon)) = gps {
            geo_asset_total += 1;
            if geo_assets.len() < MAX_GEO_ASSETS {
                geo_assets.push(PhotoGeoAssetResponse {
                    id: asset.id,
                    lat,
                    lon,
                    media_type: asset.media_type.clone(),
                    captured_at: asset.captured_at.clone(),
                    place_label: geocoded_label.or(asset.place_label.clone()),
                    thumbnail_url: format!("/api/fs/files/{}/thumbnail", asset.file_uuid),
                });
            }
        }

        let Some(label) = label else {
            continue;
        };
        let key = label.to_lowercase();
        let captured = asset.captured_at.clone().filter(|value| !value.is_empty());
        let time = asset_sort_time(&asset);
        let entry = places.entry(key).or_insert_with(|| PlaceAccumulator {
            label: label.clone(),
            raw_labels: std::collections::BTreeSet::new(),
            asset_count: 0,
            lat_sum: 0.0,
            lon_sum: 0.0,
            gps_count: 0,
            date_from: None,
            date_to: None,
            cover: asset.clone(),
            cover_time: time.clone(),
        });
        entry.raw_labels.insert(label);
        entry.asset_count += 1;
        if let (Some(lat), Some(lon)) = (asset.gps_lat, asset.gps_lon) {
            if lat.is_finite() && lon.is_finite() {
                entry.lat_sum += lat;
                entry.lon_sum += lon;
                entry.gps_count += 1;
            }
        }
        if let Some(captured) = captured {
            if entry
                .date_from
                .as_deref()
                .map(|current| captured.as_str() < current)
                .unwrap_or(true)
            {
                entry.date_from = Some(captured.clone());
            }
            if entry
                .date_to
                .as_deref()
                .map(|current| captured.as_str() > current)
                .unwrap_or(true)
            {
                entry.date_to = Some(captured);
            }
        }
        if time > entry.cover_time {
            entry.cover_time = time;
            entry.cover = asset;
        }
    }

    let mut responses = Vec::with_capacity(places.len());
    for (key, entry) in places {
        let lat = (entry.gps_count > 0).then(|| entry.lat_sum / entry.gps_count as f64);
        let lon = (entry.gps_count > 0).then(|| entry.lon_sum / entry.gps_count as f64);
        let raw_labels: Vec<String> = entry.raw_labels.into_iter().collect();
        responses.push(PhotoPlaceOptionResponse {
            key,
            label: raw_labels
                .first()
                .cloned()
                .unwrap_or_else(|| entry.label.clone()),
            display_label: entry.label,
            labels: raw_labels,
            asset_count: entry.asset_count,
            lat,
            lon,
            date_from: entry.date_from,
            date_to: entry.date_to,
            cover: Some(asset_response(entry.cover)),
        });
    }
    responses.sort_by(|left, right| {
        right
            .asset_count
            .cmp(&left.asset_count)
            .then_with(|| {
                left.display_label
                    .to_lowercase()
                    .cmp(&right.display_label.to_lowercase())
            })
            .then_with(|| left.label.to_lowercase().cmp(&right.label.to_lowercase()))
    });

    (
        StatusCode::OK,
        Json(PhotoPlacesResponse {
            places: responses,
            geo_assets,
            geo_asset_total,
            pending_geocode: pending_geocode.len() as i64,
        }),
    )
        .into_response()
}

pub async fn get_index_settings(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    match build_index_settings_response(&state, uid) {
        Ok(response) => (StatusCode::OK, Json(response)).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn patch_index_settings(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<PatchPhotoIndexSettingsRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let current = match state.photo_store.get_user_index_settings(uid) {
        Ok(settings) => settings,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let mode = payload.mode.unwrap_or(current.mode);
    let directory_paths = payload
        .directories
        .map(|items| {
            items
                .into_iter()
                .map(|item| (item.path, item.enabled))
                .collect::<Vec<_>>()
        })
        .unwrap_or_else(|| {
            current
                .directory_rules
                .into_iter()
                .collect::<Vec<(String, bool)>>()
        });
    // Rules are stored by directory inode so they survive renames; paths that
    // no longer resolve are dropped.
    let directories: Vec<(u64, bool)> = directory_paths
        .into_iter()
        .filter_map(|(path, enabled)| {
            resolve_directory_ino(state.metadata.as_ref(), &path).map(|ino| (ino, enabled))
        })
        .collect();
    let extensions = payload
        .extensions
        .map(|items| {
            items
                .into_iter()
                .map(|item| (item.extension, item.enabled))
                .collect::<Vec<_>>()
        })
        .unwrap_or_else(|| {
            current
                .extension_rules
                .into_iter()
                .collect::<Vec<(String, bool)>>()
        });

    if let Err(e) = state
        .photo_store
        .save_user_index_settings(uid, mode, directories, extensions)
    {
        return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response();
    }

    match build_index_settings_response(&state, uid) {
        Ok(response) => (StatusCode::OK, Json(response)).into_response(),
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn stream_photo_events(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Query(query): Query<PhotoEventsQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }

    let uid = extract_uid(&headers);
    let rx = state.event_tx.subscribe();
    let stream = photo_event_stream(state, uid, query, rx);
    Sse::new(stream)
        .keep_alive(axum::response::sse::KeepAlive::default())
        .into_response()
}

fn photo_event_stream(
    state: Arc<super::ApiState>,
    uid: u32,
    query: PhotoEventsQuery,
    rx: tokio::sync::broadcast::Receiver<FsEvent>,
) -> impl Stream<Item = Result<Event, Infallible>> {
    BroadcastStream::new(rx).filter_map(move |res| {
        let state = state.clone();
        let query = query.clone();
        let Ok(FsEvent::PhotoUpdate { event }) = res else {
            return None;
        };
        if !photo_event_relevant(&state, uid, &query, &event) {
            return None;
        }
        Event::default()
            .json_data(event)
            .ok()
            .map(Ok::<Event, Infallible>)
    })
}

pub async fn create_person(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<CreatePersonRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !clusters_visible(&state, &payload.cluster_ids, uid) {
        return (StatusCode::NOT_FOUND, "Face cluster not found").into_response();
    }
    let result = if payload.is_unnamed {
        state.photo_store.create_unnamed_person(
            payload.display_name,
            payload.aliases,
            payload.cluster_ids,
        )
    } else {
        state
            .photo_store
            .create_person(payload.display_name, payload.aliases, payload.cluster_ids)
    };
    match result {
        Ok(person) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: vec![person.id],
                    cluster_ids: person.cluster_ids.clone(),
                    reason: "person_created".to_string(),
                },
            );
            (StatusCode::CREATED, Json(person)).into_response()
        }
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn patch_person(
    headers: axum::http::HeaderMap,
    Path(person_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<PatchPersonRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if let Some(cluster_ids) = payload.cluster_ids.as_ref() {
        if !clusters_visible(&state, cluster_ids, uid) {
            return (StatusCode::NOT_FOUND, "Face cluster not found").into_response();
        }
    }
    match state.photo_store.update_person(
        person_id,
        payload.display_name,
        payload.aliases,
        payload.primary_cluster_id,
        payload.cluster_ids,
    ) {
        Ok(Some(person)) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: vec![person.id],
                    cluster_ids: person.cluster_ids.clone(),
                    reason: "person_updated".to_string(),
                },
            );
            (StatusCode::OK, Json(person)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Person not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn merge_person(
    headers: axum::http::HeaderMap,
    Path(source_person_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<MergePersonRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let people = match state.photo_store.list_people() {
        Ok(people) => people,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    let Some(source_person) = people
        .iter()
        .find(|person| person.id == source_person_id)
        .cloned()
    else {
        return (StatusCode::NOT_FOUND, "Person not found").into_response();
    };
    let Some(target_person) = people
        .iter()
        .find(|person| person.id == payload.target_person_id)
        .cloned()
    else {
        return (StatusCode::NOT_FOUND, "Person not found").into_response();
    };
    if !person_has_visible_assets(&state, &source_person, uid)
        || !person_has_visible_assets(&state, &target_person, uid)
    {
        return (StatusCode::NOT_FOUND, "Person not found").into_response();
    }

    match state
        .photo_store
        .merge_people(source_person_id, payload.target_person_id)
    {
        Ok(Some(person)) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: vec![source_person_id, person.id],
                    cluster_ids: person.cluster_ids.clone(),
                    reason: "people_merged".to_string(),
                },
            );
            (StatusCode::OK, Json(person)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Person not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn list_face_clusters(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Query(query): Query<ListAssetsQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    match state
        .photo_store
        .list_face_clusters(query.limit.unwrap_or(200), query.offset.unwrap_or(0))
    {
        Ok(clusters) => {
            let visible = clusters
                .into_iter()
                .filter(|cluster| cluster_has_visible_assets(&state, cluster.id, uid))
                .collect::<Vec<_>>();
            (StatusCode::OK, Json(visible)).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn list_cluster_faces(
    headers: axum::http::HeaderMap,
    Path(cluster_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Query(query): Query<ListAssetsQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !clusters_visible(&state, &[cluster_id], uid) {
        return (StatusCode::NOT_FOUND, "Face cluster not found").into_response();
    }

    let faces = match state.photo_store.list_faces_for_cluster(
        cluster_id,
        query.limit.unwrap_or(300),
        query.offset.unwrap_or(0),
    ) {
        Ok(faces) => faces,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };

    let mut visible_faces = Vec::new();
    for face in faces {
        let asset = match state.photo_store.get_asset(face.asset_id) {
            Ok(Some(asset)) => asset,
            Ok(None) => continue,
            Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
        };
        if asset_visible_in_photo_index(&state, &asset, uid) {
            visible_faces.push(PhotoClusterFaceResponse {
                face,
                asset: asset_response(asset),
            });
        }
    }

    (
        StatusCode::OK,
        Json(PhotoClusterFacesResponse {
            faces: visible_faces,
        }),
    )
        .into_response()
}

pub async fn assign_cluster_to_person(
    headers: axum::http::HeaderMap,
    Path(cluster_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<AssignClusterRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !clusters_visible(&state, &[cluster_id], uid) {
        return (StatusCode::NOT_FOUND, "Face cluster not found").into_response();
    }
    match state.photo_store.assign_cluster_to_person(
        payload.person_id,
        cluster_id,
        payload.relation.as_deref().unwrap_or("confirmed"),
    ) {
        Ok(Some(person)) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: vec![person.id],
                    cluster_ids: vec![cluster_id],
                    reason: "cluster_assigned".to_string(),
                },
            );
            (StatusCode::OK, Json(person)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Person not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn move_face(
    headers: axum::http::HeaderMap,
    Path(face_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<FaceMoveRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !face_visible(&state, face_id, uid) {
        return (StatusCode::NOT_FOUND, "Face not found").into_response();
    }
    if let Some(cluster_id) = payload.target_cluster_id {
        if !clusters_visible(&state, &[cluster_id], uid) {
            return (StatusCode::NOT_FOUND, "Target face cluster not found").into_response();
        }
    }
    match state.photo_store.move_face_to_cluster(
        face_id,
        payload.target_cluster_id,
        uid,
        payload.note,
    ) {
        Ok(Some(face)) => {
            emit_photo_people_changed_for_asset(&state, Some(face.asset_id), "face_moved");
            (StatusCode::OK, Json(face)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Face not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn ignore_face(
    headers: axum::http::HeaderMap,
    Path(face_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<FaceActionRequest>,
) -> impl IntoResponse {
    face_status_action(headers, face_id, state, "ignored", payload.note).await
}

pub async fn mark_not_a_face(
    headers: axum::http::HeaderMap,
    Path(face_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<FaceActionRequest>,
) -> impl IntoResponse {
    face_status_action(headers, face_id, state, "not_a_face", payload.note).await
}

pub async fn confirm_face(
    headers: axum::http::HeaderMap,
    Path(face_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<FaceActionRequest>,
) -> impl IntoResponse {
    face_status_action(headers, face_id, state, "confirmed", payload.note).await
}

async fn face_status_action(
    headers: axum::http::HeaderMap,
    face_id: i64,
    state: Arc<super::ApiState>,
    status: &str,
    note: Option<String>,
) -> axum::response::Response {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !face_visible(&state, face_id, uid) {
        return (StatusCode::NOT_FOUND, "Face not found").into_response();
    }
    match state
        .photo_store
        .set_face_manual_status(face_id, status, uid, note)
    {
        Ok(Some(face)) => {
            emit_photo_people_changed_for_asset(&state, Some(face.asset_id), "face_status_changed");
            (StatusCode::OK, Json(face)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Face not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn merge_face_clusters(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<MergeClustersRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let mut cluster_ids = payload.source_cluster_ids.clone();
    cluster_ids.push(payload.target_cluster_id);
    if !clusters_visible(&state, &cluster_ids, uid) {
        return (StatusCode::NOT_FOUND, "Face cluster not found").into_response();
    }
    let target_cluster_id_for_event = payload.target_cluster_id;
    let source_cluster_ids_for_event = payload.source_cluster_ids.clone();
    match state.photo_store.merge_clusters(
        payload.target_cluster_id,
        payload.source_cluster_ids,
        uid,
        payload.note,
    ) {
        Ok(Some(cluster)) => {
            let mut cluster_ids = vec![cluster.id];
            cluster_ids.push(target_cluster_id_for_event);
            cluster_ids.extend(source_cluster_ids_for_event);
            cluster_ids.sort_unstable();
            cluster_ids.dedup();
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: cluster.person_id.into_iter().collect(),
                    cluster_ids,
                    reason: "clusters_merged".to_string(),
                },
            );
            (StatusCode::OK, Json(cluster)).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Face cluster not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn split_faces(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<SplitFacesRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if payload.face_ids.is_empty()
        || !payload
            .face_ids
            .iter()
            .all(|face_id| face_visible(&state, *face_id, uid))
    {
        return (StatusCode::NOT_FOUND, "Face not found").into_response();
    }
    match state
        .photo_store
        .split_faces(payload.face_ids, uid, payload.note)
    {
        Ok(Some(cluster)) => {
            emit_photo_event(
                &state,
                PhotoEvent::PeopleChanged {
                    asset_id: None,
                    person_ids: cluster.person_id.into_iter().collect(),
                    cluster_ids: vec![cluster.id],
                    reason: "faces_split".to_string(),
                },
            );
            (StatusCode::OK, Json(cluster)).into_response()
        }
        Ok(None) => (StatusCode::BAD_REQUEST, "No faces selected").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn list_similarity_groups(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Query(query): Query<SimilarityQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    match state
        .photo_store
        .list_similarity_groups(query.status, query.limit.unwrap_or(50))
    {
        Ok(groups) => {
            let visible = groups
                .into_iter()
                .filter_map(|mut group| {
                    group
                        .items
                        .retain(|item| asset_visible_in_photo_index(&state, &item.asset, uid));
                    if group.items.len() < 2 {
                        None
                    } else {
                        Some(similarity_group_response(group))
                    }
                })
                .collect::<Vec<_>>();
            (StatusCode::OK, Json(visible)).into_response()
        }
        Err(e) => (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    }
}

pub async fn patch_similarity_group(
    headers: axum::http::HeaderMap,
    Path(group_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<PatchSimilarityGroupRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    match state
        .photo_store
        .update_similarity_group_status(group_id, payload.status)
    {
        Ok(Some(mut group)) => {
            emit_photo_event(
                &state,
                PhotoEvent::SimilarityChanged {
                    asset_id: group.representative_asset_id,
                    group_id: Some(group.id),
                    status: Some(group.status.clone()),
                    reason: "similarity_status_changed".to_string(),
                },
            );
            group
                .items
                .retain(|item| asset_visible_in_photo_index(&state, &item.asset, uid));
            if group.items.is_empty() {
                (StatusCode::NOT_FOUND, "Similarity group not found").into_response()
            } else {
                (StatusCode::OK, Json(similarity_group_response(group))).into_response()
            }
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Similarity group not found").into_response(),
        Err(e) => (StatusCode::BAD_REQUEST, e.to_string()).into_response(),
    }
}

pub async fn list_albums(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Query(query): Query<PhotoAlbumListQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let page_size = query.limit.unwrap_or(100).clamp(1, 200);
    let offset = query.offset.unwrap_or(0).max(0);
    let mut albums = match state.photo_store.list_albums(uid, page_size + 1, offset) {
        Ok(albums) => albums,
        Err(error) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
        }
    };
    let has_more = albums.len() as i64 > page_size;
    albums.truncate(page_size as usize);
    let next_offset = offset + albums.len() as i64;
    let albums = albums
        .into_iter()
        .map(|album| album_response(&state, album, uid))
        .collect();
    (
        StatusCode::OK,
        Json(PhotoAlbumListResponse {
            albums,
            next_offset,
            has_more,
        }),
    )
        .into_response()
}

pub async fn create_album(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<CreatePhotoAlbumRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let title = match normalize_album_title(&payload.title) {
        Ok(title) => title,
        Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
    };
    let description = match normalize_album_description(payload.description) {
        Ok(description) => description,
        Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
    };
    let uid = extract_uid(&headers);
    match state.photo_store.create_album(uid, title, description) {
        Ok(album) => (
            StatusCode::CREATED,
            Json(album_response(&state, album, uid)),
        )
            .into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, error.to_string()).into_response(),
    }
}

pub async fn get_album(
    headers: axum::http::HeaderMap,
    Path(album_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Query(query): Query<PhotoAlbumListQuery>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let album = match state.photo_store.get_album(album_id, uid) {
        Ok(Some(album)) => album,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo album not found").into_response(),
        Err(error) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
        }
    };

    let page_size = query.limit.unwrap_or(200).clamp(1, 500);
    let mut next_offset = query.offset.unwrap_or(0).max(0);
    let mut visible = Vec::new();
    let mut has_more = false;
    const MAX_SCAN_ROWS: i64 = 10_000;
    let mut scanned = 0i64;
    'scan: loop {
        let batch = match state
            .photo_store
            .list_album_assets(album_id, uid, page_size, next_offset)
        {
            Ok(batch) => batch,
            Err(error) => {
                return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
            }
        };
        let batch_len = batch.len() as i64;
        for (index, asset) in batch.into_iter().enumerate() {
            if !asset_visible_in_photo_index(&state, &asset, uid) {
                continue;
            }
            visible.push(asset_response(asset));
            if visible.len() as i64 >= page_size {
                let consumed = index as i64 + 1;
                next_offset += consumed;
                has_more = consumed < batch_len || batch_len >= page_size;
                break 'scan;
            }
        }
        next_offset += batch_len;
        scanned += batch_len;
        if batch_len < page_size {
            break;
        }
        if scanned >= MAX_SCAN_ROWS {
            has_more = true;
            break;
        }
    }

    (
        StatusCode::OK,
        Json(PhotoAlbumDetailResponse {
            album: album_response(&state, album, uid),
            assets: visible,
            next_offset,
            has_more,
        }),
    )
        .into_response()
}

pub async fn patch_album(
    headers: axum::http::HeaderMap,
    Path(album_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<PatchPhotoAlbumRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    let current = match state.photo_store.get_album(album_id, uid) {
        Ok(Some(album)) => album,
        Ok(None) => return (StatusCode::NOT_FOUND, "Photo album not found").into_response(),
        Err(error) => {
            return (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response()
        }
    };
    let title = match payload.title {
        Some(title) => match normalize_album_title(&title) {
            Ok(title) => title,
            Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
        },
        None => current.title,
    };
    let description = match payload.description {
        Some(description) => match normalize_album_description(Some(description)) {
            Ok(description) => description,
            Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
        },
        None => current.description,
    };
    match state
        .photo_store
        .update_album(album_id, uid, title, description)
    {
        Ok(Some(album)) => {
            (StatusCode::OK, Json(album_response(&state, album, uid))).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Photo album not found").into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, error.to_string()).into_response(),
    }
}

pub async fn delete_album(
    headers: axum::http::HeaderMap,
    Path(album_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    match state.photo_store.delete_album(album_id, uid) {
        Ok(true) => {
            crate::api::shares::delete_photo_album_shares(&state, album_id);
            StatusCode::NO_CONTENT.into_response()
        }
        Ok(false) => (StatusCode::NOT_FOUND, "Photo album not found").into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

pub async fn add_album_items(
    headers: axum::http::HeaderMap,
    Path(album_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<PhotoAlbumItemsRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !album_exists_for_user(&state, album_id, uid) {
        return (StatusCode::NOT_FOUND, "Photo album not found").into_response();
    }
    let asset_ids = match normalize_album_asset_ids(payload.asset_ids) {
        Ok(asset_ids) => asset_ids,
        Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
    };
    for asset_id in &asset_ids {
        let asset = match state.photo_store.get_asset(*asset_id) {
            Ok(Some(asset)) => asset,
            _ => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        };
        if !asset_visible_in_photo_index(&state, &asset, uid) {
            return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
        }
    }
    let changed_count = match state.photo_store.add_album_items(album_id, uid, &asset_ids) {
        Ok(changed_count) => changed_count,
        Err(error) => return (StatusCode::BAD_REQUEST, error.to_string()).into_response(),
    };
    album_mutation_response(&state, album_id, uid, changed_count)
}

pub async fn remove_album_items(
    headers: axum::http::HeaderMap,
    Path(album_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<PhotoAlbumItemsRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if !album_exists_for_user(&state, album_id, uid) {
        return (StatusCode::NOT_FOUND, "Photo album not found").into_response();
    }
    let asset_ids = match normalize_album_asset_ids(payload.asset_ids) {
        Ok(asset_ids) => asset_ids,
        Err(message) => return (StatusCode::BAD_REQUEST, message).into_response(),
    };
    let changed_count = match state
        .photo_store
        .remove_album_items(album_id, uid, &asset_ids)
    {
        Ok(changed_count) => changed_count,
        Err(error) => return (StatusCode::BAD_REQUEST, error.to_string()).into_response(),
    };
    album_mutation_response(&state, album_id, uid, changed_count)
}

pub async fn set_album_cover(
    headers: axum::http::HeaderMap,
    Path(album_id): Path<i64>,
    State(state): State<Arc<super::ApiState>>,
    Json(payload): Json<SetPhotoAlbumCoverRequest>,
) -> impl IntoResponse {
    if let Err(response) = ensure_enabled(&state) {
        return response;
    }
    let uid = extract_uid(&headers);
    if let Some(asset_id) = payload.asset_id {
        let asset = match state.photo_store.get_asset(asset_id) {
            Ok(Some(asset)) => asset,
            _ => return (StatusCode::NOT_FOUND, "Photo asset not found").into_response(),
        };
        if !asset_visible_in_photo_index(&state, &asset, uid) {
            return (StatusCode::NOT_FOUND, "Photo asset not found").into_response();
        }
    }
    match state
        .photo_store
        .set_album_cover(album_id, uid, payload.asset_id)
    {
        Ok(Some(album)) => {
            (StatusCode::OK, Json(album_response(&state, album, uid))).into_response()
        }
        Ok(None) => (StatusCode::NOT_FOUND, "Photo album not found").into_response(),
        Err(error) => (StatusCode::BAD_REQUEST, error.to_string()).into_response(),
    }
}

fn album_mutation_response(
    state: &super::ApiState,
    album_id: i64,
    uid: u32,
    changed_count: usize,
) -> axum::response::Response {
    match state.photo_store.get_album(album_id, uid) {
        Ok(Some(album)) => (
            StatusCode::OK,
            Json(PhotoAlbumItemsMutationResponse {
                album: album_response(state, album, uid),
                changed_count,
            }),
        )
            .into_response(),
        Ok(None) => (StatusCode::NOT_FOUND, "Photo album not found").into_response(),
        Err(error) => (StatusCode::INTERNAL_SERVER_ERROR, error.to_string()).into_response(),
    }
}

fn album_response(state: &super::ApiState, album: PhotoAlbum, uid: u32) -> PhotoAlbumResponse {
    let cover_asset = album
        .cover_asset_id
        .and_then(|asset_id| state.photo_store.get_asset(asset_id).ok().flatten())
        .filter(|asset| asset_visible_in_photo_index(state, asset, uid))
        .map(asset_response);
    PhotoAlbumResponse { album, cover_asset }
}

fn album_exists_for_user(state: &super::ApiState, album_id: i64, uid: u32) -> bool {
    state
        .photo_store
        .get_album(album_id, uid)
        .ok()
        .flatten()
        .is_some()
}

fn normalize_album_title(value: &str) -> Result<String, &'static str> {
    let title = value.trim().to_string();
    let length = title.chars().count();
    if length == 0 {
        return Err("Album title is required");
    }
    if length > 100 {
        return Err("Album title must be 100 characters or fewer");
    }
    Ok(title)
}

fn normalize_album_description(value: Option<String>) -> Result<Option<String>, &'static str> {
    let description = value
        .map(|description| description.trim().to_string())
        .filter(|description| !description.is_empty());
    if description
        .as_ref()
        .is_some_and(|description| description.chars().count() > 1000)
    {
        return Err("Album description must be 1000 characters or fewer");
    }
    Ok(description)
}

fn normalize_album_asset_ids(values: Vec<i64>) -> Result<Vec<i64>, &'static str> {
    let mut seen = HashSet::new();
    let values = values
        .into_iter()
        .filter(|asset_id| *asset_id > 0 && seen.insert(*asset_id))
        .collect::<Vec<_>>();
    if values.is_empty() {
        return Err("At least one photo asset is required");
    }
    if values.len() > 500 {
        return Err("At most 500 photo assets can be changed at once");
    }
    Ok(values)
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

fn emit_photo_event(state: &super::ApiState, event: PhotoEvent) {
    let _ = state.event_tx.send(FsEvent::PhotoUpdate { event });
}

pub(crate) fn emit_photo_asset_changed(state: &super::ApiState, asset: &PhotoAsset, reason: &str) {
    emit_photo_event(state, photo_asset_changed_event(asset, reason));
}

fn emit_photo_asset_deleted(state: &super::ApiState, asset: &PhotoAsset) {
    emit_photo_event(
        state,
        PhotoEvent::AssetDeleted {
            asset_id: asset.id,
            ino: asset.ino,
            file_uuid: asset.file_uuid.clone(),
            virtual_path: asset.virtual_path.clone(),
            media_type: asset.media_type.clone(),
        },
    );
}

fn photo_asset_changed_event(asset: &PhotoAsset, reason: &str) -> PhotoEvent {
    PhotoEvent::AssetChanged {
        asset_id: asset.id,
        ino: asset.ino,
        file_uuid: asset.file_uuid.clone(),
        virtual_path: asset.virtual_path.clone(),
        media_type: asset.media_type.clone(),
        status: asset.photo_index_status.clone(),
        reason: reason.to_string(),
    }
}

fn emit_photo_people_changed_for_asset(
    state: &super::ApiState,
    asset_id: Option<i64>,
    reason: &str,
) {
    let (person_ids, cluster_ids) = asset_id
        .map(|id| photo_face_scope_ids(state, id))
        .unwrap_or_default();
    emit_photo_event(
        state,
        PhotoEvent::PeopleChanged {
            asset_id,
            person_ids,
            cluster_ids,
            reason: reason.to_string(),
        },
    );
}

fn photo_face_scope_ids(state: &super::ApiState, asset_id: i64) -> (Vec<i64>, Vec<i64>) {
    let faces = state
        .photo_store
        .list_asset_faces(asset_id)
        .unwrap_or_default();
    let mut person_ids = faces
        .iter()
        .filter_map(|face| face.person_id)
        .collect::<Vec<_>>();
    person_ids.sort_unstable();
    person_ids.dedup();

    let mut cluster_ids = faces
        .iter()
        .filter(|face| face.manual_status != "not_a_face" && face.manual_status != "ignored")
        .filter_map(|face| face.effective_cluster_id.or(face.cluster_id))
        .collect::<Vec<_>>();
    cluster_ids.sort_unstable();
    cluster_ids.dedup();
    (person_ids, cluster_ids)
}

fn photo_event_relevant(
    state: &super::ApiState,
    uid: u32,
    query: &PhotoEventsQuery,
    event: &PhotoEvent,
) -> bool {
    match event {
        PhotoEvent::ScanCompleted { .. } => true,
        // Directory moves are rare and rewrite many paths at once; every
        // listener reloads rather than reasoning about old/new prefixes here.
        PhotoEvent::AssetsMoved { .. } => true,
        PhotoEvent::AssetChanged {
            asset_id,
            virtual_path,
            media_type,
            ..
        } => photo_asset_event_matches(state, uid, query, *asset_id, virtual_path, media_type),
        PhotoEvent::AssetDeleted {
            virtual_path,
            media_type,
            ..
        } => photo_basic_event_matches(query, virtual_path, media_type),
        PhotoEvent::PeopleChanged {
            person_ids,
            cluster_ids,
            ..
        } => {
            let tab = query.tab.as_deref().unwrap_or_default();
            if tab != "people" && query.person_id.is_none() && query.cluster_id.is_none() {
                return true;
            }
            if let Some(person_id) = query.person_id {
                if !person_ids.is_empty() && !person_ids.contains(&person_id) {
                    return false;
                }
            }
            if let Some(cluster_id) = query.cluster_id {
                if !cluster_ids.is_empty() && !cluster_ids.contains(&cluster_id) {
                    return false;
                }
            }
            true
        }
        PhotoEvent::SimilarityChanged { .. } => {
            !query.tab.as_deref().is_some_and(|tab| tab != "similar")
        }
    }
}

fn photo_asset_event_matches(
    state: &super::ApiState,
    uid: u32,
    query: &PhotoEventsQuery,
    asset_id: i64,
    virtual_path: &str,
    media_type: &str,
) -> bool {
    let tab = query.tab.as_deref().unwrap_or_default();
    if matches!(tab, "people" | "similar")
        && query.person_id.is_none()
        && query.cluster_id.is_none()
    {
        return false;
    }
    if !photo_basic_event_matches(query, virtual_path, media_type) {
        return false;
    }

    if let Some(person_id) = query.person_id {
        let faces = state
            .photo_store
            .list_asset_faces(asset_id)
            .unwrap_or_default();
        if !faces.iter().any(|face| {
            face.manual_status != "not_a_face"
                && face.manual_status != "ignored"
                && face.person_id == Some(person_id)
        }) {
            return false;
        }
    }

    if let Some(cluster_id) = query.cluster_id {
        let faces = state
            .photo_store
            .list_asset_faces(asset_id)
            .unwrap_or_default();
        if !faces.iter().any(|face| {
            face.manual_status != "not_a_face"
                && face.manual_status != "ignored"
                && face.effective_cluster_id.or(face.cluster_id) == Some(cluster_id)
        }) {
            return false;
        }
    }

    state
        .photo_store
        .get_asset(asset_id)
        .ok()
        .flatten()
        .is_some_and(|asset| asset_visible_in_photo_index(state, &asset, uid))
}

fn photo_basic_event_matches(
    query: &PhotoEventsQuery,
    virtual_path: &str,
    media_type: &str,
) -> bool {
    if query
        .media_type
        .as_deref()
        .is_some_and(|current_media_type| {
            current_media_type != "all" && current_media_type != media_type
        })
    {
        return false;
    }

    let dir_prefixes = photo_event_dir_prefixes(query);
    if dir_prefixes.is_empty() || dir_prefixes.iter().any(|prefix| prefix == "/") {
        return true;
    }
    dir_prefixes.iter().any(|prefix| {
        virtual_path == prefix
            || virtual_path.starts_with(&format!("{}/", prefix.trim_end_matches('/')))
    })
}

fn photo_event_dir_prefixes(query: &PhotoEventsQuery) -> Vec<String> {
    let mut values = Vec::new();
    if let Some(prefix) = query.dir_prefix.as_deref() {
        values.push(prefix.to_string());
    }
    if let Some(prefixes) = query.dir_prefixes.as_deref() {
        values.extend(
            prefixes
                .split(',')
                .map(|part| part.trim().to_string())
                .filter(|part| !part.is_empty()),
        );
    }
    values
}

fn asset_visible(state: &super::ApiState, asset: &PhotoAsset, uid: u32) -> bool {
    match state.metadata.get_inode(asset.ino) {
        Ok(Some(inode)) => check_visible(state, &inode, uid),
        _ => false,
    }
}

fn asset_visible_in_photo_index(state: &super::ApiState, asset: &PhotoAsset, uid: u32) -> bool {
    asset_visible(state, asset, uid)
        && state
            .photo_store
            .asset_index_visible_for_user(uid, asset)
            .unwrap_or(true)
}

fn face_visible(state: &super::ApiState, face_id: i64, uid: u32) -> bool {
    let face = match state.photo_store.get_face(face_id) {
        Ok(Some(face)) => face,
        _ => return false,
    };
    match state.photo_store.get_asset(face.asset_id) {
        Ok(Some(asset)) => asset_visible_in_photo_index(state, &asset, uid),
        _ => false,
    }
}

fn clusters_visible(state: &super::ApiState, cluster_ids: &[i64], uid: u32) -> bool {
    for cluster_id in cluster_ids {
        let cluster = match state.photo_store.get_face_cluster(*cluster_id) {
            Ok(Some(cluster)) => cluster,
            _ => return false,
        };
        if !cluster_has_visible_assets(state, cluster.id, uid) {
            return false;
        }
    }
    true
}

fn cluster_has_visible_assets(state: &super::ApiState, cluster_id: i64, uid: u32) -> bool {
    let assets = state.photo_store.list_assets(PhotoAssetQuery {
        media_type: None,
        q: None,
        file_uuids: Vec::new(),
        camera: None,
        cameras: Vec::new(),
        camera_match_all: false,
        place: None,
        places: Vec::new(),
        place_match_all: false,
        gps_bounds: None,
        date_from: None,
        date_to: None,
        dir_prefixes: Vec::new(),
        person_ids: Vec::new(),
        person_match_all: false,
        person_id_groups: Vec::new(),
        cluster_ids: vec![cluster_id],
        cluster_keys: Vec::new(),
        album_id: None,
        album_owner_uid: None,
        index_uid: Some(uid),
        limit: 24,
        offset: 0,
    });
    match assets {
        Ok(assets) => assets
            .iter()
            .any(|asset| asset_visible_in_photo_index(state, asset, uid)),
        Err(_) => false,
    }
}

fn person_has_visible_assets(state: &super::ApiState, person: &PhotoPerson, uid: u32) -> bool {
    if person.cluster_ids.is_empty() {
        return true;
    }
    let assets = state.photo_store.list_assets(PhotoAssetQuery {
        media_type: None,
        q: None,
        file_uuids: Vec::new(),
        camera: None,
        cameras: Vec::new(),
        camera_match_all: false,
        place: None,
        places: Vec::new(),
        place_match_all: false,
        gps_bounds: None,
        date_from: None,
        date_to: None,
        dir_prefixes: Vec::new(),
        person_ids: vec![person.id],
        person_match_all: false,
        person_id_groups: Vec::new(),
        cluster_ids: Vec::new(),
        cluster_keys: Vec::new(),
        album_id: None,
        album_owner_uid: None,
        index_uid: Some(uid),
        limit: 24,
        offset: 0,
    });
    match assets {
        Ok(assets) => assets
            .iter()
            .any(|asset| asset_visible_in_photo_index(state, asset, uid)),
        Err(_) => false,
    }
}

fn group_members_visible(state: &super::ApiState, members: &[i64], uid: u32) -> bool {
    let requested = members.iter().copied().collect::<HashSet<_>>();
    if requested.is_empty() {
        return true;
    }
    match state.photo_store.list_people() {
        Ok(people) => {
            let visible = people
                .iter()
                .filter(|person| {
                    requested.contains(&person.id) && person_has_visible_assets(state, person, uid)
                })
                .map(|person| person.id)
                .collect::<HashSet<_>>();
            requested == visible
        }
        Err(_) => false,
    }
}

/// 写真インデックスの全域スキャン。photo explorer が有効なら、
/// オブジェクトストレージ上の全メディアを (root 登録なしで) 対象にする。
/// uid 0 (システム) で走査し、ACL に関わらず全メディアを解析対象にする —
/// 表示時の可視性フィルタは従来どおりクエリ側で適用される。
/// 起動時に呼ばれ、サーバー停止中の追加/削除をイベント駆動の取りこぼしから回復する。
pub(crate) async fn run_photo_index_scan(state: Arc<super::ApiState>) {
    if ensure_enabled(&state).is_err() {
        return;
    }
    let mut media_inodes = Vec::new();
    // VFS ルート (FUSE 慣習で ino 1) から再帰。オブジェクトストレージ以外の
    // バックエンド (FS パススルー/Google Drive) は collect_media_inodes が枝刈りする。
    collect_media_inodes(&state, 1, 0, true, 0, &mut media_inodes);
    let scanned = media_inodes.len();
    let existing_assets = state.photo_store.list_all_assets().unwrap_or_else(|e| {
        eprintln!("Photo index scan failed to list existing assets: {}", e);
        Vec::new()
    });
    let mut seen_file_uuids = HashSet::new();

    let mut indexed = 0usize;
    let mut queued = 0usize;
    let mut skipped = 0usize;
    for inode in media_inodes {
        match build_asset_upsert(&state, &inode).await {
            Some(asset) => {
                seen_file_uuids.insert(asset.file_uuid.clone());
                match state.photo_store.upsert_asset(asset) {
                    Ok(asset) => {
                        indexed += 1;
                        if queue_photo_index(&state, &asset).await {
                            queued += 1;
                        }
                        if let Ok(Some(updated)) = state.photo_store.get_asset(asset.id) {
                            emit_photo_asset_changed(&state, &updated, "index_scan");
                        }
                    }
                    Err(e) => {
                        skipped += 1;
                        eprintln!("Photo index scan failed to upsert asset: {}", e);
                    }
                }
            }
            None => skipped += 1,
        }
    }
    let mut deleted = 0usize;
    for asset in existing_assets {
        if seen_file_uuids.contains(&asset.file_uuid) {
            continue;
        }
        match state.photo_store.delete_asset(asset.id) {
            Ok(true) => {
                deleted += 1;
                emit_photo_asset_deleted(&state, &asset);
            }
            Ok(false) => {}
            Err(e) => eprintln!(
                "Photo index scan failed to delete stale asset {}: {}",
                asset.id, e
            ),
        }
    }
    println!(
        "Photo index scan complete indexed={} queued={} skipped={} deleted={}",
        indexed, queued, skipped, deleted
    );
    emit_photo_event(
        &state,
        PhotoEvent::ScanCompleted {
            scanned,
            indexed,
            queued,
            skipped,
        },
    );
}

fn directory_ancestors(path: &str) -> Vec<String> {
    let normalized = normalize_virtual_path(path);
    let dir = directory_path(&normalized);
    let mut out = vec!["/".to_string()];
    if dir == "/" {
        return out;
    }
    let mut current = String::new();
    for part in dir.trim_matches('/').split('/') {
        if part.is_empty() {
            continue;
        }
        current.push('/');
        current.push_str(part);
        out.push(current.clone());
    }
    out
}

fn directory_node_parts(path: &str) -> (Option<String>, String, usize) {
    let parent_path = parent_dir_path(path);
    let name = if path == "/" {
        "/".to_string()
    } else {
        path.rsplit('/').next().unwrap_or(path).to_string()
    };
    let depth = if path == "/" {
        0
    } else {
        path.trim_matches('/').split('/').count()
    };
    (parent_path, name, depth)
}

/// Resolve a virtual directory path to its inode by walking the tree.
fn resolve_directory_ino(
    metadata: &dyn crate::common::metadata::MetadataStore,
    path: &str,
) -> Option<u64> {
    let mut current = crate::common::metadata::ROOT_INODE;
    for part in path.split('/').filter(|part| !part.is_empty()) {
        current = metadata.lookup(current, part).ok().flatten()?;
    }
    let inode = metadata.get_inode(current).ok().flatten()?;
    (inode.kind == FileKind::Directory).then_some(current)
}

fn build_index_settings_response(
    state: &super::ApiState,
    uid: u32,
) -> Result<PhotoIndexSettingsResponse, Box<dyn std::error::Error + Send + Sync>> {
    let settings = state.photo_store.get_user_index_settings(uid)?;
    let assets = state.photo_store.list_assets_for_index_catalog(None)?;

    let mut directory_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut extension_counts: BTreeMap<String, (String, usize)> = BTreeMap::new();
    for asset in assets {
        if !asset_visible(state, &asset, uid) {
            continue;
        }
        for dir in directory_ancestors(&asset.virtual_path) {
            *directory_counts.entry(dir).or_insert(0) += 1;
        }
        let extension = asset
            .extension
            .trim()
            .trim_start_matches('.')
            .to_ascii_lowercase();
        if extension.is_empty() {
            continue;
        }
        let entry = extension_counts
            .entry(extension)
            .or_insert_with(|| (asset.media_type.clone(), 0));
        entry.1 += 1;
    }

    let directories = directory_counts
        .into_iter()
        .map(|(path, asset_count)| {
            let (parent_path, name, depth) = directory_node_parts(&path);
            let enabled = crate::stores::photo_store::PhotoStore::effective_index_dir_enabled(
                &settings.mode,
                &settings.directory_rules,
                &path,
            );
            PhotoIndexDirectorySetting {
                path,
                parent_path,
                name,
                depth,
                asset_count,
                enabled,
            }
        })
        .collect::<Vec<_>>();

    let extensions = extension_counts
        .into_iter()
        .map(|(extension, (media_type, asset_count))| {
            let enabled = crate::stores::photo_store::PhotoStore::effective_index_extension_enabled(
                &settings.mode,
                &settings.extension_rules,
                &extension,
            );
            PhotoIndexExtensionSetting {
                extension,
                media_type,
                asset_count,
                enabled,
            }
        })
        .collect::<Vec<_>>();

    Ok(PhotoIndexSettingsResponse {
        mode: settings.mode,
        directories,
        extensions,
    })
}

fn normalize_virtual_path(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return "/".to_string();
    }
    if trimmed.starts_with('/') {
        trimmed.to_string()
    } else {
        format!("/{}", trimmed)
    }
}

fn directory_path(path: &str) -> String {
    let normalized = normalize_virtual_path(path);
    match normalized.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(index) => normalized[..index].to_string(),
    }
}

fn parent_dir_path(path: &str) -> Option<String> {
    if path == "/" {
        return None;
    }
    match path.rfind('/') {
        Some(0) | None => Some("/".to_string()),
        Some(index) => Some(path[..index].to_string()),
    }
}

fn resolve_people_from_query(state: &super::ApiState, query: &str) -> Vec<PhotoPerson> {
    let query = query.trim();
    if query.is_empty() {
        return Vec::new();
    }
    let all_people = state.photo_store.list_people().unwrap_or_default();
    let normalized_query = query.to_lowercase();
    let mut resolved = Vec::new();
    for person in all_people {
        let name = person.display_name.to_lowercase();
        let alias_hit = person.aliases.iter().any(|alias| {
            !alias.trim().is_empty() && normalized_query.contains(&alias.to_lowercase())
        });
        if (!name.is_empty() && normalized_query.contains(&name)) || alias_hit {
            resolved.push(person);
        }
    }
    if resolved.is_empty() {
        state.photo_store.resolve_people(query).unwrap_or_default()
    } else {
        resolved
    }
}

fn parse_i64_list(value: Option<String>) -> Vec<i64> {
    value
        .unwrap_or_default()
        .split(',')
        .filter_map(|part| part.trim().parse::<i64>().ok())
        .collect()
}

fn parse_string_list(value: Option<String>) -> Vec<String> {
    value
        .unwrap_or_default()
        .split(',')
        .map(|part| part.trim().to_string())
        .filter(|part| !part.is_empty())
        .collect()
}

pub(crate) fn is_match_all(value: Option<&str>) -> bool {
    matches!(
        value.map(str::trim).map(str::to_ascii_lowercase).as_deref(),
        Some("all" | "and")
    )
}

fn collect_media_inodes(
    state: &super::ApiState,
    ino: u64,
    uid: u32,
    recursive: bool,
    depth: usize,
    out: &mut Vec<Arc<Inode>>,
) {
    let inode = match state.metadata.get_inode(ino) {
        Ok(Some(inode)) => inode,
        _ => return,
    };
    // Keep normal ACL visibility as a security boundary, but do not apply
    // Photo Explorer directory/extension filters here. Those filters only hide
    // items from lists; hidden media still needs background photo analysis.
    if !check_visible(state, &inode, uid) {
        return;
    }
    // 写真インデックスの対象はオブジェクトストレージのみ。
    // FS パススルー / Google Drive のマウント配下はここで枝刈りする。
    if state.metadata.get_storage_mode_ino(ino) != crate::common::inode::StorageMode::Object {
        return;
    }

    match inode.kind {
        FileKind::File => {
            if media_kind_for_name(&inode.name).is_some() {
                out.push(inode);
            }
        }
        FileKind::Directory => {
            if depth > 0 && !recursive {
                return;
            }
            for entry in state.metadata.readdir(inode.id).unwrap_or_default() {
                collect_media_inodes(state, entry.ino, uid, recursive, depth + 1, out);
            }
        }
        _ => {}
    }
}

async fn build_asset_upsert(
    state: &super::ApiState,
    inode: &Arc<Inode>,
) -> Option<PhotoAssetUpsert> {
    let metadata = ensure_media_metadata(
        state.media_metadata_store.as_ref(),
        state.metadata.as_ref(),
        &state.storage,
        inode,
    )
    .await
    .ok()??;
    Some(PhotoAssetUpsert::from_media_metadata(&metadata))
}

pub(crate) fn photo_preview_extension(media_type: &str) -> Option<&'static str> {
    match media_type {
        "image" => Some("webp"),
        "video" => Some("webm"),
        _ => None,
    }
}

pub(crate) fn photo_preview_content_type(media_type: &str) -> Option<&'static str> {
    match media_type {
        "image" => Some("image/webp"),
        "video" => Some("video/webm"),
        _ => None,
    }
}

fn is_heic_extension(extension: &str) -> bool {
    matches!(
        extension
            .trim_start_matches('.')
            .to_ascii_lowercase()
            .as_str(),
        "heic" | "heif"
    )
}

pub(crate) fn is_heic_asset(asset: &PhotoAsset) -> bool {
    asset.media_type == "image" && is_heic_extension(&asset.extension)
}

pub(crate) fn photo_heic_high_quality_enabled(config_store: &ConfigStore) -> bool {
    let stored_cfg = config_store.load().ok().flatten();
    let env_cfg = Config::load_from_env().ok();
    stored_cfg
        .as_ref()
        .and_then(|cfg| cfg.photo_heic_high_quality_enabled)
        .or_else(|| {
            env_cfg
                .as_ref()
                .and_then(|cfg| cfg.photo_heic_high_quality_enabled)
        })
        .unwrap_or(DEFAULT_PHOTO_HEIC_HIGH_QUALITY_ENABLED)
}

fn safe_preview_cache_name(uuid: &str, extension: &str) -> String {
    let mut safe = String::with_capacity(uuid.len() + extension.len() + 1);
    for ch in uuid.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '.' {
            safe.push(ch);
        } else {
            safe.push('_');
        }
    }
    safe.push('.');
    safe.push_str(extension.trim_start_matches('.'));
    safe
}

fn fallback_photo_preview_base_dir() -> std::path::PathBuf {
    std::env::var("PHOTO_PREVIEW_CACHE_DIR")
        .ok()
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join("rag_photo_previews"))
}

fn fallback_photo_preview_path(uuid: &str, extension: &str) -> std::path::PathBuf {
    fallback_photo_preview_base_dir().join(safe_preview_cache_name(uuid, extension))
}

fn fallback_photo_preview_paths(uuid: &str) -> Vec<std::path::PathBuf> {
    ["webp", "webm", "mp4"]
        .into_iter()
        .map(|extension| fallback_photo_preview_path(uuid, extension))
        .collect()
}

fn fallback_photo_heic_high_quality_base_dir() -> std::path::PathBuf {
    std::env::var("PHOTO_HEIC_HIGH_QUALITY_CACHE_DIR")
        .ok()
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join("rag_photo_heic_high_quality"))
}

fn fallback_photo_heic_high_quality_path(uuid: &str) -> std::path::PathBuf {
    fallback_photo_heic_high_quality_base_dir().join(safe_preview_cache_name(uuid, "png"))
}

fn current_photo_heic_high_quality_paths(
    storage: &crate::storage::Storage,
    uuid: &str,
) -> Vec<std::path::PathBuf> {
    let paths = storage.get_photo_heic_high_quality_paths(uuid);
    if paths.is_empty() {
        vec![fallback_photo_heic_high_quality_path(uuid)]
    } else {
        paths
    }
}

fn current_photo_preview_paths(
    storage: &crate::storage::Storage,
    uuid: &str,
    extension: &str,
) -> Vec<std::path::PathBuf> {
    let paths = storage.get_photo_preview_paths(uuid, extension);
    if paths.is_empty() {
        vec![fallback_photo_preview_path(uuid, extension)]
    } else {
        paths
    }
}

fn cached_preview_is_current(
    path: &std::path::Path,
    original_modified: Option<std::time::SystemTime>,
) -> bool {
    if !path.exists() {
        return false;
    }
    let Some(original_modified) = original_modified else {
        return true;
    };
    std::fs::metadata(path)
        .and_then(|meta| meta.modified())
        .map(|preview_modified| preview_modified >= original_modified)
        .unwrap_or(false)
}

#[derive(Clone, Copy)]
struct PhotoPreviewSettings {
    max_edge: u32,
    webp_quality: u8,
    video_crf: u8,
}

fn load_photo_preview_settings(config_store: &ConfigStore) -> PhotoPreviewSettings {
    let env_cfg = Config::load_from_env().ok();
    let stored_cfg = config_store.load().ok().flatten();
    let max_edge = stored_cfg
        .as_ref()
        .and_then(|cfg| cfg.photo_preview_max_edge)
        .or_else(|| env_cfg.as_ref().and_then(|cfg| cfg.photo_preview_max_edge))
        .unwrap_or(DEFAULT_PHOTO_PREVIEW_MAX_EDGE);
    let webp_quality = stored_cfg
        .as_ref()
        .and_then(|cfg| cfg.photo_preview_webp_quality)
        .or_else(|| {
            env_cfg
                .as_ref()
                .and_then(|cfg| cfg.photo_preview_webp_quality)
        })
        .unwrap_or(DEFAULT_PHOTO_PREVIEW_WEBP_QUALITY);
    let video_crf = stored_cfg
        .as_ref()
        .and_then(|cfg| cfg.photo_preview_video_crf)
        .or_else(|| env_cfg.as_ref().and_then(|cfg| cfg.photo_preview_video_crf))
        .unwrap_or(DEFAULT_PHOTO_PREVIEW_VIDEO_CRF);

    PhotoPreviewSettings {
        max_edge,
        webp_quality,
        video_crf,
    }
}

enum PreviewRange {
    Full,
    Partial { start: u64, end: u64 },
    NotSatisfiable,
}

fn resolve_preview_range(range_header: Option<&str>, file_size: u64) -> PreviewRange {
    let Some(range_header) = range_header else {
        return PreviewRange::Full;
    };
    let Some(range_value) = range_header.strip_prefix("bytes=") else {
        return PreviewRange::Full;
    };

    let parts: Vec<&str> = range_value.splitn(2, '-').collect();
    let start = parts
        .first()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(0);

    if file_size == 0 || start >= file_size {
        return PreviewRange::NotSatisfiable;
    }

    let end = if parts.len() > 1 && !parts[1].is_empty() {
        parts[1]
            .parse::<u64>()
            .unwrap_or(file_size.saturating_sub(1))
    } else {
        file_size.saturating_sub(1)
    };

    if end < start {
        return PreviewRange::NotSatisfiable;
    }

    PreviewRange::Partial {
        start,
        end: end.min(file_size.saturating_sub(1)),
    }
}

async fn serve_preview_file(
    headers: &axum::http::HeaderMap,
    path: &FsPath,
    content_type: &'static str,
    cache_control: &'static str,
) -> Result<axum::response::Response, (StatusCode, String)> {
    let file_meta = tokio::fs::metadata(path)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let file_size = file_meta.len();
    // Preview files are regenerated in place (e.g. after an EXIF rotation), so tag
    // responses with an mtime/size ETag and answer conditional requests with 304.
    let etag = {
        let mtime = file_meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        format!("\"{:x}-{:x}\"", mtime, file_size)
    };
    let range_header = headers
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok());
    if range_header.is_none() {
        if let Some(if_none_match) = headers
            .get(header::IF_NONE_MATCH)
            .and_then(|value| value.to_str().ok())
        {
            if if_none_match == etag {
                return axum::response::Response::builder()
                    .status(StatusCode::NOT_MODIFIED)
                    .header(header::ETAG, etag)
                    .header(header::CACHE_CONTROL, cache_control)
                    .body(Body::empty())
                    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()));
            }
        }
    }

    match resolve_preview_range(range_header, file_size) {
        PreviewRange::NotSatisfiable => axum::response::Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{}", file_size))
            .header(header::ACCEPT_RANGES, "bytes")
            .body(Body::empty())
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())),
        PreviewRange::Partial { start, end } => {
            let content_length = end - start + 1;
            let mut file = File::open(path)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            use tokio::io::{AsyncReadExt, AsyncSeekExt};
            file.seek(std::io::SeekFrom::Start(start))
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            let limited = file.take(content_length);
            let stream = ReaderStream::new(limited);
            axum::response::Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {}-{}/{}", start, end, file_size),
                )
                .header(header::CONTENT_LENGTH, content_length.to_string())
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_TYPE, content_type)
                .header(header::CACHE_CONTROL, cache_control)
                .body(Body::from_stream(stream))
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
        }
        PreviewRange::Full => {
            let file = File::open(path)
                .await
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            let stream = ReaderStream::new(file);
            axum::response::Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_LENGTH, file_size.to_string())
                .header(header::ACCEPT_RANGES, "bytes")
                .header(header::CONTENT_TYPE, content_type)
                .header(header::CACHE_CONTROL, cache_control)
                .header(header::ETAG, etag)
                .body(Body::from_stream(stream))
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
        }
    }
}

const VIDEO_PREVIEW_TARGET_FPS: f64 = 30.0;

fn parse_ffprobe_frame_rate(value: &str) -> Option<f64> {
    let value = value.trim();
    if value.is_empty() {
        return None;
    }

    let (numerator, denominator) = value.split_once('/')?;
    let numerator = numerator.trim().parse::<f64>().ok()?;
    let denominator = denominator.trim().parse::<f64>().ok()?;
    if denominator <= 0.0 {
        return None;
    }

    let fps = numerator / denominator;
    if fps.is_finite() && fps > 0.0 {
        Some(fps)
    } else {
        None
    }
}

fn probe_video_frame_rate(source: &str) -> Option<f64> {
    let output = std::process::Command::new("ffprobe")
        .args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=avg_frame_rate,r_frame_rate",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            source,
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }

    let stdout = String::from_utf8(output.stdout).ok()?;
    stdout.lines().find_map(parse_ffprobe_frame_rate)
}

fn video_preview_fps_filter(source_fps: Option<f64>) -> Option<String> {
    match source_fps {
        Some(fps) if fps > VIDEO_PREVIEW_TARGET_FPS => {
            Some(format!("fps={VIDEO_PREVIEW_TARGET_FPS}"))
        }
        _ => None,
    }
}

fn video_preview_scale_filter(width: Option<i64>, height: Option<i64>) -> String {
    const MAX_WIDTH: i64 = 1280;
    const MAX_HEIGHT: i64 = 720;

    match (width, height) {
        (Some(width), Some(height)) if width > 0 && height > 0 && width <= MAX_WIDTH && height <= MAX_HEIGHT => {
            "scale=trunc(iw/2)*2:trunc(ih/2)*2".to_string()
        }
        (Some(_), Some(_)) => format!(
            "scale={MAX_WIDTH}:{MAX_HEIGHT}:force_original_aspect_ratio=decrease:force_divisible_by=2"
        ),
        _ => format!(
            "scale=w='min({MAX_WIDTH},iw)':h='min({MAX_HEIGHT},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
        ),
    }
}

#[derive(Clone, Copy)]
enum VideoPreviewEncoder {
    Av1Nvenc,
    LibvpxVp9,
}

fn video_preview_encoder_quality(encoder: VideoPreviewEncoder, quality: u8) -> u8 {
    match encoder {
        VideoPreviewEncoder::Av1Nvenc => quality,
        // libvpx-vp9 only accepts CRF values up to 63.
        VideoPreviewEncoder::LibvpxVp9 => quality.min(63),
    }
}

fn build_legacy_image_preview_args(
    source: &str,
    temp: &str,
    source_extension: &str,
    quality: u8,
    max_edge: u32,
) -> Vec<String> {
    let ext = source_extension
        .trim_start_matches('.')
        .to_ascii_lowercase();
    let input = if matches!(
        ext.as_str(),
        "apng"
            | "avif"
            | "psd"
            | "psb"
            | "dng"
            | "arw"
            | "cr2"
            | "cr3"
            | "nef"
            | "j2c"
            | "j2k"
            | "jp2"
            | "jpc"
            | "jxl"
            | "raf"
            | "rw2"
            | "orf"
    ) {
        format!("{}[0]", source)
    } else {
        source.to_string()
    };

    let mut args = vec![
        input,
        "-auto-orient".to_string(),
        "-colorspace".to_string(),
        "sRGB".to_string(),
    ];
    if max_edge > 0 {
        args.push("-resize".to_string());
        args.push(format!("{max_edge}x{max_edge}>"));
    }
    args.extend([
        "-define".to_string(),
        "webp:method=6".to_string(),
        "-quality".to_string(),
        quality.to_string(),
        format!("webp:{temp}"),
    ]);
    args
}

fn build_video_preview_args(
    encoder: VideoPreviewEncoder,
    source: &str,
    temp: &str,
    video_filter_chain: &str,
    quality: u8,
) -> Vec<String> {
    let mut args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-y".to_string(),
        "-i".to_string(),
        source.to_string(),
        "-map".to_string(),
        "0:v:0".to_string(),
        "-map".to_string(),
        // Map only the primary audio stream. Recent iPhone MOV files can also
        // contain an APAC spatial-audio stream that ffmpeg recognizes as audio
        // but cannot decode; mapping every audio stream makes preview encoding
        // fail before it starts.
        "0:a:0?".to_string(),
        "-vf".to_string(),
        video_filter_chain.to_string(),
        "-pix_fmt".to_string(),
        "yuv420p".to_string(),
        "-map_metadata".to_string(),
        "0".to_string(),
    ];

    match encoder {
        VideoPreviewEncoder::Av1Nvenc => {
            args.extend([
                "-c:v".to_string(),
                "av1_nvenc".to_string(),
                "-preset".to_string(),
                "p1".to_string(),
                "-rc".to_string(),
                "constqp".to_string(),
                "-qp".to_string(),
                video_preview_encoder_quality(encoder, quality).to_string(),
            ]);
        }
        VideoPreviewEncoder::LibvpxVp9 => {
            let effective_quality = video_preview_encoder_quality(encoder, quality);
            args.extend([
                "-c:v".to_string(),
                "libvpx-vp9".to_string(),
                "-deadline".to_string(),
                "realtime".to_string(),
                "-cpu-used".to_string(),
                "8".to_string(),
                "-row-mt".to_string(),
                "1".to_string(),
                "-tile-columns".to_string(),
                "2".to_string(),
                "-tile-rows".to_string(),
                "1".to_string(),
                "-crf".to_string(),
                effective_quality.to_string(),
                "-b:v".to_string(),
                "0".to_string(),
            ]);
        }
    }

    args.extend([
        "-c:a".to_string(),
        "libopus".to_string(),
        "-b:a".to_string(),
        "64k".to_string(),
        "-f".to_string(),
        "webm".to_string(),
        temp.to_string(),
    ]);

    args
}

async fn remove_legacy_video_preview_paths(storage: &crate::storage::Storage, uuid: &str) {
    for path in storage.get_photo_preview_paths(uuid, "mp4") {
        let _ = tokio::fs::remove_file(path).await;
    }
    let _ = tokio::fs::remove_file(fallback_photo_preview_path(uuid, "mp4")).await;
}

pub(crate) async fn remove_cached_photo_previews(storage: &crate::storage::Storage, uuid: &str) {
    let mut paths = storage.get_all_photo_preview_paths(uuid);
    paths.extend(fallback_photo_preview_paths(uuid));
    for path in paths {
        let marker = crate::common::thumbnail::heic_primary_cache_marker_path(&path);
        let _ = tokio::fs::remove_file(path).await;
        let _ = tokio::fs::remove_file(marker).await;
    }
    remove_cached_photo_heic_high_quality(storage, uuid).await;
}

pub(crate) async fn remove_cached_photo_heic_high_quality(
    storage: &crate::storage::Storage,
    uuid: &str,
) {
    let mut paths = storage.get_all_photo_heic_high_quality_paths(uuid);
    paths.push(fallback_photo_heic_high_quality_path(uuid));
    for path in paths {
        let _ = tokio::fs::remove_file(path).await;
    }
}

pub(crate) async fn clear_photo_preview_cache(storage: &crate::storage::Storage) {
    for pool in storage.get_pools() {
        let _ =
            tokio::fs::remove_dir_all(std::path::PathBuf::from(pool.path).join("photo-previews"))
                .await;
    }
    let _ = tokio::fs::remove_dir_all(fallback_photo_preview_base_dir()).await;
}

pub(crate) async fn clear_photo_heic_high_quality_cache(storage: &crate::storage::Storage) {
    for pool in storage.get_pools() {
        let _ = tokio::fs::remove_dir_all(
            std::path::PathBuf::from(pool.path).join("photo-heic-high-quality"),
        )
        .await;
    }
    let _ = tokio::fs::remove_dir_all(fallback_photo_heic_high_quality_base_dir()).await;
}

pub(crate) async fn ensure_cached_photo_heic_high_quality(
    storage: &crate::storage::Storage,
    metadata: &dyn crate::common::metadata::MetadataStore,
    asset: &PhotoAsset,
) -> Result<Option<std::path::PathBuf>, String> {
    if !is_heic_asset(asset) {
        return Err("High-quality PNG is only available for HEIC images".to_string());
    }

    let read_path = storage
        .get_read_path(&asset.file_uuid)
        .or_else(|| metadata.get_local_path(asset.ino));
    let Some(read_path) = read_path else {
        return Ok(None);
    };
    let original_modified = std::fs::metadata(&read_path)
        .and_then(|meta| meta.modified())
        .ok();
    let output_paths = current_photo_heic_high_quality_paths(storage, &asset.file_uuid);

    if let Some(current) = output_paths
        .iter()
        .find(|path| cached_preview_is_current(path, original_modified))
    {
        return Ok(Some(current.clone()));
    }

    let primary = output_paths
        .first()
        .cloned()
        .ok_or_else(|| "No HEIC high-quality cache path available".to_string())?;
    let task_read_path = read_path;
    let task_output_path = primary.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let parent = task_output_path
            .parent()
            .ok_or_else(|| "HEIC high-quality output path has no parent".to_string())?;
        std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
        let filename = task_output_path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("high-quality.png");
        let temp_path = parent.join(format!(".{}.{}.tmp.png", filename, uuid::Uuid::new_v4()));

        let result =
            crate::common::thumbnail::write_heic_primary_png(&task_read_path, &temp_path, None)
                .and_then(|()| {
                    std::fs::rename(&temp_path, &task_output_path).map_err(|error| {
                        format!("HEIC high-quality PNG could not be saved: {error}")
                    })
                });
        if result.is_err() {
            let _ = std::fs::remove_file(temp_path);
        }
        result
    })
    .await
    .map_err(|error| error.to_string())??;

    for mirror in output_paths.iter().skip(1) {
        if let Some(parent) = mirror.parent() {
            if tokio::fs::create_dir_all(parent).await.is_err() {
                continue;
            }
        }
        if let Err(error) = tokio::fs::copy(&primary, mirror).await {
            eprintln!(
                "HEIC high-quality: failed to mirror {} to {}: {}",
                primary.display(),
                mirror.display(),
                error
            );
        }
    }

    Ok(Some(primary))
}

pub(crate) async fn ensure_cached_photo_preview(
    storage: &crate::storage::Storage,
    metadata: &dyn crate::common::metadata::MetadataStore,
    config_store: &ConfigStore,
    asset: &PhotoAsset,
    force: bool,
) -> Result<Option<std::path::PathBuf>, String> {
    let preview_extension = photo_preview_extension(&asset.media_type)
        .ok_or_else(|| format!("Unsupported photo media type: {}", asset.media_type))?;
    let preview_paths = current_photo_preview_paths(storage, &asset.file_uuid, preview_extension);

    let read_path = storage
        .get_read_path(&asset.file_uuid)
        .or_else(|| metadata.get_local_path(asset.ino));
    let Some(read_path) = read_path else {
        return Ok(None);
    };
    let original_modified = std::fs::metadata(&read_path)
        .and_then(|meta| meta.modified())
        .ok();
    let preview_settings = load_photo_preview_settings(config_store);
    let is_heic = asset.media_type == "image"
        && matches!(
            asset
                .extension
                .trim_start_matches('.')
                .to_ascii_lowercase()
                .as_str(),
            "heic" | "heif"
        );

    if !force {
        if let Some(current) = preview_paths.iter().find(|path| {
            cached_preview_is_current(path, original_modified)
                && (!is_heic
                    || crate::common::thumbnail::heic_primary_cache_marker_path(path).exists())
        }) {
            if asset.media_type == "video" {
                remove_legacy_video_preview_paths(storage, &asset.file_uuid).await;
            }
            return Ok(Some(current.clone()));
        }
    }

    let primary = preview_paths
        .first()
        .cloned()
        .ok_or_else(|| "No preview cache path available".to_string())?;
    generate_photo_preview_file(
        read_path,
        primary.clone(),
        asset.extension.clone(),
        asset.media_type.clone(),
        asset.width,
        asset.height,
        preview_settings,
    )
    .await?;
    if is_heic {
        let marker = crate::common::thumbnail::heic_primary_cache_marker_path(&primary);
        if let Err(e) = tokio::fs::write(&marker, b"").await {
            eprintln!(
                "Photo preview: failed to write cache marker {}: {}",
                marker.display(),
                e
            );
        }
    }

    for mirror in preview_paths.iter().skip(1) {
        if mirror == &primary {
            continue;
        }
        if let Some(parent) = mirror.parent() {
            if let Err(e) = tokio::fs::create_dir_all(parent).await {
                eprintln!(
                    "Photo preview: failed to create mirror dir {}: {}",
                    parent.display(),
                    e
                );
                continue;
            }
        }
        if let Err(e) = tokio::fs::copy(&primary, mirror).await {
            eprintln!(
                "Photo preview: failed to mirror {} to {}: {}",
                primary.display(),
                mirror.display(),
                e
            );
        } else if is_heic {
            let marker = crate::common::thumbnail::heic_primary_cache_marker_path(mirror);
            let _ = tokio::fs::write(marker, b"").await;
        }
    }

    if asset.media_type == "video" {
        remove_legacy_video_preview_paths(storage, &asset.file_uuid).await;
    }

    Ok(Some(primary))
}

async fn generate_photo_preview_file(
    read_path: std::path::PathBuf,
    output_path: std::path::PathBuf,
    source_extension: String,
    media_type: String,
    source_width: Option<i64>,
    source_height: Option<i64>,
    settings: PhotoPreviewSettings,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let ext = source_extension
            .trim_start_matches('.')
            .to_ascii_lowercase();
        let source = read_path
            .to_str()
            .ok_or_else(|| "Source path is not valid UTF-8".to_string())?;
        let output_parent = output_path
            .parent()
            .ok_or_else(|| "Preview output path has no parent directory".to_string())?;
        std::fs::create_dir_all(output_parent).map_err(|e| e.to_string())?;

        let output_filename = output_path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("preview");
        let temp_path =
            output_parent.join(format!(".{}.{}.tmp", output_filename, uuid::Uuid::new_v4()));
        let temp = temp_path
            .to_str()
            .ok_or_else(|| "Temporary preview path is not valid UTF-8".to_string())?;

        let result = if media_type == "video" {
            let source_fps = probe_video_frame_rate(source);
            let scale_filter = video_preview_scale_filter(source_width, source_height);
            let video_filter_chain = match video_preview_fps_filter(source_fps) {
                Some(fps_filter) => format!("{fps_filter},{scale_filter}"),
                None => scale_filter,
            };
            let quality = settings.video_crf;
            let attempts = [
                VideoPreviewEncoder::Av1Nvenc,
                VideoPreviewEncoder::LibvpxVp9,
            ];
            let mut last_error = None;
            for encoder in attempts {
                let args =
                    build_video_preview_args(encoder, source, temp, &video_filter_chain, quality);
                match run_command("ffmpeg", &args) {
                    Ok(()) => {
                        last_error = None;
                        break;
                    }
                    Err(e) => {
                        last_error = Some(e);
                        let _ = std::fs::remove_file(&temp_path);
                    }
                }
            }
            match last_error {
                Some(err) => Err(err),
                None => Ok(()),
            }
        } else if media_type == "image" {
            let quality = settings.webp_quality;
            let max_edge = (settings.max_edge > 0).then_some(settings.max_edge);
            if matches!(ext.as_str(), "heic" | "heif") {
                crate::common::thumbnail::decode_heic_primary_png(&read_path, max_edge)
                    .and_then(|png| {
                        image::load_from_memory(&png)
                            .map_err(|error| format!("Decoded HEIC PNG is invalid: {error}"))
                    })
                    .and_then(|image| {
                        crate::common::thumbnail::encode_webp_lossy(&image, quality)
                            .ok_or_else(|| "Failed to encode HEIC preview as WebP".to_string())
                    })
                    .and_then(|webp| {
                        std::fs::write(&temp_path, webp).map_err(|error| error.to_string())
                    })
            } else if ext == "jxr" {
                crate::common::thumbnail::decode_jxr_primary_png(&read_path, max_edge)
                    .and_then(|png| {
                        image::load_from_memory(&png)
                            .map_err(|error| format!("Decoded JXR PNG is invalid: {error}"))
                    })
                    .and_then(|image| {
                        crate::common::thumbnail::encode_webp_lossy(&image, quality)
                            .ok_or_else(|| "Failed to encode JXR preview as WebP".to_string())
                    })
                    .and_then(|webp| {
                        std::fs::write(&temp_path, webp).map_err(|error| error.to_string())
                    })
            } else {
                let imagemagick_result = run_imagemagick(&build_legacy_image_preview_args(
                    source,
                    temp,
                    ext.as_str(),
                    quality,
                    settings.max_edge,
                ));
                if matches!(ext.as_str(), "apng" | "avif") {
                    imagemagick_result.or_else(|imagemagick_error| {
                        let _ = std::fs::remove_file(&temp_path);
                        let ffmpeg_args = vec![
                            "-hide_banner".to_string(),
                            "-loglevel".to_string(),
                            "error".to_string(),
                            "-y".to_string(),
                            "-i".to_string(),
                            source.to_string(),
                            "-map".to_string(),
                            "0:v:0".to_string(),
                            "-frames:v".to_string(),
                            "1".to_string(),
                            "-vf".to_string(),
                            "format=rgba".to_string(),
                            "-c:v".to_string(),
                            "libwebp".to_string(),
                            "-quality".to_string(),
                            quality.to_string(),
                            "-compression_level".to_string(),
                            "6".to_string(),
                            "-f".to_string(),
                            "webp".to_string(),
                            temp.to_string(),
                        ];
                        run_command("ffmpeg", &ffmpeg_args).map_err(|ffmpeg_error| {
                            format!(
                                "ImageMagick conversion failed: {}; ffmpeg fallback failed: {}",
                                imagemagick_error, ffmpeg_error
                            )
                        })
                    })
                } else {
                    imagemagick_result
                }
            }
        } else {
            Err(format!("Unsupported photo media type: {}", media_type))
        };

        if let Err(e) = result {
            let _ = std::fs::remove_file(&temp_path);
            return Err(e);
        }

        std::fs::rename(&temp_path, &output_path).map_err(|e| {
            let _ = std::fs::remove_file(&temp_path);
            e.to_string()
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

fn run_imagemagick(args: &[String]) -> Result<(), String> {
    let mut last_error = None;
    for program in ["magick", "convert"] {
        match run_command(program, args) {
            Ok(()) => return Ok(()),
            Err(e) => last_error = Some(e),
        }
    }
    Err(last_error.unwrap_or_else(|| "ImageMagick conversion failed".to_string()))
}

fn run_command(program: &str, args: &[String]) -> Result<(), String> {
    let output = std::process::Command::new(program)
        .args(args)
        .output()
        .map_err(|e| format!("{} failed to start: {}", program, e))?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        Err(format!("{} failed: {}", program, stderr.trim()))
    }
}

fn run_imagemagick_output(args: &[String]) -> Option<Vec<u8>> {
    for program in ["magick", "convert"] {
        if let Ok(output) = std::process::Command::new(program).args(args).output() {
            if output.status.success() && !output.stdout.is_empty() {
                return Some(output.stdout);
            }
        }
    }
    None
}

async fn generate_face_thumbnail_data(
    read_path: std::path::PathBuf,
    extension: String,
    media_type: String,
    face: PhotoAssetFace,
) -> Option<Vec<u8>> {
    tokio::task::spawn_blocking(move || -> Option<Vec<u8>> {
        use image::{imageops::FilterType, GenericImageView};
        use std::process::Command;

        let ext = extension.trim_start_matches('.').to_ascii_lowercase();
        let path = read_path.to_str()?;
        let is_video = media_type == "video";
        let needs_imagemagick =
            crate::common::media_types::is_imagemagick_thumbnail_extension(&ext);

        let image = if is_video {
            let seek = face
                .frame_ms
                .map(|ms| format!("{:.3}", ms.max(0) as f64 / 1000.0))
                .unwrap_or_else(|| "1".to_string());
            let output = Command::new("ffmpeg")
                .args([
                    "-ss",
                    seek.as_str(),
                    "-i",
                    path,
                    "-vframes",
                    "1",
                    "-f",
                    "image2pipe",
                    "-vcodec",
                    "png",
                    "-",
                ])
                .output()
                .ok()?;
            if !output.status.success() || output.stdout.is_empty() {
                return None;
            }
            image::load_from_memory(&output.stdout).ok()?
        } else if matches!(ext.as_str(), "heic" | "heif") {
            let png_data =
                crate::common::thumbnail::decode_heic_primary_png(&read_path, None).ok()?;
            image::load_from_memory(&png_data).ok()?
        } else if ext == "jxr" {
            let png_data =
                crate::common::thumbnail::decode_jxr_primary_png(&read_path, None).ok()?;
            image::load_from_memory(&png_data).ok()?
        } else if needs_imagemagick {
            let input = if matches!(
                ext.as_str(),
                "apng"
                    | "avif"
                    | "psd"
                    | "psb"
                    | "dng"
                    | "arw"
                    | "cr2"
                    | "cr3"
                    | "nef"
                    | "j2c"
                    | "j2k"
                    | "jp2"
                    | "jpc"
                    | "jxl"
                    | "raf"
                    | "rw2"
                    | "orf"
            ) {
                format!("{}[0]", path)
            } else {
                path.to_string()
            };
            let args = vec![input, "-auto-orient".to_string(), "png:-".to_string()];
            let png_data = if let Some(output) = run_imagemagick_output(&args) {
                output
            } else if matches!(ext.as_str(), "apng" | "avif") {
                let output = Command::new("ffmpeg")
                    .args([
                        "-hide_banner",
                        "-loglevel",
                        "error",
                        "-y",
                        "-i",
                        path,
                        "-map",
                        "0:v:0",
                        "-frames:v",
                        "1",
                        "-f",
                        "image2pipe",
                        "-vcodec",
                        "png",
                        "-",
                    ])
                    .output()
                    .ok()?;
                if !output.status.success() || output.stdout.is_empty() {
                    return None;
                }
                output.stdout
            } else {
                return None;
            };
            image::load_from_memory(&png_data).ok()?
        } else {
            let image_data = std::fs::read(&read_path).ok()?;
            let decoded = image::load_from_memory(&image_data).ok()?;
            let orientation = crate::common::exif_orientation::read_orientation_numeric(&read_path);
            crate::common::exif_orientation::apply_orientation(decoded, orientation)
        };

        let (image_w, image_h) = image.dimensions();
        if image_w == 0 || image_h == 0 {
            return None;
        }

        let max_coord = face
            .bbox_x
            .max(face.bbox_y)
            .max(face.bbox_w)
            .max(face.bbox_h);
        let normalized = max_coord <= 1.5;
        let bbox_x = if normalized {
            face.bbox_x * image_w as f64
        } else {
            face.bbox_x
        };
        let bbox_y = if normalized {
            face.bbox_y * image_h as f64
        } else {
            face.bbox_y
        };
        let bbox_w = if normalized {
            face.bbox_w * image_w as f64
        } else {
            face.bbox_w
        };
        let bbox_h = if normalized {
            face.bbox_h * image_h as f64
        } else {
            face.bbox_h
        };
        if bbox_w <= 1.0 || bbox_h <= 1.0 {
            return None;
        }

        let center_x = bbox_x + bbox_w / 2.0;
        let center_y = bbox_y + bbox_h / 2.0;
        let desired_side = bbox_w.max(bbox_h) * 1.75;
        let max_side = (image_w as f64).min(image_h as f64);
        let side = desired_side.clamp(16.0, max_side);
        let max_x = (image_w as f64 - side).max(0.0);
        let max_y = (image_h as f64 - side).max(0.0);
        let crop_x = (center_x - side / 2.0).clamp(0.0, max_x).round() as u32;
        let crop_y = (center_y - side / 2.0).clamp(0.0, max_y).round() as u32;
        let crop_side = side
            .round()
            .max(1.0)
            .min((image_w - crop_x).min(image_h - crop_y) as f64) as u32;
        if crop_side == 0 {
            return None;
        }

        let crop = image.crop_imm(crop_x, crop_y, crop_side, crop_side);
        let avatar = crop.resize_exact(192, 192, FilterType::Lanczos3);
        crate::common::thumbnail::encode_thumbnail_webp_lossy(&avatar)
    })
    .await
    .unwrap_or(None)
}

pub(crate) fn normalize_camera_text(value: Option<&str>) -> Option<String> {
    let text = value
        .map(|value| value.split_whitespace().collect::<Vec<_>>().join(" "))
        .unwrap_or_default();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

pub(crate) fn camera_option_search_text(
    label: &str,
    make: Option<&str>,
    model: Option<&str>,
) -> String {
    let mut values = vec![label.trim().to_string()];
    if let Some(make) = make {
        let make = make.trim();
        if !make.is_empty() {
            values.push(make.to_string());
        }
    }
    if let Some(model) = model {
        let model = model.trim();
        if !model.is_empty() {
            values.push(model.to_string());
        }
    }
    values
        .into_iter()
        .flat_map(|value| {
            value
                .split_whitespace()
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>()
        .join(" ")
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

fn place_geocode_cache() -> &'static Mutex<HashMap<String, PhotoGeocodeMetadata>> {
    PLACE_GEOCODE_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn nominatim_client() -> &'static reqwest::Client {
    NOMINATIM_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(NOMINATIM_USER_AGENT)
            .timeout(Duration::from_secs(5))
            .build()
            .expect("failed to build Nominatim client")
    })
}

fn coordinate_like_place_label(value: &str) -> bool {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return false;
    }

    let lower = trimmed.to_ascii_lowercase();
    if lower.contains("gpsposition") || lower.contains("iso6709") || lower.contains("deg") {
        return true;
    }
    let sign_count = trimmed.chars().filter(|ch| matches!(ch, '+' | '-')).count();
    if sign_count >= 2 && !trimmed.chars().any(|ch| ch.is_ascii_alphabetic()) {
        return true;
    }
    if trimmed.contains('°')
        || trimmed.contains('º')
        || trimmed.contains('′')
        || trimmed.contains('″')
    {
        return true;
    }

    let has_digit = trimmed.chars().any(|ch| ch.is_ascii_digit());
    let has_cardinal = trimmed
        .split(|ch: char| !ch.is_ascii_alphabetic())
        .any(|token| {
            matches!(
                token.to_ascii_uppercase().as_str(),
                "N" | "S" | "E" | "W" | "NORTH" | "SOUTH" | "EAST" | "WEST"
            )
        });
    let numeric_chunks = trimmed
        .split(|ch: char| !(ch.is_ascii_digit() || matches!(ch, '.' | '+' | '-' | ',')))
        .filter(|chunk| chunk.chars().any(|ch| ch.is_ascii_digit()))
        .count();

    has_digit
        && (has_cardinal
            || (numeric_chunks >= 2
                && (trimmed.contains(',') || trimmed.contains('+') || trimmed.contains('-'))))
}

fn address_component(address: &HashMap<String, String>, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|key| {
        address
            .get(*key)
            .and_then(|value| normalize_camera_text(Some(value)))
    })
}

fn push_unique_part(parts: &mut Vec<String>, part: Option<String>) {
    let Some(part) = part else {
        return;
    };
    if parts.last().map(|last| last == &part).unwrap_or(false) {
        return;
    }
    parts.push(part);
}

fn build_reverse_geocoded_place_label(result: &NominatimReverseResponse) -> Option<String> {
    let detail = address_component(
        &result.address,
        &[
            "neighbourhood",
            "suburb",
            "city_district",
            "quarter",
            "hamlet",
        ],
    );
    let locality = address_component(
        &result.address,
        &["city", "town", "village", "municipality"],
    );
    let region = address_component(&result.address, &["county", "state", "country"]);

    // A building-zoom reverse hit that lands on a named POI (park, station,
    // shop, …) carries its name; prefer it over pure address parts. Road hits
    // also carry a name, but "国道16号" is a worse label than the
    // neighbourhood, so highways fall through to the address form.
    let facility = result
        .name
        .as_deref()
        .filter(|_| !matches!(result.category.as_deref(), Some("highway")))
        .and_then(|value| normalize_camera_text(Some(value)));

    let mut parts = Vec::new();
    if let Some(facility) = facility {
        push_unique_part(&mut parts, Some(facility));
        push_unique_part(&mut parts, locality.or(detail));
    } else {
        push_unique_part(&mut parts, detail);
        push_unique_part(&mut parts, locality);
        push_unique_part(&mut parts, region);
    }

    if parts.is_empty() {
        normalize_camera_text(result.display_name.as_deref())
    } else {
        Some(parts.join(", "))
    }
}

fn push_unique_address_part(parts: &mut Vec<String>, part: Option<String>) {
    let Some(part) = part else {
        return;
    };
    if parts.iter().any(|existing| existing == &part) {
        return;
    }
    parts.push(part);
}

fn build_reverse_geocoded_full_address(result: &NominatimReverseResponse) -> Option<String> {
    let country_code = address_component(&result.address, &["country_code"])
        .map(|value| value.to_ascii_lowercase());
    let country = address_component(&result.address, &["country"]);
    let state = address_component(&result.address, &["state", "province", "region"]);
    let is_japanese_address = country_code.as_deref() == Some("jp")
        || country.as_deref() == Some("日本")
        || state
            .as_deref()
            .map(|value| matches!(value.chars().last(), Some('都' | '道' | '府' | '県')))
            .unwrap_or(false);

    if !is_japanese_address {
        return normalize_camera_text(result.display_name.as_deref());
    }

    let mut parts = Vec::new();
    push_unique_address_part(&mut parts, state);
    push_unique_address_part(
        &mut parts,
        address_component(
            &result.address,
            &["city", "municipality", "town", "village"],
        ),
    );
    push_unique_address_part(
        &mut parts,
        address_component(&result.address, &["county", "city_district", "borough"]),
    );
    push_unique_address_part(
        &mut parts,
        address_component(
            &result.address,
            &["suburb", "quarter", "neighbourhood", "hamlet"],
        ),
    );
    push_unique_address_part(
        &mut parts,
        address_component(
            &result.address,
            &["road", "pedestrian", "residential", "path"],
        ),
    );
    push_unique_address_part(
        &mut parts,
        address_component(&result.address, &["house_number"]),
    );

    if parts.is_empty() {
        normalize_camera_text(result.display_name.as_deref())
    } else {
        Some(parts.join(""))
    }
}

async fn reverse_geocode_metadata(
    cache_key: String,
    lat: f64,
    lon: f64,
) -> Option<PhotoGeocodeMetadata> {
    let lat = lat.to_string();
    let lon = lon.to_string();
    let response = nominatim_client()
        .get(NOMINATIM_REVERSE_ENDPOINT)
        .query(&[
            ("format", "jsonv2"),
            ("addressdetails", "1"),
            // Building-level zoom so POI/facility names come back; the label
            // builder falls back to neighbourhood parts when the hit is
            // unnamed or a road.
            ("zoom", "18"),
            ("accept-language", "ja"),
            ("lat", lat.as_str()),
            ("lon", lon.as_str()),
        ])
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }

    let parsed = response.json::<NominatimReverseResponse>().await.ok()?;
    Some(PhotoGeocodeMetadata {
        cache_key,
        place_label: build_reverse_geocoded_place_label(&parsed),
        full_address: build_reverse_geocoded_full_address(&parsed),
        postal_code: address_component(&parsed.address, &["postcode"]),
    })
}

// Resolve all uncached GPS coordinates without waiting for someone to open the
// Places tab: sweep shortly after startup and then periodically, so place
// labels, full addresses, and postal codes for newly synced photos are ready
// ahead of time. Each sweep only queues cache misses; resolved metadata
// persists in SQLite, so a steady-state sweep never touches Nominatim.
pub fn spawn_place_geocode_backfill(store: Arc<PhotoStore>, config_store: Arc<ConfigStore>) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        loop {
            let photo_explorer_enabled = config_store
                .load()
                .ok()
                .flatten()
                .and_then(|cfg| cfg.photo_explorer_enabled)
                .unwrap_or(true);
            if photo_explorer_enabled {
                hydrate_place_label_cache(&store);
                let candidates = store.list_place_geocode_candidates().unwrap_or_default();
                let mut seen = HashSet::new();
                for (lat, lon) in candidates {
                    if !(lat.is_finite() && lon.is_finite()) {
                        continue;
                    }
                    let cache_key = geocode_cache_key(lat, lon);
                    if !seen.insert(cache_key.clone()) {
                        continue;
                    }
                    let cached = place_geocode_cache()
                        .lock()
                        .map(|cache| cache.contains_key(&cache_key))
                        .unwrap_or(false);
                    if cached {
                        continue;
                    }
                    spawn_place_label_warmup(store.clone(), cache_key, lat, lon);
                }
            }
            tokio::time::sleep(Duration::from_secs(30 * 60)).await;
        }
    });
}

// Seed the in-memory geocoding cache from SQLite once per process so resolved
// place names and postal addresses survive restarts.
fn hydrate_place_label_cache(store: &Arc<PhotoStore>) {
    PLACE_LABEL_CACHE_HYDRATED.get_or_init(|| {
        let Ok(rows) = store.list_geocode_metadata() else {
            return;
        };
        if let Ok(mut cache) = place_geocode_cache().lock() {
            for metadata in rows {
                cache.entry(metadata.cache_key.clone()).or_insert(metadata);
            }
        }
    });
}

fn place_label_inflight() -> &'static Mutex<HashSet<String>> {
    PLACE_LABEL_INFLIGHT.get_or_init(|| Mutex::new(HashSet::new()))
}

fn nominatim_serial_lock() -> &'static tokio::sync::Mutex<()> {
    NOMINATIM_SERIAL_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

fn spawn_place_label_warmup(store: Arc<PhotoStore>, cache_key: String, lat: f64, lon: f64) {
    {
        let Ok(mut inflight) = place_label_inflight().lock() else {
            return;
        };
        if !inflight.insert(cache_key.clone()) {
            return;
        }
    }
    tokio::spawn(async move {
        {
            // Nominatim usage policy allows at most one request per second;
            // serialize warmups and keep the lock across the cooldown.
            let _serial = nominatim_serial_lock().lock().await;
            if let Some(metadata) = reverse_geocode_metadata(cache_key.clone(), lat, lon).await {
                if let Ok(mut cache) = place_geocode_cache().lock() {
                    cache.insert(cache_key.clone(), metadata.clone());
                }
                let _ = store.upsert_geocode_metadata(&metadata);
            }
            tokio::time::sleep(Duration::from_millis(1100)).await;
        }
        if let Ok(mut inflight) = place_label_inflight().lock() {
            inflight.remove(&cache_key);
        }
    });
}

async fn queue_photo_index(state: &Arc<super::ApiState>, asset: &PhotoAsset) -> bool {
    if !state.ai_processing_enabled {
        return false;
    }
    let config = state.config_store.load().ok().flatten();
    let photo_explorer_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_explorer_enabled)
        .unwrap_or(true);
    if !photo_explorer_enabled {
        return false;
    }
    let face_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_face_detection_enabled)
        .unwrap_or(true);
    let similarity_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_similarity_detection_enabled)
        .unwrap_or(true);
    let video_enabled = config
        .as_ref()
        .and_then(|cfg| cfg.photo_video_analysis_enabled)
        .unwrap_or(true);
    let is_video = asset.media_type.eq_ignore_ascii_case("video");
    let is_image = asset.media_type.eq_ignore_ascii_case("image");
    let has_photo_work = if is_video {
        face_enabled && video_enabled
    } else if is_image {
        face_enabled || similarity_enabled
    } else {
        false
    };
    if !has_photo_work {
        return false;
    }

    // Folder and extension visibility rules only decide what the user sees in
    // Photo Explorer. Background photo analysis still runs for assets under a
    // photo root so face clusters, duplicate groups, and previews are ready if
    // the asset later becomes visible. RAG image/OCR indexing is handled by the
    // separate rag_index task and does not depend on Photo Explorer settings.
    let task_id = uuid::Uuid::new_v4().to_string();
    let task = crate::workers::task_queue::Task {
        id: task_id.clone(),
        task_type: "photo_index".to_string(),
        payload: serde_json::json!({
            "asset_id": asset.id,
            "uuid": asset.file_uuid,
            "ino": asset.ino,
            "filename": asset.filename,
            "path": asset.virtual_path,
            "media_type": asset.media_type,
            "extension": asset.extension,
            "size": asset.size,
            "modified_at": asset.modified_at,
            "captured_at": asset.captured_at,
        }),
    };
    match state.task_queue.enqueue(&task).await {
        Ok(()) => {
            if let Err(e) = state
                .photo_store
                .mark_asset_index_queued(asset.id, &task_id)
            {
                eprintln!("Failed to mark photo asset queued: {}", e);
            }
            true
        }
        Err(e) => {
            eprintln!("Failed to enqueue photo index task: {}", e);
            false
        }
    }
}

fn queue_photo_similarity_refresh(state: &Arc<super::ApiState>, asset_id: i64) {
    if let Err(e) = state
        .photo_similarity_tx
        .try_send(PhotoSimilarityJob { asset_id })
    {
        eprintln!(
            "Failed to enqueue photo similarity refresh for asset {}: {}",
            asset_id, e
        );
    }
}

#[cfg(test)]
mod tests {
    use super::{
        build_legacy_image_preview_args, build_reverse_geocoded_full_address,
        build_reverse_geocoded_place_label, build_video_preview_args, coordinate_like_place_label,
        is_heic_extension, photo_preview_content_type, photo_preview_extension,
        requested_ids_match, resolve_preview_range, serve_preview_file,
        video_preview_encoder_quality, video_preview_fps_filter, video_preview_scale_filter,
        NominatimReverseResponse, PreviewRange, VideoPreviewEncoder,
    };
    use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
    use std::collections::{HashMap, HashSet};

    #[test]
    fn semantic_id_filters_support_any_and_all_matching() {
        let available = HashSet::from([10, 20]);

        assert!(requested_ids_match(&[], &available, false));
        assert!(requested_ids_match(&[20, 30], &available, false));
        assert!(!requested_ids_match(&[30, 40], &available, false));
        assert!(requested_ids_match(&[10, 20], &available, true));
        assert!(!requested_ids_match(&[10, 30], &available, true));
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
    fn video_preview_quality_stays_high_for_nvenc() {
        assert_eq!(
            video_preview_encoder_quality(VideoPreviewEncoder::Av1Nvenc, 80),
            80
        );
    }

    #[test]
    fn video_preview_quality_caps_vp9_to_supported_range() {
        assert_eq!(
            video_preview_encoder_quality(VideoPreviewEncoder::LibvpxVp9, 80),
            63
        );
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
}
