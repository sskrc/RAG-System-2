//! What a node runs without the backend, and what the backend builds on:
//! the settings and the environment, the HTTP clients, the GPU arbiter and the
//! inventory, the converters and their broker, the native binaries, the
//! transcription and the Whisper service. The backend (the fs crate) re-exports
//! these modules as `fs::common::*`; an AI node builds this crate alone
//! (architecture-review-workspace-2026-10-19.md).

// What AI-Router answers, in the contract crate; the old paths stay.

pub mod ai_backends;
pub mod allow_hosts;
pub mod arbiter;
pub mod audit;
pub mod blocking;
pub mod config;
pub mod convert_broker;
pub mod converter;
pub mod converter_sandbox;
pub mod data_dir;
pub mod env;
pub mod chat_connections;
pub mod external_services;
pub mod ffmpeg;
pub mod http;
pub mod image_upscale;
pub mod inode;
pub mod keyed_locks;
pub mod language;
pub mod logging;
pub mod loopback_owner;
pub mod media_types;
pub mod metadata;
pub mod music_score;
pub mod names;
pub mod process;
pub mod scratch;
pub mod settings;
pub mod setup_constants;
pub mod song_text;
pub mod text_tokens;
pub mod tool_policy;
pub mod transcription;
pub mod word_corrections;
pub mod util;
pub mod xml_depth;
pub mod xml_text;
pub mod zip_open;

// What the tests of both crates read: the setup's shell and the sources.
#[cfg(any(test, feature = "test-support"))]
pub mod setup_script;
#[cfg(any(test, feature = "test-support"))]
pub mod source_scan;
