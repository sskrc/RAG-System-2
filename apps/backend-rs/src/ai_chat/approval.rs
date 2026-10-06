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

/// The kind of the card a read tool becomes on a row with `confirm_reads`
/// (security-review-2026-10-06.md SR-25).
pub(super) const READ_TOOL_KIND: &str = "read_tool";

/// What an approved read hands the model through the card's follow-up: the
/// read tools' own cap (`DEFAULT_MAX_READ_CHARS`).
const READ_RESULT_CHARS: usize = DEFAULT_MAX_READ_CHARS;

/// Tools whose result carries what is in the user's storage. `run_code` is
/// one when it is given `input_files`.
const READ_TOOLS: &[&str] = &[
    "search_rag",
    "search_files",
    "list_files",
    "read_file",
    "open_original_file",
    "inspect_file",
    GREP_TOOL_NAME,
    "photo_search",
    "media_search",
    "photo_people",
    MEDIA_TRANSCRIPT_TOOL,
    VIDEO_FRAMES_TOOL,
];

fn reads_storage(name: &str, arguments: &Value) -> bool {
    READ_TOOLS.contains(&name)
        || (name == "run_code" && !parse_source_values(arguments.get("input_files")).is_empty())
}

/// For a row whose reads wait for a click (`LlmModel::confirm_reads`,
/// security-review-2026-10-06.md SR-25), the card that stands in for a
/// read tool's call, unless the policy runs it now (full access, or "always
/// allow" for that tool). `None`: dispatch the call as usual.
///
/// The model's row sees everything a read returns. When that row sits on
/// another node, a node taken over could answer every turn with reads and
/// carry off whatever the user can see; the card makes each read the user's
/// decision.
pub(super) fn read_confirmation_card(
    row: &crate::common::config::LlmModel,
    confirm: bool,
    call: &ParsedToolCall,
    step: usize,
    selected_parent_path: &str,
    policy: &ApprovalPolicy,
) -> Option<ToolResult> {
    if !confirm || !reads_storage(&call.name, &call.arguments) {
        return None;
    }
    let key = format!("{READ_TOOL_KIND}:{}", call.name);
    if policy.auto_reason(&key).is_some() {
        return None;
    }
    let target = field_str_any(&call.arguments, &["target", "path", "query", "pattern", "code"])
        .map(|text| trim_text(text, 200))
        .unwrap_or_default();
    let summary = if target.is_empty() {
        format!("{} の結果をモデル ({}) に渡します。", call.name, row.label)
    } else {
        format!("{} の結果をモデル ({}) に渡します: {target}", call.name, row.label)
    };
    let mut pending = pending_operation(
        READ_TOOL_KIND,
        json!({
            "tool": call.name,
            "arguments": call.arguments,
            "chat_model_id": row.id,
            "selected_parent_path": selected_parent_path,
        }),
        target.clone(),
        call.name.clone(),
        summary.clone(),
        "このモデルの行は、ファイルを読んだ結果を渡す前に確かめる設定です (別のノードのモデル)。頼んでいない読み取りなら却下してください。",
    );
    if let Some(obj) = pending.as_object_mut() {
        obj.insert("approval_key".to_string(), Value::String(key));
        if let Some(preview) = obj.get_mut("preview").and_then(Value::as_object_mut) {
            preview.insert(
                "arguments".to_string(),
                Value::String(
                    serde_json::to_string_pretty(&call.arguments).unwrap_or_else(|_| "{}".to_string()),
                ),
            );
        }
    }
    Some(ToolResult::pending(
        &call.name,
        &call.id,
        step,
        format!("{summary} ユーザーの確認待ちです。確認されると、結果が次のメッセージで届きます。"),
        pending,
    ))
}

/// Runs an approved read card. The result reaches the model as the card's
/// follow-up, in `context`. Pictures do not travel that way: the model is
/// told so.
pub(super) async fn execute_read_tool_operation(
    state: &Arc<ApiState>,
    uid: u32,
    operation: &Value,
) -> Result<Value, String> {
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let tool = field_str(args, "tool").unwrap_or("").to_string();
    let arguments = args.get("arguments").cloned().unwrap_or_else(|| json!({}));
    if !reads_storage(&tool, &arguments) {
        return Err(format!("unsupported operation kind: {READ_TOOL_KIND} ({tool})"));
    }
    let call = ParsedToolCall {
        id: field_str(operation, "operation_id").unwrap_or("approved-read").to_string(),
        name: tool.clone(),
        arguments,
    };
    let result = dispatch_tool(
        state,
        uid,
        &call,
        0,
        field_str(args, "selected_parent_path").unwrap_or("/"),
        field_str(args, "chat_model_id"),
        None,
    )
    .await?;
    if let Some(error) = result.error.clone() {
        return Err(error);
    }
    let mut context = trim_text(&result.content, READ_RESULT_CHARS);
    if result.content.chars().count() > READ_RESULT_CHARS {
        context.push_str(&format!(
            "\n(結果が長いので先頭の {READ_RESULT_CHARS} 文字だけを渡しました。続きは範囲を絞って読み直してください)"
        ));
    }
    if !result.images.is_empty() {
        context.push_str(&format!(
            "\n(画像 {} 枚は、確認待ちの経路ではモデルに渡せません)",
            result.images.len()
        ));
    }
    if result.pending_operation.is_some() {
        context.push_str("\n(この呼び出しが作った確認待ちの操作は、ここでは実行していません。必要ならもう一度依頼してください)");
    }
    Ok(json!({
        "status": "executed",
        "action": READ_TOOL_KIND,
        "tool": tool,
        "context": context,
        "sources": result.sources,
    }))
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

#[cfg(test)]
mod read_confirmation_tests {
    use super::*;
    use crate::common::config::{llm_models, resolve_ai_endpoints, RowReach};

    fn call(name: &str, arguments: Value) -> ParsedToolCall {
        ParsedToolCall {
            id: format!("call-{name}"),
            name: name.to_string(),
            arguments,
        }
    }

    fn state_with_row(url: &str, confirm_reads: Option<bool>) -> Arc<ApiState> {
        let state = crate::api::test_support::test_state_routed();
        let mut row = json!({"service": "ollama", "url": url, "group": "remote1", "model": "m", "id": "row", "chat_default": true});
        if let Some(confirm) = confirm_reads {
            row["confirm_reads"] = json!(confirm);
        }
        let mut config = state.config_store.load().unwrap().unwrap_or_default();
        config.ai_endpoints = Some(json!([row]).to_string());
        state.config_store.save(&config).unwrap();
        state
    }

    /// security-review-2026-10-06.md SR-25: a row on another node asks for
    /// each read by default; this machine's and a hosted API's do not; the
    /// row's own setting wins either way.
    #[test]
    fn a_row_on_another_node_confirms_reads_by_default() {
        let rows = |spec: Value| llm_models(&resolve_ai_endpoints(Some(&spec.to_string())));
        let models = rows(json!([
            {"service": "ollama", "url": "http://100.119.12.1:28090/ollama", "group": "remote1", "model": "a"},
            {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "gpu1", "model": "b"},
            {"service": "openai", "url": "https://api.openai.com/v1", "group": "cloud", "model": "c"},
            {"service": "ollama", "url": "http://100.119.12.1:11434", "group": "remote1", "model": "d", "confirm_reads": false},
            {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "gpu1", "model": "e", "confirm_reads": true},
        ]));
        assert_eq!(models[0].reach(), RowReach::OtherNode);
        let confirms = models.iter().map(|row| row.confirm_reads).collect::<Vec<_>>();
        assert_eq!(confirms, [true, false, false, false, true]);
        // Written back as set, and an unset one stays unset.
        let endpoints = resolve_ai_endpoints(Some(
            &json!([{"service": "ollama", "url": "http://x:1", "group": "g", "model": "m", "confirm_reads": false},
                    {"service": "ollama", "url": "http://x:1", "group": "g", "model": "n"}]).to_string(),
        ));
        assert_eq!(serde_json::to_value(&endpoints[0]).unwrap()["confirm_reads"], json!(false));
        assert!(serde_json::to_value(&endpoints[1]).unwrap().get("confirm_reads").is_none());
    }

    #[test]
    fn only_reads_become_cards_and_the_policy_still_applies() {
        let row = llm_models(&resolve_ai_endpoints(Some(
            &json!([{"service": "ollama", "url": "http://100.119.12.1:11434", "group": "remote1", "model": "m", "id": "row"}]).to_string(),
        )))
        .remove(0);
        let ask = ApprovalPolicy::default();
        let card = read_confirmation_card(&row, true, &call("read_file", json!({"target": "/a.txt"})), 3, "/", &ask)
            .expect("a card");
        let pending = card.pending_operation.clone().unwrap();
        assert_eq!(pending["kind"], READ_TOOL_KIND);
        assert_eq!(pending["approval_key"], "read_tool:read_file");
        assert_eq!(pending["target"]["path"], "/a.txt");
        assert_eq!(pending["arguments"]["chat_model_id"], "row");
        assert_eq!(card.call_id, "call-read_file");
        for (name, arguments) in [
            ("grep_files", json!({"pattern": "secret"})),
            ("search_rag", json!({"query": "x"})),
            ("list_files", json!({"target": "/"})),
            ("run_code", json!({"code": "print(open('a.csv').read())", "input_files": ["/a.csv"]})),
        ] {
            assert!(read_confirmation_card(&row, true, &call(name, arguments), 1, "/", &ask).is_some(), "{name}");
        }
        for (name, arguments) in [
            ("write_file", json!({"target": "/a.txt", "content": "x"})),
            ("run_code", json!({"code": "print(1)"})),
            ("web_search", json!({"query": "x"})),
        ] {
            assert!(read_confirmation_card(&row, true, &call(name, arguments), 1, "/", &ask).is_none(), "{name}");
        }
        // The row's setting off: nothing to confirm.
        assert!(read_confirmation_card(&row, false, &call("read_file", json!({"target": "/a"})), 1, "/", &ask).is_none());
        // Full access, and "always allow" for that one tool.
        let full = ApprovalPolicy { full_access: true, auto_kinds: HashSet::new() };
        assert!(read_confirmation_card(&row, true, &call("read_file", json!({"target": "/a"})), 1, "/", &full).is_none());
        let always = ApprovalPolicy { full_access: false, auto_kinds: ["read_tool:read_file".to_string()].into() };
        assert!(read_confirmation_card(&row, true, &call("read_file", json!({"target": "/a"})), 1, "/", &always).is_none());
        assert!(read_confirmation_card(&row, true, &call("grep_files", json!({"pattern": "a"})), 1, "/", &always).is_some());
    }

    /// The parent loop's dispatcher hands back the card instead of reading,
    /// and the approved card reads and passes the result on.
    #[tokio::test]
    async fn the_parent_loop_reads_only_after_the_click() {
        let state = state_with_row("http://100.119.12.1:11434", None);
        let (tx, _rx) = mpsc::channel(16);
        let mut ctx = ChatSessionState::default();
        let ask = ApprovalPolicy::default();
        let list = call("list_files", json!({"target": "/"}));
        let result = dispatch_parent_tool(&state, 1000, &list, 1, "/", Some("row"), &ask, &tx, &mut ctx, None)
            .await
            .unwrap();
        let pending = result.pending_operation.clone().expect("a card, not a listing");
        assert!(!result.content.contains("list_files 結果"), "{}", result.content);
        let (_, still_pending) = settle_pending_result(&state, 1000, &ask, result).await;
        assert!(still_pending.is_some(), "ask leaves it for the user");

        let outcome = execute_pending_operation(&state, 1000, &pending).await.unwrap();
        assert_eq!(outcome["action"], READ_TOOL_KIND);
        assert!(outcome["context"].as_str().unwrap_or("").contains('/'), "{outcome}");

        // A row on this machine reads at once.
        let local = state_with_row("http://127.0.0.1:11434", None);
        let result = dispatch_parent_tool(&local, 1000, &list, 1, "/", Some("row"), &ask, &tx, &mut ctx, None)
            .await
            .unwrap();
        assert!(result.pending_operation.is_none());
    }
}
