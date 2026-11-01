//! The tests of `ai_harness::trace`, which need the server around them (the stores, the pools,
//! the tree).

#![allow(unused_imports)]
use crate::ai_chat::*;
use rag_core::env::{env_optional_string, env_u64, env_usize};

#[cfg(test)]
mod tests {
    use super::*;

    /// These tests set process-wide env vars that only they read.
    /// An async mutex, because one of them holds it across an await.
    static TEST_GUARD: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    fn unique_trace_path() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("rag-trace-test-{}.log", Uuid::new_v4()))
    }

    /// A credential does not reach the trace file, whether it is a field of
    /// the event or inside a call's arguments written as text.
    #[test]
    fn credentials_are_kept_out_of_the_trace() {
        let event = json!({
            "headers": {"Authorization": "Bearer SECRET-1", "Accept": "text/plain", "x-api-key": "SECRET-2"},
            "session_id": "keep-me",
            "tool_calls": [{"function": {"name": "http_request", "arguments": "{\"url\": \"https://e.example/\", \"headers\": {\"Authorization\": \"Bearer SECRET-3\"}}"}}],
            "messages": [{"role": "assistant", "tool_calls": [{"function": {"arguments": {"headers": {"Cookie": "SECRET-4"}}}}]}],
        });
        let shown = sanitize_trace_value(event, "event", 0, true, 500).to_string();
        for secret in ["SECRET-1", "SECRET-2", "SECRET-3", "SECRET-4"] {
            assert!(!shown.contains(secret), "{secret} reached the trace: {shown}");
        }
        assert!(shown.contains("text/plain") && shown.contains("keep-me") && shown.contains("https://e.example/"), "{shown}");
    }

    #[test]
    fn tracing_is_off_unless_switched_on() {
        let _guard = TEST_GUARD.blocking_lock();
        let previous = std::env::var("AI_CHAT_TRACE_ENABLED").ok();
        crate::common::env::set_for_test("AI_CHAT_TRACE_ENABLED", None);
        assert!(!trace_enabled(), "the trace log must default to off");
        crate::common::env::set_for_test("AI_CHAT_TRACE_ENABLED", Some("true"));
        assert!(trace_enabled());
        crate::common::env::set_for_test("AI_CHAT_TRACE_ENABLED", previous.as_deref());
    }

    #[test]
    fn the_default_path_is_absolute() {
        let _guard = TEST_GUARD.blocking_lock();
        let previous = std::env::var("AI_CHAT_TRACE_LOG_PATH").ok();
        crate::common::env::set_for_test("AI_CHAT_TRACE_LOG_PATH", None);
        let path = trace_log_path();
        assert!(
            path.is_absolute(),
            "an unconfigured trace path must not be relative to the CWD: {path:?}"
        );
        if let Some(value) = previous {
            crate::common::env::set_for_test("AI_CHAT_TRACE_LOG_PATH", Some(&value));
        }
    }

    #[tokio::test]
    async fn writing_past_the_limit_rotates_and_keeps_one_generation() {
        let _guard = TEST_GUARD.lock().await;
        let path = unique_trace_path();
        let rotated = rotated_trace_path(&path);
        let previous_path = std::env::var("AI_CHAT_TRACE_LOG_PATH").ok();
        let previous_max = std::env::var("AI_CHAT_TRACE_MAX_BYTES").ok();
        crate::common::env::set_for_test("AI_CHAT_TRACE_LOG_PATH", path.to_str());
        crate::common::env::set_for_test("AI_CHAT_TRACE_MAX_BYTES", Some("64"));

        let trace = TraceLog::default();
        let line = "x".repeat(31) + "\n"; // 32 bytes
        for _ in 0..10 {
            append_trace_line(&trace, &line).await;
        }
        // Drop the handle so the assertions below see final sizes.
        drop(trace);

        let live = std::fs::metadata(&path).expect("live trace file").len();
        let kept = std::fs::metadata(&rotated).expect("rotated trace file").len();
        assert!(live <= 64, "live file past the limit: {live}");
        assert!(kept <= 64, "rotated file past the limit: {kept}");
        // 10 writes of 32 bytes would be 320 bytes unrotated; at most two
        // generations of 64 survive.
        assert!(live + kept <= 128);

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(&rotated);
        crate::common::env::set_for_test("AI_CHAT_TRACE_LOG_PATH", previous_path.as_deref());
        crate::common::env::set_for_test("AI_CHAT_TRACE_MAX_BYTES", previous_max.as_deref());
    }
}
