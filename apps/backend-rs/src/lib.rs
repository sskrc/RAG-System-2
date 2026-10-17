pub mod ai_chat;
pub mod app;
pub mod api;
pub mod bootstrap;
pub mod common;
pub mod fsops;
pub mod search;
pub mod services;
pub mod storage;
pub mod stores;
pub mod vfs;
pub mod workers;

/// The layers, lowest first. A module names the modules below it and not
/// those above, so a change in a handler cannot change what a worker or the
/// mount does, and the lower layers can be tested and linked without the
/// upper ones (architecture-review-2026-10-10.md AR-5).
#[cfg(test)]
mod layering {
    use crate::common::source_scan::{production_lines, rust_sources};

    const LAYERS: &[&str] =
        &["common", "stores", "storage", "fsops", "services", "search", "workers", "ai_chat", "vfs", "api", "bootstrap", "app"];

    fn rank(module: &str) -> Option<usize> {
        LAYERS.iter().position(|layer| *layer == module)
    }

    #[test]
    fn a_layer_names_only_the_layers_below_it() {
        let path = regex::Regex::new(r"\bcrate::([a-z_]+)").unwrap();
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            let Some(own) = rel.strip_prefix("src/").and_then(|rest| rest.split(['/', '.']).next()) else {
                continue;
            };
            let Some(own_rank) = rank(own) else {
                continue;
            };
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                let code = line.split("//").next().unwrap_or_default();
                for hit in path.captures_iter(code) {
                    if rank(&hit[1]).is_some_and(|target| target > own_rank) {
                        found.push(format!("{rel}:{}: {} names {}", n + 1, own, line.trim()));
                    }
                }
            }
        }
        assert!(found.is_empty(), "a layer names one above it:\n{}", found.join("\n"));
    }

    /// Every module of the crate has its place in [`LAYERS`]: a new one is
    /// placed on purpose, not left outside the check.
    #[test]
    fn every_module_is_in_a_layer() {
        let lib = include_str!("lib.rs");
        let modules: Vec<&str> = lib
            .lines()
            .filter_map(|line| line.strip_prefix("pub mod ")?.strip_suffix(';'))
            .collect();
        assert!(modules.len() >= LAYERS.len(), "{modules:?}");
        for module in modules {
            assert!(rank(module).is_some(), "the module {module} has no layer");
        }
    }
}

/// Every static that holds more than a value computed once is listed here,
/// with why it is the process's (architecture-review-2026-10-10.md AR-7).
/// What the work keeps between calls (registries of what is running, caches
/// of answers, the news one task gives another) belongs to its owner: the
/// API's state (`ApiState`), the shared handles (`AppContext`), a store, or
/// a worker's own run, where a test makes its own and a reader sees whose it
/// is. A static is for what the process or the machine has once: the
/// environment, a probe of the hardware and the installed programs, a bound
/// on the machine's resources (CPU, memory, disks, the converters' uids),
/// the process's metrics, and values computed once (a key, a client, a
/// regex), which need no listing.
#[cfg(test)]
mod mutable_statics {
    use crate::common::source_scan::{production_lines, rust_sources};

    /// The process's or the machine's, by design: (file, name).
    const PROCESS_WIDE: &[(&str, &str)] = &[
        // The environment, read once; a warning said once per name.
        ("src/common/env.rs", "CACHE"),
        ("src/common/env.rs", "WARNED"),
        // Per thread or per task, never shared: what a settings read sees,
        // who a read is for, the stop of the turn being run.
        ("src/common/config.rs", "ENV_VIEW"),
        ("src/common/heavy_read.rs", "REQUESTER"),
        ("src/ai_chat/persistence.rs", "TURN_STOP"),
        // The hardware and the installed programs, probed once.
        ("src/common/native_binaries.rs", "CACHE"),
        ("src/common/embedding_native.rs", "LAST_GOOD"),
        // Bounds on the machine's resources: CPU (Argon2, the editor's
        // merges), memory (the JSON saves), the disks' reads, the media
        // tools' slots and their leases, the code sandbox's containers.
        ("src/common/util.rs", "SLOTS"),
        ("src/api/editor_collab.rs", "INTEGRATION_SLOTS"),
        ("src/api/files.rs", "SLOTS"),
        ("src/common/heavy_read.rs", "READ"),
        ("src/common/heavy_read.rs", "STREAM"),
        ("src/common/media_jobs.rs", "GATE"),
        ("src/common/media_jobs.rs", "BACKEND_GATE"),
        ("src/common/media_jobs.rs", "TABLE"),
        ("src/common/code_sandbox.rs", "GATE"),
        ("src/common/code_sandbox.rs", "ACTIVE"),
        // The machine's own set-up: the converters' uids, what they must not
        // see, the AI units' drop-ins (rewritten one at a time), the disks'
        // free-space meters.
        ("src/common/converter.rs", "POOL"),
        ("src/common/converter.rs", "TOLD"),
        ("src/common/converter_sandbox.rs", "HIDDEN"),
        ("src/common/ai_unit_storage.rs", "QUEUE"),
        ("src/common/disk_floor.rs", "METERS"),
        // The process's heap and its metrics.
        ("src/common/mem.rs", "LAST_TRIM_MS"),
        ("src/stores/db.rs", "WRITER_WAIT"),
        ("src/stores/db.rs", "CHECKPOINTS"),
        ("src/stores/db.rs", "WRITER_HOLD"),
    ];

    /// Not moved to their owner yet (architecture-review-2026-10-16.md 段
    /// H9c): the chat's registries and caches, and the RAG index worker's
    /// caches of the AI services' answers.
    const NOT_YET: &[(&str, &str)] = &[
        ("src/ai_chat/followup.rs", "RUNS"),
        ("src/ai_chat/live_turns.rs", "LIVE"),
        ("src/ai_chat/mcp.rs", "INSTANCE"),
        ("src/ai_chat/mcp.rs", "STDIO_RUNS"),
        ("src/ai_chat/media.rs", "FLIGHTS"),
        ("src/ai_chat/media.rs", "CACHE"),
        ("src/ai_chat/model_pull.rs", "ACTIVE_PULLS"),
        ("src/ai_chat/ollama.rs", "CACHE"),
        ("src/ai_chat/openai.rs", "CACHE"),
        ("src/ai_chat/persistence.rs", "ACTIVE"),
        ("src/ai_chat/persistence.rs", "NEXT"),
        ("src/ai_chat/runtime.rs", "RUNS"),
        ("src/ai_chat/runtime.rs", "LAST"),
        ("src/ai_chat/safety.rs", "STORE"),
        ("src/ai_chat/trace.rs", "TRACE_SINK"),
        ("src/ai_chat/uploads.rs", "JOBS"),
        ("src/workers/rag_index_worker/ollama.rs", "CACHE"),
        ("src/workers/rag_index_worker/scheduler.rs", "CACHE"),
    ];

    /// A value computed once: a constant's type, or one of these behind a
    /// `OnceLock` (or a `Once`, which holds nothing).
    fn computed_once(ty: &str) -> bool {
        let frozen = regex::Regex::new(
            r"^(&('static )?str|\[&('static )?str; \d+\]|bool|u8|u16|u32|u64|usize|i32|i64|f32|f64|String|PathBuf|(std::time::)?Duration|\[u8; \d+\]|Vec<u8>|\(\)|(regex::)?Regex|\[Regex; \d+\]|(reqwest::)?Client|Option<File>|Identity|Option<f32>|Option<FfmpegHwAccel>|Vec<libc::sock_filter>)$",
        )
        .unwrap();
        let ty = ty.trim();
        if matches!(ty, "Once" | "std::sync::Once") {
            return true;
        }
        let inner = ty
            .strip_prefix("std::sync::")
            .unwrap_or(ty)
            .strip_prefix("OnceLock<")
            .and_then(|rest| rest.strip_suffix('>'))
            .unwrap_or(ty);
        frozen.is_match(inner.trim())
    }

    /// Each production `static`'s file, name and type (its declaration
    /// joined up to the `=`).
    fn statics() -> Vec<(String, String, String)> {
        let item = regex::Regex::new(r"^\s*(pub(\([a-z]+\))? )?static (mut )?([A-Z_0-9]+)\s*:(.*)$").unwrap();
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            let text = std::fs::read_to_string(&file).unwrap();
            let lines = production_lines(&text);
            for (i, (_, line)) in lines.iter().enumerate() {
                let Some(captures) = item.captures(line) else { continue };
                let mut declaration = captures[5].to_string();
                let mut next = i + 1;
                while !declaration.contains('=') && !declaration.trim_end().ends_with(';') && next < lines.len() {
                    declaration.push(' ');
                    declaration.push_str(lines[next].1.trim());
                    next += 1;
                }
                // Up to the `=`, or the `;` of a declaration without a value
                // (a task-local's).
                let ty = match declaration.split_once('=') {
                    Some((ty, _)) => ty,
                    None => declaration.trim_end().trim_end_matches(';'),
                };
                let ty = ty.split_whitespace().collect::<Vec<_>>().join(" ").replace("< ", "<").replace(" >", ">");
                found.push((rel.clone(), captures[4].to_string(), ty.trim_end_matches(',').trim().to_string()));
            }
        }
        found
    }

    #[test]
    fn every_static_that_changes_is_the_process_s() {
        let listed: std::collections::BTreeSet<(String, String)> = PROCESS_WIDE
            .iter()
            .chain(NOT_YET)
            .map(|(file, name)| (file.to_string(), name.to_string()))
            .collect();
        let mut changing = std::collections::BTreeSet::new();
        let mut unlisted = Vec::new();
        for (file, name, ty) in statics() {
            if computed_once(&ty) {
                continue;
            }
            changing.insert((file.clone(), name.clone()));
            if !listed.contains(&(file.clone(), name.clone())) {
                unlisted.push(format!("{file}: {name}: {ty}"));
            }
        }
        assert!(
            unlisted.is_empty(),
            "a static that changes; put the state in its owner (ApiState, AppContext, a store, the worker's run) instead:\n{}",
            unlisted.join("\n")
        );
        let stale: Vec<_> = listed.difference(&changing).collect();
        assert!(stale.is_empty(), "listed but no longer there; take them off the list: {stale:?}");
    }
}
