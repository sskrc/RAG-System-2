//! A spreadsheet of the user's, read and changed in the office server as it
//! is open (claude-sheet-collabora-2026-12-04.md A-2): `sheet_read` and
//! `sheet_edit` join the document as one more editor
//! (`services::office_socket`), so what they change shows at once in every
//! page that has it open, and what they read is what those pages show,
//! saved or not.
//!
//! - `sheet_read` reads a range's values and formulas (the formula view of
//!   its own view, `.uno:ToggleFormula`). It saves nothing.
//! - `sheet_edit` is a write: a card naming the file (`writes`), so the
//!   conversation's places and a schedule's run judge it as they judge
//!   `write_file`. It saves what the user had not saved yet, keeps a copy of
//!   the file (`backup_inode_file`), types the cells, reads them back, saves,
//!   and waits until the stored file has changed.
//!
//! What it types is read as the user's typing is, so the tool says what each
//! value is (`cell_input`): a JSON string is text (typed after `'`, which keeps
//! `00123` and `1-2` as written), a string starting with `=` is a formula, a
//! number or a boolean is one, `{"typed": …}` is read as typed (a date,
//! `10%`). A formula's arguments are typed apart by `;` (`native_separators`):
//! `,` is taken only while no user's page is open on the document; with one
//! open (the user's page, `ja`) `=ROUND(D2*1.1, 0)` was Err:509 and
//! `=SUM(1,2)` #NAME?, in the tool's `en-US` view too, while `;` held in every
//! case (dev 2026-12-05).
//!
//! The office server keeps an undo history for each view, and the view closes
//! with the call: the user's "undo" does not take back what the tool typed
//! (checked on dev 2026-12-05). The copy kept before the change is the way
//! back.
//!
//! A file of the conversation (`chat:<id>`) is never written: its id is its
//! version (sheet-tools-chat-files-2026-12-11.md). `sheet_read` opens it read
//! only, as a document of the chat's own (`services::office_documents`).
//! `sheet_edit` types into a working copy of it and hands the saved copy to
//! the conversation as a new file, which the answer names: the next call goes
//! on from that one. Nothing of the user's tree changes, so no card is asked
//! for; the file is put in a folder only when the user says so
//! (`save_chat_files`).

use super::share_tools::{app_card_of, app_operation};
use super::*;
use crate::common::tool_policy::AppToolClass as P;
use crate::services::office_socket::{cells_of_text, OfficeError, OfficeView, Saved};
use ai_host_contract::contract::{HostApproval, HostPhase, HostToolCall, HostToolOutcome, HostToolSpec};
use ai_host_contract::schema::object_schema;

/// What a view opens: a file of the tree by its uuid, or a document of the
/// chat's own by its `ai_<uuid>` (`services::office_documents`).
pub(crate) enum ViewOf {
    File(String),
    Own(String),
}

/// What opens a view of a file on the office server. The API holds the WOPI
/// keys and the office server's address, a layer above the chat: it gives the
/// chat this when it builds its router (`ServerState::office`).
pub(crate) trait OfficeDocuments: Send + Sync {
    /// A view of `of`, as `uid`'s and named as the AI's, in the language
    /// `lang`.
    fn open_view(&self, uid: u32, of: ViewOf, lang: &str) -> futures::future::BoxFuture<'static, Result<OfficeView, OfficeError>>;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SheetTool {
    Read,
    Edit,
}

impl SheetTool {
    pub(super) const ALL: &'static [SheetTool] = &[SheetTool::Read, SheetTool::Edit];

    pub(super) fn named(name: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|tool| tool.name() == name)
    }

    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Read => "sheet_read",
            Self::Edit => "sheet_edit",
        }
    }

    /// Whether the admin's policy of the files' tools offers it, and the
    /// office server can be asked (the API gave the chat the way).
    fn offered(self, state: &ServerChat) -> bool {
        state.chat.office.get().is_some() && state.settings.current().ai_tool_policy.allows(P::Files.key(), self.name())
    }

    pub(super) fn guide(self) -> &'static [&'static str] {
        match self {
            Self::Read => &["sheet_read は、表計算のファイル (xlsx・xls・ods・csv) を Office で開いたまま読みます。path は、フォルダのファイルなら / から始まる path、会話のファイルなら chat:<id> です。シートの一覧と、範囲の値と式 (=式 → 値) が返ります。利用者が画面で直して保存していない中身も読めます。", "セルを直すのは sheet_edit です。読んだあとで直すときは、sheet_read を読み直さずに sheet_edit を呼びます。"],
            Self::Edit => &[
                "sheet_edit は、表計算のファイルのセルを Office で開いたまま直します。直した所は、利用者が開いている画面にすぐ出ます。cells の at は書き始めのセル、values は行の配列です。",
                "values の文字列は文字のまま入ります (00123 も 1-2 も書いたとおり)。= から始まる文字列は式、数と true/false はそのまま、{\"typed\": \"2026-12-05\"} は人が打ったように読まれます (日付・10% など)。空の文字列はセルを空にし、null はそのままにします。",
                "太字にする範囲は bold (例: \"bold\": [\"E1\"])、外すのは not_bold、中身を消すのは clear に並べます。cells と同じ呼び出しで渡せます。順は clear → cells → bold・not_bold です。",
                "直したあとの値を読み返して返します。#NAME? などの誤りが出たら、式を直してください。利用者の画面の「元に戻す」では戻りません。",
                "会話のファイル (chat:<id>) は書き換えません。直したものは新しい会話のファイルになり、結果にその chat:<id> が書かれます。続けて読む・直すときは、その新しい chat:<id> を渡します。フォルダに置くのは利用者が頼んだときだけで、save_chat_files に渡せるのはこのターンが終わってからです。",
            ],
        }
    }

    fn spec(self) -> HostToolSpec {
        let path = json!({"type": "string", "description": "表計算のファイル: フォルダのファイルの path (/ から始まる) か、会話のファイルの chat:<id>"});
        let sheet = json!({"type": "string", "description": "シートの名前。省くと最初のシート"});
        match self {
            // The read and the edit come together: a model given only the read called it again
            // where it meant the edit (claude-sheet-collabora-2026-12-04.md).
            Self::Read => HostToolSpec {
                reads: true,
                loads_with: vec![Self::Edit.name().to_string()],
                ..HostToolSpec::new(
                    self.name(),
                    "表計算のファイルを Office で開いたまま読みます。シートの一覧と、範囲の値と式を返します。",
                    object_schema(json!({"path": path, "sheet": sheet, "range": {"type": "string", "description": "読む範囲 (A1:F40 など)。省くと値のある範囲 (大きすぎるときは頭の部分)"}}), &["path"]),
                )
            },
            Self::Edit => {
                // One shape to each list: a model handed one object of five optional fields
                // (at, values, range, clear, bold) wrote the bold as values and never named it (dev, 12-05).
                let write = json!({
                    "type": "object",
                    "properties": {
                        "at": {"type": "string", "description": "書き始めのセル (B2 など)"},
                        "values": {"type": "array", "items": {"type": "array"}, "description": "行ごとの値の配列。文字列・数・true/false・null・{\"typed\": \"…\"}"},
                    },
                    "required": ["at", "values"],
                });
                let ranges = |words: &str| json!({"type": "array", "items": {"type": "string"}, "maxItems": MAX_EDITS, "description": words});
                HostToolSpec {
                    approval: HostApproval::Always,
                    reads: true,
                    preview: true,
                    target_args: vec!["path".to_string()],
                    loads_with: vec![Self::Read.name().to_string()],
                    ..HostToolSpec::new(
                        self.name(),
                        "表計算のファイルのセルを、Office で開いたまま直します。直した所は開いている画面にすぐ出ます。",
                        object_schema(
                            json!({
                                "path": path,
                                "sheet": sheet,
                                "cells": {"type": "array", "items": write, "maxItems": MAX_EDITS, "description": "セルに書く値と式"},
                                "clear": ranges("中身を消す範囲 (F1:F9 など)。cells より先に消す"),
                                "bold": ranges("太字にする範囲 (A1:D1・E1 など)。cells を書いたあとに"),
                                "not_bold": ranges("太字を外す範囲"),
                                "add_sheets": {"type": "array", "items": {"type": "string"}, "maxItems": 10, "description": "先に足すシートの名前 (最後に足す)"},
                            }),
                            &["path"],
                        ),
                    )
                }
            }
        }
    }
}

/// The spreadsheets the office server opens.
const SHEET_EXTENSIONS: &[&str] = &["xlsx", "xlsm", "xls", "ods", "fods", "csv"];
/// How many edits one call makes, and how many cells it types.
const MAX_EDITS: usize = 100;
const MAX_CELLS: usize = 2000;
/// How much one read returns when no range is named, and at most.
const DEFAULT_ROWS: u32 = 200;
const DEFAULT_COLUMNS: u32 = 40;
const MAX_READ_CELLS: u64 = 8000;
/// The largest sheet the office server has.
const LAST_COLUMN: u32 = 16_383;
const LAST_ROW: u32 = 1_048_575;
/// How long a whole call may take.
const CALL_TIMEOUT: Duration = Duration::from_secs(120);
/// How long the stored file may take to change after a save.
const STORED_TIMEOUT: Duration = Duration::from_secs(15);

/// The tools a turn is offered.
pub(super) fn sheet_tools(state: &ServerChat) -> Vec<HostToolSpec> {
    SheetTool::ALL.iter().copied().filter(|tool| tool.offered(state)).map(SheetTool::spec).collect()
}

/// A column's letters (0 → A, 26 → AA).
fn column_name(mut column: u32) -> String {
    let mut letters = Vec::new();
    loop {
        letters.push(b'A' + (column % 26) as u8);
        if column < 26 {
            break;
        }
        column = column / 26 - 1;
    }
    letters.reverse();
    String::from_utf8(letters).unwrap_or_default()
}

/// A cell (`B12`, `$B$12`) as its column and row from 0.
fn parse_cell(text: &str) -> Option<(u32, u32)> {
    let text = text.trim().replace('$', "").to_ascii_uppercase();
    let split = text.find(|c: char| c.is_ascii_digit())?;
    let (letters, digits) = text.split_at(split);
    if letters.is_empty() || letters.len() > 3 || !letters.chars().all(|c| c.is_ascii_uppercase()) || !digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let column = letters.bytes().fold(0u32, |n, b| n * 26 + u32::from(b - b'A' + 1)) - 1;
    let row = digits.parse::<u32>().ok()?.checked_sub(1)?;
    (column <= LAST_COLUMN && row <= LAST_ROW).then_some((column, row))
}

/// A range of cells, its corners from 0, first the top left.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Area {
    left: u32,
    top: u32,
    right: u32,
    bottom: u32,
}

impl Area {
    fn parse(text: &str) -> Option<Self> {
        let (from, to) = text.split_once(':').unwrap_or((text, text));
        let (c1, r1) = parse_cell(from)?;
        let (c2, r2) = parse_cell(to)?;
        Some(Area { left: c1.min(c2), top: r1.min(r2), right: c1.max(c2), bottom: r1.max(r2) })
    }

    fn cells(self) -> u64 {
        u64::from(self.right - self.left + 1) * u64::from(self.bottom - self.top + 1)
    }

    fn name(self) -> String {
        let first = format!("{}{}", column_name(self.left), self.top + 1);
        if self.left == self.right && self.top == self.bottom {
            first
        } else {
            format!("{first}:{}{}", column_name(self.right), self.bottom + 1)
        }
    }
}

/// A cell or range on the sheet `sheet`, as the office server's "go to"
/// takes it (`$'売上 2026'.A1:B2`).
fn on_sheet(sheet: &str, area: &str) -> String {
    format!("$'{}'.{area}", sheet.replace('\'', "''"))
}

/// What a value of `values` makes the tool do to its cell.
#[derive(Debug, Clone, PartialEq, Eq)]
enum CellInput {
    /// Left as it is (`null`).
    Keep,
    /// Emptied (`""`).
    Clear,
    /// Typed as this.
    Type(String),
}

fn cell_input(value: &Value) -> Result<CellInput, String> {
    Ok(match value {
        Value::Null => CellInput::Keep,
        Value::Bool(true) => CellInput::Type("TRUE".to_string()),
        Value::Bool(false) => CellInput::Type("FALSE".to_string()),
        Value::Number(number) => CellInput::Type(number.to_string()),
        Value::String(text) if text.is_empty() => CellInput::Clear,
        Value::String(text) if text.starts_with('=') => CellInput::Type(native_separators(text)),
        // Text stays as written: `'` before it keeps the office server from reading a number or a date.
        Value::String(text) => CellInput::Type(format!("'{text}")),
        Value::Object(object) => match object.get("typed").and_then(Value::as_str) {
            Some(typed) if object.len() == 1 && typed.starts_with('=') => CellInput::Type(native_separators(typed)),
            Some(typed) if object.len() == 1 && !typed.is_empty() => CellInput::Type(typed.to_string()),
            _ => return Err("セルの値のオブジェクトは {\"typed\": \"…\"} だけです".to_string()),
        },
        Value::Array(_) => return Err("セルの値に配列は置けません (values は行の配列、行はセルの値の配列)".to_string()),
    })
}

/// A formula with its arguments apart by `;`, the separator the office server
/// takes whoever else has the document open: a `,` outside a string ("…"), a
/// sheet's name ('…') and an inline array ({…}, whose own separators are left
/// as written) becomes `;`.
fn native_separators(formula: &str) -> String {
    let mut out = String::with_capacity(formula.len());
    let mut quote = None;
    let mut braces = 0usize;
    for c in formula.chars() {
        match (quote, c) {
            (Some(open), _) if c == open => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'') => quote = Some(c),
            (None, '{') => braces += 1,
            (None, '}') => braces = braces.saturating_sub(1),
            (None, ',') if braces == 0 => {
                out.push(';');
                continue;
            }
            _ => {}
        }
        out.push(c);
    }
    out
}

/// One edit, checked.
#[derive(Debug, Clone, PartialEq)]
enum Edit {
    Write { at: (u32, u32), rows: Vec<Vec<CellInput>> },
    Clear(Area),
    Bold(Area, bool),
}

impl Edit {
    fn area(&self) -> Area {
        match self {
            Edit::Write { at, rows } => {
                let width = rows.iter().map(Vec::len).max().unwrap_or(1).max(1) as u32;
                let height = rows.len().max(1) as u32;
                Area { left: at.0, top: at.1, right: (at.0 + width - 1).min(LAST_COLUMN), bottom: (at.1 + height - 1).min(LAST_ROW) }
            }
            Edit::Clear(area) | Edit::Bold(area, _) => *area,
        }
    }

    /// How it reads on the card.
    fn shown(&self) -> String {
        match self {
            Edit::Write { rows, .. } => {
                let cells = rows.iter().flatten().filter(|cell| **cell != CellInput::Keep).count();
                let first = rows.iter().flatten().find_map(|cell| match cell {
                    CellInput::Type(text) => Some(text.strip_prefix('\'').unwrap_or(text).chars().take(40).collect::<String>()),
                    _ => None,
                });
                format!("{} に {cells} セル{}", self.area().name(), first.map(|first| format!(" (「{first}」…)")).unwrap_or_default())
            }
            Edit::Clear(area) => format!("{} を空にする", area.name()),
            Edit::Bold(area, true) => format!("{} を太字にする", area.name()),
            Edit::Bold(area, false) => format!("{} の太字を外す", area.name()),
        }
    }
}

/// How many cells a card lists, and how much of each value.
const MAX_SHOWN_CELLS: usize = 200;
const MAX_SHOWN_VALUE_CHARS: usize = 200;

/// The edits as the card says them: each range, and under a range that is
/// typed into, every cell with what goes into it (the rest of a long list as a
/// count).
fn edits_shown(edits: &[Edit]) -> Vec<String> {
    let mut lines = Vec::new();
    let (mut shown, mut left_out) = (0usize, 0usize);
    for edit in edits {
        let Edit::Write { at, rows } = edit else {
            lines.push(edit.shown());
            continue;
        };
        let cells = rows.iter().flatten().filter(|cell| **cell != CellInput::Keep).count();
        lines.push(format!("{} に {cells} セル", edit.area().name()));
        for (down, row) in rows.iter().enumerate() {
            for (across, cell) in row.iter().enumerate() {
                let value = match cell {
                    CellInput::Keep => continue,
                    CellInput::Clear => "(空にする)".to_string(),
                    CellInput::Type(text) => trim_text(text.strip_prefix('\'').unwrap_or(text), MAX_SHOWN_VALUE_CHARS),
                };
                if shown == MAX_SHOWN_CELLS {
                    left_out += 1;
                    continue;
                }
                shown += 1;
                lines.push(format!("  {}{} ← {value}", column_name(at.0 + across as u32), at.1 as usize + down + 1));
            }
        }
    }
    if left_out > 0 {
        lines.push(format!("(ほかに {left_out} セル)"));
    }
    lines
}

/// The SHA-256 of the stored file: what a card pins of it. None when the
/// stored file cannot be read.
async fn stored_sha256(state: &ServerChat, inode: &Inode) -> Option<String> {
    let (files, uuid) = (state.app.files.clone(), inode.file_uuid.clone());
    tokio::task::spawn_blocking(move || {
        use sha2::{Digest, Sha256};
        use std::io::Read;
        let readable = files.read_uuid(&uuid).ok()?;
        let mut file = std::fs::File::open(readable.path()).ok()?;
        let mut hasher = Sha256::new();
        let mut buffer = vec![0u8; 256 * 1024];
        loop {
            match file.read(&mut buffer).ok()? {
                0 => return Some(hex::encode(hasher.finalize())),
                read => hasher.update(&buffer[..read]),
            }
        }
    })
    .await
    .ok()
    .flatten()
}

/// The errors a formula shows, and what each means: the dev model wrote
/// `=ROUND(E2*1.1, 0)` into E2 again and again on "an error such as #NAME?"
/// (12-05). Another `Err:` is told as an error with no meaning.
const FORMULA_ERRORS: &[(&str, &str)] = &[
    ("Err:522", "循環参照 (式が自分のセルを、直にか回り回って指している)"),
    ("Err:509", "演算子が足りない"),
    ("Err:508", "かっこの対が合わない"),
    ("#NAME?", "関数か名前が無い (綴りを確かめる)"),
    ("#REF!", "指しているセルが無い"),
    ("#VALUE!", "値の種類が合わない (文字を計算に使ったなど)"),
    ("#DIV/0!", "0 で割っている"),
    ("#N/A", "探した値が無い"),
];

/// What a call refused before it typed anything says after why.
const NOTHING_CHANGED: &str = "この呼び出しでは何も直していません (どの直しも行っていません)。形は {\"cells\": [{\"at\": \"E1\", \"values\": [[…]]}], \"bold\": [\"E1\"], \"clear\": [\"F1:F9\"]} です。";

/// The edits a call asks for, checked, and how many cells they type: the
/// ranges to clear, then the cells to write, then the ranges to make bold or
/// not.
fn edits_of(arguments: &Value) -> Result<(Vec<Edit>, usize), String> {
    let list = |key: &str| arguments.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
    let (cleared, written, bold, not_bold) = (list("clear"), list("cells"), list("bold"), list("not_bold"));
    if cleared.len() + written.len() + bold.len() + not_bold.len() > MAX_EDITS {
        return Err(format!("直しは 1 回に {MAX_EDITS} 個までです。分けて呼んでください。"));
    }
    let areas = |key: &str, items: &[Value]| {
        items
            .iter()
            .enumerate()
            .map(|(index, item)| item.as_str().and_then(Area::parse).ok_or_else(|| format!("{key}[{index}]: 範囲 (A1:D1・E1 など) の文字列を渡してください")))
            .collect::<Result<Vec<_>, _>>()
    };
    let mut edits = areas("clear", &cleared)?.into_iter().map(Edit::Clear).collect::<Vec<_>>();
    let mut cells = 0usize;
    for (index, write) in written.iter().enumerate() {
        let numbered = |words: String| format!("cells[{index}]: {words}");
        let at = write.get("at").and_then(Value::as_str).and_then(parse_cell).ok_or_else(|| numbered("at に書き始めのセル (B2 など) を渡してください".to_string()))?;
        let rows = write.get("values").and_then(Value::as_array).ok_or_else(|| numbered("values は行の配列です".to_string()))?;
        let mut typed = Vec::new();
        for row in rows {
            let row = match row {
                Value::Array(row) => row.iter().map(cell_input).collect::<Result<Vec<_>, _>>().map_err(numbered)?,
                // One row of one cell, written as the cell.
                other => vec![cell_input(other).map_err(numbered)?],
            };
            cells += row.len();
            typed.push(row);
        }
        if typed.is_empty() {
            return Err(numbered("values が空です".to_string()));
        }
        let width = typed.iter().map(Vec::len).max().unwrap_or(1).max(1) as u32;
        if at.0 + width - 1 > LAST_COLUMN || at.1 + typed.len() as u32 - 1 > LAST_ROW {
            return Err(numbered("シートの端を越えます".to_string()));
        }
        edits.push(Edit::Write { at, rows: typed });
    }
    edits.extend(areas("bold", &bold)?.into_iter().map(|area| Edit::Bold(area, true)));
    edits.extend(areas("not_bold", &not_bold)?.into_iter().map(|area| Edit::Bold(area, false)));
    if cells > MAX_CELLS {
        return Err(format!("1 回に書けるのは {MAX_CELLS} セルまでです。分けて呼んでください。"));
    }
    Ok((edits, cells))
}

fn added_sheets_of(arguments: &Value) -> Vec<String> {
    arguments
        .get("add_sheets")
        .and_then(Value::as_array)
        .map(|names| names.iter().filter_map(Value::as_str).map(str::trim).filter(|name| !name.is_empty()).map(str::to_string).collect())
        .unwrap_or_default()
}

/// The spreadsheet a call names.
enum SheetFile {
    /// A file of the user's tree: read and changed where it is.
    Stored { path: String, inode: Arc<Inode> },
    /// A file of the conversation: read as it is, never changed.
    Chat { reference: String, name: String, path: PathBuf },
}

/// The conversation a call runs in: where a `chat:<id>` is found, and the
/// line a new file of the conversation goes in by. None of either outside a
/// conversation's turn.
pub(super) struct SheetConversation<'a> {
    pub(super) session: Option<&'a str>,
    pub(super) line: Option<&'a super::turns::engine::ChatLine>,
}

fn is_sheet(name: &str) -> bool {
    let extension = name.rsplit_once('.').map(|(_, extension)| extension.to_ascii_lowercase()).unwrap_or_default();
    SHEET_EXTENSIONS.contains(&extension.as_str())
}

fn not_a_sheet(named: &str) -> String {
    format!("{named} は表計算のファイルではありません ({} だけを開けます)。", SHEET_EXTENSIONS.join("・"))
}

/// The spreadsheet at the call's `path` (a path of the tree, or `chat:<id>`),
/// as `uid` sees it.
async fn sheet_file(state: &ServerChat, uid: u32, conversation: &SheetConversation<'_>, arguments: &Value) -> Result<SheetFile, String> {
    let path = arguments.get("path").and_then(Value::as_str).map(str::trim).filter(|path| !path.is_empty()).ok_or("path に表計算のファイルの path か chat:<id> を渡してください。")?;
    if let Some(id) = reference_id(path) {
        let (name, path) = chat_sheet(state, uid, conversation, id).await?;
        let reference = super::chat_files::reference(id);
        if !is_sheet(&name) {
            return Err(not_a_sheet(&format!("{reference} ({name})")));
        }
        return Ok(SheetFile::Chat { reference, name, path });
    }
    let path = normalize_virtual_path(path);
    let inode = lookup_path(state, &path, uid).map_err(|missing| format!("{missing}"))?;
    if inode.kind != FileKind::File {
        return Err(format!("{path} はファイルではありません。"));
    }
    if !is_sheet(&inode.name) {
        return Err(not_a_sheet(&path));
    }
    Ok(SheetFile::Stored { path, inode })
}

/// The name and the bytes' place of the conversation's file `id`: one the
/// conversation keeps (`chat_files::resolve`), or one a tool made in this turn,
/// which is in the engine's store until the turn ends and the conversation
/// takes it in (an edit's file, read or edited again in the same turn).
async fn chat_sheet(state: &ServerChat, uid: u32, conversation: &SheetConversation<'_>, id: &str) -> Result<(String, PathBuf), String> {
    match super::chat_files::resolve(state, uid, conversation.session, id) {
        Ok(file) => Ok((file.name, file.path)),
        Err(missing) => match conversation.line {
            Some(line) => match line.file_path(id).await {
                Ok((record, path)) => Ok((record.name, path)),
                Err(_) => Err(missing.message),
            },
            None => Err(missing.message),
        },
    }
}

/// The sheet a call names, from the ones the document has: the first one when
/// it names none.
fn sheet_named(view: &OfficeView, asked: Option<&str>) -> Result<crate::services::office_socket::SheetStatus, String> {
    let sheets = &view.status.sheets;
    let found = match asked.map(str::trim).filter(|name| !name.is_empty()) {
        Some(name) => sheets.iter().find(|sheet| sheet.name == name),
        None => sheets.first(),
    };
    found.cloned().ok_or_else(|| format!("そのシートはありません。シート: {}", sheets.iter().map(|sheet| format!("「{}」", sheet.name)).collect::<Vec<_>>().join("・")))
}

fn office_failed(error: OfficeError) -> HostToolOutcome {
    HostToolOutcome::failed(format!("Office で開けませんでした: {error}"), true)
}

/// A range's values and formulas, read in `view`: rows of cells, each the
/// value and the formula when the cell holds one.
async fn read_area(view: &mut OfficeView, sheet: &str, area: Area) -> Result<Vec<Vec<(String, Option<String>)>>, OfficeError> {
    let target = json!({"ToPoint": {"type": "string", "value": on_sheet(sheet, &area.name())}});
    view.uno(".uno:GoToCell", &target).await?;
    let values = cells_of_text(&view.selected_text().await?);
    view.uno(".uno:ToggleFormula", &json!({})).await?;
    let formulas = view.selected_text().await.map(|text| cells_of_text(&text));
    // The view's formula view is put back whatever came of the read.
    view.uno(".uno:ToggleFormula", &json!({})).await?;
    let formulas = formulas?;
    Ok(values
        .into_iter()
        .enumerate()
        .map(|(r, row)| {
            row.into_iter()
                .enumerate()
                .map(|(c, value)| {
                    let formula = formulas.get(r).and_then(|row| row.get(c)).filter(|text| text.starts_with('=')).cloned();
                    (value, formula)
                })
                .collect()
        })
        .collect())
}

/// A range read, as the model is told it: a header of the columns' letters,
/// then each row after its number, cells between tabs, a formula as
/// `=formula → value`. Empty rows at the end are left out.
fn shown_area(sheet: &str, area: Area, rows: &[Vec<(String, Option<String>)>]) -> String {
    let mut out = format!("シート「{sheet}」{} (行の頭は行番号、セルはタブで区切る、式は =式 → 値)\n", area.name());
    let width = (area.right - area.left + 1) as usize;
    let used = rows.iter().map(|row| row.iter().rposition(|(value, formula)| !value.is_empty() || formula.is_some()).map_or(0, |last| last + 1)).max().unwrap_or(0).min(width);
    if used == 0 {
        out.push_str("(空)");
        return out;
    }
    out.push('\t');
    out.push_str(&(0..used).map(|c| column_name(area.left + c as u32)).collect::<Vec<_>>().join("\t"));
    let last_row = rows.iter().rposition(|row| row.iter().any(|(value, formula)| !value.is_empty() || formula.is_some())).map_or(0, |last| last + 1);
    for (r, row) in rows.iter().take(last_row).enumerate() {
        out.push('\n');
        out.push_str(&(area.top + 1 + r as u32).to_string());
        for c in 0..used {
            out.push('\t');
            match row.get(c) {
                Some((value, Some(formula))) => out.push_str(&format!("{formula} → {value}")),
                Some((value, None)) => out.push_str(value),
                None => {}
            }
        }
    }
    out
}

fn sheets_line(view: &OfficeView) -> String {
    view.status
        .sheets
        .iter()
        .map(|sheet| {
            let filled = Area { left: 0, top: 0, right: sheet.last_column, bottom: sheet.last_row };
            format!("「{}」({})", sheet.name, filled.name())
        })
        .collect::<Vec<_>>()
        .join("・")
}

/// A call of one of the tools, for `uid`: a card first for an edit of a file
/// of the tree.
pub(super) async fn run_sheet_tool(state: &ServerChat, uid: u32, conversation: SheetConversation<'_>, tool: SheetTool, call: &HostToolCall) -> HostToolOutcome {
    if !tool.offered(state) {
        return HostToolOutcome::failed(format!("{} は使えません (管理者が無効にしているか、Office がありません)", tool.name()), false);
    }
    let file = match sheet_file(state, uid, &conversation, &call.arguments).await {
        Ok(found) => found,
        Err(words) => return HostToolOutcome::failed(words, true),
    };
    if tool == SheetTool::Read {
        let read = async {
            match &file {
                SheetFile::Stored { path, inode } => read(state, uid, ViewOf::File(inode.file_uuid.clone()), path, &call.arguments).await,
                SheetFile::Chat { reference, name, path } => {
                    // Held until the view has closed.
                    let document = state.chat.office_documents.reading(uid, name, path);
                    read(state, uid, ViewOf::Own(document.id.clone()), reference, &call.arguments).await
                }
            }
        };
        return match tokio::time::timeout(CALL_TIMEOUT, read).await {
            Ok(outcome) => outcome,
            Err(_) => HostToolOutcome::failed("Office の答えが遅く、読み終えられませんでした。", true),
        };
    }
    let (edits, cells) = match edits_of(&call.arguments) {
        Ok(edits) => edits,
        // The model read a refused call as half done and said so (dev, 12-05): it is told
        // nothing was changed, and the shapes an edit takes.
        Err(words) => return HostToolOutcome::failed(format!("{words}。{NOTHING_CHANGED}"), true),
    };
    let added = added_sheets_of(&call.arguments);
    if edits.is_empty() && added.is_empty() {
        return HostToolOutcome::failed("cells・clear・bold・not_bold・add_sheets のどれかに、直すことを渡してください。", true);
    }
    let (path, inode) = match file {
        SheetFile::Stored { path, inode } => (path, inode),
        // Nothing of the tree changes: no card, whichever phase asks.
        SheetFile::Chat { reference, name, path } => {
            let Some(line) = conversation.line else {
                return HostToolOutcome::failed("会話のファイルは、会話のターンの中でだけ直せます。", false);
            };
            return match tokio::time::timeout(CALL_TIMEOUT, edit_chat(state, uid, line, &reference, &name, &path, &call.arguments, &edits, &added)).await {
                Ok(outcome) => outcome,
                Err(_) => HostToolOutcome::failed(format!("Office の答えが遅く、直し終えられませんでした。新しいファイルは作っていません ({reference} はそのままです)。"), true),
            };
        }
    };
    // A view of a file the user may only read takes no typing: said before the card.
    if !check_writable(&state.app, &inode, uid) {
        return HostToolOutcome::failed(format!("{path} に書き込む権限がありません。"), true);
    }
    if !(call.phase == HostPhase::Execute && call.operation_ref.is_some()) {
        let sheet = call.arguments.get("sheet").and_then(Value::as_str).map(|sheet| format!("シート「{sheet}」の")).unwrap_or_default();
        let mut detail = added.iter().map(|name| format!("シート「{name}」を足す")).collect::<Vec<_>>();
        detail.extend(edits_shown(&edits));
        let sha256 = stored_sha256(state, &inode).await;
        if let Some(sha256) = &sha256 {
            detail.push(format!("元のファイルの SHA-256: {sha256}"));
        }
        let summary = format!("「{}」の{sheet}セルを直します ({cells} セル)", inode.name);
        let mut pending = app_operation(tool.name(), call, (path.clone(), inode.name.clone()), &summary, detail.join("\n"), "", vec![path.clone()]);
        if let (Some(object), Some(sha256)) = (pending.as_object_mut(), sha256) {
            object.insert("expected_sha256".to_string(), Value::String(sha256));
        }
        return app_card_of(tool.name(), call, &summary, pending);
    }
    // One edit of a file at a time: two calls typing into one document would mix their cells.
    let _held = state.chat.sheet_edits.lock(inode.file_uuid.clone()).await;
    // The cells the card names are those of the file it was made of: one saved since may hold others there.
    let pinned = call.operation_ref.as_deref().and_then(|reference| serde_json::from_str::<Value>(reference).ok());
    let pinned = pinned.as_ref().and_then(|pinned| field_str(pinned, "expected_sha256")).map(str::to_string);
    if pinned != stored_sha256(state, &inode).await {
        return HostToolOutcome::failed(format!("確認待ちの間に {path} が保存し直されました。何も直していません。sheet_read で今の中身を読んで、直しを作り直してください。"), true);
    }
    match tokio::time::timeout(CALL_TIMEOUT, edit(state, uid, &path, &inode, &call.arguments, &edits, &added)).await {
        Ok(outcome) => outcome,
        Err(_) => HostToolOutcome::failed("Office の答えが遅く、直し終えられませんでした。どこまで入ったかは sheet_read で確かめてください。", true),
    }
}

async fn open(state: &ServerChat, uid: u32, of: ViewOf) -> Result<OfficeView, HostToolOutcome> {
    let Some(office) = state.chat.office.get().cloned() else {
        return Err(HostToolOutcome::failed("Office がありません。", false));
    };
    let view = office.open_view(uid, of, "en-US").await.map_err(office_failed)?;
    if view.status.kind != "spreadsheet" {
        view.close().await;
        return Err(HostToolOutcome::failed("Office はこのファイルを表計算として開きませんでした。", true));
    }
    Ok(view)
}

/// `named`: how the answer names the file (its path, or `chat:<id>`).
async fn read(state: &ServerChat, uid: u32, of: ViewOf, named: &str, arguments: &Value) -> HostToolOutcome {
    let mut view = match open(state, uid, of).await {
        Ok(view) => view,
        Err(failed) => return failed,
    };
    let outcome = read_in(&mut view, named, arguments).await;
    view.close().await;
    outcome
}

async fn read_in(view: &mut OfficeView, path: &str, arguments: &Value) -> HostToolOutcome {
    let sheet = match sheet_named(view, arguments.get("sheet").and_then(Value::as_str)) {
        Ok(sheet) => sheet,
        Err(words) => return HostToolOutcome::failed(words, true),
    };
    let filled = Area { left: 0, top: 0, right: sheet.last_column, bottom: sheet.last_row };
    let (area, cut) = match arguments.get("range").and_then(Value::as_str) {
        Some(range) => match Area::parse(range) {
            Some(area) if area.cells() <= MAX_READ_CELLS => (area, false),
            Some(_) => return HostToolOutcome::failed(format!("1 回に読めるのは {MAX_READ_CELLS} セルまでです。範囲を狭めてください。"), true),
            None => return HostToolOutcome::failed("range は A1:F40 のように渡してください。", true),
        },
        None => {
            let area = Area { right: filled.right.min(DEFAULT_COLUMNS - 1), bottom: filled.bottom.min(DEFAULT_ROWS - 1), ..filled };
            (area, area != filled)
        }
    };
    match read_area(view, &sheet.name, area).await {
        Ok(rows) => {
            let mut out = format!("{path} のシート: {}\n", sheets_line(view));
            out.push_str(&shown_area(&sheet.name, area, &rows));
            if cut {
                out.push_str(&format!("\n(値のある範囲は {}。続きは range で読んでください)", filled.name()));
            }
            HostToolOutcome::done(out)
        }
        Err(error) => office_failed(error),
    }
}

/// Waits until the stored file is no longer the one at `before` (its mtime):
/// the office server's PutFile has landed.
async fn stored_after(state: &ServerChat, inode: &Inode, before: std::time::SystemTime) -> bool {
    let deadline = Instant::now() + STORED_TIMEOUT;
    while Instant::now() < deadline {
        if let Ok(Some(now)) = state.app.metadata.get_inode_by_uuid(&inode.file_uuid) {
            if now.mtime != before {
                return true;
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    false
}

/// Saves what the view's document has unsaved, and waits for the stored file.
async fn save_and_wait(state: &ServerChat, view: &mut OfficeView, inode: &Inode) -> Result<bool, OfficeError> {
    let before = state.app.metadata.get_inode_by_uuid(&inode.file_uuid).ok().flatten().map(|now| now.mtime).unwrap_or(inode.mtime);
    match view.save().await? {
        Saved::Unmodified => Ok(true),
        Saved::Written => Ok(stored_after(state, inode, before).await),
    }
}

async fn edit(state: &ServerChat, uid: u32, path: &str, inode: &Inode, arguments: &Value, edits: &[Edit], added: &[String]) -> HostToolOutcome {
    let mut view = match open(state, uid, ViewOf::File(inode.file_uuid.clone())).await {
        Ok(view) => view,
        Err(failed) => return failed,
    };
    let outcome = edit_in(state, &mut view, path, inode, arguments, edits, added).await;
    view.close().await;
    outcome
}

async fn edit_in(state: &ServerChat, view: &mut OfficeView, path: &str, inode: &Inode, arguments: &Value, edits: &[Edit], added: &[String]) -> HostToolOutcome {
    if view.status.readonly {
        return HostToolOutcome::failed(format!("Office は {path} を読み取り専用で開きました。書き込めません。"), true);
    }
    // What the user typed and had not saved goes into the file first, so the copy kept is the document as it is.
    match save_and_wait(state, view, inode).await {
        Ok(true) => {}
        Ok(false) => return HostToolOutcome::failed("直す前の保存が終わったことを確かめられませんでした。何も直していません。", true),
        Err(error) => return office_failed(error),
    }
    let stored = state.app.metadata.get_inode_by_uuid(&inode.file_uuid).ok().flatten().unwrap_or_else(|| Arc::new(inode.clone()));
    let backup = match super::safety::backup_inode_file(state, &stored, path, "sheet_edit") {
        Ok(backup) => backup,
        Err(words) => return HostToolOutcome::failed(words, true),
    };
    match typed(view, arguments, edits, added).await {
        Ok(report) => {
            let saved = match save_and_wait(state, view, inode).await {
                Ok(true) => "保存しました。",
                Ok(false) => "保存を頼みましたが、ファイルが新しくなったことを確かめられませんでした。",
                Err(_) => "保存できませんでした (Office が開いているあいだは、Office が後で保存します)。",
            };
            let mut out = format!("{path} を直しました。{saved}");
            if backup.is_none() {
                out.push_str(" (直す前の写しは残せませんでした)");
            }
            out.push_str(&report);
            HostToolOutcome::done(out)
        }
        Err(Untyped::Refused(words)) => HostToolOutcome::failed(words, true),
        Err(Untyped::Cut(error)) => HostToolOutcome::failed(format!("直している途中で Office との間が切れました ({error})。どこまで入ったかは sheet_read で確かめてください。"), true),
    }
}

/// Why an edit's typing did not end.
enum Untyped {
    /// The call asked for what the document cannot take (a sheet it has not).
    Refused(String),
    /// The office server's line broke off.
    Cut(OfficeError),
}

/// Types the edits into `view` and reads back what they wrote: what the answer
/// says after its first line (the formulas' errors and what they mean, the
/// formatting done, each written range as it reads now).
async fn typed(view: &mut OfficeView, arguments: &Value, edits: &[Edit], added: &[String]) -> Result<String, Untyped> {
    let sheet = match apply(view, arguments, edits, added).await {
        Ok(Ok(sheet)) => sheet,
        Ok(Err(words)) => return Err(Untyped::Refused(words)),
        Err(error) => return Err(Untyped::Cut(error)),
    };
    let mut report = Vec::new();
    for edit in edits.iter().filter(|edit| matches!(edit, Edit::Write { .. })) {
        match read_area(view, &sheet, edit.area()).await {
            Ok(rows) => report.push(shown_area(&sheet, edit.area(), &rows)),
            Err(error) => report.push(format!("{} を読み返せませんでした: {error}", edit.area().name())),
        }
    }
    let mut seen = FORMULA_ERRORS.iter().filter(|(mark, _)| report.iter().any(|text| text.contains(mark))).map(|(mark, means)| format!("{mark} は{means}")).collect::<Vec<_>>();
    if seen.is_empty() && report.iter().any(|text| text.contains("Err:")) {
        seen.push("Err: で始まる値は式の誤り".to_string());
    }
    let mut out = String::new();
    if !seen.is_empty() {
        out.push_str(&format!("\n式の誤りが出ているセルがあります。直してください ({})。", seen.join("。")));
    }
    let formatted = edits.iter().filter(|edit| !matches!(edit, Edit::Write { .. })).map(Edit::shown).collect::<Vec<_>>();
    if !formatted.is_empty() {
        out.push_str(&format!("\n行ったこと: {}", formatted.join("・")));
    }
    for text in report {
        out.push_str("\n\n");
        out.push_str(&text);
    }
    Ok(out)
}

/// An edit of the conversation's file `reference`: typed into a working copy
/// of it (`source`), saved, and the copy handed to the conversation as a new
/// file named `name`. The file `reference` names is not touched.
#[allow(clippy::too_many_arguments)]
async fn edit_chat(state: &ServerChat, uid: u32, line: &super::turns::engine::ChatLine, reference: &str, name: &str, source: &std::path::Path, arguments: &Value, edits: &[Edit], added: &[String]) -> HostToolOutcome {
    let kept = format!("新しいファイルは作っていません ({reference} はそのままです)。");
    // Held until the new file has been taken in: let go, the copy goes.
    let copy = match state.chat.office_documents.working_copy(uid, name, source).await {
        Ok(copy) => copy,
        Err(error) => return HostToolOutcome::failed(format!("直すための写しを作れませんでした ({error})。{kept}"), true),
    };
    let mut view = match open(state, uid, ViewOf::Own(copy.id.clone())).await {
        Ok(view) => view,
        Err(failed) => return failed,
    };
    let done = typed_into_copy(&mut view, &copy.document, arguments, edits, added, &kept).await;
    view.close().await;
    let (report, changed) = match done {
        Ok(done) => done,
        Err(failed) => return failed,
    };
    if !changed {
        return HostToolOutcome::done(format!("直しても中身が変わらなかったので、新しいファイルは作っていません ({reference} のままです)。{report}"));
    }
    let made = match line.upload_file_path(name, &copy.document.path()).await {
        Ok(made) => made,
        Err(error) => return HostToolOutcome::failed(format!("直したファイルを会話に入れられませんでした ({error})。{reference} はそのままです。"), true),
    };
    let new_reference = super::chat_files::reference(&made.id);
    let content = format!(
        "{reference} は会話のファイルなので書き換えず、直したものを新しい会話のファイル {new_reference} ({name}) にしました。続けて読む・直すときは {new_reference} を渡してください。{report}"
    );
    HostToolOutcome::Done { content, summary: None, sources: Vec::new(), images: Vec::new(), data: None, files: vec![made.id] }
}

/// The edits typed into the working copy's view and saved: the report, and
/// whether the copy changed (a save landed).
async fn typed_into_copy(view: &mut OfficeView, copy: &crate::services::office_documents::OwnDocument, arguments: &Value, edits: &[Edit], added: &[String], kept: &str) -> Result<(String, bool), HostToolOutcome> {
    if view.status.readonly {
        return Err(HostToolOutcome::failed(format!("Office が直すための写しを読み取り専用で開きました。{kept}"), true));
    }
    let report = match typed(view, arguments, edits, added).await {
        Ok(report) => report,
        Err(Untyped::Refused(words)) => return Err(HostToolOutcome::failed(format!("{words} {kept}"), true)),
        Err(Untyped::Cut(error)) => return Err(HostToolOutcome::failed(format!("直している途中で Office との間が切れました ({error})。{kept}"), true)),
    };
    let before = copy.saves();
    match view.save().await {
        Ok(Saved::Unmodified) => Ok((report, false)),
        Ok(Saved::Written) => {
            let deadline = Instant::now() + STORED_TIMEOUT;
            while copy.saves() == before {
                if Instant::now() >= deadline {
                    return Err(HostToolOutcome::failed(format!("直した写しの保存が終わったことを確かめられませんでした。{kept}"), true));
                }
                tokio::time::sleep(Duration::from_millis(150)).await;
            }
            Ok((report, true))
        }
        Err(error) => Err(HostToolOutcome::failed(format!("直した写しを保存できませんでした ({error})。{kept}"), true)),
    }
}

/// Types the edits into the view: the sheets to add first, then each edit in
/// order. The sheet they went into, or what was wrong with the call.
async fn apply(view: &mut OfficeView, arguments: &Value, edits: &[Edit], added: &[String]) -> Result<Result<String, String>, OfficeError> {
    for name in added {
        if view.status.sheets.iter().any(|sheet| &sheet.name == name) {
            continue;
        }
        let index = view.status.sheets.len() as i64 + 1;
        view.uno(".uno:Insert", &json!({"Name": {"type": "string", "value": name}, "Index": {"type": "long", "value": index}})).await?;
        view.refresh_status().await?;
        if !view.status.sheets.iter().any(|sheet| &sheet.name == name) {
            return Ok(Err(format!("シート「{name}」を足せませんでした (名前に使えない文字があるかもしれません)。")));
        }
    }
    let sheet = match sheet_named(view, arguments.get("sheet").and_then(Value::as_str)) {
        Ok(sheet) => sheet.name,
        Err(words) => return Ok(Err(words)),
    };
    let go = |area: String| json!({"ToPoint": {"type": "string", "value": on_sheet(&sheet, &area)}});
    for edit in edits {
        match edit {
            Edit::Write { at, rows } => {
                for (r, row) in rows.iter().enumerate() {
                    for (c, cell) in row.iter().enumerate() {
                        let name = format!("{}{}", column_name(at.0 + c as u32), at.1 + r as u32 + 1);
                        match cell {
                            CellInput::Keep => {}
                            CellInput::Clear => {
                                view.uno(".uno:GoToCell", &go(name)).await?;
                                view.uno(".uno:ClearContents", &json!({})).await?;
                            }
                            CellInput::Type(text) => {
                                view.uno(".uno:GoToCell", &go(name)).await?;
                                view.uno(".uno:EnterString", &json!({"StringName": {"type": "string", "value": text}})).await?;
                            }
                        }
                    }
                }
            }
            Edit::Clear(area) => {
                view.uno(".uno:GoToCell", &go(area.name())).await?;
                view.uno(".uno:ClearContents", &json!({})).await?;
            }
            Edit::Bold(area, bold) => {
                view.uno(".uno:GoToCell", &go(area.name())).await?;
                view.uno(".uno:Bold", &json!({"Bold": {"type": "boolean", "value": bold}})).await?;
            }
        }
    }
    Ok(Ok(sheet))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cells_and_ranges_are_read_and_named_as_the_sheet_names_them() {
        assert_eq!(column_name(0), "A");
        assert_eq!(column_name(25), "Z");
        assert_eq!(column_name(26), "AA");
        assert_eq!(column_name(LAST_COLUMN), "XFD");
        assert_eq!(parse_cell("b12"), Some((1, 11)));
        assert_eq!(parse_cell("$AA$1"), Some((26, 0)));
        assert_eq!(parse_cell("XFE1"), None);
        assert_eq!(parse_cell("A0"), None);
        assert_eq!(parse_cell("12"), None);
        assert_eq!(Area::parse("D5:B2").map(Area::name), Some("B2:D5".to_string()));
        assert_eq!(Area::parse("C3").map(Area::cells), Some(1));
        assert_eq!(on_sheet("It's 2026", "A1:B2"), "$'It''s 2026'.A1:B2");
    }

    /// What the office server would read as a number or a date stays text
    /// unless the model says otherwise (checked on dev 2026-12-05: `00123`
    /// typed is 123, `1-2` is January 2, `'00123` is 00123).
    #[test]
    fn a_value_says_what_it_is() {
        assert_eq!(cell_input(&json!("00123")), Ok(CellInput::Type("'00123".into())));
        assert_eq!(cell_input(&json!("=SUM(A1:A3)")), Ok(CellInput::Type("=SUM(A1:A3)".into())));
        assert_eq!(cell_input(&json!(1.5)), Ok(CellInput::Type("1.5".into())));
        assert_eq!(cell_input(&json!(true)), Ok(CellInput::Type("TRUE".into())));
        assert_eq!(cell_input(&json!({"typed": "2026-12-05"})), Ok(CellInput::Type("2026-12-05".into())));
        assert_eq!(cell_input(&json!("")), Ok(CellInput::Clear));
        assert_eq!(cell_input(&Value::Null), Ok(CellInput::Keep));
        assert!(cell_input(&json!({"typed": "x", "other": 1})).is_err());
    }

    #[test]
    fn a_formula_is_typed_with_semicolons_between_its_arguments() {
        assert_eq!(native_separators("=ROUND(D2*1.1, 0)"), "=ROUND(D2*1.1; 0)");
        assert_eq!(native_separators(r#"=IF(A1="a,b",1;2)"#), r#"=IF(A1="a,b";1;2)"#);
        assert_eq!(native_separators("=SUM($'x,y'.A1,{1,2})"), "=SUM($'x,y'.A1;{1,2})");
    }

    #[test]
    fn edits_are_checked_before_anything_is_typed() {
        let (edits, cells) = edits_of(&json!({"cells": [{"at": "B2", "values": [["a", 1], ["=B2"]]}], "bold": ["A1:D1"], "clear": ["F1:F9"]})).unwrap();
        assert_eq!(cells, 3);
        assert_eq!(edits[0], Edit::Clear(Area::parse("F1:F9").unwrap()), "cleared first");
        assert_eq!(edits[1].area().name(), "B2:C3");
        assert_eq!(edits[2], Edit::Bold(Area::parse("A1:D1").unwrap(), true), "bold after the writing");
        assert!(edits_of(&json!({"cells": [{"values": [["a"]]}]})).is_err(), "no cell to start at");
        assert!(edits_of(&json!({"bold": [true]})).is_err(), "a range is a string");
        assert!(edits_of(&json!({"cells": [{"at": "XFD1", "values": [["a", "b"]]}]})).is_err(), "past the sheet's edge");
    }

    /// A `chat:<id>` names a spreadsheet of the conversation: one it keeps, or
    /// one a tool made in this turn, which only the turn's line has yet (an
    /// edit's new file, read or edited again in the same turn)
    /// (sheet-tools-chat-files-2026-12-11.md).
    #[tokio::test]
    async fn a_file_of_the_conversation_is_a_spreadsheet_by_its_id() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        let (turn, sent, made) = super::super::chat_files::test_conversation(&state, 1000, ("売上.xlsx", xlsx, b"PK"), ("chart.png", "image/png", b"png")).await;
        let none = SheetConversation { session: Some(&turn.session_id), line: None };
        let found = sheet_file(&state, 1000, &none, &json!({"path": format!("chat:{sent}")})).await;
        assert!(matches!(&found, Ok(SheetFile::Chat { reference, name, .. }) if *reference == format!("chat:{sent}") && name == "売上.xlsx"), "kept");
        let picture = sheet_file(&state, 1000, &none, &json!({"path": format!("chat:{made}")})).await.err().unwrap();
        assert!(picture.contains("表計算のファイルではありません"), "{picture}");
        let elsewhere = SheetConversation { session: None, line: None };
        assert!(sheet_file(&state, 1000, &elsewhere, &json!({"path": format!("chat:{sent}")})).await.is_err(), "outside its conversation");

        super::super::scripted_line::install(&state, 1000);
        let line = super::super::chat_line::chat_line(&state, 1000, &turn.session_id).unwrap();
        let this_turn = line.upload_file("税込.xlsx", b"PK2".as_slice()).await.unwrap();
        assert!(sheet_file(&state, 1000, &none, &json!({"path": format!("chat:{}", this_turn.id)})).await.is_err(), "not kept yet");
        let with_line = SheetConversation { session: Some(&turn.session_id), line: Some(&line) };
        let found = sheet_file(&state, 1000, &with_line, &json!({"path": format!("chat:{}", this_turn.id)})).await;
        assert!(matches!(&found, Ok(SheetFile::Chat { name, path, .. }) if name == "税込.xlsx" && std::fs::read(path).unwrap() == b"PK2"), "made in this turn");
        let _ = std::fs::remove_dir_all(pool);
    }

    /// An office that counts the views asked of it and opens none.
    struct CountingOffice(std::sync::atomic::AtomicUsize);

    impl OfficeDocuments for CountingOffice {
        fn open_view(&self, _uid: u32, _of: ViewOf, _lang: &str) -> futures::future::BoxFuture<'static, Result<OfficeView, OfficeError>> {
            self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Box::pin(async { Err(OfficeError::Unreachable("test".into())) })
        }
    }

    /// claude-sheet-collabora-remaining-2026-12-05.md 段 0 (code-leftovers-2026-12-20.md L15): an
    /// edit of a spreadsheet the user may only read is refused before the card, on the card's
    /// click too, and no view of the office is opened (nothing is typed into the document).
    /// The file the user may write gets its card.
    #[tokio::test]
    async fn an_edit_of_a_sheet_the_user_may_only_read_is_refused_before_the_card() {
        use crate::api::test_support::{make_inode, test_chat};
        use crate::common::inode::Permission;
        use crate::common::metadata::ROOT_INODE;
        let state = test_chat();
        let office = Arc::new(CountingOffice(Default::default()));
        let _ = state.chat.office.set(office.clone());
        // 2000's folder, which 1000 reads; 2000's sheet in it, which 1000 reads, and 1000's own.
        let mut shared = make_inode(2, ROOT_INODE, "shared", FileKind::Directory, 2000);
        shared.acl.entries.insert("1000".into(), vec![Permission::Read, Permission::Execute]);
        let mut theirs = make_inode(3, 2, "売上.xlsx", FileKind::File, 2000);
        theirs.acl.entries.insert("1000".into(), vec![Permission::Read]);
        let mine = make_inode(4, 2, "mine.xlsx", FileKind::File, 1000);
        for inode in [shared, theirs, mine] {
            let (parent, name, id) = (inode.parent_id, inode.name.clone(), inode.id);
            state.app.metadata.save_inode(Arc::new(inode)).unwrap();
            state.app.metadata.link_child(parent, &name, id).unwrap();
        }
        let call = |path: &str, phase, operation_ref: Option<&str>| HostToolCall {
            call_id: "s1".into(),
            name: "sheet_edit".into(),
            arguments: json!({"path": path, "cells": [{"at": "A1", "values": [["x"]]}]}),
            phase,
            operation_ref: operation_ref.map(str::to_string),
        };
        let conversation = || SheetConversation { session: None, line: None };
        for (phase, operation_ref) in [(HostPhase::Preview, None), (HostPhase::Execute, Some("{}"))] {
            let outcome = run_sheet_tool(&state, 1000, conversation(), SheetTool::Edit, &call("/shared/売上.xlsx", phase, operation_ref)).await;
            assert!(
                matches!(&outcome, HostToolOutcome::Failed { message, .. } if message.contains("書き込む権限がありません")),
                "{phase:?}: {outcome:?}"
            );
        }
        assert_eq!(office.0.load(std::sync::atomic::Ordering::SeqCst), 0, "no view was opened");
        let mine = run_sheet_tool(&state, 1000, conversation(), SheetTool::Edit, &call("/shared/mine.xlsx", HostPhase::Preview, None)).await;
        assert!(!matches!(mine, HostToolOutcome::Failed { .. }), "{mine:?}");
        assert_eq!(office.0.load(std::sync::atomic::Ordering::SeqCst), 0, "a card opens no view either");
    }

    /// The card says every cell it types and what goes into it, and pins the
    /// file it was made of: a click on it after the file was saved anew types nothing.
    #[tokio::test]
    async fn a_card_of_an_edit_says_its_cells_and_is_for_the_file_it_read() {
        use crate::api::test_support::{make_inode, test_chat_with_pool};
        use crate::common::metadata::ROOT_INODE;
        let (edits, _) = edits_of(&json!({"cells": [{"at": "B2", "values": [["品目", null, "=SUM(A1,A2)"], [3, ""]]}], "clear": ["F1:F9"]})).unwrap();
        assert_eq!(edits_shown(&edits), ["F1:F9 を空にする", "B2:D3 に 4 セル", "  B2 ← 品目", "  D2 ← =SUM(A1;A2)", "  B3 ← 3", "  C3 ← (空にする)"]);
        let (many, _) = edits_of(&json!({"cells": [{"at": "A1", "values": (0..MAX_SHOWN_CELLS + 5).map(|row| json!([row])).collect::<Vec<_>>()}]})).unwrap();
        let shown = edits_shown(&many);
        assert_eq!((shown.len(), shown.last().unwrap().as_str()), (MAX_SHOWN_CELLS + 2, "(ほかに 5 セル)"));

        let _floor = crate::common::disk_floor::FloorForTest::set(1);
        let (state, pool) = test_chat_with_pool();
        let office = Arc::new(CountingOffice(Default::default()));
        let _ = state.chat.office.set(office.clone());
        let folder = make_inode(100, ROOT_INODE, "mine", FileKind::Directory, 1000);
        state.app.metadata.save_inode(Arc::new(folder)).unwrap();
        state.app.metadata.link_child(ROOT_INODE, "mine", 100).unwrap();
        let ctx = crate::fsops::OpCtx::user(1000, crate::fsops::Source::Web);
        let source = pool.join("upload.tmp");
        std::fs::write(&source, b"PK-one").unwrap();
        let plan = state.app.files.plan_create(&ctx, 100, "売上.xlsx", false).unwrap();
        let inode = state.app.files.commit_create(&ctx, &plan, crate::fsops::Origin::Spent(&source)).await.unwrap().inode;
        let call = |phase, operation_ref: Option<String>| HostToolCall { call_id: "s1".into(), name: "sheet_edit".into(), arguments: json!({"path": "/mine/売上.xlsx", "cells": [{"at": "A1", "values": [["x"]]}]}), phase, operation_ref };
        let run = |call: HostToolCall| {
            let state = state.clone();
            async move { run_sheet_tool(&state, 1000, SheetConversation { session: None, line: None }, SheetTool::Edit, &call).await }
        };
        let HostToolOutcome::Preview { card, operation_ref } = run(call(HostPhase::Preview, None)).await else { panic!("a card") };
        let sha256 = stored_sha256(&state, &inode).await.expect("the stored file");
        assert!(card.fields.unwrap()["preview"]["arguments"].as_str().unwrap().contains(&sha256));

        // The file is another by the click: refused before a view is opened.
        let views = || office.0.load(std::sync::atomic::Ordering::SeqCst);
        let stored = state.app.files.read_uuid(&inode.file_uuid).unwrap().path().to_path_buf();
        std::fs::write(&stored, b"PK-two").unwrap();
        let refused = run(call(HostPhase::Execute, operation_ref.clone())).await;
        assert!(matches!(&refused, HostToolOutcome::Failed { message, .. } if message.contains("保存し直されました")), "{refused:?}");
        assert_eq!(views(), 0);
        std::fs::write(&stored, b"PK-one").unwrap();
        let _ = run(call(HostPhase::Execute, operation_ref)).await;
        assert_eq!(views(), 1, "the same file: the office is asked");
        let _ = std::fs::remove_dir_all(pool);
    }

    #[test]
    fn a_read_shows_formulas_with_their_values_and_leaves_out_the_empty_end() {
        let area = Area::parse("A1:C3").unwrap();
        let rows = vec![
            vec![("品目".to_string(), None), ("小計".to_string(), None), (String::new(), None)],
            vec![("りんご".to_string(), None), ("360".to_string(), Some("=B2*C2".to_string()))],
            vec![],
        ];
        assert_eq!(shown_area("S", area, &rows), "シート「S」A1:C3 (行の頭は行番号、セルはタブで区切る、式は =式 → 値)\n\tA\tB\n1\t品目\t小計\n2\tりんご\t=B2*C2 → 360");
    }
}
