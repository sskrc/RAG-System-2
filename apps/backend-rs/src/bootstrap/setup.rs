use crate::common::app_config::AppConfig;
use crate::common::config::{
    DEFAULT_AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS, DEFAULT_PHOTO_PREVIEW_MAX_EDGE,
    DEFAULT_PHOTO_PREVIEW_VIDEO_CRF, DEFAULT_PHOTO_PREVIEW_WEBP_QUALITY,
};
use axum::{
    extract::{Multipart, Path as AxumPath, State},
    http::StatusCode,
    response::{IntoResponse, Json},
    routing::{get, post},
    Router,
};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Clone)]
struct SetupState {
    payload_tx: Arc<tokio::sync::Mutex<Option<tokio::sync::oneshot::Sender<SetupPayload>>>>,
    shutdown_tx: tokio::sync::mpsc::Sender<()>,
    branding_assets: Arc<crate::api::branding::BrandingAssets>,
}

fn default_true() -> bool {
    true
}

fn default_photo_preview_max_edge() -> u32 {
    DEFAULT_PHOTO_PREVIEW_MAX_EDGE
}

fn default_photo_preview_webp_quality() -> u8 {
    DEFAULT_PHOTO_PREVIEW_WEBP_QUALITY
}

fn default_photo_preview_video_crf() -> u8 {
    DEFAULT_PHOTO_PREVIEW_VIDEO_CRF
}

fn default_ai_index_video_frame_interval_seconds() -> u64 {
    DEFAULT_AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS
}

fn default_whisper_transcription_enabled() -> bool {
    true
}

fn default_openai_temperature() -> String {
    crate::common::config::DEFAULT_OPENAI_TEMPERATURE.to_string()
}

#[derive(Deserialize, Serialize, Clone, Debug)]
pub struct SetupPayload {
    pub mount_point: String,
    pub auth_enabled: bool,
    pub allow_sharing: bool,
    pub allow_publishing: bool,
    pub photo_explorer_enabled: bool,
    #[serde(default = "default_true")]
    pub photo_face_detection_enabled: bool,
    #[serde(default = "default_true")]
    pub photo_derivative_generation_enabled: bool,
    #[serde(default = "default_true")]
    pub photo_heic_high_quality_enabled: bool,
    #[serde(default = "default_true")]
    pub photo_similarity_detection_enabled: bool,
    #[serde(default = "default_true")]
    pub photo_semantic_search_enabled: bool,
    #[serde(default = "default_true")]
    pub photo_video_analysis_enabled: bool,
    #[serde(default = "default_true")]
    pub media_conversion_enabled: bool,
    #[serde(default = "default_true")]
    pub image_upscale_enabled: bool,
    #[serde(default = "default_true")]
    pub ai_chat_full_access_enabled: bool,
    pub code_sandbox_enabled: bool,
    pub api_port: u16,
    pub ai_processing_enabled: bool,
    pub image_ai_processing_enabled: bool,
    pub yomitoku_ocr_enabled: bool,
    #[serde(default = "default_whisper_transcription_enabled")]
    pub whisper_transcription_enabled: bool,
    pub ai_chat_provider: String,
    pub ai_caption_provider: String,
    pub ai_embedding_provider: String,
    pub ai_embedding_model: String,
    pub ai_embedding_device: String,
    pub ai_index_device_policy: String,
    pub ai_index_require_idle: bool,
    pub ai_index_idle_grace_seconds: u64,
    pub ai_index_max_image_pixels: u64,
    #[serde(default = "default_ai_index_video_frame_interval_seconds")]
    pub ai_index_video_frame_interval_seconds: u64,
    pub ollama_chat_model: String,
    pub ollama_vision_model: String,
    /// OpenAI-compatible provider settings; optional so older wizards still work.
    #[serde(default)]
    pub openai_chat_model: String,
    #[serde(default)]
    pub openai_vision_model: String,
    #[serde(default = "default_openai_temperature")]
    pub openai_temperature: String,
    #[serde(default = "default_photo_preview_max_edge")]
    pub photo_preview_max_edge: u32,
    #[serde(default = "default_photo_preview_webp_quality")]
    pub photo_preview_webp_quality: u8,
    #[serde(default = "default_photo_preview_video_crf")]
    pub photo_preview_video_crf: u8,
    pub default_language: String,
    pub instance_name: String,
    /// FUSE audit level (off / write / all); optional so older wizards still work.
    #[serde(default)]
    pub audit_level: Option<String>,
    pub oidc_issuer_url: String,
    pub oidc_client_id: String,
    pub oidc_client_secret: String,
    pub oidc_redirect_url: String,
    pub backends: String,
}

pub async fn start_setup_server(branding_dir: PathBuf) -> Option<SetupPayload> {
    let (shutdown_tx, mut shutdown_rx) = tokio::sync::mpsc::channel(1);
    let (payload_tx, payload_rx) = tokio::sync::oneshot::channel();
    let branding_assets = Arc::new(crate::api::branding::BrandingAssets::new(branding_dir));

    let state = Arc::new(SetupState {
        payload_tx: Arc::new(tokio::sync::Mutex::new(Some(payload_tx))),
        shutdown_tx,
        branding_assets,
    });

    let app = Router::new()
        .route("/api/setup", post(handle_setup))
        .route("/api/setup/favicon", post(handle_favicon_upload))
        .route(
            "/api/setup/status",
            get(|| async { Json(serde_json::json!({"status": "setup_required"})) }),
        )
        .route("/api/setup/defaults", get(get_setup_defaults))
        .merge(public_branding_router().with_state(state.clone()))
        .merge(crate::bootstrap::google_oauth::setup_router())
        .route(
            "/api/fs/config",
            get(|| async {
                (
                    StatusCode::NOT_FOUND,
                    Json(serde_json::json!({"error": "setup_required"})),
                )
            }),
        )
        .route(
            "/api/v1/public/config/shell",
            get(|| async {
                (
                    StatusCode::NOT_FOUND,
                    Json(serde_json::json!({"error": "setup_required"})),
                )
            }),
        )
        .fallback(|| async {
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({"error": "setup_in_progress"})),
            )
        })
        .with_state(state);

    let port: u16 = std::env::var("FS_API_PORT")
        .unwrap_or_else(|_| "3000".to_string())
        .parse()
        .unwrap_or(3000);
    let bind_host = std::env::var("FS_API_BIND_HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    let addr: SocketAddr = format!("{}:{}", bind_host, port)
        .parse()
        .unwrap_or_else(|_| SocketAddr::from(([127, 0, 0, 1], port)));

    tracing::info!(url = %format!("http://{addr}"), "starting the first-time setup wizard");

    let listener = tokio::net::TcpListener::bind(addr).await.unwrap();

    let server = axum::serve(listener, app).with_graceful_shutdown(async move {
        shutdown_rx.recv().await;
        tracing::info!("setup complete; shutting down the setup server to start the main system");
    });

    let _ = server.await;

    payload_rx.await.ok()
}

async fn handle_setup(
    State(state): State<Arc<SetupState>>,
    axum::extract::Json(payload): axum::extract::Json<SetupPayload>,
) -> impl IntoResponse {
    let mut tx_lock = state.payload_tx.lock().await;
    if let Some(tx) = tx_lock.take() {
        let _ = tx.send(payload);
    }

    let _ = state.shutdown_tx.try_send(());

    (StatusCode::OK, "Configuration saved").into_response()
}

fn public_branding_router() -> Router<Arc<SetupState>> {
    Router::new().route("/api/v1/public/branding/:name", get(get_branding_asset))
}

async fn get_branding_asset(
    State(state): State<Arc<SetupState>>,
    AxumPath(name): AxumPath<String>,
) -> impl IntoResponse {
    match crate::api::branding::read_asset_response(&state.branding_assets, &name).await {
        Ok(response) => response,
        Err((status, message)) => (status, message).into_response(),
    }
}

async fn handle_favicon_upload(
    State(state): State<Arc<SetupState>>,
    mut multipart: Multipart,
) -> impl IntoResponse {
    let mut image_bytes: Option<Vec<u8>> = None;
    loop {
        let next_field = match multipart.next_field().await {
            Ok(field) => field,
            Err(e) => {
                return (
                    StatusCode::BAD_REQUEST,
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
                        StatusCode::BAD_REQUEST,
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
        return (StatusCode::BAD_REQUEST, "No file field found").into_response();
    };

    match state.branding_assets.update_from_source(bytes).await {
        Ok(result) => axum::response::Json(serde_json::json!({
            "updated_at_ms": result.updated_at_ms
        }))
        .into_response(),
        Err(message) => (StatusCode::BAD_REQUEST, message).into_response(),
    }
}

#[derive(Serialize)]
struct SetupDefaultsResponse {
    mount_point: String,
    auth_enabled: bool,
    allow_sharing: bool,
    allow_publishing: bool,
    photo_explorer_enabled: bool,
    photo_face_detection_enabled: bool,
    photo_derivative_generation_enabled: bool,
    photo_heic_high_quality_enabled: bool,
    photo_similarity_detection_enabled: bool,
    photo_semantic_search_enabled: bool,
    photo_video_analysis_enabled: bool,
    media_conversion_enabled: bool,
    image_upscale_enabled: bool,
    ai_chat_full_access_enabled: bool,
    code_sandbox_enabled: bool,
    api_port: u16,
    ai_processing_enabled: bool,
    image_ai_processing_enabled: bool,
    yomitoku_ocr_enabled: bool,
    whisper_transcription_enabled: bool,
    ai_chat_provider: String,
    ai_caption_provider: String,
    ai_embedding_provider: String,
    ai_embedding_model: String,
    ai_embedding_device: String,
    ai_index_device_policy: String,
    ai_index_require_idle: bool,
    ai_index_idle_grace_seconds: u64,
    ai_index_max_image_pixels: u64,
    ai_index_video_frame_interval_seconds: u64,
    ollama_chat_model: String,
    ollama_vision_model: String,
    openai_chat_model: String,
    openai_vision_model: String,
    openai_temperature: String,
    photo_preview_max_edge: u32,
    photo_preview_webp_quality: u8,
    photo_preview_video_crf: u8,
    default_language: String,
    instance_name: String,
    audit_level: String,
    oidc_issuer_url: String,
    oidc_client_id: String,
    /// Always empty. This endpoint answers before any authentication exists,
    /// so it says only whether a secret is configured; a blank field in the
    /// submitted form keeps the configured one (main.rs).
    oidc_client_secret: String,
    oidc_client_secret_configured: bool,
    oidc_redirect_url: String,
    /// Backends with their Google client secret and refresh token removed,
    /// for the same reason.
    backends: String,
}

async fn get_setup_defaults() -> impl IntoResponse {
    let cfg = crate::common::config::Config::load_from_env().unwrap_or_default();

    let has_oidc_env_config = cfg
        .oidc_issuer_url
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty())
        || cfg
            .oidc_client_id
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
        || cfg
            .oidc_client_secret
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty())
        || cfg
            .oidc_redirect_url
            .as_deref()
            .is_some_and(|value| !value.trim().is_empty());

    let backends: Vec<_> = cfg
        .backends
        .clone()
        .unwrap_or_default()
        .into_iter()
        .map(|mut backend| {
            backend.google_client_secret = None;
            backend.google_refresh_token = None;
            backend
        })
        .collect();
    let backends = serde_json::to_string(&backends).unwrap_or_else(|_| "[]".to_string());
    let oidc_client_secret_configured = cfg
        .oidc_client_secret
        .as_deref()
        .is_some_and(|value| !value.trim().is_empty());

    // Anything the environment leaves unset comes from the one place that
    // defines it, not from a second hand-copied list (remaining.md 8).
    let defaults = AppConfig::default();
    Json(SetupDefaultsResponse {
        mount_point: cfg.mount_point,
        auth_enabled: cfg.auth_enabled.unwrap_or(has_oidc_env_config),
        allow_sharing: cfg.allow_sharing.unwrap_or(defaults.allow_sharing),
        allow_publishing: cfg.allow_publishing.unwrap_or(defaults.allow_publishing),
        photo_explorer_enabled: cfg
            .photo_explorer_enabled
            .unwrap_or(defaults.photo_explorer_enabled),
        photo_face_detection_enabled: cfg
            .photo_face_detection_enabled
            .unwrap_or(defaults.photo_face_detection_enabled),
        photo_derivative_generation_enabled: cfg
            .photo_derivative_generation_enabled
            .unwrap_or(defaults.photo_derivative_generation_enabled),
        photo_heic_high_quality_enabled: cfg
            .photo_heic_high_quality_enabled
            .unwrap_or(defaults.photo_heic_high_quality_enabled),
        photo_similarity_detection_enabled: cfg
            .photo_similarity_detection_enabled
            .unwrap_or(defaults.photo_similarity_detection_enabled),
        photo_semantic_search_enabled: cfg
            .photo_semantic_search_enabled
            .unwrap_or(defaults.photo_semantic_search_enabled),
        photo_video_analysis_enabled: cfg
            .photo_video_analysis_enabled
            .unwrap_or(defaults.photo_video_analysis_enabled),
        media_conversion_enabled: cfg
            .media_conversion_enabled
            .unwrap_or(defaults.media_conversion_enabled),
        image_upscale_enabled: cfg
            .image_upscale_enabled
            .unwrap_or(defaults.image_upscale_enabled),
        ai_chat_full_access_enabled: cfg
            .ai_chat_full_access_enabled
            .unwrap_or(defaults.ai_chat_full_access_enabled),
        code_sandbox_enabled: cfg
            .code_sandbox_enabled
            .unwrap_or(defaults.code_sandbox_enabled),
        api_port: cfg.api_port.unwrap_or(3000),
        ai_processing_enabled: cfg
            .ai_processing_enabled
            .unwrap_or(defaults.ai_processing_enabled),
        image_ai_processing_enabled: cfg
            .image_ai_processing_enabled
            .unwrap_or(defaults.image_ai_processing_enabled),
        yomitoku_ocr_enabled: cfg
            .yomitoku_ocr_enabled
            .unwrap_or(defaults.yomitoku_ocr_enabled),
        whisper_transcription_enabled: cfg
            .whisper_transcription_enabled
            .unwrap_or(defaults.whisper_transcription_enabled),
        ai_chat_provider: cfg.ai_chat_provider.unwrap_or(defaults.ai_chat_provider),
        ai_caption_provider: cfg
            .ai_caption_provider
            .unwrap_or(defaults.ai_caption_provider),
        ai_embedding_provider: cfg
            .ai_embedding_provider
            .unwrap_or(defaults.ai_embedding_provider),
        ai_embedding_model: cfg
            .ai_embedding_model
            .unwrap_or(defaults.ai_embedding_model),
        ai_embedding_device: cfg
            .ai_embedding_device
            .unwrap_or(defaults.ai_embedding_device),
        ai_index_device_policy: cfg
            .ai_index_device_policy
            .unwrap_or(defaults.ai_index_device_policy),
        ai_index_require_idle: cfg
            .ai_index_require_idle
            .unwrap_or(defaults.ai_index_require_idle),
        ai_index_idle_grace_seconds: cfg
            .ai_index_idle_grace_seconds
            .unwrap_or(defaults.ai_index_idle_grace_seconds),
        ai_index_max_image_pixels: cfg
            .ai_index_max_image_pixels
            .unwrap_or(defaults.ai_index_max_image_pixels),
        ai_index_video_frame_interval_seconds: cfg
            .ai_index_video_frame_interval_seconds
            .filter(|value| *value > 0)
            .unwrap_or(defaults.ai_index_video_frame_interval_seconds),
        ollama_chat_model: cfg.ollama_chat_model.unwrap_or(defaults.ollama_chat_model),
        ollama_vision_model: cfg
            .ollama_vision_model
            .unwrap_or(defaults.ollama_vision_model),
        openai_chat_model: cfg.openai_chat_model.unwrap_or(defaults.openai_chat_model),
        openai_vision_model: cfg
            .openai_vision_model
            .unwrap_or(defaults.openai_vision_model),
        openai_temperature: cfg
            .openai_temperature
            .unwrap_or(defaults.openai_temperature),
        photo_preview_max_edge: cfg
            .photo_preview_max_edge
            .unwrap_or(defaults.photo_preview_max_edge),
        photo_preview_webp_quality: cfg
            .photo_preview_webp_quality
            .unwrap_or(defaults.photo_preview_webp_quality),
        photo_preview_video_crf: cfg
            .photo_preview_video_crf
            .unwrap_or(defaults.photo_preview_video_crf),
        default_language: cfg.default_language.unwrap_or(defaults.default_language),
        instance_name: cfg.instance_name.unwrap_or(defaults.instance_name),
        audit_level: cfg
            .audit_level
            .as_deref()
            .map(crate::common::audit::AuditLevel::parse)
            .unwrap_or_default()
            .as_str()
            .to_string(),
        oidc_issuer_url: cfg.oidc_issuer_url.unwrap_or_default(),
        oidc_client_id: cfg.oidc_client_id.unwrap_or_default(),
        oidc_client_secret: String::new(),
        oidc_client_secret_configured,
        oidc_redirect_url: cfg.oidc_redirect_url.unwrap_or_default(),
        backends,
    })
}
