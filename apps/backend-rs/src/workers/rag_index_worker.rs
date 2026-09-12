use crate::common::backend_runtime;
use crate::common::config::DEFAULT_AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS;
use crate::common::embedding_native;
use crate::common::media_types;
use crate::common::native_binaries;
use crate::workers::task_queue::Task;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use chrono::Utc;
use futures::StreamExt;
use image::ImageFormat;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::fs;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use uuid::Uuid;

const DEFAULT_INTERNAL_API_URL: &str = "http://127.0.0.1:3000/api/v1/internal";
const DEFAULT_QDRANT_URL: &str = "http://127.0.0.1:6333";
const DEFAULT_COLLECTION_NAME: &str = "rag_units_v3";
const DEFAULT_VECTOR_SIZE: usize = 1024;
const DEFAULT_EMBEDDING_NATIVE_MODEL: &str = "ggml-org/bge-m3-Q8_0-GGUF:Q8_0";
const DEFAULT_EMBEDDING_NATIVE_THREADS: usize = 4;
const DEFAULT_EMBEDDING_NATIVE_CONTEXT: usize = 8192;
const DEFAULT_EMBEDDING_NATIVE_BATCH: usize = 8192;
const DEFAULT_EMBEDDING_NATIVE_UBATCH: usize = 8192;
const DEFAULT_EMBEDDING_NATIVE_GPU_LAYERS: usize = 999;
const DEFAULT_YOMITOKU_SERVICE_URL: &str = "http://127.0.0.1:8601";
const DEFAULT_OLLAMA_CHAT_MODEL: &str = "llama3.2:3b";
const DEFAULT_OLLAMA_VISION_MODEL: &str = "llava:7b";
const DEFAULT_WHISPER_CPP_BIN: &str = "whisper-cli";
const DEFAULT_WHISPER_CPP_THREADS: usize = 4;
const DEFAULT_WHISPER_CPP_MAX_LEN: usize = 0;
/// whisper-server defaults to greedy sampling (beam_size = -1), which
/// collapses long Japanese audio into a repeated hallucinated phrase.
/// Match whisper-cli's default beam search instead.
const DEFAULT_WHISPER_CPP_BEAM_SIZE: usize = 5;
const INDEX_QUEUE_NAME: &str = "tasks:rag_index";
const DELETE_QUEUE_NAME: &str = "tasks:rag_delete";
const DEFAULT_AI_INDEX_MAX_IMAGE_PIXELS: u64 = 1_572_864;
const DEFAULT_PDFTOTEXT_TIMEOUT_SECONDS: u64 = 60;
const DEFAULT_SOFFICE_TIMEOUT_SECONDS: u64 = 60;
const DEFAULT_REMOTE_CONFIG_REFRESH_SECONDS: u64 = 30;
const DEFAULT_IMAGE_CAPTION_TIMEOUT_SECONDS: u64 = 180;
const DEFAULT_IMAGE_OCR_TIMEOUT_SECONDS: u64 = 300;
const DEFAULT_OLLAMA_PULL_TIMEOUT_SECONDS: u64 = 1800;
const TEXT_PAYLOAD_TRIM_LIMIT: usize = 12_000;
const TRANSCRIPTION_SAMPLE_RATE: u32 = 16_000;
const VIDEO_FIRST_FRAME_SECONDS: f64 = 5.0;

fn elapsed_ms(started: &Instant) -> u128 {
    started.elapsed().as_millis()
}

fn native_log_root() -> PathBuf {
    env_optional_string("RAG_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/var/lib/rag-system"))
        .join("logs")
        .join("native")
}

async fn collect_logged_output<R>(
    reader: R,
    label: String,
    stream_name: &'static str,
    use_stderr: bool,
) -> String
where
    R: tokio::io::AsyncRead + Unpin + Send + 'static,
{
    let mut text = String::new();
    let mut lines = BufReader::new(reader).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim_end().to_string();
        if line.is_empty() {
            continue;
        }
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(&line);
        if use_stderr {
            eprintln!("[{label}][{stream_name}] {line}");
        } else {
            println!("[{label}][{stream_name}] {line}");
        }
    }
    text
}

async fn run_command_with_live_logging(
    command: &mut Command,
    label: &str,
) -> Result<std::process::Output, String> {
    command.stdout(Stdio::piped());
    command.stderr(Stdio::piped());

    let mut child = command
        .spawn()
        .map_err(|error| format!("{label} execution failed: {error}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| format!("{label} stdout was not captured"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| format!("{label} stderr was not captured"))?;

    let stdout_task = tokio::spawn(collect_logged_output(
        stdout,
        label.to_string(),
        "stdout",
        false,
    ));
    let stderr_task = tokio::spawn(collect_logged_output(
        stderr,
        label.to_string(),
        "stderr",
        true,
    ));

    let status = child
        .wait()
        .await
        .map_err(|error| format!("{label} execution failed: {error}"))?;
    let stdout = stdout_task.await.unwrap_or_default();
    let stderr = stderr_task.await.unwrap_or_default();

    Ok(std::process::Output {
        status,
        stdout: stdout.into_bytes(),
        stderr: stderr.into_bytes(),
    })
}

async fn persist_whisper_run_log(
    source_path: &Path,
    wav_path: &Path,
    json_prefix: &Path,
    binary: &str,
    backend: &str,
    model: &str,
    threads: usize,
    max_len: usize,
    device: &str,
    status: &ExitStatus,
    stdout: &str,
    stderr: &str,
) {
    let log_dir = native_log_root().join("whisper-cpp");
    if let Err(error) = fs::create_dir_all(&log_dir).await {
        eprintln!(
            "Failed to create whisper.cpp log directory {:?}: {}",
            log_dir, error
        );
        return;
    }

    let timestamp = Utc::now();
    let log_path = log_dir.join(format!(
        "{}-{}.log",
        timestamp.format("%Y%m%dT%H%M%S%.3fZ"),
        Uuid::new_v4()
    ));
    let mut file = match fs::OpenOptions::new()
        .create(true)
        .write(true)
        .open(&log_path)
        .await
    {
        Ok(file) => file,
        Err(error) => {
            eprintln!(
                "Failed to open whisper.cpp log file {:?}: {}",
                log_path, error
            );
            return;
        }
    };

    let mut body = String::new();
    body.push_str(&format!("timestamp: {}\n", timestamp.to_rfc3339()));
    body.push_str("component: whisper.cpp\n");
    body.push_str(&format!("source_path: {}\n", source_path.display()));
    body.push_str(&format!("wav_path: {}\n", wav_path.display()));
    body.push_str(&format!("json_prefix: {}\n", json_prefix.display()));
    body.push_str(&format!("binary: {}\n", binary));
    body.push_str(&format!("backend: {}\n", backend));
    body.push_str(&format!("model: {}\n", model));
    body.push_str(&format!("threads: {}\n", threads));
    body.push_str(&format!("max_len: {}\n", max_len));
    body.push_str(&format!("device: {}\n", device));
    body.push_str(&format!("status: {}\n\n", status));
    body.push_str("stdout:\n");
    if stdout.trim().is_empty() {
        body.push_str("<empty>\n");
    } else {
        body.push_str(stdout);
        if !stdout.ends_with('\n') {
            body.push('\n');
        }
    }
    body.push_str("\nstderr:\n");
    if stderr.trim().is_empty() {
        body.push_str("<empty>\n");
    } else {
        body.push_str(stderr);
        if !stderr.ends_with('\n') {
            body.push('\n');
        }
    }
    body.push('\n');

    if let Err(error) = file.write_all(body.as_bytes()).await {
        eprintln!(
            "Failed to write whisper.cpp log file {:?}: {}",
            log_path, error
        );
        return;
    }
    let _ = file.flush().await;
    println!("whisper.cpp run log written to {}", log_path.display());
}

const TEXT_EXTENSIONS: &[&str] = &[
    "txt", "md", "markdown", "rst", "json", "toml", "yaml", "yml", "xml", "csv", "tsv", "log",
    "ini", "conf", "py", "rs", "ts", "tsx", "js", "jsx", "c", "cpp", "h", "hpp", "java", "go",
    "php", "css", "scss", "html", "sql", "sh", "ps1",
];

const DOCUMENT_EXTENSIONS: &[&str] = &[
    "pdf", "doc", "docx", "ppt", "pptx", "xls", "xlsx", "odt", "ods", "odp", "rtf",
];

#[derive(Debug, Clone)]
struct RuntimeConfig {
    internal_api_url: String,
    internal_api_token: Option<String>,
    ocr_api_url: String,
    collection_name: String,
    vector_size: usize,
    qdrant_url: String,
    qdrant_api_key: Option<String>,
    embedding: EmbeddingRuntime,
    whisper: WhisperRuntime,
    remote_config_refresh_seconds: u64,
    pdf_to_text_timeout_seconds: u64,
    soffice_timeout_seconds: u64,
}

#[derive(Debug, Clone)]
struct RemoteFlags {
    ai_processing_enabled: bool,
    image_ai_processing_enabled: bool,
    yomitoku_ocr_enabled: bool,
    whisper_transcription_enabled: bool,
    ai_index_max_image_pixels: u64,
    ai_index_video_frame_interval_seconds: u64,
    ai_index_batch_size: u64,
    /// AI endpoint table (JSON: [{service, url, group}]).
    ai_endpoints: String,
    /// Resource group the current batch runs on (set per batch; defaults to
    /// the chat Ollama endpoint's group).
    active_group: String,
    ollama_base_url: String,
    ollama_chat_model: String,
    ollama_vision_model: String,
    default_language: String,
}

impl Default for RemoteFlags {
    fn default() -> Self {
        Self {
            ai_processing_enabled: true,
            image_ai_processing_enabled: true,
            yomitoku_ocr_enabled: true,
            whisper_transcription_enabled: true,
            ai_index_max_image_pixels: DEFAULT_AI_INDEX_MAX_IMAGE_PIXELS,
            ai_index_video_frame_interval_seconds: DEFAULT_AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS,
            ai_index_batch_size: crate::common::config::DEFAULT_AI_INDEX_BATCH_SIZE,
            ai_endpoints: crate::common::config::default_ai_endpoints_json(),
            active_group: crate::common::config::chat_ollama_endpoint(None).group,
            ollama_base_url: crate::common::config::chat_ollama_endpoint(None).url,
            ollama_chat_model: DEFAULT_OLLAMA_CHAT_MODEL.to_string(),
            ollama_vision_model: DEFAULT_OLLAMA_VISION_MODEL.to_string(),
            default_language: "ja".to_string(),
        }
    }
}

#[derive(Debug, Clone)]
struct BackendClient {
    client: reqwest::Client,
    base_url: String,
    internal_token: Option<String>,
}

#[derive(Debug, Clone)]
struct EmbeddingRuntime {
    selections: Vec<native_binaries::NativeBinarySelection>,
    model: String,
    threads: usize,
    context: usize,
    batch: usize,
    ubatch: usize,
    gpu_layers: usize,
}

#[derive(Debug, Clone)]
struct QdrantClient {
    client: reqwest::Client,
    base_url: String,
    api_key: Option<String>,
    collection_name: String,
    vector_size: usize,
}

#[derive(Debug, Clone)]
struct WhisperCandidate {
    bin: String,
    selection: Option<native_binaries::NativeBinarySelection>,
}

impl WhisperCandidate {
    fn display_label(&self) -> String {
        self.selection
            .as_ref()
            .map(|selection| selection.display_label())
            .unwrap_or_else(|| self.bin.clone())
    }
}

#[derive(Debug, Clone)]
pub(crate) struct WhisperRuntime {
    enabled: bool,
    candidates: Vec<WhisperCandidate>,
    model: Option<String>,
    threads: usize,
    max_len: usize,
    beam_size: usize,
    no_gpu: bool,
    backend_state_dir: Option<PathBuf>,
}

#[derive(Debug, Clone)]
struct TempWorkspace {
    dir: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct IndexUnit {
    unit_type: String,
    modality: String,
    source_text: String,
    display_text: String,
    summary: String,
    search_text: String,
    search_role: String,
    metadata: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct DocumentTextResult {
    text: String,
    method: String,
    warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct TranscriptionChunk {
    text: String,
    start: f64,
    end: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub(crate) struct TranscriptionResult {
    text: String,
    language: String,
    provider: String,
    model: String,
    device: String,
    chunks: Vec<TranscriptionChunk>,
    warnings: Vec<String>,
}

fn env_string(name: &str, default: &str) -> String {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| default.to_string())
}

fn env_optional_string(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

fn env_bool(name: &str, default: bool) -> bool {
    std::env::var(name)
        .ok()
        .map(|value| {
            matches!(
                value.trim().to_ascii_lowercase().as_str(),
                "1" | "true" | "yes" | "on"
            )
        })
        .unwrap_or(default)
}

fn env_u64(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(default)
}

fn env_usize(name: &str, default: usize) -> usize {
    std::env::var(name)
        .ok()
        .and_then(|value| value.trim().parse::<usize>().ok())
        .filter(|value| *value > 0)
        .unwrap_or(default)
}

fn normalize_virtual_path(value: &str) -> Option<String> {
    let mut path = value.trim().replace('\\', "/");
    if path.is_empty() {
        return None;
    }
    while path.contains("//") {
        path = path.replace("//", "/");
    }
    if !path.starts_with('/') {
        path = format!("/{path}");
    }
    while path.len() > 1 && path.ends_with('/') {
        path.pop();
    }
    Some(path)
}

fn file_ext_lower(name: &str) -> String {
    Path::new(name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn is_text_extension(ext: &str) -> bool {
    TEXT_EXTENSIONS.contains(&ext.trim_start_matches('.').to_ascii_lowercase().as_str())
}

fn is_document_extension(ext: &str) -> bool {
    DOCUMENT_EXTENSIONS.contains(&ext.trim_start_matches('.').to_ascii_lowercase().as_str())
}

fn normalize_whitespace(text: &str) -> String {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\s+").expect("valid whitespace regex"))
        .replace_all(text, " ")
        .trim()
        .to_string()
}

fn trim_for_payload(text: &str, limit: usize) -> String {
    let value = text.to_string();
    if value.chars().count() <= limit {
        return value;
    }
    value.chars().take(limit).collect::<String>() + "\n...[truncated]"
}

fn trim_text_for_prompt(text: &str, limit: usize) -> String {
    normalize_whitespace(text)
        .chars()
        .take(limit)
        .collect::<String>()
}

fn model_name_suggests_vision(model_id: &str) -> bool {
    let lowered = model_id.trim().to_ascii_lowercase();
    if lowered.is_empty() {
        return false;
    }
    let compact = lowered.replace(['_', '-', '.'], "");
    [
        "llava",
        "bakllava",
        "moondream",
        "minicpm-v",
        "minicpmv",
        "qwen-vl",
        "qwenvl",
        "qwen2-vl",
        "qwen25vl",
        "qwen2.5-vl",
        "gemma3",
        "vision",
        "vlm",
    ]
    .iter()
    .any(|hint| lowered.contains(hint) || compact.contains(&hint.replace(['-', '.'], "")))
}

fn ollama_values_include_vision(values: Option<&Value>) -> bool {
    match values {
        Some(Value::Array(items)) => items.iter().any(|value| {
            value
                .as_str()
                .map(|text| text.trim().eq_ignore_ascii_case("vision"))
                .unwrap_or(false)
        }),
        Some(Value::String(text)) => text.trim().eq_ignore_ascii_case("vision"),
        _ => false,
    }
}

fn ollama_show_response_supports_images(show_data: &Value) -> bool {
    let Some(obj) = show_data.as_object() else {
        return false;
    };

    if obj
        .get("projector_info")
        .and_then(Value::as_object)
        .map(|projector| !projector.is_empty())
        .unwrap_or(false)
    {
        return true;
    }
    if ollama_values_include_vision(obj.get("capabilities")) {
        return true;
    }
    if let Some(details) = obj.get("details").and_then(Value::as_object) {
        if details
            .get("projector_info")
            .and_then(Value::as_object)
            .map(|projector| !projector.is_empty())
            .unwrap_or(false)
        {
            return true;
        }
        if ollama_values_include_vision(details.get("capabilities")) {
            return true;
        }
    }
    if let Some(model_info) = obj.get("model_info").and_then(Value::as_object) {
        for (key, value) in model_info {
            let key_text = key.to_ascii_lowercase();
            if key_text.contains("projector") || key_text.contains("vision") {
                return true;
            }
            if value
                .as_str()
                .map(|text| text.to_ascii_lowercase().contains("vision"))
                .unwrap_or(false)
            {
                return true;
            }
        }
    }
    false
}

async fn ollama_show_model(
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> Result<Option<Value>, String> {
    let response = client
        .post(format!("{}/api/show", base_url.trim_end_matches('/')))
        .json(&json!({
            "model": model,
            "verbose": false,
        }))
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let status = response.status();
    if status.is_success() {
        let payload = response
            .json::<Value>()
            .await
            .map_err(|error| error.to_string())?;
        return Ok(Some(payload));
    }

    let body = response.text().await.unwrap_or_default();
    if status == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    Err(format!(
        "ollama show failed for {model}: HTTP {status}: {body}"
    ))
}

async fn ollama_pull_model(
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> Result<(), String> {
    eprintln!("Ollama model is missing; pulling {model}");
    let response = client
        .post(format!("{}/api/pull", base_url.trim_end_matches('/')))
        .json(&json!({
            "model": model,
            "stream": false,
        }))
        .timeout(Duration::from_secs(DEFAULT_OLLAMA_PULL_TIMEOUT_SECONDS))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(format!(
            "ollama pull failed for {model}: HTTP {status}: {body}"
        ));
    }

    let body = response.text().await.unwrap_or_default();
    if let Ok(payload) = serde_json::from_str::<Value>(&body) {
        if let Some(error) = payload.get("error").and_then(Value::as_str) {
            return Err(format!("ollama pull failed for {model}: {error}"));
        }
    }

    eprintln!("Ollama model is ready: {model}");
    Ok(())
}

async fn ensure_ollama_model_available(
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
) -> Result<Value, String> {
    match ollama_show_model(client, base_url, model).await? {
        Some(payload) => Ok(payload),
        None => {
            ollama_pull_model(client, base_url, model).await?;
            ollama_show_model(client, base_url, model)
                .await?
                .ok_or_else(|| format!("Ollama model was pulled but is still unavailable: {model}"))
        }
    }
}

fn build_image_analysis_context(filename: &str, media_metadata: Option<&Value>) -> String {
    let mut lines = vec![format!("name={filename}")];
    let Some(metadata) = media_metadata.and_then(Value::as_object) else {
        return lines.join("; ");
    };

    for (key, label) in [
        ("captured_at", "captured_at"),
        ("place_label", "place"),
        ("full_address", "address"),
        ("postal_code", "postal_code"),
        ("camera_make", "camera_make"),
        ("camera_model", "camera_model"),
        ("lens_model", "lens"),
        ("iso", "iso"),
        ("f_number", "f_number"),
        ("exposure_time", "exposure_time"),
        ("focal_length", "focal_length"),
        ("orientation", "orientation"),
    ] {
        let value = metadata
            .get(key)
            .and_then(Value::as_str)
            .map(normalize_whitespace)
            .unwrap_or_default();
        if !value.is_empty() {
            lines.push(format!("{label}={value}"));
        }
    }

    let width = metadata.get("width").and_then(Value::as_u64);
    let height = metadata.get("height").and_then(Value::as_u64);
    if let (Some(width), Some(height)) = (width, height) {
        lines.push(format!("dimensions={width}x{height}"));
    }

    lines.join("; ")
}

fn prepare_indexable_image_bytes(bytes: &[u8], max_pixels: u64) -> Result<Vec<u8>, String> {
    let decoded = image::load_from_memory(bytes).map_err(|error| error.to_string())?;
    let rgb = decoded.to_rgb8();
    let image = image::DynamicImage::ImageRgb8(rgb);
    let pixel_count = u64::from(image.width()) * u64::from(image.height());
    let image = if max_pixels > 0 && pixel_count > max_pixels {
        let scale = (max_pixels as f64 / pixel_count as f64).sqrt();
        let target_width = ((image.width() as f64) * scale).max(1.0).round() as u32;
        let target_height = ((image.height() as f64) * scale).max(1.0).round() as u32;
        image.thumbnail(target_width, target_height)
    } else {
        image
    };

    let mut cursor = Cursor::new(Vec::new());
    image
        .write_to(&mut cursor, ImageFormat::Png)
        .map_err(|error| error.to_string())?;
    Ok(cursor.into_inner())
}

#[derive(Debug, Clone)]
struct CaptionModelSelection {
    model: Option<String>,
    warnings: Vec<String>,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Deserialize)]
struct ImageOcrResponse {
    text: String,
    provider: String,
    device: String,
    #[serde(default)]
    layout: Value,
    #[serde(default)]
    coordinate_space: String,
    #[serde(default)]
    image_size: Value,
    #[serde(default)]
    warnings: Vec<String>,
}

async fn select_caption_model(
    client: &reqwest::Client,
    base_url: &str,
    chat_model: &str,
    vision_model: &str,
) -> CaptionModelSelection {
    let mut warnings = Vec::new();
    let base_url = base_url.trim().trim_end_matches('/').to_string();
    let mut seen_models = HashSet::new();
    for model in [chat_model.trim(), vision_model.trim()] {
        if model.is_empty() {
            continue;
        }
        if !seen_models.insert(model.to_string()) {
            continue;
        }
        match ensure_ollama_model_available(client, &base_url, model).await {
            Ok(payload) if ollama_show_response_supports_images(&payload) => {
                return CaptionModelSelection {
                    model: Some(model.to_string()),
                    warnings,
                };
            }
            Ok(_) => warnings.push(format!(
                "ollama model does not support image input: {model}"
            )),
            Err(error) => warnings.push(error),
        }
    }

    if model_name_suggests_vision(vision_model) {
        warnings.push(format!(
            "ollama vision support could not be confirmed for {vision_model}"
        ));
    }

    CaptionModelSelection {
        model: None,
        warnings,
    }
}

fn language_is_japanese(language: &str) -> bool {
    language.trim().to_ascii_lowercase().starts_with("ja")
}

fn build_image_caption_prompt(language: &str, context: &str) -> String {
    let context = trim_text_for_prompt(context, 400);
    if language_is_japanese(language) {
        format!(
            "あなたは非公開RAGのために画像を索引化しています。見えている事実だけを述べ、足りない情報は推測しないでください。出力は必ず日本語で、以下を簡潔にまとめてください。\n1) 全体説明\n2) 重要な可視テキスト\n3) 検索に役立つ物体やUI要素\n4) この画像を探す人が使いそうな検索キーワード(5〜10個。同義語・言い換え・上位概念を含める)\n\nファイル情報: {context}"
        )
    } else {
        format!(
            "You are indexing an image for a private RAG system. State only what is visible and do not guess missing information. Respond in English and cover the following concisely:\n1) Overall description\n2) Important visible text\n3) Objects or UI elements useful for search\n4) 5-10 search keywords someone might use to find this image (include synonyms, paraphrases, and broader terms)\n\nFile info: {context}"
        )
    }
}

async fn analyze_image_with_ollama(
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
    bytes: &[u8],
    context: &str,
    language: &str,
) -> Result<String, String> {
    ensure_ollama_model_available(client, base_url, model).await?;
    let prompt = build_image_caption_prompt(language, context);
    let image_b64 = BASE64_STANDARD.encode(bytes);
    let body = json!({
        "model": model,
        "messages": [{
            "role": "user",
            "content": prompt,
            "images": [image_b64],
        }],
        "stream": false,
        // Let Ollama decide the default thinking behavior for the model.
        // This avoids forcing thinking on vision models like llava that do not support it.
        "options": {
            "temperature": 0.2
        }
    });
    let response = client
        .post(format!("{}/api/chat", base_url.trim_end_matches('/')))
        .json(&body)
        .timeout(Duration::from_secs(DEFAULT_IMAGE_CAPTION_TIMEOUT_SECONDS))
        .send()
        .await
        .map_err(|error| error.to_string())?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(format!(
            "ollama vision request failed: HTTP {status}: {body}"
        ));
    }
    let payload: Value = response.json().await.map_err(|error| error.to_string())?;
    let text = payload
        .get("message")
        .and_then(Value::as_object)
        .and_then(|message| message.get("content"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let thinking = payload
        .get("message")
        .and_then(Value::as_object)
        .and_then(|message| message.get("thinking"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();

    if !text.is_empty() {
        return Ok(text);
    }
    if !thinking.is_empty() {
        return Ok(thinking);
    }
    Err("ollama vision response contained no caption text".to_string())
}

async fn fetch_index_image_bytes(
    backend: &BackendClient,
    file_uuid: &str,
) -> Result<(Vec<u8>, String), String> {
    match backend
        .get_bytes(&format!("files/{file_uuid}"), Duration::from_secs(180))
        .await
    {
        Ok(Some((bytes, content_type))) => Ok((bytes, content_type)),
        Ok(None) => Err("failed to fetch image bytes".to_string()),
        Err(error) => Err(error),
    }
}

fn score_decoded_text(text: &str) -> f64 {
    if text.is_empty() {
        return f64::NEG_INFINITY;
    }
    let length = text.chars().count().max(1) as f64;
    let printable_ratio = text
        .chars()
        .filter(|ch| !ch.is_control() || matches!(ch, '\n' | '\r' | '\t'))
        .count() as f64
        / length;
    let japanese = text
        .chars()
        .filter(|ch| {
            let code = *ch as u32;
            (0x3040..=0x30ff).contains(&code)
                || (0x3400..=0x4dbf).contains(&code)
                || (0x4e00..=0x9fff).contains(&code)
                || (0xf900..=0xfaff).contains(&code)
        })
        .count() as f64;
    let mojibake_markers = [
        "Ã", "Â", "ã", "ç", "é", "è", "ê", "ë", "í", "î", "ï", "ñ", "ò", "ó", "ô", "ö", "ù", "ú",
        "ü",
    ]
    .iter()
    .map(|marker| text.matches(marker).count() as f64)
    .sum::<f64>();
    let replacement_chars = text.matches('�').count() as f64;
    let control_chars = text
        .chars()
        .filter(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
        .count() as f64;
    (japanese * 4.0) + printable_ratio
        - (mojibake_markers * 2.0)
        - (replacement_chars * 10.0)
        - (control_chars * 3.0)
}

fn decode_text_bytes(data: &[u8], content_type: &str, fallback_encoding: Option<&str>) -> String {
    use encoding_rs::Encoding;

    if data.is_empty() {
        return String::new();
    }

    if data.starts_with(&[0xef, 0xbb, 0xbf]) {
        if let Ok(text) = std::str::from_utf8(&data[3..]) {
            return text.to_string();
        }
    }

    if let Ok(text) = std::str::from_utf8(data) {
        return text.to_string();
    }

    let mut candidates: Vec<String> = Vec::new();
    if let Some(charset) = extract_charset(content_type) {
        candidates.push(charset);
    }
    if let Some(fallback) = fallback_encoding {
        candidates.push(fallback.to_string());
    }
    candidates.extend(
        [
            "utf-8-sig",
            "utf-8",
            "cp932",
            "shift_jis",
            "euc-jp",
            "iso-2022-jp",
            "utf-16",
            "utf-16le",
            "utf-16be",
            "latin-1",
            "windows-1252",
        ]
        .into_iter()
        .map(str::to_string),
    );

    let mut best_text: Option<String> = None;
    let mut best_score = f64::NEG_INFINITY;
    let mut seen = HashSet::new();
    for candidate in candidates {
        let normalized = candidate.trim().to_ascii_lowercase();
        if normalized.is_empty() || !seen.insert(normalized.clone()) {
            continue;
        }
        let encoding = if normalized == "utf-8-sig" {
            Some(encoding_rs::UTF_8)
        } else {
            Encoding::for_label(normalized.as_bytes())
        };
        let Some(encoding) = encoding else {
            continue;
        };
        let (decoded, _, _) = encoding.decode(data);
        let candidate_text = decoded.to_string();
        let score = score_decoded_text(&candidate_text);
        if score > best_score {
            best_text = Some(candidate_text);
            best_score = score;
        }
    }

    best_text.unwrap_or_else(|| String::from_utf8_lossy(data).to_string())
}

fn extract_charset(content_type: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"charset=([^;]+)").expect("valid charset regex"));
    re.captures(content_type)
        .and_then(|caps| caps.get(1))
        .map(|m| {
            m.as_str()
                .trim()
                .trim_matches('"')
                .trim_matches('\'')
                .to_string()
        })
        .filter(|value| !value.is_empty())
}

fn chunk_text(
    text: &str,
    filename: Option<&str>,
    chunk_size: usize,
    overlap_lines: usize,
) -> Vec<String> {
    let mut is_code = false;
    let mut func_pattern: Option<Regex> = None;
    if let Some(filename) = filename {
        let ext = file_ext_lower(filename);
        if ext == "py" {
            is_code = true;
            func_pattern = Some(Regex::new(r"^\s*(def\s|class\s|@)").expect("valid python regex"));
        } else if matches!(
            ext.as_str(),
            "rs" | "ts" | "tsx" | "js" | "jsx" | "c" | "cpp" | "h" | "java" | "go" | "php"
        ) {
            is_code = true;
            func_pattern = Some(
                Regex::new(r"^\s*(fn\s|pub\s+fn\s|async\s+fn\s|function\s|class\s|const\s+.*=>|void\s|int\s|func\s)")
                    .expect("valid code regex"),
            );
        }
    }

    let mut chunks = Vec::new();
    let mut current: Vec<String> = Vec::new();
    let mut current_length: usize = 0;
    let func_pattern = func_pattern;
    // Overlap must leave room for new content, or every chunk is mostly the
    // previous one. One third bounds the worst-case re-emission to 1.5x.
    let overlap_char_cap = chunk_size / 3;

    for line in text.lines() {
        // 改行を含まない巨大な1行 (minified JSON / 整形なし文字起こし等) は
        // 行単位の分割では1チャンクに丸ごと残り、埋め込みサーバーの
        // バッチ上限を超えるため、文字数ウィンドウで強制分割する。
        if line.chars().count() >= chunk_size {
            if !current.is_empty() {
                chunks.push(current.join("\n"));
                current = Vec::new();
                current_length = 0;
            }
            let chars: Vec<char> = line.chars().collect();
            let mut start = 0;
            while start < chars.len() {
                let end = (start + chunk_size).min(chars.len());
                chunks.push(chars[start..end].iter().collect());
                start = end;
            }
            continue;
        }

        if is_code
            && func_pattern
                .as_ref()
                .map(|pattern| current_length >= chunk_size / 2 && pattern.is_match(line))
                .unwrap_or(false)
            && !current.is_empty()
        {
            chunks.push(current.join("\n"));
            current = retain_overlap(current, overlap_lines, overlap_char_cap);
            current_length = current.iter().map(|l| l.chars().count() + 1).sum();
        }

        current.push(line.to_string());
        current_length += line.chars().count() + 1;
        if current_length >= chunk_size {
            chunks.push(current.join("\n"));
            current = retain_overlap(current, overlap_lines, overlap_char_cap);
            current_length = current.iter().map(|l| l.chars().count() + 1).sum();
        }
    }

    if !current.is_empty() {
        chunks.push(current.join("\n"));
    }

    chunks
        .into_iter()
        .map(|chunk| chunk.trim().to_string())
        .filter(|chunk| !chunk.is_empty())
        .collect()
}

/// Trailing lines carried into the next chunk, bounded by line count AND by
/// characters. With paragraph-per-line text (Japanese prose, PDF/Office
/// extraction, OCR, transcripts) three lines can already exceed `chunk_size`;
/// keeping them unconditionally made each chunk almost entirely overlap and
/// emitted up to ~3.9x the input (docs/problem/AI.md #4).
fn retain_overlap(lines: Vec<String>, overlap_lines: usize, max_chars: usize) -> Vec<String> {
    let mut kept: Vec<String> = Vec::new();
    let mut kept_chars = 0usize;
    for line in lines.into_iter().rev().take(overlap_lines) {
        let cost = line.chars().count() + 1;
        if kept_chars + cost > max_chars {
            break;
        }
        kept_chars += cost;
        kept.push(line);
    }
    kept.reverse();
    kept
}

fn build_path_only_unit(filename: &str, _path: Option<&str>, modality: &str) -> IndexUnit {
    let label = match modality {
        "image" => "画像ファイル",
        "audio" => "音声ファイル",
        "video" => "動画ファイル",
        _ => "ファイル",
    };
    let metadata_text = format!("{label}: {filename}");
    let mut metadata = Map::new();
    metadata.insert(
        "index_mode".to_string(),
        Value::String("path_only".to_string()),
    );
    IndexUnit {
        unit_type: "metadata".to_string(),
        modality: modality.to_string(),
        source_text: metadata_text.clone(),
        display_text: metadata_text.clone(),
        summary: normalize_whitespace(&metadata_text)
            .chars()
            .take(300)
            .collect::<String>(),
        search_text: [Some(format!("filename: {filename}")), Some(metadata_text)]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("\n"),
        search_role: "metadata".to_string(),
        metadata,
    }
}

fn build_text_units_from_text(
    filename: &str,
    _path: Option<&str>,
    text: &str,
    modality: &str,
    input_kind: &str,
    extraction_method: &str,
    extraction_warnings: &[String],
) -> Vec<IndexUnit> {
    chunk_text(text, Some(filename), 1800, 3)
        .into_iter()
        .map(|chunk| {
            let mut metadata = Map::new();
            metadata.insert(
                "input_kind".to_string(),
                Value::String(input_kind.to_string()),
            );
            metadata.insert(
                "extraction_method".to_string(),
                Value::String(extraction_method.to_string()),
            );
            metadata.insert(
                "extraction_warnings".to_string(),
                Value::Array(
                    extraction_warnings
                        .iter()
                        .map(|warning| Value::String(warning.clone()))
                        .collect(),
                ),
            );
            IndexUnit {
                unit_type: "text_chunk".to_string(),
                modality: modality.to_string(),
                source_text: chunk.clone(),
                display_text: chunk.clone(),
                summary: normalize_whitespace(&chunk)
                    .chars()
                    .take(500)
                    .collect::<String>(),
                search_text: format!("filename: {filename}\n{chunk}"),
                search_role: "text".to_string(),
                metadata,
            }
        })
        .collect()
}

struct ImagePayload {
    bytes: Vec<u8>,
    mime: String,
    warning: Option<String>,
}

/// Fetch the original image and downscale it for AI analysis, falling back
/// to the backend thumbnail (and finally the original bytes) on failure.
async fn fetch_image_payload(
    backend: &BackendClient,
    file_uuid: &str,
    max_pixels: u64,
) -> Result<ImagePayload, ()> {
    let Ok((image_bytes, content_type)) = fetch_index_image_bytes(backend, file_uuid).await else {
        return Err(());
    };

    let mut indexable_bytes = image_bytes.clone();
    let mut indexable_mime = if content_type.trim().is_empty() {
        "application/octet-stream".to_string()
    } else {
        content_type.clone()
    };
    let mut prepared_bytes_warning = None;
    match prepare_indexable_image_bytes(&image_bytes, max_pixels) {
        Ok(bytes) => {
            indexable_bytes = bytes;
            indexable_mime = "image/png".to_string();
        }
        Err(_) => {
            prepared_bytes_warning =
                Some("image preprocessing failed; trying backend thumbnail".to_string());
            match backend
                .get_bytes(
                    &format!("files/{file_uuid}/thumbnail"),
                    Duration::from_secs(180),
                )
                .await
            {
                Ok(Some((thumb_bytes, thumb_content_type))) => {
                    indexable_bytes = thumb_bytes;
                    prepared_bytes_warning =
                        Some("image preprocessing failed; using backend thumbnail".to_string());
                    if !thumb_content_type.trim().is_empty() {
                        indexable_mime = thumb_content_type;
                    } else {
                        indexable_mime = "image/png".to_string();
                    }
                }
                Ok(None) => {}
                Err(error) => {
                    prepared_bytes_warning = Some(format!(
                        "image preprocessing failed and thumbnail fetch failed: {error}; falling back to original bytes"
                    ));
                }
            }
        }
    }

    let bytes = if indexable_bytes.is_empty() {
        image_bytes
    } else {
        indexable_bytes
    };
    Ok(ImagePayload {
        bytes,
        mime: indexable_mime,
        warning: prepared_bytes_warning,
    })
}

async fn caption_image_payload(
    backend: &BackendClient,
    ollama_client: &reqwest::Client,
    file_uuid: &str,
    filename: &str,
    path: Option<&str>,
    task_id: &str,
    remote_flags: &RemoteFlags,
    media_metadata: Option<&Value>,
    model: &str,
    payload: &[u8],
) -> (String, Vec<String>) {
    let analysis_context = build_image_analysis_context(filename, media_metadata);
    let mut caption_text = String::new();
    let mut caption_warnings = Vec::new();
    let caption_started_at = Instant::now();
    match analyze_image_with_ollama(
        ollama_client,
        &remote_flags.ollama_base_url,
        model,
        payload,
        &analysis_context,
        &remote_flags.default_language,
    )
    .await
    {
        Ok(text) => {
            caption_text = normalize_whitespace(&text);
            log_index_event(
                backend,
                "CAPTION",
                Some(file_uuid),
                Some(filename),
                path,
                Some(task_id),
                Some("caption"),
                0,
                Some(&format!(
                    "duration_ms={}; provider=ollama; model={}; caption_chars={}",
                    elapsed_ms(&caption_started_at),
                    model,
                    caption_text.chars().count()
                )),
            )
            .await;
        }
        Err(error) => {
            let duration_ms = elapsed_ms(&caption_started_at);
            caption_warnings.push(error.clone());
            log_index_event(
                backend,
                "CAPTION",
                Some(file_uuid),
                Some(filename),
                path,
                Some(task_id),
                Some("caption"),
                1,
                Some(&format!("duration_ms={duration_ms}; error={error}")),
            )
            .await;
        }
    }
    (caption_text, caption_warnings)
}

#[derive(Clone)]
struct OcrOutcome {
    text: String,
    provider: String,
    device: String,
    warnings: Vec<String>,
}

impl Default for OcrOutcome {
    fn default() -> Self {
        Self {
            text: String::new(),
            provider: "disabled".to_string(),
            device: "disabled".to_string(),
            warnings: Vec::new(),
        }
    }
}

async fn ocr_image_payload(
    backend: &BackendClient,
    ocr_client: &BackendClient,
    file_uuid: &str,
    filename: &str,
    payload: &[u8],
    mime: &str,
) -> OcrOutcome {
    let mut outcome = OcrOutcome::default();
    let ocr_request = json!({
        "image_b64": BASE64_STANDARD.encode(payload),
        "filename": filename,
        "mime": mime,
    });
    match ocr_client
        .post_json_value(
            "api/ai/ocr",
            &ocr_request,
            Duration::from_secs(DEFAULT_IMAGE_OCR_TIMEOUT_SECONDS),
        )
        .await
    {
        Ok(Some(value)) => match serde_json::from_value::<ImageOcrResponse>(value.clone()) {
            Ok(response) => {
                if response.provider != "disabled" {
                    if let Err(error) = backend
                        .post_json(
                            &format!("files/{file_uuid}/metadata/transcription"),
                            &value,
                            Duration::from_secs(10),
                        )
                        .await
                    {
                        outcome
                            .warnings
                            .push(format!("failed to persist OCR layout metadata: {error}"));
                    }
                }
                outcome.text = response.text.trim().to_string();
                outcome.provider = response.provider.trim().to_string();
                outcome.device = response.device.trim().to_string();
                outcome.warnings.extend(
                    response
                        .warnings
                        .into_iter()
                        .map(|warning| warning.trim().to_string()),
                );
            }
            Err(error) => outcome
                .warnings
                .push(format!("failed to parse OCR response: {error}")),
        },
        Ok(None) => {}
        Err(error) => outcome.warnings.push(error),
    }
    outcome
}

/// Results of the batch caption / OCR stage passes for one file, computed
/// while the corresponding model was resident so the per-file pass never
/// touches Ollama or the OCR worker again.
#[derive(Clone)]
struct PrecomputedImage {
    caption_selection: CaptionModelSelection,
    caption_text: String,
    caption_warnings: Vec<String>,
    ocr: OcrOutcome,
}

struct PrecomputedVideo {
    temp_path: Option<PathBuf>,
    frame_units: Vec<IndexUnit>,
}

#[derive(Default)]
struct PrecomputedMedia {
    image: Option<PrecomputedImage>,
    video: Option<PrecomputedVideo>,
    transcription: Option<TranscriptionResult>,
}

#[allow(clippy::too_many_arguments)]
async fn build_image_units(
    backend: &BackendClient,
    ocr_client: &BackendClient,
    ollama_client: &reqwest::Client,
    file_uuid: &str,
    filename: &str,
    _path: Option<&str>,
    task_id: &str,
    remote_flags: &RemoteFlags,
    media_metadata: Option<&Value>,
    caption_selection: &CaptionModelSelection,
    precomputed: Option<PrecomputedImage>,
) -> Vec<IndexUnit> {
    let mut units = vec![build_path_only_unit(filename, _path, "image")];

    if !caption_selection.warnings.is_empty() {
        eprintln!(
            "Image caption model selection warnings for {}: {}",
            filename,
            caption_selection.warnings.join("; ")
        );
    }

    let use_caption = caption_selection.model.is_some();
    let use_ocr = remote_flags.yomitoku_ocr_enabled;
    if !use_caption && !use_ocr {
        return units;
    }

    let (caption_text, caption_warnings, ocr) = if let Some(pre) = precomputed {
        (pre.caption_text, pre.caption_warnings, pre.ocr)
    } else {
        let Ok(payload) =
            fetch_image_payload(backend, file_uuid, remote_flags.ai_index_max_image_pixels).await
        else {
            return units;
        };

        let mut caption_text = String::new();
        let mut caption_warnings = Vec::new();
        if let Some(model) = caption_selection.model.as_ref() {
            let (text, warnings) = caption_image_payload(
                backend,
                ollama_client,
                file_uuid,
                filename,
                _path,
                task_id,
                remote_flags,
                media_metadata,
                model,
                &payload.bytes,
            )
            .await;
            caption_text = text;
            caption_warnings = warnings;
        }

        let mut ocr = if use_ocr {
            ocr_image_payload(
                backend,
                ocr_client,
                file_uuid,
                filename,
                &payload.bytes,
                &payload.mime,
            )
            .await
        } else {
            OcrOutcome::default()
        };

        if let Some(warning) = payload.warning {
            caption_warnings.push(warning.clone());
            ocr.warnings.push(warning);
        }
        (caption_text, caption_warnings, ocr)
    };
    let ocr_text = ocr.text;
    let ocr_provider = ocr.provider;
    let ocr_device = ocr.device;
    let ocr_warnings = ocr.warnings;

    let japanese_output = language_is_japanese(&remote_flags.default_language);
    let caption_heading = if japanese_output {
        "## 画像キャプション"
    } else {
        "## Image Caption"
    };
    let ocr_heading = if japanese_output {
        "## OCR内容"
    } else {
        "## OCR Text"
    };

    if !caption_text.is_empty() {
        let mut metadata = Map::new();
        metadata.insert(
            "caption_text".to_string(),
            Value::String(caption_text.clone()),
        );
        metadata.insert(
            "caption_provider".to_string(),
            Value::String("ollama".to_string()),
        );
        metadata.insert(
            "caption_model".to_string(),
            Value::String(caption_selection.model.clone().unwrap_or_default()),
        );
        metadata.insert(
            "caption_device".to_string(),
            Value::String("remote".to_string()),
        );
        metadata.insert(
            "caption_warnings".to_string(),
            Value::Array(
                caption_warnings
                    .iter()
                    .map(|warning| Value::String(warning.clone()))
                    .collect(),
            ),
        );
        let search_text = [
            Some(format!("filename: {filename}")),
            Some(caption_text.clone()),
        ]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join("\n");
        units.push(IndexUnit {
            unit_type: "image_caption".to_string(),
            modality: "image".to_string(),
            source_text: caption_text.clone(),
            display_text: format!("{caption_heading}\n{caption_text}"),
            summary: normalize_whitespace(&caption_text)
                .chars()
                .take(500)
                .collect::<String>(),
            search_text,
            search_role: "caption".to_string(),
            metadata,
        });
    }

    if !ocr_text.is_empty() {
        for (index, chunk) in chunk_text(&ocr_text, Some(filename), 1600, 3)
            .into_iter()
            .enumerate()
        {
            let mut metadata = Map::new();
            metadata.insert("ocr_text".to_string(), Value::String(chunk.clone()));
            metadata.insert(
                "ocr_provider".to_string(),
                Value::String(ocr_provider.clone()),
            );
            metadata.insert("ocr_device".to_string(), Value::String(ocr_device.clone()));
            metadata.insert("ocr_chunk".to_string(), Value::from(index as i64));
            metadata.insert(
                "ocr_warnings".to_string(),
                Value::Array(
                    ocr_warnings
                        .iter()
                        .map(|warning| Value::String(warning.clone()))
                        .collect(),
                ),
            );
            metadata.insert(
                "caption_provider".to_string(),
                Value::String("ollama".to_string()),
            );
            metadata.insert(
                "caption_model".to_string(),
                Value::String(caption_selection.model.clone().unwrap_or_default()),
            );
            metadata.insert(
                "caption_device".to_string(),
                Value::String("remote".to_string()),
            );
            let search_text = [
                Some(format!("filename: {filename}")),
                Some(chunk.clone()),
                caption_selection
                    .model
                    .as_ref()
                    .map(|_| caption_text.clone()),
            ]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("\n");
            units.push(IndexUnit {
                unit_type: "image_ocr".to_string(),
                modality: "image".to_string(),
                source_text: chunk.clone(),
                display_text: format!("{ocr_heading}\n{chunk}"),
                summary: normalize_whitespace(&chunk)
                    .chars()
                    .take(500)
                    .collect::<String>(),
                search_text,
                search_role: "ocr".to_string(),
                metadata,
            });
        }
    }

    units
}

async fn video_duration_seconds(path: &Path) -> Result<Option<f64>, String> {
    let output = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
        ])
        .arg(path)
        .output()
        .await
        .map_err(|error| format!("ffprobe execution failed: {error}"))?;

    if !output.status.success() {
        return Ok(None);
    }

    Ok(String::from_utf8_lossy(&output.stdout)
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|duration| duration.is_finite() && *duration > 0.0))
}

fn video_frame_timestamps(duration_seconds: Option<f64>, interval_seconds: u64) -> Vec<f64> {
    let Some(duration) =
        duration_seconds.filter(|duration| duration.is_finite() && *duration > 0.0)
    else {
        return vec![0.0];
    };

    let interval = interval_seconds.max(1) as f64;
    let first = if duration >= VIDEO_FIRST_FRAME_SECONDS {
        VIDEO_FIRST_FRAME_SECONDS
    } else {
        0.0
    };
    let mut timestamps = vec![first];
    let mut timestamp = first + interval;
    while timestamp < duration {
        timestamps.push(timestamp);
        timestamp += interval;
    }
    timestamps
}

async fn extract_video_frame(
    path: &Path,
    timestamp_seconds: f64,
    duration_seconds: Option<f64>,
) -> Result<Vec<u8>, String> {
    // A container reported as exactly 5 seconds may not have a decodable frame
    // at its exclusive end boundary. Keep the logical timestamp at 5 seconds
    // while seeking a fraction before the boundary in that one edge case.
    let seek_seconds = duration_seconds
        .filter(|duration| *duration <= timestamp_seconds)
        .map(|duration| (duration - 0.001).max(0.0))
        .unwrap_or(timestamp_seconds);
    let timestamp = format!("{seek_seconds:.3}");
    let output = Command::new("ffmpeg")
        .args(["-hide_banner", "-loglevel", "error", "-ss", &timestamp])
        .arg("-i")
        .arg(path)
        .args(["-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"])
        .output()
        .await
        .map_err(|error| format!("ffmpeg execution failed: {error}"))?;

    if !output.status.success() || output.stdout.is_empty() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return if stderr.is_empty() {
            Err("ffmpeg failed to extract a video frame".to_string())
        } else {
            Err(format!("ffmpeg failed to extract a video frame: {stderr}"))
        };
    }

    Ok(output.stdout)
}

fn format_frame_timestamp(timestamp_seconds: f64) -> String {
    let total_seconds = timestamp_seconds.max(0.0).round() as u64;
    let hours = total_seconds / 3600;
    let minutes = (total_seconds % 3600) / 60;
    let seconds = total_seconds % 60;
    if hours > 0 {
        format!("{hours:02}:{minutes:02}:{seconds:02}")
    } else {
        format!("{minutes:02}:{seconds:02}")
    }
}

async fn build_video_frame_caption_units(
    backend: &BackendClient,
    ollama_client: &reqwest::Client,
    video_path: &Path,
    file_uuid: &str,
    filename: &str,
    path: Option<&str>,
    task_id: &str,
    remote_flags: &RemoteFlags,
    media_metadata: Option<&Value>,
    caption_selection: &CaptionModelSelection,
) -> Vec<IndexUnit> {
    let Some(model) = caption_selection.model.as_ref() else {
        return Vec::new();
    };

    let duration_seconds = match video_duration_seconds(video_path).await {
        Ok(duration) => duration,
        Err(error) => {
            log_index_event(
                backend,
                "VIDEO_FRAME",
                Some(file_uuid),
                Some(filename),
                path,
                Some(task_id),
                Some("probe"),
                1,
                Some(&error),
            )
            .await;
            None
        }
    };
    let timestamps = video_frame_timestamps(
        duration_seconds,
        remote_flags.ai_index_video_frame_interval_seconds,
    );
    let mut units = Vec::with_capacity(timestamps.len());

    for (frame_index, timestamp_seconds) in timestamps.into_iter().enumerate() {
        pause_for_interactive_gpu(backend, ollama_client, remote_flags).await;
        let frame_started_at = Instant::now();
        let frame_bytes = match extract_video_frame(video_path, timestamp_seconds, duration_seconds)
            .await
        {
            Ok(bytes) => bytes,
            Err(error) => {
                log_index_event(
                        backend,
                        "VIDEO_FRAME",
                        Some(file_uuid),
                        Some(filename),
                        path,
                        Some(task_id),
                        Some("extract"),
                        1,
                        Some(&format!(
                            "frame_index={frame_index}; frame_seconds={timestamp_seconds:.3}; error={error}"
                        )),
                    )
                    .await;
                continue;
            }
        };

        let (caption_bytes, preprocessing_warning) = match prepare_indexable_image_bytes(
            &frame_bytes,
            remote_flags.ai_index_max_image_pixels,
        ) {
            Ok(bytes) => (bytes, None),
            Err(error) => (
                frame_bytes,
                Some(format!("video frame preprocessing failed: {error}")),
            ),
        };
        let formatted_timestamp = format_frame_timestamp(timestamp_seconds);
        let context = format!(
            "{}; media=video; frame_timestamp={formatted_timestamp}; frame_seconds={timestamp_seconds:.3}",
            build_image_analysis_context(filename, media_metadata)
        );
        let caption = match analyze_image_with_ollama(
            ollama_client,
            &remote_flags.ollama_base_url,
            model,
            &caption_bytes,
            &context,
            &remote_flags.default_language,
        )
        .await
        {
            Ok(caption) => normalize_whitespace(&caption),
            Err(error) => {
                log_index_event(
                    backend,
                    "VIDEO_FRAME",
                    Some(file_uuid),
                    Some(filename),
                    path,
                    Some(task_id),
                    Some("caption"),
                    1,
                    Some(&format!(
                        "frame_index={frame_index}; frame_seconds={timestamp_seconds:.3}; duration_ms={}; error={error}",
                        elapsed_ms(&frame_started_at)
                    )),
                )
                .await;
                continue;
            }
        };

        let mut warnings = caption_selection.warnings.clone();
        if let Some(warning) = preprocessing_warning {
            warnings.push(warning);
        }
        let mut metadata = Map::new();
        metadata.insert("caption_text".to_string(), Value::String(caption.clone()));
        metadata.insert(
            "caption_provider".to_string(),
            Value::String("ollama".to_string()),
        );
        metadata.insert(
            "caption_model".to_string(),
            Value::String(model.to_string()),
        );
        metadata.insert(
            "caption_device".to_string(),
            Value::String("remote".to_string()),
        );
        metadata.insert(
            "caption_warnings".to_string(),
            Value::Array(warnings.into_iter().map(Value::String).collect()),
        );
        metadata.insert("frame_index".to_string(), Value::from(frame_index as u64));
        metadata.insert(
            "frame_ms".to_string(),
            Value::from((timestamp_seconds * 1000.0).round() as u64),
        );
        metadata.insert("frame_seconds".to_string(), Value::from(timestamp_seconds));
        metadata.insert(
            "video_frame_interval_seconds".to_string(),
            Value::from(remote_flags.ai_index_video_frame_interval_seconds),
        );
        if let Some(duration_seconds) = duration_seconds {
            metadata.insert(
                "video_duration_seconds".to_string(),
                Value::from(duration_seconds),
            );
        }

        let heading = if language_is_japanese(&remote_flags.default_language) {
            format!("## 動画フレームキャプション ({formatted_timestamp})")
        } else {
            format!("## Video Frame Caption ({formatted_timestamp})")
        };
        units.push(IndexUnit {
            unit_type: "video_frame_caption".to_string(),
            modality: "video".to_string(),
            source_text: caption.clone(),
            display_text: format!("{heading}\n{caption}"),
            summary: caption.chars().take(500).collect(),
            search_text: format!("filename: {filename}\nframe: {formatted_timestamp}\n{caption}"),
            search_role: "caption".to_string(),
            metadata,
        });

        log_index_event(
            backend,
            "VIDEO_FRAME",
            Some(file_uuid),
            Some(filename),
            path,
            Some(task_id),
            Some("caption"),
            0,
            Some(&format!(
                "frame_index={frame_index}; frame_seconds={timestamp_seconds:.3}; duration_ms={}; provider=ollama; model={model}; caption_chars={}",
                elapsed_ms(&frame_started_at),
                caption.chars().count()
            )),
        )
        .await;
    }

    units
}

fn build_document_units(
    filename: &str,
    path: Option<&str>,
    file_bytes: &[u8],
    config: &RuntimeConfig,
) -> Vec<IndexUnit> {
    let extracted = extract_document_text(filename, file_bytes, config);
    if extracted.text.trim().is_empty() {
        if !extracted.warnings.is_empty() {
            eprintln!(
                "Document extraction failed for {}: {}",
                filename,
                extracted.warnings.join("; ")
            );
        }
        return vec![build_path_only_unit(filename, path, "file")];
    }

    build_text_units_from_text(
        filename,
        path,
        &extracted.text,
        "document",
        "document",
        &extracted.method,
        &extracted.warnings,
    )
}

fn build_media_transcription_payload(transcription: &TranscriptionResult) -> Value {
    json!({
        "text": transcription.text.clone(),
        "language": transcription.language.clone(),
        "provider": transcription.provider.clone(),
        "model": transcription.model.clone(),
        "device": transcription.device.clone(),
        "warnings": transcription.warnings.clone(),
        "sample_rate": TRANSCRIPTION_SAMPLE_RATE,
        "mode": "full_file",
        "chunk_count": transcription.chunks.len(),
        "chunks": transcription
            .chunks
            .iter()
            .map(|chunk| {
                json!({
                    "text": chunk.text,
                    "start": chunk.start,
                    "end": chunk.end,
                })
            })
            .collect::<Vec<_>>(),
    })
}

fn build_media_transcript_units_from_text(
    filename: &str,
    _path: Option<&str>,
    text: &str,
    media_kind: &str,
    media_metadata: Option<&Value>,
) -> Vec<IndexUnit> {
    let clean_text = text.trim().to_string();
    if clean_text.is_empty() {
        return Vec::new();
    }

    let transcript_label = if media_kind == "audio" {
        "音声文字起こし"
    } else {
        "動画文字起こし"
    };
    let mut base_metadata = Map::new();
    base_metadata.insert("input_kind".to_string(), Value::String("media".to_string()));
    base_metadata.insert(
        "media_kind".to_string(),
        Value::String(media_kind.to_string()),
    );
    if let Some(media_metadata) = media_metadata.and_then(Value::as_object) {
        for key in [
            "duration_ms",
            "captured_at",
            "modified_at",
            "size",
            "mime",
            "width",
            "height",
        ] {
            if let Some(value) = media_metadata.get(key) {
                base_metadata.insert(key.to_string(), value.clone());
            }
        }
    }
    // 長尺の文字起こしを1ユニットのまま埋め込むと bge-m3 のバッチ上限
    // (8192トークン) を超えて llama-server が 500 を返すので、テキスト
    // ファイルと同様にチャンク分割してユニット化する。
    let chunks = chunk_text(&clean_text, Some(filename), 1800, 3);
    let chunk_count = chunks.len();
    chunks
        .into_iter()
        .enumerate()
        .map(|(index, chunk)| {
            let mut metadata = base_metadata.clone();
            metadata.insert("chunk_index".to_string(), Value::from(index));
            metadata.insert("chunk_count".to_string(), Value::from(chunk_count));
            let display_label = if chunk_count > 1 {
                format!("## {transcript_label} ({}/{})", index + 1, chunk_count)
            } else {
                format!("## {transcript_label}")
            };
            IndexUnit {
                unit_type: "media_transcript".to_string(),
                modality: media_kind.to_string(),
                source_text: chunk.clone(),
                display_text: format!("{display_label}\n{chunk}"),
                summary: normalize_whitespace(&chunk)
                    .chars()
                    .take(500)
                    .collect::<String>(),
                search_text: [
                    format!("filename: {filename}"),
                    format!("media_kind: {media_kind}"),
                    chunk,
                ]
                .join("\n"),
                search_role: "transcript".to_string(),
                metadata,
            }
        })
        .collect()
}

async fn persist_media_transcription(
    backend: &BackendClient,
    file_uuid: &str,
    transcription: &TranscriptionResult,
) -> Result<(), String> {
    let payload = build_media_transcription_payload(transcription);
    backend
        .post_json(
            &format!("files/{file_uuid}/metadata/transcription"),
            &payload,
            Duration::from_secs(10),
        )
        .await
        .map(|_| ())
}

fn build_media_units(
    filename: &str,
    path: Option<&str>,
    media_kind: &str,
    transcription: Option<TranscriptionResult>,
    media_metadata: Option<&Value>,
) -> Vec<IndexUnit> {
    if let Some(transcription) = transcription {
        let units = build_media_transcript_units_from_text(
            filename,
            path,
            &transcription.text,
            media_kind,
            media_metadata,
        );
        if !units.is_empty() {
            return units;
        }
    }

    vec![build_path_only_unit(filename, path, media_kind)]
}

fn unit_embedding_text(unit: &IndexUnit, filename: &str, path: Option<&str>) -> String {
    let _ = path;
    let search_text = unit.search_text.trim();
    let mut parts = vec![
        format!("filename: {filename}"),
        format!("unit_type: {}", unit.unit_type),
        format!("search_role: {}", unit.search_role),
    ];
    if !search_text.is_empty() {
        parts.push(search_text.to_string());
    } else if !unit.source_text.trim().is_empty() {
        parts.push(unit.source_text.trim().to_string());
    }
    if !unit.summary.trim().is_empty() {
        parts.push(unit.summary.trim().to_string());
    }
    parts
        .into_iter()
        .filter(|part| !part.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn make_point_id(file_uuid: &str, unit_index: usize, unit_type: &str) -> String {
    Uuid::new_v5(
        &Uuid::NAMESPACE_URL,
        format!("rag-v3:{file_uuid}:{unit_index}:{unit_type}").as_bytes(),
    )
    .to_string()
}

fn build_index_log_detail(
    file_uuid: Option<&str>,
    filename: Option<&str>,
    path: Option<&str>,
    task_id: Option<&str>,
    stage: Option<&str>,
    extra: Option<&str>,
) -> String {
    let mut parts = vec!["service=AI_index".to_string()];
    if let Some(stage) = stage {
        parts.push(format!("stage={stage}"));
    }
    if let Some(file_uuid) = file_uuid {
        parts.push(format!("uuid={file_uuid}"));
    }
    if let Some(filename) = filename {
        parts.push(format!("filename={filename}"));
    }
    if let Some(path) = path {
        parts.push(format!("path={path}"));
    }
    if let Some(task_id) = task_id {
        parts.push(format!("task_id={task_id}"));
    }
    if let Some(extra) = extra {
        parts.push(extra.to_string());
    }
    parts.join("; ")
}

fn normalized_target(filename: Option<&str>, file_uuid: Option<&str>) -> String {
    filename
        .filter(|value| !value.trim().is_empty())
        .or(file_uuid)
        .unwrap_or("unknown")
        .to_string()
}

fn prefer_existing_path(primary: Option<String>, fallback: PathBuf) -> Option<String> {
    if let Some(primary) = primary {
        if Path::new(&primary).exists() {
            return Some(primary);
        }
    }

    if fallback.exists() {
        Some(fallback.display().to_string())
    } else {
        None
    }
}

impl RuntimeConfig {
    fn from_env() -> Self {
        let embedding = EmbeddingRuntime::from_env();

        Self {
            internal_api_url: env_string("INTERNAL_BACKEND_API_URL", DEFAULT_INTERNAL_API_URL),
            internal_api_token: env_optional_string("FS_INTERNAL_API_TOKEN"),
            ocr_api_url: env_string("YOMITOKU_SERVICE_URL", DEFAULT_YOMITOKU_SERVICE_URL),
            collection_name: env_string("RAG_COLLECTION_NAME", DEFAULT_COLLECTION_NAME),
            vector_size: env_usize("AI_VECTOR_SIZE", DEFAULT_VECTOR_SIZE),
            qdrant_url: env_string("QDRANT_URL", DEFAULT_QDRANT_URL),
            qdrant_api_key: env_optional_string("QDRANT_API_KEY"),
            embedding,
            whisper: WhisperRuntime::from_env(),
            remote_config_refresh_seconds: env_u64(
                "AI_INDEX_REMOTE_CONFIG_REFRESH_SECONDS",
                DEFAULT_REMOTE_CONFIG_REFRESH_SECONDS,
            ),
            pdf_to_text_timeout_seconds: env_u64(
                "AI_DOCUMENT_PDFTOTEXT_TIMEOUT_SECONDS",
                DEFAULT_PDFTOTEXT_TIMEOUT_SECONDS,
            ),
            soffice_timeout_seconds: env_u64(
                "AI_DOCUMENT_SOFFICE_TIMEOUT_SECONDS",
                DEFAULT_SOFFICE_TIMEOUT_SECONDS,
            ),
        }
    }
}

impl BackendClient {
    fn new(base_url: String, internal_token: Option<String>) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .pool_idle_timeout(Duration::from_secs(60))
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self {
            client,
            base_url: base_url.trim().trim_end_matches('/').to_string(),
            internal_token,
        })
    }

    fn url(&self, path: &str) -> String {
        format!(
            "{}/{}",
            self.base_url.trim_end_matches('/'),
            path.trim_start_matches('/')
        )
    }

    fn request(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        let mut request = self.client.request(method, self.url(path));
        request = request.header("X-User-ID", "0");
        if let Some(token) = &self.internal_token {
            request = request.header("X-Internal-Token", token);
        }
        request
    }

    async fn get_json(&self, path: &str) -> Result<Option<Value>, String> {
        let response = self
            .request(reqwest::Method::GET, path)
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let status = response.status();
        let body: Value = response.json().await.map_err(|error| error.to_string())?;
        if !status.is_success() {
            return Err(format!("GET {path} failed: HTTP {status}: {body}"));
        }
        Ok(Some(body))
    }

    async fn get_bytes(
        &self,
        path: &str,
        timeout: Duration,
    ) -> Result<Option<(Vec<u8>, String)>, String> {
        let response = self
            .request(reqwest::Method::GET, path)
            .timeout(timeout)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let status = response.status();
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_string();
        let bytes = response.bytes().await.map_err(|error| error.to_string())?;
        if !status.is_success() {
            return Err(format!(
                "GET {path} failed: HTTP {status}: {}",
                String::from_utf8_lossy(&bytes)
            ));
        }
        Ok(Some((bytes.to_vec(), content_type)))
    }

    async fn download_to_temp(
        &self,
        path: &str,
        suffix: &str,
        timeout: Duration,
    ) -> Result<Option<PathBuf>, String> {
        let response = self
            .request(reqwest::Method::GET, path)
            .timeout(timeout)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(format!("GET {path} failed: HTTP {status}: {body}"));
        }

        let temp_path =
            std::env::temp_dir().join(format!("rag-index-{}{}", Uuid::new_v4(), suffix));
        let mut file = fs::File::create(&temp_path)
            .await
            .map_err(|error| error.to_string())?;
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|error| error.to_string())?;
            file.write_all(&chunk)
                .await
                .map_err(|error| error.to_string())?;
        }
        file.flush().await.map_err(|error| error.to_string())?;
        Ok(Some(temp_path))
    }

    async fn post_json(
        &self,
        path: &str,
        payload: &Value,
        timeout: Duration,
    ) -> Result<bool, String> {
        let response = self
            .request(reqwest::Method::POST, path)
            .timeout(timeout)
            .json(payload)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!("POST {path} failed: HTTP {status}: {body}"));
        }
        Ok(true)
    }

    async fn post_json_value(
        &self,
        path: &str,
        payload: &Value,
        timeout: Duration,
    ) -> Result<Option<Value>, String> {
        let response = self
            .request(reqwest::Method::POST, path)
            .timeout(timeout)
            .json(payload)
            .send()
            .await
            .map_err(|error| error.to_string())?;
        let status = response.status();
        let bytes = response.bytes().await.map_err(|error| error.to_string())?;
        if !status.is_success() {
            return Err(format!(
                "POST {path} failed: HTTP {status}: {}",
                String::from_utf8_lossy(&bytes)
            ));
        }
        if bytes.is_empty() {
            return Ok(None);
        }
        let value: Value = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
        Ok(Some(value))
    }

    async fn claim_task(
        &self,
        queues: &[&str],
        worker_id: &str,
        lease_seconds: u64,
    ) -> Result<Option<Task>, String> {
        let body = json!({
            "queues": queues,
            "worker_id": worker_id,
            "lease_seconds": lease_seconds,
        });
        match self
            .post_json_value("tasks/claim", &body, Duration::from_secs(30))
            .await?
        {
            Some(value) => serde_json::from_value::<Task>(value)
                .map(Some)
                .map_err(|error| format!("failed to parse claimed task: {error}")),
            None => Ok(None),
        }
    }

    async fn complete_task(&self, task_id: &str) -> Result<(), String> {
        self.post_json(
            "tasks/complete",
            &json!({"id": task_id}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    async fn fail_task(
        &self,
        task_id: &str,
        error_message: &str,
        requeue: bool,
    ) -> Result<(), String> {
        self.post_json(
            "tasks/fail",
            &json!({"id": task_id, "error": error_message, "requeue": requeue}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    /// attempt を消費せずタスクをキューへ返す (到達不能なサービス待ち用)。
    async fn release_task(&self, task_id: &str, delay_seconds: u64) -> Result<(), String> {
        self.post_json(
            "tasks/release",
            &json!({"id": task_id, "delay_seconds": delay_seconds}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    async fn heartbeat_tasks(
        &self,
        task_ids: &[String],
        worker_id: &str,
        lease_seconds: u64,
    ) -> Result<(), String> {
        self.post_json(
            "tasks/heartbeat",
            &json!({"ids": task_ids, "worker_id": worker_id, "lease_seconds": lease_seconds}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    /// Take the exclusive slot for a resource group (gpu1, remote1, ...);
    /// a group is one physical resource, so concurrency is always 1.
    async fn acquire_group_slot(
        &self,
        group: &str,
        holder: &str,
        lease_seconds: u64,
    ) -> Result<bool, String> {
        let value = self
            .post_json_value(
                "tasks/slots/acquire",
                &json!({"group": group, "holder": holder, "lease_seconds": lease_seconds}),
                Duration::from_secs(30),
            )
            .await?;
        Ok(value
            .as_ref()
            .and_then(|value| value.get("granted"))
            .and_then(Value::as_bool)
            .unwrap_or(false))
    }

    async fn release_group_slot(&self, group: &str, holder: &str) -> Result<(), String> {
        self.post_json(
            "tasks/slots/release",
            &json!({"group": group, "holder": holder}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    async fn spawn_children(
        &self,
        parent_id: &str,
        children: &[(String, Task)],
    ) -> Result<(), String> {
        let children: Vec<Value> = children
            .iter()
            .map(|(queue, task)| json!({"queue": queue, "task": task}))
            .collect();
        self.post_json(
            "tasks/spawn-children",
            &json!({"parent_id": parent_id, "children": children}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    async fn complete_child(&self, child_id: &str, result: &Value) -> Result<(), String> {
        self.post_json(
            "tasks/complete-child",
            &json!({"id": child_id, "result": result}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    async fn child_results(&self, parent_id: &str) -> Result<Vec<(String, Value)>, String> {
        let value = self
            .get_json(&format!("tasks/results?id={parent_id}"))
            .await?
            .unwrap_or(Value::Null);
        Ok(value
            .as_array()
            .map(|rows| {
                rows.iter()
                    .filter_map(|row| {
                        let kind = row.get("kind")?.as_str()?.to_string();
                        let result = row.get("result").cloned().unwrap_or(Value::Null);
                        Some((kind, result))
                    })
                    .collect()
            })
            .unwrap_or_default())
    }

    /// Publish (or clear) this worker's "yielded" marker: the batch slot is
    /// still held, but the GPU itself has been handed to interactive chat.
    async fn set_gpu_yield(
        &self,
        group: &str,
        holder: &str,
        yielded: bool,
        lease_seconds: u64,
    ) -> Result<(), String> {
        self.post_json(
            "tasks/gpu-yield",
            &json!({"group": group, "holder": holder, "yielded": yielded, "lease_seconds": lease_seconds}),
            Duration::from_secs(30),
        )
        .await
        .map(|_| ())
    }

    /// Whether an interactive priority claim (AI chat) is live for the GPU
    /// group. Treated as inactive on transport errors so indexing never
    /// deadlocks on a broken backend.
    async fn gpu_priority_active(&self, group: &str) -> bool {
        match self
            .get_json(&format!("tasks/priority?group={group}"))
            .await
        {
            Ok(Some(value)) => value
                .get("active")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            _ => false,
        }
    }

    async fn push_summary_event(&self, file_uuid: &str, event: Value) {
        let _ = self
            .post_json(
                &format!("files/{file_uuid}/summary/push"),
                &json!({ "event": event }),
                Duration::from_secs(2),
            )
            .await;
    }

    async fn post_log(&self, uid: u32, action: &str, path: &str, status: i32, detail: &str) {
        let payload = json!({
            "uid": uid,
            "action": action,
            "path": path,
            "status": status,
            "detail": detail,
        });
        let _ = self
            .post_json("logs", &payload, Duration::from_secs(2))
            .await;
    }

    async fn resolve_virtual_metadata(
        &self,
        file_uuid: &str,
    ) -> Result<Option<ResolvedMetadata>, String> {
        let Some(value) = self.get_json(&format!("metadata/uuid/{file_uuid}")).await? else {
            return Ok(None);
        };
        let inode = value.get("inode").and_then(Value::as_object);
        let filename = inode
            .and_then(|obj| obj.get("name"))
            .and_then(Value::as_str)
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
            .or_else(|| {
                value
                    .get("name")
                    .and_then(Value::as_str)
                    .map(|value| value.trim().to_string())
                    .filter(|value| !value.is_empty())
            });
        let path = value
            .get("virtual_path")
            .and_then(Value::as_str)
            .and_then(normalize_virtual_path)
            .or_else(|| {
                value
                    .get("path")
                    .and_then(Value::as_str)
                    .and_then(normalize_virtual_path)
            });

        let Some(filename) = filename else {
            return Ok(None);
        };
        let Some(path) = path else {
            return Ok(None);
        };

        Ok(Some(ResolvedMetadata { filename, path }))
    }

    async fn get_media_metadata(&self, file_uuid: &str) -> Result<Option<Value>, String> {
        self.get_json(&format!("files/{file_uuid}/metadata/media"))
            .await
    }
}

impl EmbeddingRuntime {
    fn from_env() -> Self {
        let env_model = env_string("AI_EMBEDDING_NATIVE_MODEL", DEFAULT_EMBEDDING_NATIVE_MODEL);
        let local_model = native_binaries::llama_model_path();
        let model = if local_model.exists() {
            local_model.display().to_string()
        } else {
            env_model
        };

        Self {
            selections: native_binaries::resolve_llama_embedding_candidates(),
            model,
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
        }
    }

    fn provider_id(&self) -> &'static str {
        "llama.cpp"
    }

    fn model_id(&self) -> &str {
        self.model.as_str()
    }

    async fn embed_texts(&self, texts: &[String]) -> Result<Vec<Vec<f64>>, String> {
        embedding_native::embed_texts(
            &self.selections,
            &self.model,
            texts,
            self.threads,
            self.context,
            self.batch,
            self.ubatch,
            self.gpu_layers,
        )
        .await
    }
}

impl QdrantClient {
    fn new(
        base_url: String,
        api_key: Option<String>,
        collection_name: String,
        vector_size: usize,
    ) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .pool_idle_timeout(Duration::from_secs(60))
            .build()
            .map_err(|error| error.to_string())?;
        Ok(Self {
            client,
            base_url: base_url.trim().trim_end_matches('/').to_string(),
            api_key,
            collection_name,
            vector_size,
        })
    }

    fn url(&self, path: &str) -> String {
        format!(
            "{}/{}",
            self.base_url.trim_end_matches('/'),
            path.trim_start_matches('/')
        )
    }

    fn request(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        let mut request = self.client.request(method, self.url(path));
        if let Some(api_key) = &self.api_key {
            request = request.header("api-key", api_key);
        }
        request
    }

    async fn ensure_collection(&self) -> Result<(), String> {
        let payload = json!({
            "vectors": {
                "size": self.vector_size,
                "distance": "Cosine",
            }
        });
        let response = self
            .request(
                reqwest::Method::PUT,
                &format!("collections/{}", self.collection_name),
            )
            .json(&payload)
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        let status = response.status();
        if !status.is_success() && status != reqwest::StatusCode::CONFLICT {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!(
                "Qdrant collection creation failed: HTTP {status}: {body}"
            ));
        }

        let index_payload = json!({
            "field_name": "unit_index",
            "field_schema": "integer",
        });
        let response = self
            .request(
                reqwest::Method::PUT,
                &format!("collections/{}/index", self.collection_name),
            )
            .json(&index_payload)
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        let status = response.status();
        if !status.is_success() && status != reqwest::StatusCode::CONFLICT {
            let body = response.text().await.unwrap_or_default();
            return Err(format!(
                "Qdrant payload index creation failed: HTTP {status}: {body}"
            ));
        }
        Ok(())
    }

    async fn upsert_points(&self, points: &[Value]) -> Result<(), String> {
        let payload = json!({ "points": points });
        let response = self
            .request(
                reqwest::Method::PUT,
                &format!("collections/{}/points", self.collection_name),
            )
            .query(&[("wait", "true")])
            .json(&payload)
            .timeout(Duration::from_secs(600))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!("Qdrant upsert failed: HTTP {status}: {body}"));
        }
        Ok(())
    }

    async fn delete_by_uuid(&self, file_uuid: &str) -> Result<(), String> {
        let payload = json!({
            "filter": {
                "must": [
                    {
                        "key": "uuid",
                        "match": {
                            "value": file_uuid,
                        }
                    }
                ]
            }
        });
        let response = self
            .request(
                reqwest::Method::POST,
                &format!("collections/{}/points/delete", self.collection_name),
            )
            .query(&[("wait", "true")])
            .json(&payload)
            .timeout(Duration::from_secs(60))
            .send()
            .await
            .map_err(|error| error.to_string())?;
        if !response.status().is_success() {
            let status = response.status();
            let body = response.text().await.unwrap_or_default();
            return Err(format!("Qdrant delete failed: HTTP {status}: {body}"));
        }
        Ok(())
    }
}

/// Normalize any input media into the mono 16 kHz wav whisper.cpp expects.
async fn resample_to_transcription_wav(source_path: &Path, wav_path: &Path) -> Result<(), String> {
    let ffmpeg_args = vec![
        "-hide_banner".to_string(),
        "-loglevel".to_string(),
        "error".to_string(),
        "-nostdin".to_string(),
        "-i".to_string(),
        source_path.to_string_lossy().to_string(),
        "-ar".to_string(),
        TRANSCRIPTION_SAMPLE_RATE.to_string(),
        "-ac".to_string(),
        "1".to_string(),
        "-c:a".to_string(),
        "pcm_s16le".to_string(),
        wav_path.to_string_lossy().to_string(),
    ];
    let ffmpeg_output = Command::new("ffmpeg")
        .args(&ffmpeg_args)
        .output()
        .await
        .map_err(|error| format!("ffmpeg execution failed: {error}"))?;

    if !ffmpeg_output.status.success() {
        let stderr = String::from_utf8_lossy(&ffmpeg_output.stderr)
            .trim()
            .to_string();
        return Err(if stderr.is_empty() {
            "ffmpeg did not produce a normalized wav".to_string()
        } else {
            format!("ffmpeg failed: {stderr}")
        });
    }
    Ok(())
}

fn pick_free_port() -> Option<u16> {
    std::net::TcpListener::bind("127.0.0.1:0")
        .ok()
        .and_then(|listener| listener.local_addr().ok())
        .map(|addr| addr.port())
}

/// A running whisper-server child holding the model for one batch.
pub(crate) struct WhisperServerSession {
    child: tokio::process::Child,
    base_url: String,
    device_label: String,
    client: reqwest::Client,
}

impl WhisperServerSession {
    pub(crate) async fn shutdown(mut self) {
        let _ = self.child.start_kill();
        let _ = self.child.wait().await;
    }
}

impl WhisperRuntime {
    pub(crate) fn is_enabled(&self) -> bool {
        self.enabled
    }

    pub(crate) fn model_path(&self) -> Option<String> {
        self.model.clone()
    }

    pub(crate) fn from_env() -> Self {
        let model = prefer_existing_path(
            env_optional_string("WHISPER_CPP_MODEL")
                .or_else(|| env_optional_string("AI_TRANSCRIPTION_MODEL_PATH")),
            native_binaries::whisper_model_path(),
        );

        // Fallback chain: probe-verified prebuilt bundles first
        // (CUDA/HIP -> Vulkan -> CPU), then explicitly configured or locally
        // built binaries.
        let mut candidates: Vec<WhisperCandidate> = native_binaries::resolve_whisper_candidates()
            .into_iter()
            .map(|selection| WhisperCandidate {
                bin: selection.executable_path.display().to_string(),
                selection: Some(selection),
            })
            .collect();
        let mut push_bin = |bin: String| {
            if !candidates.iter().any(|candidate| candidate.bin == bin) {
                candidates.push(WhisperCandidate {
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
            candidates.push(WhisperCandidate {
                bin: DEFAULT_WHISPER_CPP_BIN.to_string(),
                selection: None,
            });
        }

        Self {
            enabled: model.is_some(),
            candidates,
            model,
            threads: env_usize("WHISPER_CPP_THREADS", DEFAULT_WHISPER_CPP_THREADS),
            max_len: env_usize("WHISPER_CPP_MAX_LEN", DEFAULT_WHISPER_CPP_MAX_LEN),
            beam_size: env_usize("WHISPER_CPP_BEAM_SIZE", DEFAULT_WHISPER_CPP_BEAM_SIZE),
            no_gpu: env_bool("WHISPER_CPP_NO_GPU", false),
            backend_state_dir: backend_runtime::state_dir_from_env(
                "WHISPER_CPP_BACKEND_STATE_DIR",
                Some("GGML_BACKEND_STATE_DIR"),
            ),
        }
    }

    /// Start a whisper-server next to the first usable candidate binary so
    /// the model is loaded once for a whole batch instead of once per file.
    pub(crate) async fn start_server(&self) -> Option<WhisperServerSession> {
        let model = self.model.clone()?;
        if !Path::new(&model).exists() {
            return None;
        }
        for candidate in &self.candidates {
            let server_bin = Path::new(&candidate.bin).parent()?.join("whisper-server");
            if !server_bin.is_file() {
                continue;
            }
            let Some(port) = pick_free_port() else {
                return None;
            };
            let mut command = Command::new(&server_bin);
            command.args([
                "-m",
                &model,
                "--host",
                "127.0.0.1",
                "--port",
                &port.to_string(),
                "-l",
                "auto",
                "-ml",
                &self.max_len.to_string(),
                "-bs",
                &self.beam_size.to_string(),
                "-t",
                &self.threads.to_string(),
            ]);
            if self.no_gpu {
                command.arg("-ng");
            }
            if let Some(state_dir) = self.backend_state_dir.as_ref() {
                command.env("GGML_BACKEND_STATE_DIR", state_dir);
            }
            command
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .kill_on_drop(true);
            let mut child = match command.spawn() {
                Ok(child) => child,
                Err(error) => {
                    eprintln!(
                        "whisper-server: {} failed to start: {error}; trying next backend",
                        candidate.display_label()
                    );
                    continue;
                }
            };
            let client = reqwest::Client::new();
            let base_url = format!("http://127.0.0.1:{port}");
            let mut ready = false;
            for _ in 0..240 {
                if let Ok(Some(status)) = child.try_wait() {
                    eprintln!(
                        "whisper-server: {} exited during startup with {status}",
                        candidate.display_label()
                    );
                    break;
                }
                if let Ok(response) = client
                    .get(&base_url)
                    .timeout(Duration::from_secs(2))
                    .send()
                    .await
                {
                    if response.status().is_success() || response.status().is_client_error() {
                        ready = true;
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
            if ready {
                println!(
                    "whisper-server ready on {base_url} ({})",
                    candidate.display_label()
                );
                return Some(WhisperServerSession {
                    child,
                    base_url,
                    device_label: candidate.display_label(),
                    client,
                });
            }
            let _ = child.start_kill();
            let _ = child.wait().await;
        }
        None
    }

    pub(crate) async fn transcribe_via_server(
        &self,
        session: &WhisperServerSession,
        source_path: &Path,
    ) -> Result<TranscriptionResult, String> {
        let model = self
            .model
            .clone()
            .ok_or_else(|| "whisper.cpp model is not configured".to_string())?;
        let workspace = TempWorkspace::new("rag-whisper-srv");
        let wav_path = workspace.dir.join("input.wav");
        resample_to_transcription_wav(source_path, &wav_path).await?;
        let wav_bytes = fs::read(&wav_path)
            .await
            .map_err(|error| format!("failed to read normalized wav: {error}"))?;
        drop(workspace);

        let part = reqwest::multipart::Part::bytes(wav_bytes)
            .file_name("input.wav")
            .mime_str("audio/wav")
            .map_err(|error| error.to_string())?;
        let form = reqwest::multipart::Form::new()
            .part("file", part)
            .text("response_format", "verbose_json")
            .text("temperature", "0.0")
            .text("beam_size", self.beam_size.to_string())
            .text("best_of", self.beam_size.to_string());
        let response = session
            .client
            .post(format!("{}/inference", session.base_url))
            .multipart(form)
            .timeout(Duration::from_secs(1800))
            .send()
            .await
            .map_err(|error| format!("whisper-server request failed: {error}"))?;
        let status = response.status();
        let payload: Value = response
            .json()
            .await
            .map_err(|error| format!("whisper-server returned invalid JSON: {error}"))?;
        if !status.is_success() {
            return Err(format!("whisper-server failed: HTTP {status}: {payload}"));
        }
        if let Some(error) = payload.get("error").and_then(Value::as_str) {
            return Err(format!("whisper-server failed: {error}"));
        }

        let chunks = extract_transcription_chunks(&payload);
        let language = payload
            .get("language")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let text = extract_transcription_text(&payload, &chunks, &language);
        Ok(TranscriptionResult {
            text,
            language,
            provider: "whisper.cpp".to_string(),
            model,
            device: session.device_label.clone(),
            chunks,
            warnings: Vec::new(),
        })
    }

    /// Device the given run actually used. The process output is the most
    /// reliable signal (ggml prints which backend devices it initialized);
    /// the state dir works when the binaries were built with the backend
    /// state patch. A GPU bundle whose run shows no GPU marker fell back to
    /// CPU inside ggml.
    fn runtime_device(&self, run_output: &str) -> String {
        if self.no_gpu {
            return "cpu".to_string();
        }

        if let Some(label) = backend_runtime::backend_label_from_process_output(run_output) {
            return label;
        }

        if let Some(state_dir) = self.backend_state_dir.as_ref() {
            if let Some(label) = backend_runtime::selected_backend_label_from_state_dir(state_dir) {
                return label;
            }
        }

        "cpu".to_string()
    }

    pub(crate) async fn transcribe_media_file(
        &self,
        source_path: &Path,
        _filename: &str,
        _media_kind: &str,
    ) -> Result<TranscriptionResult, String> {
        if !self.enabled {
            return Err("whisper.cpp model is not configured".to_string());
        }

        let model = self
            .model
            .clone()
            .ok_or_else(|| "whisper.cpp model is not configured".to_string())?;
        if !Path::new(&model).exists() {
            return Err(format!("whisper.cpp model not found: {model}"));
        }

        let workspace = TempWorkspace::new("rag-whisper");
        let wav_path = workspace.dir.join("input.wav");
        let json_prefix = workspace.dir.join("transcript");

        resample_to_transcription_wav(source_path, &wav_path).await?;

        let whisper_args = vec![
            "-m".to_string(),
            model.clone(),
            "-f".to_string(),
            wav_path.to_string_lossy().to_string(),
            "-l".to_string(),
            "auto".to_string(),
            "-ojf".to_string(),
            "-of".to_string(),
            json_prefix.to_string_lossy().to_string(),
            "-ml".to_string(),
            self.max_len.to_string(),
            "-bs".to_string(),
            self.beam_size.to_string(),
            "-t".to_string(),
            self.threads.to_string(),
        ];

        // Try each candidate binary in fallback order
        // (CUDA/HIP -> Vulkan -> CPU); a broken GPU stack must not make
        // transcription fail while a CPU build is available.
        let mut errors: Vec<String> = Vec::new();
        let mut succeeded: Option<(WhisperCandidate, String)> = None;
        for candidate in &self.candidates {
            let mut command = Command::new(&candidate.bin);
            command.args(&whisper_args);
            if let Some(state_dir) = self.backend_state_dir.as_ref() {
                command.env("GGML_BACKEND_STATE_DIR", state_dir);
            }
            if self.no_gpu {
                command.arg("-ng");
            }
            let completed = match run_command_with_live_logging(&mut command, "whisper.cpp").await {
                Ok(completed) => completed,
                Err(error) => {
                    eprintln!(
                        "whisper.cpp: {} failed to start: {error}; trying next backend",
                        candidate.display_label()
                    );
                    errors.push(format!("{}: {error}", candidate.display_label()));
                    continue;
                }
            };
            let stdout_text = String::from_utf8_lossy(&completed.stdout).to_string();
            let stderr_text = String::from_utf8_lossy(&completed.stderr).to_string();
            let run_output = format!("{stdout_text}\n{stderr_text}");
            let backend_label = self.runtime_device(&run_output);
            persist_whisper_run_log(
                source_path,
                &wav_path,
                &json_prefix,
                &candidate.display_label(),
                &backend_label,
                &model,
                self.threads,
                self.max_len,
                &backend_label,
                &completed.status,
                &stdout_text,
                &stderr_text,
            )
            .await;

            if completed.status.success() {
                succeeded = Some((candidate.clone(), run_output));
                break;
            }

            let stderr = stderr_text.trim().to_string();
            let stdout = stdout_text.trim().to_string();
            let detail = if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                format!("whisper.cpp exited with {}", completed.status)
            };
            eprintln!(
                "whisper.cpp: {} failed: {}; trying next backend",
                candidate.display_label(),
                detail.chars().take(300).collect::<String>()
            );
            errors.push(format!("{}: {detail}", candidate.display_label()));
        }

        let Some((_used_candidate, run_output)) = succeeded else {
            return Err(if errors.is_empty() {
                "whisper.cpp did not run".to_string()
            } else {
                format!(
                    "whisper.cpp failed on every backend: {}",
                    errors.join(" | ")
                )
            });
        };

        let json_path = json_prefix.with_extension("json");
        let raw = fs::read_to_string(&json_path)
            .await
            .map_err(|error| format!("whisper.cpp JSON output missing: {error}"))?;
        let payload: Value = serde_json::from_str(&raw)
            .map_err(|error| format!("failed to parse whisper.cpp JSON: {error}"))?;
        let chunks = extract_transcription_chunks(&payload);
        let language = payload
            .get("language")
            .and_then(Value::as_str)
            .or_else(|| {
                payload
                    .get("result")
                    .and_then(Value::as_object)
                    .and_then(|result| result.get("language"))
                    .and_then(Value::as_str)
            })
            .unwrap_or("")
            .trim()
            .to_string();
        let text = extract_transcription_text(&payload, &chunks, &language);

        drop(workspace);
        Ok(TranscriptionResult {
            text,
            language,
            provider: "whisper.cpp".to_string(),
            model,
            device: self.runtime_device(&run_output),
            chunks,
            warnings: Vec::new(),
        })
    }
}

impl TempWorkspace {
    fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("{}-{}", prefix, Uuid::new_v4()));
        let _ = std::fs::create_dir_all(&dir);
        Self { dir }
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

struct ResolvedMetadata {
    filename: String,
    path: String,
}

fn parse_timestamp_string(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(parsed) = trimmed.parse::<f64>() {
        return Some(parsed);
    }

    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"^(?:(\d+):)?(\d+):(\d+)(?:[.,](\d+))?$").expect("valid timestamp regex")
    });
    let caps = re.captures(trimmed)?;
    let hours = caps
        .get(1)
        .and_then(|m| m.as_str().parse::<u64>().ok())
        .unwrap_or(0);
    let minutes = caps.get(2)?.as_str().parse::<u64>().ok()?;
    let seconds = caps.get(3)?.as_str().parse::<u64>().ok()?;
    let fraction = caps.get(4).map(|m| m.as_str()).unwrap_or("");
    let frac = if fraction.is_empty() {
        0.0
    } else {
        format!("0.{fraction}").parse::<f64>().ok()?
    };
    Some((hours * 3600 + minutes * 60 + seconds) as f64 + frac)
}

fn parse_timestamp_value(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) => number.as_f64(),
        Value::String(text) => parse_timestamp_string(text),
        _ => None,
    }
}

fn parse_offset_value(value: &Value) -> Option<f64> {
    match value {
        Value::Number(number) => number.as_f64().map(|value| value / 1000.0),
        Value::String(text) => {
            let trimmed = text.trim();
            if trimmed.is_empty() {
                return None;
            }
            if let Ok(parsed) = trimmed.parse::<f64>() {
                return Some(if parsed > 1000.0 {
                    parsed / 1000.0
                } else {
                    parsed
                });
            }
            parse_timestamp_string(trimmed)
        }
        _ => None,
    }
}

fn extract_transcription_chunks(payload: &Value) -> Vec<TranscriptionChunk> {
    let entries = payload
        .get("transcription")
        .and_then(Value::as_array)
        .or_else(|| payload.get("segments").and_then(Value::as_array))
        .or_else(|| payload.get("chunks").and_then(Value::as_array))
        .cloned()
        .unwrap_or_default();

    let mut chunks = Vec::new();
    for entry in entries {
        let Some(entry_obj) = entry.as_object() else {
            continue;
        };
        let text = entry_obj
            .get("text")
            .or_else(|| entry_obj.get("word"))
            .or_else(|| entry_obj.get("token"))
            .or_else(|| entry_obj.get("segment"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if text.is_empty() {
            continue;
        }
        let mut start = None;
        let mut end = None;
        if let Some(timestamps) = entry_obj.get("timestamps").and_then(Value::as_object) {
            start = timestamps
                .get("from")
                .or_else(|| timestamps.get("start"))
                .and_then(parse_timestamp_value);
            end = timestamps
                .get("to")
                .or_else(|| timestamps.get("end"))
                .and_then(parse_timestamp_value);
        }
        if start.is_none() || end.is_none() {
            if let Some(offsets) = entry_obj.get("offsets").and_then(Value::as_object) {
                if start.is_none() {
                    start = offsets
                        .get("from")
                        .or_else(|| offsets.get("start"))
                        .and_then(parse_offset_value);
                }
                if end.is_none() {
                    end = offsets
                        .get("to")
                        .or_else(|| offsets.get("end"))
                        .and_then(parse_offset_value);
                }
            }
        }
        // HF-style "timestamp" arrays and top-level "start"/"end" (e.g.
        // whisper-server verbose_json segments) are in seconds, not
        // milliseconds — parse_offset_value would divide them by 1000.
        if start.is_none() || end.is_none() {
            if let Some(timestamp) = entry_obj.get("timestamp").and_then(Value::as_array) {
                if timestamp.len() >= 2 {
                    if start.is_none() {
                        start = timestamp.first().and_then(parse_timestamp_value);
                    }
                    if end.is_none() {
                        end = timestamp.get(1).and_then(parse_timestamp_value);
                    }
                }
            }
        }
        if start.is_none() || end.is_none() {
            if start.is_none() {
                start = entry_obj.get("start").and_then(parse_timestamp_value);
            }
            if end.is_none() {
                end = entry_obj.get("end").and_then(parse_timestamp_value);
            }
        }
        let Some(mut start) = start else {
            continue;
        };
        let Some(mut end) = end else {
            continue;
        };
        if end < start {
            std::mem::swap(&mut start, &mut end);
        }
        chunks.push(TranscriptionChunk { text, start, end });
    }
    chunks
}

/// True when a decode collapsed into a repetition loop (e.g. whisper-server
/// hallucinating the same phrase for every window of a song): many chunks
/// but almost no distinct texts. Choruses legitimately repeat lines, so the
/// threshold is deliberately low.
pub(crate) fn transcription_looks_degenerate(result: &TranscriptionResult) -> bool {
    let texts: Vec<&str> = result
        .chunks
        .iter()
        .map(|chunk| chunk.text.trim())
        .filter(|text| !text.is_empty())
        .collect();
    if texts.len() < 8 {
        return false;
    }
    let unique: std::collections::HashSet<&str> = texts.iter().copied().collect();
    (unique.len() as f64) < (texts.len() as f64) * 0.3
}

fn is_cjk_language(language: &str) -> bool {
    matches!(
        language.trim().to_ascii_lowercase().as_str(),
        "ja" | "zh" | "zh-cn" | "zh-tw" | "zh-hans" | "zh-hant" | "ko"
    )
}

fn extract_transcription_text(
    payload: &Value,
    chunks: &[TranscriptionChunk],
    language: &str,
) -> String {
    for key in ["text", "transcript"] {
        if let Some(text) = payload.get(key).and_then(Value::as_str) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }
    if let Some(result) = payload.get("result").and_then(Value::as_object) {
        if let Some(text) = result.get("text").and_then(Value::as_str) {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
    }

    for key in ["transcription", "segments", "chunks"] {
        if let Some(entries) = payload.get(key).and_then(Value::as_array) {
            let texts = entries
                .iter()
                .filter_map(|entry| entry.as_object())
                .map(|entry| {
                    entry
                        .get("text")
                        .or_else(|| entry.get("word"))
                        .or_else(|| entry.get("token"))
                        .or_else(|| entry.get("segment"))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string()
                })
                .filter(|text| !text.is_empty())
                .collect::<Vec<_>>();
            if !texts.is_empty() {
                if is_cjk_language(language) {
                    return texts.join("");
                }
                let combined = texts.join("");
                if combined.chars().any(|ch| {
                    matches!(ch, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}')
                }) && texts.iter().all(|text| !text.chars().any(char::is_whitespace))
                {
                    return combined;
                }
                return texts.join(" ");
            }
        }
    }

    let texts = chunks
        .iter()
        .map(|chunk| chunk.text.trim().to_string())
        .filter(|text| !text.is_empty())
        .collect::<Vec<_>>();
    if texts.is_empty() {
        return String::new();
    }

    if is_cjk_language(language) {
        return texts.join("");
    }

    let combined = texts.join("");
    if combined.chars().any(|ch| {
        matches!(ch, '\u{3040}'..='\u{30ff}' | '\u{3400}'..='\u{4dbf}' | '\u{4e00}'..='\u{9fff}' | '\u{f900}'..='\u{faff}')
    }) && texts.iter().all(|text| !text.chars().any(char::is_whitespace))
    {
        return combined;
    }

    texts.join(" ")
}

async fn fetch_remote_flags(backend: &BackendClient, current: &RemoteFlags) -> RemoteFlags {
    let mut flags = current.clone();
    if let Ok(Some(value)) = backend.get_json("config").await {
        if let Some(enabled) = value.get("ai_processing_enabled").and_then(Value::as_bool) {
            flags.ai_processing_enabled = enabled;
        }
        if let Some(enabled) = value
            .get("image_ai_processing_enabled")
            .and_then(Value::as_bool)
        {
            flags.image_ai_processing_enabled = enabled;
        }
        if let Some(enabled) = value.get("yomitoku_ocr_enabled").and_then(Value::as_bool) {
            flags.yomitoku_ocr_enabled = enabled;
        }
        if let Some(enabled) = value
            .get("whisper_transcription_enabled")
            .and_then(Value::as_bool)
        {
            flags.whisper_transcription_enabled = enabled;
        }
        if let Some(max_pixels) = value
            .get("ai_index_max_image_pixels")
            .and_then(Value::as_u64)
        {
            flags.ai_index_max_image_pixels = max_pixels.max(1);
        }
        if let Some(interval_seconds) = value
            .get("ai_index_video_frame_interval_seconds")
            .and_then(Value::as_u64)
        {
            flags.ai_index_video_frame_interval_seconds = interval_seconds.max(1);
        }
        if let Some(batch_size) = value.get("ai_index_batch_size").and_then(Value::as_u64) {
            flags.ai_index_batch_size = batch_size.max(1);
        }
        if let Some(endpoints) = value
            .get("ai_endpoints")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            flags.ai_endpoints = endpoints.to_string();
        }
        let chat_endpoint = crate::common::config::chat_ollama_endpoint(Some(&flags.ai_endpoints));
        flags.ollama_base_url = chat_endpoint.url;
        flags.active_group = chat_endpoint.group;
        if let Some(model) = value
            .get("ollama_chat_model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            flags.ollama_chat_model = model.to_string();
        }
        if let Some(model) = value
            .get("ollama_vision_model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            flags.ollama_vision_model = model.to_string();
        }
        if let Some(language) = value
            .get("default_language")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            flags.default_language = language.to_string();
        }
    }
    flags
}

fn media_kind_for_filename(filename: &str, media_metadata: Option<&Value>) -> Option<String> {
    if let Some(kind) = media_metadata
        .and_then(|value| value.get("media_type"))
        .and_then(Value::as_str)
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| value == "audio" || value == "video")
    {
        return Some(kind);
    }

    let ext = file_ext_lower(filename);
    if let Some(kind) = media_types::conversion_media_type_for_extension(&ext) {
        if kind == "audio" || kind == "video" {
            return Some(kind.to_string());
        }
    }
    None
}

fn extract_xml_text(data: &[u8]) -> String {
    let Ok(text) = std::str::from_utf8(data) else {
        return String::new();
    };
    let Ok(document) = roxmltree::Document::parse(text) else {
        return String::new();
    };
    let mut chunks = Vec::new();
    for node in document.descendants() {
        if node.is_text() {
            if let Some(text) = node.text() {
                let trimmed = text.trim();
                if !trimmed.is_empty() {
                    chunks.push(trimmed.to_string());
                }
            }
        }
    }
    normalize_whitespace(&chunks.join(" "))
}

fn extract_zip_xml_text(data: &[u8], ext: &str) -> DocumentTextResult {
    use std::io::Cursor;
    let mut warnings = Vec::new();
    let mut archive = match zip::ZipArchive::new(Cursor::new(data)) {
        Ok(archive) => archive,
        Err(error) => {
            return DocumentTextResult {
                text: String::new(),
                method: "zip_xml".to_string(),
                warnings: vec![format!("failed to open archive: {error}")],
            };
        }
    };

    let mut names = Vec::new();
    if ext == "docx" {
        for index in 0..archive.len() {
            if let Ok(file) = archive.by_index(index) {
                let name = file.name().to_string();
                if name == "word/document.xml"
                    || Regex::new(r"^word/(?:header|footer|footnotes|endnotes)\d*\.xml$")
                        .ok()
                        .map(|pattern| pattern.is_match(&name))
                        .unwrap_or(false)
                {
                    names.push(name);
                }
            }
        }
    } else if ext == "pptx" {
        for index in 0..archive.len() {
            if let Ok(file) = archive.by_index(index) {
                let name = file.name().to_string();
                if Regex::new(r"^ppt/slides/slide\d+\.xml$")
                    .ok()
                    .map(|pattern| pattern.is_match(&name))
                    .unwrap_or(false)
                {
                    names.push(name);
                }
            }
        }
        names.sort();
    } else if ext == "xlsx" {
        for index in 0..archive.len() {
            if let Ok(file) = archive.by_index(index) {
                let name = file.name().to_string();
                if name == "xl/sharedStrings.xml"
                    || Regex::new(r"^xl/worksheets/sheet\d+\.xml$")
                        .ok()
                        .map(|pattern| pattern.is_match(&name))
                        .unwrap_or(false)
                {
                    names.push(name);
                }
            }
        }
    } else if matches!(ext, "odt" | "ods" | "odp") {
        names.push("content.xml".to_string());
    }

    let mut chunks = Vec::new();
    for name in names.into_iter().take(160) {
        match archive.by_name(&name) {
            Ok(mut entry) => {
                let mut data = Vec::new();
                if std::io::copy(&mut entry, &mut data).is_ok() {
                    let text = extract_xml_text(&data);
                    if !text.trim().is_empty() {
                        chunks.push(text);
                    }
                }
            }
            Err(error) => warnings.push(format!("failed to read {name}: {error}")),
        }
    }

    DocumentTextResult {
        text: chunks.join("\n"),
        method: "zip_xml".to_string(),
        warnings,
    }
}

fn extract_rtf_text(data: &[u8], mime: &str) -> DocumentTextResult {
    let decoded = decode_text_bytes(data, mime, None);
    let text = Regex::new(r#"\\'[0-9a-fA-F]{2}"#)
        .map(|re| re.replace_all(&decoded, " ").to_string())
        .unwrap_or(decoded);
    let text = Regex::new(r#"\\[a-zA-Z]+\d* ?"#)
        .map(|re| re.replace_all(&text, " ").to_string())
        .unwrap_or(text);
    let text = Regex::new(r#"[{}]"#)
        .map(|re| re.replace_all(&text, " ").to_string())
        .unwrap_or(text);
    DocumentTextResult {
        text: normalize_whitespace(&text),
        method: "rtf".to_string(),
        warnings: Vec::new(),
    }
}

/// Run a text-extraction command, killing it once it outlives the configured
/// timeout.
///
/// The timeouts from `RuntimeConfig` used to be accepted and then ignored, so
/// a wedged `pdftotext`/`soffice` hung this worker indefinitely.
fn run_extraction_command(
    program: &str,
    args: &[String],
    timeout_seconds: u64,
) -> Result<std::process::Output, String> {
    use std::io::Read;
    use std::process::Stdio;

    let mut child = std::process::Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| error.to_string())?;

    // Drain both pipes on their own threads: a full pipe buffer would block
    // the child while we wait for it to exit.
    let mut child_stdout = child.stdout.take();
    let mut child_stderr = child.stderr.take();
    let stdout_reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        if let Some(pipe) = child_stdout.as_mut() {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });
    let stderr_reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        if let Some(pipe) = child_stderr.as_mut() {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });

    let deadline = Instant::now() + Duration::from_secs(timeout_seconds.max(1));
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    let _ = child.kill();
                    break child.wait().map_err(|error| error.to_string())?;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            Err(error) => return Err(error.to_string()),
        }
    };

    let stdout = stdout_reader.join().unwrap_or_default();
    let stderr = stderr_reader.join().unwrap_or_default();
    if timed_out {
        return Err(format!(
            "timed out after {}s and was killed",
            timeout_seconds.max(1)
        ));
    }
    Ok(std::process::Output {
        status,
        stdout,
        stderr,
    })
}

fn extract_pdf_text(source_path: &Path, timeout_seconds: u64) -> DocumentTextResult {
    let Some(binary) = which("pdftotext") else {
        return DocumentTextResult {
            text: String::new(),
            method: "pdftotext".to_string(),
            warnings: vec!["pdftotext is not available".to_string()],
        };
    };

    let args = vec![
        "-layout".to_string(),
        "-enc".to_string(),
        "UTF-8".to_string(),
        "-nopgbrk".to_string(),
        source_path.to_string_lossy().to_string(),
        "-".to_string(),
    ];
    let output = run_extraction_command(&binary, &args, timeout_seconds);
    match output {
        Ok(output) if output.status.success() => DocumentTextResult {
            text: String::from_utf8_lossy(&output.stdout).trim().to_string(),
            method: "pdftotext".to_string(),
            warnings: Vec::new(),
        },
        Ok(output) => {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let detail = if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                format!("pdftotext exited with {}", output.status)
            };
            DocumentTextResult {
                text: String::new(),
                method: "pdftotext".to_string(),
                warnings: vec![detail],
            }
        }
        Err(error) => DocumentTextResult {
            text: String::new(),
            method: "pdftotext".to_string(),
            warnings: vec![format!("pdftotext failed: {error}")],
        },
    }
}

fn extract_with_soffice(source_path: &Path, timeout_seconds: u64) -> DocumentTextResult {
    let Some(binary) = which("soffice").or_else(|| which("libreoffice")) else {
        return DocumentTextResult {
            text: String::new(),
            method: "soffice".to_string(),
            warnings: vec!["soffice is not available".to_string()],
        };
    };

    let workspace = TempWorkspace::new("rag-soffice");
    let args = vec![
        "--headless".to_string(),
        "--convert-to".to_string(),
        "txt:Text".to_string(),
        "--outdir".to_string(),
        workspace.dir.to_string_lossy().to_string(),
        source_path.to_string_lossy().to_string(),
    ];
    let output = run_extraction_command(&binary, &args, timeout_seconds);
    let result = match output {
        Ok(output) if output.status.success() => {
            let expected_names = vec![
                source_path
                    .with_extension("txt")
                    .file_name()
                    .map(|s| s.to_os_string()),
                Some(std::ffi::OsString::from(format!(
                    "{}.txt",
                    source_path
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("output")
                ))),
            ];
            let mut found = None;
            for candidate in expected_names.into_iter().flatten() {
                let candidate_path = workspace.dir.join(candidate);
                if candidate_path.exists() {
                    found = Some(candidate_path);
                    break;
                }
            }
            if found.is_none() {
                if let Ok(entries) = std::fs::read_dir(&workspace.dir) {
                    for entry in entries.flatten() {
                        if entry
                            .path()
                            .extension()
                            .and_then(|s| s.to_str())
                            .map(|ext| ext.eq_ignore_ascii_case("txt"))
                            .unwrap_or(false)
                        {
                            found = Some(entry.path());
                            break;
                        }
                    }
                }
            }
            if let Some(path) = found {
                match std::fs::read_to_string(&path) {
                    Ok(text) => DocumentTextResult {
                        text: normalize_whitespace(&text),
                        method: "soffice".to_string(),
                        warnings: Vec::new(),
                    },
                    Err(error) => DocumentTextResult {
                        text: String::new(),
                        method: "soffice".to_string(),
                        warnings: vec![format!("failed to read soffice output: {error}")],
                    },
                }
            } else {
                DocumentTextResult {
                    text: String::new(),
                    method: "soffice".to_string(),
                    warnings: vec!["soffice did not create a text file".to_string()],
                }
            }
        }
        Ok(output) => {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let detail = if !stderr.is_empty() {
                stderr
            } else if !stdout.is_empty() {
                stdout
            } else {
                format!("soffice exited with {}", output.status)
            };
            DocumentTextResult {
                text: String::new(),
                method: "soffice".to_string(),
                warnings: vec![detail],
            }
        }
        Err(error) => DocumentTextResult {
            text: String::new(),
            method: "soffice".to_string(),
            warnings: vec![format!("soffice failed: {error}")],
        },
    };
    drop(workspace);
    result
}

fn extract_document_text(
    filename: &str,
    file_bytes: &[u8],
    config: &RuntimeConfig,
) -> DocumentTextResult {
    let ext = file_ext_lower(filename);
    match ext.as_str() {
        "pdf" => {
            let workspace = TempWorkspace::new("rag-pdf");
            let input_path = workspace.dir.join(format!("input.{}", ext));
            let _ = std::fs::write(&input_path, file_bytes);
            let result = extract_pdf_text(&input_path, config.pdf_to_text_timeout_seconds);
            drop(workspace);
            result
        }
        "docx" | "pptx" | "xlsx" | "odt" | "ods" | "odp" => extract_zip_xml_text(file_bytes, &ext),
        "rtf" => extract_rtf_text(file_bytes, "text/rtf"),
        "doc" | "ppt" | "xls" => {
            let workspace = TempWorkspace::new("rag-soffice-src");
            let input_path = workspace.dir.join(format!("input.{}", ext));
            let _ = std::fs::write(&input_path, file_bytes);
            let result = extract_with_soffice(&input_path, config.soffice_timeout_seconds);
            drop(workspace);
            result
        }
        _ => {
            if is_document_extension(&ext) {
                let workspace = TempWorkspace::new("rag-doc");
                let input_path = workspace.dir.join(format!("input.{}", ext));
                let _ = std::fs::write(&input_path, file_bytes);
                let result = extract_with_soffice(&input_path, config.soffice_timeout_seconds);
                drop(workspace);
                result
            } else {
                DocumentTextResult {
                    text: String::new(),
                    method: "none".to_string(),
                    warnings: vec![format!("unsupported document extension: {ext}")],
                }
            }
        }
    }
}

fn which(program: &str) -> Option<String> {
    let path = std::env::var_os("PATH")?;
    for candidate in std::env::split_paths(&path) {
        let full = candidate.join(program);
        if full.exists() {
            return Some(full.to_string_lossy().to_string());
        }
    }
    None
}

async fn log_index_event(
    backend: &BackendClient,
    action: &str,
    file_uuid: Option<&str>,
    filename: Option<&str>,
    path: Option<&str>,
    task_id: Option<&str>,
    stage: Option<&str>,
    status: i32,
    extra: Option<&str>,
) {
    let target = normalized_target(filename, file_uuid);
    let detail = build_index_log_detail(file_uuid, filename, path, task_id, stage, extra);
    if status == 0 {
        println!("AI index {}: {}", action.to_lowercase(), detail);
    } else {
        eprintln!("AI index {}: {}", action.to_lowercase(), detail);
    }
    backend
        .post_log(1000, action, &target, status, &detail)
        .await;
}

/// Stable identity of this worker (also the queue-slot holder). Stable
/// across restarts so a new incarnation can reclaim its predecessor's tasks
/// and slots immediately; override with RAG_WORKER_ID when running several
/// index workers against one backend.
fn worker_identity() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(|| env_string("RAG_WORKER_ID", "rag-index-worker"))
        .as_str()
}

/// Evict whatever is resident on every endpoint of `group` (Ollama models
/// via keep_alive 0, service processes via their unload API).
async fn unload_group_endpoints(
    http: &reqwest::Client,
    token: &Option<String>,
    flags: &RemoteFlags,
    group: &str,
) {
    let endpoints = crate::common::config::resolve_ai_endpoints(Some(&flags.ai_endpoints));
    for endpoint in endpoints {
        if endpoint.group != group {
            continue;
        }
        if endpoint.service == "ollama" {
            unload_all_ollama_models(http, &endpoint.url).await;
        } else {
            let mut request = http
                .post(format!("{}/api/ai/unload", endpoint.url))
                .timeout(Duration::from_secs(120));
            if let Some(token) = token {
                request = request.header("X-Internal-Token", token);
            }
            let _ = request.send().await;
        }
    }
}

/// Pause at an item boundary while AI chat holds the priority claim for the
/// group this batch is running on.
///
/// Called between batch items so an interactive chat turn only ever waits
/// for the single in-flight item. When pausing (and again when resuming,
/// because the chat model is then resident), every endpoint in the group is
/// evicted so models never overlap on the resource.
async fn pause_for_interactive_gpu(
    backend: &BackendClient,
    http: &reqwest::Client,
    flags: &RemoteFlags,
) {
    let group = flags.active_group.as_str();
    if !backend.gpu_priority_active(group).await {
        return;
    }
    println!("Index batch pausing: AI chat holds priority on {group}");
    unload_group_endpoints(http, &backend.internal_token, flags, group).await;
    // Mark this holder as yielded so the chat UI knows the resource is free
    // even though the batch slot is still held for the resume.
    let _ = backend
        .set_gpu_yield(group, worker_identity(), true, 120)
        .await;
    loop {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let _ = backend
            .set_gpu_yield(group, worker_identity(), true, 120)
            .await;
        if !backend.gpu_priority_active(group).await {
            let _ = backend
                .set_gpu_yield(group, worker_identity(), false, 0)
                .await;
            unload_group_endpoints(http, &backend.internal_token, flags, group).await;
            println!("Index batch resuming: priority released on {group}");
            return;
        }
    }
}

/// Ask Ollama to unload the model right away (empty chat with keep_alive 0)
/// so the next stage gets the VRAM instead of waiting for Ollama's timer.
async fn unload_ollama_model(client: &reqwest::Client, base_url: &str, model: &str) {
    let body = json!({
        "model": model,
        "messages": [],
        "keep_alive": 0,
        "stream": false,
    });
    let _ = client
        .post(format!("{}/api/chat", base_url.trim_end_matches('/')))
        .json(&body)
        .timeout(Duration::from_secs(60))
        .send()
        .await;
}

/// Models currently resident in Ollama (via /api/ps).
async fn loaded_ollama_models(client: &reqwest::Client, base_url: &str) -> Vec<String> {
    match client
        .get(format!("{}/api/ps", base_url.trim_end_matches('/')))
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        Ok(response) => response
            .json::<Value>()
            .await
            .ok()
            .and_then(|payload| {
                payload
                    .get("models")
                    .and_then(Value::as_array)
                    .map(|models| {
                        models
                            .iter()
                            .filter_map(|model| model.get("name").and_then(Value::as_str))
                            .map(str::to_string)
                            .collect()
                    })
            })
            .unwrap_or_default(),
        Err(_) => Vec::new(),
    }
}

/// Unload EVERY model resident in Ollama (the AI-chat model included) and
/// wait until /api/ps reports none, so the next stage never overlaps another
/// model in VRAM. Bounded so a wedged Ollama cannot stall the worker.
async fn unload_all_ollama_models(client: &reqwest::Client, base_url: &str) {
    for _ in 0..30 {
        let loaded = loaded_ollama_models(client, base_url).await;
        if loaded.is_empty() {
            return;
        }
        for model in &loaded {
            unload_ollama_model(client, base_url, model).await;
        }
        tokio::time::sleep(Duration::from_millis(1000)).await;
    }
    eprintln!("Ollama still reports resident models after unload requests; continuing");
}

/// Drop the AI worker's loaded models (Yomitoku etc.) immediately instead of
/// waiting for its idle unloader.
async fn unload_ai_worker_models(ocr_client: &BackendClient) {
    let _ = ocr_client
        .post_json_value("api/ai/unload", &json!({}), Duration::from_secs(60))
        .await;
}

/// Rebuild the finalize-stage inputs from the per-model child results.
fn precomputed_from_results(results: Vec<(String, Value)>) -> PrecomputedMedia {
    let mut pre = PrecomputedMedia::default();
    let string_list = |value: Option<&Value>| -> Vec<String> {
        value
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default()
    };
    let ensure_image = |pre: &mut PrecomputedMedia| {
        if pre.image.is_none() {
            pre.image = Some(PrecomputedImage {
                caption_selection: CaptionModelSelection {
                    model: None,
                    warnings: Vec::new(),
                },
                caption_text: String::new(),
                caption_warnings: Vec::new(),
                ocr: OcrOutcome::default(),
            });
        }
    };
    for (kind, result) in results {
        match kind.as_str() {
            "ollama" => {
                if let Some(units) = result.get("frame_units") {
                    let frame_units: Vec<IndexUnit> =
                        serde_json::from_value(units.clone()).unwrap_or_default();
                    pre.video = Some(PrecomputedVideo {
                        temp_path: None,
                        frame_units,
                    });
                } else {
                    ensure_image(&mut pre);
                    let image = pre.image.as_mut().unwrap();
                    image.caption_selection = CaptionModelSelection {
                        model: result
                            .get("caption_model")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        warnings: string_list(result.get("selection_warnings")),
                    };
                    image.caption_text = result
                        .get("caption_text")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    image.caption_warnings = string_list(result.get("caption_warnings"));
                    if let Some(error) = result.get("error").and_then(Value::as_str) {
                        image.caption_warnings.push(error.to_string());
                    }
                }
            }
            "yomitoku" => {
                ensure_image(&mut pre);
                let image = pre.image.as_mut().unwrap();
                image.ocr = OcrOutcome {
                    text: result
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    provider: result
                        .get("provider")
                        .and_then(Value::as_str)
                        .unwrap_or("disabled")
                        .to_string(),
                    device: result
                        .get("device")
                        .and_then(Value::as_str)
                        .unwrap_or("disabled")
                        .to_string(),
                    warnings: string_list(result.get("warnings")),
                };
                if let Some(error) = result.get("error").and_then(Value::as_str) {
                    image.ocr.warnings.push(error.to_string());
                }
            }
            "whisper" => {
                pre.transcription = result
                    .get("transcription")
                    .and_then(|value| serde_json::from_value(value.clone()).ok());
            }
            _ => {}
        }
    }
    pre
}

enum CoordinationOutcome {
    Finalized(bool),
    SpawnedChildren,
}

fn child_task(parent: &Task, model: &str, extra: Value) -> (String, Task) {
    let mut payload = parent.payload.clone();
    if let (Some(target), Some(extra)) = (payload.as_object_mut(), extra.as_object()) {
        for (key, value) in extra {
            target.insert(key.clone(), value.clone());
        }
    }
    (
        format!("tasks:{model}"),
        Task {
            id: format!("{}-{}", parent.id, model),
            task_type: model.to_string(),
            payload,
        },
    )
}

/// Phase 1: classify the file and fan out per-model child tasks (ollama /
/// yomitoku / whisper). Phase 2 (when child results exist): finalize with
/// the collected results — chunking, embedding and the Qdrant upsert, which
/// only need the always-resident embedding server.
#[allow(clippy::too_many_arguments)]
async fn coordinate_or_finalize(
    config: &RuntimeConfig,
    backend: &BackendClient,
    ocr_client: &BackendClient,
    qdrant: &QdrantClient,
    embedding_client: &reqwest::Client,
    task: &Task,
    remote_flags: &RemoteFlags,
) -> CoordinationOutcome {
    let results = backend.child_results(&task.id).await.unwrap_or_default();
    if !results.is_empty() {
        let pre = precomputed_from_results(results);
        let success = process_ingestion(
            config,
            backend,
            ocr_client,
            qdrant,
            embedding_client,
            task,
            remote_flags,
            Some(pre),
        )
        .await;
        return CoordinationOutcome::Finalized(success);
    }

    // Phase 1: decide which models this file needs.
    let mut children: Vec<(String, Task)> = Vec::new();
    if remote_flags.ai_processing_enabled {
        if let Some(file_uuid) = task.payload.get("uuid").and_then(Value::as_str) {
            if let Ok(Some(resolved)) = backend.resolve_virtual_metadata(file_uuid).await {
                // Classification must mirror process_ingestion: images by
                // extension, audio/video via media metadata + the wider
                // conversion extension lists (plain extension mapping does
                // not know audio formats).
                let is_image =
                    media_types::media_kind_for_name(&resolved.filename) == Some("image");
                let media_kind = if is_image {
                    None
                } else {
                    let media_metadata =
                        backend.get_media_metadata(file_uuid).await.unwrap_or(None);
                    media_kind_for_filename(&resolved.filename, media_metadata.as_ref())
                };
                let kind: Option<&str> = if is_image {
                    Some("image")
                } else {
                    media_kind.as_deref()
                };
                let extra = json!({
                    "filename": resolved.filename,
                    "path": resolved.path,
                });
                match kind {
                    Some("image") => {
                        if remote_flags.image_ai_processing_enabled {
                            let mut extra = extra.clone();
                            extra["media"] = json!("image");
                            children.push(child_task(task, "ollama", extra));
                        }
                        if remote_flags.yomitoku_ocr_enabled {
                            children.push(child_task(task, "yomitoku", extra.clone()));
                        }
                    }
                    Some("video") => {
                        if remote_flags.image_ai_processing_enabled {
                            let mut frame_extra = extra.clone();
                            frame_extra["media"] = json!("video");
                            children.push(child_task(task, "ollama", frame_extra));
                        }
                        if remote_flags.whisper_transcription_enabled {
                            let mut whisper_extra = extra.clone();
                            whisper_extra["media"] = json!("video");
                            children.push(child_task(task, "whisper", whisper_extra));
                        }
                    }
                    Some("audio") => {
                        if remote_flags.whisper_transcription_enabled {
                            let mut whisper_extra = extra.clone();
                            whisper_extra["media"] = json!("audio");
                            children.push(child_task(task, "whisper", whisper_extra));
                        }
                    }
                    _ => {}
                }
            }
        }
    }

    if children.is_empty() {
        let success = process_ingestion(
            config,
            backend,
            ocr_client,
            qdrant,
            embedding_client,
            task,
            remote_flags,
            None,
        )
        .await;
        return CoordinationOutcome::Finalized(success);
    }

    match backend.spawn_children(&task.id, &children).await {
        Ok(()) => CoordinationOutcome::SpawnedChildren,
        Err(error) => {
            eprintln!(
                "RAG index worker failed to spawn children for {}: {error}; processing inline",
                task.id
            );
            let success = process_ingestion(
                config,
                backend,
                ocr_client,
                qdrant,
                embedding_client,
                task,
                remote_flags,
                None,
            )
            .await;
            CoordinationOutcome::Finalized(success)
        }
    }
}

fn child_payload_fields(task: &Task) -> (String, String, Option<String>) {
    let file_uuid = task
        .payload
        .get("uuid")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    let filename = task
        .payload
        .get("filename")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();
    let path = task
        .payload
        .get("path")
        .and_then(Value::as_str)
        .map(str::to_string);
    (file_uuid, filename, path)
}

/// 到達不能になったサービス待ちでタスクを返すときの再クレーム遅延。
const UNREACHABLE_RELEASE_DELAY_SECONDS: u64 = 60;

/// サービスプロセスが応答するかだけを確認する。HTTP ステータスは問わない
/// (4xx/5xx でも応答があれば「生きている」)。接続拒否・タイムアウト・名前
/// 解決失敗などトランスポートエラーのみ false。
async fn service_reachable(
    http: &reqwest::Client,
    token: &Option<String>,
    service: &str,
    base_url: &str,
) -> bool {
    let url = if service == "ollama" {
        format!("{}/api/version", base_url.trim_end_matches('/'))
    } else {
        format!("{}/api/ai/status", base_url.trim_end_matches('/'))
    };
    let mut request = http.get(url).timeout(Duration::from_secs(5));
    if let Some(token) = token {
        request = request.header("X-Internal-Token", token);
    }
    request.send().await.is_ok()
}

/// タスクを attempt 消費なしでキューへ返す。サービスが到達不能な間は
/// 空結果で完了させず、仕事をそのまま保存して復帰を待つ。
async fn release_batch(backend: &BackendClient, tasks: &[Task], reason: &str) {
    for task in tasks {
        if let Err(error) = backend
            .release_task(&task.id, UNREACHABLE_RELEASE_DELAY_SECONDS)
            .await
        {
            eprintln!(
                "RAG index worker failed to release task {}: {error}",
                task.id
            );
        }
    }
    eprintln!(
        "RAG index worker released {} task(s) back to the queue: {reason}",
        tasks.len()
    );
}

/// Caption every claimed ollama task while the vision model is resident,
/// then unload Ollama entirely (verified).
async fn process_ollama_batch(
    backend: &BackendClient,
    ollama_client: &reqwest::Client,
    tasks: &[Task],
    remote_flags: &RemoteFlags,
) {
    let caption_selection = if remote_flags.image_ai_processing_enabled {
        select_caption_model(
            ollama_client,
            &remote_flags.ollama_base_url,
            &remote_flags.ollama_chat_model,
            &remote_flags.ollama_vision_model,
        )
        .await
    } else {
        CaptionModelSelection {
            model: None,
            warnings: Vec::new(),
        }
    };
    // Clear anything resident (e.g. the chat model) before captioning.
    if caption_selection.model.is_some() {
        unload_all_ollama_models(ollama_client, &remote_flags.ollama_base_url).await;
    }

    for (index, task) in tasks.iter().enumerate() {
        // Ollama がバッチ途中で落ちたら、残りは空結果で完了させず返す。
        if caption_selection.model.is_some()
            && !service_reachable(
                ollama_client,
                &backend.internal_token,
                "ollama",
                &remote_flags.ollama_base_url,
            )
            .await
        {
            release_batch(backend, &tasks[index..], "ollama became unreachable").await;
            return;
        }
        let (file_uuid, filename, path) = child_payload_fields(task);
        let is_video = task.payload.get("media").and_then(Value::as_str) == Some("video");
        let result = if let Some(model) = caption_selection.model.as_ref() {
            pause_for_interactive_gpu(backend, ollama_client, remote_flags).await;
            let media_metadata = backend.get_media_metadata(&file_uuid).await.unwrap_or(None);
            if is_video {
                let ext = file_ext_lower(&filename);
                let suffix = if ext.is_empty() {
                    ".bin".to_string()
                } else {
                    format!(".{ext}")
                };
                match backend
                    .download_to_temp(
                        &format!("files/{file_uuid}"),
                        &suffix,
                        Duration::from_secs(300),
                    )
                    .await
                {
                    Ok(Some(temp_path)) => {
                        let frame_units = build_video_frame_caption_units(
                            backend,
                            ollama_client,
                            &temp_path,
                            &file_uuid,
                            &filename,
                            path.as_deref(),
                            &task.id,
                            remote_flags,
                            media_metadata.as_ref(),
                            &caption_selection,
                        )
                        .await;
                        let _ = fs::remove_file(&temp_path).await;
                        json!({
                            "frame_units": frame_units,
                            "selection_warnings": caption_selection.warnings,
                        })
                    }
                    _ => json!({
                        "frame_units": [],
                        "selection_warnings": caption_selection.warnings,
                        "error": "failed to download video for frame captioning",
                    }),
                }
            } else {
                match fetch_image_payload(
                    backend,
                    &file_uuid,
                    remote_flags.ai_index_max_image_pixels,
                )
                .await
                {
                    Ok(payload) => {
                        let (caption_text, mut caption_warnings) = caption_image_payload(
                            backend,
                            ollama_client,
                            &file_uuid,
                            &filename,
                            path.as_deref(),
                            &task.id,
                            remote_flags,
                            media_metadata.as_ref(),
                            model,
                            &payload.bytes,
                        )
                        .await;
                        if let Some(warning) = payload.warning {
                            caption_warnings.push(warning);
                        }
                        json!({
                            "caption_model": model,
                            "caption_text": caption_text,
                            "caption_warnings": caption_warnings,
                            "selection_warnings": caption_selection.warnings,
                        })
                    }
                    Err(()) => json!({
                        "caption_model": model,
                        "caption_text": "",
                        "caption_warnings": ["failed to fetch image payload"],
                        "selection_warnings": caption_selection.warnings,
                    }),
                }
            }
        } else if is_video {
            json!({"frame_units": [], "selection_warnings": caption_selection.warnings})
        } else {
            json!({
                "caption_model": null,
                "caption_text": "",
                "caption_warnings": [],
                "selection_warnings": caption_selection.warnings,
            })
        };
        if let Err(error) = backend.complete_child(&task.id, &result).await {
            eprintln!("RAG index worker failed to report ollama result: {error}");
        }
    }

    if caption_selection.model.is_some() {
        unload_all_ollama_models(ollama_client, &remote_flags.ollama_base_url).await;
    }
}

/// OCR every claimed yomitoku task while the model is resident, then unload
/// the AI worker's models.
async fn process_yomitoku_batch(
    backend: &BackendClient,
    ocr_client: &BackendClient,
    ollama_client: &reqwest::Client,
    service_url: &str,
    tasks: &[Task],
    remote_flags: &RemoteFlags,
) {
    let mut ocr_ran = false;
    for (index, task) in tasks.iter().enumerate() {
        // OCR サービスがバッチ途中で落ちたら、残りは空結果で完了させず返す。
        if remote_flags.yomitoku_ocr_enabled
            && !service_reachable(
                ollama_client,
                &backend.internal_token,
                "yomitoku",
                service_url,
            )
            .await
        {
            release_batch(backend, &tasks[index..], "yomitoku service became unreachable").await;
            if ocr_ran {
                unload_ai_worker_models(ocr_client).await;
            }
            return;
        }
        let (file_uuid, filename, _path) = child_payload_fields(task);
        pause_for_interactive_gpu(backend, ollama_client, remote_flags).await;
        let result = if remote_flags.yomitoku_ocr_enabled {
            match fetch_image_payload(backend, &file_uuid, remote_flags.ai_index_max_image_pixels)
                .await
            {
                Ok(payload) => {
                    let mut ocr = ocr_image_payload(
                        backend,
                        ocr_client,
                        &file_uuid,
                        &filename,
                        &payload.bytes,
                        &payload.mime,
                    )
                    .await;
                    ocr_ran = true;
                    if let Some(warning) = payload.warning {
                        ocr.warnings.push(warning);
                    }
                    json!({
                        "text": ocr.text,
                        "provider": ocr.provider,
                        "device": ocr.device,
                        "warnings": ocr.warnings,
                    })
                }
                Err(()) => json!({
                    "text": "", "provider": "disabled", "device": "disabled",
                    "warnings": ["failed to fetch image payload"],
                }),
            }
        } else {
            json!({"text": "", "provider": "disabled", "device": "disabled", "warnings": []})
        };
        if let Err(error) = backend.complete_child(&task.id, &result).await {
            eprintln!("RAG index worker failed to report yomitoku result: {error}");
        }
    }
    if ocr_ran {
        unload_ai_worker_models(ocr_client).await;
    }
}

/// Send one media file to the standalone whisper service.
async fn transcribe_via_whisper_service(
    http: &reqwest::Client,
    token: &Option<String>,
    service_url: &str,
    media_path: &Path,
    filename: &str,
) -> Result<TranscriptionResult, String> {
    let file = tokio::fs::File::open(media_path)
        .await
        .map_err(|error| format!("failed to open media file: {error}"))?;
    let stream = tokio_util::io::ReaderStream::new(file);
    let part = reqwest::multipart::Part::stream(reqwest::Body::wrap_stream(stream))
        .file_name(filename.to_string());
    let form = reqwest::multipart::Form::new().part("file", part);
    let mut request = http
        .post(format!(
            "{}/api/ai/transcribe",
            service_url.trim_end_matches('/')
        ))
        .multipart(form)
        .timeout(Duration::from_secs(3600));
    if let Some(token) = token {
        request = request.header("X-Internal-Token", token);
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("whisper service request failed: {error}"))?;
    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        return Err(format!("whisper service failed: HTTP {status}: {body}"));
    }
    response
        .json::<TranscriptionResult>()
        .await
        .map_err(|error| format!("whisper service returned invalid JSON: {error}"))
}

/// Transcribe every claimed whisper task through the standalone whisper
/// service (it keeps the model resident for the whole batch and evicts it
/// on the trailing unload).
async fn process_whisper_batch(
    backend: &BackendClient,
    ollama_client: &reqwest::Client,
    service_url: &str,
    tasks: &[Task],
    remote_flags: &RemoteFlags,
) {
    for (index, task) in tasks.iter().enumerate() {
        // whisper サービスがバッチ途中で落ちたら、残りは空結果で完了させず返す。
        if remote_flags.whisper_transcription_enabled
            && !service_reachable(
                ollama_client,
                &backend.internal_token,
                "whisper",
                service_url,
            )
            .await
        {
            release_batch(backend, &tasks[index..], "whisper service became unreachable").await;
            return;
        }
        let (file_uuid, filename, path) = child_payload_fields(task);
        pause_for_interactive_gpu(backend, ollama_client, remote_flags).await;
        let ext = file_ext_lower(&filename);
        let suffix = if ext.is_empty() {
            ".bin".to_string()
        } else {
            format!(".{ext}")
        };
        let started_at = Instant::now();
        let result = match backend
            .download_to_temp(
                &format!("files/{file_uuid}"),
                &suffix,
                Duration::from_secs(300),
            )
            .await
        {
            Ok(Some(temp_path)) => {
                let outcome = transcribe_via_whisper_service(
                    ollama_client,
                    &backend.internal_token,
                    service_url,
                    &temp_path,
                    &filename,
                )
                .await;
                let _ = fs::remove_file(&temp_path).await;
                match outcome {
                    Ok(transcription) => {
                        log_index_event(
                            backend,
                            "TRANSCRIBE",
                            Some(&file_uuid),
                            Some(&filename),
                            path.as_deref(),
                            Some(&task.id),
                            Some("transcribe"),
                            0,
                            Some(&format!(
                                "duration_ms={}; provider={}; model={}; device={}; text_chars={}",
                                elapsed_ms(&started_at),
                                transcription.provider,
                                transcription.model,
                                transcription.device,
                                transcription.text.chars().count()
                            )),
                        )
                        .await;
                        json!({"transcription": transcription})
                    }
                    Err(error) => {
                        log_index_event(
                            backend,
                            "ERROR",
                            Some(&file_uuid),
                            Some(&filename),
                            path.as_deref(),
                            Some(&task.id),
                            Some("transcribe"),
                            1,
                            Some(&format!(
                                "duration_ms={}; transcription failed: {error}",
                                elapsed_ms(&started_at)
                            )),
                        )
                        .await;
                        json!({"error": error})
                    }
                }
            }
            _ => json!({"error": "failed to download media for transcription"}),
        };
        if let Err(error) = backend.complete_child(&task.id, &result).await {
            eprintln!("RAG index worker failed to report whisper result: {error}");
        }
    }
}

async fn process_ingestion(
    config: &RuntimeConfig,
    backend: &BackendClient,
    ocr_client: &BackendClient,
    qdrant: &QdrantClient,
    embedding_client: &reqwest::Client,
    task: &Task,
    remote_flags: &RemoteFlags,
    precomputed: Option<PrecomputedMedia>,
) -> bool {
    let mut precomputed = precomputed.unwrap_or_default();
    let task_id = task.id.as_str();
    let payload = task.payload.as_object().cloned().unwrap_or_default();
    let file_uuid = payload
        .get("uuid")
        .and_then(Value::as_str)
        .map(str::to_string);
    let task_filename = payload
        .get("filename")
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();
    let task_path = payload
        .get("path")
        .and_then(Value::as_str)
        .and_then(normalize_virtual_path);

    let Some(file_uuid) = file_uuid else {
        log_index_event(
            backend,
            "ERROR",
            None,
            Some(&task_filename),
            task_path.as_deref(),
            Some(task_id),
            None,
            1,
            Some("missing uuid in task payload"),
        )
        .await;
        return false;
    };

    let resolved = match backend.resolve_virtual_metadata(&file_uuid).await {
        Ok(Some(value)) => value,
        Ok(None) => {
            // The file was deleted while the task sat in the queue: nothing
            // to index. Clean up any stale vectors and complete the task
            // instead of retrying.
            let _ = qdrant.delete_by_uuid(&file_uuid).await;
            log_index_event(
                backend,
                "SKIPPED",
                Some(&file_uuid),
                Some(&task_filename),
                task_path.as_deref(),
                Some(task_id),
                None,
                0,
                Some("file no longer exists; skipping index"),
            )
            .await;
            return true;
        }
        Err(error) => {
            log_index_event(
                backend,
                "ERROR",
                Some(&file_uuid),
                Some(&task_filename),
                task_path.as_deref(),
                Some(task_id),
                None,
                1,
                Some(&error),
            )
            .await;
            return false;
        }
    };

    let filename = resolved.filename;
    let path = resolved.path;
    log_index_event(
        backend,
        "PATH_RESOLVE",
        Some(&file_uuid),
        Some(&filename),
        Some(&path),
        Some(task_id),
        None,
        0,
        Some("path_source=backend_metadata"),
    )
    .await;

    if !remote_flags.ai_processing_enabled {
        log_index_event(
            backend,
            "SKIP",
            Some(&file_uuid),
            Some(&filename),
            Some(&path),
            Some(task_id),
            None,
            0,
            Some("ai_processing_enabled=false"),
        )
        .await;
        return true;
    }

    log_index_event(
        backend,
        "START",
        Some(&file_uuid),
        Some(&filename),
        Some(&path),
        Some(task_id),
        None,
        0,
        None,
    )
    .await;
    backend
        .push_summary_event(
            &file_uuid,
            json!({
                "status": "generating",
                "stage": "fetching",
            }),
        )
        .await;

    let ext = file_ext_lower(&filename);
    let is_text = is_text_extension(&ext) || ext.is_empty();
    let is_document = is_document_extension(&ext);
    let is_image = media_types::media_kind_for_name(&filename) == Some("image");
    let ctx = IngestionContext {
        config,
        backend,
        ocr_client,
        embedding_client,
        remote_flags,
        task_id,
        file_uuid: &file_uuid,
        filename: &filename,
        path: &path,
        ext: &ext,
    };

    let outcome = if is_image {
        build_image_modality(&ctx, &mut precomputed).await
    } else if is_text {
        build_text_modality(&ctx).await
    } else if is_document {
        build_document_modality(&ctx).await
    } else {
        build_media_modality(&ctx, &mut precomputed).await
    };
    // `None` means the branch already logged its own ERROR.
    let Some(ModalityOutcome { units, stage }) = outcome else {
        return false;
    };

    finalize_units(&ctx, qdrant, units, stage).await
}

/// Everything after the modality branches: embed, check the vector dimension,
/// build points, replace the file's vectors in Qdrant, and push the summary.
///
/// All four modalities converge here, which is why this is not folded into any
/// one of them. `stage` is the branch that produced `units`, and is echoed in
/// every log line so a failure here still says which pipeline it came from.
async fn finalize_units(
    ctx: &IngestionContext<'_>,
    qdrant: &QdrantClient,
    units: Vec<IndexUnit>,
    stage: &str,
) -> bool {
    let IngestionContext {
        config,
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ..
    } = *ctx;
    if units.is_empty() {
        // Empty files (e.g. a freshly created blank .txt) legitimately
        // produce no units: retrying cannot change that, and the next
        // FileModified re-enqueues once content exists. Drop any stale
        // vectors so a file that was emptied stops matching its old text.
        let _ = qdrant.delete_by_uuid(file_uuid).await;
        log_index_event(
            backend,
            "SKIPPED",
            Some(file_uuid),
            Some(filename),
            Some(path),
            Some(task_id),
            Some(stage),
            0,
            Some("no indexable content (empty file); skipping index"),
        )
        .await;
        backend
            .push_summary_event(
                file_uuid,
                json!({
                    "status": "completed",
                    "stage": stage,
                    "message": "No indexable content (empty file)",
                }),
            )
            .await;
        return true;
    }

    let mut unit_types = std::collections::BTreeMap::<String, usize>::new();
    for unit in &units {
        *unit_types.entry(unit.unit_type.clone()).or_default() += 1;
    }

    backend
        .push_summary_event(
            file_uuid,
            json!({
                "status": "generating",
                "stage": "embedding",
            }),
        )
        .await;
    log_index_event(
        backend,
        "EMBED",
        Some(file_uuid),
        Some(filename),
        Some(path),
        Some(task_id),
        Some("embed"),
        0,
        Some(&format!(
            "units={}; unit_types={}; embedding_provider={}; embedding_model={}",
            units.len(),
            serde_json::to_string(&unit_types).unwrap_or_else(|_| "{}".to_string()),
            config.embedding.provider_id(),
            config.embedding.model_id(),
        )),
    )
    .await;

    let embedding_inputs = units
        .iter()
        .map(|unit| unit_embedding_text(unit, filename, Some(path)))
        .collect::<Vec<_>>();
    let embeddings = match config.embedding.embed_texts(&embedding_inputs).await {
        Ok(embeddings) => embeddings,
        Err(error) => {
            log_index_event(
                backend,
                "ERROR",
                Some(file_uuid),
                Some(filename),
                Some(path),
                Some(task_id),
                Some("embed"),
                1,
                Some(&error),
            )
            .await;
            backend
                .push_summary_event(
                    file_uuid,
                    json!({
                        "status": "error",
                        "stage": "embedding",
                        "message": error,
                    }),
                )
                .await;
            return false;
        }
    };

    if embeddings.len() != units.len() {
        let error = format!(
            "embedding count mismatch: units={} embeddings={}",
            units.len(),
            embeddings.len()
        );
        log_index_event(
            backend,
            "ERROR",
            Some(file_uuid),
            Some(filename),
            Some(path),
            Some(task_id),
            Some("embed"),
            1,
            Some(&error),
        )
        .await;
        backend
            .push_summary_event(
                file_uuid,
                json!({
                    "status": "error",
                    "stage": "embedding",
                    "message": error,
                }),
            )
            .await;
        return false;
    }

    let now = chrono::Utc::now().timestamp_millis() as f64 / 1000.0;
    let mut points = Vec::new();
    for (index, (unit, vector)) in units.iter().zip(embeddings.iter()).enumerate() {
        let mut payload = Map::new();
        // Qdrant payload stays filename-centric; the current path is resolved
        // from backend metadata at search/report time so renames do not leave
        // stale paths behind in the vector index.
        payload.insert("schema_version".to_string(), Value::from(5));
        payload.insert("uuid".to_string(), Value::String(file_uuid.to_string()));
        payload.insert("filename".to_string(), Value::String(filename.to_string()));
        payload.insert("unit_index".to_string(), Value::from(index as i64));
        payload.insert(
            "unit_type".to_string(),
            Value::String(unit.unit_type.clone()),
        );
        payload.insert("modality".to_string(), Value::String(unit.modality.clone()));
        payload.insert(
            "source_text".to_string(),
            Value::String(trim_for_payload(&unit.source_text, TEXT_PAYLOAD_TRIM_LIMIT)),
        );
        payload.insert(
            "display_text".to_string(),
            Value::String(trim_for_payload(
                &unit.display_text,
                TEXT_PAYLOAD_TRIM_LIMIT,
            )),
        );
        payload.insert(
            "summary".to_string(),
            Value::String(trim_for_payload(&unit.summary, 1000)),
        );
        payload.insert(
            "search_text".to_string(),
            Value::String(trim_for_payload(&unit.search_text, TEXT_PAYLOAD_TRIM_LIMIT)),
        );
        payload.insert(
            "search_role".to_string(),
            Value::String(unit.search_role.clone()),
        );
        payload.insert("timestamp".to_string(), Value::from(now));
        for (key, value) in &unit.metadata {
            payload.insert(key.clone(), value.clone());
        }
        points.push(json!({
            "id": make_point_id(file_uuid, index, &unit.unit_type),
            "vector": vector,
            "payload": payload,
        }));
    }

    // The file may have been deleted while the models were working on it;
    // re-check just before the vectors land so we never leave orphaned
    // points for a file that no longer exists.
    match backend.resolve_virtual_metadata(file_uuid).await {
        Ok(None) => {
            let _ = qdrant.delete_by_uuid(file_uuid).await;
            log_index_event(
                backend,
                "SKIPPED",
                Some(file_uuid),
                Some(filename),
                Some(path),
                Some(task_id),
                Some("upsert"),
                0,
                Some("file was deleted during indexing; dropping results"),
            )
            .await;
            return true;
        }
        Ok(Some(_)) | Err(_) => {}
    }

    log_index_event(
        backend,
        "UPSERT",
        Some(file_uuid),
        Some(filename),
        Some(path),
        Some(task_id),
        Some("upsert"),
        0,
        Some(&format!(
            "collection={}; points={}",
            config.collection_name,
            points.len()
        )),
    )
    .await;
    if let Err(error) = qdrant.delete_by_uuid(file_uuid).await {
        log_index_event(
            backend,
            "ERROR",
            Some(file_uuid),
            Some(filename),
            Some(path),
            Some(task_id),
            Some("delete"),
            1,
            Some(&error),
        )
        .await;
        backend
            .push_summary_event(
                file_uuid,
                json!({
                    "status": "error",
                    "stage": "delete",
                    "message": error,
                }),
            )
            .await;
        return false;
    }
    if let Err(error) = qdrant.upsert_points(&points).await {
        log_index_event(
            backend,
            "ERROR",
            Some(file_uuid),
            Some(filename),
            Some(path),
            Some(task_id),
            Some("upsert"),
            1,
            Some(&error),
        )
        .await;
        backend
            .push_summary_event(
                file_uuid,
                json!({
                    "status": "error",
                    "stage": "upsert",
                    "message": error,
                }),
            )
            .await;
        return false;
    }

    log_index_event(
        backend,
        "UPSERT_DONE",
        Some(file_uuid),
        Some(filename),
        Some(path),
        Some(task_id),
        Some("upsert"),
        0,
        Some(&format!(
            "collection={}; points={}",
            config.collection_name,
            points.len()
        )),
    )
    .await;

    let mut final_summary = units
        .iter()
        .filter(|unit| !unit.summary.trim().is_empty())
        .map(|unit| unit.summary.trim().to_string())
        .collect::<Vec<_>>()
        .join(" ");
    if final_summary.trim().is_empty() && !units.is_empty() {
        final_summary = normalize_whitespace(&units[0].source_text)
            .chars()
            .take(500)
            .collect::<String>();
    }
    if final_summary.trim().is_empty() {
        final_summary = "Indexed.".to_string();
    }

    backend
        .push_summary_event(
            file_uuid,
            json!({
                "status": "completed",
                "summary": final_summary,
                "units": units.len(),
            }),
        )
        .await;
    log_index_event(
        backend,
        "COMPLETE",
        Some(file_uuid),
        Some(filename),
        Some(path),
        Some(task_id),
        Some("complete"),
        0,
        Some(&format!(
            "units={}; unit_types={}; summary_chars={}",
            units.len(),
            serde_json::to_string(&unit_types).unwrap_or_else(|_| "{}".to_string()),
            final_summary.chars().count(),
        )),
    )
    .await;
    true
}


async fn process_deletion(backend: &BackendClient, qdrant: &QdrantClient, task: &Task) -> bool {
    let task_id = task.id.as_str();
    let payload = task.payload.as_object().cloned().unwrap_or_default();
    let file_uuid = payload.get("uuid").and_then(Value::as_str);
    let filename = payload
        .get("filename")
        .and_then(Value::as_str)
        .or(file_uuid)
        .unwrap_or("unknown");
    let path = payload
        .get("path")
        .and_then(Value::as_str)
        .and_then(normalize_virtual_path);

    let Some(file_uuid) = file_uuid else {
        log_index_event(
            backend,
            "ERROR",
            None,
            Some(filename),
            path.as_deref(),
            Some(task_id),
            Some("delete"),
            1,
            Some("missing uuid in deletion task payload"),
        )
        .await;
        return false;
    };

    log_index_event(
        backend,
        "START",
        Some(file_uuid),
        Some(filename),
        path.as_deref(),
        Some(task_id),
        Some("delete"),
        0,
        None,
    )
    .await;
    if let Err(error) = qdrant.delete_by_uuid(file_uuid).await {
        log_index_event(
            backend,
            "ERROR",
            Some(file_uuid),
            Some(filename),
            path.as_deref(),
            Some(task_id),
            Some("delete"),
            1,
            Some(&error),
        )
        .await;
        return false;
    }
    log_index_event(
        backend,
        "DELETE",
        Some(file_uuid),
        Some(filename),
        path.as_deref(),
        Some(task_id),
        Some("delete"),
        0,
        Some("deleted existing qdrant units"),
    )
    .await;
    true
}

async fn refresh_remote_flags(backend: &BackendClient, current: &RemoteFlags) -> RemoteFlags {
    fetch_remote_flags(backend, current).await
}

pub async fn run() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let config = RuntimeConfig::from_env();
    let backend = BackendClient::new(
        config.internal_api_url.clone(),
        config.internal_api_token.clone(),
    )?;
    let qdrant = QdrantClient::new(
        config.qdrant_url.clone(),
        config.qdrant_api_key.clone(),
        config.collection_name.clone(),
        config.vector_size,
    )?;
    qdrant.ensure_collection().await?;

    // Doubles as the Ollama client for caption batches; the default
    // X-Internal-Token header lets it pass a remote node's AI gateway.
    let embedding_client =
        crate::common::http::ai_client_builder(config.internal_api_token.as_deref()).build()?;
    let ocr_client = BackendClient::new(
        config.ocr_api_url.clone(),
        config.internal_api_token.clone(),
    )?;

    let mut remote_flags = RemoteFlags::default();
    let mut last_remote_refresh = Instant::now()
        .checked_sub(Duration::from_secs(config.remote_config_refresh_seconds))
        .unwrap_or_else(Instant::now);

    println!(
        "RAG index worker started. Polling {} and {}",
        DELETE_QUEUE_NAME, INDEX_QUEUE_NAME
    );

    let worker_id = worker_identity().to_string();
    // Recover anything our previous incarnation left claimed or held.
    // Retried because the backend often (re)starts at the same moment.
    for attempt in 0..30u32 {
        match backend
            .post_json(
                "tasks/worker-reset",
                &json!({"worker_id": worker_id}),
                Duration::from_secs(30),
            )
            .await
        {
            Ok(_) => break,
            Err(error) => {
                if attempt == 29 {
                    eprintln!("RAG index worker startup reset failed: {error}");
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        }
    }
    // Long enough to cover a whole stage-major batch (video transcription
    // included); a background heartbeat renews it, and it expires on crash
    // so tasks are redelivered.
    const TASK_LEASE_SECONDS: u64 = 3600;
    const DELETE_LEASE_SECONDS: u64 = 600;
    const IDLE_POLL_SECONDS: u64 = 2;

    loop {
        if last_remote_refresh.elapsed()
            >= Duration::from_secs(config.remote_config_refresh_seconds)
        {
            remote_flags = refresh_remote_flags(&backend, &remote_flags).await;
            last_remote_refresh = Instant::now();
        }

        // Deletions first: cheap, no GPU involved, highest priority.
        loop {
            match backend
                .claim_task(&[DELETE_QUEUE_NAME], &worker_id, DELETE_LEASE_SECONDS)
                .await
            {
                Ok(Some(task)) => {
                    let success = process_deletion(&backend, &qdrant, &task).await;
                    let ack = if success {
                        backend.complete_task(&task.id).await
                    } else {
                        backend.fail_task(&task.id, "rag_delete failed", true).await
                    };
                    if let Err(error) = ack {
                        eprintln!("RAG index worker failed to ack delete task: {error}");
                    }
                }
                Ok(None) => break,
                Err(error) => {
                    eprintln!("RAG index worker claim error: {error}");
                    tokio::time::sleep(Duration::from_secs(IDLE_POLL_SECONDS)).await;
                    break;
                }
            }
        }

        let batch_limit = remote_flags.ai_index_batch_size.max(1) as usize;
        let mut progressed = false;

        // Coordinator / finalize pass: fan files out into per-model queues,
        // or finalize files whose model results are all in. Neither phase
        // loads a heavy model (embedding runs on the resident llama-server),
        // so no GPU slot is required here.
        let mut handled = 0usize;
        while handled < batch_limit {
            match backend
                .claim_task(&[INDEX_QUEUE_NAME], &worker_id, TASK_LEASE_SECONDS)
                .await
            {
                Ok(Some(task)) => {
                    handled += 1;
                    progressed = true;
                    let filename = task
                        .payload
                        .get("filename")
                        .and_then(Value::as_str)
                        .unwrap_or("unknown");
                    println!(
                        "Worker: Coordinating task {} - {} ({})",
                        task.id, task.task_type, filename
                    );
                    match coordinate_or_finalize(
                        &config,
                        &backend,
                        &ocr_client,
                        &qdrant,
                        &embedding_client,
                        &task,
                        &remote_flags,
                    )
                    .await
                    {
                        CoordinationOutcome::Finalized(success) => {
                            let ack = if success {
                                backend.complete_task(&task.id).await
                            } else {
                                backend.fail_task(&task.id, "rag_index failed", true).await
                            };
                            if let Err(error) = ack {
                                eprintln!(
                                    "RAG index worker failed to ack task {}: {error}",
                                    task.id
                                );
                            }
                        }
                        CoordinationOutcome::SpawnedChildren => {
                            // The parent is now 'waiting' server-side and
                            // reactivates when the last child reports in.
                        }
                    }
                }
                Ok(None) => break,
                Err(error) => {
                    eprintln!("RAG index worker claim error: {error}");
                    break;
                }
            }
        }

        // Model queues, one model at a time (queue-major batching): claim a
        // batch, take that queue's GPU slot, process with the model resident,
        // unload, move on. Only one heavy model occupies the GPU at a time.
        for model_queue in ["ollama", "yomitoku", "whisper"] {
            let queue_name = format!("tasks:{model_queue}");
            let mut batch: Vec<Task> = Vec::new();
            while batch.len() < batch_limit {
                match backend
                    .claim_task(&[queue_name.as_str()], &worker_id, TASK_LEASE_SECONDS)
                    .await
                {
                    Ok(Some(task)) => batch.push(task),
                    Ok(None) => break,
                    Err(error) => {
                        eprintln!("RAG index worker claim error: {error}");
                        break;
                    }
                }
            }
            if batch.is_empty() {
                continue;
            }
            progressed = true;
            println!(
                "RAG index worker claimed {} {} task(s)",
                batch.len(),
                model_queue
            );

            // Pick an endpoint for this service whose resource group is
            // free (a group is one physical resource, concurrency 1).
            let service_endpoints = {
                let all =
                    crate::common::config::resolve_ai_endpoints(Some(&remote_flags.ai_endpoints));
                let list = crate::common::config::endpoints_for_service(&all, model_queue);
                if list.is_empty() {
                    crate::common::config::endpoints_for_service(
                        &crate::common::config::default_ai_endpoints(),
                        model_queue,
                    )
                } else {
                    list
                }
            };
            if service_endpoints.is_empty() {
                eprintln!("No endpoint configured for service {model_queue}; releasing batch");
                for task in &batch {
                    let _ = backend
                        .fail_task(&task.id, "no endpoint configured", true)
                        .await;
                }
                continue;
            }
            // 到達可能なエンドポイントだけ残す。全滅ならタスクを消費せず
            // キューへ返してサービス復帰を待つ (空結果で完了させると
            // 再インデックスまで直らないため)。機能フラグで無効化されている
            // 場合はサービスに触れず disabled 結果で完了できるので素通しする。
            let needs_service = match model_queue {
                "yomitoku" => remote_flags.yomitoku_ocr_enabled,
                "ollama" => remote_flags.image_ai_processing_enabled,
                "whisper" => remote_flags.whisper_transcription_enabled,
                _ => true,
            };
            let service_endpoints = if !needs_service {
                service_endpoints
            } else {
                let mut reachable = Vec::new();
                for endpoint in &service_endpoints {
                    if service_reachable(
                        &embedding_client,
                        &backend.internal_token,
                        model_queue,
                        &endpoint.url,
                    )
                    .await
                    {
                        reachable.push(endpoint.clone());
                    }
                }
                reachable
            };
            if service_endpoints.is_empty() {
                release_batch(
                    &backend,
                    &batch,
                    &format!("no reachable {model_queue} endpoint"),
                )
                .await;
                continue;
            }
            let mut waited = 0u64;
            let chosen = loop {
                let mut chosen = None;
                for endpoint in &service_endpoints {
                    match backend
                        .acquire_group_slot(&endpoint.group, &worker_id, TASK_LEASE_SECONDS)
                        .await
                    {
                        Ok(true) => {
                            chosen = Some(endpoint.clone());
                            break;
                        }
                        Ok(false) => {}
                        Err(error) => eprintln!("RAG index worker slot error: {error}"),
                    }
                }
                if let Some(chosen) = chosen {
                    break chosen;
                }
                tokio::time::sleep(Duration::from_secs(IDLE_POLL_SECONDS)).await;
                waited += IDLE_POLL_SECONDS;
                if waited % 60 == 0 {
                    let ids: Vec<String> = batch.iter().map(|task| task.id.clone()).collect();
                    let _ = backend
                        .heartbeat_tasks(&ids, &worker_id, TASK_LEASE_SECONDS)
                        .await;
                }
            };
            println!(
                "RAG index worker running {} batch on {} (group {})",
                model_queue, chosen.url, chosen.group
            );

            // The chosen endpoint's group is one physical resource: evict
            // whatever another service left resident there first.
            let batch_flags = {
                let mut flags = remote_flags.clone();
                flags.active_group = chosen.group.clone();
                if model_queue == "ollama" {
                    flags.ollama_base_url = chosen.url.clone();
                }
                flags
            };
            unload_group_endpoints(
                &embedding_client,
                &backend.internal_token,
                &batch_flags,
                &chosen.group,
            )
            .await;
            let batch_ocr_client = if model_queue == "yomitoku" {
                BackendClient::new(chosen.url.clone(), config.internal_api_token.clone()).ok()
            } else {
                None
            };
            let batch_ocr_client = batch_ocr_client.as_ref().unwrap_or(&ocr_client);
            if model_queue == "yomitoku" {
                // Warm the OCR model while we hold the resource.
                let _ = batch_ocr_client
                    .post_json_value("api/ai/load", &json!({}), Duration::from_secs(600))
                    .await;
            }

            // Keep leases and the group slot alive while the batch runs.
            let heartbeat_ids: Vec<String> = batch.iter().map(|task| task.id.clone()).collect();
            let heartbeat_backend = backend.clone();
            let heartbeat_worker = worker_id.clone();
            let heartbeat_group = chosen.group.clone();
            let heartbeat = tokio::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_secs(120)).await;
                    let _ = heartbeat_backend
                        .heartbeat_tasks(&heartbeat_ids, &heartbeat_worker, TASK_LEASE_SECONDS)
                        .await;
                    let _ = heartbeat_backend
                        .acquire_group_slot(&heartbeat_group, &heartbeat_worker, TASK_LEASE_SECONDS)
                        .await;
                }
            });

            match model_queue {
                "ollama" => {
                    process_ollama_batch(&backend, &embedding_client, &batch, &batch_flags).await
                }
                "yomitoku" => {
                    process_yomitoku_batch(
                        &backend,
                        batch_ocr_client,
                        &embedding_client,
                        &chosen.url,
                        &batch,
                        &batch_flags,
                    )
                    .await
                }
                "whisper" => {
                    process_whisper_batch(
                        &backend,
                        &embedding_client,
                        &chosen.url,
                        &batch,
                        &batch_flags,
                    )
                    .await;
                    // Evict the whisper model before handing the resource on.
                    unload_group_endpoints(
                        &embedding_client,
                        &backend.internal_token,
                        &batch_flags,
                        &chosen.group,
                    )
                    .await;
                }
                _ => {}
            }

            heartbeat.abort();
            if let Err(error) = backend.release_group_slot(&chosen.group, &worker_id).await {
                eprintln!("RAG index worker failed to release slot: {error}");
            }
        }

        if !progressed {
            tokio::time::sleep(Duration::from_secs(IDLE_POLL_SECONDS)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        build_media_transcript_units_from_text, chunk_text, run_extraction_command,
        video_frame_timestamps,
    };

    /// The configured `pdf_to_text_timeout_seconds` / `soffice_timeout_seconds`
    /// used to be accepted and ignored, so a wedged converter hung the worker
    /// forever.
    #[test]
    fn extraction_command_is_killed_once_it_outlives_its_timeout() {
        let error = run_extraction_command("sleep", &["30".to_string()], 1)
            .expect_err("a command over its budget must fail");
        assert!(error.contains("timed out"), "unexpected error: {error}");
    }

    #[test]
    fn extraction_command_returns_output_within_its_timeout() {
        let output =
            run_extraction_command("echo", &["hello".to_string()], 10).expect("echo must succeed");
        assert!(output.status.success());
        assert_eq!(String::from_utf8_lossy(&output.stdout).trim(), "hello");
    }

    #[test]
    fn chunk_text_splits_oversized_single_line() {
        let text = "あ".repeat(5000);
        let chunks = chunk_text(&text, None, 1800, 3);
        assert!(chunks.len() >= 3);
        assert!(chunks.iter().all(|chunk| chunk.chars().count() <= 1800));
        assert_eq!(chunks.join(""), text);
    }

    fn emitted_ratio(chunks: &[String], input: &str) -> f64 {
        let emitted: usize = chunks.iter().map(|chunk| chunk.chars().count()).sum();
        emitted as f64 / input.chars().count() as f64
    }

    #[test]
    fn chunk_text_overlap_is_bounded_for_paragraph_per_line_text() {
        // 500 字の段落が 1 行ずつ: 旧実装では 18 チャンク / 3.55 倍に退化していた。
        let text = std::iter::repeat("あ".repeat(500))
            .take(20)
            .collect::<Vec<_>>()
            .join("\n");
        let chunks = chunk_text(&text, None, 1800, 3);
        assert!(chunks.len() <= 8, "chunks={}", chunks.len());
        assert!(emitted_ratio(&chunks, &text) <= 1.5);
        assert!(chunks.iter().all(|chunk| chunk.chars().count() <= 2400));
        // 隣接チャンクは 1 段落分だけ重なる
        assert!(chunks[1].starts_with(&"あ".repeat(500)));
    }

    #[test]
    fn chunk_text_long_lines_do_not_degenerate_into_one_chunk_per_line() {
        // 900 字/行 × 30 行: 旧実装では 30 チャンク / 3.87 倍。
        let text = std::iter::repeat("い".repeat(900))
            .take(30)
            .collect::<Vec<_>>()
            .join("\n");
        let chunks = chunk_text(&text, None, 1800, 3);
        assert!(chunks.len() <= 16, "chunks={}", chunks.len());
        assert!(emitted_ratio(&chunks, &text) <= 1.1);
        assert_eq!(chunks.concat().replace('\n', ""), text.replace('\n', ""));
    }

    #[test]
    fn chunk_text_short_lines_keep_line_overlap() {
        let text = (0..60)
            .map(|index| format!("line {index:02} {}", "x".repeat(40)))
            .collect::<Vec<_>>()
            .join("\n");
        let chunks = chunk_text(&text, None, 1800, 3);
        assert!(chunks.len() >= 2);
        let first_tail = chunks[0].lines().last().unwrap();
        assert!(
            chunks[1].contains(first_tail),
            "3 短行のオーバーラップは維持される"
        );
    }

    #[test]
    fn chunk_text_keeps_short_text_as_one_chunk() {
        let chunks = chunk_text("こんにちは\n世界", None, 1800, 3);
        assert_eq!(chunks, vec!["こんにちは\n世界".to_string()]);
    }

    #[test]
    fn long_transcript_becomes_multiple_units() {
        let line = "こんにちは、これは文字起こしのテスト行です。";
        let text = std::iter::repeat(line)
            .take(400)
            .collect::<Vec<_>>()
            .join("\n");
        let units = build_media_transcript_units_from_text(
            "video.webm",
            Some("/video.webm"),
            &text,
            "video",
            None,
        );
        assert!(units.len() > 1);
        assert!(units
            .iter()
            .all(|unit| unit.unit_type == "media_transcript"));
        // 各ユニットが埋め込みバッチ上限に収まるサイズであること
        assert!(units
            .iter()
            .all(|unit| unit.search_text.chars().count() < 2200));
        assert_eq!(
            units[0].metadata.get("chunk_count").and_then(|v| v.as_u64()),
            Some(units.len() as u64)
        );
    }

    #[test]
    fn short_video_starts_at_the_beginning() {
        assert_eq!(video_frame_timestamps(Some(4.999), 60), vec![0.0]);
    }

    #[test]
    fn five_second_video_starts_at_five_seconds() {
        assert_eq!(video_frame_timestamps(Some(5.0), 60), vec![5.0]);
    }

    #[test]
    fn video_frames_follow_the_configured_interval_after_five_seconds() {
        assert_eq!(
            video_frame_timestamps(Some(100.0), 30),
            vec![5.0, 35.0, 65.0, 95.0]
        );
    }

    #[test]
    fn unknown_duration_falls_back_to_the_first_frame() {
        assert_eq!(video_frame_timestamps(None, 60), vec![0.0]);
    }
}

/// The values every modality branch of [`process_ingestion`] reads.
///
/// Bundled rather than passed one by one: the branches need ten of them, and
/// several are `&str` of the same shape (`file_uuid` / `filename` / `path` /
/// `ext`), which positional arguments would let a future edit silently swap.
struct IngestionContext<'a> {
    config: &'a RuntimeConfig,
    backend: &'a BackendClient,
    ocr_client: &'a BackendClient,
    embedding_client: &'a reqwest::Client,
    remote_flags: &'a RemoteFlags,
    task_id: &'a str,
    file_uuid: &'a str,
    filename: &'a str,
    path: &'a str,
    ext: &'a str,
}

/// What a modality branch produced.
///
/// `stage` is where the branch stopped, and is reported in every later log
/// line. The lazily-fetched media metadata stays inside the branch that needs
/// it — nothing after the dispatch reads it.
struct ModalityOutcome {
    units: Vec<IndexUnit>,
    stage: &'static str,
}

/// A branch returns `None` only after it has already logged an `ERROR`
/// `log_index_event`; the caller turns that into a failed task without
/// logging a second time. Nothing else may produce `None`.
type ModalityResult = Option<ModalityOutcome>;

async fn build_image_modality(
    ctx: &IngestionContext<'_>,
    precomputed: &mut PrecomputedMedia,
) -> ModalityResult {
    let IngestionContext {
        backend,
        ocr_client,
        embedding_client,
        remote_flags,
        task_id,
        file_uuid,
        filename,
        path,
        ..
    } = *ctx;
    let mut media_metadata: Option<Value> = None;
    let mut stage = "fetch";
    let units = {
        let precomputed_image = precomputed.image.take();
        let caption_selection = if let Some(pre) = precomputed_image.as_ref() {
            pre.caption_selection.clone()
        } else if remote_flags.image_ai_processing_enabled {
            select_caption_model(
                embedding_client,
                &remote_flags.ollama_base_url,
                &remote_flags.ollama_chat_model,
                &remote_flags.ollama_vision_model,
            )
            .await
        } else {
            CaptionModelSelection {
                model: None,
                warnings: Vec::new(),
            }
        };
        let caption_enabled = caption_selection.model.is_some();
        let ocr_enabled = remote_flags.yomitoku_ocr_enabled;
        if !caption_enabled && !ocr_enabled {
            log_index_event(
                backend,
                "METADATA_ONLY",
                Some(file_uuid),
                Some(filename),
                Some(path),
                Some(task_id),
                Some("image"),
                0,
                Some("path-only image indexing"),
            )
            .await;
            vec![build_path_only_unit(filename, Some(path), "image")]
        } else {
            stage = "analyze";
            backend
                .push_summary_event(
                    file_uuid,
                    json!({
                        "status": "generating",
                        "stage": "analyzing",
                    }),
                )
                .await;
            log_index_event(
                backend,
                "ANALYZE",
                Some(file_uuid),
                Some(filename),
                Some(path),
                Some(task_id),
                Some(stage),
                0,
                Some(&format!(
                    "caption_generation={}; ocr_generation={}",
                    if caption_enabled {
                        "enabled"
                    } else {
                        "disabled"
                    },
                    if ocr_enabled { "enabled" } else { "disabled" }
                )),
            )
            .await;
            if media_metadata.is_none() {
                media_metadata = match backend.get_media_metadata(&file_uuid).await {
                    Ok(value) => value,
                    Err(error) => {
                        eprintln!("Image metadata fetch failed for {}: {}", filename, error);
                        None
                    }
                };
            }
            build_image_units(
                backend,
                ocr_client,
                embedding_client,
                file_uuid,
                filename,
                Some(path),
                task_id,
                remote_flags,
                media_metadata.as_ref(),
                &caption_selection,
                precomputed_image,
            )
            .await
        }
    };
    Some(ModalityOutcome { units, stage })
}

async fn build_text_modality(ctx: &IngestionContext<'_>) -> ModalityResult {
    let IngestionContext {
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ext,
        ..
    } = *ctx;
    let stage = "chunk";
    let units = {
        backend
            .push_summary_event(
                file_uuid,
                json!({
                    "status": "generating",
                    "stage": "chunking",
                }),
            )
            .await;
        log_index_event(
            backend,
            "CHUNK",
            Some(file_uuid),
            Some(filename),
            Some(path),
            Some(task_id),
            Some(stage),
            0,
            Some(&format!(
                "extension={}",
                if ext.is_empty() { "none" } else { ext }
            )),
        )
        .await;
        match backend
            .get_bytes(&format!("files/{file_uuid}"), Duration::from_secs(120))
            .await
        {
            Ok(Some((bytes, content_type))) => {
                let text = decode_text_bytes(&bytes, &content_type, None);
                build_text_units_from_text(
                    filename,
                    Some(path),
                    &text,
                    "text",
                    "text",
                    "native",
                    &[],
                )
            }
            Ok(None) => {
                log_index_event(
                    backend,
                    "ERROR",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    1,
                    Some("failed to fetch text bytes"),
                )
                .await;
                return None;
            }
            Err(error) => {
                log_index_event(
                    backend,
                    "ERROR",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    1,
                    Some(&error),
                )
                .await;
                return None;
            }
        }
    };
    Some(ModalityOutcome { units, stage })
}

async fn build_document_modality(ctx: &IngestionContext<'_>) -> ModalityResult {
    let IngestionContext {
        config,
        backend,
        task_id,
        file_uuid,
        filename,
        path,
        ext,
        ..
    } = *ctx;
    let stage = "document";
    let units = {
        backend
            .push_summary_event(
                file_uuid,
                json!({
                    "status": "generating",
                    "stage": "document",
                }),
            )
            .await;
        log_index_event(
            backend,
            "DOCUMENT",
            Some(file_uuid),
            Some(filename),
            Some(path),
            Some(task_id),
            Some(stage),
            0,
            Some(&format!(
                "extension={}",
                if ext.is_empty() { "none" } else { ext }
            )),
        )
        .await;
        match backend
            .get_bytes(&format!("files/{file_uuid}"), Duration::from_secs(180))
            .await
        {
            Ok(Some((bytes, _content_type))) => {
                build_document_units(filename, Some(path), &bytes, config)
            }
            Ok(None) => {
                log_index_event(
                    backend,
                    "ERROR",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    1,
                    Some("failed to fetch document bytes"),
                )
                .await;
                return None;
            }
            Err(error) => {
                log_index_event(
                    backend,
                    "ERROR",
                    Some(file_uuid),
                    Some(filename),
                    Some(path),
                    Some(task_id),
                    Some(stage),
                    1,
                    Some(&error),
                )
                .await;
                return None;
            }
        }
    };
    Some(ModalityOutcome { units, stage })
}

async fn build_media_modality(
    ctx: &IngestionContext<'_>,
    precomputed: &mut PrecomputedMedia,
) -> ModalityResult {
    let IngestionContext {
        config,
        backend,
        embedding_client,
        remote_flags,
        task_id,
        file_uuid,
        filename,
        path,
        ext,
        ..
    } = *ctx;
    let mut media_metadata: Option<Value> = None;
    let mut stage = "fetch";
    let units = {
        if media_metadata.is_none() {
            media_metadata = match backend.get_media_metadata(&file_uuid).await {
                Ok(value) => value,
                Err(error) => {
                    log_index_event(
                        backend,
                        "ERROR",
                        Some(file_uuid),
                        Some(filename),
                        Some(path),
                        Some(task_id),
                        Some(stage),
                        1,
                        Some(&error),
                    )
                    .await;
                    None
                }
            };
        }
        let media_kind = media_kind_for_filename(filename, media_metadata.as_ref());
        if let Some(media_kind) = media_kind {
            stage = "transcribe";
            backend
                .push_summary_event(
                    file_uuid,
                    json!({
                        "status": "generating",
                        "stage": "transcribing",
                    }),
                )
                .await;
            log_index_event(
                backend,
                "TRANSCRIBE",
                Some(file_uuid),
                Some(filename),
                Some(path),
                Some(task_id),
                Some(stage),
                0,
                Some(&format!(
                    "media_kind={media_kind}; extension={}",
                    if ext.is_empty() { "none" } else { ext }
                )),
            )
            .await;

            let suffix = if ext.is_empty() {
                ".bin".to_string()
            } else {
                format!(".{ext}")
            };
            // Child tasks may have produced the transcription and frame
            // captions already; only download the media when some part must
            // still run inline.
            let precomputed_transcription = precomputed.transcription.take();
            let needs_download = (remote_flags.whisper_transcription_enabled
                && precomputed_transcription.is_none())
                || (media_kind == "video"
                    && remote_flags.image_ai_processing_enabled
                    && precomputed.video.is_none());
            let downloaded_path = if let Some(temp) = precomputed
                .video
                .as_ref()
                .and_then(|pre| pre.temp_path.clone())
            {
                Some(temp)
            } else if needs_download {
                match backend
                    .download_to_temp(
                        &format!("files/{file_uuid}"),
                        &suffix,
                        Duration::from_secs(300),
                    )
                    .await
                {
                    Ok(temp_path) => temp_path,
                    Err(error) => {
                        log_index_event(
                            backend,
                            "ERROR",
                            Some(file_uuid),
                            Some(filename),
                            Some(path),
                            Some(task_id),
                            Some(stage),
                            1,
                            Some(&error),
                        )
                        .await;
                        None
                    }
                }
            } else {
                None
            };

            let transcription = if let Some(pre) = precomputed_transcription {
                Some(pre)
            } else if !remote_flags.whisper_transcription_enabled {
                None
            } else if let Some(temp_path) = downloaded_path.as_ref() {
                let transcription_started_at = Instant::now();
                let result = config
                    .whisper
                    .transcribe_media_file(temp_path, filename, &media_kind)
                    .await;
                let transcription_duration_ms = elapsed_ms(&transcription_started_at);
                match result {
                    Ok(transcription) => {
                        let transcription_provider = transcription.provider.as_str();
                        let transcription_model = transcription.model.as_str();
                        let transcription_device = transcription.device.as_str();
                        let transcription_language = if transcription.language.is_empty() {
                            "unknown"
                        } else {
                            transcription.language.as_str()
                        };
                        log_index_event(
                                backend,
                                "TRANSCRIBE",
                                Some(file_uuid),
                                Some(filename),
                                Some(path),
                                Some(task_id),
                                Some(stage),
                                0,
                                Some(&format!(
                                    "duration_ms={}; provider={}; model={}; device={}; language={}; text_chars={}; chunks={}; media_kind={}; extension={}",
                                    transcription_duration_ms,
                                    transcription_provider,
                                    transcription_model,
                                    transcription_device,
                                    transcription_language,
                                    transcription.text.chars().count(),
                                    transcription.chunks.len(),
                                    media_kind,
                                    if ext.is_empty() { "none" } else { ext }
                                )),
                            )
                            .await;
                        Some(transcription)
                    }
                    Err(error) => {
                        log_index_event(
                                backend,
                                "ERROR",
                                Some(file_uuid),
                                Some(filename),
                                Some(path),
                                Some(task_id),
                                Some(stage),
                                1,
                                Some(&format!(
                                    "duration_ms={transcription_duration_ms}; transcription failed: {error}"
                                )),
                            )
                            .await;
                        None
                    }
                }
            } else {
                None
            };

            if let Some(ref transcription) = transcription {
                if let Err(error) =
                    persist_media_transcription(backend, file_uuid, transcription).await
                {
                    eprintln!(
                        "Failed to persist media transcription metadata for {}: {}",
                        filename, error
                    );
                }
            }

            let mut media_units = if let Some(transcription) = transcription {
                build_media_units(
                    filename,
                    Some(path),
                    &media_kind,
                    Some(transcription),
                    media_metadata.as_ref(),
                )
            } else {
                build_media_units(
                    filename,
                    Some(path),
                    &media_kind,
                    None,
                    media_metadata.as_ref(),
                )
            };

            if let Some(pre) = precomputed.video.take() {
                // Frame captions were produced during the batch caption pass
                // while the Ollama model was resident.
                let mut frame_units = pre.frame_units;
                media_units.append(&mut frame_units);
            } else if media_kind == "video" && remote_flags.image_ai_processing_enabled {
                let caption_selection = select_caption_model(
                    embedding_client,
                    &remote_flags.ollama_base_url,
                    &remote_flags.ollama_chat_model,
                    &remote_flags.ollama_vision_model,
                )
                .await;
                if !caption_selection.warnings.is_empty() {
                    eprintln!(
                        "Video frame caption model selection warnings for {}: {}",
                        filename,
                        caption_selection.warnings.join("; ")
                    );
                }
                if let (Some(temp_path), Some(_)) =
                    (downloaded_path.as_ref(), caption_selection.model.as_ref())
                {
                    stage = "video_frames";
                    backend
                        .push_summary_event(
                            file_uuid,
                            json!({
                                "status": "generating",
                                "stage": "analyzing_video_frames",
                            }),
                        )
                        .await;
                    log_index_event(
                        backend,
                        "VIDEO_FRAME",
                        Some(file_uuid),
                        Some(filename),
                        Some(path),
                        Some(task_id),
                        Some(stage),
                        0,
                        Some(&format!(
                            "interval_seconds={}",
                            remote_flags.ai_index_video_frame_interval_seconds
                        )),
                    )
                    .await;
                    let mut frame_units = build_video_frame_caption_units(
                        backend,
                        embedding_client,
                        temp_path,
                        file_uuid,
                        filename,
                        Some(path),
                        task_id,
                        remote_flags,
                        media_metadata.as_ref(),
                        &caption_selection,
                    )
                    .await;
                    media_units.append(&mut frame_units);
                }
            }

            if let Some(temp_path) = downloaded_path {
                let _ = fs::remove_file(temp_path).await;
            }
            media_units
        } else {
            log_index_event(
                backend,
                "METADATA_ONLY",
                Some(file_uuid),
                Some(filename),
                Some(path),
                Some(task_id),
                Some("metadata"),
                0,
                Some("unsupported extension"),
            )
            .await;
            vec![build_path_only_unit(filename, Some(path), "file")]
        }
    };
    Some(ModalityOutcome { units, stage })
}
