/**
 * Whether a key was pressed inside one of the chat's dialogs or menus: the
 * chat holds Escape there itself (an `onKeyDown` of the dialog), and says so in
 * the document with `data-chat-keys` (and `data-ai-chat-layer` for the layer on
 * <body> that its dialogs are drawn in).
 *
 * The chat cannot interrupt a `window` capture listener, which the browser
 * calls first, so this is the app's half of the promise the chat's README
 * makes of its host: a key the app takes at capture (Escape closes the
 * preview, Ctrl+L opens the chat) stands aside when the event's target is
 * inside the chat's own (ai-chat-v0-2-0-adoption-2026-11-15.md). A handler
 * that returns `false` leaves the key to whoever is next, and to the chat.
 */
export const CHAT_KEYS_SELECTOR = '[data-ai-chat-layer], [data-chat-keys]';

export const isChatKey = (event: Pick<KeyboardEvent, 'target'>): boolean =>
    event.target instanceof Element && event.target.closest(CHAT_KEYS_SELECTOR) !== null;
