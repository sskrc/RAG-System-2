import { tabPath, type TabId } from '../../router';

/**
 * A conversation's address in the app: `/chat/<id>` (chat-share-link-2026-11-22.md).
 * Opening it opens the conversation for its owner; anyone else is told it is
 * not found, and gets the chat as it opens without.
 */
export const chatSessionPath = (id: string, tab: ChatTab = 'chat') => `${tabPath(tab)}/${encodeURIComponent(id)}`;

/** The pages a conversation opens on: the chat's, and the design page's (`/design/<id>`, design-workspace-2026-11-23.md D4). */
export type ChatTab = Extract<TabId, 'chat' | 'design'>;

/** The conversation a path names (`/chat/<id>`, or `/design/<id>` for `tab`), or null. */
export const chatSessionFromPath = (pathname: string, tab: ChatTab = 'chat'): string | null => {
    const [, page, id] = pathname.split('/');
    if (page?.toLowerCase() !== tab || !id) return null;
    try {
        return decodeURIComponent(id) || null;
    } catch {
        return null;
    }
};
