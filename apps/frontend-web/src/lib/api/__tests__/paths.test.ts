import { describe, expect, it } from 'vitest';
import { api, fsPath, isValidPageSlug, publicPath, publishedPagePath, publishedPageUrl, setupPath } from '../paths';

describe('path roots', () => {
    it('pins the three wire prefixes', () => {
        // Asserted literally on purpose: this module is the only place that
        // is allowed to know them, so the test has to spell them out or it
        // pins nothing.
        expect(fsPath('files/abc')).toBe('/api/fs/files/abc');
        expect(publicPath('config/shell')).toBe('/api/v1/public/config/shell');
        expect(setupPath('status')).toBe('/api/setup/status');
    });

    it('returns the bare root when there is no suffix', () => {
        expect(fsPath()).toBe('/api/fs');
        expect(publicPath()).toBe('/api/v1/public');
        expect(setupPath()).toBe('/api/setup');
    });

    it('does not double the separator', () => {
        expect(fsPath('/files/abc')).toBe('/api/fs/files/abc');
        expect(fsPath('//files')).toBe('/api/fs/files');
    });
});

describe('named endpoints', () => {
    it('encodes the uuid it is given', () => {
        expect(api.fileContent('a b/c')).toBe('/api/fs/files/a%20b%2Fc');
        expect(api.fileThumbnail('a b')).toBe('/api/fs/files/a%20b/thumbnail');
        expect(api.metadataByUuid('x/y')).toBe('/api/fs/metadata/uuid/x%2Fy');
        expect(api.richMetadataByUuid('x')).toBe('/api/fs/metadata/uuid/x/rich');
    });

    it('builds share URLs with and without a suffix', () => {
        expect(api.share('tok')).toBe('/api/v1/public/shares/tok');
        expect(api.share('tok', 'content')).toBe('/api/v1/public/shares/tok/content');
        expect(api.share('a/b', 'content')).toBe('/api/v1/public/shares/a%2Fb/content');
    });
});

describe('query', () => {
    it('drops empty values instead of sending them', () => {
        expect(api.query({ a: 1, b: undefined, c: null, d: '', e: false })).toBe('?a=1&e=false');
    });

    it('is empty when nothing survives', () => {
        expect(api.query({})).toBe('');
        expect(api.query({ a: undefined })).toBe('');
    });

    it('encodes values', () => {
        expect(api.query({ path: 'a b/c&d' })).toBe('?path=a+b%2Fc%26d');
    });
});

describe('published pages', () => {
    it('encode the slug in the link and in the DELETE path (PA-259)', () => {
        expect(publishedPagePath('my-page')).toBe('/pages/my-page');
        expect(publishedPagePath('a#b')).toBe('/pages/a%23b');
        expect(publishedPageUrl('a?b', 'https://x.example')).toBe('https://x.example/pages/a%3Fb');
        expect(api.page('a#b')).toBe('/api/fs/pages/a%23b');
    });

    it('accept only the slugs the server does', () => {
        for (const ok of ['my-page', 'My_page-1.0', 'a']) expect(isValidPageSlug(ok)).toBe(true);
        for (const bad of ['', '.', '..', 'a#b', 'a?b', '50%', 'a b', 'a/b', 'x'.repeat(129)]) {
            expect(isValidPageSlug(bad)).toBe(false);
        }
    });
});
