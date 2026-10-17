import { api, apiClient, apiPost, errorStatus } from '../lib/api';
import type { ApiRequestConfig } from '../lib/api';
import {
  defaultUnifiedConfig,
  normalizeConfig,
  parseBackendsMaybeString,
} from '../types/config';
import type { BackendConfig, UnifiedConfig } from '../types/config';
import { externalServicesForSave } from '../config/externalServices';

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
    const { data } = await apiPost<UploadFaviconResponse>(api.setup('favicon'), formData, setupTokenConfig());
    return data;
  }
  const { data } = await apiClient.post(api.fs('config/favicon'), formData);
  return data;
};

export const startGoogleDriveOAuth = async (
  payload: GoogleDriveOAuthStartRequest
): Promise<GoogleDriveOAuthStartResponse> => {
  // The same route serves the wizard (token) and the admin's settings (session).
  const config = setupToken ? setupTokenConfig() : undefined;
  const { data } = await apiPost<GoogleDriveOAuthStartResponse>(api.googleDriveOAuthStart(), payload, config);
  return data;
};

export const getSetupDefaults = async (lang: string): Promise<UnifiedConfig> => {
  const base = defaultUnifiedConfig(lang);
  try {
    // The secrets are not sent before anyone signs in; `configured_secrets`
    // names the ones the server has.
    const { data } = await apiClient.get(api.setup('defaults'));
    const { configured_secrets: configuredSecrets, ...settings } = data ?? {};
    const parsedBackends = parseBackendsMaybeString(settings.backends);
    return normalizeConfig(
      {
        ...settings,
        oidc_client_secret_configured: Array.isArray(configuredSecrets) && configuredSecrets.includes('oidc_client_secret'),
        backends: parsedBackends || base.backends,
      },
      lang
    );
  } catch {
    return base;
  }
};

export const checkSetupStatus = async (): Promise<{ setupRequired: boolean; apiDown: boolean; tokenFile?: string }> => {
  try {
    const { data } = await apiClient.get(api.setup('status'));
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
    api.setup(),
    {
      ...settingsOf(config),
      // The form keeps what is typed, spaces included (PA-291); trim here, once.
      external_services: externalServicesForSave(config.external_services),
    },
    setupTokenConfig()
  );
};

export const getRuntimeConfig = async (lang: string): Promise<UnifiedConfig> => {
  const response = await apiClient.get(api.fs('config'));
  return normalizeConfig(response.data, lang);
};

export const saveRuntimeConfig = async (config: UnifiedConfig): Promise<void> => {
  await apiClient.patch(api.fs('config'), {
    ...settingsOf(config),
    // The form keeps what is typed, spaces included (PA-291); trim here, once.
    external_services: externalServicesForSave(config.external_services),
    backends: config.backends,
  });
};

const isUid = (value: unknown): boolean =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

/**
 * The owner and ACL of an `fs` / `gdrive` backend (SR-17). The backend
 * refuses an ACL whose key is neither a uid nor `*` (the backend then shows
 * nothing but to admins), so the form says so before saving.
 */
export const validateBackendAccess = (backend: BackendConfig): string | null => {
  if (backend.owner_uid != null && !isUid(backend.owner_uid)) {
    return 'owner uid must be a whole number 0 or greater';
  }
  if (backend.owner_gid != null && !isUid(backend.owner_gid)) {
    return 'owner gid must be a whole number 0 or greater';
  }
  for (const principal of Object.keys(backend.acl ?? {})) {
    if (principal !== '*' && !/^\d+$/.test(principal)) {
      return `ACL entry "${principal}" must be a uid or *`;
    }
  }
  return null;
};

export const validateUnifiedConfig = (config: UnifiedConfig, mode: 'bootstrap' | 'runtime'): string | null => {
  if (mode === 'bootstrap' && !config.mount_point.startsWith('/')) {
    return 'Mount point must be an absolute path';
  }

  if (!config.backends || config.backends.length === 0) {
    return 'At least one backend is required';
  }

  if (config.ai_processing_enabled) {
    if (!Number.isInteger(config.ai_index_idle_grace_seconds) || config.ai_index_idle_grace_seconds < 0) {
      return 'Idle grace seconds must be a whole number 0 or greater';
    }

    if (!Number.isInteger(config.ai_index_max_image_pixels) || config.ai_index_max_image_pixels < 1) {
      return 'Max image pixels must be a whole number of at least 1';
    }

    if (
      !Number.isInteger(config.ai_index_video_frame_interval_seconds) ||
      config.ai_index_video_frame_interval_seconds < 1
    ) {
      return 'Video frame interval seconds must be a whole number of at least 1';
    }

    if (!Number.isInteger(config.ai_index_batch_size) || config.ai_index_batch_size < 1) {
      return 'Index batch size must be a whole number of at least 1';
    }

    try {
      const endpoints = JSON.parse(config.ai_endpoints || '[]');
      if (!Array.isArray(endpoints) || endpoints.length === 0) {
        return 'At least one AI endpoint is required';
      }
      for (const entry of endpoints) {
        if (!entry?.service || !String(entry?.url || '').trim() || !String(entry?.group || '').trim()) {
          return 'Every AI endpoint needs a service, URL and group';
        }
      }
    } catch {
      return 'AI endpoints must be valid JSON';
    }
  }

  if (!Number.isInteger(config.photo_preview_max_edge) || config.photo_preview_max_edge < 0) {
    return 'Photo preview max edge must be a whole number of 0 or greater';
  }

  if (
    !Number.isInteger(config.photo_preview_webp_quality) ||
    config.photo_preview_webp_quality < 1 ||
    config.photo_preview_webp_quality > 100
  ) {
    return 'Photo preview WebP quality must be a whole number between 1 and 100';
  }

  if (
    !Number.isInteger(config.photo_preview_video_crf) ||
    config.photo_preview_video_crf < 0 ||
    config.photo_preview_video_crf > 63
  ) {
    return 'Photo preview video CRF must be a whole number between 0 and 63';
  }

  const rootMountCount = config.backends.filter((backend) => {
    const normalized = (backend.name || '').trim().replace(/^\/+|\/+$/g, '');
    return normalized.length === 0;
  }).length;
  if (rootMountCount > 1) {
    return 'Only one backend can be mounted at /. Please keep exactly one root backend.';
  }

  for (const backend of config.backends) {
    const backendLabel = backend.name?.trim() || 'Unnamed backend';

    if (backend.backend_type === 'fs' || backend.backend_type === 'gdrive') {
      const accessError = validateBackendAccess(backend);
      if (accessError) {
        return `${backendLabel}: ${accessError}`;
      }
    }

    if (backend.backend_type === 'fs') {
      if (!backend.path || backend.path.trim().length === 0) {
        return `${backendLabel}: storage directory path is required for file system backend`;
      }
      if (!backend.path.startsWith('/')) {
        return `${backendLabel}: storage directory path must be absolute`;
      }
      continue;
    }

    if (backend.backend_type === 'gdrive') {
      if (!backend.google_client_id || backend.google_client_id.trim().length === 0) {
        return `${backendLabel}: Google client ID is required`;
      }
      if (!backend.google_client_secret || backend.google_client_secret.trim().length === 0) {
        return `${backendLabel}: Google client secret is required`;
      }
      if (!backend.google_refresh_token || backend.google_refresh_token.trim().length === 0) {
        return `${backendLabel}: Google refresh token is required`;
      }
      if (backend.google_cache_dir && backend.google_cache_dir.trim().length > 0 && !backend.google_cache_dir.startsWith('/')) {
        return `${backendLabel}: Google Drive cache directory must be absolute`;
      }
      if (backend.google_cache_max_gb != null && !(Number.isInteger(backend.google_cache_max_gb) && backend.google_cache_max_gb >= 1)) {
        return `${backendLabel}: Google Drive cache size must be a whole number of GB, at least 1`;
      }
      continue;
    }

    const pools = backend.storage_pools || [];
    if (pools.length === 0) {
      return `${backendLabel}: at least one storage pool is required`;
    }

    for (const pool of pools) {
      if (!pool.path || pool.path.trim().length === 0) {
        return `${backendLabel}: storage pool path is required`;
      }
      if (!pool.path.startsWith('/')) {
        return `${backendLabel}: storage pool path must be absolute`;
      }
      if (!pool.group || pool.group.trim().length === 0) {
        return `${backendLabel}: storage pool mirror group is required`;
      }
    }
  }

  if (config.auth_enabled) {
    if (!config.oidc_issuer_url) return 'OIDC Issuer URL is required when auth is enabled';
    if (!config.oidc_client_id) return 'Client ID is required when auth is enabled';
    if (!config.oidc_client_secret && !config.oidc_client_secret_configured && mode === 'bootstrap') {
      return 'Client Secret is required when auth is enabled';
    }
  }

  return null;
};
