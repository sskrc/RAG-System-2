use super::*;
use crate::services::fake_router::{capabilities, FakeRouter, TOKEN};

/// The chat over a router that serves `dialogue`, set in the settings and answered the last round.
fn chat_with_dialogue(fake: &FakeRouter) -> ServerChat {
    let state = crate::api::test_support::test_chat();
    state
        .app
        .settings
        .save(&crate::common::settings::SettingsLayer {
            ai_router_url: Some(fake.url.clone()),
            ai_router_token: Some(TOKEN.to_string()),
            ..Default::default()
        })
        .unwrap();
    let capabilities: ai_router_client::Capabilities = serde_json::from_value(capabilities(&[("dialogue", "haru", None)])).unwrap();
    state.liveness.set_router(crate::services::ai_router::RouterState::answered(&fake.url, capabilities));
    state
}

async fn next(from_relay: &mut mpsc::Receiver<Wire>) -> Wire {
    tokio::time::timeout(std::time::Duration::from_secs(5), from_relay.recv()).await.expect("a message in time").expect("the call is open")
}

fn json_of(wire: Wire) -> serde_json::Value {
    match wire {
        Wire::Text(text) => serde_json::from_str(&text).unwrap(),
        Wire::Binary(bytes) => panic!("a frame of {} bytes where a control message was expected", bytes.len()),
    }
}

/// start, wait, ready, the model's frame 0, a frame each way with its words, the page's end: the
/// router got the card from the settings and not the page's words, the page got what the router said
/// as it said it, and the words are in the conversation as one answer that says it came from a call.
#[tokio::test]
async fn a_call_is_relayed_and_its_words_are_kept_in_the_conversation() {
    let fake = FakeRouter::start().await;
    let state = chat_with_dialogue(&fake);
    let session = state.app.ai_chat_store.create_session(1000, None, None).unwrap();
    let ticket = reserve_dialogue(&state, 1000, &session.id).unwrap();
    let (to_relay, from_page) = mpsc::channel(8);
    let (to_page, mut from_relay) = mpsc::channel(8);
    let call = tokio::spawn(run_dialogue(state.clone(), 1000, ticket, from_page, to_page, CancellationToken::new()));

    to_relay.send(Wire::Text(r#"{"type":"start","language":"en","card":{"persona":"the page may not say this"}}"#.to_string())).await.unwrap();
    assert_eq!(json_of(next(&mut from_relay).await), serde_json::json!({"type": "wait", "stage": "queue", "ahead": 1}));
    assert_eq!(json_of(next(&mut from_relay).await)["type"], "ready");
    assert_eq!(next(&mut from_relay).await, Wire::Binary(vec![0; 6400]), "the model's frame 0");

    to_relay.send(Wire::Binary(vec![7; 6400])).await.unwrap();
    assert_eq!(next(&mut from_relay).await, Wire::Binary(vec![1; 6400]));
    assert_eq!(json_of(next(&mut from_relay).await), serde_json::json!({"type": "text", "text": "こんにちは"}));
    to_relay.send(Wire::Binary(vec![7; 6400])).await.unwrap();
    assert_eq!(next(&mut from_relay).await, Wire::Binary(vec![1; 6400]));
    assert_eq!(json_of(next(&mut from_relay).await)["text"], "、元気ですか。");
    to_relay.send(Wire::Text(r#"{"type":"end","reason":"client"}"#.to_string())).await.unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), call).await.expect("the call ends").unwrap();
    assert!(from_relay.recv().await.is_none(), "the socket is closed after the words are written");

    let script = fake.script.lock();
    assert_eq!(script.dialogue_frames, 2);
    assert_eq!(script.dialogue_starts.len(), 1);
    let start = &script.dialogue_starts[0];
    assert_eq!(start["card"]["language"], "en");
    assert_eq!(start["card"]["name"], "ハル");
    assert_ne!(start["card"]["persona"], "the page may not say this", "the card is the settings'");
    drop(script);
    assert_eq!(fake.asked("dialogue")[0].class.as_deref(), Some("interactive"));
    assert_eq!(fake.asked("dialogue")[0].end_user.as_deref(), Some("rag-user-1000"));

    let rows = state.app.ai_chat_store.list_messages(&session.id).unwrap();
    assert_eq!(rows.len(), 2);
    assert!(rows[0].hidden && rows[0].role.as_str() == "user", "a user row that says a call was made comes first");
    assert_eq!(rows[1].role.as_str(), "assistant");
    assert_eq!(rows[1].content, "こんにちは、元気ですか。");
    assert_eq!(rows[1].row_id.as_deref(), Some(DIALOGUE_ROW));
    // The next turn's history is a well-formed pair.
    let history = state.app.ai_chat_store.transcript_for_prompt(&session.id, 100, 10).unwrap();
    assert_eq!(history.iter().map(|message| message["role"].as_str().unwrap()).collect::<Vec<_>>(), ["user", "assistant"]);
}

/// A call in which the model said nothing leaves nothing; a frame of the wrong length ends the call.
#[tokio::test]
async fn a_wrong_frame_ends_the_call_and_an_empty_call_is_not_written() {
    let fake = FakeRouter::start().await;
    let state = chat_with_dialogue(&fake);
    let session = state.app.ai_chat_store.create_session(1000, None, None).unwrap();
    let ticket = reserve_dialogue(&state, 1000, &session.id).unwrap();
    let (to_relay, from_page) = mpsc::channel(8);
    let (to_page, mut from_relay) = mpsc::channel(8);
    let call = tokio::spawn(run_dialogue(state.clone(), 1000, ticket, from_page, to_page, CancellationToken::new()));
    to_relay.send(Wire::Text(r#"{"type":"start"}"#.to_string())).await.unwrap();
    assert_eq!(json_of(next(&mut from_relay).await)["type"], "wait");
    assert_eq!(json_of(next(&mut from_relay).await)["type"], "ready");
    next(&mut from_relay).await;
    to_relay.send(Wire::Binary(vec![0; 100])).await.unwrap();
    let said = json_of(next(&mut from_relay).await);
    assert_eq!((said["type"].as_str(), said["code"].as_str()), (Some("error"), Some("invalid")));
    tokio::time::timeout(std::time::Duration::from_secs(5), call).await.expect("the call ends").unwrap();
    assert_eq!(fake.script.lock().dialogue_frames, 0, "the short frame went nowhere");
    assert_eq!(fake.script.lock().dialogue_starts[0]["card"]["language"], "ja", "no language: Japanese");
    assert!(state.app.ai_chat_store.list_messages(&session.id).unwrap().is_empty());
}

/// A first message that is not a `start` is `invalid`, with nothing asked of the router.
#[tokio::test]
async fn a_first_message_that_is_not_a_start_is_refused() {
    let fake = FakeRouter::start().await;
    let state = chat_with_dialogue(&fake);
    let session = state.app.ai_chat_store.create_session(1000, None, None).unwrap();
    for first in [Wire::Binary(vec![0; 6400]), Wire::Text(r#"{"type":"end"}"#.to_string()), Wire::Text(r#"{"type":"start","language":"xx"}"#.to_string())] {
        let ticket = reserve_dialogue(&state, 1000, &session.id).unwrap();
        let (to_relay, from_page) = mpsc::channel(8);
        let (to_page, mut from_relay) = mpsc::channel(8);
        let call = tokio::spawn(run_dialogue(state.clone(), 1000, ticket, from_page, to_page, CancellationToken::new()));
        to_relay.send(first).await.unwrap();
        assert_eq!(json_of(next(&mut from_relay).await)["code"], "invalid");
        call.await.unwrap();
    }
    assert!(fake.asked("dialogue").is_empty());
}

/// Before the upgrade: another user's conversation is not found, one call at a time per user, and
/// neither the setting nor a router without the kind lets it open.
#[tokio::test]
async fn a_call_is_opened_for_the_owner_once_and_only_when_it_is_offered() {
    let fake = FakeRouter::start().await;
    let state = chat_with_dialogue(&fake);
    let mine = state.app.ai_chat_store.create_session(1000, None, None).unwrap();
    assert_eq!(reserve_dialogue(&state, 1001, &mine.id).err(), Some(DialogueRefusal::SessionNotFound));
    assert_eq!(reserve_dialogue(&state, 1000, "no-such-conversation").err(), Some(DialogueRefusal::SessionNotFound));
    let held = reserve_dialogue(&state, 1000, &mine.id).unwrap();
    assert_eq!(reserve_dialogue(&state, 1000, &mine.id).err(), Some(DialogueRefusal::Busy));
    drop(held);
    assert!(reserve_dialogue(&state, 1000, &mine.id).is_ok(), "the place is given back");

    state.app.settings.save(&crate::common::settings::SettingsLayer { ai_chat_dialogue_enabled: Some(false), ..Default::default() }).unwrap();
    assert!(!dialogue_available(&state));
    assert_eq!(reserve_dialogue(&state, 1000, &mine.id).err(), Some(DialogueRefusal::Unavailable));
}

#[test]
fn the_default_card_is_one_the_router_takes() {
    let settings = crate::common::settings::Settings::default();
    let start = start_from_settings(&settings, "ja");
    assert_eq!(start.problem(), None);
    assert_eq!(start.card.gender.as_deref(), Some("female"));
    assert_eq!(start.voice, None, "empty: the engine's default voice");
    assert_eq!(read_page_start(r#"{"type":"start"}"#), Ok("ja".to_string()));
    assert!(read_page_start(r#"{"type":"stop"}"#).is_err());
}
