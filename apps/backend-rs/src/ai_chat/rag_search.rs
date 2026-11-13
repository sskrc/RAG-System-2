//! The chat's `search_rag` tool: the call's queries, the search
//! (`search::rag`), and what the model is told of the files it found.

use super::*;
use crate::search::rag::{
    build_query_profile, build_rag_review_targets, dedupe_strings, new_projection_cache,
    search_units, search_units_boolean,
};

/// Queries one `search_rag` call runs (security-review-2026-10-06.md SR-75).
/// Each one is its own run of embeddings, a Qdrant search of up to 600
/// points per variant, one after another on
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
    state: &ServerChat,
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
    // The words as asked: a person's name and face keys added as lines only
    // moved the vector away from them (PA-309, architecture-review-photo-ids-2026-10-18.md).
    let projections = new_projection_cache();
    let search_result = if queries.len() == 1 {
        let profile = build_query_profile(&queries[0], top_k);
        let mut result = search_units(
            &state.app,
            uid,
            &queries[0],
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
            &state.app,
            uid,
            &queries,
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
    result.sources = search_result.sources.iter().map(|source| as_app_file(state, source)).collect();
    result.source_count = Some(result.sources.len());
    result.raw = Some(json!({
        "query": if queries.len() == 1 { Some(queries[0].clone()) } else { None },
        "queries": queries,
        "dropped_queries": dropped_queries,
        "query_match": query_match,
        "stats": search_result.stats,
        "files": search_result.files,
        "sources": search_result.sources,
        "review_recommended": !review_targets.is_empty(),
        "review_targets": review_targets,
    }));
    Ok(result)
}

/// A hit as the chat's screen keeps the files an answer drew on: a file of the
/// app's, by the id its rows have everywhere (the inode's number) and its name,
/// with what the search said of it. A hit whose file is gone keeps no id, and
/// the screen keeps no file for it.
fn as_app_file(state: &ServerChat, source: &Value) -> Value {
    let mut row = source.clone();
    let Some(fields) = row.as_object_mut() else { return row };
    let name = fields.get("filename").and_then(Value::as_str).unwrap_or_default().to_string();
    if !name.is_empty() {
        fields.insert("name".to_string(), json!(name));
    }
    let uuid = fields.get("uuid").and_then(Value::as_str).unwrap_or_default().to_string();
    if let Some(inode) = (!uuid.is_empty()).then(|| state.app.metadata.get_inode_by_uuid(&uuid).ok().flatten()).flatten() {
        fields.insert("id".to_string(), json!(inode.id.to_string()));
    }
    row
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
