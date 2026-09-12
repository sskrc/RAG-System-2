//! The HTTP client for the main backend, and the index event log it writes through.
//!
//! Split out of the former single workers/rag_index_worker.rs (6,628 lines).

use super::*;

#[derive(Debug, Clone)]
pub(super) struct BackendClient {
    pub(super) client: reqwest::Client,
    pub(super) base_url: String,
    pub(super) internal_token: Option<String>,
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

impl BackendClient {
    pub(super) fn new(base_url: String, internal_token: Option<String>) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .pool_idle_timeout(Duration::from_secs(60))
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self {
            client,
            base_url: base_url.trim().trim_end_matches('/').to_string(),
            internal_token,
        })
    }

    pub(super) fn url(&self, path: &str) -> String {
        format!(
            "{}/{}",
            self.base_url.trim_end_matches('/'),
            path.trim_start_matches('/')
        )
    }

    pub(super) fn request(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        let mut request = self.client.request(method, self.url(path));
        request = request.header("X-User-ID", "0");
        if let Some(token) = &self.internal_token {
            request = request.header("X-Internal-Token", token);
        }
        request
    }

    pub(super) async fn get_json(&self, path: &str) -> Result<Option<Value>, String> {
        let response = self
            .request(reqwest::Method::GET, path)
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let status = response.status();
        let body: Value = response.json().await.map_err(|error| error.to_string())?;
        if !status.is_success() {
            return Err(format!("GET {path} failed: HTTP {status}: {body}"));
        }
        Ok(Some(body))
    }

    pub(super) async fn get_bytes(
        &self,
        path: &str,
        timeout: Duration,
    ) -> Result<Option<(Vec<u8>, String)>, String> {
        let response = self
            .request(reqwest::Method::GET, path)
            .timeout(timeout)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let status = response.status();
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_string();
        let bytes = response.bytes().await.map_err(|error| error.to_string())?;
        if !status.is_success() {
            return Err(format!(
                "GET {path} failed: HTTP {status}: {}",
                String::from_utf8_lossy(&bytes)
            ));
        }
        Ok(Some((bytes.to_vec(), content_type)))
    }

    pub(super) async fn download_to_temp(
        &self,
        path: &str,
        suffix: &str,
        timeout: Duration,
    ) -> Result<Option<PathBuf>, String> {
        let response = self
            .request(reqwest::Method::GET, path)
            .timeout(timeout)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(format!("GET {path} failed: HTTP {status}: {body}"));
        }

        let temp_path =
            std::env::temp_dir().join(format!("rag-index-{}{}", Uuid::new_v4(), suffix));
        let mut file = fs::File::create(&temp_path)
            .await
            .map_err(|error| error.to_string())?;
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|error| error.to_string())?;
            file.write_all(&chunk)
                .await
                .map_err(|error| error.to_string())?;
        }
        file.flush().await.map_err(|error| error.to_string())?;
        Ok(Some(temp_path))
    }

    pub(super) async fn post_json(
        &self,
        path: &str,
        payload: &Value,
        timeout: Duration,
    ) -> Result<bool, String> {
        let response = self
            .request(reqwest::Method::POST, path)
            .timeout(timeout)
            .json(payload)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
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
            .request(reqwest::Method::POST, path)
            .timeout(timeout)
            .json(payload)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        let status = response.status();
        let bytes = response.bytes().await.map_err(|error| error.to_string())?;
        if !status.is_success() {
            return Err(format!(
                "POST {path} failed: HTTP {status}: {}",
                String::from_utf8_lossy(&bytes)
            ));
        }
        if bytes.is_empty() {
            return Ok(None);
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
        Ok(Some(value))
    }

    pub(super) async fn claim_task(
        &self,
        queues: &[&str],
        worker_id: &str,
        lease_seconds: u64,
    ) -> Result<Option<Task>, String> {
        let body = json!({
            "queues": queues,
            "worker_id": worker_id,
            "lease_seconds": lease_seconds,
        });
        match self
            .post_json_value("tasks/claim", &body, Duration::from_secs(30))
            .await?
        {
            Some(value) => serde_json::from_value::<Task>(value)
                .map(Some)
                .map_err(|error| format!("failed to parse claimed task: {error}")),
            None => Ok(None),
        }
    }

    pub(super) async fn complete_task(&self, task_id: &str) -> Result<(), String> {
        self.post_json(
            "tasks/complete",
            &json!({"id": task_id}),
            Duration::from_secs(30),
        )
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
        let _ = self
            .post_json(
                &format!("files/{file_uuid}/summary/push"),
                &json!({ "event": event }),
                Duration::from_secs(2),
            )
            .await;
    }

    pub(super) async fn post_log(&self, uid: u32, action: &str, path: &str, status: i32, detail: &str) {
        let payload = json!({
            "uid": uid,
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

        Ok(Some(ResolvedMetadata { filename, path }))
    }

    pub(super) async fn get_media_metadata(&self, file_uuid: &str) -> Result<Option<Value>, String> {
        self.get_json(&format!("files/{file_uuid}/metadata/media"))
            .await
    }
}

pub(super) struct ResolvedMetadata {
    pub(super) filename: String,
    pub(super) path: String,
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
        println!("AI index {}: {}", action.to_lowercase(), detail);
    } else {
        eprintln!("AI index {}: {}", action.to_lowercase(), detail);
    }
    backend
        .post_log(1000, action, &target, status, &detail)
        .await;
}
