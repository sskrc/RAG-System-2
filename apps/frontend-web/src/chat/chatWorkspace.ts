import { createContext } from 'react';
import type React from 'react';
import type { ChatSessionSummary } from './chatSessionsApi';
import type { Message } from './chatTypes';

/**
 * What a page that puts its own work area beside the conversation gets of it
 * (the design page's canvas, design-workspace-2026-11-23.md D4): the
 * conversation on show, its messages as the thread draws them, and a way to
 * say something in it as the user.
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
}

/**
 * Set where a page's work area shows the thread's pages (the design page's
 * canvas): a line of the thread then says where its page went and opens it
 * there, instead of a card that runs it in the thread.
 */
export const OpenOnCanvasContext = createContext<((id: string) => void) | null>(null);

export type ChatWorkspace = React.ComponentType<ChatWorkspaceProps>;
