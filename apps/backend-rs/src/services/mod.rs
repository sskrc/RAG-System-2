//! The work that is not a request's: what the API, the workers, the chat and
//! the mount ask for alike, written once below them
//! (architecture-review-2026-10-10.md AR-5). It reads the stores and the
//! files (`fsops`), and knows neither the HTTP layer nor the workers.

pub mod access;
pub mod clip;
pub mod context;
pub mod liveness;
pub mod llm_slots;
pub mod row_choice;
pub mod subtitle_translate;
pub mod model_answers;
pub mod media_metadata;
pub mod photo_derivatives;
pub mod photo_search_jobs;
pub mod photo_visibility;
pub mod sessions;
pub mod speech;
pub mod storyboards;
pub mod task_queue;
pub mod user_jobs;
pub mod zip;
