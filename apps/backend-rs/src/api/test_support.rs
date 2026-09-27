//! Test-only scaffolding shared by the API tests.
//!
//! `test_state` builds a *real* `ApiState` over a temporary SQLite database:
//! the tree walks under test read `metadata`, `photo_store` and `admin_uids`
//! directly, so a stub would not exercise the traversal they are about.

use super::ApiState;
use crate::common::inode::{Acl, FileKind, Inode, StorageMode};
use crate::common::metadata::MetadataStore;
use crate::storage::Storage;
use axum_extra::extract::cookie::Key;
use std::sync::atomic::AtomicU64;
use std::sync::Arc;
use std::sync::RwLock;
use std::time::SystemTime;

/// A minimal but *real* `ApiState`: the share code reads `metadata`,
/// `photo_store` and `admin_uids` directly, so a stub would not exercise
/// the traversal we care about here.
pub(crate) fn test_state() -> Arc<ApiState> {
    let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
    let metadata: Arc<dyn MetadataStore> =
        Arc::new(crate::stores::metadata_store_sqlite::SqliteMetadataStore::new(db.clone()).unwrap());
    state_over(db, metadata)
}

/// `test_state` with the SQLite store behind the production routing store
/// and object backend. For tests that create directories: the bare SQLite
/// store does not implement `create_directory` (the backend does).
pub(crate) fn test_state_routed() -> Arc<ApiState> {
    let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
    let sqlite =
        Arc::new(crate::stores::metadata_store_sqlite::SqliteMetadataStore::new(db.clone()).unwrap());
    let backend: Arc<dyn crate::storage::backend::StorageBackend> = Arc::new(
        crate::storage::object_storage_backend::ObjectStorageBackend::new(sqlite, Storage::empty()),
    );
    let metadata: Arc<dyn MetadataStore> = Arc::new(
        crate::storage::routing_metadata_store::RoutingMetadataStore::new(vec![(
            "Default".to_string(),
            backend,
        )]),
    );
    state_over(db, metadata)
}

fn state_over(db: Arc<crate::stores::db::Database>, metadata: Arc<dyn MetadataStore>) -> Arc<ApiState> {
    let (event_tx, _rx) = tokio::sync::broadcast::channel(16);
    let (photo_similarity_tx, _prx) = tokio::sync::mpsc::channel(16);
    let (photo_search_index_tx, _psx) = tokio::sync::mpsc::channel(16);
    let config_dir = std::env::temp_dir().join(format!(
        "rag-share-test-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&config_dir).unwrap();

    Arc::new(ApiState {
        metadata: metadata.clone(),
        config_store: Arc::new(
            crate::stores::config_store::ConfigStore::new(config_dir.join("config.db")).unwrap(),
        ),
        storage: Storage::empty(),
        media_metadata_store: Arc::new(
            crate::stores::media_metadata::MediaMetadataStore::new(db.clone()).unwrap(),
        ),
        photo_store: Arc::new(crate::stores::photo_store::PhotoStore::new(db.clone()).unwrap()),
        ai_chat_store: Arc::new(
            crate::stores::ai_chat_store::AiChatStore::new(db.clone()).unwrap(),
        ),
        photo_similarity_tx,
        photo_search_index_tx,
        task_queue: Arc::new(crate::workers::task_queue::TaskQueue::new(Arc::new(
            crate::stores::task_queue_store::TaskQueueStore::new(db.clone()).unwrap(),
        ))),
        admin_uids: std::collections::HashSet::new(),
        oidc_admin_uids: Arc::new(crate::common::admin_grants::OidcAdminGrants::default()),
        db_type: "sqlite".to_string(),
        mount_point: "/mnt/rag".to_string(),
        ai_processing_enabled: false,
        conversion_manager: Arc::new(crate::workers::ffmpeg_worker::ConversionManager::new(
            metadata.clone(),
            event_tx.clone(),
        )),
        image_upscale_manager: Arc::new(
            crate::workers::image_upscale_worker::ImageUpscaleManager::new(
                metadata.clone(),
                event_tx.clone(),
            ),
        ),
        ai_client: reqwest::Client::new(),
        event_tx,
        audit_level: Arc::new(crate::common::audit::AuditLevelHandle::new(crate::common::audit::AuditLevel::Off)),
        editor_collab: Arc::new(crate::api::editor_collab::CollabManager::new()),
        cookie_key: Key::generate(),
        internal_token: None,
        ai_internal_token: None,
        wopi_token_secret: "test-secret".to_string(),
        branding_assets: Arc::new(crate::api::branding::BrandingAssets::new(
            config_dir.join("branding"),
        )),
        startup_benchmarks: Arc::new(RwLock::new(Default::default())),
        startup_benchmarks_generation: Arc::new(AtomicU64::new(0)),
    })
}

pub(crate) fn make_inode(
    id: u64,
    parent_id: u64,
    name: &str,
    kind: FileKind,
    owner_uid: u32,
) -> Inode {
    let is_dir = matches!(kind, FileKind::Directory);
    Inode {
        id,
        parent_id,
        name: name.to_string(),
        kind,
        owner_uid,
        owner_gid: owner_uid,
        mode: if is_dir { 0o755 } else { 0o644 },
        acl: Acl::default(),
        file_uuid: Some(format!("uuid-{id}")),
        size: 0,
        atime: SystemTime::now(),
        mtime: SystemTime::now(),
        ctime: SystemTime::now(),
        crtime: SystemTime::now(),
        nlink: 1,
        rdev: 0,
        xattrs: Default::default(),
        flags: 0,
        inline_pattern: None,
        symlink_target: None,
        storage_mode: Some(StorageMode::Object),
    }
}
