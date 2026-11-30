//! The photo search's way into the RAG search: the modalities it may ask
//! for, the files it gets back, and the profile bounded for it.

use super::*;

/// The `modality` payload values a photo search may return. Without this the
/// photo path pays for every document hit Qdrant ranks above a photo and then
/// throws it away in Rust.
pub const PHOTO_MODALITIES: &[&str] = &["image", "video"];

/// The RAG modalities a photo search's `media_type` narrows to.
///
/// The gallery's filter bar offers "photos only" / "videos only"; applied as
/// SQL after fusion alone, a video-only search would spend its 300 candidates
/// on stills and hand back whatever few videos survived.
pub fn photo_modalities_for(media_type: Option<&str>) -> &'static [&'static str] {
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
pub async fn rag_search_photo_scored_uuids(
    state: &AppContext,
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
pub async fn rag_search_photo_files(
    state: &AppContext,
    uid: u32,
    queries: &[String],
    query_match_all: bool,
    max_files: usize,
    modalities: &'static [&'static str],
    only_uuids: Option<&[String]>,
) -> Result<Vec<Value>, String> {
    // The queries as typed. Who is in the photo is the SQL person filter's
    // question, asked after fusion: no unit carries a person's name or face
    // key, so lines of them only moved the vector away from the words
    // (PA-309).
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
pub(super) const PHOTO_PAYLOAD_FIELDS: &[&str] = &[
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
pub(super) fn photo_query_profile(query: &str, top_k: usize) -> Value {
    let mut profile = build_query_profile(query, top_k);
    if let Some(obj) = profile.as_object_mut() {
        obj.insert("candidate_limit".to_string(), json!(top_k.saturating_mul(2)));
        obj.insert("payload_fields".to_string(), json!(PHOTO_PAYLOAD_FIELDS));
        // The photo search has its own lexical retriever (the photos' words,
        // `photo_search_fts`): the units' words would be a second one, and
        // fuse as such.
        obj.insert("lexical".to_string(), json!(false));
    }
    profile
}
