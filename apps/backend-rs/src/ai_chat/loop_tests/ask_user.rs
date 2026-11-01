//! The tests of `ai_harness::ask_user`, which need the server around them.

#![allow(unused_imports)]
use crate::ai_chat::*;


#[cfg(test)]
pub mod tests {
    use super::*;

    #[test]
    fn a_small_models_shapes_are_taken_and_other_is_dropped() {
        let questions = parse_questions(&json!({
            "question": " どの形式にしますか？ ",
            "options": ["mp4", {"label": "webm", "description": "小さい"}, "mp4", "その他", ""],
            "multiSelect": true,
        }))
        .unwrap();
        assert_eq!(questions.len(), 1);
        assert_eq!(questions[0].question, "どの形式にしますか？");
        assert_eq!(questions[0].options.iter().map(|option| option.label.as_str()).collect::<Vec<_>>(), ["mp4", "webm"]);
        assert_eq!(questions[0].options[1].description, "小さい");
        assert!(questions[0].multi_select);

        let one = parse_questions(&json!({"questions": [{"question": "保存先は？", "options": ["/a"], "multi_select": true}]})).unwrap();
        assert!(!one[0].multi_select, "one option is not a choice of several");
        let others = parse_questions(&json!({"question": "形式は？", "options": ["MP4", "その他（指定してください）", "Other (please specify)", "その他の形式"]})).unwrap();
        assert_eq!(others[0].options.iter().map(|option| option.label.as_str()).collect::<Vec<_>>(), ["MP4", "その他の形式"]);
        assert!(parse_questions(&json!({})).is_err());
        assert!(parse_questions(&json!({"questions": []})).is_err());
        assert!(parse_questions(&json!({"questions": [{"question": ""}]})).is_err());
        let four = json!({"questions": [{"question": "a"}, {"question": "b"}, {"question": "c"}, {"question": "d"}]});
        assert!(parse_questions(&four).is_err());
        let seven = json!({"questions": [{"question": "a", "options": ["1", "2", "3", "4", "5", "6", "7"]}]});
        assert!(parse_questions(&seven).is_err());
    }

    #[test]
    fn answers_keep_only_what_was_offered() {
        let questions = parse_questions(&json!({"questions": [
            {"question": "形式は？", "header": "形式", "options": ["mp4", "webm"]},
            {"question": "どれを含めますか？", "options": ["音声", "字幕", "章"], "multi_select": true},
            {"question": "ファイル名は？"},
        ]}))
        .unwrap();
        let nowhere = |_: &str, _: Option<Pick>| -> Result<String, String> { Err("no storage".into()) };
        let answers = checked_answers(
            &questions,
            &[
                QuestionAnswer { selected: vec!["webm".into(), "mp4".into(), "avi".into()], ..Default::default() },
                QuestionAnswer { selected: vec!["字幕".into(), "章".into(), "字幕".into()], text: " 英語も ".into(), ..Default::default() },
            ],
            &nowhere,
        );
        assert_eq!(answers[0], json!({"question": "形式は？", "selected": ["webm"]}), "a single choice keeps one");
        assert_eq!(answers[1], json!({"question": "どれを含めますか？", "selected": ["字幕", "章"], "text": "英語も"}));
        assert_eq!(answers[2], json!({"question": "ファイル名は？", "answered": false}));
        let note = answer_note(&questions, &answers, language::Language::Ja);
        assert_eq!(note, "[直前の質問への回答]\n1. 形式: webm\n2. 字幕 / 章 / 英語も\n3. (回答なし)");

        let long = "x".repeat(ANSWER_TEXT_CHARS + 50);
        let unknown = checked_answers(&[], &[QuestionAnswer { selected: vec!["  何でも ".into()], text: long, ..Default::default() }], &nowhere);
        assert_eq!(unknown[0]["selected"], json!(["何でも"]));
        assert_eq!(unknown[0]["text"].as_str().unwrap().chars().count(), ANSWER_TEXT_CHARS);
    }

    /// A question that asks for a place takes the path of a folder (or a
    /// file) the user can see, looked up again; anything else is the path
    /// with why it was not taken.
    #[test]
    fn a_place_is_looked_up_again_as_the_user() {
        let questions = parse_questions(&json!({"questions": [
            {"question": "保存先は？", "header": "保存先", "pick": "directory", "options": ["/a"]},
            {"question": "どのファイル？", "pick": "file"},
            {"question": "形式は？", "options": ["mp4"]},
        ]}))
        .unwrap();
        assert_eq!((questions[0].pick, questions[0].options.len()), (Some(Pick::Folder), 0), "a place has no choices");
        assert_eq!(questions[1].pick, Some(Pick::File));
        let state = crate::api::test_support::test_chat();
        let place = |path: &str, pick: Option<Pick>| place_in_storage(&state, 1000, path, pick, language::Language::Ja);
        let answers = checked_answers(
            &questions,
            &[
                QuestionAnswer { path: " / ".into(), ..Default::default() },
                QuestionAnswer { path: "/".into(), ..Default::default() },
                QuestionAnswer { selected: vec!["mp4".into()], path: "/".into(), ..Default::default() },
            ],
            &place,
        );
        assert_eq!(answers[0], json!({"question": "保存先は？", "path": "/"}));
        assert_eq!(answers[1], json!({"question": "どのファイル？", "path": "/", "path_error": "ファイルではありません"}));
        assert_eq!(answers[2], json!({"question": "形式は？", "selected": ["mp4"]}), "a choice question takes no place");
        let missing = checked_answers(&questions[..1], &[QuestionAnswer { path: "/no-such-folder".into(), ..Default::default() }], &place);
        assert_eq!(missing[0]["path_error"], "見つかりません");
        assert_eq!(answer_note(&questions, &answers, language::Language::Ja), "[直前の質問への回答]\n1. 保存先: /\n2. /\n3. mp4");
    }

    /// A chat completions server that streams its replies in order, one a
    /// request, and keeps the bodies it was sent.
    pub(in crate::ai_chat) async fn recording_model(replies: Vec<Value>) -> (String, Arc<std::sync::Mutex<Vec<Value>>>) {
        use axum::routing::post;
        let replies = Arc::new(std::sync::Mutex::new(VecDeque::from(replies)));
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let kept = seen.clone();
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move |axum::Json(body): axum::Json<Value>| {
                let replies = replies.clone();
                let kept = kept.clone();
                async move {
                    kept.lock().unwrap().push(body);
                    let delta = replies.lock().unwrap().pop_front().unwrap_or_else(|| json!({"content": "(no more)"}));
                    let body = format!("data: {}\n\ndata: [DONE]\n\n", json!({"choices": [{"delta": delta}]}));
                    axum::response::Response::builder().header("Content-Type", "text/event-stream").body(axum::body::Body::from(body)).unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (format!("http://{address}/v1"), seen)
    }

    fn asks(id: &str, arguments: Value) -> Value {
        json!({"tool_calls": [{"index": 0, "id": id, "function": {"name": ASK_USER_TOOL, "arguments": arguments.to_string()}}]})
    }

    async fn run_turn(state: &ServerChat, request: ChatRequest) -> Vec<Value> {
        let (tx, mut rx) = mpsc::channel(256);
        let models = TurnModels::resolve(state, Some("row")).unwrap();
        crate::ai_chat::loop_tests::driver::run_chat_request(state.clone(), 1000, request, models, None, tx).await;
        let mut events = Vec::new();
        while let Ok(event) = rx.try_recv() {
            events.push(event);
        }
        events
    }

    /// chat-ask-user-2026-10-29.md: a question stops the turn even in full
    /// access, and its card waits in the record; the answer comes back as
    /// the call's result, starts the user message the later turns read, and
    /// settles the card. Asked again, the same question is refused.
    #[tokio::test]
    async fn a_question_waits_for_the_answer_and_the_answer_reaches_the_model() {
        let question = json!({"questions": [{"question": "どの形式にしますか？", "header": "形式", "options": ["mp4", "webm"]}]});
        let (base, seen) = recording_model(vec![
            asks("c1", question.clone()),
            asks("c2", question.clone()),
            json!({"content": "webm にします"}),
        ])
        .await;
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(rag_core::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "row"}]).to_string(),
        ));
        state.app.settings.save(&config).unwrap();
        let session = state.app.ai_chat_store.create_session(1000, None, None).unwrap();

        let events = run_turn(
            &state,
            ChatRequest {
                text: "動画を変換して".into(),
                session_id: Some(session.id.clone()),
                permission_mode: Some("full".into()),
                model_id: Some("row".into()),
                ..Default::default()
            },
        )
        .await;
        let card = events
            .iter()
            .find_map(|event| event.get("pending_operation").filter(|pending| is_question(pending)))
            .expect("the question's card")
            .clone();
        assert!(events.iter().all(|event| event.get("auto_approved").is_none()), "full access does not answer for the user");
        let operation_id = field_str(&card, "operation_id").unwrap().to_string();
        assert_eq!(seen.lock().unwrap().len(), 1, "the turn stopped at the question");

        let mut followup = ChatRequest {
            text: "続けてください。".into(),
            session_id: Some(session.id.clone()),
            hidden_user_message: true,
            model_id: Some("row".into()),
            operation_followup: Some(OperationFollowUpRequest {
                operation_id: operation_id.clone(),
                outcome: "answered".into(),
                answers: vec![QuestionAnswer { selected: vec!["webm".into(), "avi".into()], ..Default::default() }],
            }),
            ..Default::default()
        };
        let events = run_turn(&state, followup.clone()).await;
        let sent = seen.lock().unwrap()[1]["messages"].clone();
        let messages = sent.as_array().unwrap();
        let call = messages.iter().find(|message| message.get("tool_calls").is_some()).expect("the call");
        assert_eq!(call["tool_calls"][0]["function"]["name"], ASK_USER_TOOL);
        let result = messages.iter().find(|message| message["role"] == "tool").expect("the result");
        let answers: Value = serde_json::from_str(result["content"].as_str().unwrap()).unwrap();
        assert_eq!(answers, json!({"answers": [{"question": "どの形式にしますか？", "selected": ["webm"]}]}));
        let user = messages.last().unwrap();
        assert_eq!(user["role"], "user");
        assert!(user["content"].as_str().unwrap().starts_with("[直前の質問への回答]\n1. 形式: webm"), "{user}");
        let refused = events.iter().find(|event| event["type"] == "tool_error").expect("the same question again");
        assert!(refused["error"].as_str().unwrap().contains("答えています"), "{refused}");

        let stored = state.app.ai_chat_store.list_messages(&session.id).unwrap();
        let asked = stored
            .iter()
            .filter_map(|message| message.tool_trace.as_ref())
            .flat_map(|trace| trace.as_array().cloned().unwrap_or_default())
            .find(|item| item["pending_operation"]["operation_id"] == operation_id.as_str())
            .expect("the card in the record");
        assert_eq!(asked["operation_status"], "answered");
        assert_eq!(asked["question_answers"][0]["selected"], json!(["webm"]));
        let history = state.app.ai_chat_store.history_for_prompt(&session.id, i64::MAX, 50).unwrap();
        assert!(history.iter().any(|entry| entry.content.contains("1. 形式: webm")), "the answer stays for the later turns");

        // Answered once: the card is gone, and a second answer is the user's
        // words without the question.
        followup.operation_followup.as_mut().unwrap().answers = vec![QuestionAnswer { text: "やっぱり mp4".into(), ..Default::default() }];
        assert!(execute_pending_operation(&state, 1000, &card).await.is_err(), "a question is not run");
        let again = question_followup(&state, 1000, followup.operation_followup.as_ref().unwrap(), language::Language::Ja, &|path, pick| place_in_storage(&state, 1000, path, pick, language::Language::Ja)).unwrap();
        assert_eq!(again.exchange[0]["tool_calls"][0]["function"]["arguments"], json!({}));
        assert!(again.text.contains("やっぱり mp4"), "{}", again.text);
    }

    /// A question right after a retryable failure is sent back once; asked
    /// again, it is the card.
    #[tokio::test]
    async fn a_question_right_after_a_retryable_failure_is_sent_back_once() {
        let question = json!({"question": "どのファイルですか？"});
        let (base, seen) = recording_model(vec![
            json!({"tool_calls": [{"index": 0, "id": "r1", "function": {"name": "read_file", "arguments": "{\"target\": \"/no-such-file.txt\"}"}}]}),
            asks("c1", question.clone()),
            asks("c2", question),
        ])
        .await;
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(rag_core::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "cloud", "model": "m", "id": "row"}]).to_string(),
        ));
        state.app.settings.save(&config).unwrap();
        let session = state.app.ai_chat_store.create_session(1000, None, None).unwrap();
        let events = run_turn(
            &state,
            ChatRequest { text: "要約して".into(), session_id: Some(session.id.clone()), model_id: Some("row".into()), ..Default::default() },
        )
        .await;
        let errors = events.iter().filter(|event| event["type"] == "tool_error").collect::<Vec<_>>();
        assert_eq!(errors.len(), 2, "{errors:?}");
        assert_eq!(errors[0]["tool"], "read_file");
        assert_eq!(errors[0]["retryable"], true);
        assert_eq!(errors[1]["tool"], ASK_USER_TOOL);
        assert!(errors[1]["error"].as_str().unwrap().contains("retryable"), "{}", errors[1]);
        assert!(events.iter().any(|event| event.get("pending_operation").is_some_and(is_question)), "the second ask is the card");
        assert_eq!(seen.lock().unwrap().len(), 3);
    }

    /// A message sent past an open question settles it as skipped and tells
    /// the model so; the follow-up of a card of another kind under the
    /// question's outcome puts the card back.
    #[test]
    fn a_message_sent_past_the_question_skips_it() {
        let state = crate::api::test_support::test_chat();
        let call = ToolCall { id: "c".into(), name: ASK_USER_TOOL.into(), arguments: json!({"question": "保存先は？"}) };
        let card = ask_user_impl(&call, 1, &ChatSessionState::default()).unwrap().pending_operation.unwrap();
        register_pending_operation(&state, &card, 1000, None);
        let skipped = OperationFollowUpRequest { operation_id: field_str(&card, "operation_id").unwrap().into(), outcome: "skipped".into(), answers: vec![] };
        let followup = question_followup(&state, 1000, &skipped, language::Language::Ja, &|path, pick| place_in_storage(&state, 1000, path, pick, language::Language::Ja)).expect("a follow-up");
        assert!(followup.answer_note.is_none() && !followup.reads);
        assert!(followup.text.contains("\"answered\":false"), "{}", followup.text);
        assert!(followup.system.contains("メッセージ"), "{}", followup.system);
        assert!(question_followup(&state, 1000, &skipped, language::Language::Ja, &|path, pick| place_in_storage(&state, 1000, path, pick, language::Language::Ja)).is_none(), "taken once; nothing more to say");

        let edit = pending_operation("delete_file", json!({}), "/a.txt".into(), "a.txt".into(), "削除".into(), "");
        register_pending_operation(&state, &edit, 1000, None);
        let wrong = OperationFollowUpRequest { operation_id: field_str(&edit, "operation_id").unwrap().into(), outcome: "answered".into(), answers: vec![] };
        assert!(question_followup(&state, 1000, &wrong, language::Language::Ja, &|path, pick| place_in_storage(&state, 1000, path, pick, language::Language::Ja)).is_none());
        assert!(take_pending_operation(&state, &wrong.operation_id, 1000).is_ok(), "the card was put back");
    }

    /// No policy answers a question, and a task's child is not given one.
    #[tokio::test]
    async fn no_policy_answers_and_no_child_asks() {
        let state = crate::api::test_support::test_chat();
        let call = ToolCall { id: "c".into(), name: ASK_USER_TOOL.into(), arguments: json!({"question": "保存先は？"}) };
        let result = ask_user_impl(&call, 1, &ChatSessionState::default()).unwrap();
        let everything = ApprovalPolicy { full_access: true, auto_kinds: [ASK_USER_TOOL.to_string()].into_iter().collect() };
        let (_, pending) = settle_pending_result(&state, 1000, &everything, None, result).await;
        assert!(pending.is_some_and(|pending| is_question(&pending)));
        for agent in ["explore", "general"] {
            assert!(!subagent_tools(&state, agent, &HostToolSet::default()).await.names().contains(&ASK_USER_TOOL.to_string()), "{agent}");
        }
    }

    #[test]
    fn the_same_question_is_not_asked_again() {
        let asked = parse_questions(&json!({"question": "形式は？", "options": ["mp4", "webm"]})).unwrap();
        let ctx = ChatSessionState { answered_questions: AnsweredQuestions::new(&asked, true), ..Default::default() };
        let call = ToolCall { id: "c".into(), name: ASK_USER_TOOL.into(), arguments: json!({"questions": [{"question": " 形式は？ "}]}) };
        let error = ask_user_impl(&call, 1, &ctx).unwrap_err();
        assert_eq!(error.kind, Failure::Repeated);
        assert!(error.contains("答えています"), "{error}");

        let other = ToolCall { arguments: json!({"questions": [{"question": "保存先は？"}]}), ..call };
        let card = ask_user_impl(&other, 1, &ctx).unwrap().pending_operation.expect("a card");
        assert!(is_question(&card));
        assert_eq!(card["arguments"]["questions"][0]["question"], "保存先は？");
        assert_eq!(card["preview"]["summary"], "保存先は？");
    }
}
