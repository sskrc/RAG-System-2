use serde::{Deserialize, Serialize};

pub const DEFAULT_PHOTO_PREVIEW_MAX_EDGE: u32 = 1280;
pub const DEFAULT_PHOTO_PREVIEW_WEBP_QUALITY: u8 = 80;
/// The video preview's CRF, on libvpx-vp9's 0..=63 scale: larger is smaller
/// and blurrier, 63 the smallest. It used to be offered as 0..=100 and
/// defaulted to 80, which VP9 quietly clamped to 63, so 63 keeps every
/// existing preview as it is.
pub const DEFAULT_PHOTO_PREVIEW_VIDEO_CRF: u8 = 63;
pub const PHOTO_PREVIEW_VIDEO_CRF_MAX: u8 = 63;

/// Every reader of the setting goes through this, so a stored 80 from
/// before the scale was fixed reads as the 63 it always meant.
pub fn clamp_photo_preview_video_crf(value: u8) -> u8 {
    value.min(PHOTO_PREVIEW_VIDEO_CRF_MAX)
}
pub const DEFAULT_PHOTO_HEIC_HIGH_QUALITY_ENABLED: bool = true;
pub const DEFAULT_AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS: u64 = 60;
pub const DEFAULT_AI_INDEX_BATCH_SIZE: u64 = 128;
pub const DEFAULT_AI_INDEX_IDLE_GRACE_SECONDS: u64 = 30;
pub const DEFAULT_AI_INDEX_MAX_IMAGE_PIXELS: u64 = 1_572_864;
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
#[derive(Default)]
pub enum LlmProvider {
    /// Ollama's native API: `/api/chat`, `/api/show`, `/api/pull`, `/api/ps`.
    #[default]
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
///
/// LLM rows (`ollama` / `openai`) are **one row = one model**: the same URL
/// appears once per model it should serve, each row carrying its own
/// `model`, an `id` the chat switcher refers to, the `caption` checkbox for
/// RAG indexing and the `chat_default` radio (llm-model-rows-2026-09-20.md).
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
    /// LLM rows: the one model this row serves (Ollama model name, or the
    /// id an OpenAI-compatible server lists at `GET /models`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// LLM rows: stable identifier for the chat switcher and the browser's
    /// saved choice. The UI generates one on add; rows without one (TOML)
    /// get a deterministic id from service, url and model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    /// LLM rows: display name. Empty = `model @ group` (the group names the
    /// backend the row runs on: gpu1, remote1, cloud, ...).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// LLM rows: use this model for RAG index captions (several may be
    /// checked; the batch picks one whose group is free).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub caption: bool,
    /// LLM rows: the chat model unless the user switches. At most one row.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub chat_default: bool,
    /// `openai` rows: sampling temperature as text. Absent = the default
    /// (`DEFAULT_OPENAI_TEMPERATURE`); empty string = do not send the field
    /// (reasoning models that reject it).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub temperature: Option<String>,
    /// `openai` rows: the model's context window in tokens. A hosted API has
    /// nowhere to ask for it (llama-server's `/props` still wins when it
    /// answers). Absent = unknown, and the chat hides its ring rather than
    /// guess a share of an unknown window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub context_length: Option<u64>,
    /// LLM rows: whether what the chat's read tools return waits for the
    /// user's click before it goes to this row's model
    /// (security-review-2026-10-06.md SR-25). Absent = on for a row on
    /// another node (`RowReach::OtherNode`), off otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirm_reads: Option<bool>,
}

/// Services whose rows are LLM model rows.
pub fn is_llm_service(service: &str) -> bool {
    matches!(service, "ollama" | "openai")
}

/// Deterministic id for an LLM row that has none: the first 12 hex digits of
/// `sha256(service|url|model)`. Stable across boots and parses, so a row
/// written in TOML keeps its identity without anyone storing one.
pub fn derive_llm_row_id(service: &str, url: &str, model: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(service.trim().to_ascii_lowercase().as_bytes());
    hasher.update(b"|");
    hasher.update(url.trim().trim_end_matches('/').as_bytes());
    hasher.update(b"|");
    hasher.update(model.trim().as_bytes());
    let digest = hasher.finalize();
    digest.iter().take(6).map(|byte| format!("{byte:02x}")).collect()
}

impl AiEndpoint {
    /// A row with only the three original fields.
    pub fn new(service: &str, url: &str, group: &str) -> Self {
        Self {
            service: service.to_string(),
            url: url.to_string(),
            group: group.to_string(),
            api_key: None,
            model: None,
            id: None,
            label: None,
            caption: false,
            chat_default: false,
            temperature: None,
            context_length: None,
            confirm_reads: None,
        }
    }

    pub fn is_llm(&self) -> bool {
        is_llm_service(&self.service)
    }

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
    // Row by row: one row with a wrong type (a number where a string goes)
    // failed the whole array, and the table silently fell back to the
    // defaults (PA-115). Now only that row goes, with a warning.
    let rows = match serde_json::from_str::<Vec<serde_json::Value>>(spec) {
        Ok(rows) => rows,
        Err(error) => {
            if !spec.trim().is_empty() {
                tracing::warn!(%error, "the AI endpoint table is not a JSON array; ignored");
            }
            Vec::new()
        }
    };
    rows.into_iter()
        .enumerate()
        .filter_map(|(index, row)| match serde_json::from_value::<AiEndpoint>(row) {
            Ok(endpoint) => Some(endpoint),
            Err(error) => {
                tracing::warn!(row = index, %error, "an AI endpoint row is malformed; that row is ignored");
                None
            }
        })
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
                endpoint.temperature = None;
            }
            if endpoint.group.is_empty() {
                endpoint.group = if endpoint.service == "openai" {
                    DEFAULT_OPENAI_ENDPOINT_GROUP.to_string()
                } else {
                    DEFAULT_AI_ENDPOINT_GROUP.to_string()
                };
            }
            let trimmed = |value: Option<String>| {
                value
                    .map(|text| text.trim().to_string())
                    .filter(|text| !text.is_empty())
            };
            endpoint.model = trimmed(endpoint.model);
            endpoint.label = trimmed(endpoint.label);
            endpoint.id = trimmed(endpoint.id);
            endpoint.temperature = endpoint.temperature.map(|text| text.trim().to_string());
            if endpoint.is_llm() {
                if endpoint.id.is_none() {
                    if let Some(model) = endpoint.model.as_deref() {
                        endpoint.id = Some(derive_llm_row_id(
                            &endpoint.service,
                            &endpoint.url,
                            model,
                        ));
                    }
                }
            } else {
                // Model fields mean nothing on a whisper / OCR / face / clip row.
                endpoint.model = None;
                endpoint.id = None;
                endpoint.label = None;
                endpoint.caption = false;
                endpoint.chat_default = false;
            }
            Some(endpoint)
        })
        .collect::<Vec<AiEndpoint>>()
        .into_iter()
        .scan(false, |seen_default, mut endpoint| {
            // The chat default is a radio: the first row that claims it wins,
            // and a row with no model cannot be the default.
            if endpoint.chat_default {
                if *seen_default || endpoint.model.is_none() {
                    endpoint.chat_default = false;
                } else {
                    *seen_default = true;
                }
            }
            Some(endpoint)
        })
        .collect()
}

/// An LLM row as the chat and caption code use it: the row's own model,
/// resolved id and label, and the parsed temperature.
#[derive(Debug, Clone, PartialEq)]
pub struct LlmModel {
    pub id: String,
    pub provider: LlmProvider,
    pub service: String,
    pub url: String,
    pub group: String,
    pub api_key: Option<String>,
    pub model: String,
    pub label: String,
    pub caption: bool,
    pub chat_default: bool,
    /// `None` = do not send `temperature`.
    pub temperature: Option<f64>,
    /// See [`AiEndpoint::context_length`].
    pub context_length: Option<u64>,
    /// See [`AiEndpoint::confirm_reads`], with the default applied.
    pub confirm_reads: bool,
}

impl LlmModel {
    fn from_endpoint(endpoint: &AiEndpoint) -> Option<Self> {
        if !endpoint.is_llm() {
            return None;
        }
        let model = endpoint.model.as_deref()?.trim().to_string();
        if model.is_empty() {
            return None;
        }
        let provider = LlmProvider::parse(Some(&endpoint.service));
        let temperature = match provider {
            LlmProvider::Ollama => DEFAULT_OPENAI_TEMPERATURE.parse::<f64>().ok(),
            LlmProvider::OpenAi => match endpoint.temperature.as_deref() {
                None => DEFAULT_OPENAI_TEMPERATURE.parse::<f64>().ok(),
                Some(text) if text.trim().is_empty() => None,
                Some(text) => text.trim().parse::<f64>().ok(),
            },
        };
        Some(Self {
            id: endpoint
                .id
                .clone()
                .unwrap_or_else(|| derive_llm_row_id(&endpoint.service, &endpoint.url, &model)),
            provider,
            service: endpoint.service.clone(),
            url: endpoint.url.clone(),
            group: endpoint.group.clone(),
            api_key: endpoint.bearer_token(),
            label: endpoint
                .label
                .clone()
                .unwrap_or_else(|| format!("{model} @ {}", endpoint.group)),
            model,
            caption: endpoint.caption,
            chat_default: endpoint.chat_default,
            temperature,
            context_length: endpoint.context_length.filter(|tokens| *tokens > 0),
            confirm_reads: endpoint
                .confirm_reads
                .unwrap_or_else(|| row_reach(&endpoint.url) == RowReach::OtherNode),
        })
    }

    /// The row as an endpoint again (for code that still takes `AiEndpoint`).
    pub fn to_endpoint(&self) -> AiEndpoint {
        let mut endpoint = AiEndpoint::new(&self.service, &self.url, &self.group);
        endpoint.api_key = self.api_key.clone();
        endpoint.model = Some(self.model.clone());
        endpoint.id = Some(self.id.clone());
        endpoint.label = Some(self.label.clone());
        endpoint.caption = self.caption;
        endpoint.chat_default = self.chat_default;
        endpoint.context_length = self.context_length;
        endpoint.confirm_reads = Some(self.confirm_reads);
        endpoint
    }

    /// Where the row's server is (`row_reach`).
    pub fn reach(&self) -> RowReach {
        row_reach(&self.url)
    }

    /// Whether `other` is served from the same scheme, host and port.
    pub fn same_origin(&self, other: &LlmModel) -> bool {
        match (url::Url::parse(self.url.trim()), url::Url::parse(other.url.trim())) {
            (Ok(mine), Ok(theirs)) => mine.origin() == theirs.origin(),
            _ => false,
        }
    }
}

/// Where a model row's server is, as far as its URL tells
/// (security-review-2026-10-06.md SR-25, SR-45). What a row is given (the
/// user's files, when the chat reads them) goes there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RowReach {
    /// A loopback host: this machine.
    ThisMachine,
    /// A private address, or a name on the local network: another node of
    /// this deployment (an AI node behind its gateway, a GPU box).
    OtherNode,
    /// A public address, or a dotted name outside the private suffixes: a
    /// hosted API.
    HostedApi,
}

/// Name endings that stay on a private network (mDNS, home and Tailscale
/// names, the reserved `.internal`).
const PRIVATE_NAME_SUFFIXES: &[&str] = &[".local", ".lan", ".internal", ".home.arpa", ".localdomain", ".ts.net"];

/// `RowReach` from a row's URL. A guess from the URL alone (no lookup): a
/// dotted name it cannot place counts as a hosted API, the side that sends
/// less, and an admin who runs a node under a public name sees that node
/// treated as one.
pub fn row_reach(url: &str) -> RowReach {
    use std::net::IpAddr;
    let ip_reach = |ip: IpAddr| {
        let loopback = match ip {
            IpAddr::V4(v4) => v4.is_loopback(),
            IpAddr::V6(v6) => v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback()),
        };
        if loopback {
            RowReach::ThisMachine
        } else if crate::common::egress_proxy::is_public_address(ip) {
            RowReach::HostedApi
        } else {
            RowReach::OtherNode
        }
    };
    let Ok(parsed) = url::Url::parse(url.trim()) else {
        return RowReach::HostedApi;
    };
    match parsed.host() {
        Some(url::Host::Ipv4(ip)) => ip_reach(IpAddr::V4(ip)),
        Some(url::Host::Ipv6(ip)) => ip_reach(IpAddr::V6(ip)),
        Some(url::Host::Domain(name)) => {
            let name = name.trim_end_matches('.').to_ascii_lowercase();
            if name == "localhost" || name.ends_with(".localhost") {
                RowReach::ThisMachine
            } else if !name.contains('.') || PRIVATE_NAME_SUFFIXES.iter().any(|suffix| name.ends_with(suffix)) {
                RowReach::OtherNode
            } else {
                RowReach::HostedApi
            }
        }
        None => RowReach::HostedApi,
    }
}

/// Every LLM row with a model, in table order.
pub fn llm_models(endpoints: &[AiEndpoint]) -> Vec<LlmModel> {
    endpoints.iter().filter_map(LlmModel::from_endpoint).collect()
}

/// The chat model when the user has not switched: the `chat_default` row,
/// else the first LLM row.
pub fn default_chat_model(models: &[LlmModel]) -> Option<&LlmModel> {
    models
        .iter()
        .find(|model| model.chat_default)
        .or_else(|| models.first())
}

/// Rows checked for RAG index captions, in table order.
pub fn caption_models(models: &[LlmModel]) -> Vec<&LlmModel> {
    models.iter().filter(|model| model.caption).collect()
}

/// Group of the default chat row, or the default group when the table has
/// no LLM row (what the batch workers then assume as well).
pub fn default_chat_group(spec: Option<&str>) -> String {
    let models = llm_models(&resolve_ai_endpoints(spec));
    default_chat_model(&models)
        .map(|row| row.group.clone())
        .unwrap_or_else(|| DEFAULT_AI_ENDPOINT_GROUP.to_string())
}

pub fn find_llm_model<'a>(models: &'a [LlmModel], id: &str) -> Option<&'a LlmModel> {
    let id = id.trim();
    if id.is_empty() {
        return None;
    }
    models.iter().find(|model| model.id == id)
}

/// The per-provider settings that predate model rows. Read only to migrate.
#[derive(Debug, Clone, Default)]
pub struct LegacyLlmSettings {
    pub chat_provider: LlmProvider,
    pub caption_provider: LlmProvider,
    pub ollama_chat_model: String,
    pub ollama_vision_model: String,
    pub openai_chat_model: String,
    pub openai_vision_model: String,
    pub openai_temperature: String,
}


/// Turn the pre-2026-09-20 shape (one chat model and one vision model per
/// provider, provider switches) into model rows. Runs only while **no** LLM
/// row carries a model, so it is a no-op the moment the table has been
/// saved in the new shape. Per provider, the FIRST row gets the flags the
/// old "first row of the provider" rule implied.
pub fn migrate_legacy_llm_rows(
    rows: Vec<AiEndpoint>,
    legacy: &LegacyLlmSettings,
) -> Vec<AiEndpoint> {
    if rows
        .iter()
        .any(|row| row.is_llm() && row.model.as_deref().is_some_and(|m| !m.trim().is_empty()))
    {
        return rows;
    }
    let mut out = Vec::with_capacity(rows.len() + 2);
    let mut seen_service: std::collections::HashSet<String> = std::collections::HashSet::new();
    for row in rows {
        if !row.is_llm() {
            out.push(row);
            continue;
        }
        let provider = LlmProvider::parse(Some(&row.service));
        let first_of_service = seen_service.insert(row.service.clone());
        let (chat_model, vision_model, temperature) = match provider {
            LlmProvider::Ollama => (
                legacy.ollama_chat_model.trim().to_string(),
                legacy.ollama_vision_model.trim().to_string(),
                None,
            ),
            LlmProvider::OpenAi => (
                legacy.openai_chat_model.trim().to_string(),
                legacy.openai_vision_model.trim().to_string(),
                Some(legacy.openai_temperature.trim().to_string()),
            ),
        };
        // No vision model configured (the default): the chat model captions
        // too, so the provider keeps a single row instead of growing a second
        // one for a model nobody asked for (vision-model-fallback-2026-09-21.md).
        let vision_model = if vision_model.is_empty() {
            chat_model.clone()
        } else {
            vision_model
        };
        let is_chat_provider = first_of_service && legacy.chat_provider == provider;
        let is_caption_provider = first_of_service && legacy.caption_provider == provider;
        if !chat_model.is_empty() {
            let mut chat_row = row.clone();
            chat_row.model = Some(chat_model.clone());
            chat_row.id = Some(derive_llm_row_id(&row.service, &row.url, &chat_model));
            chat_row.chat_default = is_chat_provider;
            chat_row.caption = is_caption_provider && vision_model == chat_model;
            chat_row.temperature = temperature.clone();
            out.push(chat_row);
        }
        if !vision_model.is_empty() && vision_model != chat_model {
            let mut vision_row = row.clone();
            vision_row.model = Some(vision_model.clone());
            vision_row.id = Some(derive_llm_row_id(&row.service, &row.url, &vision_model));
            vision_row.chat_default = false;
            vision_row.caption = is_caption_provider;
            vision_row.temperature = temperature.clone();
            out.push(vision_row);
        }
        if chat_model.is_empty() && vision_model.is_empty() {
            // Nothing to name this row's model after; keep it so the admin
            // can fill the model in.
            out.push(row);
        }
    }
    out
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
    let entry = |service: &str, url: String| AiEndpoint::new(service, &url, DEFAULT_AI_ENDPOINT_GROUP);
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

/// Where the photo places' reverse geocoding sends coordinates by default
/// (`geocodingUrl` in the external services setting). The one entry the
/// backend contacts rather than the browser (security-review-2026-10-06.md
/// SR-85).
pub const DEFAULT_GEOCODING_URL: &str = "https://nominatim.openstreetmap.org/reverse";

/// Defaults for the third-party hosts the web UI may contact (draw.io's embed
/// editor, a PlantUML server, OpenStreetMap tiles, WebAudioFont instruments),
/// and the reverse geocoder the backend contacts for photo places.
///
/// Kept as one JSON setting rather than five columns so that adding another
/// externally hosted viewer does not mean another pass through the whole
/// config chain. `enabled: false` is the switch for closed networks: the
/// viewers then say so instead of hanging on an unreachable host.
pub fn default_external_services_json() -> String {
    serde_json::json!({
        "enabled": true,
        "drawioUrl": "https://embed.diagrams.net",
        "geocodingUrl": DEFAULT_GEOCODING_URL,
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
            LlmProvider::Ollama => {
                AiEndpoint::new("ollama", "http://127.0.0.1:11434", DEFAULT_AI_ENDPOINT_GROUP)
            }
            LlmProvider::OpenAi => AiEndpoint::new("openai", "", DEFAULT_OPENAI_ENDPOINT_GROUP),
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
    pub photo_semantic_search_enabled: Option<bool>,
    pub photo_video_analysis_enabled: Option<bool>,
    pub media_conversion_enabled: Option<bool>,
    pub image_upscale_enabled: Option<bool>,
    /// Whether users may switch the chat composer to "full access"
    /// (chat-agent-upgrade-2026-09-20.md). `None` = allowed.
    pub ai_chat_full_access_enabled: Option<bool>,
    /// Whether the chat may run model-written Python in a container
    /// (chat-code-execution-2026-09-24.md). `None` = off.
    pub code_sandbox_enabled: Option<bool>,
    /// Whether the chat offers the yt-dlp tools at all
    /// (security-review-2026-10-06.md SR-4). `None` = offered.
    pub ai_chat_ytdlp_enabled: Option<bool>,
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
    pub ai_ocr_device: Option<String>,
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
    /// For "fs" and "gdrive", which keep no owner or ACL per entry: the owner
    /// every entry has (default root, uid 0) and its group (default the
    /// owner's uid).
    pub owner_uid: Option<u32>,
    pub owner_gid: Option<u32>,
    /// For "fs" and "gdrive": the ACL every entry carries, uid (or "*") to
    /// permissions. Unset, nobody but the owner and admins may see the
    /// backend (`storage::backend_access`, security-review-2026-10-06.md
    /// SR-17).
    pub acl: Option<std::collections::HashMap<String, Vec<crate::common::inode::Permission>>>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct StoragePool {
    pub path: String,
    pub group: String,
}

/// The names `FS_ENV_DEFAULTED` lists, less the one switch that is never a
/// default: the setup's `FS_AUTH_ENABLED` is always the operator's. A value
/// saved from the settings screen must not stand in for it, or a screen that
/// turned authentication off would stay off through every setup, with none of
/// the setup's checks of the address it is served on (security-review-2026-10-10.md
/// SD-49). An older setup lists it; this drops it.
fn defaulted_names(listed: Option<&str>) -> std::collections::HashSet<String> {
    listed
        .unwrap_or_default()
        .split_whitespace()
        .filter(|name| *name != "FS_AUTH_ENABLED")
        .map(str::to_string)
        .collect()
}

impl Config {
    /// The environment in two parts: what the operator set, and what
    /// async-setup.sh filled in with its own defaults (listed by name in
    /// `FS_ENV_DEFAULTED`). backend.env carries every setting with its
    /// default written out, so overlaying all of it onto the settings DB put
    /// the defaults back over whatever the admin had saved in the UI on every
    /// restart (PA-16). The defaults still fill what the DB does not have.
    pub fn load_from_env_split() -> Result<(Self, Self), Box<dyn std::error::Error>> {
        let defaulted = defaulted_names(crate::common::env::env_optional_string("FS_ENV_DEFAULTED").as_deref());
        let explicit = with_env_view(EnvView::Explicit(defaulted.clone()), Self::load_from_env)?;
        let defaults = with_env_view(EnvView::Defaults(defaulted), Self::load_from_env)?;
        Ok((explicit, defaults))
    }

    /// Every setting the environment gives, defaults and all. Read through
    /// [`config_env`], so [`Self::load_from_env_split`] can hide either half.
    pub fn load_from_env() -> Result<Self, Box<dyn std::error::Error>> {
        let mount_point = config_env("FS_MOUNT_POINT").unwrap_or_else(|_| "".to_string());
        let rag_data_dir = config_env("RAG_DATA_DIR")
            .ok()
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty());

        // The one switch where a typo opens everything: unset means no-auth
        // mode, where every request is the admin. `1` / `yes` / `True` read
        // as unset and silently turned authentication off (PA-15).
        let auth_enabled = match config_env("FS_AUTH_ENABLED") {
            Ok(value) if !value.trim().is_empty() => Some(crate::common::env::parse_bool(&value).ok_or_else(|| {
                format!("FS_AUTH_ENABLED={value:?} is not a boolean (use true or false)")
            })?),
            _ => None,
        };
        let allow_sharing = env_bool("FS_ALLOW_SHARING");
        let allow_publishing = env_bool("FS_ALLOW_PUBLISHING");
        let photo_explorer_enabled = env_bool("FS_PHOTO_EXPLORER_ENABLED");
        let photo_face_detection_enabled = env_bool("PHOTO_FACE_DETECTION_ENABLED");
        let photo_derivative_generation_enabled =
            env_bool("PHOTO_DERIVATIVE_GENERATION_ENABLED");
        let photo_heic_high_quality_enabled = env_bool("PHOTO_HEIC_HIGH_QUALITY_ENABLED");
        let photo_similarity_detection_enabled =
            env_bool("PHOTO_SIMILARITY_DETECTION_ENABLED");
        let photo_semantic_search_enabled = env_bool("PHOTO_SEMANTIC_SEARCH_ENABLED");
        let photo_video_analysis_enabled = env_bool("PHOTO_VIDEO_ANALYSIS_ENABLED");
        let media_conversion_enabled = env_bool("FS_MEDIA_CONVERSION_ENABLED");
        let image_upscale_enabled = env_bool("FS_IMAGE_UPSCALE_ENABLED");
        let ai_chat_full_access_enabled = env_bool("FS_AI_CHAT_FULL_ACCESS_ENABLED");
        let code_sandbox_enabled = env_bool("FS_CODE_SANDBOX_ENABLED");
        let ai_chat_ytdlp_enabled = env_bool("FS_AI_CHAT_YTDLP_ENABLED");
        let ai_processing_enabled = env_bool("FS_AI_PROCESSING_ENABLED");
        let image_ai_processing_enabled = env_bool("FS_IMAGE_AI_PROCESSING_ENABLED");
        let yomitoku_ocr_enabled = env_bool("FS_YOMITOKU_OCR_ENABLED");
        let whisper_transcription_enabled = env_bool("FS_WHISPER_TRANSCRIPTION_ENABLED");
        let audit_level = config_env("FS_AUDIT_LEVEL")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let ai_chat_provider = config_env("AI_CHAT_PROVIDER").ok();
        let ai_caption_provider = config_env("AI_CAPTION_PROVIDER").ok();
        let ai_embedding_provider = config_env("AI_EMBEDDING_PROVIDER").ok();
        let ai_embedding_model = config_env("AI_EMBEDDING_MODEL").ok();
        let ai_embedding_device = config_env("AI_EMBEDDING_DEVICE").ok();
        let ai_ocr_device = config_env("AI_OCR_DEVICE").ok();
        let ai_index_require_idle = env_bool("AI_INDEX_REQUIRE_IDLE");
        let ai_index_idle_grace_seconds = config_env("AI_INDEX_IDLE_GRACE_SECONDS")
            .ok()
            .and_then(|s| s.parse().ok());
        let ai_index_max_image_pixels = config_env("AI_INDEX_MAX_IMAGE_PIXELS")
            .ok()
            .and_then(|s| s.parse().ok());
        let ai_index_video_frame_interval_seconds =
            config_env("AI_INDEX_VIDEO_FRAME_INTERVAL_SECONDS")
                .ok()
                .and_then(|s| s.parse::<u64>().ok())
                .filter(|value| *value > 0);
        let ai_index_batch_size = config_env("AI_INDEX_BATCH_SIZE")
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .filter(|value| *value > 0);
        let external_services = config_env("FS_EXTERNAL_SERVICES").ok();
        let ai_endpoints = config_env("AI_ENDPOINTS")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let ollama_chat_model = config_env("OLLAMA_CHAT_MODEL").ok();
        let ollama_vision_model = config_env("OLLAMA_VISION_MODEL").ok();
        let openai_chat_model = config_env("OPENAI_CHAT_MODEL").ok();
        let openai_vision_model = config_env("OPENAI_VISION_MODEL").ok();
        let openai_temperature = config_env("OPENAI_TEMPERATURE").ok();
        let photo_preview_max_edge = config_env("PHOTO_PREVIEW_MAX_EDGE")
            .ok()
            .and_then(|s| s.trim().parse::<u32>().ok());
        let photo_preview_webp_quality = config_env("PHOTO_PREVIEW_WEBP_QUALITY")
            .ok()
            .and_then(|s| s.trim().parse::<u8>().ok())
            .map(|value| value.clamp(1, 100));
        let photo_preview_video_crf = config_env("PHOTO_PREVIEW_VIDEO_CRF")
            .ok()
            .and_then(|s| s.trim().parse::<u8>().ok())
            .map(clamp_photo_preview_video_crf);
        let default_language = config_env("FS_DEFAULT_LANGUAGE").ok();
        let instance_name = config_env("FS_INSTANCE_NAME").ok();
        let api_port = config_env("FS_API_PORT")
            .ok()
            .and_then(|s| s.parse().ok());

        let oidc_issuer_url = config_env("FS_OIDC_ISSUER_URL").ok();
        let oidc_client_id = config_env("FS_OIDC_CLIENT_ID").ok();
        let oidc_client_secret = config_env("FS_OIDC_CLIENT_SECRET").ok();
        let oidc_redirect_url = config_env("FS_OIDC_REDIRECT_URL").ok();

        let backends = config_env("FS_BACKENDS")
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
                        owner_uid: None,
                        owner_gid: None,
                        acl: None,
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
            photo_semantic_search_enabled,
            photo_video_analysis_enabled,
            media_conversion_enabled,
            image_upscale_enabled,
            ai_chat_full_access_enabled,
            code_sandbox_enabled,
            ai_chat_ytdlp_enabled,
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
            ai_ocr_device,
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


/// Which part of the environment [`config_env`] shows: all of it, or one
/// side of the split between what the operator set and setup's defaults.
enum EnvView {
    Explicit(std::collections::HashSet<String>),
    Defaults(std::collections::HashSet<String>),
    #[cfg(test)]
    Values(std::collections::HashMap<String, String>),
}

thread_local! {
    static ENV_VIEW: std::cell::RefCell<Option<EnvView>> = const { std::cell::RefCell::new(None) };
}

fn with_env_view<T>(view: EnvView, read: impl FnOnce() -> T) -> T {
    ENV_VIEW.with(|current| *current.borrow_mut() = Some(view));
    let value = read();
    ENV_VIEW.with(|current| *current.borrow_mut() = None);
    value
}

/// `std::env::var`, through the view [`with_env_view`] set, if any.
fn config_env(name: &str) -> Result<String, std::env::VarError> {
    use std::env::VarError::NotPresent;
    ENV_VIEW.with(|view| match &*view.borrow() {
        Some(EnvView::Explicit(defaulted)) if defaulted.contains(name) => Err(NotPresent),
        Some(EnvView::Defaults(defaulted)) if !defaulted.contains(name) => Err(NotPresent),
        #[cfg(test)]
        Some(EnvView::Values(values)) => values.get(name).cloned().ok_or(NotPresent),
        _ => std::env::var(name),
    })
}

/// A boolean setting from the environment, read strictly: `true` / `false`
/// and the `1` / `0`, `yes` / `no`, `on` / `off` pairs, any case. Anything
/// else is ignored with a warning, as if unset — Rust's `bool::from_str` took
/// only lowercase `true` / `false`, and turned every other spelling into
/// "unset" without a word (PA-15).
fn env_bool(name: &str) -> Option<bool> {
    let value = config_env(name).ok()?;
    if value.trim().is_empty() {
        return None;
    }
    let parsed = crate::common::env::parse_bool(&value);
    if parsed.is_none() {
        tracing::warn!(name, value, "not a boolean; the setting is ignored (use true or false)");
    }
    parsed
}

impl Config {
    /// `overlay` wins wherever it has a value; everything else comes from
    /// `base`. Used at boot so an environment that is "complete" adds to the
    /// settings DB instead of replacing it: settings only the admin UI knows
    /// (model rows, api keys) used to vanish on every restart (W-25).
    /// Settings `overlay` sets to something other than what `base` holds —
    /// for a warning that the environment replaced a saved value (PA-16).
    /// Names only: values can be secrets.
    pub fn overridden_keys(base: &Config, overlay: &Config) -> Vec<String> {
        let base = serde_json::to_value(base).unwrap_or(serde_json::Value::Null);
        let top = serde_json::to_value(overlay).unwrap_or(serde_json::Value::Null);
        let (Some(base), Some(top)) = (base.as_object(), top.as_object()) else {
            return Vec::new();
        };
        top.iter()
            .filter(|(key, value)| {
                !value.is_null()
                    && !(key.as_str() == "mount_point" && value.as_str().is_some_and(|s| s.trim().is_empty()))
                    && base.get(key.as_str()).is_some_and(|saved| !saved.is_null() && saved != *value)
            })
            .map(|(key, _)| key.clone())
            .collect()
    }

    pub fn overlay(base: Config, overlay: Config) -> Config {
        let mut merged = serde_json::to_value(&base).unwrap_or(serde_json::Value::Null);
        let top = serde_json::to_value(&overlay).unwrap_or(serde_json::Value::Null);
        if let (Some(merged_map), Some(top_map)) = (merged.as_object_mut(), top.as_object()) {
            for (key, value) in top_map {
                let keep_base = value.is_null()
                    || (key == "mount_point" && value.as_str().is_some_and(|s| s.trim().is_empty()));
                if !keep_base {
                    merged_map.insert(key.clone(), value.clone());
                }
            }
        }
        serde_json::from_value(merged).unwrap_or(overlay)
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

    /// PA-115: a malformed row costs that row, not the table.
    #[test]
    fn one_malformed_row_does_not_drop_the_others() {
        let rows = parse_ai_endpoints(
            r#"[
                {"service":"ollama","url":"http://127.0.0.1:11434","group":"gpu1"},
                {"service":"openai","url":"https://api.openai.com/v1","group":"cloud","caption":"yes"},
                {"service":"yomitoku","url":"http://127.0.0.1:8601","group":"gpu1"}
            ]"#,
        );
        let services: Vec<&str> = rows.iter().map(|row| row.service.as_str()).collect();
        assert_eq!(services, ["ollama", "yomitoku"]);
        assert!(parse_ai_endpoints("not json").is_empty());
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
    fn llm_rows_get_ids_and_one_default_and_non_llm_rows_lose_model_fields() {
        let rows = parse_ai_endpoints(
            r#"[
                {"service":"ollama","url":"http://127.0.0.1:11434","group":"gpu1","model":" gemma4:e4b ","chat_default":true},
                {"service":"ollama","url":"http://127.0.0.1:11434","group":"gpu1","model":"llava:7b","caption":true,"chat_default":true},
                {"service":"openai","url":"http://127.0.0.1:8081/v1/","group":"gpu1","model":"qwen3-vl-2b","id":"my-row","label":" local vl ","temperature":" "},
                {"service":"ollama","url":"http://127.0.0.1:11434","group":"gpu1","chat_default":true},
                {"service":"whisper","url":"http://127.0.0.1:8604","group":"gpu1","model":"junk","caption":true,"chat_default":true,"id":"x"}
            ]"#,
        );
        assert_eq!(rows.len(), 5);
        assert_eq!(rows[0].model.as_deref(), Some("gemma4:e4b"));
        assert_eq!(
            rows[0].id.as_deref(),
            Some(derive_llm_row_id("ollama", "http://127.0.0.1:11434", "gemma4:e4b").as_str())
        );
        assert!(rows[0].chat_default);
        // The radio: the second claimant loses.
        assert!(!rows[1].chat_default);
        assert!(rows[1].caption);
        assert_ne!(rows[0].id, rows[1].id, "different models on one url are different rows");
        // A given id is kept; label trimmed; blank temperature kept as "" (= do not send).
        assert_eq!(rows[2].id.as_deref(), Some("my-row"));
        assert_eq!(rows[2].label.as_deref(), Some("local vl"));
        assert_eq!(rows[2].temperature.as_deref(), Some(""));
        // A model-less LLM row cannot be the default and gets no id.
        assert!(!rows[3].chat_default);
        assert_eq!(rows[3].id, None);
        // Non-LLM rows carry none of it.
        assert_eq!(rows[4].model, None);
        assert_eq!(rows[4].id, None);
        assert!(!rows[4].caption && !rows[4].chat_default);

        let models = llm_models(&rows);
        assert_eq!(models.len(), 3, "the model-less ollama row is not a model");
        assert_eq!(default_chat_model(&models).unwrap().model, "gemma4:e4b");
        assert_eq!(
            caption_models(&models)
                .iter()
                .map(|m| m.model.as_str())
                .collect::<Vec<_>>(),
            vec!["llava:7b"]
        );
        assert_eq!(models[0].label, "gemma4:e4b @ gpu1");
        assert_eq!(models[2].label, "local vl");
        assert_eq!(models[2].temperature, None, "blank = do not send");
        assert_eq!(models[0].temperature, Some(0.2));
        assert_eq!(find_llm_model(&models, "my-row").unwrap().model, "qwen3-vl-2b");
        assert!(find_llm_model(&models, "").is_none());
        // Serialization keeps the table compact: false flags are omitted.
        let json = serde_json::to_string(&rows).unwrap();
        assert_eq!(json.matches("\"caption\":true").count(), 1);
        assert!(!json.contains("\"caption\":false"));
    }

    #[test]
    fn derived_ids_are_stable_and_ignore_trailing_slashes() {
        let a = derive_llm_row_id("ollama", "http://h:11434/", "m");
        let b = derive_llm_row_id("Ollama", "http://h:11434", " m ");
        assert_eq!(a, b);
        assert_eq!(a.len(), 12);
        assert_ne!(a, derive_llm_row_id("ollama", "http://h:11434", "n"));
    }

    fn legacy(chat: LlmProvider, caption: LlmProvider) -> LegacyLlmSettings {
        LegacyLlmSettings {
            chat_provider: chat,
            caption_provider: caption,
            ollama_chat_model: "gemma4:e4b".to_string(),
            ollama_vision_model: "llava:7b".to_string(),
            openai_chat_model: "qwen3-vl-2b".to_string(),
            openai_vision_model: String::new(),
            openai_temperature: "0.2".to_string(),
        }
    }

    #[test]
    fn legacy_settings_become_model_rows_once() {
        let rows = parse_ai_endpoints(
            r#"[
                {"service":"ollama","url":"http://127.0.0.1:11434","group":"gpu1"},
                {"service":"openai","url":"http://127.0.0.1:8081/v1","group":"gpu1"},
                {"service":"whisper","url":"http://127.0.0.1:8604","group":"gpu1"}
            ]"#,
        );
        // Chat on openai, captions on ollama: the old two switches.
        let migrated = migrate_legacy_llm_rows(rows.clone(), &legacy(LlmProvider::OpenAi, LlmProvider::Ollama));
        let models = llm_models(&migrated);
        assert_eq!(
            models.iter().map(|m| (m.service.as_str(), m.model.as_str(), m.chat_default, m.caption)).collect::<Vec<_>>(),
            vec![
                ("ollama", "gemma4:e4b", false, false),
                ("ollama", "llava:7b", false, true),
                ("openai", "qwen3-vl-2b", true, false),
            ]
        );
        assert_eq!(migrated.len(), 4, "whisper row untouched");
        assert_eq!(migrated[3].service, "whisper");
        // Same vision and chat model: one row carrying both flags.
        let mut same = legacy(LlmProvider::Ollama, LlmProvider::Ollama);
        same.ollama_vision_model = "gemma4:e4b".to_string();
        let one = llm_models(&migrate_legacy_llm_rows(rows.clone(), &same));
        assert_eq!(one[0].model, "gemma4:e4b");
        assert!(one[0].chat_default && one[0].caption);
        assert_eq!(one.iter().filter(|m| m.service == "ollama").count(), 1);
        // No vision model at all (the default): the chat model captions too,
        // so the table stays one row per service instead of growing a second
        // row for a model the admin never asked for.
        let mut blank = legacy(LlmProvider::Ollama, LlmProvider::Ollama);
        blank.ollama_vision_model = String::new();
        let one = llm_models(&migrate_legacy_llm_rows(rows.clone(), &blank));
        assert_eq!(one[0].model, "gemma4:e4b");
        assert!(one[0].chat_default && one[0].caption);
        assert_eq!(one.iter().filter(|m| m.service == "ollama").count(), 1);
        // Idempotent: a table with models is left alone.
        let again = migrate_legacy_llm_rows(migrated.clone(), &legacy(LlmProvider::Ollama, LlmProvider::OpenAi));
        assert_eq!(again, migrated);
        // Only the first row of a provider inherits the flags.
        let two_ollama = parse_ai_endpoints(
            r#"[
                {"service":"ollama","url":"http://a:11434","group":"gpu1"},
                {"service":"ollama","url":"http://b:11434","group":"remote1"}
            ]"#,
        );
        let models = llm_models(&migrate_legacy_llm_rows(two_ollama, &legacy(LlmProvider::Ollama, LlmProvider::Ollama)));
        assert_eq!(models.iter().filter(|m| m.chat_default).count(), 1);
        assert_eq!(models.iter().filter(|m| m.caption).count(), 1);
        assert!(models.iter().all(|m| m.url == "http://a:11434" || !(m.chat_default || m.caption)));
    }

    #[test]
    fn overlay_keeps_db_values_the_environment_does_not_mention() {
        let stored = Config {
            mount_point: "/mnt/db".to_string(),
            ai_endpoints: Some("[{\"service\":\"openai\",\"url\":\"http://x/v1\",\"group\":\"cloud\"}]".to_string()),
            ollama_chat_model: Some("from-db".to_string()),
            api_port: Some(3000),
            ..Config::default()
        };
        let env = Config {
            mount_point: "/mnt/env".to_string(),
            ollama_chat_model: Some("from-env".to_string()),
            default_language: Some("en".to_string()),
            ..Config::default()
        };
        let merged = Config::overlay(stored, env);
        assert_eq!(merged.mount_point, "/mnt/env");
        assert_eq!(merged.ollama_chat_model.as_deref(), Some("from-env"));
        assert_eq!(merged.default_language.as_deref(), Some("en"));
        assert!(merged.ai_endpoints.as_deref().unwrap().contains("http://x/v1"));
        assert_eq!(merged.api_port, Some(3000));
        // An empty env mount point does not wipe the stored one.
        let blank_env = Config::default();
        let kept = Config::overlay(Config { mount_point: "/mnt/db".to_string(), ..Config::default() }, blank_env);
        assert_eq!(kept.mount_point, "/mnt/db");
    }

    /// A hosted API cannot be asked for its window, so the row says it; a
    /// row without one (or with 0) leaves the chat's ring hidden.
    #[test]
    fn an_llm_row_carries_its_stated_context_length() {
        let rows: Vec<AiEndpoint> = serde_json::from_str(
            r#"[{"service":"openai","url":"https://x/v1","group":"cloud","model":"m","context_length":128000},
                {"service":"openai","url":"https://y/v1","group":"cloud","model":"n","context_length":0},
                {"service":"openai","url":"https://z/v1","group":"cloud","model":"o"}]"#,
        )
        .unwrap();
        let models = llm_models(&rows);
        assert_eq!(models[0].context_length, Some(128000));
        assert_eq!(models[1].context_length, None);
        assert_eq!(models[2].context_length, None);
        assert_eq!(models[0].to_endpoint().context_length, Some(128000));
        let saved = serde_json::to_value(&rows[2]).unwrap();
        assert!(saved.get("context_length").is_none(), "an unset window is not written back");
    }

    #[test]
    fn bearer_token_is_only_ever_for_openai_rows() {
        crate::common::env::set_for_test("OPENAI_API_KEY", Some("env-key"));
        let with_key = AiEndpoint {
            api_key: Some("row-key".to_string()),
            ..AiEndpoint::new("openai", "https://x/v1", "cloud")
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

#[cfg(test)]
mod env_layering_tests {
    use super::*;
    use std::collections::HashMap;

    fn from(values: &[(&str, &str)]) -> Result<Config, Box<dyn std::error::Error>> {
        let values: HashMap<String, String> =
            values.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        with_env_view(EnvView::Values(values), Config::load_from_env)
    }

    /// PA-15: the usual spellings of a boolean are read as one; a typo in
    /// FS_AUTH_ENABLED is an error, not no-auth mode; a typo elsewhere is
    /// ignored rather than read as false.
    #[test]
    fn booleans_are_read_strictly() {
        for (value, expected) in [("1", true), ("yes", true), ("True", true), (" on ", true), ("0", false), ("No", false), ("OFF", false)] {
            assert_eq!(crate::common::env::parse_bool(value), Some(expected), "{value}");
        }
        assert_eq!(crate::common::env::parse_bool("enabled"), None);
        assert_eq!(from(&[("FS_AUTH_ENABLED", "1")]).unwrap().auth_enabled, Some(true));
        assert_eq!(from(&[("FS_AUTH_ENABLED", "")]).unwrap().auth_enabled, None);
        assert!(from(&[("FS_AUTH_ENABLED", "ture")]).is_err());
        let config = from(&[("FS_ALLOW_SHARING", "nope"), ("FS_ALLOW_PUBLISHING", "FALSE")]).unwrap();
        assert_eq!((config.allow_sharing, config.allow_publishing), (None, Some(false)));
    }

    /// SD-49: whatever setup listed as a default, the authentication switch is
    /// read as the operator's, so it wins over the value saved from the screen.
    #[test]
    fn the_authentication_switch_is_never_a_default() {
        let listed = "FS_ALLOW_SHARING FS_AUTH_ENABLED  FS_ALLOW_PUBLISHING";
        let defaulted = defaulted_names(Some(listed));
        assert!(!defaulted.contains("FS_AUTH_ENABLED"));
        assert!(defaulted.contains("FS_ALLOW_SHARING") && defaulted.contains("FS_ALLOW_PUBLISHING"));
        assert!(defaulted_names(None).is_empty());
        let stored = Config { auth_enabled: Some(false), ..Config::default() };
        let explicit = from(&[("FS_AUTH_ENABLED", "true")]).unwrap();
        let merged = Config::overlay(Config::overlay(Config::default(), stored.clone()), explicit.clone());
        assert_eq!(merged.auth_enabled, Some(true));
        assert_eq!(Config::overridden_keys(&stored, &explicit), ["auth_enabled"]);
    }

    /// PA-16: setup's defaults fill what the settings DB lacks, but no longer
    /// replace what the admin saved; a value the operator set still wins,
    /// and is reported.
    #[test]
    fn defaults_fill_and_explicit_values_win() {
        let stored = Config {
            external_services: Some(r#"{"enabled":false}"#.to_string()),
            allow_sharing: Some(false),
            ..Config::default()
        };
        let defaults = from(&[
            ("FS_EXTERNAL_SERVICES", ""),
            ("FS_ALLOW_SHARING", "true"),
            ("FS_ALLOW_PUBLISHING", "true"),
        ])
        .unwrap();
        let explicit = from(&[("FS_ALLOW_SHARING", "true")]).unwrap();
        let merged = Config::overlay(Config::overlay(defaults, stored.clone()), explicit.clone());
        assert_eq!(merged.external_services.as_deref(), Some(r#"{"enabled":false}"#));
        assert_eq!(merged.allow_publishing, Some(true), "a default fills a gap");
        assert_eq!(merged.allow_sharing, Some(true), "the operator's value wins");
        assert_eq!(Config::overridden_keys(&stored, &explicit), ["allow_sharing"]);
    }
}

#[cfg(test)]
mod row_reach_tests {
    use super::*;

    /// security-review-2026-10-06.md SR-25 / SR-45: where a row sends what
    /// the chat gives it.
    #[test]
    fn a_rows_url_says_where_it_is() {
        for (url, reach) in [
            ("http://127.0.0.1:11434", RowReach::ThisMachine),
            ("http://localhost:8080/v1", RowReach::ThisMachine),
            ("http://[::1]:11434", RowReach::ThisMachine),
            ("http://100.119.12.1:11434", RowReach::OtherNode),
            ("http://192.168.5.4:28090/ollama", RowReach::OtherNode),
            ("http://gpu-box:11434", RowReach::OtherNode),
            ("http://gpu.tail1234.ts.net:28090/ollama", RowReach::OtherNode),
            ("http://ai.lan:11434", RowReach::OtherNode),
            ("https://api.openai.com/v1", RowReach::HostedApi),
            ("https://8.8.8.8/v1", RowReach::HostedApi),
            ("not a url", RowReach::HostedApi),
        ] {
            assert_eq!(row_reach(url), reach, "{url}");
        }
    }
}
