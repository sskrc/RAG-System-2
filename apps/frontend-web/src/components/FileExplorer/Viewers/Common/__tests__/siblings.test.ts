import { describe, expect, it } from 'vitest';
import { isResolvedAssetUrl, normalizeChildrenListing, referenceCandidates } from '../siblings';
import { api } from '../../../../../lib/api';

describe('normalizeChildrenListing', () => {
    it('reads the authenticated listing shape', () => {
        expect(normalizeChildrenListing([
            { id: 7, name: 'body.png', kind: 'File', file_uuid: 'u1' },
            { id: 8, name: 'tex', kind: 'Directory' },
        ])).toEqual([
            { name: 'body.png', fileUuid: 'u1', isDir: false, ino: 7 },
            { name: 'tex', fileUuid: '', isDir: true, ino: 8 },
        ]);
    });

    it('reads the share listing shape, which reports is_dir and carries no inode', () => {
        expect(normalizeChildrenListing([
            { name: 'body.png', is_dir: false, file_uuid: 'u1' },
            { name: 'tex', is_dir: true, file_uuid: null },
        ])).toEqual([
            { name: 'body.png', fileUuid: 'u1', isDir: false, ino: undefined },
            { name: 'tex', fileUuid: '', isDir: true, ino: undefined },
        ]);
    });

    it('drops entries without a usable name and tolerates non-arrays', () => {
        expect(normalizeChildrenListing([null, {}, { name: '' }, 'x'])).toEqual([]);
        expect(normalizeChildrenListing(null)).toEqual([]);
        expect(normalizeChildrenListing({ files: [] })).toEqual([]);
    });
});

describe('referenceCandidates', () => {
    it('offers the relative path and its basename, lower-cased', () => {
        expect(referenceCandidates('Tex/Body.PNG')).toEqual(['tex/body.png', 'body.png']);
    });

    it('normalizes Windows separators, quotes, queries and fragments', () => {
        expect(referenceCandidates('"tex\\body.png?v=2#frag"')).toEqual(['tex/body.png', 'body.png']);
    });

    it('percent-decodes', () => {
        expect(referenceCandidates('tex/a%20b.png')).toEqual(['tex/a b.png', 'a b.png']);
    });

    it('collapses to one candidate when path and basename agree', () => {
        expect(referenceCandidates('body.png')).toEqual(['body.png']);
    });

    it('returns nothing for an empty reference', () => {
        expect(referenceCandidates('')).toEqual([]);
        expect(referenceCandidates('  ')).toEqual([]);
    });
});

describe('isResolvedAssetUrl', () => {
    it('recognizes both the authenticated and the share prefix', () => {
        expect(isResolvedAssetUrl(api.fs('files/u1'))).toBe(true);
        expect(isResolvedAssetUrl(api.public('shares/t/content?uuid=u1'))).toBe(true);
    });

    it('rejects raw references', () => {
        expect(isResolvedAssetUrl('tex/body.png')).toBe(false);
        expect(isResolvedAssetUrl('https://example.com/body.png')).toBe(false);
    });
});
