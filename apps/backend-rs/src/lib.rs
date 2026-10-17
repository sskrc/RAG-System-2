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

/// The statics that change while the process runs (registries and caches
/// behind a lock, an atomic, a cell), counted: the number may only go down
/// (architecture-review-2026-10-10.md AR-7). State that changes belongs to
/// the process's handles (`AppContext`, `ApiState`), where a test makes its
/// own and a reader sees whose it is. The admins and the authentication
/// switch were statics.
#[cfg(test)]
mod mutable_statics {
    use crate::common::source_scan::{production_lines, rust_sources};

    /// Lower it when one goes; it does not go up.
    const BASELINE: usize = 48;

    #[test]
    fn mutable_statics_do_not_grow() {
        let static_item = regex::Regex::new(r"^\s*(pub(\([a-z]+\))? )?static (mut )?[A-Z_0-9]+\s*:\s*(.+?)\s*=").unwrap();
        let changing = regex::Regex::new(r"Mutex|RwLock|Atomic|Cell\b|RefCell|Sender").unwrap();
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                if let Some(item) = static_item.captures(line) {
                    if changing.is_match(&item[4]) {
                        found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                    }
                }
            }
        }
        assert!(
            found.len() <= BASELINE,
            "a new static that changes; put the state in the process's handles instead:\n{}",
            found.join("\n")
        );
        assert_eq!(found.len(), BASELINE, "fewer than the baseline: lower BASELINE to {}", found.len());
    }
}
