import { createContext, useContext } from 'react';

/**
 * The thread is read, not taken part in: a conversation shared by link
 * (chat-share-link-2026-11-22.md). Its owner's buttons (edit a message,
 * answer a card or a question) are not drawn; what the conversation said and
 * showed is.
 */
export const ChatReadOnlyContext = createContext(false);

export const useChatReadOnly = (): boolean => useContext(ChatReadOnlyContext);
