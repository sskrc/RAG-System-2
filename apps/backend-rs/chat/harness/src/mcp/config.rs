//! The servers' definitions and the helpers of paths and values they are read with:
//! the parse of a definition, the roots' URIs, the redaction of a definition and the safe names.

use super::*;

impl McpServerSpec {
    /// Whether a call of `tool` waits for the user's card. Every MCP tool
    /// does unless the admin's definition lets it go: with no
    /// `requireApproval` it ran at once, and a prompt injection could send
    /// what the chat had read through any tool the server has
    /// (security-review-2026-10-07.md SC-19).
    pub fn requires_approval(&self, tool: &str) -> bool {
        self.require_approval && !self.auto_approve.contains(tool)
    }

    pub fn from_value(server_name: &str, spec: &Value) -> Option<Self> {
        let obj = spec.as_object()?;
        if obj.get("enabled").and_then(Value::as_bool) == Some(false)
            || obj.get("disabled").and_then(Value::as_bool) == Some(true)
        {
            return None;
        }

        let url = field_str(spec, "url")
            .or_else(|| field_str(spec, "endpoint"))
            .unwrap_or("")
            .to_string();
        let mut transport = field_str(spec, "transport")
            .map(str::to_string)
            .unwrap_or_else(|| {
                if url.is_empty() {
                    "stdio".to_string()
                } else {
                    "streamable_http".to_string()
                }
            })
            .replace('-', "_")
            .to_lowercase();
        if transport == "http" {
            transport = "streamable_http".to_string();
        }
        if !matches!(transport.as_str(), "stdio" | "streamable_http" | "sse") {
            return None;
        }

        let command = field_str(spec, "command").unwrap_or("").to_string();
        if transport == "stdio" && command.is_empty() {
            return None;
        }
        if matches!(transport.as_str(), "streamable_http" | "sse") && url.is_empty() {
            return None;
        }

        let allow_tools = value_string_list(
            obj.get("allowTools")
                .or_else(|| obj.get("allow_tools"))
                .or_else(|| obj.get("tools")),
        )
        .into_iter()
        .collect::<HashSet<_>>();
        let deny_tools = value_string_list(obj.get("denyTools").or_else(|| obj.get("deny_tools")))
            .into_iter()
            .collect::<HashSet<_>>();

        Some(Self {
            name: server_name.to_string(),
            transport,
            command,
            args: value_string_list(obj.get("args")),
            env: value_string_map(obj.get("env")),
            url,
            headers: value_string_map(obj.get("headers")),
            allow_tools,
            deny_tools,
            expose_resources: obj
                .get("exposeResources")
                .or_else(|| obj.get("expose_resources"))
                .and_then(Value::as_bool)
                .unwrap_or(true),
            expose_prompts: obj
                .get("exposePrompts")
                .or_else(|| obj.get("expose_prompts"))
                .and_then(Value::as_bool)
                .unwrap_or(true),
            require_approval: obj
                .get("requireApproval")
                .or_else(|| obj.get("require_approval"))
                .and_then(Value::as_bool)
                .unwrap_or(true),
            network: obj.get("network").and_then(Value::as_bool).unwrap_or(false),
            auto_approve: value_string_list(obj.get("autoApprove").or_else(|| obj.get("auto_approve")))
                .into_iter()
                .collect::<HashSet<_>>(),
        })
    }

    pub fn to_value(&self) -> Value {
        // Sorted: this value goes into `config_signature`, and a set walks in
        // a different order each time it is built (SE-32).
        let mut allow_tools = self.allow_tools.iter().cloned().collect::<Vec<_>>();
        allow_tools.sort();
        let mut deny_tools = self.deny_tools.iter().cloned().collect::<Vec<_>>();
        deny_tools.sort();
        let mut auto_approve = self.auto_approve.iter().cloned().collect::<Vec<_>>();
        auto_approve.sort();
        json!({
            "name": self.name,
            "transport": self.transport,
            "command": self.command,
            "args": self.args,
            "env": self.env,
            "url": self.url,
            "headers": self.headers,
            "allow_tools": allow_tools,
            "deny_tools": deny_tools,
            "expose_resources": self.expose_resources,
            "expose_prompts": self.expose_prompts,
            "require_approval": self.require_approval,
            "network": self.network,
            "auto_approve": auto_approve,
        })
    }
}

pub fn root_from_value(value: &Value) -> Option<Root> {
    Some(Root {
        meta: None,
        name: value
            .get("name")
            .and_then(Value::as_str)
            .map(str::to_string),
        uri: value.get("uri")?.as_str()?.to_string(),
    })
}

pub fn path_to_file_uri(path: &str) -> Option<String> {
    let expanded = expand_user_path(path);
    let absolute = if expanded.is_absolute() {
        expanded
    } else {
        std::env::current_dir().ok()?.join(expanded)
    };
    let resolved =
        std::fs::canonicalize(&absolute).unwrap_or_else(|_| lexical_normalize_path(absolute));
    url::Url::from_file_path(resolved)
        .ok()
        .map(|url| url.to_string())
}

/// `path` with a leading `~` as the home of the user the process runs as, from
/// the password database: the harness reads no environment variable (`HOME`
/// was read here through the foundations, until B1 of
/// chat-product-split-2026-11-07.md).
pub fn expand_user_path(path: &str) -> std::path::PathBuf {
    let home = || {
        use users::os::unix::UserExt;
        // SAFETY: no arguments.
        users::get_user_by_uid(unsafe { libc::geteuid() }).map(|user| user.home_dir().to_path_buf())
    };
    if path == "~" {
        if let Some(home) = home() {
            return home;
        }
    }
    if let Some(rest) = path.strip_prefix("~/") {
        if let Some(home) = home() {
            return home.join(rest);
        }
    }
    std::path::PathBuf::from(path)
}

pub fn lexical_normalize_path(path: std::path::PathBuf) -> std::path::PathBuf {
    let mut normalized = std::path::PathBuf::new();
    for component in path.components() {
        match component {
            std::path::Component::Prefix(prefix) => normalized.push(prefix.as_os_str()),
            std::path::Component::RootDir => normalized.push(std::path::MAIN_SEPARATOR.to_string()),
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            std::path::Component::Normal(part) => normalized.push(part),
        }
    }
    normalized
}

pub fn value_string_list(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(config_value_to_string)
                .filter(|value| !value.trim().is_empty())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default()
}

pub fn value_string_map(value: Option<&Value>) -> HashMap<String, String> {
    value
        .and_then(Value::as_object)
        .map(|map| {
            map.iter()
                .map(|(key, value)| (key.clone(), config_value_to_string(value)))
                .collect::<HashMap<_, _>>()
        })
        .unwrap_or_default()
}

pub fn config_value_to_string(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// The servers a deployment names, from `{"mcpServers": {name: {...}}}` and nothing else
/// (the chat server builds exactly that from `[harness.mcp_servers]`). It once also took
/// `servers` and a bare map of them, shapes of an MCP client's own files that nothing here
/// gives it; servers that reached the host by those would not have been through
/// the checks the configuration makes of each (`Config::parse`: the name, `network`, the
/// variables), so they are gone (RS5's review).
pub fn extract_servers(raw: &Value) -> HashMap<String, Value> {
    let servers = raw.get("mcpServers").and_then(Value::as_object).cloned().unwrap_or_default();
    servers
        .into_iter()
        .filter_map(|(server_name, spec)| {
            McpServerSpec::from_value(&server_name, &spec)
                .map(|normalized| (server_name, normalized.to_value()))
        })
        .collect()
}

pub fn duplicate_tool_suffix(server_name: &str, tool_name: &str) -> String {
    let mut hasher = Sha1::new();
    hasher.update(format!("{server_name}:{tool_name}").as_bytes());
    let digest = hasher.finalize();
    hex::encode(digest).chars().take(8).collect()
}

pub fn redacted_config(value: Value) -> Value {
    match value {
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(key, value)| {
                    if is_secret_mcp_key(&key) {
                        (key, Value::String("[REDACTED]".to_string()))
                    } else {
                        (key, redacted_config(value))
                    }
                })
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.into_iter().map(redacted_config).collect()),
        other => other,
    }
}

pub fn is_secret_mcp_key(key: &str) -> bool {
    let lower = key.to_lowercase();
    [
        "secret",
        "token",
        "password",
        "passwd",
        "api_key",
        "apikey",
        "api-key",
        "authorization",
        "cookie",
        "session",
        "credential",
        "client_secret",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

pub fn safe_name_with_fallback(value: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut last_was_underscore = false;
    for ch in value.chars() {
        let safe = if ch.is_ascii_alphanumeric() || ch == '_' {
            ch
        } else {
            '_'
        };
        if safe == '_' {
            if last_was_underscore {
                continue;
            }
            last_was_underscore = true;
            out.push(safe);
        } else {
            last_was_underscore = false;
            out.push(safe);
        }
    }
    let out = out.trim_matches('_').to_string();
    if out.is_empty() {
        fallback.to_string()
    } else if out
        .chars()
        .next()
        .map(|ch| ch.is_ascii_alphabetic() || ch == '_')
        .unwrap_or(false)
    {
        out.chars().take(48).collect()
    } else {
        format!("_{out}").chars().take(48).collect()
    }
}

pub fn merge_json_values(base: &mut Value, override_value: Value) {
    match (base, override_value) {
        (Value::Object(base_map), Value::Object(override_map)) => {
            for (key, value) in override_map {
                match base_map.get_mut(&key) {
                    Some(existing) => merge_json_values(existing, value),
                    None => {
                        base_map.insert(key, value);
                    }
                }
            }
        }
        (base_slot, override_value) => {
            *base_slot = override_value;
        }
    }
}
