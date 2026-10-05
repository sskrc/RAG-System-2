//! A unified diff for the approval card (chat-agent-upgrade-2026-09-20.md).
//!
//! The card used to show only "replace 1 place in /notes.md"; the user
//! approved edits without seeing them. The pending operation now carries the
//! hunks the change would make, computed here at proposal time from the
//! current text and the text the edit would write.
//!
//! Lines equal at both ends are skipped first, so only the changed middle is
//! diffed. A middle up to 600 x 600 lines gets a real line diff (LCS); a
//! bigger one is shown as whole-block removal and addition, which is still
//! exact, just less compact.

const LCS_LIMIT: usize = 600;

#[derive(Debug, Clone, Copy, PartialEq)]
enum Op {
    Keep,
    Delete,
    Insert,
}

/// Marks the last line of a text that does not end with a newline, so it
/// differs from the same line with one: a change of only the final newline
/// showed as no change at all (PA-119). Shown as git does, with
/// `\ No newline at end of file` after the line.
const NO_EOL: &str = "\u{0}no-eol";

/// The lines read_file numbers (PA-118), the last one marked if the text
/// has no final newline.
fn lines(text: &str) -> Vec<std::borrow::Cow<'_, str>> {
    let mut out: Vec<std::borrow::Cow<'_, str>> =
        super::lines::lines(text).into_iter().map(std::borrow::Cow::Borrowed).collect();
    if !text.is_empty() && !text.ends_with('\n') {
        if let Some(last) = out.last_mut() {
            *last = std::borrow::Cow::Owned(format!("{last}{NO_EOL}"));
        }
    }
    out
}

/// A diff line for `line`, with the no-newline note when it carries the mark.
fn diff_line(prefix: char, line: &str) -> String {
    match line.strip_suffix(NO_EOL) {
        Some(bare) => format!("{prefix}{bare}\n\\ No newline at end of file"),
        None => format!("{prefix}{line}"),
    }
}

/// Edit script for the middle part: `(op, old_index, new_index)`.
fn middle_ops(old: &[std::borrow::Cow<'_, str>], new: &[std::borrow::Cow<'_, str>]) -> Vec<Op> {
    if old.len() > LCS_LIMIT || new.len() > LCS_LIMIT {
        let mut ops = vec![Op::Delete; old.len()];
        ops.extend(std::iter::repeat_n(Op::Insert, new.len()));
        return ops;
    }
    let rows = old.len() + 1;
    let cols = new.len() + 1;
    let mut table = vec![0u32; rows * cols];
    for i in (0..old.len()).rev() {
        for j in (0..new.len()).rev() {
            table[i * cols + j] = if old[i] == new[j] {
                table[(i + 1) * cols + j + 1] + 1
            } else {
                table[(i + 1) * cols + j].max(table[i * cols + j + 1])
            };
        }
    }
    let mut ops = Vec::new();
    let (mut i, mut j) = (0usize, 0usize);
    while i < old.len() && j < new.len() {
        if old[i] == new[j] {
            ops.push(Op::Keep);
            i += 1;
            j += 1;
        } else if table[(i + 1) * cols + j] >= table[i * cols + j + 1] {
            ops.push(Op::Delete);
            i += 1;
        } else {
            ops.push(Op::Insert);
            j += 1;
        }
    }
    ops.extend(std::iter::repeat_n(Op::Delete, old.len() - i));
    ops.extend(std::iter::repeat_n(Op::Insert, new.len() - j));
    ops
}

/// `old` → `new` as unified-diff hunks with `context` lines around each
/// change, at most `max_lines` lines (a final note says how many were cut).
/// Empty when the texts are equal.
pub(super) fn unified_diff(old: &str, new: &str, context: usize, max_lines: usize) -> String {
    let old_lines = lines(old);
    let new_lines = lines(new);
    if old_lines == new_lines {
        return String::new();
    }
    let prefix = old_lines
        .iter()
        .zip(new_lines.iter())
        .take_while(|(a, b)| a == b)
        .count();
    let max_suffix = old_lines.len().min(new_lines.len()) - prefix;
    let suffix = old_lines
        .iter()
        .rev()
        .zip(new_lines.iter().rev())
        .take(max_suffix)
        .take_while(|(a, b)| a == b)
        .count();
    let old_mid = &old_lines[prefix..old_lines.len() - suffix];
    let new_mid = &new_lines[prefix..new_lines.len() - suffix];

    // Full op list over the whole file: kept prefix, the middle script, kept suffix.
    let mut ops = vec![Op::Keep; prefix];
    ops.extend(middle_ops(old_mid, new_mid));
    ops.extend(std::iter::repeat_n(Op::Keep, suffix));

    // Line each op refers to, walking both files.
    let mut positioned: Vec<(Op, usize, usize)> = Vec::with_capacity(ops.len());
    let (mut i, mut j) = (0usize, 0usize);
    for op in ops {
        positioned.push((op, i, j));
        match op {
            Op::Keep => {
                i += 1;
                j += 1;
            }
            Op::Delete => i += 1,
            Op::Insert => j += 1,
        }
    }

    // Hunks: changed ops plus `context` kept ops on both sides, merged when
    // the gap between changes is small.
    let change_indices: Vec<usize> = positioned
        .iter()
        .enumerate()
        .filter(|(_, (op, _, _))| *op != Op::Keep)
        .map(|(index, _)| index)
        .collect();
    let mut hunks: Vec<(usize, usize)> = Vec::new();
    for &index in &change_indices {
        let start = index.saturating_sub(context);
        let end = (index + context + 1).min(positioned.len());
        match hunks.last_mut() {
            Some((_, last_end)) if start <= *last_end => *last_end = (*last_end).max(end),
            _ => hunks.push((start, end)),
        }
    }

    let mut out: Vec<String> = Vec::new();
    for (start, end) in hunks {
        let slice = &positioned[start..end];
        let old_start = slice[0].1;
        let new_start = slice[0].2;
        let old_count = slice.iter().filter(|(op, _, _)| *op != Op::Insert).count();
        let new_count = slice.iter().filter(|(op, _, _)| *op != Op::Delete).count();
        out.push(format!(
            "@@ -{},{} +{},{} @@",
            old_start + 1,
            old_count,
            new_start + 1,
            new_count
        ));
        for (op, oi, ni) in slice {
            out.push(match op {
                Op::Keep => diff_line(' ', &old_lines[*oi]),
                Op::Delete => diff_line('-', &old_lines[*oi]),
                Op::Insert => diff_line('+', &new_lines[*ni]),
            });
        }
    }
    if out.len() > max_lines {
        let cut = out.len() - max_lines;
        out.truncate(max_lines);
        out.push(format!("... ({cut} more lines)"));
    }
    out.join("\n")
}

/// `(added, removed)` line counts of `old` → `new`.
pub(super) fn change_counts(old: &str, new: &str) -> (usize, usize) {
    let diff = unified_diff(old, new, 0, usize::MAX);
    let added = diff.lines().filter(|line| line.starts_with('+')).count();
    let removed = diff.lines().filter(|line| line.starts_with('-')).count();
    (added, removed)
}

#[cfg(test)]
mod tests {
    /// PA-119: a change of only the final newline shows in the card.
    #[test]
    fn a_dropped_final_newline_is_shown() {
        let diff = unified_diff("a\nb\n", "a\nb", 1, 50);
        assert!(diff.contains("-b\n+b\n\\ No newline at end of file"), "{diff}");
        assert_eq!(change_counts("a\nb\n", "a\nb"), (1, 1));
        assert!(unified_diff("a\nb", "a\nb", 1, 50).is_empty());
    }

    use super::*;

    #[test]
    fn equal_texts_have_no_diff() {
        assert_eq!(unified_diff("a\nb\n", "a\nb\n", 3, 100), "");
        assert_eq!(change_counts("a", "a"), (0, 0));
    }

    #[test]
    fn single_line_change_shows_context_and_header() {
        let old = "1\n2\n3\n4\n5\n6\n7\n";
        let new = "1\n2\n3\nX\n5\n6\n7\n";
        let diff = unified_diff(old, new, 1, 100);
        assert_eq!(diff, "@@ -3,3 +3,3 @@\n 3\n-4\n+X\n 5");
        assert_eq!(change_counts(old, new), (1, 1));
    }

    #[test]
    fn two_far_changes_make_two_hunks() {
        let old: String = (1..=20).map(|n| format!("L{n:02}\n")).collect();
        let new = old.replace("L03\n", "three\n").replace("L18\n", "eighteen\n");
        let diff = unified_diff(&old, &new, 1, 100);
        assert_eq!(diff.matches("@@").count(), 4, "{diff}");
        assert!(diff.contains("-L03\n+three"));
        assert!(diff.contains("-L18\n+eighteen"));
    }

    #[test]
    fn creation_is_all_additions_and_deletion_all_removals() {
        assert_eq!(unified_diff("", "a\nb\n", 3, 100), "@@ -1,0 +1,2 @@\n+a\n+b");
        assert_eq!(unified_diff("a\nb\n", "", 3, 100), "@@ -1,2 +1,0 @@\n-a\n-b");
    }

    #[test]
    fn long_output_is_cut_with_a_note() {
        let old = "keep\n";
        let new: String = std::iter::once("keep\n".to_string())
            .chain((0..50).map(|n| format!("new {n}\n")))
            .collect();
        // header + " keep" + 50 additions = 52 lines; 10 shown, 42 cut.
        let diff = unified_diff(old, &new, 3, 10);
        assert_eq!(diff.lines().count(), 11);
        assert!(diff.ends_with("... (42 more lines)"), "{diff}");
    }

    #[test]
    fn oversized_middle_falls_back_to_block_form() {
        let old: String = (0..LCS_LIMIT + 5).map(|n| format!("o{n}\n")).collect();
        let new: String = (0..LCS_LIMIT + 5).map(|n| format!("n{n}\n")).collect();
        let (added, removed) = change_counts(&old, &new);
        assert_eq!((added, removed), (LCS_LIMIT + 5, LCS_LIMIT + 5));
    }

    #[test]
    fn crlf_is_compared_by_content() {
        assert_eq!(unified_diff("a\r\nb\r\n", "a\nb\n", 3, 100), "");
    }
}
