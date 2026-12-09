/**
 * When the connection to the chat's server breaks while a turn answers
 * (chat-upstream-errors-2026-12-09.md).
 *
 * The turn runs on in the server; only the reading broke. The screen joins it
 * again (`ChatTransport.followTurn`, which replays its events from the start)
 * up to `RECONNECTS` times before it says the connection failed. A message
 * whose start failed with an answer (any status: the proxy that could not
 * reach the server, the server's own failure or refusal; the user's
 * "すべてのエラーで 10 回やり直して", chat-retry-not-triggered-2026-12-09.md) is
 * sent again, as many times, unless the server turns out to run its turn:
 * then the turn is joined, so the message is not sent twice. Not a message
 * the server held back because the conversation still answers the one before
 * (`turn_in_progress`: it is given back). A start lost on the way (no answer
 * at all) may have reached the server: it is not sent again, but the turn is
 * joined when the server runs it.
 */

import { isTurnInProgress } from './chatSessionsApi';
import { isChatTransportError } from './chatTransport';

/** How many times the screen tries again: the user's "about ten times" (12-09). */
export const RECONNECTS = 10;

/** The waits before the tries: 1, 2, 4, 8 seconds, then 10 each (about 1.5 minutes for all ten). */
const WAITS_MS = [1_000, 2_000, 4_000, 8_000];
const LONGEST_WAIT_MS = 10_000;

/** How long to wait before try `attempt` (1 for the first). */
export const reconnectWaitMs = (attempt: number): number => WAITS_MS[attempt - 1] ?? LONGEST_WAIT_MS;

/**
 * The start of a turn failed with an answer (a status): sent again. Not the
 * conversation still answering the message before (`turn_in_progress`).
 */
export const isStartSentAgain = (error: unknown): boolean => (
    isChatTransportError(error)
    && error.status !== undefined
    && !error.canceled
    && !isTurnInProgress(error)
);

/**
 * The start of a turn got no answer at all (the connection failed, not the
 * server): the server may have got it, so it is not sent again; the screen
 * joins the turn if the server runs it.
 */
export const isLostOnTheWay = (error: unknown): boolean => (
    isChatTransportError(error) ? error.status === undefined && !error.canceled : error instanceof TypeError
);

/** Wait `ms`; false when `signal` fired first (the turn was stopped or left). */
export const waitUnlessAborted = (ms: number, signal: AbortSignal): Promise<boolean> => new Promise((resolve) => {
    if (signal.aborted) {
        resolve(false);
        return;
    }
    const timer = setTimeout(() => {
        signal.removeEventListener('abort', aborted);
        resolve(true);
    }, ms);
    const aborted = () => {
        clearTimeout(timer);
        resolve(false);
    };
    signal.addEventListener('abort', aborted, { once: true });
});
