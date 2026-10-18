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
  const { data } = await apiClient.get<Settings & { configured_secrets?: string[] }>(apiUrl(routes.setupDefaults));
  const { configured_secrets: configuredSecrets, ...settings } = data;
  return {
    ...settings,
    oidc_client_secret_configured: Array.isArray(configuredSecrets) && configuredSecrets.includes('oidc_client_secret'),
  };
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
const settingsOf = (config: UnifiedConfig): Omit<UnifiedConfig, 'oidc_client_secret_configured'> => {
  const settings: Partial<UnifiedConfig> = { ...config };
  delete settings.oidc_client_secret_configured;
  return settings as Omit<UnifiedConfig, 'oidc_client_secret_configured'>;
};

export const submitSetup = async (config: UnifiedConfig): Promise<void> => {
  await apiPost(
    apiUrl(routes.setup),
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

export const saveRuntimeConfig = async (config: UnifiedConfig): Promise<void> => {
  await apiClient.patch(apiUrl(routes.config), {
    ...settingsOf(config),
    // The form keeps what is typed, spaces included (PA-291); trim here, once.
    external_services: trimExternalServices(config.external_services),
  });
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

/** The refused settings in words: the setting's key and what is wrong with its value. */
export const describeSettingErrors = (errors: SettingError[], t: TFunction): string =>
  errors.map((error) => `${error.field}: ${t(`settings.invalid.${error.code}`, error)}`).join(' / ');
