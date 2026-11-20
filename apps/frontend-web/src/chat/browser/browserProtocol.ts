// What the chat's tab and the browser page say to each other over
// BroadcastChannel('chat-browser:<conversation id>') (browser-b1a-2026-11-20.md).
// The page (public/browser-page.js) answers; browserBridge.ts asks.

export const BROWSER_OPS = ['ping', 'navigate', 'snapshot', 'click', 'type', 'scroll', 'screenshot', 'preview_html'] as const;
export type BrowserOp = (typeof BROWSER_OPS)[number];

/** What each op takes. `ref` is the number a `snapshot` gave an element. */
export interface BrowserArgs {
    ping: Record<string, never>;
    navigate: { url: string; timeoutMs?: number };
    snapshot: { maxChars?: number; maxElements?: number };
    click: { ref?: number; selector?: string };
    type: { text: string; ref?: number; selector?: string; submit?: boolean };
    scroll: { direction: 'up' | 'down' | 'top' | 'bottom'; amount?: number };
    screenshot: Record<string, never>;
    preview_html: { html: string; timeoutMs?: number };
}

/** Where the page is after a load or an action. `timedOut`: it had not finished loading. */
export interface BrowserPageState {
    state: string;
    url: string;
    title: string;
    timedOut: boolean;
}

export interface SnapshotElement {
    ref: number;
    tag: string;
    text: string;
    type?: string;
    href?: string;
    name?: string;
    placeholder?: string;
    value?: string;
}

/** What each op answers. */
export interface BrowserResults {
    ping: { state: 'starting' | 'ready' | 'failed'; reason: string | null; conversation: string };
    navigate: BrowserPageState;
    snapshot: {
        url: string;
        title: string;
        text: string;
        truncated: boolean;
        elements: SnapshotElement[];
        moreElements: number;
    };
    click: { ok: true; tag: string; text: string; page: BrowserPageState };
    type: { ok: true; submitted: boolean; value?: string; page?: BrowserPageState };
    scroll: { scrollY: number; moved: boolean; scrollHeight: number; viewportHeight: number };
    screenshot: { mime: 'image/png'; width: number; height: number; base64: string };
    preview_html: BrowserPageState;
}

export interface BrowserRequest<Op extends BrowserOp = BrowserOp> {
    kind: 'req';
    id: string;
    op: Op;
    arg: BrowserArgs[Op];
}

export type BrowserResponse =
    | { kind: 'res'; id: string; ok: true; result: unknown }
    | { kind: 'res'; id: string; ok: false; error: string; code?: string };

/** The page says how it is when it comes up, and to a `hello?`. */
export interface BrowserHello {
    kind: 'hello';
    state: 'starting' | 'ready' | 'failed';
    reason?: string | null;
}

export const browserChannelName = (conversationId: string): string => `chat-browser:${conversationId}`;

/** The page that runs the browser for a conversation: opened by the user's click (a popup needs one). */
export const browserPageUrl = (conversationId: string): string => `/browser.html?c=${encodeURIComponent(conversationId)}`;
