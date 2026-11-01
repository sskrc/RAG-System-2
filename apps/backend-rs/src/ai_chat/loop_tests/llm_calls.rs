//! What of the loop's model calls is the conversation store's: a turn on a bundle
//! keeps the row that answered on its message, and the next turn goes on with it
//! (the loop's own choice of a row is the harness's, `llm_calls::bundle_tests`).
//! It needs the server's driver of a turn, which is why it is here.

#![allow(unused_imports)]
use crate::ai_chat::*;
use rag_core::llm_bundles::ModelBundle;

/// A chat completions endpoint that answers `ok` at once.
pub(in crate::ai_chat) async fn quick_answer_server() -> String {
    use axum::routing::post;
    let app = axum::Router::new().route(
        "/v1/chat/completions",
        post(|| async {
            let body = format!("data: {}\n\ndata: [DONE]\n\n", json!({"choices": [{"delta": {"content": "ok"}}]}));
            axum::response::Response::builder().header("Content-Type", "text/event-stream").body(axum::body::Body::from(body)).unwrap()
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{address}/v1")
}

#[cfg(test)]
mod bundle_row_tests {
    use super::*;

    /// Three rows, `a`, `bb` and `ccc`, on groups of their own, and a bundle
    /// `trio` of them in that order.
    fn state_with_bundle(urls: [&str; 3]) -> ServerChat {
        let state = crate::api::test_support::test_chat();
        let rows: Vec<Value> = [("a", urls[0]), ("bb", urls[1]), ("ccc", urls[2])]
            .iter()
            .map(|(id, url)| json!({"service": "openai", "url": url, "group": format!("bundle-{id}"), "model": format!("m-{id}"), "id": id, "temperature": ""}))
            .collect();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&Value::Array(rows).to_string()));
        config.ai_model_bundles = Some(vec![ModelBundle { id: "trio".to_string(), label: Some("Trio".to_string()), members: vec!["a".into(), "bb".into(), "ccc".into()] }]);
        state.app.settings.save(&config).unwrap();
        state
    }

    /// A turn on a bundle writes the row that answered on its message; the
    /// next turn goes on with that row, though the first member is free, and
    /// moves to another only when it cannot take it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_turn_on_a_bundle_records_its_row_and_the_next_goes_on_with_it() {
        let base = quick_answer_server().await;
        let state = state_with_bundle([&base, &base, &base]);
        let session = state.app.ai_chat_store.create_session(1000, None, Some("trio")).unwrap();
        let turn = |state: ServerChat, text: &str| {
            let request = ChatRequest { text: text.to_string(), session_id: Some(session.id.clone()), model_id: Some("trio".to_string()), ..Default::default() };
            async move {
                let (tx, mut rx) = mpsc::channel::<Value>(256);
                let drain = tokio::spawn(async move { while rx.recv().await.is_some() {} });
                crate::ai_chat::loop_tests::driver::chat_stream_inner(state, 1000, request, None, tx).await;
                drain.await.unwrap();
            }
        };
        let answered = |state: &ServerChat| state.app.ai_chat_store.last_answering_row(&session.id).unwrap();

        turn(state.clone(), "one").await;
        assert_eq!(answered(&state).as_deref(), Some("a"), "nothing before: the first member");

        // The row is on the message the screen reads too.
        let messages = state.app.ai_chat_store.list_messages(&session.id).unwrap();
        let assistant = messages.iter().rev().find(|message| message.role == crate::stores::ai_chat_store::MessageRole::Assistant).unwrap();
        assert_eq!(assistant.row_id.as_deref(), Some("a"));
        assert_eq!(assistant.content, "ok");
        assert!(messages.iter().filter(|message| message.role == crate::stores::ai_chat_store::MessageRole::User).all(|message| message.row_id.is_none()));

        // Another row answered the last turn: this one goes on with it.
        state.app.ai_chat_store.set_message_row(&assistant.id, "bb").unwrap();
        turn(state.clone(), "two").await;
        assert_eq!(answered(&state).as_deref(), Some("bb"));

        // Its slot is held: another row takes the turn.
        let held = {
            let row = state.settings.current().llm_models().into_iter().find(|row| row.id == "bb").unwrap();
            state.llm_slots.acquire(&row, "u", Duration::from_secs(5)).await.unwrap()
        };
        turn(state.clone(), "three").await;
        assert_eq!(answered(&state).as_deref(), Some("a"));
        drop(held);
    }
}
