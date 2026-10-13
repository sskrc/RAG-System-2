use super::*;
use crate::common::env::env_optional_string;
use crate::common::native_binaries;
use std::sync::Mutex;

#[derive(Debug, Clone)]
struct RagSearchResult {
    contexts: Vec<String>,
    sources: Vec<Value>,
    files: Vec<Value>,
    stats: Value,
}

/// Queries one `search_rag` call runs (security-review-2026-10-06.md SR-75).
/// Each one is its own run of embeddings, a Qdrant search of up to 600
/// points per variant and a pass over the people list, one after another on
/// the single-slot embedding server; the count had no bound. photo_search
/// cuts its queries to the same number (SR-86).
pub(super) const MAX_RAG_QUERIES: usize = 8;

/// The call's queries, de-duplicated and cut to `MAX_RAG_QUERIES`, and how
/// many were left out.
fn rag_queries(args: &Value) -> (Vec<String>, usize) {
    let mut queries = parse_string_list(args.get("queries"));
    if queries.is_empty() {
        let query = normalize_whitespace(&query_text_from_value(args));
        if !query.is_empty() {
            queries.push(query);
        }
    }
    let mut queries = dedupe_strings(queries);
    let dropped = queries.len().saturating_sub(MAX_RAG_QUERIES);
    queries.truncate(MAX_RAG_QUERIES);
    (queries, dropped)
}

pub(super) async fn rag_search_impl(
    state: &Arc<ApiState>,
    uid: u32,
    args: &Value,
    call_id: &str,
    step: usize,
) -> Result<ToolResult, String> {
    let (queries, dropped_queries) = rag_queries(args);
    if queries.is_empty() {
        return Err("query or queries is required".to_string());
    }

    let query_match = if parse_match_mode(args.get("query_match")) {
        "all"
    } else {
        "any"
    };
    let top_k = as_usize(args.get("top_k"), 3).clamp(1, 10);
    let mut expanded_queries = Vec::new();
    let mut photo_people_matches = Vec::new();
    let mut seen_people = HashSet::new();
    for query in &queries {
        let (expanded, matches) = expand_photo_people_query(state, uid, query);
        expanded_queries.push(expanded);
        for person in matches {
            let key = person
                .get("id")
                .map(|value| value.to_string())
                .unwrap_or_else(|| person.to_string());
            if seen_people.insert(key) {
                photo_people_matches.push(person);
            }
        }
    }

    let projections = new_projection_cache();
    let search_result = if expanded_queries.len() == 1 {
        let profile = build_query_profile(&expanded_queries[0], top_k);
        let mut result = search_units(
            state,
            uid,
            &expanded_queries[0],
            top_k,
            Some(profile),
            &projections,
            None,
            None,
        )
        .await?;
        if let Some(obj) = result.stats.as_object_mut() {
            obj.insert("queries".to_string(), json!(queries));
            obj.insert(
                "query_match".to_string(),
                Value::String(query_match.to_string()),
            );
        }
        result
    } else {
        search_units_boolean(
            state,
            uid,
            &expanded_queries,
            query_match,
            top_k,
            &projections,
            None,
        )
        .await?
    };

    let review_targets = build_rag_review_targets(&search_result.files, 3);
    let mut content_parts = Vec::new();
    if dropped_queries > 0 {
        content_parts.push(format!(
            "注記: queries は 1 回に {MAX_RAG_QUERIES} 件までです。先頭の {MAX_RAG_QUERIES} 件だけを検索し、残りの {dropped_queries} 件は検索していません。"
        ));
    }
    if !review_targets.is_empty() {
        let mut review_lines = vec![
            "候補確認推奨: 画像や文書の最終確認が必要そうです。".to_string(),
            "必要なら open_original_file で上位候補を確認してから present_files を使ってください。"
                .to_string(),
        ];
        for target in review_targets.iter().take(3) {
            let path = target.get("path").and_then(Value::as_str).unwrap_or("");
            let filename = target
                .get("filename")
                .and_then(Value::as_str)
                .unwrap_or(path);
            let reasons = target
                .get("reasons")
                .and_then(Value::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(", ")
                })
                .unwrap_or_default();
            review_lines.push(format!("- {filename}: {reasons}"));
        }
        content_parts.push(review_lines.join("\n"));
    }
    if search_result.contexts.is_empty() {
        let had_variant_errors = search_result
            .stats
            .get("variant_errors")
            .and_then(Value::as_array)
            .map(|items| !items.is_empty())
            .unwrap_or(false);
        if had_variant_errors {
            content_parts.push(
                "RAG検索の実行中に埋め込み生成または検索バックエンドでエラーがあり、関連する根拠を取得できませんでした。raw.stats.variant_errors を確認してください。"
                    .to_string(),
            );
        } else {
            content_parts.push("RAG検索で関連する根拠は見つかりませんでした。".to_string());
        }
    } else {
        content_parts.push(search_result.contexts.join("\n\n"));
    }

    let mut result = ToolResult::ok("search_rag", call_id, step, content_parts.join("\n\n"));
    result.sources = search_result.sources.clone();
    result.source_count = Some(result.sources.len());
    result.raw = Some(json!({
        "query": if queries.len() == 1 { Some(queries[0].clone()) } else { None },
        "queries": queries,
        "dropped_queries": dropped_queries,
        "query_match": query_match,
        "expanded_queries": expanded_queries,
        "stats": search_result.stats,
        "files": search_result.files,
        "sources": search_result.sources,
        "photo_people_matches": photo_people_matches,
        "review_recommended": !review_targets.is_empty(),
        "review_targets": review_targets,
    }));
    Ok(result)
}

/// The `modality` payload values a photo search may return. Without this the
/// photo path pays for every document hit Qdrant ranks above a photo and then
/// throws it away in Rust.
pub(crate) const PHOTO_MODALITIES: &[&str] = &["image", "video"];

/// The RAG modalities a photo search's `media_type` narrows to.
///
/// The gallery's filter bar offers "photos only" / "videos only"; applied as
/// SQL after fusion alone, a video-only search would spend its 300 candidates
/// on stills and hand back whatever few videos survived.
pub(crate) fn photo_modalities_for(media_type: Option<&str>) -> &'static [&'static str] {
    match media_type.map(str::trim) {
        Some("image") => &["image"],
        Some("video") => &["video"],
        _ => PHOTO_MODALITIES,
    }
}

/// Runs the same RAG pipeline as the `search_rag` chat tool (but without its
/// people-name expansion) and returns photo file uuids with the dense score
/// that found them, so callers such as the photo explorer can map hits back
/// to their own asset records.
///
/// The order is the pipeline's relevance ranking, which blends the cosine
/// with lexical overlap and unit weights — it is *not* sorted by the score
/// returned beside each uuid, so a caller cutting on that score must look at
/// every entry rather than stop at the first miss.
///
/// The score comes back because the caller has to decide what counts as a
/// match: a dense retriever returns its `max_files` nearest neighbours
/// whether or not any of them is about the query, and on a small library
/// that is the whole library. `best_score` is the raw bge-m3 cosine of the
/// file's best unit — the one number here that means the same thing from one
/// query to the next.
///
/// With `only_uuids`, the search is asked of those files alone: the units
/// Qdrant ranks are theirs, so the `max_files` best are the best of them and
/// not of the whole library (a public share's search, SD-76).
pub(crate) async fn rag_search_photo_scored_uuids(
    state: &Arc<ApiState>,
    uid: u32,
    query: &str,
    max_files: usize,
    modalities: &'static [&'static str],
    only_uuids: Option<&[String]>,
) -> Result<Vec<(String, f64)>, String> {
    let files = rag_search_photo_files(
        state,
        uid,
        &[query.to_string()],
        false,
        max_files,
        modalities,
        only_uuids,
    )
    .await?;
    Ok(files
        .iter()
        .filter_map(|file| {
            let uuid = file.get("uuid").and_then(Value::as_str)?;
            Some((uuid.to_string(), value_f64(file.get("best_score"), 0.0)))
        })
        .collect())
}

/// Runs RAG content search while returning only ranked file projections. The
/// caller intersects these UUIDs with Photo Explorer metadata/person filters,
/// so the general `search_rag` tool can remain available for non-photo files.
pub(crate) async fn rag_search_photo_files(
    state: &Arc<ApiState>,
    uid: u32,
    queries: &[String],
    query_match_all: bool,
    max_files: usize,
    modalities: &'static [&'static str],
    only_uuids: Option<&[String]>,
) -> Result<Vec<Value>, String> {
    // The queries as typed, without the `person=` / `face=<key>` lines the
    // search_rag tool appends for a known name. No photo unit carries those
    // lines, so they only moved the vector away from the words, and the
    // search for the words alone was gone (PA-309). Who is in the photo is
    // the SQL person filter's question, asked after fusion.
    let queries = dedupe_strings(
        queries
            .iter()
            .map(|query| normalize_whitespace(query))
            .filter(|query| !query.is_empty())
            .collect(),
    );
    if queries.is_empty() {
        return Ok(Vec::new());
    }

    let max_files = max_files.clamp(1, 500);
    // RAG ranks units before grouping by file. Over-fetch units so image
    // captions/OCR from one file do not crowd all other photo candidates out.
    let top_k = max_files.saturating_mul(2).clamp(20, 500);
    let projections = new_projection_cache();
    let mut result = if queries.len() == 1 {
        let profile = photo_query_profile(&queries[0], top_k);
        search_units(
            state,
            uid,
            &queries[0],
            top_k,
            Some(profile),
            &projections,
            Some(modalities),
            only_uuids,
        )
        .await?
    } else {
        search_units_boolean(
            state,
            uid,
            &queries,
            if query_match_all { "all" } else { "any" },
            top_k,
            &projections,
            Some(modalities),
        )
        .await?
    };
    if result.files.is_empty() {
        let variant_errors = result
            .stats
            .get("variant_errors")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if !variant_errors.is_empty() {
            return Err(format!(
                "写真内容のRAG検索に失敗しました: {}",
                trim_text(
                    &serde_json::to_string(&variant_errors.into_iter().take(3).collect::<Vec<_>>())
                        .unwrap_or_default(),
                    1200,
                )
            ));
        }
    }
    result.files.truncate(max_files);
    Ok(result.files)
}

/// The payload keys the scoring and the file grouping read. The rest of a
/// unit's payload (model and device names, ACL hints, timestamps) only fills
/// the source rows the photo path throws away.
const PHOTO_PAYLOAD_FIELDS: &[&str] = &[
    "uuid",
    "source_key",
    "unit_index",
    "unit_type",
    "search_role",
    "modality",
    "filename",
    "path",
    "indexed_path",
    "source_text",
    "display_text",
    "summary",
    "search_text",
    "caption_text",
    "ocr_text",
    "transcription_provider",
    "transcription_model",
    "transcription_language",
];

/// The search_rag profile for `query`, bounded for a photo search.
///
/// The photo path keeps at most `top_k` units, two per file, so twice that
/// many nearest units is enough to fill it. The general profile asks for
/// `top_k * 10`: 5,000 units with their payloads on every photo search — on
/// dev all 2,702 photo units, 12 MB — for the same few hundred files (PA-89).
fn photo_query_profile(query: &str, top_k: usize) -> Value {
    let mut profile = build_query_profile(query, top_k);
    if let Some(obj) = profile.as_object_mut() {
        obj.insert("candidate_limit".to_string(), json!(top_k.saturating_mul(2)));
        obj.insert("payload_fields".to_string(), json!(PHOTO_PAYLOAD_FIELDS));
    }
    profile
}

async fn search_units(
    state: &Arc<ApiState>,
    uid: u32,
    query_text: &str,
    top_k: usize,
    query_profile: Option<Value>,
    projections: &ProjectionCache,
    modalities: Option<&[&str]>,
    only_uuids: Option<&[String]>,
) -> Result<RagSearchResult, String> {
    let query_profile = query_profile.unwrap_or_else(|| build_query_profile(query_text, top_k));
    let normalized_query = normalize_whitespace(query_text);
    let mut search_variants = query_profile
        .get("search_variants")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_else(|| build_search_variants(&normalized_query));
    if search_variants.is_empty() && !normalized_query.is_empty() {
        search_variants.push(normalized_query.clone());
    }
    search_variants = dedupe_strings(search_variants);

    if search_variants.is_empty() {
        return Ok(empty_search_result(
            &query_profile,
            json!({
                "search_variants": [],
                "candidate_limit": 0,
            }),
        ));
    }

    // Profiles carry an explicit candidate_limit; this floor only covers a
    // profile without one. It used to be top_k*10, which turned the boolean
    // path's per-query top_k of 80 into 800 points per Qdrant call.
    let candidate_limit =
        value_usize(query_profile.get("candidate_limit"), 0).max(top_k.saturating_mul(2).max(20));
    // A profile may name the payload keys its scoring reads; without the
    // list every hit brings its whole payload.
    let payload_fields: Option<Vec<String>> = query_profile
        .get("payload_fields")
        .and_then(Value::as_array)
        .map(|fields| fields.iter().filter_map(Value::as_str).map(str::to_string).collect());
    let payload_fields: Option<Vec<&str>> = payload_fields
        .as_ref()
        .map(|fields| fields.iter().map(String::as_str).collect());
    let dense_weight = value_f64(query_profile.get("dense_weight"), 1.0);
    let lexical_weight = value_f64(query_profile.get("lexical_weight"), 0.35);
    let query_kind = query_profile
        .get("query_kind")
        .and_then(Value::as_str)
        .unwrap_or("semantic")
        .to_string();
    let mut result_count = 0usize;
    let mut variant_errors = Vec::new();
    let mut dense_hits: Vec<Value> = Vec::new();
    let mut skipped_variants: Vec<String> = Vec::new();

    // One embedding request for every variant. Variants differ mostly in
    // punctuation, which bge-m3 barely sees, so Qdrant is asked once per
    // materially distinct vector; every variant still takes part in the
    // lexical scoring below.
    let embeddings = match embed_queries(state, &search_variants).await {
        Ok(vectors) => vectors,
        Err(error) => {
            variant_errors.push(json!({
                "variant": search_variants.join(" | "),
                "stage": "embedding",
                "error": error,
            }));
            Vec::new()
        }
    };
    let acl_prefilter = search_prefilter(state, uid, modalities, only_uuids);
    let mut searched_embeddings: Vec<Vec<f64>> = Vec::new();
    for (variant, embedding) in search_variants.iter().zip(embeddings) {
        if searched_embeddings
            .iter()
            .any(|done| is_near_duplicate_embedding(done, &embedding))
        {
            skipped_variants.push(variant.clone());
            continue;
        }
        let points = match qdrant_query_points(
            state,
            embedding.clone(),
            candidate_limit,
            acl_prefilter.clone(),
            payload_fields.as_deref(),
        )
        .await
        {
            Ok(points) => points,
            Err(error) => {
                variant_errors.push(json!({
                    "variant": variant,
                    "stage": "qdrant",
                    "error": error,
                }));
                continue;
            }
        };
        searched_embeddings.push(embedding);
        result_count += points.len();
        dense_hits.extend(points);
    }
    let dense_query_count = searched_embeddings.len();

    // Scoring resolves every hit against the metadata SQLite (synchronous,
    // one shared reader connection). Keep that off the async workers so a
    // large candidate set cannot stall SSE streams and file serving.
    let candidates = {
        let state = Arc::clone(state);
        let projections = Arc::clone(projections);
        let query_kind = query_kind.clone();
        let variants = search_variants.clone();
        let min_dense_score = min_dense_score();
        tokio::task::spawn_blocking(move || {
            score_dense_hits(
                &state,
                uid,
                dense_hits,
                &variants,
                dense_weight,
                lexical_weight,
                &query_kind,
                &projections,
                min_dense_score,
            )
        })
        .await
        .map_err(|error| format!("RAG scoring task failed: {error}"))?
    };

    let mut max_units_per_file = env_usize("AI_INDEX_MAX_UNITS_PER_FILE", 2).max(1);
    if query_profile
        .get("needs_source_units")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        max_units_per_file += 1;
    }
    if query_profile
        .get("needs_original_file")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        max_units_per_file += 1;
    }

    let mut contexts = Vec::new();
    let mut sources = Vec::new();
    let mut per_file_counts: HashMap<String, usize> = HashMap::new();
    let mut seen_source_keys = HashSet::new();
    for source in &candidates {
        let file_uuid = source.get("uuid").and_then(Value::as_str).unwrap_or("");
        if file_uuid.is_empty() {
            continue;
        }
        if per_file_counts.get(file_uuid).copied().unwrap_or(0) >= max_units_per_file {
            continue;
        }
        let source_key = source
            .get("source_key")
            .and_then(Value::as_str)
            .unwrap_or("");
        if !source_key.is_empty() && seen_source_keys.insert(source_key.to_string()) {
            sources.push(source.clone());
        }
        *per_file_counts.entry(file_uuid.to_string()).or_insert(0) += 1;
        contexts.push(context_block(
            source
                .get("filename")
                .and_then(Value::as_str)
                .unwrap_or("unknown"),
            source.get("path").and_then(Value::as_str).unwrap_or(""),
            source
                .get("display_role_ja")
                .or_else(|| source.get("search_role"))
                .or_else(|| source.get("unit_type"))
                .and_then(Value::as_str)
                .unwrap_or("body"),
            source_text_for_context(source),
            source
                .get("match_reason")
                .and_then(Value::as_str)
                .unwrap_or("vector"),
            value_f64(source.get("relevance"), 0.0),
            None,
        ));
        if contexts.len() >= top_k {
            break;
        }
    }

    let files = group_sources_by_file(&sources);
    let mut stats = json!({
        "query_kind": query_kind,
        "search_variants": search_variants,
        "skipped_variants": skipped_variants,
        "dense_query_count": dense_query_count,
        "candidate_count": candidates.len(),
        "source_count": sources.len(),
        "file_count": files.len(),
        "max_units_per_file": max_units_per_file,
        "candidate_limit": candidate_limit,
        "search_result_count": result_count,
        "top_relevance": candidates.first().map(|item| value_f64(item.get("relevance"), 0.0)).unwrap_or(0.0),
        "top_score": candidates.first().map(|item| value_f64(item.get("score"), 0.0)).unwrap_or(0.0),
        "needs_source_units": query_profile.get("needs_source_units").and_then(Value::as_bool).unwrap_or(false),
        "needs_original_file": query_profile.get("needs_original_file").and_then(Value::as_bool).unwrap_or(false),
    });
    if !variant_errors.is_empty() {
        if let Some(obj) = stats.as_object_mut() {
            obj.insert("variant_errors".to_string(), Value::Array(variant_errors));
        }
    }
    Ok(RagSearchResult {
        contexts,
        sources,
        files,
        stats,
    })
}

async fn search_units_boolean(
    state: &Arc<ApiState>,
    uid: u32,
    queries: &[String],
    match_mode: &str,
    top_k: usize,
    projections: &ProjectionCache,
    modalities: Option<&[&str]>,
) -> Result<RagSearchResult, String> {
    let normalized_queries = dedupe_strings(
        queries
            .iter()
            .map(|query| normalize_whitespace(query))
            .filter(|query| !query.is_empty())
            .collect(),
    );
    if normalized_queries.is_empty() {
        return search_units(state, uid, "", top_k, None, projections, modalities, None).await;
    }
    if normalized_queries.len() == 1 {
        let mut result =
            search_units(state, uid, &normalized_queries[0], top_k, None, projections, modalities, None)
                .await?;
        if let Some(obj) = result.stats.as_object_mut() {
            obj.insert("queries".to_string(), json!(normalized_queries));
            obj.insert(
                "query_match".to_string(),
                Value::String(match_mode.to_string()),
            );
        }
        return Ok(result);
    }

    // Each sub-query contributes a file set to the AND/OR merge, so it needs
    // more units than the final top_k. Qdrant is asked for a bounded multiple
    // of that instead of the default profile's top_k*10 (800 points per
    // variant per query, of which top_k files survived).
    let candidate_top_k = top_k.saturating_mul(4).clamp(80, 320);
    let candidate_limit = boolean_candidate_limit(candidate_top_k);
    let mut results = Vec::new();
    for query in &normalized_queries {
        let mut profile = build_query_profile(query, candidate_top_k);
        if let Some(obj) = profile.as_object_mut() {
            obj.insert("candidate_limit".to_string(), json!(candidate_limit));
        }
        results.push(
            search_units(
                state,
                uid,
                query,
                candidate_top_k,
                Some(profile),
                projections,
                modalities,
                None,
            )
            .await?,
        );
    }

    let file_sets = results
        .iter()
        .map(|result| {
            result
                .files
                .iter()
                .filter_map(|file| file.get("uuid").and_then(Value::as_str).map(str::to_string))
                .collect::<HashSet<_>>()
        })
        .collect::<Vec<_>>();
    let eligible_uuids = if match_mode == "all" {
        file_sets
            .iter()
            .cloned()
            .reduce(|acc, item| acc.intersection(&item).cloned().collect())
            .unwrap_or_default()
    } else {
        file_sets
            .iter()
            .cloned()
            .reduce(|acc, item| acc.union(&item).cloned().collect())
            .unwrap_or_default()
    };

    let mut file_scores: HashMap<String, Value> = HashMap::new();
    for (query_index, (query, result)) in normalized_queries.iter().zip(results.iter()).enumerate()
    {
        for (rank, file) in result.files.iter().enumerate() {
            let file_uuid = file.get("uuid").and_then(Value::as_str).unwrap_or("");
            if file_uuid.is_empty() || !eligible_uuids.contains(file_uuid) {
                continue;
            }
            let bucket = file_scores.entry(file_uuid.to_string()).or_insert_with(|| {
                json!({
                    "uuid": file_uuid,
                    "matched_queries": [],
                    "relevance_sum": 0.0,
                    "best_relevance": 0.0,
                    "reciprocal_rank": 0.0,
                })
            });
            if let Some(obj) = bucket.as_object_mut() {
                let matched_queries = obj
                    .entry("matched_queries".to_string())
                    .or_insert_with(|| json!([]));
                if let Some(items) = matched_queries.as_array_mut() {
                    if !items.iter().any(|item| item.as_str() == Some(query)) {
                        items.push(Value::String(query.clone()));
                    }
                }
                let relevance = value_f64(
                    file.get("best_relevance")
                        .or_else(|| file.get("best_score")),
                    0.0,
                );
                let current_sum = value_f64(obj.get("relevance_sum"), 0.0);
                obj.insert("relevance_sum".to_string(), json!(current_sum + relevance));
                let current_best = value_f64(obj.get("best_relevance"), 0.0);
                obj.insert(
                    "best_relevance".to_string(),
                    json!(current_best.max(relevance)),
                );
                let current_rank = value_f64(obj.get("reciprocal_rank"), 0.0);
                obj.insert(
                    "reciprocal_rank".to_string(),
                    json!(current_rank + 1.0 / (rank + 1) as f64),
                );
                obj.insert(format!("query_{query_index}_rank"), json!(rank));
            }
        }
    }

    let mut ranked_files = file_scores.into_values().collect::<Vec<_>>();
    ranked_files.sort_by(|a, b| {
        let a_key = boolean_file_rank_key(a);
        let b_key = boolean_file_rank_key(b);
        b_key
            .partial_cmp(&a_key)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    ranked_files.truncate(top_k.max(1));
    let file_order = ranked_files
        .iter()
        .enumerate()
        .filter_map(|(index, file)| {
            file.get("uuid")
                .and_then(Value::as_str)
                .map(|uuid| (uuid.to_string(), index))
        })
        .collect::<HashMap<_, _>>();

    let mut source_map: HashMap<String, Value> = HashMap::new();
    for (query, result) in normalized_queries.iter().zip(results.iter()) {
        for source in &result.sources {
            let file_uuid = source.get("uuid").and_then(Value::as_str).unwrap_or("");
            if !file_order.contains_key(file_uuid) {
                continue;
            }
            let source_key = source
                .get("source_key")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| {
                    format!(
                        "{}:{}:{}",
                        file_uuid,
                        source
                            .get("unit_index")
                            .map(Value::to_string)
                            .unwrap_or_else(|| "null".to_string()),
                        source
                            .get("unit_type")
                            .and_then(Value::as_str)
                            .unwrap_or("unit")
                    )
                });
            let current = source_map
                .entry(source_key)
                .or_insert_with(|| source.clone());
            if let Some(obj) = current.as_object_mut() {
                let matched_queries = obj
                    .entry("matched_queries".to_string())
                    .or_insert_with(|| json!([]));
                if let Some(items) = matched_queries.as_array_mut() {
                    if !items.iter().any(|item| item.as_str() == Some(query)) {
                        items.push(Value::String(query.clone()));
                    }
                }
            }
            if value_f64(source.get("relevance"), 0.0) > value_f64(current.get("relevance"), 0.0) {
                let matched_queries = current
                    .get("matched_queries")
                    .cloned()
                    .unwrap_or_else(|| json!([]));
                *current = source.clone();
                if let Some(obj) = current.as_object_mut() {
                    obj.insert("matched_queries".to_string(), matched_queries);
                }
            }
        }
    }

    let mut sources_by_file: HashMap<String, Vec<Value>> = HashMap::new();
    for source in source_map.into_values() {
        if let Some(file_uuid) = source.get("uuid").and_then(Value::as_str) {
            sources_by_file
                .entry(file_uuid.to_string())
                .or_default()
                .push(source);
        }
    }
    for file_sources in sources_by_file.values_mut() {
        file_sources.sort_by(|a, b| {
            value_f64(b.get("relevance").or_else(|| b.get("score")), 0.0)
                .partial_cmp(&value_f64(
                    a.get("relevance").or_else(|| a.get("score")),
                    0.0,
                ))
                .unwrap_or(std::cmp::Ordering::Equal)
        });
    }

    let mut selected_sources = Vec::new();
    let mut contexts = Vec::new();
    for ranked_file in &ranked_files {
        let file_uuid = ranked_file
            .get("uuid")
            .and_then(Value::as_str)
            .unwrap_or("");
        let Some(file_sources) = sources_by_file.get(file_uuid) else {
            continue;
        };
        let Some(source) = file_sources.first() else {
            continue;
        };
        let mut source = source.clone();
        if let Some(obj) = source.as_object_mut() {
            obj.insert(
                "query_match".to_string(),
                Value::String(match_mode.to_string()),
            );
            obj.insert(
                "file_matched_queries".to_string(),
                ranked_file
                    .get("matched_queries")
                    .cloned()
                    .unwrap_or_else(|| json!([])),
            );
        }
        let matched_queries = ranked_file
            .get("matched_queries")
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .unwrap_or_default();
        contexts.push(context_block(
            source
                .get("filename")
                .and_then(Value::as_str)
                .unwrap_or("unknown"),
            source.get("path").and_then(Value::as_str).unwrap_or(""),
            source
                .get("display_role_ja")
                .or_else(|| source.get("search_role"))
                .or_else(|| source.get("unit_type"))
                .and_then(Value::as_str)
                .unwrap_or("body"),
            source_text_for_context(&source),
            &format!("boolean_{match_mode}: {matched_queries}"),
            value_f64(ranked_file.get("best_relevance"), 0.0),
            source.get("source_key").and_then(Value::as_str),
        ));
        selected_sources.push(source);
    }

    let mut files = group_sources_by_file(&selected_sources);
    let mut files_by_uuid = files
        .drain(..)
        .filter_map(|file| {
            file.get("uuid")
                .and_then(Value::as_str)
                .map(|uuid| (uuid.to_string(), file.clone()))
        })
        .collect::<HashMap<_, _>>();
    let mut ordered_files = Vec::new();
    for ranked_file in &ranked_files {
        let uuid = ranked_file
            .get("uuid")
            .and_then(Value::as_str)
            .unwrap_or("");
        if let Some(mut file) = files_by_uuid.remove(uuid) {
            if let Some(obj) = file.as_object_mut() {
                if let Some(score) = ranked_file.get("matched_queries") {
                    obj.insert("matched_queries".to_string(), score.clone());
                }
                obj.insert(
                    "query_match".to_string(),
                    Value::String(match_mode.to_string()),
                );
            }
            ordered_files.push(file);
        }
    }

    let variant_errors = normalized_queries
        .iter()
        .zip(results.iter())
        .flat_map(|(query, result)| {
            result
                .stats
                .get("variant_errors")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .map(|mut error| {
                    if let Some(obj) = error.as_object_mut() {
                        obj.insert("query".to_string(), Value::String(query.clone()));
                    }
                    error
                })
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    let mut stats = json!({
        "query_kind": "boolean_semantic",
        "queries": normalized_queries,
        "query_match": match_mode,
        "candidate_count": eligible_uuids.len(),
        "source_count": selected_sources.len(),
        "file_count": ordered_files.len(),
        "per_query_file_counts": file_sets.iter().map(HashSet::len).collect::<Vec<_>>(),
        "top_relevance": ranked_files.first().map(|item| value_f64(item.get("best_relevance"), 0.0)).unwrap_or(0.0),
        "top_score": selected_sources.first().map(|item| value_f64(item.get("score"), 0.0)).unwrap_or(0.0),
    });
    if !variant_errors.is_empty() {
        if let Some(obj) = stats.as_object_mut() {
            obj.insert("variant_errors".to_string(), Value::Array(variant_errors));
        }
    }
    Ok(RagSearchResult {
        contexts,
        sources: selected_sources,
        files: ordered_files,
        stats,
    })
}

/// Embeds all query variants in one request (embed_texts is batch-capable).
async fn embed_queries(state: &Arc<ApiState>, texts: &[String]) -> Result<Vec<Vec<f64>>, String> {
    let inputs = texts
        .iter()
        .map(|text| {
            if text.trim().is_empty() {
                "empty".to_string()
            } else {
                text.clone()
            }
        })
        .collect::<Vec<_>>();
    let model = embedding_native_model(state);
    let selections = native_binaries::resolve_llama_embedding_candidates();
    let embeddings = crate::common::embedding_native::embed_texts(
        &selections,
        &model,
        &inputs,
        env_usize("AI_EMBEDDING_NATIVE_THREADS", 4),
        env_usize("AI_EMBEDDING_NATIVE_CONTEXT", 8192),
        env_usize("AI_EMBEDDING_NATIVE_BATCH", 8192),
        env_usize("AI_EMBEDDING_NATIVE_UBATCH", 8192),
        env_usize("AI_EMBEDDING_NATIVE_GPU_LAYERS", 999),
    )
    .await
    .map_err(|error| format!("native embedding failed: {error}"))?;
    if embeddings.len() != inputs.len() {
        return Err(format!(
            "native embedding returned {} vectors for {} queries",
            embeddings.len(),
            inputs.len()
        ));
    }
    Ok(embeddings)
}

/// Cosine similarity above which two variants count as the same dense query.
/// Punctuation-only rewrites of a sentence score well above this with bge-m3;
/// a path tail ("report.pdf") against its full path does not.
const NEAR_DUPLICATE_VARIANT_COSINE: f64 = 0.97;

fn is_near_duplicate_embedding(a: &[f64], b: &[f64]) -> bool {
    cosine_similarity(a, b) >= NEAR_DUPLICATE_VARIANT_COSINE
}

fn cosine_similarity(a: &[f64], b: &[f64]) -> f64 {
    if a.is_empty() || a.len() != b.len() {
        return 0.0;
    }
    let (mut dot, mut norm_a, mut norm_b) = (0.0f64, 0.0f64, 0.0f64);
    for (x, y) in a.iter().zip(b) {
        dot += x * y;
        norm_a += x * x;
        norm_b += y * y;
    }
    if norm_a == 0.0 || norm_b == 0.0 {
        return 0.0;
    }
    dot / (norm_a.sqrt() * norm_b.sqrt())
}

/// Narrow the vector search to points the caller could plausibly see, and to
/// the modalities the caller asked about.
///
/// Visibility used to be decided only *after* Qdrant returned `limit` hits
/// (`resolve_current_projection` drops the rest), so a user with access to a
/// small slice of the corpus could have their whole candidate set discarded
/// and come back with nothing.
///
/// The ACL half is deliberately permissive and is **not** the authority:
/// `resolve_current_projection` still checks every surviving hit. It only has
/// to avoid excluding something visible, hence the `should` (OR) shape and the
/// `is_empty` arm, which lets points indexed before these payload keys existed
/// through to the post-filter as before. Callers whose visibility this cannot
/// express — admins, and the physical-storage ACL bypass — get no ACL arm.
///
/// The modality half is an ordinary `must`: a photo search that does not send
/// it pays for every document hit Qdrant returns and then discards it in Rust.
/// The two are nested rather than flattened so the meaning does not depend on
/// how Qdrant combines a sibling `must` and `should`.
fn search_prefilter(
    state: &Arc<ApiState>,
    uid: u32,
    modalities: Option<&[&str]>,
    only_uuids: Option<&[String]>,
) -> Option<Value> {
    let acl = (!state.is_admin_uid(uid)
        && !crate::api::util::physical_storage_acl_bypass_enabled())
    .then(|| crate::common::qdrant::acl_prefilter(uid, true));
    let modality = modalities.filter(|values| !values.is_empty()).map(|values| {
        json!({ "key": "modality", "match": { "any": values } })
    });
    // Only these files' units (a public share's search): without it the best
    // of the whole library were taken first and the share's own were cut from
    // them (SD-76).
    let uuids = only_uuids.map(|uuids| json!({ "key": "uuid", "match": { "any": uuids } }));
    match (acl, modality, uuids) {
        (None, None, None) => None,
        (Some(acl), None, None) => Some(acl),
        (acl, modality, uuids) => {
            let must: Vec<Value> = [modality, uuids, acl].into_iter().flatten().collect();
            Some(json!({ "must": must }))
        }
    }
}

/// Ask the RAG collection for the nearest units to `vector`.
async fn qdrant_query_points(
    state: &Arc<ApiState>,
    vector: Vec<f64>,
    limit: usize,
    filter: Option<Value>,
    payload_fields: Option<&[&str]>,
) -> Result<Vec<Value>, String> {
    crate::common::qdrant::query_points(
        &state.support_client,
        &crate::common::qdrant::collection_name(),
        json!(vector),
        limit,
        filter,
        payload_fields,
    )
    .await
}

fn embedding_native_model(state: &Arc<ApiState>) -> String {
    let local_model = native_binaries::llama_model_path();
    if local_model.exists() {
        return local_model.display().to_string();
    }

    env_optional_string("AI_EMBEDDING_NATIVE_MODEL")
        .or_else(|| {
            state
                .config_store
                .load()
                .ok()
                .flatten()
                .and_then(|cfg| cfg.ai_embedding_model)
        })
        .or_else(|| env_optional_string("AI_EMBEDDING_MODEL"))
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "ggml-org/bge-m3-Q8_0-GGUF:Q8_0".to_string())
}

/// uuid → (current filename, current path) for content the caller may see;
/// `None` records "gone, ACL-hidden, or indexed from older bytes". One
/// search_rag call resolves each
/// uuid once instead of once per hit per variant per sub-query. Bound to a
/// single uid: never share a cache between users.
type ProjectionCache = Arc<Mutex<HashMap<String, Option<(String, String)>>>>;

fn new_projection_cache() -> ProjectionCache {
    Arc::new(Mutex::new(HashMap::new()))
}

fn resolve_current_projection_cached(
    state: &Arc<ApiState>,
    uid: u32,
    file_uuid: &str,
    cache: &ProjectionCache,
) -> Option<(String, String)> {
    if let Some(cached) = cache
        .lock()
        .ok()
        .and_then(|guard| guard.get(file_uuid).cloned())
    {
        return cached;
    }
    let resolved = resolve_current_projection(state, uid, file_uuid);
    if let Ok(mut guard) = cache.lock() {
        guard.insert(file_uuid.to_string(), resolved.clone());
    }
    resolved
}

/// A hit that only the vector found (no filename, path, OCR, caption or text
/// overlap with any variant) and whose cosine is below this is dropped: a
/// dense retriever returns `limit` neighbours whether or not any is about the
/// query, and without a floor the answer for a query the library has nothing
/// on is `limit` unrelated units.
///
/// Measured on dev (bge-m3, 5,033 units; rag-score-threshold-2026-10-13.md):
/// 30 unrelated queries scored 0.33..0.57 at the top (median 0.48) and left
/// 17 of 20 hits at 0.40 but 2.4 at 0.50. Queries a model wrote about a unit
/// without its wording kept the file they were about at the same rate at 0.50
/// as at 0.40 (84%), lost 2 points at 0.52 and 9 at 0.55. 0.50 is the
/// highest floor that cost no match. Hits that overlap the query lexically
/// are exempt: they are found by the words, and their cosine may be low.
const DEFAULT_MIN_DENSE_SCORE: f64 = 0.50;

fn min_dense_score() -> f64 {
    crate::common::env::env_optional_f64("RAG_SEARCH_MIN_DENSE_SCORE")
        .unwrap_or(DEFAULT_MIN_DENSE_SCORE)
}

/// `true` when a hit found by the vector alone is too far from the query.
fn below_dense_floor(dense_score: f64, floor: f64, lexical: f64, match_reason: &str) -> bool {
    dense_score < floor && lexical <= 0.0 && match_reason == "vector"
}

/// Hybrid scoring of the dense hits: ACL/projection, lexical overlap and
/// match-reason boosts, deduplicated per `source_key`, best first. Every hit
/// is scored against every variant and keeps the best one, so variants that
/// were not sent to Qdrant still contribute lexically. Runs on a blocking
/// thread because the projection lookups are synchronous SQLite.
fn score_dense_hits(
    state: &Arc<ApiState>,
    uid: u32,
    dense_hits: Vec<Value>,
    search_variants: &[String],
    dense_weight: f64,
    lexical_weight: f64,
    query_kind: &str,
    projections: &ProjectionCache,
    min_dense_score: f64,
) -> Vec<Value> {
    let mut candidate_map: HashMap<String, Value> = HashMap::new();
    let variant_tokens: Vec<VariantTokens> = search_variants
        .iter()
        .map(|variant| VariantTokens::new(variant))
        .collect();
    for point in dense_hits {
        let dense_score = value_f64(point.get("score"), 0.0).max(0.0);
        let Some(payload_obj) = point.get("payload").and_then(Value::as_object) else {
            continue;
        };
        let mut projected_payload = Value::Object(payload_obj.clone());
        let file_uuid = field_str(&projected_payload, "uuid")
            .unwrap_or("")
            .to_string();
        if file_uuid.is_empty() || !point_id_matches_payload(&point, &file_uuid) {
            continue;
        }
        let Some((current_filename, current_path)) =
            resolve_current_projection_cached(state, uid, &file_uuid, projections)
        else {
            continue;
        };
        if let Some(obj) = projected_payload.as_object_mut() {
            let indexed_path = obj
                .get("indexed_path")
                .or_else(|| obj.get("path"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            obj.insert(
                "filename".to_string(),
                Value::String(current_filename.clone()),
            );
            obj.insert("path".to_string(), Value::String(current_path.clone()));
            obj.insert("indexed_path".to_string(), Value::String(indexed_path));
            obj.insert(
                "current_filename".to_string(),
                Value::String(current_filename.clone()),
            );
            obj.insert("current_path".to_string(), Value::String(current_path));
        }

        let unit_weight = unit_search_weight(&projected_payload);
        // Lower-case and join the payload's text fields once per hit, and
        // reuse the per-variant tokens; both used to be redone for every
        // (hit, variant) pair — up to 3,200 times per search, each over
        // ~40 KB of text (efficiency-fixes-2026-09-19.md 段 5).
        let lexical_payload = LexicalPayload::from_payload(&projected_payload);
        let mut best: Option<(usize, f64, String, f64)> = None;
        for (variant_index, variant_tokens) in variant_tokens.iter().enumerate() {
            let lexical = lexical_payload.score(variant_tokens);
            let match_reason = lexical_payload.match_reason(variant_tokens);
            let mut combined_score = dense_score * dense_weight * unit_weight;
            combined_score += lexical * lexical_weight;
            combined_score += match match_reason.as_str() {
                "filename" => 0.18,
                "path" => 0.16,
                "ocr" => 0.16,
                "caption" => 0.12,
                "text" => 0.08,
                _ => 0.0,
            };
            if matches!(query_kind, "detail" | "follow_up")
                && matches!(match_reason.as_str(), "text" | "ocr" | "caption")
            {
                combined_score += 0.04;
            }
            combined_score += (0.04 - (variant_index as f64 * 0.01)).max(0.0);
            if best
                .as_ref()
                .map(|current| current.3 < combined_score)
                .unwrap_or(true)
            {
                best = Some((variant_index, lexical, match_reason, combined_score));
            }
        }
        let Some((variant_index, lexical, match_reason, combined_score)) = best else {
            continue;
        };
        if below_dense_floor(dense_score, min_dense_score, lexical, &match_reason) {
            continue;
        }
        let variant = search_variants[variant_index].as_str();

        let source_key = projected_payload
            .get("source_key")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| {
                format!(
                    "{}:{}:{}",
                    file_uuid,
                    projected_payload
                        .get("unit_index")
                        .map(Value::to_string)
                        .unwrap_or_else(|| "null".to_string()),
                    projected_payload
                        .get("unit_type")
                        .and_then(Value::as_str)
                        .unwrap_or("unit")
                )
            });
        let source = build_source(
            &source_key,
            &projected_payload,
            variant,
            dense_score,
            lexical,
            combined_score,
            &match_reason,
            query_kind,
        );
        let should_replace = candidate_map
            .get(&source_key)
            .map(|current| value_f64(current.get("relevance"), 0.0) < combined_score)
            .unwrap_or(true);
        if should_replace {
            candidate_map.insert(source_key, source);
        }
    }

    let mut candidates = candidate_map.into_values().collect::<Vec<_>>();
    candidates.sort_by(|a, b| {
        value_f64(b.get("relevance"), 0.0)
            .partial_cmp(&value_f64(a.get("relevance"), 0.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    candidates
}

/// A point is the text of the file its payload names only if its id is the one
/// the index worker derives from that uuid, the unit's position and its type.
/// A payload that was made to name another file (a unit's own metadata
/// overriding `uuid`, or a point written by anything else) fails this, and is
/// dropped before it is resolved against the live tree: the visibility and
/// freshness checks would otherwise be made for the named file, not for the
/// file the text came from (security-review-2026-10-12.md SE-16).
fn point_id_matches_payload(point: &Value, file_uuid: &str) -> bool {
    let Some(payload) = point.get("payload") else {
        return false;
    };
    let (Some(id), Some(index), Some(unit_type)) = (
        point.get("id").and_then(Value::as_str),
        payload.get("unit_index").and_then(Value::as_i64),
        payload.get("unit_type").and_then(Value::as_str),
    ) else {
        return false;
    };
    id == crate::common::qdrant::rag_point_id(file_uuid, index, unit_type)
}

fn resolve_current_projection(
    state: &Arc<ApiState>,
    uid: u32,
    file_uuid: &str,
) -> Option<(String, String)> {
    let inode = state.metadata.get_inode_by_uuid(file_uuid).ok().flatten()?;
    if !check_visible(state, &inode, uid) {
        return None;
    }
    // Points made from bytes the file no longer has are not answered with:
    // their text may be what the owner overwrote, and a user given access
    // after the overwrite was never meant to read it
    // (security-review-2026-10-06.md SR-76).
    if !crate::common::metadata::rag_index_is_current(state.metadata.as_ref(), &inode) {
        return None;
    }
    let path = crate::util::get_full_path(state.metadata.as_ref(), inode.id).ok()?;
    Some((inode.name.clone(), path))
}

fn build_source(
    source_key: &str,
    payload: &Value,
    search_variant: &str,
    dense_score: f64,
    lexical: f64,
    relevance: f64,
    match_reason: &str,
    query_kind: &str,
) -> Value {
    json!({
        "source_key": source_key,
        "filename": field_string(payload, "filename"),
        "uuid": field_string(payload, "uuid"),
        "path": field_string(payload, "path"),
        "indexed_path": field_string(payload, "indexed_path"),
        "current_filename": field_string(payload, "current_filename"),
        "current_path": field_string(payload, "current_path"),
        "unit_index": payload.get("unit_index").cloned().unwrap_or(Value::Null),
        "unit_type": payload.get("unit_type").cloned().unwrap_or(Value::Null),
        "search_role": payload.get("search_role").cloned().unwrap_or(Value::Null),
        "display_role_ja": localized_search_role_label(payload),
        "caption_provider": payload.get("caption_provider").cloned().unwrap_or(Value::Null),
        "caption_model": payload.get("caption_model").cloned().unwrap_or(Value::Null),
        "caption_device": payload.get("caption_device").cloned().unwrap_or(Value::Null),
        "ocr_provider": payload.get("ocr_provider").cloned().unwrap_or(Value::Null),
        "ocr_device": payload.get("ocr_device").cloned().unwrap_or(Value::Null),
        "transcription_provider": payload.get("transcription_provider").cloned().unwrap_or(Value::Null),
        "transcription_model": payload.get("transcription_model").cloned().unwrap_or(Value::Null),
        "transcription_device": payload.get("transcription_device").cloned().unwrap_or(Value::Null),
        "transcription_language": payload.get("transcription_language").cloned().unwrap_or(Value::Null),
        "source_text": trim_text(&field_string(payload, "source_text"), 12000),
        "display_text": trim_text(&field_string(payload, "display_text"), 12000),
        "summary": trim_text(&field_string(payload, "summary"), 1000),
        "search_text": trim_text(&field_string(payload, "search_text"), 12000),
        "search_variant": search_variant,
        "match_reason": match_reason,
        "score": round4(dense_score),
        "dense_score": round4(dense_score),
        "lexical_score": round4(lexical),
        "relevance": round4(relevance),
        "query_kind": query_kind,
    })
}

/// Dense candidates fetched per boolean sub-query. ACL filtering and the
/// per-file unit cap discard some hits, so fetch a few times the units kept,
/// bounded so a top_k of 320 (photo explorer) does not pull thousands of
/// payloads per call.
fn boolean_candidate_limit(candidate_top_k: usize) -> usize {
    candidate_top_k.saturating_mul(3).clamp(60, 600)
}

fn build_query_profile(query_text: &str, top_k: usize) -> Value {
    let normalized = normalize_whitespace(query_text);
    let lower = normalized.to_lowercase();
    let stripped_lower = lower
        .trim_matches(|ch: char| {
            matches!(ch, '!' | '！' | '?' | '？' | '。' | '．' | '.' | ',' | '、')
        })
        .to_string();
    if normalized.len() < 2 || is_smalltalk(&lower) || is_smalltalk(&stripped_lower) {
        return json!({
            "query": normalized,
            "query_kind": "smalltalk",
            "dense_weight": 1.0,
            "lexical_weight": 0.35,
            "search_top_k": 0,
            "candidate_limit": 0,
            "search_variants": [],
        });
    }

    let has_detail_hint = [
        "詳しく",
        "詳細",
        "もっと",
        "掘り下げ",
        "原文",
        "元ファイル",
        "全文",
        "ソース",
        "根拠",
        "参照",
        "確認",
        "内容",
        "中身",
    ]
    .iter()
    .any(|hint| normalized.contains(hint));
    let has_original_hint = [
        "原文",
        "元ファイル",
        "全文",
        "本体",
        "開いて",
        "参照",
        "中身",
        "原本",
        "実ファイル",
    ]
    .iter()
    .any(|hint| normalized.contains(hint));
    let has_summary_hint = ["要約", "まとめ", "概要", "サマリ", "短く", "summary"]
        .iter()
        .any(|hint| lower.contains(hint));
    let path_like =
        normalized.contains('/') || normalized.contains('\\') || looks_like_filename(&lower);
    let identifier_like = lower
        .split(|ch: char| !ch.is_ascii_hexdigit())
        .any(|part| part.len() >= 6)
        || lower
            .split(|ch: char| !ch.is_ascii_digit())
            .any(|part| part.len() >= 4);
    let query_kind = if identifier_like {
        "identifier"
    } else if path_like {
        "path"
    } else if has_original_hint || has_detail_hint {
        "detail"
    } else if has_summary_hint {
        "summary"
    } else {
        "semantic"
    };
    let (dense_weight, lexical_weight) = match query_kind {
        "identifier" | "path" => (0.8, 0.6),
        "detail" | "summary" => (0.9, 0.5),
        _ => (1.0, 0.35),
    };
    let search_top_k = if matches!(query_kind, "detail" | "path" | "identifier") {
        5
    } else {
        top_k
    };
    json!({
        "query": normalized,
        "query_kind": query_kind,
        "dense_weight": dense_weight,
        "lexical_weight": lexical_weight,
        "search_top_k": search_top_k,
        "candidate_limit": search_top_k.max(top_k) * 10,
        "search_variants": build_search_variants(query_text),
        "needs_source_units": has_detail_hint,
        "needs_original_file": has_original_hint,
    })
}

fn build_search_variants(query_text: &str) -> Vec<String> {
    let base = normalize_whitespace(query_text);
    if base.is_empty() {
        return Vec::new();
    }
    let mut variants = vec![base.clone()];
    let simplified = normalize_whitespace(
        &base
            .chars()
            .map(|ch| {
                if ch.is_alphanumeric()
                    || ch.is_whitespace()
                    || matches!(ch, '-' | '_' | '.' | '/' | '\\' | ':' | '@' | '#')
                {
                    ch
                } else {
                    ' '
                }
            })
            .collect::<String>(),
    );
    if !simplified.is_empty() {
        variants.push(simplified);
    }
    let stripped = normalize_whitespace(
        &base
            .chars()
            .map(|ch| {
                if matches!(
                    ch,
                    '[' | ']'
                        | '('
                        | ')'
                        | '{'
                        | '}'
                        | '<'
                        | '>'
                        | '"'
                        | '\''
                        | '`'
                        | '~'
                        | '!'
                        | '?'
                        | ','
                        | ';'
                        | ':'
                        | '|'
                ) {
                    ' '
                } else {
                    ch
                }
            })
            .collect::<String>(),
    );
    if !stripped.is_empty() {
        variants.push(stripped);
    }
    if base.contains('/') || base.contains('\\') {
        let tail = base
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("");
        if !tail.is_empty() {
            variants.push(normalize_whitespace(tail));
            if let Some((stem, _)) = tail.rsplit_once('.') {
                variants.push(normalize_whitespace(stem));
            }
        }
    }
    dedupe_strings(variants).into_iter().take(4).collect()
}

fn expand_photo_people_query(
    state: &Arc<ApiState>,
    uid: u32,
    query_text: &str,
) -> (String, Vec<Value>) {
    let query = normalize_whitespace(query_text);
    if query.is_empty() || !photo_explorer_enabled(state) {
        return (query_text.to_string(), Vec::new());
    }
    let people = state.photo_store.list_people().unwrap_or_default();
    let lowered = query.to_lowercase();
    let mut matched = Vec::new();
    let mut face_lines = Vec::new();
    for person in people {
        // Cheap test first: only a person whose name actually appears in the
        // query pays for the visibility lookup (one query, the same one the
        // Web's people list uses: PA-58). It used to run for every person on
        // every query (efficiency-fixes-2026-09-19.md 段 6).
        let names = std::iter::once(person.display_name.clone())
            .chain(person.aliases.clone())
            .filter(|name| !name.trim().is_empty())
            .collect::<Vec<_>>();
        if !names
            .iter()
            .any(|candidate| lowered.contains(&candidate.to_lowercase()))
        {
            continue;
        }
        if !crate::api::photos::person_has_visible_assets(state, &person, uid) {
            continue;
        }
        let cluster_keys = person
            .cluster_keys
            .iter()
            .filter(|key| key.starts_with("face_"))
            .cloned()
            .collect::<Vec<_>>();
        if cluster_keys.is_empty() {
            continue;
        }
        matched.push(json!({
            "id": person.id,
            "display_name": person.display_name,
            "cluster_keys": cluster_keys,
        }));
        let name = matched
            .last()
            .and_then(|item| item.get("display_name"))
            .and_then(Value::as_str)
            .unwrap_or("");
        face_lines.push(format!("person={name}"));
        if let Some(keys) = matched
            .last()
            .and_then(|item| item.get("cluster_keys"))
            .and_then(Value::as_array)
        {
            for key in keys.iter().filter_map(Value::as_str) {
                face_lines.push(format!("face={key}"));
                face_lines.push(format!("{{face={key}}}"));
            }
        }
    }
    if face_lines.is_empty() {
        return (query_text.to_string(), Vec::new());
    }
    let expanded = std::iter::once(query)
        .chain(std::iter::once("Photo person search tags:".to_string()))
        .chain(dedupe_strings(face_lines))
        .collect::<Vec<_>>()
        .join("\n");
    (expanded, matched)
}

fn photo_explorer_enabled(state: &Arc<ApiState>) -> bool {
    state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.photo_explorer_enabled)
        .unwrap_or(true)
}

/// One search variant, tokenized once: its normalized lower-cased text and
/// the lexical tokens `tokenize_query` derives from it.
struct VariantTokens {
    query: String,
    tokens: Vec<String>,
}

impl VariantTokens {
    fn new(query_text: &str) -> Self {
        Self {
            query: normalize_whitespace(query_text).to_lowercase(),
            tokens: tokenize_query(query_text),
        }
    }
}

/// A hit's text fields, normalized and lower-cased once, in the shapes the
/// two scorers consume.
struct LexicalPayload {
    filename: String,
    path: String,
    ocr_text: String,
    caption_text: String,
    /// source_text + display_text + summary + search_text, for the "text" reason.
    combined: String,
    /// Every lexical field joined, for `score`.
    haystack: String,
}

impl LexicalPayload {
    fn from_payload(payload: &Value) -> Self {
        let lower = |key: &str| normalize_whitespace(&field_string(payload, key)).to_lowercase();
        let source_text = lower("source_text");
        let display_text = lower("display_text");
        let summary = lower("summary");
        let search_text = lower("search_text");
        let combined = normalize_whitespace(&format!(
            "{source_text} {display_text} {summary} {search_text}"
        ));
        let haystack = [
            "filename",
            "path",
            "source_text",
            "display_text",
            "summary",
            "search_text",
            "caption_text",
            "ocr_text",
            "transcription_provider",
            "transcription_model",
            "transcription_language",
            "search_role",
            "unit_type",
        ]
        .iter()
        .map(|key| field_string(payload, key))
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
        Self {
            filename: lower("filename"),
            path: lower("path"),
            ocr_text: lower("ocr_text"),
            caption_text: lower("caption_text"),
            combined,
            haystack,
        }
    }

    fn match_reason(&self, variant: &VariantTokens) -> String {
        let query = variant.query.as_str();
        if !query.is_empty() {
            if !self.filename.is_empty() && self.filename.contains(query) {
                return "filename".to_string();
            }
            if !self.path.is_empty() && self.path.contains(query) {
                return "path".to_string();
            }
            if !self.ocr_text.is_empty() && self.ocr_text.contains(query) {
                return "ocr".to_string();
            }
            if !self.caption_text.is_empty() && self.caption_text.contains(query) {
                return "caption".to_string();
            }
            if !self.combined.is_empty() && self.combined.contains(query) {
                return "text".to_string();
            }
        }

        let tokens = &variant.tokens;
        if !tokens.is_empty() {
            let fields = [
                ("filename", &self.filename),
                ("path", &self.path),
                ("ocr", &self.ocr_text),
                ("caption", &self.caption_text),
                ("text", &self.combined),
            ];
            let mut best = ("vector", 0usize);
            for (field, haystack) in fields {
                let hits = tokens
                    .iter()
                    .filter(|token| haystack.contains(token.as_str()))
                    .count();
                if hits > best.1 {
                    best = (field, hits);
                }
            }
            if best.1 > 0 {
                return best.0.to_string();
            }
        }
        "vector".to_string()
    }

    fn score(&self, variant: &VariantTokens) -> f64 {
        let tokens = &variant.tokens;
        if tokens.is_empty() {
            return 0.0;
        }
        let hits = tokens
            .iter()
            .filter(|token| self.haystack.contains(token.as_str()))
            .count();
        hits as f64 / tokens.len().max(1) as f64
    }
}

#[cfg(test)]
fn lexical_score(query: &str, payload: &Value) -> f64 {
    LexicalPayload::from_payload(payload).score(&VariantTokens::new(query))
}

/// Lexical tokens for `lexical_score` / `determine_match_reason`.
///
/// The splitting itself lives in `common::text_tokens` because the photo
/// lexical index has to agree with it exactly: what it stores and what it
/// searches for are produced by the same functions.
fn tokenize_query(text: &str) -> Vec<String> {
    crate::common::text_tokens::unique_tokens(text)
}


fn unit_search_weight(payload: &Value) -> f64 {
    let role = field_string(payload, "search_role")
        .to_lowercase()
        .if_empty_then(|| field_string(payload, "unit_type").to_lowercase())
        .if_empty_then(|| field_string(payload, "modality").to_lowercase())
        .if_empty_then(|| "body".to_string());
    match role.as_str() {
        "metadata" => 0.35,
        "image_caption" | "caption" => 1.15,
        "image_ocr" | "ocr" => 1.25,
        "media_transcript" | "transcript" | "summary" => 1.05,
        _ => 1.0,
    }
}

fn localized_search_role_label(payload: &Value) -> String {
    let role = field_string(payload, "search_role")
        .to_lowercase()
        .if_empty_then(|| field_string(payload, "unit_type").to_lowercase())
        .if_empty_then(|| field_string(payload, "modality").to_lowercase())
        .if_empty_then(|| "body".to_string());
    match role.as_str() {
        "metadata" => "メタデータ",
        "image_caption" | "caption" => "画像説明",
        "image_ocr" | "ocr" => "OCR",
        "text_chunk" | "text" | "body" => "本文",
        "media_transcript" | "transcript" => "文字起こし",
        "summary" => "要約",
        other => other,
    }
    .to_string()
}

fn group_sources_by_file(sources: &[Value]) -> Vec<Value> {
    let mut grouped: HashMap<String, Value> = HashMap::new();
    for source in sources {
        let file_uuid = source.get("uuid").and_then(Value::as_str).unwrap_or("");
        if file_uuid.is_empty() {
            continue;
        }
        let bucket = grouped.entry(file_uuid.to_string()).or_insert_with(|| {
            json!({
                "uuid": file_uuid,
                "filename": source.get("filename").cloned().unwrap_or(Value::Null),
                "path": source.get("path").cloned().unwrap_or(Value::Null),
                "sources": [],
                "best_score": f64::NEG_INFINITY,
                "best_relevance": f64::NEG_INFINITY,
                "total_score": 0.0,
                "total_relevance": 0.0,
                "unit_count": 0,
                "search_roles": [],
                "match_reasons": [],
            })
        });
        if let Some(obj) = bucket.as_object_mut() {
            obj.entry("sources".to_string())
                .or_insert_with(|| json!([]))
                .as_array_mut()
                .unwrap()
                .push(source.clone());
            let score = value_f64(source.get("score"), 0.0);
            let relevance = value_f64(source.get("relevance").or_else(|| source.get("score")), 0.0);
            obj.insert(
                "best_score".to_string(),
                json!(value_f64(obj.get("best_score"), f64::NEG_INFINITY).max(score)),
            );
            obj.insert(
                "best_relevance".to_string(),
                json!(value_f64(obj.get("best_relevance"), f64::NEG_INFINITY).max(relevance)),
            );
            obj.insert(
                "total_score".to_string(),
                json!(value_f64(obj.get("total_score"), 0.0) + score),
            );
            obj.insert(
                "total_relevance".to_string(),
                json!(value_f64(obj.get("total_relevance"), 0.0) + relevance),
            );
            obj.insert(
                "unit_count".to_string(),
                json!(value_usize(obj.get("unit_count"), 0) + 1),
            );
            append_unique_array_value(obj, "search_roles", source.get("search_role"));
            append_unique_array_value(obj, "match_reasons", source.get("match_reason"));
        }
    }
    let mut groups = grouped.into_values().collect::<Vec<_>>();
    for group in &mut groups {
        let top_source = group
            .get("sources")
            .and_then(Value::as_array)
            .and_then(|sources| {
                sources.iter().max_by(|a, b| {
                    value_f64(a.get("relevance").or_else(|| a.get("score")), 0.0)
                        .partial_cmp(&value_f64(
                            b.get("relevance").or_else(|| b.get("score")),
                            0.0,
                        ))
                        .unwrap_or(std::cmp::Ordering::Equal)
                })
            })
            .cloned();
        if let (Some(obj), Some(top_source)) = (group.as_object_mut(), top_source) {
            obj.insert("top_source".to_string(), top_source);
        }
    }
    groups.sort_by(|a, b| {
        group_rank_key(b)
            .partial_cmp(&group_rank_key(a))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    groups
}

fn build_rag_review_targets(files: &[Value], max_targets: usize) -> Vec<Value> {
    if files.is_empty() {
        return Vec::new();
    }
    let top_relevance = value_f64(
        files[0]
            .get("best_relevance")
            .or_else(|| files[0].get("best_score")),
        0.0,
    );
    let second_relevance = files
        .get(1)
        .map(|file| {
            value_f64(
                file.get("best_relevance")
                    .or_else(|| file.get("best_score")),
                0.0,
            )
        })
        .unwrap_or(0.0);
    let mut review_targets = Vec::new();
    for (index, file) in files.iter().take(max_targets.max(1)).enumerate() {
        let path = normalize_virtual_path(file.get("path").and_then(Value::as_str).unwrap_or(""));
        let filename = file
            .get("filename")
            .and_then(Value::as_str)
            .unwrap_or(&path)
            .to_string();
        let relevance = value_f64(
            file.get("best_relevance")
                .or_else(|| file.get("best_score")),
            0.0,
        );
        let match_reasons = string_set(file.get("match_reasons"));
        let search_roles = string_set(file.get("search_roles"));
        let direct_name_match =
            contains_str(&match_reasons, "filename") || contains_str(&match_reasons, "path");
        let mut reasons = Vec::new();
        if index == 0 {
            if files.len() > 1
                && (top_relevance < 0.7
                    || (second_relevance > 0.0 && top_relevance - second_relevance < 0.12))
            {
                reasons.push("候補が近い".to_string());
            }
            if relevance < 0.55 {
                reasons.push("関連度が低め".to_string());
            }
            if contains_str(&match_reasons, "vector")
                && !direct_name_match
                && (files.len() > 1 || relevance < 0.7)
            {
                reasons.push("ベクトル一致".to_string());
            }
        }
        if search_roles
            .iter()
            .any(|role| role == "image_caption" || role == "image_ocr")
            && !direct_name_match
        {
            reasons.push("画像候補".to_string());
        }
        if (contains_str(&match_reasons, "caption") || contains_str(&match_reasons, "ocr"))
            && !direct_name_match
        {
            reasons.push("画像由来".to_string());
        }
        let reasons = dedupe_strings(reasons);
        if reasons.is_empty() {
            continue;
        }
        review_targets.push(json!({
            "path": path,
            "filename": filename,
            "relevance": round4(relevance),
            "reasons": reasons,
            "review_tool": "open_original_file",
            "match_reasons": match_reasons,
            "search_roles": search_roles,
        }));
    }
    review_targets
}

fn context_block(
    filename: &str,
    path: &str,
    label: &str,
    body: String,
    match_reason: &str,
    relevance: f64,
    source_hint: Option<&str>,
) -> String {
    let mut lines = vec![
        format!("出典: {filename} [{label}]"),
        format!("保存先: {path}"),
    ];
    if let Some(source_hint) = source_hint.filter(|value| !value.is_empty()) {
        lines.push(format!("参照元: {source_hint}"));
    }
    if !match_reason.is_empty() {
        lines.push(format!("一致理由: {match_reason}"));
    }
    lines.push(format!("関連度: {relevance:.3}"));
    if !body.is_empty() {
        lines.push(body);
    }
    lines
        .into_iter()
        .filter(|line| !line.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn source_text_for_context(source: &Value) -> String {
    ["display_text", "source_text", "summary"]
        .iter()
        .find_map(|key| {
            let text = field_string(source, key);
            if text.is_empty() {
                None
            } else {
                Some(text)
            }
        })
        .unwrap_or_default()
}

fn empty_search_result(query_profile: &Value, extra_stats: Value) -> RagSearchResult {
    let mut stats = json!({
        "query_kind": query_profile.get("query_kind").and_then(Value::as_str).unwrap_or("semantic"),
        "candidate_count": 0,
        "source_count": 0,
        "file_count": 0,
        "max_units_per_file": env_usize("AI_INDEX_MAX_UNITS_PER_FILE", 2).max(1),
        "top_relevance": 0.0,
        "top_score": 0.0,
    });
    if let (Some(obj), Some(extra)) = (stats.as_object_mut(), extra_stats.as_object()) {
        for (key, value) in extra {
            obj.insert(key.clone(), value.clone());
        }
    }
    RagSearchResult {
        contexts: Vec::new(),
        sources: Vec::new(),
        files: Vec::new(),
        stats,
    }
}

fn field_string(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn value_f64(value: Option<&Value>, default: f64) -> f64 {
    value
        .and_then(|value| match value {
            Value::Number(number) => number.as_f64(),
            Value::String(text) => text.parse::<f64>().ok(),
            _ => None,
        })
        .unwrap_or(default)
}

fn value_usize(value: Option<&Value>, default: usize) -> usize {
    value
        .and_then(|value| match value {
            Value::Number(number) => number
                .as_u64()
                .and_then(|value| usize::try_from(value).ok()),
            Value::String(text) => text.parse::<usize>().ok(),
            _ => None,
        })
        .unwrap_or(default)
}

use crate::common::env::env_usize;

fn round4(value: f64) -> f64 {
    (value * 10_000.0).round() / 10_000.0
}

fn dedupe_strings(values: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for value in values {
        let value = normalize_whitespace(&value);
        if !value.is_empty() && seen.insert(value.clone()) {
            out.push(value);
        }
    }
    out
}

fn append_unique_array_value(obj: &mut Map<String, Value>, key: &str, value: Option<&Value>) {
    let Some(text) = value
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
    else {
        return;
    };
    let array = obj
        .entry(key.to_string())
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .expect("array initialized above");
    if !array.iter().any(|item| item.as_str() == Some(text)) {
        array.push(Value::String(text.to_string()));
    }
}

fn string_set(value: Option<&Value>) -> Vec<String> {
    let mut out = value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    out.sort();
    out.dedup();
    out
}

fn contains_str(values: &[String], needle: &str) -> bool {
    values.iter().any(|value| value == needle)
}

fn group_rank_key(value: &Value) -> f64 {
    value_f64(value.get("best_relevance"), 0.0) * 10_000.0
        + value_f64(value.get("total_relevance"), 0.0) * 100.0
        + value_usize(value.get("unit_count"), 0) as f64
}

fn boolean_file_rank_key(value: &Value) -> f64 {
    let matched_count = value
        .get("matched_queries")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    (value_f64(value.get("best_relevance"), 0.0) + 0.04 * matched_count.saturating_sub(1) as f64)
        * 10_000.0
        + value_f64(value.get("relevance_sum"), 0.0) * 100.0
        + value_f64(value.get("reciprocal_rank"), 0.0)
}

fn looks_like_filename(lower: &str) -> bool {
    lower
        .rsplit_once('.')
        .map(|(_, ext)| {
            !ext.is_empty() && ext.len() <= 5 && ext.chars().all(|ch| ch.is_ascii_alphanumeric())
        })
        .unwrap_or(false)
}

fn is_smalltalk(lower: &str) -> bool {
    matches!(
        lower.trim(),
        "hi" | "hello"
            | "hey"
            | "こんにちは"
            | "ありがとう"
            | "thanks"
            | "thank you"
            | "おはよう"
            | "こんばんは"
            | "どうも"
    )
}

trait IfEmptyThen {
    fn if_empty_then<F: FnOnce() -> String>(self, fallback: F) -> String;
}

impl IfEmptyThen for String {
    fn if_empty_then<F: FnOnce() -> String>(self, fallback: F) -> String {
        if self.is_empty() {
            fallback()
        } else {
            self
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// SD-76: a search held to a set of files names them to Qdrant as a
    /// `must`, beside the modality and the ACL hint, which stay as they were
    /// when no set is given.
    #[test]
    fn the_prefilter_can_hold_the_search_to_a_set_of_files() {
        let state = crate::api::test_support::test_state();
        let uuids = vec!["a".to_string(), "b".to_string()];
        let held = search_prefilter(&state, 1000, Some(&["image"]), Some(&uuids)).expect("filter");
        let must = held["must"].as_array().expect("must");
        assert_eq!(must[0]["key"], "modality");
        assert_eq!(must[1], json!({ "key": "uuid", "match": { "any": ["a", "b"] } }));
        assert!(must[2]["should"].is_array(), "the ACL hint stays nested");
        // As before when no set is given.
        assert!(search_prefilter(&state, 1000, None, None).expect("acl")["should"].is_array());
        let narrowed = search_prefilter(&state, 1000, Some(&["image"]), None).expect("filter");
        assert_eq!(narrowed["must"].as_array().unwrap().len(), 2);
        // An empty set matches nothing, and is not dropped.
        let none = search_prefilter(&state, 1000, None, Some(&[])).expect("filter");
        assert_eq!(none["must"][0], json!({ "key": "uuid", "match": { "any": [] } }));
    }

    #[test]
    fn near_duplicate_embeddings_are_detected_by_cosine() {
        let base = vec![0.6, 0.8, 0.0];
        assert!(is_near_duplicate_embedding(&base, &base));
        assert!(is_near_duplicate_embedding(&base, &[0.61, 0.79, 0.02]));
        assert!(!is_near_duplicate_embedding(&base, &[0.0, 0.0, 1.0]));
        assert!(!is_near_duplicate_embedding(&base, &[0.6, 0.8]));
        assert_eq!(cosine_similarity(&[], &[]), 0.0);
    }

    #[test]
    fn boolean_candidate_limit_is_a_bounded_multiple_of_the_unit_budget() {
        assert_eq!(boolean_candidate_limit(80), 240);
        assert_eq!(boolean_candidate_limit(320), 600);
        assert_eq!(boolean_candidate_limit(1), 60);
        // 旧挙動: build_query_profile 経由では top_k*10 = 800 になっていた
        let profile = build_query_profile("会議 議事録", 80);
        assert_eq!(value_usize(profile.get("candidate_limit"), 0), 800);
    }

    /// PA-89: a photo search asks for twice its unit budget, not ten times,
    /// and for the payload keys the scoring reads — which must be all of
    /// them, or a photo ranks differently than it did with the full payload.
    #[test]
    fn a_photo_search_is_bounded_and_scores_the_same_on_its_payload_fields() {
        let profile = photo_query_profile("夜景", 500);
        assert_eq!(value_usize(profile.get("candidate_limit"), 0), 1000);
        assert_eq!(value_usize(build_query_profile("夜景", 500).get("candidate_limit"), 0), 5000);

        let full = json!({
            "uuid": "u1", "source_key": "u1:2:image_ocr", "unit_index": 2,
            "unit_type": "image_ocr", "search_role": "image_ocr", "modality": "image",
            "filename": "IMG_0001.jpg", "path": "/旅行/IMG_0001.jpg", "indexed_path": "/旅行/IMG_0001.jpg",
            "source_text": "駅前の看板", "display_text": "駅前の看板の文字", "summary": "看板",
            "search_text": "看板 駅前 夜景", "caption_text": "夜の駅前", "ocr_text": "東京駅",
            "transcription_provider": "whisper", "transcription_model": "large",
            "transcription_language": "ja",
            "caption_model": "qwen", "caption_device": "cuda", "ocr_provider": "yomitoku",
            "acl_principals": ["1000"], "owner_uid": 1000, "timestamp": 1.0,
        });
        let narrowed = Value::Object(
            full.as_object()
                .unwrap()
                .iter()
                .filter(|(key, _)| PHOTO_PAYLOAD_FIELDS.contains(&key.as_str()))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect(),
        );
        assert!(narrowed.get("caption_model").is_none());
        for query in ["夜景", "東京駅", "看板の文字", "IMG_0001", "whisper ja"] {
            let variant = VariantTokens::new(query);
            let (a, b) = (LexicalPayload::from_payload(&full), LexicalPayload::from_payload(&narrowed));
            assert_eq!(a.score(&variant), b.score(&variant), "{query}");
            assert_eq!(a.match_reason(&variant), b.match_reason(&variant), "{query}");
        }
        assert_eq!(unit_search_weight(&full), unit_search_weight(&narrowed));
    }

    // The tokeniser's own cases moved to `common::text_tokens` with it.

    #[test]
    fn lexical_score_is_graded_for_japanese_queries() {
        let payload = json!({
            "filename": "2024-04 定例会議 議事録.txt",
            "source_text": "定例会議の議事録。開催場所は本社 3F 会議室。",
        });
        let score = lexical_score("会議の議事録の場所", &payload);
        assert!(score > 0.5 && score < 1.0, "score={score}");
        let unrelated = lexical_score("旅行の写真", &json!({"source_text": "決算報告書"}));
        assert_eq!(unrelated, 0.0);
    }
}

#[cfg(test)]
mod query_cap_tests {
    use super::*;

    /// security-review-2026-10-06.md SR-75: one call runs at most
    /// `MAX_RAG_QUERIES` searches, and the result says how many were left out.
    #[test]
    fn a_call_runs_a_bounded_number_of_queries() {
        let many = (0..50).map(|index| format!("query {index}")).collect::<Vec<_>>();
        let (queries, dropped) = rag_queries(&json!({"queries": many}));
        assert_eq!(queries.len(), MAX_RAG_QUERIES);
        assert_eq!(queries[0], "query 0");
        assert_eq!(dropped, 50 - MAX_RAG_QUERIES);

        // Duplicates are folded before the cut, so they do not use it up.
        let repeated = json!({"queries": ["a", "a", "a", "b"]});
        assert_eq!(rag_queries(&repeated), (vec!["a".to_string(), "b".to_string()], 0));
        assert_eq!(rag_queries(&json!({"query": "one"})), (vec!["one".to_string()], 0));
    }
}

#[cfg(test)]
mod index_freshness_tests {
    use super::*;

    /// SR-76: a hit whose file was overwritten after it was indexed (or
    /// whose run of the new bytes failed, or that has no run recorded) is
    /// not answered with; the same hit is while the index is current.
    #[test]
    fn a_hit_from_overwritten_bytes_is_left_out() {
        let state = crate::api::test_support::test_state();
        let mut inode = crate::api::test_support::make_inode(
            10,
            crate::common::metadata::ROOT_INODE,
            "plan.txt",
            crate::common::inode::FileKind::File,
            1000,
        );
        inode.file_uuid = Some("u-plan".to_string());
        inode.size = 5;
        state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
        state
            .metadata
            .link_child(crate::common::metadata::ROOT_INODE, "plan.txt", 10)
            .unwrap();
        state.metadata.refresh_visibility(10).unwrap();
        let mtime_ns = |inode: &crate::common::inode::Inode| {
            inode.mtime.duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos() as i64
        };
        let hit = json!({
            "id": crate::common::qdrant::rag_point_id("u-plan", 0, "text_chunk"),
            "score": 0.9,
            "payload": {
                "uuid": "u-plan",
                "filename": "plan.txt",
                "unit_index": 0,
                "unit_type": "text_chunk",
                "source_text": "merger with acme next quarter",
            },
        });
        let search = || {
            score_dense_hits(
                &state,
                1000,
                vec![hit.clone()],
                &["merger".to_string()],
                1.0,
                1.0,
                "general",
                &new_projection_cache(),
                0.0,
            )
        };

        assert!(search().is_empty(), "nothing recorded");
        state
            .metadata
            .record_rag_index_state("u-plan", "ok", 5, mtime_ns(&inode))
            .unwrap();
        let found = search();
        assert_eq!(found.len(), 1);
        assert!(found[0]["source_text"].as_str().unwrap().contains("acme"));

        inode.size = 7;
        inode.mtime += std::time::Duration::from_secs(5);
        state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
        assert!(search().is_empty(), "overwritten");
        state
            .metadata
            .record_rag_index_state("u-plan", "failed", 7, mtime_ns(&inode))
            .unwrap();
        assert!(search().is_empty(), "the new bytes' run failed");
    }

    /// SE-16: a point whose payload names another file than the one its id
    /// was made for (a unit's metadata that overwrote `uuid`) is dropped, so
    /// the text of a file its writer may not write is not shown as the
    /// reader's file. The same payload under its own id is found.
    #[test]
    fn a_hit_whose_payload_uuid_is_not_the_one_its_id_was_made_for_is_dropped() {
        let state = crate::api::test_support::test_state();
        let mut target = crate::api::test_support::make_inode(
            10,
            crate::common::metadata::ROOT_INODE,
            "plan.txt",
            crate::common::inode::FileKind::File,
            1000,
        );
        target.file_uuid = Some("u-target".to_string());
        target.size = 5;
        state.metadata.save_inode(Arc::new(target.clone())).unwrap();
        state
            .metadata
            .link_child(crate::common::metadata::ROOT_INODE, "plan.txt", 10)
            .unwrap();
        state.metadata.refresh_visibility(10).unwrap();
        let mtime_ns = target
            .mtime
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos() as i64;
        state
            .metadata
            .record_rag_index_state("u-target", "ok", 5, mtime_ns)
            .unwrap();
        let hit = |id: String| {
            json!({
                "id": id,
                "score": 0.9,
                "payload": {
                    "uuid": "u-target",
                    "unit_index": 0,
                    "unit_type": "video_frame_caption",
                    "source_text": "dummy injected text",
                },
            })
        };
        let search = |hit: Value| {
            score_dense_hits(
                &state,
                1000,
                vec![hit],
                &["dummy".to_string()],
                1.0,
                1.0,
                "general",
                &new_projection_cache(),
                0.0,
            )
        };
        let carrier = crate::common::qdrant::rag_point_id("u-carrier", 0, "video_frame_caption");
        assert!(search(hit(carrier)).is_empty(), "made for the carrier");
        let own = crate::common::qdrant::rag_point_id("u-target", 0, "video_frame_caption");
        assert_eq!(search(hit(own)).len(), 1);
        let mut no_id = hit(String::new());
        no_id.as_object_mut().unwrap().remove("id");
        assert!(search(no_id).is_empty(), "a hit without an id proves nothing");
    }

    #[test]
    fn dense_floor_drops_only_hits_the_vector_alone_found() {
        assert!(below_dense_floor(0.45, 0.50, 0.0, "vector"));
        assert!(!below_dense_floor(0.50, 0.50, 0.0, "vector"), "at the floor stays");
        assert!(!below_dense_floor(0.30, 0.50, 0.0, "filename"), "named by its file");
        assert!(!below_dense_floor(0.30, 0.50, 0.2, "vector"), "shares words");
        assert!(!below_dense_floor(0.01, 0.0, 0.0, "vector"), "a floor of 0 is off");
    }

    /// A unit at cosine 0.40 is answered only when the query shares words with
    /// it; the same unit for a query with nothing in common is dropped.
    #[test]
    fn a_low_cosine_unit_is_kept_only_when_a_query_word_is_in_it() {
        let state = crate::api::test_support::test_state();
        let mut inode = crate::api::test_support::make_inode(
            10,
            crate::common::metadata::ROOT_INODE,
            "plan.txt",
            crate::common::inode::FileKind::File,
            1000,
        );
        inode.file_uuid = Some("u-plan".to_string());
        inode.size = 5;
        state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
        state
            .metadata
            .link_child(crate::common::metadata::ROOT_INODE, "plan.txt", 10)
            .unwrap();
        state.metadata.refresh_visibility(10).unwrap();
        let mtime_ns = inode.mtime.duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos() as i64;
        state
            .metadata
            .record_rag_index_state("u-plan", "ok", 5, mtime_ns)
            .unwrap();
        let hit = json!({
            "id": crate::common::qdrant::rag_point_id("u-plan", 0, "text_chunk"),
            "score": 0.40,
            "payload": {
                "uuid": "u-plan",
                "unit_index": 0,
                "unit_type": "text_chunk",
                "source_text": "merger with acme next quarter",
            },
        });
        let search = |variant: &str, floor: f64| {
            score_dense_hits(
                &state,
                1000,
                vec![hit.clone()],
                &[variant.to_string()],
                1.0,
                1.0,
                "general",
                &new_projection_cache(),
                floor,
            )
        };
        assert_eq!(search("merger", 0.50).len(), 1, "the word is in the unit");
        assert!(search("weather forecast", 0.50).is_empty(), "nothing in common");
        assert_eq!(search("weather forecast", 0.0).len(), 1, "a floor of 0 is off");
    }
}
