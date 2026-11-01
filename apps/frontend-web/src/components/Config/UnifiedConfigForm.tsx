import React, { useEffect, useState } from 'react';
import { errorMessage, apiUrl, routes } from '../../lib/api';
import { useTranslation } from 'react-i18next';
import {
  Save,
  AlertCircle,
  CheckCircle,
  Cpu,
  HardDrive,
  Shield,
  Server,
  Globe,
  Key,
  Link,
  Lock,
  Database,
  Folder,
  Cloud,
  Plus,
  Trash2,
  Settings,
  ExternalLink,
  MessageSquare,
  ShieldOff,
  Pencil,
  ListTree,
} from 'lucide-react';
import type { BackendType, UnifiedConfig } from '../../types/config';
import type { AuditLevel } from '../../types/settings.generated';
import { startGoogleDriveOAuth, uploadFavicon } from '../../services/configService';
import { applyBrandingFavicon } from '../../utils/favicon';
import ExternalServicesSection from './ExternalServicesSection';
import { useApiResource } from '../../hooks/useApiResource';
import BackendAccessFields from './BackendAccessFields';
import DetachedMounts from './DetachedMounts';
import AiBackendsSection from './AiBackends/AiBackendsSection';
import SelectMenu from '@rag-system/ui-kit/components/SelectMenu';
import type { SelectMenuOption } from '@rag-system/ui-kit/components/SelectMenu';
import styles from './UnifiedConfigForm.module.css';

const backendTypeTint: Record<BackendType, string> = {
  fs: styles.backendTypeFs,
  gdrive: styles.backendTypeGdrive,
  object: styles.backendTypeObject,
};

const ToggleRow: React.FC<{
  name: keyof UnifiedConfig;
  checked: boolean;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  label: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
}> = ({ name, checked, onChange, label, description, disabled = false }) => {
  return (
    <label
      className={`${styles.toggleRow} ${description ? styles.toggleRowDescribed : styles.toggleRowPlain} ${disabled ? styles.toggleRowDisabled : styles.toggleRowEnabled}`}
    >
      <div className={`switch ${description ? styles.toggleSwitchDescribed : styles.toggleSwitchPlain}`}>
        <input type="checkbox" name={name} checked={checked} onChange={onChange} disabled={disabled} />
        <span className="slider round"></span>
      </div>
      <div className={styles.toggleText}>
        <div className={styles.toggleLabel}>{label}</div>
        {description && (
          <div className="ui-field-hint">
            {description}
          </div>
        )}
      </div>
    </label>
  );
};

interface UnifiedConfigFormProps {
  mode: 'bootstrap' | 'runtime';
  config: UnifiedConfig;
  setConfig: React.Dispatch<React.SetStateAction<UnifiedConfig>>;
  saving: boolean;
  /** The settings page shows the save button only once something changed; the setup wizard always does. */
  dirty?: boolean;
  error?: string | null;
  /** What the last save did, when it went well; shown beside the button. */
  notice?: string | null;
  onSubmit: (e: React.FormEvent) => void;
  submitLabel: string;
  beforeBackendsSection?: React.ReactNode;
}

const UnifiedConfigForm: React.FC<UnifiedConfigFormProps> = ({ mode, config, setConfig, saving, dirty = true, error, notice, onSubmit, submitLabel, beforeBackendsSection }) => {
  const { t } = useTranslation();
  // Whether the chat's run_code can run here (the settings screen only).
  const sandboxReadiness = useApiResource<{ readiness: 'ready' | 'no_docker' | 'no_image' }>(
    mode === 'runtime' ? apiUrl(routes.configCodeSandbox) : null,
  ).data?.readiness;
  const googleOAuthPendingIndexRef = React.useRef<number | null>(null);
  const faviconInputRef = React.useRef<HTMLInputElement | null>(null);
  const [googleOAuthBusyIndex, setGoogleOAuthBusyIndex] = useState<number | null>(null);
  const [googleOAuthStatus, setGoogleOAuthStatus] = useState<Record<number, string>>({});
  const [faviconUploading, setFaviconUploading] = useState(false);
  // What the ai-worker's resolve_yomitoku_device understands: `cuda` does
  // the same as `auto`, and anything else falls back to the CPU. A value set
  // in the settings file (`cuda:1`) is offered as it is.
  const ocrDeviceOptions: SelectMenuOption[] = [
    { value: 'auto', label: t('settings.ai.ocrDeviceOptions.auto') },
    { value: 'cpu', label: t('settings.ai.ocrDeviceOptions.cpu') },
    ...(['auto', 'cpu'].includes(config.ai_ocr_device)
      ? []
      : [{ value: config.ai_ocr_device, label: config.ai_ocr_device }]),
  ];
  const auditLevelOptions: SelectMenuOption<AuditLevel>[] = [
    { value: 'off', icon: ShieldOff, label: t('settings.audit_level_off') },
    { value: 'write', icon: Pencil, label: t('settings.audit_level_write') },
    { value: 'all', icon: ListTree, label: t('settings.audit_level_all') },
  ];

  useEffect(() => {
    const handleGoogleOAuthMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data;
      if (!data || data.type !== 'rag:gdrive-oauth') return;

      const index = googleOAuthPendingIndexRef.current;
      if (index === null) return;

      if (data.ok && data.refresh_token) {
        setConfig((prev) => {
          const next = [...prev.backends];
          if (!next[index]) return prev;
          next[index] = {
            ...next[index],
            google_refresh_token: data.refresh_token,
          };
          return { ...prev, backends: next };
        });
        setGoogleOAuthStatus((prev) => ({
          ...prev,
          [index]: 'Google Drive authorization completed',
        }));
      } else {
        setGoogleOAuthStatus((prev) => ({
          ...prev,
          [index]: data.error || 'Google Drive authorization failed',
        }));
      }

      googleOAuthPendingIndexRef.current = null;
      setGoogleOAuthBusyIndex(null);
    };

    window.addEventListener('message', handleGoogleOAuthMessage);
    return () => window.removeEventListener('message', handleGoogleOAuthMessage);
  }, [setConfig]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value, type, checked } = e.target;
    setConfig((prev) => ({
      ...prev,
      [name]:
        type === 'checkbox'
          ? checked
          : type === 'number'
            ? (value === '' ? (prev as any)[name] : Number(value))
            : value,
    }));
  };

  const handleFaviconChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || faviconUploading) return;

    setFaviconUploading(true);

    try {
      const { updated_at_ms } = await uploadFavicon(file, mode);
      applyBrandingFavicon({ cacheBuster: updated_at_ms });
    } catch (err: any) {
      console.error('Failed to upload favicon:', err);
    } finally {
      setFaviconUploading(false);
    }
  };

  const addBackend = () => {
    setConfig((prev) => ({ ...prev, backends: [...prev.backends, { name: t('setup.backend.newName'), backend_type: 'fs', path: '/mnt/data' }] }));
  };

  const removeBackend = (index: number) => {
    setConfig((prev) => {
      const next = [...prev.backends];
      next.splice(index, 1);
      return { ...prev, backends: next };
    });
  };

  const handleBackendChange = (index: number, field: string, value: any) => {
    setConfig((prev) => {
      const next = [...prev.backends];
      (next[index] as any)[field] = value;
      return { ...prev, backends: next };
    });
  };

  const handleBackendTypeChange = (index: number, backendType: 'object' | 'fs' | 'gdrive') => {
    setConfig((prev) => {
      const next = [...prev.backends];
      next[index] = {
        ...next[index],
        backend_type: backendType,
        ...(backendType === 'object'
          ? { storage_pools: next[index].storage_pools?.length ? next[index].storage_pools : [{ path: '', group: 'g1' }] }
          : {}),
        ...(backendType === 'fs'
          ? { path: next[index].path || '/mnt/data' }
          : {}),
        ...(backendType === 'gdrive'
          ? { google_root_folder_id: next[index].google_root_folder_id || 'root' }
          : {}),
      };
      return { ...prev, backends: next };
    });
  };

  const addPoolToBackend = (backendIndex: number) => {
    setConfig((prev) => {
      const next = [...prev.backends];
      const pools = next[backendIndex].storage_pools || [];
      next[backendIndex].storage_pools = [...pools, { path: '', group: 'g1' }];
      return { ...prev, backends: next };
    });
  };

  const removePoolFromBackend = (backendIndex: number, poolIndex: number) => {
    setConfig((prev) => {
      const next = [...prev.backends];
      const pools = [...(next[backendIndex].storage_pools || [])];
      pools.splice(poolIndex, 1);
      next[backendIndex].storage_pools = pools;
      return { ...prev, backends: next };
    });
  };

  const handleBackendPoolChange = (backendIndex: number, poolIndex: number, field: 'path' | 'group', value: string) => {
    setConfig((prev) => {
      const next = [...prev.backends];
      const pools = [...(next[backendIndex].storage_pools || [])];
      pools[poolIndex][field] = value;
      next[backendIndex].storage_pools = pools;
      return { ...prev, backends: next };
    });
  };

  const authorizeGoogleDrive = async (index: number) => {
    const backend = config.backends[index];
    if (!backend.google_client_id?.trim() || !backend.google_client_secret?.trim()) {
      setGoogleOAuthStatus((prev) => ({
        ...prev,
        [index]: String(t('setup.backend.oauthRequired')),
      }));
      return;
    }

    setGoogleOAuthBusyIndex(index);
    setGoogleOAuthStatus((prev) => ({
      ...prev,
      [index]: String(t('setup.backend.oauthOpening')),
    }));

    try {
      const redirectUri = `${window.location.origin}${apiUrl(routes.googleDriveOAuthCallback)}`;
      const { auth_url } = await startGoogleDriveOAuth({
        client_id: backend.google_client_id,
        client_secret: backend.google_client_secret,
        backend_name: backend.name || 'Google Drive',
        redirect_uri: redirectUri,
      });

      googleOAuthPendingIndexRef.current = index;
      const popup = window.open(
        auth_url,
        'rag-google-drive-oauth',
        'width=560,height=760,menubar=no,toolbar=no,location=yes,status=no'
      );
      if (!popup) {
        googleOAuthPendingIndexRef.current = null;
        setGoogleOAuthBusyIndex(null);
        setGoogleOAuthStatus((prev) => ({
          ...prev,
          [index]: String(t('setup.backend.oauthPopupBlocked')),
        }));
      }
    } catch (e) {
      googleOAuthPendingIndexRef.current = null;
      setGoogleOAuthBusyIndex(null);
      setGoogleOAuthStatus((prev) => ({
        ...prev,
        [index]: errorMessage(e, String(t('setup.backend.oauthStartFailed'))),
      }));
    }
  };

  const normalizeMountPathInput = (value: string): string => {
    return value
      .trim()
      .replace(/^\/+/, '')
      .replace(/\/{2,}/g, '/');
  };

  const disableAiChildren = !config.ai_processing_enabled;
  const disablePhotoChildren = !config.photo_explorer_enabled;

  return (
    <form onSubmit={onSubmit} className={styles.form}>
      <div>
        <h3 className={styles.sectionTitle}>
          <Globe size={22} /> {t('setup.sections.language')}
        </h3>
        <div className={`config-grid-260 ${styles.languageGrid}`}>
          <div>
            <label className="ui-field-label">{t('setup.fields.instanceName')}</label>
            <input type="text" name="instance_name" value={config.instance_name} onChange={handleChange} className="glass-input" placeholder="RAG-System" />
          </div>
          <div>
            <label
              aria-hidden="true"
              className={`ui-field-label ${styles.faviconLabel}`}
            >
              {t('setup.fields.favicon')}
            </label>
            <input
              ref={faviconInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/x-icon,.ico"
              onChange={handleFaviconChange}
              className={styles.faviconInput}
            />
            <button
              type="button"
              onClick={() => faviconInputRef.current?.click()}
              disabled={faviconUploading}
              className={`glass-input ${styles.faviconButton} ${faviconUploading ? styles.faviconButtonUploading : styles.faviconButtonIdle}`}
            >
              {t('setup.fields.faviconButton')}
            </button>
          </div>
          <div>
            <label className="ui-field-label">{t('setup.fields.systemLang')}</label>
            <SelectMenu
              icon={Globe}
              value={config.default_language}
              // The instance's default, for whoever has not chosen: the
              // administrator's own language stays theirs.
              onChange={(val) => setConfig((prev) => ({ ...prev, default_language: val }))}
              options={[
                { value: 'ja', label: t('setup.languageOptions.ja') },
                { value: 'en', label: t('setup.languageOptions.en') },
              ]}
            />
          </div>
        </div>
      </div>

      {mode === 'bootstrap' && (
        <div className={styles.formSection}>
          <h3 className={styles.sectionTitle}>
            <HardDrive size={22} /> {t('setup.sections.infra')}
          </h3>
          <div className={`config-grid-240 ${styles.infraGrid}`}>
            <div>
              <label className="ui-field-label">{t('setup.fields.mountPoint')}</label>
              <input type="text" name="mount_point" value={config.mount_point} onChange={handleChange} placeholder="/mnt/fuse" className="glass-input" required />
            </div>
          </div>
        </div>
      )}

      {beforeBackendsSection}

      <div className={styles.formSection}>
        <div className={`config-section-head ${styles.backendsHeader}`}>
          <h3 className={styles.backendsTitle}>
            <Database size={22} /> {t('setup.sections.backends')}
          </h3>
          <button className={`config-add-button ${styles.addBackendButton}`} type="button" onClick={addBackend}>
            <Plus size={16} /> {t('setup.fields.addBackend')}
          </button>
        </div>

        <div className={styles.backendList}>
          {config.backends.map((backend, index) => (
            <div key={index} className="glass config-card">
              <div className={`config-backend-head ${styles.backendHeader}`}>
                <div className={`config-backend-title ${styles.backendTitle}`}>
                  <div className={`${styles.backendTypeIcon} ${backendTypeTint[backend.backend_type]}`}>
                    {backend.backend_type === 'fs' ? <Folder size={20} /> : backend.backend_type === 'gdrive' ? <Cloud size={20} /> : <Database size={20} />}
                  </div>
                  <div className={styles.mountPathField}>
                    <label className="ui-field-label ui-field-label--sub">
                      {t('setup.backend.mountPath')}
                    </label>
                    <div className={styles.mountPathRow}>
                      <span className={styles.mountPathPrefix}>/</span>
                      <input
                        type="text"
                        value={backend.name === 'Default' ? '' : backend.name}
                        onChange={(e) => handleBackendChange(index, 'name', normalizeMountPathInput(e.target.value))}
                        placeholder={config.backends.length === 1 ? t('setup.backend.rootPlaceholder') : t('setup.backend.namePlaceholder')}
                        className="glass-input config-backend-url"
                      />
                    </div>
                    <div className="ui-field-hint">
                      {backend.name && backend.name !== 'Default' ? t('setup.backend.mountedAt', { name: backend.name }) : t('setup.backend.mountedAtRoot')}
                    </div>
                  </div>
                </div>
                <div className={`config-backend-actions config-backend-types ${styles.backendActions}`}>
                  <button type="button" onClick={() => handleBackendTypeChange(index, 'object')} className={`${styles.backendTypeButton} ${(backend.backend_type === 'object') ? styles.backendTypeButtonObjectSelected : styles.backendTypeButtonUnselected}`}>{t('setup.backend.typeObject')}</button>
                  <button type="button" onClick={() => handleBackendTypeChange(index, 'fs')} className={`${styles.backendTypeButton} ${(backend.backend_type === 'fs') ? styles.backendTypeButtonFsSelected : styles.backendTypeButtonUnselected}`}>{t('setup.backend.typeFileSystem')}</button>
                  <button type="button" onClick={() => handleBackendTypeChange(index, 'gdrive')} className={`${styles.backendTypeButton} ${(backend.backend_type === 'gdrive') ? styles.backendTypeButtonGdriveSelected : styles.backendTypeButtonUnselected}`}>{t('setup.backend.typeGoogleDrive')}</button>
                  <button type="button" onClick={() => removeBackend(index)} aria-label={t('setup.backend.remove')} title={t('setup.backend.remove')} className={styles.removeBackendButton}><Trash2 size={18} /></button>
                </div>
              </div>

              {backend.backend_type === 'fs' ? (
                <div className={styles.fsSettings}>
                  <div className={styles.fsPathHeader}>
                    <Settings size={14} className={styles.fsPathIcon} />
                    <label className={styles.fsPathLabel}>{t('setup.fields.backendPath')}</label>
                  </div>
                  <input type="text" value={backend.path || ''} onChange={(e) => handleBackendChange(index, 'path', e.target.value)} className="glass-input" placeholder="/home/user/my_docs" />
                  <BackendAccessFields backend={backend} onChange={(field, value) => handleBackendChange(index, field, value)} />
                </div>
              ) : backend.backend_type === 'gdrive' ? (
                <div className={`config-card ${styles.gdriveCard}`}>
                  <label className={styles.gdriveTitle}><Cloud size={16} className={styles.gdriveTitleIcon} /> {t('setup.backend.googleOAuth')}</label>
                  <div className={`config-grid-260 ${styles.gdriveGrid}`}>
                    <div>
                      <label className="ui-field-label ui-field-label--sub">{t('setup.backend.clientId')}</label>
                      <input type="text" value={backend.google_client_id || ''} onChange={(e) => handleBackendChange(index, 'google_client_id', e.target.value)} className="glass-input" placeholder={t('setup.placeholders.googleOAuthClientId')} />
                    </div>
                    <div>
                      <label className="ui-field-label ui-field-label--sub">{t('setup.backend.clientSecret')}</label>
                      <input type="password" value={backend.google_client_secret || ''} onChange={(e) => handleBackendChange(index, 'google_client_secret', e.target.value)} className="glass-input" placeholder={t('setup.placeholders.googleOAuthClientSecret')} />
                    </div>
                    <div>
                      <div className={`config-token-row ${styles.refreshTokenHeader}`}>
                        <label className="ui-field-label ui-field-label--sub">{t('setup.backend.refreshToken')}</label>
                        <button className={`config-token-button ${styles.authorizeGoogleButton} ${(googleOAuthBusyIndex === index) ? styles.authorizeGoogleButtonBusy : styles.authorizeGoogleButtonIdle}`}
                          type="button"
                          onClick={() => authorizeGoogleDrive(index)}
                          disabled={googleOAuthBusyIndex === index}
                        >
                          <ExternalLink size={13} />
                          {googleOAuthBusyIndex === index ? String(t('setup.backend.authorizingGoogleDrive')) : String(t('setup.backend.authorizeGoogleDrive'))}
                        </button>
                      </div>
                      <input type="password" value={backend.google_refresh_token || ''} onChange={(e) => handleBackendChange(index, 'google_refresh_token', e.target.value)} className="glass-input" placeholder={t('setup.placeholders.oauthRefreshToken')} />
                      {googleOAuthStatus[index] && (
                        <div className={`${styles.oauthStatus} ${backend.google_refresh_token ? styles.oauthStatusAuthorized : styles.oauthStatusUnauthorized}`}>
                          {googleOAuthStatus[index]}
                        </div>
                      )}
                    </div>
                    <div>
                      <label className="ui-field-label ui-field-label--sub">{t('setup.backend.rootFolderId')}</label>
                      <input type="text" value={backend.google_root_folder_id || 'root'} onChange={(e) => handleBackendChange(index, 'google_root_folder_id', e.target.value)} className="glass-input" placeholder={t('setup.placeholders.rootOrFolderId')} />
                    </div>
                    <div>
                      <label className="ui-field-label ui-field-label--sub">{t('setup.backend.sharedDriveId')}</label>
                      <input type="text" value={backend.google_shared_drive_id || ''} onChange={(e) => handleBackendChange(index, 'google_shared_drive_id', e.target.value)} className="glass-input" placeholder={t('setup.placeholders.optional')} />
                    </div>
                    <div>
                      <label className="ui-field-label ui-field-label--sub">{t('setup.backend.cacheDirectory')}</label>
                      <input type="text" value={backend.google_cache_dir || ''} onChange={(e) => handleBackendChange(index, 'google_cache_dir', e.target.value)} className="glass-input" placeholder="/var/cache/rag-system/gdrive" />
                    </div>
                    <div>
                      <label className="ui-field-label ui-field-label--sub">{t('setup.backend.cacheMaxGb')}</label>
                      <input
                        type="number"
                        min={1}
                        value={backend.google_cache_max_gb ?? ''}
                        onChange={(e) => handleBackendChange(index, 'google_cache_max_gb', e.target.value.trim() === '' ? null : Number(e.target.value))}
                        className="glass-input"
                        placeholder={t('setup.backend.cacheMaxGbPlaceholder')}
                      />
                    </div>
                  </div>
                  <BackendAccessFields backend={backend} onChange={(field, value) => handleBackendChange(index, field, value)} />
                </div>
              ) : (
                <div className={`config-card ${styles.poolCard}`}>
                  <div className={`config-pool-head ${styles.poolHeader}`}>
                    <label className={styles.poolTitle}><Server size={16} className={styles.poolTitleIcon} /> {t('setup.sections.storage')}</label>
                    <button className={`config-add-button ${styles.addPoolButton}`} type="button" onClick={() => addPoolToBackend(index)}>
                      <Plus size={14} /> {t('setup.fields.addStorage')}
                    </button>
                  </div>
                  <div className={styles.poolList}>
                    {(backend.storage_pools || []).map((pool, pIndex) => (
                      <div className={`config-pool-row ${styles.poolRow}`} key={pIndex}>
                        <input type="text" value={pool.path} onChange={(e) => handleBackendPoolChange(index, pIndex, 'path', e.target.value)} placeholder="/mnt/disk1/data" className={styles.poolPathInput} />
                        <input className={`config-pool-group ${styles.poolGroupInput}`} type="text" value={pool.group} onChange={(e) => handleBackendPoolChange(index, pIndex, 'group', e.target.value)} placeholder="g1" />
                        <button className={`config-pool-remove ${styles.removePoolButton}`} type="button" onClick={() => removePoolFromBackend(index, pIndex)} aria-label={t('setup.fields.removeStorage')} title={t('setup.fields.removeStorage')}><Trash2 size={16} /></button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
        {mode === 'runtime' && <DetachedMounts reloadKey={Number(saving)} />}
      </div>

      <div className={styles.formSection}>
        <h3 className={styles.sectionTitle}>
          <Shield size={22} /> {t('settings.ai.sectionTitle')}
        </h3>
        <div className={styles.aiCards}>
          <div
            className={`glass config-card ${styles.aiProcessingCard}`}
          >
            <ToggleRow
              name="ai_processing_enabled"
              checked={config.ai_processing_enabled}
              onChange={handleChange}
              label={t('settings.ai.processingEnabled')}
              description={t('settings.ai.processingDescription')}
            />

            <div
              className={styles.aiGroups}
            >
              <div
                className={styles.aiGroup}
              >
                <div className={styles.groupHeader}>
                  <div className={styles.mediaGroupIcon}>
                    <Cpu size={16} />
                  </div>
                  <div className={styles.groupText}>
                    <div className={styles.groupTitle}>{t('settings.ai.mediaProcessingGroupTitle')}</div>
                    <div className="ui-field-hint">
                      {t('settings.ai.mediaProcessingDescription')}
                    </div>
                  </div>
                </div>
                <div className={`${styles.mediaToggles} ${disableAiChildren ? styles.dependentsOff : ''}`}>
                  <ToggleRow
                    name="image_ai_processing_enabled"
                    checked={config.image_ai_processing_enabled}
                    onChange={handleChange}
                    label={t('settings.ai.imageAnalysisEnabled')}
                    description={t('settings.ai.imageAnalysisEnabledDesc')}
                    disabled={!config.ai_processing_enabled}
                  />
                  <ToggleRow
                    name="yomitoku_ocr_enabled"
                    checked={config.yomitoku_ocr_enabled}
                    onChange={handleChange}
                    label={t('settings.ai.yomitokuOcrEnabled')}
                    description={t('settings.ai.yomitokuOcrEnabledDesc')}
                    disabled={disableAiChildren}
                  />
                  <ToggleRow
                    name="whisper_transcription_enabled"
                    checked={config.whisper_transcription_enabled}
                    onChange={handleChange}
                    label={t('settings.ai.whisperTranscriptionEnabled')}
                    description={t('settings.ai.whisperTranscriptionEnabledDesc')}
                    disabled={disableAiChildren}
                  />
                </div>
              </div>

              <div
                className={styles.aiGroup}
              >
                <div className={styles.groupHeader}>
                  <div className={styles.chatGroupIcon}>
                    <MessageSquare size={16} />
                  </div>
                  <div className={styles.groupText}>
                    <div className={styles.groupTitle}>{t('settings.ai.chatGroupTitle')}</div>
                    <div className="ui-field-hint">
                      {t('settings.ai.chatGroupDescription')}
                    </div>
                  </div>
                </div>
                <ToggleRow
                  name="ai_chat_full_access_enabled"
                  checked={config.ai_chat_full_access_enabled}
                  onChange={handleChange}
                  label={t('settings.ai.chatFullAccessEnabled')}
                  description={t('settings.ai.chatFullAccessEnabledDesc')}
                />
                <ToggleRow
                  name="code_sandbox_enabled"
                  checked={config.code_sandbox_enabled}
                  onChange={handleChange}
                  label={t('settings.ai.codeSandboxEnabled')}
                  description={
                    sandboxReadiness && sandboxReadiness !== 'ready'
                      ? `${t('settings.ai.codeSandboxEnabledDesc')} ${t(`settings.ai.codeSandboxReadiness.${sandboxReadiness}`)}`
                      : t('settings.ai.codeSandboxEnabledDesc')
                  }
                  // The image is the setup's (INSTALL_CODE_SANDBOX): without it the
                  // switch would turn on a tool that always fails (AR-40). A switch
                  // already on stays reachable, to turn it off.
                  disabled={Boolean(sandboxReadiness && sandboxReadiness !== 'ready' && !config.code_sandbox_enabled)}
                />
                <ToggleRow
                  name="ai_chat_ytdlp_enabled"
                  checked={config.ai_chat_ytdlp_enabled}
                  onChange={handleChange}
                  label={t('settings.ai.chatYtdlpEnabled')}
                  description={t('settings.ai.chatYtdlpEnabledDesc')}
                />
                <ToggleRow
                  name="ai_chat_custom_instructions_enabled"
                  checked={config.ai_chat_custom_instructions_enabled}
                  onChange={handleChange}
                  label={t('settings.ai.chatCustomInstructionsEnabled')}
                  description={t('settings.ai.chatCustomInstructionsEnabledDesc')}
                />
                <ToggleRow
                  name="ai_chat_http_request_enabled"
                  checked={config.ai_chat_http_request_enabled}
                  onChange={handleChange}
                  label={t('settings.ai.chatHttpRequestEnabled')}
                  description={t('settings.ai.chatHttpRequestEnabledDesc')}
                />
                {config.ai_chat_http_request_enabled && (
                  <div className={styles.indentedField}>
                    <label className="ui-field-label" htmlFor="ai_chat_http_allow_hosts">{t('settings.ai.chatHttpAllowHosts')}</label>
                    <input
                      id="ai_chat_http_allow_hosts"
                      type="text"
                      name="ai_chat_http_allow_hosts"
                      value={config.ai_chat_http_allow_hosts}
                      onChange={handleChange}
                      className="glass-input"
                      placeholder="example.com, *.docs.example.org"
                    />
                    <div className="ui-field-hint">{t('settings.ai.chatHttpAllowHostsDesc')}</div>
                  </div>
                )}
              </div>

              <div
                className={styles.aiGroup}
              >
                <div className={styles.groupHeader}>
                  <div className={styles.indexingGroupIcon}>
                    <Shield size={16} />
                  </div>
                  <div className={styles.groupText}>
                    <div className={styles.groupTitle}>
                      {t('settings.ai.indexingGroupTitle')}
                    </div>
                    <div className="ui-field-hint">
                      {t('settings.ai.indexingGroupDescription')}
                    </div>
                  </div>
                </div>
                <div className={styles.indexingFields}>
                  <div>
                    <label className="ui-field-label">{t('settings.ai.ocrDevice')}</label>
                    <SelectMenu
                      icon={Shield}
                      value={config.ai_ocr_device}
                      onChange={(val: string) => setConfig((prev) => ({ ...prev, ai_ocr_device: val }))}
                      options={ocrDeviceOptions}
                      disabled={disableAiChildren}
                    />
                    <div className="ui-field-hint">{t('settings.ai.ocrDeviceHint')}</div>
                  </div>
                  <div>
                    <label className="ui-field-label">{t('settings.ai.maxImagePixels')}</label>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      name="ai_index_max_image_pixels"
                      value={config.ai_index_max_image_pixels}
                      onChange={handleChange}
                      className="glass-input"
                      required
                      disabled={disableAiChildren}
                    />
                  </div>
                  <div>
                    <label className="ui-field-label">
                      {t('settings.ai.videoFrameIntervalSeconds')}
                    </label>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      name="ai_index_video_frame_interval_seconds"
                      value={config.ai_index_video_frame_interval_seconds}
                      onChange={handleChange}
                      className="glass-input"
                      required
                      disabled={disableAiChildren}
                    />
                    <div className="ui-field-hint">
                      {t('settings.ai.videoFrameIntervalDescription')}
                    </div>
                  </div>
                  <div>
                    <label className="ui-field-label">
                      {t('settings.ai.indexBatchSize')}
                    </label>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      name="ai_index_batch_size"
                      value={config.ai_index_batch_size}
                      onChange={handleChange}
                      className="glass-input"
                      required
                      disabled={disableAiChildren}
                    />
                    <div className="ui-field-hint">
                      {t('settings.ai.indexBatchSizeDescription')}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="glass config-card">
            <ToggleRow
              name="photo_explorer_enabled"
              checked={config.photo_explorer_enabled}
              onChange={handleChange}
              label={t('settings.ai.photoExplorerEnabled')}
              description={t('settings.ai.photoExplorerDescription')}
            />
            <div className={`config-indent config-grid-220 ${styles.photoToggles} ${disablePhotoChildren ? styles.dependentsOff : ''}`}>
              <ToggleRow
                name="photo_face_detection_enabled"
                checked={config.photo_face_detection_enabled}
                onChange={handleChange}
                label={t('settings.ai.photoFaceDetectionEnabled')}
                disabled={disablePhotoChildren}
              />
              <ToggleRow
                name="photo_derivative_generation_enabled"
                checked={config.photo_derivative_generation_enabled}
                onChange={handleChange}
                label={t('settings.ai.photoDerivativeGenerationEnabled')}
                disabled={disablePhotoChildren}
              />
              <ToggleRow
                name="photo_heic_high_quality_enabled"
                checked={config.photo_heic_high_quality_enabled}
                onChange={handleChange}
                label={t('settings.ai.photoHeicHighQualityEnabled')}
                disabled={disablePhotoChildren}
              />
              <ToggleRow
                name="photo_similarity_detection_enabled"
                checked={config.photo_similarity_detection_enabled}
                onChange={handleChange}
                label={t('settings.ai.photoSimilarityDetectionEnabled')}
                disabled={disablePhotoChildren}
              />
              <ToggleRow
                name="photo_semantic_search_enabled"
                checked={config.photo_semantic_search_enabled}
                onChange={handleChange}
                label={t('settings.ai.photoSemanticSearchEnabled')}
                disabled={disablePhotoChildren}
              />
              <ToggleRow
                name="photo_video_analysis_enabled"
                checked={config.photo_video_analysis_enabled}
                onChange={handleChange}
                label={t('settings.ai.photoVideoAnalysisEnabled')}
                disabled={disablePhotoChildren}
              />
            </div>
            <div className={`${styles.previewTuningCard} ${disablePhotoChildren ? styles.dependentsOff : ''}`}>
              <div className={styles.groupHeader}>
                <div className={styles.previewTuningIcon}>
                  <Settings size={16} />
                </div>
                <div className={styles.groupText}>
                  <div className={styles.groupTitle}>
                    {t('settings.ai.photoPreviewTuningTitle')}
                  </div>
                  <div className="ui-field-hint">
                    {t('settings.ai.photoPreviewTuningDescription')}
                  </div>
                </div>
              </div>
              <div className={`config-grid-3col ${styles.previewTuningGrid}`}>
                <div>
                  <label className="ui-field-label">
                    {t('settings.ai.photoPreviewMaxEdge')}
                  </label>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    name="photo_preview_max_edge"
                    value={config.photo_preview_max_edge}
                    onChange={handleChange}
                    className="glass-input"
                    disabled={disablePhotoChildren}
                  />
                  <div className="ui-field-hint">
                    {t('settings.ai.photoPreviewMaxEdgeDesc')}
                  </div>
                </div>
                <div>
                  <label className="ui-field-label">
                    {t('settings.ai.photoPreviewWebpQuality')}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    step={1}
                    name="photo_preview_webp_quality"
                    value={config.photo_preview_webp_quality}
                    onChange={handleChange}
                    className="glass-input"
                    disabled={disablePhotoChildren}
                  />
                  <div className="ui-field-hint">
                    {t('settings.ai.photoPreviewWebpQualityDesc')}
                  </div>
                </div>
                <div>
                  <label className="ui-field-label">
                    {t('settings.ai.photoPreviewVideoQuality')}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={63}
                    step={1}
                    name="photo_preview_video_crf"
                    value={config.photo_preview_video_crf}
                    onChange={handleChange}
                    className="glass-input"
                    disabled={disablePhotoChildren}
                  />
                  <div className="ui-field-hint">
                    {t('settings.ai.photoPreviewVideoQualityDesc')}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <AiBackendsSection mode={mode} config={config} setConfig={setConfig} />

      <div className={styles.formSection}>
        <h3 className={styles.sectionTitle}>
          <Settings size={22} /> {t('settings.mediaTools.title')}
        </h3>
        <div className="glass config-card">
          <div className={styles.mediaToolsDescription}>
            {t('settings.mediaTools.description')}
          </div>
          <div className={styles.mediaToolsToggles}>
            <ToggleRow
              name="media_conversion_enabled"
              checked={config.media_conversion_enabled}
              onChange={handleChange}
              label={t('settings.mediaTools.mediaConversionEnabled')}
              description={t('settings.mediaTools.mediaConversionEnabledDesc')}
            />
            <ToggleRow
              name="image_upscale_enabled"
              checked={config.image_upscale_enabled}
              onChange={handleChange}
              label={t('settings.mediaTools.imageUpscaleEnabled')}
              description={t('settings.mediaTools.imageUpscaleEnabledDesc')}
            />
            <ToggleRow
              name="audio_separation_enabled"
              checked={config.audio_separation_enabled}
              onChange={handleChange}
              label={t('settings.mediaTools.audioSeparationEnabled')}
              description={t('settings.mediaTools.audioSeparationEnabledDesc')}
            />
          </div>
        </div>
      </div>

      <div className={styles.formSection}>
        <ExternalServicesSection
          value={config.external_services}
          onChange={(next) => setConfig((prev) => ({ ...prev, external_services: next }))}
        />
      </div>

      <div className={styles.formSection}>
        <h3 className={styles.sectionTitle}>
          <Shield size={22} /> {t('setup.sections.security')}
        </h3>
        <div className={styles.securityFields}>
          <label className={styles.securityToggle}><div className="switch"><input type="checkbox" name="allow_sharing" checked={config.allow_sharing} onChange={handleChange} /><span className="slider round"></span></div><div className={styles.securityToggleLabel}>{t('settings.allow_sharing')}</div></label>
          <label className={styles.securityToggle}><div className="switch"><input type="checkbox" name="allow_publishing" checked={config.allow_publishing} onChange={handleChange} /><span className="slider round"></span></div><div className={styles.securityToggleLabel}>{t('settings.allow_publishing')}</div></label>
          <label className={styles.securityToggle}><div className="switch"><input type="checkbox" name="auth_enabled" checked={config.auth_enabled} onChange={handleChange} /><span className="slider round"></span></div><div className={styles.securityToggleLabel}>{t('setup.fields.oidc')}</div></label>
          <div>
            <label htmlFor="audit_level" className="ui-field-label">
              {t('settings.audit_level')}
            </label>
            <div className={styles.auditLevelSelect}>
              <SelectMenu
                id="audit_level"
                value={config.audit_level}
                options={auditLevelOptions}
                onChange={(audit_level) => setConfig((prev) => ({ ...prev, audit_level }))}
              />
            </div>
            <div className="ui-field-hint">
              {t('settings.audit_level_desc')}
            </div>
          </div>
        </div>

        {config.auth_enabled && (
          <div className={`config-auth-grid config-card ${styles.oidcPanel}`}>
            <div className="config-auth-span"><label className={styles.oidcFieldLabel}><Link size={16} className={styles.oidcFieldIcon} /> {t('setup.fields.oidcIssuer')}</label><input type="text" name="oidc_issuer_url" value={config.oidc_issuer_url} onChange={handleChange} className="glass-input" /></div>
            <div><label className={styles.oidcFieldLabel}><Key size={16} className={styles.oidcFieldIcon} /> {t('setup.fields.oidcClientId')}</label><input type="text" name="oidc_client_id" value={config.oidc_client_id} onChange={handleChange} className="glass-input" /></div>
            <div><label className={styles.oidcFieldLabel}><Lock size={16} className={styles.oidcFieldIcon} /> {t('setup.fields.oidcClientSecret')}</label><input type="password" name="oidc_client_secret" value={config.oidc_client_secret} onChange={handleChange} className="glass-input" placeholder={config.oidc_client_secret_configured ? String(t('setup.fields.secretConfigured')) : undefined} /></div>
            <div className="config-auth-span"><label className={styles.oidcFieldLabel}><Globe size={16} className={styles.oidcFieldIcon} /> {t('setup.fields.oidcRedirect')}</label><input type="text" name="oidc_redirect_url" value={config.oidc_redirect_url} onChange={handleChange} className="glass-input" /></div>
          </div>
        )}
      </div>

      {/* The save's result sits beside the button, which stays in view on the
          settings page: at either end of a long form it went unseen. The
          button is there only while something is unsaved: after a save there
          is nothing left for it to save, and the result stands alone. */}
      {(dirty || error || notice) && <div className={`${styles.submitRow} ${(mode === 'bootstrap') ? styles.submitRowBootstrap : styles.submitRowRuntime}`}>
        {error && (
          <div className={`${styles.submitResult} ${styles.submitError}`} role="alert">
            <AlertCircle size={18} aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}
        {!error && notice && (
          <div className={`${styles.submitResult} ${styles.submitNotice}`} role="status">
            <CheckCircle size={18} aria-hidden="true" />
            <span>{notice}</span>
          </div>
        )}
        {dirty && (
          <button type="submit" disabled={saving} className={`${mode === 'bootstrap' ? 'ui-primary-action' : 'ui-primary-action config-submit'} ${styles.submitButton} ${(mode === 'bootstrap') ? styles.submitButtonBootstrap : styles.submitButtonRuntime}`}>
            <Save size={mode === 'bootstrap' ? 26 : 18} />
            {submitLabel}
          </button>
        )}
      </div>}
    </form>
  );
};

export default UnifiedConfigForm;
