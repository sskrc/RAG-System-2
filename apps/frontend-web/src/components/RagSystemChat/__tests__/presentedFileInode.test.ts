import { describe, expect, it } from 'vitest';
import { appFileUuid, presentedFileToInode } from '../presentedFileInode';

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
