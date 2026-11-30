import React, { useContext } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, Globe, PanelRightOpen } from 'lucide-react';
import type { BrowserScreenRef } from './chatTypes';
import { safeLink } from './safeLink';
import styles from './BrowserScreenCard.module.css';
import { chatHover } from './chatHover';
import { controls } from './chatControls';
import { OpenBrowserContext } from './browserOpen';

interface BrowserScreenCardProps {
    screen: BrowserScreenRef;
}

const isHttpUrl = (url?: string): url is string =>
    Boolean(url && (url.startsWith('https://') || url.startsWith('http://')));

/**
 * The line a `browser_*` call leaves in the trace: the page it was on, and the way to the chat's
 * browser panel (the page live, where the server has the browser). The screen's picture is not
 * drawn here (chat-browser-screen-line-2026-11-30.md): the panel shows it, and the thread is for the
 * conversation. Where there is no panel (a shared conversation), the line names the page only.
 */
const BrowserScreenCard: React.FC<BrowserScreenCardProps> = ({ screen }) => {
    const { t } = useTranslation();
    const openBrowser = useContext(OpenBrowserContext);
    if (!screen.screenshot_id) return null;

    return (
        <div className={styles.card}>
            <Globe size={13} className={styles.icon} />
            <div className={styles.meta}>
                {screen.title && <span className={`${styles.title} ui-text-ellipsis`}>{screen.title}</span>}
                {screen.url && <span className={`${styles.url} ui-text-ellipsis`}>{screen.url}</span>}
            </div>
            {isHttpUrl(screen.url) && (
                <a
                    href={safeLink(screen.url)}
                    target="_blank"
                    rel="noreferrer"
                    className={`${styles.externalLink} ${chatHover.externalLink}`}
                    aria-label={t('chat.browserPanel.openExternal')}
                    title={t('chat.browserPanel.openExternal')}
                >
                    <ExternalLink size={12} />
                </a>
            )}
            {openBrowser && (
                <button
                    type="button"
                    className={`${controls.plainButton} ${styles.open}`}
                    onClick={() => openBrowser(screen)}
                    aria-label={t('chat.browserPanel.openInPanel')}
                    title={t('chat.browserPanel.openInPanel')}
                >
                    <PanelRightOpen size={12} />
                    <span>{t('chat.browserPanel.openInPanel')}</span>
                </button>
            )}
        </div>
    );
};

export default BrowserScreenCard;
