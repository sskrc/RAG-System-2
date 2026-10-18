import { describe, expect, it } from 'vitest';
import { isValidPageSlug, publishedPagePath, publishedPageUrl } from '../paths';
import { apiUrl, isFileRouteUrl, queryString, routes } from '../routes';

// architecture-review-api-routes-2026-10-18.md

describe('apiUrl', () => {
    it('puts each mount at its wire prefix', () => {
        // Spelled out on purpose: the table is the only place that knows them.
        expect(apiUrl(routes.userInfo)).toBe('/api/fs/user/info');
        expect(apiUrl(routes.shellConfig)).toBe('/api/v1/public/config/shell');
        expect(apiUrl(routes.setupStatus)).toBe('/api/setup/status');
        expect(apiUrl(routes.setup)).toBe('/api/setup');
        expect(apiUrl(routes.authLogin)).toBe('/api/auth/login');
    });

    it('fills and encodes the parameters', () => {
        expect(apiUrl(routes.aiChatSession, { session_id: 'a b/c' })).toBe('/api/fs/ai/chat/sessions/a%20b%2Fc');
        expect(apiUrl(routes.wopiFile, { uuid: 'x/y' })).toBe('/api/wopi/files/x%2Fy');
        expect(apiUrl(routes.fileSqliteTable, { uuid: 'u1', table: 'a/b' })).toBe('/api/fs/files/u1/sqlite/tables/a%2Fb/content');
        expect(apiUrl(routes.metadata, { ino: 7 })).toBe('/api/fs/metadata/7');
    });

    it('reads a file, gallery or download route from the share\'s root for its visitor', () => {
        expect(apiUrl(routes.fileThumbnail, { uuid: 'u1' })).toBe('/api/fs/files/u1/thumbnail');
        expect(apiUrl(routes.fileThumbnail, { uuid: 'u1' }, { share: 't k' })).toBe('/api/v1/public/shares/t%20k/files/u1/thumbnail');
        expect(apiUrl(routes.photoAsset, { id: 3 }, { share: 'tok' })).toBe('/api/v1/public/shares/tok/photos/assets/3');
        expect(apiUrl(routes.download, { share: 'tok', query: { uuid: 'u1' } })).toBe('/api/v1/public/shares/tok/download?uuid=u1');
        expect(apiUrl(routes.download)).toBe('/api/fs/download');
    });

    it('adds the query, without the empty values', () => {
        expect(apiUrl(routes.logs, { query: { limit: 100, since_id: 5 } })).toBe('/api/fs/logs?limit=100&since_id=5');
        expect(apiUrl(routes.logs, { query: { limit: 50, since_id: undefined } })).toBe('/api/fs/logs?limit=50');
        expect(queryString({ a: 1, b: undefined, c: null, d: '', e: false })).toBe('?a=1&e=false');
        expect(queryString({})).toBe('');
        expect(queryString({ path: 'a b/c&d' })).toBe('?path=a+b%2Fc%26d');
    });

    it('tells a file route of either side from anything else', () => {
        expect(isFileRouteUrl(apiUrl(routes.file, { uuid: 'u1' }))).toBe(true);
        expect(isFileRouteUrl(apiUrl(routes.file, { uuid: 'u1' }, { share: 't' }))).toBe(true);
        expect(isFileRouteUrl('https://example.test/a.png')).toBe(false);
        expect(isFileRouteUrl(apiUrl(routes.userInfo))).toBe(false);
    });
});

describe('published pages', () => {
    it('encode the slug in the link and in the DELETE path (PA-259)', () => {
        expect(publishedPagePath('my-page')).toBe('/pages/my-page');
        expect(publishedPagePath('a#b')).toBe('/pages/a%23b');
        expect(publishedPageUrl('a?b', 'https://x.example')).toBe('https://x.example/pages/a%3Fb');
        expect(apiUrl(routes.page, { slug: 'a#b' })).toBe('/api/fs/pages/a%23b');
    });

    it('accept only the slugs the server does', () => {
        for (const ok of ['my-page', 'My_page-1.0', 'a']) expect(isValidPageSlug(ok)).toBe(true);
        for (const bad of ['', '.', '..', 'a#b', 'a?b', '50%', 'a b', 'a/b', 'x'.repeat(129)]) {
            expect(isValidPageSlug(bad)).toBe(false);
        }
    });
});
