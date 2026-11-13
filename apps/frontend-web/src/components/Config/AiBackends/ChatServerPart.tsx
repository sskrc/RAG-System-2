import React from 'react';
import { useTranslation } from 'react-i18next';
import { KeyRound } from 'lucide-react';
import type { UnifiedConfig } from '../../../types/config';
import { isConfiguredSecret } from '../../../types/config';
import styles from './ChatServerPart.module.css';

/**
 * Where the chat server (ai-chat) is, and the token the app asks it with: the
 * pair of AI-Router's address and token (ai-chat-settings-s1-2026-11-12.md).
 * Before anyone signs in (the setup page) the server sends the address's
 * origin only and no token, and names in `configured_secrets` what it holds
 * besides; the form that sends them back as shown keeps what is configured.
 * Nothing asks the chat server yet: the part only sets where it is.
 */
const ChatServerPart: React.FC<{
    config: UnifiedConfig;
    setConfig: React.Dispatch<React.SetStateAction<UnifiedConfig>>;
    /** Whether the settings the environment sets are the ones the screen cannot change. */
    pinned: boolean;
}> = ({ config, setConfig, pinned }) => {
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
        </div>
    );
};

export default ChatServerPart;
