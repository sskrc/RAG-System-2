import React from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink, Globe } from 'lucide-react';
import type { BrowserScreenRef } from './chatTypes';
import { useAttachmentUrls } from './attachmentUrls';
import { safeLink } from './safeLink';
import ZoomableImage from './ui/ZoomableImage';
import styles from './BrowserScreenCard.module.css';
import { chatHover } from './chatHover';

interface BrowserScreenCardProps {
    screen: BrowserScreenRef;
}

const isHttpUrl = (url?: string): url is string =>
    Boolean(url && (url.startsWith('https://') || url.startsWith('http://')));

/** Inline browser viewport card shown under a `browser_*` tool call in the trace. */
const BrowserScreenCard: React.FC<BrowserScreenCardProps> = ({ screen }) => {
    const { t } = useTranslation();
    const { attachmentUrl } = useAttachmentUrls();
    if (!screen.screenshot_id) return null;
    const src = attachmentUrl(screen.screenshot_id);
    const label = screen.title || screen.url || t('chat.browserPanel.title');

    return (
        <div className={styles.card}>
            <div className={styles.bar}>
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
            </div>
            <ZoomableImage
                src={src}
                href={src}
                alt={label}
                className={styles.viewport}
                imageClassName={styles.image}
                loading="lazy"
            />
        </div>
    );
};

export default BrowserScreenCard;
