//! What this machine says to the chat's harness, read from the environment
//! (ai-router-2026-11-01.md section 7). The harness reads no variable itself
//! (a guard of its own keeps it so); the backend is the one that does, and this
//! is the one file: the web search, the external MCP servers, the sandbox of the
//! model's code, the step limits, the picture and trace settings and how long a
//! card waits. Each answer is read when it is asked, as the harness used to read
//! them, so a variable changed while the backend runs is seen at the next ask.

use super::*;
use crate::common::env::{env_opt_in, env_opt_out, env_optional_f64, env_optional_string, env_positive_u64, env_positive_usize, env_string, env_u64, env_url, env_usize, environment_names};
use ai_harness::code_sandbox::{sanitized_cpus, SandboxLimits};
use ai_harness::{Deployment, SandboxSettings, SearchConfig, TraceSettings};

pub struct EnvDeployment;

/// The one the loop and the register of what answers hold (it holds nothing:
/// each answer is read when asked, so a `const` that is borrowed does).
pub const ENV_DEPLOYMENT: EnvDeployment = EnvDeployment;

/// Seconds of a variable that is a number above `floor` (not under it), or `default`.
fn env_seconds(name: &str, default: u64, positive: bool) -> Duration {
    env_optional_f64(name).filter(|value| value.is_finite() && if positive { *value > 0.0 } else { *value >= 0.0 }).map(Duration::from_secs_f64).unwrap_or_else(|| Duration::from_secs(default))
}

impl Deployment for EnvDeployment {
    fn search(&self) -> SearchConfig {
        SearchConfig {
            // On unless turned off: the SearXNG is the deployment's own.
            enabled: env_opt_out("AI_WEB_SEARCH_ENABLED"),
            url: env_url("SEARXNG_URL", "http://127.0.0.1:8080"),
            user_agent: env_optional_string("SEARXNG_USER_AGENT").unwrap_or_else(|| "rag-system-searxng-rust/1.0".to_string()),
            timeout: env_seconds("SEARXNG_TIMEOUT_SECONDS", 20, true),
        }
    }

    fn mcp_enabled(&self) -> bool {
        env_opt_out("AI_MCP_ENABLED")
    }

    fn mcp_servers(&self) -> Value {
        let mut raw = Value::Object(serde_json::Map::new());
        if let Some(path) = env_optional_string("AI_MCP_CONFIG_PATH") {
            if let Ok(text) = std::fs::read_to_string(&path) {
                if let Ok(value) = serde_json::from_str::<Value>(&text) {
                    ai_harness::merge_json_values(&mut raw, value);
                }
            }
        }
        if let Some(text) = env_optional_string("AI_MCP_CONFIG_JSON") {
            if let Ok(value) = serde_json::from_str::<Value>(&text) {
                ai_harness::merge_json_values(&mut raw, value);
            }
        }
        raw
    }

    fn mcp_roots(&self) -> Vec<Value> {
        ai_harness::roots_from_text(&env_string("AI_MCP_ROOTS_JSON", ""))
    }

    fn mcp_idle(&self) -> Duration {
        env_seconds("AI_MCP_IDLE_SECONDS", 300, true)
    }

    fn mcp_timeout(&self) -> Duration {
        env_seconds("AI_MCP_TIMEOUT_SECONDS", 20, true)
    }

    fn mcp_cache_ttl(&self) -> Duration {
        env_seconds("AI_MCP_TOOL_CACHE_SECONDS", 60, false)
    }

    fn agent_max_steps(&self) -> usize {
        env_optional_string("AI_AGENT_MAX_STEPS")
            .and_then(|value| value.parse::<isize>().ok())
            .map(|value| value.max(0) as usize)
            .unwrap_or(ai_harness::DEFAULT_AGENT_MAX_STEPS)
    }

    fn subagent_max_steps(&self) -> usize {
        env_positive_usize("AI_SUBAGENT_MAX_STEPS", ai_harness::DEFAULT_SUBAGENT_MAX_STEPS)
    }

    fn sandbox(&self) -> SandboxSettings {
        SandboxSettings {
            limits: SandboxLimits {
                image: env_string("FS_CODE_SANDBOX_IMAGE", "rag-code-sandbox:1"),
                timeout: Duration::from_secs(env_positive_u64("FS_CODE_SANDBOX_TIMEOUT_SECS", 30).min(600)),
                memory_mb: env_positive_u64("FS_CODE_SANDBOX_MEMORY_MB", 1024),
                cpus: sanitized_cpus(&env_string("FS_CODE_SANDBOX_CPUS", "1.0")),
                pids: env_positive_u64("FS_CODE_SANDBOX_PIDS", 128),
                tmpfs_mb: env_positive_u64("FS_CODE_SANDBOX_TMPFS_MB", 64),
                workspace_mb: env_positive_u64("FS_CODE_SANDBOX_WORKSPACE_MB", 128),
                max_output_files: env_positive_usize("FS_CODE_SANDBOX_MAX_OUTPUT_FILES", 8),
                max_output_bytes: env_positive_u64("FS_CODE_SANDBOX_MAX_OUTPUT_BYTES", 8 * 1024 * 1024),
                max_input_bytes: env_positive_u64("FS_CODE_SANDBOX_MAX_INPUT_BYTES", 32 * 1024 * 1024),
            },
            concurrent: env_positive_usize("FS_CODE_SANDBOX_MAX_CONCURRENT", 2),
            concurrent_per_user: env_positive_usize("FS_CODE_SANDBOX_MAX_CONCURRENT_PER_USER", 1),
            // Users of this app are not grouped (`OwnHosts::sandbox_group`): the cap of a group is the whole.
            concurrent_per_group: env_positive_usize("FS_CODE_SANDBOX_MAX_CONCURRENT", 2),
            // Off by default: the chat is useful without it, and a write is the
            // one thing a sandbox escape would want.
            save_enabled: env_opt_in("FS_CODE_SANDBOX_SAVE_ENABLED"),
        }
    }

    fn direct_image_input(&self) -> bool {
        env_opt_out("AI_CHAT_DIRECT_IMAGE_INPUT")
    }

    fn direct_image_max_bytes(&self) -> usize {
        env_usize("AI_CHAT_DIRECT_IMAGE_MAX_BYTES", 20 * 1024 * 1024)
    }

    fn trace(&self) -> TraceSettings {
        TraceSettings {
            // Off by default: this writes every chat event, and nothing prunes it
            // but the rotation.
            enabled: env_opt_in("AI_CHAT_TRACE_ENABLED"),
            include_text: env_opt_in("AI_CHAT_TRACE_INCLUDE_TEXT"),
            preview_chars: env_usize("AI_CHAT_TRACE_PREVIEW_CHARS", 240),
            // Absolute, so an unconfigured run cannot drop the file in whatever
            // directory the process happens to have been started from.
            path: env_optional_string("AI_CHAT_TRACE_LOG_PATH").map(std::path::PathBuf::from).unwrap_or_else(|| std::env::temp_dir().join("rag_ai_chat_trace.log")),
            max_bytes: env_u64("AI_CHAT_TRACE_MAX_BYTES", 16 * 1024 * 1024),
        }
    }

    fn pending_ttl(&self) -> Duration {
        Duration::from_secs(env_positive_u64("AI_PENDING_OPERATION_TTL_SECS", 6 * 60 * 60))
    }

    fn environment_names(&self) -> Vec<String> {
        environment_names()
    }
}

/// Whether a picture a tool made is shown to the model as it is, and the
/// largest that is: for what the backend's own tools of the files and the media
/// show a model (`fs_helpers`, `media`).
pub(crate) fn direct_image_input_enabled() -> bool {
    ENV_DEPLOYMENT.direct_image_input()
}

pub(crate) fn direct_image_max_bytes() -> usize {
    ENV_DEPLOYMENT.direct_image_max_bytes()
}

/// How long a card waits for its click, in seconds.
pub(crate) fn pending_ttl_secs() -> i64 {
    ENV_DEPLOYMENT.pending_ttl().as_secs().min(i64::MAX as u64) as i64
}
