use crate::common::backend_runtime;
use crate::common::native_binaries::{
    llama_embedding_server_url, llama_runtime_library_path, NativeBinarySelection,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use tokio::process::Command;
use uuid::Uuid;

/// How the last successful embedding run was executed, for status reporting.
#[derive(Debug, Clone)]
pub struct EmbeddingRunReport {
    pub via_server: bool,
    pub selection: Option<NativeBinarySelection>,
    /// Backend detected from the process output of the run, when available.
    pub device: Option<String>,
}

fn last_good_executable() -> &'static Mutex<Option<PathBuf>> {
    static LAST_GOOD: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
    LAST_GOOD.get_or_init(|| Mutex::new(None))
}

fn parse_json_embedding_vectors(payload: &Value) -> Result<Vec<Vec<f64>>, String> {
    if let Some(data) = payload.get("data").and_then(Value::as_array) {
        let mut embeddings = Vec::new();
        for item in data {
            let Some(embedding) = item.get("embedding").and_then(Value::as_array) else {
                continue;
            };
            let vector = embedding
                .iter()
                .filter_map(Value::as_f64)
                .collect::<Vec<f64>>();
            if !vector.is_empty() {
                embeddings.push(vector);
            }
        }
        if !embeddings.is_empty() {
            return Ok(embeddings);
        }
    }

    if let Some(value) = payload.get("embeddings") {
        if let Some(vectors) = value.as_array() {
            if vectors.is_empty() {
                return Err("embedding response did not include embeddings".to_string());
            }
            if vectors.first().and_then(Value::as_array).is_some() {
                let mut embeddings = Vec::new();
                for vector in vectors {
                    let items = vector.as_array().ok_or_else(|| {
                        "embedding response had a non-array embedding".to_string()
                    })?;
                    let parsed = items.iter().filter_map(Value::as_f64).collect::<Vec<f64>>();
                    if !parsed.is_empty() {
                        embeddings.push(parsed);
                    }
                }
                if !embeddings.is_empty() {
                    return Ok(embeddings);
                }
            } else {
                let vector = vectors
                    .iter()
                    .filter_map(Value::as_f64)
                    .collect::<Vec<f64>>();
                if !vector.is_empty() {
                    return Ok(vec![vector]);
                }
            }
        }
    }

    if let Some(vector) = payload.get("embedding").and_then(Value::as_array) {
        let parsed = vector
            .iter()
            .filter_map(Value::as_f64)
            .collect::<Vec<f64>>();
        if !parsed.is_empty() {
            return Ok(vec![parsed]);
        }
    }

    if let Some(vectors) = payload.as_array() {
        if vectors.first().and_then(Value::as_array).is_some() {
            let mut embeddings = Vec::new();
            for vector in vectors {
                let items = vector
                    .as_array()
                    .ok_or_else(|| "embedding response had a non-array embedding".to_string())?;
                let parsed = items.iter().filter_map(Value::as_f64).collect::<Vec<f64>>();
                if !parsed.is_empty() {
                    embeddings.push(parsed);
                }
            }
            if !embeddings.is_empty() {
                return Ok(embeddings);
            }
        } else {
            let parsed = vectors
                .iter()
                .filter_map(Value::as_f64)
                .collect::<Vec<f64>>();
            if !parsed.is_empty() {
                return Ok(vec![parsed]);
            }
        }
    }

    Err("embedding response did not include embeddings".to_string())
}

fn parse_embedding_line(line: &str) -> Option<Vec<f64>> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }

    if let Ok(payload) = serde_json::from_str::<Value>(trimmed) {
        if let Ok(mut vectors) = parse_json_embedding_vectors(&payload) {
            if vectors.len() == 1 {
                return vectors.pop();
            }
            if !vectors.is_empty() {
                return vectors.into_iter().next();
            }
        }
    }

    let payload = trimmed
        .split_once(':')
        .map(|(_, tail)| tail.trim())
        .unwrap_or(trimmed);
    let vector = payload
        .split_whitespace()
        .filter_map(|token| {
            let cleaned =
                token.trim_matches(|ch: char| matches!(ch, '[' | ']' | ',' | '(' | ')' | '"'));
            if cleaned.is_empty() {
                None
            } else {
                cleaned.parse::<f64>().ok()
            }
        })
        .collect::<Vec<f64>>();

    if vector.is_empty() {
        None
    } else {
        Some(vector)
    }
}

fn parse_embedding_stdout(stdout: &str, expected: usize) -> Result<Vec<Vec<f64>>, String> {
    let embeddings = stdout
        .lines()
        .filter_map(parse_embedding_line)
        .collect::<Vec<Vec<f64>>>();

    if embeddings.is_empty() {
        return Err("llama-embedding did not produce embeddings".to_string());
    }
    if embeddings.len() != expected {
        return Err(format!(
            "llama-embedding returned {} embeddings for {} inputs",
            embeddings.len(),
            expected
        ));
    }

    Ok(embeddings)
}

fn build_prompt(texts: &[String]) -> (String, String) {
    let separator = format!("__RAG_EMBEDDING_SEPARATOR_{}__", Uuid::new_v4());
    let prompt = texts.join(&separator);
    (prompt, separator)
}

fn parse_model_arg(model: &str) -> Option<(&'static str, String)> {
    let trimmed = model.trim();
    if trimmed.is_empty() {
        None
    } else if Path::new(trimmed).exists() {
        Some(("-m", trimmed.to_string()))
    } else {
        Some(("-hf", trimmed.to_string()))
    }
}

fn llama_embedding_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(5))
            .pool_idle_timeout(std::time::Duration::from_secs(60))
            // A batch of long texts is legitimately slow, but without an
            // upper bound a wedged llama-server stalls the caller forever.
            .timeout(std::time::Duration::from_secs(300))
            .build()
            .expect("failed to build llama embedding HTTP client")
    })
}

async fn run_llama_embedding_cli(
    selection: &NativeBinarySelection,
    model: &str,
    texts: &[String],
    threads: usize,
    context: usize,
    batch: usize,
    ubatch: usize,
    gpu_layers: usize,
) -> Result<std::process::Output, String> {
    let Some((model_flag, model_value)) = parse_model_arg(model) else {
        return Err("embedding model is empty".to_string());
    };

    let (prompt, separator) = build_prompt(texts);
    let mut command = Command::new(&selection.executable_path);
    command
        .arg(model_flag)
        .arg(model_value)
        .arg("--pooling")
        .arg("cls")
        .arg("--embd-normalize")
        .arg("2")
        .arg("--embd-output-format")
        .arg("json+")
        .arg("-c")
        .arg(context.to_string())
        .arg("-b")
        .arg(batch.to_string())
        .arg("-ub")
        .arg(ubatch.to_string())
        .arg("-t")
        .arg(threads.to_string())
        .arg("-ngl")
        .arg(gpu_layers.to_string())
        .arg("-p")
        .arg(prompt);

    command.arg("--embd-separator").arg(separator);

    if let Some(library_path) = llama_runtime_library_path(selection) {
        let existing = crate::common::env::env_optional_string("LD_LIBRARY_PATH");
        let ld_library_path = match existing {
            Some(existing) => format!("{library_path}:{existing}"),
            None => library_path,
        };
        command.env("LD_LIBRARY_PATH", ld_library_path);
    }

    if let Some(state_dir) = backend_runtime::state_dir_from_env(
        "AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR",
        Some("GGML_BACKEND_STATE_DIR"),
    ) {
        command.env("GGML_BACKEND_STATE_DIR", state_dir);
    }

    command.stdout(Stdio::piped()).stderr(Stdio::piped());
    // The index worker runs this on the text of files anyone can upload, and
    // its environment holds the full internal token
    // (security-review-2026-10-06.md SR-38).
    crate::common::process::clear_environment(command.as_std_mut());

    command.output().await.map_err(|error| {
        format!(
            "failed to run {}: {}",
            selection.executable_path.display(),
            error
        )
    })
}

/// The embedding server's API key. llama-server reads it as `LLAMA_API_KEY`
/// (embedding.env); the backend and the index worker send it as a bearer.
/// Without one, any local process could use the server's single slot, and
/// the key it does carry is good for nothing else if a process standing in
/// for the server takes it (security-review-2026-10-06.md SR-74).
const EMBEDDING_SERVER_API_KEY_ENV: &str = "LLAMA_CPP_EMBEDDING_SERVER_API_KEY";

async fn run_llama_embedding_server(
    server_url: &str,
    texts: &[String],
) -> Result<Vec<Vec<f64>>, String> {
    let payload = json!({
        "input": texts,
        "encoding_format": "float",
        "embd_normalize": 2,
    });
    let mut request = llama_embedding_http_client()
        .post(format!(
            "{}/v1/embeddings",
            server_url.trim_end_matches('/')
        ))
        .json(&payload);
    if let Some(key) = crate::common::env::env_optional_string(EMBEDDING_SERVER_API_KEY_ENV) {
        request = request.bearer_auth(key);
    }
    let response = request
        .send()
        .await
        .map_err(|error| format!("failed to call llama-server embeddings endpoint: {error}"))?;

    let status = response.status();
    if !status.is_success() {
        let body = crate::common::http::read_error_body(response).await;
        return Err(format!(
            "llama-server embeddings request failed with {}: {}",
            status,
            body.trim()
        ));
    }
    // A batch of vectors is large, but not past a limit (SE-60).
    let body = crate::common::http::read_text_capped(
        response,
        crate::common::http::AI_RESPONSE_MAX_BYTES,
    )
    .await
    .map_err(|error| format!("failed to read llama-server embeddings: {error}"))?;

    let payload = serde_json::from_str::<Value>(&body)
        .map_err(|error| format!("llama-server returned invalid embeddings JSON: {error}"))?;
    let embeddings = parse_json_embedding_vectors(&payload)?;
    if embeddings.len() != texts.len() {
        return Err(format!(
            "llama-server returned {} embeddings for {} inputs",
            embeddings.len(),
            texts.len()
        ));
    }

    Ok(embeddings)
}

/// The embedding model and llama.cpp's numbers for it, as the setup writes
/// them to the env (the same values go into the server's `-m`, `-c`, `-b`,
/// `-ub`, `-t` and `-ngl`). The index, the search and the benchmarks all
/// read them here. Each used to read them its own way: `GPU_LAYERS=0` meant
/// no layers on the GPU for the search and the default 999 for the index
/// (AR-39), and the search alone fell back to a model name kept in the
/// settings DB, so with no server the query and the documents could be
/// embedded by different models (AR-55).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmbeddingSettings {
    /// A GGUF path or a Hugging Face reference; the setup picks the local
    /// file when there is one.
    pub model: String,
    pub threads: usize,
    pub context: usize,
    pub batch: usize,
    pub ubatch: usize,
    /// `0` keeps every layer on the CPU.
    pub gpu_layers: usize,
}

pub const DEFAULT_EMBEDDING_MODEL: &str = "ggml-org/bge-m3-Q8_0-GGUF:Q8_0";

impl EmbeddingSettings {
    pub fn from_env() -> Self {
        use crate::common::env::{env_optional_string, env_positive_usize, env_usize};
        Self {
            model: env_optional_string("AI_EMBEDDING_NATIVE_MODEL")
                .map(|model| model.trim().to_string())
                .filter(|model| !model.is_empty())
                .unwrap_or_else(|| DEFAULT_EMBEDDING_MODEL.to_string()),
            threads: env_positive_usize("AI_EMBEDDING_NATIVE_THREADS", 4),
            context: env_positive_usize("AI_EMBEDDING_NATIVE_CONTEXT", 8192),
            batch: env_positive_usize("AI_EMBEDDING_NATIVE_BATCH", 8192),
            ubatch: env_positive_usize("AI_EMBEDDING_NATIVE_UBATCH", 8192),
            gpu_layers: env_usize("AI_EMBEDDING_NATIVE_GPU_LAYERS", 999),
        }
    }
}

/// Embed texts, falling back through the candidate binaries
/// (CUDA/HIP/OpenVINO -> Vulkan -> CPU) when one fails to run. The binary that
/// last succeeded is tried first on subsequent calls.
pub async fn embed_texts_with_report(
    selections: &[NativeBinarySelection],
    settings: &EmbeddingSettings,
    texts: &[String],
) -> Result<(Vec<Vec<f64>>, EmbeddingRunReport), String> {
    let normalized = texts
        .iter()
        .map(|text| {
            if text.trim().is_empty() {
                "empty".to_string()
            } else {
                text.clone()
            }
        })
        .collect::<Vec<String>>();
    if normalized.is_empty() {
        return Ok((
            Vec::new(),
            EmbeddingRunReport {
                via_server: false,
                selection: None,
                device: None,
            },
        ));
    }

    let mut server_error: Option<String> = None;
    if let Some(server_url) = llama_embedding_server_url() {
        match run_llama_embedding_server(&server_url, &normalized).await {
            Ok(embeddings) => {
                let launcher = backend_runtime::launcher_selection_from_env(
                    "AI_EMBEDDING_NATIVE_BACKEND_STATE_DIR",
                    Some("GGML_BACKEND_STATE_DIR"),
                );
                return Ok((
                    embeddings,
                    EmbeddingRunReport {
                        via_server: true,
                        selection: None,
                        device: launcher.and_then(|record| record.device.or(Some(record.backend))),
                    },
                ));
            }
            Err(error) if selections.is_empty() => return Err(error),
            Err(error) => {
                // The server is the fast path, not the only one: a 5xx or a
                // dead socket must not fail the caller while local
                // llama-embedding binaries (with their own backend fallback)
                // are available.
                tracing::warn!(
                    server_url,
                    %error,
                    "llama-server failed; falling back to the local llama-embedding CLI"
                );
                server_error = Some(error);
            }
        }
    }

    if selections.is_empty() {
        return Err("no local llama-embedding binary was found".to_string());
    }

    let preferred = last_good_executable()
        .lock()
        .ok()
        .and_then(|guard| guard.clone());
    let mut ordered: Vec<&NativeBinarySelection> = Vec::with_capacity(selections.len());
    if let Some(preferred) = preferred.as_ref() {
        ordered.extend(
            selections
                .iter()
                .filter(|selection| &selection.executable_path == preferred),
        );
    }
    ordered.extend(
        selections
            .iter()
            .filter(|selection| Some(&selection.executable_path) != preferred.as_ref()),
    );

    let mut errors: Vec<String> = Vec::new();
    for selection in ordered {
        let output = match run_llama_embedding_cli(
            selection,
            &settings.model,
            &normalized,
            settings.threads,
            settings.context,
            settings.batch,
            settings.ubatch,
            settings.gpu_layers,
        )
        .await
        {
            Ok(output) => output,
            Err(error) => {
                tracing::warn!(
                    selection = %selection.display_label(),
                    backend = %selection.backend,
                    %error,
                    "llama-embedding failed to start"
                );
                errors.push(format!("{}: {error}", selection.display_label()));
                continue;
            }
        };

        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        if !output.status.success() {
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            let stderr_trimmed = stderr.trim().to_string();
            let detail = if stderr_trimmed.is_empty() {
                stdout
            } else {
                stderr_trimmed
            };
            let message = format!(
                "{} [{}] failed: {}{}",
                selection.display_label(),
                selection.backend,
                output.status,
                if detail.is_empty() {
                    String::new()
                } else {
                    format!(": {}", detail.chars().take(500).collect::<String>())
                }
            );
            tracing::warn!(%message, "llama-embedding failed; trying the next backend");
            errors.push(message);
            continue;
        }

        let stdout = String::from_utf8_lossy(&output.stdout);
        match parse_embedding_stdout(&stdout, normalized.len()) {
            Ok(embeddings) => {
                if let Ok(mut guard) = last_good_executable().lock() {
                    *guard = Some(selection.executable_path.clone());
                }
                let device = backend_runtime::backend_label_from_process_output(&stderr)
                    .or_else(|| Some(selection.backend.clone()));
                return Ok((
                    embeddings,
                    EmbeddingRunReport {
                        via_server: false,
                        selection: Some(selection.clone()),
                        device,
                    },
                ));
            }
            Err(error) => {
                let message = format!("{}: {error}", selection.display_label());
                tracing::warn!(%message, "llama-embedding output rejected; trying the next backend");
                errors.push(message);
            }
        }
    }

    Err(format!(
        "llama-embedding failed on every backend: {}{}",
        errors.join(" | "),
        server_error
            .map(|error| format!(" (llama-server: {error})"))
            .unwrap_or_default()
    ))
}

pub async fn embed_texts(
    selections: &[NativeBinarySelection],
    settings: &EmbeddingSettings,
    texts: &[String],
) -> Result<Vec<Vec<f64>>, String> {
    embed_texts_with_report(selections, settings, texts)
        .await
        .map(|(embeddings, _)| embeddings)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// SR-74: the request to the embedding server carries its key. A server
    /// that asks for one, as llama-server does with `LLAMA_API_KEY`, answers
    /// it, and refuses a request without it.
    #[tokio::test]
    async fn the_embedding_server_is_asked_with_its_key() {
        use axum::http::{HeaderMap, StatusCode};
        let app = axum::Router::new().route(
            "/v1/embeddings",
            axum::routing::post(|headers: HeaderMap| async move {
                let authorized = headers
                    .get("authorization")
                    .and_then(|value| value.to_str().ok())
                    == Some("Bearer sr74-key");
                if !authorized {
                    return (StatusCode::UNAUTHORIZED, "Invalid API Key".to_string());
                }
                (StatusCode::OK, json!({"data": [{"embedding": [0.5, 0.25]}]}).to_string())
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let texts = vec!["hello".to_string()];

        crate::common::env::set_for_test(EMBEDDING_SERVER_API_KEY_ENV, None);
        let refused = run_llama_embedding_server(&url, &texts).await;
        assert!(refused.unwrap_err().contains("401"));
        crate::common::env::set_for_test(EMBEDDING_SERVER_API_KEY_ENV, Some("sr74-key"));
        let answered = run_llama_embedding_server(&url, &texts).await;
        crate::common::env::set_for_test(EMBEDDING_SERVER_API_KEY_ENV, None);
        assert_eq!(answered.unwrap(), vec![vec![0.5, 0.25]]);
    }
}

#[cfg(test)]
mod se60_tests {
    use super::*;
    use crate::common::http::{endless_server, AI_RESPONSE_MAX_BYTES, ERROR_BODY_MAX_BYTES};

    /// SE-60: the embedding server's reply is read up to a limit.
    #[tokio::test]
    async fn an_endless_embedding_reply_is_cut_at_the_limit() {
        let texts = vec!["hello".to_string()];

        let server = endless_server::serve().await;
        let result = endless_server::within(run_llama_embedding_server(&server.url, &texts)).await;
        assert!(result.unwrap_err().contains("larger than"));
        server.assert_read_at_most(AI_RESPONSE_MAX_BYTES);

        let server = endless_server::serve_with_status("500 Internal Server Error").await;
        let result = endless_server::within(run_llama_embedding_server(&server.url, &texts)).await;
        assert!(result.unwrap_err().contains("500"));
        server.assert_read_at_most(ERROR_BODY_MAX_BYTES);
    }
}
