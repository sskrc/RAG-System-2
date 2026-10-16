use fs::common::config::Config;
use fs::stores::config_store::ConfigStore;
use fs::stores::metadata_store_sqlite::SqliteMetadataStore;
use fs::storage::Storage;
use fs::stores::db::Database;
use fs::vfs::{FuseDispatcher, VirtualFS};
use fuser::MountOption;
use std::collections::HashMap;
use std::fs as std_fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ConfigSource {
    Db,
    Env,
}

fn is_config_complete(config: &Config) -> bool {
    if config.mount_point.trim().is_empty() {
        return false;
    }
    if config.api_port.is_none() {
        return false;
    }
    if config.auth_enabled.unwrap_or(false) {
        let oidc_ok = config
            .oidc_issuer_url
            .as_ref()
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false)
            && config
                .oidc_client_id
                .as_ref()
                .map(|v| !v.trim().is_empty())
                .unwrap_or(false)
            && config
                .oidc_client_secret
                .as_ref()
                .map(|v| !v.trim().is_empty())
                .unwrap_or(false);
        if !oidc_ok {
            return false;
        }
    }
    let backends = match &config.backends {
        Some(v) if !v.is_empty() => v,
        _ => return false,
    };
    for backend in backends {
        match backend.backend_type.as_str() {
            "fs" => {
                if backend
                    .path
                    .as_ref()
                    .map(|v| v.trim().is_empty())
                    .unwrap_or(true)
                {
                    return false;
                }
            }
            "object" => {
                let has_db = backend
                    .db_connection
                    .as_ref()
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false);
                let has_pools = backend
                    .storage_pools
                    .as_ref()
                    .map(|v| !v.is_empty())
                    .unwrap_or(false);
                if !has_db || !has_pools {
                    return false;
                }
            }
            "gdrive" => {
                let has_client_id = backend
                    .google_client_id
                    .as_ref()
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false);
                let has_client_secret = backend
                    .google_client_secret
                    .as_ref()
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false);
                let has_refresh_token = backend
                    .google_refresh_token
                    .as_ref()
                    .map(|v| !v.trim().is_empty())
                    .unwrap_or(false);
                if !has_client_id || !has_client_secret || !has_refresh_token {
                    return false;
                }
            }
            _ => return false,
        }
    }
    true
}

fn root_mount_count(backends: &[fs::common::config::BackendConfig]) -> usize {
    backends
        .iter()
        .filter(|b| b.name.trim().trim_matches('/').is_empty())
        .count()
}

fn env_var_non_empty(name: &str) -> bool {
    std::env::var(name)
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false)
}

fn env_var_json_non_empty_array(name: &str) -> bool {
    let Ok(raw) = std::env::var(name) else {
        return false;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    serde_json::from_str::<Vec<serde_json::Value>>(trimmed)
        .map(|v| !v.is_empty())
        .unwrap_or(false)
}

fn auxiliary_metadata_db_path(config_db_path: &Path) -> PathBuf {
    config_db_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("runtime_metadata.db")
}

fn is_env_config_explicitly_complete() -> bool {
    let common_required = env_var_non_empty("FS_MOUNT_POINT") && env_var_non_empty("FS_API_PORT");
    if !common_required {
        return false;
    }

    env_var_json_non_empty_array("FS_BACKENDS") || env_var_non_empty("RAG_DATA_DIR")
}

/// The folders' visibility sets are kept right by each change to the tree;
/// this checks that they are, off the start's path, and rebuilds them when
/// they are not (a database written before, or around the store) (AR-16).
fn check_visibility_in_background(metadata: Arc<SqliteMetadataStore>) {
    let spawned = std::thread::Builder::new().name("visibility-check".into()).spawn(move || {
        match metadata.verify_visibility() {
            Ok(wrong) if wrong.is_empty() => {}
            Ok(wrong) => {
                tracing::warn!(folders = wrong.len(), "the visibility sets were out of step with the tree; rebuilding them");
                match metadata.rebuild_visibility() {
                    Ok(rewritten) => tracing::info!(rewritten, "visibility sets rebuilt"),
                    Err(error) => tracing::error!(%error, "could not rebuild the visibility sets"),
                }
            }
            Err(error) => tracing::error!(%error, "could not check the visibility sets"),
        }
    });
    if let Err(error) = spawned {
        tracing::error!(%error, "could not start the visibility check");
    }
}

fn main() {
    // Before anything is started: a child of the same user (an MCP server
    // run by hand, a tool) cannot read the backend's keys through /proc
    // (security-review-2026-10-07.md SC-60).
    let undumpable = fs::common::process::forbid_inspection();
    fs::common::logging::init();
    if let Err(error) = undumpable {
        tracing::error!(%error, "the backend could not make itself undumpable");
    }

    // 1. Initialize System Config Store (localized SQLite)
    let config_db_path = fs::stores::config_store::system_config_db_path();
    if let Some(parent) = config_db_path.parent() {
        if let Err(e) = std_fs::create_dir_all(parent) {
            tracing::error!(dir = ?parent, error = %e, "failed to create the system config DB directory");
            std::process::exit(1);
        }
    }
    let config_dir = config_db_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .to_path_buf();
    let config_store = Arc::new(
        ConfigStore::new(config_db_path.clone()).expect("Failed to initialize system config store"),
    );

    // 2. Load config from explicit env first, then DB, then safe fallback
    let env_config_complete = is_env_config_explicitly_complete();
    // An environment that cannot be read stops the start: the fallback was
    // an empty config, i.e. no-auth mode with every request an admin (PA-15).
    let fail = |e: Box<dyn std::error::Error>| -> ! {
        tracing::error!(error = %e, "failed to load the config from the environment; not starting");
        std::process::exit(1);
    };
    let (mut config, config_source) = if env_config_complete {
        let (explicit, defaults) = Config::load_from_env_split().unwrap_or_else(|e| fail(e));
        // The environment adds to the settings DB rather than replacing it:
        // whatever the admin saved in the UI and the environment does not
        // mention (model rows, api keys, endpoint table) survives a restart
        // (W-25). Of what it does say, only what the operator set wins;
        // setup's defaults fill what the DB lacks and nothing else (PA-16).
        match config_store.load().unwrap_or(None) {
            Some(stored) => {
                for key in Config::overridden_keys(&stored, &explicit) {
                    tracing::warn!(
                        setting = key,
                        "the environment overrides the value saved in the settings; the saved value is replaced"
                    );
                }
                (
                    Config::overlay(Config::overlay(defaults, stored), explicit),
                    ConfigSource::Env,
                )
            }
            None => (Config::overlay(defaults, explicit), ConfigSource::Env),
        }
    } else if let Some(cfg) = config_store.load().unwrap_or(None) {
        (cfg, ConfigSource::Db)
    } else {
        match Config::load_from_env() {
            Ok(cfg) => (cfg, ConfigSource::Env),
            Err(e) => fail(e),
        }
    };

    let mountpoint_arg = std::env::args().nth(1);
    let mut mountpoint = mountpoint_arg.or_else(|| {
        if !config.mount_point.is_empty() {
            Some(config.mount_point.clone())
        } else {
            None
        }
    });

    let strict_env_incomplete = config_source != ConfigSource::Db && !env_config_complete;
    let setup_required =
        mountpoint.is_none() || !is_config_complete(&config) || strict_env_incomplete;
    if setup_required {
        tracing::info!("configuration is incomplete; starting the first-time setup UI");

        // Start the temporary web server
        let rt = tokio::runtime::Runtime::new().unwrap();
        let ui_config = rt.block_on(async { fs::bootstrap::setup::start_setup_server(config_dir).await });

        if let Some(payload) = ui_config {
            tracing::info!("setup finished; applying the configuration and booting");

            // Enforce absolute paths for mount point
            if !payload.mount_point.starts_with('/') {
                tracing::error!("mount point must be an absolute path");
                std::process::exit(1);
            }

            config.mount_point = payload.mount_point.clone();
            config.default_language = Some(payload.default_language);
            config.instance_name = if payload.instance_name.trim().is_empty() {
                Some("RAG-System".to_string())
            } else {
                Some(payload.instance_name)
            };

            config.auth_enabled = Some(payload.auth_enabled);
            config.allow_sharing = Some(payload.allow_sharing);
            config.allow_publishing = Some(payload.allow_publishing);
            config.photo_explorer_enabled = Some(payload.photo_explorer_enabled);
            config.photo_face_detection_enabled = Some(payload.photo_face_detection_enabled);
            config.photo_derivative_generation_enabled =
                Some(payload.photo_derivative_generation_enabled);
            config.photo_heic_high_quality_enabled = Some(payload.photo_heic_high_quality_enabled);
            config.photo_similarity_detection_enabled =
                Some(payload.photo_similarity_detection_enabled);
            config.photo_semantic_search_enabled = Some(payload.photo_semantic_search_enabled);
            config.photo_video_analysis_enabled = Some(payload.photo_video_analysis_enabled);
            config.media_conversion_enabled = Some(payload.media_conversion_enabled);
            config.image_upscale_enabled = Some(payload.image_upscale_enabled);
            config.ai_chat_full_access_enabled = Some(payload.ai_chat_full_access_enabled);
            config.code_sandbox_enabled = Some(payload.code_sandbox_enabled);
            config.ai_chat_ytdlp_enabled = Some(payload.ai_chat_ytdlp_enabled);
            config.photo_preview_max_edge = Some(payload.photo_preview_max_edge);
            config.photo_preview_webp_quality = Some(payload.photo_preview_webp_quality);
            config.photo_preview_video_crf = Some(fs::common::config::clamp_photo_preview_video_crf(
                payload.photo_preview_video_crf,
            ));
            config.api_port = Some(payload.api_port);

            // OIDC Settings
            config.oidc_issuer_url = if payload.oidc_issuer_url.is_empty() {
                None
            } else {
                Some(payload.oidc_issuer_url)
            };
            config.oidc_client_id = if payload.oidc_client_id.is_empty() {
                None
            } else {
                Some(payload.oidc_client_id)
            };
            // The setup page never receives the configured secrets (they
            // would go out unauthenticated), so a blank field means "keep
            // what the environment already has".
            let env_defaults = Config::load_from_env().unwrap_or_default();
            config.oidc_client_secret = if payload.oidc_client_secret.is_empty() {
                config
                    .oidc_client_secret
                    .clone()
                    .filter(|value| !value.trim().is_empty())
                    .or(env_defaults.oidc_client_secret.clone())
            } else {
                Some(payload.oidc_client_secret)
            };
            config.oidc_redirect_url = if payload.oidc_redirect_url.is_empty() {
                None
            } else {
                Some(payload.oidc_redirect_url)
            };

            // AI Settings
            config.ai_processing_enabled = Some(payload.ai_processing_enabled);
            config.image_ai_processing_enabled = Some(payload.image_ai_processing_enabled);
            config.yomitoku_ocr_enabled = Some(payload.yomitoku_ocr_enabled);
            config.whisper_transcription_enabled = Some(payload.whisper_transcription_enabled);
            if let Some(level) = payload.audit_level.clone() {
                config.audit_level = Some(level);
            }
            config.ai_embedding_model = Some(payload.ai_embedding_model);
            config.ai_ocr_device = Some(payload.ai_ocr_device);
            config.ai_index_require_idle = Some(payload.ai_index_require_idle);
            config.ai_index_idle_grace_seconds = Some(payload.ai_index_idle_grace_seconds);
            config.ai_index_max_image_pixels = Some(payload.ai_index_max_image_pixels);
            config.ai_index_video_frame_interval_seconds =
                Some(payload.ai_index_video_frame_interval_seconds.max(1));

            // Backends
            if !payload.backends.is_empty() {
                if let Ok(mut backends) = serde_json::from_str::<Vec<fs::common::config::BackendConfig>>(
                    &payload.backends,
                ) {
                    let known = config
                        .backends
                        .clone()
                        .or(env_defaults.backends.clone())
                        .unwrap_or_default();
                    for backend in &mut backends {
                        let Some(previous) = known.iter().find(|b| b.name == backend.name) else {
                            continue;
                        };
                        let blank = |value: &Option<String>| {
                            value.as_deref().is_none_or(|v| v.trim().is_empty())
                        };
                        if blank(&backend.google_client_secret) {
                            backend.google_client_secret = previous.google_client_secret.clone();
                        }
                        if blank(&backend.google_refresh_token) {
                            backend.google_refresh_token = previous.google_refresh_token.clone();
                        }
                    }
                    if root_mount_count(&backends) > 1 {
                        tracing::error!("only one backend can be mounted at /");
                        std::process::exit(1);
                    }
                    config.backends = Some(backends);
                }
            }

            mountpoint = Some(payload.mount_point);
        } else {
            tracing::error!("setup failed or was aborted");
            std::process::exit(1);
        }
    }

    let mountpoint = mountpoint.unwrap();

    // Ensure mount point exists
    if let Err(e) = fs::storage::create_mount_point(Path::new(&mountpoint)) {
        match e.kind() {
            std::io::ErrorKind::PermissionDenied => {
                tracing::error!(
                    mountpoint,
                    "permission denied when creating the mount point; create it manually: \
                     sudo mkdir -p <mountpoint> && sudo chown $(whoami) <mountpoint>"
                );
            }
            _ => {
                tracing::error!(
                    mountpoint,
                    error = %e,
                    "failed to create or verify the mount point directory"
                );
            }
        }
    }

    if !std::path::Path::new(&mountpoint).exists() {
        tracing::error!(
            mountpoint,
            "fatal: the mount point does not exist and could not be created"
        );
        std::process::exit(1);
    }

    // Persist configuration to DB for next boot. Fatal: the API reads its
    // auth switch from this table on every request, and starting with the
    // table unsaved served whatever an empty one meant
    // (security-review-fixes-2026-10-06.md SR-47).
    if let Err(e) = config_store.save(&config) {
        tracing::error!(error = %e, "failed to persist the system configuration; not starting");
        std::process::exit(1);
    }

    // Seed the no-auth verdict before the mount comes up: the API middleware
    // refreshes it per request, but FUSE/SMB start serving first and the
    // single-user operator needs to be an admin there too (common::no_auth).
    fs::common::no_auth::set_auth_disabled(!config.auth_enabled.unwrap_or(false));

    // What the converters this process starts do not see: the FUSE mount, the
    // data directory and the storage (security-review-2026-10-10.md SD-15).
    // The admin screen sets it again when the configuration is saved.
    fs::common::converter_sandbox::hide_from_converters(&fs::common::config::Config {
        mount_point: mountpoint.clone(),
        ..config.clone()
    });
    // The same for the AI units, whose drop-ins hold what the setup knew: the
    // storage the admin added since is written in, and the units restarted
    // (SD-54).
    fs::common::ai_unit_storage::hide_storage_from_ai_units(&fs::common::config::Config {
        mount_point: mountpoint.clone(),
        ..config.clone()
    });

    let db_type = "sqlite".to_string();

    let mut db_paths = Vec::new();
    if let Some(backend_configs) = config.backends.as_ref() {
        for bc in backend_configs {
            if bc.backend_type != "object" {
                continue;
            }
            let db_conn_raw = bc
                .db_connection
                .clone()
                .unwrap_or_else(|| "metadata.db".to_string());
            if let Some(pools) = &bc.storage_pools {
                for pool in pools {
                    db_paths.push(PathBuf::from(&pool.path).join(&db_conn_raw));
                }
            }
        }
    }

    // Ensure parents exist for all object metadata DB paths
    for path in &db_paths {
        if let Some(parent) = path.parent() {
            std_fs::create_dir_all(parent).unwrap();
        }
    }

    // One `Database` per file: it owns PRAGMAs and the schema migration.
    // Several backends may point at the same file, and the runtime stores
    // (photo/media/task) share backend 0's file, so open each path once.
    let mut databases: HashMap<PathBuf, Arc<Database>> = HashMap::new();
    fn open_database(
        databases: &mut HashMap<PathBuf, Arc<Database>>,
        path: &Path,
    ) -> Arc<Database> {
        if let Some(db) = databases.get(path) {
            return db.clone();
        }
        let db = match Database::open(path, &fs::stores::db::METADATA) {
            Ok(db) => Arc::new(db),
            Err(e) => {
                tracing::error!(path = ?path, error = %e, "failed to open the metadata database");
                std::process::exit(1);
            }
        };
        databases.insert(path.to_path_buf(), db.clone());
        db
    }

    // The event bus: the stores announce on it too.
    let (event_tx, _) = tokio::sync::broadcast::channel(1024);

    // Initialize Backends
    let mut backend_list = Vec::new();
    let mut storage_opt = None;
    if let Some(backend_configs) = config.backends.as_ref() {
        for (i, bc) in backend_configs.iter().enumerate() {
            tracing::info!(
                index = i,
                backend_type = bc.backend_type,
                name = bc.name,
                "initializing backend"
            );
            match bc.backend_type.as_str() {
                "object" => {
                    let db_conn_raw = bc
                        .db_connection
                        .clone()
                        .unwrap_or_else(|| "metadata.db".to_string());

                    let pools = match &bc.storage_pools {
                        Some(pools) if !pools.is_empty() => pools.clone(),
                        _ => {
                            tracing::error!(name = bc.name, "object backend requires storage_pools");
                            std::process::exit(1);
                        }
                    };
                    let storage = Storage::new_with_pools(pools);

                    // Resolve DB path: if relative, put it in the first storage pool
                    let db_path = if PathBuf::from(&db_conn_raw).is_absolute() {
                        PathBuf::from(db_conn_raw)
                    } else {
                        let base = if let Some(pools) = &bc.storage_pools {
                            if !pools.is_empty() {
                                PathBuf::from(&pools[0].path)
                            } else {
                                PathBuf::from(".")
                            }
                        } else {
                            PathBuf::from(".")
                        };
                        base.join(db_conn_raw)
                    };

                    tracing::info!(db_path = ?db_path, "using metadata DB");
                    let db = open_database(&mut databases, &db_path);
                    let metadata = Arc::new(SqliteMetadataStore::new(db).unwrap());
                    metadata.announce_visibility_to(event_tx.clone());
                    check_visibility_in_background(metadata.clone());
                    // Before anything uses the pools: one whose disk is not
                    // mounted takes no writes, copies or benchmark (PA-98).
                    storage.adopt_pool_identities(metadata.as_ref());
                    storage.start_benchmarks();

                    if storage_opt.is_none() {
                        storage_opt = Some(storage.clone());
                    }

                    let backend = Arc::new(fs::storage::object_storage_backend::ObjectStorageBackend::new(
                        metadata, storage,
                    ));
                    backend_list.push((
                        bc.name.clone(),
                        backend as Arc<dyn fs::storage::backend::StorageBackend>,
                    ));
                }
                "fs" => {
                    let path = bc.path.clone().expect("FS backend requires 'path'");
                    // A mistyped ACL leaves the directory to admins, not open
                    // (security-review-fixes-2026-10-06.md SR-17).
                    let access = fs::storage::backend_access::BackendAccess::from_config(bc)
                        .unwrap_or_else(|error| {
                            tracing::error!(
                                name = bc.name,
                                %error,
                                "the fs backend's ACL is not valid; only admins can see it"
                            );
                            fs::storage::backend_access::BackendAccess::admin_only()
                        });
                    let backend = Arc::new(fs::storage::local_fs_backend::LocalFSBackend::new(
                        PathBuf::from(path),
                        access,
                    ));
                    backend_list.push((
                        bc.name.clone(),
                        backend as Arc<dyn fs::storage::backend::StorageBackend>,
                    ));
                }
                "gdrive" => {
                    use fs::storage::google_drive_backend::GoogleDriveBackend;
                    let backend = match GoogleDriveBackend::from_config(bc) {
                        Ok(backend) => Arc::new(backend),
                        // One unusable mount must not stop the file server,
                        // photos and FUSE with it; and it keeps its place, since
                        // the global inos of the backends after it depend on
                        // the position (PA-32).
                        Err(e) => {
                            tracing::error!(
                                name = bc.name,
                                error = %e,
                                "the Google Drive backend cannot start with these settings; it stays empty"
                            );
                            Arc::new(GoogleDriveBackend::unavailable(bc, e.to_string()))
                        }
                    };
                    backend_list.push((
                        bc.name.clone(),
                        backend as Arc<dyn fs::storage::backend::StorageBackend>,
                    ));
                }
                _ => {
                    tracing::error!(backend_type = bc.backend_type, "unsupported backend type");
                }
            }
        }
    } else {
        tracing::error!("FS_BACKENDS must define at least one backend");
        std::process::exit(1);
    }

    if backend_list.is_empty() {
        tracing::error!("FS_BACKENDS must contain at least one supported backend");
        std::process::exit(1);
    }

    let storage = storage_opt.unwrap_or_else(|| {
        tracing::warn!(
            "no object backend configured; object-storage-only API features will be unavailable"
        );
        Storage::empty()
    });

    let routing_store = Arc::new(fs::storage::routing_metadata_store::RoutingMetadataStore::new(
        backend_list,
    ));
    let metadata_store = routing_store.clone();

    // Before anything is served: inodes no name reaches (a file that was open
    // when its last name went, then a crash) take space forever otherwise
    // (PA-69, PA-78).
    {
        use fs::common::metadata::MetadataStore;
        match routing_store.remove_nameless_inodes() {
            Ok(0) => {}
            Ok(removed) => tracing::info!(removed, "removed inodes that no directory entry names"),
            Err(e) => tracing::warn!(error = %e, "failed to remove nameless inodes"),
        }
    }

    let runtime_metadata_db = db_paths
        .first()
        .cloned()
        .unwrap_or_else(|| auxiliary_metadata_db_path(&config_db_path));
    if let Some(parent) = runtime_metadata_db.parent() {
        if let Err(e) = std_fs::create_dir_all(parent) {
            tracing::error!(dir = ?parent, error = %e, "failed to create the runtime metadata DB directory");
            std::process::exit(1);
        }
    }

    let runtime_db = open_database(&mut databases, &runtime_metadata_db);

    let photo_store = Arc::new(
        fs::stores::photo_store::PhotoStore::new(runtime_db.clone())
            .expect("Failed to initialize photo metadata store"),
    );
    let media_metadata_store = Arc::new(
        fs::stores::media_metadata::MediaMetadataStore::new(runtime_db.clone())
            .expect("Failed to initialize shared media metadata store"),
    );
    let ai_chat_store = Arc::new(
        fs::stores::ai_chat_store::AiChatStore::new(runtime_db.clone())
            .expect("Failed to initialize AI chat store"),
    );
    let session_store = Arc::new(fs::stores::session_store::SessionStore::new(runtime_db.clone()));
    let share_uploads = Arc::new(fs::stores::share_uploads::ShareUploadStore::new(runtime_db.clone()));
    // A turn that was streaming when the process died is never going to
    // finish; mark those rows so the UI shows them as interrupted.
    match ai_chat_store.sweep_orphan_streaming() {
        Ok(0) => {}
        Ok(swept) => tracing::info!(swept, "AI chat: marked interrupted turns as stopped"),
        Err(error) => tracing::warn!(%error, "AI chat: sweeping interrupted turns failed"),
    }
    // Conversations written before the search index existed, or while a write
    // to it failed, become findable here.
    match ai_chat_store.backfill_search_index() {
        Ok(0) => {}
        Ok(indexed) => tracing::info!(indexed, "AI chat: indexed messages for search"),
        Err(error) => tracing::warn!(%error, "AI chat: indexing messages for search failed"),
    }

    // Admin privileges are now derived from OIDC role claims in auth callback.
    // Static FS_ADMIN_USERS / admin_uids are intentionally disabled.
    let admin_uids: std::collections::HashSet<u32> = std::collections::HashSet::new();
    // OIDC-derived admin uids, shared between the API server (which populates it
    // from session claims) and the FUSE layer, so SMB/FUSE access gets the same
    // admin bypass as the Web API.
    let admins = Arc::new(fs::common::admin::AdminResolver::new(Arc::new(
        fs::common::admin_grants::OidcAdminGrants::default(),
    )));

    // FUSE audit level (FS_AUDIT_LEVEL / audit_level): write (default), all, off.
    // Read-side auditing means one row per lookup/read, so it is opt-in. The
    // handle is shared with the config API, which switches it live.
    let audit_level = Arc::new(fs::common::audit::AuditLevelHandle::new(
        config
            .audit_level
            .as_deref()
            .map(fs::common::audit::AuditLevel::parse)
            .unwrap_or_default(),
    ));
    tracing::info!(level = audit_level.get().as_str(), "FUSE audit level");

    // Initialize the durable TaskQueue (SQLite; survives crashes/reboots)
    let task_queue_store = Arc::new(
        fs::stores::task_queue_store::TaskQueueStore::new(runtime_db.clone())
            .expect("Failed to initialize task queue store"),
    );
    let task_queue = Arc::new(fs::workers::task_queue::TaskQueue::new(
        task_queue_store,
        Arc::new(fs::workers::rag_index_state::RagIndexOutcomes::new(
            metadata_store.clone(),
        )),
    ));

    // The one way the tree and file contents change, for the API and the
    // jobs that write files (architecture-review-2026-10-16.md 段 S).
    let files = Arc::new(fs::fsops::FileOps::new(metadata_store.clone(), storage.clone(), event_tx.clone(), admins.clone()));
    let conversion_manager = Arc::new(fs::workers::ffmpeg_worker::ConversionManager::new(
        metadata_store.clone(),
        files.clone(),
    ));
    let image_upscale_manager = Arc::new(fs::workers::image_upscale_worker::ImageUpscaleManager::new(
        metadata_store.clone(),
        files.clone(),
    ));

    // Start Core API Server in a background thread
    let api_metadata = metadata_store.clone();
    let api_config_store = config_store.clone();
    let api_storage = storage.clone();
    let api_media_metadata_store = media_metadata_store.clone();
    let api_photo_store = photo_store.clone();
    let api_ai_chat_store = ai_chat_store.clone();
    let api_session_store = session_store.clone();
    let api_share_uploads = share_uploads.clone();
    let api_task_queue = task_queue.clone();
    let api_admin_uids = admin_uids.clone();
    let api_admins = admins.clone();
    let api_files = files.clone();
    let api_db_type = db_type.clone();
    let api_mount_point = mountpoint.clone();
    let api_audit_level = audit_level.clone();
    let api_conversion_manager = conversion_manager.clone();
    let api_image_upscale_manager = image_upscale_manager.clone();
    let api_event_tx = event_tx.clone();
    let api_photo_event_metadata = metadata_store.clone();
    let api_photo_event_storage = storage.clone();
    let api_photo_event_media_metadata_store = media_metadata_store.clone();
    let api_photo_event_config_store = config_store.clone();
    let api_photo_event_store = photo_store.clone();
    let api_photo_event_task_queue = task_queue.clone();
    let api_photo_event_rx = event_tx.subscribe();
    let api_photo_event_tx = event_tx.clone();
    let api_media_event_metadata = metadata_store.clone();
    let api_media_event_storage = storage.clone();
    let api_media_event_store = media_metadata_store.clone();
    let api_media_event_rx = event_tx.subscribe();
    let api_photo_preview_metadata = metadata_store.clone();
    let api_photo_preview_config_store = config_store.clone();
    let api_photo_preview_store = photo_store.clone();
    let api_photo_preview_storage = storage.clone();
    let api_photo_preview_event_tx = event_tx.clone();
    let api_photo_preview_rx = event_tx.subscribe();
    let api_photo_index_config_store = config_store.clone();
    let api_photo_index_store = photo_store.clone();
    let api_photo_index_storage = storage.clone();
    let api_photo_index_task_queue = task_queue.clone();
    let api_photo_index_event_tx = event_tx.clone();
    let api_thumbnail_metadata = metadata_store.clone();
    let api_thumbnail_storage = storage.clone();
    let api_thumbnail_rx = event_tx.subscribe();
    let api_thumbnail_tx = event_tx.clone();
    let api_thumbnail_reconcile_metadata = metadata_store.clone();
    let api_thumbnail_reconcile_storage = storage.clone();
    let api_thumbnail_reconcile_tx = event_tx.clone();
    let api_rag_event_metadata = metadata_store.clone();
    let api_rag_event_task_queue = task_queue.clone();
    let api_rag_event_rx = event_tx.subscribe();
    let api_rag_event_config_store = config_store.clone();
    let api_rag_reconcile_metadata = metadata_store.clone();
    let api_rag_reconcile_task_queue = task_queue.clone();
    let api_sweep_storage = storage.clone();
    let api_mirror_metadata = metadata_store.clone();
    let api_mirror_storage = storage.clone();
    let fuse_benchmark_storage = storage.clone();
    let api_mirror_rx = event_tx.subscribe();

    std::thread::spawn(move || {
        // The API server and every worker run on this thread's runtime. If it
        // ends — the port is taken, the bind address is wrong, a panic — the
        // process used to live on as a bare FUSE mount, which systemd's
        // Restart=always never notices. Exit so it restarts us (PA-253); the
        // unit's ExecStartPre clears the mount this leaves behind.
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let rt = tokio::runtime::Runtime::new().unwrap();
            let served = rt.block_on(async {
                api_conversion_manager.spawn_background_tasks();
                api_image_upscale_manager.spawn_background_tasks();
                // A restart takes every running ffmpeg with it, leaving its
                // half-written temp file behind. Nothing would ever rename or
                // remove those, so clear them before the workers start writing new
                // ones (media-job-queue-2026-09-16.md).
                fs::api::photos::sweep_stale_derivative_temp_files(&api_sweep_storage).await;
                // Likewise the converters' workspaces a restart left
                // (security-review-2026-10-06.md SR-44). Their removal runs
                // processes, so off the runtime's threads; the converters'
                // cgroup is split off first, so those run in it too
                // (security-review-2026-10-07.md SC-17).
                let _ = tokio::task::spawn_blocking(|| {
                    fs::common::converter::prepare_cgroup();
                    fs::common::converter::sweep_workspaces();
                })
                .await;
                // run_code's containers and workspaces a restart left, then
                // the ones a failed removal leaves, every ten minutes
                // (security-review-2026-10-07.md SC-49).
                fs::common::code_sandbox::sweep_containers(&std::env::temp_dir(), true).await;
                tokio::spawn(async {
                    let mut every = tokio::time::interval(std::time::Duration::from_secs(600));
                    every.tick().await;
                    loop {
                        every.tick().await;
                        fs::common::code_sandbox::sweep_containers(&std::env::temp_dir(), false).await;
                    }
                });
                // Initialise the media-job gate here rather than on first use, so
                // its slot count and priority order are in the startup log.
                let _ = fs::workers::media_jobs::gate();
                // The photo search index worker runs inside the API server
                // (it needs the HTTP client), but the media worker also asks
                // it to rebuild a document when it drops stale captions.
                let (photo_search_index_tx, photo_search_index_rx) = tokio::sync::mpsc::channel(
                    fs::workers::photo_search_index_worker::PHOTO_SEARCH_INDEX_QUEUE_CAPACITY,
                );
                tokio::spawn(
                    fs::workers::media_metadata_event_worker::start_media_metadata_event_worker(
                        api_media_event_metadata,
                        api_media_event_storage,
                        api_media_event_store,
                        api_media_event_rx,
                        photo_search_index_tx.clone(),
                    ),
                );
                tokio::spawn(fs::workers::photo_event_worker::start_photo_event_worker(
                    api_photo_event_metadata,
                    api_photo_event_storage,
                    api_photo_event_media_metadata_store,
                    api_photo_event_config_store,
                    api_photo_event_store,
                    api_photo_event_task_queue,
                    api_photo_event_rx,
                    api_photo_event_tx,
                ));
                // The one place similar-photo groups are made: the photo
                // index worker hands each analyzed asset to it, and its own
                // upkeep fills the rest; both stop while the switch is off
                // (AR-73).
                let (photo_similarity_tx, photo_similarity_rx) = tokio::sync::mpsc::channel(
                    fs::workers::photo_similarity_worker::PHOTO_SIMILARITY_QUEUE_CAPACITY,
                );
                tokio::spawn(fs::workers::photo_similarity_worker::start_photo_similarity_worker(
                    api_photo_index_store.clone(),
                    api_photo_index_config_store.clone(),
                    photo_similarity_rx,
                    api_photo_index_event_tx.clone(),
                ));
                tokio::spawn(fs::workers::photo_index_worker::start_photo_index_worker(
                    api_photo_index_task_queue,
                    api_photo_index_config_store,
                    api_photo_index_store,
                    api_photo_index_storage,
                    api_conversion_manager.clone(),
                    api_photo_index_event_tx,
                    photo_similarity_tx,
                ));
                tokio::spawn(fs::workers::photo_preview_worker::start_photo_preview_worker(
                    api_photo_preview_metadata,
                    api_photo_preview_config_store,
                    api_photo_preview_store,
                    api_photo_preview_storage,
                    api_photo_preview_event_tx,
                    api_photo_preview_rx,
                ));
                tokio::spawn(fs::workers::thumbnail_worker::start_thumbnail_worker(
                    api_thumbnail_metadata,
                    api_thumbnail_storage,
                    api_thumbnail_tx,
                    api_thumbnail_rx,
                ));
                // Thumbnails are generated by the pipeline only, so the files the
                // lossy event bus dropped need a catch-up pass — the endpoint no
                // longer covers for them.
                tokio::spawn(
                    fs::workers::thumbnail_worker::start_thumbnail_reconcile_worker(
                        api_thumbnail_reconcile_metadata,
                        api_thumbnail_reconcile_storage,
                        api_thumbnail_reconcile_tx,
                    ),
                );
                tokio::spawn(fs::workers::rag_event_worker::start_rag_event_worker(
                    api_rag_event_metadata,
                    api_rag_event_task_queue,
                    api_rag_event_rx,
                    api_rag_event_config_store.clone(),
                ));
                // The event bus is lossy, so nothing guarantees every file was
                // seen; this queues the ones that were missed.
                tokio::spawn(
                    fs::workers::rag_reconcile_worker::start_rag_reconcile_worker(
                        api_rag_reconcile_metadata,
                        api_rag_reconcile_task_queue,
                        api_rag_event_config_store,
                    ),
                );
                // FUSE / SMB writes reach one pool of a mirror group; this copies
                // them to the rest.
                fs::workers::rebuild_worker::start_rebuild_worker(
                    api_mirror_metadata,
                    api_mirror_storage,
                    api_mirror_rx,
                );
                fs::api::start_api_server(fs::api::ServerDeps {
                    port: config.api_port.unwrap_or(3000),
                    metadata: api_metadata,
                    config_store: api_config_store,
                    storage: api_storage,
                    media_metadata_store: api_media_metadata_store,
                    photo_store: api_photo_store,
                    ai_chat_store: api_ai_chat_store,
                    session_store: api_session_store,
                    share_uploads: api_share_uploads,
                    task_queue: api_task_queue,
                    admin_uids: api_admin_uids,
                    admins: api_admins,
                    files: api_files,
                    db_type: api_db_type,
                    mount_point: api_mount_point,
                    conversion_manager: api_conversion_manager,
                    image_upscale_manager: api_image_upscale_manager,
                    event_tx: api_event_tx,
                    audit_level: api_audit_level,
                    photo_search_index_tx,
                    photo_search_index_rx,
                })
                .await
                .map_err(|e| e.to_string())
            });
            // Dropping the runtime would wait for blocking tasks still running.
            rt.shutdown_background();
            served
        }));
        match outcome {
            Ok(Ok(())) => tracing::error!("API server stopped; exiting so systemd restarts the service"),
            Ok(Err(e)) => tracing::error!(error = %e, "API server failed; exiting so systemd restarts the service"),
            Err(_) => tracing::error!("API server thread panicked; exiting so systemd restarts the service"),
        }
        std::process::exit(1);
    });

    let fs = VirtualFS::new(
        routing_store,
        admins,
        event_tx,
        audit_level,
    );

    // The dashboard's "FUSE system performance": measured once the mount is
    // up. Nothing ran it, so the panel stayed empty (PA-323).
    {
        let mountpoint = mountpoint.clone();
        std::thread::spawn(move || {
            if fs::storage::wait_for_fuse_mount(&mountpoint, std::time::Duration::from_secs(60)) {
                fuse_benchmark_storage.benchmark_fuse_mount(&mountpoint);
            } else {
                tracing::warn!(mountpoint, "FUSE mount not seen within 60 s; not benchmarking it");
            }
        });
    }

    tracing::info!(mountpoint, "mounting filesystem");
    fuser::mount2(
        FuseDispatcher::new(fs),
        mountpoint,
        // No DefaultPermissions: the kernel would enforce the raw 9-bit modes
        // from getattr, which denies ACL-granted access (e.g. a non-owner with
        // ACL Write on a 0644 file). Permissions are enforced exclusively in
        // the FUSE callbacks (lookup/open/access/create/...) via check_acl /
        // is_visible — the same logic the Web API uses.
        &[
            MountOption::FSName("virtualfs".into()),
            MountOption::AllowOther,
        ],
    )
    .unwrap();
}
