import { DEFAULT_PUBLIC_SETTINGS } from './settings.generated';
import type { Permission, PublicSettings, Settings } from './settings.generated';

// The settings' types are made from the backend's table (common/settings.rs):
// a field there is a field here, and a test fails until this file's source is
// written again (architecture-review-settings-2026-10-17.md).
export type {
  AiEndpoint,
  BackendConfig,
  BackendType,
  PublicSettings,
  SettingError,
  Settings,
  StoragePool,
} from './settings.generated';

/** What an ACL entry grants (the backend's `Permission`). */
export type BackendPermission = Permission;

/** Rows that carry a model: the chat / caption LLMs. */
export const isLlmService = (service: string): boolean => service === 'ollama' || service === 'openai' || service === 'anthropic';

/** LLM rows of a hosted API: they take an API key, and default to the `cloud` group. */
export const isHostedLlmService = (service: string): boolean => service === 'openai' || service === 'anthropic';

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
