//! Where this deployment is reached, as the setup writes it into the
//! environment. Each variable is read here, for everyone who needs it: two
//! readers each had their own trimming and default
//! (architecture-review-settings-2026-10-17.md). They are the setup's, not
//! the settings screen's: changing one is a run of the setup.

use crate::common::env::{env_optional_string, env_string, env_url};

/// `APP_PUBLIC_URL`: the URL the browsers use, without a trailing `/`.
pub fn app_public_url() -> Option<String> {
    env_optional_string("APP_PUBLIC_URL")
        .map(|url| url.trim_end_matches('/').to_string())
        .filter(|url| !url.is_empty())
}

/// `FS_API_BIND_HOST`: the address the API (and the setup wizard before
/// it) listens on; the loopback unless the setup says otherwise.
pub fn api_bind_host() -> String {
    env_string("FS_API_BIND_HOST", "127.0.0.1")
}

/// `FS_CORS_ALLOWED_ORIGINS`: the other origins a page may call the API
/// from (comma-separated).
pub fn cors_allowed_origins() -> Vec<String> {
    env_string("FS_CORS_ALLOWED_ORIGINS", "")
        .split(',')
        .map(str::trim)
        .filter(|origin| !origin.is_empty())
        .map(str::to_string)
        .collect()
}

/// `FS_WOPI_CALLBACK_URL`: where Collabora reaches the WOPI endpoints
/// (`http://host.docker.internal:28080`), so WOPISrc does not depend on the
/// host name the page happens to be served under.
pub fn wopi_callback_url() -> Option<String> {
    env_optional_string("FS_WOPI_CALLBACK_URL")
        .map(|url| url.trim_end_matches('/').to_string())
        .filter(|url| !url.is_empty())
}

/// `FS_COLLABORA_INTERNAL_URL`: where the backend reaches Collabora's
/// discovery (the app's site on Caddy; the setup makes it from
/// `APP_SERVICE_PORT`).
pub fn collabora_internal_url() -> String {
    env_url("FS_COLLABORA_INTERNAL_URL", "http://127.0.0.1:28080")
}

#[cfg(test)]
mod tests {
    /// An environment variable is read in one file: a second reader with a
    /// default and a trimming of its own is how two parts of the backend came
    /// to disagree about the same setting (architecture-review-2026-10-10.md
    /// AR-39). The settings' variables are read in `common::settings`; these
    /// here; the rest each by its one owner. Tests, and the environment
    /// handed to a child process, may name them anywhere.
    #[test]
    fn each_variable_is_read_in_one_file() {
        use crate::common::source_scan::{production_lines, rust_sources};
        use std::collections::BTreeMap;
        let read = regex::Regex::new(r#"\benv(?:_[a-z0-9_]+)?\(\s*"([A-Z][A-Z0-9_]+)""#).unwrap();
        // Still read in more than one place, each with the stage that ends it.
        const NOT_YET: &[&str] = &[
            // Qdrant's client is one in 段 L11.
            "QDRANT_URL",
            "QDRANT_API_KEY",
            "RAG_COLLECTION_NAME",
        ];
        let mut readers: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (rel, file) in rust_sources() {
            let text = std::fs::read_to_string(&file).unwrap();
            for (_, line) in production_lines(&text) {
                if line.trim_start().starts_with("//") || line.contains(".env(") || line.contains(".env_remove(") {
                    continue;
                }
                for hit in read.captures_iter(line) {
                    let files = readers.entry(hit[1].to_string()).or_default();
                    if !files.contains(&rel) {
                        files.push(rel.clone());
                    }
                }
            }
        }
        let twice: Vec<String> = readers
            .iter()
            .filter(|(name, files)| files.len() > 1 && !NOT_YET.contains(&name.as_str()))
            .map(|(name, files)| format!("{name}: {}", files.join(", ")))
            .collect();
        assert!(twice.is_empty(), "read in more than one file:\n{}", twice.join("\n"));
        for name in NOT_YET {
            assert!(readers.get(*name).is_some_and(|files| files.len() > 1), "{name} is read in one file now; take it off NOT_YET");
        }
    }
}
