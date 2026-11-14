import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { RHYTHM_ROM_SIZE, chooseRhythm, fetchShippedRhythmRom, refusalOf } from '../rhythmRom';

const ORIGIN = 'https://rag.example';
const romOf = (seed: number) => Uint8Array.from({ length: RHYTHM_ROM_SIZE }, (_, i) => (i * 5 + seed) & 0xff);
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
        const got = await fetchShippedRhythmRom(ORIGIN, fetcher);
        expect(got && Array.from(got)).toEqual(Array.from(rom));
        expect(asked).toEqual([`${ORIGIN}/libs/fm-audio/bundle.json`, `${ORIGIN}/libs/fm-audio/samples/ym2608-rhythm-cc0.bin?v=${hex(rom).slice(0, 16)}`]);
    });

    it('is not used when the file is not the one listed: another content, another length, one value all through', async () => {
        const other = romOf(8);
        expect(await fetchShippedRhythmRom(ORIGIN, bundle(list(), other).fetcher)).toBeNull();
        expect(await fetchShippedRhythmRom(ORIGIN, bundle(list(), rom.slice(0, 8191)).fetcher)).toBeNull();
        const flat = new Uint8Array(RHYTHM_ROM_SIZE);
        expect(await fetchShippedRhythmRom(ORIGIN, bundle(list({ sha256: hex(flat) }), flat).fetcher)).toBeNull();
    });

    it('is not used when the list does not say it, says it of a size that is not 8192, or names a path outside samples/', async () => {
        for (const patch of [{ size: 4096 }, { sha256: 'abc' }, { path: '../engines/pmd/pmd.wasm' }, { path: 'samples/sub/x.bin' }, { path: 'https://elsewhere.example/x.bin' }, { id: 'other' }]) {
            expect(await fetchShippedRhythmRom(ORIGIN, bundle(list(patch)).fetcher), JSON.stringify(patch)).toBeNull();
        }
        expect(await fetchShippedRhythmRom(ORIGIN, bundle({}).fetcher)).toBeNull();
        expect(await fetchShippedRhythmRom(ORIGIN, bundle({ samples: 'x' }).fetcher)).toBeNull();
    });

    it('is none when the list or the file cannot be had, or the list is not JSON', async () => {
        expect(await fetchShippedRhythmRom(ORIGIN, bundle(null).fetcher)).toBeNull();
        expect(await fetchShippedRhythmRom(ORIGIN, bundle(list(), null).fetcher)).toBeNull();
        expect(await fetchShippedRhythmRom(ORIGIN, async () => { throw new Error('offline'); })).toBeNull();
        expect(await fetchShippedRhythmRom(ORIGIN, async () => new Response('<html>'))).toBeNull();
    });
});
