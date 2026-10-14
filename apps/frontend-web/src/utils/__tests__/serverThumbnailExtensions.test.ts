import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SERVER_THUMBNAIL_EXTENSIONS } from '../fileExtensions';
import { hasServerThumbnail } from '../fileUtils';

// The frontend's copy of the server's thumbnail table, held to the Rust
// source it copies (fileExtensions.ts says why it is a copy). The thumbnail
// API answers 415 for anything outside it, and Thumbnail.tsx does not ask.

const rust = readFileSync(fileURLToPath(new URL('../../../../backend-rs/src/common/media_types.rs', import.meta.url)), 'utf8');

/** Every `pub const NAME: &[&str] = &[...]` table in the file. */
const tables = new Map<string, string[]>(
    [...rust.matchAll(/pub const (\w+): &\[&str\] =\s*&\[([\s\S]*?)\];/g)]
        .map((m) => [m[1], [...m[2].matchAll(/"([^"]+)"/g)].map((v) => v[1])]),
);

/** The body of `fn name(...)`, up to the brace that closes it. */
const body = (name: string): string => {
    const start = rust.search(new RegExp(`pub fn ${name}\\(`));
    if (start < 0) throw new Error(`media_types.rs has no fn ${name}`);
    const open = rust.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < rust.length; i++) {
        if (rust[i] === '{') depth++;
        else if (rust[i] === '}' && --depth === 0) return rust.slice(open + 1, i);
    }
    throw new Error(`fn ${name} does not close`);
};

/** The tables a predicate's body reads through `contains_extension`. */
const tablesIn = (source: string) => [...source.matchAll(/contains_extension\((\w+),/g)].map((m) => m[1]);

/** The extensions `is_thumbnail_supported_extension` says yes to. */
const serverExtensions = (): Set<string> => {
    const predicate = body('is_thumbnail_supported_extension');
    // Anything it calls besides these is a rule the copy cannot express.
    const calls = new Set([...predicate.matchAll(/(\w+)\(/g)].map((m) => m[1]));
    expect([...calls].sort()).toEqual(['contains_extension', 'conversion_media_type_for_extension', 'is_some']);
    const names = [...tablesIn(predicate), ...tablesIn(body('conversion_media_type_for_extension'))];
    const extensions = new Set<string>();
    for (const name of names) {
        const table = tables.get(name);
        if (!table) throw new Error(`media_types.rs has no table ${name}`);
        for (const extension of table) extensions.add(extension);
    }
    return extensions;
};

describe('server thumbnail extensions', () => {
    it('reads the Rust tables (parser health)', () => {
        // A parser that silently finds nothing would make the next test agree with an empty copy.
        expect(tables.get('THUMBNAIL_EXECUTABLE_EXTENSIONS')).toEqual(['exe']);
        expect(serverExtensions().size).toBeGreaterThan(150);
    });

    it('is the same set as is_thumbnail_supported_extension', () => {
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
