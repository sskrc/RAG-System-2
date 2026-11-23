import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Globe, Info, Menu, MessageSquarePlus, Palette, Share2, Sparkles } from 'lucide-react';
import CapabilityGuide from './CapabilityGuide';
import { controls } from './chatControls';
import styles from './ChatHeader.module.css';

interface ChatHeaderProps {
    /**
     * Opens the app's own navigation. With it the header has a menu button at its left; without it, none. The app gives it
     * where it has a drawer to open (the chat does not know at what width that is).
     */
    onMenuClick?: () => void;
    /** The open conversation's title (below COMPACT it replaces the page name). */
    sessionTitle: string;
    onOpenSessions: () => void;
    onNewConversation: () => void;
    /** Below COMPACT the new-conversation button drops its label. */
    compact: boolean;
    /** The editor's side panel: the compact header at any window width, with room for the panel's own close button. */
    embedded?: boolean;
    /** Number of browser screenshots in the active conversation; shows the toggle when > 0. */
    browserScreenCount?: number;
    browserPanelOpen?: boolean;
    onToggleBrowserPanel?: () => void;
    /** Opens the app's dialog of the conversation's links; without it, no share button. */
    onShare?: () => void;
    /** The list is a drawer at every width (the work area is open): the conversation's button shows beside the page name. */
    listInDrawer?: boolean;
    /** Opens and closes the app's work area (the design area, chat-design-memory-schedule-2026-11-23.md I3), given when the conversation has a page; without it, no button. */
    onToggleCanvas?: () => void;
    canvasOpen?: boolean;
    /** How many pages the conversation holds, said on the button when there are any. */
    canvasCount?: number;
}

/** The chat's header: the conversation, the model, what the chat can do, and a new conversation. */
const ChatHeader: React.FC<ChatHeaderProps> = ({
    onMenuClick,
    sessionTitle,
    onOpenSessions,
    onNewConversation,
    compact,
    embedded,
    browserScreenCount = 0,
    browserPanelOpen = false,
    onToggleBrowserPanel,
    onShare,
    listInDrawer = false,
    onToggleCanvas,
    canvasOpen = false,
    canvasCount = 0,
}) => {
    const { t } = useTranslation();
    const newLabel = t('chat.sessions.new');
    const [guideOpen, setGuideOpen] = useState(false);
    // The side panel's changes to the header's own classes.
    const on = (base: string, embeddedClass: string) => (embedded ? `${base} ${embeddedClass}` : base);
    return (
        <>
            <header className={on(styles.chatHeader, styles.headerEmbedded)}>
                {onMenuClick && (
                    <button
                        type="button"
                        onClick={onMenuClick}
                        aria-label={t('chat.ui.common.openMenu')}
                        title={t('chat.ui.common.openMenu')}
                        className={`${controls.glass} ${styles.drawerButton}`}
                    >
                        <Menu size={20} />
                    </button>
                )}
                <div className={on(styles.heading, styles.headingEmbedded)}>
                    {/* Below COMPACT this replaces the page name: the title of
                        the conversation you are in, and the way back to the
                        list. It replaced a second drawer button that sat
                        next to the nav drawer's and looked identical to it. */}
                    <button
                        type="button"
                        className={listInDrawer ? `${styles.headerSession} ${styles.headerSessionEmbedded}` : on(styles.headerSession, styles.headerSessionEmbedded)}
                        onClick={onOpenSessions}
                        aria-label={t('chat.sessions.open')}
                    >
                        <span className={controls.ellipsis}>{sessionTitle}</span>
                        <ChevronDown size={14} className={styles.sessionChevron} />
                    </button>
                    <h2 className={on(styles.title, styles.titleEmbedded)}>
                        <Sparkles size={20} className={`${controls.gradientText} ${styles.titleIcon}`} />
                        <span className={`${controls.ellipsis} ${styles.name}`}>{t('chat.title')}</span>
                    </h2>
                </div>
                <div className={styles.headerActions}>
                    {onToggleCanvas && (
                        <button
                            type="button"
                            onClick={onToggleCanvas}
                            aria-pressed={canvasOpen}
                            aria-label={t('chat.canvas.toggle')}
                            title={t('chat.canvas.toggle')}
                            className={`${styles.guideButton} ${canvasOpen ? styles.guideButtonOpen : styles.guideButtonClosed}`}
                        >
                            <Palette size={14} />
                            <span className={on(styles.guideLabel, styles.guideLabelEmbedded)}>
                                {canvasCount > 1 ? t('chat.canvas.buttonCount', { count: canvasCount }) : t('chat.canvas.button')}
                            </span>
                        </button>
                    )}
                    {browserScreenCount > 0 && onToggleBrowserPanel && (
                        <button
                            type="button"
                            onClick={onToggleBrowserPanel}
                            aria-pressed={browserPanelOpen}
                            aria-label={t('chat.browserPanel.toggle')}
                            title={t('chat.browserPanel.toggle')}
                            className={`${styles.guideButton} ${browserPanelOpen ? styles.guideButtonOpen : styles.guideButtonClosed}`}
                        >
                            <Globe size={14} />
                            <span className={on(styles.guideLabel, styles.guideLabelEmbedded)}>{t('chat.browserPanel.button')}</span>
                        </button>
                    )}
                    {onShare && (
                        <button
                            type="button"
                            onClick={onShare}
                            aria-label={t('chat.sessions.share')}
                            title={t('chat.sessions.share')}
                            className={`${styles.guideButton} ${styles.guideButtonClosed}`}
                        >
                            <Share2 size={14} />
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => setGuideOpen((value) => !value)}
                        aria-expanded={guideOpen}
                        aria-label={t('chat.capabilities.button')}
                        title={t('chat.capabilities.button')}
                        className={`${styles.guideButton} ${guideOpen ? styles.guideButtonOpen : styles.guideButtonClosed}`}
                    >
                        <Info size={14} />
                        <span className={on(styles.guideLabel, styles.guideLabelEmbedded)}>{t('chat.capabilities.button')}</span>
                    </button>
                    <button
                        type="button"
                        onClick={onNewConversation}
                        aria-label={newLabel}
                        title={newLabel}
                        className={styles.newConversationButton}
                    >
                        <MessageSquarePlus size={14} />
                        {!compact && <span>{newLabel}</span>}
                    </button>
                </div>
            </header>
            {guideOpen && <CapabilityGuide />}
        </>
    );
};

export default ChatHeader;
