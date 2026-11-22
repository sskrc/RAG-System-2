import { apiClient, apiFetch, apiUrl, routes } from '../../lib/api';
import type { MessageDetails } from '../../chat/types/chatApi.generated';
import type { ChatSessionDetail } from '../../chat/chatSessionsApi';
import type { ChatTransport } from '../../chat/chatTransport';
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
        attachmentUrl,
        attachmentPreviewUrl: (attachmentId) => `${attachmentUrl(attachmentId)}?preview=1`,
        fileUrl: (id) => apiUrl(routes.file, { uuid: id }, { share: token }),
        readUrl: (url, signal) => told(async () => {
            const response = await apiFetch(url, { signal });
            return response.arrayBuffer();
        }),
    });
};
