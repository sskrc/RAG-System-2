/* The registry of the FM music viewer: one row for each implementation (fm-music-viewer-2026-11-14.md 3.1).

   A row says which files an engine takes (extensions of its own, and extensions it shares with other formats and takes
   when its sniff says the head is its format), how large a song it loads, which files a song may name and how they
   are looked for, and how to get its view (`FmEngineView`: the channels and how a block of state becomes a frame). The
   screen (FmMusicViewer) knows no format; Registry.tsx asks this table which files are the viewer's at all, and the
   source of a song (FmMusicSource) asks it which row takes the file. An engine is one row here, a view file, and the entry
   in the table of extensions: FMP (F3) was exactly that, and nothing else of the screen changed.

   This file is read by the registry on every page, so it imports nothing heavy: the view (with the Worker and the Worklet
   behind it) is loaded by `load()`, when a song is opened. The view is a constant of its own module, so every `load()` answers
   with the same object (a new one would be a new engine to the player, which ends the player and makes another). */

import { suffixesOf } from '../../../../../utils/fileExtensions';
import type { FmEngineView } from './fmView';
import { BGM_SONG_MAX, looksLikeMusica } from './kssSniff';
import { looksLikeMdx, MDX_SONG_MAX } from './mdxSniff';
import { looksLikeMuc, MUC_SONG_MAX } from './mucText';
import { looksLikePmd, PMD_SONG_MAX } from './pmdSniff';
import { looksLikeSyx, SYX_FILE_MAX } from './syxSniff';
import { furnaceKind, FURNACE_FILE_MAX } from './furnaceSniff';
import { DMP_FILE_MAX, looksLikeDmp, looksLikeOpm, looksLikeTfi, looksLikeY12, OPM_FILE_MAX, TFI_FILE_BYTES, Y12_FILE_BYTES } from './voiceFileSniff';

/** A file the song may name, and where the engine takes it (PMD: slot 0 the ADPCM bank, 1 and 2 the PPZ8's two PCM banks). */
export interface CompanionSlotRule {
    slot: number;
    /** The extensions to look for, in the order they are tried (`PZI` before `PVI`), in upper case: the case is tried both ways. */
    extensions: readonly string[];
    /** The largest file the engine takes in this slot; a larger one is not read. */
    maxBytes: number;
}

export interface FmEngineRow {
    id: string;
    /** The engine's name in the bundle's notices (`notices.json`, `engines[].id`): the "about this player" section reads it. */
    noticesId: string;
    /** Extensions no other format has: the row takes the file without looking inside it. Lower case. */
    extensions: readonly string[];
    /** Extensions other formats have too: the row takes the file when `sniff` says so. Lower case. */
    sharedExtensions: readonly string[];
    /** Whether the head of the file (its first 64 KiB) is this engine's format. Needed by a row with shared extensions. */
    sniff?(head: Uint8Array, filename: string): boolean;
    /** The largest song the engine loads; a larger file is not read. */
    maxSongBytes: number;
    companionSlots: readonly CompanionSlotRule[];
    load(): Promise<FmEngineView>;
}

/** The engines' own limits (apps/fm-audio/pmd/wrapper.c: FM98_PPC_MAX, FM98_BANK_MAX; apps/fm-audio/fmp/wrapper.c: FM98_PVI_MAX, FM98_SONG_MAX). */
const PPC_MAX_BYTES = (1 << 18) + 0x800;
const BANK_MAX_BYTES = 4 * 1024 * 1024;
const PVI_MAX_BYTES = 0x210 + (1 << 18);
const FMP_SONG_MAX = 0xffff;
/** apps/fm-audio/kss/wrapper.c FM98_SONG_MAX (a KSS file: the header, 64 KiB of initial data and 127 banks of 16 KiB) and FM98_MBK_SIZE. */
const KSS_SONG_MAX = 0x20 + 0x10000 + 127 * 0x4000;
const MBK_MAX_BYTES = 0x8038;

/**
 * Which of the drivers of the formats that go with one are in the bundle, by the extension of the songs. Of libkss's kss-drivers only MGSDRV is: its
 * authors let it be embedded unmodified with its credit shown (fm-music-viewer-f14b-2026-11-15.md; apps/fm-audio/kss/drivers/mgsdrv.h, the notices of the
 * bundle). The others (MPK, OPLLDriver's OPX, MuSICA's KINROU5 for .bgm, MoonBlaster's) are the property of their authors and no terms of theirs were
 * found (fm-music-viewer-f7-2026-11-15.md): a song of those formats is refused for want of its driver, so their extensions are not claimed and those
 * files open as they did. A driver goes in the bundle only with its terms; then its entry is true and the rows below take the files.
 */
type KssDriverExtension = 'mgs' | 'mpk' | 'opx' | 'bgm' | 'mbm';
export const KSS_DRIVERS_BUNDLED: Readonly<Record<KssDriverExtension, boolean>> = {
    mgs: true,
    mpk: false,
    opx: false,
    bgm: false,
    mbm: false,
};
const bundledAmong = (extensions: readonly KssDriverExtension[]): string[] => extensions.filter((extension) => KSS_DRIVERS_BUNDLED[extension]);
/** apps/fm-audio/mdx/wrapper.c FM98_PDX_MAX (the library's MDX_PDX_MAX_BYTES). */
const PDX_MAX_BYTES = 8 * 1024 * 1024;
/** GME's own limit (apps/fm-audio/gme/wrapper.cpp SONG_MAX): an NSF or a HES with all its banks is a megabyte or two. */
const GME_SONG_MAX = 4 * 1024 * 1024;
/** apps/fm-audio/vgm/song.h SONG_MAX: a VGM with the ROM images of its chips, or the VGZ of one. */
const VGM_SONG_MAX = 16 * 1024 * 1024;

export const FM_ENGINES: readonly FmEngineRow[] = [
    {
        id: 'pmd',
        noticesId: 'pmd',
        // .m26 and .m86 are not here: 98fmplayer reads them with FMP's driver (fm-music-viewer-f2a-2026-11-14.md), which is the FMP row.
        // None of PMD's extensions is its own: .m is MATLAB and Objective-C, .m2 is Macaulay2's source (a `.m2` file of text opened as a song
        // gave the error of a song that is not one, with no way to read it), and .mz is not PMD's alone. The compiler (MC) gives all three
        // the same header, so the sniff takes each of them (fm-music-viewer-f2d-2026-11-14.md).
        extensions: [],
        sharedExtensions: ['m', 'm2', 'mz'],
        sniff: (head) => looksLikePmd(head),
        maxSongBytes: PMD_SONG_MAX,
        companionSlots: [
            { slot: 0, extensions: ['PPC'], maxBytes: PPC_MAX_BYTES },
            { slot: 1, extensions: ['PZI', 'PVI'], maxBytes: BANK_MAX_BYTES },
            { slot: 2, extensions: ['PZI', 'PVI'], maxBytes: BANK_MAX_BYTES },
        ],
        load: () => import('./pmdEngineView').then((module) => module.default),
    },
    {
        id: 'fmp',
        noticesId: 'fmp',
        // FMP's files (.opi .ovi .ozi) and PLAY6's (.m26 .m86) have extensions of their own: the row takes them without looking inside (the
        // engine looks at the header and refuses what is not an FMP or PLAY6 file). 98fmplayer reads .m26 and .m86 with FMP's driver, and the
        // CC0 file of the reference port that is a .m86 is a PLAY6 file (fm-music-viewer-f2a-2026-11-14.md).
        extensions: ['opi', 'ovi', 'ozi', 'm26', 'm86'],
        sharedExtensions: [],
        maxSongBytes: FMP_SONG_MAX,
        // FMP names two files: the PVI of its ADPCM, and a PVI of the PPZ8 (98fmplayer's player takes only a PVI there; the engine takes a PZI as well)
        companionSlots: [
            { slot: 0, extensions: ['PVI'], maxBytes: PVI_MAX_BYTES },
            { slot: 1, extensions: ['PVI', 'PZI'], maxBytes: BANK_MAX_BYTES },
        ],
        load: () => import('./fmpEngineView').then((module) => module.default),
    },
    {
        id: 'kss',
        noticesId: 'kss',
        // .kss is a KSS file: the engine runs its Z80 code and needs no driver. .mgs .mpk .opx are the songs of MGSDRV, MPK and OPLLDriver: each is
        // laid over a driver; MGSDRV is in the engine (KSS_DRIVERS_BUNDLED), the others are not, and their extensions are claimed when theirs is.
        // .bgm is a name games gave to music of every format: the sniff takes what MuSICA's BSAVE file looks like (libkss's own test, ported:
        // kssSniff.ts), and it is claimed when KINROU5, which plays MuSICA's, is in the bundle.
        extensions: ['kss', ...bundledAmong(['mgs', 'mpk', 'opx'])],
        sharedExtensions: bundledAmong(['bgm']),
        sniff: (head) => looksLikeMusica(head),
        maxSongBytes: Math.max(KSS_SONG_MAX, BGM_SONG_MAX),
        companionSlots: [],
        load: () => import('./kssEngineView').then((module) => module.kssEngineView),
    },
    {
        id: 'kss-mbm',
        noticesId: 'kss',
        // MoonBlaster's songs have no mark inside (libkss: "undecidable"): the extension says it, and this row, whose Worker says so to the engine.
        // The song names the MBK, its bank of samples, in the 8 bytes at 0x140 (the engine says the name); the player looks for it next to the song.
        extensions: bundledAmong(['mbm']),
        sharedExtensions: [],
        maxSongBytes: KSS_SONG_MAX,
        companionSlots: [{ slot: 0, extensions: ['MBK'], maxBytes: MBK_MAX_BYTES }],
        load: () => import('./kssEngineView').then((module) => module.kssMbmEngineView),
    },
    {
        id: 'mdx',
        noticesId: 'mdx',
        // `.mdx` is also MDX (Markdown with JSX components): the row takes the file when the head is an MXDRV song (a 0x1a byte after the title and
        // the header laid out as the library reads it: mdxSniff.ts). `.pdx` is the song's PCM, named in its header: it is a companion, not a song.
        extensions: [],
        sharedExtensions: ['mdx'],
        sniff: (head) => looksLikeMdx(head),
        maxSongBytes: MDX_SONG_MAX,
        // the PDX the song names, by name, without its extension (the engine gives the name as the song wrote it: companions.ts looks for it in the cases)
        companionSlots: [{ slot: 0, extensions: ['PDX'], maxBytes: PDX_MAX_BYTES }],
        load: () => import('./mdxEngineView').then((module) => module.default),
    },
    {
        id: 'syx-dx7',
        noticesId: 'syx',
        // `.syx` is every MIDI System Exclusive file there is: the row takes the file when its first message is a voice dump of the DX7 (syxSniff.ts: `F0 43 0n`, any
        // channel, format 09 or the one-voice 00). It has voices and no song: the screen is the voice viewer (the view's `voiceBank`), and the keys are the notes.
        extensions: [],
        sharedExtensions: ['syx'],
        sniff: (head) => looksLikeSyx(head) === 'dx7',
        maxSongBytes: SYX_FILE_MAX,
        companionSlots: [],
        load: () => import('./syxEngineView').then((module) => module.dx7EngineView),
    },
    {
        id: 'syx-tx81z',
        noticesId: 'syx',
        // The same extension, a bulk dump of the four-operator machines (format 04: DX21, DX100, TX81Z, DX11): another synthesizer, another sample rate, another Worker.
        extensions: [],
        sharedExtensions: ['syx'],
        sniff: (head) => looksLikeSyx(head) === 'tx81z',
        maxSongBytes: SYX_FILE_MAX,
        companionSlots: [],
        load: () => import('./syxEngineView').then((module) => module.tx81zEngineView),
    },
    // The files of FM voices (F11): no engine, nothing is played; the screen reads the file (FmVoiceFileViewer). None of the four has a mark inside, so each is taken by the layout
    // its format fixes (voiceFileSniff.ts): `.dmp` is a Windows memory dump too, and a `.tfi` or `.y12` of another length is another file.
    {
        id: 'voice-opm',
        noticesId: 'voice-files',
        extensions: [],
        sharedExtensions: ['opm'],
        sniff: (head) => looksLikeOpm(head),
        maxSongBytes: OPM_FILE_MAX,
        companionSlots: [],
        load: () => import('./voiceFileView').then((module) => module.voiceFileViews.opm),
    },
    {
        id: 'voice-tfi',
        noticesId: 'voice-files',
        extensions: [],
        sharedExtensions: ['tfi'],
        sniff: (head) => looksLikeTfi(head),
        maxSongBytes: TFI_FILE_BYTES,
        companionSlots: [],
        load: () => import('./voiceFileView').then((module) => module.voiceFileViews.tfi),
    },
    {
        id: 'voice-dmp',
        noticesId: 'voice-files',
        extensions: [],
        sharedExtensions: ['dmp'],
        sniff: (head) => looksLikeDmp(head),
        maxSongBytes: DMP_FILE_MAX,
        companionSlots: [],
        load: () => import('./voiceFileView').then((module) => module.voiceFileViews.dmp),
    },
    {
        id: 'voice-y12',
        noticesId: 'voice-files',
        extensions: [],
        sharedExtensions: ['y12'],
        sniff: (head) => looksLikeY12(head),
        maxSongBytes: Y12_FILE_BYTES,
        companionSlots: [],
        load: () => import('./voiceFileView').then((module) => module.voiceFileViews.y12),
    },
    {
        id: 'muc',
        noticesId: 'muc',
        // `.muc` is MUCOM88's MML, and the extension of other text files too: the row takes the file when its head is MML (a known tag and a part line, or
        // several part lines: mucText.ts). What does not pass opens as the text it was. The song names a voice file (`#voice`) and an ADPCM file (`#pcm`), and
        // the engine reads neither (the notices say so): there are no companions.
        extensions: [],
        sharedExtensions: ['muc'],
        sniff: (head) => looksLikeMuc(head),
        maxSongBytes: MUC_SONG_MAX,
        companionSlots: [],
        load: () => import('./mucEngineView').then((module) => module.default),
    },
    {
        id: 'furnace-fur',
        noticesId: 'furnace',
        // `.fur` is Furnace's; it is taken by the module's mark, not by the name (furnaceSniff.ts): a module is a zlib stream, and the engine reads a dozen formats a
        // `.fur` file is not. Two rows for one engine (`.dmf` is the other: it is also X-Tracker's, which the tracker player plays), as `.syx` has two.
        extensions: [],
        sharedExtensions: ['fur'],
        sniff: (head) => furnaceKind(head) === 'fur',
        maxSongBytes: FURNACE_FILE_MAX,
        companionSlots: [],
        load: () => import('./furEngineView').then((module) => module.default),
    },
    {
        id: 'furnace-dmf',
        noticesId: 'furnace',
        // `.dmf` is DefleMask's and X-Tracker's (a module of the tracker player): the row takes the file when its unpacked head is DefleMask's mark.
        extensions: [],
        sharedExtensions: ['dmf'],
        sniff: (head) => furnaceKind(head) === 'dmf',
        maxSongBytes: FURNACE_FILE_MAX,
        companionSlots: [],
        load: () => import('./furEngineView').then((module) => module.default),
    },
    {
        id: 'gme',
        noticesId: 'gme',
        // The seven formats of Game_Music_Emu have extensions of their own (the kind table checked them against ROM_SYSTEMS, whose .gb is a
        // Game Boy ROM and not a .gbs, and against the other kinds): the row takes them without looking inside, and the engine looks at the
        // header (libgme's gme_identify_header) and refuses what is not one of the seven.
        extensions: ['nsf', 'nsfe', 'hes', 'gbs', 'spc', 'ay', 'sap'],
        sharedExtensions: [],
        maxSongBytes: GME_SONG_MAX,
        // the files name no other file (a playlist, .m3u, is not read)
        companionSlots: [],
        load: () => import('./gmeEngineView').then((module) => module.default),
    },
    {
        id: 'vgm',
        noticesId: 'vgm',
        // The five formats of register logs have extensions of their own (the kind table checked them: `.vgz` is a gzip with its own suffix, which the longest
        // suffix wins over `.gz`; `.dro` and `.gym` belong to no other kind). The engine looks at the file's own magic (a VGZ is told by the gzip's) and refuses
        // what is not one of them; a GYM has no magic, and the engine reads it as one when every byte is one of its commands.
        extensions: ['vgm', 'vgz', 's98', 'gym', 'dro'],
        sharedExtensions: [],
        maxSongBytes: VGM_SONG_MAX,
        // the files name no other file
        companionSlots: [],
        load: () => import('./vgmEngineView').then((module) => module.default),
    },
];

/** The rows that claim an extension of this file's name (longest suffix first, as the registry reads names). */
export function enginesFor(filename: string, rows: readonly FmEngineRow[] = FM_ENGINES): FmEngineRow[] {
    const suffixes = suffixesOf(filename);
    return rows.filter((row) => suffixes.some((suffix) => row.extensions.includes(suffix) || row.sharedExtensions.includes(suffix)));
}

/** The row that takes this file: a row with an extension of its own takes it; a shared extension needs the row's sniff to pass on the head. */
export function chooseFmEngine(filename: string, head: Uint8Array, rows: readonly FmEngineRow[] = FM_ENGINES): FmEngineRow | null {
    const suffixes = suffixesOf(filename);
    for (const row of rows) {
        if (suffixes.some((suffix) => row.extensions.includes(suffix))) return row;
        if (suffixes.some((suffix) => row.sharedExtensions.includes(suffix)) && row.sniff?.(head, filename)) return row;
    }
    return null;
}

/** Every extension a row claims. The registry's `test` is this, so that the kind table's other FM extensions (not yet implemented) stay with the built-in bodies. */
export function claimedFmExtensions(rows: readonly FmEngineRow[] = FM_ENGINES): string[] {
    return [...new Set(rows.flatMap((row) => [...row.extensions, ...row.sharedExtensions]))];
}

/** The extensions the registry has to look at the head for. */
export function sharedFmExtensions(rows: readonly FmEngineRow[] = FM_ENGINES): string[] {
    return [...new Set(rows.flatMap((row) => row.sharedExtensions))];
}
