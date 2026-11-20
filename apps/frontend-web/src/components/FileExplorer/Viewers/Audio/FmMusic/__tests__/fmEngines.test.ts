import { describe, expect, it } from 'vitest';
import { FILE_KIND_EXTENSIONS } from '../../../../../../utils/fileExtensions';
import { ROM_SYSTEMS } from '../../../../../../utils/fileUtils';
import { chooseFmEngine, claimedFmExtensions, enginesFor, FM_ENGINES, KSS_DRIVERS_BUNDLED, sharedFmExtensions, type FmEngineRow } from '../fmEngines';
import { mdxSong, mdxTextCorpus } from './mdxSniffCorpus';
import { dmpFile, opmFile, tfiFile, y12File } from './voiceFileFixtures';
import { pmdSong, textCorpus } from './pmdSniffCorpus';

// The registry of the FM viewer: one row for each implementation (fm-music-viewer-2026-11-14.md §3.1). The viewer asks it which
// row takes a file; an engine (FMP, F3) is one more row and nothing else changes.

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
    it('has the PMD, FMP, GME, KSS, MDX, MUCOM88 MML, SysEx, register-log (VGM) and Furnace engines (Furnace twice: `.fur` and `.dmf`) and the four voice-file views (no engine: F11) (KSS twice: MoonBlaster\'s files have a row of their own; the SysEx voices twice: one row for each machine\'s banks), and nothing else yet', () => {
        // the order is the order the engines were added in, which a test does not hold: what is held is that these rows are there and no other
        expect(FM_ENGINES.map((engine) => engine.id).sort()).toEqual(['fmp', 'furnace-dmf', 'furnace-fur', 'gme', 'kss', 'kss-mbm', 'mdx', 'muc', 'pmd', 'syx-dx7', 'syx-tx81z', 'vgm', 'voice-dmp', 'voice-opm', 'voice-tfi', 'voice-y12']);
        const pmd = FM_ENGINES.find((engine) => engine.id === 'pmd')!;
        expect(pmd.noticesId).toBe('pmd');
        // .m2 is Macaulay2's source as much as PMD's, .mz and .m are shared too: every PMD extension is taken by the sniff
        expect(pmd.extensions).toEqual([]);
        expect(pmd.sharedExtensions).toEqual(['m', 'm2', 'mz']);
        expect(pmd.maxSongBytes).toBe(0xffff);
    });

    it('claims only extensions the kind table has under its own kinds', () => {
        for (const engine of FM_ENGINES) {
            for (const extension of engine.extensions) expect(FILE_KIND_EXTENSIONS.fmMusic as readonly string[], extension).toContain(extension);
            for (const extension of engine.sharedExtensions) expect(FILE_KIND_EXTENSIONS.fmMusicShared as readonly string[], extension).toContain(extension);
        }
    });

    it('has no extension of its own in two rows, none both exclusive and shared, and a shared one in two rows only when each says by its sniff which files are its own', () => {
        const seen = new Set<string>();
        for (const engine of FM_ENGINES) {
            for (const extension of engine.extensions) {
                expect(seen.has(extension), extension).toBe(false);
                seen.add(extension);
            }
        }
        const sharedBy = new Map<string, string[]>();
        for (const engine of FM_ENGINES) {
            for (const extension of engine.sharedExtensions) {
                expect(seen.has(extension), extension).toBe(false);
                sharedBy.set(extension, [...(sharedBy.get(extension) ?? []), engine.id]);
            }
        }
        for (const [extension, ids] of sharedBy) {
            if (ids.length > 1) {
                // `.syx`: the DX7's banks and the four-operator machines' banks: the same extension, two engines
                for (const id of ids) expect(FM_ENGINES.find((engine) => engine.id === id)?.sniff, `${extension} in ${id}`).toBeTypeOf('function');
            }
        }
        expect([...sharedBy].filter(([, ids]) => ids.length > 1)).toEqual([['syx', ['syx-dx7', 'syx-tx81z']]]);
    });

    it('does not claim what is not implemented or what is not its to claim', () => {
        const claimed = claimedFmExtensions();
        // (the logs of F5 are claimed now; .xgm is not played) and what other formats own (.pmd is a MikuMikuDance model, .pps a slide show)
        // (.mgs is claimed: MGSDRV is in the KSS engine. .mpk .mbm .opx .bgm are not: their drivers are not in the bundle)
        for (const extension of ['xgm', 'mpk', 'mbm', 'opx', 'bgm', 'pmd', 'pps', 'imf', 'ppc', 'pvi', 'pzi', 'p86', 'pdx']) {
            expect(claimed, extension).not.toContain(extension);
        }
        expect(claimed.sort()).toEqual(['ay', 'dmf', 'dmp', 'dro', 'fur', 'gbs', 'gym', 'hes', 'kss', 'm', 'm2', 'm26', 'm86', 'mdx', 'mgs', 'muc', 'mz', 'nsf', 'nsfe', 'opi', 'opm', 'ovi', 'ozi', 's98', 'sap', 'spc', 'syx', 'tfi', 'vgm', 'vgz', 'y12']);
        expect(sharedFmExtensions().sort()).toEqual(['dmf', 'dmp', 'fur', 'm', 'm2', 'mdx', 'muc', 'mz', 'opm', 'syx', 'tfi', 'y12']);
    });

    it('takes a voice file (F11) by its layout and nothing else of the same name', () => {
        const files: [string, Uint8Array, string][] = [['a.opm', opmFile(), 'voice-opm'], ['a.TFI', tfiFile(), 'voice-tfi'], ['a.dmp', dmpFile(), 'voice-dmp'], ['a.y12', y12File(), 'voice-y12']];
        for (const [name, head, id] of files) {
            expect(chooseFmEngine(name, head)?.id, name).toBe(id);
            expect(chooseFmEngine(name, new Uint8Array(head.length + 1)), `${name} of another length`).toBeNull();
        }
        // a Windows minidump and a text are not a preset, and a preset is not a `.tfi`
        expect(chooseFmEngine('crash.dmp', Uint8Array.from('MDMP\x93\xa7\x00\x00', (c) => c.charCodeAt(0)))).toBeNull();
        expect(chooseFmEngine('notes.opm', Uint8Array.from('open package manager', (c) => c.charCodeAt(0)))).toBeNull();
        expect(chooseFmEngine('a.tfi', dmpFile())).toBeNull();
    });

    it('gives the voice files a view that has no engine and plays nothing', async () => {
        for (const id of ['voice-opm', 'voice-tfi', 'voice-dmp', 'voice-y12']) {
            const view = await FM_ENGINES.find((engine) => engine.id === id)!.load();
            expect(view.voiceFile?.format).toBe(id.slice(6));
            expect(view.voiceBank).toBeUndefined();
            expect(() => view.createEnvironment()).toThrow();
            expect(await FM_ENGINES.find((engine) => engine.id === id)!.load()).toBe(view);
        }
    });

    it('gives the row for a file by its extension, in any case', () => {
        for (const name of ['song.m2', 'SONG.M2', 'a.b.Mz', 'song.m']) expect(enginesFor(name).map((engine) => engine.id), name).toEqual(['pmd']);
        for (const name of ['song.mp3', 'song', 'm2', '.m2x', 'notes.pmd', 'song.m27']) expect(enginesFor(name), name).toEqual([]);
        for (const name of ['song.opi', 'SONG.OVI', 'a.b.Ozi', 'song.m26', 'SONG.M86']) expect(enginesFor(name).map((engine) => engine.id), name).toEqual(['fmp']);
    });

    it('takes a file with an extension of its own without looking at it, even when it is nothing', () => {
        const own = row({ id: 'own', noticesId: 'own', extensions: ['own'] });
        expect(chooseFmEngine('song.own', new Uint8Array(0), [own])?.id).toBe('own');
        expect(chooseFmEngine('SONG.OWN', textCorpus()[0].bytes, [own])?.id).toBe('own');
    });

    it('gives FMP\'s files (.opi .ovi .ozi and PLAY6\'s .m26 .m86) to the FMP row without looking inside: the engine looks at the header', () => {
        for (const name of ['a.opi', 'a.OVI', 'a.ozi', 'a.m26', 'A.M86']) {
            expect(chooseFmEngine(name, new Uint8Array(0))?.id, name).toBe('fmp');
            expect(chooseFmEngine(name, textCorpus()[0].bytes)?.id, name).toBe('fmp');
        }
        const fmp = FM_ENGINES[1];
        expect(fmp.noticesId).toBe('fmp');
        expect(fmp.sniff).toBeUndefined();
        expect(fmp.sharedExtensions).toEqual([]);
        expect(fmp.maxSongBytes).toBe(0xffff);
    });

    it('takes a shared extension only when the row\'s sniff says the head is its format: .m, .m2 and .mz alike', () => {
        for (const name of ['song.m', 'SONG.M', 'song.m2', 'SONG.M2', 'song.mz', 'a.b.Mz']) expect(chooseFmEngine(name, pmdSong())?.id, name).toBe('pmd');
        for (const name of ['plot.m', 'ring.m2', 'x.mz']) {
            for (const { name: kind, bytes } of textCorpus()) expect(chooseFmEngine(name, bytes), `${name} ${kind}`).toBeNull();
        }
    });

    it('leaves the text of other formats that use .m2 to the text: Macaulay2 source', () => {
        const macaulay = new TextEncoder().encode('R = QQ[x,y,z]\nI = ideal(x^2 - y*z, x*y - z^2)\nres I\n');
        expect(chooseFmEngine('ring.m2', macaulay)).toBeNull();
        expect(chooseFmEngine('ring.M2', macaulay)).toBeNull();
    });

    it('takes .mdx only when the head is an MXDRV song (the other .mdx is Markdown with JSX), and gives the PDX it names as the one file a song can name', () => {
        const mdx = FM_ENGINES.find((engine) => engine.id === 'mdx')!;
        expect(mdx.noticesId).toBe('mdx');
        expect(mdx.extensions).toEqual([]);
        expect(mdx.sharedExtensions).toEqual(['mdx']);
        expect(mdx.maxSongBytes).toBe(1024 * 1024);
        for (const name of ['song.mdx', 'SONG.MDX', 'a.b.Mdx']) {
            expect(enginesFor(name).map((engine) => engine.id), name).toEqual(['mdx']);
            expect(chooseFmEngine(name, mdxSong({ pdx: 'DRUMS' }))?.id, name).toBe('mdx');
            expect(chooseFmEngine(name, pmdSong()), `${name} with a PMD song's head`).toBeNull();
            for (const { name: kind, bytes } of mdxTextCorpus()) expect(chooseFmEngine(name, bytes), `${name} ${kind}`).toBeNull();
        }
        // .pdx is a companion and is nobody's song
        expect(enginesFor('DRUMS.PDX')).toEqual([]);
        expect(mdx.companionSlots).toEqual([{ slot: 0, extensions: ['PDX'], maxBytes: 8 * 1024 * 1024 }]);
        // the engine's own limit (mdx/wrapper.c FM98_PDX_MAX)
        expect(mdx.companionSlots[0].maxBytes).toBe(8 * 1024 * 1024);
    });

    it('takes .muc only when the head is MUCOM88\'s MML (a text with tags and part lines: the other .muc files stay the text they are), and names no file', () => {
        const muc = FM_ENGINES.find((engine) => engine.id === 'muc')!;
        expect(muc.noticesId).toBe('muc');
        expect(muc.extensions).toEqual([]);
        expect(muc.sharedExtensions).toEqual(['muc']);
        expect(muc.maxSongBytes).toBe(256 * 1024);
        expect(muc.companionSlots).toEqual([]);
        const song = new TextEncoder().encode('#title x\nA t200 @1 o4 c\n');
        for (const name of ['song.muc', 'SONG.MUC', 'a.b.Muc']) {
            expect(enginesFor(name).map((engine) => engine.id), name).toEqual(['muc']);
            expect(chooseFmEngine(name, song)?.id, name).toBe('muc');
            expect(chooseFmEngine(name, pmdSong()), `${name} with a PMD song's head`).toBeNull();
            expect(chooseFmEngine(name, new TextEncoder().encode('# A heading\nsome prose, A t2 o3\n')), `${name} with prose`).toBeNull();
        }
        // the compiled song is nobody's yet
        expect(enginesFor('song.mub')).toEqual([]);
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
        for (const engine of FM_ENGINES) {
            const [first, second] = await Promise.all([engine.load(), engine.load()]);
            expect(first).toBe(second);
            // the two rows of Furnace (`.fur` and `.dmf`: the extension, `.dmf`, is shared with another format) have one view, as the two of the SysEx banks have two
            expect(first.id).toBe(engine.id.startsWith('furnace-') ? 'furnace' : engine.id);
        }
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

    it('lists the files an FMP song can name: the PVI of the ADPCM, and a bank of the PPZ8 (a PVI, or a PZI)', () => {
        const slots = FM_ENGINES[1].companionSlots;
        expect(slots.map((slot) => slot.slot)).toEqual([0, 1]);
        expect(slots[0].extensions).toEqual(['PVI']);
        expect(slots[1].extensions).toEqual(['PVI', 'PZI']);
        // the engine's own limits (fmp/wrapper.c FM98_PVI_MAX, FM98_BANK_MAX)
        expect(slots[0].maxBytes).toBe(0x210 + (1 << 18));
        expect(slots[1].maxBytes).toBe(4 * 1024 * 1024);
    });

    it('gives GME\'s seven formats to the GME row without looking inside, and none of them is a ROM or a shared extension', () => {
        const gme = FM_ENGINES.find((engine) => engine.id === 'gme');
        expect(gme?.noticesId).toBe('gme');
        expect(gme?.sharedExtensions).toEqual([]);
        expect(gme?.sniff).toBeUndefined();
        expect(gme?.companionSlots).toEqual([]);
        expect(gme?.maxSongBytes).toBe(4 * 1024 * 1024);
        for (const name of ['a.nsf', 'A.NSFE', 'a.hes', 'a.gbs', 'A.SPC', 'a.ay', 'a.sap']) {
            expect(chooseFmEngine(name, new Uint8Array(0))?.id, name).toBe('gme');
            expect(chooseFmEngine(name, textCorpus()[0].bytes)?.id, name).toBe('gme');
        }
        // .gbs is a Game Boy Sound file and .gb a Game Boy ROM (the emulator's): the extension is the whole of the difference, and the viewer takes only the first
        expect(chooseFmEngine('game.gb', new Uint8Array(0))).toBeNull();
        expect(chooseFmEngine('game.gbc', new Uint8Array(0))).toBeNull();
        expect(Object.keys(ROM_SYSTEMS)).not.toContain('gbs');
        for (const extension of gme?.extensions ?? []) expect(Object.keys(ROM_SYSTEMS), extension).not.toContain(extension);
    });
});

describe('the KSS rows', () => {
    const kss = FM_ENGINES.find((engine) => engine.id === 'kss')!;
    const mbm = FM_ENGINES.find((engine) => engine.id === 'kss-mbm')!;

    it('claim .kss and .mgs (MGSDRV is the one driver in the bundle: KSS_DRIVERS_BUNDLED), and none of the formats whose driver is not', () => {
        expect(KSS_DRIVERS_BUNDLED).toEqual({ mgs: true, mpk: false, opx: false, bgm: false, mbm: false });
        expect(kss.extensions).toEqual(['kss', 'mgs']);
        expect(kss.sharedExtensions).toEqual([]);
        expect(mbm.extensions).toEqual([]);
        expect(kss.noticesId).toBe('kss');
        expect(mbm.noticesId).toBe('kss');
        expect(kss.companionSlots).toEqual([]);
        // a .mbm song names the MBK, its bank of samples (the engine says the name; the file is the MBK's)
        expect(mbm.companionSlots).toEqual([{ slot: 0, extensions: ['MBK'], maxBytes: 0x8038 }]);
        expect(kss.maxSongBytes).toBe(0x20 + 0x10000 + 127 * 0x4000);
    });

    it('take a .kss and a .mgs file without looking at it, and leave .mpk .opx .mbm and a .bgm to their own handlers (the driver is not in the bundle)', () => {
        expect(chooseFmEngine('song.kss', new Uint8Array(0))?.id).toBe('kss');
        expect(chooseFmEngine('SONG.KSS', new Uint8Array(0))?.id).toBe('kss');
        expect(chooseFmEngine('song.mgs', new Uint8Array(0))?.id).toBe('kss');
        expect(chooseFmEngine('SONG.MGS', new Uint8Array(0))?.id).toBe('kss');
        for (const name of ['song.mpk', 'song.opx', 'song.mbm']) expect(chooseFmEngine(name, new Uint8Array(0))).toBeNull();
        expect(chooseFmEngine('song.bgm', new Uint8Array(100).fill(0xfe))).toBeNull();
        // a row that would claim them (the entries of KSS_DRIVERS_BUNDLED turned on) takes them: .bgm only by the sniff
        const row = { ...kss, sharedExtensions: ['bgm'] as const, extensions: ['kss', 'mgs', 'mpk', 'opx'] as const };
        expect(chooseFmEngine('song.bgm', new Uint8Array(100).fill(0xfe), [row])).toBeNull();
        expect(chooseFmEngine('song.bgm', new Uint8Array(100), [row])).toBeNull();
        expect(chooseFmEngine('song.mpk', new Uint8Array(0), [row])?.id).toBe('kss');
    });

    it('load a view of their own that the same module serves (the view is one object: a new one is a new engine to the player)', async () => {
        const [a, b] = await Promise.all([kss.load(), kss.load()]);
        expect(a).toBe(b);
        expect(a.id).toBe('kss');
        expect((await mbm.load()).id).toBe('kss-mbm');
    });
});
