//! Taking an external write into a live collaborative document (PA-79).
//!
//! `base` is the text the session last had on disk, `local` the live document
//! (base plus the participants' unsaved edits), `disk` what is on disk now. The
//! disk's changes are applied to `local` as edits of their own, so the unsaved
//! edits elsewhere in the document stay. Where both sides changed the same
//! lines (or lines next to each other), the disk wins for that region and the
//! caller tells the participants.
//!
//! Line-based, like diff3. Lines keep their endings, so joining them gives the
//! text back byte for byte.

/// A change turning base lines `[bs, be)` into other lines `[xs, xe)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Hunk {
    bs: usize,
    be: usize,
    xs: usize,
    xe: usize,
}

impl Hunk {
    fn growth(&self) -> isize {
        (self.xe - self.xs) as isize - (self.be - self.bs) as isize
    }
}

/// One edit to `local`, in UTF-8 bytes: replace `len` bytes at `start`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Edit {
    pub start: usize,
    pub len: usize,
    pub insert: String,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Merge {
    /// In ascending order of `start`, not overlapping.
    pub edits: Vec<Edit>,
    /// Some region was changed on both sides; the disk's version was taken.
    pub conflicted: bool,
}

/// Past this many cells the LCS table is not built (the middles of two
/// 2,000-line texts that differ everywhere); the caller replaces the whole
/// document instead, as before.
const MAX_LCS_CELLS: usize = 4_000_000;

fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

/// The hunks turning `base` into `other`. `None` when the differing middle is
/// too large to diff.
fn hunks(base: &[&str], other: &[&str]) -> Option<Vec<Hunk>> {
    let mut pre = 0;
    while pre < base.len() && pre < other.len() && base[pre] == other[pre] {
        pre += 1;
    }
    let mut suf = 0;
    while suf < base.len() - pre
        && suf < other.len() - pre
        && base[base.len() - 1 - suf] == other[other.len() - 1 - suf]
    {
        suf += 1;
    }
    let b = &base[pre..base.len() - suf];
    let o = &other[pre..other.len() - suf];
    if b.is_empty() && o.is_empty() {
        return Some(Vec::new());
    }
    if b.is_empty() || o.is_empty() {
        return Some(vec![Hunk { bs: pre, be: pre + b.len(), xs: pre, xe: pre + o.len() }]);
    }
    if b.len().saturating_mul(o.len()) > MAX_LCS_CELLS {
        return None;
    }

    // lcs[i][j] = LCS length of b[i..] and o[j..], flattened.
    let width = o.len() + 1;
    let mut lcs = vec![0u32; (b.len() + 1) * width];
    for i in (0..b.len()).rev() {
        for j in (0..o.len()).rev() {
            lcs[i * width + j] = if b[i] == o[j] {
                lcs[(i + 1) * width + j + 1] + 1
            } else {
                lcs[(i + 1) * width + j].max(lcs[i * width + j + 1])
            };
        }
    }

    let mut out = Vec::new();
    let (mut i, mut j) = (0, 0);
    let mut open: Option<Hunk> = None;
    let close = |open: &mut Option<Hunk>, out: &mut Vec<Hunk>| {
        if let Some(h) = open.take() {
            out.push(h);
        }
    };
    while i < b.len() || j < o.len() {
        if i < b.len() && j < o.len() && b[i] == o[j] {
            close(&mut open, &mut out);
            i += 1;
            j += 1;
            continue;
        }
        let h = open.get_or_insert(Hunk { bs: pre + i, be: pre + i, xs: pre + j, xe: pre + j });
        if j >= o.len() || (i < b.len() && lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]) {
            i += 1;
            h.be = pre + i;
        } else {
            j += 1;
            h.xe = pre + j;
        }
    }
    close(&mut open, &mut out);
    Some(out)
}

#[derive(Clone, Copy, PartialEq)]
enum Side {
    Local,
    Disk,
}

/// The disk's changes as edits to `local`. `None` when a diff is too large.
pub(super) fn merge(base: &str, local: &str, disk: &str) -> Option<Merge> {
    let base_lines = lines(base);
    let local_lines = lines(local);
    let disk_lines = lines(disk);
    let local_hunks = hunks(&base_lines, &local_lines)?;
    let disk_hunks = hunks(&base_lines, &disk_lines)?;

    // Byte offset of each local line, plus the end.
    let mut local_offsets = Vec::with_capacity(local_lines.len() + 1);
    let mut offset = 0;
    for line in &local_lines {
        local_offsets.push(offset);
        offset += line.len();
    }
    local_offsets.push(offset);

    let mut tagged: Vec<(Side, Hunk)> = local_hunks
        .iter()
        .map(|h| (Side::Local, *h))
        .chain(disk_hunks.iter().map(|h| (Side::Disk, *h)))
        .collect();
    tagged.sort_by_key(|(side, h)| (h.bs, h.be, *side == Side::Disk));

    let mut edits = Vec::new();
    let mut conflicted = false;
    // How far the local and disk line numbers have moved from the base's, over
    // the clusters already passed.
    let (mut local_shift, mut disk_shift) = (0isize, 0isize);
    let mut k = 0;
    while k < tagged.len() {
        // A cluster: hunks that overlap or touch, closed transitively. Touching
        // counts, as in diff3: two edits on neighbouring lines are one region.
        let (mut start, mut end) = (tagged[k].1.bs, tagged[k].1.be);
        let mut members = vec![tagged[k]];
        k += 1;
        while k < tagged.len() && tagged[k].1.bs <= end {
            end = end.max(tagged[k].1.be);
            start = start.min(tagged[k].1.bs);
            members.push(tagged[k]);
            k += 1;
        }
        let local_growth: isize = members.iter().filter(|(s, _)| *s == Side::Local).map(|(_, h)| h.growth()).sum();
        let disk_growth: isize = members.iter().filter(|(s, _)| *s == Side::Disk).map(|(_, h)| h.growth()).sum();
        let has_local = members.iter().any(|(s, _)| *s == Side::Local);
        let has_disk = members.iter().any(|(s, _)| *s == Side::Disk);

        if has_disk {
            // The region in local and in disk line numbers.
            let local_from = (start as isize + local_shift) as usize;
            let local_to = (end as isize + local_shift + local_growth) as usize;
            let disk_from = (start as isize + disk_shift) as usize;
            let disk_to = (end as isize + disk_shift + disk_growth) as usize;
            let replacement: String = disk_lines[disk_from..disk_to].concat();
            let current = &local[local_offsets[local_from]..local_offsets[local_to]];
            if current != replacement {
                if has_local {
                    conflicted = true;
                }
                edits.push(Edit {
                    start: local_offsets[local_from],
                    len: current.len(),
                    insert: replacement,
                });
            }
        }
        local_shift += local_growth;
        disk_shift += disk_growth;
    }

    Some(Merge { edits, conflicted })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apply(local: &str, merge: &Merge) -> String {
        let mut out = local.to_string();
        for edit in merge.edits.iter().rev() {
            out.replace_range(edit.start..edit.start + edit.len, &edit.insert);
        }
        out
    }

    fn merged(base: &str, local: &str, disk: &str) -> (String, bool) {
        let m = merge(base, local, disk).expect("small inputs diff");
        (apply(local, &m), m.conflicted)
    }

    #[test]
    fn edits_in_different_places_both_stay() {
        let base = "a\nb\nc\nd\ne\n";
        assert_eq!(merged(base, "A\nb\nc\nd\ne\n", "a\nb\nc\nd\nE\n"), ("A\nb\nc\nd\nE\n".to_string(), false));
        // Lines added and removed on each side shift the other's positions.
        assert_eq!(
            merged(base, "new\na\nb\nc\nd\ne\n", "a\nb\nc\ne\nend\n"),
            ("new\na\nb\nc\ne\nend\n".to_string(), false)
        );
    }

    #[test]
    fn the_same_change_on_both_sides_is_taken_once() {
        assert_eq!(merged("a\nb\nc\n", "a\nB\nc\n", "a\nB\nc\n"), ("a\nB\nc\n".to_string(), false));
    }

    #[test]
    fn overlapping_or_neighbouring_edits_take_the_disk() {
        assert_eq!(merged("a\nb\nc\n", "a\nlocal\nc\n", "a\ndisk\nc\n"), ("a\ndisk\nc\n".to_string(), true));
        // Neighbouring lines are one region, as in diff3.
        assert_eq!(merged("a\nb\nc\nd\n", "a\nB\nc\nd\n", "a\nb\nC\nd\n"), ("a\nb\nC\nd\n".to_string(), true));
        // Both inserting at the same place.
        assert_eq!(merged("a\nb\n", "a\nx\nb\n", "a\ny\nb\n"), ("a\ny\nb\n".to_string(), true));
    }

    #[test]
    fn nothing_is_applied_when_the_disk_did_not_change() {
        let m = merge("a\nb\n", "a\nlocal\n", "a\nb\n").unwrap();
        assert!(m.edits.is_empty() && !m.conflicted);
    }

    #[test]
    fn edits_are_in_bytes_and_keep_line_endings() {
        let base = "日本\r\n語\r\nです\r\n";
        let (text, conflicted) = merged(base, "日本\r\n語!\r\nです\r\n", "日本\r\n語\r\nでした\r\n");
        assert!(conflicted, "neighbouring lines");
        assert_eq!(text, "日本\r\n語\r\nでした\r\n");
        let (text, conflicted) = merged("一\n二\n三\n四\n", "一!\n二\n三\n四\n", "一\n二\n三\n四?\n");
        assert_eq!((text.as_str(), conflicted), ("一!\n二\n三\n四?\n", false));
    }

    #[test]
    fn a_last_line_without_a_newline_merges_too() {
        assert_eq!(merged("a\nb\nc", "A\nb\nc", "a\nb\nC"), ("A\nb\nC".to_string(), false));
    }

    #[test]
    fn a_difference_too_large_to_diff_is_left_to_the_caller() {
        let base: String = (0..3000).map(|i| format!("{i}\n")).collect();
        let local: String = (0..3000).map(|i| format!("l{i}\n")).collect();
        let disk: String = (0..3000).map(|i| format!("d{i}\n")).collect();
        assert!(merge(&base, &local, &disk).is_none());
    }
}
