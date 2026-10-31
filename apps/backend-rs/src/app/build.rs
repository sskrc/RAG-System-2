//! The process's handles, made once from the configuration: the stores over
//! the one metadata database, the pools, the files (`FileOps`), the queues,
//! the HTTP clients, and the API's state over them.

use crate::api::ApiState;
use crate::common::settings::Settings;
use crate::services::context::{AppContext, SharedReceiver};
use crate::services::photo_search_jobs::PhotoSearchIndexJob;
use crate::storage::tree::TreeStore;
use crate::storage::Storage;
use crate::stores::settings_store::SettingsStore;
use crate::stores::db::Database;
use crate::workers::photo_similarity_worker::PhotoSimilarityJob;
use std::sync::Arc;
use tokio::sync::mpsc;

/// What the process runs on.
pub struct Built {
    pub app: Arc<AppContext>,
    pub api: Arc<ApiState>,
    /// The queues whose receiving ends belong to one worker each.
    pub queues: Queues,
    pub port: u16,
}

/// The queues of the photo search index and of the similar-photo groups:
/// their senders are in the handles and the photo index worker, their
/// receivers here, held for the supervised workers that read them.
pub struct Queues {
    pub photo_search_index: SharedReceiver<PhotoSearchIndexJob>,
    pub similarity_tx: mpsc::Sender<PhotoSimilarityJob>,
    pub similarity: SharedReceiver<PhotoSimilarityJob>,
}

fn shared<T>(rx: mpsc::Receiver<T>) -> SharedReceiver<T> {
    Arc::new(tokio::sync::Mutex::new(rx))
}

/// Build the process from `settings` (saved, complete) with the mount at
/// `mountpoint`. An error is a reason not to start.
pub fn build(settings: &Settings, settings_store: Arc<SettingsStore>, mountpoint: &str) -> Result<Built, String> {
    // The native store: the one object backend's pools, and the metadata
    // database every store shares. The host folders (fs) and the Google
    // Drive folders (gdrive) are mounts of the same tree, attached below
    // once FileOps is there (architecture-review-2026-10-16.md 段 S13・S14).
    let backend_configs = settings.backends.clone();
    let mut natives = backend_configs.iter().filter(|bc| bc.backend_type == crate::common::config::BackendType::Object);
    let native_config = natives.next().ok_or("FS_BACKENDS must define the native (object) store")?;
    if natives.next().is_some() {
        return Err("only one object backend is supported: the native store; its pools and groups place the files".into());
    }
    let pools = match &native_config.storage_pools {
        Some(pools) if !pools.is_empty() => pools.clone(),
        _ => return Err("the object backend requires storage_pools".into()),
    };
    let storage = Storage::new_with_pools(pools);
    let metadata_db = crate::common::data_dir::metadata_db_path();
    if let Some(parent) = metadata_db.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create the metadata DB directory {parent:?}: {e}"))?;
    }
    tracing::info!(db_path = ?metadata_db, "using metadata DB");
    let db = Arc::new(
        Database::open(&metadata_db, &crate::stores::db::METADATA)
            .map_err(|e| format!("failed to open the metadata database {metadata_db:?}: {e}"))?,
    );
    let store_error = |what: &str, e: &dyn std::fmt::Display| format!("failed to initialize the {what}: {e}");

    // The event bus. FileOps tells the tree's changes on it, and has the
    // tree tell its news of readers through it too.
    let (event_tx, _) = tokio::sync::broadcast::channel(1024);

    let metadata = Arc::new(TreeStore::new(db.clone()).map_err(|e| store_error("tree", &e))?);
    let system = Arc::new(
        crate::stores::system_store::SystemStore::new(db.clone()).map_err(|e| store_error("system store", &e))?,
    );
    // Before anything uses the pools: one whose disk is not mounted takes no
    // writes, copies or benchmark (PA-98).
    storage.adopt_pool_identities(system.as_ref());
    storage.start_benchmarks();
    let native = Arc::new(crate::storage::native::Native::new(metadata.clone(), storage.clone()));
    // Where each inode's content is: the native store, or a mount's source.
    let sources = Arc::new(crate::storage::sources::Sources::new(native));

    let photo_store = Arc::new(
        crate::stores::photo_store::PhotoStore::new(db.clone()).map_err(|e| store_error("photo store", &e))?,
    );
    let media_metadata_store = Arc::new(
        crate::stores::media_metadata::MediaMetadataStore::new(db.clone())
            .map_err(|e| store_error("media metadata store", &e))?,
    );
    let ai_chat_store = Arc::new(
        crate::stores::ai_chat_store::AiChatStore::new(db.clone()).map_err(|e| store_error("chat store", &e))?,
    );
    let session_store = Arc::new(crate::stores::session_store::SessionStore::new(db.clone()));
    let share_uploads = Arc::new(crate::stores::share_uploads::ShareUploadStore::new(db.clone()));

    // Admins come from the OIDC role claims of the sessions (and, without
    // authentication, the operator): the API and the mount ask the same.
    let admins = Arc::new(crate::common::admin::AdminResolver::from_env());
    // Off or on as the configuration says, before the mount serves anyone;
    // the save of the settings sets it from then on.
    admins.auth().set_disabled(!settings.auth_enabled);

    // FUSE audit level (FS_AUDIT_LEVEL / audit_level): write (default), all,
    // off. Read-side auditing means one row per lookup/read, so it is
    // opt-in. The handle is shared with the config API, which switches it
    // live.
    let audit_level = Arc::new(crate::common::audit::AuditLevelHandle::new(settings.audit_level));
    tracing::info!(level = audit_level.get().as_str(), "FUSE audit level");

    // The durable task queue (SQLite; survives crashes and reboots).
    let task_queue = Arc::new(crate::services::task_queue::TaskQueue::new(
        Arc::new(
            crate::stores::task_queue_store::TaskQueueStore::new(db.clone())
                .map_err(|e| store_error("task queue", &e))?,
        ),
        Arc::new(crate::workers::rag_index_state::RagIndexOutcomes::new(system.clone(), crate::fsops::ops_log::OpsLog::new(system.clone(), metadata.clone()))),
    ));

    // The one way the tree and file contents change (段 S).
    let files = Arc::new(crate::fsops::FileOps::new(
        sources,
        system.clone(),
        event_tx.clone(),
        admins.clone(),
        audit_level.clone(),
    ));
    files.attach_configured(&backend_configs);
    // What an external mount's source took away and was not found again
    // before the stop waits again (段 S13f).
    let waiting = files.adopt_waiting();
    if waiting > 0 {
        tracing::info!(waiting, "entries of the mounts wait again to be found under another name");
    }
    // The group of this machine's GPU follows the endpoint table's edits:
    // the upscaler and the NVENC conversions borrow it.
    crate::common::arbiter::arbiter().read_local_group_from({
        let settings_store = settings_store.clone();
        move || crate::common::arbiter::local_group(&settings_store.current().ai_endpoints)
    });
    let user_jobs = Arc::new(crate::services::user_jobs::UserJobManager::new(files.clone(), settings_store.clone()));

    // The AI client carries no credential: a request to an AI service takes
    // its row's key (ai-backend-api-keys-2026-10-28.md), and the full internal
    // token is the backend client's alone.
    let clients = crate::common::http::Clients::from_env()?;
    // The arbiter's table of loaded models unloads through the endpoint table
    // as it is now.
    crate::common::arbiter::arbiter().set_evictor(crate::common::gpu_group::EndpointEvictor::new(
        crate::common::llm::LlmHttp::of(&clients),
        {
            let settings_store = settings_store.clone();
            move || settings_store.current().ai_endpoints.clone()
        },
    ));

    let (photo_search_index_tx, photo_search_index_rx) =
        mpsc::channel(crate::services::photo_search_jobs::PHOTO_SEARCH_INDEX_QUEUE_CAPACITY);
    // The one place similar-photo groups are made: the photo index worker
    // hands each analyzed asset to it, and its own upkeep fills the rest
    // (AR-73).
    let (similarity_tx, similarity_rx) =
        mpsc::channel(crate::workers::photo_similarity_worker::PHOTO_SIMILARITY_QUEUE_CAPACITY);

    let qdrant = crate::common::qdrant::Qdrant::from_env(clients.support.clone());
    let app = Arc::new(AppContext {
        metadata,
        system,
        files,
        settings: settings_store,
        storage,
        media_metadata_store,
        photo_store,
        ai_chat_store,
        session_store,
        directory: Arc::new(crate::common::directory_accounts::Directory::new(&admins)),
        share_uploads,
        admins,
        mount_point: mountpoint.to_string(),
        clients,
        event_tx,
        audit_level,
        photo_search_index_tx,
        task_queue,
        user_jobs,
        session_news: Default::default(),
        derivative_runs: Default::default(),
        clip_queries: Default::default(),
        catch_ups: Default::default(),
        llm_models: Default::default(),
        llm_slots: Default::default(),
        row_choice: Default::default(),
        speech: Default::default(),
        subtitle_translations: Default::default(),
        qdrant,
        liveness: Default::default(),
    });
    let api = Arc::new(ApiState::new(app.clone()));
    Ok(Built {
        app,
        api,
        queues: Queues {
            photo_search_index: shared(photo_search_index_rx),
            similarity_tx,
            similarity: shared(similarity_rx),
        },
        port: settings.api_port,
    })
}
