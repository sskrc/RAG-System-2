import { describe, expect, it } from 'vitest';
import { appFileOpenAt, appFileUuid, presentedFileToInode } from '../presentedFileInode';

describe('file cards carry the inode', () => {
    it('gives the thumbnail the id and content version', () => {
        const inode = presentedFileToInode({ id: '7', name: 'graph.png', kind: 'image', place: '/w', uuid: 'u', content_version: 2 });
        expect(inode.id).toBe(7);
        expect(inode.content_version).toBe(2);
        expect(inode.file_uuid).toBe('u');
        expect(inode.kind).toBe('File');
    });

    it('reads a folder by its kind, and a row without the app\'s own fields as one with none', () => {
        const inode = presentedFileToInode({ id: '9', name: 'reports', kind: 'folder' });
        expect(inode.kind).toBe('Directory');
        expect(inode.content_version).toBeUndefined();
        expect(appFileUuid({ id: '9', name: 'reports', uuid: 12 })).toBe('');
    });
});

describe('a source opens where its hit is', () => {
    it("reads the search's fields of the hit: a line, a page, a second", () => {
        expect(appFileOpenAt({ id: '1', name: 'a.ts', line_start: 12, line_end: 30 })).toEqual({ line: 12 });
        expect(appFileOpenAt({ id: '1', name: 'a.pdf', page_start: 3, page_end: 4 })).toEqual({ page: 3 });
        expect(appFileOpenAt({ id: '1', name: 'a.mp4', start_seconds: 83.4, end_seconds: 125 })).toEqual({ seconds: 83.4 });
        expect(appFileOpenAt({ id: '1', name: 'a.mp4', start_seconds: 0 })).toEqual({ seconds: 0 });
    });

    it('opens a row that says no place, or not one of these, as it always does', () => {
        expect(appFileOpenAt({ id: '1', name: 'a.txt' })).toBeUndefined();
        expect(appFileOpenAt({ id: '1', name: 'a.txt', line_start: '12', page_start: 0, start_seconds: -1 })).toBeUndefined();
        expect(appFileOpenAt({ id: '1', name: 'a.txt', line_start: 1.5 })).toBeUndefined();
    });
});
