//! Finding the text an edit asks to replace when the model's copy is not
//! byte-exact (chat-agent-upgrade-2026-09-20.md; the order follows OpenCode's
//! `edit` tool).
//!
//! The old behaviour was one `str::matches` and, on a miss, a hint back to
//! the model ("only indentation differs at lines 12-14"), which cost a whole
//! extra model step for a difference the server could see. The strategies
//! here resolve those cases directly, in order of how little they assume:
//!
//! 1. `exact`: the bytes as given
//! 2. `indentation`: same lines once each side's common leading whitespace is
//!    removed; the replacement is re-indented to the file's depth (OpenCode
//!    leaves it as the model wrote it)
//! 3. `line_trimmed`: every line equal after trimming both ends
//! 4. `whitespace`: every line equal after collapsing whitespace runs
//! 5. `anchor`: first and last line equal (trimmed) and the middle lines at
//!    least 65% similar on average, for blocks of 3+ lines
//!
//! A strategy that finds nothing hands over to the next; the first one with
//! a hit decides. Several hits at that level are the caller's ambiguity
//! error unless `replace_all` was asked for. Line-based hits cover whole
//! lines, from the first character of the first line to the last character
//! of the last line, so the replacement stands in for those lines.

/// How much work one `locate` (and the hint after a miss) may do before it
/// gives up, in units of about one short line looked at (`line_cost`).
/// Strategies 2 to 5 try every start position, so the work grows with file
/// lines x SEARCH lines (anchor: x line length squared), and the SEARCH is
/// whatever the model wrote, with nothing else bounding it but the file's
/// size limit (security-review-2026-10-12.md SE-67). Ordinary edits are a
/// few thousand units (a 20,000-line file and a 200-line SEARCH is 4 million); this is a few tenths of a second of CPU.
pub(super) const MATCH_WORK_LIMIT: u64 = 16_000_000;

/// The work `locate` would have had to do is over the limit. Not "no match":
/// the caller says so, so the model does not retry the same SEARCH.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct MatchWorkExceeded;

/// A running count of the work done, shared by the closures of one scan.
/// Once exhausted it stays so; the scans stop at their next step.
pub(super) struct WorkBudget {
    left: std::cell::Cell<u64>,
}

impl WorkBudget {
    pub(super) fn new(limit: u64) -> Self {
        Self { left: std::cell::Cell::new(limit) }
    }

    /// Takes `cost` from the budget; false once there is not that much left.
    pub(super) fn spend(&self, cost: u64) -> bool {
        match self.left.get().checked_sub(cost) {
            Some(rest) => {
                self.left.set(rest);
                true
            }
            None => {
                self.left.set(0);
                false
            }
        }
    }

    pub(super) fn exhausted(&self) -> bool {
        self.left.get() == 0
    }
}

/// What looking at a line of `len` bytes costs: one unit, and one more for
/// every 32 bytes (trimming, collapsing and comparing read the whole line).
pub(super) fn line_cost(len: usize) -> u64 {
    1 + len as u64 / 32
}

/// One place in the file a SEARCH block stands for.
#[derive(Debug, Clone, PartialEq)]
pub(super) struct Located {
    /// Byte range in the file text.
    pub start: usize,
    pub end: usize,
    /// 1-based line of `start`.
    pub line: usize,
    /// The replacement adjusted for this hit (indentation), or `None` to use
    /// the replacement as given.
    pub replacement: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Hits {
    pub strategy: &'static str,
    pub matches: Vec<Located>,
}

/// A line of the file with where it sits.
struct FileLine<'a> {
    start: usize,
    /// End of the content, before the line ending (`\n` or `\r\n`).
    end: usize,
    text: &'a str,
}

fn file_lines(text: &str) -> Vec<FileLine<'_>> {
    // The lines read_file numbers (PA-118).
    super::lines::line_spans(text)
        .into_iter()
        .map(|(start, end, _)| FileLine {
            start,
            end,
            text: &text[start..end],
        })
        .collect()
}

fn search_lines(search: &str) -> Vec<&str> {
    let mut lines = search
        .split('\n')
        .map(|line| line.strip_suffix('\r').unwrap_or(line))
        .collect::<Vec<_>>();
    // A SEARCH block ending in a newline names the lines above it, not an
    // extra empty line.
    if lines.len() > 1 && lines.last().map(|line| line.is_empty()).unwrap_or(false) {
        lines.pop();
    }
    lines
}

/// The leading whitespace every non-blank line shares.
fn common_indent<'a>(lines: impl Iterator<Item = &'a str>) -> String {
    let mut common: Option<&str> = None;
    for line in lines.filter(|line| !line.trim().is_empty()) {
        let indent_len = line.len() - line.trim_start().len();
        let indent = &line[..indent_len];
        common = Some(match common {
            None => indent,
            Some(current) => {
                let shared = current
                    .chars()
                    .zip(indent.chars())
                    .take_while(|(a, b)| a == b)
                    .count();
                let byte_len = current.chars().take(shared).map(char::len_utf8).sum();
                &current[..byte_len]
            }
        });
    }
    common.unwrap_or("").to_string()
}

fn strip_indent<'a>(line: &'a str, indent: &str) -> &'a str {
    if line.trim().is_empty() {
        return line.trim_end();
    }
    line.strip_prefix(indent).unwrap_or(line)
}

/// Moves `text` from `from` indentation to `to` indentation, line by line,
/// leaving blank lines blank and lines without the `from` prefix as they are.
pub(super) fn reindent(text: &str, from: &str, to: &str) -> String {
    let ends_with_newline = text.ends_with('\n');
    let mut out = text
        .split('\n')
        .map(|line| {
            let bare = line.strip_suffix('\r').unwrap_or(line);
            if bare.trim().is_empty() {
                return String::new();
            }
            let stripped = bare.strip_prefix(from).unwrap_or(bare);
            format!("{to}{stripped}")
        })
        .collect::<Vec<_>>();
    if ends_with_newline {
        // split leaves a trailing "" for the final newline; keep the newline.
        if let Some(last) = out.last_mut() {
            if last.is_empty() {
                out.pop();
            }
        }
        let mut joined = out.join("\n");
        joined.push('\n');
        return joined;
    }
    out.join("\n")
}

fn collapse_whitespace(line: &str) -> String {
    line.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Levenshtein similarity in `0.0..=1.0` over chars (1.0 = equal), after
/// paying for the cells it fills; `None` when the budget cannot.
fn similarity_budgeted(a: &str, b: &str, budget: &WorkBudget) -> Option<f64> {
    let cells = (a.len().min(400) as u64 + 1) * (b.len().min(400) as u64 + 1);
    budget.spend(cells + line_cost(a.len()) + line_cost(b.len())).then(|| similarity(a, b))
}

/// Levenshtein similarity in `0.0..=1.0` over chars (1.0 = equal).
pub(super) fn similarity(a: &str, b: &str) -> f64 {
    if a == b {
        return 1.0;
    }
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let longest = a.len().max(b.len());
    if longest == 0 {
        return 1.0;
    }
    // Lines are short; a quadratic distance is fine here and capped below.
    if longest > 400 {
        return 0.0;
    }
    let mut previous: Vec<usize> = (0..=b.len()).collect();
    let mut current = vec![0usize; b.len() + 1];
    for (i, ca) in a.iter().enumerate() {
        current[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let substitution = previous[j] + usize::from(ca != cb);
            current[j + 1] = substitution.min(previous[j + 1] + 1).min(current[j] + 1);
        }
        std::mem::swap(&mut previous, &mut current);
    }
    1.0 - previous[b.len()] as f64 / longest as f64
}

fn exact_hits(text: &str, search: &str) -> Vec<Located> {
    let mut line = 1usize;
    let mut cursor = 0usize;
    text.match_indices(search)
        .map(|(start, matched)| {
            line += text[cursor..start].matches('\n').count();
            cursor = start;
            Located {
                start,
                end: start + matched.len(),
                line,
                replacement: None,
            }
        })
        .collect()
}

/// Windows of `needle_len` file lines, as `(first, last)`, for which
/// `accept(first)` holds. Every start position is tried; a hit skips past
/// itself so hits never overlap.
fn windows<F>(
    file_len: usize,
    needle_len: usize,
    budget: &WorkBudget,
    mut accept: F,
) -> Vec<(usize, usize)>
where
    F: FnMut(usize) -> bool,
{
    let mut out = Vec::new();
    if needle_len == 0 || file_len < needle_len {
        return out;
    }
    let mut start = 0usize;
    // `accept` spends the budget for what it reads; the step itself costs one
    // unit, so a one-line SEARCH over a huge file is bounded too. An
    // exhausted scan returns what it has, which the caller must not use.
    while start + needle_len <= file_len && budget.spend(1) {
        if accept(start) {
            out.push((start, start + needle_len - 1));
            start += needle_len;
        } else {
            start += 1;
        }
    }
    out
}

/// `accept` over every line pair of the window starting at `first`.
fn window_lines_all<F>(needle_len: usize, first: usize, mut accept: F) -> bool
where
    F: FnMut(usize, usize) -> bool,
{
    (0..needle_len).all(|offset| accept(first + offset, offset))
}

fn located_from_window(file: &[FileLine<'_>], first: usize, last: usize) -> Located {
    Located {
        start: file[first].start,
        end: file[last].end,
        line: first + 1,
        replacement: None,
    }
}

/// Where `search` stands in `text`, by the first strategy that finds it.
/// `Err` when finding out takes more than what is left of `budget`, which
/// the caller makes once per edit and hands to every block of it: a patch
/// of many blocks is bounded as a whole, not each block on its own.
pub(super) fn locate(
    text: &str,
    search: &str,
    replace: &str,
    budget: &WorkBudget,
) -> Result<Option<Hits>, MatchWorkExceeded> {
    if search.is_empty() {
        return Ok(None);
    }
    let exact = exact_hits(text, search);
    if !exact.is_empty() {
        return Ok(Some(Hits {
            strategy: "exact",
            matches: exact,
        }));
    }
    // A scan that ran out of budget saw only part of the file: whatever it
    // found, or did not find, is not an answer, so each strategy below checks
    // `budget.exhausted()` before it uses its hits.

    let file = file_lines(text);
    let needle = search_lines(search);
    if needle.is_empty() || needle.iter().all(|line| line.trim().is_empty()) {
        return Ok(None);
    }

    // A loose hit ends where its last line's text does, before the line
    // ending, which the file keeps. A REPLACE ending in a newline, as its
    // SEARCH did, would add a second one: a blank line after every such
    // edit (PA-117).
    let replace = if search.ends_with('\n') {
        replace
            .strip_suffix('\n')
            .map(|bare| bare.strip_suffix('\r').unwrap_or(bare))
            .unwrap_or(replace)
    } else {
        replace
    };
    let loose = |mut hit: Located| {
        if hit.replacement.is_none() {
            hit.replacement = Some(replace.to_string());
        }
        hit
    };

    // 2. indentation: same lines at a different depth.
    let needle_indent = common_indent(needle.iter().copied());
    // The SEARCH's side of every comparison is cut once here: trimming it
    // inside the scan would read a line with a long run of blanks again for
    // every window (SE-67).
    let needle_bare: Vec<&str> = needle
        .iter()
        .map(|line| strip_indent(line, &needle_indent).trim_end())
        .collect();
    // What reading the first n lines of the file costs, so that the lines of
    // a window are paid for by their length, not by their number: a window
    // with a megabyte of blanks in it is read whole by `common_indent`.
    let reading: Vec<u64> = std::iter::once(0)
        .chain(file.iter().scan(0u64, |total, line| {
            *total += line_cost(line.text.len());
            Some(*total)
        }))
        .collect();
    let mut indentation_hits = Vec::new();
    let indent_windows = windows(file.len(), needle.len(), budget, |first| {
        let last = first + needle.len() - 1;
        // The indent of the whole window is read before any line is compared.
        if !budget.spend(reading[last + 1] - reading[first]) {
            return false;
        }
        let window_indent = common_indent(file[first..=last].iter().map(|line| line.text));
        window_lines_all(needle.len(), first, |file_index, needle_index| {
            budget.spend(line_cost(file[file_index].text.len()))
                && strip_indent(file[file_index].text, &window_indent).trim_end()
                    == needle_bare[needle_index]
        })
    });
    if budget.exhausted() {
        return Err(MatchWorkExceeded);
    }
    for (first, last) in indent_windows {
        let window_indent = common_indent(file[first..=last].iter().map(|line| line.text));
        let mut hit = located_from_window(&file, first, last);
        if window_indent != needle_indent {
            hit.replacement = Some(reindent(replace, &needle_indent, &window_indent));
        }
        indentation_hits.push(loose(hit));
    }
    if !indentation_hits.is_empty() {
        return Ok(Some(Hits {
            strategy: "indentation",
            matches: indentation_hits,
        }));
    }

    // 3. line_trimmed
    let needle_trimmed: Vec<&str> = needle.iter().map(|line| line.trim()).collect();
    let trimmed = windows(file.len(), needle.len(), budget, |first| {
        window_lines_all(needle.len(), first, |file_index, needle_index| {
            budget.spend(line_cost(file[file_index].text.len()))
                && file[file_index].text.trim() == needle_trimmed[needle_index]
        })
    });
    if budget.exhausted() {
        return Err(MatchWorkExceeded);
    }
    if !trimmed.is_empty() {
        return Ok(Some(Hits {
            strategy: "line_trimmed",
            matches: trimmed
                .into_iter()
                .map(|(first, last)| loose(located_from_window(&file, first, last)))
                .collect(),
        }));
    }

    // 4. whitespace
    let needle_collapsed: Vec<String> = needle.iter().map(|line| collapse_whitespace(line)).collect();
    let collapsed = windows(file.len(), needle.len(), budget, |first| {
        window_lines_all(needle.len(), first, |file_index, needle_index| {
            // Collapsing allocates a Vec and a String per line: dearer.
            budget.spend(4 * line_cost(file[file_index].text.len()))
                && collapse_whitespace(file[file_index].text) == needle_collapsed[needle_index]
        })
    });
    if budget.exhausted() {
        return Err(MatchWorkExceeded);
    }
    if !collapsed.is_empty() {
        return Ok(Some(Hits {
            strategy: "whitespace",
            matches: collapsed
                .into_iter()
                .map(|(first, last)| loose(located_from_window(&file, first, last)))
                .collect(),
        }));
    }

    // 5. anchor: first and last line pin the block, the middle may drift.
    if needle.len() >= 3 {
        let first_needle = needle_trimmed[0];
        let last_needle = needle_trimmed[needle.len() - 1];
        if !first_needle.is_empty() && !last_needle.is_empty() {
            let middle_count = (needle.len() - 2) as f64;
            let anchored = windows(file.len(), needle.len(), budget, |first| {
                let last = first + needle.len() - 1;
                if !budget.spend(line_cost(file[first].text.len()) + line_cost(file[last].text.len()))
                    || file[first].text.trim() != first_needle
                    || file[last].text.trim() != last_needle
                {
                    return false;
                }
                let mut total = 0.0;
                for offset in 1..needle.len() - 1 {
                    match similarity_budgeted(
                        file[first + offset].text.trim(),
                        needle_trimmed[offset],
                        budget,
                    ) {
                        Some(score) => total += score,
                        None => return false,
                    }
                }
                total / middle_count >= 0.65
            });
            if budget.exhausted() {
                return Err(MatchWorkExceeded);
            }
            if !anchored.is_empty() {
                return Ok(Some(Hits {
                    strategy: "anchor",
                    matches: anchored
                        .into_iter()
                        .map(|(first, last)| loose(located_from_window(&file, first, last)))
                        .collect(),
                }));
            }
        }
    }

    Ok(None)
}

/// Human-readable name of a strategy for the operation summary. `exact`
/// says nothing: it is what the model asked for.
pub(super) fn strategy_note(strategy: &str) -> Option<&'static str> {
    match strategy {
        "indentation" => Some("インデントを合わせて一致"),
        "line_trimmed" => Some("行頭・行末の空白を無視して一致"),
        "whitespace" => Some("空白の並びを無視して一致"),
        "anchor" => Some("先頭行と末尾行を手掛かりに一致"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The tests below are about where a SEARCH lands; the limit has its own.
    fn locate(text: &str, search: &str, replace: &str) -> Option<Hits> {
        locate_within(text, search, replace, MATCH_WORK_LIMIT).unwrap()
    }

    fn locate_within(
        text: &str,
        search: &str,
        replace: &str,
        work_limit: u64,
    ) -> Result<Option<Hits>, MatchWorkExceeded> {
        super::locate(text, search, replace, &WorkBudget::new(work_limit))
    }

    const FILE: &str = "fn main() {\n    let value = 1;\n    println!(\"{value}\");\n}\n";

    #[test]
    fn exact_wins_and_lists_every_occurrence_with_lines() {
        let hits = locate("a\nfoo\nb\nfoo\n", "foo", "bar").unwrap();
        assert_eq!(hits.strategy, "exact");
        assert_eq!(hits.matches.len(), 2);
        assert_eq!(hits.matches[0].line, 2);
        assert_eq!(hits.matches[1].line, 4);
    }

    #[test]
    fn indentation_reindents_the_replacement_to_the_file() {
        let hits = locate(
            FILE,
            "let value = 1;\nprintln!(\"{value}\");",
            "let value = 2;\nprintln!(\"{value}!\");",
        )
        .unwrap();
        assert_eq!(hits.strategy, "indentation");
        let hit = &hits.matches[0];
        assert_eq!(hit.line, 2);
        assert_eq!(&FILE[hit.start..hit.end], "    let value = 1;\n    println!(\"{value}\");");
        assert_eq!(
            hit.replacement.as_deref(),
            Some("    let value = 2;\n    println!(\"{value}!\");")
        );
    }

    #[test]
    fn indentation_keeps_relative_depth_inside_the_replacement() {
        let file = "        if a {\n            b();\n        }\n";
        let hits = locate(file, "if a {\n    b();\n}", "if a {\n    b();\n    c();\n}").unwrap();
        assert_eq!(hits.strategy, "indentation");
        assert_eq!(
            hits.matches[0].replacement.as_deref(),
            Some("        if a {\n            b();\n            c();\n        }")
        );
    }

    #[test]
    fn line_trimmed_covers_trailing_whitespace_drift() {
        let file = "alpha   \n  beta\t\ngamma\n";
        let hits = locate(file, "alpha\nbeta\ngamma", "x").unwrap();
        // 'beta' is indented and the others are not, so common-indent
        // stripping does not unify them; trimming does.
        assert_eq!(hits.strategy, "line_trimmed");
        assert_eq!(hits.matches[0].start, 0);
        assert_eq!(&file[hits.matches[0].start..hits.matches[0].end], "alpha   \n  beta\t\ngamma");
    }

    #[test]
    fn whitespace_collapses_runs_inside_lines() {
        let file = "let  x   =   1;\n";
        let hits = locate(file, "let x = 1;", "let x = 2;").unwrap();
        assert_eq!(hits.strategy, "whitespace");
    }

    #[test]
    fn anchor_tolerates_a_drifted_middle_line() {
        let file = "start\nmiddle line number one here\nmiddle line number two here\nend\n";
        let hits = locate(
            file,
            "start\nmiddle line number one there\nmiddle line number two here\nend",
            "x",
        )
        .unwrap();
        assert_eq!(hits.strategy, "anchor");
        assert_eq!(hits.matches[0].line, 1);
    }

    #[test]
    fn anchor_rejects_a_dissimilar_middle() {
        let file = "start\ncompletely different content\nend\n";
        assert!(locate(file, "start\nzzzzzzzzzzzzzzzzzzzzzzzz\nend", "x").is_none());
    }

    #[test]
    fn crlf_files_match_and_keep_their_endings_out_of_the_range() {
        let file = "a\r\n    b\r\nc\r\n";
        let hits = locate(file, "b", "B").unwrap();
        assert_eq!(hits.strategy, "exact");
        let hits = locate(file, "b\nc", "B\nC").unwrap();
        assert_eq!(hits.strategy, "line_trimmed");
        assert_eq!(&file[hits.matches[0].start..hits.matches[0].end], "    b\r\nc");
    }

    // The work limit (security-review-2026-10-12.md SE-67): a scan that runs
    // out is an error, never a partial answer, whichever strategy it is in.

    #[test]
    fn work_over_the_limit_is_an_error_not_a_miss() {
        let file = "a\n".repeat(5_000);
        // Nothing like the file: strategy 2 alone reads every window.
        let search = "z\n".repeat(50);
        assert_eq!(
            locate_within(&file, &search, "x", 10_000),
            Err(MatchWorkExceeded)
        );
        // Room enough: the same call is an ordinary miss.
        assert_eq!(locate_within(&file, &search, "x", 10_000_000), Ok(None));
    }

    #[test]
    fn a_one_line_search_over_a_huge_file_is_bounded_too() {
        let file = "a\n".repeat(50_000);
        assert_eq!(locate_within(&file, "z", "x", 1_000), Err(MatchWorkExceeded));
    }

    #[test]
    fn a_hit_found_before_the_budget_ran_out_is_not_used() {
        // A hit at the end of a file whose start used up the budget would be
        // the only hit seen, and the ambiguity check would not see the rest.
        let file = format!("{}  b\n  c\n", "x\n".repeat(5_000));
        assert_eq!(
            locate_within(&file, "b\nc", "B", 2_000),
            Err(MatchWorkExceeded)
        );
        let hits = locate_within(&file, "b\nc", "B", 10_000_000).unwrap().unwrap();
        assert_eq!(hits.matches.len(), 1);
    }

    #[test]
    fn anchor_cells_are_counted() {
        // First and last lines match everywhere, and the middle lines are
        // 400 characters apart: each window fills 400 x 400 cells per line.
        let line = "x".repeat(400);
        let file = format!("top\n{line}\nend\n").repeat(200);
        let search = format!("top\n{}\nend", "y".repeat(400));
        assert_eq!(
            locate_within(&file, &search, "r", 1_000_000),
            Err(MatchWorkExceeded)
        );
    }

    /// SE-67: the SEARCH's own lines are read for every window too. A line
    /// that ends in 100,000 blanks was trimmed again at each of the file's
    /// start positions by strategies 2 and 3, and none of it was counted:
    /// 10^10 bytes of work with the budget untouched.
    #[test]
    fn a_search_line_with_a_long_run_of_blanks_is_not_trimmed_per_window() {
        let file = "a\n".repeat(50_000);
        let search = format!("z{}\nq", " ".repeat(100_000));
        let started = std::time::Instant::now();
        assert_eq!(locate_within(&file, &search, "x", MATCH_WORK_LIMIT), Ok(None));
        // The same, with the blanks in front (strategy 5 trims both ends too).
        let search = format!("{}z\nq\nz", " ".repeat(100_000));
        assert_eq!(locate_within(&file, &search, "x", MATCH_WORK_LIMIT), Ok(None));
        assert!(
            started.elapsed() < std::time::Duration::from_secs(5),
            "took {:?}",
            started.elapsed()
        );
    }

    /// SE-67: strategy 2 reads the whole window's lines to find its common
    /// indent, so a window is paid for by its length, not by its line count.
    /// One 100 KB line of blanks sits in two of the windows below; the hit
    /// that ends the scan is after it.
    #[test]
    fn a_long_line_in_a_window_is_paid_for_by_its_length() {
        let file = format!(
            "{}{}\n{}  b\n  c\n",
            "a\n".repeat(300),
            " ".repeat(100_000),
            "a\n".repeat(300)
        );
        assert_eq!(locate_within(&file, "b\nc", "x", 8_000), Err(MatchWorkExceeded));
        let hits = locate_within(&file, "b\nc", "x", 10_000_000).unwrap().unwrap();
        assert_eq!(hits.strategy, "indentation");
    }

    /// SE-67: the budget is the caller's, so blocks that share one share
    /// what is left of it.
    #[test]
    fn a_budget_passed_in_is_used_up_across_calls() {
        let file = "a\n".repeat(2_000);
        let search = "z\n".repeat(20);
        let budget = WorkBudget::new(100_000);
        let mut calls = 0;
        let outcome = loop {
            calls += 1;
            match super::locate(&file, &search, "x", &budget) {
                Ok(None) if calls < 100 => continue,
                other => break other,
            }
        };
        assert_eq!(outcome, Err(MatchWorkExceeded));
        assert!(calls > 1, "one call is not the whole budget");
        // Used up: even an easy miss is an error now, not a free pass.
        assert_eq!(super::locate(&file, "zz", "x", &budget), Err(MatchWorkExceeded));
    }

    #[test]
    fn similarity_is_symmetric_and_bounded() {
        assert_eq!(similarity("abc", "abc"), 1.0);
        assert!((similarity("kitten", "sitting") - (1.0 - 3.0 / 7.0)).abs() < 1e-9);
        assert_eq!(similarity("", ""), 1.0);
        assert!(similarity("a", "") < 0.01);
    }

    #[test]
    fn reindent_handles_blank_lines_and_trailing_newline() {
        assert_eq!(reindent("a\n\n  b\n", "", "    "), "    a\n\n      b\n");
        assert_eq!(reindent("    a\n    b", "    ", ""), "a\nb");
    }
}
