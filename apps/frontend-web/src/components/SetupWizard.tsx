import React, { useEffect, useEffectEvent, useState } from 'react';
import { Save } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import BackendOffline from './BackendOffline';
import UnifiedConfigForm from './Config/UnifiedConfigForm';
import StatusPane from './common/StatusPane';
import type { UnifiedConfig } from '../types/config';
import { checkSetupStatus, describeSettingErrors, getSetupDefaults, setSetupToken, settingErrorsOf, submitSetup } from '../services/configService';
import { apiUrl, routes } from '../lib/api';
import { errorMessage } from '../lib/api';
import styles from './SetupWizard.module.css';

const SetupWizard: React.FC = () => {
  const { t } = useTranslation();
  const [config, setConfig] = useState<UnifiedConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The issuer URL nothing answered at: while the form still has it, it can be taken as it is.
  const [unansweredIssuer, setUnansweredIssuer] = useState<string | null>(null);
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
      const defaults = await getSetupDefaults();
      // Where the identity provider sends the browser back: this page's own
      // origin, unless the environment says otherwise.
      setConfig({
        ...defaults,
        oidc_redirect_url: defaults.oidc_redirect_url || `${window.location.origin}${apiUrl(routes.authCallback)}`,
      });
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

  const submit = async (issuerUnchecked: boolean) => {
    if (!config) return;

    if (!token.trim()) {
      setError(t('setup.errors.setupTokenRequired'));
      return;
    }
    setSaving(true);
    setError(null);
    setUnansweredIssuer(null);
    try {
      await submitSetup(config, issuerUnchecked);
      setSuccess(true);
      setTimeout(() => {
        window.location.href = '/';
      }, 3000);
    } catch (err) {
      // The server checks the settings and names each value it refused.
      const refused = settingErrorsOf(err);
      if (refused.some((one) => one.code === 'issuer_unanswered')) setUnansweredIssuer(config.oidc_issuer_url);
      setError(refused.length > 0 ? describeSettingErrors(refused, t) : errorMessage(err, t('setup.errors.saveConfiguration')));
    } finally {
      setSaving(false);
    }
  };

  if (apiDown) {
    return <BackendOffline onRetry={initialize} loading={loading} />;
  }

  if (loading || !config) {
    return <StatusPane tone="loading" filled={false}>{t('setup.loading')}</StatusPane>;
  }

  if (success) {
    return (
      <div className={styles.completeScreen}>
        <div className={`glass ${styles.completeCard}`}>
          <div className={styles.completeBadge}>
            <Save size={40} className={styles.completeIcon} />
          </div>
          <h2 className={styles.completeTitle}>{t('setup.completeTitle')}</h2>
          <p className={styles.completeMessage}>{t('setup.completeMessage')}</p>
          <p className={styles.redirectMessage}>{t('setup.redirectMessage')}</p>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.setupPage}>
      <div className={styles.setupColumn}>
        <div className={`glass ${styles.setupCard}`}>
          <div className={styles.setupHeader}>
            <h1 className={styles.setupTitle}>{t('setup.title')}</h1>
            <p className={styles.setupSubtitle}>{t('setup.subtitle')}</p>
          </div>

          <div className={styles.tokenField}>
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
            errorAction={unansweredIssuer !== null && unansweredIssuer === config.oidc_issuer_url && (
              <button type="button" className="ui-secondary-action" disabled={saving} onClick={() => void submit(true)}>
                {t('setup.confirmIssuerUnchecked')}
              </button>
            )}
            onSubmit={(e) => {
              e.preventDefault();
              void submit(false);
            }}
            submitLabel={saving ? t('setup.initializing') : t('setup.confirm')}
          />
        </div>
      </div>
    </div>
  );
};

export default SetupWizard;
