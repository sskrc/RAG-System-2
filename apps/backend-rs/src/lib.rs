pub mod ai_chat;
pub mod api;
pub mod bootstrap;
pub mod common;
pub mod fsops;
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
        &["common", "stores", "storage", "fsops", "services", "workers", "ai_chat", "vfs", "api", "bootstrap"];

    /// The files that still name a layer above their own. Each stage of the
    /// plan takes some out (architecture-review-2026-10-16.md, 段 H7・H8);
    /// a file that no longer does fails here too, so the list only shrinks.
    const NOT_YET: &[&str] = &[
        "src/ai_chat/live_turns.rs",
        "src/ai_chat/media.rs",
        "src/ai_chat/mod.rs",
        "src/ai_chat/operations.rs",
        "src/ai_chat/provider.rs",
        "src/ai_chat/rag_search.rs",
        "src/ai_chat/runtime.rs",
        "src/ai_chat/startup_benchmarks.rs",
        "src/ai_chat/status_payload.rs",
        "src/ai_chat/tools.rs",
        "src/ai_chat/uploads.rs",
        "src/api/mod.rs",
        "src/workers/photo_index_worker.rs",
        "src/workers/photo_preview_worker.rs",
        "src/workers/photo_search_index_worker.rs",
        "src/workers/thumbnail_worker.rs",
    ];

    fn rank(module: &str) -> Option<usize> {
        LAYERS.iter().position(|layer| *layer == module)
    }

    #[test]
    fn a_layer_names_only_the_layers_below_it() {
        let path = regex::Regex::new(r"\bcrate::([a-z_]+)").unwrap();
        let mut found = Vec::new();
        let mut upward_files = std::collections::BTreeSet::new();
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
                        upward_files.insert(rel.clone());
                        if !NOT_YET.contains(&rel.as_str()) {
                            found.push(format!("{rel}:{}: {} names {}", n + 1, own, line.trim()));
                        }
                    }
                }
            }
        }
        assert!(found.is_empty(), "a layer names one above it:\n{}", found.join("\n"));
        let stale: Vec<_> = NOT_YET.iter().filter(|rel| !upward_files.contains(**rel)).collect();
        assert!(stale.is_empty(), "these no longer name a layer above theirs; take them out of NOT_YET: {stale:?}");
    }
}
