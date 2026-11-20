//! What the turn engine's tests share: the capabilities of an engine that has
//! one row and one bundle of AI-Router's.

use serde_json::{json, Value};

/// What a turn can do (`Engine::capabilities`): one row and one bundle of an
/// AI-Router connection, and the user's room for files.
pub(crate) fn capabilities() -> Value {
    json!({
        "server": {"name": "rag-system", "version": "0.1.0"},
        "token": {"rate_per_minute": 0, "concurrency": 8, "concurrency_per_user": 3,
                  "files_bytes": 1u64 << 30, "files_bytes_per_user": 1u64 << 28, "files_ttl_seconds": 3600, "max_file_bytes": 1u64 << 28,
                  "skip_confirmation": true},
        "router": {"state": "up", "checked_at": 1},
        "connections": [{"name": "router", "kind": "ai_router", "state": "up", "checked_at": 1}],
        "rows": [
            {"id": "router/gemma", "name": "gemma", "connection": "router", "label": "Gemma", "kind": "row", "state": "up", "external": false, "context_length": 8192, "images": true},
            {"id": "router/assistant", "name": "assistant", "connection": "router", "label": "アシスタント", "kind": "bundle", "state": "up", "external": false, "context_length": 8192, "images": true},
        ],
        "services": [{"kind": "search", "state": "up"}],
        "tools": {"providers": {"builtin:web": true, "builtin:media": true}, "off": [], "names": ["web_search", "todo_write"]},
        "mcp_servers": []
    })
}

pub(crate) fn capabilities_typed() -> ai_host_contract::capabilities::Capabilities {
    serde_json::from_value(capabilities()).expect("the engine's capabilities")
}

/// The engine of `state` has heard `capabilities` of itself (what the status and
/// the model menu read): a test's way of saying what a turn can do.
pub(crate) fn hears(state: &crate::ai_chat::ServerChat, capabilities: ai_host_contract::capabilities::Capabilities) {
    state.engine.as_ref().expect("the test chat has an engine").heard_as(capabilities);
}
