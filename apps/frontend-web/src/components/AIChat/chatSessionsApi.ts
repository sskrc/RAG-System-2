/**
 * The conversation store, as the chat sees it.
 *
 * Until 2026-09-23 a conversation was one IndexedDB entry in this browser and
 * the client decided what survived a reload. The server owns it now
 * (ai-chat-session-storage-2026-09-23.md): these are the shapes it returns
 * and the calls that reach them.
 */

import { apiClient, apiFetch, errorStatus, isApiError, apiUrl, routes } from '../../lib/api';
import type { MessageDetails, MessageView, SessionDetailResponse } from '../../types/api.generated';
import { readChatEvents } from './chatStream';
import { mergePresentedFiles, presentedFilesFromUploaded } from './chatMessages';
import type { VoiceTranscript } from '../../types/api.generated';
import type { ChatAttachment, Message, PresentedFileItem, SourceItem, TodoItem, ToolTraceItem } from './chatTypes';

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
}

/**
 * A message as a conversation opens (api.generated.ts): the thinking is its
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
}

export const listChatSessions = async (limit = 100): Promise<ChatSessionSummary[]> => {
    const response = await apiClient.get(apiUrl(routes.aiChatSessions, { query: { limit } }));
    const sessions = response.data?.sessions;
    return Array.isArray(sessions) ? sessions : [];
};

export const createChatSession = async (modelId?: string | null): Promise<ChatSessionSummary> => {
    const response = await apiClient.post(apiUrl(routes.aiChatSessions), {
        model_id: modelId || null,
    });
    return response.data;
};

/** The conversation and its newest page of messages, or the page before the message `before`. */
export const fetchChatSession = async (id: string, before?: string): Promise<ChatSessionDetail> => {
    const response = await apiClient.get(apiUrl(routes.aiChatSession, { session_id: id }, before ? { query: { before } } : undefined));
    return response.data;
};

/** What a stored message's folded parts hold: the kept thinking, or the trace uncut. */
export const fetchMessageDetails = async (
    sessionId: string,
    messageId: string,
    part: 'thinking' | 'trace',
): Promise<MessageDetails> => {
    const response = await apiClient.get(apiUrl(
        routes.aiChatMessageDetails,
        { session_id: sessionId, message_id: messageId },
        { query: { part } },
    ));
    return response.data;
};

export const patchChatSession = async (
    id: string,
    patch: ChatSessionPatch,
): Promise<ChatSessionSummary> => {
    const response = await apiClient.patch(apiUrl(routes.aiChatSession, { session_id: id }), patch);
    return response.data;
};

export const deleteChatSession = async (id: string): Promise<void> => {
    await apiClient.delete(apiUrl(routes.aiChatSession, { session_id: id }));
};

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

export const searchChatSessions = async (
    q: string,
    signal?: AbortSignal,
): Promise<ChatSearchHit[]> => {
    const response = await apiClient.get(apiUrl(routes.aiChatSearch, { query: { q } }), { signal });
    const hits = response.data?.hits;
    return Array.isArray(hits) ? hits : [];
};

/** Drop `fromSeq` and everything after it: editing or retrying a message. */
export const truncateChatSession = async (id: string, fromSeq: number): Promise<void> => {
    await apiClient.post(apiUrl(routes.aiChatSessionTruncate, { session_id: id }), { from_seq: fromSeq });
};

/**
 * Stop the caller's running turn in a conversation (PA-194). The server keeps
 * what had streamed as the answer, marked stopped. True when a turn was
 * stopped; false when none of the caller's was running (it had ended, or
 * the request failed).
 *
 * The request goes out before this returns its promise, so a caller that
 * aborts its own reading right after has still told the server first.
 */
export const stopChatTurn = async (sessionId: string): Promise<boolean> => {
    try {
        await apiFetch(apiUrl(routes.aiChatStop), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ session_id: sessionId }),
        });
        return true;
    } catch (error) {
        if (errorStatus(error) !== 404) console.warn('Failed to stop the turn:', error);
        return false;
    }
};

/**
 * Resolves once the conversation has no turn running: the turn's stream is
 * followed to its end (204 when there is none). Never rejects.
 */
export const waitForTurnToEnd = async (sessionId: string, signal?: AbortSignal): Promise<void> => {
    try {
        const response = await apiFetch(apiUrl(routes.aiChatSessionStream, { session_id: sessionId }), {
            headers: { Accept: 'text/event-stream' },
            signal,
        });
        if (response.status === 204) return;
        await readChatEvents(response.body, () => undefined);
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
    isApiError(error) && error.status === 409 && error.code === 'turn_in_progress';

/**
 * The server refused a message because it is running as many answers as it
 * may, in all or for this user (`chat_busy`, ai-router-2026-11-01.md A3).
 * Nothing was written: the message can be sent again in a moment.
 */
export const isChatBusy = (error: unknown): boolean =>
    isApiError(error) && error.status === 429 && error.code === 'chat_busy';

/**
 * The number (seq) the server gave the visible message `fromEnd` places
 * from the end (1 = the last), if it is a user message. For an edit made
 * before the turn's `session` event told the screen the number: that message
 * is on the newest page, while the screen may hold older pages too.
 */
export const fetchUserMessageSeq = async (sessionId: string, fromEnd: number): Promise<number | undefined> => {
    const detail = await fetchChatSession(sessionId);
    const thread = hydrateStoredMessages(detail.messages, '');
    const message = thread[thread.length - fromEnd];
    return message?.role === 'user' ? message.seq : undefined;
};

/**
 * One stored message as the thread renders it.
 *
 * Attachment bytes are not inlined any more: an image is an URL the browser
 * fetches when it paints, so opening a long conversation no longer drags
 * every data URL back into memory.
 */
export const hydrateStoredMessage = (message: StoredMessage, stoppedText: string): Message => {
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
        previewUrl: apiUrl(routes.aiChatAttachment, { attachment_id: attachment.id }),
    }));
    const interrupted = message.status === 'stopped' || message.status === 'error';
    const toolTrace = (message.tool_trace as unknown as ToolTraceItem[] | null) ?? undefined;
    const presentedFiles = (message.presented_files as unknown as PresentedFileItem[] | null) ?? undefined;
    // What a card run on a click saved: the screen that clicked put it with
    // the message's files, and the record keeps it on the card
    // (chat-ui-feedback-2026-10-29.md U3b).
    const savedByCards = (toolTrace ?? [])
        .filter((trace) => trace.operation_status === 'executed')
        .flatMap((trace) => presentedFilesFromUploaded(trace.uploaded));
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
        presentedFiles: savedByCards.length > 0 ? mergePresentedFiles(presentedFiles, savedByCards) : presentedFiles,
        sources: (message.sources as unknown as SourceItem[] | null) ?? undefined,
        toolTrace,
        todos: (message.todos as unknown as TodoItem[] | null) ?? undefined,
        // Nothing is streaming into a conversation we have just loaded: a row
        // still marked that way belongs to a turn this tab is not watching.
        isStreaming: false,
        seq: message.seq,
        rowKey: message.id,
        storedId: message.id,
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
): Message[] =>
    messages
        .filter((message) => message.role !== 'system')
        .map((message) => hydrateStoredMessage(message, stoppedText));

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
    attachmentId: string,
    mime: string,
): Promise<string | null> => {
    try {
        const response = await apiFetch(apiUrl(routes.aiChatAttachment, { attachment_id: attachmentId }));
        const bytes = await response.arrayBuffer();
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
export const fetchAttachmentText = async (attachmentId: string): Promise<string | null> => {
    try {
        const response = await apiFetch(apiUrl(routes.aiChatAttachment, { attachment_id: attachmentId }));
        return new TextDecoder().decode(await response.arrayBuffer());
    } catch {
        return null;
    }
};

/** What `POST /ai/chat/uploads` answers for one recording. */
export interface ChatMediaUpload {
    upload_id: string;
    name: string;
    mime: string;
    size: number;
    kind: 'audio' | 'video';
    duration: number | null;
    has_video: boolean | null;
}

/**
 * Stream a recording to the server ahead of the message that sends it
 * (chat-media-input-2026-09-25.md 3-A). A phone video does not fit the chat
 * request's 12 MB of base64, and the upload is what starts the transcription.
 */
export const uploadChatMedia = async (
    file: File,
    onProgress: (fraction: number) => void,
    signal?: AbortSignal,
): Promise<ChatMediaUpload> => {
    const form = new FormData();
    form.append('file', file, file.name);
    const response = await apiClient.post<ChatMediaUpload>(apiUrl(routes.aiChatUploads), form, {
        signal,
        // A multi-GB file is minutes of upload; the default timeout would
        // cut it off.
        timeout: 0,
        onUploadProgress: (event) => {
            if (event.total) onProgress(Math.min(1, event.loaded / event.total));
        },
    });
    return response.data;
};

/** The words of a voice recording: what the composer's microphone hears (chat-media-input-2026-10-24.md). */
export const transcribeVoice = async (
    recording: Blob,
    filename: string,
    signal?: AbortSignal,
): Promise<{ text: string; language: string }> => {
    const form = new FormData();
    form.append('audio', recording, filename);
    const response = await apiClient.post<VoiceTranscript>(apiUrl(routes.aiChatTranscribe), form, { signal, timeout: 120_000 });
    return response.data;
};

export interface ChatUploadStatus {
    transcript: 'none' | 'running' | 'ready' | 'failed';
    detail?: string;
    chunks?: number;
    chars?: number;
}

/** Where the transcription an upload started stands. */
export const fetchChatUploadStatus = async (id: string): Promise<ChatUploadStatus | null> => {
    try {
        const response = await apiClient.get<ChatUploadStatus>(apiUrl(routes.aiChatUpload, { upload_id: id }));
        return response.data;
    } catch {
        return null;
    }
};
