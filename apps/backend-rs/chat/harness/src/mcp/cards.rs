//! The approval card of an MCP call: what it says, its key, and the check that
//! what is run is what the card named.

use super::*;

/// The approval card of an MCP call that waits for the user's click.
pub fn mcp_pending_operation(
    operation_id: &str,
    exposed_name: &str,
    mapping: &McpToolMapping,
    arguments: Value,
) -> Value {
    let shown_arguments = mcp_arguments_for_card(&arguments);
    json!({
        "operation_id": operation_id,
        "kind": "mcp_call",
        // "Always allow" on this card covers this server's tool only, not
        // every MCP tool (security-review-2026-10-06.md SR-66).
        "approval_key": mcp_approval_key(mapping),
        "arguments": {
            "exposed_name": exposed_name,
            "tool_arguments": arguments,
        },
        "target": {
            "path": format!("{}/{}", mapping.server, mapping.tool),
            "name": mapping.tool,
            "server": mapping.server,
            "tool": mapping.tool,
            "kind": mapping.kind,
        },
        "preview": {
            "summary": format!("MCP {} の {} を実行します。", mapping.server, mapping.tool),
            "warning": "外部 MCP server の機能を実行します。送る引数を確かめてください。",
            // What the call sends, for the user to read before the click
            // (security-review-2026-10-06.md SR-26).
            "arguments": shown_arguments,
        }
    })
}

/// What "always allow" remembers for an MCP card: the server and the tool
/// (security-review-2026-10-06.md SR-66). The kind alone (`mcp_call`) is the
/// same for every tool of every server, so one click on a read-only tool let
/// every other one run without a card.
pub fn mcp_approval_key(mapping: &McpToolMapping) -> String {
    format!("mcp_call:{}/{}", mapping.server, mapping.tool)
}

impl McpToolMapping {
    /// Whether the policy lets the tool be offered and run: the server is
    /// its provider, and its public name is what a policy's `tools` names.
    pub fn allowed_by(&self, policy: &ToolPolicy) -> bool {
        policy.allows(&mcp_provider(&self.server), &self.exposed_name)
    }

    /// The error of a call, or of a card's click, of a tool the policy has
    /// taken out: the same call will meet it again.
    pub fn refusal(&self, policy: &ToolPolicy) -> Result<(), ToolError> {
        if self.allowed_by(policy) {
            Ok(())
        } else {
            Err(ToolError::final_error(format!("{} は方針で使えません", self.exposed_name)))
        }
    }
}

/// What the click runs is what the card named (security-review-2026-10-12.md
/// SE-32). The card carries the public name, but the name table is built
/// again (restart, config change, a server that did not answer), and a name
/// can come to mean another server's tool. The card's server, tool, call kind
/// and "always allow" key are compared with what the name means now;
/// anything that differs, or that the card does not say, runs nothing.
pub fn card_matches_mapping(card: &Value, mapping: &McpToolMapping) -> Result<(), String> {
    let target = card.get("target");
    let named = |key: &str| target.and_then(|target| target.get(key)).and_then(Value::as_str);
    // The kind decides which call `execute_named_tool` makes: a server's real
    // `read_resource` tool and its resource-read meta-tool share (server, tool).
    let same = named("server") == Some(mapping.server.as_str())
        && named("tool") == Some(mapping.tool.as_str())
        && named("kind") == Some(mapping.kind.as_str())
        && card.get("approval_key").and_then(Value::as_str) == Some(mcp_approval_key(mapping).as_str());
    if same {
        return Ok(());
    }
    Err(format!(
        "承認したカードの MCP の呼び出し先 ({}/{} [{}]) と、今この公開名が指す先 ({}/{} [{}]) が違うので、実行しません。もう一度呼び出しからやり直してください。",
        named("server").unwrap_or("?"),
        named("tool").unwrap_or("?"),
        named("kind").unwrap_or("?"),
        mapping.server,
        mapping.tool,
        mapping.kind,
    ))
}

/// How much of an MCP call's arguments the card shows.
pub const MCP_CARD_ARGUMENT_CHARS: usize = 20_000;

/// An MCP call's arguments as the approval card shows them
/// (security-review-2026-10-06.md SR-26): indented JSON, with the values of
/// secret-looking keys hidden but their length shown, so a large value
/// under such a key still stands out. Past `MCP_CARD_ARGUMENT_CHARS` the
/// rest is cut, and the card says how much.
pub fn mcp_arguments_for_card(arguments: &Value) -> String {
    fn mask(value: &Value) -> Value {
        match value {
            Value::Object(map) => Value::Object(
                map.iter()
                    .map(|(key, value)| {
                        if is_secret_mcp_key(key) {
                            let length = match value {
                                Value::String(text) => text.chars().count(),
                                other => other.to_string().chars().count(),
                            };
                            (key.clone(), Value::String(format!("[伏せ字: {length} 文字]")))
                        } else {
                            (key.clone(), mask(value))
                        }
                    })
                    .collect(),
            ),
            Value::Array(items) => Value::Array(items.iter().map(mask).collect()),
            other => other.clone(),
        }
    }
    let text = serde_json::to_string_pretty(&mask(arguments)).unwrap_or_else(|_| "{}".to_string());
    let total = text.chars().count();
    if total <= MCP_CARD_ARGUMENT_CHARS {
        return text;
    }
    let shown: String = text.chars().take(MCP_CARD_ARGUMENT_CHARS).collect();
    format!("{shown}\n… (残り {} 文字は表示していません)", total - MCP_CARD_ARGUMENT_CHARS)
}
