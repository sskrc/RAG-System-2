import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FAILURE_REMEMBERED_MS, forgetBundleList } from '../bundleList';
import { FETCH_WITHIN_MS } from '../fetchWithin';
import { RHYTHM_ROM_SIZE, chooseRhythm, fetchShippedRhythmRom, forgetShippedRhythmRom, refusalOf, shippedRhythmRom } from '../rhythmRom';

const ORIGIN = 'https://rag.example';
const romOf = (seed: number) => Uint8Array.from({ length: RHYTHM_ROM_SIZE }, (_, i) => (i * 5 + seed) & 0xff);
/** The list is kept for the page; a test asks with its own bundle each time. */
const fetchFresh = (origin: string, fetcher: Parameters<typeof fetchShippedRhythmRom>[1]) => {
    forgetBundleList();
    return fetchShippedRhythmRom(origin, fetcher);
};
const hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('the engine\'s two rules, applied first', () => {
    it('takes 8192 bytes that are not all one value', () => {
        expect(refusalOf(romOf(3))).toBeNull();
        // one byte unlike the rest is enough: a real ROM has no header to look for
        const nearly = new Uint8Array(RHYTHM_ROM_SIZE).fill(9);
        nearly[RHYTHM_ROM_SIZE - 1] = 10;
        expect(refusalOf(nearly)).toBeNull();
        nearly[RHYTHM_ROM_SIZE - 1] = 9;
        nearly[0] = 8;
        expect(refusalOf(nearly)).toBeNull();
    });

    it('refuses any other length, the empty one included', () => {
        for (const length of [0, 1, 8191, 8193, 16384]) expect(refusalOf(new Uint8Array(length).map((_, i) => i)), `${length}`).toBe('size');
    });

    it('refuses a size that is right with one value all through (zeros, 0xff, anything)', () => {
        for (const value of [0, 1, 0x80, 0xff]) expect(refusalOf(new Uint8Array(RHYTHM_ROM_SIZE).fill(value)), `${value}`).toBe('uniform');
    });
});

describe('which image the song gets', () => {
    const shipped = romOf(1);

    it('is the person\'s when it is a ROM, the shipped one when it is not or is absent, none when the bundle has none', () => {
        const mine = romOf(2);
        expect(chooseRhythm(mine, shipped)).toEqual({ rom: mine, source: 'user', refused: null });
        expect(chooseRhythm(undefined, shipped)).toEqual({ rom: shipped, source: 'substitute', refused: null });
        expect(chooseRhythm(null, shipped)).toEqual({ rom: shipped, source: 'substitute', refused: null });
        expect(chooseRhythm(undefined, null)).toEqual({ rom: null, source: 'none', refused: null });
    });

    it('says why the person\'s image was not used, and plays the shipped one', () => {
        expect(chooseRhythm(new Uint8Array(100).map((_, i) => i), shipped)).toEqual({ rom: shipped, source: 'substitute', refused: 'size' });
        expect(chooseRhythm(new Uint8Array(RHYTHM_ROM_SIZE), shipped)).toEqual({ rom: shipped, source: 'substitute', refused: 'uniform' });
        expect(chooseRhythm(new Uint8Array(100).map((_, i) => i), null)).toEqual({ rom: null, source: 'none', refused: 'size' });
    });

    it('never gives an empty array, nor an image the engine would refuse, even from the bundle', () => {
        for (const given of [new Uint8Array(), new Uint8Array(RHYTHM_ROM_SIZE), new Uint8Array(5)]) {
            const choice = chooseRhythm(given, shipped);
            expect(choice.rom?.length).toBe(RHYTHM_ROM_SIZE);
            expect(choice.rom).toBe(shipped);
        }
        // a shipped image that is itself not a ROM is none
        expect(chooseRhythm(undefined, new Uint8Array(RHYTHM_ROM_SIZE))).toEqual({ rom: null, source: 'none', refused: null });
        expect(chooseRhythm(undefined, new Uint8Array(12)).rom).toBeNull();
    });
});

describe('the image the bundle ships', () => {
    const rom = romOf(7);
    const list = (patch: Record<string, unknown> = {}) => ({ samples: [{ id: 'rhythm-rom', path: 'samples/ym2608-rhythm-cc0.bin', license: 'CC0-1.0', sha256: hex(rom), size: RHYTHM_ROM_SIZE, ...patch }] });
    const bundle = (listing: unknown, file: Uint8Array | null = rom) => {
        const asked: string[] = [];
        const fetcher = vi.fn(async (url: string) => {
            asked.push(url);
            if (url.endsWith('/bundle.json')) return listing === null ? null : new Response(JSON.stringify(listing));
            return file ? new Response(file as unknown as BodyInit) : null;
        });
        return { fetcher, asked };
    };

    it('is read once its length and SHA-256 are what the bundle\'s list says, from a URL that carries the digest', async () => {
        const { fetcher, asked } = bundle(list());
        const got = await fetchFresh(ORIGIN, fetcher);
        expect(got && Array.from(got)).toEqual(Array.from(rom));
        expect(asked).toEqual([`${ORIGIN}/libs/fm-audio/bundle.json`, `${ORIGIN}/libs/fm-audio/samples/ym2608-rhythm-cc0.bin?v=${hex(rom).slice(0, 16)}`]);
    });

    it('is not used when the file is not the one listed: another content, another length, one value all through', async () => {
        const other = romOf(8);
        expect(await fetchFresh(ORIGIN, bundle(list(), other).fetcher)).toBeNull();
        expect(await fetchFresh(ORIGIN, bundle(list(), rom.slice(0, 8191)).fetcher)).toBeNull();
        const flat = new Uint8Array(RHYTHM_ROM_SIZE);
        expect(await fetchFresh(ORIGIN, bundle(list({ sha256: hex(flat) }), flat).fetcher)).toBeNull();
    });

    it('is not used when the list does not say it, says it of a size that is not 8192, or names a path outside samples/', async () => {
        for (const patch of [{ size: 4096 }, { sha256: 'abc' }, { path: '../engines/pmd/pmd.wasm' }, { path: 'samples/sub/x.bin' }, { path: 'https://elsewhere.example/x.bin' }, { id: 'other' }]) {
            expect(await fetchFresh(ORIGIN, bundle(list(patch)).fetcher), JSON.stringify(patch)).toBeNull();
        }
        expect(await fetchFresh(ORIGIN, bundle({}).fetcher)).toBeNull();
        expect(await fetchFresh(ORIGIN, bundle({ samples: 'x' }).fetcher)).toBeNull();
    });

    it('is none when the list or the file cannot be had, or the list is not JSON', async () => {
        expect(await fetchFresh(ORIGIN, bundle(null).fetcher)).toBeNull();
        expect(await fetchFresh(ORIGIN, bundle(list(), null).fetcher)).toBeNull();
        expect(await fetchFresh(ORIGIN, async () => { throw new Error('offline'); })).toBeNull();
        expect(await fetchFresh(ORIGIN, async () => new Response('<html>'))).toBeNull();
    });
});

describe('a bundle that does not answer', () => {
    const rom = romOf(7);
    const listing = { samples: [{ id: 'rhythm-rom', path: 'samples/ym2608-rhythm-cc0.bin', sha256: hex(rom), size: RHYTHM_ROM_SIZE }] };
    /** Answers `bundle.json` and `.bin` as told; a request told to hang waits until its signal aborts it. */
    const server = (hangs: { list?: boolean; file?: boolean }) => vi.fn(async (url: string, init?: RequestInit) => {
        const hang = url.endsWith('/bundle.json') ? hangs.list : hangs.file;
        if (hang) {
            return new Promise<Response | null>((_, reject) => {
                init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
            });
        }
        return url.endsWith('/bundle.json') ? new Response(JSON.stringify(listing)) : new Response(rom as unknown as BodyInit);
    });

    afterEach(() => {
        vi.useRealTimers();
        forgetShippedRhythmRom();
        forgetBundleList();
    });

    it('is no image after the time, for a list that never comes and for a file that never comes', async () => {
        vi.useFakeTimers();
        for (const hangs of [{ list: true }, { file: true }]) {
            const answer = fetchFresh(ORIGIN, server(hangs) as never);
            await vi.advanceTimersByTimeAsync(FETCH_WITHIN_MS + 1);
            expect(await answer, JSON.stringify(hangs)).toBeNull();
        }
    });

    it('is not kept when it failed: the next ask tries again, and gets the image once the bundle answers', async () => {
        vi.useFakeTimers();
        forgetShippedRhythmRom();
        forgetBundleList();
        const hanging = server({ list: true });
        const first = shippedRhythmRom(ORIGIN, hanging as never);
        await vi.advanceTimersByTimeAsync(FETCH_WITHIN_MS + 1);
        expect(await first).toBeNull();
        // a list that did not come is remembered for a moment (bundleList.ts), then asked for again
        await vi.advanceTimersByTimeAsync(FAILURE_REMEMBERED_MS + 1);
        const working = server({});
        const second = await shippedRhythmRom(ORIGIN, working as never);
        expect(second && Array.from(second)).toEqual(Array.from(rom));
        expect(working).toHaveBeenCalled();
    });

    it('is kept when it succeeded: a second viewer does not ask again', async () => {
        forgetBundleList();
        forgetShippedRhythmRom();
        const working = server({});
        const first = await shippedRhythmRom(ORIGIN, working as never);
        const asked = working.mock.calls.length;
        const second = await shippedRhythmRom(ORIGIN, working as never);
        expect(second).toBe(first);
        expect(working.mock.calls.length).toBe(asked);
    });

    it('holds the next viewer for no longer than the time: a pending ask is the same ask, and it ends', async () => {
        vi.useFakeTimers();
        forgetShippedRhythmRom();
        forgetBundleList();
        const hanging = server({ file: true });
        const a = shippedRhythmRom(ORIGIN, hanging as never);
        const b = shippedRhythmRom(ORIGIN, hanging as never);
        await vi.advanceTimersByTimeAsync(FETCH_WITHIN_MS + 1);
        expect(await a).toBeNull();
        expect(await b).toBeNull();
    });
});
