//! The loop's entrance to the files' tools, for the tests that run the loop in
//! this process (the chat's turns run on AI-Router: `ServerHosts` is what a
//! `ChatContext` has to hold, and the tests of the loop are its only caller).
//!
//! What the screen and the router know of a tool of the files is
//! [`HostToolSpec`] (`fs_host.rs`). What only the loop that runs here asks of
//! it (how its card is described, what becomes of its sources, which arguments
//! its guard leaves out, the place a call changes) is written here, one row to a
//! tool, over the tool's own facts. Nothing in this file is read by a turn on
//! the router: it goes with `ServerChat`'s `ChatContext` (ai-router-split-2026-11-02.md).

use super::*;
use ai_harness::{Detail, HostToolSet, Offer, Sources, Switch, ToolClass, ToolIndex, ToolSpec, TurnModels, HOST_CALL_TIMEOUT};

/// The photo library's switch: the admin's.
const PHOTO_EXPLORER: Switch = Switch::new(|offer| offer.settings.photo_explorer_enabled, ai_harness::disabled_error);

/// The app that runs the cards of `id` for `uid`, built for the click: the
/// server's own app needs no connection, and no turn (`HostTools::in_process`).
pub(super) fn local_host(state: &ServerChat, uid: u32, id: &str) -> Option<Arc<dyn HostTools>> {
    match id {
        FS_HOST_ID => Some(Arc::new(FsHost::for_card(state, uid)) as Arc<dyn HostTools>),
        _ => None,
    }
}

/// The apps a turn holds: the files' (the server's own, which this turn's
/// message and open folder shape) and `callers`', the apps that call the chat.
pub(super) fn own_hosts(
    state: &ServerChat,
    uid: u32,
    models: &TurnModels,
    turn: Option<&TurnRecord>,
    language: Language,
    selected_parent_path: &str,
    callers: &HostToolSet,
) -> HostToolSet {
    let files = Arc::new(FsHost::for_router_turn(state, uid, turn, Some(&models.row().id), language, selected_parent_path));
    let own = |set: &HostToolSet| set.with_own(files.clone(), own_specs());
    own(callers).unwrap_or_else(|error| {
        // An app that took a name of the server's own: the turn goes on with
        // the server's own tools alone.
        tracing::error!(%error, "AI chat: the callers' tools could not be put with the server's own");
        own(&HostToolSet::default()).unwrap_or_default()
    })
}

/// A call of a tool of the files, run as the loop runs it (the app is asked,
/// the card is made), for what calls a tool by its name with no loop around
/// it. `confirm_reads` is the loop's (a read card stops a read before the app).
pub(super) async fn run_in_process(
    state: &ServerChat,
    uid: u32,
    call: &ToolCall,
    step: usize,
    selected_parent_path: &str,
    models: &TurnModels,
    turn: Option<&TurnRecord>,
    language: Language,
) -> Result<ToolResult, ToolError> {
    let host = FsHost::for_router_turn(state, uid, turn, Some(&models.row().id), language, selected_parent_path);
    if let Some(tool) = FileTool::named(&call.name) {
        if let Some(refused) = host.refusal(tool) {
            return Err(refused);
        }
    }
    let hosts: Vec<Arc<dyn HostTools>> = vec![Arc::new(host)];
    let hosts = HostToolSet::new(hosts).map_err(|error| ToolError::final_error(error.to_string()))?;
    let entry = hosts.find(&call.name).ok_or_else(|| ToolError::final_error(format!("Unknown tool: {}", call.name)))?;
    entry.run(HOST_CALL_TIMEOUT, call, step, false, false).await
}

/// What the app says of itself in the loop's prompt: what it says to the router
/// (`router_turn::app_rules`), and what only the loop that runs here asks.
pub(super) fn app_prompt() -> ai_harness::AppPrompt {
    let rules = super::router_turn::base_rules();
    ai_harness::AppPrompt {
        identity: rules.identity.unwrap_or_default(),
        rules: rules.rules,
        cautions: rules.cautions,
        child_rules: rules.child_rules,
        substitutions: Vec::new(),
        check_before_change: "削除・上書き・移動の前に read_file / inspect_file / list_files で対象を確かめ、".to_string(),
        filed_sound_hint: "文字にするなら media_transcript に {reference} を渡します。".to_string(),
        filed_image_hint: "画像の中身を見るには、上の chat:<id> を open_original_file に渡します。".to_string(),
        user_agent: "RAG-System-chat/1".to_string(),
    }
}

/// The rows of the files' tools, in the order they are offered: what a turn's
/// set is given with them (`HostToolSet::with_own`).
pub(super) fn own_specs() -> Vec<ToolSpec> {
    FileTool::ALL.iter().map(|tool| loop_row(*tool)).collect()
}

/// The index of the server's own apps' rows, for what is run with no turn
/// around it (the click on a card).
pub(super) fn own_index() -> ToolIndex {
    ToolIndex::new(own_specs())
}

/// What only the loop asks of a tool of the files.
struct LoopFacts {
    /// How a running call is told on its card.
    detail: Detail,
    /// What becomes of the sources a result carries.
    sources: Sources,
    /// Arguments that carry what a call writes rather than where: the loop
    /// guard's signature leaves them out.
    body: &'static [&'static str],
    /// The place a call changes, read off its arguments.
    target: Option<fn(&Value) -> Option<String>>,
    /// A call's content is what the panel shows, and is not folded into a summary.
    shown_whole: bool,
}

impl LoopFacts {
    const fn new(detail: Detail, sources: Sources) -> Self {
        Self { detail, sources, body: &[], target: None, shown_whole: false }
    }
}

fn loop_facts(tool: FileTool) -> LoopFacts {
    match tool {
        FileTool::SearchRag => LoopFacts { ..LoopFacts::new(Detail::Args(&["query", "queries", "query_match", "top_k"]), Sources::Kept) },
        FileTool::SearchFiles => LoopFacts { ..LoopFacts::new(Detail::Args(&["query", "exact_name", "include_dirs", "max_results", "max_depth"]), Sources::Dropped) },
        FileTool::ListFiles => LoopFacts { ..LoopFacts::new(Detail::Args(&["target", "max_entries"]), Sources::Dropped) },
        FileTool::ListChatFiles => LoopFacts { ..LoopFacts::new(Detail::Args(&[]), Sources::Dropped) },
        FileTool::ReadFile => LoopFacts { ..LoopFacts::new(Detail::Args(&["target", "query", "start_line", "end_line", "limit", "max_chars"]), Sources::Dropped) },
        FileTool::OpenOriginalFile => LoopFacts { ..LoopFacts::new(Detail::Args(&["target", "query", "max_chars"]), Sources::Kept) },
        FileTool::InspectFile => LoopFacts { ..LoopFacts::new(Detail::Args(&["target"]), Sources::Dropped) },
        FileTool::GrepFiles => LoopFacts { ..LoopFacts::new(Detail::Args(&["pattern", "path", "glob", "max_results"]), Sources::Dropped) },
        FileTool::EditFileReplace => LoopFacts { body: &["replace", "newString", "new_string", "new"], target: Some(plain_target), ..LoopFacts::new(Detail::Args(&["target", "search", "old", "oldString", "replace_all"]), Sources::Dropped) },
        FileTool::EditFileLines => LoopFacts { body: &["replacement", "new_content"], target: Some(plain_target), ..LoopFacts::new(Detail::Args(&["target", "start_line", "start", "end_line", "end"]), Sources::Dropped) },
        FileTool::WriteFile => LoopFacts { body: &["content", "new_content", "text"], target: Some(write_target), ..LoopFacts::new(Detail::Args(&["target", "overwrite"]), Sources::Dropped) },
        FileTool::MoveFile => LoopFacts { target: Some(plain_target), ..LoopFacts::new(Detail::Args(&["target", "destination", "new_name"]), Sources::Dropped) },
        FileTool::DeleteFile => LoopFacts { target: Some(plain_target), ..LoopFacts::new(Detail::Args(&["target"]), Sources::Dropped) },
        FileTool::CreateDirectory => LoopFacts { target: Some(directory_target_of), ..LoopFacts::new(Detail::Args(&["target"]), Sources::Dropped) },
        FileTool::PhotoSearch => LoopFacts { ..LoopFacts::new(Detail::Args(&["query", "queries", "query_match", "people", "people_match", "cameras", "camera_match", "places", "place_match", "date_from", "date_to", "media_type", "limit"]), Sources::AnswerOnly) },
        FileTool::SaveChatFiles => LoopFacts { ..LoopFacts::new(Detail::Args(&["parent_path"]), Sources::Dropped) },
        FileTool::PresentFiles => LoopFacts { shown_whole: true, ..LoopFacts::new(Detail::Args(&["paths", "note"]), Sources::Dropped) },
    }
}

fn definition_of(tool: FileTool) -> fn(&Offer) -> ToolDef {
    match tool {
        FileTool::SearchRag => |_| FileTool::SearchRag.definition(),
        FileTool::SearchFiles => |_| FileTool::SearchFiles.definition(),
        FileTool::ListFiles => |_| FileTool::ListFiles.definition(),
        FileTool::ListChatFiles => |_| FileTool::ListChatFiles.definition(),
        FileTool::ReadFile => |_| FileTool::ReadFile.definition(),
        FileTool::OpenOriginalFile => |_| FileTool::OpenOriginalFile.definition(),
        FileTool::InspectFile => |_| FileTool::InspectFile.definition(),
        FileTool::GrepFiles => |_| FileTool::GrepFiles.definition(),
        FileTool::EditFileReplace => |_| FileTool::EditFileReplace.definition(),
        FileTool::EditFileLines => |_| FileTool::EditFileLines.definition(),
        FileTool::WriteFile => |_| FileTool::WriteFile.definition(),
        FileTool::MoveFile => |_| FileTool::MoveFile.definition(),
        FileTool::DeleteFile => |_| FileTool::DeleteFile.definition(),
        FileTool::CreateDirectory => |_| FileTool::CreateDirectory.definition(),
        FileTool::PhotoSearch => |_| FileTool::PhotoSearch.definition(),
        FileTool::SaveChatFiles => |_| FileTool::SaveChatFiles.definition(),
        FileTool::PresentFiles => |_| FileTool::PresentFiles.definition(),
    }
}

fn loop_row(tool: FileTool) -> ToolSpec {
    let facts = tool.facts();
    let loop_facts = loop_facts(tool);
    ToolSpec {
        name: facts.name,
        provider: facts.provider,
        class: match facts.role {
            Role::Reads => ToolClass::Read,
            Role::EditsText => ToolClass::EditText,
            Role::ChangesFiles => ToolClass::ChangeFiles,
            Role::Shows => ToolClass::Bookkeeping,
        },
        switch: if tool == FileTool::PhotoSearch { PHOTO_EXPLORER } else { Switch::ALWAYS },
        definition: definition_of(tool),
        detail: loop_facts.detail,
        sources: loop_facts.sources,
        body: loop_facts.body,
        guide: facts.guide,
        job: None,
        defer: facts.defer,
        heavy: false,
        target: loop_facts.target,
        shown_whole: loop_facts.shown_whole,
    }
}

/// The place an edit, a move or a delete is about, as the ledger of undone work
/// keeps it (`ToolSpec::target`).
fn plain_target(args: &Value) -> Option<String> {
    field_str_any(args, &["target", "path", "file"]).map(normalize_virtual_path)
}

/// The file a `write_file` is about: where the card would write it, or what
/// the arguments name when that cannot be told.
fn write_target(args: &Value) -> Option<String> {
    write_file_destination(args)
        .ok()
        .or_else(|| field_str_any(args, &["target", "path", "file", "filename", "name"]).map(normalize_virtual_path))
}

fn directory_target_of(args: &Value) -> Option<String> {
    directory_target(args).ok().map(normalize_virtual_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every argument a card shows is one the tool offers; the body arguments the
    /// loop guard leaves out are the edit tools' own; a tool of the files starts no job.
    #[test]
    fn the_shown_arguments_are_in_the_schema() {
        for spec in own_specs() {
            let definition = (spec.definition)(&Offer::new(&Default::default(), &ai_harness::testing::AllUp::default(), &[]));
            let properties = definition.parameters["properties"].as_object().unwrap_or_else(|| panic!("{} has no properties", spec.name));
            if let Detail::Args(shown) = spec.detail {
                for arg in shown {
                    assert!(properties.contains_key(*arg), "{}: {arg} is shown but not offered", spec.name);
                }
            }
            if !spec.body.is_empty() {
                assert_eq!(spec.class, ToolClass::EditText, "{}", spec.name);
            }
            assert!(spec.job.is_none(), "{}", spec.name);
            assert_eq!(definition.name, spec.name);
        }
    }

    /// The loop's rows are the tools' own facts with the loop's: the same names, in the same order.
    #[test]
    fn the_rows_are_the_tools_in_their_order() {
        let host = FsHost::for_card(&crate::api::test_support::test_chat(), 1000);
        let rows: Vec<&str> = own_specs().iter().map(|spec| spec.name).collect();
        let tools: Vec<String> = host.tools().into_iter().map(|spec| spec.name).collect();
        assert_eq!(rows, tools);
    }
}
