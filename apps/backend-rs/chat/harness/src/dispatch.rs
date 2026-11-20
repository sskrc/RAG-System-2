//! The tools the loop runs itself, and the cards it runs: a call by its name
//! (`dispatch_tool`), and a card after its click (`execute_pending_operation_in`).
//! Both run in the conversation of the turn that runs them (`TurnRecord`): a
//! card the user clicked reads the conversation's files and files what it makes
//! as the call it stands for would have (chat-product-split-fx1-2026-11-14.md).
//! The tools of the app that runs the loop are the app's own: asked through
//! `OwnHosts`.

use super::*;

pub async fn dispatch_tool(
    state: &ChatContext,
    uid: u32,
    call: &ToolCall,
    step: usize,
    selected_parent_path: &str,
    // The rows the turn runs with: what a tool that shows the model a
    // picture asks whether its row takes images.
    models: &TurnModels,
    // `run_code` files its pictures under the turn's assistant message, so
    // they survive a reload instead of living in the event stream.
    turn: Option<&TurnRecord>,
    // What a vision model is asked for in a tool's image descriptions.
    language: super::language::Language,
) -> Result<ToolResult, ToolError> {
    let settings = state.settings.current();
    let Some(tool) = Tool::named(&call.name) else {
        if call.name.starts_with("mcp__") {
            // The pictures and sounds of the result go under the turn's message,
            // and a picture is shown to the model when its row takes them.
            let file_to = turn.map(FileTo::of_turn);
            let sink = McpSink { state, file_to: file_to.as_ref(), models: Some(models) };
            let mut result = state.chat.mcp.call_tool(&settings.ai_tool_policy, Some(&sink), &call.name, call.arguments.clone()).await?;
            result.tool = call.name.clone();
            result.call_id = call.id.clone();
            result.step = step;
            return Ok(result);
        }
        // A tool of the app's own (the files, the media): run as the loop runs it.
        let host_turn = HostTurn { uid, models, turn, language, selected_parent_path, progress: None };
        if let Some(result) = state.own.run_named(state, &host_turn, call, step).await {
            return result;
        }
        return Err(ToolError::final_error(format!("Unknown tool: {}", call.name)));
    };
    // The switch of the tool's row and the policy, now: a tool the admin took
    // out while the turn ran does not run (the dispatch used to look again in
    // some arms).
    let delegable = delegable_rows(models.rows(), Some(&models.steps_row()));
    if let Some(refused) = tool.refusal(&Offer::new(&settings, &state.liveness, &delegable)) {
        return Err(refused);
    }
    // The conversation the call runs in: where a `chat:<id>` is looked for.
    match tool {
        Tool::RunCode => Ok(run_code_impl(state, uid, call, step, selected_parent_path, models, turn).await?),
        Tool::WebSearch => Ok(run_web_search(state, &call.arguments, &call.id, step, turn).await?),
        Tool::HttpRequest => Ok(run_http_request(state, &call.arguments, &call.id, step).await?),
        Tool::CreateSimulation => create_simulation_impl(state, call, step, turn).await,
        Tool::UpdateSimulation => update_simulation_impl(state, uid, call, step, turn).await,
        Tool::BrowserNavigate => run_browser_navigate(state, call, step, turn).await,
        Tool::BrowserSnapshot => run_browser_snapshot(state, call, step, turn).await,
        Tool::BrowserClick | Tool::BrowserType => {
            let session_key = turn.map(|t| t.session_id.as_str()).unwrap_or("ephemeral");
            build_browser_pending(call, step, session_key)
        }
        Tool::BrowserScroll => run_browser_scroll(state, call, step, turn).await,
        Tool::BrowserScreenshot => run_browser_screenshot(state, call, step, turn).await,
        Tool::BrowserPreviewHtml => run_browser_preview_html(state, uid, call, step, turn).await,
        // The turn's own tools run in its loop (`AgentLoop`).
        Tool::TodoWrite | Tool::AskUser | Tool::Task | Tool::SearchTools => Err(ToolError::final_error(format!("{} is the conversation's own tool", tool.name()))),
    }
}

pub async fn execute_mcp_operation(state: &ChatContext, operation: &Value, file_to: Option<&FileTo>) -> Result<Value, ToolError> {
    // No models: what the card ran is told to the model after the click, and
    // a picture in it is the model's to open (`open_original_file`).
    let sink = McpSink { state, file_to, models: None };
    state.chat.mcp.execute_operation(&state.settings.current().ai_tool_policy, operation.clone(), Some(&sink)).await
}

/// What came of a card that was run: what the screen and the model are told
/// (`outcome`), and the pictures a read brought for the model, as base64 of
/// the copies a converter made (`ToolResult::llm_images`). They ride apart
/// from `outcome`, which goes to the screen and the trace.
#[derive(Debug, Clone)]
pub struct CardRun {
    pub outcome: Value,
    pub images: Vec<String>,
}

impl From<Value> for CardRun {
    fn from(outcome: Value) -> Self {
        Self { outcome, images: Vec::new() }
    }
}

#[cfg(any(test, feature = "test-support"))]
pub async fn execute_pending_operation(
    state: &ChatContext,
    uid: u32,
    operation: &Value,
) -> Result<Value, ToolError> {
    execute_pending_operation_in(state, uid, operation, None).await.map(|run| run.outcome)
}

/// Runs a card. `turn` is the conversation of the turn that runs it (the turn
/// whose policy let it through, or the one that answers the click): a read it
/// stands for looks for a `chat:<id>` there and nowhere else, and what it
/// makes in the conversation (a run's figures, an MCP result's pictures and
/// sounds) goes under that turn's message. With none, the card reads no file
/// of any conversation and files nothing.
pub async fn execute_pending_operation_in(
    state: &ChatContext,
    uid: u32,
    operation: &Value,
    turn: Option<&TurnRecord>,
) -> Result<CardRun, ToolError> {
    // A read the click let through runs as any tool does: dropped at a stop.
    if operation.get(HOST_CALL_FIELD).is_none() && field_str(operation, "kind") == Some(READ_TOOL_KIND) {
        return unless_turn_stopped(execute_read_tool_operation(state, uid, operation, turn)).await;
    }
    // A card of an app that runs in this process: its click is the app's. Its
    // tools may run long (a download, a job): a stop of the turn drops the run,
    // as it drops an app's that is only talked to. An app's answer may show the
    // model pictures, as a read's does.
    if operation.get(HOST_CALL_FIELD).is_some() {
        return unless_turn_stopped(execute_own_operation(state, uid, operation)).await;
    }
    if field_str(operation, "kind") == Some(HOST_TOOL_KIND) {
        return unless_turn_stopped(execute_host_operation(state, uid, operation)).await;
    }
    execute_card(state, uid, operation, turn).await.map(CardRun::from)
}

/// The cards whose run brings the model no picture.
async fn execute_card(state: &ChatContext, uid: u32, operation: &Value, turn: Option<&TurnRecord>) -> Result<Value, ToolError> {
    let kind = field_str(operation, "kind").ok_or_else(|| "kind is required".to_string())?;
    if let Some(tool) = Tool::named(kind) {
        // A card made before the admin took its tool out does not run after
        // (SR-4, SE-78): the switch of the tool's row, at the click as at the
        // card.
        let settings = state.settings.current();
        if let Some(refused) = tool.refusal(&Offer::new(&settings, &state.liveness, &[])) {
            return Err(refused);
        }
        return match tool {
            Tool::WebSearch => unless_turn_stopped(async { Ok(execute_web_search_operation_in(state, operation, turn).await?) }).await,
            Tool::HttpRequest => unless_turn_stopped(async { Ok(execute_http_request_operation(state, operation).await?) }).await,
            Tool::BrowserClick | Tool::BrowserType => unless_turn_stopped(execute_browser_operation(state, operation, turn)).await,
            // The tools whose calls are not cards.
            Tool::RunCode
            | Tool::TodoWrite
            | Tool::AskUser
            | Tool::Task
            | Tool::SearchTools
            | Tool::CreateSimulation
            | Tool::UpdateSimulation
            | Tool::BrowserNavigate
            | Tool::BrowserSnapshot
            | Tool::BrowserScroll
            | Tool::BrowserScreenshot
            | Tool::BrowserPreviewHtml => Err(ToolError::final_error(format!("unsupported operation kind: {kind}"))),
        };
    }
    match kind {
        "mcp_call" => {
            // The pictures and sounds of the result go under the turn's message.
            let file_to = turn.map(FileTo::of_turn);
            unless_turn_stopped(execute_mcp_operation(state, operation, file_to.as_ref())).await
        }
        TASK_DELEGATE_KIND => Ok(execute_task_delegate_operation(state, uid, operation).await?),
        "code_sandbox_save" => Ok(execute_code_sandbox_save(state, uid, operation).await?),
        _ => Err(ToolError::final_error(format!("unsupported operation kind: {kind}"))),
    }
}
