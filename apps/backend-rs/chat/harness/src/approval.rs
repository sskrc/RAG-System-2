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
pub struct ApprovalPolicy {
    /// The composer's "full access" chip, and the admin still allows it.
    pub full_access: bool,
    /// Kinds the user answered "always allow" for in this browser session.
    pub auto_kinds: HashSet<String>,
    /// A turn nobody watches (a schedule's run): every card runs without a
    /// click but those that write, delete or move outside the places let
    /// (schedule-unattended-access-2026-11-28.md).
    pub unattended: Option<Unattended>,
    /// An asking turn's places: a card that writes, deletes or moves only
    /// under them runs without a click; everything else still asks (a
    /// conversation's places, Issue #28 of github-issues-19-30-2026-12-04.md).
    pub places: Option<Unattended>,
}

/// What an unattended turn may change in the user's tree: the places under
/// which a card may write, delete or move without a click (`/` is all of it).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Unattended {
    pub writable: Vec<String>,
}

/// The field of a card that names the places it writes, deletes or moves
/// (the paths the app resolved, as it will run them).
pub const WRITES_FIELD: &str = "writes";
/// The field of a card that runs only on its owner's click, under every policy
/// (a schedule that would be let write: what a turn read must not make one).
pub const OWNER_ONLY_FIELD: &str = "owner_only";
/// The field of a card that runs on its owner's click or in full access, and
/// never by "always allow" or in an unattended turn: a script on a page with
/// the user's logins (chat-browser-evaluate-full-access-2026-12-12.md). Full
/// access is the user saying, for this turn, not to be asked; "always allow"
/// would say it for every turn after.
pub const OWNER_OR_FULL_ACCESS_FIELD: &str = "owner_or_full_access";

/// The places a turn was given, trimmed, without the empty ones.
fn places(writable: &[String]) -> Vec<String> {
    writable.iter().map(|place| place.trim().to_string()).filter(|place| !place.is_empty()).collect()
}

/// The segments of an absolute path of the app, or `None` for one that is
/// not (relative, or with `.` or `..` in it): such a path is under no place.
fn segments(path: &str) -> Option<Vec<&str>> {
    let rest = path.trim().strip_prefix('/')?;
    let parts: Vec<&str> = rest.split('/').filter(|part| !part.is_empty()).collect();
    if parts.iter().any(|part| *part == "." || *part == "..") {
        return None;
    }
    Some(parts)
}

/// Whether `path` is `place` or under it, segment by segment (`/a` holds
/// `/a/b`, not `/ab`).
pub fn is_under(path: &str, place: &str) -> bool {
    match (segments(path), segments(place)) {
        (Some(path), Some(place)) => path.len() >= place.len() && path[..place.len()] == place[..],
        _ => false,
    }
}

impl Unattended {
    /// Whether a card that writes to `places` may run without a click: every
    /// one under a place let. A card that names none of them does not.
    pub fn lets(&self, places: &[String]) -> bool {
        !places.is_empty() && places.iter().all(|path| self.writable.iter().any(|place| is_under(path, place)))
    }
}

/// Where a card writes, deletes or moves, if it does: the places it names
/// (`WRITES_FIELD`), or for a sandbox's save, its folder. `None` for a card
/// that changes nothing in the user's tree.
pub fn writes_of(pending: &Value) -> Option<Vec<String>> {
    if let Some(places) = pending.get(WRITES_FIELD).and_then(Value::as_array) {
        return Some(places.iter().filter_map(Value::as_str).map(str::to_string).collect());
    }
    if field_str(pending, "kind") == Some("code_sandbox_save") {
        let folder = pending.pointer("/arguments/parent_path").and_then(Value::as_str).unwrap_or("/");
        return Some(vec![folder.to_string()]);
    }
    None
}

/// Whether the card waits for its owner's click whatever the policy: a
/// question, or a card that says so (`OWNER_ONLY_FIELD`).
pub fn owner_only(pending: &Value) -> bool {
    is_question(pending) || pending.get(OWNER_ONLY_FIELD).and_then(Value::as_bool).unwrap_or(false)
}

/// Whether the card runs only on its owner's click or in full access
/// (`OWNER_OR_FULL_ACCESS_FIELD`).
pub fn owner_or_full_access(pending: &Value) -> bool {
    pending.get(OWNER_OR_FULL_ACCESS_FIELD).and_then(Value::as_bool).unwrap_or(false)
}

impl ApprovalPolicy {
    /// The policy a turn asks for (`permission_mode`: `ask`, `full` or
    /// `unattended` with the places it may write, and the kinds the user
    /// answered "always allow" for), held to what the admin allows. An
    /// asking turn's places let its writes under them run without a click.
    pub fn asked_for(state: &ChatContext, permission_mode: Option<&str>, auto_approve_kinds: &[String], writable: &[String]) -> Self {
        let mode = permission_mode.map(|mode| mode.trim().to_ascii_lowercase()).unwrap_or_default();
        let switch = state.settings.current().ai_chat_full_access_enabled;
        Self {
            full_access: mode == "full" && switch,
            auto_kinds: auto_approve_kinds
                .iter()
                .map(|kind| kind.trim().to_string())
                .filter(|kind| !kind.is_empty())
                .collect(),
            unattended: (mode == "unattended" && switch).then(|| Unattended { writable: places(writable) }),
            places: (mode != "unattended" && mode != "full" && switch && !places(writable).is_empty()).then(|| Unattended { writable: places(writable) }),
        }
    }

    /// Why a card may run now, or `None` to ask the user: its kind is let
    /// ([`Self::auto_reason`]), or in an asking turn every place it writes,
    /// deletes or moves is under the turn's places.
    pub fn card_reason(&self, pending: &Value) -> Option<&'static str> {
        if let Some(reason) = self.auto_reason(&approval_key(pending)) {
            return Some(reason);
        }
        match (&self.places, writes_of(pending)) {
            (Some(places), Some(writes)) if places.lets(&writes) => Some("places"),
            _ => None,
        }
    }

    /// Whether the model is offered `ask_user`. In full access the user has
    /// said not to be stopped: the model decides, and says what it assumed.
    /// Nobody watches an unattended turn to answer.
    pub fn offers_questions(&self) -> bool {
        !self.full_access && self.unattended.is_none()
    }

    /// Why `kind` may run now, or `None` to ask the user. An unattended turn
    /// lets every kind: what it may not write is the card's
    /// ([`Self::holds`]).
    pub fn auto_reason(&self, kind: &str) -> Option<&'static str> {
        if self.full_access {
            Some("full_access")
        } else if self.unattended.is_some() {
            Some("unattended")
        } else if self.auto_kinds.contains(kind.trim()) {
            Some("always")
        } else {
            None
        }
    }

    /// Whether the card waits for its owner though its kind is let: one only
    /// its owner may run, one only its owner or full access may run in a turn
    /// that is not full access, or in an unattended turn one that writes,
    /// deletes or moves outside the places let.
    pub fn holds(&self, pending: &Value) -> bool {
        if owner_only(pending) || (owner_or_full_access(pending) && !self.full_access) {
            return true;
        }
        match (&self.unattended, writes_of(pending)) {
            (Some(unattended), Some(places)) => !unattended.lets(&places),
            _ => false,
        }
    }

    pub fn mode_label(&self) -> &'static str {
        if self.full_access {
            "full"
        } else if self.unattended.is_some() {
            "unattended"
        } else {
            "ask"
        }
    }
}

/// What "always allow" is remembered by for a card: its `approval_key` when
/// it has one (an MCP call: `mcp_call:<server>/<tool>`), else its kind
/// (security-review-2026-10-06.md SR-66). A bare `mcp_call` is never a key:
/// it would let one click allow every tool of every MCP server.
pub fn approval_key(pending: &Value) -> String {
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
pub async fn settle_pending_result(
    state: &ChatContext,
    uid: u32,
    policy: &ApprovalPolicy,
    // The conversation the card's call belongs to: a read looks for its
    // files there, and what the card makes goes under the turn's message.
    turn: Option<&TurnRecord>,
    mut result: ToolResult,
) -> (ToolResult, Option<Value>) {
    let Some(pending) = result.pending_operation.clone() else {
        return (result, None);
    };
    // A question is the user's to answer, whatever the policy; so is a card
    // only its owner runs, and in an unattended turn one that writes where it
    // was not let.
    if policy.holds(&pending) {
        return (result, Some(pending));
    }
    let Some(reason) = policy.card_reason(&pending) else {
        return (result, Some(pending));
    };
    match execute_pending_operation_in(state, uid, &pending, turn).await {
        Ok(CardRun { outcome, images }) => {
            result.pending_operation = None;
            result.llm_images = images;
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
                without_waiting_note(&result.content),
                trim_text(&summary, result_chars(&pending))
            );
            result.operation_result = Some(outcome);
            (result, None)
        }
        Err(error) => {
            // A stop is not a failure of the operation: the turn ends at it.
            let message = if turn_stopped() { error.message.clone() } else { format!("操作を確認なしで実行しましたが失敗しました: {error}") };
            let mut failed = ToolResult::err(&result.tool, &result.call_id, result.step, message);
            failed.auto_approved = Some(reason.to_string());
            (failed, None)
        }
    }
}

/// What a card's result said before it ran, without the sentence that says it
/// waits for the user: the model reads that the call was executed, not both.
pub fn without_waiting_note(content: &str) -> &str {
    const NOTES: [&str; 2] = ["ユーザーの確認待ちです", "MCP tool の実行にはユーザー確認が必要です"];
    let cut = NOTES.iter().filter_map(|note| content.find(note)).min().unwrap_or(content.len());
    content[..cut].trim_end_matches(|c: char| c.is_whitespace() || c == '。')
}

/// The kind of the card a read tool becomes on a row with `confirm_reads`
/// (security-review-fixes-2026-10-06.md SR-25).
pub const READ_TOOL_KIND: &str = "read_tool";

/// Whether a card hands what its call reads to the model when it runs: a read's
/// card on a row that confirms reads (`READ_TOOL_KIND`), or the card of an app's
/// tool that reads (`HostToolSpec::reads`).
pub fn hands_on_a_read(pending: &Value) -> bool {
    match field_str(pending, "kind") {
        Some(READ_TOOL_KIND) => true,
        Some(HOST_TOOL_KIND) => pending.pointer("/arguments/reads").and_then(Value::as_bool).unwrap_or(false),
        _ => false,
    }
}

/// The kind of the card a web search becomes once the conversation has read
/// something (security-review-2026-10-07.md SC-51).
pub const WEB_SEARCH_KIND: &str = "web_search";

/// What "always allow" for an app's reading tool starts with: the rows that see
/// what it read come next, then the app and its key
/// (`HostEntry::pending_operation`).
pub const HOST_READ_KEY: &str = "host_read";

/// What "always allow" is remembered by for a card that hands a result to a
/// model row: the kind and the rows that see the result, so a click for one
/// row (the one the card named) lets nothing through for another
/// (security-review-fixes-2026-10-10.md SD-73). The rows are a parent's and, for
/// a child's card, the child's too: the result reaches both. `tool` is the
/// tool of a read, which is a key of its own as before.
pub fn row_approval_key(kind: &str, rows: &[&str], tool: Option<&str>) -> String {
    let mut ids: Vec<&str> = rows.iter().copied().filter(|id| !id.is_empty()).collect();
    ids.sort_unstable();
    ids.dedup();
    let rows = ids.join("+");
    match tool {
        Some(tool) => format!("{kind}:{rows}:{tool}"),
        None => format!("{kind}:{rows}"),
    }
}

pub fn is_web_search(name: &str) -> bool {
    Tool::named(name) == Some(Tool::WebSearch)
}

/// The tools that change a file. A miss of theirs can hold the file's text
/// (what `EditError` keeps from a row whose reads wait for a click is shown
/// whole on the others), so a call of one counts as a read for the flag
/// that makes a web search a card (security-review-2026-10-10.md SD-67).
pub fn edits_storage(index: &ToolIndex, name: &str) -> bool {
    index.class(name) == Some(ToolClass::EditText)
}

/// Whether a call of `name` brings what the user can see into the
/// conversation: a read tool, an edit tool (whose miss can quote the file),
/// a task (its children read), an MCP tool, or a tool given one of the
/// conversation's files to work on (`ToolSpec::reads_args`).
pub fn tool_reads(index: &ToolIndex, name: &str, arguments: &Value) -> bool {
    reads_storage(index, name, arguments)
        || edits_storage(index, name)
        || matches!(index.class(name), Some(ToolClass::Delegate | ToolClass::HttpRequest))
        || name.starts_with("mcp__")
        || index.spec(name).is_some_and(|spec| spec.reads_args.iter().any(|key| !parse_source_values(arguments.get(*key)).is_empty()))
}

/// For a conversation that has read files, search results or MCP results,
/// the card a web search becomes, unless the policy runs it now. The query
/// goes to the search engines SearXNG asks, and a prompt injection in what
/// was read could put that into it with no click (SC-51). Before anything
/// is read, the query holds only what the user wrote, and searches run.
pub fn web_search_confirmation_card(
    call: &ToolCall,
    step: usize,
    has_read: bool,
    rows: &[&str],
    policy: &ApprovalPolicy,
) -> Option<ToolResult> {
    let key = row_approval_key(WEB_SEARCH_KIND, rows, None);
    if !has_read || !is_web_search(&call.name) || policy.auto_reason(&key).is_some() {
        return None;
    }
    let query = field_str(&call.arguments, "query").map(|text| trim_text(text, 512)).unwrap_or_default();
    let summary = format!("検索語を外部の検索エンジンへ送ります: {query}");
    let mut pending = pending_operation(
        WEB_SEARCH_KIND,
        json!({"tool": call.name, "arguments": call.arguments}),
        query,
        call.name.clone(),
        summary.clone(),
        "この会話はファイルや検索の結果を読んでいます。検索語にその中身が入っていないか確かめてください。頼んでいない検索なら却下してください。",
    );
    if let Some(obj) = pending.as_object_mut() {
        obj.insert("approval_key".to_string(), Value::String(key));
    }
    if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
        preview.insert(
            "arguments".to_string(),
            Value::String(serde_json::to_string_pretty(&call.arguments).unwrap_or_else(|_| "{}".to_string())),
        );
    }
    Some(ToolResult::pending(
        &call.name,
        &call.id,
        step,
        format!("{summary} ユーザーの確認待ちです。確認されると、結果が次のメッセージで届きます。"),
        pending,
    ))
}

/// Runs an approved web search card; the results reach the model as the
/// card's follow-up, as an approved read's do.
#[cfg(test)]
pub async fn execute_web_search_operation(state: &ChatContext, operation: &Value) -> Result<Value, String> {
    execute_web_search_operation_in(state, operation, None).await
}

pub async fn execute_web_search_operation_in(state: &ChatContext, operation: &Value, turn: Option<&TurnRecord>) -> Result<Value, String> {
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let arguments = args.get("arguments").cloned().unwrap_or_else(|| json!({}));
    let id = field_str(operation, "operation_id").unwrap_or("approved-search");
    let result = run_web_search(state, &arguments, id, 0, turn).await.map_err(|error| error.message)?;
    if let Some(error) = result.error.clone() {
        return Err(error);
    }
    Ok(json!({
        "status": "executed",
        "action": WEB_SEARCH_KIND,
        "context": trim_text(&result.content, READ_RESULT_CHARS),
        "sources": result.sources,
        "images": result.images,
    }))
}

/// What an approved read hands the model through the card's follow-up: the
/// read tools' own cap (`DEFAULT_MAX_READ_CHARS`).
pub const READ_RESULT_CHARS: usize = DEFAULT_MAX_READ_CHARS;

/// What a read's card keeps of what the read returned (`content`), for the model:
/// all of it within `READ_RESULT_CHARS`, else its start and a line that says it
/// was cut, the two within the limit together (the turn that answers the click
/// cuts at the same limit, `followup::result_chars`, and a line past it was
/// never read).
pub fn read_context(content: &str) -> String {
    let content = content.trim();
    if content.chars().count() <= READ_RESULT_CHARS {
        return content.to_string();
    }
    let note = "\n(結果が長いので先頭だけを渡しました。続きは範囲を絞って読み直してください)";
    format!("{}{note}", trim_text(content, READ_RESULT_CHARS - note.chars().count()))
}

/// Tools whose result carries what is in the user's storage. `run_code` is
/// one when it is given input files, under any of the keys the handler takes
/// them from (`RUN_CODE_INPUT_KEYS`).
/// Whether a call reads what the user can see: a read tool, or `run_code`
/// with files to read (the classes of the table, `Tool::spec`).
pub fn reads_storage(index: &ToolIndex, name: &str, arguments: &Value) -> bool {
    match index.class(name) {
        Some(ToolClass::Read) => true,
        Some(ToolClass::Code) => run_code_reads_inputs(arguments),
        _ => false,
    }
}

/// For a row whose reads wait for a click (`ModelRow::confirm_reads`,
/// security-review-fixes-2026-10-06.md SR-25), the card that stands in for a
/// read tool's call, unless the policy runs it now (full access, or "always
/// allow" for that tool). `None`: dispatch the call as usual.
///
/// The model's row sees everything a read returns. When that row sits on
/// another node, a node taken over could answer every turn with reads and
/// carry off whatever the user can see; the card makes each read the user's
/// decision.
///
/// `seen_by` are the rows that see the result (a child's and its parent's). `row`
/// is the one the approved result is handed to, the conversation's: the
/// card names it, and the follow-up goes to it. A child's read is a card on
/// the parent's turn, so a child on this machine under a parent on another
/// node names the parent's row, not its own (SD-69). `seen_by` are the ids
/// that key "always allow": the child's too, since without the card the
/// child's own model reads the result (SD-73).
pub fn read_confirmation_card_seen_by(
    index: &ToolIndex,
    row: &CardRow,
    seen_by: &[&str],
    confirm: bool,
    call: &ToolCall,
    step: usize,
    selected_parent_path: &str,
    policy: &ApprovalPolicy,
    language: super::language::Language,
) -> Option<ToolResult> {
    if !confirm || !reads_storage(index, &call.name, &call.arguments) {
        return None;
    }
    let key = row_approval_key(READ_TOOL_KIND, seen_by, Some(&call.name));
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
            "language": language.tag(),
        }),
        target.clone(),
        call.name.clone(),
        summary.clone(),
        if row.confirm_reads {
            "このモデルの行は、ファイルを読んだ結果を渡す前に確かめる設定です (別のノードのモデル)。頼んでいない読み取りなら却下してください。"
        } else {
            "サブエージェントの行は、ファイルを読んだ結果を渡す前に確かめる設定です (別のノードのモデル)。確認すると結果は、この会話のモデルに渡ります。頼んでいない読み取りなら却下してください。"
        },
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

/// Runs an approved read card, in the conversation of the turn that runs it
/// (`turn`): the files the call names by `chat:<id>` are that conversation's,
/// found through the same door as on a turn (`chat_lookup::resolve`), and what
/// the call makes (a run's figures) is filed under the turn's message. The
/// arguments are the card's own, as it was kept when it was made; nothing of
/// the click is read here.
///
/// The result reaches the model as the card's follow-up: its text in
/// `context`, and the pictures the tool made for the model (the copies of a
/// run's figures, of an opened image) beside it, for the follow-up to hand to
/// the row the card named and to no other (`followup::operation_followup`).
pub async fn execute_read_tool_operation(
    state: &ChatContext,
    uid: u32,
    operation: &Value,
    turn: Option<&TurnRecord>,
) -> Result<CardRun, ToolError> {
    let args = operation.get("arguments").unwrap_or(&Value::Null);
    let tool = field_str(args, "tool").unwrap_or("").to_string();
    let arguments = args.get("arguments").cloned().unwrap_or_else(|| json!({}));
    if !reads_storage(&state.own.index(), &tool, &arguments) {
        return Err(ToolError::final_error(format!("unsupported operation kind: {READ_TOOL_KIND} ({tool})")));
    }
    let call = ToolCall {
        id: field_str(operation, "operation_id").unwrap_or("approved-read").to_string(),
        name: tool.clone(),
        arguments,
    };
    let models = TurnModels::resolve(state, field_str(args, "chat_model_id"))?;
    let result = dispatch_tool(
        state,
        uid,
        &call,
        0,
        field_str(args, "selected_parent_path").unwrap_or("/"),
        &models,
        turn,
        field_str(args, "language")
            .and_then(super::language::Language::from_tag)
            .unwrap_or_default(),
    )
    .await?;
    if let Some(error) = result.error.clone() {
        return Err(error.into());
    }
    let mut context = read_context(&result.content);
    if result.pending_operation.is_some() {
        context.push_str("\n(この呼び出しが作った確認待ちの操作は、ここでは実行していません。必要ならもう一度依頼してください)");
    }
    let outcome = json!({
        "status": "executed",
        "action": READ_TOOL_KIND,
        "tool": tool,
        "context": context,
        "sources": result.sources,
    });
    Ok(CardRun { outcome: super::host_tools::card_sources(outcome, state.own.index().sources(&tool)), images: result.llm_images })
}

/// The outcome as the model sees it: without the UI-only parts (`meta`
/// repeats `operation_result`, `sources` are for the panel) and through the
/// same projection as every tool result, so a job's ids do not reach it.
pub fn outcome_for_model(outcome: &Value) -> Value {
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
pub fn lift_operation_outcome(result: &mut ToolResult, outcome: &Value) {
    let text = |value: Option<&Value>| value.and_then(Value::as_str).map(str::to_string);
    if let Some(jobs) = outcome.get("jobs").and_then(Value::as_array) {
        // The card's fields (the source, the model), and the jobs started.
        let mut job = match std::mem::take(&mut result.payload) {
            ToolPayload::Job(job) => job,
            _ => JobPayload::default(),
        };
        job.jobs = jobs.clone();
        // The first job's id, which the trace's card follows (an upscale's
        // progress).
        if let Some(first) = jobs.first() {
            job.job_id = text(first.get("job_id")).or(job.job_id.take());
            job.output_filename = text(first.get("output_name")).or(job.output_filename.take());
            job.save_to_app = first.get("save_to_app").and_then(Value::as_bool).or(job.save_to_app);
        }
        result.payload = ToolPayload::Job(job);
    }
    let uploaded = outcome.get("uploaded").and_then(Value::as_array);
    let count = outcome.get("uploaded_count").and_then(Value::as_u64).map(|count| count as usize);
    if uploaded.is_some() || count.is_some() {
        let uploaded = uploaded.cloned().unwrap_or_default();
        result.payload = ToolPayload::Uploads(UploadsPayload { uploaded_count: count.unwrap_or(uploaded.len()), uploaded });
    }
    if let Some(sources) = outcome.get("sources").and_then(Value::as_array) {
        result.sources = sources.clone();
        result.source_count = Some(sources.len());
    }
    // The files an MCP call put in the conversation: the call's line shows them.
    if let Some(generated) = outcome.get("generated").and_then(Value::as_array).filter(|list| !list.is_empty()) {
        result.payload = ToolPayload::Generated(GeneratedPayload { generated: generated.clone() });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn policy(full: bool, kinds: &[&str]) -> ApprovalPolicy {
        ApprovalPolicy {
            full_access: full,
            auto_kinds: kinds.iter().map(|kind| kind.to_string()).collect(),
            unattended: None,
            places: None,
        }
    }

    /// A schedule's run (schedule-unattended-access-2026-11-28.md): every kind
    /// runs but a card that writes outside the places let; a question and a
    /// card only its owner runs wait under every policy.
    #[test]
    fn an_unattended_turn_holds_only_what_writes_outside_its_places() {
        let unattended = |places: &[&str]| ApprovalPolicy { unattended: Some(Unattended { writable: places.iter().map(|place| place.to_string()).collect() }), ..ApprovalPolicy::default() };
        let card = |writes: Option<&[&str]>| {
            let mut card = json!({"kind": "host_tool", "operation_id": "o"});
            if let Some(writes) = writes {
                card[WRITES_FIELD] = json!(writes);
            }
            card
        };
        let none = unattended(&[]);
        assert_eq!(none.auto_reason("mcp_call:mail/send"), Some("unattended"));
        assert_eq!(none.auto_reason("web_search"), Some("unattended"));
        assert!(!none.offers_questions());
        assert_eq!(none.mode_label(), "unattended");
        assert!(!none.holds(&card(None)), "a card that writes nowhere runs");
        assert!(none.holds(&card(Some(&["/a/x.txt"]))), "a write waits");
        assert!(none.holds(&card(Some(&[]))), "a write that names no place waits");
        let notes = unattended(&["/notes"]);
        assert!(!notes.holds(&card(Some(&["/notes"]))) && !notes.holds(&card(Some(&["/notes/a/b.md"]))));
        assert!(notes.holds(&card(Some(&["/notes2/a.md"]))), "/notes does not hold /notes2");
        assert!(notes.holds(&card(Some(&["/notes/../x"]))), "a path with .. is under nothing");
        assert!(notes.holds(&card(Some(&["/notes/a.md", "/elsewhere/a.md"]))), "a move out of the place");
        assert!(!unattended(&["/"]).holds(&card(Some(&["/a/x.txt", "/b"]))), "/ is all of them");
        let save = json!({"kind": "code_sandbox_save", "arguments": {"parent_path": "/out"}});
        assert!(none.holds(&save) && !unattended(&["/out"]).holds(&save), "a sandbox's save writes to its folder");
        let question = json!({"kind": ASK_USER_TOOL});
        let owners = json!({"kind": "host_tool", "owner_only": true});
        for policy in [unattended(&["/"]), policy(true, &[]), policy(false, &["host_tool"])] {
            assert!(policy.holds(&question) && policy.holds(&owners), "{policy:?}");
        }
        assert!(!policy(true, &[]).holds(&card(Some(&["/a"]))), "full access is not held to places");
        // A script on a logged-in page (chat-browser-evaluate-full-access-2026-12-12.md): full
        // access runs it; "always allow" and an unattended turn do not.
        let script = json!({"kind": "host_tool", "approval_key": "browser:browser_evaluate:example.com", "owner_or_full_access": true});
        assert!(!policy(true, &[]).holds(&script), "full access runs it");
        for policy in [unattended(&["/"]), policy(false, &["browser:browser_evaluate:example.com"]), policy(false, &[])] {
            assert!(policy.holds(&script), "{policy:?}");
        }
        assert!(policy(false, &[]).auto_reason("host_tool").is_none(), "an asking turn asks");
    }

    /// An asking turn with a conversation's places (Issue #28): a card that
    /// writes only under them runs; a card that writes elsewhere, or nowhere
    /// named, and every other kind still asks. Only the admin's switch lets it.
    #[test]
    fn an_asking_turns_places_let_only_the_writes_under_them() {
        let state = crate::testing::test_chat().context;
        let notes = ["/notes".to_string()];
        let asking = ApprovalPolicy::asked_for(&state, Some("ask"), &[], &notes);
        let write = |writes: &[&str]| json!({"kind": "write_file", "operation_id": "o", WRITES_FIELD: writes});
        assert_eq!(asking.card_reason(&write(&["/notes/a.md"])), Some("places"));
        assert_eq!(asking.card_reason(&write(&["/notes/a.md", "/b.md"])), None, "a move out of the place asks");
        assert_eq!(asking.card_reason(&write(&[])), None, "a write that names no place asks");
        assert_eq!(asking.card_reason(&json!({"kind": "mcp_call", "approval_key": "mcp_call:mail/send"})), None, "another kind asks");
        assert!(asking.offers_questions() && asking.mode_label() == "ask" && asking.unattended.is_none());
        assert!(ApprovalPolicy::asked_for(&state, Some("full"), &[], &notes).places.is_none(), "full access needs none");
        assert!(ApprovalPolicy::asked_for(&state, None, &[], &[]).places.is_none());
    }

    #[test]
    fn a_place_holds_what_is_under_it_segment_by_segment() {
        assert!(is_under("/a/b", "/a") && is_under("/a", "/a") && is_under("/a/b", "/") && is_under("/", "/"));
        assert!(!is_under("/ab", "/a") && !is_under("/a", "/a/b") && !is_under("a/b", "/a") && !is_under("/a/./b", "/a") && !is_under("/a/b", "/a/.."));
        assert!(is_under("/a//b/", "/a/"), "empty segments do not count");
    }

    #[test]
    fn a_result_that_ran_does_not_say_it_waits() {
        assert_eq!(without_waiting_note("動画を取ります: x ユーザーの確認待ちです。確認されると、結果が次のメッセージで届きます。"), "動画を取ります: x");
        assert_eq!(without_waiting_note("クリックします。ユーザーの確認待ちです。"), "クリックします");
        assert_eq!(without_waiting_note("MCP tool の実行にはユーザー確認が必要です。"), "");
        assert_eq!(without_waiting_note("そのまま"), "そのまま");
        assert!(policy(false, &[]).offers_questions() && !policy(true, &[]).offers_questions());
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

    /// A job's fields and a download's files reach the event as the click
    /// path sends them, flat in the event as before the payload was split.
    #[test]
    fn outcome_fields_reach_the_tool_event() {
        let mut result = ToolResult::ok("image_upscale", "c1", 1, "x".into());
        result.payload = ToolPayload::Job(JobPayload { model_id: Some("x4".into()), ..Default::default() });
        lift_operation_outcome(
            &mut result,
            &json!({
                "jobs": [{"job_id": "u1", "kind": "upscale", "save_to_app": false, "output_name": "a_x4.png"}],
                "sources": [{"path": "/a.png"}],
            }),
        );
        let event = result.into_event();
        assert_eq!(event["jobs"].as_array().map(Vec::len), Some(1));
        assert_eq!(event["job_id"], "u1");
        assert_eq!(event["save_to_app"], false);
        assert_eq!(event["output_filename"], "a_x4.png");
        assert_eq!(event["model_id"], "x4", "the card's fields stay");
        assert_eq!(event["source_count"], 1);

        // A result with no payload keeps its fields (the payload is flattened).
        let plain = ToolResult::ok("search_rag", "c0", 1, "x".into()).into_event();
        assert_eq!((plain["tool"].as_str(), plain["content"].as_str()), (Some("search_rag"), Some("x")), "{plain}");

        let mut result = ToolResult::ok("yt_dlp_download", "c2", 1, "x".into());
        lift_operation_outcome(&mut result, &json!({"uploaded": [{"path": "/a.mp4"}]}));
        let event = result.into_event();
        assert_eq!(event["uploaded_count"], 1);
        assert!(event.get("jobs").is_none() && event.get("presented_files").is_none(), "{event}");

        // The files an MCP call put in the conversation are the call's line's.
        let mut result = ToolResult::ok("search", "c3", 1, "x".into());
        lift_operation_outcome(&mut result, &json!({"generated": [{"id": "f1", "name": "mcp-image-1.jpg", "kind": "image"}]}));
        let event = result.into_event();
        assert_eq!(event["generated"][0]["id"], "f1", "{event}");
        let mut result = ToolResult::ok("search", "c4", 1, "x".into());
        lift_operation_outcome(&mut result, &json!({"generated": []}));
        assert!(result.into_event().get("generated").is_none());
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
    use crate::testing::{files_hosts, rows_of, test_chat_with_files as test_chat};

    fn call(name: &str, arguments: Value) -> ToolCall {
        ToolCall {
            id: format!("call-{name}"),
            name: name.to_string(),
            arguments,
        }
    }

    /// What `read_confirmation_card_seen_by` makes for a row that sees its result alone.
    fn read_confirmation_card(row: &CardRow, confirm: bool, call: &ToolCall, step: usize, selected_parent_path: &str, policy: &ApprovalPolicy, language: language::Language) -> Option<ToolResult> {
        read_confirmation_card_seen_by(&files_hosts().index(), row, &[row.id.as_str()], confirm, call, step, selected_parent_path, policy, language)
    }

    /// The card row of a row `id` whose connection confirms reads.
    fn card_row(id: &str, label: &str, confirm_reads: bool) -> CardRow {
        CardRow { id: id.to_string(), label: label.to_string(), confirm_reads }
    }

    fn state_with_row(confirm_reads: bool) -> ChatContext {
        let chat = test_chat();
        chat.settings.edit(|layer| layer.llm_rows = Some(rows_of(json!([{"service": "openai", "url": "http://127.0.0.1:9/v1", "model": "m", "id": "row", "confirm_reads": confirm_reads}]))));
        chat.context
    }

    /// SR-25: whether a read waits for a click is the connection's, and the
    /// turn's card names its row, as it runs on it (`TurnModels::card_row`).
    #[test]
    fn whether_a_read_waits_is_the_connections() {
        let state = state_with_row(true);
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        assert_eq!(models.card_row(), card_row("test/row", "row", true), "named by its name, never the API's name of the model");
        let state = state_with_row(false);
        assert!(!TurnModels::resolve(&state, Some("row")).unwrap().card_row().confirm_reads);
    }

    #[test]
    fn only_reads_become_cards_and_the_policy_still_applies() {
        let row = card_row("row", "m", true);
        let ask = ApprovalPolicy::default();
        let card = read_confirmation_card(&row, true, &call("read_file", json!({"target": "/a.txt"})), 3, "/", &ask, language::Language::Ja)
            .expect("a card");
        let pending = card.pending_operation.clone().unwrap();
        assert_eq!(pending["kind"], READ_TOOL_KIND);
        assert_eq!(pending["approval_key"], "read_tool:row:read_file");
        assert_eq!(pending["target"]["path"], "/a.txt");
        assert_eq!(pending["arguments"]["chat_model_id"], "row");
        assert_eq!(card.call_id, "call-read_file");
        for (name, arguments) in [
            ("grep_files", json!({"pattern": "secret"})),
            ("search_rag", json!({"query": "x"})),
            ("list_files", json!({"target": "/"})),
            ("run_code", json!({"code": "print(open('a.csv').read())", "input_files": ["/a.csv"]})),
        ] {
            assert!(read_confirmation_card(&row, true, &call(name, arguments), 1, "/", &ask, language::Language::Ja).is_some(), "{name}");
        }
        for (name, arguments) in [
            ("write_file", json!({"target": "/a.txt", "content": "x"})),
            ("run_code", json!({"code": "print(1)"})),
            ("web_search", json!({"query": "x"})),
        ] {
            assert!(read_confirmation_card(&row, true, &call(name, arguments), 1, "/", &ask, language::Language::Ja).is_none(), "{name}");
        }
        // The row's setting off: nothing to confirm.
        assert!(read_confirmation_card(&row, false, &call("read_file", json!({"target": "/a"})), 1, "/", &ask, language::Language::Ja).is_none());
        // Full access, and "always allow" for that one tool.
        let full = ApprovalPolicy { full_access: true, auto_kinds: HashSet::new(), unattended: None, places: None };
        assert!(read_confirmation_card(&row, true, &call("read_file", json!({"target": "/a"})), 1, "/", &full, language::Language::Ja).is_none());
        let always = ApprovalPolicy { full_access: false, auto_kinds: ["read_tool:row:read_file".to_string()].into(), unattended: None, places: None };
        assert!(read_confirmation_card(&row, true, &call("read_file", json!({"target": "/a"})), 1, "/", &always, language::Language::Ja).is_none());
        assert!(read_confirmation_card(&row, true, &call("grep_files", json!({"pattern": "a"})), 1, "/", &always, language::Language::Ja).is_some());
    }

    /// SE-33 (C2b): the cards that hand what was read to the model are a read's
    /// card and an app's reading tool's.
    #[test]
    fn a_card_that_hands_on_a_read_is_known() {
        assert!(hands_on_a_read(&json!({"kind": READ_TOOL_KIND})));
        assert!(hands_on_a_read(&json!({"kind": HOST_TOOL_KIND, "arguments": {"reads": true}})));
        for other in [json!({"kind": HOST_TOOL_KIND, "arguments": {"reads": false}}), json!({"kind": HOST_TOOL_KIND}), json!({"kind": WEB_SEARCH_KIND}), json!({"kind": "task_delegate"}), json!({})] {
            assert!(!hands_on_a_read(&other), "{other}");
        }
    }

    /// SE-34: the handler takes its input files from `input_files`, `inputs`
    /// and `files`, so the card and the conversation's read flag have to
    /// answer for every one of them, not only the key the schema declares.
    #[test]
    fn run_code_inputs_under_any_alias_key_are_a_read() {
        let row = card_row("row", "m", true);
        let ask = ApprovalPolicy::default();
        for key in RUN_CODE_INPUT_KEYS {
            for value in [json!(["/a.csv"]), json!("/a.csv"), json!([{"path": "/a.csv"}])] {
                let arguments = json!({"code": "print(open('a.csv').read())", key: value});
                let card = read_confirmation_card(&row, true, &call("run_code", arguments.clone()), 1, "/", &ask, language::Language::Ja);
                assert!(card.is_some(), "{key}: {arguments}");
                assert!(tool_reads(&files_hosts().index(), "run_code", &arguments), "{key}: {arguments}");
            }
            // An empty list is no input, whatever the key.
            let none = json!({"code": "print(1)", key: []});
            assert!(read_confirmation_card(&row, true, &call("run_code", none.clone()), 1, "/", &ask, language::Language::Ja).is_none(), "{key}");
            assert!(!tool_reads(&files_hosts().index(), "run_code", &none), "{key}");
        }
    }

    /// SD-69, SD-73: a child's read card is the parent turn's, so it names the
    /// row the approved result goes to (the parent's) and pins the follow-up
    /// to it; "always allow" is keyed by the parent's row and the child's, so
    /// a click for one pair lets nothing through for another row, and the
    /// parent's own reads have a key of their own.
    #[test]
    fn a_childs_read_card_names_the_parents_row_and_is_keyed_by_the_rows() {
        let rows = [card_row("parent", "remote-model", true), card_row("child", "local-model", false), card_row("other", "other-model", true)];
        let (parent, child, other) = (&rows[0], &rows[1], &rows[2]);
        assert!(parent.confirm_reads && !child.confirm_reads && other.confirm_reads);
        let ask = ApprovalPolicy::default();
        let read = call("read_file", json!({"target": "/a.txt"}));
        let card = read_confirmation_card_seen_by(
            &files_hosts().index(),
            parent,
            &[parent.id.as_str(), child.id.as_str()],
            true,
            &read,
            1,
            "/",
            &ask,
            language::Language::En,
        )
        .expect("a card");
        // The approved read describes images in the turn's language.
        assert_eq!(card.pending_operation.as_ref().unwrap()["arguments"]["language"], "en");
        let pending = card.pending_operation.unwrap();
        assert!(pending["preview"]["summary"].as_str().unwrap().contains(&parent.label), "{pending}");
        assert!(!pending["preview"]["summary"].as_str().unwrap().contains(&child.label), "{pending}");
        assert_eq!(pending["arguments"]["chat_model_id"], "parent");
        assert_eq!(pending["approval_key"], "read_tool:child+parent:read_file");

        let allowed = ApprovalPolicy { full_access: false, auto_kinds: ["read_tool:child+parent:read_file".to_string()].into(), unattended: None, places: None };
        let card_for = |row: &CardRow, seen: &[&str], policy: &ApprovalPolicy| {
            read_confirmation_card_seen_by(&files_hosts().index(), row, seen, true, &read, 1, "/", policy, language::Language::Ja)
        };
        assert!(card_for(parent, &["parent", "child"], &allowed).is_none());
        // The same pair named the other way round is the same key.
        assert!(card_for(parent, &["child", "parent"], &allowed).is_none());
        // Another parent row, another child, the parent alone, or the old key.
        assert!(card_for(other, &["other", "child"], &allowed).is_some());
        assert!(card_for(parent, &["parent", "other"], &allowed).is_some());
        assert!(card_for(parent, &["parent"], &allowed).is_some());
        let old = ApprovalPolicy { full_access: false, auto_kinds: ["read_tool:read_file".to_string()].into(), unattended: None, places: None };
        assert!(card_for(parent, &["parent", "child"], &old).is_some());
    }

    /// The conversation's step (`AgentLoop::route`) on `state`'s row "row".
    async fn conversation_route(state: &ChatContext, call: &ToolCall, policy: &ApprovalPolicy) -> ToolResult {
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        let tools = ToolSet::for_turn_with(state, Some(&models), &files_hosts()).await;
        let (tx, _rx) = mpsc::channel(16);
        let ctx = ChatSessionState { confirm_reads: models.row().confirm_reads, ..Default::default() };
        let mut agent = AgentLoop::new(state, 1000, &models, policy, None, "/", tools, &tx, AgentRole::Conversation, 0, Vec::new(), ctx).with_hosts(files_hosts());
        agent.route(call, 1, "signature").await.unwrap()
    }

    /// The conversation's step hands back the card instead of reading, and
    /// the approved card reads and passes the result on.
    #[tokio::test]
    async fn the_parent_loop_reads_only_after_the_click() {
        let state = state_with_row(true);
        let ask = ApprovalPolicy::default();
        let list = call("list_files", json!({"target": "/"}));
        let result = conversation_route(&state, &list, &ask).await;
        let pending = result.pending_operation.clone().expect("a card, not a listing");
        assert_ne!(result.content, "list_files の結果", "a card, not a listing");
        let (_, still_pending) = settle_pending_result(&state, 1000, &ask, None, result).await;
        assert!(still_pending.is_some(), "ask leaves it for the user");

        let outcome = execute_pending_operation(&state, 1000, &pending).await.unwrap();
        assert_eq!(outcome["action"], READ_TOOL_KIND);
        assert!(outcome["context"].as_str().unwrap_or("").contains("list_files の結果"), "{outcome}");

        // A connection that does not confirm reads reads at once.
        let local = state_with_row(false);
        let result = conversation_route(&local, &list, &ask).await;
        assert!(result.pending_operation.is_none());
    }
}

/// chat-product-split-fx1-2026-11-14.md: a read's card that the user clicked
/// runs in the conversation of the turn that answers the click, as its call
/// would have run in the turn that made it.
#[cfg(test)]
mod approved_run_code_tests {
    use super::*;
    use crate::testing::{click_card_in, test_chat_with_images, StandInBroker, TestChat, TINY_PNG};

    const USER: u32 = 2000;
    const OTHER: u32 = 3000;

    /// A chat whose `run_code` asks `broker`, on a row that confirms reads.
    fn chat_on(broker: &StandInBroker) -> TestChat {
        let mut chat = test_chat_with_images();
        chat.context.chat = Arc::new(ChatState::new(Arc::new(broker.deployment())));
        chat.settings.edit(|layer| {
            layer.code_sandbox_enabled = Some(true);
            layer.llm_rows = Some(crate::testing::rows_of(json!([{"service": "openai", "url": "http://127.0.0.1:1", "model": "m", "id": "row", "confirm_reads": true}])));
        });
        chat
    }

    fn turn(session: &str) -> TurnRecord {
        TurnRecord { session_id: session.to_string(), assistant_message_id: format!("m-{session}") }
    }

    /// The card a call of `run_code` over `inputs` becomes on the row, kept
    /// for `uid` as the loop keeps it; its id.
    fn card_for(state: &ChatContext, uid: u32, inputs: Value) -> String {
        let models = TurnModels::resolve(state, Some("test/row")).unwrap();
        let row = models.card_row();
        let call = ToolCall { id: "c1".to_string(), name: "run_code".to_string(), arguments: json!({"code": "print(open('売上.csv').read())", "input_files": inputs}) };
        let card = read_confirmation_card_seen_by(&state.own.index(), &row, &[row.id.as_str()], true, &call, 1, "/", &ApprovalPolicy::default(), language::Language::Ja).expect("a read's card");
        let pending = card.pending_operation.expect("the card");
        register_pending_operation(state, &pending, uid, Some("s1"));
        field_str(&pending, "operation_id").unwrap().to_string()
    }

    /// The approved card reads the conversation's file and runs: the code is
    /// given the file's bytes, the model is told what the run printed, and what
    /// the run left is filed in the conversation, under the turn's message.
    #[tokio::test]
    async fn an_approved_run_reads_the_files_of_its_conversation() {
        let broker = StandInBroker::start(vec![("chart.png", TINY_PNG.to_vec())]);
        let chat = chat_on(&broker);
        let state = chat.context.clone();
        chat.files.attach(USER, "s1", "sent", "売上.csv", "text/csv", b"month,sales\nApr,210\n");
        let id = card_for(&state, USER, json!(["chat:sent"]));

        let done = click_card_in(&state, USER, &id, &turn("s1")).await.expect("the click runs it");
        assert_eq!((done["status"].as_str(), done["action"].as_str(), done["tool"].as_str()), (Some("executed"), Some(READ_TOOL_KIND), Some("run_code")));
        let context = done["context"].as_str().unwrap();
        assert!(context.contains("渡したファイル: 売上.csv (20 bytes)") && context.contains("売上.csv: month,sales\nApr,210"), "{context}");
        assert!(context.contains("chart.png") && !context.contains("渡せません"), "{context}");
        let runs = broker.runs();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].inputs, [("売上.csv".to_string(), b"month,sales\nApr,210\n".to_vec())]);
        assert_eq!(chat.files.made(), 1, "the figure is a file of the conversation");
        assert!(click_card_in(&state, USER, &id, &turn("s1")).await.is_err(), "once");
        assert_eq!(broker.runs().len(), 1);
    }

    /// Only the files of the conversation the click is answered in, and only
    /// its user's: a card that names another conversation's file, or another
    /// user's, runs nothing and is put back; a card is its user's to click;
    /// and a card run in no conversation reads none.
    #[tokio::test]
    async fn an_approved_run_reads_no_file_of_another_conversation_or_user() {
        let broker = StandInBroker::start(Vec::new());
        let chat = chat_on(&broker);
        let state = chat.context.clone();
        chat.files.attach(USER, "s1", "sent", "売上.csv", "text/csv", b"mine");
        chat.files.attach(USER, "s2", "elsewhere", "other.csv", "text/csv", b"another conversation's");
        chat.files.attach(OTHER, "s1", "theirs", "secret.csv", "text/csv", b"another user's");

        let elsewhere = card_for(&state, USER, json!(["chat:elsewhere"]));
        let error = click_card_in(&state, USER, &elsewhere, &turn("s1")).await.unwrap_err();
        assert!(error.contains("この会話のファイルではありません"), "{error}");
        let theirs = card_for(&state, USER, json!(["chat:sent", "chat:theirs"]));
        let error = click_card_in(&state, USER, &theirs, &turn("s1")).await.unwrap_err();
        assert!(error.contains("見つかりません"), "{error}");
        // The card is the user's who was shown it.
        let mine = card_for(&state, USER, json!(["chat:sent"]));
        assert!(click_card_in(&state, OTHER, &mine, &turn("s1")).await.is_err(), "another user's click");
        // In another conversation than the file's, and in none.
        let error = click_card_in(&state, USER, &mine, &turn("s2")).await.unwrap_err();
        assert!(error.contains("この会話のファイルではありません"), "{error}");
        let stored = take_pending_operation(&state, &mine, USER).expect("a card that failed was put back");
        let error = execute_pending_operation_in(&state, USER, &stored.operation, None).await.unwrap_err();
        assert!(error.message.contains("この会話のファイルではありません"), "{}", error.message);
        assert!(broker.runs().is_empty(), "nothing was run: {:?}", broker.runs());
    }

    /// What runs is the card as it was kept: the arguments the user was shown.
    #[tokio::test]
    async fn an_approved_run_is_the_card_that_was_kept() {
        let broker = StandInBroker::start(Vec::new());
        let chat = chat_on(&broker);
        let state = chat.context.clone();
        chat.files.attach(USER, "s1", "sent", "売上.csv", "text/csv", b"shown");
        chat.files.attach(USER, "s1", "unshown", "給与.csv", "text/csv", b"not shown");
        let id = card_for(&state, USER, json!(["chat:sent"]));
        let shown = chat.pending.peek(&id).expect("kept");
        assert_eq!(shown["arguments"]["arguments"]["input_files"], json!(["chat:sent"]));
        assert!(shown["preview"]["arguments"].as_str().unwrap().contains("chat:sent"), "the card shows what will be read: {shown}");
        click_card_in(&state, USER, &id, &turn("s1")).await.unwrap();
        let runs = broker.runs();
        assert_eq!(runs[0].inputs.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>(), ["売上.csv"]);
        assert_eq!(runs[0].code, "print(open('売上.csv').read())");
    }
}

#[cfg(test)]
mod stopped_card_tests {
    use super::*;
    use crate::testing::{test_chat, AllUp};

    /// CS1: a card run at once under full access is held to the turn's
    /// stop: it does not start after it, and the result is the stop, not a
    /// failure of the operation.
    #[tokio::test]
    async fn an_automatic_run_ends_with_the_turn() {
        // A deployment with a web search (the machine says where it is).
        let deployment = FixedDeployment { search: SearchConfig { enabled: true, url: "http://127.0.0.1:1".to_string(), ..SearchConfig::default() }, ..FixedDeployment::default() };
        let state = ChatContext { chat: Arc::new(ChatState::new(Arc::new(deployment.clone()))), liveness: Arc::new(AllUp { deployment }), ..test_chat().context };
        let pending = pending_operation(
            WEB_SEARCH_KIND,
            json!({"tool": "web_search", "arguments": {"query": "x"}}),
            "x".to_string(),
            "web_search".to_string(),
            "summary".to_string(),
            "",
        );
        let result = ToolResult::pending("web_search", "call-1", 1, "waiting".to_string(), pending);
        let everything = ApprovalPolicy { full_access: true, auto_kinds: Default::default(), unattended: None, places: None };
        let stop = tokio_util::sync::CancellationToken::new();
        stop.cancel();
        let (settled, still_pending) =
            run_turn_stoppable(stop, settle_pending_result(&state, 1000, &everything, None, result)).await;
        assert!(still_pending.is_none());
        assert_eq!(settled.error.as_deref(), Some(STOPPED_TOOL_ERROR), "{settled:?}");
    }
}

#[cfg(test)]
mod web_search_card_tests {
    use super::*;
    use crate::testing::files_hosts;

    fn call(name: &str, arguments: Value) -> ToolCall {
        ToolCall {
            id: format!("call-{name}"),
            name: name.to_string(),
            arguments,
        }
    }

    fn policy(full_access: bool, auto: &[&str]) -> ApprovalPolicy {
        ApprovalPolicy {
            full_access,
            auto_kinds: auto.iter().map(|kind| kind.to_string()).collect(),
            unattended: None,
            places: None,
        }
    }

    /// SC-51: before anything is read a search runs; after, it is a card
    /// that shows the query, unless the user gave full access or always
    /// allows searches. Reads, tasks and MCP tools count; a search does not.
    #[test]
    fn a_search_after_a_read_waits_for_the_user() {
        let search = call("web_search", json!({"query": "社外秘 売上 2026"}));
        let ask = policy(false, &[]);
        let rows = ["row"];
        assert!(web_search_confirmation_card(&search, 1, false, &rows, &ask).is_none());
        let card = web_search_confirmation_card(&search, 1, true, &rows, &ask).unwrap();
        let pending = card.pending_operation.unwrap();
        assert_eq!(pending["kind"], WEB_SEARCH_KIND);
        assert!(pending["preview"]["arguments"].as_str().unwrap().contains("社外秘 売上 2026"));
        assert_eq!(approval_key(&pending), "web_search:row");
        assert!(web_search_confirmation_card(&search, 1, true, &rows, &policy(true, &[])).is_none());
        assert!(web_search_confirmation_card(&search, 1, true, &rows, &policy(false, &["web_search:row"])).is_none());
        // Another row, or the bare kind an old page sends, is not allowed.
        assert!(web_search_confirmation_card(&search, 1, true, &["other"], &policy(false, &["web_search:row"])).is_some());
        assert!(web_search_confirmation_card(&search, 1, true, &rows, &policy(false, &[WEB_SEARCH_KIND])).is_some());
        assert!(web_search_confirmation_card(&call("read_file", json!({})), 1, true, &rows, &ask).is_none());

        for (name, reads) in [
            ("read_file", true),
            ("search_rag", true),
            ("task", true),
            ("edit_file_lines", true),
            ("edit_file_replace", true),
            ("write_file", true),
            ("delete_file", false),
            ("mcp__mail__list", true),
            ("web_search", false),
            // An MCP server named "searxng" is an MCP server like any other.
            ("mcp__searxng__web_search", true),
            ("todo_write", false),
        ] {
            assert_eq!(tool_reads(&files_hosts().index(), name, &json!({})), reads, "{name}");
        }
    }
}

#[cfg(test)]
mod reads_args_tests {
    use super::*;

    /// A tool of an app's own given one of the conversation's files to work on
    /// (`ToolSpec::reads_args`) reads it, as `run_code` with its inputs does: the
    /// call counts as a read (SC-51), but not a call that names none, and it is no
    /// read of the user's storage that waits for a click on a row that confirms
    /// reads (what the model gets is a new file, not the file's content).
    #[test]
    fn a_tool_given_a_file_reads_it() {
        let convert = ToolSpec { reads_args: &["target"], ..row("convert_it", ai_host_contract::tool_policy::ToolProvider::Media, ToolClass::Bookkeeping, Switch::ALWAYS, |_| tool_def("convert_it", "d", json!({"type": "object", "properties": {}})), Detail::Args(&[]), Sources::Dropped) };
        let index = ToolIndex::new(vec![convert]);
        assert!(tool_reads(&index, "convert_it", &json!({"target": "chat:file_a"})));
        assert!(tool_reads(&index, "convert_it", &json!({"target": ["chat:file_a"]})));
        for none in [json!({}), json!({"target": ""}), json!({"target": "  "}), json!({"format": "flac"})] {
            assert!(!tool_reads(&index, "convert_it", &none), "{none}");
        }
        assert!(!reads_storage(&index, "convert_it", &json!({"target": "chat:file_a"})), "no read card");
    }
}
