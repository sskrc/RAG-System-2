import React from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound } from 'lucide-react';
import type { ChatServerStatus } from '../../../types/api.generated';
import type { UnifiedConfig } from '../../../types/config';
import { isConfiguredSecret } from '../../../types/config';
import styles from './ChatServerPart.module.css';

/**
 * Where the chat server (ai-chat) is, and the token the app asks it with: the
 * pair of AI-Router's address and token (ai-chat-settings-s1-2026-11-12.md).
 * Before anyone signs in (the setup page) the server sends the address's
 * origin only and no token, and names in `configured_secrets` what it holds
 * besides; the form that sends them back as shown keeps what is configured.
 *
 * The chat's turns run there (ai-chat-turns-s3-2026-11-13.md), so the part also
 * says what the backend's last round found of it: whether it answers, what its
 * token may do, and, when one of the two settings is missing, which. Without
 * both there is no chat.
 */
type Tone = 'good' | 'bad' | 'quiet';

const TONE_CLASS: Record<Tone, string> = { good: styles.good, bad: styles.bad, quiet: styles.quiet };

const REACH_TONE: Record<ChatServerStatus['reach'], Tone> = { up: 'good', down: 'bad', unknown: 'quiet', disabled: 'quiet' };

const ChatServerPart: React.FC<{
    config: UnifiedConfig;
    setConfig: React.Dispatch<React.SetStateAction<UnifiedConfig>>;
    /** What the backend last found of the chat server; none on the setup page, which asks nobody. */
    status?: ChatServerStatus;
    /** Whether the settings the environment sets are the ones the screen cannot change. */
    pinned: boolean;
}> = ({ config, setConfig, status, pinned }) => {
    const { t } = useTranslation();
    const pathHidden = isConfiguredSecret(config, 'ai_chat_url');
    const tokenKept = isConfiguredSecret(config, 'ai_chat_token') && !config.ai_chat_token;
    return (
        <div className={styles.part}>
            <div className={styles.head}>
                <h4 className={styles.title}>{t('settings.aiBackends.chat.title')}</h4>
                <p className={styles.lead}>{t('settings.aiBackends.chat.lead')}</p>
            </div>
            <div className={`glass ${styles.fields}`}>
                <div className={styles.field}>
                    <label className="ui-field-label" htmlFor="ai-chat-url">{t('settings.aiBackends.chat.url')}</label>
                    <input id="ai-chat-url" type="text" inputMode="url" autoComplete="off" spellCheck={false} className="glass-input" disabled={pinned}
                        value={config.ai_chat_url} placeholder="https://chat.example.com"
                        onChange={(e) => setConfig((prev) => ({ ...prev, ai_chat_url: e.target.value }))} />
                    <div className="ui-field-hint">{t('settings.aiBackends.chat.urlHint')}</div>
                    {/* The setup page is sent the origin; sent back as it is, the address keeps its path. */}
                    {pathHidden && <div className="ui-field-hint">{t('settings.aiBackends.chat.pathHidden')}</div>}
                    <label className={styles.check}>
                        <input type="checkbox" disabled={pinned} checked={config.ai_chat_allow_plaintext}
                            onChange={(e) => setConfig((prev) => ({ ...prev, ai_chat_allow_plaintext: e.target.checked }))} />
                        {t('settings.aiBackends.chat.allowPlaintext')}
                    </label>
                    <div className="ui-field-hint">{t('settings.aiBackends.chat.allowPlaintextHint')}</div>
                </div>
                <div className={styles.field}>
                    <label className="ui-field-label" htmlFor="ai-chat-token">
                        <span className={styles.keyLabel}><KeyRound size={12} aria-hidden="true" /> {t('settings.aiBackends.chat.token')}</span>
                    </label>
                    {/* new-password: the browser neither fills a saved password in nor offers to keep this one. */}
                    <input id="ai-chat-token" type="password" autoComplete="new-password" spellCheck={false} className="glass-input" disabled={pinned}
                        value={config.ai_chat_token}
                        // The setup page is sent a configured token as '' (it keeps it when left blank);
                        // the settings screen is sent the token itself, and an emptied field empties it.
                        placeholder={tokenKept ? t('setup.fields.secretConfigured') : 'aic_…'}
                        onChange={(e) => setConfig((prev) => ({ ...prev, ai_chat_token: e.target.value }))} />
                    <div className="ui-field-hint">{t('settings.aiBackends.chat.tokenHint')}</div>
                    {tokenKept && <div className="ui-field-hint">{t('settings.aiBackends.chat.tokenKeptHint')}</div>}
                </div>
            </div>
            {status && (
                <div className={`glass ${styles.status}`} aria-live="polite">
                    <div className={styles.line}>
                        <span className={`${styles.state} ${TONE_CLASS[REACH_TONE[status.reach]]}`} title={status.error}>
                            <span className={styles.dot} aria-hidden="true" />
                            {t(`settings.aiBackends.chat.reach.${status.reach}`)}
                        </span>
                        {status.origin && <span className={styles.meta}>{status.origin}</span>}
                        {status.version && <span className={styles.meta}>{t('settings.aiBackends.chat.version', { version: status.version })}</span>}
                        {status.token_name && <span className={styles.meta}>{t('settings.aiBackends.chat.tokenName', { name: status.token_name })}</span>}
                        {status.models !== undefined && <span className={styles.meta}>{t('settings.aiBackends.chat.models', { n: status.models })}</span>}
                        {status.tools !== undefined && <span className={styles.meta}>{t('settings.aiBackends.chat.tools', { n: status.tools })}</span>}
                    </div>
                    {status.error && <p className={styles.error}>{status.error}</p>}
                    {!status.configured && (
                        <p className={styles.note}>
                            {status.missing === 'url' ? t('settings.aiBackends.chat.missingUrl')
                                : status.missing === 'token' ? t('settings.aiBackends.chat.missingToken')
                                    : t('settings.aiBackends.chat.none')}
                        </p>
                    )}
                    {status.configured && status.models === undefined && status.reach !== 'down' && (
                        <p className={styles.note}>{t('settings.aiBackends.chat.notAsked')}</p>
                    )}
                    {status.models === 0 && <p className={styles.error}>{t('settings.aiBackends.chat.noModels')}</p>}
                    {status.router && status.router !== 'up' && (
                        <p className={styles.note}>
                            {t('settings.aiBackends.chat.routerState', { state: t(`settings.aiBackends.chat.routerStates.${status.router}`) })}
                        </p>
                    )}
                    {status.skip_confirmation === false && <p className={styles.note}>{t('settings.aiBackends.chat.noSkip')}</p>}
                </div>
            )}
        </div>
    );
};

export default ChatServerPart;
