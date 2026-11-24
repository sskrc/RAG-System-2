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
    /** The live page of the conversation (browserFrame.ts): shown in place of the screenshots while it is open. */
    liveUrl?: string | null;
    /** Kept running but out of sight (during a call): taking the frame away would end the page. */
    hidden?: boolean;
}

const isHttpUrl = (url?: string): url is string =>
    Boolean(url && (url.startsWith('https://') || url.startsWith('http://')));

/**
 * Live browser viewport panel (DeepSeek Harness style): the chat's browser page itself
 * while it is open (browser-in-chat-2026-11-21.md), and otherwise the latest browser
 * screen, with the earlier browser actions to step through and the screenshot to zoom.
 */
const BrowserPanel: React.FC<BrowserPanelProps> = ({
    screens,
    selectedIndex,
    onSelectIndex,
    onClose,
    loading,
    compact = false,
    liveUrl = null,
    hidden = false,
}) => {
    const { t } = useTranslation();
    const { attachmentUrl } = useAttachmentUrls();
    if (!liveUrl && screens.length === 0) return null;

    const activeIndex = selectedIndex === null
        ? screens.length - 1
        : Math.max(0, Math.min(selectedIndex, screens.length - 1));
    const current = liveUrl ? undefined : screens[activeIndex];
    if (!liveUrl && !current?.screenshot_id) return null;

    const src = current?.screenshot_id ? attachmentUrl(current.screenshot_id) : '';
    const label = current?.title || current?.url || t('chat.browserPanel.title');
    const shape = compact ? `${styles.panelCompact}${liveUrl ? ` ${styles.panelCompactLive}` : ''}` : `${controls.glass} ${styles.panel}`;

    const external = current && isHttpUrl(current.url) ? (
        <a
            href={safeLink(current.url)}
            target="_blank"
            rel="noreferrer"
            className={`${styles.iconButton} ${chatHover.browserIcon}`}
            aria-label={t('chat.browserPanel.openExternal')}
            title={t('chat.browserPanel.openExternal')}
        >
            <ExternalLink size={compact ? 15 : 13} />
        </a>
    ) : null;
    const iconSize = compact ? 16 : 14;

    return (
        <aside
            aria-label={t('chat.browserPanel.title')}
            aria-hidden={hidden || undefined}
            inert={hidden || undefined}
            className={`${shape}${hidden ? ` ${styles.offscreen}` : ''}`}
        >
            <div className={styles.header}>
                {/* On a phone the page's title and address take the header's line: one row, the rest is the screen (browser-mobile-ui-2026-11-21.md). */}
                {compact && current && (current.title || current.url) ? (
                    <div className={styles.headerPage}>
                        <Globe size={15} className={styles.headerIcon} />
                        <div className={styles.addressMeta}>
                            {current.title && <span className={`${styles.pageTitle} ui-text-ellipsis`}>{current.title}</span>}
                            {current.url && <span className={`${styles.pageUrl} ui-text-ellipsis`}>{current.url}</span>}
                        </div>
                        {loading && <span className={styles.liveDot} aria-label={t('chat.browserPanel.live')} />}
                    </div>
                ) : (
                    <div className={styles.headerTitle}>
                        <Globe size={15} />
                        <span>{t('chat.browserPanel.title')}</span>
                        {loading && <span className={styles.liveDot} aria-label={t('chat.browserPanel.live')} />}
                    </div>
                )}
                <div className={styles.headerControls}>
                    {!liveUrl && screens.length > 1 && (
                        <div className={styles.stepNav}>
                            <button
                                type="button"
                                className={`${controls.plainButton} ${styles.iconButton} ${chatHover.browserIcon}`}
                                onClick={() => onSelectIndex(Math.max(0, activeIndex - 1))}
                                disabled={activeIndex <= 0}
                                aria-label={t('chat.browserPanel.prevStep')}
                                title={t('chat.browserPanel.prevStep')}
                            >
                                <ChevronLeft size={iconSize} />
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
                                <ChevronRight size={iconSize} />
                            </button>
                        </div>
                    )}
                    {compact && external}
                    <button
                        type="button"
                        className={`${controls.plainButton} ${styles.iconButton} ${chatHover.browserIcon}`}
                        onClick={onClose}
                        aria-label={t('chat.browserPanel.close')}
                        title={t('chat.browserPanel.close')}
                    >
                        <X size={iconSize} />
                    </button>
                </div>
            </div>
            {!compact && current && (current.title || current.url) && (
                <div className={styles.addressBar}>
                    <div className={styles.addressMeta}>
                        {current.title && <span className={`${styles.pageTitle} ui-text-ellipsis`}>{current.title}</span>}
                        {current.url && <span className={`${styles.pageUrl} ui-text-ellipsis`}>{current.url}</span>}
                    </div>
                    {external}
                </div>
            )}
            {liveUrl ? (
                <div className={styles.liveWrap}>
                    {/* no-sandbox: the frame is the app's own /browser.html, which answers the chat over a same-origin BroadcastChannel and reaches WISP with the session cookie; without allow-same-origin it could do neither, and allow-scripts with allow-same-origin is no sandbox (browser-in-chat-2026-11-21.md). */}
                    <iframe className={styles.liveFrame} src={liveUrl} title={t('chat.browserPanel.title')} allow="cross-origin-isolated" />
                </div>
            ) : (
                <div className={styles.viewportWrap}>
                    <ZoomableImage
                        src={src}
                        href={src}
                        alt={label}
                        className={styles.viewportFrame}
                        imageClassName={styles.viewportImage}
                    />
                </div>
            )}
        </aside>
    );
};

export default BrowserPanel;
