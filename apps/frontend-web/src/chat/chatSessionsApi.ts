/**
 * The conversation store, as the chat sees it.
 *
 * Until 2026-09-23 a conversation was one IndexedDB entry in this browser and
 * the client decided what survived a reload. The server owns it now
 * (ai-chat-session-storage-2026-09-23.md): these are the shapes it returns
 * and what the chat makes of them. The calls that reach them are the
 * `ChatTransport`'s (chatTransport.ts, ai-router-2026-11-01.md F3).
 */

import type { MessageView, SessionDetailResponse } from './types/chatApi.generated';
import { attachmentUrlsOf, type AttachmentUrl } from './attachmentUrls';
import { readChatEvents } from './chatStream';
import { appFilesOf, mergeAppFiles, sourceHitsOf } from './chatMessages';
import { chatErrorStatus, isChatTransportError, type ChatTransport } from './chatTransport';
import type { ChatAttachment, Message, TodoItem, ToolTraceItem } from './chatTypes';

export type StoredMessageRole = 'user' | 'assistant' | 'system';

export interface ChatSessionSummary {
    id: string;
    title: string;
    title_overridden: boolean;
    model_id: string | null;
    pinned: boolean;
    last_prompt_tokens: number | null;
    last_context_length: number | null;
    created_at: number;
    updated_at: number;
    message_count: number;
    preview: string | null;
    /** A schedule's run answered in it and the owner has not opened it since (chat-design-memory-schedule-2026-11-23.md S1). */
    unread: boolean;
    /** The places the conversation writes under without a click while the composer asks (Issue #28). */
    writable_places: string[];
}

/**
 * A message as a conversation opens (chatApi.generated.ts): the thinking is its
 * length and last line, and the trace's long strings are cut
 * (chat-history-light-2026-10-23.md). Only what the thread shows comes back.
 */
export type StoredMessage = MessageView;

/** The conversation and one page of its messages, oldest first. */
export type ChatSessionDetail = SessionDetailResponse;

export interface ChatSessionPatch {
    title?: string;
    /** `null` clears the row back to the default model. */
    model_id?: string | null;
    pinned?: boolean;
    /** The places the conversation writes under without a click (Issue #28); the server normalizes them. */
    writable_places?: string[];
}

/** One conversation that matched a search, with its best message. */
export interface ChatSearchHit {
    session_id: string;
    title: string;
    updated_at: number;
    message_id: string;
    seq: number;
    role: StoredMessageRole;
    /** The matched message around its first match, one line. */
    snippet: string;
}

/**
 * Stop the caller's running turn in a conversation (PA-194). The server keeps
 * what had streamed as the answer, marked stopped. True when a turn was
 * stopped; false when none of the caller's was running (it had ended, or
 * the request failed).
 *
 * The request goes out before this returns its promise, so a caller that
 * aborts its own reading right after has still told the server first.
 */
export const stopChatTurn = async (transport: ChatTransport, sessionId: string): Promise<boolean> => {
    try {
        await transport.stopTurn(sessionId);
        return true;
    } catch (error) {
        if (chatErrorStatus(error) !== 404) console.warn('Failed to stop the turn:', error);
        return false;
    }
};

/**
 * Resolves once the conversation has no turn running: the turn's stream is
 * followed to its end (`'idle'` when there is none). Never rejects.
 */
export const waitForTurnToEnd = async (transport: ChatTransport, sessionId: string, signal?: AbortSignal): Promise<void> => {
    try {
        const body = await transport.followTurn(sessionId, signal);
        if (body === 'idle') return;
        await readChatEvents(body, () => undefined);
    } catch {
        // Gone, cut off or given up on: the next request finds out.
    }
};

/**
 * The server refused a message because the conversation is still answering
 * the previous one (PA-194). Nothing was written: the message can be sent
 * again once that turn ends.
 */
export const isTurnInProgress = (error: unknown): boolean =>
    isChatTransportError(error) && error.status === 409 && error.code === 'turn_in_progress';

/**
 * The server refused a message because it is running as many answers as it
 * may, in all or for this user (`chat_busy`, ai-router-2026-11-01.md A3).
 * Nothing was written: the message can be sent again in a moment.
 */
export const isChatBusy = (error: unknown): boolean =>
    isChatTransportError(error) && error.status === 429 && error.code === 'chat_busy';

/**
 * The number (seq) the server gave the visible message `fromEnd` places
 * from the end (1 = the last), if it is a user message. For an edit made
 * before the turn's `session` event told the screen the number: that message
 * is on the newest page, while the screen may hold older pages too.
 */
export const fetchUserMessageSeq = async (transport: ChatTransport, sessionId: string, fromEnd: number): Promise<number | undefined> => {
    const detail = await transport.fetchSession(sessionId);
    const thread = hydrateStoredMessages(detail.messages, '', attachmentUrlsOf(transport, sessionId).attachmentUrl);
    const message = thread[thread.length - fromEnd];
    return message?.role === 'user' ? message.seq : undefined;
};

/** The most characters of a message the server stores (`MAX_CONTENT_CHARS`): a longer one is kept cut. */
const STORED_TEXT_CHARS = 64_000;

/**
 * Whether the conversation holds the message a screen sent without hearing
 * back (feature-gaps-2026-12-28.md): a message of the user's with its text,
 * after the last of the ones the screen knew (`known`, by id). An edit is
 * told by its versions instead: the message it replaced has often the same
 * words, and is known.
 */
export const holdsSentMessage = (
    detail: Pick<ChatSessionDetail, 'messages'>,
    sent: { text: string; known: ReadonlySet<string>; editOf?: string },
): boolean => {
    const { text, known, editOf } = sent;
    if (editOf) return detail.messages.some((message) => message.role === 'user' && message.id !== editOf && message.versions?.includes(editOf));
    const lastKnown = detail.messages.reduce((last, message, index) => (known.has(message.id) ? index : last), -1);
    const words = text.trim();
    return detail.messages.slice(lastKnown + 1).some((message) => {
        if (message.role !== 'user') return false;
        const stored = message.content.trim();
        return stored === words || (message.content.length >= STORED_TEXT_CHARS && text.startsWith(message.content));
    });
};

/**
 * One stored message as the thread renders it.
 *
 * Attachment bytes are not inlined any more: an image is an URL the browser
 * fetches when it paints, so opening a long conversation no longer drags
 * every data URL back into memory.
 */
export const hydrateStoredMessage = (message: StoredMessage, stoppedText: string, attachmentUrl: AttachmentUrl): Message => {
    const attachments: ChatAttachment[] = message.attachments.map((attachment) => ({
        id: attachment.id,
        kind: attachment.kind as ChatAttachment['kind'],
        name: attachment.name,
        mime: attachment.mime,
        size: attachment.size,
        truncated: attachment.truncated,
        content: attachment.preview ?? undefined,
        // The preview is the first 512 characters; `size` is the bytes the
        // server stored, so a shorter preview is not the whole text.
        partialContent: attachment.kind === 'text'
            && new TextEncoder().encode(attachment.preview ?? '').length < attachment.size
            ? true
            : undefined,
        previewUrl: attachmentUrl(attachment.id),
    }));
    const interrupted = message.status === 'stopped' || message.status === 'error';
    const toolTrace = (message.tool_trace as unknown as ToolTraceItem[] | null) ?? undefined;
    const presentedFiles = message.presented_files ? appFilesOf(message.presented_files) : undefined;
    // What a card run on a click saved: the screen that clicked put it with
    // the message's files, and the record keeps it on the card
    // (chat-ui-feedback-2026-10-29.md U3b).
    const savedByCards = (toolTrace ?? [])
        .filter((trace) => trace.operation_status === 'executed')
        .flatMap((trace) => appFilesOf(trace.uploaded));
    return {
        role: message.role === 'assistant' ? 'assistant' : 'user',
        // An interrupted turn that produced nothing visible says so, rather
        // than rendering as an empty bubble.
        content: message.content
            || (interrupted && !hasTimelineActivity(message) ? stoppedText : ''),
        // The text comes when the card is opened (fetchMessageDetails).
        thinkingChars: message.thinking_chars > 0 ? message.thinking_chars : undefined,
        thinkingTail: message.thinking_tail ?? undefined,
        attachments: attachments.length > 0 ? attachments : undefined,
        presentedFiles: savedByCards.length > 0 ? mergeAppFiles(presentedFiles, savedByCards) : presentedFiles,
        sources: message.sources ? sourceHitsOf(message.sources) : undefined,
        toolTrace,
        todos: (message.todos as unknown as TodoItem[] | null) ?? undefined,
        // Nothing is streaming into a conversation we have just loaded: a row
        // still marked that way belongs to a turn this tab is not watching.
        isStreaming: false,
        seq: message.seq,
        rowId: message.row_id ?? undefined,
        generation: message.generation,
        rowKey: message.id,
        storedId: message.id,
        versions: message.versions ?? undefined,
    };
};

const hasTimelineActivity = (message: StoredMessage) =>
    (message.tool_trace?.length ?? 0) > 0 || (message.todos?.length ?? 0) > 0;

/**
 * The items of a stored message's trace that the server cut, put back from
 * its whole trace. Only those: an approval card answered on this screen
 * keeps what the click made of it. A trace of another length (the message
 * grew since) is taken whole.
 */
export const restoreAbridgedTrace = (shown: ToolTraceItem[], whole: ToolTraceItem[]): ToolTraceItem[] => (
    shown.length === whole.length
        ? shown.map((item, index) => (item.abridged ? whole[index] : item))
        : whole
);

/**
 * Whether the conversation's last visible message is an answer still being
 * written. A continuation after an approval appends to a finished row, so
 * only a turn that opened its own bubble shows up here.
 */
export const hasRunningTurn = (detail: Pick<ChatSessionDetail, 'messages'>): boolean => {
    const last = detail.messages[detail.messages.length - 1];
    return last?.role === 'assistant' && last.status === 'streaming';
};

/** The thread of a conversation. The server sends only what it shows (no hidden or `system` rows). */
export const hydrateStoredMessages = (
    messages: StoredMessage[],
    stoppedText: string,
    attachmentUrl: AttachmentUrl,
): Message[] =>
    messages
        .filter((message) => message.role !== 'system')
        .map((message) => hydrateStoredMessage(message, stoppedText, attachmentUrl));

/**
 * An attachment's bytes, back as a data URL.
 *
 * Editing a message re-opens it in the composer, and the composer sends
 * attachments as base64. A conversation loaded from the server only carries
 * URLs, so the bytes have to come back over one of them. The MIME is the
 * row's, not the response's: the download endpoint deliberately serves
 * anything that is not an image as `application/octet-stream`.
 */
export const fetchAttachmentDataUrl = async (
    transport: ChatTransport,
    sessionId: string | null,
    attachmentId: string,
    mime: string,
): Promise<string | null> => {
    try {
        const bytes = await transport.readUrl(attachmentUrlsOf(transport, sessionId).attachmentUrl(attachmentId));
        const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
        return await new Promise<string | null>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(blob);
        });
    } catch {
        return null;
    }
};

/**
 * A text attachment's whole content, as the server stored it. `null` when it
 * cannot be read (gone, or the request failed).
 */
export const fetchAttachmentText = async (transport: ChatTransport, sessionId: string | null, attachmentId: string): Promise<string | null> => {
    try {
        return new TextDecoder().decode(await transport.readUrl(attachmentUrlsOf(transport, sessionId).attachmentUrl(attachmentId)));
    } catch {
        return null;
    }
};

/** What `uploadFile` answers for one file sent ahead; only a recording has a length. */
export interface ChatFileUpload {
    upload_id: string;
    name: string;
    mime: string;
    size: number;
    kind: 'audio' | 'video' | 'image' | 'document' | 'text' | 'file';
    duration: number | null;
    has_video: boolean | null;
}

export interface ChatUploadStatus {
    transcript: 'none' | 'running' | 'ready' | 'failed';
    detail?: string;
    chunks?: number;
    chars?: number;
}
