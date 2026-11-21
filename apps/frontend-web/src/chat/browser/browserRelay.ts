import { BrowserBridge, BrowserBridgeError } from './browserBridge';
import { BROWSER_OPS, type BrowserOp, type BrowserResults } from './browserProtocol';
import type { BrowserFrame } from './browserFrame';
import type { LoopEvent } from '../types/turn.generated';
import type { ChatTransport } from '../chatTransport';

/**
 * A call of a `browser_*` tool the turn put to this tab, on the turn's stream
 * (`browser_call`). It names the op and the page's arguments, and takes the page's own JSON back.
 */
export type BrowserCallEvent = Extract<LoopEvent, { type: 'browser_call' }>;

/** What this tab says the page answered (`browser_host.rs`'s `ScreenAnswer`). */
export interface BrowserCallAnswer {
    ok: boolean;
    result?: unknown;
    /** The page after the call, for the browser panel: a PNG (`screenshot`'s own shape). */
    shot?: BrowserResults['screenshot'];
    error?: string;
    /** `not_open`, `unavailable`, `timeout`, `closed`, or the page's own code. */
    code?: string;
}

// What each op does to the page, so a picture of it is worth taking after.
const CHANGES_THE_PAGE: ReadonlySet<BrowserOp> = new Set(['navigate', 'click', 'type', 'scroll', 'preview_html']);

/** How long a page that is starting up (the engine is a big download) is waited for. */
const START_WAIT_MS = 90_000;
const START_POLL_MS = 1_000;
/** The page's reason when it is not cross-origin isolated (a frame in a browser without Document-Isolation-Policy). */
const NOT_ISOLATED = 'not_cross_origin_isolated';

export interface BrowserRelayOptions {
    /** Whether this page may run the browser at all (a secure context: not a plain-HTTP dev server). */
    secureContext?: boolean;
    /**
     * The chat's frame for the page (browserFrame.ts): a call that finds no page opens it there
     * and waits for it to start. Without one, a page that is not open is answered `not_open`.
     */
    frame?: Pick<BrowserFrame, 'open' | 'dropUnisolated'>;
    openBridge?: (conversationId: string) => BrowserBridge;
    sleep?: (ms: number) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The failure of a call that did not get an answer, as the server's code and words. */
const failureOf = (error: unknown): BrowserCallAnswer => {
    if (error instanceof BrowserBridgeError) {
        const code = error.failure === 'failed' ? (error.code ?? 'failed') : error.failure;
        return { ok: false, code, error: error.message };
    }
    return { ok: false, code: 'failed', error: error instanceof Error ? error.message : String(error) };
};

/**
 * Runs a call of a browser tool on the page of its conversation and answers the server.
 *
 * It claims first: a reload that replays the stream, or a second tab, finds the call
 * taken and does nothing, so a click never runs twice. A page that is not open is opened
 * in the chat's frame; where a frame cannot run it (no isolation), the answer is `not_open`,
 * which the card turns into its "open the browser" button (a tab).
 */
export const runBrowserCall = async (
    transport: Pick<ChatTransport, 'claimBrowserCall' | 'answerBrowserCall'>,
    event: BrowserCallEvent,
    options: BrowserRelayOptions = {},
): Promise<void> => {
    // An op this tab does not know is not claimed: the call times out on the server with a clear word.
    if (!(BROWSER_OPS as readonly string[]).includes(event.op) || event.op === 'ping') return;
    if (!(await transport.claimBrowserCall(event.session_id, event.call_id))) return;
    const answer = await answerFor(event, options);
    await transport.answerBrowserCall(event.session_id, event.call_id, answer);
};

const answerFor = async (event: BrowserCallEvent, options: BrowserRelayOptions): Promise<BrowserCallAnswer> => {
    const secure = options.secureContext ?? (typeof window !== 'undefined' && window.isSecureContext);
    if (!secure) {
        return { ok: false, code: 'unavailable', error: 'this page is not a secure context (https or localhost), so the browser cannot run' };
    }
    const bridge = (options.openBridge ?? ((id) => new BrowserBridge(id)))(event.session_id);
    const sleep = options.sleep ?? wait;
    try {
        const started = Date.now();
        let opened = false;
        for (;;) {
            let page: BrowserResults['ping'];
            try {
                page = await bridge.ping();
            } catch (error) {
                // No page answers: open it in the chat, then wait for it like one that is starting.
                if (!(error instanceof BrowserBridgeError && error.failure === 'not_open')) throw error;
                if (!opened) opened = options.frame?.open(event.session_id) ?? false;
                if (!opened || Date.now() - started > START_WAIT_MS) throw error;
                await sleep(START_POLL_MS);
                continue;
            }
            if (page.state === 'ready') break;
            if (page.state === 'failed' && page.reason === NOT_ISOLATED && options.frame?.dropUnisolated(event.session_id)) {
                return { ok: false, code: 'not_open', error: 'this browser cannot run the page inside the chat; it opens in a tab instead' };
            }
            if (page.state === 'failed') return { ok: false, code: 'unavailable', error: page.reason ?? 'the browser page could not start' };
            if (Date.now() - started > START_WAIT_MS) return { ok: false, code: 'timeout', error: 'the browser page is still starting' };
            await sleep(START_POLL_MS);
        }
        const result = await bridge.call(event.op as BrowserOp, event.arg as never);
        let shot: BrowserResults['screenshot'] | undefined;
        if (CHANGES_THE_PAGE.has(event.op as BrowserOp)) {
            // The panel's picture of the page after it; a call that did its work is not failed for lack of one.
            shot = await bridge.call('screenshot', {}).catch(() => undefined);
        }
        return { ok: true, result, shot };
    } catch (error) {
        return failureOf(error);
    } finally {
        bridge.close();
    }
};
