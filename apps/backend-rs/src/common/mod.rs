pub mod acl;
pub mod admin;
pub mod admin_grants;
pub mod admin_groups;
pub mod ai_unit_storage;
pub mod archive;
pub mod build_version;
pub mod catch_up;
pub mod code_sandbox;
pub mod dead_props;
pub mod deployment;
pub mod directory_accounts;
pub mod document_text;
pub mod disk_floor;
pub mod embedding_native;
pub mod embedding_profile;
pub mod encoding;
pub mod heavy_read;
pub mod event;
pub mod exif_orientation;
pub mod ffmpeg_capabilities;
pub mod ffmpeg_containers;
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
pub mod sqlite_preview;
pub mod subtitles;
pub mod metadata_extractor;
pub mod no_auth;
pub mod ani_cursor;
pub mod parse_helper;
pub mod parse_run;
pub mod pe_icon;
pub mod text;
pub mod thumbnail;
pub mod thumbnail_maker;
pub mod video_extract;
pub mod video_frames;
mod converter_media_tests;

// From rag-core (architecture-review-workspace-2026-10-19.md).
pub use rag_core::{
    ai_backends,
    ai_service_client,
    ai_services,
    arbiter,
    audit,
    backend_runtime,
    config,
    converter,
    converter_sandbox,
    data_dir,
    egress_proxy,
    env,
    ffmpeg,
    gpu_group,
    gpu_inventory,
    http,
    image_upscale,
    inode,
    keyed_locks,
    language,
    llm,
    llm_bundles,
    llm_slots,
    loopback_owner,
    media_types,
    metadata,
    music_score,
    names,
    native_binaries,
    ollama,
    process,
    row_choice,
    scratch,
    settings,
    setup_constants,
    text_tokens,
    thinking,
    tool_draft,
    tool_policy,
    transcription,
    util,
    xml_depth,
    xml_text,
    zip_open,
};
#[cfg(test)]
pub use rag_core::{setup_script, source_scan};
