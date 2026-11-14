import { describe, expect, it } from 'vitest';
import { FILE_KIND_EXTENSIONS } from '../../../../../../utils/fileExtensions';
import { chooseFmEngine, claimedFmExtensions, enginesFor, FM_ENGINES, sharedFmExtensions, type FmEngineRow } from '../fmEngines';
import { pmdSong, textCorpus } from './pmdSniffCorpus';

// The registry of the FM viewer: one row for each implementation (fm-music-viewer-2026-11-14.md §3.1). The viewer asks it which
// row takes a file; a later engine (FMP, F3) is one more row and nothing else changes.

const row = (overrides: Partial<FmEngineRow>): FmEngineRow => ({
    id: 'other',
    noticesId: 'other',
    extensions: ['oth'],
    sharedExtensions: [],
    maxSongBytes: 1000,
    companionSlots: [],
    load: () => Promise.reject(new Error('not loaded here')),
    ...overrides,
});

describe('the FM engine registry', () => {
    it('has the PMD engine, and nothing else yet', () => {
        expect(FM_ENGINES.map((engine) => engine.id)).toEqual(['pmd']);
        const [pmd] = FM_ENGINES;
        expect(pmd.noticesId).toBe('pmd');
        expect(pmd.extensions).toEqual(['m2', 'mz']);
        expect(pmd.sharedExtensions).toEqual(['m']);
        expect(pmd.maxSongBytes).toBe(0xffff);
    });

    it('claims only extensions the kind table has under its own kinds', () => {
        for (const engine of FM_ENGINES) {
            for (const extension of engine.extensions) expect(FILE_KIND_EXTENSIONS.fmMusic as readonly string[], extension).toContain(extension);
            for (const extension of engine.sharedExtensions) expect(FILE_KIND_EXTENSIONS.fmMusicShared as readonly string[], extension).toContain(extension);
        }
    });

    it('has no extension in two rows, and none both exclusive and shared', () => {
        const seen = new Set<string>();
        for (const engine of FM_ENGINES) {
            for (const extension of [...engine.extensions, ...engine.sharedExtensions]) {
                expect(seen.has(extension), extension).toBe(false);
                seen.add(extension);
            }
        }
    });

    it('does not claim what is not implemented or what is not its to claim', () => {
        const claimed = claimedFmExtensions();
        // FMP's family (F3), the logs (F5), and what other formats own (.pmd is a MikuMikuDance model, .pps a slide show)
        for (const extension of ['m26', 'm86', 'opi', 'ovi', 'ozi', 'vgm', 's98', 'mdx', 'kss', 'nsf', 'spc', 'opm', 'syx', 'pmd', 'pps', 'imf', 'dmf', 'ppc', 'pvi', 'pzi', 'p86', 'pdx']) {
            expect(claimed, extension).not.toContain(extension);
        }
        expect(claimed.sort()).toEqual(['m', 'm2', 'mz']);
        expect(sharedFmExtensions()).toEqual(['m']);
    });

    it('gives the row for a file by its extension, in any case', () => {
        for (const name of ['song.m2', 'SONG.M2', 'a.b.Mz', 'song.m']) expect(enginesFor(name).map((engine) => engine.id), name).toEqual(['pmd']);
        for (const name of ['song.mp3', 'song', 'm2', '.m2x', 'song.m26', 'notes.pmd']) expect(enginesFor(name), name).toEqual([]);
    });

    it('takes a file with an extension of its own without looking at it, even when it is nothing', () => {
        expect(chooseFmEngine('song.m2', new Uint8Array(0))?.id).toBe('pmd');
        expect(chooseFmEngine('SONG.MZ', textCorpus()[0].bytes)?.id).toBe('pmd');
    });

    it('takes a shared extension only when the row\'s sniff says the head is its format', () => {
        expect(chooseFmEngine('song.m', pmdSong())?.id).toBe('pmd');
        expect(chooseFmEngine('SONG.M', pmdSong())?.id).toBe('pmd');
        for (const { name, bytes } of textCorpus()) expect(chooseFmEngine('plot.m', bytes), name).toBeNull();
    });

    it('is a table: a row added to it is found by its extensions and its sniff, and the first that takes the file wins', () => {
        const flag = row({ id: 'flag', noticesId: 'flag', extensions: ['fl'], sharedExtensions: ['m'], sniff: (head) => head[0] === 0x46 });
        const rows = [FM_ENGINES[0], flag];
        expect(chooseFmEngine('x.fl', new Uint8Array(0), rows)?.id).toBe('flag');
        // .m is shared by two rows now (a test of the table only: the real table never lists an extension twice)
        expect(chooseFmEngine('x.m', Uint8Array.of(0x46, 0x00), rows)?.id).toBe('flag');
        expect(chooseFmEngine('x.m', pmdSong(), rows)?.id).toBe('pmd');
        expect(chooseFmEngine('x.m', Uint8Array.of(0x00, 0x00), rows)).toBeNull();
        expect(enginesFor('x.fl', rows).map((engine) => engine.id)).toEqual(['flag']);
        expect(claimedFmExtensions(rows).sort()).toEqual(['fl', 'm', 'm2', 'mz']);
    });

    it('gives one view for the life of the page: what `load` returns is the same object every time', async () => {
        const engine = FM_ENGINES[0];
        const [first, second] = await Promise.all([engine.load(), engine.load()]);
        expect(first).toBe(second);
        expect(await engine.load()).toBe(first);
        expect(first.id).toBe(engine.id);
    });

    it('lists the files a PMD song can name: the ADPCM bank, and two PCM banks of the PPZ8; nothing for PPS, which is not played', () => {
        const slots = FM_ENGINES[0].companionSlots;
        expect(slots.map((slot) => slot.slot)).toEqual([0, 1, 2]);
        expect(slots[0].extensions).toEqual(['PPC']);
        expect(slots[1].extensions).toEqual(['PZI', 'PVI']);
        expect(slots[2].extensions).toEqual(['PZI', 'PVI']);
        // the engine's own limits (wrapper.c FM98_PPC_MAX, FM98_BANK_MAX)
        expect(slots[0].maxBytes).toBe((1 << 18) + 0x800);
        expect(slots[1].maxBytes).toBe(4 * 1024 * 1024);
    });
});
