import React, { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot } from 'lucide-react';
import OverlayScrollbar from '../common/OverlayScrollbar';
import type { Message } from './chatTypes';
import { useStickToBottom } from './useStickToBottom';
import styles from './ChatThreadView.module.css';

interface ChatThreadViewProps {
    messages: Message[];
    /** The rows, one per message. */
    children: React.ReactNode;
}

/**
 * The conversation's scrolling list. It follows the bottom while an answer
 * streams in, unless the reader has scrolled up to read; sending a message,
 * joining a running turn or opening another conversation follows it again.
 */
const ChatThreadView: React.FC<ChatThreadViewProps> = ({ messages, children }) => {
    const { t } = useTranslation();
    const scrollRef = useRef<HTMLDivElement>(null);
    const onScroll = useStickToBottom(scrollRef, messages);
    return (
        <>
            {messages.length === 0 && (
                // Decorative only: it spans the whole panel (composer
                // included), so it must not take the pointer.
                <div className={styles.emptyState}>
                    <Bot size={48} strokeWidth={1} />
                    <p className={styles.emptyText}>{t('chat.empty')}</p>
                </div>
            )}
            <div className={`chat-thread ui-oscroll ${styles.messageList}`} ref={scrollRef} onScroll={onScroll}>
                {children}
            </div>
            <OverlayScrollbar targetRef={scrollRef} />
        </>
    );
};

export default ChatThreadView;
