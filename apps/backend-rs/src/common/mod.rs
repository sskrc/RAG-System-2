pub mod acl;
pub mod admin;
pub mod admin_grants;
pub mod admin_groups;
pub mod parser_unit_storage;
pub mod anki_preview;
pub mod archive;
pub mod archive_stream;
pub mod mail_archive;
pub mod lzw_z;
pub mod build_version;
pub mod catch_up;
pub mod dead_props;
pub mod deployment;
pub mod directory_accounts;
pub mod document_text;
pub mod document_pages;
pub mod dds_float;
pub mod float_tiff;
pub mod disk_floor;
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
pub mod linear_light;
pub mod jpeg_xl;
pub mod media_probe;
pub mod mem;
pub mod media_values;
pub mod photo_embedding;
pub mod qdrant;
pub mod rank_fusion;
pub mod rom;
pub mod sevenz_open;
pub mod song_tags;
pub mod sqlite_preview;
pub mod subtitles;
pub mod metadata_extractor;
pub mod no_auth;
pub mod ani_cursor;
pub mod parse_helper;
pub mod parse_run;
pub mod pe_icon;
pub mod text;
pub mod user_news;
pub mod thumbnail;
pub mod thumbnail_maker;
pub mod video_extract;
pub mod video_frames;
pub mod view_grant;
pub mod view_region;
mod converter_media_tests;
#[cfg(test)]
mod media_bench;

// From rag-core (architecture-review-workspace-2026-10-19.md).
pub use rag_core::{
    ai_backends,
    arbiter,
    audit,
    chat_connections,
    config,
    converter,
    converter_sandbox,
    data_dir,
    env,
    ffmpeg,
    http,
    image_upscale,
    inode,
    keyed_locks,
    language,
    loopback_owner,
    media_types,
    metadata,
    music_score,
    names,
    process,
    scratch,
    settings,
    setup_constants,
    text_tokens,
    tool_policy,
    transcription,
    util,
    word_corrections,
    xml_depth,
    xml_text,
    zip_open,
};
#[cfg(test)]
pub use rag_core::{setup_script, source_scan};
