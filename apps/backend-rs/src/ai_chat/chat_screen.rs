//! What the screen is sent of what the chat server streams of a turn
//! (ai-chat-turns-s3-2026-11-13.md).
//!
//! The screen reads this server's own stream, in the events it has always read
//! (`ai_host_contract::LoopEvent` and `ToolResult`). The chat server says the
//! same events with three differences (the engine's own words of them, `turns/wire.rs`), taken up
//! here and nowhere else:
//!
//! - `content` is `draft_token` (a step's text, which `step` says) or `token`
//!   (an error told as the answer, the limit reached);
//! - `tool_end` is `tool_result` or `tool_error` (`ok` says which), and the
//!   card of a call comes as an event of its own after it (`approval_required`,
//!   `ask_user`) where the screen has it on the result (`pending_operation`);
//! - `session`, `metadata` and `done` are not the chat server's: the turn's
//!   driver makes them, from what the turn's end holds.
//!
//! The ledger keeps what the conversation's row holds of the turn: the trace
//! of the calls, drawn again by a reload.

use super::*;

/// The events a turn's screen is sent, and what the row holds, made of the
/// chat server's events one at a time.
#[derive(Default)]
pub(super) struct Ledger {
    /// The calls of the turn as the screen has them (`tool_start`, the
    /// result, the text of a step that was not the answer).
    pub trace: Vec<Value>,
    /// What streamed of the answer: what the row keeps when the turn's end
    /// never comes.
    pub drafted: String,
    /// A call's end, held until the next event says whether it has a card.
    held: Option<Value>,
}

/// A card the chat server stopped the turn for, in the shape the screen draws it.
pub(super) struct CardSeen {
    pub operation_id: String,
    /// The chat server's kind of the card: `host_tool` for a tool of ours, else
    /// the harness's own (`web_search`, `mcp_call`, `ask_user`, ...).
    pub kind: String,
    pub approval_key: String,
    pub card: Value,
    pub questions: Option<Value>,
}

impl Ledger {
    /// The screen's events for one event of the chat server, in order. `card` makes
    /// the pending operation the screen is shown of a card (it also keeps the
    /// card for the click, so it is the driver's).
    pub fn screen(&mut self, event: &Value, card: &mut dyn FnMut(CardSeen) -> Value) -> Vec<Value> {
        let kind = event.get("type").and_then(Value::as_str).unwrap_or_default();
        let mut out = Vec::new();
        match kind {
            "approval_required" | "ask_user" => {
                let pending = card(card_seen(event, kind));
                // A card is the end of the call it came after.
                let end = self.held.take().unwrap_or_else(|| lone_end(event));
                out.push(self.finished(end, Some(pending)));
            }
            "tool_end" => {
                out.extend(self.flush());
                self.held = Some(event.clone());
            }
            _ => {
                out.extend(self.flush());
                if let Some(mapped) = self.plain(event, kind) {
                    out.push(mapped);
                }
            }
        }
        out
    }

    /// The held end, when no card followed it.
    pub fn flush(&mut self) -> Option<Value> {
        let end = self.held.take()?;
        Some(self.finished(end, None))
    }

    fn finished(&mut self, end: Value, pending: Option<Value>) -> Value {
        let result = tool_result_of(end, pending);
        self.trace.push(result.clone());
        result
    }

    fn plain(&mut self, event: &Value, kind: &str) -> Option<Value> {
        match kind {
            "content" => {
                let mut mapped = event.clone();
                self.drafted.push_str(mapped.get("content").and_then(Value::as_str).unwrap_or_default());
                let step = mapped.get("step").is_some_and(|step| !step.is_null());
                retype(&mut mapped, if step { "draft_token" } else { "token" });
                Some(without_seq(mapped))
            }
            "tool_start" => {
                let event = without_seq(event.clone());
                self.trace.push(event.clone());
                Some(event)
            }
            "assistant_text" => {
                let event = without_seq(event.clone());
                if event.get("content").and_then(Value::as_str).is_some_and(|text| !text.trim().is_empty()) {
                    self.trace.push(event.clone());
                }
                Some(event)
            }
            // A message the user sent while the turn answered: the row keeps
            // it where it went in, as the screen drew it.
            "steer" => {
                let event = without_seq(event.clone());
                self.trace.push(event.clone());
                Some(event)
            }
            "thinking" | "tool_draft" | "tool_progress" | "context" | "todo" | "status" | "subagent_start" | "subagent_done" => Some(without_seq(event.clone())),
            // What the chat server says of the turn itself is the driver's.
            _ => None,
        }
    }
}

fn retype(event: &mut Value, to: &str) {
    if let Some(fields) = event.as_object_mut() {
        fields.insert("type".to_string(), json!(to));
    }
}

/// The chat server numbers every event of a turn (`seq`, to follow it again from);
/// the screen's events carry no number.
fn without_seq(mut event: Value) -> Value {
    if let Some(fields) = event.as_object_mut() {
        fields.remove("seq");
    }
    event
}

/// The end of the call a card came with when its `tool_end` was not seen: the
/// card alone, as an unnamed tool's result.
fn lone_end(card: &Value) -> Value {
    json!({"type": "tool_end", "ok": true, "tool": "", "call_id": card.get("operation_id").cloned().unwrap_or(Value::Null), "step": 0, "content": ""})
}

fn card_seen(event: &Value, kind: &str) -> CardSeen {
    let text = |key: &str| event.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    CardSeen {
        operation_id: text("operation_id"),
        kind: if kind == "ask_user" { "ask_user".to_string() } else { text("kind") },
        approval_key: text("approval_key"),
        card: event.get("card").cloned().unwrap_or(Value::Null),
        questions: (kind == "ask_user").then(|| event.get("questions").cloned().unwrap_or_else(|| json!([]))),
    }
}

/// A `tool_end` of the chat server's as the screen's result event: `ok` is which of the two
/// the loop made, and the card, if there is one, rides on it.
pub(super) fn tool_result_of(end: Value, pending: Option<Value>) -> Value {
    let mut result = without_seq(end);
    let ok = result.get("ok").and_then(Value::as_bool).unwrap_or_else(|| result.get("error").is_none_or(Value::is_null));
    if let Some(fields) = result.as_object_mut() {
        fields.remove("ok");
        // The files `copy_to_chat` handed over are files of the folders, which the
        // screen has as the call's sources: the chat server's rows of its copies
        // (`generated`) name ids this server keeps no file for, so a card drawn
        // of one would open nothing. Likewise, files made by chat-server tools
        // (`file_*`) are not in our store until `bring_in` fetches them on `files`
        // at `turn_end`; keeping them here 404s during streaming and duplicates
        // the `files` card.
        if fields.get("tool").and_then(Value::as_str) == Some(super::chat_turn_files::COPY_TO_CHAT) {
            fields.remove("generated");
        } else if let Some(Value::Array(items)) = fields.get_mut("generated") {
            items.retain(|item| !item.get("id").and_then(Value::as_str).is_some_and(|id| id.starts_with("file_")));
            if items.is_empty() {
                fields.remove("generated");
            }
        }
        if let Some(pending) = pending {
            fields.insert("pending_operation".to_string(), pending);
        }
    }
    retype(&mut result, if ok { "tool_result" } else { "tool_error" });
    result
}

/// What the screen is shown of a question: the operation `ask_user` made when
/// the loop ran here.
pub(super) fn question_operation(seen: &CardSeen) -> Value {
    let summary = seen.card.get("summary").and_then(Value::as_str).unwrap_or_default();
    json!({
        "operation_id": seen.operation_id,
        "kind": "ask_user",
        "arguments": {"questions": seen.questions.clone().unwrap_or_else(|| json!([]))},
        "preview": {"summary": summary},
        "target": {"path": "", "name": "ask_user"},
        "approval_key": seen.approval_key,
    })
}

/// What the screen is shown of a card of the harness's own (a web search, an
/// MCP call, a delegation): the fields it has always read, made of the generic
/// card the chat server sends.
pub(super) fn builtin_operation(seen: &CardSeen) -> Value {
    let card = &seen.card;
    let text = |key: &str| card.get(key).and_then(Value::as_str).unwrap_or_default();
    let preview = card.get("preview");
    let mut shown = json!({"summary": text("summary")});
    if let (Some(body), Some(format)) = (preview.and_then(|preview| preview.get("body")).and_then(Value::as_str), preview.and_then(|preview| preview.get("format")).and_then(Value::as_str)) {
        match format {
            "diff" => shown["diff"] = json!(body),
            _ => shown["arguments"] = json!(body),
        }
    }
    let kind = card.get("kind").and_then(Value::as_str).filter(|kind| !kind.is_empty()).unwrap_or(&seen.kind);
    json!({
        "operation_id": seen.operation_id,
        "kind": kind,
        "approval_key": seen.approval_key,
        "preview": shown,
        "target": {"path": "", "name": text("title")},
        "card": card,
    })
}

/// What the screen is shown of a card of one of our own tools (the files'):
/// the operation `Preview` made, which the screen has always been given, under
/// the chat server's id of the card and its key.
pub(super) fn own_operation(seen: &CardSeen) -> Option<Value> {
    let mut shown = seen.card.get("fields").filter(|fields| fields.get("kind").is_some())?.clone();
    let fields = shown.as_object_mut()?;
    fields.insert("operation_id".to_string(), json!(seen.operation_id));
    fields.insert("approval_key".to_string(), json!(seen.approval_key));
    fields.remove(HOST_CALL_FIELD);
    fields.remove(EVENT_FIELDS);
    Some(shown)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plain(card: CardSeen) -> Value {
        builtin_operation(&card)
    }

    /// The chat server's names are the screen's: a step's text is a draft, the
    /// error told as the answer is a token, a number is not the screen's.
    #[test]
    fn the_chat_servers_names_are_the_screens() {
        let mut ledger = Ledger::default();
        let mut no_card = plain;
        let draft = ledger.screen(&json!({"type": "content", "content": "あ", "step": 2, "seq": 4}), &mut no_card);
        assert_eq!(draft, [json!({"type": "draft_token", "content": "あ", "step": 2})]);
        let token = ledger.screen(&json!({"type": "content", "content": "(エラー: x)", "seq": 5}), &mut no_card);
        assert_eq!(token, [json!({"type": "token", "content": "(エラー: x)"})]);
        let thinking = ledger.screen(&json!({"type": "thinking", "content": "t", "seq": 6}), &mut no_card);
        assert_eq!(thinking, [json!({"type": "thinking", "content": "t"})]);
        let progress = ledger.screen(&json!({"type": "tool_progress", "call_id": "c1", "message": "42% 生成中", "seq": 7}), &mut no_card);
        assert_eq!(progress, [json!({"type": "tool_progress", "call_id": "c1", "message": "42% 生成中"})]);
        assert!(ledger.screen(&json!({"type": "turn_started", "turn_id": "t", "seq": 1}), &mut no_card).is_empty());
        assert!(ledger.screen(&json!({"type": "turn_end", "seq": 9}), &mut no_card).is_empty());
    }

    /// A call's end waits for the next event: with a card after it, the card
    /// rides on the result; without, the result goes alone. The trace keeps
    /// what the screen was sent.
    #[test]
    fn a_card_rides_on_the_end_of_its_call() {
        let mut ledger = Ledger::default();
        let mut made = |seen: CardSeen| plain(seen);
        assert!(ledger.screen(&json!({"type": "tool_start", "tool": "web_search", "label": "検索", "detail": "q", "call_id": "c1", "step": 1}), &mut made).len() == 1);
        let held = ledger.screen(&json!({"type": "tool_end", "ok": true, "tool": "web_search", "call_id": "c1", "step": 1, "content": "待ち", "seq": 3}), &mut made);
        assert!(held.is_empty(), "held until the next event");
        let with_card = ledger.screen(
            &json!({"type": "approval_required", "operation_id": "op1", "kind": "web_search", "approval_key": "web_search", "card": {"title": "Web 検索", "summary": "検索します", "preview": {"format": "json", "body": "{}"}}, "seq": 4}),
            &mut made,
        );
        assert_eq!(with_card.len(), 1);
        assert_eq!(with_card[0]["type"], "tool_result");
        assert_eq!(with_card[0]["pending_operation"]["operation_id"], "op1");
        assert_eq!(with_card[0]["pending_operation"]["preview"]["arguments"], "{}");
        assert!(with_card[0].get("ok").is_none() && with_card[0].get("seq").is_none());

        let failed = ledger.screen(&json!({"type": "tool_end", "ok": false, "tool": "x", "call_id": "c2", "step": 1, "content": "失敗", "error": "失敗"}), &mut made);
        assert!(failed.is_empty());
        let next = ledger.screen(&json!({"type": "context", "prompt_tokens": 1, "completion_tokens": 0, "context_length": null}), &mut made);
        assert_eq!(next.iter().map(|event| event["type"].as_str().unwrap()).collect::<Vec<_>>(), ["tool_error", "context"], "the end goes out before the event that followed it");
        assert_eq!(ledger.trace.iter().map(|event| event["type"].as_str().unwrap()).collect::<Vec<_>>(), ["tool_start", "tool_result", "tool_error"]);
    }

    /// The copies the chat server keeps of files handed over and un-brought
    /// chat-server files (`file_*`) are not drawn as files of the conversation:
    /// this server holds none under their ids until `files` brings them in.
    #[test]
    fn the_copies_of_handed_files_are_not_drawn_as_the_conversations() {
        let end = |tool: &str, id: &str| json!({"type": "tool_end", "ok": true, "tool": tool, "call_id": "c", "step": 1, "content": "", "generated": [{"id": id, "name": "a.csv"}], "sources": [{"id": "42", "name": "a.csv"}]});
        let handed = tool_result_of(end("copy_to_chat", "file_1"), None);
        assert!(handed.get("generated").is_none() && handed["sources"][0]["id"] == "42", "{handed}");
        assert!(tool_result_of(end("generate_music", "file_1"), None).get("generated").is_none(), "chat-server file_* ids are stripped until `files` brings them in");
        assert!(tool_result_of(end("mcp_tool", "c164ba84-1538-4b37-8cf0-bc3cec0836e9"), None).get("generated").is_some(), "host-stored attachment ids are kept");
    }

    /// A question is the operation the loop made of `ask_user`.
    #[test]
    fn a_question_is_the_operation_the_screen_reads() {
        let seen = card_seen(
            &json!({"type": "ask_user", "operation_id": "q1", "questions": [{"question": "どれ?", "options": [{"label": "A"}]}], "card": {"title": "質問", "summary": "質問です"}}),
            "ask_user",
        );
        let operation = question_operation(&seen);
        assert_eq!((operation["kind"].as_str(), operation["arguments"]["questions"][0]["question"].as_str()), (Some("ask_user"), Some("どれ?")));
    }

    /// A card of ours is the operation `Preview` made, under the chat server's id.
    #[test]
    fn a_card_of_ours_is_the_operation_preview_made() {
        let seen = card_seen(
            &json!({"type": "approval_required", "operation_id": "server-op", "kind": "host_tool", "approval_key": "host:app:write_file",
                    "card": {"title": "write_file", "summary": "書く", "kind": "write_file",
                             "fields": {"operation_id": "inner", "kind": "write_file", "target": {"path": "/a"}, "preview": {"summary": "書く"},
                                        "host_call": {"host": "fs", "tool": "write_file", "call_id": "c"}}}}),
            "approval_required",
        );
        let shown = own_operation(&seen).unwrap();
        assert_eq!((shown["operation_id"].as_str(), shown["kind"].as_str(), shown["approval_key"].as_str()), (Some("server-op"), Some("write_file"), Some("host:app:write_file")));
        assert!(shown.get("host_call").is_none(), "what runs on the click is ours to keep");
    }
}
