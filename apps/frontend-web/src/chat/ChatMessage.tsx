import React, { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { motion } from 'framer-motion';
import { useChatHost } from './chatHost';
import { useChatReadOnly } from './chatReadOnly';
import { Bot, ChevronLeft, ChevronRight, Copy, Crown, Loader2, Pencil, User } from 'lucide-react';
import ChatMarkdown from './ui/markdown/ChatMarkdown';
import { formatSize } from './ui/fileKind';
import { useChatPictures } from './chatImagePolicy';
import type { AppFile, ChatAttachment, Message, ToolTraceItem } from './chatTypes';
import {
    attachmentsToShow,
    messageHasTimelineActivity,
    presentedFilesToShow,
} from './chatMessages';
import { tokensPerSecond, waitingLabel } from './chatStreamEvents';
import type { JobRow } from './useJobRows';
import MessageAttachments from './MessageAttachments';
import PresentedFiles from './PresentedFiles';
import AnswerSources from './AnswerSources';
import ToolTraceView, { TodoList } from './ToolTraceView';
import type { QuestionAnswer } from './operationFollowUp';
import { StoredThinking } from './ThinkingPanel';
import MessageEditor from './MessageEditor';
import { controls } from './chatControls';
import styles from './ChatMessage.module.css';
import { chatHover } from './chatHover';
import type { ChatPlayback } from './chatHost';

type PendingOperation = NonNullable<ToolTraceItem['pending_operation']>;

interface ChatMessageProps {
    message: Message;
    /** Where the message sits in the thread: editing a message cuts the thread there. */
    index: number;
    isMobile: boolean;
    /**
     * The row that answered, named under the answer: given only where the
     * conversation is on a bundle (`answeringRowLabel`).
     */
    answeredBy?: string;
    jobRows: { rowFor: (jobId: string) => JobRow };
    onExecuteOperation: (operation: PendingOperation) => Promise<void>;
    onRejectOperation: (operation: PendingOperation) => void;
    onAnswerQuestion: (operation: PendingOperation, answers: QuestionAnswer[]) => void;
    onAllowKindAlways: (kind: string) => void;
    /** A file of the app's the answer pointed at, opened in the app's viewer (paging through `siblings`). */
    onOpenPreview: (file: AppFile, siblings: AppFile[]) => void;
    /** A file of the message (attached, or made by a call) opened: in the app's viewer, or a score in the chat's (paging through `siblings`). */
    onOpenAttachment: (attachment: ChatAttachment, siblings: ChatAttachment[], playback?: ChatPlayback) => void;
    onCopy: (message: Message) => void;
    /**
     * A message of the user's sent again with `text`, after it was edited in
     * its bubble (chat-message-edit-branch-2026-11-30.md). Opening the editor,
     * and cancelling it, change nothing.
     */
    onEdit: (index: number, message: Message, text: string) => void;
    /** Another version of a message the user edited, put back on the line (its server id). */
    onSwitchVersion?: (messageId: string) => void;
    /** A turn is being read: the versions are not paged through meanwhile. */
    answering?: boolean;
    /** A stored message's folded part, fetched when it is opened (its row key). */
    onLoadDetails: (rowKey: string, part: 'thinking' | 'trace') => Promise<void>;
    /** Deletes the words a camera frame left in a message (its row key); absent while a turn is being read. */
    onDeleteCameraWords?: (rowKey: string, attachmentId: string) => Promise<void>;
}

/**
 * What an answer that has drawn nothing yet is waiting on. Once the model has
 * its turn it is "Generating": not "Thinking", which is the model's thinking
 * (the panel above the answer, and the effort in the model menu).
 */
const StreamingStatus: React.FC<{ message: Message }> = ({ message }) => {
    const { t } = useTranslation();
    const label = message.statusStage === 'transcribing'
        ? `${t('chat.stageTranscribing')}${message.statusDetail ? ` — ${message.statusDetail}` : ''}`
        : waitingLabel(message, t, formatSize) ?? t('chat.generating');
    return <div className={styles.streamingStatus}>{label}</div>;
};

/**
 * One message of the thread: the avatar, then the message. The user's words
 * are a bubble with its copy and edit buttons under it; an answer (its
 * thinking, checklist, tool trace, text and files) is not in a bubble, and
 * takes the row's width beside its avatar.
 *
 * The thread keys each row by `message.rowKey`, so the panels opened in a
 * row stay with that message; only the message being answered changes while
 * a turn streams, and the other rows are not drawn again.
 */
const ChatMessage: React.FC<ChatMessageProps> = ({
    message,
    index,
    isMobile,
    answeredBy,
    jobRows,
    onExecuteOperation,
    onRejectOperation,
    onAnswerQuestion,
    onAllowKindAlways,
    onOpenPreview,
    onOpenAttachment,
    onCopy,
    onEdit,
    onSwitchVersion,
    answering = false,
    onLoadDetails,
    onDeleteCameraWords,
}) => {
    const { t } = useTranslation();
    const { user } = useChatHost();
    const readOnly = useChatReadOnly();
    const pictures = useChatPictures();
    const assistant = message.role === 'assistant';
    const attachments = attachmentsToShow(message);
    // How fast the answer was written, once it is: a turn that goes on
    // after a card adds to it (chat-generation-speed-2026-11-26.md).
    const rate = assistant && !message.isStreaming ? tokensPerSecond(message.generation) : undefined;
    // The user's message open for editing in its bubble: only this row knows.
    const [editing, setEditing] = useState(false);
    // Which of its versions this message is, when it was edited.
    const versions = message.versions ?? [];
    const versionAt = message.storedId ? versions.indexOf(message.storedId) : -1;
    return (
        <motion.div
            className={`${styles.messageRow} ${assistant ? styles.messageRowAssistant : styles.messageRowUser}`}
            data-row-key={message.rowKey}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
        >
            <div className={`${styles.messageAvatar} ${assistant ? styles.messageAvatarAssistant : styles.messageAvatarUser}`}>
                {assistant
                    ? (message.isStreaming ? <Loader2 size={16} className={controls.spin} /> : <Bot size={16} />)
                    : (user?.isAdmin ? <Crown size={isMobile ? 14 : 16} /> : <User size={isMobile ? 14 : 16} />)}
            </div>
            <div className={assistant ? styles.answerColumn : styles.bubbleColumn}>
                <div className={assistant ? styles.answer : styles.messageBubble}>
                    {/* The user's files come before their words; what an answer
                        carries that no tool line drew (a file a job filed on the
                        message) comes after the work, before the answer. */}
                    {attachments && !assistant && (
                        <MessageAttachments
                            items={attachments}
                            onOpenAttachment={onOpenAttachment}
                            onDeleteCameraWords={onDeleteCameraWords ? (id) => onDeleteCameraWords(message.rowKey ?? '', id) : undefined}
                        />
                    )}
                    {assistant && (
                        <StoredThinking message={message} onLoad={() => onLoadDetails(message.rowKey ?? '', 'thinking')} />
                    )}
                    {assistant && <TodoList message={message} />}
                    {assistant && message.toolTrace && message.toolTrace.length > 0 && (
                        <ToolTraceView
                            traces={message.toolTrace}
                            isMobile={isMobile}
                            jobRows={jobRows}
                            onExecuteOperation={onExecuteOperation}
                            onRejectOperation={onRejectOperation}
                            onAnswerQuestion={onAnswerQuestion}
                            onAllowKindAlways={onAllowKindAlways}
                            onOpenAttachment={onOpenAttachment}
                            onLoadWhole={message.storedId ? () => onLoadDetails(message.rowKey ?? '', 'trace') : undefined}
                            live={message.isStreaming}
                        />
                    )}
                    {attachments && assistant && <MessageAttachments items={attachments} onOpenAttachment={onOpenAttachment} />}
                    {editing ? (
                        <MessageEditor
                            initial={message.content || ''}
                            onCancel={() => setEditing(false)}
                            onSubmit={(text) => {
                                setEditing(false);
                                onEdit(index, message, text);
                            }}
                        />
                    ) : (
                        <ChatMarkdown content={message.content} normalizeMathDelimiters zoomableMedia allowImageSrc={pictures.mayLoad} rawHtml={assistant} />
                    )}
                    {assistant && <PresentedFiles items={presentedFilesToShow(message)} onOpenPreview={onOpenPreview} />}
                    {assistant && !message.isStreaming && <AnswerSources items={message.sources ?? []} onOpenPreview={onOpenPreview} />}
                    {assistant && message.isStreaming && (!messageHasTimelineActivity(message) || waitingLabel(message, t, formatSize) !== undefined) && <StreamingStatus message={message} />}
                </div>

                {assistant && (answeredBy || rate !== undefined) && (
                    <div className={styles.answerFooter}>
                        {answeredBy && (
                            <span className={controls.ellipsis} title={t('chat.answeredBy', { row: answeredBy })}>{t('chat.answeredBy', { row: answeredBy })}</span>
                        )}
                        {rate !== undefined && message.generation && (
                            <span
                                className={styles.generationSpeed}
                                title={t('chat.generationSpeedDetail', { tokens: message.generation.tokens, seconds: (message.generation.ms / 1000).toFixed(1) })}
                            >
                                {t('chat.generationSpeed', { rate: rate >= 100 ? Math.round(rate).toString() : rate.toFixed(1) })}
                            </span>
                        )}
                    </div>
                )}

                {!assistant && !editing && (
                    <div className={styles.userMessageActions}>
                        <button
                            type="button"
                            onClick={() => onCopy(message)}
                            aria-label={t('chat.copyMessage')}
                            title={t('chat.copyMessage')}
                            className={`${styles.messageAction} ${chatHover.messageAction}`}
                        >
                            <Copy size={14} />
                        </button>
                        {versions.length > 1 && versionAt >= 0 && (
                            <span className={styles.versions} role="group" aria-label={t('chat.versions.label')}>
                                <button
                                    type="button"
                                    onClick={() => onSwitchVersion?.(versions[versionAt - 1])}
                                    disabled={readOnly || answering || !onSwitchVersion || versionAt === 0}
                                    aria-label={t('chat.versions.previous')}
                                    title={t('chat.versions.previous')}
                                    className={`${styles.messageAction} ${chatHover.messageAction}`}
                                >
                                    <ChevronLeft size={14} />
                                </button>
                                <span className={styles.versionPosition}>{t('chat.versions.position', { at: versionAt + 1, of: versions.length })}</span>
                                <button
                                    type="button"
                                    onClick={() => onSwitchVersion?.(versions[versionAt + 1])}
                                    disabled={readOnly || answering || !onSwitchVersion || versionAt === versions.length - 1}
                                    aria-label={t('chat.versions.next')}
                                    title={t('chat.versions.next')}
                                    className={`${styles.messageAction} ${chatHover.messageAction}`}
                                >
                                    <ChevronRight size={14} />
                                </button>
                            </span>
                        )}
                        {!readOnly && (
                            <button
                                type="button"
                                // A message just sent can be edited once the server has numbered it.
                                disabled={!message.storedId}
                                onClick={() => setEditing(true)}
                                aria-label={t('chat.editMessage')}
                                title={t('chat.editMessage')}
                                className={`${styles.messageAction} ${chatHover.messageAction}`}
                            >
                                <Pencil size={14} />
                            </button>
                        )}
                    </div>
                )}
            </div>
        </motion.div>
    );
};

export default memo(ChatMessage);
