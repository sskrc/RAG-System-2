import { apiClient, apiFetch, apiUrl, routes } from '../../lib/api';
import type { MessageDetails } from '../../chat/types/chatApi.generated';
import type { ChatSessionDetail } from '../../chat/chatSessionsApi';
import type { ChatChangeListener, ChatTransport } from '../../chat/chatTransport';
import { releaseWhileHidden } from '../../lib/releaseWhileHidden';
import { reconnectDelayMs } from '../../hooks/useReconnectingEventSource';
import { readUserChange } from './userChanges';
import { unsupportedTransport } from '../../chat/unsupportedTransport';
import { chatTransportError } from './ragChatTransport';

/** `call`, with its failure told the way the chat reads it. */
const told = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
        return await call();
    } catch (error) {
        throw chatTransportError(error);
    }
};

/**
 * The conversation a share link opens, as the chat's server
 * (chat-share-link-2026-11-22.md): its routes under the share's root,
 * `/api/v1/public/shares/:token/chat`. It reads the one conversation the
 * link names, whatever id the chat asks for (`ChatReadOnlyView` asks for
 * none); everything else is refused (`unsupportedTransport`). The app's files
 * the conversation showed are read through the same share
 * (`ShareContext`, the viewers' own share mode).
 */
const RETRY_MS = 1500;
const MAX_RETRY_MS = 30_000;

/**
 * The changes of the shared conversation, for its visitor (`…/chat/events`, code-leftovers-2026-12-20.md L11): the
 * owner's news of this conversation, as the owner's screens read theirs. A dropped connection comes back after a
 * wait that doubles, and the visitor's page reads again what it missed (`onResync`).
 */
const watchSharedChat = (token: string) => (listener: ChatChangeListener): (() => void) => {
    let source: EventSource | null = null;
    let timer: number | null = null;
    let failures = 0;
    let dropped = false;
    let stopped = false;
    let released = false;
    const connect = () => {
        timer = null;
        if (stopped || released) return;
        const opened = new EventSource(apiUrl(routes.shareChatEvents, { token }), { withCredentials: true });
        source = opened;
        opened.onopen = () => {
            failures = 0;
            if (!dropped) return;
            dropped = false;
            listener.onResync();
        };
        opened.onmessage = (event: MessageEvent<string>) => {
            const read = readUserChange(event.data);
            if (read === 'resync') listener.onResync();
            else if (read) listener.onChange(read);
        };
        opened.onerror = () => {
            opened.close();
            if (source !== opened || stopped) return;
            source = null;
            failures += 1;
            dropped = true;
            timer = window.setTimeout(connect, reconnectDelayMs(failures, RETRY_MS, MAX_RETRY_MS));
        };
    };
    // A page out of sight or put away for the back button holds no connection, as the owner's (`userNews.ts`).
    const stopReleasing = releaseWhileHidden(() => {
        released = true;
        dropped = true;
        if (timer !== null) window.clearTimeout(timer);
        timer = null;
        source?.close();
        source = null;
    }, () => {
        released = false;
        failures = 0;
        connect();
    });
    connect();
    return () => {
        stopped = true;
        stopReleasing();
        if (timer !== null) window.clearTimeout(timer);
        source?.close();
        source = null;
    };
};

export const sharedChatTransport = (token: string): ChatTransport => {
    const attachmentUrl = (attachmentId: string) => apiUrl(routes.shareChatAttachment, { token, attachment_id: attachmentId });
    return unsupportedTransport({
        fetchSession: (_id, before) => told(async (): Promise<ChatSessionDetail> => {
            const response = await apiClient.get(apiUrl(routes.shareChat, { token }, before ? { query: { before } } : undefined));
            return response.data;
        }),
        fetchMessageDetails: (_sessionId, messageId, part) => told(async (): Promise<MessageDetails> => {
            const response = await apiClient.get(apiUrl(
                routes.shareChatMessageDetails,
                { token, message_id: messageId },
                { query: { part } },
            ));
            return response.data;
        }),
        watchChanges: watchSharedChat(token),
        attachmentUrl,
        attachmentPreviewUrl: (attachmentId) => `${attachmentUrl(attachmentId)}?preview=1`,
        fileUrl: (id) => apiUrl(routes.file, { uuid: id }, { share: token }),
        readUrl: (url, signal) => told(async () => {
            const response = await apiFetch(url, { signal });
            return response.arrayBuffer();
        }),
    });
};
