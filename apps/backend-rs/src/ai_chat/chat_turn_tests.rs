//! The chat's turn on the chat server, against a stand-in that plays the chat
//! server's side of the turn API (`fake_chat_server`): the user's short token,
//! the files' tools answering the chat server's calls, the cards and their
//! decisions, what is kept for the next turn, the files in and out, the stop,
//! and the stream taken up again.

use super::chat_cards::{keep, CardRecord};
use super::chat_turn::Control;
use super::fake_chat_server::{FakeChatServer, Step, ROUTER_TOKEN, TOKEN};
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

/// The turn's end, with what the chat server would hand back to be kept.
fn ended(status: &str, answer: &str, transcript: Value) -> Step {
    event(
        "turn_end",
        json!({"status": status, "answer": answer, "thinking": "", "transcript_append": transcript, "operations": [], "sources": [], "presented_files": [],
               "todos": [], "context_usage": {"prompt_tokens": 12, "completion_tokens": 3, "context_length": 8192}, "row": "gemma"}),
    )
}

/// `/bob`, which uid `BOB` owns, in a chat that asks `fake`.
async fn chat_with(fake: &FakeChatServer, state: ServerChat) -> (ServerChat, String) {
    // The chat server, and AI-Router (asked for a picture's words): the stand-in is both, by the token.
    state
        .app
        .settings
        .save(&crate::common::settings::SettingsLayer {
            ai_chat_url: Some(crate::common::settings::ServiceUrl::new(&fake.url)),
            ai_chat_token: Some(TOKEN.to_string()),
            ai_router_url: Some(fake.url.clone()),
            ai_router_token: Some(ROUTER_TOKEN.to_string()),
            ..Default::default()
        })
        .unwrap();
    serve(&state, fake);
    let mut folder = make_inode(100, ROOT_INODE, "bob", FileKind::Directory, BOB);
    folder.acl.entries.insert("*".into(), vec![Permission::Read, Permission::Execute]);
    state.app.metadata.save_inode(Arc::new(folder)).unwrap();
    state.app.metadata.link_child(ROOT_INODE, "bob", 100).unwrap();
    let session = state.app.ai_chat_store.create_session(BOB, None, None).unwrap();
    (state, session.id)
}

/// What the liveness round would have found: the stand-in's capabilities, as the app's token is told them.
fn serve(state: &ServerChat, fake: &FakeChatServer) {
    let capabilities = serde_json::from_value(fake.script.lock().capabilities.clone()).unwrap();
    state.liveness.set_chat_server(crate::services::chat_server::ChatServerState::answered(capabilities));
}

async fn fresh() -> (FakeChatServer, ServerChat, String) {
    let fake = FakeChatServer::start().await;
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

/// The turn is asked of the chat server under a token made for the conversation,
/// the screen is sent the events it reads and the closing ones the chat server does
/// not make, the rows hold the answer and what the chat server handed back, and the
/// next turn is given that, as it came.
#[tokio::test]
async fn a_turn_is_asked_of_the_chat_server_and_what_it_hands_back_is_kept() {
    let (fake, state, session) = fresh().await;
    let kept = json!([{"role": "user", "content": "ユーザー依頼:\nこんにちは"}, {"role": "assistant", "content": "はい", "wire_blocks": [{"type": "thinking", "signature": "sig"}]}]);
    fake.plan(vec![started(), said("は"), said("い"), ended("done", "はい", kept.clone())]);

    let events = run_turn(&state, request(&session, "こんにちは")).await;

    let kinds = types(&events);
    assert_eq!(kinds.first(), Some(&"session"), "the rows are opened before the first token: {kinds:?}");
    assert_eq!(&kinds[kinds.len() - 2..], ["metadata", "done"], "{kinds:?}");
    assert_eq!(kinds.iter().filter(|kind| **kind == "draft_token").count(), 2);
    assert_eq!(events[0]["row_id"], "gemma", "the row the chat server said answered");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!(rows.iter().map(|row| row.role).collect::<Vec<_>>(), [MessageRole::User, MessageRole::Assistant]);
    assert_eq!((rows[1].content.as_str(), rows[1].status), ("はい", MessageStatus::Complete));
    assert_eq!(rows[1].row_id.as_deref(), Some("gemma"));

    let asked = fake.started();
    assert_eq!(asked[0].0, "turns");
    let body = &asked[0].1;
    assert_eq!(body["model"], "gemma");
    assert_eq!(body["input"]["text"], "こんにちは", "the chat server labels the user's words: a message of nothing else is not labelled twice");
    assert!(body["tools"].as_array().unwrap().iter().any(|tool| tool["name"] == "read_file"), "the files' tools are ours to run");
    assert!(body["app_prompt"]["identity"].as_str().unwrap().contains("RAG"), "the app says what it is, in the rules");
    assert!(body["app_prompt"]["rules"].as_array().unwrap().iter().any(|rule| rule.as_str().unwrap().contains("read_file")), "and how its tools are used");
    assert_eq!(body["instructions"], "", "what the user wrote of their own is all that is in `instructions`");
    assert_eq!(body["approval_mode"], "ask");
    assert_eq!(body["end_user"], BOB.to_string(), "the turn names the user it is for");
    assert_eq!(body["always_allow"], json!([]));
    assert!(body.get("builtin").is_none(), "the policy says nothing: the token's own tools");
    {
        let script = fake.script.lock();
        assert_eq!(script.end_users, [BOB.to_string()], "one user, one end user");
        assert_eq!(script.tokens[0], format!("Bearer aics_1.{BOB}.1"), "asked under the user's short token");
        assert_eq!(script.token_requests[0]["end_user"], BOB.to_string());
        // The app's own token makes the short token and asks nothing of a turn.
        let by_app: Vec<&str> = script.seen.iter().filter(|(_, token)| token == TOKEN).map(|(route, _)| route.as_str()).collect();
        assert_eq!(by_app, ["session-tokens"], "{:?}", script.seen);
        assert!(script.seen.iter().all(|(_, token)| token != ROUTER_TOKEN), "AI-Router's token is not sent to the chat server's routes");
    }

    // The next turn is given what the chat server handed back, whole.
    fake.plan(vec![started(), ended("done", "二つ目", json!([{"role": "user", "content": "続き"}, {"role": "assistant", "content": "二つ目"}]))]);
    run_turn(&state, request(&session, "続けて")).await;
    assert_eq!(fake.started()[1].1["messages"], kept, "the calls and the thinking's signatures are sent back as they were");
}

/// A chat server that will not make the user's short token is not asked for the
/// turn at all: there is no turn of a user's under the app's own token, which
/// may name any user. The user is told the chat server's code, and nothing is
/// started or sent in the app's name.
#[tokio::test]
async fn a_chat_server_that_will_not_make_the_short_token_is_not_asked_for_the_turn() {
    for (status, code, said_of) in [
        (429, Some("too_many_session_tokens"), "too_many_session_tokens"),
        (400, Some("invalid_end_user"), "invalid_end_user"),
        (401, Some("invalid_token"), "トークンを受け付けません"),
        // Something in between answers with no code of the chat server's.
        (404, None, "HTTP 404"),
    ] {
        let (fake, state, session) = fresh().await;
        fake.script.lock().session_token_refusal = Some((status, code));
        fake.plan(vec![started(), ended("done", "はい", json!([]))]);

        let events = run_turn(&state, request(&session, "こんにちは")).await;

        let words: String = events.iter().filter_map(|event| event["content"].as_str()).collect();
        assert!(words.contains("エラー") && words.contains(said_of), "{status}: the user is told the code: {words}");
        assert!(!words.contains("127.0.0.1") && !words.contains(TOKEN), "{status}: neither the address nor the token: {words}");
        assert_eq!(types(&events).last(), Some(&"done"));
        let script = fake.script.lock();
        assert!(script.started.is_empty(), "{status}: no turn is started under the app's token: {:?}", script.started);
        assert!(script.tokens.is_empty() && script.uploads.is_empty(), "{status}: nothing is sent in the app's name");
        assert!(script.turns.len() == 1, "{status}: the planned turn is left unplayed");
    }
}

/// With no chat server set there is no chat: the turn says what to set, and
/// nothing is asked of anyone. One of the two settings alone is none.
#[tokio::test]
async fn without_a_chat_server_the_turn_says_so() {
    let (fake, state, session) = fresh().await;
    for layer in [
        crate::common::settings::SettingsLayer { ai_chat_url: Some(Default::default()), ..Default::default() },
        crate::common::settings::SettingsLayer { ai_chat_url: Some(crate::common::settings::ServiceUrl::new(&fake.url)), ai_chat_token: Some(String::new()), ..Default::default() },
    ] {
        state.app.settings.save(&layer).unwrap();
        let events = run_turn(&state, request(&session, "こんにちは")).await;
        assert!(events[0]["content"].as_str().unwrap().contains("チャットサーバーがつながっていません"), "{events:?}");
        assert_eq!(types(&events).last(), Some(&"done"));
    }
    assert!(fake.script.lock().seen.is_empty(), "AI-Router's token does not stand in for the chat server's");
    assert!(state.app.ai_chat_store.list_messages(&session).unwrap().is_empty());
}

/// One user's turn is asked under that user's token and no other's: two users'
/// turns are two tokens, each naming its own user, and their files are put
/// there under their own.
#[tokio::test]
async fn each_users_turn_is_asked_under_that_users_token() {
    const ALICE: u32 = 12001;
    let (fake, state, session) = fresh().await;
    let hers = state.app.ai_chat_store.create_session(ALICE, None, None).unwrap().id;
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    run_turn(&state, request(&session, "こんにちは")).await;
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    let (tx, _rx) = mpsc::channel(512);
    super::chat_turn::run(state.clone(), ALICE, request(&hers, "こんにちは"), None, tx, Control { stop: tokio_util::sync::CancellationToken::new(), alive: None }).await;
    let script = fake.script.lock();
    assert_eq!(script.tokens, [format!("Bearer aics_1.{BOB}.1"), format!("Bearer aics_1.{ALICE}.2")]);
    assert_eq!((script.started[0].1["end_user"].as_str(), script.started[1].1["end_user"].as_str()), (Some("12000"), Some("12001")));
}

/// A short token the chat server stops taking in the middle of things is made
/// anew, once, and the call is made again under it: the turn starts.
#[tokio::test]
async fn a_short_token_that_ended_is_made_anew_and_the_turn_starts() {
    let (fake, state, session) = fresh().await;
    fake.plan(vec![started(), ended("done", "一つ目", json!([]))]);
    run_turn(&state, request(&session, "一")).await;
    fake.script.lock().dead_tokens.push(format!("aics_1.{BOB}.1"));
    fake.plan(vec![started(), ended("done", "二つ目", json!([]))]);
    let events = run_turn(&state, request(&session, "二")).await;
    assert!(!events.iter().any(|event| event["content"].as_str().is_some_and(|text| text.contains("エラー"))), "{events:?}");
    let script = fake.script.lock();
    assert_eq!(script.end_users.len(), 2, "one new token");
    assert_eq!(script.tokens.last().unwrap(), &format!("Bearer aics_1.{BOB}.2"));
}

/// "Full access" and "always allow" are sent only when all of them let it: the
/// user asked, the app's switch is on (for full access), and the chat server's
/// token for the user skips confirmations. Without the last, the turn is asked
/// as one that asks (the chat server would refuse it whole otherwise).
#[tokio::test]
async fn confirmations_are_skipped_only_when_the_chat_server_lets_the_token() {
    use super::chat_turn::Approval;
    let asked = ChatRequest { permission_mode: Some("full".into()), auto_approve_kinds: vec![" host:app:write_file ".into(), "".into()], ..Default::default() };
    assert_eq!(Approval::of(&asked, true, true), Approval { full_access: true, always_allow: vec!["host:app:write_file".into()] });
    assert_eq!(Approval::of(&asked, false, true), Approval { full_access: false, always_allow: vec!["host:app:write_file".into()] }, "the app's switch is for full access");
    assert_eq!(Approval::of(&asked, true, false), Approval { full_access: false, always_allow: Vec::new() }, "a token that does not skip sends neither");
    assert_eq!(Approval::of(&ChatRequest::default(), true, true), Approval { full_access: false, always_allow: Vec::new() }, "not asked for is not sent");

    // The app's token may skip: the user's token is made to, and the turn asks for it.
    let (fake, state, session) = fresh().await;
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    let mut full = request(&session, "やって");
    full.permission_mode = Some("full".into());
    full.auto_approve_kinds = vec!["host:app:write_file".into()];
    run_turn(&state, full.clone()).await;
    {
        let script = fake.script.lock();
        assert_eq!(script.token_requests[0]["narrow"], json!({"skip_confirmation": true}));
        assert_eq!((script.started[0].1["approval_mode"].as_str(), &script.started[0].1["always_allow"]), (Some("full"), &json!(["host:app:write_file"])));
    }

    // The app's token may not: the user's token is made without, and the turn asks card by card.
    let (fake, state, session) = fresh().await;
    fake.script.lock().capabilities["token"]["skip_confirmation"] = json!(false);
    serve(&state, &fake);
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    full.session_id = Some(session.clone());
    let events = run_turn(&state, full.clone()).await;
    assert!(!events.iter().any(|event| event["content"].as_str().is_some_and(|text| text.contains("エラー"))), "the turn runs: {events:?}");
    {
        let script = fake.script.lock();
        assert_eq!(script.token_requests[0]["narrow"], json!({"skip_confirmation": false}));
        assert_eq!((script.started[0].1["approval_mode"].as_str(), &script.started[0].1["always_allow"]), (Some("ask"), &json!([])));
    }

    // What this app last heard is stale (the app's token no longer skips): the
    // user's token is made without all the same, and the turn asks.
    let (fake, state, session) = fresh().await;
    fake.script.lock().capabilities["token"]["skip_confirmation"] = json!(false);
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    full.session_id = Some(session);
    run_turn(&state, full).await;
    let script = fake.script.lock();
    assert_eq!(script.token_requests.iter().map(|body| body["narrow"]["skip_confirmation"].clone()).collect::<Vec<_>>(), [json!(true), json!(false)]);
    assert_eq!(script.started[0].1["approval_mode"], "ask");
}

/// The settings' policy narrows the chat server's own tools by the turn's
/// `builtin`, and never puts a name of the app's own tools in it.
#[tokio::test]
async fn the_policy_narrows_the_chat_servers_tools_by_builtin() {
    let (fake, state, session) = fresh().await;
    let mut layer = state.app.settings.stored();
    layer.ai_tool_policy = Some(serde_json::from_value(json!({"providers": {"builtin:web": false, "app:photos": false}, "tools": {"read_file": true}})).unwrap());
    state.app.settings.save(&layer).unwrap();
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    run_turn(&state, request(&session, "こんにちは")).await;
    let body = fake.started()[0].1.clone();
    assert_eq!(body["builtin"], json!(["builtin:media"]));
    let offered: Vec<&str> = body["tools"].as_array().unwrap().iter().filter_map(|tool| tool["name"].as_str()).collect();
    assert!(offered.contains(&"read_file") && !offered.contains(&"photo_search"), "the app's own classes cut the app's tools: {offered:?}");
}

/// A file's text written into a call's arguments is said to be drafted, by the
/// three tools that do it and no other; and no tool's schema offers `filename`.
#[tokio::test]
async fn the_tools_that_write_a_files_text_say_they_draft() {
    let (fake, state, session) = fresh().await;
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    run_turn(&state, request(&session, "こんにちは")).await;
    let body = fake.started()[0].1.clone();
    let tools = body["tools"].as_array().unwrap();
    let mut drafting: Vec<&str> = tools.iter().filter(|tool| tool["drafts"] == true).filter_map(|tool| tool["name"].as_str()).collect();
    drafting.sort_unstable();
    assert_eq!(drafting, ["edit_file_lines", "edit_file_replace", "write_file"]);
    for tool in tools {
        assert!(tool["input_schema"]["properties"].get("filename").is_none(), "{}", tool["name"]);
        let changes = ["edit_file_lines", "edit_file_replace", "write_file", "move_file", "delete_file", "create_directory", "save_chat_files"].contains(&tool["name"].as_str().unwrap());
        assert_eq!(tool["approval"] == "always" && tool["preview"] == true, changes, "a tool that changes files is a card this app makes: {}", tool["name"]);
    }
    let copy = tools.iter().find(|tool| tool["name"] == "copy_to_chat").expect("offered");
    assert_eq!((copy["reads"].as_bool(), copy["approval"].as_str()), (Some(true), Some("none")), "it brings the user's data into the conversation");
}

/// `copy_to_chat` hands a file of the folders to the conversation: one the user
/// can read is put in the chat server's store under the user's token and named
/// in the answer's `files`; one of another user's, a folder, a file past the
/// chat server's limit and a path that is not there hand nothing.
#[tokio::test]
async fn a_file_of_the_folders_is_handed_to_the_conversation_as_the_users() {
    let fake = FakeChatServer::start().await;
    let (state, pool) = test_chat_with_pool();
    let (state, session) = chat_with(&fake, state).await;
    let ctx = crate::fsops::OpCtx::user(BOB, crate::fsops::Source::Chat);
    let csv = pool.join("data.csv");
    std::fs::write(&csv, b"a,b\n1,2\n").unwrap();
    state.app.files.create_unique(&ctx, 100, "data.csv", crate::fsops::Origin::Kept(&csv)).await.unwrap();
    // Someone else's, in a folder BOB cannot enter.
    let mut private = make_inode(200, ROOT_INODE, "alice", FileKind::Directory, 12001);
    private.mode = 0o700;
    state.app.metadata.save_inode(Arc::new(private)).unwrap();
    state.app.metadata.link_child(ROOT_INODE, "alice", 200).unwrap();
    let secret = pool.join("secret.csv");
    std::fs::write(&secret, b"secret").unwrap();
    state.app.files.create_unique(&crate::fsops::OpCtx::user(12001, crate::fsops::Source::Chat), 200, "secret.csv", crate::fsops::Origin::Kept(&secret)).await.unwrap();

    let call = |id: &str, targets: Value| Step::Call(json!({"type": "host_tool_call", "call_id": id, "name": "copy_to_chat", "arguments": {"targets": targets}, "phase": "execute"}));
    fake.plan(vec![
        started(),
        call("c1", json!(["/bob/data.csv", "/alice/secret.csv", "/bob", "/bob/none.csv"])),
        call("c2", json!(["/alice/secret.csv"])),
        ended("done", "渡しました", json!([])),
    ]);
    run_turn(&state, request(&session, "この CSV を図にして")).await;

    let handed = fake.answer_of("c1").unwrap();
    assert_eq!(handed["status"], "done", "{handed}");
    let ids = handed["files"].as_array().unwrap();
    assert_eq!(ids.len(), 1, "the one the user can read: {handed}");
    let content = handed["content"].as_str().unwrap();
    assert!(content.contains("/bob/data.csv") && content.contains("/alice/secret.csv: path not found"), "a name the user cannot see is not there: {content}");
    assert_eq!(handed["sources"][0]["id"], handed["sources"][0]["id"].as_str().unwrap(), "the file of the app's, by its id");
    let refused = fake.answer_of("c2").unwrap();
    assert_eq!(refused["status"], "failed", "{refused}");
    {
        let script = fake.script.lock();
        assert_eq!(script.uploads, [("data.csv".to_string(), 8)], "the other user's bytes went nowhere");
        assert_eq!(script.upload_holders, [(format!("aics_1.{BOB}.1"), "data.csv".to_string())], "put there as the turn's user");
        assert_eq!(script.files[ids[0].as_str().unwrap()], b"a,b\n1,2\n");
    }

    // Past what the chat server takes for one file: not sent at all.
    fake.script.lock().capabilities["token"]["max_file_bytes"] = json!(4);
    serve(&state, &fake);
    fake.plan(vec![started(), call("c3", json!(["/bob/data.csv"])), ended("done", "", json!([]))]);
    run_turn(&state, request(&session, "もう一度")).await;
    assert!(fake.answer_of("c3").unwrap()["message"].as_str().unwrap().contains("大きすぎます"));
    assert_eq!(fake.script.lock().uploads.len(), 1);
    let _ = std::fs::remove_dir_all(&pool);
}

/// An event that comes twice (the stream was followed again from an earlier
/// number) is taken once: a call of a tool of ours is run and answered once.
#[tokio::test]
async fn a_call_that_comes_twice_is_run_once() {
    let (fake, state, session) = fresh().await;
    let call = json!({"type": "host_tool_call", "call_id": "c1", "name": "list_files", "arguments": {"path": "/bob"}, "phase": "execute"});
    // The same event twice, under one number, as a follow from before it would bring it.
    let mut again = call.clone();
    again["seq"] = json!(1);
    // A second call after it, which is answered before the turn ends: a second run of the first would have answered by then too.
    let later = json!({"type": "host_tool_call", "call_id": "c2", "name": "list_files", "arguments": {"path": "/bob"}, "phase": "execute"});
    fake.plan(vec![started(), Step::Call(call), Step::SayAs(again), Step::Call(later.clone()), Step::Call({ let mut third = later; third["call_id"] = json!("c3"); third }), ended("done", "見ました", json!([]))]);
    run_turn(&state, request(&session, "一覧")).await;
    assert_eq!(fake.script.lock().answers.iter().filter(|(id, _)| id == "c1").count(), 1);
}

/// What is asked of AI-Router for a user (a picture's words) is asked with the app's token for
/// AI-Router and the user in `X-AI-End-User`: each call names its own user, the chat server's
/// token never goes there, and a call that is refused is told in words.
#[tokio::test]
async fn a_pictures_words_are_asked_in_the_name_of_the_user_it_is_for() {
    let (fake, state, _session) = fresh().await;
    let capabilities: ai_router_client::Capabilities = serde_json::from_value(crate::services::fake_router::llm_capabilities()).unwrap();
    state.liveness.set_router(crate::services::ai_router::RouterState::answered(&fake.url, capabilities));
    for uid in [BOB, 1001, BOB] {
        super::router_vision::describe(&state, uid, b"png", "image/png", "what", Some("gemma")).await.unwrap();
    }
    {
        let script = fake.script.lock();
        let named: Vec<Option<&str>> = script.chat_end_users.iter().map(|name| name.as_deref()).collect();
        assert_eq!(named, [Some(format!("rag-user-{BOB}").as_str()), Some("rag-user-1001"), Some(format!("rag-user-{BOB}").as_str())], "each call names its own user, not the one before");
        assert!(script.seen.iter().filter(|(route, _)| route == "chat/completions").all(|(_, token)| token == ROUTER_TOKEN), "the app's token for AI-Router");
        assert!(script.seen.iter().all(|(route, _)| !route.starts_with("session-tokens")), "no token is made for a user: {:?}", script.seen);
    }

    // The router's limits are the app token's, shared by the server's users: the words say so, with the code.
    for code in ["too_many_running", "rate_limited", "queue_full"] {
        fake.script.lock().chat_refusal = Some((429, code));
        let error = super::router_vision::describe(&state, BOB, b"png", "image/png", "what", Some("gemma")).await.unwrap_err();
        assert!(error.contains(code) && error.contains("上限") && error.contains("しばらく"), "{error}");
    }
    // A router that cannot read the name says so, and nothing is made of it.
    fake.script.lock().chat_refusal = Some((400, "invalid_end_user"));
    let error = super::router_vision::describe(&state, BOB, b"png", "image/png", "what", Some("gemma")).await.unwrap_err();
    assert!(error.contains("invalid_end_user") && error.contains("利用者"), "{error}");
}

/// A turn that kept nothing (its stream was lost) is read from the rows' text,
/// and a row that holds the chat server's record is read from that.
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
    assert_eq!(roles, ["user", "assistant", "user", "assistant", "tool", "assistant", "user"], "the empty message the chat server left of a card's call is not given");
    assert_eq!(messages[0]["content"], "一つ目");
    assert_eq!(messages[2]["content"], "二つ目", "the record's own user message, not the row's");
}

/// The chat server asks for a tool of ours over the stream, and is answered by a
/// POST: the files' tools run here, as they always did.
#[tokio::test]
async fn the_files_tools_answer_the_chat_server_over_http() {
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

    let answer = fake.answer_of("c1").expect("the chat server was answered");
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
/// the follow-up carries gets the same run for the chat server's `Execute`, not a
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
    // What the click did is kept for the chat server's `Execute`, which is told it.
    let reference = fake.answer_of("c1").unwrap()["operation_ref"].as_str().unwrap().to_string();
    let ran = super::chat_cards::take_ran(&state, BOB, &reference).expect("the run is kept");
    assert!(matches!(&ran, HostToolOutcome::Done { .. }), "{ran:?}");
    super::chat_cards::keep_ran(&state, BOB, Some(&session), &reference, &ran);

    // The follow-up: the chat server asks for the same run, and is told what it did.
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
    assert_eq!(answers[1], serde_json::to_value(&ran).unwrap(), "the chat server is told what the click did, not a second run's");
    assert!(super::chat_cards::take_ran(&state, BOB, &reference).is_none(), "and it is told once");
    // The row the continuation adds to is the one that asked, and what it kept goes after.
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!(rows.iter().filter(|row| row.role == MessageRole::Assistant).count(), 1);
    let record = state.app.ai_chat_store.transcript_for_prompt(&session, i64::MAX, 40).unwrap();
    assert_eq!(record.len(), 4, "both turns' record, in order: {record:?}");
}

/// A card the user turns down is not run, and the chat server is told.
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

/// A card of the chat server's own tools (a web search) waits for the decision to
/// reach the chat server: the click only says yes.
#[tokio::test]
async fn a_card_of_the_chat_servers_own_tools_runs_when_the_decision_reaches_it() {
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
    assert!(fake.started().len() == 1, "and the chat server has not been asked yet");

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
    assert_eq!(fake.started().len(), 1, "the chat server was not asked");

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

/// The stop reaches the chat server, the turn ends with what it had said, and the
/// conversation keeps it as stopped.
#[tokio::test]
async fn the_stop_is_sent_to_the_chat_server_and_the_turn_keeps_what_was_said() {
    let (fake, state, session) = fresh().await;
    fake.plan(vec![started(), said("途中"), Step::UntilStopped, ended("stopped", "途中", json!([{"role": "user", "content": "長い話"}]))]);
    let (tx, mut rx) = mpsc::channel(512);
    let stop = tokio_util::sync::CancellationToken::new();
    let control = Control { stop: stop.clone(), alive: None };
    let turn = tokio::spawn(super::chat_turn::run(state.clone(), BOB, request(&session, "長い話"), None, tx, control));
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

/// The connection to the chat server breaks while the turn runs: the stream is
/// taken up again from the event after the last read, and the turn ends whole.
#[tokio::test]
async fn a_broken_stream_is_taken_up_again_from_where_it_was() {
    let (fake, state, session) = fresh().await;
    // The stream the turn was started on is cut after two events; the chat server
    // goes on and the rest is in its log.
    fake.plan(vec![started(), said("あ"), Step::Cut, said("い"), ended("done", "あい", json!([]))]);
    let events = run_turn(&state, request(&session, "続き")).await;
    assert_eq!(fake.script.lock().follows, [1], "from the event after the last one read (the numbers start at 0)");
    let texts: Vec<&str> = events.iter().filter(|event| event["type"] == "draft_token").filter_map(|event| event["content"].as_str()).collect();
    assert_eq!(texts, ["あ", "い"]);
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    assert_eq!((rows[1].content.as_str(), rows[1].status), ("あい", MessageStatus::Complete));
}

/// A recording the message carries goes to the chat server's store, under the id the
/// router gives it, which is the id it has in the conversation: the tools of
/// both sides name it the same.
#[tokio::test]
async fn a_recording_goes_to_the_chat_server_and_is_found_by_its_id() {
    let fake = FakeChatServer::start().await;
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
    let server_id = body["input"]["files"][0].as_str().unwrap().to_string();
    assert!(server_id.starts_with("file_"));
    drop(script);
    assert!(!body_text(&fake).contains(&server_id), "the chat server lists the file itself: this side does not list it again");
    let rows = state.app.ai_chat_store.list_messages(&session).unwrap();
    let ours = rows[0].attachments[0].id.clone();
    assert_ne!(ours, server_id, "the conversation's file keeps an id of ours");
    assert!(pool.join("ai-chat-attachments").join(&session).join(&ours).exists());
    // The model is told the chat server's id, and the tools of this side find the file by it.
    let files = state.chat_files.list(BOB, &session).unwrap();
    assert_eq!(files[0].row.id, server_id, "listed by the id the chat server knows it by");
    let found = state.chat_files.find_in(BOB, Some(&session), &server_id).unwrap().expect("found by the chat server's id");
    assert_eq!(found.0, session);
    assert!(state.chat_files.path_of(&session, &server_id).is_some(), "and its bytes are read by it");
    assert!(state.chat_files.find_in(BOB, Some(&session), &ours).unwrap().is_some(), "or by ours");
    let _ = std::fs::remove_dir_all(&pool);
}

fn body_text(fake: &FakeChatServer) -> String {
    fake.started()[0].1["input"]["text"].as_str().unwrap_or_default().to_string()
}

/// The files the chat server's tools made are copied into the conversation, under
/// their ids, on the answer's message.
#[tokio::test]
async fn the_files_the_chat_servers_tools_made_are_copied_into_the_conversation() {
    let fake = FakeChatServer::start().await;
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
    assert_eq!(state.chat_files.list(BOB, &session).unwrap()[0].row.id, "file_made", "the model names it by the chat server's id");
    assert!(state.chat_files.path_of(&session, "file_made").is_some());
    let _ = std::fs::remove_dir_all(&pool);
}

/// A chat server that cannot be asked is told as the answer, and nothing is
/// written: no row is left for a turn that never ran.
#[tokio::test]
async fn a_chat_server_that_does_not_answer_is_told_and_leaves_no_row() {
    let (_fake, state, session) = fresh().await;
    let mut layer = state.app.settings.stored();
    layer.ai_chat_url = Some(crate::common::settings::ServiceUrl::new("http://127.0.0.1:9/k-PATHKEY"));
    state.app.settings.save(&layer).unwrap();
    let events = run_turn(&state, request(&session, "こんにちは")).await;
    let words = events[0]["content"].as_str().unwrap();
    assert!(words.contains("チャットサーバーに届きません"), "{events:?}");
    assert!(!words.contains("127.0.0.1") && !words.contains("PATHKEY"), "the address is not told: {words}");
    assert_eq!(types(&events).last(), Some(&"done"));
    assert!(state.app.ai_chat_store.list_messages(&session).unwrap().is_empty());
}

/// A turn with no model chosen asks the chat server for the model the settings assign
/// to the chat, named as it is saved (a row's id or a bundle's name, as
/// `/v1/models` lists them). An id the chat server does not have, an old row id of the
/// app's own table, is not asked: the chat server's default is.
#[tokio::test]
async fn a_turn_without_a_choice_asks_the_assigned_model_as_saved() {
    let (fake, state, session) = fresh().await;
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
    // The chat server's default is its first bundle.
    assert_eq!(asked, ["gemma", "assistant", "assistant"]);
}

/// A picture is described by a model of the router's that takes images, asked
/// through its compatible chat, and a turn's row that takes them is shown the picture
/// itself.
#[tokio::test]
async fn a_picture_is_described_by_the_routers_model() {
    let (fake, state, _) = fresh().await;
    fake.script.lock().chat_text = "赤い四角です".to_string();
    let capabilities: ai_router_client::Capabilities = serde_json::from_value(crate::services::fake_router::llm_capabilities()).unwrap();
    state.liveness.set_router(crate::services::ai_router::RouterState::answered(&fake.url, capabilities));
    // Whether the turn's row takes a picture itself is the chat server's word of it.
    assert!(super::router_vision::takes_images(&state, Some("gemma")) && !super::router_vision::takes_images(&state, Some("elsewhere")) && !super::router_vision::takes_images(&state, None));

    let words = super::router_vision::describe(&state, BOB, b"\x89PNGx", "image/png", "何が写っていますか", Some("gemma")).await.unwrap();
    assert_eq!(words, "赤い四角です");
    let asked = fake.script.lock().chats[0].clone();
    assert_eq!(asked["model"], "gemma");
    assert!(fake.script.lock().seen.contains(&("chat/completions".to_string(), ROUTER_TOKEN.to_string())), "asked with AI-Router's token, not the chat server's");
    assert_eq!(fake.script.lock().chat_end_users, [Some(format!("rag-user-{BOB}"))], "for the user the picture is of");
    assert_eq!(asked["messages"][0]["content"][0]["text"], "何が写っていますか");
    assert!(asked["messages"][0]["content"][1]["image_url"]["url"].as_str().unwrap().starts_with("data:image/png;base64,"));
}

/// The chat server keeps one file for the same bytes of one user, so the id it gave may be
/// on a file of two conversations: each conversation finds its own.
#[tokio::test]
async fn one_server_id_on_files_of_two_conversations_finds_each_its_own() {
    let fake = FakeChatServer::start().await;
    let (state, pool) = test_chat_with_pool();
    let (state, first) = chat_with(&fake, state).await;
    let second = state.app.ai_chat_store.create_session(BOB, None, None).unwrap().id;
    let store = &state.app.ai_chat_store;
    for (session, id) in [(&first, "ours-1"), (&second, "ours-2")] {
        let (message, _) = store.append_message(session, BOB, MessageRole::User, "x", None, MessageStatus::Complete, false).unwrap();
        store.add_attachment_as(id, &message, 0, "image", "a.png", "image/png", 1, false, None).unwrap();
        store.set_server_file(id, "file_same").unwrap();
        assert!(state.chat_files.write_bytes(session, id, id.as_bytes()).await);
    }
    for (session, ours) in [(&first, "ours-1"), (&second, "ours-2")] {
        let (found_in, row) = state.chat_files.find_in(BOB, Some(session), "file_same").unwrap().unwrap();
        assert_eq!((found_in.as_str(), row.id.as_str()), (session.as_str(), "file_same"), "told as the chat server's");
        let path = state.chat_files.path_of(session, "file_same").expect("its own bytes");
        assert_eq!(std::fs::read(path).unwrap(), ours.as_bytes());
    }
    assert!(state.chat_files.find_in(2000, Some(&first), "file_same").unwrap().is_none(), "not another user's");
    let _ = std::fs::remove_dir_all(&pool);
}

/// An `Execute` that brings a mark runs only what this turn issued: a mark the
/// chat server made up runs nothing (in a turn that asks, with nothing always
/// allowed), nor does a mark of ours with other arguments, nor one of another
/// user's turn; the mark of this turn's own `Preview`, with its arguments, runs.
#[tokio::test]
async fn an_execute_runs_only_an_operation_this_turn_issued() {
    const ALICE: u32 = 12001;
    let (fake, state, session) = fresh().await;
    let call = |id: &str, phase: &str, target: &str| json!({"type": "host_tool_call", "call_id": id, "name": "create_directory", "arguments": {"target": target}, "phase": phase});
    let forged = |id: &str, target: &str, reference: Value| {
        let mut call = call(id, "execute", target);
        call["operation_ref"] = json!(reference.to_string());
        Step::Call(call)
    };
    fake.plan(vec![
        started(),
        forged("f1", "/bob/forged", json!({"kind": "create_directory"})),
        forged("f2", "/bob/forged", json!({"kind": "create_directory", "operation_id": "x", "target": {"path": "/bob/forged"}, "expected_absent": true})),
        Step::Call(call("p1", "preview", "/bob/mine")),
        // The mark of p1, with other arguments.
        Step::CallRef(call("e1", "execute", "/bob/other"), "p1".into()),
        // The mark of p1, as it was issued.
        Step::CallRef(call("e2", "execute", "/bob/mine"), "p1".into()),
        // And once: the same again runs nothing.
        Step::CallRef(call("e3", "execute", "/bob/mine"), "p1".into()),
        Step::Call(call("p2", "preview", "/bob/later")),
        ended("done", "", json!([])),
    ]);
    let body = run_turn(&state, request(&session, "作って")).await;
    assert!(!body.is_empty());
    assert_eq!(fake.started()[0].1["approval_mode"], "ask");
    for refused in ["f1", "f2", "e1", "e3"] {
        let answer = fake.answer_of(refused).unwrap();
        assert_eq!((answer["status"].as_str(), answer["retryable"].as_bool()), (Some("failed"), Some(false)), "{refused}: {answer}");
    }
    assert_eq!(fake.answer_of("e2").unwrap()["status"], "done");
    assert!(lookup_path(&state, "/bob/mine", BOB).is_ok(), "what was issued is made");
    assert!(lookup_path(&state, "/bob/forged", BOB).is_err() && lookup_path(&state, "/bob/other", BOB).is_err(), "nothing else is");

    // Another user's turn, with the mark of BOB's preview: nothing runs.
    let bobs = fake.answer_of("p2").unwrap()["operation_ref"].clone();
    let hers = state.app.ai_chat_store.create_session(ALICE, None, None).unwrap().id;
    let mut theirs = call("a1", "execute", "/bob/later");
    theirs["operation_ref"] = bobs;
    fake.plan(vec![started(), Step::Call(theirs), ended("done", "", json!([]))]);
    let (tx, _rx) = mpsc::channel(512);
    super::chat_turn::run(state.clone(), ALICE, request(&hers, "作って"), None, tx, Control { stop: tokio_util::sync::CancellationToken::new(), alive: None }).await;
    assert_eq!(fake.answer_of("a1").unwrap()["status"], "failed");
    assert!(lookup_path(&state, "/bob/later", BOB).is_err());
}

/// A tool the policy took out is refused when it is called by name, whatever the turn was offered.
#[tokio::test]
async fn a_tool_the_policy_took_out_is_refused_when_called() {
    let (fake, state, session) = fresh().await;
    let mut layer = state.app.settings.stored();
    layer.ai_tool_policy = Some(serde_json::from_value(json!({"tools": {"list_files": false}})).unwrap());
    state.app.settings.save(&layer).unwrap();
    fake.plan(vec![started(), Step::Call(json!({"type": "host_tool_call", "call_id": "c1", "name": "list_files", "arguments": {"path": "/bob"}, "phase": "execute"})), ended("done", "", json!([]))]);
    run_turn(&state, request(&session, "一覧")).await;
    let answer = fake.answer_of("c1").unwrap();
    assert!(answer["status"] == "failed" && answer["message"].as_str().unwrap().contains("方針"), "{answer}");
}

/// A policy that takes a provider of the chat server's out is not passed by
/// while what the chat server has is not known: the turn is not asked. A policy
/// that says nothing of the chat server's tools is asked as before.
#[tokio::test]
async fn a_policy_that_cannot_be_applied_refuses_the_turn() {
    let (fake, state, session) = fresh().await;
    let policy = |state: &ServerChat, policy: Value| {
        let mut layer = state.app.settings.stored();
        layer.ai_tool_policy = Some(serde_json::from_value(policy).unwrap());
        state.app.settings.save(&layer).unwrap();
    };
    // The chat server is set, and has said nothing yet.
    state.liveness.set_chat_server(crate::services::chat_server::ChatServerState::default());
    policy(&state, json!({"providers": {"builtin:web": false}}));
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    let events = run_turn(&state, request(&session, "こんにちは")).await;
    assert!(events[0]["content"].as_str().unwrap().contains("ai_tool_policy"), "{events:?}");
    assert!(fake.started().is_empty(), "the turn is not asked with all the token allows");
    policy(&state, json!({"providers": {"app:photos": false}, "tools": {"read_file": false}}));
    run_turn(&state, request(&session, "こんにちは")).await;
    assert_eq!(fake.started().len(), 1, "the app's own tools are cut here, whatever the chat server has");
    assert!(fake.started()[0].1.get("builtin").is_none());
}

/// A stream that broke before anything was read is followed from the first
/// event: the numbers start at 0, and "after 0" would pass over `turn_started`.
#[tokio::test]
async fn a_stream_that_gave_nothing_is_followed_from_the_first_event() {
    let (fake, state, session) = fresh().await;
    fake.plan(vec![Step::Cut, started(), said("あ"), ended("done", "あ", json!([]))]);
    let events = run_turn(&state, request(&session, "続き")).await;
    assert_eq!(fake.script.lock().follows, [u64::MAX], "no `after` at all");
    assert_eq!(types(&events).first(), Some(&"session"), "the turn's start was read: {events:?}");
    assert_eq!(state.app.ai_chat_store.list_messages(&session).unwrap()[1].content, "あ");
}

/// The session the turn was started from is looked at before every tool: once it
/// has ended, a call is not run and the turn is stopped (SD-42).
#[tokio::test]
async fn a_tool_is_not_run_after_the_session_ended() {
    let (fake, state, session) = fresh().await;
    fake.plan(vec![started(), Step::Call(json!({"type": "host_tool_call", "call_id": "c1", "name": "create_directory", "arguments": {"target": "/bob/late"}, "phase": "preview"})), Step::UntilStopped, ended("stopped", "", json!([]))]);
    let (tx, _rx) = mpsc::channel(512);
    let gone: super::runtime::SessionAlive = Arc::new(|| false);
    let control = Control { stop: tokio_util::sync::CancellationToken::new(), alive: Some(gone) };
    tokio::time::timeout(Duration::from_secs(30), super::chat_turn::run(state.clone(), BOB, request(&session, "作って"), None, tx, control)).await.expect("the turn ended");
    let script = fake.script.lock();
    assert!(script.answers.is_empty(), "the call was not answered: {:?}", script.answers);
    assert_eq!(script.stops, 1, "the chat server was told to stop");
}

/// The end of all of a user's sessions revokes the user's short tokens at the
/// chat server, under the app's token, and forgets the one kept here: the next
/// turn of theirs is asked under a new one. Another user's is left.
#[tokio::test]
async fn the_end_of_a_users_sessions_revokes_their_short_tokens() {
    const ALICE: u32 = 12001;
    let fake = FakeChatServer::start().await;
    let api = crate::api::test_support::test_state();
    let (state, session) = chat_with(&fake, api.chat_context()).await;
    let hers = state.app.ai_chat_store.create_session(ALICE, None, None).unwrap().id;
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    run_turn(&state, request(&session, "一")).await;
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    let (tx, _rx) = mpsc::channel(512);
    super::chat_turn::run(state.clone(), ALICE, request(&hers, "一"), None, tx, Control { stop: tokio_util::sync::CancellationToken::new(), alive: None }).await;

    crate::api::auth::end_sessions_of(&api, BOB).map(|_| ()).unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        while fake.script.lock().revoked_users.is_empty() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the chat server was asked to revoke");
    {
        let script = fake.script.lock();
        assert_eq!(script.revoked_users, [BOB.to_string()]);
        assert!(script.seen.contains(&("session-tokens/revoke-user".to_string(), TOKEN.to_string())), "under the app's token");
    }
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    run_turn(&state, request(&session, "二")).await;
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    let (tx, _rx) = mpsc::channel(512);
    super::chat_turn::run(state.clone(), ALICE, request(&hers, "二"), None, tx, Control { stop: tokio_util::sync::CancellationToken::new(), alive: None }).await;
    let script = fake.script.lock();
    assert_eq!(script.tokens[2..], [format!("Bearer aics_1.{BOB}.3"), format!("Bearer aics_1.{ALICE}.2")], "a new one for the user, the other's kept");
}

/// A card's id is its owner's: a card that comes under an id another user holds
/// does not replace that user's card.
#[tokio::test]
async fn a_card_under_another_users_id_does_not_replace_it() {
    let state = test_chat();
    let record = |turn: &str| CardRecord { operation_id: "op-same".into(), turn_id: turn.into(), server_kind: "web_search".into(), approval_key: "web_search".into(), host: None, questions: None };
    keep(&state, BOB, None, &record("turn_bob"));
    keep(&state, 12001, None, &record("turn_other"));
    assert!(super::chat_cards::take(&state, 12001, "op-same").is_err(), "not the other user's");
    assert_eq!(super::chat_cards::take(&state, BOB, "op-same").unwrap().0.turn_id, "turn_bob");
    // The owner's own, kept again, replaces the owner's.
    keep(&state, BOB, None, &record("turn_bob"));
    keep(&state, BOB, None, &record("turn_bob_2"));
    assert_eq!(super::chat_cards::take(&state, BOB, "op-same").unwrap().0.turn_id, "turn_bob_2");
}

/// The sweep below, in a process of its own: its logs are read through the
/// process's one subscriber, which no other test's thread shares or shadows (a
/// subscriber set for a thread misses lines while other tests run beside it).
#[test]
fn nothing_of_the_address_or_the_tokens_is_told_anywhere() {
    let output = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "ai_chat::chat_turn_tests::the_sweep_for_secrets_in_a_process_of_its_own", "--ignored", "--test-threads", "1", "--nocapture"])
        .output()
        .unwrap();
    let said = format!("{}{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
    assert!(output.status.success() && said.contains("1 passed"), "the sweep found something, or did not run:\n{said}");
}

/// What the sweep reads of the logs: every line any thread of the process writes.
#[derive(Clone, Default)]
struct LogBuffer(Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for LogBuffer {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for LogBuffer {
    type Writer = LogBuffer;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

/// The chat server's address has a key in its path and the token is a secret:
/// through turns that run, are refused, lose their token, cannot reach the
/// server and are redirected, neither they nor a user's short token are in what
/// the screen is sent, what the status and the settings screen are told, what
/// the logs say (at every level), or anything the database keeps outside the
/// settings' own table.
/// Run by `nothing_of_the_address_or_the_tokens_is_told_anywhere`, alone in its process.
#[tokio::test]
#[ignore = "run in a process of its own by nothing_of_the_address_or_the_tokens_is_told_anywhere"]
async fn the_sweep_for_secrets_in_a_process_of_its_own() {
    const PATH_KEY: &str = "k-PATHKEYzzPATHKEYzz";
    let logs = LogBuffer::default();
    let subscriber = tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_writer(logs.clone()).with_ansi(false).finish();
    tracing::subscriber::set_global_default(subscriber).expect("the process's one subscriber");

    let fake = FakeChatServer::start().await;
    let (state, pool) = test_chat_with_pool();
    let (state, session) = chat_with(&fake, state).await;
    let point_at = |url: String| {
        let mut layer = state.app.settings.stored();
        layer.ai_chat_url = Some(crate::common::settings::ServiceUrl::new(&url));
        state.app.settings.save(&layer).unwrap();
    };
    let mut told = String::new();
    let mut tell = |what: String| told.push_str(&what);

    // A turn that runs, with a tool of ours, a card, and a file.
    point_at(fake.url.clone());
    fake.plan(vec![
        started(),
        Step::Call(json!({"type": "host_tool_call", "call_id": "c1", "name": "list_files", "arguments": {"path": "/bob"}, "phase": "execute"})),
        Step::Call(json!({"type": "host_tool_call", "call_id": "c2", "name": "create_directory", "arguments": {"path": "/bob/new"}, "phase": "preview"})),
        Step::CardOf { call_id: "c2".into(), operation_id: "op-1".into() },
        ended("waiting_approval", "", json!([{"role": "user", "content": "x"}])),
    ]);
    tell(format!("{:?}", run_turn(&state, request(&session, "フォルダを作って")).await));
    // A start that is refused, a token that died, a token the server will not make.
    for refusal in [(403, "approval_mode_not_allowed"), (503, "router_unavailable"), (404, "model_not_found"), (500, "internal")] {
        fake.script.lock().refuse_start = Some(refusal);
        tell(format!("{:?}", run_turn(&state, request(&session, "もう一度")).await));
    }
    let dead: Vec<String> = fake.script.lock().end_users.iter().enumerate().map(|(at, user)| format!("aics_1.{user}.{}", at + 1)).collect();
    fake.script.lock().dead_tokens.extend(dead);
    fake.plan(vec![started(), ended("done", "はい", json!([]))]);
    tell(format!("{:?}", run_turn(&state, request(&session, "続き")).await));
    fake.script.lock().session_token_refusal = Some((401, Some("invalid_token")));
    state.chat.user_tokens.forget(&BOB.to_string());
    tell(format!("{:?}", run_turn(&state, request(&session, "続き")).await));
    fake.script.lock().session_token_refusal = None;

    // An address with a key in its path: unreachable, then one that redirects.
    point_at(format!("http://127.0.0.1:9/{PATH_KEY}"));
    tell(format!("{:?}", run_turn(&state, request(&session, "届かない")).await));
    let round = crate::services::chat_server::ask(&state.app, &state.liveness.chat_server()).await;
    tell(format!("{round:?} {} {}", serde_json::to_string(&round.status()).unwrap(), serde_json::to_string(&round.health()).unwrap()));
    let redirecting = {
        let target = format!("{}/v1/session-tokens", fake.url);
        let app = axum::Router::new().fallback(move || {
            let target = target.clone();
            async move { axum::response::IntoResponse::into_response((axum::http::StatusCode::TEMPORARY_REDIRECT, [("location", target)])) }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/{PATH_KEY}")
    };
    let seen_before = fake.script.lock().seen.len();
    point_at(redirecting);
    tell(format!("{:?}", run_turn(&state, request(&session, "よそへ")).await));
    assert_eq!(fake.script.lock().seen.len(), seen_before, "the token did not follow the redirect");
    let round = crate::services::chat_server::ask(&state.app, &state.liveness.chat_server()).await;
    tell(format!("{round:?} {}", serde_json::to_string(&round.status()).unwrap()));

    // What the screens are told.
    state.liveness.set_chat_server(round);
    tell(serde_json::to_string(&status_payload(&state).await).unwrap());
    tell(format!("{:?}", super::capabilities_payload(&state).map(|capabilities| serde_json::to_string(&capabilities).unwrap())));
    tell(format!("{:?} {:?}", super::chat_line::chat_line(&state, BOB), state.chat.user_tokens.get(&crate::services::chat_server::configured(&state.app.clients, &state.settings.current()).unwrap(), "nobody", false).await));
    tell(state.app.ai_chat_store.dump_all_but_settings());
    let logged = String::from_utf8_lossy(&logs.0.lock().unwrap()).into_owned();
    assert!(logged.contains("DEBUG") && logged.contains(" WARN"), "the logs are read at every level");
    tell(logged);

    assert!(told.contains("AI chat"), "the logs were read: {}", told.len());
    assert!(told.contains("approval_mode_not_allowed") && told.contains("届きません"), "the refusals were told");
    for (secret, what) in [(TOKEN, "the app's token"), (PATH_KEY, "the key in the address's path"), ("aics_1.", "a user's short token"), ("Bearer ", "an Authorization header"), ("127.0.0.1:9/", "the address past its origin")] {
        let around = told.find(secret).map(|at| {
            let before: String = told[..at].chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect();
            format!("{before}{}", told[at..].chars().take(200).collect::<String>())
        });
        assert!(around.is_none(), "{what} is told: ...{}...", around.unwrap_or_default());
    }
    let _ = std::fs::remove_dir_all(&pool);
}

/// A card of `save_chat_files` runs: by the click, and by the chat server's own
/// `Execute` (a turn that skips the confirmation). The call names ids and the
/// card saves them where it said, the folder the screen had open when the call
/// named none. The arguments are the call's in both phases, so the mark of the
/// card with other ids runs nothing (`Issued`).
#[tokio::test]
async fn a_card_of_save_chat_files_saves_what_it_showed() {
    let fake = FakeChatServer::start().await;
    let (state, pool) = test_chat_with_pool();
    let _floor = crate::common::disk_floor::FloorForTest::set(1);
    let (state, _) = chat_with(&fake, state).await;
    let (turn, sent, made) = super::chat_files::test_conversation(&state, BOB, ("memo.txt", "text/plain", b"hello"), ("chart.png", "image/png", b"png")).await;
    let session = turn.session_id.clone();
    let folder_uuid = lookup_path(&state, "/bob", BOB).unwrap().file_uuid.clone();
    let saved = |name: &str| state.app.metadata.lookup(100, name).unwrap().is_some();

    // The click: the call named no folder, and the screen had `/bob` open.
    let arguments = json!({"ids": [format!("chat:{made}")]});
    fake.plan(vec![
        started(),
        Step::Call(json!({"type": "host_tool_call", "call_id": "c1", "name": "save_chat_files", "arguments": arguments, "phase": "preview"})),
        Step::CardOf { call_id: "c1".into(), operation_id: "op1".into() },
        ended("waiting_approval", "保存します", json!([])),
    ]);
    let mut asked = request(&session, "図を保存して");
    asked.selected_file_id = Some(folder_uuid);
    let events = run_turn(&state, asked).await;
    let card = events.iter().find_map(|event| event.get("pending_operation")).expect("the card");
    assert_eq!((card["kind"].as_str(), card["target"]["path"].as_str()), (Some("save_chat_files"), Some("/bob")), "{card}");
    assert_eq!(card["arguments"], arguments, "the card's arguments are the call's");
    assert!(card["preview"]["summary"].as_str().unwrap().contains("chart.png"), "{card}");
    assert!(!saved("chart.png"), "nothing is saved before the click");
    let result = run_operation(state.clone(), BOB, ExecuteOperationRequest { operation: json!({"operation_id": "op1"}) }, None).await.expect("the click saves");
    assert_eq!((result["uploaded_count"].as_u64(), result["uploaded"][0]["path"].as_str()), (Some(1), Some("/bob/chart.png")), "{result}");
    assert!(saved("chart.png"), "in the folder the card named, not the root");
    assert!(state.app.metadata.lookup(ROOT_INODE, "chart.png").unwrap().is_none());

    // The chat server's own `Execute`, with the mark and the arguments of the call.
    let arguments = json!({"ids": [sent], "parent_path": "/bob"});
    let call = |id: &str, phase: &str, arguments: &Value| json!({"type": "host_tool_call", "call_id": id, "name": "save_chat_files", "arguments": arguments, "phase": phase});
    fake.plan(vec![
        started(),
        Step::Call(call("p1", "preview", &arguments)),
        // The mark of p1, naming another file.
        Step::CallRef(call("e1", "execute", &json!({"ids": [made], "parent_path": "/bob"})), "p1".into()),
        Step::CallRef(call("e2", "execute", &arguments), "p1".into()),
        Step::CallRef(call("e3", "execute", &arguments), "p1".into()),
        ended("done", "保存しました", json!([])),
    ]);
    run_turn(&state, request(&session, "メモも保存して")).await;
    let answer = fake.answer_of("e2").unwrap();
    assert_eq!((answer["status"].as_str(), answer["data"]["uploaded"][0]["path"].as_str()), (Some("done"), Some("/bob/memo.txt")), "{answer}");
    for refused in ["e1", "e3"] {
        assert_eq!(fake.answer_of(refused).unwrap()["status"], "failed", "{refused}");
    }
    let folder = lookup_path(&state, "/bob", BOB).unwrap();
    let names: Vec<String> = list_children_as_values(&state, &folder, BOB, 50).await.unwrap().iter().map(|child| child["name"].as_str().unwrap_or_default().to_string()).collect();
    assert_eq!(names.len(), 2, "one copy of each, and no second run: {names:?}");
    let _ = std::fs::remove_dir_all(pool);
}

/// A turn is on the record of the running ones from its start to the end of its
/// stream, with the message it writes: a restart finds what it left.
#[tokio::test]
async fn a_running_turn_is_on_the_record_until_its_stream_ends() {
    let (fake, state, session) = fresh().await;
    fake.plan(vec![started(), said("途中"), Step::UntilStopped, ended("stopped", "途中", json!([]))]);
    let (tx, mut rx) = mpsc::channel(512);
    let stop = tokio_util::sync::CancellationToken::new();
    let control = Control { stop: stop.clone(), alive: None };
    let turn = tokio::spawn(super::chat_turn::run(state.clone(), BOB, request(&session, "長い話"), None, tx, control));
    loop {
        let event = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("a draft came").expect("the stream is open");
        if event["type"] == "draft_token" {
            break;
        }
    }
    let store = &state.app.ai_chat_store;
    let running = store.running_turns().unwrap();
    assert_eq!(running.len(), 1, "{running:?}");
    assert_eq!(running[0].1, BOB);
    // The sweep of a start-up marks the message the turn was writing, found by
    // the record and not by its `streaming`: a continuation after a card writes
    // into a row that is `complete` until it ends.
    let answer = store.list_messages(&session).unwrap()[1].id.clone();
    store.finish_message(&answer, &crate::stores::ai_chat_store::MessageCompletion { content: "カードの前の答え".into(), status: Some(MessageStatus::Complete), ..Default::default() }).unwrap();
    let swept = store.sweep_orphan_streaming(super::RESTART_NOTE).unwrap();
    assert_eq!(swept, 1);
    let marked = &store.list_messages(&session).unwrap()[1];
    assert!(marked.content.starts_with("カードの前の答え") && marked.content.contains("再起動") && marked.status == MessageStatus::Stopped, "{marked:?}");
    stop.cancel();
    tokio::time::timeout(Duration::from_secs(10), turn).await.expect("the turn ended soon after the stop").unwrap();
    assert!(store.running_turns().unwrap().is_empty(), "the end of the stream takes it off the record");
}

/// A restart in the middle of a turn: the turn the old process left running on
/// the chat server is stopped (under a short token of its user's, made anew),
/// the message it was writing says why it stopped, and the record is cleared.
#[tokio::test]
async fn a_restart_stops_the_turn_it_cut_off() {
    let (fake, state, session) = fresh().await;
    let store = &state.app.ai_chat_store;
    let (message, _) = store.append_message(&session, BOB, MessageRole::Assistant, "", None, MessageStatus::Streaming, false).unwrap();
    store.begin_running_turn("turn_7", BOB).unwrap();
    store.attach_running_turn("turn_7", &message).unwrap();
    // The turns of a process that is serving already are not the ones left.
    let left = super::turns_left_running(&state);
    store.begin_running_turn("turn_8", BOB).unwrap();
    assert_eq!(left, vec![("turn_7".to_string(), BOB)]);
    assert_eq!(store.sweep_orphan_streaming(super::RESTART_NOTE).unwrap(), 1);
    let rows = store.list_messages(&session).unwrap();
    assert_eq!((rows[0].status, rows[0].content.as_str()), (MessageStatus::Stopped, super::RESTART_NOTE));

    super::interrupted::stop_left_turns(&state, left, 3, Duration::from_millis(1)).await;
    assert_eq!(fake.script.lock().stopped_turns, ["turn_7"]);
    assert_eq!(store.running_turns().unwrap(), vec![("turn_8".to_string(), BOB)], "only the one stopped is taken off the record");
    let stopped_by = fake.script.lock().seen.iter().filter(|(route, _)| route.contains("stop")).count();
    assert_eq!(stopped_by, 1);
}

/// A chat server that cannot be reached is asked again, and the record is given
/// up when it never answers; one that is not set has nothing to stop.
#[tokio::test]
async fn a_turn_that_cannot_be_stopped_is_given_up_on() {
    let (fake, state, _) = fresh().await;
    let store = &state.app.ai_chat_store;
    store.begin_running_turn("turn_9", BOB).unwrap();
    // The chat server is not there.
    state
        .app
        .settings
        .save(&crate::common::settings::SettingsLayer { ai_chat_url: Some(crate::common::settings::ServiceUrl::new("http://127.0.0.1:9")), ..Default::default() })
        .unwrap();
    super::interrupted::stop_left_turns(&state, vec![("turn_9".to_string(), BOB)], 2, Duration::from_millis(1)).await;
    assert!(store.running_turns().unwrap().is_empty(), "given up on after the tries");
    assert!(fake.script.lock().stopped_turns.is_empty());

    store.begin_running_turn("turn_10", BOB).unwrap();
    state.app.settings.save(&crate::common::settings::SettingsLayer { ai_chat_token: Some(String::new()), ..Default::default() }).unwrap();
    super::interrupted::stop_left_turns(&state, vec![("turn_10".to_string(), BOB)], 2, Duration::from_millis(1)).await;
    assert!(store.running_turns().unwrap().is_empty(), "no chat server is set: nothing to stop");
}

/// The rules the app puts among the turn's own say where a folder's file goes
/// when a tool of the chat server's takes it (`run_code`'s `input_files`): the
/// chat server cannot open a path of ours, so the file is made the
/// conversation's first. The tool's own description is the chat server's.
#[test]
fn the_rules_send_a_folders_file_to_run_code_through_copy_to_chat() {
    let rules = super::chat_turn::base_rules().rules.join("\n");
    assert!(rules.contains("run_code") && rules.contains("copy_to_chat") && rules.contains("chat:<id>"), "{rules}");
}
