//! What the search answers with: the files the sources group into, the
//! review targets, and the context blocks.

use super::*;

pub(super) fn group_sources_by_file(sources: &[Value]) -> Vec<Value> {
    // Ordered by uuid: files of the same rank keep one order from search to search.
    let mut grouped: BTreeMap<String, Value> = BTreeMap::new();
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

pub fn build_rag_review_targets(files: &[Value], max_targets: usize) -> Vec<Value> {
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

pub(super) fn context_block(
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

pub(super) fn source_text_for_context(source: &Value) -> String {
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
