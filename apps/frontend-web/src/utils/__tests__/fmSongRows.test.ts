import { describe, expect, it } from 'vitest';
import { backendSource } from '../../__tests__/backendSource';
import { FILE_KIND_EXTENSIONS } from '../fileExtensions';

// The FM-music extensions the explorer claims (fileExtensions.ts `fmMusic`, `fmMusicShared`), held to the rows the
// backend gives them (`Kind::Song` rows of `media_types::FORMATS` and `SHARED`, F12 of fm-music-viewer-2026-11-14.md).
// The server must know exactly what the viewer opens by name, and a name two types share only by its bytes.

const rust = backendSource('core/src/media_types.rs');

/** The `song("ext")` rows of `FORMATS`: a type the viewer opens by its name. */
const exclusive = [...rust.matchAll(/^\s+song\("([^"]+)"\)/gm)].map((m) => m[1]);

/** The `SHARED` rows whose row is a song: a PMD song, by its first bytes. */
const shared = [...rust.matchAll(/SharedExt \{ ext: "([^"]+)",[^\n]*row: song\(/g)].map((m) => m[1]);

/** The viewer's shared names that have no sniff on the server yet: not claimed there (MDX is Markdown + JSX too, `.bgm` is a name games gave to music of every format: the viewer sniffs MuSICA's BSAVE file by its bytes (kssSniff.ts), the server has no such row yet). */
const NOT_YET_SNIFFED = ['bgm', 'mdx'];

describe('the server knows the FM-music extensions the viewer opens', () => {
    it('reads the Rust tables (parser health)', () => {
        expect(exclusive).toContain('vgm');
        // the rows are listed in the order they were added; what is held is which there are
        expect([...shared].sort()).toEqual(['m', 'm2', 'muc', 'mz', 'syx']);
    });

    it('has a song row for every extension the viewer takes by its name', () => {
        expect([...exclusive].sort()).toEqual([...FILE_KIND_EXTENSIONS.fmMusic].sort());
    });

    it('sniffs the shared names it can, and claims none of the others', () => {
        expect([...shared].sort()).toEqual(FILE_KIND_EXTENSIONS.fmMusicShared.filter((ext) => !NOT_YET_SNIFFED.includes(ext)).sort());
        for (const ext of NOT_YET_SNIFFED) {
            expect(FILE_KIND_EXTENSIONS.fmMusicShared).toContain(ext);
            expect(exclusive).not.toContain(ext);
            expect(shared).not.toContain(ext);
        }
    });
});
