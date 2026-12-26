//! Test-only scaffolding shared by the API tests.
//!
//! `test_state` builds a *real* `ApiState` over a temporary SQLite database:
//! the tree walks under test read `metadata`, `photo_store` and `admins`
//! directly, so a stub would not exercise the traversal they are about.

use super::ApiState;
use crate::common::inode::{Acl, FileKind, Inode};
use crate::storage::tree::TreeStore;
use crate::storage::Storage;
use axum_extra::extract::cookie::Key;
use std::sync::Arc;
use std::time::SystemTime;

/// A minimal but *real* `ApiState`: the share code reads `metadata`,
/// `photo_store` and `admins` directly, so a stub would not exercise
/// the traversal we care about here.
pub(crate) fn test_state() -> Arc<ApiState> {
    let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
    let metadata: Arc<TreeStore> =
        Arc::new(crate::storage::tree::TreeStore::new(db.clone()).unwrap());
    state_over(db, metadata)
}

/// `test_state`, plus its tree for the background workers.
pub(crate) fn test_state_for_workers() -> (Arc<ApiState>, Arc<TreeStore>) {
    let state = test_state();
    let tree = state.metadata.clone();
    (state, tree)
}

/// `test_state` whose native store writes blobs to a real pool in a temp
/// directory, for tests that import or replace file contents. Returns the
/// pool directory (a blob is `<pool>/<file_uuid>`).
/// The chat's handles over a test state of its own.
pub(crate) fn test_chat() -> crate::ai_chat::ServerChat {
    test_state().chat_context()
}

/// [`test_chat`] over [`test_state_with_pool`].
pub(crate) fn test_chat_with_pool() -> (crate::ai_chat::ServerChat, std::path::PathBuf) {
    let (state, pool) = test_state_with_pool();
    (state.chat_context(), pool)
}

pub(crate) fn test_state_with_pool() -> (Arc<ApiState>, std::path::PathBuf) {
    let pool = crate::common::scratch::test_root().join(format!("rag-test-pool-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&pool).unwrap();
    let storage = Storage::new_with_pools(vec![crate::common::config::StoragePool {
        path: pool.to_string_lossy().into_owned(),
        group: "default".to_string(),
    }]);
    let db = Arc::new(crate::stores::db::Database::open_temp().unwrap());
    let metadata = Arc::new(crate::storage::tree::TreeStore::new(db.clone()).unwrap());
    (state_over_with_storage(db, metadata, storage), pool)
}

pub(crate) fn state_over(db: Arc<crate::stores::db::Database>, metadata: Arc<TreeStore>) -> Arc<ApiState> {
    state_over_with_storage(db, metadata, Storage::empty())
}

fn state_over_with_storage(
    db: Arc<crate::stores::db::Database>,
    metadata: Arc<TreeStore>,
    storage: Storage,
) -> Arc<ApiState> {
    let (event_tx, _rx) = tokio::sync::broadcast::channel(16);
    let (photo_search_index_tx, _psx) = tokio::sync::mpsc::channel(16);
    // Beside the test database, so it goes when the database is dropped.
    let config_dir = db.path().parent().expect("a temp database has a directory").to_path_buf();

    let admins = Arc::new(crate::common::admin::AdminResolver::from_env());
    let native = Arc::new(crate::storage::native::Native::new(metadata.clone(), storage.clone()));
    let sources = Arc::new(crate::storage::sources::Sources::new(native));
    let system = Arc::new(crate::stores::system_store::SystemStore::new(db.clone()).unwrap());
    let files = Arc::new(crate::fsops::FileOps::new(
        sources,
        system.clone(),
        event_tx.clone(),
        admins.clone(),
        Arc::new(crate::common::audit::AuditLevelHandle::new(crate::common::audit::AuditLevel::Write)),
    ));
    let task_queue = Arc::new(crate::services::task_queue::TaskQueue::new(
        Arc::new(crate::stores::task_queue_store::TaskQueueStore::new(db.clone()).unwrap()),
        Arc::new(crate::workers::rag_index_state::RagIndexOutcomes::new(system.clone(), crate::fsops::ops_log::OpsLog::new(system.clone(), metadata.clone()))),
    ));
    let settings = Arc::new(
        crate::stores::settings_store::SettingsStore::new(config_dir.join("config.db"), Default::default()).unwrap(),
    );
    let clients = crate::common::http::Clients::new(None).unwrap();
    let user_news = crate::common::user_news::UserNews::default();
    let user_jobs = Arc::new(crate::services::user_jobs::UserJobManager::new(files.clone(), settings.clone()).with_news(user_news.clone()));
    let app = Arc::new(crate::services::context::AppContext {
        metadata,
        system,
        files,
        settings,
        storage,
        media_metadata_store: Arc::new(
            crate::stores::media_metadata::MediaMetadataStore::new(db.clone()).unwrap(),
        ),
        photo_store: Arc::new(crate::stores::photo_store::PhotoStore::new(db.clone()).unwrap().with_news(user_news.clone())),
        ai_chat_store: Arc::new(
            crate::stores::ai_chat_store::AiChatStore::new(db.clone()).unwrap().with_news(user_news.clone()),
        ),
        session_store: Arc::new(crate::stores::session_store::SessionStore::new(db.clone())),
        directory: crate::common::directory_accounts::ScriptedDirectory::everyone().directory(),
        share_uploads: Arc::new(crate::stores::share_uploads::ShareUploadStore::new(db.clone())),
        admins,
        // Not the machine's own mount: a test that asks whether the mount
        // is up (the benchmark) must not find the dev's `/mnt/rag`.
        mount_point: "/nonexistent/rag-test-mount".to_string(),
        clients: clients.clone(),
        event_tx,
        user_news,
        audit_level: Arc::new(crate::common::audit::AuditLevelHandle::new(crate::common::audit::AuditLevel::Off)),
        photo_search_index_tx,
        task_queue,
        user_jobs,
        session_news: Default::default(),
        derivative_runs: Default::default(),
        clip_queries: Default::default(),
        catch_ups: Default::default(),
        speech: Default::default(),
        subtitle_translations: Default::default(),
        browsers: Default::default(),
        liveness: Default::default(),
        sharing: Default::default(),
        // Nothing listens there: a test never reads the dev's vector store.
        qdrant: crate::common::qdrant::Qdrant::new(
            clients.support.clone(),
            crate::common::qdrant::QdrantConfig {
                url: "http://127.0.0.1:9".to_string(),
                api_key: None,
                rag_collection: "rag_test".to_string(),
                photo_collection: "photo_test".to_string(),
            },
        ),
    });
    Arc::new(ApiState::with_keys(
        app,
        crate::api::ApiKeys {
            cookie_key: Key::generate(),
            internal_token: None,
            wopi_token_secret: "test-secret".to_string(),
        },
    ))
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
            .files.sources().native()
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
        file_uuid: format!("uuid-{id}"),
        size: 0,
        content_version: 0,
        mount_id: crate::common::inode::NATIVE_MOUNT,
        atime: SystemTime::now(),
        mtime: SystemTime::now(),
        ctime: SystemTime::now(),
        crtime: SystemTime::now(),
        nlink: 1,
        xattrs: Default::default(),
        symlink_target: None,
    }
}

/// Seed one photo asset the way ingest leaves it — inode under the root,
/// media metadata, the photo row — and build its lexical document.
pub(crate) fn seed_photo_asset(
    state: &crate::services::context::AppContext,
    ino: u64,
    name: &str,
    media_type: &str,
    place: Option<&str>,
) {
    let mut inode = make_inode(ino, 1, name, FileKind::File, 1000);
    inode.size = 100;
    state.metadata.save_inode(Arc::new(inode)).unwrap();
    state.metadata.link_child(1, name, ino).unwrap();
    seed_photo_row(state, ino, name, media_type, place);
}

/// The media metadata and the photo row of a file `ino` that is already in the tree.
pub(crate) fn seed_photo_row(
    state: &crate::services::context::AppContext,
    ino: u64,
    name: &str,
    media_type: &str,
    place: Option<&str>,
) {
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
        source_version: 0,
    };
    state.media_metadata_store.upsert(&metadata).unwrap();
    state
        .photo_store
        .upsert_asset(crate::stores::photo_store::PhotoAssetUpsert::from_media_metadata(&metadata))
        .unwrap();
    let text = state.photo_store.search_text_for_asset(ino as i64).unwrap().unwrap();
    state.photo_store.update_search_text(ino as i64, &text).unwrap();
}

/// The shared handles of `state`, to change one in a test (the state is
/// the test's alone: no clone of it is held).
pub(crate) fn app_mut(state: &mut Arc<ApiState>) -> &mut crate::services::context::AppContext {
    let api = Arc::get_mut(state).expect("the test holds the only state");
    Arc::get_mut(&mut api.app).expect("the test holds the only context")
}

/// `state` with its directory swapped for `directory`.
pub(crate) fn set_directory(state: &mut Arc<ApiState>, directory: Arc<crate::common::directory_accounts::Directory>) {
    app_mut(state).directory = directory;
}
