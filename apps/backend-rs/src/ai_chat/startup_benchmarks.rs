use super::{ensure_ollama_model_available, ollama_url};
use crate::api::ApiState;
use crate::common::backend_runtime;
use crate::common::config::Config;
use crate::common::embedding_native;
use crate::common::image_upscale::default_image_upscale_model_id;
use crate::common::native_binaries;
use crate::workers::image_upscale_worker::benchmark_image_upscale;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{atomic::Ordering, Arc};
use std::time::{Duration, Instant};
use tokio::fs;
use tokio::process::Command;
use tokio::time::sleep;
use uuid::Uuid;

const DEFAULT_AI_WORKER_READY_TIMEOUT_SECONDS: u64 = 900;
const DEFAULT_AI_WORKER_READY_POLL_SECONDS: u64 = 5;
const DEFAULT_EMBEDDING_NATIVE_MODEL: &str = "ggml-org/bge-m3-Q8_0-GGUF:Q8_0";
const DEFAULT_EMBEDDING_NATIVE_THREADS: usize = 4;
const DEFAULT_EMBEDDING_NATIVE_CONTEXT: usize = 8192;
const DEFAULT_EMBEDDING_NATIVE_BATCH: usize = 8192;
const DEFAULT_EMBEDDING_NATIVE_UBATCH: usize = 8192;
const DEFAULT_EMBEDDING_NATIVE_GPU_LAYERS: usize = 999;
const DEFAULT_WHISPER_CPP_BIN: &str = "whisper-cli";
const DEFAULT_WHISPER_CPP_THREADS: usize = 4;
const DEFAULT_WHISPER_CPP_MAX_LEN: usize = 0;
const TRANSCRIPTION_SAMPLE_RATE: u32 = 16_000;
const RAG_EMBEDDING_BENCHMARK_KEY: &str = "rag_embedding";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartupBenchmarkItem {
    pub key: String,
    /// Display name when the key is not one the dashboard knows: the LLM
    /// items are one per model row, so the row names itself here rather
    /// than the frontend keeping a table of ids.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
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

/// One LLM benchmark: one Ollama model row. Every row gets its own item,
/// because rows are separate backends now — a second box is exactly the
/// thing an admin adds to make indexing faster, and the dashboard has to
/// say whether it is any faster (llm-rows-in-benchmarks-2026-09-21.md).
///
/// `openai` rows are deliberately absent: an OpenAI-compatible server is
/// monitored (`api/service_health.rs`) but not benchmarked — a hosted API
/// would be billed for it, and its timings say more about the network than
/// about this machine.
#[derive(Clone)]
struct LlmBenchmarkConfig {
    /// `llm:<row id>`; the row id is stable, so a persisted result still
    /// matches its row after a restart.
    key: String,
    /// `<model> @ <group>`, or the row's own label when it has one.
    label: String,
    enabled: bool,
    base_url: String,
    model: String,
    detail: String,
}

/// The item every dashboard shows when no row can be benchmarked, so the
/// empty slot explains itself instead of just being missing.
const LLM_PLACEHOLDER_KEY: &str = "llm";

#[derive(Clone)]
struct EmbeddingBenchmarkConfig {
    enabled: bool,
    model: String,
    selections: Vec<native_binaries::NativeBinarySelection>,
    backend_state_dir: Option<PathBuf>,
    threads: usize,
    context: usize,
    batch: usize,
    ubatch: usize,
    gpu_layers: usize,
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

/// The photo search's text → image encoder on the `clip` worker.
#[derive(Clone)]
struct PhotoEmbeddingBenchmarkConfig {
    enabled: bool,
    base_url: String,
    /// The configured model: part of the seed, so a model change reruns it.
    detail: String,
}

const PHOTO_EMBEDDING_BENCHMARK_KEY: &str = "photo_embedding";

/// Typical queries, encoded as one batch — what a search and the chat's
/// photo tool send, one to a handful at a time.
const PHOTO_EMBEDDING_BENCHMARK_QUERIES: [&str; 8] = [
    "海辺の夕焼け",
    "電車",
    "赤い橋",
    "集合写真",
    "夜景",
    "お城",
    "sunset over the sea",
    "circuit board",
];

#[derive(Clone)]
struct ImageUpscaleBenchmarkConfig {
    enabled: bool,
    model_id: String,
    detail: String,
    sample_path: PathBuf,
}

#[derive(Clone)]
struct WhisperBenchmarkCandidate {
    bin: String,
    selection: Option<native_binaries::NativeBinarySelection>,
}

impl WhisperBenchmarkCandidate {
    fn display_label(&self) -> String {
        self.selection
            .as_ref()
            .map(|selection| selection.display_label())
            .unwrap_or_else(|| self.bin.clone())
    }
}

#[derive(Clone)]
struct WhisperBenchmarkConfig {
    enabled: bool,
    candidates: Vec<WhisperBenchmarkCandidate>,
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
    llms: Vec<LlmBenchmarkConfig>,
    embedding: EmbeddingBenchmarkConfig,
    ocr: OcrBenchmarkConfig,
    face: FaceBenchmarkConfig,
    photo_embedding: PhotoEmbeddingBenchmarkConfig,
    image_upscale: ImageUpscaleBenchmarkConfig,
    whisper: WhisperBenchmarkConfig,
}

struct BenchmarkResult {
    duration_ms: u64,
    metric_label: Option<String>,
    metric_value: Option<f64>,
    detail: Option<String>,
    /// Device the benchmark run actually used, when it could be detected.
    backend: Option<String>,
    /// Binary the benchmark run actually used, when it differs from the seed.
    binary: Option<String>,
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

use crate::common::env::{env_optional_string, env_usize};

fn prefer_existing_path(value: Option<String>, fallback: PathBuf) -> Option<String> {
    if let Some(candidate) = value {
        if Path::new(&candidate).exists() {
            return Some(candidate);
        }
    }
    if fallback.exists() {
        Some(fallback.display().to_string())
    } else {
        None
    }
}

/// One benchmark per Ollama model row, the chat default first so the model
/// people actually talk to is measured before the rest of the table
/// (llm-model-rows-2026-09-20.md). `openai` rows are skipped.
fn resolve_llm_configs(app: &crate::common::app_config::AppConfig) -> Vec<LlmBenchmarkConfig> {
    use crate::common::config::{llm_models, resolve_ai_endpoints, LlmProvider};
    let models = llm_models(&resolve_ai_endpoints(Some(&app.ai_endpoints)));
    let mut rows: Vec<&crate::common::config::LlmModel> = models
        .iter()
        .filter(|row| row.provider == LlmProvider::Ollama)
        .collect();
    // Stable sort: the chat default moves to the front, the table order
    // holds for everything else.
    rows.sort_by_key(|row| !row.chat_default);
    rows.into_iter()
        .map(|row| {
            let label = if row.label.trim().is_empty() {
                format!("{} @ {}", row.model, row.group)
            } else {
                row.label.trim().to_string()
            };
            LlmBenchmarkConfig {
                key: format!("llm:{}", row.id),
                label,
                enabled: !row.url.trim().is_empty() && !row.model.trim().is_empty(),
                base_url: row.url.trim_end_matches('/').to_string(),
                model: row.model.clone(),
                detail: format!("{} · prompt \"Hi\" · think=false", row.url),
            }
        })
        .collect()
}

/// Why the LLM slot is empty, for the placeholder item.
fn llm_placeholder_detail(app: &crate::common::app_config::AppConfig) -> String {
    use crate::common::config::{llm_models, resolve_ai_endpoints, LlmProvider};
    let models = llm_models(&resolve_ai_endpoints(Some(&app.ai_endpoints)));
    if models
        .iter()
        .any(|row| row.provider == LlmProvider::OpenAi)
    {
        "OpenAI-compatible rows are monitored but not benchmarked".to_string()
    } else {
        "no chat model row is configured".to_string()
    }
}

fn resolve_embedding_config(config: Option<&Config>) -> EmbeddingBenchmarkConfig {
    let model = {
        let local_model = native_binaries::llama_model_path();
        if local_model.exists() {
            local_model.display().to_string()
        } else {
            env_optional_string("AI_EMBEDDING_NATIVE_MODEL")
                .or_else(|| config.and_then(|cfg| cfg.ai_embedding_model.clone()))
                .unwrap_or_else(|| DEFAULT_EMBEDDING_NATIVE_MODEL.to_string())
        }
    };

    let via_server = native_binaries::llama_embedding_server_url().is_some();
    let selections = if via_server {
        // Embedding is served by llama-server (via llama-native-launcher);
        // resolve it only to display the binary that backs the server.
        let mut selections = native_binaries::resolve_llama_candidates();
        if selections.is_empty() {
            selections = native_binaries::resolve_llama_embedding_candidates();
        }
        selections
    } else {
        native_binaries::resolve_llama_embedding_candidates()
    };
    let enabled = (via_server || !selections.is_empty())
        && config
            .and_then(|cfg| cfg.ai_processing_enabled)
            .unwrap_or(true);
    EmbeddingBenchmarkConfig {
        enabled,
        model: model.clone(),
        selections,
        backend_state_dir: {
            let primary = env_optional_string("AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR");
            if primary.is_some() {
                primary.map(PathBuf::from)
            } else {
                env_optional_string("GGML_BACKEND_STATE_DIR").map(PathBuf::from)
            }
        },
        threads: env_usize(
            "AI_EMBEDDING_NATIVE_THREADS",
            DEFAULT_EMBEDDING_NATIVE_THREADS,
        ),
        context: env_usize(
            "AI_EMBEDDING_NATIVE_CONTEXT",
            DEFAULT_EMBEDDING_NATIVE_CONTEXT,
        ),
        batch: env_usize("AI_EMBEDDING_NATIVE_BATCH", DEFAULT_EMBEDDING_NATIVE_BATCH),
        ubatch: env_usize(
            "AI_EMBEDDING_NATIVE_UBATCH",
            DEFAULT_EMBEDDING_NATIVE_UBATCH,
        ),
        gpu_layers: env_usize(
            "AI_EMBEDDING_NATIVE_GPU_LAYERS",
            DEFAULT_EMBEDDING_NATIVE_GPU_LAYERS,
        ),
        detail: format!(
            "RAG-AI embedding · model {} · local llama.cpp{}",
            model,
            if native_binaries::llama_embedding_server_url().is_some() {
                " server"
            } else {
                ""
            }
        ),
    }
}

/// Where `service` runs: the endpoint table as the rest of the backend reads
/// it (the settings DB over the environment). OCR and face read the
/// environment alone, so a row changed in the settings screen was not the
/// one benchmarked (PA-135).
fn ai_worker_url(state: &ApiState, service: &str) -> String {
    let app = crate::api::config::resolve_app_config(state);
    crate::common::config::resolve_ai_endpoints(Some(&app.ai_endpoints))
        .into_iter()
        .find(|endpoint| endpoint.service == service)
        .map(|endpoint| endpoint.url)
        .or_else(|| crate::common::config::default_service_url(service))
        .unwrap_or_default()
}

fn resolve_ocr_config(state: &ApiState, config: Option<&Config>) -> OcrBenchmarkConfig {
    // The AI workers check FS_AI_INTERNAL_API_TOKEN (falling back to the
    // shared token only when it is unset). Sending the backend's own token
    // got a 403 on every deployment where the two differ, and the readiness
    // wait then polled it for 15 minutes per item.
    let internal_token_ok = state
        .ai_internal_token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .is_some();
    let enabled = config
        .and_then(|cfg| cfg.yomitoku_ocr_enabled)
        .unwrap_or(true)
        && internal_token_ok;
    let detail = if internal_token_ok {
        "benchmarks/OCR.jpg".to_string()
    } else {
        "internal token is not configured".to_string()
    };
    OcrBenchmarkConfig {
        enabled,
        base_url: ai_worker_url(state, "yomitoku"),
        detail,
        sample_path: sample_path("benchmarks/OCR.jpg"),
    }
}

fn resolve_face_config(state: &ApiState, config: Option<&Config>) -> FaceBenchmarkConfig {
    // The AI workers check FS_AI_INTERNAL_API_TOKEN (falling back to the
    // shared token only when it is unset). Sending the backend's own token
    // got a 403 on every deployment where the two differ, and the readiness
    // wait then polled it for 15 minutes per item.
    let internal_token_ok = state
        .ai_internal_token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .is_some();
    let enabled = config
        .and_then(|cfg| cfg.photo_face_detection_enabled)
        .unwrap_or(true)
        && internal_token_ok;
    let detail = if internal_token_ok {
        "benchmarks/Face.jpg".to_string()
    } else {
        "internal token is not configured".to_string()
    };
    FaceBenchmarkConfig {
        enabled,
        base_url: ai_worker_url(state, "face"),
        detail,
        sample_path: sample_path("benchmarks/Face.jpg"),
    }
}

fn resolve_photo_embedding_config(state: &ApiState) -> PhotoEmbeddingBenchmarkConfig {
    let internal_token_ok = state
        .ai_internal_token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .is_some();
    let app = crate::api::config::resolve_app_config(state);
    let wanted = app.photo_semantic_search_enabled || app.photo_similarity_detection_enabled;
    let base_url = ai_worker_url(state, "clip");
    let detail = if !internal_token_ok {
        "internal token is not configured".to_string()
    } else {
        format!("model {}", crate::common::photo_embedding::model_id())
    };
    PhotoEmbeddingBenchmarkConfig {
        enabled: wanted && internal_token_ok && !base_url.trim().is_empty(),
        base_url,
        detail,
    }
}

fn resolve_image_upscale_config(config: Option<&Config>) -> ImageUpscaleBenchmarkConfig {
    let sample_path = sample_path("benchmarks/upscale.jpg");
    let enabled = config
        .and_then(|cfg| cfg.image_upscale_enabled)
        .unwrap_or(true)
        && sample_path.exists();
    let model_id = default_image_upscale_model_id().to_string();
    ImageUpscaleBenchmarkConfig {
        enabled,
        model_id: model_id.clone(),
        detail: format!("benchmarks/upscale.jpg · model {}", model_id),
        sample_path,
    }
}

fn resolve_whisper_config() -> WhisperBenchmarkConfig {
    let model = prefer_existing_path(
        env_optional_string("WHISPER_CPP_MODEL")
            .or_else(|| env_optional_string("AI_TRANSCRIPTION_MODEL_PATH")),
        native_binaries::whisper_model_path(),
    );

    // Fallback chain: probe-verified prebuilt bundles first
    // (CUDA/HIP -> Vulkan -> CPU), then explicitly configured or locally
    // built binaries.
    let mut candidates: Vec<WhisperBenchmarkCandidate> =
        native_binaries::resolve_whisper_candidates()
            .into_iter()
            .map(|selection| WhisperBenchmarkCandidate {
                bin: selection.executable_path.display().to_string(),
                selection: Some(selection),
            })
            .collect();
    let mut push_bin = |bin: String| {
        if !candidates.iter().any(|candidate| candidate.bin == bin) {
            candidates.push(WhisperBenchmarkCandidate {
                bin,
                selection: None,
            });
        }
    };
    if let Some(candidate) = env_optional_string("WHISPER_CPP_BIN") {
        let path = PathBuf::from(&candidate);
        if path.is_file() {
            push_bin(path.display().to_string());
        }
    }
    let legacy_bin = native_binaries::whisper_legacy_binary_path();
    if legacy_bin.exists() {
        push_bin(legacy_bin.display().to_string());
    }
    let local_bin = native_binaries::whisper_local_binary_path();
    if local_bin.exists() {
        push_bin(local_bin.display().to_string());
    }
    if candidates.is_empty() {
        candidates.push(WhisperBenchmarkCandidate {
            bin: DEFAULT_WHISPER_CPP_BIN.to_string(),
            selection: None,
        });
    }

    WhisperBenchmarkConfig {
        enabled: model.is_some(),
        candidates,
        model,
        threads: env_usize("WHISPER_CPP_THREADS", DEFAULT_WHISPER_CPP_THREADS),
        max_len: env_usize("WHISPER_CPP_MAX_LEN", DEFAULT_WHISPER_CPP_MAX_LEN),
        no_gpu: crate::common::env::env_opt_in("WHISPER_CPP_NO_GPU", false),
        backend_state_dir: {
            let primary = env_optional_string("WHISPER_CPP_BACKEND_STATE_DIR");
            if primary.is_some() {
                primary.map(PathBuf::from)
            } else {
                env_optional_string("GGML_BACKEND_STATE_DIR").map(PathBuf::from)
            }
        },
        detail: "benchmarks/transcript.mp3".to_string(),
        sample_path: sample_path("benchmarks/transcript.mp3"),
    }
}

fn seed_snapshot(
    llms: &[LlmBenchmarkConfig],
    llm_placeholder_detail: &str,
    embedding: &EmbeddingBenchmarkConfig,
    ocr: &OcrBenchmarkConfig,
    face: &FaceBenchmarkConfig,
    photo_embedding: &PhotoEmbeddingBenchmarkConfig,
    image_upscale: &ImageUpscaleBenchmarkConfig,
    whisper: &WhisperBenchmarkConfig,
) -> StartupBenchmarksSnapshot {
    let mut items = Vec::with_capacity(llms.len() + 5);
    for llm in llms {
        items.push(StartupBenchmarkItem {
            key: llm.key.clone(),
            label: Some(llm.label.clone()),
            enabled: llm.enabled,
            status: if llm.enabled {
                "pending".to_string()
            } else {
                "disabled".to_string()
            },
            binary: None,
            backend: None,
            duration_ms: None,
            metric_label: None,
            metric_value: None,
            detail: Some(llm.detail.clone()),
            error: None,
        });
    }
    if llms.is_empty() {
        items.push(StartupBenchmarkItem {
            key: LLM_PLACEHOLDER_KEY.to_string(),
            label: Some("LLM".to_string()),
            enabled: false,
            status: "disabled".to_string(),
            binary: None,
            backend: None,
            duration_ms: None,
            metric_label: None,
            metric_value: None,
            detail: Some(llm_placeholder_detail.to_string()),
            error: None,
        });
    }
    items.push(StartupBenchmarkItem {
        key: RAG_EMBEDDING_BENCHMARK_KEY.to_string(),
        label: None,
        enabled: embedding.enabled,
        status: if embedding.enabled {
            "pending".to_string()
        } else {
            "disabled".to_string()
        },
        binary: embedding
            .selections
            .first()
            .map(|selection| selection.display_label()),
        backend: embedding_backend_label(embedding),
        duration_ms: None,
        metric_label: None,
        metric_value: None,
        detail: Some(embedding.detail.clone()),
        error: None,
    });
    items.push(StartupBenchmarkItem {
        key: "yomitoku".to_string(),
        label: None,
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
        label: None,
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
        key: PHOTO_EMBEDDING_BENCHMARK_KEY.to_string(),
        label: None,
        enabled: photo_embedding.enabled,
        status: if photo_embedding.enabled {
            "pending".to_string()
        } else {
            "disabled".to_string()
        },
        binary: None,
        backend: None,
        duration_ms: None,
        metric_label: None,
        metric_value: None,
        detail: Some(photo_embedding.detail.clone()),
        error: None,
    });
    items.push(StartupBenchmarkItem {
        key: "image_upscale".to_string(),
        label: None,
        enabled: image_upscale.enabled,
        status: if image_upscale.enabled {
            "pending".to_string()
        } else {
            "disabled".to_string()
        },
        binary: None,
        backend: None,
        duration_ms: None,
        metric_label: None,
        metric_value: None,
        detail: Some(image_upscale.detail.clone()),
        error: None,
    });
    items.push(StartupBenchmarkItem {
        key: "whisper".to_string(),
        label: None,
        enabled: whisper.enabled,
        status: if whisper.enabled {
            "pending".to_string()
        } else {
            "disabled".to_string()
        },
        binary: whisper
            .candidates
            .first()
            .map(|candidate| candidate.display_label()),
        backend: whisper_backend_label(whisper),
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

async fn run_image_upscale_benchmark(
    config: &ImageUpscaleBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    let result = benchmark_image_upscale(&config.sample_path, &config.model_id).await?;
    Ok(BenchmarkResult {
        duration_ms: result.duration_ms,
        metric_label: None,
        metric_value: None,
        detail: result.detail.or_else(|| Some(config.detail.clone())),
        backend: result.backend,
        binary: result.binary,
    })
}

fn backend_label_from_selection_and_state(
    selection: Option<&native_binaries::NativeBinarySelection>,
    backend_state_dir: Option<&Path>,
) -> Option<String> {
    backend_state_dir
        .and_then(backend_runtime::selected_backend_label_from_state_dir)
        .or_else(|| selection.map(|selection| selection.backend.clone()))
}

fn embedding_backend_label(config: &EmbeddingBenchmarkConfig) -> Option<String> {
    if native_binaries::llama_embedding_server_url().is_some() {
        if let Some(record) = backend_runtime::launcher_selection_from_env(
            "AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR",
            Some("GGML_BACKEND_STATE_DIR"),
        ) {
            return record.device.or(Some(record.backend));
        }
    }
    backend_label_from_selection_and_state(
        config.selections.first(),
        config.backend_state_dir.as_deref(),
    )
}

fn whisper_backend_label(config: &WhisperBenchmarkConfig) -> Option<String> {
    if config.no_gpu {
        Some("cpu".to_string())
    } else {
        backend_label_from_selection_and_state(
            config
                .candidates
                .first()
                .and_then(|candidate| candidate.selection.as_ref()),
            config.backend_state_dir.as_deref(),
        )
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
        backend: None,
        binary: None,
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
        backend: None,
        binary: None,
    }
}

/// What a benchmark request was answered: the status, and the body as JSON
/// (`{"raw": text}` when it is not). The body of an answer is read up to a
/// limit, and a failed answer's only for its message (SE-60): these requests
/// wait two minutes, and a service that never ends its body is stopped by
/// the limit and not by the wait.
async fn read_answer(response: reqwest::Response) -> Result<(reqwest::StatusCode, Value), String> {
    let status = response.status();
    let text = if status.is_success() {
        crate::common::http::read_text_capped(response, crate::common::http::AI_RESPONSE_MAX_BYTES).await?
    } else {
        crate::common::http::read_error_body(response).await
    };
    let body = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| {
        json!({
            "raw": text,
        })
    });
    Ok((status, body))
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

fn ai_worker_status_summary(payload: &Value) -> String {
    let worker_status = payload
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let ocr = payload.get("ocr").and_then(Value::as_object);
    let ocr_status = ocr
        .and_then(|value| value.get("status"))
        .and_then(Value::as_str)
        .unwrap_or("missing");
    let ocr_loaded = ocr
        .and_then(|value| value.get("loaded"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let ocr_error = ocr
        .and_then(|value| value.get("error"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let face = payload.get("face").and_then(Value::as_object);
    let face_provider = face
        .and_then(|value| value.get("provider"))
        .and_then(Value::as_str)
        .unwrap_or("missing");
    let face_loaded = face
        .and_then(|value| value.get("loaded"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let face_error = face
        .and_then(|value| value.get("error"))
        .and_then(Value::as_str)
        .unwrap_or("");

    format!(
        "worker_status={worker_status}; ocr_status={ocr_status}; ocr_loaded={ocr_loaded}; ocr_error={ocr_error}; face_provider={face_provider}; face_loaded={face_loaded}; face_error={face_error}"
    )
}

/// The part of an AI worker a benchmark needs loaded. OCR waited for the face
/// model too and the other way round, so a worker with one of them off (or
/// failing) failed both benchmarks after the full readiness timeout (PA-90).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WorkerPart {
    Ocr,
    Face,
    /// The worker answering at all (the photo-embedding benchmark asks for
    /// its own model).
    Worker,
}

fn ai_worker_payload_is_ready(payload: &Value, part: WorkerPart) -> bool {
    let Some(obj) = payload.as_object() else {
        return false;
    };
    if obj
        .get("status")
        .and_then(Value::as_str)
        .map(|value| value != "ok")
        .unwrap_or(true)
    {
        return false;
    }
    let no_error = |section: &serde_json::Map<String, Value>| {
        !section
            .get("error")
            .and_then(Value::as_str)
            .is_some_and(|value| !value.trim().is_empty())
    };
    let loaded = |section: &serde_json::Map<String, Value>| {
        section.get("loaded").and_then(Value::as_bool).unwrap_or(false)
    };
    match part {
        WorkerPart::Worker => true,
        WorkerPart::Ocr => obj.get("ocr").and_then(Value::as_object).is_some_and(|ocr| {
            ocr.get("status").and_then(Value::as_str) == Some("ready") && loaded(ocr) && no_error(ocr)
        }),
        WorkerPart::Face => obj.get("face").and_then(Value::as_object).is_some_and(|face| {
            face.get("provider").and_then(Value::as_str) != Some("disabled") && loaded(face) && no_error(face)
        }),
    }
}

async fn wait_for_ai_worker_ready(
    client: &reqwest::Client,
    base_url: &str,
    token: &str,
    purpose: &str,
    part: WorkerPart,
    timeout: Duration,
    poll_interval: Duration,
) -> Result<(), String> {
    let base_url = base_url.trim().trim_end_matches('/');
    if base_url.is_empty() {
        return Err("AI worker base URL is empty".to_string());
    }
    if token.trim().is_empty() {
        return Err("Internal API token is empty".to_string());
    }

    // ensure_loaded=true asks the worker to actually load its models and
    // report verified devices; plain status polls leave them unloaded so the
    // worker can keep VRAM free between requests.
    let status_url = format!("{}/api/ai/status?ensure_loaded=true", base_url);
    let started = Instant::now();
    let deadline = started + timeout;
    let mut last_error: Option<String> = None;
    let mut attempt = 0usize;

    loop {
        let now = Instant::now();
        if now >= deadline {
            break;
        }

        attempt += 1;
        let remaining = deadline.saturating_duration_since(now);
        let request = client
            .get(&status_url)
            .timeout(remaining)
            .header("X-Internal-Token", token);

        match request.send().await {
            Ok(response) => {
                let (status, payload) = read_answer(response).await?;

                if status.is_success() && ai_worker_payload_is_ready(&payload, part) {
                    tracing::info!(purpose, "AI worker is ready");
                    return Ok(());
                }

                // A rejected token will not fix itself by waiting: fail the
                // item now instead of polling until the deadline.
                if status == reqwest::StatusCode::UNAUTHORIZED
                    || status == reqwest::StatusCode::FORBIDDEN
                {
                    return Err(format!(
                        "{purpose}: AI worker rejected the internal token ({})",
                        error_text_from_response(status, &payload)
                    ));
                }
                last_error = Some(if status.is_success() {
                    format!(
                        "AI worker status is not ready yet: {}",
                        ai_worker_status_summary(&payload)
                    )
                } else {
                    error_text_from_response(status, &payload)
                });
            }
            Err(error) => {
                last_error = Some(format!("AI worker status request failed: {error}"));
            }
        }

        if Instant::now() >= deadline {
            break;
        }

        let sleep_for = poll_interval.min(deadline.saturating_duration_since(Instant::now()));
        if !sleep_for.is_zero() {
            sleep(sleep_for).await;
        }
    }

    Err(format!(
        "AI worker did not become ready within {}s for {purpose} after {attempt} attempt(s): {}",
        timeout.as_secs(),
        last_error.unwrap_or_else(|| "unknown error".to_string())
    ))
}

async fn run_ollama_benchmark(
    client: &reqwest::Client,
    config: &LlmBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    // Pull the model up front so the benchmark does not fail on a missing model.
    ensure_ollama_model_available(client, &config.base_url, &config.model).await?;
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
    let (status, body) = read_answer(response).await?;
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

/// Free the VRAM the benchmark just filled. Without this, a table with
/// several rows on one machine leaves every model resident until Ollama's
/// own timer expires — at startup, right when the index worker wants the
/// GPU.
async fn unload_ollama_model(client: &reqwest::Client, base_url: &str, model: &str) {
    let payload = json!({
        "model": model,
        "messages": [],
        "keep_alive": 0,
        "stream": false,
    });
    let _ = client
        .post(ollama_url(base_url, "/api/chat"))
        .timeout(Duration::from_secs(30))
        .json(&payload)
        .send()
        .await;
}

async fn run_embedding_benchmark(
    _client: &reqwest::Client,
    config: &EmbeddingBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    let unique_sentence = format!("RAG-AI startup benchmark sentence {}", Uuid::new_v4());
    let texts = vec![unique_sentence.clone()];
    // Warm up the embedding path once so lazy initialization does not affect the measured run.
    embedding_native::embed_texts(
        &config.selections,
        &config.model,
        &texts,
        config.threads,
        config.context,
        config.batch,
        config.ubatch,
        config.gpu_layers,
    )
    .await?;
    let started = Instant::now();
    let (_, report) = embedding_native::embed_texts_with_report(
        &config.selections,
        &config.model,
        &texts,
        config.threads,
        config.context,
        config.batch,
        config.ubatch,
        config.gpu_layers,
    )
    .await?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let mut result = result_from_duration(
        duration_ms,
        Some(format!("unique sentence {} (2nd request)", unique_sentence)),
    );
    result.backend = report
        .device
        .clone()
        .or_else(|| embedding_backend_label(config));
    result.binary = report
        .selection
        .as_ref()
        .map(|selection| selection.display_label());
    Ok(result)
}

async fn run_ocr_benchmark(
    state: &ApiState,
    config: &OcrBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    let token = state
        .ai_internal_token
        .as_deref()
        .unwrap_or_default()
        .to_string();
    wait_for_ai_worker_ready(
        &state.ai_client,
        &config.base_url,
        &token,
        "OCR benchmark",
        WorkerPart::Ocr,
        Duration::from_secs(DEFAULT_AI_WORKER_READY_TIMEOUT_SECONDS),
        Duration::from_secs(DEFAULT_AI_WORKER_READY_POLL_SECONDS),
    )
    .await?;

    let image_bytes = fs::read(&config.sample_path)
        .await
        .map_err(|error| format!("failed to read {}: {}", config.sample_path.display(), error))?;
    let payload = json!({
        "image_b64": base64::engine::general_purpose::STANDARD.encode(image_bytes),
        "filename": "OCR.jpg",
        "mime": "image/jpeg"
    });
    let endpoint = format!(
        "{}/api/ai/ocr",
        config.base_url.trim().trim_end_matches('/')
    );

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
    let (warmup_status, warmup_body) = read_answer(warmup_response).await?;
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
    let (status, body) = read_answer(response).await?;
    if !status.is_success() {
        return Err(error_text_from_response(status, &body));
    }
    let mut result = result_from_duration(
        duration_ms,
        Some("benchmarks/OCR.jpg (2nd request)".to_string()),
    );
    // The OCR response reports which device actually served the request.
    result.backend = body
        .get("device")
        .and_then(Value::as_str)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty() && value != "none" && value != "disabled");
    Ok(result)
}

async fn fetch_ai_worker_face_device(
    state: &ApiState,
    base_url: &str,
    token: &str,
) -> Option<String> {
    let response = state
        .ai_client
        .get(format!(
            "{}/api/ai/status",
            base_url.trim().trim_end_matches('/')
        ))
        .timeout(Duration::from_secs(10))
        .header("X-Internal-Token", token)
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let payload = crate::common::http::read_status_json(response).await?;
    payload
        .get("face")
        .and_then(|face| face.get("device"))
        .and_then(Value::as_str)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty() && value != "none" && value != "disabled")
}

async fn run_face_benchmark(
    state: &ApiState,
    config: &FaceBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    let token = state
        .ai_internal_token
        .as_deref()
        .unwrap_or_default()
        .to_string();
    wait_for_ai_worker_ready(
        &state.ai_client,
        &config.base_url,
        &token,
        "face benchmark",
        WorkerPart::Face,
        Duration::from_secs(DEFAULT_AI_WORKER_READY_TIMEOUT_SECONDS),
        Duration::from_secs(DEFAULT_AI_WORKER_READY_POLL_SECONDS),
    )
    .await?;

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
    let (warmup_status, warmup_body) = read_answer(warmup_response).await?;
    if !warmup_status.is_success() {
        return Err(error_text_from_response(warmup_status, &warmup_body));
    }

    let started = Instant::now();
    let response = state
        .ai_client
        .post(&endpoint)
        .timeout(Duration::from_secs(120))
        .header("X-Internal-Token", token.clone())
        .json(&payload)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let (status, body) = read_answer(response).await?;
    if !status.is_success() {
        return Err(error_text_from_response(status, &body));
    }
    let mut result = result_from_duration(
        duration_ms,
        Some("benchmarks/Face.jpg (2nd request)".to_string()),
    );
    // The analyze response carries no device info; the worker status reports
    // which execution provider the face models actually loaded on.
    result.backend = fetch_ai_worker_face_device(state, &config.base_url, &token).await;
    Ok(result)
}

/// The encoder behind the photo search, measured the way a search uses it —
/// and checked against the collection it has to fill.
///
/// The worker reports its model's vector width only once the model is loaded;
/// a width that differs from the `photo_clip_v1` collection means every
/// publish will fail, which is worth saying at start rather than per photo.
async fn run_photo_embedding_benchmark(
    state: &ApiState,
    config: &PhotoEmbeddingBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    let token = state
        .ai_internal_token
        .as_deref()
        .unwrap_or_default()
        .to_string();
    let base_url = config.base_url.trim().trim_end_matches('/').to_string();
    wait_for_ai_worker_ready(
        &state.ai_client,
        &base_url,
        &token,
        "photo embedding benchmark",
        WorkerPart::Worker,
        Duration::from_secs(DEFAULT_AI_WORKER_READY_TIMEOUT_SECONDS),
        Duration::from_secs(DEFAULT_AI_WORKER_READY_POLL_SECONDS),
    )
    .await?;
    let endpoint = format!("{base_url}/api/ai/photo/encode-text");
    let payload = json!({ "texts": PHOTO_EMBEDDING_BENCHMARK_QUERIES });
    let post = || {
        state
            .ai_client
            .post(&endpoint)
            .timeout(Duration::from_secs(120))
            .header("X-Internal-Token", token.clone())
            .json(&payload)
    };
    // The first request loads the model; only the second is the search's cost.
    let warmup = post().send().await.map_err(|error| error.to_string())?;
    let warmup_status = warmup.status();
    if !warmup_status.is_success() {
        let (_, body) = read_answer(warmup).await.unwrap_or((warmup_status, Value::Null));
        return Err(error_text_from_response(warmup_status, &body));
    }
    // Only the second request is measured; the first one's body is not read.
    drop(warmup);

    let started = Instant::now();
    let response = post().send().await.map_err(|error| error.to_string())?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let status = response.status();
    let body = crate::common::http::read_json_capped(response, crate::common::http::AI_RESPONSE_MAX_BYTES).await?;
    if !status.is_success() {
        return Err(error_text_from_response(status, &body));
    }
    let returned = body
        .get("vectors")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    if returned != PHOTO_EMBEDDING_BENCHMARK_QUERIES.len() {
        return Err(format!(
            "encode-text returned {returned} vectors for {} queries",
            PHOTO_EMBEDDING_BENCHMARK_QUERIES.len()
        ));
    }

    let worker = fetch_ai_worker_image_embedding(state, &base_url, &token).await;
    let collection = crate::common::qdrant::photo_collection_name();
    let collection_size =
        crate::common::qdrant::collection_vector_size(&state.support_client, &collection)
            .await
            .ok()
            .flatten();
    if let (Some(dimension), Some(size)) = (worker.dimension, collection_size) {
        if dimension != size {
            return Err(format!(
                "the worker's model makes {dimension}-dimension vectors but {collection} holds \
                 {size}; delete the collection and re-index so the photo search can publish"
            ));
        }
    }
    let queries = PHOTO_EMBEDDING_BENCHMARK_QUERIES.len();
    let mut result = result_from_duration(
        duration_ms,
        Some(photo_embedding_detail(&worker, queries, collection_size)),
    );
    if duration_ms > 0 {
        result.metric_label = Some("queries/s".to_string());
        result.metric_value = Some(queries as f64 * 1000.0 / duration_ms as f64);
    }
    result.backend = worker.device;
    Ok(result)
}

/// What the `clip` worker says about its loaded image/text model.
#[derive(Debug, Default, PartialEq)]
struct WorkerImageEmbedding {
    model: Option<String>,
    device: Option<String>,
    dimension: Option<usize>,
    text_encoder: Option<bool>,
}

fn parse_worker_image_embedding(status: &Value) -> WorkerImageEmbedding {
    let Some(embedding) = status.get("image_embedding") else {
        return WorkerImageEmbedding::default();
    };
    let text = |key: &str| {
        embedding
            .get(key)
            .and_then(Value::as_str)
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty() && value != "none" && value != "disabled")
    };
    WorkerImageEmbedding {
        model: text("model"),
        device: text("device"),
        dimension: embedding
            .get("dimension")
            .and_then(Value::as_u64)
            .map(|value| value as usize),
        text_encoder: embedding.get("text_encoder").and_then(Value::as_bool),
    }
}

async fn fetch_ai_worker_image_embedding(
    state: &ApiState,
    base_url: &str,
    token: &str,
) -> WorkerImageEmbedding {
    let Ok(response) = state
        .ai_client
        .get(format!("{base_url}/api/ai/status"))
        .timeout(Duration::from_secs(10))
        .header("X-Internal-Token", token)
        .send()
        .await
    else {
        return WorkerImageEmbedding::default();
    };
    if !response.status().is_success() {
        return WorkerImageEmbedding::default();
    }
    crate::common::http::read_status_json(response)
        .await
        .map(|status| parse_worker_image_embedding(&status))
        .unwrap_or_default()
}

fn photo_embedding_detail(
    worker: &WorkerImageEmbedding,
    queries: usize,
    collection_size: Option<usize>,
) -> String {
    let mut parts = vec![worker
        .model
        .clone()
        .unwrap_or_else(crate::common::photo_embedding::model_id)];
    if let Some(dimension) = worker.dimension {
        parts.push(format!("{dimension} dims"));
    }
    match worker.text_encoder {
        Some(true) => {}
        Some(false) => parts.push("no text encoder".to_string()),
        None => parts.push("text encoder unknown".to_string()),
    }
    if collection_size.is_none() {
        parts.push("photo collection not created yet".to_string());
    }
    parts.push(format!("{queries} queries (2nd request)"));
    parts.join(" · ")
}

/// The benchmark sample as the mono 16 kHz WAV whisper.cpp reads. The
/// sample is a short clip; a wedged ffmpeg is killed, not waited on.
async fn normalize_whisper_sample(sample: &str, wav: &str) -> Result<std::process::Output, String> {
    // ffmpeg goes through the converter launcher here too, like every other
    // ffmpeg of this crate: it runs as the converter user, so the WAV is
    // made here and handed over open (security-review-2026-10-06.md SR-44).
    let wav = crate::common::converter::create_output(Path::new(wav))
        .map_err(|error| format!("could not create {wav}: {error}"))?;
    let mut command = crate::common::ffmpeg::ffmpeg();
    command
        .args(["-hide_banner", "-loglevel", "error", "-nostdin"])
        .ffmpeg_input(Path::new(sample))
        .arg("-ar")
        .arg(TRANSCRIPTION_SAMPLE_RATE.to_string())
        .args(["-ac", "1", "-c:a", "pcm_s16le"])
        .ffmpeg_output(&wav, &["-f", "wav"]);
    command
        .run(std::time::Duration::from_secs(10 * 60))
        .await
        .map_err(|error| format!("ffmpeg {error}"))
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

    let ffmpeg_output = normalize_whisper_sample(&sample_path, &wav_path_str).await?;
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

    // Measure whisper transcription time itself, not the WAV normalization
    // step. Candidates are tried in fallback order
    // (CUDA/HIP -> Vulkan -> CPU) so a broken GPU stack does not fail the
    // benchmark while a CPU build is available.
    let mut errors: Vec<String> = Vec::new();
    for candidate in &config.candidates {
        let mut command = Command::new(&candidate.bin);
        command.args(&whisper_args);
        if let Some(state_dir) = config.backend_state_dir.as_ref() {
            command.env("GGML_BACKEND_STATE_DIR", state_dir);
        }
        if config.no_gpu {
            command.arg("-ng");
        }
        let started = Instant::now();
        let output = match command.output().await {
            Ok(output) => output,
            Err(error) => {
                errors.push(format!(
                    "{}: whisper execution failed: {error}",
                    candidate.display_label()
                ));
                continue;
            }
        };
        let duration_ms = started.elapsed().as_millis() as u64;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            errors.push(format!(
                "{}: {}",
                candidate.display_label(),
                if stderr.is_empty() {
                    "whisper.cpp did not complete successfully".to_string()
                } else {
                    stderr.chars().take(300).collect::<String>()
                }
            ));
            continue;
        }

        let run_output = format!(
            "{}\n{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        let _ = fs::remove_dir_all(&workspace).await;
        let mut result =
            result_from_duration(duration_ms, Some("benchmarks/transcript.mp3".to_string()));
        result.backend = if config.no_gpu {
            Some("cpu".to_string())
        } else {
            backend_runtime::backend_label_from_process_output(&run_output)
                .or_else(|| {
                    config
                        .backend_state_dir
                        .as_deref()
                        .and_then(backend_runtime::selected_backend_label_from_state_dir)
                })
                .or(Some("cpu".to_string()))
        };
        result.binary = Some(candidate.display_label());
        return Ok(result);
    }

    let _ = fs::remove_dir_all(&workspace).await;
    Err(format!(
        "whisper.cpp failed on every backend: {}",
        errors.join(" | ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_worker_status_names_the_model_its_width_and_whether_it_encodes_text() {
        let status = json!({ "image_embedding": {
            "model": "google/siglip2-base-patch16-256",
            "device": "cuda",
            "loaded": true,
            "dimension": 768,
            "text_encoder": true,
        }});
        let worker = parse_worker_image_embedding(&status);
        assert_eq!(worker.dimension, Some(768));
        assert_eq!(worker.text_encoder, Some(true));
        assert_eq!(worker.device.as_deref(), Some("cuda"));
        assert_eq!(
            photo_embedding_detail(&worker, 8, Some(768)),
            "google/siglip2-base-patch16-256 · 768 dims · 8 queries (2nd request)"
        );
    }

    #[test]
    fn an_unloaded_or_old_worker_reads_as_unknown_not_as_a_mismatch() {
        // Before the model is in memory the worker reports null width; an
        // older worker has no image_embedding block at all.
        let unloaded = parse_worker_image_embedding(&json!({ "image_embedding": {
            "model": "m", "device": "none", "dimension": null, "text_encoder": false,
        }}));
        assert_eq!(unloaded.dimension, None);
        assert_eq!(unloaded.device, None);
        assert_eq!(parse_worker_image_embedding(&json!({ "face": {} })), WorkerImageEmbedding::default());
        assert!(photo_embedding_detail(&unloaded, 8, None).contains("no text encoder"));
        assert!(photo_embedding_detail(&unloaded, 8, None).contains("photo collection not created yet"));
    }
    use axum::{
        extract::State, http::HeaderMap, http::StatusCode, response::IntoResponse, routing::get,
        routing::post, Json, Router,
    };
    use serde_json::json;
    use std::sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc,
    };

    #[derive(Clone)]
    struct MockOllamaState {
        pulled: Arc<AtomicBool>,
        show_count: Arc<AtomicUsize>,
        pull_count: Arc<AtomicUsize>,
        chat_count: Arc<AtomicUsize>,
    }

    impl MockOllamaState {
        fn new() -> Self {
            Self {
                pulled: Arc::new(AtomicBool::new(false)),
                show_count: Arc::new(AtomicUsize::new(0)),
                pull_count: Arc::new(AtomicUsize::new(0)),
                chat_count: Arc::new(AtomicUsize::new(0)),
            }
        }
    }

    async fn show(State(state): State<MockOllamaState>) -> impl IntoResponse {
        state.show_count.fetch_add(1, Ordering::SeqCst);
        if state.pulled.load(Ordering::SeqCst) {
            Json(json!({
                "model": "llama3.2:3b",
                "status": "ready"
            }))
            .into_response()
        } else {
            (
                StatusCode::NOT_FOUND,
                Json(json!({
                    "error": "model 'llama3.2:3b' not found"
                })),
            )
                .into_response()
        }
    }

    async fn pull(State(state): State<MockOllamaState>) -> impl IntoResponse {
        state.pull_count.fetch_add(1, Ordering::SeqCst);
        state.pulled.store(true, Ordering::SeqCst);
        Json(json!({
            "status": "success"
        }))
    }

    async fn chat(State(state): State<MockOllamaState>) -> impl IntoResponse {
        state.chat_count.fetch_add(1, Ordering::SeqCst);
        if !state.pulled.load(Ordering::SeqCst) {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({
                    "error": "model not pulled before chat"
                })),
            )
                .into_response();
        }

        Json(json!({
            "message": {
                "content": "ok"
            },
            "eval_count": 2,
            "eval_duration": 1_000_000_000
        }))
        .into_response()
    }

    #[tokio::test]
    async fn run_ollama_benchmark_pulls_missing_model_before_chat() {
        let state = MockOllamaState::new();
        let app = Router::new()
            .route("/api/show", post(show))
            .route("/api/pull", post(pull))
            .route("/api/chat", post(chat))
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind test server");
        let addr = listener.local_addr().expect("test server address");
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let config = LlmBenchmarkConfig {
            key: "llm:test".to_string(),
            label: "llama3.2:3b @ gpu1".to_string(),
            enabled: true,
            base_url: format!("http://{}", addr),
            model: "llama3.2:3b".to_string(),
            detail: "model llama3.2:3b · prompt \"Hi\" · think=false".to_string(),
        };

        let result = run_ollama_benchmark(&client, &config)
            .await
            .expect("benchmark should succeed after pulling the model");

        assert_eq!(state.show_count.load(Ordering::SeqCst), 2);
        assert_eq!(state.pull_count.load(Ordering::SeqCst), 1);
        assert_eq!(state.chat_count.load(Ordering::SeqCst), 1);
        assert_eq!(result.metric_label.as_deref(), Some("tokens/sec"));
        assert_eq!(result.metric_value, Some(2.0));

        server.abort();
    }

    #[derive(Clone)]
    struct MockAiWorkerState {
        attempts: Arc<AtomicUsize>,
        ready_after: usize,
    }

    async fn ai_worker_status(
        headers: HeaderMap,
        State(state): State<MockAiWorkerState>,
    ) -> impl IntoResponse {
        let token = headers
            .get("X-Internal-Token")
            .and_then(|value| value.to_str().ok())
            .unwrap_or("");
        if token != "test-token" {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({
                    "error": "invalid token"
                })),
            )
                .into_response();
        }

        let attempt = state.attempts.fetch_add(1, Ordering::SeqCst) + 1;
        if attempt < state.ready_after {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({
                    "status": "starting",
                    "ocr": {
                        "status": "starting",
                        "loaded": false
                    },
                    "face": {
                        "provider": "starting",
                        "loaded": false
                    }
                })),
            )
                .into_response();
        }

        Json(json!({
            "status": "ok",
            "ocr": {
                "provider": "yomitoku",
                "status": "ready",
                "loaded": true,
                "error": null
            },
            "face": {
                "provider": "insightface",
                "loaded": true,
                "error": null
            }
        }))
        .into_response()
    }

    #[tokio::test]
    async fn wait_for_ai_worker_ready_retries_until_ready() {
        let state = MockAiWorkerState {
            attempts: Arc::new(AtomicUsize::new(0)),
            ready_after: 3,
        };
        let app = Router::new()
            .route("/api/ai/status", get(ai_worker_status))
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind test server");
        let addr = listener.local_addr().expect("test server address");
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let result = wait_for_ai_worker_ready(
            &client,
            &format!("http://{}", addr),
            "test-token",
            "OCR benchmark",
            WorkerPart::Ocr,
            Duration::from_secs(2),
            Duration::from_millis(10),
        )
        .await;

        assert!(
            result.is_ok(),
            "wait should succeed after the worker becomes ready"
        );
        assert!(state.attempts.load(Ordering::SeqCst) >= 3);

        server.abort();
    }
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
        // The run itself is the source of truth for which device/binary was
        // actually used; the seeded values were only the pre-run selection.
        if result.backend.is_some() {
            item.backend = result.backend;
        }
        if result.binary.is_some() {
            item.binary = result.binary;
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
    let app = crate::api::config::resolve_app_config(state);
    let llms = resolve_llm_configs(&app);
    let placeholder_detail = llm_placeholder_detail(&app);
    let embedding = resolve_embedding_config(config);
    let ocr = resolve_ocr_config(state, config);
    let face = resolve_face_config(state, config);
    let photo_embedding = resolve_photo_embedding_config(state);
    let image_upscale = resolve_image_upscale_config(config);
    let whisper = resolve_whisper_config();
    let snapshot = seed_snapshot(
        &llms,
        &placeholder_detail,
        &embedding,
        &ocr,
        &face,
        &photo_embedding,
        &image_upscale,
        &whisper,
    );
    ResolvedBenchmarks {
        snapshot,
        llms,
        embedding,
        ocr,
        face,
        photo_embedding,
        image_upscale,
        whisper,
    }
}

/// `RAG_STARTUP_BENCHMARKS`: when the chain of model benchmarks runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StartupBenchmarksMode {
    /// Run only when no persisted result matches the current models /
    /// endpoints / binaries, or the persisted one is older than
    /// `PERSISTED_SNAPSHOT_TTL`. The default.
    Auto,
    /// Run on every start and every config save (the pre-2026-09-19 behaviour).
    Always,
    /// Never run; the panel shows the seed with status "skipped".
    Off,
}

fn startup_benchmarks_mode() -> StartupBenchmarksMode {
    match crate::common::env::env_optional_string("RAG_STARTUP_BENCHMARKS")
        .map(|value| value.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("always") => StartupBenchmarksMode::Always,
        Some("off") | Some("false") | Some("0") | Some("disabled") => StartupBenchmarksMode::Off,
        _ => StartupBenchmarksMode::Auto,
    }
}

const PERSISTED_SNAPSHOT_KEY: &str = "startup_benchmarks_snapshot";
/// A persisted result is reused for this long before the chain runs again.
const PERSISTED_SNAPSHOT_TTL: Duration = Duration::from_secs(7 * 24 * 3600);

#[derive(Serialize, Deserialize)]
struct PersistedBenchmarks {
    /// The seed snapshot (every enabled item with its model / endpoint /
    /// binary label) serialized — it changes exactly when the inputs do.
    signature: String,
    saved_at: u64,
    snapshot: StartupBenchmarksSnapshot,
}

fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// The persisted result for exactly these inputs, if it is still fresh.
fn load_persisted_benchmarks(state: &ApiState, signature: &str) -> Option<StartupBenchmarksSnapshot> {
    let raw = state
        .metadata
        .get_system_param(PERSISTED_SNAPSHOT_KEY)
        .ok()
        .flatten()?;
    let persisted: PersistedBenchmarks = serde_json::from_str(&raw).ok()?;
    if persisted.signature != signature || persisted.snapshot.status != "complete" {
        return None;
    }
    if unix_now().saturating_sub(persisted.saved_at) > PERSISTED_SNAPSHOT_TTL.as_secs() {
        return None;
    }
    Some(persisted.snapshot)
}

/// A run with a failed item is shown but not kept: kept, a passing failure
/// (a worker still starting, a busy GPU) was reused as the result for seven
/// days (PA-136).
fn has_failed_item(snapshot: &StartupBenchmarksSnapshot) -> bool {
    snapshot.items.iter().any(|item| item.enabled && item.status == "error")
}

fn persist_benchmarks(state: &ApiState, signature: &str, snapshot: &StartupBenchmarksSnapshot) {
    let persisted = PersistedBenchmarks {
        signature: signature.to_string(),
        saved_at: unix_now(),
        snapshot: snapshot.clone(),
    };
    let Ok(raw) = serde_json::to_string(&persisted) else {
        return;
    };
    if let Err(error) = state
        .metadata
        .set_system_param(PERSISTED_SNAPSHOT_KEY.to_string(), raw)
    {
        tracing::warn!(%error, "could not persist the startup benchmark results");
    }
}

/// Run (or reuse) the model benchmarks that feed the dashboard.
///
/// Every run loads every AI model — Ollama chat, the embedding server,
/// Yomitoku, face / CLIP, the upscaler, whisper — which defeats the Python
/// workers' lazy loading and idle unload. Until 2026-09-19 this happened on
/// every backend start and every settings save. Now the result is persisted
/// with a signature of its inputs and reused while they are unchanged
/// (efficiency-fixes-2026-09-19.md 段 3).
pub(crate) fn spawn_startup_benchmarks(state: Arc<ApiState>) {
    let config = state.config_store.load().ok().flatten();
    let resolved = build_resolved_benchmarks(&state, config.as_ref());
    let run_id = state
        .startup_benchmarks_generation
        .fetch_add(1, Ordering::SeqCst)
        + 1;
    let mode = startup_benchmarks_mode();
    // The workers' URLs too: a moved OCR / face / CLIP endpoint is measured
    // again (PA-135).
    let signature = serde_json::to_string(&(
        &resolved.snapshot,
        &resolved.ocr.base_url,
        &resolved.face.base_url,
        &resolved.photo_embedding.base_url,
    ))
    .unwrap_or_default();

    if mode == StartupBenchmarksMode::Off {
        let mut snapshot = resolved.snapshot.clone();
        snapshot.status = "skipped".to_string();
        let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
        tracing::info!("startup benchmarks disabled (RAG_STARTUP_BENCHMARKS=off)");
        return;
    }
    if mode == StartupBenchmarksMode::Auto {
        if let Some(persisted) = load_persisted_benchmarks(&state, &signature) {
            let _ = publish_benchmark_snapshot(&state, run_id, &persisted);
            tracing::info!(
                items = persisted.items.len(),
                "startup benchmarks: reusing persisted results (models and endpoints unchanged)"
            );
            return;
        }
    }
    let _ = publish_benchmark_snapshot(&state, run_id, &resolved.snapshot);

    tokio::spawn(async move {
        let mut snapshot = resolved.snapshot.clone();

        // One row at a time: two of these on one GPU would measure each
        // other. The model is unloaded afterwards so a table of rows does
        // not leave a table of resident models behind.
        for llm in &resolved.llms {
            if !llm.enabled {
                continue;
            }
            if !benchmark_run_is_current(&state, run_id) {
                return;
            }
            set_item_running(&mut snapshot, &llm.key);
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
            match run_ollama_benchmark(&state.ai_client, llm).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, &llm.key, result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, &llm.key, error);
                }
            }
            unload_ollama_model(&state.ai_client, &llm.base_url, &llm.model).await;
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
        }

        if resolved.embedding.enabled {
            if !benchmark_run_is_current(&state, run_id) {
                return;
            }
            set_item_running(&mut snapshot, RAG_EMBEDDING_BENCHMARK_KEY);
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
            match run_embedding_benchmark(&state.ai_client, &resolved.embedding).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, RAG_EMBEDDING_BENCHMARK_KEY, result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, RAG_EMBEDDING_BENCHMARK_KEY, error);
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

        if resolved.photo_embedding.enabled {
            if !benchmark_run_is_current(&state, run_id) {
                return;
            }
            set_item_running(&mut snapshot, PHOTO_EMBEDDING_BENCHMARK_KEY);
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
            match run_photo_embedding_benchmark(&state, &resolved.photo_embedding).await {
                Ok(result) => {
                    let measured = result.detail.clone();
                    set_item_success(&mut snapshot, PHOTO_EMBEDDING_BENCHMARK_KEY, result);
                    // The seed names the configured model, which is what the
                    // reuse signature needs; what the loaded worker reports
                    // (its width, whether it encodes text) is what this row
                    // is for, so it replaces the seed once measured.
                    update_item(&mut snapshot, PHOTO_EMBEDDING_BENCHMARK_KEY, |item| {
                        item.detail = measured;
                    });
                }
                Err(error) => {
                    set_item_error(&mut snapshot, PHOTO_EMBEDDING_BENCHMARK_KEY, error);
                }
            }
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
        }

        if resolved.image_upscale.enabled {
            if !benchmark_run_is_current(&state, run_id) {
                return;
            }
            set_item_running(&mut snapshot, "image_upscale");
            let _ = publish_benchmark_snapshot(&state, run_id, &snapshot);
            match run_image_upscale_benchmark(&resolved.image_upscale).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, "image_upscale", result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, "image_upscale", error);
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
        if publish_benchmark_snapshot(&state, run_id, &snapshot) && !has_failed_item(&snapshot) {
            persist_benchmarks(&state, &signature, &snapshot);
        }
    });
}

#[cfg(test)]
mod readiness_tests {
    use super::*;

    /// PA-90: each benchmark waits for its own part of the worker; a face
    /// model that is off no longer keeps OCR waiting, nor the other way.
    #[test]
    fn each_benchmark_waits_for_its_own_part() {
        let payload = json!({
            "status": "ok",
            "ocr": {"status": "ready", "loaded": true},
            "face": {"provider": "disabled", "loaded": false},
        });
        assert!(ai_worker_payload_is_ready(&payload, WorkerPart::Ocr));
        assert!(!ai_worker_payload_is_ready(&payload, WorkerPart::Face));
        assert!(ai_worker_payload_is_ready(&payload, WorkerPart::Worker));
        let starting = json!({"status": "starting"});
        assert!(!ai_worker_payload_is_ready(&starting, WorkerPart::Worker));
    }

    /// PA-135: the OCR / face / CLIP URLs come from the endpoint table as
    /// saved in the settings, not the environment alone.
    #[test]
    fn worker_urls_come_from_the_settings_table() {
        let state = crate::api::test_support::test_state();
        let mut config = state.config_store.load().unwrap().unwrap_or_default();
        config.ai_endpoints = Some(
            json!([
                {"service": "yomitoku", "url": "http://ocr.example:7001", "group": "gpu1"},
                {"service": "face", "url": "http://face.example:7002", "group": "gpu1"}
            ])
            .to_string(),
        );
        state.config_store.save(&config).unwrap();
        assert_eq!(ai_worker_url(&state, "yomitoku"), "http://ocr.example:7001");
        assert_eq!(ai_worker_url(&state, "face"), "http://face.example:7002");
    }

    /// PA-136: a run with a failed item is not kept for reuse.
    #[test]
    fn a_run_with_a_failure_is_not_kept() {
        let item = |status: &str, enabled: bool| -> StartupBenchmarkItem {
            serde_json::from_value(json!({"key": "ocr", "enabled": enabled, "status": status})).unwrap()
        };
        let snapshot = |items| StartupBenchmarksSnapshot { status: "complete".to_string(), items };
        assert!(has_failed_item(&snapshot(vec![item("success", true), item("error", true)])));
        assert!(!has_failed_item(&snapshot(vec![item("success", true), item("error", false)])));
    }
}

#[cfg(test)]
mod se60_tests {
    use super::*;
    use crate::common::http::{endless_server, AI_RESPONSE_MAX_BYTES, AI_STATUS_MAX_BYTES};

    fn state_with_token() -> Arc<ApiState> {
        let mut state = crate::api::test_support::test_state();
        Arc::get_mut(&mut state).unwrap().ai_internal_token = Some("token".to_string());
        state
    }

    fn sample_file(name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("se60-{}-{name}", std::process::id()));
        std::fs::write(&path, b"x").unwrap();
        path
    }

    /// SE-60: the wait for the AI worker reads its status up to a limit and
    /// fails the item; it does not read an endless body for the 15 minutes
    /// the wait is allowed.
    #[tokio::test]
    async fn an_endless_worker_status_ends_the_wait() {
        let server = endless_server::serve().await;
        let result = endless_server::within(wait_for_ai_worker_ready(
            &reqwest::Client::new(),
            &server.url,
            "token",
            "test",
            WorkerPart::Worker,
            Duration::from_secs(5),
            Duration::from_millis(50),
        ))
        .await;
        assert!(matches!(&result, Err(error) if error.contains("larger than")));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);
    }

    /// SE-60: the answers of the OCR and face workers, and of the photo
    /// encoder, to their benchmark requests are read up to a limit.
    #[tokio::test]
    async fn an_endless_benchmark_reply_is_cut_at_the_limit() {
        let state = state_with_token();

        let server = endless_server::serve_worker(
            r#"{"status":"ok","ocr":{"status":"ready","loaded":true}}"#,
        )
        .await;
        let config = OcrBenchmarkConfig {
            enabled: true,
            base_url: server.url.clone(),
            detail: String::new(),
            sample_path: sample_file("ocr.jpg"),
        };
        let result = endless_server::within(run_ocr_benchmark(&state, &config)).await;
        assert!(matches!(&result, Err(error) if error.contains("larger than")));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);

        let server = endless_server::serve_worker(
            r#"{"status":"ok","face":{"provider":"cpu","loaded":true}}"#,
        )
        .await;
        let config = FaceBenchmarkConfig {
            enabled: true,
            base_url: server.url.clone(),
            detail: String::new(),
            sample_path: sample_file("face.jpg"),
        };
        let result = endless_server::within(run_face_benchmark(&state, &config)).await;
        assert!(matches!(&result, Err(error) if error.contains("larger than")));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);
    }

    /// SE-60: the photo encoder's first answer (read only to be dropped) and
    /// its second are not read past the limit.
    #[tokio::test]
    async fn an_endless_encoder_reply_is_cut_at_the_limit() {
        let state = state_with_token();
        let server = endless_server::serve_worker(r#"{"status":"ok"}"#).await;
        let config = PhotoEmbeddingBenchmarkConfig {
            enabled: true,
            base_url: server.url.clone(),
            detail: String::new(),
        };
        let result = endless_server::within(run_photo_embedding_benchmark(&state, &config)).await;
        assert!(matches!(&result, Err(error) if error.contains("larger than")));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);
    }

    /// SE-60: the face device and the image-embedding block come from the
    /// worker's status, read up to the status limit.
    #[tokio::test]
    async fn an_endless_worker_status_is_cut_at_the_status_limit() {
        let state = state_with_token();
        let server = endless_server::serve().await;
        let device = endless_server::within(fetch_ai_worker_face_device(&state, &server.url, "token")).await;
        assert_eq!(device, None);
        server.assert_read_at_most(AI_STATUS_MAX_BYTES);

        let server = endless_server::serve().await;
        let embedding =
            endless_server::within(fetch_ai_worker_image_embedding(&state, &server.url, "token")).await;
        assert_eq!(embedding, WorkerImageEmbedding::default());
        server.assert_read_at_most(AI_STATUS_MAX_BYTES);
    }
}

