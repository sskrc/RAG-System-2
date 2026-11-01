use super::*;

/// A failed edit as `dispatch_tool` hands it back. One made of the file's
/// content is a result that carries both texts (`ToolResult::error_for_model`
/// picks by the row); any other is the plain error, as before.
pub(super) fn edit_error_outcome(
    call: &ToolCall,
    step: usize,
    error: EditError,
) -> Result<ToolResult, ToolError> {
    if error.file_free.is_some() {
        Ok(error.result(&call.name, &call.id, step))
    } else {
        Err(error.message.into())
    }
}

#[derive(Debug, Clone)]
struct PhotoMediaFilters {
    query_terms: Vec<String>,
    /// Queries past `MAX_RAG_QUERIES` that were not searched
    /// (security-review-2026-10-06.md SR-86).
    dropped_queries: usize,
    query_match_all: bool,
    cameras: Vec<String>,
    camera_match_all: bool,
    places: Vec<String>,
    place_match_all: bool,
    people: Vec<String>,
    people_match_all: bool,
    date_from: Option<String>,
    date_to: Option<String>,
    media_type: Option<String>,
    dir_prefixes: Vec<String>,
    limit: usize,
}

fn match_of(all: bool) -> crate::stores::photo_store::Match {
    if all {
        crate::stores::photo_store::Match::All
    } else {
        crate::stores::photo_store::Match::Any
    }
}

impl PhotoMediaFilters {
    fn from_args(args: &Value) -> Self {
        let (mut query_terms, inferred_query_match_all) =
            boolean_text_list_from_keys(args, &["queries", "query", "q"]);
        // Each term is its own run of the three retrievers, one after another
        // on the single-slot embedding server, so the count is cut like
        // search_rag's (security-review-2026-10-06.md SR-86).
        let dropped_queries = query_terms.len().saturating_sub(MAX_RAG_QUERIES);
        query_terms.truncate(MAX_RAG_QUERIES);
        let (cameras, inferred_camera_match_all) =
            boolean_text_list_from_keys(args, &["camera", "cameras", "camera_model"]);
        let (places, inferred_place_match_all) =
            boolean_text_list_from_keys(args, &["place", "places", "location"]);
        let (people, inferred_people_match_all) =
            boolean_text_list_from_keys(args, &["person", "people", "person_name", "person_names"]);
        Self {
            query_terms,
            dropped_queries,
            query_match_all: explicit_match_mode(args, &["query_match"])
                .or(inferred_query_match_all)
                .unwrap_or(false),
            cameras,
            camera_match_all: explicit_match_mode(args, &["camera_match"])
                .or(inferred_camera_match_all)
                .unwrap_or(false),
            places,
            place_match_all: explicit_match_mode(args, &["place_match"])
                .or(inferred_place_match_all)
                .unwrap_or(false),
            people,
            people_match_all: explicit_match_mode(args, &["people_match", "person_match"])
                .or(inferred_people_match_all)
                .unwrap_or(false),
            date_from: optional_text_from_keys(args, &["date_from", "from"]),
            date_to: optional_text_from_keys(args, &["date_to", "to"]),
            media_type: optional_text_from_keys(args, &["media_type"]),
            dir_prefixes: text_list_from_keys(args, &["dir_prefix", "dir_prefixes"])
                .into_iter()
                .map(|path| normalize_virtual_path(&path))
                .filter(|path| !path.is_empty())
                .collect(),
            limit: as_usize(args.get("limit").or_else(|| args.get("max_results")), 20).clamp(1, 80),
        }
    }

    fn has_primary_photo_filter(&self) -> bool {
        !self.query_terms.is_empty()
            || !self.cameras.is_empty()
            || !self.places.is_empty()
            || !self.people.is_empty()
            || self.date_from.is_some()
            || self.date_to.is_some()
    }

    fn limit_i64(&self) -> i64 {
        self.limit as i64
    }

    /// The line telling the model which queries were left out, if any.
    fn dropped_queries_note(&self) -> Option<String> {
        (self.dropped_queries > 0).then(|| {
            format!(
                "注記: queries は 1 回に {MAX_RAG_QUERIES} 件までです。先頭の {MAX_RAG_QUERIES} 件だけを検索し、残りの {} 件は検索していません。",
                self.dropped_queries
            )
        })
    }

    fn describe(&self) -> Option<String> {
        let mut filters = Vec::new();
        if !self.query_terms.is_empty() {
            filters.push(format!(
                "semantic({})={}",
                match_label(self.query_match_all),
                self.query_terms.join(", ")
            ));
        }
        if !self.cameras.is_empty() {
            filters.push(format!(
                "camera({})={}",
                match_label(self.camera_match_all),
                self.cameras.join(", ")
            ));
        }
        if !self.places.is_empty() {
            filters.push(format!(
                "place({})={}",
                match_label(self.place_match_all),
                self.places.join(", ")
            ));
        }
        if self.date_from.is_some() || self.date_to.is_some() {
            filters.push(format!(
                "date={}..{}",
                self.date_from.as_deref().unwrap_or("*"),
                self.date_to.as_deref().unwrap_or("*")
            ));
        }
        if let Some(media_type) = &self.media_type {
            filters.push(format!("media_type={media_type}"));
        }
        if !self.dir_prefixes.is_empty() {
            filters.push(format!(
                "dir={}",
                self.dir_prefixes
                    .iter()
                    .take(4)
                    .cloned()
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        if filters.is_empty() {
            None
        } else {
            Some(format!("条件: {}", filters.join(" / ")))
        }
    }

    fn query_payload(&self, include_people: bool) -> Value {
        let mut payload = Map::new();
        if !self.query_terms.is_empty() {
            payload.insert("queries".to_string(), json!(self.query_terms));
            payload.insert(
                "query_match".to_string(),
                Value::String(match_label(self.query_match_all).to_string()),
            );
        }
        if !self.cameras.is_empty() {
            payload.insert("cameras".to_string(), json!(self.cameras));
            payload.insert(
                "camera_match".to_string(),
                Value::String(match_label(self.camera_match_all).to_string()),
            );
        }
        if !self.places.is_empty() {
            payload.insert("places".to_string(), json!(self.places));
            payload.insert(
                "place_match".to_string(),
                Value::String(match_label(self.place_match_all).to_string()),
            );
        }
        if include_people && !self.people.is_empty() {
            payload.insert("people".to_string(), json!(self.people));
            payload.insert(
                "person_match".to_string(),
                Value::String(match_label(self.people_match_all).to_string()),
            );
        }
        if let Some(date_from) = &self.date_from {
            payload.insert("date_from".to_string(), Value::String(date_from.clone()));
        }
        if let Some(date_to) = &self.date_to {
            payload.insert("date_to".to_string(), Value::String(date_to.clone()));
        }
        if let Some(media_type) = &self.media_type {
            payload.insert("media_type".to_string(), Value::String(media_type.clone()));
        }
        if !self.dir_prefixes.is_empty() {
            payload.insert("dir_prefixes".to_string(), json!(self.dir_prefixes));
        }
        payload.insert("limit".to_string(), json!(self.limit));
        Value::Object(payload)
    }
}

fn text_list_from_keys(args: &Value, keys: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    for key in keys {
        for value in parse_string_list(args.get(*key)) {
            if !out.contains(&value) {
                out.push(value);
            }
        }
    }
    out
}

fn explicit_match_mode(args: &Value, keys: &[&str]) -> Option<bool> {
    keys.iter().find_map(|key| {
        args.get(*key)
            .and_then(Value::as_str)
            .map(|value| matches!(value.trim().to_ascii_lowercase().as_str(), "all" | "and"))
    })
}

fn boolean_text_list_from_keys(args: &Value, keys: &[&str]) -> (Vec<String>, Option<bool>) {
    let mut out = Vec::new();
    let mut inferred_match_all = None;
    for key in keys {
        for value in parse_string_list(args.get(*key)) {
            let (parts, inferred) = split_boolean_search_text(&value);
            if inferred_match_all.is_none() {
                inferred_match_all = inferred;
            }
            for part in parts {
                if !out.contains(&part) {
                    out.push(part);
                }
            }
        }
    }
    (out, inferred_match_all)
}

fn split_boolean_search_text(value: &str) -> (Vec<String>, Option<bool>) {
    let or_delimiters = ["||", " or ", "または", "又は", "もしくは"];
    for delimiter in or_delimiters {
        if let Some(parts) = split_case_insensitive(value, delimiter, false) {
            return (parts, Some(false));
        }
    }
    if let Some(parts) = split_case_insensitive(value, "or", true) {
        return (parts, Some(false));
    }

    let and_delimiters = ["&&", " and ", "かつ", "且つ"];
    for delimiter in and_delimiters {
        if let Some(parts) = split_case_insensitive(value, delimiter, false) {
            return (parts, Some(true));
        }
    }
    if let Some(parts) = split_case_insensitive(value, "and", true) {
        return (parts, Some(true));
    }
    (vec![normalize_whitespace(value)], None)
}

fn split_case_insensitive(
    value: &str,
    delimiter: &str,
    require_non_ascii_neighbors: bool,
) -> Option<Vec<String>> {
    let lowered = value.to_ascii_lowercase();
    let delimiter = delimiter.to_ascii_lowercase();
    let positions = lowered
        .match_indices(&delimiter)
        .filter_map(|(index, _)| {
            if !require_non_ascii_neighbors {
                return Some(index);
            }
            let before = value[..index].chars().next_back();
            let after = value[index + delimiter.len()..].chars().next();
            matches!((before, after), (Some(left), Some(right)) if !left.is_ascii() && !right.is_ascii())
                .then_some(index)
        })
        .collect::<Vec<_>>();
    if positions.is_empty() {
        return None;
    }
    let mut parts = Vec::new();
    let mut start = 0;
    for index in positions {
        let part = normalize_whitespace(&value[start..index]);
        if !part.is_empty() {
            parts.push(part);
        }
        start = index + delimiter.len();
    }
    let part = normalize_whitespace(&value[start..]);
    if !part.is_empty() {
        parts.push(part);
    }
    (parts.len() >= 2).then_some(parts)
}

fn optional_text_from_keys(args: &Value, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|key| field_str(args, key).map(|value| value.to_string()))
}

fn match_label(match_all: bool) -> &'static str {
    if match_all {
        "all"
    } else {
        "any"
    }
}

fn media_detail_suffix(
    captured_at: Option<&str>,
    camera: Option<&str>,
    place: Option<&str>,
    face_count: Option<i64>,
    iso: Option<&str>,
    f_number: Option<&str>,
    exposure_time: Option<&str>,
    focal_length: Option<&str>,
) -> String {
    let mut details = Vec::new();
    if let Some(value) = captured_at.filter(|value| !value.trim().is_empty()) {
        details.push(format!("撮影={value}"));
    }
    if let Some(value) = camera.filter(|value| !value.trim().is_empty()) {
        details.push(format!("カメラ={value}"));
    }
    if let Some(value) = place.filter(|value| !value.trim().is_empty()) {
        details.push(format!("場所={value}"));
    }
    if let Some(value) = face_count.filter(|value| *value > 0) {
        details.push(format!("顔={value}"));
    }
    if let Some(value) = iso.filter(|value| !value.trim().is_empty()) {
        details.push(format!("ISO={value}"));
    }
    if let Some(value) = f_number.filter(|value| !value.trim().is_empty()) {
        details.push(format!("F値={value}"));
    }
    if let Some(value) = exposure_time.filter(|value| !value.trim().is_empty()) {
        details.push(format!("露光={value}"));
    }
    if let Some(value) = focal_length.filter(|value| !value.trim().is_empty()) {
        details.push(format!("焦点距離={value}"));
    }
    if details.is_empty() {
        String::new()
    } else {
        format!(" ({})", details.join(" / "))
    }
}

#[derive(Debug, Default)]
struct ResolvedPhotoPeople {
    people: Vec<Value>,
    /// `MediaFilter::person_groups`: one group per name with `all`, else one
    /// group of every match.
    person_groups: Vec<Vec<i64>>,
    unresolved_terms: Vec<String>,
}

/// Resolve `requested` names among the people `uid` can see, by the rule the
/// gallery's search names people with
/// (architecture-review-person-names-2026-10-18.md): other users' named
/// people (and their faces and cluster keys) used to come back in the result
/// and its raw meta (PA-18).
fn resolve_photo_people(
    state: &ServerChat,
    uid: u32,
    requested: &[String],
    match_all: bool,
) -> ResolvedPhotoPeople {
    let mut resolved = ResolvedPhotoPeople::default();
    let mut seen_people = HashSet::new();
    let mut any_of: Vec<i64> = Vec::new();

    for requested_name in requested {
        if requested_name.trim().is_empty() {
            continue;
        }
        let matches = crate::services::photo_visibility::people_named(&state.app, requested_name, uid);
        if matches.is_empty() {
            resolved.unresolved_terms.push(requested_name.clone());
            continue;
        }
        let mut group = matches.iter().map(|person| person.id).collect::<Vec<_>>();
        group.sort_unstable();
        group.dedup();
        if match_all {
            resolved.person_groups.push(group);
        } else {
            any_of.extend(group);
        }
        for person in &matches {
            if seen_people.insert(person.id) {
                resolved.people.push(build_person_value(person));
            }
        }
    }

    // `any`: one group, so any of the matches will do.
    any_of.sort_unstable();
    any_of.dedup();
    if !any_of.is_empty() {
        resolved.person_groups.push(any_of);
    }
    resolved
}

fn empty_photo_search_result(
    call_id: &str,
    step: usize,
    filters: &PhotoMediaFilters,
    resolved_people: Vec<Value>,
    unresolved_people: &[String],
    semantic_candidate_count: usize,
) -> ToolResult {
    let mut lines = vec!["統合写真検索結果:".to_string()];
    if let Some(line) = filters.describe() {
        lines.push(line);
    }
    let resolved_names = resolved_people
        .iter()
        .filter_map(|person| person.get("display_name").and_then(Value::as_str))
        .take(8)
        .collect::<Vec<_>>();
    if !resolved_names.is_empty() {
        lines.push(format!(
            "解決した人物({}): {}",
            match_label(filters.people_match_all),
            resolved_names.join(", ")
        ));
    }
    if !unresolved_people.is_empty() {
        lines.push(format!("未解決の人物名: {}", unresolved_people.join(", ")));
    }
    lines.push("件数: 0".to_string());
    lines.extend(filters.dropped_queries_note());
    let mut result = ToolResult::ok("photo_search", call_id, step, lines.join("\n"));
    result.source_count = Some(0);
    result.raw = Some(json!({
        "meta": {
            "operation": "photo_search",
            "query": filters.query_payload(true),
            "result_count": 0,
            "assets": [],
            "resolved_people": resolved_people,
            "unresolved_people": unresolved_people,
            "semantic_candidate_count": semantic_candidate_count,
        }
    }));
    result
}

/// Run the unified photo search once per `query` term and merge.
///
/// `queries` with `any` is a union ordered by fused rank; with `all` it is an
/// intersection. A single term — the common case — is one call.
async fn unified_photo_records(
    state: &ServerChat,
    uid: u32,
    filters: &PhotoMediaFilters,
    resolved: &ResolvedPhotoPeople,
) -> Result<(Vec<crate::stores::photo_store::PhotoAsset>, usize), String> {
    use crate::search::photos::{filtered_newest_first, ranked_assets, SearchPhotosRequest, SearchScope};

    let scope = SearchScope::owner(&state.app, uid);
    let build = |query: Option<String>| SearchPhotosRequest {
        query,
        filter: crate::stores::photo_store::MediaFilter {
            media_type: filters.media_type.clone(),
            cameras: filters.cameras.clone(),
            camera_match: match_of(filters.camera_match_all),
            places: filters.places.clone(),
            place_match: match_of(filters.place_match_all),
            date_from: filters.date_from.clone(),
            date_to: filters.date_to.clone(),
            dir_prefixes: filters.dir_prefixes.clone(),
            person_groups: resolved.person_groups.clone(),
            ..Default::default()
        },
        limit: Some(filters.limit_i64()),
        offset: Some(0),
    };

    if filters.query_terms.is_empty() {
        // People, places, cameras or dates alone — what the prompt tells the
        // model to send for "佐藤さんの写真". The gallery's path for that, not
        // the retrievers, which have nothing to rank by (PA-19).
        let (assets, _, _) =
            filtered_newest_first(&state.app, &scope, &build(None), filters.limit_i64(), 0)
                .map_err(|error| error.to_string())?;
        return Ok((assets, 0));
    }

    let mut per_term: Vec<Vec<crate::stores::photo_store::PhotoAsset>> = Vec::new();
    for term in &filters.query_terms {
        let (rows, _) = ranked_assets(&state.app, &scope, &build(Some(term.clone())))
            .await
            .map_err(|error| error.to_string())?;
        per_term.push(rows.into_iter().map(|row| row.asset).collect());
    }
    let candidate_count: usize = per_term.iter().map(Vec::len).sum();

    let mut by_ino: HashMap<i64, crate::stores::photo_store::PhotoAsset> = HashMap::new();
    let mut rankings: Vec<Vec<i64>> = Vec::new();
    for rows in per_term {
        let mut ids = Vec::with_capacity(rows.len());
        for asset in rows {
            ids.push(asset.id);
            by_ino.entry(asset.id).or_insert(asset);
        }
        rankings.push(ids);
    }
    let fused = crate::common::rank_fusion::fuse(
        &rankings
            .iter()
            .map(|ids| crate::common::rank_fusion::Ranking {
                name: "query",
                weight: 1.0,
                ids,
            })
            .collect::<Vec<_>>(),
    );
    let required = if filters.query_match_all {
        rankings.len()
    } else {
        1
    };
    let records = fused
        .into_iter()
        .filter(|row| {
            rankings
                .iter()
                .filter(|ids| ids.contains(&row.id))
                .count()
                >= required
        })
        .filter_map(|row| by_ino.remove(&row.id))
        .take(filters.limit)
        .collect();
    Ok((records, candidate_count))
}

pub(super) async fn photo_search_impl(
    state: &ServerChat,
    uid: u32,
    args: &Value,
    call_id: &str,
    step: usize,
) -> Result<ToolResult, String> {
    let filters = PhotoMediaFilters::from_args(args);
    if !filters.has_primary_photo_filter() {
        return Err(
            "photo_search には query/queries, camera/cameras, person/people, place/places, date_from/date_to のいずれかが必要です"
                .to_string(),
        );
    }

    let resolved = resolve_photo_people(state, uid, &filters.people, filters.people_match_all);
    let people_cannot_match = !filters.people.is_empty()
        && (resolved.person_groups.is_empty()
            || filters.people_match_all && !resolved.unresolved_terms.is_empty());
    if people_cannot_match {
        return Ok(empty_photo_search_result(
            call_id,
            step,
            &filters,
            resolved.people,
            &resolved.unresolved_terms,
            0,
        ));
    }

    // One retrieval path for the chat tool and the gallery: the image vector,
    // the caption/OCR vectors and the lexical index, fused by rank, then the
    // metadata and person filters as SQL. The tool used to build its own
    // candidate set out of the RAG hits alone, which is why a photo findable
    // in the gallery could be invisible to the assistant.
    let (records, semantic_candidate_count) =
        unified_photo_records(state, uid, &filters, &resolved).await?;
    if !filters.query_terms.is_empty() && records.is_empty() {
        return Ok(empty_photo_search_result(
            call_id,
            step,
            &filters,
            resolved.people,
            &resolved.unresolved_terms,
            semantic_candidate_count,
        ));
    }

    let mut lines = vec!["統合写真検索結果:".to_string()];
    if let Some(line) = filters.describe() {
        lines.push(line);
    }
    let resolved_names = resolved
        .people
        .iter()
        .filter_map(|person| person.get("display_name").and_then(Value::as_str))
        .take(8)
        .collect::<Vec<_>>();
    if !resolved_names.is_empty() {
        lines.push(format!(
            "解決した人物({}): {}",
            if filters.people_match_all {
                "all"
            } else {
                "any"
            },
            resolved_names.join(", ")
        ));
    }
    if !resolved.unresolved_terms.is_empty() {
        lines.push(format!(
            "未解決の人物名: {}",
            resolved.unresolved_terms.join(", ")
        ));
    }
    let mut result = ToolResult::ok("photo_search", call_id, step, String::new());
    let mut visible_assets = Vec::new();
    for asset in records {
        let inode_visible = state
            .app.metadata
            .get_inode(asset.ino)
            .ok()
            .flatten()
            .map(|inode| check_visible(&state.app, &inode, uid))
            .unwrap_or(false);
        if !inode_visible {
            continue;
        }
        // Fused rank, not a retriever score: the three retrievers' numbers
        // are not comparable, so position is all that survives the merge.
        // Expressed as a descending 1.0..0 so the chat UI's sort still works.
        let relevance = 1.0 - (visible_assets.len() as f64 / (filters.limit.max(1) as f64 * 2.0));
        let matched_queries = json!(filters.query_terms);
        visible_assets.push(serde_json::to_value(&asset).unwrap_or_else(|_| json!({})));
        lines.push(format!(
            "{}. {}{}",
            visible_assets.len(),
            asset.virtual_path,
            media_detail_suffix(
                asset.captured_at.as_deref(),
                asset.camera_model.as_deref(),
                asset.place_label.as_deref(),
                Some(asset.face_count),
                asset.iso.as_deref(),
                asset.f_number.as_deref(),
                asset.exposure_time.as_deref(),
                asset.focal_length.as_deref(),
            )
        ));
        result.sources.push(json!({
            "source_key": format!("{}:photo_asset", asset.virtual_path),
            "filename": asset.filename,
            "uuid": asset.file_uuid,
            "path": asset.virtual_path,
            "unit_index": Value::Null,
            "unit_type": "photo_asset",
            "search_role": "photo_search",
            "display_role_ja": "写真検索",
            "score": relevance,
            "relevance": relevance,
            "match_reason": if filters.query_terms.is_empty() { "metadata/person filters" } else { "image vector + caption/OCR + lexical, fused; then metadata/person filters" },
            "matched_queries": matched_queries,
        }));
    }
    let insert_at = 1
        + usize::from(filters.describe().is_some())
        + usize::from(!resolved_names.is_empty())
        + usize::from(!resolved.unresolved_terms.is_empty());
    lines.insert(insert_at, format!("件数: {}", visible_assets.len()));
    lines.extend(filters.dropped_queries_note());
    result.content = lines.join("\n");
    result.source_count = Some(result.sources.len());
    result.raw = Some(json!({
        "meta": {
            "operation": "photo_search",
            "query": filters.query_payload(true),
            "result_count": visible_assets.len(),
            "assets": visible_assets,
            "resolved_people": resolved.people,
            "unresolved_people": resolved.unresolved_terms,
            "semantic_candidate_count": semantic_candidate_count,
        }
    }));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PA-18: the chat's person lookup (photo_search's people) sees only the
    /// people the user can see, like the Web. Before, bob's 田中花子 came
    /// back to alice by a partial name.
    #[tokio::test]
    async fn the_chat_only_names_people_the_user_can_see() {
        use crate::api::test_support::{seed_photo_asset, test_chat};
        let state = test_chat();
        seed_photo_asset(&state.app, 10, "mine.jpg", "image", None);
        seed_photo_asset(&state.app, 11, "theirs.jpg", "image", None);
        let mut theirs = (*state.app.metadata.get_inode(11).unwrap().unwrap()).clone();
        theirs.owner_uid = 2000;
        theirs.mode = 0o600;
        state.app.metadata.save_inode(Arc::new(theirs)).unwrap();
        let mine = state.app.photo_store.seed_face_for_tests(10, "face_mine");
        let theirs = state.app.photo_store.seed_face_for_tests(11, "face_theirs");
        let taro = state
            .app.photo_store
            .create_person("田中太郎".to_string(), Vec::new(), vec![mine])
            .unwrap();
        state
            .app.photo_store
            .create_person("田中花子".to_string(), Vec::new(), vec![theirs])
            .unwrap();

        let resolved = resolve_photo_people(&state, 1000, &["田".to_string()], false);
        assert_eq!(resolved.person_groups, vec![vec![taro.id]]);
        let resolved = resolve_photo_people(&state, 1000, &["田中花子".to_string()], false);
        assert!(resolved.person_groups.is_empty());
        assert_eq!(resolved.unresolved_terms, vec!["田中花子".to_string()]);
    }

    /// PA-19 / PA-20: people alone (no words) reach the SQL filter, and
    /// `people_match=all` keeps the person filter. Before, the first came
    /// back with 0 photos and the second with no person filter at all.
    #[tokio::test]
    async fn people_without_words_are_found_and_all_means_every_one() {
        use crate::api::test_support::{seed_photo_asset, test_chat};
        let state = test_chat();
        seed_photo_asset(&state.app, 10, "sato.jpg", "image", None);
        seed_photo_asset(&state.app, 11, "suzuki.jpg", "image", None);
        seed_photo_asset(&state.app, 12, "both.jpg", "image", None);
        seed_photo_asset(&state.app, 13, "nobody.jpg", "image", None);
        let sato = state.app.photo_store.seed_face_for_tests(10, "face_sato");
        state.app.photo_store.seed_face_for_tests(12, "face_sato");
        let suzuki = state.app.photo_store.seed_face_for_tests(11, "face_suzuki");
        state.app.photo_store.seed_face_for_tests(12, "face_suzuki");
        state
            .app.photo_store
            .create_person("佐藤".to_string(), Vec::new(), vec![sato])
            .unwrap();
        state
            .app.photo_store
            .create_person("鈴木".to_string(), Vec::new(), vec![suzuki])
            .unwrap();

        let found = |args: Value| {
            let state = state.clone();
            async move {
                let result = photo_search_impl(&state, 1000, &args, "call", 0).await.unwrap();
                let mut paths: Vec<String> = result
                    .sources
                    .iter()
                    .filter_map(|source| source.get("path").and_then(Value::as_str))
                    .map(str::to_string)
                    .collect();
                paths.sort();
                paths
            }
        };
        assert_eq!(found(json!({ "people": ["佐藤"] })).await, vec!["/both.jpg", "/sato.jpg"]);
        assert_eq!(
            found(json!({ "people": ["佐藤", "鈴木"], "people_match": "any" })).await,
            vec!["/both.jpg", "/sato.jpg", "/suzuki.jpg"]
        );
        assert_eq!(
            found(json!({ "people": ["佐藤", "鈴木"], "people_match": "all" })).await,
            vec!["/both.jpg"]
        );
    }

    #[test]
    fn photo_media_filters_read_the_camera_aliases() {
        let with_camera = PhotoMediaFilters::from_args(&json!({
            "query": "夕焼けの写真",
            "camera_model": "iPhone",
        }));
        assert_eq!(with_camera.cameras, vec!["iPhone"]);
    }

    #[test]
    fn photo_media_filters_support_unified_photo_search_facets() {
        let place_only = PhotoMediaFilters::from_args(&json!({
            "place": "Tokyo",
        }));
        assert!(place_only.people.is_empty());
        assert!(place_only.has_primary_photo_filter());

        let people = PhotoMediaFilters::from_args(&json!({
            "people": ["佐藤", "鈴木"],
            "people_match": "all",
            "queries": ["船の前", "ピース"],
            "query_match": "all",
            "cameras": ["nubia Z80 Ultra", "iPhone 16 Pro"],
            "camera_match": "any",
            "places": ["千葉県", "神奈川県"],
            "place_match": "any",
        }));
        assert_eq!(people.people, vec!["佐藤", "鈴木"]);
        assert!(people.people_match_all);
        assert!(people.query_match_all);
        assert!(!people.camera_match_all);
        assert!(!people.place_match_all);
        assert_eq!(people.query_terms, vec!["船の前", "ピース"]);
    }

    #[test]
    fn photo_media_filters_parse_natural_boolean_operators() {
        let filters = PhotoMediaFilters::from_args(&json!({
            "place": "千葉県or神奈川県",
            "camera": "nubia Z80 Ultra or iPhone 16 Pro",
            "person": "佐藤and鈴木",
            "query": "船の前 and ピースしている",
        }));
        assert_eq!(filters.places, vec!["千葉県", "神奈川県"]);
        assert!(!filters.place_match_all);
        assert_eq!(filters.cameras, vec!["nubia Z80 Ultra", "iPhone 16 Pro"]);
        assert!(!filters.camera_match_all);
        assert_eq!(filters.people, vec!["佐藤", "鈴木"]);
        assert!(filters.people_match_all);
        assert_eq!(filters.query_terms, vec!["船の前", "ピースしている"]);
        assert!(filters.query_match_all);
    }

    /// security-review-2026-10-06.md SR-86: one photo_search runs at most
    /// `MAX_RAG_QUERIES` searches (as search_rag does), and the result says
    /// how many were left out.
    #[test]
    fn a_photo_search_runs_a_bounded_number_of_queries() {
        let many = (0..50).map(|index| format!("query {index}")).collect::<Vec<_>>();
        let filters = PhotoMediaFilters::from_args(&json!({"queries": many}));
        assert_eq!(filters.query_terms.len(), MAX_RAG_QUERIES);
        assert_eq!(filters.query_terms[0], "query 0");
        assert_eq!(filters.dropped_queries, 50 - MAX_RAG_QUERIES);
        let result = empty_photo_search_result("call-1", 1, &filters, Vec::new(), &[], 0);
        assert!(
            result.content.contains(&format!("残りの {} 件は検索していません", 50 - MAX_RAG_QUERIES)),
            "{}",
            result.content
        );

        // Duplicates are folded before the cut, so they do not use it up.
        let repeated = PhotoMediaFilters::from_args(&json!({"queries": ["a", "a", "a", "b"]}));
        assert_eq!(repeated.query_terms, vec!["a", "b"]);
        assert_eq!(repeated.dropped_queries, 0);
        let result = empty_photo_search_result("call-1", 1, &repeated, Vec::new(), &[], 0);
        assert!(!result.content.contains("注記"), "{}", result.content);
    }

    #[test]
    fn empty_photo_search_result_does_not_emit_sources() {
        let filters = PhotoMediaFilters::from_args(&json!({
            "person": "Nobody",
        }));
        let result =
            empty_photo_search_result("call-1", 1, &filters, Vec::new(), &["Nobody".into()], 0);
        assert!(result.sources.is_empty());
        assert_eq!(result.source_count, Some(0));
        assert!(result.content.contains("件数: 0"));
    }
}

