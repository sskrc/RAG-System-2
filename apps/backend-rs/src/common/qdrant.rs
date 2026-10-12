//! Where the vector store is, and the one question the backend asks it
//! outside of search.
//!
//! `ai_chat::rag_search` resolved these three environment variables privately,
//! which was fine while it was the only caller. The reconcile worker needs the
//! same answers, and two copies of "which collection are we using" is exactly
//! the drift `scripts/check-settings-registry.sh` exists to catch — so they
//! live here now and `rag_search` uses them too.

use crate::common::env::{env_optional_string, env_url};
use serde_json::{json, Value};
use std::time::Duration;

/// Qdrant is on the same host as the backend in every deployment we ship, so
/// a probe that takes longer than this means it is wedged, not busy.
const PROBE_TIMEOUT: Duration = Duration::from_secs(10);

pub fn url() -> String {
    env_url("QDRANT_URL", "http://127.0.0.1:6333")
}

pub fn collection_name() -> String {
    env_optional_string("RAG_COLLECTION_NAME").unwrap_or_else(|| "rag_units_v3".to_string())
}

pub fn api_key() -> Option<String> {
    env_optional_string("QDRANT_API_KEY")
}

/// The collection holding one image vector per photo asset.
///
/// Separate from [`collection_name`] on purpose: a RAG unit is a chunk of a
/// file and a photo point is a whole asset, so they have different lifetimes,
/// different ACL refresh points and — since the image encoder is not the text
/// encoder — different dimensions. A named vector in one collection would tie
/// all three together.
pub fn photo_collection_name() -> String {
    env_optional_string("PHOTO_CLIP_COLLECTION_NAME").unwrap_or_else(|| "photo_clip_v1".to_string())
}

/// Qdrant answers vector searches in milliseconds; anything near this bound
/// means the service is wedged, and a search must never hang a request.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// Writes wait for the index, so they get the slack a read does not need.
const WRITE_TIMEOUT: Duration = Duration::from_secs(120);

/// The id of one unit's point in the RAG collection: a function of the file
/// uuid, the unit's position and its type, so re-indexing the same file
/// overwrites its own points. The index worker writes it; the search
/// recomputes it from the payload and drops a hit whose id disagrees, because
/// a point whose payload names another file than the one it was made for is
/// not that file's text (security-review-2026-10-12.md SE-16).
pub fn rag_point_id(file_uuid: &str, unit_index: i64, unit_type: &str) -> String {
    uuid::Uuid::new_v5(
        &uuid::Uuid::NAMESPACE_URL,
        format!("rag-v3:{file_uuid}:{unit_index}:{unit_type}").as_bytes(),
    )
    .to_string()
}

/// Narrow a search to points the caller could plausibly see.
///
/// Deliberately permissive and **not** the authority: every caller re-checks
/// each surviving hit against the live tree. It only has to avoid excluding
/// something visible, hence the `should` (OR) shape.
///
/// `allow_missing_principals` adds an `is_empty` arm for collections that
/// still hold points written before those payload keys existed. The photo
/// collection is built by this code and always carries them, so it passes
/// `false`; `rag_units_v3` passes `true`.
pub fn acl_prefilter(uid: u32, allow_missing_principals: bool) -> Value {
    let mut should = vec![
        json!({ "key": "acl_principals", "match": { "any": [uid.to_string(), "*"] } }),
        json!({ "key": "owner_uid", "match": { "value": uid as u64 } }),
    ];
    if allow_missing_principals {
        should.push(json!({ "is_empty": { "key": "acl_principals" } }));
    }
    json!({ "should": should })
}

fn request(
    client: &reqwest::Client,
    method: reqwest::Method,
    path: &str,
    timeout: Duration,
) -> reqwest::RequestBuilder {
    let mut builder = client
        .request(
            method,
            format!("{}/{}", url().trim_end_matches('/'), path.trim_start_matches('/')),
        )
        .timeout(timeout);
    if let Some(key) = api_key() {
        builder = builder.header("api-key", key);
    }
    builder
}

async fn send_for_points(builder: reqwest::RequestBuilder) -> Result<Vec<Value>, String> {
    let response = builder
        .send()
        .await
        .map_err(|error| format!("Qdrant request failed: {error}"))?;
    let status = response.status();
    let payload: Value = response.json().await.map_err(|error| error.to_string())?;
    if !status.is_success() {
        let detail = payload
            .get("status")
            .or_else(|| payload.get("error"))
            .map(Value::to_string)
            .unwrap_or_default();
        return Err(format!("Qdrant search failed: HTTP {status}: {detail}"));
    }
    parse_points(&payload)
}

fn parse_points(payload: &Value) -> Result<Vec<Value>, String> {
    if let Some(points) = payload
        .get("result")
        .and_then(|result| result.get("points"))
        .and_then(Value::as_array)
    {
        return Ok(points.clone());
    }
    if let Some(points) = payload.get("result").and_then(Value::as_array) {
        return Ok(points.clone());
    }
    Err("Qdrant returned an unexpected search response".to_string())
}

/// Run one query against `collection`.
///
/// `query` is whatever the Query API accepts: a bare vector, or a recommend
/// form such as `{"nearest": <point id>}` for "more like this one". A bare
/// vector falls back to the pre-Query-API `/points/search` shape when the
/// server does not know `/points/query`; the recommend form has no such
/// fallback because the old endpoint could not express it.
///
/// `fields` names the payload keys to return, `None` for all of them: a
/// caller that reads a few keys of each hit should not pay for the rest of
/// every unit's payload.
pub async fn query_points(
    client: &reqwest::Client,
    collection: &str,
    query: Value,
    limit: usize,
    filter: Option<Value>,
    fields: Option<&[&str]>,
) -> Result<Vec<Value>, String> {
    let with_payload = fields.map_or(json!(true), |fields| json!(fields));
    let mut body = json!({
        "query": query,
        "limit": limit,
        "with_payload": with_payload.clone(),
        "with_vector": false,
    });
    if let (Some(filter), Some(object)) = (filter.clone(), body.as_object_mut()) {
        object.insert("filter".to_string(), filter);
    }
    let path = format!("collections/{collection}/points/query");
    match send_for_points(request(client, reqwest::Method::POST, &path, REQUEST_TIMEOUT).json(&body))
        .await
    {
        Ok(points) => return Ok(points),
        Err(error) if error.contains("HTTP 404") || error.contains("HTTP 405") => {}
        Err(error) => return Err(error),
    }

    let vector = match body.get("query").cloned() {
        Some(vector @ Value::Array(_)) => vector,
        _ => return Err("Qdrant does not support the Query API on this collection".to_string()),
    };
    let mut legacy = json!({
        "vector": vector,
        "limit": limit,
        "with_payload": with_payload,
        "with_vector": false,
    });
    if let (Some(filter), Some(object)) = (filter, legacy.as_object_mut()) {
        object.insert("filter".to_string(), filter);
    }
    let path = format!("collections/{collection}/points/search");
    send_for_points(request(client, reqwest::Method::POST, &path, REQUEST_TIMEOUT).json(&legacy))
        .await
}

/// One hit per group, best first.
///
/// A video contributes one point per keyframe, so a plain query comes back as
/// several moments of the same video and crowds every other asset out of the
/// candidate set. Grouping by the asset folds them to one row and — unlike a
/// multivector, whose combined score cannot say which sub-vector won — keeps
/// the payload of the point that actually matched, which is where the
/// timestamp comes from.
pub async fn query_point_groups(
    client: &reqwest::Client,
    collection: &str,
    query: Value,
    group_by: &str,
    limit: usize,
    filter: Option<Value>,
) -> Result<Vec<Value>, String> {
    let mut body = json!({
        "query": query,
        "group_by": group_by,
        "limit": limit,
        "group_size": 1,
        "with_payload": true,
        "with_vector": false,
    });
    if let (Some(filter), Some(object)) = (filter, body.as_object_mut()) {
        object.insert("filter".to_string(), filter);
    }
    let path = format!("collections/{collection}/points/query/groups");
    let response = request(client, reqwest::Method::POST, &path, REQUEST_TIMEOUT)
        .json(&body)
        .send()
        .await
        .map_err(|error| format!("Qdrant request failed: {error}"))?;
    let status = response.status();
    let payload: Value = response.json().await.map_err(|error| error.to_string())?;
    if !status.is_success() {
        let detail = payload
            .get("status")
            .or_else(|| payload.get("error"))
            .map(Value::to_string)
            .unwrap_or_default();
        return Err(format!("Qdrant group search failed: HTTP {status}: {detail}"));
    }
    first_hit_per_group(&payload)
}

/// One hit per group, best group first: the shape `query_point_groups` hands
/// back. A video's keyframes are one group, so this is where a video stops
/// taking a candidate slot per frame.
fn first_hit_per_group(payload: &Value) -> Result<Vec<Value>, String> {
    let groups = payload
        .pointer("/result/groups")
        .and_then(Value::as_array)
        .ok_or_else(|| "Qdrant returned an unexpected group response".to_string())?;
    Ok(groups
        .iter()
        .filter_map(|group| group.get("hits").and_then(Value::as_array)?.first().cloned())
        .collect())
}

async fn send_for_status(builder: reqwest::RequestBuilder, what: &str) -> Result<(), String> {
    let response = builder
        .send()
        .await
        .map_err(|error| format!("Qdrant {what} failed: {error}"))?;
    let status = response.status();
    if !status.is_success() && status != reqwest::StatusCode::CONFLICT {
        let body = response.text().await.unwrap_or_default();
        return Err(format!("Qdrant {what} failed: HTTP {status}: {body}"));
    }
    Ok(())
}

/// The configured vector size of an existing collection, or `None` when the
/// collection does not exist yet.
pub async fn collection_vector_size(
    client: &reqwest::Client,
    collection: &str,
) -> Result<Option<usize>, String> {
    let response = request(
        client,
        reqwest::Method::GET,
        &format!("collections/{collection}"),
        REQUEST_TIMEOUT,
    )
    .send()
    .await
    .map_err(|error| format!("Qdrant collection probe failed: {error}"))?;
    if response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    let status = response.status();
    let payload: Value = response.json().await.map_err(|error| error.to_string())?;
    if !status.is_success() {
        return Err(format!("Qdrant collection probe failed: HTTP {status}"));
    }
    Ok(payload
        .pointer("/result/config/params/vectors/size")
        .and_then(Value::as_u64)
        .map(|size| size as usize))
}

/// Create `collection` if it is absent and make sure the payload indexes a
/// filter touches exist. Creating an index that is already there answers 409,
/// which is treated as success, so this is safe to call on every startup.
pub async fn ensure_collection(
    client: &reqwest::Client,
    collection: &str,
    vector_size: usize,
    payload_indexes: &[(&str, &str)],
) -> Result<(), String> {
    send_for_status(
        request(
            client,
            reqwest::Method::PUT,
            &format!("collections/{collection}"),
            REQUEST_TIMEOUT,
        )
        .json(&json!({ "vectors": { "size": vector_size, "distance": "Cosine" } })),
        "collection creation",
    )
    .await?;
    for (field_name, field_schema) in payload_indexes {
        send_for_status(
            request(
                client,
                reqwest::Method::PUT,
                &format!("collections/{collection}/index"),
                REQUEST_TIMEOUT,
            )
            .json(&json!({ "field_name": field_name, "field_schema": field_schema })),
            &format!("payload index creation for {field_name}"),
        )
        .await?;
    }
    Ok(())
}

pub async fn upsert_points(
    client: &reqwest::Client,
    collection: &str,
    points: &[Value],
) -> Result<(), String> {
    if points.is_empty() {
        return Ok(());
    }
    send_for_status(
        request(
            client,
            reqwest::Method::PUT,
            &format!("collections/{collection}/points?wait=true"),
            WRITE_TIMEOUT,
        )
        .json(&json!({ "points": points })),
        "upsert",
    )
    .await
}

pub async fn delete_by_filter(
    client: &reqwest::Client,
    collection: &str,
    filter: Value,
) -> Result<(), String> {
    send_for_status(
        request(
            client,
            reqwest::Method::POST,
            &format!("collections/{collection}/points/delete?wait=true"),
            WRITE_TIMEOUT,
        )
        .json(&json!({ "filter": filter })),
        "delete",
    )
    .await
}

pub async fn set_payload_by_filter(
    client: &reqwest::Client,
    collection: &str,
    payload: &Value,
    filter: Value,
) -> Result<(), String> {
    send_for_status(
        request(
            client,
            reqwest::Method::POST,
            &format!("collections/{collection}/points/payload?wait=true"),
            WRITE_TIMEOUT,
        )
        .json(&json!({ "payload": payload, "filter": filter })),
        "set_payload",
    )
    .await
}

/// `{"must": [{"key": "<key>", "match": {"value": <value>}}]}`.
pub fn match_filter(key: &str, value: Value) -> Value {
    json!({ "must": [{ "key": key, "match": { "value": value } }] })
}

/// Does the collection hold any vector for this file?
///
/// Used by the reconcile worker to tell "this file was never indexed" from
/// "this file was indexed before we started recording that we had", which is
/// every file in an existing deployment the first time the worker runs. An
/// approximate count is enough — the question is zero or not-zero — so this
/// asks Qdrant to count rather than to return points.
pub async fn has_vectors_for(client: &reqwest::Client, file_uuid: &str) -> Result<bool, String> {
    let body = json!({
        "filter": { "must": [{ "key": "uuid", "match": { "value": file_uuid } }] },
        "exact": false,
    });
    let mut request = client
        .post(format!(
            "{}/collections/{}/points/count",
            url(),
            collection_name()
        ))
        .json(&body)
        .timeout(PROBE_TIMEOUT);
    if let Some(key) = api_key() {
        request = request.header("api-key", key);
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("Qdrant count request failed: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(format!("Qdrant count failed: HTTP {status}: {body}"));
    }
    let payload: serde_json::Value = response.json().await.map_err(|error| error.to_string())?;
    let count = payload
        .get("result")
        .and_then(|result| result.get("count"))
        .and_then(serde_json::Value::as_u64)
        .ok_or_else(|| "Qdrant count returned an unexpected response".to_string())?;
    Ok(count > 0)
}

#[cfg(test)]
mod tests {
    use super::first_hit_per_group;
    use serde_json::json;

    #[test]
    fn each_group_contributes_its_best_hit_once_and_in_order() {
        let payload = json!({ "result": { "groups": [
            { "id": 100, "hits": [
                { "id": "a", "score": 0.9, "payload": { "ino": 100, "frame_ms": 40000 } },
                { "id": "b", "score": 0.8, "payload": { "ino": 100, "frame_ms": 1000 } },
            ]},
            { "id": 200, "hits": [] },
            { "id": 300, "hits": [ { "id": "c", "score": 0.5, "payload": { "ino": 300 } } ] },
        ]}});
        let hits = first_hit_per_group(&payload).expect("groups");
        let ids: Vec<&str> = hits.iter().filter_map(|hit| hit["id"].as_str()).collect();
        assert_eq!(ids, vec!["a", "c"]);
    }

    #[test]
    fn a_response_without_groups_is_an_error_not_an_empty_answer() {
        assert!(first_hit_per_group(&json!({ "result": { "points": [] } })).is_err());
    }
}
