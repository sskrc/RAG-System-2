use crate::api::error::AppError;
use super::media_meta::load_transcription_payload;
use crate::api::ApiState;
use crate::common::env::env_optional_string;
use axum::{
    extract::{Path, Query, State},
    response::IntoResponse,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::convert::TryFrom;
use std::sync::Arc;
use std::time::Duration;
use tracing::warn;

#[derive(Debug, Deserialize)]
pub struct SummaryQuery {
    pub mode: Option<String>,
}

/// Where a file's summary stands, as the report says it (`summary_status`);
/// the frontend says it in the reader's language (AR-35).
const SUMMARY_READY: &str = "ready";
/// Nothing is indexed for the file yet.
const SUMMARY_NONE: &str = "none";
/// The file's index is of bytes it no longer has: it is not shown until the
/// file is indexed again (security-review-fixes-2026-10-06.md SR-76).
const SUMMARY_STALE: &str = "stale";
const SUMMARY_PREVIEW_UNIT_TYPES: [&str; 6] = [
    "video_frame_caption",
    "image_caption",
    "image_ocr",
    "media_transcript",
    "text_chunk",
    "metadata",
];
const QDRANT_CORE_PAYLOAD_FIELDS: [&str; 15] = [
    "schema_version",
    "uuid",
    "filename",
    "path",
    "indexed_path",
    "unit_index",
    "unit_type",
    "modality",
    "source_text",
    "display_text",
    "summary",
    "search_text",
    "search_role",
    "timestamp",
    "caption_device",
];

#[derive(Debug, Deserialize)]
struct QdrantScrollResponse {
    #[serde(default)]
    result: Option<QdrantScrollResult>,
}

#[derive(Debug, Default, Deserialize)]
struct QdrantScrollResult {
    #[serde(default)]
    points: Vec<QdrantPoint>,
    #[serde(default)]
    next_page_offset: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
struct QdrantPoint {
    id: Value,
    #[serde(default)]
    payload: Option<Map<String, Value>>,
}

fn qdrant_base_url() -> String {
    crate::common::qdrant::url()
}

fn qdrant_collection_name() -> String {
    env_optional_string("RAG_COLLECTION_NAME").unwrap_or_else(|| "rag_units_v3".to_string())
}

fn qdrant_api_key() -> Option<String> {
    env_optional_string("QDRANT_API_KEY")
}

fn normalize_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn trim_for_payload(text: &str, limit: usize) -> String {
    let value = text.to_string();
    if value.chars().count() <= limit {
        value
    } else {
        value.chars().take(limit).collect::<String>() + "\n...[truncated]"
    }
}

fn value_to_text(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string(),
    }
}

fn field_string(payload: &Map<String, Value>, key: &str) -> String {
    value_to_text(payload.get(key))
}

fn transcription_field_value(transcription: &Map<String, Value>, keys: &[&str]) -> Option<Value> {
    for key in keys {
        if let Some(value) = transcription.get(*key) {
            return Some(value.clone());
        }
    }
    None
}

/// Expand the RDB transcription payload (media_transcriptions) into
/// transcription_* fields, including timestamped chunks. Used ONLY by the
/// transcript API: the AI index detail must stay bound to Qdrant payloads,
/// which never carry timestamps.
fn inject_transcription_custom_fields(
    custom_fields: &mut Map<String, Value>,
    transcription: &Map<String, Value>,
) {

    if let Some(value) =
        transcription_field_value(transcription, &["provider", "transcription_provider"])
    {
        custom_fields.insert("transcription_provider".to_string(), value);
    }
    if let Some(value) = transcription_field_value(transcription, &["model", "transcription_model"])
    {
        custom_fields.insert("transcription_model".to_string(), value);
    }
    if let Some(value) =
        transcription_field_value(transcription, &["device", "transcription_device"])
    {
        custom_fields.insert("transcription_device".to_string(), value);
    }
    if let Some(value) =
        transcription_field_value(transcription, &["language", "transcription_language"])
    {
        custom_fields.insert("transcription_language".to_string(), value);
    }
    if let Some(value) =
        transcription_field_value(transcription, &["warnings", "transcription_warnings"])
    {
        custom_fields.insert("transcription_warnings".to_string(), value);
    }
    if let Some(value) =
        transcription_field_value(transcription, &["sample_rate", "transcription_sample_rate"])
    {
        custom_fields.insert("transcription_sample_rate".to_string(), value);
    }
    if let Some(value) = transcription_field_value(transcription, &["mode", "transcription_mode"]) {
        custom_fields.insert("transcription_mode".to_string(), value);
    }

    if let Some(chunks) =
        transcription_field_value(transcription, &["chunks", "transcription_chunks"])
    {
        if let Some(count) = chunks.as_array().map(|items| items.len() as u64) {
            custom_fields.insert("transcription_chunk_count".to_string(), Value::from(count));
        }
        custom_fields.insert("transcription_chunks".to_string(), chunks);
    } else if let Some(count) =
        transcription_field_value(transcription, &["chunk_count", "transcription_chunk_count"])
    {
        custom_fields.insert("transcription_chunk_count".to_string(), count);
    }
}

fn safe_int(value: Option<&Value>, default: i64) -> i64 {
    value
        .and_then(|value| match value {
            Value::Number(number) => number
                .as_i64()
                .or_else(|| number.as_u64().and_then(|value| i64::try_from(value).ok())),
            Value::String(text) => text.trim().parse::<i64>().ok(),
            _ => None,
        })
        .unwrap_or(default)
}

fn increment_counter(counter: &mut BTreeMap<String, usize>, key: &str) {
    let key = key.trim();
    if key.is_empty() {
        return;
    }
    *counter.entry(key.to_string()).or_insert(0) += 1;
}

fn build_embedding_preview(payload: &Map<String, Value>) -> String {
    let filename = field_string(payload, "filename");
    let indexed_path = {
        let path = field_string(payload, "indexed_path");
        if path.is_empty() {
            field_string(payload, "path")
        } else {
            path
        }
    };
    let unit_type = field_string(payload, "unit_type");
    let search_role = {
        let role = field_string(payload, "search_role");
        if !role.is_empty() {
            role
        } else {
            let unit_type = field_string(payload, "unit_type");
            if !unit_type.is_empty() {
                unit_type
            } else {
                let modality = field_string(payload, "modality");
                if !modality.is_empty() {
                    modality
                } else {
                    "body".to_string()
                }
            }
        }
    };
    let search_text = {
        let text = field_string(payload, "search_text");
        if text.is_empty() {
            field_string(payload, "source_text")
        } else {
            text
        }
    };
    let summary = field_string(payload, "summary");
    let mut preview = vec![format!("filename: {filename}")];
    if !indexed_path.is_empty() {
        preview.push(format!("indexed_path: {indexed_path}"));
    }
    preview.extend([
        format!("unit_type: {unit_type}"),
        format!("search_role: {search_role}"),
        search_text,
        summary,
    ]);
    let preview = preview
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    trim_for_payload(&preview, 2400)
}

/// Whose eyes a summary or transcript report is for.
#[derive(Clone, Copy, Debug)]
pub(crate) enum ReportAudience<'a> {
    /// Someone `check_visible` lets see the file: the paths as stored.
    Owner,
    /// A public share's visitor. `path` is the file's place inside the share:
    /// the creator's folders above the shared one, and the owner and ACL the
    /// index keeps for its pre-filter, stay out of the report, as they do out
    /// of the share's /metadata (PA-177, security-review-2026-10-06.md SR-72).
    Share { path: &'a str },
}

/// The file's name and the path the report shows to `audience`.
fn report_projection(
    state: &Arc<ApiState>,
    file_uuid: &str,
    audience: ReportAudience<'_>,
) -> (Option<String>, Option<String>) {
    let (filename, path) = resolve_current_projection(state, file_uuid);
    match audience {
        ReportAudience::Owner => (filename, path),
        // The name is the last step of the path shown: the first name the
        // store keeps for a hard-linked file may be one in a folder outside
        // the share, and that name is not the visitor's to see (SE-6).
        ReportAudience::Share { path: shown } => (
            shown.rsplit('/').find(|step| !step.is_empty()).map(str::to_string).or(filename),
            Some(shown.to_string()),
        ),
    }
}

/// A point's payload as a share's visitor may see it: the paths written at
/// indexing become the path inside the share, and the owner and ACL
/// principals are dropped.
fn redact_payload_for_share(payload: &mut Map<String, Value>, shown_path: &str) {
    for key in ["owner_uid", "acl_principals"] {
        payload.remove(key);
    }
    for key in ["path", "indexed_path"] {
        if payload.contains_key(key) {
            payload.insert(key.to_string(), Value::String(shown_path.to_string()));
        }
    }
}

fn resolve_current_projection(
    state: &Arc<ApiState>,
    file_uuid: &str,
) -> (Option<String>, Option<String>) {
    let Some(inode) = state.metadata.get_inode_by_uuid(file_uuid).ok().flatten() else {
        return (None, None);
    };

    let filename = if inode.name.is_empty() {
        None
    } else {
        Some(inode.name.clone())
    };
    let path = state.metadata.full_path(inode.id)
        .ok()
        .filter(|value| !value.is_empty());
    (filename, path)
}

fn build_scroll_filter(file_uuid: &str, unit_type: Option<&str>) -> Value {
    let mut must = vec![json!({
        "key": "uuid",
        "match": {
            "value": file_uuid,
        }
    })];
    if let Some(unit_type) = unit_type.filter(|value| !value.trim().is_empty()) {
        must.push(json!({
            "key": "unit_type",
            "match": {
                "value": unit_type,
            }
        }));
    }
    json!({ "must": must })
}

async fn qdrant_scroll_page(
    state: &Arc<ApiState>,
    file_uuid: &str,
    limit: usize,
    offset: Option<Value>,
    order_by: Option<&str>,
    unit_type: Option<&str>,
) -> Option<QdrantScrollResult> {
    let mut body = json!({
        "filter": build_scroll_filter(file_uuid, unit_type),
        "limit": limit.max(1),
        "with_payload": true,
        "with_vectors": false,
    });
    if let Some(order_by) = order_by.filter(|value| !value.trim().is_empty()) {
        if let Some(obj) = body.as_object_mut() {
            obj.insert("order_by".to_string(), Value::String(order_by.to_string()));
        }
    }
    if let Some(offset) = offset {
        if let Some(obj) = body.as_object_mut() {
            obj.insert("offset".to_string(), offset);
        }
    }

    let mut request = state
        .clients.support
        .post(format!(
            "{}/collections/{}/points/scroll",
            qdrant_base_url(),
            qdrant_collection_name()
        ))
        .json(&body)
        .timeout(Duration::from_secs(10));
    if let Some(api_key) = qdrant_api_key() {
        request = request.header("api-key", api_key);
    }

    let response = match request.send().await {
        Ok(response) => response,
        Err(err) => {
            warn!("AI summary qdrant request failed for {file_uuid}: {err}");
            return None;
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        warn!(
            "AI summary qdrant scroll failed for {file_uuid}: HTTP {status}: {}",
            trim_for_payload(&body, 800)
        );
        return None;
    }

    match response.json::<QdrantScrollResponse>().await {
        Ok(parsed) => Some(parsed.result.unwrap_or_default()),
        Err(err) => {
            warn!("AI summary qdrant response parse failed for {file_uuid}: {err}");
            None
        }
    }
}

async fn scroll_index_points(
    state: &Arc<ApiState>,
    file_uuid: &str,
    limit: Option<usize>,
    order_by: Option<&str>,
    unit_type: Option<&str>,
) -> Vec<QdrantPoint> {
    if let Some(limit) = limit {
        if limit == 0 {
            return Vec::new();
        }
        return qdrant_scroll_page(state, file_uuid, limit, None, order_by, unit_type)
            .await
            .map(|page| page.points)
            .unwrap_or_default();
    }

    let mut points = Vec::new();
    let mut offset = None;
    loop {
        let Some(page) =
            qdrant_scroll_page(state, file_uuid, 200, offset.take(), order_by, unit_type).await
        else {
            break;
        };
        if page.points.is_empty() {
            break;
        }
        points.extend(page.points);
        offset = page.next_page_offset;
        if offset.is_none() {
            break;
        }
    }
    points
}

fn build_empty_summary_report(
    file_uuid: &str,
    filename: Option<String>,
    path: Option<String>,
) -> Value {
    json!({
        "summary": "",
        "summary_status": SUMMARY_NONE,
        "file_uuid": file_uuid,
        "filename": filename,
        "path": path,
        "collection": qdrant_collection_name(),
        "schema_version": 5,
        "point_count": 0,
        "counts": {
            "unit_types": {},
            "search_roles": {},
            "modalities": {},
        },
        "index_shape": {
            "storage": "dense_vector + payload",
        },
        "units": [],
    })
}

fn build_summary_unit(
    point: &QdrantPoint,
    payload: &Map<String, Value>,
    filename: Option<&str>,
    path: Option<&str>,
    unit_type: &str,
    search_role: &str,
    modality: &str,
) -> Value {
    let point_id = value_to_text(Some(&point.id));
    let mut payload_keys = payload.keys().cloned().collect::<Vec<_>>();
    payload_keys.sort();

    // The AI index detail reflects the Qdrant payload as-is; RDB-side
    // transcription data (timestamped chunks) must not leak in here.
    let mut custom_fields = Map::new();
    for key in &payload_keys {
        if !QDRANT_CORE_PAYLOAD_FIELDS.contains(&key.as_str()) {
            custom_fields.insert(
                key.clone(),
                payload.get(key).cloned().unwrap_or(Value::Null),
            );
        }
    }

    let filename_value = filename
        .map(|value| Value::String(value.to_string()))
        .or_else(|| payload.get("filename").cloned())
        .unwrap_or(Value::Null);
    let path_value = path
        .map(|value| Value::String(value.to_string()))
        .or_else(|| payload.get("path").cloned())
        .unwrap_or(Value::Null);

    json!({
        "point_id": point_id,
        "unit_index": payload.get("unit_index").cloned().unwrap_or(Value::Null),
        "unit_type": unit_type,
        "modality": modality,
        "search_role": search_role,
        "filename": filename_value,
        "path": path_value,
        "indexed_path": payload.get("indexed_path").cloned().or_else(|| payload.get("path").cloned()).unwrap_or(Value::Null),
        "summary": field_string(payload, "summary"),
        "source_text": field_string(payload, "source_text"),
        "display_text": field_string(payload, "display_text"),
        "search_text": field_string(payload, "search_text"),
        "embedding_text": build_embedding_preview(payload),
        "payload_keys": payload_keys,
        "payload": payload.clone(),
        "custom_fields": custom_fields,
        "caption_text": payload.get("caption_text").cloned().unwrap_or(Value::Null),
        "caption_provider": payload.get("caption_provider").cloned().unwrap_or(Value::Null),
        "caption_model": payload.get("caption_model").cloned().unwrap_or(Value::Null),
        "caption_device": payload.get("caption_device").cloned().unwrap_or(Value::Null),
        "caption_warnings": payload.get("caption_warnings").cloned().unwrap_or(Value::Null),
        "ocr_text": payload.get("ocr_text").cloned().unwrap_or(Value::Null),
        "ocr_provider": payload.get("ocr_provider").cloned().unwrap_or(Value::Null),
        "ocr_device": payload.get("ocr_device").cloned().unwrap_or(Value::Null),
        "ocr_chunk": payload.get("ocr_chunk").cloned().unwrap_or(Value::Null),
        "ocr_warnings": payload.get("ocr_warnings").cloned().unwrap_or(Value::Null),
        "transcription_provider": payload.get("transcription_provider").cloned().unwrap_or(Value::Null),
        "transcription_model": payload.get("transcription_model").cloned().unwrap_or(Value::Null),
        "transcription_device": payload.get("transcription_device").cloned().unwrap_or(Value::Null),
        "transcription_language": payload.get("transcription_language").cloned().unwrap_or(Value::Null),
        "transcription_warnings": payload.get("transcription_warnings").cloned().unwrap_or(Value::Null),
    })
}

async fn build_index_report(
    state: &Arc<ApiState>,
    file_uuid: &str,
    units_limit: Option<usize>,
    audience: ReportAudience<'_>,
) -> Value {
    let (filename, path) = report_projection(state, file_uuid, audience);
    let points = if units_limit.is_none() {
        scroll_index_points(state, file_uuid, None, None, None).await
    } else {
        let mut selected = Vec::new();
        for preferred_type in SUMMARY_PREVIEW_UNIT_TYPES {
            selected = scroll_index_points(
                state,
                file_uuid,
                units_limit,
                Some("unit_index"),
                Some(preferred_type),
            )
            .await;
            if !selected.is_empty() {
                break;
            }
        }
        if selected.is_empty() {
            scroll_index_points(state, file_uuid, units_limit, Some("unit_index"), None).await
        } else {
            selected
        }
    };
    index_report_from_points(state, file_uuid, points, filename, path, units_limit, audience)
}

/// The report of `build_index_report`, from the points it read.
fn index_report_from_points(
    state: &Arc<ApiState>,
    file_uuid: &str,
    mut points: Vec<QdrantPoint>,
    mut filename: Option<String>,
    mut path: Option<String>,
    units_limit: Option<usize>,
    audience: ReportAudience<'_>,
) -> Value {
    if points.is_empty() {
        return build_empty_summary_report(file_uuid, filename, path);
    }
    // Points made from bytes the file no longer has stay in the index until a
    // new run succeeds, which with AI processing off or a run that keeps
    // failing is never. Their text may be what the owner overwrote: it is not
    // shown, to the owner or to anyone given access since
    // (security-review-fixes-2026-10-06.md SR-76).
    let current = state
        .metadata
        .get_inode_by_uuid(file_uuid)
        .ok()
        .flatten()
        .is_some_and(|inode| {
            state.system.rag_index_is_current(&inode)
        });
    if !current {
        let mut report = build_empty_summary_report(file_uuid, filename, path);
        report["summary_status"] = Value::String(SUMMARY_STALE.to_string());
        return report;
    }
    if let ReportAudience::Share { path: shown } = audience {
        for payload in points.iter_mut().filter_map(|point| point.payload.as_mut()) {
            redact_payload_for_share(payload, shown);
        }
    }

    points.sort_by_key(|point| {
        let payload = point.payload.as_ref();
        safe_int(payload.and_then(|payload| payload.get("unit_index")), 0)
    });

    let mut unit_type_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut search_role_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut modality_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut units = Vec::new();
    let mut summary_parts = Vec::new();

    for point in &points {
        let payload = point.payload.clone().unwrap_or_default();
        if filename.is_none() {
            let point_filename = field_string(&payload, "filename");
            if !point_filename.is_empty() {
                filename = Some(point_filename);
            }
        }
        if path.is_none() {
            let point_path = {
                let indexed_path = field_string(&payload, "indexed_path");
                if indexed_path.is_empty() {
                    field_string(&payload, "path")
                } else {
                    indexed_path
                }
            };
            if !point_path.is_empty() {
                path = Some(point_path);
            }
        }

        let unit_type = {
            let value = field_string(&payload, "unit_type");
            if value.is_empty() {
                "unknown".to_string()
            } else {
                value
            }
        };
        let search_role = {
            let value = field_string(&payload, "search_role");
            if !value.is_empty() {
                value
            } else {
                let fallback_unit_type = field_string(&payload, "unit_type");
                if !fallback_unit_type.is_empty() {
                    fallback_unit_type
                } else {
                    let fallback_modality = field_string(&payload, "modality");
                    if !fallback_modality.is_empty() {
                        fallback_modality
                    } else {
                        "body".to_string()
                    }
                }
            }
        };
        let modality = {
            let value = field_string(&payload, "modality");
            if value.is_empty() {
                "unknown".to_string()
            } else {
                value
            }
        };

        increment_counter(&mut unit_type_counts, &unit_type);
        increment_counter(&mut search_role_counts, &search_role);
        increment_counter(&mut modality_counts, &modality);

        let summary_text = field_string(&payload, "summary");
        if !summary_text.trim().is_empty() {
            summary_parts.push(summary_text.trim().to_string());
        }

        units.push(build_summary_unit(
            point,
            &payload,
            filename.as_deref(),
            path.as_deref(),
            &unit_type,
            &search_role,
            &modality,
        ));
    }

    let displayed_units = if let Some(limit) = units_limit {
        units.into_iter().take(limit).collect::<Vec<_>>()
    } else {
        units
    };

    let mut combined_summary = summary_parts.join(" ").trim().to_string();
    if combined_summary.is_empty() {
        if let Some(first_point) = points.first() {
            let first_payload = first_point.payload.as_ref().cloned().unwrap_or_default();
            combined_summary = normalize_whitespace(&field_string(&first_payload, "source_text"))
                .chars()
                .take(500)
                .collect();
        }
    }
    let summary_status = if combined_summary.is_empty() { SUMMARY_NONE } else { SUMMARY_READY };
    combined_summary = trim_for_payload(&combined_summary, 4000);

    json!({
        "summary": combined_summary,
        "summary_status": summary_status,
        "file_uuid": file_uuid,
        "filename": filename,
        "path": path,
        "collection": qdrant_collection_name(),
        "schema_version": 5,
        "point_count": points.len(),
        "counts": {
            "unit_types": unit_type_counts,
            "search_roles": search_role_counts,
            "modalities": modality_counts,
        },
        "index_shape": {
            "storage": "dense_vector + payload",
        },
        "units": displayed_units,
    })
}

/// Transcript API: reads ONLY the RDB media_transcriptions payload.
/// Timestamped chunks live exclusively in the RDB; Qdrant holds the plain
/// transcript text for search. The response carries the chunk list exactly
/// once, wrapped in a single unit for frontend compatibility.
async fn build_transcript_report(
    state: &Arc<ApiState>,
    file_uuid: &str,
    audience: ReportAudience<'_>,
) -> Value {
    let (filename, path) = report_projection(state, file_uuid, audience);

    fn empty_report(file_uuid: &str, filename: &Option<String>, path: &Option<String>) -> Value {
        json!({
            "file_uuid": file_uuid,
            "filename": filename,
            "path": path,
            "schema_version": 5,
            "source": "media_transcriptions",
            "point_count": 0,
            "counts": {
                "unit_types": {},
                "search_roles": {},
                "modalities": {},
            },
            "units": [],
        })
    }

    let Some(transcription) = load_transcription_payload(state, file_uuid)
        .and_then(|payload| payload.as_object().cloned())
    else {
        return empty_report(file_uuid, &filename, &path);
    };

    let text = transcription_field_value(&transcription, &["text", "transcription_text"])
        .and_then(|value| value.as_str().map(str::to_string))
        .unwrap_or_default();
    let has_chunks = transcription_field_value(&transcription, &["chunks", "transcription_chunks"])
        .and_then(|value| value.as_array().map(|items| !items.is_empty()))
        .unwrap_or(false);
    if text.trim().is_empty() && !has_chunks {
        return empty_report(file_uuid, &filename, &path);
    }

    let mut custom_fields = Map::new();
    inject_transcription_custom_fields(&mut custom_fields, &transcription);

    let unit = json!({
        "unit_index": 0,
        "unit_type": "media_transcript",
        "modality": "media",
        "search_role": "transcript",
        "filename": filename,
        "path": path,
        "source_text": text,
        "custom_fields": custom_fields,
    });

    json!({
        "file_uuid": file_uuid,
        "filename": filename,
        "path": path,
        "schema_version": 5,
        "source": "media_transcriptions",
        "point_count": 1,
        "counts": {
            "unit_types": {"media_transcript": 1},
            "search_roles": {"transcript": 1},
            "modalities": {"media": 1},
        },
        "units": [unit],
    })
}

/// Index reports contain the RAG chunk text, OCR output and transcripts of the
/// file, so they must be gated by the same visibility rule as the file itself.
pub(crate) fn ensure_file_visible(
    uid: u32,
    state: &ApiState,
    file_uuid: &str,
) -> Result<(), axum::response::Response> {
    match state.metadata.get_inode_by_uuid(file_uuid) {
        Ok(Some(inode)) if crate::services::access::check_visible(state, &inode, uid) => Ok(()),
        Ok(Some(_)) | Ok(None) => Err(AppError::not_found("File not found").into_response()),
        Err(e) => Err(AppError::internal(e.to_string()).into_response()),
    }
}

pub async fn proxy_summary(
    crate::api::util::AuthUid(uid): crate::api::util::AuthUid,
    Path(file_uuid): Path<String>,
    Query(query): Query<SummaryQuery>,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = ensure_file_visible(uid, &state, &file_uuid) {
        return response;
    }
    summary_response(&state, &file_uuid, query, ReportAudience::Owner).await
}

/// Summary report without any access check. Callers must have authorised the
/// file themselves (session visibility, or a validated public share token)
/// and say who it is for.
pub(crate) async fn summary_response(
    state: &Arc<ApiState>,
    file_uuid: &str,
    query: SummaryQuery,
    audience: ReportAudience<'_>,
) -> axum::response::Response {
    let mode = query.mode.unwrap_or_else(|| "full".to_string());
    let normalized_mode = mode.trim().to_lowercase();
    let units_limit = match normalized_mode.as_str() {
        "preview" | "sidebar" | "compact" => Some(1),
        "full" | "all" | "" => None,
        _ => {
            return AppError::bad_request(format!("Invalid summary mode: {mode}"))
                .into_response();
        }
    };

    let report = build_index_report(state, file_uuid, units_limit, audience).await;
    Json(report).into_response()
}

/// `GET files/:uuid/transcript`: the transcript report, for the owner side
/// or a share's visitor (`FileAccess`). Through a share it names the file's
/// path inside the share, not the creator's folders above it
/// (security-review-2026-10-06.md SR-72).
pub async fn get_transcript(
    access: crate::api::file_access::FileAccess,
    State(state): State<Arc<ApiState>>,
) -> axum::response::Response {
    let file_uuid = access.inode().file_uuid.clone();
    let Some(shared) = access.shared() else {
        return transcript_response(&state, &file_uuid, ReportAudience::Owner).await;
    };
    let shown = match crate::api::shares::share_relative_path(&state, &shared.root, access.inode()) {
        Ok(shown) => format!("/{}", shown.trim_start_matches('/')),
        Err(error) => return error.into_response(),
    };
    transcript_response(&state, &file_uuid, ReportAudience::Share { path: &shown }).await
}

/// Transcript report without any access check; see `summary_response`.
pub(crate) async fn transcript_response(
    state: &Arc<ApiState>,
    file_uuid: &str,
    audience: ReportAudience<'_>,
) -> axum::response::Response {
    Json(build_transcript_report(state, file_uuid, audience).await).into_response()
}

#[cfg(test)]
mod report_audience_tests {
    use super::*;

    /// SE-6: a share's report names the file by the name inside the share,
    /// not by the first name the store keeps, which for a hard link may be
    /// one in a folder outside the share.
    #[test]
    fn a_share_report_names_the_file_by_the_shown_path() {
        use crate::common::inode::FileKind;
        use crate::common::metadata::ROOT_INODE;
        let state = crate::api::test_support::test_state();
        // `outside` is numbered below `shared`, so its name is the first one.
        for (id, parent, name, kind) in [
            (10, ROOT_INODE, "outside", FileKind::Directory),
            (50, ROOT_INODE, "shared", FileKind::Directory),
        ] {
            state
                .metadata
                .save_inode(Arc::new(crate::api::test_support::make_inode(id, parent, name, kind, 1000)))
                .unwrap();
            state.metadata.link_child(parent, name, id).unwrap();
        }
        let mut file = crate::api::test_support::make_inode(60, 50, "report.pdf", FileKind::File, 1000);
        file.file_uuid = "u-6".to_string();
        state.metadata.save_inode(Arc::new(file)).unwrap();
        state.metadata.link_child(50, "report.pdf", 60).unwrap();
        state.metadata.link_child(10, "draft-name.pdf", 60).unwrap();

        let (owner_name, _) = report_projection(&state, "u-6", ReportAudience::Owner);
        assert_eq!(owner_name.as_deref(), Some("draft-name.pdf"), "the layout is the one meant");
        let shown = report_projection(&state, "u-6", ReportAudience::Share { path: "/sub/report.pdf" });
        assert_eq!(shown, (Some("report.pdf".to_string()), Some("/sub/report.pdf".to_string())));
        assert!(!format!("{shown:?}").contains("draft-name"));
    }

    /// SR-76: the summary shows what the index holds only while the index is
    /// of the file's current bytes. Not before a run is recorded, not after
    /// the file is overwritten, and not after the run of the new bytes
    /// failed.
    #[test]
    fn an_overwritten_files_summary_shows_none_of_its_old_text() {
        let state = crate::api::test_support::test_state();
        let mut inode = crate::api::test_support::make_inode(
            10,
            crate::common::metadata::ROOT_INODE,
            "notes.txt",
            crate::common::inode::FileKind::File,
            1000,
        );
        inode.file_uuid = "u-76".to_string();
        inode.size = 5;
        state.metadata.save_inode(Arc::new(inode.clone())).unwrap();
        state
            .metadata
            .link_child(crate::common::metadata::ROOT_INODE, "notes.txt", 10)
            .unwrap();
        let point: QdrantPoint = serde_json::from_value(json!({
            "id": "p1",
            "payload": {
                "uuid": "u-76",
                "unit_index": 0,
                "unit_type": "text_chunk",
                "source_text": "the old secret",
                "summary": "the old summary",
            },
        }))
        .unwrap();
        let report = || {
            index_report_from_points(
                &state,
                "u-76",
                vec![point.clone()],
                Some("notes.txt".to_string()),
                Some("/notes.txt".to_string()),
                None,
                ReportAudience::Owner,
            )
        };
        let hides = |report: Value| {
            let text = report.to_string();
            report["summary_status"] == json!("stale")
                && report["units"] == json!([])
                && !text.contains("the old secret")
                && !text.contains("the old summary")
        };

        assert!(hides(report()), "nothing recorded");
        state.system.record_rag_index_state("u-76", "ok", inode.content_version)
            .unwrap();
        let shown = report();
        assert!(shown.to_string().contains("the old secret"), "{shown}");
        assert_eq!(shown["summary_status"], json!("ready"));

        let written = crate::common::metadata::InodeUpdate::content_written(Some(9), std::time::SystemTime::now());
        state.metadata.update_inode(10, &written).unwrap();
        let inode = state.metadata.get_inode(10).unwrap().unwrap();
        assert!(hides(report()), "overwritten");

        state.system.record_rag_index_state("u-76", "failed", inode.content_version)
            .unwrap();
        assert!(hides(report()), "the new bytes' run failed");
        state.system.record_rag_index_state("u-76", "partial", inode.content_version)
            .unwrap();
        assert!(!hides(report()), "the new bytes' run wrote its points");
    }

    /// security-review-2026-10-06.md SR-72: what the index stored for its
    /// pre-filter (the owner, the ACL's readers) and the creator's absolute
    /// path stay out of a share visitor's summary.
    #[test]
    fn a_share_visitor_sees_no_owner_acl_or_path_above_the_share() {
        let point: QdrantPoint = serde_json::from_value(json!({
            "id": "p1",
            "payload": {
                "uuid": "u-1",
                "filename": "report.pdf",
                "path": "/home/alice/trips/report.pdf",
                "indexed_path": "/home/alice/old/report.pdf",
                "unit_index": 0,
                "unit_type": "text_chunk",
                "source_text": "body",
                "owner_uid": 1000,
                "acl_principals": ["1000", "1002"],
            },
        }))
        .unwrap();
        let mut payload = point.payload.clone().unwrap();
        redact_payload_for_share(&mut payload, "/report.pdf");
        let unit = build_summary_unit(&point, &payload, Some("report.pdf"), Some("/report.pdf"), "text_chunk", "body", "text");
        let text = unit.to_string();
        for leak in ["/home/alice", "owner_uid", "acl_principals", "1002"] {
            assert!(!text.contains(leak), "{leak} leaked: {text}");
        }
        assert_eq!(unit["path"], "/report.pdf");
        assert_eq!(unit["indexed_path"], "/report.pdf");
        assert_eq!(unit["source_text"], "body");

        // The owner's own report keeps them.
        let owners = build_summary_unit(
            &point,
            point.payload.as_ref().unwrap(),
            Some("report.pdf"),
            Some("/home/alice/trips/report.pdf"),
            "text_chunk",
            "body",
            "text",
        );
        assert_eq!(owners["payload"]["owner_uid"], 1000);
    }
}
