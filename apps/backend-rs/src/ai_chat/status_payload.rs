use super::*;
use crate::common::config::LlmProvider;
use crate::common::native_binaries;
use crate::common::openai_compat as oai;
use std::time::{Duration, Instant};

const DEFAULT_QDRANT_URL: &str = "http://127.0.0.1:6333";

/// `GET /models` on the configured OpenAI-compatible endpoint. A 401 is
/// reported as such (the key is wrong) rather than as "down".
async fn probe_openai(cfg: &OpenAiConfig) -> Value {
    let base_url = cfg.endpoint.base_url.clone();
    if !cfg.endpoint.is_configured() {
        return json!({
            "status": "disabled",
            "available": false,
            "base_url": "",
            "error": "no openai endpoint row is configured",
            "latency_ms": null,
            "monitored_by": "Rust",
        });
    }
    let started = Instant::now();
    let response = oai::request(oai::client(), reqwest::Method::GET, &cfg.endpoint, "models")
        .timeout(Duration::from_secs(2))
        .send()
        .await;
    match response {
        Ok(resp) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            let status = resp.status();
            let body = if status.is_success() {
                crate::common::http::read_text_capped(
                    resp,
                    crate::common::http::AI_RESPONSE_MAX_BYTES,
                )
                .await
                .unwrap_or_default()
            } else {
                crate::common::http::read_error_body(resp).await
            };
            if status.is_success() {
                let listed = serde_json::from_str::<Value>(&body)
                    .ok()
                    .and_then(|payload| {
                        payload
                            .get("data")
                            .and_then(Value::as_array)
                            .map(|items| items.len())
                    });
                json!({
                    "status": "operational",
                    "available": true,
                    "base_url": base_url,
                    "models_listed": listed,
                    "latency_ms": latency_ms,
                    "monitored_by": "Rust",
                })
            } else {
                json!({
                    "status": format!("http_{}", status.as_u16()),
                    "available": false,
                    "base_url": base_url,
                    "error": format!("HTTP {status}: {}", oai::error_message(&body)),
                    "latency_ms": latency_ms,
                    "monitored_by": "Rust",
                })
            }
        }
        Err(err) => json!({
            "status": "down",
            "available": false,
            "base_url": base_url,
            "error": err.to_string(),
            "latency_ms": started.elapsed().as_millis() as u64,
            "monitored_by": "Rust",
        }),
    }
}

async fn probe_ollama(state: &AppContext, base_url: &str) -> Value {
    let base_url = base_url.trim().trim_end_matches('/').to_string();
    if base_url.is_empty() {
        return json!({
            "status": "disabled",
            "available": false,
            "base_url": "",
            "version": null,
            "error": "OLLAMA_BASE_URL is empty",
            "latency_ms": null,
            "monitored_by": "Rust",
        });
    }

    let started = Instant::now();
    let response = state
        .ai_client
        .get(ollama_url(&base_url, "/api/version"))
        .timeout(Duration::from_secs(2))
        .send()
        .await;

    match response {
        Ok(resp) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            if resp.status().is_success() {
                let version = match crate::common::http::read_status_json(resp).await {
                    Some(payload) => payload
                        .get("version")
                        .and_then(Value::as_str)
                        .map(|value| value.trim())
                        .filter(|value| !value.is_empty())
                        .map(|value| value.to_string()),
                    None => None,
                };
                json!({
                    "status": "operational",
                    "available": true,
                    "base_url": base_url,
                    "version": version,
                    "latency_ms": latency_ms,
                    "monitored_by": "Rust",
                })
            } else {
                json!({
                    "status": format!("http_{}", resp.status().as_u16()),
                    "available": false,
                    "base_url": base_url,
                    "error": format!("HTTP {}", resp.status()),
                    "latency_ms": latency_ms,
                    "monitored_by": "Rust",
                })
            }
        }
        Err(err) => json!({
            "status": "down",
            "available": false,
            "base_url": base_url,
            "error": err.to_string(),
            "latency_ms": started.elapsed().as_millis() as u64,
            "monitored_by": "Rust",
        }),
    }
}

async fn probe_ai_worker(state: &AppContext, base_url: &str) -> Value {
    let base_url = base_url.trim().trim_end_matches('/').to_string();
    if base_url.is_empty() {
        return json!({
            "status": "disabled",
            "available": false,
            "base_url": "",
            "error": "yomitoku endpoint is not configured",
            "latency_ms": null,
            "monitored_by": "Rust",
            "ocr": {
                "provider": "disabled",
                "device": "none",
                "status": "disabled"
            },
            "face": {
                "provider": "disabled",
                "device": "none",
                "status": "disabled"
            }
        });
    }

    let mut request = state
        .ai_client
        .get(format!("{}/api/ai/status", base_url))
        .timeout(Duration::from_secs(2));
    if let Some(token) = state
        .ai_internal_token
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        request = request.header("X-Internal-Token", token);
    } else {
        return json!({
            "status": "disabled",
            "available": false,
            "base_url": base_url,
            "error": "FS_AI_INTERNAL_API_TOKEN / FS_INTERNAL_API_TOKEN is not configured",
            "latency_ms": null,
            "monitored_by": "Rust",
            "ocr": {
                "provider": "disabled",
                "device": "none",
                "status": "disabled"
            },
            "face": {
                "provider": "disabled",
                "device": "none",
                "status": "disabled"
            }
        });
    }

    let started = Instant::now();
    let response = request.send().await;
    match response {
        Ok(resp) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            if resp.status().is_success() {
                let payload = match crate::common::http::read_json_capped(
                    resp,
                    crate::common::http::AI_STATUS_MAX_BYTES,
                )
                .await
                {
                    Ok(value) => value,
                    Err(err) => json!({
                        "status": "error",
                        "error": format!("failed to parse ai-worker status: {}", err),
                    }),
                };
                let worker_status = payload
                    .get("status")
                    .and_then(Value::as_str)
                    .map(|value| value.trim())
                    .filter(|value| !value.is_empty())
                    .unwrap_or("ok");
                let ocr = payload.get("ocr").cloned().unwrap_or_else(|| {
                    json!({
                        "provider": "disabled",
                        "device": "none",
                        "status": "disabled"
                    })
                });
                let face = payload.get("face").cloned().unwrap_or_else(|| {
                    json!({
                        "provider": "disabled",
                        "device": "none",
                        "status": "disabled"
                    })
                });
                json!({
                    "status": "operational",
                    "worker_status": worker_status,
                    "available": true,
                    "base_url": base_url,
                    "latency_ms": latency_ms,
                    "monitored_by": "Rust",
                    "ocr": ocr,
                    "face": face,
                })
            } else {
                json!({
                    "status": format!("http_{}", resp.status().as_u16()),
                    "available": false,
                    "base_url": base_url,
                    "error": format!("HTTP {}", resp.status()),
                    "latency_ms": latency_ms,
                    "monitored_by": "Rust",
                    "ocr": {
                        "provider": "down",
                        "device": "none",
                        "status": "down"
                    },
                    "face": {
                        "provider": "down",
                        "device": "none",
                        "status": "down"
                    }
                })
            }
        }
        Err(err) => json!({
            "status": "down",
            "available": false,
            "base_url": base_url,
            "error": err.to_string(),
            "latency_ms": started.elapsed().as_millis() as u64,
            "monitored_by": "Rust",
            "ocr": {
                "provider": "down",
                "device": "none",
                "status": "down"
            },
            "face": {
                "provider": "down",
                "device": "none",
                "status": "down"
            }
        }),
    }
}

async fn probe_qdrant(state: &AppContext, base_url: &str) -> Value {
    let base_url = base_url.trim().trim_end_matches('/').to_string();
    if base_url.is_empty() {
        return json!({
            "status": "disabled",
            "available": false,
            "base_url": "",
            "error": "QDRANT_URL is empty",
            "latency_ms": null,
            "monitored_by": "Rust",
        });
    }

    let started = Instant::now();
    let response = state
        .support_client
        .get(format!("{}/healthz", base_url))
        .timeout(Duration::from_secs(2))
        .send()
        .await;

    match response {
        Ok(resp) => {
            let latency_ms = started.elapsed().as_millis() as u64;
            if resp.status().is_success() {
                json!({
                    "status": "operational",
                    "available": true,
                    "base_url": base_url,
                    "latency_ms": latency_ms,
                    "monitored_by": "Rust",
                })
            } else {
                json!({
                    "status": format!("http_{}", resp.status().as_u16()),
                    "available": false,
                    "base_url": base_url,
                    "error": format!("HTTP {}", resp.status()),
                    "latency_ms": latency_ms,
                    "monitored_by": "Rust",
                })
            }
        }
        Err(err) => json!({
            "status": "down",
            "available": false,
            "base_url": base_url,
            "error": err.to_string(),
            "latency_ms": started.elapsed().as_millis() as u64,
            "monitored_by": "Rust",
        }),
    }
}

/// What an ordinary user's chat reads from `/ai/status`: the model switcher's
/// rows, without where their servers are, and nothing about the services
/// behind them. The probes' URLs and error text (an internal address, a
/// connection string with its credentials) are the dashboard's, which is
/// admin only (security-review-2026-10-06.md SR-51). Nothing is probed for
/// it either.
async fn user_status_payload(state: &AppContext) -> Value {
    use crate::common::config::{default_chat_model, llm_models, resolve_ai_endpoints};
    let app = state.config_store.app_config();
    let models = llm_models(&resolve_ai_endpoints(Some(&app.ai_endpoints)));
    let chat = match default_chat_model(&models) {
        Some(row) => json!({
            "provider": row.provider.as_str(),
            "model": row.model,
            "id": row.id,
            "label": row.label,
            "group": row.group,
            "available": chat_models_json(&models, false),
        }),
        None => json!({
            "provider": "disabled",
            "model": "none",
            "available": chat_models_json(&models, false),
        }),
    };
    let photo_enabled = state
        .config_store
        .load()
        .ok()
        .flatten()
        .and_then(|cfg| cfg.photo_explorer_enabled)
        .unwrap_or(true);
    json!({
        "status": "online",
        "models": { "chat": chat },
        "mcp": mcp_host_status(false).await,
        "photo": {"status": if photo_enabled { "enabled" } else { "disabled" }},
    })
}

/// `admin`: whether the caller may see the MCP servers' definitions
/// (security-review-2026-10-06.md SR-24) and the services' addresses and
/// probe results (SR-51).
pub(crate) async fn status_payload(state: &AppContext, benchmarks: &super::StartupBenchmarks, admin: bool) -> Value {
    use crate::common::config::{caption_models, default_chat_model, llm_models, resolve_ai_endpoints};
    if !admin {
        return user_status_payload(state).await;
    }
    let config = state.config_store.load().ok().flatten();
    // Model rows (llm-model-rows-2026-09-20.md): the chat default, the rows
    // checked for RAG index captions, and the whole list for the switcher.
    let app = state.config_store.app_config();
    let models = llm_models(&resolve_ai_endpoints(Some(&app.ai_endpoints)));
    let default_chat = default_chat_model(&models).cloned();
    let caption_rows: Vec<crate::common::config::LlmModel> =
        caption_models(&models).into_iter().cloned().collect();
    let first_ollama_url = models
        .iter()
        .find(|row| row.provider == LlmProvider::Ollama)
        .map(|row| row.url.clone());
    let first_openai = models
        .iter()
        .find(|row| row.provider == LlmProvider::OpenAi)
        .cloned();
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
        "AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR",
        Some("GGML_BACKEND_STATE_DIR"),
    )
    .and_then(|record| record.device.or(Some(record.backend)))
    .or_else(|| {
        crate::common::backend_runtime::selected_backend_label_from_env(
            "AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR",
            Some("GGML_BACKEND_STATE_DIR"),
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
        "WHISPER_CPP_BACKEND_STATE_DIR",
        Some("GGML_BACKEND_STATE_DIR"),
    )
    .or_else(|| {
        whisper_selection
            .as_ref()
            .map(|selection| selection.backend.clone())
    });
    let embedding_model = {
        let local_model = native_binaries::llama_model_path();
        if local_model.exists() {
            local_model.display().to_string()
        } else {
            crate::common::env::env_optional_string("AI_EMBEDDING_NATIVE_MODEL")
                .or_else(|| {
                    config
                        .as_ref()
                        .and_then(|cfg| cfg.ai_embedding_model.clone())
                })
                .unwrap_or_else(|| "ggml-org/bge-m3-Q8_0-GGUF:Q8_0".to_string())
        }
    };
    let qdrant_base_url = crate::common::env::env_url("QDRANT_URL", DEFAULT_QDRANT_URL);
    // Probe the OCR service (the face/clip services expose the same status
    // shape; OCR is the representative one for the status card).
    let endpoints = crate::common::config::resolve_ai_endpoints(
        config.as_ref().and_then(|cfg| cfg.ai_endpoints.as_deref()),
    );
    let ai_worker_base_url = endpoints
        .iter()
        .find(|endpoint| endpoint.service == "yomitoku")
        .map(|endpoint| endpoint.url.clone())
        .or_else(|| crate::common::config::default_service_url("yomitoku"))
        .unwrap_or_default();
    // All the probes carry their own 2s timeout; run them concurrently so
    // the endpoint's worst case stays one timeout instead of their sum. The
    // app waits 5s for this call (`AI_STATUS_TIMEOUT_MS`, held above these
    // timeouts by its test): it waited 2s, and one unreachable model row lost
    // the whole reply (chat-model-switcher-missing-2026-10-16.md). The probes
    // are to move out of the request (ai-liveness-polling-2026-10-16.md).
    let disabled_probe = |base_url: &str, error: &str| {
        json!({
            "status": "disabled",
            "available": false,
            "base_url": base_url,
            "error": error,
            "latency_ms": null,
            "monitored_by": "Rust",
        })
    };
    let probe_row = |row: &crate::common::config::LlmModel| {
        let row = row.clone();
        async move {
            match backend_for(&row) {
                ChatBackend::Ollama(cfg) => probe_ollama(state, &cfg.base_url).await,
                ChatBackend::OpenAi(cfg) => probe_openai(&cfg).await,
            }
        }
    };
    let (ollama, qdrant, ai_worker, openai, chat_backend) = tokio::join!(
        async {
            match first_ollama_url.as_deref() {
                Some(url) => probe_ollama(state, url).await,
                None => disabled_probe("", "no ollama model row is configured"),
            }
        },
        probe_qdrant(state, &qdrant_base_url),
        probe_ai_worker(state, &ai_worker_base_url),
        async {
            match first_openai.as_ref() {
                Some(row) => probe_row(row).await,
                None => Value::Null,
            }
        },
        async {
            match default_chat.as_ref() {
                Some(row) => probe_row(row).await,
                None => disabled_probe("", "no chat model row is configured"),
            }
        },
    );
    // The backend the chat actually talks to, whichever row that is, so the
    // dashboard has one card that does not depend on the provider.
    let mut chat_backend = chat_backend;
    if let Some(object) = chat_backend.as_object_mut() {
        let (provider, model, id, label) = match default_chat.as_ref() {
            Some(row) => (
                row.provider.as_str().to_string(),
                row.model.clone(),
                row.id.clone(),
                row.label.clone(),
            ),
            None => ("disabled".to_string(), "none".to_string(), String::new(), String::new()),
        };
        object.insert("provider".to_string(), Value::String(provider));
        object.insert("model".to_string(), Value::String(model));
        object.insert("id".to_string(), Value::String(id));
        object.insert("label".to_string(), Value::String(label));
    }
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
        "qdrant": qdrant,
        "ai_worker": ai_worker,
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
                    "available": chat_models_json(&models, true),
                }),
                None => json!({
                    "provider": "disabled",
                    "model": "none",
                    "available": chat_models_json(&models, true),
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
        "mcp": mcp_host_status(true).await,
        "photo": {"status": if state.config_store.load().ok().flatten().and_then(|cfg| cfg.photo_explorer_enabled).unwrap_or(true) { "enabled" } else { "disabled" }},
        "ollama": ollama,
        "openai": openai,
        "chat_backend": chat_backend,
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
        let state = crate::api::test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                ai_endpoints: Some(
                    r#"[{"service":"ollama","url":"http://10.9.8.7:11434","group":"gpu1","model":"llama3","label":"Llama"}]"#
                        .to_string(),
                ),
                ..Default::default()
            })
            .unwrap();
        let mut payload = status_payload(&state, &state.startup_benchmarks, false).await;
        // The MCP part is shared process state, and its own rules (SR-24)
        // already take the URLs out of its errors.
        assert!(payload.as_object_mut().unwrap().remove("mcp").is_some());
        let text = payload.to_string();
        assert!(!text.contains("10.9.8.7"), "{text}");
        let mut names = Vec::new();
        keys(&payload, &mut names);
        for hidden in ["url", "base_url", "error", "qdrant", "ai_worker", "ollama", "openai"] {
            assert!(!names.iter().any(|name| name == hidden), "{hidden} in {text}");
        }
        let rows = payload["models"]["chat"]["available"].as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["label"], "Llama");
        assert_eq!(rows[0]["model"], "llama3");
        assert_eq!(payload["models"]["chat"]["model"], "llama3");
    }
}

#[cfg(test)]
mod se60_tests {
    use super::*;
    use crate::common::http::{endless_server, AI_STATUS_MAX_BYTES};

    /// SE-60: the status probes read what the services answer up to the status
    /// limit, and say the service answered.
    #[tokio::test]
    async fn an_endless_status_reply_is_cut_at_the_limit() {
        let mut state = crate::api::test_support::test_state();
        crate::api::test_support::app_mut(&mut state).ai_internal_token = Some("token".to_string());

        let server = endless_server::serve().await;
        let payload = endless_server::within(probe_ollama(&state, &server.url)).await;
        assert_eq!(payload["available"], true, "{payload}");
        assert!(payload["version"].is_null(), "{payload}");
        server.assert_read_at_most(AI_STATUS_MAX_BYTES);

        let server = endless_server::serve().await;
        let payload = endless_server::within(probe_ai_worker(&state, &server.url)).await;
        assert_eq!(payload["worker_status"], "error", "{payload}");
        server.assert_read_at_most(AI_STATUS_MAX_BYTES);
    }
}
