use crate::common::config::{
    default_ai_endpoints_json, default_external_services_json, DEFAULT_AI_INDEX_BATCH_SIZE,
    DEFAULT_AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS, DEFAULT_PHOTO_HEIC_HIGH_QUALITY_ENABLED,
    DEFAULT_PHOTO_PREVIEW_MAX_EDGE, DEFAULT_PHOTO_PREVIEW_VIDEO_CRF,
    DEFAULT_PHOTO_PREVIEW_WEBP_QUALITY,
};
use serde::{Deserialize, Serialize};

fn default_openai_temperature() -> String {
    crate::common::config::DEFAULT_OPENAI_TEMPERATURE.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    pub auth_enabled: bool,
    pub allow_sharing: bool,
    pub allow_publishing: bool,
    pub photo_explorer_enabled: bool,
    pub photo_face_detection_enabled: bool,
    pub photo_derivative_generation_enabled: bool,
    pub photo_heic_high_quality_enabled: bool,
    pub photo_similarity_detection_enabled: bool,
    pub photo_semantic_search_enabled: bool,
    pub photo_video_analysis_enabled: bool,
    pub media_conversion_enabled: bool,
    pub image_upscale_enabled: bool,
    pub ai_chat_full_access_enabled: bool,
    /// `run_code`: model-written Python in a throwaway container
    /// (chat-code-execution-2026-09-24.md). Off unless an admin turns it on.
    #[serde(default)]
    pub code_sandbox_enabled: bool,
    pub ai_processing_enabled: bool,
    pub image_ai_processing_enabled: bool,
    pub yomitoku_ocr_enabled: bool,
    pub whisper_transcription_enabled: bool,
    /// FUSE audit level (`off` / `write` / `all`).
    pub audit_level: String,
    pub ai_chat_provider: String,
    pub ai_caption_provider: String,
    pub ai_embedding_provider: String,
    pub ai_embedding_model: String,
    pub ai_embedding_device: String,
    pub ai_index_device_policy: String,
    pub ai_index_require_idle: bool,
    pub ai_index_idle_grace_seconds: u64,
    pub ai_index_max_image_pixels: u64,
    pub ai_index_video_frame_interval_seconds: u64,
    pub ai_index_batch_size: u64,
    pub ai_endpoints: String,
    pub external_services: String,
    pub ollama_chat_model: String,
    pub ollama_vision_model: String,
    /// OpenAI-compatible provider (`ai_chat_provider` / `ai_caption_provider`
    /// = `openai`). Empty vision model = the chat model. Empty temperature =
    /// the field is not sent.
    #[serde(default)]
    pub openai_chat_model: String,
    #[serde(default)]
    pub openai_vision_model: String,
    #[serde(default = "default_openai_temperature")]
    pub openai_temperature: String,
    pub photo_preview_max_edge: u32,
    pub photo_preview_webp_quality: u8,
    pub photo_preview_video_crf: u8,
    pub default_language: String,
    pub instance_name: String,
    pub oidc_issuer_url: Option<String>,
    pub oidc_client_id: Option<String>,
    pub oidc_client_secret: Option<String>,
    pub oidc_redirect_url: Option<String>,
    pub backends: Vec<crate::common::config::BackendConfig>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            auth_enabled: false,
            allow_sharing: true,
            allow_publishing: true,
            photo_explorer_enabled: true,
            photo_face_detection_enabled: true,
            photo_derivative_generation_enabled: true,
            photo_heic_high_quality_enabled: DEFAULT_PHOTO_HEIC_HIGH_QUALITY_ENABLED,
            photo_similarity_detection_enabled: true,
            photo_semantic_search_enabled: true,
            photo_video_analysis_enabled: true,
            media_conversion_enabled: true,
            image_upscale_enabled: true,
            ai_chat_full_access_enabled: true,
            code_sandbox_enabled: false,
            ai_processing_enabled: true,
            image_ai_processing_enabled: true,
            yomitoku_ocr_enabled: true,
            whisper_transcription_enabled: true,
            audit_level: crate::common::audit::AuditLevel::default().as_str().to_string(),
            ai_chat_provider: "ollama".to_string(),
            ai_caption_provider: "ollama".to_string(),
            ai_embedding_provider: "flagembedding".to_string(),
            ai_embedding_model: "BAAI/bge-m3".to_string(),
            ai_embedding_device: "auto".to_string(),
            ai_index_device_policy: "auto".to_string(),
            ai_index_require_idle: true,
            ai_index_idle_grace_seconds: 30,
            ai_index_max_image_pixels: 1572864,
            ai_index_video_frame_interval_seconds: DEFAULT_AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS,
            ai_index_batch_size: DEFAULT_AI_INDEX_BATCH_SIZE,
            ai_endpoints: default_ai_endpoints_json(),
            external_services: default_external_services_json(),
            ollama_chat_model: "gemma4:e4b".to_string(),
            // Empty = the chat model captions too, so the default table is one
            // row. Only a different vision model splits off a second row.
            ollama_vision_model: String::new(),
            openai_chat_model: String::new(),
            openai_vision_model: String::new(),
            openai_temperature: default_openai_temperature(),
            photo_preview_max_edge: DEFAULT_PHOTO_PREVIEW_MAX_EDGE,
            photo_preview_webp_quality: DEFAULT_PHOTO_PREVIEW_WEBP_QUALITY,
            photo_preview_video_crf: DEFAULT_PHOTO_PREVIEW_VIDEO_CRF,
            default_language: "ja".to_string(),
            instance_name: "RAG-System".to_string(),
            oidc_issuer_url: None,
            oidc_client_id: None,
            oidc_client_secret: None,
            oidc_redirect_url: None,
            backends: vec![],
        }
    }
}
