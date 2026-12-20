import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye, Sparkles } from 'lucide-react';
import { MessageBoundary } from './MessageBoundary';
import { useIsCompact } from './ui/viewport';
import useEventCallback from './ui/useEventCallback';
import { copyTextToClipboard } from './ui/clipboard';
import type { Message, ToolTraceItem } from './chatTypes';
import { hydrateStoredMessages, restoreAbridgedTrace } from './chatSessionsApi';
import { attachmentUrlsOf, ChatSessionIdContext } from './attachmentUrls';
import { chatErrorMessage, useChatTransport } from './chatTransport';
import ChatMessage from './ChatMessage';
import ChatThreadView from './ChatThreadView';
import ChatScoreDialog from './ChatScoreDialog';
import { useChatFilePreview } from './useChatFilePreview';
import type { JobRow } from './useJobRows';
import { ChatReadOnlyContext } from './chatReadOnly';
import { useChatHost, type ChatBackLayerProps } from './chatHost';
import { ChatLayerContext, InsideChatContext, useChatLayer } from './chatLayer';
import { HostPart } from './partScope';
import { ChatThemeContext, DEFAULT_CHAT_THEME, type ChatTheme } from './ui/chatTheme';
import { controls } from './chatControls';
import { scope } from './chatScope';
import styles from './ChatReadOnlyView.module.css';

export interface ChatReadOnlyViewProps {
    /** The theme the chat is in (as `AIChat`'s). */
    theme?: ChatTheme;
}

/** A shared conversation follows no jobs: the reader has none of its owner's. */
const NO_JOBS = { rowFor: (): JobRow => ({ kind: 'gone' }) };
const nothing = () => undefined;
const nothingAsync = () => Promise.resolve();

const NoBackLayer = ({ onBack, children }: ChatBackLayerProps) => <>{children(onBack)}</>;

/**
 * One conversation, read and not taken part in: what a share link of it
 * opens (chat-share-link-2026-11-22.md). The thread is drawn by the same rows
 * as the chat's, with the conversation's files and the app's files it showed;
 * there is no list, no composer, no call, and no button that would change the
 * conversation (`ChatReadOnlyContext`). The transport it is mounted with
 * reads the one conversation the link opens, whatever id it is asked for.
 */
/** How long the changes of a moment are gathered before the page is read again. */
const READ_AGAIN_SETTLE_MS = 400;

const ChatReadOnlyView: React.FC<ChatReadOnlyViewProps> = ({ theme = DEFAULT_CHAT_THEME }) => {
    const { t } = useTranslation();
    const box = useRef<HTMLDivElement>(null);
    const layer = useChatLayer({ theme, box });
    const host = useChatHost();
    const transport = useChatTransport();
    const isMobile = useIsCompact();
    const filePreview = useChatFilePreview();
    const [title, setTitle] = useState('');
    const [messages, setMessages] = useState<Message[]>([]);
    const [hasOlder, setHasOlder] = useState(false);
    const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
    const [failure, setFailure] = useState('');
    const messagesRef = useRef<Message[]>([]);
    const loadingOlderRef = useRef(false);
    const { attachmentUrl } = useMemo(() => attachmentUrlsOf(transport, ''), [transport]);

    useEffect(() => {
        messagesRef.current = messages;
    }, [messages]);

    useEffect(() => {
        let cancelled = false;
        transport.fetchSession('').then((detail) => {
            if (cancelled) return;
            setTitle(detail.title.trim());
            setMessages(hydrateStoredMessages(detail.messages, t('chat.stopped'), attachmentUrl));
            setHasOlder(detail.has_more);
            setState('ready');
        }, (error: unknown) => {
            if (cancelled) return;
            setFailure(chatErrorMessage(error, t('chat.sessions.loadFailed')));
            setState('failed');
        });
        return () => {
            cancelled = true;
        };
    }, [transport, t, attachmentUrl]);

    const loadOlder = useEventCallback(async () => {
        const first = messagesRef.current[0]?.storedId;
        if (!hasOlder || !first || loadingOlderRef.current) return;
        loadingOlderRef.current = true;
        try {
            const detail = await transport.fetchSession('', first);
            const older = hydrateStoredMessages(detail.messages, t('chat.stopped'), attachmentUrl);
            setMessages((prev) => (prev[0]?.storedId === first ? [...older, ...prev] : prev));
            setHasOlder(detail.has_more);
        } catch (error) {
            console.warn('Failed to load older messages:', error);
        } finally {
            loadingOlderRef.current = false;
        }
    });

    /**
     * The newest page read again, the conversation having changed since (a turn ended, a message was edited or
     * taken out; code-leftovers-2026-12-20.md L11): it replaces what was shown from its first message on, and what
     * was read above it stays. A failure leaves the page as it is; the next change reads it again.
     */
    const readNewest = useEventCallback(async () => {
        try {
            const detail = await transport.fetchSession('');
            const newest = hydrateStoredMessages(detail.messages, t('chat.stopped'), attachmentUrl);
            const first = newest[0]?.storedId;
            const at = first ? messagesRef.current.findIndex((message) => message.storedId === first) : -1;
            setTitle(detail.title.trim());
            if (at > 0) {
                setMessages((prev) => (prev[at]?.storedId === first ? [...prev.slice(0, at), ...newest] : newest));
            } else {
                setMessages(newest);
                setHasOlder(detail.has_more);
            }
        } catch (error) {
            console.warn('Failed to read the shared conversation again:', error);
        }
    });
    const ready = state === 'ready';
    useEffect(() => {
        if (!ready || !transport.watchChanges) return undefined;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const soon = () => {
            if (timer !== null) clearTimeout(timer);
            timer = setTimeout(() => {
                timer = null;
                void readNewest();
            }, READ_AGAIN_SETTLE_MS);
        };
        const stop = transport.watchChanges({
            // A turn that began has nothing to show yet: its answer is read when it ends.
            onChange: ({ change }) => {
                if (change !== 'turn_started') soon();
            },
            onResync: soon,
        });
        return () => {
            stop();
            if (timer !== null) clearTimeout(timer);
        };
    }, [ready, transport, readNewest]);

    const loadMessageDetails = useEventCallback(async (rowKey: string, part: 'thinking' | 'trace') => {
        const message = messagesRef.current.find((candidate) => candidate.rowKey === rowKey);
        if (!message?.storedId) return;
        const details = await transport.fetchMessageDetails('', message.storedId, part);
        setMessages((prev) => prev.map((candidate) => {
            if (candidate.rowKey !== rowKey) return candidate;
            if (part === 'thinking') return { ...candidate, thinking: details.thinking ?? '' };
            const whole = (details.tool_trace ?? []) as unknown as ToolTraceItem[];
            return { ...candidate, toolTrace: restoreAbridgedTrace(candidate.toolTrace ?? [], whole) };
        }));
    });

    const copyMessage = useEventCallback((message: Message) => {
        void copyTextToClipboard(message.content || '').then((copied) => {
            if (!copied) console.warn('Failed to copy chat message content');
        });
    });

    const { FilePreview, AttachmentPreview } = host;
    const Layer = host.BackLayer ?? NoBackLayer;
    const shownTitle = title || t('chat.sessions.untitled');

    return (
        <ChatThemeContext.Provider value={theme}>
            <ChatLayerContext.Provider value={layer}>
                <InsideChatContext.Provider value>
                    <ChatReadOnlyContext.Provider value>
                    <ChatSessionIdContext.Provider value="">
                    <div
                        ref={box}
                        data-chat-ui=""
                        data-chat-theme={theme}
                        className={`${scope.scope} ${controls.fadeIn} ${styles.page}`}
                    >
                        <header className={styles.header}>
                            <h1 className={styles.title}>
                                <Sparkles size={20} className={`${controls.gradientText} ${styles.titleIcon}`} />
                                <span className={controls.ellipsis}>{shownTitle}</span>
                            </h1>
                            <p className={styles.note}>
                                <Eye size={14} className={styles.noteIcon} />
                                <span>{t('chat.shared.readOnly')}</span>
                            </p>
                        </header>
                        <div className={`${controls.glass} ${styles.panel}`}>
                            {state === 'loading' && <p className={styles.status}>{t('chat.shared.loading')}</p>}
                            {state === 'failed' && <p className={styles.status} role="alert">{failure}</p>}
                            {state === 'ready' && (
                                <ChatThreadView messages={messages} older={{ has: hasOlder, load: () => void loadOlder() }}>
                                    {messages.map((msg, i) => (
                                        <MessageBoundary key={msg.rowKey ?? i}>
                                            <ChatMessage
                                                message={msg}
                                                index={i}
                                                isMobile={isMobile}
                                                jobRows={NO_JOBS}
                                                onExecuteOperation={nothingAsync}
                                                onRejectOperation={nothing}
                                                onAnswerQuestion={nothing}
                                                onAllowKindAlways={nothing}
                                                onOpenPreview={filePreview.open}
                                                onOpenAttachment={filePreview.openAttachment}
                                                onCopy={copyMessage}
                                                onEdit={nothing}
                                                onLoadDetails={loadMessageDetails}
                                            />
                                        </MessageBoundary>
                                    ))}
                                </ChatThreadView>
                            )}
                        </div>
                        {filePreview.isOpen && (
                            <HostPart>
                                <Layer onBack={filePreview.reset}>
                                    {(close) => (
                                        <>
                                            {filePreview.target && FilePreview && (
                                                <FilePreview
                                                    file={filePreview.target.file}
                                                    onClose={close}
                                                    onPrev={filePreview.hasPrev ? () => filePreview.move(-1) : undefined}
                                                    onNext={filePreview.hasNext ? () => filePreview.move(1) : undefined}
                                                    hasPrev={filePreview.hasPrev}
                                                    hasNext={filePreview.hasNext}
                                                />
                                            )}
                                            {filePreview.attachment && AttachmentPreview && (
                                                <AttachmentPreview
                                                    attachment={filePreview.attachment.attachment}
                                                    url={filePreview.attachment.url}
                                                    onClose={close}
                                                    onPrev={filePreview.hasPrev ? () => filePreview.move(-1) : undefined}
                                                    onNext={filePreview.hasNext ? () => filePreview.move(1) : undefined}
                                                    hasPrev={filePreview.hasPrev}
                                                    hasNext={filePreview.hasNext}
                                                />
                                            )}
                                            {filePreview.score && <ChatScoreDialog attachment={filePreview.score} onClose={close} />}
                                        </>
                                    )}
                                </Layer>
                            </HostPart>
                        )}
                    </div>
                    </ChatSessionIdContext.Provider>
                    </ChatReadOnlyContext.Provider>
                </InsideChatContext.Provider>
            </ChatLayerContext.Provider>
        </ChatThemeContext.Provider>
    );
};

export default ChatReadOnlyView;
