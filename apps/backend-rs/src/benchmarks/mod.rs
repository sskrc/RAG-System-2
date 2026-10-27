//! The dashboard's measurements of the AI services, at start and after a
//! settings change (architecture-review-benchmarks-2026-10-18.md AR-62).
//!
//! It lived in the chat's module with nothing of the chat in it, and it
//! measured paths production does not take: whisper-cli run directly with
//! `-l auto` and no beam (the whisper service runs beam 5 and catches a
//! degenerate run), the chat's own Ollama pulls, and a binary and model
//! lookup copied from the index worker. Each item now goes through the
//! client production uses: an LLM row through `LlmClient::measure` and the
//! backend's model catalog (`AppContext::llm_models`), the AI services
//! through `AiService`, the embedding server through `embedding_native`, the
//! upscaler through the user jobs' runner, and the transcription through the
//! whisper service of the endpoint table, after the audio is cut out the way
//! the index cuts it.

mod heavy;

use crate::services::context::AppContext;
use crate::common::backend_runtime;
use crate::common::settings::Settings;
use crate::common::embedding_native;
use crate::common::config::AiEndpoint;
use crate::common::image_upscale::default_image_upscale_model_id;
use crate::common::native_binaries;
use crate::services::user_jobs::upscale::benchmark_image_upscale;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::fs;
use tokio::time::sleep;
use uuid::Uuid;

const DEFAULT_AI_WORKER_READY_TIMEOUT_SECONDS: u64 = 900;
const DEFAULT_AI_WORKER_READY_POLL_SECONDS: u64 = 5;
const RAG_EMBEDDING_BENCHMARK_KEY: &str = "rag_embedding";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
// Every `Option` here is left out when it is none.
#[cfg_attr(test, ts(optional_fields))]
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
    /// Why the row has no figure when that is not a failure: `off` (the
    /// admin switched its benchmark off, `AiEndpoint::benchmark`) or
    /// `no_speed` (it answered and said no speed).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    /// The row is on a hosted API and measured: each run is billed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub billed: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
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

/// One LLM benchmark: one model row. Every row gets its own item, because
/// rows are separate backends now — a second box is exactly the thing an
/// admin adds to make indexing faster, and the dashboard has to say whether
/// it is any faster (llm-rows-in-benchmarks-2026-09-21.md). It is measured
/// through the row's own client (`LlmClient::measure`), whichever family.
///
/// Whether a row is measured is the row's own switch (`AiEndpoint::benchmark`,
/// chat-features-2026-10-22.md X); its default is off for a row on a hosted
/// API, which bills each run. A row switched off is still an item, saying so.
#[derive(Clone)]
struct LlmBenchmarkConfig {
    /// `llm:<row id>`; the row id is stable, so a persisted result still
    /// matches its row after a restart.
    key: String,
    /// `<model> @ <group>`, or the row's own label when it has one.
    label: String,
    enabled: bool,
    /// The admin switched the row's benchmark off.
    off: bool,
    /// Measured on a hosted API: billed.
    billed: bool,
    row: crate::common::config::LlmModel,
    detail: String,
}

/// The item every dashboard shows when no row can be benchmarked, so the
/// empty slot explains itself instead of just being missing.
const LLM_PLACEHOLDER_KEY: &str = "llm";

#[derive(Clone)]
struct EmbeddingBenchmarkConfig {
    enabled: bool,
    settings: embedding_native::EmbeddingSettings,
    selections: Vec<native_binaries::NativeBinarySelection>,
    backend_state_dir: Option<PathBuf>,
    detail: String,
}

#[derive(Clone)]
struct OcrBenchmarkConfig {
    enabled: bool,
    base_url: String,
    /// The OCR's device setting, sent with each call.
    device: String,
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
/// The transcription, through the whisper service of the endpoint table.
struct WhisperBenchmarkConfig {
    enabled: bool,
    base_url: String,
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
    /// The rows of the heavy services (speech, separation, generation).
    heavy: Vec<heavy::HeavyBenchmark>,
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

/// The last measurements of the AI services, and which run of them is the
/// current one: a settings change starts another, and the older stops
/// publishing.
#[derive(Default)]
pub struct StartupBenchmarks {
    snapshot: std::sync::RwLock<StartupBenchmarksSnapshot>,
    generation: std::sync::atomic::AtomicU64,
}

impl StartupBenchmarks {
    /// The last published measurements.
    pub fn snapshot(&self) -> Option<StartupBenchmarksSnapshot> {
        self.snapshot.read().ok().map(|snapshot| snapshot.clone())
    }
}

fn benchmark_run_is_current(benchmarks: &StartupBenchmarks, run_id: u64) -> bool {
    benchmarks.generation.load(Ordering::SeqCst) == run_id
}

fn publish_benchmark_snapshot(
    benchmarks: &StartupBenchmarks,
    run_id: u64,
    snapshot: &StartupBenchmarksSnapshot,
) -> bool {
    if !benchmark_run_is_current(benchmarks, run_id) {
        return false;
    }

    if let Ok(mut cache) = benchmarks.snapshot.write() {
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

/// The services measured by one item each, by what they do: the service of
/// the endpoint table, and the key of its item.
const SERVICE_ITEMS: [(&str, &str); 4] =
    [("yomitoku", "yomitoku"), ("face", "face_detection"), ("clip", PHOTO_EMBEDDING_BENCHMARK_KEY), ("whisper", "whisper")];

/// The key of the item that measures a row of the endpoint table: an LLM row
/// has its own (`llm:<id>`), a heavy service's row its own (heavy.rs), the
/// other services one each (`SERVICE_ITEMS`). `index` is the row's place in
/// the table. None for a row nothing measures.
pub fn row_item_key(row: &AiEndpoint, index: usize) -> Option<String> {
    if row.model.is_some() {
        return row.id.as_ref().map(|id| format!("llm:{id}"));
    }
    if heavy::measures(row) {
        return Some(heavy::item_key(row, index));
    }
    SERVICE_ITEMS.iter().find(|(service, _)| *service == row.service).map(|(_, key)| key.to_string())
}

/// One benchmark item per model row, the chat default first so the model
/// people actually talk to is measured before the rest of the table
/// (llm-model-rows-2026-09-20.md).
fn resolve_llm_configs(app: &Settings) -> Vec<LlmBenchmarkConfig> {
    use crate::common::config::RowReach;
    let models = app.llm_models();
    let mut rows: Vec<&crate::common::config::LlmModel> = models.iter().collect();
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
                enabled: row.benchmark && !row.url.trim().is_empty() && !row.model.trim().is_empty(),
                off: !row.benchmark,
                billed: row.benchmark && row.reach() == RowReach::HostedApi,
                row: row.clone(),
                detail: format!("{} · prompt \"Hi\"", row.url),
            }
        })
        .collect()
}

/// Why the LLM slot is empty, for the placeholder item.
fn llm_placeholder_detail() -> String {
    "no chat model row is configured".to_string()
}

/// Whether the admin switched the benchmark off on the endpoint row of
/// `service` (a service with no row has nothing to switch).
fn switched_off(app: &Settings, service: &str) -> bool {
    app.ai_endpoints
        .iter()
        .find(|row| row.service == service)
        .is_some_and(|row| !crate::common::ai_backends::benchmarks(row))
}

fn resolve_embedding_config(app: &Settings) -> EmbeddingBenchmarkConfig {
    let settings = embedding_native::EmbeddingSettings::from_env();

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
    let enabled = (via_server || !selections.is_empty()) && app.ai_processing_enabled;
    EmbeddingBenchmarkConfig {
        enabled,
        selections,
        backend_state_dir: backend_runtime::state_dir_from_env("AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR"),
        detail: format!(
            "RAG-AI embedding · model {} · local llama.cpp{}",
            settings.model,
            if native_binaries::llama_embedding_server_url().is_some() {
                " server"
            } else {
                ""
            }
        ),
        settings,
    }
}

/// Where `service` runs: the endpoint table as the rest of the backend reads
/// it (the settings DB over the environment). OCR and face read the
/// environment alone, so a row changed in the settings screen was not the
/// one benchmarked (PA-135).
fn ai_worker_url(state: &AppContext, service: &str) -> String {
    state
        .settings
        .current()
        .ai_endpoints
        .iter()
        .find(|endpoint| endpoint.service == service)
        .map(|endpoint| endpoint.url.clone())
        .unwrap_or_default()
}

fn resolve_ocr_config(state: &AppContext, app: &Settings) -> OcrBenchmarkConfig {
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
    let enabled = app.yomitoku_ocr_enabled && internal_token_ok && !switched_off(app, "yomitoku");
    let detail = if internal_token_ok {
        "benchmarks/OCR.jpg".to_string()
    } else {
        "internal token is not configured".to_string()
    };
    OcrBenchmarkConfig {
        enabled,
        base_url: ai_worker_url(state, "yomitoku"),
        device: app.ai_ocr_device.clone(),
        detail,
        sample_path: sample_path("benchmarks/OCR.jpg"),
    }
}

fn resolve_face_config(state: &AppContext, app: &Settings) -> FaceBenchmarkConfig {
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
    let enabled = app.photo_face_detection_enabled && internal_token_ok && !switched_off(app, "face");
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

fn resolve_photo_embedding_config(state: &AppContext) -> PhotoEmbeddingBenchmarkConfig {
    let internal_token_ok = state
        .ai_internal_token
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .is_some();
    let app = state.settings.current().in_effect();
    let wanted = app.photo_semantic_search_enabled || app.photo_similarity_detection_enabled;
    let base_url = ai_worker_url(state, "clip");
    let detail = if !internal_token_ok {
        "internal token is not configured".to_string()
    } else {
        format!("model {}", crate::common::photo_embedding::model_id())
    };
    PhotoEmbeddingBenchmarkConfig {
        enabled: wanted && internal_token_ok && !base_url.trim().is_empty() && !switched_off(&app, "clip"),
        base_url,
        detail,
    }
}

fn resolve_image_upscale_config(app: &Settings) -> ImageUpscaleBenchmarkConfig {
    let sample_path = sample_path("benchmarks/upscale.jpg");
    let enabled = app.image_upscale_offered() && sample_path.exists();
    let model_id = default_image_upscale_model_id().to_string();
    ImageUpscaleBenchmarkConfig {
        enabled,
        model_id: model_id.clone(),
        detail: format!("benchmarks/upscale.jpg · model {}", model_id),
        sample_path,
    }
}

/// The whisper row of the table, measured while transcription is on (a
/// table without one has no whisper to measure, AR-40).
fn resolve_whisper_config(app: &Settings) -> WhisperBenchmarkConfig {
    let row = crate::common::config::endpoints_for_service(&app.ai_endpoints, "whisper").into_iter().next();
    WhisperBenchmarkConfig {
        enabled: app.whisper_transcription_enabled && row.as_ref().is_some_and(crate::common::ai_backends::benchmarks),
        base_url: row.map(|row| row.url).unwrap_or_default(),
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
            reason: llm.off.then(|| "off".to_string()),
            billed: llm.billed.then_some(true),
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
            reason: None,
            billed: None,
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
        reason: None,
        billed: None,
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
        reason: None,
        billed: None,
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
        reason: None,
        billed: None,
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
        reason: None,
        billed: None,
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
        reason: None,
        billed: None,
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
        binary: None,
        backend: None,
        duration_ms: None,
        metric_label: None,
        metric_value: None,
        detail: Some(whisper.detail.clone()),
        error: None,
        reason: None,
        billed: None,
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
            "AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR"
        ) {
            return record.device.or(Some(record.backend));
        }
    }
    backend_label_from_selection_and_state(
        config.selections.first(),
        config.backend_state_dir.as_deref(),
    )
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

/// One image done in `duration_ms`, as images a second: what the settings'
/// table shows for a service that reads images (OCR, faces). A result with
/// only a time read there as not measured.
fn images_per_second(duration_ms: u64, detail: Option<String>) -> BenchmarkResult {
    result_with_metric(duration_ms, "images/s", (duration_ms > 0).then(|| 1000.0 / duration_ms as f64), detail)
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
        section
            .get("error")
            .and_then(Value::as_str)
            .is_none_or(|value| value.trim().is_empty())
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
    purpose: &str,
    part: WorkerPart,
    ocr_device: Option<&str>,
    timeout: Duration,
    poll_interval: Duration,
) -> Result<(), String> {
    let base_url = base_url.trim().trim_end_matches('/');
    if base_url.is_empty() {
        return Err("AI worker base URL is empty".to_string());
    }
    // ensure_loaded=true asks the worker to actually load its models and
    // report verified devices; plain status polls leave them unloaded so the
    // worker can keep VRAM free between requests.
    let service = crate::common::ai_service_client::AiService::new(client.clone(), base_url);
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
        use crate::common::ai_service_client::ProbeOutcome;
        match service.probe_with(true, ocr_device, remaining).await.outcome {
            ProbeOutcome::Answered(payload) => {
                if ai_worker_payload_is_ready(&payload, part) {
                    tracing::info!(purpose, "AI worker is ready");
                    return Ok(());
                }
                last_error = Some(format!("AI worker status is not ready yet: {}", ai_worker_status_summary(&payload)));
            }
            // A rejected token will not fix itself by waiting: fail the item
            // now instead of polling until the deadline.
            ProbeOutcome::Refused(status, detail)
                if status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN =>
            {
                return Err(format!("{purpose}: AI worker rejected the internal token (HTTP {}: {detail})", status.as_u16()));
            }
            ProbeOutcome::Refused(status, detail) => last_error = Some(format!("HTTP {}: {detail}", status.as_u16())),
            // An answer past the status limit is not waited out: the item
            // fails now (SE-60).
            ProbeOutcome::Unreadable(error) => return Err(format!("{purpose}: AI worker status is unreadable: {error}")),
            ProbeOutcome::Down(error) => last_error = Some(format!("AI worker status request failed: {error}")),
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

/// One short generation on the row (`LlmClient::measure`), a missing
/// Ollama model pulled first so the benchmark does not fail on it.
async fn run_llm_benchmark(
    models: &crate::common::llm::ModelCatalog<crate::common::ollama::Pulls>,
    client: &crate::common::llm::LlmClient,
) -> Result<BenchmarkResult, String> {
    let measured = client.measure(models, "Hi", Duration::from_secs(120)).await?;
    Ok(result_with_metric(
        measured.duration_ms,
        "tokens/sec",
        measured.tokens_per_second,
        measured.tokens.map(|tokens| format!("{tokens} tokens")),
    ))
}

async fn run_embedding_benchmark(
    client: &reqwest::Client,
    config: &EmbeddingBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    let unique_sentence = format!("RAG-AI startup benchmark sentence {}", Uuid::new_v4());
    let texts = vec![unique_sentence.clone()];
    // Warm up the embedding path once so lazy initialization does not affect the measured run.
    embedding_native::embed_texts(client, &config.selections, &config.settings, &texts).await?;
    let started = Instant::now();
    let (_, report) =
        embedding_native::embed_texts_with_report(client, &config.selections, &config.settings, &texts)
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
    state: &AppContext,
    config: &OcrBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    wait_for_ai_worker_ready(
        &state.clients.ai,
        &config.base_url,
        "OCR benchmark",
        WorkerPart::Ocr,
        Some(&config.device),
        Duration::from_secs(DEFAULT_AI_WORKER_READY_TIMEOUT_SECONDS),
        Duration::from_secs(DEFAULT_AI_WORKER_READY_POLL_SECONDS),
    )
    .await?;

    let image_bytes = fs::read(&config.sample_path)
        .await
        .map_err(|error| format!("failed to read {}: {}", config.sample_path.display(), error))?;
    let service = crate::common::ai_service_client::AiService::new(state.clients.ai.clone(), &config.base_url);
    let ocr = || service.ocr(&image_bytes, "OCR.jpg", "image/jpeg", &config.device, Duration::from_secs(120));
    // Warm up the OCR worker once so model download / lazy initialization does
    // not contaminate the measured benchmark.
    ocr().await?;
    let started = Instant::now();
    let body = ocr().await?;
    let duration_ms = started.elapsed().as_millis() as u64;
    let mut result = images_per_second(duration_ms, Some("benchmarks/OCR.jpg (2nd request)".to_string()));
    // The OCR response reports which device actually served the request.
    result.backend = body
        .get("device")
        .and_then(Value::as_str)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty() && value != "none" && value != "disabled");
    Ok(result)
}

async fn fetch_ai_worker_face_device(state: &AppContext, base_url: &str) -> Option<String> {
    let payload = crate::common::ai_service_client::AiService::new(state.clients.ai.clone(), base_url)
        .status(false, None, Duration::from_secs(10))
        .await
        .ok()?;
    payload
        .get("face")
        .and_then(|face| face.get("device"))
        .and_then(Value::as_str)
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty() && value != "none" && value != "disabled")
}

async fn run_face_benchmark(
    state: &AppContext,
    config: &FaceBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    wait_for_ai_worker_ready(
        &state.clients.ai,
        &config.base_url,
        "face benchmark",
        WorkerPart::Face,
        None,
        Duration::from_secs(DEFAULT_AI_WORKER_READY_TIMEOUT_SECONDS),
        Duration::from_secs(DEFAULT_AI_WORKER_READY_POLL_SECONDS),
    )
    .await?;

    let image_bytes = fs::read(&config.sample_path)
        .await
        .map_err(|error| format!("failed to read {}: {}", config.sample_path.display(), error))?;
    let service = crate::common::ai_service_client::AiService::new(state.clients.ai.clone(), &config.base_url);
    let image = [crate::common::ai_service_client::ImageInput { bytes: &image_bytes, frame_ms: Some(0) }];
    let faces = || service.faces::<Value>(&image, Duration::from_secs(120));
    // Warm up the face worker once so model download / lazy initialization
    // does not contaminate the measured benchmark.
    faces().await?;
    let started = Instant::now();
    let reply = faces().await?;
    let duration_ms = started.elapsed().as_millis() as u64;
    if let Some(error) = reply.first().and_then(|result| result.get("error")).and_then(Value::as_str) {
        return Err(error.to_string());
    }
    let mut result = images_per_second(duration_ms, Some("benchmarks/Face.jpg (2nd request)".to_string()));
    // The analyze response carries no device info; the worker status reports
    // which execution provider the face models actually loaded on.
    result.backend = fetch_ai_worker_face_device(state, &config.base_url).await;
    Ok(result)
}

/// The encoder behind the photo search, measured the way a search uses it —
/// and checked against the collection it has to fill.
///
/// The worker reports its model's vector width only once the model is loaded;
/// a width that differs from the `photo_clip_v1` collection means every
/// publish will fail, which is worth saying at start rather than per photo.
async fn run_photo_embedding_benchmark(
    state: &AppContext,
    config: &PhotoEmbeddingBenchmarkConfig,
) -> Result<BenchmarkResult, String> {
    let base_url = config.base_url.trim().trim_end_matches('/').to_string();
    wait_for_ai_worker_ready(
        &state.clients.ai,
        &base_url,
        "photo embedding benchmark",
        WorkerPart::Worker,
        None,
        Duration::from_secs(DEFAULT_AI_WORKER_READY_TIMEOUT_SECONDS),
        Duration::from_secs(DEFAULT_AI_WORKER_READY_POLL_SECONDS),
    )
    .await?;
    let service = crate::common::ai_service_client::AiService::new(state.clients.ai.clone(), &base_url);
    let queries: Vec<String> = PHOTO_EMBEDDING_BENCHMARK_QUERIES.iter().map(|query| query.to_string()).collect();
    let encode = || service.encode_text(&queries, Duration::from_secs(120));
    // The first request loads the model; only the second is the search's cost.
    encode().await?;
    let started = Instant::now();
    let encoded = encode().await?;
    let duration_ms = started.elapsed().as_millis() as u64;
    if encoded.vectors.len() != PHOTO_EMBEDDING_BENCHMARK_QUERIES.len() {
        return Err(format!(
            "encode-text returned {} vectors for {} queries",
            encoded.vectors.len(),
            PHOTO_EMBEDDING_BENCHMARK_QUERIES.len()
        ));
    }

    let worker = fetch_ai_worker_image_embedding(state, &base_url).await;
    let collection = state.qdrant.photo_collection();
    let collection_size = state.qdrant.collection_vector_size(collection).await.ok().flatten();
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

async fn fetch_ai_worker_image_embedding(state: &AppContext, base_url: &str) -> WorkerImageEmbedding {
    crate::common::ai_service_client::AiService::new(state.clients.ai.clone(), base_url)
        .status(false, None, Duration::from_secs(10))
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
/// One transcription of the sample by the whisper service, as the index
/// asks for one: the audio cut out to 16 kHz mono FLAC
/// (`extract_audio_for_transcription`), the service's model loaded first (the
/// index's batch loads it before its items), then the file sent
/// (`transcribe_via_whisper_service`: beam 5 and the degeneration check are
/// the service's own). The clock runs over the transcription only; the model
/// is unloaded after.
async fn run_whisper_benchmark(state: &AppContext, config: &WhisperBenchmarkConfig) -> Result<BenchmarkResult, String> {
    if !config.sample_path.exists() {
        return Err(format!("whisper sample not found: {}", config.sample_path.display()));
    }
    let service = crate::common::ai_service_client::AiService::new(state.clients.ai.clone(), &config.base_url);
    let audio = crate::common::scratch::ScratchPath::new(
        crate::common::scratch::work_dir("benchmarks").join(format!("whisper-{}.flac", Uuid::new_v4())),
    );
    crate::common::transcription::extract_audio_for_transcription(
        &config.sample_path,
        audio.path(),
        None,
        crate::common::arbiter::media::MediaJobClass::Index,
    )
    .await?;
    let sound_seconds = crate::common::media_probe::probe_media(audio.path()).await.and_then(|probe| probe.duration);
    service.load(None, Duration::from_secs(600)).await?;
    let started = Instant::now();
    let transcription =
        crate::common::transcription::transcribe_via_whisper_service(&state.clients.ai, &config.base_url, audio.path(), "transcript.flac").await;
    let elapsed = started.elapsed();
    let _ = service.unload(Duration::from_secs(120)).await;
    let transcription = transcription?;
    let mut result = heavy::real_time(elapsed, sound_seconds);
    // The service names the binary its whisper-server runs (a label with a
    // path in it), or, after its fallback to the CLI, the device the run used.
    if transcription.device.contains('/') {
        result.backend = ["cuda", "hip", "vulkan"].into_iter().find(|family| transcription.device.contains(family)).map(str::to_string).or(Some("cpu".to_string()));
        result.binary = Some(transcription.device);
    } else {
        result.backend = Some(transcription.device).filter(|device| !device.is_empty());
        result.binary = Some(transcription.provider).filter(|provider| !provider.is_empty());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A service that reads one image says how many a second it reads, so the
    /// settings' table shows a figure and not "not measured".
    #[test]
    fn an_image_reader_is_measured_in_images_a_second() {
        let result = images_per_second(250, None);
        assert_eq!((result.metric_label.as_deref(), result.metric_value), (Some("images/s"), Some(4.0)));
        assert_eq!(images_per_second(0, None).metric_value, None);
    }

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
    async fn an_llm_benchmark_pulls_a_missing_model_before_the_chat() {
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

        let rows = crate::common::config::parse_ai_endpoints(
            &json!([{"service": "ollama", "url": format!("http://{addr}"), "group": "gpu1", "model": "llama3.2:3b"}]).to_string(),
        );
        let row = crate::common::config::llm_models(&rows, &Default::default()).remove(0);
        let http = crate::common::llm::LlmHttp { ai: reqwest::Client::new(), external: reqwest::Client::new() };
        let client = crate::common::llm::LlmClient::new(&row, &http);

        let result = run_llm_benchmark(&Default::default(), &client)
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

        let client = crate::common::http::Clients::new(Some("test-token"), None).unwrap().ai;
        let result = wait_for_ai_worker_ready(
            &client,
            &format!("http://{}", addr),
            "OCR benchmark",
            WorkerPart::Ocr,
            Some("auto"),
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
        // A run that answered and gave no speed is not a failure; it says so.
        item.reason = (result.metric_label.is_some() && result.metric_value.is_none()).then(|| "no_speed".to_string());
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

fn build_resolved_benchmarks(state: &AppContext) -> ResolvedBenchmarks {
    // A service with no row in the table is not there to measure (AR-40).
    let app = state.settings.current().in_effect();
    let llms = resolve_llm_configs(&app);
    let placeholder_detail = llm_placeholder_detail();
    let embedding = resolve_embedding_config(&app);
    let ocr = resolve_ocr_config(state, &app);
    let face = resolve_face_config(state, &app);
    let photo_embedding = resolve_photo_embedding_config(state);
    let image_upscale = resolve_image_upscale_config(&app);
    let whisper = resolve_whisper_config(&app);
    let mut snapshot = seed_snapshot(
        &llms,
        &placeholder_detail,
        &embedding,
        &ocr,
        &face,
        &photo_embedding,
        &image_upscale,
        &whisper,
    );
    let heavy = heavy::resolve(&app);
    snapshot.items.extend(heavy.iter().map(heavy::seed_item));
    // A row the admin switched off says so, where it has an item.
    for (service, key) in SERVICE_ITEMS {
        if switched_off(&app, service) {
            update_item(&mut snapshot, key, |item| item.reason = Some("off".to_string()));
        }
    }
    ResolvedBenchmarks {
        snapshot,
        llms,
        embedding,
        ocr,
        face,
        photo_embedding,
        image_upscale,
        whisper,
        heavy,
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

/// The persisted result for exactly these inputs, if it is still fresh.
fn load_persisted_benchmarks(state: &AppContext, signature: &str) -> Option<StartupBenchmarksSnapshot> {
    let raw = state.system.get_system_param(PERSISTED_SNAPSHOT_KEY)
        .ok()
        .flatten()?;
    let persisted: PersistedBenchmarks = serde_json::from_str(&raw).ok()?;
    if persisted.signature != signature || persisted.snapshot.status != "complete" {
        return None;
    }
    if crate::common::util::unix_now_secs().saturating_sub(persisted.saved_at) > PERSISTED_SNAPSHOT_TTL.as_secs() {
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

fn persist_benchmarks(state: &AppContext, signature: &str, snapshot: &StartupBenchmarksSnapshot) {
    let persisted = PersistedBenchmarks {
        signature: signature.to_string(),
        saved_at: crate::common::util::unix_now_secs(),
        snapshot: snapshot.clone(),
    };
    let Ok(raw) = serde_json::to_string(&persisted) else {
        return;
    };
    if let Err(error) = state.system.set_system_param(PERSISTED_SNAPSHOT_KEY.to_string(), raw)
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
pub fn spawn_startup_benchmarks(state: AppContext, benchmarks: Arc<StartupBenchmarks>) {
    let resolved = build_resolved_benchmarks(&state);
    let run_id = benchmarks.generation.fetch_add(1, Ordering::SeqCst) + 1;
    let mode = startup_benchmarks_mode();
    // The workers' URLs too: a moved OCR / face / CLIP endpoint is measured
    // again (PA-135).
    let signature = serde_json::to_string(&(
        &resolved.snapshot,
        &resolved.ocr.base_url,
        &resolved.face.base_url,
        &resolved.photo_embedding.base_url,
        &resolved.whisper.base_url,
        resolved.heavy.iter().map(|item| item.base_url.as_str()).collect::<Vec<_>>(),
    ))
    .unwrap_or_default();

    if mode == StartupBenchmarksMode::Off {
        let mut snapshot = resolved.snapshot.clone();
        snapshot.status = "skipped".to_string();
        let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
        tracing::info!("startup benchmarks disabled (RAG_STARTUP_BENCHMARKS=off)");
        return;
    }
    if mode == StartupBenchmarksMode::Auto {
        if let Some(persisted) = load_persisted_benchmarks(&state, &signature) {
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &persisted);
            tracing::info!(
                items = persisted.items.len(),
                "startup benchmarks: reusing persisted results (models and endpoints unchanged)"
            );
            return;
        }
    }
    let _ = publish_benchmark_snapshot(&benchmarks, run_id, &resolved.snapshot);

    tokio::spawn(async move {
        let mut snapshot = resolved.snapshot.clone();

        // One row at a time: two of these on one GPU would measure each
        // other. The model is unloaded afterwards so a table of rows does
        // not leave a table of resident models behind.
        for llm in &resolved.llms {
            if !llm.enabled {
                continue;
            }
            if !benchmark_run_is_current(&benchmarks, run_id) {
                return;
            }
            set_item_running(&mut snapshot, &llm.key);
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
            // Free the VRAM the benchmark just filled: a table of rows on one
            // machine would otherwise leave every model resident until its
            // server's own timer expires, at startup, right when the index
            // worker wants the GPU.
            let client = crate::common::llm::LlmClient::new(&llm.row, &crate::common::llm::LlmHttp::of(&state.clients));
            match run_llm_benchmark(&state.llm_models, &client).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, &llm.key, result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, &llm.key, error);
                }
            }
            client.unload().await;
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
        }

        if resolved.embedding.enabled {
            if !benchmark_run_is_current(&benchmarks, run_id) {
                return;
            }
            set_item_running(&mut snapshot, RAG_EMBEDDING_BENCHMARK_KEY);
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
            match run_embedding_benchmark(&state.clients.support, &resolved.embedding).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, RAG_EMBEDDING_BENCHMARK_KEY, result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, RAG_EMBEDDING_BENCHMARK_KEY, error);
                }
            }
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
        }

        if resolved.ocr.enabled {
            if !benchmark_run_is_current(&benchmarks, run_id) {
                return;
            }
            set_item_running(&mut snapshot, "yomitoku");
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
            match run_ocr_benchmark(&state, &resolved.ocr).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, "yomitoku", result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, "yomitoku", error);
                }
            }
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
        }

        if resolved.face.enabled {
            if !benchmark_run_is_current(&benchmarks, run_id) {
                return;
            }
            set_item_running(&mut snapshot, "face_detection");
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
            match run_face_benchmark(&state, &resolved.face).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, "face_detection", result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, "face_detection", error);
                }
            }
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
        }

        if resolved.photo_embedding.enabled {
            if !benchmark_run_is_current(&benchmarks, run_id) {
                return;
            }
            set_item_running(&mut snapshot, PHOTO_EMBEDDING_BENCHMARK_KEY);
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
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
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
        }

        if resolved.image_upscale.enabled {
            if !benchmark_run_is_current(&benchmarks, run_id) {
                return;
            }
            set_item_running(&mut snapshot, "image_upscale");
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
            match run_image_upscale_benchmark(&resolved.image_upscale).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, "image_upscale", result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, "image_upscale", error);
                }
            }
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
        }

        if resolved.whisper.enabled {
            if !benchmark_run_is_current(&benchmarks, run_id) {
                return;
            }
            set_item_running(&mut snapshot, "whisper");
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
            match run_whisper_benchmark(&state, &resolved.whisper).await {
                Ok(result) => {
                    set_item_success(&mut snapshot, "whisper", result);
                }
                Err(error) => {
                    set_item_error(&mut snapshot, "whisper", error);
                }
            }
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
        }

        for item in resolved.heavy.iter().filter(|item| item.enabled) {
            if !benchmark_run_is_current(&benchmarks, run_id) {
                return;
            }
            set_item_running(&mut snapshot, &item.key);
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
            match heavy::run(&state, item).await {
                Ok(result) => set_item_success(&mut snapshot, &item.key, result),
                Err(error) => set_item_error(&mut snapshot, &item.key, error),
            }
            let _ = publish_benchmark_snapshot(&benchmarks, run_id, &snapshot);
        }

        if !benchmark_run_is_current(&benchmarks, run_id) {
            return;
        }
        snapshot.status = "complete".to_string();
        if publish_benchmark_snapshot(&benchmarks, run_id, &snapshot) && !has_failed_item(&snapshot) {
            persist_benchmarks(&state, &signature, &snapshot);
        }
    });
}

#[cfg(test)]
mod readiness_tests {
    use super::*;
    use serde_json::json;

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
        let state = crate::api::test_support::test_chat();
        let mut config = state.settings.stored();
        config.ai_endpoints = Some(crate::common::config::parse_ai_endpoints(
            &json!([
                {"service": "yomitoku", "url": "http://ocr.example:7001", "group": "gpu1"},
                {"service": "face", "url": "http://face.example:7002", "group": "gpu1"}
            ])
            .to_string(),
        ));
        state.settings.save(&config).unwrap();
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

    fn state_with_token() -> AppContext {
        let mut state = crate::api::test_support::test_chat();
        state.app.ai_internal_token = Some("token".to_string());
        state.app.clone()
    }

    /// A sample file in the temp directory, removed when the test is done
    /// (it was left there, one for each run).
    fn sample_file(name: &str) -> crate::common::scratch::ScratchPath {
        let path = std::env::temp_dir().join(format!("se60-{}-{name}", std::process::id()));
        std::fs::write(&path, b"x").unwrap();
        crate::common::scratch::ScratchPath::new(path)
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
            "test",
            WorkerPart::Worker,
            None,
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
        let ocr_sample = sample_file("ocr.jpg");
        let config = OcrBenchmarkConfig {
            enabled: true,
            base_url: server.url.clone(),
            device: "auto".to_string(),
            detail: String::new(),
            sample_path: ocr_sample.path().to_path_buf(),
        };
        let result = endless_server::within(run_ocr_benchmark(&state, &config)).await;
        assert!(matches!(&result, Err(error) if error.contains("larger than")));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);

        let server = endless_server::serve_worker(
            r#"{"status":"ok","face":{"provider":"cpu","loaded":true}}"#,
        )
        .await;
        let face_sample = sample_file("face.jpg");
        let config = FaceBenchmarkConfig {
            enabled: true,
            base_url: server.url.clone(),
            detail: String::new(),
            sample_path: face_sample.path().to_path_buf(),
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
        let device = endless_server::within(fetch_ai_worker_face_device(&state, &server.url)).await;
        assert_eq!(device, None);
        server.assert_read_at_most(AI_STATUS_MAX_BYTES);

        let server = endless_server::serve().await;
        let embedding =
            endless_server::within(fetch_ai_worker_image_embedding(&state, &server.url)).await;
        assert_eq!(embedding, WorkerImageEmbedding::default());
        server.assert_read_at_most(AI_STATUS_MAX_BYTES);
    }
}


#[cfg(test)]
mod switch_tests {
    use super::*;
    use crate::common::config::parse_ai_endpoints;

    fn settings(rows: serde_json::Value) -> Settings {
        Settings { ai_endpoints: parse_ai_endpoints(&rows.to_string()), ..Settings::default() }
    }

    /// chat-features-2026-10-22.md X: every row is measured by its own
    /// switch. A row on a hosted API is off unless switched on, and then it
    /// says it is billed; a local row is on unless switched off, and says so.
    #[test]
    fn a_row_is_measured_by_its_switch_and_says_why_not() {
        let app = settings(serde_json::json!([
            {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "gpu1", "model": "local", "id": "local"},
            {"service": "ollama", "url": "http://127.0.0.1:11434", "group": "gpu1", "model": "quiet", "id": "quiet", "benchmark": false},
            {"service": "openai", "url": "https://api.openai.com/v1", "group": "cloud", "model": "gpt", "id": "paid"},
            {"service": "anthropic", "url": "https://api.anthropic.com", "group": "cloud", "model": "claude", "id": "billed", "benchmark": true},
        ]));
        let configs = resolve_llm_configs(&app);
        let by = |id: &str| configs.iter().find(|config| config.key == format!("llm:{id}")).unwrap();
        let flags = |id: &str| (by(id).enabled, by(id).off, by(id).billed);
        assert_eq!(flags("local"), (true, false, false));
        assert_eq!(flags("quiet"), (false, true, false));
        assert_eq!(flags("paid"), (false, true, false), "a hosted API is off by default");
        assert_eq!(flags("billed"), (true, false, true), "switched on, it is measured and billed");
        assert_eq!(configs.len(), 4, "a row switched off is still an item");
    }

    /// A run that answered and gave no speed says `no_speed`, not an error;
    /// one that gave a speed has no reason.
    #[test]
    fn a_run_without_a_speed_says_so() {
        let mut snapshot = StartupBenchmarksSnapshot {
            status: "running".into(),
            items: ["a", "b"]
                .iter()
                .map(|key| serde_json::from_value(serde_json::json!({"key": key, "enabled": true, "status": "running"})).unwrap())
                .collect(),
        };
        set_item_success(&mut snapshot, "a", result_with_metric(900, "tokens/sec", None, None));
        set_item_success(&mut snapshot, "b", result_with_metric(900, "tokens/sec", Some(31.0), None));
        assert_eq!((snapshot.items[0].status.as_str(), snapshot.items[0].reason.as_deref()), ("operational", Some("no_speed")));
        assert_eq!(snapshot.items[1].reason, None);
    }
}
