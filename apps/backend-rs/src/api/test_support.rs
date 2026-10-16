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

/// `test_state`, plus the same store as the `Send + Sync` handle the
/// background workers take.
pub(crate) fn test_state_for_workers() -> (Arc<ApiState>, Arc<dyn MetadataStore + Send + Sync>) {
    let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
    let sqlite =
        Arc::new(crate::stores::metadata_store_sqlite::SqliteMetadataStore::new(db.clone()).unwrap());
    let worker_metadata: Arc<dyn MetadataStore + Send + Sync> = sqlite.clone();
    (state_over(db, sqlite), worker_metadata)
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

/// Two fs backends, `p` (mounted at `/p`, owner 20001, uid 20002 reads and
/// writes) and `q` (`/q`, owner 20003, nobody else), under one routing store.
pub(crate) struct TwoFsBackends {
    pub state: Arc<ApiState>,
    pub p: Arc<crate::storage::local_fs_backend::LocalFSBackend>,
    pub p_root: std::path::PathBuf,
    pub q_root: std::path::PathBuf,
}

pub(crate) fn test_state_two_fs() -> TwoFsBackends {
    use crate::common::inode::Permission;
    use crate::storage::backend_access::BackendAccess;
    use crate::storage::local_fs_backend::LocalFSBackend;
    let base = std::env::temp_dir().join(format!("rag-test-twofs-{}", uuid::Uuid::new_v4()));
    let (p_root, q_root) = (base.join("p"), base.join("q"));
    std::fs::create_dir_all(&p_root).unwrap();
    std::fs::create_dir_all(&q_root).unwrap();
    let p = Arc::new(LocalFSBackend::new(
        p_root.clone(),
        BackendAccess {
            owner_uid: 20_001,
            owner_gid: 20_001,
            acl: Acl {
                entries: [("20002".to_string(), vec![Permission::Read, Permission::Write])].into(),
                ..Acl::default()
            },
        },
    ));
    let q = Arc::new(LocalFSBackend::new(
        q_root.clone(),
        BackendAccess { owner_uid: 20_003, owner_gid: 20_003, acl: Acl::default() },
    ));
    let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
    let metadata: Arc<dyn MetadataStore> = Arc::new(
        crate::storage::routing_metadata_store::RoutingMetadataStore::new(vec![
            ("p".to_string(), p.clone() as Arc<dyn crate::storage::backend::StorageBackend>),
            ("q".to_string(), q.clone() as Arc<dyn crate::storage::backend::StorageBackend>),
        ]),
    );
    TwoFsBackends { state: state_over(db, metadata), p, p_root, q_root }
}

/// `test_state_routed` whose object backend writes blobs to a real pool in
/// a temp directory, for tests that import or replace file contents.
/// Returns the pool directory (a blob is `<pool>/<file_uuid>`).
pub(crate) fn test_state_with_pool() -> (Arc<ApiState>, std::path::PathBuf) {
    let pool = std::env::temp_dir().join(format!("rag-test-pool-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&pool).unwrap();
    let storage = Storage::new_with_pools(vec![crate::common::config::StoragePool {
        path: pool.to_string_lossy().into_owned(),
        group: "default".to_string(),
    }]);
    let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
    let sqlite =
        Arc::new(crate::stores::metadata_store_sqlite::SqliteMetadataStore::new(db.clone()).unwrap());
    let backend: Arc<dyn crate::storage::backend::StorageBackend> = Arc::new(
        crate::storage::object_storage_backend::ObjectStorageBackend::new(sqlite, storage.clone()),
    );
    let metadata: Arc<dyn MetadataStore> = Arc::new(
        crate::storage::routing_metadata_store::RoutingMetadataStore::new(vec![(
            "Default".to_string(),
            backend,
        )]),
    );
    (state_over_with_storage(db, metadata, storage), pool)
}

pub(crate) fn state_over(db: Arc<crate::stores::db::Database>, metadata: Arc<dyn MetadataStore>) -> Arc<ApiState> {
    state_over_with_storage(db, metadata, Storage::empty())
}

fn state_over_with_storage(
    db: Arc<crate::stores::db::Database>,
    metadata: Arc<dyn MetadataStore>,
    storage: Storage,
) -> Arc<ApiState> {
    let (event_tx, _rx) = tokio::sync::broadcast::channel(16);
    let (photo_search_index_tx, _psx) = tokio::sync::mpsc::channel(16);
    // Beside the test database, so it goes when the database is dropped.
    let config_dir = db.path().parent().expect("a temp database has a directory").to_path_buf();

    let admins = Arc::new(crate::common::admin::AdminResolver::new(Arc::new(
        crate::common::admin_grants::OidcAdminGrants::default(),
    )));
    Arc::new(ApiState {
        metadata: metadata.clone(),
        files: Arc::new(crate::fsops::FileOps::new(metadata.clone(), event_tx.clone(), admins.clone())),
        config_store: Arc::new(
            crate::stores::config_store::ConfigStore::new(config_dir.join("config.db")).unwrap(),
        ),
        storage,
        media_metadata_store: Arc::new(
            crate::stores::media_metadata::MediaMetadataStore::new(db.clone()).unwrap(),
        ),
        photo_store: Arc::new(crate::stores::photo_store::PhotoStore::new(db.clone()).unwrap()),
        ai_chat_store: Arc::new(
            crate::stores::ai_chat_store::AiChatStore::new(db.clone()).unwrap(),
        ),
        session_store: Arc::new(crate::stores::session_store::SessionStore::new(db.clone())),
        directory: crate::common::directory_accounts::ScriptedDirectory::everyone().directory(),
        share_uploads: Arc::new(crate::stores::share_uploads::ShareUploadStore::new(db.clone())),
        photo_search_index_tx,
        task_queue: Arc::new(crate::workers::task_queue::TaskQueue::new(
            Arc::new(crate::stores::task_queue_store::TaskQueueStore::new(db.clone()).unwrap()),
            Arc::new(crate::workers::rag_index_state::RagIndexOutcomes::new(metadata.clone())),
        )),
        admin_uids: std::collections::HashSet::new(),
        admins,
        db_type: "sqlite".to_string(),
        mount_point: "/mnt/rag".to_string(),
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
        support_client: reqwest::Client::new(),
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

/// `depth` folders called `name`, each in the one before and the first in
/// `parent`: made straight in the store, the way a move leaves a tree that
/// the path limit of the folder creations never saw (SE-54). Owned by root.
/// The inos, from the first folder to the deepest.
pub(crate) fn folder_chain(state: &ApiState, parent: u64, name: &str, depth: usize) -> Vec<u64> {
    let mut inos = Vec::with_capacity(depth);
    let mut cursor = parent;
    for _ in 0..depth {
        let folder = state
            .metadata
            .create_directory(cursor, name, 0, 0, 0o755, crate::common::inode::Acl::default())
            .unwrap();
        inos.push(folder.id);
        cursor = folder.id;
    }
    inos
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
        xattrs: Default::default(),
        inline_pattern: None,
        symlink_target: None,
        storage_mode: Some(StorageMode::Object),
    }
}

/// Seed one photo asset the way ingest leaves it — inode under the root,
/// media metadata, the photo row — and build its lexical document.
pub(crate) fn seed_photo_asset(
    state: &Arc<ApiState>,
    ino: u64,
    name: &str,
    media_type: &str,
    place: Option<&str>,
) {
    let mut inode = make_inode(ino, 1, name, FileKind::File, 1000);
    inode.size = 100;
    state.metadata.save_inode(Arc::new(inode)).unwrap();
    state.metadata.link_child(1, name, ino).unwrap();
    let metadata = crate::stores::media_metadata::MediaMetadata {
        file_uuid: format!("uuid-{ino}"),
        ino,
        virtual_path: format!("/{name}"),
        filename: name.to_string(),
        media_type: media_type.to_string(),
        mime: None,
        extension: name.rsplit('.').next().unwrap_or_default().to_string(),
        size: 100,
        width: None,
        height: None,
        duration_ms: None,
        captured_at: None,
        modified_at: Some(ino as i64),
        gps_lat: None,
        gps_lon: None,
        gps_alt: None,
        place_label: place.map(str::to_string),
        full_address: None,
        postal_code: None,
        camera_make: None,
        camera_model: None,
        lens_model: None,
        iso: None,
        f_number: None,
        exposure_time: None,
        focal_length: None,
        orientation: None,
        raw_metadata: None,
        extracted_at: None,
        updated_at: 0,
    };
    state.media_metadata_store.upsert(&metadata).unwrap();
    state
        .photo_store
        .upsert_asset(crate::stores::photo_store::PhotoAssetUpsert::from_media_metadata(&metadata))
        .unwrap();
    let text = state.photo_store.search_text_for_asset(ino as i64).unwrap().unwrap();
    state.photo_store.update_search_text(ino as i64, &text).unwrap();
}
