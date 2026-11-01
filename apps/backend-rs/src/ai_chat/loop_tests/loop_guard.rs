//! The tests of `ai_harness::loop_guard`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rewritten_body_is_still_the_same_call() {
        let a = call_signature(&own_index(), 
            "write_file",
            &json!({"target": "/GemmaTest", "filename": "index.html", "content": "<p>1</p>"}),
        );
        let b = call_signature(&own_index(), 
            "write_file",
            &json!({"target": "/GemmaTest", "filename": "index.html", "content": "<p>2</p>"}),
        );
        assert_eq!(a, b);
        let elsewhere = call_signature(&own_index(), 
            "write_file",
            &json!({"target": "/GemmaTest/index.html", "content": "<p>2</p>"}),
        );
        assert_ne!(a, elsewhere);
        // Where nothing is a body, every argument counts.
        assert_ne!(
            call_signature(&own_index(), "run_code", &json!({"code": "print(1)"})),
            call_signature(&own_index(), "run_code", &json!({"code": "print(2)"}))
        );
    }

    #[test]
    fn the_refusal_names_the_error_it_repeats() {
        let mut ctx = ChatSessionState { tools: own_index(), ..Default::default() };
        let call = ToolCall { id: "c".to_string(), name: "write_file".to_string(), arguments: json!({"target": "/a"}) };
        let signature = call_signature(&own_index(), "write_file", &call.arguments);
        let failed = || ToolResult::err("write_file", "c", 1, "/a はフォルダです。".to_string());
        ctx.note_failed_call(&call, signature.clone(), &failed());
        assert!(ctx.repeat_guard.refusal(&own_index(), "write_file", &signature).is_none());
        ctx.note_failed_call(&call, signature.clone(), &failed());
        let refusal = ctx.repeat_guard.refusal(&own_index(), "write_file", &signature).expect("refused");
        assert!(refusal.message.contains("/a はフォルダです。"), "{}", refusal.message);

        // The refusal is told as final, and is not a failure of its own: it
        // does not become the error it quotes, nor a file operation.
        let refused = ToolResult::err("write_file", "c", 1, refusal);
        assert_eq!(refused.retryable, Some(false));
        ctx.note_failed_call(&call, signature.clone(), &refused);
        assert!(ctx.repeat_guard.refusal(&own_index(), "write_file", &signature).unwrap().message.contains("/a はフォルダです。"));
        assert_eq!(ctx.file_operations.failed.len(), 1);

        ctx.repeat_guard.forget();
        assert!(ctx.repeat_guard.refusal(&own_index(), "write_file", &signature).is_none());
    }

    #[test]
    fn a_failure_stays_open_until_the_same_path_goes_through() {
        let mut ledger = FileOperationLedger::default();
        let folder_and_name = json!({"target": "/GemmaTest", "filename": "style.css"});
        ledger.record(&own_index(), "write_file", &json!({"target": "/GemmaTest"}), Some("/GemmaTest はフォルダです。"));
        ledger.record(&own_index(), "write_file", &folder_and_name, Some("保存先フォルダがありません"));
        ledger.record(&own_index(), "write_file", &json!({"content": "x"}), Some("target が必要です。"));
        ledger.record(&own_index(), "search_files", &json!({"query": "x"}), Some("boom"));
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
        ledger.record(&own_index(), "create_directory", &json!({"target": "/GemmaTest/"}), None);
        assert_eq!(ledger.failed.len(), 3);
        // The file inside the folder that was mistaken for the file settles
        // that failure, the path-less one, and its own.
        ledger.record(&own_index(), "edit_file_lines", &json!({"target": "/GemmaTest/style.css"}), None);
        assert!(ledger.failed.is_empty(), "{:?}", ledger.failed);
        assert!(unfinished_work_reprompt(&ledger, &todos[..1], super::language::Language::Ja).is_none());

        // Another file does not settle this one.
        ledger.record(&own_index(), "write_file", &json!({"target": "/a/index.html"}), Some("boom"));
        ledger.record(&own_index(), "write_file", &json!({"target": "/a/other.html"}), None);
        assert_eq!(ledger.failed.len(), 1);
    }
}
