//! The arbiter's protocol, for another process: the RAG index worker borrows
//! media slots through the backend's internal API (`api::arbiter`), the same
//! operations this process calls directly. Each is one request type and one
//! path, here.

use serde::{Deserialize, Serialize};

/// The paths, under the workers' router (`/api/v1/worker/`).
pub mod path {
    pub const MEDIA_ACQUIRE: &str = "arbiter/media/acquire";
    pub const MEDIA_RENEW: &str = "arbiter/media/renew";
    pub const MEDIA_RELEASE: &str = "arbiter/media/release";
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaLeaseRequest {
    pub class: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaLeaseGrant {
    pub lease_id: String,
    pub ttl_seconds: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaLeaseRef {
    pub lease_id: String,
}

#[cfg(test)]
mod tests {
    /// A path of the arbiter's protocol is written here and nowhere else.
    #[test]
    fn the_paths_are_written_here_only() {
        use crate::source_scan::{production_lines, rust_sources};
        let literal = regex::Regex::new(r#""(?:/api/v1/worker/)?(?:arbiter/|media-jobs/)"#).unwrap();
        let mut found = Vec::new();
        for (rel, file) in rust_sources() {
            if rel == "core/src/arbiter/protocol.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            for (n, line) in production_lines(&text) {
                if literal.is_match(line) {
                    found.push(format!("{rel}:{}: {}", n + 1, line.trim()));
                }
            }
        }
        assert!(found.is_empty(), "an arbiter path written outside the protocol:\n{}", found.join("\n"));
    }
}
