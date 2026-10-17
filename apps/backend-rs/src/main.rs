use fs::common::config::Config;
use fs::stores::config_store::ConfigStore;
use fs::vfs::FuseDispatcher;
use fuser::MountOption;
use std::fs as std_fs;
use std::path::Path;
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
                let has_pools = backend
                    .storage_pools
                    .as_ref()
                    .map(|v| !v.is_empty())
                    .unwrap_or(false);
                if !has_pools {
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

fn is_env_config_explicitly_complete() -> bool {
    let common_required = env_var_non_empty("FS_MOUNT_POINT") && env_var_non_empty("FS_API_PORT");
    if !common_required {
        return false;
    }

    env_var_json_non_empty_array("FS_BACKENDS") || env_var_non_empty("RAG_DATA_DIR")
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
    let config_db_path = fs::common::data_dir::system_config_db_path();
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
                    if fs::common::config::BackendConfig::root_mounts(&backends) > 1 {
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

    let fs = match fs::app::start(&config, config_store, &mountpoint) {
        Ok(fs) => fs,
        Err(error) => {
            tracing::error!(%error, "not starting");
            std::process::exit(1);
        }
    };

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
