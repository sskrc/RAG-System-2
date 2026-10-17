import { DEFAULT_PUBLIC_SETTINGS } from './settings.generated';
import type { Permission, PublicSettings, Settings } from './settings.generated';

// The settings' types are made from the backend's table (common/settings.rs):
// a field there is a field here, and a test fails until this file's source is
// written again (architecture-review-settings-2026-10-17.md).
export type {
  BackendConfig,
  BackendType,
  PublicSettings,
  SettingError,
  Settings,
  StoragePool,
} from './settings.generated';

/** What an ACL entry grants (the backend's `Permission`). */
export type BackendPermission = Permission;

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
   * click before it goes to this row (security-review-fixes-2026-10-06.md SR-25).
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

/**
 * The settings as the form holds them: every setting, and, on the setup
 * page, whether the server has an OIDC client secret (the page is not sent
 * the secret itself).
 */
export type UnifiedConfig = Settings & { oidc_client_secret_configured?: boolean };

/** The public rows of the settings: what the page knows before anyone signs in. */
export type ShellConfig = PublicSettings;

/** What the server sent, over the defaults of the rows it left out. */
export const normalizeShellConfig = (raw: Partial<ShellConfig> | null | undefined): ShellConfig => ({
  ...DEFAULT_PUBLIC_SETTINGS,
  ...raw,
});

export const defaultShellConfig = (): ShellConfig => ({ ...DEFAULT_PUBLIC_SETTINGS });
