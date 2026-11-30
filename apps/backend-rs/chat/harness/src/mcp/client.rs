//! The SDK's client of one server: its details, the roots it lists, and its
//! transports' options.

use super::*;

#[async_trait::async_trait]
impl rust_mcp_sdk::mcp_client::ClientHandler for AiChatMcpClientHandler {
    async fn handle_list_roots_request(
        &self,
        _params: Option<RequestParams>,
        _runtime: &dyn McpClient,
    ) -> std::result::Result<ListRootsResult, RpcError> {
        Ok(ListRootsResult {
            meta: None,
            roots: self
                .roots
                .iter()
                .filter_map(root_from_value)
                .collect::<Vec<_>>(),
        })
    }
}

pub fn mcp_client_details(roots: &[Value]) -> InitializeRequestParams {
    let mut capabilities = ClientCapabilities::default();
    if !roots.is_empty() {
        capabilities.roots = Some(ClientRoots {
            list_changed: Some(false),
        });
    }
    InitializeRequestParams {
        capabilities,
        client_info: Implementation {
            name: "fs-ai-chat".into(),
            version: "0.1.0".into(),
            title: Some("FS AIChat Rust Client".into()),
            description: Some("Rust AIChat MCP client".into()),
            icons: Vec::new(),
            website_url: None,
        },
        protocol_version: LATEST_PROTOCOL_VERSION.into(),
        meta: None,
    }
}

/// `run` is the server's lease (a stdio server as root has one: its uid and its
/// home) and `proxy` the egress proxy's URL, for a stdio server with
/// `network = true` (its environment sends every runtime's HTTP client there).
pub fn create_mcp_client(
    spec: &McpServerSpec,
    deployment: &dyn Deployment,
    run: &StdioRun,
    proxy: Option<&str>,
) -> Result<Arc<rust_mcp_sdk::mcp_client::ClientRuntime>, String> {
    let roots = deployment.mcp_roots();
    let timeout = deployment.mcp_timeout();
    let client_details = mcp_client_details(&roots);
    let handler = AiChatMcpClientHandler::new(roots);
    if spec.transport == "stdio" {
        // The definition's own variables, and the proxy's when the server may
        // reach the web: the proxy's win, since a server that names another
        // proxy would be sent past the one the firewall allows.
        let mut env = spec.env.clone();
        if let (true, Some(proxy)) = (spec.network, proxy) {
            env.extend(ai_chat_base::confine::proxy_environment(proxy));
        }
        // The launch takes out of the server's environment every variable of the
        // chat server's own by name (`env -u`), except the ones this server is given:
        // the unit's HTTP_PROXY and HTTPS_PROXY are the chat server's, and the proxy
        // variables of a `network = true` server are set by name to the same.
        let given = McpServerSpec { env, ..spec.clone() };
        let (command, args) = stdio_launch(&given, deployment.environment_names(), &deployment.hidden_places(), run.lease.as_ref())?;
        let env = launch_environment(&given, run.lease.is_some());
        let transport = StdioTransport::create_with_server_launch(
            command,
            args,
            if env.is_empty() { None } else { Some(env) },
            mcp_transport_options(timeout),
        )
        .map_err(|e| e.to_string())?;
        return Ok(client_runtime::create_client(
            rust_mcp_sdk::mcp_client::McpClientOptions {
                client_details,
                transport,
                handler: handler.to_mcp_client_handler(),
                task_store: None,
                server_task_store: None,
                message_observer: None,
            },
        ));
    }
    if spec.transport == "sse" {
        let transport = ClientSseTransport::new(
            &spec.url,
            ClientSseTransportOptions {
                request_timeout: timeout,
                custom_headers: optional_headers(&spec.headers),
                ..ClientSseTransportOptions::default()
            },
        )
        .map_err(|e| e.to_string())?;
        return Ok(client_runtime::create_client(
            rust_mcp_sdk::mcp_client::McpClientOptions {
                client_details,
                transport,
                handler: handler.to_mcp_client_handler(),
                task_store: None,
                server_task_store: None,
                message_observer: None,
            },
        ));
    }
    Ok(client_runtime::with_transport_options(
        client_details,
        StreamableTransportOptions {
            mcp_url: spec.url.clone(),
            request_options: mcp_request_options(&spec.headers, timeout),
        },
        handler,
        None,
        None,
        None,
    ))
}

pub fn mcp_transport_options(timeout: Duration) -> TransportOptions {
    TransportOptions {
        timeout,
        ..TransportOptions::default()
    }
}

pub fn mcp_request_options(headers: &HashMap<String, String>, timeout: Duration) -> RequestOptions {
    RequestOptions {
        request_timeout: timeout,
        custom_headers: optional_headers(headers),
        ..RequestOptions::default()
    }
}

pub fn optional_headers(headers: &HashMap<String, String>) -> Option<HashMap<String, String>> {
    if headers.is_empty() {
        None
    } else {
        Some(headers.clone())
    }
}
