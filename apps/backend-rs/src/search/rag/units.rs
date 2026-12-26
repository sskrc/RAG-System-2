//! One query's search: its variants, the vectors and the words that find
//! units, the scoring, the units kept per file, and the empty result.

use super::*;

pub async fn search_units(
    state: &AppContext,
    uid: u32,
    query_text: &str,
    top_k: usize,
    query_profile: Option<Value>,
    projections: &ProjectionCache,
    modalities: Option<&[&str]>,
    only_uuids: Option<&[String]>,
) -> Result<RagSearchResult, String> {
    let query_profile = query_profile.unwrap_or_else(|| build_query_profile(query_text, top_k));
    let search_variants = search_variants_of(&query_profile, query_text);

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

    let acl_prefilter = search_prefilter(state, uid, modalities, only_uuids);
    // A photo search leaves the words to its own lexical retriever
    // (`photo_query_profile`).
    let lexical = query_profile.get("lexical").and_then(Value::as_bool).unwrap_or(true);

    // The vectors and the words are found side by side: neither needs the
    // other, and the embedding is the slow one (another server's model).
    let vectors = async {
        // One embedding request for every variant. Variants differ mostly in
        // punctuation, which bge-m3 barely sees, so Qdrant is asked once per
        // materially distinct vector; every variant still takes part in the
        // lexical scoring below.
        let mut errors = Vec::new();
        let embeddings = embed_variants(state, &search_variants, &mut errors).await;
        let text_profile = embedding_profile::configured_text(&crate::services::index_router::embedding_model(state));
        let found = query_dense_hits(
            state,
            &search_variants,
            embeddings,
            text_profile.same_query,
            candidate_limit,
            &acl_prefilter,
            payload_fields.as_deref(),
            &mut errors,
        )
        .await;
        (found, errors, text_profile.rag_dense_floor)
    };
    let words = async {
        if lexical {
            lexical_units(state, &search_variants, modalities, only_uuids, candidate_limit).await
        } else {
            Ok(Vec::new())
        }
    };
    let (((mut dense_hits, result_count, skipped_variants, dense_query_count), mut variant_errors, dense_floor), word_units) =
        tokio::join!(vectors, words);

    // The units whose words match the query are candidates too, whether or not
    // the vectors could be had. With the router away, or its embedding another
    // model than the index holds, they are all there is; with the vectors, a
    // unit both found is scored once, with its vector's score (`lexical_hits`).
    let lexical_count = add_lexical_hits(
        state,
        &search_variants,
        word_units,
        &acl_prefilter,
        payload_fields.as_deref(),
        candidate_limit,
        &mut dense_hits,
        &mut variant_errors,
    )
    .await;
    // What the search had to do without: the vectors (as a photo search's
    // `degraded` says of a retriever that failed).
    let degraded: Vec<&str> = if dense_query_count == 0 { vec!["dense"] } else { Vec::new() };

    // Scoring resolves every hit against the metadata SQLite (synchronous,
    // one shared reader connection). Keep that off the async workers so a
    // large candidate set cannot stall SSE streams and file serving.
    let candidates = score_candidates(
        state,
        uid,
        dense_hits,
        &search_variants,
        dense_weight,
        lexical_weight,
        &query_kind,
        projections,
        dense_floor,
    )
    .await?;

    let max_units_per_file = max_units_per_file_of(&query_profile);
    let (contexts, sources) = select_unit_contexts(&candidates, max_units_per_file, top_k);

    let files = group_sources_by_file(&sources);
    let mut stats = json!({
        "query_kind": query_kind,
        "search_variants": search_variants,
        "skipped_variants": skipped_variants,
        "dense_query_count": dense_query_count,
        "lexical_candidate_count": lexical_count,
        "degraded": degraded,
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

/// The variants searched for `query_text`: the profile's, else ones made from
/// the query, else the query itself; de-duplicated.
fn search_variants_of(query_profile: &Value, query_text: &str) -> Vec<String> {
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
    search_variants
}

/// The vectors of the variants, in one request; none when they cannot be had
/// (and why, in `variant_errors`).
async fn embed_variants(state: &AppContext, search_variants: &[String], variant_errors: &mut Vec<Value>) -> Vec<Vec<f64>> {
    match embed_queries(state, search_variants).await {
        Ok(vectors) => vectors,
        Err(error) => {
            variant_errors.push(json!({
                "variant": search_variants.join(" | "),
                "stage": "embedding",
                "error": error,
            }));
            Vec::new()
        }
    }
}

/// Asks Qdrant for the nearest units of each variant's vector, once per vector
/// that is not the same query as one asked already (`same_query`): the hits,
/// how many came back, the variants skipped, and how many vectors were asked.
async fn query_dense_hits(
    state: &AppContext,
    search_variants: &[String],
    embeddings: Vec<Vec<f64>>,
    same_query: f64,
    candidate_limit: usize,
    acl_prefilter: &Option<Value>,
    payload_fields: Option<&[&str]>,
    variant_errors: &mut Vec<Value>,
) -> (Vec<Value>, usize, Vec<String>, usize) {
    let mut result_count = 0usize;
    let mut dense_hits: Vec<Value> = Vec::new();
    let mut skipped_variants: Vec<String> = Vec::new();
    let mut searched_embeddings: Vec<Vec<f64>> = Vec::new();
    for (variant, embedding) in search_variants.iter().zip(embeddings) {
        if searched_embeddings
            .iter()
            .any(|done| is_near_duplicate_embedding(done, &embedding, same_query))
        {
            skipped_variants.push(variant.clone());
            continue;
        }
        let points = match qdrant_query_points(
            state,
            embedding.clone(),
            candidate_limit,
            acl_prefilter.clone(),
            payload_fields,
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
    (dense_hits, result_count, skipped_variants, searched_embeddings.len())
}

/// Adds the units the words found to `dense_hits` (`lexical_hits`), or why they
/// could not be had to `variant_errors`; how many it added.
async fn add_lexical_hits(
    state: &AppContext,
    search_variants: &[String],
    word_units: Result<Vec<LexicalUnit>, String>,
    acl_prefilter: &Option<Value>,
    payload_fields: Option<&[&str]>,
    candidate_limit: usize,
    dense_hits: &mut Vec<Value>,
    variant_errors: &mut Vec<Value>,
) -> usize {
    let points = match word_units {
        Ok(units) => lexical_hits(state, &units, acl_prefilter.clone(), payload_fields, candidate_limit, dense_hits).await,
        Err(error) => Err(error),
    };
    match points {
        Ok(points) => {
            let lexical_count = points.len();
            dense_hits.extend(points);
            lexical_count
        }
        Err(error) => {
            variant_errors.push(json!({
                "variant": search_variants.join(" | "),
                "stage": "lexical",
                "error": error,
            }));
            0
        }
    }
}

/// `score_dense_hits` on a blocking thread: it resolves every hit against the
/// metadata SQLite.
async fn score_candidates(
    state: &AppContext,
    uid: u32,
    dense_hits: Vec<Value>,
    search_variants: &[String],
    dense_weight: f64,
    lexical_weight: f64,
    query_kind: &str,
    projections: &ProjectionCache,
    min_dense_score: f64,
) -> Result<Vec<Value>, String> {
    let state = state.clone();
    let projections = Arc::clone(projections);
    let query_kind = query_kind.to_string();
    let variants = search_variants.to_vec();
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
    .map_err(|error| format!("RAG scoring task failed: {error}"))
}

/// The units a file may give: `AI_INDEX_MAX_UNITS_PER_FILE`, and one more for
/// each of the profile's `needs_source_units` and `needs_original_file`.
fn max_units_per_file_of(query_profile: &Value) -> usize {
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
    max_units_per_file
}

/// How far below the best candidate one may score and still be kept: a hit
/// under this share of the best one's relevance is not what the question is
/// about. A question about Music.mp3 that matched it by name (a filename
/// boost) listed an Excel.xlsx that only shared a word or two as a source too
/// (Issue #23, github-issues-19-30-2026-12-04.md). Hits of a question that
/// matches nothing by name score close together and are all kept.
const RELATIVE_RELEVANCE_FLOOR: f64 = 0.6;

/// The candidates kept, best first: at most `max_units_per_file` units of a
/// file and `top_k` in all, none far below the best ([`RELATIVE_RELEVANCE_FLOOR`]).
/// Their context blocks, and their sources (one per `source_key`).
fn select_unit_contexts(candidates: &[Value], max_units_per_file: usize, top_k: usize) -> (Vec<String>, Vec<Value>) {
    let mut contexts = Vec::new();
    let mut sources = Vec::new();
    let mut per_file_counts: HashMap<String, usize> = HashMap::new();
    let mut seen_source_keys = HashSet::new();
    let floor = candidates
        .iter()
        .map(|source| value_f64(source.get("relevance"), 0.0))
        .fold(0.0_f64, f64::max)
        * RELATIVE_RELEVANCE_FLOOR;
    for source in candidates {
        let file_uuid = source.get("uuid").and_then(Value::as_str).unwrap_or("");
        if file_uuid.is_empty() {
            continue;
        }
        if value_f64(source.get("relevance"), 0.0) < floor {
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
    (contexts, sources)
}

/// The answer when there is nothing to search for. It is in this file with
/// `max_units_per_file_of` because both read `AI_INDEX_MAX_UNITS_PER_FILE`, and a
/// variable is read in one file (`each_variable_is_read_in_one_file`).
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

#[cfg(test)]
mod relevance_floor_tests {
    use super::*;

    #[test]
    fn a_hit_far_below_the_best_is_neither_a_source_nor_a_context() {
        let hit = |uuid: &str, relevance: f64| json!({"uuid": uuid, "source_key": format!("{uuid}:0"), "filename": uuid, "relevance": relevance});
        let candidates = vec![hit("music", 0.9), hit("music-2", 0.6), hit("excel", 0.4)];
        let (contexts, sources) = select_unit_contexts(&candidates, 2, 3);
        assert_eq!(contexts.len(), 2);
        let kept: Vec<&str> = sources.iter().filter_map(|source| source["uuid"].as_str()).collect();
        assert_eq!(kept, ["music", "music-2"]);
    }
}
