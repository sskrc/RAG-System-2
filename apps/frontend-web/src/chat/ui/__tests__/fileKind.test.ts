import { describe, expect, it } from 'vitest';
import { formatSize, isImageFile, isVideoFile } from '../fileKind';

describe('isImageFile / isVideoFile', () => {
    it('read the last extension of the last path segment, in any case', () => {
        for (const name of ['a.png', 'photo.JPG', 'dir.d/figure.svg', '.png', 'scan.tiff', 'shot.heic']) {
            expect(isImageFile(name), name).toBe(true);
            expect(isVideoFile(name), name).toBe(false);
        }
        for (const name of ['clip.mp4', 'Movie.MKV', 'a/b/c.webm', 'phone.3gp']) {
            expect(isVideoFile(name), name).toBe(true);
            expect(isImageFile(name), name).toBe(false);
        }
    });

    it('take a name with no dot, or with another extension, as neither', () => {
        for (const name of ['png', 'mp4', 'notes.txt', 'archive.tar.gz', 'photo.png.gz', 'dir.png/readme', '', 'a.']) {
            expect(isImageFile(name), name).toBe(false);
            expect(isVideoFile(name), name).toBe(false);
        }
    });

    it('do not take `.ts` for a video: it is as likely a TypeScript source a tool names (the kit\'s table took it for both)', () => {
        expect(isVideoFile('stream.ts')).toBe(false);
        expect(isVideoFile('src/count.ts')).toBe(false);
        expect(isVideoFile('movie.mts')).toBe(true);
        expect(isImageFile('drawing.svg')).toBe(true);
    });
});

describe('formatSize', () => {
    it('writes the unit a size reads best in', () => {
        expect(formatSize(0)).toBe('0 B');
        expect(formatSize(Number.NaN)).toBe('0 B');
        expect(formatSize(1023)).toBe('1023 B');
        expect(formatSize(1024)).toBe('1 KB');
        expect(formatSize(1536)).toBe('1.5 KB');
        expect(formatSize(5 * 1024 * 1024)).toBe('5 MB');
        expect(formatSize(3 * 1024 ** 3)).toBe('3 GB');
    });
});
