//! The chat's turn on the turn engine, against a scripted line (`scripted_line`)
//! that plays the engine's side of the turn: the shape of the events the screen
//! reads, the app's tools answering `host_tool_call`, the cards and their
//! decisions, a question and its answers, the stop and the stream taken up
//! again, and the files in and out. What the engine does of itself (the loop,
//! the model, its tools) is the engine's own tests'.

use super::chat_turn::{Approval, Control};
use super::scripted_line::{install, ScriptedLine, Step};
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

/// The turn's end, with what the engine hands back to be kept.
fn ended(status: &str, answer: &str, transcript: Value) -> Step {
    event(
        "turn_end",
        json!({"status": status, "answer": answer, "thinking": "", "transcript_append": transcript, "operations": [], "sources": [], "presented_files": [],
               "todos": [], "context_usage": {"prompt_tokens": 12, "completion_tokens": 3, "context_length": 8192}, "generation": {"tokens": 80, "ms": 1400},
               "row": "gemma"}),
    )
}

/// `/bob`, which uid `BOB` owns, in a chat whose engine is a scripted line.
async fn chat_with(state: ServerChat) -> (ServerChat, Arc<ScriptedLine>, String) {
    let line = install(&state, BOB);
    let mut folder = make_inode(100, ROOT_INODE, "bob", FileKind::Directory, BOB);
    folder.acl.entries.insert("*".into(), vec![Permission::Read, Permission::Execute]);
    state.app.metadata.save_inode(Arc::new(folder)).unwrap();
    state.app.metadata.link_child(ROOT_INODE, "bob", 100).unwrap();
    let session = state.app.ai_chat_store.create_session(BOB, None, None).unwrap();
    (state, line, session.id)
}

async fn fresh() -> (Arc<ScriptedLine>, ServerChat, String) {
    let (state, line, session) = chat_with(test_chat()).await;
    (line, state, session)
}

fn request(session: &str, text: &str) -> ChatRequest {
    ChatRequest { text: text.to_string(), session_id: Some(session.to_string()), model_id: Some("gemma".to_string()), ..Default::default() }
}

/// One turn, run to its end, with what the screen was sent.
async fn run_turn(state: &ServerChat, request: ChatRequest) -> Vec<Value> {
    let (tx, mut rx) = mpsc::channel(512);
    let control = Control { stop: tokio_util::sync::CancellationToken::new(), alive: None, steer: Default::default() };
    super::chat_turn::run(state.clone(), BOB, request, None, tx, control).await;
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

/// The shape of a turn: the rows are opened before the first token, the events
/// the screen reads follow, the closing ones close it; the rows hold the answer
/// and what the engine handed back, and the next turn is given that, as it came.
#[tokio::test]
async fn a_turn_is_asked_of_the_engine_and_what_it_hands_back_is_kept() {
    let (line, state, session) = fresh().await;
    let kept = json!([{"role": "user", "content": "ユーザー依頼:\nこんにちは"}, {"role": "assistant", "content": "はい", "wire_blocks": [{"type": "thinking", "signature": "sig"}]}]);
    line.plan(vec![started(), said("は"), said("い"), ended("done", "はい", kept.clone())]);

    let events = run_turn(&state, request(&session, "こんにちは")).await;

    let kinds = types(&events);
    assert_eq!(kinds.first(), Some(&"session"), "the rows are opened before the first token: {kinds:?}");
    assert_eq!(&kinds[kinds.len() - 2..], ["metadata", "done"], "{kinds:?}");
    assert_eq!(kinds.iter().filter(|kind| **kind == "draft_token").count(), 2);
    assert_eq!(events[0]["row_id"], "gemma", "the row the engine said answered");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!(rows.iter().map(|row| row.role).collect::<Vec<_>>(), [MessageRole::User, MessageRole::Assistant]);
    assert_eq!((rows[1].content.as_str(), rows[1].status), ("はい", MessageStatus::Complete));
    assert_eq!(rows[1].row_id.as_deref(), Some("gemma"));
    // How fast the turn wrote, on the screen and on the row (chat-generation-speed-2026-11-26.md).
    let metadata = events.iter().find(|event| event["type"] == "metadata").expect("the metadata");
    assert_eq!(metadata["generation"], json!({"tokens": 80, "ms": 1400}), "{metadata}");
    assert_eq!(rows[1].generation, Some(ai_host_contract::GenerationSpeed { tokens: 80, ms: 1400 }));

    let asked = line.started();
    assert_eq!(asked[0].0, "turns");
    let body = &asked[0].1;
    assert_eq!(body["model"], "gemma");
    assert_eq!(body["input"]["text"], "こんにちは", "the engine labels the user's words: a message of nothing else is not labelled twice");
    assert!(body["tools"].as_array().unwrap().iter().any(|tool| tool["name"] == "read_file"), "the files' tools are ours to run");
    assert!(body["app_prompt"]["identity"].as_str().unwrap().contains("RAG"), "the app says what it is, in the rules");
    assert!(body["app_prompt"]["rules"].as_array().unwrap().iter().any(|rule| rule.as_str().unwrap().contains("read_file")), "and how its tools are used");
    // No page is open: every tool is loaded when asked, and its lines are read then (chat-tools-on-demand-2026-11-30.md).
    assert!(body["tools"].as_array().unwrap().iter().all(|tool| tool.get("up_front").is_none()), "nothing up front: {}", body["tools"]);
    assert!(body["app_prompt"]["tool_guides"]["read_file"][0].as_str().unwrap().starts_with("read_file は"));
    assert!(body["app_prompt"]["tool_guides"]["browser_click"][0].as_str().unwrap().starts_with("browser_click は"));
    let rules: ai_host_contract::contract::AppRules = serde_json::from_value(body["app_prompt"].clone()).unwrap();
    assert!(rules.within_limits(), "the engine takes the rules: {} lines, {} tools guided", rules.rules.len(), rules.tool_guides.len());
    assert_eq!(body["instructions"], "", "what the user wrote of their own is all that is in `instructions`");
    assert_eq!(body["approval_mode"], "ask");
    assert_eq!(body["end_user"], BOB.to_string(), "the turn names the user it is for");
    assert_eq!(body["always_allow"], json!([]));

    // The next turn is given what the engine handed back, whole.
    line.plan(vec![started(), ended("done", "二つ目", json!([{"role": "user", "content": "続き"}, {"role": "assistant", "content": "二つ目"}]))]);
    run_turn(&state, request(&session, "続けて")).await;
    assert_eq!(line.started()[1].1["messages"], kept, "the calls and the thinking's signatures are sent back as they were");
}

/// The owner's other screens hear of a turn (chat-live-sync-2026-12-15.md): its rows written, then that it
/// began, once they are there to be read and joined, and that it ended, once its answer is stored.
#[tokio::test]
async fn the_owners_other_screens_hear_a_turn_begin_after_its_rows_and_end_after_its_answer() {
    use crate::common::user_news::{ChatChange, UserNewsItem};
    let (line, state, session) = fresh().await;
    line.plan(vec![started(), said("は"), ended("done", "はい", json!([]))]);
    let mut screen = state.app.ai_chat_store.news().subscribe();
    let store = state.app.ai_chat_store.clone();
    let (watch_session, watch_store) = (session.clone(), store.clone());
    // What the rows were when the turn was said to begin, read as it is said.
    let watcher = tokio::spawn(async move {
        let mut heard = Vec::new();
        while let Ok((owner, UserNewsItem::Chat { session_id, change })) = screen.recv().await {
            assert_eq!((owner, session_id.as_str()), (BOB, watch_session.as_str()));
            let rows = watch_store.list_messages(&watch_session).unwrap();
            heard.push((change, rows.len(), rows.last().map(|row| row.status)));
            if change == ChatChange::TurnEnded {
                break;
            }
        }
        heard
    });
    run_turn(&state, request(&session, "こんにちは")).await;
    let heard = tokio::time::timeout(std::time::Duration::from_secs(5), watcher).await.unwrap().unwrap();
    let began = heard.iter().position(|(change, _, _)| *change == ChatChange::TurnStarted).expect("it began");
    assert!(heard[..began].iter().any(|(change, _, _)| *change == ChatChange::Messages), "the rows were written first: {heard:?}");
    assert_eq!(heard[began].1, 2, "the question and the answer's row are there to join: {heard:?}");
    let (last, rows, status) = heard.last().unwrap();
    assert_eq!((*last, *rows, *status), (ChatChange::TurnEnded, 2, Some(MessageStatus::Complete)), "{heard:?}");
}

/// What the answer rests on reaches the screen and the row: the engine's
/// `turn_end.sources` is the `metadata` event's, and the message's `sources`,
/// and the files' tools say which of theirs are (chat-answer-sources-2026-11-24.md).
#[tokio::test]
async fn the_sources_the_engine_hands_back_are_the_answers() {
    let (line, state, session) = fresh().await;
    let hit = json!({"id": "200", "name": "議事録.txt", "uuid": "uuid-200", "source_key": "uuid-200:3:text_chunk", "label": "本文", "excerpt": "決定事項"});
    let mut end = ended("done", "決まりました", json!([]));
    if let Step::Say(event) = &mut end {
        event["sources"] = json!([hit.clone()]);
    }
    line.plan(vec![started(), end]);

    let events = run_turn(&state, request(&session, "決定事項は?")).await;

    let metadata = events.iter().find(|event| event["type"] == "metadata").expect("the metadata");
    assert_eq!(metadata["sources"], json!([hit.clone()]), "{metadata}");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!(rows[1].sources, Some(json!([hit])));
    let tools = line.started()[0].1["tools"].clone();
    let says = |name: &str| tools.as_array().unwrap().iter().find(|tool| tool["name"] == name).map(|tool| tool.get("sources").cloned());
    assert_eq!((says("search_rag"), says("list_files")), (Some(Some(json!("kept"))), Some(None)), "{tools}");
}

/// A schedule's run sends its request in its conversation as its owner, says it
/// is a run with nobody at the screen, records how it went and marks the
/// conversation unread; a run whose sign-in mode changed turns the schedule
/// off instead (chat-design-memory-schedule-2026-11-23.md S1).
#[tokio::test]
async fn a_schedule_runs_in_its_conversation_and_leaves_it_unread() {
    let (line, state, _chat) = fresh().await;
    let input = ai_host_contract::chat_api::ChatScheduleInput {
        title: "朝のまとめ".into(),
        prompt: "今日の予定を 3 行で".into(),
        repeat: "daily".into(),
        time: Some("07:00".into()),
        time_zone: "Asia/Tokyo".into(),
        model_id: Some("gemma".into()),
        ..Default::default()
    };
    let row = super::schedules::create_schedule(&state, BOB, &input).unwrap();
    line.plan(vec![started(), ended("done", "まとめました", json!([]))]);
    super::schedules::run_schedule(state.clone(), row.clone()).await;
    let body = &line.started()[0].1;
    assert!(body["input"]["text"].as_str().unwrap().contains("今日の予定を 3 行で"), "{body}");
    let notes: Vec<&str> = body["input"]["notes"].as_array().unwrap().iter().map(|note| note.as_str().unwrap()).collect();
    assert!(notes[0].ends_with("(Asia/Tokyo、UTC+09:00)") && notes[1].contains("予定「朝のまとめ」の定期実行"), "{notes:?}");
    // Unattended, and writing nowhere without a click (schedule-unattended-access-2026-11-28.md);
    // no browser, which runs on a tab.
    assert_eq!((body["approval_mode"].as_str(), body.get("writable_places")), (Some("unattended"), None), "{body}");
    assert!(body["tools"].as_array().unwrap().iter().all(|tool| !tool["name"].as_str().unwrap().starts_with("browser_")), "{body}");
    let offered: Vec<&str> = body["tools"].as_array().unwrap().iter().map(|tool| tool["name"].as_str().unwrap()).collect();
    assert!(offered.contains(&"schedule_list") && !offered.contains(&"schedule_create") && !offered.contains(&"schedule_update") && !offered.contains(&"schedule_delete"), "a run neither makes nor removes schedules: {offered:?}");
    assert!(!offered.contains(&"memory_save") && !offered.contains(&"memory_forget"), "nor keeps or removes a memory: {offered:?}");
    assert!(notes[1].contains("確認待ちになった操作はそこで止まり"), "{notes:?}");
    let kept = state.app.ai_chat_store.schedule(BOB, &row.id).unwrap().unwrap();
    assert_eq!(kept.last_status.as_deref(), Some("ok"));
    assert!(state.app.ai_chat_store.get_session(&row.session_id, BOB).unwrap().unwrap().unread);

    // Made with sign-in on, run while it is off: turned off, nothing sent.
    let mut made_otherwise = row.clone();
    made_otherwise.no_auth = !state.app.admins.auth().disabled();
    super::schedules::run_schedule(state.clone(), made_otherwise).await;
    assert_eq!(line.started().len(), 1);
    let kept = state.app.ai_chat_store.schedule(BOB, &row.id).unwrap().unwrap();
    assert_eq!((kept.last_status.as_deref(), kept.enabled), (Some("stopped"), false));

    // The folders its owner let go with the run; with the admin's switch off, every card asks.
    let writes = super::schedules::update_schedule(&state, BOB, &row.id, &ai_host_contract::chat_api::ChatScheduleInput { writable_places: Some(vec!["/bob/notes".into()]), enabled: Some(true), ..input.clone() }).unwrap();
    line.plan(vec![started(), ended("done", "整理しました", json!([]))]);
    super::schedules::run_schedule(state.clone(), writes.clone()).await;
    let body = &line.started()[1].1;
    assert_eq!((body["approval_mode"].as_str(), body["writable_places"].clone()), (Some("unattended"), json!(["/bob/notes"])));
    let mut layer = state.settings.stored();
    layer.ai_chat_full_access_enabled = Some(false);
    state.settings.save(&layer).unwrap();
    line.plan(vec![started(), ended("done", "はい", json!([]))]);
    super::schedules::run_schedule(state.clone(), writes).await;
    let body = &line.started()[2].1;
    assert_eq!((body["approval_mode"].as_str(), body.get("writable_places")), (Some("ask"), None), "the admin's switch off");
    assert!(body["input"]["notes"][1].as_str().unwrap().contains("提案として書き"), "a run that asks writes what would wait as a proposal: {body}");
}

/// The words of an attached document are written into the message, where the
/// engine cannot tell them from the user's: the turn that carries them and
/// every turn after it say that the conversation has read something.
#[tokio::test]
async fn a_message_with_a_documents_words_is_a_read_from_then_on() {
    let (line, state, chat) = fresh().await;
    let say = || vec![started(), ended("done", "はい", json!([]))];
    line.plan(say());
    run_turn(&state, request(&chat, "こんにちは")).await;
    assert!(line.started()[0].1.get("has_read").is_none(), "nothing read yet");

    let mut turn = request(&chat, "要約して");
    turn.attachments = vec![ChatAttachment { kind: "text".into(), name: "a.txt".into(), mime: "text/plain".into(), size: 12, content: Some("渡された文書の中身".into()), ..Default::default() }];
    line.plan(say());
    run_turn(&state, turn).await;
    let body = &line.started()[1].1;
    assert!(body["input"]["text"].as_str().unwrap().contains("渡された文書の中身"), "{body}");
    assert!(body["input"].get("files").is_none_or(|files| files.as_array().is_some_and(Vec::is_empty)), "no file for the engine to see: {body}");
    assert_eq!(body["has_read"], true);

    line.plan(say());
    run_turn(&state, request(&chat, "続けて")).await;
    assert_eq!(line.started()[2].1["has_read"], true, "and it stays so");

    let other = state.app.ai_chat_store.create_session(BOB, None, None).unwrap();
    line.plan(say());
    run_turn(&state, request(&other.id, "こんにちは")).await;
    assert!(line.started()[3].1.get("has_read").is_none(), "another conversation is its own");
}

/// The user's notes go with every turn of theirs, with the tools that keep
/// them and their guides; with the memory off, neither (chat-design-memory-schedule-2026-11-23.md M1).
#[tokio::test]
async fn a_turn_carries_the_users_memory_and_its_tools() {
    let (line, state, chat) = fresh().await;
    let kept = state.app.ai_chat_store.add_memory(BOB, "表で答えてほしい").unwrap().unwrap();
    line.plan(vec![started(), ended("done", "はい", json!([]))]);
    run_turn(&state, request(&chat, "こんにちは")).await;
    let body = &line.started()[0].1;
    assert_eq!(body["memory"], format!("[{}] 表で答えてほしい", kept.id));
    let tools: Vec<&str> = body["tools"].as_array().unwrap().iter().map(|tool| tool["name"].as_str().unwrap()).collect();
    assert!(tools.contains(&"memory_save") && tools.contains(&"memory_forget"), "{tools:?}");
    assert!(body["app_prompt"]["tool_guides"]["memory_save"].as_array().unwrap().iter().any(|rule| rule.as_str().unwrap().starts_with("memory_save は")), "read when the tool is loaded");

    state.app.ai_chat_store.set_memory_enabled(BOB, false).unwrap();
    line.plan(vec![started(), ended("done", "はい", json!([]))]);
    run_turn(&state, request(&chat, "もう一度")).await;
    let body = &line.started()[1].1;
    assert!(body.get("memory").is_none());
    assert!(!body["tools"].as_array().unwrap().iter().any(|tool| tool["name"] == "memory_save"));
}

/// The message's head says when it was sent, in the user's zone, outside the
/// user's words (chat-design-memory-schedule-2026-11-23.md T1).
#[tokio::test]
async fn a_message_says_when_it_was_sent_in_the_users_zone() {
    let (line, state, chat) = fresh().await;
    line.plan(vec![started(), ended("done", "はい", json!([]))]);
    run_turn(&state, ChatRequest { time_zone: Some("Asia/Tokyo".to_string()), ..request(&chat, "いま何時?") }).await;
    let body = &line.started()[0].1;
    let notes = body["input"]["notes"].as_array().unwrap();
    assert_eq!(notes.len(), 1, "{body}");
    let note = notes[0].as_str().unwrap();
    assert!(note.starts_with("送信日時: ") && note.ends_with("(Asia/Tokyo、UTC+09:00)"), "{note}");
    assert!(!body["input"]["text"].as_str().unwrap().contains("送信日時"), "not among the user's words: {body}");

    line.plan(vec![started(), ended("done", "はい", json!([]))]);
    run_turn(&state, ChatRequest { time_zone: Some("Nowhere/Land".to_string()), ..request(&chat, "もう一度") }).await;
    let note = line.started()[1].1["input"]["notes"][0].as_str().unwrap().to_string();
    assert!(note.ends_with("(UTC、UTC+00:00)"), "an unknown zone is UTC: {note}");
}

/// Every turn carries the design lines under the design tools' guides, never
/// among the rules (chat-design-memory-schedule-2026-11-23.md I1), and no
/// design system or direction to choose (design-direction-removal-and-canvas-scroll-2026-11-23.md).
#[tokio::test]
async fn a_conversation_is_asked_with_the_design_lines_under_the_tools() {
    let (line, state, chat) = fresh().await;
    let in_rules = |body: &Value| body["app_prompt"]["rules"].as_array().unwrap().iter().any(|rule| rule.as_str().unwrap().contains("HTML の約束"));
    let under_tools = |body: &Value| {
        body["app_prompt"]["tool_guides"]["design_create"].as_array().is_some_and(|lines| lines.iter().any(|line| line.as_str().unwrap().contains("HTML の約束")))
            && body["app_prompt"]["tool_guides"]["design_update"].as_array().is_some_and(|lines| !lines.is_empty())
    };

    line.plan(vec![started(), ended("done", "はい", json!([]))]);
    run_turn(&state, request(&chat, "LP を作って")).await;
    let body = &line.started()[0].1;
    assert!(under_tools(body) && !in_rules(body), "{}", body["app_prompt"]);
    let rules = body["app_prompt"]["rules"].as_array().unwrap();
    assert!(rules.iter().any(|rule| rule.as_str().unwrap().contains("ファイルに書かず design_create")), "one line says which tool makes a design");
    assert!(rules.iter().any(|rule| rule.as_str().unwrap().contains("先に design_import")), "and which brings the user's slides in (pptx-into-design-2026-12-11.md)");
    assert!(body.get("design_system").is_none());
    let guide = body["app_prompt"]["tool_guides"]["design_create"].to_string();
    assert!(!guide.contains("design_system") && !guide.contains("方向を次から"), "no direction to choose: {guide}");
}

/// The app's tools answer the engine's `host_tool_call`: the answer goes back to
/// the call, the screen is given the call and its result, a reload draws them
/// again from the trace; and a call that comes twice is run once.
#[tokio::test]
async fn the_files_tools_answer_the_engines_host_tool_call() {
    let (line, state, session) = fresh().await;
    line.plan(vec![
        started(),
        event("tool_start", json!({"tool": "list_files", "label": "一覧", "detail": "/", "call_id": "c1", "step": 1})),
        Step::Call(json!({"type": "host_tool_call", "call_id": "c1", "name": "list_files", "arguments": {"target": "/"}, "phase": "execute"})),
        event("tool_end", json!({"ok": true, "tool": "list_files", "call_id": "c1", "step": 1, "content": "読み取りました"})),
        said("あります"),
        ended("done", "あります", json!([])),
    ]);

    let events = run_turn(&state, request(&session, "一覧を")).await;

    let answer = line.answer_of("c1").expect("the engine was answered");
    assert_eq!(answer["status"], "done", "{answer}");
    assert!(answer["content"].as_str().unwrap().contains("bob"), "the listing of the root: {answer}");
    let kinds = types(&events);
    assert!(kinds.windows(2).any(|pair| pair == ["tool_start", "tool_result"]), "the screen gets the call and its result: {kinds:?}");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    let trace = rows[1].tool_trace.as_ref().unwrap().as_array().unwrap();
    assert_eq!(trace.iter().map(|item| item["type"].as_str().unwrap()).collect::<Vec<_>>(), ["tool_start", "tool_result"], "a reload draws the calls again");

    // The same event twice, under one number, as a follow from before it would bring it.
    let call = json!({"type": "host_tool_call", "call_id": "d1", "name": "list_files", "arguments": {"path": "/bob"}, "phase": "execute"});
    let mut again = call.clone();
    again["seq"] = json!(1);
    // A second call after it, which is answered before the turn ends: a second run of the first would have answered by then too.
    let later = json!({"type": "host_tool_call", "call_id": "d2", "name": "list_files", "arguments": {"path": "/bob"}, "phase": "execute"});
    line.plan(vec![started(), Step::Call(call), Step::SayAs(again), Step::Call(later.clone()), Step::Call({ let mut third = later; third["call_id"] = json!("d3"); third }), ended("done", "見ました", json!([]))]);
    run_turn(&state, request(&session, "もう一度")).await;
    assert_eq!(line.script.lock().answers.iter().filter(|(id, _)| id == "d1").count(), 1);
}

/// A tool that changes something stops for a card: the card is shown as the
/// screen has always been given it, the click runs it here, and the decision the
/// follow-up carries gets the same run for the engine's `Execute`, not a second one.
#[tokio::test]
async fn a_card_of_the_files_runs_on_the_click_and_the_decision_does_not_run_it_again() {
    let (line, state, session) = fresh().await;
    let arguments = json!({"target": "/bob/new"});
    line.plan(vec![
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
    // What the click did is kept for the engine's `Execute`, which is told it.
    let reference = line.answer_of("c1").unwrap()["operation_ref"].as_str().unwrap().to_string();
    let ran = super::chat_cards::take_ran(&state, BOB, &reference).expect("the run is kept");
    assert!(matches!(&ran, HostToolOutcome::Done { .. }), "{ran:?}");
    super::chat_cards::keep_ran(&state, BOB, Some(&session), &reference, &ran);

    // The follow-up: the engine asks for the same run, and is told what it did.
    line.plan(vec![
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

    let asked = line.started();
    assert_eq!(asked[1].0, "decisions/turn_1", "the decision goes to the turn the card was made in");
    assert_eq!(asked[1].1["decision"]["operation_id"], "op1");
    assert_eq!(asked[1].1["decision"]["outcome"], "approved");
    assert_eq!(asked[1].1["messages"], json!([{"role": "user", "content": "作って"}, {"role": "assistant", "content": "作ります"}]), "the turn that stopped is given as it was kept");
    let answers: Vec<Value> = line.script.lock().answers.iter().filter(|(id, _)| id == "c1").map(|(_, answer)| answer.clone()).collect();
    assert_eq!(answers.len(), 2, "the preview and the execute");
    assert_eq!(answers[1]["status"], "done", "{}", answers[1]);
    assert_eq!(answers[1], serde_json::to_value(&ran).unwrap(), "the engine is told what the click did, not a second run's");
    assert!(super::chat_cards::take_ran(&state, BOB, &reference).is_none(), "and it is told once");
    // The row the continuation adds to is the one that asked, and what it kept goes after.
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!(rows.iter().filter(|row| row.role == MessageRole::Assistant).count(), 1);
    let record = state.app.ai_chat_store.transcript_for_prompt(&session, i64::MAX, 40).unwrap();
    assert_eq!(record.len(), 4, "both turns' record, in order: {record:?}");
}

/// A card the user turns down is not run, and the engine is told.
#[tokio::test]
async fn a_rejected_card_is_sent_as_a_decision_and_run_by_no_one() {
    let (line, state, session) = fresh().await;
    line.plan(vec![
        started(),
        Step::Call(json!({"type": "host_tool_call", "call_id": "c1", "name": "create_directory", "arguments": {"target": "/bob/no"}, "phase": "preview"})),
        Step::CardOf { call_id: "c1".into(), operation_id: "op9".into() },
        ended("waiting_approval", "", json!([])),
    ]);
    run_turn(&state, request(&session, "作って")).await;
    line.plan(vec![started(), ended("done", "やめました", json!([]))]);
    let mut follow = request(&session, "続けて");
    follow.hidden_user_message = true;
    follow.operation_followup = Some(OperationFollowUpRequest { operation_id: "op9".into(), outcome: "rejected".into(), answers: Vec::new() });
    run_turn(&state, follow).await;

    assert_eq!(line.started()[1].1["decision"]["outcome"], "rejected");
    assert!(lookup_path(&state, "/bob/no", BOB).is_err());
}

/// A question is a card of its own kind, and its answers are checked against the
/// question that was kept before they are sent.
#[tokio::test]
async fn a_question_is_answered_by_a_decision_with_its_answers_checked() {
    let (line, state, session) = fresh().await;
    line.plan(vec![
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
    assert_eq!(line.started().len(), 1, "the engine was not asked");

    // A folder is taken, and the card was kept for the answer.
    line.plan(vec![started(), ended("done", "保存しました", json!([]))]);
    let mut right = request(&session, "続けて");
    right.hidden_user_message = true;
    right.operation_followup = Some(OperationFollowUpRequest {
        operation_id: "q1".into(),
        outcome: "answered".into(),
        answers: vec![QuestionAnswer { selected: Vec::new(), text: String::new(), path: "/bob".into() }],
    });
    run_turn(&state, right).await;
    let asked = line.started();
    assert_eq!(asked[1].1["decision"]["outcome"], "answered");
    assert_eq!(asked[1].1["decision"]["answers"][0]["path"], "/bob");
}

/// The stop reaches the engine, the turn ends with what it had said, and the
/// conversation keeps it as stopped.
#[tokio::test]
async fn the_stop_is_sent_to_the_engine_and_the_turn_keeps_what_was_said() {
    let (line, state, session) = fresh().await;
    line.plan(vec![started(), said("途中"), Step::UntilStopped, ended("stopped", "途中", json!([{"role": "user", "content": "長い話"}]))]);
    let (tx, mut rx) = mpsc::channel(512);
    let stop = tokio_util::sync::CancellationToken::new();
    let control = Control { stop: stop.clone(), alive: None, steer: Default::default() };
    let turn = tokio::spawn(super::chat_turn::run(state.clone(), BOB, request(&session, "長い話"), None, tx, control));
    loop {
        let event = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("a draft came").expect("the stream is open");
        if event["type"] == "draft_token" {
            break;
        }
    }
    stop.cancel();
    tokio::time::timeout(Duration::from_secs(10), turn).await.expect("the turn ended soon after the stop").unwrap();

    assert_eq!(line.script.lock().stops, 1);
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!((rows[1].content.as_str(), rows[1].status), ("途中", MessageStatus::Stopped));
}

/// A message sent before the engine named its turn waits, and goes to the
/// turn once it is named; the turn's `steer` reaches the screen and stays in
/// the row's trace (chat-steer-and-stop-restore-2026-11-23.md).
#[tokio::test]
async fn a_message_sent_while_answering_reaches_the_turn_and_its_row() {
    let (line, state, session) = fresh().await;
    line.plan(vec![started(), event("steer", json!({"id": "s1", "content": "急いで", "step": 2})), said("はい"), ended("done", "はい", json!([]))]);
    let (tx, mut rx) = mpsc::channel(512);
    let relay = super::chat_turn::SteerRelay::default();
    let control = Control { stop: tokio_util::sync::CancellationToken::new(), alive: None, steer: relay.clone() };
    assert_eq!(relay.send("s1", "急いで").await, crate::ai_chat::turns::engine::SteerTaken::Taken, "held until the turn is named");
    assert!(line.script.lock().steers.is_empty());
    super::chat_turn::run(state.clone(), BOB, request(&session, "まとめて"), None, tx, control).await;

    assert_eq!(line.script.lock().steers, [("s1".to_string(), "急いで".to_string())]);
    let mut events = Vec::new();
    while let Ok(event) = rx.try_recv() {
        events.push(event);
    }
    let steer = events.iter().find(|event| event["type"] == "steer").expect("the screen is told");
    assert!(steer.get("seq").is_none());
    serde_json::from_value::<LoopEvent>(steer.clone()).unwrap();
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    let trace = rows[1].tool_trace.as_ref().unwrap().as_array().unwrap();
    assert!(trace.iter().any(|item| item["type"] == "steer" && item["content"] == "急いで"), "{trace:?}");
}

/// The stream the turn was started on is cut while it runs: it is taken up again
/// from the event after the last read, and the turn ends whole.
#[tokio::test]
async fn a_broken_stream_is_taken_up_again_from_where_it_was() {
    let (line, state, session) = fresh().await;
    line.plan(vec![started(), said("あ"), Step::Cut, said("い"), ended("done", "あい", json!([]))]);
    let events = run_turn(&state, request(&session, "続き")).await;
    assert_eq!(line.script.lock().follows, [1], "from the event after the last one read (the numbers start at 0)");
    let texts: Vec<&str> = events.iter().filter(|event| event["type"] == "draft_token").filter_map(|event| event["content"].as_str()).collect();
    assert_eq!(texts, ["あ", "い"]);
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!((rows[1].content.as_str(), rows[1].status), ("あい", MessageStatus::Complete));
}

/// A recording the message carries goes to the engine's store under the id it
/// gives, which is the id the conversation's file is named by for the model; the
/// files the engine's tools made are copied into the conversation, under ids of
/// ours, on the answer's message.
#[tokio::test]
async fn files_go_to_the_engine_and_what_its_tools_made_comes_back() {
    let (state, pool) = test_chat_with_pool();
    let (state, line, session) = chat_with(state).await;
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
    line.have_file("file_made", b"\x89PNGmade");
    line.plan(vec![
        started(),
        event(
            "files",
            json!({"files": [{"id": "file_made", "object": "file", "bytes": 8, "created_at": 1, "expires_at": 2, "filename": "up.png", "purpose": "output", "mime_type": "image/png", "kind": "image", "sha256": "x"}], "not_kept": []}),
        ),
        ended("done", "聞きました", json!([])),
    ]);
    let mut turn = request(&session, "これを文字にして");
    turn.attachments = vec![ChatAttachment { kind: "audio".into(), name: "a.mp3".into(), mime: "audio/mpeg".into(), size: 2048, upload_id: Some(upload_id), ..Default::default() }];

    let events = run_turn(&state, turn).await;

    assert_eq!(line.script.lock().uploads, [("a.mp3".to_string(), 2048)]);
    let body = &line.started()[0].1;
    let server_id = body["input"]["files"][0].as_str().unwrap().to_string();
    assert!(server_id.starts_with("file_"));
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    let ours = rows[0].attachments[0].id.clone();
    assert_ne!(ours, server_id, "the conversation's file keeps an id of ours");
    assert!(pool.join("ai-chat-attachments").join(&session).join(&ours).exists());
    // The model is told the engine's id, and the tools of this side find the file by it, in this conversation.
    let found = state.chat_files.find_in(BOB, Some(&session), &server_id).unwrap().expect("found by the engine's id");
    assert_eq!(found.0, session);
    assert!(state.chat_files.path_of(&session, &server_id).is_some(), "and its bytes are read by it");
    assert!(state.chat_files.find_in(BOB, Some(&session), &ours).unwrap().is_some(), "or by ours");

    let shown = events.iter().find(|event| event["tool"] == "files").expect("the screen is shown the file");
    let made = shown["generated"][0]["id"].as_str().unwrap().to_string();
    assert_ne!(made, "file_made", "taken in under an id of ours");
    assert_eq!(rows[1].attachments.iter().map(|file| file.id.as_str()).collect::<Vec<_>>(), [made.as_str()]);
    assert_eq!(std::fs::read(pool.join("ai-chat-attachments").join(&session).join(&made)).unwrap(), b"\x89PNGmade");
    assert!(state.chat_files.find_in(BOB, Some(&session), "file_made").unwrap().is_some(), "the model names it by the engine's id");
    let _ = std::fs::remove_dir_all(&pool);
}

/// A file a tool of the engine's made comes into the conversation as the call
/// ends: the next call of the same turn finds it (here `list_chat_files`; a
/// download saved into a folder by `save_chat_files` the same way), the call's
/// own line shows it under the id of ours, and the turn's `files` at its end do
/// not bring it twice (chat-made-files-mid-turn-2026-11-25.md).
#[tokio::test]
async fn a_made_file_is_the_conversations_as_its_call_ends() {
    let (state, pool) = test_chat_with_pool();
    let (state, line, session) = chat_with(state).await;
    line.have_file("file_made", b"\x1aE\xdf\xa3webm");
    let made = json!([{"id": "file_made", "name": "download.webm", "mime": "video/webm", "size": 8, "kind": "video"}]);
    line.plan(vec![
        started(),
        event("tool_start", json!({"tool": "yt_dlp_download", "label": "yt_dlp_download", "detail": "", "call_id": "c1", "step": 1})),
        event("tool_end", json!({"ok": true, "tool": "yt_dlp_download", "call_id": "c1", "step": 1, "content": "作ったファイル", "operation_result": {"action": "yt_dlp_download", "generated": made}})),
        Step::Call(json!({"type": "host_tool_call", "call_id": "c2", "name": "list_chat_files", "arguments": {}, "phase": "execute"})),
        event("files", json!({"files": [{"id": "file_made", "object": "file", "bytes": 8, "created_at": 1, "expires_at": 2, "filename": "download.webm", "purpose": "output", "mime_type": "video/webm", "kind": "video", "sha256": "x"}], "not_kept": []})),
        ended("done", "落としました", json!([])),
    ]);

    let events = run_turn(&state, request(&session, "動画を落として")).await;

    let listed = line.answer_of("c2").expect("the engine was answered");
    assert!(listed["content"].as_str().unwrap().contains("download.webm"), "the next call finds it: {listed}");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    let ours: Vec<&str> = rows[1].attachments.iter().map(|file| file.id.as_str()).collect();
    assert_eq!(ours.len(), 1, "brought once");
    let shown = events.iter().find(|event| event["type"] == "tool_result" && event["tool"] == "yt_dlp_download").expect("the call's line");
    assert_eq!(shown["generated"][0]["id"], ours[0], "drawn on its own line under our id: {shown}");
    assert!(events.iter().all(|event| event["tool"] != "files"), "no second card at the end");
    assert!(pool.join("ai-chat-attachments").join(&session).join(ours[0]).exists());
    let _ = std::fs::remove_dir_all(&pool);
}

/// A web search's thumbnails come into the conversation under the ids the
/// search's result names, so the grid draws them after the engine's copies run
/// out; they are no files to show, and one that does not come is no file lost
/// (chat-search-thumbnails-2026-11-25.md).
#[tokio::test]
async fn a_searchs_thumbnails_are_kept_under_their_own_ids() {
    let (state, pool) = test_chat_with_pool();
    let (state, line, session) = chat_with(state).await;
    let thumb = "7d6a1f2e-0000-4000-8000-0000000000a1";
    line.have_file(thumb, b"RIFF\0\0\0\0WEBPVP8 ");
    let row = |id: &str, name: &str| json!({"id": id, "object": "file", "bytes": 16, "created_at": 1, "expires_at": 2, "filename": name, "purpose": "output", "mime_type": "image/webp", "kind": "image", "sha256": "x"});
    line.plan(vec![
        started(),
        event("files", json!({"files": [row(thumb, "search-thumbnail-1.webp"), row("7d6a1f2e-0000-4000-8000-0000000000a2", "search-thumbnail-2.webp")], "not_kept": []})),
        ended("done", "見つけました", json!([])),
    ]);

    let events = run_turn(&state, request(&session, "検索して")).await;

    assert!(events.iter().all(|event| event["tool"] != "files"), "no card of files, and no file lost: {events:?}");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!(rows[1].attachments.iter().map(|file| file.id.as_str()).collect::<Vec<_>>(), [thumb]);
    assert!(pool.join("ai-chat-attachments").join(&session).join(thumb).exists());
    let _ = std::fs::remove_dir_all(&pool);
}

/// A file a tool made that cannot be taken in (gone from the engine's store, or
/// no room on the disk) is said on the screen, and kept in the answer's trace:
/// the tool told the model it is on the screen (chat-large-tool-files-2026-11-25.md).
#[tokio::test]
async fn a_made_file_that_does_not_come_is_said_on_the_screen() {
    let (line, state, session) = fresh().await;
    line.plan(vec![
        started(),
        event(
            "files",
            json!({"files": [{"id": "file_gone", "object": "file", "bytes": 291352163u64, "created_at": 1, "expires_at": 2, "filename": "download.webm", "purpose": "output", "mime_type": "video/webm", "kind": "video", "sha256": "x"}], "not_kept": []}),
        ),
        ended("done", "ダウンロードしました", json!([])),
    ]);

    let events = run_turn(&state, request(&session, "動画を落として")).await;

    assert!(events.iter().all(|event| !(event["tool"] == "files" && event["type"] == "tool_result")), "nothing came");
    let said = events.iter().find(|event| event["tool"] == "files" && event["type"] == "tool_error").expect("the screen is told");
    assert!(said["error"].as_str().unwrap().contains("download.webm"), "{said}");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert!(rows[1].attachments.is_empty());
    let trace = rows[1].tool_trace.as_ref().and_then(Value::as_array).cloned().unwrap_or_default();
    assert!(trace.iter().any(|entry| entry["type"] == "tool_error" && entry["tool"] == "files"), "kept for a reload");
}

/// The browser's tools run in the user's browser on the server: where the machine has none (the
/// tests'), the call fails in words the model can pass on, and the engine is answered.
#[tokio::test]
async fn a_browser_call_without_a_browser_fails_in_words_the_model_can_use() {
    let (line, state, session) = fresh().await;
    line.plan(vec![
        started(),
        Step::Call(json!({"type": "host_tool_call", "call_id": "b1", "name": "browser_snapshot", "arguments": {}, "phase": "execute"})),
        ended("done", "見られませんでした", json!([])),
    ]);
    let events = run_turn(&state, request(&session, "開いて")).await;
    assert!(events.iter().all(|event| event["type"] != "browser_call"), "nothing is put to the screen");
    let answer = line.answer_of("b1").expect("the engine was answered");
    assert!(answer.to_string().contains("ブラウザを使えません"), "{answer}");
}

/// A page made in this turn is not in the conversation yet (it comes in at the turn's end):
/// `browser_preview_html` reads it from the chat server's store
/// (design-canvas-paper-and-preview-2026-11-23.md). One that is not there is refused before
/// the browser is asked; one that is goes to the browser (here, none).
#[tokio::test]
async fn a_page_made_in_this_turn_is_previewed_from_the_chat_servers_store() {
    let (line, state, session) = fresh().await;
    line.script.lock().files.insert("file_new".into(), b"<!doctype html><title>A4</title>".to_vec());
    line.plan(vec![
        started(),
        Step::Call(json!({"type": "host_tool_call", "call_id": "p1", "name": "browser_preview_html", "arguments": {"source_id": "chat:file_new"}, "phase": "execute"})),
        Step::Call(json!({"type": "host_tool_call", "call_id": "p2", "name": "browser_preview_html", "arguments": {"source_id": "chat:file_gone"}, "phase": "execute"})),
        ended("done", "見ました", json!([])),
    ]);
    run_turn(&state, request(&session, "確かめて")).await;
    let found = line.answer_of("p1").unwrap();
    assert!(found.to_string().contains("ブラウザを使えません"), "the page was found and the browser asked: {found}");
    let gone = line.answer_of("p2").unwrap();
    assert!(gone.to_string().contains("file_gone' が見つかりません"), "{gone}");
}

/// The card for a click only approves: the click runs in the turn that follows.
#[tokio::test]
async fn a_click_card_only_approves() {
    let (line, state, session) = fresh().await;
    // A page of example.com is open in the conversation's browser: the card is that site's.
    let host = FsHost::for_card(&state, BOB).with_page(Some(super::browser_host::PageSeen { host: "example.com".to_string(), ..Default::default() }));
    let call = |phase, operation_ref: Option<&str>| HostToolCall { call_id: "k1".into(), name: "browser_click".into(), arguments: json!({"ref_id": "e3"}), phase, operation_ref: operation_ref.map(str::to_string) };
    let HostToolOutcome::Preview { operation_ref, card } = host.call(call(HostPhase::Preview, None)).await else { panic!("a card") };
    assert_eq!(card.kind.as_deref(), Some("browser_click"));
    let operation_ref = operation_ref.expect("a mark");
    let approved = host.call(call(HostPhase::Execute, Some(&operation_ref))).await;
    assert!(matches!(&approved, HostToolOutcome::Done { content, .. } if content.contains("承認")), "{approved:?}");
    // The page is not asked about a bad element before it is asked at all.
    let bad = host.call(HostToolCall { arguments: json!({}), ..call(HostPhase::Preview, None) }).await;
    assert!(matches!(bad, HostToolOutcome::Failed { .. }), "{bad:?}");
    drop((line, session));
}

/// The composer's full access reaches the engine as `approval_mode: full`, and the
/// request is held to the setting (chat-full-access-no-questions-2026-11-21.md).
#[test]
fn full_access_is_sent_as_the_approval_mode() {
    let full = ChatRequest { permission_mode: Some(" Full ".to_string()), auto_approve_kinds: vec![" a ".to_string()], ..Default::default() };
    assert_eq!(Approval::of(&full, true, true, &[]), Approval { full_access: true, always_allow: vec!["a".to_string()], unattended: None, places: None });
    assert!(!Approval::of(&full, false, true, &[]).full_access, "the setting off");
    assert_eq!(Approval::of(&full, true, false, &[]), Approval { full_access: false, always_allow: Vec::new(), unattended: None, places: None });
    assert!(!Approval::of(&ChatRequest::default(), true, true, &[]).full_access);
}

/// A schedule's run is unattended with its owner's places, under the same two
/// switches as full access; a client cannot ask for it
/// (schedule-unattended-access-2026-11-28.md).
#[test]
fn a_schedules_run_is_unattended_and_a_client_cannot_ask_for_it() {
    let run = ChatRequest { unattended: Some(vec!["/notes".to_string()]), permission_mode: Some("full".to_string()), ..Default::default() };
    assert_eq!(Approval::of(&run, true, true, &[]), Approval { full_access: false, always_allow: Vec::new(), unattended: Some(vec!["/notes".to_string()]), places: None });
    assert_eq!(Approval::of(&run, false, true, &[]).unattended, None, "the admin's switch off: every card asks");
    assert_eq!(Approval::of(&run, true, false, &[]).unattended, None, "a line that may not skip");
    let asked: ChatRequest = serde_json::from_value(json!({"text": "x", "unattended": ["/"], "permission_mode": "unattended"})).unwrap();
    assert_eq!(asked.unattended, None, "the field is the server's");
    assert_eq!(Approval::of(&asked, true, true, &[]), Approval { full_access: false, always_allow: Vec::new(), unattended: None, places: None });
    let rules = Default::default();
    let body_of = |unattended: Option<&[String]>| {
        super::chat_turn::turn_body(&super::chat_turn::TurnShape {
            model: "m", end_user: "u", messages: Vec::new(), text: "t", files: &[], notes: &[], tools: &[], builtin: None, full_access: false, always_allow: &[], unattended, places: None,
            instructions: "", app_prompt: &rules, memory: None, language: Default::default(), thinking: None, thinking_level: None,
        })
    };
    let places = ["/notes".to_string()];
    let body = body_of(Some(&places));
    assert_eq!((body["approval_mode"].as_str(), body["writable_places"].clone()), (Some("unattended"), json!(["/notes"])));
    let none = body_of(Some(&[]));
    assert_eq!((none["approval_mode"].as_str(), none.get("writable_places")), (Some("unattended"), None));
    assert_eq!(body_of(None)["approval_mode"], "ask");
}

/// A conversation's places ride an asking turn, under the same two switches as
/// full access; full access has no need of them (Issue #28).
#[test]
fn a_conversations_places_ride_an_asking_turn() {
    let places = ["/notes".to_string()];
    let ask = ChatRequest::default();
    assert_eq!(Approval::of(&ask, true, true, &places).places, Some(vec!["/notes".to_string()]));
    assert_eq!(Approval::of(&ask, false, true, &places).places, None, "the admin's switch off");
    assert_eq!(Approval::of(&ask, true, false, &places).places, None, "a line that may not skip");
    let full = ChatRequest { permission_mode: Some("full".to_string()), ..Default::default() };
    assert_eq!(Approval::of(&full, true, true, &places).places, None);
    let rules = Default::default();
    let body = super::chat_turn::turn_body(&super::chat_turn::TurnShape {
        model: "m", end_user: "u", messages: Vec::new(), text: "t", files: &[], notes: &[], tools: &[], builtin: None, full_access: false, always_allow: &[], unattended: None, places: Some(&places),
        instructions: "", app_prompt: &rules, memory: None, language: Default::default(), thinking: None, thinking_level: None,
    });
    assert_eq!((body["approval_mode"].as_str(), body["writable_places"].clone()), (Some("ask"), json!(["/notes"])));
}

/// chat-context-compaction-2026-12-13.md: the summary a turn made is kept for
/// the rows it covers, said on the screen as it is made and in the trace when
/// it is done, and the next turn is sent it with the turns after it alone.
#[tokio::test]
async fn a_summary_the_engine_made_is_kept_and_sent_with_the_turns_after_it() {
    let (line, state, session) = fresh().await;
    let first = json!([{"role": "user", "content": "表を作って"}, {"role": "assistant", "content": "作りました"}]);
    let second = json!([{"role": "user", "content": "続けて"}, {"role": "assistant", "content": "続けました"}]);
    line.plan(vec![started(), ended("done", "作りました", first)]);
    run_turn(&state, request(&session, "表を作って")).await;
    let mut end = ended("done", "続けました", second.clone());
    if let Step::Say(event) = &mut end {
        event["compaction"] = json!({"summary": "- 表を作った", "summarized": 2});
    }
    line.plan(vec![started(), event("status", json!({"stage": "compacting"})), end]);
    let events = run_turn(&state, request(&session, "続けて")).await;

    assert!(events.iter().any(|event| event["type"] == "status" && event["stage"] == "compacting"), "{events:?}");
    let shown = events.iter().find(|event| event["tool"] == "compact_history").expect("the summary in the trace");
    assert_eq!(shown["content"], "- 表を作った");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert!(rows[3].tool_trace.as_ref().unwrap().to_string().contains("compact_history"), "kept with the answer");

    line.plan(vec![started(), ended("done", "はい", json!([]))]);
    run_turn(&state, request(&session, "次")).await;
    let asked = line.started();
    let body = &asked[2].1;
    assert_eq!(body["summary"], "- 表を作った", "{body}");
    assert_eq!(body["messages"], second, "only the turn after what the summary covers");
    assert!(body.get("held_back").is_none());
}
