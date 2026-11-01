//! Helpers of the tests of the loop that read both the harness's table and the server's own
//! rows (the files', the media's).

use super::*;

/// Every row, the files' and the media's (the apps') first, then the table's.
pub(super) fn all_specs() -> Vec<ToolSpec> {
    FileTool::ALL.iter().map(|tool| tool.spec()).chain(MediaTool::ALL.iter().map(|tool| tool.spec())).chain(Tool::ALL.iter().map(|tool| tool.spec())).collect()
}

/// The names `offer` offers: the files' app's tools, then the table's.
pub(super) fn offered_names(offer: &Offer) -> Vec<&'static str> {
    let files = FileTool::ALL.iter().copied().filter(|tool| tool.refusal(offer).is_none()).map(FileTool::name);
    let media = MediaTool::ALL.iter().copied().filter(|tool| tool.refusal(offer).is_none()).map(MediaTool::name);
    files.chain(media).chain(offered_tools(offer).into_iter().map(Tool::name)).collect()
}


/// `read_confirmation_card_seen_by` for a row that sees its result alone.
pub(super) fn read_confirmation_card(
    row: &crate::common::config::LlmModel,
    confirm: bool,
    call: &ToolCall,
    step: usize,
    selected_parent_path: &str,
    policy: &ApprovalPolicy,
    language: language::Language,
) -> Option<ToolResult> {
    read_confirmation_card_seen_by(
        &own_index(),
        row,
        &[row.id.as_str()],
        confirm,
        call,
        step,
        selected_parent_path,
        policy,
        language,
    )
}

/// The tools of a turn with the server's own apps alone.
pub(super) async fn tool_set_for_turn(state: &ServerChat, models: Option<&TurnModels>) -> ToolSet {
    ToolSet::for_turn_with(state, models, &test_files(state, 1000)).await
}
