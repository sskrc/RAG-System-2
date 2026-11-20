import {
    MERMAID_FRAME_ERROR,
    MERMAID_FRAME_PATH,
    MERMAID_FRAME_READY,
    MERMAID_FRAME_RENDER,
    MERMAID_FRAME_RESULT,
    parseFrameReply,
    type MermaidRenderRequest,
    type MermaidThemeVariables,
} from './mermaidFrame/protocol';

/**
 * The chat's side of the Mermaid frame: a page of the host's, at
 * `MERMAID_FRAME_PATH` (protocol.ts), that the chat loads into a sandboxed
 * frame. A host that has none gets the error of the diagram, and the rest of
 * the chat works as it does without.
 *
 * A chart is laid out by mermaid in a hidden, sandboxed frame and only the
 * SVG text comes back, so what the chart names (`A@{ img: "https://..." }`)
 * is never asked for by the page's own window (protocol.ts). One frame
 * serves every chart, one at a time; a frame
 * that does not answer in time is thrown away and the next chart gets a new
 * one.
 *
 * The frame and the listener for its answers are the page's, not an
 * `<ai-chat>`'s, so they must not outlive the last chat that draws a chart:
 * a part that draws charts holds the frame (`holdMermaidFrame`) while it is
 * mounted, and the frame and the listener are taken off the page when the
 * last holder lets go.
 */

/** The dev server bundles mermaid on its first request, which takes a while. */
const READY_TIMEOUT_MS = 60_000;
/** One chart. A huge one is slow, a hung frame is not worth waiting for. */
const RENDER_TIMEOUT_MS = 30_000;

interface Pending {
    resolve: (svg: string) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
}

interface FrameState {
    element: HTMLIFrameElement;
    /** Settles when the frame says it is ready. */
    ready: Promise<void>;
    markReady: () => void;
    failReady: (error: Error) => void;
    readyTimer: ReturnType<typeof setTimeout>;
}

const RESET_MESSAGE = 'The diagram renderer was reset';

let current: FrameState | null = null;
const pending = new Map<number, Pending>();
let nextId = 1;
let listening = false;
let holders = 0;
/** Counts the resets: a chart asked for before one is not drawn after it (it was waiting behind another, and its asker is gone). */
let epoch = 0;

const onMessage = (event: MessageEvent) => {
    const state = current;
    // Only the frame this module made, and only what it is meant to say.
    if (!state || event.source !== state.element.contentWindow) return;
    const reply = parseFrameReply(event.data);
    if (!reply) return;
    if (reply.type === MERMAID_FRAME_READY) {
        state.markReady();
        return;
    }
    const entry = pending.get(reply.id);
    if (!entry) return;
    pending.delete(reply.id);
    clearTimeout(entry.timer);
    if (reply.type === MERMAID_FRAME_RESULT) entry.resolve(reply.svg);
    else if (reply.type === MERMAID_FRAME_ERROR) entry.reject(new Error(reply.message));
};

const discardFrame = (reason: Error) => {
    const state = current;
    current = null;
    if (state) {
        clearTimeout(state.readyTimer);
        state.failReady(reason);
        state.element.remove();
    }
    for (const entry of pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(reason);
    }
    pending.clear();
};

const createFrame = (): FrameState => {
    const element = document.createElement('iframe');
    // No allow-same-origin: the frame is an opaque origin, and what it runs
    // (mermaid, on a chart the reader did not write) cannot reach the app.
    element.setAttribute('sandbox', 'allow-scripts');
    element.setAttribute('aria-hidden', 'true');
    element.tabIndex = -1;
    element.title = 'Mermaid';
    // Hidden but laid out: mermaid measures text in it, and a display:none
    // frame measures nothing.
    Object.assign(element.style, {
        position: 'fixed',
        left: '-10000px',
        top: '0',
        width: '1024px',
        height: '768px',
        border: '0',
        visibility: 'hidden',
        pointerEvents: 'none',
    });
    element.src = MERMAID_FRAME_PATH;

    const settle: { markReady: () => void; failReady: (error: Error) => void } = { markReady: () => {}, failReady: () => {} };
    const ready = new Promise<void>((resolve, reject) => {
        settle.markReady = resolve;
        settle.failReady = reject;
    });
    // A discarded frame's `ready` is rejected with nobody waiting on it.
    ready.catch(() => {});
    const readyTimer = setTimeout(() => {
        if (current?.element === element) discardFrame(new Error('The diagram renderer did not start'));
    }, READY_TIMEOUT_MS);

    document.body.appendChild(element);
    return { element, ready, markReady: settle.markReady, failReady: settle.failReady, readyTimer };
};

const renderOne = async (chart: string, themeVariables: MermaidThemeVariables, askedAt: number): Promise<string> => {
    if (askedAt !== epoch) throw new Error(RESET_MESSAGE);
    if (!listening) {
        window.addEventListener('message', onMessage);
        listening = true;
    }
    if (!current) current = createFrame();
    const state = current;
    await state.ready;
    return new Promise<string>((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => {
            if (pending.has(id)) discardFrame(new Error('The diagram renderer did not respond'));
        }, RENDER_TIMEOUT_MS);
        pending.set(id, { resolve, reject, timer });
        const request: MermaidRenderRequest = { type: MERMAID_FRAME_RENDER, id, chart, themeVariables };
        // The frame is an opaque origin, so '*' is the only target that
        // reaches it; it is the frame this module made, and the chart is
        // what the reader is about to see anyway.
        state.element.contentWindow?.postMessage(request, '*');
    });
};

/** The chart being drawn: the next one is posted only after it has settled. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * The finished SVG of `chart`, drawn with `themeVariables`. Untrusted text:
 * it is the frame's answer about a chart the reader did not write, so the
 * caller applies its image policy to it (withoutDisallowedSvgResources).
 *
 * One chart at a time, and the 30 seconds of RENDER_TIMEOUT_MS count from the
 * moment the frame is given that chart. The frame draws in turn anyway, so a
 * heavy chart would otherwise use up the time of every chart posted behind it,
 * and the timeout that throws the frame away would reject all of them.
 */
export const renderMermaid = (chart: string, themeVariables: MermaidThemeVariables): Promise<string> => {
    const askedAt = epoch;
    const run = queue.then(() => renderOne(chart, themeVariables, askedAt));
    queue = run.catch(() => {});
    return run;
};

/**
 * A part that draws charts holds the frame while it is mounted; the returned function lets go. When the last
 * holder lets go the frame is removed from `<body>`, what waits on it is rejected, and the `message` listener is
 * taken off the window: a chat taken off the page leaves neither behind. (A render with no holder, as a test
 * makes it, is as it was: the frame stays until `resetMermaidFrame`.)
 */
export const holdMermaidFrame = (): (() => void) => {
    holders += 1;
    let held = true;
    return () => {
        if (!held) return;
        held = false;
        holders -= 1;
        if (holders === 0) resetMermaidFrame();
    };
};

/** For tests: drop the frame and everything waiting on it. */
export const resetMermaidFrame = () => {
    epoch += 1;
    discardFrame(new Error(RESET_MESSAGE));
    if (listening) {
        window.removeEventListener('message', onMessage);
        listening = false;
    }
};
