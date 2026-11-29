//! `/ai/status`: the chat's models as the chat server offers them to the app's
//! token (what the last background round found: `services::liveness`), and
//! whether the chat can hear and speak (AI-Router's whisper and voices, which
//! this app asks itself). Nothing is probed here: the reply never waits on a
//! server (ai-liveness-polling-2026-10-16.md). Whether the chat server and
//! AI-Router answer is `/system/services`. The shape is the chat's
//! (`ai_host_contract::chat_api`); what a turn can do is the chat server's
//! capabilities (`/ai/chat/capabilities`, ai-chat-turns-s3-2026-11-13.md).
//! With no chat server set, or before it has answered, there are no models.

use super::*;

// What `/ai/status` answers is the chat's shape (the contract's); this builds it.
pub use ai_host_contract::chat_api::{AiModels, AiStatus, ChatModelState};

/// The default chat model as the status reports it: the one a turn without a
/// choice is asked (`provider::default_model`), among the rows and bundles the
/// chat server offers.
fn chat_model_state(settings: &crate::common::settings::Settings, state: &ServerChat) -> ChatModelState {
    let available = chat_model_rows(&settings.ai_assignments, state.chat_capabilities().as_deref());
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
    let dialogue = super::dialogue::dialogue_available(state);
    let browser = app.ai_chat_browser && !state.app.admins.auth().disabled() && crate::services::browser::launch::chromium().exists();
    AiStatus { status: "online", models: AiModels { chat: chat_model_state(&app, state) }, voice_input, speech_output, dialogue, browser }
}

/// `/ai/chat/capabilities`: what a turn can do now, as the chat server last
/// said it of the app's token (`GET /v1/capabilities` there), for the screen's
/// "what it can do". The last round's copy, like the status: nothing is asked
/// here. What is the operator's and not a user's to read is left out (the id
/// and the name of the app's token, how many short tokens a user may hold).
/// None with no chat server set, or before it has answered.
pub(crate) fn capabilities_payload(state: &ServerChat) -> Option<ai_host_contract::capabilities::Capabilities> {
    let mut capabilities = state.chat_capabilities()?.as_ref().clone();
    capabilities.token.id = None;
    capabilities.token.name = None;
    capabilities.token.session_tokens_per_user = None;
    Some(capabilities)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_chat::turns::testing::{self, hears};

    /// What a turn can do is the engine's answer, without what names an
    /// operator's token; none while there is no answer.
    #[tokio::test]
    async fn the_capabilities_are_the_engines_without_the_tokens_name() {
        let state = crate::api::test_support::test_chat();
        assert!(capabilities_payload(&state).is_none());
        hears(&state, testing::capabilities_typed());
        let shown = serde_json::to_value(capabilities_payload(&state).unwrap()).unwrap();
        assert_eq!(shown["tools"]["names"], json!(["web_search", "todo_write"]));
        assert_eq!(shown["rows"].as_array().unwrap().len(), 2);
        let token = shown["token"].as_object().unwrap();
        assert!(!token.contains_key("id") && !token.contains_key("name") && !token.contains_key("session_tokens_per_user"), "{shown}");
        assert!(!shown.to_string().contains("tok_1"), "{shown}");
    }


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

    /// The chat's rows as the chat server offers them: `(name, label, state)`.
    fn served(state: &ServerChat, rows: &[(&str, &str, &str)]) {
        let listed: Vec<Value> = rows.iter().map(|(name, label, reach)| json!({"id": format!("router/{name}"), "name": name, "connection": "router", "label": label, "kind": "row", "state": reach, "external": false})).collect();
        let mut capabilities = testing::capabilities();
        capabilities["rows"] = json!(listed);
        hears(state, serde_json::from_value(capabilities).unwrap());
    }

    /// SR-51: an ordinary user's `/ai/status` names the chat rows but not
    /// where their servers are, and carries no probe results.
    #[tokio::test]
    async fn an_ordinary_user_is_not_told_the_services_addresses() {
        let state = crate::api::test_support::test_chat();
        served(&state, &[("llama3", "Llama", "unknown")]);
        let payload = serde_json::to_value(status_payload(&state).await).unwrap();
        let text = payload.to_string();
        assert!(!text.contains("chat.test"), "{text}");
        let mut names = Vec::new();
        keys(&payload, &mut names);
        for hidden in ["url", "base_url", "error", "qdrant", "ai_worker", "chat_backend", "connection", "token"] {
            assert!(!names.iter().any(|name| name == hidden), "{hidden} in {text}");
        }
        let rows = payload["models"]["chat"]["available"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["label"], "Llama");
        assert_eq!(rows[0]["id"], "llama3", "what a turn's model names");
        assert_eq!(payload["models"]["chat"]["model"], "llama3");
        assert!(rows[0]["reachable"].is_null(), "not asked yet: {text}");
    }

    /// The answer is the chat's shape and no more (ai-assets-s2-rn12-2026-11-13.md).
    #[tokio::test]
    async fn the_status_is_the_chats_shape_alone() {
        let state = crate::api::test_support::test_chat();
        hears(&state, testing::capabilities_typed());
        let status = serde_json::to_value(status_payload(&state).await).unwrap();
        let mut top: Vec<&str> = status.as_object().unwrap().keys().map(String::as_str).collect();
        top.sort_unstable();
        assert_eq!(top, ["browser", "dialogue", "models", "speech_output", "status", "voice_input"], "{status}");
        assert_eq!(status["browser"], false, "no Chromium here: {status}");
        assert_eq!(status["models"].as_object().unwrap().keys().collect::<Vec<_>>(), ["chat"], "{status}");
        let mut names = Vec::new();
        keys(&status, &mut names);
        assert!(!names.iter().any(|name| name == "caption" || name == "tools"), "{status}");
    }

    /// With no answer of the engine yet there is no chat: no model, whatever AI-Router
    /// offers (the tests' router offers everything).
    #[tokio::test]
    async fn without_an_answer_of_the_engine_there_is_no_model() {
        let state = crate::api::test_support::test_chat();
        let status = serde_json::to_value(status_payload(&state).await).unwrap();
        assert_eq!(status["models"]["chat"]["provider"], "disabled");
        assert_eq!(status["models"]["chat"]["available"], json!([]));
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
        served(&state, &[("a", "A", "unknown"), ("b", "B", "unknown")]);
        assert_eq!(labels(&state).await, ["A", "B"], "not asked yet");
        served(&state, &[("a", "A", "down"), ("b", "B", "up")]);
        assert_eq!(labels(&state).await, ["B"]);
        served(&state, &[("a", "A", "up"), ("b", "B", "up")]);
        assert_eq!(labels(&state).await, ["A", "B"], "back with its server");
    }
}
