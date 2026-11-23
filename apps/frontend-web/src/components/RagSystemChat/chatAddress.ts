import { tabPath } from '../../router';

/**
 * A conversation's address in the app: `/chat/<id>` (chat-share-link-2026-11-22.md).
 * Opening it opens the conversation for its owner; anyone else is told it is
 * not found, and gets the chat as it opens without.
 */
export const chatSessionPath = (id: string) => `${tabPath('chat')}/${encodeURIComponent(id)}`;

/** The conversation a path names (`/chat/<id>`), or null. */
export const chatSessionFromPath = (pathname: string): string | null => {
    const [, page, id] = pathname.split('/');
    if (page?.toLowerCase() !== 'chat' || !id) return null;
    try {
        return decodeURIComponent(id) || null;
    } catch {
        return null;
    }
};
