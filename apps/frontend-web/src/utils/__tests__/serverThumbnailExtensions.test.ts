import { describe, expect, it } from 'vitest';
import { backendSource } from '../../__tests__/backendSource';
import { SERVER_THUMBNAIL_EXTENSIONS } from '../fileExtensions';
import { hasServerThumbnail } from '../fileUtils';

// The frontend's copy of the server's thumbnail table, held to the Rust
// source it copies (fileExtensions.ts says why it is a copy). The thumbnail
// API answers 415 for anything outside it, and Thumbnail.tsx does not ask.

const rust = backendSource('core/src/media_types.rs');

/** The kinds whose rows get a thumbnail (`ExtInfo::thumb`): not text, not documents, not songs. */
const DRAWN = new Set(['image', 'video', 'audio', 'model', 'executable']);

/** Every row of `FORMATS`: `kind("ext")...`, one per extension. */
const rows = [...rust.matchAll(/^\s+(image|video|audio|text|document|model|executable|song)\("([^"]+)"\)/gm)]
    .map((m) => ({ kind: m[1], ext: m[2] }));

/** The rows a file's first bytes can make an extension (`SHARED`): `.abc` as a score, `.dcr` as a Kodak RAW (a TIFF), `.ts` as a transport stream, `.webm` as a sound alone, `.m` (and `.m2`, `.mz`) as a PMD song. */
const shared = [...rust.matchAll(/SharedExt \{ ext: "([^"]+)",[\s\S]*?row: (\w+)\(/g)]
    .map((m) => ({ kind: m[2], ext: m[1] }));

/** The extensions `may_have_thumbnail` says yes to: a row, or a shared row, that is drawn. */
const serverExtensions = (): Set<string> => {
    expect(rust).toMatch(/pub fn may_have_thumbnail\(extension: &str\) -> bool \{\s*ext_rows\(extension\)\.any\(\|row\| row\.thumb\(\)\.is_some\(\)\)/);
    return new Set([...rows, ...shared].filter((row) => DRAWN.has(row.kind)).map((row) => row.ext));
};

describe('server thumbnail extensions', () => {
    it('reads the Rust tables (parser health)', () => {
        // A parser that silently finds nothing would make the next test agree with an empty copy.
        expect(rows.filter((row) => row.kind === 'executable').map((row) => row.ext)).toEqual(['exe']);
        // the rows are listed in the order they were added, which this does not hold: they are compared by extension
        expect([...shared].sort((a, b) => a.ext.localeCompare(b.ext))).toEqual([
            { kind: 'text', ext: 'abc' },
            { kind: 'song', ext: 'bgm' },
            { kind: 'image', ext: 'dcr' },
            { kind: 'song', ext: 'dmf' },
            { kind: 'song', ext: 'dmp' },
            { kind: 'song', ext: 'fur' },
            { kind: 'song', ext: 'm' },
            { kind: 'song', ext: 'm2' },
            { kind: 'song', ext: 'mdx' },
            { kind: 'song', ext: 'muc' },
            { kind: 'song', ext: 'mz' },
            { kind: 'song', ext: 'opm' },
            { kind: 'song', ext: 'syx' },
            { kind: 'song', ext: 'tfi' },
            { kind: 'video', ext: 'ts' },
            { kind: 'audio', ext: 'webm' },
            { kind: 'song', ext: 'y12' },
        ]);
        // A song is data: the server draws nothing for it (the DRAWN set above has no `song`).
        // (the voice files `.opm` `.tfi` `.dmp` `.y12` are shared rows: told by their layout)
        expect(rows.filter((row) => row.kind === 'song').length).toBeGreaterThanOrEqual(25);
        expect(serverExtensions().size).toBeGreaterThan(150);
    });

    it('is the same set as may_have_thumbnail', () => {
        expect([...SERVER_THUMBNAIL_EXTENSIONS].sort()).toEqual([...serverExtensions()].sort());
    });

    it('answers by the extension, case-insensitively', () => {
        expect(hasServerThumbnail('IMG_0001.JPG')).toBe(true);
        expect(hasServerThumbnail('clip.mp4')).toBe(true);
        expect(hasServerThumbnail('model.stl')).toBe(true);
        expect(hasServerThumbnail('song.mid')).toBe(false);
        expect(hasServerThumbnail('scan.dcm')).toBe(false);
        expect(hasServerThumbnail('README')).toBe(false);
    });
});
