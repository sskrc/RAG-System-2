//! Helpers of the tests of the loop that read both the harness's table and the server's own
//! rows (the files').

use super::*;

/// Every row, the files' (the app's) first, then the table's.
pub(super) fn all_specs() -> Vec<ToolSpec> {
    FileTool::ALL.iter().map(|tool| tool.spec()).chain(Tool::ALL.iter().map(|tool| tool.spec())).collect()
}

/// The names `offer` offers: the files' app's tools, then the table's.
pub(super) fn offered_names(offer: &Offer) -> Vec<&'static str> {
    let files = FileTool::ALL.iter().copied().filter(|tool| tool.refusal(offer).is_none()).map(FileTool::name);
    files.chain(offered_tools(offer).into_iter().map(Tool::name)).collect()
}
