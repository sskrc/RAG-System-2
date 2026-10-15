import React, { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { Bot, ChevronDown, ChevronUp, Code2, Copy, Loader2, Pencil, User } from 'lucide-react';
import GrowiMarkdownPreview from '../Markdown/GrowiMarkdownPreview';
import type { ImageUpscaleJob } from '../../services/ImageUpscaleService';
import { formatSize } from '../../utils/fileUtils';
import { isChatImageSrc } from './chatImagePolicy';
import type { Message, PresentedFileItem, ToolTraceItem } from './chatTypes';
import {
    attachmentsToShow,
    buildMessageRawDetails,
    messageHasTimelineActivity,
    messageHasTimelineThinking,
} from './chatMessages';
import { downloadStageLabel } from './chatStreamEvents';
import type { ConversionJobRow } from './useConversionJobRows';
import MessageAttachments from './MessageAttachments';
import PresentedFiles from './PresentedFiles';
import ToolTraceView, { ThinkingStream, TodoList } from './ToolTraceView';
import styles from './ChatMessage.module.css';

type PendingOperation = NonNullable<ToolTraceItem['pending_operation']>;

interface ChatMessageProps {
    message: Message;
    /** Where the message sits in the thread: editing a message cuts the thread there. */
    index: number;
    isMobile: boolean;
    imageUpscaleJobs: ImageUpscaleJob[];
    conversionRows: { rowFor: (jobId: string) => ConversionJobRow };
    onExecuteOperation: (operation: PendingOperation) => Promise<void>;
    onRejectOperation: (operation: PendingOperation) => void;
    onAllowKindAlways: (kind: string) => void;
    onOpenVideoAt: (uuid: string, seconds: number) => void;
    onOpenPreview: (file: PresentedFileItem, siblings: PresentedFileItem[]) => void;
    onOpenInExplorer: (file: PresentedFileItem) => void;
    onCopy: (message: Message) => void;
    onEdit: (index: number, message: Message) => void;
}

/** What an answer that has drawn nothing yet is waiting on. */
const StreamingStatus: React.FC<{ message: Message }> = ({ message }) => {
    const { t } = useTranslation();
    const label = message.statusStage === 'transcribing'
        ? `${t('chat.stageTranscribing')}${message.statusDetail ? ` — ${message.statusDetail}` : ''}`
        : message.statusStage === 'queue_wait'
            ? t('chat.stageQueueWait')
            : message.statusStage === 'model_downloading'
                ? downloadStageLabel(message.statusProgress, t('chat.stageModelDownloading'), formatSize)
                : message.statusStage === 'model_loading'
                    ? t('chat.stageModelLoading')
                    : t('chat.thinking');
    return <div className={styles.streamingStatus}>{label}</div>;
};

/**
 * One message of the thread: the avatar, the bubble (attachments, the
 * answer's thinking, checklist, tool trace, text and files) and, under it,
 * the user's copy and edit buttons or the answer's raw details.
 *
 * The thread keys each row by `message.rowKey`, so the panels opened in a
 * row stay with that message; only the message being answered changes while
 * a turn streams, and the other rows are not drawn again.
 */
const ChatMessage: React.FC<ChatMessageProps> = ({
    message,
    index,
    isMobile,
    imageUpscaleJobs,
    conversionRows,
    onExecuteOperation,
    onRejectOperation,
    onAllowKindAlways,
    onOpenVideoAt,
    onOpenPreview,
    onOpenInExplorer,
    onCopy,
    onEdit,
}) => {
    const { t } = useTranslation();
    const [detailsOpen, setDetailsOpen] = useState(false);
    const assistant = message.role === 'assistant';
    const attachments = attachmentsToShow(message);
    return (
        <motion.div
            className={`chat-message ${styles.messageRow} ${assistant ? styles.messageRowAssistant : styles.messageRowUser}`}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
        >
            <div className={`chat-avatar ${styles.messageAvatar} ${assistant ? styles.messageAvatarAssistant : styles.messageAvatarUser}`}>
                {assistant
                    ? (message.isStreaming ? <Loader2 size={16} className="animate-spin" /> : <Bot size={16} />)
                    : <User size={isMobile ? 14 : 16} />}
            </div>
            <div className={`chat-bubble-wrap ${styles.bubbleColumn} ${assistant ? styles.bubbleColumnAssistant : styles.bubbleColumnUser}`}>
                <div className={`markdown-content chat-bubble ${styles.messageBubble} ${assistant ? styles.messageBubbleAssistant : styles.messageBubbleUser}`}>
                    {attachments && <MessageAttachments items={attachments} />}
                    {!message.attachments && message.image && (
                        <div className={styles.legacyImageFrame}>
                            <img src={message.image} alt={t('chat.attachments.userUploadAlt')} className={styles.legacyImage} />
                        </div>
                    )}
                    {assistant && !messageHasTimelineThinking(message) && <ThinkingStream message={message} />}
                    {assistant && <TodoList message={message} />}
                    {assistant && message.toolTrace && message.toolTrace.length > 0 && (
                        <ToolTraceView
                            traces={message.toolTrace}
                            isMobile={isMobile}
                            imageUpscaleJobs={imageUpscaleJobs}
                            conversionRows={conversionRows}
                            onExecuteOperation={onExecuteOperation}
                            onRejectOperation={onRejectOperation}
                            onAllowKindAlways={onAllowKindAlways}
                            onOpenVideoAt={onOpenVideoAt}
                        />
                    )}
                    <GrowiMarkdownPreview content={message.content} normalizeMathDelimiters zoomableMedia allowImageSrc={isChatImageSrc} />
                    {assistant && (
                        <PresentedFiles
                            items={message.presentedFiles || []}
                            onOpenPreview={onOpenPreview}
                            onOpenInExplorer={onOpenInExplorer}
                        />
                    )}
                    {assistant && message.isStreaming && !messageHasTimelineActivity(message) && <StreamingStatus message={message} />}
                </div>

                {!assistant && (
                    <div className={styles.userMessageActions}>
                        <button
                            type="button"
                            onClick={() => onCopy(message)}
                            aria-label={t('chat.copyMessage')}
                            title={t('chat.copyMessage')}
                            className="chat-message-action"
                        >
                            <Copy size={14} />
                        </button>
                        <button
                            type="button"
                            onClick={() => onEdit(index, message)}
                            aria-label={t('chat.editMessage')}
                            title={t('chat.editMessage')}
                            className="chat-message-action"
                        >
                            <Pencil size={14} />
                        </button>
                    </div>
                )}
                {assistant && (
                    <div className={styles.messageDetails}>
                        <button
                            type="button"
                            onClick={() => setDetailsOpen((open) => !open)}
                            aria-expanded={detailsOpen}
                            className={styles.detailsToggle}
                        >
                            <Code2 size={14} />
                            <span>{detailsOpen ? t('chat.details.hide') : t('chat.details.show')}</span>
                            {detailsOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                        </button>
                        {detailsOpen && (
                            <pre className={styles.detailsJson}>
                                {JSON.stringify(buildMessageRawDetails(message), null, 2)}
                            </pre>
                        )}
                    </div>
                )}
            </div>
        </motion.div>
    );
};

export default memo(ChatMessage);
