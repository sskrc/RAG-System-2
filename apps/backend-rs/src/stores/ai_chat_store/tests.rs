use super::*;

fn store() -> AiChatStore {
    let db = Arc::new(Database::open_temp().unwrap());
    AiChatStore::new(db).unwrap()
}

/// SD-65: the flag starts off, `mark_session_read` sets it and nothing
/// clears it.
#[test]
fn the_read_flag_is_kept() {
    let store = store();
    let plain = store.create_session(1000, None, None).unwrap();
    store
        .append_message(&plain.id, 1000, MessageRole::User, "q", None, MessageStatus::Complete, false)
        .unwrap();
    assert!(!store.session_has_read(&plain.id).unwrap());
    store.mark_session_read(&plain.id).unwrap();
    assert!(store.session_has_read(&plain.id).unwrap());
    assert!(store.session_has_read("missing").unwrap(), "no row counts as read");
}

#[test]
fn sessions_are_scoped_to_their_owner() {
    let store = store();
    let mine = store.create_session(1000, Some("mine"), None).unwrap();
    store.create_session(1001, Some("theirs"), None).unwrap();

    let listed = store.list_sessions(1000, 50, 0).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, mine.id);
    assert!(store.get_session(&mine.id, 1001).unwrap().is_none());
    assert!(!store.delete_session(&mine.id, 1001).unwrap());
    assert!(store.delete_session(&mine.id, 1000).unwrap());
}

#[test]
fn history_prefers_model_content_and_skips_streaming() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    store
        .append_message(
            &session.id,
            1000,
            MessageRole::User,
            "見て",
            Some("見て\n\n[添付] a.txt"),
            MessageStatus::Complete,
            false,
        )
        .unwrap();
    store
        .append_message(
            &session.id,
            1000,
            MessageRole::Assistant,
            "はい",
            None,
            MessageStatus::Complete,
            false,
        )
        .unwrap();
    // The turn in flight must not feed itself its own empty row.
    store
        .append_message(
            &session.id,
            1000,
            MessageRole::Assistant,
            "",
            None,
            MessageStatus::Streaming,
            false,
        )
        .unwrap();

    let history = store.history_for_prompt(&session.id, 99, 8).unwrap();
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].content, "見て\n\n[添付] a.txt");
    assert_eq!(history[1].content, "はい");
}

#[test]
fn history_window_keeps_the_newest_in_order() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    for index in 0..6 {
        store
            .append_message(
                &session.id,
                1000,
                MessageRole::User,
                &format!("m{index}"),
                None,
                MessageStatus::Complete,
                false,
            )
            .unwrap();
    }
    let history = store.history_for_prompt(&session.id, 99, 3).unwrap();
    let texts: Vec<_> = history.iter().map(|entry| entry.content.as_str()).collect();
    assert_eq!(texts, vec!["m3", "m4", "m5"]);
}

#[test]
fn finishing_a_message_stores_the_trace_and_bumps_the_session() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    let (id, seq) = store
        .append_message(
            &session.id,
            1000,
            MessageRole::Assistant,
            "",
            None,
            MessageStatus::Streaming,
            false,
        )
        .unwrap();
    assert_eq!(seq, 1);
    store
        .finish_message(
            &id,
            &MessageCompletion {
                content: "終わった".to_string(),
                thinking: Some("  ".to_string()),
                tool_trace: Some(serde_json::json!([{"type": "tool_start"}])),
                sources: Some(serde_json::json!([])),
                ..Default::default()
            },
        )
        .unwrap();

    let messages = store.list_messages(&session.id).unwrap();
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].content, "終わった");
    assert_eq!(messages[0].status, MessageStatus::Complete);
    // Whitespace-only thinking and an empty array are not worth a column.
    assert!(messages[0].thinking.is_none());
    assert!(messages[0].sources.is_none());
    assert!(messages[0].tool_trace.is_some());
}

#[test]
fn truncate_returns_attachment_ids_and_drops_later_messages() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    let (first, _) = store
        .append_message(
            &session.id,
            1000,
            MessageRole::User,
            "1",
            None,
            MessageStatus::Complete,
            false,
        )
        .unwrap();
    store
        .add_attachment(&first, 0, "image", "a.png", "image/png", 10, false, None)
        .unwrap();
    let (second, second_seq) = store
        .append_message(
            &session.id,
            1000,
            MessageRole::User,
            "2",
            None,
            MessageStatus::Complete,
            false,
        )
        .unwrap();
    let doomed = store
        .add_attachment(&second, 0, "image", "b.png", "image/png", 10, false, None)
        .unwrap();

    let removed = store
        .truncate_from(&session.id, 1000, second_seq)
        .unwrap();
    assert_eq!(removed, vec![doomed]);
    let messages = store.list_messages(&session.id).unwrap();
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].attachments.len(), 1);
    assert_eq!(messages[0].attachments[0].name, "a.png");
}

#[test]
fn deleting_a_session_cascades_to_messages_and_attachments() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    let (message, _) = store
        .append_message(
            &session.id,
            1000,
            MessageRole::User,
            "hi",
            None,
            MessageStatus::Complete,
            false,
        )
        .unwrap();
    let attachment = store
        .add_attachment(&message, 0, "image", "a.png", "image/png", 10, false, None)
        .unwrap();

    assert!(store.delete_session(&session.id, 1000).unwrap());
    assert!(store.list_messages(&session.id).unwrap().is_empty());
    assert!(store.get_attachment(&attachment, 1000, &session.id).unwrap().is_none());
}

#[test]
fn appended_attachments_take_the_next_free_position() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    let (message, _) = store
        .append_message(
            &session.id,
            1000,
            MessageRole::Assistant,
            "",
            None,
            MessageStatus::Complete,
            false,
        )
        .unwrap();
    // Two tool calls in one turn each file their outputs on the same
    // message; the second must not collide with the first.
    let first = store.append_attachment(&message, "image", "a.png", "image/png", 1).unwrap();
    let second = store.append_attachment(&message, "image", "b.png", "image/png", 1).unwrap();
    let named = store
        .add_attachment_with_id("upload-1", &message, 7, "document", "v.mp4", "video/mp4", 9)
        .unwrap();
    assert_eq!(named, "upload-1");
    let third = store.append_attachment(&message, "image", "c.png", "image/png", 1).unwrap();
    let position = |id: &str| store.get_attachment(id, 1000, &session.id).unwrap().unwrap().1.position;
    assert_eq!(position(&first), 0);
    assert_eq!(position(&second), 1);
    assert_eq!(position("upload-1"), 7);
    assert_eq!(position(&third), 8);
}

#[test]
fn rename_pins_the_title_against_auto_naming() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    store.set_auto_title(&session.id, 1000, "自動").unwrap();
    assert_eq!(
        store.get_session(&session.id, 1000).unwrap().unwrap().title,
        "自動"
    );

    store
        .update_session(
            &session.id,
            1000,
            &SessionPatch {
                title: Some("手で付けた".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
    store.set_auto_title(&session.id, 1000, "上書き").unwrap();
    let session = store.get_session(&session.id, 1000).unwrap().unwrap();
    assert_eq!(session.title, "手で付けた");
    assert!(session.title_overridden);
}

#[test]
fn a_model_title_replaces_only_the_automatic_one_it_was_asked_about() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    store.set_auto_title(&session.id, 1000, "京都の紅葉はいつ見頃ですか").unwrap();
    // Another user cannot rename it, and a stale expectation does nothing.
    assert!(!store.replace_auto_title(&session.id, 2000, "京都の紅葉はいつ見頃ですか", "x").unwrap());
    assert!(!store.replace_auto_title(&session.id, 1000, "別の題", "x").unwrap());
    assert!(store
        .replace_auto_title(&session.id, 1000, "京都の紅葉はいつ見頃ですか", "京都の紅葉")
        .unwrap());
    assert_eq!(store.get_session(&session.id, 1000).unwrap().unwrap().title, "京都の紅葉");

    // Once the user has named it, the model never does.
    let named = store.create_session(1000, None, None).unwrap();
    store.set_auto_title(&named.id, 1000, "自動").unwrap();
    store
        .update_session(
            &named.id,
            1000,
            &SessionPatch {
                title: Some("自動".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
    assert!(!store.replace_auto_title(&named.id, 1000, "自動", "モデルの題").unwrap());
}

fn say(store: &AiChatStore, session: &str, uid: u32, role: MessageRole, text: &str) -> String {
    let (id, _) = store
        .append_message(session, uid, role, text, None, MessageStatus::Complete, false)
        .unwrap();
    id
}

#[test]
fn a_search_finds_two_character_japanese_in_the_owners_conversations_only() {
    let store = store();
    let kyoto = store.create_session(1000, None, None).unwrap();
    say(&store, &kyoto.id, 1000, MessageRole::User, "京都の紅葉はいつが見頃ですか");
    let other = store.create_session(2000, None, None).unwrap();
    say(&store, &other.id, 2000, MessageRole::User, "京都の旅館を探しています");

    let hits = store.search_messages(1000, "京都", 10).unwrap();
    assert_eq!(hits.len(), 1, "{hits:?}");
    assert_eq!(hits[0].session_id, kyoto.id);
    assert!(hits[0].snippet.contains("京都"));
    assert!(store.search_messages(1000, "旅館", 10).unwrap().is_empty());
    // Nothing searchable is an empty answer, not an error.
    assert!(store.search_messages(1000, "の", 10).unwrap().is_empty());
    // One kanji is found inside a word too (PA-328): 紅 sits in 紅葉 only.
    let hits = store.search_messages(1000, "紅", 10).unwrap();
    assert_eq!(hits.len(), 1, "{hits:?}");
    assert!(hits[0].snippet.contains("紅葉"));
    assert_eq!(store.search_messages(1000, "紅 京都", 10).unwrap().len(), 1);
    assert!(store.search_messages(1000, "紅 旅館", 10).unwrap().is_empty());
    assert!(store.search_messages(1000, "旅", 10).unwrap().is_empty());
}

#[test]
fn a_conversation_is_one_hit_and_the_answer_is_searchable_once_finished() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    say(&store, &session.id, 1000, MessageRole::User, "写真の整理について");
    let (answer, _) = store
        .append_message(&session.id, 1000, MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
        .unwrap();
    assert!(store.search_messages(1000, "アルバム", 10).unwrap().is_empty());
    store
        .finish_message(
            &answer,
            &MessageCompletion {
                content: "写真はアルバムにまとめると整理しやすいです".to_string(),
                thinking: None,
                thinking_summary: None,
                tool_trace: None,
                sources: None,
                presented_files: None,
                todos: None,
                status: Some(MessageStatus::Complete),
                generation: None,
            },
        )
        .unwrap();
    let hits = store.search_messages(1000, "アルバム", 10).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].message_id, answer);
    assert_eq!(hits[0].role, "assistant");
    // Both messages say 写真; the conversation still comes back once.
    assert_eq!(store.search_messages(1000, "写真", 10).unwrap().len(), 1);
}

#[test]
fn deleting_or_truncating_takes_the_messages_out_of_the_search() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    say(&store, &session.id, 1000, MessageRole::User, "最初の質問は東京タワー");
    say(&store, &session.id, 1000, MessageRole::User, "次の質問は大阪城");
    store.truncate_from(&session.id, 1000, 2).unwrap();
    assert!(store.search_messages(1000, "大阪城", 10).unwrap().is_empty());
    assert_eq!(store.search_messages(1000, "東京タワー", 10).unwrap().len(), 1);

    // Session delete cascades to the messages; the trigger follows.
    assert!(store.delete_session(&session.id, 1000).unwrap());
    assert!(store.search_messages(1000, "東京タワー", 10).unwrap().is_empty());
    let rows: i64 = store
        .reader()
        .query_row("SELECT COUNT(*) FROM ai_chat_messages_fts", [], |row| row.get(0))
        .unwrap();
    assert_eq!(rows, 0);
}

#[test]
fn the_backfill_indexes_messages_the_search_does_not_know() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    say(&store, &session.id, 1000, MessageRole::User, "古い会話の鎌倉旅行");
    // As if written before the index existed.
    store
        .writer()
        .execute("DELETE FROM ai_chat_messages_fts", [])
        .unwrap();
    assert!(store.search_messages(1000, "鎌倉", 10).unwrap().is_empty());
    assert_eq!(store.backfill_search_index().unwrap(), 1);
    assert_eq!(store.search_messages(1000, "鎌倉", 10).unwrap().len(), 1);
    assert_eq!(store.backfill_search_index().unwrap(), 0);
}

#[test]
fn a_snippet_is_centred_on_the_first_match() {
    let text = format!("{}ここに京都の話がある{}", "前".repeat(50), "後".repeat(100));
    let snippet = search_snippet(&text, &["京都".to_string()]);
    assert!(snippet.starts_with('…') && snippet.ends_with('…'), "{snippet}");
    assert!(snippet.contains("京都の話"));
    assert!(snippet.chars().count() <= SNIPPET_BEFORE + SNIPPET_AFTER + 2);
}

#[test]
fn approval_cards_expire_and_keep_to_the_cap() {
    let store = store();
    for index in 0..3 {
        store
            .put_pending_operation(&format!("op-{index}"), 1000, None, &json_value(index), 3600, 2)
            .unwrap();
    }
    // The cap of 2 dropped the oldest.
    assert_eq!(store.take_pending_operation("op-0", 1000, 3600).unwrap(), PendingTake::Missing);
    assert_eq!(store.take_pending_operation("op-2", 2000, 3600).unwrap(), PendingTake::Forbidden);
    assert_eq!(
        store.take_pending_operation("op-2", 1000, 3600).unwrap(),
        PendingTake::Found { operation: json_value(2), session_id: None }
    );
    // Deleting the session takes its cards with it.
    let session = store.create_session(1000, None, None).unwrap();
    store
        .put_pending_operation("op-s", 1000, Some(&session.id), &json_value(9), 3600, 10)
        .unwrap();
    store.delete_session(&session.id, 1000).unwrap();
    assert_eq!(store.take_pending_operation("op-s", 1000, 3600).unwrap(), PendingTake::Missing);
}

/// chat-ui-feedback-2026-10-29.md U3b: the card's outcome goes into the
/// stored trace, on the card that names the operation and nowhere else,
/// and the card is found through the conversation the take returns.
#[test]
fn a_settled_card_is_written_into_the_stored_trace() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    store.put_pending_operation("op-a", 1000, Some(&session.id), &json_value(1), 3600, 10).unwrap();
    assert_eq!(
        store.take_pending_operation("op-a", 1000, 3600).unwrap(),
        PendingTake::Found { operation: json_value(1), session_id: Some(session.id.clone()) }
    );
    let (id, _) = store
        .append_message(&session.id, 1000, MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
        .unwrap();
    let trace = serde_json::json!([
        {"type": "tool_start", "tool": "move_file"},
        {"type": "tool_result", "tool": "move_file", "pending_operation": {"operation_id": "op-b"}},
        {"type": "tool_result", "tool": "move_file", "pending_operation": {"operation_id": "op-a"}},
    ]);
    store
        .finish_message(&id, &MessageCompletion { tool_trace: Some(trace), ..Default::default() })
        .unwrap();

    // The message that holds the card is found before it is settled (a
    // card's result files go under it), in its own conversation only.
    assert_eq!(store.message_holding_card(&session.id, "op-a").unwrap(), Some(id.clone()));
    assert_eq!(store.message_holding_card(&session.id, "op-none").unwrap(), None);
    let elsewhere = store.create_session(1000, None, None).unwrap();
    assert_eq!(store.message_holding_card(&elsewhere.id, "op-a").unwrap(), None);
    let settled = store
        .settle_trace_card(&session.id, "op-a", |card| {
            card.remove("pending_operation");
            card.insert("operation_status".into(), Value::from("executed"));
        })
        .unwrap();
    assert!(settled);
    let stored = store.get_message(&id).unwrap().unwrap().tool_trace.unwrap();
    assert_eq!(stored[2]["operation_status"], "executed");
    assert!(stored[2].get("pending_operation").is_none());
    assert_eq!(stored[1]["pending_operation"]["operation_id"], "op-b", "{stored}");
    assert!(stored[1].get("operation_status").is_none());
    // Settled once, the card no longer names it; another conversation never had it.
    assert!(!store.settle_trace_card(&session.id, "op-a", |_| {}).unwrap());
    let other = store.create_session(1000, None, None).unwrap();
    assert!(!store.settle_trace_card(&other.id, "op-b", |_| {}).unwrap());
}

/// security-review-fixes-2026-10-06.md SR-65: the cap is counted per user. A
/// user who makes many cards loses their own oldest, never another's.
#[test]
fn one_users_cards_do_not_push_out_anothers() {
    let store = store();
    for index in 0..2 {
        store
            .put_pending_operation(&format!("alice-{index}"), 1000, None, &json_value(index), 3600, 3)
            .unwrap();
    }
    for index in 0..10 {
        store
            .put_pending_operation(&format!("bob-{index}"), 2000, None, &json_value(index), 3600, 3)
            .unwrap();
    }
    for index in 0..2 {
        assert!(
            matches!(store.take_pending_operation(&format!("alice-{index}"), 1000, 3600).unwrap(), PendingTake::Found { .. }),
            "alice-{index}"
        );
    }
    // Bob keeps his newest three.
    for index in 0..7 {
        assert_eq!(store.take_pending_operation(&format!("bob-{index}"), 2000, 3600).unwrap(), PendingTake::Missing, "bob-{index}");
    }
    for index in 7..10 {
        assert!(matches!(store.take_pending_operation(&format!("bob-{index}"), 2000, 3600).unwrap(), PendingTake::Found { .. }), "bob-{index}");
    }
}

fn json_value(index: i64) -> Value {
    serde_json::json!({ "operation_id": format!("op-{index}"), "n": index })
}

#[test]
fn empty_sessions_are_swept_but_used_ones_stay() {
    let store = store();
    let empty = store.create_session(1000, None, None).unwrap();
    let used = store.create_session(1000, None, None).unwrap();
    store
        .append_message(
            &used.id,
            1000,
            MessageRole::User,
            "hi",
            None,
            MessageStatus::Complete,
            false,
        )
        .unwrap();

    let swept = store
        .delete_empty_sessions(1000, crate::common::util::unix_now_secs_i64() + 60)
        .unwrap();
    assert_eq!(swept, vec![empty.id.clone()], "the ids come back for the caller to unlink the bytes");
    assert!(store.get_session(&empty.id, 1000).unwrap().is_none());
    assert!(store.get_session(&used.id, 1000).unwrap().is_some());
}

#[test]
fn a_crash_leaves_no_message_streaming_for_ever() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    store
        .append_message(
            &session.id,
            1000,
            MessageRole::Assistant,
            "",
            None,
            MessageStatus::Streaming,
            false,
        )
        .unwrap();
    assert_eq!(store.sweep_orphan_streaming("(中断)").unwrap(), 1);
    let rows = store.list_messages(&session.id).unwrap();
    assert_eq!((rows[0].status, rows[0].content.as_str()), (MessageStatus::Stopped, "(中断)"));
}

/// A restart says why a turn has no answer: the message it was writing is
/// `stopped` with the note after the words it had, whether it was still
/// `streaming` or the continuation of a card's row (`complete` until it
/// ends), and a message that is not a running turn's is left as it is.
#[test]
fn a_restart_marks_the_message_a_running_turn_was_writing() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap();
    let make = |content: &str, status| store.append_message(&session.id, 1000, MessageRole::Assistant, content, None, status, false).unwrap().0;
    let opened = make("", MessageStatus::Streaming);
    let continued = make("カードの前の答え", MessageStatus::Complete);
    let finished = make("終わった答え", MessageStatus::Complete);
    store.begin_running_turn("turn_a", 1000).unwrap();
    store.attach_running_turn("turn_a", &opened).unwrap();
    store.begin_running_turn("turn_b", 2000).unwrap();
    store.attach_running_turn("turn_b", &continued).unwrap();
    // Not opened yet: nothing to mark, and it is still there to stop.
    store.begin_running_turn("turn_c", 1000).unwrap();
    assert_eq!(store.sweep_orphan_streaming("(中断)").unwrap(), 2);
    let rows: std::collections::HashMap<_, _> = store.list_messages(&session.id).unwrap().into_iter().map(|row| (row.id.clone(), row)).collect();
    assert_eq!((rows[&opened].status, rows[&opened].content.as_str()), (MessageStatus::Stopped, "(中断)"));
    assert_eq!((rows[&continued].status, rows[&continued].content.as_str()), (MessageStatus::Stopped, "カードの前の答え\n\n(中断)"));
    assert_eq!((rows[&finished].status, rows[&finished].content.as_str()), (MessageStatus::Complete, "終わった答え"));
    // Started in the same second: in the order of their ids.
    assert_eq!(store.running_turns().unwrap(), vec![("turn_a".to_string(), 1000), ("turn_b".to_string(), 2000), ("turn_c".to_string(), 1000)]);
    // Sweeping again marks nothing twice.
    assert_eq!(store.sweep_orphan_streaming("(中断)").unwrap(), 0);
    store.end_running_turn("turn_a").unwrap();
    store.end_running_turn("turn_b").unwrap();
    store.end_running_turn("turn_c").unwrap();
    assert!(store.running_turns().unwrap().is_empty());
}

/// chat-message-edit-branch-2026-11-30.md: the messages as a tree (a message
/// of the user's edited is a sibling of the version it was made from), and the
/// line the conversation shows is the path through the versions picked, after
/// any run of sends, edits and picks, a fork inside a fork among them. A cut
/// from a message of the line takes the path from it on and what hangs under
/// it, and leaves the other branches.
#[test]
fn the_line_is_the_path_through_the_versions_picked() {
    use rand::{Rng, SeedableRng};
    use std::collections::{HashMap, HashSet};
    struct Node {
        children: Vec<String>,
        picked: usize,
    }
    fn path(tree: &HashMap<String, Node>) -> Vec<String> {
        let mut out = Vec::new();
        let mut at = String::new();
        while let Some(next) = tree[&at].children.get(tree[&at].picked) {
            out.push(next.clone());
            at = next.clone();
        }
        out
    }
    fn grow(tree: &mut HashMap<String, Node>, parent_of: &mut HashMap<String, String>, parent: &str, id: &str) {
        let node = tree.get_mut(parent).unwrap();
        node.children.push(id.to_string());
        node.picked = node.children.len() - 1;
        tree.insert(id.to_string(), Node { children: Vec::new(), picked: 0 });
        parent_of.insert(id.to_string(), parent.to_string());
    }
    fn subtree(tree: &HashMap<String, Node>, id: &str, out: &mut Vec<String>) {
        out.push(id.to_string());
        for child in &tree[id].children {
            subtree(tree, child, out);
        }
    }
    let count = |store: &AiChatStore, session: &str| -> i64 {
        store.reader().query_row("SELECT COUNT(*) FROM ai_chat_messages WHERE session_id = ?1", params![session], |row| row.get(0)).unwrap()
    };
    for seed in 0..60u64 {
        let mut rng = rand::rngs::StdRng::seed_from_u64(seed);
        let store = store();
        let session = store.create_session(1000, None, None).unwrap().id;
        let mut tree: HashMap<String, Node> = HashMap::new();
        tree.insert(String::new(), Node { children: Vec::new(), picked: 0 });
        let mut parent_of: HashMap<String, String> = HashMap::new();
        let mut users: HashSet<String> = HashSet::new();
        let answer = |store: &AiChatStore| store.append_message(&session, 1000, MessageRole::Assistant, "a", None, MessageStatus::Complete, false).unwrap().0;
        for step in 0..40 {
            let line = path(&tree);
            let on_line: Vec<String> = line.iter().filter(|id| users.contains(*id)).cloned().collect();
            let choice = if on_line.is_empty() { 0 } else { rng.gen_range(0..3) };
            match choice {
                0 => {
                    let parent = line.last().cloned().unwrap_or_default();
                    let asked = store.append_message(&session, 1000, MessageRole::User, "q", None, MessageStatus::Complete, false).unwrap().0;
                    grow(&mut tree, &mut parent_of, &parent, &asked);
                    users.insert(asked.clone());
                    let answered = answer(&store);
                    grow(&mut tree, &mut parent_of, &asked, &answered);
                }
                1 => {
                    let edited = on_line[rng.gen_range(0..on_line.len())].clone();
                    let version = store.append_version(&session, 1000, &edited, "q2", None).unwrap().0;
                    let parent = parent_of[&edited].clone();
                    grow(&mut tree, &mut parent_of, &parent, &version);
                    users.insert(version.clone());
                    let answered = answer(&store);
                    grow(&mut tree, &mut parent_of, &version, &answered);
                }
                _ => {
                    let at = on_line[rng.gen_range(0..on_line.len())].clone();
                    let parent = parent_of[&at].clone();
                    let siblings = tree[&parent].children.clone();
                    let chosen = rng.gen_range(0..siblings.len());
                    let moved = store.switch_version(&session, 1000, &siblings[chosen]).unwrap();
                    assert_eq!(moved, siblings[chosen] != at, "seed {seed} step {step}");
                    tree.get_mut(&parent).unwrap().picked = chosen;
                }
            }
            let shown: Vec<String> = store.list_messages(&session).unwrap().into_iter().map(|message| message.id).collect();
            assert_eq!(shown, path(&tree), "seed {seed} step {step}");
        }
        // The page names each edited message's versions, oldest first.
        let (page, _) = store.list_visible_page(&session, None, 500).unwrap().unwrap();
        for message in page.iter().filter(|message| message.role == MessageRole::User) {
            let siblings = &tree[&parent_of[&message.id]].children;
            let expected: Vec<String> = if siblings.len() > 1 { siblings.clone() } else { Vec::new() };
            assert_eq!(message.versions, expected, "seed {seed}");
        }
        // A cut from a message of the line.
        let line = path(&tree);
        if line.is_empty() {
            continue;
        }
        let from = rng.gen_range(0..line.len());
        let cut_seq = store.list_messages(&session).unwrap()[from].seq;
        let parent = parent_of[&line[from]].clone();
        let mut gone = Vec::new();
        subtree(&tree, &line[from], &mut gone);
        store.truncate_from(&session, 1000, cut_seq).unwrap();
        // The message cut at goes with what follows it; its other versions stay,
        // and the newest of them is back on the line.
        let node = tree.get_mut(&parent).unwrap();
        node.children.retain(|child| child != &line[from]);
        node.picked = node.children.len().saturating_sub(1);
        for id in &gone {
            tree.remove(id);
        }
        assert_eq!(store.list_messages(&session).unwrap().into_iter().map(|message| message.id).collect::<Vec<_>>(), path(&tree), "seed {seed}");
        assert_eq!(count(&store, &session), tree.len() as i64 - 1, "seed {seed}: the other branches and versions stay, nothing under the cut does");
    }
}

/// A new version is refused, with nothing set aside, for an answer, a message
/// set aside, another conversation's, or while a turn writes the line.
#[test]
fn a_version_is_made_only_of_a_message_of_the_users_on_the_line() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap().id;
    let other = store.create_session(1000, None, None).unwrap().id;
    let (asked, _) = store.append_message(&session, 1000, MessageRole::User, "q", None, MessageStatus::Complete, false).unwrap();
    let (answered, _) = store.append_message(&session, 1000, MessageRole::Assistant, "a", None, MessageStatus::Complete, false).unwrap();
    assert!(store.append_version(&session, 1000, &answered, "x", None).is_err());
    assert!(store.append_version(&other, 1000, &asked, "x", None).is_err());
    assert!(store.append_version(&session, 2000, &asked, "x", None).is_err());
    assert!(store.version_target(&session, 2000, &asked).unwrap().is_none(), "another user's");
    let (writing, _) = store.append_message(&session, 1000, MessageRole::Assistant, "", None, MessageStatus::Streaming, false).unwrap();
    assert!(store.append_version(&session, 1000, &asked, "x", None).is_err(), "a turn writes the line");
    assert_eq!(store.list_messages(&session).unwrap().len(), 3, "nothing set aside");
    store.truncate_from(&session, 1000, store.get_message(&writing).unwrap().unwrap().seq).unwrap();
    let (version, _) = store.append_version(&session, 1000, &asked, "x", None).unwrap();
    assert!(store.append_version(&session, 1000, &asked, "y", None).is_err(), "set aside now");
    assert!(store.version_target(&session, 1000, &asked).unwrap().is_none());
    assert_eq!(store.version_target(&session, 1000, &version).unwrap().map(|(seq, _)| seq), Some(3), "the number the cut freed");
    // Back to the first: the answer comes back with it.
    assert!(store.switch_version(&session, 1000, &asked).unwrap());
    assert_eq!(store.list_messages(&session).unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>(), vec![asked.clone(), answered]);
    assert!(!store.switch_version(&session, 1000, &asked).unwrap(), "on the line already");
    assert!(store.switch_version(&session, 2000, &version).is_err(), "another user's");
}

/// Every query of the conversation's messages holds to the line the
/// conversation shows, but the readers of every row, named here
/// (chat-message-edit-branch-2026-11-30.md).
#[test]
fn every_line_reader_says_so() {
    const EVERY_ROW: &[&str] = &[
        "index_message_text", "delete_empty_sessions", "attach", "get_owned_message", "append_in", "finish_message",
        "append_transcript", "set_message_row", "get_message", "has_visible_messages", "truncate_from",
        "backfill_search_index", "settle_trace_card", "sweep_orphan_streaming", "remove_camera_words", "find_attachment",
        "attachment_id_in_session", "attachment_bytes_of", "fill_versions", "switch_version", "version_target",
        "append_canvas_line", "remove_canvas_line", "set_canvas_trace", "list_visible_page", "search_messages",
    ];
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/stores");
    let mut found = Vec::new();
    for file in [
        "ai_chat_store/mod.rs",
        "ai_chat_store/sessions.rs",
        "ai_chat_store/messages.rs",
        "ai_chat_store/append.rs",
        "ai_chat_store/search.rs",
        "ai_chat_store/cards.rs",
        "ai_chat_store/running.rs",
        "ai_chat_store/attachments.rs",
        "ai_chat_store/canvas.rs",
    ] {
        let text = std::fs::read_to_string(dir.join(file)).unwrap();
        let production = text.split("#[cfg(test)]").next().unwrap();
        for piece in production.split("\n    pub fn ").flat_map(|piece| piece.split("\n    fn ")).flat_map(|piece| piece.split("\nfn ")).skip(1) {
            let name = piece.split(['(', '<']).next().unwrap_or_default().trim().to_string();
            let reads = piece.contains("FROM ai_chat_messages ") || piece.contains("FROM ai_chat_messages\"") || piece.contains("JOIN ai_chat_messages");
            if reads && !piece.contains("on_line!()") && !piece.contains("stashed_in IS NULL") && !EVERY_ROW.contains(&name.as_str()) {
                found.push(format!("{file}: {name}"));
            }
        }
    }
    assert!(found.is_empty(), "a read of the conversation's messages that does not hold to the line (on_line!), or say it reads every row: {found:?}");
}

/// chat-context-compaction-2026-12-13.md: the next turn reads the newest
/// summary on the line and the rows after what it covers; a summary whose
/// answer an edit set aside is off the line with it; the rows past the limit
/// come first, counted as held back, and a summary of them covers the rows
/// whose messages it has whole.
#[test]
fn a_summary_on_the_line_stands_for_the_rows_it_covers() {
    let store = store();
    let session = store.create_session(1000, None, None).unwrap().id;
    let said = |role: &str, text: &str| serde_json::json!({"role": role, "content": text});
    let exchange = |asked: &str, answer: &str| {
        let (question, asked_at) = store.append_message(&session, 1000, MessageRole::User, asked, None, MessageStatus::Complete, false).unwrap();
        let (answered, answered_at) = store.append_message(&session, 1000, MessageRole::Assistant, answer, None, MessageStatus::Complete, false).unwrap();
        store.append_transcript(&answered, &[said("user", asked), said("assistant", answer)]).unwrap();
        (question, asked_at, answered, answered_at)
    };
    exchange("q1", "a1");
    let (_, second_at, _, through) = exchange("q2", "a2");
    let (third, _, made_by, _) = exchange("q3", "a3");
    store.save_compaction(&made_by, through, "要約").unwrap();

    let history = store.prompt_history(&session, i64::MAX, 40).unwrap();
    assert_eq!(history.summary.as_deref(), Some("要約"));
    assert_eq!(history.messages, vec![said("user", "q3"), said("assistant", "a3")], "only the rows after what it covers");
    assert_eq!(history.held_back, 0);
    let before = store.prompt_history(&session, second_at, 40).unwrap();
    assert_eq!(before.summary, None, "a new version of q2 reads no summary made after it");
    assert_eq!(before.messages, vec![said("user", "q1"), said("assistant", "a1")]);

    // q3 edited: the answer that made the summary is set aside, and the summary with it.
    store.append_version(&session, 1000, &third, "q3b", None).unwrap();
    let history = store.prompt_history(&session, i64::MAX, 40).unwrap();
    assert_eq!(history.summary, None);
    assert_eq!(history.messages.len(), 4, "{:?}", history.messages);

    // Within a limit of 5 rows nothing is held back; past a limit of 4, all but
    // the newest 2 rows (a2 and the new q3b): q1, a1 and q2, whose messages are a1's.
    assert_eq!(store.prompt_history(&session, i64::MAX, 5).unwrap().held_back, 0);
    let history = store.prompt_history(&session, i64::MAX, 4).unwrap();
    assert_eq!(history.messages.len(), 4);
    assert_eq!(history.held_back, 2);
    assert_eq!(history.summarized_through(2), Some(second_at), "a summary of a1's messages covers up to q2, whose messages are a2's");
    assert_eq!(history.summarized_through(1), Some(second_at - 2), "half of a1's covers q1 alone");
}

/// chat-files-view-2026-12-15.md: every conversation's files of one user, newest first, what they
/// attached or what was made; not another user's, not a row that is no file (a search's thumbnail,
/// a camera frame's marker), not one of a branch set aside; page by page.
#[test]
fn a_users_files_of_every_conversation_are_listed_newest_first() {
    let store = store();
    let (alice, bob) = (1000, 1001);
    let first = store.create_session(alice, None, None).unwrap().id;
    let second = store.create_session(alice, None, None).unwrap().id;
    let bobs = store.create_session(bob, None, None).unwrap().id;
    let message = |session: &str, uid: u32, role: MessageRole| {
        store.append_message(session, uid, role, "x", None, MessageStatus::Complete, false).unwrap().0
    };
    let asked = message(&first, alice, MessageRole::User);
    let answered = message(&first, alice, MessageRole::Assistant);
    let asked_again = message(&second, alice, MessageRole::User);
    let set_aside = message(&second, alice, MessageRole::Assistant);
    let bob_asked = message(&bobs, bob, MessageRole::User);
    let add = |message: &str, position: i64, name: &str, mime: &str| {
        store.add_attachment(message, position, "document", name, mime, 3, false, None).unwrap()
    };
    let song = add(&asked, 0, "song.mp3", "audio/mpeg");
    let chart = add(&answered, 0, "chart.png", "image/png");
    add(&answered, 1, &format!("{}1.jpg", ai_host_contract::chat_files::SEARCH_THUMBNAIL_PREFIX), "image/jpeg");
    add(&asked_again, 0, "camera-frame", ai_host_contract::wire::CAMERA_FRAME_MIME);
    let notes = add(&asked_again, 1, "notes.txt", "text/plain");
    add(&set_aside, 0, "old.png", "image/png");
    add(&bob_asked, 0, "bobs.txt", "text/plain");
    {
        let conn = store.writer();
        conn.execute("UPDATE ai_chat_messages SET stashed_in = 'other' WHERE id = ?1", params![set_aside]).unwrap();
        // Distinct times, the order they were added in.
        for (at, id) in [(10, &song), (20, &chart), (30, &notes)] {
            conn.execute("UPDATE ai_chat_attachments SET created_at = ?1 WHERE id = ?2", params![at, id]).unwrap();
        }
    }
    let ids = |files: Vec<UserChatFile>| files.into_iter().map(|file| (file.name, file.origin)).collect::<Vec<_>>();

    assert_eq!(
        ids(store.list_user_files(alice, None, None, 10).unwrap()),
        vec![("notes.txt".to_string(), "uploaded"), ("chart.png".to_string(), "generated"), ("song.mp3".to_string(), "uploaded")]
    );
    assert_eq!(ids(store.list_user_files(alice, Some(ChatFileOrigin::Generated), None, 10).unwrap()), vec![("chart.png".to_string(), "generated")]);
    assert_eq!(
        ids(store.list_user_files(alice, Some(ChatFileOrigin::Uploaded), None, 10).unwrap()),
        vec![("notes.txt".to_string(), "uploaded"), ("song.mp3".to_string(), "uploaded")]
    );
    // The next page starts after the last row of the one before.
    let page = store.list_user_files(alice, None, None, 2).unwrap();
    let last = page.last().unwrap();
    assert_eq!(last.session_id, first);
    assert_eq!(ids(store.list_user_files(alice, None, Some((last.created_at, &last.id)), 10).unwrap()), vec![("song.mp3".to_string(), "uploaded")]);
    assert_eq!(ids(store.list_user_files(bob, None, None, 10).unwrap()), vec![("bobs.txt".to_string(), "uploaded")]);
}
