//! The work that is not a request's: what the API, the workers, the chat and
//! the mount ask for alike, written once below them
//! (architecture-review-2026-10-10.md AR-5). It reads the stores and the
//! files (`fsops`), and knows neither the HTTP layer nor the workers.

pub mod access;
pub mod ai_router;
pub mod assignments;
pub mod prompt_suggestion;
pub mod browser;
pub mod clip;
pub mod context;
#[cfg(test)]
pub(crate) mod fake_router;
pub mod index_router;
pub mod liveness;
pub mod office_documents;
pub mod office_socket;
pub mod subtitle_translate;
pub mod media_metadata;
pub mod photo_derivatives;
pub mod photo_search_jobs;
pub mod photo_visibility;
pub mod router_jobs;
pub mod sessions;
pub mod sharing;
pub mod speech;
pub mod storyboards;
pub mod task_queue;
pub mod user_jobs;
pub mod zip;
