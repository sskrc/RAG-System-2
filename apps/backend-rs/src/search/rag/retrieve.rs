//! What finds the candidates: the query vectors, the lexical index, the
//! filter Qdrant is asked with, and the Qdrant query itself.

use super::*;

/// Embeds all query variants in one request, as AI-Router's `interactive`
/// (ahead of what the index is embedding). The search goes on without the
/// vectors when it cannot have them (the caller records why).
pub(super) async fn embed_queries(state: &AppContext, texts: &[String]) -> Result<Vec<Vec<f64>>, String> {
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
    let embeddings = crate::services::index_router::embed_queries(state, &inputs)
        .await
        .map_err(|failure| format!("embedding failed: {failure}"))?;
    if embeddings.len() != inputs.len() {
        return Err(format!(
            "embedding returned {} vectors for {} queries",
            embeddings.len(),
            inputs.len()
        ));
    }
    Ok(embeddings)
}

/// A unit the lexical index found: its file's uuid, its index and its type.
pub(super) type LexicalUnit = (String, i64, String);

/// The units whose words match `variants`, the best words first, from the
/// lexical index alone. It needs nothing of the vectors, so the search asks it
/// while they are being made.
pub(super) async fn lexical_units(
    state: &AppContext,
    variants: &[String],
    modalities: Option<&[&str]>,
    only_uuids: Option<&[String]>,
    limit: usize,
) -> Result<Vec<LexicalUnit>, String> {
    let system = state.system.clone();
    let (variants, modalities, only) = (variants.to_vec(), modalities.map(|modalities| modalities.iter().map(|modality| modality.to_string()).collect::<Vec<_>>()), only_uuids.map(<[String]>::to_vec));
    tokio::task::spawn_blocking(move || {
        let modalities: Option<Vec<&str>> = modalities.as_ref().map(|modalities| modalities.iter().map(String::as_str).collect());
        let mut seen: HashSet<LexicalUnit> = HashSet::new();
        let mut units = Vec::new();
        for variant in &variants {
            for unit in system.search_rag_lexical(variant, modalities.as_deref(), only.as_deref(), limit)? {
                if seen.insert(unit.clone()) {
                    units.push(unit);
                }
            }
        }
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(units)
    })
    .await
    .map_err(|error| format!("lexical search task failed: {error}"))?
    .map_err(|error| error.to_string())
}

/// `units` as points of the RAG collection (with no score, `0`), in their
/// order, at most `limit`, less the ones in `found` already: the unit itself
/// (its payload, and who may see it) comes from Qdrant by its point id.
pub(super) async fn lexical_hits(
    state: &AppContext,
    units: &[LexicalUnit],
    visibility: Option<Value>,
    payload_fields: Option<&[&str]>,
    limit: usize,
    found: &[Value],
) -> Result<Vec<Value>, String> {
    let taken: HashSet<&str> = found.iter().filter_map(|point| point.get("id").and_then(Value::as_str)).collect();
    let ids: Vec<String> = units
        .iter()
        .map(|(uuid, index, unit_type)| crate::common::qdrant::rag_point_id(uuid, *index, unit_type))
        .filter(|id| !taken.contains(id.as_str()))
        .take(limit)
        .collect();
    let mut points = state.qdrant.points_by_ids(state.qdrant.rag_collection(), &ids, visibility, payload_fields).await?;
    // Back in the order of the words' rank.
    let ranks: HashMap<&str, usize> = ids.iter().enumerate().map(|(rank, id)| (id.as_str(), rank)).collect();
    points.sort_by_key(|point| point.get("id").and_then(Value::as_str).and_then(|id| ranks.get(id)).copied().unwrap_or(usize::MAX));
    for point in &mut points {
        if let Some(object) = point.as_object_mut() {
            object.insert("score".to_string(), json!(0.0));
        }
    }
    Ok(points)
}

/// Whether two variants are the same dense query: from the text model's
/// `same_query` (`common::embedding_profile`).
pub(super) fn is_near_duplicate_embedding(a: &[f64], b: &[f64], same_query: f64) -> bool {
    embedding_profile::cosine(a, b).is_some_and(|cosine| cosine >= same_query)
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
pub(super) fn search_prefilter(
    state: &AppContext,
    uid: u32,
    modalities: Option<&[&str]>,
    only_uuids: Option<&[String]>,
) -> Option<Value> {
    let acl = (!state.is_admin_uid(uid)).then(|| crate::common::qdrant::acl_prefilter(uid));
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
pub(super) async fn qdrant_query_points(
    state: &AppContext,
    vector: Vec<f64>,
    limit: usize,
    filter: Option<Value>,
    payload_fields: Option<&[&str]>,
) -> Result<Vec<Value>, String> {
    state.qdrant.query_points(
        state.qdrant.rag_collection(),
        json!(vector),
        limit,
        filter,
        payload_fields,
    )
    .await
}
