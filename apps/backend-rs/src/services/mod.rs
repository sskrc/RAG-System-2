//! The work that is not a request's: what the API, the workers, the chat and
//! the mount ask for alike, written once below them
//! (architecture-review-2026-10-10.md AR-5). It reads the stores and the
//! files (`fsops`), and knows neither the HTTP layer nor the workers.

pub mod clip;
pub mod media_metadata;
