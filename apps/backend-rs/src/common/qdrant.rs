//! The vector store, with one owner (architecture-review-qdrant-2026-10-18.md
//! AR-57): where it is, its key, its two collections, and every request the
//! backend and the index worker send it.
//!
//! There were two clients. The index worker wrote its own collection
//! creation, upsert, delete and payload update, and only its upsert was cut
//! into batches (PA-37). `QDRANT_URL`, `QDRANT_API_KEY` and
//! `RAG_COLLECTION_NAME` were read with their own defaults in five places: the
//! worker kept a trailing `/`, the summary read the collection with a default
//! of its own, and the health checks sent no key. [`QdrantConfig::from_env`]
//! is the one reading, and [`Qdrant`] the one client.

use crate::common::env::{env_optional_string, env_url};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

/// Qdrant answers vector searches in milliseconds; anything near this bound
/// means the service is wedged, and a search must never hang a request.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// Writes wait for the index, so they get the slack a read does not need.
const WRITE_TIMEOUT: Duration = Duration::from_secs(120);
/// An upsert waits for the index of up to [`UPSERT_BATCH`] points.
const UPSERT_TIMEOUT: Duration = Duration::from_secs(600);
/// Points per upsert request. A point is up to about 30KB (a 1024-dim vector
/// plus three trimmed text fields), so a batch stays well under Qdrant's 32MB
/// default request limit: one request holding every point of a large file
/// ran past it (PA-37).
pub const UPSERT_BATCH: usize = 256;
/// Points per scroll page: a long transcript runs to hundreds of units.
const SCROLL_PAGE: usize = 256;

/// The payload fields of the RAG collection a filter touches: `uuid` for
/// delete, set_payload and scroll, the two visibility hints the search
/// pre-filters on, and `modality` for the photo path. Without an index Qdrant
/// still answers, it just scans.
pub const RAG_PAYLOAD_INDEXES: &[(&str, &str)] = &[
    ("unit_index", "integer"),
    ("uuid", "keyword"),
    ("owner_uid", "integer"),
    ("acl_principals", "keyword"),
    ("modality", "keyword"),
];

/// Where the vector store is and what it holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QdrantConfig {
    pub url: String,
    pub api_key: Option<String>,
    /// One point per unit of a file (`RAG_COLLECTION_NAME`).
    pub rag_collection: String,
    /// One image vector per photo asset (`PHOTO_CLIP_COLLECTION_NAME`).
    ///
    /// Separate from the RAG collection on purpose: a RAG unit is a chunk of
    /// a file and a photo point is a whole asset, so they have different
    /// lifetimes, different ACL refresh points and — since the image encoder
    /// is not the text encoder — different dimensions. A named vector in one
    /// collection would tie all three together.
    pub photo_collection: String,
}

impl QdrantConfig {
    /// The one reading of the four variables.
    pub fn from_env() -> Self {
        Self {
            url: env_url("QDRANT_URL", &format!("http://127.0.0.1:{}", crate::common::setup_constants::get().qdrant_port))
                .trim_end_matches('/')
                .to_string(),
            api_key: env_optional_string("QDRANT_API_KEY"),
            rag_collection: env_optional_string("RAG_COLLECTION_NAME").unwrap_or_else(|| "rag_units_v3".to_string()),
            photo_collection: env_optional_string("PHOTO_CLIP_COLLECTION_NAME").unwrap_or_else(|| "photo_clip_v1".to_string()),
        }
    }
}

/// The vector store, asked through the support client (`Clients::support`),
/// which follows no redirect (security-review-fixes-2026-10-12.md SE-43):
/// reqwest keeps the `api-key` header across hosts and, for 307/308, sends
/// the chunks and vectors again.
#[derive(Debug, Clone)]
pub struct Qdrant {
    client: reqwest::Client,
    config: Arc<QdrantConfig>,
}

impl Qdrant {
    pub fn new(client: reqwest::Client, config: QdrantConfig) -> Self {
        Self { client, config: Arc::new(config) }
    }

    pub fn from_env(client: reqwest::Client) -> Self {
        Self::new(client, QdrantConfig::from_env())
    }

    pub fn url(&self) -> &str {
        &self.config.url
    }

    pub fn rag_collection(&self) -> &str {
        &self.config.rag_collection
    }

    pub fn photo_collection(&self) -> &str {
        &self.config.photo_collection
    }

    fn request(&self, method: reqwest::Method, path: &str, timeout: Duration) -> reqwest::RequestBuilder {
        let mut builder = self
            .client
            .request(method, format!("{}/{}", self.config.url, path.trim_start_matches('/')))
            .timeout(timeout);
        if let Some(key) = self.config.api_key.as_deref() {
            builder = builder.header("api-key", key);
        }
        builder
    }

    /// `GET /healthz` with the key, for the health screens.
    pub fn health_request(&self, timeout: Duration) -> reqwest::RequestBuilder {
        self.request(reqwest::Method::GET, "healthz", timeout)
    }

    /// Run one query against `collection`.
    ///
    /// `query` is whatever the Query API accepts: a bare vector, or a
    /// recommend form such as `{"nearest": <point id>}` for "more like this
    /// one". `fields` names the payload keys to return, `None` for all of
    /// them: a caller that reads a few keys of each hit should not pay for the
    /// rest of every unit's payload.
    pub async fn query_points(
        &self,
        collection: &str,
        query: Value,
        limit: usize,
        filter: Option<Value>,
        fields: Option<&[&str]>,
    ) -> Result<Vec<Value>, String> {
        let with_payload = fields.map_or(json!(true), |fields| json!(fields));
        let mut body = json!({ "query": query, "limit": limit, "with_payload": with_payload, "with_vector": false });
        if let Some(filter) = filter {
            body["filter"] = filter;
        }
        let payload = self.read(self.request(reqwest::Method::POST, &format!("collections/{collection}/points/query"), REQUEST_TIMEOUT).json(&body), "search").await?;
        payload
            .pointer("/result/points")
            .and_then(Value::as_array)
            .cloned()
            .ok_or_else(|| "Qdrant returned an unexpected search response".to_string())
    }

    /// One hit per group, best first.
    ///
    /// A video contributes one point per keyframe, so a plain query comes back
    /// as several moments of the same video and crowds every other asset out
    /// of the candidate set. Grouping by the asset folds them to one row and —
    /// unlike a multivector, whose combined score cannot say which sub-vector
    /// won — keeps the payload of the point that actually matched, which is
    /// where the timestamp comes from.
    pub async fn query_point_groups(
        &self,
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
        if let Some(filter) = filter {
            body["filter"] = filter;
        }
        let payload = self
            .read(self.request(reqwest::Method::POST, &format!("collections/{collection}/points/query/groups"), REQUEST_TIMEOUT).json(&body), "group search")
            .await?;
        first_hit_per_group(&payload)
    }

    /// The configured vector size of an existing collection, or `None` when
    /// the collection does not exist yet.
    pub async fn collection_vector_size(&self, collection: &str) -> Result<Option<usize>, String> {
        let response = self
            .request(reqwest::Method::GET, &format!("collections/{collection}"), REQUEST_TIMEOUT)
            .send()
            .await
            .map_err(|error| format!("Qdrant collection probe failed: {error}"))?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let payload = Self::payload(response, "collection probe").await?;
        Ok(payload.pointer("/result/config/params/vectors/size").and_then(Value::as_u64).map(|size| size as usize))
    }

    /// Create `collection` if it is absent and make sure the payload indexes a
    /// filter touches exist. Creating what is already there answers 409, which
    /// is success, so this is safe on every start.
    pub async fn ensure_collection(&self, collection: &str, vector_size: usize, payload_indexes: &[(&str, &str)]) -> Result<(), String> {
        self.send(
            self.request(reqwest::Method::PUT, &format!("collections/{collection}"), REQUEST_TIMEOUT)
                .json(&json!({ "vectors": { "size": vector_size, "distance": "Cosine" } })),
            "collection creation",
        )
        .await?;
        for (field_name, field_schema) in payload_indexes {
            self.send(
                self.request(reqwest::Method::PUT, &format!("collections/{collection}/index"), REQUEST_TIMEOUT)
                    .json(&json!({ "field_name": field_name, "field_schema": field_schema })),
                &format!("payload index creation for {field_name}"),
            )
            .await?;
        }
        Ok(())
    }

    /// `collection` made again, empty and with vectors of `vector_size`: what
    /// an index becomes when its embedding model changed.
    pub async fn recreate_collection(&self, collection: &str, vector_size: usize, payload_indexes: &[(&str, &str)]) -> Result<(), String> {
        let response = self
            .request(reqwest::Method::DELETE, &format!("collections/{collection}?timeout=60"), WRITE_TIMEOUT)
            .send()
            .await
            .map_err(|error| format!("Qdrant collection deletion failed: {error}"))?;
        if !response.status().is_success() && response.status() != reqwest::StatusCode::NOT_FOUND {
            let status = response.status();
            let body = crate::common::http::read_error_body(response).await;
            return Err(format!("Qdrant collection deletion failed: HTTP {status}: {body}"));
        }
        self.ensure_collection(collection, vector_size, payload_indexes).await
    }

    /// Upsert in batches of [`UPSERT_BATCH`] (PA-37).
    pub async fn upsert_points(&self, collection: &str, points: &[Value]) -> Result<(), String> {
        for batch in points.chunks(UPSERT_BATCH) {
            self.send(
                self.request(reqwest::Method::PUT, &format!("collections/{collection}/points?wait=true"), UPSERT_TIMEOUT)
                    .json(&json!({ "points": batch })),
                "upsert",
            )
            .await?;
        }
        Ok(())
    }

    pub async fn delete_by_filter(&self, collection: &str, filter: Value) -> Result<(), String> {
        self.send(
            self.request(reqwest::Method::POST, &format!("collections/{collection}/points/delete?wait=true"), WRITE_TIMEOUT)
                .json(&json!({ "filter": filter })),
            "delete",
        )
        .await
    }

    /// The points with these ids, gone (ids that are not there are not an error).
    pub async fn delete_by_ids(&self, collection: &str, ids: &[String]) -> Result<(), String> {
        self.send(
            self.request(reqwest::Method::POST, &format!("collections/{collection}/points/delete?wait=true"), WRITE_TIMEOUT)
                .json(&json!({ "points": ids })),
            "delete",
        )
        .await
    }

    /// Overwrite these payload keys on every point the filter selects,
    /// leaving vectors and the rest of the payload alone.
    pub async fn set_payload_by_filter(&self, collection: &str, payload: &Value, filter: Value) -> Result<(), String> {
        self.send(
            self.request(reqwest::Method::POST, &format!("collections/{collection}/points/payload?wait=true"), WRITE_TIMEOUT)
                .json(&json!({ "payload": payload, "filter": filter })),
            "set_payload",
        )
        .await
    }

    /// The points with these ids that `filter` also lets through (the caller's
    /// visibility), with their payload (all of it, or the keys of `fields`).
    /// An id that is not there, or is filtered out, is left out of the answer;
    /// the points come back without a score.
    pub async fn points_by_ids(&self, collection: &str, ids: &[String], filter: Option<Value>, fields: Option<&[&str]>) -> Result<Vec<Value>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut must = vec![json!({ "has_id": ids })];
        must.extend(filter);
        let with_payload = fields.map_or(json!(true), |fields| json!(fields));
        let body = json!({ "filter": { "must": must }, "limit": ids.len(), "with_payload": with_payload, "with_vector": false });
        self.scroll(collection, &body).await.map(|(points, _)| points)
    }

    /// One page of the points the filter selects, payload included, vectors
    /// excluded, and where the next page starts. `order_by` orders the page by
    /// a payload key.
    pub async fn scroll_page(
        &self,
        collection: &str,
        filter: Value,
        limit: usize,
        offset: Option<Value>,
        order_by: Option<Value>,
    ) -> Result<(Vec<Value>, Option<Value>), String> {
        let mut body = json!({ "filter": filter, "limit": limit, "with_payload": true, "with_vector": false });
        if let Some(offset) = offset {
            body["offset"] = offset;
        }
        if let Some(order_by) = order_by {
            body["order_by"] = order_by;
        }
        self.scroll(collection, &body).await
    }

    async fn scroll(&self, collection: &str, body: &Value) -> Result<(Vec<Value>, Option<Value>), String> {
        let payload = self
            .read(self.request(reqwest::Method::POST, &format!("collections/{collection}/points/scroll"), REQUEST_TIMEOUT).json(body), "scroll")
            .await?;
        let result = payload.get("result").cloned().unwrap_or(Value::Null);
        let points = result.get("points").and_then(Value::as_array).cloned().unwrap_or_default();
        let next = result.get("next_page_offset").cloned().filter(|offset| !offset.is_null());
        Ok((points, next))
    }

    /// The file uuids the RAG collection holds points for: every point, with
    /// only its `uuid` read.
    pub async fn rag_file_uuids(&self) -> Result<std::collections::BTreeSet<String>, String> {
        const PAGE: usize = 1000;
        let mut uuids = std::collections::BTreeSet::new();
        let mut offset = None;
        loop {
            let mut body = json!({ "limit": PAGE, "with_payload": ["uuid"], "with_vector": false });
            if let Some(offset) = offset {
                body["offset"] = offset;
            }
            let (page, next) = self.scroll(self.rag_collection(), &body).await?;
            uuids.extend(page.iter().filter_map(|point| point.pointer("/payload/uuid")?.as_str().map(str::to_string)));
            match next {
                Some(next) if page.len() == PAGE => offset = Some(next),
                _ => return Ok(uuids),
            }
        }
    }

    /// Every point the filter selects, page by page.
    pub async fn scroll_all(&self, collection: &str, filter: Value) -> Result<Vec<Value>, String> {
        let mut points = Vec::new();
        let mut offset = None;
        loop {
            let (page, next) = self.scroll_page(collection, filter.clone(), SCROLL_PAGE, offset, None).await?;
            let full = page.len() == SCROLL_PAGE;
            points.extend(page);
            match next {
                Some(next) if full => offset = Some(next),
                _ => return Ok(points),
            }
        }
    }

    /// How many points the filter selects, approximately: what a "zero or
    /// not" question needs.
    pub async fn count(&self, collection: &str, filter: Value) -> Result<u64, String> {
        let payload = self
            .read(
                self.request(reqwest::Method::POST, &format!("collections/{collection}/points/count"), REQUEST_TIMEOUT)
                    .json(&json!({ "filter": filter, "exact": false })),
                "count",
            )
            .await?;
        payload.pointer("/result/count").and_then(Value::as_u64).ok_or_else(|| "Qdrant count returned an unexpected response".to_string())
    }

    /// Make `points` the whole set stored in the RAG collection for
    /// `file_uuid`: upsert them, then delete the file's points that are not
    /// among them (PA-37).
    ///
    /// The old order — delete everything, then upsert — left the file with no
    /// vectors at all whenever the upsert failed, and a retry failed the same
    /// way. Point ids are derived from (uuid, unit index, unit type), so the
    /// upsert overwrites the units that still exist in place; the delete only
    /// drops the ones the new content no longer has. A failure part-way leaves
    /// old and new points side by side until the retry.
    pub async fn replace_file_points(&self, file_uuid: &str, points: &[Value]) -> Result<(), String> {
        self.upsert_points(self.rag_collection(), points).await?;
        let keep: Vec<Value> = points.iter().filter_map(|point| point.get("id").cloned()).collect();
        self.delete_by_filter(self.rag_collection(), stale_points_filter(file_uuid, keep.clone())).await?;
        // A video's frame captions were written by its owner, and before
        // SE-16 their metadata could set the payload's `uuid` to another
        // file's: a point with this file's id and that file's uuid, which the
        // filter above does not select. Its id is still a function of this
        // file, so it is found by that (SE-16, open-research-priority-fixes-2026-10-26.md).
        let has_frames = points.iter().any(|point| point.pointer("/payload/unit_type").and_then(Value::as_str) == Some(FRAME_CAPTION_UNIT_TYPE));
        if has_frames {
            let own: Vec<String> = (0..FRAME_CAPTION_UNITS_MAX as i64)
                .map(|index| rag_point_id(file_uuid, index, FRAME_CAPTION_UNIT_TYPE))
                .filter(|id| !keep.iter().any(|kept| kept.as_str() == Some(id.as_str())))
                .collect();
            for ids in own.chunks(2_000) {
                self.delete_by_ids(self.rag_collection(), ids).await?;
            }
        }
        Ok(())
    }

    /// Every point the RAG collection holds for `file_uuid`.
    pub async fn file_points(&self, file_uuid: &str) -> Result<Vec<Value>, String> {
        self.scroll_all(self.rag_collection(), file_filter(file_uuid)).await
    }

    /// Overwrite these payload keys on every point of `file_uuid`, leaving
    /// the vectors alone. This is what makes a rename or an ACL change cheap.
    pub async fn set_file_payload(&self, file_uuid: &str, payload: &Value) -> Result<(), String> {
        self.set_payload_by_filter(self.rag_collection(), payload, file_filter(file_uuid)).await
    }

    pub async fn delete_file_points(&self, file_uuid: &str) -> Result<(), String> {
        self.delete_by_filter(self.rag_collection(), file_filter(file_uuid)).await
    }

    /// Does the RAG collection hold any vector for this file? The reconcile
    /// worker tells "never indexed" from "indexed before the state was
    /// recorded" with it.
    pub async fn has_vectors_for(&self, file_uuid: &str) -> Result<bool, String> {
        Ok(self.count(self.rag_collection(), file_filter(file_uuid)).await? > 0)
    }

    /// The answer of a 2xx (a 409 is "already there", also fine), or why not.
    async fn send(&self, builder: reqwest::RequestBuilder, what: &str) -> Result<(), String> {
        let response = builder.send().await.map_err(|error| format!("Qdrant {what} failed: {error}"))?;
        let status = response.status();
        if !status.is_success() && status != reqwest::StatusCode::CONFLICT {
            let body = crate::common::http::read_error_body(response).await;
            return Err(format!("Qdrant {what} failed: HTTP {status}: {body}"));
        }
        Ok(())
    }

    async fn read(&self, builder: reqwest::RequestBuilder, what: &str) -> Result<Value, String> {
        let response = builder.send().await.map_err(|error| format!("Qdrant {what} failed: {error}"))?;
        Self::payload(response, what).await
    }

    async fn payload(response: reqwest::Response, what: &str) -> Result<Value, String> {
        let status = response.status();
        if !status.is_success() {
            let body = crate::common::http::read_error_body(response).await;
            return Err(format!("Qdrant {what} failed: HTTP {status}: {body}"));
        }
        crate::common::http::read_json_capped(response, crate::common::http::AI_RESPONSE_MAX_BYTES).await
    }
}

/// The unit type of a video's frame captions, and the most of them one video
/// holds (`POST .../metadata/frame-captions` takes no more).
pub const FRAME_CAPTION_UNIT_TYPE: &str = "video_frame_caption";
pub const FRAME_CAPTION_UNITS_MAX: usize = 4_000;

/// The id of one unit's point in the RAG collection: a function of the file
/// uuid, the unit's position and its type, so re-indexing the same file
/// overwrites its own points. The index worker writes it; the search
/// recomputes it from the payload and drops a hit whose id disagrees, because
/// a point whose payload names another file than the one it was made for is
/// not that file's text (security-review-fixes-2026-10-12.md SE-16).
pub fn rag_point_id(file_uuid: &str, unit_index: i64, unit_type: &str) -> String {
    uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_URL, format!("rag-v3:{file_uuid}:{unit_index}:{unit_type}").as_bytes()).to_string()
}

/// Narrow a search to the points the caller reads: the payload's readers
/// (`acl_principals`, `common::acl::readers`) meet the caller's names, or
/// the caller owns it. Every caller re-checks the surviving hits against
/// the live tree; this keeps a page from filling with what it will drop.
pub fn acl_prefilter(uid: u32) -> Value {
    json!({ "should": [
        { "key": "acl_principals", "match": { "any": crate::common::acl::Subject::of(uid).names() } },
        { "key": "owner_uid", "match": { "value": uid as u64 } },
    ] })
}

/// `{"must": [{"key": "<key>", "match": {"value": <value>}}]}`.
pub fn match_filter(key: &str, value: Value) -> Value {
    json!({ "must": [{ "key": key, "match": { "value": value } }] })
}

/// Every point of one file (`uuid` in the payload).
pub fn file_filter(file_uuid: &str) -> Value {
    match_filter("uuid", Value::String(file_uuid.to_string()))
}

/// The file's points other than `keep` (by point id).
fn stale_points_filter(file_uuid: &str, keep: Vec<Value>) -> Value {
    let mut filter = file_filter(file_uuid);
    if !keep.is_empty() {
        filter["must_not"] = json!([{ "has_id": keep }]);
    }
    filter
}

/// One hit per group, best group first: the shape `query_point_groups` hands
/// back. A video's keyframes are one group, so this is where a video stops
/// taking a candidate slot per frame.
fn first_hit_per_group(payload: &Value) -> Result<Vec<Value>, String> {
    let groups = payload
        .pointer("/result/groups")
        .and_then(Value::as_array)
        .ok_or_else(|| "Qdrant returned an unexpected group response".to_string())?;
    Ok(groups.iter().filter_map(|group| group.get("hits").and_then(Value::as_array)?.first().cloned()).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn qdrant_at(url: String, api_key: Option<&str>) -> Qdrant {
        Qdrant::new(
            crate::common::http::Clients::new(None).unwrap().support,
            QdrantConfig { url, api_key: api_key.map(str::to_string), rag_collection: "units".to_string(), photo_collection: "photos".to_string() },
        )
    }

    async fn serve(app: axum::Router) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}")
    }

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

    #[test]
    fn a_file_with_no_points_left_loses_all_of_them() {
        let filter = stale_points_filter("f1", Vec::new());
        assert!(filter.get("must_not").is_none());
        assert_eq!(filter, file_filter("f1"));
        assert_eq!(filter["must"][0]["key"], "uuid");
        assert_eq!(filter["must"][0]["match"]["value"], "f1");
    }

    /// SE-43: a 3xx from Qdrant is an error, not followed with the `api-key`
    /// (and the body) to wherever its Location points.
    #[tokio::test]
    async fn a_redirect_is_not_followed_with_the_api_key() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let hits = Arc::new(AtomicUsize::new(0));
        let counted = hits.clone();
        let target = serve(axum::Router::new().fallback(move || {
            let counted = counted.clone();
            async move {
                counted.fetch_add(1, Ordering::SeqCst);
                "{}"
            }
        }))
        .await;
        let location = format!("{target}/collections");
        let url = serve(axum::Router::new().fallback(move || {
            let location = location.clone();
            async move { (axum::http::StatusCode::TEMPORARY_REDIRECT, [(axum::http::header::LOCATION, location)]) }
        }))
        .await;
        let qdrant = qdrant_at(url, Some("qdrant-key"));
        assert!(qdrant.upsert_points("units", &[json!({"id": "a", "vector": [0.0, 0.0, 0.0], "payload": {}})]).await.is_err());
        assert_eq!(hits.load(Ordering::SeqCst), 0, "the redirect target was sent a request");
    }

    /// PA-37: a file's points go up in batches, and only then are the file's
    /// other points deleted — never everything first. The key goes with every
    /// request.
    #[tokio::test]
    async fn replacing_a_files_points_upserts_in_batches_before_deleting_the_rest() {
        use std::sync::Mutex;
        /// The path, the `api-key` and the body of each request.
        type Seen = Arc<Mutex<Vec<(String, Option<String>, Value)>>>;
        let seen: Seen = Arc::default();
        let recorder = seen.clone();
        let url = serve(axum::Router::new().fallback(move |uri: axum::http::Uri, headers: axum::http::HeaderMap, axum::Json(body): axum::Json<Value>| {
            let recorder = recorder.clone();
            async move {
                let key = headers.get("api-key").and_then(|value| value.to_str().ok()).map(str::to_string);
                recorder.lock().unwrap().push((uri.path().to_string(), key, body));
                axum::Json(json!({"status": "ok", "result": {}}))
            }
        }))
        .await;
        let qdrant = qdrant_at(url, Some("k"));
        let points: Vec<Value> = (0..UPSERT_BATCH + 10)
            .map(|index| json!({"id": rag_point_id("f1", index as i64, "text"), "vector": [0.0], "payload": {}}))
            .collect();
        qdrant.replace_file_points("f1", &points).await.unwrap();

        let seen = seen.lock().unwrap();
        let paths: Vec<&str> = seen.iter().map(|(path, _, _)| path.as_str()).collect();
        assert_eq!(paths, ["/collections/units/points", "/collections/units/points", "/collections/units/points/delete"]);
        assert!(seen.iter().all(|(_, key, _)| key.as_deref() == Some("k")));
        assert_eq!(seen[0].2["points"].as_array().unwrap().len(), UPSERT_BATCH);
        assert_eq!(seen[1].2["points"].as_array().unwrap().len(), 10);
        let filter = &seen[2].2["filter"];
        assert_eq!(filter["must"][0]["match"]["value"], "f1");
        let kept = filter["must_not"][0]["has_id"].as_array().unwrap();
        assert_eq!(kept.len(), points.len());
        assert_eq!(kept[0], points[0]["id"]);
    }

    /// SE-16: a video's frame captions could once be written with another
    /// file's uuid in their payload. Replacing the points of a video also
    /// deletes, by id, the ones the file's own frame-caption ids name past
    /// what it keeps; a file with no frame captions does not make the calls.
    #[tokio::test]
    async fn a_videos_points_with_its_ids_and_another_files_uuid_are_deleted_by_id() {
        use std::sync::Mutex;
        let seen: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
        let recorder = seen.clone();
        let url = serve(axum::Router::new().fallback(move |uri: axum::http::Uri, axum::Json(body): axum::Json<Value>| {
            let recorder = recorder.clone();
            async move {
                recorder.lock().unwrap().push((uri.path().to_string(), body));
                axum::Json(json!({"status": "ok", "result": {}}))
            }
        }))
        .await;
        let qdrant = qdrant_at(url, None);
        let frame = |index: i64| json!({"id": rag_point_id("v1", index, FRAME_CAPTION_UNIT_TYPE), "vector": [0.0], "payload": {"unit_type": FRAME_CAPTION_UNIT_TYPE}});
        qdrant.replace_file_points("v1", &[frame(0), frame(1)]).await.unwrap();
        let by_id: Vec<Value> = seen.lock().unwrap().iter().filter(|(_, body)| body.get("points").is_some_and(|ids| ids[0].is_string()) && body.get("filter").is_none()).map(|(_, body)| body.clone()).collect();
        let ids: Vec<&Value> = by_id.iter().flat_map(|body| body["points"].as_array().unwrap()).collect();
        assert_eq!(ids.len(), FRAME_CAPTION_UNITS_MAX - 2, "every id but the two kept");
        assert!(!ids.contains(&&frame(0)["id"]) && !ids.contains(&&frame(1)["id"]));
        assert!(ids.contains(&&json!(rag_point_id("v1", 2, FRAME_CAPTION_UNIT_TYPE))));

        seen.lock().unwrap().clear();
        let text = json!({"id": rag_point_id("t1", 0, "text"), "vector": [0.0], "payload": {"unit_type": "text"}});
        qdrant.replace_file_points("t1", &[text]).await.unwrap();
        let paths: Vec<String> = seen.lock().unwrap().iter().map(|(path, _)| path.clone()).collect();
        assert_eq!(paths, ["/collections/units/points", "/collections/units/points/delete"]);
    }

    /// The scroll follows its pages to the end.
    #[tokio::test]
    async fn every_point_of_a_file_is_read_page_by_page() {
        let url = serve(axum::Router::new().fallback(move |axum::Json(body): axum::Json<Value>| async move {
            let offset = body.get("offset").and_then(Value::as_u64).unwrap_or(0);
            let page: Vec<Value> = (0..if offset == 0 { SCROLL_PAGE } else { 3 }).map(|index| json!({"id": offset + index as u64})).collect();
            let next = if offset == 0 { json!(SCROLL_PAGE) } else { Value::Null };
            axum::Json(json!({"result": {"points": page, "next_page_offset": next}}))
        }))
        .await;
        let points = qdrant_at(url, None).file_points("f1").await.unwrap();
        assert_eq!(points.len(), SCROLL_PAGE + 3);
    }
}
