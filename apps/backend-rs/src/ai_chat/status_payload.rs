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
            let body = resp.text().await.unwrap_or_default();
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

async fn probe_ollama(state: &ApiState, base_url: &str) -> Value {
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
                let version = match resp.json::<Value>().await {
                    Ok(payload) => payload
                        .get("version")
                        .and_then(Value::as_str)
                        .map(|value| value.trim())
                        .filter(|value| !value.is_empty())
                        .map(|value| value.to_string()),
                    Err(_) => None,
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

async fn probe_ai_worker(state: &ApiState, base_url: &str) -> Value {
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
                let payload = match resp.json::<Value>().await {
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

async fn probe_qdrant(state: &ApiState, base_url: &str) -> Value {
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
        .ai_client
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

pub(super) async fn status_payload(state: &Arc<ApiState>) -> Value {
    let config = state.config_store.load().ok().flatten();
    let chat_model = config
        .as_ref()
        .map(|cfg| {
            cfg.ollama_chat_model
                .as_deref()
                .unwrap_or("")
                .trim()
                .to_string()
        })
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_CHAT_MODEL.to_string());
    let vision_model = config
        .as_ref()
        .map(|cfg| {
            cfg.ollama_vision_model
                .as_deref()
                .unwrap_or("")
                .trim()
                .to_string()
        })
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_VISION_MODEL.to_string());
    let base_url = crate::common::config::chat_ollama_endpoint(
        config.as_ref().and_then(|cfg| cfg.ai_endpoints.as_deref()),
    )
    .url;
    // Which API family serves chat and indexing captions. The `ollama`
    // probe is only meaningful while one of them is Ollama; a deployment
    // that moved both to an OpenAI-compatible server may not run Ollama.
    let app = crate::api::config::resolve_app_config(state);
    let chat_provider = LlmProvider::parse(Some(&app.ai_chat_provider));
    let caption_provider = LlmProvider::parse(Some(&app.ai_caption_provider));
    let openai_cfg = openai_config_from_app(&app);
    let ollama_in_use =
        chat_provider == LlmProvider::Ollama || caption_provider == LlmProvider::Ollama;
    let openai_in_use =
        chat_provider == LlmProvider::OpenAi || caption_provider == LlmProvider::OpenAi;
    let embedding_selection = if native_binaries::llama_embedding_server_url().is_some() {
        native_binaries::resolve_llama_binary()
            .or_else(|| native_binaries::resolve_llama_embedding_binary())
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
    // All three probes carry their own 2s timeout; run them concurrently so
    // the endpoint's worst case stays one timeout instead of their sum. The
    // dashboard gives this call 2s in total.
    let (ollama, qdrant, ai_worker, openai) = tokio::join!(
        async {
            if ollama_in_use {
                probe_ollama(state, &base_url).await
            } else {
                json!({
                    "status": "disabled",
                    "available": false,
                    "base_url": base_url,
                    "error": "neither chat nor caption uses ollama",
                    "latency_ms": null,
                    "monitored_by": "Rust",
                })
            }
        },
        probe_qdrant(state, &qdrant_base_url),
        probe_ai_worker(state, &ai_worker_base_url),
        async {
            if openai_in_use {
                probe_openai(&openai_cfg).await
            } else {
                Value::Null
            }
        },
    );
    // The backend the chat actually talks to, whichever provider that is,
    // so the dashboard has one card that does not depend on the provider.
    let mut chat_backend = match chat_provider {
        LlmProvider::Ollama => ollama.clone(),
        LlmProvider::OpenAi => openai.clone(),
    };
    if let Some(object) = chat_backend.as_object_mut() {
        object.insert(
            "provider".to_string(),
            Value::String(chat_provider.as_str().to_string()),
        );
        object.insert(
            "model".to_string(),
            Value::String(match chat_provider {
                LlmProvider::Ollama => chat_model.clone(),
                LlmProvider::OpenAi => openai_cfg.chat_model.clone(),
            }),
        );
    }
    let benchmarks = state
        .startup_benchmarks
        .read()
        .ok()
        .map(|snapshot| json!(snapshot.clone()))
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
            "chat": {
                "provider": chat_provider.as_str(),
                "model": match chat_provider {
                    LlmProvider::Ollama => chat_model,
                    LlmProvider::OpenAi => openai_cfg.chat_model.clone(),
                },
                "base_url": match chat_provider {
                    LlmProvider::Ollama => base_url.clone(),
                    LlmProvider::OpenAi => openai_cfg.endpoint.base_url.clone(),
                },
            },
                "caption": {
                    "provider": caption_provider.as_str(),
                    "model": match caption_provider {
                        LlmProvider::Ollama => vision_model,
                        LlmProvider::OpenAi => openai_cfg.vision_model.clone(),
                    },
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
        "mcp": mcp_host_status().await,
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
