use super::*;
use std::time::{Duration, Instant};

const DEFAULT_INTERNAL_AI_WORKER_URL: &str = "http://127.0.0.1:8000";
const DEFAULT_QDRANT_URL: &str = "http://127.0.0.1:6333";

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
            "error": "INTERNAL_AI_WORKER_URL is empty",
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
        .internal_token
        .as_deref()
        .filter(|value| !value.trim().is_empty())
    {
        request = request.header("X-Internal-Token", token);
    } else {
        return json!({
            "status": "disabled",
            "available": false,
            "base_url": base_url,
            "error": "FS_INTERNAL_API_TOKEN is not configured",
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
    let embedding_provider = std::env::var("AI_EMBEDDING_PROVIDER")
        .ok()
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            if std::env::var("AI_EMBEDDING_NATIVE_BASE_URL")
                .ok()
                .map(|value| !value.trim().is_empty())
                .unwrap_or(false)
            {
                "native".to_string()
            } else {
                "ollama".to_string()
            }
        });
    let embedding_provider = if embedding_provider == "ollama" {
        "ollama".to_string()
    } else {
        "native".to_string()
    };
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
    let base_url = config
        .as_ref()
        .map(|cfg| {
            cfg.ollama_base_url
                .as_deref()
                .unwrap_or("")
                .trim()
                .trim_end_matches('/')
                .to_string()
        })
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_OLLAMA_BASE_URL.to_string());
    let native_backend = if embedding_provider == "native" {
        crate::common::backend_runtime::selected_backend_label_from_env(
            "AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR",
            Some("GGML_BACKEND_STATE_DIR"),
        )
        .unwrap_or_else(|| "unknown".to_string())
    } else {
        "remote".to_string()
    };
    let ollama = probe_ollama(state, &base_url).await;
    let qdrant_base_url = std::env::var("QDRANT_URL")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_QDRANT_URL.to_string());
    let qdrant = probe_qdrant(state, &qdrant_base_url).await;
    let ai_worker_base_url = std::env::var("INTERNAL_AI_WORKER_URL")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_INTERNAL_AI_WORKER_URL.to_string());
    let ai_worker = probe_ai_worker(state, &ai_worker_base_url).await;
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
            "chat": {"provider": "ollama", "model": chat_model},
            "caption": {"provider": "ollama", "model": vision_model},
            "embedding": {
                "provider": embedding_provider.clone(),
                "device": native_backend.clone(),
                "model": if embedding_provider == "native" {
                    if std::path::Path::new("/opt/rag-system/native/llama.cpp/models/bge-m3-q8_0.gguf").exists() {
                        "/opt/rag-system/native/llama.cpp/models/bge-m3-q8_0.gguf".to_string()
                    } else {
                        std::env::var("AI_EMBEDDING_NATIVE_MODEL")
                            .ok()
                            .filter(|value| !value.trim().is_empty())
                            .or_else(|| config.as_ref().and_then(|cfg| cfg.ai_embedding_model.clone()))
                            .unwrap_or_else(|| "ggml-org/bge-m3-Q8_0-GGUF:Q8_0".to_string())
                    }
                } else {
                    config.as_ref().and_then(|cfg| cfg.ai_embedding_model.clone()).unwrap_or_else(|| "BAAI/bge-m3".to_string())
                },
                "base_url": if embedding_provider == "native" {
                    std::env::var("AI_EMBEDDING_NATIVE_BASE_URL")
                        .ok()
                        .filter(|value| !value.trim().is_empty())
                        .unwrap_or_else(|| "http://127.0.0.1:8091".to_string())
                } else {
                    base_url.clone()
                }
            },
            "ocr": {"provider": "disabled", "model": "none"},
            "transcription": {"provider": "disabled", "model": "none"},
        },
        "mcp": mcp_host_status().await,
        "photo": {"status": if state.config_store.load().ok().flatten().and_then(|cfg| cfg.photo_explorer_enabled).unwrap_or(true) { "enabled" } else { "disabled" }},
        "ollama": ollama,
        "resource_policy": {
            "runtime": if embedding_provider == "native" { "native" } else { "ollama" },
            "backend": native_backend.clone(),
            "preferred_backends": ["cuda-modern", "cuda-legacy", "hip", "vulkan", "cpu"],
            "note": if embedding_provider == "native" {
                "Rust backend uses native embeddings for RAG indexing and search while probing Ollama health directly."
            } else {
                "Rust backend keeps chat fixed to Ollama and probes Ollama health directly."
            }
        },
    })
}
