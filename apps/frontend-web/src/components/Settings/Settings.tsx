import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { apiClient, isApiError, apiUrl, routes } from '../../lib/api';
import { AlertCircle, ArrowLeft, Check, Copy, FileType, FolderTree, HardDrive, Image as ImageIcon, Keyboard, Languages, Link2, Loader2, Monitor, Moon, Palette, Save, SlidersHorizontal, RefreshCw, Sun, Wifi, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useUser } from '../UserContext';
import { useShowHidden } from '../../hooks/useShowHidden';
import { useNetworkSpeed } from './useNetworkSpeed';
import { useIsMobile } from '../../hooks/useIsMobile';
import i18n, { setOwnUiLanguage, type UiLanguage } from '../../i18n';
import AclEditor from '../FileExplorer/Modals/AclEditor';
import EnableSmbModal from './EnableSmbModal';
import UnifiedConfigForm from '../Config/UnifiedConfigForm';
import OverlayScrollbar from '../common/OverlayScrollbar';
import type { UnifiedConfig } from '../../types/config';
import { THEME_PREFERENCES, useTheme, type ThemePreference } from '../../theme';
import { useOptionalConfig } from '../../contexts/ConfigContext';
import { useShortcutHelp } from '../../shortcuts';

/**
 * Partial on purpose: the picker maps over THEME_PREFERENCES, which is derived
 * from the theme table, so a theme added there has to render here without this
 * file being edited. An unlisted theme gets the generic palette mark and its
 * id as the label until someone gives it better ones.
 */
const THEME_ICONS: Partial<Record<ThemePreference, typeof Monitor>> = {
  system: Monitor,
  light: Sun,
  dark: Moon,
};

const THEME_FALLBACK_LABELS: Partial<Record<ThemePreference, string>> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
};

const themeLabel = (option: ThemePreference): string =>
  THEME_FALLBACK_LABELS[option] ?? option.charAt(0).toUpperCase() + option.slice(1);
import { describeSettingErrors, getRuntimeConfig, saveRuntimeConfig, settingErrorsOf, takeServerSettings } from '../../services/configService';
import { watchUserNews } from '../../lib/userNews';
import { copyTextToClipboard } from '../../utils/clipboard';
import styles from './Settings.module.css';
import DrawerMenuButton from '../common/DrawerMenuButton';
import { useModalLayer } from '../../hooks/useModalLayer';
import { openTab } from '../../router';

interface SettingsProps {
  onConfigChange?: () => void | Promise<void>;
  onMenuClick?: () => void;
}

type PhotoIndexMode = 'blacklist' | 'whitelist';

interface PhotoIndexDirectorySetting {
  path: string;
  parent_path?: string | null;
  name: string;
  depth: number;
  asset_count: number;
  enabled: boolean;
}

interface PhotoIndexExtensionSetting {
  extension: string;
  media_type: string;
  asset_count: number;
  enabled: boolean;
}

interface PhotoIndexSettings {
  mode: PhotoIndexMode;
  directories: PhotoIndexDirectorySetting[];
  extensions: PhotoIndexExtensionSetting[];
}

const PhotoRuleCheckbox: React.FC<{
  mode: PhotoIndexMode;
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
}> = ({ mode, enabled, onEnabledChange }) => {
  const selected = mode === 'whitelist' ? enabled : !enabled;
  const isWhitelist = mode === 'whitelist';
  return (
    <>
      <input
        type="checkbox"
        checked={selected}
        onChange={(event) => onEnabledChange(isWhitelist ? event.target.checked : !event.target.checked)}
        className={styles.ruleCheckboxInput}
      />
      <span
        aria-hidden="true"
        className={`${styles.ruleCheckboxBox} ${!selected ? styles.ruleCheckboxOff : isWhitelist ? styles.ruleCheckboxAllow : styles.ruleCheckboxDeny}`}
      >
        {selected && (isWhitelist ? <Check size={15} strokeWidth={3} /> : <X size={15} strokeWidth={3} />)}
      </span>
    </>
  );
};

const Settings: React.FC<SettingsProps> = ({ onConfigChange, onMenuClick }) => {
  const { t } = useTranslation();
  const { preference, theme, setPreference } = useTheme();
  const { user } = useUser();
  const [showHidden, setShowHidden] = useShowHidden();
  const { speedMbps: networkSpeed, measured: speedMeasured, measure: runSpeedTest, saveData, effectiveType, connectionType } = useNetworkSpeed();
  // GET /config carries secrets and is admin-only. Everyone else gets the
  // personal sections, which never needed it (PA-197).
  const isAdmin = Boolean(user?.is_admin);
  const shellConfig = useOptionalConfig()?.config ?? null;
  // The list the `?` key opens, generated from the shortcut registry. This
  // button had its own hand-written copy, which drifted: it still said the
  // player's ←/→ seek 5 seconds after they became file navigation (PA-289).
  const shortcutHelp = useShortcutHelp();
  const [config, setConfig] = useState<UnifiedConfig | null>(null);
  // The config as last loaded or saved: the save button shows only once `config` differs from it, and
  // a save sends only what differs (code-leftovers-2026-12-20.md L1).
  const [loadedConfig, setLoadedConfig] = useState<UnifiedConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // A success names the settings it saved (`at`): edited since, it no longer says so.
  const [status, setStatus] = useState<{ type: 'success' | 'error'; message: string; at?: UnifiedConfig | null } | null>(null);
  const [rootAclDialogOpen, setRootAclDialogOpen] = useState(false);
  const [rootAcl, setRootAcl] = useState<{ entries: Record<string, string[]>; inherit: boolean; inherit_owner: boolean } | null>(null);
  const [rootAclLoading, setRootAclLoading] = useState(false);
  const [testingSpeed, setTestingSpeed] = useState(false);
  const [personalLang, setPersonalLang] = useState(i18n.language);
  const [photoSettingsOpen, setPhotoSettingsOpen] = useState(false);
  const modalLayerRef = useModalLayer('all', { onEscape: () => setPhotoSettingsOpen(false) });
  const [photoSettings, setPhotoSettings] = useState<PhotoIndexSettings | null>(null);
  const [photoSettingsLoading, setPhotoSettingsLoading] = useState(false);
  const [photoSettingsSaving, setPhotoSettingsSaving] = useState(false);
  const [photoSettingsError, setPhotoSettingsError] = useState<string | null>(null);
  const [davCopiedAt, setDavCopiedAt] = useState(0);
  const [smbStatus, setSmbStatus] = useState<{ enabled: boolean; username?: string; provisioned?: boolean; share?: string } | null>(null);
  const [smbModalOpen, setSmbModalOpen] = useState(false);
  const [smbCopiedAt, setSmbCopiedAt] = useState(0);
  const settingsScrollRef = useRef<HTMLDivElement | null>(null);

  const isMobile = useIsMobile();
  const davUrl = typeof window !== 'undefined' ? new URL('/dav/', window.location.origin).href : '/dav/';

  // Read the latest translation without making the one-shot config load re-run
  // (and reset `loading` / discard unsaved edits) whenever the language changes.
  const loadErrorMessage = useEffectEvent(() => t('settings.load_error'));

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;

    const loadConfig = async () => {
      setLoading(true);
      try {
        const runtimeConfig = await getRuntimeConfig();
        if (cancelled) return;
        setConfig(runtimeConfig);
        setLoadedConfig(runtimeConfig);
      } catch (error) {
        console.error('Failed to fetch runtime config:', error);
        if (!cancelled) {
          setConfig(null);
          setStatus({ type: 'error', message: loadErrorMessage() });
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void loadConfig();
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  useEffect(() => {
    if (!davCopiedAt) return;
    const timer = window.setTimeout(() => setDavCopiedAt(0), 1800);
    return () => window.clearTimeout(timer);
  }, [davCopiedAt]);

  useEffect(() => {
    if (!smbCopiedAt) return;
    const timer = window.setTimeout(() => setSmbCopiedAt(0), 1800);
    return () => window.clearTimeout(timer);
  }, [smbCopiedAt]);

  const refreshSmbStatus = React.useCallback(async () => {
    try {
      const { data } = await apiClient.get(apiUrl(routes.smbStatus));
      setSmbStatus(data);
    } catch {
      setSmbStatus(null);
    }
  }, []);

  useEffect(() => {
    void refreshSmbStatus();
  }, [refreshSmbStatus]);

  // Another admin saved the settings (or this screen missed news): read them again. A setting edited here
  // and not yet saved stays; one both changed is named (code-leftovers-2026-12-20.md L2). The save in
  // flight reads them itself when it is done.
  const applyServerSettings = useEffectEvent((server: UnifiedConfig) => {
    if (saving || !config || !loadedConfig) return;
    const { config: merged, clashes } = takeServerSettings(config, loadedConfig, server);
    setConfig(merged);
    setLoadedConfig(server);
    if (clashes.length > 0) {
      setStatus({ type: 'error', message: t('settings.changed_elsewhere', { keys: clashes.join(', ') }) });
    }
  });
  const readSettingsAgain = useEffectEvent(() => {
    if (!isAdmin || saving) return;
    getRuntimeConfig().then(applyServerSettings, (error: unknown) => console.error('Failed to read the settings again:', error));
  });
  // The user's SMB access set up on another screen (code-leftovers-2026-12-20.md L12).
  const readSmbAgain = useEffectEvent(() => void refreshSmbStatus());
  useEffect(() => watchUserNews({
    onItem: (item) => {
      if (item.type === 'settings') readSettingsAgain();
      else if (item.type === 'smb') readSmbAgain();
    },
    onResync: () => {
      readSettingsAgain();
      readSmbAgain();
    },
  }), []);

  const handleLanguageChange = (lng: UiLanguage) => {
    setPersonalLang(lng);
    setOwnUiLanguage(lng).catch(() => {
      setPersonalLang(i18n.language);
      setStatus({ type: 'error', message: t('settings.language_load_error') });
    });
  };

  const handleCopyDavUrl = async () => {
    const copied = await copyTextToClipboard(davUrl);
    if (copied) {
      setDavCopiedAt(Date.now());
    }
  };

  const smbSharePath = `\\\\${typeof window !== 'undefined' ? window.location.hostname : 'server'}\\${smbStatus?.share || 'rag'}`;

  const handleCopySmbPath = async () => {
    const copied = await copyTextToClipboard(smbSharePath);
    if (copied) {
      setSmbCopiedAt(Date.now());
    }
  };

  // The client already unwrapped the backend's string / {error} / {detail}
  // shapes into `message` — see lib/api/errors.ts.
  const readApiError = (error: unknown, fallback: string) =>
    (isApiError(error) && error.message) || fallback;

  const loadPhotoSettings = async () => {
    setPhotoSettingsLoading(true);
    setPhotoSettingsError(null);
    try {
      const { data } = await apiClient.get(apiUrl(routes.photoIndexSettings));
      setPhotoSettings({
        mode: data?.mode === 'whitelist' ? 'whitelist' : 'blacklist',
        directories: Array.isArray(data?.directories) ? data.directories : [],
        extensions: Array.isArray(data?.extensions) ? data.extensions : [],
      });
    } catch (error) {
      setPhotoSettingsError(readApiError(error, t('settings.photo_index.load_error')));
    } finally {
      setPhotoSettingsLoading(false);
    }
  };

  const openPhotoSettings = async () => {
    setPhotoSettingsOpen(true);
    await loadPhotoSettings();
  };

  const isDescendantPhotoPath = (parent: string, candidate: string) => {
    if (parent === '/') return candidate !== '/';
    return candidate.startsWith(`${parent.replace(/\/$/, '')}/`);
  };

  const togglePhotoDirectory = (path: string, enabled: boolean) => {
    setPhotoSettings((current) => {
      if (!current) return current;
      return {
        ...current,
        directories: current.directories.map((dir) => (
          dir.path === path || isDescendantPhotoPath(path, dir.path)
            ? { ...dir, enabled }
            : dir
        )),
      };
    });
  };

  const togglePhotoExtension = (extension: string, enabled: boolean) => {
    setPhotoSettings((current) => {
      if (!current) return current;
      return {
        ...current,
        extensions: current.extensions.map((item) => (
          item.extension === extension ? { ...item, enabled } : item
        )),
      };
    });
  };

  const savePhotoSettings = async () => {
    if (!photoSettings) return;
    setPhotoSettingsSaving(true);
    setPhotoSettingsError(null);
    try {
      const { data } = await apiClient.patch(apiUrl(routes.photoIndexSettings), {
        mode: photoSettings.mode,
        directories: photoSettings.directories.map((dir) => ({
          path: dir.path,
          enabled: dir.enabled,
        })),
        extensions: photoSettings.extensions.map((item) => ({
          extension: item.extension,
          enabled: item.enabled,
        })),
      });
      setPhotoSettings({
        mode: data?.mode === 'whitelist' ? 'whitelist' : 'blacklist',
        directories: Array.isArray(data?.directories) ? data.directories : [],
        extensions: Array.isArray(data?.extensions) ? data.extensions : [],
      });
      setStatus({ type: 'success', message: t('settings.photo_index.save_success'), at: config });
      setPhotoSettingsOpen(false);
    } catch (error) {
      setPhotoSettingsError(readApiError(error, t('settings.photo_index.save_error')));
    } finally {
      setPhotoSettingsSaving(false);
    }
  };

  const openRootAclEditor = async () => {
    setRootAclLoading(true);
    try {
      const resp = await apiClient.get(apiUrl(routes.metadata, { ino: 1 }));
      const data = resp.data;
      setRootAcl(data?.acl || { entries: {}, inherit: true, inherit_owner: false });
      setRootAclDialogOpen(true);
    } catch (error) {
      console.error('Failed to fetch root ACL:', error);
      setStatus({ type: 'error', message: t('settings.root_acl_load_error') });
    } finally {
      setRootAclLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;

    setSaving(true);
    setStatus(null);
    try {
      let saved = config;
      if (user?.is_admin) {
        await saveRuntimeConfig(config, loadedConfig ?? config);
        try {
          saved = await getRuntimeConfig();
          setConfig(saved);
        } catch (refreshError) {
          console.error('Failed to refresh runtime config after save:', refreshError);
        }
      }
      setLoadedConfig(saved);
      if (onConfigChange) await onConfigChange();
      setStatus({ type: 'success', message: t('settings.save_success'), at: saved });
    } catch (error) {
      console.error('Failed to update config:', error);
      // The server checks the settings and names each value it refused.
      const refused = settingErrorsOf(error);
      setStatus({
        type: 'error',
        message: refused.length > 0 ? `${t('settings.save_error')}: ${describeSettingErrors(refused, t)}` : t('settings.save_error'),
      });
    } finally {
      setSaving(false);
    }
  };

  const rootAclSection = user?.is_admin ? (
    <div className={`settings-acl-row ${styles.rootAclSection}`}>
      <div>
        <div className={styles.settingTitle}>{t('settings.root_acl_title')}</div>
        <div className={styles.settingDescription}>{t('settings.root_acl_desc')}</div>
      </div>
      <div className={`settings-acl-actions ${styles.rootAclActions}`}>
        <button onClick={openRootAclEditor} disabled={rootAclLoading} className="ui-secondary-action settings-acl-button">
          {rootAclLoading ? t('common.loading') : t('settings.edit_root_acl')}
        </button>
      </div>
    </div>
  ) : null;

  if (isAdmin && loading) return <div className={`ui-loading-note ${styles.configLoading}`}>{t('common.loading')}</div>;
  // The admin's own copy once loaded (it reflects a save at once), the shell
  // config otherwise.
  const photoExplorerEnabled = config?.photo_explorer_enabled ?? shellConfig?.photo_explorer_enabled ?? false;

  return (
    <div ref={settingsScrollRef} className={`app-gutter ui-oscroll ${styles.page}`}>
      <div className="settings-header">
        <div className={styles.headerNav}>
          {onMenuClick && (
            <DrawerMenuButton onClick={onMenuClick} />
          )}
          {!isMobile && (
            <button
              type="button"
              onClick={() => openTab('explorer')}
              aria-label={t('settings.backToExplorer')}
              title={t('settings.backToExplorer')}
              className={`glass ${styles.backButton}`}
            >
              <ArrowLeft size={20} />
            </button>
          )}
        </div>
        <div className={styles.headerText}>
          <h2 className={styles.pageTitle}>{t('sidebar.menu.settings')}</h2>
          <p className={styles.pageDescription}>{t('settings.description')}</p>
        </div>
      </div>

      <div className={`settings-stack ${styles.sectionStack}`}>
        <section className="glass settings-card">
          <h3 className={styles.cardTitle}>
            <Palette size={20} /> {t('settings.appearance.title')}
          </h3>
          <p className={styles.appearanceDescription}>
            {t('settings.appearance.desc')}
          </p>
          <div className="ui-tab-group is-stretch" role="radiogroup" aria-label={t('settings.appearance.title')}>
            {THEME_PREFERENCES.map((option) => {
              const Icon = THEME_ICONS[option] ?? Palette;
              return (
                <button
                  key={option}
                  type="button"
                  role="radio"
                  aria-checked={preference === option}
                  onClick={() => setPreference(option)}
                  className={`ui-tab-btn${preference === option ? ' is-active' : ''}`}
                >
                  <Icon size={14} />
                  {t(`settings.appearance.${option}`, themeLabel(option))}
                </button>
              );
            })}
          </div>
          {preference === 'system' && (
            <div className={styles.systemThemeNote}>
              {t('settings.appearance.systemResolved', {
                theme: t(`settings.appearance.${theme}`, themeLabel(theme)),
              })}
            </div>
          )}
          <div className={styles.viewerNote}>
            {t('settings.appearance.viewerNote')}
          </div>
        </section>

        <section className="glass settings-card">
          <h3 className={styles.cardTitleNoDescription}>
            <Languages size={20} /> {t('settings.personal_lang')}
          </h3>
          <div className={`settings-lang-row ${styles.languageOptions}`}>
            <button onClick={() => handleLanguageChange('ja')} className={`glass settings-lang-button ${styles.languageButton} ${(personalLang === 'ja') ? styles.languageButtonSelected : styles.languageButtonUnselected}`}>{t('settings.languageOptions.ja')}</button>
            <button onClick={() => handleLanguageChange('en')} className={`glass settings-lang-button ${styles.languageButton} ${(personalLang === 'en') ? styles.languageButtonSelected : styles.languageButtonUnselected}`}>{t('settings.languageOptions.en')}</button>
          </div>
          <div className={`settings-theme-row ${styles.showHiddenRow}`}>
            <div className={styles.settingText}>
              <div className={styles.settingTitle}>{t('settings.show_hidden')}</div>
              <div className={styles.settingDescription}>{t('settings.show_hidden_desc')}</div>
            </div>
            <label className="switch"><input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /><span className="slider round"></span></label>
          </div>
          <div className={`settings-quick-actions ${styles.quickActions}`}>
            {photoExplorerEnabled && (
              <button
                type="button"
                onClick={openPhotoSettings}
                className="ui-secondary-action settings-quick-button"
              >
                <ImageIcon size={16} />
                {t('settings.photo_index.button')}
              </button>
            )}
            <button
              type="button"
              onClick={() => shortcutHelp.open()}
              className="ui-secondary-action settings-quick-button"
            >
              <Keyboard size={16} />
              {t('settings.shortcuts.button')}
            </button>
          </div>
        </section>

        <section className="glass settings-card">
          <div className={`settings-card-head ${styles.cardHead}`}>
            <div className={styles.cardHeadText}>
              <h3 className={styles.cardTitle}>
                <Link2 size={20} /> {t('settings.webdav.title')}
              </h3>
              <p className={styles.cardDescription}>
                {t('settings.webdav.description')}
              </p>
            </div>
          </div>

          <div className={`settings-form-row ${styles.addressRow}`}>
            <div className={styles.addressField}>
              <div className={styles.addressLabel}>
                {t('settings.webdav.url_label')}
              </div>
              <div
                className={styles.addressValue}
              >
                {davUrl}
              </div>
            </div>
            <button
              type="button"
              onClick={handleCopyDavUrl}
              className="ui-secondary-action settings-form-button"
            >
              {davCopiedAt ? <Check size={16} /> : <Copy size={16} />}
              {davCopiedAt ? t('common.copied') : t('common.copy')}
            </button>
          </div>
        </section>

        {smbStatus?.enabled && (
          <section className="glass settings-card">
            <div className={`settings-card-head ${styles.cardHead}`}>
              <div className={styles.cardHeadText}>
                <h3 className={styles.cardTitle}>
                  <HardDrive size={20} /> {t('settings.smb.title')}
                </h3>
                <p className={styles.cardDescription}>
                  {smbStatus.provisioned
                    ? t('settings.smb.description_ready')
                    : t('settings.smb.description')}
                </p>
              </div>
            </div>

            <div className={`settings-form-row ${styles.addressRow}`}>
              <div className={styles.addressField}>
                <div className={styles.addressLabel}>
                  {t('settings.smb.address_label')}
                </div>
                <div
                  className={styles.addressValue}
                >
                  {smbSharePath}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCopySmbPath}
                className="ui-secondary-action settings-form-button"
              >
                {smbCopiedAt ? <Check size={16} /> : <Copy size={16} />}
                {smbCopiedAt ? t('common.copied') : t('common.copy')}
              </button>
              <button
                type="button"
                onClick={() => setSmbModalOpen(true)}
                className="ui-secondary-action settings-form-button-lg"
              >
                <HardDrive size={16} />
                {smbStatus.provisioned
                  ? t('settings.smb.resync_button')
                  : t('settings.smb.enable_button')}
              </button>
            </div>
          </section>
        )}


        <section className="glass settings-card">
          <h3 className={styles.cardTitleNoDescription}>
            <Wifi size={20} /> {t('settings.network_status')}
          </h3>
          <div className={styles.networkStatus}>
            <div className={`settings-speed-row ${styles.speedRow}`}>
              <div className={styles.speedReadout}>
                <div className={styles.speedLabel}>{t('settings.download_speed')}</div>
                <div className={styles.speedValue}>{networkSpeed !== null
                  ? `${networkSpeed} Mbps${speedMeasured ? '' : ` (${t('settings.speed_estimated')})`}`
                  : testingSpeed ? t('common.testing') : t('common.unknown')}</div>
              </div>
              <button onClick={async () => { setTestingSpeed(true); await runSpeedTest(); setTestingSpeed(false); }} disabled={testingSpeed} className={`glass settings-speed-button ${styles.retestButton} ${testingSpeed ? styles.retestButtonTesting : styles.retestButtonIdle}`}>
                <RefreshCw size={16} className={testingSpeed ? 'animate-spin' : ''} />
                {testingSpeed ? t('common.testing') : t('settings.retest')}
              </button>
            </div>
            <div className={styles.networkDetail}>{t('settings.save_data')}: {saveData === null ? t('common.unknown') : saveData ? t('common.enabled') : t('common.disabled')}</div>
            <div className={styles.networkDetail}>{t('settings.effective_type')}: {effectiveType ?? t('common.unknown')}</div>
            <div className={styles.networkDetail}>{t('settings.connection_type')}: {connectionType ?? t('common.unknown')}</div>
          </div>
        </section>

        {isAdmin && !config && (
          <section className="glass settings-card">
            <div className={`ui-loading-note ${styles.configLoadError}`}>{status?.message || t('settings.load_error')}</div>
          </section>
        )}

        {isAdmin && config && (
          <section className="glass settings-card">
            <UnifiedConfigForm
              mode="runtime"
              config={config}
              setConfig={setConfig as React.Dispatch<React.SetStateAction<UnifiedConfig>>}
              saving={saving}
              dirty={JSON.stringify(loadedConfig) !== JSON.stringify(config)}
              error={status?.type === 'error' ? status.message : null}
              notice={status?.type === 'success' && status.at === config ? status.message : null}
              onSubmit={handleSubmit}
              submitLabel={saving ? t('settings.saving') : t('settings.save')}
              beforeBackendsSection={rootAclSection}
            />
          </section>
        )}
      </div>


      {photoSettingsOpen && (
        <div
          className={`modal-backdrop modal-backdrop--center ${styles.photoModalBackdrop}`}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPhotoSettingsOpen(false);
          }}
        >
          <div
            className={`modal-sheet ${styles.photoModal}`}
            ref={modalLayerRef}
            role="dialog"
            aria-modal="true"
            aria-label={t('settings.photo_index.title')}
          >
            <div
              className={styles.photoModalHeader}
            >
              <div className={styles.photoModalTitle}>
                <SlidersHorizontal size={18} />
                <span className="ui-text-ellipsis" >
                  {t('settings.photo_index.title')}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPhotoSettingsOpen(false)}
                className="ui-icon-button ui-icon-button--framed"
                aria-label={t('common.close')}
                title={t('common.close')}
              >
                <X size={16} />
              </button>
            </div>

            <div className={styles.photoModalBody}>
              {photoSettingsLoading ? (
                <div className={styles.photoModalLoading}>
                  <Loader2 size={18} className="animate-spin" />
                  {t('common.loading')}
                </div>
              ) : photoSettings ? (
                <>
                  <section className={`settings-photo-row ${styles.photoToolbar}`}>
                    <div className={styles.modeSwitch}>
                      {(['blacklist', 'whitelist'] as PhotoIndexMode[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setPhotoSettings((current) => current ? { ...current, mode } : current)}
                          className={`${photoSettings.mode === mode ? 'ui-primary-action' : 'ui-secondary-action'} ${styles.modeButton}`}
                        >
                          {mode === 'blacklist'
                            ? <X size={16} strokeWidth={3} className={styles.blacklistIcon} />
                            : <Check size={16} strokeWidth={3} className={styles.whitelistIcon} />}
                          {mode === 'blacklist'
                            ? t('settings.photo_index.blacklist')
                            : t('settings.photo_index.whitelist')}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={loadPhotoSettings}
                      className="ui-secondary-action"

                    >
                      <RefreshCw size={16} />
                      {t('photos.buttons.refresh')}
                    </button>
                  </section>

                  <section>
                    <h4 className={styles.ruleSectionTitle}>
                      <FileType size={16} /> {t('settings.photo_index.extensions')}
                    </h4>
                    {photoSettings.extensions.length > 0 ? (
                      <div className={`settings-ext-grid ${styles.extensionGrid}`}>
                        {photoSettings.extensions.map((item) => (
                          <label
                            key={item.extension}
                            className={`glass ${styles.extensionOption}`}
                          >
                            <PhotoRuleCheckbox
                              mode={photoSettings.mode}
                              enabled={item.enabled}
                              onEnabledChange={(enabled) => togglePhotoExtension(item.extension, enabled)}
                            />
                            <span className={styles.extensionName}>.{item.extension}</span>
                            <span className={styles.assetCount}>{item.asset_count}</span>
                          </label>
                        ))}
                      </div>
                    ) : (
                      <div className={styles.extensionsEmpty}>{t('settings.photo_index.no_extensions')}</div>
                    )}
                  </section>

                  <section>
                    <h4 className={styles.ruleSectionTitle}>
                      <FolderTree size={16} /> {t('settings.photo_index.directories')}
                    </h4>
                    <div className={`settings-ext-list ${styles.directoryList}`}>
                      {photoSettings.directories.map((dir) => (
                        <label
                          key={dir.path}
                          className={styles.directoryOption}
                          style={{ '--depth': dir.depth } as React.CSSProperties}
                        >
                          <PhotoRuleCheckbox
                            mode={photoSettings.mode}
                            enabled={dir.enabled}
                            onEnabledChange={(enabled) => togglePhotoDirectory(dir.path, enabled)}
                          />
                          <FolderTree size={14} className={styles.directoryIcon} />
                          <span className={`ui-text-ellipsis ${styles.directoryName}`}>
                            {dir.path === '/' ? '/' : dir.name}
                          </span>
                          <span className={styles.assetCount}>{dir.asset_count}</span>
                        </label>
                      ))}
                      {photoSettings.directories.length === 0 && (
                        <div className={styles.directoriesEmpty}>
                          {t('settings.photo_index.no_directories')}
                        </div>
                      )}
                    </div>
                  </section>
                </>
              ) : null}

              {photoSettingsError && (
                <div className={styles.photoModalError}>
                  {photoSettingsError}
                </div>
              )}
            </div>

            <div className={styles.photoModalFooter}>
              <button
                type="button"
                onClick={() => setPhotoSettingsOpen(false)}
                className="ui-secondary-action"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={savePhotoSettings}
                disabled={!photoSettings || photoSettingsLoading || photoSettingsSaving}
                className="ui-primary-action"
              >
                {photoSettingsSaving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                {photoSettingsSaving ? t('settings.saving') : t('common.save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {rootAclDialogOpen && rootAcl && (
        <AclEditor
          fileId={1}
          initialAcl={rootAcl}
          ownerUid={0}
          ownerGid={0}
          isDir={true}
          isAdmin={true}
          onClose={() => setRootAclDialogOpen(false)}
          onSave={async () => {
            setRootAclDialogOpen(false);
            try {
              const resp = await apiClient.get(apiUrl(routes.metadata, { ino: 1 }));
              setRootAcl(resp.data?.acl || { entries: {}, inherit: true, inherit_owner: false });
            } catch (e) {
              console.error('Failed to refresh root ACL', e);
            }
          }}
        />
      )}

      <EnableSmbModal
        isOpen={smbModalOpen}
        onClose={() => setSmbModalOpen(false)}
        username={smbStatus?.username || user?.username || ''}
        onEnabled={() => void refreshSmbStatus()}
      />

      {status?.type === 'error' && !user?.is_admin && (
        <div className={styles.statusError}>
          <AlertCircle size={16} />
          {status.message}
        </div>
      )}
      <OverlayScrollbar targetRef={settingsScrollRef} />
    </div>
  );
};

export default Settings;
