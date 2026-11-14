import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FETCH_WITHIN_MS, readWithin } from '../fetchWithin';

beforeEach(() => {
    vi.useFakeTimers();
});
afterEach(() => {
    vi.useRealTimers();
});

/** A server that takes the request and does not answer until the signal says to stop. */
const silent = (...args: [string, RequestInit?]) =>
    new Promise<Response | null>((_, reject) => {
        args[1]?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    });

describe('readWithin', () => {
    it('is what the answer says, read', async () => {
        const got = await readWithin('/x', (response) => response.json() as Promise<{ a: number }>, async () => new Response('{"a":1}'));
        expect(got).toEqual({ a: 1 });
    });

    it('is null for a refusal (the fetch says null), a failure, and a body that is not what is read', async () => {
        expect(await readWithin('/x', (response) => response.json(), async () => null)).toBeNull();
        expect(await readWithin('/x', (response) => response.json(), async () => { throw new Error('offline'); })).toBeNull();
        expect(await readWithin('/x', (response) => response.json(), async () => new Response('<html>'))).toBeNull();
    });

    it('asks afresh, with a signal', async () => {
        const fetcher = vi.fn(async (...args: [string, RequestInit?]) => (args.length > 1 ? new Response('1') : null));
        await readWithin('/x', (response) => response.json(), fetcher);
        const init = fetcher.mock.calls[0][1];
        expect(init?.cache).toBe('no-cache');
        expect(init?.signal).toBeInstanceOf(AbortSignal);
    });

    it('gives up when the server does not answer: null once the time is out, and not before', async () => {
        const answer = readWithin('/x', (response) => response.json(), silent as never);
        let done = false;
        void answer.then(() => { done = true; });
        await vi.advanceTimersByTimeAsync(FETCH_WITHIN_MS - 1);
        expect(done).toBe(false);
        await vi.advanceTimersByTimeAsync(2);
        expect(await answer).toBeNull();
    });

    it('gives up on a body that does not come either: the time covers the reading', async () => {
        const slowBody = async (...args: [string, RequestInit?]) => new Response(new ReadableStream({
            start(controller) {
                args[1]?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
            },
        }));
        const answer = readWithin('/x', (response) => response.arrayBuffer(), slowBody as never);
        await vi.advanceTimersByTimeAsync(FETCH_WITHIN_MS + 1);
        expect(await answer).toBeNull();
    });

    it('leaves no timer behind when the answer comes', async () => {
        await readWithin('/x', (response) => response.json(), async () => new Response('1'));
        expect(vi.getTimerCount()).toBe(0);
    });

    it('takes the time it is given', async () => {
        const answer = readWithin('/x', (response) => response.json(), silent as never, 50);
        await vi.advanceTimersByTimeAsync(51);
        expect(await answer).toBeNull();
    });
});
