import { describe, expect, it } from 'vitest';
import {
    VIEWER_REGISTRY,
    findViewer,
    resolveViewerProps,
    viewerExtensionCoverage,
} from '../Registry';
import { needsPreviewText } from '../../utils/previewText';
import type { RichMetadata } from '../../richMetadata';

/**
 * The registry resolves by an extension index now instead of scanning all 56
 * predicates. That is only safe while every `extensions` declaration is at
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
        // extension table insufficient.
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

    it('sends .gb to the dispatcher that tells GenBank from a Game Boy ROM', () => {
        // A registry entry claiming .gb outright would outrank the emulator,
        // which the overlay only reaches when no viewer matches.
        expect(findViewer('cartridge.gb')?.id).toBe('gb-dispatch');
        expect(findViewer('plasmid.gbk')?.id).toBe('sequence');
        expect(findViewer('cartridge.gbc')).toBeNull();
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
            for (const extension of new Set(viewer.extensions ?? [])) {
                byExtension.set(extension, [...(byExtension.get(extension) ?? []), viewer.id]);
            }
        }
        const shared = [...byExtension.entries()]
            .filter(([, ids]) => ids.length > 1)
            .map(([extension, ids]) => `${extension}: ${ids.join(' > ')}`)
            .sort();

        expect(shared).toMatchInlineSnapshot(`
          [
            "gz: nifti > gzip",
            "meta: netron-meta > netron",
            "ogg: audio-analysis > video-native",
            "webm: audio-analysis > video-native",
            "x3d: x3d > 3d",
          ]
        `);
    });
});

// PA-190: `.xml` is claimed by the MusicXML viewer by extension, but only a
// score should stay there; pom.xml and config files go to the text editor.
describe('a viewer that also reads the text', () => {
    const musicxml = findViewer('song.xml');

    it('keeps a score in the MusicXML viewer', () => {
        expect(musicxml?.id).toBe('musicxml');
        const score = '<?xml version="1.0"?>\n<!DOCTYPE score-partwise>\n<score-partwise version="4.0"><part-list/></score-partwise>';
        expect(musicxml?.acceptsText?.(score, 'song.xml')).toBe(true);
        expect(musicxml?.acceptsText?.('<score-timewise version="3.1"/>', 'song.xml')).toBe(true);
    });

    it('hands any other XML on', () => {
        const pom = '<?xml version="1.0"?>\n<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion></project>';
        expect(musicxml?.acceptsText?.(pom, 'pom.xml')).toBe(false);
        // Only an element counts, not the word in a comment or attribute.
        expect(musicxml?.acceptsText?.('<config note="score-partwise"/>', 'config.xml')).toBe(false);
    });
});

// PA-270: `.meta` is a TensorFlow MetaGraph (binary) or a Unity asset's
// sidecar (YAML). The Unity ones used to open in Netron by extension.
describe('a .meta file', () => {
    const meta = findViewer('Player.prefab.meta');

    it('is claimed by Netron only after its text is seen', () => {
        expect(meta?.id).toBe('netron-meta');
        expect(meta?.acceptsText).toBeTypeOf('function');
        // The overlay reads the head for it, and for no other model file.
        expect(needsPreviewText('Player.prefab.meta', true, Boolean(meta?.acceptsText))).toBe(true);
        const onnx = findViewer('model.onnx');
        expect(needsPreviewText('model.onnx', true, Boolean(onnx?.acceptsText))).toBe(false);
        const pbtxt = findViewer('graph.pbtxt');
        expect(needsPreviewText('graph.pbtxt', true, Boolean(pbtxt?.acceptsText))).toBe(false);
    });

    it('hands Unity YAML on to the text editor', () => {
        const unity = 'fileFormatVersion: 2\nguid: 0123456789abcdef0123456789abcdef\nPrefabImporter:\n  externalObjects: {}\n';
        expect(meta?.acceptsText?.(unity, 'Player.prefab.meta')).toBe(false);
        expect(meta?.acceptsText?.('\uFEFF%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n', 'x.meta')).toBe(false);
    });

    it('keeps a TensorFlow MetaGraph in text format in Netron', () => {
        // A binary one never reaches acceptsText: the head decides binary and
        // the registry viewer is used as is.
        expect(meta?.acceptsText?.('meta_info_def {\n  stripped_op_list {\n', 'model.ckpt.meta')).toBe(true);
    });
});

// PA-212: the MIDI handoff is one file's position. Stepping to the next MIDI
// used to start it from the previous one's tick, already playing.
describe('the MIDI handoff', () => {
    const midi = findViewer('a.mid')!;
    const score = findViewer('a.musicxml')!;
    const props = (viewer: typeof midi, fileUuid: string, handoff: object) =>
        resolveViewerProps(viewer, { actualFileUuid: fileUuid, actualFilename: 'x', midiHandoff: handoff, setMidiHandoff: () => {} });

    it('reaches the file it came from', () => {
        const handoff = { tick: 960, isPlaying: true, fileUuid: 'a' };
        expect(props(midi, 'a', handoff)).toMatchObject({ initialTick: 960, initialPlaying: true });
        expect(props(score, 'a', handoff)).toMatchObject({ initialTick: 960 });
    });

    it('does not reach the next file, nor one it does not name', () => {
        expect(props(midi, 'b', { tick: 960, isPlaying: true, fileUuid: 'a' })).toMatchObject({ initialTick: 0, initialPlaying: false });
        expect(props(midi, 'a', { tick: 960, isPlaying: true })).toMatchObject({ initialTick: 0, initialPlaying: false });
        expect(props(score, 'b', { tick: 960, isPlaying: false, fileUuid: 'a' })).toMatchObject({ initialTick: 0 });
    });

    it('is written with the file it belongs to', () => {
        let written: unknown = null;
        const mapped = resolveViewerProps(midi, { actualFileUuid: 'a', setMidiHandoff: (state: unknown) => { written = state; } });
        (mapped as { onStateChange: (state: object) => void }).onStateChange({ tick: 5, isPlaying: false });
        expect(written).toEqual({ tick: 5, isPlaying: false, fileUuid: 'a' });
    });
});
