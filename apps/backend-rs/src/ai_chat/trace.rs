use super::*;

const TRACE_TEXT_KEYS: &[&str] = &["content", "text", "prompt", "response", "thinking"];

pub(super) async fn log_chat_trace(event: &str, fields: Value) {
    if !trace_enabled() {
        return;
    }

    let include_text = trace_include_text();
    let preview_chars = trace_preview_chars();
    let mut payload = Map::new();
    payload.insert("event".to_string(), Value::String(event.to_string()));
    payload.insert(
        "ts".to_string(),
        Value::String(
            chrono::Utc::now()
                .format("%Y-%m-%dT%H:%M:%S%.3fZ")
                .to_string(),
        ),
    );

    match fields {
        Value::Object(map) => {
            for (key, value) in map {
                payload.insert(
                    key.clone(),
                    sanitize_trace_value(value, &key, 0, include_text, preview_chars),
                );
            }
        }
        other => {
            payload.insert(
                "data".to_string(),
                sanitize_trace_value(other, "data", 0, include_text, preview_chars),
            );
        }
    }

    let Ok(mut line) = serde_json::to_string(&Value::Object(payload)) else {
        return;
    };
    line.push('\n');

    let path = trace_log_path();
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            let _ = fs::create_dir_all(parent).await;
        }
    }
    if let Ok(mut file) = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .await
    {
        let _ = file.write_all(line.as_bytes()).await;
    }
}

fn sanitize_trace_value(
    value: Value,
    key: &str,
    depth: usize,
    include_text: bool,
    preview_chars: usize,
) -> Value {
    if depth > 6 {
        return Value::String("[TRUNCATED]".to_string());
    }

    match value {
        Value::String(text) => sanitize_trace_string(text, key, include_text, preview_chars),
        Value::Array(items) => Value::Array(
            items
                .into_iter()
                .take(40)
                .map(|item| sanitize_trace_value(item, key, depth + 1, include_text, preview_chars))
                .collect(),
        ),
        Value::Object(map) => Value::Object(
            map.into_iter()
                .map(|(child_key, child_value)| {
                    let sanitized = sanitize_trace_value(
                        child_value,
                        &child_key,
                        depth + 1,
                        include_text,
                        preview_chars,
                    );
                    (child_key, sanitized)
                })
                .collect(),
        ),
        other => other,
    }
}

fn sanitize_trace_string(
    text: String,
    key: &str,
    include_text: bool,
    preview_chars: usize,
) -> Value {
    let key_l = key.to_ascii_lowercase();
    if key_l == "raw" {
        return Value::String("[REDACTED]".to_string());
    }

    let is_text_field = TRACE_TEXT_KEYS.contains(&key_l.as_str());
    if include_text {
        return Value::String(truncate_trace_text(&text, preview_chars));
    }
    if is_text_field {
        return json!({
            "len": text.chars().count(),
            "preview": truncate_trace_text(&text, preview_chars),
        });
    }
    Value::String(truncate_trace_text(&text, preview_chars))
}

fn truncate_trace_text(text: &str, preview_chars: usize) -> String {
    if preview_chars == 0 {
        return String::new();
    }
    let mut out = text.chars().take(preview_chars).collect::<String>();
    if text.chars().count() > preview_chars {
        out.push_str("...");
    }
    out
}

fn trace_enabled() -> bool {
    env_flag_enabled("AI_CHAT_TRACE_ENABLED", true)
}

fn trace_include_text() -> bool {
    env_flag_enabled("AI_CHAT_TRACE_INCLUDE_TEXT", false)
}

fn trace_preview_chars() -> usize {
    std::env::var("AI_CHAT_TRACE_PREVIEW_CHARS")
        .ok()
        .and_then(|value| value.trim().parse::<usize>().ok())
        .unwrap_or(240)
}

fn trace_log_path() -> std::path::PathBuf {
    std::env::var("AI_CHAT_TRACE_LOG_PATH")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from("ai_chat_trace.log"))
}
