import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    VIEWER_REGISTRY,
    chooseViewer,
    viewerCandidates,
    viewerExtensionCoverage,
} from '../Registry';
import type { RichMetadata } from '../../richMetadata';
import type { PreviewOpenAt, PreviewViewerContext } from '../../Preview/previewTypes';
import { FILE_KIND_EXTENSIONS } from '../../../../utils/fileExtensions';
import { mdxSong, mdxTextCorpus } from '../Audio/FmMusic/__tests__/mdxSniffCorpus';
import { pmdSong, textCorpus } from '../Audio/FmMusic/__tests__/pmdSniffCorpus';
import { SNIFF_TESTS } from '../sniffTests';
import { loadSniffTests, sniffTests } from '../sniffLoader';

/** Before the sniffs are read, a file that has to be looked at waits, its head in hand or not. */
const beforeTheSniffs = sniffTests() === null ? chooseViewer('scan.asc', null, new Uint8Array(8)).kind : 'already read';
await loadSniffTests();

/** The first viewer a name claims, before any head is read; as a folder, which is what the rows that read a folder by its name (`folderOnly`) take. */
const findViewer = (filename: string, richMetadata?: RichMetadata | null) =>
    viewerCandidates(filename, richMetadata, true)[0] ?? null;
const text = (value: string) => new TextEncoder().encode(value);
/** The viewer `chooseViewer` settles on for this head, or null for the built-in bodies. */
const chosen = (filename: string, head: Uint8Array) => {
    const choice = chooseViewer(filename, null, head);
    return choice.kind === 'viewer' ? choice.viewer.id : null;
};

/**
 * The registry resolves by an index of names and suffixes instead of scanning
 * every predicate. That is only safe while every `extensions` declaration is at
 * least as wide as the `test` it guards: a declaration that is too narrow
 * would make one format silently open in the wrong viewer, which is the
 * regression that kept this index from being built earlier.
 *
 * These tests re-derive the answer the old linear scan would have given and
 * require the indexed one to match, for every extension either side knows
 * about.
 */

const linearScan = (filename: string, richMetadata?: RichMetadata | null) =>
    VIEWER_REGISTRY.find((viewer) => viewer.test(filename, richMetadata)) ?? null;

describe('viewer registry index', () => {
    it('agrees with a full scan for every known extension', () => {
        const mismatches: string[] = [];
        for (const extension of viewerExtensionCoverage()) {
            const filename = `sample.${extension}`;
            const indexed = findViewer(filename)?.id ?? null;
            const scanned = linearScan(filename)?.id ?? null;
            if (indexed !== scanned) {
                mismatches.push(`${extension}: indexed=${indexed} scan=${scanned}`);
            }
        }
        expect(mismatches).toEqual([]);
    });

    it('agrees with a full scan for the compound suffixes', () => {
        const names = [
            'a.tar.gz',
            'a.tar.bz2',
            'brain.nii.gz',
            'book.fb2.zip',
            'm.onnx.data',
            'm.ort.onnx',
            'm.safetensors.index.json',
            'm.bin.index.json',
            'weights/pytorch_model.bin',
            'export/serialized_exported_program.json',
        ];
        for (const name of names) {
            expect(findViewer(name)?.id ?? null).toBe(linearScan(name)?.id ?? null);
        }
    });

    it('agrees with a full scan when rich metadata decides', () => {
        // `.webm` goes to the audio viewer when the file has no video stream
        // and to the video player otherwise — the one case that made a pure
        // extension table insufficient. Without metadata its head decides
        // (`audio-analysis-webm`, webm-audio-only-2026-12-15.md).
        const audioOnly = { streams: [{ codec_type: 'audio' }] };
        const withVideo = { streams: [{ codec_type: 'video' }, { codec_type: 'audio' }] };

        for (const meta of [undefined, audioOnly, withVideo]) {
            expect(findViewer('clip.webm', meta)?.id ?? null).toBe(
                linearScan('clip.webm', meta)?.id ?? null
            );
        }
    });

    it('opens .nii.gz as a NIfTI volume, not a single gzipped file', () => {
        expect(findViewer('brain.nii.gz')?.id).toBe('nifti');
        expect(findViewer('notes.txt.gz')?.id).toBe('gzip');
    });

    it('asks the longest suffix first, and the whole name before that', () => {
        expect(findViewer('book.fb2.zip')?.id).toBe('ebook');
        expect(findViewer('photos.zip')?.id).not.toBe('ebook');
        expect(findViewer('weights/pytorch_model.bin')?.id).toBe('netron');
        expect(findViewer('m.safetensors.index.json')?.id).toBe('netron');
        // Netron used to declare every .json, .bin and .data for these names.
        // A plain .json is Lottie's or Vega's only by its head: package.json is neither.
        expect(chosen('package.json', text('{"name":"x","version":"1.0.0"}'))).toBeNull();
        expect(findViewer('firmware.bin')?.id).not.toBe('netron');
    });

    it('lets the head tell a GenBank .gb from a Game Boy ROM', () => {
        // Claiming .gb outright would outrank the emulator, which the overlay
        // only reaches when no viewer takes the file.
        expect(chooseViewer('cartridge.gb', null, null)).toEqual({ kind: 'needs-head' });
        const rom = new Uint8Array(0x150);
        rom.set([0xce, 0xed, 0x66, 0x66, 0xcc, 0x0d, 0x00, 0x0b], 0x104);
        expect(chosen('cartridge.gb', rom)).toBeNull();
        expect(chosen('plasmid.gb', text('LOCUS       pUC19   2686 bp    DNA     circular\n'))).toBe('sequence');
        // The other sequence extensions are taken without looking.
        expect(chooseViewer('plasmid.gbk', null, null)).toMatchObject({ kind: 'viewer', viewer: { id: 'sequence' } });
        expect(findViewer('cartridge.gbc')).toBeNull();
    });

    // chat-attachment-viewer-2026-11-24.md: a viewer that reads the server's
    // routes of an explorer's file is not offered a file with only its bytes.
    it('passes over the viewers that need the server for a file with only its bytes', () => {
        expect(chooseViewer('report.docx', null, null)).toMatchObject({ kind: 'viewer', viewer: { id: 'office' } });
        expect(chooseViewer('report.docx', null, null, { bytesOnly: true })).toEqual({ kind: 'none' });
        expect(chooseViewer('app.sqlite', null, null, { bytesOnly: true })).toEqual({ kind: 'none' });
        expect(chooseViewer('paper.pdf', null, null, { bytesOnly: true })).toMatchObject({ kind: 'viewer', viewer: { id: 'pdf' } });
    });

    // A conversation's Office file is served to Collabora by its owner (chat-attachment-office-2026-11-30.md).
    it('offers a file with only its bytes to a viewer its owner serves it to', () => {
        expect(chooseViewer('slides.pptx', null, null, { bytesOnly: true, served: ['office'] })).toMatchObject({ kind: 'viewer', viewer: { id: 'office' } });
        expect(chooseViewer('app.sqlite', null, null, { bytesOnly: true, served: ['office'] })).toEqual({ kind: 'none' });
    });

    it('returns nothing for a file no viewer claims', () => {
        expect(findViewer('notes.zzzz')).toBeNull();
        expect(findViewer('noextension')).toBeNull();
    });

    it('gives every viewer a unique id', () => {
        const ids = VIEWER_REGISTRY.map((viewer) => viewer.id);
        expect(ids.length).toBe(new Set(ids).size);
    });

    it('reports which viewers share an extension, so overlaps stay deliberate', () => {
        // Overlap is legal — registry order decides — but it should never be
        // a surprise. This pins the set that exists today.
        const byExtension = new Map<string, string[]>();
        for (const viewer of VIEWER_REGISTRY) {
            for (const extension of new Set(viewer.extensions)) {
                byExtension.set(extension, [...(byExtension.get(extension) ?? []), viewer.id]);
            }
        }
        const shared = [...byExtension.entries()]
            .filter(([, ids]) => ids.length > 1)
            .map(([extension, ids]) => `${extension}: ${ids.join(' > ')}`)
            .sort();

        expect(shared).toMatchInlineSnapshot(`
          [
            "3ds: game-data > 3d",
            "abc: abc-score > dcc",
            "amf: amf3d > tracker",
            "asc: circuit-doc > automotive > demgrid > secureData",
            "ase: retro-image > palette",
            "atr: edf > retro-archive",
            "bdf: glyph-font > edf > 3d",
            "brd: eda-ecad > eda-xschem",
            "bw: genomics-track > retro-image",
            "ccs: cevioTalk > vocaloid",
            "dmf: fm-music > tracker",
            "dmp: devForensic > fm-music",
            "gbr: brush-tip > gerber-layer",
            "gbs: gerber-layer > fm-music",
            "gdf: edf > network-graph",
            "gml: network-graph > geomap",
            "gpx: guitar-pro > geomap",
            "h5: hdf5 > netron",
            "hd5: hdf5 > netron",
            "hdf5: hdf5 > netron",
            "img: archive-listing > v86",
            "iso: archive-listing > v86",
            "json: lottie > vega",
            "key: embedded-image > certificate",
            "las: signalPlot > earthSci",
            "lbr: eda-ecad > eda-xschem",
            "lib: eda-ecad > eda-xschem",
            "mat: hdf5 > data-model",
            "mdf: signalPlot > archive-listing",
            "mdl: industrial > source-asset > vensim",
            "mid: earthSci > midi",
            "mod: industrial > tracker",
            "nc4: hdf5 > earthSci",
            "nc: hdf5 > molecule-sim > earthSci > gcode",
            "net: eda-ecad > eda-xschem",
            "nex: edf > phylogeny",
            "pal: palette > tile-graphics",
            "pdb: devForensic > doc-format > molecule",
            "pmd: pmd-song > mmd",
            "pts: audio-project > earthSci",
            "ptx: audio-project > earthSci",
            "rst: cae2d > docMarkup",
            "sav: dataTable > game-data",
            "sch: eda-ecad > eda-xschem",
            "scn: game-report > microscopy",
            "sdf: circuit-doc > robotModel > molecule",
            "set: hdf5 > edf",
            "smi: chemDrawing > caption",
            "spc: signalPlot > fm-music",
            "sto: motionCapture > msa-alignment",
            "sym: eda-ecad > eda-xschem",
            "tap: circuit-doc > testReport",
            "trc: motionCapture > signalPlot > automotive",
            "wav: audio-project > audio-analysis",
            "webm: audio-analysis > audio-analysis-webm",
            "x3d: x3d > 3d",
            "xdf: edf > retro-archive",
            "xml: geomap > musicxml",
            "xtc: game-data > molecule-sim",
          ]
        `);
    });
});

// architecture-review-viewer-sniff-2026-10-18.md: a viewer whose extensions
// other formats share looks at the head; one that does not is taken without
// reading anything.
describe('what reads the head', () => {
    const before = (filename: string) => chooseViewer(filename, null, null).kind;

    it('reads it only where a viewer has to look', () => {
        expect(before('pom.xml')).toBe('needs-head');
        expect(before('design.sch')).toBe('needs-head');
        expect(before('spice.lib')).toBe('needs-head');
        expect(before('Player.prefab.meta')).toBe('needs-head');
        expect(before('cartridge.gb')).toBe('needs-head');
        // Collabora and MhtmlPreview read the file themselves.
        expect(before('table.csv')).toBe('viewer');
        expect(before('saved.mhtml')).toBe('viewer');
        expect(before('score.musicxml')).toBe('viewer');
        expect(before('song.abc')).toBe('needs-head');
        expect(before('model.onnx')).toBe('viewer');
        expect(before('graph.pbtxt')).toBe('viewer');
        expect(before('board.kicad_pcb')).toBe('viewer');
        expect(before('notes.txt')).toBe('none');
    });
});

// PA-190: `.xml` is claimed by the MusicXML viewer by extension, but only a
// score should stay there; pom.xml and config files go to the text editor.
describe('a .xml file', () => {
    it('keeps a score in the MusicXML viewer', () => {
        const score = '<?xml version="1.0"?>\n<!DOCTYPE score-partwise>\n<score-partwise version="4.0"><part-list/></score-partwise>';
        expect(chosen('song.xml', text(score))).toBe('musicxml');
        expect(chosen('song.xml', text('<score-timewise version="3.1"/>'))).toBe('musicxml');
    });

    it('hands any other XML on', () => {
        const pom = '<?xml version="1.0"?>\n<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion></project>';
        expect(chosen('pom.xml', text(pom))).toBeNull();
        // Only an element counts, not the word in a comment or attribute.
        expect(chosen('config.xml', text('<config note="score-partwise"/>'))).toBeNull();
    });
});

// yue2-music-backends-2026-10-29.md §6: `.abc` is a score in ABC notation or
// Alembic (a binary 3D scene); only a score opens in the score viewer.
describe('a .abc file', () => {
    const score = 'X:1\nT:\nM:4/4\nL:1/16\nQ:1/4=96\nK:C\n';

    it('opens a score in the score viewer, with the request it was made with before it', () => {
        expect(chosen('song.abc', text(score))).toBe('abc-score');
        expect(chosen('song.abc', text(`% rag-music engine: music-gen\n% rag-music seed: 7\n${score}`))).toBe('abc-score');
    });

    it('hands Alembic on to the DCC viewer, and other text on', () => {
        const ogawa = new Uint8Array([0x4f, 0x67, 0x61, 0x77, 0x61, 0xff, 0x00, 0x00, 0x0a, 0x58, 0x3a, 0x31]);
        expect(chosen('scene.abc', ogawa)).toBe('dcc');
        expect(chosen('notes.abc', text('shopping list\nsee X:1 later\n'))).toBeNull();
    });
});

// chat-features-2026-10-22.md F4: `.ccs` is a CeVIO song or a CeVIO talk;
// the head tells. `.ccst` is a talk track and is taken without looking.
describe('a .ccs file', () => {
    it('opens a talk project as the talk, and a song (or anything else) as the song', () => {
        expect(chosen('talk.ccs', text('<Scenario><Units><Unit Category="TextVocal" Text="あ"/></Units></Scenario>'))).toBe('cevioTalk');
        expect(chosen('song.ccs', text('<Scenario><Units><Unit Category="SingerSong"/></Units></Scenario>'))).toBe('vocaloid');
        expect(chosen('both.ccs', text('<Scenario><Unit Category="SingerSong"/><Unit Category="TextVocal" Text="あ"/></Scenario>'))).toBe('vocaloid');
        expect(chosen('track.ccst', text('<Tracks/>'))).toBe('cevioTalk');
    });
});

// PA-270: `.meta` is a TensorFlow MetaGraph (binary) or a Unity asset's
// sidecar (YAML). The Unity ones used to open in Netron by extension.
describe('a .meta file', () => {
    it('hands Unity YAML on to the text editor', () => {
        const unity = 'fileFormatVersion: 2\nguid: 0123456789abcdef0123456789abcdef\nPrefabImporter:\n  externalObjects: {}\n';
        expect(chosen('Player.prefab.meta', text(unity))).toBeNull();
        expect(chosen('x.meta', text('\uFEFF%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n'))).toBeNull();
    });

    it('keeps a TensorFlow MetaGraph in Netron, binary or text', () => {
        expect(chosen('model.ckpt.meta', new Uint8Array([0x0a, 0x8f, 0x03, 0x0a, 0x0c, 0x00, 0x01]))).toBe('netron');
        expect(chosen('model.ckpt.meta', text('meta_info_def {\n  stripped_op_list {\n'))).toBe('netron');
    });
});

// The `.sch` / `.lib` family: KiCad, EAGLE, xschem, or none of them.
describe('a shared EDA extension', () => {
    it('picks the viewer by the head, and leaves the rest to the text editor', () => {
        expect(chosen('board.sch', text('(kicad_sch (version 20230121) (generator eeschema)\n'))).toBe('eda-ecad');
        expect(chosen('board.sch', text('EESchema Schematic File Version 4\n'))).toBe('eda-ecad');
        expect(chosen('board.brd', text('<?xml version="1.0"?>\n<eagle version="9.6.2">\n'))).toBe('eda-ecad');
        const eagleBin = new Uint8Array(48);
        eagleBin[0] = 0x10;
        expect(chosen('old.brd', eagleBin)).toBe('eda-ecad');
        expect(chosen('inv.sch', text('v {xschem version=3.4.5 file_version=1.2}\nN 0 0 10 0 {lab=A}\n'))).toBe('eda-xschem');
        expect(chosen('models.lib', text('* SPICE model library\n.model D1N4148 D(Is=2.52n)\n'))).toBeNull();
    });
});

// fm-music-viewer-2026-11-14.md F1, F2d: the FM-music extensions are in the kind table (all of those to be implemented), and the viewer named
// fm-music takes the ones an engine of Audio/FmMusic/fmEngines.ts takes; the others open as they did (the downloads and the built-in bodies).
describe('FM music extensions', () => {
    const MATLAB = text('% plot\nx = linspace(0, 1);\nplot(x, sin(x));\n');

    it('are taken by no viewer except one named fm-music', () => {
        const claimed: string[] = [];
        for (const extension of [...FILE_KIND_EXTENSIONS.fmMusic, ...FILE_KIND_EXTENSIONS.fmMusicShared]) {
            for (const viewer of viewerCandidates(`song.${extension}`)) {
                // `.spc` is also GRAMS' spectrum: signalPlot takes it only when its sniff says so, and an SNES file goes on to fm-music; `.gbs` likewise for gerber-layer (Gerber text only); `.dmp` is devForensic's when the head is a minidump (Q13)
                if (viewer.id !== 'fm-music' && !(extension === 'dmf' && viewer.id === 'tracker') && !(extension === 'spc' && viewer.id === 'signalPlot') && !(extension === 'gbs' && viewer.id === 'gerber-layer') && !(extension === 'dmp' && viewer.id === 'devForensic')) claimed.push(`${extension}:${viewer.id}`);
            }
        }
        expect(claimed).toEqual([]);
    });

    it('are the fm-music row\'s, which declares every one of the kind table\'s and takes only the ones with an engine', () => {
        const row = VIEWER_REGISTRY.filter((viewer) => viewer.id === 'fm-music');
        expect(row).toHaveLength(1);
        expect([...row[0].extensions].sort()).toEqual([...new Set([...FILE_KIND_EXTENSIONS.fmMusic, ...FILE_KIND_EXTENSIONS.fmMusicShared])].sort());
        const taken = [...FILE_KIND_EXTENSIONS.fmMusic, ...FILE_KIND_EXTENSIONS.fmMusicShared].filter((extension) => viewerCandidates(`song.${extension}`).some((viewer) => viewer.id === 'fm-music'));
        expect(taken.sort()).toEqual(['ay', 'dmf', 'dmp', 'dro', 'fur', 'gbs', 'gym', 'hes', 'kss', 'm', 'm2', 'm26', 'm86', 'mdx', 'mgs', 'muc', 'mz', 'nsf', 'nsfe', 'opi', 'opm', 'ovi', 'ozi', 's98', 'sap', 'spc', 'syx', 'tfi', 'vgm', 'vgz', 'y12']);
        // what is declared and not taken is declared for the extensions not yet implemented, and they open as before
        for (const extension of ['xgm', 'mbm']) expect(viewerCandidates(`song.${extension}`), extension).toEqual([]);
        expect(viewerExtensionCoverage()).toEqual(expect.arrayContaining(['m', 'm2', 'mz', 'm26', 'vgm']));
    });

    it('open FMP\'s files (.opi .ovi .ozi, and PLAY6\'s .m26 .m86) in the fm-music viewer without the head: the extensions are the engine\'s own', () => {
        for (const filename of ['a.opi', 'A.OVI', 'a.ozi', 'a.m26', 'A.M86']) {
            expect(chooseViewer(filename, null, null), filename).toMatchObject({ kind: 'viewer', viewer: { id: 'fm-music' } });
            expect(chooseViewer(filename, null, MATLAB), filename).toMatchObject({ kind: 'viewer', viewer: { id: 'fm-music' } });
        }
    });

    it('open as PMD songs when the head is a PMD song: .m, .m2 and .mz alike (each has to see the head first)', () => {
        for (const filename of ['LOFI3.M2', 'song.mz', 'song.m', 'SONG.M']) {
            expect(chooseViewer(filename, null, null), filename).toEqual({ kind: 'needs-head' });
            expect(chooseViewer(filename, null, pmdSong()), filename).toMatchObject({ kind: 'viewer', viewer: { id: 'fm-music' } });
        }
    });

    it('leave .m2 with Macaulay2 source, and .mz and .m with any text, opening as text', () => {
        const macaulay = text('R = QQ[x,y,z]\nI = ideal(x^2 - y*z)\n');
        for (const filename of ['ring.m2', 'Ring.M2', 'x.mz', 'plot.m']) {
            expect(chooseViewer(filename, null, macaulay), filename).toEqual({ kind: 'none' });
            expect(chosen(filename, new Uint8Array(0)), filename).toBeNull();
        }
    });

    it('open as MDX songs when the head is an MXDRV song (each has to see the head first), and leave Markdown with JSX, which is the other .mdx, opening as text', () => {
        for (const filename of ['song.mdx', 'SONG.MDX']) {
            expect(chooseViewer(filename, null, null), filename).toEqual({ kind: 'needs-head' });
            expect(chooseViewer(filename, null, mdxSong({ pdx: 'DRUMS' })), filename).toMatchObject({ kind: 'viewer', viewer: { id: 'fm-music' } });
            for (const { name, bytes } of mdxTextCorpus()) expect(chooseViewer(filename, null, bytes).kind, `${filename}: ${name}`).toBe('none');
        }
        // the PDX that goes with a song is not a song of its own
        expect(viewerCandidates('DRUMS.PDX').some((viewer) => viewer.id === 'fm-music')).toBe(false);
    });

    it('leave .m with a text head, and .mdx and .syx with theirs, opening as before', () => {
        expect(chooseViewer('plot.m', null, MATLAB)).toEqual({ kind: 'none' });
        for (const { name, bytes } of textCorpus()) expect(chooseViewer('plot.m', null, bytes).kind, name).toBe('none');
        for (const filename of ['page.mdx', 'bank.syx']) {
            expect(chooseViewer(filename, null, text('x = 1;\n')).kind).toBe('none');
        }
    });

    it('does not take the extensions that belong to other formats', () => {
        for (const filename of ['model.pmd', 'slides.pps', 'bank.ppc', 'bank.pzi', 'bank.pvi', 'tracks.imf']) {
            expect(viewerCandidates(filename).some((viewer) => viewer.id === 'fm-music'), filename).toBe(false);
        }
    });
});

/**
 * What a row says it takes of `PreviewOpenAt` (`takes`) is what its `props`
 * reads of it: the chat's `view_file` tells the model which of `page`,
 * `seconds` and `view` the viewer used by `takes`
 * (chat-view-file-as-image-2026-12-01.md). A row whose props change with a key
 * takes it; a row that declares a key its props never read does not.
 */
describe('what a viewer takes of where to open it', () => {
    const context = (openAt: PreviewOpenAt): PreviewViewerContext => ({
        actualFileUuid: 'u',
        actualFilename: 'f',
        fileSizeBytes: 0,
        isShareMode: false,
        readOnly: true,
        setIsDirty: () => {},
        registerSaveHandler: () => () => {},
        openAt,
    });
    const values: Required<Pick<PreviewOpenAt, 'page' | 'seconds' | 'view'>> = { page: 3, seconds: 7, view: 'top' };

    it('is declared exactly when the props read it', () => {
        const wrong: string[] = [];
        for (const viewer of VIEWER_REGISTRY) {
            // A row that hands the whole context on (the gzip wrapper, to its payload's
            // viewer) takes what that viewer takes.
            const probe = context({});
            if (Object.values(viewer.props(probe)).includes(probe)) continue;
            for (const key of ['page', 'seconds', 'view'] as const) {
                const without = JSON.stringify(viewer.props(context({})));
                const withKey = JSON.stringify(viewer.props(context({ [key]: values[key] })));
                const reads = without !== withKey;
                const declared = (viewer.takes ?? []).includes(key);
                if (reads !== declared) wrong.push(`${viewer.id}: ${key} ${reads ? 'read but not declared' : 'declared but not read'}`);
            }
        }
        expect(wrong).toEqual([]);
    });

    // chat-view-file-as-image-remaining-2026-12-01.md R1: a DICOM opens at the slice asked, as a page.
    it('is the slice of a DICOM, asked as a page', () => {
        const dicom = VIEWER_REGISTRY.find((viewer) => viewer.id === 'dicom');
        expect(dicom?.takes).toEqual(['page']);
        expect(dicom?.props(context({ page: 4 }))).toEqual({ slice: 4 });
    });
});

describe('the sniffs, read apart from the table', () => {
    it('has one for each row that looks at the head, and no other', () => {
        const rows = VIEWER_REGISTRY.filter((viewer) => viewer.sniff).map((viewer) => viewer.id);
        expect(Object.keys(SNIFF_TESTS).sort()).toEqual(rows.sort());
    });

    it('is waited for by a file that has to be looked at', () => {
        expect(beforeTheSniffs).toBe('needs-head');
    });

    // The parsers were 70% of what opening any file read (performance-2026-12-26.md).
    it('leaves the parsers out of the table', () => {
        const source = readFileSync(new URL('../Registry.tsx', import.meta.url), 'utf8');
        const eager = [...source.matchAll(/^(?:import|\}) .*from '(\.\/(?:Specialized|Image|Audio|Code|Video)\/[^']+)';/gm)].map((m) => m[1]);
        expect(eager).toEqual(['./Audio/FmMusic/fmEngines']);
    });
});
