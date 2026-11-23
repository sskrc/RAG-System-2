import { createContext } from 'react';
import type React from 'react';
import type { ChatSessionSummary } from './chatSessionsApi';
import type { Message } from './chatTypes';

/**
 * What an app's work area beside the conversation gets of it (the app's
 * canvas of the conversation's designs, chat-design-memory-schedule-2026-11-23.md
 * I2): the conversation on show, its messages as the thread draws them, a
 * way to say something in it as the user, and a way to close it.
 */
export interface ChatWorkspaceProps {
    sessionId: string | null;
    session: ChatSessionSummary | null;
    messages: Message[];
    /** An answer is being written. */
    loading: boolean;
    /** Send `text` as the user's next message; a turn already running refuses it (and says so). */
    send: (text: string) => void;
    /** A short notice under the composer. */
    notify: (text: string) => void;
    /** The server answered with a change of the conversation (its design system). */
    onSessionChanged: (session: ChatSessionSummary) => void;
    /** A narrow screen: the area sits above the conversation. */
    compact: boolean;
    /** Read the conversation again from the server (after the area added to it). */
    reload: () => Promise<void> | void;
    /** A page of the thread the user asked to see on the canvas (its line's button), newest ask last. */
    focus: { id: string; at: number } | null;
    /** Close the area: the conversation takes the page again. */
    onClose: () => void;
}

/**
 * Set where the app's work area shows the thread's pages (the canvas): a line
 * of the thread then says where its page went and opens it there, instead of
 * a card that runs it in the thread.
 */
export const OpenOnCanvasContext = createContext<((id: string) => void) | null>(null);

/** The area: a component, or one loaded when it is first shown (`React.lazy`). */
export type ChatWorkspace = React.ComponentType<ChatWorkspaceProps> | React.LazyExoticComponent<React.ComponentType<ChatWorkspaceProps>>;
