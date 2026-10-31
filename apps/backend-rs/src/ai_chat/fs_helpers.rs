use super::*;
use crate::common::egress_proxy::is_public_address;
use crate::common::env::{env_positive_u64, env_usize};
use sha2::{Digest, Sha256};

/// Upper bound on how many bytes a read-style AI tool will pull into memory
/// before truncation. Prevents a (possibly injection-driven) request to read a
/// multi-gigabyte file from exhausting backend memory.
pub(super) fn read_tool_max_file_bytes() -> u64 {
    env_positive_u64("AI_READ_TOOL_MAX_FILE_BYTES", 16 * 1024 * 1024)
}

/// A whole file that is at most `cap` bytes, or `Err` naming its size. The
/// length is checked on the open handle before any allocation, and the read
/// itself stops at `cap + 1`, so a file that is larger than it says -- or
/// still growing -- cannot make the backend allocate more than the cap.
/// (Reading first and comparing afterwards is how a single video handed to
/// `run_code` could take the whole process down.)
pub(super) async fn read_capped(path: &FsPath, cap: u64) -> Result<Vec<u8>, String> {
    let file = fs::File::open(path).await.map_err(|e| e.to_string())?;
    let len = file.metadata().await.map_err(|e| e.to_string())?.len();
    let too_large = |size: u64| format!("ファイルが大きすぎます ({size} bytes、上限 {cap} bytes)");
    if len > cap {
        return Err(too_large(len));
    }
    let mut bytes = Vec::with_capacity(len as usize);
    file.take(cap.saturating_add(1))
        .read_to_end(&mut bytes)
        .await
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > cap {
        return Err(too_large(bytes.len() as u64));
    }
    Ok(bytes)
}

/// How much of an original image `open_original_file` will load to caption
/// or attach it. Larger originals (RAW, huge TIFF scans) are refused rather
/// than read whole into memory.
const ORIGINAL_IMAGE_MAX_BYTES: u64 = 64 * 1024 * 1024;

pub(super) fn read_text_file_blocking(path: &FsPath, max_chars: usize) -> Result<String, String> {
    use std::io::Read;
    let cap = read_tool_max_file_bytes();
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    // Read at most `cap` bytes; a larger file is silently truncated for reading.
    file.take(cap)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    Ok(text_from_bytes(&bytes, max_chars))
}

pub(super) fn edit_tool_max_file_bytes() -> u64 {
    env_positive_u64("AI_EDIT_TOOL_MAX_FILE_BYTES", 2 * 1024 * 1024)
}

/// `read_file` / `open_original_file` aimed at a folder, with where to look
/// instead (ai-chat-write-file-args-2026-09-27.md).
pub(super) fn directory_read_error(path: &str) -> String {
    format!("{path} はフォルダです。中身は list_files で一覧できます。読むファイルの path を target に指定してください。")
}

/// The text of a file to edit. A folder, a file past the limit and a file
/// that is not UTF-8 are never editable, whatever the call says
/// (`ToolError::final_error`).
pub(super) fn read_edit_text_for_inode(state: &ChatContext, inode: &Inode) -> Result<String, ToolError> {
    if inode.kind == FileKind::Directory {
        return Err(ToolError::final_error(
            "フォルダはテキスト編集できません。編集するファイルの path を target に指定してください。",
        ));
    }
    let max_bytes = edit_tool_max_file_bytes();
    if inode.size > max_bytes {
        return Err(ToolError::final_error(format!(
            "対象ファイルが大きすぎます ({} bytes)。上限は {} bytes です。",
            inode.size, max_bytes
        )));
    }
    // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
    let readable = state.app.files.read(inode).ok()
        .ok_or_else(|| "file not found".to_string())?;
    let path = readable.path().to_path_buf();
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > max_bytes {
        return Err(ToolError::final_error(format!(
            "対象ファイルが大きすぎます ({} bytes)。上限は {} bytes です。",
            bytes.len(),
            max_bytes
        )));
    }
    String::from_utf8(bytes).map_err(|_| {
        ToolError::final_error(
            "対象ファイルは UTF-8 テキストではありません(バイナリまたは別エンコーディング)。テキスト編集ツールでは編集できず、無理に編集すると内容が壊れるため中断しました。",
        )
    })
}

/// read 系ツールが対象を読んだことを編集ガード用に記録する。
/// 編集可能なサイズの UTF-8 テキストだけが対象(それ以外は編集も拒否される)。
pub(super) fn record_text_read_for_edit(state: &ChatContext, uid: u32, inode: &Inode, path: &str) {
    if inode.kind == FileKind::Directory || inode.size > edit_tool_max_file_bytes() {
        return;
    }
    if let Ok(full_text) = read_edit_text_for_inode(state, inode) {
        state.chat.reads.record(uid, path, &sha256_text(&full_text));
    }
}

pub(super) fn sha256_text(text: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hex::encode(hasher.finalize())
}

pub(super) fn assert_expected_hash(current: &str, expected: &str) -> Result<(), String> {
    if !expected.trim().is_empty() && sha256_text(current) != expected.trim() {
        return Err(
            "確認待ちの間に対象ファイルが変更されました。再度 read_file して新しい内容に対して編集を作成してください。"
                .to_string(),
        );
    }
    Ok(())
}

pub(super) fn string_arg_exact(value: &Value, key: &str) -> Option<String> {
    match value.get(key)? {
        Value::Null => None,
        Value::String(text) => Some(text.clone()),
        Value::Bool(flag) => Some(flag.to_string()),
        Value::Number(number) => Some(number.to_string()),
        other => Some(other.to_string()),
    }
}

fn patch_line_without_ending(line: &str) -> &str {
    let line = line.strip_suffix('\n').unwrap_or(line);
    line.strip_suffix('\r').unwrap_or(line)
}

fn patch_marker_matches(line: &str, marker: &str, keyword: &str) -> bool {
    let line = patch_line_without_ending(line);
    line.strip_prefix(marker)
        .map(|rest| rest.trim_matches(|ch| ch == ' ' || ch == '\t') == keyword)
        .unwrap_or(false)
}

fn patch_separator_matches(line: &str) -> bool {
    let line = patch_line_without_ending(line);
    line.strip_prefix("=======")
        .map(|rest| rest.chars().all(|ch| ch == ' ' || ch == '\t'))
        .unwrap_or(false)
}

fn remove_trailing_line_ending(value: &mut String) {
    if value.ends_with('\n') {
        value.pop();
        if value.ends_with('\r') {
            value.pop();
        }
    }
}

fn parse_search_replace_patch(patch: &str) -> Result<Vec<(String, String)>, String> {
    let lines = patch.split_inclusive('\n').collect::<Vec<_>>();
    let mut blocks = Vec::new();
    let mut index = 0;
    while index < lines.len() {
        if !patch_marker_matches(lines[index], "<<<<<<<", "SEARCH") {
            index += 1;
            continue;
        }
        index += 1;

        let mut search = String::new();
        while index < lines.len() && !patch_separator_matches(lines[index]) {
            search.push_str(lines[index]);
            index += 1;
        }
        if index >= lines.len() {
            return Err("SEARCH/REPLACE パッチを解析できませんでした".to_string());
        }
        remove_trailing_line_ending(&mut search);
        index += 1;

        let mut replace = String::new();
        while index < lines.len() && !patch_marker_matches(lines[index], ">>>>>>>", "REPLACE") {
            replace.push_str(lines[index]);
            index += 1;
        }
        if index >= lines.len() {
            return Err("SEARCH/REPLACE パッチを解析できませんでした".to_string());
        }
        remove_trailing_line_ending(&mut replace);
        blocks.push((search, replace));
        index += 1;
    }
    if blocks.is_empty() {
        Err("SEARCH/REPLACE パッチを解析できませんでした".to_string())
    } else {
        Ok(blocks)
    }
}

pub(super) fn parse_edit_replace_blocks(args: &Value) -> Result<Vec<(String, String)>, String> {
    let patch = string_arg_exact(args, "patch")
        .filter(|value| !value.trim().is_empty())
        .or_else(|| string_arg_exact(args, "diff").filter(|value| !value.trim().is_empty()))
        .unwrap_or_default();
    if !patch.trim().is_empty() {
        return parse_search_replace_patch(patch.trim());
    }

    // `oldString` / `newString` are what OpenCode-trained models send.
    let search = ["search", "old", "oldString", "old_string", "old_str"]
        .iter()
        .find_map(|key| string_arg_exact(args, key));
    let replace = ["replace", "new", "newString", "new_string", "new_str"]
        .iter()
        .find_map(|key| string_arg_exact(args, key));
    match (search, replace) {
        (Some(search), Some(replace)) => Ok(vec![(search, replace)]),
        _ => Err("search と replace、または patch が必要です".to_string()),
    }
}

/// インデント情報を保持したまま文字数上限で切り詰める(trim しない)。
fn cap_snippet_chars(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        text.to_string()
    } else {
        let mut out = text.chars().take(max_chars).collect::<String>();
        out.push_str("...");
        out
    }
}

/// SEARCH 不一致時に、ファイル内の最も近い箇所を行番号つきで返す。
/// LLM が空白・インデント違いを自己修正できるようにするためのヒント。
/// The start of an `edit_file_replace` miss, after which the hint quotes the
/// file.
pub(super) const SEARCH_NOT_FOUND: &str = "SEARCH ブロックに一致する文字列が見つかりません";

/// What a row whose reads wait for a click is told of an edit that did not
/// apply because of what the file holds, whichever way it did not: no quoted
/// lines, no line numbers, and no sign of which of the misses it was. A
/// different sentence for "no match", "two matches" and "no change" let the
/// model test guesses at the file's text without a card, and a miss that
/// quoted the file gave it the lines outright (security-review-2026-10-10.md
/// SD-66; SC-57 cut the quotation of one kind by its first words and left
/// the rest).
pub(super) const EDIT_NOT_APPLIED: &str = "編集を適用できませんでした。read_file で今の内容を確かめ、search (または行範囲と expected_text) を指定し直してください。";

/// A failed edit, with the sentence for the model that holds nothing of the
/// file where the failure is made of the file's content. The type carries
/// both because the loop that tells the model decides which one by the row
/// (`confirm_reads`): the screen and the log are told the whole of it, a row
/// whose reads wait for a click only the fixed sentence, in every place the
/// failure is told again (the tool result, `failed_calls`, the repeat guard,
/// the ledger of unfinished work).
#[derive(Debug, Clone, PartialEq)]
pub(super) struct EditError {
    pub message: String,
    /// `Some` when `message` quotes the file, names a line number, or says
    /// which kind of miss it was.
    pub file_free: Option<&'static str>,
}

impl EditError {
    /// A failure made of what the file holds.
    pub(super) fn of_file(message: impl Into<String>) -> Self {
        Self { message: message.into(), file_free: Some(EDIT_NOT_APPLIED) }
    }

    /// The text that is safe wherever the model may be told it: the fixed
    /// sentence for a failure of the file, else the message.
    pub(super) fn without_file(&self) -> &str {
        self.file_free.unwrap_or(&self.message)
    }
}

impl From<String> for EditError {
    fn from(message: String) -> Self {
        Self { message, file_free: None }
    }
}

impl std::fmt::Display for EditError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

pub(super) fn search_mismatch_hint(text: &str, search: &str) -> Option<String> {
    search_mismatch_hint_within(text, search, MATCH_WORK_LIMIT)
}

fn search_mismatch_hint_within(text: &str, search: &str, work_limit: u64) -> Option<String> {
    let file_lines = text.lines().collect::<Vec<_>>();
    if file_lines.is_empty() {
        return None;
    }
    let search_lines = search.lines().collect::<Vec<_>>();
    // The hint scans the file as `locate` does and is not worth more than it:
    // out of budget it says nothing (SE-67).
    let budget = WorkBudget::new(work_limit);

    // 1) 空白を無視した行シーケンス一致(インデント違いの典型ケース)
    let search_trimmed = search_lines
        .iter()
        .map(|line| line.trim())
        .collect::<Vec<_>>();
    if !search_trimmed.is_empty() && search_trimmed.iter().any(|line| !line.is_empty()) {
        for start in 0..file_lines.len().saturating_sub(search_trimmed.len() - 1) {
            if !budget.spend(1) {
                return None;
            }
            let window = &file_lines[start..start + search_trimmed.len()];
            if window.iter().zip(search_trimmed.iter()).all(|(actual, expected)| {
                budget.spend(line_cost(actual.len())) && actual.trim() == *expected
            }) {
                let snippet = window.join("\n");
                return Some(format!(
                    "空白/インデントだけが異なる箇所が {}〜{} 行目にあります。実際のテキスト:\n{}",
                    start + 1,
                    start + search_trimmed.len(),
                    cap_snippet_chars(&snippet, 600)
                ));
            }
        }
    }

    // 2) 最も特徴的な行(最長の非空行)に近い行の前後を提示
    let anchor = search_lines
        .iter()
        .map(|line| line.trim())
        .filter(|line| !line.is_empty())
        .max_by_key(|line| line.chars().count())?;
    let mut best: Option<(usize, usize)> = None;
    for (index, line) in file_lines.iter().enumerate() {
        // `contains` reads the longer of the two.
        if !budget.spend(line_cost(line.len().max(anchor.len()))) {
            return None;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let score = if trimmed.contains(anchor) || anchor.contains(trimmed) {
            anchor.chars().count().min(trimmed.chars().count()) * 4
        } else {
            trimmed
                .chars()
                .zip(anchor.chars())
                .take_while(|(a, b)| a == b)
                .count()
        };
        if score >= 8 && best.map(|(_, s)| score > s).unwrap_or(true) {
            best = Some((index, score));
        }
    }
    let (index, _) = best?;
    let from = index.saturating_sub(2);
    let to = (index + 3).min(file_lines.len());
    let snippet = file_lines[from..to]
        .iter()
        .enumerate()
        .map(|(offset, line)| format!("{}: {}", from + offset + 1, line))
        .collect::<Vec<_>>()
        .join("\n");
    Some(format!(
        "類似する箇所 ({}行目付近):\n{}",
        index + 1,
        cap_snippet_chars(&snippet, 600)
    ))
}

/// What an edit would do: the new text and how each SEARCH block was found.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct EditReplaceOutcome {
    pub text: String,
    pub replacements: usize,
    /// Match strategies other than `exact` that had to step in, in block
    /// order (`edit_match.rs`).
    pub strategies: Vec<&'static str>,
}

/// How many SEARCH/REPLACE blocks one edit may hold (SE-67): the work is
/// budgeted as a whole, and the text is rebuilt once for each block.
pub(super) const EDIT_BLOCKS_MAX: usize = 64;

pub(super) fn apply_edit_replace_blocks(
    text: &str,
    blocks: &[(String, String)],
    replace_all: bool,
) -> Result<EditReplaceOutcome, EditError> {
    if blocks.len() > EDIT_BLOCKS_MAX {
        return Err(format!("1 回の編集に入れられる SEARCH/REPLACE ブロックは {EDIT_BLOCKS_MAX} 個までです ({} 個)。分けて編集してください。", blocks.len()).into());
    }
    // The file may not grow past what a file may be to be edited: a short
    // SEARCH with `replace_all` and a long REPLACE would make a text of
    // hits x REPLACE (SE-67).
    let text_max = usize::try_from(edit_tool_max_file_bytes()).unwrap_or(usize::MAX);
    let mut updated = text.to_string();
    let mut replacements = 0usize;
    let mut strategies = Vec::new();
    // One budget for the whole edit: a patch of many blocks is bounded as a
    // whole, not each block with a full budget of its own (SE-67).
    let budget = WorkBudget::new(MATCH_WORK_LIMIT);
    for (search, replace) in blocks {
        if search.is_empty() {
            return Err("SEARCH ブロックが空です".to_string().into());
        }
        let located = locate(&updated, search, replace, &budget).map_err(|MatchWorkExceeded| {
            EditError::of_file(format!(
                "SEARCH の照合の作業量が上限を超えました (ファイル {} 行・SEARCH {} 行)。search を短くして一意に絞るか、edit_file_lines で行番号を指定してください。",
                updated.lines().count(),
                search.lines().count()
            ))
        })?;
        let Some(hits) = located else {
            let base = SEARCH_NOT_FOUND.to_string();
            return Err(EditError::of_file(match search_mismatch_hint(&updated, search) {
                Some(hint) => format!(
                    "{base}。{hint}\nread_file の内容と一致する文字列を search に指定してください。"
                ),
                None => base,
            }));
        };
        if hits.matches.len() > 1 && !replace_all {
            let lines = hits
                .matches
                .iter()
                .map(|located| located.line.to_string())
                .collect::<Vec<_>>()
                .join(", ");
            return Err(EditError::of_file(format!(
                "SEARCH ブロックが {} 箇所に一致しました ({lines} 行目)。前後の行を含めて一意にするか replace_all=true を指定してください。",
                hits.matches.len()
            )));
        }
        if hits.strategy != "exact" {
            strategies.push(hits.strategy);
        }
        // Built in one pass over the hits (ascending, never overlapping):
        // replacing each in place moved the rest of the text once per hit,
        // file size x hits for a one-character SEARCH under replace_all.
        let mut rebuilt = String::with_capacity(updated.len());
        let mut copied = 0usize;
        for located in &hits.matches {
            rebuilt.push_str(&updated[copied..located.start]);
            rebuilt.push_str(located.replacement.as_deref().unwrap_or(replace));
            copied = located.end;
            if rebuilt.len() > text_max {
                return Err(EditError::of_file(format!("置換後のファイルが上限 ({text_max} bytes) を超えます。replace_all の対象か REPLACE を小さくしてください。")));
            }
        }
        rebuilt.push_str(&updated[copied..]);
        updated = rebuilt;
        replacements += hits.matches.len();
    }
    Ok(EditReplaceOutcome {
        text: updated,
        replacements,
        strategies,
    })
}

pub(super) fn prepare_edit_replace_text(
    text: &str,
    args: &Value,
) -> Result<EditReplaceOutcome, EditError> {
    let replace_all = as_bool(args.get("replace_all"))
        .or_else(|| as_bool(args.get("replaceAll")))
        .unwrap_or(false);
    let blocks = parse_edit_replace_blocks(args)?;
    let outcome = apply_edit_replace_blocks(text, &blocks, replace_all)?;
    if outcome.text == text {
        return Err(EditError::of_file("置換後の内容が元ファイルと同じです"));
    }
    Ok(outcome)
}

/// `prepare_edit_replace_text` on the blocking pool. The match is CPU work
/// that an `.await` cannot interrupt, and the turn runs on the shared
/// runtime that also serves the API, WebDAV and the workers: the work is
/// bounded (`MATCH_WORK_LIMIT`), and it does not hold a worker while it runs
/// (SE-67). The caller keeps its own `Arc` of the text.
pub(super) async fn prepare_edit_replace_text_blocking(
    text: Arc<String>,
    args: Value,
) -> Result<EditReplaceOutcome, EditError> {
    tokio::task::spawn_blocking(move || prepare_edit_replace_text(&text, &args))
        .await
        .map_err(|error| EditError::from(format!("編集の照合が異常終了しました: {error}")))?
}

/// The change as unified-diff hunks for the approval card, plus line counts
/// (chat-agent-upgrade-2026-09-20.md).
pub(super) fn set_pending_diff(pending: &mut Value, before: &str, after: &str) {
    let diff = unified_diff(before, after, 3, 160);
    let (added, removed) = change_counts(before, after);
    if let Some(preview) = pending.get_mut("preview").and_then(Value::as_object_mut) {
        if !diff.is_empty() {
            preview.insert("diff".to_string(), Value::String(diff));
        }
        preview.insert("added_lines".to_string(), json!(added));
        preview.insert("removed_lines".to_string(), json!(removed));
    }
}

/// A `read_file` line range: `start_line` / `end_line`, or `start_line` +
/// `limit` lines. `None` when the call asked for the whole file.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct LineWindow {
    pub start: usize,
    pub end: Option<usize>,
}

pub(super) fn line_window_from_args(args: &Value) -> Result<Option<LineWindow>, String> {
    let start = usize_arg_any(args, &["start_line", "start", "offset", "from_line"])?;
    let end = usize_arg_any(args, &["end_line", "end", "to_line"])?;
    let limit = usize_arg_any(args, &["limit", "line_count", "lines"])?;
    if start.is_none() && end.is_none() && limit.is_none() {
        return Ok(None);
    }
    let start = start.unwrap_or(1).max(1);
    let end = end.or_else(|| limit.map(|count| start + count.saturating_sub(1)));
    if matches!(end, Some(end) if end < start) {
        return Err("end_line は start_line 以上にしてください".to_string());
    }
    Ok(Some(LineWindow { start, end }))
}

/// Characters of a file `read_file` loads before slicing a line window.
pub(super) const READ_WINDOW_SOURCE_CHARS: usize = 4_000_000;

/// `read_file` output with `NNN| ` line numbers, for the window (or the whole
/// file), cut at `max_chars` with a pointer to where to continue.
pub(super) fn render_numbered_lines(
    target: &str,
    text: &str,
    window: Option<LineWindow>,
    max_chars: usize,
) -> String {
    let lines = super::lines::lines(text);
    let total = lines.len();
    if total == 0 {
        return format!("read_file: {target} (0 行)\n\n(空ファイル)");
    }
    let start = window.map(|window| window.start).unwrap_or(1).max(1);
    if start > total {
        return format!(
            "read_file: {target} (全 {total} 行)\n\nstart_line={start} はファイルの行数 {total} を超えています。"
        );
    }
    let end = window
        .and_then(|window| window.end)
        .unwrap_or(total)
        .min(total);
    let width = end.to_string().len().max(3);
    let mut out = format!(
        "read_file: {target} (行 {start}-{end} / 全 {total} 行。行頭の「番号|」は表示用で、ファイルの内容ではありません)\n\n"
    );
    let mut used = out.chars().count();
    let mut shown_end = start - 1;
    for (offset, line) in lines[start - 1..end].iter().enumerate() {
        let numbered = format!("{:>width$}| {line}\n", start + offset, width = width);
        let cost = numbered.chars().count();
        if used + cost > max_chars {
            out.push_str(&format!(
                "... (max_chars に達したため {shown_end} 行目で打ち切り。続きは start_line={} で読んでください)\n",
                shown_end + 1
            ));
            return out;
        }
        out.push_str(&numbered);
        used += cost;
        shown_end = start + offset;
    }
    if end < total {
        out.push_str(&format!(
            "... (続きは start_line={} から。全 {total} 行)\n",
            end + 1
        ));
    }
    out
}

fn usize_arg_any(args: &Value, keys: &[&str]) -> Result<Option<usize>, String> {
    for key in keys {
        if let Some(value) = args.get(*key) {
            let parsed = match value {
                Value::Number(number) => number
                    .as_u64()
                    .and_then(|value| usize::try_from(value).ok()),
                Value::String(text) => text.trim().parse::<usize>().ok(),
                _ => None,
            };
            return parsed
                .map(Some)
                .ok_or_else(|| "start_line/end_line は数値で指定してください".to_string());
        }
    }
    Ok(None)
}

fn preferred_newline(text: &str) -> &'static str {
    let crlf_count = text.matches("\r\n").count();
    let lf_count = text.matches('\n').count();
    if crlf_count * 2 > lf_count {
        "\r\n"
    } else {
        "\n"
    }
}

fn replacement_line_text(args: &Value) -> String {
    string_arg_exact(args, "replacement")
        .or_else(|| string_arg_exact(args, "new_content"))
        .unwrap_or_default()
}

pub(super) fn replace_line_range(
    text: &str,
    start_line: usize,
    end_line: usize,
    replacement: &str,
) -> Result<String, EditError> {
    if start_line < 1 || end_line < start_line {
        return Err(
            "start_line/end_line は 1-based で start_line <= end_line にしてください"
                .to_string()
                .into(),
        );
    }
    let newline = preferred_newline(text);
    // The lines read_file numbered: a lone `\r` does not end one (PA-118).
    let lines = super::lines::lines_with_endings(text);
    if lines.is_empty() && start_line != 1 {
        return Err(EditError::of_file("空ファイルに対しては start_line=1 のみ指定できます"));
    }
    let line_count = lines.len().max(1);
    if start_line > line_count || end_line > line_count {
        return Err(EditError::of_file(format!(
            "行範囲がファイル行数を超えています (行数: {line_count})"
        )));
    }

    let mut replacement_text = replacement.to_string();
    // The replaced lines' own ending stays: before the lines after them, and
    // also on the last line of a file that ended with a newline, which the
    // replacement used to take away (PA-119).
    let replaced_had_ending = lines
        .get(end_line - 1)
        .is_some_and(|line| line.ends_with('\n'));
    if !replacement_text.is_empty()
        && !replacement_text.ends_with('\n')
        && (end_line < lines.len() || replaced_had_ending)
    {
        replacement_text.push_str(newline);
    }
    let replacement_lines = super::lines::lines_with_endings(&replacement_text);
    if lines.is_empty() {
        return Ok(replacement_lines.concat());
    }

    let start_index = start_line - 1;
    let end_index = end_line;
    let mut out = String::new();
    for line in &lines[..start_index] {
        out.push_str(line);
    }
    for line in replacement_lines {
        out.push_str(line);
    }
    for line in &lines[end_index..] {
        out.push_str(line);
    }
    Ok(out)
}

/// expected_text が指定されていれば、置換対象の行範囲の現内容と照合する。
/// 行番号ズレによる誤編集を防ぐためのガード。
fn assert_expected_lines_text(
    text: &str,
    start_line: usize,
    end_line: usize,
    expected: &str,
) -> Result<(), EditError> {
    if expected.trim().is_empty() {
        return Ok(());
    }
    let lines = super::lines::lines_with_endings(text);
    if start_line < 1 || end_line > lines.len().max(1) {
        return Ok(()); // 範囲エラーは replace_line_range 側で報告する
    }
    let actual = lines
        .get(start_line - 1..end_line)
        .map(|slice| slice.concat())
        .unwrap_or_default();
    let normalize = |value: &str| {
        value
            .lines()
            .map(str::trim_end)
            .collect::<Vec<_>>()
            .join("\n")
            .trim_end()
            .to_string()
    };
    if normalize(&actual) != normalize(expected) {
        return Err(EditError::of_file(format!(
            "expected_text が {start_line}〜{end_line} 行目の現内容と一致しません。実際の内容:\n{}\nread_file で行番号を確認し直してください。",
            cap_snippet_chars(&actual, 600)
        )));
    }
    Ok(())
}

pub(super) fn prepare_edit_lines_text(
    text: &str,
    args: &Value,
) -> Result<(String, usize, usize), EditError> {
    let start_line = usize_arg_any(args, &["start_line", "start"])?.unwrap_or(0);
    let end_line = usize_arg_any(args, &["end_line", "end"])?.unwrap_or(start_line);
    if let Some(expected) = string_arg_exact(args, "expected_text") {
        assert_expected_lines_text(text, start_line, end_line, &expected)?;
    }
    let replacement = replacement_line_text(args);
    let updated = replace_line_range(text, start_line, end_line, &replacement)?;
    if updated == text {
        return Err(EditError::of_file("行置換後の内容が元ファイルと同じです"));
    }
    Ok((updated, start_line, end_line))
}

pub(super) fn allow_private_ytdlp_urls() -> bool {
    crate::common::env::env_opt_in("AI_YTDLP_ALLOW_PRIVATE_URLS")
}

pub(super) fn is_http_url_like(value: &str) -> bool {
    let value = value.trim();
    value.starts_with("http://") || value.starts_with("https://")
}

pub(super) fn extract_http_url(text: &str) -> Option<String> {
    let http = text.find("http://");
    let https = text.find("https://");
    let start = match (http, https) {
        (Some(http), Some(https)) => http.min(https),
        (Some(http), None) => http,
        (None, Some(https)) => https,
        (None, None) => return None,
    };
    let rest = &text[start..];
    let end = rest
        .char_indices()
        .find_map(|(idx, ch)| {
            if ch.is_whitespace()
                || matches!(
                    ch,
                    '<' | '>' | '\'' | '"' | ')' | ']' | '}' | '）' | '、' | '。'
                )
            {
                Some(idx)
            } else {
                None
            }
        })
        .unwrap_or(rest.len());
    let url = rest[..end]
        .trim()
        .trim_end_matches(['.', ',', ';', ':', '!', '?']);
    if is_http_url_like(url) {
        Some(url.to_string())
    } else {
        None
    }
}

/// What yt-dlp may be given (security-review-2026-10-06.md SR-23): a search
/// expression from the allowlist, or a complete http(s) URL that passes
/// `check_public_http_url_shape`, in the url crate's normal form (scheme in
/// lower case, the host as it was checked). Anything else is refused: the
/// check used to apply only to values starting with a lower-case `http://`,
/// and yt-dlp's generic extractor turns `HTTP://…`, `//host:port/` and
/// `host:port/x` into requests of its own.
pub(super) fn ytdlp_target(raw: &str) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty() {
        return Err("url or query is required".to_string());
    }
    if let Some(search) = parse_ytdlp_search_expression(value) {
        return Ok(search);
    }
    Ok(check_public_http_url_shape(value)?.to_string())
}

/// The checks of `validate_public_http_url` that need no lookup: a complete
/// http(s) URL without credentials, a standard port, and no private address
/// written as the host. A card is checked with this alone: resolving the host
/// there would send the name to a DNS server before the user's click
/// (security-review-2026-10-06.md SR-4).
pub(super) fn check_public_http_url_shape(raw_url: &str) -> Result<url::Url, String> {
    let parsed = parse_http_url(raw_url, "yt-dlp URL")?;
    if allow_private_ytdlp_urls() {
        return Ok(parsed);
    }
    refuse_non_public_url(parsed, "yt-dlp")
}

/// A complete http(s) URL with a host and no credentials, and not one that
/// could be read as an option flag. `what` names the argument in the error.
pub(super) fn parse_http_url(raw_url: &str, what: &str) -> Result<url::Url, String> {
    let not_a_url = format!("{what} は http/https の完全な URL にしてください");
    let value = raw_url.trim();
    if value.starts_with('-') {
        // Never let a value be interpreted as a yt-dlp option flag.
        return Err(not_a_url);
    }
    // A value without a scheme (`//host`, `host:port/x`) does not parse, and
    // `localhost:6333` parses with the scheme `localhost`: both are refused.
    let parsed = url::Url::parse(value).map_err(|_| not_a_url.clone())?;
    if !matches!(parsed.scheme(), "http" | "https") || parsed.host().is_none() {
        return Err(not_a_url);
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(format!("{what} に認証情報を含めないでください"));
    }
    Ok(parsed)
}

/// `parsed` when it names the public web: the web's ports only, and no
/// address written as the host that is private, loopback or link-local. The
/// connections themselves go through `common::egress_proxy`, which holds
/// them to the same rule (the address resolved from a name, redirects).
/// `who` is the tool, for the error.
pub(super) fn refuse_non_public_url(parsed: url::Url, who: &str) -> Result<url::Url, String> {
    if let Some(explicit_port) = parsed.port() {
        if !matches!(explicit_port, 80 | 443) {
            return Err(format!("{who} の URL には標準ポート(80/443)以外を指定できません"));
        }
    }
    let literal = match parsed.host() {
        Some(url::Host::Ipv4(ip)) => Some(std::net::IpAddr::V4(ip)),
        Some(url::Host::Ipv6(ip)) => Some(std::net::IpAddr::V6(ip)),
        _ => None,
    };
    if literal.is_some_and(|ip| !is_public_address(ip)) {
        return Err(format!("private/loopback/link-local URL は {who} で利用できません"));
    }
    Ok(parsed)
}

/// Resolves the host of a URL `check_public_http_url_shape` accepted and
/// refuses one that resolves to a private address. Run when a card runs, for
/// a clear error before yt-dlp starts; the proxy checks again, on the address
/// it actually connects to.
pub(super) async fn validate_public_http_url(raw_url: &str) -> Result<(), String> {
    let parsed = check_public_http_url_shape(raw_url)?;
    if allow_private_ytdlp_urls() {
        return Ok(());
    }
    let Some(url::Host::Domain(host)) = parsed.host() else {
        return Ok(());
    };
    let port = parsed
        .port_or_known_default()
        .unwrap_or(if parsed.scheme() == "https" { 443 } else { 80 });
    let addresses = tokio::net::lookup_host((host, port))
        .await
        .map_err(|_| format!("URLホストを解決できません: {host}"))?;
    for address in addresses {
        if !is_public_address(address.ip()) {
            return Err(
                "private/loopback/link-local に解決されるURLは yt-dlp で利用できません".to_string(),
            );
        }
    }
    Ok(())
}

pub(super) fn normalize_ffmpeg_target_format(value: &str) -> Result<String, String> {
    let candidate = normalize_whitespace(value);
    if candidate.trim_start_matches('.').is_empty() {
        return Err("ffmpeg target_format is required".to_string());
    }
    // The conversions' targets (`media_types`), not a list of the chat's.
    crate::common::media_types::normalize_conversion_target_format(&candidate)
        .ok_or_else(|| format!("Unsupported target format: {}", candidate.trim_start_matches('.').to_ascii_lowercase()))
}

pub(super) fn normalize_ffmpeg_quality(value: Option<&Value>) -> Option<String> {
    let text = value
        .map(|value| match value {
            Value::String(text) => text.clone(),
            Value::Null => String::new(),
            other => other.to_string(),
        })
        .map(|text| normalize_whitespace(&text))
        .unwrap_or_default();
    if text.is_empty() {
        return None;
    }
    match text.to_ascii_lowercase().as_str() {
        "high" | "高" | "高品質" => Some("high".to_string()),
        "medium" | "中" | "標準" => Some("medium".to_string()),
        "low" | "低" | "低品質" => Some("low".to_string()),
        _ => None,
    }
}

pub(super) fn ffmpeg_options_from_args(args: &Value) -> Option<HashMap<String, String>> {
    let quality = normalize_ffmpeg_quality(args.get("quality")).or_else(|| {
        args.get("options")
            .and_then(Value::as_object)
            .and_then(|options| normalize_ffmpeg_quality(options.get("quality")))
    });
    quality.map(|quality| {
        let mut out = HashMap::new();
        out.insert("quality".to_string(), quality);
        out
    })
}

/// What an `ffmpeg_convert` call converts to: a preset's `target_format` (at
/// `quality`) or the `advanced` settings, one of the two, as the API takes
/// them (`services::user_jobs::ConversionRequest`). The advanced settings
/// are checked against this server's ffmpeg before a card asks the user.
pub(super) fn ffmpeg_conversion_from_args(args: &Value) -> Result<crate::services::user_jobs::ConversionRequest, String> {
    use crate::services::user_jobs::{conversion_advanced::AdvancedConversion, ConversionRequest};
    let preset = field_str(args, "target_format").or_else(|| field_str(args, "format"));
    match (args.get("advanced").filter(|value| !value.is_null()), preset) {
        (Some(advanced), None) => {
            let advanced: AdvancedConversion =
                serde_json::from_value(advanced.clone()).map_err(|error| format!("advanced: {error}"))?;
            let capabilities = crate::common::ffmpeg_capabilities::snapshot()
                .ok_or_else(|| "the advanced conversion is not ready yet; try again in a moment".to_string())?;
            advanced.check(capabilities)?;
            Ok(ConversionRequest::Advanced(advanced))
        }
        (None, Some(target_format)) => Ok(ConversionRequest::Preset {
            target_format: normalize_ffmpeg_target_format(target_format)?,
            options: ffmpeg_options_from_args(args),
        }),
        (Some(_), Some(_)) => Err("ffmpeg_convert takes target_format or advanced, not both".to_string()),
        (None, None) => Err("ffmpeg target_format is required".to_string()),
    }
}

/// How a card and its result name a conversion's target: `mp4`, `mkv (詳細)`.
pub(super) fn ffmpeg_conversion_label(request: &crate::services::user_jobs::ConversionRequest) -> String {
    use crate::services::user_jobs::ConversionRequest;
    match request {
        ConversionRequest::Preset { target_format, .. } => target_format.clone(),
        ConversionRequest::Advanced(advanced) => format!("{} (詳細)", advanced.container.trim()),
    }
}

pub(super) fn build_file_source(
    path: &str,
    filename: &str,
    uuid: &str,
    kind: &str,
    size: Option<u64>,
) -> Value {
    json!({
        "source_key": format!("{path}:file_tool"),
        "filename": filename,
        "uuid": uuid,
        "path": path,
        "unit_index": Value::Null,
        "unit_type": kind,
        "search_role": "file_tool",
        "display_role_ja": if kind == "directory" { "ディレクトリ" } else { "ファイル" },
        "score": 1.0,
        "relevance": 1.0,
        "match_reason": "file_tool",
        "size": size.unwrap_or(0),
    })
}

/// One card of `present_files`. The inode's id and content version go with
/// it so the card's thumbnail can wait for the worker: a file written in the
/// same turn has none yet, and the worker's `attributes_changed` names the
/// inode (present-files-thumbnail-2026-10-23.md).
pub(super) fn build_presented_file(
    path: &str,
    inode: Option<&Inode>,
    note: &str,
    source: &str,
) -> Value {
    json!({
        "ino": inode.map(|i| i.id),
        "content_version": inode.map(|i| i.content_version),
        "path": path,
        "filename": inode.map(|i| i.name.clone()).unwrap_or_else(|| FsPath::new(path).file_name().and_then(|s| s.to_str()).unwrap_or(path).to_string()),
        "uuid": inode.map(|i| i.file_uuid.as_str()).unwrap_or_default(),
        "kind": inode.map(|i| format!("{:?}", i.kind)).unwrap_or_else(|| "File".to_string()),
        "size": inode.map(|i| i.size).unwrap_or(0),
        "is_dir": inode.map(|i| i.kind == FileKind::Directory).unwrap_or(false),
        "note": if note.trim().is_empty() { String::new() } else { trim_text(note, 240) },
        "source": source,
    })
}

/// What `inspect_file` tells the model: names it can repeat to the user, not
/// numbers. The owner and group are looked up by name (the numeric id only
/// when the name service does not know it), and the blob uuid is left out
/// like everywhere else the model looks (doc-code-mismatches-2026-10-06.md).
pub(super) fn summarize_file(inode: &Inode, path: &str) -> String {
    let owner = users::get_user_by_uid(inode.owner_uid)
        .map(|user| user.name().to_string_lossy().into_owned())
        .unwrap_or_else(|| inode.owner_uid.to_string());
    let group = users::get_group_by_gid(inode.owner_gid)
        .map(|group| group.name().to_string_lossy().into_owned())
        .unwrap_or_else(|| inode.owner_gid.to_string());
    let kind = format!("{:?}", inode.kind).to_lowercase();
    let modified = chrono::DateTime::<chrono::Local>::from(inode.mtime).format("%Y-%m-%d %H:%M:%S");
    format!(
        "path: {path}\nname: {}\nkind: {kind}\nsize: {} bytes\nmodified: {modified}\nowner: {owner}\ngroup: {group}\n",
        inode.name, inode.size,
    )
}

pub(super) fn pending_operation(
    kind: &str,
    args: Value,
    target_path: String,
    target_name: String,
    summary: String,
    warning: &str,
) -> Value {
    json!({
        "operation_id": Uuid::new_v4().simple().to_string(),
        "kind": kind,
        "arguments": args,
        "target": {
            "path": target_path,
            "name": target_name,
        },
        "expected_sha256": "",
        "preview": {
            "summary": summary,
            "warning": warning,
        },
        "created_at": chrono::Utc::now().timestamp(),
    })
}

pub(super) fn set_pending_expected_sha256(pending: &mut Value, expected_sha256: String) {
    if let Some(obj) = pending.as_object_mut() {
        obj.insert(
            "expected_sha256".to_string(),
            Value::String(expected_sha256),
        );
    }
}

pub(super) fn set_pending_expected_absent(pending: &mut Value, expected_absent: bool) {
    if let Some(obj) = pending.as_object_mut() {
        obj.insert("expected_absent".to_string(), Value::Bool(expected_absent));
    }
}

pub(super) fn set_pending_create_plan(pending: &mut Value, create_plan: Value) {
    if let Some(obj) = pending.as_object_mut() {
        obj.insert("create_plan".to_string(), create_plan);
    }
}

pub(super) async fn resolve_inode_by_path(
    state: &ChatContext,
    path: &str,
    uid: u32,
) -> Result<Arc<Inode>, String> {
    lookup_path(state, path, uid).map_err(|missing| missing.to_string())
}

/// Why a path did not resolve: nothing there the caller can see, or the
/// store failing.
#[derive(Debug)]
pub(super) enum PathMissing {
    NotFound(String),
    Failed(String),
}

impl std::fmt::Display for PathMissing {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound(path) => write!(f, "path not found: {path}"),
            Self::Failed(error) => f.write_str(error),
        }
    }
}

/// The inode at `path` as `uid` sees it.
pub(super) fn lookup_path(state: &ChatContext, path: &str, uid: u32) -> Result<Arc<Inode>, PathMissing> {
    let normalized = normalize_virtual_path(path);
    fn failed(error: impl std::fmt::Display) -> PathMissing {
        PathMissing::Failed(error.to_string())
    }
    let root = state
        .app.metadata
        .get_inode(ROOT_INODE)
        .map_err(failed)?
        .ok_or_else(|| PathMissing::Failed("root not found".to_string()))?;
    if normalized == "/" {
        return Ok(root);
    }
    let mut current = root;
    for segment in normalized
        .trim_matches('/')
        .split('/')
        .filter(|s| !s.is_empty())
    {
        let next_id = state
            .app.metadata
            .lookup(current.id, segment)
            .map_err(failed)?
            .ok_or_else(|| PathMissing::NotFound(normalized.clone()))?;
        let next = state
            .app.metadata
            .get_inode(next_id)
            .map_err(failed)?
            .ok_or_else(|| PathMissing::NotFound(normalized.clone()))?;
        // The same words for a name the caller cannot see as for one that
        // is not there: "permission denied" told which names a folder of
        // someone else's held (security-review-fixes-2026-10-07.md SC-55).
        if !check_visible(&state.app, &next, uid) {
            return Err(PathMissing::NotFound(normalized));
        }
        current = next;
    }
    Ok(current)
}

/// A new name that is taken by something the caller cannot see, in a folder
/// it may write: said only there, as a Web upload says it (SC-34, SC-55).
pub(super) fn name_taken_error(path: &str) -> String {
    format!("{path} は使えません。同じ名前のものが既にあります。別の名前を指定してください")
}

/// Visible children of `dir` as tool JSON, at most `limit` of them. The
/// directory's own path is resolved once and each child's path is
/// `dir/name`; resolving every child's path with its own query, and only
/// then truncating, cost a 5,000-entry directory 5,000 lookups for 200
/// lines of output (efficiency-fixes-2026-09-19.md 段 6).
pub(super) async fn list_children_as_values(
    state: &ChatContext,
    dir: &Inode,
    uid: u32,
    limit: usize,
) -> Result<Vec<Value>, String> {
    let dir_path = state.app.metadata.full_path(dir.id)
        .unwrap_or_else(|_| "/".to_string());
    let dir_prefix = if dir_path == "/" {
        String::new()
    } else {
        dir_path.trim_end_matches('/').to_string()
    };
    let mut out = Vec::new();
    for child in state
        .app.metadata
        .get_children_metadata(dir.id)
        .map_err(|e| e.to_string())?
    {
        if out.len() >= limit {
            break;
        }
        let name = child.name.clone();
        {
            if check_visible(&state.app, &child, uid) {
                let path = format!("{dir_prefix}/{name}");
                out.push(json!({
                    "ino": child.id,
                    "parent_ino": child.parent_id,
                    "name": child.name,
                    "kind": format!("{:?}", child.kind),
                    "is_dir": child.kind == FileKind::Directory,
                    "uuid": child.file_uuid,
                    "size": child.size,
                    "path": path,
                }));
            }
        }
    }
    Ok(out)
}

#[derive(Debug, Clone)]
pub(super) struct FileSearchResult {
    pub files: Vec<Value>,
    pub scanned_dirs: usize,
    pub truncated: bool,
}

fn inode_to_file_value(inode: &Inode, path: String) -> Value {
    json!({
        "ino": inode.id,
        "parent_ino": inode.parent_id,
        "name": inode.name.clone(),
        "kind": format!("{:?}", inode.kind),
        "is_dir": inode.kind == FileKind::Directory,
        "uuid": inode.file_uuid,
        "size": inode.size,
        "path": path,
    })
}

pub(super) async fn read_file_content(
    state: &ChatContext,
    inode: &Inode,
    max_chars: usize,
) -> Result<String, String> {
    // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
    let readable = state.app.files.read(inode).ok()
        .ok_or_else(|| "file not found".to_string())?;
    let path = readable.path().to_path_buf();
    let ext = file_ext_lower(&inode.name);
    // Its row by its bytes too: a transport stream named `.ts` is no text.
    let text = crate::common::media_types::ext_info_at_async(&ext, &path)
        .await
        .is_some_and(crate::common::media_types::ExtInfo::is_text);
    if text || inode.name.ends_with(".log") || inode.name.ends_with(".json") {
        return read_text_file_blocking(&path, max_chars);
    }
    // A recording read as text is its container bytes; say what it holds
    // and where its words are instead (chat-media-input-2026-09-25.md 段 0).
    if let Some(overview) = media_overview(state, inode, &path, &display_path_of(state, inode)).await
    {
        return Ok(overview);
    }
    let file = fs::File::open(&path).await.map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    // Bound the in-memory read to avoid OOM on very large files.
    file.take(read_tool_max_file_bytes())
        .read_to_end(&mut buf)
        .await
        .map_err(|e| e.to_string())?;
    Ok(text_from_bytes(&buf, max_chars))
}

/// The path a tool result names a file by, or its bare name when the tree
/// walk fails.
fn display_path_of(state: &ChatContext, inode: &Inode) -> String {
    state.app.metadata.full_path(inode.id).unwrap_or_else(|_| inode.name.clone())
}

/// open_original_file の解析結果。
/// `llm_images` が空でなければ、テキストに加えて base64 画像を
/// tool 結果メッセージとして LLM 入力へ直接添付する。
pub(super) struct OriginalFileContent {
    pub text: String,
    pub llm_images: Vec<String>,
}

pub(super) fn direct_image_input_enabled() -> bool {
    env_opt_out("AI_CHAT_DIRECT_IMAGE_INPUT")
}

pub(super) fn direct_image_max_bytes() -> usize {
    env_usize("AI_CHAT_DIRECT_IMAGE_MAX_BYTES", 20 * 1024 * 1024)
}

/// An image file as `open_original_file` shows it: a converted copy to the
/// model when its row takes images, else the words of a vision model. The
/// storage's file and a file of the conversation (`chat_files`) are one
/// path.
pub(super) async fn analyze_image_at(
    state: &ChatContext,
    uid: u32,
    name: &str,
    path: &FsPath,
    ext: &str,
    query: &str,
    models: &TurnModels,
    language: super::language::Language,
) -> Result<OriginalFileContent, String> {
    let cap = ORIGINAL_IMAGE_MAX_BYTES.max(direct_image_max_bytes() as u64);
    let size = tokio::fs::metadata(path).await.map_err(|error| error.to_string())?.len();
    if size > cap {
        return Err(format!("{size} bytes で、読める上限 ({cap} bytes) を超えています。画像の中身を見るには、縮小したコピーを指定してください"));
    }
    // Not the stored bytes: a copy a converter decoded and encoded again,
    // so the model's server decodes only that (security-review-2026-10-07.md
    // SC-25).
    let copy = super::image_copy::from_file(path, ext)
        .await
        .map_err(|error| format!("画像を読み取れませんでした: {error}"))?;
    if direct_image_input_enabled()
        && copy.bytes.len() <= direct_image_max_bytes()
        && turn_takes_images(state, models).await
    {
        return Ok(OriginalFileContent {
            text: format!(
                "画像 {name} を縮小したコピー ({mime}、長辺 {edge} px まで、{size} bytes) をこの tool 結果に直接添付しました。添付画像を自分の目で確認して判断してください。座標や大きさは元の画像のものではないので、言うときは比率で言ってください。",
                mime = copy.mime,
                edge = super::image_copy::MAX_EDGE,
                size = copy.bytes.len(),
            ),
            llm_images: vec![BASE64_STANDARD.encode(&copy.bytes)],
        });
    }
    let model = resolve_image_model(state, models).await?;
    let prompt = language.image_description_prompt(query);
    let caption = analyze_image(state, &model, uid, &copy.bytes, copy.mime, &prompt).await?;
    Ok(OriginalFileContent {
        text: caption,
        llm_images: Vec::new(),
    })
}

pub(super) async fn analyze_original_file(
    state: &ChatContext,
    uid: u32,
    inode: &Inode,
    query: &str,
    max_chars: usize,
    models: &TurnModels,
    language: super::language::Language,
) -> Result<OriginalFileContent, String> {
    // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
    let readable = state.app.files.read(inode).ok()
        .ok_or_else(|| "file not found".to_string())?;
    let path = readable.path().to_path_buf();
    let ext = file_ext_lower(&inode.name);
    if let Some(overview) = media_overview(state, inode, &path, &display_path_of(state, inode)).await
    {
        return Ok(OriginalFileContent {
            text: overview,
            llm_images: Vec::new(),
        });
    }
    if super::image_copy::can_copy(&ext) {
        return analyze_image_at(state, uid, &inode.name, &path, &ext, query, models, language).await;
    }
    let text = read_text_file_blocking(&path, max_chars)?;
    Ok(OriginalFileContent {
        text,
        llm_images: Vec::new(),
    })
}

pub(super) async fn search_files_impl(
    state: &ChatContext,
    uid: u32,
    query: &str,
    max_results: usize,
    max_scan_dirs: usize,
    max_depth: usize,
    exact_name: bool,
    include_dirs: bool,
) -> Result<FileSearchResult, String> {
    let needle = normalize_file_search_target(query).to_lowercase();
    if needle.is_empty() {
        return Ok(FileSearchResult {
            files: Vec::new(),
            scanned_dirs: 0,
            truncated: false,
        });
    }
    let has_wildcards = needle.contains('*')
        || needle.contains('?')
        || needle.contains('[')
        || needle.contains(']');
    let mut results = Vec::new();
    let mut scanned_dirs = 0usize;
    let mut queue = VecDeque::from([(ROOT_INODE, "/".to_string(), 0usize)]);
    let mut seen_dirs = HashSet::new();

    while !queue.is_empty() && results.len() < max_results && scanned_dirs < max_scan_dirs {
        let Some((ino, path, depth)) = queue.pop_front() else {
            break;
        };
        if !seen_dirs.insert(ino) {
            continue;
        }
        scanned_dirs += 1;

        let Some(dir) = state.app.metadata.get_inode(ino).map_err(|e| e.to_string())? else {
            continue;
        };
        if dir.kind != FileKind::Directory {
            continue;
        }

        let mut children = Vec::new();
        for child in state
            .app.metadata
            .get_children_metadata(dir.id)
            .map_err(|e| e.to_string())?
        {
            if !check_visible(&state.app, &child, uid) {
                continue;
            }
            let child_path = join_virtual_child_path(&path, &child.name);
            children.push((child, child_path));
        }
        children.sort_by(|(left, _), (right, _)| {
            let left_is_file = left.kind != FileKind::Directory;
            let right_is_file = right.kind != FileKind::Directory;
            left_is_file
                .cmp(&right_is_file)
                .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
        });

        for (child, child_path) in children {
            let name_l = child.name.to_lowercase();
            let path_l = child_path.to_lowercase();
            let matched = if exact_name {
                name_l == needle || path_l == needle
            } else if has_wildcards {
                fnmatch_like(&name_l, &needle) || fnmatch_like(&path_l, &needle)
            } else {
                name_l.contains(&needle) || path_l.contains(&needle)
            };

            if matched && (include_dirs || child.kind != FileKind::Directory) {
                results.push(inode_to_file_value(&child, child_path.clone()));
                if results.len() >= max_results {
                    break;
                }
            }

            if child.kind == FileKind::Directory && depth < max_depth {
                queue.push_back((child.id, child_path, depth + 1));
            }
        }
    }

    Ok(FileSearchResult {
        files: results,
        scanned_dirs,
        truncated: !queue.is_empty() || scanned_dirs >= max_scan_dirs,
    })
}

fn normalize_file_search_target(query: &str) -> String {
    normalize_whitespace(query)
        .trim()
        .trim_matches(|ch| matches!(ch, '"' | '\'' | '`'))
        .trim_matches(|ch| {
            matches!(
                ch,
                '「' | '」'
                    | '『'
                    | '』'
                    | '（'
                    | '）'
                    | '('
                    | ')'
                    | '['
                    | ']'
                    | '{'
                    | '}'
                    | '<'
                    | '>'
            )
        })
        .trim()
        .to_string()
}

fn join_virtual_child_path(parent: &str, name: &str) -> String {
    if parent == "/" || parent.is_empty() {
        format!("/{name}")
    } else {
        format!("{}/{}", parent.trim_end_matches('/'), name)
    }
}

pub(super) fn fnmatch_like(text: &str, pattern: &str) -> bool {
    let text_chars = text.chars().collect::<Vec<_>>();
    let pattern_chars = pattern.chars().collect::<Vec<_>>();
    let mut memo = HashMap::new();
    fnmatch_at(&text_chars, &pattern_chars, 0, 0, &mut memo)
}

fn fnmatch_at(
    text: &[char],
    pattern: &[char],
    text_idx: usize,
    pattern_idx: usize,
    memo: &mut HashMap<(usize, usize), bool>,
) -> bool {
    if let Some(value) = memo.get(&(text_idx, pattern_idx)) {
        return *value;
    }

    let matched = if pattern_idx >= pattern.len() {
        text_idx >= text.len()
    } else {
        match pattern[pattern_idx] {
            '*' => {
                let mut next_pattern = pattern_idx + 1;
                while next_pattern < pattern.len() && pattern[next_pattern] == '*' {
                    next_pattern += 1;
                }
                if next_pattern >= pattern.len() {
                    true
                } else {
                    (text_idx..=text.len())
                        .any(|idx| fnmatch_at(text, pattern, idx, next_pattern, memo))
                }
            }
            '?' => {
                text_idx < text.len()
                    && fnmatch_at(text, pattern, text_idx + 1, pattern_idx + 1, memo)
            }
            '[' => {
                if let Some((class, next_pattern)) = parse_char_class(pattern, pattern_idx) {
                    text_idx < text.len()
                        && class.matches(text[text_idx])
                        && fnmatch_at(text, pattern, text_idx + 1, next_pattern, memo)
                } else {
                    text_idx < text.len()
                        && text[text_idx] == '['
                        && fnmatch_at(text, pattern, text_idx + 1, pattern_idx + 1, memo)
                }
            }
            literal => {
                text_idx < text.len()
                    && text[text_idx] == literal
                    && fnmatch_at(text, pattern, text_idx + 1, pattern_idx + 1, memo)
            }
        }
    };
    memo.insert((text_idx, pattern_idx), matched);
    matched
}

#[derive(Debug, Clone)]
struct CharClass {
    negated: bool,
    singles: HashSet<char>,
    ranges: Vec<(char, char)>,
}

impl CharClass {
    fn matches(&self, ch: char) -> bool {
        let matched = self.singles.contains(&ch)
            || self
                .ranges
                .iter()
                .any(|(start, end)| *start <= ch && ch <= *end);
        if self.negated {
            !matched
        } else {
            matched
        }
    }
}

fn parse_char_class(pattern: &[char], start_idx: usize) -> Option<(CharClass, usize)> {
    let mut idx = start_idx + 1;
    if idx >= pattern.len() {
        return None;
    }

    let mut negated = false;
    if pattern[idx] == '!' {
        negated = true;
        idx += 1;
    }

    let mut singles = HashSet::new();
    let mut ranges = Vec::new();
    let mut previous: Option<char> = None;
    let mut has_content = false;
    while idx < pattern.len() {
        let ch = pattern[idx];
        if ch == ']' && has_content {
            if let Some(prev) = previous.take() {
                singles.insert(prev);
            }
            return Some((
                CharClass {
                    negated,
                    singles,
                    ranges,
                },
                idx + 1,
            ));
        }

        if ch == '-' && previous.is_some() && idx + 1 < pattern.len() && pattern[idx + 1] != ']' {
            let start = previous.take().unwrap_or('-');
            let end = pattern[idx + 1];
            if start <= end {
                ranges.push((start, end));
            } else {
                ranges.push((end, start));
            }
            idx += 2;
            has_content = true;
            continue;
        }

        if let Some(prev) = previous.replace(ch) {
            singles.insert(prev);
        }
        has_content = true;
        idx += 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnmatch_like_supports_python_style_wildcards() {
        assert!(fnmatch_like("report-2026.txt", "report-*.txt"));
        assert!(fnmatch_like("/docs/report-7.txt", "*/report-?.txt"));
        assert!(fnmatch_like("photo-a.jpg", "photo-[a-c].jpg"));
        assert!(fnmatch_like("photo-z.jpg", "photo-[!a-c].jpg"));
        assert!(!fnmatch_like("photo-b.jpg", "photo-[!a-c].jpg"));
    }

    #[test]
    fn normalize_file_search_target_strips_ai_wrappers() {
        assert_eq!(
            normalize_file_search_target(" 「 /docs/report.txt 」 "),
            "/docs/report.txt"
        );
        assert_eq!(join_virtual_child_path("/", "docs"), "/docs");
        assert_eq!(
            join_virtual_child_path("/docs", "report.txt"),
            "/docs/report.txt"
        );
    }

    #[test]
    fn inspect_file_names_the_owner_and_hides_the_uuid() {
        let inode = crate::api::test_support::make_inode(9, 1, "a.txt", FileKind::File, 0);
        let text = summarize_file(&inode, "/docs/a.txt");
        assert!(text.contains("path: /docs/a.txt"), "{text}");
        assert!(text.contains("kind: file"), "{text}");
        // uid 0 is root on every system the tests run on.
        assert!(text.contains("owner: root"), "{text}");
        assert!(!text.contains("uuid"), "{text}");
        assert!(!text.contains("uid:"), "{text}");
    }

    #[test]
    fn assert_expected_hash_rejects_changed_text() {
        let expected = sha256_text("before");
        assert!(assert_expected_hash("before", &expected).is_ok());
        assert!(assert_expected_hash("after", &expected).is_err());
        assert!(assert_expected_hash("after", "").is_ok());
    }

    #[test]
    fn edit_replace_rejects_multiple_matches_without_replace_all() {
        let args = json!({"search": "foo", "replace": "bar"});
        let error = prepare_edit_replace_text("foo foo", &args).unwrap_err();
        assert!(error.message.contains("2 箇所"));

        let args = json!({"search": "foo", "replace": "bar", "replace_all": true});
        let outcome = prepare_edit_replace_text("foo foo", &args).unwrap();
        assert_eq!(outcome.text, "bar bar");
        assert_eq!(outcome.replacements, 2);
        assert!(outcome.strategies.is_empty());
    }

    #[test]
    fn edit_replace_recovers_indentation_and_reports_the_strategy() {
        let text = "fn main() {\n    let total = 10;\n    print(total);\n}\n";
        let outcome = prepare_edit_replace_text(
            text,
            &json!({
                "oldString": "let total = 10;\nprint(total);",
                "newString": "let total = 11;\nprint(total);",
            }),
        )
        .unwrap();
        assert_eq!(outcome.text, "fn main() {\n    let total = 11;\n    print(total);\n}\n");
        assert_eq!(outcome.strategies, vec!["indentation"]);

        let ambiguous = prepare_edit_replace_text(
            "a\n  x\nb\n    x\n",
            &json!({"search": "x", "replace": "y"}),
        )
        .unwrap_err();
        assert!(ambiguous.message.contains("2 箇所"), "{ambiguous}");
        assert!(ambiguous.message.contains("2, 4 行目"), "{ambiguous}");

        let all = prepare_edit_replace_text(
            "a\n  x\nb\n    x\n",
            &json!({"search": "x", "replace": "y", "replaceAll": true}),
        )
        .unwrap();
        assert_eq!(all.text, "a\n  y\nb\n    y\n");
        assert_eq!(all.replacements, 2);
    }

    #[test]
    fn pending_diff_and_line_windows() {
        let mut pending = pending_operation("edit_file_replace", json!({}), "/".into(), "a".into(), "s".into(), "w");
        set_pending_diff(&mut pending, "a\nb\n", "a\nB\n");
        assert_eq!(pending["preview"]["added_lines"], 1);
        assert_eq!(pending["preview"]["removed_lines"], 1);
        assert!(pending["preview"]["diff"].as_str().unwrap().contains("-b\n+B"));

        assert_eq!(line_window_from_args(&json!({})).unwrap(), None);
        assert_eq!(
            line_window_from_args(&json!({"start_line": 5, "limit": 3})).unwrap(),
            Some(LineWindow { start: 5, end: Some(7) })
        );
        assert!(line_window_from_args(&json!({"start_line": 5, "end_line": 2})).is_err());

        let text = "one\ntwo\nthree\nfour\n";
        let rendered = render_numbered_lines("/f.txt", text, Some(LineWindow { start: 2, end: Some(3) }), 16_000);
        assert!(rendered.contains("行 2-3 / 全 4 行"));
        assert!(rendered.contains("  2| two\n  3| three\n"));
        assert!(rendered.contains("start_line=4"));
        let cut = render_numbered_lines("/f.txt", text, None, 80);
        assert!(cut.contains("max_chars"), "{cut}");
        assert!(render_numbered_lines("/f.txt", text, Some(LineWindow { start: 9, end: None }), 100).contains("超えています"));
    }

    #[test]
    fn edit_replace_preserves_search_and_replace_spaces() {
        let args = json!({"search": "  padded  ", "replace": "  changed  "});
        let outcome = prepare_edit_replace_text("x  padded  y", &args).unwrap();
        assert_eq!(outcome.text, "x  changed  y");
        assert_eq!(outcome.replacements, 1);
    }

    #[test]
    fn edit_replace_applies_multiple_patch_blocks_in_order() {
        let patch = "\
<<<<<<< SEARCH
alpha = 1
=======
alpha = 10
>>>>>>> REPLACE
<<<<<<< SEARCH
beta = 2
=======
beta = 20
>>>>>>> REPLACE";
        let args = json!({"patch": patch});
        let outcome = prepare_edit_replace_text("alpha = 1\nbeta = 2\n", &args).unwrap();
        assert_eq!(outcome.text, "alpha = 10\nbeta = 20\n");
        assert_eq!(outcome.replacements, 2);
    }

    #[test]
    fn edit_replace_rejects_empty_search_missing_match_and_noop() {
        assert!(
            prepare_edit_replace_text("text", &json!({"search": "", "replace": "x"}))
                .unwrap_err()
                .message
                .contains("空です")
        );
        assert!(
            prepare_edit_replace_text("text", &json!({"search": "missing", "replace": "x"}))
                .unwrap_err()
                .message
                .contains("見つかりません")
        );
        assert!(
            prepare_edit_replace_text("text", &json!({"search": "text", "replace": "text"}))
                .unwrap_err()
                .message
                .contains("同じです")
        );
    }

    #[test]
    fn search_mismatch_hint_detects_indentation_difference() {
        let text = "fn main() {\n    let value = 1;\n    println!(\"{value}\");\n}\n";
        let hint = search_mismatch_hint(text, "let value = 1;\nprintln!(\"{value}\");").unwrap();
        assert!(hint.contains("空白/インデント"));
        assert!(hint.contains("    let value = 1;"));
    }

    #[test]
    fn search_mismatch_hint_points_to_similar_line() {
        let text = "alpha\nconst MAX_RETRY_COUNT: usize = 3;\nomega\n";
        let hint = search_mismatch_hint(text, "const MAX_RETRY_COUNT: usize = 5;");
        let hint = hint.unwrap();
        assert!(hint.contains("2行目付近") || hint.contains("MAX_RETRY_COUNT"));
    }

    #[test]
    fn edit_replace_missing_match_includes_hint() {
        let text = "fn main() {\n    let total = 10;\n}\n";
        let error = prepare_edit_replace_text(
            text,
            &json!({"search": "let total = 99;", "replace": "let total = 0;"}),
        )
        .unwrap_err();
        assert!(error.message.contains("見つかりません"));
        assert!(error.message.contains("let total = 10;"));
    }

    /// SE-67: a SEARCH that does not match a big file used to be matched at
    /// every start position with no bound on the work (strategy 2 alone is
    /// file lines x search lines), on whichever tokio worker ran the turn.
    #[test]
    fn edit_replace_gives_up_when_the_match_work_is_over_the_limit() {
        let text = "a\n".repeat(200_000);
        let search = "z\n".repeat(200);
        let error = prepare_edit_replace_text(&text, &json!({"search": search, "replace": "x"}))
            .unwrap_err();
        assert!(error.message.contains("作業量"), "{}", error.message);
        // The sentence a row whose reads wait for a click gets holds nothing
        // of the file (SD-66), the work limit's included.
        assert_eq!(error.without_file(), EDIT_NOT_APPLIED);
    }

    /// The hint after a miss is held to a budget too: a file whose likely
    /// place is far down gets its hint with room enough, and nothing (not a
    /// partial scan's guess) when the budget runs out first.
    #[test]
    fn the_hint_after_a_miss_stops_at_its_limit() {
        let text = format!("{}  b\n  c\n", "x\n".repeat(5_000));
        let hint = search_mismatch_hint(&text, "b\nc").expect("room enough");
        assert!(hint.contains("5001"), "{hint}");
        assert_eq!(search_mismatch_hint_within(&text, "b\nc", 2_000), None);
        // The second scan (the nearest line) is held to it as well.
        let text = format!("{}const MAX_RETRY_COUNT: usize = 3;\n", "x\n".repeat(5_000));
        let search = "const MAX_RETRY_COUNT: usize = 5;";
        assert!(search_mismatch_hint_within(&text, search, 1_000_000).is_some());
        assert_eq!(search_mismatch_hint_within(&text, search, 15_000), None);
    }

    /// SE-67: the blocks of one edit share a budget. Each block below finds
    /// its place only after a whole-file scan (the indentation differs), as
    /// the one before did, and a patch of hundreds of them used to get a
    /// full budget for every block.
    #[test]
    fn the_blocks_of_one_edit_share_one_budget() {
        let text = format!("{}  b0\n  c0\n", "x\n".repeat(300_000));
        let block = |n: usize| (format!("b{n}\nc{n}"), format!("b{}\nc{}", n + 1, n + 1));
        let few = (0..3).map(block).collect::<Vec<_>>();
        let done = apply_edit_replace_blocks(&text, &few, false).unwrap();
        assert!(done.text.ends_with("  b3\n  c3\n"), "{}", &done.text[done.text.len() - 20..]);
        let many = (0..EDIT_BLOCKS_MAX).map(block).collect::<Vec<_>>();
        let error = apply_edit_replace_blocks(&text, &many, false).unwrap_err();
        assert!(error.message.contains("作業量"), "{}", error.message);
        assert_eq!(error.without_file(), EDIT_NOT_APPLIED);
    }

    /// SE-67: an edit holds so many blocks, and does not grow the text past
    /// what a file may be to be edited.
    #[test]
    fn an_edit_has_a_number_of_blocks_and_a_size_to_grow_to() {
        let text = "a\n".repeat(10);
        let blocks = (0..=EDIT_BLOCKS_MAX).map(|n| (format!("a{n}"), "b".to_string())).collect::<Vec<_>>();
        let error = apply_edit_replace_blocks(&text, &blocks, false).unwrap_err();
        assert!(error.message.contains(&EDIT_BLOCKS_MAX.to_string()), "{}", error.message);
        // One character in a million places, each made a kilobyte.
        let text = "a".repeat(1_000_000);
        let error = apply_edit_replace_blocks(&text, &[("a".to_string(), "b".repeat(1_024))], true).unwrap_err();
        assert!(error.message.contains("上限"), "{}", error.message);
        assert_eq!(error.without_file(), EDIT_NOT_APPLIED);
    }

    /// SE-67: with replace_all, every hit is put in by one pass over the
    /// text. Each one was spliced into the string in place, moving the rest
    /// of it every time: hits x file size for a one-character SEARCH.
    #[test]
    fn replacing_every_hit_does_not_move_the_text_once_per_hit() {
        let text = "a\n".repeat(600_000);
        let blocks = [("a".to_string(), "bb".to_string())];
        let started = std::time::Instant::now();
        let done = apply_edit_replace_blocks(&text, &blocks, true).unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(3), "took {:?}", started.elapsed());
        assert_eq!(done.replacements, 600_000);
        assert_eq!(done.text, "bb\n".repeat(600_000));
        // Loose hits keep their own replacement, and the text between them.
        let text = "  x\n  y\nkeep\n  x\n  y\nkeep\n";
        let done = apply_edit_replace_blocks(text, &[("x\ny".to_string(), "p\nq".to_string())], true).unwrap();
        assert_eq!(done.strategies, ["indentation"]);
        assert_eq!(done.text, "  p\n  q\nkeep\n  p\n  q\nkeep\n");
    }

    /// The match runs on the blocking pool: with one worker and a match
    /// that takes a while, another task on the runtime still gets its turn.
    /// The call is made from a task of the runtime, as a turn makes it: a
    /// test body runs on the test's own thread, where a match that holds
    /// its thread holds nothing the ticker needs.
    #[tokio::test(flavor = "multi_thread", worker_threads = 1)]
    async fn the_match_does_not_hold_a_runtime_worker() {
        let text = Arc::new("a\n".repeat(100_000));
        let args = json!({"search": "z\n".repeat(120), "replace": "x"});
        let ticks = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = Arc::clone(&ticks);
        let ticker = tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
                counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        });
        // The ticker is running on the worker before the match starts.
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let started = std::time::Instant::now();
        let before = ticks.load(std::sync::atomic::Ordering::SeqCst);
        let outcome = tokio::spawn(prepare_edit_replace_text_blocking(text, args)).await.unwrap();
        let during = ticks.load(std::sync::atomic::Ordering::SeqCst) - before;
        let took = started.elapsed();
        ticker.abort();
        assert!(outcome.is_err());
        // About one tick per 5 ms of the match; a held worker gives one.
        assert!(took > std::time::Duration::from_millis(40), "the match was too short to tell: {took:?}");
        assert!(during >= 3, "{during} ticks in {took:?}");
    }

    #[test]
    fn edit_lines_expected_text_guards_line_drift() {
        let text = "one\ntwo\nthree\n";
        let ok = prepare_edit_lines_text(
            text,
            &json!({"start_line": 2, "end_line": 2, "replacement": "TWO", "expected_text": "two"}),
        );
        assert!(ok.is_ok());

        let error = prepare_edit_lines_text(
            text,
            &json!({"start_line": 2, "end_line": 2, "replacement": "TWO", "expected_text": "three"}),
        )
        .unwrap_err();
        assert!(error.message.contains("expected_text"));
        assert!(error.message.contains("two"));
    }

    #[test]
    fn edit_lines_preserves_crlf_and_defaults_end_line() {
        let args = json!({"start_line": 2, "replacement": "B"});
        let (updated, start, end) = prepare_edit_lines_text("a\r\nb\r\nc\r\n", &args).unwrap();
        assert_eq!(updated, "a\r\nB\r\nc\r\n");
        assert_eq!((start, end), (2, 2));
    }

    #[test]
    fn edit_lines_rejects_out_of_range_and_noop() {
        assert!(prepare_edit_lines_text(
            "a\nb\n",
            &json!({"start_line": 3, "end_line": 3, "replacement": "x"})
        )
        .unwrap_err()
        .message
        .contains("行範囲"));
        assert!(prepare_edit_lines_text(
            "a\n",
            &json!({"start_line": 1, "end_line": 1, "replacement": "a\n"})
        )
        .unwrap_err()
        .message
        .contains("同じです"));
    }

    /// SD-66: every way an edit can miss because of what the file holds has
    /// the one fixed sentence for a row whose reads wait for a click, with
    /// none of the file's text, line numbers or counts; a failure that says
    /// nothing of the file (a missing argument, an empty search) has none.
    #[test]
    fn a_miss_of_the_file_has_one_sentence_that_holds_nothing_of_it() {
        let text = "給与 900 万円\n賞与 100 万円\n給与 900 万円\n";
        let replace = |args: Value| prepare_edit_replace_text(text, &args).unwrap_err();
        let lines = |args: Value| prepare_edit_lines_text(text, &args).unwrap_err();
        let misses = [
            replace(json!({"search": "給与 800 万円", "replace": "x"})),
            replace(json!({"search": "給与 900 万円", "replace": "x"})),
            replace(json!({"search": "賞与 100 万円", "replace": "賞与 100 万円"})),
            replace(json!({"search": "万円", "replace": "x"})),
            lines(json!({"start_line": 2, "end_line": 2, "replacement": "x", "expected_text": "給与 900 万円"})),
            lines(json!({"start_line": 9, "end_line": 9, "replacement": "x"})),
            lines(json!({"start_line": 2, "end_line": 2, "replacement": "賞与 100 万円\n"})),
            prepare_edit_lines_text("", &json!({"start": 3, "replacement": "x"})).unwrap_err(),
        ];
        for miss in &misses[..] {
            assert_eq!(miss.file_free, Some(EDIT_NOT_APPLIED), "{}", miss.message);
            assert_eq!(miss.without_file(), EDIT_NOT_APPLIED);
        }
        // The kinds the message tells apart are not told apart by the sentence.
        assert!(misses[0].message != misses[1].message);
        assert!(!EDIT_NOT_APPLIED.chars().any(|c| c.is_ascii_digit()));
        assert!(!EDIT_NOT_APPLIED.contains("給与"));
        // These say nothing of the file.
        for plain in [
            replace(json!({"search": "", "replace": "x"})),
            replace(json!({"replace": "x"})),
            lines(json!({"start_line": 0, "replacement": "x"})),
        ] {
            assert_eq!(plain.file_free, None, "{}", plain.message);
            assert_eq!(plain.without_file(), plain.message);
        }
    }

    #[test]
    fn edit_lines_allows_empty_file_start_line_one() {
        let (updated, start, end) =
            prepare_edit_lines_text("", &json!({"start": 1, "replacement": "hello"})).unwrap();
        assert_eq!(updated, "hello");
        assert_eq!((start, end), (1, 1));
        assert!(
            prepare_edit_lines_text("", &json!({"start": 2, "replacement": "hello"}))
                .unwrap_err()
                .message
                .contains("空ファイル")
        );
    }

    #[test]
    fn ytdlp_url_helpers_extract_and_block_private_hosts() {
        assert_eq!(
            extract_http_url("確認: https://example.com/watch?v=1）。"),
            Some("https://example.com/watch?v=1".to_string())
        );
        assert!(!is_public_address("127.0.0.1".parse().unwrap()));
        assert!(!is_public_address("10.0.0.1".parse().unwrap()));
        assert!(!is_public_address("::1".parse().unwrap()));
        assert!(is_public_address("93.184.216.34".parse().unwrap()));
    }

    #[test]
    fn ffmpeg_normalizers_match_python_aliases() {
        assert_eq!(normalize_ffmpeg_target_format("jpeg").unwrap(), "jpg");
        assert_eq!(normalize_ffmpeg_target_format(".MP4").unwrap(), "mp4");
        assert!(normalize_ffmpeg_target_format("exe").is_err());
        assert_eq!(
            normalize_ffmpeg_quality(Some(&Value::String("高品質".to_string()))),
            Some("high".to_string())
        );
        assert_eq!(
            normalize_ffmpeg_quality(Some(&Value::String("標準".to_string()))),
            Some("medium".to_string())
        );
    }

    #[test]
    fn presented_file_names_the_inode_and_its_version() {
        let now = std::time::SystemTime::UNIX_EPOCH;
        let inode = Inode {
            id: 42,
            parent_id: 1,
            name: "graph.png".to_string(),
            kind: FileKind::File,
            owner_uid: 1000,
            owner_gid: 1000,
            mode: 0o644,
            acl: Default::default(),
            file_uuid: "uuid-42".to_string(),
            size: 10,
            content_version: 3,
            mount_id: crate::common::inode::NATIVE_MOUNT,
            atime: now,
            mtime: now,
            ctime: now,
            crtime: now,
            nlink: 1,
            xattrs: Default::default(),
            symlink_target: None,
        };
        let item = build_presented_file("/work/graph.png", Some(&inode), "", "present_files");
        assert_eq!(item.get("ino").and_then(Value::as_u64), Some(42));
        assert_eq!(item.get("content_version").and_then(Value::as_u64), Some(3));
        let missing = build_presented_file("/work/none.png", None, "", "present_files");
        assert!(missing.get("ino").is_some_and(Value::is_null));
    }

    #[test]
    fn presented_file_keeps_note_and_source() {
        let note = "a".repeat(300);
        let item = build_presented_file("/docs/report.txt", None, &note, "present_files");
        assert_eq!(
            item.get("path").and_then(Value::as_str),
            Some("/docs/report.txt")
        );
        assert_eq!(
            item.get("source").and_then(Value::as_str),
            Some("present_files")
        );
        assert_eq!(
            item.get("note")
                .and_then(Value::as_str)
                .map(|value| value.chars().count()),
            Some(240)
        );
    }
}

pub(super) fn parse_string_list(value: Option<&Value>) -> Vec<String> {
    let mut out = Vec::new();
    match value {
        Some(Value::String(s)) => {
            let s = normalize_whitespace(s);
            if !s.is_empty() {
                out.push(s);
            }
        }
        Some(Value::Array(items)) => {
            for item in items {
                if let Some(s) = item.as_str() {
                    let s = normalize_whitespace(s);
                    if !s.is_empty() {
                        out.push(s);
                    }
                }
            }
        }
        _ => {}
    }
    out
}

pub(super) fn parse_source_values(value: Option<&Value>) -> Vec<String> {
    fn collect(value: &Value, out: &mut Vec<String>) {
        match value {
            Value::String(s) => {
                let s = normalize_whitespace(s);
                if !s.is_empty() {
                    out.push(s);
                }
            }
            Value::Array(items) => {
                for item in items {
                    collect(item, out);
                }
            }
            Value::Object(map) => {
                for key in ["path", "target", "source"] {
                    if let Some(item) = map.get(key) {
                        collect(item, out);
                        return;
                    }
                }
            }
            _ => {}
        }
    }

    let mut out = Vec::new();
    if let Some(value) = value {
        collect(value, &mut out);
    }
    out
}

pub(super) fn as_bool(value: Option<&Value>) -> Option<bool> {
    value.and_then(|v| match v {
        Value::Bool(b) => Some(*b),
        Value::String(s) => {
            let text = s.trim().to_ascii_lowercase();
            match text.as_str() {
                "1" | "true" | "yes" | "y" | "on" | "はい" | "実行" => Some(true),
                "0" | "false" | "no" | "n" | "off" | "いいえ" => Some(false),
                _ => None,
            }
        }
        _ => None,
    })
}

pub(super) fn as_usize(value: Option<&Value>, default: usize) -> usize {
    value
        .and_then(|v| match v {
            Value::Number(n) => n.as_u64().and_then(|v| usize::try_from(v).ok()),
            Value::String(s) => s.trim().parse::<usize>().ok(),
            _ => None,
        })
        .unwrap_or(default)
}

pub(super) fn as_i64(value: Option<&Value>, default: i64) -> i64 {
    value.and_then(Value::as_i64).unwrap_or(default)
}

pub(super) fn query_text_from_value(args: &Value) -> String {
    args.get("query")
        .and_then(Value::as_str)
        .or_else(|| args.get("q").and_then(Value::as_str))
        .unwrap_or("")
        .to_string()
}

pub(super) fn field_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

pub(super) fn field_str_any<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|key| field_str(value, key))
}

/// A file's new content, exactly as the model gave it (the first of the
/// usual names that is a string). `field_str` trims, which took away a first
/// line's indent, leading blank lines and the final newline (PA-119).
pub(super) fn file_content_arg(args: &Value) -> &str {
    ["content", "new_content", "text"]
        .iter()
        .find_map(|key| args.get(*key).and_then(Value::as_str))
        .unwrap_or("")
}

pub(super) fn parse_match_mode(value: Option<&Value>) -> bool {
    matches!(
        value
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "all" | "and"
    )
}

pub(super) fn build_person_value(person: &crate::stores::photo_store::PhotoPerson) -> Value {
    json!({
        "id": person.id,
        "display_name": person.display_name,
        "normalized_name": person.normalized_name,
        "aliases": person.aliases,
        "primary_cluster_id": person.primary_cluster_id,
        "representative_face_id": person.representative_face_id,
        "cluster_ids": person.cluster_ids,
        "asset_count": person.asset_count,
        "face_count": person.face_count,
        "created_at": person.created_at,
        "updated_at": person.updated_at,
    })
}

#[cfg(test)]
mod read_capped_tests {
    use super::*;

    #[tokio::test]
    async fn a_file_over_the_cap_is_refused_before_it_is_read() {
        let dir = std::env::temp_dir().join(format!("read-capped-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("f.bin");
        std::fs::write(&path, vec![7u8; 100]).unwrap();
        assert_eq!(read_capped(&path, 100).await.unwrap().len(), 100);
        let err = read_capped(&path, 99).await.unwrap_err();
        assert!(err.contains("100 bytes"), "{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod line_rule_tests {
    use super::*;

    /// PA-117: a SEARCH found only loosely (here at another indent) whose
    /// REPLACE ends with a newline, like the SEARCH, adds no blank line.
    #[test]
    fn a_loose_match_does_not_add_a_blank_line() {
        let text = "fn main() {\n        let a = 1;\n        let b = 2;\n}\n";
        let blocks = vec![("let a = 1;\nlet b = 2;\n".to_string(), "let a = 10;\nlet b = 20;\n".to_string())];
        let outcome = apply_edit_replace_blocks(text, &blocks, false).unwrap();
        assert_eq!(outcome.text, "fn main() {\n        let a = 10;\n        let b = 20;\n}\n");
    }

    /// PA-118: edit_file_lines takes the line numbers read_file shows, also
    /// in a file with a lone `\r` in a line.
    #[test]
    fn edit_lines_numbers_lines_as_read_file_does() {
        let text = "one\ntwo\rstill two\nthree\n";
        let shown = render_numbered_lines("/f.txt", text, None, 10_000);
        assert!(shown.contains("  3| three"), "{shown}");
        let edited = replace_line_range(text, 3, 3, "THREE").unwrap();
        assert_eq!(edited, "one\ntwo\rstill two\nTHREE\n");
    }

    /// PA-119: replacing the last line keeps the file's final newline, and
    /// the new content of write_file is not trimmed.
    #[test]
    fn the_final_newline_and_the_first_indent_stay() {
        assert_eq!(replace_line_range("a\nb\n", 2, 2, "B").unwrap(), "a\nB\n");
        assert_eq!(replace_line_range("a\nb", 2, 2, "B").unwrap(), "a\nB", "none was there");
        let args = serde_json::json!({"content": "    indented\n\nlast\n"});
        assert_eq!(file_content_arg(&args), "    indented\n\nlast\n");
        assert_eq!(file_content_arg(&serde_json::json!({})), "");
    }
}
