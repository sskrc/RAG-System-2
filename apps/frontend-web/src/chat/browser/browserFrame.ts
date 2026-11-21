import { createContext, useContext, useRef, useState } from 'react';
import { browserPageUrl } from './browserProtocol';

/**
 * The chat's browser page as a frame inside the chat, not a tab of its own
 * (browser-in-chat-2026-11-21.md). The page is isolated as a frame by its
 * Document-Isolation-Policy (Chrome 137+ on the desktop); where a frame cannot be,
 * the page says so, the frame is taken away, and a tab (a popup on the user's click,
 * isolated by COOP/COEP) stands in for the rest of this mount. There is never a frame
 * and a tab at once: both would answer the same channel, and a click would run twice.
 */
export interface BrowserFrame {
    /** The conversation whose page is open in the chat, or null. */
    sessionId: string | null;
    /** For a call of a browser tool: puts the page in the chat (a frame needs no click). False where a frame cannot run it. */
    open: (sessionId: string) => boolean;
    /** The frame came up without isolation: it is taken away, and tabs stand in from now on. True when there was one to take. */
    dropUnisolated: (sessionId: string) => boolean;
    /** The panel's close: the page ends, its engine with it. */
    close: () => void;
    /** The tool card's button, on the user's own click: the frame, or a tab where a frame cannot run the page. */
    openByUser: (sessionId: string) => void;
    /** A frame was found not to run the page here: the button opens a tab from now on (its hint says so). */
    tabsOnly: boolean;
}

export const useBrowserFrame = (): BrowserFrame => {
    const [sessionId, setSessionId] = useState<string | null>(null);
    // Read by calls that run outside a render (the relay awaits), so kept beside the state.
    const openRef = useRef<string | null>(null);
    const framesFail = useRef(false);
    const [tabsOnly, setTabsOnly] = useState(false);
    const show = (id: string | null) => {
        openRef.current = id;
        setSessionId(id);
    };
    const open = (id: string) => {
        if (framesFail.current) return false;
        if (openRef.current !== id) show(id);
        return true;
    };
    return {
        sessionId,
        open,
        dropUnisolated: (id) => {
            if (openRef.current !== id) return false;
            framesFail.current = true;
            setTabsOnly(true);
            show(null);
            return true;
        },
        close: () => show(null),
        openByUser: (id) => {
            if (!open(id)) window.open(browserPageUrl(id), `chat-browser-${id}`);
        },
        tabsOnly,
    };
};

/** The mount's frame, for the tool card's button (null outside a chat: the button opens a tab). */
export const BrowserFrameContext = createContext<BrowserFrame | null>(null);

export const useBrowserFrameContext = () => useContext(BrowserFrameContext);
