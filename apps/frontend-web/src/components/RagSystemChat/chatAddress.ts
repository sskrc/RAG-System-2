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

/**
 * The page of every conversation's files (chat-files-view-2026-12-15.md): the
 * chat's address with `?view=files`, and the page's own choices beside it
 * (`from`, `chat`, `as`). The chat stays under it, as it was.
 */
const FILES_QUERY = ['view', 'from', 'chat', 'as'];

export const isChatFilesView = (url: URL) => url.searchParams.get('view') === 'files';

/** Where the files' page opens from `url`: the chat's address as it is, or the chat's page from another. */
export const chatFilesAddress = (url: URL): string => {
    const onChat = url.pathname.split('/')[1]?.toLowerCase() === 'chat';
    return `${onChat ? url.pathname : tabPath('chat')}?view=files`;
};

/** The chat's address with the files' page closed. */
export const withoutChatFiles = (url: URL): string => {
    const next = new URL(url.href);
    for (const key of FILES_QUERY) next.searchParams.delete(key);
    return `${next.pathname}${next.search}`;
};
