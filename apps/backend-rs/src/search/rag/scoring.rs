//! The scores of a hit: dense, lexical and the match reason, the floor for
//! hits the vector alone found, and the source row made of a hit.

use super::*;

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
/// The floor is the text model's `rag_dense_floor` (`common::embedding_profile`).
///
/// `true` when a hit found by the vector alone is too far from the query.
pub(super) fn below_dense_floor(dense_score: f64, floor: f64, lexical: f64, match_reason: &str) -> bool {
    dense_score < floor && lexical <= 0.0 && match_reason == "vector"
}

/// Hybrid scoring of the dense hits: ACL/projection, lexical overlap and
/// match-reason boosts, deduplicated per `source_key`, best first. Every hit
/// is scored against every variant and keeps the best one, so variants that
/// were not sent to Qdrant still contribute lexically. Runs on a blocking
/// thread because the projection lookups are synchronous SQLite.
pub(super) fn score_dense_hits(
    state: &AppContext,
    uid: u32,
    dense_hits: Vec<Value>,
    search_variants: &[String],
    dense_weight: f64,
    lexical_weight: f64,
    query_kind: &str,
    projections: &ProjectionCache,
    min_dense_score: f64,
) -> Vec<Value> {
    // Ordered by key: units of the same relevance (copies of one text) keep one
    // order from search to search, and the same ones stay when the list is cut.
    let mut candidate_map: BTreeMap<String, Value> = BTreeMap::new();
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
        let file_uuid = projected_payload
            .get("uuid")
            .and_then(Value::as_str)
            .map(str::trim)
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
        // Where in the file the unit is: its lines, its pages, the stretch of
        // the recording (chat-answer-sources-2026-11-24.md).
        "line_start": payload.get("line_start").cloned().unwrap_or(Value::Null),
        "line_end": payload.get("line_end").cloned().unwrap_or(Value::Null),
        "page_start": payload.get("page_start").cloned().unwrap_or(Value::Null),
        "page_end": payload.get("page_end").cloned().unwrap_or(Value::Null),
        "start_seconds": payload.get("start_seconds").cloned().unwrap_or(Value::Null),
        "end_seconds": payload.get("end_seconds").cloned().unwrap_or(Value::Null),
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

/// One search variant, tokenized once: its normalized lower-cased text and
/// the lexical tokens `tokenize_query` derives from it.
pub(super) struct VariantTokens {
    query: String,
    tokens: Vec<String>,
}

impl VariantTokens {
    pub(super) fn new(query_text: &str) -> Self {
        Self {
            query: normalize_whitespace(query_text).to_lowercase(),
            tokens: tokenize_query(query_text),
        }
    }
}

/// A hit's text fields, normalized and lower-cased once, in the shapes the
/// two scorers consume.
pub(super) struct LexicalPayload {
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
    pub(super) fn from_payload(payload: &Value) -> Self {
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

    pub(super) fn match_reason(&self, variant: &VariantTokens) -> String {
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

    pub(super) fn score(&self, variant: &VariantTokens) -> f64 {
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
pub(super) fn lexical_score(query: &str, payload: &Value) -> f64 {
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

pub(super) fn unit_search_weight(payload: &Value) -> f64 {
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
        "song_tags" => "曲の情報",
        other => other,
    }
    .to_string()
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
