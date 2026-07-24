use crate::common::native_binaries::NativeBinarySelection;
use serde_json::Value;
use std::path::Path;
use std::process::Stdio;
use tokio::process::Command;
use uuid::Uuid;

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

fn llama_library_path() -> Option<String> {
    let library_path = std::env::var("LLAMA_CPP_LIBRARY_PATH").ok()?;
    let trimmed = library_path.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

async fn run_llama_embedding(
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

    if let Some(library_path) = llama_library_path() {
        let existing = std::env::var("LD_LIBRARY_PATH")
            .ok()
            .filter(|value| !value.trim().is_empty());
        let ld_library_path = match existing {
            Some(existing) => format!("{library_path}:{existing}"),
            None => library_path,
        };
        command.env("LD_LIBRARY_PATH", ld_library_path);
    }

    command.stdout(Stdio::piped()).stderr(Stdio::piped());

    command.output().await.map_err(|error| {
        format!(
            "failed to run {}: {}",
            selection.executable_path.display(),
            error
        )
    })
}

pub async fn embed_texts(
    selection: Option<&NativeBinarySelection>,
    model: &str,
    texts: &[String],
    threads: usize,
    context: usize,
    batch: usize,
    ubatch: usize,
    gpu_layers: usize,
) -> Result<Vec<Vec<f64>>, String> {
    let Some(selection) = selection else {
        return Err("no local llama-embedding binary was found".to_string());
    };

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
        return Ok(Vec::new());
    }

    let output = run_llama_embedding(
        selection,
        model,
        &normalized,
        threads,
        context,
        batch,
        ubatch,
        gpu_layers,
    )
    .await?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let detail = if stderr.is_empty() { stdout } else { stderr };
        return Err(format!(
            "llama-embedding failed: {}{}",
            output.status,
            if detail.is_empty() {
                String::new()
            } else {
                format!(": {detail}")
            }
        ));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    parse_embedding_stdout(&stdout, normalized.len())
}
