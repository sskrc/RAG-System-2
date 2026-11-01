//! The tests of `ai_harness::agent_step`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;
use rag_core::llm::{AssistantReply, ContextUsage};
use rag_core::config::LlmModel;

#[cfg(test)]
mod tests {
    use super::*;

    /// A chat completions server that streams its replies in order, one a
    /// request.
    async fn scripted_model(replies: Vec<Value>) -> String {
        use axum::routing::post;
        let replies = Arc::new(std::sync::Mutex::new(std::collections::VecDeque::from(replies)));
        let app = axum::Router::new().route(
            "/v1/chat/completions",
            post(move || {
                let replies = replies.clone();
                async move {
                    let delta = replies.lock().unwrap().pop_front().unwrap_or_else(|| json!({"content": "(no more)"}));
                    let body = format!("data: {}\n\ndata: [DONE]\n\n", json!({"choices": [{"delta": delta}]}));
                    axum::response::Response::builder().header("Content-Type", "text/event-stream").body(axum::body::Body::from(body)).unwrap()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/v1")
    }

    /// chat-ui-feedback-2026-10-29.md U2: a picture counts as a picture, not
    /// as its base64; the guess follows the last counted step at its tokens
    /// per byte, and starts from three bytes a token.
    #[test]
    fn the_gauge_guesses_from_what_is_sent() {
        let picture = "A".repeat(8000);
        let size = prompt_size(
            &[json!({"role": "user", "content": "abc", "images": [picture]}), json!({"role": "user", "content": [{"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}]})],
            &[json!({"name": "t"})],
        );
        assert_eq!(size.images, 2);
        assert!(size.bytes < 100, "{size:?}");

        let first = PromptSize { bytes: 3000, images: 1 };
        assert_eq!(estimate_prompt(first, None), 1000 + IMAGE_TOKENS_GUESS);
        let counted = MeasuredStep { usage: ContextUsage { prompt_tokens: 1600, completion_tokens: 20, context_length: Some(8000) }, sent: first };
        // 600 text tokens over 3000 bytes: 0.2 a byte, so 1000 bytes more is 200.
        assert_eq!(estimate_prompt(PromptSize { bytes: 4000, images: 1 }, Some(counted)), 1800);
        assert_eq!(estimate_prompt(PromptSize { bytes: 4000, images: 2 }, Some(counted)), 1800 + IMAGE_TOKENS_GUESS);
        assert_eq!(estimate_prompt(PromptSize { bytes: 2000, images: 0 }, Some(counted)), 667, "a shorter prompt starts over");
    }

    /// chat-ui-feedback-2026-10-29.md U2: a server that says what was read
    /// only with the reply gets the gauge's guess before the step's first
    /// piece, in the window the reply will name.
    #[tokio::test]
    async fn the_conversation_gets_the_guess_before_the_answer() {
        let base = scripted_model(vec![json!({"content": "こんにちは"})]).await;
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "gpu1", "model": "m", "id": "row", "context_length": 32000}]).to_string(),
        ));
        state.app.settings.save(&config).unwrap();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let (tx, mut rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "system", "content": "s".repeat(300)}), json!({"role": "user", "content": "やあ"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", ToolSet::default(), &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default());
        assert!(matches!(agent.step(1).await, StepEnd::Answer(_)));
        drop(agent);
        drop(tx);
        let mut events = Vec::new();
        while let Some(event) = rx.recv().await {
            events.push(event);
        }
        let first_piece = events.iter().position(|event| event["type"] == "draft_token").expect("the answer streamed");
        let guess = events.iter().position(|event| event["type"] == "context").expect("a guess");
        assert!(guess < first_piece, "{events:?}");
        assert_eq!(events[guess]["estimated"], true);
        assert_eq!(events[guess]["context_length"], 32000);
        assert!(events[guess]["prompt_tokens"].as_u64().unwrap() >= 100, "{}", events[guess]);
    }

    /// AR-61: a task's child gets the same step as the conversation. A write
    /// that failed is remembered as a retryable failure and as work left
    /// undone, so an answer that skips it is sent back twice, once for each,
    /// before it is taken; the child used to report it as done at once.
    #[tokio::test]
    async fn a_child_is_sent_back_for_work_left_undone() {
        let base = scripted_model(vec![
            json!({"tool_calls": [{"index": 0, "id": "c1", "function": {"name": "write_file", "arguments": "{\"target\": \"/\", \"content\": \"x\"}"}}]}),
            json!({"content": "完了しました"}),
            json!({"content": "完了しました"}),
            json!({"content": "書けませんでした"}),
        ])
        .await;
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "gpu1", "model": "m", "id": "row"}]).to_string(),
        ));
        state.app.settings.save(&config).unwrap();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        let tools = tool_set_for_turn(&state, None).await;
        let (tx, _rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let role = AgentRole::Task { agent_id: "task-1", description: "d", receiver: models.row() };
        let messages = vec![json!({"role": "user", "content": "書いて"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, role, 10, messages, ChatSessionState::default()).with_hosts(test_files(&state, 1000));
        assert!(matches!(agent.step(1).await, StepEnd::Next));
        assert_eq!(agent.tool_calls, 1);
        assert!(matches!(agent.step(2).await, StepEnd::Next), "sent back after a retryable failure");
        assert!(matches!(agent.step(3).await, StepEnd::Next), "sent back for the write it did not do");
        match agent.step(4).await {
            StepEnd::Answer(answer) => assert_eq!(answer, "書けませんでした"),
            _ => panic!("the third answer is taken"),
        }
    }

    // ----- ai-router-2026-11-01.md A4: the reads of one reply run together.

    /// Calls of `list_files`, `c1`, `c2`, … (the arguments differ, so the loop
    /// guard counts them apart).
    fn list_calls(count: usize) -> Vec<Value> {
        (1..=count)
            .map(|index| {
                json!({"index": index - 1, "id": format!("c{index}"), "function": {"name": "list_files", "arguments": json!({"target": format!("/d{index}")}).to_string()}})
            })
            .collect()
    }

    /// A scripted model, a row for it, and the settings of the run: `width`
    /// is `ai_chat_max_parallel_reads`.
    async fn reads_context(replies: Vec<Value>, width: u64) -> (ServerChat, TurnModels) {
        let base = scripted_model(replies).await;
        let state = crate::api::test_support::test_chat();
        let mut config = state.app.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([{"service": "openai", "url": base, "group": "gpu1", "model": "m", "id": "row"}]).to_string(),
        ));
        config.ai_chat_max_parallel_reads = Some(width);
        state.app.settings.save(&config).unwrap();
        let models = TurnModels::resolve(&state, Some("row")).unwrap();
        (state, models)
    }

    fn hook<F, Fut>(run: F) -> ReadHook
    where
        F: Fn(ToolCall) -> Fut + Send + Sync + 'static,
        Fut: std::future::Future<Output = Result<ToolResult, ToolError>> + Send + 'static,
    {
        Arc::new(move |call| futures::FutureExt::boxed(run(call)))
    }

    fn listed(call: &ToolCall) -> Result<ToolResult, ToolError> {
        Ok(ToolResult::ok(&call.name, &call.id, 1, format!("listed {}", call.id)))
    }

    /// What the screen was told of the calls, in order: `tool_start c1`, ….
    fn calls_told(rx: &mut mpsc::Receiver<Value>) -> Vec<String> {
        let mut told = Vec::new();
        while let Ok(event) = rx.try_recv() {
            let kind = event["type"].as_str().unwrap_or("");
            if matches!(kind, "tool_start" | "tool_result" | "tool_error") {
                told.push(format!("{kind} {}", event["call_id"].as_str().unwrap_or("")));
            }
        }
        told
    }

    /// The ids of the tool messages the model will read, in order.
    fn answered_ids(agent: &AgentLoop) -> Vec<String> {
        agent
            .messages
            .iter()
            .filter(|message| message["role"] == "tool")
            .map(|message| message["tool_call_id"].as_str().unwrap_or("").to_string())
            .collect()
    }

    async fn run_step(agent: &mut AgentLoop<'_>, step: usize) -> StepEnd {
        tokio::time::timeout(Duration::from_secs(10), agent.step(step)).await.expect("the step finished: its reads ran together")
    }

    /// Three reads in a row start before any of them ends: each waits for the
    /// others at a barrier, which a loop that runs them one by one never
    /// passes.
    #[tokio::test]
    async fn reads_in_a_row_run_together() {
        let (state, models) = reads_context(vec![json!({"tool_calls": list_calls(3)})], 4).await;
        let tools = tool_set_for_turn(&state, None).await;
        let (tx, mut rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "user", "content": "見て"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default()).with_hosts(test_files(&state, 1000));
        let barrier = Arc::new(tokio::sync::Barrier::new(3));
        let begun = Arc::new(std::sync::Mutex::new(Vec::new()));
        agent.read_hook = Some(hook({
            let (barrier, begun) = (barrier.clone(), begun.clone());
            move |call| {
                let (barrier, begun) = (barrier.clone(), begun.clone());
                async move {
                    begun.lock().unwrap().push(format!("begin {}", call.id));
                    barrier.wait().await;
                    begun.lock().unwrap().push(format!("end {}", call.id));
                    listed(&call)
                }
            }
        }));
        assert!(matches!(run_step(&mut agent, 1).await, StepEnd::Next));
        let log = begun.lock().unwrap().clone();
        assert!(log[..3].iter().all(|line| line.starts_with("begin")), "{log:?}");
        assert_eq!(agent.tool_calls, 3);
        assert_eq!(answered_ids(&agent), ["c1", "c2", "c3"]);
        assert_eq!(
            calls_told(&mut rx),
            ["tool_start c1", "tool_start c2", "tool_start c3", "tool_result c1", "tool_result c2", "tool_result c3"]
        );
        assert!(agent.ctx.has_read, "the conversation has read");
    }

    /// The results are taken in the order of the calls, to the model, to the
    /// screen and in the trace, whichever read ends first: the first one here
    /// waits for the last.
    #[tokio::test]
    async fn results_keep_the_order_of_the_calls() {
        let (state, models) = reads_context(vec![json!({"tool_calls": list_calls(3)})], 4).await;
        let tools = tool_set_for_turn(&state, None).await;
        let (tx, mut rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "user", "content": "見て"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default()).with_hosts(test_files(&state, 1000));
        let last_is_done = Arc::new(tokio::sync::Notify::new());
        agent.read_hook = Some(hook({
            let last_is_done = last_is_done.clone();
            move |call| {
                let last_is_done = last_is_done.clone();
                async move {
                    match call.id.as_str() {
                        "c1" => last_is_done.notified().await,
                        "c3" => last_is_done.notify_one(),
                        _ => {}
                    }
                    listed(&call)
                }
            }
        }));
        assert!(matches!(run_step(&mut agent, 1).await, StepEnd::Next));
        assert_eq!(answered_ids(&agent), ["c1", "c2", "c3"]);
        let told = calls_told(&mut rx);
        assert_eq!(told[3..], ["tool_result c1", "tool_result c2", "tool_result c3"], "{told:?}");
        let traced = agent.ctx.tool_trace.iter().map(|event| event["call_id"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>();
        assert_eq!(traced, ["c1", "c2", "c3", "c1", "c2", "c3"]);
    }

    /// A call that is not a read ends the run: the reads before it are done
    /// before it starts, and the reads after it begin a run of their own.
    #[tokio::test]
    async fn a_call_that_is_not_a_read_ends_the_run() {
        let mut calls = list_calls(5);
        calls[2] = json!({"index": 2, "id": "c3", "function": {"name": "todo_write", "arguments": json!({"todos": [{"content": "x", "status": "completed"}]}).to_string()}});
        let (state, models) = reads_context(vec![json!({"tool_calls": calls})], 4).await;
        let tools = tool_set_for_turn(&state, None).await;
        let (tx, mut rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "user", "content": "見て"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default()).with_hosts(test_files(&state, 1000));
        // Each run is two reads: they pass the barrier only together.
        let barrier = Arc::new(tokio::sync::Barrier::new(2));
        agent.read_hook = Some(hook({
            let barrier = barrier.clone();
            move |call| {
                let barrier = barrier.clone();
                async move {
                    barrier.wait().await;
                    listed(&call)
                }
            }
        }));
        assert!(matches!(run_step(&mut agent, 1).await, StepEnd::Next));
        let told = calls_told(&mut rx).into_iter().filter(|line| !line.contains("todo")).collect::<Vec<_>>();
        assert_eq!(
            told,
            [
                "tool_start c1", "tool_start c2", "tool_result c1", "tool_result c2",
                "tool_start c3", "tool_result c3",
                "tool_start c4", "tool_start c5", "tool_result c4", "tool_result c5",
            ],
        );
        assert_eq!(answered_ids(&agent), ["c1", "c2", "c3", "c4", "c5"]);
        assert_eq!(agent.ctx.todos.len(), 1, "the checklist ran in between");
    }

    /// The setting is the most that run together: 1 is one by one, 2 makes
    /// runs of two.
    #[tokio::test]
    async fn the_setting_is_how_many_reads_run_together() {
        for (width, expected) in [
            (1, vec!["start c1", "end c1", "start c2", "end c2", "start c3", "end c3"]),
            (2, vec!["start c1", "start c2", "end c1", "end c2", "start c3", "end c3"]),
        ] {
            let (state, models) = reads_context(vec![json!({"tool_calls": list_calls(3)})], width).await;
            let tools = tool_set_for_turn(&state, None).await;
            let (tx, mut rx) = mpsc::channel(256);
            let policy = ApprovalPolicy::default();
            let messages = vec![json!({"role": "user", "content": "見て"})];
            let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default()).with_hosts(test_files(&state, 1000));
            agent.read_hook = Some(hook(|call| async move { listed(&call) }));
            assert!(matches!(run_step(&mut agent, 1).await, StepEnd::Next));
            let told = calls_told(&mut rx).into_iter().map(|line| line.replace("tool_result", "end").replace("tool_error", "end").replace("tool_", "")).collect::<Vec<_>>();
            // (One by one, a read is the real tool, which has no files here and
            // fails; the order is what is checked.)
            assert_eq!(told, expected, "width {width}");
        }
    }

    /// The same call twice is not run together: the loop guard counts the
    /// first one's failure before it looks at the second.
    #[tokio::test]
    async fn the_same_call_twice_is_not_run_together() {
        let same = |id: &str| json!({"index": 0, "id": id, "function": {"name": "list_files", "arguments": "{\"target\": \"/d\"}"}});
        let (state, models) = reads_context(vec![json!({"tool_calls": [same("c1")]}), json!({"content": "x"})], 4).await;
        let tools = tool_set_for_turn(&state, None).await;
        let (tx, _rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, vec![], ChatSessionState::default()).with_hosts(test_files(&state, 1000));
        let mut rest = VecDeque::from(vec![
            ToolCall { id: "c2".into(), name: "list_files".into(), arguments: json!({"target": "/e"}) },
            ToolCall { id: "c3".into(), name: "list_files".into(), arguments: json!({"target": "/d"}) },
        ]);
        let first = ToolCall { id: "c1".into(), name: "list_files".into(), arguments: json!({"target": "/d"}) };
        let batch = agent.take_batch(first, &mut rest, 4, 1);
        assert_eq!(batch.iter().map(|call| call.id.as_str()).collect::<Vec<_>>(), ["c1", "c2"]);
        assert_eq!(rest.len(), 1, "the repeat waits for the next run");
    }

    /// What may run together: the plain reads the loop has, not the media
    /// tools (they report progress and take the GPU), not code, not a tool of
    /// an MCP server that the host does not know to be a read, or one the loop
    /// does not have.
    #[tokio::test]
    async fn only_plain_reads_run_alongside() {
        let (state, models) = reads_context(vec![], 4).await;
        let tools = tool_set_for_turn(&state, None).await;
        let (tx, _rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, vec![], ChatSessionState::default()).with_hosts(test_files(&state, 1000));
        let call = |name: &str| ToolCall { id: "c".into(), name: name.into(), arguments: json!({"target": "/a"}) };
        for name in ["list_files", "search_files", "read_file", "grep_files", "search_rag"] {
            assert!(agent.runs_alongside(&call(name), 1), "{name}");
        }
        for name in ["write_file", "edit_file_replace", "todo_write", "task", "media_transcript", "video_frames", "run_code", "web_search", "mcp__srv__tool", "nothing"] {
            assert!(!agent.runs_alongside(&call(name), 1), "{name}");
        }
    }

    /// An MCP tool whose server says it only reads, and that the admin lets
    /// run unasked, runs beside other reads once the loop has loaded it; one
    /// that writes, or that asks for a card, does not, and ends the run.
    #[tokio::test]
    async fn an_mcp_tool_that_only_reads_runs_alongside() {
        let (state, models) = reads_context(vec![], 4).await;
        let mapping = |tool: &str, ask: bool, read_only: bool| McpToolMapping { exposed_name: format!("mcp__srv__{tool}"), server: "srv".into(), tool: tool.into(), kind: "tool".into(), require_approval: ask, read_only };
        let seeded = [("look", false, true), ("look_at", false, true), ("write", false, false), ("ask", true, true)];
        let mut offered = Vec::new();
        for (tool, ask, read_only) in seeded {
            let name = format!("mcp__srv__{tool}");
            state.chat.mcp.seed_for_test(&name, mapping(tool, ask, read_only)).await;
            offered.push(ToolDef { name, description: String::new(), parameters: json!({"type": "object", "properties": {}}), defer: None });
        }
        let mut tools = ToolSet::from_offered(offered, own_index());
        for (tool, _, _) in seeded {
            assert!(tools.load(&format!("mcp__srv__{tool}")).is_some());
        }
        let (tx, _rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, vec![], ChatSessionState::default()).with_hosts(test_files(&state, 1000));
        let call = |id: &str, tool: &str, arguments: Value| ToolCall { id: id.into(), name: format!("mcp__srv__{tool}"), arguments };
        assert!(agent.runs_alongside(&call("c", "look", json!({})), 1));
        for tool in ["write", "ask", "missing"] {
            assert!(!agent.runs_alongside(&call("c", tool, json!({})), 1), "{tool}");
        }
        let mut rest = std::collections::VecDeque::from(vec![
            call("c2", "look_at", json!({})),
            call("c3", "write", json!({})),
            call("c4", "look", json!({"n": 2})),
        ]);
        let batch = agent.take_batch(call("c1", "look", json!({})), &mut rest, 4, 1);
        assert_eq!(batch.iter().map(|call| call.id.as_str()).collect::<Vec<_>>(), ["c1", "c2"], "the write ends the run");
        assert_eq!(rest.len(), 2);
    }

    /// A row that confirms reads makes each read a card, and a card stops the
    /// loop: nothing runs together, and no call after the card begins.
    #[tokio::test]
    async fn a_read_that_is_a_card_is_not_run_together() {
        let (state, models) = reads_context(vec![json!({"tool_calls": list_calls(3)})], 4).await;
        let tools = tool_set_for_turn(&state, None).await;
        let (tx, mut rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let ctx = ChatSessionState { confirm_reads: true, ..ChatSessionState::default() };
        let messages = vec![json!({"role": "user", "content": "見て"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ctx).with_hosts(test_files(&state, 1000));
        agent.read_hook = Some(hook(|_| async { panic!("a card does not run its tool") }));
        assert!(matches!(run_step(&mut agent, 1).await, StepEnd::Pending { .. }));
        assert_eq!(calls_told(&mut rx), ["tool_start c1"]);
        assert_eq!(agent.tool_calls, 1);
    }

    /// A stop of the turn drops every read that is running, and each reports
    /// it as a single call does; the next step is the stop.
    #[tokio::test]
    async fn a_stop_ends_every_running_read() {
        let (state, models) = reads_context(vec![json!({"tool_calls": list_calls(3)})], 4).await;
        let tools = tool_set_for_turn(&state, None).await;
        let (tx, mut rx) = mpsc::channel(256);
        let policy = ApprovalPolicy::default();
        let messages = vec![json!({"role": "user", "content": "見て"})];
        let mut agent = AgentLoop::new(&state, 1000, &models, &policy, None, "/", tools, &tx, AgentRole::Conversation, 10, messages, ChatSessionState::default()).with_hosts(test_files(&state, 1000));
        let begun = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let dropped = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        agent.read_hook = Some(hook({
            let (begun, dropped) = (begun.clone(), dropped.clone());
            move |_| {
                let (begun, dropped) = (begun.clone(), dropped.clone());
                async move {
                    struct Dropped(Arc<std::sync::atomic::AtomicUsize>);
                    impl Drop for Dropped {
                        fn drop(&mut self) {
                            self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                        }
                    }
                    let _on_drop = Dropped(dropped);
                    begun.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    std::future::pending::<Result<ToolResult, ToolError>>().await
                }
            }
        }));
        let stop = tokio_util::sync::CancellationToken::new();
        let stopper = {
            let (stop, begun) = (stop.clone(), begun.clone());
            async move {
                while begun.load(std::sync::atomic::Ordering::SeqCst) < 3 {
                    tokio::task::yield_now().await;
                }
                stop.cancel();
            }
        };
        let (end, _) = tokio::time::timeout(
            Duration::from_secs(10),
            async { tokio::join!(crate::ai_chat::turn_stop::run_turn_stoppable(stop.clone(), async { agent.step(1).await }), stopper) },
        )
        .await
        .expect("the stop ended the reads");
        assert!(matches!(end, StepEnd::Next));
        assert_eq!(dropped.load(std::sync::atomic::Ordering::SeqCst), 3, "every running read was dropped");
        let told = calls_told(&mut rx);
        assert_eq!(told[3..], ["tool_error c1", "tool_error c2", "tool_error c3"], "{told:?}");
        assert_eq!(answered_ids(&agent), ["c1", "c2", "c3"]);
        let stopped = crate::ai_chat::turn_stop::run_turn_stoppable(stop, async { agent.step(2).await }).await;
        assert!(matches!(stopped, StepEnd::Stopped(None)));
    }
}
