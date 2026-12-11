//! The page as the model reads it: the tree `scripts::SNAPSHOT` takes of it, and its lines
//! (`- button "保存" [ref=e7] [cursor=pointer]`, Playwright's shape, which models have seen;
//! browser-tools-vs-playwright-mcp-2026-12-11.md K2). Nothing here reads a page: the tree comes
//! as JSON, and every word in it is the site's.

use serde::Deserialize;

/// What the model is told an element's number is: `e` and the number.
pub const REF_PREFIX: &str = "e";

/// An element of the page, or a run of its text.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(untagged)]
pub enum Item {
    Text(String),
    Node(Node),
}

/// An element: its role and name, its states (`checked`, `level=2`, ...), its number when it
/// can be clicked or typed into, and what it holds.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct Node {
    pub role: String,
    pub name: String,
    pub states: Vec<String>,
    #[serde(rename = "ref")]
    pub number: Option<u64>,
    /// `pointer` when it shows the hand the page puts on what it lets one click.
    pub cursor: Option<String>,
    /// A link's address.
    pub url: Option<String>,
    /// What a field holds (never a password's).
    pub value: Option<String>,
    /// A frame of another site, whose inside is not read.
    pub foreign: bool,
    /// A password's field (not said in its line: what a card warns of).
    pub password: bool,
    pub children: Vec<Item>,
}

/// A page read: its address, title and tree, how far the numbers went (`next_ref`), and
/// whether the tree was cut at the most it takes.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Page {
    pub url: String,
    pub title: String,
    pub next_ref: u64,
    pub tree: Vec<Item>,
    pub foreign_frames: Vec<String>,
    pub cut: bool,
}

/// A line of the tree as the model reads it: how deep, what it says, the line it is under, and
/// the number of the element it is (none for a text or an address).
#[derive(Debug, Clone, PartialEq)]
pub struct Line {
    pub depth: usize,
    pub text: String,
    pub parent: Option<usize>,
    pub number: Option<u64>,
}

impl Line {
    /// The line with its indent.
    pub fn shown(&self) -> String {
        format!("{}{}", "  ".repeat(self.depth), self.text)
    }
}

/// A node's own line, without what it holds: `button "保存" [checked] [ref=e7] [cursor=pointer]`.
pub fn head_of(node: &Node) -> String {
    let mut head = node.role.clone();
    if !node.name.is_empty() {
        head.push_str(&format!(" \"{}\"", node.name.replace('\\', "\\\\").replace('"', "\\\"")));
    }
    for state in &node.states {
        head.push_str(&format!(" [{state}]"));
    }
    if let Some(number) = node.number {
        head.push_str(&format!(" [ref={REF_PREFIX}{number}]"));
    }
    if let Some(cursor) = &node.cursor {
        head.push_str(&format!(" [cursor={cursor}]"));
    }
    head
}

/// The lines of `items`, in the document's order.
pub fn lines(items: &[Item]) -> Vec<Line> {
    let mut out = Vec::new();
    put(items, 0, None, &mut out);
    out
}

fn put(items: &[Item], depth: usize, parent: Option<usize>, out: &mut Vec<Line>) {
    for item in items {
        match item {
            Item::Text(text) => out.push(Line { depth, text: format!("- text: {text}"), parent, number: None }),
            Item::Node(node) => {
                let head = head_of(node);
                // One text and nothing else is said on the line itself, as a field's value is.
                let inline = match (&node.value, node.url.as_deref(), node.children.as_slice()) {
                    (Some(value), None, []) => Some(value.as_str()),
                    (None, None, [Item::Text(text)]) => Some(text.as_str()),
                    _ => None,
                };
                if let Some(text) = inline {
                    out.push(Line { depth, text: format!("- {head}: {text}"), parent, number: node.number });
                    continue;
                }
                let at = out.len();
                out.push(Line { depth, text: format!("- {head}{}", if holds(node) { ":" } else { "" }), parent, number: node.number });
                if let Some(url) = &node.url {
                    out.push(Line { depth: depth + 1, text: format!("- /url: {url}"), parent: Some(at), number: None });
                }
                if let Some(value) = &node.value {
                    out.push(Line { depth: depth + 1, text: format!("- text: {value}"), parent: Some(at), number: None });
                }
                put(&node.children, depth + 1, Some(at), out);
            }
        }
    }
}

/// Every node of `items`, in the document's order.
pub fn nodes(items: &[Item]) -> Vec<&Node> {
    let mut out = Vec::new();
    let mut stack: Vec<&Item> = items.iter().rev().collect();
    while let Some(item) = stack.pop() {
        if let Item::Node(node) = item {
            out.push(node);
            stack.extend(node.children.iter().rev());
        }
    }
    out
}

/// The node numbered `number`.
pub fn numbered(items: &[Item], number: u64) -> Option<&Node> {
    nodes(items).into_iter().find(|node| node.number == Some(number))
}

/// How many elements have a number.
pub fn numbered_count(items: &[Item]) -> usize {
    nodes(items).into_iter().filter(|node| node.number.is_some()).count()
}

/// The lines from `offset` on, as many as fit in `max_chars` (one at least), and where the
/// next part starts when they did not all fit.
pub fn part(lines: &[Line], offset: usize, max_chars: usize) -> (Vec<String>, Option<usize>) {
    let mut out = Vec::new();
    let mut used = 0;
    for (at, line) in lines.iter().enumerate().skip(offset) {
        let shown = line.shown();
        let size = shown.chars().count() + 1;
        if !out.is_empty() && used + size > max_chars {
            return (out, Some(at));
        }
        used += size;
        out.push(shown);
    }
    (out, None)
}

/// The lines of `lines` whose words have `query` (any case), each with the lines it is under (from
/// the top) and the two before and after it; lines left out between are `...`. Of the first `max`
/// that have it; and how many have it (Playwright's `browser_find`, S7).
pub fn found(lines: &[Line], query: &str, max: usize) -> (Vec<String>, usize) {
    let query = query.to_lowercase();
    let hits: Vec<usize> = lines.iter().enumerate().filter(|(_, line)| line.text.to_lowercase().contains(&query)).map(|(at, _)| at).collect();
    let mut kept = std::collections::BTreeSet::new();
    for &hit in hits.iter().take(max) {
        let mut up = lines[hit].parent;
        while let Some(at) = up {
            kept.insert(at);
            up = lines[at].parent;
        }
        kept.extend(hit.saturating_sub(2)..(hit + 3).min(lines.len()));
    }
    let mut out = Vec::new();
    let mut last: Option<usize> = None;
    for at in kept {
        if last.is_some_and(|last| at > last + 1) || (last.is_none() && at > 0) {
            out.push(format!("{}...", "  ".repeat(lines[at].depth)));
        }
        out.push(lines[at].shown());
        last = Some(at);
    }
    if last.is_some_and(|last| last + 1 < lines.len()) {
        out.push("...".to_string());
    }
    (out, hits.len())
}

/// The lines of the element numbered `number` and of what it holds (S7).
pub fn subtree(items: &[Item], number: u64) -> Option<Vec<Line>> {
    numbered(items, number).map(|node| lines(std::slice::from_ref(&Item::Node(node.clone()))))
}

/// What tells two items of the same list apart: an element's number (with its role: a page
/// may put a number on another kind of element), else its role and name, or a text's words.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Key<'a> {
    Numbered(u64, &'a str),
    Plain(&'a str, &'a str),
    Text(&'a str),
}

fn key_of(item: &Item) -> Key<'_> {
    match item {
        Item::Text(text) => Key::Text(text),
        Item::Node(node) => match node.number {
            Some(number) => Key::Numbered(number, &node.role),
            None => Key::Plain(&node.role, &node.name),
        },
    }
}

/// What a list became: each item of the old kept (as the same item of the new), taken out or put in.
enum Step {
    Kept(usize, usize),
    Out(usize),
    In(usize),
}

/// The steps from `old` to `new`: the ends that are the same as they are, the middle by the longest
/// common run (Playwright's `snapshotDiff.ts` does the same).
fn steps(old: &[Key], new: &[Key]) -> Vec<Step> {
    let head = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let tail = old[head..].iter().rev().zip(new[head..].iter().rev()).take_while(|(a, b)| a == b).count();
    let (a, b) = (&old[head..old.len() - tail], &new[head..new.len() - tail]);
    let mut out: Vec<Step> = (0..head).map(|at| Step::Kept(at, at)).collect();
    if a.len().saturating_mul(b.len()) > 4_000_000 {
        // Too many to line up: all out and all in (a change this big is told by its size).
        out.extend((0..a.len()).map(|at| Step::Out(head + at)));
        out.extend((0..b.len()).map(|at| Step::In(head + at)));
    } else {
        let mut table = vec![vec![0u32; b.len() + 1]; a.len() + 1];
        for i in (0..a.len()).rev() {
            for j in (0..b.len()).rev() {
                table[i][j] = if a[i] == b[j] { table[i + 1][j + 1] + 1 } else { table[i + 1][j].max(table[i][j + 1]) };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < a.len() || j < b.len() {
            if i < a.len() && j < b.len() && a[i] == b[j] {
                out.push(Step::Kept(head + i, head + j));
                i += 1;
                j += 1;
            } else if i < a.len() && (j == b.len() || table[i + 1][j] >= table[i][j + 1]) {
                // What went is told before what came in its place.
                out.push(Step::Out(head + i));
                i += 1;
            } else {
                out.push(Step::In(head + j));
                j += 1;
            }
        }
    }
    let (old_tail, new_tail) = (old.len() - tail, new.len() - tail);
    out.extend((0..tail).map(|at| Step::Kept(old_tail + at, new_tail + at)));
    out
}

/// What changed from the tree `before` to the tree `after`, as lines: `- ` what went, `+ ` what
/// came, and `  ` the unchanged elements they are under; unchanged neighbours are `...`. Nothing
/// when nothing changed (browser-tools-vs-playwright-mcp-2026-12-11.md K3).
pub fn diff(before: &[Item], after: &[Item]) -> Vec<String> {
    let mut out = Vec::new();
    diff_lists(before, after, 0, &mut out);
    out
}

fn marked(mark: char, item: &Item, depth: usize, out: &mut Vec<String>) {
    for line in lines(std::slice::from_ref(item)) {
        out.push(format!("{mark} {}{}", "  ".repeat(depth + line.depth), line.text));
    }
}

fn diff_lists(before: &[Item], after: &[Item], depth: usize, out: &mut Vec<String>) {
    let (old, new): (Vec<Key>, Vec<Key>) = (before.iter().map(key_of).collect(), after.iter().map(key_of).collect());
    let mut skipped = false;
    let gap = |skipped: &mut bool, out: &mut Vec<String>| {
        if std::mem::take(skipped) {
            out.push(format!("  {}...", "  ".repeat(depth)));
        }
    };
    let start = out.len();
    for step in steps(&old, &new) {
        match step {
            Step::Kept(i, j) if before[i] == after[j] => skipped = true,
            Step::Kept(i, j) => {
                gap(&mut skipped, out);
                match (&before[i], &after[j]) {
                    (Item::Node(a), Item::Node(b)) if !inline(a) && !inline(b) => {
                        let (own_a, own_b) = (head_of(a), head_of(b));
                        let head = |node: &Node, own: &str| format!("{}- {own}{}", "  ".repeat(depth), if holds(node) { ":" } else { "" });
                        if own_a == own_b && holds(a) == holds(b) {
                            out.push(format!("  {}", head(a, &own_a)));
                        } else {
                            out.push(format!("- {}", head(a, &own_a)));
                            out.push(format!("+ {}", head(b, &own_b)));
                        }
                        let leaf = |node: &Node| {
                            let mut items = Vec::new();
                            if let Some(url) = &node.url {
                                items.push(format!("- /url: {url}"));
                            }
                            if let Some(value) = &node.value {
                                items.push(format!("- text: {value}"));
                            }
                            items
                        };
                        let (leaf_a, leaf_b) = (leaf(a), leaf(b));
                        if leaf_a != leaf_b {
                            let indent = "  ".repeat(depth + 1);
                            out.extend(leaf_a.iter().map(|line| format!("- {indent}{line}")));
                            out.extend(leaf_b.iter().map(|line| format!("+ {indent}{line}")));
                        }
                        diff_lists(&a.children, &b.children, depth + 1, out);
                    }
                    (a, b) => {
                        marked('-', a, depth, out);
                        marked('+', b, depth, out);
                    }
                }
            }
            Step::Out(i) => {
                gap(&mut skipped, out);
                marked('-', &before[i], depth, out);
            }
            Step::In(j) => {
                gap(&mut skipped, out);
                marked('+', &after[j], depth, out);
            }
        }
    }
    if out.len() > start {
        gap(&mut skipped, out);
    }
}

/// Whether a node is one line with what it holds on it (`- listitem: words`).
fn inline(node: &Node) -> bool {
    matches!((&node.value, node.url.as_deref(), node.children.as_slice()), (Some(_), None, []) | (None, None, [Item::Text(_)]))
}

/// Whether a node's line has lines under it.
fn holds(node: &Node) -> bool {
    node.url.is_some() || node.value.is_some() || !node.children.is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn tree(value: serde_json::Value) -> Vec<Item> {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn a_tree_is_read_as_playwrights_lines() {
        let items = tree(json!([
            {"role": "heading", "name": "注文", "states": ["level=1"]},
            {"role": "list", "children": [
                {"role": "listitem", "children": ["りんご 3 個"]},
                {"role": "listitem", "children": [{"role": "link", "name": "次へ", "ref": 3, "url": "https://example.com/next"}]}
            ]},
            {"role": "checkbox", "name": "同意する", "states": ["checked"], "ref": 9},
            {"role": "textbox", "name": "検索", "ref": 4, "value": "abc"},
            {"role": "generic", "name": "閉じる", "ref": 7, "cursor": "pointer"},
            "本文の \"言葉\"",
            {"role": "iframe", "name": "https://other.example/", "foreign": true}
        ]));
        let shown: Vec<String> = lines(&items).iter().map(Line::shown).collect();
        assert_eq!(
            shown,
            [
                "- heading \"注文\" [level=1]",
                "- list:",
                "  - listitem: りんご 3 個",
                "  - listitem:",
                "    - link \"次へ\" [ref=e3]:",
                "      - /url: https://example.com/next",
                "- checkbox \"同意する\" [checked] [ref=e9]",
                "- textbox \"検索\" [ref=e4]: abc",
                "- generic \"閉じる\" [ref=e7] [cursor=pointer]",
                "- text: 本文の \"言葉\"",
                "- iframe \"https://other.example/\"",
            ]
        );
        let all = lines(&items);
        assert_eq!(all[4].parent, Some(3), "a line knows what it is under");
        assert_eq!(all[4].number, Some(3));
        assert_eq!(numbered_count(&items), 4);
        assert_eq!(numbered(&items, 9).map(|node| node.name.as_str()), Some("同意する"));
        assert_eq!(head_of(&Node { role: "button".into(), name: "a\"b".into(), ..Node::default() }), "button \"a\\\"b\"");
    }

    #[test]
    fn a_long_tree_is_read_in_parts_from_a_line() {
        let items: Vec<Item> = (0..50).map(|n| Item::Node(Node { role: "button".into(), name: format!("b{n}"), number: Some(n), ..Node::default() })).collect();
        let all = lines(&items);
        let (first, next) = part(&all, 0, 100);
        assert_eq!(next, Some(first.len()), "{first:?}");
        assert!(first.iter().map(|line| line.chars().count() + 1).sum::<usize>() <= 100);
        let (rest, end) = part(&all, 40, 100_000);
        assert_eq!((rest.len(), end), (10, None));
        assert_eq!(rest[0], "- button \"b40\" [ref=e40]");
        let (one, _) = part(&all, 0, 1);
        assert_eq!(one.len(), 1, "a line longer than the room is still given");
    }

    #[test]
    fn what_changed_is_told_by_the_numbers_under_what_did_not() {
        let before = tree(json!([
            {"role": "heading", "name": "設定", "states": ["level=1"]},
            {"role": "form", "children": [
                {"role": "checkbox", "name": "同意する", "ref": 7},
                {"role": "button", "name": "送る", "ref": 8},
                {"role": "button", "name": "戻る", "ref": 9}
            ]},
            {"role": "paragraph", "children": ["説明"]}
        ]));
        assert!(diff(&before, &before).is_empty(), "the same tree: nothing");
        // A state alone changed: the element's line out and in, under its unchanged ancestor.
        let mut checked = before.clone();
        let Item::Node(form) = &mut checked[1] else { panic!() };
        let Item::Node(box_) = &mut form.children[0] else { panic!() };
        box_.states.push("checked".into());
        assert_eq!(
            diff(&before, &checked),
            ["  ...", "  - form:", "-   - checkbox \"同意する\" [ref=e7]", "+   - checkbox \"同意する\" [checked] [ref=e7]", "    ...", "  ..."]
        );
        // An element put in after unchanged ones, and one taken out.
        let mut grown = before.clone();
        let Item::Node(form) = &mut grown[1] else { panic!() };
        form.children.remove(2);
        form.children.push(Item::Text("エラー: 入力してください".into()));
        assert_eq!(
            diff(&before, &grown),
            ["  ...", "  - form:", "    ...", "-   - button \"戻る\" [ref=e9]", "+   - text: エラー: 入力してください", "  ..."]
        );
        // The same number on another kind of element is another element.
        let mut turned = before.clone();
        let Item::Node(form) = &mut turned[1] else { panic!() };
        let Item::Node(send) = &mut form.children[1] else { panic!() };
        send.role = "link".into();
        let changed = diff(&before, &turned);
        assert!(changed.contains(&"-   - button \"送る\" [ref=e8]".to_string()) && changed.contains(&"+   - link \"送る\" [ref=e8]".to_string()), "{changed:?}");
        // A text that changed is out and in.
        let mut said = before.clone();
        let Item::Node(paragraph) = &mut said[2] else { panic!() };
        paragraph.children = vec![Item::Text("新しい説明".into())];
        assert_eq!(diff(&before, &said), ["  ...", "- - paragraph: 説明", "+ - paragraph: 新しい説明"]);
    }

    #[test]
    fn a_part_is_found_by_its_words_or_its_number() {
        let items = tree(json!([
            {"role": "navigation", "children": [{"role": "link", "name": "ホーム", "ref": 1}, {"role": "link", "name": "設定", "ref": 2}]},
            {"role": "main", "children": [
                {"role": "heading", "name": "記事", "states": ["level=1"]},
                "一", "二", "三", "四",
                {"role": "form", "name": "設定の変更", "ref": 3, "children": [{"role": "textbox", "name": "名前", "ref": 4}, {"role": "button", "name": "保存", "ref": 5}]},
                "五", "六"
            ]}
        ]));
        let all = lines(&items);
        let (hits, count) = found(&all, "保存", 50);
        assert_eq!(count, 1);
        assert_eq!(
            hits,
            ["...", "- main:", "  ...", "  - form \"設定の変更\" [ref=e3]:", "    - textbox \"名前\" [ref=e4]", "    - button \"保存\" [ref=e5]", "  - text: 五", "  - text: 六"],
            "{hits:#?}"
        );
        let (_, count) = found(&all, "設定", 1);
        assert_eq!(count, 2, "every line that has it is counted");
        let (few, _) = found(&all, "設定", 1);
        assert!(few.iter().any(|line| line.contains("ref=e2")) && !few.iter().any(|line| line.contains("ref=e3")), "only the first: {few:#?}");
        assert_eq!(found(&all, "なし", 50), (Vec::new(), 0));
        let part: Vec<String> = subtree(&items, 3).unwrap().iter().map(Line::shown).collect();
        assert_eq!(part, ["- form \"設定の変更\" [ref=e3]:", "  - textbox \"名前\" [ref=e4]", "  - button \"保存\" [ref=e5]"]);
        assert!(subtree(&items, 99).is_none());
    }
}
