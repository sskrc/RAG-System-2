//! The chat's `search_rag` tool: the call's queries, the search
//! (`search::rag`), and what the model is told of the files it found.

use super::*;
use crate::services::access::check_visible;
use crate::services::context::AppContext;
use crate::stores::task_kind::TaskKind;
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
    let had_variant_errors = search_result
        .stats
        .get("variant_errors")
        .and_then(Value::as_array)
        .is_some_and(|items| !items.is_empty());
    if search_result.contexts.is_empty() {
        if had_variant_errors {
            content_parts.push(
                "RAG検索の実行中に埋め込み生成または検索バックエンドでエラーがあり、関連する根拠を取得できませんでした。raw.stats.variant_errors を確認してください。"
                    .to_string(),
            );
        } else {
            content_parts.push("RAG検索で関連する根拠は見つかりませんでした。".to_string());
        }
    } else {
        if had_variant_errors {
            content_parts.push("注記: 検索の一部がエラーで終わりました。下の結果に、当たるはずのものが抜けていることがあります。".to_string());
        }
        content_parts.push(search_result.contexts.join("\n\n"));
    }
    let pending = pending_index(state, uid).await;
    if !pending.is_empty() {
        content_parts.push(format!(
            "注記: 次のファイルは索引を作っている途中で、この検索には出ません (最近のもの)。探しているものがここにありそうなら、search_files や read_file で直接確かめてください。索引の途中のものを「無い」と答えないでください。\n{}",
            pending.iter().map(|path| format!("- {path}")).collect::<Vec<_>>().join("\n")
        ));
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
        "pending_index": pending,
        "files": search_result.files,
        "sources": search_result.sources,
        "review_recommended": !review_targets.is_empty(),
        "review_targets": review_targets,
    }));
    Ok(result)
}

/// How many files still being indexed a search names, and how many of the
/// queue's newest tasks it looks through for them.
const PENDING_SHOWN: usize = 5;
const PENDING_LOOKED_AT: usize = 200;

/// The paths of the newest files whose index is being made and that `uid`
/// sees. A search leaves these out without a word (`resolve_current_projection`),
/// and a question about a file uploaded a minute ago was answered with "there
/// is no such document" (feature-gaps-2026-12-28.md). A file someone else keeps
/// is not named, nor counted.
fn pending_index_paths(app: &AppContext, uid: u32) -> Vec<String> {
    let prefix = TaskKind::RagIndex.file_task_id("");
    let ids = app.task_queue.newest_active_ids(TaskKind::RagIndex, PENDING_LOOKED_AT).unwrap_or_default();
    ids.iter()
        .filter_map(|id| id.strip_prefix(prefix.as_str()))
        .filter_map(|uuid| app.metadata.get_inode_by_uuid(uuid).ok().flatten())
        .filter(|inode| check_visible(app, inode, uid) && !app.system.rag_index_is_current(inode))
        .filter_map(|inode| app.metadata.full_path(inode.id).ok())
        .take(PENDING_SHOWN)
        .collect()
}

/// [`pending_index_paths`], which reads the database, on a blocking thread.
async fn pending_index(state: &ServerChat, uid: u32) -> Vec<String> {
    let app = state.app.clone();
    tokio::task::spawn_blocking(move || pending_index_paths(&app, uid)).await.unwrap_or_default()
}

/// How much of a hit's text its row keeps (`summary`, `excerpt`): what the
/// model is shown of a source's summary too (the chat's `SOURCE_SUMMARY_LIMIT`).
const SOURCE_EXCERPT_CHARS: usize = 240;

/// A hit's whole text. The model reads it in the result's content and the
/// chat never shows it of a source, so the row the answer keeps, sends and
/// stores is without it: with it, an answer's sources were a median 9 KB and
/// up to 40 KB, against 5 KB of six answers' words (chat-answer-sources-2026-11-24.md).
const SOURCE_BODY_KEYS: [&str; 3] = ["source_text", "display_text", "search_text"];

/// A hit as the chat's screen keeps what an answer rests on: a file of the
/// app's, by the id its rows have everywhere (the inode's number) and its name,
/// the folder it is in (`place`), the part of it the hit is (`label`) and a
/// short passage (`excerpt`). A hit whose file is gone keeps no id, and the
/// screen keeps no file for it. `uuid` and `source_key` stay: a share lets its
/// visitor open the files of the conversation's sources by the one, and the
/// turn tells hits apart by the other.
fn as_app_file(state: &ServerChat, source: &Value) -> Value {
    let mut row = source.clone();
    let Some(fields) = row.as_object_mut() else { return row };
    for key in SOURCE_BODY_KEYS {
        fields.remove(key);
    }
    fields.retain(|_, value| !value.is_null());
    let text = |fields: &serde_json::Map<String, Value>, key: &str| fields.get(key).and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
    let summary = normalize_whitespace(&text(fields, "summary"));
    if summary.is_empty() {
        fields.remove("summary");
    } else {
        let kept: String = summary.chars().take(SOURCE_EXCERPT_CHARS).collect();
        let excerpt = if kept.chars().count() < summary.chars().count() { format!("{kept}…") } else { kept.clone() };
        fields.insert("summary".to_string(), json!(kept));
        fields.insert("excerpt".to_string(), json!(excerpt));
    }
    let label = text(fields, "display_role_ja");
    if !label.is_empty() {
        fields.insert("label".to_string(), json!(label));
    }
    let name = text(fields, "filename");
    if !name.is_empty() {
        fields.insert("name".to_string(), json!(name));
    }
    let path = text(fields, "path");
    if let Some((folder, _)) = path.rsplit_once('/') {
        fields.insert("place".to_string(), json!(if folder.is_empty() { "/" } else { folder }));
    }
    if let Some(at) = place_in_file(fields) {
        fields.insert("at".to_string(), json!(at));
    }
    let uuid = text(fields, "uuid");
    if let Some(inode) = (!uuid.is_empty()).then(|| state.app.metadata.get_inode_by_uuid(&uuid).ok().flatten()).flatten() {
        fields.insert("id".to_string(), json!(inode.id.to_string()));
    }
    row
}

/// Where in its file a hit is, as the screen says it beside the hit (`at`):
/// its pages, its lines, or the stretch of the recording. The fields stay in
/// the row too, for the app's viewer to open the file there.
fn place_in_file(fields: &serde_json::Map<String, Value>) -> Option<String> {
    let number = |key: &str| fields.get(key).and_then(Value::as_u64);
    let seconds = |key: &str| fields.get(key).and_then(Value::as_f64).filter(|value| value.is_finite() && *value >= 0.0);
    let range = |start: u64, end: Option<u64>, unit: &str| match end.filter(|end| *end > start) {
        Some(end) => format!("{start}〜{end} {unit}"),
        None => format!("{start} {unit}"),
    };
    if let Some(start) = number("page_start") {
        return Some(range(start, number("page_end"), "ページ"));
    }
    if let Some(start) = number("line_start") {
        return Some(range(start, number("line_end"), "行目"));
    }
    let start = seconds("start_seconds")?;
    let clock = |seconds: f64| {
        let whole = seconds as u64;
        let (hours, minutes, rest) = (whole / 3600, whole / 60 % 60, whole % 60);
        if hours > 0 { format!("{hours}:{minutes:02}:{rest:02}") } else { format!("{minutes}:{rest:02}") }
    };
    Some(match seconds("end_seconds").filter(|end| *end as u64 > start as u64) {
        Some(end) => format!("{}〜{}", clock(start), clock(end)),
        None => clock(start),
    })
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
mod source_row_tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_chat};

    /// A hit keeps what the screen draws and what the turn and a share tell it
    /// by, and not its whole text (chat-answer-sources-2026-11-24.md).
    #[test]
    fn a_hit_keeps_what_is_drawn_and_not_its_whole_text() {
        let state = test_chat();
        state.app.metadata.save_inode(Arc::new(make_inode(200, ROOT_INODE, "議事録.txt", FileKind::File, 1000))).unwrap();
        let body = "会議の 決定事項".repeat(2000);
        let hit = |uuid: &str| json!({
            "source_key": format!("{uuid}:3:text_chunk"), "filename": "議事録.txt", "uuid": uuid, "path": "/docs/2026/議事録.txt",
            "unit_index": 3, "unit_type": "text_chunk", "display_role_ja": "本文", "caption_model": null,
            "source_text": body, "display_text": body, "search_text": body, "summary": format!("  {}  ", &body[..1000]), "relevance": 0.8,
        });

        let row = as_app_file(&state, &hit("uuid-200"));
        for key in SOURCE_BODY_KEYS {
            assert!(row.get(key).is_none(), "{key}: {row}");
        }
        assert!(row.get("caption_model").is_none(), "nothing null: {row}");
        assert_eq!((row["id"].as_str(), row["name"].as_str(), row["place"].as_str(), row["label"].as_str()), (Some("200"), Some("議事録.txt"), Some("/docs/2026"), Some("本文")));
        assert_eq!((row["uuid"].as_str(), row["source_key"].as_str(), row["unit_index"].as_u64()), (Some("uuid-200"), Some("uuid-200:3:text_chunk"), Some(3)));
        assert_eq!(row["summary"].as_str().unwrap().chars().count(), SOURCE_EXCERPT_CHARS);
        let excerpt = row["excerpt"].as_str().unwrap();
        assert!(excerpt.starts_with("会議の 決定事項") && excerpt.ends_with('…') && excerpt.chars().count() == SOURCE_EXCERPT_CHARS + 1, "{excerpt}");
        assert!(row.to_string().len() < 2_000, "{} bytes", row.to_string().len());

        let gone = as_app_file(&state, &hit("uuid-999"));
        assert!(gone.get("id").is_none(), "a file that is gone is no file to open: {gone}");
        let top = as_app_file(&state, &json!({"filename": "a.txt", "path": "/a.txt", "summary": "短い"}));
        assert_eq!((top["place"].as_str(), top["excerpt"].as_str()), (Some("/"), Some("短い")));
    }

    /// feature-gaps-2026-12-28.md: a search names the files still being
    /// indexed, the newest first, and only those its user sees.
    #[tokio::test]
    async fn a_search_names_the_files_still_being_indexed_that_its_user_sees() {
        use crate::common::inode::FileKind;
        let state = test_chat();
        for (ino, name, owner) in [(301u64, "old.txt", 20_001u32), (302, "new.txt", 20_001), (303, "others.txt", 20_002)] {
            let mut inode = make_inode(ino, 1, name, FileKind::File, owner);
            inode.mode = 0o600;
            state.app.metadata.save_inode(Arc::new(inode.clone())).unwrap();
            state.app.metadata.link_child(1, name, ino).unwrap();
            let task = crate::workers::rag_event_worker::rag_index_task(&state.app.metadata, &inode, false).unwrap();
            state.app.task_queue.enqueue(&task).await.unwrap();
        }
        let mut named = pending_index(&state, 20_001).await;
        named.sort();
        assert_eq!(named, ["/new.txt", "/old.txt"], "not the other user's");
        assert!(pending_index(&state, 20_003).await.is_empty());
    }

    /// A hit says where in its file it is, in words beside it (`at`), and
    /// keeps the fields the app's viewer opens the file there by.
    #[test]
    fn a_hit_says_where_in_its_file_it_is() {
        let state = test_chat();
        let at = |fields: Value| {
            let mut row = json!({"filename": "a", "path": "/a"});
            row.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
            as_app_file(&state, &row)
        };
        assert_eq!(at(json!({"page_start": 3, "page_end": 3}))["at"], "3 ページ");
        assert_eq!(at(json!({"page_start": 3, "page_end": 5}))["at"], "3〜5 ページ");
        let lines = at(json!({"line_start": 12, "line_end": 30}));
        assert_eq!((lines["at"].as_str(), lines["line_start"].as_u64()), (Some("12〜30 行目"), Some(12)));
        let stretch = at(json!({"start_seconds": 83.4, "end_seconds": 125.0}));
        assert_eq!((stretch["at"].as_str(), stretch["start_seconds"].as_f64()), (Some("1:23〜2:05"), Some(83.4)));
        assert_eq!(at(json!({"start_seconds": 3725.0, "end_seconds": 3725.2}))["at"], "1:02:05");
        assert!(at(json!({"line_start": null})).get("at").is_none(), "no place, no words");
    }
}
