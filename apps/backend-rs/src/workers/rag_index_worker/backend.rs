//! The HTTP client for the main backend, and the index event log it writes through.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

#[derive(Debug, Clone)]
pub(super) struct BackendClient {
    pub(super) client: reqwest::Client,
    pub(super) base_url: String,
    /// Credential for the service this client points at.
    pub(super) internal_token: Option<String>,
    /// Credential for calls to *AI* services (Ollama, whisper, yomitoku,
    /// face/CLIP), which may live on a separate node.
    ///
    /// This worker talks to two different trust domains with one struct in
    /// scope: our own backend, where the full `FS_INTERNAL_API_TOKEN` is
    /// required and lets the caller pick a uid, and AI endpoints, which only
    /// ever get `FS_AI_INTERNAL_API_TOKEN` (remaining.md 12). Keeping both
    /// here means an AI call site says which one it means instead of reaching
    /// for whatever token happens to be nearest.
    pub(super) ai_token: Option<String>,
    /// Latched once a worker answers 415 to a multipart upload, so the rest
    /// of the process goes straight to the base64 JSON shape.
    multipart_unsupported: std::sync::Arc<std::sync::atomic::AtomicBool>,
    /// The uid the listener at `base_url` must belong to, on the loopback,
    /// before a request leaves with the credential (SE-80). Only the client
    /// of our own backend asks: the AI services are other uids' and carry
    /// the AI token.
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
    let mut parts = vec!["service=AI_index".to_string()];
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
    pub(super) fn new(base_url: String, internal_token: Option<String>) -> Result<Self, String> {
        // Redirects are not followed (security-review-2026-10-12.md SE-43,
        // after SR-67 in common::http::ai_client_builder). reqwest follows
        // them to any host and port, keeps `X-Internal-Token` and
        // `X-User-ID` (only Authorization and Cookie are dropped across
        // hosts) and, for 307/308, sends the body again. The AI service this
        // client points at (yomitoku, on another node if so set) could so
        // turn the worker's requests, with the AI token, at the services on
        // the main node's loopback. Neither our backend nor an AI service
        // redirects; a 3xx is an error the caller sees.
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .pool_idle_timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self {
            client,
            base_url: base_url.trim().trim_end_matches('/').to_string(),
            internal_token,
            ai_token: crate::common::http::ai_internal_api_token_from_env(),
            multipart_unsupported: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
            listener_owner: None,
        })
    }

    /// Sends nothing, token or body, to a loopback listener that is not
    /// `uid`'s: the backend's port is free while it restarts, and any uid
    /// can take it (security-review-2026-10-12.md SE-80).
    pub(super) fn requiring_listener_owner(mut self, uid: u32) -> Self {
        self.listener_owner = Some(uid);
        self
    }

    pub(super) fn url(&self, path: &str) -> String {
        format!(
            "{}/{}",
            self.base_url.trim_end_matches('/'),
            path.trim_start_matches('/')
        )
    }

    pub(super) fn request(&self, method: reqwest::Method, path: &str) -> Result<reqwest::RequestBuilder, String> {
        if let Some(owner) = self.listener_owner {
            crate::common::loopback_owner::require_listener_owner(&self.base_url, owner)
                .map_err(|reason| format!("not sending to {}: {reason}", self.base_url))?;
        }
        let mut request = self.client.request(method, self.url(path));
        request = request.header("X-User-ID", "0");
        if let Some(token) = &self.internal_token {
            request = request.header("X-Internal-Token", token);
        }
        Ok(request)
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
        refuse_if_too_large(response.content_length(), crate::common::scratch::free_bytes(&dir))
            .map_err(|error| format!("GET {path}: {error} at {}", dir.display()))?;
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
    /// and makes the receiver's peak memory about 2.33x the original
    /// (remaining.md W-20). An AI node is provisioned separately from the
    /// backend, though, so a worker on the old code — or one whose venv
    /// predates `python-multipart` — still has to work: it answers 415 and
    /// this retries as JSON once, remembering the answer so the cost is one
    /// wasted request per process, not per image. `json_fallback` is a
    /// closure so the base64 encoding never runs on the normal path.
    pub(super) async fn post_multipart_value(
        &self,
        path: &str,
        form: impl Fn() -> reqwest::multipart::Form,
        json_fallback: impl Fn() -> Value,
        timeout: Duration,
    ) -> Result<Option<Value>, String> {
        if self.multipart_unsupported.load(std::sync::atomic::Ordering::Relaxed) {
            return self.post_json_value(path, &json_fallback(), timeout).await;
        }
        let response = self
            .request(reqwest::Method::POST, path)?
            .timeout(timeout)
            .multipart(form())
            .send()
            .await
            .map_err(|error| error.to_string())?;
        let status = response.status();
        if status == reqwest::StatusCode::UNSUPPORTED_MEDIA_TYPE {
            tracing::info!(
                source = "RAG",
                path,
                "AI worker does not accept multipart uploads; using base64 JSON for the rest of this process"
            );
            self.multipart_unsupported
                .store(true, std::sync::atomic::Ordering::Relaxed);
            return self.post_json_value(path, &json_fallback(), timeout).await;
        }
        read_post_reply(path, response).await
    }

    pub(super) async fn claim_task(
        &self,
        queues: &[&str],
        worker_id: &str,
        lease_seconds: u64,
    ) -> Result<Option<Task>, String> {
        self.claim_task_waiting(queues, worker_id, lease_seconds, 0).await
    }

    /// `claim_task`, but the server holds the request open for up to
    /// `wait_seconds` while the queue is empty (remaining.md W-21). The
    /// request timeout has to outlast that wait.
    pub(super) async fn claim_task_waiting(
        &self,
        queues: &[&str],
        worker_id: &str,
        lease_seconds: u64,
        wait_seconds: u64,
    ) -> Result<Option<Task>, String> {
        let body = json!({
            "queues": queues,
            "worker_id": worker_id,
            "lease_seconds": lease_seconds,
            "wait_seconds": wait_seconds,
        });
        match self
            .post_json_value("tasks/claim", &body, Duration::from_secs(30 + wait_seconds))
            .await?
        {
            Some(value) => serde_json::from_value::<Task>(value)
                .map(Some)
                .map_err(|error| format!("failed to parse claimed task: {error}")),
            None => Ok(None),
        }
    }

    /// Ack a task. `indexed` is the (size, mtime_ns) the file had when the
    /// worker read it, so the backend stamps `rag_index_state` with what was
    /// indexed rather than with whatever the inode says now.
    pub(super) async fn complete_task(
        &self,
        task_id: &str,
        indexed: Option<(u64, i64)>,
        status: super::IndexAckStatus,
    ) -> Result<(), String> {
        let mut body = json!({"id": task_id});
        match status {
            super::IndexAckStatus::Ok => {}
            super::IndexAckStatus::Partial => body["status"] = json!("partial"),
            super::IndexAckStatus::Skipped => body["status"] = json!("skipped"),
        }
        if let Some((size, mtime_ns)) = indexed {
            body["indexed_size"] = json!(size);
            body["indexed_mtime_ns"] = json!(mtime_ns);
        }
        self.post_json("tasks/complete", &body, Duration::from_secs(30))
            .await
            .map(|_| ())
    }

    pub(super) async fn fail_task(
        &self,
        task_id: &str,
        error_message: &str,
        requeue: bool,
    ) -> Result<(), String> {
        self.post_json(
            "tasks/fail",
            &json!({"id": task_id, "error": error_message, "requeue": requeue}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    /// attempt を消費せずタスクをキューへ返す (到達不能なサービス待ち用)。
    pub(super) async fn release_task(&self, task_id: &str, delay_seconds: u64) -> Result<(), String> {
        self.post_json(
            "tasks/release",
            &json!({"id": task_id, "delay_seconds": delay_seconds}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    pub(super) async fn heartbeat_tasks(
        &self,
        task_ids: &[String],
        worker_id: &str,
        lease_seconds: u64,
    ) -> Result<(), String> {
        self.post_json(
            "tasks/heartbeat",
            &json!({"ids": task_ids, "worker_id": worker_id, "lease_seconds": lease_seconds}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    /// Take the exclusive slot for a resource group (gpu1, remote1, ...);
    /// a group is one physical resource, so concurrency is always 1.
    pub(super) async fn acquire_group_slot(
        &self,
        group: &str,
        holder: &str,
        lease_seconds: u64,
    ) -> Result<bool, String> {
        let value = self
            .post_json_value(
                "tasks/slots/acquire",
                &json!({"group": group, "holder": holder, "lease_seconds": lease_seconds}),
                Duration::from_secs(30),
            )
            .await?;
        Ok(value
            .as_ref()
            .and_then(|value| value.get("granted"))
            .and_then(Value::as_bool)
            .unwrap_or(false))
    }

    pub(super) async fn release_group_slot(&self, group: &str, holder: &str) -> Result<(), String> {
        self.post_json(
            "tasks/slots/release",
            &json!({"group": group, "holder": holder}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    pub(super) async fn spawn_children(
        &self,
        parent_id: &str,
        children: &[(String, Task)],
    ) -> Result<(), String> {
        let children: Vec<Value> = children
            .iter()
            .map(|(queue, task)| json!({"queue": queue, "task": task}))
            .collect();
        self.post_json(
            "tasks/spawn-children",
            &json!({"parent_id": parent_id, "children": children}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    pub(super) async fn complete_child(&self, child_id: &str, result: &Value) -> Result<(), String> {
        self.post_json(
            "tasks/complete-child",
            &json!({"id": child_id, "result": result}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    pub(super) async fn child_results(&self, parent_id: &str) -> Result<Vec<(String, Value)>, String> {
        let value = self
            .get_json(&format!("tasks/results?id={parent_id}"))
            .await?
            .unwrap_or(Value::Null);
        Ok(value
            .as_array()
            .map(|rows| {
                rows.iter()
                    .filter_map(|row| {
                        let kind = row.get("kind")?.as_str()?.to_string();
                        let result = row.get("result").cloned().unwrap_or(Value::Null);
                        Some((kind, result))
                    })
                    .collect()
            })
            .unwrap_or_default())
    }

    /// Publish (or clear) this worker's "yielded" marker: the batch slot is
    /// still held, but the GPU itself has been handed to interactive chat.
    pub(super) async fn set_gpu_yield(
        &self,
        group: &str,
        holder: &str,
        yielded: bool,
        lease_seconds: u64,
    ) -> Result<(), String> {
        self.post_json(
            "tasks/gpu-yield",
            &json!({"group": group, "holder": holder, "yielded": yielded, "lease_seconds": lease_seconds}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    /// Whether an interactive priority claim (AI chat) is live for the GPU
    /// group. Treated as inactive on transport errors so indexing never
    /// deadlocks on a broken backend.
    pub(super) async fn gpu_priority_active(&self, group: &str) -> bool {
        match self
            .get_json(&format!("tasks/priority?group={group}"))
            .await
        {
            Ok(Some(value)) => value
                .get("active")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            _ => false,
        }
    }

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
    pub(super) async fn post_log(
        &self,
        file_uuid: Option<&str>,
        action: &str,
        path: &str,
        status: i32,
        detail: &str,
    ) {
        let payload = json!({
            "uid": 0,
            "file_uuid": file_uuid,
            "action": action,
            "path": path,
            "status": status,
            "detail": detail,
        });
        let _ = self
            .post_json("logs", &payload, Duration::from_secs(2))
            .await;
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
        let size = inode_value.get("size").and_then(Value::as_u64).unwrap_or(0);
        // `mtime_ns` sits next to `virtual_path` (the inode's own `mtime` is
        // milliseconds). Older backends do not send it; 0 then never matches
        // a recorded state, so the freshness skip simply does not fire.
        let mtime_ns = value.get("mtime_ns").and_then(Value::as_i64).unwrap_or(0);
        let index_state = value.get("rag_index_state").and_then(|state| {
            Some(RecordedIndexState {
                status: state.get("status")?.as_str()?.to_string(),
                indexed_size: state.get("indexed_size")?.as_u64()?,
                indexed_mtime_ns: state.get("indexed_mtime_ns")?.as_i64()?,
            })
        });

        Ok(Some(ResolvedMetadata {
            filename,
            path,
            owner_uid,
            acl_principals,
            size,
            mtime_ns,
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
    /// throwing most of them away (remaining.md 7).
    pub(super) owner_uid: u64,
    pub(super) acl_principals: Vec<String>,
    /// Size and mtime (ns) the backend reported when the task started. Echoed
    /// back with the ack so `rag_index_state` records what was actually read.
    pub(super) size: u64,
    pub(super) mtime_ns: i64,
    /// What `rag_index_state` already says about this blob, if anything.
    pub(super) index_state: Option<RecordedIndexState>,
}

/// The backend's record of the last index run for a blob.
pub(super) struct RecordedIndexState {
    pub(super) status: String,
    pub(super) indexed_size: u64,
    pub(super) indexed_mtime_ns: i64,
}

impl ResolvedMetadata {
    /// The file's bytes are the ones the last successful run indexed.
    pub(super) fn is_indexed_and_current(&self) -> bool {
        self.mtime_ns != 0
            && self.index_state.as_ref().is_some_and(|state| {
                state.status == "ok"
                    && state.indexed_size == self.size
                    && state.indexed_mtime_ns == self.mtime_ns
            })
    }
}

/// The inode fields of a `metadata/uuid/...` response.
///
/// The backend serializes `InodeMetadataResponse` with the inode flattened,
/// so the fields sit at the top level next to `virtual_path` — but the shape
/// with a nested `inode` object is what the struct reads like, and this
/// module's filename lookup already tolerates both. Keep both accepted here
/// too: reading the wrong one silently yields "no owner, no ACL", which fails
/// open into "let the post-filter sort it out" rather than loudly.
pub(super) fn inode_object(value: &Value) -> &Value {
    match value.get("inode") {
        Some(inode) if inode.is_object() => inode,
        _ => value,
    }
}

/// Principals with read access, derived from the inode JSON the backend
/// returns. Deliberately *permissive*: this only narrows the candidate set,
/// and `resolve_current_projection` remains the authority on visibility, so
/// an over-broad answer costs recall-free work while a too-narrow one would
/// hide files. Admins, ghost traversal and the physical-storage bypass are
/// not represented here at all — the search simply skips the filter for
/// callers those apply to.
pub(super) fn read_principals(inode: &Value) -> Vec<String> {
    // The owner always sees its own file, whatever the mode (PA-130).
    let mut principals = Vec::new();
    if let Some(owner) = inode.get("owner_uid").and_then(Value::as_u64) {
        principals.push(owner.to_string());
    }
    if let Some(entries) = inode
        .get("acl")
        .and_then(|acl| acl.get("entries"))
        .and_then(Value::as_object)
    {
        for (principal, perms) in entries {
            let can_read = perms
                .as_array()
                .map(|perms| {
                    perms
                        .iter()
                        .any(|perm| perm.as_str() == Some("Read"))
                })
                .unwrap_or(false);
            if can_read && !principals.contains(principal) {
                principals.push(principal.clone());
            }
        }
    }
    principals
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
    let target = normalized_target(filename, file_uuid);
    let detail = build_index_log_detail(file_uuid, filename, path, task_id, stage, extra);
    if status == 0 {
        tracing::info!(action = action.to_lowercase(), "AI index: {detail}");
    } else {
        tracing::error!(action = action.to_lowercase(), status, "AI index: {detail}");
    }
    backend
        .post_log(file_uuid, action, &target, status, &detail)
        .await;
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
        let backend = BackendClient::new(format!("http://{addr}"), None).unwrap();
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
        let client = || BackendClient::new(format!("http://{addr}"), Some("the-full-token".to_string())).unwrap();

        let squatted = client().requiring_listener_owner(me + 1);
        let error = squatted.get_json("files/x").await.unwrap_err();
        assert!(error.contains("not sending") && error.contains(&format!("uid {me}")), "{error}");
        assert!(squatted.post_json("files/x", &serde_json::json!({"a": 1}), Duration::from_secs(5)).await.is_err());
        assert!(squatted.download_to_temp("files/x", ".se80", Duration::from_secs(5)).await.is_err());
        assert!(seen.lock().unwrap().is_empty(), "the listener of another uid was sent a request");

        let backend = client().requiring_listener_owner(me);
        backend.get_json("files/x").await.unwrap();
        assert_eq!(seen.lock().unwrap().as_slice(), ["the-full-token"]);
        // The AI client of the same struct (no owner asked) is as it was.
        let ai = BackendClient::new(format!("http://{addr}"), Some("ai-token".to_string())).unwrap();
        ai.get_json("api/ai/status").await.unwrap();
        assert_eq!(seen.lock().unwrap().last().unwrap(), "ai-token");
    }

    /// SE-43: a 3xx from the service this client points at is handed back as
    /// an error, not followed with the token and `X-User-ID: 0` (and, for 307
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
        let client = BackendClient::new(format!("http://{addr}"), Some("ai-token".to_string())).unwrap();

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
        let backend = BackendClient::new(format!("http://{addr}"), None).unwrap();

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
        let backend = BackendClient::new(format!("http://{addr}"), None).unwrap();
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

        let server = endless_server::serve().await;
        let client = BackendClient::new(server.url.clone(), None).unwrap();
        let result = endless_server::within(client.post_multipart_value(
            "api/ai/ocr",
            || reqwest::multipart::Form::new().text("x", "y"),
            || json!({}),
            wait,
        ))
        .await;
        assert!(result.unwrap_err().contains("larger than"));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);

        let server = endless_server::serve().await;
        let client = BackendClient::new(server.url.clone(), None).unwrap();
        let result =
            endless_server::within(client.post_json_value("api/ai/load", &json!({}), wait)).await;
        assert!(result.unwrap_err().contains("larger than"));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);

        // The configuration the worker fetches from the main node.
        let server = endless_server::serve().await;
        let client = BackendClient::new(server.url.clone(), None).unwrap();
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
        let client = BackendClient::new(server.url.clone(), None).unwrap();
        let error = endless_server::within(client.post_multipart_value(
            "api/ai/ocr",
            || reqwest::multipart::Form::new().text("x", "y"),
            || json!({}),
            wait,
        ))
        .await
        .unwrap_err();
        assert!(error.starts_with("POST api/ai/ocr failed: HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

        let server = failing().await;
        let client = BackendClient::new(server.url.clone(), None).unwrap();
        let error = endless_server::within(client.post_json_value("api/ai/load", &json!({}), wait))
            .await
            .unwrap_err();
        assert!(error.starts_with("POST api/ai/load failed: HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

        let server = failing().await;
        let client = BackendClient::new(server.url.clone(), None).unwrap();
        let error = endless_server::within(client.post_json("tasks/complete", &json!({}), wait))
            .await
            .unwrap_err();
        assert!(error.starts_with("POST tasks/complete failed: HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

        let server = failing().await;
        let client = BackendClient::new(server.url.clone(), None).unwrap();
        let error = endless_server::within(client.get_json_with_timeout("config", wait))
            .await
            .unwrap_err();
        assert!(error.starts_with("GET config failed: HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

        // A document or an image is fetched up to 256 MiB; the text of its
        // failure is not.
        let limit = 40 * 1024 * 1024;
        let server = failing().await;
        let client = BackendClient::new(server.url.clone(), None).unwrap();
        let Err(error) = endless_server::within(client.get_bytes("files/x", wait, limit)).await else {
            panic!("a failed status is an error");
        };
        assert!(error.starts_with("GET files/x failed: HTTP 500"), "{error}");
        assert!(error.len() <= ERROR_BODY_MAX_BYTES + 200, "{}", error.len());
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

        let server = failing().await;
        let client = BackendClient::new(server.url.clone(), None).unwrap();
        let error = endless_server::within(client.get_bytes_prefix("files/x", wait, limit))
            .await
            .expect_err("a failed status is an error");
        assert!(error.starts_with("GET files/x failed: HTTP 500"), "{error}");
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);

        let server = failing().await;
        let client = BackendClient::new(server.url.clone(), None).unwrap();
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
        let client = BackendClient::new(format!("http://{addr}"), None).unwrap();
        let wait = Duration::from_secs(5);

        let value = client.post_json_value("any", &json!({}), wait).await.unwrap().unwrap();
        assert_eq!(value["ok"], true);
        let value = client
            .post_multipart_value("any", || reqwest::multipart::Form::new().text("x", "y"), || json!({}), wait)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(value["ok"], true);
        assert_eq!(client.get_json("any").await.unwrap().unwrap()["ok"], true);
        assert!(client.post_json_value("empty", &json!({}), wait).await.unwrap().is_none());
        let error = client.post_json_value("fail", &json!({}), wait).await.unwrap_err();
        assert_eq!(error, "POST fail failed: HTTP 502 Bad Gateway: upstream down");
        let error = client.get_json("fail").await.unwrap_err();
        assert_eq!(error, "GET fail failed: HTTP 502 Bad Gateway: upstream down");
    }
}
