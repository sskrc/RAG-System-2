//! The host's discovery: the status it shows, the sweep that lists the servers'
//! tools, resources and prompts, and the name table they are registered in.

use super::*;

/// The MCP host's state for `/ai/status` and the chat's metadata
/// (security-review-2026-10-06.md SR-24). Everyone gets the server names, the
/// counts and the errors, with the URLs in them taken out. The servers'
/// definitions (command, args, env, url, headers), where an admin may have
/// put a connection string or a key under any name, go to an admin only:
/// hiding values by their key's name left `args` and URLs in plain view.
pub async fn mcp_host_status(host: &Arc<McpHost>, admin: bool) -> Value {
    host.status(admin).await
}

/// `McpHost::status` over a snapshot: the public part, and for an admin the
/// definitions and capabilities as well (security-review-2026-10-06.md SR-24).
pub fn status_value(config: &HashMap<String, Value>, guard: &McpHostState, admin: bool, enabled: bool, roots: usize) -> Value {
    let mut servers = config.keys().cloned().collect::<Vec<_>>();
    servers.sort();
    let errors = guard
        .errors
        .iter()
        .map(|error| {
            if admin {
                return error.clone();
            }
            json!({
                "server": error.get("server").cloned().unwrap_or(Value::Null),
                "error": without_urls(error.get("error").and_then(Value::as_str).unwrap_or("")),
                "code": error.get("code").cloned().unwrap_or(Value::Null),
            })
        })
        .collect::<Vec<_>>();
    let mut status = json!({
        "enabled": enabled,
        "configured": !config.is_empty(),
        "servers": servers,
        "tool_count": guard.tools.len(),
        "resource_count": guard.resources.values().map(|v| v.len()).sum::<usize>(),
        "resource_template_count": guard.resource_templates.values().map(|v| v.len()).sum::<usize>(),
        "prompt_count": guard.prompts.values().map(|v| v.len()).sum::<usize>(),
        "root_count": roots,
        "errors": errors,
    });
    if admin {
        if let Some(obj) = status.as_object_mut() {
            obj.insert(
                "capabilities".to_string(),
                redacted_config(json!(guard.capabilities.clone())),
            );
            obj.insert("config".to_string(), redacted_config(json!(config.clone())));
        }
    }
    status
}

impl McpHost {
    pub fn new(deployment: Arc<dyn Deployment>) -> Self {
        Self {
            state: tokio::sync::Mutex::new(McpHostState::default()),
            refresh_lock: tokio::sync::Mutex::new(()),
            refreshing: Arc::default(),
            pool: McpPool::default(),
            deployment,
            #[cfg(any(test, feature = "test-support"))]
            config_override: None,
            #[cfg(any(test, feature = "test-support"))]
            idle_override: None,
        }
    }

    /// A host over `raw` (the shape of the deployment's `mcp_servers`) that closes a
    /// connection left alone for `idle`.
    #[cfg(any(test, feature = "test-support"))]
    pub fn with_config(raw: Value, idle: Duration) -> Self {
        Self { config_override: Some(raw), idle_override: Some(idle), ..Self::default() }
    }

    /// The roots the servers are told of.
    pub fn roots(&self) -> Vec<Value> {
        self.deployment.mcp_roots()
    }

    pub fn enabled(&self) -> bool {
        self.deployment.mcp_enabled()
    }

    pub fn idle_timeout(&self) -> Duration {
        #[cfg(any(test, feature = "test-support"))]
        if let Some(idle) = self.idle_override {
            return idle;
        }
        self.deployment.mcp_idle()
    }

    pub fn load_config(&self) -> HashMap<String, Value> {
        #[cfg(any(test, feature = "test-support"))]
        if let Some(raw) = &self.config_override {
            return extract_servers(raw);
        }
        if !self.enabled() {
            return HashMap::new();
        }
        extract_servers(&self.deployment.mcp_servers())
    }

    pub async fn status(self: &Arc<Self>, admin: bool) -> Value {
        // Never discover inline: a sweep starts every configured server and
        // lists its tools, each with a 20s timeout, so a status poll would
        // take that long whenever one is unreachable. Report the cached
        // snapshot and let a background sweep refresh it.
        // The configured set comes from the live config, so it is right even
        // before the first sweep lands; the counts come from the snapshot.
        let config = self.load_config();
        if !self.cache_is_fresh(&self.config_signature(&config)).await {
            self.spawn_refresh();
        }
        let guard = self.state.lock().await;
        status_value(&config, &guard, admin, self.enabled(), self.roots().len())
    }

    /// The tools to offer a turn. An old list is returned at once and a new
    /// one is fetched behind it: a turn does not wait for servers to answer
    /// again. Only while there is no list (the first turn after a start, or
    /// after the definitions changed) does it wait, for the servers asked
    /// together and for the deployment's `mcp_timeout` at most. What `policy` takes
    /// out (a server's provider `mcp:<server>`, or a tool by its name) is not
    /// in it.
    pub async fn tool_definitions(self: &Arc<Self>, policy: &ToolPolicy) -> Vec<Value> {
        self.listed().await;
        let guard = self.state.lock().await;
        guard
            .tools
            .iter()
            .filter(|tool| {
                let name = tool.get("name").and_then(Value::as_str).unwrap_or("");
                guard.tool_map.get(name).is_none_or(|mapping| mapping.allowed_by(policy))
            })
            .cloned()
            .collect()
    }

    /// The names of the tools a turn of `policy` would be offered, as the last
    /// list says: never discovered inline (as `status`), so a caller that asks
    /// what a turn can do does not wait for the servers. A list that is old or
    /// missing is fetched behind the answer.
    pub async fn offered_names(self: &Arc<Self>, policy: &ToolPolicy) -> Vec<String> {
        let config = self.load_config();
        if config.is_empty() {
            return Vec::new();
        }
        if !self.cache_is_fresh(&self.config_signature(&config)).await {
            self.spawn_refresh();
        }
        let guard = self.state.lock().await;
        guard
            .tools
            .iter()
            .filter_map(|tool| tool.get("name").and_then(Value::as_str))
            .filter(|name| !name.is_empty() && guard.tool_map.get(*name).is_none_or(|mapping| mapping.allowed_by(policy)))
            .map(str::to_string)
            .collect()
    }

    /// Whether a call of `exposed_name` may run beside other reads: a tool
    /// the server says only reads (`readOnlyHint`) that the admin lets run
    /// without a card. The hint is the server's word, so it counts only for
    /// a tool the admin has already let go unasked (`requireApproval`,
    /// `autoApprove`). Not known while the list is being swapped: not beside.
    pub fn runs_alongside(&self, exposed_name: &str) -> bool {
        self.state.try_lock().is_ok_and(|guard| {
            guard
                .tool_map
                .get(exposed_name)
                .is_some_and(|mapping| mapping.kind == "tool" && mapping.read_only && !mapping.require_approval)
        })
    }

    pub fn config_signature(&self, config: &HashMap<String, Value>) -> String {
        serde_json::to_string(&json!({
            "servers": config,
            "roots": self.roots(),
        }))
        .unwrap_or_default()
    }

    /// True when the cached snapshot still matches the configuration and has
    /// not expired — i.e. a discovery sweep would be redundant.
    pub async fn cache_is_fresh(&self, signature: &str) -> bool {
        let guard = self.state.lock().await;
        guard.cache_signature == signature
            && guard
                .cache_expires_at
                .is_some_and(|expires| expires > Instant::now())
    }

    /// A list for the current definitions: waits for a sweep only when there
    /// is none, and starts one behind an old list.
    pub async fn listed(self: &Arc<Self>) {
        let signature = self.config_signature(&self.load_config());
        let (fresh, known) = {
            let guard = self.state.lock().await;
            let known = guard.cache_signature == signature && guard.cache_expires_at.is_some();
            (known && guard.cache_expires_at.is_some_and(|expires| expires > Instant::now()), known)
        };
        if fresh {
            return;
        }
        if known {
            self.spawn_refresh();
            return;
        }
        self.refresh().await;
    }

    /// Refresh off the request path, so a slow or unreachable MCP server
    /// delays only the next snapshot, never the caller.
    /// Whether it started one: not while one it started runs (a caller that asks
    /// while the list is old does not pile up sweeps that queue for the lock).
    pub fn spawn_refresh(self: &Arc<Self>) -> bool {
        use std::sync::atomic::Ordering;
        if self.refreshing.swap(true, Ordering::AcqRel) {
            return false;
        }
        // Down again when the sweep ends, however it ends.
        struct Running(Arc<std::sync::atomic::AtomicBool>);
        impl Drop for Running {
            fn drop(&mut self) {
                self.0.store(false, Ordering::Release);
            }
        }
        let (host, running) = (self.clone(), Running(self.refreshing.clone()));
        tokio::spawn(async move {
            let _running = running;
            host.refresh().await;
        });
        true
    }

    pub async fn refresh(&self) {
        let ttl = self.deployment.mcp_cache_ttl();
        let config = self.load_config();
        let signature = self.config_signature(&config);
        if self.cache_is_fresh(&signature).await {
            return;
        }
        let _sweep = self.refresh_lock.lock().await;
        // Another caller may have finished a sweep while we queued for it.
        if self.cache_is_fresh(&signature).await {
            return;
        }
        let mut tools = Vec::new();
        let mut tool_map = HashMap::new();
        let mut resources = HashMap::new();
        let mut resource_templates = HashMap::new();
        let mut prompts = HashMap::new();
        let mut capabilities = HashMap::new();
        let mut errors = Vec::new();
        let owners = plain_name_owners(&config);
        // By name, not in the order the map happens to walk this time.
        let mut ordered = config.iter().collect::<Vec<_>>();
        ordered.sort_by(|a, b| a.0.cmp(b.0));
        // All the servers at once, each for the request timeout at most: the
        // sweep takes as long as the slowest, not the sum.
        let limit = self.deployment.mcp_timeout();
        let answers = futures::future::join_all(ordered.iter().map(|(server_name, spec)| async move {
            let found = tokio::time::timeout(limit, self.discover_server(server_name, (*spec).clone()))
                .await
                .unwrap_or_else(|_| Err(McpFailure::new(McpFailureCode::Timeout, format!("MCP server {server_name} did not answer in {} seconds", limit.as_secs()))));
            ((*server_name).clone(), found)
        }))
        .await;
        for (server_name, found) in answers {
            match found {
                Ok(discovered) => {
                    resources.insert(server_name.clone(), discovered.resources);
                    resource_templates.insert(server_name.clone(), discovered.resource_templates);
                    prompts.insert(server_name.clone(), discovered.prompts);
                    capabilities.insert(server_name.clone(), discovered.capabilities);
                    for tool in discovered.tools {
                        register_discovered_tool(&mut tool_map, &mut tools, &server_name, tool, &owners);
                    }
                }
                Err(error) => {
                    errors.push(json!({"server": server_name, "error": error.message, "code": error.code}));
                }
            }
        }
        // A server taken out of the definitions is not kept open.
        self.pool.retain(|name| config.contains_key(name)).await;
        let mut guard = self.state.lock().await;
        guard.cache_signature = signature;
        guard.cache_expires_at = Some(Instant::now() + ttl);
        guard.tools = tools;
        guard.tool_map = tool_map;
        guard.resources = resources;
        guard.resource_templates = resource_templates;
        guard.prompts = prompts;
        guard.capabilities = capabilities;
        guard.errors = errors;
        guard.last_config = config;
    }

    pub async fn discover_server(
        &self,
        server_name: &str,
        spec: Value,
    ) -> Result<DiscoveredServer, McpFailure> {
        let spec = McpServerSpec::from_value(server_name, &spec)
            .ok_or_else(|| McpFailure::new(McpFailureCode::Invalid, format!("MCP server {server_name} is disabled or invalid")))?;
        let listing = spec.clone();
        let has_roots = !self.roots().is_empty();
        self.with_client(&spec, true, move |client| {
            let spec = listing.clone();
            async move { list_server(&client, &spec, has_roots).await }
        })
        .await
    }

    /// `op` on the server's open client, which is opened first when there is
    /// none. A connection that is gone (a server that died while nobody used
    /// it, a session the server forgot) is closed and the request goes to a
    /// new one, once: when the request cannot have been taken (`not_delivered`),
    /// or does the same twice with no harm (`idempotent`: a list, a read, a
    /// tool that says it only reads). A request that may have been run is not
    /// sent again.
    pub async fn with_client<T, F, Fut>(&self, spec: &McpServerSpec, idempotent: bool, op: F) -> Result<T, McpFailure>
    where
        F: Fn(Arc<rust_mcp_sdk::mcp_client::ClientRuntime>) -> Fut,
        Fut: std::future::Future<Output = Result<T, McpSdkError>>,
    {
        let mut again = false;
        loop {
            let (connection, _in_flight, was_used) = self.pool.acquire(spec, self.idle_timeout(), self.deployment.as_ref()).await?;
            match op(connection.client.clone()).await {
                Ok(value) => {
                    connection.served();
                    return Ok(value);
                }
                Err(error) => {
                    let broken = is_connection_error(&error);
                    if broken {
                        self.pool.discard(&spec.name, &connection).await;
                    }
                    if broken && was_used && !again && (idempotent || not_delivered(&error)) {
                        again = true;
                        continue;
                    }
                    return Err(McpFailure::new(classify_sdk_error(&error, spec.transport == "stdio"), error.to_string()));
                }
            }
        }
    }

    /// A tool in the name table, as a sweep would have put it (the tests of
    /// the loop, which have no server).
    #[cfg(any(test, feature = "test-support"))]
    pub async fn seed_for_test(&self, exposed_name: &str, mapping: McpToolMapping) {
        let mapping = McpToolMapping { exposed_name: exposed_name.to_string(), ..mapping };
        self.state.lock().await.tool_map.insert(exposed_name.to_string(), mapping);
    }

    /// Close every connection (the tests, and an engine that was replaced).
    pub async fn close_all(&self) {
        self.pool.retain(|_| false).await;
    }
}

/// Which server's tools keep a plain public name (SE-32). Public names are
/// `mcp__<safe server>__<safe tool>`, and two configured servers can have the
/// same `<safe server>` ("メール" and "カレンダー" are both "server"). Of
/// those the one with the smallest configured name owns the plain names; the
/// others always get a suffix, whether or not the owner answered this time.
pub fn plain_name_owners(config: &HashMap<String, Value>) -> HashMap<String, String> {
    let mut owners: HashMap<String, String> = HashMap::new();
    for server_name in config.keys() {
        let safe = safe_name_with_fallback(server_name, "server");
        match owners.get(&safe) {
            Some(owner) if owner <= server_name => {}
            _ => {
                owners.insert(safe, server_name.clone());
            }
        }
    }
    owners
}

/// One discovered tool into the name table. A tool whose public name is
/// taken, or whose server does not own its plain names, gets the suffix.
pub fn register_discovered_tool(
    tool_map: &mut HashMap<String, McpToolMapping>,
    tools: &mut Vec<Value>,
    server_name: &str,
    mut tool: Value,
    owners: &HashMap<String, String>,
) {
    let Some(mut name) = tool.get("name").and_then(Value::as_str).map(|s| s.to_string()) else {
        return;
    };
    let metadata = tool.get("mcp").and_then(Value::as_object).cloned().unwrap_or_default();
    let mcp_tool = metadata.get("tool").and_then(Value::as_str).unwrap_or("").to_string();
    let owns_plain = owners
        .get(&safe_name_with_fallback(server_name, "server"))
        .is_none_or(|owner| owner == server_name);
    if !owns_plain || tool_map.contains_key(&name) {
        let suffix = duplicate_tool_suffix(server_name, &mcp_tool);
        name = format!("{name}__{suffix}");
        if let Some(obj) = tool.as_object_mut() {
            obj.insert("name".to_string(), Value::String(name.clone()));
        }
    }
    let mapping = McpToolMapping {
        exposed_name: name.clone(),
        server: metadata.get("server").and_then(Value::as_str).unwrap_or(server_name).to_string(),
        tool: mcp_tool,
        kind: metadata.get("kind").and_then(Value::as_str).unwrap_or("tool").to_string(),
        // Unsaid is asked (SC-19).
        require_approval: metadata
            .get("requires_approval")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        // Unsaid is a write: the hint is the server's, and only a yes counts.
        read_only: metadata.get("read_only").and_then(Value::as_bool).unwrap_or(false),
    };
    tool_map.insert(name, mapping);
    tools.push(tool);
}

pub fn resource_tools(server_name: &str, require_approval: impl Fn(&str) -> bool) -> Vec<Value> {
    vec![
        json!({
            "name": format!("mcp__{}__list_resources", safe_name_with_fallback(server_name, "server")),
            "description": format!("[MCP:{}] List available MCP resources and resource templates.", server_name),
            "parameters": {"type": "object", "properties": {}, "additionalProperties": false},
            "mcp": {
                "server": server_name,
                "tool": "list_resources",
                "kind": "resource_list",
                "requires_approval": require_approval("list_resources"),
            }
        }),
        json!({
            "name": format!("mcp__{}__read_resource", safe_name_with_fallback(server_name, "server")),
            "description": format!("[MCP:{}] Read an MCP resource by URI.", server_name),
            "parameters": object_schema(json!({"uri": {"type": "string"}}), &["uri"]),
            "mcp": {
                "server": server_name,
                "tool": "read_resource",
                "kind": "resource_read",
                "requires_approval": require_approval("read_resource"),
            }
        }),
    ]
}

pub fn prompt_tools(server_name: &str, require_approval: impl Fn(&str) -> bool) -> Vec<Value> {
    vec![
        json!({
            "name": format!("mcp__{}__list_prompts", safe_name_with_fallback(server_name, "server")),
            "description": format!("[MCP:{}] List available MCP prompts.", server_name),
            "parameters": {"type": "object", "properties": {}, "additionalProperties": false},
            "mcp": {
                "server": server_name,
                "tool": "list_prompts",
                "kind": "prompt_list",
                "requires_approval": require_approval("list_prompts"),
            }
        }),
        json!({
            "name": format!("mcp__{}__get_prompt", safe_name_with_fallback(server_name, "server")),
            "description": format!("[MCP:{}] Get an MCP prompt by name.", server_name),
            "parameters": object_schema(json!({"name": {"type": "string"}, "arguments": {"type": "object", "additionalProperties": true}}), &["name"]),
            "mcp": {
                "server": server_name,
                "tool": "get_prompt",
                "kind": "prompt_get",
                "requires_approval": require_approval("get_prompt"),
            }
        }),
    ]
}
