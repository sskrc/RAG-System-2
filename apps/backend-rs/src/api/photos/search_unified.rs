//! One photo search, three retrievers.
//!
//! Before this, a photo could be found by *either* its name, place and camera
//! (a SQL `LIKE`) *or* its caption and OCR text (a vector search), and the
//! person searching had to pick which, with a toggle, before knowing which
//! one would work. The image vector — computed for every photo — reached
//! neither. This module asks all three at once and merges the answers.
//!
//! The three cannot be compared by score: a CLIP cosine, a bge-m3 cosine and
//! a BM25 rank live on different scales. They are merged by position instead
//! ([`crate::common::rank_fusion`]), and the filter bar is then applied to
//! the merged candidates as ordinary SQL. Visibility is decided last and in
//! Rust, exactly as the SQL-only path decides it, because that check is the
//! authority and a vector payload is only a hint.

use crate::api::error::AppError;
use super::*;
use crate::common::{qdrant, rank_fusion};
use crate::stores::photo_store::{PathMatch, PhotoAsset, PhotoAssetQuery};

/// Candidates pulled from each retriever before fusion.
///
/// Deep enough that the filter bar can discard most of a retriever's answer
/// and still leave a full page, shallow enough to stay one Qdrant round trip.
const CANDIDATES_PER_RETRIEVER: usize = 300;

/// Rows handed to one `IN (...)` — SQLite's default variable ceiling is 999
/// and the filter bar contributes parameters of its own.
const SQL_CHUNK: usize = 300;

/// Where a retriever's answer stops being an answer.
///
/// A nearest-neighbour search has no notion of "no match": ask it for 300 and
/// it returns the 300 closest points however far away they are. With a
/// library smaller than that, every photo comes back for every query, the
/// fusion reorders the whole gallery, and typing in the box looks like it
/// does nothing (dev, 521 assets, 2026-09-21: "ケーキ" returned 200 of 521,
/// top rows figurines). These cut "the closest 300" down to "the ones that
/// match".
///
/// Measured on dev with SigLIP 2, six real queries and two nonsense ones
/// ("xyzzy存在しない語", "あ"). Two facts decided the shape:
///
/// - **The absolute cosine does not separate on its own.** The nonsense query
///   scored 0.111 at the top where "ケーキ" scored 0.085: each query text
///   sits at its own distance from the whole collection, so a single number
///   cannot mean the same thing twice.
/// - **The shape of the distribution does.** A query with an answer is
///   peaked — its best is 2.1x to 4.5x its own median. A query with none is
///   flat: 1.7x for the nonsense string, 1.3x for a bare "あ".
///
/// So the cut is the higher of a floor and a multiple of *this query's own*
/// median, and the flat distributions fall away as a whole.
const CLIP_MIN_SCORE: f64 = 0.06;
const CLIP_MIN_MEDIAN_RATIO: f64 = 1.5;

/// The same cut for the caption/OCR retriever, as a bge-m3 cosine.
///
/// Absolute and nothing else, because this space behaves the other way
/// round: the scale is steady from query to query (every non-matching top
/// score measured on dev landed in 0.39..0.49, every matching one above
/// 0.55) but the distribution is flat either way, so a median ratio has
/// nothing to grip. 0.52 is the midpoint of that gap.
const TEXT_MIN_SCORE: f64 = 0.52;

fn clip_min_score() -> f64 {
    crate::common::env::env_optional_f64("PHOTO_SEARCH_CLIP_MIN_SCORE").unwrap_or(CLIP_MIN_SCORE)
}

fn clip_min_median_ratio() -> f64 {
    crate::common::env::env_optional_f64("PHOTO_SEARCH_CLIP_MIN_MEDIAN_RATIO")
        .unwrap_or(CLIP_MIN_MEDIAN_RATIO)
}

fn text_min_score() -> f64 {
    crate::common::env::env_optional_f64("PHOTO_SEARCH_TEXT_MIN_SCORE").unwrap_or(TEXT_MIN_SCORE)
}

/// Keep the candidates that score at least `min_score`, in the order the
/// retriever gave them, and say in the log what was cut.
///
/// That order is not always the score's. The text retriever ranks files by
/// relevance (the cosine blended with lexical overlap and unit weights) but
/// is cut on the raw cosine, so a miss can sit in front of hits. Stopping at
/// the first miss threw away everything behind it: on dev, 63 right answers
/// over 20 queries, and "集合写真" kept 1 of the 78 photos above the cut.
/// The log line is the one place the thresholds can be judged against a real
/// query without a rebuild, so it carries the numbers the cut was made from.
fn keep_above(retriever: &str, query: &str, min_score: f64, scored: &[(i64, f64)]) -> Vec<i64> {
    let kept: Vec<i64> = scored
        .iter()
        .filter(|(_, score)| *score >= min_score)
        .map(|(id, _)| *id)
        .collect();
    tracing::debug!(
        retriever,
        query,
        min_score,
        total = scored.len(),
        kept = kept.len(),
        best = scored.iter().map(|(_, score)| *score).fold(0.0, f64::max),
        median = {
            let mut scores: Vec<f64> = scored.iter().map(|(_, score)| *score).collect();
            scores.sort_by(|a, b| b.total_cmp(a));
            scores.get(scores.len() / 2).copied().unwrap_or(0.0)
        },
        "photo search relevance cut"
    );
    kept
}

/// The middle score of a candidate list that is already sorted best first.
///
/// Stands for "how close this query is to a photo it has nothing to do
/// with", which is the baseline [`CLIP_MIN_MEDIAN_RATIO`] is a multiple of.
/// Half of a 300-deep list cannot be answers on any library this search is
/// built for.
fn median_score(scored: &[(i64, f64)]) -> f64 {
    scored.get(scored.len() / 2).map(|(_, score)| *score).unwrap_or(0.0)
}

/// Weight of each retriever in the fusion, in the order they are fused.
const FUSION_WEIGHTS: [(&str, f64); 3] = [("clip", 1.0), ("text", 1.0), ("lexical", 1.0)];

/// What one retriever answered: the candidates that survived its cut, and —
/// for the debug view — everything it returned before the cut.
struct Retrieved {
    kept: Vec<i64>,
    /// Best first. `None` scores are the lexical index's, which ranks by BM25
    /// and has no score comparable across queries.
    scored: Vec<(i64, Option<f64>)>,
    min_score: Option<f64>,
}

impl Retrieved {
    fn empty() -> Self {
        Retrieved {
            kept: Vec::new(),
            scored: Vec::new(),
            min_score: None,
        }
    }

    fn cut(retriever: &str, query: &str, min_score: f64, scored: Vec<(i64, f64)>) -> Self {
        let kept = keep_above(retriever, query, min_score, &scored);
        Retrieved {
            kept,
            scored: scored.into_iter().map(|(id, score)| (id, Some(score))).collect(),
            min_score: Some(min_score),
        }
    }

    fn debug(&self) -> RetrieverDebug {
        let kept: HashSet<i64> = self.kept.iter().copied().collect();
        RetrieverDebug {
            min_score: self.min_score,
            kept: self.kept.len(),
            candidates: self
                .scored
                .iter()
                .map(|(ino, score)| DebugCandidate {
                    ino: *ino,
                    score: *score,
                    kept: kept.contains(ino),
                })
                .collect(),
        }
    }
}

/// Which library the search runs over, and who may see a row.
///
/// The owner's gallery and a public share differ only in these two answers,
/// so they share everything else.
pub(crate) struct SearchScope<'a> {
    /// Whose per-user index rules apply (`photo_user_index_*`).
    pub index_uid: u32,
    /// Whose ACL the vector pre-filter should express. `None` skips the
    /// pre-filter, for an admin or the physical-storage bypass.
    pub prefilter_uid: Option<u32>,
    /// The visibility and the scope (a share's subtree or album) as SQL, so
    /// the newest-first pages count only rows the caller may see
    /// (security-review-fixes-2026-10-06.md SR-21). `None`: SQL lets every row
    /// through and `visible` alone decides.
    pub gate: Option<AssetGate>,
    /// The photos the search is held to, for the vector indexes to be asked
    /// about those alone: a public share's. Otherwise the best 300 and the
    /// cut taken from them were the creator's whole library's, and the
    /// share's rows were found among them afterwards (SD-76). `None` for a
    /// scope that is the whole library, and for a share too large to name.
    pub within: Option<ScopeRefs>,
    /// The authority on whether a row may be returned.
    pub visible: Visibility<'a>,
    /// The path a word typed into the box, the place filter and the lexical
    /// index may match: a public share's visitor sees only the path inside
    /// the share (security-review-2026-10-12.md SE-5).
    pub path_match: PathMatch,
}

/// The photos of a scope, by what each vector index knows them as.
pub(crate) struct ScopeRefs {
    pub inos: Vec<i64>,
    pub uuids: Vec<String>,
}

/// The most photos of a scope that are named to the vector indexes. A share
/// larger than this is searched as before, and its rows found among the
/// library's best afterwards.
pub(crate) const SCOPE_REFS_MAX: usize = 3000;

impl ScopeRefs {
    pub(crate) fn from_pairs(pairs: Vec<(i64, String)>) -> Self {
        let (inos, uuids) = pairs.into_iter().unzip();
        Self { inos, uuids }
    }
}

/// How a row's visibility is decided. A closure would be simpler to read but
/// would have to outlive the borrow, and leaking one per request to buy that
/// is not a trade worth making.
pub(crate) enum Visibility<'a> {
    /// The signed-in owner: inode ACL plus their per-user index rules.
    Owner {
        state: &'a Arc<crate::api::ApiState>,
        uid: u32,
    },
    /// A public share, which answers the question its own way.
    Custom(&'a (dyn Fn(&PhotoAsset) -> bool + Send + Sync)),
}

impl SearchScope<'_> {
    /// The scope for a signed-in user looking at their own gallery.
    pub(crate) fn owner<'a>(state: &'a Arc<crate::api::ApiState>, uid: u32) -> SearchScope<'a> {
        SearchScope {
            index_uid: uid,
            prefilter_uid: (!state.is_admin_uid(uid)).then_some(uid),
            gate: Some(visibility::owner_asset_gate(state, uid)),
            within: None,
            visible: Visibility::Owner { state, uid },
            path_match: PathMatch::Absolute,
        }
    }

    /// Named `allows` rather than `is_visible` so it cannot be mistaken for
    /// `Inode::is_visible`, which the API layer must never call directly
    /// (`api::util::check_visible` is the authority, and a convention test
    /// enforces it by name).
    fn allows(&self, asset: &PhotoAsset) -> bool {
        match &self.visible {
            Visibility::Owner { state, uid } => {
                visibility::asset_visible_in_photo_index(state, asset, *uid)
            }
            Visibility::Custom(predicate) => predicate(asset),
        }
    }
}

/// Which retrievers answered, and which could not.
#[derive(Debug, Serialize, Default)]
pub struct SearchMeta {
    /// Candidate counts per retriever, for the UI and for the dev harness.
    pub retrievers: BTreeMap<String, usize>,
    /// Retrievers that failed this time. The search still returns results
    /// from the others; the UI says so rather than pretending.
    pub degraded: Vec<String>,
    /// Each retriever's answer before fusion. Only for an admin who asks with
    /// `?debug=1`: it is what the relevance cut and the fusion weights are
    /// judged against, and it names inos the caller could not otherwise list.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub debug: Option<SearchDebug>,
}

#[derive(Debug, Serialize)]
pub struct SearchDebug {
    /// Reciprocal-rank constant and weights the fusion used.
    pub rrf_k: f64,
    pub weights: BTreeMap<String, f64>,
    pub retrievers: BTreeMap<String, RetrieverDebug>,
}

#[derive(Debug, Serialize)]
pub struct RetrieverDebug {
    /// The cut this query got. `None` for the lexical index, which has none.
    pub min_score: Option<f64>,
    /// How many of `candidates` survived the cut. Not the first `kept` of
    /// them: the text retriever's order is not the order of its score, so
    /// each candidate says whether it was kept.
    pub kept: usize,
    /// In the retriever's own order, before the cut. Not yet filtered by the
    /// filter bar or by visibility.
    pub candidates: Vec<DebugCandidate>,
}

#[derive(Debug, Serialize)]
pub struct DebugCandidate {
    pub ino: i64,
    pub score: Option<f64>,
    pub kept: bool,
}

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

/// The longest a search query may be, in characters. The CLIP text encoder
/// takes 512 (`MAX_ENCODE_TEXT_CHARS` in the ai-worker) and refuses more, so
/// a longer query could only ever be searched with the other two retrievers
/// and the transcript scan.
pub(crate) const QUERY_CHARS_MAX: usize = 512;

/// The most distinct tokens (bi-grams, words) a query may hold. Tokens are
/// bounded by characters already; this one is for the cost of a query that is
/// all different tokens: every one of them is a phrase of the lexical MATCH
/// and a substring scan of each transcript segment (SE-55).
pub(crate) const QUERY_TOKENS_MAX: usize = 256;

/// Refuse a query too long to search, before anything is tokenised, embedded
/// or matched. Every way into the search calls this first: the owner's two
/// searches, a share's, and the chat tool's.
pub(crate) fn check_query(query: Option<&str>) -> Result<(), AppError> {
    let Some(query) = query else {
        return Ok(());
    };
    let query = query.trim();
    // `take` so that a body-sized query is not counted to its end.
    if query.chars().take(QUERY_CHARS_MAX + 1).count() > QUERY_CHARS_MAX {
        return Err(AppError::bad_request(format!("検索語は {QUERY_CHARS_MAX} 文字までです")));
    }
    if crate::common::text_tokens::unique_tokens(query).len() > QUERY_TOKENS_MAX {
        return Err(AppError::bad_request(format!("検索語に含められる語は {QUERY_TOKENS_MAX} 個までです")));
    }
    Ok(())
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

/// One row of a result page, before `PhotoAccess::asset_response` names it
/// for the reader: the asset, and — for a video matched on its picture — the
/// moment that matched.
pub(crate) struct RankedAsset {
    pub asset: PhotoAsset,
    pub match_frame_ms: Option<i64>,
}

pub(crate) struct SearchPage {
    pub assets: Vec<RankedAsset>,
    pub resolved_people: Vec<PhotoPerson>,
    pub cluster_keys: Vec<String>,
    pub next_offset: i64,
    pub has_more: bool,
    pub search_meta: SearchMeta,
}

pub(crate) async fn run_page(
    state: &Arc<crate::api::ApiState>,
    scope: &SearchScope<'_>,
    payload: SearchPhotosRequest,
) -> Result<SearchPage, AppError> {
    run_page_with_debug(state, scope, payload, false).await
}

async fn run_page_with_debug(
    state: &Arc<crate::api::ApiState>,
    scope: &SearchScope<'_>,
    payload: SearchPhotosRequest,
    debug: bool,
) -> Result<SearchPage, AppError> {
    check_query(payload.query.as_deref())?;
    let query_text = payload.query.clone().unwrap_or_default().trim().to_string();
    let page_size = payload.limit.unwrap_or(60).clamp(1, 200);
    let offset = payload.offset.unwrap_or(0).max(0);

    // Person names typed into the box become chips the UI can offer. They are
    // not applied as a filter here: the vector retrievers already rank a
    // named person's photos highly, and ANDing on a guessed name would hide
    // everything else the query asked for.
    // As whoever's index this is: the signed-in user, or a share's creator.
    let resolved_people = resolve_people_from_query(state, &query_text, scope.index_uid);
    let cluster_keys: Vec<String> = {
        let mut keys: Vec<String> = payload
            .cluster_keys
            .iter()
            .cloned()
            .chain(
                resolved_people
                    .iter()
                    .flat_map(|person| person.cluster_keys.clone()),
            )
            .collect();
        keys.sort();
        keys.dedup();
        keys
    };

    if query_text.is_empty() {
        let (assets, next_offset, has_more) =
            filtered_newest_first(state, scope, &payload, page_size, offset)?;
        return Ok(SearchPage {
            assets: assets
                .into_iter()
                .map(|asset| RankedAsset {
                    asset,
                    match_frame_ms: None,
                })
                .collect(),
            resolved_people,
            cluster_keys,
            next_offset,
            has_more,
            search_meta: SearchMeta::default(),
        });
    }

    let (ranked_rows, meta) = ranked_assets_with_debug(state, scope, &payload, debug).await?;

    let (page, has_more) = take_page(ranked_rows, offset, page_size);
    let next_offset = offset + page.len() as i64;
    Ok(SearchPage {
        assets: page,
        resolved_people,
        cluster_keys,
        next_offset,
        has_more,
        search_meta: meta,
    })
}

/// A search without words: the filter bar alone, newest first.
///
/// Nothing to rank by, so this is the timeline with a filter bar. The
/// retrievers must not be asked instead: an empty query is an error to the
/// image encoder and no match to the lexical index, so every person, place
/// or date search the chat tool made without words came back empty (PA-19).
pub(crate) fn filtered_newest_first(
    state: &Arc<crate::api::ApiState>,
    scope: &SearchScope<'_>,
    payload: &SearchPhotosRequest,
    page_size: i64,
    offset: i64,
) -> Result<(Vec<PhotoAsset>, i64, bool), AppError> {
    paged_sql_search(state, scope, base_query(scope, payload), page_size, offset)
}

/// Every visible asset that matches, in fused-relevance order.
///
/// The ordering is the product, so this returns the whole ranked list rather
/// than a page: the HTTP handler slices it, and the chat tool merges several
/// of them. Deterministic for a given query and filter set, which is what
/// lets a second page be served by re-running instead of by holding state.
pub(crate) async fn ranked_assets(
    state: &Arc<crate::api::ApiState>,
    scope: &SearchScope<'_>,
    payload: &SearchPhotosRequest,
) -> Result<(Vec<RankedAsset>, SearchMeta), AppError> {
    ranked_assets_with_debug(state, scope, payload, false).await
}

async fn ranked_assets_with_debug(
    state: &Arc<crate::api::ApiState>,
    scope: &SearchScope<'_>,
    payload: &SearchPhotosRequest,
    debug: bool,
) -> Result<(Vec<RankedAsset>, SearchMeta), AppError> {
    check_query(payload.query.as_deref())?;
    let query_text = payload.query.clone().unwrap_or_default().trim().to_string();
    let media_type = normalized_media_type(payload.media_type.as_deref());
    let depth = CANDIDATES_PER_RETRIEVER;
    let (clip, text, lexical) = tokio::join!(
        clip_candidates(state, scope, &query_text, depth, media_type),
        text_candidates(state, scope, &query_text, depth, media_type),
        lexical_candidates(state, scope.gate.clone(), scope.path_match.clone(), &query_text, depth),
    );

    let mut meta = SearchMeta::default();
    let (clip, moments) = match clip {
        Ok((retrieved, moments)) => {
            meta.retrievers.insert("clip".to_string(), retrieved.kept.len());
            (retrieved, moments)
        }
        Err(error) => {
            tracing::warn!(retriever = "clip", %error, "photo search retriever failed");
            meta.retrievers.insert("clip".to_string(), 0);
            meta.degraded.push("clip".to_string());
            (Retrieved::empty(), HashMap::new())
        }
    };
    let text = unwrap_retriever(text, "text", &mut meta);
    let lexical = unwrap_retriever(lexical, "lexical", &mut meta);
    if meta.degraded.len() == 3 {
        return Err(AppError::new(StatusCode::SERVICE_UNAVAILABLE, "写真検索の索引にアクセスできませんでした".to_string()));
    }

    let answers = [&clip, &text, &lexical];
    let ranked = fuse_kept(answers);
    if debug {
        meta.debug = Some(SearchDebug {
            rrf_k: rank_fusion::RRF_K,
            weights: FUSION_WEIGHTS
                .iter()
                .map(|(name, weight)| (name.to_string(), *weight))
                .collect(),
            retrievers: FUSION_WEIGHTS
                .iter()
                .zip(answers)
                .map(|((name, _), retrieved)| (name.to_string(), retrieved.debug()))
                .collect(),
        });
    }
    let mut ordered = filter_in_fused_order(state, scope, payload, &ranked, &moments)?;
    attach_transcript_moments(state, &query_text, &mut ordered).await;
    Ok((ordered, meta))
}

/// The retrievers' surviving candidates, fused into one order.
fn fuse_kept(answers: [&Retrieved; 3]) -> Vec<i64> {
    let rankings: Vec<rank_fusion::Ranking<'_, i64>> = FUSION_WEIGHTS
        .iter()
        .zip(answers)
        .map(|((name, weight), retrieved)| rank_fusion::Ranking {
            name,
            weight: *weight,
            ids: &retrieved.kept,
        })
        .collect();
    rank_fusion::fuse(&rankings)
        .into_iter()
        .map(|row| row.id)
        .collect()
}

/// The fused candidates that pass the filter bar and visibility, in fused
/// order. Everything after the retrievers, and nothing that leaves the
/// process — which is what lets a test drive the whole ranking with the
/// lexical index alone.
fn filter_in_fused_order(
    state: &Arc<crate::api::ApiState>,
    scope: &SearchScope<'_>,
    payload: &SearchPhotosRequest,
    ranked: &[i64],
    moments: &HashMap<i64, i64>,
) -> Result<Vec<RankedAsset>, AppError> {
    let mut base_query = base_query(scope, payload);
    // The filter bar, as SQL, over the fused candidates only.
    base_query.limit = SQL_CHUNK as i64;
    let mut kept: HashSet<i64> = HashSet::new();
    let mut rows: HashMap<i64, PhotoAsset> = HashMap::new();
    for chunk in ranked.chunks(SQL_CHUNK) {
        let mut query = base_query.clone();
        query.inos = chunk.to_vec();
        let batch = state
            .photo_store
            .list_assets(query)
            .map_err(|error| AppError::internal(error.to_string()))?;
        for asset in batch {
            kept.insert(asset.id);
            rows.insert(asset.id, asset);
        }
    }

    // Visibility last, in fusion order, because that check is the authority
    // and a vector payload is only a hint.
    let mut ordered: Vec<RankedAsset> = Vec::new();
    for ino in ranked {
        if !kept.contains(ino) {
            continue;
        }
        let Some(asset) = rows.remove(ino) else {
            continue;
        };
        if scope.allows(&asset) {
            ordered.push(RankedAsset {
                match_frame_ms: moments.get(ino).copied(),
                asset,
            });
        }
    }
    Ok(ordered)
}

/// Videos whose moment has to come from the transcript, at most.
///
/// Each one is a transcript read and a scan of its segments; the ranking the
/// caller pages through rarely shows more videos than this before the user
/// has stopped scrolling.
const TRANSCRIPT_MOMENT_VIDEOS: usize = 60;

/// Give a video matched on its caption, transcript or name a moment too.
///
/// Only the picture retriever knows which frame matched. A video it did not
/// find would otherwise open at 0:00 even when the words searched for are
/// spoken twenty minutes in, and the stored transcript says when.
async fn attach_transcript_moments(
    state: &Arc<crate::api::ApiState>,
    query: &str,
    rows: &mut [RankedAsset],
) {
    let targets: Vec<(usize, String)> = rows
        .iter()
        .enumerate()
        .filter(|(_, row)| {
            row.match_frame_ms.is_none() && row.asset.media_type.eq_ignore_ascii_case("video")
        })
        .take(TRANSCRIPT_MOMENT_VIDEOS)
        .map(|(index, row)| (index, row.asset.file_uuid.clone()))
        .collect();
    if targets.is_empty() {
        return;
    }
    let store = state.media_metadata_store.clone();
    let query = query.to_string();
    let found = tokio::task::spawn_blocking(move || {
        targets
            .into_iter()
            .filter_map(|(index, file_uuid)| {
                let stored = store.get_transcription_by_uuid(&file_uuid).ok().flatten()?;
                let transcript = crate::common::transcription::transcription_from_stored(&stored)?;
                crate::common::transcription::moment_for_query_ms(&transcript, &query)
                    .map(|ms| (index, ms))
            })
            .collect::<Vec<_>>()
    })
    .await
    .unwrap_or_default();
    for (index, ms) in found {
        rows[index].match_frame_ms = Some(ms);
    }
}

/// Slice one page out of the ranked list.
///
/// `has_more` has to mean "ask again", not "the page was full": a page that
/// ends exactly on the last row must not invite a request that comes back
/// empty, and a short page in the middle cannot happen because the list is
/// already filtered.
fn take_page<T>(ranked: Vec<T>, offset: i64, page_size: i64) -> (Vec<T>, bool) {
    let start = offset.max(0) as usize;
    let size = page_size.max(1) as usize;
    let total = ranked.len();
    let page: Vec<T> = ranked.into_iter().skip(start).take(size).collect();
    let has_more = start.saturating_add(page.len()) < total;
    (page, has_more)
}

fn unwrap_retriever(
    result: Result<Retrieved, String>,
    name: &str,
    meta: &mut SearchMeta,
) -> Retrieved {
    match result {
        Ok(retrieved) => {
            meta.retrievers.insert(name.to_string(), retrieved.kept.len());
            retrieved
        }
        Err(error) => {
            tracing::warn!(retriever = name, %error, "photo search retriever failed");
            meta.retrievers.insert(name.to_string(), 0);
            meta.degraded.push(name.to_string());
            Retrieved::empty()
        }
    }
}

/// `image` / `video`, or `None` for "both". Anything else is treated as both
/// by the retrievers and left to the SQL filter, which is the authority.
fn normalized_media_type(media_type: Option<&str>) -> Option<&'static str> {
    match media_type.map(str::trim) {
        Some("image") => Some("image"),
        Some("video") => Some("video"),
        _ => None,
    }
}

/// The Qdrant filter for the CLIP retriever: the ACL hint, the media type and
/// the photos the search is held to, each optional.
fn clip_filter(
    prefilter_uid: Option<u32>,
    media_type: Option<&str>,
    within: Option<&[i64]>,
) -> Option<serde_json::Value> {
    let mut must = Vec::new();
    if let Some(inos) = within {
        must.push(serde_json::json!({ "key": "ino", "match": { "any": inos } }));
    }
    if let Some(media_type) = media_type {
        must.push(serde_json::json!({ "key": "media_type", "match": { "value": media_type } }));
    }
    if let Some(uid) = prefilter_uid {
        must.push(qdrant::acl_prefilter(uid));
    }
    (!must.is_empty()).then(|| serde_json::json!({ "must": must }))
}

fn base_query(scope: &SearchScope<'_>, payload: &SearchPhotosRequest) -> PhotoAssetQuery {
    let mut person_ids = payload.person_ids.clone();
    person_ids.sort_unstable();
    person_ids.dedup();
    PhotoAssetQuery {
        media_type: payload.media_type.clone(),
        // The free text is answered by the retrievers, not by a `LIKE` over
        // the name: requiring both would make a caption-only match disappear.
        q: None,
        file_uuids: Vec::new(),
        inos: Vec::new(),
        camera: payload.camera.clone(),
        cameras: payload.cameras.clone(),
        camera_match_all: is_match_all(payload.camera_match.as_deref()),
        place: payload.place.clone(),
        places: payload.places.clone(),
        place_match_all: is_match_all(payload.place_match.as_deref()),
        gps_bounds: payload.gps_bounds.map(PhotoGpsBounds::from),
        date_from: payload.date_from.clone(),
        date_to: payload.date_to.clone(),
        dir_prefixes: payload.dir_prefixes.clone(),
        person_ids,
        person_match_all: is_match_all(payload.person_match.as_deref()),
        person_id_groups: payload.person_id_groups.clone(),
        cluster_ids: payload.cluster_ids.clone(),
        cluster_keys: payload.cluster_keys.clone(),
        scope: scope.gate.as_ref().map(|gate| gate.scope.clone()).unwrap_or_default(),
        path_match: scope.path_match.clone(),
        index_uid: Some(scope.index_uid),
        visibility: scope.gate.as_ref().map(|gate| gate.visibility),
        limit: 120,
        offset: 0,
    }
}

/// The newest-first path: SQL pages, visibility in SQL (the scope's gate),
/// the scope's own check per row, rescan until the page is full.
///
/// The check per row is the authority, so a DB page can still shrink below
/// the requested size (a file changed since SQL saw it, or a scope with no
/// gate); a client would read the short page as end-of-list. Keep scanning
/// until the response page is full or the rows run out, and report the
/// consumed DB offset so the next request resumes there. With the gate, that
/// offset counts only rows the caller may see (SR-21): it used to count
/// every match of every user.
pub(crate) fn paged_sql_search(
    state: &Arc<crate::api::ApiState>,
    scope: &SearchScope<'_>,
    base_query: PhotoAssetQuery,
    page_size: i64,
    start_offset: i64,
) -> Result<(Vec<PhotoAsset>, i64, bool), AppError> {
    const MAX_SCAN_ROWS: i64 = 10_000;
    let mut next_offset = start_offset.max(0);
    let mut scanned: i64 = 0;
    let mut visible: Vec<PhotoAsset> = Vec::new();
    let mut has_more = false;
    'scan: loop {
        let mut query = base_query.clone();
        query.limit = page_size;
        query.offset = next_offset;
        let batch = state
            .photo_store
            .list_assets(query)
            .map_err(|error| AppError::internal(error.to_string()))?;
        let batch_len = batch.len() as i64;
        for (index, asset) in batch.into_iter().enumerate() {
            if !scope.allows(&asset) {
                continue;
            }
            visible.push(asset);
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
    Ok((visible, next_offset, has_more))
}

// ------------------------------------------------------------- retrievers

/// The query's vector in the image space, from the `clip` worker (through
/// the AI client, which carries the AI token).
async fn encode_photo_query(state: &crate::api::ApiState, query: &str) -> Result<Vec<f32>, String> {
    let (_model, vector) = crate::services::clip::encode_query(&state.config_store, &state.ai_client, query).await?;
    Ok(vector)
}

/// Text → image, through the shared embedding space.
///
/// Grouped by asset: a video holds one point per keyframe, so an ungrouped
/// query returns the same video several times over and starves every other
/// candidate. The surviving hit also carries the moment that matched.
async fn clip_candidates(
    state: &Arc<crate::api::ApiState>,
    scope: &SearchScope<'_>,
    query: &str,
    depth: usize,
    media_type: Option<&str>,
) -> Result<(Retrieved, HashMap<i64, i64>), String> {
    if !crate::api::config::resolve_app_config(state).photo_semantic_search_enabled {
        return Ok((Retrieved::empty(), HashMap::new()));
    }
    let within = scope.within.as_ref().map(|refs| refs.inos.as_slice());
    if within.is_some_and(<[i64]>::is_empty) {
        // A scope with no photo has no answer, and an empty `any` is not a
        // question Qdrant has to be asked.
        return Ok((Retrieved::empty(), HashMap::new()));
    }
    let vector = encode_photo_query(state, query).await?;
    let collection = qdrant::photo_collection_name();
    let search = |filter| {
        qdrant::query_point_groups(
            &state.support_client,
            &collection,
            serde_json::json!(vector),
            "ino",
            depth,
            filter,
        )
    };
    // The median is this query's distance to photos it has nothing to do
    // with, which only the whole library can say. Narrowed to one media type
    // it was the median of a dozen videos, several of them answers, and the
    // cut rose above the best one: 8 of 10 video-only queries lost every
    // CLIP candidate (dev, 2026-09-28). So a narrowed search takes its
    // baseline from the same query unnarrowed — one more Qdrant round trip,
    // only when a type is picked.
    let (hits, baseline) = match media_type {
        None => (search(clip_filter(scope.prefilter_uid, None, within)).await?, None),
        Some(_) => {
            let (narrowed, whole) = tokio::join!(
                search(clip_filter(scope.prefilter_uid, media_type, within)),
                search(clip_filter(scope.prefilter_uid, None, within)),
            );
            (narrowed?, Some(whole?))
        }
    };
    let (scored, mut moments) = scored_moments(&hits);
    let median = match baseline.as_deref() {
        Some(whole) => median_score(&scored_moments(whole).0),
        None => median_score(&scored),
    };
    // The floor alone lets a flat distribution through whole; the ratio
    // alone would cut a query that genuinely matches much of the library.
    //
    // A scope named to Qdrant has only its own photos to take the median
    // from, and the median says "how far a photo it has nothing to do with"
    // only when the list is mostly such photos: of 300 candidates from a
    // share of 40 photos it is a photo the query is about, and the cut would
    // rise above the best. A scope that small is cut at the floor alone.
    let ratio_applies = within.is_none_or(|inos| inos.len() >= depth.saturating_mul(2));
    let min_score = if ratio_applies {
        clip_min_score().max(median * clip_min_median_ratio())
    } else {
        clip_min_score()
    };
    let retrieved = Retrieved::cut("clip", query, min_score, scored);
    let kept: HashSet<i64> = retrieved.kept.iter().copied().collect();
    moments.retain(|ino, _| kept.contains(ino));
    Ok((retrieved, moments))
}

/// `(ino, score)` best first, and the frame each video matched on.
///
/// A still has no `frame_ms`, so it simply has no moment; a hit without an
/// `ino` is a point from before the payload carried one and is skipped.
fn scored_moments(hits: &[serde_json::Value]) -> (Vec<(i64, f64)>, HashMap<i64, i64>) {
    let mut scored = Vec::with_capacity(hits.len());
    let mut moments = HashMap::new();
    for hit in hits {
        let Some(payload) = hit.get("payload") else {
            continue;
        };
        let Some(ino) = payload.get("ino").and_then(serde_json::Value::as_i64) else {
            continue;
        };
        let score = hit
            .get("score")
            .and_then(serde_json::Value::as_f64)
            .unwrap_or(0.0);
        scored.push((ino, score));
        if let Some(frame_ms) = payload.get("frame_ms").and_then(serde_json::Value::as_i64) {
            moments.insert(ino, frame_ms);
        }
    }
    (scored, moments)
}

/// Caption, OCR and file-name units from the RAG collection.
async fn text_candidates(
    state: &Arc<crate::api::ApiState>,
    scope: &SearchScope<'_>,
    query: &str,
    depth: usize,
    media_type: Option<&str>,
) -> Result<Retrieved, String> {
    let only_uuids = scope.within.as_ref().map(|refs| refs.uuids.as_slice());
    if only_uuids.is_some_and(<[String]>::is_empty) {
        return Ok(Retrieved::empty());
    }
    let scored = crate::ai_chat::rag_search_photo_scored_uuids(
        state,
        scope.index_uid,
        query,
        depth,
        crate::ai_chat::photo_modalities_for(media_type),
        only_uuids,
    )
    .await?;
    if scored.is_empty() {
        return Ok(Retrieved::empty());
    }
    // The uuid → ino mapping loses rows (a unit whose asset is not indexed),
    // so the cut happens on the uuids, where the scores still are.
    let (uuids, scores): (Vec<String>, Vec<f64>) = scored.into_iter().unzip();
    let store = state.photo_store.clone();
    let lookup = uuids.clone();
    let mapped = tokio::task::spawn_blocking(move || store.inos_for_file_uuids_in_order(&lookup))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    let scored_inos: Vec<(i64, f64)> = mapped
        .into_iter()
        .zip(scores)
        .filter_map(|(ino, score)| ino.map(|ino| (ino, score)))
        .collect();
    Ok(Retrieved::cut("text", query, text_min_score(), scored_inos))
}

/// The lexical index: exact words, names and identifiers the vectors blur.
async fn lexical_candidates(
    state: &Arc<crate::api::ApiState>,
    gate: Option<AssetGate>,
    path_match: PathMatch,
    query: &str,
    depth: usize,
) -> Result<Retrieved, String> {
    let store = state.photo_store.clone();
    let query = query.to_string();
    // A public share's search looks through the hits one photo at a time
    // (the folders above the share must not decide a match), and a share
    // link reaches it with no account: it counts against the heavy-read gate
    // as the share's other scans do, and without a slot the retriever is
    // left out (the other two still answer) (security-review-2026-10-12.md
    // SE-5, SD-29).
    let slot = if path_match == PathMatch::Absolute {
        None
    } else {
        match crate::common::heavy_read::enter().await {
            Some(slot) => Some(slot),
            None => return Err("too many large reads at once".to_string()),
        }
    };
    // Within what the caller may see (SC-22), as the other two retrievers
    // pre-filter by the caller's ACL.
    let inos = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        store.search_fts_seen_as(&query, depth as i64, gate.as_ref(), &path_match)
    })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
    Ok(Retrieved {
        scored: inos.iter().map(|ino| (*ino, None)).collect(),
        kept: inos,
        min_score: None,
    })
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

#[cfg(test)]
mod tests {
    use super::{
        check_query, clip_filter, keep_above, normalized_media_type, scored_moments, take_page, QUERY_CHARS_MAX,
        QUERY_TOKENS_MAX,
    };
    use axum::http::StatusCode;
    use serde_json::json;

    /// The text retriever's order is by relevance, not by the cosine it is
    /// cut on: a miss in front must not take the hits behind it along.
    #[test]
    fn a_miss_ahead_of_hits_does_not_cut_them_off() {
        let scored = [(1, 0.61), (2, 0.49), (3, 0.58), (4, 0.30), (5, 0.53)];
        assert_eq!(keep_above("text", "q", 0.52, &scored), vec![1, 3, 5]);
        assert!(keep_above("text", "q", 0.9, &scored).is_empty());
    }

    mod fts_only {
        use super::super::*;
        use crate::api::test_support::{seed_photo_asset, test_state};

        fn seed(state: &Arc<crate::api::ApiState>, ino: u64, name: &str, media_type: &str, place: &str) {
            seed_photo_asset(state, ino, name, media_type, Some(place));
        }

        fn everyone_sees_everything(_: &PhotoAsset) -> bool {
            true
        }

        fn lexical_only(state: &Arc<crate::api::ApiState>, query: &str) -> [Retrieved; 3] {
            let inos = state.photo_store.search_fts(query, 300, None).unwrap();
            [
                Retrieved::empty(),
                Retrieved::empty(),
                Retrieved {
                    scored: inos.iter().map(|ino| (*ino, None)).collect(),
                    kept: inos,
                    min_score: None,
                },
            ]
        }

        /// SC-22: the lexical candidates are the best of the photos the
        /// caller may see. Cut from everyone's, three of another user's
        /// photos ranked ahead filled a depth of three, and the caller's own
        /// match was not a candidate; the count told how many there were.
        #[tokio::test]
        async fn the_lexical_cut_is_made_over_the_callers_photos() {
            let state = test_state();
            for ino in 50..53 {
                seed(&state, ino, &format!("東京駅 東京 東京 {ino}.jpg"), "image", "東京駅");
                let mut theirs = (*state.metadata.get_inode(ino).unwrap().unwrap()).clone();
                theirs.owner_uid = 2000;
                theirs.mode = 0o600;
                state.metadata.save_inode(Arc::new(theirs)).unwrap();
            }
            seed(&state, 60, "mine.jpg", "image", "東京");
            assert_eq!(state.photo_store.search_fts("東京", 3, None).unwrap().len(), 3);
            assert!(!state.photo_store.search_fts("東京", 3, None).unwrap().contains(&60));

            let mine = lexical_candidates(&state, Some(visibility::owner_asset_gate(&state, 1000)), PathMatch::Absolute, "東京", 3)
                .await
                .unwrap();
            assert_eq!(mine.kept, vec![60]);
            let theirs = lexical_candidates(&state, Some(visibility::owner_asset_gate(&state, 2000)), PathMatch::Absolute, "東京", 3)
                .await
                .unwrap();
            assert_eq!(theirs.kept.len(), 3);
            assert!(!theirs.kept.contains(&60));
        }

        /// SE-5: a public share's word search reads the hits one photo at a
        /// time, so it takes a heavy-read slot as the share's other scans
        /// do. A visitor who holds every slot the gate gives one requester
        /// gets the retriever left out (an error here, `degraded` in the
        /// answer); the owner's own search, which has no such scan, is not
        /// counted.
        #[tokio::test(start_paused = true)]
        async fn a_shares_word_search_waits_in_the_heavy_read_gate() {
            use crate::common::heavy_read::{enter, with_requester, Requester};
            let state = test_state();
            seed(&state, 10, "beach.jpg", "image", "東京駅");
            let visitor = Requester::from_address("192.0.2.5").in_share("0123456789abcdef0123456789abcd05");
            let (hidden, owner, free) = with_requester(visitor.clone(), async {
                let mut held = Vec::new();
                while let Some(slot) = enter().await {
                    held.push(slot);
                    assert!(held.len() <= 8, "the gate gave one requester every slot");
                }
                assert!(!held.is_empty());
                let hidden = lexical_candidates(&state, None, PathMatch::Hidden, "beach", 300).await;
                let owner = lexical_candidates(&state, None, PathMatch::Absolute, "beach", 300).await;
                drop(held);
                let free = lexical_candidates(&state, None, PathMatch::Hidden, "beach", 300).await;
                (hidden, owner, free)
            })
            .await;
            assert!(hidden.is_err(), "the scan ran without a slot");
            assert_eq!(owner.unwrap().kept, vec![10]);
            assert_eq!(free.unwrap().kept, vec![10]);
        }

        #[test]
        fn the_lexical_index_alone_pages_through_the_fused_order() {
            let state = test_state();
            for ino in 10..15 {
                seed(&state, ino, &format!("IMG_{ino}.jpg"), "image", "東京駅");
            }
            seed(&state, 20, "IMG_20.jpg", "image", "大阪城");
            let visible = everyone_sees_everything;
            let scope = SearchScope {
                index_uid: 1000,
                prefilter_uid: None,
                gate: None,
                within: None,
                visible: Visibility::Custom(&visible),
                path_match: PathMatch::Absolute,
            };
            let payload = SearchPhotosRequest {
                query: Some("東京".to_string()),
                ..Default::default()
            };
            let [clip, text, lexical] = lexical_only(&state, "東京");
            let ranked = fuse_kept([&clip, &text, &lexical]);
            let rows = filter_in_fused_order(&state, &scope, &payload, &ranked, &HashMap::new()).unwrap();
            let inos: Vec<i64> = rows.iter().map(|row| row.asset.id).collect();
            assert_eq!(inos.len(), 5, "the five 東京 photos and not 大阪城: {inos:?}");
            assert!(!inos.contains(&20));

            let (first, more) = take_page(rows, 0, 2);
            assert_eq!(first.len(), 2);
            assert!(more);
            let rows = filter_in_fused_order(&state, &scope, &payload, &ranked, &HashMap::new()).unwrap();
            let (last, more) = take_page(rows, 4, 2);
            assert_eq!(last.len(), 1);
            assert!(!more, "a page that ends on the last row does not ask for another");
        }

        #[test]
        fn the_filter_bar_applies_to_the_fused_candidates() {
            let state = test_state();
            seed(&state, 30, "a.jpg", "image", "東京タワー");
            seed(&state, 31, "b.mp4", "video", "東京タワー");
            let visible = everyone_sees_everything;
            let scope = SearchScope {
                index_uid: 1000,
                prefilter_uid: None,
                gate: None,
                within: None,
                visible: Visibility::Custom(&visible),
                path_match: PathMatch::Absolute,
            };
            let payload = SearchPhotosRequest {
                query: Some("東京タワー".to_string()),
                media_type: Some("video".to_string()),
                ..Default::default()
            };
            let [clip, text, lexical] = lexical_only(&state, "東京タワー");
            let ranked = fuse_kept([&clip, &text, &lexical]);
            assert_eq!(ranked.len(), 2, "the lexical index itself does not know the type");
            let rows = filter_in_fused_order(&state, &scope, &payload, &ranked, &HashMap::new()).unwrap();
            let inos: Vec<i64> = rows.iter().map(|row| row.asset.id).collect();
            assert_eq!(inos, vec![31]);
        }

        /// PA-20: every person group is required, with words or without.
        #[test]
        fn every_person_group_is_required() {
            let state = test_state();
            for (ino, name) in [(40, "a.jpg"), (41, "b.jpg"), (42, "ab.jpg")] {
                seed(&state, ino, name, "image", "東京");
            }
            let a = state.photo_store.seed_face_for_tests(40, "face_a");
            state.photo_store.seed_face_for_tests(42, "face_a");
            let b = state.photo_store.seed_face_for_tests(41, "face_b");
            state.photo_store.seed_face_for_tests(42, "face_b");
            let alice = state.photo_store.create_person("A".to_string(), Vec::new(), vec![a]).unwrap();
            let bob = state.photo_store.create_person("B".to_string(), Vec::new(), vec![b]).unwrap();
            let visible = everyone_sees_everything;
            let scope = SearchScope {
                index_uid: 1000,
                prefilter_uid: None,
                gate: None,
                within: None,
                visible: Visibility::Custom(&visible),
                path_match: PathMatch::Absolute,
            };
            let mut payload = SearchPhotosRequest {
                query: Some("東京".to_string()),
                person_id_groups: vec![vec![alice.id], vec![bob.id]],
                ..Default::default()
            };
            let [clip, text, lexical] = lexical_only(&state, "東京");
            let ranked = fuse_kept([&clip, &text, &lexical]);
            assert_eq!(ranked.len(), 3);
            let rows = filter_in_fused_order(&state, &scope, &payload, &ranked, &HashMap::new()).unwrap();
            assert_eq!(rows.iter().map(|row| row.asset.id).collect::<Vec<_>>(), vec![42]);

            payload.query = None;
            let (rows, _, _) = filtered_newest_first(&state, &scope, &payload, 60, 0).unwrap();
            assert_eq!(rows.iter().map(|asset| asset.id).collect::<Vec<_>>(), vec![42]);
        }
    }

    /// SE-55: the limits are on the trimmed query, in characters and in
    /// distinct tokens; no query and a short one pass.
    #[test]
    fn check_query_refuses_what_is_too_long_to_search() {
        let refused = |query: &str| check_query(Some(query)).map_err(|error| error.status());
        assert!(check_query(None).is_ok());
        assert!(refused("東京タワー").is_ok());
        assert!(refused(&format!("  {}  ", "a".repeat(QUERY_CHARS_MAX))).is_ok(), "the spaces around it do not count");
        assert_eq!(refused(&"a".repeat(QUERY_CHARS_MAX + 1)), Err(StatusCode::BAD_REQUEST));
        assert_eq!(refused(&"あ".repeat(QUERY_CHARS_MAX + 1)), Err(StatusCode::BAD_REQUEST));
        // The same token over and over is one token: the length decides.
        assert!(refused(&"ab ".repeat(100)).is_ok());
        // Short enough, but every token different.
        // n kanji in a row are n - 1 bi-grams.
        let kanji: String = (0..=QUERY_TOKENS_MAX as u32 + 1).filter_map(|n| char::from_u32(0x4E00 + n)).collect();
        assert!(kanji.chars().count() <= QUERY_CHARS_MAX);
        assert_eq!(refused(&kanji), Err(StatusCode::BAD_REQUEST));
        let at_limit: String = (0..=QUERY_TOKENS_MAX as u32).filter_map(|n| char::from_u32(0x4E00 + n)).collect();
        assert!(refused(&at_limit).is_ok(), "{} tokens", QUERY_TOKENS_MAX);
    }

    #[test]
    fn a_video_hit_carries_the_frame_it_matched_and_a_still_does_not() {
        let hits = vec![
            json!({ "score": 0.91, "payload": { "ino": 100, "frame_ms": 261000 } }),
            json!({ "score": 0.80, "payload": { "ino": 200 } }),
            json!({ "score": 0.70, "payload": { "uuid": "no-ino" } }),
            json!({ "score": 0.60 }),
        ];
        let (scored, moments) = scored_moments(&hits);
        assert_eq!(scored, vec![(100, 0.91), (200, 0.80)]);
        assert_eq!(moments.get(&100), Some(&261000));
        assert!(!moments.contains_key(&200));
    }

    #[test]
    fn the_clip_filter_narrows_to_the_media_type_and_keeps_the_acl_hint() {
        assert_eq!(clip_filter(None, None, None), None);
        assert_eq!(
            clip_filter(None, Some("video"), None),
            Some(json!({ "must": [{ "key": "media_type", "match": { "value": "video" } }] }))
        );
        let both = clip_filter(Some(7), Some("image"), None).expect("filter");
        let must = both["must"].as_array().expect("must");
        assert_eq!(must.len(), 2);
        assert_eq!(must[0]["match"]["value"], "image");
        assert!(must[1]["should"].is_array(), "the ACL hint stays a nested should");
    }

    /// SD-76: a share's photos are named to Qdrant, so the best 300 are the
    /// share's and not the library's.
    #[test]
    fn the_clip_filter_can_hold_the_search_to_a_set_of_photos() {
        let held = clip_filter(Some(7), None, Some(&[11, 12])).expect("filter");
        let must = held["must"].as_array().expect("must");
        assert_eq!(must[0], json!({ "key": "ino", "match": { "any": [11, 12] } }));
        assert!(must[1]["should"].is_array());
        assert_eq!(
            clip_filter(None, None, Some(&[])),
            Some(json!({ "must": [{ "key": "ino", "match": { "any": [] } }] })),
        );
    }

    #[test]
    fn only_image_and_video_narrow_the_retrievers() {
        assert_eq!(normalized_media_type(Some("video")), Some("video"));
        assert_eq!(normalized_media_type(Some(" image ")), Some("image"));
        assert_eq!(normalized_media_type(Some("audio")), None);
        assert_eq!(normalized_media_type(None), None);
        assert_eq!(crate::ai_chat::photo_modalities_for(Some("video")), &["video"]);
        assert_eq!(crate::ai_chat::photo_modalities_for(None), &["image", "video"]);
    }

    #[test]
    fn a_page_that_ends_on_the_last_row_does_not_ask_for_another() {
        let (page, has_more) = take_page(vec![1, 2, 3, 4], 0, 4);
        assert_eq!(page, vec![1, 2, 3, 4]);
        assert!(!has_more);
    }

    #[test]
    fn paging_walks_the_ranked_list_without_gaps_or_repeats() {
        let ranked: Vec<i32> = (1..=7).collect();
        let (first, more_after_first) = take_page(ranked.clone(), 0, 3);
        let (second, more_after_second) = take_page(ranked.clone(), 3, 3);
        let (third, more_after_third) = take_page(ranked, 6, 3);
        assert_eq!(first, vec![1, 2, 3]);
        assert_eq!(second, vec![4, 5, 6]);
        assert_eq!(third, vec![7]);
        assert!(more_after_first && more_after_second && !more_after_third);
    }

    #[test]
    fn an_offset_past_the_end_is_an_empty_last_page() {
        let (page, has_more) = take_page(vec![1, 2], 5, 10);
        assert!(page.is_empty());
        assert!(!has_more);
    }
}
