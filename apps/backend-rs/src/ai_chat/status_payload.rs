//! `/ai/status`: the chat's model rows, each with whether its server
//! answered the last background round (`services::liveness`), and for an
//! admin what the models, the benchmarks and the MCP servers are. Nothing is
//! probed here: the reply never waits on a server
//! (ai-liveness-polling-2026-10-16.md). Whether each service answers, with
//! its address and error, is `/system/services`.

use super::*;
use crate::common::native_binaries;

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
    /// The MCP host's own report (security-review-2026-10-06.md SR-24).
    #[cfg_attr(test, ts(type = "unknown"))]
    pub mcp: Value,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub benchmarks: Option<crate::benchmarks::StartupBenchmarksSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub web_search: Option<WebSearchState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resource_policy: Option<ResourcePolicy>,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
pub struct AiModels {
    pub chat: ChatModelState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub caption: Option<CaptionModelState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub embedding: Option<NativeModelState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ocr: Option<NativeModelState>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transcription: Option<NativeModelState>,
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

/// A model run by a native binary (llama.cpp, whisper.cpp): which, on what.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[cfg_attr(test, ts(optional_fields))]
pub struct NativeModelState {
    pub provider: &'static str,
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub binary: Option<String>,
}

/// `enabled` or `disabled`.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct FeatureState {
    pub status: &'static str,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct WebSearchState {
    pub enabled: bool,
    pub url: String,
}

/// Where the local models run, as the embedding server was started.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct ResourcePolicy {
    pub runtime: &'static str,
    pub backend: String,
    pub preferred_backends: Vec<&'static str>,
    pub note: &'static str,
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
/// files' (ours) and the harness's own, and what AI-Router's own tools make of
/// the services the token has (its media and generation tools, by the kind of
/// service each needs: `docs/ai-router.md`). Not asked of the router one by
/// one: its answer names the providers and the services.
fn offered_tool_names(settings: &crate::common::settings::Settings, models: &[crate::common::config::LlmModel], state: &ServerChat) -> Vec<String> {
    use super::tool_spec::{offered_tools, Offer};
    let delegable = super::subagent::delegable_rows(models, crate::common::config::default_chat_model(models), &state.liveness);
    let offer = Offer::new(settings, &state.liveness, &delegable);
    let files = super::fs_host::FileTool::ALL.iter().copied().filter(|tool| tool.refusal(&offer).is_none()).map(|tool| tool.name());
    let mut names: Vec<String> = files.chain(offered_tools(&offer).into_iter().map(|tool| tool.name())).map(str::to_string).collect();
    let router = state.liveness.router();
    names.extend(router_tool_names(router.capabilities(), &settings.ai_tool_policy));
    names
}

/// AI-Router's own tools of the media and the generation, as far as the token's
/// policy and the services it answers with allow them.
pub(super) fn router_tool_names(capabilities: Option<&ai_router_client::Capabilities>, policy: &crate::common::tool_policy::ToolPolicy) -> Vec<String> {
    use ai_router_client::ServiceKind;
    let Some(capabilities) = capabilities else { return Vec::new() };
    let on = |provider: &str| capabilities.tools.providers.get(provider).copied().unwrap_or(false) && policy.providers.get(provider).copied().unwrap_or(true);
    let mut names = Vec::new();
    let mut add = |provider: &str, tool: &str, kind: Option<ServiceKind>| {
        let served = kind.is_none_or(|kind| capabilities.answers(kind));
        let named_off = capabilities.tools.off.iter().any(|off| off == tool) || policy.tools.get(tool) == Some(&false);
        if on(provider) && served && !named_off {
            names.push(tool.to_string());
        }
    };
    add("builtin:media", "media_transcript", Some(ServiceKind::Whisper));
    add("builtin:media", "view_image", Some(ServiceKind::Llm));
    add("builtin:media", "video_frames", None);
    add("builtin:media", "ffmpeg_convert", None);
    add("builtin:media", "image_upscale", Some(ServiceKind::Upscale));
    add("builtin:media", "separate_audio", Some(ServiceKind::Separation));
    add("builtin:media", "cover_music", Some(ServiceKind::Music));
    add("builtin:generate", "generate_image", Some(ServiceKind::ImageGen));
    add("builtin:generate", "generate_music", Some(ServiceKind::Music));
    names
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

/// `admin`: whether the caller may see the MCP servers' definitions
/// (security-review-2026-10-06.md SR-24) and the services' addresses and
/// probe results (SR-51). An ordinary user's chat reads the model switcher's
/// rows, without where their servers are, and nothing about the services
/// behind them but whether each row's server answers. The URLs and error
/// text (an internal address, a connection string with its credentials) are
/// the dashboard's, which is admin only.
pub(crate) async fn status_payload(state: &ServerChat, admin: bool) -> AiStatus {
    let app = state.settings.current();
    let models = app.llm_models();
    let photo = FeatureState { status: if app.photo_explorer_enabled { "enabled" } else { "disabled" } };
    let mcp = mcp_host_status(&state.chat.mcp, admin).await;
    let voice_input = super::voice::voice_input_available(state);
    let speech_output = state.liveness.serves(&app.family_rows(crate::common::ai_services::Family::Tts));
    let tools = offered_tool_names(&app, &models, state);
    if !admin {
        return AiStatus {
            status: "online",
            models: AiModels {
                chat: chat_model_state(&app, state),
                caption: None,
                embedding: None,
                ocr: None,
                transcription: None,
            },
            mcp,
            photo,
            voice_input,
            speech_output,
            tools,
            benchmarks: None,
            web_search: None,
            resource_policy: None,
        };
    }
    // Model rows (llm-model-rows-2026-09-20.md): the chat default, the rows
    // checked for RAG index captions, and the whole list for the switcher.
    let caption_rows = caption_models_of(&app, state);
    let embedding_selection = if native_binaries::llama_embedding_server_url().is_some() {
        native_binaries::resolve_llama_binary()
            .or_else(native_binaries::resolve_llama_embedding_binary)
    } else {
        native_binaries::resolve_llama_embedding_binary()
    };
    // Preference order: what llama-native-launcher actually started with,
    // then backend state files recorded by patched ggml builds, then the
    // probe-verified binary selection.
    let native_backend = crate::common::backend_runtime::launcher_selection_from_env(
        "AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR"
    )
    .and_then(|record| record.device.or(Some(record.backend)))
    .or_else(|| {
        crate::common::backend_runtime::selected_backend_label_from_env(
            "AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR"
        )
    })
    .or_else(|| {
        embedding_selection
            .as_ref()
            .map(|selection| selection.backend.clone())
    })
    .unwrap_or_else(|| "unknown".to_string());
    let whisper_selection = native_binaries::resolve_whisper_binary();
    let whisper_backend = crate::common::backend_runtime::selected_backend_label_from_env(
        "WHISPER_CPP_BACKEND_STATE_DIR"
    )
    .or_else(|| {
        whisper_selection
            .as_ref()
            .map(|selection| selection.backend.clone())
    });
    // The model the index and the search embed with: what they decide by,
    // `EmbeddingSettings::from_env`, and no second way of choosing one (AR-55).
    let embedding_model = crate::common::embedding_native::EmbeddingSettings::from_env().model;
    let caption = CaptionModelState {
        provider: if caption_rows.is_empty() { "disabled" } else { "ai-router" },
        model: caption_rows.first().map_or_else(|| "none".to_string(), |row| row.model.clone()),
        base_url: None,
        selected: caption_rows,
    };
    AiStatus {
        status: "online",
        models: AiModels {
            chat: chat_model_state(&app, state),
            caption: Some(caption),
            embedding: Some(NativeModelState {
                provider: "llama.cpp",
                model: embedding_model,
                device: Some(native_backend.clone()),
                binary: embedding_selection.as_ref().map(|selection| selection.display_label()),
            }),
            ocr: Some(NativeModelState { provider: "disabled", model: "none".to_string(), device: None, binary: None }),
            transcription: Some(NativeModelState {
                provider: if whisper_selection.is_some() { "whisper.cpp" } else { "disabled" },
                model: native_binaries::whisper_model_path().display().to_string(),
                device: whisper_backend,
                binary: whisper_selection.as_ref().map(|selection| selection.display_label()),
            }),
        },
        mcp,
        photo,
        voice_input,
        speech_output,
        tools,
        benchmarks: Some(state.chat.startup_benchmarks.snapshot().unwrap_or_default()),
        web_search: Some(web_search_status()),
        resource_policy: Some(ResourcePolicy {
            runtime: "local",
            backend: native_backend,
            preferred_backends: vec!["cuda-modern", "cuda-legacy", "hip", "openvino", "vulkan", "cpu"],
            note: "Rust backend uses local llama.cpp embeddings for RAG indexing and search.",
        }),
    }
}

/// The web search in an admin's `/ai/status`: whether it is on, and the
/// SearXNG it asks (an internal address, an admin's only;
/// security-review-2026-10-06.md SR-24).
pub fn web_search_status() -> WebSearchState {
    {
        let search = ai_harness::Deployment::search(&super::deployment_env::ENV_DEPLOYMENT);
        WebSearchState { enabled: search.enabled, url: search.url }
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
        let mut payload = serde_json::to_value(status_payload(&state, false).await).unwrap();
        // The MCP part is shared process state, and its own rules (SR-24)
        // already take the URLs out of its errors.
        assert!(payload.as_object_mut().unwrap().remove("mcp").is_some());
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

    /// ai-liveness-polling-2026-10-16.md: `/ai/status` asks no server. A row
    /// whose server takes the connection and never answers does not hold the
    /// reply, for an admin or anyone else; the row says what the last round
    /// found of it.
    #[tokio::test]
    async fn a_server_that_never_answers_does_not_hold_the_reply() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((socket, _)) = listener.accept().await {
                held.push(socket);
            }
        });
        let state = crate::api::test_support::test_chat();
        state
            .app.settings
            .save(&crate::common::settings::SettingsLayer {
                ai_endpoints: Some(crate::common::config::parse_ai_endpoints(
                    &json!([{"service": "ollama", "url": url, "group": "gpu1", "model": "m"}]).to_string(),
                )),
                ..Default::default()
            })
            .unwrap();
        for admin in [true, false] {
            let payload = tokio::time::timeout(std::time::Duration::from_millis(500), status_payload(&state, admin))
                .await
                .expect("the reply waited on a server");
            let payload = serde_json::to_value(payload).unwrap();
            assert!(payload["models"]["chat"]["available"][0]["reachable"].is_null(), "{payload}");
        }
    }

    /// What the chat can do is what answers: AI-Router's own tools of the media
    /// and generation are named by the services the token has and by its
    /// policy, the files' by ours; with the router away there are none of the
    /// router's.
    #[tokio::test]
    async fn the_routers_tools_are_the_ones_its_services_and_policy_allow() {
        let state = crate::api::test_support::test_chat();
        let names = |capabilities: &ai_router_client::Capabilities, policy: &crate::common::tool_policy::ToolPolicy| router_tool_names(Some(capabilities), policy);
        let mut value = crate::ai_chat::fake_turns::capabilities();
        value["tools"] = json!({"providers": {"builtin:media": true, "builtin:generate": true, "builtin:web": true}, "off": ["cover_music"]});
        value["services"] = json!([{"kind": "llm", "state": "up", "rows": 1, "up": 1}, {"kind": "whisper", "state": "up", "rows": 1, "up": 1}, {"kind": "image-gen", "state": "down", "rows": 1, "up": 0}, {"kind": "music", "state": "up", "rows": 1, "up": 1}]);
        let capabilities: ai_router_client::Capabilities = serde_json::from_value(value).unwrap();
        let all = names(&capabilities, &Default::default());
        assert_eq!(all, ["media_transcript", "view_image", "video_frames", "ffmpeg_convert", "generate_music"], "image-gen is down, upscale and separation are not the token's, cover_music is off");
        let no_media = names(&capabilities, &serde_json::from_value(json!({"providers": {"builtin:media": false}})).unwrap());
        assert_eq!(no_media, ["generate_music"], "the app's own policy narrows it");
        assert!(router_tool_names(None, &Default::default()).is_empty(), "with the router away there are none");
        // The files' tools and the harness's are named whatever the router says.
        let status = serde_json::to_value(status_payload(&state, false).await).unwrap();
        assert!(status["tools"].as_array().unwrap().iter().any(|tool| tool == "search_rag"), "{status}");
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
