//! `/ai/status`: the chat's models as AI-Router offers them (what its
//! token may use, as the last background round found it:
//! `services::liveness`), and whether the chat can hear and speak. Nothing is
//! probed here: the reply never waits on a server
//! (ai-liveness-polling-2026-10-16.md). Whether AI-Router answers is
//! `/system/services`; its own servers, benchmarks and MCP servers are its
//! admin screen's (ai-removed-from-rag-system-2026-11-01.md). The shape is the
//! chat's (`ai_host_contract::chat_api`), which has no caption models, no
//! photo switch and no tools since ai-chat's v0.1.0: what a turn can do is the
//! chat server's capabilities (ai-assets-s2-rn12-2026-11-13.md).

use super::*;

// What `/ai/status` answers is the chat's shape (the contract's); this builds it.
pub use ai_host_contract::chat_api::{AiModels, AiStatus, ChatModelState};

/// The default chat model as the status reports it: the one a turn without a
/// choice is asked (`provider::default_router_model`), among the rows and
/// bundles AI-Router offers.
fn chat_model_state(settings: &crate::common::settings::Settings, state: &ServerChat) -> ChatModelState {
    let router = state.liveness.router();
    let available = router_model_rows(settings, router.capabilities());
    let chosen = available.iter().find(|entry| entry.chat_default).cloned();
    match chosen {
        Some(entry) => ChatModelState { provider: entry.provider.clone(), model: entry.model.clone(), base_url: None, id: Some(entry.id.clone()), label: Some(entry.label.clone()), group: None, available },
        None => ChatModelState { provider: "disabled".to_string(), model: "none".to_string(), base_url: None, id: None, label: None, group: None, available },
    }
}

/// An ordinary user's chat reads the model switcher's rows and nothing about
/// the servers behind them (security-review-2026-10-06.md SR-51).
pub(crate) async fn status_payload(state: &ServerChat) -> AiStatus {
    let app = state.settings.current();
    let voice_input = super::voice::voice_input_available(state);
    let speech_output = state.liveness.router().can_speak();
    AiStatus { status: "online", models: AiModels { chat: chat_model_state(&app, state) }, voice_input, speech_output }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(value: &Value, out: &mut Vec<String>) {
        match value {
            Value::Object(map) => {
                for (key, inner) in map {
                    out.push(key.clone());
                    keys(inner, out);
                }
            }
            Value::Array(items) => items.iter().for_each(|item| keys(item, out)),
            _ => {}
        }
    }

    /// The chat rows as AI-Router offers them: `(id, label, model, state)`.
    fn routed(state: &ServerChat, rows: &[(&str, &str, &str, &str)]) {
        let listed: Vec<Value> = rows.iter().map(|(id, label, model, reach)| json!({"id": id, "service": "ollama", "kind": "llm", "state": reach, "external": false, "model": model, "label": label})).collect();
        let up = rows.iter().filter(|row| row.3 != "down").count();
        let mut capabilities = crate::ai_chat::fake_turns::capabilities();
        capabilities["rows"] = json!(listed);
        capabilities["bundles"] = json!([]);
        capabilities["services"] = json!([{"kind": "llm", "state": if up > 0 { "up" } else { "down" }, "rows": rows.len(), "up": up}]);
        let capabilities: ai_router_client::Capabilities = serde_json::from_value(capabilities).unwrap();
        state.liveness.set_router(crate::services::ai_router::RouterState::answered("http://router.invalid", capabilities));
    }

    /// SR-51: an ordinary user's `/ai/status` names the chat rows but not
    /// where their servers are, and carries no probe results.
    #[tokio::test]
    async fn an_ordinary_user_is_not_told_the_services_addresses() {
        let state = crate::api::test_support::test_chat();
        routed(&state, &[("llama", "Llama", "llama3", "unknown")]);
        let payload = serde_json::to_value(status_payload(&state).await).unwrap();
        let text = payload.to_string();
        assert!(!text.contains("10.9.8.7"), "{text}");
        let mut names = Vec::new();
        keys(&payload, &mut names);
        for hidden in ["url", "base_url", "error", "qdrant", "ai_worker", "chat_backend"] {
            assert!(!names.iter().any(|name| name == hidden), "{hidden} in {text}");
        }
        let rows = payload["models"]["chat"]["available"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["label"], "Llama");
        assert_eq!(rows[0]["model"], "llama3");
        assert_eq!(payload["models"]["chat"]["model"], "llama3");
        assert!(rows[0]["reachable"].is_null(), "not asked yet: {text}");
    }

    /// The answer is the chat's shape and no more: the caption models, the
    /// photo switch and the names of the tools are not the status's since
    /// ai-chat's v0.1.0 (ai-assets-s2-rn12-2026-11-13.md).
    #[tokio::test]
    async fn the_status_is_the_chats_shape_alone() {
        let state = crate::api::test_support::test_chat();
        let mut value = crate::ai_chat::fake_turns::capabilities();
        value["tools"] = json!({"providers": {"builtin:agent": true}, "off": [], "names": ["todo_write", "run_code"]});
        let capabilities: ai_router_client::Capabilities = serde_json::from_value(value).unwrap();
        state.liveness.set_router(crate::services::ai_router::RouterState::answered("http://router.invalid", capabilities));
        let status = serde_json::to_value(status_payload(&state).await).unwrap();
        let mut top: Vec<&str> = status.as_object().unwrap().keys().map(String::as_str).collect();
        top.sort_unstable();
        assert_eq!(top, ["models", "speech_output", "status", "voice_input"], "{status}");
        assert_eq!(status["models"].as_object().unwrap().keys().collect::<Vec<_>>(), ["chat"], "{status}");
        let mut names = Vec::new();
        keys(&status, &mut names);
        assert!(!names.iter().any(|name| name == "caption"), "{status}");
    }

    /// ai-feature-availability-2026-10-27.md: the model menu lists the rows
    /// whose server answers or was not asked yet; a row found down is not
    /// listed, and comes back with its server.
    #[tokio::test]
    async fn a_model_row_found_down_is_not_offered() {
        let state = crate::api::test_support::test_chat();
        let labels = |state: &ServerChat| {
            let state = state.clone();
            async move {
                let payload = serde_json::to_value(status_payload(&state).await).unwrap();
                payload["models"]["chat"]["available"].as_array().unwrap().iter().map(|row| row["label"].as_str().unwrap().to_string()).collect::<Vec<_>>()
            }
        };
        routed(&state, &[("a", "A", "a", "unknown"), ("b", "B", "b", "unknown")]);
        assert_eq!(labels(&state).await, ["A", "B"], "not asked yet");
        routed(&state, &[("a", "A", "a", "down"), ("b", "B", "b", "up")]);
        assert_eq!(labels(&state).await, ["B"]);
        routed(&state, &[("a", "A", "a", "up"), ("b", "B", "b", "up")]);
        assert_eq!(labels(&state).await, ["A", "B"], "back with its server");
    }
}
