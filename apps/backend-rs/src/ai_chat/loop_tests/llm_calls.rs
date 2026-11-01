//! The tests of `ai_harness::llm_calls`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;
use rag_core::config::{
    caption_models,
    LlmModel, DEFAULT_AI_ENDPOINT_GROUP,
};
use rag_core::arbiter::gpu::LeaseClass;
use rag_core::llm_bundles::{choose_member, chat_target, ChatTarget};
use rag_core::llm_slots::Patience;
use rag_core::row_choice::RowUse;
use rag_core::llm::{LlmClient, LlmHttp, ReplySink};
use rag_core::thinking::{ThinkingAsk, ThinkingLevel};

#[cfg(test)]
pub mod test_server {
    use super::*;

    /// A chat completions endpoint that streams `t0` … `t49`, one every
    /// 100 ms.
    pub(in crate::ai_chat) async fn slow_stream_server() -> String {
        use axum::routing::post;
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(|| async {
                let chunks = futures::stream::unfold(0usize, |n| async move {
                    if n > 50 {
                        return None;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    let line = if n == 50 {
                        "data: [DONE]\n\n".to_string()
                    } else {
                        format!("data: {}\n\n", json!({"choices": [{"delta": {"content": format!("t{n}")}}]}))
                    };
                    Some((Ok::<_, std::convert::Infallible>(bytes::Bytes::from(line)), n + 1))
                });
                axum::response::Response::builder()
                    .header("Content-Type", "text/event-stream")
                    .body(axum::body::Body::from_stream(chunks))
                    .unwrap()
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/v1")
    }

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

    /// A chat completions endpoint that answers `status` with a body that
    /// never ends: `piece` repeated for as long as the client reads.
    pub(in crate::ai_chat) async fn endless_body_server(status: u16, content_type: &'static str, piece: &'static str) -> String {
        use axum::routing::post;
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move || async move {
                let chunks = futures::stream::repeat_with(move || Ok::<_, std::convert::Infallible>(bytes::Bytes::from(piece.repeat(1024))));
                axum::response::Response::builder()
                    .status(status)
                    .header("Content-Type", content_type)
                    .body(axum::body::Body::from_stream(chunks))
                    .unwrap()
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/v1")
    }
}

#[cfg(test)]
mod chat_once_tests {
    use super::*;

    fn openai_row(base_url: String) -> LlmModel {
        let rows = crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base_url, "group": "cloud", "model": "m", "temperature": "", "context_length": 4096}]).to_string(),
        );
        crate::common::config::llm_models(&rows, &Default::default()).remove(0)
    }

    /// PA-194: a stop while the model streams ends the reply there, with
    /// what streamed so far (what the screen shows), instead of reading the
    /// rest of the answer.
    #[tokio::test]
    async fn a_stop_ends_the_reply_where_the_stream_is() {
        let state = crate::api::test_support::test_chat();
        let client = client_for(&state, &openai_row(test_server::slow_stream_server().await));
        let stop = tokio_util::sync::CancellationToken::new();
        let (tx, mut rx) = mpsc::channel::<Value>(128);
        let watcher = {
            let stop = stop.clone();
            tokio::spawn(async move {
                let mut seen = 0;
                while let Some(event) = rx.recv().await {
                    if event.get("type").and_then(Value::as_str) == Some("draft_token") {
                        seen += 1;
                        if seen == 3 {
                            stop.cancel();
                        }
                    }
                }
                seen
            })
        };
        let started = std::time::Instant::now();
        let reply = run_turn_stoppable(stop, async { chat_once(&state, &client, TEST_UID, vec![], None, true, Some(&tx), Some(1)).await })
            .await
            .expect("a stopped reply is still a reply");
        drop(tx);
        let streamed = watcher.await.unwrap();
        assert!(reply.content.starts_with("t0t1t2"), "{}", reply.content);
        assert!(streamed <= 4, "at most the chunk already in flight: {streamed}");
        assert!(started.elapsed() < std::time::Duration::from_secs(2), "{:?}", started.elapsed());
    }

    /// The row's model is in use at the arbiter for the length of the call
    /// and only for it.
    #[tokio::test]
    async fn a_call_uses_its_rows_model_until_it_ends() {
        let state = crate::api::test_support::test_chat();
        let group = format!("use-test-{}", Uuid::new_v4().simple());
        let base_url = test_server::slow_stream_server().await;
        let rows = crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base_url, "group": group, "model": "used-model", "temperature": "", "context_length": 4096}]).to_string(),
        );
        let row = crate::common::config::llm_models(&rows, &Default::default()).remove(0);
        let users = || {
            crate::common::arbiter::arbiter()
                .gpu
                .snapshot()
                .into_iter()
                .find(|snapshot| snapshot.group == group)
                .and_then(|snapshot| snapshot.models.into_iter().find(|model| model.model == "used-model").map(|model| model.users))
        };
        let client = client_for(&state, &row);
        let call = tokio::spawn({
            let state = state.clone();
            async move { chat_once(&state, &client, TEST_UID, vec![], None, true, None, None).await }
        });
        let started = std::time::Instant::now();
        while users() != Some(1) {
            assert!(started.elapsed() < std::time::Duration::from_secs(5), "the call never held its model: {:?}", users());
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        call.abort();
        let _ = call.await;
        assert_eq!(users(), Some(0), "the use is given back when the call ends, aborted or not");
    }

    /// SD-23: a server that streams one line that never ends, or a body that
    /// never ends, is cut off with an error at the limit; before, both grew
    /// in the backend's memory until the 600-second timeout.
    #[tokio::test]
    async fn an_endless_reply_is_cut_off_with_an_error() {
        let state = crate::api::test_support::test_chat();
        let chat = |base: String, stream: bool| {
            let client = client_for(&state, &openai_row(base));
            let state = state.clone();
            async move { chat_once(&state, &client, TEST_UID, vec![], None, stream, None, None).await }
        };
        let started = std::time::Instant::now();
        // A streamed line with no newline.
        let error = chat(test_server::endless_body_server(200, "text/event-stream", "x").await, true).await.unwrap_err();
        assert!(error.contains("longer than"), "{error}");
        // A stream of events that never reaches [DONE].
        let events = "data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n";
        let error = chat(test_server::endless_body_server(200, "text/event-stream", events).await, true).await.unwrap_err();
        assert!(error.contains("longer than"), "{error}");
        // A non-stream body.
        let error = chat(test_server::endless_body_server(200, "application/json", " ").await, false).await.unwrap_err();
        assert!(error.contains("larger than"), "{error}");
        // The body of a failed answer is read only for its message.
        let error = chat(test_server::endless_body_server(500, "text/plain", "e").await, true).await.unwrap_err();
        assert!(error.contains("HTTP 500"), "{error}");
        assert!(error.len() < 2_000, "{}", error.len());
        assert!(started.elapsed() < std::time::Duration::from_secs(60), "{:?}", started.elapsed());
    }

    /// A row of one slot takes its calls one at a time, three tasks'
    /// children included; a row of two takes two (chat-features-2026-10-22.md L).
    #[tokio::test]
    async fn a_row_takes_its_calls_up_to_its_limit() {
        use axum::routing::post;
        use std::sync::atomic::{AtomicUsize, Ordering};
        let (now, most) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let (seen_now, seen_most) = (now.clone(), most.clone());
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move || {
                let (now, most) = (seen_now.clone(), seen_most.clone());
                async move {
                    let running = now.fetch_add(1, Ordering::SeqCst) + 1;
                    most.fetch_max(running, Ordering::SeqCst);
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                    now.fetch_sub(1, Ordering::SeqCst);
                    axum::Json(json!({"choices": [{"message": {"content": "ok"}}]}))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let state = crate::api::test_support::test_chat();
        let run = |limit: u32| {
            let state = state.clone();
            let url = url.clone();
            async move {
                let rows = crate::common::config::parse_ai_endpoints(
                    &json!([{"service": "openai", "url": url, "group": "gpu1", "model": format!("m{limit}"), "max_parallel": limit}]).to_string(),
                );
                let client = client_for(&state, &crate::common::config::llm_models(&rows, &Default::default())[0]);
                let calls = (0..3).map(|_| chat_once(&state, &client, TEST_UID, vec![], None, false, None, None));
                futures::future::join_all(calls).await.into_iter().for_each(|reply| assert_eq!(reply.unwrap().content, "ok"));
            }
        };
        run(1).await;
        assert_eq!(most.swap(0, Ordering::SeqCst), 1);
        run(2).await;
        assert_eq!(most.load(Ordering::SeqCst), 2);
    }

    /// The user's switch reaches the turn's row and a task's child on
    /// another row, each at its own row's depth (chat-features-2026-10-22.md
    /// T, decisions 5 and 11).
    #[tokio::test]
    async fn the_switch_reaches_the_turn_and_its_children() {
        use axum::routing::post;
        let bodies = Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
        let kept = bodies.clone();
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move |axum::Json(body): axum::Json<Value>| {
                let kept = kept.clone();
                async move {
                    kept.lock().unwrap().push(body);
                    axum::Json(json!({"choices": [{"message": {"content": "ok"}}]}))
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/v1", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([
                {"service": "openai", "url": url, "group": "cloud", "model": "a", "id": "a", "thinking": "toggle", "thinking_level": "high", "thinking_levels": ["low", "high"]},
                {"service": "openai", "url": url, "group": "cloud", "model": "b", "id": "b", "thinking": "toggle", "thinking_level": "low", "thinking_levels": ["medium", "high"]},
            ])
            .to_string(),
        ));
        state.app.settings.save(&config).unwrap();
        let efforts = || bodies.lock().unwrap().drain(..).map(|body| body["reasoning_effort"].clone()).collect::<Vec<_>>();

        let on = TurnModels::resolve(&state, None).unwrap();
        chat_once(&state, on.client(), TEST_UID, vec![], None, false, None, None).await.unwrap();
        let child = on.on(&state, &on.rows()[1]);
        chat_once(&state, child.client(), TEST_UID, vec![], None, false, None, None).await.unwrap();
        assert_eq!(efforts(), [json!("high"), json!("low")]);

        let off = TurnModels::resolve(&state, None).unwrap().with_thinking(Some(false));
        assert_eq!(off.thinking_switch(), Some(false));
        chat_once(&state, off.client(), TEST_UID, vec![], None, false, None, None).await.unwrap();
        let child = off.on(&state, &off.rows()[1]);
        chat_once(&state, child.client(), TEST_UID, vec![], None, false, None, None).await.unwrap();
        assert_eq!(efforts(), [json!("none"), json!("none")]);

        // The depth the user chose: a row uses it where it offers it, and a
        // task's child follows it by the same rule.
        let medium = TurnModels::resolve(&state, None).unwrap().with_thinking_level(Some(ThinkingLevel::Medium));
        assert_eq!(medium.thinking_level_chosen(), Some(ThinkingLevel::Medium));
        chat_once(&state, medium.client(), TEST_UID, vec![], None, false, None, None).await.unwrap();
        let child = medium.on(&state, &medium.rows()[1]);
        chat_once(&state, child.client(), TEST_UID, vec![], None, false, None, None).await.unwrap();
        assert_eq!(efforts(), [json!("high"), json!("medium")], "the first row does not offer medium; the second does");
    }
}

#[cfg(test)]
mod image_row_tests {
    use super::*;

    fn state_with_rows(rows: Value) -> ServerChat {
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&rows.to_string()));
        state.app.settings.save(&config).unwrap();
        state.clone()
    }

    /// AR-65: a turn keeps the rows it started with. A row taken out of the
    /// table in the middle of the turn is still the one its steps, cards and
    /// pictures use; a turn that starts after it falls back to the default.
    #[test]
    fn a_turn_keeps_the_rows_it_started_with() {
        let local = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "llama3", "id": "local"});
        let other = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu2", "model": "qwen", "id": "other", "confirm_reads": true});
        let state = state_with_rows(json!([local.clone(), other]));
        let models = TurnModels::resolve(&state, Some("other")).unwrap();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&json!([local]).to_string()));
        state.app.settings.save(&config).unwrap();
        assert_eq!(models.row().id, "other");
        assert!(models.row().confirm_reads);
        assert_eq!(models.rows().len(), 2);
        assert_eq!(TurnModels::resolve(&state, Some("other")).unwrap().row().id, "local");
    }

    /// SC-54: when the chat's row takes no images, a picture is described
    /// only by a row a task could go to. A hosted API the user did not choose
    /// is not one; with nothing else, the description fails rather than
    /// going there. A hosted chat row's own API may describe it.
    #[tokio::test]
    async fn an_image_goes_only_where_a_task_could() {
        // The local row answers nothing (no images); the hosted one takes
        // images by its row and is never reached (.invalid).
        let local = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "llama3", "id": "local"});
        let hosted = json!({"service": "openai", "url": "https://api.example.invalid/v1", "group": "cloud", "model": "gpt-4o", "id": "hosted", "images": true});
        let hosted_text = json!({"service": "openai", "url": "https://api.example.invalid/v1", "group": "cloud", "model": "gpt-text", "id": "hosted-text"});
        let state = state_with_rows(json!([local, hosted, hosted_text]));
        let refused = resolve_image_model(&state, &TurnModels::resolve(&state, Some("local")).unwrap()).await.unwrap_err();
        assert!(refused.contains("no configured model accepts image input"), "{refused}");
        assert!(!refused.contains("gpt-4o"), "{refused}");
        let same_api = resolve_image_model(&state, &TurnModels::resolve(&state, Some("hosted-text")).unwrap()).await.unwrap();
        assert_eq!(same_api.id, "hosted");
    }

    /// SD-68: a row that asks for each read to be confirmed is not where a
    /// picture goes when the chat's row cannot take it. The same row without
    /// the setting is.
    #[tokio::test]
    async fn an_image_does_not_go_to_a_row_that_confirms_reads() {
        let local = json!({"service": "ollama", "url": "http://127.0.0.1:9", "group": "gpu1", "model": "llama3", "id": "local"});
        let vision = |confirm: bool| json!({"service": "openai", "url": "http://127.0.0.1:9/v1", "group": "gpu2", "model": "gpt-4o", "id": "vision", "images": true, "confirm_reads": confirm});
        let state = state_with_rows(json!([local.clone(), vision(true)]));
        let refused = resolve_image_model(&state, &TurnModels::resolve(&state, Some("local")).unwrap()).await.unwrap_err();
        assert!(refused.contains("no configured model accepts image input"), "{refused}");
        assert!(!refused.contains("gpt-4o"), "{refused}");
        let state = state_with_rows(json!([local, vision(false)]));
        assert_eq!(resolve_image_model(&state, &TurnModels::resolve(&state, Some("local")).unwrap()).await.unwrap().id, "vision");
        // The selected row is the user's own pick, whatever it asks.
        let state = state_with_rows(json!([
            {"service": "openai", "url": "http://127.0.0.1:9/v1", "group": "gpu2", "model": "gpt-4o", "id": "vision", "images": true, "confirm_reads": true}
        ]));
        assert_eq!(resolve_image_model(&state, &TurnModels::resolve(&state, Some("vision")).unwrap()).await.unwrap().id, "vision");
    }

    /// chat-features-2026-10-22.md B: a file being written goes out as its own
    /// `tool_draft` event (not `tool_progress`, which is a tool's progress
    /// line), without the text, and not on every token.
    #[tokio::test]
    async fn a_draft_is_its_own_event_and_is_thinned_out() {
        use rag_core::tool_draft::ToolDraft;
        let (tx, mut rx) = mpsc::channel(64);
        let mut sink = StepEvents { tx: Some(&tx), step: Some(2), drafts: Default::default() };
        let draft = |lines: usize| ToolDraft { index: 1, tool: "write_file".into(), target: Some("/a.md".into()), lines, bytes: lines * 9 };
        for lines in 0..10 {
            sink.tool_draft(&draft(lines)).await;
        }
        drop(sink);
        drop(tx);
        let mut events = Vec::new();
        while let Some(event) = rx.recv().await {
            events.push(event);
        }
        assert!(events.len() <= 4, "{} events", events.len());
        assert_eq!(events[0]["type"], "tool_draft");
        assert_eq!(events[0]["target"], "/a.md");
        assert_eq!((events[0]["step"].as_u64(), events[0]["index"].as_u64()), (Some(2), Some(1)));
        assert!(events.iter().all(|event| event.get("content").is_none() && event.get("message").is_none()));
    }
}

#[cfg(test)]
mod bundle_tests {
    use super::*;
    use crate::common::llm_bundles::ModelBundle;
    use crate::services::liveness::Reach;

    /// Three rows, `a`, `bb` and `ccc`, on groups of their own, and a bundle
    /// `trio` of them in that order; the settings' chat default is the
    /// bundle when `default_bundle`.
    fn state_with_bundle(urls: [&str; 3], default_bundle: bool) -> ServerChat {
        let state = crate::api::test_support::test_chat();
        let rows: Vec<Value> = [("a", urls[0]), ("bb", urls[1]), ("ccc", urls[2])]
            .iter()
            .map(|(id, url)| json!({"service": "openai", "url": url, "group": format!("bundle-{id}"), "model": format!("m-{id}"), "id": id, "temperature": ""}))
            .collect();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&Value::Array(rows).to_string()));
        config.ai_model_bundles = Some(vec![ModelBundle { id: "trio".to_string(), label: Some("Trio".to_string()), members: vec!["a".into(), "bb".into(), "ccc".into()] }]);
        if default_bundle {
            config.ai_assignments = Some(crate::common::ai_backends::AiAssignments { chat: Some("trio".to_string()), ..Default::default() });
        }
        state.app.settings.save(&config).unwrap();
        state
    }

    const URLS: [&str; 3] = ["http://127.0.0.1:9001/v1", "http://127.0.0.1:9002/v1", "http://127.0.0.1:9003/v1"];

    fn row_of(state: &ServerChat, model_id: Option<&str>, previous: Option<&str>) -> String {
        TurnModels::resolve_for_turn(state, model_id, previous).unwrap().0.row().id.clone()
    }

    /// A model that names a bundle runs on one of its rows: the one that
    /// answered before while it can, else a row that is up with a slot free;
    /// a row named is that row; the assignments' bundle is the default.
    #[tokio::test]
    async fn a_turn_on_a_bundle_runs_on_the_member_that_can_take_it() {
        let state = state_with_bundle(URLS, false);
        assert_eq!(row_of(&state, Some("trio"), None), "a", "the first member");
        assert_eq!(row_of(&state, Some("trio"), Some("bb")), "bb", "the row that answered before");
        assert_eq!(row_of(&state, Some("bb"), Some("ccc")), "bb", "a row named is that row");
        assert_eq!(row_of(&state, None, None), "a", "without a bundle in the assignments, the default row");

        let row = |id: &str| state.settings.current().llm_models().into_iter().find(|row| row.id == id).unwrap();
        let held = state.llm_slots.acquire(&row("bb"), "u", Duration::from_secs(5)).await.unwrap();
        assert_eq!(row_of(&state, Some("trio"), Some("bb")), "a", "its slot is held");
        drop(held);

        state.liveness.found("openai", URLS[1], Reach::Down);
        assert_eq!(row_of(&state, Some("trio"), Some("bb")), "a", "its server is down");
        state.liveness.found("openai", URLS[0], Reach::Down);
        assert_eq!(row_of(&state, Some("trio"), None), "ccc");

        let default = state_with_bundle(URLS, true);
        assert_eq!(row_of(&default, None, Some("ccc")), "ccc", "the assignments' bundle is the default");
        assert_eq!(chat_group(&default, Some("trio")), "bundle-a");
    }

    /// The menu lists the bundle after the rows, with what every available
    /// member offers; a member that is down does not hold it back, and a
    /// bundle with none up is not listed.
    #[test]
    fn the_menu_lists_a_bundle_with_what_all_its_members_offer() {
        let state = crate::api::test_support::test_chat();
        let rows = json!([
            {"service": "openai", "url": URLS[0], "group": "g-a", "model": "m", "id": "a", "images": true, "context_length": 32768, "thinking": "toggle", "thinking_levels": ["low", "high"]},
            {"service": "openai", "url": URLS[1], "group": "g-b", "model": "m", "id": "bb", "images": false, "context_length": 8192, "thinking": "toggle", "thinking_levels": ["high"]},
            {"service": "openai", "url": URLS[2], "group": "g-c", "model": "m", "id": "ccc", "images": true, "context_length": 4096},
        ]);
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(&rows.to_string()));
        config.ai_model_bundles = Some(vec![
            ModelBundle { id: "pair".to_string(), label: Some("Pair".to_string()), members: vec!["a".into(), "bb".into()] },
            ModelBundle { id: "solo".to_string(), label: None, members: vec!["ccc".into()] },
        ]);
        config.ai_assignments = Some(crate::common::ai_backends::AiAssignments { chat: Some("pair".to_string()), ..Default::default() });
        state.app.settings.save(&config).unwrap();

        let settings = state.settings.current();
        let models = settings.llm_models();
        // The servers have been asked (a hosted API says nothing, so the rows say).
        for row in &models {
            state.liveness.models.put(row, crate::common::llm::ModelFacts::default(), std::time::Instant::now());
        }
        let menu = |state: &ServerChat| chat_model_rows(&settings, &models, false, &state.liveness, &state.app.llm_models);
        let entries = menu(&state);
        let ids: Vec<&str> = entries.iter().map(|entry| entry.id.as_str()).collect();
        assert_eq!(ids, ["a", "bb", "ccc", "pair", "solo"], "the rows, then the bundles");
        let by_id = |entries: &[ChatModelRow], id: &str| entries.iter().find(|entry| entry.id == id).cloned().unwrap();
        let pair = by_id(&entries, "pair");
        assert_eq!((pair.kind, pair.provider, pair.label.as_str()), (ChatModelKind::Bundle, "bundle", "Pair"));
        assert_eq!(pair.members, ["a", "bb"]);
        assert_eq!((pair.images, pair.context_length), (Some(false), Some(8192)), "the least of both");
        assert_eq!(pair.thinking_levels, by_id(&entries, "bb").thinking_levels);
        assert!(pair.chat_default && !by_id(&entries, "a").chat_default, "the default is the bundle, not the first row");
        assert_eq!(by_id(&entries, "solo").label, "solo", "no label: the id");

        state.liveness.found("openai", URLS[1], Reach::Down);
        let entries = menu(&state);
        let pair = by_id(&entries, "pair");
        assert_eq!((pair.images, pair.context_length), (Some(true), Some(32768)), "the member that is down does not hold it back");
        assert!(entries.iter().all(|entry| entry.id != "bb"));
        state.liveness.found("openai", URLS[0], Reach::Down);
        assert!(menu(&state).iter().all(|entry| entry.id != "pair"), "no member up: not listed");
    }

    /// A turn on a bundle writes the row that answered on its message; the
    /// next turn goes on with that row, though the first member is free, and
    /// moves to another only when it cannot take it.
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_turn_on_a_bundle_records_its_row_and_the_next_goes_on_with_it() {
        let base = test_server::quick_answer_server().await;
        let state = state_with_bundle([&base, &base, &base], false);
        let session = state.app.ai_chat_store.create_session(1000, None, Some("trio")).unwrap();
        let turn = |state: ServerChat, text: &str| {
            let request = ChatRequest { text: text.to_string(), session_id: Some(session.id.clone()), model_id: Some("trio".to_string()), ..Default::default() };
            async move {
                let (tx, mut rx) = mpsc::channel::<Value>(256);
                let drain = tokio::spawn(async move { while rx.recv().await.is_some() {} });
                runtime::chat_stream_inner(state, 1000, request, None, tx).await;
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

#[cfg(test)]
mod slot_tests {
    use super::*;

    /// A row of one slot, its server somewhere nothing listens: a call that
    /// gets the slot fails at the connection, one that does not fails at the
    /// wait.
    fn one_slot_row() -> LlmModel {
        let rows = crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": "http://127.0.0.1:9/v1", "group": "slot-tests", "model": "m", "id": "slot-row", "temperature": ""}]).to_string(),
        );
        crate::common::config::llm_models(&rows, &Default::default()).remove(0)
    }

    fn state_waiting(seconds: u64) -> ServerChat {
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_llm_slot_wait_seconds = Some(seconds);
        state.app.settings.save(&config).unwrap();
        state
    }

    /// A step that waits for the row's slot says how many are ahead of it,
    /// and past the limit of the wait it fails with the reason, and the
    /// status goes back to what it was when the wait ends.
    #[tokio::test]
    async fn a_step_that_waits_for_its_rows_slot_says_so_and_gives_up() {
        let state = state_waiting(3);
        let row = one_slot_row();
        let held = state.llm_slots.acquire(&row, "uid:7", Duration::from_secs(5)).await.unwrap();
        let client = client_for(&state, &row);
        let (tx, mut rx) = mpsc::channel::<Value>(16);
        let started = std::time::Instant::now();
        let error = chat_once(&state, &client, 8, vec![], None, true, Some(&tx), Some(1)).await.unwrap_err();
        assert!(error.contains("busy"), "{error}");
        assert!(started.elapsed() >= Duration::from_secs(3) && started.elapsed() < Duration::from_secs(10), "{:?}", started.elapsed());
        drop(tx);
        let mut events = Vec::new();
        while let Some(event) = rx.recv().await {
            events.push(event);
        }
        assert_eq!(events.len(), 1, "said once: {events:?}");
        assert_eq!(events[0], json!({"type": "status", "stage": "slot_wait", "ahead": 0}));
        drop(held);
        assert_eq!(state.llm_slots.waiting(&row), 0, "the step that gave up is not left in the queue");
    }

    /// A step that waited and then got its slot puts the status back.
    #[tokio::test]
    async fn the_status_goes_back_when_the_wait_ends() {
        let state = state_waiting(30);
        let row = one_slot_row();
        let held = state.llm_slots.acquire(&row, "uid:7", Duration::from_secs(5)).await.unwrap();
        let client = client_for(&state, &row);
        let (tx, mut rx) = mpsc::channel::<Value>(16);
        let call = tokio::spawn({
            let state = state.clone();
            async move { chat_once(&state, &client, 8, vec![], None, true, Some(&tx), Some(1)).await }
        });
        let first = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("the wait was said").unwrap();
        assert_eq!((first["stage"].as_str(), first["ahead"].as_u64()), (Some("slot_wait"), Some(0)));
        drop(held);
        let second = tokio::time::timeout(Duration::from_secs(10), rx.recv()).await.expect("the end of the wait was said").unwrap();
        assert_eq!(second["stage"], "inference");
        // The call went on to the connection, and failed there.
        let error = call.await.unwrap().unwrap_err();
        assert!(!error.contains("busy"), "{error}");
    }

    /// A description of a picture takes a slot of its row, as a step does:
    /// held, it waits and fails at the limit of the wait; free, it goes on.
    #[tokio::test]
    async fn a_picture_description_takes_a_slot() {
        let state = state_waiting(1);
        let row = one_slot_row();
        let held = state.llm_slots.acquire(&row, "uid:7", Duration::from_secs(5)).await.unwrap();
        let error = analyze_image(&state, &row, 8, b"x", "image/png", "q").await.unwrap_err();
        assert!(error.contains("busy"), "while the slot is held: {error}");
        drop(held);
        let error = analyze_image(&state, &row, 8, b"x", "image/png", "q").await.unwrap_err();
        assert!(!error.contains("busy"), "with the slot free it reaches the server: {error}");
    }
}
