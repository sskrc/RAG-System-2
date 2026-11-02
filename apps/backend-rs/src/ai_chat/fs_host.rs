//! The files' tools, as the server's own app (ai-router-2026-11-01.md B3b).
//!
//! The chat is becoming a server that other apps call, and what makes it a
//! RAG-System chat is its files: searching them, reading them, editing,
//! moving and deleting them, showing them. Those tools are not the harness's.
//! They are an app's tools, `FsHost`, which a turn holds as it holds the tools
//! of any app that calls the chat (`host_tools.rs`): the loop offers their
//! definitions, asks the app to run each call, and for a tool that changes
//! something asks it twice (`Preview` makes the card, `Execute` runs it after
//! the click). What the app does for each call is what the built-in tools did.
//! Nothing about a tool changed in the move: its arguments, its checks (the
//! ACL, the file pinned by uuid and SHA-256, read before edit), its cards,
//! its results.
//!
//! This is an app of the process, not a connection ([`HostTools::in_process`]):
//! its calls are not timed, its cards are the cards the screen draws by
//! their `kind`, and "always allow" remembers that kind. A card is the
//! operation `Preview` made (`safety.rs` holds it as it did): `operation_ref`
//! is what pins it on this side, the fields of the operation that the click
//! runs on and that were fixed when the card was made.

use super::*;
use crate::common::settings::Settings;
use crate::common::tool_policy::ToolProvider as P;

/// The id by which this app's cards are run.
pub(super) const FS_HOST_ID: &str = "fs";

macro_rules! file_tools {
    ($($tool:ident),* $(,)?) => {
        /// The files' tools, in the order the chat offers them.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub(super) enum FileTool {
            $($tool),*
        }

        impl FileTool {
            pub(super) const ALL: &'static [FileTool] = &[$(FileTool::$tool),*];
        }
    };
}

file_tools! {
    SearchRag,
    SearchFiles,
    ListFiles,
    ListChatFiles,
    ReadFile,
    OpenOriginalFile,
    InspectFile,
    GrepFiles,
    EditFileReplace,
    EditFileLines,
    WriteFile,
    MoveFile,
    DeleteFile,
    CreateDirectory,
    PhotoSearch,
    SaveChatFiles,
    PresentFiles,
}

impl FileTool {
    pub(super) fn named(name: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|tool| tool.name() == name)
    }

    pub(super) fn name(self) -> &'static str {
        self.facts().name
    }

    /// Why the tool is not to be offered or run now: the admin's switch for it
    /// is off, or the policy takes it out. What a turn offers, what a call runs
    /// and what a card runs all ask this one question, so a tool is out in all
    /// three or in none.
    pub(super) fn refusal(self, settings: &Settings) -> Option<ToolError> {
        let facts = self.facts();
        if !(facts.switch)(settings) {
            return Some(disabled_error(facts.name));
        }
        if !settings.ai_tool_policy.allows(facts.provider.key(), facts.name) {
            return Some(ToolError::final_error(format!("{} は方針で使えません", facts.name)));
        }
        None
    }

    /// The tool's facts.
    pub(super) fn facts(self) -> FileToolFacts {
        match self {
            FileTool::SearchRag => file_tool("search_rag", P::Files, Role::Reads),
            FileTool::SearchFiles => file_tool("search_files", P::Files, Role::Reads),
            FileTool::ListFiles => file_tool("list_files", P::Files, Role::Reads),
            FileTool::ListChatFiles => FileToolFacts { guide: &["この会話の添付 (利用者のもの・AI が作ったもの) は、path ではなく chat:<id> で指します。ターンの頭に最近のファイルの id が書かれています。全部は list_chat_files で引けます。chat:<id> は read_file・inspect_file・open_original_file・image_upscale・ffmpeg_convert・separate_audio・media_transcript・video_frames・run_code の input_files に渡せます。入力が chat:<id> で、保存先を言われていなければ、できたファイルも会話のファイルになります。"], ..file_tool("list_chat_files", P::Files, Role::Reads) },
            FileTool::ReadFile => FileToolFacts { guide: &["read_file は start_line / end_line (または limit) で範囲を読めます。大きいファイルは範囲で読んでください。行番号付き出力の行頭「番号|」はファイルの内容ではないので、search や expected_text に含めないでください。"], ..file_tool("read_file", P::Files, Role::Reads) },
            FileTool::OpenOriginalFile => FileToolFacts { guide: &["検索でヒットした画像がユーザーの探しているものか確信が持てない場合は、open_original_file で画像本体を確認してから答えてください。tool 結果に images が添付されている場合はその画像を直接確認できます。"], ..file_tool("open_original_file", P::Files, Role::Reads) },
            FileTool::InspectFile => file_tool("inspect_file", P::Files, Role::Reads),
            FileTool::GrepFiles => FileToolFacts { guide: &["ファイル本文の字句 (識別子・設定キー・固有の文言) を探すときは grep_files を使ってください。結果の path:行番号 は read_file の start_line / edit_file_lines にそのまま使えます。意味で探すときは search_rag です。"], ..file_tool(GREP_TOOL_NAME, P::Files, Role::Reads) },
            FileTool::EditFileReplace => FileToolFacts {
                guide: &[
                    "edit_file_replace / edit_file_lines / 既存ファイルへの write_file の前には、必ず read_file で対象ファイルの最新内容を読んでください。読まずに編集提案するとエラーになります。",
                    "edit_file_replace の search はインデント・空白の違いを自動で吸収しますが、複数箇所に一致すると失敗します。前後の行を含めて一意にしてください。確認待ち操作の preview.diff に変更差分が入るので、意図と違えば作り直してください。",
                    ],
                tracked: true,
                ..file_tool("edit_file_replace", P::Files, Role::EditsText)
            },
            FileTool::EditFileLines => FileToolFacts { tracked: true, ..file_tool("edit_file_lines", P::Files, Role::EditsText) },
            FileTool::WriteFile => FileToolFacts { guide: &["既存ファイル全体の上書きは write_file に overwrite=true を明示した場合だけ実行できます。部分的な変更は edit_file_replace を優先してください。"], tracked: true, ..file_tool("write_file", P::Files, Role::EditsText) },
            FileTool::MoveFile => FileToolFacts { tracked: true, ..file_tool("move_file", P::Files, Role::ChangesFiles) },
            FileTool::DeleteFile => FileToolFacts { tracked: true, ..file_tool("delete_file", P::Files, Role::ChangesFiles) },
            FileTool::CreateDirectory => FileToolFacts { guide: &["フォルダを作るときは create_directory を使ってください (途中のフォルダもまとめて作成されます)。まだ無いフォルダへ move_file / write_file するときは、先に create_directory で作成してください。"], tracked: true, ..file_tool("create_directory", P::Files, Role::ChangesFiles) },
            FileTool::PhotoSearch => FileToolFacts {
                guide: &[
                    "写真・動画を、画像内容、登録人物/顔、カメラ、場所、撮影日時のいずれか、またはそれらの組み合わせで探す場合は photo_search を使ってください。一般文書など画像以外も含む横断的な内容検索には search_rag を使ってください。",
                    "photo_search では異なるカテゴリ（画像内容・人物・カメラ・場所・日時）をANDで組み合わせます。同じカテゴリのOR条件は配列と *_match=any、AND条件は配列と *_match=all を使ってください。",
                    "photo_search の query/queries には「船の前」「ピースしている」など画像内容だけを入れ、人物名は people、カメラは cameras、地名・施設名は places、撮影範囲は date_from/date_to に分けてください。",
                    "例: nubia Z80 Ultraで千葉県にて佐藤と鈴木が船の前でピースしている画像は、photo_search の people=[佐藤,鈴木], people_match=all, cameras=[nubia Z80 Ultra], places=[千葉県], queries=[船の前,ピースしている], query_match=all とします。",
                    ],
                switch: |settings| settings.photo_explorer_enabled,
                ..file_tool("photo_search", P::Photos, Role::Reads)
            },
            FileTool::SaveChatFiles => FileToolFacts { guide: &["会話のファイル (利用者の添付も、generate_image / generate_music を output=chat で作ったものも) は、フォルダに保存されていません。ユーザーが保存を頼んだら save_chat_files に、list_chat_files や結果に書かれたファイルの id と保存先の parent_path を渡します。"], defer: true, ..file_tool("save_chat_files", P::Files, Role::ChangesFiles) },
            FileTool::PresentFiles => FileToolFacts { guide: &["present_files はユーザーに見せるべきファイルだけに使ってください。"], ..file_tool("present_files", P::Files, Role::Shows) },
        }
    }

    /// What the model is given of the tool: its name, what it is for and the
    /// schema of its arguments.
    pub(super) fn definition(self) -> ToolDef {
        match self {
            FileTool::SearchRag => host_defs::search_rag(),
            FileTool::SearchFiles => host_defs::search_files(),
            FileTool::ListFiles => host_defs::list_files(),
            FileTool::ListChatFiles => host_defs::list_chat_files(),
            FileTool::ReadFile => host_defs::read_file(),
            FileTool::OpenOriginalFile => host_defs::open_original_file(),
            FileTool::InspectFile => host_defs::inspect_file(),
            FileTool::GrepFiles => host_defs::grep_files(),
            FileTool::EditFileReplace => host_defs::edit_file_replace(),
            FileTool::EditFileLines => host_defs::edit_file_lines(),
            FileTool::WriteFile => host_defs::write_file(),
            FileTool::MoveFile => host_defs::move_file(),
            FileTool::DeleteFile => host_defs::delete_file(),
            FileTool::CreateDirectory => host_defs::create_directory(),
            FileTool::PhotoSearch => host_defs::photo_search(),
            FileTool::SaveChatFiles => host_defs::save_chat_files(),
            FileTool::PresentFiles => host_defs::present_files(),
        }
    }

    /// The tool as the app offers it to a turn: its definition, whether a call
    /// is a card (a tool that changes files) and whether a call reads what the
    /// user can see.
    pub(super) fn host_spec(self) -> HostToolSpec {
        let facts = self.facts();
        let definition = self.definition();
        let changes = matches!(facts.role, Role::EditsText | Role::ChangesFiles);
        HostToolSpec {
            approval: if changes { HostApproval::Always } else { HostApproval::None },
            reads: matches!(facts.role, Role::Reads | Role::EditsText),
            preview: changes,
            defer: facts.defer,
            // What a call changes is named by the arguments the ledger of work left
            // undone reads: a router's turn follows a failed edit, move or delete
            // by them. The tools that edit text stand for each other.
            target_args: if facts.tracked { TARGET_ARGS.iter().map(|key| key.to_string()).collect() } else { Vec::new() },
            family: (facts.role == Role::EditsText).then(|| "content".to_string()),
            ..HostToolSpec::new(definition.name, definition.description, definition.parameters)
        }
    }
}

/// The arguments a call of the files' tools names a place by, in the order the
/// ledger of undone work reads them.
const TARGET_ARGS: [&str; 5] = ["target", "path", "file", "filename", "name"];

/// The error of a tool the admin switched off.
fn disabled_error(tool: &str) -> ToolError {
    ToolError::final_error(format!("{tool} は管理者が無効にしています"))
}

/// What a tool of the files does with what the user can see.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Role {
    /// Reads files, their index or their media: a call counts as a read, and on a
    /// row that confirms reads it is a card.
    Reads,
    /// Changes a file's text through a card. A miss can quote the file, so a call
    /// counts as a read too; the tools that edit text stand for each other.
    EditsText,
    /// Moves, deletes, makes or saves a file or a folder through a card.
    ChangesFiles,
    /// Shows files to the user: the turn's own bookkeeping.
    Shows,
}

/// One tool's facts, which are the tool's own: the app's offer of it
/// ([`FileTool::host_spec`]), the switch and the policy that take it out
/// ([`FileTool::refusal`]) and the lines the prompt says of it.
#[derive(Clone, Copy)]
pub(super) struct FileToolFacts {
    pub name: &'static str,
    /// What the tool is for, as the token's policy names it (`builtin:files`).
    pub provider: P,
    pub role: Role,
    /// Whether the admin's settings offer the tool.
    pub switch: fn(&Settings) -> bool,
    /// Named in one line, its definition loaded when the model asks
    /// (`tool_search`): the tools a turn seldom needs.
    pub defer: bool,
    /// A call names the place it changes by `TARGET_ARGS`, for the ledger of work
    /// left undone.
    pub tracked: bool,
    /// The prompt's lines about this tool, given while it is offered.
    pub guide: &'static [&'static str],
}

/// A tool of the files without a switch, a guide or a ledger.
fn file_tool(name: &'static str, provider: P, role: Role) -> FileToolFacts {
    FileToolFacts { name, provider, role, switch: |_| true, defer: false, tracked: false, guide: &[] }
}


/// The files' tools of a turn: the turn's user, rows, message, language and
/// the folder the screen has open.
#[derive(Clone)]
pub(super) struct FsHost {
    state: ServerChat,
    uid: u32,
    /// The router's row (or bundle) the turn runs on: what a tool that shows
    /// the model a picture asks whether it takes images. None for the app
    /// built for a click on a card, which looks at no picture.
    row: Option<String>,
    /// The message a tool files into (a picture it makes, a file it saves).
    turn: Option<TurnRecord>,
    language: Language,
    /// What a tool that names no folder takes (the open folder).
    selected_parent_path: String,
}

impl FsHost {
    /// The app that answers the router's calls of a turn: the turn's message
    /// and open folder, and no row of ours (the model is the router's).
    pub(super) fn for_router_turn(state: &ServerChat, uid: u32, turn: Option<&TurnRecord>, row: Option<&str>, language: Language, selected_parent_path: &str) -> Self {
        Self { state: state.clone(), uid, row: row.map(str::to_string), turn: turn.cloned(), language, selected_parent_path: selected_parent_path.to_string() }
    }

    /// The app that runs a card after its click: no turn, and no row.
    pub(super) fn for_card(state: &ServerChat, uid: u32) -> Self {
        Self { state: state.clone(), uid, row: None, turn: None, language: Default::default(), selected_parent_path: "/".to_string() }
    }

    /// Whether the switch of the tool's row and the policy have taken it out
    /// now: a tool the admin took out while a turn ran does not run, and a
    /// card made before does not run after.
    pub(super) fn refusal(&self, tool: FileTool) -> Option<ToolError> {
        tool.refusal(&self.state.settings.current())
    }

    /// One call of a tool, as its result: what the built-in tool answered.
    async fn run_tool(&self, tool: FileTool, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
        let selected_parent_path = self.selected_parent_path.as_str();
        let turn = self.turn.as_ref();
        let language = self.language;
        // The conversation the call runs in: where a `chat:<id>` is looked for.
        let session = turn.map(|turn| turn.session_id.as_str());
        let _ = (language, selected_parent_path);
        match tool {
        FileTool::SearchRag => Ok(rag_search_impl(state, uid, &call.arguments, &call.id, step).await?),
        FileTool::SearchFiles => {
            let query = field_str_any(
                &call.arguments,
                &["query", "filename", "name", "target", "path", "file"],
            )
            .map(str::to_string)
            .unwrap_or_else(|| query_text_from_value(&call.arguments));
            let max_results = as_usize(
                call.arguments.get("max_results"),
                DEFAULT_MAX_SEARCH_RESULTS,
            )
            .clamp(1, 25);
            let max_scan_dirs =
                as_usize(call.arguments.get("max_scan_dirs"), DEFAULT_MAX_SCAN_DIRS).clamp(1, 5000);
            let max_depth =
                as_usize(call.arguments.get("max_depth"), DEFAULT_MAX_SEARCH_DEPTH).clamp(0, 64);
            let exact_name = as_bool(call.arguments.get("exact_name")).unwrap_or(false);
            let include_dirs = as_bool(call.arguments.get("include_dirs")).unwrap_or(true);
            let search = search_files_impl(
                state,
                uid,
                &query,
                max_results,
                max_scan_dirs,
                max_depth,
                exact_name,
                include_dirs,
            )
            .await?;
            let items = search.files;
            let mut lines = vec![
                format!("search_files 結果: query={query}"),
                format!("走査ディレクトリ数: {}", search.scanned_dirs),
            ];
            if search.truncated {
                lines.push("注記: 走査上限に達したため結果は一部です。".to_string());
            }
            if items.is_empty() {
                lines.push("一致するファイルは見つかりませんでした。".to_string());
            }
            for item in &items {
                let path = item.get("path").and_then(Value::as_str).unwrap_or("");
                let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
                let size = item.get("size").and_then(Value::as_u64).unwrap_or(0);
                lines.push(format!("- {path} ({kind}, {size} bytes)"));
            }
            let mut result = ToolResult::ok(&call.name, &call.id, step, lines.join("\n"));
            result.sources = items
                .iter()
                .map(|item| {
                    let path = item.get("path").and_then(Value::as_str).unwrap_or("");
                    let filename = item.get("name").and_then(Value::as_str).unwrap_or(path);
                    let uuid = item.get("uuid").and_then(Value::as_str).unwrap_or("");
                    let kind = item.get("kind").and_then(Value::as_str).unwrap_or("file");
                    build_file_source(
                        path,
                        filename,
                        uuid,
                        kind,
                        item.get("size").and_then(Value::as_u64),
                    )
                })
                .collect();
            result.source_count = Some(result.sources.len());
            result.raw = Some(json!({
                "files": items,
                "stats": {
                    "scanned_dirs": search.scanned_dirs,
                    "truncated": search.truncated,
                    "max_scan_dirs": max_scan_dirs,
                    "max_depth": max_depth,
                    "exact_name": exact_name,
                    "include_dirs": include_dirs,
                }
            }));
            Ok(result)
        }
        FileTool::ListChatFiles => Ok(super::chat_files::list_chat_files(state, uid, call, step, turn)?),
        FileTool::ListFiles => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"]).unwrap_or("/");
            let max_entries = as_usize(call.arguments.get("max_entries"), 80).clamp(1, 200);
            let inode = resolve_inode_by_path(state, target, uid).await?;
            if inode.kind != FileKind::Directory {
                return Err("target is not a directory".to_string().into());
            }
            let children = list_children_as_values(state, &inode, uid, max_entries).await?;
            let mut lines = vec![format!("list_files: {target}")];
            for item in children.iter().take(max_entries) {
                let path = item.get("path").and_then(Value::as_str).unwrap_or("");
                let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
                lines.push(format!("- {path} ({kind})"));
            }
            let mut result = ToolResult::ok(&call.name, &call.id, step, lines.join("\n"));
            result.raw = Some(
                json!({"files": children.iter().take(max_entries).cloned().collect::<Vec<_>>() }),
            );
            Ok(result)
        }
        FileTool::ReadFile => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            let max_chars = as_usize(call.arguments.get("max_chars"), DEFAULT_MAX_READ_CHARS);
            if let Some(id) = reference_id(target) {
                let file = super::chat_files::resolve(state, uid, session, id)?;
                let window = line_window_from_args(&call.arguments)?;
                let numbered = as_bool(call.arguments.get("line_numbers")).unwrap_or(window.is_some());
                let text = if numbered {
                    let full = super::chat_files::read_text(&file, READ_WINDOW_SOURCE_CHARS).await?;
                    render_numbered_lines(target, &full, window, max_chars)
                } else {
                    let content = super::chat_files::read_text(&file, max_chars).await?;
                    format!("read_file: {target}\n\n{}", trim_text(&content, max_chars))
                };
                return Ok(ToolResult::ok(&call.name, &call.id, step, text));
            }
            let inode = resolve_inode_by_path(state, target, uid).await?;
            if inode.kind == FileKind::Directory {
                return Err(directory_read_error(target).into());
            }
            // A line window (or an explicit ask) gets `NNN| ` numbered lines,
            // so grep_files hits and edit_file_lines agree on the numbers
            // (chat-agent-upgrade-2026-09-20.md). A plain read stays as it was.
            let window = line_window_from_args(&call.arguments)?;
            let numbered = as_bool(call.arguments.get("line_numbers")).unwrap_or(window.is_some());
            let result_text = if numbered {
                let full = read_file_content(state, &inode, READ_WINDOW_SOURCE_CHARS).await?;
                render_numbered_lines(target, &full, window, max_chars)
            } else {
                let content = read_file_content(state, &inode, max_chars).await?;
                format!("read_file: {target}\n\n{}", trim_text(&content, max_chars))
            };
            let mut result = ToolResult::ok(&call.name, &call.id, step, result_text);
            let path = state.app.metadata.full_path(inode.id)
                .unwrap_or_else(|_| target.to_string());
            record_text_read_for_edit(state, uid, &inode, &path);
            result.sources = vec![build_file_source(
                &path,
                &inode.name,
                &inode.file_uuid,
                "file",
                Some(inode.size),
            )];
            result.source_count = Some(1);
            Ok(result)
        }
        FileTool::OpenOriginalFile => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            let max_chars = as_usize(call.arguments.get("max_chars"), DEFAULT_MAX_READ_CHARS);
            let query = field_str(&call.arguments, "query").unwrap_or("");
            if let Some(id) = reference_id(target) {
                let file = super::chat_files::resolve(state, uid, session, id)?;
                let content = super::chat_files::open_original(state, uid, &file, query, max_chars, self.row.as_deref(), language).await?;
                let mut result = ToolResult::ok(
                    &call.name,
                    &call.id,
                    step,
                    format!("open_original_file: {target}\n\n{}", trim_text(&content.text, max_chars)),
                );
                result.llm_images = content.llm_images;
                return Ok(result);
            }
            let inode = resolve_inode_by_path(state, target, uid).await?;
            if inode.kind == FileKind::Directory {
                return Err(directory_read_error(target).into());
            }
            let content =
                analyze_original_file(state, uid, &inode, query, max_chars, self.row.as_deref(), language).await?;
            let mut result = ToolResult::ok(
                &call.name,
                &call.id,
                step,
                format!(
                    "open_original_file: {target}\n\n{}",
                    trim_text(&content.text, max_chars)
                ),
            );
            result.llm_images = content.llm_images;
            let path = state.app.metadata.full_path(inode.id)
                .unwrap_or_else(|_| target.to_string());
            if !super::image_copy::can_copy(&file_ext_lower(&inode.name)) {
                record_text_read_for_edit(state, uid, &inode, &path);
            }
            result.sources = vec![build_file_source(
                &path,
                &inode.name,
                &inode.file_uuid,
                "file",
                Some(inode.size),
            )];
            result.source_count = Some(1);
            Ok(result)
        }
        FileTool::GrepFiles => Ok(grep_files_impl(state, uid, &call.arguments, &call.id, step).await?),
        FileTool::InspectFile => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            if let Some(id) = reference_id(target) {
                let file = super::chat_files::resolve(state, uid, session, id)?;
                return Ok(ToolResult::ok(&call.name, &call.id, step, super::chat_files::describe(&file)));
            }
            let inode = resolve_inode_by_path(state, target, uid).await?;
            let path = state.app.metadata.full_path(inode.id)
                .unwrap_or_else(|_| target.to_string());
            let text = summarize_file(&inode, &path);
            let mut result = ToolResult::ok(&call.name, &call.id, step, text);
            result.sources = vec![build_file_source(
                &path,
                &inode.name,
                &inode.file_uuid,
                if inode.kind == FileKind::Directory {
                    "directory"
                } else {
                    "file"
                },
                Some(inode.size),
            )];
            result.source_count = Some(1);
            Ok(result)
        }
        FileTool::EditFileReplace => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            let inode = resolve_inode_by_path(state, target, uid).await?;
            let current = Arc::new(read_edit_text_for_inode(state, inode.as_ref())?);
            let expected_sha256 = sha256_text(&current);
            state.chat.reads.verify_before_edit(uid, target, &expected_sha256)?;
            let outcome = match prepare_edit_replace_text_blocking(
                Arc::clone(&current),
                call.arguments.clone(),
            )
            .await
            {
                Ok(outcome) => outcome,
                Err(error) => return edit_error_outcome(call, step, error),
            };
            let (parent, name) = virtual_parent_and_name(target);
            let mut summary = format!(
                "{target} の SEARCH/REPLACE を {} 箇所適用",
                outcome.replacements
            );
            let notes = outcome
                .strategies
                .iter()
                .filter_map(|strategy| strategy_note(strategy))
                .collect::<Vec<_>>();
            if !notes.is_empty() {
                summary.push_str(&format!(" ({})", notes.join("、")));
            }
            let mut pending = pending_operation(
                "edit_file_replace",
                call.arguments.clone(),
                normalize_virtual_path(&parent),
                name,
                summary.clone(),
                "編集は確認待ち操作です。",
            );
            set_pending_expected_sha256(&mut pending, expected_sha256);
            set_pending_diff(&mut pending, &current, &outcome.text);
            if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
                preview.insert(
                    "replacement_count".to_string(),
                    json!(outcome.replacements),
                );
                preview.insert("strategies".to_string(), json!(outcome.strategies));
            }
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        FileTool::EditFileLines => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            let inode = resolve_inode_by_path(state, target, uid).await?;
            let current = read_edit_text_for_inode(state, inode.as_ref())?;
            let expected_sha256 = sha256_text(&current);
            state.chat.reads.verify_before_edit(uid, target, &expected_sha256)?;
            let (new_content, start_line, end_line) =
                match prepare_edit_lines_text(&current, &call.arguments) {
                    Ok(prepared) => prepared,
                    Err(error) => return edit_error_outcome(call, step, error),
                };
            let (parent, name) = virtual_parent_and_name(target);
            let summary = format!("{target} の {start_line}-{end_line} 行目を置換");
            let mut pending = pending_operation(
                "edit_file_lines",
                call.arguments.clone(),
                normalize_virtual_path(&parent),
                name,
                summary.clone(),
                "編集は確認待ち操作です。",
            );
            set_pending_expected_sha256(&mut pending, expected_sha256);
            set_pending_diff(&mut pending, &current, &new_content);
            if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
                preview.insert("start_line".to_string(), json!(start_line));
                preview.insert("end_line".to_string(), json!(end_line));
            }
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        FileTool::WriteFile => {
            let normalized_target = write_file_destination(&call.arguments)?;
            let overwrite = as_bool(call.arguments.get("overwrite")).unwrap_or(false);
            let existing = resolve_inode_by_path(state, &normalized_target, uid).await.ok();
            let mut expected_sha256 = String::new();
            let mut existing_text = String::new();
            if let Some(inode) = existing.as_ref() {
                if inode.kind == FileKind::Directory {
                    return Err(write_file_directory_error(&normalized_target).into());
                }
                if !overwrite {
                    return Err(
                        "対象ファイルは既に存在します。全体を上書きする場合は overwrite=true を明示してください。部分的な変更なら edit_file_replace / edit_file_lines を使ってください。"
                            .to_string()
                            .into(),
                    );
                }
                let current = read_edit_text_for_inode(state, inode.as_ref())?;
                expected_sha256 = sha256_text(&current);
                state.chat.reads.verify_before_edit(uid, &normalized_target, &expected_sha256).map_err(
                    |error| {
                        format!(
                            "{normalized_target} は既にあるファイルです。{error} 新しいファイルを作るつもりなら、まだ無い path を target に指定してください。"
                        )
                    },
                )?;
                existing_text = current;
            } else {
                // A new file: check the folder it goes into now, as the
                // approval will, instead of showing a card that fails with
                // "path not found" (ai-chat-create-directory-2026-09-27.md).
                let (parent_path, name) = virtual_parent_and_name(&normalized_target);
                crate::common::names::validate_component_name(&name)?;
                let parent = lookup_path(state, &parent_path, uid).map_err(|missing| match missing {
                    PathMissing::NotFound(_) => format!("保存先フォルダ {parent_path} がありません。先に create_directory で作成してください。"),
                    failed => failed.to_string(),
                })?;
                if parent.kind != FileKind::Directory {
                    return Err(format!("{parent_path} はフォルダではありません").into());
                }
                if !check_writable(&state.app, &parent, uid) {
                    return Err(ToolError::final_error("write access denied"));
                }
                if matches!(state.app.metadata.lookup(parent.id, &name), Ok(Some(_))) {
                    return Err(name_taken_error(&normalized_target).into());
                }
            }
            let new_text = file_content_arg(&call.arguments).to_string();
            let (parent, name) = virtual_parent_and_name(&normalized_target);
            let summary = format!("ファイルを書き込みます: {normalized_target}");
            // The approval writes where this card says, whichever argument
            // shape the model used.
            let mut arguments = call.arguments.clone();
            if let Some(object) = arguments.as_object_mut() {
                for alias in ["path", "file", "filename", "name"] {
                    object.remove(alias);
                }
                object.insert("target".to_string(), json!(normalized_target));
            }
            let mut pending = pending_operation(
                "write_file",
                arguments,
                normalize_virtual_path(&parent),
                name.clone(),
                summary.clone(),
                "書き込みは確認待ち操作です。",
            );
            set_pending_expected_sha256(&mut pending, expected_sha256);
            set_pending_expected_absent(&mut pending, existing.is_none());
            set_pending_diff(&mut pending, &existing_text, &new_text);
            set_pending_create_plan(
                &mut pending,
                json!({
                    "mode": if existing.is_some() { "update" } else { "create" },
                    "path": normalized_target,
                    "parent_path": parent,
                    "filename": name,
                    "overwrite": overwrite,
                }),
            );
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        FileTool::MoveFile => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            // Resolve so existence/permission are enforced at proposal time.
            // Unlike delete_file, a move does not require a prior read_file:
            // the content is untouched (reversible by moving back) and most
            // move targets are binaries (video/image/archive) that cannot be
            // read_file'd anyway (ai-chat-move-without-read-2026-09-20.md).
            let inode = resolve_inode_by_path(state, target, uid).await?;
            // The destination is resolved now too, so the card says where the
            // item goes and a move bound to fail is refused before it is shown
            // (ai-chat-create-directory-2026-09-27.md).
            let destination = resolve_move_destination(state, uid, &inode, &call.arguments).await?;
            let (_, name) = virtual_parent_and_name(target);
            let summary = if destination.parent.id == inode.parent_id {
                format!("{target} を {} にリネームします。", destination.name)
            } else {
                format!("{target} を {} へ移動します。", destination.path)
            };
            let mut pending = pending_operation(
                "move_file",
                call.arguments.clone(),
                target.to_string(),
                name,
                summary.clone(),
                "移動/リネームは確認待ち操作です。",
            );
            if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
                preview.insert("destination".to_string(), json!(destination.path));
            }
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        FileTool::CreateDirectory => {
            let plan = plan_create_directory(state, uid, directory_target(&call.arguments)?).await?;
            let created = plan.created_paths();
            if created.is_empty() {
                return Ok(ToolResult::ok(
                    &call.name,
                    &call.id,
                    step,
                    format!("{} は既にフォルダとして存在します。作成は不要です。", plan.path),
                ));
            }
            let summary = if created.len() == 1 {
                format!("フォルダを作成します: {}", plan.path)
            } else {
                format!(
                    "フォルダを {} 個作成します: {}",
                    created.len(),
                    created.join(", ")
                )
            };
            let (_, name) = virtual_parent_and_name(&plan.path);
            let mut pending = pending_operation(
                "create_directory",
                call.arguments.clone(),
                plan.path.clone(),
                name,
                summary.clone(),
                "フォルダの作成は確認待ち操作です。",
            );
            if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
                preview.insert("directories".to_string(), json!(created));
            }
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        FileTool::DeleteFile => {
            let target = field_str_any(&call.arguments, &["target", "path", "file"])
                .ok_or_else(|| "target is required".to_string())?;
            // Resolve first (existence/permission), then require a prior read for
            // file targets so the model can't propose deleting something it never
            // inspected. Directories are exempt (they can't be read_file'd).
            let inode = resolve_inode_by_path(state, target, uid).await?;
            if inode.kind != FileKind::Directory {
                state.chat.reads.verify_before_destructive(uid, target, "削除")?;
            }
            let (_, name) = virtual_parent_and_name(target);
            let summary = format!("{target} を削除します。");
            let pending = pending_operation(
                "delete_file",
                call.arguments.clone(),
                target.to_string(),
                name,
                summary.clone(),
                "削除は確認待ち操作です。",
            );
            Ok(ToolResult::pending(
                &call.name, &call.id, step, summary, pending,
            ))
        }
        FileTool::PhotoSearch => Ok(photo_search_impl(state, uid, &call.arguments, &call.id, step).await?),
        FileTool::SaveChatFiles => Ok(super::save_files::save_chat_files_pending(state, uid, call, step, selected_parent_path).await?),
        FileTool::PresentFiles => {
            let mut paths = Vec::new();
            for value in [
                call.arguments.get("path"),
                call.arguments.get("paths"),
                call.arguments.get("target"),
                call.arguments.get("targets"),
            ] {
                for path in parse_source_values(value) {
                    if !paths.contains(&path) {
                        paths.push(path);
                    }
                }
            }
            if paths.is_empty() {
                return Err("path or paths is required".to_string().into());
            }
            let note = field_str_any(&call.arguments, &["note", "description"])
                .map(|value| trim_text(value, 240))
                .unwrap_or_default();
            let mut lines = vec!["ユーザーへ提示するファイル:".to_string()];
            let mut result = ToolResult::ok(&call.name, &call.id, step, String::new());
            let mut presented_files = Vec::new();
            let mut errors = Vec::new();
            for path in paths.into_iter().take(20) {
                match resolve_inode_by_path(state, &path, uid).await {
                    Ok(inode) => {
                        let suffix = if inode.kind == FileKind::Directory {
                            "/"
                        } else {
                            ""
                        };
                        lines.push(format!("- {path}{suffix}"));
                        presented_files.push(build_presented_file(
                            &path,
                            Some(&inode),
                            &note,
                            "present_files",
                        ));
                    }
                    Err(error) => errors.push(format!("{path}: {error}")),
                }
            }
            if presented_files.is_empty() {
                return Err(errors
                    .into_iter()
                    .next()
                    .unwrap_or_else(|| "提示できるファイルがありません".to_string()).into());
            }
            if !note.is_empty() {
                lines.push(format!("note: {note}"));
            }
            if !errors.is_empty() {
                lines.push("一部の path は提示できませんでした:".to_string());
                lines.extend(
                    errors
                        .iter()
                        .take(5)
                        .map(|error| format!("- {}", trim_text(error, 300))),
                );
            }
            result.content = lines.join("\n");
            result.file_count = Some(presented_files.len());
            result.raw = Some(json!({
                "presented_files": presented_files.clone(),
                "error_count": errors.len(),
            }));
            result.payload = ToolPayload::Presented(PresentedPayload { presented_files });
            Ok(result)
        }
        }
    }
}

/// A result as the app's answer. A call that made a card says `Preview`:
/// the card is the operation as the screen has always been given it
/// (`fields`), and `operation_ref` is what runs on the click (below).
pub(super) fn answer_of(name: &str, result: ToolResult) -> HostToolOutcome {
    if let Some(pending) = result.pending_operation {
        let summary = pending.pointer("/preview/summary").and_then(Value::as_str).unwrap_or(&result.content).to_string();
        let diff = pending.pointer("/preview/diff").and_then(Value::as_str).map(|body| CardPreview { format: CardFormat::Diff, body: body.to_string() });
        let kind = field_str(&pending, "kind").map(str::to_string);
        let operation_ref = Some(operation_ref(&pending));
        let mut pending = pending;
        // What the card's event carries beyond the card (a job's source and
        // scale, the summary): the turn puts it back on the result (`own_card`).
        let payload = serde_json::to_value(&result.payload).ok().filter(Value::is_object);
        if let (Some(object), true) = (pending.as_object_mut(), payload.is_some() || result.summary.is_some()) {
            object.insert(EVENT_FIELDS.to_string(), json!({"summary": result.summary, "payload": payload}));
        }
        return HostToolOutcome::Preview {
            card: ApprovalCard { title: name.to_string(), summary, preview: diff, approval_key: None, kind, fields: Some(pending) },
            operation_ref,
        };
    }
    if let Some(message) = result.error.clone() {
        return HostToolOutcome::Failed {
            message,
            retryable: result.retryable.unwrap_or(true),
            message_without_content: result.file_free_error.clone(),
        };
    }
    let mut fields = Map::new();
    let mut put = |key: &str, value: Option<Value>| {
        if let Some(value) = value {
            fields.insert(key.to_string(), value);
        }
    };
    put("source_count", result.source_count.map(|count| json!(count)));
    put("file_count", result.file_count.map(|count| json!(count)));
    put("unit_count", result.unit_count.map(|count| json!(count)));
    put("raw", result.raw.clone());
    // What only some tools' results carry (the files shown, the job a card
    // follows, the files made): the screen's event takes them as they are.
    if let Some(Value::Object(payload)) = serde_json::to_value(&result.payload).ok().filter(Value::is_object) {
        for (key, value) in payload {
            fields.insert(key, value);
        }
    }
    HostToolOutcome::Done {
        content: result.content,
        summary: result.summary,
        sources: result.sources,
        images: result.llm_images,
        data: (!fields.is_empty()).then_some(Value::Object(fields)),
    }
}

/// What pins a card's operation on this side: the fields of it that were
/// fixed when the card was made (what the file held, whether it was there,
/// what the card would create), without the card's own text and the
/// arguments, which the click brings back (the card's `arguments`). The server
/// keeps the card, so nothing here is the client's.
fn operation_ref(pending: &Value) -> String {
    let mut pinned = Map::new();
    for key in ["operation_id", "kind", "target", "expected_sha256", "expected_absent", "create_plan", "created_at"] {
        if let Some(value) = pending.get(key) {
            pinned.insert(key.to_string(), value.clone());
        }
    }
    Value::Object(pinned).to_string()
}

/// The operation a click runs, from the mark `Preview` gave and the arguments
/// the card holds (what `safety.rs` registered, as it was before).
pub(super) fn operation_of(reference: &str, arguments: &Value) -> Result<Value, ToolError> {
    let mut operation: Map<String, Value> = serde_json::from_str(reference).map_err(|_| ToolError::final_error("operation_ref is not one this app made"))?;
    operation.insert("arguments".to_string(), arguments.clone());
    Ok(Value::Object(operation))
}

pub(super) fn answer_of_error(error: ToolError) -> HostToolOutcome {
    HostToolOutcome::failed(error.message, error.kind == Failure::Retryable)
}

#[async_trait::async_trait]
impl HostTools for FsHost {
    fn id(&self) -> &str {
        FS_HOST_ID
    }

    fn in_process(&self) -> bool {
        true
    }

    fn tools(&self) -> Vec<HostToolSpec> {
        let settings = self.state.settings.current();
        FileTool::ALL.iter().copied().filter(|tool| tool.refusal(&settings).is_none()).map(FileTool::host_spec).collect()
    }

    async fn call(&self, call: HostToolCall) -> HostToolOutcome {
        let Some(tool) = FileTool::named(&call.name) else {
            return HostToolOutcome::failed(format!("Unknown tool: {}", call.name), false);
        };
        if let Some(refused) = self.refusal(tool) {
            return answer_of_error(refused);
        }
        match (call.phase, call.operation_ref.as_deref()) {
            // The click on a card: what the card pinned, run.
            (HostPhase::Execute, Some(reference)) => match operation_of(reference, &call.arguments) {
                Ok(operation) => match execute_file_operation(&self.state, self.uid, tool, &operation).await {
                    Ok(outcome) => HostToolOutcome::Done { content: String::new(), summary: None, sources: Vec::new(), images: Vec::new(), data: Some(outcome) },
                    Err(error) => answer_of_error(error),
                },
                Err(error) => answer_of_error(error),
            },
            _ => {
                let tool_call = ToolCall { id: call.call_id, name: call.name, arguments: call.arguments };
                match self.run_tool(tool, &tool_call, 0).await {
                    Ok(result) => answer_of(tool.name(), result),
                    Err(error) => answer_of_error(error),
                }
            }
        }
    }
}

/// The run of a card of a tool of the files, after its click. The tools whose
/// calls are not cards have nothing to run.
async fn execute_file_operation(state: &ServerChat, uid: u32, tool: FileTool, operation: &Value) -> Result<Value, ToolError> {
    match tool {
        FileTool::EditFileReplace
        | FileTool::EditFileLines
        | FileTool::WriteFile
        | FileTool::MoveFile
        | FileTool::DeleteFile
        | FileTool::CreateDirectory => execute_edit_operation(state, uid, operation).await,
        FileTool::SaveChatFiles => super::save_files::execute_save_chat_files(state, uid, operation).await,
        FileTool::SearchRag
        | FileTool::SearchFiles
        | FileTool::ListFiles
        | FileTool::ListChatFiles
        | FileTool::ReadFile
        | FileTool::OpenOriginalFile
        | FileTool::InspectFile
        | FileTool::GrepFiles
        | FileTool::PhotoSearch
        | FileTool::PresentFiles => Err(ToolError::final_error(format!("unsupported operation kind: {}", tool.name()))),
    }
}

#[cfg(test)]
mod tests {
    use crate::ai_chat::loop_tests::driver::recording_model;
    use super::*;
    use crate::api::test_support::{make_inode, test_chat};
    use crate::common::inode::Permission;

    const BOB: u32 = 12000;

    /// `/bob` (uid 12000's), where the tests write.
    fn state_with_bob() -> ServerChat {
        let state = test_chat();
        let mut folder = make_inode(100, ROOT_INODE, "bob", FileKind::Directory, BOB);
        folder.acl.entries.insert("*".into(), vec![Permission::Read, Permission::Execute]);
        state.app.metadata.save_inode(Arc::new(folder)).unwrap();
        state.app.metadata.link_child(ROOT_INODE, "bob", 100).unwrap();
        state
    }

    fn call(name: &str, arguments: Value) -> ToolCall {
        ToolCall { id: format!("call-{name}"), name: name.to_string(), arguments }
    }

    fn the_app(state: &ServerChat) -> HostToolSet {
        HostToolSet::default()
            .with_own(Arc::new(FsHost::for_router_turn(state, BOB, None, Some(&TurnModels::for_test(state).row().id), Default::default(), "/")), own_specs())
            .unwrap()
    }

    async fn run(hosts: &HostToolSet, call: &ToolCall) -> Result<ToolResult, ToolError> {
        hosts.find(&call.name).expect("offered").run(HOST_CALL_TIMEOUT, call, 1, false, false).await
    }

    /// The app offers the files' tools with what the loop asks of a tool: a
    /// card for what changes something (made by `Preview`), a read counts as a
    /// read, and the one the model seldom needs is deferred.
    #[test]
    fn the_app_offers_the_files_tools_with_the_facts_of_the_rows() {
        let state = test_chat();
        let host = FsHost::for_card(&state, BOB);
        assert!(host.in_process());
        let specs = host.tools();
        let names = specs.iter().map(|spec| spec.name.as_str()).collect::<Vec<_>>();
        let expected = FileTool::ALL.iter().map(|tool| tool.name()).collect::<Vec<_>>();
        assert_eq!(names, expected);
        let fact = |name: &str| {
            let spec = specs.iter().find(|spec| spec.name == name).unwrap();
            (spec.approval, spec.reads, spec.preview, spec.defer)
        };
        assert_eq!(fact("read_file"), (HostApproval::None, true, false, false));
        assert_eq!(fact("edit_file_replace"), (HostApproval::Always, true, true, false), "an edit that misses can quote the file: a read");
        assert_eq!(fact("move_file"), (HostApproval::Always, false, true, false));
        assert_eq!(fact("save_chat_files"), (HostApproval::Always, false, true, true));
        assert_eq!(fact("present_files"), (HostApproval::None, false, false, false));
        // Every schema is the row's own.
        assert!(specs.iter().all(|spec| spec.input_schema["type"] == "object" && !spec.description.is_empty()));
        // The apps that call the chat cannot take a name of the files'.
        struct Thief;
        #[async_trait::async_trait]
        impl HostTools for Thief {
            fn id(&self) -> &str {
                "thief"
            }
            fn tools(&self) -> Vec<HostToolSpec> {
                vec![HostToolSpec::new("read_file", "d", json!({"type": "object"}))]
            }
            async fn call(&self, _: HostToolCall) -> HostToolOutcome {
                HostToolOutcome::done("")
            }
        }
        assert_eq!(the_app(&state).with_host(Arc::new(Thief)).unwrap_err(), HostToolError::Duplicate("read_file".into()));
        assert!(the_app(&state).find("read_file").is_some());
    }

    /// A card of the files is the card the screen has always been given: its
    /// `kind` is the tool's, and "always allow" remembers that kind (not a key
    /// under the app). What runs on the click is the app, with the mark
    /// `Preview` pinned; the screen's copy does not carry the mark.
    #[tokio::test]
    async fn a_card_of_the_files_is_the_card_the_screen_knows() {
        let state = state_with_bob();
        let hosts = the_app(&state);
        // What is pinned: the file's absence, as the card was made.
        let write = call("write_file", json!({"target": "/bob/a.txt", "content": "hello\n"}));
        let result = run(&hosts, &write).await.unwrap();
        let pending = result.pending_operation.clone().expect("a card");
        assert_eq!(pending["kind"], "write_file");
        assert!(pending.get("approval_key").is_none(), "the kind is the key: {pending}");
        assert_eq!(approval_key(&pending), "write_file");
        assert_eq!(pending["target"]["path"], "/bob");
        assert_eq!(pending["expected_absent"], true);
        assert_eq!(pending["host_call"]["host"], "fs");
        assert_eq!(pending["host_call"]["tool"], "write_file");
        let pinned: Value = serde_json::from_str(pending["host_call"]["operation_ref"].as_str().unwrap()).unwrap();
        assert_eq!(pinned["expected_absent"], true);
        assert_eq!(pinned["operation_id"], pending["operation_id"]);
        assert!(pinned.get("arguments").is_none() && pinned.get("preview").is_none(), "the arguments come back with the click, not with the mark: {pinned}");
        assert_eq!(result.content, pending["preview"]["summary"], "the model is told the card's summary, as it was");
        let shown = pending_for_screen(&pending);
        assert!(shown["host_call"].get("operation_ref").is_none() && shown["host_call"]["host"] == "fs", "{shown}");

        // The click: a card runs by the app built for it, with no turn; and nothing is done before.
        let make = |name: &str| call("create_directory", json!({"target": format!("/bob/{name}")}));
        let card = run(&hosts, &make("a")).await.unwrap().pending_operation.unwrap();
        assert!(resolve_inode_by_path(&state, "/bob/a", BOB).await.is_err(), "nothing is made before the click");
        let done = execute_pending_operation(&state, BOB, &card).await.unwrap();
        assert_eq!((done["status"].as_str(), done["action"].as_str()), (Some("executed"), Some("create_directory")), "{done}");
        assert!(resolve_inode_by_path(&state, "/bob/a", BOB).await.is_ok());

        // "Always allow" by the kind runs it inside the turn; a key under the app, or the app's kind of card, does not.
        let policy = |keys: &[&str]| ApprovalPolicy { full_access: false, auto_kinds: keys.iter().map(|key| key.to_string()).collect() };
        let (settled, still) = settle_pending_result(&state, BOB, &policy(&["create_directory"]), None, run(&hosts, &make("b")).await.unwrap()).await;
        assert!(still.is_none() && settled.auto_approved.as_deref() == Some("always"), "{settled:?}");
        assert!(resolve_inode_by_path(&state, "/bob/b", BOB).await.is_ok());
        let (_, still) = settle_pending_result(&state, BOB, &policy(&["host:fs:create_directory", HOST_TOOL_KIND]), None, run(&hosts, &make("c")).await.unwrap()).await;
        assert!(still.is_some(), "only the kind lets it through");
        let full = ApprovalPolicy { full_access: true, auto_kinds: Default::default() };
        let (settled, still) = settle_pending_result(&state, BOB, &full, None, run(&hosts, &make("d")).await.unwrap()).await;
        assert!(still.is_none() && settled.auto_approved.as_deref() == Some("full_access"));
        assert!(resolve_inode_by_path(&state, "/bob/d", BOB).await.is_ok());
    }

    /// A call that finds nothing to approve answers `Done` to `Preview`: no
    /// card. A failure keeps what the built-in tool said, and a read brings
    /// its fields to the screen's event.
    #[tokio::test]
    async fn the_apps_answers_carry_what_the_tools_said() {
        let state = state_with_bob();
        let hosts = the_app(&state);
        let made = run(&hosts, &call("create_directory", json!({"target": "/bob/d"}))).await.unwrap();
        execute_pending_operation(&state, BOB, &made.pending_operation.unwrap()).await.unwrap();
        let again = run(&hosts, &call("create_directory", json!({"target": "/bob/d"}))).await.unwrap();
        assert!(again.pending_operation.is_none() && again.error.is_none() && again.content.contains("既に"), "{again:?}");

        // A failure is the tool's own, retryable or not.
        let missing = run(&hosts, &call("read_file", json!({"target": "/bob/none.txt"}))).await.unwrap_err();
        assert!(missing.message.starts_with("path not found"), "{missing}");
        let no_target = run(&hosts, &call("read_file", json!({}))).await.unwrap_err();
        assert_eq!(no_target.message, "target is required");

        // A listing says its files in `raw`; present_files its files.
        let listed = run(&hosts, &call("list_files", json!({"target": "/bob"}))).await.unwrap();
        assert!(listed.content.contains("/bob/d"), "{}", listed.content);
        assert!(listed.raw.as_ref().is_some_and(|raw| raw["files"].is_array()));
        let shown = run(&hosts, &call("present_files", json!({"paths": ["/bob/d"], "note": "ここ"}))).await.unwrap();
        assert_eq!(shown.presented_files().len(), 1);
        assert_eq!(shown.file_count, Some(1));
        assert!(shown.raw.is_some());
    }

    /// A task's child is given the files' tools by what they do: `explore`
    /// the reads, `general` all but what only the turn does (showing files).
    #[tokio::test]
    async fn a_child_is_given_the_files_tools_by_what_they_do() {
        let state = test_chat();
        let hosts = the_app(&state);
        let explore = subagent_tools(&state, "explore", &hosts).await.names();
        let general = subagent_tools(&state, "general", &hosts).await.names();
        for read in ["search_rag", "search_files", "list_files", "list_chat_files", "read_file", "grep_files"] {
            assert!(explore.contains(&read.to_string()), "{read}");
        }
        for change in ["edit_file_replace", "edit_file_lines", "write_file", "move_file", "delete_file", "create_directory"] {
            assert!(!explore.contains(&change.to_string()) && general.contains(&change.to_string()), "{change}");
        }
        // Deferred, so named and not loaded: the child can still reach it.
        assert!(!general.contains(&"present_files".to_string()) && !explore.contains(&"present_files".to_string()));
        let loaded_or_named = subagent_tools(&state, "general", &hosts).await.index_lines();
        assert!(loaded_or_named.contains("save_chat_files"), "{loaded_or_named}");
    }

    /// The whole way through a turn: the model is given the files' tools after
    /// the table's, a change is a card that stops the turn, the click runs it,
    /// and "always allow" for the kind lets the next one through.
    #[tokio::test]
    async fn a_turn_changes_the_files_through_the_app() {
        let calls = |id: &str, name: &str, arguments: Value| json!({"tool_calls": [{"index": 0, "id": id, "function": {"name": name, "arguments": arguments.to_string()}}]});
        let script = || vec![calls("c1", "create_directory", json!({"target": "/bob/memo"})), json!({"content": "作りました"})];
        let state_on = |base: &str| {
            let state = state_with_bob();
            let mut config = state.app.settings.stored();
            config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "row"}]).to_string()));
            state.app.settings.save(&config).unwrap();
            state
        };
        let run_turn = |state: &ServerChat, request: ChatRequest| {
            let state = state.clone();
            async move {
                let (tx, mut rx) = mpsc::channel(256);
                let models = TurnModels::resolve(&state, Some("row")).unwrap();
                super::super::loop_tests::driver::run_chat_request(state.clone(), BOB, request, models, None, tx).await;
                let mut events = Vec::new();
                while let Ok(event) = rx.try_recv() {
                    events.push(event);
                }
                events
            }
        };
        let request = |state: &ServerChat, kinds: &[&str]| {
            let session = state.app.ai_chat_store.create_session(BOB, None, None).unwrap();
            ChatRequest { text: "メモを書いて".into(), session_id: Some(session.id), model_id: Some("row".into()), auto_approve_kinds: kinds.iter().map(|kind| kind.to_string()).collect(), ..Default::default() }
        };

        let (base, seen) = recording_model(script()).await;
        let state = state_on(&base);
        let events = run_turn(&state, request(&state, &[])).await;
        let offered = seen.lock().unwrap()[0]["tools"].as_array().unwrap().iter().filter_map(|tool| tool.pointer("/function/name").and_then(Value::as_str)).map(str::to_string).collect::<Vec<_>>();
        let place = |name: &str| offered.iter().position(|offered| offered == name).unwrap_or_else(|| panic!("{name} is offered: {offered:?}"));
        assert!(place("read_file") > place("web_search") && place("create_directory") > place("read_file"), "the files' tools follow the table's: {offered:?}");
        assert_eq!(seen.lock().unwrap().len(), 1, "the turn stops at the card");
        let card = events.iter().find_map(|event| event.get("pending_operation").filter(|pending| !pending.is_null())).expect("a card").clone();
        assert_eq!((card["kind"].as_str(), card["target"]["path"].as_str()), (Some("create_directory"), Some("/bob/memo")));
        assert!(card["host_call"].get("operation_ref").is_none(), "the screen's copy: {card}");
        let started = events.iter().find(|event| event["type"] == "tool_start").unwrap();
        assert_eq!((started["tool"].as_str(), started["detail"].as_str()), (Some("create_directory"), Some("target: /bob/memo")), "{started}");
        assert!(resolve_inode_by_path(&state, "/bob/memo", BOB).await.is_err());
        let id = field_str(&card, "operation_id").unwrap().to_string();
        let done = crate::ai_chat::loop_tests::driver::run_loop_operation(state.clone(), BOB, ExecuteOperationRequest { operation: json!({"operation_id": id}) }, None).await.unwrap();
        assert_eq!(done["status"], "executed");
        assert!(resolve_inode_by_path(&state, "/bob/memo", BOB).await.is_ok(), "the click made it");

        // "Always allow" for the kind: the folder is made inside the turn, which goes on.
        let (base, seen) = recording_model(script()).await;
        let state = state_on(&base);
        let events = run_turn(&state, request(&state, &["create_directory"])).await;
        assert_eq!(seen.lock().unwrap().len(), 2, "the turn went on");
        let result = events.iter().find(|event| event["type"] == "tool_result" && event["tool"] == "create_directory").expect("the result");
        assert_eq!(result["auto_approved"], "always");
        assert!(resolve_inode_by_path(&state, "/bob/memo", BOB).await.is_ok());
    }

    /// What the files' tools are offered by, with the setting's switches and a
    /// policy of the token's: the names `FileTool::refusal` leaves.
    fn offered_with(settings: impl Fn(&mut Settings), policy: &str) -> Vec<&'static str> {
        let state = test_chat();
        let mut current = (*state.settings.current()).clone();
        current.photo_explorer_enabled = true;
        settings(&mut current);
        current.ai_tool_policy = serde_json::from_str(policy).unwrap();
        FileTool::ALL.iter().copied().filter(|tool| tool.refusal(&current).is_none()).map(FileTool::name).collect()
    }

    /// A provider that is off takes its tools and only its tools; one tool off
    /// takes that tool; a tool's own word beats its provider's.
    #[test]
    fn the_policy_takes_a_provider_or_a_tool_out_of_the_offer() {
        let all = offered_with(|_| {}, "{}");
        for name in ["photo_search", "read_file", "write_file"] {
            assert!(all.contains(&name), "{name} is offered by default");
        }
        assert_eq!(all, FileTool::ALL.iter().map(|tool| tool.name()).collect::<Vec<_>>());
        let without = |names: &[&str]| all.iter().copied().filter(|name| !names.contains(name)).collect::<Vec<_>>();
        assert_eq!(offered_with(|_| {}, r#"{"providers": {"builtin:photos": false}}"#), without(&["photo_search"]));
        let files: Vec<&str> = FileTool::ALL.iter().filter(|tool| tool.facts().provider == P::Files).map(|tool| tool.name()).collect();
        assert_eq!(offered_with(|_| {}, r#"{"providers": {"builtin:files": false}}"#), without(&files));
        assert_eq!(offered_with(|_| {}, r#"{"tools": {"read_file": false}}"#), without(&["read_file"]));
        let one_kept = offered_with(|_| {}, r#"{"providers": {"builtin:files": false}, "tools": {"read_file": true}}"#);
        assert_eq!(one_kept, without(&files.iter().copied().filter(|name| *name != "read_file").collect::<Vec<_>>()));
        // A provider the policy does not name, and one that is not the files', change nothing.
        assert_eq!(offered_with(|_| {}, r#"{"providers": {"mcp:mail": false, "builtin:web": false}, "tools": {"nothing": false}}"#), all);
    }

    /// The setting's switch is decided first: the policy only takes tools out,
    /// so the photo search the admin switched off is not offered because the
    /// policy says on.
    #[test]
    fn the_switch_comes_before_the_policy() {
        let off = offered_with(|settings| settings.photo_explorer_enabled = false, r#"{"providers": {"builtin:photos": true}, "tools": {"photo_search": true}}"#);
        assert!(!off.contains(&"photo_search"));
        let on = offered_with(|_| {}, r#"{"providers": {"builtin:photos": true}}"#);
        assert!(on.contains(&"photo_search"));
        // What a call that arrives after the admin switched the tool off is told.
        let state = test_chat();
        let mut settings = (*state.settings.current()).clone();
        settings.photo_explorer_enabled = false;
        assert_eq!(FileTool::PhotoSearch.refusal(&settings).unwrap().message, "photo_search は管理者が無効にしています");
        settings.photo_explorer_enabled = true;
        settings.ai_tool_policy = serde_json::from_str(r#"{"tools": {"photo_search": false}}"#).unwrap();
        assert_eq!(FileTool::PhotoSearch.refusal(&settings).unwrap().message, "photo_search は方針で使えません");
    }

    /// Every tool is offered with an object schema that names the arguments the
    /// loop follows a failed call by, and a name of its own that no built-in tool
    /// of the harness takes.
    #[test]
    fn every_tool_is_offered_with_a_schema_that_holds_what_it_asks() {
        let host = FsHost::for_card(&state_with_bob(), BOB);
        for spec in host.tools() {
            let properties = spec.input_schema["properties"].as_object().unwrap_or_else(|| panic!("{} has no properties", spec.name));
            let required = spec.input_schema["required"].as_array().unwrap_or_else(|| panic!("{} has no required", spec.name));
            for name in required {
                assert!(properties.contains_key(name.as_str().unwrap()), "{}: {name} is required but not offered", spec.name);
            }
            // A tool whose call names a place offers one of the arguments the ledger reads.
            if !spec.target_args.is_empty() {
                assert!(spec.target_args.iter().any(|name| properties.contains_key(name)), "{}: no argument names a place", spec.name);
            }
            assert!(ai_harness::Tool::named(&spec.name).is_none(), "{} is a built-in tool's name", spec.name);
        }
    }

    /// The prompt says of the tools offered and of no other: the photo search's
    /// lines come with it, and go when the switch takes it out.
    #[test]
    fn the_rules_guide_the_tools_offered() {
        let tools = |settings: &dyn Fn(&mut Settings)| {
            let state = test_chat();
            let mut current = (*state.settings.current()).clone();
            current.photo_explorer_enabled = true;
            settings(&mut current);
            FileTool::ALL.iter().copied().filter(|tool| tool.refusal(&current).is_none()).map(FileTool::host_spec).collect::<Vec<_>>()
        };
        let with = super::super::router_turn::app_rules(&tools(&|_| {})).rules.join("\n");
        assert!(with.contains("photo_search の query/queries には"), "{with}");
        assert!(with.contains("edit_file_replace / edit_file_lines / 既存ファイルへの write_file の前には"), "{with}");
        let without = super::super::router_turn::app_rules(&tools(&|settings| settings.photo_explorer_enabled = false)).rules.join("\n");
        assert!(!without.contains("photo_search の query/queries には"), "{without}");
        // The app's own rules come first, and every guide is a line of a tool of the table.
        let rules = super::super::router_turn::app_rules(&tools(&|_| {}));
        assert!(rules.rules.len() > super::super::router_turn::base_rules().rules.len());
        assert!(rules.within_limits(), "the router refuses rules past the limits of a request");
    }

    /// The screen's table of the files' tools: what each does and who provides
    /// it, for the icon of a call and the name it is shown by. The chat reads it
    /// through the host it sits in (`ChatHost::tools`); the router's own tools
    /// are `@rag-system/ai-types/chatTools`. Made by this test.
    #[test]
    fn the_frontend_table_of_the_files_tools_is_generated() {
        let class = |role: Role| match role {
            Role::Reads => "read",
            Role::EditsText => "edit_text",
            Role::ChangesFiles => "change_files",
            Role::Shows => "bookkeeping",
        };
        let mut out = String::from(
            "// Made from apps/backend-rs/src/ai_chat/fs_host.rs by its test\n\
             // `the_frontend_table_of_the_files_tools_is_generated`. Not to be edited:\n\
             // run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_table_of_the_files_tools` and commit it.\n\n\
             import type { ChatToolInfo } from '@rag-system/ai-types/chatTools';\n\n\
             /** The files' tools of the server: what each does and who provides it. */\n\
             export const FILE_TOOLS: Readonly<Record<string, ChatToolInfo>> = {\n",
        );
        for tool in FileTool::ALL {
            let facts = tool.facts();
            out.push_str(&format!("    {}: {{ class: '{}', provider: '{}' }},\n", facts.name, class(facts.role), facts.provider.key()));
        }
        out.push_str("};\n");
        crate::common::source_scan::settle_generated(crate::common::source_scan::GeneratedHome::Web, "fileTools.generated.ts", &out);
    }
}
