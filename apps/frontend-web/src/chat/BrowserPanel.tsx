import React from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, ExternalLink, Globe, X } from 'lucide-react';
import type { BrowserScreenEntry } from './browserScreens';
import { useAttachmentUrls } from './attachmentUrls';
import { safeLink } from './safeLink';
import ZoomableImage from './ui/ZoomableImage';
import { controls } from './chatControls';
import styles from './BrowserPanel.module.css';
import { chatHover } from './chatHover';

interface BrowserPanelProps {
    screens: BrowserScreenEntry[];
    selectedIndex: number | null;
    onSelectIndex: (index: number | null) => void;
    onClose: () => void;
    loading: boolean;
    compact?: boolean;
}

const isHttpUrl = (url?: string): url is string =>
    Boolean(url && (url.startsWith('https://') || url.startsWith('http://')));

/**
 * Live browser viewport panel (DeepSeek Harness style): shows the latest
 * browser screen alongside the conversation and lets the user step through
 * earlier browser actions or zoom the screenshot.
 */
const BrowserPanel: React.FC<BrowserPanelProps> = ({
    screens,
    selectedIndex,
    onSelectIndex,
    onClose,
    loading,
    compact = false,
}) => {
    const { t } = useTranslation();
    const { attachmentUrl } = useAttachmentUrls();
    if (screens.length === 0) return null;

    const activeIndex = selectedIndex === null
        ? screens.length - 1
        : Math.max(0, Math.min(selectedIndex, screens.length - 1));
    const current = screens[activeIndex];
    if (!current?.screenshot_id) return null;

    const src = attachmentUrl(current.screenshot_id);
    const label = current.title || current.url || t('chat.browserPanel.title');

    return (
        <aside
            aria-label={t('chat.browserPanel.title')}
            className={`${compact ? styles.panelCompact : `${controls.glass} ${styles.panel}`}`}
        >
            <div className={styles.header}>
                <div className={styles.headerTitle}>
                    <Globe size={15} />
                    <span>{t('chat.browserPanel.title')}</span>
                    {loading && <span className={styles.liveDot} aria-label={t('chat.browserPanel.live')} />}
                </div>
                <div className={styles.headerControls}>
                    {screens.length > 1 && (
                        <div className={styles.stepNav}>
                            <button
                                type="button"
                                className={`${controls.plainButton} ${styles.iconButton} ${chatHover.browserIcon}`}
                                onClick={() => onSelectIndex(Math.max(0, activeIndex - 1))}
                                disabled={activeIndex <= 0}
                                aria-label={t('chat.browserPanel.prevStep')}
                                title={t('chat.browserPanel.prevStep')}
                            >
                                <ChevronLeft size={14} />
                            </button>
                            <span>{activeIndex + 1} / {screens.length}</span>
                            <button
                                type="button"
                                className={`${controls.plainButton} ${styles.iconButton} ${chatHover.browserIcon}`}
                                onClick={() => {
                                    const next = activeIndex + 1;
                                    onSelectIndex(next >= screens.length - 1 ? null : next);
                                }}
                                disabled={activeIndex >= screens.length - 1}
                                aria-label={t('chat.browserPanel.nextStep')}
                                title={t('chat.browserPanel.nextStep')}
                            >
                                <ChevronRight size={14} />
                            </button>
                        </div>
                    )}
                    <button
                        type="button"
                        className={`${controls.plainButton} ${styles.iconButton} ${chatHover.browserIcon}`}
                        onClick={onClose}
                        aria-label={t('chat.browserPanel.close')}
                        title={t('chat.browserPanel.close')}
                    >
                        <X size={14} />
                    </button>
                </div>
            </div>
            {(current.title || current.url) && (
                <div className={styles.addressBar}>
                    <div className={styles.addressMeta}>
                        {current.title && <span className={`${styles.pageTitle} ui-text-ellipsis`}>{current.title}</span>}
                        {current.url && <span className={`${styles.pageUrl} ui-text-ellipsis`}>{current.url}</span>}
                    </div>
                    {isHttpUrl(current.url) && (
                        <a
                            href={safeLink(current.url)}
                            target="_blank"
                            rel="noreferrer"
                            className={styles.iconButton}
                            aria-label={t('chat.browserPanel.openExternal')}
                            title={t('chat.browserPanel.openExternal')}
                        >
                            <ExternalLink size={13} />
                        </a>
                    )}
                </div>
            )}
            <div className={styles.viewportWrap}>
                <ZoomableImage
                    src={src}
                    href={src}
                    alt={label}
                    className={styles.viewportFrame}
                    imageClassName={styles.viewportImage}
                />
            </div>
        </aside>
    );
};

export default BrowserPanel;
