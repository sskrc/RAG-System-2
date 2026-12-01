import { describe, expect, it } from 'vitest';
import {
    ASSET_REFERENCE_BASE,
    createAssetResolver,
    referenceDirectoryBase,
    isResolvedAssetUrl,
    normalizeAssetReference,
    normalizeChildrenListing,
} from '../siblings';
import { apiUrl, routes } from '../../../../../lib/api';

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

describe('normalizeAssetReference', () => {
    it('keeps the path as written, so two same-named textures stay apart', () => {
        expect(normalizeAssetReference('tex/Body.PNG')).toBe('tex/Body.PNG');
        expect(normalizeAssetReference('spa/Body.PNG')).toBe('spa/Body.PNG');
    });

    it('normalizes Windows separators, quotes, queries and fragments', () => {
        expect(normalizeAssetReference('"tex\\body.png?v=2#frag"')).toBe('tex/body.png');
    });

    it('percent-decodes and survives a stray percent', () => {
        expect(normalizeAssetReference('tex/a%20b.png')).toBe('tex/a b.png');
        expect(normalizeAssetReference('tex/100%.png')).toBe('tex/100%.png');
    });

    it('collapses . and .. but keeps a leading .. for the server to walk', () => {
        expect(normalizeAssetReference('./tex/./body.png')).toBe('tex/body.png');
        expect(normalizeAssetReference('tex/../spa/body.png')).toBe('spa/body.png');
        expect(normalizeAssetReference('..\\tex\\body.png')).toBe('../tex/body.png');
        expect(normalizeAssetReference('../../tex/body.png')).toBe('../../tex/body.png');
    });

    it('strips the sentinel a loader concatenated', () => {
        expect(normalizeAssetReference(`${ASSET_REFERENCE_BASE}tex/body.png`)).toBe('tex/body.png');
    });

    it('treats a root-absolute reference as relative to the file own folder', () => {
        expect(normalizeAssetReference('/images/a.png')).toBe('images/a.png');
    });

    it('leaves anything that is already a URL alone', () => {
        for (const url of [
            'data:image/png;base64,AAAA',
            'blob:http://localhost/abc',
            'https://example.com/a.png',
            '//cdn.example.com/a.png',
            apiUrl(routes.file, { uuid: 'u1' }),
            apiUrl(routes.file, { uuid: 'u1' }, { share: 't' }),
        ]) {
            expect(normalizeAssetReference(url)).toBeNull();
        }
    });

    it('returns null when there is nothing left to resolve', () => {
        expect(normalizeAssetReference('')).toBeNull();
        expect(normalizeAssetReference('   ')).toBeNull();
        expect(normalizeAssetReference('#anchor')).toBeNull();
        expect(normalizeAssetReference('./')).toBeNull();
    });
});

describe('referenceDirectoryBase', () => {
    it('carries the folder of a nested file, so its own references resolve', () => {
        expect(referenceDirectoryBase('mats/model.mtl')).toBe(`${ASSET_REFERENCE_BASE}mats/`);
        expect(referenceDirectoryBase('model.mtl')).toBe(ASSET_REFERENCE_BASE);
        expect(referenceDirectoryBase('a\\b\\model.mtl')).toBe(`${ASSET_REFERENCE_BASE}a/b/`);
    });

    it('round-trips through the normalizer back to the model folder', () => {
        const requested = `${referenceDirectoryBase('mats/model.mtl')}../textures/body.png`;
        expect(normalizeAssetReference(requested)).toBe('textures/body.png');
    });
});

describe('createAssetResolver', () => {
    it('resolves a reference against the file holding it', () => {
        const resolve = createAssetResolver({ baseFileUuid: 'model-uuid' });
        expect(resolve('tex/body.png')).toBe(
            apiUrl(routes.fileRelative, { uuid: 'model-uuid' }, { query: { path: 'tex/body.png' } })
        );
    });

    it('goes through the share endpoint when a token is bound', () => {
        const resolve = createAssetResolver({ baseFileUuid: 'model-uuid', shareToken: 'tok' });
        expect(resolve('tex/body.png')).toBe(
            apiUrl(routes.fileRelative, { uuid: 'model-uuid' }, { share: 'tok', query: { path: 'tex/body.png' } })
        );
    });

    // glb-detached-asset-url-2026-12-01.md: a file of a conversation is read at
    // its owner's URL, which is no file route; the loader asks for it through
    // the modifier too, and it came back blocked (the model was nothing).
    it('passes the file own URL as it is, and blocks the references of a file with no folder', () => {
        const own = '/api/fs/ai/chat/sessions/s1/attachments/a1';
        const resolve = createAssetResolver({ baseFileUuid: 'detached:a1', ownUrl: own, detached: true });
        expect(resolve(own)).toBe(own);
        expect(resolve('https://rag-file-view.invalid/file-view/bytes')).toBe('data:,');
        expect(resolve(`${ASSET_REFERENCE_BASE}tex/body.png`)).toBe('data:,');
        expect(resolve('tex/body.png')).toBe('data:,');
        const absolute = 'https://rag-file-view.invalid/file-view/bytes';
        expect(createAssetResolver({ baseFileUuid: 'detached:view', ownUrl: absolute, detached: true })(absolute)).toBe(absolute);
    });

    it('passes through the bytes and already-resolved URLs, but blocks off-origin fetches', () => {
        const resolve = createAssetResolver({ baseFileUuid: 'model-uuid' });
        // The model's own URL goes through the same modifier.
        expect(resolve(apiUrl(routes.file, { uuid: 'model-uuid' }))).toBe(apiUrl(routes.file, { uuid: 'model-uuid' }));
        expect(resolve('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
        // A closed network must not be made to reach out for a texture.
        expect(resolve('https://example.com/a.png')).toBe('data:,');
        expect(resolve('//example.com/a.png')).toBe('data:,');
        expect(resolve('file:///etc/passwd')).toBe('data:,');
    });

    // security-review-fixes-2026-10-12.md SE-8: with no base there is nothing to
    // resolve a reference against, and handing it back as written let a
    // spelling the normalizer reads as a path ('/\\host', '\\\\host') reach the
    // browser, which reads it as another host.
    it('resolves nothing without a base file: every reference is blocked, not handed back', () => {
        const resolve = createAssetResolver({});
        for (const reference of [
            'tex/body.png',
            './a.png',
            '/\\other.test/a.png',
            '\\\\other.test\\a.png',
            '/\t/other.test/a.png',
            '\\/other.test/a.png',
            'https://other.test/a.png',
            '//other.test/a.png',
        ]) {
            expect(resolve(reference), JSON.stringify(reference)).toBe('data:,');
        }
    });

    it('still passes the bytes and an already-resolved URL through without a base file', () => {
        const resolve = createAssetResolver({});
        expect(resolve('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
        expect(resolve(apiUrl(routes.fileRelative, { uuid: 'u1' }, { query: { path: 'a.png' } }))).toBe(apiUrl(routes.fileRelative, { uuid: 'u1' }, { query: { path: 'a.png' } }));
    });
});

describe('isResolvedAssetUrl', () => {
    it('recognizes both the authenticated and the share prefix', () => {
        expect(isResolvedAssetUrl(apiUrl(routes.file, { uuid: 'u1' }))).toBe(true);
        expect(isResolvedAssetUrl(apiUrl(routes.file, { uuid: 'u1' }, { share: 't' }))).toBe(true);
    });

    it('rejects raw references', () => {
        expect(isResolvedAssetUrl('tex/body.png')).toBe(false);
        expect(isResolvedAssetUrl('https://example.com/body.png')).toBe(false);
    });
});
