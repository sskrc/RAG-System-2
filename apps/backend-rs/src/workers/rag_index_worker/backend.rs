//! The HTTP client for the main backend, and the index event log it writes through.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

#[derive(Debug, Clone)]
pub(super) struct BackendClient {
    /// Which credential the requests carry is the client's
    /// (`common::http::Clients`): `backend`, with the full
    /// `FS_INTERNAL_API_TOKEN` that lets the caller pick a uid.
    pub(super) client: reqwest::Client,
    pub(super) base_url: String,
    /// The uid the listener at `base_url` must belong to, on the loopback,
    /// before a request leaves with the credential (SE-80).
    listener_owner: Option<u32>,
}

pub(super) fn build_index_log_detail(
    file_uuid: Option<&str>,
    filename: Option<&str>,
    path: Option<&str>,
    task_id: Option<&str>,
    stage: Option<&str>,
    extra: Option<&str>,
) -> String {
    let mut parts = Vec::new();
    if let Some(stage) = stage {
        parts.push(format!("stage={stage}"));
    }
    if let Some(file_uuid) = file_uuid {
        parts.push(format!("uuid={file_uuid}"));
    }
    if let Some(filename) = filename {
        parts.push(format!("filename={filename}"));
    }
    if let Some(path) = path {
        parts.push(format!("path={path}"));
    }
    if let Some(task_id) = task_id {
        parts.push(format!("task_id={task_id}"));
    }
    if let Some(extra) = extra {
        parts.push(extra.to_string());
    }
    parts.join("; ")
}

pub(super) fn normalized_target(filename: Option<&str>, file_uuid: Option<&str>) -> String {
    filename
        .filter(|value| !value.trim().is_empty())
        .or(file_uuid)
        .unwrap_or("unknown")
        .to_string()
}

/// A download of `length` bytes does not fit in `free` bytes. Unknown on
/// either side is let through (the write fails on its own then).
fn refuse_if_too_large(length: Option<u64>, free: Option<u64>) -> Result<(), String> {
    match (length, free) {
        (Some(length), Some(free)) if length > free => {
            Err(format!("{length} bytes do not fit in the {free} bytes free"))
        }
        _ => Ok(()),
    }
}

/// Whether `written` bytes of a download are past what it may hold: the size
/// the response declared, else (a body with no Content-Length, which stops
/// only when the sender does) the bytes that were free when it began. Unknown
/// on both sides is let through.
fn past_budget(written: u64, declared: Option<u64>, free: Option<u64>) -> bool {
    declared.or(free).is_some_and(|limit| written > limit)
}

/// A body read whole by [`BackendClient::get_bytes`], or word that it was
/// past the limit and was not read.
pub(super) enum Fetched {
    Body(Vec<u8>, String),
    TooLarge,
}

/// Up to `max_bytes` of `response`'s body, its Content-Type, and whether the
/// body went on past them. A failed status is an error carrying the start of
/// its body (up to `ERROR_BODY_MAX_BYTES`, as the other readers here), not
/// `max_bytes` of it: the limit of a document is 256 MiB (SE-62).
async fn read_capped(
    path: &str,
    response: reqwest::Response,
    max_bytes: usize,
) -> Result<(Vec<u8>, String, bool), String> {
    let status = response.status();
    if !status.is_success() {
        let body = crate::common::http::read_error_body(response).await;
        return Err(format!("GET {path} failed: HTTP {status}: {body}"));
    }
    let body = crate::common::http::read_capped(response, max_bytes).await?;
    Ok((body.bytes, body.content_type, body.truncated))
}

/// What a POST was answered with, read up to `AI_RESPONSE_MAX_BYTES`: its
/// JSON, `None` for an empty body, or an error carrying the text of a failed
/// status (up to `ERROR_BODY_MAX_BYTES`). The wait for the answer is
/// minutes, and the AI service on the other end may be on another node: the
/// limit is what stops one that never ends it (SE-62).
async fn read_post_reply(path: &str, response: reqwest::Response) -> Result<Option<Value>, String> {
    let status = response.status();
    if !status.is_success() {
        let body = crate::common::http::read_error_body(response).await;
        return Err(format!("POST {path} failed: HTTP {status}: {body}"));
    }
    let text = crate::common::http::read_text_capped(response, crate::common::http::AI_RESPONSE_MAX_BYTES)
        .await
        .map_err(|error| format!("POST {path}: {error}"))?;
    if text.is_empty() {
        return Ok(None);
    }
    serde_json::from_str(&text).map(Some).map_err(|error| error.to_string())
}

impl BackendClient {
    /// The service at `base_url`, asked through `client`. No client follows a
    /// redirect (security-review-fixes-2026-10-12.md SE-43): what answers at
    /// `base_url` could otherwise turn the worker's requests, with the token,
    /// at the services on the main node's loopback.
    pub(super) fn new(base_url: String, client: reqwest::Client) -> Self {
        Self {
            client,
            base_url: base_url.trim().trim_end_matches('/').to_string(),
            listener_owner: None,
        }
    }

    /// Sends nothing, token or body, to a loopback listener that is not
    /// `uid`'s: the backend's port is free while it restarts, and any uid
    /// can take it (security-review-2026-10-12.md SE-80).
    pub(super) fn requiring_listener_owner(mut self, uid: u32) -> Self {
        self.listener_owner = Some(uid);
        self
    }

    pub(super) fn url(&self, path: &str) -> String {
        crate::common::http::join_url(&self.base_url, path)
    }

    pub(super) fn request(&self, method: reqwest::Method, path: &str) -> Result<reqwest::RequestBuilder, String> {
        if let Some(owner) = self.listener_owner {
            crate::common::loopback_owner::require_listener_owner(&self.base_url, owner)
                .map_err(|reason| format!("not sending to {}: {reason}", self.base_url))?;
        }
        Ok(self.client.request(method, self.url(path)))
    }

    pub(super) async fn get_json(&self, path: &str) -> Result<Option<Value>, String> {
        self.get_json_with_timeout(path, Duration::from_secs(30)).await
    }

    pub(super) async fn get_json_with_timeout(
        &self,
        path: &str,
        timeout: Duration,
    ) -> Result<Option<Value>, String> {
        let response = self
            .request(reqwest::Method::GET, path)?
            .timeout(timeout)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        // 204 is "nothing here", same as 404 for every caller of this: the
        // body is empty, so parsing it as JSON would fail instead.
        if matches!(
            response.status(),
            reqwest::StatusCode::NOT_FOUND | reqwest::StatusCode::NO_CONTENT
        ) {
            return Ok(None);
        }
        let status = response.status();
        if !status.is_success() {
            let body = crate::common::http::read_error_body(response).await;
            return Err(format!("GET {path} failed: HTTP {status}: {body}"));
        }
        // The main node's answers, and the configuration a worker fetches
        // from an AI node's gateway: read up to a limit (SE-62).
        let body = crate::common::http::read_json_capped(response, crate::common::http::AI_RESPONSE_MAX_BYTES)
            .await
            .map_err(|error| format!("GET {path}: {error}"))?;
        Ok(Some(body))
    }

    /// GET `path` whole, or [`Fetched::TooLarge`] for a body past
    /// `max_bytes`: by its Content-Length before any of it is read, or as it
    /// streams. A document or an image was read into memory whatever its
    /// size (security-review-2026-10-06.md SR-30).
    pub(super) async fn get_bytes(
        &self,
        path: &str,
        timeout: Duration,
        max_bytes: usize,
    ) -> Result<Option<Fetched>, String> {
        let Some(response) = self.get_response(path, timeout).await? else {
            return Ok(None);
        };
        if response.status().is_success()
            && response.content_length().is_some_and(|length| length > max_bytes as u64)
        {
            return Ok(Some(Fetched::TooLarge));
        }
        Ok(Some(match read_capped(path, response, max_bytes).await? {
            (_, _, true) => Fetched::TooLarge,
            (bytes, content_type, false) => Fetched::Body(bytes, content_type),
        }))
    }

    /// Like [`Self::get_bytes`], but stops reading after `max_bytes`. The
    /// flag says whether the body was cut short (PA-91): a multi-gigabyte
    /// log was read into memory whole before any of it was indexed.
    pub(super) async fn get_bytes_prefix(
        &self,
        path: &str,
        timeout: Duration,
        max_bytes: usize,
    ) -> Result<Option<(Vec<u8>, String, bool)>, String> {
        let Some(response) = self.get_response(path, timeout).await? else {
            return Ok(None);
        };
        read_capped(path, response, max_bytes).await.map(Some)
    }

    /// The response to GET `path`; `None` for a 404.
    async fn get_response(&self, path: &str, timeout: Duration) -> Result<Option<reqwest::Response>, String> {
        let response = self
            .request(reqwest::Method::GET, path)?
            .timeout(timeout)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        Ok(Some(response))
    }

    /// Download `path` to a scratch file in the index worker's working
    /// directory, removed when the returned guard is dropped.
    ///
    /// `idle` bounds how long the transfer may go without data, not its
    /// total length: a fixed 300-second budget cut every large video short
    /// on a slower link, and each cut left the partial file behind (PA-96).
    /// A download whose Content-Length is larger than the free space is
    /// refused before it starts. One without a length (chunked) is not
    /// checked: it stops at its own end or at the idle timeout, and a body
    /// that never ends writes to the scratch directory until it is full.
    /// The source is our own backend, at a listener checked for its owner
    /// (SE-80), which sends the file's size.
    pub(super) async fn download_to_temp(
        &self,
        path: &str,
        suffix: &str,
        idle: Duration,
    ) -> Result<Option<crate::common::scratch::ScratchPath>, String> {
        let response = tokio::time::timeout(idle, self.request(reqwest::Method::GET, path)?.send())
            .await
            .map_err(|_| format!("GET {path}: no response within {}s", idle.as_secs()))?
            .map_err(|error| error.to_string())?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let status = response.status();
        if !status.is_success() {
            let body = crate::common::http::read_error_body(response).await;
            return Err(format!("GET {path} failed: HTTP {status}: {body}"));
        }

        let dir = crate::common::scratch::work_dir(super::WORK_KIND);
        let declared = response.content_length();
        let free = crate::common::scratch::free_bytes(&dir);
        refuse_if_too_large(declared, free).map_err(|error| format!("GET {path}: {error} at {}", dir.display()))?;
        let mut written = 0u64;
        let scratch = crate::common::scratch::ScratchPath::new(
            dir.join(format!("rag-index-{}{}", Uuid::new_v4(), suffix)),
        );
        let mut file = fs::File::create(scratch.path())
            .await
            .map_err(|error| error.to_string())?;
        let mut stream = response.bytes_stream();
        loop {
            let chunk = match tokio::time::timeout(idle, stream.next()).await {
                Ok(Some(chunk)) => chunk.map_err(|error| error.to_string())?,
                Ok(None) => break,
                Err(_) => return Err(format!("GET {path}: no data for {}s", idle.as_secs())),
            };
            written += chunk.len() as u64;
            if past_budget(written, declared, free) {
                return Err(format!("GET {path}: the body is past {} bytes, what it declared or the room there was", declared.or(free).unwrap_or(0)));
            }
            file.write_all(&chunk)
                .await
                .map_err(|error| error.to_string())?;
        }
        file.flush().await.map_err(|error| error.to_string())?;
        Ok(Some(scratch))
    }

    pub(super) async fn post_json(
        &self,
        path: &str,
        payload: &Value,
        timeout: Duration,
    ) -> Result<bool, String> {
        let response = self
            .request(reqwest::Method::POST, path)?
            .timeout(timeout)
            .json(payload)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if !response.status().is_success() {
            let status = response.status();
            let body = crate::common::http::read_error_body(response).await;
            return Err(format!("POST {path} failed: HTTP {status}: {body}"));
        }
        Ok(true)
    }

    pub(super) async fn post_json_value(
        &self,
        path: &str,
        payload: &Value,
        timeout: Duration,
    ) -> Result<Option<Value>, String> {
        let response = self
            .request(reqwest::Method::POST, path)?
            .timeout(timeout)
            .json(payload)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        read_post_reply(path, response).await
    }

    /// POST a `multipart/form-data` body, falling back to `json_fallback`
    /// when the worker answers 415.
    ///
    /// Images used to travel as base64 inside JSON, which inflates them 33%
    /// and makes the receiver's peak memory about 2.33x the original.
    /// An AI node is provisioned separately from the
    /// backend, though, so a worker on the old code — or one whose venv
    /// predates `python-multipart` — still has to work: it answers 415 and
    /// this retries as JSON once, remembering the answer so the cost is one
    /// wasted request per process, not per image. `json_fallback` is a
    /// closure so the base64 encoding never runs on the normal path.
    pub(super) async fn push_summary_event(&self, file_uuid: &str, event: Value) {
        // Best effort, but not silent: a rejected event (PA-257 was a 422)
        // leaves the file's sidebar stuck on its previous state.
        if let Err(error) = self
            .post_json(
                &format!("files/{file_uuid}/summary/push"),
                &json!({ "event": event }),
                Duration::from_secs(2),
            )
            .await
        {
            tracing::warn!(file_uuid, %error, "summary event was not delivered");
        }
    }

    /// An audit row about `file_uuid`. The backend makes it the file's
    /// owner's row, or the system's (uid 0, admins only) when there is no
    /// file; this worker has no user of its own to write it as
    /// (security-review-2026-10-06.md SR-34).
    /// A step that failed on a file, for the app's log (`api::logs::post_log`).
    pub(super) async fn post_failure(&self, file_uuid: Option<&str>, step: &str, target: &str, detail: &str) {
        let payload = json!({
            "file_uuid": file_uuid,
            "step": step,
            "target": target,
            "detail": detail,
        });
        let _ = self.post_json("logs", &payload, Duration::from_secs(2)).await;
    }

    pub(super) async fn resolve_virtual_metadata(
        &self,
        file_uuid: &str,
    ) -> Result<Option<ResolvedMetadata>, String> {
        let Some(value) = self.get_json(&format!("metadata/uuid/{file_uuid}")).await? else {
            return Ok(None);
        };
        let inode = value.get("inode").and_then(Value::as_object);
        let filename = inode
            .and_then(|obj| obj.get("name"))
            .and_then(Value::as_str)
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .or_else(|| {
                value
                    .get("name")
                    .and_then(Value::as_str)
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty())
            });
        let path = value
            .get("virtual_path")
            .and_then(Value::as_str)
            .and_then(normalize_virtual_path)
            .or_else(|| {
                value
                    .get("path")
                    .and_then(Value::as_str)
                    .and_then(normalize_virtual_path)
            });

        let Some(filename) = filename else {
            return Ok(None);
        };
        let Some(path) = path else {
            return Ok(None);
        };
        let inode_value = inode_object(&value);
        let owner_uid = inode_value
            .get("owner_uid")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let acl_principals = read_principals(inode_value);
        let content_version = inode_value.get("content_version").and_then(Value::as_u64).unwrap_or(0);
        let index_state = value.get("rag_index_state").and_then(|state| {
            Some(RecordedIndexState {
                status: state.get("status")?.as_str()?.to_string(),
                indexed_version: state.get("indexed_version")?.as_u64()?,
                frames_superseded: state.get("frames_superseded").and_then(Value::as_bool).unwrap_or(false),
                unserved: state
                    .get("unserved")
                    .and_then(Value::as_array)
                    .map(|names| names.iter().filter_map(Value::as_str).filter_map(Stage::parse).collect())
                    .unwrap_or_default(),
            })
        });

        Ok(Some(ResolvedMetadata {
            filename,
            path,
            owner_uid,
            acl_principals,
            content_version,
            index_state,
        }))
    }

    pub(super) async fn get_media_metadata(&self, file_uuid: &str) -> Result<Option<Value>, String> {
        self.get_json(&format!("files/{file_uuid}/metadata/media"))
            .await
    }
}

pub(super) struct ResolvedMetadata {
    pub(super) filename: String,
    pub(super) path: String,
    /// Owner uid, and the principals allowed to READ the file ("*" included).
    /// Stored in the Qdrant payload so a search can narrow candidates to what
    /// the caller could plausibly see, instead of fetching `limit` hits and
    /// throwing most of them away.
    pub(super) owner_uid: u64,
    pub(super) acl_principals: Vec<String>,
    /// The content version the backend reported when the task started.
    /// Echoed back with the ack so `rag_index_state` records what was
    /// actually read.
    pub(super) content_version: u64,
    /// What `rag_index_state` already says about this blob, if anything.
    pub(super) index_state: Option<RecordedIndexState>,
}

/// The backend's record of the last index run for a blob.
pub(super) struct RecordedIndexState {
    pub(super) status: String,
    pub(super) indexed_version: u64,
    /// Its video frame captions came from an even spacing, and the photo
    /// index has the scenes now.
    pub(super) frames_superseded: bool,
    /// The stages it was asked for that no row served.
    pub(super) unserved: Vec<Stage>,
}

impl ResolvedMetadata {
    /// The file's bytes are the ones the last successful run indexed, and
    /// what it indexed is not superseded: a video described from an even
    /// spacing whose scenes have come since, or a stage it was indexed
    /// without, for want of a row, that a row of `stages` serves now
    /// (ai-feature-availability-2026-10-27.md). The reconcile pass asks the
    /// same of the record (`list_rag_stale_inos`).
    pub(super) fn is_indexed_and_current(&self, stages: &[crate::workers::rag_index_state::RagStage]) -> bool {
        self.index_state.as_ref().is_some_and(|state| {
            state.status == "ok"
                && state.indexed_version == self.content_version
                && !state.frames_superseded
                && !state.unserved.iter().any(|left| stages.iter().any(|rag| rag.stage == *left && rag.served))
        })
    }

    /// The stages the last run was indexed without.
    pub(super) fn recorded_unserved(&self) -> Vec<Stage> {
        self.index_state.as_ref().map(|state| state.unserved.clone()).unwrap_or_default()
    }
}

/// The backend's task queue and arbiter over HTTP, for this process of its
/// own (`services::task_queue::protocol`, `common::arbiter::protocol`).
impl BackendClient {
    /// POST one of the queue's or the arbiter's requests and parse its
    /// answer. The timeout
    /// outlasts the `wait_seconds` the server may hold the request open.
    async fn ask_queue<A: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        request: &impl serde::Serialize,
        wait_seconds: u64,
    ) -> QueueResult<A> {
        let body = serde_json::to_value(request).map_err(|error| error.to_string())?;
        let answer = self
            .post_json_value(path, &body, Duration::from_secs(30 + wait_seconds))
            .await?
            .ok_or_else(|| format!("{path}: no answer"))?;
        serde_json::from_value(answer).map_err(|error| format!("{path}: failed to parse the answer: {error}"))
    }

    /// POST one of the queue's requests that answers nothing.
    async fn tell_queue(&self, path: &str, request: &impl serde::Serialize) -> QueueResult<()> {
        let body = serde_json::to_value(request).map_err(|error| error.to_string())?;
        self.post_json(path, &body, Duration::from_secs(30)).await.map(|_| ())
    }

    /// GET one of the queue's answers, with its query.
    async fn read_queue<A: serde::de::DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, String)],
        wait_seconds: u64,
    ) -> QueueResult<A> {
        let query = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(query).finish();
        let answer = self
            .get_json_with_timeout(&format!("{path}?{query}"), Duration::from_secs(30 + wait_seconds))
            .await?
            .ok_or_else(|| format!("{path}: no answer"))?;
        serde_json::from_value(answer).map_err(|error| format!("{path}: failed to parse the answer: {error}"))
    }
}

#[async_trait::async_trait]
impl QueueClient for BackendClient {
    async fn claim(&self, request: &ClaimRequest) -> QueueResult<Vec<Task>> {
        self.ask_queue::<ClaimAnswer>(task_path::CLAIM, request, request.wait_seconds)
            .await
            .map(|answer| answer.tasks)
    }

    async fn wait(&self, request: &WaitRequest) -> QueueResult<bool> {
        self.ask_queue::<WaitAnswer>(task_path::WAIT, request, request.wait_seconds)
            .await
            .map(|answer| answer.ready)
    }

    async fn complete(&self, id: &str, ack: Ack) -> QueueResult<()> {
        self.tell_queue(task_path::COMPLETE, &CompleteRequest { id: id.to_string(), ack }).await
    }

    async fn fail(&self, id: &str, failure: &StageFailure, requeue: bool) -> QueueResult<()> {
        let request = FailRequest { id: id.to_string(), failure: failure.clone(), requeue };
        self.tell_queue(task_path::FAIL, &request).await
    }

    async fn release(&self, ids: &[String], delay_seconds: u64) -> QueueResult<()> {
        self.tell_queue(task_path::RELEASE, &ReleaseRequest { ids: ids.to_vec(), delay_seconds }).await
    }

    async fn heartbeat(&self, ids: &[String], worker_id: &str, lease_seconds: u64) -> QueueResult<()> {
        let request = HeartbeatRequest { ids: ids.to_vec(), worker_id: worker_id.to_string(), lease_seconds };
        self.tell_queue(task_path::HEARTBEAT, &request).await
    }

    async fn reset_worker(&self, worker_id: &str) -> QueueResult<()> {
        self.tell_queue(task_path::RESET_WORKER, &ResetWorkerRequest { worker_id: worker_id.to_string() }).await
    }

    async fn spawn_children(&self, parent_id: &str, children: &[Task]) -> QueueResult<()> {
        let request = SpawnChildrenRequest { parent_id: parent_id.to_string(), children: children.to_vec() };
        self.tell_queue(task_path::SPAWN_CHILDREN, &request).await
    }

    async fn complete_child(&self, id: &str, result: &Value) -> QueueResult<()> {
        let request = CompleteChildRequest { id: id.to_string(), result: result.clone() };
        self.tell_queue(task_path::COMPLETE_CHILD, &request).await
    }

    async fn child_results(&self, parent_id: &str) -> QueueResult<Vec<ChildResult>> {
        self.read_queue(task_path::CHILD_RESULTS, &[("id", parent_id.to_string())], 0).await
    }
}

/// The backend's arbiter over HTTP: its GPU groups, for this process's
/// stage batches (`common::arbiter::protocol`).
#[async_trait::async_trait]
impl GpuClient for BackendClient {
    async fn acquire_gpu(&self, request: &GpuRequest) -> ArbiterResult<Option<String>> {
        self.ask_queue::<GpuGrant>(arbiter_path::GPU_ACQUIRE, request, request.wait_seconds)
            .await
            .map(|grant| grant.granted)
    }

    async fn renew_gpu(&self, group: &str, holder: &str, lease_seconds: u64) -> ArbiterResult<bool> {
        let request = GpuRenewRequest { group: group.to_string(), holder: holder.to_string(), lease_seconds };
        self.ask_queue::<GpuRenewed>(arbiter_path::GPU_RENEW, &request, 0).await.map(|answer| answer.renewed)
    }

    async fn release_gpu(&self, group: &str, holder: &str) -> ArbiterResult<()> {
        let request = GpuReleaseRequest { group: group.to_string(), holder: holder.to_string() };
        self.tell_queue(arbiter_path::GPU_RELEASE, &request).await
    }

    async fn wait_free(&self, groups: &[String], wait_seconds: u64) -> ArbiterResult<bool> {
        let request = GpuFreeRequest { groups: groups.to_vec(), wait_seconds };
        self.ask_queue::<GpuFree>(arbiter_path::GPU_FREE, &request, wait_seconds).await.map(|answer| answer.free)
    }

    async fn set_yielded(&self, group: &str, holder: &str, yielded: bool) -> ArbiterResult<()> {
        let request = GpuYieldRequest { group: group.to_string(), holder: holder.to_string(), yielded };
        self.tell_queue(arbiter_path::GPU_YIELDED, &request).await
    }

    async fn wait_claims_over(&self, group: &str, wait_seconds: u64) -> ArbiterResult<bool> {
        let pairs = [("group", group.to_string()), ("wait_seconds", wait_seconds.to_string())];
        self.read_queue::<GpuClaims>(arbiter_path::GPU_CLAIMS, &pairs, wait_seconds).await.map(|answer| answer.claimed)
    }

    async fn release_holder(&self, holder: &str) -> ArbiterResult<()> {
        self.tell_queue(arbiter_path::RELEASE_HOLDER, &ReleaseHolderRequest { holder: holder.to_string() }).await
    }

    async fn acquire_model(&self, request: &ModelRequest) -> ArbiterResult<Option<String>> {
        self.ask_queue::<ModelGrant>(arbiter_path::MODEL_ACQUIRE, request, request.wait_seconds).await.map(|grant| grant.use_id)
    }

    async fn renew_model(&self, use_id: &str, holder: &str, lease_seconds: u64) -> ArbiterResult<ModelRenewed> {
        let request = ModelRenewRequest { use_id: use_id.to_string(), holder: holder.to_string(), lease_seconds };
        self.ask_queue::<ModelRenewed>(arbiter_path::MODEL_RENEW, &request, 0).await
    }

    async fn release_model(&self, use_id: &str, holder: &str) -> ArbiterResult<()> {
        let request = ModelReleaseRequest { use_id: use_id.to_string(), holder: holder.to_string() };
        self.tell_queue(arbiter_path::MODEL_RELEASE, &request).await
    }
}

pub(super) fn inode_object(value: &Value) -> &Value {
    match value.get("inode") {
        Some(inode) if inode.is_object() => inode,
        _ => value,
    }
}

/// Who reads the file directly (`common::acl::readers`), from the inode JSON
/// the backend returns: its owner and ACL. `resolve_current_projection`
/// remains the authority on visibility; this is what a search filters the
/// points by first.
pub(super) fn read_principals(inode: &Value) -> Vec<String> {
    let Some(owner) = inode.get("owner_uid").and_then(Value::as_u64).and_then(|owner| u32::try_from(owner).ok()) else {
        return Vec::new();
    };
    #[derive(serde::Deserialize, Default)]
    struct Entries {
        #[serde(default)]
        entries: std::collections::HashMap<String, Vec<crate::common::inode::Permission>>,
    }
    let entries = inode.get("acl").cloned().and_then(|acl| serde_json::from_value::<Entries>(acl).ok()).unwrap_or_default();
    let acl = crate::common::inode::Acl { entries: entries.entries, ..Default::default() };
    crate::common::acl::readers_of(owner, &acl).into_iter().collect()
}

pub(super) async fn log_index_event(
    backend: &BackendClient,
    action: &str,
    file_uuid: Option<&str>,
    filename: Option<&str>,
    path: Option<&str>,
    task_id: Option<&str>,
    stage: Option<&str>,
    status: i32,
    extra: Option<&str>,
) {
    // The row names the file by its path when the worker knows it, as every
    // other row does.
    let target = path.map(str::to_string).unwrap_or_else(|| normalized_target(filename, file_uuid));
    let detail = build_index_log_detail(file_uuid, filename, path, task_id, stage, extra);
    let action = action.to_lowercase();
    // A step that went well is diagnostics, for this worker's journal; one
    // that failed leaves the file without part of its index, and is written
    // in the app's log too (`fsops::ops_log`).
    if status == 0 {
        tracing::info!(action, "AI index: {detail}");
    } else {
        tracing::error!(action, status, "AI index: {detail}");
        backend.post_failure(file_uuid, stage.unwrap_or(&action), &target, extra.unwrap_or(&action)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// PA-96: a transfer that stalls fails after `idle` and leaves no
    /// partial file; one larger than the free space is refused up front.
    #[tokio::test]
    async fn a_stalled_download_leaves_nothing_behind() {
        use axum::response::IntoResponse;
        let app = axum::Router::new().fallback(|| async {
            let stall = futures::stream::once(async { Ok::<_, std::io::Error>(axum::body::Bytes::from_static(b"first")) })
                .chain(futures::stream::pending());
            axum::body::Body::from_stream(stall).into_response()
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let backend = BackendClient::new(format!("http://{addr}"), crate::common::http::Clients::new(None).unwrap().support);
        let suffix = format!(".pa96-{}", Uuid::new_v4());
        let leftovers = || {
            std::fs::read_dir(crate::common::scratch::work_dir(super::super::WORK_KIND))
                .unwrap()
                .flatten()
                .filter(|entry| entry.file_name().to_string_lossy().ends_with(&suffix))
                .count()
        };

        let error = backend
            .download_to_temp("files/stall", &suffix, Duration::from_millis(300))
            .await
            .unwrap_err();
        assert!(error.contains("no data"), "{error}");
        assert_eq!(leftovers(), 0, "the partial file is removed");

        assert!(super::refuse_if_too_large(Some(10), Some(5)).is_err());
        assert!(super::refuse_if_too_large(Some(5), Some(10)).is_ok());
        assert!(super::refuse_if_too_large(None, Some(0)).is_ok());
    }

    /// A body with no Content-Length is held to the room that was free; one
    /// that declared a size is held to it.
    #[test]
    fn a_download_is_held_to_its_declared_size_or_the_free_room() {
        assert!(!super::past_budget(10, Some(10), Some(5)), "the declared size wins over the room");
        assert!(super::past_budget(11, Some(10), Some(100)));
        assert!(!super::past_budget(5, None, Some(5)));
        assert!(super::past_budget(6, None, Some(5)));
        assert!(!super::past_budget(u64::MAX, None, None), "nothing is known: the write fails on its own");
    }

    /// SE-80: the full token and the body go to the backend's port only when
    /// the listener there is the backend's uid (root's). A listener of
    /// another uid (the port is free while the backend restarts, and above
    /// 1024) is sent nothing. The uid is the test's own here, as the kernel's
    /// table names it.
    #[tokio::test]
    async fn the_full_token_goes_only_to_a_listener_of_the_backends_uid() {
        let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
        let record = seen.clone();
        let app = axum::Router::new().fallback(move |headers: axum::http::HeaderMap| {
            let record = record.clone();
            async move {
                let token = headers.get("x-internal-token").map(|token| token.to_str().unwrap().to_string());
                record.lock().unwrap().push(token.unwrap_or_default());
                "{}"
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let me = users::get_effective_uid();
        let client = || BackendClient::new(format!("http://{addr}"), crate::common::http::Clients::new(Some("the-full-token")).unwrap().backend);

        let squatted = client().requiring_listener_owner(me + 1);
        let error = squatted.get_json("files/x").await.unwrap_err();
        assert!(error.contains("not sending") && error.contains(&format!("uid {me}")), "{error}");
        assert!(squatted.post_json("files/x", &serde_json::json!({"a": 1}), Duration::from_secs(5)).await.is_err());
        assert!(squatted.download_to_temp("files/x", ".se80", Duration::from_secs(5)).await.is_err());
        assert!(seen.lock().unwrap().is_empty(), "the listener of another uid was sent a request");

        let backend = client().requiring_listener_owner(me);
        backend.get_json("files/x").await.unwrap();
        assert_eq!(seen.lock().unwrap().as_slice(), ["the-full-token"]);
    }

    /// SE-43: a 3xx from the service this client points at is handed back as
    /// an error, not followed with the token (and, for 307
    /// and 308, the body) to wherever its Location points. The target here
    /// stands for a service on the main node's loopback.
    #[tokio::test]
    async fn a_redirect_is_not_followed_with_the_token() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let hits = std::sync::Arc::new(AtomicUsize::new(0));
        let counted = hits.clone();
        let target = axum::Router::new().fallback(move |headers: axum::http::HeaderMap| {
            let counted = counted.clone();
            async move {
                assert!(headers.contains_key("x-internal-token"), "the target was reached");
                counted.fetch_add(1, Ordering::SeqCst);
                "{}"
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target_addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, target).await.unwrap() });
        let location = format!("http://{target_addr}/api/ai/unload");
        let app = axum::Router::new().fallback(move || {
            let location = location.clone();
            async move {
                let status = axum::http::StatusCode::TEMPORARY_REDIRECT;
                (status, [(axum::http::header::LOCATION, location)])
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = BackendClient::new(format!("http://{addr}"), crate::common::http::Clients::new(Some("the-full-token")).unwrap().backend);

        let error = client
            .post_json_value("api/ai/load", &serde_json::json!({}), Duration::from_secs(5))
            .await
            .unwrap_err();
        assert!(error.contains("307"), "{error}");
        assert!(client.post_json("api/ai/load", &serde_json::json!({}), Duration::from_secs(5)).await.is_err());
        assert!(client.get_json("api/ai/status").await.is_err());
        assert!(client.get_bytes("api/ai/status", Duration::from_secs(5), 4096).await.is_err());
        assert!(client.download_to_temp("api/ai/status", ".se43", Duration::from_secs(5)).await.is_err());
        assert_eq!(hits.load(Ordering::SeqCst), 0, "the redirect target was sent a request");
    }

    /// PA-91: the text index reads at most `max_bytes` of the body, and says
    /// when it stopped early.
    #[tokio::test]
    async fn a_body_past_the_cap_is_cut_and_flagged() {
        let app = axum::Router::new().fallback(|uri: axum::http::Uri| async move {
            let size = if uri.path().ends_with("big") { 100_000 } else { 10 };
            vec![b'a'; size]
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let backend = BackendClient::new(format!("http://{addr}"), crate::common::http::Clients::new(None).unwrap().support);

        let (bytes, _, truncated) = backend
            .get_bytes_prefix("files/big", Duration::from_secs(5), 4096)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(bytes.len(), 4096);
        assert!(truncated);
        let (bytes, _, truncated) = backend
            .get_bytes_prefix("files/small", Duration::from_secs(5), 4096)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(bytes.len(), 10);
        assert!(!truncated);
    }

    /// security-review-2026-10-06.md SR-30: a whole-body read refuses a body
    /// past its limit, by Content-Length or (streamed without one) as it
    /// arrives, instead of holding it all.
    #[tokio::test]
    async fn a_whole_body_past_the_limit_is_not_read() {
        let app = axum::Router::new().fallback(|uri: axum::http::Uri| async move {
            let size = if uri.path().contains("big") { 100_000 } else { 10 };
            if uri.path().ends_with("streamed") {
                let chunks = vec![Ok::<_, std::io::Error>(axum::body::Bytes::from(vec![b'a'; size]))];
                axum::body::Body::from_stream(futures::stream::iter(chunks))
            } else {
                axum::body::Body::from(vec![b'a'; size])
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let backend = BackendClient::new(format!("http://{addr}"), crate::common::http::Clients::new(None).unwrap().support);
        for path in ["files/big", "files/big-streamed"] {
            let fetched = backend.get_bytes(path, Duration::from_secs(5), 4096).await.unwrap();
            assert!(matches!(fetched, Some(Fetched::TooLarge)), "{path}");
        }
        for path in ["files/small", "files/small-streamed"] {
            let fetched = backend.get_bytes(path, Duration::from_secs(5), 4096).await.unwrap();
            assert!(matches!(fetched, Some(Fetched::Body(ref bytes, _)) if bytes.len() == 10), "{path}");
        }
    }

    #[test]
    fn read_principals_covers_owner_and_acl_readers() {
        let inode = json!({
            "owner_uid": 1001,
            "mode": 0o640,
            "acl": { "entries": {
                "1002": ["Read", "Write"],
                "1003": ["Write"],
                "*": ["Read"],
            }},
        });
        let mut principals = read_principals(&inode);
        principals.sort();
        assert_eq!(principals, vec!["*", "1001", "1002"]);
    }

    /// The owner sees its own file whatever the mode (`check_visible`,
    /// PA-130), so it stays listed after `chmod u-r`.
    #[test]
    fn an_owner_without_the_read_bit_is_still_listed() {
        let inode = json!({
            "owner_uid": 1001,
            "mode": 0o200,
            "acl": { "entries": {} },
        });
        assert_eq!(read_principals(&inode), vec!["1001".to_string()]);
    }

    /// The live response is flat (the inode is `#[serde(flatten)]`ed next to
    /// `virtual_path`). Reading a nested `inode` key that is not there is
    /// exactly the bug this guards against.
    #[test]
    fn inode_fields_are_found_in_both_response_shapes() {
        let flat = json!({
            "name": "a.txt",
            "owner_uid": 1000,
            "mode": 0o644,
            "acl": { "entries": {} },
            "virtual_path": "/a.txt",
        });
        assert_eq!(read_principals(inode_object(&flat)), vec!["1000".to_string()]);

        let nested = json!({
            "inode": { "name": "a.txt", "owner_uid": 1000, "mode": 0o644, "acl": { "entries": {} } },
            "virtual_path": "/a.txt",
        });
        assert_eq!(
            read_principals(inode_object(&nested)),
            vec!["1000".to_string()]
        );
    }

    #[test]
    fn a_missing_acl_is_not_an_error() {
        let inode = json!({ "owner_uid": 7, "mode": 0o644 });
        assert_eq!(read_principals(&inode), vec!["7".to_string()]);
        assert!(read_principals(&Value::Null).is_empty());
    }

    /// SE-62: what the AI worker (or our own backend) answers to this
    /// client's requests is read up to a limit. The OCR wait is five minutes
    /// and the model load ten; a worker on another node that never ends its
    /// answer was read for all of that, into this process's memory.
    #[tokio::test]
    async fn an_endless_reply_is_cut_at_the_limit() {
        use crate::common::http::{endless_server, AI_RESPONSE_MAX_BYTES};
        let wait = Duration::from_secs(60);

        // The OCR, through the AI services' client.
        let server = endless_server::serve().await;
        let ocr = crate::common::ai_service_client::AiService::new(crate::common::http::Clients::new(None).unwrap().ai, &server.url, None);
        let result = endless_server::within(ocr.ocr(b"png", "a.png", "image/png", "auto", wait)).await;
        assert!(result.unwrap_err().contains("larger than"));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);

        let server = endless_server::serve().await;
        let client = BackendClient::new(server.url.clone(), crate::common::http::Clients::new(None).unwrap().support);
        let result =
            endless_server::within(client.post_json_value("api/ai/load", &json!({}), wait)).await;
        assert!(result.unwrap_err().contains("larger than"));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);

        // The configuration the worker fetches from the main node.
        let server = endless_server::serve().await;
        let client = BackendClient::new(server.url.clone(), crate::common::http::Clients::new(None).unwrap().support);
        let result = endless_server::within(client.get_json_with_timeout("config", wait)).await;
        assert!(result.unwrap_err().contains("larger than"));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);
    }

    /// SE-62: the body of a failed answer is read for its message only.
    #[tokio::test]
    async fn an_endless_error_body_is_cut_at_the_error_limit() {
        use crate::common::http::{endless_server, ERROR_BODY_MAX_BYTES};
        let wait = Duration::from_secs(60);
        let failing = || endless_server::serve_with_status("500 Internal Server Error");

        let server = failing().await;
        let ocr = crate::common::ai_service_client::AiService::new(crate::common::http::Clients::new(None).unwrap().ai, &server.url, None);
        let error = endless_server::within(ocr.ocr(b"png", "a.png", "image/png", "auto", wait)).await.unwrap_err();
        assert!(error.starts_with("HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

        let server = failing().await;
        let client = BackendClient::new(server.url.clone(), crate::common::http::Clients::new(None).unwrap().support);
        let error = endless_server::within(client.post_json_value("api/ai/load", &json!({}), wait))
            .await
            .unwrap_err();
        assert!(error.starts_with("POST api/ai/load failed: HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

        let server = failing().await;
        let client = BackendClient::new(server.url.clone(), crate::common::http::Clients::new(None).unwrap().support);
        let error = endless_server::within(client.post_json("tasks/complete", &json!({}), wait))
            .await
            .unwrap_err();
        assert!(error.starts_with("POST tasks/complete failed: HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

        let server = failing().await;
        let client = BackendClient::new(server.url.clone(), crate::common::http::Clients::new(None).unwrap().support);
        let error = endless_server::within(client.get_json_with_timeout("config", wait))
            .await
            .unwrap_err();
        assert!(error.starts_with("GET config failed: HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

        // A document or an image is fetched up to 256 MiB; the text of its
        // failure is not.
        let limit = 40 * 1024 * 1024;
        let server = failing().await;
        let client = BackendClient::new(server.url.clone(), crate::common::http::Clients::new(None).unwrap().support);
        let Err(error) = endless_server::within(client.get_bytes("files/x", wait, limit)).await else {
            panic!("a failed status is an error");
        };
        assert!(error.starts_with("GET files/x failed: HTTP 500"), "{error}");
        assert!(error.len() <= ERROR_BODY_MAX_BYTES + 200, "{}", error.len());
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

        let server = failing().await;
        let client = BackendClient::new(server.url.clone(), crate::common::http::Clients::new(None).unwrap().support);
        let error = endless_server::within(client.get_bytes_prefix("files/x", wait, limit))
            .await
            .expect_err("a failed status is an error");
        assert!(error.starts_with("GET files/x failed: HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

        let server = failing().await;
        let client = BackendClient::new(server.url.clone(), crate::common::http::Clients::new(None).unwrap().support);
        let error = endless_server::within(client.download_to_temp(
            "files/x/content",
            ".se62",
            Duration::from_secs(30),
        ))
        .await
        .unwrap_err();
        assert!(error.starts_with("GET files/x/content failed: HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);
    }

    /// SE-62: a reply within the limit is read as before: JSON, an empty
    /// body (nothing) and a failure with its text.
    #[tokio::test]
    async fn a_reply_within_the_limit_is_read_as_before() {
        let app = axum::Router::new().fallback(|uri: axum::http::Uri| async move {
            match uri.path() {
                "/empty" => (axum::http::StatusCode::OK, String::new()),
                "/fail" => (axum::http::StatusCode::BAD_GATEWAY, "upstream down".to_string()),
                _ => (axum::http::StatusCode::OK, "{\"ok\":true}".to_string()),
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = BackendClient::new(format!("http://{addr}"), crate::common::http::Clients::new(None).unwrap().support);
        let wait = Duration::from_secs(5);

        let value = client.post_json_value("any", &json!({}), wait).await.unwrap().unwrap();
        assert_eq!(value["ok"], true);
        assert_eq!(client.get_json("any").await.unwrap().unwrap()["ok"], true);
        assert!(client.post_json_value("empty", &json!({}), wait).await.unwrap().is_none());
        let error = client.post_json_value("fail", &json!({}), wait).await.unwrap_err();
        assert_eq!(error, "POST fail failed: HTTP 502 Bad Gateway: upstream down");
        let error = client.get_json("fail").await.unwrap_err();
        assert_eq!(error, "GET fail failed: HTTP 502 Bad Gateway: upstream down");
    }
}
