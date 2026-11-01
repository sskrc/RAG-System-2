//! The tests of `ai_harness::host_tools`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;
use std::time::Duration;

#[cfg(test)]
mod tests {
    use crate::ai_chat::loop_tests::ask_user::tests::recording_model;
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;

    /// An app with five tools: a read, a card that the app makes, a tool that is
    /// a card only after a read, a deferred one, and a card the turn makes from
    /// the arguments.
    #[derive(Default)]
    struct NoteHost {
        log: Mutex<Vec<String>>,
        execute_fails: AtomicBool,
        hangs: AtomicBool,
        wrong_answer: AtomicBool,
        preview_fails: AtomicBool,
    }

    impl NoteHost {
        fn log(&self) -> Vec<String> {
            self.log.lock().unwrap().clone()
        }
    }

    fn schema() -> Value {
        json!({"type": "object", "properties": {"title": {"type": "string"}}})
    }

    #[async_trait::async_trait]
    impl HostTools for NoteHost {
        fn id(&self) -> &str {
            "notes"
        }

        fn tools(&self) -> Vec<HostToolSpec> {
            vec![
                HostToolSpec { reads: true, display: Some("メモを探す".into()), ..HostToolSpec::new("find_note", "メモを探して中身を返します。", schema()) },
                HostToolSpec { approval: HostApproval::Always, preview: true, ..HostToolSpec::new("save_note", "メモを保存します。", schema()) },
                HostToolSpec { approval: HostApproval::AfterRead, ..HostToolSpec::new("rename_note", "メモの名前を変えます。", schema()) },
                HostToolSpec { defer: true, ..HostToolSpec::new("archive_notes", "古いメモをまとめて書庫へ移します。", schema()) },
                HostToolSpec { approval: HostApproval::Always, ..HostToolSpec::new("trash_note", "メモを捨てます。", schema()) },
            ]
        }

        async fn call(&self, call: HostToolCall) -> HostToolOutcome {
            self.log.lock().unwrap().push(format!("{}:{:?}:{}", call.name, call.phase, call.operation_ref.as_deref().unwrap_or("-")));
            if self.hangs.load(Ordering::SeqCst) {
                futures::future::pending::<()>().await;
            }
            if self.wrong_answer.load(Ordering::SeqCst) {
                let card = ApprovalCard { title: "t".into(), summary: "s".into(), preview: None, approval_key: None, kind: None, fields: None };
                return HostToolOutcome::Preview { card, operation_ref: None };
            }
            match (call.name.as_str(), call.phase) {
                ("find_note", HostPhase::Execute) => HostToolOutcome::Done { content: "メモ: 買い物リスト".into(), summary: Some("1 件見つかりました".into()), sources: Vec::new(), images: Vec::new(), data: None },
                ("save_note", HostPhase::Preview) if self.preview_fails.load(Ordering::SeqCst) => {
                    HostToolOutcome::Failed { message: "title is required".into(), retryable: true, message_without_content: None }
                }
                ("save_note", HostPhase::Preview) => HostToolOutcome::Preview {
                    card: ApprovalCard {
                        title: "メモを保存".into(),
                        summary: "「買い物」を保存します".into(),
                        preview: Some(CardPreview { format: CardFormat::Diff, body: "+牛乳".into() }),
                        approval_key: Some("save".into()),
                        kind: Some("note_diff".into()),
                        fields: None,
                    },
                    operation_ref: Some("ref-1".into()),
                },
                ("save_note", HostPhase::Execute) if self.execute_fails.load(Ordering::SeqCst) => {
                    HostToolOutcome::Failed { message: "disk full".into(), retryable: false, message_without_content: None }
                }
                ("save_note", HostPhase::Execute) if call.operation_ref.as_deref() == Some("ref-1") => {
                    HostToolOutcome::Done { content: format!("saved:{}", call.arguments["title"].as_str().unwrap_or("")), summary: None, sources: Vec::new(), images: Vec::new(), data: None }
                }
                ("rename_note", HostPhase::Execute) => HostToolOutcome::Done { content: "renamed".into(), summary: None, sources: Vec::new(), images: Vec::new(), data: None },
                ("trash_note", HostPhase::Execute) => HostToolOutcome::Done { content: "trashed".into(), summary: None, sources: Vec::new(), images: Vec::new(), data: None },
                (name, phase) => HostToolOutcome::Failed { message: format!("{name} cannot {phase:?} here"), retryable: false, message_without_content: None },
            }
        }
    }

    fn set_of(host: &Arc<NoteHost>) -> HostToolSet {
        HostToolSet::new(vec![host.clone()]).unwrap()
    }

    fn calls(id: &str, name: &str, arguments: Value) -> Value {
        json!({"tool_calls": [{"index": 0, "id": id, "function": {"name": name, "arguments": arguments.to_string()}}]})
    }

    /// A state whose only chat row is the scripted model's.
    fn state_on(base: &str) -> ServerChat {
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "row"}]).to_string(),
        ));
        state.app.settings.save(&config).unwrap();
        state
    }

    async fn run_turn(state: &ServerChat, request: ChatRequest) -> Vec<Value> {
        let (tx, mut rx) = mpsc::channel(256);
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        crate::ai_chat::runtime::run_chat_request(state.clone(), 1000, request, models, None, tx).await;
        let mut events = Vec::new();
        while let Ok(event) = rx.try_recv() {
            events.push(event);
        }
        events
    }

    fn request(state: &ServerChat, hosts: &HostToolSet) -> ChatRequest {
        let session = state.app.ai_chat_store.create_session(1000, None, None).unwrap();
        ChatRequest { text: "メモを保存して".into(), session_id: Some(session.id), model_id: Some("row".into()), host_tools: hosts.clone(), ..Default::default() }
    }

    fn card_of(events: &[Value]) -> Value {
        events.iter().find_map(|event| event.get("pending_operation").filter(|pending| !pending.is_null())).expect("a card").clone()
    }

    fn tool_names(body: &Value) -> Vec<String> {
        body["tools"].as_array().into_iter().flatten().filter_map(|tool| tool.pointer("/function/name").and_then(Value::as_str)).map(str::to_string).collect()
    }

    /// The wire: the tools and the answers go to JSON as they are, with the
    /// fields an app may leave out left out.
    #[test]
    fn the_contract_goes_to_json_as_it_is() {
        let spec: HostToolSpec = serde_json::from_value(json!({"name": "a", "description": "d", "input_schema": {"type": "object"}})).unwrap();
        assert_eq!(spec, HostToolSpec::new("a", "d", json!({"type": "object"})), "every fact has a plain default");
        let spec: HostToolSpec = serde_json::from_value(json!({
            "name": "a", "description": "d", "input_schema": {"type": "object"},
            "approval": "after_read", "reads": true, "preview": true, "defer": true, "display": "あ",
        }))
        .unwrap();
        assert_eq!((spec.approval, spec.reads, spec.preview, spec.defer, spec.display.as_deref()), (HostApproval::AfterRead, true, true, true, Some("あ")));

        let call = HostToolCall { call_id: "c1".into(), name: "a".into(), arguments: json!({"x": 1}), phase: HostPhase::Preview, operation_ref: None };
        assert_eq!(serde_json::to_value(&call).unwrap(), json!({"call_id": "c1", "name": "a", "arguments": {"x": 1}, "phase": "preview"}));
        let executing = HostToolCall { phase: HostPhase::Execute, operation_ref: Some("r".into()), ..call };
        assert_eq!(serde_json::to_value(&executing).unwrap()["operation_ref"], "r");

        let outcomes = [
            (json!({"status": "done", "content": "ok"}), HostToolOutcome::Done { content: "ok".into(), summary: None, sources: Vec::new(), images: Vec::new(), data: None }),
            (json!({"status": "failed", "message": "no"}), HostToolOutcome::Failed { message: "no".into(), retryable: true, message_without_content: None }),
            (
                json!({"status": "preview", "card": {"title": "t", "summary": "s", "preview": {"format": "markdown", "body": "b"}}, "operation_ref": "r"}),
                HostToolOutcome::Preview {
                    card: ApprovalCard {
                        title: "t".into(),
                        summary: "s".into(),
                        preview: Some(CardPreview { format: CardFormat::Markdown, body: "b".into() }),
                        approval_key: None,
                        kind: None,
                        fields: None,
                    },
                    operation_ref: Some("r".into()),
                },
            ),
        ];
        for (json, outcome) in outcomes {
            assert_eq!(serde_json::from_value::<HostToolOutcome>(json.clone()).unwrap(), outcome);
            assert_eq!(serde_json::to_value(&outcome).unwrap()["status"], json["status"]);
        }
    }

    /// Whether a call is a card is the tool's own facts: `approval`, and
    /// `reads` on a row that confirms reads.
    #[test]
    fn a_call_is_a_card_by_the_tools_own_facts() {
        let spec = |approval, reads| HostToolSpec { approval, reads, ..HostToolSpec::new("t", "d", schema()) };
        for (approval, reads, has_read, confirm, card) in [
            (HostApproval::None, false, true, true, false),
            (HostApproval::Always, false, false, false, true),
            (HostApproval::AfterRead, false, false, false, false),
            (HostApproval::AfterRead, false, true, false, true),
            (HostApproval::None, true, false, false, false),
            (HostApproval::None, true, false, true, true),
            (HostApproval::Always, true, true, false, true),
        ] {
            assert_eq!(spec(approval, reads).needs_card(has_read, confirm), card, "{approval:?} reads={reads} has_read={has_read} confirm_reads={confirm}");
        }
    }

    /// A name that could mean two tools does not start a turn: the set is
    /// not made.
    #[test]
    fn a_name_that_means_two_tools_makes_no_set() {
        struct One(String, String, Value);
        #[async_trait::async_trait]
        impl HostTools for One {
            fn id(&self) -> &str {
                &self.0
            }
            fn tools(&self) -> Vec<HostToolSpec> {
                vec![HostToolSpec::new(self.1.clone(), "d", self.2.clone())]
            }
            async fn call(&self, _: HostToolCall) -> HostToolOutcome {
                HostToolOutcome::Done { content: String::new(), summary: None, sources: Vec::new(), images: Vec::new(), data: None }
            }
        }
        let object = json!({"type": "object"});
        let one = |id: &str, name: &str, schema: &Value| -> Arc<dyn HostTools> { Arc::new(One(id.to_string(), name.to_string(), schema.clone())) };
        let error = |hosts: Vec<Arc<dyn HostTools>>| HostToolSet::new(hosts).unwrap_err();

        assert_eq!(error(vec![one("a", TOOL_SEARCH_TOOL, &object)]), HostToolError::TakenByBuiltin("tool_search".into()));
        assert_eq!(error(vec![one("a", "mcp__srv__tool", &object)]), HostToolError::TakenByBuiltin("mcp__srv__tool".into()), "every MCP tool is mcp__");
        for tool in Tool::ALL {
            assert!(matches!(error(vec![one("a", tool.name(), &object)]), HostToolError::TakenByBuiltin(_)), "{}", tool.name());
        }
        assert_eq!(error(vec![one("a", "same", &object), one("b", "same", &object)]), HostToolError::Duplicate("same".into()));
        assert_eq!(error(vec![one("a", "x", &object), one("a", "y", &object)]), HostToolError::DuplicateHost("a".into()));
        assert_eq!(error(vec![one("a", "has space", &object)]), HostToolError::InvalidName("has space".into()));
        assert_eq!(error(vec![one("a", "", &object)]), HostToolError::InvalidName(String::new()));
        let long = "x".repeat(65);
        assert_eq!(error(vec![one("a", &long, &object)]).code(), "host_tool_invalid_name");
        assert_eq!(error(vec![one("a", "x", &json!("not a schema"))]), HostToolError::InvalidSchema("x".into()));
        assert_eq!(error(vec![one("a", "run_code", &object)]).code(), "host_tool_name_taken");

        let ok = HostToolSet::new(vec![one("a", "x", &object), one("b", "y", &object)]).unwrap();
        assert!(ok.find("x").is_some() && ok.find("y").is_some() && ok.find("z").is_none());
        assert!(HostToolSet::new(Vec::new()).unwrap().definitions().is_empty());
    }

    /// The app's tools come after the built-in ones: in full, except the one that
    /// says it is deferred, which is named in the prompt and loaded by
    /// `tool_search` (or by its name) like any other.
    #[tokio::test]
    async fn the_apps_tools_follow_the_built_in_ones_and_a_deferred_one_is_loaded_when_asked() {
        let state = crate::api::test_support::test_chat();
        let host = Arc::new(NoteHost::default());
        let hosts = set_of(&host);
        let mut tools = ToolSet::for_turn_with(&state, None, &hosts).await;
        let names = tools.names();
        let built_in = ToolSet::from_offered(build_tool_definitions(&state, None, &own_index()).await, own_index()).names();
        assert_eq!(names[..built_in.len()], built_in[..], "the built-in tools keep their places");
        assert_eq!(names[built_in.len()..], ["find_note", "save_note", "rename_note", "trash_note"]);
        assert!(!names.contains(&"archive_notes".to_string()));
        assert!(tools.index_lines().contains("  - archive_notes: 古いメモをまとめて書庫へ移します。"), "{}", tools.index_lines());

        let call = ToolCall { id: "s".into(), name: TOOL_SEARCH_TOOL.into(), arguments: json!({"query": "書庫"}) };
        let found = tools.search(&call, 1);
        assert_eq!(found.raw.as_ref().unwrap()["loaded"], json!(["archive_notes"]));
        assert_eq!(tools.names().last().map(String::as_str), Some("archive_notes"), "a loaded definition goes at the end");
        // Named straight away, it is loaded too.
        let mut again = ToolSet::for_turn_with(&state, None, &hosts).await;
        assert!(again.check("archive_notes").is_err() && again.names().contains(&"archive_notes".to_string()));
    }

    /// The whole way: a read runs at once; a tool that changes something becomes a
    /// card, `Preview` first, and the turn ends for the click; the approved
    /// card is run by the app that made it (`Execute` with the `operation_ref`
    /// of `Preview`), and the turn that answers it goes on from the result.
    #[tokio::test]
    async fn a_read_then_a_card_then_the_approved_run_then_the_next_turn() {
        let (base, seen) = recording_model(vec![
            calls("c1", "find_note", json!({"title": "買い物"})),
            calls("c2", "save_note", json!({"title": "買い物"})),
            json!({"content": "保存しました"}),
        ])
        .await;
        let state = state_on(&base);
        let host = Arc::new(NoteHost::default());
        let hosts = set_of(&host);
        let first = request(&state, &hosts);
        let session = first.session_id.clone();

        let events = run_turn(&state, first).await;
        assert_eq!(host.log(), ["find_note:Execute:-", "save_note:Preview:-"], "the read ran; the write only said what it would do");
        assert_eq!(seen.lock().unwrap().len(), 2, "the turn stopped at the card");
        let offered = tool_names(&seen.lock().unwrap()[0]);
        assert!(offered.contains(&"find_note".to_string()) && offered.contains(&"read_file".to_string()) && !offered.contains(&"archive_notes".to_string()), "{offered:?}");
        let started = events.iter().find(|event| event["type"] == "tool_start" && event["tool"] == "find_note").expect("the read starts");
        assert_eq!(started["label"], "メモを探す", "the screen's name for the call");
        let read = events.iter().find(|event| event["type"] == "tool_result" && event["tool"] == "find_note").expect("the read's result");
        assert_eq!(read["summary"], "1 件見つかりました");

        let card = card_of(&events);
        assert_eq!(card["kind"], HOST_TOOL_KIND);
        assert_eq!(card["card"]["title"], "メモを保存");
        assert_eq!(card["card"]["kind"], "note_diff", "the app's own kind of card stays inside the card");
        assert_eq!(card["card"]["preview"], json!({"format": "diff", "body": "+牛乳"}));
        assert_eq!(card["approval_key"], "host:notes:save", "the app's key, under the app");
        assert_eq!(card["card"]["approval_key"], "host:notes:save");
        assert_eq!(card["preview"]["summary"], "「買い物」を保存します");
        let operation_id = field_str(&card, "operation_id").unwrap().to_string();

        let done = run_operation(state.clone(), 1000, ExecuteOperationRequest { operation: json!({"operation_id": operation_id}) }, None).await.unwrap();
        assert_eq!(done["status"], "executed");
        assert_eq!(done["context"], "saved:買い物");
        assert_eq!(host.log()[2], "save_note:Execute:ref-1", "the card is run with the mark Preview gave");
        assert!(run_operation(state.clone(), 1000, ExecuteOperationRequest { operation: json!({"operation_id": operation_id}) }, None).await.is_err(), "once");

        let followup = ChatRequest {
            text: "続けてください。".into(),
            session_id: session,
            hidden_user_message: true,
            model_id: Some("row".into()),
            host_tools: hosts.clone(),
            operation_followup: Some(OperationFollowUpRequest { operation_id: operation_id.clone(), outcome: "approved".into(), answers: Vec::new() }),
            ..Default::default()
        };
        let events = run_turn(&state, followup).await;
        let sent = seen.lock().unwrap()[2]["messages"].clone();
        let messages = sent.as_array().unwrap();
        let call = messages.iter().find(|message| message.get("tool_calls").is_some_and(|calls| calls[0]["function"]["name"] == "save_note")).expect("the call of the card");
        assert_eq!(call["tool_calls"][0]["function"]["arguments"], json!({"title": "買い物"}).to_string());
        let result = messages.iter().rev().find(|message| message["role"] == "tool").expect("the result");
        assert!(result["content"].as_str().unwrap().contains("saved:買い物"), "{result}");
        assert!(events.iter().any(|event| event["type"] == "token" || event["type"] == "draft_token"), "the turn goes on from the result");
        assert!(tool_names(&seen.lock().unwrap()[2]).contains(&"save_note".to_string()), "the answered card's tool is in the request");
    }

    /// The card goes through the one place that says whether it runs now: in
    /// full access it runs inside the turn (the app is asked `Preview`, then
    /// `Execute`), and "always allow" by the card's key does the same, only
    /// for that key.
    #[tokio::test]
    async fn full_access_and_always_allow_run_the_card_inside_the_turn() {
        let host = Arc::new(NoteHost::default());
        let hosts = set_of(&host);
        let script = || vec![calls("c1", "save_note", json!({"title": "a"})), json!({"content": "済み"})];

        let (base, seen) = recording_model(script()).await;
        let state = state_on(&base);
        let events = run_turn(&state, ChatRequest { permission_mode: Some("full".into()), ..request(&state, &hosts) }).await;
        assert_eq!(host.log(), ["save_note:Preview:-", "save_note:Execute:ref-1"]);
        let result = events.iter().find(|event| event["type"] == "tool_result" && event["tool"] == "save_note").expect("the result");
        assert_eq!(result["auto_approved"], "full_access");
        assert_eq!(seen.lock().unwrap().len(), 2, "the turn went on");
        let told = seen.lock().unwrap()[1]["messages"].to_string();
        assert!(told.contains("executed without confirmation: full_access") && told.contains("saved:a"), "{told}");

        // By the card's key; the key of another tool does not let this one through.
        let (base, _) = recording_model(script()).await;
        let state = state_on(&base);
        let events = run_turn(&state, ChatRequest { auto_approve_kinds: vec!["host:notes:save".into()], ..request(&state, &hosts) }).await;
        let result = events.iter().find(|event| event["type"] == "tool_result" && event["tool"] == "save_note").expect("the result");
        assert_eq!(result["auto_approved"], "always");

        let (base, seen) = recording_model(script()).await;
        let state = state_on(&base);
        let events = run_turn(&state, ChatRequest { auto_approve_kinds: vec!["save_note".into(), "host:other:save".into(), HOST_TOOL_KIND.into()], ..request(&state, &hosts) }).await;
        assert_eq!(card_of(&events)["kind"], HOST_TOOL_KIND, "a key of someone else's is no key");
        assert_eq!(seen.lock().unwrap().len(), 1);
    }

    /// `after_read`: before the conversation has read anything the call runs
    /// at once; after a read (an app's reading tool counts) it is a card. A tool
    /// with no `preview` gets a card made of its arguments, and `Execute` with
    /// no mark.
    #[tokio::test]
    async fn after_read_is_a_card_only_once_something_was_read() {
        let (base, seen) = recording_model(vec![
            calls("c1", "rename_note", json!({"title": "a"})),
            calls("c2", "find_note", json!({})),
            calls("c3", "rename_note", json!({"title": "b"})),
            json!({"content": "unused"}),
        ])
        .await;
        let state = state_on(&base);
        let host = Arc::new(NoteHost::default());
        let hosts = set_of(&host);
        let events = run_turn(&state, request(&state, &hosts)).await;
        assert_eq!(host.log(), ["rename_note:Execute:-", "find_note:Execute:-"], "the second rename is a card, and waits");
        assert_eq!(seen.lock().unwrap().len(), 3);
        let card = card_of(&events);
        assert_eq!(field_str(&card, "approval_key"), Some("host:notes:rename_note"), "the tool, when the app gives no key");
        assert_eq!(card["card"]["preview"]["format"], "json");
        assert!(card["card"]["preview"]["body"].as_str().unwrap().contains("\"title\": \"b\""), "{card}");
        assert_eq!(card["arguments"]["operation_ref"], Value::Null);
        // The conversation is marked as one that read, for the turns after.
        let session = state.app.ai_chat_store.list_sessions(1000, 10, 0).unwrap().into_iter().next().unwrap();
        assert!(conversation_has_read(&state, &session.id));
    }

    /// A row that confirms reads (one on another node) makes a card of an app's
    /// reading tool too: what it reads goes to a model the user does not run.
    /// The card names the row, and the result goes to that row only.
    #[tokio::test]
    async fn a_row_that_confirms_reads_makes_a_card_of_the_apps_read() {
        let (base, seen) = recording_model(vec![calls("c1", "find_note", json!({})), json!({"content": "x"})]).await;
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "row", "confirm_reads": true}]).to_string(),
        ));
        state.app.settings.save(&config).unwrap();
        let host = Arc::new(NoteHost::default());
        let hosts = set_of(&host);
        let first = request(&state, &hosts);
        let session = first.session_id.clone();
        let events = run_turn(&state, first).await;
        let card = card_of(&events);
        assert_eq!(host.log(), Vec::<String>::new(), "the app was not asked: nothing was read yet");
        assert_eq!((card["kind"].as_str(), card["arguments"]["reads"].as_bool()), (Some(HOST_TOOL_KIND), Some(true)));
        assert_eq!(card[CARD_ROW_FIELD], "row", "the row the turn ran on");
        assert_eq!(seen.lock().unwrap().len(), 1);

        let operation_id = field_str(&card, "operation_id").unwrap().to_string();
        run_operation(state.clone(), 1000, ExecuteOperationRequest { operation: json!({"operation_id": operation_id}) }, None).await.unwrap();
        assert_eq!(host.log(), ["find_note:Execute:-"]);
        let followup = |model: &str| ChatRequest {
            text: "続けてください。".into(),
            session_id: session.clone(),
            hidden_user_message: true,
            model_id: Some(model.into()),
            host_tools: hosts.clone(),
            operation_followup: Some(OperationFollowUpRequest { operation_id: operation_id.clone(), outcome: "approved".into(), answers: Vec::new() }),
            ..Default::default()
        };
        run_turn(&state, followup("row")).await;
        let told = seen.lock().unwrap()[1]["messages"].to_string();
        assert!(told.contains("メモ: 買い物リスト"), "the row the card named sees the result: {told}");
    }

    /// An app that does not answer what was asked, that fails, or that does not
    /// answer at all is an error the model reads, not a card and not a hang.
    #[tokio::test]
    async fn an_app_that_fails_or_breaks_the_contract_or_never_answers_is_an_error() {
        let host = Arc::new(NoteHost::default());
        let tool_error = |events: &[Value], tool: &str| events.iter().find(|event| event["type"] == "tool_error" && event["tool"] == tool).cloned().expect("a tool error");

        // Preview fails: the model may try other arguments.
        host.preview_fails.store(true, Ordering::SeqCst);
        let (base, _) = recording_model(vec![calls("c1", "save_note", json!({})), json!({"content": "x"})]).await;
        let state = state_on(&base);
        let events = run_turn(&state, request(&state, &set_of(&host))).await;
        let error = tool_error(&events, "save_note");
        assert!(error["error"].as_str().unwrap().contains("title is required") && error["retryable"] == true, "{error}");
        assert!(events.iter().all(|event| event.get("pending_operation").is_none_or(Value::is_null)), "no card for a failed preview");
        host.preview_fails.store(false, Ordering::SeqCst);

        // An answer of the wrong kind (a card to a call that runs): said, and not retried.
        host.wrong_answer.store(true, Ordering::SeqCst);
        let (base, _) = recording_model(vec![calls("c1", "find_note", json!({})), json!({"content": "x"})]).await;
        let state = state_on(&base);
        let events = run_turn(&state, request(&state, &set_of(&host))).await;
        let error = tool_error(&events, "find_note");
        assert!(error["error"].as_str().unwrap().contains("Execute") && error["retryable"] == false, "{error}");
        host.wrong_answer.store(false, Ordering::SeqCst);

        // No answer: the turn waits as long as the set says, and then goes on.
        host.hangs.store(true, Ordering::SeqCst);
        let (base, seen) = recording_model(vec![calls("c1", "find_note", json!({})), json!({"content": "x"})]).await;
        let state = state_on(&base);
        let hosts = set_of(&host).with_timeout(Duration::from_millis(50));
        let events = run_turn(&state, request(&state, &hosts)).await;
        let error = tool_error(&events, "find_note");
        assert!(error["error"].as_str().unwrap().contains("答えませんでした") && error["retryable"] == false, "{error}");
        assert_eq!(seen.lock().unwrap().len(), 2, "the model heard of it and answered");
    }

    /// A click on a card the app cannot run says why, and the card stays for
    /// another click: the app failed, or is not back (a restart), or has taken
    /// the tool away.
    #[tokio::test]
    async fn an_approved_card_that_cannot_run_says_why_and_stays() {
        let (base, _) = recording_model(vec![calls("c1", "save_note", json!({"title": "a"})), json!({"content": "x"})]).await;
        let state = state_on(&base);
        let host = Arc::new(NoteHost::default());
        let events = run_turn(&state, request(&state, &set_of(&host))).await;
        let card = card_of(&events);
        let id = field_str(&card, "operation_id").unwrap().to_string();
        let click = |state: &ServerChat| run_operation(state.clone(), 1000, ExecuteOperationRequest { operation: json!({"operation_id": id}) }, None);

        host.execute_fails.store(true, Ordering::SeqCst);
        match click(&state).await {
            Err(OperationRefusal::Failed(message)) => assert!(message.contains("disk full"), "{message}"),
            other => panic!("{other:?}"),
        }
        host.execute_fails.store(false, Ordering::SeqCst);
        assert_eq!(click(&state).await.unwrap()["context"], "saved:a", "put back, and run on the next click");

        // An app that is not here (a state that never saw it), and the user's own:
        // the card is kept by user, so another user's turn does not find the app.
        let elsewhere = crate::api::test_support::test_chat();
        let error = execute_host_operation(&elsewhere, 1000, &card).await.unwrap_err();
        assert!(error.message.contains("つながっていません") && error.kind == Failure::Final, "{error}");
        let error = execute_host_operation(&state, 1001, &card).await.unwrap_err();
        assert!(error.message.contains("つながっていません"), "another user's tools are not this user's: {error}");
    }

    /// For the screen: the card's types, made by the test, so the web app and
    /// the server say the same.
    #[test]
    fn the_frontend_types_are_generated_from_the_card() {
        use ts_rs::TS;
        let cfg = ts_rs::Config::new().with_large_int("number");
        let exported = |declaration: String| match declaration.strip_prefix("type ") {
            Some(rest) => format!("export type {rest}\n\n"),
            None => format!("{}\n\n", declaration.replacen("\ntype ", "\nexport type ", 1)),
        };
        let mut out = String::from(
            "// Made from apps/backend-rs/src/ai_chat/host_tools.rs by its test\n\
             // `the_frontend_types_are_generated_from_the_card`. Not to be edited:\n\
             // run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.\n\n",
        );
        for declaration in [
            CardFormat::decl(&cfg),
            CardPreview::decl(&cfg),
            ApprovalCard::decl(&cfg),
            HostApproval::decl(&cfg),
            HostToolSpec::decl(&cfg),
            HostPhase::decl(&cfg),
            HostToolCall::decl(&cfg),
            HostToolOutcome::decl(&cfg),
        ] {
            out.push_str(&exported(declaration));
        }
        let out = out.trim_end().to_string() + "\n";
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../frontend-web/src/types/hostTools.generated.ts");
        if std::env::var_os("RAG_WRITE_GENERATED").is_some() {
            std::fs::write(&path, &out).unwrap();
        }
        let written = std::fs::read_to_string(&path).unwrap_or_default();
        assert!(written == out, "hostTools.generated.ts is not what the card makes: write it again with RAG_WRITE_GENERATED=1 and commit it");
    }
}
