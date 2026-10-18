pub mod acl;
pub mod admin;
pub mod admin_grants;
pub mod admin_groups;
pub mod ai_unit_storage;
pub mod archive;
pub mod catch_up;
pub mod code_sandbox;
pub mod dead_props;
pub mod deployment;
pub mod directory_accounts;
pub mod disk_floor;
pub mod embedding_native;
pub mod embedding_profile;
pub mod encoding;
pub mod gpu_group;
pub mod heavy_read;
pub mod event;
pub mod exif_orientation;
pub mod fs_error;
pub mod hwaccel;
pub mod imagemagick;
pub mod media_probe;
pub mod mem;
pub mod media_values;
pub mod photo_embedding;
pub mod qdrant;
pub mod rank_fusion;
pub mod rom;
pub mod sevenz_open;
pub mod subtitles;
pub mod metadata_extractor;
pub mod no_auth;
pub mod pe_icon;
pub mod text;
pub mod thumbnail;
pub mod thumbnail_maker;
pub mod video_extract;
pub mod video_frames;
pub mod xml_depth;
pub mod zip_open;
mod converter_media_tests;

// From rag-core (architecture-review-workspace-2026-10-19.md).
pub use rag_core::{
    ai_service_client,
    ai_services,
    arbiter,
    audit,
    backend_runtime,
    byte_lines,
    config,
    convert_broker,
    converter,
    converter_sandbox,
    data_dir,
    egress_proxy,
    env,
    external_services,
    ffmpeg,
    gpu_inventory,
    http,
    image_upscale,
    inode,
    keyed_locks,
    language,
    llm,
    logging,
    loopback_owner,
    media_types,
    metadata,
    names,
    native_binaries,
    ollama,
    openai_compat,
    process,
    scratch,
    settings,
    setup_constants,
    text_tokens,
    transcription,
    util,
    whisper_cpp,
};
#[cfg(test)]
pub use rag_core::{setup_script, source_scan};
