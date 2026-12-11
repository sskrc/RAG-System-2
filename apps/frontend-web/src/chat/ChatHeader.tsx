import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Info, Menu, MessageSquarePlus, PanelLeft, Share2, Sparkles } from 'lucide-react';
import CapabilityGuide from './CapabilityGuide';
import { controls } from './chatControls';
import styles from './ChatHeader.module.css';

interface ChatHeaderProps {
    /**
     * Opens the app's own navigation. With it the header has a menu button at its left; without it, none. The button shows
     * only below WIDE (1024px), where the app's sidebar is a drawer; above it the sidebar is a column that is always there
     * and the button would open nothing (chat-sidebar-with-workspace-2026-12-11.md).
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
    /** Opens the app's dialog of the conversation's links; without it, no share button. */
    onShare?: () => void;
    /**
     * A work area is open beside the conversation, and the list's column gives it room until asked back: whether the
     * column is out. With it the header has a toggle for the column at its left (above COMPACT only: below it the list is
     * a drawer, which the conversation's title opens); without it, none.
     */
    listShown?: boolean;
    /** Puts the list's column out or away (with `listShown`). */
    onToggleList?: () => void;
}

/**
 * The chat's header: the conversation, what the chat can do, its links, and a
 * new conversation. The browser's panel and the design area have no button
 * here (chat-header-no-panels-2026-11-30.md): they open on their own when a
 * turn uses them, and from their cards in the conversation.
 */
const ChatHeader: React.FC<ChatHeaderProps> = ({
    onMenuClick,
    sessionTitle,
    onOpenSessions,
    onNewConversation,
    compact,
    embedded,
    onShare,
    listShown,
    onToggleList,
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
                {listShown !== undefined && onToggleList && (
                    <button
                        type="button"
                        onClick={onToggleList}
                        aria-pressed={listShown}
                        aria-label={t('chat.sessions.open')}
                        title={t('chat.sessions.open')}
                        className={`${controls.glass} ${styles.listToggle}${listShown ? ` ${styles.listToggleOn}` : ''}`}
                    >
                        <PanelLeft size={20} />
                    </button>
                )}
                <div className={on(styles.heading, styles.headingEmbedded)}>
                    {/* Below COMPACT this replaces the page name: the title of
                        the conversation you are in, and the way back to the
                        list. It replaced a second drawer button that sat
                        next to the nav drawer's and looked identical to it. */}
                    <button
                        type="button"
                        className={on(styles.headerSession, styles.headerSessionEmbedded)}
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
                    {onShare && (
                        <button
                            type="button"
                            onClick={onShare}
                            aria-label={t('chat.sessions.share')}
                            title={t('chat.sessions.share')}
                            className={`${styles.guideButton} ${styles.guideButtonClosed}`}
                        >
                            <Share2 size={14} />
                            <span className={on(styles.guideLabel, styles.guideLabelEmbedded)}>{t('chat.sessions.shareLabel')}</span>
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
