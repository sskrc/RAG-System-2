import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound } from 'lucide-react';
import type { AiRouterServiceStatus, AiRouterStatus } from '../../../types/api.generated';
import type { UnifiedConfig } from '../../../types/config';
import { isConfiguredSecret } from '../../../types/config';
import { apiClient, apiUrl, errorMessage, routes } from '../../../lib/api';
import styles from './AiRouterPart.module.css';

type Tone = 'good' | 'bad' | 'quiet';

const TONE_CLASS: Record<Tone, string> = { good: styles.good, bad: styles.bad, quiet: styles.quiet };

const REACH_TONE: Record<AiRouterStatus['reach'], Tone> = { up: 'good', down: 'bad', unknown: 'quiet', disabled: 'quiet' };
const SERVICE_TONE: Record<AiRouterServiceStatus['state'], Tone> = { up: 'good', down: 'bad', unknown: 'quiet', unavailable: 'quiet' };

/** A state with its dot. */
const State: React.FC<{ tone: Tone; title?: string; children: React.ReactNode }> = ({ tone, title, children }) => (
    <span className={`${styles.state} ${TONE_CLASS[tone]}`} title={title}>
        <span className={styles.dot} aria-hidden="true" />
        {children}
    </span>
);

/**
 * Where AI-Router is, and what the app can use of it (ai-router-2026-11-01.md C1).
 * The AI the app offers is what the router's answer to this token says, so the
 * answer is shown by kind of work: usable, down, not asked yet, or not the
 * token's. With no address or token there is no AI, and the part says so.
 */
const AiRouterPart: React.FC<{
    config: UnifiedConfig;
    setConfig: React.Dispatch<React.SetStateAction<UnifiedConfig>>;
    status: AiRouterStatus | undefined;
    /** Whether the settings the environment sets are the ones the screen cannot change. */
    pinned: boolean;
}> = ({ config, setConfig, status, pinned }) => {
    const { t } = useTranslation();
    // Only the setup page keeps a blank token (the server names it in `configured_secrets`): the settings
    // screen holds the token itself, and saving it emptied empties it, whatever the router said.
    const tokenKept = isConfiguredSecret(config, 'ai_router_token') && !config.ai_router_token;
    const [reindex, setReindex] = useState<'idle' | 'running' | 'started' | { error: string }>('idle');
    const startReindex = async () => {
        setReindex('running');
        try {
            await apiClient.post(apiUrl(routes.aiEmbeddingReindex), {});
            setReindex('started');
        } catch (error) {
            setReindex({ error: errorMessage(error, t('settings.aiBackends.router.reindexFailed')) });
        }
    };
    return (
        <div className={styles.part}>
            <div className={styles.head}>
                <h4 className={styles.title}>{t('settings.aiBackends.router.title')}</h4>
                <p className={styles.lead}>{t('settings.aiBackends.router.lead')}</p>
            </div>
            <div className={`glass ${styles.fields}`}>
                <div className={styles.field}>
                    <label className="ui-field-label" htmlFor="ai-router-url">{t('settings.aiBackends.router.url')}</label>
                    <input id="ai-router-url" type="text" className="glass-input" disabled={pinned}
                        value={config.ai_router_url} placeholder="http://127.0.0.1:8700"
                        onChange={(e) => setConfig((prev) => ({ ...prev, ai_router_url: e.target.value }))} />
                    <div className="ui-field-hint">{t('settings.aiBackends.router.urlHint')}</div>
                    <label className={styles.check}>
                        <input type="checkbox" disabled={pinned} checked={config.ai_router_allow_plaintext}
                            onChange={(e) => setConfig((prev) => ({ ...prev, ai_router_allow_plaintext: e.target.checked }))} />
                        {t('settings.aiBackends.router.allowPlaintext')}
                    </label>
                    <div className="ui-field-hint">{t('settings.aiBackends.router.allowPlaintextHint')}</div>
                </div>
                <div className={styles.field}>
                    <label className="ui-field-label" htmlFor="ai-router-token">
                        <span className={styles.keyLabel}><KeyRound size={12} aria-hidden="true" /> {t('settings.aiBackends.router.token')}</span>
                    </label>
                    {/* new-password: the browser neither fills a saved password in nor offers to keep this one. */}
                    <input id="ai-router-token" type="password" autoComplete="new-password" className="glass-input" disabled={pinned}
                        value={config.ai_router_token}
                        // The setup page sends a configured token as '' and names it in `configured_secrets`
                        // (it keeps it when left blank); the settings screen sends the token itself.
                        placeholder={tokenKept ? t('setup.fields.secretConfigured') : 'air_…'}
                        onChange={(e) => setConfig((prev) => ({ ...prev, ai_router_token: e.target.value }))} />
                    <div className="ui-field-hint">{t('settings.aiBackends.router.tokenHint')}</div>
                    {tokenKept && <div className="ui-field-hint">{t('settings.aiBackends.router.tokenKeptHint')}</div>}
                </div>
            </div>
            {status && (
                <div className={`glass ${styles.status}`} aria-live="polite">
                    <div className={styles.line}>
                        <State tone={REACH_TONE[status.reach]} title={status.error}>
                            {t(`settings.aiBackends.router.reach.${status.reach}`)}
                        </State>
                        {status.version && <span className={styles.meta}>{t('settings.aiBackends.router.version', { version: status.version })}</span>}
                        {status.token_name && <span className={styles.meta}>{t('settings.aiBackends.router.tokenName', { name: status.token_name })}</span>}
                        {status.external_providers && <span className={styles.meta}>{t('settings.aiBackends.router.external')}</span>}
                    </div>
                    {status.error && <p className={styles.error}>{status.error}</p>}
                    {status.embedding?.state === 'changed' && (
                        <div className={styles.error} role="alert">
                            <p>
                                {t('settings.aiBackends.router.embeddingChanged', {
                                    recorded: status.embedding.recorded_model ?? '?',
                                    current: status.embedding.router_model ?? '?',
                                })}
                            </p>
                            {reindex === 'started' ? (
                                <p className={styles.note}>{t('settings.aiBackends.router.reindexStarted')}</p>
                            ) : (
                                <button type="button" className="ui-secondary-action" disabled={reindex === 'running'} onClick={() => void startReindex()}>
                                    {t('settings.aiBackends.router.reindex')}
                                </button>
                            )}
                            {typeof reindex === 'object' && <p className={styles.error}>{reindex.error}</p>}
                        </div>
                    )}
                    {!status.configured && <p className={styles.note}>{t('settings.aiBackends.router.none')}</p>}
                    {status.configured && status.services.length === 0 && status.reach !== 'down' && (
                        <p className={styles.note}>{t('settings.aiBackends.router.notAsked')}</p>
                    )}
                    {status.services.length > 0 && (
                        <ul className={styles.kinds} aria-label={t('settings.aiBackends.router.usable')}>
                            {status.services.map((service) => (
                                <li key={service.kind} className={styles.kind}>
                                    <span className={styles.kindName}>{t(`settings.aiBackends.router.kinds.${service.kind}`, service.kind)}</span>
                                    <State tone={SERVICE_TONE[service.state]}>
                                        {t(`settings.aiBackends.router.state.${service.state}`)}
                                    </State>
                                    {service.state !== 'unavailable' && (
                                        <span className={styles.meta}>{t('settings.aiBackends.router.rows', { up: service.up, rows: service.rows })}</span>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </div>
    );
};

export default AiRouterPart;
