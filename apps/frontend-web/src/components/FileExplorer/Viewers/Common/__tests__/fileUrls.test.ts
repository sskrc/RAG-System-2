import { describe, expect, it } from 'vitest';
import {
    buildArchiveExtractUrl,
    buildArchiveListUrl,
    buildChildrenUrl,
    buildContentUrl,
    buildMetadataUrl,
    buildSqliteTableContentUrl,
    buildSqliteTablesUrl,
    buildThumbnailUrl,
} from '../fileUrls';

const TOKEN = 'shr_abc123';
const UUID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

describe('authenticated URLs', () => {
    it('addresses files by uuid under /api/fs', () => {
        expect(buildContentUrl(UUID)).toBe(`/api/fs/files/${UUID}`);
        expect(buildThumbnailUrl(UUID)).toBe(`/api/fs/files/${UUID}/thumbnail`);
        expect(buildMetadataUrl(UUID)).toBe(`/api/fs/metadata/uuid/${UUID}`);
        expect(buildSqliteTablesUrl(UUID)).toBe(`/api/fs/files/${UUID}/sqlite/tables`);
    });

    it('lists children by inode', () => {
        expect(buildChildrenUrl(42)).toBe('/api/fs/metadata/42/children');
    });

    it('has no children URL without a parent inode', () => {
        expect(buildChildrenUrl(undefined)).toBeNull();
    });

    it('accepts inode 0 as a real parent', () => {
        expect(buildChildrenUrl(0)).toBe('/api/fs/metadata/0/children');
    });
});

describe('share URLs', () => {
    // A share visitor is unauthenticated: every one of these must avoid
    // /api/fs entirely, or the viewer 401s.
    it('never falls back to the authenticated prefix', () => {
        const urls = [
            buildContentUrl(UUID, TOKEN),
            buildThumbnailUrl(UUID, TOKEN),
            buildMetadataUrl(UUID, TOKEN),
            buildSqliteTablesUrl(UUID, TOKEN),
            buildSqliteTableContentUrl(UUID, 'users', TOKEN),
            buildArchiveListUrl(UUID, TOKEN),
            buildArchiveExtractUrl(UUID, 'a/b.txt', TOKEN),
            buildChildrenUrl(42, TOKEN, UUID),
        ];
        for (const url of urls) {
            expect(url).not.toContain('/api/fs/');
            expect(url).toContain(`/api/v1/public/shares/${TOKEN}/`);
        }
    });

    it('passes the uuid as a query parameter', () => {
        expect(buildContentUrl(UUID, TOKEN))
            .toBe(`/api/v1/public/shares/${TOKEN}/content?uuid=${UUID}`);
        expect(buildThumbnailUrl(UUID, TOKEN))
            .toBe(`/api/v1/public/shares/${TOKEN}/thumbnail?uuid=${UUID}`);
    });

    it('omits an empty uuid rather than sending uuid=', () => {
        expect(buildContentUrl(undefined, TOKEN)).toBe(`/api/v1/public/shares/${TOKEN}/content`);
        expect(buildContentUrl('   ', TOKEN)).toBe(`/api/v1/public/shares/${TOKEN}/content`);
    });

    it('resolves a directory listing through the parent uuid, not the inode', () => {
        expect(buildChildrenUrl(42, TOKEN, UUID))
            .toBe(`/api/v1/public/shares/${TOKEN}/content?uuid=${UUID}`);
        // Without the parent uuid there is nothing to list: the inode is
        // meaningless to a share visitor.
        expect(buildChildrenUrl(42, TOKEN, undefined)).toBeNull();
    });

    it('encodes entry paths and table names', () => {
        expect(buildArchiveExtractUrl(UUID, 'dir/a b&c.txt', TOKEN))
            .toContain('path=dir%2Fa%20b%26c.txt');
        expect(buildSqliteTableContentUrl(UUID, 'my table', TOKEN))
            .toContain('/sqlite/tables/my%20table/content');
        expect(buildSqliteTableContentUrl(UUID, 'my table'))
            .toBe(`/api/fs/files/${UUID}/sqlite/tables/my%20table/content`);
    });

    it('combines uuid and path parameters correctly', () => {
        const url = buildArchiveExtractUrl(UUID, 'a.txt', TOKEN);
        expect(url).toBe(
            `/api/v1/public/shares/${TOKEN}/archive/extract?uuid=${UUID}&path=a.txt`
        );
        expect(url.match(/\?/g)).toHaveLength(1);
    });
});
