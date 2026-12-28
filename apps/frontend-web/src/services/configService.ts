import type { TFunction } from 'i18next';
import { apiClient, apiPost, errorStatus, isApiError, apiUrl, routes } from '../lib/api';
import type { ApiRequestConfig } from '../lib/api';
import type { SettingError, Settings, UnifiedConfig } from '../types/config';
import { trimExternalServices } from '../config/externalServices';

export interface GoogleDriveOAuthStartRequest {
  client_id: string;
  client_secret: string;
  backend_name?: string;
  redirect_uri?: string;
}

export interface GoogleDriveOAuthStartResponse {
  auth_url: string;
  redirect_uri: string;
}

export interface UploadFaviconResponse {
  updated_at_ms: number;
}

/**
 * The one-time setup token (SR-7). The backend writes it to a root-only file
 * when the setup server starts and refuses every change without it; the
 * wizard asks for it and hands it here.
 */
let setupToken = '';

export const setSetupToken = (token: string): void => {
  setupToken = token.trim();
};

const setupTokenConfig = (): ApiRequestConfig => ({
  headers: { 'X-Setup-Token': setupToken },
  // A wrong token is the form's error, not a session that ended.
  skipAuthRedirect: true,
});

export const uploadFavicon = async (file: File, mode: 'bootstrap' | 'runtime'): Promise<UploadFaviconResponse> => {
  const formData = new FormData();
  formData.append('file', file);

  if (mode === 'bootstrap') {
    const { data } = await apiPost<UploadFaviconResponse>(apiUrl(routes.setupFavicon), formData, setupTokenConfig());
    return data;
  }
  const { data } = await apiClient.post(apiUrl(routes.configFavicon), formData);
  return data;
};

export const startGoogleDriveOAuth = async (
  payload: GoogleDriveOAuthStartRequest
): Promise<GoogleDriveOAuthStartResponse> => {
  // The same route serves the wizard (token) and the admin's settings (session).
  const config = setupToken ? setupTokenConfig() : undefined;
  const { data } = await apiPost<GoogleDriveOAuthStartResponse>(apiUrl(routes.googleDriveOAuthStart), payload, config);
  return data;
};

/**
 * What the setup wizard starts from: the settings the server has. The
 * secrets are not sent before anyone signs in; `configured_secrets` names the
 * ones it has.
 */
export const getSetupDefaults = async (): Promise<UnifiedConfig> => {
  const { data } = await apiClient.get<UnifiedConfig>(apiUrl(routes.setupDefaults));
  return { ...data, configured_secrets: Array.isArray(data.configured_secrets) ? data.configured_secrets : [] };
};

export const checkSetupStatus = async (): Promise<{ setupRequired: boolean; apiDown: boolean; tokenFile?: string }> => {
  try {
    const { data } = await apiClient.get(apiUrl(routes.setupStatus));
    // Where the setup token was written, for the wizard to name (SR-7).
    const tokenFile = typeof data?.setup_token_file === 'string' ? data.setup_token_file : undefined;
    return { setupRequired: true, apiDown: false, tokenFile };
  } catch (error: unknown) {
    // 404 means "already set up". No answer at all, or a 5xx from the proxy
    // in front of a stopped backend, is the API being down (the same split
    // PrivateAppShell makes). This used to read an axios `response` the
    // ApiError does not have, so a configured instance looked "down" (PA-286).
    const status = errorStatus(error);
    if (status === 404) {
      return { setupRequired: false, apiDown: false };
    }
    if (status === undefined || status >= 500) {
      return { setupRequired: true, apiDown: true };
    }
    return { setupRequired: true, apiDown: false };
  }
};

/** The settings of the form, and nothing else: the server refuses a key that is not a setting. */
const settingsOf = (config: UnifiedConfig): Settings => {
  const settings: Partial<UnifiedConfig> = { ...config };
  delete settings.configured_secrets;
  return settings as Settings;
};

/**
 * The wizard's settings. The server looks for the identity provider at the issuer URL first and refuses
 * the form when it does not answer; `issuerUnchecked` takes the URL as it is (feature-gaps-2026-12-28.md 59).
 */
export const submitSetup = async (config: UnifiedConfig, issuerUnchecked = false): Promise<void> => {
  await apiPost(
    issuerUnchecked ? apiUrl(routes.setup, { query: { issuer_unchecked: true } }) : apiUrl(routes.setup),
    {
      ...settingsOf(config),
      // The form keeps what is typed, spaces included (PA-291); trim here, once.
      external_services: trimExternalServices(config.external_services),
    },
    setupTokenConfig()
  );
};

export const getRuntimeConfig = async (): Promise<UnifiedConfig> => {
  const response = await apiClient.get<Settings>(apiUrl(routes.config));
  return response.data;
};

/** The form's settings as they are sent: what is typed, trimmed (PA-291). */
const sentSettings = (config: UnifiedConfig): Record<string, unknown> => ({
  ...settingsOf(config),
  external_services: trimExternalServices(config.external_services),
});

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The settings `config` changed from `loaded` (what the screen read): only these are sent. The server
 * lays a save over what it has, so a setting the screen did not change keeps the value another admin
 * gave it since; a tab opened before used to send every setting back and undo theirs
 * (live-sync-audit-remaining-2026-12-15.md B6, code-leftovers-2026-12-20.md L1).
 */
export const changedSettings = (config: UnifiedConfig, loaded: UnifiedConfig): Partial<Settings> => {
  const now = sentSettings(config);
  const before = sentSettings(loaded);
  return Object.fromEntries(Object.entries(now).filter(([key, value]) => !sameValue(value, before[key]))) as Partial<Settings>;
};

/** Save what `config` changed from `loaded`. Nothing changed: nothing is sent. */
export const saveRuntimeConfig = async (config: UnifiedConfig, loaded: UnifiedConfig): Promise<void> => {
  const changed = changedSettings(config, loaded);
  if (Object.keys(changed).length === 0) return;
  await apiClient.patch(apiUrl(routes.config), changed);
};

/**
 * The settings read again while the screen holds edits (another admin saved; code-leftovers-2026-12-20.md L2):
 * a setting not edited here takes the server's value, an edit stays. `clashes` names the settings both
 * changed: saving would put this screen's value over the other admin's.
 */
export const takeServerSettings = (
  config: UnifiedConfig,
  loaded: UnifiedConfig,
  server: UnifiedConfig
): { config: UnifiedConfig; clashes: string[] } => {
  const edited = changedSettings(config, loaded) as Record<string, unknown>;
  const theirs = changedSettings(server, loaded) as Record<string, unknown>;
  const clashes = Object.keys(edited).filter((key) => key in theirs && !sameValue(edited[key], theirs[key]));
  // An edit is the form's own value (untrimmed), not the sent one.
  const kept = Object.fromEntries(Object.keys(edited).map((key) => [key, (config as unknown as Record<string, unknown>)[key]]));
  return { config: { ...server, ...kept } as UnifiedConfig, clashes };
};

/**
 * The settings a save was refused for: the server checks every value and
 * names each wrong one with a code (`invalid_settings`, its `fields`).
 */
export const settingErrorsOf = (error: unknown): SettingError[] => {
  if (!isApiError(error) || error.code !== 'invalid_settings') return [];
  const fields = (error.body as { fields?: unknown } | undefined)?.fields;
  return Array.isArray(fields) ? (fields as SettingError[]) : [];
};

/** The label the form gives a setting, by its key. The chat's rows are named by their key (`settings.chat.rows`). */
const SETTING_LABELS: Record<string, string> = {
  mount_point: 'setup.fields.mountPoint',
  instance_name: 'setup.fields.instanceName',
  oidc_issuer_url: 'setup.fields.oidcIssuer',
  oidc_client_id: 'setup.fields.oidcClientId',
  oidc_client_secret: 'setup.fields.oidcClientSecret',
  ai_router_url: 'settings.aiBackends.router.url',
  ai_ocr_device: 'settings.ai.ocrDevice',
  ai_index_max_image_pixels: 'settings.ai.maxImagePixels',
  ai_index_video_frame_interval_seconds: 'settings.ai.videoFrameIntervalSeconds',
  ai_index_batch_size: 'settings.ai.indexBatchSize',
  photo_preview_webp_quality: 'settings.ai.photoPreviewWebpQuality',
  photo_preview_video_crf: 'settings.ai.photoPreviewVideoQuality',
  backends: 'setup.sections.backends',
};

/** The labels inside one backend's card. */
const BACKEND_LABELS: Record<string, string> = {
  path: 'setup.fields.backendPath',
  storage_pools: 'setup.sections.storage',
  google_client_id: 'setup.backend.clientId',
  google_client_secret: 'setup.backend.clientSecret',
  google_refresh_token: 'setup.backend.refreshToken',
  google_cache_dir: 'setup.backend.cacheDirectory',
  google_cache_max_gb: 'setup.backend.cacheMaxGb',
  acl: 'setup.backend.acl',
};

/** What the form calls the refused setting (`oidc_issuer_url`, `backends.1.path`); its key when the form has no field for it. */
const settingLabel = (field: string, t: TFunction): string => {
  if (SETTING_LABELS[field]) return t(SETTING_LABELS[field]);
  if (/^ai_chat_[a-z_]+$/.test(field)) return t(`settings.chat.rows.${field}`, { defaultValue: field });
  const [group, name, inside, row] = field.split('.');
  if (group === 'external_services' && name) return t(`settings.externalServices.${name}`, { defaultValue: field });
  if (group !== 'backends' || !BACKEND_LABELS[inside]) return field;
  const label = t(BACKEND_LABELS[inside]);
  return `${t('setup.backend.numbered', { number: Number(name) + 1 })} ${label}${row === undefined ? '' : ` ${Number(row) + 1}`}`;
};

/** The refused settings in words: the field's label and what is wrong with its value. */
export const describeSettingErrors = (errors: SettingError[], t: TFunction): string =>
  errors.map((error) => `${settingLabel(error.field, t)}: ${t(`settings.invalid.${error.code}`, error)}`).join(' / ');
