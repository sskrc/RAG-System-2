/* The sniff and the companion search against the real engine (the built WASM, as pmdEngine.test.ts runs it; skipped where the bundle is not built):
   what the sniff takes is a song the engine reads, and the files the engine says a song names are the files the page finds and gives back. */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { resolveCompanions, type RelativeReader } from '../companions';
import { FM_ENGINES } from '../fmEngines';
import { PmdCore, type PmdModule } from '../pmdCore';
import { looksLikePmd } from '../pmdSniff';
import { fixture, fixturesPresent, pmdSong, randomBytes } from './pmdSniffCorpus';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const ENGINE_DIR = here('../../../../../../../public/libs/fm-audio/engines/pmd/');
const BUILT = fs.existsSync(path.join(ENGINE_DIR, 'pmd.wasm')) && fixturesPresent();

async function newCore(): Promise<PmdCore> {
    const g = globalThis as Record<string, unknown>;
    g.WorkerGlobalScope ??= class {};
    g.self ??= globalThis;
    g.location ??= { href: pathToFileURL(ENGINE_DIR).href };
    const glue = (await import(/* @vite-ignore */ pathToFileURL(path.join(ENGINE_DIR, 'pmd.mjs')).href)) as { default: (o: object) => Promise<PmdModule> };
    return new PmdCore(await glue.default({ wasmBinary: fs.readFileSync(path.join(ENGINE_DIR, 'pmd.wasm')) }));
}

/** A song of ours that names a PPC bank and uses ADPCM: built by the Node tests' own song builder (scripts/fm-audio/pmd-test/song-builder.mjs). */
async function adpcmSong(): Promise<Uint8Array> {
    const builder = (await import(/* @vite-ignore */ pathToFileURL(here('../../../../../../../../../scripts/fm-audio/pmd-test/song-builder.mjs')).href)) as {
        buildSong: (options: unknown) => Uint8Array;
        note: (octave: number, n: number, length: number) => number[];
        end: () => number[];
    };
    return builder.buildSong({ parts: { J: [...builder.note(4, 0, 24), ...builder.end()] }, text: { ppc: 'TESTPPC', title: 'adpcm' } });
}

describe.skipIf(!BUILT)('the sniff and the companion search, against the real engine', () => {
    let core: PmdCore;
    beforeAll(async () => {
        core = await newCore();
    }, 60000);

    it('takes the real songs and our own songs, and the engine reads every one of them', () => {
        const songs = [fixture('LOFI3.M2'), fixture('LOFI5.M2'), pmdSong(), pmdSong({ layout: 'shared-end', partBytes: [4, 0, 4] }), pmdSong({ tone: false }), pmdSong({ partBytes: [30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30] })];
        for (const song of songs) {
            expect(looksLikePmd(song)).toBe(true);
            expect(() => core.load(song, [], null)).not.toThrow();
        }
    });

    it('takes no song the engine would refuse for its format: of 20,000 random files and the cuts and flips of the real songs, nothing the sniff takes is a format error', () => {
        let taken = 0;
        const candidates: Uint8Array[] = [];
        for (let seed = 1; seed <= 6000; seed++) {
            const bytes = randomBytes(seed, 64 + (seed * 31) % 4000);
            bytes[0] = seed & 1;
            candidates.push(bytes);
        }
        for (const name of ['LOFI3.M2', 'LOFI5.M2']) {
            const song = fixture(name);
            for (let seed = 1; seed <= 4000; seed++) {
                const copy = song.slice();
                const noise = randomBytes(seed, 8);
                for (let k = 0; k < 4; k++) copy[noise[k] % copy.length] = noise[4 + k];
                candidates.push(seed % 5 === 0 ? copy.subarray(0, 1 + (noise[0] << 2 | noise[1] & 3) % copy.length) : copy);
            }
        }
        for (const bytes of candidates) {
            if (!looksLikePmd(bytes)) continue;
            taken++;
            try {
                core.load(bytes, [], null);
            } catch (error) {
                // the engine may stop a song for what it does (a loop that never ends), never for the layout the sniff took it by
                expect(String(error), 'a song the sniff took').not.toMatch(/format|-3|fm98_pmd_load gave/);
            }
        }
        expect(taken).toBeGreaterThan(1000);
    });

    it('finds the file the engine says a song names and the engine then has it', async () => {
        const song = await adpcmSong();
        expect(looksLikePmd(song)).toBe(true);
        const without = core.load(song, [], null);
        expect(without.companions).toHaveLength(1);
        expect(without.companions[0]).toMatchObject({ slot: 0, status: 'needed' });
        const bank = fixture('TESTPPC.PPC');
        const asked: string[] = [];
        const reader: RelativeReader = {
            async read(file) {
                asked.push(file);
                return file === 'TESTPPC.PPC' ? { kind: 'found', bytes: bank } : { kind: 'missing' };
            },
        };
        const found = await resolveCompanions(without.companions, FM_ENGINES[0].companionSlots, 'Song.m2', reader);
        expect(asked).toEqual(['TESTPPC.PPC']);
        expect(found.files).toEqual([{ slot: 0, bytes: bank }]);
        const withFile = core.load(song, found.files, null);
        expect(withFile.companions[0]).toMatchObject({ slot: 0, status: 'loaded' });
    });

    it('finds it under the other spelling a song and a folder have (the song says upper case, the file is lower case)', async () => {
        const song = await adpcmSong();
        const info = core.load(song, [], null);
        const bank = fixture('TESTPPC.PPC');
        const reader: RelativeReader = { async read(file) { return file === 'testppc.ppc' ? { kind: 'found', bytes: bank } : { kind: 'missing' }; } };
        const found = await resolveCompanions(info.companions, FM_ENGINES[0].companionSlots, 'Song.m2', reader);
        expect(core.load(song, found.files, null).companions[0].status).toBe('loaded');
    });

    it('does not give the engine a file it would take for a bank when the page was told it is too large: nothing is loaded and the engine still says it is needed', async () => {
        const song = await adpcmSong();
        const info = core.load(song, [], null);
        const reader: RelativeReader = { async read() { return { kind: 'tooLarge' }; } };
        const found = await resolveCompanions(info.companions, FM_ENGINES[0].companionSlots, 'Song.m2', reader);
        expect(found.files).toEqual([]);
        expect(found.problems).toEqual([{ slot: 0, name: 'TESTPPC', reason: 'tooLarge' }]);
        expect(core.load(song, found.files, null).companions[0].status).toBe('needed');
    });
});
