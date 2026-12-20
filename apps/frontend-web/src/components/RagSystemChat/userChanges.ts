import { readUserNews, watchUserNews, type UserNewsItem } from '../../lib/userNews';
import type { ChatChange, ChatChangeKind, ChatChangeListener, ChatSettingsListener } from '../../chat/chatTransport';

/**
 * The chat's part of the user's news (`lib/userNews.ts`, chat-live-sync-2026-12-15.md): the changes of their
 * conversations, as the chat's `ChatTransport.watchChanges` hands them on.
 */

const CHANGES: ReadonlySet<string> = new Set<ChatChangeKind>(['created', 'updated', 'deleted', 'messages', 'turn_started', 'turn_ended']);

const chatChangeOf = (item: UserNewsItem): ChatChange | null => (
    item.type === 'chat' && CHANGES.has(item.change) ? { sessionId: item.session_id, change: item.change as ChatChangeKind } : null
);

/** An item of the stream, as the chat reads it; null for one it does not know (or another part's). */
export const readUserChange = (data: string): ChatChange | 'resync' | null => {
    const read = readUserNews(data);
    if (read === null || read === 'resync') return read;
    return chatChangeOf(read);
};

/** Listen to the changes of what the chat keeps for the user beside their conversations; the answer stops. */
export const watchUserChatSettings = (listener: ChatSettingsListener): (() => void) => watchUserNews({
    onItem: (item) => {
        if (item.type === 'chat_settings') listener.onChange(item.change);
    },
    onResync: () => listener.onResync(),
});

/** Listen to the changes of the user's conversations; the answer stops. */
export const watchUserChanges = (listener: ChatChangeListener): (() => void) => watchUserNews({
    onItem: (item) => {
        const change = chatChangeOf(item);
        if (change) listener.onChange(change);
    },
    onResync: () => listener.onResync(),
});
