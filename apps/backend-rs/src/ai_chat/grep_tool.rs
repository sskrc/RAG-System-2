//! `grep_files`: regular-expression search over file bodies
//! (chat-agent-upgrade-2026-09-20.md).
//!
//! `search_rag` is a vector search and `search_files` looks at names; neither
//! finds an identifier, a config key or a fixed phrase in a file that is not
//! indexed yet. This walks the virtual tree the way `search_files_impl` does
//! (breadth first, `check_visible` on every entry) and reads text files up
//! to the edit-tool size cap, so the result lines (`path:line: text`) can be
//! fed straight into `read_file` (`start_line`) or `edit_file_lines`.
//!
//! Bounded on every axis: files scanned, depth, results, and wall time, and
//! the whole walk runs on a blocking thread because it is disk-bound.

use super::*;

pub(super) const GREP_TOOL_NAME: &str = "grep_files";

const DEFAULT_MAX_RESULTS: usize = 50;
const MAX_RESULTS_CAP: usize = 200;
const DEFAULT_MAX_FILES: usize = 1_500;
const MAX_FILES_CAP: usize = 5_000;
const DEFAULT_MAX_DEPTH: usize = 16;
const DEFAULT_TIME_BUDGET_MS: u64 = 8_000;
const LINE_PREVIEW_CHARS: usize = 200;

pub(super) fn grep_tool_definition() -> ToolDef {
    tool_def_schema(
        GREP_TOOL_NAME,
        "ファイル本文を正規表現で検索します (grep 相当)。識別子・設定キー・固定の文言など、探す字句が分かっているときは search_rag ではなくこちらを使ってください。結果は「path:行番号: 行」で返り、その行番号は read_file の start_line / edit_file_lines にそのまま使えます。path にディレクトリを指定すると配下を再帰的に走査し、glob でファイル名を絞れます (例: *.md)。",
        object_schema(
            json!({
                "pattern": {"type": "string", "description": "正規表現 (Rust regex)。無効な正規表現は文字列として扱う"},
                "path": {"type": "string", "description": "/ から始まる検索起点 (ディレクトリまたはファイル)。省略時 /"},
                "glob": {"type": "string", "description": "ファイル名のワイルドカード (例: *.rs, config.*)"},
                "case_sensitive": {"type": "boolean", "description": "既定 false"},
                "max_results": {"type": "integer", "minimum": 1, "maximum": 200},
                "max_files": {"type": "integer", "minimum": 1, "maximum": 5000},
                "max_depth": {"type": "integer", "minimum": 0, "maximum": 64},
                "context_lines": {"type": "integer", "minimum": 0, "maximum": 3, "description": "一致行の前後に付ける行数"},
            }),
            &["pattern"],
        ),
        ToolKind::GrepFiles,
        None,
    )
}

#[derive(Debug, Default)]
pub(super) struct GrepStats {
    pub files_scanned: usize,
    pub files_matched: usize,
    pub dirs_scanned: usize,
    pub truncated: bool,
    pub timed_out: bool,
    pub literal: bool,
    pub elapsed_ms: u128,
}

#[derive(Debug, Clone)]
pub(super) struct GrepHit {
    pub path: String,
    pub name: String,
    pub uuid: Option<String>,
    pub size: u64,
    pub line: usize,
    pub text: String,
    pub before: Vec<String>,
    pub after: Vec<String>,
}

pub(super) struct GrepOptions {
    pub pattern: String,
    pub root: String,
    pub glob: Option<String>,
    pub case_sensitive: bool,
    pub max_results: usize,
    pub max_files: usize,
    pub max_depth: usize,
    pub context_lines: usize,
}

impl GrepOptions {
    pub(super) fn from_args(args: &Value) -> Result<Self, String> {
        let pattern = field_str_any(args, &["pattern", "query", "regex"])
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .ok_or_else(|| "pattern is required".to_string())?
            .to_string();
        Ok(Self {
            pattern,
            root: field_str_any(args, &["path", "target", "directory", "dir"])
                .map(normalize_virtual_path)
                .unwrap_or_else(|| "/".to_string()),
            glob: field_str_any(args, &["glob", "include", "file_pattern"])
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(|value| value.to_lowercase()),
            case_sensitive: as_bool(args.get("case_sensitive")).unwrap_or(false),
            max_results: as_usize(args.get("max_results"), DEFAULT_MAX_RESULTS)
                .clamp(1, MAX_RESULTS_CAP),
            max_files: as_usize(args.get("max_files"), DEFAULT_MAX_FILES).clamp(1, MAX_FILES_CAP),
            max_depth: as_usize(args.get("max_depth"), DEFAULT_MAX_DEPTH).clamp(0, 64),
            context_lines: as_usize(args.get("context_lines"), 0).clamp(0, 3),
        })
    }
}

/// The regex for `pattern`, or the pattern as a literal when it is not a
/// valid regex (the model often means the literal anyway).
pub(super) fn build_regex(pattern: &str, case_sensitive: bool) -> (regex::Regex, bool) {
    let compile = |source: &str| {
        regex::RegexBuilder::new(source)
            .case_insensitive(!case_sensitive)
            .size_limit(1 << 20)
            .build()
    };
    match compile(pattern) {
        Ok(regex) => (regex, false),
        Err(_) => (
            compile(&regex::escape(pattern)).expect("escaped pattern compiles"),
            true,
        ),
    }
}

fn grep_time_budget() -> Duration {
    Duration::from_millis(crate::common::env::env_u64(
        "AI_GREP_TOOL_TIME_BUDGET_MS",
        DEFAULT_TIME_BUDGET_MS,
    ))
}

fn file_is_greppable(inode: &Inode) -> bool {
    if inode.kind == FileKind::Directory || inode.size > edit_tool_max_file_bytes() {
        return false;
    }
    let ext = file_ext_lower(&inode.name);
    is_text_extension(&ext)
        || ext.is_empty() && matches!(
            inode.name.as_str(),
            "Dockerfile" | "Makefile" | "LICENSE" | "README" | "CHANGELOG" | ".env.example" | ".gitignore"
        )
}

/// Scans `text` for `regex`, appending hits until `budget` is spent.
pub(super) fn scan_text(
    regex: &regex::Regex,
    text: &str,
    context_lines: usize,
    budget: usize,
    make_hit: impl Fn(usize, String, Vec<String>, Vec<String>) -> GrepHit,
    hits: &mut Vec<GrepHit>,
) -> usize {
    if budget == 0 {
        return 0;
    }
    let lines = super::lines::lines(text);
    let mut added = 0usize;
    for (index, line) in lines.iter().enumerate() {
        if !regex.is_match(line) {
            continue;
        }
        let before = lines[index.saturating_sub(context_lines)..index]
            .iter()
            .map(|value| trim_text(value, LINE_PREVIEW_CHARS))
            .collect();
        let after = lines[(index + 1).min(lines.len())..(index + 1 + context_lines).min(lines.len())]
            .iter()
            .map(|value| trim_text(value, LINE_PREVIEW_CHARS))
            .collect();
        hits.push(make_hit(index + 1, trim_text(line, LINE_PREVIEW_CHARS), before, after));
        added += 1;
        if added >= budget {
            break;
        }
    }
    added
}

fn walk_and_grep(
    state: Arc<ApiState>,
    uid: u32,
    root: Arc<Inode>,
    root_path: String,
    options: &GrepOptions,
) -> Result<(Vec<GrepHit>, GrepStats), String> {
    let started = Instant::now();
    let budget = grep_time_budget();
    let (regex, literal) = build_regex(&options.pattern, options.case_sensitive);
    let mut stats = GrepStats {
        literal,
        ..GrepStats::default()
    };
    let mut hits: Vec<GrepHit> = Vec::new();

    let grep_file = |inode: &Inode, path: &str, hits: &mut Vec<GrepHit>, stats: &mut GrepStats| {
        if !file_is_greppable(inode) {
            return;
        }
        let Some(uuid) = inode.file_uuid.as_deref() else {
            return;
        };
        // As its backend opened it (security-review-fixes-2026-10-06.md SR-91).
        let Some(readable) =
            crate::storage::local_read::local_read(&state.storage, state.metadata.as_ref(), Some(uuid), inode.id)
        else {
            return;
        };
        let read_path = readable.path();
        let Ok(bytes) = std::fs::read(read_path) else {
            return;
        };
        stats.files_scanned += 1;
        let text = String::from_utf8_lossy(&bytes);
        let remaining = options.max_results.saturating_sub(hits.len());
        let (path_owned, name_owned, uuid_owned, size) = (
            path.to_string(),
            inode.name.clone(),
            inode.file_uuid.clone(),
            inode.size,
        );
        let added = scan_text(
            &regex,
            &text,
            options.context_lines,
            remaining,
            |line, text, before, after| GrepHit {
                path: path_owned.clone(),
                name: name_owned.clone(),
                uuid: uuid_owned.clone(),
                size,
                line,
                text,
                before,
                after,
            },
            hits,
        );
        if added > 0 {
            stats.files_matched += 1;
        }
    };

    if root.kind != FileKind::Directory {
        grep_file(root.as_ref(), &root_path, &mut hits, &mut stats);
        stats.elapsed_ms = started.elapsed().as_millis();
        return Ok((hits, stats));
    }

    let mut queue: VecDeque<(Arc<Inode>, String, usize)> = VecDeque::from([(root, root_path, 0usize)]);
    let mut seen_dirs: HashSet<u64> = HashSet::new();
    while let Some((dir, dir_path, depth)) = queue.pop_front() {
        if hits.len() >= options.max_results || stats.files_scanned >= options.max_files {
            stats.truncated = true;
            break;
        }
        if started.elapsed() > budget {
            stats.timed_out = true;
            stats.truncated = true;
            break;
        }
        if !seen_dirs.insert(dir.id) {
            continue;
        }
        stats.dirs_scanned += 1;
        let mut children = state
            .metadata
            .get_children_metadata(dir.id)
            .map_err(|error| error.to_string())?
            .into_iter()
            .filter(|child| check_visible(&state, child, uid))
            .collect::<Vec<_>>();
        children.sort_by(|left, right| {
            let left_is_file = left.kind != FileKind::Directory;
            let right_is_file = right.kind != FileKind::Directory;
            right_is_file
                .cmp(&left_is_file)
                .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
        });
        for child in children {
            let child_path = if dir_path == "/" {
                format!("/{}", child.name)
            } else {
                format!("{}/{}", dir_path.trim_end_matches('/'), child.name)
            };
            if child.kind == FileKind::Directory {
                if depth < options.max_depth {
                    queue.push_back((child, child_path, depth + 1));
                }
                continue;
            }
            if let Some(glob) = options.glob.as_deref() {
                let name_l = child.name.to_lowercase();
                if !fnmatch_like(&name_l, glob) && !fnmatch_like(&child_path.to_lowercase(), glob) {
                    continue;
                }
            }
            if hits.len() >= options.max_results || stats.files_scanned >= options.max_files {
                stats.truncated = true;
                break;
            }
            if started.elapsed() > budget {
                stats.timed_out = true;
                stats.truncated = true;
                break;
            }
            grep_file(child.as_ref(), &child_path, &mut hits, &mut stats);
        }
    }
    if !queue.is_empty() {
        stats.truncated = true;
    }
    stats.elapsed_ms = started.elapsed().as_millis();
    Ok((hits, stats))
}

/// Text the model reads for the hits.
pub(super) fn format_hits(options: &GrepOptions, hits: &[GrepHit], stats: &GrepStats) -> String {
    let mut lines = vec![format!(
        "grep_files: pattern={} path={}{}{}",
        options.pattern,
        options.root,
        options
            .glob
            .as_deref()
            .map(|glob| format!(" glob={glob}"))
            .unwrap_or_default(),
        if stats.literal {
            " (正規表現として無効だったため文字列として検索)"
        } else {
            ""
        }
    )];
    lines.push(format!(
        "走査: ディレクトリ {} / ファイル {} / 一致ファイル {} / 一致行 {}",
        stats.dirs_scanned,
        stats.files_scanned,
        stats.files_matched,
        hits.len()
    ));
    if stats.timed_out {
        lines.push("注記: 時間上限に達したため結果は一部です。path や glob で範囲を絞ってください。".to_string());
    } else if stats.truncated {
        lines.push("注記: 上限に達したため結果は一部です。path / glob / max_results で絞るか広げてください。".to_string());
    }
    if hits.is_empty() {
        lines.push("一致する行はありませんでした。".to_string());
    }
    for hit in hits {
        for (offset, before) in hit.before.iter().enumerate() {
            let line_no = hit.line.saturating_sub(hit.before.len() - offset);
            lines.push(format!("{}-{}- {}", hit.path, line_no, before));
        }
        lines.push(format!("{}:{}: {}", hit.path, hit.line, hit.text));
        for (offset, after) in hit.after.iter().enumerate() {
            lines.push(format!("{}-{}- {}", hit.path, hit.line + offset + 1, after));
        }
    }
    lines.join("\n")
}

pub(super) async fn grep_files_impl(
    state: &Arc<ApiState>,
    uid: u32,
    args: &Value,
    call_id: &str,
    step: usize,
) -> Result<ToolResult, String> {
    let options = GrepOptions::from_args(args)?;
    let root = resolve_inode_by_path(state, &options.root, uid).await?;
    let root_path = crate::util::get_full_path(state.metadata.as_ref(), root.id)
        .map(|path| normalize_virtual_path(&path))
        .unwrap_or_else(|_| options.root.clone());
    let state_for_walk = state.clone();
    let ((hits, stats), options) = tokio::task::spawn_blocking(move || {
        let found = walk_and_grep(state_for_walk, uid, root, root_path, &options)?;
        Ok::<_, String>((found, options))
    })
    .await
    .map_err(|error| format!("grep task failed: {error}"))??;
    let content = format_hits(&options, &hits, &stats);
    let mut result = ToolResult::ok(GREP_TOOL_NAME, call_id, step, content);
    let mut seen = HashSet::new();
    result.sources = hits
        .iter()
        .filter(|hit| seen.insert(hit.path.clone()))
        .take(20)
        .map(|hit| build_file_source(&hit.path, &hit.name, hit.uuid.as_deref(), "file", Some(hit.size)))
        .collect();
    result.source_count = Some(stats.files_matched);
    result.file_count = Some(stats.files_scanned);
    result.unit_count = Some(hits.len());
    result.raw = Some(json!({
        "matches": hits.iter().map(|hit| json!({
            "path": hit.path,
            "line": hit.line,
            "text": hit.text,
        })).collect::<Vec<_>>(),
        "stats": {
            "dirs_scanned": stats.dirs_scanned,
            "files_scanned": stats.files_scanned,
            "files_matched": stats.files_matched,
            "truncated": stats.truncated,
            "timed_out": stats.timed_out,
            "literal": stats.literal,
            "elapsed_ms": stats.elapsed_ms,
        }
    }));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hit(line: usize, text: String, before: Vec<String>, after: Vec<String>) -> GrepHit {
        GrepHit {
            path: "/a.txt".into(),
            name: "a.txt".into(),
            uuid: None,
            size: 0,
            line,
            text,
            before,
            after,
        }
    }

    #[test]
    fn invalid_regex_falls_back_to_literal() {
        let (regex, literal) = build_regex("a(b", false);
        assert!(literal);
        assert!(regex.is_match("x a(b y"));
        let (regex, literal) = build_regex("TODO|FIXME", true);
        assert!(!literal);
        assert!(regex.is_match("// FIXME later"));
        assert!(!regex.is_match("// fixme later"));
    }

    #[test]
    fn scan_respects_budget_and_context() {
        let (regex, _) = build_regex("hit", false);
        let mut hits = Vec::new();
        let added = scan_text(&regex, "a\nhit 1\nb\nhit 2\nc\nhit 3\n", 1, 2, hit, &mut hits);
        assert_eq!(added, 2);
        assert_eq!(hits[0].line, 2);
        assert_eq!(hits[0].before, vec!["a".to_string()]);
        assert_eq!(hits[0].after, vec!["b".to_string()]);
        assert_eq!(hits[1].line, 4);
    }

    #[test]
    fn options_clamp_and_default() {
        let options = GrepOptions::from_args(&json!({
            "pattern": " needle ",
            "path": "docs//",
            "glob": "*.MD",
            "max_results": 9999,
            "context_lines": 7,
        }))
        .unwrap();
        assert_eq!(options.pattern, "needle");
        assert_eq!(options.root, "/docs");
        assert_eq!(options.glob.as_deref(), Some("*.md"));
        assert_eq!(options.max_results, MAX_RESULTS_CAP);
        assert_eq!(options.context_lines, 3);
        assert!(GrepOptions::from_args(&json!({"pattern": "  "})).is_err());
    }

    #[test]
    fn formatted_output_uses_grep_shape() {
        let options = GrepOptions::from_args(&json!({"pattern": "x"})).unwrap();
        let hits = vec![hit(3, "x marks".into(), vec!["before".into()], vec![])];
        let text = format_hits(&options, &hits, &GrepStats { files_matched: 1, ..Default::default() });
        assert!(text.contains("/a.txt-2- before"));
        assert!(text.contains("/a.txt:3: x marks"));
    }
}
