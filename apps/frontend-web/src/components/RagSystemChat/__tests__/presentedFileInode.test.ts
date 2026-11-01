import { describe, expect, it } from 'vitest';
import { presentedFileToInode } from '../presentedFileInode';

describe('file cards carry the inode', () => {
    it('gives the thumbnail the id and content version', () => {
        const inode = presentedFileToInode({ path: '/w/graph.png', filename: 'graph.png', uuid: 'u', ino: 7, content_version: 2 });
        expect(inode.id).toBe(7);
        expect(inode.content_version).toBe(2);
    });
});
