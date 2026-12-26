//! The connections (the table of one open client per server): connecting through
//! the egress proxy, closing an idle one, and a request on one.

use super::*;

/// The code of an error of the SDK, from its type: `stdio` says the server is a program
/// of ours (an I/O error is then a start that failed, not a network that did not answer).
pub fn classify_sdk_error(error: &McpSdkError, stdio: bool) -> McpFailureCode {
    match error {
        McpSdkError::Transport(error) => match error {
            TransportError::Http(status) if matches!(status.as_u16(), 401 | 403) => McpFailureCode::Unauthorized,
            TransportError::Http(_) | TransportError::FailedToOpenSSEStream(_) | TransportError::SendFailure(_) | TransportError::SessionExpired => McpFailureCode::Unreachable,
            TransportError::HttpConnection(error) if error.is_timeout() => McpFailureCode::Timeout,
            TransportError::HttpConnection(error) if error.status().is_some_and(|status| matches!(status.as_u16(), 401 | 403)) => McpFailureCode::Unauthorized,
            TransportError::HttpConnection(_) => McpFailureCode::Unreachable,
            TransportError::Io(_) | TransportError::ProcessError(_) => if stdio { McpFailureCode::NotStarted } else { McpFailureCode::Unreachable },
            TransportError::Cancelled(_) | TransportError::ShutdownTimeout => McpFailureCode::Timeout,
            _ => McpFailureCode::Protocol,
        },
        McpSdkError::Io(_) => if stdio { McpFailureCode::NotStarted } else { McpFailureCode::Unreachable },
        _ => McpFailureCode::Protocol,
    }
}

/// The egress proxy of the MCP servers (RS5): a stdio server with
/// `network = true` and the library's own HTTP and SSE clients reach the web
/// through it and nothing else; it holds them to public addresses on ports 80 and
/// 443 and resolves the names itself. One for the whole process on the port the
/// installer's firewall rule names; the tests have one for each connection, on any
/// port, since a test's runtime ends with the test.
#[cfg(not(any(test, feature = "test-support")))]
async fn mcp_egress() -> Result<Arc<ai_chat_base::egress_proxy::EgressProxy>, String> {
    static EGRESS: tokio::sync::OnceCell<Arc<ai_chat_base::egress_proxy::EgressProxy>> = tokio::sync::OnceCell::const_new();
    EGRESS
        .get_or_try_init(|| async {
            ai_chat_base::egress_proxy::EgressProxy::start_on(
                ai_chat_base::egress_proxy::EgressPolicy::public_web(),
                ai_chat_base::setup_constants::MCP_EGRESS_PORT,
            )
            .await
            .map(Arc::new)
            .map_err(|error| {
                format!("the MCP egress proxy cannot listen on 127.0.0.1:{}: {error}", ai_chat_base::setup_constants::MCP_EGRESS_PORT)
            })
        })
        .await
        .cloned()
}

#[cfg(any(test, feature = "test-support"))]
async fn mcp_egress() -> Result<Arc<ai_chat_base::egress_proxy::EgressProxy>, String> {
    ai_chat_base::egress_proxy::EgressProxy::start(ai_chat_base::egress_proxy::EgressPolicy::public_web())
        .await
        .map(Arc::new)
        .map_err(|error| format!("the MCP egress proxy cannot start: {error}"))
}

/// Why this server's requests would not go through the egress proxy, or `None`.
/// A stdio server is kept to it by its environment and the firewall; an HTTP or
/// SSE server by the process's own (`library_proxy_problem`), which the tests
/// leave alone: their servers are on the loopback.
fn egress_problem(spec: &McpServerSpec, library_problem: &(dyn Fn() -> Option<String> + Sync)) -> Option<String> {
    if spec.transport == "stdio" {
        return None;
    }
    library_problem()
}

/// What `connect` asks about the process's environment: the real check, and, in the tests, none (their
/// servers are on the loopback and their environment names no proxy; the tests that want the check
/// call [`connect_with`] with one).
#[cfg(not(any(test, feature = "test-support")))]
fn library_problem_here() -> Option<String> {
    ai_chat_base::confine::library_proxy_problem_here()
}

#[cfg(any(test, feature = "test-support"))]
fn library_problem_here() -> Option<String> {
    None
}

/// A connection that has been left this long is asked `ping` before it is
/// used again: a server that died meanwhile is found out before the call, not
/// by it.
pub const MCP_PING_AFTER: Duration = Duration::from_secs(10);

impl McpConnection {
    /// A request starts: the guard, whether the connection had answered
    /// before, and how long it had been left.
    pub fn begin(self: &Arc<Self>) -> (InFlight, bool, Duration) {
        let mut usage = self.usage.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        let idle_for = usage.last_used.elapsed();
        usage.in_flight += 1;
        (InFlight(self.clone()), usage.served > 0, idle_for)
    }

    pub fn served(&self) {
        self.usage.lock().unwrap_or_else(std::sync::PoisonError::into_inner).served += 1;
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// Whether the server answers: any answer of its own does (a server with
    /// no `ping` says so), a connection that is gone or silent does not.
    pub async fn answers(&self) -> bool {
        let limit = self.ping_limit;
        match tokio::time::timeout(limit, self.client.ping(None, Some(limit))).await {
            Ok(Ok(_)) => true,
            Ok(Err(error)) => !is_connection_error(&error),
            Err(_) => false,
        }
    }

    /// Ends the client, and with it the stdio process; what is left of it is
    /// swept when this is dropped and no other stdio server is running.
    pub async fn close(&self) {
        if self.closed.swap(true, std::sync::atomic::Ordering::SeqCst) {
            return;
        }
        let _ = tokio::time::timeout(Duration::from_secs(5), self.client.shut_down()).await;
    }
}

impl McpPool {
    pub fn slot(&self, name: &str) -> Arc<McpSlot> {
        let mut slots = self.slots.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        slots.entry(name.to_string()).or_default().clone()
    }

    /// The server's connection, opened when there is none, for a request to
    /// run on; and whether it had answered before (a request that fails on
    /// such a connection may be put to a new one).
    pub async fn acquire(&self, spec: &McpServerSpec, idle: Duration, deployment: &dyn Deployment) -> Result<(Arc<McpConnection>, InFlight, bool), McpFailure> {
        let slot = self.slot(&spec.name);
        for _ in 0..2 {
            let (connection, in_flight, was_used, idle_for) = Self::checkout(&slot, spec, idle, deployment).await?;
            if was_used && idle_for >= MCP_PING_AFTER && !connection.answers().await {
                drop(in_flight);
                self.discard(&spec.name, &connection).await;
                continue;
            }
            return Ok((connection, in_flight, was_used));
        }
        Err(McpFailure::new(McpFailureCode::Timeout, format!("MCP server {} did not answer", spec.name)))
    }

    pub async fn checkout(
        slot: &Arc<McpSlot>,
        spec: &McpServerSpec,
        idle: Duration,
        deployment: &dyn Deployment,
    ) -> Result<(Arc<McpConnection>, InFlight, bool, Duration), McpFailure> {
        let signature = spec.to_value().to_string();
        let mut live = slot.live.lock().await;
        if let Some(connection) = live.clone() {
            if connection.signature == signature && !connection.is_closed() {
                let (in_flight, was_used, idle_for) = connection.begin();
                return Ok((connection, in_flight, was_used, idle_for));
            }
            // A definition that changed, or a connection that was closed.
            *live = None;
            connection.close().await;
        }
        let connection = connect(spec, signature, deployment).await?;
        let (in_flight, was_used, idle_for) = connection.begin();
        *live = Some(connection.clone());
        watch_idle(slot.clone(), &connection, idle);
        Ok((connection, in_flight, was_used, idle_for))
    }

    /// Takes `connection` out of the pool (if it is still the server's) and
    /// closes it.
    pub async fn discard(&self, name: &str, connection: &Arc<McpConnection>) {
        let slot = self.slot(name);
        {
            let mut live = slot.live.lock().await;
            if live.as_ref().is_some_and(|current| Arc::ptr_eq(current, connection)) {
                *live = None;
            }
        }
        connection.close().await;
    }

    /// Closes the connections of the servers `keep` does not name.
    pub async fn retain(&self, keep: impl Fn(&str) -> bool) {
        let slots = self
            .slots
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .filter(|(name, _)| !keep(name))
            .map(|(_, slot)| slot.clone())
            .collect::<Vec<_>>();
        for slot in slots {
            let taken = slot.live.lock().await.take();
            if let Some(connection) = taken {
                connection.close().await;
            }
        }
    }
}

/// A new connection: the process started (or the session opened) and
/// initialized.
pub async fn connect(spec: &McpServerSpec, signature: String, deployment: &dyn Deployment) -> Result<Arc<McpConnection>, McpFailure> {
    connect_with(spec, signature, deployment, &library_problem_here).await
}

/// [`connect`] with the check of the environment given.
pub async fn connect_with(spec: &McpServerSpec, signature: String, deployment: &dyn Deployment, library_problem: &(dyn Fn() -> Option<String> + Sync)) -> Result<Arc<McpConnection>, McpFailure> {
    // A server whose requests would not go through the egress proxy is not
    // started: the library's HTTP clients are the chat server's own, at no
    // firewall's mercy (`library_proxy_problem`).
    if let Some(problem) = egress_problem(spec, library_problem) {
        return Err(McpFailure::new(McpFailureCode::Blocked, format!("MCP server {} is not connected: {problem}", spec.name)));
    }
    // Before the client (dropped after it).
    let run = StdioRun::begin(spec).map_err(|message| McpFailure::new(McpFailureCode::NotStarted, message))?;
    // The proxy a stdio server with `network = true` is sent to, and the one
    // the library's clients are sent to (by the unit's environment): both are
    // this one, started before the first of them is.
    let egress = if spec.network || spec.transport != "stdio" { Some(mcp_egress().await.map_err(|message| McpFailure::new(McpFailureCode::Blocked, message))?) } else { None };
    let proxy = if spec.network && spec.transport == "stdio" { egress.as_ref().map(|proxy| proxy.url()) } else { None };
    let client = create_mcp_client(spec, deployment, &run, proxy.as_deref()).map_err(|message| McpFailure::new(McpFailureCode::NotStarted, message))?;
    client.clone().start().await.map_err(|error| McpFailure::new(classify_sdk_error(&error, spec.transport == "stdio"), error.to_string()))?;
    Ok(Arc::new(McpConnection {
        client,
        _run: run,
        _egress: egress,
        signature,
        ping_limit: deployment.mcp_timeout().min(Duration::from_secs(5)),
        usage: std::sync::Mutex::new(ConnectionUse { in_flight: 0, last_used: Instant::now(), served: 0 }),
        closed: std::sync::atomic::AtomicBool::new(false),
    }))
}

/// Closes `connection` once it has been left alone for `idle`. The check is
/// made under the slot's lock, where a request takes the connection, so a
/// connection is not closed under one that is taking it. The watcher does not
/// keep the connection alive: one that was closed another way is dropped (and
/// its stdio process swept for) at once, not when the watcher next wakes.
pub fn watch_idle(slot: Arc<McpSlot>, connection: &Arc<McpConnection>, idle: Duration) {
    let weak = Arc::downgrade(connection);
    tokio::spawn(async move {
        loop {
            let wait = {
                let Some(connection) = weak.upgrade() else { return };
                if connection.is_closed() {
                    return;
                }
                let usage = connection.usage.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                if usage.in_flight > 0 {
                    idle
                } else {
                    idle.saturating_sub(usage.last_used.elapsed())
                }
            };
            if !wait.is_zero() {
                tokio::time::sleep(wait).await;
                continue;
            }
            let mut live = slot.live.lock().await;
            let Some(connection) = weak.upgrade() else { return };
            let unused = {
                let usage = connection.usage.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
                usage.in_flight == 0 && usage.last_used.elapsed() >= idle
            };
            if !unused {
                continue;
            }
            if live.as_ref().is_some_and(|current| Arc::ptr_eq(current, &connection)) {
                *live = None;
            }
            drop(live);
            connection.close().await;
            return;
        }
    });
}

/// A failure of the connection itself, not an answer the server gave: the
/// process is gone, the session expired, the line broke.
pub fn is_connection_error(error: &McpSdkError) -> bool {
    match error {
        McpSdkError::Transport(error) => !matches!(error, TransportError::JsonrpcError(_) | TransportError::Configuration { .. }),
        McpSdkError::Io(_) | McpSdkError::Join(_) => true,
        // The client's own "no transport" after it was shut down; the server's
        // answers are errors with a code and a message of their own.
        McpSdkError::RpcError(error) => error.message.contains("closed") || error.message.contains("does not exist"),
        _ => false,
    }
}

/// A failure that means the request never reached the server: the write that
/// failed, the session that was gone, the connection that was not made.
pub fn not_delivered(error: &McpSdkError) -> bool {
    match error {
        McpSdkError::Transport(error) => matches!(
            error,
            TransportError::SendFailure(_)
                | TransportError::SessionExpired
                | TransportError::FailedToOpenSSEStream(_)
                | TransportError::Io(_)
        ),
        McpSdkError::Io(_) => true,
        McpSdkError::RpcError(error) => error.message.contains("closed") || error.message.contains("does not exist"),
        _ => false,
    }
}

/// The most of one kind (tools, resources, prompts) a server's list is read to,
/// and the most pages it is asked for: a server that never ends its list, or
/// gives an endless one, is cut.
const MAX_LISTED: usize = 1000;
const MAX_LIST_PAGES: usize = 50;

/// Every page of a list (`nextCursor`), one after another, and the cursor where
/// it was cut, if it was. `page` asks for the page at a cursor.
async fn all_pages<T, F, Fut>(server: &str, what: &str, mut page: F) -> Result<(Vec<T>, Option<String>), McpSdkError>
where
    F: FnMut(Option<rust_mcp_sdk::schema::PaginatedRequestParams>) -> Fut,
    Fut: std::future::Future<Output = Result<(Vec<T>, Option<String>), McpSdkError>>,
{
    let mut listed = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..MAX_LIST_PAGES {
        let at = cursor.take().map(|cursor| rust_mcp_sdk::schema::PaginatedRequestParams { cursor: Some(cursor), meta: None });
        let (items, next) = page(at).await?;
        listed.extend(items);
        cursor = next;
        if cursor.is_none() || listed.len() >= MAX_LISTED {
            break;
        }
    }
    if cursor.is_some() || listed.len() > MAX_LISTED {
        listed.truncate(MAX_LISTED);
        tracing::warn!(server, what, listed = listed.len(), "an MCP server's list is longer than is read; the rest is left out");
    }
    Ok((listed, cursor))
}

/// One request of a call, on the open client.
pub async fn request(
    client: &rust_mcp_sdk::mcp_client::ClientRuntime,
    mapping: &McpToolMapping,
    arguments: &Value,
) -> Result<McpReply, McpSdkError> {
    Ok(match mapping.kind.as_str() {
        "tool" => McpReply::Tool(
            client
                .request_tool_call(CallToolRequestParams {
                    name: mapping.tool.clone(),
                    arguments: Some(arguments.as_object().cloned().unwrap_or_default()),
                    meta: None,
                    task: None,
                })
                .await?,
        ),
        "resource_read" => McpReply::Resource(
            client
                .request_resource_read(ReadResourceRequestParams {
                    uri: field_str(arguments, "uri").unwrap_or_default().to_string(),
                    meta: None,
                })
                .await?,
        ),
        "prompt_get" => {
            let prompt_args = arguments
                .get("arguments")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            McpReply::Prompt(
                client
                    .request_prompt(GetPromptRequestParams {
                        name: field_str(arguments, "name").unwrap_or_default().to_string(),
                        arguments: if prompt_args.is_empty() {
                            None
                        } else {
                            Some(
                                prompt_args
                                    .into_iter()
                                    .map(|(key, value)| {
                                        let string_value = value
                                            .as_str()
                                            .map(str::to_string)
                                            .unwrap_or_else(|| value.to_string());
                                        (key, string_value)
                                    })
                                    .collect::<BTreeMap<_, _>>(),
                            )
                        },
                        meta: None,
                    })
                    .await?,
            )
        }
        "resource_list" => {
            let (resources, next_cursor) = all_pages(&mapping.server, "resources", |at| async move { client.request_resource_list(at).await.map(|list| (list.resources, list.next_cursor)) }).await?;
            McpReply::Resources(rust_mcp_sdk::schema::ListResourcesResult { meta: None, next_cursor, resources })
        }
        "prompt_list" => {
            let (prompts, next_cursor) = all_pages(&mapping.server, "prompts", |at| async move { client.request_prompt_list(at).await.map(|list| (list.prompts, list.next_cursor)) }).await?;
            McpReply::Prompts(rust_mcp_sdk::schema::ListPromptsResult { meta: None, next_cursor, prompts })
        }
        _ => McpReply::Nothing,
    })
}

/// What the server listed: tools (with whether each says it only reads),
/// resources and prompts.
pub async fn list_server(
    client: &rust_mcp_sdk::mcp_client::ClientRuntime,
    spec: &McpServerSpec,
    has_roots: bool,
) -> Result<DiscoveredServer, McpSdkError> {
    let server_name = spec.name.as_str();
    let mut tools = Vec::new();
    let mut resources = Vec::new();
    let mut resource_templates = Vec::new();
    let mut prompts = Vec::new();
    let capabilities = json!({
        "tools": client.server_has_tools(),
        "resources": client.server_has_resources(),
        "prompts": client.server_has_prompts(),
        "roots": has_roots,
        "transport": spec.transport,
    });
    if client.server_has_tools().unwrap_or(false) {
        let (listed, _) = all_pages(server_name, "tools", |at| async move { client.request_tool_list(at).await.map(|list| (list.tools, list.next_cursor)) }).await?;
        tools.extend(listed.into_iter().filter_map(|tool| {
            let name = tool.name.trim().to_string();
            if name.is_empty() {
                return None;
            }
            if !spec.allow_tools.is_empty() && !spec.allow_tools.contains(&name) {
                return None;
            }
            if spec.deny_tools.contains(&name) {
                return None;
            }
            let read_only = tool.annotations.as_ref().and_then(|annotations| annotations.read_only_hint).unwrap_or(false);
            let desc = tool.description.unwrap_or_default();
            let params = serde_json::to_value(tool.input_schema)
                .unwrap_or_else(|_| json!({"type":"object","properties":{}}));
            Some(json!({
                "name": format!(
                    "mcp__{}__{}",
                    safe_name_with_fallback(server_name, "server"),
                    safe_name_with_fallback(&name, "tool")
                ),
                "description": format!("[MCP:{}] {}", server_name, desc),
                "parameters": params,
                "mcp": {
                    "server": server_name,
                    "requires_approval": spec.requires_approval(&name),
                    "tool": name,
                    "kind": "tool",
                    "read_only": read_only,
                }
            }))
        }));
    }
    if spec.expose_resources && client.server_has_resources().unwrap_or(false) {
        if let Ok((listed, _)) = all_pages(server_name, "resources", |at| async move { client.request_resource_list(at).await.map(|list| (list.resources, list.next_cursor)) }).await {
            resources.extend(listed.into_iter().map(|res| {
                json!({
                    "name": res.name,
                    "description": res.description,
                    "uri": res.uri,
                    "mime_type": res.mime_type,
                })
            }));
        }
        if let Ok((listed, _)) = all_pages(server_name, "resource templates", |at| async move { client.request_resource_template_list(at).await.map(|list| (list.resource_templates, list.next_cursor)) }).await {
            resource_templates.extend(listed.into_iter().map(|res| {
                json!({
                    "name": res.name,
                    "description": res.description,
                    "uri_template": res.uri_template,
                })
            }));
        }
        tools.extend(resource_tools(server_name, |tool| spec.requires_approval(tool)));
    }
    if spec.expose_prompts && client.server_has_prompts().unwrap_or(false) {
        if let Ok((listed, _)) = all_pages(server_name, "prompts", |at| async move { client.request_prompt_list(at).await.map(|list| (list.prompts, list.next_cursor)) }).await {
            prompts.extend(listed.into_iter().map(|prompt| {
                json!({
                    "name": prompt.name,
                    "description": prompt.description,
                })
            }));
        }
        tools.extend(prompt_tools(server_name, |tool| spec.requires_approval(tool)));
    }
    Ok(DiscoveredServer {
        tools,
        resources,
        resource_templates,
        prompts,
        capabilities,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    /// The pages of a list are read to their end, each at the cursor the one before gave;
    /// a list with no end is cut, and a page that fails is the list's failure.
    #[tokio::test]
    async fn a_list_is_read_page_by_page_and_no_further_than_its_limits() {
        let asked = Mutex::new(Vec::new());
        let of = |at: Option<rust_mcp_sdk::schema::PaginatedRequestParams>| {
            let at = at.and_then(|at| at.cursor);
            asked.lock().unwrap().push(at.clone());
            at.map_or(0, |at| at.parse::<usize>().unwrap())
        };
        let three = |at| {
            let page = of(at);
            async move { Ok((vec![page * 2, page * 2 + 1], (page < 2).then(|| (page + 1).to_string()))) }
        };
        assert_eq!(all_pages("s", "tools", three).await.unwrap(), ((0..6).collect::<Vec<_>>(), None));
        assert_eq!(*asked.lock().unwrap(), [None, Some("1".to_string()), Some("2".to_string())]);

        let endless = |size: usize| move |_at: Option<rust_mcp_sdk::schema::PaginatedRequestParams>| async move { Ok((vec![0u8; size], Some("again".to_string()))) };
        let (few, cut) = all_pages("s", "tools", endless(1)).await.unwrap();
        assert_eq!((few.len(), cut.as_deref()), (MAX_LIST_PAGES, Some("again")));
        assert_eq!(all_pages("s", "tools", endless(MAX_LISTED - 1)).await.unwrap().0.len(), MAX_LISTED);

        let failing = |at| {
            let page = of(at);
            async move { if page == 0 { Ok((vec![0u8], Some("1".to_string()))) } else { Err(McpSdkError::Io(std::io::Error::other("gone"))) } }
        };
        assert!(all_pages("s", "tools", failing).await.is_err());
    }
}
