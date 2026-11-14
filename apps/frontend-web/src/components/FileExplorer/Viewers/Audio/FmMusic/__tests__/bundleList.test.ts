import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { FAILURE_REMEMBERED_MS, bundleList, forgetBundleList } from '../bundleList';
import { FETCH_WITHIN_MS } from '../fetchWithin';
import { resolvePmdEngine } from '../fmRuntime';
import { RHYTHM_ROM_SIZE, fetchShippedRhythmRom } from '../rhythmRom';

const ORIGIN = 'https://rag.example';
const rom = Uint8Array.from({ length: RHYTHM_ROM_SIZE }, (_, i) => (i * 3 + 1) & 0xff);
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const LIST = {
    engines: [{ id: 'pmd', files: { 'pmd.mjs': { sha256: 'a1'.repeat(32) }, 'pmd.wasm': { sha256: 'b2'.repeat(32) } } }],
    samples: [{ id: 'rhythm-rom', path: 'samples/ym2608-rhythm-cc0.bin', sha256: digest(rom), size: RHYTHM_ROM_SIZE }],
};

beforeEach(() => forgetBundleList());
afterEach(() => {
    vi.useRealTimers();
    forgetBundleList();
});

describe('the bundle\'s list is read as far as a list can be', () => {
    it('is not read past the largest a list is: a body that never ends is cut off, and is the same as no list', async () => {
        let pulled = 0;
        const endless = () => new Response(new ReadableStream<Uint8Array>({ pull(controller) { pulled++; controller.enqueue(new TextEncoder().encode(' '.repeat(65536))); } }));
        const fetcher = vi.fn(async () => endless());
        expect(await bundleList(ORIGIN, fetcher)).toBeNull();
        // a list is a few KB; 1 MiB is the most that is read
        expect(pulled).toBeLessThanOrEqual(20);
    });

    it('still reads a list of the size the bundle makes', async () => {
        const fetcher = vi.fn(async () => new Response(JSON.stringify(LIST)));
        expect(await bundleList(ORIGIN, fetcher)).toEqual(LIST);
    });
});

describe('the bundle\'s list, asked for once', () => {
    it('is fetched once for the engine\'s URLs and the rhythm image together', async () => {
        const asked: string[] = [];
        const fetcher = vi.fn(async (...args: [string, RequestInit?]) => {
            asked.push(args[0]);
            return args[0].endsWith('/bundle.json') ? new Response(JSON.stringify(LIST)) : new Response(rom as unknown as BodyInit);
        });
        const [engine, image] = await Promise.all([resolvePmdEngine(ORIGIN, fetcher), fetchShippedRhythmRom(ORIGIN, fetcher)]);
        expect(engine.wasmUrl).toContain('?v=');
        expect(image && Array.from(image)).toEqual(Array.from(rom));
        expect(asked.filter((url) => url.endsWith('/bundle.json'))).toHaveLength(1);
    });

    it('is waited for once, not twice, when it does not come: the song opens after one time', async () => {
        vi.useFakeTimers();
        const silent = (...args: [string, RequestInit?]) => new Promise<Response | null>((_, reject) => {
            args[1]?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
        let done = 0;
        const engine = resolvePmdEngine(ORIGIN, silent as never).then((value) => { done++; return value; });
        const image = fetchShippedRhythmRom(ORIGIN, silent as never).then((value) => { done++; return value; });
        await vi.advanceTimersByTimeAsync(FETCH_WITHIN_MS - 1);
        expect(done).toBe(0);
        await vi.advanceTimersByTimeAsync(2);
        expect(await image).toBeNull();
        expect((await engine).wasmUrl).toBeUndefined();
        expect(done).toBe(2);
    });

    it('is kept when it came', async () => {
        const working = vi.fn(async () => new Response(JSON.stringify(LIST)));
        expect(await bundleList(ORIGIN, working)).toEqual(LIST);
        const other = vi.fn(async () => null);
        expect(await bundleList(ORIGIN, other)).toEqual(LIST);
        expect(working).toHaveBeenCalledTimes(1);
        expect(other).not.toHaveBeenCalled();
    });

    it('is remembered as not having come for a moment, so that what asks next in the same opening does not wait again, and asked again after it', async () => {
        vi.useFakeTimers();
        const failing = vi.fn(async () => null);
        expect(await bundleList(ORIGIN, failing)).toBeNull();
        const working = vi.fn(async () => new Response(JSON.stringify(LIST)));
        // the engine's URLs ask right after the image: they are told at once
        expect(await bundleList(ORIGIN, working)).toBeNull();
        expect(working).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(FAILURE_REMEMBERED_MS - 1);
        expect(await bundleList(ORIGIN, working)).toBeNull();
        expect(working).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(2);
        expect(await bundleList(ORIGIN, working)).toEqual(LIST);
        expect(working).toHaveBeenCalledTimes(1);
    });

    it('lets a song open after one time when the list never comes: the image waits it out, and the engine\'s URLs after it are told at once', async () => {
        vi.useFakeTimers();
        const silent = (...args: [string, RequestInit?]) => new Promise<Response | null>((_, reject) => {
            args[1]?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
        const image = fetchShippedRhythmRom(ORIGIN, silent as never);
        await vi.advanceTimersByTimeAsync(FETCH_WITHIN_MS + 1);
        expect(await image).toBeNull();
        // the viewer then loads the song, and the player asks for the engine's URLs: no second wait
        const started = Date.now();
        const engine = await resolvePmdEngine(ORIGIN, silent as never);
        expect(Date.now() - started).toBe(0);
        expect(engine.wasmUrl).toBeUndefined();
    });
});
