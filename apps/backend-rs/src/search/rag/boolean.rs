//! Several queries as one search: each is searched alone, and the files
//! they found are merged as AND or OR and ranked again.

use super::*;
use futures::{StreamExt, TryStreamExt};

/// How many of a call's queries are searched at once. Each asks AI-Router for
/// an embedding, which allows a token 4 `interactive` calls at a time unless it
/// is set otherwise: one is left for the person who types a search meanwhile.
const QUERIES_AT_ONCE: usize = 3;

pub async fn search_units_boolean(
    state: &AppContext,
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

    let results = boolean_sub_searches(state, uid, &normalized_queries, top_k, projections, modalities).await?;

    let file_sets = boolean_file_sets(&results);
    let eligible_uuids = boolean_eligible_uuids(&file_sets, match_mode);
    let file_scores = boolean_file_scores(&normalized_queries, &results, &eligible_uuids);
    let (ranked_files, file_order) = boolean_ranked_files(file_scores, top_k);

    let source_map = boolean_source_map(&normalized_queries, &results, &file_order);
    let sources_by_file = boolean_sources_by_file(source_map);
    let (selected_sources, contexts) = boolean_selected_sources(&ranked_files, &sources_by_file, match_mode);
    let ordered_files = boolean_ordered_files(&selected_sources, &ranked_files, match_mode);

    let variant_errors = boolean_variant_errors(&normalized_queries, &results);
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

/// Each query searched alone, with a bounded multiple of the units the merge
/// keeps (`boolean_candidate_limit`).
async fn boolean_sub_searches(
    state: &AppContext,
    uid: u32,
    normalized_queries: &[String],
    top_k: usize,
    projections: &ProjectionCache,
    modalities: Option<&[&str]>,
) -> Result<Vec<RagSearchResult>, String> {
    // Each sub-query contributes a file set to the AND/OR merge, so it needs
    // more units than the final top_k. Qdrant is asked for a bounded multiple
    // of that instead of the default profile's top_k*10 (800 points per
    // variant per query, of which top_k files survived).
    let candidate_top_k = top_k.saturating_mul(4).clamp(80, 320);
    let candidate_limit = boolean_candidate_limit(candidate_top_k);
    // Side by side, a few at a time; `buffered` answers in the queries' order,
    // which the merge pairs them by.
    let searches: Vec<_> = normalized_queries
        .iter()
        .map(|query| async move {
            let mut profile = build_query_profile(query, candidate_top_k);
            if let Some(obj) = profile.as_object_mut() {
                obj.insert("candidate_limit".to_string(), json!(candidate_limit));
            }
            search_units(state, uid, query, candidate_top_k, Some(profile), projections, modalities, None).await
        })
        .collect();
    futures::stream::iter(searches).buffered(QUERIES_AT_ONCE).try_collect().await
}

/// The uuids of the files each query found.
fn boolean_file_sets(results: &[RagSearchResult]) -> Vec<HashSet<String>> {
    results
        .iter()
        .map(|result| {
            result
                .files
                .iter()
                .filter_map(|file| file.get("uuid").and_then(Value::as_str).map(str::to_string))
                .collect::<HashSet<_>>()
        })
        .collect::<Vec<_>>()
}

/// The files the merge may keep: found by every query (`all`) or by any.
fn boolean_eligible_uuids(file_sets: &[HashSet<String>], match_mode: &str) -> HashSet<String> {
    if match_mode == "all" {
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
    }
}

/// Each eligible file's score over the queries: the queries that found it, the
/// sum and the best of its relevance, and its reciprocal ranks.
pub(super) fn boolean_file_scores(
    normalized_queries: &[String],
    results: &[RagSearchResult],
    eligible_uuids: &HashSet<String>,
) -> BTreeMap<String, Value> {
    let mut file_scores: BTreeMap<String, Value> = BTreeMap::new();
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
    file_scores
}

/// The files best first (`boolean_file_rank_key`), at most `top_k`, and each
/// one's place in that order. Files of the same rank are in the uuids' order.
pub(super) fn boolean_ranked_files(file_scores: BTreeMap<String, Value>, top_k: usize) -> (Vec<Value>, HashMap<String, usize>) {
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
    (ranked_files, file_order)
}

/// The sources of the ranked files, one per `source_key`: the most relevant of
/// the queries', with every query that found it.
pub(super) fn boolean_source_map(
    normalized_queries: &[String],
    results: &[RagSearchResult],
    file_order: &HashMap<String, usize>,
) -> BTreeMap<String, Value> {
    let mut source_map: BTreeMap<String, Value> = BTreeMap::new();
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
    source_map
}

/// The sources of each file, most relevant first; equal ones in the order of their keys.
pub(super) fn boolean_sources_by_file(source_map: BTreeMap<String, Value>) -> HashMap<String, Vec<Value>> {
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
    sources_by_file
}

/// Each ranked file's best source, marked with the match, and its context
/// block.
fn boolean_selected_sources(
    ranked_files: &[Value],
    sources_by_file: &HashMap<String, Vec<Value>>,
    match_mode: &str,
) -> (Vec<Value>, Vec<String>) {
    let mut selected_sources = Vec::new();
    let mut contexts = Vec::new();
    for ranked_file in ranked_files {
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
    (selected_sources, contexts)
}

/// The files of the selected sources, in the ranked order, with the queries
/// that found each and the match.
fn boolean_ordered_files(selected_sources: &[Value], ranked_files: &[Value], match_mode: &str) -> Vec<Value> {
    let mut files = group_sources_by_file(selected_sources);
    let mut files_by_uuid = files
        .drain(..)
        .filter_map(|file| {
            file.get("uuid")
                .and_then(Value::as_str)
                .map(|uuid| (uuid.to_string(), file.clone()))
        })
        .collect::<HashMap<_, _>>();
    let mut ordered_files = Vec::new();
    for ranked_file in ranked_files {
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
    ordered_files
}

/// The queries' own errors, each with the query it was of.
fn boolean_variant_errors(normalized_queries: &[String], results: &[RagSearchResult]) -> Vec<Value> {
    normalized_queries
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
        .collect::<Vec<_>>()
}

/// Dense candidates fetched per boolean sub-query. ACL filtering and the
/// per-file unit cap discard some hits, so fetch a few times the units kept,
/// bounded so a top_k of 320 (photo explorer) does not pull thousands of
/// payloads per call.
pub(super) fn boolean_candidate_limit(candidate_top_k: usize) -> usize {
    candidate_top_k.saturating_mul(3).clamp(60, 600)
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
