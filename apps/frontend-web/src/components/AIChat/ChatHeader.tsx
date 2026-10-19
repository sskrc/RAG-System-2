import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, Info, MessageSquarePlus, Sparkles } from 'lucide-react';
import DrawerMenuButton from '../common/DrawerMenuButton';
import type { ChatModelOption } from './chatTypes';
import styles from './ChatHeader.module.css';

interface ChatHeaderProps {
    onMenuClick?: () => void;
    /** The open conversation's title (below COMPACT it replaces the page name). */
    sessionTitle: string;
    onOpenSessions: () => void;
    activeModel: ChatModelOption | undefined;
    /** "provider/model" of the model answering. */
    subtitle: string;
    onNewConversation: () => void;
    /** Below COMPACT the new-conversation button drops its label. */
    compact: boolean;
    /** Which parts of the capability guide apply (the features this server has on). */
    guide: { mediaConversion: boolean; imageUpscale: boolean; modelChoice: boolean };
}

/** The chat's header: the conversation, the model, what the chat can do, and a new conversation. */
const ChatHeader: React.FC<ChatHeaderProps> = ({
    onMenuClick,
    sessionTitle,
    onOpenSessions,
    activeModel,
    subtitle,
    onNewConversation,
    compact,
    guide,
}) => {
    const { t } = useTranslation();
    const [guideOpen, setGuideOpen] = useState(false);
    const sections = guideOpen ? t('chat.capabilities.sections', { returnObjects: true }) as Array<{ title: string; body: string }> : [];
    // The fifth and sixth sections are media conversion and image upscale,
    // the last is choosing a model: each only where this server has it.
    const visibility = [true, true, true, true, guide.mediaConversion, guide.imageUpscale, true, guide.modelChoice];
    const visibleSections = Array.isArray(sections) ? sections.filter((_, index) => visibility[index] ?? true) : [];

    return (
        <>
            <header className="chat-header">
                {onMenuClick && <DrawerMenuButton onClick={onMenuClick} />}
                <div className="chat-header-heading">
                    {/* Below COMPACT this replaces the page name: the title of
                        the conversation you are in, and the way back to the
                        list. It replaced a second `ui-drawer-button` that sat
                        next to the nav drawer's and looked identical to it. */}
                    <button
                        type="button"
                        className="chat-header-session"
                        onClick={onOpenSessions}
                        aria-label={t('chat.sessions.open')}
                    >
                        <span className="ui-text-ellipsis">{sessionTitle}</span>
                        <ChevronDown size={14} className={styles.sessionChevron} />
                    </button>
                    <h2 className="chat-header-title">
                        <Sparkles size={20} className={`gradient-text chat-header-spark ${styles.titleIcon}`} />
                        <span className="chat-header-name">{t('chat.title')}</span>
                        <span
                            className="ui-text-ellipsis chat-header-model"
                            title={activeModel ? [activeModel.provider, activeModel.model, activeModel.url].filter(Boolean).join(' · ') : undefined}
                        >
                            {subtitle}
                        </span>
                    </h2>
                </div>
                <div className={styles.headerActions}>
                    <button
                        type="button"
                        onClick={() => setGuideOpen((value) => !value)}
                        aria-expanded={guideOpen}
                        aria-label={t('chat.capabilities.button')}
                        title={t('chat.capabilities.button')}
                        className={`${styles.guideButton} ${guideOpen ? styles.guideButtonOpen : styles.guideButtonClosed}`}
                    >
                        <Info size={14} />
                        <span className="chat-guide-label">{t('chat.capabilities.button')}</span>
                    </button>
                    <button
                        type="button"
                        onClick={onNewConversation}
                        aria-label={t('chat.sessions.new')}
                        title={t('chat.sessions.new')}
                        className={styles.newConversationButton}
                    >
                        <MessageSquarePlus size={14} />
                        {!compact && <span>{t('chat.sessions.new')}</span>}
                    </button>
                </div>
            </header>
            {visibleSections.length > 0 && (
                <div className={`chat-result-grid ${styles.capabilityGuide}`}>
                    {visibleSections.map((section) => (
                        <div key={section.title} className={styles.guideSection}>
                            <Sparkles size={14} className={styles.guideSectionIcon} />
                            <div className={styles.guideSectionText}>
                                <div className={styles.guideSectionTitle}>{section.title}</div>
                                <div className={styles.guideSectionBody}>{section.body}</div>
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </>
    );
};

export default ChatHeader;
