use crate::api::error::AppError;
use crate::common::env::env_optional_string;
use crate::storage::tree::TreeStore;
use crate::storage::Storage;
use axum::extract::DefaultBodyLimit;
use axum::{
    extract::State,
    response::IntoResponse,
    routing::{any, delete, get, post, put},
    Router,
};
use axum_extra::extract::cookie::{Key, PrivateCookieJar};
use base64::Engine;
use rand::RngCore;
use std::sync::Arc;
use tokio::net::TcpListener;

pub mod ai;
pub mod ai_chat;
pub mod auth;
pub mod branding;
pub mod collabora;
pub mod config;
pub mod convert;
pub mod db;
pub mod download;
pub mod editor_collab;
pub mod error;
pub mod file_access;
pub mod files;
pub mod google_oauth;
pub mod link_gate;
pub mod logs;
pub mod media_jobs;
pub mod media_meta;
pub mod middleware;
pub mod pages;
pub mod photos;
pub mod principal;
pub mod serve;
pub mod service_health;
pub mod shares;
pub mod smb;
pub mod system;
#[cfg(test)]
pub(crate) mod test_support;
pub mod tasks;
pub mod upload;
pub mod util;
pub mod webdav;
pub mod webdav_login;
pub mod wopi;

/// The API's state: the shared handles (`AppContext`, which it derefs to)
/// and what only the HTTP layer and the jobs it starts hold.
pub struct ApiState {
    pub app: Arc<crate::services::context::AppContext>,
    pub db_type: String,
    pub editor_collab: Arc<editor_collab::CollabManager>,
    pub cookie_key: Key,
    pub internal_token: Option<String>,
    pub wopi_token_secret: String,
    pub branding_assets: Arc<branding::BrandingAssets>,
    /// The chat's measurements of the AI services at start and after a
    /// settings change.
    pub startup_benchmarks: Arc<crate::ai_chat::StartupBenchmarks>,
}

impl std::ops::Deref for ApiState {
    type Target = crate::services::context::AppContext;

    fn deref(&self) -> &Self::Target {
        &self.app
    }
}

/// Key used to encrypt the session cookie jar. Read from `FS_COOKIE_KEY`
/// (base64 or raw, at least 64 bytes once decoded) so sessions survive a
/// backend restart and multiple instances can share one key. Without it the
/// key is generated per process, which logs everyone out on every restart.
fn load_cookie_key() -> Key {
    let configured = env_optional_string("FS_COOKIE_KEY");
    let Some(encoded) = configured else {
        tracing::warn!(
            source = "API",
            "FS_COOKIE_KEY is not set; generating a per-process cookie key. All sessions will be invalidated on restart."
        );
        return Key::generate();
    };
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded.as_bytes())
        .unwrap_or_else(|_| encoded.into_bytes());
    match Key::try_from(bytes.as_slice()) {
        Ok(key) => key,
        Err(error) => {
            tracing::error!(
                source = "API",
                %error,
                "FS_COOKIE_KEY is invalid; it must decode to at least 64 bytes. Falling back to a per-process key."
            );
            Key::generate()
        }
    }
}

/// Build the CORS layer from an explicit allowlist instead of reflecting any
/// origin. `FS_CORS_ALLOWED_ORIGINS` is a comma-separated list of origins
/// (e.g. `https://app.example.com`). When unset, no cross-origin requests are
/// permitted (same-origin only), which is the correct default for a same-origin
/// SPA deployment. Credentials are never allowed cross-origin.
fn build_cors_layer() -> tower_http::cors::CorsLayer {
    use tower_http::cors::{Any, CorsLayer};
    let base = CorsLayer::new().allow_methods(Any).allow_headers(Any);
    let origins: Vec<axum::http::HeaderValue> =
        crate::common::env::env_string("FS_CORS_ALLOWED_ORIGINS", "")
            .split(',')
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .filter_map(|s| s.parse::<axum::http::HeaderValue>().ok())
            .collect();
    if origins.is_empty() {
        base
    } else {
        base.allow_origin(origins)
    }
}

/// Everything `start_api_server` needs from `main`. The rest of [`ApiState`]
/// (cookie key, internal token, WOPI secret, HTTP client, collab manager, the
/// photo-similarity channel, ...) is built inside the server, so this is the
/// boundary between process setup and the API itself.
///
/// A struct rather than a parameter list: `db_type` and `mount_point` are both
/// `String`, as are several of the `Arc<...>` handles, so positional arguments
/// could be swapped without the compiler noticing.
pub struct ServerDeps {
    pub port: u16,
    pub metadata: Arc<TreeStore>,
    pub config_store: Arc<crate::stores::config_store::ConfigStore>,
    pub storage: Storage,
    pub media_metadata_store: Arc<crate::stores::media_metadata::MediaMetadataStore>,
    pub photo_store: Arc<crate::stores::photo_store::PhotoStore>,
    pub ai_chat_store: Arc<crate::stores::ai_chat_store::AiChatStore>,
    pub session_store: Arc<crate::stores::session_store::SessionStore>,
    pub share_uploads: Arc<crate::stores::share_uploads::ShareUploadStore>,
    pub task_queue: Arc<crate::services::task_queue::TaskQueue>,
    pub admins: Arc<crate::common::admin::AdminResolver>,
    pub files: Arc<crate::fsops::FileOps>,
    pub db_type: String,
    pub mount_point: String,
    pub conversion_manager: Arc<crate::services::conversion_jobs::ConversionManager>,
    pub image_upscale_manager: Arc<crate::services::upscale_jobs::ImageUpscaleManager>,
    pub event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    pub audit_level: Arc<crate::common::audit::AuditLevelHandle>,
    pub photo_search_index_tx:
        tokio::sync::mpsc::Sender<crate::services::photo_search_jobs::PhotoSearchIndexJob>,
    pub photo_search_index_rx:
        tokio::sync::mpsc::Receiver<crate::services::photo_search_jobs::PhotoSearchIndexJob>,
}

// Request body limits (PA-13). Axum's extractors read the whole body before
// the handler runs, so a limit is memory the server commits to per request —
// before it knows whether the token, share or session is any good. One
// 1 GiB limit on every route let an unauthenticated POST allocate that much.

/// Everything not listed below: JSON commands, worker results.
pub(crate) const BODY_LIMIT_DEFAULT: usize = 16 * 1024 * 1024;
/// Unauthenticated routes (shares, pages, public config, cool.html).
pub(crate) const BODY_LIMIT_PUBLIC: usize = 1024 * 1024;
/// A chat message with inline attachments; an upload chunk.
pub(crate) const BODY_LIMIT_LARGE_JSON: usize = 64 * 1024 * 1024;
/// A file's content: uploads, saves from the editors and Collabora.
pub(crate) const BODY_LIMIT_FILE: usize = 1024 * 1024 * 1024;

pub async fn start_api_server(
    deps: ServerDeps,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let ServerDeps {
        port,
        metadata,
        config_store,
        storage,
        media_metadata_store,
        photo_store,
        ai_chat_store,
        session_store,
        share_uploads,
        task_queue,
        admins,
        files,
        db_type,
        mount_point,
        conversion_manager,
        image_upscale_manager,
        event_tx,
        audit_level,
        photo_search_index_tx,
        photo_search_index_rx,
    } = deps;
    let cookie_key = load_cookie_key();
    let internal_token = crate::common::http::internal_api_token_from_env();
    let ai_internal_token = crate::common::http::ai_internal_api_token_from_env();
    // Carries X-Internal-Token by default so every AI call (Ollama included)
    // passes a remote node's AI gateway unchanged. It is the *AI* token: the
    // gateway on a remote node only ever knows that one, so sending the full
    // internal token outward would hand it to the box we are trying to
    // contain.
    let ai_client = crate::common::http::ai_client_builder(ai_internal_token.as_deref()).build()?;
    let support_client = crate::common::http::support_client_builder().build()?;
    // Dedicated signing key for WOPI access tokens. Never falls back to the
    // internal API token: a leaked WOPI token must not double as a worker
    // credential (or vice versa). Without the variable a per-process key is
    // generated, so open Collabora sessions break on restart — hence the ERROR.
    let wopi_token_secret = env_optional_string("FS_WOPI_TOKEN_SECRET")
        .unwrap_or_else(|| {
            tracing::error!(
                source = "API",
                "FS_WOPI_TOKEN_SECRET is not set; using a per-process WOPI signing key (Office sessions will not survive a restart)."
            );
            let mut bytes = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut bytes);
            base64::engine::general_purpose::STANDARD.encode(bytes)
        });
    let branding_assets = Arc::new(branding::BrandingAssets::new(config_store.branding_dir()));
    let editor_collab = Arc::new(editor_collab::CollabManager::new());
    let app = Arc::new(crate::services::context::AppContext {
        metadata,
        system: files.system().clone(),
        files,
        config_store,
        storage,
        media_metadata_store,
        photo_store,
        ai_chat_store,
        session_store,
        directory: Arc::new(crate::common::directory_accounts::Directory::new()),
        share_uploads,
        admins,
        mount_point,
        ai_client,
        support_client,
        event_tx,
        audit_level,
        photo_search_index_tx: photo_search_index_tx.clone(),
        task_queue,
        conversion_manager,
        image_upscale_manager,
        ai_internal_token,
    });
    let state = Arc::new(ApiState {
        app,
        db_type,
        editor_collab: editor_collab.clone(),
        cookie_key,
        internal_token,
        wopi_token_secret,
        branding_assets,
        startup_benchmarks: Arc::new(crate::ai_chat::StartupBenchmarks::default()),
    });
    crate::ai_chat::spawn_startup_benchmarks((*state.app).clone(), state.startup_benchmarks.clone());
    // Users the directory no longer has are logged out (SC-33).
    tokio::spawn(auth::sweep_departed_sessions(state.clone()));
    // An http deployment's session cookie cannot be kept safe; say so (SR-10).
    auth::warn_if_cookies_are_not_secure(
        state
            .config_store
            .load()
            .ok()
            .flatten()
            .map(|config| config.auth_enabled.unwrap_or(false))
            .unwrap_or(true),
    );
    // Spawned after the state exists because it needs the HTTP client and the
    // endpoint table to reach the embedding worker, unlike the similarity
    // worker which only touches SQLite.
    tokio::spawn(
        crate::workers::photo_search_index_worker::start_photo_search_index_worker(
            state.app.clone(),
            photo_search_index_rx,
            photo_search_index_tx,
        ),
    );
    // 写真インデックスが有効なら、オブジェクトストレージ上の全メディアを起動時に
    // 照合する (イベント駆動の取りこぼし回復。photo root の登録は存在しない)
    tokio::spawn(photos::run_photo_index_scan(state.clone()));
    // Here rather than in main because a resolved place name has to reach
    // the lexical index, and the job queue for that lives on the state.
    photos::spawn_place_geocode_backfill(state.clone());

    // Editor-collab external sync: any FileModified (SMB write, WOPI save,
    // AI edit, upload overwrite, ...) is pulled into a live collab session.
    // sync_disk_content() no-ops on echoes of the session's own saves.
    // (Renamed → rag_index re-enqueue moved into rag_event_worker.)
    {
        let watcher_state = state.clone();
        tokio::spawn(async move {
            let mut rx = watcher_state.event_tx.subscribe();
            loop {
                match rx.recv().await {
                    Ok(crate::common::event::FsEvent::FileModified { ino, .. }) => {
                        editor_collab::handle_file_modified_event(watcher_state.clone(), ino).await;
                    }
                    // Who may still write the file is asked again on each of
                    // its connections (SR-52). chmod and chown come as
                    // AclUpdated too.
                    Ok(crate::common::event::FsEvent::AclUpdated { ino, .. })
                    | Ok(crate::common::event::FsEvent::AttributesChanged { ino, .. }) => {
                        editor_collab::handle_access_event(watcher_state.clone(), ino).await;
                    }
                    Ok(crate::common::event::FsEvent::FileDeleted {
                        file_uuid: Some(file_uuid),
                        ..
                    }) => {
                        watcher_state.editor_collab.access_changed(&file_uuid).await;
                    }
                    Ok(_) => {}
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        });
    }

    // Abandoned chunked-upload sessions would otherwise accumulate forever.
    tokio::spawn(upload::run_upload_temp_cleanup());
    tokio::spawn(crate::ai_chat::run_staged_upload_sweeper((*state.app).clone()));
    // Scratch of the chat's own operations (yt-dlp, write_file) that a
    // previous run was stopped in the middle of.
    crate::common::scratch::clear_work_dir(crate::ai_chat::CHAT_WORK_KIND);
    // The status page, the chat and the index ask which native binaries to
    // run; the first answer probes the hardware, so it is paid here (PA-116).
    tokio::task::spawn_blocking(crate::common::native_binaries::warm_resolution_cache);

    let app = build_router(state);

    let bind_host =
        env_optional_string("FS_API_BIND_HOST").unwrap_or_else(|| "127.0.0.1".to_string());
    let addr = format!("{}:{}", bind_host, port);
    let listener = TcpListener::bind(&addr).await?;
    tracing::info!(addr, "core API server listening");

    // `ConnectInfo` gives `worker_middleware` the TCP peer for the internal
    // token's source check.
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;
    Ok(())
}

/// The routes of one file (`files/:uuid/...`), which the owner side and a
/// share's visitor read alike (`file_access::FileAccess`,
/// architecture-review-file-access-2026-10-17.md, AR-24): mounted under
/// `/api/fs` and under `/api/v1/public/shares/:token`. `owner` adds what only
/// the owner side does with them (saving the file).
pub(crate) fn file_routes(prefix: &str, owner: bool) -> Router<Arc<ApiState>> {
    let content = if owner {
        // PUT reads its own body, up to BODY_LIMIT_FILE (a JSON save: the
        // collaborative editor's size, SD-9), after the file and the
        // caller's Write are checked (SR-88).
        get(files::get_file_content).put(files::update_file_content)
    } else {
        get(files::get_file_content)
    };
    let path = |sub: &str| format!("{prefix}/files/:uuid{sub}");
    Router::new()
        .route(&path(""), content)
        // A reference inside the file (a texture, an image of a markdown
        // file), resolved against its folder.
        .route(&path("/relative"), get(files::get_file_relative_content))
        // The content with the file's name as the last segment, for a
        // consumer that reads the extension off the URL.
        .route(&path("/:filename"), get(files::get_file_content_with_filename))
        .route(&path("/thumbnail"), get(files::get_file_thumbnail))
        // The photo preview of the file, when it is in the photo index.
        .route(&path("/preview"), get(photos::preview::file_preview))
        .route(&path("/metadata/rich"), get(media_meta::get_rich_metadata))
        .route(&path("/metadata/ocr"), get(media_meta::get_ocr_metadata))
        .route(&path("/transcript"), get(ai::get_transcript))
        .route(&path("/archive/contents"), get(files::list_archive_contents))
        .route(&path("/archive/extract"), get(files::get_archive_file_content))
        .route(&path("/rom/detect"), get(files::detect_rom_type))
        .route(&path("/sqlite/tables"), get(db::list_tables))
        .route(&path("/sqlite/tables/:table/content"), get(db::get_table_data))
}

/// The gallery's routes (`photos/...`), which the owner side and a share's
/// visitor read alike (`photos::PhotoAccess`,
/// architecture-review-photo-access-2026-10-17.md, AR-24): mounted under
/// `/api/fs` and under `/api/v1/public/shares/:token`. `owner` adds what only
/// the owner side does there (naming a person). The changes to people,
/// albums and faces are the owner's routes alone.
pub(crate) fn photo_routes(prefix: &str, owner: bool) -> Router<Arc<ApiState>> {
    let people = if owner {
        get(photos::list_people).post(photos::create_person)
    } else {
        get(photos::list_people)
    };
    let path = |sub: &str| format!("{prefix}/photos{sub}");
    Router::new()
        // The one photo search: the image vector, the caption/OCR vectors
        // and the lexical index, fused by rank, then the filter bar as SQL.
        .route(&path("/search"), post(photos::search_unified::search_photos))
        .route(&path("/summary"), get(photos::get_summary))
        .route(&path("/cameras"), get(photos::list_camera_options))
        .route(&path("/places"), get(photos::list_place_options))
        .route(&path("/events"), get(photos::stream_photo_events))
        .route(&path("/assets/:id"), get(photos::get_asset))
        .route(&path("/assets/by-file/:uuid"), get(photos::get_asset_by_file_uuid))
        .route(&path("/assets/:id/preview"), get(photos::preview_asset))
        .route(&path("/assets/:id/high-quality"), get(photos::high_quality_asset))
        .route(&path("/people"), people)
        .route(&path("/face-clusters"), get(photos::list_face_clusters))
        .route(&path("/faces/:id/thumbnail"), get(photos::get_face_thumbnail))
        .route(&path("/similarity/groups"), get(photos::list_similarity_groups))
}

/// What a signed-in user reaches: `/api/fs`, behind the session (or the
/// no-auth operator) (architecture-review-routers-2026-10-17.md, AR-26).
fn user_router(state: &Arc<ApiState>) -> Router<Arc<ApiState>> {
    Router::new()
        .route("/api/fs/metadata/:ino", get(files::get_metadata))
        .route(
            "/api/fs/metadata/uuid/:uuid",
            get(files::get_metadata_by_uuid),
        )
        .route(
            "/api/fs/metadata/:ino/children",
            get(files::get_children),
        )
        .route(
            "/api/fs/metadata/:ino/children/events",
            get(files::get_children_stream),
        )
        // Shares (Internal)
        .merge(shares::internal_router())
        // PUT reads its own body, up to BODY_LIMIT_FILE (a JSON save: the
        // collaborative editor's size, SD-9), after the file and the
        // caller's Write are checked (SR-88); a layer here would read as a
        // limit it no longer is.
        // One file's routes, the gallery's and the downloads: the same
        // handlers a share's visitor reaches.
        .merge(file_routes("/api/fs", true))
        .merge(photo_routes("/api/fs", true))
        .merge(download::download_routes("/api/fs"))
        // Origin checked before the upgrade: the browser sends the session
        // cookie with a handshake from another port of the host (SR-49).
        .route(
            "/api/fs/files/:uuid/editor/ws",
            get(editor_collab::websocket_events)
                .layer(axum::middleware::from_fn(util::require_same_origin)),
        )
        // The save reads its own body, up to a bound from the collaborative
        // size cap, after the file and the caller's Write (SR-90).
        .route(
            "/api/fs/files/:uuid/editor/save",
            post(editor_collab::save_document),
        )
        .route(
            "/api/fs/files/:uuid/rotate",
            post(files::rotate_image_file),
        )
        .route(
            "/api/fs/files/:uuid/subtitles",
            get(media_meta::get_subtitles),
        )
        .route(
            "/api/fs/files/:uuid/metadata/media",
            get(media_meta::get_media_metadata),
        )
        .route(
            "/api/fs/photos/albums",
            get(photos::list_albums).post(photos::create_album),
        )
        .route(
            "/api/fs/photos/albums/:id",
            get(photos::get_album)
                .patch(photos::patch_album)
                .delete(photos::delete_album),
        )
        .route(
            "/api/fs/photos/albums/:id/items",
            post(photos::add_album_items).delete(photos::remove_album_items),
        )
        .route(
            "/api/fs/photos/albums/:id/cover",
            put(photos::set_album_cover),
        )
        .route(
            "/api/fs/photos/index-settings",
            get(photos::get_index_settings).patch(photos::patch_index_settings),
        )
        .route(
            "/api/fs/photos/assets/:id/preview/regenerate",
            post(photos::regenerate_asset_preview),
        )
        .route(
            "/api/fs/photos/people/:id",
            axum::routing::patch(photos::patch_person),
        )
        .route(
            "/api/fs/photos/people/:id/merge",
            post(photos::merge_person),
        )
        .route(
            "/api/fs/photos/person-groups",
            get(photos::list_person_groups).post(photos::create_person_group),
        )
        .route(
            "/api/fs/photos/person-groups/:id",
            axum::routing::patch(photos::patch_person_group).delete(photos::delete_person_group),
        )
        .route(
            "/api/fs/photos/person-groups/:id/members/move",
            post(photos::move_people_to_person_group),
        )
        .route(
            "/api/fs/photos/person-groups/members/unassign",
            post(photos::unassign_people_from_person_groups),
        )
        .route(
            "/api/fs/photos/face-clusters/:id/person",
            post(photos::assign_cluster_to_person),
        )
        .route(
            "/api/fs/photos/faces/:id/move",
            post(photos::move_face),
        )
        .route(
            "/api/fs/photos/faces/:id/not-a-face",
            post(photos::mark_not_a_face),
        )
        .route(
            "/api/fs/fs/directories",
            post(files::create_directory),
        )
        .route(
            "/api/fs/fs/upload",
            post(upload::upload_file).layer(DefaultBodyLimit::max(BODY_LIMIT_FILE)),
        )
        .route(
            "/api/fs/fs/upload/dirs",
            post(upload::create_upload_dirs),
        )
        // New routes
        .route("/api/fs/fs/upload/init", post(upload::upload_init))
        .route(
            "/api/fs/fs/upload/chunk/:upload_id",
            // Chunks are 10 MB (web) and 4 MB (mobile). The handler streams
            // the body to the session's directory after the session's owner
            // is known, and holds it to `upload::chunk_body_limit` itself
            // (SD-9); this layer is only the ceiling the route has always had.
            post(upload::upload_chunk).layer(DefaultBodyLimit::max(BODY_LIMIT_LARGE_JSON)),
        )
        .route(
            "/api/fs/fs/upload/finish/:upload_id",
            post(upload::upload_finish),
        )
        .route("/api/fs/fs/files/:ino", delete(files::delete_file))
        .route(
            "/api/fs/files/batch-move",
            post(files::batch_move_files),
        )
        .route(
            "/api/fs/files/batch-copy",
            post(files::batch_copy_files),
        )
        .route(
            "/api/fs/files/:ino/rename",
            post(files::rename_file),
        )
        .route(
            "/api/fs/files/:ino/link-status",
            get(files::get_link_status),
        )
        .route("/api/fs/files/:ino/acl", put(files::update_acl))
        .route(
            "/api/fs/tasks/status",
            get(tasks::get_queue_status),
        )
        .route("/api/fs/tasks/events", get(tasks::task_events))
        .route("/api/fs/logs", get(logs::get_logs))
        .route("/api/fs/logs/events", get(logs::stream_logs))
        .route("/api/fs/user/info", get(auth::get_user_info))
        .route("/api/fs/smb/status", get(smb::get_status))
        .route("/api/fs/smb/enable", post(smb::enable))
        // The dashboard's (admin only): pool paths, internal URLs and the
        // probes' error text are not for every user (SR-51). disk-usage is
        // walked per user and stays open.
        .route(
            "/api/fs/system/stats",
            get(system::get_system_stats)
                .layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        .route(
            "/api/fs/system/fuse-benchmark",
            post(system::run_fuse_benchmark)
                .layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        .route(
            "/api/fs/system/disk-usage",
            get(system::get_disk_usage),
        )
        // The external mounts, and removing one the settings dropped (段 S13f).
        .route(
            "/api/fs/admin/mounts",
            get(config::list_mounts)
                .layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        .route(
            "/api/fs/admin/mounts/:id",
            delete(config::delete_mount)
                .layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        // Log one user out everywhere (SC-33).
        .route(
            "/api/fs/admin/sessions/:uid",
            delete(auth::end_user_sessions)
                .layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        .route(
            "/api/fs/system/office-status",
            get(collabora::get_office_status)
                .layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        .route(
            "/api/fs/system/services",
            get(service_health::get_service_health)
                .layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        .route(
            "/api/fs/system/speed-test",
            get(system::get_speed_test),
        )
        .route("/api/fs/fs/events", get(system::stream_events))
        .route(
            "/api/fs/files/:uuid/summary/events",
            get(system::stream_summary_events),
        )
        .route("/api/fs/convert", post(convert::convert_media))
        .route(
            "/api/fs/convert/capabilities",
            get(convert::get_capabilities),
        )
        .route(
            "/api/fs/convert/jobs/:job_id",
            get(convert::get_job_status).delete(convert::cancel_job),
        )
        .route(
            "/api/fs/convert/jobs/:job_id/download",
            get(convert::download_job_result),
        )
        .route(
            "/api/fs/config",
            get(config::get_config).patch(config::update_config),
        )
        .route(
            "/api/fs/config/favicon",
            post(branding::upload_branding_favicon),
        )
        .merge(crate::api::google_oauth::runtime_start_router())
        // Images and documents ride in the message as data URLs (24 MiB of
        // binaries at most, 4/3 of that once encoded).
        // Stops the caller's running turn (PA-194).
        .route("/api/fs/ai/chat/stop", post(ai_chat::stop))
        .route(
            "/api/fs/ai/chat",
            post(ai_chat::chat).layer(DefaultBodyLimit::max(BODY_LIMIT_LARGE_JSON)),
        )
        .route(
            "/api/fs/ai/chat/activity",
            post(ai_chat::chat_activity),
        )
        .route(
            "/api/fs/ai/chat/sessions",
            get(ai_chat::list_sessions).post(ai_chat::create_session),
        )
        .route(
            "/api/fs/ai/chat/sessions/:session_id",
            get(ai_chat::get_session)
                .patch(ai_chat::update_session)
                .delete(ai_chat::delete_session),
        )
        .route(
            "/api/fs/ai/chat/sessions/:session_id/truncate",
            post(ai_chat::truncate_session),
        )
        .route(
            "/api/fs/ai/chat/search",
            get(ai_chat::search_sessions),
        )
        // Join a turn that is still running, from its first event.
        .route(
            "/api/fs/ai/chat/sessions/:session_id/stream",
            get(ai_chat::follow_turn),
        )
        // Flat, not under the session: the id is a uuid the store resolves
        // to its owner, so naming the session again would only be a second
        // thing to keep in step.
        .route(
            "/api/fs/ai/chat/attachments/:attachment_id",
            get(ai_chat::get_attachment),
        )
        // Audio / video for the next message. The upload enforces its own
        // size cap while streaming (AI_CHAT_MEDIA_ATTACHMENT_MAX_BYTES), so
        // the router-wide body limit is lifted for this route only.
        .route(
            "/api/fs/ai/chat/uploads",
            post(ai_chat::upload_media).layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/api/fs/ai/chat/uploads/:upload_id",
            get(ai_chat::upload_media_status),
        )
        .route(
            "/api/fs/ai/operations/execute",
            post(ai_chat::execute_operation),
        )
        .route("/api/fs/ai/status", get(ai_chat::status))
        .route(
            "/api/fs/ai/image-upscale",
            post(ai::proxy_image_upscale_start),
        )
        .route(
            "/api/fs/ai/image-upscale/capabilities",
            get(ai::proxy_image_upscale_capabilities),
        )
        .route(
            "/api/fs/ai/image-upscale/jobs/:job_id",
            get(ai::proxy_image_upscale_job).delete(ai::proxy_image_upscale_cancel),
        )
        .route(
            "/api/fs/ai/image-upscale/jobs/:job_id/events",
            get(ai::proxy_image_upscale_job_events),
        )
        .route(
            "/api/fs/ai/image-upscale/jobs/:job_id/download",
            get(ai::proxy_image_upscale_download),
        )
        .route("/api/fs/ai/summary/:uuid", get(ai::proxy_summary))
        .route(
            "/api/fs/wopi/token/:uuid",
            get(wopi::issue_wopi_token),
        )
        .merge(pages::internal_router().with_state(state.clone()))
        .layer(axum::middleware::from_fn_with_state(state.clone(), middleware::user_middleware))
}

/// What the workers of this machine reach with the internal token:
/// `/api/v1/worker`, which the public site answers 404 for. A worker-only
/// route used to share `/api/v1/internal` with the browser's and ask for
/// the token in its handler (AR-26); a few that the index also reads (a
/// file's content and thumbnail, its metadata, the settings) are on both.
fn worker_router(state: &Arc<ApiState>) -> Router<Arc<ApiState>> {
    Router::new()
        .route(
            "/api/v1/worker/metadata/uuid/:uuid",
            get(files::get_metadata_by_uuid),
        )
        // The index reads a file's content.
        .route("/api/v1/worker/files/:uuid", get(files::get_file_content))
        .route(
            "/api/v1/worker/files/:uuid/thumbnail",
            get(files::get_file_thumbnail),
        )
        .route(
            "/api/v1/worker/files/:uuid/metadata/transcription",
            get(media_meta::get_transcription).post(media_meta::post_transcription),
        )
        .route(
            "/api/v1/worker/files/:uuid/metadata/transcription/fresh",
            get(media_meta::get_fresh_transcription),
        )
        .route(
            "/api/v1/worker/files/:uuid/metadata/frame-captions",
            post(media_meta::post_frame_captions),
        )
        .route(
            "/api/v1/worker/files/:uuid/metadata/frame-captions/fresh",
            get(media_meta::get_fresh_frame_captions),
        )
        .route(
            "/api/v1/worker/files/:uuid/metadata/image-caption",
            post(media_meta::post_image_caption),
        )
        .route(
            "/api/v1/worker/files/:uuid/metadata/image-caption/fresh",
            get(media_meta::get_fresh_image_caption),
        )
        .route(
            "/api/v1/worker/files/:uuid/metadata/media",
            get(media_meta::get_media_metadata),
        )
        // The media-job gate, lent to the index worker (PA-203).
        .route("/api/v1/worker/media-jobs/acquire", post(media_jobs::acquire))
        .route("/api/v1/worker/media-jobs/heartbeat", post(media_jobs::heartbeat))
        .route("/api/v1/worker/media-jobs/release", post(media_jobs::release))
        // Which moments the vision model should describe. Internal: the RAG
        // worker asks before it samples, so the expensive pass follows the
        // cheap one instead of a fixed interval.
        .route(
            "/api/v1/worker/photos/assets/by-file/:uuid/caption-frames",
            get(photos::search_unified::caption_frames),
        )
        .route("/api/v1/worker/tasks/claim", post(tasks::claim_task))
        .route(
            "/api/v1/worker/tasks/complete",
            post(tasks::complete_task),
        )
        .route("/api/v1/worker/tasks/fail", post(tasks::fail_task))
        .route("/api/v1/worker/tasks/release", post(tasks::release_task))
        .route(
            "/api/v1/worker/tasks/heartbeat",
            post(tasks::heartbeat_tasks),
        )
        .route(
            "/api/v1/worker/tasks/slots/acquire",
            post(tasks::acquire_queue_slot),
        )
        .route(
            "/api/v1/worker/tasks/slots/release",
            post(tasks::release_queue_slot),
        )
        .route(
            "/api/v1/worker/tasks/priority",
            get(tasks::get_queue_priority),
        )
        .route(
            "/api/v1/worker/tasks/gpu-yield",
            post(tasks::set_gpu_yield),
        )
        .route(
            "/api/v1/worker/tasks/spawn-children",
            post(tasks::spawn_children),
        )
        .route(
            "/api/v1/worker/tasks/worker-reset",
            post(tasks::reset_worker),
        )
        .route(
            "/api/v1/worker/tasks/complete-child",
            post(tasks::complete_child_task),
        )
        .route(
            "/api/v1/worker/tasks/results",
            get(tasks::get_child_results),
        )
        .route("/api/v1/worker/logs", post(logs::post_log))
        .route(
            "/api/v1/worker/files/:uuid/summary/push",
            post(system::push_summary_event),
        )
        // The index worker reads the settings.
        .route("/api/v1/worker/config", get(config::get_config))
        .route(
            "/api/v1/worker/ai/worker-config",
            get(config::get_ai_worker_config),
        )
        .layer(axum::middleware::from_fn_with_state(state.clone(), middleware::worker_middleware))
}

/// WebDAV, behind its Basic login (or the no-auth operator).
fn dav_router(state: &Arc<ApiState>) -> Router<Arc<ApiState>> {
    Router::new()
        // WebDAV reads its own bodies: PUT streams to disk with no cap (a
        // filesystem has none), everything else is XML read up to
        // `webdav::XML_BODY_LIMIT` (PA-46).
        .route("/dav", any(webdav::handle).layer(DefaultBodyLimit::disable()))
        .route("/dav/", any(webdav::handle).layer(DefaultBodyLimit::disable()))
        .route("/dav/*path", any(webdav::handle).layer(DefaultBodyLimit::disable()))
        .layer(axum::middleware::from_fn_with_state(state.clone(), middleware::dav_middleware))
}

/// Every route of the API server, with its layers.
pub(crate) fn build_router(state: Arc<ApiState>) -> Router {
    let auth_state = auth::AuthState {
        api_state: state.clone(),
    };

    Router::new()
        .merge(user_router(&state))
        .merge(worker_router(&state))
        .merge(dav_router(&state))
        // The login flow and Collabora's WOPI calls check their own
        // credentials (the OIDC state, the WOPI access token).
        // WOPI routes for Collabora Online
        // We do not have wopi::router or auth::router as sub-routers correctly merging with state in Axum 0.7 without WithState wrappers
        // For auth routes, since they require ApiState anyway, we map them directly here:
        .route(
            "/api/auth/login",
            get(auth::login_handler).with_state(auth_state.clone()),
        )
        .route(
            "/api/auth/callback",
            get(auth::callback_handler).with_state(auth_state.clone()),
        )
        .route(
            "/api/auth/logout",
            post(auth::logout_handler).with_state(auth_state.clone()),
        )
        .route(
            "/api/auth/frontchannel-logout",
            get(auth::frontchannel_logout_handler).with_state(auth_state.clone()),
        )
        // The file routes are still mostly under auth middleware, except auth/login, etc.
        // PutFile reads its own body, up to BODY_LIMIT_FILE, after the token
        // and the file are checked (SR-2).
        .route(
            "/api/wopi/files/:uuid/contents",
            get(wopi::get_file).post(wopi::put_file),
        )
        .route("/api/wopi/files/:uuid", get(wopi::check_file_info))
        .route(
            "/browser/dist/cool.html",
            any(collabora::proxy_collabora_cool_html).layer(DefaultBodyLimit::max(BODY_LIMIT_PUBLIC)),
        )
        // Public: tells the frontend which WOPISrc to hand to Collabora
        // (an internal callback URL independent of the public host name).
        .route(
            "/api/v1/public/wopi/src/:identifier",
            get(wopi::get_wopi_src),
        )
        // Public: WOPI access token for a share the caller may view (checks the
        // share's password cookie, which Collabora itself can never present).
        .route(
            "/api/v1/public/shares/:token/wopi-token",
            get(wopi::issue_share_wopi_token).route_layer(axum::middleware::from_fn_with_state(
                state.clone(),
                shares::keep_password_share_out_of_caches,
            )),
        )
        // Shares (public): no middleware of a caller
        .merge(crate::api::google_oauth::callback_router())
        // Unauthenticated: small bodies only (the share upload route sets its
        // own). The layer on each router is inside the app-wide one, so it
        // is the one that applies (PA-13).
        .merge(
            config::public_router()
                .layer(DefaultBodyLimit::max(BODY_LIMIT_PUBLIC))
                .with_state(state.clone()),
        )
        .merge(
            branding::public_branding_router()
                .layer(DefaultBodyLimit::max(BODY_LIMIT_PUBLIC))
                .with_state(state.clone()),
        )
        .merge(
            shares::public_router()
                // A password share's answers are never kept by a cache (SE-25).
                .route_layer(axum::middleware::from_fn_with_state(
                    state.clone(),
                    shares::keep_password_share_out_of_caches,
                ))
                .layer(DefaultBodyLimit::max(BODY_LIMIT_PUBLIC))
                .with_state(state.clone()),
        )
        .merge(
            pages::public_router()
                .layer(DefaultBodyLimit::max(BODY_LIMIT_PUBLIC))
                .with_state(state.clone()),
        )
        // A path or a method no route has answers in the one error shape too
        // (AR-8); axum's own answer had an empty body.
        .fallback(|| async { AppError::from(axum::http::StatusCode::NOT_FOUND) })
        .method_not_allowed_fallback(|| async { AppError::from(axum::http::StatusCode::METHOD_NOT_ALLOWED) })
        .layer(DefaultBodyLimit::max(BODY_LIMIT_DEFAULT))
        // An answer that names no cache rule of its own is private (SE-26).
        .layer(axum::middleware::from_fn(middleware::default_cache_control))
        .layer(build_cors_layer())
        .layer(axum::middleware::from_fn(middleware::webdav_options_middleware))
        // Outermost: every route sees the client address it decided (SC-31).
        .layer(axum::middleware::from_fn(util::resolve_client_address))
        .with_state(state)
}

/// Cache-Control for an answer that sets none (SE-26). What a login decides
/// (a file body, a WOPI token, any JSON of /api/fs) used to leave
/// with no directive, and `files/:uuid/:filename` ignores its last segment, so
/// a cache in front that keeps by URL (a `.css` ending, say) could hand one
/// user's answer to a visitor with no cookie. `private` keeps it out of any
/// shared cache; `no-cache` lets the browser keep a copy only after asking
/// again. A handler that sets its own (the thumbnails, the chat attachments,
/// `no-store` on a password page) is left as it is. The shares and the pages
/// set `private, no-store` themselves where the answer depends on a password
/// or an expiry (SE-25, SE-27).
pub(crate) const CACHE_PRIVATE_REVALIDATE: &str = "private, no-cache";

#[cfg(test)]
mod fallback_tests {
    /// AR-8: a path no route has, and a method a route does not take, answer
    /// in the one error shape, not with axum's empty body.
    #[tokio::test]
    async fn an_unknown_route_answers_in_the_error_shape() {
        let state = super::test_support::test_state();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = super::build_router(state);
        tokio::spawn(async move {
            axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await
        });
        let client = reqwest::Client::new();
        let unknown = client.get(format!("http://{addr}/api/v1/public/no-such-route")).send().await.unwrap();
        assert_eq!(unknown.status(), reqwest::StatusCode::NOT_FOUND);
        let body: serde_json::Value = unknown.json().await.unwrap();
        assert_eq!(body["error"], "not_found");
        let wrong = client.delete(format!("http://{addr}/api/v1/public/branding/logo")).send().await.unwrap();
        assert_eq!(wrong.status(), reqwest::StatusCode::METHOD_NOT_ALLOWED);
        let body: serde_json::Value = wrong.json().await.unwrap();
        assert_eq!(body["error"], "method_not_allowed");
    }
}
