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

    append_trace_line(&line).await;
}

/// The open trace file, so a trace event costs one `write` instead of
/// open + write + close, and so the size is known without a `stat` per line.
struct TraceSink {
    path: std::path::PathBuf,
    file: fs::File,
    written: u64,
}

static TRACE_SINK: OnceLock<tokio::sync::Mutex<Option<TraceSink>>> = OnceLock::new();

/// Appends one line, rotating at [`trace_max_bytes`].
///
/// Rotation keeps a single previous generation (`<path>.1`), so the trace
/// occupies at most twice the limit however long the process runs. The audit
/// found an 870 KB `ai_chat_trace.log` left in the working tree by a default
/// that was on, relative, and unbounded (whole-repo-audit-2026-09-12.md 9).
async fn append_trace_line(line: &str) {
    let path = trace_log_path();
    let max_bytes = trace_max_bytes();
    let mut guard = TRACE_SINK
        .get_or_init(|| tokio::sync::Mutex::new(None))
        .lock()
        .await;

    // Reopen when the sink is cold or the configured path changed under us.
    if guard.as_ref().is_none_or(|sink| sink.path != path) {
        *guard = open_trace_sink(path.clone()).await;
    }
    let Some(sink) = guard.as_mut() else {
        return;
    };

    if max_bytes > 0 && sink.written + line.len() as u64 > max_bytes && sink.written > 0 {
        // Drop the handle before renaming so the next write lands in the new
        // file rather than the rotated-away inode.
        *guard = None;
        let rotated = rotated_trace_path(&path);
        let _ = fs::rename(&path, &rotated).await;
        *guard = open_trace_sink(path).await;
    }
    let Some(sink) = guard.as_mut() else {
        return;
    };

    if sink.file.write_all(line.as_bytes()).await.is_ok() {
        sink.written += line.len() as u64;
    } else {
        // A failed write leaves the handle in an unknown state (the mount went
        // away, the disk filled): drop it so the next event reopens.
        *guard = None;
    }
}

async fn open_trace_sink(path: std::path::PathBuf) -> Option<TraceSink> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            let _ = fs::create_dir_all(parent).await;
        }
    }
    let file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .await
        .ok()?;
    let written = file.metadata().await.map(|meta| meta.len()).unwrap_or(0);
    Some(TraceSink {
        path,
        file,
        written,
    })
}

fn rotated_trace_path(path: &std::path::Path) -> std::path::PathBuf {
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(".1");
    path.with_file_name(name)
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
    // Off by default: this writes every chat event, and nothing prunes it but
    // the rotation below.
    env_flag_enabled("AI_CHAT_TRACE_ENABLED", false)
}

/// Rotate once the file would pass this; `0` disables rotation.
fn trace_max_bytes() -> u64 {
    std::env::var("AI_CHAT_TRACE_MAX_BYTES")
        .ok()
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(16 * 1024 * 1024)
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
        // Absolute, so an unconfigured run cannot drop the file in whatever
        // directory the process happens to have been started from. The
        // deployed default points at the data directory (settings_table).
        .unwrap_or_else(|| std::env::temp_dir().join("rag_ai_chat_trace.log"))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// These tests set process-wide env vars that only they read.
    /// An async mutex, because one of them holds it across an await.
    static TEST_GUARD: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    fn unique_trace_path() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("rag-trace-test-{}.log", Uuid::new_v4()))
    }

    #[test]
    fn tracing_is_off_unless_switched_on() {
        let _guard = TEST_GUARD.blocking_lock();
        let previous = std::env::var("AI_CHAT_TRACE_ENABLED").ok();
        std::env::remove_var("AI_CHAT_TRACE_ENABLED");
        assert!(!trace_enabled(), "the trace log must default to off");
        std::env::set_var("AI_CHAT_TRACE_ENABLED", "true");
        assert!(trace_enabled());
        match previous {
            Some(value) => std::env::set_var("AI_CHAT_TRACE_ENABLED", value),
            None => std::env::remove_var("AI_CHAT_TRACE_ENABLED"),
        }
    }

    #[test]
    fn the_default_path_is_absolute() {
        let _guard = TEST_GUARD.blocking_lock();
        let previous = std::env::var("AI_CHAT_TRACE_LOG_PATH").ok();
        std::env::remove_var("AI_CHAT_TRACE_LOG_PATH");
        let path = trace_log_path();
        assert!(
            path.is_absolute(),
            "an unconfigured trace path must not be relative to the CWD: {path:?}"
        );
        if let Some(value) = previous {
            std::env::set_var("AI_CHAT_TRACE_LOG_PATH", value);
        }
    }

    #[tokio::test]
    async fn writing_past_the_limit_rotates_and_keeps_one_generation() {
        let _guard = TEST_GUARD.lock().await;
        let path = unique_trace_path();
        let rotated = rotated_trace_path(&path);
        let previous_path = std::env::var("AI_CHAT_TRACE_LOG_PATH").ok();
        let previous_max = std::env::var("AI_CHAT_TRACE_MAX_BYTES").ok();
        std::env::set_var("AI_CHAT_TRACE_LOG_PATH", &path);
        std::env::set_var("AI_CHAT_TRACE_MAX_BYTES", "64");

        let line = "x".repeat(31) + "\n"; // 32 bytes
        for _ in 0..10 {
            append_trace_line(&line).await;
        }
        // Drop the cached handle so the assertions below see final sizes and
        // the next test starts cold.
        *TRACE_SINK
            .get_or_init(|| tokio::sync::Mutex::new(None))
            .lock()
            .await = None;

        let live = std::fs::metadata(&path).expect("live trace file").len();
        let kept = std::fs::metadata(&rotated).expect("rotated trace file").len();
        assert!(live <= 64, "live file past the limit: {live}");
        assert!(kept <= 64, "rotated file past the limit: {kept}");
        // 10 writes of 32 bytes would be 320 bytes unrotated; at most two
        // generations of 64 survive.
        assert!(live + kept <= 128);

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(&rotated);
        match previous_path {
            Some(value) => std::env::set_var("AI_CHAT_TRACE_LOG_PATH", value),
            None => std::env::remove_var("AI_CHAT_TRACE_LOG_PATH"),
        }
        match previous_max {
            Some(value) => std::env::set_var("AI_CHAT_TRACE_MAX_BYTES", value),
            None => std::env::remove_var("AI_CHAT_TRACE_MAX_BYTES"),
        }
    }
}
