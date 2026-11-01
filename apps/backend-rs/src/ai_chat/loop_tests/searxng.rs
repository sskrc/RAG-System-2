//! The tests of `ai_harness::searxng`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;
use rag_core::env::{env_optional_f64, env_optional_string, env_url};

#[cfg(test)]
mod tests {
    use super::*;

    /// A SearXNG that answers every search with one result, on an ephemeral
    /// port. It serves under `/hidden/search`, the path the test puts in
    /// SEARXNG_URL.
    async fn searxng_stub() -> String {
        let app = axum::Router::new().route(
            "/hidden/search",
            axum::routing::get(|| async {
                axum::Json(json!({"results": [{
                    "title": "公開ページ",
                    "url": "https://example.com/page",
                    "content": "本文"
                }]}))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        address.to_string()
    }

    /// SE-76: a successful search wrote "Search URL: <SEARXNG_URL>/search"
    /// into its summary, and the same value into its structured results. The
    /// summary is the tool message the model gets (and its provider), and,
    /// for an approved card, the context in the response a non-admin user
    /// receives. An admin who put credentials, a secret path or an internal
    /// host name in SEARXNG_URL had it handed to every user and the model,
    /// where SR-24 and SC-50 keep it from them.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_successful_search_does_not_hand_out_the_searxng_address() {
        let _env = SEARXNG_ENV_TEST_LOCK.lock().await;
        let address = searxng_stub().await;
        crate::common::env::set_for_test(
            "SEARXNG_URL",
            Some(&format!("http://u:p@{address}/hidden")),
        );
        let state = crate::api::test_support::test_chat();
        let args = json!({"query": "q"});
        let result = run_web_search(&state, &args, "call-1", 0, None).await;
        let card = crate::ai_chat::approval::execute_web_search_operation(
            &state,
            &json!({"kind": "web_search", "arguments": {"tool": "web_search", "arguments": args}}),
        )
        .await;
        crate::common::env::set_for_test("SEARXNG_URL", None);

        let result = result.unwrap();
        assert!(result.content.contains("https://example.com/page"), "{}", result.content);
        let message = crate::ai_chat::prompt::tool_result_message(&result, &ChatSessionState::default());
        let card = card.unwrap();
        for (what, text) in [
            ("content", result.content.clone()),
            ("tool message", message.to_string()),
            ("raw", result.raw.clone().unwrap().to_string()),
            ("operation_result", result.operation_result.clone().unwrap().to_string()),
            ("card response", card.to_string()),
        ] {
            for secret in ["u:p@", "/hidden", "127.0.0.1", "Search URL", "search_url"] {
                assert!(!text.contains(secret), "{what} has {secret}: {text}");
            }
        }
    }

    /// chat-ui-feedback-2026-10-29.md U7: a thumbnail is fetched (following
    /// a redirect), made again as WebP and filed under the turn's message;
    /// one that is not a picture, or has no URL, gets no `thumbnail_id`.
    #[tokio::test]
    async fn the_thumbnails_are_fetched_made_again_and_filed() {
        use axum::routing::get;
        if !crate::common::imagemagick::PROGRAMS.iter().any(|program| crate::common::converter::installed(program)) {
            crate::common::converter::skipped("ImageMagick is not installed");
            return;
        }
        let png = {
            let mut out = std::io::Cursor::new(Vec::new());
            image::DynamicImage::new_rgb8(640, 480).write_to(&mut out, image::ImageFormat::Png).unwrap();
            out.into_inner()
        };
        let app = axum::Router::new()
            .route("/a.png", get(move || async move { ([("Content-Type", "text/html")], png) }))
            .route("/r", get(|| async { (axum::http::StatusCode::FOUND, [("Location", "/a.png")]) }))
            .route("/x", get(|| async { ([("Content-Type", "image/png")], "<html>not a picture</html>") }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let base = format!("http://{address}");

        let (state, _pool) = crate::api::test_support::test_chat_with_pool();
        let session = state.app.ai_chat_store.create_session(1000, None, None).unwrap();
        let (assistant, _) = state
            .app.ai_chat_store
            .append_message(&session.id, 1000, crate::stores::ai_chat_store::MessageRole::Assistant, "", None, crate::stores::ai_chat_store::MessageStatus::Streaming, false)
            .unwrap();
        let turn = TurnRecord { session_id: session.id.clone(), assistant_message_id: assistant };
        let egress = state
            .clients
            .egress_with(crate::common::egress_proxy::EgressPolicy::custom(vec![address.port()], |ip| ip.is_loopback()))
            .await
            .unwrap();
        fn any_url(raw: &str) -> Result<url::Url, String> {
            url::Url::parse(raw).map_err(|error| error.to_string())
        }
        let mut images = vec![
            json!({"title": "a", "thumbnail_url": format!("{base}/a.png")}),
            json!({"title": "moved", "image_url": format!("{base}/r"), "thumbnail_url": ""}),
            json!({"title": "html", "thumbnail_url": format!("{base}/x")}),
            json!({"title": "none"}),
        ];
        attach_thumbnails(&state, &turn, &mut images, &egress, any_url).await;

        for image in &images[..2] {
            let id = image["thumbnail_id"].as_str().unwrap_or_else(|| panic!("{image}"));
            let (session_id, row) = state.app.ai_chat_store.get_attachment(id, 1000).unwrap().unwrap();
            assert_eq!((row.kind.as_str(), row.mime.as_str()), ("image", "image/webp"));
            let path = state.app.storage.ai_chat_attachment_paths(&session_id, &row.id).into_iter().find(|path| path.exists()).unwrap();
            let bytes = std::fs::read(path).unwrap();
            assert_eq!(ai_harness::ports::sniffed_coder(&bytes), Some("webp"));
            let size = image::ImageReader::new(std::io::Cursor::new(&bytes)).with_guessed_format().unwrap().into_dimensions().unwrap();
            assert_eq!(size, (320, 240));
        }
        assert!(images[2].get("thumbnail_id").is_none(), "{}", images[2]);
        assert!(images[3].get("thumbnail_id").is_none());
    }
}
