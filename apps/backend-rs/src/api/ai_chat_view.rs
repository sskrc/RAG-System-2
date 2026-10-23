//! What opening a conversation sends (chat-history-weight-2026-10-23.md).

#[cfg(test)]
pub(crate) mod heavy {
    //! A long conversation of the heavy kind: every answer thought for the
    //! whole stored cap, ran code with a long output and asked to write a big
    //! file. The same rows measure the opening answer before and after it was
    //! cut down (research chat-history-weight-2026-10-23.md).
    use crate::stores::ai_chat_store::{AiChatStore, MessageCompletion, MessageRole, MessageStatus};
    use serde_json::{json, Value};

    pub const TURNS: usize = 30;

    /// `chars` characters of lines that read like a model's output.
    pub fn text(seed: usize, chars: usize) -> String {
        let mut out = String::with_capacity(chars * 3);
        let mut line = 0usize;
        while out.chars().count() < chars {
            out.push_str(&format!(
                "{seed}-{line}: ファイルの中身を確かめ、次の手を決める。value = {} を足して検算する。\n",
                seed * 7919 + line
            ));
            line += 1;
        }
        out.chars().take(chars).collect()
    }

    fn trace(turn: usize) -> Value {
        let body = text(turn + 100, 50_000);
        let diff: String = body.lines().map(|line| format!("+{line}\n")).collect();
        json!([
            {"type": "tool_start", "tool": "read_file", "call_id": format!("r{turn}"), "step": 1, "label": "read_file"},
            {"type": "tool_result", "tool": "read_file", "call_id": format!("r{turn}"), "step": 1, "summary": text(turn, 900), "content": text(turn, 900)},
            {"type": "tool_start", "tool": "run_code", "call_id": format!("c{turn}"), "step": 2, "label": "run_code"},
            {"type": "tool_result", "tool": "run_code", "call_id": format!("c{turn}"), "step": 2, "code": text(turn + 1, 2_000), "content": text(turn + 2, 30_000)},
            {"type": "tool_start", "tool": "write_file", "call_id": format!("w{turn}"), "step": 3, "label": "write_file"},
            {"type": "tool_result", "tool": "write_file", "call_id": format!("w{turn}"), "step": 3,
             "content": "Waiting for approval.",
             "pending_operation": {
                "operation_id": format!("op{turn}"),
                "kind": "write_file",
                "arguments": {"path": format!("/notes/report-{turn}.md"), "content": body},
                "target": {"path": format!("/notes/report-{turn}.md"), "name": format!("report-{turn}.md")},
                "expected_sha256": "",
                "preview": {"summary": "新しいファイルを作る", "warning": "", "diff": diff, "added": 1000, "removed": 0},
                "created_at": 1_760_000_000,
             }},
        ])
    }

    /// The conversation, written through the store as the turns write it.
    pub fn conversation(store: &AiChatStore, uid: u32) -> String {
        let session = store.create_session(uid, Some("長い会話"), None).unwrap();
        for turn in 0..TURNS {
            store
                .append_message(&session.id, uid, MessageRole::User, &text(turn, 200), None, MessageStatus::Complete, false)
                .unwrap();
            let (assistant, _) = store
                .append_message(&session.id, uid, MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
                .unwrap();
            store
                .finish_message(
                    &assistant,
                    &MessageCompletion {
                        content: text(turn + 50, 2_000),
                        thinking: Some(text(turn + 70, 60_000)),
                        tool_trace: Some(trace(turn)),
                        ..Default::default()
                    },
                )
                .unwrap();
        }
        session.id
    }
}

#[cfg(test)]
mod tests {
    use super::heavy;
    use crate::api::ai_chat::SessionDetailResponse;
    use crate::stores::ai_chat_store::AiChatStore;
    use crate::stores::db::Database;
    use std::sync::Arc;

    /// The size of the answer that opens the heavy conversation. With
    /// `RAG_CHAT_MEASURE_OUT=<file>` it is also written there, for the
    /// browser measurement (research chat-history-weight-2026-10-23.md).
    #[test]
    fn opening_the_heavy_conversation() {
        let store = AiChatStore::new(Arc::new(Database::open_temp().unwrap())).unwrap();
        let id = heavy::conversation(&store, 1000);
        let session = store.get_session(&id, 1000).unwrap().unwrap();
        let messages = store.list_messages(&id).unwrap();
        let body = serde_json::to_string(&SessionDetailResponse { session, messages }).unwrap();
        eprintln!("opening answer: {} bytes for {} messages", body.len(), heavy::TURNS * 2);
        if let Some(path) = std::env::var_os("RAG_CHAT_MEASURE_OUT") {
            std::fs::write(path, &body).unwrap();
        }
    }
}
