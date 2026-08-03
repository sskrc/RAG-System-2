pub mod ai_chat;
pub mod api;
pub mod bootstrap;
pub mod common;
pub mod media;
pub mod storage;
pub mod stores;
pub mod util;
pub mod vfs;
pub mod workers;

pub use crate::common::inode;
pub use crate::common::metadata;

pub use bootstrap::{google_oauth, setup};
pub use media::metadata_extractor;
pub use storage::{
    backend, google_drive_backend, local_fs_backend, object_storage_backend,
    routing_metadata_store, Storage,
};
pub use stores::{
    audit_store, config_store, dedup_stats, dedup_stats_multiplexed, dedup_stats_sqlite,
    media_metadata, metadata_store, metadata_store_multiplexed, metadata_store_sqlite, photo_store,
    task_queue_store,
};
pub use vfs::{def, VirtualFS};
pub use workers::{
    dedup_worker, ffmpeg_worker, image_upscale_worker, media_metadata_event_worker,
    photo_event_worker, photo_index_worker, photo_preview_worker, photo_similarity_worker,
    rag_event_worker, rebuild_worker, task_queue, thumbnail_worker, whisper_service,
};
