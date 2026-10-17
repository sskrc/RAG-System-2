//! The photo search's routes (the search itself is `search::photos`): the
//! owner's and a share's search, and the frames a video's captions sample.

use crate::api::error::AppError;
use super::*;
use crate::search::photos::{
    check_query, run_page, run_page_with_debug, ScopeRefs, SearchMeta, SearchPage, SearchScope, Visibility, SCOPE_REFS_MAX,
};

#[derive(Debug, Deserialize, Default)]
pub struct SearchDebugQuery {
    #[serde(default)]
    pub debug: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct UnifiedSearchResponse {
    #[serde(flatten)]
    pub page: PhotoSearchResponse,
    pub search_meta: SearchMeta,
}

/// `POST /api/fs/photos/search`
/// The one photo search, for the gallery's owner side or a share's visitor
/// (`PhotoAccess`). A shared gallery searches the same three ways; its
/// scope and its people are the share's.
pub async fn search_photos(
    access: PhotoAccess,
    State(state): State<Arc<crate::api::ApiState>>,
    Query(debug_query): Query<SearchDebugQuery>,
    Json(payload): Json<SearchPhotosRequest>,
) -> Result<Json<UnifiedSearchResponse>, AppError> {
    access.require_gallery()?;
    let page = match access.shared() {
        None => {
            let uid = access.uid();
            let scope = SearchScope::owner(&state, uid);
            let debug = matches!(debug_query.debug.as_deref(), Some("1" | "true")) && state.is_admin_uid(uid);
            run_page_with_debug(&state, &scope, payload, debug).await?
        }
        Some(gallery) => shared_page(&state, gallery, access.uid(), payload).await?,
    };
    Ok(Json(UnifiedSearchResponse {
        page: PhotoSearchResponse {
            assets: page
                .assets
                .into_iter()
                .map(|row| {
                    let mut response = access.asset_response(row.asset);
                    response.match_frame_ms = row.match_frame_ms;
                    response
                })
                .collect(),
            resolved_people: page.resolved_people,
            cluster_keys: page.cluster_keys,
            next_offset: page.next_offset,
            has_more: page.has_more,
        },
        search_meta: page.search_meta,
    }))
}

/// One page of a shared gallery's search. The share's visibility rule
/// replaces the owner's, and the vector pre-filter speaks for the creator,
/// whose ACL the points carry. The share's root and the creator's
/// visibility hold in SQL as well: the payload's prefixes, places and people
/// searched the creator's whole library, and the offsets counted it
/// (security-review-fixes-2026-10-06.md SR-21). With words, the photos it shows
/// are named to the vector indexes, so their best 300 and the cut taken from
/// them are the share's own (SD-76). Names typed into the box are offered as
/// chips from the share's own people, not ANDed onto the query (AR-67).
async fn shared_page(
    state: &Arc<crate::api::ApiState>,
    gallery: &access::SharedGallery,
    creator: u32,
    mut payload: SearchPhotosRequest,
) -> Result<SearchPage, AppError> {
    use crate::api::shares;
    // Before the people and the heavy-read gate: a query too long to search
    // is not worth a slot (SE-55).
    check_query(payload.query.as_deref())?;
    let root = gallery.scope.clone();
    let summaries = shares::share_person_summaries(state, &root, creator).await?;
    let query_text = payload.query.clone().unwrap_or_default();
    let resolved_people = shares::resolve_people_for_share_query(state, &summaries, &query_text);
    payload.dir_prefixes = root.dir_prefixes_for_visitor(std::mem::take(&mut payload.dir_prefixes));
    let cluster_keys = {
        let mut keys: Vec<String> = payload
            .cluster_keys
            .iter()
            .cloned()
            .chain(resolved_people.iter().flat_map(|person| person.cluster_keys.clone()))
            .collect();
        keys.sort();
        keys.dedup();
        keys
    };
    let (visible_state, visible_root) = (state.clone(), root.clone());
    let visible = move |asset: &PhotoAsset| shares::photo_asset_visible_for_share(&visible_state, &visible_root, asset, creator);
    let has_words = payload.query.as_deref().is_some_and(|query| !query.trim().is_empty());
    let (work_state, work_root) = (state.clone(), root.clone());
    let (gate, within) = shares::share_heavy_read(move || {
        let gate = shares::share_asset_gate(&work_state, &work_root, creator);
        let within = if has_words {
            work_state
                .photo_store
                .gated_asset_refs(&gate, SCOPE_REFS_MAX)
                .map_err(|e| AppError::internal(e.to_string()))?
                .map(ScopeRefs::from_pairs)
        } else {
            None
        };
        Ok((gate, within))
    })
    .await?;
    let scope = SearchScope {
        index_uid: creator,
        prefilter_uid: Some(creator),
        gate: Some(gate),
        within,
        visible: Visibility::Custom(&visible),
        path_match: root.path_match(),
    };
    let mut page = run_page(state, &scope, payload).await?;
    page.resolved_people = resolved_people;
    page.cluster_keys = cluster_keys;
    Ok(page)
}

/// `GET /api/v1/worker/photos/assets/by-file/:uuid/caption-frames`
///
/// Which moments of a video a vision model should describe, from the vectors
/// the photo index already produced. Internal: the RAG worker asks before it
/// decides where to sample, so the expensive pass follows the cheap one
/// instead of guessing at a fixed interval.
///
/// An empty list means "no opinion" — the caller keeps its own sampling. That
/// is the honest answer when the photo index has not reached this file yet,
/// and it is why this returns 200 with nothing rather than 404.
pub async fn caption_frames(
    Path(uuid): Path<String>,
    State(state): State<Arc<crate::api::ApiState>>,
) -> impl IntoResponse {
    let Ok(Some(asset)) = state.photo_store.get_asset_by_file_uuid(&uuid) else {
        return (StatusCode::OK, Json(CaptionFramesResponse { frames: Vec::new() }))
            .into_response();
    };
    let frames = state
        .photo_store
        .clip_publish_frames(asset.id)
        .unwrap_or_default();
    let max = crate::common::env::env_optional_usize("AI_INDEX_VIDEO_MAX_CAPTION_FRAMES")
        .unwrap_or(crate::common::video_frames::DEFAULT_MAX_CAPTION_FRAMES);
    let frames = crate::common::video_frames::caption_timestamps(
        &frames,
        crate::common::video_frames::SCENE_COSINE,
        max,
    );
    (StatusCode::OK, Json(CaptionFramesResponse { frames })).into_response()
}

#[derive(Debug, Serialize)]
pub struct CaptionFramesResponse {
    /// Milliseconds from the start of the video.
    pub frames: Vec<i64>,
}
