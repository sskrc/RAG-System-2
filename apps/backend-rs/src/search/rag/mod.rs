//! The RAG search over the text index (Qdrant's units: captions, OCR,
//! transcripts, document chunks): query variants, dense and lexical scores,
//! the current projection of each hit, and the files they belong to. The
//! chat's `search_rag` tool and the photo search's text retriever ask it.

use crate::common::text::{normalize_virtual_path, normalize_whitespace, trim_text};
use crate::services::access::check_visible;
use crate::services::context::AppContext;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use crate::common::embedding_profile;
use std::sync::Mutex;
use crate::common::env::env_usize;

#[derive(Debug, Clone)]
pub struct RagSearchResult {
    pub contexts: Vec<String>,
    pub sources: Vec<Value>,
    pub files: Vec<Value>,
    pub stats: Value,
}

/// uuid → (current filename, current path) for content the caller may see;
/// `None` records "gone, ACL-hidden, or indexed from older bytes". One
/// search_rag call resolves each
/// uuid once instead of once per hit per variant per sub-query. Bound to a
/// single uid: never share a cache between users.
pub type ProjectionCache = Arc<Mutex<HashMap<String, Option<(String, String)>>>>;

mod boolean;
mod photo;
mod profile;
mod projection;
mod results;
mod retrieve;
mod scoring;
mod units;
mod values;

// The names the rest of the backend reaches as `search::rag::…`, where they
// were before the file was split (backend-split-search-rag-2026-11-30.md).
// `PHOTO_MODALITIES` and `rag_search_photo_files` are reached only from
// `photo.rs`, and a re-export nobody uses is an unused import.
pub use boolean::search_units_boolean;
pub use photo::{photo_modalities_for, rag_search_photo_scored_uuids};
pub use profile::build_query_profile;
pub use projection::new_projection_cache;
pub use results::build_rag_review_targets;
pub use units::search_units;
pub use values::dedupe_strings;

// What the pieces share with one another (`pub(super)`), seen by each of them
// through its `use super::*;`.
use profile::*;
use projection::*;
use results::*;
use retrieve::*;
use scoring::*;
use values::*;
#[cfg(test)]
use boolean::{boolean_candidate_limit, boolean_file_scores, boolean_ranked_files, boolean_source_map, boolean_sources_by_file};
#[cfg(test)]
use photo::{photo_query_profile, PHOTO_PAYLOAD_FIELDS};

#[cfg(test)]
mod tests;

#[cfg(test)]
mod index_freshness_tests;
