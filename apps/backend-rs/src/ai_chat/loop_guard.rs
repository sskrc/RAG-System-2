//! What the tool loop checks before it runs a call again and before it takes
//! an answer as final (ai-chat-write-file-args-2026-09-27.md).
//!
//! A small model does not notice on its own that it is stuck: gemma4:e4b sent
//! the same failing `write_file` eleven times, each with a freshly rewritten
//! body so that no two calls looked alike, and then reported the three files
//! it never wrote as done.

use super::*;

/// What the refusal says it does.
const REFUSAL_MARKER: &str = "これ以上同じ引数では実行しません";
/// Failures of one signature before the call is refused.
const REPEAT_LIMIT: usize = 2;

/// Arguments that carry what a call writes rather than where
/// (`ToolSpec::body`). A retry that only rewrites the body fails the same
/// way, so the signature leaves them out.
fn body_arguments(tool: &str) -> &'static [&'static str] {
    Tool::named(tool).map_or(&[], |tool| tool.spec().body)
}

/// What counts as "the same call" for the repeat guard.
pub(super) fn call_signature(name: &str, arguments: &Value) -> String {
    let body = body_arguments(name);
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
pub(super) struct RepeatGuard {
    /// signature → (failures, the last error that was not a refusal)
    failures: HashMap<String, (usize, String)>,
}

impl RepeatGuard {
    /// The error to return instead of running the call, once it has failed
    /// often enough. It repeats the last real error: "do not repeat" alone
    /// was read by the model as "the system cannot write this content twice".
    pub(super) fn refusal(&self, tool: &str, signature: &str) -> Option<ToolError> {
        let (count, last_error) = self.failures.get(signature)?;
        if *count < REPEAT_LIMIT {
            return None;
        }
        let body_note = if body_arguments(tool).is_empty() {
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
    pub(super) fn record_failure(&mut self, signature: String, error: &str) {
        let entry = self.failures.entry(signature).or_insert((0, String::new()));
        entry.0 += 1;
        entry.1 = error.to_string();
    }

    /// Something in storage changed (a folder was made, a file written), so
    /// a call that failed before may go through now.
    pub(super) fn forget(&mut self) {
        self.failures.clear();
    }
}

/// A file operation that failed and has not since gone through for the same
/// path.
#[derive(Debug, Clone)]
struct FailedFileOperation {
    tool: String,
    path: Option<String>,
    error: String,
}

/// The turn's file operations that are still failed.
#[derive(Debug, Clone, Default)]
pub(super) struct FileOperationLedger {
    failed: Vec<FailedFileOperation>,
}

/// The path a file operation is about: `None` for any other tool,
/// `Some(None)` when the arguments name none.
fn operation_path(tool: &str, args: &Value) -> Option<Option<String>> {
    let path = match Tool::named(tool)? {
        Tool::WriteFile => write_file_destination(args).ok().or_else(|| {
            field_str_any(args, &["target", "path", "file", "filename", "name"])
                .map(normalize_virtual_path)
        }),
        Tool::EditFileReplace | Tool::EditFileLines | Tool::DeleteFile | Tool::MoveFile => {
            field_str_any(args, &["target", "path", "file"]).map(normalize_virtual_path)
        }
        Tool::CreateDirectory => directory_target(args).ok().map(normalize_virtual_path),
        _ => return None,
    };
    Some(path)
}

/// Operations that can stand in for each other: a failed `write_file` is
/// done once the same file is edited instead (the tools that edit text).
fn family(tool: &str) -> &str {
    match Tool::named(tool).map(Tool::class) {
        Some(ToolClass::EditText) => "content",
        _ => tool,
    }
}

/// Whether succeeding at `done` settles a failure at `failed`: the same path,
/// or a folder above it — `write_file` with the folder as `target` fails, and
/// the retry that names the file inside it is the same piece of work.
fn settles(done: &str, failed: &str) -> bool {
    done == failed || failed == "/" || done.starts_with(&format!("{failed}/"))
}

impl FileOperationLedger {
    /// Notes how a call ended. A failure stays until the same kind of
    /// operation succeeds on its path (or below it); a failure that named no
    /// path, until the same kind succeeds anywhere.
    pub(super) fn record(&mut self, tool: &str, args: &Value, error: Option<&str>) {
        let Some(path) = operation_path(tool, args) else {
            return;
        };
        let kind = family(tool);
        match error {
            Some(error) => {
                self.failed
                    .retain(|item| family(&item.tool) != kind || item.path != path);
                self.failed.push(FailedFileOperation {
                    tool: tool.to_string(),
                    path,
                    error: error.to_string(),
                });
            }
            None => self.failed.retain(|item| {
                if family(&item.tool) != kind {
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
pub(super) fn unfinished_work_reprompt(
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

    #[test]
    fn a_rewritten_body_is_still_the_same_call() {
        let a = call_signature(
            "write_file",
            &json!({"target": "/GemmaTest", "filename": "index.html", "content": "<p>1</p>"}),
        );
        let b = call_signature(
            "write_file",
            &json!({"target": "/GemmaTest", "filename": "index.html", "content": "<p>2</p>"}),
        );
        assert_eq!(a, b);
        let elsewhere = call_signature(
            "write_file",
            &json!({"target": "/GemmaTest/index.html", "content": "<p>2</p>"}),
        );
        assert_ne!(a, elsewhere);
        // Where nothing is a body, every argument counts.
        assert_ne!(
            call_signature("run_code", &json!({"code": "print(1)"})),
            call_signature("run_code", &json!({"code": "print(2)"}))
        );
    }

    #[test]
    fn the_refusal_names_the_error_it_repeats() {
        let mut ctx = ChatSessionState::default();
        let call = ToolCall { id: "c".to_string(), name: "write_file".to_string(), arguments: json!({"target": "/a"}) };
        let signature = call_signature("write_file", &call.arguments);
        let failed = || ToolResult::err("write_file", "c", 1, "/a はフォルダです。".to_string());
        ctx.note_failed_call(&call, signature.clone(), &failed());
        assert!(ctx.repeat_guard.refusal("write_file", &signature).is_none());
        ctx.note_failed_call(&call, signature.clone(), &failed());
        let refusal = ctx.repeat_guard.refusal("write_file", &signature).expect("refused");
        assert!(refusal.message.contains("/a はフォルダです。"), "{}", refusal.message);

        // The refusal is told as final, and is not a failure of its own: it
        // does not become the error it quotes, nor a file operation.
        let refused = ToolResult::err("write_file", "c", 1, refusal);
        assert_eq!(refused.retryable, Some(false));
        ctx.note_failed_call(&call, signature.clone(), &refused);
        assert!(ctx.repeat_guard.refusal("write_file", &signature).unwrap().message.contains("/a はフォルダです。"));
        assert_eq!(ctx.file_operations.failed.len(), 1);

        ctx.repeat_guard.forget();
        assert!(ctx.repeat_guard.refusal("write_file", &signature).is_none());
    }

    #[test]
    fn a_failure_stays_open_until_the_same_path_goes_through() {
        let mut ledger = FileOperationLedger::default();
        let folder_and_name = json!({"target": "/GemmaTest", "filename": "style.css"});
        ledger.record("write_file", &json!({"target": "/GemmaTest"}), Some("/GemmaTest はフォルダです。"));
        ledger.record("write_file", &folder_and_name, Some("保存先フォルダがありません"));
        ledger.record("write_file", &json!({"content": "x"}), Some("target が必要です。"));
        ledger.record("search_files", &json!({"query": "x"}), Some("boom"));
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
        ledger.record("create_directory", &json!({"target": "/GemmaTest/"}), None);
        assert_eq!(ledger.failed.len(), 3);
        // The file inside the folder that was mistaken for the file settles
        // that failure, the path-less one, and its own.
        ledger.record("edit_file_lines", &json!({"target": "/GemmaTest/style.css"}), None);
        assert!(ledger.failed.is_empty(), "{:?}", ledger.failed);
        assert!(unfinished_work_reprompt(&ledger, &todos[..1], super::language::Language::Ja).is_none());

        // Another file does not settle this one.
        ledger.record("write_file", &json!({"target": "/a/index.html"}), Some("boom"));
        ledger.record("write_file", &json!({"target": "/a/other.html"}), None);
        assert_eq!(ledger.failed.len(), 1);
    }
}
