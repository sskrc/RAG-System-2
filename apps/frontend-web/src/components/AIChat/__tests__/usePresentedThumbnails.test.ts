import { describe, expect, it } from 'vitest';
import { presentedThumbnailInos, thumbnailArrivedFor } from '../usePresentedThumbnails';
import { presentedFileToInode, presentedFilesFromUploaded } from '../chatMessages';
import type { Message } from '../chatTypes';

const answer = (presentedFiles: Message['presentedFiles']): Message => ({ role: 'assistant', content: '', presentedFiles });

describe('presentedThumbnailInos', () => {
    it('watches the cards that can get a thumbnail', () => {
        const inos = presentedThumbnailInos([
            answer([
                { path: '/w/graph.png', filename: 'graph.png', ino: 7 },
                { path: '/w/clip.mp4', filename: 'clip.mp4', ino: 8 },
            ]),
            { role: 'user', content: 'hi' },
            answer([
                { path: '/w/report.pdf', filename: 'report.pdf', ino: 9 },
                { path: '/w/out', filename: 'out', ino: 10, is_dir: true },
                { path: '/w/old.png', filename: 'old.png' },
                { path: '/w/zero.png', filename: 'zero.png', ino: 0 },
            ]),
        ]);
        expect([...inos].sort()).toEqual([7, 8]);
    });
});

describe('thumbnailArrivedFor', () => {
    const watched = new Set([7]);
    it('answers attributes_changed of a watched inode only', () => {
        expect(thumbnailArrivedFor({ type: 'attributes_changed', ino: 7 }, watched)).toBe(7);
        expect(thumbnailArrivedFor({ type: 'attributes_changed', ino: 8 }, watched)).toBeNull();
        expect(thumbnailArrivedFor({ type: 'file_modified', ino: 7 }, watched)).toBeNull();
    });
});

describe('file cards carry the inode', () => {
    it('gives the thumbnail the id and content version', () => {
        const inode = presentedFileToInode({ path: '/w/graph.png', filename: 'graph.png', uuid: 'u', ino: 7, content_version: 2 });
        expect(inode.id).toBe(7);
        expect(inode.content_version).toBe(2);
    });

    it('reads them from a download', () => {
        const [file] = presentedFilesFromUploaded([{ path: '/dl/v.mp4', uuid: 'u', ino: 12, content_version: 1 }]);
        expect(file.ino).toBe(12);
        expect(file.content_version).toBe(1);
    });
});
