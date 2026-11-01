//! The chat's turn on AI-Router, against a stand-in that plays the router's
//! side of the turn API (`fake_turns`): the files' tools answering the router's
//! calls, the cards and their decisions, what is kept for the next turn, the
//! files in and out, the stop, and the stream taken up again.

use super::fake_turns::{FakeTurns, Step, TOKEN};
use super::router_turn::Control;
use super::*;
use crate::api::test_support::{make_inode, test_chat, test_chat_with_pool};
use crate::common::inode::Permission;
use crate::stores::ai_chat_store::MessageRole;

const BOB: u32 = 12000;

fn event(kind: &str, fields: Value) -> Step {
    let mut event = json!({"type": kind});
    event.as_object_mut().unwrap().extend(fields.as_object().cloned().unwrap_or_default());
    Step::Say(event)
}

fn started() -> Step {
    event("turn_started", json!({"turn_id": "t", "model": "gemma", "row": "gemma", "class": "interactive"}))
}

fn said(text: &str) -> Step {
    event("content", json!({"content": text, "step": 1}))
}

/// The turn's end, with what the router would hand back to be kept.
fn ended(status: &str, answer: &str, transcript: Value) -> Step {
    event(
        "turn_end",
        json!({"status": status, "answer": answer, "thinking": "", "transcript_append": transcript, "operations": [], "sources": [], "presented_files": [],
               "todos": [], "context_usage": {"prompt_tokens": 12, "completion_tokens": 3, "context_length": 8192}, "row": "gemma"}),
    )
}

/// `/bob`, which uid `BOB` owns, in a chat that asks `fake`.
async fn chat_with(fake: &FakeTurns, state: ServerChat) -> (ServerChat, String) {
    state.app.settings.save(&crate::common::settings::SettingsLayer { ai_router_url: Some(fake.url.clone()), ai_router_token: Some(TOKEN.to_string()), ..Default::default() }).unwrap();
    let mut folder = make_inode(100, ROOT_INODE, "bob", FileKind::Directory, BOB);
    folder.acl.entries.insert("*".into(), vec![Permission::Read, Permission::Execute]);
    state.app.metadata.save_inode(Arc::new(folder)).unwrap();
    state.app.metadata.link_child(ROOT_INODE, "bob", 100).unwrap();
    let session = state.app.ai_chat_store.create_session(BOB, None, None).unwrap();
    (state, session.id)
}

async fn fresh() -> (FakeTurns, ServerChat, String) {
    let fake = FakeTurns::start().await;
    let (state, session) = chat_with(&fake, test_chat()).await;
    (fake, state, session)
}

fn request(session: &str, text: &str) -> ChatRequest {
    ChatRequest { text: text.to_string(), session_id: Some(session.to_string()), model_id: Some("gemma".to_string()), ..Default::default() }
}

/// One turn, run to its end, with what the screen was sent.
async fn run_turn(state: &ServerChat, request: ChatRequest) -> Vec<Value> {
    let (tx, mut rx) = mpsc::channel(512);
    let control = Control { stop: tokio_util::sync::CancellationToken::new(), alive: None };
    super::router_turn::run(state.clone(), BOB, request, None, tx, control).await;
    let mut events = Vec::new();
    while let Ok(event) = rx.try_recv() {
        // What the screen is sent is the loop's events (`ai_harness::wire`), so
        // the TypeScript made from them is what it reads.
        match event["type"].as_str() {
            Some("tool_result" | "tool_error") => assert!(event["tool"].is_string() && event["call_id"].is_string(), "{event}"),
            kind => {
                serde_json::from_value::<LoopEvent>(event.clone()).unwrap_or_else(|error| panic!("{kind:?} is not a LoopEvent ({error}): {event}"));
            }
        }
        events.push(event);
    }
    events
}

fn types(events: &[Value]) -> Vec<&str> {
    events.iter().filter_map(|event| event["type"].as_str()).collect()
}

/// The turn is asked of the router under a token made for the conversation,
/// the screen is sent the events it reads and the closing ones the router does
/// not make, the rows hold the answer and what the router handed back, and the
/// next turn is given that, as it came.
#[tokio::test]
async fn a_turn_is_asked_of_the_router_and_what_it_hands_back_is_kept() {
    let (fake, state, session) = fresh().await;
    let kept = json!([{"role": "user", "content": "ユーザー依頼:\nこんにちは"}, {"role": "assistant", "content": "はい", "wire_blocks": [{"type": "thinking", "signature": "sig"}]}]);
    fake.plan(vec![started(), said("は"), said("い"), ended("done", "はい", kept.clone())]);

    let events = run_turn(&state, request(&session, "こんにちは")).await;

    let kinds = types(&events);
    assert_eq!(kinds.first(), Some(&"session"), "the rows are opened before the first token: {kinds:?}");
    assert_eq!(&kinds[kinds.len() - 2..], ["metadata", "done"], "{kinds:?}");
    assert_eq!(kinds.iter().filter(|kind| **kind == "draft_token").count(), 2);
    assert_eq!(events[0]["row_id"], "gemma", "the row the router said answered");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!(rows.iter().map(|row| row.role).collect::<Vec<_>>(), [MessageRole::User, MessageRole::Assistant]);
    assert_eq!((rows[1].content.as_str(), rows[1].status), ("はい", MessageStatus::Complete));
    assert_eq!(rows[1].row_id.as_deref(), Some("gemma"));

    let asked = fake.started();
    assert_eq!(asked[0].0, "turns");
    let body = &asked[0].1;
    assert_eq!(body["model"], "gemma");
    assert_eq!(body["input"]["text"], "こんにちは", "the router labels the user's words: a message of nothing else is not labelled twice");
    assert!(body["tools"].as_array().unwrap().iter().any(|tool| tool["name"] == "read_file"), "the files' tools are ours to run");
    assert!(body["app_prompt"]["identity"].as_str().unwrap().contains("RAG"), "the app says what it is, in the rules");
    assert!(body["app_prompt"]["rules"].as_array().unwrap().iter().any(|rule| rule.as_str().unwrap().contains("read_file")), "and how its tools are used");
    assert_eq!(body["instructions"], "", "what the user wrote of their own is all that is in `instructions`");
    assert_eq!(body["approval_mode"], "ask");
    assert!(body.get("end_user").is_none(), "a short token holds the end user");
    {
        let script = fake.script.lock();
        assert_eq!(script.end_users, [BOB.to_string()], "one user, one end user");
        assert_eq!(script.tokens[0], format!("Bearer airs_{BOB}"));
    }

    // The next turn is given what the router handed back, whole.
    fake.plan(vec![started(), ended("done", "二つ目", json!([{"role": "user", "content": "続き"}, {"role": "assistant", "content": "二つ目"}]))]);
    run_turn(&state, request(&session, "続けて")).await;
    assert_eq!(fake.started()[1].1["messages"], kept, "the calls and the thinking's signatures are sent back as they were");
}

/// A router that will not make the user's short token is not asked for the
/// turn at all: this server's own token does not hold a user's files and cards,
/// and may use more than a user's turn needs. The user is told the router's
/// code, and nothing is started or sent in the app's name
/// (ai-router-finishing-2026-11-01.md).
#[tokio::test]
async fn a_router_that_will_not_make_the_short_token_is_not_asked_for_the_turn() {
    for (status, code, said_of) in [
        (403, Some("session_token_not_allowed"), "session_token_not_allowed"),
        (429, Some("too_many_session_tokens"), "too_many_session_tokens"),
        (400, Some("invalid_end_user"), "invalid_end_user"),
        // A router with no such call answers with no code of its own.
        (404, None, "session_token_unavailable"),
    ] {
        let (fake, state, session) = fresh().await;
        fake.script.lock().session_token_refusal = Some((status, code));
        fake.plan(vec![started(), ended("done", "はい", json!([]))]);

        let events = run_turn(&state, request(&session, "こんにちは")).await;

        let words: String = events.iter().filter_map(|event| event["content"].as_str()).collect();
        assert!(words.contains("エラー") && words.contains(said_of), "{status}: the user is told the code: {words}");
        assert_eq!(types(&events).last(), Some(&"done"));
        let script = fake.script.lock();
        assert!(script.started.is_empty(), "{status}: no turn is started under the app's token: {:?}", script.started);
        assert!(script.tokens.is_empty() && script.uploads.is_empty(), "{status}: nothing is sent in the app's name");
        assert!(script.turns.len() == 1, "{status}: the planned turn is left unplayed");
    }
}

/// The same for what is asked of the router outside a turn in the user's name:
/// the picture's description and the voice's transcription.
#[tokio::test]
async fn the_short_token_is_the_only_way_to_the_user_scoped_calls_too() {
    let (fake, state, _session) = fresh().await;
    let capabilities: ai_router_client::Capabilities = serde_json::from_value(super::fake_turns::capabilities()).unwrap();
    state.liveness.set_router(crate::services::ai_router::RouterState::answered(&fake.url, capabilities));
    fake.script.lock().session_token_refusal = Some((403, Some("session_token_not_allowed")));
    let error = super::router_vision::describe(&state, BOB, b"png", "image/png", "what", Some("gemma")).await.unwrap_err();
    assert!(error.contains("session_token_not_allowed"), "{error}");
    assert!(fake.script.lock().chats.is_empty(), "the description is not asked of the router under the app's token");
}

/// A turn that kept nothing (its stream was lost) is read from the rows' text,
/// and a row that holds the router's record is read from that.
#[tokio::test]
async fn a_conversation_is_given_from_the_record_or_from_the_text() {
    let (_fake, state, session) = fresh().await;
    let store = &state.app.ai_chat_store;
    let (_, _) = store.append_message(&session, BOB, MessageRole::User, "一つ目", None, MessageStatus::Complete, false).unwrap();
    let (lost, _) = store.append_message(&session, BOB, MessageRole::Assistant, "答え一", None, MessageStatus::Complete, false).unwrap();
    store.append_message(&session, BOB, MessageRole::User, "二つ目", Some("添付つきの二つ目"), MessageStatus::Complete, false).unwrap();
    let (written, _) = store.append_message(&session, BOB, MessageRole::Assistant, "答え二", None, MessageStatus::Complete, false).unwrap();
    store.append_transcript(&written, &[json!({"role": "user", "content": "二つ目"}), json!({"role": "assistant", "content": ""}), json!({"role": "assistant", "content": "", "tool_calls": [{"id": "c"}]}), json!({"role": "tool", "tool_call_id": "c", "content": "読んだ"}), json!({"role": "assistant", "content": "答え二"})]).unwrap();
    // A continuation after a card adds to the row's record.
    store.append_transcript(&written, &[json!({"role": "user", "content": "続けて"})]).unwrap();
    let _ = lost;

    let messages = store.transcript_for_prompt(&session, i64::MAX, 40).unwrap();
    let roles: Vec<&str> = messages.iter().map(|message| message["role"].as_str().unwrap()).collect();
    assert_eq!(roles, ["user", "assistant", "user", "assistant", "tool", "assistant", "user"], "the empty message the router left of a card's call is not given");
    assert_eq!(messages[0]["content"], "一つ目");
    assert_eq!(messages[2]["content"], "二つ目", "the record's own user message, not the row's");
}

/// The router asks for a tool of ours over the stream, and is answered by a
/// POST: the files' tools run here, as they always did.
#[tokio::test]
async fn the_files_tools_answer_the_router_over_http() {
    let (fake, state, session) = fresh().await;
    fake.plan(vec![
        started(),
        event("tool_start", json!({"tool": "list_files", "label": "一覧", "detail": "/", "call_id": "c1", "step": 1})),
        Step::Call(json!({"type": "host_tool_call", "call_id": "c1", "name": "list_files", "arguments": {"target": "/"}, "phase": "execute"})),
        event("tool_end", json!({"ok": true, "tool": "list_files", "call_id": "c1", "step": 1, "content": "読み取りました"})),
        said("あります"),
        ended("done", "あります", json!([])),
    ]);

    let events = run_turn(&state, request(&session, "一覧を")).await;

    let answer = fake.answer_of("c1").expect("the router was answered");
    assert_eq!(answer["status"], "done", "{answer}");
    assert!(answer["content"].as_str().unwrap().contains("bob"), "the listing of the root: {answer}");
    let kinds = types(&events);
    assert!(kinds.windows(2).any(|pair| pair == ["tool_start", "tool_result"]), "the screen gets the call and its result: {kinds:?}");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    let trace = rows[1].tool_trace.as_ref().unwrap().as_array().unwrap();
    assert_eq!(trace.iter().map(|item| item["type"].as_str().unwrap()).collect::<Vec<_>>(), ["tool_start", "tool_result"], "a reload draws the calls again");
}

/// A tool that changes something stops for a card: the card is shown as the
/// screen has always been given it, the click runs it here, and the decision
/// the follow-up carries gets the same run for the router's `Execute`, not a
/// second one.
#[tokio::test]
async fn a_card_of_the_files_runs_on_the_click_and_the_decision_does_not_run_it_again() {
    let (fake, state, session) = fresh().await;
    let arguments = json!({"target": "/bob/new"});
    fake.plan(vec![
        started(),
        event("tool_start", json!({"tool": "create_directory", "label": "フォルダ", "detail": "/bob/new", "call_id": "c1", "step": 1})),
        Step::Call(json!({"type": "host_tool_call", "call_id": "c1", "name": "create_directory", "arguments": arguments, "phase": "preview"})),
        Step::CardOf { call_id: "c1".into(), operation_id: "op1".into() },
        ended("waiting_approval", "作ります", json!([{"role": "user", "content": "作って"}, {"role": "assistant", "content": "作ります"}])),
    ]);

    let events = run_turn(&state, request(&session, "フォルダを作って")).await;

    let card = events.iter().find_map(|event| event.get("pending_operation")).expect("the card is on the result of its call");
    assert_eq!((card["operation_id"].as_str(), card["kind"].as_str()), (Some("op1"), Some("create_directory")), "the operation the screen has always been given");
    assert_eq!(card["approval_key"], "host:app:create_directory");
    assert!(card.get("host_call").is_none(), "what runs on the click is ours to keep");
    assert_eq!(state.app.ai_chat_store.list_messages(&session).unwrap()[1].status, MessageStatus::Complete);
    assert!(lookup_path(&state, "/bob/new", BOB).is_err(), "nothing is made before the click");

    // The click.
    let click = ExecuteOperationRequest { operation: json!({"operation_id": "op1"}) };
    let result = run_operation(state.clone(), BOB, click, None).await.expect("it ran");
    assert_eq!(result["status"], "executed", "{result}");
    assert!(lookup_path(&state, "/bob/new", BOB).is_ok(), "the folder is made by the click");
    // What the click did is kept for the router's `Execute`, which is told it.
    let reference = fake.answer_of("c1").unwrap()["operation_ref"].as_str().unwrap().to_string();
    let ran = super::router_cards::take_ran(&state, BOB, &reference).expect("the run is kept");
    assert!(matches!(&ran, ai_harness::HostToolOutcome::Done { .. }), "{ran:?}");
    super::router_cards::keep_ran(&state, BOB, Some(&session), &reference, &ran);

    // The follow-up: the router asks for the same run, and is told what it did.
    fake.plan(vec![
        started(),
        event("operation_done", json!({"operation_id": "op1", "status": "executed"})),
        Step::CallRef(json!({"type": "host_tool_call", "call_id": "c1", "name": "create_directory", "arguments": arguments, "phase": "execute"}), "c1".into()),
        event("tool_end", json!({"ok": true, "tool": "create_directory", "call_id": "c1", "step": 1, "content": "作りました"})),
        said("作りました"),
        ended("done", "作りました", json!([{"role": "user", "content": "続けて"}, {"role": "assistant", "content": "作りました"}])),
    ]);
    let mut follow = request(&session, "操作の結果を踏まえて続けてください");
    follow.hidden_user_message = true;
    follow.operation_followup = Some(OperationFollowUpRequest { operation_id: "op1".into(), outcome: "approved".into(), answers: Vec::new() });
    run_turn(&state, follow).await;

    let asked = fake.started();
    assert_eq!(asked[1].0, "decisions/turn_1", "the decision goes to the turn the card was made in");
    assert_eq!(asked[1].1["decision"]["operation_id"], "op1");
    assert_eq!(asked[1].1["decision"]["outcome"], "approved");
    assert_eq!(asked[1].1["messages"], json!([{"role": "user", "content": "作って"}, {"role": "assistant", "content": "作ります"}]), "the turn that stopped is given as it was kept");
    let answers: Vec<Value> = fake.script.lock().answers.iter().filter(|(id, _)| id == "c1").map(|(_, answer)| answer.clone()).collect();
    assert_eq!(answers.len(), 2, "the preview and the execute");
    assert_eq!(answers[1]["status"], "done", "{}", answers[1]);
    assert_eq!(answers[1], serde_json::to_value(&ran).unwrap(), "the router is told what the click did, not a second run's");
    assert!(super::router_cards::take_ran(&state, BOB, &reference).is_none(), "and it is told once");
    // The row the continuation adds to is the one that asked, and what it kept goes after.
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!(rows.iter().filter(|row| row.role == MessageRole::Assistant).count(), 1);
    let record = state.app.ai_chat_store.transcript_for_prompt(&session, i64::MAX, 40).unwrap();
    assert_eq!(record.len(), 4, "both turns' record, in order: {record:?}");
}

/// A card the user turns down is not run, and the router is told.
#[tokio::test]
async fn a_rejected_card_is_sent_as_a_decision_and_run_by_no_one() {
    let (fake, state, session) = fresh().await;
    fake.plan(vec![
        started(),
        Step::Call(json!({"type": "host_tool_call", "call_id": "c1", "name": "create_directory", "arguments": {"target": "/bob/no"}, "phase": "preview"})),
        Step::CardOf { call_id: "c1".into(), operation_id: "op9".into() },
        ended("waiting_approval", "", json!([])),
    ]);
    run_turn(&state, request(&session, "作って")).await;
    fake.plan(vec![started(), ended("done", "やめました", json!([]))]);
    let mut follow = request(&session, "続けて");
    follow.hidden_user_message = true;
    follow.operation_followup = Some(OperationFollowUpRequest { operation_id: "op9".into(), outcome: "rejected".into(), answers: Vec::new() });
    run_turn(&state, follow).await;

    assert_eq!(fake.started()[1].1["decision"]["outcome"], "rejected");
    assert!(lookup_path(&state, "/bob/no", BOB).is_err());
}

/// A card of the router's own tools (a web search) waits for the decision to
/// reach the router: the click only says yes.
#[tokio::test]
async fn a_card_of_the_routers_own_tools_runs_when_the_decision_reaches_it() {
    let (fake, state, session) = fresh().await;
    fake.plan(vec![
        started(),
        event("tool_end", json!({"ok": true, "tool": "web_search", "call_id": "w1", "step": 1, "content": "確認待ちです"})),
        event("approval_required", json!({"operation_id": "ws1", "kind": "web_search", "approval_key": "web_search", "card": {"title": "Web 検索", "summary": "検索します", "kind": "web_search", "preview": {"format": "json", "body": "{\"query\":\"q\"}"}}})),
        ended("waiting_approval", "", json!([])),
    ]);
    let events = run_turn(&state, request(&session, "調べて")).await;
    let card = events.iter().find_map(|event| event.get("pending_operation")).unwrap();
    assert_eq!((card["kind"].as_str(), card["preview"]["summary"].as_str()), (Some("web_search"), Some("検索します")));

    let click = run_operation(state.clone(), BOB, ExecuteOperationRequest { operation: json!({"operation_id": "ws1"}) }, None).await.unwrap();
    assert_eq!(click["deferred"], true, "nothing runs here");
    assert!(fake.started().len() == 1, "and the router has not been asked yet");

    fake.plan(vec![started(), ended("done", "調べました", json!([]))]);
    let mut follow = request(&session, "続けて");
    follow.hidden_user_message = true;
    follow.operation_followup = Some(OperationFollowUpRequest { operation_id: "ws1".into(), outcome: "approved".into(), answers: Vec::new() });
    run_turn(&state, follow).await;
    assert_eq!(fake.started()[1].1["decision"]["operation_id"], "ws1");
}

/// A question is a card of its own kind, and its answers are checked against
/// the question that was kept before they are sent.
#[tokio::test]
async fn a_question_is_answered_by_a_decision_with_its_answers_checked() {
    let (fake, state, session) = fresh().await;
    fake.plan(vec![
        started(),
        event("tool_end", json!({"ok": true, "tool": "ask_user", "call_id": "q", "step": 1, "content": ""})),
        event("ask_user", json!({"operation_id": "q1", "questions": [{"question": "どこへ?", "pick": "folder"}], "card": {"title": "質問", "summary": "どこへ?"}})),
        ended("waiting_answer", "", json!([])),
    ]);
    let events = run_turn(&state, request(&session, "保存して")).await;
    let card = events.iter().find_map(|event| event.get("pending_operation")).unwrap();
    assert_eq!(card["kind"], "ask_user");
    assert_eq!(card["arguments"]["questions"][0]["pick"], "folder");

    // A place that is not a folder is refused before anything is sent.
    let mut wrong = request(&session, "続けて");
    wrong.hidden_user_message = true;
    wrong.operation_followup = Some(OperationFollowUpRequest {
        operation_id: "q1".into(),
        outcome: "answered".into(),
        answers: vec![QuestionAnswer { selected: Vec::new(), text: String::new(), path: "/nowhere".into() }],
    });
    let refused = run_turn(&state, wrong).await;
    assert!(refused[0]["content"].as_str().unwrap().contains("エラー"), "{refused:?}");
    assert_eq!(fake.started().len(), 1, "the router was not asked");

    // A folder is taken, and the card was kept for the answer.
    fake.plan(vec![started(), ended("done", "保存しました", json!([]))]);
    let mut right = request(&session, "続けて");
    right.hidden_user_message = true;
    right.operation_followup = Some(OperationFollowUpRequest {
        operation_id: "q1".into(),
        outcome: "answered".into(),
        answers: vec![QuestionAnswer { selected: Vec::new(), text: String::new(), path: "/bob".into() }],
    });
    run_turn(&state, right).await;
    let asked = fake.started();
    assert_eq!(asked[1].1["decision"]["outcome"], "answered");
    assert_eq!(asked[1].1["decision"]["answers"][0]["path"], "/bob");
}

/// The stop reaches the router, the turn ends with what it had said, and the
/// conversation keeps it as stopped.
#[tokio::test]
async fn the_stop_is_sent_to_the_router_and_the_turn_keeps_what_was_said() {
    let (fake, state, session) = fresh().await;
    fake.plan(vec![started(), said("途中"), Step::UntilStopped, ended("stopped", "途中", json!([{"role": "user", "content": "長い話"}]))]);
    let (tx, mut rx) = mpsc::channel(512);
    let stop = tokio_util::sync::CancellationToken::new();
    let control = Control { stop: stop.clone(), alive: None };
    let turn = tokio::spawn(super::router_turn::run(state.clone(), BOB, request(&session, "長い話"), None, tx, control));
    loop {
        let event = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("a draft came").expect("the stream is open");
        if event["type"] == "draft_token" {
            break;
        }
    }
    stop.cancel();
    tokio::time::timeout(Duration::from_secs(10), turn).await.expect("the turn ended soon after the stop").unwrap();

    assert_eq!(fake.script.lock().stops, 1);
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!((rows[1].content.as_str(), rows[1].status), ("途中", MessageStatus::Stopped));
}

/// The connection to the router breaks while the turn runs: the stream is
/// taken up again from the event after the last read, and the turn ends whole.
#[tokio::test]
async fn a_broken_stream_is_taken_up_again_from_where_it_was() {
    let (fake, state, session) = fresh().await;
    // The stream the turn was started on is cut after two events; the router
    // goes on and the rest is in its log.
    fake.plan(vec![started(), said("あ"), Step::Cut, said("い"), ended("done", "あい", json!([]))]);
    let events = run_turn(&state, request(&session, "続き")).await;
    assert_eq!(fake.script.lock().follows, [2], "from the event after the last one read");
    let texts: Vec<&str> = events.iter().filter(|event| event["type"] == "draft_token").filter_map(|event| event["content"].as_str()).collect();
    assert_eq!(texts, ["あ", "い"]);
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!((rows[1].content.as_str(), rows[1].status), ("あい", MessageStatus::Complete));
}

/// A recording the message carries goes to the router's store, under the id the
/// router gives it, which is the id it has in the conversation: the tools of
/// both sides name it the same.
#[tokio::test]
async fn a_recording_goes_to_the_router_and_is_found_by_its_id() {
    let fake = FakeTurns::start().await;
    let (state, pool) = test_chat_with_pool();
    let (state, session) = chat_with(&fake, state).await;
    let upload = {
        use axum::extract::FromRequest;
        let mut body = b"--b\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.mp3\"\r\nContent-Type: audio/mpeg\r\n\r\n".to_vec();
        body.extend(std::iter::repeat_n(0u8, 2048));
        body.extend_from_slice(b"\r\n--b--\r\n");
        let http = axum::http::Request::post("/").header("content-type", "multipart/form-data; boundary=b").body(axum::body::Body::from(body)).unwrap();
        let multipart = axum::extract::Multipart::from_request(http, &()).await.unwrap();
        receive_upload(state.clone(), BOB, multipart).await.unwrap()
    };
    let upload_id = upload["upload_id"].as_str().unwrap().to_string();
    fake.plan(vec![started(), ended("done", "聞きました", json!([]))]);
    let mut turn = request(&session, "これを文字にして");
    turn.attachments = vec![ChatAttachment { kind: "audio".into(), name: "a.mp3".into(), mime: "audio/mpeg".into(), size: 2048, upload_id: Some(upload_id), ..Default::default() }];

    run_turn(&state, turn).await;

    let script = fake.script.lock();
    assert_eq!(script.uploads, [("a.mp3".to_string(), 2048)]);
    let body = &script.started[0].1;
    let router_id = body["input"]["files"][0].as_str().unwrap().to_string();
    assert!(router_id.starts_with("file_"));
    drop(script);
    assert!(!body_text(&fake).contains(&router_id), "the router lists the file itself: this side does not list it again");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    let ours = rows[0].attachments[0].id.clone();
    assert_ne!(ours, router_id, "the conversation's file keeps an id of ours");
    assert!(pool.join("ai-chat-attachments").join(&session).join(&ours).exists());
    // The model is told the router's id, and the tools of this side find the file by it.
    let files = state.chat_files.list(BOB, &session).unwrap();
    assert_eq!(files[0].row.id, router_id, "listed by the id the router knows it by");
    let found = state.chat_files.find_in(BOB, Some(&session), &router_id).unwrap().expect("found by the router's id");
    assert_eq!(found.0, session);
    assert!(state.chat_files.path_of(&session, &router_id).is_some(), "and its bytes are read by it");
    assert!(state.chat_files.find_in(BOB, Some(&session), &ours).unwrap().is_some(), "or by ours");
    let _ = std::fs::remove_dir_all(&pool);
}

fn body_text(fake: &FakeTurns) -> String {
    fake.started()[0].1["input"]["text"].as_str().unwrap_or_default().to_string()
}

/// The files the router's tools made are copied into the conversation, under
/// their ids, on the answer's message.
#[tokio::test]
async fn the_files_the_routers_tools_made_are_copied_into_the_conversation() {
    let fake = FakeTurns::start().await;
    let (state, pool) = test_chat_with_pool();
    let (state, session) = chat_with(&fake, state).await;
    fake.have_file("file_made", b"\x89PNGmade");
    fake.plan(vec![
        started(),
        event(
            "files",
            json!({"files": [{"id": "file_made", "object": "file", "bytes": 8, "created_at": 1, "expires_at": 2, "filename": "up.png", "purpose": "output", "mime_type": "image/png", "kind": "image", "sha256": "x"}], "not_kept": []}),
        ),
        ended("done", "作りました", json!([])),
    ]);

    let events = run_turn(&state, request(&session, "拡大して")).await;

    let shown = events.iter().find(|event| event["tool"] == "files").expect("the screen is shown the file");
    let ours = shown["generated"][0]["id"].as_str().unwrap().to_string();
    assert_ne!(ours, "file_made", "taken in under an id of ours");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!(rows[1].attachments.iter().map(|file| file.id.as_str()).collect::<Vec<_>>(), [ours.as_str()]);
    assert_eq!(std::fs::read(pool.join("ai-chat-attachments").join(&session).join(&ours)).unwrap(), b"\x89PNGmade");
    assert_eq!(state.chat_files.list(BOB, &session).unwrap()[0].row.id, "file_made", "the model names it by the router's id");
    assert!(state.chat_files.path_of(&session, "file_made").is_some());
    let _ = std::fs::remove_dir_all(&pool);
}

/// A router that cannot be asked is told as the answer, and nothing is
/// written: no row is left for a turn that never ran.
#[tokio::test]
async fn a_router_that_does_not_answer_is_told_and_leaves_no_row() {
    let (_fake, state, session) = fresh().await;
    state.app.settings.save(&crate::common::settings::SettingsLayer { ai_router_url: Some("http://127.0.0.1:9".to_string()), ..Default::default() }).unwrap();
    let events = run_turn(&state, request(&session, "こんにちは")).await;
    assert!(events[0]["content"].as_str().unwrap().contains("AI-Router"), "{events:?}");
    assert_eq!(types(&events).last(), Some(&"done"));
    assert!(state.app.ai_chat_store.list_messages(&session).unwrap().is_empty());
}

/// The chat's model menu is what the router offers, rows and bundles.
#[tokio::test]
async fn the_model_menu_is_what_the_router_offers() {
    let capabilities: ai_router_client::Capabilities = serde_json::from_value(super::fake_turns::capabilities()).unwrap();
    let rows = router_model_rows(&crate::common::settings::Settings::default(), Some(&capabilities));
    assert_eq!(rows.iter().map(|row| (row.id.as_str(), row.kind)).collect::<Vec<_>>(), [("gemma", ChatModelKind::Row), ("assistant", ChatModelKind::Bundle)]);
    assert_eq!(rows[1].label, "アシスタント");
    assert_eq!(default_router_model(&crate::common::settings::Settings::default(), Some(&capabilities)).as_deref(), Some("assistant"), "a bundle first, when the settings name none");
    assert!(router_model_rows(&crate::common::settings::Settings::default(), None).is_empty());
}

/// A turn with no model chosen asks the router for the model the settings assign
/// to the chat, named as it is saved (a row's id or a bundle's name, as
/// `/v1/models` lists them). An id the router does not have, an old row id of the
/// app's own table, is not asked: the router's default is.
#[tokio::test]
async fn a_turn_without_a_choice_asks_the_assigned_model_as_saved() {
    let (fake, state, session) = fresh().await;
    state.liveness.set_router(crate::services::ai_router::RouterState::answered(&fake.url, serde_json::from_value(super::fake_turns::capabilities()).unwrap()));
    let mut asked = Vec::new();
    for saved in ["gemma", "assistant", "an-old-row-id"] {
        let mut layer = state.app.settings.stored();
        layer.ai_assignments = Some(crate::common::ai_backends::AiAssignments { chat: Some(saved.to_string()), ..Default::default() });
        state.app.settings.save(&layer).unwrap();
        fake.plan(vec![started(), ended("done", "はい", json!([]))]);
        let mut request = request(&session, "こんにちは");
        request.model_id = None;
        run_turn(&state, request).await;
        asked.push(fake.started().last().unwrap().1["model"].as_str().unwrap().to_string());
    }
    // The router's default is its first bundle.
    assert_eq!(asked, ["gemma", "assistant", "assistant"]);
}

/// A picture is described by a model of the router's that takes images, asked
/// through its compatible chat, and a turn's row that takes them is shown the picture
/// itself.
#[tokio::test]
async fn a_picture_is_described_by_the_routers_model() {
    let (fake, state, _) = fresh().await;
    fake.script.lock().chat_text = "赤い四角です".to_string();
    let capabilities: ai_router_client::Capabilities = serde_json::from_value(super::fake_turns::capabilities()).unwrap();
    state.liveness.set_router(crate::services::ai_router::RouterState::answered(&fake.url, capabilities));
    assert!(super::router_vision::takes_images(&state, Some("gemma")) && !super::router_vision::takes_images(&state, Some("elsewhere")) && !super::router_vision::takes_images(&state, None));

    let words = super::router_vision::describe(&state, BOB, b"\x89PNGx", "image/png", "何が写っていますか", Some("gemma")).await.unwrap();
    assert_eq!(words, "赤い四角です");
    let asked = fake.script.lock().chats[0].clone();
    assert_eq!(asked["model"], "gemma");
    assert_eq!(asked["messages"][0]["content"][0]["text"], "何が写っていますか");
    assert!(asked["messages"][0]["content"][1]["image_url"]["url"].as_str().unwrap().starts_with("data:image/png;base64,"));
}

/// The router keeps one file for the same bytes of one user, so the id it gave may be
/// on a file of two conversations: each conversation finds its own.
#[tokio::test]
async fn one_router_id_on_files_of_two_conversations_finds_each_its_own() {
    let fake = FakeTurns::start().await;
    let (state, pool) = test_chat_with_pool();
    let (state, first) = chat_with(&fake, state).await;
    let second = state.app.ai_chat_store.create_session(BOB, None, None).unwrap().id;
    let store = &state.app.ai_chat_store;
    for (session, id) in [(&first, "ours-1"), (&second, "ours-2")] {
        let (message, _) = store.append_message(session, BOB, MessageRole::User, "x", None, MessageStatus::Complete, false).unwrap();
        store.add_attachment_as(id, &message, 0, "image", "a.png", "image/png", 1, false, None).unwrap();
        store.set_router_file(id, "file_same").unwrap();
        assert!(state.chat_files.write_bytes(session, id, id.as_bytes()).await);
    }
    for (session, ours) in [(&first, "ours-1"), (&second, "ours-2")] {
        let (found_in, row) = state.chat_files.find_in(BOB, Some(session), "file_same").unwrap().unwrap();
        assert_eq!((found_in.as_str(), row.id.as_str()), (session.as_str(), "file_same"), "told as the router's");
        let path = state.chat_files.path_of(session, "file_same").expect("its own bytes");
        assert_eq!(std::fs::read(path).unwrap(), ours.as_bytes());
    }
    assert!(state.chat_files.find_in(2000, Some(&first), "file_same").unwrap().is_none(), "not another user's");
    let _ = std::fs::remove_dir_all(&pool);
}
