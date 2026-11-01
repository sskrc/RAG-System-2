//! The tests of `ai_harness::turn_loop`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;


#[cfg(test)]
mod tests {
    use super::*;

    use crate::ai_chat::loop_tests::ask_user::tests::recording_model;
    use ai_harness::{HostToolCall, HostToolOutcome, HostToolSpec, HostTools};
    use ai_harness::ports::{ChatFiles, FileRow, ListedFile, Maker, PendingStore, PendingTake, StagedFile};
    use std::sync::Mutex;

    /// The cards that were put, and nothing else: no store behind it.
    #[derive(Default)]
    struct PutOnly {
        puts: Mutex<Vec<(String, u32, Option<String>)>>,
    }

    impl PendingStore for PutOnly {
        fn put(&self, operation_id: &str, owner_uid: u32, session_id: Option<&str>, _: &Value, _: i64, _: i64) -> Result<(), String> {
            self.puts.lock().unwrap().push((operation_id.to_string(), owner_uid, session_id.map(str::to_string)));
            Ok(())
        }

        fn take(&self, _: &str, _: u32, _: i64) -> Result<PendingTake, String> {
            Ok(PendingTake::Missing)
        }
    }

    /// A conversation with one file in it, kept nowhere: the lists it was
    /// asked for are kept.
    #[derive(Default)]
    struct OneFile {
        listed: Mutex<Vec<(u32, String)>>,
    }

    #[async_trait::async_trait]
    impl ChatFiles for OneFile {
        fn find(&self, _: u32, _: &str) -> Result<Option<(String, FileRow)>, String> {
            Ok(None)
        }

        fn list(&self, uid: u32, session_id: &str) -> Result<Vec<ListedFile>, String> {
            self.listed.lock().unwrap().push((uid, session_id.to_string()));
            Ok(vec![ListedFile {
                row: FileRow { id: "f1".into(), name: "memo.txt".into(), mime: "text/plain".into(), kind: "text".into(), size: 5 },
                made_by: Maker::User,
            }])
        }

        fn path_of(&self, _: &str, _: &str) -> Option<PathBuf> {
            None
        }

        fn staged(&self, _: u32, _: &str) -> Option<StagedFile> {
            None
        }

        async fn write_bytes(&self, _: &str, _: &str, _: &[u8]) -> bool {
            false
        }

        fn append(&self, _: &str, _: Option<&str>, _: &str, _: &str, _: &str, _: i64) -> Result<String, String> {
            Err("no store".into())
        }
    }

    /// The server's own handles with the conversation's store and the pools
    /// taken out of the loop's way, and one chat row: `base`.
    fn state_on(base: &str, pending: Arc<PutOnly>, files: Arc<OneFile>) -> ServerChat {
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "row"}]).to_string(),
        ));
        state.app.settings.save(&config).unwrap();
        state.with_core(ChatContext { pending, chat_files: files, ..state.core().clone() })
    }

    fn input<'a>(models: &'a TurnModels, approval: &'a ApprovalPolicy, previous: Vec<Prior>, message: &str) -> TurnInput<'a> {
        TurnInput {
            uid: 1000,
            language: Default::default(),
            models,
            approval,
            hosts: HostToolSet::default(),
            conversation: None,
            selected_parent_path: "/",
            selected_note: None,
            user_message: message.to_string(),
            followup: None,
            previous,
            window: None,
            instructions: None,
            files_note: None,
            has_read: false,
            note: RequestNote::default(),
        }
    }

    async fn events_of(rx: &mut mpsc::Receiver<Value>) -> Vec<Value> {
        let mut events = Vec::new();
        while let Ok(event) = rx.try_recv() {
            events.push(event);
        }
        events
    }

    fn roles(messages: &[Value]) -> Vec<&str> {
        messages.iter().filter_map(|message| message["role"].as_str()).collect()
    }

    /// An app with one tool that reads.
    struct Notes;

    #[async_trait::async_trait]
    impl HostTools for Notes {
        fn id(&self) -> &str {
            "notes"
        }

        fn tools(&self) -> Vec<HostToolSpec> {
            vec![HostToolSpec { reads: true, ..HostToolSpec::new("find_note", "メモを探します。", json!({"type": "object"})) }]
        }

        async fn call(&self, _: HostToolCall) -> HostToolOutcome {
            HostToolOutcome::Done { content: "メモ: 買い物リスト".into(), summary: None, sources: Vec::new(), images: Vec::new(), data: None }
        }
    }

    fn call_of(id: &str, name: &str, arguments: Value) -> Value {
        json!({"tool_calls": [{"index": 0, "id": id, "function": {"name": name, "arguments": arguments.to_string()}}]})
    }

    /// The loop answers from the turns it is given, and keeps nothing of the
    /// conversation: no conversation exists in the store when it is done, and
    /// the closing events are left to the caller.
    #[tokio::test]
    async fn the_loop_answers_from_the_turns_it_is_given_and_writes_nothing() {
        let (base, seen) = recording_model(vec![json!({"content": "はい"})]).await;
        let state = state_on(&base, Default::default(), Default::default());
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let previous = vec![Prior { role: "user", content: "前の質問".into() }, Prior { role: "assistant", content: "前の答え".into() }];
        let (tx, mut rx) = mpsc::channel(256);

        let outcome = run_turn(&state, input(&models, &approval, previous, "次の質問"), &tx).await;

        assert_eq!((outcome.end, outcome.final_reply.as_str()), (TurnEnd::Answered, "はい"));
        let sent = seen.lock().unwrap()[0]["messages"].clone();
        let texts: Vec<&str> = sent.as_array().unwrap().iter().filter_map(|message| message["content"].as_str()).collect();
        assert!(texts.contains(&"前の質問") && texts.contains(&"前の答え"), "{texts:?}");
        assert_eq!(texts.last(), Some(&"次の質問"));
        assert_eq!(
            outcome.transcript_append,
            vec![json!({"role": "user", "content": "次の質問"}), json!({"role": "assistant", "content": "はい"})],
            "what the turn adds: the user's message and the answer"
        );
        let events = events_of(&mut rx).await;
        assert!(events.iter().any(|event| event["type"] == "draft_token" || event["type"] == "token"), "the answer streams");
        assert!(events.iter().all(|event| event["type"] != "done" && event["type"] != "metadata"), "the caller closes the stream");
        assert!(state.app.ai_chat_store.list_sessions(1000, 10, 0).unwrap().is_empty(), "the loop wrote no conversation");
    }

    /// What a tool turn adds holds the model's call, the tool's result and the
    /// answer, in the order the model read them (§7 of the plan: the caller
    /// keeps them for the next turn).
    #[tokio::test]
    async fn a_tool_turn_adds_the_call_the_result_and_the_answer() {
        let (base, _) = recording_model(vec![call_of("c1", "find_note", json!({})), json!({"content": "買い物リストでした"})]).await;
        let state = state_on(&base, Default::default(), Default::default());
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, _rx) = mpsc::channel(256);
        let mut given = input(&models, &approval, Vec::new(), "メモを探して");
        given.hosts = HostToolSet::new(vec![Arc::new(Notes)]).unwrap();

        let outcome = run_turn(&state, given, &tx).await;

        assert_eq!(outcome.end, TurnEnd::Answered);
        assert_eq!(roles(&outcome.transcript_append), ["user", "assistant", "tool", "assistant"]);
        assert_eq!(outcome.transcript_append[1]["tool_calls"][0]["function"]["name"], "find_note");
        assert!(outcome.transcript_append[2]["content"].as_str().unwrap().contains("メモ: 買い物リスト"));
        assert_eq!(outcome.transcript_append[3]["content"], "買い物リストでした");
        assert!(outcome.ctx.has_read, "a read tool's result is a read");
    }

    /// A card that stops the turn is put through the card store the loop is
    /// given, tied to the conversation the loop is told, and the turn ends
    /// waiting for the click.
    #[tokio::test]
    async fn a_card_goes_through_the_pending_store_the_loop_is_given() {
        let question = json!({"questions": [{"question": "どの形式にしますか？", "header": "形式", "options": ["mp4", "webm"]}]});
        let (base, seen) = recording_model(vec![call_of("c1", crate::ai_chat::ASK_USER_TOOL, question)]).await;
        let pending = Arc::new(PutOnly::default());
        let state = state_on(&base, pending.clone(), Default::default());
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, mut rx) = mpsc::channel(256);
        let conversation = TurnRecord { session_id: "s1".into(), assistant_message_id: "m1".into() };
        let mut given = input(&models, &approval, Vec::new(), "動画を変換して");
        given.conversation = Some(&conversation);

        let outcome = run_turn(&state, given, &tx).await;

        assert_eq!(outcome.end, TurnEnd::WaitingApproval);
        assert_eq!(seen.lock().unwrap().len(), 1, "the turn stopped at the card");
        let events = events_of(&mut rx).await;
        let card = events.iter().find_map(|event| event.get("pending_operation").filter(|card| !card.is_null())).expect("the card on the stream");
        let id = field_str(card, "operation_id").unwrap();
        assert_eq!(*pending.puts.lock().unwrap(), vec![(id.to_string(), 1000, Some("s1".to_string()))]);
        assert_eq!(outcome.ctx.pending_operations.len(), 1);
        assert!(
            matches!(state.app.ai_chat_store.take_pending_operation(id, 1000, 3600).unwrap(), crate::stores::ai_chat_store::PendingTake::Missing),
            "nothing reached the conversation's own table"
        );
    }

    /// The note of the conversation's files, which the driver made of the files
    /// store, is a message of its own ahead of the user's: the loop reads no
    /// files store for it.
    #[tokio::test]
    async fn the_note_of_the_files_the_loop_is_given_reaches_the_model() {
        let (base, seen) = recording_model(vec![json!({"content": "はい"})]).await;
        let files = Arc::new(OneFile::default());
        let state = state_on(&base, Default::default(), files.clone());
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, _rx) = mpsc::channel(256);
        let conversation = TurnRecord { session_id: "s1".into(), assistant_message_id: "m1".into() };
        let mut given = input(&models, &approval, Vec::new(), "続きです");
        given.conversation = Some(&conversation);
        given.files_note = Some("この会話のファイル: chat:f1 memo.txt".to_string());

        run_turn(&state, given, &tx).await;

        assert!(files.listed.lock().unwrap().is_empty(), "the loop lists no files itself");
        let sent = seen.lock().unwrap()[0]["messages"].to_string();
        assert!(sent.contains("chat:f1") && sent.contains("memo.txt"), "{sent}");
    }

    /// A model that cannot be asked fails the turn: the error is the answer,
    /// and nothing of it is closed (the caller says `done`).
    #[tokio::test]
    async fn a_model_that_cannot_be_asked_fails_the_turn() {
        let state = state_on("http://127.0.0.1:9/v1", Default::default(), Default::default());
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let approval = ApprovalPolicy::default();
        let (tx, mut rx) = mpsc::channel(256);

        let outcome = run_turn(&state, input(&models, &approval, Vec::new(), "こんにちは"), &tx).await;

        assert_eq!(outcome.end, TurnEnd::Failed);
        assert!(outcome.final_reply.starts_with("(エラー:"), "{}", outcome.final_reply);
        let events = events_of(&mut rx).await;
        assert!(events.iter().any(|event| event["type"] == "token" && event["content"] == outcome.final_reply.as_str()));
        assert!(events.iter().all(|event| event["type"] != "done"));
    }

    fn entry(role: &'static str, text: &str) -> Prior {
        Prior { role, content: text.to_string() }
    }

    #[test]
    fn the_history_keeps_the_newest_turns_that_fit_and_starts_on_a_question() {
        let entries = vec![
            entry("user", &"あ".repeat(100)),      // 100 tokens
            entry("assistant", &"い".repeat(100)), // 100
            entry("user", &"う".repeat(100)),      // 100
            entry("assistant", &"え".repeat(100)), // 100
        ];
        // Room for three: the oldest question goes, and the answer to it
        // would open the history, so it goes too.
        let kept = fit_history(entries.clone(), Some(320));
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0].role, "user");
        assert!(kept[0].content.starts_with('う'));
        // Unknown window: everything that was read.
        assert_eq!(fit_history(entries.clone(), None).len(), 4);
        // No room at all.
        assert!(fit_history(entries, Some(10)).is_empty());
    }

    #[test]
    fn the_budget_is_half_the_window_less_the_fixed_part() {
        assert_eq!(history_budget(Some(32_768), 7_541), Some(16_384 - 7_541));
        assert_eq!(history_budget(Some(8_192), 7_541), Some(0));
        assert_eq!(history_budget(None, 100), None);
        assert_eq!(history_budget(Some(0), 100), None);
        // Japanese is three bytes a character: about a token each.
        assert_eq!(estimate_tokens("こんにちは"), 5);
        assert_eq!(estimate_tokens("hello world!"), 4);
    }
}
