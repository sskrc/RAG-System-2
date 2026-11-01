//! `/ai/status`: the chat's models as AI-Router offers them (what its
//! token may use, as the last background round found it:
//! `services::liveness`), and for an admin the caption models. Nothing is
//! probed here: the reply never waits on a server
//! (ai-liveness-polling-2026-10-16.md). Whether AI-Router answers is
//! `/system/services`; its own servers, benchmarks and MCP servers are its
//! admin screen's (ai-removed-from-rag-system-2026-11-01.md).

use super::*;

/// `/ai/status`: the chat's model rows for everyone; the services behind
/// them, the benchmarks and the search for an admin (`None` otherwise).
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
// Every `Option` here is the admin's, left out for anyone else.
#[cfg_attr(test, ts(optional_fields))]
pub struct AiStatus {
    /// `online`.
    pub status: &'static str,
    pub models: AiModels,
    pub photo: FeatureState,
    /// Whether the composer's microphone can be used: voice input is on and
    /// the whisper service was not found down (chat-media-input-2026-10-24.md).
    /// Whether the page is a secure context is the browser's to say.
    pub voice_input: bool,
    /// Whether answers can be read aloud: a `tts` row answers. With
    /// `voice_input`, what opens the spoken conversation
    /// (ai-feature-availability-2026-10-27.md).
    pub speech_output: bool,
    /// The built-in tools the chat is given now, in the table's order: the
    /// sections of "what the chat can do" (an engine that does not answer
    /// takes its tool off both).
    pub tools: Vec<String>,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
pub struct AiModels {
    pub chat: ChatModelState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caption: Option<CaptionModelState>,
}

/// The chat's default row (`disabled` / `none` without one), and every row
/// the model menu offers.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
pub struct ChatModelState {
    pub provider: String,
    pub model: String,
    /// Where the default row's server is: the admin's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    pub available: Vec<ChatModelRow>,
}

/// The rows checked for the RAG index's captions; the first is the one
/// reported (`disabled` / `none` without any).
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
pub struct CaptionModelState {
    pub provider: &'static str,
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_url: Option<String>,
    pub selected: Vec<CaptionModelRow>,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct CaptionModelRow {
    pub id: String,
    pub label: String,
    pub provider: &'static str,
    pub model: String,
    pub url: String,
    pub group: String,
}

/// `enabled` or `disabled`.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FeatureState {
    pub status: &'static str,
}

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

/// The names of the tools a turn is given that the screen's guide tells of: the
/// files' (ours), and the built-in tools AI-Router says a turn of this token is
/// offered now (`tools.names` of its answer: the harness's and its own, by its
/// `[turns]`, the token's policy and its services), cut by the app's own policy
/// (`ai_tool_policy`).
fn offered_tool_names(settings: &crate::common::settings::Settings, state: &ServerChat) -> Vec<String> {
    use super::tool_spec::Offer;
    let router = state.liveness.router();
    let offer = Offer::new(settings, &state.liveness, &[]);
    let files = super::fs_host::FileTool::ALL.iter().copied().filter(|tool| tool.refusal(&offer).is_none()).map(|tool| tool.name().to_string());
    let policy = &settings.ai_tool_policy;
    let router_tools = router.capabilities().into_iter().flat_map(|capabilities| capabilities.tools.names.iter()).filter(|name| policy.tools.get(name.as_str()) != Some(&false));
    files.chain(router_tools.cloned()).collect()
}

/// The models the RAG index captions with, as the settings assign them to what
/// AI-Router has (`services::assignments`). Where they are is the router's: no
/// address or group is given.
fn caption_models_of(settings: &crate::common::settings::Settings, state: &ServerChat) -> Vec<CaptionModelRow> {
    use crate::common::ai_backends::Purpose;
    use crate::services::assignments::{effective, models};
    let router = state.liveness.router();
    let Some(capabilities) = router.capabilities() else { return Vec::new() };
    let listed = models(capabilities);
    effective(Purpose::Caption, &settings.ai_assignments, &listed)
        .into_iter()
        .filter_map(|id| listed.iter().find(|model| model.id == id))
        .map(|model| CaptionModelRow { id: model.id.clone(), label: model.label.clone(), provider: "ai-router", model: model.model.clone().unwrap_or_else(|| model.label.clone()), url: String::new(), group: String::new() })
        .collect()
}

/// `admin`: whether the caller may see the caption models, which are the
/// admin's to assign. An ordinary user's chat reads the model switcher's rows
/// and nothing about the servers behind them
/// (security-review-2026-10-06.md SR-51).
pub(crate) async fn status_payload(state: &ServerChat, admin: bool) -> AiStatus {
    let app = state.settings.current();
    let photo = FeatureState { status: if app.photo_explorer_enabled { "enabled" } else { "disabled" } };
    let voice_input = super::voice::voice_input_available(state);
    let router = state.liveness.router();
    let speech_output = router.can_speak();
    let tools = offered_tool_names(&app, state);
    // Caption models (llm-model-rows-2026-09-20.md): the rows checked for RAG
    // index captions, for an admin.
    let caption = admin.then(|| {
        let caption_rows = caption_models_of(&app, state);
        CaptionModelState {
            provider: if caption_rows.is_empty() { "disabled" } else { "ai-router" },
            model: caption_rows.first().map_or_else(|| "none".to_string(), |row| row.model.clone()),
            base_url: None,
            selected: caption_rows,
        }
    });
    AiStatus {
        status: "online",
        models: AiModels { chat: chat_model_state(&app, state), caption },
        photo,
        voice_input,
        speech_output,
        tools,
    }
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
        let payload = serde_json::to_value(status_payload(&state, false).await).unwrap();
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

    /// What the chat can do is what AI-Router says a turn is offered: its
    /// names, cut by the app's own policy; the files' are ours; with the router
    /// away there are none of the router's.
    #[tokio::test]
    async fn the_routers_tools_are_the_ones_it_names() {
        let state = crate::api::test_support::test_chat();
        let mut value = crate::ai_chat::fake_turns::capabilities();
        value["tools"] = json!({"providers": {"builtin:agent": true}, "off": [], "names": ["todo_write", "media_transcript", "run_code"]});
        let capabilities: ai_router_client::Capabilities = serde_json::from_value(value).unwrap();
        state.liveness.set_router(crate::services::ai_router::RouterState::answered("http://router.invalid", capabilities));
        let status = serde_json::to_value(status_payload(&state, false).await).unwrap();
        let tools: Vec<&str> = status["tools"].as_array().unwrap().iter().map(|tool| tool.as_str().unwrap()).collect();
        assert!(tools.contains(&"search_rag"), "the files' tools are ours: {tools:?}");
        assert!(tools.contains(&"todo_write") && tools.contains(&"media_transcript") && tools.contains(&"run_code"), "{tools:?}");
        let mut layer = state.app.settings.stored();
        layer.ai_tool_policy = Some(serde_json::from_value(json!({"tools": {"run_code": false}})).unwrap());
        state.app.settings.save(&layer).unwrap();
        let status = serde_json::to_value(status_payload(&state, false).await).unwrap();
        assert!(!status["tools"].as_array().unwrap().iter().any(|tool| tool == "run_code"), "the app's policy narrows it: {status}");
        state.liveness.set_router(crate::services::ai_router::RouterState::unconfigured(""));
        let status = serde_json::to_value(status_payload(&state, false).await).unwrap();
        assert!(!status["tools"].as_array().unwrap().iter().any(|tool| tool == "todo_write"), "with the router away there are none: {status}");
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
                let payload = serde_json::to_value(status_payload(&state, false).await).unwrap();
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
