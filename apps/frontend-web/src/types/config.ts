import { DEFAULT_EXTERNAL_SERVICES } from '../config/externalServices';
import { api } from '../lib/api';

export type BackendType = 'object' | 'fs' | 'gdrive';

export interface StoragePool {
  path: string;
  group: string;
}

/** What an ACL entry grants (the backend's `Permission`). */
export type BackendPermission = 'Read' | 'Write' | 'Delete' | 'Execute' | 'Admin';

export interface BackendConfig {
  name: string;
  backend_type: BackendType;
  path?: string;
  db_connection?: string;
  storage_pools?: StoragePool[];
  google_client_id?: string;
  google_client_secret?: string;
  google_refresh_token?: string;
  google_root_folder_id?: string;
  google_shared_drive_id?: string;
  google_cache_dir?: string;
  /**
   * `fs` and `gdrive` keep no owner or ACL per entry: every entry has these.
   * Unset, the backend is root's with an empty ACL, so only admins see it
   * (security-review-2026-10-06.md SR-17).
   */
  owner_uid?: number | null;
  owner_gid?: number | null;
  /** uid (or `*`) to what it may do. */
  acl?: Record<string, BackendPermission[]> | null;
}

export interface AiEndpointEntry {
  service: string;
  url: string;
  group: string;
  /** Bearer key for `openai` rows only (cloud APIs, llama-server --api-key). */
  api_key?: string;
  /** LLM rows (ollama / openai): the one model this row serves. One row per model. */
  model?: string;
  /** LLM rows: stable id the chat switcher refers to (generated on add). */
  id?: string;
  /** LLM rows: display name; empty = `model @ host`. */
  label?: string;
  /** LLM rows: use for RAG index captions (several rows may be checked). */
  caption?: boolean;
  /** LLM rows: the chat default (exactly one row). */
  chat_default?: boolean;
  /** openai rows: temperature as text; '' = do not send the field. */
  temperature?: string;
  /** openai rows: context window in tokens, for hosted APIs that report none. */
  context_length?: number;
  /**
   * LLM rows: whether what the chat's read tools return waits for the user's
   * click before it goes to this row (security-review-2026-10-06.md SR-25).
   * Absent = the server decides: on for a row on another node.
   */
  confirm_reads?: boolean;
}

/** Rows that carry a model: the chat / caption LLMs. */
export const isLlmService = (service: string): boolean => service === 'ollama' || service === 'openai';

/**
 * `openai` is any OpenAI-compatible `/chat/completions` server (llama-server,
 * OpenAI, the Gemini / Anthropic compatibility layers). Mirrors
 * `AI_ENDPOINT_SERVICES` in the backend's common/config.rs.
 */
export const AI_ENDPOINT_SERVICES = ['ollama', 'openai', 'whisper', 'yomitoku', 'face', 'clip'] as const;

export const parseAiEndpoints = (spec: string | undefined): AiEndpointEntry[] => {
  try {
    const parsed = JSON.parse(spec || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry) => entry && typeof entry === 'object')
      .map((entry) => {
        const row: AiEndpointEntry = {
          service: String(entry.service || '').toLowerCase(),
          url: String(entry.url || ''),
          group: String(entry.group || ''),
        };
        // Preserve every optional field on round trips; dropping one here
        // would wipe it on the next unrelated save of the form.
        if (typeof entry.api_key === 'string' && entry.api_key.length > 0) row.api_key = entry.api_key;
        if (typeof entry.model === 'string' && entry.model.length > 0) row.model = entry.model;
        if (typeof entry.id === 'string' && entry.id.length > 0) row.id = entry.id;
        if (typeof entry.label === 'string' && entry.label.length > 0) row.label = entry.label;
        if (entry.caption === true) row.caption = true;
        if (entry.chat_default === true) row.chat_default = true;
        if (typeof entry.temperature === 'string') row.temperature = entry.temperature;
        if (typeof entry.context_length === 'number' && entry.context_length > 0) {
          row.context_length = Math.floor(entry.context_length);
        }
        if (typeof entry.confirm_reads === 'boolean') row.confirm_reads = entry.confirm_reads;
        return row;
      });
  } catch {
    return [];
  }
};

export interface UnifiedConfig {
  mount_point: string;
  auth_enabled: boolean;
  allow_sharing: boolean;
  allow_publishing: boolean;
  photo_explorer_enabled: boolean;
  photo_face_detection_enabled: boolean;
  photo_derivative_generation_enabled: boolean;
  photo_heic_high_quality_enabled: boolean;
  photo_similarity_detection_enabled: boolean;
  photo_semantic_search_enabled: boolean;
  photo_video_analysis_enabled: boolean;
  media_conversion_enabled: boolean;
  image_upscale_enabled: boolean;
  ai_chat_full_access_enabled: boolean;
  code_sandbox_enabled: boolean;
  ai_chat_ytdlp_enabled: boolean;
  api_port: number;
  ai_processing_enabled: boolean;
  image_ai_processing_enabled: boolean;
  yomitoku_ocr_enabled: boolean;
  whisper_transcription_enabled: boolean;
  /** FUSE audit level: 'off' | 'write' | 'all' (applies live). */
  audit_level: string;
  /** AI_OCR_DEVICE: where YomiToku runs ('auto' | 'cpu' | 'cuda:<n>'). Reaches the worker through worker-config. */
  ai_ocr_device: string;
  ai_index_require_idle: boolean;
  ai_index_idle_grace_seconds: number;
  ai_index_max_image_pixels: number;
  ai_index_video_frame_interval_seconds: number;
  ai_index_batch_size: number;
  ai_endpoints: string;
  /**
   * JSON blob: which third-party hosts the viewers may contact and at what
   * URL. Shaped by `config/externalServices.ts`; kept as a string here so the
   * whole thing is one setting rather than five.
   */
  external_services: string;
  /** 'ollama' | 'openai' — which API family serves chat / indexing captions. */
  ai_chat_provider: string;
  ai_caption_provider: string;
  ollama_chat_model: string;
  ollama_vision_model: string;
  /** OpenAI-compatible provider. Empty vision model = chat model; empty temperature = not sent. */
  openai_chat_model: string;
  openai_vision_model: string;
  openai_temperature: string;
  photo_preview_max_edge: number;
  photo_preview_webp_quality: number;
  photo_preview_video_crf: number;
  default_language: string;
  instance_name: string;
  oidc_issuer_url: string;
  oidc_client_id: string;
  oidc_client_secret: string;
  /** Setup defaults only: a secret is configured server-side (the value itself is never sent). */
  oidc_client_secret_configured?: boolean;
  oidc_redirect_url: string;
  backends: BackendConfig[];
}

export interface ShellConfig {
  /**
   * JSON blob describing which third-party hosts the viewers may contact.
   * Parsed by `config/externalServices.ts` — kept as the raw string here so
   * this module stays a plain wire-shape declaration.
   */
  external_services: string;
  default_language: string;
  instance_name: string;
  allow_sharing: boolean;
  allow_publishing: boolean;
  photo_explorer_enabled: boolean;
  photo_derivative_generation_enabled: boolean;
  photo_heic_high_quality_enabled: boolean;
  ai_processing_enabled: boolean;
  media_conversion_enabled: boolean;
  image_upscale_enabled: boolean;
  ai_chat_full_access_enabled: boolean;
  code_sandbox_enabled: boolean;
  has_object_backend: boolean;
}

const browserOrigin = () => (
  typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'http://127.0.0.1:3000'
);

// The backend's AppConfig::default() is the source of these values; a Rust
// test (common/app_config.rs) fails when a literal here drifts from it
// (rag-score-threshold-2026-10-13.md).
export const defaultUnifiedConfig = (lang: string): UnifiedConfig => ({
  mount_point: '/mnt/rag',
  auth_enabled: false,
  allow_sharing: true,
  allow_publishing: true,
  photo_explorer_enabled: true,
  photo_face_detection_enabled: true,
  photo_derivative_generation_enabled: true,
  photo_heic_high_quality_enabled: true,
  photo_similarity_detection_enabled: true,
  photo_semantic_search_enabled: true,
  photo_video_analysis_enabled: true,
  media_conversion_enabled: true,
  image_upscale_enabled: true,
  ai_chat_full_access_enabled: true,
  code_sandbox_enabled: false,
  ai_chat_ytdlp_enabled: true,
  api_port: 3000,
  ai_processing_enabled: true,
  image_ai_processing_enabled: true,
  yomitoku_ocr_enabled: true,
  whisper_transcription_enabled: true,
  audit_level: 'write',
  ai_ocr_device: 'auto',
  ai_index_require_idle: true,
  ai_index_idle_grace_seconds: 30,
  ai_index_max_image_pixels: 1536 * 1024,
  ai_index_video_frame_interval_seconds: 60,
  ai_index_batch_size: 128,
  ai_endpoints: JSON.stringify([
    { service: 'ollama', url: 'http://127.0.0.1:11434', group: 'gpu1' },
    { service: 'whisper', url: 'http://127.0.0.1:8604', group: 'gpu1' },
    { service: 'yomitoku', url: 'http://127.0.0.1:8601', group: 'gpu1' },
    { service: 'face', url: 'http://127.0.0.1:8602', group: 'gpu1' },
    { service: 'clip', url: 'http://127.0.0.1:8603', group: 'gpu1' },
  ]),
  external_services: JSON.stringify(DEFAULT_EXTERNAL_SERVICES),
  ai_chat_provider: 'ollama',
  ai_caption_provider: 'ollama',
  ollama_chat_model: 'gemma4:e4b',
  ollama_vision_model: '',
  openai_chat_model: '',
  openai_vision_model: '',
  openai_temperature: '0.2',
  photo_preview_max_edge: 1280,
  photo_preview_webp_quality: 80,
  photo_preview_video_crf: 63,
  default_language: lang || 'ja',
  instance_name: 'RAG-System',
  oidc_issuer_url: '',
  oidc_client_id: '',
  oidc_client_secret: '',
  oidc_redirect_url: `${browserOrigin()}${api.authCallback()}`,
  backends: [
    {
      name: 'Default',
      backend_type: 'object',
      db_connection: '/srv/rag-data/metadata/metadata.db',
      storage_pools: [{ path: '/srv/rag-data/files', group: 'default' }],
    },
  ],
});

export const normalizeConfig = (raw: Partial<UnifiedConfig> | null | undefined, lang: string): UnifiedConfig => {
  const base = defaultUnifiedConfig(lang);
  if (!raw) return base;

  const backends = Array.isArray(raw.backends) && raw.backends.length > 0 ? raw.backends : base.backends;
  return {
    ...base,
    ...raw,
    backends: backends.map((backend) => ({
      ...backend,
      backend_type: backend.backend_type === 'fs' || backend.backend_type === 'gdrive' ? backend.backend_type : 'object',
      db_connection: backend.db_connection || 'metadata.db',
      storage_pools: backend.storage_pools || [],
      google_root_folder_id: backend.google_root_folder_id || 'root',
    })),
  };
};

export const defaultShellConfig = (lang: string): ShellConfig => ({
  external_services: '',
  default_language: lang || 'ja',
  instance_name: 'RAG-System',
  allow_sharing: true,
  allow_publishing: true,
  photo_explorer_enabled: true,
  photo_derivative_generation_enabled: true,
  photo_heic_high_quality_enabled: true,
  ai_processing_enabled: true,
  media_conversion_enabled: true,
  image_upscale_enabled: true,
  ai_chat_full_access_enabled: true,
  code_sandbox_enabled: false,
  has_object_backend: true,
});

export const normalizeShellConfig = (
  raw: Partial<ShellConfig> | null | undefined,
  lang: string,
): ShellConfig => {
  const base = defaultShellConfig(lang);
  if (!raw) return base;

  return {
    ...base,
    ...raw,
  };
};

export const parseBackendsMaybeString = (value: unknown): BackendConfig[] | undefined => {
  if (Array.isArray(value)) return value as BackendConfig[];
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as BackendConfig[]) : undefined;
  } catch {
    return undefined;
  }
};
