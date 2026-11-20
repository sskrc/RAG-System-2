import {
    browserChannelName,
    type BrowserArgs,
    type BrowserHello,
    type BrowserOp,
    type BrowserRequest,
    type BrowserResponse,
    type BrowserResults,
} from './browserProtocol';

/** Why a call to the browser page did not give an answer. */
export type BrowserBridgeFailure = 'not_open' | 'timeout' | 'closed' | 'failed' | 'aborted';

export class BrowserBridgeError extends Error {
    constructor(
        readonly failure: BrowserBridgeFailure,
        message: string,
        /** The page's own code for what went wrong, when it gave one. */
        readonly code?: string,
    ) {
        super(message);
        this.name = 'BrowserBridgeError';
    }
}

/** The part of BroadcastChannel the bridge uses (a test hands in its own). */
export interface BridgeChannel {
    postMessage(message: unknown): void;
    addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
    removeEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
    close(): void;
}

export interface BrowserBridgeOptions {
    /** How long a call waits for its answer. */
    timeoutMs?: number;
    /** How long a ping waits before the page counts as not open. */
    pingTimeoutMs?: number;
    openChannel?: (name: string) => BridgeChannel;
    newId?: () => string;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_PING_TIMEOUT_MS = 1_500;
// A navigation waits for the page itself, up to its own limit, and then some.
const NAVIGATION_SLACK_MS = 15_000;

let counter = 0;
const defaultId = () => `${Date.now().toString(36)}-${(counter++).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * The chat tab's end of the browser page's channel: a request with an id, the
 * answer with the same id, a limit on the wait (browser-b1a-2026-11-20.md). One
 * per conversation. It does not open the page: a popup needs the user's click,
 * and what the tools do when the page is not open is the wiring's (B1b).
 */
export class BrowserBridge {
    private readonly channel: BridgeChannel;
    private readonly pending = new Map<string, (response: BrowserResponse) => void>();
    private readonly listeners = new Set<(hello: BrowserHello) => void>();
    private closed = false;

    constructor(
        readonly conversationId: string,
        private readonly options: BrowserBridgeOptions = {},
    ) {
        this.channel = (options.openChannel ?? ((name) => new BroadcastChannel(name)))(browserChannelName(conversationId));
        this.channel.addEventListener('message', this.onMessage);
    }

    private readonly onMessage = (event: MessageEvent) => {
        const message = event.data as BrowserResponse | BrowserHello | null;
        if (!message || typeof message !== 'object') return;
        if (message.kind === 'res') {
            this.pending.get(message.id)?.(message);
        } else if (message.kind === 'hello') {
            for (const listener of this.listeners) listener(message);
        }
    };

    /** Told when the page comes up (or fails to) and when it answers a `hello?`. */
    onHello(listener: (hello: BrowserHello) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** One op, and its answer. Rejects with a [`BrowserBridgeError`]. */
    call<Op extends BrowserOp>(
        op: Op,
        arg: BrowserArgs[Op],
        options: { timeoutMs?: number; signal?: AbortSignal } = {},
    ): Promise<BrowserResults[Op]> {
        if (this.closed) return Promise.reject(new BrowserBridgeError('closed', 'the bridge is closed'));
        if (options.signal?.aborted) return Promise.reject(new BrowserBridgeError('aborted', 'the call was aborted'));
        const id = (this.options.newId ?? defaultId)();
        const navigationLimit = (arg as { timeoutMs?: number }).timeoutMs;
        const limit =
            options.timeoutMs ??
            (typeof navigationLimit === 'number' ? navigationLimit + NAVIGATION_SLACK_MS : (this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS));
        return new Promise((resolve, reject) => {
            const finish = () => {
                clearTimeout(timer);
                this.pending.delete(id);
                options.signal?.removeEventListener('abort', onAbort);
            };
            const onAbort = () => {
                finish();
                reject(new BrowserBridgeError('aborted', 'the call was aborted'));
            };
            const timer = setTimeout(() => {
                finish();
                reject(
                    new BrowserBridgeError(
                        op === 'ping' ? 'not_open' : 'timeout',
                        op === 'ping' ? 'the browser page is not open' : `the browser page did not answer ${op} in ${limit} ms`,
                    ),
                );
            }, limit);
            options.signal?.addEventListener('abort', onAbort, { once: true });
            this.pending.set(id, (response) => {
                finish();
                if (response.ok) resolve(response.result as BrowserResults[Op]);
                else if (response.code === 'closed') reject(new BrowserBridgeError('closed', response.error));
                else reject(new BrowserBridgeError('failed', response.error, response.code));
            });
            const request: BrowserRequest<Op> = { kind: 'req', id, op, arg };
            this.channel.postMessage(request);
        });
    }

    /** Whether a page answers: its state, or a `not_open` rejection. */
    ping(): Promise<BrowserResults['ping']> {
        return this.call('ping', {}, { timeoutMs: this.options.pingTimeoutMs ?? DEFAULT_PING_TIMEOUT_MS });
    }

    close(): void {
        if (this.closed) return;
        this.closed = true;
        this.channel.removeEventListener('message', this.onMessage);
        this.channel.close();
        for (const answer of [...this.pending.values()]) {
            answer({ kind: 'res', id: '', ok: false, error: 'the bridge was closed', code: 'closed' });
        }
        this.listeners.clear();
    }
}
