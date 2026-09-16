import React, { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { useTranslation } from 'react-i18next';
import {
  Save,
  AlertCircle,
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
  ChevronDown,
  ExternalLink,
} from 'lucide-react';
import type { UnifiedConfig } from '../../types/config';
import { AI_ENDPOINT_SERVICES, parseAiEndpoints } from '../../types/config';
import { startGoogleDriveOAuth, uploadFavicon } from '../../services/configService';
import { useIsMobile } from '../../hooks/useIsMobile';
import { applyBrandingFavicon } from '../../utils/favicon';
import ExternalServicesSection from './ExternalServicesSection';

const CustomDropdown = ({ options, value, onChange, icon: Icon, disabled = false }: any) => {
  const [isOpen, setIsOpen] = useState(false);
  const dropdownRef = React.useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const selectedOption = options.find((o: any) => o.value === value) || options[0];
  const isDropdownOpen = !disabled && isOpen;

  return (
    <div
      ref={dropdownRef}
      style={{
        position: 'relative',
        width: '100%',
        opacity: disabled ? 0.55 : 1,
        pointerEvents: disabled ? 'none' : 'auto',
      }}
    >
      <div
        className="glass-input"
        onClick={() => setIsOpen(!isOpen)}
        style={{
          width: '100%',
          padding: '0 var(--space-6)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          cursor: disabled ? 'not-allowed' : 'pointer',
          minHeight: '42px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', minWidth: 0 }}>
          {Icon && <Icon size={18} style={{ opacity: 0.7 }} />}
          <span className="ui-text-ellipsis" style={{ fontWeight: 'var(--weight-semibold)', color: 'var(--text-primary)', fontSize: 'var(--text-3)', minWidth: 0 }}>{selectedOption.label}</span>
        </div>
        <div style={{ opacity: 0.5, transform: isDropdownOpen ? 'rotate(180deg)' : 'none', transition: 'transform var(--duration-base)', display: 'flex' }}>
          <ChevronDown size={18} />
        </div>
      </div>

      {isDropdownOpen && (
        <div
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            right: 0,
            marginTop: 'var(--space-4)',
            background: 'var(--panel-strong)',
            backdropFilter: 'blur(20px)',
            WebkitBackdropFilter: 'blur(20px)',
            border: '1px solid var(--border-color)',
            borderRadius: 'var(--radius-3)',
            overflow: 'hidden',
            zIndex: 100,
            boxShadow: 'var(--shadow-lg)',
          }}
        >
          {options.map((option: any) => (
            <div
              key={option.value}
              onClick={() => {
                if (!option.disabled) {
                  onChange(option.value);
                  setIsOpen(false);
                }
              }}
              style={{
                padding: 'var(--space-5) var(--space-6)',
                cursor: option.disabled ? 'not-allowed' : 'pointer',
                background: value === option.value ? 'var(--info-soft)' : 'transparent',
                color: option.disabled ? 'var(--text-muted)' : value === option.value ? 'var(--info)' : 'var(--text-primary)',
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--space-4)',
                fontSize: 'var(--text-3)',
              }}
            >
              {option.icon && <option.icon size={16} style={{ opacity: option.disabled ? 0.5 : 0.8 }} />}
              <span style={{ fontWeight: value === option.value ? 'var(--weight-semibold)' : 'var(--weight-medium)' }}>{option.label}</span>
              {option.disabled && <Lock size={12} style={{ marginLeft: 'auto', opacity: 0.5 }} />}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

const ToggleRow: React.FC<{
  name: keyof UnifiedConfig;
  checked: boolean;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  label: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
  indent?: number;
}> = ({ name, checked, onChange, label, description, disabled = false, indent = 0 }) => {
  return (
    <label
      style={{
        display: 'flex',
        alignItems: description ? 'flex-start' : 'center',
        gap: 'var(--space-5)',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.55 : 1,
        paddingLeft: indent,
      }}
    >
      <div className="switch" style={{ marginTop: description ? 'var(--space-1)' : 0 }}>
        <input type="checkbox" name={name} checked={checked} onChange={onChange} disabled={disabled} />
        <span className="slider round"></span>
      </div>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', lineHeight: 'var(--leading-normal)' }}>{label}</div>
        {description && (
          <div style={{ marginTop: 'var(--space-2)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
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
  error?: string | null;
  onSubmit: (e: React.FormEvent) => void;
  submitLabel: string;
  beforeBackendsSection?: React.ReactNode;
}

const UnifiedConfigForm: React.FC<UnifiedConfigFormProps> = ({ mode, config, setConfig, saving, error, onSubmit, submitLabel, beforeBackendsSection }) => {
  const { t, i18n } = useTranslation();
  const isMobile = useIsMobile();
  const formPadding = isMobile ? '16px' : '24px';
  const compactGrid = (desktopColumns: string) => (isMobile ? '1fr' : desktopColumns);
  const backendTypeGrid = isMobile ? 'repeat(2, minmax(0, 1fr))' : 'auto auto auto auto';
  const ai = (key: string, fallback: string) => t(`settings.ai.${key}`, fallback);
  const googleOAuthPendingIndexRef = React.useRef<number | null>(null);
  const faviconInputRef = React.useRef<HTMLInputElement | null>(null);
  const [googleOAuthBusyIndex, setGoogleOAuthBusyIndex] = useState<number | null>(null);
  const [googleOAuthStatus, setGoogleOAuthStatus] = useState<Record<number, string>>({});
  const [faviconUploading, setFaviconUploading] = useState(false);
  const devicePolicyOptions = [
    { value: 'cpu', label: ai('deviceOptions.cpu', 'CPU') },
    { value: 'auto', label: ai('deviceOptions.auto', 'Auto') },
    { value: 'cuda', label: ai('deviceOptions.cuda', 'CUDA') },
    { value: 'xpu', label: ai('deviceOptions.xpu', 'XPU') },
    { value: 'mps', label: ai('deviceOptions.mps', 'MPS') },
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
          ? { db_connection: next[index].db_connection || 'metadata.db', storage_pools: next[index].storage_pools?.length ? next[index].storage_pools : [{ path: '', group: 'g1' }] }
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
      const redirectUri = `${window.location.origin}${api.googleDriveOAuthCallback()}`;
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
    } catch (e: any) {
      googleOAuthPendingIndexRef.current = null;
      setGoogleOAuthBusyIndex(null);
      setGoogleOAuthStatus((prev) => ({
        ...prev,
        [index]: e?.response?.data?.error || e?.message || String(t('setup.backend.oauthStartFailed')),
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
    <form onSubmit={onSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-10)' }}>
      {error && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', padding: 'var(--space-6)', borderRadius: 'var(--radius-2)', background: 'var(--danger-soft)', color: 'var(--danger)', border: '1px solid var(--danger-border)' }}>
          <AlertCircle size={20} />
          {error}
        </div>
      )}

      <div>
        <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-7)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--info)' }}>
          <Globe size={22} /> {t('setup.sections.language')}
        </h3>
        <div style={{ display: 'grid', gridTemplateColumns: compactGrid('repeat(auto-fit, minmax(260px, 1fr))'), gap: 'var(--space-7)' }}>
          <div>
            <label style={{ display: 'block', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', marginBottom: 'var(--space-3)' }}>{t('setup.fields.instanceName', 'Instance Name')}</label>
            <input type="text" name="instance_name" value={config.instance_name} onChange={handleChange} className="glass-input" placeholder="RAG-System" />
          </div>
          <div>
            <label
              aria-hidden="true"
              style={{ display: 'block', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', marginBottom: 'var(--space-3)', visibility: 'hidden' }}
            >
              {t('setup.fields.favicon', 'Favicon')}
            </label>
            <input
              ref={faviconInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/x-icon,.ico"
              onChange={handleFaviconChange}
              style={{ display: 'none' }}
            />
            <button
              type="button"
              onClick={() => faviconInputRef.current?.click()}
              disabled={faviconUploading}
              className="glass-input"
              style={{
                width: '100%',
                height: '42px',
                padding: '0 var(--space-6)',
                cursor: faviconUploading ? 'wait' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 'var(--text-3)',
                lineHeight: 'var(--leading-none)',
                fontWeight: 'var(--weight-semibold)',
                color: 'var(--text-primary)',
                opacity: faviconUploading ? 0.7 : 1,
                whiteSpace: 'nowrap',
              }}
            >
              {t('setup.fields.faviconButton', 'ファビコンを設定')}
            </button>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', marginBottom: 'var(--space-3)' }}>{t('setup.fields.systemLang')}</label>
            <CustomDropdown
              icon={Globe}
              value={config.default_language}
              onChange={(val: string) => {
                i18n.changeLanguage(val);
                setConfig((prev) => ({ ...prev, default_language: val }));
              }}
              options={[
                { value: 'ja', label: t('setup.languageOptions.ja') },
                { value: 'en', label: t('setup.languageOptions.en') },
              ]}
            />
          </div>
        </div>
      </div>

      {mode === 'bootstrap' && (
        <div style={{ paddingTop: 'var(--space-8)', borderTop: '1px solid var(--border-color)' }}>
          <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-7)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--info)' }}>
            <HardDrive size={22} /> {t('setup.sections.infra')}
          </h3>
          <div style={{ display: 'grid', gridTemplateColumns: compactGrid('repeat(auto-fit, minmax(240px, 1fr))'), gap: 'var(--space-7)' }}>
            <div>
              <label style={{ display: 'block', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-medium)', marginBottom: 'var(--space-3)' }}>{t('setup.fields.mountPoint', 'Mount Point (System Root)')}</label>
              <input type="text" name="mount_point" value={config.mount_point} onChange={handleChange} placeholder="/mnt/fuse" className="glass-input" required />
            </div>
          </div>
        </div>
      )}

      {beforeBackendsSection}

      <div style={{ paddingTop: 'var(--space-8)', borderTop: '1px solid var(--border-color)' }}>
        <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', justifyContent: 'space-between', alignItems: isMobile ? 'stretch' : 'center', marginBottom: 'var(--space-8)', gap: isMobile ? 'var(--space-5)' : '0' }}>
          <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--info)', margin: 0 }}>
            <Database size={22} /> {t('setup.sections.backends', 'Storage Backends (Virtual Root)')}
          </h3>
          <button type="button" onClick={addBackend} style={{ padding: 'var(--space-4) var(--space-6)', background: 'var(--info-soft)', border: 'none', borderRadius: 'var(--radius-2)', color: 'var(--info)', cursor: 'pointer', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-3)', width: isMobile ? '100%' : 'auto' }}>
            <Plus size={16} /> {t('setup.fields.addBackend', 'Add Backend')}
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 'var(--space-7)' }}>
          {config.backends.map((backend, index) => (
            <div key={index} className="glass" style={{ padding: formPadding, borderRadius: 'var(--radius-4)', border: '1px solid var(--border-color)', background: 'var(--surface-color)' }}>
              <div style={{
                display: 'flex',
                flexDirection: isMobile ? 'column' : 'row',
                justifyContent: 'space-between',
                alignItems: isMobile ? 'stretch' : 'flex-start',
                marginBottom: isMobile ? 'var(--space-7)' : 'var(--space-8)',
                gap: 'var(--space-6)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', width: isMobile ? '100%' : 'auto' }}>
                  {/* Google Drive keeps the violet identity of --accent-secondary,
                      fill and label in the same hue. */}
                  <div style={{ padding: 'var(--space-4)', borderRadius: 'var(--radius-3)', background: backend.backend_type === 'fs' ? 'var(--success-soft)' : backend.backend_type === 'gdrive' ? 'var(--accent-secondary-soft)' : 'var(--info-soft)', color: backend.backend_type === 'fs' ? 'var(--success)' : backend.backend_type === 'gdrive' ? 'var(--accent-secondary)' : 'var(--info)', flexShrink: 0 }}>
                    {backend.backend_type === 'fs' ? <Folder size={20} /> : backend.backend_type === 'gdrive' ? <Cloud size={20} /> : <Database size={20} />}
                  </div>
                  <div style={{ flex: 1 }}>
                    <label style={{ display: 'block', fontSize: 'var(--text-2)', color: 'var(--text-muted)', marginBottom: 'var(--space-3)' }}>
                      {t('setup.backend.mountPath')}
                    </label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', width: '100%' }}>
                      <span style={{ color: 'var(--info)', fontWeight: 'var(--weight-bold)', fontSize: 'var(--text-4)' }}>/</span>
                      <input
                        type="text"
                        value={backend.name === 'Default' ? '' : backend.name}
                        onChange={(e) => handleBackendChange(index, 'name', normalizeMountPathInput(e.target.value))}
                        placeholder={config.backends.length === 1 ? t('setup.backend.rootPlaceholder') : t('setup.backend.namePlaceholder')}
                        className="glass-input"
                        style={{ width: isMobile ? 'auto' : '260px', flex: isMobile ? '1 1 auto' : '0 0 260px', minWidth: 0 }}
                      />
                    </div>
                    <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>
                      {backend.name && backend.name !== 'Default' ? t('setup.backend.mountedAt', { name: backend.name }) : t('setup.backend.mountedAtRoot')}
                    </div>
                  </div>
                </div>
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: backendTypeGrid,
                  gap: 'var(--space-4)',
                  alignItems: 'center',
                  width: isMobile ? '100%' : 'auto'
                }}>
                  <button type="button" onClick={() => handleBackendTypeChange(index, 'object')} style={{ padding: 'var(--space-3) var(--space-5)', borderRadius: 'var(--radius-2)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', border: 'none', cursor: 'pointer', background: backend.backend_type === 'object' ? 'var(--info-soft)' : 'transparent', color: backend.backend_type === 'object' ? 'var(--info)' : 'var(--text-muted)', width: '100%', whiteSpace: 'nowrap' }}>{t('setup.backend.typeObject')}</button>
                  <button type="button" onClick={() => handleBackendTypeChange(index, 'fs')} style={{ padding: 'var(--space-3) var(--space-5)', borderRadius: 'var(--radius-2)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', border: 'none', cursor: 'pointer', background: backend.backend_type === 'fs' ? 'var(--success-soft)' : 'transparent', color: backend.backend_type === 'fs' ? 'var(--success)' : 'var(--text-muted)', width: '100%', whiteSpace: 'nowrap' }}>{t('setup.backend.typeFileSystem')}</button>
                  <button type="button" onClick={() => handleBackendTypeChange(index, 'gdrive')} style={{ padding: 'var(--space-3) var(--space-5)', borderRadius: 'var(--radius-2)', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', border: 'none', cursor: 'pointer', background: backend.backend_type === 'gdrive' ? 'var(--accent-secondary-soft)' : 'transparent', color: backend.backend_type === 'gdrive' ? 'var(--accent-secondary)' : 'var(--text-muted)', width: '100%', whiteSpace: 'nowrap' }}>{t('setup.backend.typeGoogleDrive')}</button>
                  <button type="button" onClick={() => removeBackend(index)} style={{ padding: 'var(--space-4)', background: 'var(--danger-soft)', border: 'none', borderRadius: 'var(--radius-2)', color: 'var(--danger)', cursor: 'pointer', width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Trash2 size={18} /></button>
                </div>
              </div>

              {backend.backend_type === 'fs' ? (
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', marginBottom: 'var(--space-4)' }}>
                    <Settings size={14} style={{ color: 'var(--success)', opacity: 0.7 }} />
                    <label style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-muted)' }}>{t('setup.fields.backendPath', 'Storage Directory Path (Local File System)')}</label>
                  </div>
                  <input type="text" value={backend.path || ''} onChange={(e) => handleBackendChange(index, 'path', e.target.value)} className="glass-input" placeholder="/home/user/my_docs" />
                </div>
              ) : backend.backend_type === 'gdrive' ? (
                <div style={{ padding: formPadding, borderRadius: 'var(--radius-4)', background: 'var(--bar-sunken)', border: '1px solid var(--border-color)' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-6)' }}><Cloud size={16} style={{ color: 'var(--accent-secondary)' }} /> {t('setup.backend.googleOAuth')}</label>
                  <div style={{ display: 'grid', gridTemplateColumns: compactGrid('repeat(auto-fit, minmax(260px, 1fr))'), gap: 'var(--space-6)' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: 'var(--text-2)', marginBottom: 'var(--space-3)', color: 'var(--text-muted)' }}>{t('setup.backend.clientId')}</label>
                      <input type="text" value={backend.google_client_id || ''} onChange={(e) => handleBackendChange(index, 'google_client_id', e.target.value)} className="glass-input" placeholder={t('setup.placeholders.googleOAuthClientId')} />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 'var(--text-2)', marginBottom: 'var(--space-3)', color: 'var(--text-muted)' }}>{t('setup.backend.clientSecret')}</label>
                      <input type="password" value={backend.google_client_secret || ''} onChange={(e) => handleBackendChange(index, 'google_client_secret', e.target.value)} className="glass-input" placeholder={t('setup.placeholders.googleOAuthClientSecret')} />
                    </div>
                    <div>
                      <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', alignItems: isMobile ? 'stretch' : 'center', justifyContent: 'space-between', gap: 'var(--space-5)', marginBottom: 'var(--space-3)' }}>
                        <label style={{ display: 'block', fontSize: 'var(--text-2)', color: 'var(--text-muted)' }}>{t('setup.backend.refreshToken')}</label>
                        <button
                          type="button"
                          onClick={() => authorizeGoogleDrive(index)}
                          disabled={googleOAuthBusyIndex === index}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 'var(--space-3)',
                            padding: 'var(--space-3) var(--space-4)',
                            /* A hairline in the same hue as the wash: this button leaves
                               the app for Google's consent screen, so it reads better as
                               a bordered chip than as a bare tint. */
                            border: '1px solid var(--accent-secondary-border)',
                            borderRadius: 'var(--radius-2)',
                            background: 'var(--accent-secondary-soft)',
                            color: 'var(--accent-secondary)',
                            cursor: googleOAuthBusyIndex === index ? 'wait' : 'pointer',
                            fontSize: 'var(--text-2)',
                            fontWeight: 'var(--weight-bold)',
                            opacity: googleOAuthBusyIndex === index ? 0.7 : 1,
                            width: isMobile ? '100%' : 'auto',
                          }}
                        >
                          <ExternalLink size={13} />
                          {googleOAuthBusyIndex === index ? String(t('setup.backend.authorizingGoogleDrive')) : String(t('setup.backend.authorizeGoogleDrive'))}
                        </button>
                      </div>
                      <input type="password" value={backend.google_refresh_token || ''} onChange={(e) => handleBackendChange(index, 'google_refresh_token', e.target.value)} className="glass-input" placeholder={t('setup.placeholders.oauthRefreshToken')} />
                      {googleOAuthStatus[index] && (
                        <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-2)', color: backend.google_refresh_token ? 'var(--success)' : 'var(--text-muted)' }}>
                          {googleOAuthStatus[index]}
                        </div>
                      )}
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 'var(--text-2)', marginBottom: 'var(--space-3)', color: 'var(--text-muted)' }}>{t('setup.backend.rootFolderId')}</label>
                      <input type="text" value={backend.google_root_folder_id || 'root'} onChange={(e) => handleBackendChange(index, 'google_root_folder_id', e.target.value)} className="glass-input" placeholder={t('setup.placeholders.rootOrFolderId')} />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 'var(--text-2)', marginBottom: 'var(--space-3)', color: 'var(--text-muted)' }}>{t('setup.backend.sharedDriveId')}</label>
                      <input type="text" value={backend.google_shared_drive_id || ''} onChange={(e) => handleBackendChange(index, 'google_shared_drive_id', e.target.value)} className="glass-input" placeholder={t('setup.placeholders.optional')} />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: 'var(--text-2)', marginBottom: 'var(--space-3)', color: 'var(--text-muted)' }}>{t('setup.backend.cacheDirectory')}</label>
                      <input type="text" value={backend.google_cache_dir || ''} onChange={(e) => handleBackendChange(index, 'google_cache_dir', e.target.value)} className="glass-input" placeholder="/var/cache/rag-system/gdrive" />
                    </div>
                  </div>
                </div>
              ) : (
                <div style={{ padding: formPadding, borderRadius: 'var(--radius-4)', background: 'var(--bar-sunken)', border: '1px solid var(--border-color)' }}>
                  <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', justifyContent: 'space-between', alignItems: isMobile ? 'stretch' : 'center', marginBottom: 'var(--space-7)', gap: isMobile ? 'var(--space-5)' : '0' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)' }}><Server size={16} style={{ color: 'var(--info)' }} /> {t('setup.sections.storage', 'Physical Storage Pools (RAID)')}</label>
                    <button type="button" onClick={() => addPoolToBackend(index)} style={{ padding: 'var(--space-4) var(--space-6)', background: 'var(--info-soft)', border: 'none', borderRadius: 'var(--radius-2)', color: 'var(--info)', cursor: 'pointer', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'var(--space-2)', width: isMobile ? '100%' : 'auto' }}>
                      <Plus size={14} /> {t('setup.fields.addStorage', 'Add Pool')}
                    </button>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                    {(backend.storage_pools || []).map((pool, pIndex) => (
                      <div key={pIndex} style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: 'var(--space-4)', alignItems: isMobile ? 'stretch' : 'center', background: 'var(--surface-color)', padding: isMobile ? 'var(--space-4)' : 'var(--space-2) var(--space-4)', borderRadius: 'var(--radius-3)' }}>
                        <input type="text" value={pool.path} onChange={(e) => handleBackendPoolChange(index, pIndex, 'path', e.target.value)} placeholder="/mnt/disk1/data" style={{ flex: 1, minWidth: 0, height: '38px', background: 'transparent', border: 'none', color: 'var(--text-primary)', fontSize: 'var(--text-3)', width: '100%' }} />
                        <input type="text" value={pool.group} onChange={(e) => handleBackendPoolChange(index, pIndex, 'group', e.target.value)} placeholder="g1" style={{ width: isMobile ? '100%' : '100px', height: '38px', background: 'transparent', border: 'none', textAlign: 'center', color: 'var(--info)', fontWeight: 'var(--weight-bold)', fontSize: 'var(--text-3)' }} />
                        <button type="button" onClick={() => removePoolFromBackend(index, pIndex)} style={{ padding: 'var(--space-4)', background: 'transparent', border: 'none', color: 'var(--danger)', cursor: 'pointer', alignSelf: isMobile ? 'flex-end' : 'auto' }}><Trash2 size={16} /></button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      <div style={{ paddingTop: 'var(--space-8)', borderTop: '1px solid var(--border-color)' }}>
        <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-7)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--info)' }}>
          <Shield size={22} /> {ai('sectionTitle', 'AI Settings')}
        </h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-6)' }}>
          <div
            className="glass"
            style={{
              padding: formPadding,
              borderRadius: 'var(--radius-4)',
              border: '1px solid var(--success-border)',
              background: 'linear-gradient(180deg, var(--success-soft), var(--surface-color))',
            }}
          >
            <ToggleRow
              name="ai_processing_enabled"
              checked={config.ai_processing_enabled}
              onChange={handleChange}
              label={ai('processingEnabled', 'RAG AI Processing')}
              description={ai(
                'processingDescription',
                'Enable the AI worker and unlock the nested image/OCR and Ollama settings.'
              )}
            />

            <div
              style={{
                marginTop: 'var(--space-6)',
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--space-6)',
              }}
            >
              <div
                style={{
                  padding: 'var(--space-6)',
                  borderRadius: 'var(--radius-4)',
                  background: 'var(--bar-sunken)',
                  border: '1px solid var(--border-color)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-4)', marginBottom: 'var(--space-5)' }}>
                  <div style={{ padding: 'var(--space-4)', borderRadius: 'var(--radius-2)', background: 'var(--success-soft)', color: 'var(--success)', flexShrink: 0 }}>
                    <Server size={16} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)', lineHeight: 'var(--leading-normal)' }}>{ai('ollamaRuntimeTitle', 'Ollama Runtime')}</div>
                    <div style={{ marginTop: 'var(--space-2)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                      {ai('ollamaRuntimeDescription', 'Configure the Ollama base URL and model names used by chat, caption, and embedding.')}
                    </div>
                  </div>
                </div>
                <div style={disableAiChildren ? { opacity: 0.45, pointerEvents: 'none' as const } : {}}>
                  <div style={{ display: 'grid', gridTemplateColumns: compactGrid('repeat(2, minmax(0, 1fr))'), gap: 'var(--space-5)' }}>
                    <div style={{ padding: 'var(--space-6)', borderRadius: 'var(--radius-3)', background: 'var(--surface-color)', border: '1px solid var(--border-color)' }}>
                      <label style={{ display: 'block', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)' }}>{ai('ollamaChatModel', 'Chat Model')}</label>
                      <input
                        type="text"
                        name="ollama_chat_model"
                        value={config.ollama_chat_model}
                        onChange={handleChange}
                        className="glass-input"
                        placeholder="llama3.2:3b"
                        disabled={disableAiChildren}
                      />
                      <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                        {ai('ollamaChatModelDesc', 'Used for AI chat and agent tool calling.')}
                      </div>
                    </div>
                    <div style={{ padding: 'var(--space-6)', borderRadius: 'var(--radius-3)', background: 'var(--surface-color)', border: '1px solid var(--border-color)' }}>
                      <label style={{ display: 'block', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)' }}>{ai('ollamaVisionModel', 'Vision Model')}</label>
                      <input
                        type="text"
                        name="ollama_vision_model"
                        value={config.ollama_vision_model}
                        onChange={handleChange}
                        className="glass-input"
                        placeholder="llava:7b"
                        disabled={disableAiChildren}
                      />
                      <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                        {ai('ollamaVisionModelDesc', 'Used for image captioning and video frame analysis during indexing.')}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div
                style={{
                  padding: 'var(--space-6)',
                  borderRadius: 'var(--radius-4)',
                  background: 'var(--bar-sunken)',
                  border: '1px solid var(--border-color)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-4)', marginBottom: 'var(--space-5)' }}>
                  <div style={{ padding: 'var(--space-4)', borderRadius: 'var(--radius-2)', background: 'var(--info-soft)', color: 'var(--info)', flexShrink: 0 }}>
                    <Cpu size={16} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)', lineHeight: 'var(--leading-normal)' }}>{ai('mediaProcessingGroupTitle', 'Media Processing')}</div>
                    <div style={{ marginTop: 'var(--space-2)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                      {ai('mediaProcessingDescription', 'Per-model switches for indexing: image captioning, OCR and audio/video transcription.')}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)', ...(disableAiChildren ? { opacity: 0.45, pointerEvents: 'none' as const } : {}) }}>
                  <ToggleRow
                    name="image_ai_processing_enabled"
                    checked={config.image_ai_processing_enabled}
                    onChange={handleChange}
                    label={ai('imageAnalysisEnabled', 'Image/OCR Analysis')}
                    description={ai('imageAnalysisEnabledDesc', 'Enable vision-based analysis for image files.')}
                    disabled={!config.ai_processing_enabled}
                  />
                  <ToggleRow
                    name="yomitoku_ocr_enabled"
                    checked={config.yomitoku_ocr_enabled}
                    onChange={handleChange}
                    label={ai('yomitokuOcrEnabled', 'Yomitoku OCR Engine')}
                    description={ai('yomitokuOcrEnabledDesc', 'Use Yomitoku to extract text from images.')}
                    disabled={disableAiChildren}
                  />
                  <ToggleRow
                    name="whisper_transcription_enabled"
                    checked={config.whisper_transcription_enabled}
                    onChange={handleChange}
                    label={ai('whisperTranscriptionEnabled', 'Whisper Transcription')}
                    description={ai('whisperTranscriptionEnabledDesc', 'Transcribe audio and video files with whisper.cpp during indexing.')}
                    disabled={disableAiChildren}
                  />
                </div>
              </div>

              <div
                style={{
                  padding: 'var(--space-6)',
                  borderRadius: 'var(--radius-4)',
                  background: 'var(--bar-sunken)',
                  border: '1px solid var(--border-color)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-4)', marginBottom: 'var(--space-5)' }}>
                  <div style={{ padding: 'var(--space-4)', borderRadius: 'var(--radius-2)', background: 'var(--accent-secondary-soft)', color: 'var(--accent-secondary)', flexShrink: 0 }}>
                    <Shield size={16} />
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)', lineHeight: 'var(--leading-normal)' }}>
                      {ai('indexingGroupTitle', 'RAG Indexing Controls')}
                    </div>
                    <div style={{ marginTop: 'var(--space-2)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                      {ai('indexingGroupDescription', 'Control the indexing cadence and image sizing used by the AI worker.')}
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)', color: 'var(--text-muted)' }}>{ai('devicePolicy', 'Index Device Policy')}</label>
                    <CustomDropdown
                      icon={Shield}
                      value={config.ai_index_device_policy}
                      onChange={(val: string) => setConfig((prev) => ({ ...prev, ai_index_device_policy: val }))}
                      options={devicePolicyOptions}
                      disabled={disableAiChildren}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)' }}>{ai('idleGraceSeconds', 'Idle Grace Seconds')}</label>
                    <input
                      type="number"
                      min={0}
                      step={1}
                      name="ai_index_idle_grace_seconds"
                      value={config.ai_index_idle_grace_seconds}
                      onChange={handleChange}
                      className="glass-input"
                      required
                      disabled={disableAiChildren}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)' }}>{ai('maxImagePixels', 'Max Image Pixels')}</label>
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
                    <label style={{ display: 'block', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)' }}>
                      {ai('videoFrameIntervalSeconds', 'Video Frame Interval (seconds)')}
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
                    <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                      {ai(
                        'videoFrameIntervalDescription',
                        'Extract one frame at this interval. The first frame is fixed at 5 seconds for videos at least 5 seconds long, otherwise at the beginning.'
                      )}
                    </div>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)' }}>
                      {ai('indexBatchSize', 'Index Batch Size')}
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
                    <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                      {ai(
                        'indexBatchSizeDescription',
                        'Files indexed per stage-major batch: all captions run first, then all OCR, so only one heavy model is loaded at a time.'
                      )}
                    </div>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)' }}>
                      {ai('aiEndpoints', 'AI Service Endpoints')}
                    </label>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                      {parseAiEndpoints(config.ai_endpoints).map((entry, index, entries) => (
                        <div key={index} style={{ display: 'grid', gridTemplateColumns: 'minmax(90px, 120px) 1fr minmax(70px, 110px) 32px', gap: 'var(--space-4)', alignItems: 'center' }}>
                          <select
                            className="glass-input"
                            value={entry.service}
                            disabled={disableAiChildren}
                            onChange={(e) => {
                              const next = entries.map((row, i) => (i === index ? { ...row, service: e.target.value } : row));
                              setConfig((prev) => ({ ...prev, ai_endpoints: JSON.stringify(next) }));
                            }}
                            style={{ padding: 'var(--space-4)' }}
                          >
                            {AI_ENDPOINT_SERVICES.map((service) => (
                              <option key={service} value={service}>{service}</option>
                            ))}
                          </select>
                          <input
                            type="text"
                            className="glass-input"
                            value={entry.url}
                            placeholder="http://127.0.0.1:11434"
                            disabled={disableAiChildren}
                            onChange={(e) => {
                              const next = entries.map((row, i) => (i === index ? { ...row, url: e.target.value } : row));
                              setConfig((prev) => ({ ...prev, ai_endpoints: JSON.stringify(next) }));
                            }}
                          />
                          <input
                            type="text"
                            className="glass-input"
                            value={entry.group}
                            placeholder="gpu1"
                            disabled={disableAiChildren}
                            onChange={(e) => {
                              const next = entries.map((row, i) => (i === index ? { ...row, group: e.target.value } : row));
                              setConfig((prev) => ({ ...prev, ai_endpoints: JSON.stringify(next) }));
                            }}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const next = entries.filter((_, i) => i !== index);
                              setConfig((prev) => ({ ...prev, ai_endpoints: JSON.stringify(next) }));
                            }}
                            disabled={disableAiChildren}
                            style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 'var(--space-2)' }}
                            title={ai('aiEndpointRemove', 'Remove endpoint')}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          const next = [
                            ...parseAiEndpoints(config.ai_endpoints),
                            { service: 'ollama', url: '', group: 'gpu1' },
                          ];
                          setConfig((prev) => ({ ...prev, ai_endpoints: JSON.stringify(next) }));
                        }}
                        disabled={disableAiChildren}
                        style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)', background: 'var(--surface-hover)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-2)', color: 'var(--text-primary)', cursor: 'pointer', padding: 'var(--space-4) var(--space-5)', fontSize: 'var(--text-2)', width: 'fit-content' }}
                      >
                        <Plus size={14} />
                        {ai('aiEndpointAdd', 'Add endpoint')}
                      </button>
                    </div>
                    <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                      {ai(
                        'aiEndpointsDescription',
                        'Each AI service runs as its own process. Endpoints sharing a group (gpu1, remote1, ...) never run at the same time: the scheduler evicts the previous model before the next one loads. Chat always uses the first ollama entry.'
                      )}
                    </div>
                  </div>
                  <ToggleRow
                    name="ai_index_require_idle"
                    checked={config.ai_index_require_idle}
                    onChange={handleChange}
                    label={ai('requireIdleBeforeIndexing', 'Require Idle Before Indexing')}
                    disabled={disableAiChildren}
                  />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', opacity: config.ai_processing_enabled ? 1 : 0.55 }}>
                    <div style={{ fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', color: 'var(--text-muted)' }}>{ai('indexingDeviceNoteTitle', 'Indexing Device Note')}</div>
                    <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                      {ai('indexingDeviceNote', 'The AI worker will prefer the configured device policy, then fall back to CPU when needed.')}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div
            className="glass"
            style={{
              padding: formPadding,
              borderRadius: 'var(--radius-4)',
              border: '1px solid var(--border-color)',
              background: 'var(--surface-color)',
            }}
          >
            <ToggleRow
              name="photo_explorer_enabled"
              checked={config.photo_explorer_enabled}
              onChange={handleChange}
              label={ai('photoExplorerEnabled', 'Photo Explorer')}
              description={ai(
                'photoExplorerDescription',
                'Controls face grouping, duplicate detection, lightweight previews, and video face analysis. RAG image/OCR indexing uses the Image / OCR settings above.'
              )}
            />
            <div
              style={{
                marginTop: 'var(--space-6)',
                display: 'grid',
                gridTemplateColumns: compactGrid('repeat(auto-fit, minmax(220px, 1fr))'),
                gap: 'var(--space-5)',
                paddingLeft: isMobile ? 0 : 'var(--space-8)',
                ...(disablePhotoChildren ? { opacity: 0.45, pointerEvents: 'none' as const } : {}),
              }}
            >
              <ToggleRow
                name="photo_face_detection_enabled"
                checked={config.photo_face_detection_enabled}
                onChange={handleChange}
                label={ai('photoFaceDetectionEnabled', 'Face Detection')}
                disabled={disablePhotoChildren}
              />
              <ToggleRow
                name="photo_derivative_generation_enabled"
                checked={config.photo_derivative_generation_enabled}
                onChange={handleChange}
                label={ai('photoDerivativeGenerationEnabled', 'Generate lightweight previews')}
                disabled={disablePhotoChildren}
              />
              <ToggleRow
                name="photo_heic_high_quality_enabled"
                checked={config.photo_heic_high_quality_enabled}
                onChange={handleChange}
                label={ai('photoHeicHighQualityEnabled', 'Generate high-quality HEIC PNG')}
                disabled={disablePhotoChildren}
              />
              <ToggleRow
                name="photo_similarity_detection_enabled"
                checked={config.photo_similarity_detection_enabled}
                onChange={handleChange}
                label={ai('photoSimilarityDetectionEnabled', 'Similarity Detection')}
                disabled={disablePhotoChildren}
              />
              <ToggleRow
                name="photo_video_analysis_enabled"
                checked={config.photo_video_analysis_enabled}
                onChange={handleChange}
                label={ai('photoVideoAnalysisEnabled', 'Video Analysis')}
                disabled={disablePhotoChildren}
              />
            </div>
            <div
              style={{
                marginTop: 'var(--space-6)',
                padding: 'var(--space-6)',
                borderRadius: 'var(--radius-4)',
                background: 'var(--bar-sunken)',
                border: '1px solid var(--border-color)',
                ...(disablePhotoChildren ? { opacity: 0.45, pointerEvents: 'none' as const } : {}),
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 'var(--space-4)', marginBottom: 'var(--space-5)' }}>
                <div style={{ padding: 'var(--space-4)', borderRadius: 'var(--radius-2)', background: 'var(--info-soft)', color: 'var(--info)', flexShrink: 0 }}>
                  <Settings size={16} />
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 'var(--text-3)', fontWeight: 'var(--weight-bold)', lineHeight: 'var(--leading-normal)' }}>
                    {ai('photoPreviewTuningTitle', 'Preview Tuning')}
                  </div>
                  <div style={{ marginTop: 'var(--space-2)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                    {ai('photoPreviewTuningDescription', 'Adjust the size and quality used when lightweight previews are generated.')}
                  </div>
                </div>
              </div>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: compactGrid('repeat(3, minmax(0, 1fr))'),
                  gap: 'var(--space-5)',
                }}
              >
                <div>
                  <label style={{ display: 'block', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)', color: 'var(--text-muted)' }}>
                    {ai('photoPreviewMaxEdge', 'Image preview max edge (px)')}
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
                  <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                    {ai('photoPreviewMaxEdgeDesc', '0 disables resizing.')}
                  </div>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)', color: 'var(--text-muted)' }}>
                    {ai('photoPreviewWebpQuality', 'Image WebP quality')}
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
                  <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                    {ai('photoPreviewWebpQualityDesc', 'Higher values keep more detail and use more space.')}
                  </div>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 'var(--text-2)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-3)', color: 'var(--text-muted)' }}>
                    {ai('photoPreviewVideoQuality', 'Video WebM quality / CRF')}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step={1}
                    name="photo_preview_video_crf"
                    value={config.photo_preview_video_crf}
                    onChange={handleChange}
                    className="glass-input"
                    disabled={disablePhotoChildren}
                  />
                  <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
                    {ai('photoPreviewVideoQualityDesc', 'Higher values are lower quality and smaller files.')}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div style={{ paddingTop: 'var(--space-8)', borderTop: '1px solid var(--border-color)' }}>
        <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-7)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--info)' }}>
          <Settings size={22} /> {t('settings.mediaTools.title', 'Media Tools')}
        </h3>
        <div className="glass" style={{ padding: formPadding, borderRadius: 'var(--radius-4)' }}>
          <div style={{ fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)', marginBottom: 'var(--space-5)' }}>
            {t('settings.mediaTools.description', 'Control whether the UI exposes media conversion and image upscaling actions.')}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
            <ToggleRow
              name="media_conversion_enabled"
              checked={config.media_conversion_enabled}
              onChange={handleChange}
              label={t('settings.mediaTools.mediaConversionEnabled', 'Media Conversion')}
              description={t('settings.mediaTools.mediaConversionEnabledDesc', 'Show the media conversion menu item and enable the conversion endpoints.')}
            />
            <ToggleRow
              name="image_upscale_enabled"
              checked={config.image_upscale_enabled}
              onChange={handleChange}
              label={t('settings.mediaTools.imageUpscaleEnabled', 'Image Upscaling')}
              description={t('settings.mediaTools.imageUpscaleEnabledDesc', 'Show the image upscaling menu item and enable the high-resolution tools.')}
            />
          </div>
        </div>
      </div>

      <div style={{ paddingTop: 'var(--space-8)', borderTop: '1px solid var(--border-color)' }}>
        <ExternalServicesSection
          value={config.external_services}
          onChange={(next) => setConfig((prev) => ({ ...prev, external_services: next }))}
          padding={formPadding}
          isMobile={isMobile}
        />
      </div>

      <div style={{ paddingTop: 'var(--space-8)', borderTop: '1px solid var(--border-color)' }}>
        <h3 style={{ fontSize: 'var(--text-5)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-7)', display: 'flex', alignItems: 'center', gap: 'var(--space-4)', color: 'var(--info)' }}>
          <Shield size={22} /> {t('setup.sections.security')}
        </h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-8)', maxWidth: '500px' }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', cursor: 'pointer' }}><div className="switch"><input type="checkbox" name="allow_sharing" checked={config.allow_sharing} onChange={handleChange} /><span className="slider round"></span></div><div style={{ fontWeight: 'var(--weight-semibold)', fontSize: 'var(--text-3)' }}>{t('settings.allow_sharing', 'Allow Sharing')}</div></label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', cursor: 'pointer' }}><div className="switch"><input type="checkbox" name="allow_publishing" checked={config.allow_publishing} onChange={handleChange} /><span className="slider round"></span></div><div style={{ fontWeight: 'var(--weight-semibold)', fontSize: 'var(--text-3)' }}>{t('settings.allow_publishing', 'Allow Publishing')}</div></label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)', cursor: 'pointer' }}><div className="switch"><input type="checkbox" name="auth_enabled" checked={config.auth_enabled} onChange={handleChange} /><span className="slider round"></span></div><div style={{ fontWeight: 'var(--weight-semibold)', fontSize: 'var(--text-3)' }}>{t('setup.fields.oidc', 'Enable External Auth (OIDC / Authentik)')}</div></label>
          <div>
            <label htmlFor="audit_level" style={{ display: 'block', fontWeight: 'var(--weight-semibold)', fontSize: 'var(--text-3)', marginBottom: 'var(--space-3)' }}>
              {t('settings.audit_level', 'FUSE audit log level')}
            </label>
            <select
              id="audit_level"
              name="audit_level"
              className="glass-input"
              value={config.audit_level}
              onChange={(e) => {
                const audit_level = e.target.value;
                setConfig((prev) => ({ ...prev, audit_level }));
              }}
              style={{ padding: 'var(--space-4)', maxWidth: '360px' }}
            >
              <option value="off">{t('settings.audit_level_off', 'Off')}</option>
              <option value="write">{t('settings.audit_level_write', 'Write operations only (default)')}</option>
              <option value="all">{t('settings.audit_level_all', 'All operations (including reads)')}</option>
            </select>
            <div style={{ marginTop: 'var(--space-3)', fontSize: 'var(--text-2)', color: 'var(--text-muted)', lineHeight: 'var(--leading-normal)' }}>
              {t('settings.audit_level_desc', 'How much of the FUSE / SMB activity is written to the audit log. "All" also records lookup, open, read and access, i.e. one row per read. Applies immediately after saving.')}
            </div>
          </div>
        </div>

        {config.auth_enabled && (
          <div style={{ marginTop: 'var(--space-8)', padding: formPadding, borderRadius: 'var(--radius-3)', background: 'var(--info-soft)', border: '1px solid var(--info-border)', display: 'grid', gridTemplateColumns: compactGrid('1fr 1fr'), gap: isMobile ? 'var(--space-6)' : 'var(--space-8)' }}>
            <div style={{ gridColumn: isMobile ? 'auto' : 'span 2' }}><label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-4)' }}><Link size={16} style={{ color: 'var(--info)' }} /> {t('setup.fields.oidcIssuer')}</label><input type="text" name="oidc_issuer_url" value={config.oidc_issuer_url} onChange={handleChange} className="glass-input" /></div>
            <div><label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-4)' }}><Key size={16} style={{ color: 'var(--info)' }} /> {t('setup.fields.oidcClientId')}</label><input type="text" name="oidc_client_id" value={config.oidc_client_id} onChange={handleChange} className="glass-input" /></div>
            <div><label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-4)' }}><Lock size={16} style={{ color: 'var(--info)' }} /> {t('setup.fields.oidcClientSecret')}</label><input type="password" name="oidc_client_secret" value={config.oidc_client_secret} onChange={handleChange} className="glass-input" /></div>
            <div style={{ gridColumn: isMobile ? 'auto' : 'span 2' }}><label style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-4)', fontSize: 'var(--text-3)', fontWeight: 'var(--weight-semibold)', marginBottom: 'var(--space-4)' }}><Globe size={16} style={{ color: 'var(--info)' }} /> {t('setup.fields.oidcRedirect')}</label><input type="text" name="oidc_redirect_url" value={config.oidc_redirect_url} onChange={handleChange} className="glass-input" /></div>
          </div>
        )}
      </div>

      <div style={{ marginTop: 'var(--space-4)', display: 'flex', justifyContent: mode === 'bootstrap' ? 'center' : 'flex-end' }}>
        <button type="submit" disabled={saving} className="ui-primary-action" style={{ padding: mode === 'bootstrap' ? 'var(--space-6) var(--space-12)' : 'var(--space-5) var(--space-8)', borderRadius: 'var(--radius-4)', fontWeight: 'var(--weight-bold)', fontSize: mode === 'bootstrap' ? 'var(--text-5)' : 'var(--text-4)', width: isMobile && mode !== 'bootstrap' ? '100%' : 'auto' }}>
          <Save size={mode === 'bootstrap' ? 26 : 18} />
          {submitLabel}
        </button>
      </div>
    </form>
  );
};

export default UnifiedConfigForm;
