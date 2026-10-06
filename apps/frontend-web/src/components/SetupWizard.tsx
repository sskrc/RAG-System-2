import React, { useEffect, useEffectEvent, useState } from 'react';
import { Save } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import BackendOffline from './BackendOffline';
import UnifiedConfigForm from './Config/UnifiedConfigForm';
import type { UnifiedConfig } from '../types/config';
import { checkSetupStatus, getSetupDefaults, setSetupToken, submitSetup, validateUnifiedConfig } from '../services/configService';
import { errorMessage } from '../lib/api';

const SetupWizard: React.FC = () => {
  const { t, i18n } = useTranslation();
  const [config, setConfig] = useState<UnifiedConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [apiDown, setApiDown] = useState(false);
  // The one-time token the backend wrote to a root-only file (SR-7).
  const [token, setToken] = useState('');
  const [tokenFile, setTokenFile] = useState<string | undefined>(undefined);

  const initialize = async () => {
    setLoading(true);
    try {
      const status = await checkSetupStatus();
      if (!status.setupRequired) {
        window.location.reload();
        return;
      }
      setApiDown(status.apiDown);
      setTokenFile(status.tokenFile);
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

    if (!token.trim()) {
      setError(t('setup.errors.setupTokenRequired'));
      return;
    }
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
    } catch (err) {
      setError(errorMessage(err, t('setup.errors.saveConfiguration')));
    } finally {
      setSaving(false);
    }
  };

  if (apiDown) {
    return <BackendOffline onRetry={initialize} loading={loading} />;
  }

  if (loading || !config) {
    return <div className="ui-loading-note">{t('setup.loading')}</div>;
  }

  if (success) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: 'var(--app-viewport-height)', width: '100%', padding: 'var(--space-8)', background: 'var(--bg-color)' }}>
        <div className="glass" style={{ padding: 'var(--space-12) var(--space-10)', borderRadius: 'var(--radius-5)', maxWidth: '500px', width: '100%', textAlign: 'center', border: '1px solid var(--success-border)', boxShadow: 'var(--shadow-lg)' }}>
          <div style={{ width: '80px', height: '80px', borderRadius: '50%', background: 'var(--success-soft)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto var(--space-8)' }}>
            <Save size={40} style={{ color: 'var(--success)' }} />
          </div>
          <h2 style={{ fontSize: 'var(--text-7)', fontWeight: 'var(--weight-bold)', marginBottom: 'var(--space-6)', color: 'var(--success)' }}>{t('setup.completeTitle')}</h2>
          <p style={{ color: 'var(--text-primary)', fontSize: 'var(--text-4)', lineHeight: 'var(--leading-normal)', marginBottom: 'var(--space-4)' }}>{t('setup.completeMessage')}</p>
          <p style={{ color: 'var(--text-muted)', fontSize: 'var(--text-3)' }}>{t('setup.redirectMessage')}</p>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', minHeight: 'var(--app-viewport-height)', width: '100%', overflowY: 'auto', background: 'var(--bg-color)' }}>
      <div style={{ margin: 'auto', padding: 'var(--space-12) var(--space-8)', width: '100%', maxWidth: '900px', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <div className="glass" style={{ padding: 'var(--space-10)', width: '100%' }}>
          <div style={{ textAlign: 'center', marginBottom: 'var(--space-9)' }}>
            <h1 style={{ fontSize: 'var(--text-7)', fontWeight: 'var(--weight-bold)', marginBottom: 'var(--space-4)' }}>{t('setup.title')}</h1>
            <p style={{ color: 'var(--text-muted)' }}>{t('setup.subtitle')}</p>
          </div>

          <div style={{ marginBottom: 'var(--space-8)' }}>
            <label className="ui-field-label" htmlFor="setup-token">{t('setup.fields.setupToken')}</label>
            <input
              id="setup-token"
              type="password"
              autoComplete="off"
              value={token}
              onChange={(e) => {
                setToken(e.target.value);
                setSetupToken(e.target.value);
              }}
              className="glass-input"
              required
            />
            <div className="ui-field-hint">{t('setup.fields.setupTokenHint', { file: tokenFile ?? 'setup-token' })}</div>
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
