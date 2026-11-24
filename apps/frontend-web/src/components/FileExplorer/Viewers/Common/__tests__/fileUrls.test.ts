import { describe, expect, it } from 'vitest';
import {
    buildArchiveExtractUrl,
    buildArchiveListUrl,
    buildChildrenUrl,
    buildContentUrl,
    buildNamedContentUrl,
    buildRelativeAssetUrl,
    buildSqliteTableContentUrl,
    buildSqliteTablesUrl,
    buildThumbnailUrl,
    buildTranscriptUrl,
    withPageFragment,
    withStartFragment,
} from '../fileUrls';

const TOKEN = 'shr_abc123';
const UUID = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';

describe('authenticated URLs', () => {
    it('addresses files by uuid under /api/fs', () => {
        expect(buildContentUrl(UUID)).toBe(`/api/fs/files/${UUID}`);
        expect(buildThumbnailUrl(UUID)).toBe(`/api/fs/files/${UUID}/thumbnail`);
        expect(buildSqliteTablesUrl(UUID)).toBe(`/api/fs/files/${UUID}/sqlite/tables`);
        expect(buildTranscriptUrl(UUID)).toBe(`/api/fs/files/${UUID}/transcript`);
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
            buildSqliteTablesUrl(UUID, TOKEN),
            buildSqliteTableContentUrl(UUID, 'users', TOKEN),
            buildArchiveListUrl(UUID, TOKEN),
            buildArchiveExtractUrl(UUID, 'a/b.txt', TOKEN),
            buildRelativeAssetUrl(UUID, 'tex/a.png', TOKEN),
            buildNamedContentUrl(UUID, 'game.gba', TOKEN),
            buildTranscriptUrl(UUID, TOKEN),
            buildChildrenUrl(42, TOKEN, UUID),
        ];
        for (const url of urls) {
            expect(url).not.toContain('/api/fs/');
            expect(url).toContain(`/api/v1/public/shares/${TOKEN}/`);
        }
    });

    // AR-24: the same file routes as the owner's, from the share's root.
    it("takes the owner's route shape, from the share's root", () => {
        for (const [owner, shared] of [
            [buildContentUrl(UUID), buildContentUrl(UUID, TOKEN)],
            [buildThumbnailUrl(UUID), buildThumbnailUrl(UUID, TOKEN)],
            [buildArchiveExtractUrl(UUID, 'a.txt'), buildArchiveExtractUrl(UUID, 'a.txt', TOKEN)],
            [buildRelativeAssetUrl(UUID, 'tex/a.png'), buildRelativeAssetUrl(UUID, 'tex/a.png', TOKEN)],
        ]) {
            expect(shared).toBe(owner.replace('/api/fs/', `/api/v1/public/shares/${TOKEN}/`));
        }
    });

    it('resolves a directory listing through the parent uuid, not the inode', () => {
        expect(buildChildrenUrl(42, TOKEN, UUID))
            .toBe(`/api/v1/public/shares/${TOKEN}/children?uuid=${UUID}`);
        // Without the parent uuid there is nothing to list: the inode is
        // meaningless to a share visitor.
        expect(buildChildrenUrl(42, TOKEN, undefined)).toBeNull();
    });

    it('encodes entry paths and table names', () => {
        expect(buildArchiveExtractUrl(UUID, 'dir/a b&c.txt', TOKEN))
            .toContain('path=dir%2Fa+b%26c.txt');
        expect(buildSqliteTableContentUrl(UUID, 'my table', TOKEN))
            .toContain('/sqlite/tables/my%20table/content');
        expect(buildSqliteTableContentUrl(UUID, 'my table'))
            .toBe(`/api/fs/files/${UUID}/sqlite/tables/my%20table/content`);
    });
});

describe('opening a file where an answer\'s source is', () => {
    it("says a PDF's page to the browser's viewer, and only a page number", () => {
        expect(withPageFragment('/api/c?u=1', 3)).toBe('/api/c?u=1#page=3');
        for (const page of [undefined, 0, -1, 1.5, Number.NaN]) expect(withPageFragment('/c', page)).toBe('/c');
    });

    it('starts a recording at its second, as a media fragment', () => {
        expect(withStartFragment('/c', 83.44)).toBe('/c#t=83.4');
        for (const seconds of [undefined, 0, -3, Number.POSITIVE_INFINITY]) expect(withStartFragment('/c', seconds)).toBe('/c');
    });
});
