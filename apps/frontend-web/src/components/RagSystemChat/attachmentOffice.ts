import { apiUrl, routes } from '../../lib/api';

/**
 * Where Collabora's WOPI for a file of the conversation is asked, from the
 * URL the chat reads it at (chat-attachment-office-2026-11-30.md): the
 * owner's (`aiChatAttachment`) or the link's (`shareChatAttachment`). The
 * bytes of one just sent (a data URL) are no file of the server's yet.
 */
export const officeUrlOf = (url: string): string | undefined => {
    const path = url.split(/[?#]/, 1)[0];
    const part = (value: string) => decodeURIComponent(value);
    const own = /\/ai\/chat\/sessions\/([^/]+)\/attachments\/([^/]+)$/.exec(path);
    if (own) return apiUrl(routes.aiChatAttachmentOffice, { session_id: part(own[1]), attachment_id: part(own[2]) });
    const shared = /\/shares\/([^/]+)\/chat\/attachments\/([^/]+)$/.exec(path);
    if (shared) return apiUrl(routes.shareChatAttachmentOffice, { token: part(shared[1]), attachment_id: part(shared[2]) });
    return undefined;
};
