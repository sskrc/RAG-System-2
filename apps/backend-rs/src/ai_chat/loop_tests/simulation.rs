//! The tests of `ai_harness::simulation`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;


#[cfg(test)]
mod tests {
    use super::*;

    fn call(arguments: Value) -> ToolCall {
        ToolCall { id: "c1".to_string(), name: SIMULATION_TOOL.to_string(), arguments }
    }

    #[test]
    fn what_the_frame_will_refuse_is_told_to_the_model() {
        assert!(external_use_note("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg><script>draw()</script>").is_none());
        assert!(external_use_note("<canvas></canvas><p>see <a>https://example.com</a></p>").is_none());
        for page in [
            "<script src=\"https://cdn.example.com/three.js\"></script>",
            "<link rel=stylesheet href=\"https://x.example/a.css\">",
            "<script>fetch('/api/x')</script>",
            "<style>@import 'a.css';</style>",
            "<script>new WebSocket('wss://x')</script>",
        ] {
            assert!(external_use_note(page).is_some(), "{page}");
        }
    }

    #[tokio::test]
    async fn the_page_is_kept_in_the_conversation_and_the_trace_holds_only_its_id() {
        let (state, pool) = crate::api::test_support::test_chat_with_pool();
        let session = state.app.ai_chat_store.create_session(1000, None, None).unwrap();
        let (assistant, _) = state
            .app.ai_chat_store
            .append_message(&session.id, 1000, crate::stores::ai_chat_store::MessageRole::Assistant, "", None, MessageStatus::Streaming, false)
            .unwrap();
        let turn = TurnRecord { session_id: session.id.clone(), assistant_message_id: assistant };
        let html = "<!doctype html><canvas id=c></canvas><script>document.title='x'</script>";
        let result = create_simulation_impl(&state, &call(json!({"title": "  振り子   の運動 ", "html": html})), 1, Some(&turn)).await.unwrap();
        let event = result.into_event();
        assert_eq!(event["simulation"]["title"], "振り子 の運動");
        assert_eq!(event["simulation"]["size"], html.len());
        assert!(!event.to_string().contains("canvas"), "the page is not in the event: {event}");
        let id = event["simulation"]["id"].as_str().unwrap();
        let (found_session, attachment) = state.app.ai_chat_store.get_attachment(id, 1000).unwrap().unwrap();
        assert_eq!(found_session, session.id);
        assert_eq!((attachment.mime.as_str(), attachment.size), ("text/html", html.len() as i64));
        // Another user cannot read it.
        assert!(state.app.ai_chat_store.get_attachment(id, 1001).unwrap().is_none());
        let _ = std::fs::remove_dir_all(pool);
    }

    #[tokio::test]
    async fn an_empty_or_large_page_is_refused() {
        let state = crate::api::test_support::test_chat();
        for arguments in [json!({"html": "<p>x</p>"}), json!({"title": "t"}), json!({"title": "t", "html": "   "})] {
            assert!(create_simulation_impl(&state, &call(arguments), 1, None).await.is_err());
        }
        let big = "a".repeat(SIMULATION_MAX_BYTES + 1);
        let error = create_simulation_impl(&state, &call(json!({"title": "t", "html": big})), 1, None).await.unwrap_err();
        assert!(error.contains("大きすぎます"), "{error}");
        // A conversation that is not saved has nowhere to keep it.
        let error = create_simulation_impl(&state, &call(json!({"title": "t", "html": "<p>x</p>"})), 1, None).await.unwrap_err();
        assert_eq!(error.kind, Failure::Final);
    }
}
