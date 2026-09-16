import React, { useEffect, useEffectEvent, useState } from 'react';
import { api, apiClient, isApiError } from '../../lib/api';
import { AlertCircle, ArrowLeft, Check, CheckCircle, Copy, FileType, FolderTree, HardDrive, Image as ImageIcon, Keyboard, Languages, Link2, Loader2, Menu, Monitor, Moon, Palette, Save, SlidersHorizontal, RefreshCw, Sun, Wifi, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useUser } from '../UserContext';
import { useIsMobile } from '../../hooks/useIsMobile';
import i18n from '../../i18n';
import AclEditor from '../FileExplorer/Modals/AclEditor';
import EnableSmbModal from './EnableSmbModal';
import ShortcutsDialog from './ShortcutsDialog';
import UnifiedConfigForm from '../Config/UnifiedConfigForm';
import { normalizeConfig, type UnifiedConfig } from '../../types/config';
import { THEME_PREFERENCES, useTheme, type ThemePreference } from '../../theme';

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
        style={{ position: 'absolute', width: '1px', height: '1px', opacity: 0, pointerEvents: 'none' }}
      />
      <span
        aria-hidden="true"
        style={{
          width: '22px',
          height: '22px',
          flexShrink: 0,
          borderRadius: 'var(--radius-1)',
          border: `1px solid ${selected ? activeBorder : 'var(--border-color)'}`,
          background: selected ? activeBackground : 'var(--surface-color)',
          color: selected ? activeColor : 'transparent',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          transition: 'background var(--duration-fast) var(--ease-standard), border-color var(--duration-fast) var(--ease-standard), color var(--duration-fast) var(--ease-standard)',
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
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const isMobile = useIsMobile();
  const cardPadding = isMobile ? '16px' : '24px';
  const stackGap = isMobile ? '24px' : '32px';
  const davUrl = typeof window !== 'undefined' ? new URL('/dav/', window.location.origin).href : '/dav/';

  // Read the latest translation without making the one-shot config load re-run
  // (and reset `loading` / discard unsaved edits) whenever the language changes.
  const loadErrorMessage = useEffectEvent(() => t('settings.load_error', 'Failed to load settings'));

  useEffect(() => {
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
  }, []);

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
      setPhotoSettingsError(readApiError(error, t('settings.photo_index.load_error', 'Failed to load image settings')));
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
      setStatus({ type: 'success', message: t('settings.photo_index.save_success', 'Image settings updated successfully') });
      setPhotoSettingsOpen(false);
    } catch (error) {
      setPhotoSettingsError(readApiError(error, t('settings.photo_index.save_error', 'Failed to save image settings')));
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
      setStatus({ type: 'error', message: t('settings.root_acl_load_error', 'Failed to load root ACL') });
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
      setStatus({ type: 'success', message: t('settings.save_success', 'Settings updated successfully') });
    } catch (error) {
      console.error('Failed to update config:', error);
      setStatus({ type: 'error', message: t('settings.save_error', 'Failed to update settings') });
    } finally {
      setSaving(false);
    }
  };

  const rootAclSection = user?.is_admin ? (
    <div style={{
      marginTop: 'var(--space-7)',
      borderTop: '1px solid var(--border-color)',
      paddingTop: 'var(--space-6)',
      display: 'flex',
      flexDirection: isMobile ? 'column' : 'row',
      alignItems: isMobile ? 'stretch' : 'center',
      justifyContent: 'space-between',
      gap: 'var(--space-6)'
    }}>
      <div>
        <div style={{ fontWeight: 'var(--weight-semibold)' }}>{t('settings.root_acl_title', 'Root ACL (/)')}</div>
        <div style={{ fontSize: 'var(--text-3)', color: 'var(--text-muted)' }}>{t('settings.root_acl_desc', 'Manage ACL entries for the root directory.')}</div>
      </div>
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--space-4)',
        alignItems: isMobile ? 'stretch' : 'flex-end'
      }}>
        <button onClick={openRootAclEditor} disabled={rootAclLoading} className="ui-secondary-action" style={{ width: isMobile ? '100%' : 'auto' }}>
          {rootAclLoading ? t('common.loading', 'Loading...') : t('settings.edit_root_acl', 'Edit Root ACL')}
        </button>
        {isPhysicalRoot && <div style={{ fontSize: 'var(--text-2)', color: 'var(--accent-primary)', textAlign: isMobile ? 'left' : 'right', maxWidth: isMobile ? 'none' : '200px' }}>{t('settings.physical_root_notice', 'This storage uses OS permissions. DB ACL is disabled.')}</div>}
      </div>
    </div>
  ) : null;

  if (loading) return <div className="p-6" style={{ color: 'var(--text-primary)' }}>{t('common.loading', 'Loading settings...')}</div>;
  if (!config) return <div className="p-6" style={{ color: 'var(--danger)' }}>{status?.message || t('settings.load_error', 'Failed to load configuration')}</div>;

  return (
    <div style={{ maxWidth: '100%', margin: 0, width: '100%', height: '100%', minHeight: 0, overflowX: 'hidden', overflowY: 'auto', flex: 1 }}>
      <div style={{ marginBottom: stackGap, display: 'flex', alignItems: 'center', gap: 'var(--space-6)', flexWrap: isMobile ? 'wrap' : 'nowrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', flexShrink: 0 }}>
          {onMenuClick && (
            <button onClick={onMenuClick} className="mobile-only-flex glass" style={{ padding: 'var(--space-4)', border: 'none', color: 'var(--text-primary)', borderRadius: 'var(--radius-3)', cursor: 'pointer', alignItems: 'center', justifyContent: 'center' }}>
              <Menu size={20} />
            </button>
          )}
          {onNavigate && !isMobile && (
            <button onClick={() => onNavigate('explorer')} className="glass" style={{ padding: 'var(--space-4)', borderRadius: 'var(--radius-3)', border: '1px solid var(--border-color)', background: 'var(--surface-hover)', cursor: 'pointer', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <ArrowLeft size={20} />
            </button>
          )}
        </div>
        <div style={{ minWidth: 0, flex: 1 }}>
          <h2 style={{ fontSize: 'var(--text-page-title)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-2)' }}>{t('sidebar.menu.settings')}</h2>
          <p style={{ color: 'var(--text-muted)' }}>{t('settings.description', 'Manage individual and system configuration.')}</p>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: stackGap }}>
        <section className="glass" style={{ padding: cardPadding, borderRadius: 'var(--radius-4)' }}>
          <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
            <Palette size={20} /> {t('settings.appearance.title', 'Appearance')}
          </h3>
          <p style={{ fontSize: 'var(--text-3)', color: 'var(--text-muted)', marginBottom: 'var(--space-6)' }}>
            {t('settings.appearance.desc', 'Choose the app theme. "System" follows your OS appearance setting.')}
          </p>
          <div className="ui-tab-group is-stretch" role="radiogroup" aria-label={t('settings.appearance.title', 'Appearance')}>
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
            <div style={{ marginTop: 'var(--space-4)', fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
              {t('settings.appearance.systemResolved', 'Currently following your system: {{theme}}', {
                theme: t(`settings.appearance.${theme}`, themeLabel(theme)),
              })}
            </div>
          )}
          <div style={{ marginTop: 'var(--space-6)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
            {t('settings.appearance.viewerNote', 'File previews (images, video, 3D and code) always use a dark canvas so media is judged against a neutral ground.')}
          </div>
        </section>

        <section className="glass" style={{ padding: cardPadding, borderRadius: 'var(--radius-4)' }}>
          <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-7)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
            <Languages size={20} /> {t('settings.personal_lang', 'Personal Language')}
          </h3>
          <div style={{ display: 'flex', gap: 'var(--space-5)', flexWrap: isMobile ? 'wrap' : 'nowrap' }}>
            <button onClick={() => handleLanguageChange('ja')} className="glass" style={{ padding: 'var(--space-4) var(--space-7)', borderRadius: 'var(--radius-3)', border: personalLang === 'ja' ? '2px solid var(--accent-primary)' : '1px solid var(--border-color)', cursor: 'pointer', background: personalLang === 'ja' ? 'var(--accent-soft)' : 'transparent', color: 'var(--text-primary)', flex: isMobile ? '1 1 calc(50% - 6px)' : '0 0 auto' }}>{t('settings.languageOptions.ja')}</button>
            <button onClick={() => handleLanguageChange('en')} className="glass" style={{ padding: 'var(--space-4) var(--space-7)', borderRadius: 'var(--radius-3)', border: personalLang === 'en' ? '2px solid var(--accent-primary)' : '1px solid var(--border-color)', cursor: 'pointer', background: personalLang === 'en' ? 'var(--accent-soft)' : 'transparent', color: 'var(--text-primary)', flex: isMobile ? '1 1 calc(50% - 6px)' : '0 0 auto' }}>{t('settings.languageOptions.en')}</button>
          </div>
          <div style={{ marginTop: 'var(--space-8)', display: 'flex', alignItems: isMobile ? 'flex-start' : 'center', justifyContent: 'space-between', gap: 'var(--space-5)', flexDirection: isMobile ? 'column' : 'row' }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 'var(--weight-semibold)' }}>{t('settings.show_hidden', 'Show Hidden Files')}</div>
              <div style={{ fontSize: 'var(--text-3)', color: 'var(--text-muted)' }}>{t('settings.show_hidden_desc', 'Show files and folders starting with a dot.')}</div>
            </div>
            <label className="switch"><input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /><span className="slider round"></span></label>
          </div>
          <div style={{ marginTop: 'var(--space-6)', display: 'flex', flexWrap: 'wrap', gap: 'var(--space-4)', justifyContent: isMobile ? 'stretch' : 'flex-start' }}>
            {config.photo_explorer_enabled && (
              <button
                type="button"
                onClick={openPhotoSettings}
                className="ui-secondary-action"
                style={{ width: isMobile ? '100%' : 'auto', justifyContent: 'center' }}
              >
                <ImageIcon size={16} />
                {t('settings.photo_index.button', '画像に対する設定')}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              className="ui-secondary-action"
              style={{ width: isMobile ? '100%' : 'auto', justifyContent: 'center' }}
            >
              <Keyboard size={16} />
              {t('settings.shortcuts.button', 'Keyboard shortcuts')}
            </button>
          </div>
        </section>

        <section
          className="glass"
          style={{
            padding: cardPadding,
            borderRadius: 'var(--radius-4)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 'var(--space-6)', marginBottom: 'var(--space-6)', flexDirection: isMobile ? 'column' : 'row' }}>
            <div style={{ minWidth: 0 }}>
              <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                <Link2 size={20} /> {t('settings.webdav.title', 'WebDAV / DAV')}
              </h3>
              <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)', margin: 0, lineHeight: 'var(--leading-normal)' }}>
                {t('settings.webdav.description', 'Use the same account as the web frontend in any DAV-compatible app to sync and edit files.')}
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', alignItems: isMobile ? 'stretch' : 'flex-end', gap: 'var(--space-5)' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 'var(--text-2)', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 'var(--space-3)' }}>
                {t('settings.webdav.url_label', 'URL')}
              </div>
              <div
                style={{
                  padding: 'var(--space-5)',
                  borderRadius: 'var(--radius-3)',
                  border: '1px solid var(--border-color)',
                  background: 'var(--surface-hover)',
                  color: 'var(--text-primary)',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                  fontSize: 'var(--text-3)',
                  lineHeight: 'var(--leading-normal)',
                  wordBreak: 'break-all',
                  userSelect: 'all',
                }}
              >
                {davUrl}
              </div>
            </div>
            <button
              type="button"
              onClick={handleCopyDavUrl}
              className="ui-secondary-action"
              style={{ minWidth: isMobile ? '100%' : '140px', justifyContent: 'center' }}
            >
              {davCopiedAt ? <Check size={16} /> : <Copy size={16} />}
              {davCopiedAt ? t('common.copied', 'Copied!') : t('common.copy', 'Copy')}
            </button>
          </div>
        </section>

        {smbStatus?.enabled && (
          <section className="glass" style={{ padding: cardPadding, borderRadius: 'var(--radius-4)' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 'var(--space-6)', marginBottom: 'var(--space-6)', flexDirection: isMobile ? 'column' : 'row' }}>
              <div style={{ minWidth: 0 }}>
                <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                  <HardDrive size={20} /> {t('settings.smb.title', 'SMB / ネットワーク共有')}
                </h3>
                <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)', margin: 0, lineHeight: 'var(--leading-normal)' }}>
                  {smbStatus.provisioned
                    ? t('settings.smb.description_ready', 'Webフロントと同じユーザー名・パスワードでSMB共有にアクセスできます。Authentikでパスワードを変更した場合は再同期してください。')
                    : t('settings.smb.description', 'ログインパスワードを一度確認すると、同じユーザー名・パスワードでSMB共有にアクセスできるようになります。')}
                </p>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', alignItems: isMobile ? 'stretch' : 'flex-end', gap: 'var(--space-5)' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 'var(--text-2)', letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 'var(--space-3)' }}>
                  {t('settings.smb.address_label', '共有パス')}
                </div>
                <div
                  style={{
                    padding: 'var(--space-5)',
                    borderRadius: 'var(--radius-3)',
                    border: '1px solid var(--border-color)',
                    background: 'var(--surface-hover)',
                    color: 'var(--text-primary)',
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                    fontSize: 'var(--text-3)',
                    lineHeight: 'var(--leading-normal)',
                    wordBreak: 'break-all',
                    userSelect: 'all',
                  }}
                >
                  {smbSharePath}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCopySmbPath}
                className="ui-secondary-action"
                style={{ minWidth: isMobile ? '100%' : '140px', justifyContent: 'center' }}
              >
                {smbCopiedAt ? <Check size={16} /> : <Copy size={16} />}
                {smbCopiedAt ? t('common.copied', 'Copied!') : t('common.copy', 'Copy')}
              </button>
              <button
                type="button"
                onClick={() => setSmbModalOpen(true)}
                className="ui-secondary-action"
                style={{ minWidth: isMobile ? '100%' : '200px', justifyContent: 'center' }}
              >
                <HardDrive size={16} />
                {smbStatus.provisioned
                  ? t('settings.smb.resync_button', 'パスワードを再同期')
                  : t('settings.smb.enable_button', 'SMBアクセスを有効化')}
              </button>
            </div>
          </section>
        )}

        <section className="glass" style={{ padding: cardPadding, borderRadius: 'var(--radius-4)' }}>
          <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-7)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
            <Wifi size={20} /> {t('settings.network_status', 'Network Status')}
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
            <div style={{ display: 'flex', alignItems: isMobile ? 'stretch' : 'center', justifyContent: 'space-between', flexDirection: isMobile ? 'column' : 'row', gap: 'var(--space-5)' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 'var(--text-3)', color: 'var(--text-muted)', marginBottom: 'var(--space-2)' }}>{t('settings.download_speed', 'Measured Download Speed')}</div>
                <div style={{ fontSize: 'var(--text-6)', fontWeight: 'var(--weight-bold)', color: 'var(--accent-primary)' }}>{networkSpeed !== null ? `${networkSpeed} Mbps` : t('common.testing', 'Testing...')}</div>
              </div>
              <button onClick={async () => { setTestingSpeed(true); await runSpeedTest(); setTestingSpeed(false); }} disabled={testingSpeed} className="glass" style={{ padding: 'var(--space-4) var(--space-6)', borderRadius: 'var(--radius-3)', border: '1px solid var(--border-color)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-4)', cursor: 'pointer', background: 'var(--surface-hover)', color: 'var(--text-primary)', opacity: testingSpeed ? 0.5 : 1, width: isMobile ? '100%' : 'auto' }}>
                <RefreshCw size={16} className={testingSpeed ? 'animate-spin' : ''} />
                {testingSpeed ? t('common.testing', 'Testing...') : t('settings.retest', 'Test again')}
              </button>
            </div>
            <div style={{ fontSize: 'var(--text-3)', color: 'var(--text-muted)' }}>{t('settings.save_data', 'Data Saver (Save-Data)')}: {saveData === null ? t('common.unknown', 'Unknown') : saveData ? t('common.enabled', 'Enabled') : t('common.disabled', 'Disabled')}</div>
            <div style={{ fontSize: 'var(--text-3)', color: 'var(--text-muted)' }}>{t('settings.effective_type', 'Effective Type')}: {effectiveType ?? t('common.unknown', 'Unknown')}</div>
            <div style={{ fontSize: 'var(--text-3)', color: 'var(--text-muted)' }}>{t('settings.connection_type', 'Connection Type')}: {connectionType ?? t('common.unknown', 'Unknown')}</div>
          </div>
        </section>

        {user?.is_admin && (
          <section className="glass" style={{ padding: cardPadding, borderRadius: 'var(--radius-4)' }}>
            <UnifiedConfigForm
              mode="runtime"
              config={config as UnifiedConfig}
              setConfig={setConfig as React.Dispatch<React.SetStateAction<UnifiedConfig>>}
              saving={saving}
              error={status?.type === 'error' ? status.message : null}
              onSubmit={handleSubmit}
              submitLabel={saving ? t('settings.saving', 'Saving...') : t('settings.save', 'Save All Changes')}
              beforeBackendsSection={rootAclSection}
            />

            {status?.type === 'success' && (
              <div style={{ marginTop: 'var(--space-6)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontSize: 'var(--text-3)', color: 'var(--success)' }}>
                <CheckCircle size={16} />
                {status.message}
              </div>
            )}
          </section>
        )}
      </div>

      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      {photoSettingsOpen && (
        <div
          className="modal-backdrop modal-backdrop--center"
          style={{ padding: 'var(--pad-section)' }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPhotoSettingsOpen(false);
          }}
        >
          <div
            className="modal-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={t('settings.photo_index.title', 'Image settings')}
            style={{
              width: 'min(920px, 100%)',
              maxHeight: 'min(760px, calc(var(--app-viewport-height) - 32px))',
              borderRadius: 'var(--radius-2)',
            }}
          >
            <div
              style={{
                height: '48px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 'var(--space-5)',
                padding: '0 var(--space-5)',
                borderBottom: '1px solid var(--border-color)',
                background: 'var(--surface-hover)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', minWidth: 0, fontWeight: 'var(--weight-bold)' }}>
                <SlidersHorizontal size={18} />
                <span className="ui-text-ellipsis" >
                  {t('settings.photo_index.title', 'Image settings')}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPhotoSettingsOpen(false)}
                className="ui-icon-button ui-icon-button--framed"
                aria-label={t('common.close', 'Close')}
                title={t('common.close', 'Close')}
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ padding: 'var(--pad-card)', overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
              {photoSettingsLoading ? (
                <div style={{ minHeight: '260px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-4)', color: 'var(--text-muted)' }}>
                  <Loader2 size={18} className="animate-spin" />
                  {t('common.loading', 'Loading...')}
                </div>
              ) : photoSettings ? (
                <>
                  <section style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: 'var(--space-4)', alignItems: isMobile ? 'stretch' : 'center', justifyContent: 'space-between' }}>
                    <div style={{ display: 'inline-grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-3)', padding: 'var(--space-2)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-2)', background: 'var(--surface-color)' }}>
                      {(['blacklist', 'whitelist'] as PhotoIndexMode[]).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => setPhotoSettings((current) => current ? { ...current, mode } : current)}
                          className={photoSettings.mode === mode ? 'ui-primary-action' : 'ui-secondary-action'}
                          style={{ minHeight: '34px', justifyContent: 'center' }}
                        >
                          {mode === 'blacklist'
                            ? <X size={16} strokeWidth={3} style={{ color: 'var(--danger)' }} />
                            : <Check size={16} strokeWidth={3} style={{ color: 'var(--success)' }} />}
                          {mode === 'blacklist'
                            ? t('settings.photo_index.blacklist', 'ブラックリスト')
                            : t('settings.photo_index.whitelist', 'ホワイトリスト')}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={loadPhotoSettings}
                      className="ui-secondary-action"
                      style={{ justifyContent: 'center' }}
                    >
                      <RefreshCw size={16} />
                      {t('photos.buttons.refresh', 'Refresh')}
                    </button>
                  </section>

                  <section>
                    <h4 style={{ margin: '0 0 var(--space-4)', fontSize: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                      <FileType size={16} /> {t('settings.photo_index.extensions', '拡張子')}
                    </h4>
                    {photoSettings.extensions.length > 0 ? (
                      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(auto-fill, minmax(150px, 1fr))', gap: 'var(--space-4)' }}>
                        {photoSettings.extensions.map((item) => (
                          <label
                            key={item.extension}
                            className="glass"
                            style={{
                              minHeight: '42px',
                              borderRadius: 'var(--radius-2)',
                              border: '1px solid var(--border-color)',
                              padding: 'var(--space-4)',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 'var(--space-4)',
                              cursor: 'pointer',
                            }}
                          >
                            <PhotoRuleCheckbox
                              mode={photoSettings.mode}
                              enabled={item.enabled}
                              onEnabledChange={(enabled) => togglePhotoExtension(item.extension, enabled)}
                            />
                            <span style={{ fontWeight: 'var(--weight-bold)' }}>.{item.extension}</span>
                            <span style={{ marginLeft: 'auto', fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>{item.asset_count}</span>
                          </label>
                        ))}
                      </div>
                    ) : (
                      <div style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('settings.photo_index.no_extensions', '拡張子がありません')}</div>
                    )}
                  </section>

                  <section>
                    <h4 style={{ margin: '0 0 var(--space-4)', fontSize: 'var(--text-3)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)' }}>
                      <FolderTree size={16} /> {t('settings.photo_index.directories', 'ディレクトリ')}
                    </h4>
                    <div style={{ maxHeight: isMobile ? '300px' : '360px', overflow: 'auto', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-2)' }}>
                      {photoSettings.directories.map((dir) => (
                        <label
                          key={dir.path}
                          style={{
                            minHeight: '34px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 'var(--space-4)',
                            padding: 'var(--space-3) var(--space-4)',
                            paddingLeft: `${10 + dir.depth * 18}px`,
                            borderBottom: '1px solid var(--border-color)',
                            cursor: 'pointer',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <PhotoRuleCheckbox
                            mode={photoSettings.mode}
                            enabled={dir.enabled}
                            onEnabledChange={(enabled) => togglePhotoDirectory(dir.path, enabled)}
                          />
                          <FolderTree size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                          <span className="ui-text-ellipsis" style={{ minWidth: 0 }}>
                            {dir.path === '/' ? '/' : dir.name}
                          </span>
                          <span style={{ marginLeft: 'auto', fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>{dir.asset_count}</span>
                        </label>
                      ))}
                      {photoSettings.directories.length === 0 && (
                        <div style={{ padding: 'var(--space-6)', color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>
                          {t('settings.photo_index.no_directories', '画像のあるディレクトリがありません')}
                        </div>
                      )}
                    </div>
                  </section>
                </>
              ) : null}

              {photoSettingsError && (
                <div style={{ padding: 'var(--space-4) var(--space-5)', borderRadius: 'var(--radius-2)', color: 'var(--danger)', background: 'var(--danger-soft)', border: '1px solid var(--danger-border)' }}>
                  {photoSettingsError}
                </div>
              )}
            </div>

            <div style={{ padding: 'var(--space-5)', borderTop: '1px solid var(--border-color)', display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-4)', background: 'var(--surface-color)' }}>
              <button
                type="button"
                onClick={() => setPhotoSettingsOpen(false)}
                className="ui-secondary-action"
              >
                {t('common.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                onClick={savePhotoSettings}
                disabled={!photoSettings || photoSettingsLoading || photoSettingsSaving}
                className="ui-primary-action"
              >
                {photoSettingsSaving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
                {photoSettingsSaving ? t('settings.saving', 'Saving...') : t('common.save', 'Save')}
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
        <div style={{ marginTop: 'var(--space-8)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--danger)' }}>
          <AlertCircle size={16} />
          {status.message}
        </div>
      )}
    </div>
  );
};

export default Settings;
