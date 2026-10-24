/**
 * The chat choices the browser keeps: the model row a new conversation
 * starts on, the permission mode ("ask" or "full access") and whether the
 * model thinks ("off"; none saved is on) and how deeply, among the depths the
 * admin offered (none saved is the row's own), and the voice the spoken
 * conversation reads with (none saved is the first of the page's language).
 *
 * Kept per user. They used to sit under one key for everyone who used this
 * browser, and a logout left them: on a family or shared computer the next
 * person's chat started in the previous one's full access, or on an outside
 * API row they had not picked (security-review-2026-10-07.md SC-70).
 */

export type ChatPreference = 'modelId' | 'permissionMode' | 'thinking' | 'thinkingLevel' | 'voice';

const key = (name: ChatPreference, uid: number) => `aiChat.${name}.${uid}`;

/** `uid`'s saved choice, or null (none saved, no user yet, blocked storage). */
export const readChatPreference = (name: ChatPreference, uid: number | null | undefined): string | null => {
    try {
        return uid == null ? null : window.localStorage.getItem(key(name, uid));
    } catch {
        return null;
    }
};

/** Save `uid`'s choice; null forgets it. Without a user nothing is kept. */
export const writeChatPreference = (name: ChatPreference, uid: number | null | undefined, value: string | null): void => {
    if (uid == null) return;
    try {
        if (value) window.localStorage.setItem(key(name, uid), value);
        else window.localStorage.removeItem(key(name, uid));
    } catch {
        // Private windows and blocked storage: the choice just does not persist.
    }
};
