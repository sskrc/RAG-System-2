import React from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { browserPageUrl } from './browser/browserProtocol';
import { controls } from './chatControls';
import styles from './BrowserOpenButton.module.css';

/**
 * Under a `browser_*` call that failed for want of the browser: the button that
 * opens its page. A popup needs the user's own click, which is why the tool cannot do it.
 * A page that is not a secure context (a plain-HTTP dev server) cannot run the browser at all,
 * and says so instead.
 */
export const BrowserOpenButton: React.FC<{ sessionId: string | null; failure: string }> = ({ sessionId, failure }) => {
    const { t } = useTranslation();
    if (!sessionId || !(failure.includes('(not_open)') || failure.includes('(unavailable)'))) return null;
    if (!window.isSecureContext) {
        return <div className={styles.note}>{t('chat.browser.insecure')}</div>;
    }
    if (!failure.includes('(not_open)')) return null;
    return (
        <div className={styles.row}>
            <button
                type="button"
                className={`${controls.plainButton} ${styles.button}`}
                onClick={() => window.open(browserPageUrl(sessionId), `chat-browser-${sessionId}`)}
            >
                <ExternalLink size={13} aria-hidden="true" />
                <span>{t('chat.browser.open')}</span>
            </button>
            <span className={styles.note}>{t('chat.browser.openHint')}</span>
        </div>
    );
};
