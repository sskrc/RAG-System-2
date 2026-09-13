import React, { useEffect, useEffectEvent, useState } from 'react';
import { Save } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import BackendOffline from './BackendOffline';
import UnifiedConfigForm from './Config/UnifiedConfigForm';
import type { UnifiedConfig } from '../types/config';
import { checkSetupStatus, getSetupDefaults, submitSetup, validateUnifiedConfig } from '../services/configService';

const SetupWizard: React.FC = () => {
  const { t, i18n } = useTranslation();
  const [config, setConfig] = useState<UnifiedConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [apiDown, setApiDown] = useState(false);

  const initialize = async () => {
    setLoading(true);
    try {
      const status = await checkSetupStatus();
      if (!status.setupRequired) {
        window.location.reload();
        return;
      }
      setApiDown(status.apiDown);
      const defaults = await getSetupDefaults(i18n.language || 'ja');
      setConfig(defaults);
    } finally {
      setLoading(false);
    }
  };

  // One-shot mount initialisation. `initialize` is re-created every render (and must stay a plain
  // function because it is also passed as `onRetry`), so it is read through an Effect Event rather
  // than listed as a dependency: re-running it on language change would reload the defaults and
  // discard the user's in-progress edits.
  const initializeOnMount = useEffectEvent(() => {
    void initialize();
  });

  useEffect(() => {
    initializeOnMount();
  }, []);

  useEffect(() => {
    if (config?.instance_name) {
      document.title = config.instance_name.trim() || 'RAG-System';
    }
  }, [config?.instance_name]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!config) return;

    const validationError = validateUnifiedConfig(config, 'bootstrap');
    if (validationError) {
      setError(validationError);
      return;
    }

    setSaving(true);
    setError(null);
    try {
      await submitSetup(config);
      setSuccess(true);
      setTimeout(() => {
        window.location.href = '/';
      }, 3000);
    } catch (err: any) {
      setError(err.response?.data?.message || err.message || t('setup.errors.saveConfiguration'));
    } finally {
      setSaving(false);
    }
  };

  if (apiDown) {
    return <BackendOffline onRetry={initialize} loading={loading} />;
  }

  if (loading || !config) {
    return <div className="p-6 text-muted">{t('setup.loading')}</div>;
  }

  if (success) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: 'var(--app-viewport-height)', width: '100%', padding: '24px', background: 'var(--bg-color)' }}>
        <div className="glass" style={{ padding: '60px 40px', borderRadius: '24px', maxWidth: '500px', width: '100%', textAlign: 'center', border: '1px solid var(--success-border)', boxShadow: 'var(--shadow-lg)' }}>
          <div style={{ width: '80px', height: '80px', borderRadius: '50%', background: 'var(--success-soft)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 24px' }}>
            <Save size={40} style={{ color: 'var(--success)' }} />
          </div>
          <h2 style={{ fontSize: '28px', fontWeight: 700, marginBottom: '16px', color: 'var(--success)' }}>{t('setup.completeTitle')}</h2>
          <p style={{ color: 'var(--text-primary)', fontSize: '16px', lineHeight: 1.6, marginBottom: '8px' }}>{t('setup.completeMessage')}</p>
          <p style={{ color: 'var(--text-muted)', fontSize: '14px' }}>{t('setup.redirectMessage')}</p>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minHeight: 'var(--app-viewport-height)', width: '100%', overflowY: 'auto', background: 'var(--bg-color)' }}>
      <div style={{ margin: 'auto', padding: '60px 24px', width: '100%', maxWidth: '900px', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <div className="glass" style={{ padding: '40px', borderRadius: '16px', width: '100%', border: '1px solid var(--border-color)' }}>
          <div style={{ textAlign: 'center', marginBottom: '32px' }}>
            <h1 style={{ fontSize: '28px', fontWeight: 700, marginBottom: '8px' }}>{t('setup.title')}</h1>
            <p style={{ color: 'var(--text-muted)' }}>{t('setup.subtitle')}</p>
          </div>

          <UnifiedConfigForm
            mode="bootstrap"
            config={config as UnifiedConfig}
            setConfig={setConfig as React.Dispatch<React.SetStateAction<UnifiedConfig>>}
            saving={saving}
            error={error}
            onSubmit={handleSubmit}
            submitLabel={saving ? t('setup.initializing') : t('setup.confirm')}
          />
        </div>
      </div>
    </div>
  );
};

export default SetupWizard;
