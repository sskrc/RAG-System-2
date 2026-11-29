import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, ExternalLink, Globe, ListOrdered, MonitorPlay, X } from 'lucide-react';
import type { BrowserHandoff, BrowserScreenEntry } from './browserScreens';
import { useAttachmentUrls } from './attachmentUrls';
import { safeLink } from './safeLink';
import ZoomableImage from './ui/ZoomableImage';
import BrowserLive from './BrowserLive';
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
    /**
     * The live view's socket of the conversation's page in the user's browser on the server: shown in
     * place of the screenshots while it is open (browser-server-chromium-2026-11-29.md).
     */
    liveSocketUrl?: string | null;
    /** Where the server has the browser: shows the conversation's page live in place of its screens. */
    onGoLive?: () => void;
    /** What the live page opens when it is empty (the address of the screen it was opened from). */
    liveStartUrl?: string | null;
    /** A hand-off the model asked of the user: its words, and the card's two answers. */
    handoff?: (BrowserHandoff & { onDone: () => void; onCancel: () => void }) | null;
    /**
     * A step chosen in the record: its screen shown (out of the live page). Without it the record
     * only selects among the screens.
     */
    onShowStep?: (index: number) => void;
    /** A spot marked on the live page: the frame with its box, and the page's address. */
    onMark?: (picture: File, url: string) => void;
}

const isHttpUrl = (url?: string): url is string =>
    Boolean(url && (url.startsWith('https://') || url.startsWith('http://')));

/**
 * The browser panel: the conversation's page live (its frames, and the user's own hand in it)
 * while the view is open, and otherwise the latest browser screen, with the earlier browser
 * actions to step through and the screenshot to zoom.
 */
const BrowserPanel: React.FC<BrowserPanelProps> = ({
    screens,
    selectedIndex,
    onSelectIndex,
    onClose,
    loading,
    compact = false,
    liveSocketUrl = null,
    onGoLive,
    liveStartUrl = null,
    handoff = null,
    onMark,
    onShowStep,
}) => {
    const { t } = useTranslation();
    const { attachmentUrl } = useAttachmentUrls();
    // The record (browser-tools-more-2026-11-29.md L11): the conversation's browser steps in a list.
    const [recordOpen, setRecordOpen] = useState(false);
    if (!liveSocketUrl && screens.length === 0) return null;

    const activeIndex = selectedIndex === null
        ? screens.length - 1
        : Math.max(0, Math.min(selectedIndex, screens.length - 1));
    const current = liveSocketUrl ? undefined : screens[activeIndex];
    if (!liveSocketUrl && !current?.screenshot_id) return null;

    const src = current?.screenshot_id ? attachmentUrl(current.screenshot_id) : '';
    const label = current?.title || current?.url || t('chat.browserPanel.title');
    const shape = compact ? styles.panelCompact : `${controls.glass} ${styles.panel}`;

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
        <aside aria-label={t('chat.browserPanel.title')} className={shape}>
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
                    {!liveSocketUrl && screens.length > 1 && (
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
                    {screens.length > 0 && (
                        <button
                            type="button"
                            className={`${controls.plainButton} ${styles.iconButton} ${chatHover.browserIcon}`}
                            onClick={() => setRecordOpen((open) => !open)}
                            aria-pressed={recordOpen}
                            aria-label={t('chat.browserPanel.record')}
                            title={t('chat.browserPanel.record')}
                        >
                            <ListOrdered size={iconSize} />
                        </button>
                    )}
                    {compact && external}
                    {!liveSocketUrl && onGoLive && (
                        <button
                            type="button"
                            className={`${controls.plainButton} ${styles.iconButton} ${chatHover.browserIcon}`}
                            onClick={onGoLive}
                            aria-label={t('chat.browserPanel.goLive')}
                            title={t('chat.browserPanel.goLive')}
                        >
                            <MonitorPlay size={iconSize} />
                        </button>
                    )}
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
            {!compact && !liveSocketUrl && current && (current.title || current.url) && (
                <div className={styles.addressBar}>
                    <div className={styles.addressMeta}>
                        {current.title && <span className={`${styles.pageTitle} ui-text-ellipsis`}>{current.title}</span>}
                        {current.url && <span className={`${styles.pageUrl} ui-text-ellipsis`}>{current.url}</span>}
                    </div>
                    {external}
                </div>
            )}
            {handoff && (
                <div className={styles.handoff} role="status">
                    <span className={styles.handoffText}>{handoff.summary || t('chat.browserPanel.handoff')}</span>
                    <div className={styles.handoffButtons}>
                        <button type="button" className={`${controls.plainButton} ${styles.handoffDone}`} onClick={handoff.onDone}>
                            {t('chat.browserPanel.handoffDone')}
                        </button>
                        <button type="button" className={`${controls.plainButton} ${styles.handoffCancel}`} onClick={handoff.onCancel}>
                            {t('chat.browserPanel.handoffCancel')}
                        </button>
                    </div>
                </div>
            )}
            {recordOpen && screens.length > 0 ? (
                <ol className={styles.record} aria-label={t('chat.browserPanel.record')}>
                    {screens.map((screen, index) => (
                        <li key={screen.key}>
                            <button
                                type="button"
                                className={`${controls.plainButton} ${styles.recordStep}`}
                                aria-current={!liveSocketUrl && index === activeIndex ? 'step' : undefined}
                                onClick={() => {
                                    setRecordOpen(false);
                                    if (onShowStep) onShowStep(index);
                                    else onSelectIndex(index >= screens.length - 1 ? null : index);
                                }}
                            >
                                <span className={styles.recordNumber}>{index + 1}</span>
                                {screen.screenshot_id && <img className={styles.recordShot} src={attachmentUrl(screen.screenshot_id)} alt="" loading="lazy" />}
                                <span className={styles.recordWords}>
                                    <span className={`${styles.recordTool} ui-text-ellipsis`}>{t(`chat.tools.${screen.tool}`, { defaultValue: screen.tool })}</span>
                                    {screen.detail && <span className={`${styles.recordDetail} ui-text-ellipsis`}>{screen.detail}</span>}
                                    {(screen.title || screen.url) && <span className={`${styles.recordUrl} ui-text-ellipsis`}>{screen.title || screen.url}</span>}
                                </span>
                            </button>
                        </li>
                    ))}
                </ol>
            ) : liveSocketUrl ? (
                <BrowserLive socketUrl={liveSocketUrl} compact={compact} startUrl={liveStartUrl} onMark={onMark} />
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
