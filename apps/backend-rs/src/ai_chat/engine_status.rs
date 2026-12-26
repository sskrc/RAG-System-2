//! What the settings screen shows of the chat's turn engine: whether each MCP
//! server answered (and how many tools it gave), and whether each external API
//! answered the engine's last round. Nothing is asked here: the engine keeps
//! both (`McpHost`'s sweep and `Turns::round_externals`), the reply reads them
//! (ai-chat-engine-reload-2026-11-20.md). The reply carries codes and the words
//! of the failure as the server said them; the screen words them.

use super::*;
use serde::Serialize;

/// Whether an MCP server answered the last sweep.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum McpServerState {
    /// Its tools were listed.
    Connected,
    /// The sweep failed on it (`error` says how).
    Failed,
    /// No sweep has finished since the engine was made.
    Pending,
}

/// Why a server failed, as `ai_harness::mcp::McpFailureCode` says it (decided where the
/// error was still typed, never from its words); the screen words each code and shows the
/// raw `error` under "詳しく". The names are the harness's (a test reads them all).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum McpFailureCode {
    /// Switched off, or the definition does not parse.
    Invalid,
    /// The egress proxy or the proxy settings are wrong: the server was not started.
    Blocked,
    /// The program could not be started.
    NotStarted,
    /// A remote server did not take the connection.
    Unreachable,
    /// It did not answer in time.
    Timeout,
    /// It answered 401 or 403.
    Unauthorized,
    /// It answered, but not in the protocol.
    Protocol,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
pub struct McpServerStatus {
    pub name: String,
    pub state: McpServerState,
    pub tool_count: u32,
    /// What the sweep said when it failed, as it said it (the screen's "詳しく").
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Why it failed (absent where the failure carried none).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<McpFailureCode>,
}

/// What the engine's last round heard of an external API.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "snake_case")]
pub enum ConnectionState {
    Up,
    Down,
    /// It refused the key.
    Refused,
    /// No round has asked it since the engine was made.
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
pub struct ConnectionStatus {
    pub name: String,
    pub state: ConnectionState,
    pub model_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub checked_at_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ChatEngineStatus {
    /// The turn engine is running (false: it could not start, the chat has no turns).
    pub engine: bool,
    /// The MCP servers are switched on.
    pub mcp_enabled: bool,
    pub mcp_servers: Vec<McpServerStatus>,
    pub connections: Vec<ConnectionStatus>,
}

/// The engine's state as it is now. Not asked of anyone.
pub(crate) async fn engine_status(state: &ServerChat) -> ChatEngineStatus {
    let Some(engine) = state.chat.engine_now() else {
        return ChatEngineStatus { engine: false, mcp_enabled: false, mcp_servers: Vec::new(), connections: Vec::new() };
    };
    let mcp = &engine.turns.chat.mcp;
    // The admin's view carries the failures whole; `config` and `capabilities` are not read.
    let status = mcp.status(true).await;
    let (swept, tools) = {
        let guard = mcp.state.lock().await;
        let mut tools = std::collections::HashMap::<String, u32>::new();
        for mapping in guard.tool_map.values() {
            *tools.entry(mapping.server.clone()).or_default() += 1;
        }
        (guard.cache_expires_at.is_some(), tools)
    };
    let errors: std::collections::HashMap<String, (String, Option<McpFailureCode>)> = status["errors"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|error| {
            let code = serde_json::from_value::<McpFailureCode>(error["code"].clone()).ok();
            Some((error["server"].as_str()?.to_string(), (error["error"].as_str().unwrap_or_default().to_string(), code)))
        })
        .collect();
    let mcp_servers = status["servers"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|name| name.as_str())
        .map(|name| {
            let (error, code) = match errors.get(name).cloned() {
                Some((error, code)) => (Some(error), code),
                None => (None, None),
            };
            let state = match (&error, swept) {
                (Some(_), _) => McpServerState::Failed,
                (None, true) => McpServerState::Connected,
                (None, false) => McpServerState::Pending,
            };
            McpServerStatus { name: name.to_string(), state, tool_count: tools.get(name).copied().unwrap_or(0), error, code }
        })
        .collect();
    let connections = engine
        .turns
        .connections
        .iter()
        .filter(|connection| matches!(connection.reach, super::turns::connections::Reach::Direct { .. }))
        .map(|connection| {
            let heard = engine.turns.external(&connection.name);
            let state = match heard.as_ref().map(|heard| heard.state) {
                Some(super::turns::connections::ExternalState::Up) => ConnectionState::Up,
                Some(super::turns::connections::ExternalState::Down) => ConnectionState::Down,
                Some(super::turns::connections::ExternalState::Refused) => ConnectionState::Refused,
                None => ConnectionState::Unknown,
            };
            ConnectionStatus { name: connection.name.clone(), state, model_count: connection.direct_rows().len() as u32, checked_at_ms: heard.map(|heard| heard.at_ms) }
        })
        .collect();
    ChatEngineStatus { engine: true, mcp_enabled: status["enabled"].as_bool().unwrap_or(false), mcp_servers, connections }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every code the harness decides has its name here, and no other.
    #[test]
    fn the_codes_are_the_harness_codes() {
        let ours: Vec<McpFailureCode> = ai_harness::mcp::McpFailureCode::ALL
            .iter()
            .map(|code| serde_json::from_value(serde_json::to_value(code).unwrap()).expect("the harness's code is one of ours"))
            .collect();
        assert_eq!(ours.len(), 7);
        let mut seen = ours.clone();
        seen.dedup();
        assert_eq!(seen.len(), ours.len());
    }

    /// A change of the chat's settings makes a new engine over them; the old one
    /// is the one a running turn still holds. The status then lists the servers
    /// and the APIs of the new settings, none of them heard yet.
    #[tokio::test]
    async fn a_new_engine_takes_the_changed_settings_and_the_status_lists_them() {
        let state = crate::api::test_support::test_chat();
        let before = state.chat.engine_now().expect("the test chat has an engine");
        let status = engine_status(&state).await;
        assert!(status.engine && status.mcp_servers.is_empty() && status.connections.is_empty());

        state
            .app
            .settings
            .save(&crate::common::settings::SettingsLayer {
                ai_chat_mcp_servers: Some(r#"{"notes":{"transport":"stdio","command":"/nonexistent"}}"#.to_string()),
                ai_chat_connections: Some(
                    r#"[{"name":"cloud","kind":"openai","url":"https://api.example.com/v1","models":[{"id":"gpt","model":"gpt-x"}]}]"#.to_string(),
                ),
                ..Default::default()
            })
            .unwrap();
        state.chat.replace_engine(&state.app);

        let after = state.chat.engine_now().unwrap();
        assert!(!Arc::ptr_eq(&before, &after), "a new engine");
        assert_eq!(after.turns.connections.iter().map(|connection| connection.name.as_str()).collect::<Vec<_>>(), ["router", "cloud"]);
        let status = engine_status(&state).await;
        assert_eq!(status.mcp_servers.iter().map(|server| (server.name.as_str(), server.state)).collect::<Vec<_>>(), [("notes", McpServerState::Pending)]);
        assert_eq!(status.connections.iter().map(|connection| (connection.name.as_str(), connection.state, connection.model_count)).collect::<Vec<_>>(), [("cloud", ConnectionState::Unknown, 1)]);
        // The old engine is retired: its background tasks have been told to end.
        before.retire().await;
    }
}
