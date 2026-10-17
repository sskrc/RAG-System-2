// Made from apps/backend-rs/src/common/settings.rs by its test
// `the_frontend_types_are_generated_from_the_settings`. Not to be edited:
// run `RAG_WRITE_GENERATED=1 cargo test --lib -- the_frontend_types` and commit it.

export type Language = "ja" | "en";

export type AuditLevel = "off" | "write" | "all";

export type Permission = "Read" | "Write" | "Delete" | "Admin" | "Execute";

export type BackendType = "object" | "fs" | "gdrive";

export type StoragePool = { path: string, group: string, };

export type BackendConfig = { name: string, backend_type: BackendType, 
/**
 * The host folder (`fs`).
 */
path?: string | null, 
/**
 * The pools (`object`).
 */
storage_pools?: Array<StoragePool> | null, 
/**
 * The OAuth client (`gdrive`).
 */
google_client_id?: string | null, 
/**
 * The OAuth client's secret (`gdrive`).
 */
google_client_secret?: string | null, 
/**
 * The refresh token of the sign-in (`gdrive`).
 */
google_refresh_token?: string | null, 
/**
 * The folder mounted (`gdrive`); `root` when unset.
 */
google_root_folder_id?: string | null, 
/**
 * A shared drive to mount from (`gdrive`).
 */
google_shared_drive_id?: string | null, 
/**
 * Where the downloaded copies are kept (`gdrive`).
 */
google_cache_dir?: string | null, 
/**
 * For "gdrive": how many GiB the downloaded copies may take (10 when
 * unset); the least recently read go first.
 */
google_cache_max_gb?: number | null, 
/**
 * For "fs" and "gdrive", which keep no owner or ACL per entry: the owner
 * every entry has (default root, uid 0) and its group (default the
 * owner's uid).
 */
owner_uid?: number | null, owner_gid?: number | null, 
/**
 * For "fs" and "gdrive": the ACL every entry carries, uid (or "*") to
 * permissions. Unset, nobody but the owner and admins may see the
 * backend (`storage::backend_access`, security-review-2026-10-06.md
 * SR-17).
 */
acl?: { [key in string]: Array<Permission> } | null, };

export type Settings = { 
/**
 * Where the files are mounted.
 */
mount_point: string, 
/**
 * The port of the API (inside the container).
 */
api_port: number, 
/**
 * Sign-in with OIDC. Off is the development mode: every request is the
 * operator (`FS_NO_AUTH_UID`).
 */
auth_enabled: boolean, allow_sharing: boolean, allow_publishing: boolean, photo_explorer_enabled: boolean, photo_face_detection_enabled: boolean, photo_derivative_generation_enabled: boolean, photo_heic_high_quality_enabled: boolean, photo_similarity_detection_enabled: boolean, photo_semantic_search_enabled: boolean, photo_video_analysis_enabled: boolean, media_conversion_enabled: boolean, image_upscale_enabled: boolean, 
/**
 * Whether users may switch the chat composer to "full access"
 * (chat-agent-upgrade-2026-09-20.md).
 */
ai_chat_full_access_enabled: boolean, 
/**
 * `run_code`: model-written Python in a throwaway container
 * (chat-code-execution-2026-09-24.md). Off unless an admin turns it on.
 */
code_sandbox_enabled: boolean, 
/**
 * The chat's yt-dlp tools (security-review-2026-10-06.md SR-4). Off
 * takes them out of the tool list; on, every call still waits for the
 * user's click.
 */
ai_chat_ytdlp_enabled: boolean, ai_processing_enabled: boolean, image_ai_processing_enabled: boolean, yomitoku_ocr_enabled: boolean, whisper_transcription_enabled: boolean, 
/**
 * Which operations of the mount are written to the audit log.
 */
audit_level: AuditLevel, 
/**
 * Where YomiToku runs: `auto`, `cpu` or `cuda:<n>`.
 */
ai_ocr_device: string, ai_index_require_idle: boolean, ai_index_idle_grace_seconds: number, ai_index_max_image_pixels: number, ai_index_video_frame_interval_seconds: number, ai_index_batch_size: number, 
/**
 * The AI endpoint table (JSON rows; `common::config::AiEndpoint`).
 */
ai_endpoints: string, 
/**
 * The third-party hosts the web UI may contact, and the backend's
 * reverse geocoder (JSON; `default_external_services_json`).
 */
external_services: string, photo_preview_max_edge: number, photo_preview_webp_quality: number, 
/**
 * The video preview's CRF, on libvpx-vp9's scale: larger is smaller and
 * blurrier.
 */
photo_preview_video_crf: number, default_language: Language, instance_name: string, 
/**
 * Empty = not configured (the OIDC rows).
 */
oidc_issuer_url: string, oidc_client_id: string, oidc_client_secret: string, oidc_redirect_url: string, 
/**
 * The native store with its pools, and the mounts of host folders and
 * Google Drive folders.
 */
backends: Array<BackendConfig>, };

export type Invalid = { "code": "at_least", min: number, } | { "code": "between", min: number, max: number, } | { "code": "required" } | { "code": "not_absolute" } | { "code": "malformed" } | { "code": "one_root_mount" } | { "code": "not_a_uid" } | { "code": "set_at_setup" };

export type SettingError = { field: string, } & ({ "code": "at_least", min: number, } | { "code": "between", min: number, max: number, } | { "code": "required" } | { "code": "not_absolute" } | { "code": "malformed" } | { "code": "one_root_mount" } | { "code": "not_a_uid" } | { "code": "set_at_setup" });

/** The rows the public shell configuration carries. */
export type PublicSettingKey = 'allow_sharing' | 'allow_publishing' | 'photo_explorer_enabled' | 'photo_derivative_generation_enabled' | 'photo_heic_high_quality_enabled' | 'media_conversion_enabled' | 'image_upscale_enabled' | 'ai_chat_full_access_enabled' | 'code_sandbox_enabled' | 'ai_processing_enabled' | 'external_services' | 'default_language' | 'instance_name';

export type PublicSettings = Pick<Settings, PublicSettingKey>;

/** The rows the setup page leaves out (it names them in `configured_secrets`). */
export type SecretSettingKey = 'oidc_client_secret' | 'backends';

/** The rows the setup sets: the settings screen sends them back unchanged. */
export type BootSettingKey = 'mount_point' | 'api_port';

/** The public rows' defaults, for the page before the server has answered. */
export const DEFAULT_PUBLIC_SETTINGS: PublicSettings = {
  "ai_chat_full_access_enabled": true,
  "ai_processing_enabled": true,
  "allow_publishing": true,
  "allow_sharing": true,
  "code_sandbox_enabled": false,
  "default_language": "ja",
  "external_services": "{\"drawioUrl\":\"https://embed.diagrams.net\",\"enabled\":true,\"geocodingUrl\":\"https://nominatim.openstreetmap.org/reverse\",\"mapTileAttribution\":\"&copy; <a href=\\\"https://www.openstreetmap.org/copyright\\\" target=\\\"_blank\\\" rel=\\\"noreferrer\\\">OpenStreetMap</a> contributors\",\"mapTileUrl\":\"https://tile.openstreetmap.org/{z}/{x}/{y}.png\",\"plantumlUrl\":\"https://www.plantuml.com/plantuml/svg/\",\"soundfontUrl\":\"https://surikov.github.io/webaudiofontdata/sound/\"}",
  "image_upscale_enabled": true,
  "instance_name": "RAG-System",
  "media_conversion_enabled": true,
  "photo_derivative_generation_enabled": true,
  "photo_explorer_enabled": true,
  "photo_heic_high_quality_enabled": true
};

/** Every setting at its default, the native store in the setup's data directory: where tests start. */
export const EXAMPLE_SETTINGS: Settings = {
  "mount_point": "/mnt/rag",
  "api_port": 3000,
  "auth_enabled": false,
  "allow_sharing": true,
  "allow_publishing": true,
  "photo_explorer_enabled": true,
  "photo_face_detection_enabled": true,
  "photo_derivative_generation_enabled": true,
  "photo_heic_high_quality_enabled": true,
  "photo_similarity_detection_enabled": true,
  "photo_semantic_search_enabled": true,
  "photo_video_analysis_enabled": true,
  "media_conversion_enabled": true,
  "image_upscale_enabled": true,
  "ai_chat_full_access_enabled": true,
  "code_sandbox_enabled": false,
  "ai_chat_ytdlp_enabled": true,
  "ai_processing_enabled": true,
  "image_ai_processing_enabled": true,
  "yomitoku_ocr_enabled": true,
  "whisper_transcription_enabled": true,
  "audit_level": "write",
  "ai_ocr_device": "auto",
  "ai_index_require_idle": true,
  "ai_index_idle_grace_seconds": 30,
  "ai_index_max_image_pixels": 1572864,
  "ai_index_video_frame_interval_seconds": 60,
  "ai_index_batch_size": 128,
  "ai_endpoints": "[{\"service\":\"ollama\",\"url\":\"http://127.0.0.1:11434\",\"group\":\"gpu1\",\"model\":\"gemma4:e4b\",\"id\":\"6600b5867acd\",\"caption\":true,\"chat_default\":true},{\"service\":\"whisper\",\"url\":\"http://127.0.0.1:8604\",\"group\":\"gpu1\"},{\"service\":\"yomitoku\",\"url\":\"http://127.0.0.1:8601\",\"group\":\"gpu1\"},{\"service\":\"face\",\"url\":\"http://127.0.0.1:8602\",\"group\":\"gpu1\"},{\"service\":\"clip\",\"url\":\"http://127.0.0.1:8603\",\"group\":\"gpu1\"}]",
  "external_services": "{\"drawioUrl\":\"https://embed.diagrams.net\",\"enabled\":true,\"geocodingUrl\":\"https://nominatim.openstreetmap.org/reverse\",\"mapTileAttribution\":\"&copy; <a href=\\\"https://www.openstreetmap.org/copyright\\\" target=\\\"_blank\\\" rel=\\\"noreferrer\\\">OpenStreetMap</a> contributors\",\"mapTileUrl\":\"https://tile.openstreetmap.org/{z}/{x}/{y}.png\",\"plantumlUrl\":\"https://www.plantuml.com/plantuml/svg/\",\"soundfontUrl\":\"https://surikov.github.io/webaudiofontdata/sound/\"}",
  "photo_preview_max_edge": 1280,
  "photo_preview_webp_quality": 80,
  "photo_preview_video_crf": 63,
  "default_language": "ja",
  "instance_name": "RAG-System",
  "oidc_issuer_url": "",
  "oidc_client_id": "",
  "oidc_client_secret": "",
  "oidc_redirect_url": "",
  "backends": [
    {
      "name": "",
      "backend_type": "object",
      "storage_pools": [
        {
          "path": "/srv/rag-data/files",
          "group": "default"
        }
      ]
    }
  ]
};
