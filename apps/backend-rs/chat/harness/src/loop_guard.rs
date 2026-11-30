//! What the tool loop checks before it runs a call again and before it takes
//! an answer as final (ai-chat-write-file-args-2026-09-27.md).
//!
//! A small model does not notice on its own that it is stuck: gemma4:e4b sent
//! the same failing `write_file` eleven times, each with a freshly rewritten
//! body so that no two calls looked alike, and then reported the three files
//! it never wrote as done.

use super::*;

/// What the refusal says it does.
pub const REFUSAL_MARKER: &str = "これ以上同じ引数では実行しません";
/// Failures of one signature before the call is refused.
pub const REPEAT_LIMIT: usize = 2;

/// What counts as "the same call" for the repeat guard.
pub fn call_signature(index: &ToolIndex, name: &str, arguments: &Value) -> String {
    let body = index.body_arguments(name);
    let args = match arguments {
        Value::Object(map) if !body.is_empty() => {
            let mut map = map.clone();
            for key in body {
                map.remove(*key);
            }
            serde_json::to_string(&Value::Object(map))
        }
        other => serde_json::to_string(other),
    }
    .unwrap_or_else(|_| "{}".to_string());
    format!("{name}:{args}")
}

/// Calls that keep failing with the same arguments.
#[derive(Debug, Clone, Default)]
pub struct RepeatGuard {
    /// signature → (failures, the last error that was not a refusal)
    pub failures: HashMap<String, (usize, String)>,
}

impl RepeatGuard {
    /// The error to return instead of running the call, once it has failed
    /// often enough. It repeats the last real error: "do not repeat" alone
    /// was read by the model as "the system cannot write this content twice".
    pub fn refusal(&self, index: &ToolIndex, tool: &str, signature: &str) -> Option<ToolError> {
        let (count, last_error) = self.failures.get(signature)?;
        if *count < REPEAT_LIMIT {
            return None;
        }
        let body_note = if index.body_arguments(tool).is_empty() {
            ""
        } else {
            " 書き込む内容だけを変えた呼び出しも同じ引数とみなします。"
        };
        Some(ToolError::repeated(format!(
            "同じ引数の {tool} が {count} 回失敗しているため、{REFUSAL_MARKER}。前回のエラー: {}\nエラーの内容に合わせて引数を直すか、別の Tool を使ってください。{body_note}",
            trim_text(last_error, 400)
        )))
    }

    /// A failure of the call (a refusal is not recorded: `note_failed_call`).
    pub fn record_failure(&mut self, signature: String, error: &str) {
        let entry = self.failures.entry(signature).or_insert((0, String::new()));
        entry.0 += 1;
        entry.1 = error.to_string();
    }

    /// Something in storage changed (a folder was made, a file written), so
    /// a call that failed before may go through now.
    pub fn forget(&mut self) {
        self.failures.clear();
    }
}

/// A call that came back the same, again and again (chat-thinking-loop-2026-11-30.md,
/// the loop across steps).
///
/// A small model goes round in its calls as well as in its thinking: on dev the
/// same `browser_navigate` ran 38 times in a row, each time with the same page,
/// and the same snapshot 30 times. [`RepeatGuard`] counts failures only; this
/// counts a call that succeeds with the same arguments and brings back the same
/// result as the one just before it. A call whose result changes (a scroll, a
/// picture made again) is no repeat. The web search's results and a request's
/// answer differ a little each time (an ordering, a snippet), so for the tools
/// that reach the web the same arguments are the same call.
#[derive(Debug, Default)]
pub struct UnchangedCalls {
    /// The last call that went through: its signature and what it came back with.
    last: Option<(String, u64)>,
    /// How many times in a row it came back unchanged after the first.
    repeats: usize,
    /// How many times a call was refused for it.
    refusals: usize,
}

/// How many times in a row a call may come back unchanged: the next one is refused.
pub const UNCHANGED_REPEATS: usize = 1;
/// Refusals after which the turn stops ([`UnchangedCalls::gave_up`]).
pub const UNCHANGED_REFUSALS: usize = 2;

impl UnchangedCalls {
    /// What a call is compared by: its result, or for a tool that reaches the
    /// web nothing but its arguments.
    fn result_key(index: &ToolIndex, tool: &str, content: &str) -> u64 {
        use std::hash::{Hash, Hasher};
        if matches!(index.class(tool), Some(ToolClass::WebSearch | ToolClass::HttpRequest)) {
            return 0;
        }
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        content.hash(&mut hasher);
        hasher.finish()
    }

    /// Whether `signature` would be refused now: it is the call that just came
    /// back unchanged as often as it may.
    pub fn refuses(&self, signature: &str) -> bool {
        self.repeats >= UNCHANGED_REPEATS && self.last.as_ref().is_some_and(|(last, _)| last == signature)
    }

    /// The refusal of `signature`, when it is refused ([`Self::refuses`]), counted.
    pub fn refusal(&mut self, tool: &str, signature: &str, language: language::Language) -> Option<ToolError> {
        if !self.refuses(signature) {
            return None;
        }
        self.refusals += 1;
        let times = self.repeats + 1;
        Some(ToolError::repeated(match language {
            language::Language::En => format!("{tool} was called with the same arguments {times} times in a row and came back the same each time, so it is not run again. Use the result you have to go on, or answer."),
            _ => format!("{tool} を同じ引数で {times} 回続けて呼び、毎回同じ結果でした。もう一度呼んでも変わらないので実行しません。前の結果を使って先へ進むか、答えてください。"),
        }))
    }

    /// A call that went through, and what it came back with; the words for the
    /// model when it came back as the one before it did.
    pub fn record(&mut self, index: &ToolIndex, tool: &str, signature: &str, content: &str, language: language::Language) -> Option<&'static str> {
        let key = (signature.to_string(), Self::result_key(index, tool, content));
        if self.last.as_ref() == Some(&key) {
            self.repeats += 1;
            return Some(match language {
                language::Language::En => "(This call had the same arguments as the one just before and came back the same: calling it again will not change it. Go on from this result.)",
                _ => "(直前と同じ引数の呼び出しで、結果も同じでした。もう一度呼んでも変わりません。この結果を使って先へ進んでください。)",
            });
        }
        self.last = Some(key);
        self.repeats = 0;
        None
    }

    /// A call failed: the run of unchanged calls is broken.
    pub fn broken(&mut self) {
        self.last = None;
        self.repeats = 0;
    }

    /// The model was refused as often as the turn bears: it stops
    /// (`AgentLoop::step`).
    pub fn gave_up(&self) -> bool {
        self.refusals >= UNCHANGED_REFUSALS
    }
}

/// What the turn says when it stops because the same call kept coming back.
pub fn unchanged_calls_said(language: language::Language) -> &'static str {
    match language {
        language::Language::En => "The same call kept being made with the same result, so the answer was stopped here. Please say what you need in other words, or what to try instead.",
        _ => "同じ呼び出しを同じ結果のまま繰り返していたので、ここで止めました。言い方を変えるか、ほかに試すことを教えてください。",
    }
}

/// A file operation that failed and has not since gone through for the same
/// path.
#[derive(Debug, Clone)]
pub struct FailedFileOperation {
    pub tool: String,
    pub path: Option<String>,
    pub error: String,
}

/// The turn's file operations that are still failed.
#[derive(Debug, Clone, Default)]
pub struct FileOperationLedger {
    pub failed: Vec<FailedFileOperation>,
}

/// The path a call that changes a place is about: `None` for any other
/// tool, `Some(None)` when the arguments name none (`ToolSpec::target`).
pub fn operation_path(index: &ToolIndex, tool: &str, args: &Value) -> Option<Option<String>> {
    if let Some(target) = index.spec(tool).and_then(|spec| spec.target) {
        return Some(target(args));
    }
    // A tool of an app that is only talked to says which arguments name it.
    let tracked = index.tracked_tool(tool)?;
    let named = tracked
        .target_args
        .iter()
        .filter_map(|key| args.get(key).and_then(Value::as_str))
        .map(|path| path.trim().trim_end_matches('/'))
        .find(|path| !path.is_empty());
    Some(named.map(str::to_string))
}

/// Operations that can stand in for each other: a failed `write_file` is
/// done once the same file is edited instead (the tools that edit text).
pub fn family<'a>(index: &'a ToolIndex, tool: &'a str) -> &'a str {
    if let Some(family) = index.tracked_tool(tool).and_then(|tracked| tracked.family.as_deref()) {
        return family;
    }
    match index.class(tool) {
        Some(ToolClass::EditText) => "content",
        _ => tool,
    }
}

/// Whether succeeding at `done` settles a failure at `failed`: the same path,
/// or a folder above it — `write_file` with the folder as `target` fails, and
/// the retry that names the file inside it is the same piece of work.
pub fn settles(done: &str, failed: &str) -> bool {
    done == failed || failed == "/" || done.starts_with(&format!("{failed}/"))
}

impl FileOperationLedger {
    /// Notes how a call ended. A failure stays until the same kind of
    /// operation succeeds on its path (or below it); a failure that named no
    /// path, until the same kind succeeds anywhere.
    pub fn record(&mut self, index: &ToolIndex, tool: &str, args: &Value, error: Option<&str>) {
        let Some(path) = operation_path(index, tool, args) else {
            return;
        };
        let kind = family(index, tool);
        match error {
            Some(error) => {
                self.failed
                    .retain(|item| family(index, &item.tool) != kind || item.path != path);
                self.failed.push(FailedFileOperation {
                    tool: tool.to_string(),
                    path,
                    error: error.to_string(),
                });
            }
            None => self.failed.retain(|item| {
                if family(index, &item.tool) != kind {
                    return true;
                }
                match (&item.path, &path) {
                    (None, _) => false,
                    (Some(failed), Some(done)) => !settles(done, failed),
                    (Some(_), None) => true,
                }
            }),
        }
    }
}

/// Sent back instead of accepting the answer while work is visibly
/// unfinished: an operation that failed and was never redone, or a checklist
/// item left open. The loop asks once per turn; a model that then says
/// plainly what it could not do is taken at its word.
pub fn unfinished_work_reprompt(
    ledger: &FileOperationLedger,
    todos: &[Value],
    language: super::language::Language,
) -> Option<Value> {
    let open_todos = todos
        .iter()
        .filter_map(|todo| {
            let status = todo.get("status").and_then(Value::as_str)?;
            matches!(status, "pending" | "in_progress").then(|| {
                let content = todo.get("content").and_then(Value::as_str).unwrap_or("");
                format!("- [{status}] {}", trim_text(content, 120))
            })
        })
        .collect::<Vec<_>>();
    if ledger.failed.is_empty() && open_todos.is_empty() {
        return None;
    }
    let mut text = String::from(
        "まだ最終回答にしないでください。このターンの作業に終わっていないものがあります。\n",
    );
    if !ledger.failed.is_empty() {
        text.push_str("\n失敗したまま、後で成功していない操作:\n");
        for item in ledger.failed.iter().take(8) {
            text.push_str(&format!(
                "- {} {}: {}\n",
                item.tool,
                item.path.as_deref().unwrap_or("(path 未指定)"),
                trim_text(&item.error, 200)
            ));
        }
    }
    if !open_todos.is_empty() {
        text.push_str("\n作業リストで未完了のままの項目:\n");
        for line in open_todos.iter().take(10) {
            text.push_str(line);
            text.push('\n');
        }
    }
    text.push_str(
        "\n成功していない操作を「完了した」「作成した」と書いてはいけません。\
         続けられるなら Tool を呼んで続けてください。既に終わっている項目は todo_write で状態を更新してください。\
         どうしても続けられないときだけ、何ができて何ができなかったかをそのまま最終回答してください。\n\
         この確認はシステムからのもので、ユーザーには見えていません。最終回答ではこの確認に触れず (「ご指摘の通り」などと書かず)、\
         元の依頼への回答として書いてください。",
    );
    text.push('\n');
    text.push_str(language.reply_instruction());
    Some(json!({"role": "user", "content": text}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tracked(name: &str, family: Option<&str>) -> HostToolSpec {
        HostToolSpec { target_args: vec!["path".into(), "name".into()], family: family.map(str::to_string), ..HostToolSpec::new(name, "d", json!({"type": "object"})) }
    }

    /// A tool of an app that is only talked to, and says what its calls change,
    /// is followed by the ledger of work left undone as a tool of the process
    /// is: a failure stays until the same place is done by a tool of its
    /// family, and the turn is sent back while one is left.
    #[test]
    fn a_tool_of_an_app_is_followed_by_what_it_says_it_changes() {
        let specs = [tracked("put_note", Some("content")), tracked("edit_note", Some("content")), tracked("drop_note", None), HostToolSpec::new("find_note", "d", json!({"type": "object"}))];
        let index = ToolIndex::default().with_tracked(specs.iter());
        let mut ledger = FileOperationLedger::default();
        ledger.record(&index, "put_note", &json!({"path": "/n/a/"}), Some("denied"));
        ledger.record(&index, "find_note", &json!({"path": "/n/a"}), Some("not found"));
        assert_eq!(ledger.failed.len(), 1, "a tool that names no target is not followed");
        assert_eq!(ledger.failed[0].path.as_deref(), Some("/n/a"));
        assert!(unfinished_work_reprompt(&ledger, &[], super::super::language::Language::Ja).is_some(), "the turn is not let end on it");

        ledger.record(&index, "drop_note", &json!({"path": "/n/a"}), None);
        assert_eq!(ledger.failed.len(), 1, "another family does not settle it");
        ledger.record(&index, "edit_note", &json!({"path": "/n/a"}), None);
        assert!(ledger.failed.is_empty(), "the same place done by a tool of its family");
        assert!(unfinished_work_reprompt(&ledger, &[], super::super::language::Language::Ja).is_none());
    }

    /// The rows of an app of the process whose tools change files, as the
    /// files' app of RAG-System had them: what a call is about is read off
    /// its arguments, and `content` is a body (a rewritten body is not a
    /// different call).
    fn files_index() -> ToolIndex {
        fn named(args: &Value) -> Option<String> {
            ["target", "path", "file"].iter().find_map(|key| args.get(key).and_then(Value::as_str)).map(|path| path.trim().trim_end_matches('/').to_string()).filter(|path| !path.is_empty())
        }
        fn written(args: &Value) -> Option<String> {
            match (named(args), args.get("filename").and_then(Value::as_str)) {
                (Some(folder), Some(name)) => Some(format!("{folder}/{name}")),
                (target, _) => target,
            }
        }
        let base = Tool::TodoWrite.spec();
        let edits = |name: &'static str, target: fn(&Value) -> Option<String>| ToolSpec { name, class: ToolClass::EditText, body: &["content", "replacement", "replace"], target: Some(target), ..base.clone() };
        ToolIndex::new(vec![
            edits("write_file", written),
            edits("edit_file_lines", named),
            ToolSpec { name: "create_directory", class: ToolClass::ChangeFiles, target: Some(named), ..base.clone() },
            ToolSpec { name: "search_files", class: ToolClass::Read, ..base.clone() },
        ])
    }

    #[test]
    fn a_rewritten_body_is_still_the_same_call() {
        let a = call_signature(&files_index(),
            "write_file",
            &json!({"target": "/GemmaTest", "filename": "index.html", "content": "<p>1</p>"}),
        );
        let b = call_signature(&files_index(),
            "write_file",
            &json!({"target": "/GemmaTest", "filename": "index.html", "content": "<p>2</p>"}),
        );
        assert_eq!(a, b);
        let elsewhere = call_signature(&files_index(),
            "write_file",
            &json!({"target": "/GemmaTest/index.html", "content": "<p>2</p>"}),
        );
        assert_ne!(a, elsewhere);
        // Where nothing is a body, every argument counts.
        assert_ne!(
            call_signature(&files_index(), "run_code", &json!({"code": "print(1)"})),
            call_signature(&files_index(), "run_code", &json!({"code": "print(2)"}))
        );
    }

    #[test]
    fn the_refusal_names_the_error_it_repeats() {
        let mut ctx = ChatSessionState { tools: files_index(), ..Default::default() };
        let call = ToolCall { id: "c".to_string(), name: "write_file".to_string(), arguments: json!({"target": "/a"}) };
        let signature = call_signature(&files_index(), "write_file", &call.arguments);
        let failed = || ToolResult::err("write_file", "c", 1, "/a はフォルダです。".to_string());
        ctx.note_failed_call(&call, signature.clone(), &failed());
        assert!(ctx.repeat_guard.refusal(&files_index(), "write_file", &signature).is_none());
        ctx.note_failed_call(&call, signature.clone(), &failed());
        let refusal = ctx.repeat_guard.refusal(&files_index(), "write_file", &signature).expect("refused");
        assert!(refusal.message.contains("/a はフォルダです。"), "{}", refusal.message);

        // The refusal is told as final, and is not a failure of its own: it
        // does not become the error it quotes, nor a file operation.
        let refused = ToolResult::err("write_file", "c", 1, refusal);
        assert_eq!(refused.retryable, Some(false));
        ctx.note_failed_call(&call, signature.clone(), &refused);
        assert!(ctx.repeat_guard.refusal(&files_index(), "write_file", &signature).unwrap().message.contains("/a はフォルダです。"));
        assert_eq!(ctx.file_operations.failed.len(), 1);

        ctx.repeat_guard.forget();
        assert!(ctx.repeat_guard.refusal(&files_index(), "write_file", &signature).is_none());
    }

    #[test]
    fn a_failure_stays_open_until_the_same_path_goes_through() {
        let mut ledger = FileOperationLedger::default();
        let folder_and_name = json!({"target": "/GemmaTest", "filename": "style.css"});
        ledger.record(&files_index(), "write_file", &json!({"target": "/GemmaTest"}), Some("/GemmaTest はフォルダです。"));
        ledger.record(&files_index(), "write_file", &folder_and_name, Some("保存先フォルダがありません"));
        ledger.record(&files_index(), "write_file", &json!({"content": "x"}), Some("target が必要です。"));
        ledger.record(&files_index(), "search_files", &json!({"query": "x"}), Some("boom"));
        assert_eq!(ledger.failed.len(), 3);

        let todos = vec![
            json!({"content": "index.html", "status": "completed"}),
            json!({"content": "style.css", "status": "pending"}),
        ];
        let reprompt = unfinished_work_reprompt(&ledger, &todos, super::language::Language::Ja).expect("reprompt");
        let text = reprompt["content"].as_str().unwrap();
        assert!(text.contains("/GemmaTest/style.css"), "{text}");
        assert!(text.contains("(path 未指定)"), "{text}");
        assert!(text.contains("[pending] style.css") && !text.contains("index.html\n"), "{text}");
        // Answered as if the user had said it, the check leaked into the reply.
        assert!(text.contains("ユーザーには見えていません"), "{text}");

        // Making the folder is not writing the file.
        ledger.record(&files_index(), "create_directory", &json!({"target": "/GemmaTest/"}), None);
        assert_eq!(ledger.failed.len(), 3);
        // The file inside the folder that was mistaken for the file settles
        // that failure, the path-less one, and its own.
        ledger.record(&files_index(), "edit_file_lines", &json!({"target": "/GemmaTest/style.css"}), None);
        assert!(ledger.failed.is_empty(), "{:?}", ledger.failed);
        assert!(unfinished_work_reprompt(&ledger, &todos[..1], super::language::Language::Ja).is_none());

        // Another file does not settle this one.
        ledger.record(&files_index(), "write_file", &json!({"target": "/a/index.html"}), Some("boom"));
        ledger.record(&files_index(), "write_file", &json!({"target": "/a/other.html"}), None);
        assert_eq!(ledger.failed.len(), 1);
    }

    /// chat-thinking-loop-2026-11-30.md: the same call with the same result is
    /// said to be so, then refused, and twice refused the turn gives up; a call
    /// whose result changes, or a failure between, starts the count again.
    #[test]
    fn a_call_that_comes_back_unchanged_is_said_then_refused() {
        let index = ToolIndex::default();
        let ja = language::Language::Ja;
        let mut guard = UnchangedCalls::default();
        assert!(guard.record(&index, "look", "look:{}", "page", ja).is_none());
        assert!(guard.record(&index, "look", "look:{}", "page", ja).is_some(), "said the second time");
        assert!(guard.refuses("look:{}"));
        assert!(!guard.refuses("look:{\"a\":1}"), "another call goes");
        assert!(guard.refusal("look", "look:{}", ja).is_some());
        assert!(!guard.gave_up());
        assert!(guard.refusal("look", "look:{}", ja).is_some());
        assert!(guard.gave_up());

        let mut scrolling = UnchangedCalls::default();
        for page in ["one", "two", "three", "four"] {
            assert!(scrolling.record(&index, "scroll", "scroll:{}", page, ja).is_none(), "a result that changes is no repeat");
        }
        assert!(!scrolling.refuses("scroll:{}"));
        let mut broken = UnchangedCalls::default();
        broken.record(&index, "look", "look:{}", "page", ja);
        broken.broken();
        assert!(broken.record(&index, "look", "look:{}", "page", ja).is_none(), "a failure between starts again");
    }
}
