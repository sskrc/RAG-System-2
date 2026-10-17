//! `/ai/status`: the chat's model rows, each with whether its server
//! answered the last background round (`services::liveness`), and for an
//! admin what the models, the benchmarks and the MCP servers are. Nothing is
//! probed here: the reply never waits on a server
//! (ai-liveness-polling-2026-10-16.md). Whether each service answers, with
//! its address and error, is `/system/services`.

use super::*;
use crate::common::native_binaries;

/// What an ordinary user's chat reads from `/ai/status`: the model switcher's
/// rows, without where their servers are, and nothing about the services
/// behind them but whether each row's server answers. The URLs and error
/// text (an internal address, a connection string with its credentials) are
/// the dashboard's, which is admin only (security-review-2026-10-06.md SR-51).
async fn user_status_payload(state: &ChatContext) -> Value {
    use crate::common::config::{default_chat_model, llm_models};
    let app = state.settings.current();
    let models = llm_models(&app.ai_endpoints);
    let chat = match default_chat_model(&models) {
        Some(row) => json!({
            "provider": row.provider.as_str(),
            "model": row.model,
            "id": row.id,
            "label": row.label,
            "group": row.group,
            "available": chat_models_json(&models, false, &state.liveness),
        }),
        None => json!({
            "provider": "disabled",
            "model": "none",
            "available": chat_models_json(&models, false, &state.liveness),
        }),
    };
    let photo_enabled = app.photo_explorer_enabled;
    json!({
        "status": "online",
        "models": { "chat": chat },
        "mcp": mcp_host_status(&state.chat.mcp, false).await,
        "photo": {"status": if photo_enabled { "enabled" } else { "disabled" }},
    })
}

/// `admin`: whether the caller may see the MCP servers' definitions
/// (security-review-2026-10-06.md SR-24) and the services' addresses and
/// probe results (SR-51).
pub(crate) async fn status_payload(state: &ChatContext, admin: bool) -> Value {
    let benchmarks = &state.chat.startup_benchmarks;
    use crate::common::config::{caption_models, default_chat_model, llm_models};
    if !admin {
        return user_status_payload(state).await;
    }
    // Model rows (llm-model-rows-2026-09-20.md): the chat default, the rows
    // checked for RAG index captions, and the whole list for the switcher.
    let app = state.settings.current();
    let models = llm_models(&app.ai_endpoints);
    let default_chat = default_chat_model(&models).cloned();
    let caption_rows: Vec<crate::common::config::LlmModel> =
        caption_models(&models).into_iter().cloned().collect();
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
    // The model the index and the search embed with (Z12b).
    let embedding_model = {
        let local_model = native_binaries::llama_model_path();
        if local_model.exists() {
            local_model.display().to_string()
        } else {
            crate::common::embedding_native::EmbeddingSettings::from_env().model
        }
    };
    let benchmarks = benchmarks
        .snapshot()
        .map(|snapshot| json!(snapshot))
        .unwrap_or_else(|| {
            json!({
                "status": "pending",
                "items": [],
            })
        });
    json!({
        "status": "online",
        "benchmarks": benchmarks,
        "models": {
            "chat": match default_chat.as_ref() {
                Some(row) => json!({
                    "provider": row.provider.as_str(),
                    "model": row.model,
                    "base_url": row.url,
                    "id": row.id,
                    "label": row.label,
                    "group": row.group,
                    "available": chat_models_json(&models, true, &state.liveness),
                }),
                None => json!({
                    "provider": "disabled",
                    "model": "none",
                    "available": chat_models_json(&models, true, &state.liveness),
                }),
            },
                "caption": match caption_rows.first() {
                    Some(row) => json!({
                        "provider": row.provider.as_str(),
                        "model": row.model,
                        "base_url": row.url,
                        "selected": caption_rows.iter().map(|row| json!({
                            "id": row.id,
                            "label": row.label,
                            "provider": row.provider.as_str(),
                            "model": row.model,
                            "url": row.url,
                            "group": row.group,
                        })).collect::<Vec<Value>>(),
                    }),
                    None => json!({
                        "provider": "disabled",
                        "model": "none",
                        "selected": Vec::<Value>::new(),
                    }),
                },
                "embedding": {
                    "provider": "llama.cpp",
                    "device": native_backend.clone(),
                    "model": embedding_model,
                    "binary": embedding_selection
                        .as_ref()
                        .map(|selection| selection.display_label()),
            },
            "ocr": {"provider": "disabled", "model": "none"},
            "transcription": {
                "provider": if whisper_selection.is_some() { "whisper.cpp" } else { "disabled" },
                "device": whisper_backend,
                "model": native_binaries::whisper_model_path().display().to_string(),
                "binary": whisper_selection
                    .as_ref()
                    .map(|selection| selection.display_label()),
            },
        },
        "mcp": mcp_host_status(&state.chat.mcp, true).await,
        "web_search": web_search_status(),
        "photo": {"status": if app.photo_explorer_enabled { "enabled" } else { "disabled" }},
        "resource_policy": {
            "runtime": "local",
            "backend": native_backend.clone(),
            "preferred_backends": ["cuda-modern", "cuda-legacy", "hip", "openvino", "vulkan", "cpu"],
            "note": "Rust backend uses local llama.cpp embeddings for RAG indexing and search."
        },
    })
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

    /// SR-51: an ordinary user's `/ai/status` names the chat rows but not
    /// where their servers are, and carries no probe results.
    #[tokio::test]
    async fn an_ordinary_user_is_not_told_the_services_addresses() {
        let state = crate::api::test_support::test_chat();
        state
            .settings
            .save(&crate::common::settings::SettingsLayer {
                ai_endpoints: Some(crate::common::config::parse_ai_endpoints(
                    r#"[{"service":"ollama","url":"http://10.9.8.7:11434","group":"gpu1","model":"llama3","label":"Llama"}]"#,
                )),
                ..Default::default()
            })
            .unwrap();
        let mut payload = status_payload(&state, false).await;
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
            .settings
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
            assert!(payload["models"]["chat"]["available"][0]["reachable"].is_null(), "{payload}");
        }
    }
}
