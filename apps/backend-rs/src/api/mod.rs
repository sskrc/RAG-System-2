use crate::api::error::AppError;
use crate::common::env::env_optional_string;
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
pub mod ai_backends;
pub mod ai_chat;
pub mod ai_chat_design;
pub mod ai_chat_memory;
pub mod ai_chat_schedules;
pub mod ai_chat_suggestion;
pub mod ai_chat_preferences;
pub mod ai_chat_view;
pub mod auth;
pub mod branding;
pub mod ai_chat_browser;
pub mod ai_chat_dialogue;
pub mod collabora;
pub mod config;
pub mod db;
pub mod download;
pub mod dub;
pub mod editor_collab;
pub mod embedding_index;
pub mod error;
pub mod file_access;
pub mod files;
pub mod jobs;
pub mod google_oauth;
pub mod link_gate;
pub mod logs;
pub mod arbiter;
pub mod media_meta;
pub mod middleware;
pub mod music_score;
pub mod open_counts;
pub mod page_text;
pub mod pages;
pub mod password_limits;
pub mod photos;
pub mod principal;
pub mod rag_lexical;
pub mod serve;
pub mod service_health;
pub mod shares;
pub mod chat_shares;
pub mod smb;
pub mod speech;
pub mod storyboards;
pub mod subtitle_translate;
pub mod system;
#[cfg(test)]
pub(crate) mod test_support;
#[cfg(test)]
mod response_types;
pub mod tasks;
pub mod tree_events;
pub mod upload;
pub mod user_events;
pub mod util;
pub mod webdav;
pub mod webdav_login;
pub mod office_ai;
pub mod word_corrections;
pub mod wopi;

/// The API's state: the shared handles (`AppContext`, which it derefs to)
/// and what only the HTTP layer and the jobs it starts hold. What the
/// handlers keep between requests (the registries, the caches, the counts)
/// is here too, not in statics (architecture-review-2026-10-10.md AR-7).
pub struct ApiState {
    pub app: Arc<crate::services::context::AppContext>,
    pub editor_collab: Arc<editor_collab::CollabManager>,
    pub cookie_key: Key,
    pub internal_token: Option<String>,
    pub wopi_token_secret: String,
    pub branding_assets: Arc<branding::BrandingAssets>,
    /// The chat's state: the turns running now, the uploads being staged,
    /// the measurements of the AI services, and the rest the chat keeps.
    pub chat: Arc<crate::ai_chat::ServerState>,
    /// The shares' public photo streams: how many are open, and the news
    /// that a share changed.
    pub share_streams: shares::ShareStreams,
    /// The gallery's event streams each signed-in user holds open (SD-27).
    pub photo_streams: open_counts::OpenCounts<u32>,
    /// The other event streams each signed-in user holds open (the explorer's,
    /// a summary's, the jobs', the log's), per kind.
    pub user_streams: open_counts::UserStreams,
    /// What each signed-in user hears of the tree's changes, for all of their
    /// screens.
    pub tree_feeds: tree_events::TreeFeeds,
    /// The office assistant's requests running now.
    pub office_requests: office_ai::Requests,
    /// The budgets of the public links' passwords (SD-13).
    pub link_passwords: password_limits::PasswordLimits,
    /// The WebDAV logins' cache, flights and budgets (SR-9, SE-28, SE-74).
    pub webdav_logins: Arc<webdav_login::WebdavLogins>,
    /// Samba's passdb, and the passwords this process pushed into it.
    pub passdb: smb::Passdb,
    /// The identity provider's discovery document.
    pub oidc_discovery: auth::OidcDiscovery,
    /// The sign-ins with Google that wait for Google's redirect.
    pub google_sign_ins: google_oauth::PendingSignIns,
    /// The gallery's place names resolved from coordinates.
    pub place_names: photos::PlaceNames,
    /// The dashboard's caches: the disk usage per user, the folder sizes and
    /// the queue snapshot.
    pub disk_usage: system::DiskUsageCache,
    pub dir_sizes: files::DirSizes,
    pub queue_status: tokio::sync::Mutex<Option<(std::time::Instant, crate::stores::task_queue_store::QueueStatus)>>,
    /// Held while the mount is measured: one measure at a time.
    pub fuse_benchmark: Arc<tokio::sync::Mutex<()>>,
}

/// What the API signs and checks with: the session cookies' key, the
/// workers' token and the WOPI access tokens' key.
pub struct ApiKeys {
    pub cookie_key: Key,
    pub internal_token: Option<String>,
    pub wopi_token_secret: String,
}

impl ApiKeys {
    pub fn from_env() -> Self {
        // Dedicated signing key for WOPI access tokens. Never falls back to
        // the internal API token: a leaked WOPI token must not double as a
        // worker credential (or vice versa). Without the variable a
        // per-process key is generated, so open Collabora sessions break on
        // restart — hence the ERROR.
        let wopi_token_secret = env_optional_string("FS_WOPI_TOKEN_SECRET").unwrap_or_else(|| {
            tracing::error!(
                source = "API",
                "FS_WOPI_TOKEN_SECRET is not set; using a per-process WOPI signing key (Office sessions will not survive a restart)."
            );
            let mut bytes = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut bytes);
            base64::engine::general_purpose::STANDARD.encode(bytes)
        });
        Self {
            cookie_key: load_cookie_key(),
            internal_token: crate::common::http::internal_api_token_from_env(),
            wopi_token_secret,
        }
    }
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
        crate::common::deployment::cors_allowed_origins()
            .iter()
            .filter_map(|origin| origin.parse::<axum::http::HeaderValue>().ok())
            .collect();
    if origins.is_empty() {
        base
    } else {
        base.allow_origin(origins)
    }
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

impl ApiState {
    /// The chat's handles: the shared ones and the chat's state.
    pub fn chat_context(&self) -> crate::ai_chat::ServerChat {
        crate::ai_chat::ServerChat::new((*self.app).clone(), self.chat.clone())
    }

    /// The API's state over the shared handles, with the keys from the
    /// environment.
    pub fn new(app: Arc<crate::services::context::AppContext>) -> Self {
        Self::with_keys(app, ApiKeys::from_env())
    }

    /// The API's state over the shared handles and `keys`: the branding
    /// assets, the collaborative editor's sessions, the chat's measurements,
    /// and the registries and caches empty.
    pub fn with_keys(app: Arc<crate::services::context::AppContext>, keys: ApiKeys) -> Self {
        let passdb = smb::Passdb::recording_in(app.system.clone());
        let branding_assets = Arc::new(branding::BrandingAssets::new(app.settings.branding_dir()));
        let google_sign_ins = google_oauth::PendingSignIns::new(app.clients.external.clone());
        Self {
            app,
            editor_collab: Arc::new(editor_collab::CollabManager::new()),
            cookie_key: keys.cookie_key,
            internal_token: keys.internal_token,
            wopi_token_secret: keys.wopi_token_secret,
            branding_assets,
            chat: Default::default(),
            share_streams: shares::ShareStreams::default(),
            photo_streams: Default::default(),
            user_streams: Default::default(),
            tree_feeds: Default::default(),
            office_requests: Default::default(),
            link_passwords: Default::default(),
            webdav_logins: Arc::new(webdav_login::WebdavLogins::from_env()),
            passdb,
            oidc_discovery: Default::default(),
            google_sign_ins,
            place_names: Default::default(),
            disk_usage: Default::default(),
            dir_sizes: Default::default(),
            queue_status: Default::default(),
            fuse_benchmark: Default::default(),
        }
    }
}

/// Serve the API on `port` (`FS_API_BIND_HOST`, loopback by default) until
/// the listener fails.
pub async fn serve(state: Arc<ApiState>, port: u16) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let app = build_router(state);
    let bind_host = crate::common::deployment::api_bind_host();
    let addr = format!("{}:{}", bind_host, port);
    let listener = TcpListener::bind(&addr).await?;
    tracing::info!(addr, "core API server listening");
    // `ConnectInfo` gives `worker_middleware` the TCP peer for the internal
    // token's source check.
    axum::serve(listener, app.into_make_service_with_connect_info::<std::net::SocketAddr>()).await?;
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
        // A video's frames for the seek bar, once the worker made them.
        .route(&path("/storyboard"), get(storyboards::get_file_storyboard))
        .route(&path("/storyboard/image"), get(storyboards::get_file_storyboard_image))
        // The photo preview of the file, when it is in the photo index.
        .route(&path("/preview"), get(photos::preview::file_preview))
        .route(&path("/metadata/rich"), get(media_meta::get_rich_metadata))
        .route(&path("/metadata/ocr"), get(media_meta::get_ocr_metadata))
        .route(&path("/transcript"), get(ai::get_transcript))
        // The subtitles in another language; a share's visitor is refused
        // in the handler (it spends the server's model).
        .route(&path("/subtitle-translate"), post(subtitle_translate::translate_subtitles))
        // The instrumental of the sound for a dub; a share's visitor is refused.
        .route(&path("/dub"), post(dub::start_dub))
        .route(&path("/archive/contents"), get(files::list_archive_contents))
        .route(&path("/archive/extract"), get(files::get_archive_file_content))
        .route(&path("/mail/archive"), get(files::mail_archive))
        .route(&path("/rom/detect"), get(files::detect_rom_type))
        .route(&path("/sqlite/tables"), get(db::list_tables))
        .route(&path("/sqlite/tables/:table/content"), get(db::get_table_data))
        .route(&path("/anki/cards"), get(db::anki_cards))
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
        .merge(chat_shares::internal_router())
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
        // The transcript and a picture's text, corrected by hand: the owner
        // side only, so not among `file_routes`.
        .route(
            "/api/fs/files/:uuid/corrections",
            get(word_corrections::get_corrections)
                .patch(word_corrections::correct_words)
                .delete(word_corrections::drop_corrections),
        )
        .route(
            "/api/fs/files/:uuid/corrections/reuse",
            post(word_corrections::reuse_corrections),
        )
        .route(
            "/api/fs/files/:uuid/rotate",
            post(files::rotate_image_file),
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
            axum::routing::patch(photos::patch_person).delete(photos::delete_person),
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
        .route("/api/fs/fs/upload/abort/:upload_id", post(upload::upload_abort))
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
        .route("/api/fs/tasks/failed", get(tasks::get_failed_tasks))
        .route("/api/fs/tasks/failed/retry", post(tasks::retry_failed_tasks))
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
        .route("/api/fs/system/version", get(system::get_build_version))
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
            "/api/fs/system/services",
            get(service_health::get_service_health)
                .layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        .route(
            "/api/fs/system/speed-test",
            get(system::get_speed_test),
        )
        .route("/api/fs/fs/events", get(system::stream_events))
        // What changed of the caller's own (their conversations), for their other screens (chat-live-sync-2026-12-15.md).
        .route("/api/fs/user/events", get(user_events::stream_user_events))
        .route(
            "/api/fs/files/:uuid/summary/events",
            get(system::stream_summary_events),
        )
        .route("/api/fs/jobs", get(jobs::list).post(jobs::start))
        .route("/api/fs/jobs/events", get(jobs::events))
        .route("/api/fs/jobs/capabilities", get(jobs::capabilities))
        .route("/api/fs/jobs/separation/models", get(jobs::separation_models))
        .route("/api/fs/jobs/:job_id", get(jobs::get).delete(jobs::cancel))
        .route("/api/fs/jobs/:job_id/download", get(jobs::download))
        .route(
            "/api/fs/config",
            get(config::get_config).patch(config::update_config),
        )
        .route(
            "/api/fs/config/favicon",
            post(branding::upload_branding_favicon),
        )
        .route(
            "/api/fs/config/ai-backends",
            get(ai_backends::get_ai_backends).layer(axum::middleware::from_fn_with_state(state.clone(), util::require_admin)),
        )
        .merge(crate::api::google_oauth::runtime_start_router())
        // Images and documents ride in the message as data URLs (24 MiB of
        // binaries at most, 4/3 of that once encoded).
        // Stops the caller's running turn (PA-194).
        .route("/api/fs/ai/chat/stop", post(ai_chat::stop))
        .route("/api/fs/ai/chat/steer", post(ai_chat::steer))
        .route(
            "/api/fs/ai/chat",
            post(ai_chat::chat).layer(DefaultBodyLimit::max(BODY_LIMIT_LARGE_JSON)),
        )
        .route(
            "/api/fs/ai/chat/sessions",
            get(ai_chat::list_sessions).post(ai_chat::create_session),
        )
        .route(
            "/api/fs/ai/chat/sessions/:session_id",
            get(ai_chat_view::get_session)
                .patch(ai_chat::update_session)
                .delete(ai_chat::delete_session),
        )
        // What a message's folded parts hold (chat-history-light-2026-10-23.md).
        .route(
            "/api/fs/ai/chat/sessions/:session_id/messages/:message_id/details",
            get(ai_chat_view::message_details),
        )
        .route(
            "/api/fs/ai/chat/sessions/:session_id/truncate",
            post(ai_chat::truncate_session),
        )
        // Another version of a message the user edited, put back on the line
        // (chat-message-edit-branch-2026-11-30.md).
        .route(
            "/api/fs/ai/chat/sessions/:session_id/versions",
            post(ai_chat::switch_version),
        )
        .route(
            "/api/fs/ai/chat/search",
            get(ai_chat::search_sessions),
        )
        // The files of all of the caller's conversations, newest first (chat-files-view-2026-12-15.md).
        // Their bytes are read through their conversation, as before.
        .route(
            "/api/fs/ai/chat/files",
            get(ai_chat::list_files),
        )
        // The next message the box offers after an answer (chat-input-suggestion-2026-11-28.md).
        .route(
            "/api/fs/ai/chat/sessions/:session_id/suggestion",
            post(ai_chat_suggestion::suggest_next),
        )
        // A version the user made on the canvas (design-workspace-2026-11-23.md D6); a page is
        // 200 KB at most, well inside the default body limit even escaped.
        .route(
            "/api/fs/ai/chat/sessions/:session_id/designs",
            post(ai_chat_design::save_design_version),
        )
        // A slide deck of the conversation made a new design (pptx-into-design-2026-12-11.md).
        .route(
            "/api/fs/ai/chat/sessions/:session_id/designs/import",
            post(ai_chat_design::import_design),
        )
        // A design written out (chat-attachments-documents-office-2026-11-29.md C1): the page as the
        // canvas draws it carries its pictures, so its body may be larger than the default.
        .route(
            "/api/fs/ai/chat/sessions/:session_id/designs/export",
            post(ai_chat_design::export_design_file)
                .layer(DefaultBodyLimit::max(crate::ai_chat::design::export::EXPORT_HTML_MAX_BYTES * 2)),
        )
        // The caller's schedules (chat-design-memory-schedule-2026-11-23.md S1).
        .route("/api/fs/ai/chat/schedules", get(ai_chat_schedules::list_schedules).post(ai_chat_schedules::create))
        .route("/api/fs/ai/chat/schedules/:id", put(ai_chat_schedules::update).delete(ai_chat_schedules::delete))
        .route("/api/fs/ai/chat/schedules/:id/run", post(ai_chat_schedules::run))
        // What the chat remembers of the caller (chat-design-memory-schedule-2026-11-23.md M1).
        .route("/api/fs/ai/chat/memories", get(ai_chat_memory::list_memories).post(ai_chat_memory::add_memory))
        .route("/api/fs/ai/chat/memories/enabled", put(ai_chat_memory::set_memory_enabled))
        .route("/api/fs/ai/chat/memories/:id", delete(ai_chat_memory::forget_memory))
        // The caller's own instructions to the chat (chat-features-2026-10-22.md D).
        .route(
            "/api/fs/ai/chat/preferences",
            get(ai_chat_preferences::get_preferences).put(ai_chat_preferences::put_preferences),
        )
        // Join a turn that is still running, from its first event.
        .route(
            "/api/fs/ai/chat/sessions/:session_id/stream",
            get(ai_chat::follow_turn),
        )
        // Under the conversation: a file is found through its conversation and
        // its owner both, so another conversation's id and an id that never was
        // answer alike (chat-file-isolation-2026-11-20.md).
        .route(
            "/api/fs/ai/chat/sessions/:session_id/attachments/:attachment_id",
            get(ai_chat::get_attachment),
        )
        // The live view of the conversation's page in the user's browser: its frames, and the
        // user's own hand in it (browser-server-chromium-2026-11-29.md K6, K7).
        .route(
            "/api/fs/ai/chat/sessions/:session_id/browser/live",
            get(ai_chat_browser::connect).layer(axum::middleware::from_fn(util::require_same_origin)),
        )
        // Collabora's token for a file of a conversation, read only
        // (chat-attachment-office-2026-11-30.md).
        .route(
            "/api/fs/ai/chat/sessions/:session_id/attachments/:attachment_id/office",
            get(ai_chat::attachment_office),
        )
        // A file of a conversation into a folder the user chose.
        .route(
            "/api/fs/ai/chat/sessions/:session_id/attachments/:attachment_id/save",
            post(ai_chat::save_attachment),
        )
        // The words a camera frame left in a message, deleted.
        .route(
            "/api/fs/ai/chat/sessions/:session_id/attachments/:attachment_id/camera-words",
            delete(ai_chat::delete_camera_words),
        )
        // A file for the next message. The upload enforces its own
        // size cap while streaming (AI_CHAT_ATTACHMENT_MAX_BYTES), so
        // the router-wide body limit is lifted for this route only.
        .route(
            "/api/fs/ai/chat/uploads",
            post(ai_chat::upload_media).layer(DefaultBodyLimit::disable()),
        )
        // A few seconds of voice for the box: read up to a limit, so the
        // body limit is the recording's own plus the form's framing.
        .route(
            "/api/fs/ai/chat/transcribe",
            post(ai_chat::transcribe_voice).layer(DefaultBodyLimit::max(crate::ai_chat::MAX_VOICE_BYTES + 64 * 1024)),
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
        // The call's full-duplex dialogue with a speech-to-speech model (voice-call-dialogue-2026-11-21.md).
        .route(
            "/api/fs/ai/chat/sessions/:session_id/dialogue",
            get(ai_chat_dialogue::connect).layer(axum::middleware::from_fn(util::require_same_origin)),
        )
        .route("/api/fs/ai/chat/capabilities", get(ai_chat::capabilities))
        .route("/api/fs/ai/chat/engine", get(ai_chat::engine_status))
        .route("/api/fs/ai/embedding/reindex", post(embedding_index::reindex))
        // Reading a text aloud: a short JSON body in, a WAV out.
        .route("/api/fs/ai/speech", post(speech::speak).layer(DefaultBodyLimit::max(speech::BODY_LIMIT)))
        // A score's text in, what the score viewer draws out; kept nowhere.
        // A share's visitor has the same route under the share's root.
        .route(
            "/api/fs/music/score/render",
            post(music_score::render).layer(DefaultBodyLimit::max(music_score::BODY_LIMIT)),
        )
        .route("/api/fs/ai/speech/engine", get(speech::engine))
        .route("/api/fs/ai/summary/:uuid", get(ai::proxy_summary))
        .route(
            "/api/fs/wopi/token/:uuid",
            get(wopi::issue_wopi_token),
        )
        .merge(pages::internal_router().with_state(state.clone()))
        .layer(axum::middleware::from_fn_with_state(state.clone(), middleware::user_middleware))
}

/// A path of the workers' router (`/api/v1/worker/<path>`).
fn worker_path(path: &str) -> String {
    format!("/api/v1/worker/{path}")
}

use crate::common::arbiter::protocol::path as arbiter_path;
use crate::services::task_queue::protocol::path as task_path;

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
            post(media_meta::post_transcription),
        )
        .route(
            "/api/v1/worker/files/:uuid/metadata/transcription/fresh",
            get(media_meta::get_fresh_transcription),
        )
        .route("/api/v1/worker/files/:uuid/subtitles", get(media_meta::get_subtitles))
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
        .route(&worker_path(arbiter_path::MEDIA_ACQUIRE), post(arbiter::acquire_media))
        .route(&worker_path(arbiter_path::MEDIA_RENEW), post(arbiter::renew_media))
        .route(&worker_path(arbiter_path::MEDIA_RELEASE), post(arbiter::release_media))
        // Which moments the vision model should describe. Internal: the RAG
        // worker asks before it samples, so the expensive pass follows the
        // cheap one instead of a fixed interval.
        .route(
            "/api/v1/worker/photos/assets/by-file/:uuid/caption-frames",
            get(photos::search_unified::caption_frames),
        )
        // The task queue's protocol (`services::task_queue::protocol`).
        .route(&worker_path(task_path::CLAIM), post(tasks::claim_task))
        .route(&worker_path(task_path::WAIT), post(tasks::wait_for_tasks))
        .route(&worker_path(task_path::DEPTH), post(tasks::task_depth))
        .route(&worker_path(task_path::COMPLETE), post(tasks::complete_task))
        .route(&worker_path(task_path::FAIL), post(tasks::fail_task))
        .route(&worker_path(task_path::RELEASE), post(tasks::release_task))
        .route(&worker_path(task_path::HEARTBEAT), post(tasks::heartbeat_tasks))
        .route(&worker_path(task_path::SPAWN_CHILDREN), post(tasks::spawn_children))
        .route(&worker_path(task_path::RESET_WORKER), post(tasks::reset_worker))
        .route(&worker_path(task_path::COMPLETE_CHILD), post(tasks::complete_child_task))
        .route(&worker_path(task_path::CHILD_RESULTS), get(tasks::get_child_results))
        .route("/api/v1/worker/logs", post(logs::post_log))
        .route(
            "/api/v1/worker/files/:uuid/summary/push",
            post(system::push_summary_event),
        )
        // The index worker reads the settings, and holds its vectors to the
        // record of the model they are of.
        .route("/api/v1/worker/config", get(config::get_worker_config))
        // The words of the units, for the search that does not need the router.
        .route(
            "/api/v1/worker/files/:uuid/lexical",
            post(rag_lexical::worker_write)
                .delete(rag_lexical::worker_delete)
                .layer(DefaultBodyLimit::max(rag_lexical::BODY_LIMIT)),
        )
        .route("/api/v1/worker/embedding/record", get(embedding_index::worker_record).post(embedding_index::worker_write_record))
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
/// What answers the chat's `view_file` page with the API's own routes
/// (`ai_chat::view_page::PageServer`): weak, as the API holds the chat's state.
pub(crate) struct ViewPageServer(std::sync::Weak<ApiState>);

impl ViewPageServer {
    pub(crate) fn new(state: &Arc<ApiState>) -> Self {
        ViewPageServer(Arc::downgrade(state))
    }
}

impl crate::ai_chat::PageServer for ViewPageServer {
    fn router(&self) -> Option<Router> {
        self.0.upgrade().map(build_router)
    }

    fn file_bytes(
        &self,
        file: tokio::fs::File,
        request: axum::http::HeaderMap,
        head_only: bool,
        base: axum::http::response::Builder,
    ) -> futures::future::BoxFuture<'static, axum::response::Response> {
        Box::pin(async move { serve::serve_ranged(file, &request, head_only, base).await })
    }
}

pub(crate) fn build_router(state: Arc<ApiState>) -> Router {
    // The chat's `view_file` page reads through this router (`ai_chat::view_page`).
    let _ = state.chat.page_server.set(Arc::new(ViewPageServer::new(&state)));
    // The chat's spreadsheet tools open their views of Office documents through this (`wopi::OfficeViews`).
    let _ = state.chat.office.set(Arc::new(wopi::OfficeViews::new(&state)));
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
        // Collabora's AI assistant, answered by AI-Router (chat-attachments-documents-office-2026-11-29.md D2).
        // The handler reads the body itself, up to its own limit, after the key.
        .route(
            "/api/wopi/ai/v1/chat/completions",
            post(office_ai::chat_completions).layer(DefaultBodyLimit::disable()),
        )
        .route(
            "/api/wopi/ai/v1/images/generations",
            post(office_ai::image_generations).layer(DefaultBodyLimit::disable()),
        )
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
        .merge(crate::api::google_oauth::callback_router(state.google_sign_ins.clone()))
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
        // No file of this origin is the stylesheet of a page of it (47c).
        .layer(axum::middleware::from_fn(middleware::refuse_xslt_fetch))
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
mod worker_routes_tests {
    use std::collections::BTreeSet;

    /// The path with each `:name` and `{name}` as `*`.
    fn shape(path: &str) -> String {
        let part = |part: &str| if part.starts_with(':') || part.contains('{') { "*".to_string() } else { part.to_string() };
        path.split('/').map(part).collect::<Vec<_>>().join("/")
    }

    /// Every path the index worker asks for is a route of [`super::worker_router`],
    /// with its method: the worker takes a 404 for "the file has none", so a
    /// path no route has (the subtitles' was only among the browser's) went
    /// unnoticed (project-review-fixes-2026-12-26.md).
    #[test]
    fn what_the_index_worker_asks_for_has_a_route() {
        use crate::common::source_scan::{production_lines, rust_sources};
        let source = include_str!("mod.rs");
        let router = &source[source.find("fn worker_router(").unwrap()..source.find("fn dav_router(").unwrap()];
        let path = regex::Regex::new(r#"^\s*"/api/v1/worker/([^"]+)""#).unwrap();
        let method = regex::Regex::new(r"\b(get|post|delete)\(").unwrap();
        let mut routes = BTreeSet::new();
        for route in router.split(".route(").skip(1) {
            let Some(path) = path.captures(route) else { continue };
            for method in method.captures_iter(route) {
                routes.insert((method[1].to_string(), shape(&path[1])));
            }
        }
        // The queue's and the arbiter's paths are constants both sides read.
        let constant = regex::Regex::new(r"pub const (\w+): &str").unwrap();
        for (module, protocol) in [
            ("task_path", include_str!("../services/task_queue/protocol.rs")),
            ("arbiter_path", include_str!("../../core/src/arbiter/protocol.rs")),
        ] {
            for name in constant.captures_iter(protocol) {
                assert!(router.contains(&format!("{module}::{})", &name[1])), "no route of the workers' for {module}::{}", &name[1]);
            }
        }

        let call = regex::Regex::new(r#"\.(get_json|get_json_with_timeout|get_bytes|get_bytes_prefix|download_to_temp|post_json|post_json_value|request)\(\s*(?:reqwest::Method::(\w+),\s*)?(?:&?(?:format!\()?"([^"]+)"|(\w+))"#).unwrap();
        let (mut asked, mut unknown) = (0, Vec::new());
        for (rel, file) in rust_sources() {
            if !rel.starts_with("src/workers/rag_index_worker/") {
                continue;
            }
            let text = std::fs::read_to_string(&file).unwrap();
            let code = production_lines(&text).into_iter().map(|(_, line)| line).collect::<Vec<_>>().join("\n");
            for found in call.captures_iter(&code) {
                // The client's own methods hand the path on, and the queue's
                // client names a constant (above).
                let path = match (found.get(3), found.get(4).map(|name| name.as_str())) {
                    (Some(path), _) if path.as_str().starts_with("{path}") && rel.ends_with("/backend.rs") => continue,
                    (Some(path), _) => shape(path.as_str()),
                    (None, Some("path" | "method")) if rel.ends_with("/backend.rs") => continue,
                    (None, name) => {
                        unknown.push(format!("{rel}: {} of {name:?}, which this test cannot read", &found[1]));
                        continue;
                    }
                };
                let method = match (&found[1], found.get(2)) {
                    ("request", Some(method)) => method.as_str().to_ascii_lowercase(),
                    (name, _) if name.starts_with("post") => "post".to_string(),
                    _ => "get".to_string(),
                };
                asked += 1;
                if !routes.contains(&(method.clone(), path.clone())) {
                    unknown.push(format!("{rel}: {method} {path}"));
                }
            }
        }
        assert!(unknown.is_empty(), "no route of the workers' for:\n{}", unknown.join("\n"));
        assert!(asked >= 15, "only {asked} requests of the worker were found: the pattern no longer reads them");
    }
}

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
        // 47c: the whole router refuses a same-origin stylesheet fetch, before
        // it looks for a route.
        let stylesheet = client
            .get(format!("http://{addr}/api/v1/public/no-such-route"))
            .header("Sec-Fetch-Site", "same-origin")
            .header("Sec-Fetch-Dest", "xslt")
            .send()
            .await
            .unwrap();
        assert_eq!(stylesheet.status(), reqwest::StatusCode::FORBIDDEN);
        let wrong = client.delete(format!("http://{addr}/api/v1/public/branding/logo")).send().await.unwrap();
        assert_eq!(wrong.status(), reqwest::StatusCode::METHOD_NOT_ALLOWED);
        let body: serde_json::Value = wrong.json().await.unwrap();
        assert_eq!(body["error"], "method_not_allowed");
    }
}
