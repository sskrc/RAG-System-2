use serde::{Deserialize, Serialize};

pub const DEFAULT_PHOTO_PREVIEW_MAX_EDGE: u32 = 1280;
pub const DEFAULT_PHOTO_PREVIEW_WEBP_QUALITY: u8 = 80;
pub const DEFAULT_PHOTO_PREVIEW_VIDEO_CRF: u8 = 80;
pub const DEFAULT_PHOTO_HEIC_HIGH_QUALITY_ENABLED: bool = true;
pub const DEFAULT_AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS: u64 = 60;
pub const DEFAULT_AI_INDEX_BATCH_SIZE: u64 = 128;
/// 0 = auto: one slot per detected GPU.
pub const DEFAULT_AI_GPU_CONCURRENCY: u64 = 0;
/// Default resource group for AI endpoints. Groups are admin-defined labels
/// (gpu1, remote1, ...); endpoints sharing a group never run concurrently.
pub const DEFAULT_AI_ENDPOINT_GROUP: &str = "gpu1";
/// Group an `openai` row gets when the operator leaves it blank. A cloud API
/// occupies no local GPU, so it must not share `gpu1` with the local models:
/// sharing would make every chat turn evict the batch models for nothing. A
/// local llama-server that does sit on the GPU is put in `gpu1` explicitly.
pub const DEFAULT_OPENAI_ENDPOINT_GROUP: &str = "cloud";
/// `openai` is any OpenAI-compatible `/chat/completions` server: llama-server,
/// OpenAI itself, and the compatibility layers of Gemini and Anthropic
/// (openai-compatible-chat-provider-2026-09-19.md).
pub const AI_ENDPOINT_SERVICES: &[&str] =
    &["ollama", "openai", "whisper", "yomitoku", "face", "clip"];
/// `temperature` sent to an OpenAI-compatible server unless the operator
/// blanks the setting (some reasoning models reject the field).
pub const DEFAULT_OPENAI_TEMPERATURE: &str = "0.2";

/// Which API family serves the chat / caption LLM calls.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LlmProvider {
    /// Ollama's native API: `/api/chat`, `/api/show`, `/api/pull`, `/api/ps`.
    Ollama,
    /// OpenAI-compatible `/chat/completions` (see `AI_ENDPOINT_SERVICES`).
    OpenAi,
}

impl LlmProvider {
    /// `ai_chat_provider` / `ai_caption_provider` value. Anything that is not
    /// an OpenAI spelling is Ollama, so the historical stored value keeps
    /// meaning what it always did.
    pub fn parse(value: Option<&str>) -> Self {
        match value
            .map(|value| value.trim().to_ascii_lowercase())
            .as_deref()
        {
            Some("openai" | "openai-compatible" | "openai_compatible" | "llama-server") => {
                Self::OpenAi
            }
            _ => Self::Ollama,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ollama => "ollama",
            Self::OpenAi => "openai",
        }
    }

    /// Registry `service` name of this provider's endpoint rows.
    pub fn service(self) -> &'static str {
        self.as_str()
    }
}

/// One AI service endpoint: which model service it is, where it listens,
/// and which physical resource (group) it occupies while working.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AiEndpoint {
    pub service: String,
    pub url: String,
    pub group: String,
    /// Bearer credential for `openai` rows (cloud APIs, or a llama-server
    /// started with `--api-key`). Never attached to any other service, and
    /// the internal token is never attached to `openai` rows: the two
    /// credentials must not cross (openai-compatible-chat-provider-2026-09-19.md §5).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
}

impl AiEndpoint {
    /// The key to send to an `openai` row: the row's own, else the
    /// `OPENAI_API_KEY` environment fallback for env-only deployments. Note
    /// the fallback applies to every `openai` row without a key of its own.
    pub fn bearer_token(&self) -> Option<String> {
        if self.service != "openai" {
            return None;
        }
        self.api_key
            .clone()
            .or_else(|| crate::common::env::env_optional_string("OPENAI_API_KEY"))
    }
}

pub fn parse_ai_endpoints(spec: &str) -> Vec<AiEndpoint> {
    serde_json::from_str::<Vec<AiEndpoint>>(spec)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|mut endpoint| {
            endpoint.service = endpoint.service.trim().to_lowercase();
            endpoint.url = endpoint.url.trim().trim_end_matches('/').to_string();
            endpoint.group = endpoint.group.trim().to_string();
            endpoint.api_key = endpoint
                .api_key
                .map(|key| key.trim().to_string())
                .filter(|key| !key.is_empty());
            if endpoint.url.is_empty() || !AI_ENDPOINT_SERVICES.contains(&endpoint.service.as_str())
            {
                return None;
            }
            if endpoint.service != "openai" {
                endpoint.api_key = None;
            }
            if endpoint.group.is_empty() {
                endpoint.group = if endpoint.service == "openai" {
                    DEFAULT_OPENAI_ENDPOINT_GROUP.to_string()
                } else {
                    DEFAULT_AI_ENDPOINT_GROUP.to_string()
                };
            }
            Some(endpoint)
        })
        .collect()
}

/// Default endpoint table: every service local, sharing one group. The URLs
/// honor the classic env overrides so env-only deployments keep working.
pub fn default_ai_endpoints() -> Vec<AiEndpoint> {
    let env_url = |name: &str, default: &str| {
        std::env::var(name)
            .ok()
            .map(|value| value.trim().trim_end_matches('/').to_string())
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| default.to_string())
    };
    let entry = |service: &str, url: String| AiEndpoint {
        service: service.to_string(),
        url,
        group: DEFAULT_AI_ENDPOINT_GROUP.to_string(),
        api_key: None,
    };
    vec![
        entry(
            "ollama",
            env_url("OLLAMA_BASE_URL", "http://127.0.0.1:11434"),
        ),
        entry(
            "whisper",
            env_url("WHISPER_SERVICE_URL", "http://127.0.0.1:8604"),
        ),
        entry(
            "yomitoku",
            env_url("YOMITOKU_SERVICE_URL", "http://127.0.0.1:8601"),
        ),
        entry("face", env_url("FACE_SERVICE_URL", "http://127.0.0.1:8602")),
        entry("clip", env_url("CLIP_SERVICE_URL", "http://127.0.0.1:8603")),
    ]
}

/// Defaults for the third-party hosts the web UI may contact (draw.io's embed
/// editor, a PlantUML server, OpenStreetMap tiles, WebAudioFont instruments).
///
/// Kept as one JSON setting rather than five columns so that adding another
/// externally hosted viewer does not mean another pass through the whole
/// config chain. `enabled: false` is the switch for closed networks: the
/// viewers then say so instead of hanging on an unreachable host.
pub fn default_external_services_json() -> String {
    serde_json::json!({
        "enabled": true,
        "drawioUrl": "https://embed.diagrams.net",
        "plantumlUrl": "https://www.plantuml.com/plantuml/svg/",
        "mapTileUrl": "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
        "mapTileAttribution": "&copy; <a href=\"https://www.openstreetmap.org/copyright\" target=\"_blank\" rel=\"noreferrer\">OpenStreetMap</a> contributors",
        "soundfontUrl": "https://surikov.github.io/webaudiofontdata/sound/"
    })
    .to_string()
}

pub fn default_ai_endpoints_json() -> String {
    serde_json::to_string(&default_ai_endpoints()).unwrap_or_else(|_| "[]".to_string())
}

/// Default URL for one service from the default endpoint table (honors the
/// per-service env overrides like YOMITOKU_SERVICE_URL).
pub fn default_service_url(service: &str) -> Option<String> {
    default_ai_endpoints()
        .into_iter()
        .find(|endpoint| endpoint.service == service)
        .map(|endpoint| endpoint.url)
}

/// Endpoint table from an optional stored JSON spec, falling back to the
/// defaults when unset/empty/unparsable.
pub fn resolve_ai_endpoints(spec: Option<&str>) -> Vec<AiEndpoint> {
    let parsed = spec.map(parse_ai_endpoints).unwrap_or_default();
    if parsed.is_empty() {
        default_ai_endpoints()
    } else {
        parsed
    }
}

/// The endpoint the chat / caption LLM uses for `provider`: always the FIRST
/// row of that service (batch scheduling prefers other rows when several
/// exist). Ollama falls back to localhost when no row exists; an `openai`
/// provider without a row yields an empty `url`, which callers report as
/// "no openai endpoint configured".
pub fn chat_endpoint(spec: Option<&str>, provider: LlmProvider) -> AiEndpoint {
    let service = provider.service();
    resolve_ai_endpoints(spec)
        .into_iter()
        .find(|endpoint| endpoint.service == service)
        .unwrap_or_else(|| match provider {
            LlmProvider::Ollama => AiEndpoint {
                service: "ollama".to_string(),
                url: "http://127.0.0.1:11434".to_string(),
                group: DEFAULT_AI_ENDPOINT_GROUP.to_string(),
                api_key: None,
            },
            LlmProvider::OpenAi => AiEndpoint {
                service: "openai".to_string(),
                url: String::new(),
                group: DEFAULT_OPENAI_ENDPOINT_GROUP.to_string(),
                api_key: None,
            },
        })
}

/// The Ollama endpoint AI chat uses (`chat_endpoint` for `Ollama`). Kept for
/// the Ollama-only paths: model pull, `keep_alive` unloads, `/api/ps`.
pub fn chat_ollama_endpoint(spec: Option<&str>) -> AiEndpoint {
    chat_endpoint(spec, LlmProvider::Ollama)
}

pub fn endpoints_for_service(endpoints: &[AiEndpoint], service: &str) -> Vec<AiEndpoint> {
    endpoints
        .iter()
        .filter(|endpoint| endpoint.service == service)
        .cloned()
        .collect()
}

#[derive(Default, Serialize, Deserialize, Debug, Clone)]
pub struct Config {
    pub mount_point: String,
    pub auth_enabled: Option<bool>,
    pub allow_sharing: Option<bool>,
    pub allow_publishing: Option<bool>,
    pub photo_explorer_enabled: Option<bool>,
    pub photo_face_detection_enabled: Option<bool>,
    pub photo_derivative_generation_enabled: Option<bool>,
    pub photo_heic_high_quality_enabled: Option<bool>,
    pub photo_similarity_detection_enabled: Option<bool>,
    pub photo_video_analysis_enabled: Option<bool>,
    pub media_conversion_enabled: Option<bool>,
    pub image_upscale_enabled: Option<bool>,
    pub ai_processing_enabled: Option<bool>,
    pub image_ai_processing_enabled: Option<bool>,
    pub yomitoku_ocr_enabled: Option<bool>,
    pub whisper_transcription_enabled: Option<bool>,
    /// FUSE audit level: `off` / `write` (default) / `all`. See `AuditLevel`.
    pub audit_level: Option<String>,
    pub ai_chat_provider: Option<String>,
    pub ai_caption_provider: Option<String>,
    pub ai_embedding_provider: Option<String>,
    pub ai_embedding_model: Option<String>,
    pub ai_embedding_device: Option<String>,
    pub ai_index_device_policy: Option<String>,
    pub ai_index_require_idle: Option<bool>,
    pub ai_index_idle_grace_seconds: Option<u64>,
    pub ai_index_max_image_pixels: Option<u64>,
    pub ai_index_video_frame_interval_seconds: Option<u64>,
    pub ai_index_batch_size: Option<u64>,
    pub ai_endpoints: Option<String>,
    /// JSON blob describing which third-party hosts the web UI may contact.
    /// See `default_external_services_json`.
    pub external_services: Option<String>,
    pub ollama_chat_model: Option<String>,
    pub ollama_vision_model: Option<String>,
    /// OpenAI-compatible provider: model names and sampling. Kept apart from
    /// the `ollama_*` names so switching provider and back keeps both sets.
    pub openai_chat_model: Option<String>,
    /// Empty = same model as `openai_chat_model`.
    pub openai_vision_model: Option<String>,
    /// Stringly typed on purpose: an empty string means "do not send the
    /// field", which is what reasoning models that reject `temperature` need.
    pub openai_temperature: Option<String>,
    pub photo_preview_max_edge: Option<u32>,
    pub photo_preview_webp_quality: Option<u8>,
    pub photo_preview_video_crf: Option<u8>,
    pub default_language: Option<String>,
    pub instance_name: Option<String>,
    pub api_port: Option<u16>,
    pub oidc_issuer_url: Option<String>,
    pub oidc_client_id: Option<String>,
    pub oidc_client_secret: Option<String>,
    pub oidc_redirect_url: Option<String>,
    pub backends: Option<Vec<BackendConfig>>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct BackendConfig {
    pub name: String,
    pub backend_type: String,                    // "object", "fs", "gdrive"
    pub path: Option<String>,                    // For "fs"
    pub db_connection: Option<String>,           // For "object"
    pub storage_pools: Option<Vec<StoragePool>>, // For "object"
    pub google_client_id: Option<String>,        // For "gdrive"
    pub google_client_secret: Option<String>,    // For "gdrive"
    pub google_refresh_token: Option<String>,    // For "gdrive"
    pub google_root_folder_id: Option<String>,   // For "gdrive"; defaults to "root"
    pub google_shared_drive_id: Option<String>,  // Optional shared drive support
    pub google_cache_dir: Option<String>,        // Optional local download cache
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct StoragePool {
    pub path: String,
    pub group: String,
}

impl Config {
    pub fn load_from_env() -> Result<Self, Box<dyn std::error::Error>> {
        let mount_point = std::env::var("FS_MOUNT_POINT").unwrap_or_else(|_| "".to_string());
        let rag_data_dir = std::env::var("RAG_DATA_DIR")
            .ok()
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty());

        let auth_enabled = std::env::var("FS_AUTH_ENABLED")
            .ok()
            .and_then(|s| s.parse().ok());
        let allow_sharing = std::env::var("FS_ALLOW_SHARING")
            .ok()
            .and_then(|s| s.parse().ok());
        let allow_publishing = std::env::var("FS_ALLOW_PUBLISHING")
            .ok()
            .and_then(|s| s.parse().ok());
        let photo_explorer_enabled = std::env::var("FS_PHOTO_EXPLORER_ENABLED")
            .ok()
            .and_then(|s| s.parse().ok());
        let photo_face_detection_enabled = std::env::var("PHOTO_FACE_DETECTION_ENABLED")
            .ok()
            .and_then(|s| s.parse().ok());
        let photo_derivative_generation_enabled =
            std::env::var("PHOTO_DERIVATIVE_GENERATION_ENABLED")
                .ok()
                .and_then(|s| s.parse().ok());
        let photo_heic_high_quality_enabled = std::env::var("PHOTO_HEIC_HIGH_QUALITY_ENABLED")
            .ok()
            .and_then(|s| s.parse().ok());
        let photo_similarity_detection_enabled =
            std::env::var("PHOTO_SIMILARITY_DETECTION_ENABLED")
                .ok()
                .and_then(|s| s.parse().ok());
        let photo_video_analysis_enabled = std::env::var("PHOTO_VIDEO_ANALYSIS_ENABLED")
            .ok()
            .and_then(|s| s.parse().ok());
        let media_conversion_enabled = std::env::var("FS_MEDIA_CONVERSION_ENABLED")
            .ok()
            .and_then(|s| s.parse().ok());
        let image_upscale_enabled = std::env::var("FS_IMAGE_UPSCALE_ENABLED")
            .ok()
            .and_then(|s| s.parse().ok());
        let ai_processing_enabled = std::env::var("FS_AI_PROCESSING_ENABLED")
            .ok()
            .and_then(|s| s.parse().ok());
        let image_ai_processing_enabled = std::env::var("FS_IMAGE_AI_PROCESSING_ENABLED")
            .ok()
            .and_then(|s| s.parse().ok());
        let yomitoku_ocr_enabled = std::env::var("FS_YOMITOKU_OCR_ENABLED")
            .ok()
            .and_then(|s| s.parse().ok());
        let whisper_transcription_enabled = std::env::var("FS_WHISPER_TRANSCRIPTION_ENABLED")
            .ok()
            .and_then(|s| s.parse().ok());
        let audit_level = std::env::var("FS_AUDIT_LEVEL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let ai_chat_provider = std::env::var("AI_CHAT_PROVIDER").ok();
        let ai_caption_provider = std::env::var("AI_CAPTION_PROVIDER").ok();
        let ai_embedding_provider = std::env::var("AI_EMBEDDING_PROVIDER").ok();
        let ai_embedding_model = std::env::var("AI_EMBEDDING_MODEL").ok();
        let ai_embedding_device = std::env::var("AI_EMBEDDING_DEVICE").ok();
        let ai_index_device_policy = std::env::var("AI_INDEX_DEVICE_POLICY").ok();
        let ai_index_require_idle = std::env::var("AI_INDEX_REQUIRE_IDLE")
            .ok()
            .and_then(|s| s.parse().ok());
        let ai_index_idle_grace_seconds = std::env::var("AI_INDEX_IDLE_GRACE_SECONDS")
            .ok()
            .and_then(|s| s.parse().ok());
        let ai_index_max_image_pixels = std::env::var("AI_INDEX_MAX_IMAGE_PIXELS")
            .ok()
            .and_then(|s| s.parse().ok());
        let ai_index_video_frame_interval_seconds =
            std::env::var("AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS")
                .ok()
                .and_then(|s| s.parse::<u64>().ok())
                .filter(|value| *value > 0);
        let ai_index_batch_size = std::env::var("AI_INDEX_BATCH_SIZE")
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .filter(|value| *value > 0);
        let external_services = std::env::var("FS_EXTERNAL_SERVICES").ok();
        let ai_endpoints = std::env::var("AI_ENDPOINTS")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let ollama_chat_model = std::env::var("OLLAMA_CHAT_MODEL").ok();
        let ollama_vision_model = std::env::var("OLLAMA_VISION_MODEL").ok();
        let openai_chat_model = std::env::var("OPENAI_CHAT_MODEL").ok();
        let openai_vision_model = std::env::var("OPENAI_VISION_MODEL").ok();
        let openai_temperature = std::env::var("OPENAI_TEMPERATURE").ok();
        let photo_preview_max_edge = std::env::var("PHOTO_PREVIEW_MAX_EDGE")
            .ok()
            .and_then(|s| s.trim().parse::<u32>().ok());
        let photo_preview_webp_quality = std::env::var("PHOTO_PREVIEW_WEBP_QUALITY")
            .ok()
            .and_then(|s| s.trim().parse::<u8>().ok())
            .map(|value| value.clamp(1, 100));
        let photo_preview_video_crf = std::env::var("PHOTO_PREVIEW_VIDEO_CRF")
            .ok()
            .and_then(|s| s.trim().parse::<u8>().ok())
            .map(|value| value.min(100));
        let default_language = std::env::var("FS_DEFAULT_LANGUAGE").ok();
        let instance_name = std::env::var("FS_INSTANCE_NAME").ok();
        let api_port = std::env::var("FS_API_PORT")
            .ok()
            .and_then(|s| s.parse().ok());

        let oidc_issuer_url = std::env::var("FS_OIDC_ISSUER_URL").ok();
        let oidc_client_id = std::env::var("FS_OIDC_CLIENT_ID").ok();
        let oidc_client_secret = std::env::var("FS_OIDC_CLIENT_SECRET").ok();
        let oidc_redirect_url = std::env::var("FS_OIDC_REDIRECT_URL").ok();

        let backends = std::env::var("FS_BACKENDS")
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .or_else(|| {
                rag_data_dir.as_ref().map(|data_dir| {
                    vec![BackendConfig {
                        name: "".to_string(),
                        backend_type: "object".to_string(),
                        path: None,
                        db_connection: Some(format!("{}/metadata/metadata.db", data_dir)),
                        storage_pools: Some(vec![StoragePool {
                            path: format!("{}/files", data_dir),
                            group: "default".to_string(),
                        }]),
                        google_client_id: None,
                        google_client_secret: None,
                        google_refresh_token: None,
                        google_root_folder_id: None,
                        google_shared_drive_id: None,
                        google_cache_dir: None,
                    }]
                })
            });

        Ok(Self {
            mount_point,
            auth_enabled,
            allow_sharing,
            allow_publishing,
            photo_explorer_enabled,
            photo_face_detection_enabled,
            photo_derivative_generation_enabled,
            photo_heic_high_quality_enabled,
            photo_similarity_detection_enabled,
            photo_video_analysis_enabled,
            media_conversion_enabled,
            image_upscale_enabled,
            ai_processing_enabled,
            image_ai_processing_enabled,
            yomitoku_ocr_enabled,
            whisper_transcription_enabled,
            audit_level,
            ai_chat_provider,
            ai_caption_provider,
            ai_embedding_provider,
            ai_embedding_model,
            ai_embedding_device,
            ai_index_device_policy,
            ai_index_require_idle,
            ai_index_idle_grace_seconds,
            ai_index_max_image_pixels,
            ai_index_video_frame_interval_seconds,
            ai_index_batch_size,
            ai_endpoints,
            external_services,
            ollama_chat_model,
            ollama_vision_model,
            openai_chat_model,
            openai_vision_model,
            openai_temperature,
            photo_preview_max_edge,
            photo_preview_webp_quality,
            photo_preview_video_crf,
            default_language,
            instance_name,
            api_port,
            oidc_issuer_url,
            oidc_client_id,
            oidc_client_secret,
            oidc_redirect_url,
            backends,
        })
    }
}

#[cfg(test)]
mod ai_endpoint_tests {
    use super::*;

    #[test]
    fn openai_rows_keep_their_key_and_default_to_the_cloud_group() {
        let rows = parse_ai_endpoints(
            r#"[
                {"service":"ollama","url":"http://127.0.0.1:11434/","group":"gpu1","api_key":"leak"},
                {"service":"OpenAI","url":"https://api.openai.com/v1/","group":"","api_key":" sk-test "},
                {"service":"openai","url":"http://127.0.0.1:8080/v1","group":"gpu1"}
            ]"#,
        );
        assert_eq!(rows.len(), 3);
        // A key on a non-openai row is dropped: the internal token is that
        // row's credential and the two must not cross.
        assert_eq!(rows[0].api_key, None);
        assert_eq!(rows[1].service, "openai");
        assert_eq!(rows[1].url, "https://api.openai.com/v1");
        assert_eq!(rows[1].group, DEFAULT_OPENAI_ENDPOINT_GROUP);
        assert_eq!(rows[1].api_key.as_deref(), Some("sk-test"));
        // An explicit group (a local llama-server on the GPU) is kept.
        assert_eq!(rows[2].group, "gpu1");
        assert_eq!(rows[2].api_key, None);
        // Round trip: the key survives re-serialization, and rows without a
        // key do not grow an `api_key: null`.
        let json = serde_json::to_string(&rows).unwrap();
        assert!(json.contains("\"api_key\":\"sk-test\""));
        assert_eq!(json.matches("api_key").count(), 1);
    }

    #[test]
    fn unknown_services_are_still_dropped() {
        let rows = parse_ai_endpoints(r#"[{"service":"anthropic","url":"https://x","group":"cloud"}]"#);
        assert!(rows.is_empty());
    }

    #[test]
    fn provider_parsing_defaults_to_ollama() {
        assert_eq!(LlmProvider::parse(None), LlmProvider::Ollama);
        assert_eq!(LlmProvider::parse(Some("ollama")), LlmProvider::Ollama);
        assert_eq!(LlmProvider::parse(Some("")), LlmProvider::Ollama);
        assert_eq!(LlmProvider::parse(Some("flagembedding")), LlmProvider::Ollama);
        assert_eq!(LlmProvider::parse(Some(" OpenAI ")), LlmProvider::OpenAi);
        assert_eq!(LlmProvider::parse(Some("llama-server")), LlmProvider::OpenAi);
        assert_eq!(LlmProvider::OpenAi.service(), "openai");
    }

    #[test]
    fn chat_endpoint_picks_the_first_row_of_the_provider_service() {
        let spec = r#"[
            {"service":"openai","url":"https://api.openai.com/v1","group":"cloud","api_key":"k1"},
            {"service":"ollama","url":"http://a:11434","group":"gpu1"},
            {"service":"openai","url":"http://b:8080/v1","group":"gpu1"}
        ]"#;
        let openai = chat_endpoint(Some(spec), LlmProvider::OpenAi);
        assert_eq!(openai.url, "https://api.openai.com/v1");
        assert_eq!(openai.group, "cloud");
        let ollama = chat_endpoint(Some(spec), LlmProvider::Ollama);
        assert_eq!(ollama.url, "http://a:11434");
        assert_eq!(chat_ollama_endpoint(Some(spec)).url, "http://a:11434");

        // No openai row: an empty url the caller turns into a clear error,
        // never a silent fall back to Ollama.
        let none = chat_endpoint(Some(r#"[{"service":"ollama","url":"http://a:11434","group":"gpu1"}]"#), LlmProvider::OpenAi);
        assert_eq!(none.service, "openai");
        assert!(none.url.is_empty());
        assert_eq!(none.group, DEFAULT_OPENAI_ENDPOINT_GROUP);
    }

    #[test]
    fn bearer_token_is_only_ever_for_openai_rows() {
        crate::common::env::set_for_test("OPENAI_API_KEY", Some("env-key"));
        let with_key = AiEndpoint {
            service: "openai".to_string(),
            url: "https://x/v1".to_string(),
            group: "cloud".to_string(),
            api_key: Some("row-key".to_string()),
        };
        assert_eq!(with_key.bearer_token().as_deref(), Some("row-key"));
        let without_key = AiEndpoint {
            api_key: None,
            ..with_key.clone()
        };
        assert_eq!(without_key.bearer_token().as_deref(), Some("env-key"));
        let ollama = AiEndpoint {
            service: "ollama".to_string(),
            ..with_key.clone()
        };
        assert_eq!(ollama.bearer_token(), None);
        crate::common::env::set_for_test("OPENAI_API_KEY", None);
        assert_eq!(without_key.bearer_token(), None);
    }
}
