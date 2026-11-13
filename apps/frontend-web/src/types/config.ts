import { DEFAULT_PUBLIC_SETTINGS } from './settings.generated';
import type { Permission, PublicSettings, SecretSettingKey, Settings } from './settings.generated';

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

/**
 * The settings as the form holds them: every setting, and, on the setup
 * page, the secret rows the server holds something of that the page is not
 * sent (`configured_secrets`: a key, the path of the chat server's address).
 */
export type UnifiedConfig = Settings & { configured_secrets?: SecretSettingKey[] };

/** Whether the setup page was told that the server holds `key`, which it was not sent. */
export const isConfiguredSecret = (config: UnifiedConfig, key: SecretSettingKey): boolean =>
    config.configured_secrets?.includes(key) ?? false;

/** The public rows of the settings: what the page knows before anyone signs in. */
export type ShellConfig = PublicSettings;

/** What the server sent, over the defaults of the rows it left out. */
export const normalizeShellConfig = (raw: Partial<ShellConfig> | null | undefined): ShellConfig => ({
  ...DEFAULT_PUBLIC_SETTINGS,
  ...raw,
});

export const defaultShellConfig = (): ShellConfig => ({ ...DEFAULT_PUBLIC_SETTINGS });
