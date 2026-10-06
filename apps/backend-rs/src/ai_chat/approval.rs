//! Which destructive tool calls run without the user's click
//! (chat-agent-upgrade-2026-09-20.md).
//!
//! A tool that changes files hands back a `pending_operation` instead of
//! acting. The turn used to end there every time: the user clicked, the
//! frontend ran the operation through `/ai/operations/execute` and opened a
//! new turn to tell the model. With the composer in "full access" (or after
//! "always allow" for that kind) the same operation runs here, inside the
//! turn, through the same `execute_pending_operation`, so the SHA-256 check,
//! the backups and the read-before-edit rule all still apply. Only the click
//! is skipped, and only while the admin leaves `ai_chat_full_access_enabled`
//! on.

use super::*;

#[derive(Debug, Clone, Default)]
pub(super) struct ApprovalPolicy {
    /// The composer's "full access" chip, and the admin still allows it.
    pub(super) full_access: bool,
    /// Kinds the user answered "always allow" for in this browser session.
    pub(super) auto_kinds: HashSet<String>,
}

impl ApprovalPolicy {
    pub(super) fn from_request(state: &ApiState, request: &ChatRequest) -> Self {
        let wants_full = request
            .permission_mode
            .as_deref()
            .map(|mode| mode.trim().eq_ignore_ascii_case("full"))
            .unwrap_or(false);
        Self {
            full_access: wants_full && chat_full_access_enabled(state),
            auto_kinds: request
                .auto_approve_kinds
                .iter()
                .map(|kind| kind.trim().to_string())
                .filter(|kind| !kind.is_empty())
                .collect(),
        }
    }

    /// Why `kind` may run now, or `None` to ask the user.
    pub(super) fn auto_reason(&self, kind: &str) -> Option<&'static str> {
        if self.full_access {
            Some("full_access")
        } else if self.auto_kinds.contains(kind.trim()) {
            Some("always")
        } else {
            None
        }
    }

    pub(super) fn mode_label(&self) -> &'static str {
        if self.full_access {
            "full"
        } else {
            "ask"
        }
    }
}

/// What "always allow" is remembered by for a card: its `approval_key` when
/// it has one (an MCP call: `mcp_call:<server>/<tool>`), else its kind
/// (security-review-2026-10-06.md SR-66). A bare `mcp_call` is never a key:
/// it would let one click allow every tool of every MCP server.
pub(super) fn approval_key(pending: &Value) -> String {
    if let Some(key) = field_str(pending, "approval_key").map(str::trim).filter(|key| !key.is_empty()) {
        return key.to_string();
    }
    match field_str(pending, "kind").unwrap_or("").trim() {
        "mcp_call" => String::new(),
        kind => kind.to_string(),
    }
}

/// Runs the pending operation carried by `result` when the policy allows it
/// and folds the outcome into the result, so the model sees an ordinary
/// executed tool result. Otherwise hands the pending operation back for the
/// ask path (register, tell the user, end the turn).
pub(super) async fn settle_pending_result(
    state: &Arc<ApiState>,
    uid: u32,
    policy: &ApprovalPolicy,
    mut result: ToolResult,
) -> (ToolResult, Option<Value>) {
    let Some(pending) = result.pending_operation.clone() else {
        return (result, None);
    };
    let key = approval_key(&pending);
    let Some(reason) = policy.auto_reason(&key) else {
        return (result, Some(pending));
    };
    match execute_pending_operation(state, uid, &pending).await {
        Ok(outcome) => {
            result.pending_operation = None;
            result.auto_approved = Some(reason.to_string());
            lift_operation_outcome(&mut result, &outcome);
            let summary = outcome
                .get("context")
                .and_then(Value::as_str)
                .filter(|text| !text.trim().is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| {
                    serde_json::to_string(&outcome_for_model(&outcome))
                        .unwrap_or_else(|_| "{}".to_string())
                });
            result.content = format!(
                "{}\n[executed without confirmation: {reason}] {}",
                result.content,
                trim_text(&summary, 4_000)
            );
            result.operation_result = Some(outcome);
            (result, None)
        }
        Err(error) => {
            let mut failed = ToolResult::err(
                &result.tool,
                &result.call_id,
                result.step,
                format!("操作を確認なしで実行しましたが失敗しました: {error}"),
            );
            failed.auto_approved = Some(reason.to_string());
            (failed, None)
        }
    }
}

/// The outcome as the model sees it: without the UI-only parts (`meta`
/// repeats `operation_result`, `sources` are for the panel) and through the
/// same projection as every tool result, so a job's ids do not reach it.
pub(super) fn outcome_for_model(outcome: &Value) -> Value {
    let trimmed = match outcome {
        Value::Object(map) => Value::Object(
            map.iter()
                .filter(|(key, _)| !matches!(key.as_str(), "meta" | "sources" | "raw"))
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect(),
        ),
        other => other.clone(),
    };
    ai_visible_value(&trimmed, 0)
}

/// Copies the job / upload fields the frontend reads off a tool event, so an
/// auto-executed ffmpeg / yt-dlp / upscale operation registers its jobs the
/// same way the click path does.
fn lift_operation_outcome(result: &mut ToolResult, outcome: &Value) {
    let text = |value: Option<&Value>| value.and_then(Value::as_str).map(str::to_string);
    if let Some(jobs) = outcome.get("jobs").and_then(Value::as_array) {
        result.jobs = jobs.clone();
    }
    if let Some(uploaded) = outcome.get("uploaded").and_then(Value::as_array) {
        result.uploaded = uploaded.clone();
        result.uploaded_count = Some(uploaded.len());
    }
    if let Some(count) = outcome.get("uploaded_count").and_then(Value::as_u64) {
        result.uploaded_count = Some(count as usize);
    }
    if let Some(sources) = outcome.get("sources").and_then(Value::as_array) {
        result.sources = sources.clone();
        result.source_count = Some(sources.len());
    }
    if let Some(job) = outcome
        .get("image_upscale_jobs")
        .and_then(Value::as_array)
        .and_then(|jobs| jobs.first())
    {
        result.job_id = text(job.get("job_id")).or(result.job_id.take());
        result.status_url = text(job.get("status_url")).or(result.status_url.take());
        result.download_url = text(job.get("download_url")).or(result.download_url.take());
        result.output_filename = text(job.get("output_filename")).or(result.output_filename.take());
        result.model_id = text(job.get("model_id")).or(result.model_id.take());
        result.source_uuid = text(job.get("source_uuid")).or(result.source_uuid.take());
        result.source_label = text(job.get("source_label")).or(result.source_label.take());
        result.source_path = text(job.get("source")).or(result.source_path.take());
        result.scale = job
            .get("scale")
            .and_then(Value::as_u64)
            .map(|value| value as u32)
            .or(result.scale);
        result.save_to_storage = job
            .get("save_to_storage")
            .and_then(Value::as_bool)
            .or(result.save_to_storage);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn policy(full: bool, kinds: &[&str]) -> ApprovalPolicy {
        ApprovalPolicy {
            full_access: full,
            auto_kinds: kinds.iter().map(|kind| kind.to_string()).collect(),
        }
    }

    #[test]
    fn full_access_runs_every_kind_and_always_runs_only_its_kind() {
        let full = policy(true, &[]);
        assert_eq!(full.auto_reason("delete_file"), Some("full_access"));
        assert_eq!(full.mode_label(), "full");

        let always = policy(false, &["edit_file_replace"]);
        assert_eq!(always.auto_reason("edit_file_replace"), Some("always"));
        assert_eq!(always.auto_reason(" edit_file_replace "), Some("always"));
        assert_eq!(always.auto_reason("delete_file"), None);
        assert_eq!(always.mode_label(), "ask");

        assert_eq!(policy(false, &[]).auto_reason("write_file"), None);
    }

    #[test]
    fn outcome_fields_reach_the_tool_event() {
        let mut result = ToolResult::ok("ffmpeg_convert", "c1", 1, "x".into());
        lift_operation_outcome(
            &mut result,
            &json!({
                "jobs": [{"job_id": "j1"}],
                "uploaded": [{"path": "/a.mp4"}],
                "sources": [{"path": "/a.mp4"}],
                "image_upscale_jobs": [{
                    "job_id": "u1", "scale": 4, "save_to_storage": false,
                    "output_filename": "a_x4.png", "model_id": "realesrgan-x4plus",
                }],
            }),
        );
        assert_eq!(result.jobs.len(), 1);
        assert_eq!(result.uploaded_count, Some(1));
        assert_eq!(result.source_count, Some(1));
        assert_eq!(result.job_id.as_deref(), Some("u1"));
        assert_eq!(result.scale, Some(4));
        assert_eq!(result.save_to_storage, Some(false));
        assert_eq!(result.output_filename.as_deref(), Some("a_x4.png"));
    }

    #[test]
    fn outcome_for_model_drops_ui_only_keys() {
        let trimmed = outcome_for_model(&json!({
            "status": "executed", "meta": {"x": 1}, "sources": [1], "raw": {}, "target": {"path": "/p"}
        }));
        assert!(trimmed.get("meta").is_none());
        assert!(trimmed.get("sources").is_none());
        assert!(trimmed.get("raw").is_none());
        assert_eq!(trimmed["target"]["path"], "/p");
    }

    #[test]
    fn outcome_for_model_hides_job_ids() {
        let trimmed = outcome_for_model(&json!({
            "status": "executed",
            "jobs": [{"job_id": "j1", "source": "/a.mov", "source_uuid": "u1", "target_format": "mp4"}],
        }));
        let job = &trimmed["jobs"][0];
        assert_eq!(job["source"], "/a.mov");
        assert!(job.get("job_id").is_none());
        assert!(job.get("source_uuid").is_none());
    }
}
