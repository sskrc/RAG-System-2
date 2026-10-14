import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { api, apiClient, isApiError } from '../../lib/api';
import { AlertCircle, ArrowLeft, Check, CheckCircle, Copy, FileType, FolderTree, HardDrive, Image as ImageIcon, Keyboard, Languages, Link2, Loader2, Menu, Monitor, Moon, Palette, Save, SlidersHorizontal, RefreshCw, Sun, Wifi, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useUser } from '../UserContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import i18n from '../../i18n';
import AclEditor from '../FileExplorer/Modals/AclEditor';
import EnableSmbModal from './EnableSmbModal';
import UnifiedConfigForm from '../Config/UnifiedConfigForm';
import OverlayScrollbar from '../common/OverlayScrollbar';
import { normalizeConfig, type UnifiedConfig } from '../../types/config';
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
import { getRuntimeConfig, saveRuntimeConfig, validateUnifiedConfig } from '../../services/configService';
import { copyTextToClipboard } from '../../utils/clipboard';
import styles from './Settings.module.css';

interface SettingsProps {
  onConfigChange?: () => void | Promise<void>;
  onNavigate?: (tab: string) => void;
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
  // The checked box is the app's status triple (soft fill + border + coloured
  // glyph), the same one the error banner further down uses. Its border was a
  // 0.7 alpha of the raw green/red, which no token carries, so it steps down
  // to --*-border, the family's outline.
  const activeColor = isWhitelist ? 'var(--success)' : 'var(--danger)';
  const activeBackground = isWhitelist ? 'var(--success-soft)' : 'var(--danger-soft)';
  const activeBorder = isWhitelist ? 'var(--success-border)' : 'var(--danger-border)';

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
        className={styles.ruleCheckboxBox}
        style={{
          borderRadius: 'var(--radius-1)',
          border: `1px solid ${selected ? activeBorder : 'var(--border-color)'}`,
          background: selected ? activeBackground : 'var(--surface-color)',
          color: selected ? activeColor : 'transparent',
        }}
      >
        {selected && (isWhitelist ? <Check size={15} strokeWidth={3} /> : <X size={15} strokeWidth={3} />)}
      </span>
    </>
  );
};

const Settings: React.FC<SettingsProps> = ({ onConfigChange, onNavigate, onMenuClick }) => {
  const { t } = useTranslation();
  const { preference, theme, setPreference } = useTheme();
  const { user, showHidden, setShowHidden, networkSpeed, runSpeedTest, saveData, effectiveType, connectionType } = useUser();
  // GET /config carries secrets and is admin-only. Everyone else gets the
  // personal sections, which never needed it (PA-197).
  const isAdmin = Boolean(user?.is_admin);
  const shellConfig = useOptionalConfig()?.config ?? null;
  // The list the `?` key opens, generated from the shortcut registry. This
  // button had its own hand-written copy, which drifted: it still said the
  // player's ←/→ seek 5 seconds after they became file navigation (PA-289).
  const shortcutHelp = useShortcutHelp();
  const [config, setConfig] = useState<UnifiedConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [rootAclDialogOpen, setRootAclDialogOpen] = useState(false);
  const [rootAcl, setRootAcl] = useState<{ entries: Record<string, string[]>; inherit: boolean; inherit_owner: boolean } | null>(null);
  const [rootAclLoading, setRootAclLoading] = useState(false);
  const [isPhysicalRoot, setIsPhysicalRoot] = useState(false);
  const [testingSpeed, setTestingSpeed] = useState(false);
  const [personalLang, setPersonalLang] = useState(i18n.language);
  const [photoSettingsOpen, setPhotoSettingsOpen] = useState(false);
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
        const runtimeConfig = await getRuntimeConfig(i18n.language || 'ja');
        if (cancelled) return;
        setConfig(normalizeConfig(runtimeConfig, i18n.language || 'ja'));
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
    void runSpeedTest();
  }, [runSpeedTest]);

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
      const { data } = await apiClient.get(api.fs('smb/status'));
      setSmbStatus(data);
    } catch {
      setSmbStatus(null);
    }
  }, []);

  useEffect(() => {
    void refreshSmbStatus();
  }, [refreshSmbStatus]);

  const handleLanguageChange = (lng: string) => {
    setPersonalLang(lng);
    i18n.changeLanguage(lng);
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
      const { data } = await apiClient.get(api.fs('photos/index-settings'));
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
      const { data } = await apiClient.patch(api.fs('photos/index-settings'), {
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
      setStatus({ type: 'success', message: t('settings.photo_index.save_success') });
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
      const resp = await apiClient.get(api.fs('metadata/1'));
      const data = resp.data;
      const isPhysical = data?.storage_mode === 'FileSystem';
      setIsPhysicalRoot(!!isPhysical);
      setRootAcl(data?.acl || { entries: {}, inherit: true, inherit_owner: false });
      if (!isPhysical) setRootAclDialogOpen(true);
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

    const validationError = validateUnifiedConfig(config, 'runtime');
    if (validationError) {
      setStatus({ type: 'error', message: validationError });
      return;
    }

    setSaving(true);
    setStatus(null);
    try {
      if (user?.is_admin) {
        await saveRuntimeConfig(config);
        try {
          const refreshedConfig = await getRuntimeConfig(i18n.language || 'ja');
          setConfig(normalizeConfig(refreshedConfig, i18n.language || 'ja'));
        } catch (refreshError) {
          console.error('Failed to refresh runtime config after save:', refreshError);
        }
      }
      if (onConfigChange) await onConfigChange();
      setStatus({ type: 'success', message: t('settings.save_success') });
    } catch (error) {
      console.error('Failed to update config:', error);
      setStatus({ type: 'error', message: t('settings.save_error') });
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
        {isPhysicalRoot && <div className={`settings-acl-note ${styles.physicalRootNotice}`}>{t('settings.physical_root_notice')}</div>}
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
            <button onClick={onMenuClick} className="mobile-only-flex glass ui-drawer-button">
              <Menu size={20} />
            </button>
          )}
          {onNavigate && !isMobile && (
            <button onClick={() => onNavigate('explorer')} className={`glass ${styles.backButton}`}>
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
            <button onClick={() => handleLanguageChange('ja')} className={`glass settings-lang-button ${styles.languageButton} ${(personalLang === 'ja') ? styles.languageButtonSelected : styles.languageButtonUnselected}`} style={{ borderRadius: 'var(--radius-3)', border: personalLang === 'ja' ? '2px solid var(--accent-primary)' : '1px solid var(--border-color)' }}>{t('settings.languageOptions.ja')}</button>
            <button onClick={() => handleLanguageChange('en')} className={`glass settings-lang-button ${styles.languageButton} ${(personalLang === 'en') ? styles.languageButtonSelected : styles.languageButtonUnselected}`} style={{ borderRadius: 'var(--radius-3)', border: personalLang === 'en' ? '2px solid var(--accent-primary)' : '1px solid var(--border-color)' }}>{t('settings.languageOptions.en')}</button>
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
                <div className={styles.speedValue}>{networkSpeed !== null ? `${networkSpeed} Mbps` : t('common.testing')}</div>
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
              error={status?.type === 'error' ? status.message : null}
              onSubmit={handleSubmit}
              submitLabel={saving ? t('settings.saving') : t('settings.save')}
              beforeBackendsSection={rootAclSection}
            />

            {status?.type === 'success' && (
              <div className={styles.statusSuccess}>
                <CheckCircle size={16} />
                {status.message}
              </div>
            )}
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
                          style={{
                            padding: 'var(--space-3) var(--space-4)',
                            paddingLeft: `${10 + dir.depth * 18}px`,
                          }}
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
              const resp = await apiClient.get(api.fs('files/1/metadata'));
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
