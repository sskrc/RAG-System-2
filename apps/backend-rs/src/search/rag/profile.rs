//! What a query is taken as: its kind, its weights and budgets, and the
//! variants searched for it.

use super::*;

pub fn build_query_profile(query_text: &str, top_k: usize) -> Value {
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

pub(super) fn build_search_variants(query_text: &str) -> Vec<String> {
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
