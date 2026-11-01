//! The tests of `ai_harness::approval`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;


#[cfg(test)]
mod tests {
    use super::*;

    fn policy(full: bool, kinds: &[&str]) -> ApprovalPolicy {
        ApprovalPolicy {
            full_access: full,
            auto_kinds: kinds.iter().map(|kind| kind.to_string()).collect(),
        }
    }

    #[test]
    fn full_access_runs_every_kind_and_always_runs_only_its_kind() {
        let full = policy(true, &[]);
        assert_eq!(full.auto_reason("delete_file"), Some("full_access"));
        assert_eq!(full.mode_label(), "full");

        let always = policy(false, &["edit_file_replace"]);
        assert_eq!(always.auto_reason("edit_file_replace"), Some("always"));
        assert_eq!(always.auto_reason(" edit_file_replace "), Some("always"));
        assert_eq!(always.auto_reason("delete_file"), None);
        assert_eq!(always.mode_label(), "ask");

        assert_eq!(policy(false, &[]).auto_reason("write_file"), None);
    }

    /// A job's fields and a download's files reach the event as the click
    /// path sends them, flat in the event as before the payload was split.
    #[test]
    fn outcome_fields_reach_the_tool_event() {
        let mut result = ToolResult::ok("image_upscale", "c1", 1, "x".into());
        result.payload = ToolPayload::Job(JobPayload { model_id: Some("x4".into()), ..Default::default() });
        lift_operation_outcome(
            &mut result,
            &json!({
                "jobs": [{"job_id": "u1", "kind": "upscale", "save_to_storage": false, "output_name": "a_x4.png"}],
                "sources": [{"path": "/a.png"}],
            }),
        );
        let event = result.into_event();
        assert_eq!(event["jobs"].as_array().map(Vec::len), Some(1));
        assert_eq!(event["job_id"], "u1");
        assert_eq!(event["save_to_storage"], false);
        assert_eq!(event["output_filename"], "a_x4.png");
        assert_eq!(event["model_id"], "x4", "the card's fields stay");
        assert_eq!(event["source_count"], 1);

        // A result with no payload keeps its fields (the payload is flattened).
        let plain = ToolResult::ok("search_rag", "c0", 1, "x".into()).into_event();
        assert_eq!((plain["tool"].as_str(), plain["content"].as_str()), (Some("search_rag"), Some("x")), "{plain}");

        let mut result = ToolResult::ok("yt_dlp_download", "c2", 1, "x".into());
        lift_operation_outcome(&mut result, &json!({"uploaded": [{"path": "/a.mp4"}]}));
        let event = result.into_event();
        assert_eq!(event["uploaded_count"], 1);
        assert!(event.get("jobs").is_none() && event.get("presented_files").is_none(), "{event}");

        // The files an MCP call put in the conversation are the call's line's.
        let mut result = ToolResult::ok("search", "c3", 1, "x".into());
        lift_operation_outcome(&mut result, &json!({"generated": [{"id": "f1", "name": "mcp-image-1.jpg", "kind": "image"}]}));
        let event = result.into_event();
        assert_eq!(event["generated"][0]["id"], "f1", "{event}");
        let mut result = ToolResult::ok("search", "c4", 1, "x".into());
        lift_operation_outcome(&mut result, &json!({"generated": []}));
        assert!(result.into_event().get("generated").is_none());
    }

    #[test]
    fn outcome_for_model_drops_ui_only_keys() {
        let trimmed = outcome_for_model(&json!({
            "status": "executed", "meta": {"x": 1}, "sources": [1], "raw": {}, "target": {"path": "/p"}
        }));
        assert!(trimmed.get("meta").is_none());
        assert!(trimmed.get("sources").is_none());
        assert!(trimmed.get("raw").is_none());
        assert_eq!(trimmed["target"]["path"], "/p");
    }

    #[test]
    fn outcome_for_model_hides_job_ids() {
        let trimmed = outcome_for_model(&json!({
            "status": "executed",
            "jobs": [{"job_id": "j1", "source": "/a.mov", "source_uuid": "u1", "target_format": "mp4"}],
        }));
        let job = &trimmed["jobs"][0];
        assert_eq!(job["source"], "/a.mov");
        assert!(job.get("job_id").is_none());
        assert!(job.get("source_uuid").is_none());
    }
}

#[cfg(test)]
mod read_confirmation_tests {
    use super::*;
    use crate::common::config::{llm_models, parse_ai_endpoints, RowReach};

    fn call(name: &str, arguments: Value) -> ToolCall {
        ToolCall {
            id: format!("call-{name}"),
            name: name.to_string(),
            arguments,
        }
    }

    fn state_with_row(url: &str, confirm_reads: Option<bool>) -> ServerChat {
        let state = crate::api::test_support::test_chat();
        let mut row = json!({"service": "ollama", "url": url, "group": "remote1", "model": "m", "id": "row"});
        if let Some(confirm) = confirm_reads {
            row["confirm_reads"] = json!(confirm);
        }
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(parse_ai_endpoints(&json!([row]).to_string()));
        state.app.settings.save(&config).unwrap();
        state.clone()
    }

    /// security-review-fixes-2026-10-06.md SR-25: a row on another node asks for
    /// each read by default; this machine's and a hosted API's do not; the
    /// row's own setting wins either way.
    #[test]
    fn a_row_on_another_node_confirms_reads_by_default() {
        let rows = |spec: Value| llm_models(&parse_ai_endpoints(&spec.to_string()), &Default::default());
        let models = rows(json!([
            {"service": "ollama", "url": "http://100.119.12.1:28090/ollama", "group": "remote1", "model": "a"},
            {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "gpu1", "model": "b"},
            {"service": "openai", "url": "https://api.openai.com/v1", "group": "cloud", "model": "c"},
            {"service": "ollama", "url": "http://100.119.12.1:11434", "group": "remote1", "model": "d", "confirm_reads": false},
            {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "gpu1", "model": "e", "confirm_reads": true},
        ]));
        assert_eq!(models[0].reach(), RowReach::OtherNode);
        let confirms = models.iter().map(|row| row.confirm_reads).collect::<Vec<_>>();
        assert_eq!(confirms, [true, false, false, false, true]);
        // Written back as set, and an unset one stays unset.
        let endpoints = parse_ai_endpoints(
            &json!([{"service": "ollama", "url": "http://x:1", "group": "g", "model": "m", "confirm_reads": false},
                    {"service": "ollama", "url": "http://x:1", "group": "g", "model": "n"}]).to_string(),
        );
        assert_eq!(serde_json::to_value(&endpoints[0]).unwrap()["confirm_reads"], json!(false));
        assert!(serde_json::to_value(&endpoints[1]).unwrap().get("confirm_reads").is_none());
    }

    #[test]
    fn only_reads_become_cards_and_the_policy_still_applies() {
        let row = llm_models(&parse_ai_endpoints(
            &json!([{"service": "ollama", "url": "http://100.119.12.1:11434", "group": "remote1", "model": "m", "id": "row"}]).to_string(),
        ), &Default::default())
        .remove(0);
        let ask = ApprovalPolicy::default();
        let card = read_confirmation_card(&row, true, &call("read_file", json!({"target": "/a.txt"})), 3, "/", &ask, super::language::Language::Ja)
            .expect("a card");
        let pending = card.pending_operation.clone().unwrap();
        assert_eq!(pending["kind"], READ_TOOL_KIND);
        assert_eq!(pending["approval_key"], "read_tool:row:read_file");
        assert_eq!(pending["target"]["path"], "/a.txt");
        assert_eq!(pending["arguments"]["chat_model_id"], "row");
        assert_eq!(card.call_id, "call-read_file");
        for (name, arguments) in [
            ("grep_files", json!({"pattern": "secret"})),
            ("search_rag", json!({"query": "x"})),
            ("list_files", json!({"target": "/"})),
            ("run_code", json!({"code": "print(open('a.csv').read())", "input_files": ["/a.csv"]})),
        ] {
            assert!(read_confirmation_card(&row, true, &call(name, arguments), 1, "/", &ask, super::language::Language::Ja).is_some(), "{name}");
        }
        for (name, arguments) in [
            ("write_file", json!({"target": "/a.txt", "content": "x"})),
            ("run_code", json!({"code": "print(1)"})),
            ("web_search", json!({"query": "x"})),
        ] {
            assert!(read_confirmation_card(&row, true, &call(name, arguments), 1, "/", &ask, super::language::Language::Ja).is_none(), "{name}");
        }
        // The row's setting off: nothing to confirm.
        assert!(read_confirmation_card(&row, false, &call("read_file", json!({"target": "/a"})), 1, "/", &ask, super::language::Language::Ja).is_none());
        // Full access, and "always allow" for that one tool.
        let full = ApprovalPolicy { full_access: true, auto_kinds: HashSet::new() };
        assert!(read_confirmation_card(&row, true, &call("read_file", json!({"target": "/a"})), 1, "/", &full, super::language::Language::Ja).is_none());
        let always = ApprovalPolicy { full_access: false, auto_kinds: ["read_tool:row:read_file".to_string()].into() };
        assert!(read_confirmation_card(&row, true, &call("read_file", json!({"target": "/a"})), 1, "/", &always, super::language::Language::Ja).is_none());
        assert!(read_confirmation_card(&row, true, &call("grep_files", json!({"pattern": "a"})), 1, "/", &always, super::language::Language::Ja).is_some());
    }

    /// SE-34: the handler takes its input files from `input_files`, `inputs`
    /// and `files`, so the card and the conversation's read flag have to
    /// answer for every one of them, not only the key the schema declares.
    #[test]
    fn run_code_inputs_under_any_alias_key_are_a_read() {
        let row = llm_models(&parse_ai_endpoints(
            &json!([{"service": "ollama", "url": "http://100.119.12.1:11434", "group": "remote1", "model": "m", "id": "row"}]).to_string(),
        ), &Default::default())
        .remove(0);
        let ask = ApprovalPolicy::default();
        for key in RUN_CODE_INPUT_KEYS {
            for value in [json!(["/a.csv"]), json!("/a.csv"), json!([{"path": "/a.csv"}])] {
                let arguments = json!({"code": "print(open('a.csv').read())", key: value});
                let card = read_confirmation_card(&row, true, &call("run_code", arguments.clone()), 1, "/", &ask, super::language::Language::Ja);
                assert!(card.is_some(), "{key}: {arguments}");
                assert!(tool_reads(&own_index(), "run_code", &arguments), "{key}: {arguments}");
            }
            // An empty list is no input, whatever the key.
            let none = json!({"code": "print(1)", key: []});
            assert!(read_confirmation_card(&row, true, &call("run_code", none.clone()), 1, "/", &ask, super::language::Language::Ja).is_none(), "{key}");
            assert!(!tool_reads(&own_index(), "run_code", &none), "{key}");
        }
    }

    /// SD-69, SD-73: a child's read card is the parent turn's, so it names the
    /// row the approved result goes to (the parent's) and pins the follow-up
    /// to it; "always allow" is keyed by the parent's row and the child's, so
    /// a click for one pair lets nothing through for another row, and the
    /// parent's own reads have a key of their own.
    #[test]
    fn a_childs_read_card_names_the_parents_row_and_is_keyed_by_the_rows() {
        let rows = llm_models(&parse_ai_endpoints(
            &json!([
                {"service": "ollama", "url": "http://100.119.12.1:11434", "group": "remote1", "model": "remote-model", "id": "parent"},
                {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "local", "model": "local-model", "id": "child", "confirm_reads": false},
                {"service": "ollama", "url": "http://100.119.12.2:11434", "group": "remote2", "model": "other-model", "id": "other"},
            ])
            .to_string(),
        ), &Default::default());
        let (parent, child, other) = (&rows[0], &rows[1], &rows[2]);
        assert!(parent.confirm_reads && !child.confirm_reads && other.confirm_reads);
        let ask = ApprovalPolicy::default();
        let read = call("read_file", json!({"target": "/a.txt"}));
        let card = read_confirmation_card_seen_by(
            &own_index(),
            parent,
            &[parent.id.as_str(), child.id.as_str()],
            true,
            &read,
            1,
            "/",
            &ask,
            super::language::Language::En,
        )
        .expect("a card");
        // The approved read describes images in the turn's language.
        assert_eq!(card.pending_operation.as_ref().unwrap()["arguments"]["language"], "en");
        let pending = card.pending_operation.unwrap();
        assert!(pending["preview"]["summary"].as_str().unwrap().contains(&parent.label), "{pending}");
        assert!(!pending["preview"]["summary"].as_str().unwrap().contains(&child.label), "{pending}");
        assert_eq!(pending["arguments"]["chat_model_id"], "parent");
        assert_eq!(pending["approval_key"], "read_tool:child+parent:read_file");

        let allowed = ApprovalPolicy { full_access: false, auto_kinds: ["read_tool:child+parent:read_file".to_string()].into() };
        let card_for = |row: &crate::common::config::LlmModel, seen: &[&str], policy: &ApprovalPolicy| {
            read_confirmation_card_seen_by(&own_index(), row, seen, true, &read, 1, "/", policy, super::language::Language::Ja)
        };
        assert!(card_for(parent, &["parent", "child"], &allowed).is_none());
        // The same pair named the other way round is the same key.
        assert!(card_for(parent, &["child", "parent"], &allowed).is_none());
        // Another parent row, another child, the parent alone, or the old key.
        assert!(card_for(other, &["other", "child"], &allowed).is_some());
        assert!(card_for(parent, &["parent", "other"], &allowed).is_some());
        assert!(card_for(parent, &["parent"], &allowed).is_some());
        let old = ApprovalPolicy { full_access: false, auto_kinds: ["read_tool:read_file".to_string()].into() };
        assert!(card_for(parent, &["parent", "child"], &old).is_some());
    }

    /// The conversation's step (`AgentLoop::route`) on `state`'s row "row".
    async fn conversation_route(state: &ServerChat, call: &ToolCall, policy: &ApprovalPolicy) -> ToolResult {
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        let tools = tool_set_for_turn(state, Some(&models)).await;
        let (tx, _rx) = mpsc::channel(16);
        let ctx = ChatSessionState { confirm_reads: models.row().confirm_reads, ..Default::default() };
        let mut agent = AgentLoop::new(state, 1000, &models, policy, None, "/", tools, &tx, AgentRole::Conversation, 0, Vec::new(), ctx).with_hosts(test_files(state, 1000));
        agent.route(call, 1, "signature").await.unwrap()
    }

    /// The conversation's step hands back the card instead of reading, and
    /// the approved card reads and passes the result on.
    #[tokio::test]
    async fn the_parent_loop_reads_only_after_the_click() {
        let state = state_with_row("http://100.119.12.1:11434", None);
        let ask = ApprovalPolicy::default();
        let list = call("list_files", json!({"target": "/"}));
        let result = conversation_route(&state, &list, &ask).await;
        let pending = result.pending_operation.clone().expect("a card, not a listing");
        assert!(!result.content.contains("list_files 結果"), "{}", result.content);
        let (_, still_pending) = settle_pending_result(&state, 1000, &ask, None, result).await;
        assert!(still_pending.is_some(), "ask leaves it for the user");

        let outcome = execute_pending_operation(&state, 1000, &pending).await.unwrap();
        assert_eq!(outcome["action"], READ_TOOL_KIND);
        assert!(outcome["context"].as_str().unwrap_or("").contains('/'), "{outcome}");

        // A row on this machine reads at once.
        let local = state_with_row("http://127.0.0.1:11434", None);
        let result = conversation_route(&local, &list, &ask).await;
        assert!(result.pending_operation.is_none());
    }
}

#[cfg(test)]
mod stopped_card_tests {
    use super::*;

    /// CS1: a card run at once under full access is held to the turn's
    /// stop: it does not start after it, and the result is the stop, not a
    /// failure of the operation.
    #[tokio::test]
    async fn an_automatic_run_ends_with_the_turn() {
        let state = crate::api::test_support::test_chat();
        let pending = pending_operation(
            WEB_SEARCH_KIND,
            json!({"tool": "web_search", "arguments": {"query": "x"}}),
            "x".to_string(),
            "web_search".to_string(),
            "summary".to_string(),
            "",
        );
        let result = ToolResult::pending("web_search", "call-1", 1, "waiting".to_string(), pending);
        let everything = ApprovalPolicy { full_access: true, auto_kinds: Default::default() };
        let stop = tokio_util::sync::CancellationToken::new();
        stop.cancel();
        let (settled, still_pending) =
            run_turn_stoppable(stop, settle_pending_result(&state, 1000, &everything, None, result)).await;
        assert!(still_pending.is_none());
        assert_eq!(settled.error.as_deref(), Some(STOPPED_TOOL_ERROR), "{settled:?}");
    }
}

#[cfg(test)]
mod web_search_card_tests {
    use super::*;
    use crate::stores::ai_chat_store::{MessageCompletion, MessageRole, MessageStatus};

    fn call(name: &str, arguments: Value) -> ToolCall {
        ToolCall {
            id: format!("call-{name}"),
            name: name.to_string(),
            arguments,
        }
    }

    fn policy(full_access: bool, auto: &[&str]) -> ApprovalPolicy {
        ApprovalPolicy {
            full_access,
            auto_kinds: auto.iter().map(|kind| kind.to_string()).collect(),
        }
    }

    /// SC-51: before anything is read a search runs; after, it is a card
    /// that shows the query, unless the user gave full access or always
    /// allows searches. Reads, tasks and MCP tools count; a search does not.
    #[test]
    fn a_search_after_a_read_waits_for_the_user() {
        let search = call("web_search", json!({"query": "社外秘 売上 2026"}));
        let ask = policy(false, &[]);
        let rows = ["row"];
        assert!(web_search_confirmation_card(&search, 1, false, &rows, &ask).is_none());
        let card = web_search_confirmation_card(&search, 1, true, &rows, &ask).unwrap();
        let pending = card.pending_operation.unwrap();
        assert_eq!(pending["kind"], WEB_SEARCH_KIND);
        assert!(pending["preview"]["arguments"].as_str().unwrap().contains("社外秘 売上 2026"));
        assert_eq!(approval_key(&pending), "web_search:row");
        assert!(web_search_confirmation_card(&search, 1, true, &rows, &policy(true, &[])).is_none());
        assert!(web_search_confirmation_card(&search, 1, true, &rows, &policy(false, &["web_search:row"])).is_none());
        // Another row, or the bare kind an old page sends, is not allowed.
        assert!(web_search_confirmation_card(&search, 1, true, &["other"], &policy(false, &["web_search:row"])).is_some());
        assert!(web_search_confirmation_card(&search, 1, true, &rows, &policy(false, &[WEB_SEARCH_KIND])).is_some());
        assert!(web_search_confirmation_card(&call("read_file", json!({})), 1, true, &rows, &ask).is_none());

        for (name, reads) in [
            ("read_file", true),
            ("search_rag", true),
            ("task", true),
            ("edit_file_lines", true),
            ("edit_file_replace", true),
            ("write_file", true),
            ("delete_file", false),
            ("mcp__mail__list", true),
            ("web_search", false),
            // An MCP server named "searxng" is an MCP server like any other.
            ("mcp__searxng__web_search", true),
            ("todo_write", false),
        ] {
            assert_eq!(tool_reads(&own_index(), name, &json!({})), reads, "{name}");
        }
    }

    /// SD-65: the conversation's flag is what tells, so what a turn read
    /// counts whatever shape it was stored in. An attachment (whose text goes
    /// into the user's row), a read whose trace was too big to keep, and an
    /// approved card's answer are not told apart from their stored form;
    /// the turn sets the flag.
    #[test]
    fn a_conversation_that_read_is_remembered_by_its_flag() {
        let state = crate::api::test_support::test_chat();
        let store = &state.app.ai_chat_store;
        let session = store.create_session(1000, None, None).unwrap();
        assert!(!conversation_has_read(&state, &session.id), "a new conversation has read nothing");

        // The text of an attachment is in the history, and nothing stored
        // says so: no sources, no trace, not hidden.
        store
            .append_message(&session.id, 1000, MessageRole::User, "要約して", Some("添付: 本文\n\nユーザー依頼:\n要約して"), MessageStatus::Complete, false)
            .unwrap();
        let (id, _) = store
            .append_message(&session.id, 1000, MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
            .unwrap();
        store
            .finish_message(
                &id,
                &MessageCompletion {
                    content: "a".into(),
                    thinking: None,
                    thinking_summary: None,
                    // Too big to keep: the column is dropped whole.
                    tool_trace: Some(json!([{"type": "tool_start", "tool": "read_file", "pad": "x".repeat(600 * 1024)}])),
                    sources: None,
                    presented_files: None,
                    todos: None,
                    status: Some(MessageStatus::Complete),
                },
            )
            .unwrap();
        assert!(!conversation_has_read(&state, &session.id), "stored forms are not read");

        mark_conversation_read(&state, &session.id);
        assert!(conversation_has_read(&state, &session.id));
        // Cutting the history back does not take it away.
        store.truncate_from(&session.id, 1000, 1).unwrap();
        assert!(conversation_has_read(&state, &session.id));

        // Another conversation is its own; one that is not there has read.
        let other = store.create_session(1000, None, None).unwrap();
        assert!(!conversation_has_read(&state, &other.id));
        assert!(conversation_has_read(&state, "no-such-session"));
    }
}
