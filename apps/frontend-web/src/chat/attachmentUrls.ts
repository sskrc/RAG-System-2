import { createContext, useContext, useMemo } from 'react';
import { useChatTransport, type ChatTransport } from './chatTransport';

/**
 * The conversation on show. A file is read through its conversation, so every
 * URL of one is made with this (`useAttachmentUrls`); none is made without.
 */
export const ChatSessionIdContext = createContext<string | null>(null);

/** Where one file of the conversation on show is read from. */
export type AttachmentUrl = (attachmentId: string) => string;

/** The URLs of the files of one conversation: the transport's, with the conversation filled in. */
export interface AttachmentUrls {
    attachmentUrl: (attachmentId: string) => string;
    attachmentPreviewUrl: ((attachmentId: string) => string) | undefined;
}

/**
 * `transport`'s URLs for the conversation `sessionId`; a conversation not made
 * yet (`null`) has no files, and the URL says so (the server answers not found).
 */
export const attachmentUrlsOf = (transport: Pick<ChatTransport, 'attachmentUrl' | 'attachmentPreviewUrl'>, sessionId: string | null): AttachmentUrls => {
    const session = sessionId ?? '';
    const preview = transport.attachmentPreviewUrl?.bind(transport);
    return {
        attachmentUrl: (attachmentId) => transport.attachmentUrl(attachmentId, session),
        attachmentPreviewUrl: preview ? (attachmentId) => preview(attachmentId, session) : undefined,
    };
};

/** The file URLs of the conversation on show. */
export const useAttachmentUrls = (): AttachmentUrls => {
    const transport = useChatTransport();
    const sessionId = useContext(ChatSessionIdContext);
    return useMemo(() => attachmentUrlsOf(transport, sessionId), [transport, sessionId]);
};
