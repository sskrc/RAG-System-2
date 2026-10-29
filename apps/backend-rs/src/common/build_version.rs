//! What this backend is built from: the workspace's version and the commit
//! build.rs found (build-version-2026-10-29.md). Everyone signed in reads it
//! (`/system/version`, the sidebar), and the dashboard shows it beside the
//! services (`/system/services`).

/// The version and the commit this binary is built from.
#[derive(Clone, Copy, Debug, serde::Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct BuildVersion {
    /// The workspace's version in Cargo.toml (`0.1.0`), raised by hand.
    pub version: &'static str,
    /// The commit, 40 hex digits; none for a build from a tree with neither
    /// git nor the setup's record of it.
    pub commit: Option<&'static str>,
    /// When the commit was made (RFC 3339, the committer's offset).
    pub committed_at: Option<&'static str>,
    /// The backend's sources differed from the commit (changes not yet
    /// committed were built in).
    pub dirty: bool,
}

pub const BUILD_VERSION: BuildVersion = BuildVersion {
    version: env!("CARGO_PKG_VERSION"),
    commit: recorded(env!("RAG_BUILD_COMMIT")),
    committed_at: recorded(env!("RAG_BUILD_COMMITTED_AT")),
    dirty: matches!(env!("RAG_BUILD_DIRTY").as_bytes(), [b'1']),
};

/// build.rs sets every value, empty when it found none.
const fn recorded(value: &'static str) -> Option<&'static str> {
    if value.is_empty() {
        None
    } else {
        Some(value)
    }
}

#[cfg(test)]
mod tests {
    use crate::common::source_scan::{production_lines, rust_sources, BACKEND_DIR};
    use std::collections::BTreeSet;
    use std::path::Path;

    /// scripts/build-info.sh's sources are the crates and exactly the files
    /// their production code includes from outside them: a change to one
    /// marks the build dirty and makes build.rs look at the commit again.
    #[test]
    fn the_sources_are_the_crates_and_what_they_include_from_outside() {
        let backend = Path::new(BACKEND_DIR).canonicalize().unwrap();
        let root = backend.join("../..").canonicalize().unwrap();
        let script = std::fs::read_to_string(root.join("scripts/build-info.sh")).unwrap();
        let (_, rest) = script.split_once("\nsources=(\n").expect("sources=( in build-info.sh");
        let (list, _) = rest.split_once("\n)").expect("the end of sources=(");
        let listed: BTreeSet<String> = list.lines().map(|line| line.trim().to_owned()).collect();

        let include = regex::Regex::new(r#"include_(?:str|bytes)!\(\s*"([^"]+)"\s*\)"#).unwrap();
        let mut outside = BTreeSet::new();
        for (_, file) in rust_sources() {
            let text = std::fs::read_to_string(&file).unwrap();
            for (_, line) in production_lines(&text) {
                for hit in include.captures_iter(line) {
                    let target = file.parent().unwrap().join(&hit[1]).canonicalize().unwrap();
                    if !target.starts_with(&backend) {
                        outside.insert(target.strip_prefix(&root).unwrap().to_string_lossy().into_owned());
                    }
                }
            }
        }
        assert!(!outside.is_empty(), "no include_str! outside the crates found: the scan is broken");
        let mut expected = outside;
        expected.insert("apps/backend-rs".to_owned());
        assert_eq!(listed, expected, "build-info.sh's sources against what the production code includes");
    }
}
