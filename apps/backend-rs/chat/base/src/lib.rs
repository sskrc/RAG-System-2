//! What confines what the chat starts and what it reaches: the egress proxy of the
//! requests a model composed and of the stdio MCP servers' network, and the
//! confinement of those servers and of the browsers (a uid, a home, a cgroup, a filter of system
//! calls each), with the reader of the chat's sources the guards share.
//!
//! What this crate held beside these was a copy of AI-Router's foundations
//! (the HTTP clients, the environment, the scratch files, the converters, the
//! language, the log). The chat is a part of RAG-System again, and those are
//! `rag-core`'s (ai-chat-move-back-c11-2026-11-20.md); this crate builds on it.
//! `egress_proxy` and `confine` have no twin there, so they stay here.

pub mod egress_proxy;
pub mod env;
pub mod confine;
pub mod setup_constants;

// What the tests read: the crate's own sources, and the reader of the chat's
// sources as Rust's tokens that every crate's guards share.
#[cfg(test)]
mod source_scan;
#[cfg(any(test, feature = "test-support"))]
pub mod source_tokens;
#[cfg(test)]
mod guards;
