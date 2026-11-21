import { describe, expect, it, vi } from 'vitest';
import { BrowserBridgeError, type BrowserBridge } from '../browserBridge';
import { runBrowserCall, type BrowserCallAnswer, type BrowserCallEvent } from '../browserRelay';

const event = (op: string, arg: unknown = {}): BrowserCallEvent => ({ type: 'browser_call', call_id: 'c1', session_id: 's1', tool: `browser_${op}`, op, arg });

const transportOf = (claim = true) => {
    const answers: BrowserCallAnswer[] = [];
    return {
        answers,
        claimBrowserCall: vi.fn(async () => claim),
        answerBrowserCall: vi.fn(async (_session: string, _call: string, answer: BrowserCallAnswer) => {
            answers.push(answer);
        }),
    };
};

const PAGE = { state: 'interactive', url: 'https://example.com/', title: 'Example', timedOut: false };
const SHOT = { mime: 'image/png', width: 1, height: 1, base64: 'AAAA' };

const bridgeOf = (handlers: { ping?: () => Promise<unknown>; call?: (op: string, arg: unknown) => Promise<unknown> }) => {
    const calls: Array<[string, unknown]> = [];
    const bridge = {
        ping: handlers.ping ?? (async () => ({ state: 'ready', reason: null, conversation: 's1' })),
        call: vi.fn(async (op: string, arg: unknown) => {
            calls.push([op, arg]);
            return handlers.call ? handlers.call(op, arg) : op === 'screenshot' ? SHOT : PAGE;
        }),
        close: vi.fn(),
    };
    return { bridge: bridge as unknown as BrowserBridge, calls, close: bridge.close };
};

describe('runBrowserCall', () => {
    it('claims, runs the op on the page, and answers with the result and a picture of the page', async () => {
        const transport = transportOf();
        const { bridge, calls, close } = bridgeOf({});
        await runBrowserCall(transport, event('navigate', { url: 'https://example.com/' }), { secureContext: true, openBridge: () => bridge });
        expect(calls.map(([op]) => op)).toEqual(['navigate', 'screenshot']);
        expect(transport.answers).toEqual([{ ok: true, result: PAGE, shot: SHOT }]);
        expect(close).toHaveBeenCalled();
    });

    it('passes timedOut through untouched', async () => {
        const transport = transportOf();
        const { bridge } = bridgeOf({ call: async (op) => (op === 'screenshot' ? SHOT : { ...PAGE, timedOut: true }) });
        await runBrowserCall(transport, event('navigate', { url: 'http://127.0.0.1/' }), { secureContext: true, openBridge: () => bridge });
        expect((transport.answers[0]!.result as { timedOut: boolean }).timedOut).toBe(true);
    });

    it('does nothing when another tab has the call (a replayed stream, a second tab)', async () => {
        const transport = transportOf(false);
        const openBridge = vi.fn();
        await runBrowserCall(transport, event('click', { ref: 3 }), { secureContext: true, openBridge });
        expect(openBridge).not.toHaveBeenCalled();
        expect(transport.answerBrowserCall).not.toHaveBeenCalled();
    });

    it('says not_open when no page answers the ping', async () => {
        const transport = transportOf();
        const { bridge, calls } = bridgeOf({ ping: async () => { throw new BrowserBridgeError('not_open', 'the browser page is not open'); } });
        await runBrowserCall(transport, event('snapshot'), { secureContext: true, openBridge: () => bridge });
        expect(calls).toEqual([]);
        expect(transport.answers).toEqual([{ ok: false, code: 'not_open', error: 'the browser page is not open' }]);
    });

    it("opens the page in the chat's frame when none answers, and waits for it to start (browser-in-chat-2026-11-21.md)", async () => {
        const transport = transportOf();
        const pings: Array<() => unknown> = [
            () => { throw new BrowserBridgeError('not_open', 'the browser page is not open'); },
            () => { throw new BrowserBridgeError('not_open', 'the browser page is not open'); },
            () => ({ state: 'starting', reason: null, conversation: 's1' }),
            () => ({ state: 'ready', reason: null, conversation: 's1' }),
        ];
        const { bridge, calls } = bridgeOf({ ping: async () => pings.shift()!() });
        const frame = { open: vi.fn(() => true), dropUnisolated: vi.fn(() => false) };
        await runBrowserCall(transport, event('snapshot'), { secureContext: true, openBridge: () => bridge, sleep: async () => undefined, frame });
        expect(frame.open).toHaveBeenCalledTimes(1);
        expect(frame.open).toHaveBeenCalledWith('s1');
        expect(calls.map(([op]) => op)).toEqual(['snapshot']);
        expect(transport.answers[0]).toMatchObject({ ok: true });
    });

    it('takes away a frame that is not isolated and answers not_open, so the button opens a tab', async () => {
        const transport = transportOf();
        const { bridge, calls } = bridgeOf({ ping: async () => ({ state: 'failed', reason: 'not_cross_origin_isolated', conversation: 's1' }) });
        const frame = { open: vi.fn(() => true), dropUnisolated: vi.fn(() => true) };
        await runBrowserCall(transport, event('snapshot'), { secureContext: true, openBridge: () => bridge, frame });
        expect(frame.dropUnisolated).toHaveBeenCalledWith('s1');
        expect(calls).toEqual([]);
        expect(transport.answers[0]).toMatchObject({ ok: false, code: 'not_open' });
    });

    it('says not_open when the frame cannot be opened (tabs stand in)', async () => {
        const transport = transportOf();
        const { bridge } = bridgeOf({ ping: async () => { throw new BrowserBridgeError('not_open', 'the browser page is not open'); } });
        const frame = { open: vi.fn(() => false), dropUnisolated: vi.fn(() => false) };
        await runBrowserCall(transport, event('snapshot'), { secureContext: true, openBridge: () => bridge, sleep: async () => undefined, frame });
        expect(transport.answers).toEqual([{ ok: false, code: 'not_open', error: 'the browser page is not open' }]);
    });

    it('says unavailable, and does not look for a page, on a page that is not a secure context', async () => {
        const transport = transportOf();
        const openBridge = vi.fn();
        await runBrowserCall(transport, event('snapshot'), { secureContext: false, openBridge });
        expect(openBridge).not.toHaveBeenCalled();
        expect(transport.answers[0]).toMatchObject({ ok: false, code: 'unavailable' });
    });

    it('waits for a page that is starting, and reports one that failed to start', async () => {
        const transport = transportOf();
        const states = ['starting', 'starting', 'ready'];
        const { bridge } = bridgeOf({ ping: async () => ({ state: states.shift(), reason: null, conversation: 's1' }) });
        await runBrowserCall(transport, event('scroll', { direction: 'down' }), { secureContext: true, openBridge: () => bridge, sleep: async () => undefined });
        expect(transport.answers[0]).toMatchObject({ ok: true });
        expect(states).toEqual([]);

        const failed = transportOf();
        const { bridge: broken } = bridgeOf({ ping: async () => ({ state: 'failed', reason: 'JSPI is missing', conversation: 's1' }) });
        await runBrowserCall(failed, event('snapshot'), { secureContext: true, openBridge: () => broken });
        expect(failed.answers).toEqual([{ ok: false, code: 'unavailable', error: 'JSPI is missing' }]);
    });

    it("carries the page's own failure and a call that ran out of time", async () => {
        const transport = transportOf();
        const { bridge } = bridgeOf({ call: async () => { throw new BrowserBridgeError('failed', 'element not found', 'not_found'); } });
        await runBrowserCall(transport, event('click', { ref: 9 }), { secureContext: true, openBridge: () => bridge });
        expect(transport.answers[0]).toEqual({ ok: false, code: 'not_found', error: 'element not found' });

        const slow = transportOf();
        const { bridge: late } = bridgeOf({ call: async () => { throw new BrowserBridgeError('timeout', 'did not answer'); } });
        await runBrowserCall(slow, event('snapshot'), { secureContext: true, openBridge: () => late });
        expect(slow.answers[0]).toMatchObject({ ok: false, code: 'timeout' });
    });

    it('does not fail a call that worked for lack of a picture', async () => {
        const transport = transportOf();
        const { bridge } = bridgeOf({ call: async (op) => { if (op === 'screenshot') throw new Error('no canvas'); return PAGE; } });
        await runBrowserCall(transport, event('click', { ref: 1 }), { secureContext: true, openBridge: () => bridge });
        expect(transport.answers[0]).toEqual({ ok: true, result: PAGE, shot: undefined });
    });
});
