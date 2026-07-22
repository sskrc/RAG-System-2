use super::ollama_url;
use crate::api::ApiState;
use crate::common::config::Config;
use crate::common::embedding_native;
use crate::common::native_binaries;
use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{atomic::Ordering, Arc};
use std::time::{Duration, Instant};
use tokio::fs;
use tokio::process::Command;
use uuid::Uuid;

const DEFAULT_INTERNAL_AI_WORKER_URL: &str = "http://127.0.0.1:8000";
const DEFAULT_CHAT_MODEL: &str = "llama3.2:3b";
const DEFAULT_OLLAMA_BASE_URL: &str = "http://127.0.0.1:11434";
const DEFAULT_EMBEDDING_NATIVE_BASE_URL: &str = "http://127.0.0.1:8091";
const DEFAULT_EMBEDDING_NATIVE_MODEL: &str = "ggml-org/bge-m3-Q8_0-GGUF:Q8_0";
const DEFAULT_WHISPER_CPP_BIN: &str = "whisper-cli";
const LOCAL_WHISPER_CPP_BIN: &str = "/opt/rag-system/native/whisper.cpp/build/bin/whisper-cli";
const LEGACY_WHISPER_CPP_BIN: &str =
    "/opt/rag-system/native/whisper.cpp-runtime/build/bin/whisper-cli";
const LOCAL_WHISPER_CPP_MODEL: &str =
    "/opt/rag-system/native/whisper.cpp/models/ggml-large-v3-turbo.bin";
const DEFAULT_WHISPER_CPP_THREADS: usize = 4;
const DEFAULT_WHISPER_CPP_MAX_LEN: usize = 0;
const TRANSCRIPTION_SAMPLE_RATE: u32 = 16_000;

#[derive(Debug, Clone, Serialize)]
pub struct StartupBenchmarkItem {
    pub key: String,
    pub enabled: bool,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub binary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backend: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metric_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metric_value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StartupBenchmarksSnapshot {
    pub status: String,
    pub items: Vec<StartupBenchmarkItem>,
}

impl Default for StartupBenchmarksSnapshot {
    fn default() -> Self {
        Self {
            status: "pending".to_string(),
            items: Vec::new(),
        }
    }
}

#[derive(Clone)]
struct OllamaBenchmarkConfig {
    enabled: bool,
    base_url: String,
    model: String,
    detail: String,
}

#[derive(Clone)]
struct EmbeddingBenchmarkConfig {
    enabled: bool,
    provider: String,
    base_url: String,
    model: String,
    selection: Option<native_binaries::NativeBinarySelection>,
    detail: String,
}

#[derive(Clone)]
struct OcrBenchmarkConfig {
    enabled: bool,
    base_url: String,
    detail: String,
    sample_path: PathBuf,
}

#[derive(Clone)]
struct FaceBenchmarkConfig {
    enabled: bool,
    base_url: String,
    detail: String,
    sample_path: PathBuf,
}

#[derive(Clone)]
struct WhisperBenchmarkConfig {
    enabled: bool,
    bin: String,
    selection: Option<native_binaries::NativeBinarySelection>,
    model: Option<String>,
    threads: usize,
    max_len: usize,
    no_gpu: bool,
    backend_state_dir: Option<PathBuf>,
    detail: String,
    sample_path: PathBuf,
}

#[derive(Clone)]
struct ResolvedBenchmarks {
    snapshot: StartupBenchmarksSnapshot,
    ollama: OllamaBenchmarkConfig,
    embedding: EmbeddingBenchmarkConfig,
    ocr: OcrBenchmarkConfig,
    face: FaceBenchmarkConfig,
    whisper: WhisperBenchmarkConfig,
}

struct BenchmarkResult {
    duration_ms: u64,
    metric_label: Option<String>,
    metric_value: Option<f64>,
    detail: Option<String>,
}

fn benchmark_run_is_current(state: &Arc<ApiState>, run_id: u64) -> bool {
    state.startup_benchmarks_generation.load(Ordering::SeqCst) == run_id
}

fn publish_benchmark_snapshot(
    state: &Arc<ApiState>,
    run_id: u64,
    snapshot: &StartupBenchmarksSnapshot,
) -> bool {
    if !benchmark_run_is_current(state, run_id) {
        return false;
    }

    if let Ok(mut cache) = state.startup_benchmarks.write() {
        *cache = snapshot.clone();
    }
    true
}

fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn sample_path(relative: &str) -> PathBuf {
    workspace_root().join(relative)
}

fn env_optional_string(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn env_usize(name: &str, default: usize) -> usize {
    env_optional_string(name)
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(default)
}

fn prefer_existing_path(value: Option<String>, fallback: &str) -> Option<String> {
    if let Some(candidate) = value {
        if Path::new(&candidate).exists() {
            return Some(candidate);
        }
    }
    if Path::new(fallback).exists() {
        Some(fallback.to_string())
    } else {
        None
    }
}

fn resolve_ollama_config(config: Option<&Config>) -> OllamaBenchmarkConfig {
    let chat_model = config
        .and_then(|cfg| cfg.ollama_chat_model.as_deref())
        .unwrap_or("")
        .trim()
        .to_string();
    let chat_model = if chat_model.is_empty() {
        DEFAULT_CHAT_MODEL.to_string()
    } else {
        chat_model
    };
    let base_url = config
        .and_then(|cfg| cfg.ollama_base_url.as_deref())
        .unwrap_or("")
        .trim()
        .trim_end_matches('/')
        .to_string();
    let base_url = if base_url.is_empty() {
        DEFAULT_OLLAMA_BASE_URL.to_string()
    } else {
        base_url
    };
    OllamaBenchmarkConfig {
        enabled: !base_url.trim().is_empty() && !chat_model.trim().is_empty(),
        base_url: base_url.clone(),
        model: chat_model.clone(),
        detail: format!("model {} · prompt \"Hi\" · think=false", chat_model),
    }
}

fn resolve_embedding_config(config: Option<&Config>) -> EmbeddingBenchmarkConfig {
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

    let model = if embedding_provider == "native" {
        if Path::new("/opt/rag-system/native/llama.cpp/models/bge-m3-q8_0.gguf").exists() {
            "/opt/rag-system/native/llama.cpp/models/bge-m3-q8_0.gguf".to_string()
        } else {
            env_optional_string("AI_EMBEDDING_NATIVE_MODEL")
                .or_else(|| config.and_then(|cfg| cfg.ai_embedding_model.clone()))
                .unwrap_or_else(|| DEFAULT_EMBEDDING_NATIVE_MODEL.to_string())
        }
    } else {
        config
            .and_then(|cfg| cfg.ai_embedding_model.clone())
            .unwrap_or_else(|| "BAAI/bge-m3".to_string())
    };

    let base_url = if embedding_provider == "native" {
        env_optional_string("AI_EMBEDDING_NATIVE_BASE_URL")
            .unwrap_or_else(|| DEFAULT_EMBEDDING_NATIVE_BASE_URL.to_string())
    } else {
        resolve_ollama_config(config).base_url
    };
    let enabled = model.to_ascii_lowercase().contains("bge-m3");
    let selection = if embedding_provider == "native" {
        native_binaries::resolve_llama_binary()
    } else {
        None
    };
    EmbeddingBenchmarkConfig {
        enabled,
        provider: embedding_provider,
        base_url,
        model: model.clone(),
        selection,
        detail: format!(
            "provider {} · model {}",
            if enabled { "BGE-M3" } else { "other" },
            model
        ),
    }
}

fn resolve_ocr_config(state: &ApiState, config: Option<&Config>) -> OcrBenchmarkConfig {
    let internal_token_ok = state
        .internal_token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .is_some();
    let enabled = config
        .and_then(|cfg| cfg.yomitoku_ocr_enabled)
        .unwrap_or(true)
        && internal_token_ok;
    let detail = if internal_token_ok {
        "test/sample/OCR.jpeg".to_string()
    } else {
        "internal token is not configured".to_string()
    };
    OcrBenchmarkConfig {
        enabled,
        base_url: env_optional_string("INTERNAL_AI_WORKER_URL")
            .unwrap_or_else(|| DEFAULT_INTERNAL_AI_WORKER_URL.to_string()),
        detail,
        sample_path: sample_path("test/sample/OCR.jpeg"),
    }
}

fn resolve_face_config(state: &ApiState, config: Option<&Config>) -> FaceBenchmarkConfig {
    let internal_token_ok = state
        .internal_token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .is_some();
    let enabled = config
        .and_then(|cfg| cfg.photo_face_detection_enabled)
        .unwrap_or(true)
        && internal_token_ok;
    let detail = if internal_token_ok {
        "test/sample/photo-face/obama.jpg".to_string()
    } else {
        "internal token is not configured".to_string()
    };
    FaceBenchmarkConfig {
        enabled,
        base_url: env_optional_string("INTERNAL_AI_WORKER_URL")
            .unwrap_or_else(|| DEFAULT_INTERNAL_AI_WORKER_URL.to_string()),
        detail,
        sample_path: sample_path("test/sample/photo-face/obama.jpg"),
    }
}

fn resolve_whisper_config() -> WhisperBenchmarkConfig {
    let model = prefer_existing_path(
        env_optional_string("WHISPER_CPP_MODEL")
            .or_else(|| env_optional_string("AI_TRANSCRIPTION_MODEL_PATH")),
        LOCAL_WHISPER_CPP_MODEL,
    );
    let selection = native_binaries::resolve_whisper_binary();
    let bin = selection
        .as_ref()
        .map(|selected| selected.executable_path.display().to_string())
        .or_else(|| {
            env_optional_string("WHISPER_CPP_BIN").and_then(|candidate| {
                let path = PathBuf::from(candidate);
                if path.is_file() {
                    Some(path.display().to_string())
                } else {
                    None
                }
            })
        })
        .or_else(|| {
            if Path::new(LEGACY_WHISPER_CPP_BIN).exists() {
                Some(LEGACY_WHISPER_CPP_BIN.to_string())
            } else if Path::new(LOCAL_WHISPER_CPP_BIN).exists() {
                Some(LOCAL_WHISPER_CPP_BIN.to_string())
            } else {
                None
            }
        })
        .unwrap_or_else(|| DEFAULT_WHISPER_CPP_BIN.to_string());
    WhisperBenchmarkConfig {
        enabled: model.is_some(),
        bin,
        selection,
        model,
        threads: env_usize("WHISPER_CPP_THREADS", DEFAULT_WHISPER_CPP_THREADS),
        max_len: env_usize("WHISPER_CPP_MAX_LEN", DEFAULT_WHISPER_CPP_MAX_LEN),
        no_gpu: std::env::var("WHISPER_CPP_NO_GPU")
            .map(|value| value.trim().eq_ignore_ascii_case("true") || value.trim() == "1")
            .unwrap_or(false),
        backend_state_dir: {
            let primary = env_optional_string("WHISPER_CPP_BACKEND_STATE_DIR");
            if primary.is_some() {
                primary.map(PathBuf::from)
            } else {
                env_optional_string("GGML_BACKEND_STATE_DIR").map(PathBuf::from)
            }
        },
        detail: "test/sample/kOCOUvzLsw4.mp3 (first 30s)".to_string(),
        sample_path: sample_path("test/sample/kOCOUvzLsw4.mp3"),
    }
}

fn seed_snapshot(
    ollama: &OllamaBenchmarkConfig,
    embedding: &EmbeddingBenchmarkConfig,
    ocr: &OcrBenchmarkConfig,
    face: &FaceBenchmarkConfig,
    whisper: &WhisperBenchmarkConfig,
) -> StartupBenchmarksSnapshot {
    let mut items = Vec::with_capacity(5);
    items.push(StartupBenchmarkItem {
        key: "ollama".to_string(),
        enabled: ollama.enabled,
        status: if ollama.enabled {
            "pending".to_string()
        } else {
            "disabled".to_string()
        },
        binary: None,
        backend: None,
        duration_ms: None,
        metric_label: None,
        metric_value: None,
        detail: Some(ollama.detail.clone()),
        error: None,
    });
    items.push(StartupBenchmarkItem {
        key: "bge_m3".to_string(),
        enabled: embedding.enabled,
        status: if embedding.enabled {
            "pending".to_string()
        } else {
            "disabled".to_string()
        },
        binary: embedding
            .selection
            .as_ref()
            .map(|selection| selection.display_label()),
        backend: embedding
            .selection
            .as_ref()
            .map(|selection| selection.backend.clone()),
        duration_ms: None,
        metric_label: None,
        metric_value: None,
        detail: Some(embedding.detail.clone()),
        error: None,
    });
    items.push(StartupBenchmarkItem {
        key: "yomitoku".to_string(),
        enabled: ocr.enabled,
        status: if ocr.enabled {
            "pending".to_string()
        } else {
            "disabled".to_string()
        },
        binary: None,
        backend: None,
        duration_ms: None,
        metric_label: None,
        metric_value: None,
        detail: Some(ocr.detail.clone()),
        error: None,
    });
    items.push(StartupBenchmarkItem {
        key: "face_detection".to_string(),
        enabled: face.enabled,
        status: if face.enabled {
            "pending".to_string()
        } else {
            "disabled".to_string()
        },
        binary: None,
        backend: None,
        duration_ms: None,
        metric_label: None,
        metric_value: None,
        detail: Some(face.detail.clone()),
        error: None,
    });
    items.push(StartupBenchmarkItem {
        key: "whisper".to_string(),
        enabled: whisper.enabled,
        status: if whisper.enabled {
            "pending".to_string()
        } else {
            "disabled".to_string()
        },
        binary: whisper
            .selection
            .as_ref()
            .map(|selection| selection.display_label()),
        backend: whisper
            .selection
            .as_ref()
            .map(|selection| selection.backend.clone()),
        duration_ms: None,
        metric_label: None,
        metric_value: None,
        detail: Some(whisper.detail.clone()),
        error: None,
    });

    StartupBenchmarksSnapshot {
        status: "running".to_string(),
        items,
    }
}

fn update_item<F>(snapshot: &mut StartupBenchmarksSnapshot, key: &str, update: F)
where
    F: FnOnce(&mut StartupBenchmarkItem),
{
    if let Some(item) = snapshot.items.iter_mut().find(|item| item.key == key) {
        update(item);
    }
}

fn result_from_duration(duration_ms: u64, detail: Option<String>) -> BenchmarkResult {
    BenchmarkResult {
        duration_ms,
        metric_label: None,
        metric_value: None,
        detail,
    }
}

fn result_with_metric(
    duration_ms: u64,
    metric_label: &str,
    metric_value: Option<f64>,
    detail: Option<String>,
) -> BenchmarkResult {
    BenchmarkResult {
        duration_ms,
        metric_label: Some(metric_label.to_string()),
        metric_value,
        detail,
    }
}

fn error_text_from_response(status: reqwest::StatusCode, body: &Value) -> String {
    let detail = body
        .get("error")
        .or_else(|| body.get("detail"))
        .and_then(Value::as_str)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            body.as_str()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
        })
        .unwrap_or_else(|| body.to_string());
    if detail.is_empty() {
        format!("HTTP {}", status)
    } else {
        format!("HTTP {}: {}", status, detail)
    }
}

async fn run_ollama_benchmark(
    client: &reqwest::Client,
    config: &OllamaBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    let payload = json!({
        "model": config.model,
        "messages": [
            {"role": "user", "content": "Hi"}
        ],
        "stream": false,
        "think": false
    });
    let started = Instant::now();
    let response = client
        .post(ollama_url(&config.base_url, "/api/chat"))
        .timeout(Duration::from_secs(120))
        .json(&payload)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let status = response.status();
    let body_text = response.text().await.map_err(|error| error.to_string())?;
    let body = serde_json::from_str::<Value>(&body_text).unwrap_or_else(|_| {
        json!({
            "raw": body_text,
        })
    });
    if !status.is_success() {
        return Err(error_text_from_response(status, &body));
    }

    let eval_count = body
        .get("eval_count")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let eval_duration_ns = body
        .get("eval_duration")
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let throughput = if eval_count > 0.0 && eval_duration_ns > 0.0 {
        Some(eval_count / (eval_duration_ns / 1_000_000_000.0))
    } else {
        None
    };
    Ok(result_with_metric(
        duration_ms,
        "tokens/sec",
        throughput,
        Some(format!("{} tokens", eval_count.round() as u64)),
    ))
}

async fn run_embedding_benchmark(
    client: &reqwest::Client,
    config: &EmbeddingBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    let unique_sentence = format!("BGE-M3 startup benchmark sentence {}", Uuid::new_v4());
    let started = Instant::now();
    if config.provider == "native" {
        let texts = vec![unique_sentence.clone()];
        embedding_native::embed_texts(client, &config.base_url, &config.model, &texts).await?;
    } else {
        let payload = json!({
            "model": config.model,
            "input": unique_sentence,
            "truncate": true
        });
        let response = client
            .post(ollama_url(&config.base_url, "/api/embed"))
            .timeout(Duration::from_secs(120))
            .json(&payload)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        let status = response.status();
        let body_text = response.text().await.map_err(|error| error.to_string())?;
        let body = serde_json::from_str::<Value>(&body_text).unwrap_or_else(|_| {
            json!({
                "raw": body_text,
            })
        });
        if !status.is_success() {
            return Err(error_text_from_response(status, &body));
        }
        let embeddings = body
            .get("embeddings")
            .and_then(Value::as_array)
            .map(|items| items.len())
            .unwrap_or(0);
        if embeddings == 0 {
            return Err("embedding response did not include embeddings".to_string());
        }
    }
    let duration_ms = started.elapsed().as_millis() as u64;
    Ok(result_from_duration(
        duration_ms,
        Some(format!("unique sentence {}", unique_sentence)),
    ))
}

async fn run_ocr_benchmark(
    state: &ApiState,
    config: &OcrBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    let image_bytes = fs::read(&config.sample_path)
        .await
        .map_err(|error| format!("failed to read {}: {}", config.sample_path.display(), error))?;
    let payload = json!({
        "image_b64": base64::engine::general_purpose::STANDARD.encode(image_bytes),
        "filename": "OCR.jpeg",
        "mime": "image/jpeg"
    });
    let endpoint = format!(
        "{}/api/ai/ocr",
        config.base_url.trim().trim_end_matches('/')
    );
    let token = state
        .internal_token
        .as_deref()
        .unwrap_or_default()
        .to_string();

    // Warm up the OCR worker once so model download / lazy initialization does not
    // contaminate the measured benchmark.
    let warmup_response = state
        .ai_client
        .post(&endpoint)
        .timeout(Duration::from_secs(120))
        .header("X-Internal-Token", token.clone())
        .json(&payload)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let warmup_status = warmup_response.status();
    let warmup_body_text = warmup_response
        .text()
        .await
        .map_err(|error| error.to_string())?;
    let warmup_body = serde_json::from_str::<Value>(&warmup_body_text).unwrap_or_else(|_| {
        json!({
            "raw": warmup_body_text,
        })
    });
    if !warmup_status.is_success() {
        return Err(error_text_from_response(warmup_status, &warmup_body));
    }

    let started = Instant::now();
    let response = state
        .ai_client
        .post(&endpoint)
        .timeout(Duration::from_secs(120))
        .header("X-Internal-Token", token)
        .json(&payload)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let status = response.status();
    let body_text = response.text().await.map_err(|error| error.to_string())?;
    let body = serde_json::from_str::<Value>(&body_text).unwrap_or_else(|_| {
        json!({
            "raw": body_text,
        })
    });
    if !status.is_success() {
        return Err(error_text_from_response(status, &body));
    }
    Ok(result_from_duration(
        duration_ms,
        Some("test/sample/OCR.jpeg (2nd request)".to_string()),
    ))
}

async fn run_face_benchmark(
    state: &ApiState,
    config: &FaceBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    let image_bytes = fs::read(&config.sample_path)
        .await
        .map_err(|error| format!("failed to read {}: {}", config.sample_path.display(), error))?;
    let payload = json!({
        "image_b64": base64::engine::general_purpose::STANDARD.encode(image_bytes),
        "frame_ms": 0,
        "include_embedding": false,
        "include_faces": true,
        "include_perceptual_hash": false
    });
    let endpoint = format!(
        "{}/api/ai/photo/analyze",
        config.base_url.trim().trim_end_matches('/')
    );
    let token = state
        .internal_token
        .as_deref()
        .unwrap_or_default()
        .to_string();

    // Warm up the face worker once so model download / lazy initialization does not
    // contaminate the measured benchmark.
    let warmup_response = state
        .ai_client
        .post(&endpoint)
        .timeout(Duration::from_secs(120))
        .header("X-Internal-Token", token.clone())
        .json(&payload)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let warmup_status = warmup_response.status();
    let warmup_body_text = warmup_response
        .text()
        .await
        .map_err(|error| error.to_string())?;
    let warmup_body = serde_json::from_str::<Value>(&warmup_body_text).unwrap_or_else(|_| {
        json!({
            "raw": warmup_body_text,
        })
    });
    if !warmup_status.is_success() {
        return Err(error_text_from_response(warmup_status, &warmup_body));
    }

    let started = Instant::now();
    let response = state
        .ai_client
        .post(&endpoint)
        .timeout(Duration::from_secs(120))
        .header("X-Internal-Token", token)
        .json(&payload)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let status = response.status();
    let body_text = response.text().await.map_err(|error| error.to_string())?;
    let body = serde_json::from_str::<Value>(&body_text).unwrap_or_else(|_| {
        json!({
            "raw": body_text,
        })
    });
    if !status.is_success() {
        return Err(error_text_from_response(status, &body));
    }
    Ok(result_from_duration(
        duration_ms,
        Some("test/sample/photo-face/obama.jpg (2nd request)".to_string()),
    ))
}

async fn run_whisper_benchmark(config: &WhisperBenchmarkConfig) -> Result<BenchmarkResult, String> {
    let model = config
        .model
        .clone()
        .ok_or_else(|| "whisper.cpp model is not configured".to_string())?;
    if !Path::new(&model).exists() {
        return Err(format!("whisper.cpp model not found: {model}"));
    }
    if !config.sample_path.exists() {
        return Err(format!(
            "whisper sample not found: {}",
            config.sample_path.display()
        ));
    }

    let workspace = std::env::temp_dir().join(format!("rag-startup-whisper-{}", Uuid::new_v4()));
    fs::create_dir_all(&workspace)
        .await
        .map_err(|error| format!("failed to create temp directory: {error}"))?;
    let wav_path = workspace.join("input.wav");
    let json_prefix = workspace.join("transcript");
    let sample_path = config.sample_path.to_string_lossy().to_string();
    let wav_path_str = wav_path.to_string_lossy().to_string();
    let json_prefix_str = json_prefix.to_string_lossy().to_string();
    let max_len = config.max_len.to_string();
    let threads = config.threads.to_string();
    let sample_rate = TRANSCRIPTION_SAMPLE_RATE.to_string();
    let ffmpeg_args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-nostdin".to_string(),
        "-i".to_string(),
        sample_path.clone(),
        "-t".to_string(),
        "30".to_string(),
        "-ar".to_string(),
        sample_rate.clone(),
        "-ac".to_string(),
        "1".to_string(),
        "-c:a".to_string(),
        "pcm_s16le".to_string(),
        "-y".to_string(),
        wav_path_str.clone(),
    ];
    let whisper_args = vec![
        "-m".to_string(),
        model.clone(),
        "-f".to_string(),
        wav_path_str.clone(),
        "-l".to_string(),
        "auto".to_string(),
        "-ojf".to_string(),
        "-of".to_string(),
        json_prefix_str.clone(),
        "-ml".to_string(),
        max_len.clone(),
        "-t".to_string(),
        threads.clone(),
    ];

    let ffmpeg_output = {
        let mut command = Command::new("ffmpeg");
        command
            .args(&ffmpeg_args)
            .output()
            .await
            .map_err(|error| format!("ffmpeg execution failed: {error}"))?
    };
    if !ffmpeg_output.status.success() {
        let stderr = String::from_utf8_lossy(&ffmpeg_output.stderr)
            .trim()
            .to_string();
        let _ = fs::remove_dir_all(&workspace).await;
        return Err(if stderr.is_empty() {
            "ffmpeg did not produce a normalized wav".to_string()
        } else {
            format!("ffmpeg failed: {stderr}")
        });
    }

    // Measure whisper transcription time itself, not the WAV normalization step.
    let started = Instant::now();
    let mut command = Command::new(&config.bin);
    command.args(&whisper_args);
    if let Some(state_dir) = config.backend_state_dir.as_ref() {
        command.env("GGML_BACKEND_STATE_DIR", state_dir);
    }
    if config.no_gpu {
        command.arg("-ng");
    }
    let output = command
        .output()
        .await
        .map_err(|error| format!("whisper execution failed: {error}"))?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let _ = fs::remove_dir_all(&workspace).await;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "whisper.cpp did not complete successfully".to_string()
        } else {
            format!("whisper.cpp failed: {stderr}")
        });
    }

    Ok(result_from_duration(
        duration_ms,
        Some("test/sample/kOCOUvzLsw4.mp3 (first 30s)".to_string()),
    ))
}

fn set_item_running(snapshot: &mut StartupBenchmarksSnapshot, key: &str) {
    update_item(snapshot, key, |item| {
        item.status = "running".to_string();
        item.error = None;
    });
}

fn set_item_success(snapshot: &mut StartupBenchmarksSnapshot, key: &str, result: BenchmarkResult) {
    update_item(snapshot, key, |item| {
        item.status = "operational".to_string();
        item.duration_ms = Some(result.duration_ms);
        item.metric_label = result.metric_label;
        item.metric_value = result.metric_value;
        if item.detail.is_none() {
            item.detail = result.detail;
        }
        item.error = None;
    });
}

fn set_item_error(snapshot: &mut StartupBenchmarksSnapshot, key: &str, error: String) {
    update_item(snapshot, key, |item| {
        if item.enabled {
            item.status = "error".to_string();
        } else {
            item.status = "disabled".to_string();
        }
        item.error = Some(error);
    });
}

fn build_resolved_benchmarks(state: &ApiState, config: Option<&Config>) -> ResolvedBenchmarks {
    let ollama = resolve_ollama_config(config);
    let embedding = resolve_embedding_config(config);
    let ocr = resolve_ocr_config(state, config);
    let face = resolve_face_config(state, config);
    let whisper = resolve_whisper_config();
    let snapshot = seed_snapshot(&ollama, &embedding, &ocr, &face, &whisper);
    ResolvedBenchmarks {
        snapshot,
        ollama,
        embedding,
        ocr,
        face,
        whisper,
    }
}

pub(crate) fn spawn_startup_benchmarks(state: Arc<ApiState>) {
    let config = state.config_store.load().ok().flatten();
    let resolved = build_resolved_benchmarks(&state, config.as_ref());
    let run_id = state
        .startup_benchmarks_generation
        .fetch_add(1, Ordering::SeqCst)
        + 1;
    let _ = publish_benchmark_snapshot(&state, run_id, &resolved.snapshot);

    tokio::spawn(async move {
        let mut snapshot = resolved.snapshot.clone();

        if resolved.ollama.enabled {
            if !benchmark_run_is_current(&state, run_id) {
                return;
            }
            set_item_running(&mut snapshot, "ollama");
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
            match run_ollama_benchmark(&state.ai_client, &resolved.ollama).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, "ollama", result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, "ollama", error);
                }
            }
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
        }

        if resolved.embedding.enabled {
            if !benchmark_run_is_current(&state, run_id) {
                return;
            }
            set_item_running(&mut snapshot, "bge_m3");
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
            match run_embedding_benchmark(&state.ai_client, &resolved.embedding).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, "bge_m3", result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, "bge_m3", error);
                }
            }
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
        }

        if resolved.ocr.enabled {
            if !benchmark_run_is_current(&state, run_id) {
                return;
            }
            set_item_running(&mut snapshot, "yomitoku");
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
            match run_ocr_benchmark(&state, &resolved.ocr).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, "yomitoku", result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, "yomitoku", error);
                }
            }
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
        }

        if resolved.face.enabled {
            if !benchmark_run_is_current(&state, run_id) {
                return;
            }
            set_item_running(&mut snapshot, "face_detection");
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
            match run_face_benchmark(&state, &resolved.face).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, "face_detection", result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, "face_detection", error);
                }
            }
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
        }

        if resolved.whisper.enabled {
            if !benchmark_run_is_current(&state, run_id) {
                return;
            }
            set_item_running(&mut snapshot, "whisper");
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
            match run_whisper_benchmark(&resolved.whisper).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, "whisper", result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, "whisper", error);
                }
            }
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
        }

        if !benchmark_run_is_current(&state, run_id) {
            return;
        }
        snapshot.status = "complete".to_string();
        let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
    });
}
