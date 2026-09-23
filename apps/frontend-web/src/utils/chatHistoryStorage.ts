/**
 * Cleanup for the chat history this browser used to hold.
 *
 * Until 2026-09-23 the whole conversation lived in one IndexedDB entry keyed
 * `'default'`: a single conversation per browser, invisible anywhere else.
 * The server owns conversations now
 * (ai-chat-session-storage-2026-09-23.md), so nothing reads this database —
 * it is only deleted, once, so the megabytes of data URLs it holds do not
 * sit in people's profiles for ever.
 */

const DB_NAME = 'rag-ai-chat';
const CLEARED_FLAG = 'aiChat.legacyHistoryCleared';

/** Drop the old database. Safe to call on every mount; it acts once. */
export const discardLegacyChatHistory = (): void => {
    if (typeof indexedDB === 'undefined') return;
    try {
        if (window.localStorage.getItem(CLEARED_FLAG) === '1') return;
    } catch {
        // Blocked storage: the delete below is idempotent anyway, and a
        // second request for an absent database is free.
    }
    try {
        indexedDB.deleteDatabase(DB_NAME);
        window.localStorage.setItem(CLEARED_FLAG, '1');
    } catch {
        // Private windows and locked databases: leaving it is harmless.
    }
};
