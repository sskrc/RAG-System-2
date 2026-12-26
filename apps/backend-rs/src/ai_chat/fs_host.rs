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
use crate::common::tool_policy::AppToolClass as P;
use ai_host_contract::contract::Sources;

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
    ViewFile,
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
    CopyToChat,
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
            // The hits of a search and the file opened are what the answer rests on;
            // a listing, a grep's lines and a read are not (as the table of 10-18,
            // before these tools moved to this app: chat-answer-sources-2026-11-24.md).
            FileTool::SearchRag => FileToolFacts { sources: Sources::Kept, ..file_tool("search_rag", P::Files, Role::Reads) },
            FileTool::SearchFiles => file_tool("search_files", P::Files, Role::Reads),
            FileTool::ListFiles => file_tool("list_files", P::Files, Role::Reads),
            FileTool::ListChatFiles => FileToolFacts { guide: &["この会話の添付 (利用者のもの・AI が作ったもの) は、path ではなく chat:<id> で指します。ターンの頭に最近のファイルの id が書かれています。全部は list_chat_files で引けます。chat:<id> は read_file・inspect_file・open_original_file・view_file・image_upscale・ffmpeg_convert・separate_audio・media_transcript・video_frames・sheet_read・sheet_edit・run_code の input_files に渡せます。入力が chat:<id> で、保存先を言われていなければ、できたファイルも会話のファイルになります。"], ..file_tool("list_chat_files", P::Files, Role::Reads) },
            FileTool::ReadFile => FileToolFacts { guide: &["read_file は start_line / end_line (または limit) で範囲を読めます。大きいファイルは範囲で読んでください。行番号付き出力の行頭「番号|」はファイルの内容ではないので、search や expected_text に含めないでください。"], ..file_tool("read_file", P::Files, Role::Reads) },
            FileTool::OpenOriginalFile => FileToolFacts { guide: &["検索でヒットした画像がユーザーの探しているものか確信が持てない場合は、open_original_file で画像本体を確認してから答えてください。tool 結果に images が添付されている場合はその画像を直接確認できます。"], sources: Sources::Kept, ..file_tool("open_original_file", P::Files, Role::Reads) },
            FileTool::ViewFile => FileToolFacts { guide: &["ファイルの見た目 (図・レイアウト・3D の形・基板・医用画像など) を確かめるときは view_file を使ってください。文書は page で頁を、どのファイルも region (画像に対する比率) で場所を選べ、選んだ場所は高い解像度で描き直されます。まず全体を見て、細かいところを region で見てください。画像は文脈を多く使うので、要るところだけを見てください。"], sources: Sources::Kept, ..file_tool("view_file", P::Files, Role::Reads) },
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
            FileTool::SaveChatFiles => FileToolFacts { guide: &["会話のファイル (利用者の添付も、generate_image / generate_music を output=chat で作ったものも) は、フォルダに保存されていません。ユーザーが保存を頼んだら save_chat_files に、list_chat_files や結果に書かれたファイルの id と保存先の parent_path を渡します。"], ..file_tool("save_chat_files", P::Files, Role::ChangesFiles) },
            FileTool::PresentFiles => FileToolFacts { guide: &["present_files はユーザーに見せるべきファイルだけに使ってください。"], ..file_tool("present_files", P::Files, Role::Shows) },
            FileTool::CopyToChat => FileToolFacts {
                guide: &["フォルダのファイル (/ から始まる path) を run_code の input_files やメディアの道具など chat:<id> を受け取る道具に渡すときは、先に copy_to_chat で会話のファイルにし、結果に書かれた chat:<id> を渡してください。読むだけ・編集するだけなら path のまま read_file などを使います。copy_to_chat が返した chat:<id> は、このアプリのファイルの道具 (read_file・save_chat_files など) には渡せません: そちらには元の path を使います。"],
                ..file_tool(super::chat_turn_files::COPY_TO_CHAT, P::Files, Role::Reads)
            },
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
            FileTool::ViewFile => host_defs::view_file(),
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
            FileTool::CopyToChat => host_defs::copy_to_chat(),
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
            // What a call changes is named by the arguments the ledger of work left
            // undone reads: the chat server's turn follows a failed edit, move or delete
            // by them. The tools that edit text stand for each other.
            target_args: if facts.tracked { TARGET_ARGS.iter().map(|key| key.to_string()).collect() } else { Vec::new() },
            family: (facts.role == Role::EditsText).then(|| "content".to_string()),
            sources: facts.sources,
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
    /// The class of the app's tools it is of, as the settings' policy names it (`app:files`).
    pub provider: P,
    pub role: Role,
    /// Whether the admin's settings offer the tool.
    pub switch: fn(&Settings) -> bool,
    /// A call names the place it changes by `TARGET_ARGS`, for the ledger of work
    /// left undone.
    pub tracked: bool,
    /// The model's lines about this tool, read when it is loaded, or among the rules
    /// when the turn gives it up front (`chat_turn::app_rules`).
    pub guide: &'static [&'static str],
    /// Whether the sources of a call's result are the answer's.
    pub sources: Sources,
}

/// A tool of the files without a switch, a guide, a ledger or sources.
fn file_tool(name: &'static str, provider: P, role: Role) -> FileToolFacts {
    FileToolFacts { name, provider, role, switch: |_| true, tracked: false, guide: &[], sources: Sources::Dropped }
}


/// The files' tools of a turn: the turn's user, rows, message, language and
/// the folder the screen has open.
#[derive(Clone)]
pub(super) struct FsHost {
    state: ServerChat,
    uid: u32,
    /// The row the turn runs on, as the chat server says it: what a tool that
    /// shows the model a picture asks whether it takes images. None for the app
    /// built for a click on a card, which looks at no picture.
    row: Option<String>,
    /// The user's line to the chat server, in a turn: a tool that hands a file to
    /// the conversation puts it there as the user's. None outside a turn.
    line: Option<super::turns::engine::ChatLine>,
    /// The message a tool files into (a picture it makes, a file it saves).
    turn: Option<TurnRecord>,
    language: Language,
    /// What a tool that names no folder takes (the open folder).
    selected_parent_path: String,
    /// The conversation's page in the user's browser, when one is open: its host, what a card of a
    /// browser tool that acts on the page is remembered by (browser-tools-more-2026-11-29.md L6), and
    /// what it showed of the elements the call names (browser-tools-vs-playwright-mcp-2026-12-11.md K8).
    page: Option<browser_host::PageSeen>,
}

impl FsHost {
    /// The app that answers the chat server's calls of a turn: the turn's
    /// message and open folder, and the row the chat server said answers.
    pub(super) fn for_turn(state: &ServerChat, uid: u32, turn: Option<&TurnRecord>, row: Option<&str>, language: Language, selected_parent_path: &str) -> Self {
        Self { state: state.clone(), uid, row: row.map(str::to_string), line: None, turn: turn.cloned(), language, selected_parent_path: selected_parent_path.to_string(), page: None }
    }

    /// The same, knowing the conversation's page in the browser.
    pub(super) fn with_page(self, page: Option<browser_host::PageSeen>) -> Self {
        Self { page, ..self }
    }

    /// The same, with the user's line to the chat server.
    pub(super) fn with_line(self, line: super::turns::engine::ChatLine) -> Self {
        Self { line: Some(line), ..self }
    }

    /// The app that runs a card after its click: no turn, and no row.
    pub(super) fn for_card(state: &ServerChat, uid: u32) -> Self {
        Self { state: state.clone(), uid, row: None, line: None, turn: None, language: Default::default(), selected_parent_path: "/".to_string(), page: None }
    }

    /// Whether the switch of the tool's row and the policy have taken it out
    /// now: a tool the admin took out while a turn ran does not run, and a
    /// card made before does not run after.
    pub(super) fn refusal(&self, tool: FileTool) -> Option<ToolError> {
        tool.refusal(&self.state.settings.current())
    }

    /// One call of a tool, as its result: what the built-in tool answered.
    pub(super) async fn run_tool(&self, tool: FileTool, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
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
        FileTool::CopyToChat => super::chat_turn_files::hand_over(state, uid, self.line.as_ref(), call, step).await,
        FileTool::SearchFiles => self.run_search_files(call, step).await,
        FileTool::ListChatFiles => Ok(super::chat_files::list_chat_files(state, uid, call, step, turn)?),
        FileTool::ListFiles => self.run_list_files(call, step).await,
        FileTool::ReadFile => self.run_read_file(call, step).await,
        FileTool::OpenOriginalFile => self.run_open_original_file(call, step).await,
        FileTool::ViewFile => self.run_view_file(call, step).await,
        FileTool::GrepFiles => Ok(grep_files_impl(state, uid, &call.arguments, &call.id, step).await?),
        FileTool::InspectFile => self.run_inspect_file(call, step).await,
        FileTool::EditFileReplace => self.run_edit_file_replace(call, step).await,
        FileTool::EditFileLines => self.run_edit_file_lines(call, step).await,
        FileTool::WriteFile => self.run_write_file(call, step).await,
        FileTool::MoveFile => self.run_move_file(call, step).await,
        FileTool::CreateDirectory => self.run_create_directory(call, step).await,
        FileTool::DeleteFile => self.run_delete_file(call, step).await,
        FileTool::PhotoSearch => Ok(photo_search_impl(state, uid, &call.arguments, &call.id, step).await?),
        FileTool::SaveChatFiles => Ok(super::save_files::save_chat_files_pending(state, uid, call, step, selected_parent_path, session).await?),
        FileTool::PresentFiles => self.run_present_files(call, step).await,
        }
    }

    /// `search_files`: the names under the user's folders that match a query.
    async fn run_search_files(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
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
        let search = search_files_impl(state, uid, NameSearch { query: query.clone(), max_results, max_scan_dirs, max_depth, exact_name, include_dirs }).await?;
        let items = search.files;
        let mut lines = vec![
            format!("search_files 結果: query={query}"),
            format!("走査ディレクトリ数: {}", search.scanned_dirs),
        ];
        if search.timed_out {
            lines.push("注記: 時間の上限に達したため結果は一部です。".to_string());
        } else if search.truncated {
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
                    item.get("ino").and_then(Value::as_u64),
                )
            })
            .collect();
        result.source_count = Some(result.sources.len());
        result.raw = Some(json!({
            "files": items,
            "stats": {
                "scanned_dirs": search.scanned_dirs,
                "truncated": search.truncated,
                "timed_out": search.timed_out,
                "max_scan_dirs": max_scan_dirs,
                "max_depth": max_depth,
                "exact_name": exact_name,
                "include_dirs": include_dirs,
            }
        }));
        Ok(result)
    }

    /// `list_files`: the children of a folder.
    async fn run_list_files(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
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

    /// `read_file`: a file's text, or a file of the conversation's.
    async fn run_read_file(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
        let turn = self.turn.as_ref();
        // The conversation the call runs in: where a `chat:<id>` is looked for.
        let session = turn.map(|turn| turn.session_id.as_str());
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
            Some(inode.id),
        )];
        result.source_count = Some(1);
        Ok(result)
    }

    /// `open_original_file`: what the original of a file holds, pictures and pages included.
    async fn run_open_original_file(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
        let turn = self.turn.as_ref();
        let language = self.language;
        // The conversation the call runs in: where a `chat:<id>` is looked for.
        let session = turn.map(|turn| turn.session_id.as_str());
        let target = field_str_any(&call.arguments, &["target", "path", "file"])
            .ok_or_else(|| "target is required".to_string())?;
        let max_chars = as_usize(call.arguments.get("max_chars"), DEFAULT_MAX_READ_CHARS);
        let query = field_str(&call.arguments, "query").unwrap_or("");
        let pages = field_str(&call.arguments, "pages");
        if let Some(id) = reference_id(target) {
            let file = super::chat_files::resolve(state, uid, session, id)?;
            let content = super::chat_files::open_original(state, uid, &file, query, pages, max_chars, self.row.as_deref(), language).await?;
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
            analyze_original_file(state, uid, &inode, query, pages, max_chars, self.row.as_deref(), language).await?;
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
            Some(inode.id),
        )];
        result.source_count = Some(1);
        Ok(result)
    }

    /// `view_file`: what a file looks like, a page and a part of it, as one picture
    /// (chat-view-file-as-image-2026-12-01.md).
    async fn run_view_file(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
        let session = self.turn.as_ref().map(|turn| turn.session_id.as_str());
        let target = field_str_any(&call.arguments, &["target", "path", "file"])
            .ok_or_else(|| "target is required".to_string())?;
        let ask = super::view_file::ViewAsk::from_arguments(&call.arguments)?;
        let query = field_str(&call.arguments, "query").unwrap_or("");
        let row = self.row.as_deref();
        if let Some(id) = reference_id(target) {
            let file = super::chat_files::resolve(state, uid, session, id)?;
            let content = super::view_file::view(state, uid, super::view_file::ViewTarget::Chat(&file), &file.name, &file.path, &file.extension(), &ask, query, row, self.language).await?;
            let mut result = ToolResult::ok(&call.name, &call.id, step, format!("view_file: {target}\n\n{}", content.text));
            result.llm_images = content.llm_images;
            return Ok(result);
        }
        let inode = resolve_inode_by_path(state, target, uid).await?;
        if inode.kind == FileKind::Directory {
            return Err(directory_read_error(target).into());
        }
        // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
        let readable = state.app.files.read(&inode).ok().ok_or_else(|| "file not found".to_string())?;
        let path = readable.path().to_path_buf();
        let content = super::view_file::view(state, uid, super::view_file::ViewTarget::Stored(&inode), &inode.name, &path, &file_ext_lower(&inode.name), &ask, query, row, self.language).await?;
        let mut result = ToolResult::ok(&call.name, &call.id, step, format!("view_file: {target}\n\n{}", content.text));
        result.llm_images = content.llm_images;
        let shown = state.app.metadata.full_path(inode.id).unwrap_or_else(|_| target.to_string());
        result.sources = vec![build_file_source(&shown, &inode.name, &inode.file_uuid, "file", Some(inode.size), Some(inode.id))];
        result.source_count = Some(1);
        Ok(result)
    }

    /// `inspect_file`: what a file or folder is, without its content.
    async fn run_inspect_file(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
        let turn = self.turn.as_ref();
        // The conversation the call runs in: where a `chat:<id>` is looked for.
        let session = turn.map(|turn| turn.session_id.as_str());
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
            Some(inode.id),
        )];
        result.source_count = Some(1);
        Ok(result)
    }

    /// `edit_file_replace`: the card of a SEARCH/REPLACE edit.
    async fn run_edit_file_replace(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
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

    /// `edit_file_lines`: the card of an edit of a range of lines.
    async fn run_edit_file_lines(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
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

    /// `write_file`: the card of a whole file written, new or over an old one.
    async fn run_write_file(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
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

    /// `move_file`: the card of a move or a rename.
    async fn run_move_file(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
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
        if let Some(object) = pending.as_object_mut() {
            object.insert(CARD_ITEMS_FIELD.to_string(), card_items(&inode, Some(&destination)));
        }
        Ok(ToolResult::pending(
            &call.name, &call.id, step, summary, pending,
        ))
    }

    /// `create_directory`: the card of the folders to make.
    async fn run_create_directory(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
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

    /// `delete_file`: the card of a deletion.
    async fn run_delete_file(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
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
        let mut pending = pending_operation(
            "delete_file",
            call.arguments.clone(),
            target.to_string(),
            name,
            summary.clone(),
            "削除は確認待ち操作です。",
        );
        if let Some(object) = pending.as_object_mut() {
            object.insert(CARD_ITEMS_FIELD.to_string(), card_items(&inode, None));
        }
        Ok(ToolResult::pending(
            &call.name, &call.id, step, summary, pending,
        ))
    }

    /// `present_files`: the files shown to the user.
    async fn run_present_files(&self, call: &ToolCall, step: usize) -> Result<ToolResult, ToolError> {
        let state = &self.state;
        let uid = self.uid;
        let turn = self.turn.as_ref();
        // The conversation the call runs in: where a `chat:<id>` is looked for.
        let session = turn.map(|turn| turn.session_id.as_str());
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
                    // The path as the tree has it, not as the model wrote it.
                    let full = state.app.metadata.full_path(inode.id).unwrap_or_else(|_| path.clone());
                    let mut row = build_presented_file(&full, &inode, &note);
                    say_kind_by_head(state, &inode, &mut row).await;
                    presented_files.push(row);
                }
                // A file of the conversation is no path: it is on the screen already.
                Err(_) if path.trim_start().starts_with(ai_harness::PREFIX) => errors.push(format!("{path}: {}", conversation_files_note(state, uid, session))),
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
        // The files a tool handed the conversation (`copy_to_chat`): ids of the chat
        // server's files, put there as the turn's user. The other tools point at
        // files of the app's (`presented_files`) and hand none.
        files: result.given_files,
    }
}

/// What pins a card's operation on this side: the fields of it that were
/// fixed when the card was made (what the file held, whether it was there,
/// what the card would create), without the card's own text and the
/// arguments, which the click brings back (the card's `arguments`). The server
/// keeps the card, so nothing here is the client's.
fn operation_ref(pending: &Value) -> String {
    let mut pinned = Map::new();
    for key in ["operation_id", "kind", "target", "expected_sha256", "expected_absent", CARD_ITEMS_FIELD, "create_plan", "created_at"] {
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
        let files = FileTool::ALL.iter().copied().filter(|tool| tool.refusal(&settings).is_none()).map(FileTool::host_spec);
        // Without a sign-in everyone is one user and the browser is not run (one's logins would
        // be the next one's): a browser tool would only fail, so it is not offered.
        let signed_in = !self.state.app.admins.auth().is_operator(self.uid);
        let browser = BrowserTool::ALL.iter().copied().filter(|tool| signed_in && tool.refusal(&settings).is_none()).map(BrowserTool::host_spec);
        // What the chat remembers of the user (chat-design-memory-schedule-2026-11-23.md M1).
        let memory = super::memory::memory_tools(&self.state, self.uid);
        // The schedules (chat-design-memory-schedule-2026-11-23.md S1).
        let schedules = super::schedules::schedule_tools(&self.state);
        // Share links, pages and albums (github-issues-19-30-2026-12-04.md #26, #29).
        let shares = super::share_tools::share_tools(&self.state);
        let albums = super::album_tools::album_tools(&self.state);
        // Spreadsheets, in the office server as they are open (claude-sheet-collabora-2026-12-04.md).
        let sheets = super::sheet_tools::sheet_tools(&self.state);
        files.chain(browser).chain(memory).chain(schedules).chain(shares).chain(albums).chain(sheets).collect()
    }

    async fn call(&self, call: HostToolCall) -> HostToolOutcome {
        if let Some(tool) = super::memory::MemoryTool::named(&call.name) {
            return super::memory::run_memory_tool(&self.state, self.uid, tool, &call);
        }
        if let Some(tool) = super::schedules::ScheduleTool::named(&call.name) {
            return super::schedules::run_schedule_tool(&self.state, self.uid, tool, &call);
        }
        if let Some(tool) = super::share_tools::ShareTool::named(&call.name) {
            let session = self.turn.as_ref().map(|turn| turn.session_id.as_str());
            return super::share_tools::run_share_tool(&self.state, self.uid, session, tool, &call).await;
        }
        if let Some(tool) = super::album_tools::AlbumTool::named(&call.name) {
            return super::album_tools::run_album_tool(&self.state, self.uid, tool, &call).await;
        }
        if let Some(tool) = super::sheet_tools::SheetTool::named(&call.name) {
            let conversation = super::sheet_tools::SheetConversation { session: self.turn.as_ref().map(|turn| turn.session_id.as_str()), line: self.line.as_ref() };
            return super::sheet_tools::run_sheet_tool(&self.state, self.uid, conversation, tool, &call).await;
        }
        // The browser's tools run on the screen (`OurHost::on_screen`): here is only their card, and
        // the click on it.
        if let Some(tool) = BrowserTool::named(&call.name) {
            if let Some(refused) = tool.refusal(&self.state.settings.current()) {
                return answer_of_error(refused);
            }
            return match (call.phase, tool.asks()) {
                (HostPhase::Execute, true) if call.operation_ref.is_some() => browser_host::approval_noted(tool),
                (HostPhase::Preview, true) => browser_host::card_of(tool, &call, self.page.as_ref()),
                _ => HostToolOutcome::failed(format!("{} は、ターンの中で画面のブラウザに頼んで動かします", call.name), false),
            };
        }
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
                    Ok(outcome) => HostToolOutcome::Done { content: String::new(), summary: None, sources: Vec::new(), images: Vec::new(), data: Some(outcome), files: Vec::new() },
                    Err(error) => answer_of_error(error),
                },
                Err(error) => answer_of_error(error),
            },
            _ => {
                let tool_call = ToolCall { id: call.call_id, name: call.name, arguments: call.arguments };
                match self.run_tool(tool, &tool_call, 0).await {
                    Ok(mut result) => {
                        if let Some(pending) = result.pending_operation.as_mut() {
                            mark_writes(tool, pending);
                        }
                        answer_of(tool.name(), result)
                    }
                    Err(error) => answer_of_error(error),
                }
            }
        }
    }
}

/// Where a card of a tool that changes files writes, deletes or moves, as it
/// will run: the paths the tool resolved (a move's source and destination).
/// An unattended turn (a schedule's run) runs the card without a click only
/// when every one is under a place its owner let; a card of such a tool whose
/// places cannot be told names none, and waits
/// (schedule-unattended-access-2026-11-28.md). `None` for a tool that changes nothing.
pub(super) fn card_writes(tool: FileTool, pending: &Value) -> Option<Vec<String>> {
    let at = |pointer: &str| pending.pointer(pointer).and_then(Value::as_str).filter(|path| !path.trim().is_empty()).map(normalize_virtual_path);
    let target = || pending.get("arguments").and_then(|arguments| field_str_any(arguments, &["target", "path", "file"])).map(normalize_virtual_path);
    let places = match tool {
        FileTool::WriteFile => vec![at("/create_plan/path")],
        FileTool::EditFileReplace | FileTool::EditFileLines | FileTool::DeleteFile => vec![target()],
        FileTool::MoveFile => vec![target(), at("/preview/destination")],
        // Every folder it makes, the missing parents too: a place let that does
        // not exist yet does not let its parents be made outside it.
        FileTool::CreateDirectory => match pending.pointer("/preview/directories").and_then(Value::as_array).filter(|made| !made.is_empty()) {
            Some(made) => made.iter().map(|path| path.as_str().filter(|path| !path.trim().is_empty()).map(normalize_virtual_path)).collect(),
            None => vec![at("/target/path")],
        },
        FileTool::SaveChatFiles => vec![at("/create_plan/parent_path")],
        FileTool::SearchRag
        | FileTool::SearchFiles
        | FileTool::ListFiles
        | FileTool::ListChatFiles
        | FileTool::ReadFile
        | FileTool::OpenOriginalFile
        | FileTool::ViewFile
        | FileTool::InspectFile
        | FileTool::GrepFiles
        | FileTool::PhotoSearch
        | FileTool::PresentFiles
        | FileTool::CopyToChat => return None,
    };
    // One that cannot be told: none, so the card is let nowhere.
    Some(places.into_iter().collect::<Option<Vec<_>>>().unwrap_or_default())
}

fn mark_writes(tool: FileTool, pending: &mut Value) {
    if let (Some(places), Some(object)) = (card_writes(tool, pending), pending.as_object_mut()) {
        object.insert(ai_harness::approval::WRITES_FIELD.to_string(), json!(places));
    }
}

/// The run of a card of a tool of the files, after its click. The tools whose
/// calls are not cards have nothing to run.
pub(super) async fn execute_file_operation(state: &ServerChat, uid: u32, tool: FileTool, operation: &Value) -> Result<Value, ToolError> {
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
        | FileTool::ViewFile
        | FileTool::InspectFile
        | FileTool::GrepFiles
        | FileTool::PhotoSearch
        | FileTool::PresentFiles
        | FileTool::CopyToChat => Err(ToolError::final_error(format!("unsupported operation kind: {}", tool.name()))),
    }
}

/// What `present_files` says of a `chat:` it was given: a file of the
/// conversation is on the screen from the moment it is made, and the tool
/// shows the app's files by their path; the conversation's files, by the
/// `chat:<id>` the tools take, so a name written in place of an id is put
/// right.
fn conversation_files_note(state: &ServerChat, uid: u32, session: Option<&str>) -> String {
    let mut note = "会話のファイルは、できた時点でチャット欄に出ているので、present_files で見せる必要はありません (present_files はアプリのファイルのパスに使います)。".to_string();
    let listed = session.and_then(|session| state.chat_files.list(uid, session).ok()).unwrap_or_default();
    if !listed.is_empty() {
        let names: Vec<String> = listed.iter().take(8).map(|file| format!("{} {}", Value::from(file.row.name.as_str()), ai_harness::reference(&file.row.id))).collect();
        note.push_str(&format!("この会話のファイル (ツールにはこの chat:<id> を渡します): {}", names.join("、")));
    }
    note
}

/// A call of a tool of the files as the files' app runs it (no turn around it),
/// for the tests of what the tools guarantee: the ACL, the hidden names, the
/// checks before an edit, the cards they make.
#[cfg(test)]
pub(super) async fn run_file_tool(state: &ServerChat, uid: u32, call: &ToolCall, selected_parent_path: &str) -> Result<ToolResult, ToolError> {
    let Some(tool) = FileTool::named(&call.name) else {
        return Err(ToolError::final_error(format!("Unknown tool: {}", call.name)));
    };
    let host = FsHost::for_turn(state, uid, None, None, Default::default(), selected_parent_path);
    if let Some(refused) = host.refusal(tool) {
        return Err(refused);
    }
    host.run_tool(tool, call, 1).await
}

/// The click on a card of the files, as the files' app runs it: what the card
/// pinned, run.
#[cfg(test)]
pub(super) async fn execute_card(state: &ServerChat, uid: u32, pending: &Value) -> Result<Value, ToolError> {
    let tool = FileTool::named(field_str(pending, "kind").unwrap_or("")).ok_or_else(|| ToolError::final_error("kind is required"))?;
    execute_file_operation(state, uid, tool, pending).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::test_support::{make_inode, test_chat, test_chat_with_pool};
    use crate::common::inode::Permission;

    const BOB: u32 = 12000;

    /// `/bob` (uid 12000's), where the tests write.
    fn state_with_bob() -> ServerChat {
        bob_in(test_chat())
    }

    fn bob_in(state: ServerChat) -> ServerChat {
        let mut folder = make_inode(100, ROOT_INODE, "bob", FileKind::Directory, BOB);
        folder.acl.entries.insert("*".into(), vec![Permission::Read, Permission::Execute]);
        state.app.metadata.save_inode(Arc::new(folder)).unwrap();
        state.app.metadata.link_child(ROOT_INODE, "bob", 100).unwrap();
        state
    }

    /// The app as a turn on the router holds it: the files' tools of `BOB`.
    fn host(state: &ServerChat) -> FsHost {
        FsHost::for_turn(state, BOB, None, None, Default::default(), "/")
    }

    /// One call of the app, in the phase it is asked in, as the chat server asks.
    async fn ask(host: &FsHost, name: &str, arguments: Value, phase: HostPhase, operation_ref: Option<&str>) -> HostToolOutcome {
        host.call(HostToolCall { call_id: format!("call-{name}"), name: name.to_string(), arguments, phase, operation_ref: operation_ref.map(str::to_string) }).await
    }

    /// The card a call of a tool that changes something makes (`Preview`), and
    /// the mark that pins it.
    async fn card_of(host: &FsHost, name: &str, arguments: Value) -> (Value, String) {
        match ask(host, name, arguments, HostPhase::Preview, None).await {
            HostToolOutcome::Preview { card, operation_ref } => (card.fields.expect("the operation the card is"), operation_ref.expect("a mark")),
            other => panic!("a card was expected: {other:?}"),
        }
    }

    /// The click: the app runs what the card pinned, with the arguments the card holds.
    async fn click(host: &FsHost, name: &str, arguments: Value, operation_ref: &str) -> HostToolOutcome {
        ask(host, name, arguments, HostPhase::Execute, Some(operation_ref)).await
    }

    fn done_data(outcome: &HostToolOutcome) -> &Value {
        match outcome {
            HostToolOutcome::Done { data: Some(data), .. } => data,
            other => panic!("an answer with fields was expected: {other:?}"),
        }
    }

    /// With no sign-in the browser's tools are not offered (the browser is not run there).
    #[test]
    fn the_browser_tools_are_not_offered_without_a_sign_in() {
        let state = test_chat();
        let operator = crate::common::no_auth::uid();
        let has_browser = |host: &FsHost| host.tools().iter().any(|spec| spec.name.starts_with("browser_"));
        assert!(has_browser(&FsHost::for_card(&state, BOB)));
        state.app.admins.auth().set_disabled(true);
        assert!(!has_browser(&FsHost::for_card(&state, operator)), "no-auth operator");
        assert!(has_browser(&FsHost::for_card(&state, BOB)), "another uid is still a user");
    }

    /// The app offers the files' tools with what the loop asks of a tool: a
    /// card for what changes something (made by `Preview`), and a read counts as a
    /// read. None is up front of itself: that is the turn's to say (`give_up_front`).
    #[test]
    fn the_app_offers_the_files_tools_with_the_facts_of_the_rows() {
        let state = test_chat();
        let host = FsHost::for_card(&state, BOB);
        assert!(host.in_process());
        let specs = host.tools();
        let names = specs.iter().map(|spec| spec.name.as_str()).collect::<Vec<_>>();
        // The files' tools, then the browser's (which the user's own tab runs), then the memory's.
        let expected = FileTool::ALL
            .iter()
            .map(|tool| tool.name())
            .chain(BrowserTool::ALL.iter().map(|tool| tool.name()))
            .chain(super::super::memory::MemoryTool::ALL.iter().map(|tool| tool.name()))
            .chain(super::super::schedules::ScheduleTool::ALL.iter().map(|tool| tool.name()))
            .chain(super::super::share_tools::ShareTool::ALL.iter().map(|tool| tool.name()))
            .chain(super::super::album_tools::AlbumTool::ALL.iter().map(|tool| tool.name()))
            .collect::<Vec<_>>();
        assert_eq!(names, expected);
        let fact = |name: &str| {
            let spec = specs.iter().find(|spec| spec.name == name).unwrap();
            (spec.approval, spec.reads, spec.preview)
        };
        assert!(specs.iter().all(|spec| !spec.up_front), "the turn gives tools up front, not the tool");
        assert_eq!(fact("read_file"), (HostApproval::None, true, false));
        assert_eq!(fact("edit_file_replace"), (HostApproval::Always, true, true), "an edit that misses can quote the file: a read");
        assert_eq!(fact("write_file"), (HostApproval::Always, true, true), "a write over a file that was read is a read as well: its \"always allow\" is the row's, narrower than the tool's alone (ai-chat-s4-fixes-2026-11-14.md)");
        assert_eq!(fact("move_file"), (HostApproval::Always, false, true));
        assert_eq!(fact("save_chat_files"), (HostApproval::Always, false, true));
        assert_eq!(fact("present_files"), (HostApproval::None, false, false));
        assert_eq!(fact("browser_navigate"), (HostApproval::AfterRead, true, true), "browsing asks once something was read, and what it opens is read (K15)");
        assert_eq!(fact("browser_snapshot"), (HostApproval::None, true, false), "a page's words come into the conversation: the next address opened asks");
        assert_eq!(fact("browser_preview_html").0, HostApproval::AfterRead, "a preview's HTML is the model's: once something was read, it asks");
        assert_eq!(fact("browser_click"), (HostApproval::Always, true, true), "a click on a page asks first, and the page after it is read");
        assert_eq!(fact("browser_type"), (HostApproval::Always, true, true));
        // Every schema is the row's own.
        assert!(specs.iter().all(|spec| spec.input_schema["type"] == "object" && !spec.description.is_empty()));
        // A task's child is given the files' tools by what they do: the reads
        // to `explore`, a change only to `general` (the child's pick is the
        // harness's, `subagent`, by these facts).
        for read in ["search_rag", "search_files", "list_files", "list_chat_files", "read_file", "grep_files"] {
            let (approval, reads, ..) = fact(read);
            assert!(reads && approval == HostApproval::None, "{read} is a read that goes unasked");
        }
        for change in ["edit_file_replace", "edit_file_lines", "write_file", "move_file", "delete_file", "create_directory"] {
            assert_eq!(fact(change).0, HostApproval::Always, "{change} is a card");
        }
    }

    /// A card of the files is the card the screen has always been given: its
    /// `kind` is the tool's, and "always allow" remembers that kind (not a key
    /// under the app). What runs on the click is the app, with the mark
    /// `Preview` pinned; the screen's copy does not carry the mark.
    #[tokio::test]
    async fn a_card_of_the_files_is_the_card_the_screen_knows() {
        let state = state_with_bob();
        let host = host(&state);
        // What is pinned: the file's absence, as the card was made.
        let (pending, mark) = card_of(&host, "write_file", json!({"target": "/bob/a.txt", "content": "hello\n"})).await;
        assert_eq!(pending["kind"], "write_file");
        assert!(pending.get("approval_key").is_none(), "the kind is the key: {pending}");
        assert_eq!(pending["target"]["path"], "/bob");
        assert_eq!(pending["expected_absent"], true);
        let pinned: Value = serde_json::from_str(&mark).unwrap();
        assert_eq!(pinned["expected_absent"], true);
        assert_eq!(pinned["operation_id"], pending["operation_id"]);
        assert!(pinned.get("arguments").is_none() && pinned.get("preview").is_none(), "the arguments come back with the click, not with the mark: {pinned}");

        // The click: a card runs by the app built for it, with no turn; and nothing is done before.
        let arguments = json!({"target": "/bob/a"});
        let (_, mark) = card_of(&host, "create_directory", arguments.clone()).await;
        assert!(resolve_inode_by_path(&state, "/bob/a", BOB).await.is_err(), "nothing is made before the click");
        let outcome = click(&FsHost::for_card(&state, BOB), "create_directory", arguments, &mark).await;
        let done = done_data(&outcome);
        assert_eq!((done["status"].as_str(), done["action"].as_str()), (Some("executed"), Some("create_directory")), "{done}");
        assert!(resolve_inode_by_path(&state, "/bob/a", BOB).await.is_ok());
    }

    /// Each card that changes the files says where it writes, deletes or moves,
    /// as it will run; an unattended turn lets it only there
    /// (schedule-unattended-access-2026-11-28.md). A tool that changes files and
    /// whose card says nothing is let nowhere; a tool that reads has no places.
    #[tokio::test]
    async fn a_card_that_changes_the_files_says_where() {
        for tool in FileTool::ALL.iter().copied() {
            let changes = matches!(tool.facts().role, Role::EditsText | Role::ChangesFiles);
            assert_eq!(card_writes(tool, &json!({})), changes.then(Vec::new), "{}", tool.name());
        }
        let state = state_with_bob();
        let host = host(&state);
        let (written, _) = card_of(&host, "write_file", json!({"path": "/bob//a.txt", "content": "hello\n"})).await;
        assert_eq!(written["writes"], json!(["/bob/a.txt"]));
        // An edit names the file its arguments name, as the click resolves it.
        assert_eq!(card_writes(FileTool::EditFileReplace, &json!({"arguments": {"path": "/bob//a.txt/"}})), Some(vec!["/bob/a.txt".to_string()]));
        assert_eq!(card_writes(FileTool::SaveChatFiles, &json!({"create_plan": {"parent_path": "/bob/out"}})), Some(vec!["/bob/out".to_string()]));
        let (made, mark) = card_of(&host, "create_directory", json!({"target": "/bob/d"})).await;
        assert_eq!(made["writes"], json!(["/bob/d"]));
        let (deep, _) = card_of(&host, "create_directory", json!({"target": "/bob/x/y"})).await;
        assert_eq!(deep["writes"], json!(["/bob/x", "/bob/x/y"]), "the missing parent is made too: {deep}");
        click(&host, "create_directory", json!({"target": "/bob/d"}), &mark).await;
        let (made, mark) = card_of(&host, "create_directory", json!({"target": "/bob/e"})).await;
        assert_eq!(made["writes"], json!(["/bob/e"]));
        click(&host, "create_directory", json!({"target": "/bob/e"}), &mark).await;
        let (moved, _) = card_of(&host, "move_file", json!({"target": "/bob/e", "destination": "/bob/d"})).await;
        let places: Vec<String> = serde_json::from_value(moved["writes"].clone()).unwrap();
        assert_eq!(places.len(), 2, "{moved}");
        assert_eq!(places[0], "/bob/e", "the source");
        assert!(ai_harness::approval::is_under(&places[1], "/bob/d"), "the destination: {places:?}");
        let (deleted, _) = card_of(&host, "delete_file", json!({"target": "/bob/d"})).await;
        assert_eq!(deleted["writes"], json!(["/bob/d"]));
        match ask(&host, "list_files", json!({"target": "/bob"}), HostPhase::Execute, None).await {
            HostToolOutcome::Done { data, .. } => assert!(data.unwrap_or_default().get("writes").is_none()),
            other => panic!("{other:?}"),
        }
    }

    /// The card of a move or a deletion is for the item and the folder it was
    /// made for, not for whatever their paths name at the click.
    #[tokio::test]
    async fn a_card_does_not_run_on_an_item_that_took_the_path() {
        let state = state_with_bob();
        let host = host(&state);
        for folder in ["/bob/a", "/bob/b", "/bob/to"] {
            let (_, mark) = card_of(&host, "create_directory", json!({"target": folder})).await;
            click(&host, "create_directory", json!({"target": folder}), &mark).await;
        }
        let rename = |from: &'static str, to: &'static str| {
            let state = state.clone();
            async move {
                let inode = resolve_inode_by_path(&state, from, BOB).await.unwrap();
                state.app.files.rename(&crate::fsops::OpCtx::user(BOB, crate::fsops::Source::Web), &inode, 100, to).unwrap();
            }
        };
        let id = |path: &'static str| {
            let state = state.clone();
            async move { resolve_inode_by_path(&state, path, BOB).await.map(|inode| inode.id).ok() }
        };
        let refused = |outcome: HostToolOutcome| match outcome {
            HostToolOutcome::Failed { message, .. } => assert!(message.contains("別のものを指す"), "{message}"),
            other => panic!("it ran on another item: {other:?}"),
        };
        let moving = json!({"target": "/bob/a", "destination": "/bob/to"});
        let (_, to_move) = card_of(&host, "move_file", moving.clone()).await;
        let deleting = json!({"target": "/bob/a"});
        let (_, to_delete) = card_of(&host, "delete_file", deleting.clone()).await;

        // Another folder takes the item's path.
        rename("/bob/a", "kept").await;
        rename("/bob/b", "a").await;
        let other = id("/bob/a").await;
        refused(click(&host, "move_file", moving.clone(), &to_move).await);
        refused(click(&host, "delete_file", deleting, &to_delete).await);
        assert_eq!(id("/bob/a").await, other, "it stays");

        // Another folder takes the destination's.
        rename("/bob/a", "b").await;
        rename("/bob/kept", "a").await;
        rename("/bob/to", "elsewhere").await;
        rename("/bob/b", "to").await;
        refused(click(&host, "move_file", moving.clone(), &to_move).await);

        // Everything as the card was made for: it runs.
        rename("/bob/to", "b").await;
        rename("/bob/elsewhere", "to").await;
        assert_eq!(done_data(&click(&host, "move_file", moving.clone(), &to_move).await)["status"], "executed");
        assert!(id("/bob/to/a").await.is_some());

        // A mark that does not say what it was made for runs nothing.
        let unsaid = json!({"kind": "delete_file", "operation_id": "x"}).to_string();
        refused(click(&host, "delete_file", json!({"target": "/bob/b"}), &unsaid).await);
    }

    /// A call that finds nothing to approve answers `Done` to `Preview`: no
    /// card. A failure keeps what the built-in tool said, and a read brings
    /// its fields to the screen's event.
    #[tokio::test]
    async fn the_apps_answers_carry_what_the_tools_said() {
        let state = state_with_bob();
        let host = host(&state);
        let arguments = json!({"target": "/bob/d"});
        let (_, mark) = card_of(&host, "create_directory", arguments.clone()).await;
        click(&host, "create_directory", arguments.clone(), &mark).await;
        match ask(&host, "create_directory", arguments, HostPhase::Preview, None).await {
            HostToolOutcome::Done { content, .. } => assert!(content.contains("既に"), "{content}"),
            other => panic!("nothing to approve: {other:?}"),
        }

        // A failure is the tool's own, retryable or not.
        match ask(&host, "read_file", json!({"target": "/bob/none.txt"}), HostPhase::Execute, None).await {
            HostToolOutcome::Failed { message, .. } => assert!(message.starts_with("path not found"), "{message}"),
            other => panic!("{other:?}"),
        }
        match ask(&host, "read_file", json!({}), HostPhase::Execute, None).await {
            HostToolOutcome::Failed { message, .. } => assert_eq!(message, "target is required"),
            other => panic!("{other:?}"),
        }

        // A listing says its files in `raw`; present_files its files.
        let listed = ask(&host, "list_files", json!({"target": "/bob"}), HostPhase::Execute, None).await;
        match &listed {
            HostToolOutcome::Done { content, .. } => assert!(content.contains("/bob/d"), "{content}"),
            other => panic!("{other:?}"),
        }
        assert!(done_data(&listed)["raw"]["files"].is_array());
        let shown = ask(&host, "present_files", json!({"paths": ["/bob/d"], "note": "ここ"}), HostPhase::Execute, None).await;
        let data = done_data(&shown);
        assert_eq!(data["presented_files"].as_array().map(Vec::len), Some(1));
        assert_eq!(data["file_count"], 1);
        assert!(data.get("raw").is_some());
    }

    /// The files' tools through the app's one door (`HostTools::call`), the way
    /// the router uses it: a change is a card made by `Preview`, the click
    /// runs it (`Execute` with the mark), and the folder is there only after.
    /// (What the loop does with the card, "always allow" and the stop of the
    /// turn, is the harness's, which its tests hold.)
    #[tokio::test]
    async fn a_change_of_the_files_is_a_card_and_the_click_makes_it() {
        let state = state_with_bob();
        let host = host(&state);
        let arguments = json!({"target": "/bob/memo"});
        let (card, mark) = card_of(&host, "create_directory", arguments.clone()).await;
        assert_eq!((card["kind"].as_str(), card["target"]["path"].as_str()), (Some("create_directory"), Some("/bob/memo")));
        assert!(resolve_inode_by_path(&state, "/bob/memo", BOB).await.is_err(), "nothing is made by the card");
        let outcome = click(&host, "create_directory", arguments, &mark).await;
        assert_eq!(done_data(&outcome)["status"], "executed");
        assert!(resolve_inode_by_path(&state, "/bob/memo", BOB).await.is_ok(), "the click made it");
        // The same card is not run for another tool, and a mark that is not this app's is refused.
        match click(&host, "create_directory", json!({"target": "/bob/other"}), "not a mark").await {
            HostToolOutcome::Failed { message, retryable, .. } => assert!(message.contains("operation_ref") && !retryable, "{message}"),
            other => panic!("{other:?}"),
        }
    }

    /// The click brings back the arguments of the call (the chat server keeps
    /// them with the card), not the ones the card shows: a call that named its
    /// file by another argument writes where the card said.
    #[tokio::test]
    async fn the_click_runs_with_the_arguments_of_the_call() {
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let (state, pool) = test_chat_with_pool();
        let state = bob_in(state);
        let host = host(&state);
        let arguments = json!({"path": "/bob/n.txt", "content": "x\n"});
        let (card, mark) = card_of(&host, "write_file", arguments.clone()).await;
        assert_eq!((card["arguments"]["target"].as_str(), card["create_plan"]["path"].as_str()), (Some("/bob/n.txt"), Some("/bob/n.txt")), "{card}");
        let outcome = click(&FsHost::for_card(&state, BOB), "write_file", arguments, &mark).await;
        assert_eq!(done_data(&outcome)["status"], "executed");
        assert!(resolve_inode_by_path(&state, "/bob/n.txt", BOB).await.is_ok());
        // A mark of `save_chat_files` that pins no plan saves nothing.
        let forged = json!({"kind": "save_chat_files", "operation_id": "x", "target": {"path": "/bob"}}).to_string();
        match click(&host, "save_chat_files", json!({"ids": ["a"], "parent_path": "/bob"}), &forged).await {
            HostToolOutcome::Failed { message, retryable, .. } => assert!(message.contains("save_chat_files") && !retryable, "{message}"),
            other => panic!("{other:?}"),
        }
        let _ = std::fs::remove_dir_all(pool);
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
        assert_eq!(offered_with(|_| {}, r#"{"providers": {"app:photos": false}}"#), without(&["photo_search"]));
        let files: Vec<&str> = FileTool::ALL.iter().filter(|tool| tool.facts().provider == P::Files).map(|tool| tool.name()).collect();
        assert_eq!(offered_with(|_| {}, r#"{"providers": {"app:files": false}}"#), without(&files));
        assert_eq!(offered_with(|_| {}, r#"{"tools": {"read_file": false}}"#), without(&["read_file"]));
        let one_kept = offered_with(|_| {}, r#"{"providers": {"app:files": false}, "tools": {"read_file": true}}"#);
        assert_eq!(one_kept, without(&files.iter().copied().filter(|name| *name != "read_file").collect::<Vec<_>>()));
        // A provider the policy does not name, and one that is not the files', change nothing.
        assert_eq!(offered_with(|_| {}, r#"{"providers": {"mcp:mail": false, "builtin:web": false}, "tools": {"nothing": false}}"#), all);
    }

    /// The answer rests on what a search found and the file opened, and these
    /// tools say so to the turn (`HostToolSpec::sources`); a listing, a grep, a
    /// read, the photo search (its cards draw the pictures) and the changes do
    /// not (chat-answer-sources-2026-11-24.md).
    #[test]
    fn the_searches_and_the_opened_file_are_the_answers_sources() {
        let kept: Vec<&str> = FileTool::ALL.iter().copied().filter(|tool| tool.host_spec().sources == Sources::Kept).map(FileTool::name).collect();
        assert_eq!(kept, ["search_rag", "open_original_file", "view_file"]);
        assert!(FileTool::ALL.iter().all(|tool| matches!(tool.host_spec().sources, Sources::Kept | Sources::Dropped)), "none is the answer's alone");
        let spec = serde_json::to_value(FileTool::SearchRag.host_spec()).unwrap();
        assert_eq!(spec["sources"], "kept", "the turn is told over the wire");
        assert!(serde_json::to_value(FileTool::ListFiles.host_spec()).unwrap().get("sources").is_none());
    }

    /// The setting's switch is decided first: the policy only takes tools out,
    /// so the photo search the admin switched off is not offered because the
    /// policy says on.
    #[test]
    fn the_switch_comes_before_the_policy() {
        let off = offered_with(|settings| settings.photo_explorer_enabled = false, r#"{"providers": {"app:photos": true}, "tools": {"photo_search": true}}"#);
        assert!(!off.contains(&"photo_search"));
        let on = offered_with(|_| {}, r#"{"providers": {"app:photos": true}}"#);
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
        }
    }

    /// The prompt says of the tools offered and of no other. A tool's lines are read when
    /// the model loads it (`tool_guides`); a turn of a conversation whose page is open gives the
    /// browser's tools that browse up front, with their lines among the rules. Either way the
    /// rules are within what the engine takes (chat-tools-on-demand-2026-11-30.md).
    #[test]
    fn the_rules_guide_the_tools_offered() {
        use super::super::chat_turn::{app_rules, base_rules};
        let state = test_chat();
        let mut layer = state.settings.stored();
        layer.photo_explorer_enabled = Some(true);
        state.settings.save(&layer).unwrap();
        let offered = FsHost::for_card(&state, BOB).tools();
        let names = offered.iter().map(|spec| spec.name.as_str()).collect::<Vec<_>>();
        assert!(["photo_search", "edit_file_replace", "browser_click", "browser_pdf", "memory_save", "schedule_create"].iter().all(|name| names.contains(name)), "every kind of tool is offered: {names:?}");
        let guide = |rules: &AppRules, name: &str| rules.tool_guides.get(name).map(|lines| lines.join("\n")).unwrap_or_default();
        let in_rules = |rules: &AppRules, start: &str| rules.rules.iter().any(|line| line.starts_with(start));
        for page_open in [false, true] {
            let mut tools = offered.clone();
            browser_host::give_up_front(&mut tools, page_open);
            let rules = app_rules(&tools);
            assert!(rules.within_limits(), "the engine refuses rules past the limits of a request: {} lines, {} tools guided", rules.rules.len(), rules.tool_guides.len());
            assert!(guide(&rules, "photo_search").contains("photo_search の query/queries には") && !in_rules(&rules, "photo_search"), "{page_open}");
            assert!(guide(&rules, "edit_file_replace").contains("edit_file_replace / edit_file_lines / 既存ファイルへの write_file の前には"));
            assert!(guide(&rules, "memory_save").starts_with("memory_save は") && guide(&rules, "schedule_create").starts_with("schedule_create は"));
            assert!(guide(&rules, "browser_pdf").starts_with("browser_pdf は") && !in_rules(&rules, "browser_pdf"), "a tool that does not browse is loaded when asked");
            assert_eq!(in_rules(&rules, "browser_click"), page_open, "the tools that browse are up front while the page is open");
            assert_eq!(rules.tool_guides.contains_key("browser_click"), !page_open);
            let browsing = BrowserTool::ALL.iter().filter(|tool| page_open && tool.browses()).map(|tool| tool.guide().len()).sum::<usize>();
            assert_eq!(rules.rules.len(), base_rules().rules.len() + 1 + browsing, "the app's own rules, the pointer to the design tools and the up-front tools' lines: {:?}", rules.rules);
        }
        // A tool the switch takes out takes its lines with it.
        layer.photo_explorer_enabled = Some(false);
        state.settings.save(&layer).unwrap();
        let without = app_rules(&FsHost::for_card(&state, BOB).tools());
        assert!(!without.tool_guides.contains_key("photo_search") && !without.rules.join("\n").contains("photo_search"));
    }

    /// Before the model loads a tool it knows it by one line, the first sentence of its
    /// description: every tool of this app's and of the server's own says there what it is
    /// for, whole (chat-tools-on-demand-2026-11-30.md D3; the harness's are its own test's).
    #[test]
    fn every_tool_is_named_by_a_whole_first_sentence() {
        let state = test_chat();
        let mut layer = state.settings.stored();
        layer.photo_explorer_enabled = Some(true);
        state.settings.save(&layer).unwrap();
        let settings = ai_harness::TurnSettings::default();
        let all_up = ai_harness::testing::AllUp::default();
        let offer = ai_harness::Offer::new(&settings, &all_up, &[]);
        let apps = FsHost::for_card(&state, BOB).tools().into_iter().map(|spec| ai_harness::ToolDef { name: spec.name, description: spec.description, parameters: spec.input_schema, up_front: false, loads_with: spec.loads_with });
        let own = super::super::turns::media::table().into_iter().map(|tool| (tool.spec.definition)(&offer));
        let defs = apps.chain(own).collect::<Vec<_>>();
        assert!(defs.len() > 50, "every tool: {}", defs.len());
        let cut = defs.iter().filter_map(ai_harness::tool_set::cut_summary).collect::<Vec<_>>();
        assert!(cut.is_empty(), "{cut:#?}");
    }

    /// The screen's table of the files' tools: what each does, for the icon of a
    /// call and the name it is shown by. The chat reads it through the host it
    /// sits in (`ChatHost::tools`); the chat's own tools are
    /// `chat/types/chatTools.generated.ts`. An app's tool has no provider there (the
    /// providers are the chat's built-in tools'; ours are the app's policy's,
    /// `FileToolFacts::provider`). Made by this test.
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
             import type { ChatToolInfo } from '../chat/types/chatTools.generated';\n\n\
             /** The files' tools of the server: what each does. */\n\
             export const FILE_TOOLS: Readonly<Record<string, Pick<ChatToolInfo, 'class'>>> = {\n",
        );
        for tool in FileTool::ALL {
            let facts = tool.facts();
            out.push_str(&format!("    {}: {{ class: '{}' }},\n", facts.name, class(facts.role)));
        }
        out.push_str("};\n");
        crate::common::source_scan::settle_generated(crate::common::source_scan::GeneratedHome::Web, "fileTools.generated.ts", &out);
    }

    /// A `chat:` given to `present_files` is told what it is, with the conversation's
    /// files by the `chat:<id>` the tools take (a name in place of an id is put right).
    #[tokio::test]
    async fn present_files_names_the_conversations_files_for_a_chat_reference() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let (turn, sent, made) = super::super::chat_files::test_conversation(&state, 1000, ("deck.pptx", "application/zip", b"PK"), ("revised.pptx", "application/zip", b"PK2")).await;
        let note = conversation_files_note(&state, 1000, Some(&turn.session_id));
        assert!(note.contains("チャット欄に出ている"), "{note}");
        for id in [&sent, &made] {
            assert!(note.contains(&ai_harness::reference(id)), "{note}");
        }
        assert!(!conversation_files_note(&state, 1000, None).contains("chat:"));
        let _ = std::fs::remove_dir_all(pool);
    }
}
