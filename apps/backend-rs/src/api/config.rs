use crate::api::ApiState;
use crate::common::app_config::AppConfig;
use crate::common::config::{BackendConfig, Config};
use axum::{extract::State, response::IntoResponse, routing::get, Json, Router};
use serde::Serialize;
use std::sync::Arc;

fn apply_config_to_app(app: &mut AppConfig, cfg: Config) {
    app.auth_enabled = cfg.auth_enabled.unwrap_or(app.auth_enabled);
    app.allow_sharing = cfg.allow_sharing.unwrap_or(app.allow_sharing);
    app.allow_publishing = cfg.allow_publishing.unwrap_or(app.allow_publishing);
    app.photo_explorer_enabled = cfg
        .photo_explorer_enabled
        .unwrap_or(app.photo_explorer_enabled);
    app.photo_face_detection_enabled = cfg
        .photo_face_detection_enabled
        .unwrap_or(app.photo_face_detection_enabled);
    app.photo_derivative_generation_enabled = cfg
        .photo_derivative_generation_enabled
        .unwrap_or(app.photo_derivative_generation_enabled);
    app.photo_heic_high_quality_enabled = cfg
        .photo_heic_high_quality_enabled
        .unwrap_or(app.photo_heic_high_quality_enabled);
    app.photo_similarity_detection_enabled = cfg
        .photo_similarity_detection_enabled
        .unwrap_or(app.photo_similarity_detection_enabled);
    app.photo_semantic_search_enabled = cfg
        .photo_semantic_search_enabled
        .unwrap_or(app.photo_semantic_search_enabled);
    app.photo_video_analysis_enabled = cfg
        .photo_video_analysis_enabled
        .unwrap_or(app.photo_video_analysis_enabled);
    app.media_conversion_enabled = cfg
        .media_conversion_enabled
        .unwrap_or(app.media_conversion_enabled);
    app.image_upscale_enabled = cfg
        .image_upscale_enabled
        .unwrap_or(app.image_upscale_enabled);
    app.ai_chat_full_access_enabled = cfg
        .ai_chat_full_access_enabled
        .unwrap_or(app.ai_chat_full_access_enabled);
    app.code_sandbox_enabled = cfg
        .code_sandbox_enabled
        .unwrap_or(app.code_sandbox_enabled);
    app.ai_chat_ytdlp_enabled = cfg
        .ai_chat_ytdlp_enabled
        .unwrap_or(app.ai_chat_ytdlp_enabled);
    app.ai_processing_enabled = cfg
        .ai_processing_enabled
        .unwrap_or(app.ai_processing_enabled);
    app.image_ai_processing_enabled = cfg
        .image_ai_processing_enabled
        .unwrap_or(app.image_ai_processing_enabled);
    app.yomitoku_ocr_enabled = cfg.yomitoku_ocr_enabled.unwrap_or(app.yomitoku_ocr_enabled);
    app.whisper_transcription_enabled = cfg
        .whisper_transcription_enabled
        .unwrap_or(app.whisper_transcription_enabled);
    if let Some(value) = cfg.audit_level {
        app.audit_level = crate::common::audit::AuditLevel::parse(&value)
            .as_str()
            .to_string();
    }
    if let Some(value) = cfg.ai_chat_provider {
        app.ai_chat_provider = value;
    }
    if let Some(value) = cfg.ai_caption_provider {
        app.ai_caption_provider = value;
    }
    if let Some(value) = cfg.ai_embedding_provider {
        app.ai_embedding_provider = value;
    }
    if let Some(value) = cfg.ai_embedding_model {
        app.ai_embedding_model = value;
    }
    if let Some(value) = cfg.ai_embedding_device {
        app.ai_embedding_device = value;
    }
    if let Some(value) = cfg.ai_ocr_device {
        app.ai_ocr_device = value;
    }
    app.ai_index_require_idle = cfg
        .ai_index_require_idle
        .unwrap_or(app.ai_index_require_idle);
    app.ai_index_idle_grace_seconds = cfg
        .ai_index_idle_grace_seconds
        .unwrap_or(app.ai_index_idle_grace_seconds);
    app.ai_index_max_image_pixels = cfg
        .ai_index_max_image_pixels
        .unwrap_or(app.ai_index_max_image_pixels);
    app.ai_index_video_frame_interval_seconds = cfg
        .ai_index_video_frame_interval_seconds
        .filter(|value| *value > 0)
        .unwrap_or(app.ai_index_video_frame_interval_seconds);
    app.ai_index_batch_size = cfg
        .ai_index_batch_size
        .filter(|value| *value > 0)
        .unwrap_or(app.ai_index_batch_size);
    if let Some(value) = cfg.ai_endpoints {
        app.ai_endpoints = value;
    }
    if let Some(value) = cfg.external_services {
        app.external_services = value;
    }
    if let Some(value) = cfg.ollama_chat_model {
        app.ollama_chat_model = value;
    }
    if let Some(value) = cfg.ollama_vision_model {
        app.ollama_vision_model = value;
    }
    if let Some(value) = cfg.openai_chat_model {
        app.openai_chat_model = value;
    }
    if let Some(value) = cfg.openai_vision_model {
        app.openai_vision_model = value;
    }
    if let Some(value) = cfg.openai_temperature {
        app.openai_temperature = value;
    }
    app.photo_preview_max_edge = cfg
        .photo_preview_max_edge
        .unwrap_or(app.photo_preview_max_edge);
    app.photo_preview_webp_quality = cfg
        .photo_preview_webp_quality
        .unwrap_or(app.photo_preview_webp_quality);
    app.photo_preview_video_crf = cfg
        .photo_preview_video_crf
        .unwrap_or(app.photo_preview_video_crf);
    if let Some(value) = cfg.default_language {
        app.default_language = value;
    }
    if let Some(value) = cfg.instance_name {
        app.instance_name = value;
    }
    if let Some(value) = cfg.oidc_issuer_url {
        app.oidc_issuer_url = Some(value);
    }
    if let Some(value) = cfg.oidc_client_id {
        app.oidc_client_id = Some(value);
    }
    if let Some(value) = cfg.oidc_client_secret {
        app.oidc_client_secret = Some(value);
    }
    if let Some(value) = cfg.oidc_redirect_url {
        app.oidc_redirect_url = Some(value);
    }
    if let Some(backends) = cfg.backends {
        app.backends = backends;
    }
}

/// Rewrite `ai_endpoints` from the pre-2026-09-20 shape (one model per
/// provider in `ollama_*` / `openai_*`, provider switches) into model rows.
/// Idempotent: a table already carrying models is returned unchanged
/// (llm-model-rows-2026-09-20.md). Every reader of the endpoint table goes
/// through `resolve_app_config`, so the legacy settings are only ever read
/// here.
fn migrate_llm_rows(app: &mut AppConfig) {
    use crate::common::config::{
        migrate_legacy_llm_rows, parse_ai_endpoints, resolve_ai_endpoints, LegacyLlmSettings,
        LlmProvider,
    };
    let legacy = LegacyLlmSettings {
        chat_provider: LlmProvider::parse(Some(&app.ai_chat_provider)),
        caption_provider: LlmProvider::parse(Some(&app.ai_caption_provider)),
        ollama_chat_model: app.ollama_chat_model.clone(),
        ollama_vision_model: app.ollama_vision_model.clone(),
        openai_chat_model: app.openai_chat_model.clone(),
        openai_vision_model: app.openai_vision_model.clone(),
        openai_temperature: app.openai_temperature.clone(),
    };
    let rows = if parse_ai_endpoints(&app.ai_endpoints).is_empty() {
        resolve_ai_endpoints(None)
    } else {
        parse_ai_endpoints(&app.ai_endpoints)
    };
    let migrated = migrate_legacy_llm_rows(rows, &legacy);
    if let Ok(json) = serde_json::to_string(&migrated) {
        app.ai_endpoints = json;
    }
}

fn app_config_from_env() -> AppConfig {
    let mut app = AppConfig::default();
    if let Ok(cfg) = Config::load_from_env() {
        apply_config_to_app(&mut app, cfg);
    }
    migrate_llm_rows(&mut app);
    app
}

pub(crate) fn resolve_app_config(state: &ApiState) -> AppConfig {
    let mut app = app_config_from_env();
    if let Ok(Some(cfg)) = state.config_store.load() {
        apply_config_to_app(&mut app, cfg);
    }
    migrate_llm_rows(&mut app);
    app
}

#[derive(Serialize)]
pub struct PublicShellConfigResponse {
    /// The web UI needs this before it renders any viewer, and share-link
    /// visitors are unauthenticated, so it rides along on the public shell
    /// config rather than the admin-only `/api/fs/config`. It holds host
    /// names only — nothing secret.
    pub external_services: String,
    pub default_language: String,
    pub instance_name: String,
    pub allow_sharing: bool,
    pub allow_publishing: bool,
    pub photo_explorer_enabled: bool,
    pub photo_derivative_generation_enabled: bool,
    pub photo_heic_high_quality_enabled: bool,
    pub ai_processing_enabled: bool,
    pub media_conversion_enabled: bool,
    pub image_upscale_enabled: bool,
    /// The composer may offer "full access" (chat-agent-upgrade-2026-09-20.md).
    pub ai_chat_full_access_enabled: bool,
    pub code_sandbox_enabled: bool,
    pub has_object_backend: bool,
}

/// Full configuration including secrets (`oidc_client_secret`, Google Drive
/// client secret / refresh token, object-store DB connection strings). Admin
/// only: the regular UI reads the redacted `/public/config/shell` instead, and
/// workers call this with the internal token (which maps to uid 0).
pub async fn get_config(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    if !state.is_admin_uid(uid) {
        return (
            axum::http::StatusCode::FORBIDDEN,
            "Admin privileges required",
        )
            .into_response();
    }
    Json(resolve_app_config(&state)).into_response()
}

/// The slice of the config an AI worker actually consumes.
///
/// The worker used to read the full admin `/config` with the shared internal
/// token, which is why an AI node needed admin-equivalent credentials at all.
/// These switches and the OCR device are the only keys
/// its `DEFAULT_REMOTE_CONFIG` merge ever picks up; the rest of its settings
/// come from its own environment. Nothing here is user-specific, so the
/// handler never looks at the caller's uid.
#[derive(Serialize)]
pub struct AiWorkerConfigResponse {
    pub yomitoku_ocr_enabled: bool,
    pub photo_face_detection_enabled: bool,
    pub photo_similarity_detection_enabled: bool,
    /// The photo worker loads the image embedding model when either the
    /// similarity detector or the semantic search needs it, so it has to see
    /// both switches, not just the one that used to own the model.
    pub photo_semantic_search_enabled: bool,
    /// The device YomiToku runs on, under the worker's own key name. The
    /// worker rebuilds its OCR when this changes, so the admin screen's
    /// choice applies from the next OCR (doc-code-mismatches-2026-10-06.md).
    #[serde(rename = "AI_OCR_DEVICE")]
    pub ai_ocr_device: String,
}

/// GET /api/v1/internal/ai/worker-config — AI feature switches for workers.
pub async fn get_ai_worker_config(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<ApiState>>,
) -> impl IntoResponse {
    if let Err(response) = crate::api::util::ensure_internal_or_ai_request(&headers, &state) {
        return response;
    }
    let app = resolve_app_config(&state);
    Json(AiWorkerConfigResponse {
        yomitoku_ocr_enabled: app.yomitoku_ocr_enabled,
        photo_face_detection_enabled: app.photo_face_detection_enabled,
        photo_similarity_detection_enabled: app.photo_similarity_detection_enabled,
        photo_semantic_search_enabled: app.photo_semantic_search_enabled,
        ai_ocr_device: app.ai_ocr_device,
    })
    .into_response()
}

#[derive(Serialize)]
pub struct PublicLanguageResponse {
    pub default_language: String,
    pub instance_name: String,
}

pub async fn get_public_language(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    let app = resolve_app_config(&state);

    Json(PublicLanguageResponse {
        default_language: app.default_language,
        instance_name: app.instance_name,
    })
}

/// The external services setting as the browser gets it. The reverse
/// geocoder's URL is for the backend alone (security-review-2026-10-06.md
/// SR-85), and an address on the LAN has no business reaching a share's
/// anonymous visitor. Anything else goes as stored.
fn browser_external_services(raw: &str) -> String {
    match serde_json::from_str::<serde_json::Value>(raw) {
        Ok(serde_json::Value::Object(mut settings)) => {
            settings.remove("geocodingUrl");
            serde_json::Value::Object(settings).to_string()
        }
        _ => raw.to_string(),
    }
}

pub async fn get_public_shell_config(State(state): State<Arc<ApiState>>) -> impl IntoResponse {
    let app = resolve_app_config(&state);
    let has_object_backend = app
        .backends
        .iter()
        .any(|backend| backend.backend_type == "object");

    Json(PublicShellConfigResponse {
        external_services: browser_external_services(&app.external_services),
        default_language: app.default_language,
        instance_name: app.instance_name,
        allow_sharing: app.allow_sharing,
        allow_publishing: app.allow_publishing,
        photo_explorer_enabled: app.photo_explorer_enabled,
        photo_derivative_generation_enabled: app.photo_derivative_generation_enabled,
        photo_heic_high_quality_enabled: app.photo_heic_high_quality_enabled,
        ai_processing_enabled: app.ai_processing_enabled,
        media_conversion_enabled: app.media_conversion_enabled,
        image_upscale_enabled: app.image_upscale_enabled,
        ai_chat_full_access_enabled: app.ai_chat_full_access_enabled,
        code_sandbox_enabled: app.code_sandbox_enabled,
        has_object_backend,
    })
}

pub fn public_router() -> Router<Arc<ApiState>> {
    Router::new()
        .route("/api/v1/public/config/language", get(get_public_language))
        .route("/api/v1/public/config/shell", get(get_public_shell_config))
}

#[derive(serde::Deserialize)]
pub struct PatchConfig {
    pub auth_enabled: Option<bool>,
    pub allow_sharing: Option<bool>,
    pub allow_publishing: Option<bool>,
    pub photo_explorer_enabled: Option<bool>,
    pub photo_face_detection_enabled: Option<bool>,
    pub photo_derivative_generation_enabled: Option<bool>,
    pub photo_heic_high_quality_enabled: Option<bool>,
    pub photo_similarity_detection_enabled: Option<bool>,
    pub photo_semantic_search_enabled: Option<bool>,
    pub photo_video_analysis_enabled: Option<bool>,
    pub media_conversion_enabled: Option<bool>,
    pub image_upscale_enabled: Option<bool>,
    pub ai_chat_full_access_enabled: Option<bool>,
    pub code_sandbox_enabled: Option<bool>,
    pub ai_chat_ytdlp_enabled: Option<bool>,
    pub ai_processing_enabled: Option<bool>,
    pub image_ai_processing_enabled: Option<bool>,
    pub yomitoku_ocr_enabled: Option<bool>,
    pub whisper_transcription_enabled: Option<bool>,
    pub audit_level: Option<String>,
    pub ai_chat_provider: Option<String>,
    pub ai_caption_provider: Option<String>,
    pub ai_embedding_provider: Option<String>,
    pub ai_embedding_model: Option<String>,
    pub ai_embedding_device: Option<String>,
    pub ai_ocr_device: Option<String>,
    pub ai_index_require_idle: Option<bool>,
    pub ai_index_idle_grace_seconds: Option<u64>,
    pub ai_index_max_image_pixels: Option<u64>,
    pub ai_index_video_frame_interval_seconds: Option<u64>,
    pub ai_index_batch_size: Option<u64>,
    pub ai_endpoints: Option<String>,
    pub external_services: Option<String>,
    pub ollama_chat_model: Option<String>,
    pub ollama_vision_model: Option<String>,
    pub openai_chat_model: Option<String>,
    pub openai_vision_model: Option<String>,
    pub openai_temperature: Option<String>,
    pub photo_preview_max_edge: Option<u32>,
    pub photo_preview_webp_quality: Option<u8>,
    pub photo_preview_video_crf: Option<u8>,
    pub backends: Option<Vec<crate::common::config::BackendConfig>>,
    pub default_language: Option<String>,
    pub instance_name: Option<String>,
    pub oidc_issuer_url: Option<String>,
    pub oidc_client_id: Option<String>,
    pub oidc_client_secret: Option<String>,
    pub oidc_redirect_url: Option<String>,
}
use crate::api::util::extract_uid;

/// Whether a PATCH actually changes one of the preview settings. A field the
/// body leaves out means "unchanged", the same rule every other field follows
/// in `update_config` (`if let Some(val) = payload.x`). Comparing the bare
/// `Option`s made an absent field (`None`) differ from the stored `Some(1280)`,
/// so every partial PATCH dropped the whole preview cache
/// (photo-preview-cache-loss-2026-09-20.md).
fn preview_settings_changed(cfg: &Config, payload: &PatchConfig) -> bool {
    fn changed<T: PartialEq + Copy>(stored: Option<T>, patch: Option<T>) -> bool {
        patch.is_some() && stored != patch
    }
    changed(cfg.photo_preview_max_edge, payload.photo_preview_max_edge)
        || changed(
            cfg.photo_preview_webp_quality,
            payload.photo_preview_webp_quality,
        )
        // On the CRF scale both sides are read on: the form now offers 0..=63,
        // so a stored 80 from the old 0..=100 field comes back as 63 — the
        // same encode, which must not throw away every preview.
        || changed(
            cfg.photo_preview_video_crf
                .map(crate::common::config::clamp_photo_preview_video_crf),
            payload
                .photo_preview_video_crf
                .map(crate::common::config::clamp_photo_preview_video_crf),
        )
}

fn root_mount_count(backends: &[BackendConfig]) -> usize {
    backends
        .iter()
        .filter(|b| b.name.trim().trim_matches('/').is_empty())
        .count()
}

pub async fn update_config(
    headers: axum::http::HeaderMap,
    State(state): State<Arc<ApiState>>,
    Json(payload): Json<PatchConfig>,
) -> impl IntoResponse {
    let uid = extract_uid(&headers);
    if !state.is_admin_uid(uid) {
        return (
            axum::http::StatusCode::FORBIDDEN,
            "Admin privileges required",
        )
            .into_response();
    }

    let mut cfg = match state.config_store.load() {
        Ok(Some(c)) => c,
        Ok(None) => crate::common::config::Config::load_from_env()
            .unwrap_or_else(|_| crate::common::config::Config::default()),
        Err(e) => {
            return (
                axum::http::StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to load config: {}", e),
            )
                .into_response()
        }
    };
    let photo_index_settings_before =
        crate::workers::photo_reconcile::PhotoIndexSettings::of(Some(&cfg));
    let preview_settings_changed = preview_settings_changed(&cfg, &payload);
    let heic_high_quality_changed = payload.photo_heic_high_quality_enabled.is_some()
        && cfg.photo_heic_high_quality_enabled != payload.photo_heic_high_quality_enabled;

    // The screen does not turn authentication off where the setup would not
    // have started it that way (SD-49).
    if crate::common::no_auth::switch_off_refused(
        cfg.auth_enabled.unwrap_or(false),
        payload.auth_enabled,
        crate::common::no_auth::switching_off_is_allowed(),
    ) {
        return (
            axum::http::StatusCode::FORBIDDEN,
            "Authentication cannot be turned off here: this deployment is served on an address other than the loopback, and the setup was not told to allow no authentication there (ALLOW_NO_AUTH_REMOTE)",
        )
            .into_response();
    }
    if let Some(val) = payload.auth_enabled {
        cfg.auth_enabled = Some(val);
    }
    if let Some(val) = payload.allow_sharing {
        cfg.allow_sharing = Some(val);
    }
    if let Some(val) = payload.allow_publishing {
        cfg.allow_publishing = Some(val);
    }
    if let Some(val) = payload.photo_explorer_enabled {
        cfg.photo_explorer_enabled = Some(val);
    }
    if let Some(val) = payload.photo_face_detection_enabled {
        cfg.photo_face_detection_enabled = Some(val);
    }
    if let Some(val) = payload.photo_derivative_generation_enabled {
        cfg.photo_derivative_generation_enabled = Some(val);
    }
    if let Some(val) = payload.photo_heic_high_quality_enabled {
        cfg.photo_heic_high_quality_enabled = Some(val);
    }
    if let Some(val) = payload.photo_semantic_search_enabled {
        cfg.photo_semantic_search_enabled = Some(val);
    }
    if let Some(val) = payload.photo_similarity_detection_enabled {
        cfg.photo_similarity_detection_enabled = Some(val);
    }
    if let Some(val) = payload.photo_video_analysis_enabled {
        cfg.photo_video_analysis_enabled = Some(val);
    }
    if let Some(val) = payload.media_conversion_enabled {
        cfg.media_conversion_enabled = Some(val);
    }
    if let Some(val) = payload.image_upscale_enabled {
        cfg.image_upscale_enabled = Some(val);
    }
    if let Some(val) = payload.ai_chat_full_access_enabled {
        cfg.ai_chat_full_access_enabled = Some(val);
    }
    if let Some(val) = payload.code_sandbox_enabled {
        cfg.code_sandbox_enabled = Some(val);
    }
    if let Some(val) = payload.ai_chat_ytdlp_enabled {
        cfg.ai_chat_ytdlp_enabled = Some(val);
    }
    if let Some(val) = payload.ai_processing_enabled {
        cfg.ai_processing_enabled = Some(val);
    }
    if let Some(val) = payload.image_ai_processing_enabled {
        cfg.image_ai_processing_enabled = Some(val);
    }
    if let Some(val) = payload.yomitoku_ocr_enabled {
        cfg.yomitoku_ocr_enabled = Some(val);
    }
    if let Some(val) = payload.whisper_transcription_enabled {
        cfg.whisper_transcription_enabled = Some(val);
    }
    if let Some(val) = payload.audit_level {
        // Normalize so the stored value is always one of off / write / all.
        cfg.audit_level = Some(
            crate::common::audit::AuditLevel::parse(&val)
                .as_str()
                .to_string(),
        );
    }
    if let Some(val) = payload.ai_chat_provider {
        cfg.ai_chat_provider = Some(val);
    }
    if let Some(val) = payload.ai_caption_provider {
        cfg.ai_caption_provider = Some(val);
    }
    if let Some(val) = payload.ai_embedding_provider {
        cfg.ai_embedding_provider = Some(val);
    }
    if let Some(val) = payload.ai_embedding_model {
        cfg.ai_embedding_model = Some(val);
    }
    if let Some(val) = payload.ai_embedding_device {
        cfg.ai_embedding_device = Some(val);
    }
    if let Some(val) = payload.ai_ocr_device {
        cfg.ai_ocr_device = Some(val);
    }
    if let Some(val) = payload.ai_index_require_idle {
        cfg.ai_index_require_idle = Some(val);
    }
    if let Some(val) = payload.ai_index_idle_grace_seconds {
        cfg.ai_index_idle_grace_seconds = Some(val);
    }
    if let Some(val) = payload.ai_index_max_image_pixels {
        cfg.ai_index_max_image_pixels = Some(val);
    }
    if let Some(val) = payload.ai_index_video_frame_interval_seconds {
        if val == 0 {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                "Video frame interval seconds must be at least 1".to_string(),
            )
                .into_response();
        }
        cfg.ai_index_video_frame_interval_seconds = Some(val);
    }
    if let Some(val) = payload.ai_index_batch_size {
        if val == 0 {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                "Index batch size must be at least 1".to_string(),
            )
                .into_response();
        }
        cfg.ai_index_batch_size = Some(val);
    }
    if let Some(val) = payload.ai_endpoints {
        let trimmed = val.trim().to_string();
        let parsed = crate::common::config::parse_ai_endpoints(&trimmed);
        if parsed.is_empty() {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                "AI endpoints must contain at least one valid {service, url, group} entry"
                    .to_string(),
            )
                .into_response();
        }
        cfg.ai_endpoints = serde_json::to_string(&parsed).ok();
    }
    if let Some(val) = payload.external_services {
        let trimmed = val.trim();
        if trimmed.is_empty() {
            cfg.external_services = Some(crate::common::config::default_external_services_json());
        } else {
            // Store it re-serialized so a malformed blob is rejected here
            // rather than reaching every viewer as a silent default.
            match serde_json::from_str::<serde_json::Value>(trimmed) {
                Ok(value) if value.is_object() => {
                    cfg.external_services = serde_json::to_string(&value).ok();
                }
                _ => {
                    return (
                        axum::http::StatusCode::BAD_REQUEST,
                        "External services must be a JSON object".to_string(),
                    )
                        .into_response();
                }
            }
        }
    }
    if let Some(val) = payload.ollama_chat_model {
        cfg.ollama_chat_model = Some(val);
    }
    if let Some(val) = payload.ollama_vision_model {
        cfg.ollama_vision_model = Some(val);
    }
    if let Some(val) = payload.openai_chat_model {
        cfg.openai_chat_model = Some(val.trim().to_string());
    }
    if let Some(val) = payload.openai_vision_model {
        cfg.openai_vision_model = Some(val.trim().to_string());
    }
    if let Some(val) = payload.openai_temperature {
        let trimmed = val.trim().to_string();
        if !trimmed.is_empty() && trimmed.parse::<f64>().is_err() {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                "OpenAI temperature must be a number or empty".to_string(),
            )
                .into_response();
        }
        cfg.openai_temperature = Some(trimmed);
    }
    if let Some(val) = payload.photo_preview_max_edge {
        cfg.photo_preview_max_edge = Some(val);
    }
    if let Some(val) = payload.photo_preview_webp_quality {
        cfg.photo_preview_webp_quality = Some(val);
    }
    if let Some(val) = payload.photo_preview_video_crf {
        cfg.photo_preview_video_crf = Some(crate::common::config::clamp_photo_preview_video_crf(val));
    }
    if let Some(val) = payload.default_language {
        cfg.default_language = Some(val);
    }
    if let Some(val) = payload.instance_name {
        cfg.instance_name = Some(val);
    }
    if let Some(val) = payload.oidc_issuer_url {
        cfg.oidc_issuer_url = clean_patch_string(val);
    }
    if let Some(val) = payload.oidc_client_id {
        cfg.oidc_client_id = clean_patch_string(val);
    }
    if let Some(val) = payload.oidc_client_secret {
        cfg.oidc_client_secret = clean_patch_string(val);
    }
    if let Some(val) = payload.oidc_redirect_url {
        cfg.oidc_redirect_url = clean_patch_string(val);
    }
    if let Some(backends) = payload.backends {
        if root_mount_count(&backends) > 1 {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                "Only one backend can be mounted at /".to_string(),
            )
                .into_response();
        }
        cfg.backends = Some(backends);
    }

    if let Err(e) = state.config_store.save(&cfg) {
        return (
            axum::http::StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to save config: {}", e),
        )
            .into_response();
    }

    // A switch turned on asks for what the photos indexed before lack (faces,
    // vectors); the catch-up pass finds them with the check the startup scan
    // uses. Off needs nothing done: the index reads the switches per task.
    if crate::workers::photo_reconcile::PhotoIndexSettings::of(Some(&cfg))
        != photo_index_settings_before
    {
        crate::workers::photo_event_worker::request_photo_catch_up();
    }

    // The storage the admin set is out of the converters' sight from now on,
    // not from the next restart (SD-15, SD-54).
    crate::common::converter_sandbox::hide_from_converters(&crate::common::config::Config {
        mount_point: state.mount_point.clone(),
        ..cfg.clone()
    });
    // And from the AI units, which read their drop-in when they start: it is
    // written again and the ones it changed restart (SD-54).
    crate::common::ai_unit_storage::hide_storage_from_ai_units(&crate::common::config::Config {
        mount_point: state.mount_point.clone(),
        ..cfg.clone()
    });

    // Same reason as the audit level: the FUSE layer consults this without a
    // remount, so toggling auth here must move the no-auth admin grant with it
    // instead of waiting for the next request through `auth_middleware`
    // (common::no_auth).
    crate::common::no_auth::set_auth_disabled(!cfg.auth_enabled.unwrap_or(false));
    // The streams and sockets opened without a sign-in look at once, so
    // turning authentication on does not wait for their periodic look
    // (security-review-2026-10-12.md SE-30).
    crate::api::auth::announce_sessions_ended();

    // The FUSE layer reads the shared handle, so the new level applies
    // immediately without a remount.
    if let Some(level) = cfg.audit_level.as_deref() {
        state
            .audit_level
            .set(crate::common::audit::AuditLevel::parse(level));
    }

    // A real change drops the derivative cache. That is one operation with
    // the status reset and the reconcile kick, never the file deletion alone:
    // the files went away while every asset stayed `ready`
    // (photo-preview-cache-loss-2026-09-20.md).
    if preview_settings_changed || heic_high_quality_changed {
        crate::api::photos::invalidate_photo_derivatives(
            &state,
            preview_settings_changed,
            heic_high_quality_changed,
            "config_update",
        )
        .await;
    }

    // Re-run startup benchmarks so dashboard metrics reflect the new config.
    crate::ai_chat::spawn_startup_benchmarks(state.clone());

    // Log Audit
    let _ = state.metadata.log_audit(crate::common::audit::AuditEntry {
        id: None,
        timestamp: std::time::SystemTime::now(),
        uid,
        gid: crate::api::upload::resolve_user_default_gid(uid),
        action: "Config Update".to_string(),
        path: "System Configuration".to_string(),
        status: 0,
        detail: Some("Updated one or more system configuration entries".to_string()),
    });

    (axum::http::StatusCode::OK, "Config updated").into_response()
}

fn clean_patch_string(value: String) -> Option<String> {
    let value = value.trim().to_string();
    if value.is_empty() {
        None
    } else {
        Some(value)
    }
}

#[cfg(test)]
mod tests {
    use super::{preview_settings_changed, PatchConfig};
    use crate::common::config::Config;

    /// SR-85: the public shell config carries the viewers' hosts, not the
    /// backend's geocoder.
    #[test]
    fn the_browser_is_not_told_where_the_geocoder_is() {
        let shown = super::browser_external_services(
            r#"{"enabled":true,"geocodingUrl":"http://10.0.0.5/reverse","mapTileUrl":"https://t/{z}"}"#,
        );
        let shown: serde_json::Value = serde_json::from_str(&shown).unwrap();
        assert!(shown.get("geocodingUrl").is_none(), "{shown}");
        assert_eq!(shown["mapTileUrl"], "https://t/{z}");
        assert_eq!(shown["enabled"], true);
        assert_eq!(super::browser_external_services("not json"), "not json");
    }

    fn stored() -> Config {
        Config {
            photo_preview_max_edge: Some(1280),
            photo_preview_webp_quality: Some(80),
            photo_preview_video_crf: Some(80),
            ..Config::default()
        }
    }

    fn patch(json: &str) -> PatchConfig {
        serde_json::from_str(json).expect("PatchConfig json")
    }

    #[test]
    fn absent_preview_fields_are_not_a_change() {
        // The partial PATCH that wiped the cache 23 times in one day.
        assert!(!preview_settings_changed(
            &stored(),
            &patch(r#"{"default_language":"ja"}"#)
        ));
        assert!(!preview_settings_changed(&stored(), &patch("{}")));
    }

    #[test]
    fn equal_preview_fields_are_not_a_change() {
        // What the settings form sends: every field, echoed back unchanged.
        assert!(!preview_settings_changed(
            &stored(),
            &patch(
                r#"{"photo_preview_max_edge":1280,"photo_preview_webp_quality":80,"photo_preview_video_crf":80}"#
            )
        ));
        // A stored 80 from the old 0..=100 field, saved back as the 63 the
        // form now shows: the encode is the same.
        assert!(!preview_settings_changed(
            &stored(),
            &patch(r#"{"photo_preview_video_crf":63}"#)
        ));
        assert!(preview_settings_changed(
            &stored(),
            &patch(r#"{"photo_preview_video_crf":40}"#)
        ));
    }

    #[test]
    fn a_different_preview_field_is_a_change() {
        assert!(preview_settings_changed(
            &stored(),
            &patch(r#"{"photo_preview_max_edge":1600}"#)
        ));
        assert!(preview_settings_changed(
            &stored(),
            &patch(r#"{"photo_preview_webp_quality":81}"#)
        ));
        assert!(preview_settings_changed(
            &stored(),
            &patch(r#"{"photo_preview_video_crf":40}"#)
        ));
    }

    #[test]
    fn first_explicit_value_over_an_unset_store_is_a_change() {
        let unset = Config::default();
        assert!(preview_settings_changed(
            &unset,
            &patch(r#"{"photo_preview_max_edge":1280}"#)
        ));
        assert!(!preview_settings_changed(&unset, &patch("{}")));
    }

    /// The worker reads these settings by the names its `DEFAULT_REMOTE_CONFIG`
    /// uses (its values when the backend cannot be reached). A key sent
    /// under another name is never read, and nothing says so, so every key
    /// sent here must be one of those names.
    #[test]
    fn the_worker_knows_every_key_the_worker_config_sends() {
        let sent = serde_json::to_value(super::AiWorkerConfigResponse {
            yomitoku_ocr_enabled: true,
            photo_face_detection_enabled: true,
            photo_similarity_detection_enabled: true,
            photo_semantic_search_enabled: true,
            ai_ocr_device: "auto".to_string(),
        })
        .unwrap();
        let worker = std::fs::read_to_string(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../ai-worker/ai_worker_common.py"),
        )
        .unwrap();
        let start = worker.find("DEFAULT_REMOTE_CONFIG = {").expect("the dict");
        let dict = &worker[start..start + worker[start..].find("\n}").expect("its end")];
        for key in sent.as_object().unwrap().keys() {
            assert!(dict.contains(&format!("\"{key}\":")), "the worker does not read {key}");
        }
    }
}
