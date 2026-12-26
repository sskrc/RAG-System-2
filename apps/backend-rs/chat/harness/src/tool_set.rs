//! The tools a turn can call, a set that grows during the turn
//! (chat-features-2026-10-22.md K).
//!
//! Every definition and every guide line in the prompt costs a small model
//! its window, and a turn uses a few of its tools. So every tool offered
//! starts named with one line in the system prompt (`index_lines`: the first
//! sentence of its description), and its definition, with its guide lines, is
//! loaded when the model asks for it with `tool_search`, or calls it by name.
//! Two are given in full from the start: `tool_search` itself, and the tools
//! the app gives up front for this turn (`HostToolSpec::up_front`: the
//! browser's main tools while the conversation's page is open). No tool says
//! of itself that it is loaded later or not (chat-tools-on-demand-2026-11-30.md).
//!
//! A loaded definition goes at the end of the list, so the definitions sent
//! before it keep their order, and a server's prompt cache, which matches from
//! the front, still holds up to them (llama-server). The set only grows: on
//! Anthropic a thinking block's signature holds only under the tools it was
//! made with, and the turn's replies from before a load go back without their
//! thoughts (`anthropic_compat::bind_blocks`). The set lives for the turn: the
//! next turn starts from the start again.
//!
//! The conversation, a task's child and the tests take the same set (the
//! conversation's and a child's are built once each, `for_turn`).

use super::*;

pub const TOOL_SEARCH_TOOL: &str = "tool_search";

/// Definitions one search loads at most.
pub const SEARCH_LIMIT: usize = 5;
/// The one line a tool not loaded gets in the prompt: its description's first
/// sentence, which says what the tool is for in this many characters or fewer
/// (a test holds every tool to it).
pub const SUMMARY_CHARS: usize = 90;

#[derive(Debug, Clone, Default)]
pub struct ToolSet {
    /// What the model can call now: the core in the table's order, then
    /// what it loaded, in the order it did.
    pub loaded: Vec<ToolDef>,
    /// `loaded` as the request's `tools`.
    pub schema: Vec<Value>,
    /// Offered, not loaded yet.
    pub deferred: Vec<ToolDef>,
    /// What the loop knows of the tools by name (the lines a tool adds to the
    /// prompt when it is loaded).
    pub index: ToolIndex,
    /// What the app says of itself in the prompt.
    pub app: AppPrompt,
}

/// Whether an offered tool starts out named in one line: every one but
/// `tool_search` and the ones the app gives up front for the turn.
pub fn starts_deferred(def: &ToolDef) -> bool {
    def.name != TOOL_SEARCH_TOOL && !def.up_front
}

impl ToolSet {
    /// The same, and the tools of the app that calls the chat after them.
    pub async fn for_turn_with(state: &ChatContext, models: Option<&TurnModels>, hosts: &HostToolSet) -> Self {
        let index = hosts.index();
        let mut offered = build_tool_definitions(state, models, &index).await;
        offered.extend(hosts.definitions());
        let mut set = Self::from_offered(offered, index);
        set.app = state.own.prompt();
        set
    }

    pub fn from_offered(offered: Vec<ToolDef>, index: ToolIndex) -> Self {
        let (deferred, mut loaded): (Vec<_>, Vec<_>) = offered.into_iter().partition(starts_deferred);
        // Nothing to load: no search for it.
        if deferred.is_empty() {
            loaded.retain(|def| def.name != TOOL_SEARCH_TOOL);
        }
        let schema = native_tool_schema(&loaded);
        Self { loaded, schema, deferred, index, app: AppPrompt::default() }
    }

    /// The tools `keep` keeps, loaded or not (a child's share of them).
    /// `tool_search` stays while something is left to load.
    pub fn retain(self, keep: impl Fn(&ToolDef) -> bool) -> Self {
        let offered = self.loaded.into_iter().chain(self.deferred).filter(|def| def.name == TOOL_SEARCH_TOOL || keep(def));
        let mut set = Self::from_offered(offered.collect(), self.index);
        set.app = self.app;
        set
    }

    pub fn loaded(&self) -> &[ToolDef] {
        &self.loaded
    }

    pub fn schema(&self) -> &[Value] {
        &self.schema
    }

    pub fn names(&self) -> Vec<String> {
        self.loaded.iter().map(|def| def.name.clone()).collect()
    }

    /// The tools whose calls the screen is shown while the model writes them
    /// (`tool_draft`): every one offered, loaded or not (a call by name loads
    /// it). A card that comes only when the call is whole left the user
    /// looking at nothing while a long call (a design's HTML, a file's text,
    /// code) was written; the draft says which tool and how many lines so far
    /// (Issue #32, chat-tool-drafts-all-2026-12-11.md). An API that holds a
    /// call's arguments back until they are whole (Anthropic's) is asked to
    /// stream them for these.
    pub fn drafted(&self) -> Drafted {
        Drafted::of(self.loaded.iter().chain(&self.deferred).map(|def| def.name.clone()))
    }

    /// The tools not loaded, as the system prompt names them: one line each,
    /// with how to load them. Empty when none is left.
    pub fn index_lines(&self) -> String {
        if self.deferred.is_empty() {
            return String::new();
        }
        let mut lines = format!(
            "- 次のツールは定義を省いています。使うときは {TOOL_SEARCH_TOOL} で読み込んでから呼んでください (名前で呼ぶと、その場で読み込まれ、次の呼び出しから使えます):\n"
        );
        for def in &self.deferred {
            lines.push_str(&format!("  - {}: {}\n", def.name, summary(&def.description)));
        }
        lines
    }

    /// Load `name` if it is waiting: its definition goes at the end.
    pub fn load(&mut self, name: &str) -> Option<&ToolDef> {
        let at = self.deferred.iter().position(|def| def.name == name)?;
        let def = self.deferred.remove(at);
        self.schema.extend(native_tool_schema(std::slice::from_ref(&def)));
        self.loaded.push(def);
        self.loaded.last()
    }

    /// Load `name` and the tools that come with it (`ToolDef::loads_with`),
    /// those still waiting: the names loaded, `name` first. Empty if `name`
    /// was not waiting.
    pub fn load_with(&mut self, name: &str) -> Vec<String> {
        let Some(def) = self.load(name) else { return Vec::new() };
        let with = def.loads_with.clone();
        let mut names = vec![name.to_string()];
        names.extend(with.iter().filter(|other| self.load(other).is_some()).cloned());
        names
    }

    /// Load the tools an assistant message already calls (the card answered
    /// before this turn), and those that come with them: the request carries
    /// the call, so it carries the tool. A turn after a card that loaded only
    /// the read called the read again where it meant the edit
    /// (claude-sheet-collabora-2026-12-04.md).
    pub fn load_called(&mut self, message: &Value) {
        for call in message.get("tool_calls").and_then(Value::as_array).into_iter().flatten() {
            if let Some(name) = call.pointer("/function/name").and_then(Value::as_str) {
                self.load_with(name);
            }
        }
    }

    /// Whether a call of `name` may run now. The model may name a tool it
    /// was not given (one a switch turned off, an old alias): that is an
    /// error it reads, not a call that runs (AR-61). A tool not loaded yet, named
    /// straight away, is loaded and the call runs: almost every tool starts
    /// unloaded (chat-tools-on-demand-2026-11-30.md), so a call that only
    /// loaded would cost every first use a step and count as a failure. Its
    /// arguments are the tool's to judge, as any call's are. `Some` holds the
    /// tool's guide lines, which the model has not read yet (they go with the
    /// call's result, `AgentLoop::route`).
    pub fn check(&mut self, name: &str) -> Result<Option<Vec<String>>, ToolError> {
        if self.loaded.iter().any(|def| def.name == name) {
            return Ok(None);
        }
        let names = self.load_with(name);
        if !names.is_empty() {
            return Ok(Some(names.iter().flat_map(|loaded| self.guide_lines(loaded)).collect()));
        }
        let mut message = format!("{name} は使えません。使える tools: {}", self.names().join(", "));
        if !self.deferred.is_empty() {
            let waiting = self.deferred.iter().map(|def| def.name.as_str()).collect::<Vec<_>>();
            message.push_str(&format!("。{TOOL_SEARCH_TOOL} で読み込めるツール: {}", waiting.join(", ")));
        }
        Err(ToolError::final_error(message))
    }

    /// `tool_search`: load what `query` names or describes, and say what
    /// each loaded tool is for (its guide lines come here, not in the
    /// system prompt, which stays as the turn began).
    pub fn search(&mut self, call: &ToolCall, step: usize) -> ToolResult {
        let query = field_str_any(&call.arguments, &["query", "name", "names"]).unwrap_or_default().to_string();
        let found = self.matches(&query);
        let already = query_words(&query)
            .into_iter()
            .filter(|word| self.loaded.iter().any(|def| def.name.eq_ignore_ascii_case(word)))
            .collect::<Vec<_>>();
        let mut lines = Vec::new();
        let mut names = Vec::new();
        for name in found.iter().flat_map(|name| self.load_with(name)).collect::<Vec<_>>() {
            let Some(def) = self.loaded.iter().find(|def| def.name == name) else { continue };
            lines.push(format!("- {}: {}", def.name, def.description));
            lines.extend(self.guide_lines(&name).into_iter().map(|line| format!("  - {line}")));
            names.push(name);
        }
        let content = if names.is_empty() {
            let waiting = self.deferred.iter().map(|def| def.name.as_str()).collect::<Vec<_>>();
            let mut text = format!("「{query}」に当てはまる、まだ読み込んでいないツールはありません。");
            if !already.is_empty() {
                text.push_str(&format!(" {} は既に使えます。", already.join(", ")));
            }
            if !waiting.is_empty() {
                text.push_str(&format!(" 読み込めるツール: {}", waiting.join(", ")));
            }
            text
        } else {
            format!("次のツールを読み込みました。このターンの次の呼び出しから使えます。\n{}", lines.join("\n"))
        };
        let mut result = ToolResult::ok(&call.name, &call.id, step, content);
        result.raw = Some(json!({"loaded": names}));
        result
    }

    /// What the model reads of the tool `name` with its definition: its row's
    /// lines (`ToolSpec::guide`, with the app's words put in), and the lines the
    /// app puts under it (`AppPrompt::tool_guides`), whether the tool has a row
    /// (the harness's, the server's own) or is an app's that is only talked to.
    pub fn guide_lines(&self, name: &str) -> Vec<String> {
        match self.index.spec(name) {
            Some(spec) => tool_guide_lines(&spec, &self.app),
            None => self.app.tool_guides.get(name).cloned().unwrap_or_default(),
        }
    }

    /// The tools not loaded yet that `query` asks for, best first: the ones it names,
    /// else the ones whose name and description share its words, else (a
    /// phrase with no spaces, as Japanese is written) its two-letter pieces.
    pub fn matches(&self, query: &str) -> Vec<String> {
        let words = query_words(query);
        let named = self
            .deferred
            .iter()
            .filter(|def| words.iter().any(|word| def.name.eq_ignore_ascii_case(word)))
            .map(|def| def.name.clone())
            .collect::<Vec<_>>();
        if !named.is_empty() {
            return named;
        }
        let haystack = |def: &ToolDef| format!("{} {}", def.name, def.description).to_lowercase();
        let mut scored = self
            .deferred
            .iter()
            .enumerate()
            .map(|(at, def)| {
                let text = haystack(def);
                let by_words = words.iter().filter(|word| text.contains(word.as_str())).count() * 10;
                let by_pieces = pieces(query).iter().filter(|piece| text.contains(piece.as_str())).count();
                (by_words + by_pieces, at, def.name.clone())
            })
            .filter(|(score, _, _)| *score >= 2)
            .collect::<Vec<_>>();
        scored.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
        scored.into_iter().take(SEARCH_LIMIT).map(|(_, _, name)| name).collect()
    }
}

pub fn query_words(query: &str) -> Vec<String> {
    query
        .split(|c: char| c.is_whitespace() || matches!(c, ',' | '、' | '・' | '/'))
        .map(|word| word.trim().to_lowercase())
        .filter(|word| !word.is_empty())
        .collect()
}

/// The query's two-letter pieces that say something: a piece of kana only
/// (の・する・ます) is in every description.
pub fn pieces(query: &str) -> Vec<String> {
    let chars = query.to_lowercase().chars().filter(|c| !c.is_whitespace()).collect::<Vec<_>>();
    let kana = |c: &char| ('\u{3040}'..='\u{309f}').contains(c);
    let mut out = chars
        .windows(2)
        .filter(|pair| !pair.iter().all(kana))
        .map(|pair| pair.iter().collect::<String>())
        .collect::<Vec<_>>();
    out.sort();
    out.dedup();
    out
}

/// A description's first sentence (up to its `。` or the end of its first line).
pub fn first_sentence(description: &str) -> &str {
    description.split_inclusive(['。', '\n']).next().unwrap_or(description).trim()
}

/// Why the one line `def` is named by does not say what it is for, if it does
/// not: it has no first sentence, or the first sentence is cut at
/// `SUMMARY_CHARS`. The tests of every tool offered ask it (an app's too).
#[cfg(any(test, feature = "test-support"))]
pub fn cut_summary(def: &ToolDef) -> Option<String> {
    let first = first_sentence(&def.description);
    let chars = first.chars().count();
    if first.is_empty() {
        return Some(format!("{}: no first sentence", def.name));
    }
    (chars > SUMMARY_CHARS).then(|| format!("{}: the first sentence is cut at {SUMMARY_CHARS} ({chars} chars): {first}", def.name))
}

/// A description's first sentence, cut to one line.
pub fn summary(description: &str) -> String {
    trim_text(first_sentence(description), SUMMARY_CHARS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The app gives `read_file` up front for the turn (`HostToolSpec::up_front`);
    /// every other tool is named in one line.
    fn def(name: &str, description: &str) -> ToolDef {
        ToolDef { name: name.to_string(), description: description.to_string(), parameters: json!({"type": "object", "properties": {}}), up_front: name == "read_file", loads_with: Vec::new() }
    }

    fn call(name: &str, arguments: Value) -> ToolCall {
        ToolCall { id: "c1".to_string(), name: name.to_string(), arguments }
    }

    /// read_file is given up front, yt_dlp_download and the MCP tool `mcp__s__issue`
    /// are named, and tool_search comes with them.
    fn set() -> ToolSet {
        ToolSet::from_offered(vec![
            def("read_file", "ファイルを読みます。"),
            def("yt_dlp_download", "yt-dlp で動画をダウンロードする確認待ち操作を作成します。"),
            def(TOOL_SEARCH_TOOL, "ツールの定義を読み込みます。"),
            def("mcp__s__issue", "GitHub の issue を作ります。"),
        ], ToolIndex::default())
    }

    #[test]
    fn what_is_given_up_front_is_loaded_and_the_rest_is_named() {
        let tools = set();
        assert_eq!(tools.names(), ["read_file", TOOL_SEARCH_TOOL]);
        let index = tools.index_lines();
        assert!(index.contains("  - yt_dlp_download: yt-dlp で動画をダウンロードする確認待ち操作を作成します。"), "{index}");
        assert!(index.contains("  - mcp__s__issue: GitHub の issue を作ります。"), "{index}");
        // Nothing to load: no search either.
        let core = ToolSet::from_offered(vec![def("read_file", "x"), def(TOOL_SEARCH_TOOL, "y")], ToolIndex::default());
        assert_eq!(core.names(), ["read_file"]);
        assert_eq!(core.index_lines(), "");
    }

    /// A tool not loaded, called by name, is loaded and the call may run, with
    /// its guide lines for the result (once: the next call has read them); one
    /// not offered at all is a final error that names what can be loaded.
    #[test]
    fn calling_a_tool_not_loaded_loads_it_and_lets_the_call_run() {
        let mut tools = set();
        assert!(matches!(tools.check("yt_dlp_download"), Ok(Some(_))), "loaded by this call");
        assert!(tools.names().contains(&"yt_dlp_download".to_string()));
        assert_eq!(tools.check("yt_dlp_download").ok(), Some(None), "already loaded: nothing more to tell");
        let missing = tools.check("delete_everything").unwrap_err();
        assert_eq!(missing.kind, Failure::Final);
        assert!(missing.contains("delete_everything") && missing.contains("read_file") && missing.contains("mcp__s__issue"), "{missing}");
    }

    /// Loading puts the definition at the end: what was sent before keeps
    /// its place, so a cache matching from the front still holds.
    #[test]
    fn loading_appends_without_moving_the_rest() {
        let mut tools = set();
        let before = tools.schema().to_vec();
        let result = tools.search(&call(TOOL_SEARCH_TOOL, json!({"query": "動画をダウンロードしたい"})), 1);
        assert!(result.content.contains("yt_dlp_download"), "{}", result.content);
        assert_eq!(&tools.schema()[..before.len()], &before[..]);
        assert_eq!(tools.names().last().map(String::as_str), Some("yt_dlp_download"));
        assert!(!tools.index_lines().contains("yt_dlp_download"));
    }

    #[test]
    fn a_search_finds_by_name_and_by_words() {
        let mut tools = set();
        let by_name = tools.search(&call(TOOL_SEARCH_TOOL, json!({"query": "mcp__s__issue"})), 1);
        assert_eq!(by_name.raw.as_ref().unwrap()["loaded"], json!(["mcp__s__issue"]));
        let none = tools.search(&call(TOOL_SEARCH_TOOL, json!({"query": "天気"})), 2);
        assert!(none.content.contains("ありません") && none.content.contains("yt_dlp_download"), "{}", none.content);
        let again = tools.search(&call(TOOL_SEARCH_TOOL, json!({"query": "read_file"})), 3);
        assert!(again.content.contains("read_file は既に使えます"), "{}", again.content);
    }

    /// A tool that comes with another is loaded with it, by a search or by a
    /// call (claude-sheet-collabora-2026-12-04.md).
    #[test]
    fn a_tool_loads_the_tools_that_come_with_it() {
        let paired = || {
            let mut read = def("sheet_read", "表を読みます。");
            read.loads_with = vec!["sheet_edit".to_string()];
            ToolSet::from_offered(vec![read, def("sheet_edit", "表を直します。"), def(TOOL_SEARCH_TOOL, "x"), def("other", "y")], ToolIndex::default())
        };
        let mut searched = paired();
        let result = searched.search(&call(TOOL_SEARCH_TOOL, json!({"query": "sheet_read"})), 1);
        assert_eq!(result.raw.as_ref().unwrap()["loaded"], json!(["sheet_read", "sheet_edit"]));
        assert!(result.content.contains("- sheet_edit: 表を直します。"), "{}", result.content);
        let mut called = paired();
        assert!(matches!(called.check("sheet_read"), Ok(Some(_))));
        assert_eq!(called.check("sheet_edit").ok(), Some(None), "loaded with the read");
        let mut resumed = paired();
        resumed.load_called(&json!({"role": "assistant", "tool_calls": [{"id": "x", "function": {"name": "sheet_read", "arguments": {}}}]}));
        assert_eq!(resumed.check("sheet_edit").ok(), Some(None), "the turn after the read's card has the edit too");
    }

    /// The card answered before the turn calls its tool: the turn loads it.
    #[test]
    fn a_call_in_the_request_loads_its_tool() {
        let mut tools = set();
        tools.load_called(&json!({"role": "assistant", "tool_calls": [{"id": "x", "function": {"name": "yt_dlp_download", "arguments": {}}}]}));
        assert_eq!(tools.check("yt_dlp_download").ok(), Some(None));
    }

    /// A child keeps its share; the search stays only while there is
    /// something left to load.
    #[test]
    fn a_child_keeps_its_share() {
        let reads = set().retain(|def| def.name == "read_file");
        assert_eq!(reads.names(), ["read_file"]);
        assert_eq!(reads.index_lines(), "");
        let with_mcp = set().retain(|def| def.name != "yt_dlp_download");
        assert_eq!(with_mcp.names(), ["read_file", TOOL_SEARCH_TOOL]);
        assert!(with_mcp.index_lines().contains("mcp__s__issue"));
    }

    /// Before it is loaded, the model knows a tool by one line: its first
    /// sentence. So every built-in tool's first sentence says what it is for,
    /// whole, within the line (chat-tools-on-demand-2026-11-30.md D3).
    #[test]
    fn every_built_in_tool_is_named_by_a_whole_first_sentence() {
        let chat = crate::testing::test_chat();
        let mut settings = (*chat.settings.current()).clone();
        settings.code_sandbox_enabled = true;
        let rows = TurnModels::for_test(&chat.context).rows().to_vec();
        let offer = Offer::new(&settings, &*chat.liveness, &rows);
        let cut = Tool::ALL.iter().map(|tool| (tool.spec().definition)(&offer)).filter_map(|def| cut_summary(&def)).collect::<Vec<_>>();
        assert!(cut.is_empty(), "{cut:#?}");
    }
}
