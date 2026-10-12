use crate::common::env::env_optional_string;
use crate::common::metadata::MetadataStore;
use crate::storage::Storage;
use axum::extract::DefaultBodyLimit;
use axum::{
    extract::{Json, Multipart, Path as AxumPath, State},
    response::IntoResponse,
    routing::{any, delete, get, post, put},
    Router,
};
use axum_extra::extract::cookie::{Key, PrivateCookieJar};
use base64::Engine;
use rand::RngCore;
use std::sync::{atomic::AtomicU64, Arc, RwLock};
use tokio::net::TcpListener;

pub mod ai;
pub mod ai_chat;
pub mod auth;
pub mod branding;
pub mod config;
pub mod convert;
pub mod db;
pub mod editor_collab;
pub mod files;
pub mod logs;
pub mod media;
pub mod media_jobs;
pub mod media_meta;
pub mod pages;
pub mod photos;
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
pub mod wopi;

pub struct ApiState {
    pub metadata: Arc<dyn MetadataStore>,
    pub config_store: Arc<crate::stores::config_store::ConfigStore>,
    pub storage: Storage,
    pub media_metadata_store: Arc<crate::stores::media_metadata::MediaMetadataStore>,
    pub photo_store: Arc<crate::stores::photo_store::PhotoStore>,
    /// The chat's conversations. The browser keeps no copy
    /// (ai-chat-session-storage-2026-09-23.md).
    pub ai_chat_store: Arc<crate::stores::ai_chat_store::AiChatStore>,
    /// The rows behind the session cookie (security-review-2026-10-06.md SR-48).
    pub session_store: Arc<crate::stores::session_store::SessionStore>,
    /// Whether the accounts behind shares and pages are still the directory's
    /// (security-review-2026-10-10.md SD-43).
    pub directory: Arc<crate::common::directory_accounts::Directory>,
    /// What visitors have put into each writable share (SC-40).
    pub share_uploads: Arc<crate::stores::share_uploads::ShareUploadStore>,
    pub photo_similarity_tx:
        tokio::sync::mpsc::Sender<crate::workers::photo_similarity_worker::PhotoSimilarityJob>,
    /// Rebuilds of the photo vector points and the lexical index. Bounded and
    /// lossy on purpose: every job is recomputable and the worker's startup
    /// reconcile picks up whatever a full queue dropped.
    pub photo_search_index_tx:
        tokio::sync::mpsc::Sender<crate::workers::photo_search_index_worker::PhotoSearchIndexJob>,
    pub task_queue: Arc<crate::workers::task_queue::TaskQueue>,
    pub admin_uids: std::collections::HashSet<u32>,
    pub oidc_admin_uids: Arc<crate::common::admin_grants::OidcAdminGrants>,
    pub db_type: String,
    pub mount_point: String,
    pub conversion_manager: Arc<crate::workers::ffmpeg_worker::ConversionManager>,
    pub image_upscale_manager: Arc<crate::workers::image_upscale_worker::ImageUpscaleManager>,
    /// For the AI services only: it carries the AI gateway's token in every
    /// request. Anything else (SearXNG, Qdrant, Collabora) is asked through
    /// [`Self::support_client`] (SD-45; a test holds the call sites to it).
    pub ai_client: reqwest::Client,
    /// The same without any default header, for the services that are not AI
    /// services.
    pub support_client: reqwest::Client,
    pub event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    /// Live FUSE audit level, shared with `VirtualFS`; `PATCH /config` updates it.
    pub audit_level: Arc<crate::common::audit::AuditLevelHandle>,
    pub editor_collab: Arc<editor_collab::CollabManager>,
    pub cookie_key: Key,
    pub internal_token: Option<String>,
    /// Credential handed to AI nodes (`FS_AI_INTERNAL_API_TOKEN`). Accepted on
    /// [`util::AI_TOKEN_ALLOWED_PATHS`] only, and never selects a uid
    /// (remaining.md 12). Equal to `internal_token` when unsplit, which the
    /// matcher treats as "not configured".
    pub ai_internal_token: Option<String>,
    pub wopi_token_secret: String,
    pub branding_assets: Arc<branding::BrandingAssets>,
    pub startup_benchmarks: Arc<RwLock<crate::ai_chat::StartupBenchmarksSnapshot>>,
    pub startup_benchmarks_generation: Arc<AtomicU64>,
}

impl ApiState {
    /// Track OIDC-derived admin status for `uid` based on the *current* session's
    /// claim. This is authoritative per call: passing `is_admin = false` revokes a
    /// previously-remembered admin, so a downgrade in the IdP takes effect on the
    /// user's next login/session instead of persisting for the life of the process.
    /// What a verified session (login, or a request carrying the cookie)
    /// says about `uid`: an admin grant until `admin_until` (unix seconds,
    /// when that admin session expires), or none at all.
    pub fn set_oidc_admin_uid(&self, uid: u32, is_admin: bool, admin_until: u64) {
        if is_admin {
            self.oidc_admin_uids.grant(uid, admin_until);
        } else {
            self.oidc_admin_uids.revoke(uid);
        }
    }

    pub fn is_admin_uid(&self, uid: u32) -> bool {
        uid == 0
            // Single-user no-auth mode: the uid the middleware attributes every
            // request to is the deployment's only operator, so it has to be one
            // (common::no_auth). Without this the mode cannot upload, mkdir or
            // open the settings page at all.
            || crate::common::no_auth::is_operator(uid)
            || self.admin_uids.contains(&uid)
            || self.oidc_admin_uids.is_admin(uid)
            // NSS group fallback: covers sessions that never carry OIDC claims
            // (WebDAV), matching the FUSE/SMB layer's admin resolution.
            || crate::common::admin_groups::resolver().is_admin(uid)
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
    pub metadata: Arc<dyn MetadataStore>,
    pub config_store: Arc<crate::stores::config_store::ConfigStore>,
    pub storage: Storage,
    pub media_metadata_store: Arc<crate::stores::media_metadata::MediaMetadataStore>,
    pub photo_store: Arc<crate::stores::photo_store::PhotoStore>,
    pub ai_chat_store: Arc<crate::stores::ai_chat_store::AiChatStore>,
    pub session_store: Arc<crate::stores::session_store::SessionStore>,
    pub share_uploads: Arc<crate::stores::share_uploads::ShareUploadStore>,
    pub task_queue: Arc<crate::workers::task_queue::TaskQueue>,
    pub admin_uids: std::collections::HashSet<u32>,
    pub oidc_admin_uids: Arc<crate::common::admin_grants::OidcAdminGrants>,
    pub db_type: String,
    pub mount_point: String,
    pub conversion_manager: Arc<crate::workers::ffmpeg_worker::ConversionManager>,
    pub image_upscale_manager: Arc<crate::workers::image_upscale_worker::ImageUpscaleManager>,
    pub event_tx: tokio::sync::broadcast::Sender<crate::common::event::FsEvent>,
    pub audit_level: Arc<crate::common::audit::AuditLevelHandle>,
}

// Request body limits (PA-13). Axum's extractors read the whole body before
// the handler runs, so a limit is memory the server commits to per request —
// before it knows whether the token, share or session is any good. One
// 1 GiB limit on every route let an unauthenticated POST allocate that much.
/// The chat's scratch directory (`$RAG_DATA_DIR/tmp/chat`): yt-dlp
/// downloads and write_file's staging before they are taken in.
pub(crate) const CHAT_WORK_KIND: &str = "chat";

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
        admin_uids,
        oidc_admin_uids,
        db_type,
        mount_point,
        conversion_manager,
        image_upscale_manager,
        event_tx,
        audit_level,
    } = deps;
    let cookie_key = load_cookie_key();
    let internal_token = crate::common::http::internal_api_token_from_env();
    let ai_internal_token = crate::common::http::ai_internal_api_token_from_env();
    // Carries X-Internal-Token by default so every AI call (Ollama included)
    // passes a remote node's AI gateway unchanged. It is the *AI* token: the
    // gateway on a remote node only ever knows that one, so sending the full
    // internal token outward would hand it to the box we are trying to
    // contain (remaining.md 12).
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
    let (photo_similarity_tx, photo_similarity_rx) =
        tokio::sync::mpsc::channel(crate::workers::photo_similarity_worker::PHOTO_SIMILARITY_QUEUE_CAPACITY);
    let (photo_search_index_tx, photo_search_index_rx) = tokio::sync::mpsc::channel(
        crate::workers::photo_search_index_worker::PHOTO_SEARCH_INDEX_QUEUE_CAPACITY,
    );
    tokio::spawn(
        crate::workers::photo_similarity_worker::start_photo_similarity_worker(
            photo_store.clone(),
            photo_similarity_rx,
            event_tx.clone(),
        ),
    );
    let state = Arc::new(ApiState {
        metadata,
        config_store,
        storage,
        media_metadata_store,
        photo_store,
        ai_chat_store,
        session_store,
        directory: Arc::new(crate::common::directory_accounts::Directory::new()),
        share_uploads,
        photo_similarity_tx,
        photo_search_index_tx: photo_search_index_tx.clone(),
        task_queue,
        admin_uids,
        oidc_admin_uids,
        db_type,
        mount_point,
        conversion_manager,
        image_upscale_manager,
        ai_client,
        support_client,
        event_tx,
        audit_level,
        editor_collab: editor_collab.clone(),
        cookie_key,
        internal_token,
        ai_internal_token,
        wopi_token_secret,
        branding_assets,
        startup_benchmarks: Arc::new(RwLock::new(
            crate::ai_chat::StartupBenchmarksSnapshot::default(),
        )),
        startup_benchmarks_generation: Arc::new(AtomicU64::new(0)),
    });
    crate::ai_chat::spawn_startup_benchmarks(state.clone());
    // A conversion's output goes in only while its owner may still write the
    // folder (SC-37). Weak: the manager lives inside the state.
    let weak_state = Arc::downgrade(&state);
    state.conversion_manager.set_write_check(Arc::new(move |parent, uid| {
        weak_state
            .upgrade()
            .is_some_and(|state| util::write_denial(&state, parent, uid).is_none())
    }));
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
            state.clone(),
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
    tokio::spawn(crate::ai_chat::run_staged_upload_sweeper(state.clone()));
    // Derivatives of files that are gone, left by upserts that raced the
    // deletion before PA-134.
    match state.media_metadata_store.remove_orphans() {
        Ok(0) => {}
        Ok(removed) => tracing::info!(removed, "removed media derivatives of deleted files"),
        Err(error) => tracing::warn!(%error, "could not sweep media derivatives of deleted files"),
    }
    // Scratch of the chat's own operations (yt-dlp, write_file) that a
    // previous run was stopped in the middle of.
    crate::common::scratch::clear_work_dir(CHAT_WORK_KIND);
    // The status page, the chat and the index ask which native binaries to
    // run; the first answer probes the hardware, so it is paid here (PA-116).
    tokio::task::spawn_blocking(crate::common::native_binaries::warm_resolution_cache);

    let app = build_router(state);

    let bind_host =
        env_optional_string("FS_API_BIND_HOST").unwrap_or_else(|| "127.0.0.1".to_string());
    let addr = format!("{}:{}", bind_host, port);
    let listener = TcpListener::bind(&addr).await?;
    tracing::info!(addr, "core API server listening");

    // `ConnectInfo` gives `auth_middleware` the TCP peer for the internal
    // token's source check.
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .await?;
    Ok(())
}

/// Every route of the API server, with its layers.
pub(crate) fn build_router(state: Arc<ApiState>) -> Router {
    let auth_state = auth::AuthState {
        api_state: state.clone(),
    };

    Router::new()
        .route("/api/v1/internal/metadata/:ino", get(files::get_metadata))
        .route(
            "/api/v1/internal/metadata/uuid/:uuid",
            get(files::get_metadata_by_uuid),
        )
        .route(
            "/api/v1/internal/metadata/:ino/children",
            get(files::get_children),
        )
        .route(
            "/api/v1/internal/metadata/:ino/children/events",
            get(files::get_children_stream),
        )
        // Shares (Internal)
        .merge(shares::internal_router())
        // PUT reads its own body, up to BODY_LIMIT_FILE (a JSON save: the
        // collaborative editor's size, SD-9), after the file and the
        // caller's Write are checked (SR-88); a layer here would read as a
        // limit it no longer is.
        .route(
            "/api/v1/internal/files/:uuid",
            get(files::get_file_content).put(files::update_file_content),
        )
        // Origin checked before the upgrade: the browser sends the session
        // cookie with a handshake from another port of the host (SR-49).
        .route(
            "/api/v1/internal/files/:uuid/editor/ws",
            get(editor_collab::websocket_events)
                .layer(axum::middleware::from_fn(util::require_same_origin)),
        )
        // The save reads its own body, up to a bound from the collaborative
        // size cap, after the file and the caller's Write (SR-90).
        .route(
            "/api/v1/internal/files/:uuid/editor/save",
            post(editor_collab::save_document),
        )
        .route(
            "/api/v1/internal/files/:uuid/relative",
            get(files::get_file_relative_content),
        )
        .route(
            "/api/v1/internal/files/:uuid/:filename",
            get(files::get_file_content_with_filename),
        )
        .route(
            "/api/v1/internal/files/:uuid/zip/list",
            get(files::list_archive_contents),
        )
        .route(
            "/api/v1/internal/files/:uuid/archive/list",
            get(files::list_archive_contents),
        )
        .route(
            "/api/v1/internal/files/:uuid/archive/contents",
            get(files::list_archive_contents),
        )
        .route(
            "/api/v1/internal/files/:uuid/archive/extract",
            get(files::get_archive_file_content),
        )
        .route(
            "/api/v1/internal/files/:uuid/rom/detect",
            get(files::detect_rom_type),
        )
        .route(
            "/api/v1/internal/files/download_batch",
            post(files::download_batch),
        )
        .route(
            "/api/v1/internal/files/:uuid/thumbnail",
            get(files::get_file_thumbnail),
        )
        .route(
            "/api/v1/internal/files/:uuid/rotate",
            post(files::rotate_image_file),
        )
        .route(
            "/api/v1/internal/files/:uuid/metadata/rich",
            get(media_meta::get_rich_metadata).post(media_meta::post_rich_metadata),
        )
        .route(
            "/api/v1/internal/files/:uuid/metadata/ocr",
            get(media_meta::get_ocr_metadata),
        )
        .route(
            "/api/v1/internal/files/:uuid/metadata/transcription",
            get(media_meta::get_transcription).post(media_meta::post_transcription),
        )
        .route(
            "/api/v1/internal/files/:uuid/metadata/transcription/fresh",
            get(media_meta::get_fresh_transcription),
        )
        .route(
            "/api/v1/internal/files/:uuid/metadata/frame-captions",
            post(media_meta::post_frame_captions),
        )
        .route(
            "/api/v1/internal/files/:uuid/metadata/frame-captions/fresh",
            get(media_meta::get_fresh_frame_captions),
        )
        .route(
            "/api/v1/internal/files/:uuid/metadata/image-caption",
            post(media_meta::post_image_caption),
        )
        .route(
            "/api/v1/internal/files/:uuid/metadata/image-caption/fresh",
            get(media_meta::get_fresh_image_caption),
        )
        .route(
            "/api/v1/internal/files/:uuid/subtitles",
            get(media_meta::get_subtitles),
        )
        .route(
            "/api/v1/internal/files/:uuid/metadata/media",
            get(media_meta::get_media_metadata),
        )
        .route(
            "/api/v1/internal/media-metadata/search",
            post(media_meta::search_media_metadata),
        )
        // POST only: the GET variant filtered visibility *after* LIMIT/OFFSET,
        // so pages came back short and page boundaries dropped rows. No client
        // ever used it — every caller posts the search payload, which pages
        // correctly (remaining.md W-5).
        .route(
            "/api/v1/internal/photos/assets",
            post(photos::search_assets),
        )
        // The one photo search: the image vector, the caption/OCR vectors and
        // the lexical index, fused by rank, then the filter bar as SQL. It
        // replaced `/photos/semantic-search`, which reached only the caption
        // vectors, returned at most 60 rows and could not page.
        .route(
            "/api/v1/internal/photos/search",
            post(photos::search_unified::search_photos),
        )
        .route("/api/v1/internal/photos/summary", get(photos::get_summary))
        .route(
            "/api/v1/internal/photos/albums",
            get(photos::list_albums).post(photos::create_album),
        )
        .route(
            "/api/v1/internal/photos/albums/:id",
            get(photos::get_album)
                .patch(photos::patch_album)
                .delete(photos::delete_album),
        )
        .route(
            "/api/v1/internal/photos/albums/:id/items",
            post(photos::add_album_items).delete(photos::remove_album_items),
        )
        .route(
            "/api/v1/internal/photos/albums/:id/cover",
            put(photos::set_album_cover),
        )
        .route(
            "/api/v1/internal/photos/cameras",
            get(photos::list_camera_options),
        )
        .route(
            "/api/v1/internal/photos/places",
            get(photos::list_place_options),
        )
        .route(
            "/api/v1/internal/photos/directories",
            get(photos::list_directories),
        )
        .route(
            "/api/v1/internal/photos/index-settings",
            get(photos::get_index_settings).patch(photos::patch_index_settings),
        )
        // The media-job gate, lent to the index worker (PA-203).
        .route("/api/v1/internal/media-jobs/acquire", post(media_jobs::acquire))
        .route("/api/v1/internal/media-jobs/heartbeat", post(media_jobs::heartbeat))
        .route("/api/v1/internal/media-jobs/release", post(media_jobs::release))
        .route(
            "/api/v1/internal/photos/events",
            get(photos::stream_photo_events),
        )
        .route(
            "/api/v1/internal/photos/assets/by-file/:uuid",
            get(photos::get_asset_by_file_uuid),
        )
        // Which moments the vision model should describe. Internal: the RAG
        // worker asks before it samples, so the expensive pass follows the
        // cheap one instead of a fixed interval.
        .route(
            "/api/v1/internal/photos/assets/by-file/:uuid/caption-frames",
            get(photos::search_unified::caption_frames),
        )
        .route("/api/v1/internal/photos/assets/:id", get(photos::get_asset))
        .route(
            "/api/v1/internal/photos/assets/:id/preview",
            get(photos::preview_asset),
        )
        .route(
            "/api/v1/internal/photos/assets/:id/high-quality",
            get(photos::high_quality_asset),
        )
        .route(
            "/api/v1/internal/photos/assets/:id/preview/regenerate",
            post(photos::regenerate_asset_preview),
        )
        .route(
            "/api/v1/internal/photos/assets/:id/reindex",
            post(photos::reindex_asset),
        )
        .route(
            "/api/v1/internal/photos/assets/:id/index-result",
            post(photos::apply_asset_index_result),
        )
        .route(
            "/api/v1/internal/photos/people",
            get(photos::list_people).post(photos::create_person),
        )
        .route(
            "/api/v1/internal/photos/people/:id",
            axum::routing::patch(photos::patch_person),
        )
        .route(
            "/api/v1/internal/photos/people/:id/merge",
            post(photos::merge_person),
        )
        .route(
            "/api/v1/internal/photos/person-groups",
            get(photos::list_person_groups).post(photos::create_person_group),
        )
        .route(
            "/api/v1/internal/photos/person-groups/:id",
            axum::routing::patch(photos::patch_person_group).delete(photos::delete_person_group),
        )
        .route(
            "/api/v1/internal/photos/person-groups/:id/members/move",
            post(photos::move_people_to_person_group),
        )
        .route(
            "/api/v1/internal/photos/person-groups/members/unassign",
            post(photos::unassign_people_from_person_groups),
        )
        .route(
            "/api/v1/internal/photos/face-clusters",
            get(photos::list_face_clusters),
        )
        .route(
            "/api/v1/internal/photos/face-clusters/:id/person",
            post(photos::assign_cluster_to_person),
        )
        .route(
            "/api/v1/internal/photos/face-clusters/:id/faces",
            get(photos::list_cluster_faces),
        )
        .route(
            "/api/v1/internal/photos/face-clusters/merge",
            post(photos::merge_face_clusters),
        )
        .route(
            "/api/v1/internal/photos/face-clusters/split",
            post(photos::split_faces),
        )
        .route(
            "/api/v1/internal/photos/faces/:id/move",
            post(photos::move_face),
        )
        .route(
            "/api/v1/internal/photos/faces/:id/ignore",
            post(photos::ignore_face),
        )
        .route(
            "/api/v1/internal/photos/faces/:id/not-a-face",
            post(photos::mark_not_a_face),
        )
        .route(
            "/api/v1/internal/photos/faces/:id/confirm",
            post(photos::confirm_face),
        )
        .route(
            "/api/v1/internal/photos/faces/:id/thumbnail",
            get(photos::get_face_thumbnail),
        )
        .route(
            "/api/v1/internal/photos/similarity/groups",
            get(photos::list_similarity_groups),
        )
        .route(
            "/api/v1/internal/photos/similarity/groups/:id",
            axum::routing::patch(photos::patch_similarity_group),
        )
        .route(
            "/api/v1/internal/files/:uuid/sqlite/tables",
            get(db::list_tables),
        )
        .route(
            "/api/v1/internal/files/:uuid/sqlite/tables/:table/content",
            get(db::get_table_data),
        )
        .route(
            "/api/v1/internal/fs/directories",
            post(files::create_directory),
        )
        .route(
            "/api/v1/internal/fs/upload",
            post(upload::upload_file).layer(DefaultBodyLimit::max(BODY_LIMIT_FILE)),
        )
        .route(
            "/api/v1/internal/fs/upload/dirs",
            post(upload::create_upload_dirs),
        )
        // New routes
        .route("/api/v1/internal/fs/upload/init", post(upload::upload_init))
        .route(
            "/api/v1/internal/fs/upload/chunk/:upload_id",
            // Chunks are 10 MB (web) and 4 MB (mobile). The handler streams
            // the body to the session's directory after the session's owner
            // is known, and holds it to `upload::chunk_body_limit` itself
            // (SD-9); this layer is only the ceiling the route has always had.
            post(upload::upload_chunk).layer(DefaultBodyLimit::max(BODY_LIMIT_LARGE_JSON)),
        )
        .route(
            "/api/v1/internal/fs/upload/finish/:upload_id",
            post(upload::upload_finish),
        )
        .route("/api/v1/internal/fs/files/:ino", delete(files::delete_file))
        .route(
            "/api/v1/internal/files/batch-move",
            post(files::batch_move_files),
        )
        .route(
            "/api/v1/internal/files/batch-copy",
            post(files::batch_copy_files),
        )
        .route(
            "/api/v1/internal/files/:ino/rename",
            post(files::rename_file),
        )
        .route(
            "/api/v1/internal/files/:ino/link-status",
            get(files::get_link_status),
        )
        .route("/api/v1/internal/files/:ino/acl", put(files::update_acl))
        .route("/api/v1/internal/tasks", post(tasks::enqueue_task))
        .route("/api/v1/internal/tasks/claim", post(tasks::claim_task))
        .route(
            "/api/v1/internal/tasks/complete",
            post(tasks::complete_task),
        )
        .route("/api/v1/internal/tasks/fail", post(tasks::fail_task))
        .route("/api/v1/internal/tasks/release", post(tasks::release_task))
        .route(
            "/api/v1/internal/tasks/heartbeat",
            post(tasks::heartbeat_tasks),
        )
        .route(
            "/api/v1/internal/tasks/slots/acquire",
            post(tasks::acquire_queue_slot),
        )
        .route(
            "/api/v1/internal/tasks/slots/release",
            post(tasks::release_queue_slot),
        )
        .route(
            "/api/v1/internal/tasks/priority",
            get(tasks::get_queue_priority),
        )
        .route(
            "/api/v1/internal/tasks/gpu-yield",
            post(tasks::set_gpu_yield),
        )
        .route(
            "/api/v1/internal/tasks/spawn-children",
            post(tasks::spawn_children),
        )
        .route(
            "/api/v1/internal/tasks/worker-reset",
            post(tasks::reset_worker),
        )
        .route(
            "/api/v1/internal/tasks/complete-child",
            post(tasks::complete_child_task),
        )
        .route(
            "/api/v1/internal/tasks/results",
            get(tasks::get_child_results),
        )
        .route(
            "/api/v1/internal/tasks/pending",
            get(tasks::get_pending_tasks),
        )
        .route(
            "/api/v1/internal/tasks/status",
            get(tasks::get_queue_status),
        )
        .route("/api/v1/internal/tasks/events", get(tasks::task_events))
        .route(
            "/api/v1/internal/logs",
            get(logs::get_logs).post(logs::post_log),
        )
        .route("/api/v1/internal/logs/events", get(logs::stream_logs))
        .route("/api/v1/internal/user/info", get(get_user_info))
        .route("/api/v1/internal/smb/status", get(smb::get_status))
        .route("/api/v1/internal/smb/enable", post(smb::enable))
        // The dashboard's (admin only): pool paths, internal URLs and the
        // probes' error text are not for every user (SR-51). disk-usage is
        // walked per user and stays open.
        .route(
            "/api/v1/internal/system/stats",
            get(system::get_system_stats)
                .layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        .route(
            "/api/v1/internal/system/disk-usage",
            get(system::get_disk_usage),
        )
        // Log one user out everywhere (SC-33).
        .route(
            "/api/v1/internal/admin/sessions/:uid",
            delete(auth::end_user_sessions)
                .layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        .route(
            "/api/v1/internal/system/office-status",
            get(system::get_office_status)
                .layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        .route(
            "/api/v1/internal/system/services",
            get(service_health::get_service_health)
                .layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        .route(
            "/api/v1/internal/system/speed-test",
            get(system::get_speed_test),
        )
        .route("/api/v1/internal/fs/events", get(system::stream_events))
        .route(
            "/api/v1/internal/files/:uuid/summary/events",
            get(system::stream_summary_events),
        )
        .route(
            "/api/v1/internal/files/:uuid/summary/push",
            post(system::push_summary_event),
        )
        .route("/api/v1/internal/convert", post(convert::convert_media))
        .route(
            "/api/v1/internal/convert/capabilities",
            get(convert::get_capabilities),
        )
        .route(
            "/api/v1/internal/media/capabilities",
            get(media::get_capabilities),
        )
        .route(
            "/api/v1/internal/convert/activity",
            get(convert::get_activity),
        )
        .route(
            "/api/v1/internal/convert/jobs/:job_id",
            get(convert::get_job_status).delete(convert::cancel_job),
        )
        .route(
            "/api/v1/internal/convert/jobs/:job_id/download",
            get(convert::download_job_result),
        )
        .route(
            "/api/v1/internal/config",
            get(config::get_config).patch(config::update_config),
        )
        .route(
            "/api/v1/internal/ai/worker-config",
            get(config::get_ai_worker_config),
        )
        .route(
            "/api/v1/internal/config/favicon",
            post(upload_branding_favicon),
        )
        .merge(crate::bootstrap::google_oauth::runtime_start_router())
        // Images and documents ride in the message as data URLs (24 MiB of
        // binaries at most, 4/3 of that once encoded).
        // Stops the caller's running turn (PA-194).
        .route("/api/v1/internal/ai/chat/stop", post(ai_chat::stop))
        .route(
            "/api/v1/internal/ai/chat",
            post(ai_chat::chat).layer(DefaultBodyLimit::max(BODY_LIMIT_LARGE_JSON)),
        )
        .route(
            "/api/v1/internal/ai/chat/activity",
            post(ai_chat::chat_activity),
        )
        .route(
            "/api/v1/internal/ai/chat/sessions",
            get(ai_chat::list_sessions).post(ai_chat::create_session),
        )
        .route(
            "/api/v1/internal/ai/chat/sessions/:session_id",
            get(ai_chat::get_session)
                .patch(ai_chat::update_session)
                .delete(ai_chat::delete_session),
        )
        .route(
            "/api/v1/internal/ai/chat/sessions/:session_id/truncate",
            post(ai_chat::truncate_session),
        )
        .route(
            "/api/v1/internal/ai/chat/search",
            get(ai_chat::search_sessions),
        )
        // Join a turn that is still running, from its first event.
        .route(
            "/api/v1/internal/ai/chat/sessions/:session_id/stream",
            get(ai_chat::follow_turn),
        )
        // Flat, not under the session: the id is a uuid the store resolves
        // to its owner, so naming the session again would only be a second
        // thing to keep in step.
        .route(
            "/api/v1/internal/ai/chat/attachments/:attachment_id",
            get(ai_chat::get_attachment),
        )
        // Audio / video for the next message. The upload enforces its own
        // size cap while streaming (AI_CHAT_MEDIA_ATTACHMENT_MAX_BYTES), so
        // the router-wide body limit is lifted for this route only.
        .route(
            "/api/v1/internal/ai/chat/uploads",
            post(ai_chat::upload_media).layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/api/v1/internal/ai/chat/uploads/:upload_id",
            get(ai_chat::upload_media_status),
        )
        .route(
            "/api/v1/internal/ai/operations/execute",
            post(ai_chat::execute_operation),
        )
        .route("/api/v1/internal/ai/status", get(ai_chat::status))
        .route(
            "/api/v1/internal/ai/image-upscale",
            post(ai::proxy_image_upscale_start),
        )
        .route(
            "/api/v1/internal/ai/image-upscale/capabilities",
            get(ai::proxy_image_upscale_capabilities),
        )
        .route(
            "/api/v1/internal/ai/image-upscale/activity",
            get(ai::proxy_image_upscale_activity),
        )
        .route(
            "/api/v1/internal/ai/image-upscale/jobs/:job_id",
            get(ai::proxy_image_upscale_job).delete(ai::proxy_image_upscale_cancel),
        )
        .route(
            "/api/v1/internal/ai/image-upscale/jobs/:job_id/events",
            get(ai::proxy_image_upscale_job_events),
        )
        .route(
            "/api/v1/internal/ai/image-upscale/jobs/:job_id/download",
            get(ai::proxy_image_upscale_download),
        )
        .route("/api/v1/internal/ai/summary/:uuid", get(ai::proxy_summary))
        .route(
            "/api/v1/internal/ai/transcript/:uuid",
            get(ai::proxy_transcript),
        )
        .route(
            "/api/v1/internal/wopi/token/:uuid",
            get(wopi::issue_wopi_token),
        )
        .merge(pages::internal_router().with_state(state.clone()))
        // WebDAV reads its own bodies: PUT streams to disk with no cap (a
        // filesystem has none), everything else is XML read up to
        // `webdav::XML_BODY_LIMIT` (PA-46).
        .route("/dav", any(webdav::handle).layer(DefaultBodyLimit::disable()))
        .route("/dav/", any(webdav::handle).layer(DefaultBodyLimit::disable()))
        .route("/dav/*path", any(webdav::handle).layer(DefaultBodyLimit::disable()))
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
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            auth_middleware,
        ))
        .route(
            "/browser/dist/cool.html",
            any(system::proxy_collabora_cool_html).layer(DefaultBodyLimit::max(BODY_LIMIT_PUBLIC)),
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
        // Shares (Public) - These bypass auth_middleware completely
        .merge(crate::bootstrap::google_oauth::callback_router())
        // Unauthenticated: small bodies only (the share upload route sets its
        // own). The layer on each router is inside the app-wide one, so it
        // is the one that applies (PA-13).
        .merge(
            config::public_router()
                .layer(DefaultBodyLimit::max(BODY_LIMIT_PUBLIC))
                .with_state(state.clone()),
        )
        .merge(
            public_branding_router()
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
        .layer(DefaultBodyLimit::max(BODY_LIMIT_DEFAULT))
        // An answer that names no cache rule of its own is private (SE-26).
        .layer(axum::middleware::from_fn(default_cache_control))
        .layer(build_cors_layer())
        .layer(axum::middleware::from_fn(webdav_options_middleware))
        // Outermost: every route sees the client address it decided (SC-31).
        .layer(axum::middleware::from_fn(util::resolve_client_address))
        .with_state(state)
}

/// Cache-Control for an answer that sets none (SE-26). What a login decides
/// (a file body, a WOPI token, any JSON of /api/v1/internal) used to leave
/// with no directive, and `files/:uuid/:filename` ignores its last segment, so
/// a cache in front that keeps by URL (a `.css` ending, say) could hand one
/// user's answer to a visitor with no cookie. `private` keeps it out of any
/// shared cache; `no-cache` lets the browser keep a copy only after asking
/// again. A handler that sets its own (the thumbnails, the chat attachments,
/// `no-store` on a password page) is left as it is. The shares and the pages
/// set `private, no-store` themselves where the answer depends on a password
/// or an expiry (SE-25, SE-27).
pub(crate) const CACHE_PRIVATE_REVALIDATE: &str = "private, no-cache";

async fn default_cache_control(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let mut response = next.run(req).await;
    if !response.headers().contains_key(axum::http::header::CACHE_CONTROL) {
        response.headers_mut().insert(
            axum::http::header::CACHE_CONTROL,
            axum::http::HeaderValue::from_static(CACHE_PRIVATE_REVALIDATE),
        );
    }
    response
}

async fn webdav_options_middleware(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    if req.method() == axum::http::Method::OPTIONS && req.uri().path().starts_with("/dav") {
        return webdav::options_response();
    }
    next.run(req).await
}

async fn get_user_info(
    headers: axum::http::HeaderMap,
    State(state): axum::extract::State<Arc<ApiState>>,
) -> impl IntoResponse {
    let Some(uid) = util::try_extract_uid(&headers) else {
        return axum::http::StatusCode::UNAUTHORIZED.into_response();
    };

    let is_admin = state.is_admin_uid(uid);
    let username = users::get_user_by_uid(uid)
        .map(|u| u.name().to_string_lossy().into_owned())
        .unwrap_or_else(|| format!("UID {}", uid));

    Json(serde_json::json!({
        "uid": uid,
        "username": username,
        "is_admin": is_admin
    }))
    .into_response()
}

pub fn public_branding_router() -> Router<Arc<ApiState>> {
    Router::new().route("/api/v1/public/branding/:name", get(get_branding_asset))
}

async fn get_branding_asset(
    State(state): State<Arc<ApiState>>,
    AxumPath(name): AxumPath<String>,
) -> impl IntoResponse {
    match branding::read_asset_response(&state.branding_assets, &name).await {
        Ok(response) => response,
        Err((status, message)) => (status, message).into_response(),
    }
}

async fn upload_branding_favicon(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<ApiState>>,
    mut multipart: Multipart,
) -> impl IntoResponse {
    let uid = crate::api::util::extract_uid(&headers);
    if !state.is_admin_uid(uid) {
        return (
            axum::http::StatusCode::FORBIDDEN,
            "Admin privileges required",
        )
            .into_response();
    }

    let mut image_bytes: Option<Vec<u8>> = None;
    loop {
        let next_field = match multipart.next_field().await {
            Ok(field) => field,
            Err(e) => {
                return (
                    axum::http::StatusCode::BAD_REQUEST,
                    format!("Failed to read favicon upload: {}", e),
                )
                    .into_response()
            }
        };
        let Some(mut field) = next_field else {
            break;
        };

        if field.name().unwrap_or("") != "file" {
            continue;
        }

        let mut bytes = Vec::new();
        loop {
            match field.chunk().await {
                Ok(Some(chunk)) => bytes.extend_from_slice(&chunk),
                Ok(None) => break,
                Err(e) => {
                    return (
                        axum::http::StatusCode::BAD_REQUEST,
                        format!("Failed to read favicon upload: {}", e),
                    )
                        .into_response()
                }
            }
        }
        image_bytes = Some(bytes);
        break;
    }

    let Some(bytes) = image_bytes else {
        return (axum::http::StatusCode::BAD_REQUEST, "No file field found").into_response();
    };

    match state.branding_assets.update_from_source(bytes).await {
        Ok(result) => axum::response::Json(serde_json::json!({
            "updated_at_ms": result.updated_at_ms
        }))
        .into_response(),
        Err(message) => (axum::http::StatusCode::BAD_REQUEST, message).into_response(),
    }
}

fn ldap_escape_dn_value(value: &str) -> String {
    let mut escaped = String::new();
    for (idx, ch) in value.chars().enumerate() {
        match ch {
            ',' | '+' | '"' | '\\' | '<' | '>' | ';' | '=' => {
                escaped.push('\\');
                escaped.push(ch);
            }
            '#' if idx == 0 => escaped.push_str("\\#"),
            _ => escaped.push(ch),
        }
    }
    if escaped.ends_with(' ') {
        escaped.pop();
        escaped.push_str("\\ ");
    }
    escaped
}

fn authentik_ldap_config() -> Option<(String, String)> {
    let ldap_uri =
        env_optional_string("SSSD_LDAP_URI").unwrap_or_else(|| "ldap://127.0.0.1:389".to_string());
    let base_dn = env_optional_string("AUTHENTIK_LDAP_BASE_DN")
        .or_else(|| env_optional_string("SSSD_LDAP_SEARCH_BASE"))
        .unwrap_or_else(|| "DC=rag,DC=local".to_string());
    Some((ldap_uri, base_dn))
}

fn uid_from_ldap_entry(attrs: &std::collections::HashMap<String, Vec<String>>) -> Option<u32> {
    attrs
        .get("uidNumber")
        .and_then(|values| values.first())
        .and_then(|value| value.parse::<u32>().ok())
}

struct WebdavAuthCacheEntry {
    uid: u32,
    expires_at: std::time::Instant,
}

/// Successful WebDAV Basic-auth results, keyed by a salted fingerprint of the
/// credentials (see `smb::credential_fingerprint`; never the password itself).
/// WebDAV clients send the same credentials on every PROPFIND/GET, and binding
/// to Authentik's LDAP outpost for each of them makes Authentik the bottleneck.
fn webdav_auth_cache() -> &'static std::sync::Mutex<
    std::collections::HashMap<[u8; 32], WebdavAuthCacheEntry>,
> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<[u8; 32], WebdavAuthCacheEntry>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// How long a verified WebDAV credential stays valid without re-binding.
/// `FS_WEBDAV_AUTH_CACHE_SECONDS=0` disables the cache. A password change in
/// Authentik is therefore honoured within this window at the latest.
fn webdav_auth_cache_ttl() -> std::time::Duration {
    static TTL: std::sync::OnceLock<std::time::Duration> = std::sync::OnceLock::new();
    *TTL.get_or_init(|| {
        let seconds = crate::common::env::env_u64("FS_WEBDAV_AUTH_CACHE_SECONDS", 60);
        std::time::Duration::from_secs(seconds)
    })
}

/// Why a WebDAV login did not give a uid.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WebdavLoginFailure {
    /// The directory said no (wrong password, unknown name), or the name is
    /// not an account that may be logged in as (SR-8). Counted.
    Rejected,
    /// The directory could not be asked: down, or slower than
    /// `WEBDAV_LDAP_TIMEOUT`. Not counted, so an outage does not leave
    /// everybody locked out once it is over.
    Unavailable,
    /// Too many failures from this client or for this name; the directory
    /// was not asked (SR-9).
    Throttled { retry_after_secs: u64 },
}

/// Failed WebDAV logins allowed per client address in the window of
/// `common::util` (5 minutes): the same budget as a share's password.
const WEBDAV_MAX_FAILURES_PER_CLIENT: u32 = crate::common::util::PASSWORD_MAX_ATTEMPTS;
/// Failed logins allowed per user name in the window, from every client
/// together: what caps a guesser spread over many addresses. Low, because
/// the password is the user's SSO password; reaching it shuts that user out
/// of WebDAV until the window ends, not out of the Web UI.
const WEBDAV_MAX_FAILURES_PER_USER: u32 = 30;
/// How long one step with the directory (connect, bind, search) may take.
/// Without it a silent LDAP server held a blocking thread per request.
const WEBDAV_LDAP_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// The client's, the name's, and the two together.
fn webdav_attempt_keys(username: &str, client: &str) -> (String, String, String) {
    let name: String = username.trim().to_lowercase().chars().take(256).collect();
    (
        format!("webdav-client:{client}"),
        format!("webdav-user:{name}"),
        format!("webdav-client-user:{client}:{name}"),
    )
}

/// A WebDAV (or SMB-enable) password check with the directory, counted
/// against the client address and the user name (security-review-2026-10-06.md
/// SR-9): past either budget it answers `Throttled` without asking LDAP, so
/// the SSO password cannot be guessed online through /dav. Blocking.
pub(crate) fn webdav_login(
    username: &str,
    password: &str,
    client: &str,
) -> Result<u32, WebdavLoginFailure> {
    webdav_login_verified(username, password, client).map(|(uid, _)| uid)
}

/// `webdav_login`, and whether the directory itself checked this password
/// just now. A success the cache answered is `false`: the password may be one
/// that was changed since, so it must not be copied anywhere (SE-28).
pub(crate) fn webdav_login_verified(
    username: &str,
    password: &str,
    client: &str,
) -> Result<(u32, bool), WebdavLoginFailure> {
    let verified = std::cell::Cell::new(false);
    let uid = webdav_login_with(username, password, client, |name, secret| {
        let (uid, by_directory) = authenticate_webdav_with_authentik(name, secret)?;
        verified.set(by_directory);
        Ok(uid)
    })?;
    Ok((uid, verified.get()))
}

/// A login that is with the directory, for the same credentials from the same
/// client to wait for (SE-74).
struct WebdavFlight {
    done: std::sync::Mutex<Option<Result<u32, WebdavLoginFailure>>>,
    ready: std::sync::Condvar,
}

type WebdavFlightKey = (String, [u8; 32]);

fn webdav_flights() -> &'static std::sync::Mutex<std::collections::HashMap<WebdavFlightKey, Arc<WebdavFlight>>> {
    static FLIGHTS: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<WebdavFlightKey, Arc<WebdavFlight>>>,
    > = std::sync::OnceLock::new();
    FLIGHTS.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// The login that goes to the directory for its credentials. It hands its
/// answer to the logins that waited, also when it is dropped without one (a
/// panic): they then answer `Unavailable`, which counts against nobody.
struct WebdavFlightLeader {
    key: WebdavFlightKey,
    flight: Arc<WebdavFlight>,
    finished: bool,
}

impl WebdavFlightLeader {
    fn finish(mut self, result: Result<u32, WebdavLoginFailure>) -> Result<u32, WebdavLoginFailure> {
        self.publish(result);
        result
    }

    fn publish(&mut self, result: Result<u32, WebdavLoginFailure>) {
        self.finished = true;
        if let Ok(mut flights) = webdav_flights().lock() {
            flights.remove(&self.key);
        }
        if let Ok(mut done) = self.flight.done.lock() {
            *done = Some(result);
        }
        self.flight.ready.notify_all();
    }
}

impl Drop for WebdavFlightLeader {
    fn drop(&mut self) {
        if !self.finished {
            self.publish(Err(WebdavLoginFailure::Unavailable));
        }
    }
}

/// The longest a login waits for the one with the directory for the same
/// credentials: past a few steps of `WEBDAV_LDAP_TIMEOUT` it has failed to
/// answer, and the waiting login says so.
const WEBDAV_FLIGHT_MAX_WAIT: std::time::Duration = std::time::Duration::from_secs(30);

/// A WebDAV login for credentials that another login from the same client is
/// already checking waits for that one's answer instead of being counted and
/// checked again (SE-74). It is the same guess: it adds nothing for a
/// guesser, and a client that opens many connections with one right password
/// before the cache is warm (a sync tool's transfers, a NAT in front of
/// several users) would otherwise be throttled by its own attempts in flight.
fn webdav_login_with(
    username: &str,
    password: &str,
    client: &str,
    authenticate: impl FnOnce(&str, &str) -> Result<u32, WebdavLoginFailure>,
) -> Result<u32, WebdavLoginFailure> {
    if username.trim().is_empty() || password.is_empty() {
        return Err(WebdavLoginFailure::Rejected);
    }
    let key = (client.to_string(), smb::credential_fingerprint(username, password));
    let flight = Arc::new(WebdavFlight {
        done: std::sync::Mutex::new(None),
        ready: std::sync::Condvar::new(),
    });
    let waiting_for = match webdav_flights().lock() {
        Ok(mut flights) => match flights.get(&key) {
            Some(ahead) => Some(ahead.clone()),
            None => {
                flights.insert(key.clone(), flight.clone());
                None
            }
        },
        // A table that cannot be trusted does not wait: every login counts.
        Err(_) => None,
    };
    if let Some(ahead) = waiting_for {
        let waited = ahead.done.lock().ok().and_then(|done| {
            ahead
                .ready
                .wait_timeout_while(done, WEBDAV_FLIGHT_MAX_WAIT, |done| done.is_none())
                .ok()
                .and_then(|(done, _)| *done)
        });
        return waited.unwrap_or(Err(WebdavLoginFailure::Unavailable));
    }
    let leader = WebdavFlightLeader { key, flight, finished: false };
    let result = webdav_login_counted(username, password, client, authenticate);
    leader.finish(result)
}

fn webdav_login_counted(
    username: &str,
    password: &str,
    client: &str,
    authenticate: impl FnOnce(&str, &str) -> Result<u32, WebdavLoginFailure>,
) -> Result<u32, WebdavLoginFailure> {
    use crate::common::util::{
        clear_password_attempts, failed_password_count, forgive_failed_passwords, reserve_password_attempt,
    };
    if username.trim().is_empty() || password.is_empty() {
        return Err(WebdavLoginFailure::Rejected);
    }
    // Before the cache too: a cached password answered while the budget was
    // spent would tell a guesser which guess was right.
    let (client_key, user_key, pair_key) = webdav_attempt_keys(username, client);
    // The attempt is counted against the three keys before the directory is
    // asked (SE-74), so logins that arrive together cannot all pass a count
    // that none of them has added to yet.
    let mut attempt = reserve_password_attempt(&[
        (&client_key, Some(WEBDAV_MAX_FAILURES_PER_CLIENT)),
        (&user_key, Some(WEBDAV_MAX_FAILURES_PER_USER)),
        (&pair_key, None),
    ])
    .map_err(|retry_after_secs| WebdavLoginFailure::Throttled { retry_after_secs })?;
    attempt.start_check();
    let result = authenticate(username, password);
    match result {
        // A success takes back the failures this client made for this name
        // only: the right user's slips before the right password, which
        // behind a NAT would otherwise lock out everyone there. It used to
        // clear the client's whole count, so a guesser with an account of
        // their own reset it with their own password every few tries and
        // sprayed everyone's at the per-name rate (security-review-2026-10-07.md
        // SC-28). Other names' failures stay until the window ends. The
        // name's own count takes back this attempt alone; the pair's count
        // (which holds it too) is what the client gets back.
        Ok(_) => {
            attempt.give_back(&[&user_key]);
            forgive_failed_passwords(&client_key, failed_password_count(&pair_key));
            clear_password_attempts(&pair_key);
        }
        Err(WebdavLoginFailure::Rejected) => attempt.keep(),
        // An outage counts against nobody.
        Err(_) => attempt.give_back_all(),
    }
    result
}

/// The uid of a verified WebDAV login, and whether the directory answered it
/// (`false` when it came from the cache).
fn authenticate_webdav_with_authentik(username: &str, password: &str) -> Result<(u32, bool), WebdavLoginFailure> {
    cached_authentication(
        username,
        password,
        webdav_auth_cache_ttl(),
        authenticate_webdav_uncached,
    )
}

/// Counts the `forget_webdav_logins_of` calls, and `WEBDAV_FORGOTTEN_AT` holds
/// which count was the last one for each uid. A login that was already asking
/// the directory when its user's sessions ended is the one whose count is
/// below that: its answer is neither cached nor mirrored into Samba, since the
/// password it checked may be the one that was changed (SE-28). Per uid, so
/// another user's logout does not take a login's answer away.
static WEBDAV_AUTH_SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn webdav_forgotten_at() -> &'static std::sync::Mutex<std::collections::HashMap<u32, u64>> {
    static FORGOTTEN: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<u32, u64>>> =
        std::sync::OnceLock::new();
    FORGOTTEN.get_or_init(|| std::sync::Mutex::new(std::collections::HashMap::new()))
}

/// Whether the sessions of `uid` were ended by force after `since`, a value of
/// `WEBDAV_AUTH_SEQUENCE` read before the directory was asked.
fn webdav_logins_forgotten_since(uid: u32, since: u64) -> bool {
    webdav_forgotten_at().lock().map_or(true, |forgotten| forgotten.get(&uid).is_some_and(|at| *at > since))
}

fn cached_authentication(
    username: &str,
    password: &str,
    ttl: std::time::Duration,
    uncached: impl FnOnce(&str, &str) -> Result<u32, WebdavLoginFailure>,
) -> Result<(u32, bool), WebdavLoginFailure> {
    if ttl.is_zero() {
        let since = WEBDAV_AUTH_SEQUENCE.load(std::sync::atomic::Ordering::SeqCst);
        let uid = uncached(username, password)?;
        return Ok((uid, !webdav_logins_forgotten_since(uid, since)));
    }
    let fingerprint = smb::credential_fingerprint(username, password);
    let now = std::time::Instant::now();
    if let Ok(cache) = webdav_auth_cache().lock() {
        if let Some(entry) = cache.get(&fingerprint) {
            if entry.expires_at > now {
                return Ok((entry.uid, false));
            }
        }
    }
    let since = WEBDAV_AUTH_SEQUENCE.load(std::sync::atomic::Ordering::SeqCst);
    let uid = uncached(username, password)?;
    if let Ok(mut cache) = webdav_auth_cache().lock() {
        // Read under the lock, as `forget_webdav_logins_of` takes it after
        // noting the logout.
        if webdav_logins_forgotten_since(uid, since) {
            return Ok((uid, false));
        }
        cache.retain(|_, entry| entry.expires_at > now);
        cache.insert(
            fingerprint,
            WebdavAuthCacheEntry {
                uid,
                expires_at: now + ttl,
            },
        );
    }
    Ok((uid, true))
}

/// Drop the cached WebDAV logins of `uid`. Called when its sessions are ended
/// by force: the cache outlives a password change by up to its TTL, and what
/// it answers for the old password is what the end of the sessions has to
/// take back (security-review-2026-10-12.md SE-28).
pub(crate) fn forget_webdav_logins_of(uid: u32) {
    let at = WEBDAV_AUTH_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
    if let Ok(mut forgotten) = webdav_forgotten_at().lock() {
        forgotten.insert(uid, at);
    }
    if let Ok(mut cache) = webdav_auth_cache().lock() {
        cache.retain(|_, entry| entry.uid != uid);
    }
}

/// A WebDAV login, with its password mirrored into Samba by `mirror` when the
/// directory itself checked it just now: not for a success the cache
/// answered, nor one a forced logout overtook (`cached_authentication`). That
/// password may be the one that was changed, and the logout took its SMB copy
/// away (SE-28). What is left is a login that passed the directory's check
/// just before a logout and whose `mirror` starts after the passdb's row was
/// removed; it is as wide as the SMB tools take to start.
fn mirror_verified_login(
    login: Result<(u32, bool), WebdavLoginFailure>,
    password: &str,
    mirror: impl FnOnce(u32, &str),
) -> Result<u32, WebdavLoginFailure> {
    if let Ok((uid, true)) = login {
        mirror(uid, password);
    }
    login.map(|(uid, _)| uid)
}

fn authenticate_webdav_uncached(username: &str, password: &str) -> Result<u32, WebdavLoginFailure> {
    let (ldap_uri, base_dn) = authentik_ldap_config().ok_or(WebdavLoginFailure::Unavailable)?;
    authenticate_with_ldap(&ldap_uri, &base_dn, username, password, WEBDAV_LDAP_TIMEOUT)
}

fn authenticate_with_ldap(
    ldap_uri: &str,
    base_dn: &str,
    username: &str,
    password: &str,
    timeout: std::time::Duration,
) -> Result<u32, WebdavLoginFailure> {
    authenticate_with_ldap_via(
        ldap_uri,
        base_dn,
        username,
        password,
        timeout,
        crate::common::directory_accounts::directory_uid_for_name,
    )
}

/// The login of `authenticate_with_ldap`, with the name-to-uid lookup of the
/// host (`directory_uid_for_name`) given by the caller so a test can stand in
/// for NSS.
///
/// The bind proves the password of the directory entry `cn=<name>`; the uid
/// the request then runs as has to be that entry's, not whatever NSS happens
/// to answer for the same string (security-review-2026-10-12.md SE-13). So the
/// name is read by NSS only as an account of exactly that name, and when NSS
/// has one, the bound entry's own uidNumber has to be the same uid. A name
/// NSS does not know takes the entry's uidNumber.
fn authenticate_with_ldap_via(
    ldap_uri: &str,
    base_dn: &str,
    username: &str,
    password: &str,
    timeout: std::time::Duration,
    resolve: impl FnOnce(&str) -> Result<u32, crate::common::directory_accounts::NameRefusal>,
) -> Result<u32, WebdavLoginFailure> {
    use crate::common::directory_accounts::{login_name_is_plain, NameRefusal};
    let unavailable = |step: &str, error: ldap3::LdapError| {
        tracing::warn!(source = "API", step, %error, "WebDAV login: the directory did not answer");
        WebdavLoginFailure::Unavailable
    };
    let name = username.trim();
    // `@`, a backslash or a control character is what sssd splits a name on
    // (and a DN reads differently): never put such a name to the directory.
    if !login_name_is_plain(name) {
        tracing::warn!(source = "API", username = name, "refused a WebDAV login whose name is not a plain account name");
        return Err(WebdavLoginFailure::Rejected);
    }
    let user_dn = format!("cn={},ou=users,{}", ldap_escape_dn_value(name), base_dn);

    let settings = ldap3::LdapConnSettings::new().set_conn_timeout(timeout);
    let mut ldap = ldap3::LdapConn::with_settings(settings, ldap_uri)
        .map_err(|error| unavailable("connect", error))?;
    let bind = ldap
        .with_timeout(timeout)
        .simple_bind(&user_dn, password)
        .map_err(|error| unavailable("bind", error))?;
    if bind.rc != 0 {
        return Err(WebdavLoginFailure::Rejected);
    }

    // The uidNumber of the entry that was bound, read over the bound connection.
    let mut bound_uid = || -> Result<Option<u32>, WebdavLoginFailure> {
        let ldap3::SearchResult(entries, result) = ldap
            .with_timeout(timeout)
            .search(&user_dn, ldap3::Scope::Base, "(objectClass=*)", vec!["uidNumber"])
            .map_err(|error| unavailable("search", error))?;
        if result.rc != 0 {
            return Err(WebdavLoginFailure::Rejected);
        }
        Ok(entries
            .into_iter()
            .map(ldap3::SearchEntry::construct)
            .find_map(|entry| uid_from_ldap_entry(&entry.attrs)))
    };
    let uid = match resolve(name) {
        Ok(host_uid) => {
            // NSS answered with the account of this very name; it has to be
            // the entry that was bound.
            if bound_uid()? != Some(host_uid) {
                tracing::warn!(
                    source = "API",
                    username = name,
                    uid = host_uid,
                    "refused a WebDAV login whose bound directory entry is not the account NSS has under that name"
                );
                return Err(WebdavLoginFailure::Rejected);
            }
            host_uid
        }
        Err(NameRefusal::NotFound) => {
            let uid = bound_uid()?.ok_or(WebdavLoginFailure::Rejected)?;
            // The range check (SR-8) the name lookup would have made.
            if !auth::directory_uid_allowed(uid) {
                tracing::warn!(
                    source = "API",
                    username = name,
                    uid,
                    "refused a WebDAV login whose directory entry has a local or system uid"
                );
                return Err(WebdavLoginFailure::Rejected);
            }
            uid
        }
        Err(refusal) => {
            // A local or system account (SR-8), an account of another name
            // reached through an alias, or a name that is not plain.
            tracing::warn!(
                source = "API",
                username = name,
                ?refusal,
                "refused a WebDAV login whose name the host does not resolve to a directory account of that name"
            );
            return Err(WebdavLoginFailure::Rejected);
        }
    };
    Ok(uid)
}

fn parse_basic_auth(headers: &axum::http::HeaderMap) -> Option<(String, String)> {
    let auth = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())?;
    let encoded = auth.strip_prefix("Basic ")?;
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .ok()?;
    let decoded = String::from_utf8(decoded).ok()?;
    let (user, password) = decoded.split_once(':')?;
    Some((user.to_string(), password.to_string()))
}

fn unauthorized_response(path: &str) -> axum::response::Response {
    if path.starts_with("/dav") {
        axum::response::Response::builder()
            .status(axum::http::StatusCode::UNAUTHORIZED)
            .header(
                axum::http::header::WWW_AUTHENTICATE,
                "Basic realm=\"RAG-System WebDAV\"",
            )
            .body(axum::body::Body::empty())
            .unwrap()
    } else {
        axum::http::StatusCode::UNAUTHORIZED.into_response()
    }
}

/// The address a WebDAV login is counted against (`util::client_ip`: the
/// proxy's last hop, or the TCP peer for a request that did not come
/// through the proxy, SC-31). A handler run without the router's layer
/// falls back to the peer itself.
fn webdav_client(req: &axum::extract::Request) -> String {
    let resolved = util::client_ip(req.headers());
    if resolved != "unknown" {
        return resolved;
    }
    req.extensions()
        .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
        .map(|info| info.0.ip().to_string())
        .unwrap_or(resolved)
}

fn webdav_throttled_response(retry_after_secs: u64) -> axum::response::Response {
    axum::response::Response::builder()
        .status(axum::http::StatusCode::TOO_MANY_REQUESTS)
        .header(axum::http::header::RETRY_AFTER, retry_after_secs.max(1).to_string())
        .body(axum::body::Body::from("Too many failed logins. Retry later."))
        .unwrap()
}

/// 403 for a request that changes something on the strength of an ambient
/// credential (the session cookie, or no-auth mode's "whoever reaches the
/// port") and did not come from this site's pages (security-review-2026-10-06.md
/// SR-87). GET, HEAD and OPTIONS change nothing. The internal tokens, WebDAV's
/// Basic and WOPI's access token are presented on purpose, so their requests
/// never get here; the public routes are outside this middleware.
fn refuse_cross_site_change(req: &axum::extract::Request) -> Option<axum::response::Response> {
    use axum::http::Method;
    if matches!(*req.method(), Method::GET | Method::HEAD | Method::OPTIONS)
        || util::request_is_from_this_site(req.headers())
    {
        return None;
    }
    tracing::warn!(
        source = "API",
        method = %req.method(),
        path = req.uri().path(),
        origin = ?req.headers().get(axum::http::header::ORIGIN),
        sec_fetch_site = ?req.headers().get("sec-fetch-site"),
        "refused a state-changing request from another origin"
    );
    Some((axum::http::StatusCode::FORBIDDEN, "Cross-origin request refused").into_response())
}

pub async fn auth_middleware(
    State(state): State<Arc<ApiState>>,
    mut req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Result<axum::response::Response, axum::response::Response> {
    // Fail closed on config-load errors: a failure to read the config must never
    // silently degrade the whole API to unauthenticated access. Only the saved
    // settings turn on the single-user no-auth mode. An empty table is not
    // "auth off": main saves the settings before serving and stops if that
    // fails, so an empty table here means they were lost, and reading it as
    // off made every request the admin (security-review-2026-10-06.md SR-47).
    let auth_enabled = match state.config_store.load() {
        Ok(Some(config)) => config.auth_enabled.unwrap_or(false),
        Ok(None) => {
            static WARN_EMPTY: std::sync::Once = std::sync::Once::new();
            WARN_EMPTY.call_once(|| {
                tracing::error!(
                    source = "API",
                    "the settings table is empty; requiring authentication"
                );
            });
            true
        }
        Err(error) => {
            tracing::error!(
                source = "API",
                %error,
                "auth config load failed; failing closed"
            );
            true
        }
    };
    // `auth_enabled` is live-patchable, so the no-auth admin grant cannot be a
    // one-shot startup read: publish the current verdict here, before any
    // branch below runs a handler, so `is_admin_uid` (API *and* FUSE) always
    // sees the state this request was routed under.
    crate::common::no_auth::set_auth_disabled(!auth_enabled);

    // Internal token shortcut (for worker / trusted backend callers). The
    // token lets the caller choose `X-User-ID`, so it is only honoured from a
    // trusted network position: not through the reverse proxy, not from a
    // public peer (remaining.md 12). A token presented from anywhere else is
    // refused outright rather than downgraded — a legitimate browser session
    // never sends this header.
    if util::internal_token_matches(req.headers(), &state) {
        let peer = req
            .extensions()
            .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
            .map(|info| info.0.ip());
        if let Err(reason) = util::internal_caller_check(req.headers(), peer) {
            tracing::warn!(
                source = "API",
                ?reason,
                method = %req.method(),
                path = req.uri().path(),
                "refused X-Internal-Token from untrusted caller"
            );
            return Err(axum::http::StatusCode::FORBIDDEN.into_response());
        }
        let user_header_is_valid = req
            .headers()
            .get("X-User-ID")
            .and_then(|h| h.to_str().ok())
            .and_then(|v| v.parse::<u32>().ok())
            .is_some();
        if !user_header_is_valid {
            req.headers_mut()
                .insert("X-User-ID", axum::http::HeaderValue::from_static("0"));
        }
        return Ok(next.run(req).await);
    }

    // AI-node token. Same network-position requirement, but deliberately not
    // an identity: the header that would choose a uid is stripped rather than
    // defaulted, and only the allowlisted paths are reachable. A compromised
    // inference node therefore gets its own config back and nothing else
    // (remaining.md 12).
    if util::ai_internal_token_matches(req.headers(), &state) {
        let peer = req
            .extensions()
            .get::<axum::extract::ConnectInfo<std::net::SocketAddr>>()
            .map(|info| info.0.ip());
        if let Err(reason) = util::internal_caller_check(req.headers(), peer) {
            tracing::warn!(
                source = "API",
                ?reason,
                method = %req.method(),
                path = req.uri().path(),
                "refused AI X-Internal-Token from untrusted caller"
            );
            return Err(axum::http::StatusCode::FORBIDDEN.into_response());
        }
        let path = req.uri().path().to_string();
        if !util::ai_token_path_allowed(&path) {
            tracing::warn!(
                source = "API",
                method = %req.method(),
                path = %path,
                "refused AI X-Internal-Token outside its allowlist"
            );
            return Err(axum::http::StatusCode::FORBIDDEN.into_response());
        }
        // Not "set to nobody": removed, so a handler that does look at the
        // caller falls to `NOBODY_UID` and fails closed instead of inheriting
        // whatever the AI node asked for.
        req.headers_mut().remove("X-User-ID");
        req.headers_mut().remove("X-User-Is-Admin");
        req.headers_mut().remove("X-Role");
        return Ok(next.run(req).await);
    }

    if !auth_enabled {
        // Only what came through Caddy: with no credential, the operator is
        // whoever reaches the port, and the backend's own port is reached by
        // every uid of this machine (an Ollama runner, an MCP server, the AI
        // services). Caddy's key is held by root and the proxy alone. No key
        // configured is no request through the proxy (SE-14).
        if req.extensions().get::<util::ThroughProxy>().is_none() {
            tracing::warn!(
                source = "API",
                method = %req.method(),
                path = req.uri().path(),
                "refused a request that did not come through the proxy (no-auth mode)"
            );
            return Err((axum::http::StatusCode::FORBIDDEN, "Not through the proxy").into_response());
        }
        // Only under this site's own name: with no credential, a page whose
        // name was pointed at this server would be the admin (SC-6). Reads
        // too, not only changes.
        if !util::host_is_this_site(req.headers()) {
            tracing::warn!(
                source = "API",
                host = ?req.headers().get(axum::http::header::HOST),
                "refused a request under a name that is not this site's (no-auth mode)"
            );
            return Err((axum::http::StatusCode::FORBIDDEN, "Host not allowed").into_response());
        }
        // Running unauthenticated is a deliberate single-user mode, but it is also
        // what a misconfigured deployment falls into. Warn loudly (once) so an
        // operator who did not intend this notices instead of silently serving the
        // whole API as the no-auth operator.
        static WARN_NO_AUTH: std::sync::Once = std::sync::Once::new();
        WARN_NO_AUTH.call_once(|| {
            tracing::warn!(
                source = "API",
                uid = crate::common::no_auth::uid(),
                "authentication is DISABLED; serving all requests without credentials, as this uid, with admin privileges, to everyone who reaches this site. Set auth_enabled=true if this is not intended."
            );
        });
        if let Ok(header_val) =
            axum::http::HeaderValue::from_str(&crate::common::no_auth::uid().to_string())
        {
            req.headers_mut().insert("X-User-ID", header_val);
        }
        // Set rather than left alone: the client's own value must not survive
        // into a handler, the way the session branch below also decides it.
        req.headers_mut().insert(
            "X-User-Is-Admin",
            axum::http::HeaderValue::from_static("true"),
        );
        req.headers_mut().remove("X-Role");
        // Nothing to steal here, but any page the operator opens — on any
        // site, since no cookie is involved — could post an upload or a form
        // as this admin.
        if let Some(refused) = refuse_cross_site_change(&req) {
            return Err(refused);
        }
        // What outlives the request (a stream, the editor's socket) is held
        // to authentication staying off (SE-30).
        let binding = crate::common::no_auth::NoAuthBinding::now();
        req.extensions_mut().insert(binding);
        let response = next.run(req).await;
        return Ok(auth::end_streams_with_no_auth(response, binding));
    }

    // Auth is enabled. Check if the path is auth-related to bypass the check.
    let path = req.uri().path();
    if path.starts_with("/dav") {
        if let Some((username, password)) = parse_basic_auth(req.headers()) {
            let client = webdav_client(&req);
            let auth_result = tokio::task::spawn_blocking(move || {
                // Authentik just verified this plaintext; mirror it into
                // Samba so the same credentials keep working over SMB.
                // The account is the login's uid's own name, not the
                // string typed (SE-13). Only when the directory checked it
                // (SE-28).
                mirror_verified_login(
                    webdav_login_verified(&username, &password, &client),
                    &password,
                    smb::sync_after_webdav_auth,
                )
            })
            .await
            .unwrap_or(Err(WebdavLoginFailure::Unavailable));
            if let Err(WebdavLoginFailure::Throttled { retry_after_secs }) = auth_result {
                return Err(webdav_throttled_response(retry_after_secs));
            }
            if let Ok(uid) = auth_result {
                if let Ok(header_val) = axum::http::HeaderValue::from_str(&uid.to_string()) {
                    req.headers_mut().insert("X-User-ID", header_val);
                    req.headers_mut().insert(
                        "X-User-Is-Admin",
                        axum::http::HeaderValue::from_static("false"),
                    );
                    return Ok(next.run(req).await);
                }
            }
        }
        // WebDAV clients authenticate with Basic only. The session cookie is
        // not accepted here: a browser sends it on any top-level navigation
        // to /dav/..., which would let a shared HTML file open in the app's
        // origin with the viewer's session behind it.
        return Err(unauthorized_response(path));
    }

    // `/api/auth/*` is the OIDC login flow itself; `/api/wopi/*` is Collabora's
    // callback and validates its own signed access_token per request.
    if path.starts_with("/api/auth/") || path.starts_with("/api/wopi/") {
        return Ok(next.run(req).await);
    }

    // Try extracting session cookie from PrivateCookieJar (encrypted)
    let jar = PrivateCookieJar::from_headers(req.headers(), state.cookie_key.clone());
    if let Some(cookie) = jar.get(auth::COOKIE_SESSION.name()) {
        // The cookie names a session row; a logout deleted it (SR-48).
        if let Some((session, mut binding)) = auth::resolve_session_binding(&state, cookie.value()) {
            // Mirror the session's admin claim into the process-wide set. This
            // does NOT consult the IdP: a role revoked there is only noticed
            // when the session is re-issued, which is why admin sessions have
            // the short `FS_ADMIN_SESSION_MAX_AGE_SECONDS` lifetime (see
            // `auth::admin_session_max_age_secs`). To cut every session at
            // once, bump `FS_SESSION_GENERATION` and restart.
            state.set_oidc_admin_uid(
                session.uid,
                session.oidc_admin,
                auth::admin_grant_until(session.issued_at),
            );
            if let Some(refused) = refuse_cross_site_change(&req) {
                return Err(refused);
            }

            if let Ok(header_val) = axum::http::HeaderValue::from_str(&session.uid.to_string()) {
                req.headers_mut().insert("X-User-ID", header_val);
                req.headers_mut().insert(
                    "X-User-Is-Admin",
                    axum::http::HeaderValue::from_static(if session.oidc_admin {
                        "true"
                    } else {
                        "false"
                    }),
                );
                // What outlives the request (a stream, the editor's socket)
                // is held to this session (SC-26).
                binding.was_admin = state.is_admin_uid(session.uid);
                req.extensions_mut().insert(binding.clone());
                let response = next.run(req).await;
                return Ok(auth::end_streams_with_session(response, state.clone(), binding));
            }
        }
    }

    // Missing or invalid session cookie
    Err(unauthorized_response(path))
}

#[cfg(test)]
mod auth_middleware_tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use axum_extra::extract::cookie::{Cookie, PrivateCookieJar};
    use tower::ServiceExt;

    fn session_cookie(state: &Arc<ApiState>) -> String {
        session_cookie_for(state, 20_000, false)
    }

    fn session_cookie_for(state: &Arc<ApiState>, uid: u32, admin: bool) -> String {
        let jar = PrivateCookieJar::new(state.cookie_key.clone()).add(Cookie::new(
            auth::COOKIE_SESSION.name(),
            auth::issue_session(state, uid, admin, None).unwrap(),
        ));
        let response = jar.into_response();
        response.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .split(';')
            .next()
            .unwrap()
            .to_string()
    }

    fn app(state: Arc<ApiState>) -> axum::Router {
        axum::Router::new()
            .route("/dav/*path", axum::routing::any(|| async { "reached" }))
            .route("/api/v1/internal/ping", axum::routing::get(|| async { "reached" }))
            .layer(axum::middleware::from_fn_with_state(state, auth_middleware))
    }

    /// The key Caddy puts on what it passes on (`FS_PROXY_SECRET`). Set once
    /// for the whole test process: the variable is global, and only the tests
    /// of no-auth mode read it (SE-14).
    const PROXY_KEY: &str = "se14-proxy-key";

    fn proxy_key_configured() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| crate::common::env::set_for_test("FS_PROXY_SECRET", Some(PROXY_KEY)));
    }

    /// SE-26: what a login decides (the file body, a WOPI token, any JSON
    /// under /api/v1/internal) went out with no Cache-Control, and the file
    /// route ignores its last segment, so a cache in front that keys on the
    /// URL (a `.css` ending, say) could keep one user's answer for everyone.
    /// The router now marks every answer that has no directive of its own
    /// `private, no-cache`; one that has its own keeps it.
    #[tokio::test]
    async fn answers_without_a_cache_directive_are_private() {
        use crate::common::inode::{Acl, Permission};
        let (state, pool) = test_support::test_state_with_pool();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"secret notes\n").unwrap();
        let mut acl = Acl::default();
        acl.entries.insert("20000".to_string(), vec![Permission::Read]);
        let file = state
            .metadata
            .import_file(crate::common::metadata::ROOT_INODE, "notes.txt", &source, 1001, 1001, 0o644, acl, None)
            .unwrap();
        let uuid = file.file_uuid.clone().unwrap();
        let cookie = session_cookie_for(&state, 20_000, false);
        let get = |uri: String, range: Option<&'static str>, cookie: Option<String>| {
            let mut request = Request::get(uri);
            if let Some(range) = range {
                request = request.header(header::RANGE, range);
            }
            if let Some(cookie) = cookie {
                request = request.header(header::COOKIE, cookie);
            }
            let router = build_router(state.clone());
            async move { router.oneshot(request.body(Body::empty()).unwrap()).await.unwrap() }
        };
        let directive = |response: &axum::response::Response| {
            response
                .headers()
                .get_all(header::CACHE_CONTROL)
                .iter()
                .map(|value| value.to_str().unwrap().to_string())
                .collect::<Vec<_>>()
        };
        let private = vec!["private, no-cache".to_string()];

        // The body, whole and in part, under the bare id and with any ending.
        for tail in ["", "/notes.txt", "/x.css", "/x.jpg", "/x.pdf"] {
            let uri = format!("/api/v1/internal/files/{uuid}{tail}");
            let whole = get(uri.clone(), None, Some(cookie.clone())).await;
            assert_eq!(whole.status(), StatusCode::OK, "{uri}");
            assert_eq!(directive(&whole), private, "{uri}");
            let part = get(uri.clone(), Some("bytes=0-3"), Some(cookie.clone())).await;
            assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT, "{uri}");
            assert_eq!(directive(&part), private, "{uri} (206)");
        }

        // The WOPI token, JSON, and a refusal.
        let token = get(format!("/api/v1/internal/wopi/token/{uuid}"), None, Some(cookie.clone())).await;
        assert_eq!(token.status(), StatusCode::OK);
        assert_eq!(directive(&token), private);
        let info = get("/api/v1/internal/user/info".to_string(), None, Some(cookie.clone())).await;
        assert_eq!(info.status(), StatusCode::OK);
        assert_eq!(directive(&info), private);
        let refused = get(format!("/api/v1/internal/files/{uuid}/x.css"), None, None).await;
        assert_eq!(refused.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(directive(&refused), private);

        // An answer with its own directive keeps it, as it is and once. The
        // thumbnail of an image that has none made yet says `no-store`
        // itself; the layer must neither replace it nor add a second.
        let image = state
            .metadata
            .import_file(
                crate::common::metadata::ROOT_INODE,
                "a.jpg",
                &source,
                1001,
                1001,
                0o644,
                {
                    let mut acl = Acl::default();
                    acl.entries.insert("20000".to_string(), vec![Permission::Read]);
                    acl
                },
                None,
            )
            .unwrap();
        let image_uuid = image.file_uuid.clone().unwrap();
        let not_ready = get(format!("/api/v1/internal/files/{image_uuid}/thumbnail"), None, Some(cookie.clone())).await;
        assert_eq!(not_ready.status(), StatusCode::NOT_FOUND);
        assert_eq!(directive(&not_ready), vec!["no-store".to_string()]);
        // A kind that has no thumbnail (415) names no rule, so it is private.
        let unsupported = get(format!("/api/v1/internal/files/{uuid}/thumbnail"), None, Some(cookie.clone())).await;
        assert_eq!(unsupported.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);
        assert_eq!(directive(&unsupported), private);
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// PA-13: body limits by route, on the real router. Unauthenticated
    /// routes stop at 1 MiB; ordinary API routes at 16 MiB; the chat keeps
    /// room for inline attachments.
    #[tokio::test]
    async fn request_bodies_are_limited_by_route() {
        // Auth on: in no-auth mode the middleware flips the process-wide
        // no-auth flag, which makes uid 1000 an admin in every other test.
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let cookie = session_cookie(&state);
        let status = |method: &str, uri: &str, size: usize| {
            let request = Request::builder()
                .method(method)
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::COOKIE, &cookie)
                .body(Body::from(vec![b' '; size]))
                .unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap().status() }
        };
        let too_large = StatusCode::PAYLOAD_TOO_LARGE;
        let public = "/api/v1/public/shares/nope/verify";
        assert_eq!(status("POST", public, BODY_LIMIT_PUBLIC + 1).await, too_large);
        assert_ne!(status("POST", public, 1024).await, too_large);
        assert_eq!(status("POST", "/browser/dist/cool.html", BODY_LIMIT_PUBLIC + 1).await, too_large);
        let command = "/api/v1/internal/fs/directories";
        assert_eq!(status("POST", command, BODY_LIMIT_DEFAULT + 1).await, too_large);
        assert_ne!(status("POST", command, BODY_LIMIT_PUBLIC + 1).await, too_large);
        let chat = "/api/v1/internal/ai/chat";
        assert_ne!(status("POST", chat, BODY_LIMIT_DEFAULT + 1).await, too_large);
    }

    /// SR-10: the session is read only under the cookie name in use. With
    /// `Secure` cookies that is `__Host-rag_session`; a cookie of the same
    /// value under the other name (planted over plain http, say) is not.
    #[tokio::test]
    async fn the_session_is_read_under_the_name_in_use_only() {
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let value = auth::issue_session(&state, 20_000, false, None).unwrap();
        let secure = auth::cookie_secure();
        let in_use = auth::COOKIE_SESSION.name();
        assert_eq!(in_use.starts_with("__Host-"), secure);
        let other = if secure { "rag_session" } else { "__Host-rag_session" };
        for (name, expected) in [(in_use, StatusCode::OK), (other, StatusCode::UNAUTHORIZED)] {
            let cookie = PrivateCookieJar::new(state.cookie_key.clone())
                .add(Cookie::new(name, value.clone()))
                .into_response()
                .headers()[header::SET_COOKIE]
                .to_str()
                .unwrap()
                .split(';')
                .next()
                .unwrap()
                .to_string();
            let response = app(state.clone())
                .oneshot(
                    Request::get("/api/v1/internal/ping")
                        .header(header::COOKIE, cookie)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), expected, "{name}");
        }
    }

    /// SR-49 over a real connection: the collab WebSocket upgrades (101)
    /// for this site's page and for a client without Origin, and is refused
    /// before the upgrade for a page on another port or host.
    #[tokio::test]
    async fn the_collab_websocket_refuses_other_origins_before_the_upgrade() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let file = test_support::make_inode(
            2,
            crate::common::metadata::ROOT_INODE,
            "notes.txt",
            crate::common::inode::FileKind::File,
            20_000,
        );
        state.metadata.save_inode(Arc::new(file)).unwrap();
        state.metadata.link_child(crate::common::metadata::ROOT_INODE, "notes.txt", 2).unwrap();
        let cookie = session_cookie(&state);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(state.clone());
        tokio::spawn(async move {
            axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await
        });

        let handshake = |origin: Option<String>| {
            let cookie = cookie.clone();
            async move {
                let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
                let mut request = format!(
                    "GET /api/v1/internal/files/uuid-2/editor/ws?client_id=c1 HTTP/1.1\r\n\
                     Host: {addr}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
                     Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
                     Cookie: {cookie}\r\n"
                );
                if let Some(origin) = origin {
                    request.push_str(&format!("Origin: {origin}\r\n"));
                }
                request.push_str("\r\n");
                stream.write_all(request.as_bytes()).await.unwrap();
                let mut buffer = vec![0u8; 1024];
                let read = tokio::time::timeout(std::time::Duration::from_secs(10), stream.read(&mut buffer))
                    .await
                    .unwrap()
                    .unwrap();
                String::from_utf8_lossy(&buffer[..read]).lines().next().unwrap_or_default().to_string()
            }
        };
        let switching = "HTTP/1.1 101 Switching Protocols";
        assert_eq!(handshake(Some(format!("http://{addr}"))).await, switching);
        assert_eq!(handshake(None).await, switching);
        let other_port = format!("http://127.0.0.1:{}", addr.port().wrapping_add(1));
        for refused in [other_port.as_str(), "http://evil.example", "null"] {
            assert_eq!(handshake(Some(refused.to_string())).await, "HTTP/1.1 403 Forbidden", "{refused}");
        }
    }

    /// One server frame (unmasked) from the front of `buf`: opcode, payload
    /// and the bytes it took.
    fn parse_ws_frame(buf: &[u8]) -> Option<(u8, Vec<u8>, usize)> {
        if buf.len() < 2 {
            return None;
        }
        let (mut len, mut pos) = ((buf[1] & 0x7f) as usize, 2);
        if len == 126 {
            len = u16::from_be_bytes([*buf.get(2)?, *buf.get(3)?]) as usize;
            pos = 4;
        } else if len == 127 {
            len = u64::from_be_bytes(buf.get(2..10)?.try_into().ok()?) as usize;
            pos = 10;
        }
        let payload = buf.get(pos..pos + len)?.to_vec();
        Some((buf[0] & 0x0f, payload, pos + len))
    }

    /// A WebSocket to the collab route of `file_uuid`, as the session in
    /// `cookie`; `None` when the upgrade was refused. Returns the stream and
    /// what arrived after the handshake.
    async fn open_collab_socket(
        addr: std::net::SocketAddr,
        file_uuid: &str,
        client_id: &str,
        cookie: &str,
    ) -> (tokio::net::TcpStream, Vec<u8>) {
        let (head, stream, rest) = collab_handshake(addr, file_uuid, client_id, cookie).await;
        assert!(head.starts_with("HTTP/1.1 101"), "{head}");
        (stream, rest)
    }

    /// The handshake of [`open_collab_socket`], whatever it answers: the
    /// response head, the stream and what arrived after the head.
    async fn collab_handshake(
        addr: std::net::SocketAddr,
        file_uuid: &str,
        client_id: &str,
        cookie: &str,
    ) -> (String, tokio::net::TcpStream, Vec<u8>) {
        collab_handshake_with(addr, file_uuid, client_id, &format!("Cookie: {cookie}\r\n")).await
    }

    /// `collab_handshake` with the request's own header lines (each ended by
    /// CRLF) in place of the cookie.
    async fn collab_handshake_with(
        addr: std::net::SocketAddr,
        file_uuid: &str,
        client_id: &str,
        headers: &str,
    ) -> (String, tokio::net::TcpStream, Vec<u8>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        let request = format!(
            "GET /api/v1/internal/files/{file_uuid}/editor/ws?client_id={client_id} HTTP/1.1\r\n\
             Host: {addr}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\
             Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             {headers}\r\n"
        );
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut received = Vec::new();
        let end = loop {
            if let Some(end) = received.windows(4).position(|w| w == b"\r\n\r\n") {
                break end + 4;
            }
            let mut buffer = [0u8; 4096];
            let read = tokio::time::timeout(std::time::Duration::from_secs(10), stream.read(&mut buffer))
                .await
                .unwrap()
                .unwrap();
            assert!(read > 0, "closed during the handshake");
            received.extend_from_slice(&buffer[..read]);
        };
        let head = String::from_utf8_lossy(&received[..end]).to_string();
        let rest = received.split_off(end);
        (head, stream, rest)
    }

    /// The next frame, or `None` when nothing came within `wait`.
    async fn next_ws_frame(
        stream: &mut tokio::net::TcpStream,
        pending: &mut Vec<u8>,
        wait: std::time::Duration,
    ) -> Option<(u8, Vec<u8>)> {
        use tokio::io::AsyncReadExt;
        loop {
            if let Some((opcode, payload, used)) = parse_ws_frame(pending) {
                pending.drain(..used);
                return Some((opcode, payload));
            }
            let mut buffer = [0u8; 4096];
            let read = tokio::time::timeout(wait, stream.read(&mut buffer)).await.ok()?.unwrap();
            if read == 0 {
                return None;
            }
            pending.extend_from_slice(&buffer[..read]);
        }
    }

    /// SE-30: a collab socket opened with no sign-in is closed when
    /// authentication is turned on. It was left editing as the operator.
    /// (The no-auth flag is the test thread's own, so the server and the
    /// client share this thread.)
    #[tokio::test]
    async fn a_collab_socket_opened_without_a_sign_in_closes_when_authentication_is_turned_on() {
        proxy_key_configured();
        let (state, pool) = test_support::test_state_with_pool();
        state
            .config_store
            .save(&crate::common::config::Config { auth_enabled: Some(false), ..Default::default() })
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"notes\n").unwrap();
        let operator = crate::common::no_auth::uid();
        let file = state
            .metadata
            .import_file(
                crate::common::metadata::ROOT_INODE,
                "notes.txt",
                &source,
                operator,
                operator,
                0o644,
                crate::common::inode::Acl::default(),
                None,
            )
            .unwrap();
        let file_uuid = file.file_uuid.clone().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(state.clone());
        tokio::spawn(async move {
            axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await
        });

        let (head, mut stream, mut pending) =
            collab_handshake_with(addr, &file_uuid, "c1", &format!("x-rag-proxy: {PROXY_KEY}\r\n")).await;
        assert!(head.starts_with("HTTP/1.1 101"), "{head}");
        assert!(crate::common::no_auth::auth_disabled(), "the middleware let it in as the operator");
        let wait = std::time::Duration::from_millis(500);
        while let Some((opcode, payload)) = next_ws_frame(&mut stream, &mut pending, wait).await {
            assert_ne!(opcode, 8, "closed while authentication is off: {:?}", String::from_utf8_lossy(&payload));
        }

        // What the settings do: publish the verdict, tell the connections.
        crate::common::no_auth::set_auth_disabled(false);
        auth::announce_sessions_ended();
        let mut closed = false;
        while let Some((opcode, _)) = next_ws_frame(&mut stream, &mut pending, std::time::Duration::from_secs(10)).await {
            if opcode == 8 {
                closed = true;
                break;
            }
        }
        assert!(closed, "the socket was not closed when authentication was turned on");
    }

    /// SR-52: when a file's ACL changes, each collab connection asks again
    /// whether its user may still write it. The one taken off the file is
    /// closed with 4403; the owner's stays open.
    #[tokio::test]
    async fn a_collab_connection_is_closed_when_its_write_access_goes() {
        use crate::common::inode::{Acl, Permission};
        let (state, pool) = test_support::test_state_with_pool();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"shared notes\n").unwrap();
        let mut acl = Acl::default();
        acl.entries
            .insert("20000".to_string(), vec![Permission::Read, Permission::Write]);
        let file = state
            .metadata
            .import_file(crate::common::metadata::ROOT_INODE, "notes.txt", &source, 1001, 1001, 0o644, acl, None)
            .unwrap();
        let file_uuid = file.file_uuid.clone().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(state.clone());
        tokio::spawn(async move {
            axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await
        });

        let wait = std::time::Duration::from_secs(10);
        let editor = session_cookie_for(&state, 20_000, false);
        let (mut editor_socket, mut editor_pending) =
            open_collab_socket(addr, &file_uuid, "editor", &editor).await;
        let (opcode, snapshot) = next_ws_frame(&mut editor_socket, &mut editor_pending, wait).await.unwrap();
        assert_eq!(opcode, 1);
        assert!(String::from_utf8_lossy(&snapshot).contains("\"snapshot\""));
        let owner = session_cookie_for(&state, 1001, false);
        let (mut owner_socket, mut owner_pending) =
            open_collab_socket(addr, &file_uuid, "owner", &owner).await;
        assert!(next_ws_frame(&mut owner_socket, &mut owner_pending, wait).await.is_some());

        let revoke = crate::common::metadata::InodeUpdate {
            acl: Some(Acl::default()),
            ..Default::default()
        };
        assert!(state.metadata.update_inode(file.id, &revoke).unwrap());
        editor_collab::handle_access_event(state.clone(), file.id).await;

        let close = loop {
            let (opcode, payload) = next_ws_frame(&mut editor_socket, &mut editor_pending, wait)
                .await
                .expect("the revoked connection is told and closed");
            if opcode == 8 {
                break payload;
            }
        };
        assert_eq!(u16::from_be_bytes([close[0], close[1]]), 4403);
        let quiet = std::time::Duration::from_millis(300);
        assert!(
            next_ws_frame(&mut owner_socket, &mut owner_pending, quiet).await.is_none(),
            "the owner's connection stays"
        );
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SC-26: a collab connection ends with the login session it was opened
    /// with; another session's connection stays.
    #[tokio::test]
    async fn a_collab_connection_is_closed_when_its_session_ends() {
        use crate::common::inode::{Acl, Permission};
        let (state, pool) = test_support::test_state_with_pool();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"shared notes\n").unwrap();
        let mut acl = Acl::default();
        acl.entries
            .insert("20000".to_string(), vec![Permission::Read, Permission::Write]);
        let file = state
            .metadata
            .import_file(crate::common::metadata::ROOT_INODE, "notes.txt", &source, 1001, 1001, 0o644, acl, None)
            .unwrap();
        let file_uuid = file.file_uuid.clone().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(state.clone());
        tokio::spawn(async move {
            axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await
        });

        let wait = std::time::Duration::from_secs(10);
        let editor = session_cookie_for(&state, 20_000, false);
        let (mut editor_socket, mut editor_pending) =
            open_collab_socket(addr, &file_uuid, "editor", &editor).await;
        assert!(next_ws_frame(&mut editor_socket, &mut editor_pending, wait).await.is_some());
        let owner = session_cookie_for(&state, 1001, false);
        let (mut owner_socket, mut owner_pending) =
            open_collab_socket(addr, &file_uuid, "owner", &owner).await;
        assert!(next_ws_frame(&mut owner_socket, &mut owner_pending, wait).await.is_some());

        let logout = Request::post("/api/auth/logout")
            .header(header::COOKIE, &editor)
            .body(Body::empty())
            .unwrap();
        assert_eq!(build_router(state.clone()).oneshot(logout).await.unwrap().status(), StatusCode::SEE_OTHER);
        let close = loop {
            let (opcode, payload) = next_ws_frame(&mut editor_socket, &mut editor_pending, wait)
                .await
                .expect("the logged-out connection is closed");
            if opcode == 8 {
                break payload;
            }
        };
        assert_eq!(u16::from_be_bytes([close[0], close[1]]), 4403);
        let quiet = std::time::Duration::from_millis(500);
        assert!(
            next_ws_frame(&mut owner_socket, &mut owner_pending, quiet).await.is_none(),
            "another session's connection stays"
        );
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SR-89: a client id belongs to the user connected under it. Another
    /// user asking for the same id is refused before the upgrade, so it
    /// cannot share the first one's count and awareness, and its leaving
    /// does not take the first one's cursor with it.
    #[tokio::test]
    async fn another_user_cannot_join_under_a_connected_client_id() {
        use crate::common::inode::{Acl, Permission};
        let (state, pool) = test_support::test_state_with_pool();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let source = pool.join("upload");
        std::fs::write(&source, b"shared notes\n").unwrap();
        let mut acl = Acl::default();
        acl.entries
            .insert("20000".to_string(), vec![Permission::Read, Permission::Write]);
        let file = state
            .metadata
            .import_file(crate::common::metadata::ROOT_INODE, "notes.txt", &source, 1001, 1001, 0o644, acl, None)
            .unwrap();
        let file_uuid = file.file_uuid.clone().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let app = build_router(state.clone());
        tokio::spawn(async move {
            axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await
        });

        let wait = std::time::Duration::from_secs(10);
        let owner = session_cookie_for(&state, 1001, false);
        let (mut owner_socket, mut owner_pending) =
            open_collab_socket(addr, &file_uuid, "taken-id", &owner).await;
        assert!(next_ws_frame(&mut owner_socket, &mut owner_pending, wait).await.is_some());

        let editor = session_cookie_for(&state, 20_000, false);
        let (head, stream, _) = collab_handshake(addr, &file_uuid, "taken-id", &editor).await;
        assert!(head.starts_with("HTTP/1.1 409"), "{head}");
        drop(stream);
        // Its own id is fine, and the same user may open a second tab under
        // the id it holds.
        let (_editor_socket, _) = open_collab_socket(addr, &file_uuid, "editor-id", &editor).await;
        let (_second_tab, _) = open_collab_socket(addr, &file_uuid, "taken-id", &owner).await;
        let quiet = std::time::Duration::from_millis(300);
        let mut frames = Vec::new();
        while let Some((_, payload)) = next_ws_frame(&mut owner_socket, &mut owner_pending, quiet).await {
            frames.push(String::from_utf8_lossy(&payload).into_owned());
        }
        assert!(frames.iter().all(|frame| !frame.contains("taken-id")), "{frames:?}");
        let _ = std::fs::remove_dir_all(&pool);
    }

    /// SR-87: with the session cookie, a change from a page of another origin
    /// of the same site (another port, here) is refused before the handler
    /// runs; the app's own pages, clients that send no Origin, and reads pass.
    #[tokio::test]
    async fn a_change_from_another_origin_with_the_cookie_is_refused() {
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let cookie = session_cookie(&state);
        let send = |method: &str, uri: &str, origin: Option<&str>, fetch_site: Option<&str>| {
            let mut request = Request::builder()
                .method(method)
                .uri(uri)
                .header(header::HOST, "files.example:28080")
                .header(header::COOKIE, &cookie)
                .header(header::CONTENT_TYPE, "multipart/form-data; boundary=x");
            if let Some(origin) = origin {
                request = request.header(header::ORIGIN, origin);
            }
            if let Some(site) = fetch_site {
                request = request.header("sec-fetch-site", site);
            }
            let request = request.body(Body::from("--x--\r\n")).unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap().status() }
        };
        let upload = "/api/v1/internal/fs/upload";
        let other_port = Some("http://files.example:28081");
        assert_eq!(send("POST", upload, other_port, Some("same-site")).await, StatusCode::FORBIDDEN);
        assert_eq!(send("POST", upload, other_port, None).await, StatusCode::FORBIDDEN);
        assert_eq!(
            send("DELETE", "/api/v1/internal/fs/files/2", Some("http://evil.example"), Some("cross-site")).await,
            StatusCode::FORBIDDEN
        );
        assert_eq!(send("POST", upload, Some("null"), None).await, StatusCode::FORBIDDEN);
        for (origin, site) in [
            (Some("http://files.example:28080"), Some("same-origin")),
            (Some("http://files.example:28080"), None),
            (None, None),
        ] {
            let status = send("POST", upload, origin, site).await;
            assert_ne!(status, StatusCode::FORBIDDEN, "{origin:?} {site:?}");
            assert_ne!(status, StatusCode::UNAUTHORIZED, "{origin:?} {site:?}");
        }
        assert_eq!(
            send("GET", "/api/v1/internal/user/info", other_port, Some("same-site")).await,
            StatusCode::OK
        );
    }

    /// SR-87: the same rule in no-auth mode, where no cookie is needed at
    /// all. Asked of the function rather than the router: no-auth mode
    /// flips a process-wide flag that would make uid 1000 an admin in the
    /// other tests.
    #[test]
    fn a_cross_origin_change_is_refused_whatever_the_route() {
        let request = |method: &str, origin: Option<&str>| {
            let mut builder = Request::builder()
                .method(method)
                .uri("/api/v1/internal/fs/upload")
                .header(header::HOST, "files.example:28080");
            if let Some(origin) = origin {
                builder = builder.header(header::ORIGIN, origin);
            }
            builder.body(Body::empty()).unwrap()
        };
        let foreign = Some("https://evil.example");
        for method in ["POST", "PUT", "PATCH", "DELETE"] {
            let refused = refuse_cross_site_change(&request(method, foreign)).map(|r| r.status());
            assert_eq!(refused, Some(StatusCode::FORBIDDEN), "{method}");
            assert!(refuse_cross_site_change(&request(method, None)).is_none(), "{method}");
        }
        for method in ["GET", "HEAD", "OPTIONS"] {
            assert!(refuse_cross_site_change(&request(method, foreign)).is_none(), "{method}");
        }
        let source = include_str!("mod.rs");
        let middleware = &source[source.find("pub async fn auth_middleware").unwrap()..];
        let middleware = &middleware[..middleware.find("\n}\n").unwrap()];
        assert_eq!(
            middleware.matches("refuse_cross_site_change(&req)").count(),
            2,
            "the no-auth and the session branches both ask"
        );
        // SC-6: the no-auth branch asks for the host first.
        let no_auth = &middleware[middleware.find("if !auth_enabled {").unwrap()..];
        let no_auth = &no_auth[..no_auth.find("end_streams_with_no_auth").unwrap()];
        assert!(no_auth.find("util::host_is_this_site(req.headers())").unwrap() < no_auth.find("X-User-ID").unwrap());
    }

    /// SR-48: the logout route deletes the session's row, so the cookie it
    /// was sent with — and any copy of it — is refused afterwards.
    #[tokio::test]
    async fn a_logged_out_cookie_is_refused() {
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let cookie = session_cookie(&state);
        let get = |uri: &str| {
            let request = Request::get(uri)
                .header(header::COOKIE, &cookie)
                .body(Body::empty())
                .unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap() }
        };
        assert_eq!(get("/api/v1/internal/user/info").await.status(), StatusCode::OK);
        let post = |site: &'static str| {
            let request = Request::post("/api/auth/logout")
                .header(header::COOKIE, &cookie)
                .header("sec-fetch-site", site)
                .header(header::ORIGIN, if site == "same-origin" { "http://files.example" } else { "https://evil.example" })
                .header(header::HOST, "files.example")
                .body(Body::empty())
                .unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap() }
        };
        // SC-29: not by a link or an image, nor from another site's page.
        assert_eq!(get("/api/auth/logout").await.status(), StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(post("cross-site").await.status(), StatusCode::FORBIDDEN);
        assert_eq!(get("/api/v1/internal/user/info").await.status(), StatusCode::OK);
        let logout = post("same-origin").await;
        assert_eq!(logout.status(), StatusCode::SEE_OTHER);
        assert_eq!(get("/api/v1/internal/user/info").await.status(), StatusCode::UNAUTHORIZED);
    }

    /// SC-26: a stream opened with a session ends when the session does: at
    /// once on logout, and at the next look when the caller stops being an
    /// admin. A plain answer is not touched.
    #[tokio::test]
    async fn a_stream_ends_with_its_session() {
        use futures::StreamExt;
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let open = |uri: &'static str, cookie: String| {
            let request = Request::get(uri).header(header::COOKIE, cookie).body(Body::empty()).unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap() }
        };
        let ends_within = |body: Body, wait: std::time::Duration| async move {
            let mut frames = body.into_data_stream();
            tokio::time::timeout(wait, async { while frames.next().await.is_some() {} }).await.is_ok()
        };

        // Logged out: the stream ends at once.
        let cookie = session_cookie_for(&state, 20_000, false);
        let events = open("/api/v1/internal/fs/events", cookie.clone()).await;
        assert_eq!(events.status(), StatusCode::OK);
        let (_, body) = events.into_parts();
        let reader = tokio::spawn(ends_within(body, std::time::Duration::from_secs(5)));
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(!reader.is_finished(), "a live session keeps its stream");
        let logout = Request::post("/api/auth/logout")
            .header(header::COOKIE, &cookie)
            .body(Body::empty())
            .unwrap();
        assert_eq!(build_router(state.clone()).oneshot(logout).await.unwrap().status(), StatusCode::SEE_OTHER);
        assert!(reader.await.unwrap(), "the stream ended with the session");

        // No longer an admin: the admin's stream ends at the next look.
        let admin = session_cookie_for(&state, 20_001, true);
        let queue = open("/api/v1/internal/tasks/events", admin.clone()).await;
        assert_eq!(queue.status(), StatusCode::OK);
        let (_, body) = queue.into_parts();
        let reader = tokio::spawn(ends_within(body, std::time::Duration::from_secs(5)));
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(!reader.is_finished());
        state.oidc_admin_uids.revoke(20_001);
        assert!(reader.await.unwrap(), "the admin stream ended with the admin's rights");

        // A plain answer is the same as before.
        let info = open("/api/v1/internal/user/info", session_cookie_for(&state, 20_002, false)).await;
        assert_eq!(info.status(), StatusCode::OK);
        assert!(axum::body::to_bytes(info.into_body(), usize::MAX).await.is_ok());
    }

    /// SE-30: a stream opened with no sign-in ends when authentication is
    /// turned on, the logs and the task queue among them: they went on
    /// sending every user's rows to a tab that was the operator once. (The
    /// flag is each test thread's own in the tests, common::no_auth.)
    #[tokio::test]
    async fn no_auth_stream_ends_when_authentication_is_turned_on() {
        use futures::StreamExt;
        let state = test_support::test_state();
        let config = |enabled: bool| crate::common::config::Config {
            auth_enabled: Some(enabled),
            ..Default::default()
        };
        proxy_key_configured();
        state.config_store.save(&config(false)).unwrap();
        // The operator's uid stays an administrator (an OIDC grant) after
        // authentication is turned on: the task queue's own look at the
        // caller's rights would end its stream by itself, hiding whether the
        // stream is held to authentication staying off.
        state.oidc_admin_uids.grant(crate::common::no_auth::uid(), u64::MAX / 2);
        let open = |uri: &'static str| {
            let request = Request::get(uri).header("x-rag-proxy", PROXY_KEY).body(Body::empty()).unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap() }
        };
        let ends_within = |body: Body, wait: std::time::Duration| async move {
            let mut frames = body.into_data_stream();
            tokio::time::timeout(wait, async { while frames.next().await.is_some() {} }).await.is_ok()
        };

        let mut readers = Vec::new();
        for uri in ["/api/v1/internal/logs/events", "/api/v1/internal/tasks/events"] {
            let response = open(uri).await;
            assert_eq!(response.status(), StatusCode::OK, "{uri}");
            let (_, body) = response.into_parts();
            readers.push((uri, tokio::spawn(ends_within(body, std::time::Duration::from_secs(10)))));
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        for (uri, reader) in &readers {
            assert!(!reader.is_finished(), "while authentication is off the stream stays: {uri}");
        }

        // What the settings do: save, publish the verdict, tell the streams.
        // That update_config does the last two is looked at below.
        let settings = include_str!("config.rs");
        let verdict = settings.find("no_auth::set_auth_disabled(!cfg.auth_enabled").unwrap();
        assert!(settings[verdict..].contains("announce_sessions_ended()"));
        state.config_store.save(&config(true)).unwrap();
        crate::common::no_auth::set_auth_disabled(false);
        auth::announce_sessions_ended();
        let plain = open("/api/v1/internal/user/info").await;
        assert_eq!(plain.status(), StatusCode::UNAUTHORIZED, "authentication is on");
        for (uri, reader) in readers {
            assert!(reader.await.unwrap(), "the stream ended when authentication went on: {uri}");
        }
    }

    /// SE-30: authentication that went on and off again since a stream opened
    /// still ends it: the flag alone is off again by the next look.
    #[tokio::test]
    async fn no_auth_stream_does_not_come_back_with_the_switch() {
        use futures::StreamExt;
        let state = test_support::test_state();
        proxy_key_configured();
        state
            .config_store
            .save(&crate::common::config::Config { auth_enabled: Some(false), ..Default::default() })
            .unwrap();
        let request = Request::get("/api/v1/internal/logs/events").header("x-rag-proxy", PROXY_KEY).body(Body::empty()).unwrap();
        let response = build_router(state.clone()).oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let (_, body) = response.into_parts();
        crate::common::no_auth::set_auth_disabled(false);
        crate::common::no_auth::set_auth_disabled(true);
        let mut frames = body.into_data_stream();
        let ended = tokio::time::timeout(std::time::Duration::from_secs(10), async {
            while frames.next().await.is_some() {}
        })
        .await;
        assert!(ended.is_ok(), "the stream was opened under an earlier no-auth period");
    }

    /// SE-14: with authentication off, the administrator is whoever reached
    /// the port, so only what came through Caddy (its key on the request)
    /// is let in. Another uid of this machine that connects to the backend's
    /// port itself is not: it was the administrator, with no credential.
    #[tokio::test]
    async fn no_auth_grants_the_administrator_only_through_the_proxy() {
        proxy_key_configured();
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config { auth_enabled: Some(false), ..Default::default() })
            .unwrap();
        let ask = |key: Option<&'static str>, host: &'static str| {
            let mut request = Request::get("/api/v1/internal/user/info").header(header::HOST, host);
            if let Some(key) = key {
                request = request.header("x-rag-proxy", key);
            }
            let router = build_router(state.clone());
            async move { router.oneshot(request.body(Body::empty()).unwrap()).await.unwrap() }
        };
        let through_caddy = ask(Some(PROXY_KEY), "127.0.0.1:3000").await;
        assert_eq!(through_caddy.status(), StatusCode::OK);
        let body = axum::body::to_bytes(through_caddy.into_body(), usize::MAX).await.unwrap();
        let body: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(body["is_admin"], true, "what Caddy passes on is the operator's");
        for (key, host) in [
            (None, "127.0.0.1:3000"),
            (None, "127.0.0.1:28080"),
            (None, "localhost"),
            (Some("a-guess"), "127.0.0.1:3000"),
            (Some(""), "127.0.0.1:3000"),
        ] {
            let response = ask(key, host).await;
            assert_eq!(response.status(), StatusCode::FORBIDDEN, "{key:?} {host}");
        }
        // The other direct paths in: a forwarded address is not the key, and
        // a state change does not pass for want of an Origin either.
        let forged = Request::post("/api/v1/internal/fs/directories")
            .header(header::HOST, "127.0.0.1:3000")
            .header("x-forwarded-for", "203.0.113.9")
            .body(Body::empty())
            .unwrap();
        let response = build_router(state.clone()).oneshot(forged).await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
    }

    /// SC-33: only an admin logs a user out everywhere.
    #[tokio::test]
    async fn only_an_admin_ends_a_users_sessions() {
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let victim = session_cookie_for(&state, 20_005, false);
        let user = session_cookie_for(&state, 20_006, false);
        let admin = session_cookie_for(&state, 20_007, true);
        let end = |cookie: &String| {
            let request = Request::delete("/api/v1/internal/admin/sessions/20005")
                .header(header::COOKIE, cookie)
                .body(Body::empty())
                .unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap().status() }
        };
        let info = |cookie: &String| {
            let request = Request::get("/api/v1/internal/user/info").header(header::COOKIE, cookie).body(Body::empty()).unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap().status() }
        };
        assert_eq!(end(&user).await, StatusCode::FORBIDDEN);
        assert_eq!(info(&victim).await, StatusCode::OK);
        assert_eq!(end(&admin).await, StatusCode::OK);
        assert_eq!(info(&victim).await, StatusCode::UNAUTHORIZED);
        assert_eq!(info(&user).await, StatusCode::OK);
    }

    /// SR-51: the dashboard's system routes answer an admin only; the
    /// per-user disk usage stays open.
    #[tokio::test]
    async fn the_system_status_routes_are_admin_only() {
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let user = session_cookie_for(&state, 20_000, false);
        let admin = session_cookie_for(&state, 20_001, true);
        let get = |uri: &'static str, cookie: &String| {
            let request = Request::get(uri)
                .header(header::COOKIE, cookie)
                .body(Body::empty())
                .unwrap();
            let router = build_router(state.clone());
            async move { router.oneshot(request).await.unwrap().status() }
        };
        for uri in [
            "/api/v1/internal/system/stats",
            "/api/v1/internal/system/services",
            "/api/v1/internal/system/office-status",
        ] {
            assert_eq!(get(uri, &user).await, StatusCode::FORBIDDEN, "{uri}");
        }
        assert_ne!(get("/api/v1/internal/system/disk-usage", &user).await, StatusCode::FORBIDDEN);
        assert_eq!(get("/api/v1/internal/system/stats", &admin).await, StatusCode::OK);
    }

    /// SR-47: an empty settings table is not "auth off": a request with no
    /// credentials is refused instead of running as the no-auth admin.
    #[tokio::test]
    async fn an_empty_settings_table_requires_authentication() {
        let state = test_support::test_state();
        assert!(state.config_store.load().unwrap().is_none());
        for path in ["/api/v1/internal/ping", "/dav/home/a.txt"] {
            let response = app(state.clone())
                .oneshot(Request::get(path).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{path}");
        }
    }

    #[tokio::test]
    async fn dav_does_not_accept_the_session_cookie() {
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let cookie = session_cookie(&state);

        let api = app(state.clone())
            .oneshot(
                Request::get("/api/v1/internal/ping")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(api.status(), StatusCode::OK, "the cookie is a valid session");

        let dav = app(state)
            .oneshot(
                Request::get("/dav/home/a/evil.html")
                    .header(header::COOKIE, &cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(dav.status(), StatusCode::UNAUTHORIZED);
        assert!(dav.headers().contains_key(header::WWW_AUTHENTICATE));
    }
}

#[cfg(test)]
mod webdav_login_tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use std::io::{Read, Write};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;
    use tower::ServiceExt;

    /// One BER element: tag, definite length, content.
    fn tlv(tag: u8, content: &[u8]) -> Vec<u8> {
        let mut out = vec![tag];
        match content.len() {
            len @ 0..=127 => out.push(len as u8),
            len @ 128..=255 => out.extend([0x81, len as u8]),
            len => out.extend([0x82, (len >> 8) as u8, len as u8]),
        }
        out.extend_from_slice(content);
        out
    }

    fn ldap_result(tag: u8, rc: u8) -> Vec<u8> {
        tlv(tag, &[tlv(0x0a, &[rc]), tlv(0x04, b""), tlv(0x04, b"")].concat())
    }

    /// One LDAPMessage off the wire: its message id and operation tag.
    fn read_message(stream: &mut std::net::TcpStream) -> Option<(Vec<u8>, u8)> {
        let mut head = [0u8; 2];
        stream.read_exact(&mut head).ok()?;
        let len = if head[1] < 0x80 {
            head[1] as usize
        } else {
            let mut bytes = vec![0u8; (head[1] & 0x7f) as usize];
            stream.read_exact(&mut bytes).ok()?;
            bytes.iter().fold(0usize, |len, byte| (len << 8) | *byte as usize)
        };
        let mut content = vec![0u8; len];
        stream.read_exact(&mut content).ok()?;
        let id_len = content[1] as usize;
        Some((content[2..2 + id_len].to_vec(), content[2 + id_len]))
    }

    /// A directory that answers every bind with `bind_rc` and every search
    /// with one entry carrying `uid_number` (or none). `silent` never
    /// answers at all. Counts the connections it is asked over.
    struct FakeLdap {
        uri: String,
        connections: Arc<AtomicUsize>,
    }

    fn fake_ldap(bind_rc: u8, uid_number: Option<&'static str>, silent: bool) -> FakeLdap {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let uri = format!("ldap://{}", listener.local_addr().unwrap());
        let connections = Arc::new(AtomicUsize::new(0));
        let counter = connections.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { break };
                counter.fetch_add(1, Ordering::SeqCst);
                std::thread::spawn(move || {
                    while let Some((id, op)) = read_message(&mut stream) {
                        if silent {
                            continue;
                        }
                        let id = tlv(0x02, &id);
                        let replies = match op {
                            0x60 => vec![ldap_result(0x61, bind_rc)],
                            0x63 => {
                                let mut replies = Vec::new();
                                if let Some(uid) = uid_number {
                                    let attribute = tlv(
                                        0x30,
                                        &[tlv(0x04, b"uidNumber"), tlv(0x31, &tlv(0x04, uid.as_bytes()))].concat(),
                                    );
                                    replies.push(tlv(
                                        0x64,
                                        &[tlv(0x04, b"cn=x,ou=users,dc=test"), tlv(0x30, &attribute)].concat(),
                                    ));
                                }
                                replies.push(ldap_result(0x65, 0));
                                replies
                            }
                            _ => return,
                        };
                        for reply in replies {
                            if stream.write_all(&tlv(0x30, &[id.clone(), reply].concat())).is_err() {
                                return;
                            }
                        }
                    }
                });
            }
        });
        FakeLdap { uri, connections }
    }

    const BASE: &str = "dc=test";
    const QUICK: Duration = Duration::from_secs(3);

    /// SR-8: a password the directory accepts does not make the name's
    /// local account loginable. root answers from /etc/passwd as uid 0; a
    /// name only the directory knows takes its uidNumber, inside the range.
    #[test]
    fn a_directory_bind_only_logs_in_as_a_directory_uid() {
        let accepts = fake_ldap(0, Some("20000"), false);
        for local in ["root", "nobody", "daemon"] {
            assert_eq!(
                authenticate_with_ldap(&accepts.uri, BASE, local, "pw", QUICK),
                Err(WebdavLoginFailure::Rejected),
                "{local}"
            );
        }
        assert_eq!(authenticate_with_ldap(&accepts.uri, BASE, "sr8-ldap-only", "pw", QUICK), Ok(20_000));
        for uid_number in ["0", "999", "65534"] {
            let ldap = fake_ldap(0, Some(uid_number), false);
            assert_eq!(
                authenticate_with_ldap(&ldap.uri, BASE, "sr8-ldap-only", "pw", QUICK),
                Err(WebdavLoginFailure::Rejected),
                "{uid_number}"
            );
        }
        let no_uid = fake_ldap(0, None, false);
        assert_eq!(
            authenticate_with_ldap(&no_uid.uri, BASE, "sr8-ldap-only", "pw", QUICK),
            Err(WebdavLoginFailure::Rejected)
        );
        let refuses = fake_ldap(49, Some("20000"), false);
        assert_eq!(
            authenticate_with_ldap(&refuses.uri, BASE, "sr8-ldap-only", "pw", QUICK),
            Err(WebdavLoginFailure::Rejected)
        );
    }

    /// SE-13: the uid a Basic login runs as is the bound entry's. A name NSS
    /// answers with another uid than the bound entry's uidNumber, an account
    /// of another name reached through an alias, and a name sssd would split
    /// are all refused; the same account on both sides is let through.
    #[test]
    fn a_bind_logs_in_only_as_the_entry_that_was_bound() {
        use crate::common::directory_accounts::NameRefusal;
        // Through the real NSS, which `authenticate_with_ldap` hands to the
        // login: root is a host account of uid 0 wherever this runs. A lookup
        // that took NSS's answer as it is (`get_user_by_name`) would let a
        // bound entry whose uidNumber is 0 in as uid 0.
        let root = fake_ldap(0, Some("0"), false);
        assert_eq!(
            authenticate_with_ldap(&root.uri, BASE, "root", "pw", QUICK),
            Err(WebdavLoginFailure::Rejected),
            "a bound entry of uid 0 is not root's account to log in as"
        );

        // With NSS stood in for.
        let via = |ldap: &FakeLdap, name: &str, nss: Result<u32, NameRefusal>| {
            authenticate_with_ldap_via(&ldap.uri, BASE, name, "pw", QUICK, |_| nss)
        };
        let bound = fake_ldap(0, Some("20000"), false);
        assert_eq!(via(&bound, "victim", Ok(20_000)), Ok(20_000));
        assert_eq!(via(&bound, "victim", Ok(20_001)), Err(WebdavLoginFailure::Rejected));
        assert_eq!(via(&bound, "victim", Err(NameRefusal::OtherAccount)), Err(WebdavLoginFailure::Rejected));
        assert_eq!(via(&bound, "victim", Err(NameRefusal::NotDirectory(0))), Err(WebdavLoginFailure::Rejected));
        assert_eq!(via(&bound, "victim", Err(NameRefusal::NotFound)), Ok(20_000));
        // The trimmed name is the one asked of NSS.
        let asked = std::cell::RefCell::new(String::new());
        let _ = authenticate_with_ldap_via(&bound.uri, BASE, "  victim ", "pw", QUICK, |name| {
            *asked.borrow_mut() = name.to_string();
            Ok(20_000)
        });
        assert_eq!(asked.into_inner(), "victim");

        // A name sssd would split never reaches the directory or NSS.
        let untouched = fake_ldap(0, Some("20000"), false);
        for split in ["victim@authentik", "authentik\\victim", "vic\ttim", "a\0b", "  "] {
            assert_eq!(
                authenticate_with_ldap_via(&untouched.uri, BASE, split, "pw", QUICK, |_| panic!("NSS asked {split:?}")),
                Err(WebdavLoginFailure::Rejected),
                "{split:?}"
            );
        }
        assert_eq!(untouched.connections.load(Ordering::SeqCst), 0);
    }

    /// SR-9: a directory that never answers gives up within the timeout
    /// instead of holding the blocking thread.
    #[test]
    fn a_silent_directory_times_out() {
        let silent = fake_ldap(0, None, true);
        let started = std::time::Instant::now();
        assert_eq!(
            authenticate_with_ldap(&silent.uri, BASE, "someone", "pw", Duration::from_millis(300)),
            Err(WebdavLoginFailure::Unavailable)
        );
        assert!(started.elapsed() < Duration::from_secs(3), "{:?}", started.elapsed());
        assert_eq!(silent.connections.load(Ordering::SeqCst), 1);
        // Nothing listening at all.
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let uri = format!("ldap://{}", closed.local_addr().unwrap());
        drop(closed);
        assert_eq!(
            authenticate_with_ldap(&uri, BASE, "someone", "pw", Duration::from_millis(300)),
            Err(WebdavLoginFailure::Unavailable)
        );
    }

    /// SE-28: a success the cache answers is not the directory's. Only a
    /// login the directory checked itself is mirrored into Samba, since a
    /// forced logout had just taken that copy away and the cache still holds
    /// the old password for up to its TTL.
    #[test]
    fn a_cached_login_is_not_one_the_directory_verified() {
        let ttl = Duration::from_secs(60);
        let asked = AtomicUsize::new(0);
        let directory = |_: &str, _: &str| {
            asked.fetch_add(1, Ordering::SeqCst);
            Ok(987_020)
        };
        assert_eq!(cached_authentication("se28-cached", "old", ttl, directory), Ok((987_020, true)));
        assert_eq!(cached_authentication("se28-cached", "old", ttl, directory), Ok((987_020, false)));
        assert_eq!(asked.load(Ordering::SeqCst), 1);
        // With the cache off, every success is the directory's.
        assert_eq!(
            cached_authentication("se28-uncached", "old", Duration::ZERO, directory),
            Ok((987_020, true))
        );
        assert_eq!(
            cached_authentication("se28-uncached", "old", Duration::ZERO, directory),
            Ok((987_020, true))
        );
    }

    /// SE-28: the password is mirrored into Samba only for a login the
    /// directory checked, which is what the middleware's /dav branch goes
    /// through.
    #[test]
    fn only_a_login_the_directory_verified_is_mirrored_into_samba() {
        let mirrored = std::cell::RefCell::new(Vec::new());
        let mirror = |uid: u32, password: &str| mirrored.borrow_mut().push((uid, password.to_string()));
        assert_eq!(mirror_verified_login(Ok((987_030, false)), "old", mirror), Ok(987_030));
        assert!(mirrored.borrow().is_empty(), "a cached success was mirrored");
        assert_eq!(mirror_verified_login(Err(WebdavLoginFailure::Rejected), "pw", mirror), Err(WebdavLoginFailure::Rejected));
        assert_eq!(
            mirror_verified_login(Err(WebdavLoginFailure::Unavailable), "pw", mirror),
            Err(WebdavLoginFailure::Unavailable)
        );
        assert!(mirrored.borrow().is_empty());
        assert_eq!(mirror_verified_login(Ok((987_031, true)), "pw", mirror), Ok(987_031));
        assert_eq!(*mirrored.borrow(), vec![(987_031, "pw".to_string())]);

        // The middleware goes through it, with the verdict of the login. The
        // text up to the first test module is the middleware's own: this
        // file's tests spell out the same strings.
        let source = include_str!("mod.rs");
        let from = source.find("pub async fn auth_middleware").unwrap();
        let middleware = &source[from..from + source[from..].find("#[cfg(test)]").unwrap()];
        assert!(middleware.contains(
            "mirror_verified_login(\n                    webdav_login_verified(&username, &password, &client),"
        ));
        assert!(middleware.contains("smb::sync_after_webdav_auth,"));
        assert_eq!(middleware.matches("sync_after_webdav_auth").count(), 1, "another path into Samba");
    }

    /// SE-28: ending a user's sessions by force takes back what the cache
    /// would still answer for their old password, so the next /dav request
    /// with it asks the directory. Another user's entries stay.
    #[test]
    fn a_forced_logout_drops_the_cached_webdav_logins_of_the_user() {
        let state = crate::api::test_support::test_state();
        let ttl = Duration::from_secs(60);
        let (uid, other) = (987_021, 987_022);
        let ok = |uid: u32| move |_: &str, _: &str| Ok(uid);
        assert_eq!(cached_authentication("se28-user", "old", ttl, ok(uid)), Ok((uid, true)));
        assert_eq!(cached_authentication("se28-other", "pw", ttl, ok(other)), Ok((other, true)));
        crate::api::auth::end_sessions_of(&state, uid).unwrap();
        let rejected = |_: &str, _: &str| Err(WebdavLoginFailure::Rejected);
        assert_eq!(
            cached_authentication("se28-user", "old", ttl, rejected),
            Err(WebdavLoginFailure::Rejected),
            "the old password was answered from the cache after the forced logout"
        );
        assert_eq!(cached_authentication("se28-other", "pw", ttl, rejected), Ok((other, false)));
    }

    /// SE-28: a login that was already asking the directory when the sessions
    /// ended does not put its answer into the cache afterwards.
    #[test]
    fn a_login_in_flight_during_a_forced_logout_is_not_cached() {
        let ttl = Duration::from_secs(60);
        let uid = 987_023;
        let racing = |_: &str, _: &str| {
            forget_webdav_logins_of(uid);
            Ok(uid)
        };
        // Not verified either: it is not mirrored into the passdb row the
        // logout removed.
        assert_eq!(cached_authentication("se28-racing", "old", ttl, racing), Ok((uid, false)));
        let rejected = |_: &str, _: &str| Err(WebdavLoginFailure::Rejected);
        assert_eq!(
            cached_authentication("se28-racing", "old", ttl, rejected),
            Err(WebdavLoginFailure::Rejected)
        );
        // With the cache off too.
        let racing_uncached = |_: &str, _: &str| {
            forget_webdav_logins_of(uid + 1);
            Ok(uid + 1)
        };
        assert_eq!(
            cached_authentication("se28-racing-uncached", "old", Duration::ZERO, racing_uncached),
            Ok((uid + 1, false))
        );
        // A logout that came before the login asked is not the login's to
        // lose, and another user's logout is not either.
        forget_webdav_logins_of(uid + 2);
        let after = |_: &str, _: &str| Ok(uid + 2);
        assert_eq!(cached_authentication("se28-after", "pw", ttl, after), Ok((uid + 2, true)));
        let other = |_: &str, _: &str| {
            forget_webdav_logins_of(uid + 4);
            Ok(uid + 3)
        };
        assert_eq!(cached_authentication("se28-bystander", "pw", ttl, other), Ok((uid + 3, true)));
    }

    /// SR-9: failures are counted per client and per name; past either
    /// budget the directory is not asked. An outage is not counted, and a
    /// success clears the client's count.
    #[test]
    fn failed_logins_are_throttled_before_the_directory_is_asked() {
        let asked = AtomicUsize::new(0);
        let rejected = |_: &str, _: &str| {
            asked.fetch_add(1, Ordering::SeqCst);
            Err(WebdavLoginFailure::Rejected)
        };
        for _ in 0..WEBDAV_MAX_FAILURES_PER_CLIENT {
            assert_eq!(webdav_login_with("sr9-a", "guess", "192.0.2.1", rejected), Err(WebdavLoginFailure::Rejected));
        }
        let throttled = webdav_login_with("sr9-a", "guess", "192.0.2.1", rejected);
        assert!(matches!(throttled, Err(WebdavLoginFailure::Throttled { retry_after_secs }) if retry_after_secs > 0));
        // Another name from the same client is throttled too.
        assert!(matches!(
            webdav_login_with("sr9-other", "guess", "192.0.2.1", rejected),
            Err(WebdavLoginFailure::Throttled { .. })
        ));
        assert_eq!(asked.load(Ordering::SeqCst), WEBDAV_MAX_FAILURES_PER_CLIENT as usize);

        // One name from many clients: the name's budget ends it, whatever
        // the case and spaces.
        asked.store(0, Ordering::SeqCst);
        for i in 0..WEBDAV_MAX_FAILURES_PER_USER {
            let name = if i % 2 == 0 { "sr9-b" } else { " SR9-B " };
            let _ = webdav_login_with(name, "guess", &format!("198.51.100.{i}"), rejected);
        }
        assert!(matches!(
            webdav_login_with("sr9-b", "guess", "203.0.113.9", rejected),
            Err(WebdavLoginFailure::Throttled { .. })
        ));
        assert_eq!(asked.load(Ordering::SeqCst), WEBDAV_MAX_FAILURES_PER_USER as usize);

        // An outage counts against nobody.
        let down = |_: &str, _: &str| Err(WebdavLoginFailure::Unavailable);
        for _ in 0..WEBDAV_MAX_FAILURES_PER_USER + 5 {
            assert_eq!(webdav_login_with("sr9-c", "pw", "192.0.2.3", down), Err(WebdavLoginFailure::Unavailable));
        }
        // A success takes back that name's slips from the client's count
        // (not the name's own count).
        let ok = |_: &str, _: &str| Ok(20_000);
        for _ in 0..WEBDAV_MAX_FAILURES_PER_CLIENT - 1 {
            let _ = webdav_login_with("sr9-d", "guess", "192.0.2.4", rejected);
        }
        assert_eq!(webdav_login_with("sr9-d", "pw", "192.0.2.4", ok), Ok(20_000));
        for _ in 0..WEBDAV_MAX_FAILURES_PER_CLIENT - 1 {
            assert_eq!(webdav_login_with("sr9-e", "guess", "192.0.2.4", rejected), Err(WebdavLoginFailure::Rejected));
        }

        // SC-28: but not other names' failures. A guesser who logs in with
        // their own account between guesses does not get the client's budget
        // back.
        for i in 0..WEBDAV_MAX_FAILURES_PER_CLIENT - 1 {
            let victim = format!("sc28-victim-{i}");
            assert_eq!(webdav_login_with(&victim, "guess", "192.0.2.6", rejected), Err(WebdavLoginFailure::Rejected));
            assert_eq!(webdav_login_with("sc28-mallory", "own-pw", "192.0.2.6", ok), Ok(20_000));
        }
        assert_eq!(webdav_login_with("sc28-victim-last", "guess", "192.0.2.6", rejected), Err(WebdavLoginFailure::Rejected));
        assert!(matches!(
            webdav_login_with("sc28-victim-more", "guess", "192.0.2.6", rejected),
            Err(WebdavLoginFailure::Throttled { .. })
        ));
        // Empty credentials never reach the directory.
        assert_eq!(webdav_login_with("", "pw", "192.0.2.5", ok), Err(WebdavLoginFailure::Rejected));
        assert_eq!(webdav_login_with("sr9-f", "", "192.0.2.5", ok), Err(WebdavLoginFailure::Rejected));
    }

    /// SE-74: logins that arrive while others are still with the directory
    /// are counted before they are asked. The budget used to be read from
    /// the failures recorded so far, so every login that was already in
    /// flight when the 10th failure was recorded reached LDAP as well.
    #[test]
    fn simultaneous_logins_stay_within_the_budget() {
        let threads = 24;
        let asked = Arc::new(AtomicUsize::new(0));
        let start = Arc::new(std::sync::Barrier::new(threads));
        let handles: Vec<_> = (0..threads)
            .map(|i| {
                let (asked, start) = (asked.clone(), start.clone());
                std::thread::spawn(move || {
                    start.wait();
                    // Each a guess of its own: the same guess would be one.
                    webdav_login_with("se74-race-user", &format!("guess-{i}"), "100.64.74.9", move |_, _| {
                        asked.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(300));
                        Err(WebdavLoginFailure::Rejected)
                    })
                })
            })
            .collect();
        let results: Vec<_> = handles.into_iter().map(|handle| handle.join().unwrap()).collect();
        let asked = asked.load(Ordering::SeqCst);
        assert!(asked <= WEBDAV_MAX_FAILURES_PER_CLIENT as usize, "{asked} logins reached the directory");
        let throttled = results.iter().filter(|r| matches!(r, Err(WebdavLoginFailure::Throttled { .. }))).count();
        assert_eq!(asked + throttled, threads);
    }

    /// SE-74: the logins of one client for the same credentials, that arrive
    /// together while the cache is cold, are one check with the directory.
    /// More of them than the client's budget all pass when the password is
    /// right, and none of them is counted against it afterwards.
    #[test]
    fn simultaneous_logins_with_the_right_password_all_pass() {
        let threads = 3 * WEBDAV_MAX_FAILURES_PER_CLIENT as usize / 2;
        let asked = Arc::new(AtomicUsize::new(0));
        let start = Arc::new(std::sync::Barrier::new(threads));
        let handles: Vec<_> = (0..threads)
            .map(|_| {
                let (asked, start) = (asked.clone(), start.clone());
                std::thread::spawn(move || {
                    start.wait();
                    webdav_login_with("se74-right-user", "right", "100.64.74.10", move |_, _| {
                        asked.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(500));
                        Ok(20_074)
                    })
                })
            })
            .collect();
        for handle in handles {
            assert_eq!(handle.join().unwrap(), Ok(20_074));
        }
        let asked = asked.load(Ordering::SeqCst);
        assert!(asked < threads, "{asked} logins reached the directory");
        assert_eq!(crate::common::util::failed_password_count("webdav-client:100.64.74.10"), 0);
    }

    /// SE-74: the ones that waited answer as the one that asked did, and a
    /// guess that is wrong is one failure, however many logins sent it. A
    /// next one, when the first is over, is a guess of its own again.
    #[test]
    fn logins_that_waited_answer_as_the_one_that_asked() {
        let threads = 12;
        let asked = Arc::new(AtomicUsize::new(0));
        let start = Arc::new(std::sync::Barrier::new(threads));
        let handles: Vec<_> = (0..threads)
            .map(|_| {
                let (asked, start) = (asked.clone(), start.clone());
                std::thread::spawn(move || {
                    start.wait();
                    webdav_login_with("se74-wrong-user", "wrong", "100.64.74.11", move |_, _| {
                        asked.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(500));
                        Err(WebdavLoginFailure::Rejected)
                    })
                })
            })
            .collect();
        for handle in handles {
            assert_eq!(handle.join().unwrap(), Err(WebdavLoginFailure::Rejected));
        }
        let failures = crate::common::util::failed_password_count("webdav-client:100.64.74.11");
        assert_eq!(failures as usize, asked.load(Ordering::SeqCst));
        assert!(asked.load(Ordering::SeqCst) < threads);
        // Another client with the same credentials is not waited for.
        let ok = |_: &str, _: &str| Ok(20_075);
        assert_eq!(webdav_login_with("se74-wrong-user", "wrong", "100.64.74.12", ok), Ok(20_075));
    }

    /// SE-74: a login that dies while it asks hands the ones that waited an
    /// answer that counts against nobody, and the next login asks anew.
    #[test]
    fn a_login_that_panics_does_not_leave_the_others_waiting() {
        let (entered, asking) = std::sync::mpsc::channel();
        let leader = std::thread::spawn(move || {
            webdav_login_with("se74-panic-user", "pw", "100.64.74.13", move |_, _| {
                entered.send(()).unwrap();
                std::thread::sleep(Duration::from_millis(300));
                panic!("the directory's client broke");
            })
        });
        asking.recv().unwrap();
        let waited = webdav_login_with("se74-panic-user", "pw", "100.64.74.13", |_, _| Ok(1));
        assert!(leader.join().is_err());
        assert_eq!(waited, Err(WebdavLoginFailure::Unavailable));
        assert_eq!(crate::common::util::failed_password_count("webdav-client:100.64.74.13"), 1);
        assert_eq!(webdav_login_with("se74-panic-user", "pw", "100.64.74.13", |_, _| Ok(20_076)), Ok(20_076));
    }

    /// SR-9 through the middleware and a directory on the wire: once the
    /// client's budget is spent, /dav answers 429 and no connection reaches
    /// LDAP.
    #[tokio::test]
    async fn dav_answers_429_without_asking_the_directory() {
        let ldap = fake_ldap(49, None, false);
        crate::common::env::set_for_test("SSSD_LDAP_URI", Some(&ldap.uri));
        let state = test_support::test_state();
        state
            .config_store
            .save(&crate::common::config::Config {
                auth_enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
        let app = axum::Router::new()
            .route("/dav/*path", axum::routing::any(|| async { "reached" }))
            .layer(axum::middleware::from_fn_with_state(state, auth_middleware));
        let basic = format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode("sr9-wire:guess")
        );
        let request = || {
            Request::get("/dav/home/a.txt")
                .header(header::AUTHORIZATION, &basic)
                .header("x-forwarded-for", "203.0.113.50")
                .body(Body::empty())
                .unwrap()
        };
        for _ in 0..WEBDAV_MAX_FAILURES_PER_CLIENT {
            let response = app.clone().oneshot(request()).await.unwrap();
            assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
        }
        assert_eq!(ldap.connections.load(Ordering::SeqCst), WEBDAV_MAX_FAILURES_PER_CLIENT as usize);
        let response = app.clone().oneshot(request()).await.unwrap();
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert!(response.headers().contains_key(header::RETRY_AFTER));
        assert_eq!(ldap.connections.load(Ordering::SeqCst), WEBDAV_MAX_FAILURES_PER_CLIENT as usize);
        crate::common::env::set_for_test("SSSD_LDAP_URI", None);
    }
}
