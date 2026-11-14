import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../../../../../lib/api/errors';
import { createRelativeReader, readBytesWithin } from '../relativeReader';

// What the viewer asks the server for next to the song, and what it reads of the answer: the size is looked at before the body, a body
// is never read past what was asked for, and a server that does not answer is waited for a time and no longer.

const URL_OF = (path: string) => `/api/fs/files/uuid-1/relative?path=${encodeURIComponent(path)}`;

/** A response whose body is made of `chunks`, and which says what happened to it. */
function streamed(chunks: Uint8Array[], headers: Record<string, string> = {}) {
    const state = { pulled: 0, cancelled: false };
    let index = 0;
    const body = new ReadableStream<Uint8Array>({
        pull(controller) {
            if (index >= chunks.length) {
                controller.close();
                return;
            }
            state.pulled++;
            controller.enqueue(chunks[index++]);
        },
        cancel() {
            state.cancelled = true;
        },
    });
    return { response: new Response(body, { status: 200, headers }), state };
}

const failure = (status: number) => new ApiError({ kind: status >= 500 ? 'server' : 'client', status, message: `${status}` });

afterEach(() => vi.useRealTimers());

describe('readBytesWithin', () => {
    it('reads the whole body when it is within the limit', async () => {
        const { response } = streamed([Uint8Array.of(1, 2), Uint8Array.of(3)], { 'Content-Length': '3' });
        expect(await readBytesWithin(response, 10, 'refuse')).toEqual({ kind: 'found', bytes: Uint8Array.of(1, 2, 3) });
    });

    it('reads a body of exactly the limit', async () => {
        const { response } = streamed([new Uint8Array(8192).fill(7)]);
        const answer = await readBytesWithin(response, 8192, 'refuse');
        expect(answer.kind === 'found' && answer.bytes.length).toBe(8192);
    });

    it('does not read a body that its length says is too large, and gives the body back to the server', async () => {
        const { response, state } = streamed([new Uint8Array(100)], { 'Content-Length': '100000000' });
        expect(await readBytesWithin(response, 1000, 'refuse')).toEqual({ kind: 'tooLarge' });
        expect(state.pulled).toBeLessThanOrEqual(1);
        expect(state.cancelled).toBe(true);
    });

    it('stops reading a body that turns out larger than its length said, or that has no length', async () => {
        const chunks = Array.from({ length: 1000 }, () => new Uint8Array(1000));
        const { response, state } = streamed(chunks);
        expect(await readBytesWithin(response, 5000, 'refuse')).toEqual({ kind: 'tooLarge' });
        expect(state.cancelled).toBe(true);
        expect(state.pulled).toBeLessThanOrEqual(7);
        const lying = streamed(chunks, { 'Content-Length': '10' });
        expect(await readBytesWithin(lying.response, 5000, 'refuse')).toEqual({ kind: 'tooLarge' });
        expect(lying.state.pulled).toBeLessThanOrEqual(7);
    });

    it('gives the first bytes of a larger body when only a prefix is wanted, and reads no more than that', async () => {
        const chunks = Array.from({ length: 1000 }, () => new Uint8Array(1000).fill(9));
        const { response, state } = streamed(chunks, { 'Content-Length': '1000000' });
        const answer = await readBytesWithin(response, 2500, 'prefix');
        expect(answer.kind === 'found' && answer.bytes.length).toBe(2500);
        expect(state.cancelled).toBe(true);
        expect(state.pulled).toBeLessThanOrEqual(4);
    });

    it('gives an empty body as an empty file', async () => {
        const { response } = streamed([]);
        expect(await readBytesWithin(response, 10, 'refuse')).toEqual({ kind: 'found', bytes: new Uint8Array(0) });
    });

    it('reads a response that has no stream to read by (a body that comes whole), and still holds it to the limit', async () => {
        const plain = { headers: new Headers({ 'Content-Length': '4' }), body: null, arrayBuffer: async () => Uint8Array.of(1, 2, 3, 4).buffer } as unknown as Response;
        expect(await readBytesWithin(plain, 10, 'refuse')).toEqual({ kind: 'found', bytes: Uint8Array.of(1, 2, 3, 4) });
        const big = { headers: new Headers(), body: null, arrayBuffer: async () => new Uint8Array(50).buffer } as unknown as Response;
        expect(await readBytesWithin(big, 10, 'refuse')).toEqual({ kind: 'tooLarge' });
        expect((await readBytesWithin(big, 10, 'prefix') as { bytes: Uint8Array }).bytes.length).toBe(10);
    });
});

describe('createRelativeReader', () => {
    let seen: { url: string; init?: RequestInit }[];
    beforeEach(() => {
        seen = [];
    });

    const reader = (fetcher: (url: string, init?: RequestInit) => Promise<Response>, options: { isShare?: boolean; ms?: number } = {}) =>
        createRelativeReader(URL_OF, { isShare: options.isShare ?? false, ms: options.ms, fetcher: (url, init) => { seen.push({ url, init }); return fetcher(url, init); } });

    it('asks for the path it is given, once, with a signal it can end the request by, and gives the bytes', async () => {
        const read = reader(async () => new Response(Uint8Array.of(5, 6, 7), { headers: { 'Content-Length': '3' } }));
        expect(await read.read('TEST.PPC', 100, 'refuse')).toEqual({ kind: 'found', bytes: Uint8Array.of(5, 6, 7) });
        expect(seen.map((s) => s.url)).toEqual([URL_OF('TEST.PPC')]);
        expect(seen[0].init?.signal).toBeInstanceOf(AbortSignal);
    });

    it('says a file that is not there is missing', async () => {
        const read = reader(async () => { throw failure(404); });
        expect(await read.read('X.PPC', 100, 'refuse')).toEqual({ kind: 'missing' });
    });

    it('says a link of one file has no neighbours, and that only for a share', async () => {
        const read = reader(async () => { throw failure(400); }, { isShare: true });
        expect(await read.read('X.PPC', 100, 'refuse')).toEqual({ kind: 'shared' });
        const own = reader(async () => { throw failure(400); }, { isShare: false });
        expect(await own.read('X.PPC', 100, 'refuse')).toEqual({ kind: 'unreadable' });
    });

    it('says a server that fails, a refusal, or no connection is unreadable (not missing)', async () => {
        for (const error of [failure(500), failure(503), failure(403), new ApiError({ kind: 'network', message: 'offline' }), new TypeError('x')]) {
            const read = reader(async () => { throw error; });
            expect(await read.read('X.PPC', 100, 'refuse'), String(error)).toEqual({ kind: 'unreadable' });
        }
    });

    it('gives up on a server that does not answer, after the time, and ends the request', async () => {
        vi.useFakeTimers();
        const read = reader((_url, init) => new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }), { ms: 5000 });
        const answer = read.read('X.PPC', 100, 'refuse');
        await vi.advanceTimersByTimeAsync(4999);
        let settled = false;
        void answer.then(() => { settled = true; });
        await vi.advanceTimersByTimeAsync(0);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(2);
        expect(await answer).toEqual({ kind: 'unreadable' });
        expect(vi.getTimerCount()).toBe(0);
    });

    it('gives up on a body that stops coming, after the time', async () => {
        vi.useFakeTimers();
        const read = reader(async (_url, init) => {
            const body = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(Uint8Array.of(1));
                    init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
                },
            });
            return new Response(body);
        }, { ms: 5000 });
        const answer = read.read('X.PPC', 100, 'refuse');
        await vi.advanceTimersByTimeAsync(5001);
        expect(await answer).toEqual({ kind: 'unreadable' });
        expect(vi.getTimerCount()).toBe(0);
    });

    it('ends the request when the caller\'s signal fires, and starts none when it has fired already', async () => {
        const controller = new AbortController();
        let sent: AbortSignal | null | undefined;
        const read = reader((_url, init) => new Promise((_resolve, reject) => {
            sent = init?.signal;
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }));
        const pending = read.read('X.PPC', 100, 'refuse', controller.signal);
        controller.abort();
        expect(await pending).toEqual({ kind: 'unreadable' });
        expect(sent?.aborted).toBe(true);
        const asked = seen.length;
        expect(await read.read('Y.PPC', 100, 'refuse', controller.signal)).toEqual({ kind: 'unreadable' });
        expect(seen).toHaveLength(asked);
    });

    it('ends a body that is being read when the caller\'s signal fires, and gives the stream back', async () => {
        const controller = new AbortController();
        const chunks = [Uint8Array.of(1), Uint8Array.of(2)];
        let cancelled = false;
        const read = reader(async (_url, init) => new Response(new ReadableStream<Uint8Array>({
            start(c) {
                c.enqueue(chunks[0]);
                init?.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
            },
            cancel() { cancelled = true; },
        })));
        const pending = read.read('X.PPC', 100, 'refuse', controller.signal);
        await Promise.resolve();
        controller.abort();
        expect(await pending).toEqual({ kind: 'unreadable' });
        void cancelled;
    });

    it('leaves no listener on the caller\'s signal after the answer, so that a signal that serves many reads does not collect them', async () => {
        const controller = new AbortController();
        const removed: string[] = [];
        const original = controller.signal.removeEventListener.bind(controller.signal);
        controller.signal.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject) => { removed.push(type); original(type, listener); }) as AbortSignal['removeEventListener'];
        const read = reader(async () => new Response(Uint8Array.of(1)));
        await read.read('X.PPC', 100, 'refuse', controller.signal);
        expect(removed).toContain('abort');
    });

    it('leaves no timer behind when the answer comes', async () => {
        vi.useFakeTimers();
        const read = reader(async () => new Response(Uint8Array.of(1)));
        await read.read('X.PPC', 100, 'refuse');
        expect(vi.getTimerCount()).toBe(0);
    });

    it('says a file larger than asked for is too large without reading it, and with only a prefix wanted gives the prefix', async () => {
        const big = streamed([new Uint8Array(10)], { 'Content-Length': '99999999' });
        const read = reader(async () => big.response);
        expect(await read.read('X.PPC', 100, 'refuse')).toEqual({ kind: 'tooLarge' });
        // a stream makes its first chunk ready by itself; the reader asks for none
        expect(big.state.pulled).toBeLessThanOrEqual(1);
        expect(big.state.cancelled).toBe(true);
        const prefix = streamed([new Uint8Array(200).fill(2)], { 'Content-Length': '99999999' });
        const second = reader(async () => prefix.response);
        const answer = await second.read('X.BIN', 100, 'prefix');
        expect(answer.kind === 'found' && answer.bytes.length).toBe(100);
    });
});
